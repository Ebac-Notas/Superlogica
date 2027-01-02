import { DespesaItem, TipoRecorrencia } from '../../types';
import { normalizeSearchText } from '../stringUtils';
import {
  parseClosingOrApiDateToIso,
  formatIsoToSuperlogicaMdy,
} from '../closingDateGuard';
import { roundMoney2 } from '../money';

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
  origemAuditoria?: string;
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

  // ISO YYYY-MM-DD ou YYYY/MM/DD com validação real de calendário
  if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(trimmed)) {
    const normalizedIso = trimmed.slice(0, 10).replace(/\//g, '-');
    return formatIsoToSuperlogicaMdy(normalizedIso, 'ISO');
  }

  // DD/MM/YYYY (padrão brasileiro da interface) ou MM/DD/YYYY (quando p2 > 12)
  const slashMatch = trimmed.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (slashMatch) {
    const n1 = parseInt(slashMatch[1], 10);
    const n2 = parseInt(slashMatch[2], 10);
    if (n2 > 12 && n1 <= 12) {
      const mdy = formatIsoToSuperlogicaMdy(trimmed, 'MDY');
      if (mdy) return mdy;
    }
    const dmy = formatIsoToSuperlogicaMdy(trimmed, 'DMY');
    if (dmy) return dmy;
    return '';
  }

  return trimmed;
}

export function normalizeSuperlogicaDateToIso(dStr?: string): string {
  if (!dStr) return '';
  const trimmed = String(dStr).trim();
  if (!trimmed) return '';
  return parseClosingOrApiDateToIso(trimmed, 'AUTO_API');
}

export function formatToSuperlogicaApiDate(dateStr?: string): string {
  if (!dateStr) return '';
  const trimmed = String(dateStr).trim();
  if (!trimmed) return '';
  const mdy = formatIsoToSuperlogicaMdy(trimmed, 'AUTO_API');
  return mdy || trimmed;
}

export function parseSafeNumber(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0;
  const parsed = parseFloat(String(value).replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : 0;
}

export function roundMoney(value: number): number {
  return roundMoney2(value);
}

export function cleanStr(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  const s = String(value).trim();
  if (!s || s === '0000-00-00' || s === '00/00/0000') return undefined;
  return s;
}

export function formatConsumoNumber(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  const raw = String(value).trim();
  if (!raw) return undefined;
  const num = parseFloat(raw.replace(',', '.'));
  if (!Number.isFinite(num) || num === 0) return undefined;
  return Number(num.toFixed(4)).toString().replace('.', ',');
}

export function unidadeConsumoToFlag(rawVal?: string | number | null): string {
  if (rawVal === null || rawVal === undefined) return '0';
  const s = String(rawVal).trim().toLowerCase();
  if (!s) return '0';
  if (s === '1' || s.includes('kw')) return '1';
  if (s === '2' || s.includes('min')) return '2';
  return '0';
}

export function normalizeUnidadeConsumo(
  rawVal: unknown,
  hasOtherConsumoData: boolean
): string | undefined {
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

export function formatParcelaLabel(
  parcelaAtual?: number,
  totalParcelas?: number
): string | undefined {
  if (parcelaAtual && totalParcelas && totalParcelas > 1) {
    return `${parcelaAtual} de ${totalParcelas}`;
  }
  if (parcelaAtual && parcelaAtual > 1 && (!totalParcelas || totalParcelas <= 0)) {
    return `Parcela ${parcelaAtual}`;
  }
  return undefined;
}

export function mapTipoRecorrenciaToFlRec(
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

export function parseSuperlogicaWriteError(status: number, data: unknown): string | null {
  const asRecord = (val: unknown): Record<string, unknown> | null =>
    val && typeof val === 'object' ? (val as Record<string, unknown>) : null;
  const pickMsg = (rec: Record<string, unknown> | null): string | null => {
    if (!rec) return null;
    if (typeof rec.msg === 'string' && rec.msg.trim()) return rec.msg;
    if (typeof rec.error === 'string' && rec.error.trim()) return rec.error;
    return null;
  };

  if (status >= 400) {
    if (Array.isArray(data)) {
      for (const item of data) {
        const msg = pickMsg(asRecord(item));
        if (msg) return msg;
      }
      return `Erro HTTP ${status}`;
    }
    return pickMsg(asRecord(data)) || `Erro HTTP ${status}`;
  }

  if (Array.isArray(data)) {
    for (const item of data) {
      const rec = asRecord(item);
      if (rec && rec.status !== undefined && rec.status !== null) {
        const st = String(rec.status);
        if (st.startsWith('4') || st.startsWith('5')) {
          return pickMsg(rec) || `Superlógica [${st}]`;
        }
      }
    }
  } else {
    const rec = asRecord(data);
    if (rec && rec.status !== undefined && rec.status !== null) {
      const st = String(rec.status);
      if (st.startsWith('4') || st.startsWith('5')) {
        return pickMsg(rec) || `Superlógica [${st}]`;
      }
    }
  }
  return null;
}

export function isPositiveNumericId(val?: string | number | null): boolean {
  if (val === undefined || val === null) return false;
  const s = String(val).trim();
  return /^\d+$/.test(s) && Number(s) > 0;
}

export function suppliersMatchStrictly(expected?: string, actual?: string): boolean {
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
