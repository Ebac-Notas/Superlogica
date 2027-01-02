import { ImpostoItem } from '../../types';
import { distributeMoney, subMoney, sumMoney } from '../../lib/money';
import { parseMoneyPtBr, PdfLaunchDraft } from '../../lib/pdfInvoiceService';
import type { ExtractionOrigin } from '../../lib/pdfDeterministicExtractor';

export type QueueFilterTab = 'todos' | 'pendentes' | 'pendencia' | 'lancados';

export const DEFAULT_IMPOSTOS: ImpostoItem[] = [
  { id: '2', nome: '1. ISS' },
  { id: '3', nome: '2. PIS/COFINS/CSLL' },
  { id: '1', nome: '3. INSS' },
  { id: '5', nome: '4. IRRF' },
];

export interface DraftMetrics {
  bruto: number;
  totalRetido: number;
  liquido: number;
  somaParcelas: number;
  parcelasDiff: number;
}

export function distributeNetEvenly(total: number, count: number): number[] {
  if (count <= 0) return [];
  return distributeMoney(Math.max(0, total), count);
}

export function computeDraftMetrics(draft?: PdfLaunchDraft | null): DraftMetrics {
  if (!draft) {
    return { bruto: 0, totalRetido: 0, liquido: 0, somaParcelas: 0, parcelasDiff: 0 };
  }
  const bruto = parseMoneyPtBr(draft.valorBruto);
  const totalRetido = sumMoney(
    draft.retencoes.filter((r) => r.reter).map((r) => parseMoneyPtBr(r.valor))
  );
  const liquido = Math.max(0, subMoney(bruto, totalRetido));
  const somaParcelas = sumMoney(draft.parcelas.map((p) => parseMoneyPtBr(p.valor)));
  const parcelasDiff = subMoney(somaParcelas, liquido);
  return { bruto, totalRetido, liquido, somaParcelas, parcelasDiff };
}

export function addMonthsIso(isoDate: string, months: number): string {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return isoDate;
  const year = Number(m[1]);
  const monthIdx = Number(m[2]) - 1;
  const day = Number(m[3]);
  const total = year * 12 + monthIdx + months;
  const ty = Math.floor(total / 12);
  const tm = total % 12;
  const maxDay = new Date(ty, tm + 1, 0).getDate();
  return `${ty}-${String(tm + 1).padStart(2, '0')}-${String(Math.min(day, maxDay)).padStart(2, '0')}`;
}

export function formatImpostoOptionLabel(imp: ImpostoItem): string {
  const nome = (imp.nome || '').trim();
  if (/^\d+(\.\d+)*\s*[-.]/.test(nome)) return nome;
  return `${imp.id}. ${nome}`;
}

export function formatExtractionOriginShort(origin?: ExtractionOrigin): string {
  switch (origin) {
    case 'regra_layout':
      return 'Layout aprendido';
    case 'ocr_local':
      return 'OCR local';
    case 'ia_fallback':
      return 'IA (fallback)';
    case 'parser_local':
    default:
      return 'Leitura local';
  }
}
