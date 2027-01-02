import { getEdgeFunctionUrl } from '../supabase';
import { queuedSuperlogicaFetch as fetch } from '../superlogicaQueue';
import { DespesaItem, DespesaParcelaResumo, resolveGrupoSaldo } from '../../types';
import { useDebugStore } from '../debugStore';
import { parseClosingOrApiDateToIso } from '../closingDateGuard';
import {
  cleanParcelaNumericId,
  sortParcelasChronologically,
  validateParcelaIndividualEdit,
  validateParcelaDeletion,
  buildMergeParcelasPreview,
  evaluateInPlaceParcelaAddition,
  computeOpenParcelasRecalculationPlan,
  getParcelaPrincipalSemEncargos,
  roundMoney2,
} from '../parcelasManager';
import { getSuperlogicaHeaders, clearSuperlogicaCache } from './core';
import { resolveCondominioClosingDateIso } from './condominios';
import {
  SubmitDespesaInput,
  submitDespesa,
  fetchDespesaDetalhe,
  mapTipoRecorrenciaToFlRec,
} from './despesas';

// ============================================================================
// GESTÃO ORGÂNICA E SEGURA DE PARCELAS (MODO PARCELA / UNIFICAÇÃO / INCLUSÃO)
// ============================================================================

function formatIsoToSlMMDDYYYY(isoDate?: string): string {
  const iso = parseClosingOrApiDateToIso(isoDate);
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${m}/${d}/${y}`;
}

function parseSuperlogicaMutationResponse(
  resOk: boolean,
  status: number,
  text: string
): { ok: boolean; data: any; error?: string } {
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }

  if (!resOk) {
    const errMsg = Array.isArray(data)
      ? data.find((d: any) => d?.msg || d?.error)?.msg || data.find((d: any) => d?.error)?.error
      : data?.msg || data?.error || data?.description;
    return { ok: false, data, error: errMsg || `Erro HTTP ${status}` };
  }

  if (Array.isArray(data)) {
    const errorItem = data.find(
      (item: any) =>
        item &&
        item.status &&
        (String(item.status).startsWith('4') || String(item.status).startsWith('5'))
    );
    if (errorItem) {
      return {
        ok: false,
        data,
        error: errorItem.msg || errorItem.error || `Superlógica [${errorItem.status}]`,
      };
    }
  } else if (
    data &&
    data.status &&
    (String(data.status).startsWith('4') || String(data.status).startsWith('5'))
  ) {
    return {
      ok: false,
      data,
      error: data.msg || data.error || data.description || `Superlógica [${data.status}]`,
    };
  }

  return { ok: true, data };
}

export interface ParcelaMutationResult {
  success: boolean;
  despesa?: DespesaItem;
  parcelas?: DespesaParcelaResumo[];
  error?: string;
}

/**
 * Edita pontualmente UMA única parcela em aberto (Modo Parcela — ID_PARCELA_PDES na raiz).
 * - Valida ao vivo na API Superlógica que a parcela não foi liquidada e não pertence a mês fechado.
 * - Não altera DT_DESPESA_DES, não envia RETENCOES e não altera complemento/histórico da despesa.
 */
export async function updateParcelaIndividual(
  accessToken: string,
  params: {
    idCondominio: string;
    idDespesa: string;
    idParcela: string;
    vencimento: string; // YYYY-MM-DD
    valor: number;
    formaPagamento?: string;
    idContaBancaria?: string;
    codigoBarras?: string;
    remessaStatusMap?: Map<string, string>;
  }
): Promise<ParcelaMutationResult> {
  const cleanCondoId = String(params.idCondominio || '').trim();
  const cleanDespId = cleanParcelaNumericId(params.idDespesa);
  const cleanParcId = cleanParcelaNumericId(params.idParcela);

  if (!cleanCondoId || !cleanDespId || !cleanParcId) {
    return { success: false, error: 'Identificadores da despesa ou parcela inválidos.' };
  }

  // Leitura viva antes de gravar: evita agir sobre dados obsoletos (ex.: parcela liquidada em outra aba)
  const [closingDateIso, liveDet] = await Promise.all([
    resolveCondominioClosingDateIso(accessToken, cleanCondoId),
    fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId, cleanParcId),
  ]);

  if (liveDet.error || !liveDet.parcelas || liveDet.parcelas.length === 0) {
    return {
      success: false,
      error: liveDet.error || 'Não foi possível validar o estado atual das parcelas na Superlógica.',
    };
  }

  const liveParcela = liveDet.parcelas.find(
    (p) => cleanParcelaNumericId(p.idParcela) === cleanParcId
  );
  if (!liveParcela) {
    return {
      success: false,
      error: `Parcela #${cleanParcId} não localizada na série atual da Superlógica.`,
    };
  }

  const editBlock = validateParcelaIndividualEdit(
    liveParcela,
    { vencimento: params.vencimento, valor: params.valor },
    closingDateIso,
    params.remessaStatusMap
  );
  if (editBlock) {
    return { success: false, error: editBlock };
  }

  const dtVencFormatted = formatIsoToSlMMDDYYYY(params.vencimento);
  const valorRounded = roundMoney2(params.valor);

  const payload: Record<string, any> = {
    acao: 'despesas/index',
    ID_CONDOMINIO_COND: cleanCondoId,
    ID_PARCELA_PDES: cleanParcId,
    DT_VENCIMENTO_PDES: dtVencFormatted,
    VL_VALOR_PDES: valorRounded.toFixed(2),
    ID_FORMA_PAG: String(params.formaPagamento ?? liveParcela.formaPagamento ?? '0'),
    _guardScope: 'parcela',
    _guardDespesaId: cleanDespId,
    _guardOriginalVencimento: parseClosingOrApiDateToIso(liveParcela.vencimento),
  };

  // Preserva eventuais juros e multas por atraso já existentes na parcela em aberto
  if ((liveParcela.valorJuros ?? 0) > 0) {
    payload.VL_JUROS_PDES = roundMoney2(Number(liveParcela.valorJuros)).toFixed(2);
  }
  if ((liveParcela.valorMulta ?? 0) > 0) {
    payload.VL_MULTA_PDES = roundMoney2(Number(liveParcela.valorMulta)).toFixed(2);
  }
  if ((liveParcela.valorDesconto ?? 0) > 0) {
    payload.VL_DESCONTO_PDES = roundMoney2(Number(liveParcela.valorDesconto)).toFixed(2);
  }

  if (params.idContaBancaria && params.idContaBancaria.trim()) {
    payload.ID_CONTABANCO_CB = params.idContaBancaria.trim();
  }
  if (params.codigoBarras !== undefined) {
    payload.ST_CODIGOBARRAS_PDES = params.codigoBarras.trim();
  }

  const baseUrl = getEdgeFunctionUrl();
  clearSuperlogicaCache();

  try {
    const res = await fetch(baseUrl, {
      method: 'PUT',
      headers: getSuperlogicaHeaders(accessToken),
      body: JSON.stringify(payload),
    });
    const text = await res.text();
    useDebugStore.getState().addLog({
      url: baseUrl,
      method: 'PUT',
      requestBody: payload,
      responseStatus: res.status,
      responseBody: text,
    });

    const parsed = parseSuperlogicaMutationResponse(res.ok, res.status, text);
    if (!parsed.ok) {
      return { success: false, error: parsed.error };
    }

    clearSuperlogicaCache();
    const refreshed = await fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId, cleanParcId);
    return {
      success: true,
      despesa: refreshed.despesa,
      parcelas: sortParcelasChronologically(refreshed.parcelas || []),
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Erro de comunicação ao atualizar a parcela.' };
  }
}

/**
 * Exclui pontualmente UMA única parcela em aberto (PUT /despesas/delete enviando estritamente ID_PARCELA_PDES).
 * - Valida ao vivo que existem >= 2 parcelas e que o alvo não está liquidado nem em período fechado.
 * - Quando `recalcularParaValorLiquido` é informado (> 0), primeiro recalcula e grava o saldo nas demais
 *   parcelas em aberto (Update-Before-Delete) para respeitar o valor líquido da nota sem juros/multas de atraso.
 */
export async function deleteParcelaIndividual(
  accessToken: string,
  params: {
    idCondominio: string;
    idDespesa: string;
    idParcela: string;
    remessaStatusMap?: Map<string, string>;
    recalcularParaValorLiquido?: number;
  }
): Promise<ParcelaMutationResult> {
  const cleanCondoId = String(params.idCondominio || '').trim();
  const cleanDespId = cleanParcelaNumericId(params.idDespesa);
  const cleanParcId = cleanParcelaNumericId(params.idParcela);

  if (!cleanCondoId || !cleanDespId || !cleanParcId) {
    return { success: false, error: 'Identificadores inválidos para exclusão da parcela.' };
  }

  const [closingDateIso, liveDet] = await Promise.all([
    resolveCondominioClosingDateIso(accessToken, cleanCondoId),
    fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId, cleanParcId),
  ]);

  if (liveDet.error || !liveDet.parcelas || liveDet.parcelas.length === 0) {
    return {
      success: false,
      error: liveDet.error || 'Não foi possível verificar as parcelas atuais antes da exclusão.',
    };
  }

  const delBlock = validateParcelaDeletion(
    liveDet.parcelas,
    cleanParcId,
    closingDateIso,
    params.remessaStatusMap
  );
  if (delBlock) {
    return { success: false, error: delBlock };
  }

  // Update-Before-Delete: se solicitado recálculo pelo valor líquido da nota, atualiza primeiro as abertas restantes
  if (
    typeof params.recalcularParaValorLiquido === 'number' &&
    Number.isFinite(params.recalcularParaValorLiquido) &&
    params.recalcularParaValorLiquido > 0
  ) {
    const recalcPlan = computeOpenParcelasRecalculationPlan({
      allParcelas: liveDet.parcelas,
      targetNotaLiquida: params.recalcularParaValorLiquido,
      closingDateIso,
      remessaStatusMap: params.remessaStatusMap,
      excludeParcelaId: cleanParcId,
    });
    if (!recalcPlan.valid) {
      return {
        success: false,
        error: recalcPlan.error || 'Não foi possível redistribuir o valor líquido da nota nas parcelas em aberto.',
      };
    }

    for (const adj of recalcPlan.adjustments) {
      if (Math.abs(adj.delta) < 0.01) continue;
      const updRes = await updateParcelaIndividual(accessToken, {
        idCondominio: cleanCondoId,
        idDespesa: cleanDespId,
        idParcela: adj.idParcela,
        vencimento: adj.vencimento,
        valor: adj.newPrincipal,
        formaPagamento: adj.formaPagamento,
        idContaBancaria: adj.idContaBancaria,
        codigoBarras: adj.codigoBarras,
        remessaStatusMap: params.remessaStatusMap,
      });
      if (!updRes.success) {
        return {
          success: false,
          error: `Exclusão cancelada antes de remover a parcela: falha ao recalcular parcela #${adj.idParcela} (${updRes.error || 'erro na API'}).`,
        };
      }
    }
  }

  const targetParcela = liveDet.parcelas.find(
    (p) => cleanParcelaNumericId(p.idParcela) === cleanParcId
  );
  const refDateIso = parseClosingOrApiDateToIso(targetParcela?.dataLiquidacao);

  const payload: Record<string, any> = {
    acao: 'excluir_despesa',
    ID_PARCELA_PDES: cleanParcId,
    _guardScope: 'parcela',
    _guardCondoId: cleanCondoId,
    _guardDespesaId: cleanDespId,
  };
  if (refDateIso) {
    payload._guardRefDate = refDateIso;
  }

  const baseUrl = getEdgeFunctionUrl();
  clearSuperlogicaCache();

  try {
    const res = await fetch(baseUrl, {
      method: 'POST',
      headers: getSuperlogicaHeaders(accessToken),
      body: JSON.stringify(payload),
    });
    const text = await res.text();
    useDebugStore.getState().addLog({
      url: baseUrl,
      method: 'POST',
      requestBody: payload,
      responseStatus: res.status,
      responseBody: text,
    });

    const parsed = parseSuperlogicaMutationResponse(res.ok, res.status, text);
    if (!parsed.ok) {
      return { success: false, error: parsed.error };
    }

    clearSuperlogicaCache();
    const refreshed = await fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId);
    return {
      success: true,
      despesa: refreshed.despesa,
      parcelas: sortParcelasChronologically(refreshed.parcelas || []),
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Erro ao excluir a parcela na Superlógica.' };
  }
}

/**
 * Unifica / antecipa 2 ou mais parcelas em aberto em uma única parcela (ex.: quitação via Pix).
 * Sequência segura Update-Before-Delete:
 *   1. Leitura viva + validação completa de todas as parcelas selecionadas;
 *   2. Atualiza a parcela sobrevivente com valor consolidado, vencimento e forma de pagamento;
 *   3. Confirma via nova consulta à API que o valor/vencimento foram realmente persistidos;
 *   4. Somente após confirmação, exclui as parcelas absorvidas individualmente.
 * NUNCA altera complemento da despesa nem toca em parcelas liquidadas/fechadas.
 */
export async function unificarParcelasEmAberto(
  accessToken: string,
  params: {
    idCondominio: string;
    idDespesa: string;
    selectedParcelaIds: string[];
    vencimento: string; // YYYY-MM-DD
    valorFinal: number;
    formaPagamento: string;
    idContaBancaria?: string;
    codigoBarras?: string;
    remessaStatusMap?: Map<string, string>;
  }
): Promise<
  ParcelaMutationResult & {
    survivingParcelaId?: string;
    deletedParcelaIds?: string[];
  }
> {
  const cleanCondoId = String(params.idCondominio || '').trim();
  const cleanDespId = cleanParcelaNumericId(params.idDespesa);

  if (!cleanCondoId || !cleanDespId) {
    return { success: false, error: 'Identificadores inválidos para unificação.' };
  }

  // Etapa 1: Leitura viva e revalidação estrita
  const [closingDateIso, liveDet] = await Promise.all([
    resolveCondominioClosingDateIso(accessToken, cleanCondoId),
    fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId),
  ]);

  if (liveDet.error || !liveDet.parcelas || liveDet.parcelas.length < 2) {
    return {
      success: false,
      error: liveDet.error || 'A série precisa ter ao menos 2 parcelas para unificação.',
    };
  }

  const plan = buildMergeParcelasPreview(
    liveDet.parcelas,
    params.selectedParcelaIds,
    { vencimento: params.vencimento, valorFinal: params.valorFinal },
    closingDateIso,
    params.remessaStatusMap
  );
  if (!plan.valid || !plan.survivingParcela || plan.absorbedParcelas.length === 0) {
    return { success: false, error: plan.error || 'Plano de unificação inválido.' };
  }

  const survivingId = cleanParcelaNumericId(plan.survivingParcela.idParcela);
  const targetValor = roundMoney2(params.valorFinal);
  const targetVencIso = parseClosingOrApiDateToIso(params.vencimento);

  // Etapa 2: Atualizar a parcela sobrevivente PRIMEIRO (Update-Before-Delete)
  const updateRes = await updateParcelaIndividual(accessToken, {
    idCondominio: cleanCondoId,
    idDespesa: cleanDespId,
    idParcela: survivingId,
    vencimento: targetVencIso,
    valor: targetValor,
    formaPagamento: params.formaPagamento,
    idContaBancaria: params.idContaBancaria,
    codigoBarras: params.codigoBarras,
    remessaStatusMap: params.remessaStatusMap,
  });

  if (!updateRes.success) {
    return {
      success: false,
      error: `Unificação cancelada antes de excluir qualquer parcela: ${updateRes.error || 'falha ao atualizar parcela principal.'}`,
    };
  }

  // Etapa 3: Confirmação pós-gravação na API antes de remover as parcelas absorvidas
  const verifyDet = await fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId, survivingId);
  const verifiedSurviving = (verifyDet.parcelas || []).find(
    (p) => cleanParcelaNumericId(p.idParcela) === survivingId
  );
  const verifiedVal = roundMoney2(
    Number(verifiedSurviving?.valor ?? verifiedSurviving?.valorOriginal ?? 0)
  );
  const verifiedVenc = parseClosingOrApiDateToIso(verifiedSurviving?.vencimento);

  if (
    !verifiedSurviving ||
    Math.abs(verifiedVal - targetValor) > 0.02 ||
    (targetVencIso && verifiedVenc && verifiedVenc !== targetVencIso)
  ) {
    return {
      success: false,
      despesa: verifyDet.despesa,
      parcelas: sortParcelasChronologically(verifyDet.parcelas || []),
      error:
        'A Superlógica não confirmou o novo valor/vencimento na parcela consolidada. Nenhuma parcela foi excluída por segurança.',
    };
  }

  // Etapa 4: Excluir as parcelas absorvidas (somente após confirmação da Etapa 3)
  const deletedIds: string[] = [];
  for (const abs of plan.absorbedParcelas) {
    const absId = cleanParcelaNumericId(abs.idParcela);
    const delRes = await deleteParcelaIndividual(accessToken, {
      idCondominio: cleanCondoId,
      idDespesa: cleanDespId,
      idParcela: absId,
      remessaStatusMap: params.remessaStatusMap,
    });
    if (!delRes.success) {
      const partialDet = await fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId, survivingId);
      return {
        success: false,
        survivingParcelaId: survivingId,
        deletedParcelaIds: deletedIds,
        despesa: partialDet.despesa,
        parcelas: sortParcelasChronologically(partialDet.parcelas || []),
        error: `A parcela consolidada #${survivingId} foi atualizada, mas ocorreu erro ao excluir a parcela #${absId}: ${delRes.error || 'erro desconhecido'}. Recarregamos a lista real para você concluir.`,
      };
    }
    deletedIds.push(absId);
  }

  clearSuperlogicaCache();
  const finalDet = await fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId, survivingId);
  return {
    success: true,
    survivingParcelaId: survivingId,
    deletedParcelaIds: deletedIds,
    despesa: finalDet.despesa,
    parcelas: sortParcelasChronologically(finalDet.parcelas || []),
  };
}

/**
 * Inclui uma nova parcela em aberto na despesa:
 * - Cenário A (série totalmente aberta e sem emissão em mês fechado): adiciona in-place via PUT despesas/index
 *   com DESPESA_PARCELA[] + reconciliação proporcional de APROPRIACAO[] (sem tocar em RETENCOES nem complemento).
 * - Cenário B (série com parcela liquidada/fechada ou emissão em mês fechado): cria lançamento complementar vinculado
 *   em mês aberto via POST /despesas, preservando 100% do histórico fechado/liquidado.
 * - Quando `recalcularParaValorLiquido` é informado (> 0), recalcula automaticamente as demais parcelas em aberto
 *   para manter a soma principal igual ao valor líquido da nota (excluindo multas e juros por atraso).
 */
export async function adicionarParcelaDespesa(
  accessToken: string,
  params: {
    despesa: DespesaItem;
    vencimento: string; // YYYY-MM-DD
    valor: number;
    formaPagamento?: string;
    idContaBancaria?: string;
    codigoBarras?: string;
    recalcularParaValorLiquido?: number;
    remessaStatusMap?: Map<string, string>;
  }
): Promise<
  ParcelaMutationResult & {
    mode?: 'serie' | 'complementar';
    createdIdDespesa?: string;
  }
> {
  const { despesa } = params;
  const cleanCondoId = String(despesa.idCondominio || '').trim();
  const cleanDespId = cleanParcelaNumericId(despesa.idDespesa || despesa.id);

  if (!cleanCondoId || !cleanDespId) {
    return { success: false, error: 'Identificadores inválidos para inclusão de parcela.' };
  }
  if (!Number.isFinite(params.valor) || params.valor <= 0) {
    return { success: false, error: 'Informe um valor válido maior que zero para a nova parcela.' };
  }

  const vencIso = parseClosingOrApiDateToIso(params.vencimento);
  if (!vencIso) {
    return { success: false, error: 'Informe uma data de vencimento válida para a nova parcela.' };
  }

  const [closingDateIso, liveDet] = await Promise.all([
    resolveCondominioClosingDateIso(accessToken, cleanCondoId),
    fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId),
  ]);

  const liveDespesa = liveDet.despesa || despesa;
  const liveParcelas = sortParcelasChronologically(
    liveDet.parcelas && liveDet.parcelas.length > 0
      ? liveDet.parcelas
      : despesa.parcelas || []
  );

  const newValor = roundMoney2(params.valor);
  const newFormaPag = String(params.formaPagamento ?? liveDespesa.formaPagamento ?? '0');

  // Se solicitado recálculo para manter o valor líquido da nota, valida e calcula ajustes das parcelas abertas existentes
  const recalcMap = new Map<string, number>();
  let recalcAdjustments: Array<{
    idParcela: string;
    vencimento: string;
    newPrincipal: number;
    delta: number;
    formaPagamento?: string;
    idContaBancaria?: string;
    codigoBarras?: string;
  }> = [];

  if (
    typeof params.recalcularParaValorLiquido === 'number' &&
    Number.isFinite(params.recalcularParaValorLiquido) &&
    params.recalcularParaValorLiquido > 0
  ) {
    const plan = computeOpenParcelasRecalculationPlan({
      allParcelas: liveParcelas,
      targetNotaLiquida: params.recalcularParaValorLiquido,
      closingDateIso,
      remessaStatusMap: params.remessaStatusMap,
      includeNewParcela: true,
      newParcelaFixedValue: newValor,
    });
    if (!plan.valid) {
      return {
        success: false,
        error: plan.error || 'Não foi possível recalcular as parcelas em aberto mantendo o valor líquido da nota.',
      };
    }
    recalcAdjustments = plan.adjustments;
    for (const adj of plan.adjustments) {
      recalcMap.set(adj.idParcela, adj.newPrincipal);
    }
  }

  // Confere se alguma parcela viva viola bloqueio para inclusão in-place
  const inPlaceEval = evaluateInPlaceParcelaAddition(liveDespesa, liveParcelas, closingDateIso);

  if (inPlaceEval.inPlaceAllowed && liveParcelas.length > 0) {
    // Cenário A: Inclusão nativa in-place no mesmo ID_DESPESA_DES (com valores já recalculados em 1 chamada atômica)
    const allParcelasDraft: Array<{
      idParcela?: string;
      vencimentoIso: string;
      valor: number;
      formaPagamento: string;
      idContaBancaria?: string;
      codigoBarras?: string;
    }> = [
      ...liveParcelas.map((p) => {
        const cleanId = cleanParcelaNumericId(p.idParcela) || undefined;
        const recalculatedVal = cleanId && recalcMap.has(cleanId)
          ? recalcMap.get(cleanId)!
          : getParcelaPrincipalSemEncargos(p);
        return {
          idParcela: cleanId,
          vencimentoIso: parseClosingOrApiDateToIso(p.vencimento) || vencIso,
          valor: roundMoney2(Math.max(0.01, recalculatedVal)),
          formaPagamento: String(p.formaPagamento ?? liveDespesa.formaPagamento ?? '0'),
          idContaBancaria: p.idContaBancaria || liveDespesa.idContaBancaria,
          codigoBarras: p.codigoBarras,
        };
      }),
      {
        vencimentoIso: vencIso,
        valor: newValor,
        formaPagamento: newFormaPag,
        idContaBancaria: params.idContaBancaria || liveDespesa.idContaBancaria,
        codigoBarras: params.codigoBarras?.trim() || undefined,
      },
    ].sort((a, b) => a.vencimentoIso.localeCompare(b.vencimentoIso));

    const totalSum = roundMoney2(
      allParcelasDraft.reduce((acc, item) => acc + item.valor, 0)
    );

    const despesaParcelaPayload = allParcelasDraft.map((item) => {
      const obj: Record<string, string> = {
        DT_VENCIMENTO_PDES: formatIsoToSlMMDDYYYY(item.vencimentoIso),
        VL_VALOR_PDES: item.valor.toFixed(2),
        ID_FORMA_PAG: item.formaPagamento,
      };
      if (item.idParcela) obj.ID_PARCELA_PDES = item.idParcela;
      if (item.idContaBancaria) obj.ID_CONTABANCO_CB = String(item.idContaBancaria);
      if (item.codigoBarras) obj.ST_CODIGOBARRAS_PDES = item.codigoBarras;
      return obj;
    });

    // Reconcilia APROPRIACAO[] com soma idêntica ao total da série, preservando complementos existentes intactos
    const existingNormalApro = (liveDespesa.apropriacoes || []).filter(
      (a) => !a.especial && a.contaContabil
    );
    let syncApro: Record<string, string>[] = [];
    if (existingNormalApro.length > 0) {
      const rawSum = existingNormalApro.reduce(
        (acc, a) => acc + Math.max(0, Number(a.valor || 0)),
        0
      );
      let running = 0;
      syncApro = existingNormalApro.map((ap, idx) => {
        const val =
          idx === existingNormalApro.length - 1
            ? roundMoney2(Math.max(0, totalSum - running))
            : rawSum > 0
              ? roundMoney2((Math.max(0, Number(ap.valor || 0)) / rawSum) * totalSum)
              : roundMoney2(totalSum / existingNormalApro.length);
        running = roundMoney2(running + val);
        const gs = resolveGrupoSaldo(
          ap.idGrupoSaldo || ap.grupoSaldo || liveDespesa.idGrupoSaldo || liveDespesa.grupoSaldo
        );
        const row: Record<string, string> = {
          ST_CONTA_CONT: ap.contaContabil,
          ST_DESCRICAO_CONT: `${ap.contaContabil} ${ap.descricaoConta || ''}`.trim(),
          ST_COMPLEMENTO_APRO: ap.complemento ?? liveDespesa.complemento ?? '',
          VL_VALOR_PDES: val.toFixed(2),
          ID_GRUPOSALDO_GS: gs.id,
          ST_NOMEGRUPOSALDO_GS: gs.nome,
        };
        if (ap.id) row.ID_APROPRIACAO_APRO = String(ap.id);
        return row;
      });
    } else {
      const gs = resolveGrupoSaldo(liveDespesa.idGrupoSaldo || liveDespesa.grupoSaldo);
      syncApro = [
        {
          ST_CONTA_CONT: liveDespesa.contaContabil,
          ST_DESCRICAO_CONT: `${liveDespesa.contaContabil} ${liveDespesa.descricaoConta || ''}`.trim(),
          ST_COMPLEMENTO_APRO: liveDespesa.complemento ?? '',
          VL_VALOR_PDES: totalSum.toFixed(2),
          ID_GRUPOSALDO_GS: gs.id,
          ST_NOMEGRUPOSALDO_GS: gs.nome,
        },
      ];
    }

    const flRecStr = mapTipoRecorrenciaToFlRec(liveDespesa.recorrente, liveDespesa.flRecorrente, true);
    const dtDespIso =
      parseClosingOrApiDateToIso(liveDespesa.dataDespesa) ||
      parseClosingOrApiDateToIso(liveDespesa.vencimento) ||
      vencIso;

    const putPayload: Record<string, any> = {
      acao: 'despesas/index',
      ID_CONDOMINIO_COND: cleanCondoId,
      ID_DESPESA_DES: cleanDespId,
      ID_PLANOCONTA_PLC: liveDespesa.contaContabil,
      ST_NOME_CON: liveDespesa.fornecedor,
      DT_DESPESA_DES: formatIsoToSlMMDDYYYY(dtDespIso),
      ID_FORMA_PAG: String(liveDespesa.formaPagamento ?? '0'),
      FL_RECORRENTE_DES: flRecStr,
      FL_RECORRENTEMANUAL_DES: '1',
      DESPESA_PARCELA: despesaParcelaPayload,
      APROPRIACAO: syncApro,
    };
    if (liveDespesa.idContato) putPayload.ID_CONTATO_CON = String(liveDespesa.idContato);
    if (liveDespesa.nomeRecebedor) putPayload.ST_NOMERECEBEDOR_FAV = liveDespesa.nomeRecebedor;
    if (liveDespesa.tipoDocumento) putPayload.ID_TIPO_DOC = String(liveDespesa.tipoDocumento);
    if (liveDespesa.numeroDocumento) putPayload.ST_DOCUMENTO_DES = liveDespesa.numeroDocumento;
    if (liveDespesa.serieNota) putPayload.ST_SERIENOTA_DES = liveDespesa.serieNota;
    if (liveDespesa.idContaBancaria) putPayload.ID_CONTABANCO_CB = String(liveDespesa.idContaBancaria);

    const baseUrl = getEdgeFunctionUrl();
    clearSuperlogicaCache();

    try {
      const res = await fetch(baseUrl, {
        method: 'PUT',
        headers: getSuperlogicaHeaders(accessToken),
        body: JSON.stringify(putPayload),
      });
      const text = await res.text();
      useDebugStore.getState().addLog({
        url: baseUrl,
        method: 'PUT',
        requestBody: putPayload,
        responseStatus: res.status,
        responseBody: text,
      });

      const parsed = parseSuperlogicaMutationResponse(res.ok, res.status, text);
      if (parsed.ok) {
        clearSuperlogicaCache();
        const verify = await fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId);
        const verifiedParcelas = sortParcelasChronologically(verify.parcelas || []);
        if (verifiedParcelas.length > liveParcelas.length) {
          return {
            success: true,
            mode: 'serie',
            despesa: verify.despesa,
            parcelas: verifiedParcelas,
          };
        }
      }
    } catch {
      // fallback seguro abaixo apenas se a inclusão in-place falhar
    }
  }

  // Cenário B: Antes de criar o lançamento complementar, atualiza as parcelas abertas existentes se houve recálculo
  for (const adj of recalcAdjustments) {
    if (Math.abs(adj.delta) < 0.01) continue;
    const updRes = await updateParcelaIndividual(accessToken, {
      idCondominio: cleanCondoId,
      idDespesa: cleanDespId,
      idParcela: adj.idParcela,
      vencimento: adj.vencimento,
      valor: adj.newPrincipal,
      formaPagamento: adj.formaPagamento,
      idContaBancaria: adj.idContaBancaria,
      codigoBarras: adj.codigoBarras,
      remessaStatusMap: params.remessaStatusMap,
    });
    if (!updRes.success) {
      return {
        success: false,
        error: `Inclusão cancelada: falha ao recalcular parcela aberta #${adj.idParcela} (${updRes.error || 'erro na API'}).`,
      };
    }
  }

  const gs = resolveGrupoSaldo(liveDespesa.idGrupoSaldo || liveDespesa.grupoSaldo);
  const flRecStr = mapTipoRecorrenciaToFlRec(liveDespesa.recorrente, liveDespesa.flRecorrente, true);
  const compPayload: SubmitDespesaInput = {
    ID_CONDOMINIO_COND: cleanCondoId,
    ID_PLANODECONTAS_PLC: liveDespesa.contaContabil,
    ST_CONTA_CONT: liveDespesa.contaContabil,
    ST_DESCRICAO_CONT: liveDespesa.descricaoConta || liveDespesa.contaContabil,
    ST_NOME_CON: liveDespesa.fornecedor,
    ST_NOMERECEBEDOR_FAV: liveDespesa.nomeRecebedor || liveDespesa.fornecedor,
    ID_CONTATO_CON: liveDespesa.idContato || undefined,
    ST_DESCRICAO_DES: liveDespesa.complemento ?? '',
    DT_DESPESA_DES: vencIso,
    DT_VENCIMENTO_DES: vencIso,
    VL_VALOR_DES: newValor.toFixed(2),
    ID_FORMA_PAG: newFormaPag,
    ID_TIPO_DOC: liveDespesa.tipoDocumento || '1',
    ST_DOCUMENTO_DES: liveDespesa.numeroDocumento || '',
    ST_SERIENOTA_DES: liveDespesa.serieNota || undefined,
    ID_CONTABANCO_CB: params.idContaBancaria || liveDespesa.idContaBancaria || undefined,
    ST_CODIGOBARRAS_PDES: params.codigoBarras?.trim() || undefined,
    ID_GRUPOSALDO_GS: gs.id,
    ST_NOMEGRUPOSALDO_GS: gs.nome,
    FL_RECORRENTE_DES: flRecStr,
    FL_RECORRENTEMANUAL_DES: '1',
  };

  const createRes = await submitDespesa(accessToken, compPayload);
  if (!createRes.success) {
    return {
      success: false,
      error: createRes.error || 'Erro ao incluir parcela complementar na Superlógica.',
    };
  }

  const createdId = cleanParcelaNumericId(
    createRes.data?.data?.id_despesa_des ||
      createRes.data?.id_despesa_des ||
      (Array.isArray(createRes.data) ? createRes.data[0]?.data?.id_despesa_des : '')
  );

  clearSuperlogicaCache();
  const refreshed = await fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId);
  return {
    success: true,
    mode: 'complementar',
    createdIdDespesa: createdId || undefined,
    despesa: refreshed.despesa,
    parcelas: sortParcelasChronologically(refreshed.parcelas || []),
  };
}

/**
 * Edita uma parcela em aberto e, opcionalmente, recalcula automaticamente as demais parcelas em aberto
 * para que a soma principal respeite o Valor Líquido da Nota (excluindo juros e multas por atraso).
 */
export async function editarParcelaComRecalculo(
  accessToken: string,
  params: {
    idCondominio: string;
    idDespesa: string;
    idParcela: string;
    vencimento: string;
    valor: number;
    formaPagamento?: string;
    idContaBancaria?: string;
    codigoBarras?: string;
    remessaStatusMap?: Map<string, string>;
    recalcularParaValorLiquido?: number;
  }
): Promise<ParcelaMutationResult> {
  const cleanCondoId = String(params.idCondominio || '').trim();
  const cleanDespId = cleanParcelaNumericId(params.idDespesa);
  const cleanParcId = cleanParcelaNumericId(params.idParcela);

  const shouldRecalc =
    typeof params.recalcularParaValorLiquido === 'number' &&
    Number.isFinite(params.recalcularParaValorLiquido) &&
    params.recalcularParaValorLiquido > 0;

  let siblingAdjustments: Array<{
    idParcela: string;
    vencimento: string;
    newPrincipal: number;
    delta: number;
    formaPagamento?: string;
    idContaBancaria?: string;
    codigoBarras?: string;
  }> = [];

  if (shouldRecalc) {
    const [closingDateIso, liveDet] = await Promise.all([
      resolveCondominioClosingDateIso(accessToken, cleanCondoId),
      fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId, cleanParcId),
    ]);
    if (liveDet.parcelas && liveDet.parcelas.length > 0) {
      const plan = computeOpenParcelasRecalculationPlan({
        allParcelas: liveDet.parcelas,
        targetNotaLiquida: params.recalcularParaValorLiquido!,
        closingDateIso,
        remessaStatusMap: params.remessaStatusMap,
        fixedOpenOverrides: { [cleanParcId]: roundMoney2(params.valor) },
      });
      if (!plan.valid) {
        return {
          success: false,
          error: plan.error || 'O novo valor não permite manter o valor líquido da nota nas demais parcelas em aberto.',
        };
      }
      siblingAdjustments = plan.adjustments.filter((a) => Math.abs(a.delta) >= 0.01);
    }
  }

  const primaryRes = await updateParcelaIndividual(accessToken, {
    idCondominio: cleanCondoId,
    idDespesa: cleanDespId,
    idParcela: cleanParcId,
    vencimento: params.vencimento,
    valor: params.valor,
    formaPagamento: params.formaPagamento,
    idContaBancaria: params.idContaBancaria,
    codigoBarras: params.codigoBarras,
    remessaStatusMap: params.remessaStatusMap,
  });
  if (!primaryRes.success) {
    return primaryRes;
  }

  for (const adj of siblingAdjustments) {
    const sibRes = await updateParcelaIndividual(accessToken, {
      idCondominio: cleanCondoId,
      idDespesa: cleanDespId,
      idParcela: adj.idParcela,
      vencimento: adj.vencimento,
      valor: adj.newPrincipal,
      formaPagamento: adj.formaPagamento,
      idContaBancaria: adj.idContaBancaria,
      codigoBarras: adj.codigoBarras,
      remessaStatusMap: params.remessaStatusMap,
    });
    if (!sibRes.success) {
      const partialDet = await fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId, cleanParcId);
      return {
        success: false,
        despesa: partialDet.despesa,
        parcelas: sortParcelasChronologically(partialDet.parcelas || []),
        error: `A parcela #${cleanParcId} foi atualizada, mas ocorreu erro ao recalcular a parcela #${adj.idParcela}: ${sibRes.error || 'erro na API'}.`,
      };
    }
  }

  clearSuperlogicaCache();
  const finalDet = await fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId, cleanParcId);
  return {
    success: true,
    despesa: finalDet.despesa,
    parcelas: sortParcelasChronologically(finalDet.parcelas || []),
  };
}

/**
 * Recalcula todas as parcelas em aberto de forma equilibrada para que a soma principal da série
 * (excluindo multas e juros por atraso) respeite exatamente o Valor Líquido da Nota.
 */
export async function recalcularParcelasEmAberto(
  accessToken: string,
  params: {
    idCondominio: string;
    idDespesa: string;
    targetNotaLiquida: number;
    remessaStatusMap?: Map<string, string>;
  }
): Promise<ParcelaMutationResult & { updatedCount?: number }> {
  const cleanCondoId = String(params.idCondominio || '').trim();
  const cleanDespId = cleanParcelaNumericId(params.idDespesa);

  if (!cleanCondoId || !cleanDespId) {
    return { success: false, error: 'Identificadores inválidos para recálculo.' };
  }

  const [closingDateIso, liveDet] = await Promise.all([
    resolveCondominioClosingDateIso(accessToken, cleanCondoId),
    fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId),
  ]);

  if (liveDet.error || !liveDet.parcelas || liveDet.parcelas.length === 0) {
    return {
      success: false,
      error: liveDet.error || 'Não foi possível carregar as parcelas atuais para recálculo.',
    };
  }

  const plan = computeOpenParcelasRecalculationPlan({
    allParcelas: liveDet.parcelas,
    targetNotaLiquida: params.targetNotaLiquida,
    closingDateIso,
    remessaStatusMap: params.remessaStatusMap,
  });

  if (!plan.valid) {
    return {
      success: false,
      error: plan.error || 'Não foi possível recalcular as parcelas em aberto.',
    };
  }

  const toUpdate = plan.adjustments.filter((a) => Math.abs(a.delta) >= 0.01);
  if (toUpdate.length === 0) {
    return {
      success: true,
      updatedCount: 0,
      despesa: liveDet.despesa,
      parcelas: sortParcelasChronologically(liveDet.parcelas),
    };
  }

  let updatedCount = 0;
  for (const adj of toUpdate) {
    const res = await updateParcelaIndividual(accessToken, {
      idCondominio: cleanCondoId,
      idDespesa: cleanDespId,
      idParcela: adj.idParcela,
      vencimento: adj.vencimento,
      valor: adj.newPrincipal,
      formaPagamento: adj.formaPagamento,
      idContaBancaria: adj.idContaBancaria,
      codigoBarras: adj.codigoBarras,
      remessaStatusMap: params.remessaStatusMap,
    });
    if (!res.success) {
      const partialDet = await fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId);
      return {
        success: false,
        updatedCount,
        despesa: partialDet.despesa,
        parcelas: sortParcelasChronologically(partialDet.parcelas || []),
        error: `Erro ao recalcular a parcela #${adj.idParcela}: ${res.error || 'falha na API'}.`,
      };
    }
    updatedCount += 1;
  }

  clearSuperlogicaCache();
  const finalDet = await fetchDespesaDetalhe(accessToken, cleanCondoId, cleanDespId);
  return {
    success: true,
    updatedCount,
    despesa: finalDet.despesa,
    parcelas: sortParcelasChronologically(finalDet.parcelas || []),
  };
}






