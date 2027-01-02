import { ImpostoItem } from '../../types';
import { calcularVencimentoRetencao } from '../../lib/tributacaoData';
import { toCents, fromCents, roundMoney2 } from '../../lib/money';

export interface ApropriacaoRow {
  id: string;
  contaId: string;
  complemento: string;
  valor: string;
  idGrupoSaldo: string;
}

export interface RetencaoRow {
  id: string;
  imposto: string;
  vencimento: string;
  valor: string;
  reter: boolean;
  complemento: string;
}

export interface ParcelaFormRow {
  id: string;
  numeroParcela: number;
  totalParcelas: number;
  vencimento: string;
  valor: string;
  formaPagamento: string;
  dirty?: boolean;
}

export function addMonthsKeepingDay(isoDate: string, monthsToAdd: number): string {
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return isoDate;
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const day = Number(match[3]);
  const totalMonths = year * 12 + monthIndex + monthsToAdd;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = totalMonths % 12;
  const maxDayInMonth = new Date(targetYear, targetMonth + 1, 0).getDate();
  const clampedDay = Math.min(day, maxDayInMonth);
  return `${targetYear}-${String(targetMonth + 1).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

export function distributeAmountEvenly(total: number, count: number): number[] {
  if (count <= 0) return [];
  const totalCents = Math.max(0, toCents(total));
  const baseCents = Math.floor(totalCents / count);
  const remainderCents = totalCents - baseCents * count;
  return Array.from({ length: count }, (_, idx) => {
    const cents = baseCents + (idx === 0 ? remainderCents : 0);
    return fromCents(cents);
  });
}

/**
 * Calcula o vencimento sugerido do imposto retido:
 * - ISS, INSS e IR/IRRF: dia 20 do mês posterior à emissão da nota
 * - PCC (PIS/COFINS/CSLL): dia 20 do mês posterior ao vencimento
 */
export function calcularVencimentoEncargo(
  impostoIdOuNome: string,
  dataDocumentoIso: string,
  dataVencimentoIso: string,
  impostosList?: ImpostoItem[]
): string {
  return calcularVencimentoRetencao(
    impostoIdOuNome,
    dataDocumentoIso,
    dataVencimentoIso,
    impostosList
  );
}

export function formatImpostoLabel(imp: ImpostoItem): string {
  const nome = (imp.nome || '').trim();
  if (/^\d+(\.\d+)*\s*[-.]/.test(nome)) {
    return nome;
  }
  return `${imp.id}. ${nome}`;
}

/**
 * Converte texto digitado em valor monetário (aceita "1.137,00", "1137,00", "1137.00")
 * com precisão exata em centavos inteiros.
 */
export function parseMoneyInput(val: string): number {
  if (!val) return 0;
  const sanitized = val.trim().replace(/[^0-9.,-]/g, '');
  if (!sanitized || sanitized === '-') return 0;

  let normalized = sanitized;
  if (sanitized.includes(',') && sanitized.includes('.')) {
    if (sanitized.lastIndexOf(',') > sanitized.lastIndexOf('.')) {
      normalized = sanitized.replace(/\./g, '').replace(',', '.');
    } else {
      normalized = sanitized.replace(/,/g, '');
    }
  } else if (sanitized.includes(',')) {
    normalized = sanitized.replace(',', '.');
  } else if (sanitized.includes('.')) {
    const parts = sanitized.split('.');
    if (!(parts.length === 2 && parts[1].length >= 1 && parts[1].length <= 2)) {
      normalized = sanitized.replace(/\./g, '');
    }
  }

  return fromCents(toCents(normalized));
}

export function formatMoedaBR(val: number): string {
  if (!Number.isFinite(val)) return '0,00';
  return roundMoney2(val).toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/**
 * Formata valor monetário ao sair do campo (ex: "150" -> "150,00", "1500" -> "1.500,00", "150,5" -> "150,50")
 */
export function formatMoneyOnBlur(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const sanitized = trimmed.replace(/[^0-9.,-]/g, '');
  if (!sanitized || sanitized === '-') return '';

  const num = parseMoneyInput(sanitized);
  if (!Number.isFinite(num)) return trimmed;
  return formatMoedaBR(num);
}
