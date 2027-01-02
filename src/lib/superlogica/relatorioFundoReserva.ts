import { getEdgeFunctionUrl } from '../supabase';
import { queuedSuperlogicaFetch as fetch } from '../superlogicaQueue';
import {
  CondominioItem,
  FundoReservaMatchMotivo,
  FundoReservaTipoResumo,
  FundoReservaDespesaResumo,
  FundoReservaCaixaItem,
  FundoReservaBancoInfo,
  ContaAuditoriaItem,
  FundoReservaCondominioResultado,
  RelatorioFundoReservaInvestigacaoResumo,
} from '../../types';
import {
  normalizeSearchText,
  sortCondominiosByClientCode,
  isTestCondominio888,
} from '../stringUtils';
import { getSuperlogicaHeaders } from './core';

export interface FetchFundoReservaInvestigacaoOptions {
  dataInicioIso: string; // YYYY-MM-DD
  dataFimIso: string; // YYYY-MM-DD
  condominiosList: CondominioItem[];
  incluirDetalhesCaixaEDespesas?: boolean; // true no modo 1 Condomínio para comparação completa
  concurrency?: number;
  signal?: AbortSignal;
  onProgress?: (processed: number, total: number, currentNome: string) => void;
  onCondominioReady?: (item: FundoReservaCondominioResultado) => void;
}

/**
 * Consulta investigativa real para Fundo de Reserva (sem cache, 100% API Superlógica).
 * - Sempre consulta cobranca/index (liquidadas por data de liquidação) avaliando Grupo 3, Grupo 3 + Texto e Conta 1.1.3*.
 * - Quando incluirDetalhesCaixaEDespesas = true (modo 1 condomínio), também consulta cobranca/index (data de crédito),
 *   despesas liquidadas (Grupo 3), contabancos/index e caixa (extrato bancário / rendimentos / transferências).
 */
export async function fetchRelatorioFundoReservaInvestigacao(
  accessToken: string,
  options: FetchFundoReservaInvestigacaoOptions
): Promise<RelatorioFundoReservaInvestigacaoResumo> {
  const startedAt = performance.now();
  const baseUrl = getEdgeFunctionUrl();
  const {
    dataInicioIso,
    dataFimIso,
    condominiosList,
    incluirDetalhesCaixaEDespesas = false,
    concurrency = 8,
    signal,
    onProgress,
    onCondominioReady,
  } = options;

  const isoToUs = (iso: string): string => {
    const [y, m, d] = String(iso || '').split('-');
    if (!y || !m || !d) return iso;
    return `${m.padStart(2, '0')}/${d.padStart(2, '0')}/${y}`;
  };

  const dtInicioUs = isoToUs(dataInicioIso);
  const dtFimUs = isoToUs(dataFimIso);
  const round2 = (n: number): number => Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;

  const normTxt = (v: any): string =>
    String(v ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();

  const parseSigned = (v: any): number => {
    if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
    if (v === null || v === undefined) return 0;
    const s = String(v).trim();
    if (!s) return 0;
    const clean = s.replace(/R\$/gi, '').replace(/\s+/g, '');
    if (clean.includes(',') && clean.includes('.')) {
      const lastComma = clean.lastIndexOf(',');
      const lastDot = clean.lastIndexOf('.');
      const num =
        lastComma > lastDot
          ? parseFloat(clean.replace(/\./g, '').replace(',', '.'))
          : parseFloat(clean.replace(/,/g, ''));
      return Number.isFinite(num) ? num : 0;
    }
    if (clean.includes(',')) {
      const num = parseFloat(clean.replace(',', '.'));
      return Number.isFinite(num) ? num : 0;
    }
    const num = parseFloat(clean);
    return Number.isFinite(num) ? num : 0;
  };

  const parseDateIso = (raw: any): string | null => {
    const s = String(raw || '').trim();
    if (!s) return null;
    const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
    const sl = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (sl) {
      const a = parseInt(sl[1], 10);
      const b = parseInt(sl[2], 10);
      const y = sl[3];
      if (a > 12) return `${y}-${String(b).padStart(2, '0')}-${String(a).padStart(2, '0')}`;
      if (b > 12) return `${y}-${String(a).padStart(2, '0')}-${String(b).padStart(2, '0')}`;
      return `${y}-${String(a).padStart(2, '0')}-${String(b).padStart(2, '0')}`;
    }
    return null;
  };

  const isDateInRange = (raw: any): boolean => {
    const iso = parseDateIso(raw);
    return Boolean(iso && iso >= dataInicioIso && iso <= dataFimIso);
  };

  const extractArr = (data: any): any[] => {
    if (!data) return [];
    if (Array.isArray(data)) return data;
    if (Array.isArray(data.data)) return data.data;
    if (Array.isArray(data.itens)) return data.itens;
    if (Array.isArray(data.cobrancas)) return data.cobrancas;
    if (Array.isArray(data.lancamentos)) return data.lancamentos;
    if (typeof data === 'object') {
      const vals = Object.values(data).filter((v) => v && typeof v === 'object' && !Array.isArray(v));
      if (vals.length > 0 && !data.status && !data.error) return vals;
    }
    return [];
  };

  const normalizeTipoLabel = (desc: string, complemento?: string): string => {
    let base = String(desc || '').replace(/\s+/g, ' ').trim();
    const comp = String(complemento || '').replace(/\s+/g, ' ').trim();
    base = base
      .replace(/\(\s*venc\.?\s*\d{1,2}\s*\/\s*\d{2,4}\s*\)/gi, '')
      .replace(/(?:[-–—]\s*)?(?:ref\.?|comp\.?)?\s*(?<![\d/])(?:0?[1-9]|1[0-2])\s*\/\s*20\d{2}\s*$/i, '')
      .replace(/\s+/g, ' ')
      .replace(/[-–—:]\s*$/, '')
      .trim();
    if (!base) base = String(desc || '').trim() || 'Sem descrição';
    if (
      comp &&
      normTxt(base) === 'fundo de reserva' &&
      !/^(?:0?[1-9]|1[0-2])\s*\/\s*20\d{2}$/.test(comp) &&
      !normTxt(base).includes(normTxt(comp))
    ) {
      const cleanComp = comp
        .replace(/\(\s*venc\.?\s*\d{1,2}\s*\/\s*\d{2,4}\s*\)/gi, '')
        .replace(/(?:[-–—]\s*)?(?:ref\.?|comp\.?)?\s*(?<![\d/])(?:0?[1-9]|1[0-2])\s*\/\s*20\d{2}\s*$/i, '')
        .trim();
      if (cleanComp.length >= 3 && cleanComp.length <= 60) {
        return `${base} — ${cleanComp}`;
      }
    }
    return base;
  };

  const matchesFundoReservaText = (txt: string): boolean => {
    const s = normTxt(txt);
    if (!s) return false;
    return (
      s.includes('fundo de reserva') ||
      s.includes('fundo reserva') ||
      s.includes('f. reserva') ||
      s.includes('f.reserva') ||
      s.includes('taxa de reserva') ||
      /\bfdr\b/.test(s)
    );
  };

  const matchesBancoFundoReserva = (txt: string): boolean => {
    const s = normTxt(txt);
    if (!s) return false;
    return (
      matchesFundoReservaText(s) ||
      /\(fr\b/.test(s) ||
      /\bfr\//.test(s) ||
      /\bfr\s*-/.test(s)
    );
  };

  const isConta113 = (conta: string): boolean => /^1\.1\.3(?:\.|$)/.test(String(conta || '').trim());

  const sleep = (ms: number) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException('Consulta cancelada.', 'AbortError'));
        return;
      }
      const timer = setTimeout(() => resolve(), ms);
      signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(new DOMException('Consulta cancelada.', 'AbortError'));
        },
        { once: true }
      );
    });

  const fetchJsonWithRetry = async (
    url: string
  ): Promise<{ ok: boolean; status: number; data: any; retries: number; error?: string; errorDetail?: string }> => {
    const maxRetries = 3;
    let retries = 0;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (signal?.aborted) {
        throw new DOMException('Consulta cancelada.', 'AbortError');
      }
      try {
        const res = await fetch(url, {
          method: 'GET',
          headers: getSuperlogicaHeaders(accessToken),
          signal,
        });
        if ((res.status === 429 || res.status >= 500) && attempt < maxRetries) {
          retries++;
          const waitMs = Math.min(2500, 400 * Math.pow(2, attempt) + Math.floor(Math.random() * 200));
          await sleep(waitMs);
          continue;
        }
        const txt = await res.text();
        if (!res.ok) {
          return {
            ok: false,
            status: res.status,
            data: null,
            retries,
            error: `HTTP ${res.status}`,
            errorDetail: txt.slice(0, 400),
          };
        }
        try {
          return { ok: true, status: res.status, data: JSON.parse(txt), retries };
        } catch {
          return { ok: true, status: res.status, data: null, retries };
        }
      } catch (e: any) {
        if (e?.name === 'AbortError' || signal?.aborted) {
          throw e;
        }
        if (attempt < maxRetries) {
          retries++;
          const waitMs = Math.min(2500, 400 * Math.pow(2, attempt) + Math.floor(Math.random() * 200));
          await sleep(waitMs);
          continue;
        }
        return {
          ok: false,
          status: 0,
          data: null,
          retries,
          error: e?.message || 'Erro de rede',
          errorDetail: e?.message || 'Erro de rede',
        };
      }
    }
    return { ok: false, status: 0, data: null, retries, error: 'Falha após retentativas' };
  };

  const extractCobrancaLinhas = (item: any) => {
    const vlLiq = Math.abs(parseSigned(item.vl_liquidado_recb ?? item.vl_total_recb ?? item.vl_emitido_recb ?? 0));
    const receitaApropriacao = item.receita_apropriacao || item.RECEITA_APROPRIACAO || [];
    const composicoes =
      item.COMPOSICAO ||
      item.composicao ||
      item.COMPOSICOES ||
      item.composicoes ||
      item.ITENS_COMPOSICAO ||
      item.itens_composicao ||
      item.ar_composicao ||
      [];

    const linhas: Array<{
      conta: string;
      desc: string;
      complemento: string;
      idGs: string;
      nomeGs: string;
      valor: number;
      origemEstrutura: 'receita_apropriacao' | 'composicoes' | 'cobranca_raiz';
    }> = [];

    if (Array.isArray(receitaApropriacao) && receitaApropriacao.length > 0) {
      for (const ap of receitaApropriacao) {
        const val = parseSigned(ap.total_receita ?? ap.TOTAL_RECEITA ?? ap.vl_total ?? ap.vl_valor ?? ap.vl_valor_rec ?? 0);
        if (Math.abs(val) < 0.001) continue;
        linhas.push({
          conta: String(ap.st_conta_cont || ap.ST_CONTA_CONT || '').trim(),
          desc: String(ap.st_descricao_cont || ap.ST_DESCRICAO_CONT || ap.st_descricao_rec || ap.descricao || '').trim(),
          complemento: String(ap.st_complemento_rec || ap.ST_COMPLEMENTO_REC || ap.st_complemento_comp || '').trim(),
          idGs: String(ap.id_gruposaldo_gs ?? ap.ID_GRUPOSALDO_GS ?? '').trim(),
          nomeGs: String(ap.st_nomegruposaldo_gs ?? ap.ST_NOMEGRUPOSALDO_GS ?? ap.st_grupo_saldo ?? '').trim(),
          valor: val,
          origemEstrutura: 'receita_apropriacao',
        });
      }
    } else if (Array.isArray(composicoes) && composicoes.length > 0) {
      for (const comp of composicoes) {
        const val = parseSigned(
          comp.VL_LIQUIDADO_COMP ??
            comp.vl_liquidado_comp ??
            comp.VL_VALOR_COMP ??
            comp.vl_valor_comp ??
            comp.VL_TOTAL_COMP ??
            comp.vl_total_comp ??
            comp.VL_VALOR ??
            comp.vl_valor ??
            comp.total_receita ??
            0
        );
        if (Math.abs(val) < 0.001) continue;
        linhas.push({
          conta: String(comp.st_conta_cont || comp.ST_CONTA_CONT || '').trim(),
          desc: String(
            comp.st_descricao_cont ||
              comp.ST_DESCRICAO_CONT ||
              comp.st_descricao_comp ||
              comp.ST_DESCRICAO_COMP ||
              comp.st_nome_plc ||
              comp.descricao ||
              ''
          ).trim(),
          complemento: String(comp.st_complemento_comp || comp.ST_COMPLEMENTO_COMP || comp.st_complemento_rec || '').trim(),
          idGs: String(comp.id_gruposaldo_gs ?? comp.ID_GRUPOSALDO_GS ?? '').trim(),
          nomeGs: String(
            comp.st_nomegruposaldo_gs ?? comp.ST_NOMEGRUPOSALDO_GS ?? comp.st_grupo_saldo ?? comp.nm_grupo_saldo ?? ''
          ).trim(),
          valor: val,
          origemEstrutura: 'composicoes',
        });
      }
    } else if (vlLiq > 0) {
      const mainDesc = `${item.st_label_recb || ''} ${item.st_observacao_recb || ''} ${item.nm_taxa_recb || ''} ${item.st_descricao_recb || ''}`.trim();
      linhas.push({
        conta: String(item.st_conta_cont || '').trim(),
        desc: mainDesc || 'Cobrança',
        complemento: '',
        idGs: String(item.id_gruposaldo_gs ?? '').trim(),
        nomeGs: String(item.st_nomegruposaldo_gs ?? '').trim(),
        valor: vlLiq,
        origemEstrutura: 'cobranca_raiz',
      });
    }

    return linhas;
  };

  const processCondo = async (cond: CondominioItem): Promise<FundoReservaCondominioResultado> => {
    const idCond = String(cond.id).trim();
    const MAX_PAGES = 25;
    const REQ_PAGE_SIZE = 50;
    let pagesFetched = 0;
    let retries = 0;

    const fetchCobrancasPorFiltro = async (filtrarpor: 'liquidacao' | 'credito') => {
      const cobrancaById = new Map<string, any>();
      const queryBase =
        `acao=cobranca/index&idCondominio=${encodeURIComponent(idCond)}` +
        `&status=liquidadas&filtrarpor=${filtrarpor}` +
        `&comDadosDasContasEReceitas=1&comComposicoes=1&apenasColunasPrincipais=0` +
        `&dtInicio=${encodeURIComponent(dtInicioUs)}&dtFim=${encodeURIComponent(dtFimUs)}`;

      let lastStatus = 200;
      for (let page = 1; page <= MAX_PAGES; page++) {
        const r = await fetchJsonWithRetry(`${baseUrl}?${queryBase}&itensPorPagina=${REQ_PAGE_SIZE}&pagina=${page}`);
        pagesFetched++;
        retries += r.retries;
        lastStatus = r.status;
        if (!r.ok) {
          return {
            cobrancaById,
            httpStatus: r.status,
            error: r.error || `HTTP ${r.status}`,
            errorDetail: r.errorDetail,
          };
        }
        const list = extractArr(r.data);
        if (list.length === 0) break;

        let added = 0;
        for (const item of list) {
          const recbId = String(
            item.id_recebimento_recb ??
              item.ID_RECEBIMENTO_RECB ??
              item.st_documento_recb ??
              `${item.id_unidade_uni || ''}_${item.dt_vencimento_recb || ''}_${item.vl_liquidado_recb || ''}_${page}_${added}`
          );
          if (!cobrancaById.has(recbId)) {
            cobrancaById.set(recbId, item);
            added++;
          }
        }
        if (list.length < REQ_PAGE_SIZE || added === 0) break;
      }

      return {
        cobrancaById,
        httpStatus: lastStatus,
        error: undefined as string | undefined,
        errorDetail: undefined as string | undefined,
      };
    };

    const fetched = await fetchCobrancasPorFiltro('liquidacao');

    const tiposMap = new Map<string, FundoReservaTipoResumo>();
    const todasMap = new Map<string, ContaAuditoriaItem>();
    let totalGrupoSaldo3 = 0;
    let totalGrupo3OuTexto = 0;
    let totalConta113 = 0;
    let cobrancasNoPeriodo = 0;

    if (!fetched.error) {
      for (const item of fetched.cobrancaById.values()) {
        if (item.dt_cancelamento_recb && String(item.dt_cancelamento_recb).trim() !== '') continue;
        const dtRef = item.dt_liquidacao_recb || item.dt_recebimento_recb || item.dt_baixa_recb || '';
        if (!dtRef || !isDateInRange(dtRef)) continue;
        cobrancasNoPeriodo++;

        const linhas = extractCobrancaLinhas(item);
        for (const linha of linhas) {
          const val = round2(linha.valor);
          const isGs3 = linha.idGs === '3';
          const isNomeGsFr = Boolean(linha.nomeGs && matchesFundoReservaText(linha.nomeGs));
          const isContaFr = isConta113(linha.conta);
          const isTextoFr = matchesFundoReservaText(`${linha.desc} ${linha.complemento}`);

          if (isGs3) {
            totalGrupoSaldo3 = round2(totalGrupoSaldo3 + val);
          }
          if (isContaFr) {
            totalConta113 = round2(totalConta113 + val);
          }

          let matchMotivo: FundoReservaMatchMotivo | undefined;
          if (isGs3) {
            matchMotivo = 'id_gruposaldo_3';
          } else if (isNomeGsFr) {
            matchMotivo = 'nome_grupo_fundo_reserva';
          } else if (isContaFr) {
            matchMotivo = 'conta_1_1_3';
          } else if (isTextoFr) {
            matchMotivo = 'texto_fallback';
          }

          if (matchMotivo) {
            totalGrupo3OuTexto = round2(totalGrupo3OuTexto + val);
          }

          const classificacao: ContaAuditoriaItem['classificacao'] = matchMotivo
            ? 'fundo_reserva'
            : linha.idGs === '2'
            ? 'taxa_extra'
            : linha.idGs === '1'
            ? 'ordinario'
            : 'outro';

          const auditKey = `${linha.conta}::${normTxt(linha.desc)}::${linha.idGs}::${linha.origemEstrutura}`;
          const existingAudit = todasMap.get(auditKey) || {
            conta: linha.conta || '-',
            descricao: linha.desc || '-',
            complemento: linha.complemento || undefined,
            idGrupoSaldo: linha.idGs || '-',
            grupoSaldoNome:
              linha.nomeGs ||
              (linha.idGs === '3'
                ? 'Fundo de Reserva'
                : linha.idGs === '2'
                ? 'Extraordinário'
                : linha.idGs === '1'
                ? 'Ordinário'
                : '-'),
            origemEstrutura: linha.origemEstrutura,
            classificacao,
            valor: 0,
            quantidade: 0,
          };
          existingAudit.valor = round2(existingAudit.valor + val);
          existingAudit.quantidade += 1;
          todasMap.set(auditKey, existingAudit);

          if (matchMotivo) {
            const tipoLabel = normalizeTipoLabel(linha.desc, linha.complemento);
            const tipoKey = `${linha.conta}::${normTxt(tipoLabel)}::${matchMotivo}`;
            const existingTipo = tiposMap.get(tipoKey) || {
              tipo: tipoLabel,
              conta: linha.conta || '-',
              descricoesOriginais: [],
              idGrupoSaldo: linha.idGs || '',
              grupoSaldoNome: linha.nomeGs || (linha.idGs === '3' ? 'Fundo de Reserva' : ''),
              matchMotivo,
              valor: 0,
              quantidade: 0,
            };
            existingTipo.valor = round2(existingTipo.valor + val);
            existingTipo.quantidade += 1;
            if (linha.desc && !existingTipo.descricoesOriginais.includes(linha.desc)) {
              existingTipo.descricoesOriginais.push(linha.desc);
            }
            tiposMap.set(tipoKey, existingTipo);
          }
        }
      }
    }

    const baseResult: FundoReservaCondominioResultado = {
      idCondominio: idCond,
      condominioNome: cond.nome,
      cnpj: cond.cnpj,
      isCondominioTeste888: isTestCondominio888(cond),
      totalGrupoSaldo3,
      totalGrupo3OuTexto,
      totalConta113,
      tiposFundoReserva: Array.from(tiposMap.values()).sort((a, b) => Math.abs(b.valor) - Math.abs(a.valor)),
      todasContas: Array.from(todasMap.values()).sort((a, b) => Math.abs(b.valor) - Math.abs(a.valor)),
      cobrancasBrutas: fetched.cobrancaById.size,
      cobrancasNoPeriodo,
      pagesFetched,
      retries,
      httpStatus: fetched.httpStatus,
      erro: fetched.error,
      erroDetalhe: fetched.errorDetail,
    };

    if (!incluirDetalhesCaixaEDespesas || fetched.error) {
      return baseResult;
    }

    // Investigações complementares reais (somente no modo 1 Condomínio):
    // 1) Cobranças por Data de Crédito
    // 2) Despesas Liquidadas (Grupo 3)
    // 3) Contas Bancárias + Caixa / Extrato (para rendimentos, transferências e conta bancária FR)
    const [creditoRes, despesasRes, bancosRes, caixaRes] = await Promise.all([
      fetchCobrancasPorFiltro('credito').catch(() => null),
      (async () => {
        const seenDesp = new Set<string>();
        const allDesp: any[] = [];
        const queryBase =
          `acao=despesas&idCondominio=${encodeURIComponent(idCond)}` +
          `&comStatus=liquidadas&filtrarpor=liquidacao` +
          `&dtInicio=${encodeURIComponent(dtInicioUs)}&dtFim=${encodeURIComponent(dtFimUs)}`;

        for (let page = 1; page <= 10; page++) {
          const r = await fetchJsonWithRetry(`${baseUrl}?${queryBase}&itensPorPagina=50&pagina=${page}`);
          pagesFetched++;
          retries += r.retries;
          if (!r.ok) break;
          const list = extractArr(r.data);
          if (list.length === 0) break;
          let added = 0;
          for (const d of list) {
            const k = String(d.id_pagamentodespesa_pdes ?? d.id_despesa_des ?? d.id ?? `${page}_${added}`);
            if (!seenDesp.has(k)) {
              seenDesp.add(k);
              allDesp.push(d);
              added++;
            }
          }
          if (list.length < 50 || added === 0) break;
        }
        return allDesp;
      })().catch(() => [] as any[]),
      fetchJsonWithRetry(`${baseUrl}?acao=contabancos/index&idCondominio=${encodeURIComponent(idCond)}`).catch(() => null),
      fetchJsonWithRetry(
        `${baseUrl}?acao=caixa&idCondominio=${encodeURIComponent(idCond)}` +
          `&dtInicio=${encodeURIComponent(dtInicioUs)}&dtFim=${encodeURIComponent(dtFimUs)}` +
          `&tipoFiltroData=periodo&semSaldoInicial=0`
      ).catch(() => null),
    ]);

    // Processar Cobranças por Data de Crédito
    if (creditoRes && !creditoRes.error) {
      let totalGs3Cred = 0;
      let totalGs3TxtCred = 0;
      let countCred = 0;
      for (const item of creditoRes.cobrancaById.values()) {
        if (item.dt_cancelamento_recb && String(item.dt_cancelamento_recb).trim() !== '') continue;
        const dtCred = item.dt_credito_recb || item.dt_liquidacao_recb || item.dt_recebimento_recb || '';
        if (dtCred && !isDateInRange(dtCred)) continue;
        countCred++;
        const linhas = extractCobrancaLinhas(item);
        for (const l of linhas) {
          const val = round2(l.valor);
          if (l.idGs === '3') {
            totalGs3Cred = round2(totalGs3Cred + val);
          }
          if (
            l.idGs === '3' ||
            matchesFundoReservaText(l.nomeGs) ||
            isConta113(l.conta) ||
            matchesFundoReservaText(`${l.desc} ${l.complemento}`)
          ) {
            totalGs3TxtCred = round2(totalGs3TxtCred + val);
          }
        }
      }
      baseResult.totalGrupoSaldo3Credito = totalGs3Cred;
      baseResult.totalGrupo3OuTextoCredito = totalGs3TxtCred;
      baseResult.cobrancasCreditoNoPeriodo = countCred;
    }

    // Processar Despesas Liquidadas
    const despFrMap = new Map<string, FundoReservaDespesaResumo>();
    const despTodasMap = new Map<string, FundoReservaDespesaResumo>();
    let totalDespesasGrupo3 = 0;

    for (const d of despesasRes) {
      const parcelas =
        Array.isArray(d.despesa_parcela) && d.despesa_parcela.length > 0 ? d.despesa_parcela : [d];
      for (const p of parcelas) {
        const dtRef =
          p.dt_liquidacao_pdes || d.dt_liquidacao_pdes || p.dt_pagamento_pdes || d.dt_liquidacao_des || '';
        if (dtRef && !isDateInRange(dtRef)) continue;

        const valorFinal = Math.abs(
          parseSigned(
            p.vl_valor_pdes ??
              d.vl_valor_pdes ??
              p.vl_liquidado_pdes ??
              d.vl_liquidado_pdes ??
              p.vl_total_des ??
              d.vl_total_des ??
              d.vl_valor_des ??
              0
          )
        );
        const rawAproSource = p.apropriacao ?? d.apropriacao ?? p.APROPRIACAO ?? d.APROPRIACAO;
        const aprops: any[] = Array.isArray(rawAproSource)
          ? rawAproSource
          : rawAproSource && typeof rawAproSource === 'object'
          ? Object.values(rawAproSource).filter((a) => a && typeof a === 'object')
          : [];

        const pushDesp = (conta: string, desc: string, idGs: string, nomeGs: string, val: number) => {
          if (val <= 0) return;
          const k = `${conta}::${normTxt(desc)}::${idGs}`;
          const prev = despTodasMap.get(k) || {
            conta: conta || '-',
            descricao: desc || '-',
            idGrupoSaldo: idGs || '-',
            grupoSaldoNome: nomeGs || (idGs === '3' ? 'Fundo de Reserva' : idGs === '2' ? 'Extraordinário' : idGs === '1' ? 'Ordinário' : '-'),
            valor: 0,
            quantidade: 0,
          };
          prev.valor = round2(prev.valor + val);
          prev.quantidade += 1;
          despTodasMap.set(k, prev);

          if (idGs === '3' || matchesFundoReservaText(nomeGs) || matchesFundoReservaText(desc)) {
            totalDespesasGrupo3 = round2(totalDespesasGrupo3 + val);
            const prevFr = despFrMap.get(k) || { ...prev, valor: 0, quantidade: 0 };
            prevFr.valor = round2(prevFr.valor + val);
            prevFr.quantidade += 1;
            despFrMap.set(k, prevFr);
          }
        };

        if (aprops.length > 0) {
          for (const ap of aprops) {
            const conta = String(ap.st_conta_cont || ap.ST_CONTA_CONT || '').trim();
            const desc = String(ap.st_descricao_cont || ap.ST_DESCRICAO_CONT || ap.st_complemento_apro || '').trim();
            const idGs = String(ap.id_gruposaldo_gs ?? ap.ID_GRUPOSALDO_GS ?? '').trim();
            const nomeGs = String(ap.st_nomegruposaldo_gs ?? ap.ST_NOMEGRUPOSALDO_GS ?? '').trim();
            const especial = String(ap.fl_especial_apro ?? ap.FL_ESPECIAL_APRO ?? '0') === '1';
            const rawVal = parseSigned(ap.vl_valor_apro ?? ap.VL_VALOR_APRO ?? ap.vl_valor ?? 0);
            let valPago = 0;
            if (!especial && Math.abs(rawVal) <= 1.0001 && valorFinal > 0) {
              const prop = Math.abs(rawVal) > 0 ? Math.abs(rawVal) : 1 / aprops.length;
              valPago = round2(prop * valorFinal);
            } else if (!especial && Math.abs(rawVal) > 0) {
              valPago = round2(Math.abs(rawVal));
            }
            pushDesp(conta, desc, idGs, nomeGs, valPago);
          }
        } else if (valorFinal > 0) {
          pushDesp(
            String(d.st_conta_cont || '').trim(),
            String(d.st_descricao_cont || d.st_complemento_des || '').trim(),
            String(d.id_gruposaldo_gs ?? '').trim(),
            String(d.st_nomegruposaldo_gs ?? '').trim(),
            round2(valorFinal)
          );
        }
      }
    }

    baseResult.totalDespesasGrupo3 = totalDespesasGrupo3;
    baseResult.saldoLiquidoGrupo3 = round2(totalGrupoSaldo3 - totalDespesasGrupo3);
    baseResult.despesasGrupo3 = Array.from(despFrMap.values()).sort((a, b) => b.valor - a.valor);
    baseResult.todasDespesasContas = Array.from(despTodasMap.values()).sort((a, b) => b.valor - a.valor);

    // Processar Contas Bancárias
    const bancosList: FundoReservaBancoInfo[] = [];
    const bancosById = new Map<string, FundoReservaBancoInfo>();
    if (bancosRes && bancosRes.ok && bancosRes.data) {
      pagesFetched++;
      retries += bancosRes.retries;
      const arr = extractArr(bancosRes.data);
      for (const b of arr) {
        const id = String(b.id_contabanco_cb ?? b.ID_CONTABANCO_CB ?? b.id ?? '').trim();
        const descricao = String(b.st_descricao_cb ?? b.ST_DESCRICAO_CB ?? b.descricao ?? '').trim();
        const banco = String(b.st_banco_cb ?? b.st_nome_ban ?? b.banco ?? '').trim();
        const conta = String(b.st_conta_cb ?? b.conta ?? '').trim();
        if (!id && !descricao) continue;
        const info: FundoReservaBancoInfo = {
          id,
          descricao,
          banco,
          conta,
          isContaFR: matchesBancoFundoReserva(descricao),
        };
        bancosList.push(info);
        if (id) bancosById.set(id, info);
      }
    }
    baseResult.contasBancarias = bancosList;

    // Processar Caixa / Extrato
    if (caixaRes && caixaRes.ok && caixaRes.data) {
      pagesFetched++;
      retries += caixaRes.retries;
      const rawCaixa = extractArr(caixaRes.data);
      const caixaItems: FundoReservaCaixaItem[] = [];
      let caixaCreditosFR = 0;
      let caixaDebitosFR = 0;
      let caixaCreditosBancoFR = 0;
      let caixaDebitosBancoFR = 0;

      for (const c of rawCaixa) {
        const dt = String(c.dt_data_mov ?? c.dt_credito_mov ?? c.dt_liquidacao_mov ?? c.data ?? '').trim();
        if (dt && !isDateInRange(dt)) continue;

        const idCb = String(c.id_contabanco_cb ?? c.ID_CONTABANCO_CB ?? '').trim();
        const bancoInfo = idCb ? bancosById.get(idCb) : undefined;
        const nomeCb =
          bancoInfo?.descricao || String(c.st_descricao_cb ?? c.st_contabanco_cb ?? '').trim() || '-';
        const conta = String(c.st_conta_cont ?? c.ST_CONTA_CONT ?? '').trim();
        const desc = String(c.st_descricao_cont ?? c.ST_DESCRICAO_CONT ?? c.st_historico_mov ?? '').trim();
        const hist = String(c.st_historico_mov ?? c.st_complemento_mov ?? c.st_observacao_mov ?? '').trim();
        const idGs = String(c.id_gruposaldo_gs ?? c.ID_GRUPOSALDO_GS ?? '').trim();

        const rawVal = parseSigned(c.vl_valor_mov ?? c.vl_credito_mov ?? c.vl_debito_mov ?? c.valor ?? 0);
        const isDebito =
          rawVal < 0 ||
          String(c.fl_natureza_mov ?? c.tipo ?? '').toLowerCase() === 'd' ||
          String(c.fl_natureza_mov ?? '').toLowerCase() === 'debito';
        const absVal = round2(Math.abs(rawVal));
        if (absVal < 0.001) continue;

        const isBancoFR = Boolean(bancoInfo?.isContaFR || matchesBancoFundoReserva(nomeCb));
        const isTxtFR = matchesFundoReservaText(`${desc} ${hist}`) || isConta113(conta);
        const isGs3 = idGs === '3';

        if (isBancoFR) {
          if (isDebito) caixaDebitosBancoFR = round2(caixaDebitosBancoFR + absVal);
          else caixaCreditosBancoFR = round2(caixaCreditosBancoFR + absVal);
        }
        if (isGs3 || isTxtFR) {
          if (isDebito) caixaDebitosFR = round2(caixaDebitosFR + absVal);
          else caixaCreditosFR = round2(caixaCreditosFR + absVal);
        }

        if (isBancoFR || isTxtFR || isGs3) {
          caixaItems.push({
            data: dt || '-',
            idContaBancaria: idCb || '-',
            nomeContaBancaria: nomeCb,
            conta: conta || '-',
            descricao: desc || '-',
            historico: hist || '-',
            idGrupoSaldo: idGs || '-',
            valor: absVal,
            tipo: isDebito ? 'debito' : 'credito',
            isContaBancariaFR: isBancoFR,
            isTextoFR: isTxtFR,
            isGrupo3: isGs3,
          });
        }
      }

      baseResult.caixaCreditosFR = caixaCreditosFR;
      baseResult.caixaDebitosFR = caixaDebitosFR;
      baseResult.caixaSaldoFR = round2(caixaCreditosFR - caixaDebitosFR);
      baseResult.caixaCreditosBancoFR = caixaCreditosBancoFR;
      baseResult.caixaDebitosBancoFR = caixaDebitosBancoFR;
      baseResult.caixaSaldoBancoFR = round2(caixaCreditosBancoFR - caixaDebitosBancoFR);
      baseResult.caixaTotalLancamentos = rawCaixa.length;
      baseResult.caixaLancamentos = caixaItems;
    }

    baseResult.pagesFetched = pagesFetched;
    baseResult.retries = retries;
    return baseResult;
  };

  const results: FundoReservaCondominioResultado[] = [];
  const totalConds = condominiosList.length;
  let processed = 0;

  const workerCount = Math.max(1, Math.min(concurrency, totalConds));
  let cursor = 0;

  const worker = async () => {
    while (true) {
      if (signal?.aborted) {
        throw new DOMException('Consulta cancelada.', 'AbortError');
      }
      const idx = cursor++;
      if (idx >= totalConds) break;
      const cond = condominiosList[idx];
      const item = await processCondo(cond);
      results.push(item);
      processed++;
      onCondominioReady?.(item);
      onProgress?.(Math.min(processed, totalConds), totalConds, item.condominioNome);
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  results.sort((a, b) => a.condominioNome.localeCompare(b.condominioNome, 'pt-BR', { numeric: true }));

  const totalGrupoSaldo3Geral = round2(results.reduce((acc, c) => acc + c.totalGrupoSaldo3, 0));
  const totalGrupo3OuTextoGeral = round2(results.reduce((acc, c) => acc + c.totalGrupo3OuTexto, 0));
  const totalConta113Geral = round2(results.reduce((acc, c) => acc + c.totalConta113, 0));
  const totalPagesFetched = results.reduce((acc, c) => acc + c.pagesFetched, 0);
  const totalRetries = results.reduce((acc, c) => acc + c.retries, 0);
  const condominiosComErro = results
    .filter((r) => Boolean(r.erro))
    .map((r) => ({
      idCondominio: r.idCondominio,
      condominioNome: r.condominioNome,
      httpStatus: r.httpStatus,
      erro: r.erro || 'Erro',
      erroDetalhe: r.erroDetalhe,
    }));

  return {
    items: results,
    totalGrupoSaldo3Geral,
    totalGrupo3OuTextoGeral,
    totalConta113Geral,
    totalCondominios: results.length,
    elapsedMs: Math.round(performance.now() - startedAt),
    totalPagesFetched,
    totalRetries,
    condominiosComErro,
  };
}

// ============================================================================
// RELATÓRIO OFICIAL DE FUNDO DE RESERVA (PRODUÇÃO — GRUPO DE SALDO 3)
// Fonte validada: cobranca/index (status=liquidadas&filtrarpor=liquidacao)
// filtrando estritamente id_gruposaldo_gs = 3, com suporte a lote na Edge
// Function (relatorio_fundo_reserva_lote) e fallback automático para worker pool.
// ============================================================================
export interface FetchRelatorioFundoReservaOficialOptions {
  dataInicioIso: string;
  dataFimIso: string;
  condominiosList: CondominioItem[];
  concurrency?: number;
  preferEdgeBatch?: boolean;
  signal?: AbortSignal;
  onCondominioReady?: (item: FundoReservaCondominioResultado) => void;
  onProgress?: (processed: number, total: number, currentNome: string) => void;
}

export async function fetchRelatorioFundoReservaOficial(
  accessToken: string,
  options: FetchRelatorioFundoReservaOficialOptions
): Promise<RelatorioFundoReservaInvestigacaoResumo> {
  const {
    dataInicioIso,
    dataFimIso,
    condominiosList,
    concurrency = 10,
    preferEdgeBatch = true,
    signal,
    onCondominioReady,
    onProgress,
  } = options;

  const startedAt = performance.now();
  const baseUrl = getEdgeFunctionUrl();
  const [sy, sm, sd] = dataInicioIso.split('-');
  const [ey, em, ed] = dataFimIso.split('-');
  const dtInicioUs = `${sm}/${sd}/${sy}`;
  const dtFimUs = `${em}/${ed}/${ey}`;

  const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
  const normTxt = (t: any) =>
    String(t || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();

  const parseSigned = (v: any): number => {
    if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
    const s = String(v ?? '').trim();
    if (!s) return 0;
    const clean = s.replace(/R\$/gi, '').replace(/\s+/g, '');
    if (clean.includes(',') && clean.includes('.')) {
      const num = parseFloat(clean.replace(/\./g, '').replace(',', '.'));
      return Number.isFinite(num) ? num : 0;
    }
    if (clean.includes(',')) {
      const num = parseFloat(clean.replace(',', '.'));
      return Number.isFinite(num) ? num : 0;
    }
    const num = parseFloat(clean);
    return Number.isFinite(num) ? num : 0;
  };

  const parseDateIso = (raw: any): string | null => {
    const s = String(raw || '').trim();
    if (!s) return null;
    const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
    const sl = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (sl) {
      const a = parseInt(sl[1], 10);
      const b = parseInt(sl[2], 10);
      const y = sl[3];
      if (a > 12) return `${y}-${String(b).padStart(2, '0')}-${String(a).padStart(2, '0')}`;
      if (b > 12) return `${y}-${String(a).padStart(2, '0')}-${String(b).padStart(2, '0')}`;
      return `${y}-${String(a).padStart(2, '0')}-${String(b).padStart(2, '0')}`;
    }
    return null;
  };

  const isDateInRange = (raw: any): boolean => {
    const iso = parseDateIso(raw);
    return Boolean(iso && iso >= dataInicioIso && iso <= dataFimIso);
  };

  const extractArr = (data: any): any[] => {
    if (!data) return [];
    if (Array.isArray(data)) return data;
    if (Array.isArray(data.data)) return data.data;
    if (Array.isArray(data.itens)) return data.itens;
    if (Array.isArray(data.cobrancas)) return data.cobrancas;
    if (typeof data === 'object') {
      const vals = Object.values(data).filter((v) => v && typeof v === 'object' && !Array.isArray(v));
      if (vals.length > 0 && !data.status && !data.error) return vals;
    }
    return [];
  };

  const extractMesVencimento = (item: any, desc?: string): string => {
    const rawVenc =
      item?.dt_vencimento_recb ||
      item?.DT_VENCIMENTO_RECB ||
      item?.dt_venc_recb ||
      item?.dt_competencia_recb ||
      '';
    const iso = parseDateIso(rawVenc);
    if (iso) {
      const [yyyy, mm] = iso.split('-');
      if (yyyy && mm) return `${mm}/${yyyy}`;
    }
    const m = String(desc || '').match(/(?<![\d/])(0?[1-9]|1[0-2])\s*\/\s*(20\d{2})/);
    return m ? `${String(m[1]).padStart(2, '0')}/${m[2]}` : '';
  };

  const mesVencToSortKey = (mesVenc?: string): string => {
    const m = String(mesVenc || '').match(/^(\d{2})\/(\d{4})$/);
    return m ? `${m[2]}-${m[1]}` : '0000-00';
  };

  const normalizeTipoLabel = (desc: string): string => {
    const base = String(desc || '')
      .replace(/\s+/g, ' ')
      .replace(/\(\s*venc\.?\s*\d{1,2}\s*\/\s*\d{2,4}\s*\)/gi, '')
      .replace(/(?:[-–—]\s*)?(?:ref\.?|comp\.?)?\s*(?<![\d/])(?:0?[1-9]|1[0-2])\s*\/\s*20\d{2}\s*$/i, '')
      .replace(/[-–—:]\s*$/, '')
      .trim();
    return base || 'Fundo de Reserva';
  };

  const fetchJsonWithRetry = async (
    url: string,
    maxRetries = 2
  ): Promise<{ ok: boolean; status: number; data: any; retries: number; error?: string; errorDetail?: string }> => {
    let attempt = 0;
    let retries = 0;
    while (true) {
      if (signal?.aborted) {
        throw new DOMException('Consulta cancelada.', 'AbortError');
      }
      try {
        const res = await fetch(url, {
          method: 'GET',
          headers: getSuperlogicaHeaders(accessToken),
          signal,
        });
        const status = res.status;
        const txt = await res.text();
        if ((status === 429 || status >= 500) && attempt < maxRetries) {
          attempt++;
          retries++;
          const waitMs = Math.min(2500, 350 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 200));
          await new Promise((r) => setTimeout(r, waitMs));
          continue;
        }
        let parsed: any = null;
        try {
          parsed = JSON.parse(txt);
        } catch {
          parsed = txt;
        }
        if (!res.ok) {
          return {
            ok: false,
            status,
            data: parsed,
            retries,
            error: typeof parsed === 'object' && parsed?.error ? String(parsed.error) : `HTTP ${status}`,
            errorDetail: txt.slice(0, 220),
          };
        }
        return { ok: true, status, data: parsed, retries };
      } catch (err: any) {
        if (err?.name === 'AbortError' || signal?.aborted) {
          throw new DOMException('Consulta cancelada.', 'AbortError');
        }
        if (attempt < maxRetries) {
          attempt++;
          retries++;
          await new Promise((r) => setTimeout(r, 400 * attempt));
          continue;
        }
        return {
          ok: false,
          status: 0,
          data: null,
          retries,
          error: err?.message || 'Erro de rede',
        };
      }
    }
  };

  const REQ_PAGE_SIZE = 50;
  const MAX_PAGES = 15;

  const processCondoClient = async (cond: CondominioItem): Promise<FundoReservaCondominioResultado> => {
    const idCond = String(cond.id || '').trim();
    let pagesFetched = 0;
    let retries = 0;
    let lastStatus = 200;
    let fetchError: string | undefined;
    let fetchErrorDetail: string | undefined;
    const cobrancaById = new Map<string, any>();

    for (let page = 1; page <= MAX_PAGES; page++) {
      const q = new URLSearchParams();
      q.set('acao', 'cobranca/index');
      q.set('idCondominio', idCond);
      q.set('status', 'liquidadas');
      q.set('filtrarpor', 'liquidacao');
      q.set('dtInicio', dtInicioUs);
      q.set('dtFim', dtFimUs);
      q.set('comDadosDasContasEReceitas', '1');
      q.set('comComposicoes', '1');
      q.set('itensPorPagina', String(REQ_PAGE_SIZE));
      q.set('pagina', String(page));

      const r = await fetchJsonWithRetry(`${baseUrl}?${q.toString()}`);
      pagesFetched++;
      retries += r.retries;
      lastStatus = r.status;
      if (!r.ok) {
        fetchError = r.error || `HTTP ${r.status}`;
        fetchErrorDetail = r.errorDetail;
        break;
      }
      const list = extractArr(r.data);
      if (list.length === 0) break;
      let added = 0;
      for (const item of list) {
        const recbId = String(
          item.id_recebimento_recb ??
            item.ID_RECEBIMENTO_RECB ??
            item.st_documento_recb ??
            `${item.id_unidade_uni || ''}_${item.dt_vencimento_recb || ''}_${item.vl_liquidado_recb || ''}_${page}_${added}`
        );
        if (!cobrancaById.has(recbId)) {
          cobrancaById.set(recbId, item);
          added++;
        }
      }
      if (list.length < REQ_PAGE_SIZE || added === 0) break;
    }

    const tiposMap = new Map<string, FundoReservaTipoResumo>();
    let totalGrupoSaldo3 = 0;
    let cobrancasNoPeriodo = 0;

    if (!fetchError) {
      for (const item of cobrancaById.values()) {
        if (item.dt_cancelamento_recb && String(item.dt_cancelamento_recb).trim() !== '') continue;
        const dtRef = item.dt_liquidacao_recb || item.dt_recebimento_recb || item.dt_baixa_recb || '';
        if (!dtRef || !isDateInRange(dtRef)) continue;
        cobrancasNoPeriodo++;

        const receitaApropriacao = item.receita_apropriacao || item.RECEITA_APROPRIACAO || [];
        const composicoes =
          item.COMPOSICAO || item.composicao || item.COMPOSICOES || item.composicoes ||
          item.ITENS_COMPOSICAO || item.itens_composicao || item.ar_composicao || [];

        const linhas: Array<{ conta: string; desc: string; idGs: string; nomeGs: string; valor: number }> = [];

        if (Array.isArray(receitaApropriacao) && receitaApropriacao.length > 0) {
          for (const ap of receitaApropriacao) {
            const val = parseSigned(ap.total_receita ?? ap.TOTAL_RECEITA ?? ap.vl_total ?? ap.vl_valor ?? ap.vl_valor_rec ?? 0);
            if (Math.abs(val) < 0.001) continue;
            linhas.push({
              conta: String(ap.st_conta_cont || ap.ST_CONTA_CONT || '').trim(),
              desc: String(ap.st_descricao_cont || ap.ST_DESCRICAO_CONT || ap.st_descricao_rec || ap.descricao || '').trim(),
              idGs: String(ap.id_gruposaldo_gs ?? ap.ID_GRUPOSALDO_GS ?? '').trim(),
              nomeGs: String(ap.st_nomegruposaldo_gs ?? ap.ST_NOMEGRUPOSALDO_GS ?? ap.st_grupo_saldo ?? '').trim(),
              valor: val,
            });
          }
        } else if (Array.isArray(composicoes) && composicoes.length > 0) {
          for (const comp of composicoes) {
            const val = parseSigned(
              comp.VL_LIQUIDADO_COMP ?? comp.vl_liquidado_comp ?? comp.VL_VALOR_COMP ??
              comp.vl_valor_comp ?? comp.VL_TOTAL_COMP ?? comp.vl_total_comp ??
              comp.VL_VALOR ?? comp.vl_valor ?? comp.total_receita ?? 0
            );
            if (Math.abs(val) < 0.001) continue;
            linhas.push({
              conta: String(comp.st_conta_cont || comp.ST_CONTA_CONT || '').trim(),
              desc: String(comp.st_descricao_cont || comp.ST_DESCRICAO_CONT || comp.st_descricao_comp || comp.descricao || '').trim(),
              idGs: String(comp.id_gruposaldo_gs ?? comp.ID_GRUPOSALDO_GS ?? '').trim(),
              nomeGs: String(comp.st_nomegruposaldo_gs ?? comp.ST_NOMEGRUPOSALDO_GS ?? comp.st_grupo_saldo ?? '').trim(),
              valor: val,
            });
          }
        }

        for (const linha of linhas) {
          if (linha.idGs !== '3') continue;
          const val = round2(linha.valor);
          totalGrupoSaldo3 = round2(totalGrupoSaldo3 + val);
          const tipoLabel = normalizeTipoLabel(linha.desc);
          const mesVenc = extractMesVencimento(item, linha.desc);
          const tipoKey = `${linha.conta}::${normTxt(tipoLabel)}::${mesVenc}`;
          const existing = tiposMap.get(tipoKey) || {
            tipo: tipoLabel,
            conta: linha.conta || '-',
            descricoesOriginais: [],
            idGrupoSaldo: '3',
            grupoSaldoNome: linha.nomeGs || 'Fundo de Reserva',
            matchMotivo: 'id_gruposaldo_3' as FundoReservaMatchMotivo,
            mesVencimento: mesVenc || undefined,
            valor: 0,
            quantidade: 0,
          };
          existing.valor = round2(existing.valor + val);
          existing.quantidade += 1;
          if (linha.desc && !existing.descricoesOriginais.includes(linha.desc)) {
            existing.descricoesOriginais.push(linha.desc);
          }
          tiposMap.set(tipoKey, existing);
        }
      }
    }

    const tiposSorted = Array.from(tiposMap.values()).sort((a, b) => {
      const cmpMonth = mesVencToSortKey(b.mesVencimento).localeCompare(mesVencToSortKey(a.mesVencimento));
      if (cmpMonth !== 0) return cmpMonth;
      return Math.abs(b.valor) - Math.abs(a.valor);
    });

    return {
      idCondominio: idCond,
      condominioNome: cond.nome,
      cnpj: cond.cnpj,
      isCondominioTeste888: isTestCondominio888(cond),
      totalGrupoSaldo3,
      totalGrupo3OuTexto: totalGrupoSaldo3,
      totalConta113: totalGrupoSaldo3,
      tiposFundoReserva: tiposSorted,
      todasContas: [],
      cobrancasBrutas: cobrancaById.size,
      cobrancasNoPeriodo,
      pagesFetched,
      retries,
      httpStatus: lastStatus,
      erro: fetchError,
      erroDetalhe: fetchErrorDetail,
    };
  };

  const callEdgeBatchFR = async (
    batch: CondominioItem[]
  ): Promise<{ supported: boolean; items?: FundoReservaCondominioResultado[]; error?: string }> => {
    if (signal?.aborted) {
      throw new DOMException('Consulta cancelada.', 'AbortError');
    }
    const res = await fetch(`${baseUrl}?acao=relatorio_fundo_reserva_lote`, {
      method: 'POST',
      headers: getSuperlogicaHeaders(accessToken),
      signal,
      body: JSON.stringify({
        acao: 'relatorio_fundo_reserva_lote',
        condominios: batch.map((c) => ({ id: c.id, nome: c.nome, cnpj: c.cnpj || '' })),
        dtInicio: dtInicioUs,
        dtFim: dtFimUs,
        dtInicioIso: dataInicioIso,
        dtFimIso: dataFimIso,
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
      return { supported: true, error: parsed?.error || `HTTP ${res.status}` };
    }
    const mapped: FundoReservaCondominioResultado[] = parsed.items.map((raw: any) => ({
      idCondominio: String(raw.idCondominio || ''),
      condominioNome: String(raw.condominioNome || ''),
      cnpj: raw.cnpj || undefined,
      isCondominioTeste888: isTestCondominio888(null, raw.condominioNome),
      totalGrupoSaldo3: round2(raw.totalGrupoSaldo3 || 0),
      totalGrupo3OuTexto: round2(raw.totalGrupoSaldo3 || 0),
      totalConta113: round2(raw.totalGrupoSaldo3 || 0),
      tiposFundoReserva: Array.isArray(raw.tiposFundoReserva) ? raw.tiposFundoReserva : [],
      todasContas: [],
      cobrancasBrutas: Number(raw.cobrancasBrutas || 0),
      cobrancasNoPeriodo: Number(raw.cobrancasNoPeriodo || 0),
      pagesFetched: Number(raw.pagesFetched || 0),
      retries: Number(raw.retries || 0),
      httpStatus: raw.httpStatus !== undefined ? Number(raw.httpStatus) : undefined,
      erro: raw.erro || undefined,
      erroDetalhe: raw.erroDetalhe || undefined,
    }));
    return { supported: true, items: mapped };
  };

  const results: FundoReservaCondominioResultado[] = [];
  const totalConds = condominiosList.length;
  let processed = 0;

  let remainingConds = [...condominiosList];

  if (preferEdgeBatch && condominiosList.length >= 2) {
    const EDGE_BATCH_SIZE = 6;
    const probeBatch = remainingConds.slice(0, EDGE_BATCH_SIZE);
    const probe = await callEdgeBatchFR(probeBatch).catch(() => ({ supported: false as const }));
    if (probe.supported && probe.items) {
      for (const it of probe.items) {
        results.push(it);
        processed++;
        onCondominioReady?.(it);
      }
      onProgress?.(Math.min(processed, totalConds), totalConds, probe.items[probe.items.length - 1]?.condominioNome || '');
      remainingConds = remainingConds.slice(EDGE_BATCH_SIZE);

      const batches: CondominioItem[][] = [];
      for (let i = 0; i < remainingConds.length; i += EDGE_BATCH_SIZE) {
        batches.push(remainingConds.slice(i, i + EDGE_BATCH_SIZE));
      }
      let batchCursor = 0;
      const batchWorkers = Math.min(3, batches.length);
      const runBatchWorker = async () => {
        while (true) {
          if (signal?.aborted) throw new DOMException('Consulta cancelada.', 'AbortError');
          const bIdx = batchCursor++;
          if (bIdx >= batches.length) break;
          const b = batches[bIdx];
          const r = await callEdgeBatchFR(b).catch(() => ({ supported: false as const }));
          if (r.supported && r.items) {
            for (const it of r.items) {
              results.push(it);
              processed++;
              onCondominioReady?.(it);
            }
            onProgress?.(Math.min(processed, totalConds), totalConds, r.items[r.items.length - 1]?.condominioNome || '');
          } else {
            for (const c of b) {
              const it = await processCondoClient(c);
              results.push(it);
              processed++;
              onCondominioReady?.(it);
              onProgress?.(Math.min(processed, totalConds), totalConds, it.condominioNome);
            }
          }
        }
      };
      await Promise.all(Array.from({ length: batchWorkers }, () => runBatchWorker()));
      remainingConds = [];
    }
  }

  if (remainingConds.length > 0) {
    const workerCount = Math.max(1, Math.min(concurrency, remainingConds.length));
    let cursor = 0;
    const worker = async () => {
      while (true) {
        if (signal?.aborted) throw new DOMException('Consulta cancelada.', 'AbortError');
        const idx = cursor++;
        if (idx >= remainingConds.length) break;
        const it = await processCondoClient(remainingConds[idx]);
        results.push(it);
        processed++;
        onCondominioReady?.(it);
        onProgress?.(Math.min(processed, totalConds), totalConds, it.condominioNome);
      }
    };
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  }

  results.sort((a, b) => a.condominioNome.localeCompare(b.condominioNome, 'pt-BR', { numeric: true }));

  const totalGrupoSaldo3Geral = round2(results.reduce((acc, c) => acc + c.totalGrupoSaldo3, 0));
  const totalPagesFetched = results.reduce((acc, c) => acc + c.pagesFetched, 0);
  const totalRetries = results.reduce((acc, c) => acc + c.retries, 0);
  const condominiosComErro = results
    .filter((r) => Boolean(r.erro))
    .map((r) => ({
      idCondominio: r.idCondominio,
      condominioNome: r.condominioNome,
      httpStatus: r.httpStatus,
      erro: r.erro || 'Erro',
      erroDetalhe: r.erroDetalhe,
    }));

  return {
    items: results,
    totalGrupoSaldo3Geral,
    totalGrupo3OuTextoGeral: totalGrupoSaldo3Geral,
    totalConta113Geral: totalGrupoSaldo3Geral,
    totalCondominios: results.length,
    elapsedMs: Math.round(performance.now() - startedAt),
    totalPagesFetched,
    totalRetries,
    condominiosComErro,
  };
}

