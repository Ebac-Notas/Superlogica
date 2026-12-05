import type { PaystubRow } from './types';

export const parseCurrency = (value: string): number => {
  if (!value || typeof value !== 'string') return 0;
  return parseFloat(value.replace(/\./g, '').replace(',', '.'));
};

export const normalizeText = (text: string): string => {
  if (!text) return '';
  return text
    .toLowerCase()
    .replace(/º/g, 'o')
    .replace(/ª/g, 'a')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
};

export interface CalculatedValues {
  alimentacaoSum: number;
  transporteSum: number;
  decimoTerceiroSum: number;
  alimentacaoValues: number[];
  transporteValues: number[];
  decimoTerceiroValues: number[];
}

export const calculateTotals = (rows: PaystubRow[]): CalculatedValues => {
  const alimentacaoValues: number[] = [];
  const transporteValues: number[] = [];
  const decimoTerceiroValues: number[] = [];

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

    const isTarget13th = descNorm.includes('adiantamento de 13o') || descNorm.includes('13o salario');
    const isIgnored13thDiscount =
      descNorm.includes('inss') ||
      descNorm.replace(/\./g, '').includes('irrf') ||
      descNorm.includes('pensao alimenticia');
    const isExcludedAdiantamento = descNorm.includes('desconto de adiantamento de');

    if (isTarget13th && !isIgnored13thDiscount && !isExcludedAdiantamento) {
      if (rendimento > 0) decimoTerceiroValues.push(rendimento);
      if (desconto > 0) decimoTerceiroValues.push(-desconto);
    }
  });

  const alimentacaoSum = alimentacaoValues.reduce((sum, val) => sum + val, 0);
  const transporteSum = transporteValues.reduce((sum, val) => sum + val, 0);
  const decimoTerceiroSum = decimoTerceiroValues.reduce((sum, val) => sum + val, 0);

  return {
    alimentacaoSum,
    transporteSum,
    decimoTerceiroSum,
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
  isSalarioNegativo: boolean;
  alimentacaoDeducted: boolean;
  transporteDeducted: boolean;
}

/**
 * Usado na exportação Excel (Planilha Consolidada):
 * Mantém Salário Líquido Total intacto; se alimentação/transporte < 0, zera o benefício e deduz do salário.
 */
export const adjustPaystubValues = (
  rawSalario: number,
  rawAlimentacao: number,
  rawTransporte: number
): AdjustedPaystubValues => {
  let salario = rawSalario;
  let alimentacao = rawAlimentacao;
  let transporte = rawTransporte;
  let alimentacaoDeducted = false;
  let transporteDeducted = false;

  if (alimentacao < 0) {
    salario += alimentacao;
    alimentacao = 0;
    alimentacaoDeducted = true;
  }

  if (transporte < 0) {
    salario += transporte;
    transporte = 0;
    transporteDeducted = true;
  }

  return {
    salario,
    alimentacao,
    transporte,
    isSalarioNegativo: salario < 0,
    alimentacaoDeducted,
    transporteDeducted,
  };
};

/**
 * Usado na exportação PDF, pré-visualização da Folha de Classificação e rateio contábil:
 * Salário = Total da folha MENOS alimentação MENOS transporte.
 * Se alimentação/transporte < 0, define como Ausente (0) e deduz a diferença do salário.
 */
export const adjustPaystubValuesForPdf = (
  rawSalario: number,
  rawAlimentacao: number,
  rawTransporte: number
): AdjustedPaystubValues => {
  let salario = rawSalario;
  let alimentacao = rawAlimentacao;
  let transporte = rawTransporte;
  let alimentacaoDeducted = false;
  let transporteDeducted = false;

  if (alimentacao > 0) {
    salario -= alimentacao;
  } else if (alimentacao < 0) {
    salario += alimentacao;
    alimentacao = 0;
    alimentacaoDeducted = true;
  }

  if (transporte > 0) {
    salario -= transporte;
  } else if (transporte < 0) {
    salario += transporte;
    transporte = 0;
    transporteDeducted = true;
  }

  return {
    salario,
    alimentacao,
    transporte,
    isSalarioNegativo: salario < 0,
    alimentacaoDeducted,
    transporteDeducted,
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
