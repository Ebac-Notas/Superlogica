/**
 * Controlador global de fila, prioridade e retry automático (HTTP 429) para a API Superlógica.
 *
 * Objetivos:
 * 1. Limitar rajadas simultâneas por operador (evitando estouro de rate limit com 4+ usuários simultâneos).
 * 2. Priorizar operações de escrita (lançar, editar, liquidar, excluir, cadastrar) sobre leituras em segundo plano.
 * 3. Aplicar espera progressiva (backoff exponencial + jitter) e janela de resfriamento global em caso de HTTP 429,
 *    reexecutando automaticamente inclusive envios rejeitados por 429 (que nunca chegam a ser processados pelo servidor).
 * 4. Coalescer requisições GET idênticas em voo para evitar chamadas duplicadas no mesmo instante.
 */

type RequestPriority = 'high' | 'normal';

interface QueueTask {
  id: number;
  priority: RequestPriority;
  signal?: AbortSignal;
  run: () => void;
  cancel: (reason: any) => void;
}

const MAX_CONCURRENT_READS = 3;
const MAX_CONCURRENT_WRITES = 2;
const MIN_READ_DISPATCH_GAP_MS = 90;

const MAX_RETRIES_429_READ = 4;
const MAX_RETRIES_429_WRITE = 3;
const MAX_RETRIES_5XX_READ = 2;

const BACKOFF_429_BASE_MS = [1200, 2600, 5000, 9000];
const BACKOFF_5XX_BASE_MS = [900, 2200];

const BATCH_READ_ACTIONS = [
  'despesas_lote',
  'despesas_recorrentes_lote',
  'relatorio_taxa_extra_lote',
  'relatorio_fundo_reserva_lote',
  'baixar_relatorio_pdf',
  'despesas_post_consulta',
  'w016b',
  'saldos',
];

let nextTaskId = 1;
let activeReads = 0;
let activeWrites = 0;
let globalCooldownUntil = 0;
let lastReadDispatchAt = 0;
let pumpTimer: ReturnType<typeof setTimeout> | null = null;

const highQueue: QueueTask[] = [];
const normalQueue: QueueTask[] = [];

// Coalesce identical in-flight GET requests so duplicate mounts/refreshes only hit Superlógica once
const inFlightGets = new Map<string, Promise<Response>>();

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('A operação foi cancelada.', 'AbortError');
  }
  const err = new Error('A operação foi cancelada.');
  err.name = 'AbortError';
  return err;
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(createAbortError());

  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function getRequestUrlString(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url || '';
}

function isSuperlogicaProxyUrl(urlStr: string): boolean {
  return urlStr.includes('/functions/v1/superlogica-proxy') || urlStr.includes('superlogica-proxy');
}

function detectPriority(urlStr: string, init?: RequestInit): { priority: RequestPriority; isRead: boolean } {
  const method = String(init?.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD') {
    return { priority: 'normal', isRead: true };
  }

  // Verificar se um POST é na verdade uma consulta em lote/relatório (leitura)
  const lowerUrl = urlStr.toLowerCase();
  if (BATCH_READ_ACTIONS.some((act) => lowerUrl.includes(`acao=${act}`))) {
    return { priority: 'normal', isRead: true };
  }

  if (typeof init?.body === 'string' && init.body.length > 0 && init.body.length < 4096) {
    const lowerBody = init.body.toLowerCase();
    if (
      BATCH_READ_ACTIONS.some((act) => lowerBody.includes(`"${act}"`)) ||
      lowerBody.includes('"acao":"consultar') ||
      lowerBody.includes('"acao":"listar') ||
      lowerBody.includes('"acao":"buscar') ||
      lowerBody.includes('"acao":"relatorio')
    ) {
      return { priority: 'normal', isRead: true };
    }
  }

  // POST/PUT/DELETE de escrita real (lançar, editar, liquidar, estornar, excluir, cadastrar)
  return { priority: 'high', isRead: false };
}

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const trimmed = headerVal.trim();
  if (!trimmed) return null;

  const seconds = Number(trimmed);
  if (!Number.isNaN(seconds) && seconds > 0) {
    return Math.min(Math.max(Math.round(seconds * 1000), 1000), 15000);
  }

  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    const diff = parsedDate - Date.now();
    if (diff > 0) {
      return Math.min(Math.max(diff, 1000), 15000);
    }
  }

  return null;
}

function compute429DelayMs(attemptIndex: number, retryAfterHeader: string | null): number {
  const fromHeader = parseRetryAfterMs(retryAfterHeader);
  const base =
    fromHeader ?? BACKOFF_429_BASE_MS[Math.min(attemptIndex, BACKOFF_429_BASE_MS.length - 1)];
  const jitter = Math.floor(Math.random() * 500);
  return base + jitter;
}

function compute5xxDelayMs(attemptIndex: number): number {
  const base = BACKOFF_5XX_BASE_MS[Math.min(attemptIndex, BACKOFF_5XX_BASE_MS.length - 1)];
  const jitter = Math.floor(Math.random() * 350);
  return base + jitter;
}

async function isRateLimitedResponse(res: Response, isRead: boolean): Promise<boolean> {
  if (res.status === 429) return true;

  // Inspecionar respostas de erro (>=400) ou respostas curtas de escrita (200) para detectar 429 encapsulado pelo proxy
  const shouldInspectBody =
    res.status >= 400 ||
    (!isRead && res.status === 200 && (res.headers.get('content-type') || '').includes('json'));

  if (!shouldInspectBody) return false;

  try {
    const text = (await res.clone().text()).slice(0, 600).toLowerCase();
    if (!text) return false;
    return (
      text.includes('too many requests') ||
      text.includes('rate limit') ||
      text.includes('rate_limit') ||
      text.includes('limite de requisi') ||
      /"status"\s*:\s*"?429"?/.test(text) ||
      /"code"\s*:\s*"?429"?/.test(text)
    );
  } catch {
    return false;
  }
}

function schedulePump(delayMs: number): void {
  if (pumpTimer !== null) return;
  pumpTimer = setTimeout(() => {
    pumpTimer = null;
    pumpQueue();
  }, Math.max(10, delayMs));
}

function pumpQueue(): void {
  const now = Date.now();
  if (now < globalCooldownUntil) {
    schedulePump(globalCooldownUntil - now);
    return;
  }

  // 1. Sempre despachar escritas de alta prioridade primeiro (faixa expressa dedicada)
  while (highQueue.length > 0 && activeWrites < MAX_CONCURRENT_WRITES) {
    const task = highQueue.shift()!;
    if (task.signal?.aborted) {
      task.cancel(createAbortError());
      continue;
    }
    activeWrites += 1;
    task.run();
  }

  // 2. Despachar leituras respeitando limite de concorrência e cadência mínima entre disparos
  while (normalQueue.length > 0 && activeReads < MAX_CONCURRENT_READS) {
    const currentNow = Date.now();
    if (currentNow < globalCooldownUntil) {
      schedulePump(globalCooldownUntil - currentNow);
      return;
    }

    const sinceLastRead = currentNow - lastReadDispatchAt;
    if (sinceLastRead < MIN_READ_DISPATCH_GAP_MS) {
      schedulePump(MIN_READ_DISPATCH_GAP_MS - sinceLastRead);
      return;
    }

    const task = normalQueue.shift()!;
    if (task.signal?.aborted) {
      task.cancel(createAbortError());
      continue;
    }

    activeReads += 1;
    lastReadDispatchAt = Date.now();
    task.run();
  }
}

function acquireSlot(priority: RequestPriority, signal?: AbortSignal): Promise<() => void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }

  return new Promise<() => void>((resolve, reject) => {
    const id = nextTaskId++;
    let settled = false;

    const removeFromQueue = () => {
      const targetQueue = priority === 'high' ? highQueue : normalQueue;
      const idx = targetQueue.findIndex((t) => t.id === id);
      if (idx >= 0) targetQueue.splice(idx, 1);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      removeFromQueue();
      reject(createAbortError());
    };

    const release = () => {
      if (priority === 'high') {
        activeWrites = Math.max(0, activeWrites - 1);
      } else {
        activeReads = Math.max(0, activeReads - 1);
      }
      pumpQueue();
    };

    const task: QueueTask = {
      id,
      priority,
      signal,
      run: () => {
        if (settled) {
          release();
          return;
        }
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        resolve(release);
      },
      cancel: (reason: any) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        reject(reason);
      },
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    if (priority === 'high') {
      highQueue.push(task);
    } else {
      normalQueue.push(task);
    }

    pumpQueue();
  });
}

async function executeQueuedAttempt(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  priority: RequestPriority,
  isRead: boolean
): Promise<Response> {
  const signal = init?.signal ?? undefined;
  const max429Retries = isRead ? MAX_RETRIES_429_READ : MAX_RETRIES_429_WRITE;
  const max5xxRetries = isRead ? MAX_RETRIES_5XX_READ : 0;

  let attempt429 = 0;
  let attempt5xx = 0;

  while (true) {
    if (signal?.aborted) {
      throw createAbortError();
    }

    const release = await acquireSlot(priority, signal);
    let response: Response;

    try {
      response = await globalThis.fetch(input, init);
    } catch (err: any) {
      release();
      if (err?.name === 'AbortError' || signal?.aborted) {
        throw err;
      }
      // Retry breve de falha transitória de rede apenas para leituras seguras (GET/consultas)
      if (isRead && attempt5xx < max5xxRetries) {
        const delayMs = compute5xxDelayMs(attempt5xx);
        attempt5xx += 1;
        await sleepWithAbort(delayMs, signal);
        continue;
      }
      throw err;
    }

    // Avaliar rate-limit (HTTP 429 ou 429 encapsulado) antes de liberar a próxima tentativa
    const rateLimited = await isRateLimitedResponse(response, isRead);
    if (rateLimited && attempt429 < max429Retries) {
      const waitMs = compute429DelayMs(attempt429, response.headers.get('retry-after'));
      globalCooldownUntil = Math.max(globalCooldownUntil, Date.now() + waitMs);
      release();
      attempt429 += 1;
      await sleepWithAbort(waitMs, signal);
      continue;
    }

    // Retry seguro em erros 502/503/504 apenas para leituras (nunca duplicar escritas!)
    const isTransientGatewayError =
      response.status === 502 || response.status === 503 || response.status === 504;
    if (isRead && isTransientGatewayError && attempt5xx < max5xxRetries) {
      const waitMs = compute5xxDelayMs(attempt5xx);
      release();
      attempt5xx += 1;
      await sleepWithAbort(waitMs, signal);
      continue;
    }

    release();
    return response;
  }
}

function getAuthHeaderKey(headers?: HeadersInit): string {
  if (!headers) return '';
  if (headers instanceof Headers) {
    return headers.get('authorization') || headers.get('Authorization') || '';
  }
  if (Array.isArray(headers)) {
    const found = headers.find(([k]) => k.toLowerCase() === 'authorization');
    return found ? found[1] : '';
  }
  const rec = headers as Record<string, string>;
  return rec.Authorization || rec.authorization || '';
}

/**
 * Substituto transparente de `fetch` para todas as chamadas à Superlógica via proxy.
 * Chamadas que não apontam para `superlogica-proxy` seguem direto para `globalThis.fetch`.
 */
export async function queuedSuperlogicaFetch(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  const urlStr = getRequestUrlString(input);
  if (!isSuperlogicaProxyUrl(urlStr)) {
    return globalThis.fetch(input, init);
  }

  const { priority, isRead } = detectPriority(urlStr, init);
  const method = String(init?.method || 'GET').toUpperCase();

  // Coalescer GETs idênticos em voo quando não há AbortSignal customizado
  if (method === 'GET' && !init?.signal) {
    const dedupeKey = `${urlStr}::${getAuthHeaderKey(init?.headers).slice(-24)}`;
    const existing = inFlightGets.get(dedupeKey);
    if (existing) {
      const sharedRes = await existing;
      return sharedRes.clone();
    }

    const promise = executeQueuedAttempt(input, init, priority, isRead).finally(() => {
      inFlightGets.delete(dedupeKey);
    });
    inFlightGets.set(dedupeKey, promise);

    const res = await promise;
    return res.clone();
  }

  return executeQueuedAttempt(input, init, priority, isRead);
}
