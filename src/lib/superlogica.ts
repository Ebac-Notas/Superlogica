import { getEdgeFunctionUrl, DEFAULT_SUPABASE_ANON_KEY } from './supabase';

function getSuperlogicaHeaders(accessToken?: string) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    apikey: DEFAULT_SUPABASE_ANON_KEY,
  };
  if (accessToken && accessToken.trim()) {
    headers['Authorization'] = `Bearer ${accessToken.trim()}`;
  }
  return headers;
}
import {
  PlanoMacro,
  ContaAnalitica,
  ContaBancariaItem,
  CondominioItem,
  DespesaItem,
  DespesaApropriacaoItem,
  DespesaParcelaResumo,
  TipoRecorrencia,
  getFormaPagamentoNome,
  getTipoDocumentoNome,
  resolveTipoDocumentoId,
  resolveGrupoSaldo,
  FavorecidoItem,
  FavorecidoFormData,
  ImpostoItem,
  DespesaRecorrentePendente,
  RecorrenciaControleItem,
  RecorrenciaControleTipo,
  RecorrenciaLinkedDespesa,
  LiquidacaoDiariaItem,
  RelatorioFundoReservaItem,
  GrupoSaldoRelatorio,
} from '../types';
import { detectCategoria } from './defaultAccounts';
import { useDebugStore } from './debugStore';
import {
  normalizeSearchText,
  isHiddenCondominio,
  sortCondominiosByClientCode,
} from './stringUtils';
import {
  registerCondominiosClosingDates,
  getCondominioClosingDateIso,
  hasCondominioClosingDateCached,
  setCondominioClosingDateIso,
  checkDateAgainstClosingPeriod,
  getDespesaClosedPeriodBlockReason,
  parseClosingOrApiDateToIso,
} from './closingDateGuard';
import {
  computeBusinessDayRolloverWindow,
  getNonBusinessDayShortLabel,
} from './brazilHolidays';
import {
  cleanParcelaNumericId,
  sortParcelasChronologically,
  validateParcelaIndividualEdit,
  validateParcelaDeletion,
  buildMergeParcelasPreview,
  evaluateInPlaceParcelaAddition,
  computeOpenParcelasRecalculationPlan,
  getParcelaPrincipalSemEncargos,
  roundMoney2,
} from './parcelasManager';

// In-memory high-speed cache
const cache = new Map<string, { data: any; timestamp: number }>();
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

function getCached<T>(key: string): T | null {
  const item = cache.get(key);
  if (!item) {
    try {
      const stored = sessionStorage.getItem(`sl_cache_${key}`);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Date.now() - parsed.timestamp < CACHE_TTL_MS) {
          cache.set(key, parsed);
          return parsed.data as T;
        }
      }
    } catch {
      // ignore
    }
    return null;
  }
  if (Date.now() - item.timestamp > CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return item.data as T;
}

function setCached(key: string, data: any): void {
  const entry = { data, timestamp: Date.now() };
  cache.set(key, entry);
  try {
    sessionStorage.setItem(`sl_cache_${key}`, JSON.stringify(entry));
  } catch {
    // ignore quota errors
  }
}

export function clearSuperlogicaCache(): void {
  cache.clear();
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('sl_despesas_local_store');
      localStorage.removeItem('sl_deleted_despesas_blacklist');
      localStorage.removeItem('sl_custom_despesas');
      Object.keys(localStorage).forEach((k) => {
        if (k.startsWith('sl_despesa') || k.startsWith('sl_deleted_') || k.startsWith('sl_cache_')) {
          localStorage.removeItem(k);
        }
      });
    }
    if (typeof sessionStorage !== 'undefined') {
      Object.keys(sessionStorage).forEach((k) => {
        if (k.startsWith('sl_cache_') || k.startsWith('sl_despesa')) {
          sessionStorage.removeItem(k);
        }
      });
    }
  } catch {
    // ignore
  }
}

// Immediately purge any stale local expense caches on bundle initialization
clearSuperlogicaCache();

const CUSTOM_CONDOMINIOS_KEY = 'sl_custom_condominios';

export function getCustomCondominios(): CondominioItem[] {
  try {
    const raw = localStorage.getItem(CUSTOM_CONDOMINIOS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveCustomCondominio(cond: CondominioItem): void {
  try {
    const current = getCustomCondominios();
    const updated = [cond, ...current.filter((c) => c.id !== cond.id)];
    localStorage.setItem(CUSTOM_CONDOMINIOS_KEY, JSON.stringify(updated));
  } catch {
    // ignore
  }
}

export function parseCondominiosResponse(data: any): CondominioItem[] {
  if (!data) return [];

  let lista: any[] = [];
  if (Array.isArray(data)) {
    lista = data;
  } else if (Array.isArray(data?.data)) {
    lista = data.data;
  } else if (Array.isArray(data?.condominios)) {
    lista = data.condominios;
  } else if (Array.isArray(data?.retorno)) {
    lista = data.retorno;
  } else if (Array.isArray(data?.itens)) {
    lista = data.itens;
  } else if (Array.isArray(data?.resultado)) {
    lista = data.resultado;
  } else if (typeof data === 'object' && data !== null) {
    // Check if data itself is a single condominium item (e.g. from an ID lookup)
    const hasId =
      data.ID_CONDOMINIO_COND !== undefined ||
      data.id_condominio_cond !== undefined ||
      data.ID_COND !== undefined ||
      data.id_cond !== undefined ||
      data.id !== undefined;
    const hasNome =
      data.ST_NOME_COND ||
      data.st_nome_cond ||
      data.ST_FANTASIA_COND ||
      data.st_fantasia_cond ||
      data.ST_NOME_CON ||
      data.nome;

    if (hasId || hasNome) {
      lista = [data];
    } else {
      const values = Object.values(data).filter(
        (v: any) =>
          v &&
          typeof v === 'object' &&
          (v.ID_CONDOMINIO_COND ||
            v.id_condominio_cond ||
            v.ID_COND ||
            v.id_cond ||
            v.ST_NOME_COND ||
            v.st_nome_cond ||
            v.ST_FANTASIA_COND ||
            v.nome ||
            v.id)
      );
      if (values.length > 0) {
        lista = values as any[];
      }
    }
  }

  return lista
    .map((item: any, idx: number): CondominioItem | null => {
      if (!item || typeof item !== 'object') return null;

      const id = String(
        item.ID_CONDOMINIO_COND ??
          item.id_condominio_cond ??
          item.ID_COND ??
          item.id_cond ??
          item.id ??
          item.codigo ??
          item.ID ??
          idx + 1
      ).trim();

      const nome =
        item.ST_NOME_COND ||
        item.st_nome_cond ||
        item.ST_FANTASIA_COND ||
        item.st_fantasia_cond ||
        item.ST_NOME_CON ||
        item.st_nome_con ||
        item.ST_DESCRICAO_COND ||
        item.st_descricao_cond ||
        item.nome ||
        item.name ||
        item.descricao ||
        `Condomínio ID ${id}`;

      return {
        id,
        nome: String(nome).trim(),
        fantasia: item.ST_FANTASIA_COND || item.st_fantasia_cond,
        cnpj: item.ST_CNPJ_COND || item.st_cnpj_cond || item.cnpj || item.st_cpf_cond || item.ST_CPF_COND,
        cidade: item.ST_CIDADE_COND || item.st_cidade_cond || item.cidade,
        fechamento:
          item.DT_FECHAMENTO_COND ||
          item.dt_fechamento_cond ||
          item.DT_ULTIMOFECHAMENTO_COND ||
          item.dt_ultimofechamento_cond ||
          item.DT_FECHAMENTOMES_COND ||
          item.dt_fechamentomes_cond ||
          item.fechamento,
        idPlanoConta: item.ID_PLANOCONTA_PLC || item.id_planoconta_plc || item.idPlanoConta,
        ativo:
          item.FL_ATIVO_COND === undefined
            ? true
            : item.FL_ATIVO_COND === '1' ||
              item.fl_ativo_cond === '1' ||
              item.fl_ativo_cond === 1 ||
              item.FL_ATIVO_COND === 1,
        raw: item,
      };
    })
    .filter((c): c is CondominioItem => c !== null && Boolean(c.id) && !isHiddenCondominio(c));
}

export interface FetchCondominiosOptions {
  forceRefresh?: boolean;
  search?: string;
  id?: string;
}

export async function fetchCondominios(
  accessToken: string,
  options?: boolean | FetchCondominiosOptions
): Promise<{ condominios: CondominioItem[]; raw: any; fromCache?: boolean; error?: string }> {
  const forceRefresh = typeof options === 'boolean' ? options : options?.forceRefresh ?? false;
  const searchQuery = typeof options === 'object' ? options?.search?.trim() : undefined;
  const targetId = typeof options === 'object' ? options?.id?.trim() : undefined;

  const cacheKey = searchQuery
    ? `condominios_search_${searchQuery}`
    : targetId
    ? `condominios_id_${targetId}`
    : 'condominios_list';

  if (!forceRefresh) {
    const cached = getCached<CondominioItem[]>(cacheKey);
    if (cached && cached.length > 0) {
      const cleanCached = sortCondominiosByClientCode(cached);
      if (cleanCached.length > 0) {
        registerCondominiosClosingDates(cleanCached);
        return { condominios: cleanCached, raw: { cached: true }, fromCache: true };
      }
    }
  }

  const baseUrl = getEdgeFunctionUrl();

  // Candidate endpoints on Supabase Edge Function (sempre com comDataFechamento=1)
  const candidateUrls: string[] = [];

  if (targetId) {
    candidateUrls.push(
      `${baseUrl}?acao=condominios&id=${encodeURIComponent(targetId)}&comDataFechamento=1`,
      `${baseUrl}?acao=condominios/get&id=${encodeURIComponent(targetId)}&comDataFechamento=1`,
      `${baseUrl}?acao=condominio&id=${encodeURIComponent(targetId)}&comDataFechamento=1`,
      `${baseUrl}?acao=condominios&idCondominio=${encodeURIComponent(targetId)}&comDataFechamento=1`,
      `${baseUrl}?acao=condominios&id=-1&pesquisa=${encodeURIComponent(targetId)}&comDataFechamento=1`
    );
  } else if (searchQuery) {
    candidateUrls.push(
      `${baseUrl}?acao=condominios&id=-1&pesquisa=${encodeURIComponent(searchQuery)}&somenteCondominiosAtivos=1&comDataFechamento=1&itensPorPagina=100`,
      `${baseUrl}?acao=condominios&pesquisa=${encodeURIComponent(searchQuery)}&comDataFechamento=1&itensPorPagina=100`,
      `${baseUrl}?acao=condominios/get&id=-1&pesquisa=${encodeURIComponent(searchQuery)}&comDataFechamento=1&itensPorPagina=100`
    );
  } else {
    candidateUrls.push(
      `${baseUrl}?acao=condominios&id=-1&somenteCondominiosAtivos=1&comDataFechamento=1&itensPorPagina=100`,
      `${baseUrl}?acao=condominios&id=-1&comDataFechamento=1&itensPorPagina=100`,
      `${baseUrl}?acao=condominios/get&id=-1&comDataFechamento=1&itensPorPagina=100`,
      `${baseUrl}?acao=condominios&comDataFechamento=1&itensPorPagina=100`
    );
  }

  let lastError: string | undefined;
  let lastData: any = null;
  const maxPages = targetId ? 1 : 50;

  for (const baseCandidateUrl of candidateUrls) {
    const collectedMap = new Map<string, CondominioItem>();
    let page = 1;
    let hasMore = true;

    while (hasMore && page <= maxPages) {
      const url = targetId
        ? baseCandidateUrl
        : `${baseCandidateUrl}${baseCandidateUrl.includes('?') ? '&' : '?'}pagina=${page}`;

      try {
        const response = await fetch(url, {
          method: 'GET',
          headers: getSuperlogicaHeaders(accessToken),
        });

        const text = await response.text();
        let data: any;
        try {
          data = JSON.parse(text);
        } catch {
          lastError = `Resposta da API não é JSON válido (HTTP ${response.status}): ${text.slice(0, 100)}`;
          break;
        }

        if (!response.ok) {
          lastError = data?.error || data?.message || data?.msg || `Erro HTTP ${response.status}`;
          lastData = data;
          break;
        }

        const parsedList = parseCondominiosResponse(data);
        lastData = data;

        if (parsedList.length > 0) {
          let newCount = 0;
          parsedList.forEach((c) => {
            if (!collectedMap.has(c.id)) {
              newCount++;
            }
            collectedMap.set(c.id, c);
          });

          if (targetId || newCount === 0 || parsedList.length < 50) {
            hasMore = false;
          } else {
            page++;
          }
        } else {
          if (page === 1 && data?.status && data?.description && !Array.isArray(data)) {
            lastError = `Superlógica status ${data.status}: ${data.description}`;
          }
          hasMore = false;
        }
      } catch (err: any) {
        lastError = `Falha ao conectar: ${err.message}`;
        break;
      }
    }

    if (collectedMap.size > 0) {
      // Merge with any custom condominiums
      const custom = getCustomCondominios();
      custom.forEach((c) => {
        if (!collectedMap.has(c.id) && !isHiddenCondominio(c)) collectedMap.set(c.id, c);
      });
      const combined = sortCondominiosByClientCode(Array.from(collectedMap.values()));

      registerCondominiosClosingDates(combined);
      setCached(cacheKey, combined);
      return { condominios: combined, raw: lastData };
    }
  }

  // If API returned custom condominiums registered by user, return those
  const custom = sortCondominiosByClientCode(getCustomCondominios());

  if (searchQuery || targetId) {
    const q = (searchQuery || targetId || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const filteredCustom = custom.filter((c) => {
      const nome = (c.nome || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const id = String(c.id);
      return nome.includes(q) || id === q || id.includes(q);
    });

    return {
      condominios: filteredCustom,
      raw: lastData,
      error: lastError,
    };
  }

  return {
    condominios: custom,
    raw: lastData,
    error: lastError,
  };
}

/**
 * Resolve a data de fechamento contábil/financeiro (YYYY-MM-DD) de um condomínio,
 * consultando a API (`condominios/get?comDataFechamento=1`) caso ainda não esteja em cache.
 */
export async function resolveCondominioClosingDateIso(
  accessToken: string,
  idCondominio?: string | null
): Promise<string> {
  const cleanId = String(idCondominio || '').trim();
  if (!cleanId || cleanId === '-1' || cleanId === '0') return '';

  if (hasCondominioClosingDateCached(cleanId)) {
    return getCondominioClosingDateIso(cleanId);
  }

  try {
    const res = await fetchCondominios(accessToken, { id: cleanId });
    if (res.condominios && res.condominios.length > 0) {
      registerCondominiosClosingDates(res.condominios);
    }
    if (!hasCondominioClosingDateCached(cleanId)) {
      setCondominioClosingDateIso(cleanId, '');
    }
  } catch {
    // Em caso de falha transitória, retorna o valor em cache (vazio se desconhecido)
  }

  return getCondominioClosingDateIso(cleanId);
}

export async function fetchPlanos(
  accessToken: string,
  idCondominio: string = '-1',
  forceRefresh: boolean = false
): Promise<{ planos: PlanoMacro[]; raw: any; fromCache?: boolean; error?: string }> {
  const cacheKey = `planos_${idCondominio}`;

  if (!forceRefresh) {
    const cached = getCached<PlanoMacro[]>(cacheKey);
    if (cached && cached.length > 0) {
      return { planos: cached, raw: { cached: true }, fromCache: true };
    }
  }

  const baseUrl = getEdgeFunctionUrl();
  const url = `${baseUrl}?acao=planos&idCondominio=${encodeURIComponent(idCondominio)}`;

  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: getSuperlogicaHeaders(accessToken),
    });

    const text = await response.text();
    let data: any;
    try {
      data = JSON.parse(text);
    } catch {
      return {
        planos: [],
        raw: text,
        error: `Resposta da API não é um JSON válido (HTTP ${response.status}): ${text.slice(0, 150)}`,
      };
    }

    if (!response.ok) {
      const errorMsg =
        data?.error ||
        data?.message ||
        data?.msg ||
        (typeof data === 'string' ? data : `Erro HTTP ${response.status}`);
      return { planos: [], raw: data, error: errorMsg };
    }

    // Inspect list structure
    let lista: any[] = [];
    if (Array.isArray(data)) {
      lista = data;
    } else if (Array.isArray(data?.data)) {
      lista = data.data;
    } else if (Array.isArray(data?.planos)) {
      lista = data.planos;
    } else if (Array.isArray(data?.retorno)) {
      lista = data.retorno;
    } else if (typeof data === 'object' && data !== null) {
      if (data.status && data.description && !Array.isArray(data)) {
        return {
          planos: [],
          raw: data,
          error: `Superlógica retornou status ${data.status}: ${data.description}`,
        };
      }
      const values = Object.values(data);
      if (values.length > 0 && typeof values[0] === 'object') {
        lista = values as any[];
      }
    }

    // If list is empty and user requested -1, attempt automatic fallback without idCondominio or with acao=planocontas
    if (lista.length === 0 && idCondominio === '-1') {
      try {
        const fallbackUrl = `${baseUrl}?acao=planocontas`;
        const fallbackResp = await fetch(fallbackUrl, {
          method: 'GET',
          headers: getSuperlogicaHeaders(accessToken),
        });
        if (fallbackResp.ok) {
          const fallbackData = await fallbackResp.json();
          const fallbackList = Array.isArray(fallbackData) ? fallbackData : fallbackData?.data || [];
          if (fallbackList.length > 0) {
            lista = fallbackList;
            data = fallbackData;
          }
        }
      } catch {
        // ignore fallback failure
      }
    }

    const planos: PlanoMacro[] = lista.map((item: any, idx: number) => {
      const id = String(
        item.ID_PLANODECONTAS_PLC ??
          item.id ??
          item.ID_PLANO_PLC ??
          item.id_planodecontas_plc ??
          item.id_plano ??
          item.ST_CODIGO_PLC ??
          idx
      );

      const nome =
        item.ST_NOME_PLC ||
        item.st_nome_plc ||
        item.ST_DESCRICAO_PLC ||
        item.st_descricao_plc ||
        item.ST_DESCRICAO_PLAN ||
        item.st_descricao_plan ||
        item.nome ||
        item.name ||
        `Plano ID ${id}`;

      return {
        id,
        nome,
        codigo: item.ST_CODIGO_PLC || item.ST_CONTA_PLC,
        raw: item,
      };
    });

    if (planos.length > 0) {
      setCached(cacheKey, planos);
    }

    return { planos, raw: data };
  } catch (err: any) {
    return {
      planos: [],
      raw: null,
      error: `Falha de conexão com a Edge Function: ${err.message}`,
    };
  }
}

// Helper to verify if a string has real descriptive words (contains letters, not just numeric masks or codes)
export function containsWords(val: any): boolean {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (trimmed.length < 2) return false;
  // If it's purely digits, dots, dashes, slashes, colons, underscores:
  if (/^[\d\.\-\/\:_\s]+$/.test(trimmed)) return false;
  // Must have at least one alphabetic character (including Portuguese accents):
  if (!/[a-zA-ZáéíóúÁÉÍÓÚãõÃÕâêôÂÊÔçÇàèìòùÀÈÌÒÙäëïöüÄËÏÖÜ]/.test(trimmed)) return false;
  // Exclude raw technical tokens or generic labels:
  if (/^Conta\s+\d+$/i.test(trimmed)) return false;
  if (/^Plano\s+Mestre/i.test(trimmed)) return false;
  if (trimmed.toLowerCase().includes('atualize a edge function')) return false;
  return true;
}

export function parseContasBancariasResponse(data: any): ContaBancariaItem[] {
  if (!data) return [];
  
  const candidates: any[] = [];

  const extractItems = (obj: any, depth = 0) => {
    if (!obj || depth > 5) return;
    if (Array.isArray(obj)) {
      for (const item of obj) {
        if (item && typeof item === 'object') {
          if (Array.isArray(item.CONTASBANCARIAS)) extractItems(item.CONTASBANCARIAS, depth + 1);
          if (Array.isArray(item.contasbancarias)) extractItems(item.contasbancarias, depth + 1);
          if (Array.isArray(item.contas)) extractItems(item.contas, depth + 1);
          if (Array.isArray(item.data)) extractItems(item.data, depth + 1);

          if (
            item.ID_CONTABANCO_CB ||
            item.id_contabanco_cb ||
            item.ID_CONTA_CB ||
            item.id_conta_cb ||
            item.ST_CONTA_CB ||
            item.st_conta_cb ||
            item.ST_DESCRICAO_CB ||
            item.st_descricao_cb ||
            item.ID_CB ||
            item.id_cb ||
            item.ST_BANCO_BANC ||
            item.st_banco_banc ||
            (item.id && (item.agencia || item.conta || item.banco || item.nome_banco))
          ) {
            candidates.push(item);
          }
        }
      }
    } else if (typeof obj === 'object') {
      if (Array.isArray(obj.data)) extractItems(obj.data, depth + 1);
      if (Array.isArray(obj.CONTASBANCARIAS)) extractItems(obj.CONTASBANCARIAS, depth + 1);
      if (Array.isArray(obj.contasbancarias)) extractItems(obj.contasbancarias, depth + 1);
      if (Array.isArray(obj.contas)) extractItems(obj.contas, depth + 1);
      if (Array.isArray(obj.retorno)) extractItems(obj.retorno, depth + 1);
      if (Array.isArray(obj.itens)) extractItems(obj.itens, depth + 1);
      if (Array.isArray(obj.resultado)) extractItems(obj.resultado, depth + 1);

      if (
        obj.ID_CONTABANCO_CB ||
        obj.id_contabanco_cb ||
        obj.ID_CONTA_CB ||
        obj.id_conta_cb ||
        obj.ST_CONTA_CB ||
        obj.st_conta_cb ||
        obj.ST_DESCRICAO_CB ||
        obj.st_descricao_cb ||
        obj.ID_CB ||
        obj.id_cb
      ) {
        candidates.push(obj);
      }

      // Handle associative objects with numeric keys { "0": {...}, "1": {...} }
      const keys = Object.keys(obj);
      if (keys.length > 0 && keys.every((k) => !isNaN(Number(k)))) {
        extractItems(Object.values(obj), depth + 1);
      }
    }
  };

  extractItems(data);

  // Fallback: If no candidate identified by specific fields, but data is an array of objects
  let rawList = candidates;
  if (rawList.length === 0 && Array.isArray(data) && data.length > 0 && typeof data[0] === 'object') {
    rawList = data;
  }

  const result: ContaBancariaItem[] = [];
  const seenIds = new Set<string>();

  rawList.forEach((item, index) => {
    if (!item || typeof item !== 'object') return;
    const id = String(
      item.ID_CONTABANCO_CB ??
      item.id_contabanco_cb ??
      item.ID_CONTA_CB ??
      item.id_conta_cb ??
      item.ID_CB ??
      item.id_cb ??
      item.id ??
      item.ID ??
      index + 1
    ).trim();

    if (seenIds.has(id)) return;
    seenIds.add(id);

    const idBanco = String(
      item.ID_BANCO_BANC ??
      item.id_banco_banc ??
      item.ID_BANCO ??
      item.id_banco ??
      ''
    ).trim();

    const nomeBanco = (
      item.ST_NOME_BANC ??
      item.st_nome_banc ??
      item.ST_BANCO_BANC ??
      item.st_banco_banc ??
      item.ST_BANCO ??
      item.st_banco ??
      item.banco ??
      item.nome_banco ??
      ''
    ).trim();

    const agencia = (
      item.ST_NUMERO_AGB ??
      item.st_numero_agb ??
      item.ST_AGENCIA_AGB ??
      item.st_agencia_agb ??
      item.agencia ??
      ''
    ).trim();

    const conta = (
      item.ST_CONTA_CB ??
      item.st_conta_cb ??
      item.ST_NUMERO_CB ??
      item.st_numero_cb ??
      item.conta ??
      ''
    ).trim();

    const descricao = (
      item.ST_DESCRICAO_CB ??
      item.st_descricao_cb ??
      item.ST_NOME_CB ??
      item.st_nome_cb ??
      item.descricao ??
      item.nome ??
      ''
    ).trim();

    const isPrincipal =
      String(
        item.FL_PRINCIPAL_CB ??
        item.fl_principal_cb ??
        item.FL_PADRAO_CB ??
        item.fl_padrao_cb ??
        item.principal ??
        '0'
      ) === '1' ||
      item.FL_PRINCIPAL_CB === 1 ||
      item.principal === true;

    const saldo = parseFloat(String(item.VL_SALDO_CB ?? item.vl_saldo_cb ?? item.saldo ?? 0).replace(',', '.')) || 0;

    let fullDesc = descricao;
    if (!fullDesc) {
      if (nomeBanco) {
        fullDesc = conta ? `${nomeBanco} (Ag: ${agencia || '-'} CC: ${conta})` : nomeBanco;
      } else if (conta) {
        fullDesc = `Conta CC: ${conta} ${agencia ? `(Ag: ${agencia})` : ''}`;
      } else {
        fullDesc = `Conta Bancária #${id}`;
      }
    }

    result.push({
      id,
      idBanco: idBanco || undefined,
      nomeBanco: nomeBanco || undefined,
      agencia: agencia || undefined,
      conta: conta || undefined,
      descricao: fullDesc,
      principal: isPrincipal,
      saldo,
      raw: item,
    });
  });

  return result;
}

export async function fetchContasBancarias(
  accessToken: string,
  idCondominio: string,
  forceRefresh: boolean = false
): Promise<{ contasBancarias: ContaBancariaItem[]; error?: string }> {
  if (!idCondominio || idCondominio === '-1') {
    return { contasBancarias: [] };
  }

  const cacheKey = `contas_bancarias_${idCondominio}`;
  if (!forceRefresh) {
    const cached = getCached<ContaBancariaItem[]>(cacheKey);
    if (cached && cached.length > 0) {
      return { contasBancarias: cached };
    }
  }

  const baseUrl = getEdgeFunctionUrl();

  const attempts = [
    {
      label: 'contabancos/index (Oficial)',
      url: `${baseUrl}?acao=contabancos/index&exibirDadosAgencia=1&exibirContasFechadas=1&exibirDadosBanco=1&exibirContasAtivas=1&idCondominio=${encodeURIComponent(idCondominio)}`,
    },
    {
      label: 'contabancos',
      url: `${baseUrl}?acao=contabancos&exibirDadosAgencia=1&exibirContasFechadas=1&exibirDadosBanco=1&exibirContasAtivas=1&idCondominio=${encodeURIComponent(idCondominio)}`,
    },
    {
      label: 'contasbancarias/index',
      url: `${baseUrl}?acao=contasbancarias/index&idCondominio=${encodeURIComponent(idCondominio)}&ID_CONDOMINIO_COND=${encodeURIComponent(idCondominio)}&apenasContasAtivas=1`,
    },
    {
      label: 'condominios/get (comDadosDasContasEReceitas)',
      url: `${baseUrl}?acao=condominios/get&id=${encodeURIComponent(idCondominio)}&comDadosDasContasEReceitas=1&apenasColunasPrincipais=0`,
    },
  ];

  let lastErrorMsg = '';

  for (const attempt of attempts) {
    try {
      const response = await fetch(attempt.url, {
        method: 'GET',
        headers: getSuperlogicaHeaders(accessToken),
      });

      const text = await response.text();
      let data: any;
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }

      // Log directly to debug store so errors/responses appear in Debug Panel
      useDebugStore.getState().addLog({
        url: attempt.url,
        method: 'GET',
        requestBody: null,
        responseStatus: response.status,
        responseBody: data,
        error: !response.ok ? (typeof data === 'object' ? data?.error || data?.message || data?.msg || `HTTP ${response.status}` : text) : undefined,
      });

      if (response.ok && data) {
        const parsed = parseContasBancariasResponse(data);
        if (parsed.length > 0) {
          setCached(cacheKey, parsed);
          return { contasBancarias: parsed };
        }
      } else if (!response.ok) {
        lastErrorMsg = typeof data === 'object' && (data?.error || data?.message || data?.msg)
          ? (data.error || data.message || data.msg)
          : `HTTP ${response.status}: ${String(text).slice(0, 100)}`;
      }
    } catch (err: any) {
      lastErrorMsg = err?.message || 'Erro de conexão';
      useDebugStore.getState().addLog({
        url: attempt.url,
        method: 'GET',
        requestBody: null,
        responseStatus: null,
        responseBody: null,
        error: `Exceção na requisição de Contas Bancárias (${attempt.label}): ${err.message}`,
      });
      console.warn(`[Superlógica] Falha na tentativa (${attempt.label}):`, err);
    }
  }

  // Fallback: check if the cached/loaded condominium list has raw data with contas
  const cachedCondos = getCached<CondominioItem[]>('condominios_list') || [];
  const activeCondo = cachedCondos.find((c) => String(c.id) === String(idCondominio));
  if (activeCondo?.raw) {
    const parsedFromCondo = parseContasBancariasResponse(activeCondo.raw);
    if (parsedFromCondo.length > 0) {
      setCached(cacheKey, parsedFromCondo);
      return { contasBancarias: parsedFromCondo };
    }
  }

  return { contasBancarias: [], error: lastErrorMsg || 'Nenhuma conta bancária retornada pela API' };
}

// Helper to strip redundant mask prefixes if the description has them (e.g. "1.1.7 - Telefone" -> "Telefone")
export function cleanAccountName(text: string, code?: string): string {
  let cleaned = text.trim();
  if (code && cleaned.startsWith(code)) {
    cleaned = cleaned.substring(code.length).replace(/^[\s\-–—\:\.]+/g, '').trim();
  }
  // Also strip any leading structural numbering like "1.1.7 - " or "1.1.07 "
  cleaned = cleaned.replace(/^\d+(\.\d+)+[\s\-–—\:\.]+/g, '').trim();
  return cleaned || text.trim();
}

export async function fetchContasAnaliticas(
  accessToken: string,
  idPlano: string,
  idCondominio: string = '-1',
  forceRefresh: boolean = false
): Promise<{ contas: ContaAnalitica[]; raw: any; fromCache?: boolean; error?: string }> {
  const cacheKey = `contas_${idPlano}_${idCondominio}`;

  if (!forceRefresh) {
    const cached = getCached<ContaAnalitica[]>(cacheKey);
    if (cached && cached.length > 0) {
      // Invalidate cache if it contains generic "Conta 1", "Plano Mestre", OR if names lack real descriptive words (like raw "1.1.7")
      const isStaleOrGeneric = cached.some(
        (c) =>
          !containsWords(c.nome) ||
          c.nome.includes('Plano Mestre') ||
          c.nome.includes('Atualize a Edge Function') ||
          /^Conta\s+\d+$/i.test(c.nome.trim()) ||
          /^[\d\.\-\/\:_\s]+$/.test(c.nome.trim())
      );
      if (!isStaleOrGeneric) {
        return { contas: cached, raw: { cached: true }, fromCache: true };
      }
    }
  }

  const baseUrl = getEdgeFunctionUrl();

  // Helper to extract the database ID (e.g. "8")
  const resolveAccountId = (item: any, idx: number): string => {
    if (!item || typeof item !== 'object') return String(idx);
    return String(
      item.ID_CONTA_CONT ??
        item.id_conta_cont ??
        item.ID_PLANODECONTAS_PLC ??
        item.id_planodecontas_plc ??
        item.ID_PLANOCONTA_PLC ??
        item.id_planoconta_plc ??
        item.ID_CONTA_PLC ??
        item.id_conta_plc ??
        item.ID_CONTA ??
        item.id_conta ??
        item.id ??
        item.ID ??
        idx
    );
  };

  // Helper to extract the accounting code/mask (e.g. "1.1.7")
  const resolveAccountCode = (item: any, fallbackId: string): string => {
    if (!item || typeof item !== 'object') return fallbackId;

    const candidates = [
      item.ST_CONTA_CONT,
      item.st_conta_cont,
      item.ST_CONTA_PLC,
      item.st_conta_plc,
      item.ST_CONTA_CON,
      item.st_conta_con,
      item.ST_CONTA,
      item.st_conta,
      item.CD_CONTA_CONT,
      item.cd_conta_cont,
      item.CD_CONTA_PLC,
      item.cd_conta_plc,
      item.CD_CONTA,
      item.cd_conta,
      item.ST_MASCARA_CONT,
      item.st_mascara_cont,
      item.ST_MASCARA_PLC,
      item.st_mascara_plc,
      item.ST_MASCARA,
      item.st_mascara,
      item.ST_ESTRUTURAL_CONT,
      item.st_estrutural_cont,
      item.ST_ESTRUTURAL_PLC,
      item.st_estrutural_plc,
      item.ST_ESTRUTURAL,
      item.st_estrutural,
      item.ST_CODIGO_CONT,
      item.st_codigo_cont,
      item.ST_CODIGO_PLC,
      item.st_codigo_plc,
      item.ST_CODIGO,
      item.st_codigo,
      item.CODIGO,
      item.codigo,
    ];

    for (const c of candidates) {
      if (typeof c === 'string' && c.trim().length > 0) {
        return c.trim();
      }
    }

    // Scan for any string formatted like an accounting mask e.g. "1.1.7" or "1.01.002"
    for (const [, v] of Object.entries(item)) {
      if (typeof v === 'string' && /^\d+(\.\d+)+$/.test(v.trim())) {
        return v.trim();
      }
    }

    return fallbackId;
  };

  // Resolve real descriptive name from Superlógica account attributes (Água, Energia, Salários, etc.)
  const resolveAccountName = (item: any, codigo?: string): string => {
    if (!item || typeof item !== 'object') return '';

    // Primary candidates: Superlógica fields for description and name
    const candidates = [
      item.ST_DESCRICAO_CONT,
      item.st_descricao_cont,
      item.ST_DESCRICAO_PLC,
      item.st_descricao_plc,
      item.ST_DESCRICAO_CON,
      item.st_descricao_con,
      item.ST_DESCRICAO_CTA,
      item.st_descricao_cta,
      item.ST_DESCRICAO,
      item.st_descricao,
      item.DESCRICAO,
      item.descricao,
      item.ST_NOME_CONT,
      item.st_nome_cont,
      item.ST_NOME_PLC,
      item.st_nome_plc,
      item.ST_NOME_CON,
      item.st_nome_con,
      item.ST_NOME,
      item.st_nome,
      item.NOME,
      item.nome,
      item.NAME,
      item.name,
      item.DS_CONTA_CONT,
      item.ds_conta_cont,
      item.DS_CONTA_PLC,
      item.ds_conta_plc,
      item.DS_CONTA,
      item.ds_conta,
      item.NM_CONTA_CONT,
      item.nm_conta_cont,
      item.NM_CONTA_PLC,
      item.nm_conta_plc,
      item.NM_CONTA,
      item.nm_conta,
      item.ST_TITULO_CONT,
      item.st_titulo_cont,
      item.ST_TITULO_PLC,
      item.st_titulo_plc,
      item.ST_TITULO,
      item.st_titulo,
      item.TITULO,
      item.titulo,
      item.ST_APELIDO_CONT,
      item.st_apelido_cont,
      item.ST_APELIDO_PLC,
      item.st_apelido_plc,
      item.ST_APELIDO,
      item.st_apelido,
      item.ST_HISTORICO_CONT,
      item.st_historico_cont,
      item.ST_HISTORICO,
      item.st_historico,
      item.HISTORICO,
      item.historico,
      item.ST_COMPLEMENTO,
      item.st_complemento,
      item.label,
      item.LABEL,
      item.title,
      item.TITLE,
      item.description,
      item.DESCRIPTION,
      item.text,
      item.TEXT,
    ];

    for (const val of candidates) {
      if (containsWords(val)) {
        return cleanAccountName(val, codigo);
      }
    }

    // Secondary scan: inspect properties whose key names indicate description or title
    for (const [k, v] of Object.entries(item)) {
      if (typeof v === 'string' && containsWords(v)) {
        const kLower = k.toLowerCase();
        if (
          kLower.includes('desc') ||
          kLower.includes('nom') ||
          kLower.includes('name') ||
          kLower.includes('tit') ||
          kLower.includes('label') ||
          kLower.includes('hist') ||
          kLower.includes('apel') ||
          kLower.includes('compl')
        ) {
          return cleanAccountName(v, codigo);
        }
      }
    }

    // Tertiary scan: any string property containing letters (excluding technical metadata)
    for (const [, v] of Object.entries(item)) {
      if (typeof v === 'string' && containsWords(v)) {
        const trimmed = v.trim();
        if (
          !trimmed.startsWith('http') &&
          !trimmed.startsWith('ey') &&
          !/^[0-9a-f-]{36}$/i.test(trimmed) &&
          trimmed.length > 2 &&
          trimmed.length < 120
        ) {
          return cleanAccountName(trimmed, codigo);
        }
      }
    }

    // Check nested objects if present
    for (const [, sub] of Object.entries(item)) {
      if (sub && typeof sub === 'object' && !Array.isArray(sub)) {
        const subName = resolveAccountName(sub, codigo);
        if (subName) return subName;
      }
    }

    return '';
  };

  // Recursive helper to flatten tree structures if Superlógica returns accounts with children
  const extractAccountsList = (input: any): any[] => {
    if (!input) return [];
    if (Array.isArray(input)) {
      let acc: any[] = [];
      for (const item of input) {
        const hasChildren =
          (Array.isArray(item.contas) && item.contas.length > 0) ||
          (Array.isArray(item.itens) && item.itens.length > 0) ||
          (Array.isArray(item.subcontas) && item.subcontas.length > 0) ||
          (Array.isArray(item.filhos) && item.filhos.length > 0);

        if (hasChildren) {
          if (Array.isArray(item.contas)) acc = acc.concat(extractAccountsList(item.contas));
          if (Array.isArray(item.itens)) acc = acc.concat(extractAccountsList(item.itens));
          if (Array.isArray(item.subcontas)) acc = acc.concat(extractAccountsList(item.subcontas));
          if (Array.isArray(item.filhos)) acc = acc.concat(extractAccountsList(item.filhos));
          // Keep container as synthetic only if it has a real name
          if (resolveAccountName(item)) {
            acc.push({ ...item, FL_SINTETICA_PLC: '1' });
          }
        } else {
          acc.push(item);
        }
      }
      return acc;
    }
    if (typeof input === 'object') {
      if (Array.isArray(input.contas)) return extractAccountsList(input.contas);
      if (Array.isArray(input.itens)) return extractAccountsList(input.itens);
      if (Array.isArray(input.data)) return extractAccountsList(input.data);
      if (Array.isArray(input.subcontas)) return extractAccountsList(input.subcontas);
      if (Array.isArray(input.retorno)) return extractAccountsList(input.retorno);
      const vals = Object.values(input);
      if (vals.length > 0 && typeof vals[0] === 'object') {
        return extractAccountsList(vals);
      }
    }
    return [];
  };

  // Check if a list of accounts has real, meaningful descriptions (Água, Energia, Salários, etc.)
  const hasRealDescriptions = (list: any[]): boolean => {
    if (!list || list.length === 0) return false;
    return list.some((it) => {
      const name = resolveAccountName(it);
      return (
        name.length > 0 &&
        !/^Conta\s+\d+$/i.test(name.trim()) &&
        !name.toLowerCase().includes('plano mestre')
      );
    });
  };

  // URL priority list:
  // We prioritize fetching with the specific idPlano first (defaulting to '0')!
  try {
    const planoTarget = (idPlano !== undefined && idPlano !== '') ? idPlano : '0';
    const baseCandidateQueries = [
      `acao=planocontas&idCondominio=${encodeURIComponent(idCondominio)}&comEstrutura=1&itensPorPagina=500`,
      `acao=planocontas/index&idCondominio=${encodeURIComponent(idCondominio)}&comEstrutura=1&itensPorPagina=500`,
      `acao=planocontas&idPlano=${encodeURIComponent(planoTarget)}&idCondominio=${encodeURIComponent(idCondominio)}&itensPorPagina=500`,
      `acao=contas&idPlano=${encodeURIComponent(planoTarget)}&idCondominio=${encodeURIComponent(idCondominio)}&itensPorPagina=500`,
      `acao=planocontas&itensPorPagina=500`,
    ];

    let bestList: any[] = [];
    let bestRawData: any = null;
    let lastError: string | undefined = undefined;

    for (const baseQuery of baseCandidateQueries) {
      let page = 1;
      let hasMore = true;
      let accumulatedForQuery: any[] = [];
      const seenPageKeys = new Set<string>();
      let lastDataForQuery: any = null;

      while (hasMore && page <= 10) {
        const url = `${baseUrl}?${baseQuery}${baseQuery.includes('?') ? '&' : (baseQuery ? '&' : '')}pagina=${page}`;
        const reqLog = {
          url,
          method: 'GET',
          requestBody: { idPlano, idCondominio, baseQuery, pagina: page },
          responseStatus: null as number | null,
          responseBody: null as any,
        };
        try {
          const response = await fetch(url, {
            method: 'GET',
            headers: getSuperlogicaHeaders(accessToken),
          });

          reqLog.responseStatus = response.status;
          const text = await response.text();
          reqLog.responseBody = text;

          useDebugStore.getState().addLog(reqLog);

          if (!response.ok) {
            lastError = `HTTP ${response.status}: ${text.slice(0, 150)}`;
            break;
          }

          let data: any;
          try {
            data = JSON.parse(text);
          } catch {
            break;
          }

          const extracted = extractAccountsList(data);
          if (extracted.length > 0) {
            let addedOnThisPage = 0;
            for (let i = 0; i < extracted.length; i++) {
              const entry = extracted[i];
              const entryKey = `${resolveAccountId(entry, i)}|${resolveAccountCode(entry, String(i))}|${resolveAccountName(entry)}`;
              if (!seenPageKeys.has(entryKey)) {
                seenPageKeys.add(entryKey);
                accumulatedForQuery.push(entry);
                addedOnThisPage++;
              }
            }
            lastDataForQuery = data;
            if (addedOnThisPage === 0 || extracted.length < 25) {
              hasMore = false;
            } else {
              page++;
            }
          } else {
            hasMore = false;
          }
        } catch (err: any) {
          lastError = err.message;
          useDebugStore.getState().addLog({
            ...reqLog,
            error: err.message,
          });
          break;
        }
      }

      if (accumulatedForQuery.length > 0) {
        // If this URL returned real accounts with descriptions, save and break IMMEDIATELY!
        if (hasRealDescriptions(accumulatedForQuery)) {
          bestList = accumulatedForQuery;
          bestRawData = lastDataForQuery;
          break;
        }
        // If we haven't found any real descriptions yet, keep the best candidate found so far
        if (bestList.length === 0 || (!hasRealDescriptions(bestList) && accumulatedForQuery.length > bestList.length)) {
          bestList = accumulatedForQuery;
          bestRawData = lastDataForQuery;
        }
      }
    }

    let lista = bestList;

    if (lista.length === 0) {
      return {
        contas: [],
        raw: bestRawData,
        error: lastError || 'Nenhuma conta contábil retornada pela API do Superlógica.',
      };
    }

    // If we have items with real names, filter out any nameless container wrappers
    const countWithRealNames = lista.filter((it) => resolveAccountName(it).length > 0).length;
    if (countWithRealNames > 0) {
      lista = lista.filter((it) => resolveAccountName(it).length > 0);
    }

    const contas: ContaAnalitica[] = lista.map((item: any, idx: number) => {
      const id = resolveAccountId(item, idx);
      const codigo = resolveAccountCode(item, id);

      // Prioritize resolved real name with descriptive words
      let nome = resolveAccountName(item, codigo);

      if (!nome) {
        nome = `Conta ${codigo}`;
      }

      // In Superlogica Condomínios: FL_SINTETICA_PLC === '1' means group/synthetic account (cannot receive expense)
      const isSintetica =
        item.FL_SINTETICA_PLC === '1' ||
        item.FL_SINTETICA_PLC === 1 ||
        item.FL_SINTETICA_PLC === true ||
        item.TIPO === 'S' ||
        item.tipo === 'sintetica';

      const categoria = detectCategoria(nome, codigo);

      return {
        id,
        codigo,
        nome,
        idPlano,
        tipo: isSintetica ? 'sintetica' : 'analitica',
        categoria,
        raw: item,
      };
    });

    if (contas.length > 0) {
      setCached(cacheKey, contas);
    }

    return { contas, raw: bestRawData };
  } catch (err: any) {
    return {
      contas: [],
      raw: null,
      error: `Falha de conexão com a Edge Function: ${err.message}`,
    };
  }
}

export interface ApropriacaoInputItem {
  conta: string;
  descricao?: string;
  complemento?: string;
  valor: number;
  idGrupoSaldo?: string;
  grupoSaldo?: string;
}

export interface RetencaoInputItem {
  id?: string;
  imposto: string; // ID or Code of tax (e.g. 1, 2, 3)
  nomeImposto?: string;
  aliquota?: string | number;
  valor: string | number;
  vencimento: string; // DD/MM/YYYY or MM/DD/YYYY
  reter: boolean;
  codigoBarras?: string;
  complemento?: string;
}

export interface DespesaParcelaInput {
  vencimento: string; // YYYY-MM-DD or DD/MM/YYYY or MM/DD/YYYY
  valor: string | number;
  formaPagamento?: string;
  numeroParcela?: number;
  totalParcelas?: number;
  codigoBarras?: string;
}

export interface SubmitDespesaInput {
  ID_CONDOMINIO_COND: string;
  ID_PLANODECONTAS_PLC: string;
  ID_CONTABANCO_CB?: string;
  ST_CONTA_CONT?: string;
  ST_DESCRICAO_CONT?: string;
  ST_DESCRICAO_DES: string; // Complemento / Descrição
  ST_NOME_CON?: string; // Fornecedor / Favorecido
  ID_CONTATO_CON?: string; // ID do Favorecido / Contato
  ID_FAVORECIDO_CON?: string; // ID do Favorecido
  ST_CPF_CON?: string; // CPF/CNPJ exato do Fornecedor (para desambiguar homônimos)
  ST_CNPJ_CON?: string;
  ST_NOMERECEBEDOR_FAV?: string;
  ST_CODIGOBARRAS_PDES?: string;
  DADOS_PAGAMENTOS?: string;
  VL_VALOR_DES: string | number;
  VL_VALORDOCUMENTO_DES?: string | number;
  DT_VENCIMENTO_DES: string; // MM/DD/YYYY or DD/MM/YYYY
  DT_DESPESA_DES?: string; // MM/DD/YYYY or DD/MM/YYYY
  ID_FORMA_PAG?: string;
  ID_FORMAPAGAMENTO_FPG?: string;
  ID_TIPO_DOC?: string;
  ST_SERIENOTA_DES?: string;
  ST_OBSERVACOES_DES?: string;
  FL_RECORRENTE_DES?: string | number; // -1, 0, 1, 2
  FL_RECORRENTEMANUAL_DES?: string | number;
  ST_DOCUMENTO_DES?: string;
  NM_PARCELAS?: string | number;
  NM_PARCELAINICIAL?: string | number;
  parcelas?: DespesaParcelaInput[];
  FL_MARCARPARAREMESSA?: string | number;
  IS_LIQUIDADA_IMEDIATA?: boolean;
  DT_LIQUIDACAO_PDES?: string;
  FL_LIQUIDAR_DES?: string;
  FL_PAGA_DES?: string;
  DT_LIQUIDACAO_DES?: string;
  DT_PAGAMENTO_PDES?: string;
  cadastrarComLiquidacao?: boolean;
  dataLiquidacao?: string;
  apropriacoes?: ApropriacaoInputItem[];
  ID_GRUPOSALDO_GS?: string;
  ST_NOMEGRUPOSALDO_GS?: string;
  retencoes?: RetencaoInputItem[];
  classificacaoTributaria?: string;
  servicoPrestado?: string;
  naturezaRendimento?: string;
  consumoMatricula?: string;
  unidadeConsumo?: string;
  diasConsumo?: string;
  totalConsumo?: string;
  codigoInstalacao?: string;
  valorDesconto?: string | number;
  valorJuros?: string | number;
  valorMulta?: string | number;
  valorLiquido?: string | number;
}

// Local storage caching for expenses removed - all data is strictly fetched from and managed via the Superlógica API
export function getLocalDespesas(_idCondominio?: string): DespesaItem[] {
  return [];
}

export function saveLocalDespesa(_item: DespesaItem): void {
  // No-op: strictly relying on Superlógica API
}

export function removeLocalDespesa(_id: string): void {
  // No-op: strictly relying on Superlógica API
}

/**
 * Valida se um código representa uma conta analítica hierárquica válida do plano de contas Superlógica
 * (ex: "2.1.1", "2.01.003", "2.3.10").
 * Rejeita IDs numéricos internos de plano de contas como "15", "8", "2", "0" ou máscaras inválidas como "2.0" / "2.".
 */
export function isValidAnalyticalAccountCode(code?: string | number | null): boolean {
  const trimmed = String(code ?? '').trim();
  if (!trimmed) return false;
  // Exige ao menos 3 níveis (ex.: "2.1.1", "2.01.003"); rejeita grupos de 1 ou 2 dígitos (ex.: "2", "2.1")
  if (!/^\d+(\.\d+){2,}$/.test(trimmed)) return false;
  if (/^\d+\.0+(\.0+)*$/.test(trimmed)) return false;
  return true;
}

/**
 * Retorna o primeiro candidato que seja um código de conta analítica hierárquico válido.
 */
export function pickValidAnalyticalAccountCode(...candidates: unknown[]): string {
  for (const candidate of candidates) {
    if (candidate === null || candidate === undefined) continue;
    const trimmed = String(candidate).trim();
    if (isValidAnalyticalAccountCode(trimmed)) {
      return trimmed;
    }
  }
  return '';
}

export async function submitDespesa(
  accessToken: string,
  payload: SubmitDespesaInput
): Promise<{ success: boolean; data?: any; error?: string }> {
  const baseUrl = getEdgeFunctionUrl();

  if (!payload.ID_CONDOMINIO_COND || payload.ID_CONDOMINIO_COND === '-1' || payload.ID_CONDOMINIO_COND === '0') {
    return {
      success: false,
      error: 'ID do condomínio não especificado ou inválido.',
    };
  }

  // Trava de segurança contábil: permite lançamento com vencimento ou data do documento em mês fechado,
  // mas bloqueia estritamente qualquer liquidação imediata em data igual ou anterior ao fechamento.
  const hasImmediateLiq = Boolean(
    payload.IS_LIQUIDADA_IMEDIATA ||
      payload.cadastrarComLiquidacao ||
      payload.FL_LIQUIDAR_DES === '1' ||
      payload.FL_PAGA_DES === '1' ||
      payload.DT_LIQUIDACAO_PDES ||
      payload.DT_LIQUIDACAO_DES ||
      payload.DT_PAGAMENTO_PDES ||
      payload.dataLiquidacao
  );
  if (hasImmediateLiq) {
    const closingDateIso = await resolveCondominioClosingDateIso(
      accessToken,
      String(payload.ID_CONDOMINIO_COND).trim()
    );
    if (closingDateIso) {
      const liqDateCandidate =
        payload.DT_LIQUIDACAO_PDES ||
        payload.DT_LIQUIDACAO_DES ||
        payload.DT_PAGAMENTO_PDES ||
        payload.dataLiquidacao ||
        payload.DT_DESPESA_DES ||
        payload.DT_VENCIMENTO_DES;
      const blockedMsg = checkDateAgainstClosingPeriod(
        liqDateCandidate,
        closingDateIso,
        'a data de liquidação'
      );
      if (blockedMsg) {
        return { success: false, error: blockedMsg };
      }
    }
  }

  const formaPag = String(payload.ID_FORMA_PAG ?? payload.ID_FORMAPAGAMENTO_FPG ?? '0');
  const rawPrimaryConta = String(payload.ST_CONTA_CONT || payload.ID_PLANODECONTAS_PLC || '').trim();

  // Validar códigos de conta analítica antes de enviar à Superlógica
  // Evita erro 500 "Conta categoria inválida : '15'" quando um ID numérico de plano de contas vaza para ST_CONTA_CONT
  if (payload.apropriacoes && payload.apropriacoes.length > 0) {
    for (const ap of payload.apropriacoes) {
      const candidate = String(ap.conta || rawPrimaryConta || '').trim();
      if (!isValidAnalyticalAccountCode(candidate)) {
        return {
          success: false,
          error: `Conta contábil inválida ("${candidate || 'não informada'}"). Selecione uma conta analítica válida no plano de contas (ex: 2.1.1) antes de lançar.`,
        };
      }
    }
  } else if (!isValidAnalyticalAccountCode(rawPrimaryConta)) {
    return {
      success: false,
      error: `Conta contábil inválida ("${rawPrimaryConta || 'não informada'}"). Selecione uma conta analítica válida no plano de contas (ex: 2.1.1) antes de lançar.`,
    };
  }

  const contaContabil = isValidAnalyticalAccountCode(rawPrimaryConta)
    ? rawPrimaryConta
    : String(payload.apropriacoes?.[0]?.conta || '').trim();
  const descricaoConta = String(payload.ST_DESCRICAO_CONT || contaContabil).trim();
  const fornecedor = String(payload.ST_NOME_CON || 'Fornecedor Diversos').trim();
  const parseMonetaryValue = (val: unknown): number => {
    if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
    if (val === null || val === undefined) return 0;
    const sanitized = String(val).trim().replace(/[^0-9.,-]/g, '');
    if (!sanitized || sanitized === '-') return 0;
    let parsed: number;
    if (sanitized.includes(',') && sanitized.includes('.')) {
      parsed =
        sanitized.lastIndexOf(',') > sanitized.lastIndexOf('.')
          ? parseFloat(sanitized.replace(/\./g, '').replace(',', '.'))
          : parseFloat(sanitized.replace(/,/g, ''));
    } else if (sanitized.includes(',')) {
      parsed = parseFloat(sanitized.replace(',', '.'));
    } else if (sanitized.includes('.')) {
      const parts = sanitized.split('.');
      parsed =
        parts.length === 2 && parts[1].length >= 1 && parts[1].length <= 2
          ? parseFloat(sanitized)
          : parseFloat(sanitized.replace(/\./g, ''));
    } else {
      parsed = parseFloat(sanitized);
    }
    return isNaN(parsed) ? 0 : parsed;
  };

  const valorNum = parseMonetaryValue(payload.VL_VALOR_DES);
  const flRec = payload.FL_RECORRENTE_DES !== undefined ? String(payload.FL_RECORRENTE_DES) : '-1';
  const flRecManual = flRec === '1' || flRec === '2' ? '1' : '0';

  let idContato = String(payload.ID_CONTATO_CON || payload.ID_FAVORECIDO_CON || '').trim();
  let idFavorecido = String(payload.ID_FAVORECIDO_CON || payload.ID_CONTATO_CON || '').trim();
  const cpfCnpjFornecedor = String(payload.ST_CPF_CON || payload.ST_CNPJ_CON || '').trim();
  const nomeRecebedor = String(payload.ST_NOMERECEBEDOR_FAV || fornecedor).trim();
  const parcelasList = Array.isArray(payload.parcelas) && payload.parcelas.length > 0 ? payload.parcelas : null;
  const numParcelas = parcelasList
    ? String(parcelasList.length)
    : payload.NM_PARCELAS
      ? String(payload.NM_PARCELAS)
      : '1';
  const parcelaInicialNum = payload.NM_PARCELAINICIAL !== undefined ? Math.max(1, parseInt(String(payload.NM_PARCELAINICIAL), 10) || 1) : 1;

  // If no valid numeric Superlógica contact ID was provided (or a temporary timestamp ID was passed),
  // automatically resolve or register the supplier (prioritizing exact CNPJ match when provided)
  if (!idContato || isTempLocalFavorecidoId(idContato)) {
    try {
      const resolvedId = await resolveOrCreateFavorecidoId(
        accessToken,
        String(payload.ID_CONDOMINIO_COND).trim(),
        fornecedor,
        formaPag,
        undefined,
        cpfCnpjFornecedor || undefined
      );
      if (resolvedId && !isTempLocalFavorecidoId(resolvedId)) {
        idContato = resolvedId;
        idFavorecido = resolvedId;
      }
    } catch (favErr) {
      console.warn('[submitDespesa] Auto-resolução do favorecido:', favErr);
    }
  }

  const firstParcelaVencSource = parcelasList?.[0]?.vencimento || payload.DT_VENCIMENTO_DES;
  const dtVenc = formatDataSuperlogica(firstParcelaVencSource);
  const dtDesp = formatDataSuperlogica(payload.DT_DESPESA_DES || firstParcelaVencSource);

  // Body structure according to official Superlógica API specification:
  // https://api.superlogica.net/v2/condor/despesas/
  const body: Record<string, any> = {
    acao: 'cadastrar_despesa',
    ID_CONDOMINIO_COND: String(payload.ID_CONDOMINIO_COND).trim(),
    ST_NOME_CON: fornecedor,
    ST_NOMERECEBEDOR_FAV: nomeRecebedor,
    DT_VENCIMENTOPRIMEIRAPARCELA: dtVenc,
    ID_FORMA_PAG: formaPag,
    NM_PARCELAS: numParcelas,
    DT_DESPESA_DES: dtDesp,
    FL_RECORRENTE_DES: flRec,
    FL_RECORRENTEMANUAL_DES: flRecManual,
    ST_DOCUMENTO_DES: payload.ST_DOCUMENTO_DES || '',
    ST_SERIENOTA_DES: payload.ST_SERIENOTA_DES || '',
    ID_TIPO_DOC: payload.ID_TIPO_DOC || '1',
    ST_OBSERVACOES_DES: payload.ST_OBSERVACOES_DES || '',
  };

  if (parcelaInicialNum > 1) {
    body.NM_PARCELAINICIAL = String(parcelaInicialNum);
  }

  // Handle Retenções de Impostos primeiro para conhecer o total retido antes de montar DESPESA_PARCELA
  const targetCreateGs = resolveDominantGrupoSaldo(
    payload.apropriacoes,
    payload.ID_GRUPOSALDO_GS || payload.ST_NOMEGRUPOSALDO_GS
  );
  let totalRetido = 0;
  let validRetsCount = 0;
  const retencaoDatesIso: string[] = [];
  if (payload.retencoes && payload.retencoes.length > 0) {
    const validRets = payload.retencoes.filter((ret) => {
      const vRet = parseMonetaryValue(ret.valor);
      return !!ret.imposto && vRet > 0;
    });

    if (validRets.length > 0) {
      validRetsCount = validRets.length;
      const parsedTotalDoc =
        payload.VL_VALORDOCUMENTO_DES !== undefined ? parseMonetaryValue(payload.VL_VALORDOCUMENTO_DES) : 0;
      const totalNf = parsedTotalDoc > 0 ? parsedTotalDoc : valorNum;
      body.VL_RV2_TOTALNF_DES = totalNf.toFixed(2);

      validRets.forEach((ret, idx) => {
        const vRet = parseMonetaryValue(ret.valor);
        if (ret.reter) {
          totalRetido = Math.round((totalRetido + vRet) * 100) / 100;
        }
        const vAliq = ret.aliquota ? parseFloat(String(ret.aliquota).replace(',', '.')) : undefined;
        const retVencSource = ret.vencimento || payload.DT_VENCIMENTO_DES;
        const retVencIso = normalizeSuperlogicaDateToIso(retVencSource);
        if (retVencIso) retencaoDatesIso.push(retVencIso);

        body[`RETENCOES[${idx}][ID_RV2_IMPOSTO_DES]`] = String(ret.imposto || '2');
        body[`RETENCOES[${idx}][DT_VENCIMENTO_PDES]`] = formatDataSuperlogica(retVencSource);
        body[`RETENCOES[${idx}][FL_RETERIMPOSTO_DES]`] = ret.reter ? '1' : '0';
        // Campo oficial exigido pela Superlógica para reconhecer e gerar a retenção
        body[`RETENCOES[${idx}][VL_RV2_VALORRETIDO_DES]`] = vRet.toFixed(2);
        body[`RETENCOES[${idx}][VL_VALOR_PDES]`] = vRet.toFixed(2);
        if (targetCreateGs.id !== '1') {
          body[`RETENCOES[${idx}][ID_GRUPOSALDO_GS]`] = targetCreateGs.id;
          body[`RETENCOES[${idx}][ST_NOMEGRUPOSALDO_GS]`] = targetCreateGs.nome;
        }
        if (ret.complemento) {
          body[`RETENCOES[${idx}][ST_COMPLEMENTO_PDES]`] = ret.complemento;
        }
        if (ret.codigoBarras) {
          body[`RETENCOES[${idx}][ST_CODIGOBARRAS_PDES]`] = ret.codigoBarras;
        }
        if (vAliq !== undefined && !isNaN(vAliq)) {
          body[`RETENCOES[${idx}][NM_ALIQUOTA_PDES]`] = vAliq.toString();
        }
      });
    }
  }

  let parcelasSum = 0;
  let firstParcelaValor = valorNum;
  const targetNetParcelas: number[] = [];
  if (parcelasList && parcelasList.length > 0) {
    parcelasList.forEach((parc, idx) => {
      const pVenc = formatDataSuperlogica(parc.vencimento || firstParcelaVencSource);
      const pVal = Math.round(parseMonetaryValue(parc.valor) * 100) / 100;
      const pForma = String(parc.formaPagamento ?? formaPag);
      targetNetParcelas.push(pVal);
      parcelasSum = Math.round((parcelasSum + pVal) * 100) / 100;
      if (idx === 0) firstParcelaValor = pVal;

      body[`DESPESA_PARCELA[${idx}][DT_VENCIMENTO_PDES]`] = pVenc;
      body[`DESPESA_PARCELA[${idx}][VL_VALOR_PDES]`] = pVal.toFixed(2);
      body[`DESPESA_PARCELA[${idx}][ID_FORMA_PAG]`] = pForma;
      body[`DESPESA_PARCELA[${idx}][ST_NOMERECEBEDOR_FAV]`] = nomeRecebedor;
      if (parc.numeroParcela !== undefined && parc.totalParcelas !== undefined) {
        body[`DESPESA_PARCELA[${idx}][ST_PARCELA_PDES]`] = `${parc.numeroParcela}/${parc.totalParcelas}`;
      }
      if (parc.codigoBarras && parc.codigoBarras.trim()) {
        body[`DESPESA_PARCELA[${idx}][ST_CODIGOBARRAS_PDES]`] = parc.codigoBarras.replace(/\D/g, '') || parc.codigoBarras.trim();
      }
      if (idContato && !isNaN(Number(idContato))) {
        body[`DESPESA_PARCELA[${idx}][ID_FAVORECIDO_CON]`] = idFavorecido || idContato;
      }
    });
    const firstParcBarcode = parcelasList[0]?.codigoBarras?.trim() || payload.ST_CODIGOBARRAS_PDES?.trim();
    if (firstParcBarcode) {
      body.ST_CODIGOBARRAS_PDES = firstParcBarcode.replace(/\D/g, '') || firstParcBarcode;
    }
  } else {
    body['DESPESA_PARCELA[0][DT_VENCIMENTO_PDES]'] = dtVenc;
    body['DESPESA_PARCELA[0][VL_VALOR_PDES]'] = valorNum.toFixed(2);
    body['DESPESA_PARCELA[0][ST_NOMERECEBEDOR_FAV]'] = nomeRecebedor;
    if (payload.ST_CODIGOBARRAS_PDES && payload.ST_CODIGOBARRAS_PDES.trim()) {
      const cleanBar = payload.ST_CODIGOBARRAS_PDES.replace(/\D/g, '') || payload.ST_CODIGOBARRAS_PDES.trim();
      body.ST_CODIGOBARRAS_PDES = cleanBar;
      body['DESPESA_PARCELA[0][ST_CODIGOBARRAS_PDES]'] = cleanBar;
    }
  }

  // Handle Consumo (Metragem / Energia / Água)
  if (payload.consumoMatricula) {
    const mat = payload.consumoMatricula.trim();
    body.ST_CONSUMOMATRICULA_DES = mat;
    body.ST_MATRICULA_DES = mat;
    body.ST_MATRICULA_CON = mat;
    body.CONSUMOMATRICULA = mat;
  }
  if (payload.unidadeConsumo) {
    const un = payload.unidadeConsumo.trim();
    const idUnidade = unidadeConsumoToFlag(un);
    body.FL_CONSUMOUNIDADE_DES = idUnidade;
    body.ID_UNIDADECONSUMO_DES = idUnidade;
    body.FL_UNIDADECONSUMO_DES = idUnidade;
    body.NM_UNIDADECONSUMO_DES = idUnidade;
    body.ID_UNIDADE_DES = idUnidade;
    body.ST_UNIDADECONSUMO_DES = un;
    body.ST_UNIDADE_DES = un;
    body.ST_UNIDADEMEDIDA_DES = un;
    body.ST_TIPOUNIDADE_DES = un;
    body.UNIDADECONSUMO = un;
  }
  if (payload.diasConsumo) {
    const dias = payload.diasConsumo.trim();
    body.NM_CONSUMODIAS_DES = dias;
    body.NM_DIASCONSUMO_DES = dias;
    body.ST_DIASCONSUMO_DES = dias;
    body.ST_CONSUMODIAS_DES = dias;
  }
  if (payload.totalConsumo) {
    const totalRaw = payload.totalConsumo.trim();
    const totalClean = totalRaw.replace(/\./g, '').replace(',', '.');
    body.NM_CONSUMOTOTAL_DES = totalClean;
    body.VL_TOTALCONSUMO_DES = totalClean;
    body.NM_TOTALCONSUMO_DES = totalClean;
    body.ST_TOTALCONSUMO_DES = totalRaw;
    body.VL_CONSUMOTOTAL_DES = totalClean;
    body.ST_CONSUMOTOTAL_DES = totalRaw;
    body.VL_CONSUMO_DES = totalClean;
    body.NM_CONSUMO_DES = totalClean;
    body.ST_CONSUMO_DES = totalRaw;
  }
  if (payload.codigoInstalacao) {
    const inst = payload.codigoInstalacao.trim();
    body.ST_CONSUMOCODIGOINSTALACAO_DES = inst;
    body.ST_CODIGOINSTALACAO_DES = inst;
    body.ST_INSTALACAO_DES = inst;
    body.ST_CODIGOINSTALACAO_CON = inst;
    body.ST_INSTALACAO_CON = inst;
    body.ST_CONSUMOINSTALACAO_DES = inst;
  }

  // Handle Tributação (EFD-Reinf / eSocial)
  if (payload.classificacaoTributaria) {
    body.ID_CLASSIFICACAOTRIBUTARIA_DES = payload.classificacaoTributaria.trim();
  }
  if (payload.servicoPrestado) {
    const serv = payload.servicoPrestado.trim();
    body.ID_CLASSSERVICOPRESTADO_DES = serv;
    body.ID_SERVICOPRESTADO_DES = serv;
  }
  if (payload.naturezaRendimento) {
    const nat = payload.naturezaRendimento.trim();
    body.ID_NATREND_DES = nat;
    body.ID_NATUREZARENDIMENTO_DES = nat;
  }

  // Handle Descontos, Juros e Multas
  if (payload.valorDesconto) {
    body.VL_DESCONTO_PDES = String(payload.valorDesconto).trim();
  }
  if (payload.valorJuros) {
    body.VL_JUROS_PDES = String(payload.valorJuros).trim();
  }
  if (payload.valorMulta) {
    body.VL_MULTA_PDES = String(payload.valorMulta).trim();
  }

  if (payload.VL_VALORDOCUMENTO_DES !== undefined && String(payload.VL_VALORDOCUMENTO_DES).trim() !== '') {
    body.VL_VALORDOCUMENTO_DES = String(payload.VL_VALORDOCUMENTO_DES);
  }

  // Suporte a cadastro com Liquidação / Pagamento imediato
  if (payload.FL_LIQUIDAR_DES === '1' || payload.FL_PAGA_DES === '1' || payload.DT_LIQUIDACAO_DES || payload.cadastrarComLiquidacao) {
    const dtLiq = formatDataSuperlogica(payload.DT_LIQUIDACAO_DES || payload.DT_PAGAMENTO_PDES || payload.dataLiquidacao || dtVenc);
    body.FL_LIQUIDAR_DES = '1';
    body.FL_PAGA_DES = '1';
    body.DT_LIQUIDACAO_DES = dtLiq;
    body.DT_PAGAMENTO_PDES = dtLiq;
    body.ST_LIQUIDAR_DES = '1';
    body.ST_SITUACAO_DES = '1';
    body['DESPESA_PARCELA[0][DT_LIQUIDACAO_PDES]'] = dtLiq;
    body['DESPESA_PARCELA[0][DT_PAGAMENTO_PDES]'] = dtLiq;
    body['DESPESA_PARCELA[0][FL_LIQUIDADA_PDES]'] = '1';
    body['DESPESA_PARCELA[0][FL_PAGA_PDES]'] = '1';
  }

  if (payload.ID_CONTABANCO_CB && payload.ID_CONTABANCO_CB !== 'principal' && payload.ID_CONTABANCO_CB !== 'fundo_reserva') {
    body.ID_CONTABANCO_CB = String(payload.ID_CONTABANCO_CB).trim();
  }

  if (payload.DADOS_PAGAMENTOS) {
    body.DADOS_PAGAMENTOS = payload.DADOS_PAGAMENTOS;
  }

  // Handle Appropriations
  let effectiveTotalValor = valorNum;
  if (payload.apropriacoes && payload.apropriacoes.length > 0) {
    let apropriacoesSum = 0;
    payload.apropriacoes.forEach((ap, idx) => {
      const cCont = String(ap.conta || contaContabil).trim();
      const dCont = String(ap.descricao || cCont).trim();
      const vAp = Math.round(parseMonetaryValue(ap.valor) * 100) / 100;
      apropriacoesSum = Math.round((apropriacoesSum + vAp) * 100) / 100;
      const gs = resolveGrupoSaldo(
        ap.idGrupoSaldo || ap.grupoSaldo || payload.ID_GRUPOSALDO_GS || payload.ST_NOMEGRUPOSALDO_GS
      );
      body[`APROPRIACAO[${idx}][ST_CONTA_CONT]`] = cCont;
      body[`APROPRIACAO[${idx}][ST_DESCRICAO_CONT]`] = dCont.startsWith(cCont) ? dCont : `${cCont} ${dCont}`.trim();
      body[`APROPRIACAO[${idx}][ST_COMPLEMENTO_APRO]`] =
        ap.complemento !== undefined ? ap.complemento : payload.ST_DESCRICAO_DES || '';
      body[`APROPRIACAO[${idx}][VL_VALOR_PDES]`] = vAp.toFixed(2);
      body[`APROPRIACAO[${idx}][ST_NOMEGRUPOSALDO_GS]`] = gs.nome;
      body[`APROPRIACAO[${idx}][ID_GRUPOSALDO_GS]`] = gs.id;
    });
    if (apropriacoesSum > 0) {
      effectiveTotalValor = apropriacoesSum;
      const expectedParcelasSum = Math.max(0, Math.round((apropriacoesSum - totalRetido) * 100) / 100);
      // Garante que a soma das parcelas informadas pelo usuário bata com o líquido esperado (apropriações - retenções)
      if (!parcelasList && numParcelas === '1') {
        body['DESPESA_PARCELA[0][VL_VALOR_PDES]'] = apropriacoesSum.toFixed(2);
      } else if (parcelasList && parcelasList.length > 0 && Math.abs(parcelasSum - expectedParcelasSum) >= 0.005) {
        return {
          success: false,
          error:
            totalRetido > 0
              ? `A soma das parcelas (R$ ${parcelasSum.toFixed(2).replace('.', ',')}) precisa ser igual ao valor líquido após retenções (R$ ${expectedParcelasSum.toFixed(2).replace('.', ',')}).`
              : `A soma das parcelas (R$ ${parcelasSum.toFixed(2).replace('.', ',')}) precisa ser igual ao valor total das apropriações (R$ ${apropriacoesSum.toFixed(2).replace('.', ',')}).`,
        };
      }
      if (body.VL_RV2_TOTALNF_DES && (!payload.VL_VALORDOCUMENTO_DES || parseMonetaryValue(payload.VL_VALORDOCUMENTO_DES) <= 0)) {
        body.VL_RV2_TOTALNF_DES = apropriacoesSum.toFixed(2);
      }
    }
  } else {
    const cCont = contaContabil;
    const dCont = String(descricaoConta).trim();
    const gs = resolveGrupoSaldo(payload.ID_GRUPOSALDO_GS || payload.ST_NOMEGRUPOSALDO_GS);
    const fallbackGross =
      parcelasList && parcelasSum > 0 ? Math.round((parcelasSum + totalRetido) * 100) / 100 : valorNum;
    effectiveTotalValor = fallbackGross;
    body['APROPRIACAO[0][ST_CONTA_CONT]'] = cCont;
    body['APROPRIACAO[0][ST_DESCRICAO_CONT]'] = dCont.startsWith(cCont) ? dCont : `${cCont} ${dCont}`.trim();
    body['APROPRIACAO[0][ST_COMPLEMENTO_APRO]'] = payload.ST_DESCRICAO_DES || '';
    body['APROPRIACAO[0][VL_VALOR_PDES]'] = fallbackGross.toFixed(2);
    body['APROPRIACAO[0][ST_NOMEGRUPOSALDO_GS]'] = gs.nome;
    body['APROPRIACAO[0][ID_GRUPOSALDO_GS]'] = gs.id;
  }

  // Regra da API POST /v2/condor/despesas da Superlógica:
  // A soma de DESPESA_PARCELA[*][VL_VALOR_PDES] precisa ser exatamente igual à soma de APROPRIACAO[*][VL_VALOR_PDES] (valor bruto)
  // antes de a Superlógica aplicar o abatimento das RETENCOES (FL_RETERIMPOSTO_DES = 1).
  // Por isso, quando há retenções em despesa parcelada, enviamos no POST o valor bruto proporcional por parcela
  // e, logo após a criação, verificamos/sincronizamos os valores líquidos exatos definidos na etapa 2.
  if (parcelasList && parcelasList.length > 0 && totalRetido > 0 && parcelasSum > 0) {
    const grossTarget = effectiveTotalValor;
    let grossAccum = 0;
    targetNetParcelas.forEach((netVal, idx) => {
      const grossShare =
        idx === targetNetParcelas.length - 1
          ? Math.max(0, Math.round((grossTarget - grossAccum) * 100) / 100)
          : Math.round((netVal + totalRetido * (netVal / parcelasSum)) * 100) / 100;
      grossAccum = Math.round((grossAccum + grossShare) * 100) / 100;
      body[`DESPESA_PARCELA[${idx}][VL_VALOR_PDES]`] = grossShare.toFixed(2);
    });
  }

  if (idContato && !isNaN(Number(idContato))) {
    body.ID_CONTATO_CON = idContato;
    body.ID_FAVORECIDO_CON = idFavorecido || idContato;
    if (!parcelasList) {
      body['DESPESA_PARCELA[0][ID_FAVORECIDO_CON]'] = idFavorecido || idContato;
    }
  }

  const reqLog = { url: baseUrl, method: 'POST', requestBody: body };
  console.log('%c[Superlógica API -> submitDespesa]', 'background: #2563eb; color: #fff; font-weight: bold; padding: 2px 6px; border-radius: 4px;', {
    condominio: payload.ID_CONDOMINIO_COND,
    fornecedor: payload.ST_NOME_CON,
    valor: payload.VL_VALOR_DES,
    vencimento: payload.DT_VENCIMENTO_DES,
    body,
  });

  try {
    const response = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: DEFAULT_SUPABASE_ANON_KEY,
        Authorization: `Bearer ${accessToken || DEFAULT_SUPABASE_ANON_KEY}`,
      },
      body: JSON.stringify(body),
    });

    const text = await response.text();
    
    useDebugStore.getState().addLog({
      ...reqLog,
      responseStatus: response.status,
      responseBody: text,
    });

    let data: any;
    try {
      data = JSON.parse(text);
    } catch {
      data = { rawText: text };
    }

    console.log('%c[Superlógica API <- Resposta submitDespesa]', 'background: #059669; color: #fff; font-weight: bold; padding: 2px 6px; border-radius: 4px;', {
      status: response.status,
      ok: response.ok,
      data,
    });

    const itemData = Array.isArray(data) ? data[0] : data;

    if (!response.ok) {
      const errMsg =
        itemData?.error ||
        itemData?.message ||
        itemData?.msg ||
        itemData?.description ||
        `Erro HTTP ${response.status}: ${text.slice(0, 200)}`;
      console.error('[Superlógica API Erro HTTP]', errMsg, { responseStatus: response.status, body, data });
      return {
        success: false,
        data,
        error: errMsg,
      };
    }

    const arrayErrorItem = Array.isArray(data)
      ? data.find((d: any) => d?.status && (String(d.status).startsWith('4') || String(d.status).startsWith('5')))
      : undefined;
    const errorTarget = arrayErrorItem || (itemData?.status && (String(itemData.status).startsWith('4') || String(itemData.status).startsWith('5')) ? itemData : undefined);

    if (errorTarget) {
      const errMsg = `Superlógica (Status ${errorTarget.status}): ${errorTarget.description || errorTarget.msg || errorTarget.message || 'Erro no processamento da despesa'}`;
      console.error('[Superlógica API Erro de Negócio]', errMsg, { errorTarget, body });
      return {
        success: false,
        data,
        error: errMsg,
      };
    }

    const createdDespesaId = itemData?.id_despesa_des || itemData?.data?.id_despesa_des || itemData?.ID_DESPESA_DES;
    const isMultiParcel = !!(parcelasList && parcelasList.length > 1);
    const expectedFirstDueIso = parcelasList?.[0]?.vencimento || payload.DT_VENCIMENTO_DES;
    const expectedFirstParcelaNum = parcelasList?.[0]?.numeroParcela ?? parcelaInicialNum;

    // IMPORTANTE: Em despesas parceladas (NM_PARCELAS > 1), o campo escalar `id_parcela_pdes` retornado
    // pelo POST /v2/condor/despesas/ corresponde frequentemente à ÚLTIMA parcela inserida (LAST_INSERT_ID).
    // Portanto, para despesas parceladas NUNCA confiamos no escalar `id_parcela_pdes`; só usamos o escalar em parcela única.
    let resolvedFirstParcelaId: string | undefined = !isMultiParcel
      ? cleanStr(
          itemData?.data?.despesa_parcela?.[0]?.id_parcela_pdes ||
          itemData?.despesa_parcela?.[0]?.id_parcela_pdes ||
          itemData?.id_parcela_pdes ||
          itemData?.data?.id_parcela_pdes ||
          itemData?.ID_PARCELA_PDES
        ) || undefined
      : undefined;

    const parseCleanParcelaId = (rawId: any): string =>
      String(rawId || '').replace(/^[pd]_/, '').split('_')[0].trim();

    const compareParcelasChronologically = (
      a: { parcelaAtual?: number; vencimento?: string; idParcela?: string },
      b: { parcelaAtual?: number; vencimento?: string; idParcela?: string }
    ): number => {
      if (a.parcelaAtual && b.parcelaAtual && a.parcelaAtual !== b.parcelaAtual) {
        return a.parcelaAtual - b.parcelaAtual;
      }
      const dateCmp = String(a.vencimento || '').localeCompare(String(b.vencimento || ''));
      if (dateCmp !== 0) return dateCmp;
      const numA = parseInt(parseCleanParcelaId(a.idParcela), 10);
      const numB = parseInt(parseCleanParcelaId(b.idParcela), 10);
      if (Number.isFinite(numA) && Number.isFinite(numB) && numA !== numB) {
        return numA - numB;
      }
      return String(a.idParcela || '').localeCompare(String(b.idParcela || ''));
    };

    const pickExactFirstParcela = (
      candidates: Array<{ idParcela?: string; vencimento?: string; parcelaAtual?: number; valor?: number; valorOriginal?: number }>
    ) => {
      const valid = candidates.filter((p) => {
        const cid = parseCleanParcelaId(p?.idParcela);
        return /^\d+$/.test(cid) && Number(cid) > 0;
      });
      if (valid.length === 0) return undefined;

      const sorted = [...valid].sort(compareParcelasChronologically);

      // 1. Correspondência exata de vencimento + número da 1ª parcela
      const exactBoth = sorted.find(
        (p) =>
          expectedFirstDueIso &&
          p.vencimento === expectedFirstDueIso &&
          p.parcelaAtual === expectedFirstParcelaNum
      );
      if (exactBoth) return exactBoth;

      // 2. Correspondência exata do vencimento da 1ª parcela (menor número / menor ID em empate)
      if (expectedFirstDueIso) {
        const exactDue = sorted.find((p) => p.vencimento === expectedFirstDueIso);
        if (exactDue) return exactDue;
      }

      // 3. Correspondência exata do número da 1ª parcela
      const exactNum = sorted.find((p) => p.parcelaAtual === expectedFirstParcelaNum);
      if (exactNum) return exactNum;

      // 4. Trava de segurança: se só encontramos 1 parcela de uma despesa multiparcela e ela tem
      // vencimento da última parcela (diferente da 1ª), nunca liquidar a parcela errada
      if (isMultiParcel && sorted.length === 1 && expectedFirstDueIso) {
        const onlyDue = String(sorted[0].vencimento || '').trim();
        if (onlyDue && onlyDue !== expectedFirstDueIso) {
          return undefined;
        }
      }

      return sorted[0];
    };

    // Busca todas as parcelas criadas para uma despesa parcelada cobrindo toda a janela de vencimentos
    let cachedCreatedDetalhe: { despesa?: DespesaItem; parcelas?: DespesaParcelaResumo[] } | null = null;
    const fetchAllCreatedParcelas = async (): Promise<DespesaParcelaResumo[]> => {
      if (!createdDespesaId) return [];
      const condoIdStr = String(payload.ID_CONDOMINIO_COND).trim();
      const despIdStr = String(createdDespesaId).replace(/^[pd]_/, '').split('_')[0].trim();

      const det = await fetchDespesaDetalhe(accessToken, condoIdStr, despIdStr);
      cachedCreatedDetalhe = det;

      const byId = new Map<string, DespesaParcelaResumo>();
      const addCandidate = (p: DespesaParcelaResumo | undefined) => {
        if (!p) return;
        const cid = parseCleanParcelaId(p.idParcela);
        if (!cid || byId.has(cid)) return;
        byId.set(cid, { ...p, idParcela: cid });
      };

      (det.parcelas || []).forEach(addCandidate);
      if (byId.size === 0 && det.despesa?.idParcela) {
        addCandidate({
          idParcela: parseCleanParcelaId(det.despesa.idParcela),
          vencimento: det.despesa.vencimento,
          valor: det.despesa.valor,
          valorOriginal: det.despesa.valorOriginal ?? det.despesa.valor,
          liquidada: det.despesa.liquidada,
          dataLiquidacao: det.despesa.dataLiquidacao,
          formaPagamento: det.despesa.formaPagamento,
          numParcela: det.despesa.numParcela,
          parcelaAtual: det.despesa.parcelaAtual,
          totalParcelas: det.despesa.totalParcelas,
        });
      }

      // Se ainda faltam parcelas (ex.: filtro de mês padrão da API omitiu a 1ª ou outras parcelas),
      // consulta explicitamente toda a janela de vencimentos da despesa parcelada
      const expectedCount = parcelasList?.length || 1;
      const hasFirstDue =
        !expectedFirstDueIso ||
        Array.from(byId.values()).some((p) => p.vencimento === expectedFirstDueIso);

      if (isMultiParcel && (byId.size < expectedCount || !hasFirstDue)) {
        const dueDates = (parcelasList || [])
          .map((p) => p.vencimento)
          .filter((d): d is string => Boolean(d && /^\d{4}-\d{2}-\d{2}$/.test(d)))
          .sort();

        const shiftIsoDays = (iso: string, days: number): string => {
          const [y, m, d] = iso.split('-').map(Number);
          const dt = new Date(Date.UTC(y, m - 1, d + days));
          return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
        };

        const rangeStartIso = dueDates[0] ? shiftIsoDays(dueDates[0], -10) : undefined;
        const rangeEndIso = dueDates[dueDates.length - 1]
          ? shiftIsoDays(dueDates[dueDates.length - 1], 10)
          : undefined;

        const wideQuery = new URLSearchParams({
          acao: 'despesas',
          idDespesa: despIdStr,
          idCondominio: condoIdStr,
          comStatus: 'todas',
          comParcelas: '1',
          itensPorPagina: '150',
        });
        if (rangeStartIso) wideQuery.set('dtInicio', formatDataSuperlogica(rangeStartIso));
        if (rangeEndIso) wideQuery.set('dtFim', formatDataSuperlogica(rangeEndIso));

        try {
          const wRes = await fetch(`${baseUrl}?${wideQuery.toString()}`, {
            method: 'GET',
            headers: getSuperlogicaHeaders(accessToken),
          });
          if (wRes.ok) {
            const wData = await wRes.json();
            const wRawList: any[] = Array.isArray(wData)
              ? wData
              : Array.isArray(wData?.data)
                ? wData.data
                : [];
            wRawList.forEach((row, idx) => {
              const rowDespId = cleanStr(row?.id_despesa_des);
              if (rowDespId && rowDespId !== despIdStr) return;
              const parsedItems = parseApiDespesaRaw(row, condoIdStr, idx);
              parsedItems.forEach((it) => {
                const cid = parseCleanParcelaId(it.idParcela || it.id);
                if (!cid || byId.has(cid)) return;
                byId.set(cid, {
                  idParcela: cid,
                  vencimento: it.vencimento,
                  valor: it.valor,
                  valorOriginal: it.valorOriginal ?? it.valor,
                  liquidada: it.liquidada,
                  dataLiquidacao: it.dataLiquidacao,
                  formaPagamento: it.formaPagamento,
                  numParcela: it.numParcela,
                  parcelaAtual: it.parcelaAtual,
                  totalParcelas: it.totalParcelas,
                });
              });
            });
          }
        } catch {
          // non-blocking
        }
      }

      return Array.from(byId.values()).sort(compareParcelasChronologically);
    };

    let fetchedCreatedParcelas: DespesaParcelaResumo[] | null = null;

    // Pós-criação para despesa parcelada com retenções:
    // Verifica os valores efetivamente gravados pela Superlógica nas parcelas e, se divergirem
    // dos valores líquidos exatos definidos pelo usuário na etapa 2 (ex.: abatimento concentrado na 1ª parcela
    // ou diferença de centavos), ajusta as parcelas via PUT preservando as retenções criadas.
    if (isMultiParcel && totalRetido > 0 && createdDespesaId) {
      try {
        const savedParcelas = await fetchAllCreatedParcelas();
        fetchedCreatedParcelas = savedParcelas;
        const det = cachedCreatedDetalhe || {};
        const firstMatched = pickExactFirstParcela(savedParcelas);
        if (firstMatched?.idParcela) {
          resolvedFirstParcelaId = firstMatched.idParcela;
        }
        if (savedParcelas.length === targetNetParcelas.length) {
          const needsParcelaSync = savedParcelas.some((sp, idx) => {
            const savedVal = sp.valorOriginal ?? sp.valor ?? 0;
            return Math.abs(savedVal - targetNetParcelas[idx]) >= 0.005;
          });

          if (needsParcelaSync) {
            const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
            const syncParcelas = savedParcelas.map((sp, idx) => {
              const cleanParcId = String(sp.idParcela || '').replace(/^[pd]_/, '').trim();
              const pObj: Record<string, string> = {
                DT_VENCIMENTO_PDES: formatDataSuperlogica(parcelasList![idx].vencimento || sp.vencimento),
                VL_VALOR_PDES: targetNetParcelas[idx].toFixed(2),
                ID_FORMA_PAG: String(parcelasList![idx].formaPagamento ?? formaPag),
              };
              if (cleanParcId) pObj.ID_PARCELA_PDES = cleanParcId;
              return pObj;
            });

            // Monta APROPRIACAO com soma idêntica ao total líquido das parcelas (parcelasSum),
            // preservando ID_APROPRIACAO_APRO quando disponível e sem enviar RETENCOES para manter os tributos intactos.
            const existingNormalApro = (det.despesa?.apropriacoes || []).filter(
              (a) => !a.especial && a.contaContabil
            );
            let syncApro: Record<string, string>[] = [];
            if (existingNormalApro.length > 0) {
              const rawSum = existingNormalApro.reduce((acc, a) => acc + Math.max(0, Number(a.valor || 0)), 0);
              let accNet = 0;
              syncApro = existingNormalApro.map((ap, idx) => {
                let apVal: number;
                if (idx === existingNormalApro.length - 1) {
                  apVal = round2(Math.max(0, parcelasSum - accNet));
                } else if (rawSum > 0) {
                  apVal = round2((Math.max(0, Number(ap.valor || 0)) / rawSum) * parcelasSum);
                } else {
                  apVal = round2(parcelasSum / existingNormalApro.length);
                }
                accNet = round2(accNet + apVal);
                const gs = resolveGrupoSaldo(ap.idGrupoSaldo || ap.grupoSaldo || payload.ID_GRUPOSALDO_GS || payload.ST_NOMEGRUPOSALDO_GS);
                const item: Record<string, string> = {
                  ST_CONTA_CONT: ap.contaContabil,
                  ST_DESCRICAO_CONT: `${ap.contaContabil} ${ap.descricaoConta || ''}`.trim(),
                  ST_COMPLEMENTO_APRO: ap.complemento || payload.ST_DESCRICAO_DES || '',
                  VL_VALOR_PDES: apVal.toFixed(2),
                  ID_GRUPOSALDO_GS: gs.id,
                  ST_NOMEGRUPOSALDO_GS: gs.nome,
                };
                if (ap.id) item.ID_APROPRIACAO_APRO = String(ap.id);
                return item;
              });
            } else if (payload.apropriacoes && payload.apropriacoes.length > 0) {
              const rawSum = payload.apropriacoes.reduce((acc, a) => acc + Math.max(0, parseMonetaryValue(a.valor)), 0);
              let accNet = 0;
              syncApro = payload.apropriacoes.map((ap, idx) => {
                const cCont = String(ap.conta || contaContabil).trim();
                const dCont = String(ap.descricao || cCont).trim();
                let apVal: number;
                if (idx === payload.apropriacoes!.length - 1) {
                  apVal = round2(Math.max(0, parcelasSum - accNet));
                } else if (rawSum > 0) {
                  apVal = round2((Math.max(0, parseMonetaryValue(ap.valor)) / rawSum) * parcelasSum);
                } else {
                  apVal = round2(parcelasSum / payload.apropriacoes!.length);
                }
                accNet = round2(accNet + apVal);
                const gs = resolveGrupoSaldo(ap.idGrupoSaldo || ap.grupoSaldo || payload.ID_GRUPOSALDO_GS || payload.ST_NOMEGRUPOSALDO_GS);
                return {
                  ST_CONTA_CONT: cCont,
                  ST_DESCRICAO_CONT: dCont.startsWith(cCont) ? dCont : `${cCont} ${dCont}`.trim(),
                  ST_COMPLEMENTO_APRO:
                    ap.complemento !== undefined ? ap.complemento : payload.ST_DESCRICAO_DES || '',
                  VL_VALOR_PDES: apVal.toFixed(2),
                  ID_GRUPOSALDO_GS: gs.id,
                  ST_NOMEGRUPOSALDO_GS: gs.nome,
                };
              });
            } else {
              const gs = resolveGrupoSaldo(payload.ID_GRUPOSALDO_GS || payload.ST_NOMEGRUPOSALDO_GS);
              syncApro = [
                {
                  ST_CONTA_CONT: contaContabil,
                  ST_DESCRICAO_CONT: String(descricaoConta).trim().startsWith(contaContabil)
                    ? String(descricaoConta).trim()
                    : `${contaContabil} ${String(descricaoConta).trim()}`.trim(),
                  ST_COMPLEMENTO_APRO: payload.ST_DESCRICAO_DES || '',
                  VL_VALOR_PDES: parcelasSum.toFixed(2),
                  ID_GRUPOSALDO_GS: gs.id,
                  ST_NOMEGRUPOSALDO_GS: gs.nome,
                },
              ];
            }

            const syncPayload: Record<string, any> = {
              acao: 'despesas/index',
              ID_CONDOMINIO_COND: String(payload.ID_CONDOMINIO_COND).trim(),
              ID_DESPESA_DES: String(createdDespesaId),
              ID_PLANOCONTA_PLC: contaContabil,
              ST_NOME_CON: fornecedor,
              ST_NOMERECEBEDOR_FAV: nomeRecebedor,
              DT_DESPESA_DES: dtDesp,
              ID_FORMA_PAG: formaPag,
              FL_RECORRENTE_DES: flRec,
              FL_RECORRENTEMANUAL_DES: flRecManual,
              ID_TIPO_DOC: payload.ID_TIPO_DOC || '1',
              ST_DOCUMENTO_DES: payload.ST_DOCUMENTO_DES || '',
              VL_RV2_TOTALNF_DES: effectiveTotalValor.toFixed(2),
              DESPESA_PARCELA: syncParcelas,
              APROPRIACAO: syncApro,
            };
            if (payload.ST_SERIENOTA_DES) syncPayload.ST_SERIENOTA_DES = payload.ST_SERIENOTA_DES;
            if (idContato && !isNaN(Number(idContato))) {
              syncPayload.ID_CONTATO_CON = idContato;
            }
            if (payload.ID_CONTABANCO_CB && payload.ID_CONTABANCO_CB !== 'principal' && payload.ID_CONTABANCO_CB !== 'fundo_reserva') {
              syncPayload.ID_CONTABANCO_CB = String(payload.ID_CONTABANCO_CB).trim();
            }

            const syncRes = await fetch(baseUrl, {
              method: 'PUT',
              headers: getSuperlogicaHeaders(accessToken),
              body: JSON.stringify(syncPayload),
            });
            const syncText = await syncRes.text();
            useDebugStore.getState().addLog({
              url: baseUrl,
              method: 'PUT',
              requestBody: syncPayload,
              responseStatus: syncRes.status,
              responseBody: syncText,
            });
            clearSuperlogicaCache();
          }
        }
      } catch (syncErr) {
        console.warn('[submitDespesa] Sincronização pós-criação de parcelas líquidas:', syncErr);
      }
    }

    // Pós-criação: a Superlógica cria as despesas filhas de retenção sempre no saldo Ordinário (id=1).
    // Quando a despesa principal é apropriada em Fundo de Reserva (3) ou Extraordinário / Taxa Extra (2),
    // sincroniza automaticamente o Grupo de Saldo de todas as retenções vinculadas.
    if (validRetsCount > 0 && targetCreateGs.id !== '1' && createdDespesaId) {
      try {
        await syncLinkedRetencoesGrupoSaldo(accessToken, {
          idCondominio: String(payload.ID_CONDOMINIO_COND).trim(),
          idDespesaOrigem: String(createdDespesaId),
          targetGrupoSaldo: targetCreateGs,
          dataEmissaoIso: normalizeSuperlogicaDateToIso(payload.DT_DESPESA_DES) || undefined,
          dataVencimentoIso: normalizeSuperlogicaDateToIso(payload.DT_VENCIMENTO_DES) || undefined,
          extraDatesIso: retencaoDatesIso,
          retryIfEmpty: true,
        });
      } catch (gsSyncErr) {
        console.warn('[submitDespesa] Sincronização pós-criação do Grupo de Saldo nas retenções:', gsSyncErr);
      }
    }

    // If marked as already paid (immediate liquidation / "Liquidar primeira parcela"), trigger liquidation strictly on the 1st parcel
    if (payload.IS_LIQUIDADA_IMEDIATA) {
      let createdParcelaId = resolvedFirstParcelaId;

      // Para despesa parcelada, SEMPRE localizamos a 1ª parcela real (por vencimento, nº da parcela e menor ID numérico)
      // evitando liquidar a última parcela cujo ID costuma vir no campo escalar `id_parcela_pdes` do POST.
      if (isMultiParcel && createdDespesaId) {
        try {
          const allCreatedParcelas =
            fetchedCreatedParcelas && fetchedCreatedParcelas.length > 0
              ? fetchedCreatedParcelas
              : await fetchAllCreatedParcelas();

          // Fallback extra: se o próprio POST retornou a lista completa `despesa_parcela` com todas as parcelas
          const postParcelasRaw: any[] = Array.isArray(itemData?.data?.despesa_parcela)
            ? itemData.data.despesa_parcela
            : Array.isArray(itemData?.despesa_parcela)
              ? itemData.despesa_parcela
              : Array.isArray(data) && data.length >= (parcelasList?.length || 2)
                ? data
                : [];

          const parsedPostParcelas = postParcelasRaw.map((rp: any) => {
            const rawNumStr = cleanStr(rp?.st_parcela_pdes || rp?.ST_PARCELA_PDES || rp?.num_parcela);
            const numMatch = rawNumStr.match(/^(\d+)/);
            return {
              idParcela: parseCleanParcelaId(rp?.id_parcela_pdes || rp?.ID_PARCELA_PDES || rp?.data?.id_parcela_pdes),
              vencimento: normalizeSuperlogicaDateToIso(rp?.dt_vencimento_pdes || rp?.DT_VENCIMENTO_PDES) || undefined,
              parcelaAtual: numMatch ? parseInt(numMatch[1], 10) : undefined,
            };
          });

          const bestFirst =
            pickExactFirstParcela(allCreatedParcelas) ||
            pickExactFirstParcela(parsedPostParcelas);

          createdParcelaId = bestFirst?.idParcela || undefined;
        } catch {
          createdParcelaId = undefined;
        }
      }

      if (createdParcelaId || (!isMultiParcel && createdDespesaId)) {
        const parsedValorLiquido = parseMonetaryValue(payload.valorLiquido);
        const descVal = parseMonetaryValue(payload.valorDesconto);
        const jurVal = parseMonetaryValue(payload.valorJuros);
        const mulVal = parseMonetaryValue(payload.valorMulta);
        const valorLiquidoParaBaixa = isMultiParcel
          ? Math.max(0, Math.round((firstParcelaValor - descVal + jurVal + mulVal) * 100) / 100)
          : parsedValorLiquido > 0
            ? parsedValorLiquido
            : Math.max(0, Math.round((effectiveTotalValor - totalRetido) * 100) / 100);
        try {
          await liquidarDespesa(accessToken, {
            idCondominio: payload.ID_CONDOMINIO_COND,
            idDespesa: createdDespesaId ? String(createdDespesaId) : undefined,
            idParcela: createdParcelaId ? String(createdParcelaId) : undefined,
            valor: valorLiquidoParaBaixa,
            dataLiquidacao: payload.DT_LIQUIDACAO_PDES || payload.DT_DESPESA_DES,
            formaPagamento: parcelasList?.[0]?.formaPagamento || formaPag,
            idContaBancaria:
              payload.ID_CONTABANCO_CB &&
              payload.ID_CONTABANCO_CB !== 'principal' &&
              payload.ID_CONTABANCO_CB !== 'fundo_reserva'
                ? String(payload.ID_CONTABANCO_CB).trim()
                : undefined,
            valorDesconto: descVal > 0 ? descVal : undefined,
            valorJuros: jurVal > 0 ? jurVal : undefined,
            valorMulta: mulVal > 0 ? mulVal : undefined,
          });
        } catch {
          // non-blocking
        }
      }
    }

    return { success: true, data };
  } catch (err: any) {
    console.error('[Superlógica API Exception]', err);
    useDebugStore.getState().addLog({
      ...reqLog,
      responseStatus: null,
      responseBody: null,
      error: err.message,
    });
    return {
      success: false,
      error: `Erro ao enviar despesa: ${err.message}.`,
    };
  }
}

export function formatDataSuperlogica(isoOrDateStr?: string | Date | number): string {
  if (!isoOrDateStr) return '';
  if (isoOrDateStr instanceof Date) {
    if (isNaN(isoOrDateStr.getTime())) return '';
    const m = String(isoOrDateStr.getMonth() + 1).padStart(2, '0');
    const d = String(isoOrDateStr.getDate()).padStart(2, '0');
    const y = isoOrDateStr.getFullYear();
    return `${m}/${d}/${y}`;
  }
  const trimmed = String(isoOrDateStr).trim();
  if (!trimmed) return '';

  // If format is YYYY-MM-DD or YYYY/MM/DD
  if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(trimmed)) {
    const parts = trimmed.split(/[-/]/);
    const ano = parts[0];
    const mes = parts[1].padStart(2, '0');
    const dia = parts[2].substring(0, 2).padStart(2, '0');
    return `${mes}/${dia}/${ano}`;
  }

  // If format is DD/MM/YYYY or MM/DD/YYYY
  if (/^\d{1,2}\/\d{1,2}\/\d{4}/.test(trimmed)) {
    const [p1, p2, anoRaw] = trimmed.split('/');
    const ano = anoRaw.substring(0, 4);
    const n1 = parseInt(p1, 10);
    const n2 = parseInt(p2, 10);
    if (n1 > 12) {
      // p1 is day (n1), p2 is month (n2) (DD/MM/YYYY) -> convert to MM/DD/YYYY
      return `${String(n2).padStart(2, '0')}/${String(n1).padStart(2, '0')}/${ano}`;
    }
    if (n2 > 12) {
      // p1 is month (n1), p2 is day (n2) (MM/DD/YYYY)
      return `${String(n1).padStart(2, '0')}/${String(n2).padStart(2, '0')}/${ano}`;
    }
    // Ambiguous: default to Brazilian DD/MM/YYYY converted to MM/DD/YYYY
    return `${String(n2).padStart(2, '0')}/${String(n1).padStart(2, '0')}/${ano}`;
  }

  // If format is DD-MM-YYYY
  if (/^\d{1,2}-\d{1,2}-\d{4}/.test(trimmed)) {
    const [p1, p2, anoRaw] = trimmed.split('-');
    const ano = anoRaw.substring(0, 4);
    const n1 = parseInt(p1, 10);
    const n2 = parseInt(p2, 10);
    if (n1 > 12) {
      return `${String(n2).padStart(2, '0')}/${String(n1).padStart(2, '0')}/${ano}`;
    }
    return `${String(n2).padStart(2, '0')}/${String(n1).padStart(2, '0')}/${ano}`;
  }

  return trimmed;
}

export function normalizeSuperlogicaDateToIso(dStr?: string): string {
  if (!dStr) return '';
  const trimmed = String(dStr).trim();

  // Already ISO: YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return trimmed.slice(0, 10);
  }

  // Format: A/B/YYYY or A-B-YYYY
  const match = trimmed.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (match) {
    const part1 = parseInt(match[1], 10);
    const part2 = parseInt(match[2], 10);
    const year = match[3];

    let month: number;
    let day: number;

    if (part1 > 12) {
      // First part > 12: Must be DD/MM/YYYY (Brazilian)
      day = part1;
      month = part2;
    } else if (part2 > 12) {
      // Second part > 12: Must be MM/DD/YYYY (Superlogica API output, e.g. 09/17/2026)
      month = part1;
      day = part2;
    } else {
      // Both <= 12: Superlogica Condor JSON responses are standard MM/DD/YYYY
      // (e.g. 09/05/2026 is September 5th, 2026)
      month = part1;
      day = part2;
    }

    month = Math.max(1, Math.min(12, month));
    day = Math.max(1, Math.min(31, day));

    const mm = String(month).padStart(2, '0');
    const dd = String(day).padStart(2, '0');
    return `${year}-${mm}-${dd}`;
  }

  return trimmed;
}

export function formatToSuperlogicaApiDate(dateStr?: string): string {
  if (!dateStr) return '';
  const trimmed = String(dateStr).trim();

  // If ISO YYYY-MM-DD -> MM/DD/YYYY
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    const [y, m, d] = trimmed.split('-');
    return `${m}/${d}/${y}`;
  }

  // If DD/MM/YYYY with day > 12 -> MM/DD/YYYY
  const match = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (match) {
    const p1 = parseInt(match[1], 10);
    const p2 = parseInt(match[2], 10);
    const year = match[3];
    if (p1 > 12) {
      return `${String(p2).padStart(2, '0')}/${String(p1).padStart(2, '0')}/${year}`;
    }
    return trimmed;
  }

  return trimmed;
}

function parseSafeNumber(value: any): number {
  if (value === null || value === undefined || value === '') return 0;
  const parsed = parseFloat(String(value).replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : 0;
}

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function cleanStr(value: any): string | undefined {
  if (value === null || value === undefined) return undefined;
  const s = String(value).trim();
  if (!s || s === '0000-00-00' || s === '00/00/0000') return undefined;
  return s;
}

function formatConsumoNumber(value: any): string | undefined {
  if (value === null || value === undefined) return undefined;
  const raw = String(value).trim();
  if (!raw) return undefined;
  const num = parseFloat(raw.replace(',', '.'));
  if (!Number.isFinite(num) || num === 0) return undefined;
  // Remove trailing unnecessary zeros (e.g. "1.0000000000" -> "1", "12.500000" -> "12,5")
  const formatted = Number(num.toFixed(4)).toString().replace('.', ',');
  return formatted;
}

export function unidadeConsumoToFlag(rawVal?: string | number | null): string {
  if (rawVal === null || rawVal === undefined) return '0';
  const s = String(rawVal).trim().toLowerCase();
  if (!s) return '0';
  if (s === '1' || s.includes('kw')) return '1';
  if (s === '2' || s.includes('min')) return '2';
  return '0';
}

export function normalizeUnidadeConsumo(rawVal: any, hasOtherConsumoData: boolean): string | undefined {
  if (rawVal === null || rawVal === undefined) return undefined;
  const s = String(rawVal).trim();
  if (!s) return undefined;
  if (s === '0') return hasOtherConsumoData ? 'M³' : undefined;
  if (s === '1') return 'Kw/H';
  if (s === '2') return 'Min';
  const low = s.toLowerCase();
  if (low.includes('kw')) return 'Kw/H';
  if (low.includes('min')) return 'Min';
  if (low.includes('m³') || low.includes('m3')) return 'M³';
  return s;
}

function extractDespesaExtraFields(source: any, parentRaw: any, valorFinal: number) {
  const getField = (...keys: string[]) => {
    for (const k of keys) {
      if (source && source[k] !== undefined && source[k] !== null && String(source[k]).trim() !== '') {
        return source[k];
      }
      if (parentRaw && parentRaw[k] !== undefined && parentRaw[k] !== null && String(parentRaw[k]).trim() !== '') {
        return parentRaw[k];
      }
    }
    return undefined;
  };

  const valorDesconto = Math.abs(parseSafeNumber(getField('vl_desconto_pdes', 'vl_desconto_des')));
  const valorJuros = Math.abs(parseSafeNumber(getField('vl_juros_pdes', 'vl_juros_des')));
  const valorMulta = Math.abs(parseSafeNumber(getField('vl_multa_pdes', 'vl_multa_des')));
  const rawTotalEspeciais = getField('vl_totalespeciais_pdes');
  const valorTotalEspeciais = rawTotalEspeciais !== undefined
    ? parseSafeNumber(rawTotalEspeciais)
    : roundMoney(valorDesconto - valorJuros - valorMulta);

  // Na API Superlógica: vl_valor_pdes é o valor líquido/final; vl_totalespeciais_pdes = desconto - juros - multa
  let valorOriginal = valorFinal;
  if (rawTotalEspeciais !== undefined && Math.abs(valorTotalEspeciais) > 0.0001) {
    valorOriginal = roundMoney(valorFinal + valorTotalEspeciais);
  } else if (valorDesconto > 0 || valorJuros > 0 || valorMulta > 0) {
    valorOriginal = roundMoney(valorFinal + valorDesconto - valorJuros - valorMulta);
  }
  if (valorOriginal < 0) valorOriginal = valorFinal;

  // Tributos & encargos fiscais
  const valorTributo = parseSafeNumber(getField('vl_tributo_pdes'));
  const valorTributoMulta = parseSafeNumber(getField('vl_tributomulta_pdes'));
  const valorTributoEncargos = parseSafeNumber(getField('vl_tributoencargos_pdes'));
  const valorOutrasEntidades = parseSafeNumber(getField('vl_outrasentidades_pdes'));

  // Retenções de Impostos (RV2) e Valor do Documento
  const valorTotalNf = parseSafeNumber(getField('vl_valordocumento_des', 'vl_rv2_totalnf_des', 'vl_documento_des'));
  const valorRetido = parseSafeNumber(getField('vl_rv2_valorretido_des'));
  const valorMaoDeObra = parseSafeNumber(getField('vl_rv2_maodeobra_des'));
  const valorMaterial = parseSafeNumber(getField('vl_rv2_material_des'));
  const valorSubempreitada = parseSafeNumber(getField('vl_rv2_subempreitada_des'));
  const flReterImposto = cleanStr(getField('fl_reterimposto_des'));
  const reterImposto = flReterImposto === '1' ? true : flReterImposto === '0' ? false : undefined;
  const idOrigemRetencaoRaw = cleanStr(getField('id_rv2_origem_des', 'id_origemretencao_des'));
  const idOrigemRetencao = idOrigemRetencaoRaw && idOrigemRetencaoRaw !== '0' ? idOrigemRetencaoRaw : undefined;
  const idImpostoRetencaoRaw = cleanStr(getField('id_rv2_imposto_des'));
  const idImpostoRetencao = idImpostoRetencaoRaw && idImpostoRetencaoRaw !== '0' ? idImpostoRetencaoRaw : undefined;

  // Consumo (Água, Energia, Gás / Medição)
  const consumoMatricula = cleanStr(getField(
    'st_consumomatricula_des',
    'ST_CONSUMOMATRICULA_DES',
    'st_matricula_des',
    'st_matricula_con',
    'consumomatricula'
  ));
  const diasConsumoRaw = cleanStr(getField(
    'nm_consumodias_des',
    'nm_diasconsumo_des',
    'nu_diasconsumo_des',
    'st_diasconsumo_des',
    'st_consumodias_des'
  ));
  const diasConsumo = diasConsumoRaw && diasConsumoRaw !== '0' ? diasConsumoRaw : undefined;
  const totalConsumo = formatConsumoNumber(getField(
    'nm_consumototal_des',
    'vl_totalconsumo_des',
    'vl_consumototal_des',
    'vl_consumo_des',
    'nm_totalconsumo_des',
    'st_totalconsumo_des'
  ));
  const codigoInstalacao = cleanStr(getField(
    'st_consumocodigoinstalacao_des',
    'st_codigoinstalacao_des',
    'st_instalacao_des',
    'st_consumoinstalacao_des'
  ));
  const hasOtherConsumoData = !!(consumoMatricula || diasConsumo || totalConsumo || codigoInstalacao);
  const unidadeConsumo = normalizeUnidadeConsumo(
    getField(
      'st_unidadeconsumo_des',
      'fl_consumounidade_des',
      'id_unidadeconsumo_des',
      'st_unidade_des'
    ),
    hasOtherConsumoData
  );

  // Parse apropriações
  const rawAproSource = source?.apropriacao ?? parentRaw?.apropriacao;
  const rawAproList: any[] = Array.isArray(rawAproSource)
    ? rawAproSource
    : rawAproSource && typeof rawAproSource === 'object'
      ? Object.values(rawAproSource).filter((a) => a && typeof a === 'object')
      : [];

  const apropriacoes: DespesaApropriacaoItem[] = rawAproList
    .filter((ap) => ap && typeof ap === 'object')
    .map((ap) => {
      const especial = String(ap.fl_especial_apro ?? '0') === '1';
      const rawVal = parseSafeNumber(ap.vl_valor_apro ?? ap.vl_valor_pdes);
      let valorMonetario = rawVal;
      let proporcao: number | undefined = undefined;

      if (!especial && Math.abs(rawVal) <= 1.0001 && valorOriginal > 0) {
        proporcao = rawVal;
        valorMonetario = roundMoney(rawVal * valorOriginal);
      } else {
        valorMonetario = roundMoney(rawVal);
      }

      return {
        id: cleanStr(ap.id_apropriacao_apro),
        contaContabil: cleanStr(ap.st_conta_cont) || '',
        descricaoConta: cleanStr(ap.st_descricao_cont) || cleanStr(ap.st_conta_cont) || '',
        complemento: cleanStr(ap.st_complemento_apro),
        valor: valorMonetario,
        proporcao,
        especial,
        grupoSaldo: cleanStr(ap.st_nomegruposaldo_gs),
        idGrupoSaldo: cleanStr(ap.id_gruposaldo_gs),
        referencia: cleanStr(ap.st_referencia_apro),
      };
    });

  const primaryApro = apropriacoes.find((a) => !a.especial && a.contaContabil) || apropriacoes.find((a) => a.contaContabil) || apropriacoes[0];

  const tipoDocumento =
    resolveTipoDocumentoId(
      getField('id_tipo_doc', 'id_tipodocumento_doc', 'st_tipo_doc', 'st_descricao_doc', 'st_tipodocumento_doc')
    ) || cleanStr(getField('id_tipo_doc'));
  const tipoDocumentoNome = tipoDocumento ? getTipoDocumentoNome(tipoDocumento) : undefined;

  const rawDocsPendentes = source?.documentos_pendentes ?? parentRaw?.documentos_pendentes;
  const documentosPendentes = Array.isArray(rawDocsPendentes)
    ? rawDocsPendentes
        .filter((d: any) => d && (d.descricao || d.st_descricao_eti))
        .map((d: any) => ({
          descricao: String(d.descricao || d.st_descricao_eti),
          idEtiqueta: cleanStr(d.id_etiqueta_eti),
        }))
    : undefined;

  const rawArquivos = source?.arquivos ?? parentRaw?.arquivos;
  const arquivos = Array.isArray(rawArquivos) && rawArquivos.length > 0 ? rawArquivos : undefined;

  const idChequeRaw = cleanStr(getField('id_cheque_pdes', 'st_cheque_pdes'));
  const idBorderoRaw = cleanStr(getField('id_bordero_bor'));
  const idContaBancariaRaw = cleanStr(getField('id_contabanco_cb'));
  const nomeBanco = cleanStr(getField('st_nome_banc'));
  const agencia = cleanStr(getField('st_numero_agb', 'st_agencia_cb'));
  const contaBancaria = cleanStr(getField('st_conta_cb'));
  let descricaoContaBancaria = cleanStr(getField('st_descricao_cb'));
  if (!descricaoContaBancaria && (nomeBanco || contaBancaria)) {
    descricaoContaBancaria = nomeBanco
      ? (contaBancaria ? `${nomeBanco} (Ag: ${agencia || '-'} CC: ${contaBancaria})` : nomeBanco)
      : `CC: ${contaBancaria}${agencia ? ` (Ag: ${agencia})` : ''}`;
  }

  return {
    primaryApro,
    apropriacoes: apropriacoes.length > 0 ? apropriacoes : undefined,
    valorOriginal,
    valorDesconto: valorDesconto > 0 ? valorDesconto : undefined,
    valorJuros: valorJuros > 0 ? valorJuros : undefined,
    valorMulta: valorMulta > 0 ? valorMulta : undefined,
    valorTotalEspeciais: Math.abs(valorTotalEspeciais) > 0.0001 ? valorTotalEspeciais : undefined,
    valorTributo: valorTributo > 0 ? valorTributo : undefined,
    valorTributoMulta: valorTributoMulta > 0 ? valorTributoMulta : undefined,
    valorTributoEncargos: valorTributoEncargos > 0 ? valorTributoEncargos : undefined,
    valorOutrasEntidades: valorOutrasEntidades > 0 ? valorOutrasEntidades : undefined,
    codigoReceita: cleanStr(getField('st_codigoreceita_pdes')),
    periodoTributo: normalizeSuperlogicaDateToIso(getField('dt_tributoperiodo_pdes')) || undefined,
    numeroRefTributo: cleanStr(getField('st_tributonumeroref_pdes')),
    tipoDocumento,
    tipoDocumentoNome,
    serieNota: cleanStr(getField('st_serienota_des')),
    dataGeracao: normalizeSuperlogicaDateToIso(getField('dt_geracao_des')) || undefined,
    dataAlteracao: cleanStr(getField('dt_alteracao_des')),
    dataPrevisaoCredito: normalizeSuperlogicaDateToIso(getField('dt_previsaocredito_pdes')) || undefined,
    idContato: cleanStr(getField('id_contato_con', 'id_favorecido_con', 'id_fornecedor_con')),
    cpfCnpjFornecedor: cleanStr(
      getField('st_cpf_con', 'st_cpfcnpjrecebedor_con', 'st_cnpj_con', 'st_cpfcnpj_con', 'st_cnpj_fav', 'st_cpf_fav')
    ),
    nomeRecebedor: cleanStr(getField('st_nomerecebedor_fav')),
    idContaBancaria: idContaBancariaRaw && idContaBancariaRaw !== '0' ? idContaBancariaRaw : undefined,
    nomeBanco,
    agencia,
    contaBancaria,
    descricaoContaBancaria,
    codigoBarras: cleanStr(getField('st_codigobarras_pdes', 'st_linhadigitavel_pdes')),
    chavePix: cleanStr(getField('st_pixchave_pdes', 'st_pixqrcode_pdes')),
    idCheque: idChequeRaw && idChequeRaw !== '0' ? idChequeRaw : undefined,
    idBordero: idBorderoRaw && idBorderoRaw !== '0' ? idBorderoRaw : undefined,
    codigoAutenticacao: cleanStr(getField('st_codautenticacaopag_pdes')),
    remessaStatus: cleanStr(getField('fl_remessastatus_pdes')),
    mensagemRetorno: cleanStr(getField('st_msgretorno_pdes')),
    observacoes: cleanStr(getField('st_observacao_des', 'st_observacoes_des')),
    observacoesInternas: cleanStr(getField('st_observacaointerna_des')),
    anotacao: cleanStr(getField('tx_anotacao_des')),
    // Tributação (EFD-Reinf)
    idClassificacaoTributaria: cleanStr(getField('id_classificacaotributaria_des')),
    classificacaoTributaria: cleanStr(getField('st_classificacao_tributaria')),
    idServicoPrestado: cleanStr(getField('id_classservicoprestado_des', 'id_servicoprestado_des')),
    servicoPrestado: cleanStr(getField('st_classificacao_servico_prestado')),
    idNaturezaRendimento: cleanStr(getField('id_natrend_des', 'id_naturezarendimento_des')),
    naturezaRendimento: cleanStr(getField('st_natureza_rendimento')),
    competenciaReinf: normalizeSuperlogicaDateToIso(getField('dt_competenciareinf_des')) || undefined,
    // Retenções de Impostos (RV2)
    reterImposto,
    idOrigemRetencao,
    idImpostoRetencao,
    valorTotalNf: valorTotalNf > 0 ? valorTotalNf : undefined,
    valorRetido: valorRetido > 0 ? valorRetido : undefined,
    valorMaoDeObra: valorMaoDeObra > 0 ? valorMaoDeObra : undefined,
    valorMaterial: valorMaterial > 0 ? valorMaterial : undefined,
    valorSubempreitada: valorSubempreitada > 0 ? valorSubempreitada : undefined,
    // Consumo
    consumoMatricula,
    unidadeConsumo,
    diasConsumo,
    totalConsumo,
    codigoInstalacao,
    documentosPendentes: documentosPendentes && documentosPendentes.length > 0 ? documentosPendentes : undefined,
    arquivos,
  };
}

export function formatParcelaLabel(parcelaAtual?: number, totalParcelas?: number): string | undefined {
  if (parcelaAtual && totalParcelas && totalParcelas > 1) {
    return `${parcelaAtual} de ${totalParcelas}`;
  }
  if (parcelaAtual && parcelaAtual > 1 && (!totalParcelas || totalParcelas <= 0)) {
    return `Parcela ${parcelaAtual}`;
  }
  return undefined;
}

function extractParcelaInfo(
  source: any,
  parentRaw: any,
  fallbackIdx?: number,
  fallbackTotal?: number
): { numParcela?: string; parcelaAtual?: number; totalParcelas?: number } {
  const getVal = (...keys: string[]): string | undefined => {
    for (const k of keys) {
      if (source && source[k] !== undefined && source[k] !== null && String(source[k]).trim() !== '') {
        return String(source[k]).trim();
      }
      if (parentRaw && parentRaw[k] !== undefined && parentRaw[k] !== null && String(parentRaw[k]).trim() !== '') {
        return String(parentRaw[k]).trim();
      }
    }
    return undefined;
  };

  let current: number | undefined;
  let total: number | undefined;

  const combinedStr = getVal(
    'st_parcela_pdes',
    'ST_PARCELA_PDES',
    'st_parcela_des',
    'st_parcela',
    'num_parcela_pdes',
    'st_numparcela_pdes',
    'st_parcela_formatada',
    'st_parcelamento_pdes',
    'st_parcelamento_des',
    'parcela_formatada',
    'st_label_pdes'
  );

  if (combinedStr) {
    // Ex: "1/12", "01 / 12", "1 de 12", "2 DE 2", "1 de 12 parcelas"
    const matchRatio = combinedStr.match(/(\d+)\s*(?:\/|\bde\b)\s*(\d+)/i);
    if (matchRatio) {
      const c = parseInt(matchRatio[1], 10);
      const t = parseInt(matchRatio[2], 10);
      if (Number.isFinite(c) && c > 0) current = c;
      if (Number.isFinite(t) && t > 0) total = t;
    } else {
      const matchSingle = combinedStr.match(/^(\d+)$/);
      if (matchSingle) {
        const c = parseInt(matchSingle[1], 10);
        if (Number.isFinite(c) && c > 0) current = c;
      }
    }
  }

  if (current === undefined) {
    const rawCurrent = getVal(
      'nm_parcela_pdes',
      'NM_PARCELA_PDES',
      'nm_parcela',
      'nu_parcela_pdes',
      'nr_parcela_pdes',
      'parcela_atual',
      'nm_parcelaatual_pdes'
    );
    if (rawCurrent) {
      const c = parseInt(rawCurrent, 10);
      if (Number.isFinite(c) && c > 0) current = c;
    }
  }

  if (total === undefined) {
    const rawTotal = getVal(
      'nm_parcelas_des',
      'NM_PARCELAS_DES',
      'nm_parcelas',
      'NM_PARCELAS',
      'nm_parcelas_pdes',
      'qtd_parcelas_des',
      'qtd_parcelas',
      'nm_qtdparcelas_des',
      'nm_qtdparcelas_pdes',
      'nm_totalparcelas_des',
      'nm_totalparcelas_pdes',
      'total_parcelas',
      'st_totalparcelas_des',
      'st_qtdparcelas_des',
      'qtdparcelas'
    );
    if (rawTotal) {
      const t = parseInt(rawTotal, 10);
      if (Number.isFinite(t) && t > 0) total = t;
    }
  }

  if (fallbackTotal && fallbackTotal > 1) {
    const rawInicial = getVal('nm_parcelainicial_des', 'NM_PARCELAINICIAL', 'nm_parcelainicial', 'nm_parcela_inicial');
    const inicial = rawInicial ? Math.max(1, parseInt(rawInicial, 10) || 1) : 1;
    if (current === undefined && fallbackIdx !== undefined) {
      current = inicial + fallbackIdx;
    }
    if (total === undefined || total < fallbackTotal) {
      total = inicial > 1 ? inicial + fallbackTotal - 1 : fallbackTotal;
    }
  }

  // Não exibe "1 de 1" para despesas à vista (parcela única)
  if (total !== undefined && total <= 1 && (!current || current <= 1)) {
    return { numParcela: undefined, parcelaAtual: 1, totalParcelas: 1 };
  }

  const numParcela = formatParcelaLabel(current, total);
  return {
    numParcela,
    parcelaAtual: current,
    totalParcelas: total,
  };
}

function buildParcelasResumoList(items: DespesaItem[]): DespesaParcelaResumo[] {
  const totalCount = items.length;
  const maxTotalFromItems = items.reduce((acc, it) => Math.max(acc, it.totalParcelas || 0), 0);
  const effectiveTotal = Math.max(totalCount, maxTotalFromItems);

  return items.map((it, idx) => {
    const atual = it.parcelaAtual && it.parcelaAtual > 0 ? it.parcelaAtual : idx + 1;
    const total = effectiveTotal > 1 ? effectiveTotal : it.totalParcelas;
    const label = formatParcelaLabel(atual, total) || it.numParcela;
    return {
      idParcela: it.idParcela,
      numParcela: label,
      parcelaAtual: atual,
      totalParcelas: total,
      vencimento: it.vencimento,
      valor: it.valor,
      valorOriginal: it.valorOriginal ?? it.valor,
      valorDesconto: it.valorDesconto,
      valorJuros: it.valorJuros,
      valorMulta: it.valorMulta,
      formaPagamento: it.formaPagamento,
      formaPagamentoNome: it.formaPagamentoNome || getFormaPagamentoNome(it.formaPagamento),
      liquidada: it.liquidada,
      dataLiquidacao: it.dataLiquidacao,
      idCheque: it.idCheque,
      codigoBarras: it.codigoBarras,
      nomeRecebedor: it.nomeRecebedor,
      idContaBancaria: it.idContaBancaria,
    };
  });
}

function enrichSiblingParcelas(items: DespesaItem[]): DespesaItem[] {
  if (items.length < 2) return items;

  const groups = new Map<string, DespesaItem[]>();
  for (const item of items) {
    const rawId = String(item.idDespesa || '').trim();
    if (!rawId || !/^\d+$/.test(rawId) || rawId === '0') continue;
    const normalizedId = String(Number(rawId));
    const condoKey = String(item.idCondominio || '').trim();
    const key = `${condoKey}::${normalizedId}`;
    const arr = groups.get(key);
    if (arr) {
      arr.push(item);
    } else {
      groups.set(key, [item]);
    }
  }

  for (const group of groups.values()) {
    if (group.length < 2) continue;

    const distinctKeys = new Set(
      group.map((g) => String(g.idParcela || g.vencimento || g.id).trim())
    );
    if (distinctKeys.size < 2) continue;

    const sorted = [...group].sort((a, b) => {
      if (a.parcelaAtual && b.parcelaAtual && a.parcelaAtual !== b.parcelaAtual) {
        return a.parcelaAtual - b.parcelaAtual;
      }
      const ta = new Date(a.vencimento || 0).getTime();
      const tb = new Date(b.vencimento || 0).getTime();
      if (!isNaN(ta) && !isNaN(tb) && ta !== tb) return ta - tb;
      return String(a.idParcela || '').localeCompare(String(b.idParcela || ''), undefined, {
        numeric: true,
      });
    });

    const maxTotal = sorted.reduce(
      (acc, it) => Math.max(acc, it.totalParcelas || 0),
      sorted.length
    );

    sorted.forEach((it, idx) => {
      const atual = it.parcelaAtual && it.parcelaAtual > 0 ? it.parcelaAtual : idx + 1;
      const total = Math.max(maxTotal, atual);
      const label = formatParcelaLabel(atual, total);
      if (label && (!it.numParcela || !it.totalParcelas || it.totalParcelas < total)) {
        it.parcelaAtual = atual;
        it.totalParcelas = total;
        it.numParcela = label;
      }
    });
  }

  return items;
}

function parseApiDespesaRaw(raw: any, idCondominio: string, indexOffset: number): DespesaItem[] {
  if (!raw || typeof raw !== 'object') return [];

  // 1. Look for nested parcelas/installments (including lowercase despesa_parcela returned by idDespesa detail query)
  let rawParcelas: any[] = [];
  if (Array.isArray(raw.parcelas) && raw.parcelas.length > 0) {
    rawParcelas = raw.parcelas;
  } else if (Array.isArray(raw.com_parcelas) && raw.com_parcelas.length > 0) {
    rawParcelas = raw.com_parcelas;
  } else if (Array.isArray(raw.despesa_parcela) && raw.despesa_parcela.length > 0) {
    rawParcelas = raw.despesa_parcela;
  } else if (Array.isArray(raw.DESPESA_PARCELA) && raw.DESPESA_PARCELA.length > 0) {
    rawParcelas = raw.DESPESA_PARCELA;
  } else if (Array.isArray(raw.parcela) && raw.parcela.length > 0) {
    rawParcelas = raw.parcela;
  } else if (raw.parcelas && typeof raw.parcelas === 'object') {
    rawParcelas = Object.values(raw.parcelas).filter((p) => p && typeof p === 'object');
  } else if (raw.despesa_parcela && typeof raw.despesa_parcela === 'object') {
    rawParcelas = Object.values(raw.despesa_parcela).filter((p) => p && typeof p === 'object');
  } else if (raw.DESPESA_PARCELA && typeof raw.DESPESA_PARCELA === 'object') {
    rawParcelas = Object.values(raw.DESPESA_PARCELA).filter((p) => p && typeof p === 'object');
  }

  const masterDespesaId = raw.id_despesa_des ? String(raw.id_despesa_des) : undefined;
  const flRec = String(
    raw.fl_recorrente_des ??
    raw.FL_RECORRENTE_DES ??
    raw.fl_recorrente ??
    raw.FL_RECORRENTE ??
    '-1'
  ).trim();
  let tipoRec: TipoRecorrencia = 'avulsa';
  if (flRec === '1') tipoRec = 'recorrente_fixa';
  else if (flRec === '2') tipoRec = 'recorrente_variavel';
  else if (flRec === '0') tipoRec = 'extraordinaria';
  else if (flRec === '3') tipoRec = 'sindico';

  // Extrai apropriação principal do registro pai caso st_conta_cont não esteja no nível raiz
  const masterAproArr: any[] = Array.isArray(raw.apropriacao)
    ? raw.apropriacao
    : raw.apropriacao && typeof raw.apropriacao === 'object'
      ? Object.values(raw.apropriacao)
      : [];
  const masterPrimaryApro = masterAproArr.find((a) => a && String(a.fl_especial_apro ?? '0') !== '1' && a.st_conta_cont) || masterAproArr[0];

  const masterConta =
    pickValidAnalyticalAccountCode(
      raw.st_conta_cont,
      raw.ST_CONTA_CONT,
      masterPrimaryApro?.st_conta_cont,
      masterPrimaryApro?.ST_CONTA_CONT,
      raw.st_conta_plc,
      raw.ST_CONTA_PLC,
      raw.st_codigoconta_plc,
      raw.ST_CODIGOCONTA_PLC,
      raw.st_mascara_cont,
      raw.ST_MASCARA_CONT
    ) || '';
  const masterDescConta = cleanStr(raw.st_descricao_cont) || cleanStr(masterPrimaryApro?.st_descricao_cont) || masterConta;
  const masterFornecedor = cleanStr(raw.st_nome_con) || cleanStr(raw.st_nomerecebedor_fav) || cleanStr(raw.st_favorecido_fav) || cleanStr(raw.st_nome_fav) || 'Fornecedor';
  const masterFormaPag = String(raw.id_forma_pag ?? raw.id_formapagamento_fpg ?? '0');
  const masterDoc = cleanStr(raw.st_documento_des) || cleanStr(raw.st_notafiscal_des) || '';
  const masterGrupo = cleanStr(raw.st_nomegruposaldo_gs) || cleanStr(masterPrimaryApro?.st_nomegruposaldo_gs) || 'Ordinário';
  const masterIdGrupo = cleanStr(raw.id_gruposaldo_gs) || cleanStr(masterPrimaryApro?.id_gruposaldo_gs) || resolveGrupoSaldo(masterGrupo).id;
  const masterCompl =
    cleanStr(masterPrimaryApro?.st_complemento_apro) ||
    cleanStr(raw.st_complemento_apro) ||
    cleanStr(raw.st_complemento_pdes) ||
    cleanStr(raw.st_descricao_des) ||
    '';

  if (rawParcelas.length > 0) {
    const mappedItems: DespesaItem[] = rawParcelas.map((parc: any, pIdx: number) => {
      const parcelId = parc.id_parcela_pdes ? String(parc.id_parcela_pdes) : undefined;
      const parcInfo = extractParcelaInfo(parc, raw, pIdx, rawParcelas.length);
      const id = parcelId ? `p_${parcelId}` : `d_${masterDespesaId || indexOffset}_p_${pIdx}`;

      const valor = parseSafeNumber(parc.vl_valor_pdes || parc.vl_liquido_pdes || parc.vl_total_pdes || raw.vl_valor_pdes || raw.vl_total_des || raw.valor);
      const extra = extractDespesaExtraFields(parc, raw, valor);

      const conta =
        pickValidAnalyticalAccountCode(
          parc.st_conta_cont,
          parc.ST_CONTA_CONT,
          extra.primaryApro?.contaContabil,
          parc.st_conta_plc,
          parc.ST_CONTA_PLC,
          parc.st_codigoconta_plc,
          parc.ST_CODIGOCONTA_PLC,
          masterConta
        ) || '';
      const descConta = cleanStr(parc.st_descricao_cont) || extra.primaryApro?.descricaoConta || masterDescConta;
      const fornecedor = cleanStr(parc.st_nome_con) || cleanStr(parc.st_nome_fav) || cleanStr(parc.st_nomerecebedor_fav) || cleanStr(parc.st_favorecido_fav) || masterFornecedor;
      const formaPag = String(parc.id_forma_pag ?? parc.id_formapagamento_fpg ?? masterFormaPag);

      const venc = normalizeSuperlogicaDateToIso(parc.dt_vencimento_pdes || parc.dt_vencimento || raw.dt_vencimento_pdes || raw.dt_vencimento_des) || new Date().toISOString().split('T')[0];
      const dataDesp = normalizeSuperlogicaDateToIso(parc.dt_despesa_des || parc.dt_emissao_pdes || raw.dt_despesa_des || raw.dt_vencimento_pdes);
      const dataLiq = normalizeSuperlogicaDateToIso(parc.dt_liquidacao_pdes || parc.dt_liquidacao_des || parc.dt_pagamento_pdes || parc.dt_baixa_pdes || raw.dt_liquidacao_pdes || raw.dt_liquidacao_des || raw.dt_pagamento_des);

      const statusText = String(parc.st_status_pdes || parc.st_status || raw.st_status_des || raw.st_status || '').toLowerCase();
      const isStatusLiquidado = statusText.includes('liquid') || statusText.includes('pag') || statusText.includes('quit') || statusText.includes('baix') || statusText === '1' || statusText === 'paga' || statusText === 'liquidada';

      const isLiquidada = parc.fl_liquidado_pdes === '1' || parc.fl_liquidado_pdes === 1 ||
                          parc.fl_liquidado === '1' || parc.fl_liquidado === 1 ||
                          parc.fl_pago_pdes === '1' || parc.fl_pago_pdes === 1 ||
                          parc.fl_liquidada_pdes === '1' || parc.fl_liquidada === '1' ||
                          raw.fl_liquidado_pdes === '1' || raw.fl_liquidado_pdes === 1 ||
                          raw.fl_liquidado_des === '1' || raw.fl_liquidado_des === 1 ||
                          raw.fl_liquidado === '1' || raw.fl_liquidado === 1 ||
                          raw.fl_pago_des === '1' || raw.fl_pago_des === 1 ||
                          isStatusLiquidado ||
                          (!!dataLiq && dataLiq !== '0000-00-00' && dataLiq !== '');

      // Preserva o complemento exatamente como registrado na apropriação (não injeta "1 de 2" no complemento)
      const compl =
        extra.primaryApro?.complemento ||
        cleanStr(parc.st_complemento_apro) ||
        cleanStr(parc.st_complemento_pdes) ||
        cleanStr(parc.st_descricao_des) ||
        masterCompl;

      return {
        id,
        idDespesa: masterDespesaId || parcelId || id,
        idParcela: parcelId || id,
        idCondominio: String(raw.id_condominio_cond || idCondominio),
        fornecedor,
        idContato: extra.idContato,
        cpfCnpjFornecedor: extra.cpfCnpjFornecedor,
        nomeRecebedor: extra.nomeRecebedor,
        contaContabil: conta,
        descricaoConta: descConta,
        complemento: compl,
        valor,
        valorOriginal: extra.valorOriginal,
        valorDesconto: extra.valorDesconto,
        valorJuros: extra.valorJuros,
        valorMulta: extra.valorMulta,
        valorTotalEspeciais: extra.valorTotalEspeciais,
        valorTributo: extra.valorTributo,
        valorTributoMulta: extra.valorTributoMulta,
        valorTributoEncargos: extra.valorTributoEncargos,
        valorOutrasEntidades: extra.valorOutrasEntidades,
        codigoReceita: extra.codigoReceita,
        periodoTributo: extra.periodoTributo,
        numeroRefTributo: extra.numeroRefTributo,
        vencimento: venc,
        dataDespesa: dataDesp,
        dataGeracao: extra.dataGeracao,
        dataAlteracao: extra.dataAlteracao,
        dataPrevisaoCredito: extra.dataPrevisaoCredito,
        numParcela: parcInfo.numParcela,
        parcelaAtual: parcInfo.parcelaAtual,
        totalParcelas: parcInfo.totalParcelas,
        formaPagamento: formaPag,
        formaPagamentoNome: getFormaPagamentoNome(formaPag),
        liquidada: isLiquidada,
        dataLiquidacao: dataLiq,
        recorrente: tipoRec,
        flRecorrente: flRec,
        tipoDocumento: extra.tipoDocumento,
        tipoDocumentoNome: extra.tipoDocumentoNome,
        numeroDocumento: cleanStr(parc.st_documento_des) || cleanStr(parc.st_notafiscal_des) || cleanStr(parc.st_numdocumento_pdes) || masterDoc,
        serieNota: extra.serieNota,
        grupoSaldo: cleanStr(parc.st_nomegruposaldo_gs) || extra.primaryApro?.grupoSaldo || masterGrupo,
        idGrupoSaldo: cleanStr(parc.id_gruposaldo_gs) || extra.primaryApro?.idGrupoSaldo || masterIdGrupo,
        idContaBancaria: extra.idContaBancaria,
        nomeBanco: extra.nomeBanco,
        agencia: extra.agencia,
        contaBancaria: extra.contaBancaria,
        descricaoContaBancaria: extra.descricaoContaBancaria,
        codigoBarras: extra.codigoBarras,
        chavePix: extra.chavePix,
        idCheque: extra.idCheque,
        idBordero: extra.idBordero,
        codigoAutenticacao: extra.codigoAutenticacao,
        remessaStatus: extra.remessaStatus,
        mensagemRetorno: extra.mensagemRetorno,
        observacoes: extra.observacoes,
        observacoesInternas: extra.observacoesInternas,
        anotacao: extra.anotacao,
        idClassificacaoTributaria: extra.idClassificacaoTributaria,
        classificacaoTributaria: extra.classificacaoTributaria,
        idServicoPrestado: extra.idServicoPrestado,
        servicoPrestado: extra.servicoPrestado,
        idNaturezaRendimento: extra.idNaturezaRendimento,
        naturezaRendimento: extra.naturezaRendimento,
        competenciaReinf: extra.competenciaReinf,
        reterImposto: extra.reterImposto,
        idOrigemRetencao: extra.idOrigemRetencao,
        idImpostoRetencao: extra.idImpostoRetencao,
        valorTotalNf: extra.valorTotalNf,
        valorRetido: extra.valorRetido,
        valorMaoDeObra: extra.valorMaoDeObra,
        valorMaterial: extra.valorMaterial,
        valorSubempreitada: extra.valorSubempreitada,
        consumoMatricula: extra.consumoMatricula,
        unidadeConsumo: extra.unidadeConsumo,
        diasConsumo: extra.diasConsumo,
        totalConsumo: extra.totalConsumo,
        codigoInstalacao: extra.codigoInstalacao,
        apropriacoes: extra.apropriacoes,
        documentosPendentes: extra.documentosPendentes,
        arquivos: extra.arquivos,
        raw: { ...raw, ...parc },
      };
    });

    if (mappedItems.length > 1) {
      const parcelasResumo = buildParcelasResumoList(mappedItems);
      const totalDespesa = roundMoney(
        parcelasResumo.reduce((acc, p) => acc + (p.valorOriginal ?? p.valor), 0)
      );
      return mappedItems.map((it) => ({
        ...it,
        valorTotalDespesa: totalDespesa,
        parcelas: parcelasResumo,
      }));
    }

    return mappedItems;
  }

  // Single expense item (flat row returned by GET /despesas/index)
  const parcelId = raw.id_parcela_pdes ? String(raw.id_parcela_pdes) : undefined;
  const parcInfo = extractParcelaInfo(raw, raw);
  const id = parcelId ? `p_${parcelId}` : (masterDespesaId ? `d_${masterDespesaId}_${parcInfo.numParcela || indexOffset}` : `item_${indexOffset}`);

  const venc = normalizeSuperlogicaDateToIso(raw.dt_vencimento_pdes || raw.dt_vencimento_des) || new Date().toISOString().split('T')[0];
  const dataDesp = normalizeSuperlogicaDateToIso(raw.dt_despesa_des || raw.dt_vencimento_pdes || raw.dt_vencimento_des);
  const dataLiq = normalizeSuperlogicaDateToIso(raw.dt_liquidacao_pdes || raw.dt_liquidacao_des || raw.dt_pagamento_pdes || raw.dt_baixa_pdes || raw.dt_pagamento_des);

  const statusText = String(raw.st_status_pdes || raw.st_status_des || raw.st_status || '').toLowerCase();
  const isStatusLiquidado = statusText.includes('liquid') || statusText.includes('pag') || statusText.includes('quit') || statusText.includes('baix') || statusText === '1' || statusText === 'paga' || statusText === 'liquidada';

  const isLiquidada = raw.fl_liquidado_pdes === '1' || raw.fl_liquidado_pdes === 1 ||
                      raw.fl_liquidado_des === '1' || raw.fl_liquidado_des === 1 ||
                      raw.fl_liquidado === '1' || raw.fl_liquidado === 1 ||
                      raw.fl_pago_pdes === '1' || raw.fl_pago_pdes === 1 ||
                      raw.fl_pago_des === '1' || raw.fl_pago_des === 1 ||
                      isStatusLiquidado ||
                      (!!dataLiq && dataLiq !== '0000-00-00' && dataLiq !== '');

  const valor = parseSafeNumber(raw.vl_valor_pdes || raw.vl_total_des || raw.valor || raw.vl_valor_des);
  const rawTotalDespesa = parseSafeNumber(raw.vl_total_des || raw.vl_despesa_des);
  const extra = extractDespesaExtraFields(raw, raw, valor);

  return [{
    id,
    idDespesa: masterDespesaId || parcelId || id,
    idParcela: parcelId || id,
    idCondominio: String(raw.id_condominio_cond || idCondominio),
    fornecedor: masterFornecedor,
    idContato: extra.idContato,
    cpfCnpjFornecedor: extra.cpfCnpjFornecedor,
    nomeRecebedor: extra.nomeRecebedor,
    contaContabil: pickValidAnalyticalAccountCode(extra.primaryApro?.contaContabil, masterConta) || '',
    descricaoConta: extra.primaryApro?.descricaoConta || masterDescConta,
    complemento: extra.primaryApro?.complemento || masterCompl,
    valor,
    valorOriginal: extra.valorOriginal,
    valorTotalDespesa: rawTotalDespesa > valor + 0.01 ? rawTotalDespesa : undefined,
    valorDesconto: extra.valorDesconto,
    valorJuros: extra.valorJuros,
    valorMulta: extra.valorMulta,
    valorTotalEspeciais: extra.valorTotalEspeciais,
    valorTributo: extra.valorTributo,
    valorTributoMulta: extra.valorTributoMulta,
    valorTributoEncargos: extra.valorTributoEncargos,
    valorOutrasEntidades: extra.valorOutrasEntidades,
    codigoReceita: extra.codigoReceita,
    periodoTributo: extra.periodoTributo,
    numeroRefTributo: extra.numeroRefTributo,
    vencimento: venc,
    dataDespesa: dataDesp,
    dataGeracao: extra.dataGeracao,
    dataAlteracao: extra.dataAlteracao,
    dataPrevisaoCredito: extra.dataPrevisaoCredito,
    numParcela: parcInfo.numParcela,
    parcelaAtual: parcInfo.parcelaAtual,
    totalParcelas: parcInfo.totalParcelas,
    formaPagamento: masterFormaPag,
    formaPagamentoNome: getFormaPagamentoNome(masterFormaPag),
    liquidada: isLiquidada,
    dataLiquidacao: dataLiq,
    recorrente: tipoRec,
    flRecorrente: flRec,
    tipoDocumento: extra.tipoDocumento,
    tipoDocumentoNome: extra.tipoDocumentoNome,
    numeroDocumento: masterDoc,
    serieNota: extra.serieNota,
    grupoSaldo: extra.primaryApro?.grupoSaldo || masterGrupo,
    idGrupoSaldo: extra.primaryApro?.idGrupoSaldo || masterIdGrupo,
    idContaBancaria: extra.idContaBancaria,
    nomeBanco: extra.nomeBanco,
    agencia: extra.agencia,
    contaBancaria: extra.contaBancaria,
    descricaoContaBancaria: extra.descricaoContaBancaria,
    codigoBarras: extra.codigoBarras,
    chavePix: extra.chavePix,
    idCheque: extra.idCheque,
    idBordero: extra.idBordero,
    codigoAutenticacao: extra.codigoAutenticacao,
    remessaStatus: extra.remessaStatus,
    mensagemRetorno: extra.mensagemRetorno,
    observacoes: extra.observacoes,
    observacoesInternas: extra.observacoesInternas,
    anotacao: extra.anotacao,
    idClassificacaoTributaria: extra.idClassificacaoTributaria,
    classificacaoTributaria: extra.classificacaoTributaria,
    idServicoPrestado: extra.idServicoPrestado,
    servicoPrestado: extra.servicoPrestado,
    idNaturezaRendimento: extra.idNaturezaRendimento,
    naturezaRendimento: extra.naturezaRendimento,
    competenciaReinf: extra.competenciaReinf,
    reterImposto: extra.reterImposto,
    idOrigemRetencao: extra.idOrigemRetencao,
    idImpostoRetencao: extra.idImpostoRetencao,
    valorTotalNf: extra.valorTotalNf,
    valorRetido: extra.valorRetido,
    valorMaoDeObra: extra.valorMaoDeObra,
    valorMaterial: extra.valorMaterial,
    valorSubempreitada: extra.valorSubempreitada,
    consumoMatricula: extra.consumoMatricula,
    unidadeConsumo: extra.unidadeConsumo,
    diasConsumo: extra.diasConsumo,
    totalConsumo: extra.totalConsumo,
    codigoInstalacao: extra.codigoInstalacao,
    apropriacoes: extra.apropriacoes,
    documentosPendentes: extra.documentosPendentes,
    arquivos: extra.arquivos,
    raw,
  }];
}

/**
 * Busca o detalhamento completo de uma despesa específica na API Superlógica
 * (retorna todas as parcelas da despesa, além de campos extras como Consumo, Retenções RV2 e EFD-Reinf).
 */
export async function fetchDespesaDetalhe(
  accessToken: string,
  idCondominio: string,
  idDespesa: string,
  idParcela?: string
): Promise<{ despesa?: DespesaItem; parcelas?: DespesaParcelaResumo[]; error?: string }> {
  const cleanId = String(idDespesa || '').replace(/^[pd]_/, '').split('_')[0].trim();
  if (!cleanId || !idCondominio) {
    return { error: 'Identificador da despesa inválido.' };
  }

  const baseUrl = getEdgeFunctionUrl();
  const query = new URLSearchParams({
    acao: 'despesas',
    idDespesa: cleanId,
    idCondominio: String(idCondominio),
    comStatus: 'todas',
    comParcelas: '1',
    itensPorPagina: '50',
  });

  try {
    const res = await fetch(`${baseUrl}?${query.toString()}`, {
      method: 'GET',
      headers: getSuperlogicaHeaders(accessToken),
    });

    if (!res.ok) {
      let detail = '';
      try {
        const errBody = await res.json();
        detail = errBody?.msg || errBody?.error || errBody?.message || '';
      } catch {
        // ignora corpo não-JSON
      }
      return { error: detail ? `Erro HTTP ${res.status}: ${detail}` : `Erro HTTP ${res.status}` };
    }

    const data = await res.json();
    const rawList: any[] = Array.isArray(data)
      ? data
      : Array.isArray(data?.data)
        ? data.data
        : data && typeof data === 'object' && (data.id_despesa_des || data.id_parcela_pdes)
          ? [data]
          : [];

    if (rawList.length === 0) {
      return { error: 'Despesa não encontrada.' };
    }

    // Interpreta TODOS os registros retornados para o mesmo idDespesa (tanto formato plano quanto aninhado em despesa_parcela)
    let allParsed: DespesaItem[] = [];
    rawList.forEach((row, idx) => {
      const rowDespId = cleanStr(row?.id_despesa_des);
      if (rowDespId && rowDespId !== cleanId) return;
      allParsed.push(...parseApiDespesaRaw(row, String(idCondominio), idx));
    });

    if (allParsed.length === 0) {
      rawList.forEach((row, idx) => {
        allParsed.push(...parseApiDespesaRaw(row, String(idCondominio), idx));
      });
    }

    if (allParsed.length === 0) {
      return { error: 'Não foi possível interpretar os dados da despesa.' };
    }

    // Deduplica parcelas pelo idParcela
    const dedupMap = new Map<string, DespesaItem>();
    allParsed.forEach((item, idx) => {
      const key = String(item.idParcela || item.id || idx).replace(/^[pd]_/, '').trim();
      if (!dedupMap.has(key)) {
        dedupMap.set(key, item);
      }
    });
    allParsed = Array.from(dedupMap.values());

    // Fallback: se o endpoint com id retornou apenas 1 parcela mas a despesa indica parcelamento (>1 parcela),
    // consulta a janela ampliada para localizar todas as parcelas irmãs do mesmo id_despesa_des
    const firstItem = allParsed[0];
    const looksMultiParcel =
      allParsed.length === 1 &&
      (!firstItem.parcelas || firstItem.parcelas.length <= 1) &&
      ((firstItem.totalParcelas ?? 0) > 1 ||
        (firstItem.parcelaAtual ?? 0) > 1 ||
        Boolean(firstItem.numParcela) ||
        (firstItem.valorTotalDespesa !== undefined && firstItem.valorTotalDespesa > firstItem.valor + 0.01));

    if (looksMultiParcel) {
      const refYear = (() => {
        const y = parseInt((firstItem.vencimento || '').slice(0, 4), 10);
        return Number.isFinite(y) && y > 2000 ? y : new Date().getFullYear();
      })();
      const wideQueries: URLSearchParams[] = [
        new URLSearchParams({
          acao: 'despesas',
          idDespesa: cleanId,
          idCondominio: String(idCondominio),
          comStatus: 'todas',
          comParcelas: '1',
          dtInicio: `01/01/${refYear - 2}`,
          dtFim: `12/31/${refYear + 4}`,
          itensPorPagina: '50',
        }),
      ];
      const searchHint = (firstItem.numeroDocumento || firstItem.fornecedor || '').trim();
      if (searchHint) {
        wideQueries.push(
          new URLSearchParams({
            acao: 'despesas',
            idCondominio: String(idCondominio),
            comStatus: 'todas',
            comParcelas: '1',
            dtInicio: `01/01/${refYear - 2}`,
            dtFim: `12/31/${refYear + 4}`,
            pesquisa: searchHint,
            itensPorPagina: '50',
          })
        );
      }

      for (const wq of wideQueries) {
        try {
          const wRes = await fetch(`${baseUrl}?${wq.toString()}`, {
            method: 'GET',
            headers: getSuperlogicaHeaders(accessToken),
          });
          if (!wRes.ok) continue;
          const wData = await wRes.json();
          const wRawList: any[] = Array.isArray(wData)
            ? wData
            : Array.isArray(wData?.data)
              ? wData.data
              : [];
          wRawList.forEach((row, idx) => {
            const rowDespId = cleanStr(row?.id_despesa_des);
            if (!rowDespId || rowDespId !== cleanId) return;
            const parsedSibs = parseApiDespesaRaw(row, String(idCondominio), idx);
            parsedSibs.forEach((sib) => {
              const key = String(sib.idParcela || sib.id).replace(/^[pd]_/, '').trim();
              if (!dedupMap.has(key)) {
                dedupMap.set(key, sib);
              }
            });
          });
          if (dedupMap.size > 1) break;
        } catch {
          // ignora falha silenciosa no fallback
        }
      }
      allParsed = Array.from(dedupMap.values());
    }

    // Ordena cronologicamente (por número da parcela ou vencimento)
    allParsed.sort((a, b) => {
      if (a.parcelaAtual && b.parcelaAtual && a.parcelaAtual !== b.parcelaAtual) {
        return a.parcelaAtual - b.parcelaAtual;
      }
      return String(a.vencimento || '').localeCompare(String(b.vencimento || ''));
    });

    // Quando há múltiplas parcelas, consolida a lista completa e normaliza "X de Y" + total
    let parcelasResumo: DespesaParcelaResumo[] | undefined;
    let valorTotalDespesa: number | undefined;
    if (allParsed.length > 1) {
      parcelasResumo = buildParcelasResumoList(allParsed);
      valorTotalDespesa = roundMoney(
        parcelasResumo.reduce((acc, p) => acc + (p.valorOriginal ?? p.valor), 0)
      );
      allParsed = allParsed.map((it, idx) => {
        const resumo = parcelasResumo![idx];
        return {
          ...it,
          numParcela: resumo.numParcela || it.numParcela,
          parcelaAtual: resumo.parcelaAtual ?? it.parcelaAtual,
          totalParcelas: resumo.totalParcelas ?? it.totalParcelas,
          valorTotalDespesa,
          parcelas: parcelasResumo,
        };
      });
    } else if (allParsed[0].parcelas && allParsed[0].parcelas.length > 1) {
      parcelasResumo = allParsed[0].parcelas;
      valorTotalDespesa = allParsed[0].valorTotalDespesa;
    }

    let matched = allParsed[0];
    if (idParcela) {
      const cleanParc = String(idParcela).replace(/^[pd]_/, '').trim();
      const found = allParsed.find(
        (p) => String(p.idParcela || '').replace(/^[pd]_/, '').trim() === cleanParc
      );
      if (found) matched = found;
    }

    return { despesa: matched, parcelas: parcelasResumo };
  } catch (err: any) {
    return { error: err?.message || 'Erro ao buscar detalhes da despesa.' };
  }
}

/**
 * Busca todas as despesas de retenção de impostos vinculadas a uma despesa principal (id_rv2_origem_des),
 * cobrindo inclusive retenções com vencimento nos meses seguintes fora do filtro atual da tela.
 */
export async function fetchRetencoesVinculadas(
  accessToken: string,
  idCondominio: string,
  idDespesaOrigem: string,
  dataEmissaoIso?: string,
  dataVencimentoIso?: string
): Promise<{ retencoes: DespesaItem[]; error?: string }> {
  const cleanOriginId = String(idDespesaOrigem || '').replace(/^[pd]_/, '').split('_')[0].trim();
  if (!cleanOriginId || !idCondominio) {
    return { retencoes: [] };
  }

  const parseIsoToDate = (iso?: string): Date | null => {
    if (!iso) return null;
    const part = iso.trim().split('T')[0];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(part)) return null;
    const [y, m, d] = part.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    return isNaN(dt.getTime()) ? null : dt;
  };

  const dEmis = parseIsoToDate(dataEmissaoIso);
  const dVenc = parseIsoToDate(dataVencimentoIso);
  const refDates = [dEmis, dVenc].filter((d): d is Date => d !== null);
  const minDate = refDates.length > 0
    ? new Date(Math.min(...refDates.map((d) => d.getTime())))
    : new Date();
  const maxDate = refDates.length > 0
    ? new Date(Math.max(...refDates.map((d) => d.getTime())))
    : new Date();

  const startDt = new Date(minDate.getTime());
  startDt.setDate(startDt.getDate() - 10);
  const endDt = new Date(maxDate.getTime());
  endDt.setDate(endDt.getDate() + 75);

  const fmtSl = (d: Date) =>
    `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;

  const baseUrl = getEdgeFunctionUrl();
  const foundMap = new Map<string, DespesaItem>();

  try {
    for (let page = 1; page <= 4; page++) {
      const query = new URLSearchParams({
        acao: 'despesas',
        idCondominio: String(idCondominio),
        dtInicio: fmtSl(startDt),
        dtFim: fmtSl(endDt),
        itensPorPagina: '50',
        pagina: String(page),
      });

      const res = await fetch(`${baseUrl}?${query.toString()}`, {
        method: 'GET',
        headers: getSuperlogicaHeaders(accessToken),
      });
      if (!res.ok) break;

      const data = await res.json();
      const rawList: any[] = Array.isArray(data)
        ? data
        : Array.isArray(data?.data)
          ? data.data
          : [];

      if (rawList.length === 0) break;

      for (let i = 0; i < rawList.length; i++) {
        const raw = rawList[i];
        const origRaw = String(raw?.id_rv2_origem_des || raw?.id_origemretencao_des || '')
          .replace(/^[pd]_/, '')
          .split('_')[0]
          .trim();
        const despRaw = String(raw?.id_despesa_des || '')
          .replace(/^[pd]_/, '')
          .split('_')[0]
          .trim();
        if (origRaw === cleanOriginId && despRaw && despRaw !== cleanOriginId) {
          const parsedList = parseApiDespesaRaw(raw, String(idCondominio), i);
          if (parsedList.length > 0) {
            const key = despRaw;
            if (!foundMap.has(key)) {
              foundMap.set(key, parsedList[0]);
            }
          }
        }
      }

      if (rawList.length < 50) break;
    }

    // Enriquece cada retenção encontrada com o detalhamento oficial para obter fl_reterimposto_des exato
    const basicItems = Array.from(foundMap.values());
    const enriched = await Promise.all(
      basicItems.map(async (child) => {
        const childId = String(child.idDespesa || child.id || '').replace(/^[pd]_/, '').trim();
        if (!childId) return child;
        try {
          const detRes = await fetchDespesaDetalhe(accessToken, idCondominio, childId, child.idParcela);
          if (detRes.despesa) {
            return {
              ...child,
              ...detRes.despesa,
              idOrigemRetencao: detRes.despesa.idOrigemRetencao || child.idOrigemRetencao || cleanOriginId,
              idImpostoRetencao: detRes.despesa.idImpostoRetencao || child.idImpostoRetencao,
              valor: detRes.despesa.valor || child.valor,
              vencimento: detRes.despesa.vencimento || child.vencimento,
            };
          }
        } catch {
          // fallback para dados da listagem
        }
        return child;
      })
    );

    return { retencoes: enriched };
  } catch (err: any) {
    return { retencoes: [], error: err?.message };
  }
}

function resolveDominantGrupoSaldo(
  apropriacoes?: Array<{
    idGrupoSaldo?: string;
    grupoSaldo?: string;
    ID_GRUPOSALDO_GS?: string;
    ST_NOMEGRUPOSALDO_GS?: string;
    valor?: number | string;
    VL_VALOR_PDES?: number | string;
    especial?: boolean;
  }>,
  fallbackIdOrNome?: string | number | null
) {
  const valid = (apropriacoes || []).filter((ap) => !ap.especial);
  if (valid.length === 0) {
    return resolveGrupoSaldo(fallbackIdOrNome);
  }
  const totalsById = new Map<string, number>();
  for (const ap of valid) {
    const gs = resolveGrupoSaldo(
      ap.idGrupoSaldo || ap.grupoSaldo || ap.ID_GRUPOSALDO_GS || ap.ST_NOMEGRUPOSALDO_GS || fallbackIdOrNome
    );
    const rawVal = ap.valor ?? ap.VL_VALOR_PDES ?? 0;
    let val = 0;
    if (typeof rawVal === 'number') {
      val = isNaN(rawVal) ? 0 : rawVal;
    } else {
      const s = String(rawVal).trim();
      val = parseFloat(s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s) || 0;
    }
    totalsById.set(gs.id, (totalsById.get(gs.id) || 0) + (val > 0 ? val : 1));
  }
  let bestId = resolveGrupoSaldo(fallbackIdOrNome).id;
  let bestTotal = -1;
  for (const [id, total] of totalsById.entries()) {
    if (total > bestTotal || (total === bestTotal && id !== '1' && bestId === '1')) {
      bestTotal = total;
      bestId = id;
    }
  }
  return resolveGrupoSaldo(bestId);
}

/**
 * Sincroniza o Grupo de Saldo (Ordinário / Extraordinário / Fundo de Reserva) de todas as
 * despesas filhas de retenção vinculadas a uma despesa principal (não liquidadas).
 */
async function syncLinkedRetencoesGrupoSaldo(
  accessToken: string,
  params: {
    idCondominio: string;
    idDespesaOrigem: string;
    targetGrupoSaldo: ReturnType<typeof resolveGrupoSaldo>;
    dataEmissaoIso?: string;
    dataVencimentoIso?: string;
    extraDatesIso?: string[];
    retryIfEmpty?: boolean;
  }
): Promise<{ updatedCount: number }> {
  const { idCondominio, idDespesaOrigem, targetGrupoSaldo, retryIfEmpty } = params;
  const cleanOriginId = String(idDespesaOrigem || '').replace(/^[pd]_/, '').split('_')[0].trim();
  if (!idCondominio || !cleanOriginId) return { updatedCount: 0 };

  const allIsoDates = [
    params.dataEmissaoIso,
    params.dataVencimentoIso,
    ...(params.extraDatesIso || []),
  ]
    .map((d) => normalizeSuperlogicaDateToIso(d))
    .filter((d): d is string => Boolean(d && /^\d{4}-\d{2}-\d{2}$/.test(d)))
    .sort();

  const minIso = allIsoDates[0];
  const maxIso = allIsoDates[allIsoDates.length - 1];

  let res = await fetchRetencoesVinculadas(accessToken, idCondominio, cleanOriginId, minIso, maxIso);
  if (res.retencoes.length === 0 && retryIfEmpty) {
    await new Promise((resolve) => setTimeout(resolve, 700));
    res = await fetchRetencoesVinculadas(accessToken, idCondominio, cleanOriginId, minIso, maxIso);
  }

  let updatedCount = 0;
  for (const ret of res.retencoes) {
    const isRetLiquidada = Boolean(
      ret.liquidada || (ret.dataLiquidacao && ret.dataLiquidacao !== '0000-00-00')
    );
    if (isRetLiquidada) continue;

    const retNormalApro = (ret.apropriacoes || []).filter((a) => !a.especial && a.contaContabil);
    const alreadySynced =
      retNormalApro.length > 0
        ? retNormalApro.every(
            (a) =>
              resolveGrupoSaldo(a.idGrupoSaldo || a.grupoSaldo || ret.idGrupoSaldo || ret.grupoSaldo).id ===
              targetGrupoSaldo.id
          )
        : resolveGrupoSaldo(ret.idGrupoSaldo || ret.grupoSaldo).id === targetGrupoSaldo.id;

    if (alreadySynced) continue;

    const updatedApro =
      ret.apropriacoes && ret.apropriacoes.length > 0
        ? ret.apropriacoes.map((ap) =>
            ap.especial
              ? ap
              : {
                  ...ap,
                  idGrupoSaldo: targetGrupoSaldo.id,
                  grupoSaldo: targetGrupoSaldo.nome,
                }
          )
        : undefined;

    const updatedRet: DespesaItem = {
      ...ret,
      idGrupoSaldo: targetGrupoSaldo.id,
      grupoSaldo: targetGrupoSaldo.nome,
      retencoes: undefined,
      apropriacoes: updatedApro,
    };

    const putRes = await updateDespesa(accessToken, updatedRet, {
      skipLinkedRetencoesGrupoSync: true,
    });
    if (putRes.success) {
      updatedCount += 1;
    } else {
      console.warn(
        `[syncLinkedRetencoesGrupoSaldo] Falha ao atualizar saldo da retenção #${ret.idDespesa || ret.id}:`,
        putRes.error
      );
    }
  }

  if (updatedCount > 0) {
    clearSuperlogicaCache();
  }
  return { updatedCount };
}

export interface FetchDespesasOptions {
  forceRefresh?: boolean;
  dtInicio?: string; // YYYY-MM-DD or MM/DD/YYYY or DD/MM/YYYY
  dtFim?: string;
  comStatus?: 'todas' | 'pendentes' | 'liquidadas';
  filtrarpor?: 'vencimento' | 'liquidacao' | 'criacao' | 'competencia' | 'credito' | 'cancelamento';
  somentePendentes?: number | string; // '0' = all, '1' = pending only
  pesquisa?: string;
  itensPorPagina?: number;
  pagina?: number;
  fetchAllPages?: boolean;
  maxPages?: number;
  signal?: AbortSignal;
  condominiosList?: CondominioItem[];
  onProgress?: (processed: number, total: number) => void;
}

export async function fetchDespesas(
  accessToken: string,
  idCondominio: string = '-1',
  options?: boolean | FetchDespesasOptions
): Promise<{ despesas: DespesaItem[]; error?: string; totalFound?: number }> {
  const opts: FetchDespesasOptions = typeof options === 'boolean' ? { forceRefresh: options } : options || {};
  const cleanCondoParam = String(idCondominio || '').trim();
  const isAllCondominios =
    !cleanCondoParam ||
    cleanCondoParam === '-1' ||
    cleanCondoParam === '0' ||
    cleanCondoParam.toLowerCase() === 'todos';

  // Modo "Todos os Condomínios": a API /despesas/index da Superlógica exige idCondominio específico
  // para retornar a listagem completa; portanto consultamos todos os condomínios válidos em lotes controlados.
  if (isAllCondominios) {
    let targetCondos = (opts.condominiosList || []).filter((c) => isPositiveNumericId(c.id));
    if (targetCondos.length === 0) {
      try {
        const condRes = await fetchCondominios(accessToken);
        targetCondos = (condRes.condominios || []).filter((c) => isPositiveNumericId(c.id));
      } catch {
        targetCondos = [];
      }
    }

    if (targetCondos.length === 0) {
      return { despesas: [], totalFound: 0, error: 'Nenhum condomínio válido encontrado para consulta geral.' };
    }

    const totalCondos = targetCondos.length;
    let processed = 0;
    opts.onProgress?.(0, totalCondos);

    const seen = new Set<string>();
    const aggregated: DespesaItem[] = [];
    let lastError: string | undefined;

    const singleCondoOpts: FetchDespesasOptions = {
      ...opts,
      condominiosList: undefined,
      onProgress: undefined,
    };

    const CONCURRENCY = 4;
    for (let i = 0; i < targetCondos.length; i += CONCURRENCY) {
      if (opts.signal?.aborted) break;
      const chunk = targetCondos.slice(i, i + CONCURRENCY);
      const batchResults = await Promise.all(
        chunk.map(async (condo) => {
          const condoId = String(condo.id).trim();
          try {
            const res = await fetchDespesas(accessToken, condoId, singleCondoOpts);
            return { condoId, res };
          } catch (err: any) {
            return {
              condoId,
              res: { despesas: [] as DespesaItem[], error: err?.message || 'Erro ao consultar condomínio.' },
            };
          } finally {
            processed += 1;
            if (!opts.signal?.aborted) {
              opts.onProgress?.(processed, totalCondos);
            }
          }
        })
      );

      if (opts.signal?.aborted) break;

      for (const { condoId, res } of batchResults) {
        if (res.error && (!res.despesas || res.despesas.length === 0)) {
          lastError = res.error;
        }
        for (const item of res.despesas || []) {
          const resolvedCondoId = isPositiveNumericId(item.idCondominio)
            ? String(item.idCondominio).trim()
            : condoId;
          const uniqueKey = `${resolvedCondoId}::${item.idParcela || item.idDespesa || item.id}`;
          if (!seen.has(uniqueKey)) {
            seen.add(uniqueKey);
            aggregated.push({
              ...item,
              idCondominio: resolvedCondoId,
            });
          }
        }
      }
    }

    aggregated.sort((a, b) => new Date(b.vencimento).getTime() - new Date(a.vencimento).getTime());
    console.log(
      `[Superlógica Despesas] Consulta consolidada concluída (${processed}/${totalCondos} condomínios): ${aggregated.length} despesas carregadas.`
    );
    return {
      despesas: aggregated,
      totalFound: aggregated.length,
      error: aggregated.length === 0 ? lastError : undefined,
    };
  }

  const somentePendentes = opts.somentePendentes !== undefined ? String(opts.somentePendentes) : '0';
  const comStatus = opts.comStatus || (somentePendentes === '1' ? 'pendentes' : 'todas');
  const itensPorPagina = Math.min(opts.itensPorPagina || 50, 50); // Superlogica limit is 50
  const fetchAllPages = opts.fetchAllPages !== false;

  const dtInicioFormatted = formatToSuperlogicaApiDate(opts.dtInicio);
  const dtFimFormatted = formatToSuperlogicaApiDate(opts.dtFim);
  const baseUrl = getEdgeFunctionUrl();

  console.log(`[Superlógica Despesas] Iniciando busca para condomínio ${idCondominio}`, {
    comStatus,
    filtrarpor: opts.filtrarpor,
    dtInicio: dtInicioFormatted,
    dtFim: dtFimFormatted,
    pesquisa: opts.pesquisa,
    baseUrl,
  });

  const fetchStatusBatch = async (targetStatus: string, targetFiltrarPor?: string): Promise<{ items: any[]; error?: string }> => {
    const rawItems: any[] = [];
    let page = opts.pagina || 1;
    let hasMorePages = true;
    const maxPages = fetchAllPages ? (opts.maxPages || 30) : 1;
    let batchError: string | undefined = undefined;

    while (hasMorePages && page <= maxPages) {
      if (opts.signal?.aborted) {
        break;
      }

      const query = new URLSearchParams({
        acao: 'despesas',
        idCondominio: idCondominio || '',
        comStatus: targetStatus,
        comParcelas: '1',
        itensPorPagina: String(itensPorPagina),
        pagina: String(page),
      });

      if (targetFiltrarPor || opts.filtrarpor) {
        query.set('filtrarpor', targetFiltrarPor || opts.filtrarpor!);
      }
      if (dtInicioFormatted) query.set('dtInicio', dtInicioFormatted);
      if (dtFimFormatted) query.set('dtFim', dtFimFormatted);
      if (opts.pesquisa && opts.pesquisa.trim()) query.set('pesquisa', opts.pesquisa.trim());

      const url = `${baseUrl}?${query.toString()}`;

      try {
        let response = await fetch(url, {
          method: 'GET',
          signal: opts.signal,
          headers: {
            'Content-Type': 'application/json',
            apikey: DEFAULT_SUPABASE_ANON_KEY,
            Authorization: `Bearer ${accessToken || DEFAULT_SUPABASE_ANON_KEY}`,
          },
        });

        // Retry automático breve em caso de rate-limit transitório (HTTP 429)
        if (response.status === 429 && !opts.signal?.aborted) {
          await new Promise((resolve) => setTimeout(resolve, 650));
          if (!opts.signal?.aborted) {
            response = await fetch(url, {
              method: 'GET',
              signal: opts.signal,
              headers: {
                'Content-Type': 'application/json',
                apikey: DEFAULT_SUPABASE_ANON_KEY,
                Authorization: `Bearer ${accessToken || DEFAULT_SUPABASE_ANON_KEY}`,
              },
            });
          }
        }

        if (!response.ok) {
          const errorText = await response.text();
          batchError = `HTTP ${response.status}: ${errorText.slice(0, 100)}`;
          console.warn(`[Superlógica Despesas] Erro na resposta (${targetStatus}):`, batchError);
          break;
        }

        const data = await response.json();
        let pageItems: any[] = [];
        if (Array.isArray(data)) {
          pageItems = data;
        } else if (Array.isArray(data?.data)) {
          pageItems = data.data;
        } else if (Array.isArray(data?.despesas)) {
          pageItems = data.despesas;
        } else if (Array.isArray(data?.retorno)) {
          pageItems = data.retorno;
        } else if (data && typeof data === 'object') {
          const entries = Object.entries(data)
            .filter(([key, val]) => !['status', 'msg', 'total', 'success', 'pagina', 'itensPorPagina'].includes(key) && val && typeof val === 'object')
            .map(([, val]) => val);
          if (entries.length > 0) {
            pageItems = entries;
          } else if (data.id_despesa_des || data.id_parcela_pdes) {
            pageItems = [data];
          }
        }

        if (data && data.status && String(data.status).startsWith('4') && data.msg) {
          batchError = `Superlógica [${data.status}]: ${data.msg}`;
          console.warn(`[Superlógica Despesas] Mensagem API (${targetStatus}):`, batchError);
        }

        if (pageItems.length > 0) {
          rawItems.push(...pageItems);
          if (pageItems.length < itensPorPagina || !fetchAllPages) {
            hasMorePages = false;
          } else {
            page += 1;
          }
        } else {
          hasMorePages = false;
        }
      } catch (e: any) {
        if (e?.name === 'AbortError') break;
        batchError = e?.message || 'Falha de rede';
        break;
      }
    }

    return { items: rawItems, error: batchError };
  };

  try {
    const allApiItems: any[] = [];
    let fetchError: string | undefined = undefined;

    // 1. Fetch primary requested status
    const primaryResult = await fetchStatusBatch(comStatus);
    allApiItems.push(...primaryResult.items);
    if (primaryResult.error) fetchError = primaryResult.error;

    // 2. If user requested 'todas', also fetch 'liquidadas' to ensure complete coverage in case API requires explicit flag
    if (comStatus === 'todas' && !opts.signal?.aborted) {
      const parsedSoFar: DespesaItem[] = [];
      allApiItems.forEach((raw: any, idx: number) => {
        parsedSoFar.push(...parseApiDespesaRaw(raw, idCondominio, idx));
      });

      const hasLiquidated = parsedSoFar.some((d) => d.liquidada);
      if (!hasLiquidated) {
        console.log('[Superlógica Despesas] Nenhuma despesa liquidada encontrada em comStatus=todas. Buscando comStatus=liquidadas...');
        const liqResult = await fetchStatusBatch('liquidadas', opts.filtrarpor || 'liquidacao');
        if (liqResult.items.length > 0) {
          allApiItems.push(...liqResult.items);
        }
      }
    }

    if (allApiItems.length > 0) {
      const parsed: DespesaItem[] = [];
      allApiItems.forEach((raw: any, idx: number) => {
        const extracted = parseApiDespesaRaw(raw, idCondominio, idx);
        parsed.push(...extracted);
      });

      // Deduplicate items strictly by condominium + API parcel/expense ID
      const seen = new Set<string>();
      const list: DespesaItem[] = [];
      for (const item of parsed) {
        const condoKey = String(item.idCondominio || idCondominio).trim();
        const uniqueKey = `${condoKey}::${item.idParcela || item.idDespesa || item.id}`;
        if (!seen.has(uniqueKey)) {
          seen.add(uniqueKey);
          list.push(item);
        }
      }

      enrichSiblingParcelas(list);

      list.sort((a, b) => new Date(b.vencimento).getTime() - new Date(a.vencimento).getTime());

      const pendentesCount = list.filter((d) => !d.liquidada).length;
      const liquidadasCount = list.filter((d) => d.liquidada).length;
      console.log(`[Superlógica Despesas] Concluído com sucesso: ${list.length} despesas reais carregadas da API (${pendentesCount} a pagar, ${liquidadasCount} liquidadas).`);

      return { despesas: list, totalFound: list.length, error: fetchError };
    }

    return { despesas: [], totalFound: 0, error: fetchError };
  } catch (err: any) {
    console.error('[Superlógica Despesas] Erro inesperado:', err);
    return { despesas: [], totalFound: 0, error: err.message };
  }
}

/**
 * Busca todas as despesas de todos os meses/períodos para um condomínio específico
 * utilizando paginação em lotes paralelos controlados para resposta rápida na função "Buscar em tudo".
 */
export async function fetchAllDespesasCondominio(
  accessToken: string,
  idCondominio: string,
  options?: { maxPages?: number; batchSize?: number; pesquisa?: string; signal?: AbortSignal }
): Promise<{ despesas: DespesaItem[]; error?: string; aborted?: boolean; truncated?: boolean }> {
  if (!idCondominio || idCondominio === '-1' || idCondominio === '0') {
    return { despesas: [], error: 'Condomínio inválido para pesquisa em todos os meses.' };
  }

  const baseUrl = getEdgeFunctionUrl();
  const itensPorPagina = 50;
  const maxPages = options?.maxPages ?? 80;
  const batchSize = Math.max(1, Math.min(options?.batchSize ?? 4, 6));
  const signal = options?.signal;
  const nowYear = new Date().getFullYear();
  // A API Superlógica restringe a consulta ao mês atual quando dtInicio/dtFim não são enviados;
  // por isso informamos uma janela ampla (MM/DD/YYYY) cobrindo histórico passado e lançamentos futuros.
  const wideDtInicio = `01/01/${Math.min(2018, nowYear - 8)}`;
  const wideDtFim = `12/31/${Math.max(2035, nowYear + 8)}`;

  const extractItemsFromPayload = (data: any): any[] => {
    if (Array.isArray(data)) return data;
    if (Array.isArray(data?.data)) return data.data;
    if (Array.isArray(data?.despesas)) return data.despesas;
    if (Array.isArray(data?.retorno)) return data.retorno;
    if (data && typeof data === 'object') {
      const entries = Object.entries(data)
        .filter(
          ([key, val]) =>
            !['status', 'msg', 'total', 'success', 'pagina', 'itensPorPagina'].includes(key) &&
            val &&
            typeof val === 'object'
        )
        .map(([, val]) => val);
      if (entries.length > 0) return entries;
      if (data.id_despesa_des || data.id_parcela_pdes) return [data];
    }
    return [];
  };

  const fetchSinglePage = async (
    targetStatus: 'todas' | 'liquidadas',
    pageNum: number,
    pesquisaParam?: string
  ): Promise<{ items: any[]; error?: string; aborted?: boolean }> => {
    if (signal?.aborted) return { items: [], aborted: true };

    const query = new URLSearchParams({
      acao: 'despesas',
      idCondominio,
      comStatus: targetStatus,
      comParcelas: '1',
      filtrarpor: targetStatus === 'liquidadas' ? 'liquidacao' : 'vencimento',
      dtInicio: wideDtInicio,
      dtFim: wideDtFim,
      itensPorPagina: String(itensPorPagina),
      pagina: String(pageNum),
    });

    if (pesquisaParam && pesquisaParam.trim()) {
      query.set('pesquisa', pesquisaParam.trim());
    }

    try {
      const response = await fetch(`${baseUrl}?${query.toString()}`, {
        method: 'GET',
        signal,
        headers: getSuperlogicaHeaders(accessToken),
      });

      if (!response.ok) {
        const errorText = await response.text();
        return { items: [], error: `HTTP ${response.status}: ${errorText.slice(0, 120)}` };
      }

      const data = await response.json();
      let pageError: string | undefined;
      if (data && data.status && String(data.status).startsWith('4') && data.msg) {
        pageError = `Superlógica [${data.status}]: ${data.msg}`;
      }
      return { items: extractItemsFromPayload(data), error: pageError };
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        return { items: [], aborted: true };
      }
      return { items: [], error: err?.message || 'Falha de rede' };
    }
  };

  const fetchAllPagesForStatus = async (
    targetStatus: 'todas' | 'liquidadas',
    pesquisaParam?: string,
    pageLimit: number = maxPages
  ): Promise<{ items: any[]; error?: string; aborted?: boolean; reachedEnd: boolean }> => {
    const collected: any[] = [];
    let batchError: string | undefined;
    let nextPage = 1;
    let reachedEnd = false;

    while (nextPage <= pageLimit) {
      if (signal?.aborted) {
        return { items: collected, aborted: true, reachedEnd: false };
      }

      const pageNumbers: number[] = [];
      for (let i = 0; i < batchSize && nextPage + i <= pageLimit; i += 1) {
        pageNumbers.push(nextPage + i);
      }

      const results = await Promise.all(
        pageNumbers.map((p) => fetchSinglePage(targetStatus, p, pesquisaParam))
      );

      for (const res of results) {
        if (res.aborted) {
          return { items: collected, aborted: true, reachedEnd: false };
        }
        if (res.error && !batchError) {
          batchError = res.error;
        }
        if (res.items.length > 0) {
          collected.push(...res.items);
        }
        if (res.items.length < itensPorPagina) {
          reachedEnd = true;
        }
      }

      if (reachedEnd) break;
      nextPage += pageNumbers.length;
    }

    return { items: collected, error: batchError, reachedEnd };
  };

  try {
    const primary = await fetchAllPagesForStatus('todas');
    if (primary.aborted) {
      return { despesas: [], aborted: true };
    }

    const allRaw: any[] = [...primary.items];
    let finalError = primary.error;
    const truncated = !primary.reachedEnd;

    // Se o condomínio tiver mais lançamentos do que o limite de páginas e houver termo pesquisado,
    // faz uma busca complementar filtrada no servidor para garantir que nenhum mês fique de fora
    if (truncated && options?.pesquisa && options.pesquisa.trim() && !signal?.aborted) {
      const targeted = await fetchAllPagesForStatus('todas', options.pesquisa.trim(), 20);
      if (targeted.aborted) {
        return { despesas: [], aborted: true };
      }
      if (targeted.items.length > 0) {
        allRaw.push(...targeted.items);
      }
    }

    const parsedPrimary: DespesaItem[] = [];
    allRaw.forEach((raw, idx) => {
      parsedPrimary.push(...parseApiDespesaRaw(raw, idCondominio, idx));
    });

    const hasLiquidated = parsedPrimary.some((d) => d.liquidada);
    if (!hasLiquidated && !signal?.aborted) {
      const liq = await fetchAllPagesForStatus('liquidadas');
      if (liq.aborted) {
        return { despesas: [], aborted: true };
      }
      if (liq.items.length > 0) {
        allRaw.push(...liq.items);
      }
      if (liq.error && !finalError) {
        finalError = liq.error;
      }
    }

    const parsed: DespesaItem[] = [];
    allRaw.forEach((raw, idx) => {
      parsed.push(...parseApiDespesaRaw(raw, idCondominio, idx));
    });

    const seen = new Set<string>();
    const deduped: DespesaItem[] = [];
    for (const item of parsed) {
      const uniqueKey = item.idParcela || item.idDespesa || item.id;
      if (!seen.has(uniqueKey)) {
        seen.add(uniqueKey);
        deduped.push(item);
      }
    }

    enrichSiblingParcelas(deduped);

    deduped.sort((a, b) => {
      const ta = new Date(a.vencimento || 0).getTime();
      const tb = new Date(b.vencimento || 0).getTime();
      return (isNaN(tb) ? 0 : tb) - (isNaN(ta) ? 0 : ta);
    });

    return { despesas: deduped, error: finalError, truncated };
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      return { despesas: [], aborted: true };
    }
    return { despesas: [], error: err?.message || 'Erro ao pesquisar despesas em todos os meses.' };
  }
}

function mapTipoRecorrenciaToFlRec(
  tipo?: TipoRecorrencia,
  fallback?: string | number,
  isEdit = true
): string {
  if (tipo === 'recorrente_fixa') return '1';
  if (tipo === 'recorrente_variavel') return '2';
  if (tipo === 'extraordinaria') return '0';
  if (tipo === 'sindico') return '3';
  if (tipo === 'avulsa') return isEdit ? '0' : '-1';
  if (fallback !== undefined && fallback !== null && String(fallback).trim() !== '') {
    const fb = String(fallback).trim();
    if (isEdit && fb === '-1') return '0';
    return fb;
  }
  return isEdit ? '0' : '-1';
}

function parseSuperlogicaWriteError(status: number, data: any): string | null {
  if (status >= 400) {
    const errMsg = Array.isArray(data)
      ? data.find((d: any) => d?.msg || d?.error)?.msg || data.find((d: any) => d?.error)?.error
      : data?.msg || data?.error;
    return errMsg || `Erro HTTP ${status}`;
  }
  if (Array.isArray(data)) {
    const errorItem = data.find(
      (item: any) =>
        item &&
        item.status &&
        (String(item.status).startsWith('4') || String(item.status).startsWith('5'))
    );
    if (errorItem) {
      return errorItem.msg || errorItem.error || `Superlógica [${errorItem.status}]`;
    }
  } else if (
    data &&
    data.status &&
    (String(data.status).startsWith('4') || String(data.status).startsWith('5'))
  ) {
    return data?.msg || data?.error || `Superlógica [${data.status}]`;
  }
  return null;
}

function isPositiveNumericId(val?: string | number | null): boolean {
  if (val === undefined || val === null) return false;
  const s = String(val).trim();
  return /^\d+$/.test(s) && Number(s) > 0;
}

function suppliersMatchStrictly(expected?: string, actual?: string): boolean {
  const normExp = normalizeSearchText(expected || '').replace(/\s+/g, ' ').trim();
  const normAct = normalizeSearchText(actual || '').replace(/\s+/g, ' ').trim();
  if (!normExp || !normAct) return false;
  if (normExp === normAct) return true;
  if (normExp.length >= 3 && normAct.includes(normExp)) return true;
  if (normAct.length >= 3 && normExp.includes(normAct)) return true;
  const expTokens = normExp.split(' ').filter((t) => t.length >= 3);
  const actTokens = normAct.split(' ').filter((t) => t.length >= 3);
  if (expTokens.length > 0 && actTokens.length > 0 && expTokens[0] === actTokens[0]) {
    return true;
  }
  return false;
}

/**
 * Aplica e valida na API da Superlógica Condor a alteração do tipo de recorrência (FL_RECORRENTE_DES)
 * de uma despesa específica já lançada.
 *
 * Protocolo de segurança estrito:
 * - Exige ID_CONDOMINIO_COND > 0 e ID_DESPESA_DES > 0 numéricos.
 * - Quando strictPreVerify=true, valida via GET real se a despesa pertence exatamente ao condomínio,
 *   ID e fornecedor esperados ANTES de disparar qualquer escrita.
 * - Usa exclusivamente endpoints dedicados de recorrência (despesas/postrecorrente e despesas/putrecorrente),
 *   sem fallback para despesas/post e sem enviar campos de liquidação.
 * - Após escrita sem erro, reconsulta fetchDespesaDetalhe para confirmar que fl_recorrente_des
 *   realmente mudou no banco da Superlógica.
 */
async function applyDespesaRecorrenciaOnApi(
  accessToken: string,
  idCondominio: string,
  idDespesa: string,
  targetFlRec: string,
  idParcela?: string,
  options?: {
    strictPreVerify?: boolean;
    expectedFornecedor?: string;
  }
): Promise<{ applied: boolean; blocked?: boolean; verifiedFlRec?: string; endpointUsed?: string; error?: string }> {
  const baseUrl = getEdgeFunctionUrl();
  const cleanDesp = String(idDespesa || '').replace(/^[pd]_/, '').split('_')[0].trim();
  const cleanParc = idParcela ? String(idParcela).replace(/^[pd]_/, '').split('_')[0].trim() : '';
  const cleanCondo = String(idCondominio || '').trim();

  if (!isPositiveNumericId(cleanCondo)) {
    return {
      applied: false,
      blocked: true,
      error: `Disparo bloqueado por segurança: ID de condomínio inválido ("${cleanCondo || 'vazio'}").`,
    };
  }

  if (!isPositiveNumericId(cleanDesp)) {
    return {
      applied: false,
      blocked: true,
      error: `Disparo bloqueado por segurança: ID da despesa inválido ("${cleanDesp || 'vazio'}").`,
    };
  }

  const fetchVerifiedDetail = async (): Promise<{
    despesa?: DespesaItem;
    flRec?: string;
    mismatchError?: string;
  }> => {
    try {
      const detRes = await fetchDespesaDetalhe(accessToken, cleanCondo, cleanDesp, cleanParc || undefined);
      const det = detRes.despesa;
      if (!det) {
        return { mismatchError: detRes.error || 'Despesa não localizada neste condomínio na Superlógica.' };
      }

      // Valida que a despesa retornada pertence estritamente ao condomínio solicitado
      const rawCondo = det.raw?.id_condominio_cond ?? det.raw?.ID_CONDOMINIO_COND ?? det.idCondominio;
      if (rawCondo !== undefined && rawCondo !== null && String(rawCondo).trim() !== '' && String(rawCondo).trim() !== cleanCondo) {
        return {
          mismatchError: `Divergência de condomínio detectada (esperado #${cleanCondo}, API retornou #${String(rawCondo).trim()}). Alteração bloqueada.`,
        };
      }

      // Valida que o ID da despesa retornado corresponde exatamente ao alvo
      const returnedDespId = String(det.raw?.id_despesa_des ?? det.raw?.ID_DESPESA_DES ?? det.idDespesa ?? '')
        .replace(/^[pd]_/, '')
        .split('_')[0]
        .trim();
      if (returnedDespId && returnedDespId !== cleanDesp) {
        return {
          mismatchError: `Divergência de ID da despesa (esperado #${cleanDesp}, API retornou #${returnedDespId}). Alteração bloqueada.`,
        };
      }

      // Valida o fornecedor quando em modo de pré-verificação estrita
      if (options?.strictPreVerify && options?.expectedFornecedor) {
        if (!suppliersMatchStrictly(options.expectedFornecedor, det.fornecedor)) {
          return {
            mismatchError: `Fornecedor divergente na API (esperado "${options.expectedFornecedor}", encontrado "${det.fornecedor || 'vazio'}"). Alteração bloqueada.`,
          };
        }
      }

      const rawVal =
        det.raw?.fl_recorrente_des ??
        det.raw?.FL_RECORRENTE_DES ??
        det.flRecorrente;
      return {
        despesa: det,
        flRec: rawVal !== undefined && rawVal !== null ? String(rawVal).trim() : undefined,
      };
    } catch (err: any) {
      return { mismatchError: err?.message || 'Falha ao consultar detalhe da despesa para pré-verificação.' };
    }
  };

  // 1. Pré-verificação real obrigatória antes de qualquer escrita
  const initialCheck = await fetchVerifiedDetail();
  if (options?.strictPreVerify && initialCheck.mismatchError) {
    return {
      applied: false,
      blocked: true,
      error: initialCheck.mismatchError,
    };
  }

  const initialFlRec = initialCheck.flRec;
  if (initialFlRec !== undefined && initialFlRec === targetFlRec) {
    return { applied: true, verifiedFlRec: initialFlRec, endpointUsed: 'already_synced' };
  }

  const validParc = isPositiveNumericId(cleanParc) ? cleanParc : '';
  const attempts: Array<{ acao: string; body: Record<string, any> }> = [
    {
      acao: 'despesas/postrecorrente',
      body: {
        acao: 'despesas/postrecorrente',
        ID_CONDOMINIO_COND: cleanCondo,
        ID_DESPESA_DES: cleanDesp,
        FL_RECORRENTE_DES: targetFlRec,
        FL_RECORRENTEMANUAL_DES: '1',
        ...(validParc ? { ID_PARCELA_PDES: validParc } : {}),
      },
    },
    {
      acao: 'despesas/putrecorrente',
      body: {
        acao: 'despesas/putrecorrente',
        ID_CONDOMINIO_COND: cleanCondo,
        ID_DESPESA_DES: cleanDesp,
        FL_RECORRENTE_DES: targetFlRec,
        FL_RECORRENTEMANUAL_DES: '1',
        ...(validParc ? { ID_PARCELA_PDES: validParc } : {}),
      },
    },
  ];

  let lastError: string | undefined;
  let lastVerified: string | undefined = initialFlRec;

  for (const attempt of attempts) {
    try {
      const reqLog = { url: baseUrl, method: 'PUT', requestBody: attempt.body };
      const res = await fetch(baseUrl, {
        method: 'PUT',
        headers: getSuperlogicaHeaders(accessToken),
        body: JSON.stringify(attempt.body),
      });
      const text = await res.text();
      useDebugStore.getState().addLog({
        ...reqLog,
        responseStatus: res.status,
        responseBody: text,
      });

      let data: any = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { raw: text };
      }

      const apiErr = parseSuperlogicaWriteError(res.status, data);
      if (apiErr) {
        lastError = `[${attempt.acao}] ${apiErr}`;
        continue;
      }

      // Confirma via GET real se a Superlógica realmente persistiu FL_RECORRENTE_DES
      const afterCheck = await fetchVerifiedDetail();
      const afterFlRec = afterCheck.flRec;
      lastVerified = afterFlRec;
      if (afterFlRec !== undefined && afterFlRec === targetFlRec) {
        return {
          applied: true,
          verifiedFlRec: afterFlRec,
          endpointUsed: attempt.acao,
        };
      }
    } catch (err: any) {
      lastError = `[${attempt.acao}] ${err?.message || 'Falha de rede'}`;
    }
  }

  return {
    applied: false,
    verifiedFlRec: lastVerified,
    error:
      lastError ||
      `A Superlógica manteve FL_RECORRENTE_DES="${lastVerified ?? '?'}" (esperado "${targetFlRec}").`,
  };
}

export async function updateDespesa(
  accessToken: string,
  despesa: DespesaItem,
  options?: {
    syncRecorrencia?: boolean;
    syncLinkedRetencoesGrupo?: boolean;
    skipLinkedRetencoesGrupoSync?: boolean;
  }
): Promise<{ success: boolean; data?: any; error?: string }> {
  const baseUrl = getEdgeFunctionUrl();
  const formatSuperlogicaDate = (isoDate: string) => {
    if (!isoDate) return '';
    const parts = isoDate.split('-');
    if (parts.length === 3) {
      return `${parts[1]}/${parts[2]}/${parts[0]}`;
    }
    return isoDate;
  };

  const extractNumericId = (val?: string | number | null): string => {
    if (val === undefined || val === null) return '';
    const cleaned = String(val).replace(/^[pd]_/, '').split('_')[0].trim();
    return /^\d+$/.test(cleaned) ? cleaned : '';
  };

  const cleanDespesaId =
    extractNumericId(despesa.idDespesa) ||
    extractNumericId(despesa.raw?.id_despesa_des) ||
    (String(despesa.id || '').startsWith('d_') ? extractNumericId(despesa.id) : '');

  const cleanParcelaId =
    extractNumericId(despesa.idParcela) ||
    extractNumericId(despesa.raw?.id_parcela_pdes) ||
    (String(despesa.id || '').startsWith('p_') ? extractNumericId(despesa.id) : '');

  if (!cleanParcelaId && !cleanDespesaId) {
    return {
      success: false,
      error: 'Identificador da despesa/parcela não encontrado. Edição bloqueada para evitar duplicação.',
    };
  }

  // Trava de segurança contábil: bloqueia edição apenas para despesas já liquidadas em mês fechado
  // ou quando houver data de liquidação em período fechado (vencimento e data do documento são permitidos).
  const editCondoId = String(despesa.idCondominio || despesa.raw?.id_condominio_cond || '').trim();
  if (editCondoId && editCondoId !== '-1' && editCondoId !== '0') {
    const closingDateIso = await resolveCondominioClosingDateIso(accessToken, editCondoId);
    if (closingDateIso) {
      const existingBlock = getDespesaClosedPeriodBlockReason(despesa, closingDateIso, 'editar');
      if (existingBlock) {
        return { success: false, error: existingBlock };
      }

      const liqMsg = checkDateAgainstClosingPeriod(
        despesa.dataLiquidacao,
        closingDateIso,
        'a data de liquidação'
      );
      if (liqMsg) {
        return { success: false, error: liqMsg };
      }
    }
  }

  const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
  const valorDesconto = round2(Math.max(0, Number(despesa.valorDesconto || 0)));
  const valorJuros = round2(Math.max(0, Number(despesa.valorJuros || 0)));
  const valorMulta = round2(Math.max(0, Number(despesa.valorMulta || 0)));
  const valorPrincipal = round2(
    despesa.valorOriginal !== undefined && despesa.valorOriginal > 0
      ? Number(despesa.valorOriginal)
      : Number(despesa.valor)
  );
  const valorFinal = round2(Number(despesa.valor));
  const dtVencFormatted = formatSuperlogicaDate(despesa.vencimento);
  const dtDespFormatted = formatSuperlogicaDate(despesa.dataDespesa || despesa.vencimento);

  // Importante (confirmado em testes na API Superlógica Condor):
  // - PUT /v2/condor/despesas/put executa criação (duplicando a despesa).
  // - PUT /v2/condor/despesas/index com ID_PARCELA_PDES na raiz entra no modo "Parcela alterada"
  //   e IGNORA RETENCOES, APROPRIACAO e campos de Consumo, preservando o cabeçalho/emissão original intacto.
  // - PUT /v2/condor/despesas/index com ID_DESPESA_DES + DESPESA_PARCELA (SEM ID_PARCELA_PDES na raiz)
  //   entra no modo "Despesa alterada", salvando RETENCOES, APROPRIACAO, Consumo, Tributação e Parcela in-place!
  const useDespesaBranch = !!cleanDespesaId;

  const flRecStr = mapTipoRecorrenciaToFlRec(despesa.recorrente, despesa.flRecorrente, true);
  const originalRawFlRec =
    despesa.raw?.fl_recorrente_des ??
    despesa.raw?.FL_RECORRENTE_DES ??
    despesa.raw?.fl_recorrente ??
    despesa.raw?.FL_RECORRENTE;
  const shouldVerifyRecorrencia =
    !!cleanDespesaId &&
    !options?.skipLinkedRetencoesGrupoSync &&
    (options?.syncRecorrencia === true ||
      (originalRawFlRec !== undefined &&
        originalRawFlRec !== null &&
        String(originalRawFlRec).trim() !== flRecStr));

  const payload: Record<string, any> = {
    acao: 'despesas/index',
    ID_CONDOMINIO_COND: String(despesa.idCondominio),
    ID_PLANOCONTA_PLC: despesa.contaContabil,
    ST_NOME_CON: despesa.fornecedor,
    ID_FORMA_PAG: String(despesa.formaPagamento ?? '0'),
    FL_RECORRENTE_DES: flRecStr,
    // Obrigatório na Superlógica Condor para aplicar a alteração manual do tipo de recorrência
    FL_RECORRENTEMANUAL_DES: '1',
  };
  payload.DT_DESPESA_DES = dtDespFormatted;

  if (useDespesaBranch) {
    payload.ID_DESPESA_DES = cleanDespesaId;
    const parcelaObj: Record<string, string> = {
      DT_VENCIMENTO_PDES: dtVencFormatted,
      VL_VALOR_PDES: valorFinal.toFixed(2),
      VL_DESCONTO_PDES: valorDesconto.toFixed(2),
      VL_JUROS_PDES: valorJuros.toFixed(2),
      VL_MULTA_PDES: valorMulta.toFixed(2),
      ID_FORMA_PAG: String(despesa.formaPagamento ?? '0'),
    };
    if (cleanParcelaId) {
      parcelaObj.ID_PARCELA_PDES = cleanParcelaId;
    }
    if (despesa.idContaBancaria) {
      parcelaObj.ID_CONTABANCO_CB = String(despesa.idContaBancaria);
    }
    if (despesa.codigoBarras && despesa.codigoBarras.trim()) {
      parcelaObj.ST_CODIGOBARRAS_PDES = despesa.codigoBarras.trim();
    }
    payload.DESPESA_PARCELA = [parcelaObj];
  } else {
    // Fallback raro quando apenas ID_PARCELA_PDES está disponível sem ID_DESPESA_DES
    payload.ID_PARCELA_PDES = cleanParcelaId;
    payload.DT_VENCIMENTO_PDES = dtVencFormatted;
    payload.VL_VALOR_PDES = valorFinal.toFixed(2);
    payload.VL_DESCONTO_PDES = valorDesconto.toFixed(2);
    payload.VL_JUROS_PDES = valorJuros.toFixed(2);
    payload.VL_MULTA_PDES = valorMulta.toFixed(2);
    if (despesa.codigoBarras && despesa.codigoBarras.trim()) {
      payload.ST_CODIGOBARRAS_PDES = despesa.codigoBarras.trim();
    }
  }

  if (despesa.idContato) {
    payload.ID_CONTATO_CON = String(despesa.idContato);
  }
  if (despesa.nomeRecebedor !== undefined) {
    payload.ST_NOMERECEBEDOR_FAV = despesa.nomeRecebedor;
  }
  if (despesa.tipoDocumento) {
    payload.ID_TIPO_DOC = String(despesa.tipoDocumento);
  }
  if (despesa.numeroDocumento !== undefined) {
    payload.ST_DOCUMENTO_DES = despesa.numeroDocumento;
  }
  if (despesa.serieNota !== undefined) {
    payload.ST_SERIENOTA_DES = despesa.serieNota;
  }
  if (despesa.idContaBancaria) {
    payload.ID_CONTABANCO_CB = String(despesa.idContaBancaria);
  }
  if (despesa.observacoes !== undefined) {
    payload.ST_OBSERVACAO_DES = despesa.observacoes;
  }
  if (despesa.observacoesInternas !== undefined) {
    payload.ST_OBSERVACAOINTERNA_DES = despesa.observacoesInternas;
    payload.TX_ANOTACAO_DES = despesa.observacoesInternas;
  }

  // Consumo (Água, Energia, Gás / Medição)
  if (despesa.consumoMatricula !== undefined) {
    const mat = despesa.consumoMatricula.trim();
    payload.ST_CONSUMOMATRICULA_DES = mat;
    if (mat) {
      payload.ST_MATRICULA_DES = mat;
    }
  }
  if (despesa.unidadeConsumo !== undefined) {
    const un = despesa.unidadeConsumo.trim();
    const idUnidade = unidadeConsumoToFlag(un);
    payload.FL_CONSUMOUNIDADE_DES = idUnidade;
    payload.ID_UNIDADECONSUMO_DES = idUnidade;
    payload.FL_UNIDADECONSUMO_DES = idUnidade;
    if (un) {
      payload.ST_UNIDADECONSUMO_DES = un;
    }
  }
  if (despesa.diasConsumo !== undefined) {
    const dias = despesa.diasConsumo.trim();
    payload.NM_CONSUMODIAS_DES = dias;
    payload.NM_DIASCONSUMO_DES = dias;
  }
  if (despesa.totalConsumo !== undefined) {
    const totalRaw = despesa.totalConsumo.trim();
    const totalClean = totalRaw ? totalRaw.replace(/\./g, '').replace(',', '.') : '';
    payload.NM_CONSUMOTOTAL_DES = totalClean;
    payload.VL_TOTALCONSUMO_DES = totalClean;
  }
  if (despesa.codigoInstalacao !== undefined) {
    const inst = despesa.codigoInstalacao.trim();
    payload.ST_CONSUMOCODIGOINSTALACAO_DES = inst;
    payload.ST_CODIGOINSTALACAO_DES = inst;
  }

  // Tributação (EFD-Reinf)
  if (despesa.idClassificacaoTributaria !== undefined) {
    payload.ID_CLASSIFICACAOTRIBUTARIA_DES = despesa.idClassificacaoTributaria;
  }
  if (despesa.idServicoPrestado !== undefined) {
    payload.ID_CLASSSERVICOPRESTADO_DES = despesa.idServicoPrestado;
    payload.ID_SERVICOPRESTADO_DES = despesa.idServicoPrestado;
  }
  if (despesa.idNaturezaRendimento !== undefined) {
    payload.ID_NATREND_DES = despesa.idNaturezaRendimento;
    payload.ID_NATUREZARENDIMENTO_DES = despesa.idNaturezaRendimento;
  }

  // Retenções de Impostos (RV2)
  // Na Superlógica, FL_RETERIMPOSTO_DES na raiz pertence apenas à despesa filha de retenção;
  // na despesa principal ele fica 0 e cada item de RETENCOES define seu próprio FL_RETERIMPOSTO_DES.
  if (despesa.idOrigemRetencao && despesa.reterImposto !== undefined) {
    payload.FL_RETERIMPOSTO_DES = despesa.reterImposto ? '1' : '0';
  }
  if (despesa.valorTotalNf !== undefined && despesa.valorTotalNf > 0) {
    payload.VL_RV2_TOTALNF_DES = Number(despesa.valorTotalNf).toFixed(2);
  }
  // Quando despesa.retencoes é undefined -> omite RETENCOES (preserva retenções existentes intactas).
  // Quando despesa.retencoes é um array (inclusive [] vazio) -> sincroniza/substitui os lançamentos de imposto vinculados.
  if (Array.isArray(despesa.retencoes)) {
    const validRets = despesa.retencoes.filter((ret) => Number(ret.valor || 0) > 0);
    if (validRets.length > 0) {
      if (!payload.VL_RV2_TOTALNF_DES) {
        payload.VL_RV2_TOTALNF_DES = valorPrincipal.toFixed(2);
      }
      payload.RETENCOES = validRets.map((ret) => {
        const vRet = round2(Number(ret.valor || 0));
        const item: Record<string, string> = {
          ID_RV2_IMPOSTO_DES: String(ret.imposto || '2'),
          DT_VENCIMENTO_PDES: formatSuperlogicaDate(ret.vencimento || despesa.vencimento),
          FL_RETERIMPOSTO_DES: ret.reter ? '1' : '0',
          VL_RV2_VALORRETIDO_DES: vRet.toFixed(2),
          VL_VALOR_PDES: vRet.toFixed(2),
        };
        if (ret.complemento) {
          item.ST_COMPLEMENTO_PDES = ret.complemento;
        }
        if (ret.codigoBarras) {
          item.ST_CODIGOBARRAS_PDES = ret.codigoBarras;
        }
        return item;
      });
    } else {
      // Array explicitamente vazio remove as retenções vinculadas e restaura o valor bruto na despesa principal
      payload.RETENCOES = [];
    }
  }

  // Envia apropriações como array estruturado JSON.
  // Regra obrigatória da Superlógica no modo "Despesa alterada":
  // a soma de APROPRIACAO[].VL_VALOR_PDES deve bater exatamente com DESPESA_PARCELA[0].VL_VALOR_PDES.
  const normalApro = (despesa.apropriacoes || []).filter((a) => !a.especial && a.contaContabil);
  if (normalApro.length > 1) {
    for (const ap of normalApro) {
      if (!isValidAnalyticalAccountCode(ap.contaContabil)) {
        return {
          success: false,
          error: `Conta contábil inválida ("${ap.contaContabil || 'não informada'}"). Selecione uma conta analítica válida no plano de contas (ex: 2.1.1).`,
        };
      }
    }
    const rawSum = normalApro.reduce((acc, ap) => acc + Math.max(0, Number(ap.valor || 0)), 0);
    const needsScale = rawSum > 0 && Math.abs(rawSum - valorFinal) > 0.005;
    let runningSum = 0;

    payload.APROPRIACAO = normalApro.map((ap, idx) => {
      let apVal = round2(Math.max(0, Number(ap.valor || 0)));
      if (needsScale) {
        if (idx === normalApro.length - 1) {
          apVal = round2(Math.max(0, valorFinal - runningSum));
        } else {
          apVal = round2((apVal / rawSum) * valorFinal);
        }
      }
      runningSum = round2(runningSum + apVal);

      const isLiquidadaSafe = Boolean(
        despesa.liquidada || (despesa.dataLiquidacao && despesa.dataLiquidacao !== '0000-00-00')
      );
      const gs = resolveGrupoSaldo(
        isLiquidadaSafe
          ? ap.idGrupoSaldo || ap.grupoSaldo || despesa.raw?.id_gruposaldo_gs || despesa.idGrupoSaldo || despesa.grupoSaldo
          : ap.idGrupoSaldo || ap.grupoSaldo || despesa.idGrupoSaldo || despesa.grupoSaldo
      );
      const item: Record<string, string> = {
        ST_CONTA_CONT: ap.contaContabil,
        ST_DESCRICAO_CONT: `${ap.contaContabil} ${ap.descricaoConta}`.trim(),
        ST_COMPLEMENTO_APRO: idx === 0 ? (despesa.complemento ?? '') : (ap.complemento || despesa.complemento || ''),
        VL_VALOR_PDES: apVal.toFixed(2),
        ID_GRUPOSALDO_GS: gs.id,
        ST_NOMEGRUPOSALDO_GS: gs.nome,
      };
      if (ap.id) item.ID_APROPRIACAO_APRO = String(ap.id);
      return item;
    });
  } else {
    const existingSingle = normalApro[0];
    const resolvedSingleConta = pickValidAnalyticalAccountCode(
      despesa.contaContabil,
      existingSingle?.contaContabil
    );
    if (!resolvedSingleConta) {
      return {
        success: false,
        error: `Conta contábil inválida ("${despesa.contaContabil || 'não informada'}"). Selecione uma conta analítica válida no plano de contas (ex: 2.1.1).`,
      };
    }
    const isLiquidadaSafe = Boolean(
      despesa.liquidada || (despesa.dataLiquidacao && despesa.dataLiquidacao !== '0000-00-00')
    );
    const gs = resolveGrupoSaldo(
      isLiquidadaSafe
        ? existingSingle?.idGrupoSaldo || existingSingle?.grupoSaldo || despesa.raw?.id_gruposaldo_gs || despesa.idGrupoSaldo || despesa.grupoSaldo
        : despesa.idGrupoSaldo || despesa.grupoSaldo || existingSingle?.idGrupoSaldo || existingSingle?.grupoSaldo
    );
    const item: Record<string, string> = {
      ST_CONTA_CONT: resolvedSingleConta,
      ST_DESCRICAO_CONT: `${resolvedSingleConta} ${despesa.descricaoConta}`.trim(),
      ST_COMPLEMENTO_APRO: despesa.complemento ?? '',
      VL_VALOR_PDES: valorFinal.toFixed(2),
      ID_GRUPOSALDO_GS: gs.id,
      ST_NOMEGRUPOSALDO_GS: gs.nome,
    };
    if (existingSingle?.id) item.ID_APROPRIACAO_APRO = String(existingSingle.id);
    payload.APROPRIACAO = [item];
  }

  clearSuperlogicaCache();

  const reqLog = { url: baseUrl, method: 'PUT', requestBody: payload };

  try {
    const res = await fetch(baseUrl, {
      method: 'PUT',
      headers: getSuperlogicaHeaders(accessToken),
      body: JSON.stringify(payload),
    });

    const text = await res.text();
    useDebugStore.getState().addLog({
      ...reqLog,
      responseStatus: res.status,
      responseBody: text,
    });

    let data: any = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }

    if (!res.ok) {
      const errMsg = Array.isArray(data)
        ? data.find((d: any) => d?.msg || d?.error)?.msg || data.find((d: any) => d?.error)?.error
        : data?.msg || data?.error;
      return { success: false, error: errMsg || `Erro HTTP ${res.status}` };
    }

    // Superlógica costuma retornar HTTP 206 com array [{ status: "500", msg: "..." }] em falhas de validação
    if (Array.isArray(data)) {
      const errorItem = data.find(
        (item: any) =>
          item &&
          item.status &&
          (String(item.status).startsWith('4') || String(item.status).startsWith('5'))
      );
      if (errorItem) {
        return {
          success: false,
          error: errorItem.msg || errorItem.error || `Superlógica [${errorItem.status}]`,
        };
      }
    } else if (data && data.status && (String(data.status).startsWith('4') || String(data.status).startsWith('5'))) {
      return { success: false, error: data?.msg || data?.error || `Superlógica [${data.status}]` };
    }

    if (shouldVerifyRecorrencia && cleanDespesaId) {
      const recRes = await applyDespesaRecorrenciaOnApi(
        accessToken,
        String(despesa.idCondominio),
        cleanDespesaId,
        flRecStr,
        cleanParcelaId || undefined
      );
      clearSuperlogicaCache();
      if (!recRes.applied) {
        return {
          success: false,
          data,
          error: `Os demais dados foram salvos, mas a Superlógica não aplicou a alteração da recorrência. ${recRes.error || ''}`.trim(),
        };
      }
    }

    // Sincroniza o Grupo de Saldo das retenções vinculadas quando o saldo da despesa principal é alterado
    // ou quando retenções são criadas/recriadas em uma despesa com Fundo de Reserva (3) ou Extraordinário (2).
    const isParentLiquidada = Boolean(
      despesa.liquidada || (despesa.dataLiquidacao && despesa.dataLiquidacao !== '0000-00-00')
    );
    const resolvedTargetGs = resolveDominantGrupoSaldo(
      Array.isArray(payload.APROPRIACAO) ? payload.APROPRIACAO : undefined,
      despesa.idGrupoSaldo || despesa.grupoSaldo
    );
    const rawAproFirst = Array.isArray(despesa.raw?.apropriacao)
      ? despesa.raw.apropriacao[0]
      : Array.isArray(despesa.raw?.APROPRIACAO)
        ? despesa.raw.APROPRIACAO[0]
        : despesa.raw?.apropriacao || despesa.raw?.APROPRIACAO;
    const prevRawGsVal =
      rawAproFirst?.id_gruposaldo_gs ??
      rawAproFirst?.ID_GRUPOSALDO_GS ??
      rawAproFirst?.st_nomegruposaldo_gs ??
      rawAproFirst?.ST_NOMEGRUPOSALDO_GS ??
      despesa.raw?.id_gruposaldo_gs ??
      despesa.raw?.ID_GRUPOSALDO_GS ??
      despesa.raw?.st_nomegruposaldo_gs ??
      despesa.raw?.ST_NOMEGRUPOSALDO_GS;
    const rawGsChanged =
      Boolean(prevRawGsVal) && resolveGrupoSaldo(prevRawGsVal).id !== resolvedTargetGs.id;
    const sentNonEmptyRetencoes = Array.isArray(despesa.retencoes) && despesa.retencoes.length > 0;
    const shouldSyncLinkedRetGs =
      !options?.skipLinkedRetencoesGrupoSync &&
      !despesa.idOrigemRetencao &&
      !isParentLiquidada &&
      Boolean(cleanDespesaId) &&
      (options?.syncLinkedRetencoesGrupo === true ||
        rawGsChanged ||
        (sentNonEmptyRetencoes && resolvedTargetGs.id !== '1'));

    if (shouldSyncLinkedRetGs) {
      try {
        await syncLinkedRetencoesGrupoSaldo(accessToken, {
          idCondominio: String(despesa.idCondominio),
          idDespesaOrigem: cleanDespesaId,
          targetGrupoSaldo: resolvedTargetGs,
          dataEmissaoIso: despesa.dataDespesa,
          dataVencimentoIso: despesa.vencimento,
          extraDatesIso: (despesa.retencoes || []).map((r) => r.vencimento).filter(Boolean),
          retryIfEmpty: sentNonEmptyRetencoes,
        });
      } catch (gsSyncErr) {
        console.warn('[updateDespesa] Sincronização do Grupo de Saldo nas retenções vinculadas:', gsSyncErr);
      }
    }

    return { success: true, data };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function deleteDespesa(
  accessToken: string,
  despesaId: string,
  parcelaId?: string,
  context?: {
    idCondominio?: string;
    vencimento?: string;
    dataDespesa?: string;
    dataLiquidacao?: string;
    liquidada?: boolean;
    raw?: any;
  }
): Promise<{ success: boolean; error?: string }> {
  const cleanDespesaId = despesaId ? despesaId.replace(/^[pd]_\D*/, '').trim() : '';
  const cleanParcelaId = parcelaId ? parcelaId.replace(/^[pd]_\D*/, '').trim() : '';

  const finalParcelaId = cleanParcelaId || cleanDespesaId || (parcelaId ? String(parcelaId).trim() : '') || (despesaId ? String(despesaId).trim() : '');
  const finalDespesaId = cleanDespesaId || (despesaId ? String(despesaId).trim() : '');

  if (!finalParcelaId && !finalDespesaId) {
    console.error('[deleteDespesa] Bloqueado: ID de despesa ou parcela inválido ou vazio.');
    return { success: false, error: 'Identificador da despesa ou parcela não fornecido para exclusão.' };
  }

  // Trava de segurança contábil: impede exclusão apenas de despesa já liquidada em período fechado
  const cleanCondoId = String(context?.idCondominio || context?.raw?.id_condominio_cond || '').trim();
  let refDateIso = parseClosingOrApiDateToIso(context?.dataLiquidacao);

  if (cleanCondoId && cleanCondoId !== '-1' && cleanCondoId !== '0') {
    const closingDateIso = await resolveCondominioClosingDateIso(accessToken, cleanCondoId);
    if (closingDateIso) {
      const ctxBlock = getDespesaClosedPeriodBlockReason(
        {
          liquidada: Boolean(context?.liquidada),
          dataLiquidacao: context?.dataLiquidacao,
          vencimento: context?.vencimento || '',
          dataDespesa: context?.dataDespesa,
          raw: context?.raw,
        },
        closingDateIso,
        'excluir'
      );
      if (ctxBlock) {
        return { success: false, error: ctxBlock };
      }

      // Caso o chamador não tenha informado estado de liquidação (ou esteja liquidada sem data), consulta viva antes de excluir
      if (!context || (context.liquidada && !refDateIso)) {
        const detRes = await fetchDespesaDetalhe(
          accessToken,
          cleanCondoId,
          finalDespesaId || finalParcelaId,
          finalParcelaId || undefined
        );
        if (detRes.despesa) {
          const liveBlock = getDespesaClosedPeriodBlockReason(detRes.despesa, closingDateIso, 'excluir');
          if (liveBlock) {
            return { success: false, error: liveBlock };
          }
          refDateIso = parseClosingOrApiDateToIso(detRes.despesa.dataLiquidacao);
        }
      }
    }
  }

  // Ensure any cached session keys are purged
  clearSuperlogicaCache();

  const baseUrl = getEdgeFunctionUrl();
  const payload: Record<string, any> = {
    acao: 'excluir_despesa',
    ID_PARCELA_PDES: finalParcelaId,
    ID_DESPESA_DES: finalDespesaId,
  };
  if (cleanCondoId && isPositiveNumericId(cleanCondoId)) {
    payload._guardCondoId = cleanCondoId;
  }
  if (refDateIso) {
    payload._guardRefDate = refDateIso;
  }

  const reqLog = { url: baseUrl, method: 'POST', requestBody: payload };

  try {
    const res = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: DEFAULT_SUPABASE_ANON_KEY,
        Authorization: `Bearer ${accessToken || DEFAULT_SUPABASE_ANON_KEY}`,
      },
      body: JSON.stringify(payload),
    });
    
    const text = await res.text();
    useDebugStore.getState().addLog({
      ...reqLog,
      responseStatus: res.status,
      responseBody: text,
    });

    if (!res.ok) {
      return { success: false, error: `Erro HTTP ${res.status}: ${text}` };
    }
    
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = {};
    }

    if (data?.status && (String(data.status).startsWith('4') || String(data.status).startsWith('5'))) {
       return { success: false, error: data.msg || data.error || data.description || 'Erro desconhecido da Superlógica' };
    }

    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function estornarDespesa(
  accessToken: string,
  parcelaId: string,
  context?: {
    idCondominio?: string;
    idDespesa?: string;
    dataLiquidacao?: string;
    vencimento?: string;
    raw?: any;
  }
): Promise<{ success: boolean; error?: string }> {
  const cleanParcelaId = parcelaId ? String(parcelaId).replace(/^[pd]_\D*/, '').trim() : '';
  if (!cleanParcelaId) {
    console.error('[estornarDespesa] Bloqueado: ID da parcela não fornecido para estorno.');
    return { success: false, error: 'Identificador da parcela não fornecido para estorno.' };
  }

  // Trava de segurança contábil: impede estorno de liquidação em mês já fechado
  const cleanCondoId = String(context?.idCondominio || context?.raw?.id_condominio_cond || '').trim();
  let liqDateIso = parseClosingOrApiDateToIso(
    context?.dataLiquidacao || context?.raw?.dt_liquidacao_pdes || context?.raw?.DT_LIQUIDACAO_PDES
  );

  if (cleanCondoId && cleanCondoId !== '-1' && cleanCondoId !== '0') {
    const closingDateIso = await resolveCondominioClosingDateIso(accessToken, cleanCondoId);
    if (closingDateIso) {
      const ctxBlock = getDespesaClosedPeriodBlockReason(
        {
          liquidada: true,
          dataLiquidacao: context?.dataLiquidacao,
          vencimento: context?.vencimento || '',
          raw: context?.raw,
        },
        closingDateIso,
        'estornar'
      );
      if (ctxBlock) {
        return { success: false, error: ctxBlock };
      }

      if (!liqDateIso) {
        const cleanDespId = String(context?.idDespesa || '').replace(/^[pd]_\D*/, '').trim();
        const detRes = await fetchDespesaDetalhe(
          accessToken,
          cleanCondoId,
          cleanDespId || cleanParcelaId,
          cleanParcelaId
        );
        if (detRes.despesa) {
          const liveBlock = getDespesaClosedPeriodBlockReason(detRes.despesa, closingDateIso, 'estornar');
          if (liveBlock) {
            return { success: false, error: liveBlock };
          }
          liqDateIso = parseClosingOrApiDateToIso(detRes.despesa.dataLiquidacao);
        }
      }
    }
  }

  const baseUrl = getEdgeFunctionUrl();
  const payload: Record<string, any> = {
    acao: 'estornar_despesa',
    ID_PARCELA_PDES: cleanParcelaId,
  };
  if (cleanCondoId && isPositiveNumericId(cleanCondoId)) {
    payload._guardCondoId = cleanCondoId;
  }
  if (liqDateIso) {
    payload._guardRefDate = liqDateIso;
  }

  const reqLog = { url: baseUrl, method: 'POST', requestBody: payload };

  try {
    const res = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: DEFAULT_SUPABASE_ANON_KEY,
        Authorization: `Bearer ${accessToken || DEFAULT_SUPABASE_ANON_KEY}`,
      },
      body: JSON.stringify(payload),
    });
    
    const text = await res.text();
    useDebugStore.getState().addLog({
      ...reqLog,
      responseStatus: res.status,
      responseBody: text,
    });

    if (!res.ok) {
      return { success: false, error: `Erro HTTP ${res.status}: ${text}` };
    }
    
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = {};
    }

    if (data?.status && (String(data.status).startsWith('4') || String(data.status).startsWith('5'))) {
       return { success: false, error: data.msg || data.error || data.description || 'Erro desconhecido da Superlógica' };
    }

    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

function getTodayLocalIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function shiftIsoDateDays(isoDate: string, deltaDays: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || '').trim());
  const base = match
    ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
    : new Date();
  base.setDate(base.getDate() + deltaDays);
  const y = base.getFullYear();
  const m = String(base.getMonth() + 1).padStart(2, '0');
  const d = String(base.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function diffIsoDateDays(earlierIso: string, laterIso: string): number {
  const m1 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(earlierIso || '').trim());
  const m2 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(laterIso || '').trim());
  if (!m1 || !m2) return 0;
  const d1 = Date.UTC(Number(m1[1]), Number(m1[2]) - 1, Number(m1[3]));
  const d2 = Date.UTC(Number(m2[1]), Number(m2[2]) - 1, Number(m2[3]));
  return Math.max(0, Math.round((d2 - d1) / (24 * 60 * 60 * 1000)));
}

export async function liquidarDespesa(
  accessToken: string,
  despesa: {
    idCondominio?: string;
    idDespesa?: string;
    idParcela?: string;
    valor?: number;
    dataLiquidacao?: string;
    formaPagamento?: string;
    idContaBancaria?: string;
    numeroCheque?: string;
    valorDesconto?: number;
    valorJuros?: number;
    valorMulta?: number;
    emitirRecibo?: boolean;
    strictPreVerify?: boolean;
    expectedFornecedor?: string;
  }
): Promise<{ success: boolean; blocked?: boolean; error?: string; data?: any }> {
  const cleanCondo = despesa.idCondominio ? String(despesa.idCondominio).trim() : '';
  const cleanIdDespesa = despesa.idDespesa
    ? String(despesa.idDespesa).replace(/^[pd]_/, '').split('_')[0].trim()
    : '';
  const cleanIdParcela = despesa.idParcela
    ? String(despesa.idParcela).replace(/^[pd]_/, '').split('_')[0].trim()
    : '';

  const hasValidDesp = isPositiveNumericId(cleanIdDespesa);
  const hasValidParc = isPositiveNumericId(cleanIdParcela);
  const hasValidCondo = isPositiveNumericId(cleanCondo);

  if (!hasValidDesp && !hasValidParc) {
    console.error('[liquidarDespesa] Bloqueado: ID de despesa ou parcela não fornecido para liquidação pontual.');
    return {
      success: false,
      blocked: true,
      error: 'Liquidação bloqueada por segurança: identificador numérico da despesa ou parcela é obrigatório.',
    };
  }

  if (despesa.strictPreVerify && !hasValidCondo) {
    return {
      success: false,
      blocked: true,
      error: `Liquidação bloqueada por segurança: ID do condomínio inválido ("${cleanCondo || 'vazio'}").`,
    };
  }

  // Trava de segurança contábil: impede liquidar com data igual ou anterior ao fechamento do condomínio
  if (hasValidCondo) {
    const closingDateIso = await resolveCondominioClosingDateIso(accessToken, cleanCondo);
    if (closingDateIso) {
      const targetLiqDate = despesa.dataLiquidacao || getTodayLocalIsoDate();
      const closedLiqMsg = checkDateAgainstClosingPeriod(
        targetLiqDate,
        closingDateIso,
        'a data de liquidação'
      );
      if (closedLiqMsg) {
        return {
          success: false,
          blocked: true,
          error: closedLiqMsg,
        };
      }
    }
  }

  // Pré-verificação estrita na Superlógica (GET) antes de gravar a liquidação
  if (despesa.strictPreVerify && hasValidCondo) {
    try {
      const detRes = await fetchDespesaDetalhe(
        accessToken,
        cleanCondo,
        hasValidDesp ? cleanIdDespesa : cleanIdParcela,
        hasValidParc ? cleanIdParcela : undefined
      );

      if (!detRes.despesa) {
        return {
          success: false,
          blocked: true,
          error:
            detRes.error ||
            `Liquidação bloqueada: despesa #${cleanIdDespesa || cleanIdParcela} não foi localizada no condomínio #${cleanCondo}.`,
        };
      }

      const det = detRes.despesa;
      const detCondo = String(det.idCondominio || '').trim();
      const detDespId = String(det.idDespesa || '').replace(/^[pd]_/, '').split('_')[0].trim();

      if (detCondo && detCondo !== cleanCondo) {
        return {
          success: false,
          blocked: true,
          error: `Liquidação bloqueada: despesa pertence ao condomínio #${detCondo} e não ao condomínio #${cleanCondo}.`,
        };
      }

      if (hasValidDesp && detDespId && detDespId !== cleanIdDespesa) {
        return {
          success: false,
          blocked: true,
          error: `Liquidação bloqueada: divergência de ID da despesa (esperado #${cleanIdDespesa}, encontrado #${detDespId}).`,
        };
      }

      if (det.liquidada || (det.dataLiquidacao && String(det.dataLiquidacao).trim() !== '')) {
        return {
          success: false,
          blocked: true,
          error: `Liquidação bloqueada: a despesa #${cleanIdDespesa || cleanIdParcela} já consta como liquidada na Superlógica.`,
        };
      }

      const rawStatusFlag = String(det.raw?.fl_status_pdes ?? det.raw?.FL_STATUS_PDES ?? '').trim();
      const rawCancelFlag = String(det.raw?.fl_cancelada_pdes ?? det.raw?.FL_CANCELADA_PDES ?? '').trim();
      if (rawStatusFlag === '2' || rawCancelFlag === '1') {
        return {
          success: false,
          blocked: true,
          error: `Liquidação bloqueada: a despesa #${cleanIdDespesa || cleanIdParcela} consta como cancelada/estornada na Superlógica.`,
        };
      }

      if (despesa.expectedFornecedor && det.fornecedor) {
        if (!suppliersMatchStrictly(despesa.expectedFornecedor, det.fornecedor)) {
          return {
            success: false,
            blocked: true,
            error: `Liquidação bloqueada: fornecedor divergente na Superlógica (esperado "${despesa.expectedFornecedor}", encontrado "${det.fornecedor}").`,
          };
        }
      }
    } catch (err: any) {
      return {
        success: false,
        blocked: true,
        error: `Falha na pré-verificação de segurança antes da liquidação: ${err?.message || 'erro desconhecido'}`,
      };
    }
  }

  const baseUrl = getEdgeFunctionUrl();
  const hoje = getTodayLocalIsoDate();
  const dtLiquidacao = formatDataSuperlogica(despesa.dataLiquidacao || hoje);
  const valorStr =
    despesa.valor !== undefined && !isNaN(Number(despesa.valor))
      ? Number(despesa.valor).toFixed(2)
      : undefined;
  const descontoNum = Math.max(0, Number(despesa.valorDesconto ?? 0) || 0);
  const multaNum = Math.max(0, Number(despesa.valorMulta ?? 0) || 0);
  const jurosNum = Math.max(0, Number(despesa.valorJuros ?? 0) || 0);

  const payload: Record<string, any> = {
    acao: 'liquidar_despesa',
    ID_CONDOMINIO_COND: hasValidCondo ? cleanCondo : undefined,
    ID_DESPESA_DES: hasValidDesp ? cleanIdDespesa : undefined,
    ID_PARCELA_PDES: hasValidParc ? cleanIdParcela : undefined,
    CHECK_LIQUIDAR_TODOS_CH: '0',
    DT_LIQUIDACAO_PDES: dtLiquidacao,
    VL_PAGO: valorStr,
    VL_DESCONTO_PDES: descontoNum > 0 ? descontoNum.toFixed(2) : '0',
    VL_MULTA_PDES: multaNum > 0 ? multaNum.toFixed(2) : '0',
    VL_JUROS_PDES: jurosNum > 0 ? jurosNum.toFixed(2) : '0',
  };

  if (despesa.formaPagamento !== undefined && String(despesa.formaPagamento).trim() !== '') {
    payload.ID_FORMA_PAG = String(despesa.formaPagamento).trim();
  }
  if (
    despesa.idContaBancaria &&
    despesa.idContaBancaria !== 'principal' &&
    despesa.idContaBancaria !== 'fundo_reserva'
  ) {
    payload.ID_CONTABANCO_CB = String(despesa.idContaBancaria).trim();
  }
  if (despesa.numeroCheque && despesa.numeroCheque.trim() !== '') {
    payload.NM_NUMERO_CH = despesa.numeroCheque.trim();
  }
  if (despesa.emitirRecibo !== undefined) {
    payload.FL_EMITIR_RECIBO = despesa.emitirRecibo ? '1' : '0';
  }

  const reqLog = { url: baseUrl, method: 'POST', requestBody: payload };

  try {
    const res = await fetch(baseUrl, {
      method: 'POST',
      headers: getSuperlogicaHeaders(accessToken),
      body: JSON.stringify(payload),
    });

    const text = await res.text();
    useDebugStore.getState().addLog({
      ...reqLog,
      responseStatus: res.status,
      responseBody: text,
    });

    if (!res.ok) {
      return { success: false, error: `Erro HTTP ${res.status}: ${text.slice(0, 220)}` };
    }

    let data: any;
    try {
      data = JSON.parse(text);
    } catch {
      data = {};
    }

    const slStatusErr = extractSuperlogicaStatusError(data);
    if (slStatusErr) {
      return { success: false, error: slStatusErr, data };
    }

    if (data?.status && (String(data.status).startsWith('4') || String(data.status).startsWith('5'))) {
      return {
        success: false,
        error: data.msg || data.error || data.description || 'Erro ao liquidar despesa na Superlógica.',
        data,
      };
    }

    clearSuperlogicaCache();
    return { success: true, data };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Erro de conexão ao liquidar despesa.' };
  }
}

/**
 * Consulta despesas PENDENTES reais na Superlógica para o módulo de Liquidação Diária,
 * organizadas estritamente em ordem de condomínio.
 * - Modo padrão (`includeOverdue = false`): vencimentos na janela do dia útil (`dayWindowStartDate..targetDate`),
 *   incluindo automaticamente fins de semana e feriados imediatamente anteriores quando `targetDate` for dia útil.
 * - Modo estendido (`includeOverdue = true`): inclui também pendências atrasadas do intervalo `overdueRange`
 *   (mês específico, ano específico ou janela em dias) sem poluir com lançamentos fora do período escolhido.
 */
export async function fetchDespesasPendentesLiquidacaoDiaria(
  accessToken: string,
  params: {
    targetDate: string; // YYYY-MM-DD
    dayWindowStartDate?: string; // YYYY-MM-DD (início da janela considerando fim de semana/feriados)
    includeOverdue: boolean;
    overdueRange?: { startDate: string; endDate: string } | null;
    overdueDaysWindow?: number;
    condominios: CondominioItem[];
    targetCondominioId?: string;
    onProgress?: (processed: number, total: number, currentName: string) => void;
  }
): Promise<{ items: LiquidacaoDiariaItem[]; error?: string }> {
  const { targetDate, includeOverdue, condominios, targetCondominioId, onProgress } = params;
  const overdueWindow = Math.max(1, Math.min(365, params.overdueDaysWindow ?? 30));

  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(targetDate || '').trim())) {
    return { items: [], error: 'Data selecionada inválida para consulta de liquidação.' };
  }

  const validCondos = (condominios || []).filter((c) => isPositiveNumericId(c.id));
  const condosToQuery =
    targetCondominioId && isPositiveNumericId(targetCondominioId)
      ? validCondos.filter((c) => String(c.id).trim() === String(targetCondominioId).trim())
      : validCondos;

  if (condosToQuery.length === 0) {
    return { items: [], error: 'Nenhum condomínio válido disponível para consulta.' };
  }

  // Ordena previamente os condomínios em ordem natural para feedback progressivo consistente
  const sortedCondos = [...condosToQuery].sort((a, b) =>
    (a.nome || '').localeCompare(b.nome || '', 'pt-BR', { numeric: true, sensitivity: 'base' })
  );

  const autoRolloverStart = computeBusinessDayRolloverWindow(targetDate).startDate;
  const dayStart =
    params.dayWindowStartDate &&
    /^\d{4}-\d{2}-\d{2}$/.test(params.dayWindowStartDate) &&
    params.dayWindowStartDate <= targetDate
      ? params.dayWindowStartDate
      : autoRolloverStart;
  const dayEnd = targetDate;

  // Intervalo estrito de atrasadas (sempre anterior ao início da janela do dia útil)
  const maxOverdueEnd = shiftIsoDateDays(dayStart, -1);
  let ovStart = '';
  let ovEnd = '';
  if (includeOverdue) {
    if (
      params.overdueRange &&
      /^\d{4}-\d{2}-\d{2}$/.test(params.overdueRange.startDate) &&
      /^\d{4}-\d{2}-\d{2}$/.test(params.overdueRange.endDate)
    ) {
      ovStart = params.overdueRange.startDate;
      ovEnd = params.overdueRange.endDate < maxOverdueEnd ? params.overdueRange.endDate : maxOverdueEnd;
    } else if (params.overdueRange !== null) {
      ovStart = shiftIsoDateDays(dayStart, -overdueWindow);
      ovEnd = maxOverdueEnd;
    }
  }
  const hasValidOverdueRange = Boolean(includeOverdue && ovStart && ovEnd && ovStart <= ovEnd);

  // Define 1 consulta contígua ou 2 consultas paralelas quando o mês/ano de atrasadas for distante da data atual
  const queryRanges: Array<{ dtInicio: string; dtFim: string }> = [];
  if (!hasValidOverdueRange) {
    queryRanges.push({ dtInicio: dayStart, dtFim: dayEnd });
  } else if (shiftIsoDateDays(ovEnd, 1) >= dayStart) {
    queryRanges.push({ dtInicio: ovStart, dtFim: dayEnd });
  } else {
    queryRanges.push({ dtInicio: ovStart, dtFim: ovEnd });
    queryRanges.push({ dtInicio: dayStart, dtFim: dayEnd });
  }

  const allItems: LiquidacaoDiariaItem[] = [];
  const seenKeys = new Set<string>();
  let processed = 0;
  let lastError: string | undefined;

  const CONCURRENCY = 5;
  for (let i = 0; i < sortedCondos.length; i += CONCURRENCY) {
    const batch = sortedCondos.slice(i, i + CONCURRENCY);
    await Promise.all(
      batch.map(async (condo) => {
        const condoId = String(condo.id).trim();
        const condoNome = (condo.nome || `Condomínio #${condoId}`).trim();
        try {
          const rangeResponses = await Promise.all(
            queryRanges.map((rg) =>
              fetchDespesas(accessToken, condoId, {
                comStatus: 'pendentes',
                filtrarpor: 'vencimento',
                dtInicio: rg.dtInicio,
                dtFim: rg.dtFim,
                forceRefresh: true,
              })
            )
          );

          const mergedDespesas: DespesaItem[] = [];
          for (const res of rangeResponses) {
            if (res.error && (!res.despesas || res.despesas.length === 0)) {
              lastError = res.error;
            }
            if (Array.isArray(res.despesas)) {
              mergedDespesas.push(...res.despesas);
            }
          }

          for (const d of mergedDespesas) {
            // Apenas pendentes reais (descarta qualquer item já liquidado ou cancelado/estornado)
            if (d.liquidada) continue;
            if (d.dataLiquidacao && String(d.dataLiquidacao).trim() !== '') continue;
            const rawFlagStatus = String(d.raw?.fl_status_pdes ?? d.raw?.FL_STATUS_PDES ?? '').trim();
            const rawFlagCancel = String(d.raw?.fl_cancelada_pdes ?? d.raw?.FL_CANCELADA_PDES ?? '').trim();
            if (rawFlagStatus === '1' || rawFlagStatus === '2' || rawFlagCancel === '1') continue;

            // Trava estrita de pertencimento ao condomínio consultado
            const itemCondoId = String(d.idCondominio || condoId).trim();
            if (itemCondoId !== condoId) continue;

            const venc = String(d.vencimento || '').trim();
            if (!/^\d{4}-\d{2}-\d{2}$/.test(venc)) continue;

            // Filtro rigoroso de data conforme janela do dia útil + período escolhido de atrasadas
            const inDayWindow = venc >= dayStart && venc <= dayEnd;
            const inOverdueWindow = hasValidOverdueRange && venc >= ovStart && venc <= ovEnd;
            if (!inDayWindow && !inOverdueWindow) continue;

            const cleanDesp = String(d.idDespesa || '').replace(/^[pd]_/, '').split('_')[0].trim();
            const cleanParc = String(d.idParcela || '').replace(/^[pd]_/, '').split('_')[0].trim();
            const dedupeKey = `${condoId}:::${cleanParc || cleanDesp || d.id}`;
            if (seenKeys.has(dedupeKey)) continue;
            seenKeys.add(dedupeKey);

            const isRolloverNaoUtil = venc >= dayStart && venc < targetDate;
            const rolloverLabel = isRolloverNaoUtil ? getNonBusinessDayShortLabel(venc) : undefined;
            const isAtrasada = venc < dayStart;
            const diasAtraso = isAtrasada ? diffIsoDateDays(venc, targetDate) : 0;
            const hasValidId = isPositiveNumericId(cleanParc) || isPositiveNumericId(cleanDesp);
            const valorNum = Number(d.valor) || 0;

            let canLiquidate = true;
            let blockedReason: string | undefined;
            if (!hasValidId) {
              canLiquidate = false;
              blockedReason = 'Despesa sem ID numérico de despesa/parcela retornado pela Superlógica.';
            } else if (valorNum <= 0) {
              canLiquidate = false;
              blockedReason = 'Despesa com valor zerado ou inválido para liquidação.';
            }

            const numeroCheque = String(d.raw?.nm_numero_ch ?? d.raw?.st_cheque_pdes ?? '').trim();

            allItems.push({
              uid: `${condoId}::${cleanDesp || '0'}::${cleanParc || d.id}`,
              idCondominio: condoId,
              condominioNome: condoNome,
              idDespesa: isPositiveNumericId(cleanDesp) ? cleanDesp : '',
              idParcela: isPositiveNumericId(cleanParc) ? cleanParc : undefined,
              fornecedor: (d.fornecedor || 'Fornecedor não informado').trim(),
              descricao: (d.complemento || '').trim(),
              contaContabil: (d.contaContabil || '').trim(),
              descricaoConta: (d.descricaoConta || '').trim() || undefined,
              numeroDocumento: (d.numeroDocumento || '').trim() || undefined,
              vencimento: venc,
              valor: valorNum,
              valorOriginal: d.valorOriginal ?? valorNum,
              valorDesconto: d.valorDesconto ?? 0,
              valorJuros: d.valorJuros ?? 0,
              valorMulta: d.valorMulta ?? 0,
              formaPagamento: d.formaPagamento ? String(d.formaPagamento).trim() : '0',
              idContaBancaria: d.idContaBancaria ? String(d.idContaBancaria).trim() : undefined,
              descricaoContaBancaria: d.descricaoContaBancaria?.trim() || undefined,
              numeroCheque: numeroCheque || undefined,
              isAtrasada,
              diasAtraso,
              isRolloverNaoUtil,
              rolloverLabel,
              canLiquidate,
              blockedReason,
              despesa: {
                ...d,
                idCondominio: condoId,
                idDespesa: isPositiveNumericId(cleanDesp) ? cleanDesp : d.idDespesa,
                idParcela: isPositiveNumericId(cleanParc) ? cleanParc : d.idParcela,
              },
            });
          }
        } catch (err: any) {
          lastError = err?.message || 'Erro ao consultar despesas pendentes.';
        } finally {
          processed += 1;
          onProgress?.(processed, sortedCondos.length, condoNome);
        }
      })
    );
  }

  // Ordenação estrita: 1º Condomínio (ordem natural), 2º Vencimento (mais antigas primeiro), 3º Fornecedor
  allItems.sort((a, b) => {
    const condoCmp = a.condominioNome.localeCompare(b.condominioNome, 'pt-BR', {
      numeric: true,
      sensitivity: 'base',
    });
    if (condoCmp !== 0) return condoCmp;
    if (a.vencimento !== b.vencimento) return a.vencimento.localeCompare(b.vencimento);
    return a.fornecedor.localeCompare(b.fornecedor, 'pt-BR', { sensitivity: 'base' });
  });

  if (allItems.length === 0 && lastError && sortedCondos.length === 1) {
    return { items: [], error: lastError };
  }

  return { items: allItems };
}

// ============================================================================
// DESPESAS RECORRENTES NÃO LANÇADAS (SUPERLÓGICA CONDOR API OFICIAL)
// Endpoint: GET /v2/condor/despesas/despesasrecorrente
// ============================================================================

export interface FetchDespesasRecorrentesOptions {
  idCondominio?: string;
  dtInicio?: string; // MM/DD/YYYY or YYYY-MM-DD
  dtFim?: string;    // MM/DD/YYYY or YYYY-MM-DD
  condominiosList?: CondominioItem[];
  contasMap?: Map<string, ContaAnalitica>;
  pastDespesas?: DespesaItem[];
  forceRefresh?: boolean;
}

export function formatSuperlogicaDateParam(dateStr?: string): string {
  if (!dateStr) return '';
  const trimmed = dateStr.trim();
  // If YYYY-MM-DD -> MM/DD/YYYY
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [y, m, d] = trimmed.split('-');
    return `${m}/${d}/${y}`;
  }
  // If DD/MM/YYYY with day > 12 -> MM/DD/YYYY
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(trimmed)) {
    const [p1, p2, y] = trimmed.split('/');
    if (parseInt(p1, 10) > 12) {
      return `${p2}/${p1}/${y}`;
    }
  }
  return trimmed;
}

export async function fetchDespesasRecorrentesNaoLancadas(
  accessToken: string,
  options: FetchDespesasRecorrentesOptions = {}
): Promise<{
  items: DespesaRecorrentePendente[];
  total: number;
  error?: string;
}> {
  const baseUrl = getEdgeFunctionUrl();
  const condominiosList = options.condominiosList || [];
  const contasMap = options.contasMap || new Map<string, ContaAnalitica>();
  const pastDespesas = options.pastDespesas || [];

  const condMap = new Map<string, string>();
  condominiosList.forEach((c) => {
    condMap.set(String(c.id), c.nome || `Condomínio #${c.id}`);
  });

  const dtInicio = formatSuperlogicaDateParam(options.dtInicio) || '01/01/2020';
  const dtFim = formatSuperlogicaDateParam(options.dtFim) || '12/31/2030';

  // Helper para buscar página a página de um condomínio (preservando o número da página para evitar descartar contratos distintos na mesma página)
  const fetchRecorrentesForCondominio = async (condId: string): Promise<Array<{ raw: any; page: number }>> => {
    const rawEntries: Array<{ raw: any; page: number }> = [];
    let page = 1;
    let hasMore = true;
    const maxPages = 10;

    const actionCandidates = [
      'despesas/despesasrecorrente',
      'despesasrecorrente',
    ];

    while (hasMore && page <= maxPages) {
      let pageFetched = false;

      for (const action of actionCandidates) {
        try {
          const queryParams = new URLSearchParams();
          queryParams.set('acao', action);
          if (condId && condId !== '-1' && condId !== 'todos') {
            queryParams.set('idCondominio', condId);
          }
          queryParams.set('dtInicio', dtInicio);
          queryParams.set('dtFim', dtFim);
          queryParams.set('itensPorPagina', '50');
          queryParams.set('pagina', String(page));

          const url = `${baseUrl}?${queryParams.toString()}`;
          const response = await fetch(url, {
            method: 'GET',
            cache: 'no-store',
            headers: getSuperlogicaHeaders(accessToken),
          });

          if (!response.ok) continue;

          const data = await response.json();
          let pageItems: any[] = [];

          if (Array.isArray(data)) {
            pageItems = data;
          } else if (Array.isArray(data?.data)) {
            pageItems = data.data;
          } else if (Array.isArray(data?.despesas)) {
            pageItems = data.despesas;
          } else if (Array.isArray(data?.recorrentes)) {
            pageItems = data.recorrentes;
          } else if (Array.isArray(data?.retorno)) {
            pageItems = data.retorno;
          } else if (data && typeof data === 'object') {
            const entries = Object.entries(data)
              .filter(([k, v]) => !['status', 'msg', 'total', 'success', 'pagina', 'itensPorPagina'].includes(k) && v && typeof v === 'object')
              .map(([, v]) => v);
            if (entries.length > 0) {
              pageItems = entries;
            } else if (data.id_despesa_des || data.id_despesarecorrente_drec || data.st_nome_con || data.st_descricao_des) {
              pageItems = [data];
            }
          }

          if (pageItems.length > 0) {
            const currentPage = page;
            pageItems.forEach((item) => rawEntries.push({ raw: item, page: currentPage }));
            if (pageItems.length < 50) {
              hasMore = false;
            } else {
              page += 1;
            }
            pageFetched = true;
            break;
          } else if (response.ok && data?.status !== '500') {
            hasMore = false;
            pageFetched = true;
            break;
          }
        } catch {
          // tentar próximo candidato
        }
      }

      if (!pageFetched) {
        hasMore = false;
      }
    }

    return rawEntries;
  };

  try {
    let allRawEntries: Array<{ raw: any; page: number }> = [];
    const isSingleCondominio = options.idCondominio && options.idCondominio !== '-1' && options.idCondominio !== 'todos';

    if (isSingleCondominio) {
      allRawEntries = await fetchRecorrentesForCondominio(String(options.idCondominio));
    } else {
      // Modo Geral: buscar despesas recorrentes de todos os condomínios
      const targetCondominios = condominiosList.length > 0
        ? condominiosList
        : [{ id: '-1', nome: 'Todos os Condomínios' }];

      // Executa requisições em lotes paralelos de 5 condomínios para alta performance
      const batchSize = 5;
      for (let i = 0; i < targetCondominios.length; i += batchSize) {
        const chunk = targetCondominios.slice(i, i + batchSize);
        const results = await Promise.all(
          chunk.map((c) => fetchRecorrentesForCondominio(String(c.id)))
        );
        results.forEach((res) => allRawEntries.push(...res));
      }
    }

    const pickNonEmptyStr = (...vals: any[]): string => {
      for (const v of vals) {
        if (v !== undefined && v !== null) {
          const s = String(v).trim();
          if (s) return s;
        }
      }
      return '';
    };

    const pickNonEmptyId = (...vals: any[]): string => {
      for (const v of vals) {
        if (v !== undefined && v !== null) {
          const s = String(v).trim();
          if (s && s !== '0') return s;
        }
      }
      return '';
    };

    // Parser dos registros retornados da API
    const parsedList: DespesaRecorrentePendente[] = [];
    const seenCrossPageSignatures = new Map<string, number>();
    const usedItemIds = new Set<string>();

    allRawEntries.forEach(({ raw, page }) => {
      if (!raw || typeof raw !== 'object') return;

      const idCond =
        pickNonEmptyStr(
          raw.ID_CONDOMINIO_COND,
          raw.id_condominio_cond,
          raw.ID_COND,
          raw.id_cond,
          options.idCondominio
        ) || '1';

      const condNome = condMap.get(idCond) || pickNonEmptyStr(raw.st_nome_cond, raw.ST_NOME_COND) || `Condomínio #${idCond}`;

      const firstParcelaForId = Array.isArray(raw.despesa_parcela) ? raw.despesa_parcela[0] : undefined;
      const explicitRecId = pickNonEmptyId(
        raw.ID_DESPESARECORRENTE_DREC,
        raw.id_despesarecorrente_drec,
        raw.ID_RECORRENTE,
        raw.id_recorrente
      );
      const explicitDespId = pickNonEmptyId(raw.ID_DESPESA_DES, raw.id_despesa_des);
      const explicitParcId = pickNonEmptyId(
        raw.ID_PARCELA_PDES,
        raw.id_parcela_pdes,
        firstParcelaForId?.id_parcela_pdes,
        firstParcelaForId?.ID_PARCELA_PDES
      );
      const explicitGenericId = pickNonEmptyId(raw.id, raw.ID);

      const fornecedor =
        pickNonEmptyStr(
          raw.ST_NOME_CON,
          raw.st_nome_con,
          raw.ST_FANTASIA_CON,
          raw.st_fantasia_con,
          raw.ST_NOMERECEBEDOR_FAV,
          raw.st_nomerecebedor_fav,
          raw.ST_FAVORECIDO_FAV,
          raw.st_favorecido_fav,
          raw.ST_NOME_FAV,
          raw.st_nome_fav,
          raw.fornecedor
        ) || 'Fornecedor';

      const rawIdContato = cleanStr(
        raw.ID_CONTATO_CON ??
        raw.id_contato_con ??
        raw.ID_FAVORECIDO_CON ??
        raw.id_favorecido_con ??
        raw.ID_FORNECEDOR_CON ??
        raw.id_fornecedor_con ??
        raw.ID_CONTATO ??
        raw.id_contato
      );

      const rawCpfCnpj = cleanStr(
        raw.ST_CPF_CON ??
        raw.st_cpf_con ??
        raw.ST_CNPJ_CON ??
        raw.st_cnpj_con ??
        raw.ST_CPFCNPJ_CON ??
        raw.st_cpfcnpj_con ??
        raw.ST_CPFCNPJRECEBEDOR_CON ??
        raw.st_cpfcnpjrecebedor_con ??
        raw.ST_CNPJ_FAV ??
        raw.st_cnpj_fav ??
        raw.ST_CPF_FAV ??
        raw.st_cpf_fav
      );

      // Ocultar silenciosamente despesas que contenham EBAC Administração de Condomínios
      const checkEbac = (txt: any) => {
        if (!txt) return false;
        return String(txt)
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase()
          .includes('ebac');
      };

      if (
        checkEbac(fornecedor) ||
        checkEbac(raw.st_nomerecebedor_fav) ||
        checkEbac(raw.ST_NOMERECEBEDOR_FAV) ||
        checkEbac(raw.st_favorecido_fav) ||
        checkEbac(raw.ST_FAVORECIDO_FAV) ||
        checkEbac(raw.st_descricao_des) ||
        checkEbac(raw.ST_DESCRICAO_DES) ||
        checkEbac(raw.st_complemento_des) ||
        checkEbac(raw.ST_COMPLEMENTO_DES)
      ) {
        return;
      }

      // Extrair apropriação do registro recorrente caso exista (evita confundir ID_PLANOCONTA_PLC numérico como "15" com ST_CONTA_CONT)
      const rawAproSource = raw.apropriacao ?? raw.APROPRIACAO;
      const rawAproArr: any[] = Array.isArray(rawAproSource)
        ? rawAproSource
        : rawAproSource && typeof rawAproSource === 'object'
          ? Object.values(rawAproSource)
          : [];
      const primaryRecApro =
        rawAproArr.find((a) => a && String(a.fl_especial_apro ?? a.FL_ESPECIAL_APRO ?? '0') !== '1' && isValidAnalyticalAccountCode(a.st_conta_cont ?? a.ST_CONTA_CONT)) ||
        rawAproArr[0];

      const rawDesc = String(
        raw.ST_DESCRICAO_CONT ??
        raw.st_descricao_cont ??
        primaryRecApro?.ST_DESCRICAO_CONT ??
        primaryRecApro?.st_descricao_cont ??
        raw.ST_TITULO_PLC ??
        raw.st_titulo_plc ??
        raw.ST_NOME_PLC ??
        raw.st_nome_plc ??
        raw.ST_TITULO_CONT ??
        raw.st_titulo_cont ??
        raw.ST_DESCRICAO_PLC ??
        raw.st_descricao_plc ??
        raw.NM_CONTA ??
        raw.nm_conta ??
        ''
      ).trim();

      // Resolver conta contábil real (NUNCA usar ID_PLANOCONTA_PLC numérico como "15" no lugar de ST_CONTA_CONT!)
      let contaContabil = pickValidAnalyticalAccountCode(
        raw.ST_CONTA_CONT,
        raw.st_conta_cont,
        primaryRecApro?.ST_CONTA_CONT,
        primaryRecApro?.st_conta_cont,
        raw.ST_CONTA_PLC,
        raw.st_conta_plc,
        raw.ST_CODIGOCONTA_PLC,
        raw.st_codigoconta_plc,
        raw.ST_MASCARA_CONT,
        raw.st_mascara_cont
      );
      let descricaoConta = '';

      // 1. Se ainda não encontrou código analítico válido, tentar recuperar pelo histórico real do mesmo fornecedor/condomínio
      if (!contaContabil && pastDespesas && pastDespesas.length > 0) {
        const normFornecedor = fornecedor
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase()
          .trim();
        const pastMatch = pastDespesas.find((d) => {
          if (String(d.idCondominio) !== idCond) return false;
          if (!isValidAnalyticalAccountCode(d.contaContabil)) return false;
          const f = (d.fornecedor || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .trim();
          return !!f && !!normFornecedor && (f === normFornecedor || f.includes(normFornecedor) || normFornecedor.includes(f));
        });
        if (pastMatch) {
          contaContabil = pastMatch.contaContabil.trim();
          if (pastMatch.descricaoConta && !/^\d+$/.test(pastMatch.descricaoConta.trim())) {
            descricaoConta = pastMatch.descricaoConta.trim();
          }
        }
      }

      // 2. Resolver nome/código no contasMap (apenas por código analítico válido ou descrição textual)
      if (contaContabil && contasMap.has(contaContabil)) {
        const found = contasMap.get(contaContabil)!;
        if (isValidAnalyticalAccountCode(found.codigo)) {
          contaContabil = found.codigo;
          descricaoConta = found.nome;
        }
      } else if (!contaContabil && rawDesc && !/^\d+$/.test(rawDesc)) {
        const normRawDesc = rawDesc
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase()
          .trim();
        for (const acc of contasMap.values()) {
          if (!isValidAnalyticalAccountCode(acc.codigo)) continue;
          const normAccName = (acc.nome || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .trim();
          if (normAccName && normAccName === normRawDesc) {
            contaContabil = acc.codigo;
            descricaoConta = acc.nome;
            break;
          }
        }
      }

      if (!descricaoConta) {
        // Se a descrição for idêntica ao código numérico (ex: "15"), descartar
        if (rawDesc && rawDesc !== contaContabil && !/^\d+$/.test(rawDesc)) {
          descricaoConta = rawDesc;
        } else {
          descricaoConta = fornecedor ? `Despesa com ${fornecedor}` : 'Despesas Administrativas';
        }
      }

      // Limpar prefixo "Outros para", "Outros", "Outro para" indesejado na descrição da conta
      descricaoConta = descricaoConta
        .replace(/^(?:outros?\s+para\s*|outros?\s*[-–—:]*\s*)/i, '')
        .trim();

      const normText = (s: string) =>
        (s || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/\s+/g, ' ')
          .toLowerCase()
          .trim();

      const isSameAsAccountCategory = (cand: string): boolean => {
        const nc = normText(cand);
        if (!nc) return true;
        if (descricaoConta && nc === normText(descricaoConta)) return true;
        if (rawDesc && nc === normText(rawDesc)) return true;
        if (contaContabil && contasMap.has(contaContabil)) {
          const accName = contasMap.get(contaContabil)?.nome || '';
          if (accName && nc === normText(accName)) return true;
        }
        return false;
      };

      const rawComplementCandidates = [
        primaryRecApro?.ST_COMPLEMENTO_APRO,
        primaryRecApro?.st_complemento_apro,
        raw.ST_COMPLEMENTO_APRO,
        raw.st_complemento_apro,
        raw.ST_COMPLEMENTO_DES,
        raw.st_complemento_des,
        raw.ST_COMPLEMENTO_PDES,
        raw.st_complemento_pdes,
        raw.complemento,
        raw.ST_DESCRICAO_DES,
        raw.st_descricao_des,
        raw.ST_DESCRICAO,
        raw.st_descricao,
      ];

      let complemento = '';
      for (const rawCand of rawComplementCandidates) {
        const cleaned = String(rawCand ?? '')
          .trim()
          .replace(/^(?:outros?\s+para\s*|outros?\s*[-–—:]*\s*)/i, '')
          .trim();
        if (cleaned && !isSameAsAccountCategory(cleaned)) {
          complemento = cleaned;
          break;
        }
      }

      // Se o endpoint de recorrentes não trouxe complemento real (ou trouxe apenas o nome da categoria),
      // puxa o complemento real do último lançamento anterior em pastDespesas
      if (!complemento && pastDespesas && pastDespesas.length > 0) {
        const normForn = normText(fornecedor);
        const matchingPast = pastDespesas
          .filter((d) => {
            if (!d || String(d.idCondominio) !== idCond) return false;
            const df = normText(d.fornecedor || '');
            return !!df && !!normForn && (df === normForn || df.includes(normForn) || normForn.includes(df));
          })
          .sort((a, b) => {
            const aContaMatch = contaContabil && a.contaContabil === contaContabil ? 1 : 0;
            const bContaMatch = contaContabil && b.contaContabil === contaContabil ? 1 : 0;
            if (bContaMatch !== aContaMatch) return bContaMatch - aContaMatch;
            const da = new Date(a.vencimento || a.dataDespesa || 0).getTime();
            const db = new Date(b.vencimento || b.dataDespesa || 0).getTime();
            return db - da;
          });

        for (const past of matchingPast) {
          const pastApro = (past.apropriacoes || []).find((a) => !a.especial && a.complemento?.trim());
          const pastCand = String(
            pastApro?.complemento ||
            past.apropriacoes?.[0]?.complemento ||
            past.complemento ||
            ''
          ).trim();
          if (pastCand && !isSameAsAccountCategory(pastCand) && normText(pastCand) !== normText(past.descricaoConta || '')) {
            complemento = pastCand;
            break;
          }
        }
      }

      // Tipo de Recorrência
      const flRec = String(
        raw.FL_RECORRENTE_DES ??
        raw.fl_recorrente_des ??
        raw.FL_TIPO_DES ??
        raw.fl_tipo_des ??
        raw.FL_RECORRENTE ??
        raw.fl_recorrente ??
        raw.tipo ??
        '1'
      );

      let tipoRecorrencia: 'recorrente_fixa' | 'recorrente_variavel' | 'sindico' = 'recorrente_fixa';
      if (flRec === '2' || flRec.toLowerCase().includes('var')) {
        tipoRecorrencia = 'recorrente_variavel';
      } else if (flRec === '3' || flRec.toLowerCase().includes('sind')) {
        tipoRecorrencia = 'sindico';
      }

      // Dia de Vencimento
      let diaVencimento = 10;
      const rawDia = raw.NU_DIA_VENCIMENTO ?? raw.nu_dia_vencimento ?? raw.NU_DIAVENCIMENTO_DES ?? raw.nu_diavencimento_des ?? raw.dia_vencimento ?? raw.NU_DIA_DES ?? raw.nu_dia_des ?? raw.dia;
      if (rawDia !== undefined && !isNaN(Number(rawDia))) {
        diaVencimento = Math.min(Math.max(parseInt(String(rawDia), 10), 1), 31);
      } else {
        const rawDate = raw.DT_VENCIMENTO_DES ?? raw.dt_vencimento_des ?? raw.DT_VENCIMENTO_PDES ?? raw.dt_vencimento_pdes ?? raw.dt_vencimento;
        if (rawDate) {
          const iso = normalizeSuperlogicaDateToIso(rawDate);
          if (iso) {
            const day = parseInt(iso.split('-')[2], 10);
            if (!isNaN(day)) diaVencimento = day;
          }
        }
      }

      // Data de Vencimento sugerida para a competência da busca
      let targetYear = new Date().getFullYear();
      let targetMonth = new Date().getMonth() + 1;

      // Se options.dtInicio ou options.dtFim foi informado no formato ISO (YYYY-MM-DD) ou BR (DD/MM/YYYY)
      if (options.dtInicio) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(options.dtInicio.trim())) {
          const [y, m] = options.dtInicio.trim().split('-');
          targetYear = parseInt(y, 10) || targetYear;
          targetMonth = parseInt(m, 10) || targetMonth;
        } else if (/^\d{2}\/\d{2}\/\d{4}$/.test(options.dtInicio.trim())) {
          const [, m, y] = options.dtInicio.trim().split('/');
          targetYear = parseInt(y, 10) || targetYear;
          targetMonth = parseInt(m, 10) || targetMonth;
        }
      } else if (options.dtFim) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(options.dtFim.trim())) {
          const [y, m] = options.dtFim.trim().split('-');
          targetYear = parseInt(y, 10) || targetYear;
          targetMonth = parseInt(m, 10) || targetMonth;
        }
      }

      // A Superlógica envia `ordenacao` no formato YYYYMMDD + flRecorrente (ex.: "202611302" para dia 31 ajustado em Nov/2026)
      const rawOrdenacao = String(raw.ordenacao ?? raw.ORDENACAO ?? '').trim();
      let ordenacaoIso = '';
      if (/^\d{8}/.test(rawOrdenacao)) {
        const oy = parseInt(rawOrdenacao.slice(0, 4), 10);
        const om = parseInt(rawOrdenacao.slice(4, 6), 10);
        const od = parseInt(rawOrdenacao.slice(6, 8), 10);
        if (oy >= 2000 && om >= 1 && om <= 12 && od >= 1 && od <= 31) {
          const maxDayOrd = new Date(oy, om, 0).getDate();
          const safeOrdDay = Math.min(od, maxDayOrd);
          ordenacaoIso = `${oy}-${String(om).padStart(2, '0')}-${String(safeOrdDay).padStart(2, '0')}`;
          diaVencimento = safeOrdDay;
        }
      }

      // Garante dia válido no mês alvo (evita data inválida como "2026-11-31" que seria descartada pelo filtro de período)
      const lastDayOfTargetMonth = new Date(targetYear, targetMonth, 0).getDate();
      const safeTargetDay = Math.min(Math.max(diaVencimento, 1), lastDayOfTargetMonth);
      const targetMonthStr = String(targetMonth).padStart(2, '0');
      const targetDayStr = String(safeTargetDay).padStart(2, '0');
      const defaultCalculatedDate = `${targetYear}-${targetMonthStr}-${targetDayStr}`;
      // Só usa ordenacaoIso diretamente se estiver dentro da janela solicitada (dtInicio..dtFim);
      // caso contrário, preserva o item no mês alvo retornado pela Superlógica para evitar ocultação indevida.
      const reqStartIso =
        options.dtInicio && /^\d{4}-\d{2}-\d{2}$/.test(options.dtInicio.trim())
          ? options.dtInicio.trim()
          : '';
      const reqEndIso =
        options.dtFim && /^\d{4}-\d{2}-\d{2}$/.test(options.dtFim.trim())
          ? options.dtFim.trim()
          : '';
      const ordenacaoInRequestedRange =
        Boolean(ordenacaoIso) &&
        (!reqStartIso || ordenacaoIso >= reqStartIso) &&
        (!reqEndIso || ordenacaoIso <= reqEndIso);
      const dataVencimentoSugerida = ordenacaoInRequestedRange ? ordenacaoIso : defaultCalculatedDate;

      // Valor (prioriza vl_total e despesa_parcela oficiais da Superlógica antes de fallbacks)
      const firstRecParcela = Array.isArray(raw.despesa_parcela) ? raw.despesa_parcela[0] : undefined;
      let valorNum = parseFloat(
        String(
          raw.vl_total ??
          raw.VL_TOTAL ??
          firstRecParcela?.vl_valor_pdes ??
          firstRecParcela?.VL_VALOR_PDES ??
          firstRecParcela?.vl_valorbruto_pdes ??
          raw.vl_documento_des ??
          raw.VL_DOCUMENTO_DES ??
          raw.VL_VALOR_DES ??
          raw.vl_valor_des ??
          raw.VL_VALOR_DREC ??
          raw.vl_valor_drec ??
          raw.VL_VALOR_PDES ??
          raw.vl_valor_pdes ??
          raw.VL_TOTAL_DES ??
          raw.vl_total_des ??
          raw.VL_ULTIMOVALOR_DES ??
          raw.vl_ultimovalor_des ??
          raw.VL_VALORULTIMO_DES ??
          raw.vl_valorultimo_des ??
          raw.VL_PRECO_DES ??
          raw.vl_preco_des ??
          raw.VL_VALOR_CON ??
          raw.vl_valor_con ??
          raw.VL_VALOR ??
          raw.vl_valor ??
          raw.valor ??
          raw.VALOR ??
          raw.preco ??
          raw.total ??
          0
        ).replace(',', '.')
      ) || 0;

      // Se o endpoint retornou valor zerado (comum em contratos de valor variável ou sem parcela recente),
      // busca o último valor real pago no histórico do sistema (despesas do condomínio)
      if (valorNum <= 0 && pastDespesas && pastDespesas.length > 0) {
        const normFornecedor = fornecedor.toLowerCase().trim();
        const pastMatch = pastDespesas.find((d) => {
          if (String(d.idCondominio) !== idCond) return false;
          const f = (d.fornecedor || '').toLowerCase().trim();
          return f && (f === normFornecedor || f.includes(normFornecedor) || normFornecedor.includes(f));
        });
        if (pastMatch && pastMatch.valor > 0) {
          valorNum = pastMatch.valor;
        }
      }

      // Forma de pagamento
      const formaPag = String(
        raw.ID_FORMA_PAG ??
        raw.id_forma_pag ??
        raw.ID_FORMAPAGAMENTO_FPG ??
        raw.id_formapagamento_fpg ??
        raw.id_forma ??
        '0'
      );

      // Tipo de Documento
      const ultimoTipoDocumento = resolveTipoDocumentoId(
        raw.ID_TIPO_DOC ??
          raw.id_tipo_doc ??
          raw.ID_TIPODOCUMENTO_DOC ??
          raw.id_tipodocumento_doc ??
          firstRecParcela?.id_tipo_doc ??
          firstRecParcela?.ID_TIPO_DOC ??
          raw.ST_TIPO_DOC ??
          raw.st_tipo_doc ??
          raw.ST_DESCRICAO_DOC ??
          raw.st_descricao_doc
      );

      // Conta Bancária
      const contaBancaria = String(
        raw.ST_CONTABANCARIA_CB ??
        raw.st_contabancaria_cb ??
        raw.ST_NOME_CB ??
        raw.st_nome_cb ??
        raw.ST_DESCRICAO_CB ??
        raw.st_descricao_cb ??
        raw.ST_BANCO_CB ??
        raw.st_banco_cb ??
        'Conta Principal'
      );

      // Consumo
      const consumoMatricula =
        pickNonEmptyStr(
          raw.ST_CONSUMOMATRICULA_DES,
          raw.st_consumomatricula_des,
          raw.ST_MATRICULA_DES,
          raw.st_matricula_des
        ) || undefined;
      const totalConsumo = formatConsumoNumber(raw.NM_CONSUMOTOTAL_DES ?? raw.nm_consumototal_des ?? raw.VL_TOTALCONSUMO_DES ?? raw.vl_totalconsumo_des ?? raw.VL_CONSUMO_DES ?? raw.vl_consumo_des);
      const diasConsumo = cleanStr(raw.NM_CONSUMODIAS_DES ?? raw.nm_consumodias_des ?? raw.NU_DIASCONSUMO_DES ?? raw.nu_diasconsumo_des);
      const codigoInstalacao = cleanStr(raw.ST_CONSUMOCODIGOINSTALACAO_DES ?? raw.st_consumocodigoinstalacao_des ?? raw.ST_CODIGOINSTALACAO_DES ?? raw.st_codigoinstalacao_des);
      const hasOtherRecConsumo = !!(consumoMatricula || totalConsumo || diasConsumo || codigoInstalacao);
      const unidadeConsumo = normalizeUnidadeConsumo(
        raw.FL_CONSUMOUNIDADE_DES ?? raw.fl_consumounidade_des ?? raw.ST_UNIDADECONSUMO_DES ?? raw.st_unidadeconsumo_des ?? raw.ST_UNIDADE_DES ?? raw.st_unidade_des,
        hasOtherRecConsumo
      );

      // Identificação estável e livre de colisões:
      // 1) Nunca descarta contratos distintos retornados na MESMA página (ex.: 2 contas da CAESB no mesmo dia).
      // 2) Deduplica apenas duplicatas reais repetidas entre páginas diferentes na paginação.
      // 3) Nunca usa índice de array (idx) como chave primária, evitando colisão na baixa local quando um item é lançado e os demais mudam de posição.
      const baseExplicitId = explicitRecId || explicitDespId || explicitParcId || explicitGenericId;
      const contentSignature = [
        idCond,
        normText(fornecedor),
        String(diaVencimento),
        tipoRecorrencia,
        contaContabil || '',
        normText(consumoMatricula || ''),
        normText(codigoInstalacao || ''),
        normText(complemento || ''),
        valorNum.toFixed(2),
      ].join('|');

      const crossPageKey = baseExplicitId
        ? `${idCond}:::id:${baseExplicitId}:::parc:${explicitParcId || ''}:::${contentSignature}`
        : `${idCond}:::fp:${contentSignature}`;
      const firstPageSeen = seenCrossPageSignatures.get(crossPageKey);
      if (firstPageSeen !== undefined && firstPageSeen !== page) {
        return;
      }
      if (firstPageSeen === undefined) {
        seenCrossPageSignatures.set(crossPageKey, page);
      }

      let resolvedItemId = baseExplicitId || `fp_${contentSignature}`;
      if (usedItemIds.has(resolvedItemId)) {
        const extraDiscriminator = pickNonEmptyStr(
          explicitParcId && explicitParcId !== resolvedItemId ? explicitParcId : '',
          consumoMatricula,
          codigoInstalacao,
          normText(complemento).slice(0, 24),
          valorNum > 0 ? valorNum.toFixed(2) : ''
        );
        if (extraDiscriminator && !usedItemIds.has(`${resolvedItemId}__${extraDiscriminator}`)) {
          resolvedItemId = `${resolvedItemId}__${extraDiscriminator}`;
        } else {
          let dupSeq = 2;
          while (usedItemIds.has(`${resolvedItemId}__${dupSeq}`)) {
            dupSeq += 1;
          }
          resolvedItemId = `${resolvedItemId}__${dupSeq}`;
        }
      }
      usedItemIds.add(resolvedItemId);

      parsedList.push({
        id: resolvedItemId,
        idCondominio: idCond,
        condominioNome: condNome,
        fornecedor,
        idContato: rawIdContato,
        cpfCnpjFornecedor: rawCpfCnpj,
        contaContabil,
        descricaoConta,
        complemento,
        tipoRecorrencia,
        diaVencimentoPrevisto: diaVencimento,
        dataVencimentoSugerida,
        competenciaMesAno: `${targetYear}-${targetMonthStr}`,
        ultimoValor: valorNum,
        ultimoVencimento: dataVencimentoSugerida,
        ultimaFormaPagamento: formaPag,
        ultimaContaBancaria: contaBancaria,
        ultimoTipoDocumento,
        consumoMatricula,
        unidadeConsumo,
        totalConsumo,
        diasConsumo,
        codigoInstalacao,
        status: 'nao_lancada',
        ultimaDespesaRaw: raw,
      });
    });

    // Ordenar estritamente por data de vencimento crescente (dia previsto)
    parsedList.sort((a, b) => a.diaVencimentoPrevisto - b.diaVencimentoPrevisto);

    return {
      items: parsedList,
      total: parsedList.length,
    };
  } catch (err: any) {
    console.error('[Superlógica Despesas Recorrentes] Erro ao buscar da API oficial:', err);
    return {
      items: [],
      total: 0,
      error: err.message || 'Falha ao buscar despesas recorrentes da API oficial.',
    };
  }
}

/**
 * Atualiza o tipo de recorrência de uma despesa na API da Superlógica (ou contrato recorrente)
 * Tipo: 'recorrente_fixa' (1), 'recorrente_variavel' (2), 'sindico' (3), 'extraordinaria' (0), 'avulsa' (-1)
 */
export async function updateDespesaRecorrenciaTipo(
  accessToken: string,
  params: {
    idCondominio: string;
    idDespesaOuRecorrente: string;
    novoTipo: TipoRecorrencia;
    despesaRaw?: any;
    strictPreVerify?: boolean;
    expectedFornecedor?: string;
  }
): Promise<{ success: boolean; blocked?: boolean; error?: string }> {
  const flRec = mapTipoRecorrenciaToFlRec(params.novoTipo, undefined, true);
  const rawObj = (params.despesaRaw || {}) as Record<string, any>;
  const cleanCondo = String(params.idCondominio || '').trim();

  if (!isPositiveNumericId(cleanCondo)) {
    return {
      success: false,
      blocked: true,
      error: `Disparo bloqueado por segurança: ID de condomínio inválido ("${cleanCondo || 'vazio'}").`,
    };
  }

  const rawDespIdCandidate = String(
    rawObj.id_despesa_des ??
    rawObj.ID_DESPESA_DES ??
    rawObj.idDespesa ??
    params.idDespesaOuRecorrente ??
    ''
  ).replace(/^[pd]_/, '').split('_')[0].trim();

  const rawParcIdCandidate = String(
    rawObj.id_parcela_pdes ??
    rawObj.ID_PARCELA_PDES ??
    rawObj.idParcela ??
    ''
  ).replace(/^[pd]_/, '').split('_')[0].trim();

  if (!isPositiveNumericId(rawDespIdCandidate)) {
    return {
      success: false,
      blocked: true,
      error: 'Disparo bloqueado por segurança: ID numérico da despesa (ID_DESPESA_DES) não encontrado.',
    };
  }

  // 1. Caminho oficial e direto: endpoints dedicados de recorrência (despesas/postrecorrente -> despesas/putrecorrente)
  // com pré-verificação e confirmação real pós-atualização via fetchDespesaDetalhe
  const directRes = await applyDespesaRecorrenciaOnApi(
    accessToken,
    cleanCondo,
    rawDespIdCandidate,
    flRec,
    isPositiveNumericId(rawParcIdCandidate) ? rawParcIdCandidate : undefined,
    {
      strictPreVerify: params.strictPreVerify,
      expectedFornecedor: params.expectedFornecedor,
    }
  );

  if (directRes.applied) {
    clearSuperlogicaCache();
    return { success: true };
  }

  // Se foi bloqueado pela camada de segurança (divergência de condomínio, ID ou fornecedor), nunca tenta fallback
  if (directRes.blocked) {
    return {
      success: false,
      blocked: true,
      error: directRes.error || 'Alteração bloqueada pela pré-verificação de segurança.',
    };
  }

  // 2. Fallback seguro: recarregar a despesa completa, revalidar condomínio + ID + fornecedor e executar updateDespesa
  try {
    const detRes = await fetchDespesaDetalhe(accessToken, cleanCondo, rawDespIdCandidate);
    if (detRes.despesa) {
      const det = detRes.despesa;
      const rawCondo = det.raw?.id_condominio_cond ?? det.raw?.ID_CONDOMINIO_COND ?? det.idCondominio;
      if (String(rawCondo || '').trim() !== cleanCondo) {
        return {
          success: false,
          blocked: true,
          error: `Divergência de condomínio detectada no fallback (#${String(rawCondo)} vs #${cleanCondo}). Alteração bloqueada.`,
        };
      }
      if (params.strictPreVerify && params.expectedFornecedor && !suppliersMatchStrictly(params.expectedFornecedor, det.fornecedor)) {
        return {
          success: false,
          blocked: true,
          error: `Fornecedor divergente detectado no fallback ("${det.fornecedor}"). Alteração bloqueada.`,
        };
      }

      const updRes = await updateDespesa(
        accessToken,
        {
          ...det,
          idCondominio: cleanCondo,
          recorrente: params.novoTipo,
          flRecorrente: flRec,
        },
        { syncRecorrencia: true }
      );
      if (updRes.success) {
        clearSuperlogicaCache();
        return { success: true };
      }
      return {
        success: false,
        error: updRes.error || directRes.error || 'A Superlógica rejeitou a alteração de recorrência.',
      };
    }
  } catch (err: any) {
    console.warn('[updateDespesaRecorrenciaTipo] Erro no fallback updateDespesa:', err);
  }

  return {
    success: false,
    error: directRes.error || 'Não foi possível confirmar a alteração de recorrência na Superlógica.',
  };
}

export interface FetchRecorrenciasControleOptions {
  year: number;
  month: number; // 0-indexed (0 = Jan, 11 = Dez)
  condominios: CondominioItem[];
  targetCondominioId?: string;
  onProgress?: (processed: number, total: number, currentCondominioNome: string) => void;
}

/**
 * Consulta consolidada para o módulo "Controle de Recorrências":
 * - Combina projeções de despesas recorrentes (mês selecionado M, M+1 e M+2) com despesas
 *   já lançadas na janela [M-1 .. M+1] marcadas como Fixa (1) ou Variável (2).
 * - Agrupa por contrato recorrente (Condomínio + Fornecedor + Categoria) mantendo TODOS os
 *   IDs de despesas ativos (`linkedDespesas`) que mantêm a recorrência viva na Superlógica.
 * - Exclui estritamente o tipo Síndico (3), Avulsa (-1), Extraordinária (0) e registros EBAC.
 * - Valida estritamente idCondominio > 0 e idDespesa > 0 para blindar disparos.
 */
export async function fetchRecorrenciasParaControle(
  accessToken: string,
  options: FetchRecorrenciasControleOptions
): Promise<{
  items: RecorrenciaControleItem[];
  error?: string;
}> {
  const { year, month, condominios, targetCondominioId, onProgress } = options;

  const buildMonthBounds = (baseYear: number, baseMonth: number, deltaMonths: number) => {
    const d = new Date(baseYear, baseMonth + deltaMonths, 1);
    const y = d.getFullYear();
    const mNum = d.getMonth() + 1;
    const mm = String(mNum).padStart(2, '0');
    const lastDay = new Date(y, mNum, 0).getDate();
    return {
      dtInicio: `${y}-${mm}-01`,
      dtFim: `${y}-${mm}-${String(lastDay).padStart(2, '0')}`,
      ym: `${y}-${mm}`,
    };
  };

  const mPrev = buildMonthBounds(year, month, -1);
  const mCurr = buildMonthBounds(year, month, 0);
  const mNext1 = buildMonthBounds(year, month, 1);
  const mNext2 = buildMonthBounds(year, month, 2);

  const validCondos = (condominios || []).filter((c) => isPositiveNumericId(c.id));
  let targetList: CondominioItem[] = validCondos;

  if (targetCondominioId && isPositiveNumericId(targetCondominioId)) {
    const found = validCondos.find((c) => String(c.id).trim() === String(targetCondominioId).trim());
    targetList = found ? [found] : [{ id: String(targetCondominioId).trim(), nome: `Condomínio #${targetCondominioId}` }];
  }

  if (targetList.length === 0) {
    return { items: [] };
  }

  const isEbacEntry = (txt?: any) => {
    if (!txt) return false;
    return normalizeSearchText(String(txt)).includes('ebac');
  };

  const buildFornecedorKey = (fornecedor: string, cpfCnpj?: string) => {
    const cleanDoc = String(cpfCnpj || '').replace(/\D/g, '');
    const cleanName = normalizeSearchText(fornecedor || 'Fornecedor').replace(/\s+/g, ' ').trim();
    if (cleanDoc.length === 11 || cleanDoc.length === 14) {
      return `${cleanName}::${cleanDoc}`;
    }
    return cleanName || 'fornecedor';
  };

  const buildContaKey = (contaContabil?: string, descricaoConta?: string) => {
    const c = String(contaContabil || '').trim();
    if (c && isValidAnalyticalAccountCode(c)) return c;
    return normalizeSearchText(descricaoConta || '').replace(/\s+/g, ' ').trim();
  };

  const fetchSingleCondominio = async (cond: CondominioItem): Promise<RecorrenciaControleItem[]> => {
    const condoId = String(cond.id).trim();
    const condoNome = cond.nome || `Condomínio #${condoId}`;

    // Consulta em paralelo:
    // 1. Despesas lançadas na janela [M-1 .. M+1] (captura tanto mês anterior que pode ressuscitar quanto mês seguinte já lançado)
    // 2. Projeções oficiais de recorrentes não lançadas para M, M+1 e M+2 (revela exatamente quais IDs mantêm a recorrência nos meses seguintes)
    const [launchedRes, recCurrRes, recNext1Res, recNext2Res] = await Promise.all([
      fetchDespesas(accessToken, condoId, {
        comStatus: 'todas',
        dtInicio: mPrev.dtInicio,
        dtFim: mNext1.dtFim,
        filtrarpor: 'vencimento',
        forceRefresh: true,
      }).catch(() => ({ despesas: [] as DespesaItem[] })),
      fetchDespesasRecorrentesNaoLancadas(accessToken, {
        idCondominio: condoId,
        dtInicio: mCurr.dtInicio,
        dtFim: mCurr.dtFim,
        condominiosList: [cond],
      }).catch(() => ({ items: [] as DespesaRecorrentePendente[], total: 0 })),
      fetchDespesasRecorrentesNaoLancadas(accessToken, {
        idCondominio: condoId,
        dtInicio: mNext1.dtInicio,
        dtFim: mNext1.dtFim,
        condominiosList: [cond],
      }).catch(() => ({ items: [] as DespesaRecorrentePendente[], total: 0 })),
      fetchDespesasRecorrentesNaoLancadas(accessToken, {
        idCondominio: condoId,
        dtInicio: mNext2.dtInicio,
        dtFim: mNext2.dtFim,
        condominiosList: [cond],
      }).catch(() => ({ items: [] as DespesaRecorrentePendente[], total: 0 })),
    ]);

    // Índice auxiliar por idDespesa vindo das despesas lançadas (para enriquecer conta/vencimento/complemento)
    const launchedMetaByDespId = new Map<string, DespesaItem>();
    for (const d of launchedRes.despesas || []) {
      const raw = (d.raw || {}) as Record<string, any>;
      const despId = String(raw.id_despesa_des ?? raw.ID_DESPESA_DES ?? d.idDespesa ?? '')
        .replace(/^[pd]_/, '')
        .split('_')[0]
        .trim();
      if (isPositiveNumericId(despId) && !launchedMetaByDespId.has(despId)) {
        launchedMetaByDespId.set(despId, d);
      }
    }

    // Agrupa todos os gatilhos recorrentes ativos por contrato: (Condomínio + Fornecedor + Categoria)
    interface ContractAccumulator {
      uid: string;
      idCondominio: string;
      condominioNome: string;
      fornecedor: string;
      fornecedorKey: string;
      cpfCnpj?: string;
      contaContabil: string;
      descricaoConta: string;
      complemento: string;
      diaVencimento: number;
      hasPendingInSelectedMonth: boolean;
      hasLaunchedInSelectedMonth: boolean;
      linkedByDespId: Map<string, RecorrenciaLinkedDespesa>;
      fallbackUnmutable?: {
        tipoRecorrencia: RecorrenciaControleTipo;
        valor: number;
        raw?: Record<string, any>;
      };
    }

    const contractsMap = new Map<string, ContractAccumulator>();

    const upsertContract = (params: {
      fornecedor: string;
      cpfCnpj?: string;
      contaContabil: string;
      descricaoConta: string;
      complemento: string;
      diaVencimento: number;
      idDespesa: string;
      idParcela?: string;
      vencimento?: string;
      tipoRecorrencia: RecorrenciaControleTipo;
      valor: number;
      origem: 'pendente' | 'lancada' | 'projecao_futura';
      inSelectedMonthPending?: boolean;
      inSelectedMonthLaunched?: boolean;
      raw?: Record<string, any>;
    }) => {
      const fKey = buildFornecedorKey(params.fornecedor, params.cpfCnpj);
      const cKey = buildContaKey(params.contaContabil, params.descricaoConta);
      const contractKey = `${condoId}:::${fKey}:::${cKey}`;

      let acc = contractsMap.get(contractKey);
      if (!acc) {
        acc = {
          uid: contractKey,
          idCondominio: condoId,
          condominioNome: condoNome,
          fornecedor: params.fornecedor,
          fornecedorKey: fKey,
          cpfCnpj: params.cpfCnpj,
          contaContabil: params.contaContabil,
          descricaoConta: params.descricaoConta,
          complemento: params.complemento,
          diaVencimento: params.diaVencimento || 10,
          hasPendingInSelectedMonth: false,
          hasLaunchedInSelectedMonth: false,
          linkedByDespId: new Map(),
        };
        contractsMap.set(contractKey, acc);
      }

      if (!acc.cpfCnpj && params.cpfCnpj) acc.cpfCnpj = params.cpfCnpj;
      if (!acc.contaContabil && params.contaContabil) acc.contaContabil = params.contaContabil;
      if (!acc.descricaoConta && params.descricaoConta) acc.descricaoConta = params.descricaoConta;
      if (!acc.complemento && params.complemento) acc.complemento = params.complemento;
      if (params.inSelectedMonthPending) acc.hasPendingInSelectedMonth = true;
      if (params.inSelectedMonthLaunched) acc.hasLaunchedInSelectedMonth = true;

      if (isPositiveNumericId(params.idDespesa)) {
        const existing = acc.linkedByDespId.get(params.idDespesa);
        if (!existing) {
          acc.linkedByDespId.set(params.idDespesa, {
            idDespesa: params.idDespesa,
            idParcela: params.idParcela,
            vencimento: params.vencimento,
            tipoRecorrencia: params.tipoRecorrencia,
            valor: params.valor,
            origem: params.origem,
            raw: params.raw,
          });
        } else {
          // Enriquece dados caso já exista sob outra origem
          if (!existing.vencimento && params.vencimento) existing.vencimento = params.vencimento;
          if (!existing.idParcela && params.idParcela) existing.idParcela = params.idParcela;
          if (existing.valor <= 0 && params.valor > 0) existing.valor = params.valor;
          if (params.origem === 'lancada') existing.origem = 'lancada';
        }
      } else if (!acc.fallbackUnmutable) {
        acc.fallbackUnmutable = {
          tipoRecorrencia: params.tipoRecorrencia,
          valor: params.valor,
          raw: params.raw,
        };
      }
    };

    // 1. Processa despesas lançadas na janela [M-1 .. M+1] com fl_recorrente_des = 1 ou 2
    for (const desp of launchedRes.despesas || []) {
      const flRecStr = String(
        desp.raw?.fl_recorrente_des ??
        desp.raw?.FL_RECORRENTE_DES ??
        desp.flRecorrente ??
        ''
      ).trim();

      let tipoRec: RecorrenciaControleTipo | null = null;
      if (flRecStr === '1' || desp.recorrente === 'recorrente_fixa') {
        tipoRec = 'recorrente_fixa';
      } else if (flRecStr === '2' || desp.recorrente === 'recorrente_variavel') {
        tipoRec = 'recorrente_variavel';
      }
      if (!tipoRec) continue;

      if (isEbacEntry(desp.fornecedor) || isEbacEntry(desp.complemento)) continue;

      const raw = (desp.raw || {}) as Record<string, any>;
      const rawCondo = raw.id_condominio_cond ?? raw.ID_CONDOMINIO_COND ?? desp.idCondominio;
      if (rawCondo !== undefined && rawCondo !== null && String(rawCondo).trim() !== '' && String(rawCondo).trim() !== condoId) {
        continue;
      }

      const explicitDespId = String(
        raw.id_despesa_des ?? raw.ID_DESPESA_DES ?? desp.idDespesa ?? ''
      ).replace(/^[pd]_/, '').split('_')[0].trim();
      const explicitParcId = String(
        raw.id_parcela_pdes ?? raw.ID_PARCELA_PDES ?? desp.idParcela ?? ''
      ).replace(/^[pd]_/, '').split('_')[0].trim();

      let diaVenc = 10;
      if (desp.vencimento && /^\d{4}-\d{2}-\d{2}/.test(desp.vencimento)) {
        const d = parseInt(desp.vencimento.slice(8, 10), 10);
        if (!isNaN(d) && d >= 1 && d <= 31) diaVenc = d;
      }

      const inSelectedMonth = Boolean(desp.vencimento && desp.vencimento.startsWith(mCurr.ym));

      upsertContract({
        fornecedor: (desp.fornecedor || 'Fornecedor').trim(),
        cpfCnpj: desp.cpfCnpjFornecedor,
        contaContabil: desp.contaContabil || '',
        descricaoConta: desp.descricaoConta || desp.contaContabil || '',
        complemento: desp.complemento || '',
        diaVencimento: diaVenc,
        idDespesa: isPositiveNumericId(explicitDespId) ? explicitDespId : '',
        idParcela: isPositiveNumericId(explicitParcId) ? explicitParcId : undefined,
        vencimento: desp.vencimento || desp.dataDespesa,
        tipoRecorrencia: tipoRec,
        valor: Number(desp.valor || 0),
        origem: 'lancada',
        inSelectedMonthLaunched: inSelectedMonth,
        raw,
      });
    }

    // 2. Processa projeções oficiais de recorrentes (M, M+1, M+2)
    const processPendingBatch = (
      list: DespesaRecorrentePendente[],
      origem: 'pendente' | 'projecao_futura',
      isSelectedMonth: boolean
    ) => {
      for (const item of list || []) {
        if (item.tipoRecorrencia !== 'recorrente_fixa' && item.tipoRecorrencia !== 'recorrente_variavel') {
          continue;
        }

        const raw = (item.ultimaDespesaRaw || {}) as Record<string, any>;
        const rawCondo = raw.id_condominio_cond ?? raw.ID_CONDOMINIO_COND ?? raw.id_cond ?? raw.ID_COND;
        if (rawCondo !== undefined && rawCondo !== null && String(rawCondo).trim() !== '' && String(rawCondo).trim() !== condoId) {
          continue;
        }

        const explicitDespId = String(raw.id_despesa_des ?? raw.ID_DESPESA_DES ?? '')
          .replace(/^[pd]_/, '')
          .split('_')[0]
          .trim();
        const explicitParcId = String(raw.id_parcela_pdes ?? raw.ID_PARCELA_PDES ?? '')
          .replace(/^[pd]_/, '')
          .split('_')[0]
          .trim();

        const matchedLaunched = isPositiveNumericId(explicitDespId)
          ? launchedMetaByDespId.get(explicitDespId)
          : undefined;

        const contaContabil = item.contaContabil || matchedLaunched?.contaContabil || '';
        const descricaoConta =
          item.descricaoConta || matchedLaunched?.descricaoConta || contaContabil || '';
        const complemento = item.complemento || matchedLaunched?.complemento || '';
        const rawDateIso =
          matchedLaunched?.vencimento ||
          normalizeSuperlogicaDateToIso(
            raw.dt_vencimento_des ?? raw.DT_VENCIMENTO_DES ?? raw.dt_despesa_des ?? raw.DT_DESPESA_DES
          ) ||
          item.dataVencimentoSugerida;

        upsertContract({
          fornecedor: (item.fornecedor || matchedLaunched?.fornecedor || 'Fornecedor').trim(),
          cpfCnpj: item.cpfCnpjFornecedor || matchedLaunched?.cpfCnpjFornecedor,
          contaContabil,
          descricaoConta,
          complemento,
          diaVencimento: item.diaVencimentoPrevisto || 10,
          idDespesa: isPositiveNumericId(explicitDespId) ? explicitDespId : '',
          idParcela: isPositiveNumericId(explicitParcId) ? explicitParcId : matchedLaunched?.idParcela,
          vencimento: rawDateIso,
          tipoRecorrencia: item.tipoRecorrencia as RecorrenciaControleTipo,
          valor: Number(item.ultimoValor || matchedLaunched?.valor || 0),
          origem,
          inSelectedMonthPending: isSelectedMonth,
          raw,
        });
      }
    };

    processPendingBatch(recCurrRes.items || [], 'pendente', true);
    processPendingBatch(recNext1Res.items || [], 'projecao_futura', false);
    processPendingBatch(recNext2Res.items || [], 'projecao_futura', false);

    // Converte contratos acumulados em RecorrenciaControleItem
    const results: RecorrenciaControleItem[] = [];
    contractsMap.forEach((acc) => {
      const linkedList = Array.from(acc.linkedByDespId.values()).sort((a, b) => {
        const da = a.vencimento || '';
        const db = b.vencimento || '';
        if (db !== da) return db.localeCompare(da);
        return Number(b.idDespesa) - Number(a.idDespesa);
      });

      const primary = linkedList[0];
      const hasValidLinked = linkedList.length > 0 && isPositiveNumericId(acc.idCondominio);

      const tipoRec: RecorrenciaControleTipo =
        primary?.tipoRecorrencia || acc.fallbackUnmutable?.tipoRecorrencia || 'recorrente_fixa';
      const valor = primary?.valor ?? acc.fallbackUnmutable?.valor ?? 0;

      results.push({
        uid: acc.uid,
        idDespesa: primary?.idDespesa || '',
        idParcela: primary?.idParcela,
        idCondominio: acc.idCondominio,
        condominioNome: acc.condominioNome,
        fornecedor: acc.fornecedor,
        fornecedorKey: acc.fornecedorKey,
        cpfCnpj: acc.cpfCnpj,
        contaContabil: acc.contaContabil,
        descricaoConta: acc.descricaoConta || acc.contaContabil || '',
        complemento: acc.complemento,
        tipoRecorrencia: tipoRec,
        diaVencimento: acc.diaVencimento,
        valor,
        origemNoMes: acc.hasPendingInSelectedMonth ? 'pendente' : 'lancada',
        canMutate: hasValidLinked,
        blockedReason: hasValidLinked
          ? undefined
          : 'Sem ID numérico da despesa (ID_DESPESA_DES) na API. Alteração bloqueada por segurança.',
        linkedDespesas: linkedList,
        raw: primary?.raw || acc.fallbackUnmutable?.raw,
      });
    });

    return results;
  };

  try {
    const allItems: RecorrenciaControleItem[] = [];
    const batchSize = 4;
    let processed = 0;

    for (let i = 0; i < targetList.length; i += batchSize) {
      const chunk = targetList.slice(i, i + batchSize);
      const batchResults = await Promise.all(
        chunk.map(async (cond) => {
          const list = await fetchSingleCondominio(cond);
          processed += 1;
          onProgress?.(processed, targetList.length, cond.nome || `Condomínio #${cond.id}`);
          return list;
        })
      );
      batchResults.forEach((arr) => allItems.push(...arr));
    }

    allItems.sort((a, b) => {
      const fCmp = a.fornecedor.localeCompare(b.fornecedor, 'pt-BR', { sensitivity: 'base' });
      if (fCmp !== 0) return fCmp;
      const cCmp = a.condominioNome.localeCompare(b.condominioNome, 'pt-BR', { sensitivity: 'base' });
      if (cCmp !== 0) return cCmp;
      return a.diaVencimento - b.diaVencimento;
    });

    return { items: allItems };
  } catch (err: any) {
    return {
      items: [],
      error: err?.message || 'Falha ao consultar despesas recorrentes na Superlógica.',
    };
  }
}

/**
 * Executa alteração/remoção completa e cirúrgica de uma recorrência na Superlógica:
 * 1. Atualiza sequencialmente TODOS os IDs ativos vinculados ao contrato (ex.: mês anterior,
 *    mês atual e mês seguinte já lançado) com pré-verificação estrita (Condomínio + ID + Fornecedor).
 * 2. Quando a ação for remoção (`extraordinaria` / FL_RECORRENTE_DES = 0), reconsulta as projeções
 *    de despesas recorrentes não lançadas dos meses M, M+1 e M+2 daquele MESMO condomínio para
 *    detectar caso algum lançamento ainda mais antigo tenha assumido como gatilho e o remove também
 *    (com a mesma trava estrita de condomínio + ID + fornecedor + categoria), garantindo que o item
 *    desapareça de fato das "Despesas não lançadas" dos meses seguintes.
 */
export async function syncRecorrenciaCompletaNaSuperlogica(
  accessToken: string,
  params: {
    item: RecorrenciaControleItem;
    novoTipo: 'recorrente_fixa' | 'recorrente_variavel' | 'extraordinaria';
    referenceMonth: { year: number; month: number };
  }
): Promise<{
  success: boolean;
  blocked?: boolean;
  updatedIds: string[];
  error?: string;
}> {
  const { item, novoTipo, referenceMonth } = params;
  const condoId = String(item.idCondominio || '').trim();

  if (!isPositiveNumericId(condoId)) {
    return {
      success: false,
      blocked: true,
      updatedIds: [],
      error: `Disparo bloqueado por segurança: ID de condomínio inválido ("${condoId || 'vazio'}").`,
    };
  }

  const initialLinked = (item.linkedDespesas && item.linkedDespesas.length > 0
    ? item.linkedDespesas
    : item.idDespesa
      ? [
          {
            idDespesa: item.idDespesa,
            idParcela: item.idParcela,
            tipoRecorrencia: item.tipoRecorrencia,
            valor: item.valor,
            origem: item.origemNoMes,
            raw: item.raw,
          },
        ]
      : []
  ).filter((d) => isPositiveNumericId(d.idDespesa));

  if (initialLinked.length === 0) {
    return {
      success: false,
      blocked: true,
      updatedIds: [],
      error: item.blockedReason || 'Nenhum ID numérico de despesa válido encontrado para este item.',
    };
  }

  const processedIds = new Set<string>();
  const updatedIds: string[] = [];
  let blockedError: string | undefined;
  let apiError: string | undefined;

  // Passo 1: Atualiza cada despesa vinculada listada no modal (1 por vez, com strictPreVerify)
  for (const linked of initialLinked) {
    if (processedIds.has(linked.idDespesa)) continue;
    processedIds.add(linked.idDespesa);

    const res = await updateDespesaRecorrenciaTipo(accessToken, {
      idCondominio: condoId,
      idDespesaOuRecorrente: linked.idDespesa,
      novoTipo,
      despesaRaw: linked.raw,
      strictPreVerify: true,
      expectedFornecedor: item.fornecedor,
    });

    if (res.success) {
      updatedIds.push(linked.idDespesa);
    } else if (res.blocked) {
      blockedError = blockedError || res.error;
    } else {
      apiError = apiError || res.error;
    }
  }

  // Se houve bloqueio de segurança ou nenhum sucesso na fase inicial, interrompe imediatamente
  if (updatedIds.length === 0) {
    return {
      success: false,
      blocked: Boolean(blockedError && !apiError),
      updatedIds: [],
      error: blockedError || apiError || 'Não foi possível confirmar a alteração na Superlógica.',
    };
  }

  // Passo 2 (somente ao remover recorrência = 0): verifica se algum lançamento histórico mais antigo
  // do MESMO condomínio + fornecedor + categoria assumiu o lugar na projeção de M, M+1 ou M+2
  if (novoTipo === 'extraordinaria' && !blockedError) {
    const buildBounds = (delta: number) => {
      const d = new Date(referenceMonth.year, referenceMonth.month + delta, 1);
      const y = d.getFullYear();
      const mNum = d.getMonth() + 1;
      const mm = String(mNum).padStart(2, '0');
      const lastDay = new Date(y, mNum, 0).getDate();
      return {
        dtInicio: `${y}-${mm}-01`,
        dtFim: `${y}-${mm}-${String(lastDay).padStart(2, '0')}`,
      };
    };

    const monthsToVerify = [buildBounds(0), buildBounds(1), buildBounds(2)];
    const targetConta = String(item.contaContabil || '').trim();
    const targetDescConta = normalizeSearchText(item.descricaoConta || '').trim();

    for (let pass = 0; pass < 3; pass++) {
      const resurfaced = new Map<string, { idDespesa: string; raw?: Record<string, any> }>();

      const projResults = await Promise.all(
        monthsToVerify.map((b) =>
          fetchDespesasRecorrentesNaoLancadas(accessToken, {
            idCondominio: condoId,
            dtInicio: b.dtInicio,
            dtFim: b.dtFim,
            condominiosList: [{ id: condoId, nome: item.condominioNome }],
          }).catch(() => ({ items: [] as DespesaRecorrentePendente[], total: 0 }))
        )
      );

      for (const proj of projResults) {
        for (const rec of proj.items || []) {
          if (rec.tipoRecorrencia !== 'recorrente_fixa' && rec.tipoRecorrencia !== 'recorrente_variavel') {
            continue;
          }
          const raw = (rec.ultimaDespesaRaw || {}) as Record<string, any>;
          const rawCondo = raw.id_condominio_cond ?? raw.ID_CONDOMINIO_COND ?? rec.idCondominio;
          if (String(rawCondo || '').trim() !== condoId) continue;

          if (!suppliersMatchStrictly(item.fornecedor, rec.fornecedor)) continue;

          // Se ambos têm categoria definida, exige correspondência da categoria para não tocar em outro contrato do mesmo fornecedor
          const recConta = String(rec.contaContabil || '').trim();
          const recDesc = normalizeSearchText(rec.descricaoConta || '').trim();
          if (targetConta && recConta && targetConta !== recConta) continue;
          if (!targetConta && targetDescConta && recDesc && targetDescConta !== recDesc) continue;

          const despId = String(raw.id_despesa_des ?? raw.ID_DESPESA_DES ?? '')
            .replace(/^[pd]_/, '')
            .split('_')[0]
            .trim();
          if (isPositiveNumericId(despId) && !processedIds.has(despId)) {
            resurfaced.set(despId, { idDespesa: despId, raw });
          }
        }
      }

      if (resurfaced.size === 0) {
        break;
      }

      let anyClearedInPass = false;
      for (const extra of resurfaced.values()) {
        processedIds.add(extra.idDespesa);
        const res = await updateDespesaRecorrenciaTipo(accessToken, {
          idCondominio: condoId,
          idDespesaOuRecorrente: extra.idDespesa,
          novoTipo: 'extraordinaria',
          despesaRaw: extra.raw,
          strictPreVerify: true,
          expectedFornecedor: item.fornecedor,
        });
        if (res.success) {
          updatedIds.push(extra.idDespesa);
          anyClearedInPass = true;
        }
      }

      if (!anyClearedInPass) {
        break;
      }
    }
  }

  return {
    success: updatedIds.length > 0 && !apiError && !blockedError,
    blocked: Boolean(blockedError),
    updatedIds,
    error: blockedError || apiError,
  };
}

// ============================================================================
// RELATÓRIO 004B: COMPOSIÇÃO DAS COBRANÇAS POR LIQUIDAÇÃO (FUNDO DE RESERVA / EXTRAORDINÁRIO)
// ============================================================================

export interface FetchRelatorio004BOptions {
  mesAno: string; // Ex: "2026-10" ou "2026-09" (YYYY-MM)
  grupoSaldo: GrupoSaldoRelatorio; // 'fundo_reserva' | 'extraordinario'
  condominiosList: CondominioItem[];
  onProgress?: (processed: number, total: number, currentCondominioNome: string) => void;
  onDebugSample?: (sample: { endpoint: string; status: number; raw: any; foundValue: number }) => void;
}

/**
 * Busca a arrecadação total por condomínio no mês selecionado
 * correspondente ao Relatório 004B (Composição das cobranças por liquidação)
 * para Fundo de Reserva ou Extraordinário.
 */
export async function fetchRelatorio004BArrecadacao(
  accessToken: string,
  options: FetchRelatorio004BOptions
): Promise<{
  items: RelatorioFundoReservaItem[];
  totalGeral: number;
  totalCondominios: number;
  debugLogs?: any[];
  error?: string;
}> {
  const { mesAno, grupoSaldo, condominiosList, onProgress, onDebugSample } = options;
  const baseUrl = getEdgeFunctionUrl();

  // Determinar início e fim do mês
  const [anoStr, mesStr] = mesAno.split('-');
  const ano = parseInt(anoStr, 10) || new Date().getFullYear();
  const mes = parseInt(mesStr, 10) || new Date().getMonth() + 1;
  const targetMesAnoFormatted = `${String(mes).padStart(2, '0')}/${ano}`;
  const dtInicioIso = `${ano}-${String(mes).padStart(2, '0')}-01`;
  const ultimoDia = new Date(ano, mes, 0).getDate();
  const dtFimIso = `${ano}-${String(mes).padStart(2, '0')}-${String(ultimoDia).padStart(2, '0')}`;

  const dtInicioBr = `01/${String(mes).padStart(2, '0')}/${ano}`;
  const dtFimBr = `${String(ultimoDia).padStart(2, '0')}/${String(mes).padStart(2, '0')}/${ano}`;

  // Formato MM/DD/AAAA (formato padrão Superlógica conforme Documentação Oficial)
  const dtInicioUs = `${String(mes).padStart(2, '0')}/01/${ano}`;
  const dtFimUs = `${String(mes).padStart(2, '0')}/${String(ultimoDia).padStart(2, '0')}/${ano}`;

  const grupoSaldoNome = grupoSaldo === 'fundo_reserva' ? 'Fundo de Reserva' : 'Extraordinário';

  const isMatchingGrupoSaldo = (txt: any): boolean => {
    if (!txt) return false;
    const s = String(txt)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();
    if (!s) return false;

    if (grupoSaldo === 'fundo_reserva') {
      return (
        s.includes('fundo de reserva') ||
        s.includes('f. reserva') ||
        s.includes('f.reserva') ||
        s.includes('fundo reserva') ||
        s.includes('taxa de reserva') ||
        s.includes('fundo_reserva') ||
        s.includes('f. de reserva') ||
        s.includes('fdr') ||
        s.includes('reserva')
      );
    } else {
      return (
        s.includes('extraordinari') ||
        s.includes('fundo de obra') ||
        s.includes('fundo obras') ||
        s.includes('f.obra') ||
        s.includes('f. obras') ||
        s.includes('chamada de capital') ||
        s.includes('taxa extra') ||
        s.includes('cota extra') ||
        s.includes('rateio extra') ||
        s.includes('fundo de melhoria')
      );
    }
  };

  const parseNumberVal = (v: any): number => {
    if (v === null || v === undefined || v === '') return 0;
    if (typeof v === 'number') return isNaN(v) ? 0 : Math.abs(v);
    const str = String(v).trim().replace('R$', '').trim();
    if (!str) return 0;
    let cleaned = str.replace(/\s+/g, '');
    if (cleaned.includes(',') && cleaned.includes('.')) {
      if (cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')) {
        cleaned = cleaned.replace(/\./g, '').replace(',', '.');
      } else {
        cleaned = cleaned.replace(/,/g, '');
      }
    } else if (cleaned.includes(',')) {
      cleaned = cleaned.replace(',', '.');
    }
    const num = parseFloat(cleaned);
    return isNaN(num) ? 0 : Math.abs(num);
  };

  // Função para verificar se uma data pertence ao mês/ano selecionado
  const isDateInTargetMonth = (dateStr: any): boolean => {
    if (!dateStr || typeof dateStr !== 'string') return false;
    const s = dateStr.trim();
    if (!s) return false;

    if (/^\d{4}-\d{2}/.test(s)) {
      const [y, m] = s.split('-');
      return parseInt(y, 10) === ano && parseInt(m, 10) === mes;
    }

    const datePart = s.split(' ')[0] || s;
    const parts = datePart.split('/');
    if (parts.length === 3) {
      const p0 = parseInt(parts[0], 10);
      const p1 = parseInt(parts[1], 10);
      const p2 = parseInt(parts[2], 10);

      if (p2 === ano) {
        if (p0 === mes || p1 === mes) return true;
      }
    } else if (parts.length === 2) {
      const p0 = parseInt(parts[0], 10);
      const p1 = parseInt(parts[1], 10);
      if (p1 === ano && p0 === mes) return true;
    }
    return false;
  };

  const parseReportResponseData = (data: any): { sum: number; details: any[]; format: string } => {
    let sum = 0;
    const details: any[] = [];
    if (!data) return { sum: 0, details, format: 'vazio' };

    // Caso 1: Tabela estruturada da Superlógica com colunas e linhas
    if (data && typeof data === 'object' && Array.isArray(data.colunas)) {
      const colunas: string[] = data.colunas.map((c: any) =>
        typeof c === 'string' ? c : c?.nome || c?.label || c?.title || c?.descricao || String(c || '')
      );

      const matchingColIndices: number[] = [];
      colunas.forEach((colName, idx) => {
        if (isMatchingGrupoSaldo(colName)) {
          matchingColIndices.push(idx);
        }
      });

      const unidadeIdx = colunas.findIndex((c) => /unidade|bloco|apto|imovel/i.test(c));
      const docIdx = colunas.findIndex((c) => /documento|numero|num|recb|id/i.test(c));
      const dataIdx = colunas.findIndex((c) => /liquidac|receb|pagto|data|venc/i.test(c));

      // Verificar totais
      if (data.totais) {
        if (Array.isArray(data.totais)) {
          for (const totalRow of data.totais) {
            if (Array.isArray(totalRow)) {
              for (const colIdx of matchingColIndices) {
                const val = parseNumberVal(totalRow[colIdx]);
                if (val > 0) sum += val;
              }
            } else if (totalRow && typeof totalRow === 'object') {
              for (const [k, v] of Object.entries(totalRow)) {
                if (isMatchingGrupoSaldo(k) || isMatchingGrupoSaldo((v as any)?.descricao)) {
                  const val = parseNumberVal(typeof v === 'object' ? (v as any)?.valor ?? (v as any)?.total : v);
                  if (val > 0) sum += val;
                }
              }
            }
          }
        } else if (typeof data.totais === 'object') {
          for (const [k, v] of Object.entries(data.totais)) {
            if (isMatchingGrupoSaldo(k)) {
              const val = parseNumberVal(v);
              if (val > 0) sum += val;
            }
          }
        }
      }

      // Processar linhas
      const linhas = Array.isArray(data.linhas) ? data.linhas : Array.isArray(data.rows) ? data.rows : [];
      let sumLinhas = 0;
      for (const row of linhas) {
        if (Array.isArray(row)) {
          for (const colIdx of matchingColIndices) {
            const val = parseNumberVal(row[colIdx]);
            if (val > 0) {
              sumLinhas += val;
              details.push({
                unidade: unidadeIdx >= 0 ? row[unidadeIdx] : '-',
                documento: docIdx >= 0 ? row[docIdx] : '-',
                dataLiquidacao: dataIdx >= 0 ? row[dataIdx] : '-',
                descricao: colunas[colIdx],
                tipoOrigem: 'relatorio_coluna_tabela',
                valor: val,
              });
            }
          }
        } else if (row && typeof row === 'object') {
          for (const [k, v] of Object.entries(row)) {
            if (isMatchingGrupoSaldo(k)) {
              const val = parseNumberVal(v);
              if (val > 0) {
                sumLinhas += val;
                details.push({
                  unidade: row.unidade || row.st_unidade_uni || '-',
                  documento: row.documento || row.st_documento_recb || '-',
                  dataLiquidacao: row.data || row.dt_liquidacao_recb || '-',
                  descricao: k,
                  tipoOrigem: 'relatorio_linha_chave',
                  valor: val,
                });
              }
            }
          }
        }
      }

      if (sum === 0 && sumLinhas > 0) {
        sum = sumLinhas;
      }

      if (sum > 0 || matchingColIndices.length > 0) {
        return { sum, details, format: 'tabela_colunas_linhas' };
      }
    }

    // Caso 2: Lista genérica de registros
    let list: any[] = [];
    if (Array.isArray(data)) list = data;
    else if (Array.isArray(data?.data)) list = data.data;
    else if (Array.isArray(data?.itens)) list = data.itens;
    else if (Array.isArray(data?.linhas)) list = data.linhas;
    else if (Array.isArray(data?.rows)) list = data.rows;
    else if (Array.isArray(data?.cobrancas)) list = data.cobrancas;
    else if (Array.isArray(data?.dados)) list = data.dados;
    else if (Array.isArray(data?.grupos_saldo)) list = data.grupos_saldo;
    else if (Array.isArray(data?.movimentacoes)) list = data.movimentacoes;
    else if (data && typeof data === 'object') {
      for (const [key, val] of Object.entries(data)) {
        if (isMatchingGrupoSaldo(key)) {
          const num = parseNumberVal(val);
          if (num > 0) {
            sum += num;
            details.push({
              unidade: '-',
              documento: '-',
              dataLiquidacao: '-',
              descricao: key,
              tipoOrigem: 'objeto_raiz_chave',
              valor: num,
            });
          }
        }
      }
      if (sum > 0) return { sum, details, format: 'objeto_raiz' };
      const values = Object.values(data).filter((v) => v && typeof v === 'object' && !Array.isArray(v));
      if (values.length > 0) list = values;
    }

    for (const item of list) {
      if (!item) continue;
      const desc =
        item.ST_DESCRICAO_CONT ||
        item.st_descricao_cont ||
        item.NM_GRUPO_SALDO ||
        item.nm_grupo_saldo ||
        item.ST_GRUPO_SALDO ||
        item.st_grupo_saldo ||
        item.NM_CONTA_PLC ||
        item.nm_conta_plc ||
        item.ST_CONTA_CONT ||
        item.st_conta_cont ||
        item.ST_DESCRICAO_COMP ||
        item.st_descricao_comp ||
        item.ST_DESCRICAO_MOV ||
        item.st_descricao_mov ||
        item.DESCRICAO ||
        item.descricao ||
        item.GRUPO ||
        item.grupo ||
        item.NOME ||
        item.nome ||
        '';

      if (isMatchingGrupoSaldo(desc)) {
        const val = parseNumberVal(
          item.VL_VALOR ??
          item.vl_valor ??
          item.VL_LIQUIDADO ??
          item.vl_liquidado ??
          item.VL_TOTAL ??
          item.vl_total ??
          item.TOTAL_RECEITA ??
          item.total_receita ??
          item.TOTAL ??
          item.total ??
          item.VALOR ??
          item.valor ??
          item.VL_CREDITO_MOV ??
          item.vl_credito_mov ??
          0
        );

        if (val > 0) {
          sum += val;
          details.push({
            unidade: item.ST_UNIDADE_UNI || item.st_unidade || item.id_unidade_uni || '-',
            documento: item.ST_DOCUMENTO_RECB || item.id_recebimento_recb || item.id_movimentacao_mov || '-',
            dataLiquidacao: item.DT_LIQUIDACAO_RECB || item.dt_liquidacao || item.dt_data_mov || '-',
            descricao: desc,
            tipoOrigem: 'item_desc',
            valor: val,
          });
        }
      } else if (typeof item === 'object') {
        for (const [k, v] of Object.entries(item)) {
          if (isMatchingGrupoSaldo(k)) {
            const val = parseNumberVal(v);
            if (val > 0) {
              sum += val;
              details.push({
                unidade: item.unidade || item.ST_UNIDADE_UNI || item.st_unidade || '-',
                documento: item.documento || item.ST_DOCUMENTO_RECB || '-',
                dataLiquidacao: item.data || item.DT_LIQUIDACAO_RECB || '-',
                descricao: k,
                tipoOrigem: 'item_chave_casada',
                valor: val,
              });
            }
          }
        }
      }
    }

    return { sum, details, format: list.length > 0 ? 'lista_registros' : 'desconhecido' };
  };

  const debugSamples: any[] = [];

  // Função para consultar a arrecadação de 1 condomínio específico com precisão de liquidação
  const fetchArrecadacaoCondominio = async (
    cond: CondominioItem
  ): Promise<{ valor: number; itensDetalhados?: any[]; debug?: any }> => {
    const idCond = String(cond.id).trim();
    let totalArrecadado = 0;
    let successfulDebug: any = null;
    const matchedRecordsLog: any[] = [];

    // =========================================================================
    // NÍVEL 1: Relatórios Nativos da Superlógica (004B, 004, 025A, 002)
    // =========================================================================
    const relatorioUrls = [
      `${baseUrl}?acao=relatorios/id/004B&ID_CONDOMINIO_COND=${encodeURIComponent(idCond)}&MES_INICIAL=selecionar&MES_INICIAL_INICIO=${encodeURIComponent(dtInicioUs)}&MES_INICIAL_FIM=${encodeURIComponent(dtFimUs)}&render=json&getId=1`,
      `${baseUrl}?acao=relatorios/id/004B&ID_CONDOMINIO_COND=${encodeURIComponent(idCond)}&MES_INICIAL=selecionar&MES_INICIAL_INICIO=${encodeURIComponent(targetMesAnoFormatted)}&render=json&getId=1`,
      `${baseUrl}?acao=relatorios/id/004&ID_CONDOMINIO_COND=${encodeURIComponent(idCond)}&MES_INICIAL=selecionar&MES_INICIAL_INICIO=${encodeURIComponent(dtInicioUs)}&MES_INICIAL_FIM=${encodeURIComponent(dtFimUs)}&render=json&getId=1`,
      `${baseUrl}?acao=relatorios/id/025A&ID_CONDOMINIO_COND=${encodeURIComponent(idCond)}&MES_INICIAL=selecionar&MES_INICIAL_INICIO=${encodeURIComponent(dtInicioUs)}&render=json&getId=1`,
    ];

    for (const url of relatorioUrls) {
      try {
        const res = await fetch(url, {
          method: 'GET',
          headers: getSuperlogicaHeaders(accessToken),
        });

        const text = await res.text();
        let data: any;
        try {
          data = JSON.parse(text);
        } catch {
          data = text;
        }

        const parsed = parseReportResponseData(data);

        const debugInfo = {
          nivel: '1_relatorios_nativos',
          endpoint: url.split('?')[1] || url,
          httpStatus: res.status,
          formatoIdentificado: parsed.format,
          valorEncontrado: parsed.sum,
          totalCasados: parsed.details.length,
          primeiroItemAmostra: parsed.details[0] || (typeof data === 'object' ? data : { raw: String(text).slice(0, 300) }),
        };
        debugSamples.push(debugInfo);

        if (parsed.sum > 0) {
          totalArrecadado = parsed.sum;
          matchedRecordsLog.push(...parsed.details);
          successfulDebug = debugInfo;
          break;
        }
      } catch (err: any) {
        debugSamples.push({ nivel: '1_relatorios_nativos', urlTenta: url.split('?')[1] || url, erro: err?.message || String(err) });
      }
    }

    // =========================================================================
    // NÍVEL 2: Cobranças Liquidadas com Apropriação e Composição
    // =========================================================================
    if (totalArrecadado === 0) {
      const cobrancaUrls = [
        `${baseUrl}?acao=cobranca/index&idCondominio=${encodeURIComponent(idCond)}&status=1&comDadosDasContasEReceitas=1&comComposicoes=1&comComposicao=1&comValoresAtualizados=1&apenasColunasPrincipais=0&itensPorPagina=500&pagina=1&dtLiquidacaoInicio=${encodeURIComponent(dtInicioUs)}&dtLiquidacaoFim=${encodeURIComponent(dtFimUs)}`,
        `${baseUrl}?acao=cobranca/index&idCondominio=${encodeURIComponent(idCond)}&status=liquidada&comDadosDasContasEReceitas=1&comComposicoes=1&comComposicao=1&comValoresAtualizados=1&apenasColunasPrincipais=0&itensPorPagina=500&pagina=1&dtLiquidacaoInicio=${encodeURIComponent(dtInicioUs)}&dtLiquidacaoFim=${encodeURIComponent(dtFimUs)}`,
        `${baseUrl}?acao=cobranca/index&idCondominio=${encodeURIComponent(idCond)}&status=1&comDadosDasContasEReceitas=1&comComposicoes=1&comComposicao=1&comValoresAtualizados=1&apenasColunasPrincipais=0&itensPorPagina=500&pagina=1&dtInicio=${encodeURIComponent(dtInicioUs)}&dtFim=${encodeURIComponent(dtFimUs)}`,
        `${baseUrl}?acao=cobranca/index&idCondominio=${encodeURIComponent(idCond)}&status=liquidada&comDadosDasContasEReceitas=1&comComposicoes=1&comComposicao=1&comValoresAtualizados=1&apenasColunasPrincipais=0&itensPorPagina=500&pagina=1&dtLiquidacaoInicio=${encodeURIComponent(dtInicioBr)}&dtLiquidacaoFim=${encodeURIComponent(dtFimBr)}`,
        `${baseUrl}?acao=cobranca/index&idCondominio=${encodeURIComponent(idCond)}&status=liquidada&comDadosDasContasEReceitas=1&comComposicoes=1&itensPorPagina=500&pagina=1`,
        `${baseUrl}?acao=cobranca/index&idCondominio=${encodeURIComponent(idCond)}&status=liquidada&comComposicao=1&itensPorPagina=500&pagina=1`,
      ];

      for (const url of cobrancaUrls) {
        try {
          const res = await fetch(url, {
            method: 'GET',
            headers: getSuperlogicaHeaders(accessToken),
          });

          const text = await res.text();
          let data: any;
          try {
            data = JSON.parse(text);
          } catch {
            data = text;
          }

          let rawList: any[] = [];
          if (Array.isArray(data)) {
            rawList = data;
          } else if (Array.isArray(data?.data)) {
            rawList = data.data;
          } else if (Array.isArray(data?.cobrancas)) {
            rawList = data.cobrancas;
          } else if (Array.isArray(data?.itens)) {
            rawList = data.itens;
          } else if (data && typeof data === 'object') {
            const values = Object.values(data).filter((v) => v && typeof v === 'object' && !Array.isArray(v));
            if (values.length > 0) rawList = values;
          }

          let sumEndpoint = 0;
          const matchedDetails: any[] = [];

          for (const item of rawList) {
            const dtLiquidacao =
              item.dt_liquidacao_recb ||
              item.dt_recebimento_recb ||
              item.dt_credito_recb ||
              item.dt_baixa_recb ||
              '';

            const dtVenc = item.dt_vencimento_recb || item.dt_competencia_recb || '';

            // Se tem data de liquidação explícita, checar mês alvo
            if (dtLiquidacao) {
              if (!isDateInTargetMonth(dtLiquidacao)) {
                continue;
              }
            } else if (dtVenc) {
              // Se foi consultado com dtLiquidacaoInicio na URL e o status é liquidada/1
              if (!isDateInTargetMonth(dtVenc)) {
                continue;
              }
            }

            // Ignorar boletos cancelados
            if (item.dt_cancelamento_recb && String(item.dt_cancelamento_recb).trim() !== '') {
              continue;
            }

            let itemMatchVal = 0;
            let matchedDesc = '';
            let matchedType = '';

            // 1. Verificar receita_apropriacao (Apropriação contábil oficial)
            const receitaApropriacao = item.receita_apropriacao || item.RECEITA_APROPRIACAO || [];
            if (Array.isArray(receitaApropriacao) && receitaApropriacao.length > 0) {
              for (const ap of receitaApropriacao) {
                const desc =
                  ap.st_descricao_cont ||
                  ap.ST_DESCRICAO_CONT ||
                  ap.st_conta_cont ||
                  ap.ST_CONTA_CONT ||
                  ap.st_descricao_rec ||
                  ap.descricao ||
                  '';

                if (isMatchingGrupoSaldo(desc)) {
                  const val = parseNumberVal(
                    ap.total_receita ??
                    ap.TOTAL_RECEITA ??
                    ap.vl_total ??
                    ap.vl_valor ??
                    ap.vl_valor_rec ??
                    0
                  );
                  if (val > 0) {
                    itemMatchVal += val;
                    matchedDesc = desc;
                    matchedType = 'receita_apropriacao';
                  }
                }
              }
            }

            // 2. Verificar composicao / composicoes
            if (itemMatchVal === 0) {
              const composicoes =
                item.COMPOSICAO ||
                item.composicao ||
                item.COMPOSICOES ||
                item.composicoes ||
                item.ITENS_COMPOSICAO ||
                item.itens_composicao ||
                item.ITENS ||
                item.itens ||
                item.ar_composicao ||
                [];

              if (Array.isArray(composicoes) && composicoes.length > 0) {
                for (const comp of composicoes) {
                  const desc =
                    comp.ST_DESCRICAO_COMP ||
                    comp.st_descricao_comp ||
                    comp.ST_DESCRICAO_CONT ||
                    comp.st_descricao_cont ||
                    comp.ST_GRUPO_SALDO ||
                    comp.st_grupo_saldo ||
                    comp.NM_GRUPO_SALDO ||
                    comp.nm_grupo_saldo ||
                    comp.DESCRICAO ||
                    comp.descricao ||
                    comp.st_nome_plc ||
                    comp.ST_CONTA_CONT ||
                    comp.st_conta_cont ||
                    '';

                  if (isMatchingGrupoSaldo(desc)) {
                    const val = parseNumberVal(
                      comp.VL_LIQUIDADO_COMP ??
                      comp.vl_liquidado_comp ??
                      comp.VL_VALOR_COMP ??
                      comp.vl_valor_comp ??
                      comp.VL_TOTAL_COMP ??
                      comp.vl_total_comp ??
                      comp.VL_VALOR ??
                      comp.vl_valor ??
                      comp.total_receita ??
                      0
                    );
                    if (val > 0) {
                      itemMatchVal += val;
                      matchedDesc = desc;
                      matchedType = 'composicao';
                    }
                  }
                }
              }
            }

            // 3. Verificar desconto_conta
            if (itemMatchVal === 0) {
              const descontoConta = item.desconto_conta || item.DESCONTO_CONTA || [];
              if (Array.isArray(descontoConta) && descontoConta.length > 0) {
                for (const dc of descontoConta) {
                  const desc =
                    dc.st_descricao_cont ||
                    dc.ST_DESCRICAO_CONT ||
                    dc.st_conta_cont ||
                    dc.ST_CONTA_CONT ||
                    dc.descricao ||
                    '';

                  if (isMatchingGrupoSaldo(desc)) {
                    const val = parseNumberVal(
                      dc.vl_valor ??
                      dc.vl_total ??
                      dc.total_receita ??
                      dc.vl_liquidado ??
                      0
                    );
                    if (val > 0) {
                      itemMatchVal += val;
                      matchedDesc = desc;
                      matchedType = 'desconto_conta';
                    }
                  }
                }
              }
            }

            // 4. Se a própria cobrança tiver descrição correspondente
            if (itemMatchVal === 0) {
              const mainDesc = `${item.st_label_recb || ''} ${item.st_observacao_recb || ''} ${item.nm_taxa_recb || ''} ${item.st_descricao_recb || ''}`.trim();
              if (isMatchingGrupoSaldo(mainDesc)) {
                const val = parseNumberVal(
                  item.vl_liquidado_recb ??
                  item.vl_total_recb ??
                  item.vl_emitido_recb ??
                  0
                );
                if (val > 0) {
                  itemMatchVal = val;
                  matchedDesc = mainDesc;
                  matchedType = 'cobranca_direta';
                }
              }
            }

            if (itemMatchVal > 0) {
              sumEndpoint += itemMatchVal;
              matchedDetails.push({
                unidade: item.unidade || item.st_unidade_uni || item.id_unidade_uni || '-',
                documento: item.st_documento_recb || item.id_recebimento_recb || '-',
                dataLiquidacao: dtLiquidacao || item.dt_vencimento_recb || '-',
                descricao: matchedDesc,
                tipoOrigem: matchedType,
                valor: itemMatchVal,
              });
            }
          }

          const endpointSummary = {
            nivel: '2_cobrancas',
            endpoint: url.split('?')[1] || url,
            httpStatus: res.status,
            totalItensRetornados: rawList.length,
            totalItensCasados: matchedDetails.length,
            valorEncontrado: sumEndpoint,
            primeiroItemAmostra: rawList[0] ? { ...rawList[0] } : null,
            amostraCasados: matchedDetails.slice(0, 5),
          };
          debugSamples.push(endpointSummary);

          if (sumEndpoint > 0) {
            totalArrecadado = sumEndpoint;
            successfulDebug = endpointSummary;
            matchedRecordsLog.push(...matchedDetails);
            break;
          }
        } catch (err: any) {
          debugSamples.push({ nivel: '2_cobrancas', urlTenta: url.split('?')[1] || url, erro: err?.message || String(err) });
        }
      }
    }

    // =========================================================================
    // NÍVEL 3: Movimentações Bancárias / Caixa / Extrato
    // =========================================================================
    if (totalArrecadado === 0) {
      const caixaUrls = [
        `${baseUrl}?acao=caixa&idCondominio=${encodeURIComponent(idCond)}&dtInicio=${encodeURIComponent(dtInicioUs)}&dtFim=${encodeURIComponent(dtFimUs)}&tipoFiltroData=periodo&semSaldoInicial=0`,
        `${baseUrl}?acao=caixa&idCondominio=${encodeURIComponent(idCond)}&dtInicio=${encodeURIComponent(dtInicioIso)}&dtFim=${encodeURIComponent(dtFimIso)}&tipoFiltroData=periodo&semSaldoInicial=0`,
        `${baseUrl}?acao=caixa&idCondominio=${encodeURIComponent(idCond)}&dtInicio=${encodeURIComponent(dtInicioBr)}&dtFim=${encodeURIComponent(dtFimBr)}&tipoFiltroData=periodo&semSaldoInicial=0`,
      ];

      for (const url of caixaUrls) {
        try {
          const res = await fetch(url, {
            method: 'GET',
            headers: getSuperlogicaHeaders(accessToken),
          });

          const text = await res.text();
          let data: any;
          try {
            data = JSON.parse(text);
          } catch {
            data = text;
          }

          let rawList: any[] = [];
          if (Array.isArray(data)) rawList = data;
          else if (Array.isArray(data?.data)) rawList = data.data;
          else if (Array.isArray(data?.itens)) rawList = data.itens;
          else if (Array.isArray(data?.movimentacoes)) rawList = data.movimentacoes;
          else if (data && typeof data === 'object') {
            const values = Object.values(data).filter((v) => v && typeof v === 'object' && !Array.isArray(v));
            if (values.length > 0) rawList = values;
          }

          let sumCaixa = 0;
          const matchedDetails: any[] = [];

          for (const item of rawList) {
            const dtMov = item.dt_data_mov || item.dt_movimentacao_mov || item.dt_liquidacao_recb || '';
            if (dtMov && !isDateInTargetMonth(dtMov)) {
              continue;
            }

            const desc =
              item.ST_DESCRICAO_MOV ||
              item.st_descricao_mov ||
              item.ST_HISTORICO_MOV ||
              item.st_historico_mov ||
              item.ST_COMPLEMENTO_MOV ||
              item.st_complemento_mov ||
              item.NM_CATEGORIA_MOV ||
              item.nm_categoria_mov ||
              item.ST_DESCRICAO_CONT ||
              item.st_descricao_cont ||
              item.ST_GRUPO_SALDO ||
              item.st_grupo_saldo ||
              item.descricao ||
              '';

            if (isMatchingGrupoSaldo(desc)) {
              const val = parseNumberVal(
                item.VL_CREDITO_MOV ??
                item.vl_credito_mov ??
                item.VL_VALOR_MOV ??
                item.vl_valor_mov ??
                item.VL_CREDITO ??
                item.vl_credito ??
                item.VL_LIQUIDADO ??
                item.vl_liquidado ??
                0
              );
              if (val > 0) {
                sumCaixa += val;
                matchedDetails.push({
                  unidade: item.st_unidade || item.id_unidade_uni || '-',
                  documento: item.id_movimentacao_mov || item.st_documento_mov || '-',
                  dataLiquidacao: dtMov,
                  descricao: desc,
                  tipoOrigem: 'caixa',
                  valor: val,
                });
              }
            }
          }

          const caixaSummary = {
            nivel: '3_caixa',
            endpoint: url.split('?')[1] || url,
            httpStatus: res.status,
            totalItensRetornados: rawList.length,
            totalItensCasados: matchedDetails.length,
            valorEncontrado: sumCaixa,
            primeiroItemAmostra: rawList[0] ? { ...rawList[0] } : null,
            amostraCasados: matchedDetails.slice(0, 5),
          };
          debugSamples.push(caixaSummary);

          if (sumCaixa > 0) {
            totalArrecadado = sumCaixa;
            matchedRecordsLog.push(...matchedDetails);
            successfulDebug = caixaSummary;
            break;
          }
        } catch (err: any) {
          debugSamples.push({ nivel: '3_caixa', urlTenta: url.split('?')[1] || url, erro: err?.message || String(err) });
        }
      }
    }

    return {
      valor: totalArrecadado,
      itensDetalhados: matchedRecordsLog,
      debug: successfulDebug,
    };
  };

  const results: RelatorioFundoReservaItem[] = [];
  const totalConds = condominiosList.length;
  let processed = 0;

  // Lotes paralelos de 6 condomínios por vez para rapidez e estabilidade
  const batchSize = 6;
  for (let i = 0; i < totalConds; i += batchSize) {
    const chunk = condominiosList.slice(i, i + batchSize);

    const chunkResults = await Promise.all(
      chunk.map(async (cond) => {
        const { valor, itensDetalhados } = await fetchArrecadacaoCondominio(cond);
        return {
          idCondominio: String(cond.id),
          condominioNome: cond.nome || `Condomínio #${cond.id}`,
          cnpj: cond.cnpj || '',
          mesSelecionado: targetMesAnoFormatted,
          grupoSaldo,
          grupoSaldoNome,
          valorTotalArrecadado: valor,
          itensDetalhados,
        };
      })
    );

    results.push(...chunkResults);
    processed += chunk.length;

    if (onProgress) {
      const lastCond = chunk[chunk.length - 1];
      onProgress(Math.min(processed, totalConds), totalConds, lastCond?.nome || '');
    }
  }

  // Ordenar alfabeticamente por condomínio
  results.sort((a, b) => a.condominioNome.localeCompare(b.condominioNome, 'pt-BR'));

  const totalGeral = results.reduce((acc, curr) => acc + curr.valorTotalArrecadado, 0);

  return {
    items: results,
    totalGeral,
    totalCondominios: results.length,
    debugLogs: debugSamples,
  };
}

// ============================================================================
// FAVORECIDOS / FORNECEDORES (SUPERLÓGICA CONDOR API)
// ============================================================================

const CUSTOM_FAVORECIDOS_KEY = 'sl_custom_favorecidos';

/**
 * Checks whether a favorecido ID is invalid or a temporary client-side Date.now() timestamp
 * (13+ digits, >= 1000000000000) rather than a real Superlógica ID_CONTATO_CON.
 */
export function isTempLocalFavorecidoId(id?: string | number | null): boolean {
  if (id === undefined || id === null) return true;
  const str = String(id).trim();
  if (!str) return true;
  const num = Number(str);
  if (!Number.isFinite(num) || num <= 0) return true;
  // Superlógica IDs are sequential integers (e.g., 1..99999999); JS Date.now() is >= 1_000_000_000_000
  return num >= 1_000_000_000_000;
}

function normalizeFavorecidoName(name?: string): string {
  return String(name || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

function normalizeFavorecidoDigits(doc?: string): string {
  return String(doc || '').replace(/\D/g, '');
}

function extractFavorecidoIdFromResponse(resJson: any): string | undefined {
  if (!resJson) return undefined;

  const candidates: any[] = [];
  if (Array.isArray(resJson)) {
    for (const entry of resJson) {
      if (entry && typeof entry === 'object') {
        candidates.push(entry);
        if (entry.data && typeof entry.data === 'object') {
          if (Array.isArray(entry.data)) {
            candidates.push(...entry.data);
          } else {
            candidates.push(entry.data);
          }
        }
      }
    }
  } else if (typeof resJson === 'object') {
    candidates.push(resJson);
    if (resJson.data && typeof resJson.data === 'object') {
      if (Array.isArray(resJson.data)) {
        candidates.push(...resJson.data);
      } else {
        candidates.push(resJson.data);
      }
    }
  }

  for (const obj of candidates) {
    if (!obj || typeof obj !== 'object') continue;
    const raw =
      obj.ID_CONTATO_CON ??
      obj.id_contato_con ??
      obj.ID_FAVORECIDO_CON ??
      obj.id_favorecido_con ??
      obj.ID_CONTATO ??
      obj.id_contato ??
      obj.id ??
      obj.ID;
    if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
      const idStr = String(raw).trim();
      if (!isTempLocalFavorecidoId(idStr)) {
        return idStr;
      }
    }
  }
  return undefined;
}

function extractSuperlogicaStatusError(resJson: any): string | null {
  if (!resJson) return null;
  const entries = Array.isArray(resJson) ? resJson : [resJson];
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const st = String(entry.status ?? '').trim();
    if (st && (st.startsWith('4') || st.startsWith('5') || st.toLowerCase() === 'error')) {
      return (
        entry.msg ||
        entry.message ||
        entry.error ||
        entry.description ||
        `Erro Superlógica (status ${st})`
      );
    }
    if (entry.error && typeof entry.error === 'string') {
      return entry.error;
    }
  }
  return null;
}

export function removeLocalFavorecido(_matcher?: { id?: string; nome?: string; cpfCnpj?: string }): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(CUSTOM_FAVORECIDOS_KEY);
    }
  } catch {
    // ignore
  }
}

export function getLocalFavorecidos(_idCondominio?: string): FavorecidoItem[] {
  // Fornecedores são integrados exclusivamente à API Superlógica em tempo real (sem cache offline em localStorage)
  removeLocalFavorecido();
  return [];
}

export function saveLocalFavorecido(_fav: FavorecidoItem): void {
  // Não grava fornecedores em localStorage; fonte de verdade é exclusivamente a API Superlógica
  removeLocalFavorecido();
}

export function parseFavorecidosResponse(data: any): FavorecidoItem[] {
  if (!data) return [];

  let rawList: any[] = [];
  if (Array.isArray(data)) {
    rawList = data;
  } else if (Array.isArray(data?.data)) {
    rawList = data.data;
  } else if (Array.isArray(data?.fornecedores)) {
    rawList = data.fornecedores;
  } else if (Array.isArray(data?.favorecidos)) {
    rawList = data.favorecidos;
  } else if (Array.isArray(data?.contatos)) {
    rawList = data.contatos;
  } else if (Array.isArray(data?.itens)) {
    rawList = data.itens;
  } else if (Array.isArray(data?.retorno)) {
    rawList = data.retorno;
  } else if (typeof data === 'object' && data !== null) {
    if (data.ID_CONTATO_CON || data.ST_NOME_CON || data.st_nome_con || data.ST_CREDOR_DES || data.ST_FAVORECIDO_DES) {
      rawList = [data];
    } else {
      rawList = Object.values(data).filter(
        (v: any) => v && typeof v === 'object' && (v.ID_CONTATO_CON || v.ST_NOME_CON || v.st_nome_con || v.ST_CREDOR_DES || v.ST_FAVORECIDO_DES || v.nome)
      );
    }
  }

  const result: FavorecidoItem[] = [];
  const seenKeys = new Set<string>();

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;

    const nome = (
      item.ST_NOME_CON ??
      item.st_nome_con ??
      item.ST_CREDOR_DES ??
      item.st_credor_des ??
      item.ST_FAVORECIDO_DES ??
      item.st_favorecido_des ??
      item.ST_FORNECEDOR_DES ??
      item.st_fornecedor_des ??
      item.ST_NOME ??
      item.nome ??
      item.razao_social ??
      item.ST_FANTASIA_CON ??
      ''
    ).trim();

    if (!nome || nome.toLowerCase() === 'null' || nome.toLowerCase() === 'undefined') continue;

    const rawId = item.ID_CONTATO_CON ??
      item.id_contato_con ??
      item.ID_CONTATO ??
      item.ID_FAVORECIDO_DES ??
      item.id_favorecido_des ??
      item.id ??
      item.idContato;

    const cpfCnpj = (item.ST_CPF_CON ?? item.st_cpf_con ?? item.cpf ?? item.cnpj ?? item.ST_CNPJ_CON ?? '').trim();
    const id = rawId ? String(rawId) : (cpfCnpj ? `${nome}_${cpfCnpj}` : nome);

    // Dedup only by exact unique ID or exact (ID/CNPJ) pair, never by name alone
    const dedupKey = rawId ? `id_${rawId}` : (cpfCnpj ? `cnpj_${cpfCnpj}` : `nome_${nome.toLowerCase()}`);
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    const fantasia = (item.ST_FANTASIA_CON ?? item.st_fantasia_con ?? item.fantasia ?? '').trim();
    const rg = (item.ST_RG_CON ?? item.st_rg_con ?? item.rg ?? '').trim();
    const orgaoEmissor = (item.ST_ORGAOEMISSOR_CON ?? item.st_orgaoemissor_con ?? '').trim();
    const inscricaoMunicipal = (item.ST_INSCRICAOMUNICIPAL_CON ?? item.st_inscricaomunicipal_con ?? '').trim();
    const inss = (item.ST_INSS_CON ?? item.st_inss_con ?? '').trim();
    const telefone = (item.ST_TELEFONE_CON ?? item.st_telefone_con ?? item.telefone ?? '').trim();
    const celular = (item.ST_FAX_CON ?? item.st_fax_con ?? item.celular ?? '').trim();
    const email = (item.ST_EMAIL_CON ?? item.st_email_con ?? item.email ?? '').trim();
    const cep = (item.ST_CEP_CON ?? item.st_cep_con ?? item.cep ?? '').trim();
    const endereco = (item.ST_ENDERECO_CON ?? item.st_endereco_con ?? item.endereco ?? '').trim();
    const numero = (item.ST_NUMEROENDERECO_CON ?? item.st_numeroendereco_con ?? item.numero ?? '').trim();
    const complemento = (item.ST_COMPLEMENTO_CON ?? item.st_complemento_con ?? item.complemento ?? '').trim();
    const bairro = (item.ST_BAIRRO_CON ?? item.st_bairro_con ?? item.bairro ?? '').trim();
    const cidade = (item.ST_CIDADE_CON ?? item.st_cidade_con ?? item.cidade ?? '').trim();
    const estado = (item.ST_ESTADO_CON ?? item.st_estado_con ?? item.estado ?? item.uf ?? '').trim();
    const tipoContato = String(item.ID_TIPOCONTATO_TCON ?? item.id_tipocontato_tcon ?? '0');
    // Filtrar condôminos/proprietários de unidades (tipo 1) - aceitar somente fornecedores (tipo 0 ou outros não-condôminos)
    if (tipoContato === '1' || item.FL_PROPRIETARIO_CON === '1' || item.ID_SACADO_SAC) {
      continue;
    }
    const formaPagamentoId = item.ID_FORMA_PAG !== undefined ? String(item.ID_FORMA_PAG) : (item.ID_FORMAPAGAMENTO_FPG !== undefined ? String(item.ID_FORMAPAGAMENTO_FPG) : undefined);
    const banco = (item.ST_BANCO_CON ?? item.st_banco_con ?? item.banco ?? '').trim();
    const agencia = (item.ST_AGENCIA_CON ?? item.st_agencia_con ?? item.agencia ?? '').trim();
    const conta = (item.ST_CONTABANCARIA_CON ?? item.st_contabancaria_con ?? item.conta ?? '').trim();
    const tipoConta = item.FL_TIPOCONTA_CON !== undefined ? String(item.FL_TIPOCONTA_CON) : undefined;
    const operacao = (item.ST_OPERACAO_CON ?? item.st_operacao_con ?? '').trim();

    // PIX detection
    let chavePix = '';
    let tipoChavePix = '';
    if (Array.isArray(item.FAVORECIDO_PIX) && item.FAVORECIDO_PIX.length > 0) {
      chavePix = item.FAVORECIDO_PIX[0]?.ST_CHAVE_PIX || item.FAVORECIDO_PIX[0]?.st_chave_pix || '';
      tipoChavePix = String(item.FAVORECIDO_PIX[0]?.FL_TIPOCHAVE_PIX ?? '');
    } else if (item.ST_CHAVE_PIX || item.st_chave_pix) {
      chavePix = item.ST_CHAVE_PIX || item.st_chave_pix;
      tipoChavePix = String(item.FL_TIPOCHAVE_PIX ?? '');
    }

    result.push({
      id,
      idCondominio: item.ID_CONDOMINIO_COND ? String(item.ID_CONDOMINIO_COND) : undefined,
      nome,
      fantasia: fantasia || undefined,
      cpfCnpj: cpfCnpj || undefined,
      rg: rg || undefined,
      orgaoEmissor: orgaoEmissor || undefined,
      inscricaoMunicipal: inscricaoMunicipal || undefined,
      inss: inss || undefined,
      telefone: telefone || undefined,
      celular: celular || undefined,
      email: email || undefined,
      cep: cep || undefined,
      endereco: endereco || undefined,
      numero: numero || undefined,
      complemento: complemento || undefined,
      bairro: bairro || undefined,
      cidade: cidade || undefined,
      estado: estado || undefined,
      tipoContato,
      formaPagamentoId,
      banco: banco || undefined,
      agencia: agencia || undefined,
      conta: conta || undefined,
      tipoConta,
      operacao: operacao || undefined,
      chavePix: chavePix || undefined,
      tipoChavePix: tipoChavePix || undefined,
      raw: item,
    });
  }

  return result;
}

export interface FetchFavorecidosOptions {
  search?: string;
  page?: number;
  itensPorPagina?: number;
  forceRefresh?: boolean;
}

let globalFavorecidosCatalog: FavorecidoItem[] | null = null;
let globalFavorecidosCatalogTimestamp = 0;
let globalFavorecidosCatalogPromise: Promise<FavorecidoItem[]> | null = null;
let globalFavorecidosCatalogPartial: FavorecidoItem[] = [];
let recentlyCreatedFavorecidos: FavorecidoItem[] = [];
const favorecidosCatalogListeners = new Set<(items: FavorecidoItem[]) => void>();
const FAVORECIDOS_CATALOG_TTL_MS = 15 * 60 * 1000; // 15 minutos

function clearFavorecidosSearchCache(): void {
  for (const key of Array.from(cache.keys())) {
    if (key.startsWith('favorecidos_clean_')) {
      cache.delete(key);
    }
  }
  try {
    if (typeof sessionStorage !== 'undefined') {
      Object.keys(sessionStorage).forEach((k) => {
        if (k.startsWith('sl_cache_favorecidos_clean_')) {
          sessionStorage.removeItem(k);
        }
      });
    }
  } catch {
    // ignore
  }
}

function mergeFavorecidosUnique(lists: FavorecidoItem[][]): FavorecidoItem[] {
  const byId = new Map<string, FavorecidoItem>();
  const noIdItems: FavorecidoItem[] = [];
  const knownDocs = new Set<string>();
  const knownNames = new Set<string>();

  const addWithId = (item: FavorecidoItem) => {
    const existing = byId.get(item.id);
    const merged: FavorecidoItem = existing
      ? {
          ...existing,
          ...item,
          cpfCnpj: item.cpfCnpj || existing.cpfCnpj,
          fantasia: item.fantasia || existing.fantasia,
          formaPagamentoId: item.formaPagamentoId || existing.formaPagamentoId,
          chavePix: item.chavePix || existing.chavePix,
        }
      : item;
    byId.set(merged.id, merged);
    const d = normalizeFavorecidoDigits(merged.cpfCnpj);
    if (d.length >= 11) knownDocs.add(d);
    const n = normalizeFavorecidoName(merged.nome);
    if (n) knownNames.add(n);
  };

  for (const list of lists) {
    if (!list || list.length === 0) continue;
    for (const item of list) {
      if (!item || item.tipoContato === '1') continue;
      if (item.id && !isTempLocalFavorecidoId(item.id)) {
        addWithId(item);
      } else if (item.nome && item.nome.trim()) {
        noIdItems.push(item);
      }
    }
  }

  const pendingByKey = new Map<string, FavorecidoItem>();
  for (const item of noIdItems) {
    const d = normalizeFavorecidoDigits(item.cpfCnpj);
    const n = normalizeFavorecidoName(item.nome);
    if ((d.length >= 11 && knownDocs.has(d)) || (n && knownNames.has(n))) {
      continue;
    }
    const dedupeKey = d.length >= 11 ? `doc:${d}` : `name:${n}`;
    if (dedupeKey && !pendingByKey.has(dedupeKey)) {
      pendingByKey.set(dedupeKey, item);
    }
  }

  return [...Array.from(byId.values()), ...Array.from(pendingByKey.values())].sort((a, b) =>
    a.nome.localeCompare(b.nome)
  );
}

function notifyFavorecidosCatalogListeners(): void {
  if (favorecidosCatalogListeners.size === 0) return;
  const snapshot = getCachedFavorecidosCatalog();
  favorecidosCatalogListeners.forEach((listener) => {
    try {
      listener(snapshot);
    } catch {
      // ignore
    }
  });
}

export function subscribeFavorecidosCatalog(
  listener: (items: FavorecidoItem[]) => void
): () => void {
  favorecidosCatalogListeners.add(listener);
  return () => {
    favorecidosCatalogListeners.delete(listener);
  };
}

export function getCachedFavorecidosCatalog(): FavorecidoItem[] {
  const base =
    globalFavorecidosCatalog && globalFavorecidosCatalog.length > 0
      ? globalFavorecidosCatalog
      : globalFavorecidosCatalogPartial;
  const confirmedRecent = recentlyCreatedFavorecidos.filter(
    (item) => item && item.id && !isTempLocalFavorecidoId(item.id)
  );
  if (confirmedRecent.length === 0) {
    return base;
  }
  return mergeFavorecidosUnique([base, confirmedRecent]);
}

export function upsertGlobalFavorecidosCatalog(items: FavorecidoItem[]): void {
  if (!items || items.length === 0) return;
  // Somente aceita fornecedores confirmados com ID_CONTATO_CON real da API Superlógica
  const validWithId = items.filter(
    (item) =>
      item &&
      item.tipoContato !== '1' &&
      item.nome &&
      item.nome.trim() &&
      item.id &&
      !isTempLocalFavorecidoId(item.id)
  );
  if (validWithId.length === 0) return;

  recentlyCreatedFavorecidos = mergeFavorecidosUnique([
    recentlyCreatedFavorecidos,
    validWithId,
  ]);

  if (globalFavorecidosCatalog) {
    globalFavorecidosCatalog = mergeFavorecidosUnique([globalFavorecidosCatalog, validWithId]);
  }
  if (globalFavorecidosCatalogPartial.length > 0 || !globalFavorecidosCatalog) {
    globalFavorecidosCatalogPartial = mergeFavorecidosUnique([
      globalFavorecidosCatalogPartial,
      validWithId,
    ]);
  }

  notifyFavorecidosCatalogListeners();
}

/**
 * Carrega e mantém em memória o catálogo completo de fornecedores da conta Superlógica
 * (paginando todas as páginas) para permitir busca instantânea por CNPJ/CPF parcial.
 */
export async function fetchAllFavorecidosCatalog(
  accessToken: string,
  options?: {
    forceRefresh?: boolean;
    onBatch?: (items: FavorecidoItem[]) => void;
  }
): Promise<FavorecidoItem[]> {
  if (!accessToken) return getCachedFavorecidosCatalog();

  const isFresh =
    !options?.forceRefresh &&
    globalFavorecidosCatalog !== null &&
    globalFavorecidosCatalog.length > 0 &&
    Date.now() - globalFavorecidosCatalogTimestamp < FAVORECIDOS_CATALOG_TTL_MS;

  if (isFresh && globalFavorecidosCatalog) {
    options?.onBatch?.(globalFavorecidosCatalog);
    return globalFavorecidosCatalog;
  }

  if (globalFavorecidosCatalogPromise && !options?.forceRefresh) {
    if (globalFavorecidosCatalogPartial.length > 0) {
      options?.onBatch?.(globalFavorecidosCatalogPartial);
    }
    const result = await globalFavorecidosCatalogPromise;
    options?.onBatch?.(result);
    return result;
  }

  const baseUrl = getEdgeFunctionUrl();
  const headers = {
    'Content-Type': 'application/json',
    apikey: DEFAULT_SUPABASE_ANON_KEY,
    Authorization: `Bearer ${accessToken || DEFAULT_SUPABASE_ANON_KEY}`,
  };

  const loadPromise = (async (): Promise<FavorecidoItem[]> => {
    const combinedMap = new Map<string, FavorecidoItem>();
    const REQUESTED_PAGE_SIZE = 200;
    const MAX_PAGES = 35;

    const fetchPage = async (pageNum: number): Promise<FavorecidoItem[]> => {
      try {
        const params = new URLSearchParams({
          acao: 'fornecedores',
          contatosDoTipo: 'fornecedores',
          itensPorPagina: String(REQUESTED_PAGE_SIZE),
          pagina: String(pageNum),
          buscarGlobal: '1',
        });
        const res = await fetch(`${baseUrl}?${params.toString()}`, { method: 'GET', headers });
        if (!res.ok) return [];
        const json = await res.json().catch(() => null);
        return parseFavorecidosResponse(json).filter((item) => item.tipoContato !== '1');
      } catch {
        return [];
      }
    };

    const page1 = await fetchPage(1);
    page1.forEach((item) => combinedMap.set(item.id, item));

    const firstPageCount = page1.length;
    if (firstPageCount > 0) {
      const partialSorted = mergeFavorecidosUnique([
        Array.from(combinedMap.values()),
        getLocalFavorecidos(),
        recentlyCreatedFavorecidos,
      ]);
      globalFavorecidosCatalogPartial = partialSorted;
      options?.onBatch?.(partialSorted);
    }

    // Se a página 1 veio cheia (ex: 50, 100 ou 200 itens), pagina em lotes paralelos de 3 páginas
    if (firstPageCount >= 20) {
      let nextPage = 2;
      let hasMore = true;

      while (hasMore && nextPage <= MAX_PAGES) {
        const batchPages: number[] = [];
        for (let i = 0; i < 3 && nextPage <= MAX_PAGES; i++, nextPage++) {
          batchPages.push(nextPage);
        }

        const results = await Promise.all(batchPages.map((p) => fetchPage(p)));
        let addedInBatch = 0;

        for (const pageItems of results) {
          if (pageItems.length === 0) {
            hasMore = false;
            continue;
          }
          let addedOnPage = 0;
          pageItems.forEach((item) => {
            if (!combinedMap.has(item.id)) {
              combinedMap.set(item.id, item);
              addedOnPage++;
              addedInBatch++;
            }
          });
          if (addedOnPage === 0 || pageItems.length < firstPageCount) {
            hasMore = false;
          }
        }

        if (addedInBatch === 0) {
          hasMore = false;
        } else {
          const partialSorted = mergeFavorecidosUnique([
            Array.from(combinedMap.values()),
            getLocalFavorecidos(),
            recentlyCreatedFavorecidos,
          ]);
          globalFavorecidosCatalogPartial = partialSorted;
          options?.onBatch?.(partialSorted);
        }
      }
    }

    const apiItems = Array.from(combinedMap.values());
    const apiIds = new Set(apiItems.map((i) => i.id));
    const apiDocs = new Set(
      apiItems.map((i) => normalizeFavorecidoDigits(i.cpfCnpj)).filter((d) => d.length >= 11)
    );
    // Prune recentlyCreated entries that are already present in the API catalog
    recentlyCreatedFavorecidos = recentlyCreatedFavorecidos.filter((item) => {
      if (item.id && apiIds.has(item.id)) return false;
      const d = normalizeFavorecidoDigits(item.cpfCnpj);
      if (d.length >= 11 && apiDocs.has(d)) return false;
      return true;
    });

    const finalList = mergeFavorecidosUnique([
      apiItems,
      getLocalFavorecidos(),
      recentlyCreatedFavorecidos,
    ]);
    if (finalList.length > 0) {
      globalFavorecidosCatalog = finalList;
      globalFavorecidosCatalogPartial = finalList;
      globalFavorecidosCatalogTimestamp = Date.now();
    }
    return finalList;
  })();

  globalFavorecidosCatalogPromise = loadPromise;
  try {
    return await loadPromise;
  } finally {
    if (globalFavorecidosCatalogPromise === loadPromise) {
      globalFavorecidosCatalogPromise = null;
    }
  }
}

export async function fetchFavorecidos(
  accessToken: string,
  idCondominio?: string,
  options?: FetchFavorecidosOptions
): Promise<{ favorecidos: FavorecidoItem[]; totalFound: number; error?: string }> {
  const isSearching = !!(options?.search && options.search.trim());
  const searchTerm = options?.search ? options.search.trim() : '';
  const searchDigits = searchTerm.replace(/\D/g, '');
  const isNumericDocSearch =
    isSearching && /^[\d.\-\/\s]+$/.test(searchTerm) && searchDigits.length >= 2;
  const apiSearchTerm = isNumericDocSearch ? searchDigits : searchTerm;

  // Consulta sempre em tempo real na API Superlógica (sem cache offline/sessionStorage)
  const baseUrl = getEdgeFunctionUrl();
  const headers = {
    'Content-Type': 'application/json',
    apikey: DEFAULT_SUPABASE_ANON_KEY,
    Authorization: `Bearer ${accessToken || DEFAULT_SUPABASE_ANON_KEY}`,
  };

  const combinedMap = new Map<string, FavorecidoItem>();

  // Para busca por CPF/CNPJ (inclusive parcial), consulta imediatamente o catálogo em memória
  // (que já inclui fornecedores recém-cadastrados). Só aguarda paginação completa para buscas parciais
  // quando o catálogo ainda não estiver carregado — para CPF/CNPJ completo (11 ou 14 dígitos),
  // o endpoint direto /fornecedores/index?pesquisa= já responde em ~200ms sem travar em 35 páginas.
  const isCompleteCpfCnpj = searchDigits.length === 11 || searchDigits.length === 14;
  let catalogPromise: Promise<FavorecidoItem[]> | null = null;
  if (isNumericDocSearch && accessToken) {
    const currentCatalog = getCachedFavorecidosCatalog();
    let foundExactInCache = false;
    currentCatalog.forEach((item) => {
      const docDigits = normalizeFavorecidoDigits(item.cpfCnpj);
      const pixDigits = normalizeFavorecidoDigits(item.chavePix);
      if (docDigits.includes(searchDigits) || pixDigits.includes(searchDigits)) {
        const key = item.id || `doc:${docDigits}`;
        combinedMap.set(key, item);
        if (isCompleteCpfCnpj && docDigits === searchDigits) {
          foundExactInCache = true;
        }
      }
    });

    if (
      !foundExactInCache &&
      !isCompleteCpfCnpj &&
      !(globalFavorecidosCatalog && Date.now() - globalFavorecidosCatalogTimestamp < FAVORECIDOS_CATALOG_TTL_MS)
    ) {
      catalogPromise = fetchAllFavorecidosCatalog(accessToken);
    }
  }

  // 1. Fetch from /fornecedores/index
  try {
    const params = new URLSearchParams({
      acao: 'fornecedores',
      contatosDoTipo: 'fornecedores',
      itensPorPagina: String(options?.itensPorPagina || 100),
      pagina: String(options?.page || 1),
    });

    if (isSearching) {
      params.set('pesquisa', apiSearchTerm);
      params.set('buscarGlobal', '1');
    } else if (idCondominio && idCondominio !== '-1' && idCondominio !== '0') {
      params.set('ID_CONDOMINIO_COND', idCondominio);
      params.set('idCondominio', idCondominio);
    }

    const res = await fetch(`${baseUrl}?${params.toString()}`, { method: 'GET', headers });
    if (res.ok) {
      const json = await res.json();
      const parsed = parseFavorecidosResponse(json);
      parsed.forEach((item) => {
        if (item.tipoContato !== '1') {
          combinedMap.set(item.id, item);
        }
      });
    }
  } catch (err) {
    console.warn('[Superlógica Favorecidos] Erro na busca principal:', err);
  }

  // 2. If 0 items returned or if we want to ensure we have global suppliers in license
  if (combinedMap.size === 0 || (!isSearching && combinedMap.size < 10)) {
    try {
      const globalParams = new URLSearchParams({
        acao: 'fornecedores',
        contatosDoTipo: 'fornecedores',
        itensPorPagina: String(options?.itensPorPagina || 100),
        pagina: String(options?.page || 1),
        buscarGlobal: '1',
      });
      if (isSearching) {
        globalParams.set('pesquisa', apiSearchTerm);
      }
      const res = await fetch(`${baseUrl}?${globalParams.toString()}`, { method: 'GET', headers });
      if (res.ok) {
        const json = await res.json();
        const parsed = parseFavorecidosResponse(json);
        parsed.forEach((item) => {
          if (item.tipoContato !== '1') {
            combinedMap.set(item.id, item);
          }
        });
      }
    } catch (err) {
      console.warn('[Superlógica Favorecidos] Erro na busca global:', err);
    }
  }

  if (catalogPromise) {
    try {
      const catalogList = await catalogPromise;
      catalogList.forEach((item) => {
        const docDigits = normalizeFavorecidoDigits(item.cpfCnpj);
        const pixDigits = normalizeFavorecidoDigits(item.chavePix);
        if (docDigits.includes(searchDigits) || pixDigits.includes(searchDigits)) {
          combinedMap.set(item.id, item);
        }
      });
    } catch {
      // ignore
    }
  }

  // Inclui fornecedores recém-confirmados com ID real da Superlógica caso a busca paginada ainda esteja indexando
  const apiDocs = new Set<string>();
  const apiNames = new Set<string>();
  combinedMap.forEach((item) => {
    const d = normalizeFavorecidoDigits(item.cpfCnpj);
    if (d.length >= 11) apiDocs.add(d);
    const n = normalizeFavorecidoName(item.nome);
    if (n) apiNames.add(n);
  });

  recentlyCreatedFavorecidos.forEach((item) => {
    if (item.tipoContato === '1' || !item.id || isTempLocalFavorecidoId(item.id)) return;
    const itemDoc = normalizeFavorecidoDigits(item.cpfCnpj);
    const itemName = normalizeFavorecidoName(item.nome);
    const alreadyPresent =
      combinedMap.has(item.id) ||
      (itemDoc.length >= 11 && apiDocs.has(itemDoc)) ||
      (itemName !== '' && apiNames.has(itemName));
    if (!alreadyPresent) {
      combinedMap.set(item.id, item);
    }
  });

  let finalFavorecidos = Array.from(combinedMap.values()).filter((f) => f.tipoContato !== '1');

  // Filter by search query if present (normalizing accents and CPF/CNPJ digits)
  if (isSearching) {
    const q = normalizeFavorecidoName(searchTerm);
    const filtered = finalFavorecidos.filter((f) => {
      const nomeMatch = q !== '' && normalizeFavorecidoName(f.nome).includes(q);
      const fantasiaMatch = q !== '' && f.fantasia ? normalizeFavorecidoName(f.fantasia).includes(q) : false;
      const docDigits = normalizeFavorecidoDigits(f.cpfCnpj);
      const pixDigits = normalizeFavorecidoDigits(f.chavePix);
      const docMatch = searchDigits.length > 0 && docDigits.includes(searchDigits);
      const pixMatch =
        (q !== '' && f.chavePix ? normalizeFavorecidoName(f.chavePix).includes(q) : false) ||
        (searchDigits.length > 0 && pixDigits.includes(searchDigits));
      return nomeMatch || fantasiaMatch || docMatch || pixMatch;
    });
    if (filtered.length > 0 || isNumericDocSearch) {
      finalFavorecidos = filtered;
    }
  }

  if (isNumericDocSearch && searchDigits.length > 0) {
    finalFavorecidos.sort((a, b) => {
      const aDoc = normalizeFavorecidoDigits(a.cpfCnpj);
      const bDoc = normalizeFavorecidoDigits(b.cpfCnpj);
      const aStarts = aDoc.startsWith(searchDigits) ? 0 : 1;
      const bStarts = bDoc.startsWith(searchDigits) ? 0 : 1;
      if (aStarts !== bStarts) return aStarts - bStarts;
      return a.nome.localeCompare(b.nome);
    });
  } else {
    finalFavorecidos.sort((a, b) => a.nome.localeCompare(b.nome));
  }

  return { favorecidos: finalFavorecidos, totalFound: finalFavorecidos.length };
}

export async function cadastrarFavorecido(
  accessToken: string,
  data: FavorecidoFormData | (Partial<FavorecidoItem> & Record<string, any>)
): Promise<{ success: boolean; data?: any; error?: string; favorecido?: FavorecidoItem }> {
  const baseUrl = getEdgeFunctionUrl();
  const cleanNome = data.nome?.trim() || '';
  const cleanCpfCnpj = data.cpfCnpj?.trim() || '';

  const payload: Record<string, any> = {
    acao: 'cadastrar_favorecido',
    ID_CONDOMINIO_COND: data.idCondominio || '80',
    ST_NOME_CON: cleanNome,
    ST_FANTASIA_CON: data.fantasia?.trim() || '',
    ST_CPF_CON: cleanCpfCnpj,
    ST_INSCRICAOMUNICIPAL_CON: data.inscricaoMunicipal?.trim() || '',
    ST_RG_CON: data.rg?.trim() || '',
    ST_ORGAOEMISSOR_CON: data.orgaoEmissor?.trim() || '',
    ST_TELEFONE_CON: data.telefone?.trim() || '',
    ST_FAX_CON: data.celular?.trim() || '',
    ST_EMAIL_CON: data.email?.trim() || '',
    ST_CEP_CON: data.cep?.trim() || '',
    ST_ENDERECO_CON: data.endereco?.trim() || '',
    ST_NUMEROENDERECO_CON: data.numero?.trim() || '',
    ST_COMPLEMENTO_CON: data.complemento?.trim() || '',
    ST_BAIRRO_CON: data.bairro?.trim() || '',
    ST_CIDADE_CON: data.cidade?.trim() || '',
    ST_ESTADO_CON: data.estado?.trim() || '',
    ST_INSS_CON: data.inss?.trim() || '',
    ID_TIPOCONTATO_TCON: data.tipoContato !== undefined ? String(data.tipoContato) : '0',
    ID_FORMA_PAG: data.formaPagamentoId !== undefined ? String(data.formaPagamentoId) : '',
    ST_AGENCIA_CON: data.agencia?.trim() || '',
    ST_BANCO_CON: data.banco?.trim() || '',
    ST_CONTABANCARIA_CON: data.conta?.trim() || '',
    FL_TIPOCONTA_CON: data.tipoConta !== undefined ? String(data.tipoConta) : '',
    ST_OPERACAO_CON: data.operacao?.trim() || '',
  };

  if (data.chavePix) {
    payload['FAVORECIDO_PIX[0][FL_TIPOCHAVE_PIX]'] = data.tipoChavePix !== undefined ? String(data.tipoChavePix) : '1';
    payload['FAVORECIDO_PIX[0][ST_CHAVE_PIX]'] = data.chavePix.trim();
  }

  const headers = {
    'Content-Type': 'application/json',
    apikey: DEFAULT_SUPABASE_ANON_KEY,
    Authorization: `Bearer ${accessToken || DEFAULT_SUPABASE_ANON_KEY}`,
  };

  try {
    const res = await fetch(baseUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });

    const rawText = await res.text().catch(() => '');
    let resJson: any = {};
    if (rawText.trim()) {
      try {
        resJson = JSON.parse(rawText);
      } catch {
        resJson = { rawText: rawText.trim() };
      }
    }
    const slError = extractSuperlogicaStatusError(resJson);

    if (!res.ok || slError) {
      const msg =
        slError ||
        resJson?.msg ||
        resJson?.message ||
        resJson?.error ||
        resJson?.description ||
        (typeof resJson?.rawText === 'string' && resJson.rawText.length > 0
          ? resJson.rawText.slice(0, 200)
          : `Erro HTTP ${res.status} ao cadastrar favorecido na Superlógica`);
      return { success: false, error: msg, data: resJson };
    }

    // Extract real Superlógica contact ID (unwrapping array & nested .data objects)
    let realId = extractFavorecidoIdFromResponse(resJson);

    // Limpa caches antigos de busca/catálogo e garante que nada fique salvo offline
    removeLocalFavorecido();
    clearFavorecidosSearchCache();
    globalFavorecidosCatalogTimestamp = 0;

    const cpfDigits = normalizeFavorecidoDigits(cleanCpfCnpj);
    const targetNome = normalizeFavorecidoName(cleanNome);

    const lookupCreatedFavorecidoByTerm = async (term: string): Promise<FavorecidoItem | undefined> => {
      if (!term) return undefined;
      try {
        const lookupParams = new URLSearchParams({
          acao: 'fornecedores',
          contatosDoTipo: 'fornecedores',
          itensPorPagina: '50',
          pagina: '1',
          buscarGlobal: '1',
          pesquisa: term,
        });
        const lookupRes = await fetch(`${baseUrl}?${lookupParams.toString()}`, {
          method: 'GET',
          headers,
        });
        if (!lookupRes.ok) return undefined;
        const lookupJson = await lookupRes.json().catch(() => null);
        const parsed = parseFavorecidosResponse(lookupJson);
        const match =
          parsed.find(
            (f) =>
              (cpfDigits.length >= 11 && normalizeFavorecidoDigits(f.cpfCnpj) === cpfDigits) ||
              (targetNome !== '' && normalizeFavorecidoName(f.nome) === targetNome)
          ) || (cpfDigits.length < 11 ? parsed[0] : undefined);
        return match && !isTempLocalFavorecidoId(match.id) ? match : undefined;
      } catch {
        return undefined;
      }
    };

    // Se a Superlógica retornou 200 OK com corpo vazio (conforme doc oficial), confirma o ID real na API em tempo real
    let matchedFromApi: FavorecidoItem | undefined;
    if (!realId) {
      const searchTerms = Array.from(
        new Set([cpfDigits.length >= 11 ? cpfDigits : '', cleanNome].filter(Boolean))
      );
      const retryDelays = [0, 700];
      for (const delayMs of retryDelays) {
        if (delayMs > 0) {
          await new Promise((r) => setTimeout(r, delayMs));
        }
        for (const term of searchTerms) {
          const found = await lookupCreatedFavorecidoByTerm(term);
          if (found && !isTempLocalFavorecidoId(found.id)) {
            matchedFromApi = found;
            realId = found.id;
            break;
          }
        }
        if (realId) break;
      }
    }

    // Não permite falso positivo sem ID real confirmado pela API Superlógica
    if (!realId || isTempLocalFavorecidoId(realId)) {
      return {
        success: false,
        error:
          'A API da Superlógica não confirmou a gravação do fornecedor (ID_CONTATO_CON não retornado). Verifique os dados informados e se a Edge Function está atualizada no Supabase.',
        data: resJson,
      };
    }

    const createdFav: FavorecidoItem = matchedFromApi
      ? {
          ...matchedFromApi,
          id: realId,
          cpfCnpj: matchedFromApi.cpfCnpj || cleanCpfCnpj || undefined,
          formaPagamentoId: matchedFromApi.formaPagamentoId || data.formaPagamentoId,
        }
      : {
          id: realId,
          idCondominio: data.idCondominio,
          nome: cleanNome,
          fantasia: data.fantasia?.trim() || undefined,
          cpfCnpj: cleanCpfCnpj || undefined,
          rg: data.rg?.trim() || undefined,
          orgaoEmissor: data.orgaoEmissor?.trim() || undefined,
          inscricaoMunicipal: data.inscricaoMunicipal?.trim() || undefined,
          inss: data.inss?.trim() || undefined,
          telefone: data.telefone?.trim() || undefined,
          celular: data.celular?.trim() || undefined,
          email: data.email?.trim() || undefined,
          cep: data.cep?.trim() || undefined,
          endereco: data.endereco?.trim() || undefined,
          numero: data.numero?.trim() || undefined,
          complemento: data.complemento?.trim() || undefined,
          bairro: data.bairro?.trim() || undefined,
          cidade: data.cidade?.trim() || undefined,
          estado: data.estado?.trim() || undefined,
          tipoContato: data.tipoContato || '0',
          formaPagamentoId: data.formaPagamentoId,
          banco: data.banco?.trim() || undefined,
          agencia: data.agencia?.trim() || undefined,
          conta: data.conta?.trim() || undefined,
          tipoConta: data.tipoConta,
          operacao: data.operacao?.trim() || undefined,
          chavePix: data.chavePix?.trim() || undefined,
          tipoChavePix: data.tipoChavePix,
        };

    upsertGlobalFavorecidosCatalog([createdFav]);

    return { success: true, data: resJson, favorecido: createdFav };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Erro de conexão ao cadastrar favorecido na Superlógica.',
    };
  }
}

/**
 * Automatically resolves an existing favorecido ID or registers a new supplier in Superlógica
 * to ensure all expenses pass the required ID_CONTATO_CON / ID_FAVORECIDO_CON.
 */
export async function resolveOrCreateFavorecidoId(
  accessToken: string,
  idCondominio: string,
  nomeFornecedor: string,
  formaPagamentoId: string = '0',
  knownFavorecidos?: FavorecidoItem[],
  cpfCnpj?: string
): Promise<string> {
  const cleanName = String(nomeFornecedor || '').trim();
  if (!cleanName) return knownFavorecidos?.[0]?.id && !isTempLocalFavorecidoId(knownFavorecidos[0].id) ? String(knownFavorecidos[0].id) : '1';

  const normFornecedor = cleanName.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const explicitCnpjDigits = String(cpfCnpj || '').replace(/\D/g, '');
  const extractedCnpj = explicitCnpjDigits.length >= 8 ? explicitCnpjDigits : cleanName.replace(/\D/g, '');

  // 1. Check knownFavorecidos if provided (prioridade absoluta para correspondência exata de CPF/CNPJ)
  if (knownFavorecidos && knownFavorecidos.length > 0) {
    if (explicitCnpjDigits.length >= 8) {
      const exactCnpjMatch = knownFavorecidos.find((f) => {
        if (isTempLocalFavorecidoId(f.id)) return false;
        const fCpf = (f.cpfCnpj || '').replace(/\D/g, '');
        return !!fCpf && fCpf === explicitCnpjDigits;
      });
      if (exactCnpjMatch && exactCnpjMatch.id) {
        return String(exactCnpjMatch.id);
      }
    }

    const matched = knownFavorecidos.find((f) => {
      if (isTempLocalFavorecidoId(f.id)) return false;
      const fNomeNorm = f.nome.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
      const fFantasiaNorm = (f.fantasia || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
      const fCpf = (f.cpfCnpj || '').replace(/\D/g, '');
      return (
        fNomeNorm === normFornecedor ||
        fFantasiaNorm === normFornecedor ||
        (fCpf && extractedCnpj && (fCpf === extractedCnpj || fCpf.includes(extractedCnpj) || extractedCnpj.includes(fCpf))) ||
        (normFornecedor.length >= 4 && (fNomeNorm.includes(normFornecedor) || normFornecedor.includes(fNomeNorm)))
      );
    });
    if (matched && matched.id && !isTempLocalFavorecidoId(matched.id)) {
      return String(matched.id);
    }
  }

  // 2. Search Superlógica API for this supplier (se temos CNPJ explícito, priorizar correspondência exata de CNPJ)
  try {
    const searchRes = await fetchFavorecidos(accessToken, idCondominio, {
      search: extractedCnpj.length >= 8 ? extractedCnpj : cleanName,
      forceRefresh: true,
    });
    const list = searchRes.favorecidos || [];

    if (explicitCnpjDigits.length >= 8) {
      const exactCnpjMatch = list.find((f) => {
        if (isTempLocalFavorecidoId(f.id)) return false;
        const fCpf = (f.cpfCnpj || '').replace(/\D/g, '');
        return !!fCpf && fCpf === explicitCnpjDigits;
      });
      if (exactCnpjMatch && exactCnpjMatch.id) {
        return String(exactCnpjMatch.id);
      }
      // Se a busca pelo CNPJ não retornou na primeira chamada, tenta buscar pelo nome e filtrar exatamente pelo CNPJ
      const byNameRes = await fetchFavorecidos(accessToken, idCondominio, {
        search: cleanName,
        itensPorPagina: 100,
        forceRefresh: true,
      });
      const exactCnpjByName = (byNameRes.favorecidos || []).find((f) => {
        if (isTempLocalFavorecidoId(f.id)) return false;
        const fCpf = (f.cpfCnpj || '').replace(/\D/g, '');
        return !!fCpf && fCpf === explicitCnpjDigits;
      });
      if (exactCnpjByName && exactCnpjByName.id) {
        return String(exactCnpjByName.id);
      }
    }

    const matched = list.find((f) => {
      if (isTempLocalFavorecidoId(f.id)) return false;
      const fNomeNorm = f.nome.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
      const fCpf = (f.cpfCnpj || '').replace(/\D/g, '');
      return (
        fNomeNorm === normFornecedor ||
        (fCpf && extractedCnpj && (fCpf === extractedCnpj || fCpf.includes(extractedCnpj))) ||
        (normFornecedor.length >= 4 && fNomeNorm.includes(normFornecedor))
      );
    });

    if (matched && matched.id && !isTempLocalFavorecidoId(matched.id)) {
      return String(matched.id);
    }
    const firstValid = list.find((f) => !isTempLocalFavorecidoId(f.id));
    if (firstValid) {
      return String(firstValid.id);
    }
  } catch (err) {
    console.warn('[resolveOrCreateFavorecidoId] Falha ao pesquisar favorecido:', err);
  }

  // 3. If still not found, automatically register supplier in Superlógica
  try {
    const cadRes = await cadastrarFavorecido(accessToken, {
      idCondominio: idCondominio || '80',
      nome: cleanName.split('(')[0].trim() || cleanName,
      fantasia: cleanName,
      cpfCnpj: extractedCnpj.length >= 11 ? extractedCnpj : undefined,
      tipoContato: '0',
      formaPagamentoId: formaPagamentoId || '0',
    });

    if (cadRes.success && cadRes.favorecido?.id && !isTempLocalFavorecidoId(cadRes.favorecido.id)) {
      return String(cadRes.favorecido.id);
    }

    const reSearch = await fetchFavorecidos(accessToken, idCondominio, {
      search: extractedCnpj.length >= 8 ? extractedCnpj : cleanName,
      forceRefresh: true,
    });
    const reMatched = (reSearch.favorecidos || []).find((f) => {
      if (isTempLocalFavorecidoId(f.id)) return false;
      const fNomeNorm = f.nome.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
      return fNomeNorm === normFornecedor || fNomeNorm.includes(normFornecedor) || normFornecedor.includes(fNomeNorm);
    });
    if (reMatched && reMatched.id && !isTempLocalFavorecidoId(reMatched.id)) {
      return String(reMatched.id);
    }
    const firstReValid = (reSearch.favorecidos || []).find((f) => !isTempLocalFavorecidoId(f.id));
    if (firstReValid) {
      return String(firstReValid.id);
    }
  } catch (cadErr) {
    console.warn('[resolveOrCreateFavorecidoId] Falha ao cadastrar favorecido:', cadErr);
  }

  const fallbackValid = knownFavorecidos?.find((f) => !isTempLocalFavorecidoId(f.id));
  if (fallbackValid) {
    return String(fallbackValid.id);
  }
  return '1';
}

export async function editarFavorecido(
  accessToken: string,
  data: FavorecidoFormData | (Partial<FavorecidoItem> & Record<string, any>)
): Promise<{ success: boolean; data?: any; error?: string; favorecido?: FavorecidoItem }> {
  const baseUrl = getEdgeFunctionUrl();

  const idContato = (data as any).idContato || (data as any).id;
  if (!idContato || isTempLocalFavorecidoId(idContato)) {
    return { success: false, error: 'ID_CONTATO_CON válido é obrigatório para edição do favorecido.' };
  }

  const payload: Record<string, any> = {
    acao: 'editar_favorecido',
    ID_CONTATO_CON: String(idContato),
    ID_CONDOMINIO_COND: data.idCondominio || '80',
    ST_NOME_CON: data.nome?.trim() || '',
    ST_FANTASIA_CON: data.fantasia?.trim() || '',
    ST_CPF_CON: data.cpfCnpj?.trim() || '',
    ST_INSCRICAOMUNICIPAL_CON: data.inscricaoMunicipal?.trim() || '',
    ST_RG_CON: data.rg?.trim() || '',
    ST_ORGAOEMISSOR_CON: data.orgaoEmissor?.trim() || '',
    ST_TELEFONE_CON: data.telefone?.trim() || '',
    ST_FAX_CON: data.celular?.trim() || '',
    ST_EMAIL_CON: data.email?.trim() || '',
    ST_CEP_CON: data.cep?.trim() || '',
    ST_ENDERECO_CON: data.endereco?.trim() || '',
    ST_NUMEROENDERECO_CON: data.numero?.trim() || '',
    ST_COMPLEMENTO_CON: data.complemento?.trim() || '',
    ST_BAIRRO_CON: data.bairro?.trim() || '',
    ST_CIDADE_CON: data.cidade?.trim() || '',
    ST_ESTADO_CON: data.estado?.trim() || '',
    ST_INSS_CON: data.inss?.trim() || '',
    ID_TIPOCONTATO_TCON: data.tipoContato !== undefined ? String(data.tipoContato) : '0',
    ID_FORMA_PAG: data.formaPagamentoId !== undefined ? String(data.formaPagamentoId) : '',
    ST_AGENCIA_CON: data.agencia?.trim() || '',
    ST_BANCO_CON: data.banco?.trim() || '',
    ST_CONTABANCARIA_CON: data.conta?.trim() || '',
    FL_TIPOCONTA_CON: data.tipoConta !== undefined ? String(data.tipoConta) : '',
    ST_OPERACAO_CON: data.operacao?.trim() || '',
  };

  if (data.chavePix) {
    payload['FAVORECIDO_PIX[0][FL_TIPOCHAVE_PIX]'] = data.tipoChavePix !== undefined ? String(data.tipoChavePix) : '1';
    payload['FAVORECIDO_PIX[0][ST_CHAVE_PIX]'] = data.chavePix.trim();
  }

  const updatedFav: FavorecidoItem = {
    id: String(idContato),
    idCondominio: data.idCondominio,
    nome: data.nome?.trim() || '',
    fantasia: data.fantasia?.trim() || undefined,
    cpfCnpj: data.cpfCnpj?.trim() || undefined,
    rg: data.rg?.trim() || undefined,
    orgaoEmissor: data.orgaoEmissor?.trim() || undefined,
    inscricaoMunicipal: data.inscricaoMunicipal?.trim() || undefined,
    inss: data.inss?.trim() || undefined,
    telefone: data.telefone?.trim() || undefined,
    celular: data.celular?.trim() || undefined,
    email: data.email?.trim() || undefined,
    cep: data.cep?.trim() || undefined,
    endereco: data.endereco?.trim() || undefined,
    numero: data.numero?.trim() || undefined,
    complemento: data.complemento?.trim() || undefined,
    bairro: data.bairro?.trim() || undefined,
    cidade: data.cidade?.trim() || undefined,
    estado: data.estado?.trim() || undefined,
    tipoContato: data.tipoContato || '0',
    formaPagamentoId: data.formaPagamentoId,
    banco: data.banco?.trim() || undefined,
    agencia: data.agencia?.trim() || undefined,
    conta: data.conta?.trim() || undefined,
    tipoConta: data.tipoConta,
    operacao: data.operacao?.trim() || undefined,
    chavePix: data.chavePix?.trim() || undefined,
    tipoChavePix: data.tipoChavePix,
  };

  try {
    const res = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: DEFAULT_SUPABASE_ANON_KEY,
        Authorization: `Bearer ${accessToken || DEFAULT_SUPABASE_ANON_KEY}`,
      },
      body: JSON.stringify(payload),
    });

    const rawText = await res.text().catch(() => '');
    let resJson: any = {};
    if (rawText.trim()) {
      try {
        resJson = JSON.parse(rawText);
      } catch {
        resJson = { rawText: rawText.trim() };
      }
    }
    const slError = extractSuperlogicaStatusError(resJson);

    if (res.ok && !slError) {
      removeLocalFavorecido();
      globalFavorecidosCatalogTimestamp = 0;
      clearFavorecidosSearchCache();
      upsertGlobalFavorecidosCatalog([updatedFav]);
      return { success: true, data: resJson, favorecido: updatedFav };
    } else {
      const msg =
        slError ||
        resJson?.msg ||
        resJson?.message ||
        resJson?.error ||
        (typeof resJson?.rawText === 'string' && resJson.rawText.length > 0
          ? resJson.rawText.slice(0, 200)
          : `Erro HTTP ${res.status} ao editar favorecido na Superlógica`);
      return { success: false, error: msg, data: resJson };
    }
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Erro de conexão ao editar favorecido na Superlógica.',
    };
  }
}

/**
 * Converte a resposta da API Superlógica para ImpostoItem[]
 */
export function parseImpostosResponse(data: any): ImpostoItem[] {
  if (!data) return [];
  const list = Array.isArray(data)
    ? data
    : data.data && Array.isArray(data.data)
    ? data.data
    : data.impostos && Array.isArray(data.impostos)
    ? data.impostos
    : [];

  const result: ImpostoItem[] = [];

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const id = String(
      item.ID_RV2_COD_IMP ||
        item.id_rv2_cod_imp ||
        item.ID_IMPOSTO_IMP ||
        item.id_imposto ||
        item.ID_IMPOSTO ||
        item.id ||
        ''
    ).trim();

    const nome = String(
      item.ST_RV2_NOME_IMP ||
        item.st_rv2_nome_imp ||
        item.ST_NOME_IMP ||
        item.st_nome_imp ||
        item.nome ||
        item.descricao ||
        item.label ||
        ''
    ).trim();

    if (!id && !nome) continue;

    const aliquotaRaw =
      item.nm_rv2_aliquota_imp ??
      item.NM_RV2_ALIQUOTA_IMP ??
      item.NM_RV2_ALIQUOTA_CIMP ??
      item.nm_rv2_aliquota_cimp ??
      item.aliquota ??
      item.VL_ALIQUOTA_IMP ??
      item.taxa;
    const aliquota = aliquotaRaw !== undefined ? parseFloat(String(aliquotaRaw).replace(',', '.')) : undefined;

    result.push({
      id: id || String(result.length + 1),
      nome: nome || `Imposto ${id}`,
      aliquota: isNaN(aliquota as number) ? undefined : aliquota,
      raw: item,
    });
  }

  // Se a API não retornou dados, lista canônica com os IDs oficiais da Superlógica (RV2)
  if (result.length === 0) {
    return [
      { id: '2', nome: 'ISS', aliquota: 5 },
      { id: '3', nome: 'PIS/COFINS/CSLL', aliquota: 4.65 },
      { id: '1', nome: 'INSS', aliquota: 11 },
      { id: '5', nome: 'IRRF', aliquota: 1.5 },
    ];
  }

  return result;
}

/**
 * Busca a lista de impostos da Superlógica (GET /impostos)
 */
export async function fetchImpostos(
  accessToken: string,
  options?: { search?: string; forceRefresh?: boolean }
): Promise<{ impostos: ImpostoItem[]; error?: string }> {
  const cacheKey = `impostos_${options?.search || 'all'}`;
  if (!options?.forceRefresh) {
    const cached = getCached<ImpostoItem[]>(cacheKey);
    if (cached && cached.length > 0) {
      return { impostos: cached };
    }
  }

  const baseUrl = getEdgeFunctionUrl();
  const headers = {
    'Content-Type': 'application/json',
    apikey: DEFAULT_SUPABASE_ANON_KEY,
    Authorization: `Bearer ${accessToken || DEFAULT_SUPABASE_ANON_KEY}`,
  };

  try {
    const params = new URLSearchParams({ acao: 'impostos' });
    if (options?.search) params.set('pesquisa', options.search);

    const res = await fetch(`${baseUrl}?${params.toString()}`, { method: 'GET', headers });
    if (res.ok) {
      const json = await res.json();
      const impostos = parseImpostosResponse(json);
      if (impostos.length > 0) {
        setCached(cacheKey, impostos);
      }
      return { impostos };
    }
  } catch (err: any) {
    console.warn('[Superlógica Impostos] Erro ao buscar impostos:', err);
  }

  const fallbackList: ImpostoItem[] = [
    { id: '2', nome: 'ISS', aliquota: 5 },
    { id: '3', nome: 'PIS/COFINS/CSLL', aliquota: 4.65 },
    { id: '1', nome: 'INSS', aliquota: 11 },
    { id: '5', nome: 'IRRF', aliquota: 1.5 },
  ];
  return { impostos: fallbackList };
}

// ============================================================================
// GESTÃO ORGÂNICA E SEGURA DE PARCELAS (MODO PARCELA / UNIFICAÇÃO / INCLUSÃO)
// ============================================================================

function formatIsoToSlMMDDYYYY(isoDate?: string): string {
  const iso = parseClosingOrApiDateToIso(isoDate);
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${m}/${d}/${y}`;
}

function parseSuperlogicaMutationResponse(
  resOk: boolean,
  status: number,
  text: string
): { ok: boolean; data: any; error?: string } {
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }

  if (!resOk) {
    const errMsg = Array.isArray(data)
      ? data.find((d: any) => d?.msg || d?.error)?.msg || data.find((d: any) => d?.error)?.error
      : data?.msg || data?.error || data?.description;
    return { ok: false, data, error: errMsg || `Erro HTTP ${status}` };
  }

  if (Array.isArray(data)) {
    const errorItem = data.find(
      (item: any) =>
        item &&
        item.status &&
        (String(item.status).startsWith('4') || String(item.status).startsWith('5'))
    );
    if (errorItem) {
      return {
        ok: false,
        data,
        error: errorItem.msg || errorItem.error || `Superlógica [${errorItem.status}]`,
      };
    }
  } else if (
    data &&
    data.status &&
    (String(data.status).startsWith('4') || String(data.status).startsWith('5'))
  ) {
    return {
      ok: false,
      data,
      error: data.msg || data.error || data.description || `Superlógica [${data.status}]`,
    };
  }

  return { ok: true, data };
}

export interface ParcelaMutationResult {
  success: boolean;
  despesa?: DespesaItem;
  parcelas?: DespesaParcelaResumo[];
  error?: string;
}

/**
 * Edita pontualmente UMA única parcela em aberto (Modo Parcela — ID_PARCELA_PDES na raiz).
 * - Valida ao vivo na API Superlógica que a parcela não foi liquidada e não pertence a mês fechado.
 * - Não altera DT_DESPESA_DES, não envia RETENCOES e não altera complemento/histórico da despesa.
 */
export async function updateParcelaIndividual(
  accessToken: string,
  params: {
    idCondominio: string;
    idDespesa: string;
    idParcela: string;
    vencimento: string; // YYYY-MM-DD
    valor: number;
    formaPagamento?: string;
    idContaBancaria?: string;
    codigoBarras?: string;
    remessaStatusMap?: Map<string, string>;
  }
): Promise<ParcelaMutationResult> {
  const cleanCondoId = String(params.idCondominio || '').trim();
  const cleanDespId = cleanParcelaNumericId(params.idDespesa);
  const cleanParcId = cleanParcelaNumericId(params.idParcela);

  if (!cleanCondoId || !cleanDespId || !cleanParcId) {
    return { success: false, error: 'Identificadores da despesa ou parcela inválidos.' };
  }

  // Leitura viva antes de gravar: evita agir sobre dados obsoletos (ex.: parcela liquidada em outra aba)
  const [closingDateIso, liveDet] = await Promise.all([
    resolveCondominioClosingDateIso(accessToken, cleanCondoId),
    fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId, cleanParcId),
  ]);

  if (liveDet.error || !liveDet.parcelas || liveDet.parcelas.length === 0) {
    return {
      success: false,
      error: liveDet.error || 'Não foi possível validar o estado atual das parcelas na Superlógica.',
    };
  }

  const liveParcela = liveDet.parcelas.find(
    (p) => cleanParcelaNumericId(p.idParcela) === cleanParcId
  );
  if (!liveParcela) {
    return {
      success: false,
      error: `Parcela #${cleanParcId} não localizada na série atual da Superlógica.`,
    };
  }

  const editBlock = validateParcelaIndividualEdit(
    liveParcela,
    { vencimento: params.vencimento, valor: params.valor },
    closingDateIso,
    params.remessaStatusMap
  );
  if (editBlock) {
    return { success: false, error: editBlock };
  }

  const dtVencFormatted = formatIsoToSlMMDDYYYY(params.vencimento);
  const valorRounded = roundMoney2(params.valor);

  const payload: Record<string, any> = {
    acao: 'despesas/index',
    ID_CONDOMINIO_COND: cleanCondoId,
    ID_PARCELA_PDES: cleanParcId,
    DT_VENCIMENTO_PDES: dtVencFormatted,
    VL_VALOR_PDES: valorRounded.toFixed(2),
    ID_FORMA_PAG: String(params.formaPagamento ?? liveParcela.formaPagamento ?? '0'),
    _guardScope: 'parcela',
    _guardDespesaId: cleanDespId,
    _guardOriginalVencimento: parseClosingOrApiDateToIso(liveParcela.vencimento),
  };

  // Preserva eventuais juros e multas por atraso já existentes na parcela em aberto
  if ((liveParcela.valorJuros ?? 0) > 0) {
    payload.VL_JUROS_PDES = roundMoney2(Number(liveParcela.valorJuros)).toFixed(2);
  }
  if ((liveParcela.valorMulta ?? 0) > 0) {
    payload.VL_MULTA_PDES = roundMoney2(Number(liveParcela.valorMulta)).toFixed(2);
  }
  if ((liveParcela.valorDesconto ?? 0) > 0) {
    payload.VL_DESCONTO_PDES = roundMoney2(Number(liveParcela.valorDesconto)).toFixed(2);
  }

  if (params.idContaBancaria && params.idContaBancaria.trim()) {
    payload.ID_CONTABANCO_CB = params.idContaBancaria.trim();
  }
  if (params.codigoBarras !== undefined) {
    payload.ST_CODIGOBARRAS_PDES = params.codigoBarras.trim();
  }

  const baseUrl = getEdgeFunctionUrl();
  clearSuperlogicaCache();

  try {
    const res = await fetch(baseUrl, {
      method: 'PUT',
      headers: getSuperlogicaHeaders(accessToken),
      body: JSON.stringify(payload),
    });
    const text = await res.text();
    useDebugStore.getState().addLog({
      url: baseUrl,
      method: 'PUT',
      requestBody: payload,
      responseStatus: res.status,
      responseBody: text,
    });

    const parsed = parseSuperlogicaMutationResponse(res.ok, res.status, text);
    if (!parsed.ok) {
      return { success: false, error: parsed.error };
    }

    clearSuperlogicaCache();
    const refreshed = await fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId, cleanParcId);
    return {
      success: true,
      despesa: refreshed.despesa,
      parcelas: sortParcelasChronologically(refreshed.parcelas || []),
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Erro de comunicação ao atualizar a parcela.' };
  }
}

/**
 * Exclui pontualmente UMA única parcela em aberto (PUT /despesas/delete enviando estritamente ID_PARCELA_PDES).
 * - Valida ao vivo que existem >= 2 parcelas e que o alvo não está liquidado nem em período fechado.
 * - Quando `recalcularParaValorLiquido` é informado (> 0), primeiro recalcula e grava o saldo nas demais
 *   parcelas em aberto (Update-Before-Delete) para respeitar o valor líquido da nota sem juros/multas de atraso.
 */
export async function deleteParcelaIndividual(
  accessToken: string,
  params: {
    idCondominio: string;
    idDespesa: string;
    idParcela: string;
    remessaStatusMap?: Map<string, string>;
    recalcularParaValorLiquido?: number;
  }
): Promise<ParcelaMutationResult> {
  const cleanCondoId = String(params.idCondominio || '').trim();
  const cleanDespId = cleanParcelaNumericId(params.idDespesa);
  const cleanParcId = cleanParcelaNumericId(params.idParcela);

  if (!cleanCondoId || !cleanDespId || !cleanParcId) {
    return { success: false, error: 'Identificadores inválidos para exclusão da parcela.' };
  }

  const [closingDateIso, liveDet] = await Promise.all([
    resolveCondominioClosingDateIso(accessToken, cleanCondoId),
    fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId, cleanParcId),
  ]);

  if (liveDet.error || !liveDet.parcelas || liveDet.parcelas.length === 0) {
    return {
      success: false,
      error: liveDet.error || 'Não foi possível verificar as parcelas atuais antes da exclusão.',
    };
  }

  const delBlock = validateParcelaDeletion(
    liveDet.parcelas,
    cleanParcId,
    closingDateIso,
    params.remessaStatusMap
  );
  if (delBlock) {
    return { success: false, error: delBlock };
  }

  // Update-Before-Delete: se solicitado recálculo pelo valor líquido da nota, atualiza primeiro as abertas restantes
  if (
    typeof params.recalcularParaValorLiquido === 'number' &&
    Number.isFinite(params.recalcularParaValorLiquido) &&
    params.recalcularParaValorLiquido > 0
  ) {
    const recalcPlan = computeOpenParcelasRecalculationPlan({
      allParcelas: liveDet.parcelas,
      targetNotaLiquida: params.recalcularParaValorLiquido,
      closingDateIso,
      remessaStatusMap: params.remessaStatusMap,
      excludeParcelaId: cleanParcId,
    });
    if (!recalcPlan.valid) {
      return {
        success: false,
        error: recalcPlan.error || 'Não foi possível redistribuir o valor líquido da nota nas parcelas em aberto.',
      };
    }

    for (const adj of recalcPlan.adjustments) {
      if (Math.abs(adj.delta) < 0.01) continue;
      const updRes = await updateParcelaIndividual(accessToken, {
        idCondominio: cleanCondoId,
        idDespesa: cleanDespId,
        idParcela: adj.idParcela,
        vencimento: adj.vencimento,
        valor: adj.newPrincipal,
        formaPagamento: adj.formaPagamento,
        idContaBancaria: adj.idContaBancaria,
        codigoBarras: adj.codigoBarras,
        remessaStatusMap: params.remessaStatusMap,
      });
      if (!updRes.success) {
        return {
          success: false,
          error: `Exclusão cancelada antes de remover a parcela: falha ao recalcular parcela #${adj.idParcela} (${updRes.error || 'erro na API'}).`,
        };
      }
    }
  }

  const targetParcela = liveDet.parcelas.find(
    (p) => cleanParcelaNumericId(p.idParcela) === cleanParcId
  );
  const refDateIso = parseClosingOrApiDateToIso(targetParcela?.dataLiquidacao);

  const payload: Record<string, any> = {
    acao: 'excluir_despesa',
    ID_PARCELA_PDES: cleanParcId,
    _guardScope: 'parcela',
    _guardCondoId: cleanCondoId,
    _guardDespesaId: cleanDespId,
  };
  if (refDateIso) {
    payload._guardRefDate = refDateIso;
  }

  const baseUrl = getEdgeFunctionUrl();
  clearSuperlogicaCache();

  try {
    const res = await fetch(baseUrl, {
      method: 'POST',
      headers: getSuperlogicaHeaders(accessToken),
      body: JSON.stringify(payload),
    });
    const text = await res.text();
    useDebugStore.getState().addLog({
      url: baseUrl,
      method: 'POST',
      requestBody: payload,
      responseStatus: res.status,
      responseBody: text,
    });

    const parsed = parseSuperlogicaMutationResponse(res.ok, res.status, text);
    if (!parsed.ok) {
      return { success: false, error: parsed.error };
    }

    clearSuperlogicaCache();
    const refreshed = await fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId);
    return {
      success: true,
      despesa: refreshed.despesa,
      parcelas: sortParcelasChronologically(refreshed.parcelas || []),
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Erro ao excluir a parcela na Superlógica.' };
  }
}

/**
 * Unifica / antecipa 2 ou mais parcelas em aberto em uma única parcela (ex.: quitação via Pix).
 * Sequência segura Update-Before-Delete:
 *   1. Leitura viva + validação completa de todas as parcelas selecionadas;
 *   2. Atualiza a parcela sobrevivente com valor consolidado, vencimento e forma de pagamento;
 *   3. Confirma via nova consulta à API que o valor/vencimento foram realmente persistidos;
 *   4. Somente após confirmação, exclui as parcelas absorvidas individualmente.
 * NUNCA altera complemento da despesa nem toca em parcelas liquidadas/fechadas.
 */
export async function unificarParcelasEmAberto(
  accessToken: string,
  params: {
    idCondominio: string;
    idDespesa: string;
    selectedParcelaIds: string[];
    vencimento: string; // YYYY-MM-DD
    valorFinal: number;
    formaPagamento: string;
    idContaBancaria?: string;
    codigoBarras?: string;
    remessaStatusMap?: Map<string, string>;
  }
): Promise<
  ParcelaMutationResult & {
    survivingParcelaId?: string;
    deletedParcelaIds?: string[];
  }
> {
  const cleanCondoId = String(params.idCondominio || '').trim();
  const cleanDespId = cleanParcelaNumericId(params.idDespesa);

  if (!cleanCondoId || !cleanDespId) {
    return { success: false, error: 'Identificadores inválidos para unificação.' };
  }

  // Etapa 1: Leitura viva e revalidação estrita
  const [closingDateIso, liveDet] = await Promise.all([
    resolveCondominioClosingDateIso(accessToken, cleanCondoId),
    fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId),
  ]);

  if (liveDet.error || !liveDet.parcelas || liveDet.parcelas.length < 2) {
    return {
      success: false,
      error: liveDet.error || 'A série precisa ter ao menos 2 parcelas para unificação.',
    };
  }

  const plan = buildMergeParcelasPreview(
    liveDet.parcelas,
    params.selectedParcelaIds,
    { vencimento: params.vencimento, valorFinal: params.valorFinal },
    closingDateIso,
    params.remessaStatusMap
  );
  if (!plan.valid || !plan.survivingParcela || plan.absorbedParcelas.length === 0) {
    return { success: false, error: plan.error || 'Plano de unificação inválido.' };
  }

  const survivingId = cleanParcelaNumericId(plan.survivingParcela.idParcela);
  const targetValor = roundMoney2(params.valorFinal);
  const targetVencIso = parseClosingOrApiDateToIso(params.vencimento);

  // Etapa 2: Atualizar a parcela sobrevivente PRIMEIRO (Update-Before-Delete)
  const updateRes = await updateParcelaIndividual(accessToken, {
    idCondominio: cleanCondoId,
    idDespesa: cleanDespId,
    idParcela: survivingId,
    vencimento: targetVencIso,
    valor: targetValor,
    formaPagamento: params.formaPagamento,
    idContaBancaria: params.idContaBancaria,
    codigoBarras: params.codigoBarras,
    remessaStatusMap: params.remessaStatusMap,
  });

  if (!updateRes.success) {
    return {
      success: false,
      error: `Unificação cancelada antes de excluir qualquer parcela: ${updateRes.error || 'falha ao atualizar parcela principal.'}`,
    };
  }

  // Etapa 3: Confirmação pós-gravação na API antes de remover as parcelas absorvidas
  const verifyDet = await fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId, survivingId);
  const verifiedSurviving = (verifyDet.parcelas || []).find(
    (p) => cleanParcelaNumericId(p.idParcela) === survivingId
  );
  const verifiedVal = roundMoney2(
    Number(verifiedSurviving?.valor ?? verifiedSurviving?.valorOriginal ?? 0)
  );
  const verifiedVenc = parseClosingOrApiDateToIso(verifiedSurviving?.vencimento);

  if (
    !verifiedSurviving ||
    Math.abs(verifiedVal - targetValor) > 0.02 ||
    (targetVencIso && verifiedVenc && verifiedVenc !== targetVencIso)
  ) {
    return {
      success: false,
      despesa: verifyDet.despesa,
      parcelas: sortParcelasChronologically(verifyDet.parcelas || []),
      error:
        'A Superlógica não confirmou o novo valor/vencimento na parcela consolidada. Nenhuma parcela foi excluída por segurança.',
    };
  }

  // Etapa 4: Excluir as parcelas absorvidas (somente após confirmação da Etapa 3)
  const deletedIds: string[] = [];
  for (const abs of plan.absorbedParcelas) {
    const absId = cleanParcelaNumericId(abs.idParcela);
    const delRes = await deleteParcelaIndividual(accessToken, {
      idCondominio: cleanCondoId,
      idDespesa: cleanDespId,
      idParcela: absId,
      remessaStatusMap: params.remessaStatusMap,
    });
    if (!delRes.success) {
      const partialDet = await fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId, survivingId);
      return {
        success: false,
        survivingParcelaId: survivingId,
        deletedParcelaIds: deletedIds,
        despesa: partialDet.despesa,
        parcelas: sortParcelasChronologically(partialDet.parcelas || []),
        error: `A parcela consolidada #${survivingId} foi atualizada, mas ocorreu erro ao excluir a parcela #${absId}: ${delRes.error || 'erro desconhecido'}. Recarregamos a lista real para você concluir.`,
      };
    }
    deletedIds.push(absId);
  }

  clearSuperlogicaCache();
  const finalDet = await fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId, survivingId);
  return {
    success: true,
    survivingParcelaId: survivingId,
    deletedParcelaIds: deletedIds,
    despesa: finalDet.despesa,
    parcelas: sortParcelasChronologically(finalDet.parcelas || []),
  };
}

/**
 * Inclui uma nova parcela em aberto na despesa:
 * - Cenário A (série totalmente aberta e sem emissão em mês fechado): adiciona in-place via PUT despesas/index
 *   com DESPESA_PARCELA[] + reconciliação proporcional de APROPRIACAO[] (sem tocar em RETENCOES nem complemento).
 * - Cenário B (série com parcela liquidada/fechada ou emissão em mês fechado): cria lançamento complementar vinculado
 *   em mês aberto via POST /despesas, preservando 100% do histórico fechado/liquidado.
 * - Quando `recalcularParaValorLiquido` é informado (> 0), recalcula automaticamente as demais parcelas em aberto
 *   para manter a soma principal igual ao valor líquido da nota (excluindo multas e juros por atraso).
 */
export async function adicionarParcelaDespesa(
  accessToken: string,
  params: {
    despesa: DespesaItem;
    vencimento: string; // YYYY-MM-DD
    valor: number;
    formaPagamento?: string;
    idContaBancaria?: string;
    codigoBarras?: string;
    recalcularParaValorLiquido?: number;
    remessaStatusMap?: Map<string, string>;
  }
): Promise<
  ParcelaMutationResult & {
    mode?: 'serie' | 'complementar';
    createdIdDespesa?: string;
  }
> {
  const { despesa } = params;
  const cleanCondoId = String(despesa.idCondominio || '').trim();
  const cleanDespId = cleanParcelaNumericId(despesa.idDespesa || despesa.id);

  if (!cleanCondoId || !cleanDespId) {
    return { success: false, error: 'Identificadores inválidos para inclusão de parcela.' };
  }
  if (!Number.isFinite(params.valor) || params.valor <= 0) {
    return { success: false, error: 'Informe um valor válido maior que zero para a nova parcela.' };
  }

  const vencIso = parseClosingOrApiDateToIso(params.vencimento);
  if (!vencIso) {
    return { success: false, error: 'Informe uma data de vencimento válida para a nova parcela.' };
  }

  const [closingDateIso, liveDet] = await Promise.all([
    resolveCondominioClosingDateIso(accessToken, cleanCondoId),
    fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId),
  ]);

  const liveDespesa = liveDet.despesa || despesa;
  const liveParcelas = sortParcelasChronologically(
    liveDet.parcelas && liveDet.parcelas.length > 0
      ? liveDet.parcelas
      : despesa.parcelas || []
  );

  const newValor = roundMoney2(params.valor);
  const newFormaPag = String(params.formaPagamento ?? liveDespesa.formaPagamento ?? '0');

  // Se solicitado recálculo para manter o valor líquido da nota, valida e calcula ajustes das parcelas abertas existentes
  const recalcMap = new Map<string, number>();
  let recalcAdjustments: Array<{
    idParcela: string;
    vencimento: string;
    newPrincipal: number;
    delta: number;
    formaPagamento?: string;
    idContaBancaria?: string;
    codigoBarras?: string;
  }> = [];

  if (
    typeof params.recalcularParaValorLiquido === 'number' &&
    Number.isFinite(params.recalcularParaValorLiquido) &&
    params.recalcularParaValorLiquido > 0
  ) {
    const plan = computeOpenParcelasRecalculationPlan({
      allParcelas: liveParcelas,
      targetNotaLiquida: params.recalcularParaValorLiquido,
      closingDateIso,
      remessaStatusMap: params.remessaStatusMap,
      includeNewParcela: true,
      newParcelaFixedValue: newValor,
    });
    if (!plan.valid) {
      return {
        success: false,
        error: plan.error || 'Não foi possível recalcular as parcelas em aberto mantendo o valor líquido da nota.',
      };
    }
    recalcAdjustments = plan.adjustments;
    for (const adj of plan.adjustments) {
      recalcMap.set(adj.idParcela, adj.newPrincipal);
    }
  }

  // Confere se alguma parcela viva viola bloqueio para inclusão in-place
  const inPlaceEval = evaluateInPlaceParcelaAddition(liveDespesa, liveParcelas, closingDateIso);

  if (inPlaceEval.inPlaceAllowed && liveParcelas.length > 0) {
    // Cenário A: Inclusão nativa in-place no mesmo ID_DESPESA_DES (com valores já recalculados em 1 chamada atômica)
    const allParcelasDraft: Array<{
      idParcela?: string;
      vencimentoIso: string;
      valor: number;
      formaPagamento: string;
      idContaBancaria?: string;
      codigoBarras?: string;
    }> = [
      ...liveParcelas.map((p) => {
        const cleanId = cleanParcelaNumericId(p.idParcela) || undefined;
        const recalculatedVal = cleanId && recalcMap.has(cleanId)
          ? recalcMap.get(cleanId)!
          : getParcelaPrincipalSemEncargos(p);
        return {
          idParcela: cleanId,
          vencimentoIso: parseClosingOrApiDateToIso(p.vencimento) || vencIso,
          valor: roundMoney2(Math.max(0.01, recalculatedVal)),
          formaPagamento: String(p.formaPagamento ?? liveDespesa.formaPagamento ?? '0'),
          idContaBancaria: p.idContaBancaria || liveDespesa.idContaBancaria,
          codigoBarras: p.codigoBarras,
        };
      }),
      {
        vencimentoIso: vencIso,
        valor: newValor,
        formaPagamento: newFormaPag,
        idContaBancaria: params.idContaBancaria || liveDespesa.idContaBancaria,
        codigoBarras: params.codigoBarras?.trim() || undefined,
      },
    ].sort((a, b) => a.vencimentoIso.localeCompare(b.vencimentoIso));

    const totalSum = roundMoney2(
      allParcelasDraft.reduce((acc, item) => acc + item.valor, 0)
    );

    const despesaParcelaPayload = allParcelasDraft.map((item) => {
      const obj: Record<string, string> = {
        DT_VENCIMENTO_PDES: formatIsoToSlMMDDYYYY(item.vencimentoIso),
        VL_VALOR_PDES: item.valor.toFixed(2),
        ID_FORMA_PAG: item.formaPagamento,
      };
      if (item.idParcela) obj.ID_PARCELA_PDES = item.idParcela;
      if (item.idContaBancaria) obj.ID_CONTABANCO_CB = String(item.idContaBancaria);
      if (item.codigoBarras) obj.ST_CODIGOBARRAS_PDES = item.codigoBarras;
      return obj;
    });

    // Reconcilia APROPRIACAO[] com soma idêntica ao total da série, preservando complementos existentes intactos
    const existingNormalApro = (liveDespesa.apropriacoes || []).filter(
      (a) => !a.especial && a.contaContabil
    );
    let syncApro: Record<string, string>[] = [];
    if (existingNormalApro.length > 0) {
      const rawSum = existingNormalApro.reduce(
        (acc, a) => acc + Math.max(0, Number(a.valor || 0)),
        0
      );
      let running = 0;
      syncApro = existingNormalApro.map((ap, idx) => {
        const val =
          idx === existingNormalApro.length - 1
            ? roundMoney2(Math.max(0, totalSum - running))
            : rawSum > 0
              ? roundMoney2((Math.max(0, Number(ap.valor || 0)) / rawSum) * totalSum)
              : roundMoney2(totalSum / existingNormalApro.length);
        running = roundMoney2(running + val);
        const gs = resolveGrupoSaldo(
          ap.idGrupoSaldo || ap.grupoSaldo || liveDespesa.idGrupoSaldo || liveDespesa.grupoSaldo
        );
        const row: Record<string, string> = {
          ST_CONTA_CONT: ap.contaContabil,
          ST_DESCRICAO_CONT: `${ap.contaContabil} ${ap.descricaoConta || ''}`.trim(),
          ST_COMPLEMENTO_APRO: ap.complemento ?? liveDespesa.complemento ?? '',
          VL_VALOR_PDES: val.toFixed(2),
          ID_GRUPOSALDO_GS: gs.id,
          ST_NOMEGRUPOSALDO_GS: gs.nome,
        };
        if (ap.id) row.ID_APROPRIACAO_APRO = String(ap.id);
        return row;
      });
    } else {
      const gs = resolveGrupoSaldo(liveDespesa.idGrupoSaldo || liveDespesa.grupoSaldo);
      syncApro = [
        {
          ST_CONTA_CONT: liveDespesa.contaContabil,
          ST_DESCRICAO_CONT: `${liveDespesa.contaContabil} ${liveDespesa.descricaoConta || ''}`.trim(),
          ST_COMPLEMENTO_APRO: liveDespesa.complemento ?? '',
          VL_VALOR_PDES: totalSum.toFixed(2),
          ID_GRUPOSALDO_GS: gs.id,
          ST_NOMEGRUPOSALDO_GS: gs.nome,
        },
      ];
    }

    const flRecStr = mapTipoRecorrenciaToFlRec(liveDespesa.recorrente, liveDespesa.flRecorrente, true);
    const dtDespIso =
      parseClosingOrApiDateToIso(liveDespesa.dataDespesa) ||
      parseClosingOrApiDateToIso(liveDespesa.vencimento) ||
      vencIso;

    const putPayload: Record<string, any> = {
      acao: 'despesas/index',
      ID_CONDOMINIO_COND: cleanCondoId,
      ID_DESPESA_DES: cleanDespId,
      ID_PLANOCONTA_PLC: liveDespesa.contaContabil,
      ST_NOME_CON: liveDespesa.fornecedor,
      DT_DESPESA_DES: formatIsoToSlMMDDYYYY(dtDespIso),
      ID_FORMA_PAG: String(liveDespesa.formaPagamento ?? '0'),
      FL_RECORRENTE_DES: flRecStr,
      FL_RECORRENTEMANUAL_DES: '1',
      DESPESA_PARCELA: despesaParcelaPayload,
      APROPRIACAO: syncApro,
    };
    if (liveDespesa.idContato) putPayload.ID_CONTATO_CON = String(liveDespesa.idContato);
    if (liveDespesa.nomeRecebedor) putPayload.ST_NOMERECEBEDOR_FAV = liveDespesa.nomeRecebedor;
    if (liveDespesa.tipoDocumento) putPayload.ID_TIPO_DOC = String(liveDespesa.tipoDocumento);
    if (liveDespesa.numeroDocumento) putPayload.ST_DOCUMENTO_DES = liveDespesa.numeroDocumento;
    if (liveDespesa.serieNota) putPayload.ST_SERIENOTA_DES = liveDespesa.serieNota;
    if (liveDespesa.idContaBancaria) putPayload.ID_CONTABANCO_CB = String(liveDespesa.idContaBancaria);

    const baseUrl = getEdgeFunctionUrl();
    clearSuperlogicaCache();

    try {
      const res = await fetch(baseUrl, {
        method: 'PUT',
        headers: getSuperlogicaHeaders(accessToken),
        body: JSON.stringify(putPayload),
      });
      const text = await res.text();
      useDebugStore.getState().addLog({
        url: baseUrl,
        method: 'PUT',
        requestBody: putPayload,
        responseStatus: res.status,
        responseBody: text,
      });

      const parsed = parseSuperlogicaMutationResponse(res.ok, res.status, text);
      if (parsed.ok) {
        clearSuperlogicaCache();
        const verify = await fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId);
        const verifiedParcelas = sortParcelasChronologically(verify.parcelas || []);
        if (verifiedParcelas.length > liveParcelas.length) {
          return {
            success: true,
            mode: 'serie',
            despesa: verify.despesa,
            parcelas: verifiedParcelas,
          };
        }
      }
    } catch {
      // fallback seguro abaixo apenas se a inclusão in-place falhar
    }
  }

  // Cenário B: Antes de criar o lançamento complementar, atualiza as parcelas abertas existentes se houve recálculo
  for (const adj of recalcAdjustments) {
    if (Math.abs(adj.delta) < 0.01) continue;
    const updRes = await updateParcelaIndividual(accessToken, {
      idCondominio: cleanCondoId,
      idDespesa: cleanDespId,
      idParcela: adj.idParcela,
      vencimento: adj.vencimento,
      valor: adj.newPrincipal,
      formaPagamento: adj.formaPagamento,
      idContaBancaria: adj.idContaBancaria,
      codigoBarras: adj.codigoBarras,
      remessaStatusMap: params.remessaStatusMap,
    });
    if (!updRes.success) {
      return {
        success: false,
        error: `Inclusão cancelada: falha ao recalcular parcela aberta #${adj.idParcela} (${updRes.error || 'erro na API'}).`,
      };
    }
  }

  const gs = resolveGrupoSaldo(liveDespesa.idGrupoSaldo || liveDespesa.grupoSaldo);
  const flRecStr = mapTipoRecorrenciaToFlRec(liveDespesa.recorrente, liveDespesa.flRecorrente, true);
  const compPayload: SubmitDespesaInput = {
    ID_CONDOMINIO_COND: cleanCondoId,
    ID_PLANODECONTAS_PLC: liveDespesa.contaContabil,
    ST_CONTA_CONT: liveDespesa.contaContabil,
    ST_DESCRICAO_CONT: liveDespesa.descricaoConta || liveDespesa.contaContabil,
    ST_NOME_CON: liveDespesa.fornecedor,
    ST_NOMERECEBEDOR_FAV: liveDespesa.nomeRecebedor || liveDespesa.fornecedor,
    ID_CONTATO_CON: liveDespesa.idContato || undefined,
    ST_DESCRICAO_DES: liveDespesa.complemento ?? '',
    DT_DESPESA_DES: vencIso,
    DT_VENCIMENTO_DES: vencIso,
    VL_VALOR_DES: newValor.toFixed(2),
    ID_FORMA_PAG: newFormaPag,
    ID_TIPO_DOC: liveDespesa.tipoDocumento || '1',
    ST_DOCUMENTO_DES: liveDespesa.numeroDocumento || '',
    ST_SERIENOTA_DES: liveDespesa.serieNota || undefined,
    ID_CONTABANCO_CB: params.idContaBancaria || liveDespesa.idContaBancaria || undefined,
    ST_CODIGOBARRAS_PDES: params.codigoBarras?.trim() || undefined,
    ID_GRUPOSALDO_GS: gs.id,
    ST_NOMEGRUPOSALDO_GS: gs.nome,
    FL_RECORRENTE_DES: flRecStr,
    FL_RECORRENTEMANUAL_DES: '1',
  };

  const createRes = await submitDespesa(accessToken, compPayload);
  if (!createRes.success) {
    return {
      success: false,
      error: createRes.error || 'Erro ao incluir parcela complementar na Superlógica.',
    };
  }

  const createdId = cleanParcelaNumericId(
    createRes.data?.data?.id_despesa_des ||
      createRes.data?.id_despesa_des ||
      (Array.isArray(createRes.data) ? createRes.data[0]?.data?.id_despesa_des : '')
  );

  clearSuperlogicaCache();
  const refreshed = await fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId);
  return {
    success: true,
    mode: 'complementar',
    createdIdDespesa: createdId || undefined,
    despesa: refreshed.despesa,
    parcelas: sortParcelasChronologically(refreshed.parcelas || []),
  };
}

/**
 * Edita uma parcela em aberto e, opcionalmente, recalcula automaticamente as demais parcelas em aberto
 * para que a soma principal respeite o Valor Líquido da Nota (excluindo juros e multas por atraso).
 */
export async function editarParcelaComRecalculo(
  accessToken: string,
  params: {
    idCondominio: string;
    idDespesa: string;
    idParcela: string;
    vencimento: string;
    valor: number;
    formaPagamento?: string;
    idContaBancaria?: string;
    codigoBarras?: string;
    remessaStatusMap?: Map<string, string>;
    recalcularParaValorLiquido?: number;
  }
): Promise<ParcelaMutationResult> {
  const cleanCondoId = String(params.idCondominio || '').trim();
  const cleanDespId = cleanParcelaNumericId(params.idDespesa);
  const cleanParcId = cleanParcelaNumericId(params.idParcela);

  const shouldRecalc =
    typeof params.recalcularParaValorLiquido === 'number' &&
    Number.isFinite(params.recalcularParaValorLiquido) &&
    params.recalcularParaValorLiquido > 0;

  let siblingAdjustments: Array<{
    idParcela: string;
    vencimento: string;
    newPrincipal: number;
    delta: number;
    formaPagamento?: string;
    idContaBancaria?: string;
    codigoBarras?: string;
  }> = [];

  if (shouldRecalc) {
    const [closingDateIso, liveDet] = await Promise.all([
      resolveCondominioClosingDateIso(accessToken, cleanCondoId),
      fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId, cleanParcId),
    ]);
    if (liveDet.parcelas && liveDet.parcelas.length > 0) {
      const plan = computeOpenParcelasRecalculationPlan({
        allParcelas: liveDet.parcelas,
        targetNotaLiquida: params.recalcularParaValorLiquido!,
        closingDateIso,
        remessaStatusMap: params.remessaStatusMap,
        fixedOpenOverrides: { [cleanParcId]: roundMoney2(params.valor) },
      });
      if (!plan.valid) {
        return {
          success: false,
          error: plan.error || 'O novo valor não permite manter o valor líquido da nota nas demais parcelas em aberto.',
        };
      }
      siblingAdjustments = plan.adjustments.filter((a) => Math.abs(a.delta) >= 0.01);
    }
  }

  const primaryRes = await updateParcelaIndividual(accessToken, {
    idCondominio: cleanCondoId,
    idDespesa: cleanDespId,
    idParcela: cleanParcId,
    vencimento: params.vencimento,
    valor: params.valor,
    formaPagamento: params.formaPagamento,
    idContaBancaria: params.idContaBancaria,
    codigoBarras: params.codigoBarras,
    remessaStatusMap: params.remessaStatusMap,
  });
  if (!primaryRes.success) {
    return primaryRes;
  }

  for (const adj of siblingAdjustments) {
    const sibRes = await updateParcelaIndividual(accessToken, {
      idCondominio: cleanCondoId,
      idDespesa: cleanDespId,
      idParcela: adj.idParcela,
      vencimento: adj.vencimento,
      valor: adj.newPrincipal,
      formaPagamento: adj.formaPagamento,
      idContaBancaria: adj.idContaBancaria,
      codigoBarras: adj.codigoBarras,
      remessaStatusMap: params.remessaStatusMap,
    });
    if (!sibRes.success) {
      const partialDet = await fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId, cleanParcId);
      return {
        success: false,
        despesa: partialDet.despesa,
        parcelas: sortParcelasChronologically(partialDet.parcelas || []),
        error: `A parcela #${cleanParcId} foi atualizada, mas ocorreu erro ao recalcular a parcela #${adj.idParcela}: ${sibRes.error || 'erro na API'}.`,
      };
    }
  }

  clearSuperlogicaCache();
  const finalDet = await fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId, cleanParcId);
  return {
    success: true,
    despesa: finalDet.despesa,
    parcelas: sortParcelasChronologically(finalDet.parcelas || []),
  };
}

/**
 * Recalcula todas as parcelas em aberto de forma equilibrada para que a soma principal da série
 * (excluindo multas e juros por atraso) respeite exatamente o Valor Líquido da Nota.
 */
export async function recalcularParcelasEmAberto(
  accessToken: string,
  params: {
    idCondominio: string;
    idDespesa: string;
    targetNotaLiquida: number;
    remessaStatusMap?: Map<string, string>;
  }
): Promise<ParcelaMutationResult & { updatedCount?: number }> {
  const cleanCondoId = String(params.idCondominio || '').trim();
  const cleanDespId = cleanParcelaNumericId(params.idDespesa);

  if (!cleanCondoId || !cleanDespId) {
    return { success: false, error: 'Identificadores inválidos para recálculo.' };
  }

  const [closingDateIso, liveDet] = await Promise.all([
    resolveCondominioClosingDateIso(accessToken, cleanCondoId),
    fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId),
  ]);

  if (liveDet.error || !liveDet.parcelas || liveDet.parcelas.length === 0) {
    return {
      success: false,
      error: liveDet.error || 'Não foi possível carregar as parcelas atuais para recálculo.',
    };
  }

  const plan = computeOpenParcelasRecalculationPlan({
    allParcelas: liveDet.parcelas,
    targetNotaLiquida: params.targetNotaLiquida,
    closingDateIso,
    remessaStatusMap: params.remessaStatusMap,
  });

  if (!plan.valid) {
    return {
      success: false,
      error: plan.error || 'Não foi possível recalcular as parcelas em aberto.',
    };
  }

  const toUpdate = plan.adjustments.filter((a) => Math.abs(a.delta) >= 0.01);
  if (toUpdate.length === 0) {
    return {
      success: true,
      updatedCount: 0,
      despesa: liveDet.despesa,
      parcelas: sortParcelasChronologically(liveDet.parcelas),
    };
  }

  let updatedCount = 0;
  for (const adj of toUpdate) {
    const res = await updateParcelaIndividual(accessToken, {
      idCondominio: cleanCondoId,
      idDespesa: cleanDespId,
      idParcela: adj.idParcela,
      vencimento: adj.vencimento,
      valor: adj.newPrincipal,
      formaPagamento: adj.formaPagamento,
      idContaBancaria: adj.idContaBancaria,
      codigoBarras: adj.codigoBarras,
      remessaStatusMap: params.remessaStatusMap,
    });
    if (!res.success) {
      const partialDet = await fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId);
      return {
        success: false,
        updatedCount,
        despesa: partialDet.despesa,
        parcelas: sortParcelasChronologically(partialDet.parcelas || []),
        error: `Erro ao recalcular a parcela #${adj.idParcela}: ${res.error || 'falha na API'}.`,
      };
    }
    updatedCount += 1;
  }

  clearSuperlogicaCache();
  const finalDet = await fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId);
  return {
    success: true,
    updatedCount,
    despesa: finalDet.despesa,
    parcelas: sortParcelasChronologically(finalDet.parcelas || []),
  };
}





