import { getEdgeFunctionUrl } from '../supabase';
import { queuedSuperlogicaFetch as fetch } from '../superlogicaQueue';
import {
  CondominioItem,
  TaxaExtraMatchMotivo,
  OutraReceitaCategoria,
  TaxaExtraTipoResumo,
  OutraReceitaEspecialResumo,
  ContaAuditoriaItem,
  TaxaExtraAlertaItem,
  RelatorioTaxaExtraTesteCondominio,
  RelatorioTaxaExtraTesteResumo,
} from '../../types';
import {
  normalizeSearchText,
  sortCondominiosByClientCode,
  isTestCondominio888,
} from '../stringUtils';
import { getSuperlogicaHeaders } from './core';

export interface FetchTaxaExtraOtimizadoOptions {
  dataInicioIso: string; // YYYY-MM-DD
  dataFimIso: string; // YYYY-MM-DD
  condominiosList: CondominioItem[];
  concurrency?: number; // padrão 10 no worker pool direto
  preferEdgeBatch?: boolean; // padrão true (tenta lote na Edge Function e faz fallback automático)
  signal?: AbortSignal;
  onProgress?: (processed: number, total: number, currentNome: string, engine: 'edge_lote' | 'worker_pool_direto') => void;
  onCondominioReady?: (item: RelatorioTaxaExtraTesteCondominio) => void;
}

/**
 * Motor otimizado de consulta de Taxa Extra (Testes) — SEM cache.
 * - Tenta primeiro processamento em lote na Edge Function (POST ?acao=relatorio_taxa_extra_lote).
 * - Se a Edge Function ainda não estiver atualizada, faz fallback transparente para Worker Pool contínuo (10 workers).
 * - Usa itensPorPagina=200 (com detecção segura de teto 50/100), apenasColunasPrincipais=1 (com fallback automático),
 *   retry/backoff em HTTP 429/5xx, streaming progressivo por condomínio, separação de múltiplos tipos de Taxa Extra
 *   e identificação automática de Salão, Aluguéis, Garagem e Áreas Comuns (1.3.*).
 */
export async function fetchRelatorioTaxaExtraOtimizado(
  accessToken: string,
  options: FetchTaxaExtraOtimizadoOptions
): Promise<RelatorioTaxaExtraTesteResumo> {
  const startedAt = performance.now();
  const baseUrl = getEdgeFunctionUrl();
  const {
    dataInicioIso,
    dataFimIso,
    condominiosList,
    concurrency = 10,
    preferEdgeBatch = true,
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
    if (typeof data === 'object') {
      const vals = Object.values(data).filter((v) => v && typeof v === 'object' && !Array.isArray(v));
      if (vals.length > 0 && !data.status && !data.error) return vals;
    }
    return [];
  };

  const canonicalTipoKey = (label: string): string =>
    normTxt(label)
      .replace(/[-–—:/.,]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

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
    const rawDesc = String(desc || '');
    const m = rawDesc.match(/(?<![\d/])(0?[1-9]|1[0-2])\s*\/\s*(20\d{2})/);
    if (m) {
      return `${String(m[1]).padStart(2, '0')}/${m[2]}`;
    }
    return '';
  };

  const mesVencToSortKey = (mesVenc?: string): string => {
    const m = String(mesVenc || '').match(/^(\d{2})\/(\d{4})$/);
    return m ? `${m[2]}-${m[1]}` : '0000-00';
  };

  const sortTiposTaxaExtra = (list: TaxaExtraTipoResumo[]): TaxaExtraTipoResumo[] => {
    const groupTotals = new Map<string, number>();
    for (const t of list) {
      const k = canonicalTipoKey(t.tipo);
      groupTotals.set(k, (groupTotals.get(k) || 0) + Math.abs(t.valor));
    }
    return [...list].sort((a, b) => {
      const ka = canonicalTipoKey(a.tipo);
      const kb = canonicalTipoKey(b.tipo);
      if (ka !== kb) {
        const diffGroup = (groupTotals.get(kb) || 0) - (groupTotals.get(ka) || 0);
        if (Math.abs(diffGroup) > 0.001) return diffGroup;
        return a.tipo.localeCompare(b.tipo, 'pt-BR');
      }
      const sortMonth = mesVencToSortKey(b.mesVencimento).localeCompare(mesVencToSortKey(a.mesVencimento));
      if (sortMonth !== 0) return sortMonth;
      return Math.abs(b.valor) - Math.abs(a.valor);
    });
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
      normTxt(base) === 'taxa extra' &&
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

  const matchesTaxaExtraText = (txt: string): boolean => {
    const s = normTxt(txt);
    if (!s) return false;
    return (
      s.includes('extraordinari') ||
      s.includes('taxa extra') ||
      s.includes('cota extra') ||
      s.includes('rateio extra') ||
      s.includes('fundo de obra') ||
      s.includes('fundo obras') ||
      s.includes('f.obra') ||
      s.includes('f. obras') ||
      s.includes('chamada de capital') ||
      s.includes('fundo de melhoria')
    );
  };

  const isFundoReservaText = (txt: string): boolean => {
    const s = normTxt(txt);
    return s.includes('fundo de reserva') || s.includes('f. reserva') || s.includes('f.reserva');
  };

  const isClearlyNonExtraordinaryText = (txt: string): boolean => {
    const s = normTxt(txt);
    if (!s || matchesTaxaExtraText(s)) return false;
    if (
      s.includes('reforma') ||
      s.includes('obra') ||
      s.includes('extra') ||
      s.includes('rateio') ||
      s.includes('chamada') ||
      s.includes('melhoria') ||
      s.includes('pintura') ||
      s.includes('fachada') ||
      s.includes('revitaliz') ||
      s.includes('quitac') ||
      s.includes('divida')
    ) {
      return false;
    }
    return (
      s.includes('cota condominial') ||
      s.includes('taxa de condominio') ||
      s.includes('taxa ordinaria') ||
      s.includes('cota ordinaria') ||
      s.includes('fundo de reserva') ||
      s.includes('f. reserva') ||
      s.includes('salao de festas') ||
      s.includes('churrasq')
    );
  };

  const isoToBrDate = (iso: string | null): string => {
    if (!iso) return '';
    const [y, m, d] = iso.split('-');
    return y && m && d ? `${d}/${m}/${y}` : '';
  };

  const extractUnidadeLabel = (item: any): string => {
    const uni = String(
      item?.st_unidade_uni ||
        item?.ST_UNIDADE_UNI ||
        item?.unidade ||
        item?.id_unidade_uni ||
        ''
    ).trim();
    const bloco = String(item?.st_bloco_uni || item?.ST_BLOCO_UNI || '').trim();
    if (!uni) return '-';
    return bloco && !uni.toLowerCase().includes(bloco.toLowerCase()) ? `${uni} / ${bloco}` : uni;
  };

  const resolveGrupoNome = (idGs: string, nomeGs?: string): string => {
    if (nomeGs && nomeGs.trim()) return nomeGs.trim();
    if (idGs === '1') return 'Ordinário';
    if (idGs === '2') return 'Extraordinário';
    if (idGs === '3') return 'Fundo de Reserva';
    return idGs ? `Grupo ${idGs}` : 'Não informado';
  };

  const buildFallbackAlertsFromTodasContas = (
    todasContas: ContaAuditoriaItem[],
    totalTaxaExtraBase: number
  ): {
    alertas: TaxaExtraAlertaItem[];
    totalTaxaExtraComposicao: number;
    diferencaAlerta: number;
  } => {
    const contaGroupCounts = new Map<string, { g1: number; g2: number; g3: number }>();
    const contasEmGrupo2 = new Set<string>();
    for (const c of todasContas) {
      const conta = c.conta && c.conta !== '-' ? c.conta : '';
      const idGs = c.idGrupoSaldo && c.idGrupoSaldo !== '-' ? c.idGrupoSaldo : '';
      if (conta) {
        const gc = contaGroupCounts.get(conta) || { g1: 0, g2: 0, g3: 0 };
        const q = Math.max(1, Number(c.quantidade || 1));
        if (idGs === '1') gc.g1 += q;
        else if (idGs === '2') gc.g2 += q;
        else if (idGs === '3') gc.g3 += q;
        contaGroupCounts.set(conta, gc);
        if (idGs === '2' && !isClearlyNonExtraordinaryText(c.descricao)) {
          contasEmGrupo2.add(conta);
        }
      }
    }

    const alertas: TaxaExtraAlertaItem[] = [];
    let totalForaGrupo2 = 0;
    let totalNaoExtraNoGrupo2 = 0;

    for (const c of todasContas) {
      if (Math.abs(c.valor) < 0.004) continue;
      const conta = c.conta && c.conta !== '-' ? c.conta : '';
      const idGs = c.idGrupoSaldo && c.idGrupoSaldo !== '-' ? c.idGrupoSaldo : '';
      const gc = conta ? contaGroupCounts.get(conta) : undefined;
      const contaPredominanteGrupo2 = Boolean(
        conta && contasEmGrupo2.has(conta) && (!gc || gc.g2 >= Math.max(1, gc.g1 + gc.g3))
      );
      const contaPredominanteNao2 = Boolean(
        gc && gc.g1 + gc.g3 >= 3 && gc.g2 < gc.g1 + gc.g3
      );

      if (idGs && idGs !== '2' && !isFundoReservaText(c.descricao)) {
        const isTextExtra = matchesTaxaExtraText(c.descricao);
        const isSameContaAsGroup2 = Boolean(
          conta && contasEmGrupo2.has(conta) && !contaPredominanteNao2
        );
        if (isTextExtra || isSameContaAsGroup2) {
          const atualNome = resolveGrupoNome(idGs, c.grupoSaldoNome);
          totalForaGrupo2 = round2(totalForaGrupo2 + c.valor);
          alertas.push({
            tipoAlerta: 'fora_grupo_extraordinario',
            motivoDetalhado: isSameContaAsGroup2
              ? `Conta ${conta} emitida no grupo ${atualNome} (outras unidades estão no Extraordinário)`
              : `Taxa Extra / Fundo de Obras emitida no grupo ${atualNome}`,
            conta: conta || '-',
            descricao: c.descricao || '-',
            complemento: c.complemento,
            idGrupoSaldoAtual: idGs,
            grupoSaldoAtualNome: atualNome,
            grupoSaldoEsperadoNome: 'Extraordinário',
            valor: round2(c.valor),
            quantidade: Number(c.quantidade || 1),
          });
          continue;
        }
      }

      if (idGs === '2' && !matchesTaxaExtraText(c.descricao) && !contaPredominanteGrupo2) {
        if (isClearlyNonExtraordinaryText(c.descricao) || contaPredominanteNao2) {
          const esperadoNome =
            isFundoReservaText(c.descricao) || (gc && gc.g3 > gc.g1)
              ? 'Fundo de Reserva'
              : 'Ordinário';
          totalNaoExtraNoGrupo2 = round2(totalNaoExtraNoGrupo2 + c.valor);
          alertas.push({
            tipoAlerta: 'nao_extraordinario_no_grupo_2',
            motivoDetalhado: contaPredominanteNao2
              ? `Conta ${conta} majoritariamente em ${esperadoNome}, mas lançada no Extraordinário`
              : `Receita de ${esperadoNome} lançada no Grupo Extraordinário`,
            conta: conta || '-',
            descricao: c.descricao || '-',
            complemento: c.complemento,
            idGrupoSaldoAtual: '2',
            grupoSaldoAtualNome: 'Extraordinário',
            grupoSaldoEsperadoNome: esperadoNome,
            valor: round2(c.valor),
            quantidade: Number(c.quantidade || 1),
          });
        }
      }
    }

    const totalTaxaExtraComposicao = round2(
      totalTaxaExtraBase + totalForaGrupo2 - totalNaoExtraNoGrupo2
    );
    return {
      alertas,
      totalTaxaExtraComposicao,
      diferencaAlerta: round2(totalTaxaExtraComposicao - totalTaxaExtraBase),
    };
  };

  const classifySpecialReceipt = (
    conta: string,
    desc: string
  ): { categoria: OutraReceitaCategoria; categoriaLabel: string } | null => {
    const s = normTxt(desc);
    const isConta13 = /^1\.3(?:\.|$)/.test(conta.trim());
    if (
      s.includes('salao') ||
      s.includes('festa') ||
      s.includes('churrasq') ||
      s.includes('gourmet') ||
      s.includes('quadra') ||
      s.includes('auditorio') ||
      s.includes('piscina') ||
      s.includes('academia') ||
      s.includes('area comum') ||
      s.includes('espaco')
    ) {
      return { categoria: 'salao_espacos', categoriaLabel: 'Salão / Espaços' };
    }
    if (s.includes('garagem') || s.includes('vaga') || s.includes('estacionamento')) {
      return { categoria: 'garagem_vagas', categoriaLabel: 'Garagem / Vagas' };
    }
    if (
      s.includes('alug') ||
      s.includes('locac') ||
      s.includes('deposito') ||
      s.includes('banner') ||
      s.includes('publicitari') ||
      s.includes('antena') ||
      s.includes('minimercado') ||
      s.includes('mini mercado') ||
      s.includes('lavanderia') ||
      s.includes('mudanca')
    ) {
      return { categoria: 'alugueis_locacoes', categoriaLabel: 'Aluguéis / Locações' };
    }
    if (isConta13) {
      return { categoria: 'outras_1_3', categoriaLabel: 'Outras Receitas (1.3.*)' };
    }
    return null;
  };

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

  const processCondoClient = async (cond: CondominioItem): Promise<RelatorioTaxaExtraTesteCondominio> => {
    const idCond = String(cond.id).trim();
    const MAX_PAGES = 25;
    // Superlógica cobranca/index aceita no máximo 50 itens por página
    const REQ_PAGE_SIZE = 50;
    let pagesFetched = 0;
    let retries = 0;

    const fetchCondoPages = async () => {
      const cobrancaById = new Map<string, any>();
      const queryBase =
        `acao=cobranca/index&idCondominio=${encodeURIComponent(idCond)}` +
        `&status=liquidadas&filtrarpor=liquidacao` +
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

    const fetched = await fetchCondoPages();

    const tiposMap = new Map<string, TaxaExtraTipoResumo>();
    const especiaisMap = new Map<string, OutraReceitaEspecialResumo>();
    const todasMap = new Map<string, ContaAuditoriaItem>();
    let totalTaxaExtra = 0;
    let totalOutrasEspeciais = 0;
    let cobrancasNoPeriodo = 0;

    type CollectedLine = {
      conta: string;
      desc: string;
      complemento: string;
      idGs: string;
      nomeGs: string;
      valor: number;
      unidade: string;
      idRecebimento: string;
      vencimentoBr: string;
      dataLiquidacaoBr: string;
    };
    const collectedLines: CollectedLine[] = [];
    const contasEmGrupo2 = new Set<string>();
    const contaGroupCounts = new Map<string, { g1: number; g2: number; g3: number }>();

    if (!fetched.error) {
      for (const item of fetched.cobrancaById.values()) {
        if (item.dt_cancelamento_recb && String(item.dt_cancelamento_recb).trim() !== '') continue;
        const dtRef = item.dt_liquidacao_recb || item.dt_recebimento_recb || item.dt_baixa_recb || '';
        if (!dtRef || !isDateInRange(dtRef)) continue;
        cobrancasNoPeriodo++;

        const unidadeLabel = extractUnidadeLabel(item);
        const idRecebimento = String(item.id_recebimento_recb ?? item.ID_RECEBIMENTO_RECB ?? '').trim();
        const vencimentoBr = isoToBrDate(
          parseDateIso(item.dt_vencimento_recb || item.DT_VENCIMENTO_RECB || item.dt_venc_recb || '')
        );
        const dataLiquidacaoBr = isoToBrDate(parseDateIso(dtRef));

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

        for (const linha of linhas) {
          const val = round2(linha.valor);
          if (linha.conta) {
            const gc = contaGroupCounts.get(linha.conta) || { g1: 0, g2: 0, g3: 0 };
            if (linha.idGs === '1') gc.g1++;
            else if (linha.idGs === '2') gc.g2++;
            else if (linha.idGs === '3') gc.g3++;
            contaGroupCounts.set(linha.conta, gc);
            if (linha.idGs === '2' && !isClearlyNonExtraordinaryText(linha.desc)) {
              contasEmGrupo2.add(linha.conta);
            }
          }
          collectedLines.push({
            conta: linha.conta,
            desc: linha.desc,
            complemento: linha.complemento,
            idGs: linha.idGs,
            nomeGs: linha.nomeGs,
            valor: val,
            unidade: unidadeLabel,
            idRecebimento,
            vencimentoBr,
            dataLiquidacaoBr,
          });

          let matchMotivo: TaxaExtraMatchMotivo | undefined;
          if (linha.idGs === '2') {
            matchMotivo = 'id_gruposaldo_2';
          } else if (!linha.idGs && linha.nomeGs && matchesTaxaExtraText(linha.nomeGs)) {
            matchMotivo = 'nome_grupo_extraordinario';
          } else if (!linha.idGs && matchesTaxaExtraText(linha.desc)) {
            matchMotivo = 'texto_fallback';
          }

          const especial = !matchMotivo ? classifySpecialReceipt(linha.conta, `${linha.desc} ${linha.complemento}`) : null;
          const classificacao: ContaAuditoriaItem['classificacao'] = matchMotivo
            ? 'taxa_extra'
            : especial
            ? 'especial'
            : linha.idGs === '3'
            ? 'fundo_reserva'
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
              (linha.idGs === '2'
                ? 'Extraordinário'
                : linha.idGs === '3'
                ? 'Fundo de Reserva'
                : linha.idGs === '1'
                ? 'Ordinário'
                : '-'),
            origemEstrutura: linha.origemEstrutura,
            classificacao,
            matchMotivo,
            valor: 0,
            quantidade: 0,
          };
          existingAudit.valor = round2(existingAudit.valor + val);
          existingAudit.quantidade += 1;
          todasMap.set(auditKey, existingAudit);

          if (matchMotivo) {
            totalTaxaExtra = round2(totalTaxaExtra + val);
            const tipoLabel = normalizeTipoLabel(linha.desc, linha.complemento);
            const mesVenc = extractMesVencimento(item, linha.desc);
            const tipoKey = `${linha.conta}::${canonicalTipoKey(tipoLabel)}::${mesVenc}`;
            const existingTipo = tiposMap.get(tipoKey) || {
              tipo: tipoLabel,
              conta: linha.conta || '-',
              descricoesOriginais: [],
              idGrupoSaldo: linha.idGs || '',
              grupoSaldoNome: linha.nomeGs || (linha.idGs === '2' ? 'Extraordinário' : ''),
              matchMotivo,
              mesVencimento: mesVenc || undefined,
              valor: 0,
              quantidade: 0,
            };
            existingTipo.valor = round2(existingTipo.valor + val);
            existingTipo.quantidade += 1;
            if (linha.desc && !existingTipo.descricoesOriginais.includes(linha.desc)) {
              existingTipo.descricoesOriginais.push(linha.desc);
            }
            tiposMap.set(tipoKey, existingTipo);
          } else if (especial) {
            totalOutrasEspeciais = round2(totalOutrasEspeciais + val);
            const tipoLabel = normalizeTipoLabel(linha.desc, linha.complemento);
            const espKey = `${especial.categoria}::${linha.conta}::${normTxt(tipoLabel)}`;
            const existingEsp = especiaisMap.get(espKey) || {
              categoria: especial.categoria,
              categoriaLabel: especial.categoriaLabel,
              tipo: tipoLabel,
              conta: linha.conta || '-',
              descricoesOriginais: [],
              idGrupoSaldo: linha.idGs || '',
              grupoSaldoNome: linha.nomeGs || (linha.idGs === '1' ? 'Ordinário' : ''),
              valor: 0,
              quantidade: 0,
            };
            existingEsp.valor = round2(existingEsp.valor + val);
            existingEsp.quantidade += 1;
            if (linha.desc && !existingEsp.descricoesOriginais.includes(linha.desc)) {
              existingEsp.descricoesOriginais.push(linha.desc);
            }
            especiaisMap.set(espKey, existingEsp);
          }
        }
      }
    }

    // Passagem 2: Confronto Grupo Extraordinário (015A) × Conta/Descrição da Composição (W004B)
    const alertasDivergencia: TaxaExtraAlertaItem[] = [];
    let totalForaGrupo2 = 0;
    let totalNaoExtraNoGrupo2 = 0;

    for (const entry of collectedLines) {
      if (Math.abs(entry.valor) < 0.004) continue;
      const gc = entry.conta ? contaGroupCounts.get(entry.conta) : undefined;
      const contaPredominanteGrupo2 = Boolean(
        entry.conta && contasEmGrupo2.has(entry.conta) && (!gc || gc.g2 >= Math.max(1, gc.g1 + gc.g3))
      );
      const contaPredominanteNao2 = Boolean(
        gc && gc.g1 + gc.g3 >= 3 && gc.g2 < gc.g1 + gc.g3
      );

      if (entry.idGs && entry.idGs !== '2' && !isFundoReservaText(entry.desc)) {
        const isTextExtra = matchesTaxaExtraText(entry.desc);
        const isSameContaAsGroup2 = Boolean(
          entry.conta && contasEmGrupo2.has(entry.conta) && !contaPredominanteNao2
        );
        if (isTextExtra || isSameContaAsGroup2) {
          const atualNome = resolveGrupoNome(entry.idGs, entry.nomeGs);
          const motivoDetalhado = isSameContaAsGroup2
            ? `Conta ${entry.conta} emitida no grupo ${atualNome} (outras unidades estão no Extraordinário)`
            : `Taxa Extra / Fundo de Obras emitida no grupo ${atualNome}`;
          totalForaGrupo2 = round2(totalForaGrupo2 + entry.valor);
          alertasDivergencia.push({
            tipoAlerta: 'fora_grupo_extraordinario',
            motivoDetalhado,
            conta: entry.conta || '-',
            descricao: entry.desc || '-',
            complemento: entry.complemento || undefined,
            idGrupoSaldoAtual: entry.idGs,
            grupoSaldoAtualNome: atualNome,
            grupoSaldoEsperadoNome: 'Extraordinário',
            idRecebimento: entry.idRecebimento || undefined,
            unidade: entry.unidade,
            vencimento: entry.vencimentoBr || undefined,
            dataLiquidacao: entry.dataLiquidacaoBr || undefined,
            valor: entry.valor,
            quantidade: 1,
          });
          continue;
        }
      }

      if (entry.idGs === '2' && !matchesTaxaExtraText(entry.desc) && !contaPredominanteGrupo2) {
        const isNonExtra = isClearlyNonExtraordinaryText(entry.desc);
        if (isNonExtra || contaPredominanteNao2) {
          const esperadoNome =
            isFundoReservaText(entry.desc) || (gc && gc.g3 > gc.g1)
              ? 'Fundo de Reserva'
              : 'Ordinário';
          const motivoDetalhado = contaPredominanteNao2
            ? `Conta ${entry.conta} majoritariamente em ${esperadoNome}, mas lançada no Extraordinário`
            : `Receita de ${esperadoNome} lançada no Grupo Extraordinário`;
          totalNaoExtraNoGrupo2 = round2(totalNaoExtraNoGrupo2 + entry.valor);
          alertasDivergencia.push({
            tipoAlerta: 'nao_extraordinario_no_grupo_2',
            motivoDetalhado,
            conta: entry.conta || '-',
            descricao: entry.desc || '-',
            complemento: entry.complemento || undefined,
            idGrupoSaldoAtual: '2',
            grupoSaldoAtualNome: 'Extraordinário',
            grupoSaldoEsperadoNome: esperadoNome,
            idRecebimento: entry.idRecebimento || undefined,
            unidade: entry.unidade,
            vencimento: entry.vencimentoBr || undefined,
            dataLiquidacao: entry.dataLiquidacaoBr || undefined,
            valor: entry.valor,
            quantidade: 1,
          });
        }
      }
    }

    alertasDivergencia.sort((a, b) =>
      String(a.unidade || '').localeCompare(String(b.unidade || ''), 'pt-BR', { numeric: true })
    );

    const totalTaxaExtraComposicao = round2(
      totalTaxaExtra + totalForaGrupo2 - totalNaoExtraNoGrupo2
    );
    const diferencaAlerta = round2(totalTaxaExtraComposicao - totalTaxaExtra);

    return {
      idCondominio: idCond,
      condominioNome: cond.nome,
      cnpj: cond.cnpj,
      isCondominioTeste888: isTestCondominio888(cond),
      totalTaxaExtra,
      totalTaxaExtraComposicao,
      diferencaAlerta,
      alertasDivergencia,
      totalOutrasEspeciais,
      tiposTaxaExtra: sortTiposTaxaExtra(Array.from(tiposMap.values())),
      outrasReceitasEspeciais: Array.from(especiaisMap.values()).sort((a, b) => Math.abs(b.valor) - Math.abs(a.valor)),
      todasContas: Array.from(todasMap.values()).sort((a, b) => Math.abs(b.valor) - Math.abs(a.valor)),
      cobrancasBrutas: fetched.cobrancaById.size,
      cobrancasNoPeriodo,
      pagesFetched,
      retries,
      httpStatus: fetched.httpStatus,
      erro: fetched.error,
      erroDetalhe: fetched.errorDetail,
    };
  };

  const callEdgeBatch = async (
    batch: CondominioItem[]
  ): Promise<{ supported: boolean; items?: RelatorioTaxaExtraTesteCondominio[]; error?: string }> => {
    if (signal?.aborted) {
      throw new DOMException('Consulta cancelada.', 'AbortError');
    }
    const res = await fetch(`${baseUrl}?acao=relatorio_taxa_extra_lote`, {
      method: 'POST',
      headers: getSuperlogicaHeaders(accessToken),
      signal,
      body: JSON.stringify({
        acao: 'relatorio_taxa_extra_lote',
        condominios: batch.map((c) => ({ id: c.id, nome: c.nome, cnpj: c.cnpj || '' })),
        dtInicio: dtInicioUs,
        dtFim: dtFimUs,
        dtInicioIso: dataInicioIso,
        dtFimIso: dataFimIso,
        incluirMesVencimento: true,
        incluirAlertasDivergencia: true,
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
    if (!parsed?.supportsMesVencimento) {
      return { supported: false };
    }

    const repairTruncatedTipo = (t: any) => {
      const tipoAtual = String(t?.tipo || '');
      const origs = Array.isArray(t?.descricoesOriginais) ? t.descricoesOriginais : [];
      if (origs.length > 0 && /\d{1,2}\/[01]$/.test(tipoAtual)) {
        return { ...t, tipo: normalizeTipoLabel(String(origs[0])) };
      }
      return t;
    };

    const hasNativeAlerts = Boolean(parsed?.supportsAlertasDivergencia);
    const batchById = new Map<string, CondominioItem>(batch.map((c) => [String(c.id), c]));

    const mapped: RelatorioTaxaExtraTesteCondominio[] = await Promise.all(
      parsed.items.map(async (raw: any) => {
        const idStr = String(raw.idCondominio || '');
        const totalTaxaExtraVal = round2(raw.totalTaxaExtra || 0);
        const todasContasList: ContaAuditoriaItem[] = Array.isArray(raw.todasContas)
          ? raw.todasContas
          : [];

        let alertasDivergencia: TaxaExtraAlertaItem[] = Array.isArray(raw.alertasDivergencia)
          ? raw.alertasDivergencia
          : [];
        let totalTaxaExtraComposicao =
          raw.totalTaxaExtraComposicao !== undefined
            ? round2(raw.totalTaxaExtraComposicao)
            : totalTaxaExtraVal;
        let diferencaAlerta =
          raw.diferencaAlerta !== undefined
            ? round2(raw.diferencaAlerta)
            : round2(totalTaxaExtraComposicao - totalTaxaExtraVal);

        // Compatibilidade com Edge Function ainda não republicada:
        // detecta divergência via todasContas e hidrata o detalhe exato por unidade apenas nos condomínios com alerta.
        if (!hasNativeAlerts && !raw.erro && todasContasList.length > 0) {
          const fallback = buildFallbackAlertsFromTodasContas(todasContasList, totalTaxaExtraVal);
          if (fallback.alertas.length > 0) {
            const condObj = batchById.get(idStr);
            if (condObj) {
              try {
                const detailed = await processCondoClient(condObj);
                if (!detailed.erro && detailed.alertasDivergencia && detailed.alertasDivergencia.length > 0) {
                  alertasDivergencia = detailed.alertasDivergencia;
                  totalTaxaExtraComposicao =
                    detailed.totalTaxaExtraComposicao ?? fallback.totalTaxaExtraComposicao;
                  diferencaAlerta = detailed.diferencaAlerta ?? fallback.diferencaAlerta;
                } else {
                  alertasDivergencia = fallback.alertas;
                  totalTaxaExtraComposicao = fallback.totalTaxaExtraComposicao;
                  diferencaAlerta = fallback.diferencaAlerta;
                }
              } catch {
                alertasDivergencia = fallback.alertas;
                totalTaxaExtraComposicao = fallback.totalTaxaExtraComposicao;
                diferencaAlerta = fallback.diferencaAlerta;
              }
            } else {
              alertasDivergencia = fallback.alertas;
              totalTaxaExtraComposicao = fallback.totalTaxaExtraComposicao;
              diferencaAlerta = fallback.diferencaAlerta;
            }
          }
        }

        return {
          idCondominio: idStr,
          condominioNome: String(raw.condominioNome || ''),
          cnpj: raw.cnpj || undefined,
          isCondominioTeste888: isTestCondominio888(null, raw.condominioNome),
          totalTaxaExtra: totalTaxaExtraVal,
          totalTaxaExtraComposicao,
          diferencaAlerta,
          alertasDivergencia,
          totalOutrasEspeciais: round2(raw.totalOutrasEspeciais || 0),
          tiposTaxaExtra: Array.isArray(raw.tiposTaxaExtra)
            ? sortTiposTaxaExtra(raw.tiposTaxaExtra.map(repairTruncatedTipo))
            : [],
          outrasReceitasEspeciais: Array.isArray(raw.outrasReceitasEspeciais)
            ? raw.outrasReceitasEspeciais.map(repairTruncatedTipo)
            : [],
          todasContas: todasContasList,
          cobrancasBrutas: Number(raw.cobrancasBrutas || 0),
          cobrancasNoPeriodo: Number(raw.cobrancasNoPeriodo || 0),
          pagesFetched: Number(raw.pagesFetched || 0),
          retries: Number(raw.retries || 0),
          httpStatus: raw.httpStatus !== undefined ? Number(raw.httpStatus) : undefined,
          erro: raw.erro || undefined,
          erroDetalhe: raw.erroDetalhe || undefined,
        };
      })
    );

    return { supported: true, items: mapped };
  };

  const results: RelatorioTaxaExtraTesteCondominio[] = [];
  const totalConds = condominiosList.length;
  let processed = 0;
  let engineUtilizada: 'edge_lote' | 'worker_pool_direto' = 'worker_pool_direto';
  let edgeBatchDisponivel = false;

  const emitItem = (item: RelatorioTaxaExtraTesteCondominio, engine: 'edge_lote' | 'worker_pool_direto') => {
    results.push(item);
    processed++;
    onCondominioReady?.(item);
    onProgress?.(Math.min(processed, totalConds), totalConds, item.condominioNome, engine);
  };

  let remainingCondos = [...condominiosList];

  // 1. Tentar modo Lote na Edge Function com o 1º lote de até 5 condomínios
  if (preferEdgeBatch && totalConds > 0) {
    const EDGE_BATCH_SIZE = 5;
    const firstBatch = remainingCondos.slice(0, EDGE_BATCH_SIZE);
    try {
      const probe = await callEdgeBatch(firstBatch);
      if (probe.supported && probe.items) {
        edgeBatchDisponivel = true;
        engineUtilizada = 'edge_lote';
        for (const it of probe.items) {
          emitItem(it, 'edge_lote');
        }
        remainingCondos = remainingCondos.slice(EDGE_BATCH_SIZE);

        // Processar o restante em lotes de 5 com worker pool de 3 lotes paralelos (até 15 chamadas simultâneas no servidor)
        const chunks: CondominioItem[][] = [];
        for (let i = 0; i < remainingCondos.length; i += EDGE_BATCH_SIZE) {
          chunks.push(remainingCondos.slice(i, i + EDGE_BATCH_SIZE));
        }

        let chunkCursor = 0;
        const batchWorkersCount = Math.min(3, chunks.length);
        const batchWorker = async () => {
          while (true) {
            if (signal?.aborted) {
              throw new DOMException('Consulta cancelada.', 'AbortError');
            }
            const idx = chunkCursor++;
            if (idx >= chunks.length) break;
            const batch = chunks[idx];
            const res = await callEdgeBatch(batch);
            if (res.items) {
              for (const it of res.items) {
                emitItem(it, 'edge_lote');
              }
            } else {
              // Se um lote específico deu timeout/erro no Edge, processar individualmente via cliente para não perder nenhum condomínio
              for (const c of batch) {
                const single = await processCondoClient(c);
                emitItem(single, 'edge_lote');
              }
            }
          }
        };

        await Promise.all(Array.from({ length: batchWorkersCount }, () => batchWorker()));
        remainingCondos = [];
      }
    } catch (e: any) {
      if (e?.name === 'AbortError' || signal?.aborted) {
        throw e;
      }
      // Fallback silencioso para Worker Pool Direto se o lote Edge não responder
      edgeBatchDisponivel = false;
      engineUtilizada = 'worker_pool_direto';
    }
  }

  // 2. Fallback automático: Worker Pool contínuo no cliente (sem barreira de lotes fixos!)
  if (remainingCondos.length > 0) {
    engineUtilizada = 'worker_pool_direto';
    const workerCount = Math.max(1, Math.min(concurrency, remainingCondos.length));
    let cursor = 0;

    const worker = async () => {
      while (true) {
        if (signal?.aborted) {
          throw new DOMException('Consulta cancelada.', 'AbortError');
        }
        const idx = cursor++;
        if (idx >= remainingCondos.length) break;
        const cond = remainingCondos[idx];
        const item = await processCondoClient(cond);
        emitItem(item, 'worker_pool_direto');
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  }

  results.sort((a, b) => a.condominioNome.localeCompare(b.condominioNome, 'pt-BR', { numeric: true }));

  const totalTaxaExtraGeral = round2(results.reduce((acc, c) => acc + c.totalTaxaExtra, 0));
  const totalOutrasEspeciaisGeral = round2(results.reduce((acc, c) => acc + c.totalOutrasEspeciais, 0));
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
    totalTaxaExtraGeral,
    totalOutrasEspeciaisGeral,
    totalCondominios: results.length,
    engineUtilizada,
    edgeBatchDisponivel,
    elapsedMs: Math.round(performance.now() - startedAt),
    totalPagesFetched,
    totalRetries,
    condominiosComErro,
  };
}

