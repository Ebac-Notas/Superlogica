import type { PaystubRow } from './types';
import {
  parseMoneyBr,
  roundMoney2,
  sumMoney,
  subMoney,
  toCents,
  fromCents,
} from '../money';

export const parseCurrency = (value: string): number => {
  if (!value || typeof value !== 'string') return 0;
  return parseMoneyBr(value);
};

const round2 = roundMoney2;

export const normalizeText = (text: string): string => {
  if (!text) return '';
  return text
    .toLowerCase()
    .replace(/[º°]/g, 'o')
    .replace(/ª/g, 'a')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
};

export type DecimoTerceiroTipo = 'none' | 'adiantamento' | 'segunda_parcela';
export type Row13thClassification = 'none' | 'adiantamento' | 'rendimento' | 'deducao';

export interface DecimoTerceiroItem {
  rubrica: string;
  descricao: string;
  valor: number;
  categoria: 'adiantamento' | 'rendimento' | 'deducao';
}

export const classify13thRow = (row: PaystubRow): Row13thClassification => {
  const descNorm = normalizeText(row.Descrição);
  const mentions13th =
    /\b13o\b/.test(descNorm) ||
    descNorm.includes('13o') ||
    /\b13\s+salario/.test(descNorm) ||
    descNorm.includes('decimo terceiro');

  if (!mentions13th) return 'none';

  const rendimento = parseCurrency(row.Rendimentos);
  const desconto = parseCurrency(row.Descontos);
  const descCompact = descNorm.replace(/\./g, '');

  const isDeductionName =
    descNorm.includes('desconto de adiantamento') ||
    descNorm.includes('desc adiantamento') ||
    descNorm.includes('desc. adiantamento') ||
    descNorm.includes('inss') ||
    descCompact.includes('irrf') ||
    descCompact.includes('irpd') ||
    descNorm.includes('imposto de renda') ||
    descNorm.includes('pensao');

  if (isDeductionName || (desconto > 0 && rendimento <= 0)) {
    return 'deducao';
  }

  if (descNorm.includes('adiantamento')) {
    return 'adiantamento';
  }

  return 'rendimento';
};

export interface CalculatedValues {
  alimentacaoSum: number;
  transporteSum: number;
  decimoTerceiroSum: number;
  decimoTerceiroBruto: number;
  decimoTerceiroDeducoes: number;
  decimoTerceiroTipo: DecimoTerceiroTipo;
  decimoTerceiroComplemento: string;
  decimoTerceiroItens: DecimoTerceiroItem[];
  alimentacaoValues: number[];
  transporteValues: number[];
  decimoTerceiroValues: number[];
}

export const calculateTotals = (rows: PaystubRow[]): CalculatedValues => {
  const alimentacaoValues: number[] = [];
  const transporteValues: number[] = [];
  const decimoTerceiroValues: number[] = [];
  const decimoTerceiroItens: DecimoTerceiroItem[] = [];

  let hasAdiantamento13 = false;
  let hasMain13Earning = false;
  let has13Deduction = false;
  let decimoTerceiroBrutoCents = 0;
  let decimoTerceiroDeducoesCents = 0;

  rows.forEach(row => {
    const descNorm = normalizeText(row.Descrição);
    const rendimento = parseCurrency(row.Rendimentos);
    const desconto = parseCurrency(row.Descontos);

    if (descNorm.includes('alimentacao') || descNorm.includes('cesta')) {
      if (rendimento > 0) alimentacaoValues.push(rendimento);
      if (desconto > 0) alimentacaoValues.push(-desconto);
    }

    // Rule: ignore 'transporte' if description contains '%'
    if (descNorm.includes('transporte') && !row.Descrição.includes('%')) {
      if (rendimento > 0) transporteValues.push(rendimento);
      if (desconto > 0) transporteValues.push(-desconto);
    }

    const row13Type = classify13thRow(row);
    if (row13Type === 'adiantamento') {
      hasAdiantamento13 = true;
      if (rendimento > 0) {
        decimoTerceiroBrutoCents += toCents(rendimento);
        decimoTerceiroValues.push(rendimento);
        decimoTerceiroItens.push({
          rubrica: row.Rubrica,
          descricao: row.Descrição,
          valor: rendimento,
          categoria: 'adiantamento',
        });
      }
      if (desconto > 0) {
        has13Deduction = true;
        decimoTerceiroDeducoesCents += toCents(desconto);
        decimoTerceiroValues.push(-desconto);
        decimoTerceiroItens.push({
          rubrica: row.Rubrica,
          descricao: row.Descrição,
          valor: desconto,
          categoria: 'deducao',
        });
      }
    } else if (row13Type === 'rendimento') {
      hasMain13Earning = true;
      if (rendimento > 0) {
        decimoTerceiroBrutoCents += toCents(rendimento);
        decimoTerceiroValues.push(rendimento);
        decimoTerceiroItens.push({
          rubrica: row.Rubrica,
          descricao: row.Descrição,
          valor: rendimento,
          categoria: 'rendimento',
        });
      }
      if (desconto > 0) {
        has13Deduction = true;
        decimoTerceiroDeducoesCents += toCents(desconto);
        decimoTerceiroValues.push(-desconto);
        decimoTerceiroItens.push({
          rubrica: row.Rubrica,
          descricao: row.Descrição,
          valor: desconto,
          categoria: 'deducao',
        });
      }
    } else if (row13Type === 'deducao') {
      if (desconto > 0) {
        has13Deduction = true;
        decimoTerceiroDeducoesCents += toCents(desconto);
        decimoTerceiroValues.push(-desconto);
        decimoTerceiroItens.push({
          rubrica: row.Rubrica,
          descricao: row.Descrição,
          valor: desconto,
          categoria: 'deducao',
        });
      }
      if (rendimento > 0) {
        hasMain13Earning = true;
        decimoTerceiroBrutoCents += toCents(rendimento);
        decimoTerceiroValues.push(rendimento);
        decimoTerceiroItens.push({
          rubrica: row.Rubrica,
          descricao: row.Descrição,
          valor: rendimento,
          categoria: 'rendimento',
        });
      }
    }
  });

  const alimentacaoSum = sumMoney(alimentacaoValues);
  const transporteSum = sumMoney(transporteValues);
  const decimoTerceiroBruto = fromCents(decimoTerceiroBrutoCents);
  const decimoTerceiroDeducoes = fromCents(decimoTerceiroDeducoesCents);

  let decimoTerceiroTipo: DecimoTerceiroTipo = 'none';
  if (has13Deduction || hasMain13Earning) {
    decimoTerceiroTipo = 'segunda_parcela';
  } else if (hasAdiantamento13) {
    decimoTerceiroTipo = 'adiantamento';
  }

  // 1ª parcela (Adiantamento) não sofre deduções; 2ª parcela abate INSS 13º, IRRF/IRPD 13º, Desc. Adiant. 13º e Pensão 13º
  const decimoTerceiroSum =
    decimoTerceiroTipo === 'adiantamento'
      ? decimoTerceiroBruto
      : subMoney(decimoTerceiroBruto, decimoTerceiroDeducoes);

  const decimoTerceiroComplemento =
    decimoTerceiroTipo === 'adiantamento' ? 'Adiantamento' : '';

  return {
    alimentacaoSum,
    transporteSum,
    decimoTerceiroSum,
    decimoTerceiroBruto,
    decimoTerceiroDeducoes,
    decimoTerceiroTipo,
    decimoTerceiroComplemento,
    decimoTerceiroItens,
    alimentacaoValues,
    transporteValues,
    decimoTerceiroValues,
  };
};

export const calculateReferences = (selectedYearMonth: string): { salarioRef: string; beneficioRef: string } => {
  if (!selectedYearMonth || !selectedYearMonth.includes('-')) {
    return { salarioRef: '', beneficioRef: '' };
  }
  const [yearStr, monthStr] = selectedYearMonth.split('-');
  const year = parseInt(yearStr, 10);
  const month = parseInt(monthStr, 10);

  const salarioRef = `${String(month).padStart(2, '0')}/${String(year).slice(-2)}`;

  let nextMonth = month + 1;
  let nextYear = year;
  if (nextMonth > 12) {
    nextMonth = 1;
    nextYear += 1;
  }
  const beneficioRef = `${String(nextMonth).padStart(2, '0')}/${String(nextYear).slice(-2)}`;

  return { salarioRef, beneficioRef };
};

export const calculateFullReferences = (
  selectedYearMonth: string
): { salarioRefFull: string; beneficioRefFull: string } => {
  if (!selectedYearMonth || !selectedYearMonth.includes('-')) {
    return { salarioRefFull: '', beneficioRefFull: '' };
  }
  const [yearStr, monthStr] = selectedYearMonth.split('-');
  const year = parseInt(yearStr, 10);
  const month = parseInt(monthStr, 10);

  const salarioRefFull = `${String(month).padStart(2, '0')}/${year}`;

  let nextMonth = month + 1;
  let nextYear = year;
  if (nextMonth > 12) {
    nextMonth = 1;
    nextYear += 1;
  }
  const beneficioRefFull = `${String(nextMonth).padStart(2, '0')}/${nextYear}`;

  return { salarioRefFull, beneficioRefFull };
};

export const getDefaultReferenceMonth = (): string => {
  const now = new Date();
  const prevMonthDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const year = prevMonthDate.getFullYear();
  const month = String(prevMonthDate.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
};

/**
 * Calcula o 5º dia útil (seg-sex) do mês seguinte ao mês de referência (ex: Ref 09/2026 -> 5º dia útil de 10/2026).
 */
export const getDefaultPayrollDueDate = (selectedYearMonth: string): string => {
  if (!selectedYearMonth || !selectedYearMonth.includes('-')) {
    return new Date().toISOString().split('T')[0];
  }
  const [yearStr, monthStr] = selectedYearMonth.split('-');
  let year = parseInt(yearStr, 10);
  let month = parseInt(monthStr, 10) + 1; // próximo mês (1-indexed)
  if (month > 12) {
    month = 1;
    year += 1;
  }

  let businessDays = 0;
  for (let day = 1; day <= 15; day++) {
    const dt = new Date(year, month - 1, day);
    const dow = dt.getDay();
    if (dow !== 0 && dow !== 6) {
      businessDays += 1;
      if (businessDays === 5) {
        return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      }
    }
  }
  return `${year}-${String(month).padStart(2, '0')}-05`;
};

export interface AdjustedPaystubValues {
  salario: number;
  alimentacao: number;
  transporte: number;
  decimoTerceiro: number;
  isSalarioNegativo: boolean;
  alimentacaoDeducted: boolean;
  transporteDeducted: boolean;
  decimoTerceiroDeducted: boolean;
}

/**
 * Usado na exportação Excel (Planilha Consolidada):
 * Mantém Salário Líquido Total intacto; se alimentação/transporte/13º < 0, zera o item
 * sem deduzir novamente do salário (pois o líquido da folha já contempla os descontos).
 */
export const adjustPaystubValues = (
  rawSalario: number,
  rawAlimentacao: number,
  rawTransporte: number,
  rawDecimoTerceiro = 0
): AdjustedPaystubValues => {
  let salario = rawSalario;
  let alimentacao = rawAlimentacao;
  let transporte = rawTransporte;
  let decimoTerceiro = rawDecimoTerceiro;

  if (alimentacao < 0) {
    alimentacao = 0;
  }

  if (transporte < 0) {
    transporte = 0;
  }

  if (decimoTerceiro < 0) {
    decimoTerceiro = 0;
  }

  salario = round2(salario);
  if (Math.abs(salario) < 0.005) salario = 0;

  return {
    salario,
    alimentacao: round2(alimentacao),
    transporte: round2(transporte),
    decimoTerceiro: round2(decimoTerceiro),
    isSalarioNegativo: salario < 0,
    alimentacaoDeducted: false,
    transporteDeducted: false,
    decimoTerceiroDeducted: false,
  };
};

/**
 * Usado na exportação PDF, pré-visualização da Folha de Classificação e rateio contábil:
 * Salário = Total da folha (já líquido) MENOS alimentação positiva MENOS transporte positivo MENOS 13º positivo.
 * Se alimentação/transporte/13º <= 0, define como Ausente (0) sem deduzir do salário,
 * garantindo que Salários + Alimentação + Transporte (+ 13º) seja sempre igual ao Total Folha.
 */
export const adjustPaystubValuesForPdf = (
  rawSalario: number,
  rawAlimentacao: number,
  rawTransporte: number,
  rawDecimoTerceiro = 0
): AdjustedPaystubValues => {
  let salarioCents = toCents(rawSalario);
  let alimentacaoCents = toCents(rawAlimentacao);
  let transporteCents = toCents(rawTransporte);
  let decimoTerceiroCents = toCents(rawDecimoTerceiro);

  if (alimentacaoCents > 0) {
    salarioCents -= alimentacaoCents;
  } else if (alimentacaoCents < 0) {
    alimentacaoCents = 0;
  }

  if (transporteCents > 0) {
    salarioCents -= transporteCents;
  } else if (transporteCents < 0) {
    transporteCents = 0;
  }

  if (decimoTerceiroCents > 0) {
    salarioCents -= decimoTerceiroCents;
  } else if (decimoTerceiroCents < 0) {
    decimoTerceiroCents = 0;
  }

  const salario = fromCents(salarioCents);

  return {
    salario,
    alimentacao: fromCents(alimentacaoCents),
    transporte: fromCents(transporteCents),
    decimoTerceiro: fromCents(decimoTerceiroCents),
    isSalarioNegativo: salario < 0,
    alimentacaoDeducted: false,
    transporteDeducted: false,
    decimoTerceiroDeducted: false,
  };
};

export const formatWindowsSearchQuery = (rawInput: string, includePdf = true): string => {
  const lines = rawInput
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0);

  if (lines.length === 0) return '';

  return lines
    .map(code => {
      if (!includePdf) return code;
      return code.toLowerCase().endsWith('.pdf') ? code : `${code}.pdf`;
    })
    .join(' OR ');
};
