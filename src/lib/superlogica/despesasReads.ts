import { getEdgeFunctionUrl, DEFAULT_SUPABASE_ANON_KEY } from "../supabase";
import { queuedSuperlogicaFetch as fetch } from "../superlogicaQueue";
import {
  CondominioItem,
  DespesaItem,
  DespesaApropriacaoItem,
  DespesaParcelaResumo,
  TipoRecorrencia,
  getFormaPagamentoNome,
  getTipoDocumentoNome,
  resolveGrupoSaldo,
} from "../../types";
import { useDebugStore } from "../debugStore";
import { normalizeSearchText, sortCondominiosByClientCode } from "../stringUtils";
import {
  getSuperlogicaHeaders,
  ResolvedParcelaLabel,
  ParcelasCacheEntry,
  parcelasLabelCache,
  parcelasInFlightMap,
  normalizeDespCacheKey,
  normalizeParcelaCacheKey,
  recordParcelasInCache,
  getCachedParcelaLabel,
} from "./core";
import { fetchCondominios } from "./condominios";
import {
  formatDataSuperlogica,
  normalizeSuperlogicaDateToIso,
  formatToSuperlogicaApiDate,
  parseSafeNumber,
  roundMoney,
  cleanStr,
  formatParcelaLabel,
  isPositiveNumericId,
} from "./despesasHelpers";
import {
  extractDespesaExtraFields,
  extractParcelaInfo,
  buildParcelasResumoList,
  enrichSiblingParcelas,
  parseApiDespesaRaw,
} from "./despesasParsers";

/**
 * Busca o detalhamento completo de uma despesa específica na API Superlógica
 * (retorna todas as parcelas da despesa, além de campos extras como Consumo, Retenções RV2 e EFD-Reinf).
 */
export async function fetchDespesaDetalhe(
  accessToken: string,
  idCondominio: string,
  idDespesa: string,
  idParcela?: string
): Promise<{ despesa?: DespesaItem; parcelas?: DespesaParcelaResumo[]; error?: string }> {
  const cleanId = String(idDespesa || '').replace(/^[pd]_/, '').split('_')[0].trim();
  if (!cleanId || !idCondominio) {
    return { error: 'Identificador da despesa inválido.' };
  }

  const baseUrl = getEdgeFunctionUrl();
  const query = new URLSearchParams({
    acao: 'despesas',
    idDespesa: cleanId,
    idCondominio: String(idCondominio),
    comStatus: 'todas',
    comParcelas: '1',
    itensPorPagina: '50',
  });

  try {
    const res = await fetch(`${baseUrl}?${query.toString()}`, {
      method: 'GET',
      headers: getSuperlogicaHeaders(accessToken),
    });

    if (!res.ok) {
      let detail = '';
      try {
        const errBody = await res.json();
        detail = errBody?.msg || errBody?.error || errBody?.message || '';
      } catch {
        // ignora corpo não-JSON
      }
      return { error: detail ? `Erro HTTP ${res.status}: ${detail}` : `Erro HTTP ${res.status}` };
    }

    const data = await res.json();
    const rawList: any[] = Array.isArray(data)
      ? data
      : Array.isArray(data?.data)
        ? data.data
        : data && typeof data === 'object' && (data.id_despesa_des || data.id_parcela_pdes)
          ? [data]
          : [];

    if (rawList.length === 0) {
      return { error: 'Despesa não encontrada.' };
    }

    // Interpreta TODOS os registros retornados para o mesmo idDespesa (tanto formato plano quanto aninhado em despesa_parcela)
    let allParsed: DespesaItem[] = [];
    rawList.forEach((row, idx) => {
      const rowDespId = cleanStr(row?.id_despesa_des);
      if (rowDespId && rowDespId !== cleanId) return;
      allParsed.push(...parseApiDespesaRaw(row, String(idCondominio), idx));
    });

    if (allParsed.length === 0) {
      rawList.forEach((row, idx) => {
        allParsed.push(...parseApiDespesaRaw(row, String(idCondominio), idx));
      });
    }

    if (allParsed.length === 0) {
      return { error: 'Não foi possível interpretar os dados da despesa.' };
    }

    // Deduplica parcelas pelo idParcela
    const dedupMap = new Map<string, DespesaItem>();
    allParsed.forEach((item, idx) => {
      const key = String(item.idParcela || item.id || idx).replace(/^[pd]_/, '').trim();
      if (!dedupMap.has(key)) {
        dedupMap.set(key, item);
      }
    });
    allParsed = Array.from(dedupMap.values());

    // Fallback: se o endpoint com id retornou apenas 1 parcela mas a despesa indica parcelamento (>1 parcela),
    // consulta a janela ampliada para localizar todas as parcelas irmãs do mesmo id_despesa_des
    const firstItem = allParsed[0];
    const looksMultiParcel =
      allParsed.length === 1 &&
      (!firstItem.parcelas || firstItem.parcelas.length <= 1) &&
      ((firstItem.totalParcelas ?? 0) > 1 ||
        (firstItem.parcelaAtual ?? 0) > 1 ||
        Boolean(firstItem.numParcela) ||
        (firstItem.valorTotalDespesa !== undefined && firstItem.valorTotalDespesa > firstItem.valor + 0.01));

    if (looksMultiParcel) {
      const refYear = (() => {
        const y = parseInt((firstItem.vencimento || '').slice(0, 4), 10);
        return Number.isFinite(y) && y > 2000 ? y : new Date().getFullYear();
      })();
      const wideQueries: URLSearchParams[] = [
        new URLSearchParams({
          acao: 'despesas',
          idDespesa: cleanId,
          idCondominio: String(idCondominio),
          comStatus: 'todas',
          comParcelas: '1',
          dtInicio: `01/01/${refYear - 2}`,
          dtFim: `12/31/${refYear + 4}`,
          itensPorPagina: '50',
        }),
      ];
      const searchHint = (firstItem.numeroDocumento || firstItem.fornecedor || '').trim();
      if (searchHint) {
        wideQueries.push(
          new URLSearchParams({
            acao: 'despesas',
            idCondominio: String(idCondominio),
            comStatus: 'todas',
            comParcelas: '1',
            dtInicio: `01/01/${refYear - 2}`,
            dtFim: `12/31/${refYear + 4}`,
            pesquisa: searchHint,
            itensPorPagina: '50',
          })
        );
      }

      for (const wq of wideQueries) {
        try {
          const wRes = await fetch(`${baseUrl}?${wq.toString()}`, {
            method: 'GET',
            headers: getSuperlogicaHeaders(accessToken),
          });
          if (!wRes.ok) continue;
          const wData = await wRes.json();
          const wRawList: any[] = Array.isArray(wData)
            ? wData
            : Array.isArray(wData?.data)
              ? wData.data
              : [];
          wRawList.forEach((row, idx) => {
            const rowDespId = cleanStr(row?.id_despesa_des);
            if (!rowDespId || rowDespId !== cleanId) return;
            const parsedSibs = parseApiDespesaRaw(row, String(idCondominio), idx);
            parsedSibs.forEach((sib) => {
              const key = String(sib.idParcela || sib.id).replace(/^[pd]_/, '').trim();
              if (!dedupMap.has(key)) {
                dedupMap.set(key, sib);
              }
            });
          });
          if (dedupMap.size > 1) break;
        } catch {
          // ignora falha silenciosa no fallback
        }
      }
      allParsed = Array.from(dedupMap.values());
    }

    // Se encontrou múltiplas parcelas mas nenhuma liquidada, garante que parcelas liquidadas anteriores
    // não tenham sido omitidas por comStatus=todas
    if (allParsed.length >= 2 && !allParsed.some((p) => p.liquidada)) {
      try {
        const liqQuery = new URLSearchParams({
          acao: 'despesas',
          idDespesa: cleanId,
          idCondominio: String(idCondominio),
          comStatus: 'liquidadas',
          comParcelas: '1',
          itensPorPagina: '50',
        });
        const liqRes = await fetch(`${baseUrl}?${liqQuery.toString()}`, {
          method: 'GET',
          headers: getSuperlogicaHeaders(accessToken),
        });
        if (liqRes.ok) {
          const liqData = await liqRes.json();
          const liqRawList: any[] = Array.isArray(liqData)
            ? liqData
            : Array.isArray(liqData?.data)
              ? liqData.data
              : [];
          liqRawList.forEach((row, idx) => {
            const rowDespId = cleanStr(row?.id_despesa_des);
            if (rowDespId && rowDespId !== cleanId) return;
            const parsedLiq = parseApiDespesaRaw(row, String(idCondominio), idx);
            parsedLiq.forEach((sib) => {
              const key = String(sib.idParcela || sib.id).replace(/^[pd]_/, '').trim();
              if (!dedupMap.has(key)) {
                dedupMap.set(key, sib);
              }
            });
          });
          allParsed = Array.from(dedupMap.values());
        }
      } catch {
        // ignora falha silenciosa no complemento de liquidadas
      }
    }

    // Ordena cronologicamente (por número da parcela ou vencimento)
    allParsed.sort((a, b) => {
      if (a.parcelaAtual && b.parcelaAtual && a.parcelaAtual !== b.parcelaAtual) {
        return a.parcelaAtual - b.parcelaAtual;
      }
      return String(a.vencimento || '').localeCompare(String(b.vencimento || ''));
    });

    // Quando há múltiplas parcelas, consolida a lista completa e normaliza "X de Y" + total
    let parcelasResumo: DespesaParcelaResumo[] | undefined;
    let valorTotalDespesa: number | undefined;
    if (allParsed.length > 1) {
      parcelasResumo = buildParcelasResumoList(allParsed);
      valorTotalDespesa = roundMoney(
        parcelasResumo.reduce((acc, p) => acc + (p.valorOriginal ?? p.valor), 0)
      );
      allParsed = allParsed.map((it, idx) => {
        const resumo = parcelasResumo![idx];
        return {
          ...it,
          numParcela: resumo.numParcela || it.numParcela,
          parcelaAtual: resumo.parcelaAtual ?? it.parcelaAtual,
          totalParcelas: resumo.totalParcelas ?? it.totalParcelas,
          valorTotalDespesa,
          parcelas: parcelasResumo,
        };
      });
    } else if (allParsed[0].parcelas && allParsed[0].parcelas.length > 1) {
      parcelasResumo = allParsed[0].parcelas;
      valorTotalDespesa = allParsed[0].valorTotalDespesa;
    }

    // Salva no cache de rótulos de parcelas para reaproveitamento imediato na listagem mensal
    recordParcelasInCache(
      String(idCondominio),
      cleanId,
      parcelasResumo && parcelasResumo.length > 1 ? parcelasResumo : allParsed
    );

    let matched = allParsed[0];
    if (idParcela) {
      const cleanParc = String(idParcela).replace(/^[pd]_/, '').trim();
      const found = allParsed.find(
        (p) => String(p.idParcela || '').replace(/^[pd]_/, '').trim() === cleanParc
      );
      if (found) matched = found;
    }

    return { despesa: matched, parcelas: parcelasResumo };
  } catch (err: any) {
    return { error: err?.message || 'Erro ao buscar detalhes da despesa.' };
  }
}

/**
 * Resolve em segundo plano os rótulos de parcela ("1 de 3", "2 de 3", ...) para lançamentos
 * da visão mensal que ainda não possuem total de parcelas preenchido pela listagem simples.
 * Utiliza cache por (idCondominio, idDespesa) para evitar chamadas repetidas.
 */
export async function resolveMissingParcelasForExpenses(
  accessToken: string,
  items: DespesaItem[],
  options?: { signal?: AbortSignal; concurrency?: number }
): Promise<Record<string, ResolvedParcelaLabel>> {
  const signal = options?.signal;
  const concurrency = Math.max(1, Math.min(options?.concurrency ?? 4, 6));
  const resolvedMap: Record<string, ResolvedParcelaLabel> = {};

  if (!accessToken || !items || items.length === 0) return resolvedMap;

  const pendingByDespKey = new Map<string, DespesaItem>();

  for (const item of items) {
    if (item.numParcela && (item.totalParcelas ?? 0) > 1) continue;

    const despKey = normalizeDespCacheKey(item.idCondominio, item.idDespesa);
    if (!despKey) continue;

    const cached = parcelasLabelCache.get(despKey);
    if (cached) {
      const pKey = normalizeParcelaCacheKey(item.idParcela);
      const hit = pKey ? cached.byParcelaId[pKey] : undefined;
      if (hit) {
        resolvedMap[`${despKey}::${pKey}`] = hit;
      }
      continue;
    }

    // Parcelamentos na Superlógica são despesas não recorrentes (ou sinalizam valorTotalDespesa > valor)
    const isCandidate =
      item.recorrente === 'avulsa' ||
      item.recorrente === 'extraordinaria' ||
      (item.valorTotalDespesa !== undefined && item.valorTotalDespesa > item.valor + 0.01) ||
      (item.parcelaAtual ?? 0) > 1;

    if (!isCandidate) continue;

    if (!pendingByDespKey.has(despKey)) {
      pendingByDespKey.set(despKey, item);
    }
  }

  const queue = Array.from(pendingByDespKey.entries());
  if (queue.length === 0) return resolvedMap;

  let cursor = 0;

  const worker = async () => {
    while (cursor < queue.length) {
      if (signal?.aborted) return;
      const idx = cursor++;
      const [despKey, sampleItem] = queue[idx];
      const cleanCondo = String(sampleItem.idCondominio || '').trim();
      const cleanDesp = String(sampleItem.idDespesa || '')
        .replace(/^[pd]_/, '')
        .split('_')[0]
        .trim();

      let inFlight = parcelasInFlightMap.get(despKey);
      if (!inFlight) {
        inFlight = (async (): Promise<ParcelasCacheEntry | null> => {
          const det = await fetchDespesaDetalhe(
            accessToken,
            cleanCondo,
            cleanDesp,
            sampleItem.idParcela
          );
          if (det.error) return null;
          return parcelasLabelCache.get(despKey) || null;
        })().finally(() => {
          parcelasInFlightMap.delete(despKey);
        });
        parcelasInFlightMap.set(despKey, inFlight);
      }

      const entry = await inFlight;
      if (signal?.aborted || !entry) continue;

      for (const [pKey, labelInfo] of Object.entries(entry.byParcelaId)) {
        resolvedMap[`${despKey}::${pKey}`] = labelInfo;
      }
    }
  };

  const workerCount = Math.min(concurrency, queue.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  return resolvedMap;
}

/**
 * Busca todas as despesas de retenção de impostos vinculadas a uma despesa principal (id_rv2_origem_des),
 * cobrindo inclusive retenções com vencimento nos meses seguintes fora do filtro atual da tela.
 */
export async function fetchRetencoesVinculadas(
  accessToken: string,
  idCondominio: string,
  idDespesaOrigem: string,
  dataEmissaoIso?: string,
  dataVencimentoIso?: string
): Promise<{ retencoes: DespesaItem[]; error?: string }> {
  const cleanOriginId = String(idDespesaOrigem || '').replace(/^[pd]_/, '').split('_')[0].trim();
  if (!cleanOriginId || !idCondominio) {
    return { retencoes: [] };
  }

  const parseIsoToDate = (iso?: string): Date | null => {
    if (!iso) return null;
    const part = iso.trim().split('T')[0];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(part)) return null;
    const [y, m, d] = part.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    return isNaN(dt.getTime()) ? null : dt;
  };

  const dEmis = parseIsoToDate(dataEmissaoIso);
  const dVenc = parseIsoToDate(dataVencimentoIso);
  const refDates = [dEmis, dVenc].filter((d): d is Date => d !== null);
  const minDate = refDates.length > 0
    ? new Date(Math.min(...refDates.map((d) => d.getTime())))
    : new Date();
  const maxDate = refDates.length > 0
    ? new Date(Math.max(...refDates.map((d) => d.getTime())))
    : new Date();

  const startDt = new Date(minDate.getTime());
  startDt.setDate(startDt.getDate() - 10);
  const endDt = new Date(maxDate.getTime());
  endDt.setDate(endDt.getDate() + 75);

  const fmtSl = (d: Date) =>
    `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;

  const baseUrl = getEdgeFunctionUrl();
  const foundMap = new Map<string, DespesaItem>();

  try {
    for (let page = 1; page <= 4; page++) {
      const query = new URLSearchParams({
        acao: 'despesas',
        idCondominio: String(idCondominio),
        dtInicio: fmtSl(startDt),
        dtFim: fmtSl(endDt),
        itensPorPagina: '50',
        pagina: String(page),
      });

      const res = await fetch(`${baseUrl}?${query.toString()}`, {
        method: 'GET',
        headers: getSuperlogicaHeaders(accessToken),
      });
      if (!res.ok) break;

      const data = await res.json();
      const rawList: any[] = Array.isArray(data)
        ? data
        : Array.isArray(data?.data)
          ? data.data
          : [];

      if (rawList.length === 0) break;

      for (let i = 0; i < rawList.length; i++) {
        const raw = rawList[i];
        const origRaw = String(raw?.id_rv2_origem_des || raw?.id_origemretencao_des || '')
          .replace(/^[pd]_/, '')
          .split('_')[0]
          .trim();
        const despRaw = String(raw?.id_despesa_des || '')
          .replace(/^[pd]_/, '')
          .split('_')[0]
          .trim();
        if (origRaw === cleanOriginId && despRaw && despRaw !== cleanOriginId) {
          const parsedList = parseApiDespesaRaw(raw, String(idCondominio), i);
          if (parsedList.length > 0) {
            const key = despRaw;
            if (!foundMap.has(key)) {
              foundMap.set(key, parsedList[0]);
            }
          }
        }
      }

      if (rawList.length < 50) break;
    }

    // Enriquece cada retenção encontrada com o detalhamento oficial para obter fl_reterimposto_des exato
    const basicItems = Array.from(foundMap.values());
    const enriched = await Promise.all(
      basicItems.map(async (child) => {
        const childId = String(child.idDespesa || child.id || '').replace(/^[pd]_/, '').trim();
        if (!childId) return child;
        try {
          const detRes = await fetchDespesaDetalhe(accessToken, idCondominio, childId, child.idParcela);
          if (detRes.despesa) {
            return {
              ...child,
              ...detRes.despesa,
              idOrigemRetencao: detRes.despesa.idOrigemRetencao || child.idOrigemRetencao || cleanOriginId,
              idImpostoRetencao: detRes.despesa.idImpostoRetencao || child.idImpostoRetencao,
              valor: detRes.despesa.valor || child.valor,
              vencimento: detRes.despesa.vencimento || child.vencimento,
            };
          }
        } catch {
          // fallback para dados da listagem
        }
        return child;
      })
    );

    return { retencoes: enriched };
  } catch (err: any) {
    return { retencoes: [], error: err?.message };
  }
}

export interface FetchDespesasOptions {
  forceRefresh?: boolean;
  dtInicio?: string; // YYYY-MM-DD or MM/DD/YYYY or DD/MM/YYYY
  dtFim?: string;
  comStatus?: 'todas' | 'pendentes' | 'liquidadas';
  filtrarpor?: 'vencimento' | 'liquidacao' | 'criacao' | 'competencia' | 'credito' | 'cancelamento';
  somentePendentes?: number | string; // '0' = all, '1' = pending only
  pesquisa?: string;
  itensPorPagina?: number;
  pagina?: number;
  fetchAllPages?: boolean;
  maxPages?: number;
  signal?: AbortSignal;
  condominiosList?: CondominioItem[];
  onProgress?: (processed: number, total: number) => void;
  onPartialData?: (despesas: DespesaItem[]) => void;
  skipLiquidatedFallback?: boolean;
}

export async function fetchDespesas(
  accessToken: string,
  idCondominio: string = '-1',
  options?: boolean | FetchDespesasOptions
): Promise<{ despesas: DespesaItem[]; error?: string; totalFound?: number }> {
  const opts: FetchDespesasOptions = typeof options === 'boolean' ? { forceRefresh: options } : options || {};
  const cleanCondoParam = String(idCondominio || '').trim();
  const isAllCondominios =
    !cleanCondoParam ||
    cleanCondoParam === '-1' ||
    cleanCondoParam === '0' ||
    cleanCondoParam.toLowerCase() === 'todos';

  // Modo "Todos os Condomínios": usa processamento em lote server-side na Edge Function
  // (POST ?acao=despesas_lote, 8 condomínios por requisição) com fallback automático para Worker Pool contínuo,
  // envio progressivo à UI (onPartialData) e ordenação estrita por Condomínio -> Vencimento.
  if (isAllCondominios) {
    let targetCondos = (opts.condominiosList || []).filter((c) => isPositiveNumericId(c.id));
    if (targetCondos.length === 0) {
      try {
        const condRes = await fetchCondominios(accessToken);
        targetCondos = (condRes.condominios || []).filter((c) => isPositiveNumericId(c.id));
      } catch {
        targetCondos = [];
      }
    }

    if (targetCondos.length === 0) {
      return { despesas: [], totalFound: 0, error: 'Nenhum condomínio válido encontrado para consulta geral.' };
    }

    const sortedCondos = sortCondominiosByClientCode(targetCondos);
    const totalCondos = sortedCondos.length;
    const condoOrderIndex = new Map<string, number>();
    const condoNameById = new Map<string, string>();
    sortedCondos.forEach((c, idx) => {
      const cid = String(c.id).trim();
      condoOrderIndex.set(cid, idx);
      condoNameById.set(cid, (c.nome || `Condomínio #${cid}`).trim());
    });

    let processed = 0;
    opts.onProgress?.(0, totalCondos);

    const seen = new Set<string>();
    const aggregated: DespesaItem[] = [];
    let lastError: string | undefined;

    const requestedSomentePendentes = opts.somentePendentes !== undefined ? String(opts.somentePendentes) : '0';
    const requestedComStatus = opts.comStatus || (requestedSomentePendentes === '1' ? 'pendentes' : 'todas');
    const requestedFiltrarPor = opts.filtrarpor || 'vencimento';
    const dtInicioApi = formatToSuperlogicaApiDate(opts.dtInicio);
    const dtFimApi = formatToSuperlogicaApiDate(opts.dtFim);
    const baseUrl = getEdgeFunctionUrl();

    const sortAggregatedByCondoAndDueDate = (list: DespesaItem[]) => {
      list.sort((a, b) => {
        const idA = String(a.idCondominio || '').trim();
        const idB = String(b.idCondominio || '').trim();
        const rankA = condoOrderIndex.has(idA) ? condoOrderIndex.get(idA)! : Number.MAX_SAFE_INTEGER;
        const rankB = condoOrderIndex.has(idB) ? condoOrderIndex.get(idB)! : Number.MAX_SAFE_INTEGER;
        if (rankA !== rankB) return rankA - rankB;

        if (idA !== idB) {
          const nameA = condoNameById.get(idA) || idA;
          const nameB = condoNameById.get(idB) || idB;
          const nameCmp = nameA.localeCompare(nameB, 'pt-BR', { numeric: true, sensitivity: 'base' });
          if (nameCmp !== 0) return nameCmp;
        }

        const vencA = normalizeSuperlogicaDateToIso(a.vencimento) || '9999-99-99';
        const vencB = normalizeSuperlogicaDateToIso(b.vencimento) || '9999-99-99';
        if (vencA !== vencB) return vencA.localeCompare(vencB);

        return (a.fornecedor || '').localeCompare(b.fornecedor || '', 'pt-BR', { sensitivity: 'base' });
      });
    };

    const appendDespesasForCondo = (condoId: string, list: DespesaItem[]) => {
      for (const item of list) {
        const resolvedCondoId = isPositiveNumericId(item.idCondominio)
          ? String(item.idCondominio).trim()
          : condoId;
        const uniqueKey = `${resolvedCondoId}::${item.idParcela || item.idDespesa || item.id}`;
        if (!seen.has(uniqueKey)) {
          seen.add(uniqueKey);
          aggregated.push({
            ...item,
            idCondominio: resolvedCondoId,
          });
        }
      }
    };

    const emitPartialSnapshot = () => {
      if (opts.signal?.aborted || !opts.onPartialData) return;
      sortAggregatedByCondoAndDueDate(aggregated);
      opts.onPartialData([...aggregated]);
    };

    const singleCondoOpts: FetchDespesasOptions = {
      ...opts,
      condominiosList: undefined,
      onProgress: undefined,
      onPartialData: undefined,
      skipLiquidatedFallback: true,
    };

    const processCondoClient = async (condo: CondominioItem) => {
      if (opts.signal?.aborted) return;
      const condoId = String(condo.id).trim();
      try {
        const res = await fetchDespesas(accessToken, condoId, singleCondoOpts);
        if (res.error && (!res.despesas || res.despesas.length === 0)) {
          lastError = res.error;
        }
        appendDespesasForCondo(condoId, res.despesas || []);
      } catch (err: any) {
        if (err?.name !== 'AbortError') {
          lastError = err?.message || 'Erro ao consultar condomínio.';
        }
      } finally {
        processed += 1;
        if (!opts.signal?.aborted) {
          opts.onProgress?.(processed, totalCondos);
        }
      }
    };

    const callDespesasEdgeBatch = async (
      batch: CondominioItem[]
    ): Promise<{
      supported: boolean;
      items?: Array<{ idCondominio: string; condominioNome: string; rawItems: any[]; erro?: string }>;
    }> => {
      const res = await fetch(`${baseUrl}?acao=despesas_lote`, {
        method: 'POST',
        signal: opts.signal,
        headers: getSuperlogicaHeaders(accessToken),
        body: JSON.stringify({
          acao: 'despesas_lote',
          condominios: batch.map((c) => ({
            id: String(c.id).trim(),
            nome: (c.nome || `Condomínio #${c.id}`).trim(),
          })),
          ranges: [{ dtInicio: dtInicioApi, dtFim: dtFimApi }],
          comStatus: requestedComStatus,
          filtrarpor: requestedFiltrarPor,
          comParcelas: '1',
          ...(opts.pesquisa && opts.pesquisa.trim() ? { pesquisa: opts.pesquisa.trim() } : {}),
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
        (res.status === 400 &&
          (parsed?.code === 'INVALID_ACTION' || /não permitida/i.test(String(parsed?.error || ''))))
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
      const handledIds = new Set<string>();
      for (const entry of edgeItems) {
        const condoId = String(entry.idCondominio || '').trim();
        handledIds.add(condoId);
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
          appendDespesasForCondo(condoId, deduped);
        }
        processed += 1;
        if (!opts.signal?.aborted) {
          opts.onProgress?.(processed, totalCondos);
        }
      }

      // Garante contagem consistente se a Edge Function omitir algum condomínio vazio do array
      for (const c of batch) {
        const cid = String(c.id).trim();
        if (!handledIds.has(cid)) {
          processed += 1;
          if (!opts.signal?.aborted) {
            opts.onProgress?.(processed, totalCondos);
          }
        }
      }

      emitPartialSnapshot();
    };

    let remainingCondos = [...sortedCondos];

    // 1. Tenta lote server-side na Edge Function (POST ?acao=despesas_lote) quando há múltiplos condomínios e período definido
    if (remainingCondos.length > 1 && dtInicioApi && dtFimApi && !opts.signal?.aborted) {
      const EDGE_BATCH_SIZE = 8;
      const firstBatch = remainingCondos.slice(0, EDGE_BATCH_SIZE);
      try {
        const probe = await callDespesasEdgeBatch(firstBatch);
        if (opts.signal?.aborted) {
          return { despesas: [], totalFound: 0 };
        }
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
            while (!opts.signal?.aborted) {
              const idx = chunkCursor++;
              if (idx >= chunks.length) break;
              const batch = chunks[idx];
              try {
                const res = await callDespesasEdgeBatch(batch);
                if (opts.signal?.aborted) break;
                if (res.items) {
                  ingestEdgeBatchResults(batch, res.items);
                } else {
                  for (const c of batch) {
                    if (opts.signal?.aborted) break;
                    await processCondoClient(c);
                  }
                  emitPartialSnapshot();
                }
              } catch (err: any) {
                if (err?.name === 'AbortError' || opts.signal?.aborted) break;
                for (const c of batch) {
                  if (opts.signal?.aborted) break;
                  await processCondoClient(c);
                }
                emitPartialSnapshot();
              }
            }
          };
          await Promise.all(Array.from({ length: batchWorkers }, () => batchWorker()));
          remainingCondos = [];
        }
      } catch (err: any) {
        if (err?.name === 'AbortError' || opts.signal?.aborted) {
          return { despesas: [], totalFound: 0 };
        }
        // Fallback transparente para Worker Pool contínuo no cliente
      }
    }

    // 2. Fallback automático: Worker Pool contínuo sem barreira de lotes fixos (controlado pela fila global)
    if (remainingCondos.length > 0 && !opts.signal?.aborted) {
      const workerCount = Math.max(1, Math.min(6, remainingCondos.length));
      let cursor = 0;
      let completedSinceEmit = 0;
      const worker = async () => {
        while (!opts.signal?.aborted) {
          const idx = cursor++;
          if (idx >= remainingCondos.length) break;
          await processCondoClient(remainingCondos[idx]);
          completedSinceEmit += 1;
          if (completedSinceEmit >= 4) {
            completedSinceEmit = 0;
            emitPartialSnapshot();
          }
        }
      };
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
    }

    sortAggregatedByCondoAndDueDate(aggregated);
    console.log(
      `[Superlógica Despesas] Consulta consolidada concluída (${processed}/${totalCondos} condomínios): ${aggregated.length} despesas carregadas.`
    );
    return {
      despesas: aggregated,
      totalFound: aggregated.length,
      error: aggregated.length === 0 ? lastError : undefined,
    };
  }

  const somentePendentes = opts.somentePendentes !== undefined ? String(opts.somentePendentes) : '0';
  const comStatus = opts.comStatus || (somentePendentes === '1' ? 'pendentes' : 'todas');
  const itensPorPagina = Math.min(opts.itensPorPagina || 50, 50); // Superlogica limit is 50
  const fetchAllPages = opts.fetchAllPages !== false;

  const dtInicioFormatted = formatToSuperlogicaApiDate(opts.dtInicio);
  const dtFimFormatted = formatToSuperlogicaApiDate(opts.dtFim);
  const baseUrl = getEdgeFunctionUrl();

  console.log(`[Superlógica Despesas] Iniciando busca para condomínio ${idCondominio}`, {
    comStatus,
    filtrarpor: opts.filtrarpor,
    dtInicio: dtInicioFormatted,
    dtFim: dtFimFormatted,
    pesquisa: opts.pesquisa,
    baseUrl,
  });

  const fetchStatusBatch = async (targetStatus: string, targetFiltrarPor?: string): Promise<{ items: any[]; error?: string }> => {
    const rawItems: any[] = [];
    let page = opts.pagina || 1;
    let hasMorePages = true;
    const maxPages = fetchAllPages ? (opts.maxPages || 30) : 1;
    let batchError: string | undefined = undefined;

    while (hasMorePages && page <= maxPages) {
      if (opts.signal?.aborted) {
        break;
      }

      const query = new URLSearchParams({
        acao: 'despesas',
        idCondominio: idCondominio || '',
        comStatus: targetStatus,
        comParcelas: '1',
        itensPorPagina: String(itensPorPagina),
        pagina: String(page),
      });

      if (targetFiltrarPor || opts.filtrarpor) {
        query.set('filtrarpor', targetFiltrarPor || opts.filtrarpor!);
      }
      if (dtInicioFormatted) query.set('dtInicio', dtInicioFormatted);
      if (dtFimFormatted) query.set('dtFim', dtFimFormatted);
      if (opts.pesquisa && opts.pesquisa.trim()) query.set('pesquisa', opts.pesquisa.trim());

      const url = `${baseUrl}?${query.toString()}`;

      try {
        let response = await fetch(url, {
          method: 'GET',
          signal: opts.signal,
          headers: {
            'Content-Type': 'application/json',
            apikey: DEFAULT_SUPABASE_ANON_KEY,
            Authorization: `Bearer ${accessToken || DEFAULT_SUPABASE_ANON_KEY}`,
          },
        });

        // Retry automático breve em caso de rate-limit transitório (HTTP 429)
        if (response.status === 429 && !opts.signal?.aborted) {
          await new Promise((resolve) => setTimeout(resolve, 650));
          if (!opts.signal?.aborted) {
            response = await fetch(url, {
              method: 'GET',
              signal: opts.signal,
              headers: {
                'Content-Type': 'application/json',
                apikey: DEFAULT_SUPABASE_ANON_KEY,
                Authorization: `Bearer ${accessToken || DEFAULT_SUPABASE_ANON_KEY}`,
              },
            });
          }
        }

        if (!response.ok) {
          const errorText = await response.text();
          batchError = `HTTP ${response.status}: ${errorText.slice(0, 100)}`;
          console.warn(`[Superlógica Despesas] Erro na resposta (${targetStatus}):`, batchError);
          break;
        }

        const data = await response.json();
        let pageItems: any[] = [];
        if (Array.isArray(data)) {
          pageItems = data;
        } else if (Array.isArray(data?.data)) {
          pageItems = data.data;
        } else if (Array.isArray(data?.despesas)) {
          pageItems = data.despesas;
        } else if (Array.isArray(data?.retorno)) {
          pageItems = data.retorno;
        } else if (data && typeof data === 'object') {
          const entries = Object.entries(data)
            .filter(([key, val]) => !['status', 'msg', 'total', 'success', 'pagina', 'itensPorPagina'].includes(key) && val && typeof val === 'object')
            .map(([, val]) => val);
          if (entries.length > 0) {
            pageItems = entries;
          } else if (data.id_despesa_des || data.id_parcela_pdes) {
            pageItems = [data];
          }
        }

        if (data && data.status && String(data.status).startsWith('4') && data.msg) {
          batchError = `Superlógica [${data.status}]: ${data.msg}`;
          console.warn(`[Superlógica Despesas] Mensagem API (${targetStatus}):`, batchError);
        }

        if (pageItems.length > 0) {
          rawItems.push(...pageItems);
          if (pageItems.length < itensPorPagina || !fetchAllPages) {
            hasMorePages = false;
          } else {
            page += 1;
          }
        } else {
          hasMorePages = false;
        }
      } catch (e: any) {
        if (e?.name === 'AbortError') break;
        batchError = e?.message || 'Falha de rede';
        break;
      }
    }

    return { items: rawItems, error: batchError };
  };

  try {
    const allApiItems: any[] = [];
    let fetchError: string | undefined = undefined;

    // 1. Fetch primary requested status
    const primaryResult = await fetchStatusBatch(comStatus);
    allApiItems.push(...primaryResult.items);
    if (primaryResult.error) fetchError = primaryResult.error;

    // 2. If user requested 'todas', also fetch 'liquidadas' to ensure complete coverage in case API requires explicit flag
    if (comStatus === 'todas' && !opts.skipLiquidatedFallback && !opts.signal?.aborted) {
      const parsedSoFar: DespesaItem[] = [];
      allApiItems.forEach((raw: any, idx: number) => {
        parsedSoFar.push(...parseApiDespesaRaw(raw, idCondominio, idx));
      });

      const hasLiquidated = parsedSoFar.some((d) => d.liquidada);
      if (!hasLiquidated) {
        console.log('[Superlógica Despesas] Nenhuma despesa liquidada encontrada em comStatus=todas. Buscando comStatus=liquidadas...');
        const liqResult = await fetchStatusBatch('liquidadas', opts.filtrarpor || 'liquidacao');
        if (liqResult.items.length > 0) {
          allApiItems.push(...liqResult.items);
        }
      }
    }

    if (allApiItems.length > 0) {
      const parsed: DespesaItem[] = [];
      allApiItems.forEach((raw: any, idx: number) => {
        const extracted = parseApiDespesaRaw(raw, idCondominio, idx);
        parsed.push(...extracted);
      });

      // Deduplicate items strictly by condominium + API parcel/expense ID
      const seen = new Set<string>();
      const list: DespesaItem[] = [];
      for (const item of parsed) {
        const condoKey = String(item.idCondominio || idCondominio).trim();
        const uniqueKey = `${condoKey}::${item.idParcela || item.idDespesa || item.id}`;
        if (!seen.has(uniqueKey)) {
          seen.add(uniqueKey);
          list.push(item);
        }
      }

      enrichSiblingParcelas(list);

      list.sort((a, b) => new Date(b.vencimento).getTime() - new Date(a.vencimento).getTime());

      const pendentesCount = list.filter((d) => !d.liquidada).length;
      const liquidadasCount = list.filter((d) => d.liquidada).length;
      console.log(`[Superlógica Despesas] Concluído com sucesso: ${list.length} despesas reais carregadas da API (${pendentesCount} a pagar, ${liquidadasCount} liquidadas).`);

      return { despesas: list, totalFound: list.length, error: fetchError };
    }

    return { despesas: [], totalFound: 0, error: fetchError };
  } catch (err: any) {
    console.error('[Superlógica Despesas] Erro inesperado:', err);
    return { despesas: [], totalFound: 0, error: err.message };
  }
}

/**
 * Busca todas as despesas de todos os meses/períodos para um condomínio específico
 * utilizando paginação em lotes paralelos controlados para resposta rápida na função "Buscar em tudo".
 */
export async function fetchAllDespesasCondominio(
  accessToken: string,
  idCondominio: string,
  options?: { maxPages?: number; batchSize?: number; pesquisa?: string; signal?: AbortSignal }
): Promise<{ despesas: DespesaItem[]; error?: string; aborted?: boolean; truncated?: boolean }> {
  if (!idCondominio || idCondominio === '-1' || idCondominio === '0') {
    return { despesas: [], error: 'Condomínio inválido para pesquisa em todos os meses.' };
  }

  const baseUrl = getEdgeFunctionUrl();
  const itensPorPagina = 50;
  const maxPages = options?.maxPages ?? 80;
  const batchSize = Math.max(1, Math.min(options?.batchSize ?? 4, 6));
  const signal = options?.signal;
  const nowYear = new Date().getFullYear();
  // A API Superlógica restringe a consulta ao mês atual quando dtInicio/dtFim não são enviados;
  // por isso informamos uma janela ampla (MM/DD/YYYY) cobrindo histórico passado e lançamentos futuros.
  const wideDtInicio = `01/01/${Math.min(2018, nowYear - 8)}`;
  const wideDtFim = `12/31/${Math.max(2035, nowYear + 8)}`;

  const extractItemsFromPayload = (data: any): any[] => {
    if (Array.isArray(data)) return data;
    if (Array.isArray(data?.data)) return data.data;
    if (Array.isArray(data?.despesas)) return data.despesas;
    if (Array.isArray(data?.retorno)) return data.retorno;
    if (data && typeof data === 'object') {
      const entries = Object.entries(data)
        .filter(
          ([key, val]) =>
            !['status', 'msg', 'total', 'success', 'pagina', 'itensPorPagina'].includes(key) &&
            val &&
            typeof val === 'object'
        )
        .map(([, val]) => val);
      if (entries.length > 0) return entries;
      if (data.id_despesa_des || data.id_parcela_pdes) return [data];
    }
    return [];
  };

  const fetchSinglePage = async (
    targetStatus: 'todas' | 'liquidadas',
    pageNum: number,
    pesquisaParam?: string
  ): Promise<{ items: any[]; error?: string; aborted?: boolean }> => {
    if (signal?.aborted) return { items: [], aborted: true };

    const query = new URLSearchParams({
      acao: 'despesas',
      idCondominio,
      comStatus: targetStatus,
      comParcelas: '1',
      filtrarpor: targetStatus === 'liquidadas' ? 'liquidacao' : 'vencimento',
      dtInicio: wideDtInicio,
      dtFim: wideDtFim,
      itensPorPagina: String(itensPorPagina),
      pagina: String(pageNum),
    });

    if (pesquisaParam && pesquisaParam.trim()) {
      query.set('pesquisa', pesquisaParam.trim());
    }

    try {
      const response = await fetch(`${baseUrl}?${query.toString()}`, {
        method: 'GET',
        signal,
        headers: getSuperlogicaHeaders(accessToken),
      });

      if (!response.ok) {
        const errorText = await response.text();
        return { items: [], error: `HTTP ${response.status}: ${errorText.slice(0, 120)}` };
      }

      const data = await response.json();
      let pageError: string | undefined;
      if (data && data.status && String(data.status).startsWith('4') && data.msg) {
        pageError = `Superlógica [${data.status}]: ${data.msg}`;
      }
      return { items: extractItemsFromPayload(data), error: pageError };
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        return { items: [], aborted: true };
      }
      return { items: [], error: err?.message || 'Falha de rede' };
    }
  };

  const fetchAllPagesForStatus = async (
    targetStatus: 'todas' | 'liquidadas',
    pesquisaParam?: string,
    pageLimit: number = maxPages
  ): Promise<{ items: any[]; error?: string; aborted?: boolean; reachedEnd: boolean }> => {
    const collected: any[] = [];
    let batchError: string | undefined;
    let nextPage = 1;
    let reachedEnd = false;

    while (nextPage <= pageLimit) {
      if (signal?.aborted) {
        return { items: collected, aborted: true, reachedEnd: false };
      }

      const pageNumbers: number[] = [];
      for (let i = 0; i < batchSize && nextPage + i <= pageLimit; i += 1) {
        pageNumbers.push(nextPage + i);
      }

      const results = await Promise.all(
        pageNumbers.map((p) => fetchSinglePage(targetStatus, p, pesquisaParam))
      );

      for (const res of results) {
        if (res.aborted) {
          return { items: collected, aborted: true, reachedEnd: false };
        }
        if (res.error && !batchError) {
          batchError = res.error;
        }
        if (res.items.length > 0) {
          collected.push(...res.items);
        }
        if (res.items.length < itensPorPagina) {
          reachedEnd = true;
        }
      }

      if (reachedEnd) break;
      nextPage += pageNumbers.length;
    }

    return { items: collected, error: batchError, reachedEnd };
  };

  try {
    const primary = await fetchAllPagesForStatus('todas');
    if (primary.aborted) {
      return { despesas: [], aborted: true };
    }

    const allRaw: any[] = [...primary.items];
    let finalError = primary.error;
    const truncated = !primary.reachedEnd;

    // Se o condomínio tiver mais lançamentos do que o limite de páginas e houver termo pesquisado,
    // faz uma busca complementar filtrada no servidor para garantir que nenhum mês fique de fora
    if (truncated && options?.pesquisa && options.pesquisa.trim() && !signal?.aborted) {
      const targeted = await fetchAllPagesForStatus('todas', options.pesquisa.trim(), 20);
      if (targeted.aborted) {
        return { despesas: [], aborted: true };
      }
      if (targeted.items.length > 0) {
        allRaw.push(...targeted.items);
      }
    }

    const parsedPrimary: DespesaItem[] = [];
    allRaw.forEach((raw, idx) => {
      parsedPrimary.push(...parseApiDespesaRaw(raw, idCondominio, idx));
    });

    const hasLiquidated = parsedPrimary.some((d) => d.liquidada);
    if (!hasLiquidated && !signal?.aborted) {
      const liq = await fetchAllPagesForStatus('liquidadas');
      if (liq.aborted) {
        return { despesas: [], aborted: true };
      }
      if (liq.items.length > 0) {
        allRaw.push(...liq.items);
      }
      if (liq.error && !finalError) {
        finalError = liq.error;
      }
    }

    const parsed: DespesaItem[] = [];
    allRaw.forEach((raw, idx) => {
      parsed.push(...parseApiDespesaRaw(raw, idCondominio, idx));
    });

    const seen = new Set<string>();
    const deduped: DespesaItem[] = [];
    for (const item of parsed) {
      const uniqueKey = item.idParcela || item.idDespesa || item.id;
      if (!seen.has(uniqueKey)) {
        seen.add(uniqueKey);
        deduped.push(item);
      }
    }

    enrichSiblingParcelas(deduped);

    deduped.sort((a, b) => {
      const ta = new Date(a.vencimento || 0).getTime();
      const tb = new Date(b.vencimento || 0).getTime();
      return (isNaN(tb) ? 0 : tb) - (isNaN(ta) ? 0 : ta);
    });

    return { despesas: deduped, error: finalError, truncated };
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      return { despesas: [], aborted: true };
    }
    return { despesas: [], error: err?.message || 'Erro ao pesquisar despesas em todos os meses.' };
  }
}

