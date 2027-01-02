import { getEdgeFunctionUrl, DEFAULT_SUPABASE_ANON_KEY } from "../supabase";
import { queuedSuperlogicaFetch as fetch } from "../superlogicaQueue";
import {
  DespesaItem,
  DespesaApropriacaoItem,
  TipoRecorrencia,
  resolveTipoDocumentoId,
  resolveGrupoSaldo,
} from "../../types";
import { useDebugStore } from "../debugStore";
import {
  getCondominioClosingDateIso,
  checkDateAgainstClosingPeriod,
  getDespesaClosedPeriodBlockReason,
} from "../closingDateGuard";
import {
  getSuperlogicaHeaders,
  clearSuperlogicaCache,
} from "./core";
import { resolveCondominioClosingDateIso } from "./condominios";
import {
  isTempLocalFavorecidoId,
  extractSuperlogicaStatusError,
  resolveOrCreateFavorecidoId,
} from "./favorecidos";
import {
  isValidAnalyticalAccountCode,
  pickValidAnalyticalAccountCode,
  formatDataSuperlogica,
  normalizeSuperlogicaDateToIso,
  parseSafeNumber,
  roundMoney,
  cleanStr,
  unidadeConsumoToFlag,
  mapTipoRecorrenciaToFlRec,
  parseSuperlogicaWriteError,
  isPositiveNumericId,
  suppliersMatchStrictly,
} from "./despesasHelpers";
import {
  fetchDespesaDetalhe,
  fetchRetencoesVinculadas,
} from "./despesasReads";

export function resolveDominantGrupoSaldo(
  apropriacoes?: Array<{
    idGrupoSaldo?: string;
    grupoSaldo?: string;
    ID_GRUPOSALDO_GS?: string;
    ST_NOMEGRUPOSALDO_GS?: string;
    valor?: number | string;
    VL_VALOR_PDES?: number | string;
    especial?: boolean;
  }>,
  fallbackIdOrNome?: string | number | null
) {
  const valid = (apropriacoes || []).filter((ap) => !ap.especial);
  if (valid.length === 0) {
    return resolveGrupoSaldo(fallbackIdOrNome);
  }
  const totalsById = new Map<string, number>();
  for (const ap of valid) {
    const gs = resolveGrupoSaldo(
      ap.idGrupoSaldo || ap.grupoSaldo || ap.ID_GRUPOSALDO_GS || ap.ST_NOMEGRUPOSALDO_GS || fallbackIdOrNome
    );
    const rawVal = ap.valor ?? ap.VL_VALOR_PDES ?? 0;
    let val = 0;
    if (typeof rawVal === 'number') {
      val = isNaN(rawVal) ? 0 : rawVal;
    } else {
      const s = String(rawVal).trim();
      val = parseFloat(s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s) || 0;
    }
    totalsById.set(gs.id, (totalsById.get(gs.id) || 0) + (val > 0 ? val : 1));
  }
  let bestId = resolveGrupoSaldo(fallbackIdOrNome).id;
  let bestTotal = -1;
  for (const [id, total] of totalsById.entries()) {
    if (total > bestTotal || (total === bestTotal && id !== '1' && bestId === '1')) {
      bestTotal = total;
      bestId = id;
    }
  }
  return resolveGrupoSaldo(bestId);
}

function extractDespesaGrupoSaldoId(desp?: DespesaItem | null): string {
  if (!desp) return '1';
  const normalApro = (desp.apropriacoes || []).find(
    (a) => !a.especial && (a.idGrupoSaldo || a.grupoSaldo)
  );
  const rawAproFirst = Array.isArray(desp.raw?.apropriacao)
    ? desp.raw.apropriacao[0]
    : Array.isArray(desp.raw?.APROPRIACAO)
      ? desp.raw.APROPRIACAO[0]
      : desp.raw?.apropriacao || desp.raw?.APROPRIACAO;
  const rawVal =
    normalApro?.idGrupoSaldo ||
    normalApro?.grupoSaldo ||
    desp.idGrupoSaldo ||
    desp.grupoSaldo ||
    rawAproFirst?.id_gruposaldo_gs ||
    rawAproFirst?.ID_GRUPOSALDO_GS ||
    rawAproFirst?.st_nomegruposaldo_gs ||
    rawAproFirst?.ST_NOMEGRUPOSALDO_GS ||
    desp.raw?.id_gruposaldo_gs ||
    desp.raw?.ID_GRUPOSALDO_GS ||
    desp.raw?.st_nomegruposaldo_gs ||
    desp.raw?.ST_NOMEGRUPOSALDO_GS;
  return resolveGrupoSaldo(rawVal).id;
}

function collectDespesaApropriacaoIds(desp: DespesaItem): string[] {
  const ids: string[] = [];
  const add = (val: unknown) => {
    const clean = String(val ?? '').replace(/^[pd]_/, '').split('_')[0].trim();
    if (isPositiveNumericId(clean) && !ids.includes(clean)) {
      ids.push(clean);
    }
  };

  for (const ap of desp.apropriacoes || []) {
    if (!ap.especial && ap.id) {
      add(ap.id);
    }
  }

  const rawAproSource = desp.raw?.apropriacao ?? desp.raw?.APROPRIACAO;
  const rawAproList: any[] = Array.isArray(rawAproSource)
    ? rawAproSource
    : rawAproSource && typeof rawAproSource === 'object'
      ? Object.values(rawAproSource)
      : [];
  for (const ap of rawAproList) {
    if (!ap || typeof ap !== 'object') continue;
    const isEspecial = String(ap.fl_especial_apro ?? ap.FL_ESPECIAL_APRO ?? '0').trim() === '1';
    if (!isEspecial) {
      add(ap.id_apropriacao_apro ?? ap.ID_APROPRIACAO_APRO);
    }
  }

  return ids;
}

/**
 * Altera o Grupo de Saldo (Origem do Recurso) de uma despesa ou retenção via endpoint
 * oficial da tela "Movimentações de grupos de saldo":
 * POST /v2/condor/grupodesaldo/alterargrupodesaldolancamento
 *
 * Protocolo seguro:
 * - Usa exclusivamente IDs reais pertencentes à despesa alvo (nunca chuta IDs aleatórios):
 *   1) ID_APROPRIACAO_APRO extraído do detalhe real da própria despesa;
 *   2) ID_CONTABANCO_MOV / ID_LANCAMENTO presente no raw da própria despesa (quando houver).
 * - Confirma pós-escrita via fetchDespesaDetalhe se o grupo de saldo realmente mudou na Superlógica.
 */
async function applyGrupoSaldoViaLancamentoEndpoint(
  accessToken: string,
  params: {
    idCondominio: string;
    despesa: DespesaItem;
    targetGrupoSaldo: ReturnType<typeof resolveGrupoSaldo>;
  }
): Promise<{ applied: boolean; needsEdgeUpdate?: boolean; error?: string }> {
  const cleanCondo = String(params.idCondominio || params.despesa.idCondominio || '').trim();
  const cleanDespId = String(params.despesa.idDespesa || params.despesa.raw?.id_despesa_des || params.despesa.id || '')
    .replace(/^[pd]_/, '')
    .split('_')[0]
    .trim();
  const cleanParcId = String(params.despesa.idParcela || params.despesa.raw?.id_parcela_pdes || '')
    .replace(/^[pd]_/, '')
    .split('_')[0]
    .trim();

  if (!isPositiveNumericId(cleanCondo) || !isPositiveNumericId(cleanDespId)) {
    return { applied: false, error: 'Condomínio ou ID da despesa inválido.' };
  }

  // Garante detalhe atualizado para termos id_apropriacao_apro e dados reais
  let detailedDesp = params.despesa;
  if (collectDespesaApropriacaoIds(detailedDesp).length === 0) {
    try {
      const detRes = await fetchDespesaDetalhe(
        accessToken,
        cleanCondo,
        cleanDespId,
        isPositiveNumericId(cleanParcId) ? cleanParcId : undefined
      );
      if (detRes.despesa) {
        detailedDesp = { ...detailedDesp, ...detRes.despesa };
      }
    } catch {
      // prossegue com os dados disponíveis
    }
  }

  if (extractDespesaGrupoSaldoId(detailedDesp) === params.targetGrupoSaldo.id) {
    return { applied: true };
  }

  const aproIds = collectDespesaApropriacaoIds(detailedDesp);

  // Monta grupos ordenados de IDs estritamente pertencentes a esta despesa
  const candidateGroups: string[][] = [];
  if (aproIds.length > 0) {
    candidateGroups.push(aproIds);
  }
  const rawMovId = String(
    detailedDesp.raw?.id_contabanco_mov ??
      detailedDesp.raw?.ID_CONTABANCO_MOV ??
      detailedDesp.raw?.id_lancamento ??
      detailedDesp.raw?.ID_LANCAMENTO ??
      ''
  ).trim();
  if (isPositiveNumericId(rawMovId) && !aproIds.includes(rawMovId)) {
    candidateGroups.push([rawMovId]);
  }

  if (candidateGroups.length === 0) {
    return {
      applied: false,
      error: 'Não foi encontrado o ID de apropriação/lançamento desta despesa na Superlógica.',
    };
  }

  const baseUrl = getEdgeFunctionUrl();
  let lastError: string | undefined;

  for (const idBatch of candidateGroups) {
    let batchAllOk = true;
    for (const idLancamento of idBatch) {
      const reqBody = {
        acao: 'grupodesaldo/alterargrupodesaldolancamento',
        ID_CONDOMINIO_COND: cleanCondo,
        ID_LANCAMENTO: idLancamento,
        TIPO: 'DESPESA',
        ID_GRUPOSALDO_GS: params.targetGrupoSaldo.id,
        ST_NOMEGRUPOSALDODE_GS: params.targetGrupoSaldo.nome,
        salvar: 'Salvar',
      };
      try {
        const res = await fetch(baseUrl, {
          method: 'POST',
          headers: getSuperlogicaHeaders(accessToken),
          body: JSON.stringify(reqBody),
        });
        const text = await res.text();
        useDebugStore.getState().addLog({
          url: baseUrl,
          method: 'POST',
          requestBody: reqBody,
          responseStatus: res.status,
          responseBody: text,
        });

        let data: any = {};
        try {
          data = text ? JSON.parse(text) : {};
        } catch {
          data = { raw: text };
        }

        if (res.status === 400 && data?.code === 'INVALID_ACTION') {
          return {
            applied: false,
            needsEdgeUpdate: true,
            error:
              'Atualize a Edge Function superlogica-proxy no Supabase com o novo docs/Edge-Functions.txt para habilitar a alteração de grupo de saldo.',
          };
        }

        const innerErr = Array.isArray(data?.data)
          ? data.data.find(
              (d: any) =>
                d &&
                d.status &&
                (String(d.status).startsWith('4') || String(d.status).startsWith('5'))
            )
          : null;
        const apiErr =
          parseSuperlogicaWriteError(res.status, data) ||
          (innerErr ? innerErr.msg || innerErr.error || `Superlógica [${innerErr.status}]` : null);

        if (apiErr) {
          lastError = apiErr;
          batchAllOk = false;
          break;
        }
      } catch (err: any) {
        lastError = err?.message || 'Falha de rede ao alterar grupo de saldo.';
        batchAllOk = false;
        break;
      }
    }

    if (!batchAllOk) continue;

    // Confirma via GET real se a Superlógica realmente alterou o grupo de saldo desta despesa
    clearSuperlogicaCache();
    try {
      const afterRes = await fetchDespesaDetalhe(
        accessToken,
        cleanCondo,
        cleanDespId,
        isPositiveNumericId(cleanParcId) ? cleanParcId : undefined
      );
      if (afterRes.despesa && extractDespesaGrupoSaldoId(afterRes.despesa) === params.targetGrupoSaldo.id) {
        return { applied: true };
      }
      lastError =
        lastError ||
        `A Superlógica processou o envio, mas manteve o grupo de saldo anterior na despesa #${cleanDespId}.`;
    } catch {
      // se não conseguiu reconsultar, tenta próximo candidato ou reporta erro
      lastError = lastError || 'Não foi possível confirmar a alteração do grupo de saldo na Superlógica.';
    }
  }

  return {
    applied: false,
    error:
      lastError ||
      'A Superlógica não aplicou a alteração do grupo de saldo para este lançamento.',
  };
}

/**
 * Altera o Grupo de Saldo (Origem do Recurso) de uma despesa em aberto (normal ou retenção vinculada).
 * - Para retenções vinculadas (`idOrigemRetencao`), prioriza o endpoint dedicado
 *   `POST grupodesaldo/alterargrupodesaldolancamento` (mesmo usado em Movimentações de grupos de saldo).
 * - Para despesas normais, atualiza via `updateDespesa` (sincronizando retenções vinculadas)
 *   e usa `grupodesaldo/alterargrupodesaldolancamento` como garantia adicional caso necessário.
 */
export async function updateDespesaGrupoSaldo(
  accessToken: string,
  despesa: DespesaItem,
  targetGrupoSaldo: ReturnType<typeof resolveGrupoSaldo>
): Promise<{ success: boolean; updatedItem: DespesaItem; error?: string }> {
  const cleanCondo = String(despesa.idCondominio || '').trim();
  const updatedApropriacoes =
    despesa.apropriacoes && despesa.apropriacoes.length > 0
      ? despesa.apropriacoes.map((ap) =>
          ap.especial
            ? ap
            : {
                ...ap,
                idGrupoSaldo: targetGrupoSaldo.id,
                grupoSaldo: targetGrupoSaldo.nome,
              }
        )
      : despesa.apropriacoes;

  const updatedItem: DespesaItem = {
    ...despesa,
    idCondominio: cleanCondo,
    idGrupoSaldo: targetGrupoSaldo.id,
    grupoSaldo: targetGrupoSaldo.nome,
    apropriacoes: updatedApropriacoes,
    retencoes: undefined,
  };

  // Retenção vinculada: tenta primeiro o endpoint oficial de Movimentação de Grupos de Saldo
  if (despesa.idOrigemRetencao) {
    const directRes = await applyGrupoSaldoViaLancamentoEndpoint(accessToken, {
      idCondominio: cleanCondo,
      despesa,
      targetGrupoSaldo,
    });
    if (directRes.applied) {
      return { success: true, updatedItem };
    }

    // Fallback via updateDespesa com confirmação real pós-escrita
    const fallbackRes = await updateDespesa(accessToken, updatedItem, {
      syncRecorrencia: false,
      skipLinkedRetencoesGrupoSync: true,
    });
    if (fallbackRes.success) {
      const cleanDespId = String(despesa.idDespesa || despesa.id || '')
        .replace(/^[pd]_/, '')
        .split('_')[0]
        .trim();
      const afterDet = await fetchDespesaDetalhe(accessToken, cleanCondo, cleanDespId, despesa.idParcela);
      if (afterDet.despesa && extractDespesaGrupoSaldoId(afterDet.despesa) === targetGrupoSaldo.id) {
        return { success: true, updatedItem };
      }
    }

    return {
      success: false,
      updatedItem,
      error:
        directRes.error ||
        fallbackRes.error ||
        'A Superlógica não aplicou a alteração de origem neste imposto retido.',
    };
  }

  // Despesa normal em aberto: atualiza via updateDespesa (que também sincroniza retenções vinculadas)
  const res = await updateDespesa(accessToken, updatedItem, {
    syncRecorrencia: false,
    syncLinkedRetencoesGrupo: true,
  });

  if (res.success) {
    const cleanDespId = String(despesa.idDespesa || despesa.id || '')
      .replace(/^[pd]_/, '')
      .split('_')[0]
      .trim();
    try {
      const afterDet = await fetchDespesaDetalhe(accessToken, cleanCondo, cleanDespId, despesa.idParcela);
      if (!afterDet.despesa || extractDespesaGrupoSaldoId(afterDet.despesa) === targetGrupoSaldo.id) {
        return { success: true, updatedItem };
      }
      // Se updateDespesa retornou 200 mas manteve o grupo anterior, tenta endpoint dedicado
      const directRes = await applyGrupoSaldoViaLancamentoEndpoint(accessToken, {
        idCondominio: cleanCondo,
        despesa: afterDet.despesa,
        targetGrupoSaldo,
      });
      if (directRes.applied) {
        return { success: true, updatedItem };
      }
      return {
        success: false,
        updatedItem,
        error: directRes.error || 'A Superlógica manteve o grupo de saldo anterior.',
      };
    } catch {
      return { success: true, updatedItem };
    }
  }

  // Se updateDespesa falhou, tenta endpoint dedicado grupodesaldo/alterargrupodesaldolancamento
  const directFallback = await applyGrupoSaldoViaLancamentoEndpoint(accessToken, {
    idCondominio: cleanCondo,
    despesa,
    targetGrupoSaldo,
  });
  if (directFallback.applied) {
    return { success: true, updatedItem };
  }

  return {
    success: false,
    updatedItem,
    error: res.error || directFallback.error || 'Não foi possível alterar a origem do recurso na Superlógica.',
  };
}

/**
 * Sincroniza o Grupo de Saldo (Ordinário / Extraordinário / Fundo de Reserva) de todas as
 * despesas filhas de retenção vinculadas a uma despesa principal (não liquidadas).
 */
export async function syncLinkedRetencoesGrupoSaldo(
  accessToken: string,
  params: {
    idCondominio: string;
    idDespesaOrigem: string;
    targetGrupoSaldo: ReturnType<typeof resolveGrupoSaldo>;
    dataEmissaoIso?: string;
    dataVencimentoIso?: string;
    extraDatesIso?: string[];
    retryIfEmpty?: boolean;
  }
): Promise<{ updatedCount: number }> {
  const { idCondominio, idDespesaOrigem, targetGrupoSaldo, retryIfEmpty } = params;
  const cleanOriginId = String(idDespesaOrigem || '').replace(/^[pd]_/, '').split('_')[0].trim();
  if (!idCondominio || !cleanOriginId) return { updatedCount: 0 };

  const allIsoDates = [
    params.dataEmissaoIso,
    params.dataVencimentoIso,
    ...(params.extraDatesIso || []),
  ]
    .map((d) => normalizeSuperlogicaDateToIso(d))
    .filter((d): d is string => Boolean(d && /^\d{4}-\d{2}-\d{2}$/.test(d)))
    .sort();

  const minIso = allIsoDates[0];
  const maxIso = allIsoDates[allIsoDates.length - 1];

  let res = await fetchRetencoesVinculadas(accessToken, idCondominio, cleanOriginId, minIso, maxIso);
  if (res.retencoes.length === 0 && retryIfEmpty) {
    await new Promise((resolve) => setTimeout(resolve, 700));
    res = await fetchRetencoesVinculadas(accessToken, idCondominio, cleanOriginId, minIso, maxIso);
  }

  let updatedCount = 0;
  for (const ret of res.retencoes) {
    const isRetLiquidada = Boolean(
      ret.liquidada || (ret.dataLiquidacao && ret.dataLiquidacao !== '0000-00-00')
    );
    if (isRetLiquidada) continue;

    if (extractDespesaGrupoSaldoId(ret) === targetGrupoSaldo.id) continue;

    // 1. Caminho oficial da tela "Movimentações de grupos de saldo" (grupodesaldo/alterargrupodesaldolancamento)
    const directRes = await applyGrupoSaldoViaLancamentoEndpoint(accessToken, {
      idCondominio,
      despesa: ret,
      targetGrupoSaldo,
    });
    if (directRes.applied) {
      updatedCount += 1;
      continue;
    }

    // 2. Fallback via PUT despesas/index caso o endpoint acima ainda não esteja disponível na Edge Function
    const updatedApro =
      ret.apropriacoes && ret.apropriacoes.length > 0
        ? ret.apropriacoes.map((ap) =>
            ap.especial
              ? ap
              : {
                  ...ap,
                  idGrupoSaldo: targetGrupoSaldo.id,
                  grupoSaldo: targetGrupoSaldo.nome,
                }
          )
        : undefined;

    const updatedRet: DespesaItem = {
      ...ret,
      idGrupoSaldo: targetGrupoSaldo.id,
      grupoSaldo: targetGrupoSaldo.nome,
      retencoes: undefined,
      apropriacoes: updatedApro,
    };

    const putRes = await updateDespesa(accessToken, updatedRet, {
      skipLinkedRetencoesGrupoSync: true,
    });
    if (putRes.success) {
      updatedCount += 1;
    } else {
      console.warn(
        `[syncLinkedRetencoesGrupoSaldo] Falha ao atualizar saldo da retenção #${ret.idDespesa || ret.id}:`,
        directRes.error || putRes.error
      );
    }
  }

  if (updatedCount > 0) {
    clearSuperlogicaCache();
  }
  return { updatedCount };
}


/**
 * Aplica e valida na API da Superlógica Condor a alteração do tipo de recorrência (FL_RECORRENTE_DES)
 * de uma despesa específica já lançada.
 *
 * Protocolo de segurança estrito:
 * - Exige ID_CONDOMINIO_COND > 0 e ID_DESPESA_DES > 0 numéricos.
 * - Quando strictPreVerify=true, valida via GET real se a despesa pertence exatamente ao condomínio,
 *   ID e fornecedor esperados ANTES de disparar qualquer escrita.
 * - Usa exclusivamente endpoints dedicados de recorrência (despesas/postrecorrente e despesas/putrecorrente),
 *   sem fallback para despesas/post e sem enviar campos de liquidação.
 * - Após escrita sem erro, reconsulta fetchDespesaDetalhe para confirmar que fl_recorrente_des
 *   realmente mudou no banco da Superlógica.
 */
let preferredRecorrenciaWriteAction: 'despesas/postrecorrente' | 'despesas/putrecorrente' | null = null;

export async function applyDespesaRecorrenciaOnApi(
  accessToken: string,
  idCondominio: string,
  idDespesa: string,
  targetFlRec: string,
  idParcela?: string,
  options?: {
    strictPreVerify?: boolean;
    expectedFornecedor?: string;
  }
): Promise<{ applied: boolean; blocked?: boolean; verifiedFlRec?: string; endpointUsed?: string; error?: string }> {
  const baseUrl = getEdgeFunctionUrl();
  const cleanDesp = String(idDespesa || '').replace(/^[pd]_/, '').split('_')[0].trim();
  const cleanParc = idParcela ? String(idParcela).replace(/^[pd]_/, '').split('_')[0].trim() : '';
  const cleanCondo = String(idCondominio || '').trim();

  if (!isPositiveNumericId(cleanCondo)) {
    return {
      applied: false,
      blocked: true,
      error: `Disparo bloqueado por segurança: ID de condomínio inválido ("${cleanCondo || 'vazio'}").`,
    };
  }

  if (!isPositiveNumericId(cleanDesp)) {
    return {
      applied: false,
      blocked: true,
      error: `Disparo bloqueado por segurança: ID da despesa inválido ("${cleanDesp || 'vazio'}").`,
    };
  }

  const fetchVerifiedDetail = async (): Promise<{
    despesa?: DespesaItem;
    flRec?: string;
    mismatchError?: string;
  }> => {
    try {
      const detRes = await fetchDespesaDetalhe(accessToken, cleanCondo, cleanDesp, cleanParc || undefined);
      const det = detRes.despesa;
      if (!det) {
        return { mismatchError: detRes.error || 'Despesa não localizada neste condomínio na Superlógica.' };
      }

      // Valida que a despesa retornada pertence estritamente ao condomínio solicitado
      const rawCondo = det.raw?.id_condominio_cond ?? det.raw?.ID_CONDOMINIO_COND ?? det.idCondominio;
      if (rawCondo !== undefined && rawCondo !== null && String(rawCondo).trim() !== '' && String(rawCondo).trim() !== cleanCondo) {
        return {
          mismatchError: `Divergência de condomínio detectada (esperado #${cleanCondo}, API retornou #${String(rawCondo).trim()}). Alteração bloqueada.`,
        };
      }

      // Valida que o ID da despesa retornado corresponde exatamente ao alvo
      const returnedDespId = String(det.raw?.id_despesa_des ?? det.raw?.ID_DESPESA_DES ?? det.idDespesa ?? '')
        .replace(/^[pd]_/, '')
        .split('_')[0]
        .trim();
      if (returnedDespId && returnedDespId !== cleanDesp) {
        return {
          mismatchError: `Divergência de ID da despesa (esperado #${cleanDesp}, API retornou #${returnedDespId}). Alteração bloqueada.`,
        };
      }

      // Valida o fornecedor quando em modo de pré-verificação estrita
      if (options?.strictPreVerify && options?.expectedFornecedor) {
        if (!suppliersMatchStrictly(options.expectedFornecedor, det.fornecedor)) {
          return {
            mismatchError: `Fornecedor divergente na API (esperado "${options.expectedFornecedor}", encontrado "${det.fornecedor || 'vazio'}"). Alteração bloqueada.`,
          };
        }
      }

      const rawVal =
        det.raw?.fl_recorrente_des ??
        det.raw?.FL_RECORRENTE_DES ??
        det.flRecorrente;
      return {
        despesa: det,
        flRec: rawVal !== undefined && rawVal !== null ? String(rawVal).trim() : undefined,
      };
    } catch (err: any) {
      return { mismatchError: err?.message || 'Falha ao consultar detalhe da despesa para pré-verificação.' };
    }
  };

  // 1. Pré-verificação real obrigatória antes de qualquer escrita
  const initialCheck = await fetchVerifiedDetail();
  if (options?.strictPreVerify && initialCheck.mismatchError) {
    return {
      applied: false,
      blocked: true,
      error: initialCheck.mismatchError,
    };
  }

  const initialFlRec = initialCheck.flRec;
  if (initialFlRec !== undefined && initialFlRec === targetFlRec) {
    return { applied: true, verifiedFlRec: initialFlRec, endpointUsed: 'already_synced' };
  }

  const validParc = isPositiveNumericId(cleanParc) ? cleanParc : '';
  const allAttempts: Array<{ acao: 'despesas/postrecorrente' | 'despesas/putrecorrente'; body: Record<string, any> }> = [
    {
      acao: 'despesas/postrecorrente',
      body: {
        acao: 'despesas/postrecorrente',
        ID_CONDOMINIO_COND: cleanCondo,
        ID_DESPESA_DES: cleanDesp,
        FL_RECORRENTE_DES: targetFlRec,
        FL_RECORRENTEMANUAL_DES: '1',
        ...(validParc ? { ID_PARCELA_PDES: validParc } : {}),
      },
    },
    {
      acao: 'despesas/putrecorrente',
      body: {
        acao: 'despesas/putrecorrente',
        ID_CONDOMINIO_COND: cleanCondo,
        ID_DESPESA_DES: cleanDesp,
        FL_RECORRENTE_DES: targetFlRec,
        FL_RECORRENTEMANUAL_DES: '1',
        ...(validParc ? { ID_PARCELA_PDES: validParc } : {}),
      },
    },
  ];
  const attempts =
    preferredRecorrenciaWriteAction === 'despesas/putrecorrente'
      ? [allAttempts[1], allAttempts[0]]
      : allAttempts;

  let lastError: string | undefined;
  let lastVerified: string | undefined = initialFlRec;

  for (const attempt of attempts) {
    try {
      const reqLog = { url: baseUrl, method: 'PUT', requestBody: attempt.body };
      const res = await fetch(baseUrl, {
        method: 'PUT',
        headers: getSuperlogicaHeaders(accessToken),
        body: JSON.stringify(attempt.body),
      });
      const text = await res.text();
      useDebugStore.getState().addLog({
        ...reqLog,
        responseStatus: res.status,
        responseBody: text,
      });

      let data: any = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { raw: text };
      }

      const apiErr = parseSuperlogicaWriteError(res.status, data);
      if (apiErr) {
        lastError = `[${attempt.acao}] ${apiErr}`;
        continue;
      }

      // Confirma via GET real se a Superlógica realmente persistiu FL_RECORRENTE_DES
      const afterCheck = await fetchVerifiedDetail();
      const afterFlRec = afterCheck.flRec;
      lastVerified = afterFlRec;
      if (afterFlRec !== undefined && afterFlRec === targetFlRec) {
        preferredRecorrenciaWriteAction = attempt.acao;
        return {
          applied: true,
          verifiedFlRec: afterFlRec,
          endpointUsed: attempt.acao,
        };
      }
    } catch (err: any) {
      lastError = `[${attempt.acao}] ${err?.message || 'Falha de rede'}`;
    }
  }

  return {
    applied: false,
    verifiedFlRec: lastVerified,
    error:
      lastError ||
      `A Superlógica manteve FL_RECORRENTE_DES="${lastVerified ?? '?'}" (esperado "${targetFlRec}").`,
  };
}

export async function updateDespesa(
  accessToken: string,
  despesa: DespesaItem,
  options?: {
    syncRecorrencia?: boolean;
    syncLinkedRetencoesGrupo?: boolean;
    skipLinkedRetencoesGrupoSync?: boolean;
  }
): Promise<{ success: boolean; data?: any; error?: string }> {
  const baseUrl = getEdgeFunctionUrl();
  const formatSuperlogicaDate = (isoDate: string) => {
    if (!isoDate) return '';
    const parts = isoDate.split('-');
    if (parts.length === 3) {
      return `${parts[1]}/${parts[2]}/${parts[0]}`;
    }
    return isoDate;
  };

  const extractNumericId = (val?: string | number | null): string => {
    if (val === undefined || val === null) return '';
    const cleaned = String(val).replace(/^[pd]_/, '').split('_')[0].trim();
    return /^\d+$/.test(cleaned) ? cleaned : '';
  };

  const cleanDespesaId =
    extractNumericId(despesa.idDespesa) ||
    extractNumericId(despesa.raw?.id_despesa_des) ||
    (String(despesa.id || '').startsWith('d_') ? extractNumericId(despesa.id) : '');

  const cleanParcelaId =
    extractNumericId(despesa.idParcela) ||
    extractNumericId(despesa.raw?.id_parcela_pdes) ||
    (String(despesa.id || '').startsWith('p_') ? extractNumericId(despesa.id) : '');

  if (!cleanParcelaId && !cleanDespesaId) {
    return {
      success: false,
      error: 'Identificador da despesa/parcela não encontrado. Edição bloqueada para evitar duplicação.',
    };
  }

  // Trava de segurança contábil: bloqueia edição apenas para despesas já liquidadas em mês fechado
  // ou quando houver data de liquidação em período fechado (vencimento e data do documento são permitidos).
  const editCondoId = String(despesa.idCondominio || despesa.raw?.id_condominio_cond || '').trim();
  if (editCondoId && editCondoId !== '-1' && editCondoId !== '0') {
    const closingDateIso = await resolveCondominioClosingDateIso(accessToken, editCondoId);
    if (closingDateIso) {
      const existingBlock = getDespesaClosedPeriodBlockReason(despesa, closingDateIso, 'editar');
      if (existingBlock) {
        return { success: false, error: existingBlock };
      }

      const liqMsg = checkDateAgainstClosingPeriod(
        despesa.dataLiquidacao,
        closingDateIso,
        'a data de liquidação'
      );
      if (liqMsg) {
        return { success: false, error: liqMsg };
      }
    }
  }

  const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
  const valorDesconto = round2(Math.max(0, Number(despesa.valorDesconto || 0)));
  const valorJuros = round2(Math.max(0, Number(despesa.valorJuros || 0)));
  const valorMulta = round2(Math.max(0, Number(despesa.valorMulta || 0)));
  const valorPrincipal = round2(
    despesa.valorOriginal !== undefined && despesa.valorOriginal > 0
      ? Number(despesa.valorOriginal)
      : Number(despesa.valor)
  );
  const valorFinal = round2(Number(despesa.valor));
  const dtVencFormatted = formatSuperlogicaDate(despesa.vencimento);
  const dtDespFormatted = formatSuperlogicaDate(despesa.dataDespesa || despesa.vencimento);

  // Importante (confirmado em testes na API Superlógica Condor):
  // - PUT /v2/condor/despesas/put executa criação (duplicando a despesa).
  // - PUT /v2/condor/despesas/index com ID_PARCELA_PDES na raiz entra no modo "Parcela alterada"
  //   e IGNORA RETENCOES, APROPRIACAO e campos de Consumo, preservando o cabeçalho/emissão original intacto.
  // - PUT /v2/condor/despesas/index com ID_DESPESA_DES + DESPESA_PARCELA (SEM ID_PARCELA_PDES na raiz)
  //   entra no modo "Despesa alterada", salvando RETENCOES, APROPRIACAO, Consumo, Tributação e Parcela in-place!
  const useDespesaBranch = !!cleanDespesaId;

  const flRecStr = mapTipoRecorrenciaToFlRec(despesa.recorrente, despesa.flRecorrente, true);
  const originalRawFlRec =
    despesa.raw?.fl_recorrente_des ??
    despesa.raw?.FL_RECORRENTE_DES ??
    despesa.raw?.fl_recorrente ??
    despesa.raw?.FL_RECORRENTE;
  const shouldVerifyRecorrencia =
    !!cleanDespesaId &&
    !options?.skipLinkedRetencoesGrupoSync &&
    (options?.syncRecorrencia === true ||
      (originalRawFlRec !== undefined &&
        originalRawFlRec !== null &&
        String(originalRawFlRec).trim() !== flRecStr));

  const payload: Record<string, any> = {
    acao: 'despesas/index',
    ID_CONDOMINIO_COND: String(despesa.idCondominio),
    ID_PLANOCONTA_PLC: despesa.contaContabil,
    ST_NOME_CON: despesa.fornecedor,
    ID_FORMA_PAG: String(despesa.formaPagamento ?? '0'),
    FL_RECORRENTE_DES: flRecStr,
    // Obrigatório na Superlógica Condor para aplicar a alteração manual do tipo de recorrência
    FL_RECORRENTEMANUAL_DES: '1',
  };
  payload.DT_DESPESA_DES = dtDespFormatted;

  if (useDespesaBranch) {
    payload.ID_DESPESA_DES = cleanDespesaId;
    const parcelaObj: Record<string, string> = {
      DT_VENCIMENTO_PDES: dtVencFormatted,
      VL_VALOR_PDES: valorFinal.toFixed(2),
      VL_DESCONTO_PDES: valorDesconto.toFixed(2),
      VL_JUROS_PDES: valorJuros.toFixed(2),
      VL_MULTA_PDES: valorMulta.toFixed(2),
      ID_FORMA_PAG: String(despesa.formaPagamento ?? '0'),
    };
    if (cleanParcelaId) {
      parcelaObj.ID_PARCELA_PDES = cleanParcelaId;
    }
    if (despesa.idContaBancaria) {
      parcelaObj.ID_CONTABANCO_CB = String(despesa.idContaBancaria);
    }
    if (despesa.codigoBarras && despesa.codigoBarras.trim()) {
      parcelaObj.ST_CODIGOBARRAS_PDES = despesa.codigoBarras.trim();
    }
    payload.DESPESA_PARCELA = [parcelaObj];
  } else {
    // Fallback raro quando apenas ID_PARCELA_PDES está disponível sem ID_DESPESA_DES
    payload.ID_PARCELA_PDES = cleanParcelaId;
    payload.DT_VENCIMENTO_PDES = dtVencFormatted;
    payload.VL_VALOR_PDES = valorFinal.toFixed(2);
    payload.VL_DESCONTO_PDES = valorDesconto.toFixed(2);
    payload.VL_JUROS_PDES = valorJuros.toFixed(2);
    payload.VL_MULTA_PDES = valorMulta.toFixed(2);
    if (despesa.codigoBarras && despesa.codigoBarras.trim()) {
      payload.ST_CODIGOBARRAS_PDES = despesa.codigoBarras.trim();
    }
  }

  if (despesa.idContato) {
    payload.ID_CONTATO_CON = String(despesa.idContato);
  }
  if (despesa.nomeRecebedor !== undefined) {
    payload.ST_NOMERECEBEDOR_FAV = despesa.nomeRecebedor;
  }
  if (despesa.tipoDocumento) {
    payload.ID_TIPO_DOC = String(despesa.tipoDocumento);
  }
  if (despesa.numeroDocumento !== undefined) {
    payload.ST_DOCUMENTO_DES = despesa.numeroDocumento;
  }
  if (despesa.serieNota !== undefined) {
    payload.ST_SERIENOTA_DES = despesa.serieNota;
  }
  if (despesa.idContaBancaria) {
    payload.ID_CONTABANCO_CB = String(despesa.idContaBancaria);
  }
  if (despesa.observacoes !== undefined) {
    payload.ST_OBSERVACAO_DES = despesa.observacoes;
  }
  if (despesa.observacoesInternas !== undefined) {
    payload.ST_OBSERVACAOINTERNA_DES = despesa.observacoesInternas;
    payload.TX_ANOTACAO_DES = despesa.observacoesInternas;
  }

  // Consumo (Água, Energia, Gás / Medição)
  if (despesa.consumoMatricula !== undefined) {
    const mat = despesa.consumoMatricula.trim();
    payload.ST_CONSUMOMATRICULA_DES = mat;
    if (mat) {
      payload.ST_MATRICULA_DES = mat;
    }
  }
  if (despesa.unidadeConsumo !== undefined) {
    const un = despesa.unidadeConsumo.trim();
    const idUnidade = unidadeConsumoToFlag(un);
    payload.FL_CONSUMOUNIDADE_DES = idUnidade;
    payload.ID_UNIDADECONSUMO_DES = idUnidade;
    payload.FL_UNIDADECONSUMO_DES = idUnidade;
    if (un) {
      payload.ST_UNIDADECONSUMO_DES = un;
    }
  }
  if (despesa.diasConsumo !== undefined) {
    const dias = despesa.diasConsumo.trim();
    payload.NM_CONSUMODIAS_DES = dias;
    payload.NM_DIASCONSUMO_DES = dias;
  }
  if (despesa.totalConsumo !== undefined) {
    const totalRaw = despesa.totalConsumo.trim();
    const totalClean = totalRaw ? totalRaw.replace(/\./g, '').replace(',', '.') : '';
    payload.NM_CONSUMOTOTAL_DES = totalClean;
    payload.VL_TOTALCONSUMO_DES = totalClean;
  }
  if (despesa.codigoInstalacao !== undefined) {
    const inst = despesa.codigoInstalacao.trim();
    payload.ST_CONSUMOCODIGOINSTALACAO_DES = inst;
    payload.ST_CODIGOINSTALACAO_DES = inst;
  }

  // Tributação (EFD-Reinf)
  if (despesa.idClassificacaoTributaria !== undefined) {
    payload.ID_CLASSIFICACAOTRIBUTARIA_DES = despesa.idClassificacaoTributaria;
  }
  if (despesa.idServicoPrestado !== undefined) {
    payload.ID_CLASSSERVICOPRESTADO_DES = despesa.idServicoPrestado;
    payload.ID_SERVICOPRESTADO_DES = despesa.idServicoPrestado;
  }
  if (despesa.idNaturezaRendimento !== undefined) {
    payload.ID_NATREND_DES = despesa.idNaturezaRendimento;
    payload.ID_NATUREZARENDIMENTO_DES = despesa.idNaturezaRendimento;
  }

  // Retenções de Impostos (RV2)
  // Na Superlógica, FL_RETERIMPOSTO_DES na raiz pertence apenas à despesa filha de retenção;
  // na despesa principal ele fica 0 e cada item de RETENCOES define seu próprio FL_RETERIMPOSTO_DES.
  if (despesa.idOrigemRetencao && despesa.reterImposto !== undefined) {
    payload.FL_RETERIMPOSTO_DES = despesa.reterImposto ? '1' : '0';
  }
  if (despesa.valorTotalNf !== undefined && despesa.valorTotalNf > 0) {
    payload.VL_RV2_TOTALNF_DES = Number(despesa.valorTotalNf).toFixed(2);
  }
  // Quando despesa.retencoes é undefined -> omite RETENCOES (preserva retenções existentes intactas).
  // Quando despesa.retencoes é um array (inclusive [] vazio) -> sincroniza/substitui os lançamentos de imposto vinculados.
  if (Array.isArray(despesa.retencoes)) {
    const validRets = despesa.retencoes.filter((ret) => Number(ret.valor || 0) > 0);
    if (validRets.length > 0) {
      if (!payload.VL_RV2_TOTALNF_DES) {
        payload.VL_RV2_TOTALNF_DES = valorPrincipal.toFixed(2);
      }
      payload.RETENCOES = validRets.map((ret) => {
        const vRet = round2(Number(ret.valor || 0));
        const item: Record<string, string> = {
          ID_RV2_IMPOSTO_DES: String(ret.imposto || '2'),
          DT_VENCIMENTO_PDES: formatSuperlogicaDate(ret.vencimento || despesa.vencimento),
          FL_RETERIMPOSTO_DES: ret.reter ? '1' : '0',
          VL_RV2_VALORRETIDO_DES: vRet.toFixed(2),
          VL_VALOR_PDES: vRet.toFixed(2),
        };
        if (ret.complemento) {
          item.ST_COMPLEMENTO_PDES = ret.complemento;
        }
        if (ret.codigoBarras) {
          item.ST_CODIGOBARRAS_PDES = ret.codigoBarras;
        }
        return item;
      });
    } else {
      // Array explicitamente vazio remove as retenções vinculadas e restaura o valor bruto na despesa principal
      payload.RETENCOES = [];
    }
  }

  // Envia apropriações como array estruturado JSON.
  // Regra obrigatória da Superlógica no modo "Despesa alterada":
  // a soma de APROPRIACAO[].VL_VALOR_PDES deve bater exatamente com DESPESA_PARCELA[0].VL_VALOR_PDES.
  const normalApro = (despesa.apropriacoes || []).filter((a) => !a.especial && a.contaContabil);
  if (normalApro.length > 1) {
    for (const ap of normalApro) {
      if (!isValidAnalyticalAccountCode(ap.contaContabil)) {
        return {
          success: false,
          error: `Conta contábil inválida ("${ap.contaContabil || 'não informada'}"). Selecione uma conta analítica válida no plano de contas (ex: 2.1.1).`,
        };
      }
    }
    const rawSum = normalApro.reduce((acc, ap) => acc + Math.max(0, Number(ap.valor || 0)), 0);
    const needsScale = rawSum > 0 && Math.abs(rawSum - valorFinal) > 0.005;
    let runningSum = 0;

    payload.APROPRIACAO = normalApro.map((ap, idx) => {
      let apVal = round2(Math.max(0, Number(ap.valor || 0)));
      if (needsScale) {
        if (idx === normalApro.length - 1) {
          apVal = round2(Math.max(0, valorFinal - runningSum));
        } else {
          apVal = round2((apVal / rawSum) * valorFinal);
        }
      }
      runningSum = round2(runningSum + apVal);

      const isLiquidadaSafe = Boolean(
        despesa.liquidada || (despesa.dataLiquidacao && despesa.dataLiquidacao !== '0000-00-00')
      );
      const gs = resolveGrupoSaldo(
        isLiquidadaSafe
          ? ap.idGrupoSaldo || ap.grupoSaldo || despesa.raw?.id_gruposaldo_gs || despesa.idGrupoSaldo || despesa.grupoSaldo
          : ap.idGrupoSaldo || ap.grupoSaldo || despesa.idGrupoSaldo || despesa.grupoSaldo
      );
      const item: Record<string, string> = {
        ST_CONTA_CONT: ap.contaContabil,
        ST_DESCRICAO_CONT: `${ap.contaContabil} ${ap.descricaoConta}`.trim(),
        ST_COMPLEMENTO_APRO: idx === 0 ? (despesa.complemento ?? '') : (ap.complemento || despesa.complemento || ''),
        VL_VALOR_PDES: apVal.toFixed(2),
        ID_GRUPOSALDO_GS: gs.id,
        ST_NOMEGRUPOSALDO_GS: gs.nome,
      };
      if (ap.id) item.ID_APROPRIACAO_APRO = String(ap.id);
      return item;
    });
  } else {
    const existingSingle = normalApro[0];
    const resolvedSingleConta = pickValidAnalyticalAccountCode(
      despesa.contaContabil,
      existingSingle?.contaContabil
    );
    if (!resolvedSingleConta) {
      return {
        success: false,
        error: `Conta contábil inválida ("${despesa.contaContabil || 'não informada'}"). Selecione uma conta analítica válida no plano de contas (ex: 2.1.1).`,
      };
    }
    const isLiquidadaSafe = Boolean(
      despesa.liquidada || (despesa.dataLiquidacao && despesa.dataLiquidacao !== '0000-00-00')
    );
    const gs = resolveGrupoSaldo(
      isLiquidadaSafe
        ? existingSingle?.idGrupoSaldo || existingSingle?.grupoSaldo || despesa.raw?.id_gruposaldo_gs || despesa.idGrupoSaldo || despesa.grupoSaldo
        : despesa.idGrupoSaldo || despesa.grupoSaldo || existingSingle?.idGrupoSaldo || existingSingle?.grupoSaldo
    );
    const item: Record<string, string> = {
      ST_CONTA_CONT: resolvedSingleConta,
      ST_DESCRICAO_CONT: `${resolvedSingleConta} ${despesa.descricaoConta}`.trim(),
      ST_COMPLEMENTO_APRO: despesa.complemento ?? '',
      VL_VALOR_PDES: valorFinal.toFixed(2),
      ID_GRUPOSALDO_GS: gs.id,
      ST_NOMEGRUPOSALDO_GS: gs.nome,
    };
    if (existingSingle?.id) item.ID_APROPRIACAO_APRO = String(existingSingle.id);
    payload.APROPRIACAO = [item];
  }

  clearSuperlogicaCache();

  const reqLog = { url: baseUrl, method: 'PUT', requestBody: payload };

  try {
    const res = await fetch(baseUrl, {
      method: 'PUT',
      headers: getSuperlogicaHeaders(accessToken),
      body: JSON.stringify(payload),
    });

    const text = await res.text();
    useDebugStore.getState().addLog({
      ...reqLog,
      responseStatus: res.status,
      responseBody: text,
    });

    let data: any = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }

    if (!res.ok) {
      const errMsg = Array.isArray(data)
        ? data.find((d: any) => d?.msg || d?.error)?.msg || data.find((d: any) => d?.error)?.error
        : data?.msg || data?.error;
      return { success: false, error: errMsg || `Erro HTTP ${res.status}` };
    }

    // Superlógica costuma retornar HTTP 206 com array [{ status: "500", msg: "..." }] em falhas de validação
    if (Array.isArray(data)) {
      const errorItem = data.find(
        (item: any) =>
          item &&
          item.status &&
          (String(item.status).startsWith('4') || String(item.status).startsWith('5'))
      );
      if (errorItem) {
        return {
          success: false,
          error: errorItem.msg || errorItem.error || `Superlógica [${errorItem.status}]`,
        };
      }
    } else if (data && data.status && (String(data.status).startsWith('4') || String(data.status).startsWith('5'))) {
      return { success: false, error: data?.msg || data?.error || `Superlógica [${data.status}]` };
    }

    if (shouldVerifyRecorrencia && cleanDespesaId) {
      const recRes = await applyDespesaRecorrenciaOnApi(
        accessToken,
        String(despesa.idCondominio),
        cleanDespesaId,
        flRecStr,
        cleanParcelaId || undefined
      );
      clearSuperlogicaCache();
      if (!recRes.applied) {
        return {
          success: false,
          data,
          error: `Os demais dados foram salvos, mas a Superlógica não aplicou a alteração da recorrência. ${recRes.error || ''}`.trim(),
        };
      }
    }

    // Sincroniza o Grupo de Saldo das retenções vinculadas quando o saldo da despesa principal é alterado
    // ou quando retenções são criadas/recriadas em uma despesa com Fundo de Reserva (3) ou Extraordinário (2).
    const isParentLiquidada = Boolean(
      despesa.liquidada || (despesa.dataLiquidacao && despesa.dataLiquidacao !== '0000-00-00')
    );
    const resolvedTargetGs = resolveDominantGrupoSaldo(
      Array.isArray(payload.APROPRIACAO) ? payload.APROPRIACAO : undefined,
      despesa.idGrupoSaldo || despesa.grupoSaldo
    );
    const rawAproFirst = Array.isArray(despesa.raw?.apropriacao)
      ? despesa.raw.apropriacao[0]
      : Array.isArray(despesa.raw?.APROPRIACAO)
        ? despesa.raw.APROPRIACAO[0]
        : despesa.raw?.apropriacao || despesa.raw?.APROPRIACAO;
    const prevRawGsVal =
      rawAproFirst?.id_gruposaldo_gs ??
      rawAproFirst?.ID_GRUPOSALDO_GS ??
      rawAproFirst?.st_nomegruposaldo_gs ??
      rawAproFirst?.ST_NOMEGRUPOSALDO_GS ??
      despesa.raw?.id_gruposaldo_gs ??
      despesa.raw?.ID_GRUPOSALDO_GS ??
      despesa.raw?.st_nomegruposaldo_gs ??
      despesa.raw?.ST_NOMEGRUPOSALDO_GS;
    const rawGsChanged =
      Boolean(prevRawGsVal) && resolveGrupoSaldo(prevRawGsVal).id !== resolvedTargetGs.id;
    const sentNonEmptyRetencoes = Array.isArray(despesa.retencoes) && despesa.retencoes.length > 0;
    const shouldSyncLinkedRetGs =
      !options?.skipLinkedRetencoesGrupoSync &&
      !despesa.idOrigemRetencao &&
      !isParentLiquidada &&
      Boolean(cleanDespesaId) &&
      (options?.syncLinkedRetencoesGrupo === true ||
        rawGsChanged ||
        (sentNonEmptyRetencoes && resolvedTargetGs.id !== '1'));

    if (shouldSyncLinkedRetGs) {
      try {
        await syncLinkedRetencoesGrupoSaldo(accessToken, {
          idCondominio: String(despesa.idCondominio),
          idDespesaOrigem: cleanDespesaId,
          targetGrupoSaldo: resolvedTargetGs,
          dataEmissaoIso: despesa.dataDespesa,
          dataVencimentoIso: despesa.vencimento,
          extraDatesIso: (despesa.retencoes || []).map((r) => r.vencimento).filter((v): v is string => Boolean(v)),
          retryIfEmpty: sentNonEmptyRetencoes,
        });
      } catch (gsSyncErr) {
        console.warn('[updateDespesa] Sincronização do Grupo de Saldo nas retenções vinculadas:', gsSyncErr);
      }
    }

    return { success: true, data };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

