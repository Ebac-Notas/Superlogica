import {
  DespesaItem,
  DespesaRecorrentePendente,
  PrefillRecurrentData,
  TipoRecorrencia,
} from '../../types';
import {
  addMoney,
  formatMoneyBr,
  parseMoneyBr,
  roundMoney2,
  sumMoney,
} from '../../lib/money';

export type TabType = 'todas' | 'fixas' | 'variaveis';
export type DatePreset = 'mes_atual' | 'mes_anterior' | 'proximo_mes' | 'custom';

export interface BulkLaunchRow {
  item: DespesaRecorrentePendente;
  prefill: PrefillRecurrentData;
  vencimento: string;
  valorText: string;
  status: 'pending' | 'launching' | 'success' | 'error';
  errorMsg?: string;
}

export interface BulkLaunchModalState {
  isOpen: boolean;
  preparing: boolean;
  preparedCount: number;
  totalToPrepare: number;
  rows: BulkLaunchRow[];
  submitting: boolean;
  finished: boolean;
}

export interface RecorrenciaChangeModalState {
  isOpen: boolean;
  items: DespesaRecorrentePendente[];
  novoTipo: TipoRecorrencia;
  loading: boolean;
  error: string | null;
  successMessage: string | null;
}

/**
 * Função de verificação para ocultar silenciosamente despesas da Ebac
 */
export function isEbacExpense(item: DespesaRecorrentePendente): boolean {
  if (!item) return false;
  const str = `${item.fornecedor || ''} ${item.complemento || ''} ${item.descricaoConta || ''}`
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  return str.includes('ebac');
}

export const parseMoneyBR = (raw: string): number => parseMoneyBr(raw);

export const formatMoneyBR = (val: number): string => formatMoneyBr(val);

export const parseSafeAmount = (val: unknown): number => {
  if (val === null || val === undefined || val === '') return 0;
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  return parseMoneyBr(String(val));
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Extrai o valor BRUTO (antes de retenções de impostos e descontos) de um objeto raw da Superlógica.
 */
export const extractGrossFromRawObj = (
  raw: Record<string, unknown>,
  fallbackNet: number
): { value: number; confirmedGross: boolean } => {
  const firstParc =
    Array.isArray(raw.despesa_parcela) && isRecord(raw.despesa_parcela[0])
      ? raw.despesa_parcela[0]
      : undefined;

  const totalNf = parseSafeAmount(
    raw.vl_valordocumento_des ??
      raw.VL_VALORDOCUMENTO_DES ??
      raw.vl_rv2_totalnf_des ??
      raw.VL_RV2_TOTALNF_DES ??
      raw.vl_documento_des ??
      raw.VL_DOCUMENTO_DES ??
      firstParc?.vl_valorbruto_pdes ??
      firstParc?.VL_VALORBRUTO_PDES ??
      raw.vl_valorbruto_pdes ??
      raw.VL_VALORBRUTO_PDES
  );
  if (totalNf > 0) {
    return { value: roundMoney2(totalNf), confirmedGross: true };
  }

  if (Array.isArray(raw.apropriacao) && raw.apropriacao.length > 0) {
    const normalAps = raw.apropriacao.filter(
      (ap): ap is Record<string, unknown> =>
        isRecord(ap) && String(ap.fl_especial_apro ?? ap.FL_ESPECIAL_APRO ?? '0') !== '1'
    );
    const apSum = sumMoney(
      normalAps.map((ap) =>
        parseSafeAmount(
          ap.vl_valor_apro ?? ap.VL_VALOR_APRO ?? ap.vl_valor_pdes ?? ap.VL_VALOR_PDES
        )
      )
    );
    if (apSum > 0) {
      return {
        value: apSum,
        confirmedGross: apSum > fallbackNet + 0.005,
      };
    }
  }

  const retidoRaw = parseSafeAmount(raw.vl_rv2_valorretido_des ?? raw.VL_RV2_VALORRETIDO_DES);
  if (retidoRaw > 0 && fallbackNet > 0) {
    return { value: addMoney(fallbackNet, retidoRaw), confirmedGross: true };
  }

  return { value: fallbackNet, confirmedGross: false };
};

/**
 * Extrai o valor BRUTO de um DespesaItem completo (e opcionais retenções vinculadas).
 */
export const extractGrossFromDespesa = (
  d: DespesaItem,
  linkedRets?: DespesaItem[]
): { value: number; confirmedGross: boolean } => {
  const isSingleParcel = !d.totalParcelas || d.totalParcelas <= 1;
  const basePrincipal = d.valorOriginal && d.valorOriginal > 0 ? d.valorOriginal : d.valor || 0;

  if (isSingleParcel && d.valorTotalNf && d.valorTotalNf > 0) {
    return { value: roundMoney2(d.valorTotalNf), confirmedGross: true };
  }

  if (isSingleParcel && Array.isArray(d.apropriacoes) && d.apropriacoes.length > 0) {
    const apSum = sumMoney(
      d.apropriacoes.filter((a) => !a.especial).map((a) => Number(a.valor) || 0)
    );
    if (apSum > 0 && apSum >= basePrincipal - 0.005) {
      return {
        value: apSum,
        confirmedGross: apSum > basePrincipal + 0.005 || Boolean(d.valorRetido && d.valorRetido > 0),
      };
    }
  }

  if (d.valorRetido && d.valorRetido > 0 && basePrincipal > 0) {
    return { value: addMoney(basePrincipal, d.valorRetido), confirmedGross: true };
  }

  if (linkedRets && linkedRets.length > 0 && basePrincipal > 0) {
    const retSum = sumMoney(
      linkedRets
        .filter((r) => (r.reterImposto !== undefined ? r.reterImposto : true))
        .map((r) => Math.max(0, Number(r.valorRetido || r.valorOriginal || r.valor || 0)))
    );
    if (retSum > 0) {
      return { value: addMoney(basePrincipal, retSum), confirmedGross: true };
    }
  }

  if (d.raw && isRecord(d.raw)) {
    const fromRaw = extractGrossFromRawObj(d.raw, basePrincipal);
    if (fromRaw.confirmedGross && fromRaw.value > 0) {
      return fromRaw;
    }
  }

  return {
    value: roundMoney2(basePrincipal),
    confirmedGross: Boolean(d.valorOriginal && d.valorOriginal > (d.valor || 0) + 0.005),
  };
};
