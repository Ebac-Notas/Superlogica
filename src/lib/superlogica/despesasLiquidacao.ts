import { getEdgeFunctionUrl, DEFAULT_SUPABASE_ANON_KEY } from "../supabase";
import { queuedSuperlogicaFetch as fetch } from "../superlogicaQueue";
import {
  CondominioItem,
  DespesaItem,
  LiquidacaoDiariaItem,
} from "../../types";
import { useDebugStore } from "../debugStore";
import { normalizeSearchText, sortCondominiosByClientCode } from "../stringUtils";
import {
  getCondominioClosingDateIso,
  checkDateAgainstClosingPeriod,
  getDespesaClosedPeriodBlockReason,
  parseClosingOrApiDateToIso,
} from "../closingDateGuard";
import {
  computeBusinessDayRolloverWindow,
  getNonBusinessDayShortLabel,
} from "../brazilHolidays";
import {
  getSuperlogicaHeaders,
  clearSuperlogicaCache,
} from "./core";
import { fetchCondominios, resolveCondominioClosingDateIso } from "./condominios";
import { extractSuperlogicaStatusError } from "./favorecidos";
import {
  formatDataSuperlogica,
  normalizeSuperlogicaDateToIso,
  formatToSuperlogicaApiDate,
  parseSafeNumber,
  roundMoney,
  cleanStr,
  isPositiveNumericId,
  suppliersMatchStrictly,
} from "./despesasHelpers";
import { enrichSiblingParcelas, parseApiDespesaRaw } from "./despesasParsers";
import { fetchDespesaDetalhe, fetchDespesas } from "./despesasReads";

export async function deleteDespesa(
  accessToken: string,
  despesaId: string,
  parcelaId?: string,
  context?: {
    idCondominio?: string;
    vencimento?: string;
    dataDespesa?: string;
    dataLiquidacao?: string;
    liquidada?: boolean;
    raw?: any;
  }
): Promise<{ success: boolean; error?: string }> {
  const cleanDespesaId = despesaId ? despesaId.replace(/^[pd]_\D*/, '').trim() : '';
  const cleanParcelaId = parcelaId ? parcelaId.replace(/^[pd]_\D*/, '').trim() : '';

  const finalParcelaId = cleanParcelaId || cleanDespesaId || (parcelaId ? String(parcelaId).trim() : '') || (despesaId ? String(despesaId).trim() : '');
  const finalDespesaId = cleanDespesaId || (despesaId ? String(despesaId).trim() : '');

  if (!finalParcelaId && !finalDespesaId) {
    console.error('[deleteDespesa] Bloqueado: ID de despesa ou parcela inválido ou vazio.');
    return { success: false, error: 'Identificador da despesa ou parcela não fornecido para exclusão.' };
  }

  // Trava de segurança contábil: impede exclusão apenas de despesa já liquidada em período fechado
  const cleanCondoId = String(context?.idCondominio || context?.raw?.id_condominio_cond || '').trim();
  let refDateIso = parseClosingOrApiDateToIso(context?.dataLiquidacao);

  if (cleanCondoId && cleanCondoId !== '-1' && cleanCondoId !== '0') {
    const closingDateIso = await resolveCondominioClosingDateIso(accessToken, cleanCondoId);
    if (closingDateIso) {
      const ctxBlock = getDespesaClosedPeriodBlockReason(
        {
          liquidada: Boolean(context?.liquidada),
          dataLiquidacao: context?.dataLiquidacao,
          vencimento: context?.vencimento || '',
          dataDespesa: context?.dataDespesa,
          raw: context?.raw,
        },
        closingDateIso,
        'excluir'
      );
      if (ctxBlock) {
        return { success: false, error: ctxBlock };
      }

      // Caso o chamador não tenha informado estado de liquidação (ou esteja liquidada sem data), consulta viva antes de excluir
      if (!context || (context.liquidada && !refDateIso)) {
        const detRes = await fetchDespesaDetalhe(
          accessToken,
          cleanCondoId,
          finalDespesaId || finalParcelaId,
          finalParcelaId || undefined
        );
        if (detRes.despesa) {
          const liveBlock = getDespesaClosedPeriodBlockReason(detRes.despesa, closingDateIso, 'excluir');
          if (liveBlock) {
            return { success: false, error: liveBlock };
          }
          refDateIso = parseClosingOrApiDateToIso(detRes.despesa.dataLiquidacao);
        }
      }
    }
  }

  // Ensure any cached session keys are purged
  clearSuperlogicaCache();

  const baseUrl = getEdgeFunctionUrl();
  const payload: Record<string, any> = {
    acao: 'excluir_despesa',
    ID_PARCELA_PDES: finalParcelaId,
    ID_DESPESA_DES: finalDespesaId,
  };
  if (cleanCondoId && isPositiveNumericId(cleanCondoId)) {
    payload._guardCondoId = cleanCondoId;
  }
  if (refDateIso) {
    payload._guardRefDate = refDateIso;
  }

  const reqLog = { url: baseUrl, method: 'POST', requestBody: payload };

  try {
    const res = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: DEFAULT_SUPABASE_ANON_KEY,
        Authorization: `Bearer ${accessToken || DEFAULT_SUPABASE_ANON_KEY}`,
      },
      body: JSON.stringify(payload),
    });
    
    const text = await res.text();
    useDebugStore.getState().addLog({
      ...reqLog,
      responseStatus: res.status,
      responseBody: text,
    });

    if (!res.ok) {
      return { success: false, error: `Erro HTTP ${res.status}: ${text}` };
    }
    
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = {};
    }

    if (data?.status && (String(data.status).startsWith('4') || String(data.status).startsWith('5'))) {
       return { success: false, error: data.msg || data.error || data.description || 'Erro desconhecido da Superlógica' };
    }

    if (cleanCondoId && cleanCondoId !== '-1' && cleanCondoId !== '0') {
      const delIsoForReminder =
        parseClosingOrApiDateToIso(context?.vencimento) ||
        parseClosingOrApiDateToIso(context?.dataDespesa);
      const compForReminder = delIsoForReminder ? delIsoForReminder.slice(0, 7) : undefined;
      void import('../lembretesService')
        .then((mod) =>
          mod.scheduleCondominioLembretesReconcile(accessToken, cleanCondoId, compForReminder)
        )
        .catch(() => {});
    }

    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function estornarDespesa(
  accessToken: string,
  parcelaId: string,
  context?: {
    idCondominio?: string;
    idDespesa?: string;
    dataLiquidacao?: string;
    vencimento?: string;
    raw?: any;
  }
): Promise<{ success: boolean; error?: string }> {
  const cleanParcelaId = parcelaId ? String(parcelaId).replace(/^[pd]_\D*/, '').trim() : '';
  if (!cleanParcelaId) {
    console.error('[estornarDespesa] Bloqueado: ID da parcela não fornecido para estorno.');
    return { success: false, error: 'Identificador da parcela não fornecido para estorno.' };
  }

  // Trava de segurança contábil: impede estorno de liquidação em mês já fechado
  const cleanCondoId = String(context?.idCondominio || context?.raw?.id_condominio_cond || '').trim();
  let liqDateIso = parseClosingOrApiDateToIso(
    context?.dataLiquidacao || context?.raw?.dt_liquidacao_pdes || context?.raw?.DT_LIQUIDACAO_PDES
  );

  if (cleanCondoId && cleanCondoId !== '-1' && cleanCondoId !== '0') {
    const closingDateIso = await resolveCondominioClosingDateIso(accessToken, cleanCondoId);
    if (closingDateIso) {
      const ctxBlock = getDespesaClosedPeriodBlockReason(
        {
          liquidada: true,
          dataLiquidacao: context?.dataLiquidacao,
          vencimento: context?.vencimento || '',
          raw: context?.raw,
        },
        closingDateIso,
        'estornar'
      );
      if (ctxBlock) {
        return { success: false, error: ctxBlock };
      }

      if (!liqDateIso) {
        const cleanDespId = String(context?.idDespesa || '').replace(/^[pd]_\D*/, '').trim();
        const detRes = await fetchDespesaDetalhe(
          accessToken,
          cleanCondoId,
          cleanDespId || cleanParcelaId,
          cleanParcelaId
        );
        if (detRes.despesa) {
          const liveBlock = getDespesaClosedPeriodBlockReason(detRes.despesa, closingDateIso, 'estornar');
          if (liveBlock) {
            return { success: false, error: liveBlock };
          }
          liqDateIso = parseClosingOrApiDateToIso(detRes.despesa.dataLiquidacao);
        }
      }
    }
  }

  const baseUrl = getEdgeFunctionUrl();
  const payload: Record<string, any> = {
    acao: 'estornar_despesa',
    ID_PARCELA_PDES: cleanParcelaId,
  };
  if (cleanCondoId && isPositiveNumericId(cleanCondoId)) {
    payload._guardCondoId = cleanCondoId;
  }
  if (liqDateIso) {
    payload._guardRefDate = liqDateIso;
  }

  const reqLog = { url: baseUrl, method: 'POST', requestBody: payload };

  try {
    const res = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: DEFAULT_SUPABASE_ANON_KEY,
        Authorization: `Bearer ${accessToken || DEFAULT_SUPABASE_ANON_KEY}`,
      },
      body: JSON.stringify(payload),
    });
    
    const text = await res.text();
    useDebugStore.getState().addLog({
      ...reqLog,
      responseStatus: res.status,
      responseBody: text,
    });

    if (!res.ok) {
      return { success: false, error: `Erro HTTP ${res.status}: ${text}` };
    }
    
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = {};
    }

    if (data?.status && (String(data.status).startsWith('4') || String(data.status).startsWith('5'))) {
       return { success: false, error: data.msg || data.error || data.description || 'Erro desconhecido da Superlógica' };
    }

    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

function getTodayLocalIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function shiftIsoDateDays(isoDate: string, deltaDays: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || '').trim());
  const base = match
    ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
    : new Date();
  base.setDate(base.getDate() + deltaDays);
  const y = base.getFullYear();
  const m = String(base.getMonth() + 1).padStart(2, '0');
  const d = String(base.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function diffIsoDateDays(earlierIso: string, laterIso: string): number {
  const m1 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(earlierIso || '').trim());
  const m2 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(laterIso || '').trim());
  if (!m1 || !m2) return 0;
  const d1 = Date.UTC(Number(m1[1]), Number(m1[2]) - 1, Number(m1[3]));
  const d2 = Date.UTC(Number(m2[1]), Number(m2[2]) - 1, Number(m2[3]));
  return Math.max(0, Math.round((d2 - d1) / (24 * 60 * 60 * 1000)));
}

export async function liquidarDespesa(
  accessToken: string,
  despesa: {
    idCondominio?: string;
    idDespesa?: string;
    idParcela?: string;
    valor?: number;
    dataLiquidacao?: string;
    formaPagamento?: string;
    idContaBancaria?: string;
    numeroCheque?: string;
    valorDesconto?: number;
    valorJuros?: number;
    valorMulta?: number;
    emitirRecibo?: boolean;
    strictPreVerify?: boolean;
    expectedFornecedor?: string;
  }
): Promise<{ success: boolean; blocked?: boolean; error?: string; data?: any }> {
  const cleanCondo = despesa.idCondominio ? String(despesa.idCondominio).trim() : '';
  const cleanIdDespesa = despesa.idDespesa
    ? String(despesa.idDespesa).replace(/^[pd]_/, '').split('_')[0].trim()
    : '';
  const cleanIdParcela = despesa.idParcela
    ? String(despesa.idParcela).replace(/^[pd]_/, '').split('_')[0].trim()
    : '';

  const hasValidDesp = isPositiveNumericId(cleanIdDespesa);
  const hasValidParc = isPositiveNumericId(cleanIdParcela);
  const hasValidCondo = isPositiveNumericId(cleanCondo);

  if (!hasValidDesp && !hasValidParc) {
    console.error('[liquidarDespesa] Bloqueado: ID de despesa ou parcela não fornecido para liquidação pontual.');
    return {
      success: false,
      blocked: true,
      error: 'Liquidação bloqueada por segurança: identificador numérico da despesa ou parcela é obrigatório.',
    };
  }

  if (despesa.strictPreVerify && !hasValidCondo) {
    return {
      success: false,
      blocked: true,
      error: `Liquidação bloqueada por segurança: ID do condomínio inválido ("${cleanCondo || 'vazio'}").`,
    };
  }

  // Trava de segurança contábil: impede liquidar com data igual ou anterior ao fechamento do condomínio
  if (hasValidCondo) {
    const closingDateIso = await resolveCondominioClosingDateIso(accessToken, cleanCondo);
    if (closingDateIso) {
      const targetLiqDate = despesa.dataLiquidacao || getTodayLocalIsoDate();
      const closedLiqMsg = checkDateAgainstClosingPeriod(
        targetLiqDate,
        closingDateIso,
        'a data de liquidação'
      );
      if (closedLiqMsg) {
        return {
          success: false,
          blocked: true,
          error: closedLiqMsg,
        };
      }
    }
  }

  // Pré-verificação estrita na Superlógica (GET) antes de gravar a liquidação
  if (despesa.strictPreVerify && hasValidCondo) {
    try {
      const detRes = await fetchDespesaDetalhe(
        accessToken,
        cleanCondo,
        hasValidDesp ? cleanIdDespesa : cleanIdParcela,
        hasValidParc ? cleanIdParcela : undefined
      );

      if (!detRes.despesa) {
        return {
          success: false,
          blocked: true,
          error:
            detRes.error ||
            `Liquidação bloqueada: despesa #${cleanIdDespesa || cleanIdParcela} não foi localizada no condomínio #${cleanCondo}.`,
        };
      }

      const det = detRes.despesa;
      const detCondo = String(det.idCondominio || '').trim();
      const detDespId = String(det.idDespesa || '').replace(/^[pd]_/, '').split('_')[0].trim();

      if (detCondo && detCondo !== cleanCondo) {
        return {
          success: false,
          blocked: true,
          error: `Liquidação bloqueada: despesa pertence ao condomínio #${detCondo} e não ao condomínio #${cleanCondo}.`,
        };
      }

      if (hasValidDesp && detDespId && detDespId !== cleanIdDespesa) {
        return {
          success: false,
          blocked: true,
          error: `Liquidação bloqueada: divergência de ID da despesa (esperado #${cleanIdDespesa}, encontrado #${detDespId}).`,
        };
      }

      if (det.liquidada || (det.dataLiquidacao && String(det.dataLiquidacao).trim() !== '')) {
        return {
          success: false,
          blocked: true,
          error: `Liquidação bloqueada: a despesa #${cleanIdDespesa || cleanIdParcela} já consta como liquidada na Superlógica.`,
        };
      }

      const rawStatusFlag = String(det.raw?.fl_status_pdes ?? det.raw?.FL_STATUS_PDES ?? '').trim();
      const rawCancelFlag = String(det.raw?.fl_cancelada_pdes ?? det.raw?.FL_CANCELADA_PDES ?? '').trim();
      if (rawStatusFlag === '2' || rawCancelFlag === '1') {
        return {
          success: false,
          blocked: true,
          error: `Liquidação bloqueada: a despesa #${cleanIdDespesa || cleanIdParcela} consta como cancelada/estornada na Superlógica.`,
        };
      }

      if (despesa.expectedFornecedor && det.fornecedor) {
        if (!suppliersMatchStrictly(despesa.expectedFornecedor, det.fornecedor)) {
          return {
            success: false,
            blocked: true,
            error: `Liquidação bloqueada: fornecedor divergente na Superlógica (esperado "${despesa.expectedFornecedor}", encontrado "${det.fornecedor}").`,
          };
        }
      }
    } catch (err: any) {
      return {
        success: false,
        blocked: true,
        error: `Falha na pré-verificação de segurança antes da liquidação: ${err?.message || 'erro desconhecido'}`,
      };
    }
  }

  const baseUrl = getEdgeFunctionUrl();
  const hoje = getTodayLocalIsoDate();
  const dtLiquidacao = formatDataSuperlogica(despesa.dataLiquidacao || hoje);
  const valorStr =
    despesa.valor !== undefined && !isNaN(Number(despesa.valor))
      ? Number(despesa.valor).toFixed(2)
      : undefined;
  const descontoNum = Math.max(0, Number(despesa.valorDesconto ?? 0) || 0);
  const multaNum = Math.max(0, Number(despesa.valorMulta ?? 0) || 0);
  const jurosNum = Math.max(0, Number(despesa.valorJuros ?? 0) || 0);

  const payload: Record<string, any> = {
    acao: 'liquidar_despesa',
    ID_CONDOMINIO_COND: hasValidCondo ? cleanCondo : undefined,
    ID_DESPESA_DES: hasValidDesp ? cleanIdDespesa : undefined,
    ID_PARCELA_PDES: hasValidParc ? cleanIdParcela : undefined,
    CHECK_LIQUIDAR_TODOS_CH: '0',
    DT_LIQUIDACAO_PDES: dtLiquidacao,
    VL_PAGO: valorStr,
    VL_DESCONTO_PDES: descontoNum > 0 ? descontoNum.toFixed(2) : '0',
    VL_MULTA_PDES: multaNum > 0 ? multaNum.toFixed(2) : '0',
    VL_JUROS_PDES: jurosNum > 0 ? jurosNum.toFixed(2) : '0',
  };

  if (despesa.formaPagamento !== undefined && String(despesa.formaPagamento).trim() !== '') {
    payload.ID_FORMA_PAG = String(despesa.formaPagamento).trim();
  }
  if (
    despesa.idContaBancaria &&
    despesa.idContaBancaria !== 'principal' &&
    despesa.idContaBancaria !== 'fundo_reserva'
  ) {
    payload.ID_CONTABANCO_CB = String(despesa.idContaBancaria).trim();
  }
  if (despesa.numeroCheque && despesa.numeroCheque.trim() !== '') {
    payload.NM_NUMERO_CH = despesa.numeroCheque.trim();
  }
  if (despesa.emitirRecibo !== undefined) {
    payload.FL_EMITIR_RECIBO = despesa.emitirRecibo ? '1' : '0';
  }

  const reqLog = { url: baseUrl, method: 'POST', requestBody: payload };

  try {
    const res = await fetch(baseUrl, {
      method: 'POST',
      headers: getSuperlogicaHeaders(accessToken),
      body: JSON.stringify(payload),
    });

    const text = await res.text();
    useDebugStore.getState().addLog({
      ...reqLog,
      responseStatus: res.status,
      responseBody: text,
    });

    if (!res.ok) {
      return { success: false, error: `Erro HTTP ${res.status}: ${text.slice(0, 220)}` };
    }

    let data: any;
    try {
      data = JSON.parse(text);
    } catch {
      data = {};
    }

    const slStatusErr = extractSuperlogicaStatusError(data);
    if (slStatusErr) {
      return { success: false, error: slStatusErr, data };
    }

    if (data?.status && (String(data.status).startsWith('4') || String(data.status).startsWith('5'))) {
      return {
        success: false,
        error: data.msg || data.error || data.description || 'Erro ao liquidar despesa na Superlógica.',
        data,
      };
    }

    clearSuperlogicaCache();
    return { success: true, data };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Erro de conexão ao liquidar despesa.' };
  }
}

/**
 * Consulta despesas PENDENTES reais na Superlógica para o módulo de Liquidação Diária,
 * organizadas estritamente em ordem de condomínio.
 * - Modo padrão (`includeOverdue = false`): vencimentos na janela do dia útil (`dayWindowStartDate..targetDate`),
 *   incluindo automaticamente fins de semana e feriados imediatamente anteriores quando `targetDate` for dia útil.
 * - Modo estendido (`includeOverdue = true`): inclui também pendências atrasadas do intervalo `overdueRange`
 *   (mês específico, ano específico ou janela em dias) sem poluir com lançamentos fora do período escolhido.
 */
export async function fetchDespesasPendentesLiquidacaoDiaria(
  accessToken: string,
  params: {
    targetDate: string; // YYYY-MM-DD
    dayWindowStartDate?: string; // YYYY-MM-DD (início da janela considerando fim de semana/feriados)
    includeOverdue: boolean;
    overdueRange?: { startDate: string; endDate: string } | null;
    overdueDaysWindow?: number;
    condominios: CondominioItem[];
    targetCondominioId?: string;
    onProgress?: (processed: number, total: number, currentName: string) => void;
  }
): Promise<{ items: LiquidacaoDiariaItem[]; error?: string }> {
  const { targetDate, includeOverdue, condominios, targetCondominioId, onProgress } = params;
  const overdueWindow = Math.max(1, Math.min(365, params.overdueDaysWindow ?? 30));

  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(targetDate || '').trim())) {
    return { items: [], error: 'Data selecionada inválida para consulta de liquidação.' };
  }

  const validCondos = (condominios || []).filter((c) => isPositiveNumericId(c.id));
  const condosToQuery =
    targetCondominioId && isPositiveNumericId(targetCondominioId)
      ? validCondos.filter((c) => String(c.id).trim() === String(targetCondominioId).trim())
      : validCondos;

  if (condosToQuery.length === 0) {
    return { items: [], error: 'Nenhum condomínio válido disponível para consulta.' };
  }

  // Ordena previamente os condomínios em ordem natural para feedback progressivo consistente
  const sortedCondos = [...condosToQuery].sort((a, b) =>
    (a.nome || '').localeCompare(b.nome || '', 'pt-BR', { numeric: true, sensitivity: 'base' })
  );

  const autoRolloverStart = computeBusinessDayRolloverWindow(targetDate).startDate;
  const dayStart =
    params.dayWindowStartDate &&
    /^\d{4}-\d{2}-\d{2}$/.test(params.dayWindowStartDate) &&
    params.dayWindowStartDate <= targetDate
      ? params.dayWindowStartDate
      : autoRolloverStart;
  const dayEnd = targetDate;

  // Intervalo estrito de atrasadas (sempre anterior ao início da janela do dia útil)
  const maxOverdueEnd = shiftIsoDateDays(dayStart, -1);
  let ovStart = '';
  let ovEnd = '';
  if (includeOverdue) {
    if (
      params.overdueRange &&
      /^\d{4}-\d{2}-\d{2}$/.test(params.overdueRange.startDate) &&
      /^\d{4}-\d{2}-\d{2}$/.test(params.overdueRange.endDate)
    ) {
      ovStart = params.overdueRange.startDate;
      ovEnd = params.overdueRange.endDate < maxOverdueEnd ? params.overdueRange.endDate : maxOverdueEnd;
    } else if (params.overdueRange !== null) {
      ovStart = shiftIsoDateDays(dayStart, -overdueWindow);
      ovEnd = maxOverdueEnd;
    }
  }
  const hasValidOverdueRange = Boolean(includeOverdue && ovStart && ovEnd && ovStart <= ovEnd);

  // Define 1 consulta contígua ou 2 consultas paralelas quando o mês/ano de atrasadas for distante da data atual
  const queryRanges: Array<{ dtInicio: string; dtFim: string }> = [];
  if (!hasValidOverdueRange) {
    queryRanges.push({ dtInicio: dayStart, dtFim: dayEnd });
  } else if (shiftIsoDateDays(ovEnd, 1) >= dayStart) {
    queryRanges.push({ dtInicio: ovStart, dtFim: dayEnd });
  } else {
    queryRanges.push({ dtInicio: ovStart, dtFim: ovEnd });
    queryRanges.push({ dtInicio: dayStart, dtFim: dayEnd });
  }

  const allItems: LiquidacaoDiariaItem[] = [];
  const seenKeys = new Set<string>();
  let processed = 0;
  let lastError: string | undefined;

  const baseUrl = getEdgeFunctionUrl();
  const apiRanges = queryRanges.map((rg) => ({
    dtInicio: formatToSuperlogicaApiDate(rg.dtInicio) || rg.dtInicio,
    dtFim: formatToSuperlogicaApiDate(rg.dtFim) || rg.dtFim,
  }));

  const appendParsedDespesasForCondo = (condo: CondominioItem, mergedDespesas: DespesaItem[]) => {
    const condoId = String(condo.id).trim();
    const condoNome = (condo.nome || `Condomínio #${condoId}`).trim();

    for (const d of mergedDespesas) {
      // Apenas pendentes reais (descarta qualquer item já liquidado ou cancelado/estornado)
      if (d.liquidada) continue;
      if (d.dataLiquidacao && String(d.dataLiquidacao).trim() !== '') continue;
      const rawFlagStatus = String(d.raw?.fl_status_pdes ?? d.raw?.FL_STATUS_PDES ?? '').trim();
      const rawFlagCancel = String(d.raw?.fl_cancelada_pdes ?? d.raw?.FL_CANCELADA_PDES ?? '').trim();
      if (rawFlagStatus === '1' || rawFlagStatus === '2' || rawFlagCancel === '1') continue;

      // Trava estrita de pertencimento ao condomínio consultado
      const itemCondoId = String(d.idCondominio || condoId).trim();
      if (itemCondoId !== condoId) continue;

      const venc = String(d.vencimento || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(venc)) continue;

      // Filtro rigoroso de data conforme janela do dia útil + período escolhido de atrasadas
      const inDayWindow = venc >= dayStart && venc <= dayEnd;
      const inOverdueWindow = hasValidOverdueRange && venc >= ovStart && venc <= ovEnd;
      if (!inDayWindow && !inOverdueWindow) continue;

      const cleanDesp = String(d.idDespesa || '').replace(/^[pd]_/, '').split('_')[0].trim();
      const cleanParc = String(d.idParcela || '').replace(/^[pd]_/, '').split('_')[0].trim();
      const dedupeKey = `${condoId}:::${cleanParc || cleanDesp || d.id}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      const isRolloverNaoUtil = venc >= dayStart && venc < targetDate;
      const rolloverLabel = isRolloverNaoUtil ? getNonBusinessDayShortLabel(venc) : undefined;
      const isAtrasada = venc < dayStart;
      const diasAtraso = isAtrasada ? diffIsoDateDays(venc, targetDate) : 0;
      const hasValidId = isPositiveNumericId(cleanParc) || isPositiveNumericId(cleanDesp);
      const valorNum = Number(d.valor) || 0;

      let canLiquidate = true;
      let blockedReason: string | undefined;
      if (!hasValidId) {
        canLiquidate = false;
        blockedReason = 'Despesa sem ID numérico de despesa/parcela retornado pela Superlógica.';
      } else if (valorNum <= 0) {
        canLiquidate = false;
        blockedReason = 'Despesa com valor zerado ou inválido para liquidação.';
      }

      const numeroCheque = String(d.raw?.nm_numero_ch ?? d.raw?.st_cheque_pdes ?? '').trim();

      allItems.push({
        uid: `${condoId}::${cleanDesp || '0'}::${cleanParc || d.id}`,
        idCondominio: condoId,
        condominioNome: condoNome,
        idDespesa: isPositiveNumericId(cleanDesp) ? cleanDesp : '',
        idParcela: isPositiveNumericId(cleanParc) ? cleanParc : undefined,
        fornecedor: (d.fornecedor || 'Fornecedor não informado').trim(),
        descricao: (d.complemento || '').trim(),
        contaContabil: (d.contaContabil || '').trim(),
        descricaoConta: (d.descricaoConta || '').trim() || undefined,
        numeroDocumento: (d.numeroDocumento || '').trim() || undefined,
        vencimento: venc,
        valor: valorNum,
        valorOriginal: d.valorOriginal ?? valorNum,
        valorDesconto: d.valorDesconto ?? 0,
        valorJuros: d.valorJuros ?? 0,
        valorMulta: d.valorMulta ?? 0,
        formaPagamento: d.formaPagamento ? String(d.formaPagamento).trim() : '0',
        idContaBancaria: d.idContaBancaria ? String(d.idContaBancaria).trim() : undefined,
        descricaoContaBancaria: d.descricaoContaBancaria?.trim() || undefined,
        numeroCheque: numeroCheque || undefined,
        isAtrasada,
        diasAtraso,
        isRolloverNaoUtil,
        rolloverLabel,
        canLiquidate,
        blockedReason,
        despesa: {
          ...d,
          idCondominio: condoId,
          idDespesa: isPositiveNumericId(cleanDesp) ? cleanDesp : d.idDespesa,
          idParcela: isPositiveNumericId(cleanParc) ? cleanParc : d.idParcela,
        },
      });
    }
  };

  const processCondoClient = async (condo: CondominioItem) => {
    const condoId = String(condo.id).trim();
    const condoNome = (condo.nome || `Condomínio #${condoId}`).trim();
    try {
      const rangeResponses = await Promise.all(
        queryRanges.map((rg) =>
          fetchDespesas(accessToken, condoId, {
            comStatus: 'pendentes',
            filtrarpor: 'vencimento',
            dtInicio: rg.dtInicio,
            dtFim: rg.dtFim,
            forceRefresh: true,
          })
        )
      );

      const mergedDespesas: DespesaItem[] = [];
      for (const res of rangeResponses) {
        if (res.error && (!res.despesas || res.despesas.length === 0)) {
          lastError = res.error;
        }
        if (Array.isArray(res.despesas)) {
          mergedDespesas.push(...res.despesas);
        }
      }
      appendParsedDespesasForCondo(condo, mergedDespesas);
    } catch (err: any) {
      lastError = err?.message || 'Erro ao consultar despesas pendentes.';
    } finally {
      processed += 1;
      onProgress?.(processed, sortedCondos.length, condoNome);
    }
  };

  const callDespesasEdgeBatch = async (
    batch: CondominioItem[]
  ): Promise<{ supported: boolean; items?: Array<{ idCondominio: string; condominioNome: string; rawItems: any[]; erro?: string }> }> => {
    const res = await fetch(`${baseUrl}?acao=despesas_lote`, {
      method: 'POST',
      headers: getSuperlogicaHeaders(accessToken),
      body: JSON.stringify({
        acao: 'despesas_lote',
        condominios: batch.map((c) => ({ id: String(c.id).trim(), nome: (c.nome || `Condomínio #${c.id}`).trim() })),
        ranges: apiRanges,
        comStatus: 'pendentes',
        filtrarpor: 'vencimento',
        comParcelas: '1',
      }),
    });

    const txt = await res.text();
    let parsed: any = null;
    try {
      parsed = JSON.parse(txt);
    } catch {
      parsed = null;
    }

    if (
      res.status === 404 ||
      (res.status === 400 && (parsed?.code === 'INVALID_ACTION' || /não permitida/i.test(String(parsed?.error || ''))))
    ) {
      return { supported: false };
    }
    if (!res.ok || !parsed?.success || !Array.isArray(parsed?.items)) {
      return { supported: true };
    }
    return { supported: true, items: parsed.items };
  };

  const ingestEdgeBatchResults = (
    batch: CondominioItem[],
    edgeItems: Array<{ idCondominio: string; condominioNome: string; rawItems: any[]; erro?: string }>
  ) => {
    const condoById = new Map(batch.map((c) => [String(c.id).trim(), c]));
    for (const entry of edgeItems) {
      const condoId = String(entry.idCondominio || '').trim();
      const condo = condoById.get(condoId) || { id: condoId, nome: entry.condominioNome || `Condomínio #${condoId}` };
      if (entry.erro && (!entry.rawItems || entry.rawItems.length === 0)) {
        lastError = entry.erro;
      }
      const rawArr = Array.isArray(entry.rawItems) ? entry.rawItems : [];
      if (rawArr.length > 0) {
        const parsedList: DespesaItem[] = [];
        rawArr.forEach((raw: any, idx: number) => {
          parsedList.push(...parseApiDespesaRaw(raw, condoId, idx));
        });
        const localSeen = new Set<string>();
        const deduped: DespesaItem[] = [];
        for (const item of parsedList) {
          const k = `${String(item.idCondominio || condoId).trim()}::${item.idParcela || item.idDespesa || item.id}`;
          if (!localSeen.has(k)) {
            localSeen.add(k);
            deduped.push(item);
          }
        }
        enrichSiblingParcelas(deduped);
        appendParsedDespesasForCondo(condo, deduped);
      }
      processed += 1;
      onProgress?.(processed, sortedCondos.length, condo.nome || `Condomínio #${condoId}`);
    }
  };

  let remainingCondos = [...sortedCondos];

  // 1. Tenta lote server-side na Edge Function (POST ?acao=despesas_lote) quando há múltiplos condomínios
  if (remainingCondos.length > 1) {
    const EDGE_BATCH_SIZE = 8;
    const firstBatch = remainingCondos.slice(0, EDGE_BATCH_SIZE);
    try {
      const probe = await callDespesasEdgeBatch(firstBatch);
      if (probe.supported && probe.items) {
        ingestEdgeBatchResults(firstBatch, probe.items);
        remainingCondos = remainingCondos.slice(EDGE_BATCH_SIZE);

        const chunks: CondominioItem[][] = [];
        for (let i = 0; i < remainingCondos.length; i += EDGE_BATCH_SIZE) {
          chunks.push(remainingCondos.slice(i, i + EDGE_BATCH_SIZE));
        }

        let chunkCursor = 0;
        const batchWorkers = Math.min(3, chunks.length);
        const batchWorker = async () => {
          while (true) {
            const idx = chunkCursor++;
            if (idx >= chunks.length) break;
            const batch = chunks[idx];
            const res = await callDespesasEdgeBatch(batch);
            if (res.items) {
              ingestEdgeBatchResults(batch, res.items);
            } else {
              for (const c of batch) {
                await processCondoClient(c);
              }
            }
          }
        };
        await Promise.all(Array.from({ length: batchWorkers }, () => batchWorker()));
        remainingCondos = [];
      }
    } catch {
      // Fallback transparente para Worker Pool contínuo no cliente
    }
  }

  // 2. Fallback automático: Worker Pool contínuo (10 workers sem barreira de lotes fixos)
  if (remainingCondos.length > 0) {
    const workerCount = Math.max(1, Math.min(10, remainingCondos.length));
    let cursor = 0;
    const worker = async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= remainingCondos.length) break;
        await processCondoClient(remainingCondos[idx]);
      }
    };
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  }

  // Ordenação estrita: 1º Condomínio (ordem natural), 2º Vencimento (mais antigas primeiro), 3º Fornecedor
  allItems.sort((a, b) => {
    const condoCmp = a.condominioNome.localeCompare(b.condominioNome, 'pt-BR', {
      numeric: true,
      sensitivity: 'base',
    });
    if (condoCmp !== 0) return condoCmp;
    if (a.vencimento !== b.vencimento) return a.vencimento.localeCompare(b.vencimento);
    return a.fornecedor.localeCompare(b.fornecedor, 'pt-BR', { sensitivity: 'base' });
  });

  if (allItems.length === 0 && lastError && sortedCondos.length === 1) {
    return { items: [], error: lastError };
  }

  return { items: allItems };
}


