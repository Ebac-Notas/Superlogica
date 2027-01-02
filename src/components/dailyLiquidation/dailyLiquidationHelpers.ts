import {
  CondominioItem,
  LiquidacaoDiariaItem,
  LiquidacaoDiariaOverride,
} from '../../types';
import {
  extractCondominioCode3,
  normalizeSearchText,
} from '../../lib/stringUtils';
import {
  fromCents,
  parseMoneyBr,
  roundMoney2,
  toCents,
} from '../../lib/money';

export interface CondoGroup {
  idCondominio: string;
  condominioNome: string;
  items: LiquidacaoDiariaItem[];
  atrasadasCount: number;
}

export interface LiquidationResultEntry {
  item: LiquidacaoDiariaItem;
  valorLiquidado: number;
  error?: string;
}

export interface AuditLiquidationModalState {
  isOpen: boolean;
  dataLiquidacao: string;
  snapshotItems: LiquidacaoDiariaItem[];
  includedUids: Set<string>;
  overrides: Record<string, LiquidacaoDiariaOverride>;
  expandedOverrideUids: Set<string>;
  status: 'review' | 'running' | 'done';
  progress: {
    current: number;
    total: number;
    currentLabel: string;
  };
  succeeded: LiquidationResultEntry[];
  blocked: LiquidationResultEntry[];
  failed: LiquidationResultEntry[];
}

export interface BatchMarkParsedLine {
  lineNumber: number;
  rawCode: string;
  normalizedCode: string;
  valor: number;
  valorCents: number;
}

export interface BatchMarkMatchedEntry {
  rawCode: string;
  valor: number;
  item: LiquidacaoDiariaItem;
  alreadySelected: boolean;
}

export interface BatchMarkMultipleEntry {
  key: string;
  rawCode: string;
  condominioNome: string;
  valor: number;
  pastedCount: number;
  candidates: LiquidacaoDiariaItem[];
}

export interface BatchMarkLiquidatedEntry {
  key: string;
  rawCode: string;
  condominioNome: string;
  valor: number;
  fornecedor: string;
  dataLiquidacao?: string;
  count: number;
}

export interface BatchMarkNotFoundEntry {
  key: string;
  rawCode: string;
  condominioNome?: string;
  valor?: number;
  rawLine?: string;
  reason: string;
  count: number;
}

export interface BatchMarkSummary {
  totalLines: number;
  matched: BatchMarkMatchedEntry[];
  multiple: BatchMarkMultipleEntry[];
  alreadyLiquidated: BatchMarkLiquidatedEntry[];
  notFound: BatchMarkNotFoundEntry[];
}

export type OverdueScopeMode = 'month' | 'year' | 'days';

export const MONTHS_PT_LIST = [
  { value: 1, label: 'Janeiro' },
  { value: 2, label: 'Fevereiro' },
  { value: 3, label: 'Março' },
  { value: 4, label: 'Abril' },
  { value: 5, label: 'Maio' },
  { value: 6, label: 'Junho' },
  { value: 7, label: 'Julho' },
  { value: 8, label: 'Agosto' },
  { value: 9, label: 'Setembro' },
  { value: 10, label: 'Outubro' },
  { value: 11, label: 'Novembro' },
  { value: 12, label: 'Dezembro' },
];

export const parsePastedMoney = (raw: string): number | null => {
  const cleaned = (raw || '')
    .replace(/R\$/gi, '')
    .replace(/[\s\u00A0]/g, '')
    .trim();
  if (!cleaned || !/^-?[\d.,]+$/.test(cleaned)) return null;

  let normalized = cleaned;
  const hasComma = cleaned.includes(',');
  const hasDot = cleaned.includes('.');

  if (hasComma && hasDot) {
    if (cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')) {
      normalized = cleaned.replace(/\./g, '').replace(',', '.');
    } else {
      normalized = cleaned.replace(/,/g, '');
    }
  } else if (hasComma) {
    normalized = cleaned.replace(',', '.');
  } else if (hasDot) {
    const parts = cleaned.split('.');
    if (parts.length === 2 && parts[1].length >= 1 && parts[1].length <= 2) {
      normalized = cleaned;
    } else {
      normalized = cleaned.replace(/\./g, '');
    }
  }

  const num = parseFloat(normalized);
  if (!Number.isFinite(num) || num <= 0) return null;
  return roundMoney2(num);
};

export const normalizeCondoCode = (raw: string): string => {
  const trimmed = (raw || '').trim();
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return trimmed.toUpperCase();
  return digits.length <= 3 ? digits.padStart(3, '0') : digits;
};

export const parseExcelBatchLines = (
  rawText: string
): {
  valid: BatchMarkParsedLine[];
  invalid: Array<{ lineNumber: number; rawLine: string; reason: string }>;
} => {
  const rawLines = (rawText || '').split(/\r?\n/);
  const valid: BatchMarkParsedLine[] = [];
  const invalid: Array<{ lineNumber: number; rawLine: string; reason: string }> = [];

  rawLines.forEach((rawLine, idx) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;

    let col1 = '';
    let col2 = '';

    if (trimmed.includes('\t')) {
      const parts = rawLine
        .split('\t')
        .map((p) => p.trim())
        .filter((p) => p !== '');
      col1 = parts[0] || '';
      col2 = parts[1] || '';
    } else if (trimmed.includes(';')) {
      const parts = trimmed
        .split(';')
        .map((p) => p.trim())
        .filter((p) => p !== '');
      col1 = parts[0] || '';
      col2 = parts[1] || '';
    } else {
      const m = trimmed.match(/^(\S+)\s+(.+)$/);
      if (m) {
        col1 = m[1].trim();
        col2 = m[2].trim();
      }
    }

    const valor = parsePastedMoney(col2);
    const hasDigitsInCode = /\d/.test(col1);

    // Ignora eventual linha de cabeçalho colada do Excel (ex: "Condomínio\tValor")
    if (valid.length === 0 && !hasDigitsInCode && valor === null) {
      return;
    }

    if (!col1 || !hasDigitsInCode) {
      invalid.push({
        lineNumber: idx + 1,
        rawLine: trimmed,
        reason: 'Código do condomínio não identificado na linha.',
      });
      return;
    }

    if (valor === null) {
      invalid.push({
        lineNumber: idx + 1,
        rawLine: trimmed,
        reason: 'Valor monetário inválido ou ausente.',
      });
      return;
    }

    valid.push({
      lineNumber: idx + 1,
      rawCode: col1,
      normalizedCode: normalizeCondoCode(col1),
      valor,
      valorCents: toCents(valor),
    });
  });

  return { valid, invalid };
};

export const resolveCondominioByCode = (
  rawCode: string,
  condos: CondominioItem[]
): CondominioItem | null => {
  const digits = (rawCode || '').replace(/\D/g, '');
  if (!digits) return null;
  const code3 = digits.length <= 3 ? digits.padStart(3, '0') : digits;
  const numVal = Number(digits);

  // 1. Prioridade: código de 3 dígitos no início do nome/fantasia (ex: "009 Condomínio...")
  for (const c of condos) {
    const cCode3 = extractCondominioCode3(c);
    if (cCode3 && (cCode3 === code3 || Number(cCode3) === numVal)) {
      return c;
    }
    const prefixMatch = (c.nome || '').trim().match(/^(\d+)(?=\D|$)/);
    if (prefixMatch && Number(prefixMatch[1]) === numVal) {
      return c;
    }
  }

  // 2. Fallback: ID interno do condomínio na Superlógica
  for (const c of condos) {
    const idDigits = String(c.id || '').replace(/\D/g, '');
    if (idDigits && (idDigits === digits || Number(idDigits) === numVal)) {
      return c;
    }
  }

  return null;
};

export const getTodayLocalIso = (): string => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

export const shiftIsoDate = (isoDate: string, deltaDays: number): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || '').trim());
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date();
  d.setDate(d.getDate() + deltaDays);
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${mo}-${day}`;
};

export const getDefaultOverdueMonthYear = (dayWindowStartIso: string): { year: number; month: number } => {
  const maxOverdueEnd = shiftIsoDate(dayWindowStartIso, -1);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(maxOverdueEnd);
  if (m) {
    return { year: Number(m[1]), month: Number(m[2]) };
  }
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() + 1 };
};

export const formatIsoToBr = (isoDate: string): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || '').trim());
  if (!m) return isoDate || '—';
  return `${m[3]}/${m[2]}/${m[1]}`;
};

export const formatDateWeekday = (isoDate: string): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || '').trim());
  if (!m) return '';
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const weekday = new Intl.DateTimeFormat('pt-BR', { weekday: 'long' }).format(d);
  return weekday.charAt(0).toUpperCase() + weekday.slice(1);
};

export const formatCurrency = (val: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(val || 0);

export const formatMoneyPlain = (val: number): string =>
  new Intl.NumberFormat('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(val) ? val : 0);

export const parseMoney = (val: string): number => {
  const parsed = parseMoneyBr(val);
  return Math.max(0, parsed);
};

export const roundMoney = roundMoney2;

export const computeFinalValor = (
  item: LiquidacaoDiariaItem,
  override?: LiquidacaoDiariaOverride
): number => {
  const baseCents = toCents(item.valorOriginal ?? item.valor ?? 0);
  const descontoCents = toCents(override?.valorDesconto ?? item.valorDesconto ?? 0);
  const jurosCents = toCents(override?.valorJuros ?? item.valorJuros ?? 0);
  const multaCents = toCents(override?.valorMulta ?? item.valorMulta ?? 0);
  return fromCents(Math.max(0, baseCents - descontoCents + jurosCents + multaCents));
};

export const hasAnyOverride = (override?: LiquidacaoDiariaOverride): boolean => {
  if (!override) return false;
  return (
    (override.valorDesconto !== undefined && override.valorDesconto > 0) ||
    (override.valorJuros !== undefined && override.valorJuros > 0) ||
    (override.valorMulta !== undefined && override.valorMulta > 0) ||
    override.idContaBancaria !== undefined ||
    override.formaPagamento !== undefined ||
    (override.numeroCheque !== undefined && override.numeroCheque.trim() !== '')
  );
};

export const isEncargoGovernamental = (fornecedor: string): boolean => {
  const norm = normalizeSearchText(fornecedor);
  return (
    norm.includes('governo do distrito federal') ||
    norm.includes('ministerio da fazenda')
  );
};
