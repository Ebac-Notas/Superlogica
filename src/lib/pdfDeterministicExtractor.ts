import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import type { CondominioItem, ImpostoItem } from '../types';
import type {
  ExtractedBoletoInfo,
  PdfDocumentType,
  PdfExtractionPayload,
  PdfLaunchDraft,
} from './pdfInvoiceService';
import { normalizeSearchText } from './stringUtils';

if (typeof window !== 'undefined') {
  try {
    GlobalWorkerOptions.workerSrc = `${import.meta.env.BASE_URL}pdf.worker.min.mjs`;
  } catch (e) {
    console.warn('[PDF.js Deterministic] Worker setup notice:', e);
  }
}

export interface PositionalWord {
  page: number; // 1-based
  text: string;
  x: number; // 0..1 normalized left
  y: number; // 0..1 normalized top (0 = top of page)
  w: number; // 0..1 normalized width
  h: number; // 0..1 normalized height
}

export interface PositionalLine {
  page: number;
  y: number; // 0..1 normalized top
  xMin: number;
  xMax: number;
  text: string;
  normText: string;
  words: PositionalWord[];
}

export interface PositionalDocumentMap {
  fileName: string;
  pageCount: number;
  ocrPages: number[];
  ocrUsed: boolean;
  lines: PositionalLine[];
  fullText: string;
  normFullText: string;
  detectedType: PdfDocumentType;
  bankCode: string;
  layoutFingerprint: string;
  layoutName: string;
  headerKeywords: string[];
}

export interface FieldRuleSelector {
  anchors: string[];
  direction?: 'same_line' | 'right' | 'below' | 'any';
  regex?: string;
  region?: {
    xMin: number;
    xMax: number;
    yMin: number;
    yMax: number;
  };
}

export interface LayoutRuleSpec {
  version?: number;
  documentType?: PdfDocumentType;
  fields?: {
    numeroDocumento?: FieldRuleSelector;
    dataEmissao?: FieldRuleSelector;
    dataVencimentoNota?: FieldRuleSelector;
    valorBruto?: FieldRuleSelector;
    valorLiquido?: FieldRuleSelector;
    tomadorCnpj?: FieldRuleSelector;
    emissorCnpj?: FieldRuleSelector;
    emissorNome?: FieldRuleSelector;
    issValor?: FieldRuleSelector;
    pccValor?: FieldRuleSelector;
    inssValor?: FieldRuleSelector;
    irValor?: FieldRuleSelector;
  };
  taxHints?: {
    issRetidoKeyword?: string;
    issNaoRetidoKeyword?: string;
  };
}

export interface PdfLayoutRuleRecord {
  id: string;
  layout_fingerprint: string;
  layout_name: string;
  document_type: PdfDocumentType;
  scope_type: 'global' | 'supplier_override';
  emissor_cnpj_optional: string | null;
  header_keywords: string[];
  rule_spec: LayoutRuleSpec;
  origin: 'operador' | 'ia_instrutora' | 'hibrido';
  version: number;
  usage_count: number;
  success_count: number;
  avg_confidence: number;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
}

export type ExtractionOrigin =
  | 'regra_layout'
  | 'parser_local'
  | 'ocr_local'
  | 'ia_fallback';

export interface MathValidationSummary {
  checked: boolean;
  valid: boolean;
  brutoMinusRetencoes: number;
  valorLiquido: number;
  somaBoletos: number;
  notes: string[];
}

export interface DeterministicExtractionOutput {
  payload: PdfExtractionPayload;
  docMap: PositionalDocumentMap;
  extractionOrigin: ExtractionOrigin;
  matchedRule: PdfLayoutRuleRecord | null;
  fieldConfidence: Record<string, number>;
  lowConfidenceFields: string[];
  mathValidation: MathValidationSummary;
  needsLearning: boolean;
}

const MAX_PAGES_TO_PARSE = 8;
const MIN_ALNUM_CHARS_FOR_DIGITAL_PAGE = 35;

const STRUCTURAL_LABEL_PATTERNS: Array<{ id: string; re: RegExp; label: string }> = [
  { id: 'nfse_df', re: /governo do distrito federal|secretaria de estado de economia|nota fiscal eletronica.*df/i, label: 'NFS-e DF (GDF)' },
  { id: 'nfse_nacional', re: /danfse|padrao nacional|sistema nacional nfs-e|chave de acesso da nfs-e/i, label: 'NFS-e Padrão Nacional' },
  { id: 'danfe_nfe', re: /danfe|documento auxiliar da nota fiscal eletronica/i, label: 'DANFE (NF-e)' },
  { id: 'nfse_generica', re: /nota fiscal de servicos|nfs-e|prefeitura municipal|issqn/i, label: 'NFS-e Municipal' },
  { id: 'fatura_locacao', re: /fatura de locacao|recibo de locacao|demonstrativo de locacao/i, label: 'Fatura / Recibo de Locação' },
  { id: 'recibo_rpa', re: /recibo de pagamento a autonomo|\brpa\b/i, label: 'RPA / Recibo' },
  { id: 'fatura_energia', re: /neoenergia|ceb distribuicao|enel|cemig|copel|cpfl|light|energia eletrica|conta de energia/i, label: 'Fatura de Energia' },
  { id: 'fatura_agua', re: /caesb|sabesp|sanepar|copasa|cedae|embasa|saneamento|conta de agua/i, label: 'Fatura de Água/Saneamento' },
  { id: 'fatura_telecom', re: /vivo|claro|tim\b|oi\s+s\.?a|algar|net\s+servicos|fatura.*telecom/i, label: 'Fatura Telecom' },
  { id: 'boleto_recibo_pagador', re: /recibo do pagador|recibo do sacado/i, label: 'Recibo do Pagador' },
  { id: 'boleto_ficha_comp', re: /ficha de compensacao|autenticacao mecanica/i, label: 'Ficha de Compensação' },
  { id: 'boleto_local_pagto', re: /local de pagamento/i, label: 'Local de Pagamento' },
  { id: 'boleto_nosso_num', re: /nosso numero/i, label: 'Nosso Número' },
  { id: 'boleto_carteira', re: /carteira/i, label: 'Carteira' },
  { id: 'boleto_especie_doc', re: /especie doc/i, label: 'Espécie Doc' },
  { id: 'boleto_uso_banco', re: /uso do banco/i, label: 'Uso do Banco' },
  { id: 'boleto_cedente', re: /beneficiario|cedente/i, label: 'Beneficiário' },
  { id: 'boleto_pagador', re: /pagador|sacado/i, label: 'Pagador' },
  { id: 'nf_prestador', re: /prestador de servicos|emitente/i, label: 'Prestador' },
  { id: 'nf_tomador', re: /tomador de servicos|destinatario\/remetente/i, label: 'Tomador' },
  { id: 'nf_discriminacao', re: /discriminacao dos servicos|dados dos produtos/i, label: 'Discriminação' },
  { id: 'nf_tributos', re: /retencoes federais|valor do iss|pis.*cofins.*csll|inss/i, label: 'Quadro de Tributos' },
];

const BANK_NAMES: Record<string, string> = {
  '001': 'Banco do Brasil',
  '033': 'Santander',
  '077': 'Banco Inter',
  '104': 'Caixa Econômica',
  '208': 'BTG Pactual',
  '237': 'Bradesco',
  '260': 'Nubank',
  '318': 'BMG',
  '336': 'C6 Bank',
  '341': 'Itaú',
  '403': 'Cora',
  '422': 'Safra',
  '748': 'Sicredi',
  '756': 'Sicoob',
};

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function fnv1aHash(str: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function onlyDigitsStr(raw?: string | null): string {
  return String(raw || '').replace(/\D/g, '');
}

// ============================================================================
// VALIDADORES MATEMÁTICOS BRASILEIROS (CPF, CNPJ, BOLETO 47 / CONVÊNIO 48)
// ============================================================================

export function isValidCpf(raw: string): boolean {
  const d = onlyDigitsStr(raw);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += parseInt(d[i], 10) * (10 - i);
  let dv1 = (sum * 10) % 11;
  if (dv1 === 10) dv1 = 0;
  if (dv1 !== parseInt(d[9], 10)) return false;

  sum = 0;
  for (let i = 0; i < 10; i++) sum += parseInt(d[i], 10) * (11 - i);
  let dv2 = (sum * 10) % 11;
  if (dv2 === 10) dv2 = 0;
  return dv2 === parseInt(d[10], 10);
}

export function isValidCnpj(raw: string): boolean {
  const d = onlyDigitsStr(raw);
  if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false;
  const w1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const w2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += parseInt(d[i], 10) * w1[i];
  const r1 = sum % 11;
  const dv1 = r1 < 2 ? 0 : 11 - r1;
  if (dv1 !== parseInt(d[12], 10)) return false;

  sum = 0;
  for (let i = 0; i < 13; i++) sum += parseInt(d[i], 10) * w2[i];
  const r2 = sum % 11;
  const dv2 = r2 < 2 ? 0 : 11 - r2;
  return dv2 === parseInt(d[13], 10);
}

function mod10Febraban(numStr: string): number {
  let sum = 0;
  let weight = 2;
  for (let i = numStr.length - 1; i >= 0; i--) {
    let prod = parseInt(numStr[i], 10) * weight;
    if (prod > 9) prod = Math.floor(prod / 10) + (prod % 10);
    sum += prod;
    weight = weight === 2 ? 1 : 2;
  }
  const rem = sum % 10;
  return rem === 0 ? 0 : 10 - rem;
}

function mod11BoletoGeral(barcode43: string): number {
  let sum = 0;
  let weight = 2;
  for (let i = barcode43.length - 1; i >= 0; i--) {
    sum += parseInt(barcode43[i], 10) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const rem = sum % 11;
  const dv = 11 - rem;
  if (dv === 0 || dv === 1 || dv === 10 || dv === 11) return 1;
  return dv;
}

function mod11Convenio(numStr: string): number {
  let sum = 0;
  let weight = 2;
  for (let i = numStr.length - 1; i >= 0; i--) {
    sum += parseInt(numStr[i], 10) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const rem = sum % 11;
  if (rem === 0 || rem === 1) return 0;
  if (rem === 10) return 1;
  return 11 - rem;
}

function addDaysUtcIso(baseIso: string, days: number): string {
  const [y, m, d] = baseIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function decodeFebrabanFatorVencimento(fator: number, referenceYear?: number): string {
  if (!Number.isFinite(fator) || fator < 1000 || fator > 9999) return '';
  // Ciclo novo FEBRABAN iniciado em 22/02/2025 com fator 1000
  const post2025Iso = addDaysUtcIso('2025-02-22', fator - 1000);
  // Ciclo antigo iniciado em 07/10/1997
  const pre2025Iso = addDaysUtcIso('1997-10-07', fator);

  const refYear = referenceYear || new Date().getFullYear();
  const postYear = parseInt(post2025Iso.slice(0, 4), 10);
  const preYear = parseInt(pre2025Iso.slice(0, 4), 10);

  if (Math.abs(postYear - refYear) <= Math.abs(preYear - refYear)) {
    return post2025Iso;
  }
  return pre2025Iso;
}

export function validateAndDecodeBoleto47(
  raw: string,
  referenceYear?: number
): {
  valid: boolean;
  linhaDigitavel: string;
  bankCode: string;
  valor: number;
  vencimento: string;
} | null {
  const d = onlyDigitsStr(raw);
  if (d.length !== 47) return null;

  const campo1 = d.slice(0, 9);
  const dv1 = parseInt(d[9], 10);
  const campo2 = d.slice(10, 20);
  const dv2 = parseInt(d[20], 10);
  const campo3 = d.slice(21, 31);
  const dv3 = parseInt(d[31], 10);
  const dvGeral = parseInt(d[32], 10);

  if (mod10Febraban(campo1) !== dv1) return null;
  if (mod10Febraban(campo2) !== dv2) return null;
  if (mod10Febraban(campo3) !== dv3) return null;

  const barcodeWithoutDv =
    d.slice(0, 4) +
    d.slice(33, 47) +
    d.slice(4, 9) +
    d.slice(10, 20) +
    d.slice(21, 31);

  if (mod11BoletoGeral(barcodeWithoutDv) !== dvGeral) return null;

  const fator = parseInt(d.slice(33, 37), 10);
  const valorCents = parseInt(d.slice(37, 47), 10);
  const valor = round2(valorCents / 100);
  const vencimento = fator >= 1000 ? decodeFebrabanFatorVencimento(fator, referenceYear) : '';

  return {
    valid: true,
    linhaDigitavel: d,
    bankCode: d.slice(0, 3),
    valor,
    vencimento,
  };
}

export function validateAndDecodeConvenio48(raw: string): {
  valid: boolean;
  linhaDigitavel: string;
  bankCode: string;
  valor: number;
  vencimento: string;
} | null {
  const d = onlyDigitsStr(raw);
  if (d.length !== 48 || d[0] !== '8') return null;

  const valorRef = d[2];
  if (!['6', '7', '8', '9'].includes(valorRef)) return null;
  const useMod10 = valorRef === '6' || valorRef === '7';

  const blocks = [
    { data: d.slice(0, 11), dv: parseInt(d[11], 10) },
    { data: d.slice(12, 23), dv: parseInt(d[23], 10) },
    { data: d.slice(24, 35), dv: parseInt(d[35], 10) },
    { data: d.slice(36, 47), dv: parseInt(d[47], 10) },
  ];

  for (const b of blocks) {
    const calc = useMod10 ? mod10Febraban(b.data) : mod11Convenio(b.data);
    if (calc !== b.dv) return null;
  }

  const barcode44 = blocks.map((b) => b.data).join('');
  const valor =
    valorRef === '6' || valorRef === '8'
      ? round2(parseInt(barcode44.slice(4, 15), 10) / 100)
      : 0;

  return {
    valid: true,
    linhaDigitavel: d,
    bankCode: `8${d[1]}0`,
    valor,
    vencimento: '',
  };
}

// ============================================================================
// CAMADA 1: EXTRAÇÃO POSICIONAL PDF.JS + FALLBACK OCR LOCAL (TESSERACT.JS)
// ============================================================================

function groupWordsToLines(words: PositionalWord[], yTolerance = 0.0045): PositionalLine[] {
  if (words.length === 0) return [];

  // Ordenação estritamente transitiva por página -> Y -> X
  const sorted = [...words].sort((a, b) =>
    a.page !== b.page ? a.page - b.page : a.y !== b.y ? a.y - b.y : a.x - b.x
  );

  interface RawGroup {
    page: number;
    ySum: number;
    words: PositionalWord[];
  }

  const rawGroups: RawGroup[] = [];

  for (const w of sorted) {
    let targetGroup: RawGroup | null = null;
    let bestYDiff = Number.POSITIVE_INFINITY;

    // Procura entre os últimos grupos da mesma página o mais próximo verticalmente sem sobreposição horizontal
    for (let gIdx = rawGroups.length - 1; gIdx >= 0; gIdx--) {
      const grp = rawGroups[gIdx];
      if (grp.page !== w.page) break;
      const grpAvgY = grp.ySum / grp.words.length;
      const yDiff = Math.abs(w.y - grpAvgY);
      if (yDiff > yTolerance * 2.5) break;
      if (yDiff > yTolerance) continue;

      // Duas palavras na mesma coordenada X em linhas empilhadas (rótulo acima do valor) NUNCA pertencem à mesma linha
      const overlapsHorizontally = grp.words.some((cw) => {
        if (Math.abs(w.y - cw.y) < 0.0015) return false;
        const overlap = Math.min(cw.x + cw.w, w.x + w.w) - Math.max(cw.x, w.x);
        return overlap > 0.004;
      });
      if (overlapsHorizontally) continue;

      if (yDiff < bestYDiff) {
        bestYDiff = yDiff;
        targetGroup = grp;
      }
    }

    if (targetGroup) {
      targetGroup.words.push(w);
      targetGroup.ySum += w.y;
    } else {
      rawGroups.push({ page: w.page, ySum: w.y, words: [w] });
    }
  }

  return rawGroups
    .map((grp) => {
      const ordered = grp.words.sort((a, b) => a.x - b.x);
      let joined = '';
      for (let i = 0; i < ordered.length; i++) {
        const w = ordered[i];
        if (i > 0) {
          const prev = ordered[i - 1];
          const gap = w.x - (prev.x + prev.w);
          if (gap > 0.0025 || (!joined.endsWith(' ') && !w.text.startsWith(' '))) {
            joined += ' ';
          }
        }
        joined += w.text;
      }
      const cleanText = joined.replace(/\s+/g, ' ').trim();
      return {
        page: ordered[0].page,
        y: grp.ySum / ordered.length,
        xMin: Math.min(...ordered.map((w) => w.x)),
        xMax: Math.max(...ordered.map((w) => w.x + w.w)),
        text: cleanText,
        normText: normalizeSearchText(cleanText),
        words: ordered,
      };
    })
    .filter((l) => l.text.length > 0)
    .sort((a, b) => (a.page !== b.page ? a.page - b.page : a.y - b.y));
}

type PdfJsPageLike = Awaited<
  ReturnType<Awaited<ReturnType<typeof getDocument>['promise']>['getPage']>
>;

interface TesseractWordLike {
  text?: string;
  bbox?: { x0?: number; y0?: number; x1?: number; y1?: number };
}

interface TesseractRecognizeResultLike {
  data?: {
    words?: TesseractWordLike[];
    text?: string;
  };
}

interface TesseractWorkerLike {
  recognize: (image: HTMLCanvasElement) => Promise<TesseractRecognizeResultLike>;
  terminate: () => Promise<unknown>;
}

interface TesseractModuleLike {
  createWorker?: (lang: string) => Promise<TesseractWorkerLike>;
  default?: {
    createWorker?: (lang: string) => Promise<TesseractWorkerLike>;
  };
}

interface PdfJsTextItemLike {
  str?: string;
  transform?: number[];
  width?: number;
  height?: number;
}

async function runOcrOnPdfPage(
  page: PdfJsPageLike,
  pageNumber: number
): Promise<PositionalWord[]> {
  if (typeof document === 'undefined') return [];
  const scale = 2.0;
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  const ctx = canvas.getContext('2d');
  if (!ctx) return [];

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvasContext: ctx, canvas, viewport }).promise;

  const tesseractMod = (await import('tesseract.js')) as unknown as TesseractModuleLike;
  const createWorker = tesseractMod.createWorker || tesseractMod.default?.createWorker;
  if (!createWorker) return [];

  const worker = await createWorker('por');
  try {
    const result = await worker.recognize(canvas);
    const ocrWords: TesseractWordLike[] = result?.data?.words || [];
    const out: PositionalWord[] = [];

    if (ocrWords.length > 0) {
      for (const w of ocrWords) {
        const txt = String(w?.text || '').trim();
        if (!txt) continue;
        const bbox = w.bbox || {};
        const x0 = Number(bbox.x0 || 0);
        const y0 = Number(bbox.y0 || 0);
        const x1 = Number(bbox.x1 || x0 + 10);
        const y1 = Number(bbox.y1 || y0 + 10);
        out.push({
          page: pageNumber,
          text: txt,
          x: Math.max(0, Math.min(1, x0 / canvas.width)),
          y: Math.max(0, Math.min(1, y0 / canvas.height)),
          w: Math.max(0.002, Math.min(1, (x1 - x0) / canvas.width)),
          h: Math.max(0.005, Math.min(1, (y1 - y0) / canvas.height)),
        });
      }
    } else if (result?.data?.text) {
      // Fallback linha a linha se o worker não retornar bounding boxes por palavra
      const rawLines = String(result.data.text)
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      rawLines.forEach((lineTxt, idx) => {
        out.push({
          page: pageNumber,
          text: lineTxt,
          x: 0.05,
          y: Math.min(0.98, (idx + 0.5) / Math.max(rawLines.length, 1)),
          w: 0.9,
          h: 0.015,
        });
      });
    }
    return out;
  } finally {
    await worker.terminate().catch(() => {});
    canvas.width = 0;
    canvas.height = 0;
  }
}

function extractBoletosFromText(fullText: string, lines: PositionalLine[], referenceYear?: number): ExtractedBoletoInfo[] {
  const found = new Map<string, ExtractedBoletoInfo>();
  const sources = [fullText, ...lines.map((l) => l.text)];

  const regex47 =
    /\b\d{5}[.\s-]?\d{5}[\s.-]?\d{5}[.\s-]?\d{6}[\s.-]?\d{5}[.\s-]?\d{6}[\s.-]?\d[\s.-]?\d{14}\b/g;
  const regex48 =
    /\b8\d{10}[\s.-]?\d[\s.-]?\d{11}[\s.-]?\d[\s.-]?\d{11}[\s.-]?\d[\s.-]?\d{11}[\s.-]?\d\b/g;

  for (const src of sources) {
    const m47 = src.match(regex47) || [];
    for (const raw of m47) {
      const dec = validateAndDecodeBoleto47(raw, referenceYear);
      if (dec && !found.has(dec.linhaDigitavel)) {
        found.set(dec.linhaDigitavel, {
          vencimento: dec.vencimento,
          valor: dec.valor,
          linhaDigitavel: dec.linhaDigitavel,
          nossoNumero: '',
          numeroDocumentoRef: '',
          parcelaLabel: '',
        });
      }
    }

    const m48 = src.match(regex48) || [];
    for (const raw of m48) {
      const dec = validateAndDecodeConvenio48(raw);
      if (dec && !found.has(dec.linhaDigitavel)) {
        found.set(dec.linhaDigitavel, {
          vencimento: dec.vencimento,
          valor: dec.valor,
          linhaDigitavel: dec.linhaDigitavel,
          nossoNumero: '',
          numeroDocumentoRef: '',
          parcelaLabel: '',
        });
      }
    }
  }

  // Enriquecer cada boleto com Nosso Número / Nº Documento / Parcela encontrados nas linhas próximas
  const list = Array.from(found.values());
  for (const bol of list) {
    const lineIdx = lines.findIndex((l) => onlyDigitsStr(l.text).includes(bol.linhaDigitavel.slice(0, 20)));
    const scopeLines =
      lineIdx >= 0
        ? lines.slice(Math.max(0, lineIdx - 4), Math.min(lines.length, lineIdx + 35))
        : lines;

    for (let i = 0; i < scopeLines.length; i++) {
      const l = scopeLines[i];
      if (!bol.nossoNumero && /nosso\s*n[uú]mero/i.test(l.text)) {
        const cand = extractTokenAfterAnchor(scopeLines, i, /nosso\s*n[uú]mero/i, /[0-9][0-9./-]{3,24}/);
        if (cand) bol.nossoNumero = cand;
      }
      if (!bol.numeroDocumentoRef && /n[º°o.]*\s*(?:do\s*)?documento/i.test(l.text)) {
        const cand = extractTokenAfterAnchor(
          scopeLines,
          i,
          /n[º°o.]*\s*(?:do\s*)?documento/i,
          /[A-Z0-9][A-Z0-9./-]{1,20}/i
        );
        if (cand && !/^(r\$|dm|ds|nf|reais|real)$/i.test(cand)) {
          bol.numeroDocumentoRef = cand;
        }
      }
      if (!bol.parcelaLabel) {
        const pm = l.text.match(/parcela\s*[:#-]?\s*(\d{1,2}\s*\/\s*\d{1,2})/i);
        if (pm) bol.parcelaLabel = pm[1].replace(/\s+/g, '');
      }
      // Se convênio 48 dígitos (sem fator de vencimento no código), tenta pegar vencimento no texto próximo
      if (!bol.vencimento && /vencimento/i.test(l.text)) {
        const dt = extractDateNearLine(scopeLines, i, /vencimento/i);
        if (dt) bol.vencimento = dt;
      }
    }
  }

  return list;
}

/**
 * Calcula assinatura estrutural do layout INDEPENDENTE de fornecedor.
 * Para boletos do mesmo banco com layouts diferentes, inclui também a geometria/assinatura
 * dos rótulos estruturais presentes — garantindo fingerprints distintos e sem sobrescrita.
 */
function computeStructuralFingerprint(
  lines: PositionalLine[],
  fullText: string,
  boletos: ExtractedBoletoInfo[]
): {
  detectedType: PdfDocumentType;
  bankCode: string;
  layoutFingerprint: string;
  layoutName: string;
  headerKeywords: string[];
} {
  const norm = normalizeSearchText(fullText);
  const hasBoleto =
    boletos.length > 0 ||
    /ficha de compensacao|linha digitavel|local de pagamento|nosso numero/.test(norm);
  const hasNf =
    /nota fiscal|nfs-e|danfe|danfse|tomador de servicos|prestador de servicos|discriminacao dos servicos|valor dos servicos|issqn|fatura de locacao|recibo de pagamento/.test(
      norm
    );

  let detectedType: PdfDocumentType = 'outro';
  if (hasNf && hasBoleto) detectedType = 'nf_com_boleto';
  else if (hasNf) detectedType = 'nota_fiscal';
  else if (hasBoleto) detectedType = 'boleto';

  const bankCode = boletos[0]?.linhaDigitavel
    ? boletos[0].linhaDigitavel.startsWith('8')
      ? `8${boletos[0].linhaDigitavel[1]}0`
      : boletos[0].linhaDigitavel.slice(0, 3)
    : '';

  const matchedTags: string[] = [];
  let primaryHumanLabel = '';

  for (const pat of STRUCTURAL_LABEL_PATTERNS) {
    if (pat.re.test(norm)) {
      matchedTags.push(pat.id);
      if (
        !primaryHumanLabel &&
        !pat.id.startsWith('boleto_') &&
        !pat.id.startsWith('nf_')
      ) {
        primaryHumanLabel = pat.label;
      }
    }
  }

  // Extrai cabeçalhos/rótulos estáticos das primeiras linhas (removendo números, datas e nomes variáveis)
  const topLines = lines.filter((l) => l.page === 1 && l.y <= 0.35).slice(0, 14);
  const staticStructureTokens: string[] = [];
  for (const l of topLines) {
    // Mantém apenas rótulos estruturais curtos conhecidos ou posições quantizadas de rótulos
    const stripped = l.normText
      .replace(/\b\d[\d./-]*\b/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (
      /nota fiscal|prefeitura|danfe|danfse|secretaria|recibo|fatura|boleto|beneficiario|pagador|sacado|cedente|prestador|tomador|vencimento|valor|nosso numero|local de pagamento|ficha de compensacao|autenticacao|discriminacao/.test(
        stripped
      )
    ) {
      const yBucket = Math.round(l.y * 10); // quantização 10% vertical diferencia layouts diferentes do mesmo banco
      const xBucket = Math.round(l.xMin * 4); // quantização 25% horizontal
      const compactWords = stripped
        .split(' ')
        .filter((w) => w.length >= 3)
        .slice(0, 5)
        .join('_');
      if (compactWords) {
        staticStructureTokens.push(`${xBucket}:${yBucket}:${compactWords}`);
      }
    }
  }

  // Para boletos, inclui posição aproximada dos campos-chave da ficha (diferencia layouts diferentes do mesmo banco!)
  const boletoGeomTokens: string[] = [];
  if (hasBoleto) {
    const keyMarkers = [
      { k: 'lp', re: /local de pagamento/ },
      { k: 'vc', re: /vencimento/ },
      { k: 'nn', re: /nosso numero/ },
      { k: 'nd', re: /numero do documento|n[oº] do documento/ },
      { k: 'ca', re: /carteira/ },
      { k: 'rp', re: /recibo do pagador|recibo do sacado/ },
      { k: 'fc', re: /ficha de compensacao/ },
    ];
    for (const mk of keyMarkers) {
      const hit = lines.find((l) => mk.re.test(l.normText));
      if (hit) {
        boletoGeomTokens.push(`${mk.k}@${Math.round(hit.xMin * 4)}x${Math.round(hit.y * 10)}`);
      }
    }
  }

  const signatureSeed = [
    detectedType,
    bankCode || 'nobank',
    matchedTags.sort().join(','),
    Array.from(new Set(staticStructureTokens)).sort().slice(0, 12).join('|'),
    boletoGeomTokens.sort().join('|'),
  ].join('::');

  const shortHash = fnv1aHash(signatureSeed);
  const prefix =
    detectedType === 'boleto' && bankCode
      ? `bol_${bankCode}`
      : detectedType === 'nf_com_boleto' && bankCode
        ? `nfbol_${bankCode}`
        : matchedTags[0] || detectedType;

  const layoutFingerprint = `${prefix}_${shortHash}`;

  const bankLabel = bankCode ? BANK_NAMES[bankCode] || `Banco ${bankCode}` : '';
  let layoutName = primaryHumanLabel;
  if (!layoutName) {
    if (detectedType === 'boleto') {
      layoutName = bankLabel ? `Boleto ${bankLabel} (#${shortHash.slice(0, 4)})` : `Boleto Bancário (#${shortHash.slice(0, 4)})`;
    } else if (detectedType === 'nf_com_boleto') {
      layoutName = bankLabel
        ? `Nota Fiscal + Boleto ${bankLabel} (#${shortHash.slice(0, 4)})`
        : `Nota Fiscal + Boleto (#${shortHash.slice(0, 4)})`;
    } else if (detectedType === 'nota_fiscal') {
      layoutName = `Nota Fiscal / Fatura (#${shortHash.slice(0, 4)})`;
    } else {
      layoutName = `Documento (#${shortHash.slice(0, 4)})`;
    }
  } else if (detectedType === 'nf_com_boleto' && bankLabel) {
    layoutName = `${layoutName} + Boleto ${bankLabel}`;
  }

  return {
    detectedType,
    bankCode,
    layoutFingerprint,
    layoutName,
    headerKeywords: Array.from(new Set([...matchedTags, ...(bankCode ? [`bank_${bankCode}`] : [])])),
  };
}

export async function extractPositionalDocument(
  file: File,
  onProgress?: (label: string) => void
): Promise<PositionalDocumentMap> {
  onProgress?.('Lendo camadas de texto do PDF...');
  const arrayBuffer = await file.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);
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

  const loadingTask = getDocument({ data: bytes });
  const pdf = await loadingTask.promise;
  const numPages = Math.min(pdf.numPages || 1, MAX_PAGES_TO_PARSE);

  const allWords: PositionalWord[] = [];
  const ocrPages: number[] = [];

  for (let p = 1; p <= numPages; p++) {
    const page = await pdf.getPage(p);
    const viewport = page.getViewport({ scale: 1 });
    const pageW = Math.max(1, viewport.width);
    const pageH = Math.max(1, viewport.height);

    const textContent = await page.getTextContent();
    const pageWords: PositionalWord[] = [];

    for (const item of textContent.items as PdfJsTextItemLike[]) {
      if (!item || typeof item.str !== 'string') continue;
      const txt = item.str.trim();
      if (!txt) continue;
      const tx = Array.isArray(item.transform) ? item.transform : [1, 0, 0, 1, 0, 0];
      const rawX = Number(tx[4] || 0);
      const rawY = Number(tx[5] || 0);
      const rawW = Math.max(2, Number(item.width || txt.length * 4));
      const rawH = Math.max(6, Number(item.height || Math.abs(tx[3] || 10)));

      // Converte origem PDF (inferior-esquerdo) para top-down normalizado (0..1)
      const normX = Math.max(0, Math.min(1, rawX / pageW));
      const normY = Math.max(0, Math.min(1, (pageH - rawY) / pageH));

      pageWords.push({
        page: p,
        text: txt,
        x: normX,
        y: normY,
        w: Math.max(0.002, Math.min(1, rawW / pageW)),
        h: Math.max(0.004, Math.min(1, rawH / pageH)),
      });
    }

    const alnumChars = pageWords
      .map((w) => w.text)
      .join('')
      .replace(/[^a-zA-Z0-9]/g, '').length;

    if (alnumChars < MIN_ALNUM_CHARS_FOR_DIGITAL_PAGE) {
      // Página escaneada / imagem: ativa OCR local automaticamente apenas nesta página
      onProgress?.(`PDF escaneado detectado — executando OCR local (pág. ${p}/${numPages})...`);
      try {
        const ocrWords = await runOcrOnPdfPage(page, p);
        if (ocrWords.length > 0) {
          ocrPages.push(p);
          allWords.push(...ocrWords);
        } else {
          allWords.push(...pageWords);
        }
      } catch (ocrErr) {
        console.warn(`[OCR Local] Falha na página ${p}:`, ocrErr);
        allWords.push(...pageWords);
      }
    } else {
      allWords.push(...pageWords);
    }
  }

  const lines = groupWordsToLines(allWords);
  const fullText = lines.map((l) => l.text).join('\n');
  const normFullText = normalizeSearchText(fullText);

  const prelimBoletos = extractBoletosFromText(fullText, lines);
  const fingerprintInfo = computeStructuralFingerprint(lines, fullText, prelimBoletos);

  return {
    fileName: file.name,
    pageCount: pdf.numPages || numPages,
    ocrPages,
    ocrUsed: ocrPages.length > 0,
    lines,
    fullText,
    normFullText,
    ...fingerprintInfo,
  };
}

// ============================================================================
// AUXILIARES DE EXTRAÇÃO POR ÂNCORA E REGEX SEGURO
// ============================================================================

function parseMoneyString(raw?: string | null): number {
  if (!raw) return 0;
  const s = String(raw).trim().replace(/[^0-9.,-]/g, '');
  if (!s) return 0;
  let val = 0;
  if (s.includes(',') && s.includes('.')) {
    val =
      s.lastIndexOf(',') > s.lastIndexOf('.')
        ? parseFloat(s.replace(/\./g, '').replace(',', '.'))
        : parseFloat(s.replace(/,/g, ''));
  } else if (s.includes(',')) {
    val = parseFloat(s.replace(',', '.'));
  } else {
    val = parseFloat(s);
  }
  return Number.isFinite(val) && val >= 0 ? round2(val) : 0;
}

function parseBrDateToIso(raw?: string | null): string {
  if (!raw) return '';
  const m = String(raw).match(/\b(\d{2})[\/.-](\d{2})[\/.-](\d{4})\b/);
  if (!m) return '';
  const dd = parseInt(m[1], 10);
  const mm = parseInt(m[2], 10);
  const yyyy = parseInt(m[3], 10);
  if (yyyy < 2010 || yyyy > 2099 || mm < 1 || mm > 12 || dd < 1 || dd > 31) return '';
  return `${yyyy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

function compileSafeRegex(pattern?: string): RegExp | null {
  if (!pattern || pattern.length > 160) return null;
  // Bloqueia quantificadores aninhados potencialmente custosos (ReDoS)
  if (/(\+|\*|\{)\s*\)(\+|\*|\{)/.test(pattern)) return null;
  try {
    return new RegExp(pattern, 'i');
  } catch {
    return null;
  }
}

/**
 * Constrói os intervalos exatos de caracteres [start, end] de cada `PositionalWord` dentro de `line.text`,
 * eliminando qualquer deriva de índice causada por palavras sem espaço intermediário ou espaços colapsados.
 */
function buildWordCharSpans(line: PositionalLine): Array<{
  word: PositionalWord;
  wIdx: number;
  start: number;
  end: number;
}> {
  const spans: Array<{ word: PositionalWord; wIdx: number; start: number; end: number }> = [];
  if (!line.words || line.words.length === 0) return spans;

  let searchFrom = 0;
  for (let wIdx = 0; wIdx < line.words.length; wIdx++) {
    const w = line.words[wIdx];
    const cleanW = w.text.replace(/\s+/g, ' ').trim();
    if (!cleanW) continue;
    let idx = line.text.indexOf(cleanW, searchFrom);
    if (idx < 0) {
      idx = line.text.toLowerCase().indexOf(cleanW.toLowerCase(), searchFrom);
    }
    if (idx < 0) {
      idx = searchFrom;
    }
    const end = idx + cleanW.length;
    spans.push({ word: w, wIdx, start: idx, end });
    searchFrom = end;
  }
  return spans;
}

/**
 * Localiza o intervalo horizontal [xMin, xMax] de um trecho em `line.text` usando os spans reais das palavras
 * e descobre o início da próxima coluna à direita (se houver) para não cruzar colunas em tabelas.
 */
function locateAnchorHorizontalBounds(
  line: PositionalLine,
  matchStart: number,
  matchEnd: number
): { anchorXMin: number; anchorXMax: number; nextColXMin: number | null } | null {
  const spans = buildWordCharSpans(line);
  if (spans.length === 0) return null;

  let anchorXMin = Number.POSITIVE_INFINITY;
  let anchorXMax = Number.NEGATIVE_INFINITY;
  let lastMatchedWordIdx = -1;

  for (const sp of spans) {
    if (sp.end > matchStart && sp.start < matchEnd) {
      if (sp.word.x < anchorXMin) anchorXMin = sp.word.x;
      if (sp.word.x + sp.word.w > anchorXMax) anchorXMax = sp.word.x + sp.word.w;
      lastMatchedWordIdx = sp.wIdx;
    }
  }

  if (!Number.isFinite(anchorXMin) || !Number.isFinite(anchorXMax)) {
    return null;
  }

  // Detecta próxima coluna à direita (salto horizontal >= 0.032 após a âncora)
  let nextColXMin: number | null = null;
  if (lastMatchedWordIdx >= 0 && lastMatchedWordIdx + 1 < line.words.length) {
    let prevRight = anchorXMax;
    for (let j = lastMatchedWordIdx + 1; j < line.words.length; j++) {
      const nw = line.words[j];
      if (nw.x - prevRight >= 0.032) {
        nextColXMin = nw.x;
        break;
      }
      prevRight = Math.max(prevRight, nw.x + nw.w);
    }
  }

  return { anchorXMin, anchorXMax, nextColXMin };
}

/**
 * Localiza o intervalo horizontal de uma âncora normalizada (sem acento/caixa) diretamente nas palavras da linha,
 * evitando divergência entre índices de `line.normText` e `line.text`.
 */
function locateNormalizedAnchorBounds(
  line: PositionalLine,
  normAnchor: string
): { anchorXMin: number; anchorXMax: number; nextColXMin: number | null } | null {
  if (!line.words || line.words.length === 0 || !normAnchor) return null;
  const anchorTokens = normAnchor.split(/\s+/).filter(Boolean);
  if (anchorTokens.length === 0) return null;

  // Constrói lista plana de sub-tokens normalizados preservando referência à palavra original
  const flatTokens: Array<{ tok: string; wIdx: number }> = [];
  line.words.forEach((w, wIdx) => {
    const parts = normalizeSearchText(w.text).split(/\s+/).filter(Boolean);
    for (const p of parts) {
      flatTokens.push({ tok: p, wIdx });
    }
  });

  for (let i = 0; i <= flatTokens.length - anchorTokens.length; i++) {
    let allMatch = true;
    for (let k = 0; k < anchorTokens.length; k++) {
      if (!flatTokens[i + k].tok.includes(anchorTokens[k])) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) {
      const firstWIdx = flatTokens[i].wIdx;
      const lastWIdx = flatTokens[i + anchorTokens.length - 1].wIdx;
      let anchorXMin = Number.POSITIVE_INFINITY;
      let anchorXMax = Number.NEGATIVE_INFINITY;
      for (let wi = firstWIdx; wi <= lastWIdx; wi++) {
        const w = line.words[wi];
        if (w.x < anchorXMin) anchorXMin = w.x;
        if (w.x + w.w > anchorXMax) anchorXMax = w.x + w.w;
      }
      let nextColXMin: number | null = null;
      let prevRight = anchorXMax;
      for (let j = lastWIdx + 1; j < line.words.length; j++) {
        const nw = line.words[j];
        if (nw.x - prevRight >= 0.032) {
          nextColXMin = nw.x;
          break;
        }
        prevRight = Math.max(prevRight, nw.x + nw.w);
      }
      return { anchorXMin, anchorXMax, nextColXMin };
    }
  }

  return null;
}

/**
 * Filtra as palavras de uma linha que pertencem à mesma coluna horizontal de uma âncora acima.
 */
function getColumnScopedLineText(
  targetLine: PositionalLine,
  bounds: { anchorXMin: number; anchorXMax: number; nextColXMin: number | null } | null
): string {
  if (!bounds || !targetLine.words || targetLine.words.length === 0) {
    return targetLine.text;
  }

  const colLeft = Math.max(0, bounds.anchorXMin - 0.04);
  const colRight =
    bounds.nextColXMin !== null
      ? Math.max(bounds.anchorXMax + 0.025, bounds.nextColXMin - 0.01)
      : Math.min(1, Math.max(bounds.anchorXMax + 0.14, bounds.anchorXMin + 0.28));

  const matched = targetLine.words.filter((w) => {
    const center = w.x + w.w / 2;
    return (
      (w.x >= colLeft && w.x <= colRight) ||
      (center >= colLeft && center <= colRight)
    );
  });

  if (matched.length === 0) return '';
  return matched.map((w) => w.text).join(' ').trim();
}

function extractTokenAfterAnchor(
  lines: PositionalLine[],
  lineIdx: number,
  anchorRe: RegExp,
  tokenRe: RegExp
): string {
  const line = lines[lineIdx];
  if (!line) return '';
  const m = line.text.match(anchorRe);
  if (!m || m.index === undefined) return '';

  const matchStart = m.index;
  const matchEnd = matchStart + m[0].length;
  const bounds = locateAnchorHorizontalBounds(line, matchStart, matchEnd);

  // 1. Tenta na mesma linha à direita da âncora, mas sem invadir a coluna seguinte
  if (bounds) {
    const sameLineRightWords = line.words.filter((w) => {
      if (w.x < bounds.anchorXMax - 0.005) return false;
      if (bounds.nextColXMin !== null && w.x >= bounds.nextColXMin - 0.005) return false;
      return true;
    });
    if (sameLineRightWords.length > 0) {
      const tailSameCol = sameLineRightWords.map((w) => w.text).join(' ');
      const hit = tailSameCol.match(tokenRe);
      if (hit) return (hit[1] || hit[0]).trim();
    }
  } else {
    const after = line.text.slice(matchEnd);
    const hit = after.match(tokenRe);
    if (hit) return (hit[1] || hit[0]).trim();
  }

  // 2. Tenta na linha logo abaixo alinhada à MESMA coluna horizontal (DANFSe, NFS-e, DANFE, Boletos)
  for (let delta = 1; delta <= 2; delta++) {
    const next = lines[lineIdx + delta];
    if (!next || next.page !== line.page) break;
    if (next.y - line.y > 0.05) break;

    const scopedText = getColumnScopedLineText(next, bounds);
    if (scopedText) {
      const hit = scopedText.match(tokenRe);
      if (hit) return (hit[1] || hit[0]).trim();
      // Se a célula imediatamente abaixo tem traço explícito ("-") ou valor não-numérico, para de descer
      if (delta === 1 && (/^[-–—]+$/.test(scopedText) || /[A-Za-zÀ-ÿ]{3,}/.test(scopedText))) {
        return '';
      }
    }
  }

  return '';
}

function extractColumnTextBelowAnchor(
  lines: PositionalLine[],
  lineIdx: number,
  anchorRe: RegExp
): string {
  const line = lines[lineIdx];
  if (!line) return '';
  const m = line.text.match(anchorRe);
  if (!m || m.index === undefined) return '';
  const bounds = locateAnchorHorizontalBounds(line, m.index, m.index + m[0].length);

  if (bounds) {
    const sameColRight = line.words
      .filter((w) => {
        if (w.x < bounds.anchorXMax - 0.005) return false;
        if (bounds.nextColXMin !== null && w.x >= bounds.nextColXMin - 0.005) return false;
        return true;
      })
      .map((w) => w.text)
      .join(' ')
      .replace(/^[:\-\s]+/, '')
      .trim();
    if (sameColRight.length >= 2) return sameColRight;
  }

  for (let delta = 1; delta <= 2; delta++) {
    const next = lines[lineIdx + delta];
    if (!next || next.page !== line.page || next.y - line.y > 0.05) break;
    const txt = getColumnScopedLineText(next, bounds);
    if (txt) return txt;
  }
  return '';
}

function extractDateNearLine(lines: PositionalLine[], lineIdx: number, anchorRe: RegExp): string {
  const tok = extractTokenAfterAnchor(lines, lineIdx, anchorRe, /(\d{2}[\/.-]\d{2}[\/.-]\d{4})/);
  return parseBrDateToIso(tok);
}

function extractMoneyNearLine(lines: PositionalLine[], lineIdx: number, anchorRe: RegExp): number {
  const tok = extractTokenAfterAnchor(
    lines,
    lineIdx,
    anchorRe,
    /(?:R\$\s*)?(\d{1,3}(?:\.\d{3})*,\d{2}|\d+,\d{2})/
  );
  return parseMoneyString(tok);
}

const TOXIC_DOC_NUMBER_ANCHOR_RE =
  /chave\s*de\s*acesso|codigo\s*de\s*verificacao|codigo\s*ibge|inscricao|cnae|\bcep\b|telefone|processo|protocolo|cnpj|cpf/i;

const VALID_DUE_DATE_ANCHOR_RE =
  /vencimento|vcto|vencto|pagar\s*ate|data\s*limite|dt\.?\s*venc/i;

const FORBIDDEN_GROSS_ANCHOR_RE =
  /valor\s*liquido|liquido\s*da\s*nfs|valor\s*a\s*pagar|desconto|deducoes|exclusoes|reducoes|issqn\s*apurado/i;

function applyFieldRuleSelector(
  docMap: PositionalDocumentMap,
  selector: FieldRuleSelector | undefined,
  valueType: 'money' | 'date' | 'doc_number' | 'cnpj_cpf' | 'text',
  options?: { requiredAnchorRe?: RegExp; forbiddenAnchorRe?: RegExp }
): string {
  if (!selector || !Array.isArray(selector.anchors) || selector.anchors.length === 0) {
    return '';
  }

  const normAnchors = selector.anchors
    .map((a) => normalizeSearchText(a))
    .filter((a) => a.length >= 2);
  if (normAnchors.length === 0) return '';

  // Guarda de segurança contra regras antigas/tóxicas
  if (options?.forbiddenAnchorRe && normAnchors.every((a) => options.forbiddenAnchorRe!.test(a))) {
    return '';
  }
  if (options?.requiredAnchorRe && !normAnchors.some((a) => options.requiredAnchorRe!.test(a))) {
    return '';
  }

  const defaultRe: Record<typeof valueType, RegExp> = {
    money: /(?:R\$\s*)?(\d{1,3}(?:\.\d{3})*,\d{2}|\d+,\d{2})/,
    date: /(\d{2}[\/.-]\d{2}[\/.-]\d{4})/,
    doc_number: /(?:^|[^\d])0*([0-9]{1,10}(?:[/-][0-9]{1,4})?)(?:$|[^\d])/,
    cnpj_cpf: /(\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}|\d{3}\.?\d{3}\.?\d{3}-?\d{2})/,
    text: /([A-Za-zÀ-ÿ0-9][A-Za-zÀ-ÿ0-9 .,&/-]{2,80})/,
  };

  const customRe = compileSafeRegex(selector.regex);
  const valueRe = customRe || defaultRe[valueType];

  let bestValue = '';
  let bestScore = -1;

  for (let i = 0; i < docMap.lines.length; i++) {
    const line = docMap.lines[i];
    const matchedAnchor = normAnchors.find((anc) => line.normText.includes(anc));
    if (!matchedAnchor) continue;
    if (options?.forbiddenAnchorRe && options.forbiddenAnchorRe.test(matchedAnchor)) continue;

    let score = 20;
    const anchorBounds = locateNormalizedAnchorBounds(line, matchedAnchor);

    if (selector.region) {
      const r = selector.region;
      if (line.y >= r.yMin - 0.08 && line.y <= r.yMax + 0.08) score += 25;
      const refX = anchorBounds ? anchorBounds.anchorXMin : line.xMin;
      if (refX >= r.xMin - 0.15 && refX <= r.xMax + 0.15) score += 15;
    }

    const dir = selector.direction || 'any';
    let candidate = '';

    // 1. Mesma linha / à direita do rótulo (respeitando coluna)
    if (dir === 'same_line' || dir === 'right' || dir === 'any') {
      const rawTail = anchorBounds
        ? line.words
            .filter((w) => {
              if (w.x < anchorBounds.anchorXMax - 0.005) return false;
              if (anchorBounds.nextColXMin !== null && w.x >= anchorBounds.nextColXMin - 0.005) {
                return false;
              }
              return true;
            })
            .map((w) => w.text)
            .join(' ')
        : '';
      const m = rawTail.match(valueRe);
      if (m) {
        candidate = (m[1] || m[0]).trim();
        if (dir === 'same_line' || dir === 'right') score += 20;
      }
    }

    // 2. Linha logo abaixo (alinhada à coluna real da âncora; ignora título centralizado em outra coluna)
    if (!candidate && (dir === 'below' || dir === 'any')) {
      for (let delta = 1; delta <= 2; delta++) {
        const below = docMap.lines[i + delta];
        if (!below || below.page !== line.page) break;
        if (below.y - line.y > 0.055) break;

        let scopedText = anchorBounds
          ? getColumnScopedLineText(below, anchorBounds)
          : selector.region
            ? below.words
                .filter(
                  (w) =>
                    w.x >= selector.region!.xMin - 0.06 &&
                    w.x <= selector.region!.xMax + 0.1
                )
                .map((w) => w.text)
                .join(' ')
            : below.text;

        if (!scopedText) continue;

        const m = scopedText.match(valueRe);
        if (m) {
          candidate = (m[1] || m[0]).trim();
          if (dir === 'below') score += 20;
          break;
        }
        // Se a célula imediatamente abaixo nesta coluna tem traço explícito ("-") ou rótulo de outra linha, para de descer
        if (
          valueType !== 'text' &&
          (/^[-–—]+$/.test(scopedText) || /[A-Za-zÀ-ÿ]{3,}/.test(scopedText))
        ) {
          break;
        }
      }
    }

    if (!candidate) continue;

    // Valida formato conforme o tipo
    if (valueType === 'cnpj_cpf') {
      const d = onlyDigitsStr(candidate);
      if (!(isValidCnpj(d) || isValidCpf(d))) continue;
      candidate = d;
    } else if (valueType === 'date') {
      const iso = parseBrDateToIso(candidate);
      if (!iso) continue;
      candidate = iso;
    } else if (valueType === 'money') {
      const val = parseMoneyString(candidate);
      if (val <= 0) continue;
      candidate = String(val);
    } else if (valueType === 'doc_number') {
      const digitsOnly = onlyDigitsStr(candidate);
      if (!digitsOnly || digitsOnly.length > 10) continue;
      candidate = candidate.replace(/^0+(?=\d)/, '');
    }

    if (score > bestScore) {
      bestScore = score;
      bestValue = candidate;
    }
  }

  return bestValue;
}

// ============================================================================
// CAMADA 2 + 3: PARSER DETERMINÍSTICO GENÉRICO + REGRAS + VALIDAÇÃO MATEMÁTICA
// ============================================================================

interface CnpjCandidate {
  digits: string;
  isCpf: boolean;
  lineIdx: number;
  emissorScore: number;
  tomadorScore: number;
  nearbyName: string;
}

function extractEntityCandidates(
  lines: PositionalLine[],
  condominios: CondominioItem[]
): CnpjCandidate[] {
  const condoCnpjMap = new Map<string, CondominioItem>();
  for (const c of condominios || []) {
    const d = onlyDigitsStr(c.cnpj);
    if (d.length === 14) condoCnpjMap.set(d, c);
  }

  const byDigits = new Map<string, CnpjCandidate>();
  const docRegex =
    /\b(\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}|\d{3}\.\d{3}\.\d{3}-\d{2}|\d{14})\b/g;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const matches = line.text.match(docRegex) || [];
    if (matches.length === 0) continue;

    // Contexto próximo: 4 linhas acima + linha atual + 1 linha abaixo
    const ctxWindow = lines
      .slice(Math.max(0, i - 4), Math.min(lines.length, i + 2))
      .map((l) => l.normText)
      .join(' ');
    const immediatePrev = lines
      .slice(Math.max(0, i - 2), i + 1)
      .map((l) => l.normText)
      .join(' ');

    for (const rawMatch of matches) {
      const digits = onlyDigitsStr(rawMatch);
      const validCnpj = digits.length === 14 && isValidCnpj(digits);
      const validCpf = digits.length === 11 && isValidCpf(digits);
      if (!validCnpj && !validCpf) continue;

      let emissorScore = 0;
      let tomadorScore = 0;

      // 1. Cruzamento exato com o catálogo real de condomínios da Superlógica!
      if (validCnpj && condoCnpjMap.has(digits)) {
        tomadorScore += 120;
      }

      // 2. Âncoras de contexto semântico
      if (/tomador|destinatario|pagador|sacado|condominio/.test(immediatePrev)) {
        tomadorScore += 55;
      } else if (/tomador|destinatario|pagador|sacado/.test(ctxWindow)) {
        tomadorScore += 25;
      }

      if (/prestador|emitente|beneficiario|cedente|fornecedor|emissor/.test(immediatePrev)) {
        emissorScore += 55;
      } else if (/prestador|emitente|beneficiario|cedente/.test(ctxWindow)) {
        emissorScore += 25;
      }

      // Posição no topo da página favorece o emitente quando não houver rótulo de tomador
      if (line.page === 1 && line.y < 0.25 && tomadorScore < 30) {
        emissorScore += 15;
      }

      // Extrair possível razão social nas linhas adjacentes
      let nearbyName = '';
      const nameSearchLines = lines.slice(Math.max(0, i - 2), Math.min(lines.length, i + 3));
      for (const nl of nameSearchLines) {
        const rm = nl.text.match(
          /(?:raz[aã]o\s*social|nome\s*\/?\s*raz[aã]o\s*social|benefici[aá]rio|prestador|pagador|tomador)\s*[:\-]?\s*([A-ZÀ-Ÿ0-9][A-Za-zÀ-ÿ0-9 .,&\/-]{3,85})/i
        );
        if (rm) {
          const cleaned = rm[1]
            .replace(/\b(cnpj|cpf|inscricao|endereco|cep|telefone|e-mail).*$/i, '')
            .trim();
          if (cleaned.length >= 3 && !/^\d+$/.test(cleaned)) {
            nearbyName = cleaned;
            break;
          }
        }
      }

      const existing = byDigits.get(digits);
      if (existing) {
        existing.emissorScore = Math.max(existing.emissorScore, emissorScore);
        existing.tomadorScore = Math.max(existing.tomadorScore, tomadorScore);
        if (!existing.nearbyName && nearbyName) existing.nearbyName = nearbyName;
      } else {
        byDigits.set(digits, {
          digits,
          isCpf: validCpf,
          lineIdx: i,
          emissorScore,
          tomadorScore,
          nearbyName,
        });
      }
    }
  }

  return Array.from(byDigits.values());
}

function extractDocumentNumberGeneric(lines: PositionalLine[]): string {
  const strictDocTokenRe = /(?:^|[^\d])0*([0-9]{1,10})(?:$|[^\d])/;

  // 1. Prioridade máxima: rótulos explícitos de NFS-e / NF-e / Nota Fiscal (com alinhamento de coluna!)
  const primaryAnchorRes: RegExp[] = [
    /n[uú]mero\s*(?:da\s*)?nfs-?e/i,
    /n[uú]mero\s*(?:da\s*)?nota(?:\s*fiscal)?/i,
    /nfs-?e\s*n[º°o.]+/i,
    /nota\s*fiscal\s*n[º°o.]+/i,
    /n[º°o.]+\s*(?:da\s*)?(?:nfs-?e|nf-?e|nota)/i,
  ];

  const secondaryAnchorRes: RegExp[] = [
    /n[uú]mero\s*(?:da\s*)?dps/i,
    /n[º°o.]+\s*(?:do\s*)?documento/i,
    /n[uú]mero\s*(?:do\s*)?documento/i,
    /(?:fatura|recibo)\s*n[º°o.]+/i,
  ];

  const tryAnchorSet = (anchorList: RegExp[]): string => {
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (l.page > 2) break;
      if (/chave\s*de\s*acesso|c[oó]digo\s*de\s*verifica/i.test(l.text)) continue;

      for (const ancRe of anchorList) {
        if (!ancRe.test(l.text)) continue;
        const tok = extractTokenAfterAnchor(lines, i, ancRe, strictDocTokenRe);
        if (tok && tok.length <= 10) {
          return tok.replace(/^0+(?=\d)/, '');
        }
      }
    }
    return '';
  };

  const primary = tryAnchorSet(primaryAnchorRes);
  if (primary) return primary;

  const secondary = tryAnchorSet(secondaryAnchorRes);
  if (secondary) return secondary;

  // 2. Fallback simples: "Nº 12345" na primeira metade da página 1
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.page !== 1 || l.y > 0.45) continue;
    if (/chave|verifica|ibge|cep|telefone|inscricao|processo/i.test(l.normText)) continue;
    const m = l.text.match(/\bn[º°]\s*[:\-]?\s*0*([0-9]{2,9})(?:$|[^\d])/i);
    if (m && m[1]) return m[1].replace(/^0+(?=\d)/, '');
  }

  return '';
}

function extractDatesGeneric(lines: PositionalLine[]): {
  dataEmissao: string;
  dataVencimentoNota: string;
} {
  let dataEmissao = '';
  let dataVencimentoNota = '';

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!dataEmissao && /data\s*(?:e\s*hora\s*)?(?:de\s*|da\s*)?emiss[aã]o|emitida\s*em|dt\.?\s*emiss[aã]o/i.test(l.text)) {
      dataEmissao = extractDateNearLine(
        lines,
        i,
        /data\s*(?:e\s*hora\s*)?(?:de\s*|da\s*)?emiss[aã]o|emitida\s*em|dt\.?\s*emiss[aã]o/i
      );
    }
    if (
      !dataVencimentoNota &&
      /(?:data\s*(?:de\s*)?vencimento|vencimento\s*[:\-]?|vcto\.?)/i.test(l.text) &&
      !/local\s*de\s*pagamento|emiss[aã]o|compet[eê]ncia/i.test(l.text)
    ) {
      dataVencimentoNota = extractDateNearLine(
        lines,
        i,
        /(?:data\s*(?:de\s*)?vencimento|vencimento|vcto\.?)/i
      );
    }
  }

  // Fallback para data de emissão na primeira metade da pág. 1 caso não tenha rótulo explícito
  if (!dataEmissao) {
    for (const l of lines) {
      if (l.page !== 1 || l.y > 0.45) continue;
      if (/compet[eê]ncia|emiss[aã]o|data/i.test(l.text)) {
        const dt = parseBrDateToIso(l.text);
        if (dt && dt !== dataVencimentoNota) {
          dataEmissao = dt;
          break;
        }
      }
    }
  }

  return { dataEmissao, dataVencimentoNota };
}

function extractValuesGeneric(lines: PositionalLine[]): {
  valorBruto: number;
  valorLiquido: number;
} {
  let valorBruto = 0;
  let valorLiquido = 0;

  const brutoPatterns = [
    /valor\s*da\s*opera[cç][aã]o\s*(?:\/\s*servi[cç]o)?/i,
    /valor\s*(?:total\s*)?(?:dos\s*|do\s*)?servi[cç]os?/i,
    /valor\s*bruto/i,
    /valor\s*total\s*da\s*(?:nota|nf-?e|nfs-?e|fatura)/i,
    /total\s*da\s*(?:nota|fatura|servi[cç]os)/i,
    /valor\s*do\s*documento/i,
  ];
  const liquidoPatterns = [
    /valor\s*l[ií]quido(?:\s*da\s*nfs-?e|\s*a\s*pagar|\s*da\s*nota)?/i,
    /total\s*l[ií]quido/i,
    /valor\s*a\s*pagar/i,
    /valor\s*cobrado/i,
  ];

  const isSkipLine = (text: string) =>
    /exclus[oõ]es|redu[cç][oõ]es|tributa[cç][aã]o\s*ibs|apurado\s*-\s*(?:ibs|cbs)/i.test(text);

  // Busca por prioridade de rótulo (garante que "Valor da Operação / Serviço" sempre vença títulos genéricos)
  for (const pat of brutoPatterns) {
    if (valorBruto > 0) break;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (isSkipLine(l.text)) continue;
      if (!pat.test(l.text)) continue;
      const v = extractMoneyNearLine(lines, i, pat);
      if (v > 0) {
        valorBruto = v;
        break;
      }
    }
  }

  for (const pat of liquidoPatterns) {
    if (valorLiquido > 0) break;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (isSkipLine(l.text)) continue;
      if (!pat.test(l.text)) continue;
      const v = extractMoneyNearLine(lines, i, pat);
      if (v > 0) {
        valorLiquido = v;
        break;
      }
    }
  }

  return { valorBruto, valorLiquido };
}

function extractTaxesGeneric(
  lines: PositionalLine[],
  fullText: string,
  valorBruto: number,
  valorLiquido: number
): PdfExtractionPayload['impostos'] {
  const normAll = normalizeSearchText(fullText);

  const findTaxAmount = (anchorRe: RegExp, skipLineRe?: RegExp): number => {
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (!anchorRe.test(l.text)) continue;
      if (skipLineRe && skipLineRe.test(l.text)) continue;
      const val = extractMoneyNearLine(lines, i, anchorRe);
      if (val > 0 && (valorBruto <= 0 || val < valorBruto * 0.35)) {
        return val;
      }
    }
    return 0;
  };

  // Verifica status explícito de retenção do ISSQN por coluna (ex: DANFSe v2.0 "Retenção do ISSQN" -> "Retido pelo Tomador" / "Não Retido")
  let issColumnStatus: 'yes' | 'no' | 'unknown' = 'unknown';
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/reten[cç][aã]o\s*(?:do\s*|de\s*)?iss(?:qn)?|iss(?:qn)?\s*retido/i.test(l.text)) {
      const colVal = normalizeSearchText(
        extractColumnTextBelowAnchor(
          lines,
          i,
          /reten[cç][aã]o\s*(?:do\s*|de\s*)?iss(?:qn)?|iss(?:qn)?\s*retido/i
        )
      );
      if (colVal) {
        if (/nao\s*retido|^nao\b|sem\s*retencao|nao\s*se\s*aplica/.test(colVal)) {
          issColumnStatus = 'no';
          break;
        }
        if (/retido\s*pelo\s*tomador|retido\s*na\s*fonte|^sim\b|^retido\b|tomador|substituicao/.test(colVal)) {
          issColumnStatus = 'yes';
          break;
        }
      }
    }
  }

  // ISS: só considera retido se houver evidência de retenção (e NÃO "Não Retido" / "ISS Retido: Não")
  const issExplicitNo =
    issColumnStatus === 'no' ||
    /iss(?:qn)?\s*retido\s*[:\-]?\s*(?:n[aã]o|0|nao)/i.test(normAll) ||
    /retencao\s*(?:do\s*|de\s*)?iss(?:qn)?\s*[:\-]?\s*(?:n[aã]o|nao)/i.test(normAll);

  const issExplicitYes =
    issColumnStatus === 'yes' ||
    /retido\s*pelo\s*tomador/i.test(normAll) ||
    /iss(?:qn)?\s*retido\s*[:\-]?\s*(?:sim|1|s\b)/i.test(normAll) ||
    /iss\s*a\s*reter/i.test(normAll);

  // Tenta extrair o valor do ISS em ordem de especificidade (com alinhamento de coluna!)
  let issVal = findTaxAmount(
    /(?:valor\s*(?:do\s*)?)?iss(?:qn)?\s*(?:retido|a\s*reter)/i,
    /bc\s*issqn|base\s*de\s*c[aá]lculo/i
  );
  if (issVal === 0 && issExplicitYes && !issExplicitNo) {
    issVal = findTaxAmount(/iss(?:qn)?\s*apurado/i);
  }
  if (issVal === 0 && issExplicitYes && !issExplicitNo) {
    issVal = findTaxAmount(
      /(?:valor\s*(?:do\s*)?)?iss(?:qn)?\b/i,
      /bc\s*issqn|base\s*de\s*c[aá]lculo|tipo\s*de|imunidade|suspens[aã]o|incid[eê]ncia|tributa[cç][aã]o\s*municipal/i
    );
  }
  const issRetido = issVal > 0 && !issExplicitNo;

  // PCC (PIS + COFINS + CSLL = 4,65% ou campo combinado CSRF/PCC/Contribuições Sociais - Retidas)
  const pccExplicitNo = /pis\s*\/\s*cofins\s*\/\s*csll\s*nao\s*retidos/i.test(normAll);
  let pccVal = pccExplicitNo
    ? 0
    : findTaxAmount(
        /(?:contribui[cç][oõ]es\s*sociais\s*[-–—]?\s*retidas|csrf|\bpcc\b|pis\s*\/?\s*cofins\s*\/?\s*csll|reten[cç][oõ]es\s*federais)/i,
        /descri[cç][aã]o\s*contrib/i
      );
  if (pccVal === 0 && !pccExplicitNo) {
    const pis = findTaxAmount(/\bpis\b(?:\s*\(?0[.,]65%?\)?)?/i, /apuração\s*pr[oó]pria|apuracao\s*propria|n[aã]o\s*retid/i);
    const cofins = findTaxAmount(/\bcofins\b(?:\s*\(?3(?:[.,]00)?%?\)?)?/i, /apuração\s*pr[oó]pria|apuracao\s*propria|n[aã]o\s*retid/i);
    const csll = findTaxAmount(/\bcsll\b(?:\s*\(?1(?:[.,]00)?%?\)?)?/i, /apuração\s*pr[oó]pria|apuracao\s*propria|n[aã]o\s*retid/i);
    pccVal = round2(pis + cofins + csll);
  }
  const pccRetido = pccVal > 0;

  // INSS (inclui "Contribuição Previdenciária - Retida" da DANFSe v2.0 com hífen ou travessão)
  const inssVal = findTaxAmount(
    /(?:contribui[cç][aã]o\s*previdenci[aá]ria\s*[-–—]?\s*retida|\binss\b(?:\s*retido|\s*\(?11%?\)?)?)/i
  );
  const inssRetido = inssVal > 0;

  // IR / IRRF
  const irVal = findTaxAmount(/\b(?:irrf|irpj|imposto\s*de\s*renda|\bir\b)\b(?:\s*retido|\s*\(?1[.,]?5?%?\)?)?/i);
  const irRetido = irVal > 0;

  const calcAliq = (v: number): number =>
    v > 0 && valorBruto > 0 ? round2((v / valorBruto) * 100) : 0;

  // Confirmação extra de ISS se houver diferença exata Bruto - Líquido == ISS candidato
  let finalIssVal = issRetido ? issVal : 0;
  let finalIssRetido = issRetido;
  if (!finalIssRetido && !issExplicitNo && valorBruto > 0 && valorLiquido > 0 && valorBruto > valorLiquido) {
    const diffWithoutIss = round2(valorBruto - valorLiquido - pccVal - inssVal - irVal);
    if (diffWithoutIss > 0) {
      const genericIss =
        findTaxAmount(/iss(?:qn)?\s*apurado/i) ||
        findTaxAmount(/(?:valor\s*(?:do\s*)?)?iss(?:qn)?\b/i, /bc\s*issqn|base\s*de\s*c[aá]lculo/i);
      if (genericIss > 0 && Math.abs(genericIss - diffWithoutIss) <= 0.05) {
        finalIssVal = genericIss;
        finalIssRetido = true;
      }
    }
  }

  return {
    iss: { valor: finalIssVal, aliquota: calcAliq(finalIssVal), retido: finalIssRetido },
    pcc: { valor: pccRetido ? pccVal : 0, aliquota: calcAliq(pccVal), retido: pccRetido },
    inss: { valor: inssRetido ? inssVal : 0, aliquota: calcAliq(inssVal), retido: inssRetido },
    ir: { valor: irRetido ? irVal : 0, aliquota: calcAliq(irVal), retido: irRetido },
  };
}

function extractServiceDescriptionGeneric(lines: PositionalLine[]): string {
  for (let i = 0; i < lines.length; i++) {
    if (/discriminacao\s*dos\s*servicos|descricao\s*dos\s*servicos/i.test(lines[i].normText)) {
      const snippet = lines
        .slice(i + 1, i + 4)
        .map((l) => l.text)
        .filter((t) => !/valor\s*total|deducoes|base\s*de\s*calculo/i.test(normalizeSearchText(t)))
        .join(' ')
        .trim();
      if (snippet) return snippet.slice(0, 220);
    }
  }
  return '';
}

export function parseDeterministicInvoice(params: {
  docMap: PositionalDocumentMap;
  matchedRule: PdfLayoutRuleRecord | null;
  condominios: CondominioItem[];
}): DeterministicExtractionOutput {
  const { docMap, matchedRule, condominios } = params;
  const spec = matchedRule?.rule_spec?.fields || {};

  // 1. Extrai e valida boletos FEBRABAN (Módulo 10/11) — 100% determinístico
  const prelimDates = extractDatesGeneric(docMap.lines);
  const refYear = prelimDates.dataEmissao
    ? parseInt(prelimDates.dataEmissao.slice(0, 4), 10)
    : undefined;
  const boletos = extractBoletosFromText(docMap.fullText, docMap.lines, refYear);

  // 2. Identifica Tomador (Condomínio) vs Emissor (Fornecedor) com validação Módulo 11 + catálogo Superlógica
  const entities = extractEntityCandidates(docMap.lines, condominios);
  const ruleTomadorCnpj = applyFieldRuleSelector(docMap, spec.tomadorCnpj, 'cnpj_cpf');
  const ruleEmissorCnpj = applyFieldRuleSelector(docMap, spec.emissorCnpj, 'cnpj_cpf');
  const ruleEmissorNome = applyFieldRuleSelector(docMap, spec.emissorNome, 'text');

  const tomadorCand =
    entities.find((e) => e.digits === ruleTomadorCnpj) ||
    [...entities].sort((a, b) => b.tomadorScore - a.tomadorScore)[0];
  const tomadorCnpj =
    ruleTomadorCnpj || (tomadorCand && tomadorCand.tomadorScore > 0 ? tomadorCand.digits : '');

  const emissorCand =
    entities.find((e) => e.digits === ruleEmissorCnpj && e.digits !== tomadorCnpj) ||
    entities
      .filter((e) => e.digits !== tomadorCnpj)
      .sort((a, b) => b.emissorScore - a.emissorScore)[0];
  const emissorCnpj = ruleEmissorCnpj || emissorCand?.digits || '';

  const matchedCondoByCnpj = condominios.find(
    (c) => onlyDigitsStr(c.cnpj) && onlyDigitsStr(c.cnpj) === tomadorCnpj
  );
  const tomadorRazaoSocial = matchedCondoByCnpj?.nome || tomadorCand?.nearbyName || '';
  const emissorRazaoSocial = ruleEmissorNome || emissorCand?.nearbyName || '';

  // 3. Campos do documento (prioriza Regra do Layout validada -> fallback Parser Genérico)
  const ruleNumero = applyFieldRuleSelector(docMap, spec.numeroDocumento, 'doc_number', {
    forbiddenAnchorRe: TOXIC_DOC_NUMBER_ANCHOR_RE,
  });
  const numero =
    ruleNumero ||
    extractDocumentNumberGeneric(docMap.lines) ||
    boletos[0]?.numeroDocumentoRef ||
    '';

  const ruleEmissao = applyFieldRuleSelector(docMap, spec.dataEmissao, 'date');
  const dataEmissao = ruleEmissao || prelimDates.dataEmissao;

  // Só aceita seletor de vencimento se a âncora realmente se referir a vencimento (nunca emissão/competência)
  const ruleVencimento = applyFieldRuleSelector(docMap, spec.dataVencimentoNota, 'date', {
    requiredAnchorRe: VALID_DUE_DATE_ANCHOR_RE,
  });
  const dataVencimentoNota =
    boletos.length > 0 ? ruleVencimento || prelimDates.dataVencimentoNota : '';

  const genericVals = extractValuesGeneric(docMap.lines);
  const ruleBruto = parseMoneyString(
    applyFieldRuleSelector(docMap, spec.valorBruto, 'money', {
      forbiddenAnchorRe: FORBIDDEN_GROSS_ANCHOR_RE,
    })
  );
  const ruleLiquido = parseMoneyString(applyFieldRuleSelector(docMap, spec.valorLiquido, 'money'));

  const somaBoletos = round2(boletos.reduce((acc, b) => acc + (b.valor || 0), 0));

  let valorLiquido = ruleLiquido || genericVals.valorLiquido;
  let valorBruto = ruleBruto || genericVals.valorBruto;

  // Se a regra antiga devolveu o próprio Valor Líquido como Bruto enquanto o parser genérico achou o Bruto real (> Líquido), prioriza o Bruto real
  if (
    ruleBruto > 0 &&
    valorLiquido > 0 &&
    Math.abs(ruleBruto - valorLiquido) <= 0.05 &&
    genericVals.valorBruto > valorLiquido + 0.05
  ) {
    valorBruto = genericVals.valorBruto;
  }

  if (valorBruto <= 0 && valorLiquido > 0) valorBruto = valorLiquido;
  if (valorBruto <= 0 && somaBoletos > 0) valorBruto = somaBoletos;

  // 4. Impostos retidos (Regra do Layout -> Parser Genérico)
  const impostos = extractTaxesGeneric(docMap.lines, docMap.fullText, valorBruto, valorLiquido);
  const ruleIss = parseMoneyString(applyFieldRuleSelector(docMap, spec.issValor, 'money'));
  const rulePcc = parseMoneyString(applyFieldRuleSelector(docMap, spec.pccValor, 'money'));
  const ruleInss = parseMoneyString(applyFieldRuleSelector(docMap, spec.inssValor, 'money'));
  const ruleIr = parseMoneyString(applyFieldRuleSelector(docMap, spec.irValor, 'money'));

  // Respeita marcação explícita de NÃO retenção na nota atual (ex: DANFSe com ISSQN Apurado > 0, mas "Não Retido")
  const docIssExplicitNo =
    /iss(?:qn)?\s*retido\s*[:\-]?\s*(?:n[aã]o|0|nao)/i.test(docMap.normFullText) ||
    /retencao\s*(?:do\s*|de\s*)?iss(?:qn)?\s*[:\-]?\s*(?:n[aã]o|nao)/i.test(docMap.normFullText) ||
    docMap.lines.some((l, idx) => {
      if (!/reten[cç][aã]o\s*(?:do\s*|de\s*)?iss(?:qn)?|iss(?:qn)?\s*retido/i.test(l.text)) return false;
      const v = normalizeSearchText(
        extractColumnTextBelowAnchor(
          docMap.lines,
          idx,
          /reten[cç][aã]o\s*(?:do\s*|de\s*)?iss(?:qn)?|iss(?:qn)?\s*retido/i
        )
      );
      return Boolean(v && /nao\s*retido|^nao\b|sem\s*retencao/.test(v));
    });
  const docPccExplicitNo = /pis\s*\/\s*cofins\s*\/\s*csll\s*nao\s*retidos/i.test(docMap.normFullText);

  const isPlausibleTax = (val: number) => val > 0 && (valorBruto <= 0 || val < valorBruto * 0.35);

  if (isPlausibleTax(ruleIss) && !docIssExplicitNo) {
    impostos.iss = {
      valor: ruleIss,
      aliquota: valorBruto > 0 ? round2((ruleIss / valorBruto) * 100) : 0,
      retido: true,
    };
  }
  if (isPlausibleTax(rulePcc) && !docPccExplicitNo) {
    impostos.pcc = {
      valor: rulePcc,
      aliquota: valorBruto > 0 ? round2((rulePcc / valorBruto) * 100) : 0,
      retido: true,
    };
  }
  if (isPlausibleTax(ruleInss)) {
    impostos.inss = {
      valor: ruleInss,
      aliquota: valorBruto > 0 ? round2((ruleInss / valorBruto) * 100) : 0,
      retido: true,
    };
  }
  if (isPlausibleTax(ruleIr)) {
    impostos.ir = {
      valor: ruleIr,
      aliquota: valorBruto > 0 ? round2((ruleIr / valorBruto) * 100) : 0,
      retido: true,
    };
  }

  const totalRetencoes = round2(
    (impostos.iss.retido ? impostos.iss.valor : 0) +
      (impostos.pcc.retido ? impostos.pcc.valor : 0) +
      (impostos.inss.retido ? impostos.inss.valor : 0) +
      (impostos.ir.retido ? impostos.ir.valor : 0)
  );

  // Auto-correção matemática: se valorBruto não fecha `Bruto - Retenções = Líquido`, mas genericVals.valorBruto (ou valor exato no texto) fecha!
  if (totalRetencoes > 0 && valorLiquido > 0) {
    const currentDiff = Math.abs(round2(valorBruto - totalRetencoes) - valorLiquido);
    if (currentDiff > 0.05) {
      const impliedBruto = round2(valorLiquido + totalRetencoes);
      if (
        genericVals.valorBruto > valorLiquido &&
        Math.abs(genericVals.valorBruto - impliedBruto) <= 0.05
      ) {
        valorBruto = genericVals.valorBruto;
      } else {
        const formattedImplied = impliedBruto.toLocaleString('pt-BR', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        });
        if (docMap.fullText.includes(formattedImplied)) {
          valorBruto = impliedBruto;
        }
      }
      // Recalcula alíquotas com o Valor Bruto corrigido
      if (valorBruto > 0) {
        if (impostos.iss.retido) impostos.iss.aliquota = round2((impostos.iss.valor / valorBruto) * 100);
        if (impostos.pcc.retido) impostos.pcc.aliquota = round2((impostos.pcc.valor / valorBruto) * 100);
        if (impostos.inss.retido) impostos.inss.aliquota = round2((impostos.inss.valor / valorBruto) * 100);
        if (impostos.ir.retido) impostos.ir.aliquota = round2((impostos.ir.valor / valorBruto) * 100);
      }
    }
  }

  const expectedLiquido = round2(Math.max(0, valorBruto - totalRetencoes));
  if (valorLiquido <= 0 && expectedLiquido > 0) {
    valorLiquido = expectedLiquido;
  }

  // 5. Conferência matemática (Bruto - Retenções = Líquido = Soma Boletos)
  const mathNotes: string[] = [];
  let mathChecked = false;
  let mathValid = true;

  if (valorBruto > 0 && valorLiquido > 0) {
    mathChecked = true;
    const diffTax = Math.abs(expectedLiquido - valorLiquido);
    if (diffTax > 0.05) {
      mathValid = false;
      mathNotes.push(
        `Diferença de R$ ${diffTax.toFixed(2).replace('.', ',')} entre Bruto menos Retenções e Valor Líquido.`
      );
    }
  }
  if (somaBoletos > 0 && valorLiquido > 0) {
    mathChecked = true;
    const diffBol = Math.abs(somaBoletos - valorLiquido);
    if (diffBol > 0.05) {
      mathValid = false;
      mathNotes.push(
        `Soma dos boletos (R$ ${somaBoletos.toFixed(2).replace('.', ',')}) difere do líquido da nota.`
      );
    }
  }

  // 6. Confiança por campo e geral
  const fieldConfidence: Record<string, number> = {
    tomador: matchedCondoByCnpj ? 0.98 : tomadorCnpj ? 0.85 : 0.2,
    emissor: emissorCnpj ? (ruleEmissorCnpj ? 0.95 : 0.88) : emissorRazaoSocial ? 0.55 : 0.15,
    numero: numero ? (ruleNumero ? 0.95 : 0.85) : 0.3,
    dataEmissao: dataEmissao ? (ruleEmissao ? 0.95 : 0.85) : 0.35,
    vencimento:
      boletos[0]?.vencimento
        ? 0.99
        : dataVencimentoNota
          ? ruleVencimento
            ? 0.94
            : 0.82
          : docMap.detectedType === 'nota_fiscal'
            ? 0.9
            : 0.25,
    valorBruto:
      valorBruto > 0
        ? mathChecked && mathValid
          ? 0.97
          : ruleBruto
            ? 0.9
            : 0.8
        : 0.1,
    boletos: boletos.length > 0 ? 0.99 : docMap.detectedType === 'boleto' ? 0.2 : 0.85,
  };

  const lowConfidenceFields = Object.entries(fieldConfidence)
    .filter(([, score]) => score < 0.7)
    .map(([field]) => field);

  const avgFieldScore =
    Object.values(fieldConfidence).reduce((acc, v) => acc + v, 0) /
    Object.values(fieldConfidence).length;

  let confianca = avgFieldScore;
  if (matchedRule) confianca = Math.min(0.99, confianca + 0.05);
  if (docMap.ocrUsed) confianca = Math.max(0.25, confianca - 0.08);
  if (mathChecked && !mathValid) confianca = Math.min(confianca, 0.72);
  confianca = round2(Math.max(0.05, Math.min(0.99, confianca)));

  const tipoDocumento =
    docMap.detectedType === 'boleto'
      ? 'Boleto'
      : /danfe|nf-e/.test(docMap.normFullText)
        ? 'NF-e'
        : /fatura/.test(docMap.normFullText)
          ? 'Fatura'
          : /recibo|rpa/.test(docMap.normFullText)
            ? 'Recibo'
            : 'NF-s';

  const alertas: string[] = [];
  if (docMap.ocrUsed) {
    alertas.push(`OCR local aplicado (${docMap.ocrPages.length} pág. escaneada).`);
  }
  if (!mathValid && mathNotes.length > 0) {
    alertas.push(mathNotes[0]);
  }
  if (lowConfidenceFields.length > 0) {
    alertas.push(`Revisar: ${lowConfidenceFields.join(', ')}.`);
  }

  const payload: PdfExtractionPayload = {
    tipoArquivo: docMap.detectedType,
    confianca,
    resumoAlerta: alertas.join(' '),
    tomador: {
      cnpj: tomadorCnpj,
      razaoSocial: tomadorRazaoSocial,
    },
    emissor: {
      cpfCnpj: emissorCnpj,
      razaoSocial: emissorRazaoSocial,
      nomeFantasia: '',
      uf: '',
    },
    documento: {
      tipoDocumento,
      numero,
      dataEmissao,
      dataVencimentoNota,
      descricaoServicos: extractServiceDescriptionGeneric(docMap.lines),
      valorBruto,
      valorLiquido,
    },
    impostos,
    boletos,
  };

  const extractionOrigin: ExtractionOrigin = docMap.ocrUsed
    ? 'ocr_local'
    : matchedRule
      ? 'regra_layout'
      : 'parser_local';

  // Enfileira automaticamente na nuvem se não houver regra confirmada OU se a confiança ficar < 85%
  const needsLearning = !matchedRule || confianca < 0.85 || !mathValid;

  return {
    payload,
    docMap,
    extractionOrigin,
    matchedRule,
    fieldConfidence,
    lowConfidenceFields,
    mathValidation: {
      checked: mathChecked,
      valid: mathValid,
      brutoMinusRetencoes: expectedLiquido,
      valorLiquido,
      somaBoletos,
      notes: mathNotes,
    },
    needsLearning,
  };
}

// ============================================================================
// APRENDIZADO INCREMENTAL AUTOMÁTICO A PARTIR DA CONFIRMAÇÃO DO OPERADOR
// ============================================================================

function findExactTokenIndexInLine(lineText: string, variant: string): number {
  const escaped = variant.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Exige que o valor confirmado NÃO esteja colado em outros dígitos (impede match dentro de Chave de Acesso de 50 dígitos!)
  const re = new RegExp(`(?:^|[^\\d])${escaped}(?:$|[^\\d])`, 'i');
  const m = re.exec(lineText);
  if (!m) return -1;
  const fullIdx = m.index;
  // Ajusta o índice se houve caractere delimitador capturado antes da variante
  const innerPos = lineText.slice(fullIdx).toLowerCase().indexOf(variant.toLowerCase());
  return innerPos >= 0 ? fullIdx + innerPos : fullIdx;
}

function findAnchorSelectorForConfirmedValue(
  docMap: PositionalDocumentMap,
  variants: string[],
  options?: {
    requiredAnchorRe?: RegExp;
    forbiddenAnchorRe?: RegExp;
    preferredAnchorRe?: RegExp;
  }
): FieldRuleSelector | null {
  const cleanVariants = variants.map((v) => v.trim()).filter((v) => v.length >= 2);
  if (cleanVariants.length === 0) return null;

  let bestSelector: FieldRuleSelector | null = null;
  let bestScore = -1;

  for (let i = 0; i < docMap.lines.length; i++) {
    const line = docMap.lines[i];
    let matchPos = -1;
    let matchedVariant = '';
    for (const v of cleanVariants) {
      const idx = findExactTokenIndexInLine(line.text, v);
      if (idx >= 0) {
        matchPos = idx;
        matchedVariant = v;
        break;
      }
    }
    if (matchPos < 0) continue;

    const valBounds = locateAnchorHorizontalBounds(
      line,
      matchPos,
      matchPos + matchedVariant.length
    );

    const evaluateCandidate = (
      rawAnchor: string,
      direction: 'same_line' | 'below',
      region: NonNullable<FieldRuleSelector['region']>
    ) => {
      const cleaned = rawAnchor
        .replace(/[:\-]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      const normAnchor = normalizeSearchText(cleaned);
      if (cleaned.length < 3 || !/[a-zA-ZÀ-ÿ]{3,}/.test(cleaned)) return;
      if (options?.forbiddenAnchorRe && options.forbiddenAnchorRe.test(normAnchor)) return;
      if (options?.requiredAnchorRe && !options.requiredAnchorRe.test(normAnchor)) return;

      let score = 10;
      if (options?.preferredAnchorRe && options.preferredAnchorRe.test(normAnchor)) {
        score += 40;
      }
      if (line.page === 1) score += 5;

      if (score > bestScore) {
        bestScore = score;
        bestSelector = {
          anchors: [cleaned],
          direction,
          region,
        };
      }
    };

    // 1. Tenta rótulo nas linhas imediatamente acima (até 2 linhas, ignorando título centralizado em outra coluna)
    for (let delta = 1; delta <= 2; delta++) {
      if (i - delta < 0) break;
      const prevLine = docMap.lines[i - delta];
      if (!prevLine || prevLine.page !== line.page) break;
      if (line.y - prevLine.y > 0.055) break;

      let colLabelWords = prevLine.words;
      if (valBounds) {
        // Seleciona apenas as palavras da coluna acima do valor
        const nearby = prevLine.words.filter(
          (w) =>
            w.x + w.w >= valBounds.anchorXMin - 0.03 &&
            w.x <= Math.max(valBounds.anchorXMax + 0.12, valBounds.anchorXMin + 0.24)
        );
        // Se esta linha não tem palavras nesta coluna (ex: título de seção à esquerda), sobe mais 1 linha
        if (nearby.length === 0) continue;

        const seedIdx = nearby.reduce((bestIdx, w, idx) => {
          const distCurr = Math.abs(w.x - valBounds.anchorXMin);
          const distBest = Math.abs(nearby[bestIdx].x - valBounds.anchorXMin);
          return distCurr < distBest ? idx : bestIdx;
        }, 0);
        const cellWords = [nearby[seedIdx]];
        // Expande para esquerda dentro da mesma célula
        for (let l = seedIdx - 1; l >= 0; l--) {
          if (cellWords[0].x - (nearby[l].x + nearby[l].w) <= 0.03) {
            cellWords.unshift(nearby[l]);
          } else {
            break;
          }
        }
        // Expande para direita dentro da mesma célula
        for (let r = seedIdx + 1; r < nearby.length; r++) {
          const last = cellWords[cellWords.length - 1];
          if (nearby[r].x - (last.x + last.w) <= 0.03) {
            cellWords.push(nearby[r]);
          } else {
            break;
          }
        }
        colLabelWords = cellWords;
      }

      const labelCandidate = colLabelWords
        .map((w) => w.text)
        .join(' ')
        .replace(/\b\d[\d.,/-]*\b/g, '')
        .replace(/[:\-]+$/g, '')
        .trim();

      const xMin = valBounds ? valBounds.anchorXMin : line.xMin;
      const xMax = valBounds ? valBounds.anchorXMax : line.xMax;
      evaluateCandidate(labelCandidate, 'below', {
        xMin: Math.max(0, round2(xMin - 0.04)),
        xMax: Math.min(1, round2(xMax + 0.08)),
        yMin: Math.max(0, round2(prevLine.y - 0.03)),
        yMax: Math.min(1, round2(line.y + 0.04)),
      });
      break;
    }

    // 2. Tenta rótulo imediatamente à esquerda na mesma linha (sem cruzar colunas)
    if (matchPos > 2) {
      const leftText = line.text
        .slice(0, matchPos)
        .replace(/[:\-\sR$]+$/g, '')
        .trim();
      const leftWords = leftText.split(/\s+/).slice(-4).join(' ');
      const xMin = valBounds ? valBounds.anchorXMin : line.xMin;
      const xMax = valBounds ? valBounds.anchorXMax : line.xMax;
      evaluateCandidate(leftWords, 'same_line', {
        xMin: Math.max(0, round2(xMin - 0.15)),
        xMax: Math.min(1, round2(xMax + 0.05)),
        yMin: Math.max(0, round2(line.y - 0.04)),
        yMax: Math.min(1, round2(line.y + 0.04)),
      });
    }
  }

  return bestSelector;
}

function isoToBr(iso?: string): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

export function synthesizeRuleFromOperatorConfirmation(params: {
  docMap: PositionalDocumentMap;
  draft: PdfLaunchDraft;
  existingSpec?: LayoutRuleSpec;
  impostosList?: ImpostoItem[];
}): LayoutRuleSpec {
  const { docMap, draft, existingSpec, impostosList } = params;
  const fields: NonNullable<LayoutRuleSpec['fields']> = {
    ...(existingSpec?.fields || {}),
  };

  // Limpa seletores antigos/tóxicos que possam ter sido gravados antes destas proteções
  if (
    fields.numeroDocumento?.anchors?.every((a) =>
      TOXIC_DOC_NUMBER_ANCHOR_RE.test(normalizeSearchText(a))
    )
  ) {
    delete fields.numeroDocumento;
  }
  if (
    fields.dataVencimentoNota &&
    !fields.dataVencimentoNota.anchors?.some((a) =>
      VALID_DUE_DATE_ANCHOR_RE.test(normalizeSearchText(a))
    )
  ) {
    delete fields.dataVencimentoNota;
  }
  if (
    fields.valorBruto?.anchors?.every((a) =>
      FORBIDDEN_GROSS_ANCHOR_RE.test(normalizeSearchText(a))
    )
  ) {
    delete fields.valorBruto;
  }

  if (draft.numeroDocumento.trim()) {
    const cleanNum = draft.numeroDocumento.trim().replace(/^0+(?=\d)/, '');
    const sel = findAnchorSelectorForConfirmedValue(docMap, [cleanNum], {
      forbiddenAnchorRe: TOXIC_DOC_NUMBER_ANCHOR_RE,
      preferredAnchorRe: /numero\s*(?:da\s*)?(?:nfs-?e|nota|nf-?e|documento|fatura|recibo)/i,
    });
    if (sel) fields.numeroDocumento = sel;
  }

  if (draft.dataEmissao) {
    const br = isoToBr(draft.dataEmissao);
    const sel = findAnchorSelectorForConfirmedValue(docMap, [br], {
      preferredAnchorRe: /emiss[aã]o|compet[eê]ncia/i,
    });
    if (sel) fields.dataEmissao = sel;
  }

  // NUNCA aprende vencimento em notas avulsas sem boleto, nem quando a data não está sob um rótulo explícito de vencimento
  const hasBoletoInDoc = docMap.detectedType === 'boleto' || docMap.detectedType === 'nf_com_boleto';
  if (hasBoletoInDoc && draft.vencimento && draft.vencimento !== draft.dataEmissao) {
    const br = isoToBr(draft.vencimento);
    const sel = findAnchorSelectorForConfirmedValue(docMap, [br], {
      requiredAnchorRe: VALID_DUE_DATE_ANCHOR_RE,
    });
    if (sel) fields.dataVencimentoNota = sel;
  } else if (!hasBoletoInDoc) {
    delete fields.dataVencimentoNota;
  }

  if (draft.valorBruto.trim()) {
    const valNum = parseMoneyString(draft.valorBruto);
    if (valNum > 0) {
      const formatted = valNum.toLocaleString('pt-BR', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
      const noThousand = valNum.toFixed(2).replace('.', ',');
      const sel = findAnchorSelectorForConfirmedValue(docMap, [formatted, noThousand], {
        forbiddenAnchorRe: /bc\s*issqn|base\s*de\s*calculo|exclusoes|reducoes|valor\s*liquido|liquido\s*da\s*nfs|valor\s*a\s*pagar/i,
        preferredAnchorRe: /valor\s*(?:da\s*operacao|do\s*servico|dos\s*servicos|total|bruto)/i,
      });
      if (sel) fields.valorBruto = sel;
    }
  }

  // Aprende também seletores de impostos retidos confirmados pelo operador usando o catálogo real de impostos da Superlógica
  for (const ret of draft.retencoes || []) {
    if (!ret.reter) continue;
    const taxVal = parseMoneyString(ret.valor);
    if (taxVal <= 0) continue;
    const formatted = taxVal.toLocaleString('pt-BR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    const noThousand = taxVal.toFixed(2).replace('.', ',');
    const matchedImposto = (impostosList || []).find((im) => String(im.id) === String(ret.imposto));
    const impKey = normalizeSearchText(
      `${ret.imposto} ${matchedImposto?.nome || ''} ${ret.complemento || ''}`
    );

    if (/\biss\b|issqn/.test(impKey) || (!matchedImposto && ret.imposto === '2')) {
      const sel = findAnchorSelectorForConfirmedValue(docMap, [formatted, noThousand], {
        requiredAnchorRe: /iss|issqn/i,
        forbiddenAnchorRe: /bc\s*issqn|base\s*de\s*calculo|exclusoes|reducoes/i,
        preferredAnchorRe: /issqn\s*apurado|iss\s*retido|valor\s*(?:do\s*)?iss/i,
      });
      if (sel) fields.issValor = sel;
    } else if (/pis|cofins|csll|\bpcc\b|csrf/.test(impKey) || (!matchedImposto && ret.imposto === '3')) {
      const sel = findAnchorSelectorForConfirmedValue(docMap, [formatted, noThousand], {
        requiredAnchorRe: /pis|cofins|csll|pcc|csrf|contribuicoes\s*sociais|retencoes\s*federais/i,
      });
      if (sel) fields.pccValor = sel;
    } else if (/\binss\b|previd/.test(impKey) || (!matchedImposto && ret.imposto === '1')) {
      const sel = findAnchorSelectorForConfirmedValue(docMap, [formatted, noThousand], {
        requiredAnchorRe: /inss|previdenciaria/i,
      });
      if (sel) fields.inssValor = sel;
    } else if (/\birrf\b|\birpj\b|\bir\b|renda/.test(impKey) || (!matchedImposto && ret.imposto === '5')) {
      const sel = findAnchorSelectorForConfirmedValue(docMap, [formatted, noThousand], {
        requiredAnchorRe: /irrf|irpj|\bir\b|renda/i,
      });
      if (sel) fields.irValor = sel;
    }
  }

  const cleanFornDoc = onlyDigitsStr(draft.fornecedorCpfCnpj);
  if (cleanFornDoc.length === 14) {
    const formatted = `${cleanFornDoc.slice(0, 2)}.${cleanFornDoc.slice(2, 5)}.${cleanFornDoc.slice(5, 8)}/${cleanFornDoc.slice(8, 12)}-${cleanFornDoc.slice(12)}`;
    const sel = findAnchorSelectorForConfirmedValue(docMap, [formatted, cleanFornDoc], {
      preferredAnchorRe: /cnpj|prestador|fornecedor|emitente/i,
    });
    if (sel) fields.emissorCnpj = sel;
  }

  return {
    version: (existingSpec?.version || 0) + 1,
    documentType: docMap.detectedType,
    fields,
    taxHints: existingSpec?.taxHints,
  };
}

/**
 * Gera uma amostra compacta (poucos KB em JSON) das linhas posicionais do documento
 * para enviar à tabela `pdf_layout_learning_queue` no Supabase (sem trafegar o PDF pesado).
 */
export function buildCompactPositionalSample(docMap: PositionalDocumentMap) {
  return {
    fileName: docMap.fileName,
    pageCount: docMap.pageCount,
    ocrUsed: docMap.ocrUsed,
    detectedType: docMap.detectedType,
    bankCode: docMap.bankCode,
    layoutName: docMap.layoutName,
    headerKeywords: docMap.headerKeywords,
    lines: docMap.lines.slice(0, 140).map((l) => ({
      p: l.page,
      y: round2(l.y),
      x: round2(l.xMin),
      t: l.text.slice(0, 180),
    })),
  };
}
