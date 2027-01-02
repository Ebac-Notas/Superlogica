import type { FolhaDocumentItem } from '../../lib/folha/types';
import {
  calculateTotals,
  adjustPaystubValuesForPdf,
  parseCurrency,
  type DecimoTerceiroTipo,
  type DecimoTerceiroItem,
} from '../../lib/folha/calculations';
import { roundMoney2, subMoney, sumMoney } from '../../lib/money';

export const round2 = (val: number): number => roundMoney2(val);

export const formatBrl = (val: number): string =>
  roundMoney2(val).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export const formatPdfCurrencyDisplay = (val: number): string => {
  if (val === undefined || val === null || val <= 0) return 'Ausente';
  return roundMoney2(val).toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
};

export const triggerBlobDownload = (blob: Blob, fileName: string): void => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

export interface ComputedFolhaValues {
  rawSalarioLiquido: number;
  rawAlimentacao: number;
  rawTransporte: number;
  decimoTerceiro: number;
  decimoTerceiroBruto: number;
  decimoTerceiroDeducoes: number;
  decimoTerceiroTipo: DecimoTerceiroTipo;
  decimoTerceiroComplemento: string;
  decimoTerceiroItens: DecimoTerceiroItem[];
  hasDecimoTerceiro: boolean;
  isFolhaExclusiva13: boolean;
  diferencaConferencia13: number;
  salario: number;
  alimentacao: number;
  transporte: number;
  isSalarioNegativo: boolean;
  totalRateio: number;
  hasManualOverride: boolean;
}

export const computeFolhaValues = (doc: FolhaDocumentItem): ComputedFolhaValues => {
  if (!doc.result) {
    return {
      rawSalarioLiquido: 0,
      rawAlimentacao: 0,
      rawTransporte: 0,
      decimoTerceiro: 0,
      decimoTerceiroBruto: 0,
      decimoTerceiroDeducoes: 0,
      decimoTerceiroTipo: 'none',
      decimoTerceiroComplemento: '',
      decimoTerceiroItens: [],
      hasDecimoTerceiro: false,
      isFolhaExclusiva13: false,
      diferencaConferencia13: 0,
      salario: 0,
      alimentacao: 0,
      transporte: 0,
      isSalarioNegativo: false,
      totalRateio: 0,
      hasManualOverride: false,
    };
  }

  const {
    alimentacaoSum,
    transporteSum,
    decimoTerceiroSum,
    decimoTerceiroBruto,
    decimoTerceiroDeducoes,
    decimoTerceiroTipo,
    decimoTerceiroComplemento,
    decimoTerceiroItens,
  } = calculateTotals(doc.result.rows);

  const rawSalarioLiquido = doc.result.totals['Salário Líquido Total']
    ? parseCurrency(doc.result.totals['Salário Líquido Total'])
    : 0;

  const adjusted = adjustPaystubValuesForPdf(
    rawSalarioLiquido,
    alimentacaoSum,
    transporteSum,
    decimoTerceiroSum
  );

  const hasManualOverride =
    doc.salarioOverride !== undefined ||
    doc.alimentacaoOverride !== undefined ||
    doc.transporteOverride !== undefined ||
    doc.decimoTerceiroOverride !== undefined;

  const salario = round2(doc.salarioOverride !== undefined ? doc.salarioOverride : adjusted.salario);
  const alimentacao = round2(
    doc.alimentacaoOverride !== undefined ? doc.alimentacaoOverride : adjusted.alimentacao
  );
  const transporte = round2(
    doc.transporteOverride !== undefined ? doc.transporteOverride : adjusted.transporte
  );
  const decimoTerceiro = round2(
    doc.decimoTerceiroOverride !== undefined ? doc.decimoTerceiroOverride : adjusted.decimoTerceiro
  );

  const hasDecimoTerceiro = decimoTerceiroTipo !== 'none' || decimoTerceiro > 0;
  const isFolhaExclusiva13 =
    hasDecimoTerceiro && salario === 0 && alimentacao === 0 && transporte === 0;
  const diferencaConferencia13 = isFolhaExclusiva13
    ? subMoney(rawSalarioLiquido, decimoTerceiroSum)
    : 0;

  const totalRateio = sumMoney([
    Math.max(0, salario),
    Math.max(0, alimentacao),
    Math.max(0, transporte),
    Math.max(0, decimoTerceiro),
  ]);

  return {
    rawSalarioLiquido: round2(rawSalarioLiquido),
    rawAlimentacao: round2(alimentacaoSum),
    rawTransporte: round2(transporteSum),
    decimoTerceiro,
    decimoTerceiroBruto: round2(decimoTerceiroBruto),
    decimoTerceiroDeducoes: round2(decimoTerceiroDeducoes),
    decimoTerceiroTipo,
    decimoTerceiroComplemento,
    decimoTerceiroItens,
    hasDecimoTerceiro,
    isFolhaExclusiva13,
    diferencaConferencia13,
    salario,
    alimentacao,
    transporte,
    isSalarioNegativo: salario < 0,
    totalRateio,
    hasManualOverride,
  };
};
