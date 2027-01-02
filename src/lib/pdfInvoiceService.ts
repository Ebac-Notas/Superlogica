import {
  CondominioItem,
  FavorecidoItem,
  ImpostoItem,
  resolveTipoDocumentoId,
} from '../types';
import {
  DEFAULT_SUPABASE_ANON_KEY,
  getEdgeFunctionUrl,
} from './supabase';
import {
  formatSupplierNamePtBr,
  formatCpfCnpjDigits,
} from './cnpjLookup';
import {
  extractCondominioCode3,
  normalizeSearchText,
} from './stringUtils';
import {
  calcularVencimentoRetencao,
  isImpostoPcc,
  NATUREZA_RENDIMENTO_PCC_PADRAO,
} from './tributacaoData';
import {
  extractPositionalDocument,
  parseDeterministicInvoice,
  type ExtractionOrigin,
  type MathValidationSummary,
  type PdfLayoutRuleRecord,
  type PositionalDocumentMap,
} from './pdfDeterministicExtractor';
import {
  autoEnqueueLayoutForLearning,
  fetchActiveLayoutRules,
  findMatchingLayoutRule,
  recordRuleUsageStats,
} from './pdfLayoutMemoryService';

export type PdfDocumentType = 'nota_fiscal' | 'boleto' | 'nf_com_boleto' | 'outro';
export type PdfExtractionMode = 'standard' | 'high_precision';
export type PdfQueueStatus =
  | 'aguardando'
  | 'extraindo'
  | 'pronto'
  | 'pendencia'
  | 'erro'
  | 'lancado';

export interface ExtractedTaxField {
  valor: number;
  aliquota: number;
  retido: boolean;
}

export interface ExtractedBoletoInfo {
  vencimento: string; // YYYY-MM-DD ou ''
  valor: number;
  linhaDigitavel: string;
  nossoNumero: string;
  numeroDocumentoRef: string;
  parcelaLabel: string;
}

export interface PdfExtractionPayload {
  tipoArquivo: PdfDocumentType;
  confianca: number;
  resumoAlerta: string;
  tomador: {
    cnpj: string;
    razaoSocial: string;
  };
  emissor: {
    cpfCnpj: string;
    razaoSocial: string;
    nomeFantasia: string;
    uf: string;
  };
  documento: {
    tipoDocumento: string;
    numero: string;
    dataEmissao: string;
    dataVencimentoNota: string;
    descricaoServicos: string;
    valorBruto: number;
    valorLiquido: number;
  };
  impostos: {
    iss: ExtractedTaxField;
    pcc: ExtractedTaxField;
    inss: ExtractedTaxField;
    ir: ExtractedTaxField;
  };
  boletos: ExtractedBoletoInfo[];
}

export type PdfExtractionSource = 'deterministic_local' | 'supabase_edge' | 'local_server';

export interface PdfExtractionResult {
  success: boolean;
  source?: PdfExtractionSource;
  model?: string;
  data?: PdfExtractionPayload;
  extractionOrigin?: ExtractionOrigin;
  docMap?: PositionalDocumentMap;
  matchedRule?: PdfLayoutRuleRecord | null;
  fieldConfidence?: Record<string, number>;
  lowConfidenceFields?: string[];
  mathValidation?: MathValidationSummary;
  autoQueuedForLearning?: boolean;
  error?: string;
  code?: string;
  status?: number;
}

export interface LinkedBoletoFile {
  id: string;
  file: File;
  fileName: string;
  objectUrl: string;
  extraction: PdfExtractionPayload;
  boletos: ExtractedBoletoInfo[];
  matchedBy: 'auto' | 'manual';
  matchReason?: string;
}

export interface DraftRetencaoRow {
  id: string;
  imposto: string;
  aliquota: string;
  vencimento: string; // YYYY-MM-DD
  valor: string; // pt-BR formatted e.g. "18,37"
  reter: boolean;
  complemento: string;
}

export interface DraftParcelaRow {
  id: string;
  numeroParcela: number;
  totalParcelas: number;
  vencimento: string; // YYYY-MM-DD
  valor: string; // pt-BR formatted
  formaPagamento: string;
  codigoBarras: string;
}

export interface PdfLaunchDraft {
  modoLancamento: 'unica' | 'parcelada';
  condominioId: string;
  fornecedorId: string;
  fornecedorNome: string;
  fornecedorCpfCnpj: string;
  tipoDocumentoId: string;
  numeroDocumento: string;
  dataEmissao: string; // YYYY-MM-DD
  vencimento: string; // YYYY-MM-DD (vazio se NF isolada sem vencimento)
  formaPagamento: string; // '0' Boleto | '12' Pix | ...
  codigoBarras: string;
  contaContabil: string;
  complemento: string;
  valorBruto: string; // pt-BR formatted
  idGrupoSaldo: string;
  observacoes: string;
  retencoes: DraftRetencaoRow[];
  parcelas: DraftParcelaRow[];
  classificacaoTributaria: string;
  servicoPrestado: string;
  naturezaRendimento: string;
  dirty?: boolean;
}

export interface PdfLaunchItem {
  id: string;
  uploadOrder: number;
  file: File;
  fileName: string;
  fileSize: number;
  objectUrl: string;
  status: PdfQueueStatus;
  errorMessage?: string;
  extractionSource?: PdfExtractionSource;
  extractionOrigin?: ExtractionOrigin;
  extractionStageLabel?: string;
  extractionModel?: string;
  extractionModeUsed?: PdfExtractionMode;
  matchedRuleId?: string;
  matchedRuleName?: string;
  layoutFingerprint?: string;
  docMap?: PositionalDocumentMap;
  fieldConfidence?: Record<string, number>;
  lowConfidenceFields?: string[];
  mathValidation?: MathValidationSummary;
  autoQueuedForLearning?: boolean;
  layoutLearnedOnLaunch?: boolean;
  extraction?: PdfExtractionPayload;
  linkedBoletos: LinkedBoletoFile[];
  condominioId: string;
  codigoCondominio3: string | null;
  pendingReasons: string[];
  boletoDivergencia?: {
    valorLiquidoNf: number;
    somaBoletos: number;
    diferenca: number;
  } | null;
  draft: PdfLaunchDraft;
  createdDespesaId?: string;
  launchedAt?: string;
}

const MAX_PDF_SIZE_BYTES = 15 * 1024 * 1024;

export function formatNumberPtBr(val: number): string {
  if (!Number.isFinite(val)) return '0,00';
  return val.toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function formatConfidencePercent(raw?: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const pct = n <= 1 ? n * 100 : n;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

export function parseMoneyPtBr(val: string | number | undefined | null): number {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  const s = String(val ?? '').trim().replace(/[^0-9.,-]/g, '');
  if (!s || s === '-') return 0;
  let parsed: number;
  if (s.includes(',') && s.includes('.')) {
    parsed =
      s.lastIndexOf(',') > s.lastIndexOf('.')
        ? parseFloat(s.replace(/\./g, '').replace(',', '.'))
        : parseFloat(s.replace(/,/g, ''));
  } else if (s.includes(',')) {
    parsed = parseFloat(s.replace(',', '.'));
  } else {
    parsed = parseFloat(s);
  }
  return Number.isFinite(parsed) ? Math.round(parsed * 100) / 100 : 0;
}

export function sanitizeIsoDate(raw?: string | null): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const br = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (br) return `${br[3]}-${br[2]}-${br[1]}`;
  return '';
}

export function normalizeDocNumber(raw?: string | null): string {
  const s = String(raw || '').trim().replace(/[^a-zA-Z0-9]/g, '').replace(/^0+/, '');
  return s.toLowerCase();
}

export function onlyDigits(raw?: string | null): string {
  return String(raw || '').replace(/\D/g, '');
}

export function formatLinhaDigitavelDisplay(raw?: string | null): string {
  const d = onlyDigits(raw);
  if (d.length === 47) {
    return `${d.slice(0, 5)}.${d.slice(5, 10)} ${d.slice(10, 15)}.${d.slice(15, 21)} ${d.slice(21, 26)}.${d.slice(26, 32)} ${d.slice(32, 33)} ${d.slice(33)}`;
  }
  if (d.length === 48) {
    return `${d.slice(0, 12)} ${d.slice(12, 24)} ${d.slice(24, 36)} ${d.slice(36, 48)}`;
  }
  return String(raw || '').trim();
}

export async function fileToPdfBase64(file: File): Promise<string> {
  if (file.size > MAX_PDF_SIZE_BYTES) {
    throw new Error(`O arquivo "${file.name}" ultrapassa o limite máximo de 15 MB.`);
  }
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  // Valida assinatura binária %PDF-
  if (
    bytes.length < 5 ||
    bytes[0] !== 0x25 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x44 ||
    bytes[3] !== 0x46 ||
    bytes[4] !== 0x2d
  ) {
    throw new Error(`O arquivo "${file.name}" não possui assinatura binária PDF válida (%PDF-).`);
  }

  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function getErrNameAndMessage(err: unknown): { name: string; message: string } {
  if (err instanceof Error) {
    return { name: err.name || '', message: err.message || '' };
  }
  const obj = asRecord(err);
  return {
    name: typeof obj.name === 'string' ? obj.name : '',
    message: typeof obj.message === 'string' ? obj.message : '',
  };
}

function normalizeExtractionData(rawInput: unknown): PdfExtractionPayload {
  const raw = asRecord(rawInput);
  const safeNum = (v: unknown): number => {
    const n =
      typeof v === 'number'
        ? v
        : parseMoneyPtBr(typeof v === 'string' || typeof v === 'number' ? v : '');
    return Number.isFinite(n) && n >= 0 ? Math.round((n + Number.EPSILON) * 100) / 100 : 0;
  };
  const safeTax = (tInput: unknown): ExtractedTaxField => {
    const t = asRecord(tInput);
    const val = safeNum(t.valor);
    return {
      valor: val,
      aliquota: Number.isFinite(Number(t.aliquota)) ? Number(t.aliquota) : 0,
      retido: Boolean(t.retido) && val > 0,
    };
  };

  const tipoRaw = String(raw.tipoArquivo || 'nota_fiscal').trim();
  const tipoArquivo: PdfDocumentType =
    tipoRaw === 'nota_fiscal' || tipoRaw === 'boleto' || tipoRaw === 'nf_com_boleto' || tipoRaw === 'outro'
      ? tipoRaw
      : 'nota_fiscal';

  const boletosRaw: unknown[] = Array.isArray(raw.boletos) ? raw.boletos : [];
  const boletos: ExtractedBoletoInfo[] = boletosRaw
    .map((item) => asRecord(item))
    .filter((b) => Boolean(b.linhaDigitavel || b.vencimento || safeNum(b.valor) > 0))
    .map((b) => ({
      vencimento: sanitizeIsoDate(String(b.vencimento || '')),
      valor: safeNum(b.valor),
      linhaDigitavel: onlyDigits(String(b.linhaDigitavel || '')),
      nossoNumero: String(b.nossoNumero || '').trim(),
      numeroDocumentoRef: String(b.numeroDocumentoRef || '').trim(),
      parcelaLabel: String(b.parcelaLabel || '').trim(),
    }));

  const rawEmissor = asRecord(raw.emissor);
  const rawTomador = asRecord(raw.tomador);
  const rawDocumento = asRecord(raw.documento);
  const rawImpostos = asRecord(raw.impostos);

  const rawEmissorNome = String(rawEmissor.razaoSocial || '').trim();
  const rawEmissorFantasia = String(rawEmissor.nomeFantasia || '').trim();

  const iss = safeTax(rawImpostos.iss);
  const pcc = safeTax(rawImpostos.pcc);
  const inss = safeTax(rawImpostos.inss);
  const ir = safeTax(rawImpostos.ir);

  const valorBruto = safeNum(rawDocumento.valorBruto);
  const totalRetCents =
    Math.round((iss.retido ? iss.valor : 0) * 100) +
    Math.round((pcc.retido ? pcc.valor : 0) * 100) +
    Math.round((inss.retido ? inss.valor : 0) * 100) +
    Math.round((ir.retido ? ir.valor : 0) * 100);
  let valorLiquido = safeNum(rawDocumento.valorLiquido);
  if (valorLiquido <= 0 && valorBruto > 0) {
    valorLiquido = Math.max(0, Math.round(valorBruto * 100) - totalRetCents) / 100;
  }

  return {
    tipoArquivo,
    confianca: Number.isFinite(Number(raw.confianca)) ? Number(raw.confianca) : 85,
    resumoAlerta: String(raw.resumoAlerta || '').trim(),
    tomador: {
      cnpj: onlyDigits(String(rawTomador.cnpj || '')),
      razaoSocial: String(rawTomador.razaoSocial || '').trim(),
    },
    emissor: {
      cpfCnpj: onlyDigits(String(rawEmissor.cpfCnpj || '')),
      razaoSocial: formatSupplierNamePtBr(rawEmissorNome),
      nomeFantasia: formatSupplierNamePtBr(rawEmissorFantasia),
      uf: String(rawEmissor.uf || '').trim().toUpperCase().slice(0, 2),
    },
    documento: {
      tipoDocumento: String(rawDocumento.tipoDocumento || 'Nota Fiscal').trim(),
      numero: String(rawDocumento.numero || '').trim(),
      dataEmissao: sanitizeIsoDate(String(rawDocumento.dataEmissao || '')),
      dataVencimentoNota: sanitizeIsoDate(String(rawDocumento.dataVencimentoNota || '')),
      descricaoServicos: String(rawDocumento.descricaoServicos || '').trim(),
      valorBruto,
      valorLiquido,
    },
    impostos: { iss, pcc, inss, ir },
    boletos,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function callSingleExtractionAttempt(params: {
  sessionToken: string;
  pdfBase64: string;
  fileName: string;
  mode: PdfExtractionMode;
  signal?: AbortSignal;
}): Promise<PdfExtractionResult> {
  const { sessionToken, pdfBase64, fileName, mode, signal } = params;
  const edgeUrl = getEdgeFunctionUrl();

  let shouldFallbackToLocal = false;
  let edgeErrorResult: PdfExtractionResult | null = null;

  // 1. Tenta primeiro a Supabase Edge Function (onde fica GEMINI_API_KEY nos Secrets)
  if (edgeUrl && sessionToken) {
    try {
      const res = await fetch(edgeUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionToken}`,
          apikey: DEFAULT_SUPABASE_ANON_KEY,
        },
        body: JSON.stringify({
          acao: 'extrair_nf_pdf',
          pdfBase64,
          mimeType: 'application/pdf',
          fileName,
          mode,
        }),
        signal,
      });

      const payload = await res.json().catch(() => null);

      if (res.ok && payload?.success && payload?.data) {
        return {
          success: true,
          source: 'supabase_edge',
          model: payload.model,
          data: normalizeExtractionData(payload.data),
          status: res.status,
        };
      }

      const errCode = String(payload?.code || '');
      const errMsg = String(
        payload?.error ||
          payload?.msg ||
          (Array.isArray(payload) ? payload[0]?.msg || payload[0]?.error || '' : '')
      );
      const isGeminiUpstreamError =
        errCode === 'GEMINI_UPSTREAM_ERROR' ||
        errCode === 'API_KEY_INVALID' ||
        errCode === 'RATE_LIMIT' ||
        errCode === 'EMPTY_GEMINI_RESPONSE' ||
        errCode === 'INVALID_GEMINI_JSON';

      edgeErrorResult = {
        success: false,
        source: 'supabase_edge',
        model: payload?.model,
        error: errMsg || `Erro HTTP ${res.status} na Edge Function do Supabase.`,
        code: errCode || (res.status === 429 ? 'RATE_LIMIT' : 'EDGE_ERROR'),
        status: res.status,
      };

      const isEdgeNotUpdatedOrUnconfigured =
        !isGeminiUpstreamError &&
        (errCode === 'GEMINI_KEY_NOT_CONFIGURED_IN_SUPABASE' ||
          errCode === 'INVALID_ACTION' ||
          res.status === 404 ||
          res.status === 503 ||
          (res.ok && !payload?.success && !payload?.data) ||
          /não encontrado|not found|não reconhecida|não permitida|extrair_nf_pdf|invalid action/i.test(errMsg));

      if (isEdgeNotUpdatedOrUnconfigured) {
        shouldFallbackToLocal = true;
      }
    } catch (err: unknown) {
      if (getErrNameAndMessage(err).name === 'AbortError') throw err;
      shouldFallbackToLocal = true;
    }
  } else {
    shouldFallbackToLocal = true;
  }

  if (!shouldFallbackToLocal && edgeErrorResult) {
    return edgeErrorResult;
  }

  // 2. Fallback transparente para o servidor Express local (/api/nf/extract)
  if (!sessionToken) {
    return {
      success: false,
      error: 'Sessão expirada. Faça login novamente para extrair notas fiscais.',
      code: 'UNAUTHORIZED',
      status: 401,
    };
  }
  try {
    const localRes = await fetch('/api/nf/extract', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${sessionToken}`,
      },
      body: JSON.stringify({
        pdfBase64,
        mimeType: 'application/pdf',
        fileName,
        mode,
      }),
      signal,
    });

    const localContentType = String(localRes.headers.get('content-type') || '').toLowerCase();
    const localPayload = localContentType.includes('application/json')
      ? await localRes.json().catch(() => null)
      : null;

    if (localRes.ok && localPayload?.success && localPayload?.data) {
      return {
        success: true,
        source: 'local_server',
        model: localPayload.model,
        data: normalizeExtractionData(localPayload.data),
        status: localRes.status,
      };
    }

    const localCode = String(localPayload?.code || '');
    const isLocalUnavailable =
      !localPayload ||
      localCode === 'GEMINI_KEY_MISSING' ||
      localRes.status === 404 ||
      localRes.status === 405 ||
      localRes.status === 503;

    if (isLocalUnavailable && edgeErrorResult) {
      return edgeErrorResult;
    }

    return {
      success: false,
      source: 'local_server',
      model: localPayload?.model,
      error:
        localPayload?.error ||
        edgeErrorResult?.error ||
        `Falha ao extrair PDF (HTTP ${localRes.status}). Verifique a chave GEMINI_API_KEY nos Secrets.`,
      code: localCode || (localRes.status === 429 ? 'RATE_LIMIT' : 'LOCAL_ERROR'),
      status: localRes.status,
    };
  } catch (err: unknown) {
    if (getErrNameAndMessage(err).name === 'AbortError') throw err;
    return {
      success: false,
      error:
        edgeErrorResult?.error ||
        'Não foi possível conectar à Edge Function do Supabase nem ao servidor local para extração do PDF.',
      code: 'NETWORK_ERROR',
    };
  }
}

/**
 * Pipeline padrão determinística (100% local, sem dependência de IA durante o expediente):
 * 1) Extração posicional com PDF.js + OCR local automático (tesseract.js) só em páginas escaneadas
 * 2) Consulta às regras globais de layout no Supabase (independente de fornecedor)
 * 3) Parser genérico + validação matemática e FEBRABAN Módulo 10/11
 * 4) Enfileiramento 100% automático na nuvem (`pdf_layout_learning_queue`) se layout inédito ou confiança < 85%
 */
export async function extractInvoicePdfDeterministic(params: {
  file: File;
  condominios: CondominioItem[];
  rulesOverride?: PdfLayoutRuleRecord[];
  onProgress?: (stageLabel: string) => void;
  signal?: AbortSignal;
}): Promise<PdfExtractionResult> {
  const { file, condominios, rulesOverride, onProgress, signal } = params;

  if (file.size > MAX_PDF_SIZE_BYTES) {
    return {
      success: false,
      error: `O arquivo "${file.name}" ultrapassa o limite máximo de 15 MB.`,
      code: 'INVALID_PDF',
    };
  }

  try {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const docMap = await extractPositionalDocument(file, onProgress);

    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    onProgress?.('Aplicando regras de layout e validando campos...');
    const rules = rulesOverride ?? (await fetchActiveLayoutRules());
    const matchedRule = findMatchingLayoutRule(docMap, rules);

    const parsed = parseDeterministicInvoice({
      docMap,
      matchedRule,
      condominios,
    });

    const normalizedPayload = normalizeExtractionData(parsed.payload);
    // Preserva a confiança exata na escala 0..1 do motor determinístico
    normalizedPayload.confianca = parsed.payload.confianca;

    if (matchedRule) {
      void recordRuleUsageStats(matchedRule, parsed.payload.confianca);
    }

    let autoQueuedForLearning = false;
    if (parsed.needsLearning) {
      const queueRes = await autoEnqueueLayoutForLearning({
        docMap,
        extraction: normalizedPayload,
        matchedRule,
      });
      autoQueuedForLearning = queueRes.queued;
    }

    return {
      success: true,
      source: 'deterministic_local',
      model: matchedRule
        ? `regra:${matchedRule.layout_name}`
        : docMap.ocrUsed
          ? 'ocr_local_tesseract'
          : 'parser_local_posicional',
      data: normalizedPayload,
      extractionOrigin: parsed.extractionOrigin,
      docMap,
      matchedRule,
      fieldConfidence: parsed.fieldConfidence,
      lowConfidenceFields: parsed.lowConfidenceFields,
      mathValidation: parsed.mathValidation,
      autoQueuedForLearning,
    };
  } catch (err: unknown) {
    const info = getErrNameAndMessage(err);
    if (info.name === 'AbortError') throw err;
    return {
      success: false,
      source: 'deterministic_local',
      error: info.message || 'Falha ao ler o documento PDF localmente.',
      code: 'LOCAL_PARSE_ERROR',
    };
  }
}

/**
 * Fallback manual opcional via Gemini (chamado apenas se o operador clicar explicitamente em "Reextrair com IA").
 */
export async function extractInvoicePdfWithAiFallback(params: {
  sessionToken: string;
  file: File;
  mode?: PdfExtractionMode;
  signal?: AbortSignal;
}): Promise<PdfExtractionResult> {
  const mode = params.mode || 'standard';
  let pdfBase64: string;
  try {
    pdfBase64 = await fileToPdfBase64(params.file);
  } catch (err: unknown) {
    return {
      success: false,
      error: getErrNameAndMessage(err).message || 'Falha ao ler arquivo PDF.',
      code: 'INVALID_PDF',
    };
  }

  const maxAttempts = 3;
  let lastResult: PdfExtractionResult = {
    success: false,
    error: 'Falha desconhecida ao processar PDF.',
  };

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (params.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const res = await callSingleExtractionAttempt({
      sessionToken: params.sessionToken,
      pdfBase64,
      fileName: params.file.name,
      mode,
      signal: params.signal,
    });

    if (res.success) {
      return {
        ...res,
        extractionOrigin: 'ia_fallback',
      };
    }
    lastResult = res;

    const isTransientRetryable =
      res.status === 429 ||
      res.code === 'RATE_LIMIT' ||
      res.status === 503 ||
      /high demand|overloaded|temporarily unavailable/i.test(res.error || '');
    if (!isTransientRetryable || attempt === maxAttempts - 1) {
      break;
    }

    const waitMs = attempt === 0 ? 2500 : 6000;
    await sleep(waitMs);
  }

  return lastResult;
}

/**
 * Entrada principal: executa a pipeline determinística local por padrão (zero chamadas à IA).
 * Caso `forceAiFallback: true` seja informado explicitamente, aciona o fallback Gemini.
 */
export async function extractInvoicePdf(params: {
  sessionToken: string;
  file: File;
  condominios?: CondominioItem[];
  mode?: PdfExtractionMode;
  forceAiFallback?: boolean;
  onProgress?: (stageLabel: string) => void;
  signal?: AbortSignal;
}): Promise<PdfExtractionResult> {
  if (params.forceAiFallback) {
    return extractInvoicePdfWithAiFallback({
      sessionToken: params.sessionToken,
      file: params.file,
      mode: params.mode,
      signal: params.signal,
    });
  }
  return extractInvoicePdfDeterministic({
    file: params.file,
    condominios: params.condominios || [],
    onProgress: params.onProgress,
    signal: params.signal,
  });
}

/**
 * Reaplica instantaneamente as regras atualizadas do Supabase sobre um item já lido em memória
 * (sem reler o PDF, sem rodar OCR novamente e sem tocar em itens já lançados ou editados manualmente).
 */
export function reapplyRulesToLocalItem(params: {
  item: PdfLaunchItem;
  rules: PdfLayoutRuleRecord[];
  condominios: CondominioItem[];
  favorecidos: FavorecidoItem[];
  impostosList: ImpostoItem[];
}): PdfLaunchItem {
  const { item, rules, condominios, favorecidos, impostosList } = params;
  if (
    item.status === 'lancado' ||
    item.status === 'aguardando' ||
    item.status === 'extraindo' ||
    !item.docMap
  ) {
    return item;
  }

  const matchedRule = findMatchingLayoutRule(item.docMap, rules);
  const parsed = parseDeterministicInvoice({
    docMap: item.docMap,
    matchedRule,
    condominios,
  });

  const normalizedPayload = normalizeExtractionData(parsed.payload);
  normalizedPayload.confianca = parsed.payload.confianca;

  const { condominio, codigo3 } = matchCondominioFromExtraction(normalizedPayload, condominios);
  const matchedFav = matchFavorecidoFromExtraction(normalizedPayload, favorecidos);
  const condoId = condominio?.id || item.condominioId || '';

  const { draft, pendingReasons, boletoDivergencia } = buildDraftFromItemData({
    extraction: normalizedPayload,
    linkedBoletos: item.linkedBoletos,
    condominioId: condoId,
    matchedFavorecido: matchedFav,
    impostosList,
    existingDraft: item.draft,
  });

  return {
    ...item,
    status: pendingReasons.length > 0 ? 'pendencia' : 'pronto',
    extractionSource: 'deterministic_local',
    extractionOrigin: parsed.extractionOrigin,
    extractionModel: matchedRule
      ? `regra:${matchedRule.layout_name}`
      : item.docMap.ocrUsed
        ? 'ocr_local_tesseract'
        : 'parser_local_posicional',
    matchedRuleId: matchedRule?.id,
    matchedRuleName: matchedRule?.layout_name,
    layoutFingerprint: item.docMap.layoutFingerprint,
    fieldConfidence: parsed.fieldConfidence,
    lowConfidenceFields: parsed.lowConfidenceFields,
    mathValidation: parsed.mathValidation,
    extraction: normalizedPayload,
    condominioId: condoId,
    codigoCondominio3: codigo3,
    pendingReasons,
    boletoDivergencia,
    draft,
  };
}

/**
 * Localiza o condomínio real do Superlógica a partir do CNPJ/razão social do tomador.
 */
export function matchCondominioFromExtraction(
  extraction: PdfExtractionPayload | undefined,
  condominios: CondominioItem[]
): { condominio: CondominioItem | null; codigo3: string | null } {
  if (!extraction || !condominios || condominios.length === 0) {
    return { condominio: null, codigo3: null };
  }

  const targetCnpj = onlyDigits(extraction.tomador.cnpj);
  if (targetCnpj.length === 14) {
    const exactCnpj = condominios.find((c) => onlyDigits(c.cnpj) === targetCnpj);
    if (exactCnpj) {
      return { condominio: exactCnpj, codigo3: extractCondominioCode3(exactCnpj) };
    }
  }

  const targetName = normalizeSearchText(extraction.tomador.razaoSocial);
  if (targetName.length >= 5) {
    const cleanTarget = targetName
      .replace(/\bcondominio\b|\bdo\b|\bda\b|\bde\b|\bedificio\b|\bresidencial\b|\bcomercial\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (cleanTarget.length >= 4) {
      const byName = condominios.find((c) => {
        const cNome = normalizeSearchText(c.nome);
        const cFantasia = normalizeSearchText(c.fantasia);
        return (
          cNome.includes(cleanTarget) ||
          cFantasia.includes(cleanTarget) ||
          (cNome.length >= 6 && targetName.includes(cNome))
        );
      });
      if (byName) {
        return { condominio: byName, codigo3: extractCondominioCode3(byName) };
      }
    }
  }

  return { condominio: null, codigo3: null };
}

/**
 * Localiza fornecedor já existente no catálogo real do Superlógica por CPF/CNPJ exato ou razão social.
 */
export function matchFavorecidoFromExtraction(
  extraction: PdfExtractionPayload | undefined,
  favorecidos: FavorecidoItem[]
): FavorecidoItem | null {
  if (!extraction || !favorecidos || favorecidos.length === 0) return null;

  const targetDoc = onlyDigits(extraction.emissor.cpfCnpj);
  if (targetDoc.length === 11 || targetDoc.length === 14) {
    const exactDoc = favorecidos.find((f) => onlyDigits(f.cpfCnpj) === targetDoc);
    if (exactDoc) return exactDoc;
  }

  const targetName = normalizeSearchText(extraction.emissor.razaoSocial);
  if (targetName.length >= 5) {
    const exactName = favorecidos.find(
      (f) =>
        normalizeSearchText(f.nome) === targetName ||
        (f.fantasia && normalizeSearchText(f.fantasia) === targetName)
    );
    if (exactName) return exactName;
  }

  return null;
}

export function resolveImpostoIdByKind(
  kind: 'iss' | 'pcc' | 'inss' | 'ir',
  impostosList: ImpostoItem[]
): string {
  const list = impostosList || [];
  const findByPattern = (regex: RegExp, fallbackId: string): string => {
    const found = list.find((i) => regex.test(normalizeSearchText(i.nome)));
    return found ? found.id : fallbackId;
  };

  switch (kind) {
    case 'iss':
      return findByPattern(/\biss\b|issqn/, '2');
    case 'pcc':
      return findByPattern(/pis|cofins|csll|\bpcc\b|csrf/, '3');
    case 'inss':
      return findByPattern(/\binss\b|previd/, '1');
    case 'ir':
      return findByPattern(/\birrf\b|\bir\b|renda/, '5');
  }
}

export function getAllBoletosForItem(item: {
  extraction?: PdfExtractionPayload;
  linkedBoletos: LinkedBoletoFile[];
}): ExtractedBoletoInfo[] {
  const combined: ExtractedBoletoInfo[] = [];
  if (item.extraction?.boletos?.length) {
    combined.push(...item.extraction.boletos);
  }
  for (const lb of item.linkedBoletos) {
    if (lb.boletos.length > 0) {
      combined.push(...lb.boletos);
    } else if (lb.extraction.boletos.length > 0) {
      combined.push(...lb.extraction.boletos);
    }
  }
  // Ordena parcelas/boletos por vencimento crescente
  return combined.sort((a, b) => {
    if (a.vencimento && b.vencimento) return a.vencimento.localeCompare(b.vencimento);
    if (a.vencimento) return -1;
    if (b.vencimento) return 1;
    return 0;
  });
}

export function buildDraftFromItemData(params: {
  extraction: PdfExtractionPayload;
  linkedBoletos: LinkedBoletoFile[];
  condominioId: string;
  matchedFavorecido: FavorecidoItem | null;
  impostosList: ImpostoItem[];
  existingDraft?: PdfLaunchDraft;
}): {
  draft: PdfLaunchDraft;
  pendingReasons: string[];
  boletoDivergencia: PdfLaunchItem['boletoDivergencia'];
} {
  const { extraction, linkedBoletos, condominioId, matchedFavorecido, impostosList, existingDraft } = params;
  const allBoletos = getAllBoletosForItem({ extraction, linkedBoletos });
  const hasBoletos = allBoletos.length > 0;
  const isParcelada = allBoletos.length >= 2;

  const dataEmissao =
    extraction.documento.dataEmissao || new Date().toISOString().split('T')[0];

  // Regra de forma de pagamento e vencimento:
  // - Com boleto (no mesmo PDF ou pareado): Forma = Boleto ('0'), vencimento + linha digitável do boleto
  // - NF avulsa (sem boleto): Forma = Pix ('12'), vencimento SEMPRE vazio para preenchimento manual do operador
  const primaryBoleto = allBoletos[0];
  const formaPagamento = hasBoletos ? '0' : '12';
  const vencimento = hasBoletos
    ? primaryBoleto?.vencimento || extraction.documento.dataVencimentoNota || ''
    : '';
  const codigoBarras = hasBoletos ? primaryBoleto?.linhaDigitavel || '' : '';

  // Monta os 4 tributos retidos (ISS, PCC, INSS, IR)
  const retencoes: DraftRetencaoRow[] = [];
  const taxEntries: Array<{
    kind: 'iss' | 'pcc' | 'inss' | 'ir';
    label: string;
    field: ExtractedTaxField;
  }> = [
    { kind: 'iss', label: 'ISS', field: extraction.impostos.iss },
    { kind: 'pcc', label: 'PIS/COFINS/CSLL', field: extraction.impostos.pcc },
    { kind: 'inss', label: 'INSS', field: extraction.impostos.inss },
    { kind: 'ir', label: 'IRRF', field: extraction.impostos.ir },
  ];

  let totalRetido = 0;
  taxEntries.forEach((entry, idx) => {
    if (entry.field.retido && entry.field.valor > 0) {
      const impId = resolveImpostoIdByKind(entry.kind, impostosList);
      const vencTax = calcularVencimentoRetencao(
        impId,
        dataEmissao,
        vencimento || dataEmissao,
        impostosList
      );
      totalRetido = Math.round((totalRetido + entry.field.valor) * 100) / 100;
      retencoes.push({
        id: `ret_${entry.kind}_${idx}_${Date.now()}`,
        imposto: impId,
        aliquota: entry.field.aliquota > 0 ? String(entry.field.aliquota).replace('.', ',') : '',
        vencimento: vencTax,
        valor: formatNumberPtBr(entry.field.valor),
        reter: true,
        complemento: extraction.documento.numero
          ? `Retenção ${entry.label} NF ${extraction.documento.numero}`
          : '',
      });
    }
  });

  // Se for boleto puro sem valor bruto fiscal, usa soma dos boletos
  const somaBoletos = allBoletos.reduce((acc, b) => Math.round((acc + (b.valor || 0)) * 100) / 100, 0);
  const valorBrutoNum =
    extraction.documento.valorBruto > 0
      ? extraction.documento.valorBruto
      : somaBoletos > 0
        ? somaBoletos
        : extraction.documento.valorLiquido;
  const valorLiquidoEsperado = Math.max(0, Math.round((valorBrutoNum - totalRetido) * 100) / 100);

  let boletoDivergencia: PdfLaunchItem['boletoDivergencia'] = null;
  if (hasBoletos && extraction.tipoArquivo !== 'boleto' && somaBoletos > 0 && valorLiquidoEsperado > 0) {
    const diff = Math.round((somaBoletos - valorLiquidoEsperado) * 100) / 100;
    if (Math.abs(diff) > 0.02) {
      boletoDivergencia = {
        valorLiquidoNf: valorLiquidoEsperado,
        somaBoletos,
        diferenca: diff,
      };
    }
  }

  // Parcelas quando houver 2+ boletos
  const parcelas: DraftParcelaRow[] = isParcelada
    ? allBoletos.map((b, idx) => ({
        id: `parc_${idx}_${Date.now()}`,
        numeroParcela: idx + 1,
        totalParcelas: allBoletos.length,
        vencimento: b.vencimento || vencimento || '',
        valor: formatNumberPtBr(b.valor > 0 ? b.valor : Math.round((valorLiquidoEsperado / allBoletos.length) * 100) / 100),
        formaPagamento: '0',
        codigoBarras: b.linhaDigitavel || '',
      }))
    : [];

  const fornecedorCpfCnpj = matchedFavorecido?.cpfCnpj
    ? formatCpfCnpjDigits(matchedFavorecido.cpfCnpj)
    : extraction.emissor.cpfCnpj
      ? formatCpfCnpjDigits(extraction.emissor.cpfCnpj)
      : '';
  const fornecedorNome = matchedFavorecido?.nome
    ? matchedFavorecido.nome
    : extraction.emissor.razaoSocial || extraction.emissor.nomeFantasia || '';

  const hasPcc = retencoes.some((r) => isImpostoPcc(r.imposto, impostosList));
  const tipoDocumentoId = resolveTipoDocumentoId(extraction.documento.tipoDocumento) || '1';

  const draft: PdfLaunchDraft = {
    modoLancamento: isParcelada ? 'parcelada' : 'unica',
    condominioId: condominioId || '',
    fornecedorId: matchedFavorecido?.id || '',
    fornecedorNome,
    fornecedorCpfCnpj,
    tipoDocumentoId,
    numeroDocumento:
      extraction.documento.numero || primaryBoleto?.numeroDocumentoRef || '',
    dataEmissao,
    vencimento,
    formaPagamento,
    codigoBarras,
    // Mantém conta e complemento já escolhidos pelo operador (nunca sobrescreve automaticamente)
    contaContabil: existingDraft?.contaContabil || '',
    complemento: existingDraft?.complemento || '',
    valorBruto: valorBrutoNum > 0 ? formatNumberPtBr(valorBrutoNum) : '',
    idGrupoSaldo: existingDraft?.idGrupoSaldo || '1',
    observacoes: existingDraft?.observacoes || '',
    retencoes,
    parcelas,
    classificacaoTributaria: existingDraft?.classificacaoTributaria || '',
    servicoPrestado: existingDraft?.servicoPrestado || '',
    naturezaRendimento:
      existingDraft?.naturezaRendimento || (hasPcc ? NATUREZA_RENDIMENTO_PCC_PADRAO : ''),
    dirty: false,
  };

  const pendingReasons: string[] = [];
  if (extraction.tipoArquivo === 'boleto') {
    pendingReasons.push('Boleto sem NF vinculada');
  }
  if (!condominioId) {
    pendingReasons.push('Condomínio não identificado');
  }
  if (!matchedFavorecido) {
    pendingReasons.push('Fornecedor não cadastrado');
  }
  if (!vencimento && !isParcelada) {
    pendingReasons.push('Vencimento em aberto');
  }
  if (boletoDivergencia) {
    pendingReasons.push('Divergência entre boleto e líquido da NF');
  }
  if (extraction.resumoAlerta) {
    pendingReasons.push(extraction.resumoAlerta);
  }

  return { draft, pendingReasons, boletoDivergencia };
}

export function createInitialEmptyItem(file: File, uploadOrder: number): PdfLaunchItem {
  const objectUrl = URL.createObjectURL(file);
  return {
    id: `pdf_${Date.now()}_${uploadOrder}_${Math.random().toString(36).slice(2, 7)}`,
    uploadOrder,
    file,
    fileName: file.name,
    fileSize: file.size,
    objectUrl,
    status: 'aguardando',
    linkedBoletos: [],
    condominioId: '',
    codigoCondominio3: null,
    pendingReasons: [],
    boletoDivergencia: null,
    draft: {
      modoLancamento: 'unica',
      condominioId: '',
      fornecedorId: '',
      fornecedorNome: '',
      fornecedorCpfCnpj: '',
      tipoDocumentoId: '1',
      numeroDocumento: '',
      dataEmissao: new Date().toISOString().split('T')[0],
      vencimento: '',
      formaPagamento: '12',
      codigoBarras: '',
      contaContabil: '',
      complemento: '',
      valorBruto: '',
      idGrupoSaldo: '1',
      observacoes: '',
      retencoes: [],
      parcelas: [],
      classificacaoTributaria: '',
      servicoPrestado: '',
      naturezaRendimento: '',
    },
  };
}

function scoreBoletoMatchToNf(
  boletoItem: PdfLaunchItem,
  nfItem: PdfLaunchItem
): { score: number; reason: string } | null {
  if (!boletoItem.extraction || !nfItem.extraction) return null;
  if (nfItem.status === 'lancado') return null;
  if (nfItem.extraction.tipoArquivo === 'boleto' || nfItem.extraction.tipoArquivo === 'outro') return null;

  const bExt = boletoItem.extraction;
  const nfExt = nfItem.extraction;

  // 1. Condomínio compatível (obrigatório quando ambos possuem CNPJ ou condominioId)
  const bCondoId = boletoItem.condominioId;
  const nfCondoId = nfItem.condominioId;
  const bTomadorCnpj = onlyDigits(bExt.tomador.cnpj);
  const nfTomadorCnpj = onlyDigits(nfExt.tomador.cnpj);

  const sameCondo =
    (bCondoId && nfCondoId && bCondoId === nfCondoId) ||
    (bTomadorCnpj.length === 14 && nfTomadorCnpj.length === 14 && bTomadorCnpj === nfTomadorCnpj);

  if ((bCondoId && nfCondoId && bCondoId !== nfCondoId) || (bTomadorCnpj.length === 14 && nfTomadorCnpj.length === 14 && bTomadorCnpj !== nfTomadorCnpj)) {
    return null;
  }

  // 2. Fornecedor compatível (obrigatório)
  const bEmissorDoc = onlyDigits(bExt.emissor.cpfCnpj);
  const nfEmissorDoc = onlyDigits(nfExt.emissor.cpfCnpj);
  const bEmissorName = normalizeSearchText(bExt.emissor.razaoSocial);
  const nfEmissorName = normalizeSearchText(nfExt.emissor.razaoSocial);

  let sameSupplier = false;
  if (bEmissorDoc.length >= 11 && nfEmissorDoc.length >= 11) {
    // Mesmo CNPJ completo ou mesma raiz de CNPJ (8 dígitos — matriz/filial)
    sameSupplier =
      bEmissorDoc === nfEmissorDoc ||
      (bEmissorDoc.length === 14 && nfEmissorDoc.length === 14 && bEmissorDoc.slice(0, 8) === nfEmissorDoc.slice(0, 8));
  } else if (bEmissorName.length >= 5 && nfEmissorName.length >= 5) {
    sameSupplier = bEmissorName.includes(nfEmissorName) || nfEmissorName.includes(bEmissorName);
  }

  if (!sameSupplier) return null;

  const boletoEntries = bExt.boletos.length > 0 ? bExt.boletos : [];
  const boletoTotal =
    boletoEntries.reduce((acc, b) => acc + (b.valor || 0), 0) ||
    bExt.documento.valorLiquido ||
    bExt.documento.valorBruto;

  const nfDocNorm = normalizeDocNumber(nfExt.documento.numero);
  const boletoDocRefs = [
    normalizeDocNumber(bExt.documento.numero),
    ...boletoEntries.map((b) => normalizeDocNumber(b.numeroDocumentoRef)),
  ].filter(Boolean);

  const docNumberMatches =
    nfDocNorm.length >= 2 &&
    boletoDocRefs.some((ref) => ref === nfDocNorm || ref.includes(nfDocNorm) || nfDocNorm.includes(ref));

  const nfLiquido = nfExt.documento.valorLiquido > 0 ? nfExt.documento.valorLiquido : nfExt.documento.valorBruto;
  const nfBruto = nfExt.documento.valorBruto;

  const existingLinkedSum = getAllBoletosForItem(nfItem).reduce((acc, b) => acc + (b.valor || 0), 0);
  const newSum = Math.round((existingLinkedSum + boletoTotal) * 100) / 100;

  const exactSingleValueMatch =
    boletoTotal > 0 &&
    existingLinkedSum === 0 &&
    (Math.abs(boletoTotal - nfLiquido) <= 0.05 || Math.abs(boletoTotal - nfBruto) <= 0.05);

  const fractionalSumMatches =
    boletoTotal > 0 &&
    nfLiquido > 0 &&
    boletoTotal < nfLiquido - 0.05 &&
    newSum <= nfLiquido + 0.10;

  const hasParcelaHint = boletoEntries.some((b) => /\d+\s*\/\s*\d+/.test(b.parcelaLabel || ''));

  let score = 0;
  const reasons: string[] = [];

  if (sameCondo) {
    score += 40;
    reasons.push('mesmo condomínio');
  }
  score += 35;
  reasons.push('mesmo fornecedor');

  if (docNumberMatches) {
    score += 50;
    reasons.push(`nº doc ${nfExt.documento.numero}`);
  }
  if (exactSingleValueMatch) {
    score += 40;
    reasons.push('valor líquido compatível');
  } else if (fractionalSumMatches && (docNumberMatches || hasParcelaHint || sameCondo)) {
    score += 25;
    reasons.push('parcela fracionada compatível');
  }

  // Exige evidência mínima forte para parear automaticamente (evita falsos positivos)
  if (!sameCondo && !docNumberMatches) return null;
  if (!docNumberMatches && !exactSingleValueMatch && !fractionalSumMatches) return null;

  return {
    score,
    reason: reasons.join(' · '),
  };
}

/**
 * Reconcilia automaticamente todos os boletos avulsos da fila com suas NFs correspondentes
 * e ordena a fila em ordem crescente pelo código de 3 dígitos do condomínio.
 */
export function reconcileAndSortPdfQueue(
  items: PdfLaunchItem[],
  condominios: CondominioItem[],
  favorecidos: FavorecidoItem[],
  impostosList: ImpostoItem[]
): PdfLaunchItem[] {
  const working = items.map((it) => ({
    ...it,
    linkedBoletos: [...it.linkedBoletos],
  }));

  const consumedBoletoIds = new Set<string>();

  // Tenta parear cada item classificado como 'boleto' (ainda não lançado) a uma NF compatível
  for (const candidate of working) {
    if (
      candidate.status === 'lancado' ||
      candidate.status === 'aguardando' ||
      candidate.status === 'extraindo' ||
      candidate.status === 'erro' ||
      !candidate.extraction ||
      candidate.extraction.tipoArquivo !== 'boleto'
    ) {
      continue;
    }

    let bestTarget: PdfLaunchItem | null = null;
    let bestScore = -1;
    let bestReason = '';

    for (const nf of working) {
      if (nf.id === candidate.id) continue;
      if (consumedBoletoIds.has(nf.id)) continue;
      const match = scoreBoletoMatchToNf(candidate, nf);
      if (match && match.score > bestScore) {
        bestScore = match.score;
        bestTarget = nf;
        bestReason = match.reason;
      }
    }

    if (bestTarget) {
      const boletosFromCandidate: ExtractedBoletoInfo[] =
        candidate.extraction.boletos.length > 0
          ? candidate.extraction.boletos
          : [
              {
                vencimento: candidate.extraction.documento.dataVencimentoNota || '',
                valor: candidate.extraction.documento.valorLiquido || candidate.extraction.documento.valorBruto,
                linhaDigitavel: '',
                nossoNumero: '',
                numeroDocumentoRef: candidate.extraction.documento.numero || '',
                parcelaLabel: '',
              },
            ];

      bestTarget.linkedBoletos.push({
        id: candidate.id,
        file: candidate.file,
        fileName: candidate.fileName,
        objectUrl: candidate.objectUrl,
        extraction: candidate.extraction,
        boletos: boletosFromCandidate,
        matchedBy: 'auto',
        matchReason: bestReason,
      });

      // Reconstrói o rascunho da NF alvo incorporando o(s) boleto(s) recém-pareado(s)
      const matchedFav = matchFavorecidoFromExtraction(bestTarget.extraction, favorecidos);
      const rebuilt = buildDraftFromItemData({
        extraction: bestTarget.extraction!,
        linkedBoletos: bestTarget.linkedBoletos,
        condominioId: bestTarget.condominioId,
        matchedFavorecido: matchedFav,
        impostosList,
        existingDraft: bestTarget.draft,
      });
      bestTarget.draft = rebuilt.draft;
      bestTarget.pendingReasons = rebuilt.pendingReasons;
      bestTarget.boletoDivergencia = rebuilt.boletoDivergencia;
      bestTarget.status = rebuilt.pendingReasons.length > 0 ? 'pendencia' : 'pronto';

      consumedBoletoIds.add(candidate.id);
    }
  }

  const remaining = working.filter((it) => !consumedBoletoIds.has(it.id));

  // Garante código de 3 dígitos atualizado a partir do condominioId selecionado no draft
  for (const it of remaining) {
    const activeCondoId = it.draft.condominioId || it.condominioId;
    if (activeCondoId) {
      const found = condominios.find((c) => String(c.id) === String(activeCondoId));
      it.codigoCondominio3 = found ? extractCondominioCode3(found) : it.codigoCondominio3;
    } else {
      it.codigoCondominio3 = null;
    }
  }

  return sortPdfQueueByCondoCode(remaining);
}

/**
 * Ordena a fila em ordem crescente pelo código de 3 dígitos do condomínio (003, 014, 074, 238...).
 * PDFs sem condomínio identificado ficam agrupados no final.
 */
export function sortPdfQueueByCondoCode(items: PdfLaunchItem[]): PdfLaunchItem[] {
  return [...items].sort((a, b) => {
    const aCode = a.codigoCondominio3 ? parseInt(a.codigoCondominio3, 10) : Number.POSITIVE_INFINITY;
    const bCode = b.codigoCondominio3 ? parseInt(b.codigoCondominio3, 10) : Number.POSITIVE_INFINITY;
    if (aCode !== bCode) return aCode - bCode;
    return a.uploadOrder - b.uploadOrder;
  });
}
