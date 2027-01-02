import { getEdgeFunctionUrl } from '../supabase';
import { queuedSuperlogicaFetch as fetch } from '../superlogicaQueue';
import {
  CondominioItem,
  RelatorioFundoReservaItem,
  RelatorioArrecadacoesCompletasResultado,
  TipoBuscaArrecadacao,
  Relatorio015AContaResumo,
  GrupoSaldoRelatorio,
} from '../../types';
import { normalizeSearchText, sortCondominiosByClientCode } from '../stringUtils';
import { getSuperlogicaHeaders } from './core';

// ============================================================================
// RELATÓRIO 015A: RECEITAS E DESPESAS (POR PERÍODO E GRUPO DE SALDO)
// ============================================================================

export interface FetchRelatorio015AOptions {
  dataInicioIso: string; // YYYY-MM-DD (ex: "2026-11-16")
  dataFimIso: string; // YYYY-MM-DD (ex: "2026-12-15")
  grupoSaldo: GrupoSaldoRelatorio; // 'fundo_reserva' | 'extraordinario' | 'ordinario'
  condominiosList: CondominioItem[];
  somenteReceitas?: boolean;
  onProgress?: (processed: number, total: number, currentCondominioNome: string) => void;
}

export interface FetchRelatorio004BOptions {
  mesAno: string;
  grupoSaldo: GrupoSaldoRelatorio;
  condominiosList: CondominioItem[];
  onProgress?: (processed: number, total: number, currentCondominioNome: string) => void;
}

const GRUPO_SALDO_META: Record<
  GrupoSaldoRelatorio,
  { id: string; nome: string; shortLabel: string }
> = {
  ordinario: { id: '1', nome: 'Ordinário', shortLabel: 'Ordinário' },
  extraordinario: { id: '2', nome: 'Extraordinário (Taxa Extra)', shortLabel: 'Taxa Extra' },
  fundo_reserva: { id: '3', nome: 'Fundo de Reserva', shortLabel: 'Fundo de Reserva' },
};

/**
 * Consulta real do Relatório 015A - Receitas e Despesas na API Superlógica.
 * Executa apenas as duas requisições verificadas por condomínio em paralelo:
 *  1) cobranca/index (status=liquidadas&filtrarpor=liquidacao)
 *  2) despesas (comStatus=liquidadas&filtrarpor=liquidacao)
 */
export async function fetchRelatorio015AReceitasDespesas(
  accessToken: string,
  options: FetchRelatorio015AOptions
): Promise<{
  items: RelatorioFundoReservaItem[];
  totalGeral: number;
  totalReceitasGeral: number;
  totalDespesasGeral: number;
  totalSaldoGeral: number;
  totalCondominios: number;
  error?: string;
}> {
  const {
    dataInicioIso,
    dataFimIso,
    grupoSaldo,
    condominiosList,
    somenteReceitas = false,
    onProgress,
  } = options;
  const baseUrl = getEdgeFunctionUrl();
  const grupoMeta = GRUPO_SALDO_META[grupoSaldo] || GRUPO_SALDO_META.extraordinario;

  const parseIsoParts = (iso: string): { y: number; m: number; d: number } => {
    const [yStr, mStr, dStr] = String(iso || '').split('-');
    return {
      y: parseInt(yStr, 10) || new Date().getFullYear(),
      m: parseInt(mStr, 10) || 1,
      d: parseInt(dStr, 10) || 1,
    };
  };

  const ini = parseIsoParts(dataInicioIso);
  const fim = parseIsoParts(dataFimIso);

  const pad2 = (n: number) => String(n).padStart(2, '0');
  const dtInicioIsoNorm = `${ini.y}-${pad2(ini.m)}-${pad2(ini.d)}`;
  const dtFimIsoNorm = `${fim.y}-${pad2(fim.m)}-${pad2(fim.d)}`;
  const dtInicioBr = `${pad2(ini.d)}/${pad2(ini.m)}/${ini.y}`;
  const dtFimBr = `${pad2(fim.d)}/${pad2(fim.m)}/${fim.y}`;
  // Formato padrão oficial da API Superlógica v2: MM/DD/AAAA
  const dtInicioUs = `${pad2(ini.m)}/${pad2(ini.d)}/${ini.y}`;
  const dtFimUs = `${pad2(fim.m)}/${pad2(fim.d)}/${fim.y}`;
  const periodoLabel = `${dtInicioBr} a ${dtFimBr}`;

  const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

  const normalizeText = (txt: any): string =>
    String(txt || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();

  const parseSignedNumber = (v: any): number => {
    if (v === null || v === undefined || v === '') return 0;
    if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
    let str = String(v).trim().replace(/R\$/gi, '').trim();
    if (!str) return 0;
    const isParenNeg = /^\(.*\)$/.test(str);
    if (isParenNeg) str = str.slice(1, -1);
    let cleaned = str.replace(/\s+/g, '');
    if (cleaned.includes(',') && cleaned.includes('.')) {
      if (cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')) {
        cleaned = cleaned.replace(/\./g, '').replace(',', '.');
      } else {
        cleaned = cleaned.replace(/,/g, '');
      }
    } else if (cleaned.includes(',')) {
      cleaned = cleaned.replace(',', '.');
    }
    cleaned = cleaned.replace(/[^0-9.-]/g, '');
    const num = parseFloat(cleaned);
    if (!Number.isFinite(num)) return 0;
    return isParenNeg ? -Math.abs(num) : num;
  };

  const parseAbsNumber = (v: any): number => Math.abs(parseSignedNumber(v));

  const parseSuperlogicaDateToIso = (dateStr: any): string | null => {
    if (!dateStr || typeof dateStr !== 'string') return null;
    const raw = dateStr.trim().split(/[T ]/)[0];
    if (!raw) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;

    const parts = raw.split('/');
    if (parts.length !== 3) return null;
    const p0 = parseInt(parts[0], 10);
    const p1 = parseInt(parts[1], 10);
    const p2 = parseInt(parts[2], 10);
    if (!Number.isFinite(p0) || !Number.isFinite(p1) || !Number.isFinite(p2) || p2 < 1990) {
      return null;
    }

    if (p0 > 12 && p1 >= 1 && p1 <= 12) return `${p2}-${pad2(p1)}-${pad2(p0)}`;
    if (p1 > 12 && p0 >= 1 && p0 <= 12) return `${p2}-${pad2(p0)}-${pad2(p1)}`;
    // Padrão Superlógica: MM/DD/YYYY
    if (p0 >= 1 && p0 <= 12 && p1 >= 1 && p1 <= 31) return `${p2}-${pad2(p0)}-${pad2(p1)}`;
    return null;
  };

  const isDateInRange = (dateStr: any): boolean => {
    const iso = parseSuperlogicaDateToIso(dateStr);
    if (!iso) return false;
    return iso >= dtInicioIsoNorm && iso <= dtFimIsoNorm;
  };

  const matchesGrupoByText = (txt: any): boolean => {
    const s = normalizeText(txt);
    if (!s) return false;
    if (grupoSaldo === 'fundo_reserva') {
      return (
        s.includes('fundo de reserva') ||
        s.includes('fundo reserva') ||
        s.includes('f. reserva') ||
        s.includes('f.reserva') ||
        s.includes('f. de reserva') ||
        s.includes('taxa de reserva') ||
        s.includes('fundo_reserva') ||
        /\bfdr\b/.test(s)
      );
    }
    if (grupoSaldo === 'extraordinario') {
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
    }
    return (
      s === 'ordinario' ||
      (!s.includes('extraordinari') && s.includes('ordinari')) ||
      s.includes('cota condominial')
    );
  };

  const matchesGrupoSaldo = (params: {
    idGrupoSaldo?: any;
    nomeGrupoSaldo?: any;
    descricao?: any;
  }): boolean => {
    const idGs = String(params.idGrupoSaldo ?? '').trim();
    if (idGs) {
      return idGs === grupoMeta.id;
    }
    const nomeGs = String(params.nomeGrupoSaldo ?? '').trim();
    if (nomeGs && matchesGrupoByText(nomeGs)) return true;
    const desc = String(params.descricao ?? '').trim();
    if (desc && matchesGrupoByText(desc)) return true;
    return false;
  };

  const extractArrayFromResponse = (data: any): any[] => {
    if (!data) return [];
    if (Array.isArray(data)) return data;
    if (Array.isArray(data.data)) return data.data;
    if (Array.isArray(data.itens)) return data.itens;
    if (Array.isArray(data.cobrancas)) return data.cobrancas;
    if (Array.isArray(data.despesas)) return data.despesas;
    if (typeof data === 'object') {
      const vals = Object.values(data).filter(
        (v) => v && typeof v === 'object' && !Array.isArray(v)
      );
      if (vals.length > 0 && !data.status && !data.error) return vals;
    }
    return [];
  };

  const fetchJson = async (url: string): Promise<any> => {
    const res = await fetch(url, {
      method: 'GET',
      headers: getSuperlogicaHeaders(accessToken),
    });
    const rawText = await res.text();
    try {
      return JSON.parse(rawText);
    } catch {
      return null;
    }
  };

  const addContaResumo = (
    map: Map<string, Relatorio015AContaResumo>,
    contaCodigo: string,
    descricao: string,
    receita: number,
    despesa: number
  ) => {
    const codeClean = String(contaCodigo || '').trim() || '-';
    const descClean = String(descricao || '').trim() || codeClean;
    const key = `${codeClean}::${normalizeText(descClean)}`;
    const existing = map.get(key) || {
      conta: codeClean,
      descricao: descClean,
      idGrupoSaldo: grupoMeta.id,
      grupoSaldoNome: grupoMeta.nome,
      receitas: 0,
      despesas: 0,
      saldo: 0,
      quantidade: 0,
    };
    existing.receitas = round2(existing.receitas + receita);
    existing.despesas = round2(existing.despesas + despesa);
    existing.saldo = round2(existing.receitas - existing.despesas);
    existing.quantidade += 1;
    map.set(key, existing);
  };

  const MAX_PAGES = 20;

  const processarCondominio = async (
    cond: CondominioItem
  ): Promise<RelatorioFundoReservaItem> => {
    const idCond = String(cond.id).trim();
    const contasMap = new Map<string, Relatorio015AContaResumo>();

    const consultarReceitas = async () => {
      const cobrancaById = new Map<string, any>();
      const queryBase =
        `acao=cobranca/index&idCondominio=${encodeURIComponent(idCond)}` +
        `&status=liquidadas&filtrarpor=liquidacao` +
        `&comDadosDasContasEReceitas=1&comComposicoes=1&apenasColunasPrincipais=0` +
        `&dtInicio=${encodeURIComponent(dtInicioUs)}&dtFim=${encodeURIComponent(dtFimUs)}`;

      for (let page = 1; page <= MAX_PAGES; page++) {
        const data = await fetchJson(`${baseUrl}?${queryBase}&itensPorPagina=50&pagina=${page}`);
        const list = extractArrayFromResponse(data);
        if (list.length === 0) break;

        let addedInPage = 0;
        for (const item of list) {
          const recbId = String(
            item.id_recebimento_recb ??
              item.ID_RECEBIMENTO_RECB ??
              item.st_documento_recb ??
              `${item.id_unidade_uni || ''}_${item.dt_vencimento_recb || ''}_${item.vl_liquidado_recb || ''}_${page}_${addedInPage}`
          );
          if (!cobrancaById.has(recbId)) {
            cobrancaById.set(recbId, item);
            addedInPage += 1;
          }
        }
        if (list.length < 50 || addedInPage === 0) break;
      }

      let totalReceitas = 0;
      const itens: Array<{
        unidade: string;
        documento: string;
        dataLiquidacao: string;
        descricao: string;
        tipoOrigem: string;
        valor: number;
      }> = [];

      for (const item of cobrancaById.values()) {
        if (item.dt_cancelamento_recb && String(item.dt_cancelamento_recb).trim() !== '') {
          continue;
        }

        const dtRef = item.dt_liquidacao_recb || item.dt_recebimento_recb || item.dt_baixa_recb || '';
        if (!dtRef || !isDateInRange(dtRef)) continue;

        const vlLiquidadoTotal = parseAbsNumber(
          item.vl_liquidado_recb ?? item.vl_total_recb ?? item.vl_emitido_recb ?? 0
        );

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
          idGs: string;
          nomeGs: string;
          valor: number;
        }> = [];

        if (Array.isArray(receitaApropriacao) && receitaApropriacao.length > 0) {
          for (const ap of receitaApropriacao) {
            const val = parseSignedNumber(
              ap.total_receita ?? ap.TOTAL_RECEITA ?? ap.vl_total ?? ap.vl_valor ?? ap.vl_valor_rec ?? 0
            );
            if (Math.abs(val) < 0.001) continue;
            linhas.push({
              conta: String(ap.st_conta_cont || ap.ST_CONTA_CONT || '').trim(),
              desc: String(
                ap.st_descricao_cont || ap.ST_DESCRICAO_CONT || ap.st_descricao_rec || ap.descricao || ''
              ).trim(),
              idGs: String(ap.id_gruposaldo_gs ?? ap.ID_GRUPOSALDO_GS ?? '').trim(),
              nomeGs: String(
                ap.st_nomegruposaldo_gs ?? ap.ST_NOMEGRUPOSALDO_GS ?? ap.st_grupo_saldo ?? ''
              ).trim(),
              valor: val,
            });
          }
        } else if (Array.isArray(composicoes) && composicoes.length > 0) {
          for (const comp of composicoes) {
            const val = parseSignedNumber(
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
              idGs: String(comp.id_gruposaldo_gs ?? comp.ID_GRUPOSALDO_GS ?? '').trim(),
              nomeGs: String(
                comp.st_nomegruposaldo_gs ??
                  comp.ST_NOMEGRUPOSALDO_GS ??
                  comp.st_grupo_saldo ??
                  comp.nm_grupo_saldo ??
                  ''
              ).trim(),
              valor: val,
            });
          }
        } else if (vlLiquidadoTotal > 0) {
          const mainDesc = `${item.st_label_recb || ''} ${item.st_observacao_recb || ''} ${item.nm_taxa_recb || ''} ${item.st_descricao_recb || ''}`.trim();
          linhas.push({
            conta: String(item.st_conta_cont || '').trim(),
            desc: mainDesc || 'Cobrança',
            idGs: String(item.id_gruposaldo_gs ?? '').trim(),
            nomeGs: String(item.st_nomegruposaldo_gs ?? '').trim(),
            valor: vlLiquidadoTotal,
          });
        }

        for (const linha of linhas) {
          if (
            !matchesGrupoSaldo({
              idGrupoSaldo: linha.idGs,
              nomeGrupoSaldo: linha.nomeGs,
              descricao: linha.desc,
            })
          ) {
            continue;
          }

          const val = round2(linha.valor);
          totalReceitas = round2(totalReceitas + val);
          addContaResumo(contasMap, linha.conta, linha.desc, val, 0);
          itens.push({
            unidade: String(item.unidade || item.st_unidade_uni || item.id_unidade_uni || '-'),
            documento: String(item.st_documento_recb || item.id_recebimento_recb || '-'),
            dataLiquidacao: dtRef,
            descricao: `${linha.conta ? `${linha.conta} - ` : ''}${linha.desc}`,
            tipoOrigem: 'Receita',
            valor: val,
          });
        }
      }

      return { totalReceitas, itens };
    };

    const consultarDespesas = async () => {
      const seenDesp = new Set<string>();
      const allDesp: any[] = [];
      const queryBase =
        `acao=despesas&idCondominio=${encodeURIComponent(idCond)}` +
        `&comStatus=liquidadas&filtrarpor=liquidacao` +
        `&dtInicio=${encodeURIComponent(dtInicioUs)}&dtFim=${encodeURIComponent(dtFimUs)}`;

      for (let page = 1; page <= MAX_PAGES; page++) {
        const data = await fetchJson(`${baseUrl}?${queryBase}&itensPorPagina=50&pagina=${page}`);
        const list = extractArrayFromResponse(data);
        if (list.length === 0) break;

        let addedInPage = 0;
        for (const d of list) {
          const key = String(d.id_pagamentodespesa_pdes ?? d.id_despesa_des ?? d.id ?? `${page}_${addedInPage}`);
          if (!seenDesp.has(key)) {
            seenDesp.add(key);
            allDesp.push(d);
            addedInPage += 1;
          }
        }
        if (list.length < 50 || addedInPage === 0) break;
      }

      let totalDespesas = 0;
      const itens: Array<{
        unidade: string;
        documento: string;
        dataLiquidacao: string;
        descricao: string;
        tipoOrigem: string;
        valor: number;
      }> = [];

      for (const d of allDesp) {
        const parcelas =
          Array.isArray(d.despesa_parcela) && d.despesa_parcela.length > 0
            ? d.despesa_parcela
            : [d];

        for (const p of parcelas) {
          const dtRef =
            p.dt_liquidacao_pdes ||
            d.dt_liquidacao_pdes ||
            p.dt_pagamento_pdes ||
            d.dt_liquidacao_des ||
            '';
          if (dtRef && !isDateInRange(dtRef)) continue;

          const valorFinal = Math.abs(
            parseSignedNumber(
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

          if (aprops.length > 0) {
            for (const ap of aprops) {
              const conta = String(ap.st_conta_cont || ap.ST_CONTA_CONT || '').trim();
              const desc = String(
                ap.st_descricao_cont || ap.ST_DESCRICAO_CONT || ap.st_complemento_apro || ''
              ).trim();
              const idGs = String(ap.id_gruposaldo_gs ?? ap.ID_GRUPOSALDO_GS ?? '').trim();
              const nomeGs = String(ap.st_nomegruposaldo_gs ?? ap.ST_NOMEGRUPOSALDO_GS ?? '').trim();
              const especial = String(ap.fl_especial_apro ?? ap.FL_ESPECIAL_APRO ?? '0') === '1';
              const rawVal = parseSignedNumber(ap.vl_valor_apro ?? ap.VL_VALOR_APRO ?? ap.vl_valor ?? 0);

              let valPago = 0;
              if (!especial && Math.abs(rawVal) <= 1.0001 && valorFinal > 0) {
                // Na API Superlógica, vl_valor_apro <= 1 é proporção (ex: 1 = 100%, 0.64 = 64%)
                const prop = Math.abs(rawVal) > 0 ? Math.abs(rawVal) : 1 / aprops.length;
                valPago = round2(prop * valorFinal);
              } else if (especial) {
                valPago = 0;
              } else if (Math.abs(rawVal) > 0) {
                valPago = round2(Math.abs(rawVal));
              } else if (valorFinal > 0) {
                const prop = parseAbsNumber(ap.nm_proporcao_apro ?? ap.NM_PROPORCAO_APRO ?? 0);
                const fator = prop > 0 ? (prop > 1 ? prop / 100 : prop) : 1 / aprops.length;
                valPago = round2(valorFinal * fator);
              }

              if (valPago === 0) continue;

              if (!matchesGrupoSaldo({ idGrupoSaldo: idGs, nomeGrupoSaldo: nomeGs, descricao: desc })) {
                continue;
              }

              totalDespesas = round2(totalDespesas + valPago);
              addContaResumo(contasMap, conta, desc, 0, valPago);
              itens.push({
                unidade: String(d.st_nome_con || d.st_fantasia_con || p.st_nome_con || '-'),
                documento: String(d.st_documento_des || p.id_pagamentodespesa_pdes || d.id_despesa_des || '-'),
                dataLiquidacao: dtRef,
                descricao: `${conta ? `${conta} - ` : ''}${desc}${ap.st_complemento_apro ? ` (${ap.st_complemento_apro})` : ''}`,
                tipoOrigem: 'Despesa',
                valor: -valPago,
              });
            }
          } else if (valorFinal > 0) {
            const conta = String(d.st_conta_cont || '').trim();
            const desc = String(d.st_descricao_cont || d.st_complemento_des || '').trim();
            if (
              !matchesGrupoSaldo({
                idGrupoSaldo: d.id_gruposaldo_gs,
                nomeGrupoSaldo: d.st_nomegruposaldo_gs,
                descricao: desc,
              })
            ) {
              continue;
            }
            totalDespesas = round2(totalDespesas + valorFinal);
            addContaResumo(contasMap, conta, desc, 0, valorFinal);
            itens.push({
              unidade: String(d.st_nome_con || '-'),
              documento: String(d.st_documento_des || d.id_despesa_des || '-'),
              dataLiquidacao: dtRef,
              descricao: `${conta ? `${conta} - ` : ''}${desc}`,
              tipoOrigem: 'Despesa',
              valor: -valorFinal,
            });
          }
        }
      }

      return { totalDespesas, itens };
    };

    const [recRes, despRes] = await Promise.all([
      consultarReceitas().catch(() => ({ totalReceitas: 0, itens: [] as any[] })),
      somenteReceitas
        ? Promise.resolve({ totalDespesas: 0, itens: [] as any[] })
        : consultarDespesas().catch(() => ({ totalDespesas: 0, itens: [] as any[] })),
    ]);

    const totalReceitas = round2(recRes.totalReceitas);
    const totalDespesas = round2(despRes.totalDespesas);
    const saldoPeriodo = round2(totalReceitas - totalDespesas);

    const contasEncontradas = Array.from(contasMap.values()).sort((a, b) => {
      const aIsRec = a.receitas !== 0 && a.despesas === 0;
      const bIsRec = b.receitas !== 0 && b.despesas === 0;
      if (aIsRec !== bIsRec) return aIsRec ? -1 : 1;
      return (
        a.conta.localeCompare(b.conta, 'pt-BR', { numeric: true }) ||
        a.descricao.localeCompare(b.descricao, 'pt-BR')
      );
    });

    return {
      idCondominio: idCond,
      condominioNome: cond.nome || `Condomínio #${idCond}`,
      cnpj: cond.cnpj || '',
      mesSelecionado: periodoLabel,
      periodoLabel,
      grupoSaldo,
      grupoSaldoNome: grupoMeta.nome,
      valorTotalArrecadado: totalReceitas,
      totalReceitas,
      totalDespesas,
      saldoPeriodo,
      contasEncontradas,
      itensDetalhados: [...recRes.itens, ...despRes.itens],
    };
  };

  const results: RelatorioFundoReservaItem[] = [];
  const totalConds = condominiosList.length;
  let processed = 0;

  const batchSize = 5;
  for (let i = 0; i < totalConds; i += batchSize) {
    const chunk = condominiosList.slice(i, i + batchSize);
    const chunkResults = await Promise.all(chunk.map((cond) => processarCondominio(cond)));
    results.push(...chunkResults);
    processed += chunk.length;
    if (onProgress) {
      const lastCond = chunk[chunk.length - 1];
      onProgress(Math.min(processed, totalConds), totalConds, lastCond?.nome || '');
    }
  }

  results.sort((a, b) => a.condominioNome.localeCompare(b.condominioNome, 'pt-BR', { numeric: true }));

  const totalReceitasGeral = round2(results.reduce((acc, c) => acc + (c.totalReceitas ?? c.valorTotalArrecadado ?? 0), 0));
  const totalDespesasGeral = round2(results.reduce((acc, c) => acc + (c.totalDespesas ?? 0), 0));
  const totalSaldoGeral = round2(totalReceitasGeral - totalDespesasGeral);

  return {
    items: results,
    totalGeral: totalReceitasGeral,
    totalReceitasGeral,
    totalDespesasGeral,
    totalSaldoGeral,
    totalCondominios: results.length,
  };
}

export interface FetchRelatorio015APorSaldosOptions {
  dataInicioIso: string; // YYYY-MM-DD
  dataFimIso: string; // YYYY-MM-DD
  gruposSaldo: GrupoSaldoRelatorio[]; // ex: ['ordinario', 'extraordinario', 'fundo_reserva']
  condominio: CondominioItem;
  tipoBusca?: TipoBuscaArrecadacao; // 'data_pagamento' (padrão) | 'referencia_emissao'
  onProgress?: (processed: number, total: number, currentMsg: string) => void;
}

export const ORDEM_GRUPOS_SALDO: GrupoSaldoRelatorio[] = ['ordinario', 'extraordinario', 'fundo_reserva'];

const TIPO_BUSCA_LABELS: Record<TipoBuscaArrecadacao, string> = {
  data_pagamento: 'Data de pagamento (Liquidação)',
  referencia_emissao: 'Referência da emissão do boleto (Competência)',
};

/**
 * Consulta real do Relatório de Arrecadações Completas (015A) para 1 condomínio,
 * executando apenas uma leitura de cobranças e despesas liquidadas no período
 * e separando os resultados para cada saldo contábil selecionado no mesmo relatório.
 * Suporta busca por data de pagamento (liquidação) ou por referência da emissão do boleto (competência/vencimento).
 */
export async function fetchRelatorio015ACompletoPorSaldos(
  accessToken: string,
  options: FetchRelatorio015APorSaldosOptions
): Promise<RelatorioArrecadacoesCompletasResultado> {
  const {
    dataInicioIso,
    dataFimIso,
    gruposSaldo,
    condominio,
    tipoBusca = 'data_pagamento',
    onProgress,
  } = options;
  const tipoBuscaLabel = TIPO_BUSCA_LABELS[tipoBusca] || TIPO_BUSCA_LABELS.data_pagamento;
  const baseUrl = getEdgeFunctionUrl();

  const gruposOrdenados = ORDEM_GRUPOS_SALDO.filter((g) => gruposSaldo.includes(g));
  const selectedSet = new Set<GrupoSaldoRelatorio>(gruposOrdenados);

  const parseIsoParts = (iso: string): { y: number; m: number; d: number } => {
    const [yStr, mStr, dStr] = String(iso || '').split('-');
    return {
      y: parseInt(yStr, 10) || new Date().getFullYear(),
      m: parseInt(mStr, 10) || 1,
      d: parseInt(dStr, 10) || 1,
    };
  };

  const ini = parseIsoParts(dataInicioIso);
  const fim = parseIsoParts(dataFimIso);

  const pad2 = (n: number) => String(n).padStart(2, '0');
  const dtInicioIsoNorm = `${ini.y}-${pad2(ini.m)}-${pad2(ini.d)}`;
  const dtFimIsoNorm = `${fim.y}-${pad2(fim.m)}-${pad2(fim.d)}`;
  const dtInicioBr = `${pad2(ini.d)}/${pad2(ini.m)}/${ini.y}`;
  const dtFimBr = `${pad2(fim.d)}/${pad2(fim.m)}/${fim.y}`;
  // Formato padrão oficial da API Superlógica v2: MM/DD/AAAA
  const dtInicioUs = `${pad2(ini.m)}/${pad2(ini.d)}/${ini.y}`;
  const dtFimUs = `${pad2(fim.m)}/${pad2(fim.d)}/${fim.y}`;
  const periodoLabel = `${dtInicioBr} a ${dtFimBr}`;

  const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

  const normalizeText = (txt: any): string =>
    String(txt || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();

  const parseSignedNumber = (v: any): number => {
    if (v === null || v === undefined || v === '') return 0;
    if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
    let str = String(v).trim().replace(/R\$/gi, '').trim();
    if (!str) return 0;
    const isParenNeg = /^\(.*\)$/.test(str);
    if (isParenNeg) str = str.slice(1, -1);
    let cleaned = str.replace(/\s+/g, '');
    if (cleaned.includes(',') && cleaned.includes('.')) {
      if (cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')) {
        cleaned = cleaned.replace(/\./g, '').replace(',', '.');
      } else {
        cleaned = cleaned.replace(/,/g, '');
      }
    } else if (cleaned.includes(',')) {
      cleaned = cleaned.replace(',', '.');
    }
    cleaned = cleaned.replace(/[^0-9.-]/g, '');
    const num = parseFloat(cleaned);
    if (!Number.isFinite(num)) return 0;
    return isParenNeg ? -Math.abs(num) : num;
  };

  const parseAbsNumber = (v: any): number => Math.abs(parseSignedNumber(v));

  const parseSuperlogicaDateToIso = (dateStr: any): string | null => {
    if (!dateStr || typeof dateStr !== 'string') return null;
    const raw = dateStr.trim().split(/[T ]/)[0];
    if (!raw) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;

    const parts = raw.split('/');
    if (parts.length !== 3) return null;
    const p0 = parseInt(parts[0], 10);
    const p1 = parseInt(parts[1], 10);
    const p2 = parseInt(parts[2], 10);
    if (!Number.isFinite(p0) || !Number.isFinite(p1) || !Number.isFinite(p2) || p2 < 1990) {
      return null;
    }

    if (p0 > 12 && p1 >= 1 && p1 <= 12) return `${p2}-${pad2(p1)}-${pad2(p0)}`;
    if (p1 > 12 && p0 >= 1 && p0 <= 12) return `${p2}-${pad2(p0)}-${pad2(p1)}`;
    // Padrão Superlógica: MM/DD/YYYY
    if (p0 >= 1 && p0 <= 12 && p1 >= 1 && p1 <= 31) return `${p2}-${pad2(p0)}-${pad2(p1)}`;
    return null;
  };

  const isDateInRange = (dateStr: any): boolean => {
    const iso = parseSuperlogicaDateToIso(dateStr);
    if (!iso) return false;
    return iso >= dtInicioIsoNorm && iso <= dtFimIsoNorm;
  };

  const matchesGrupoByText = (grupo: GrupoSaldoRelatorio, txt: any): boolean => {
    const s = normalizeText(txt);
    if (!s) return false;
    if (grupo === 'fundo_reserva') {
      return (
        s.includes('fundo de reserva') ||
        s.includes('fundo reserva') ||
        s.includes('f. reserva') ||
        s.includes('f.reserva') ||
        s.includes('f. de reserva') ||
        s.includes('taxa de reserva') ||
        s.includes('fundo_reserva') ||
        /\bfdr\b/.test(s)
      );
    }
    if (grupo === 'extraordinario') {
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
    }
    return (
      s === 'ordinario' ||
      (!s.includes('extraordinari') && s.includes('ordinari')) ||
      s.includes('cota condominial')
    );
  };

  const resolveGrupoForLine = (params: {
    idGrupoSaldo?: any;
    nomeGrupoSaldo?: any;
    descricao?: any;
  }): GrupoSaldoRelatorio | null => {
    const idGs = String(params.idGrupoSaldo ?? '').trim();
    if (idGs) {
      if (idGs === '1') return 'ordinario';
      if (idGs === '2') return 'extraordinario';
      if (idGs === '3') return 'fundo_reserva';
      return null;
    }

    const ordemTexto: GrupoSaldoRelatorio[] = ['fundo_reserva', 'extraordinario', 'ordinario'];
    const nomeGs = String(params.nomeGrupoSaldo ?? '').trim();
    if (nomeGs) {
      for (const g of ordemTexto) {
        if (matchesGrupoByText(g, nomeGs)) return g;
      }
    }
    const desc = String(params.descricao ?? '').trim();
    if (desc) {
      for (const g of ordemTexto) {
        if (matchesGrupoByText(g, desc)) return g;
      }
    }
    return null;
  };

  const extractArrayFromResponse = (data: any): any[] => {
    if (!data) return [];
    if (Array.isArray(data)) return data;
    if (Array.isArray(data.data)) return data.data;
    if (Array.isArray(data.itens)) return data.itens;
    if (Array.isArray(data.cobrancas)) return data.cobrancas;
    if (Array.isArray(data.despesas)) return data.despesas;
    if (typeof data === 'object') {
      const vals = Object.values(data).filter(
        (v) => v && typeof v === 'object' && !Array.isArray(v)
      );
      if (vals.length > 0 && !data.status && !data.error) return vals;
    }
    return [];
  };

  const fetchJson = async (url: string): Promise<any> => {
    const res = await fetch(url, {
      method: 'GET',
      headers: getSuperlogicaHeaders(accessToken),
    });
    const rawText = await res.text();
    try {
      return JSON.parse(rawText);
    } catch {
      return null;
    }
  };

  type GrupoBucket = {
    grupoSaldo: GrupoSaldoRelatorio;
    totalReceitas: number;
    totalDespesas: number;
    contasMap: Map<string, Relatorio015AContaResumo>;
    receitasItens: Array<{
      unidade: string;
      documento: string;
      dataLiquidacao: string;
      dataReferencia?: string;
      descricao: string;
      tipoOrigem: string;
      valor: number;
    }>;
    despesasItens: Array<{
      unidade: string;
      documento: string;
      dataLiquidacao: string;
      dataReferencia?: string;
      descricao: string;
      tipoOrigem: string;
      valor: number;
    }>;
  };

  const buckets = new Map<GrupoSaldoRelatorio, GrupoBucket>();
  for (const g of gruposOrdenados) {
    buckets.set(g, {
      grupoSaldo: g,
      totalReceitas: 0,
      totalDespesas: 0,
      contasMap: new Map<string, Relatorio015AContaResumo>(),
      receitasItens: [],
      despesasItens: [],
    });
  }

  const addContaResumo = (
    bucket: GrupoBucket,
    contaCodigo: string,
    descricao: string,
    receita: number,
    despesa: number
  ) => {
    const meta = GRUPO_SALDO_META[bucket.grupoSaldo];
    const codeClean = String(contaCodigo || '').trim() || '-';
    const descClean = String(descricao || '').trim() || codeClean;
    const key = `${codeClean}::${normalizeText(descClean)}`;
    const existing = bucket.contasMap.get(key) || {
      conta: codeClean,
      descricao: descClean,
      idGrupoSaldo: meta.id,
      grupoSaldoNome: meta.nome,
      receitas: 0,
      despesas: 0,
      saldo: 0,
      quantidade: 0,
    };
    existing.receitas = round2(existing.receitas + receita);
    existing.despesas = round2(existing.despesas + despesa);
    existing.saldo = round2(existing.receitas - existing.despesas);
    existing.quantidade += 1;
    bucket.contasMap.set(key, existing);
  };

  const MAX_PAGES = 20;
  const idCond = String(condominio.id).trim();
  const condNome = condominio.nome || `Condomínio #${idCond}`;

  let completedSteps = 0;
  onProgress?.(0, 2, `Consultando receitas e despesas de ${condNome}...`);

  const formatMesAnoFromDate = (dateStr: any): string => {
    const iso = parseSuperlogicaDateToIso(dateStr);
    if (!iso) return '';
    const [yyyy, mm] = iso.split('-');
    return yyyy && mm ? `${mm}/${yyyy}` : '';
  };

  const consultarReceitas = async () => {
    const fetchCobrancasPorFiltro = async (filtrarPorApi: string): Promise<Map<string, any>> => {
      const map = new Map<string, any>();
      const queryBase =
        `acao=cobranca/index&idCondominio=${encodeURIComponent(idCond)}` +
        `&status=liquidadas&filtrarpor=${encodeURIComponent(filtrarPorApi)}` +
        `&comDadosDasContasEReceitas=1&comComposicoes=1&apenasColunasPrincipais=0` +
        `&dtInicio=${encodeURIComponent(dtInicioUs)}&dtFim=${encodeURIComponent(dtFimUs)}`;

      for (let page = 1; page <= MAX_PAGES; page++) {
        const data = await fetchJson(`${baseUrl}?${queryBase}&itensPorPagina=50&pagina=${page}`);
        const list = extractArrayFromResponse(data);
        if (list.length === 0) break;

        let addedInPage = 0;
        for (const item of list) {
          const recbId = String(
            item.id_recebimento_recb ??
              item.ID_RECEBIMENTO_RECB ??
              item.st_documento_recb ??
              `${item.id_unidade_uni || ''}_${item.dt_vencimento_recb || ''}_${item.vl_liquidado_recb || ''}_${page}_${addedInPage}`
          );
          if (!map.has(recbId)) {
            map.set(recbId, item);
            addedInPage += 1;
          }
        }
        if (list.length < 50 || addedInPage === 0) break;
      }
      return map;
    };

    let cobrancaById: Map<string, any>;
    if (tipoBusca === 'referencia_emissao') {
      cobrancaById = await fetchCobrancasPorFiltro('competencia');
      const hasMatchInComp = Array.from(cobrancaById.values()).some((item) => {
        if (item.dt_cancelamento_recb && String(item.dt_cancelamento_recb).trim() !== '') return false;
        const dtComp =
          item.dt_competencia_recb ||
          item.DT_COMPETENCIA_RECB ||
          item.dt_vencimento_recb ||
          item.DT_VENCIMENTO_RECB ||
          '';
        return Boolean(dtComp && isDateInRange(dtComp));
      });
      if (!hasMatchInComp) {
        const byVenc = await fetchCobrancasPorFiltro('vencimento');
        if (byVenc.size > 0) {
          cobrancaById = byVenc;
        }
      }
    } else {
      cobrancaById = await fetchCobrancasPorFiltro('liquidacao');
    }

    for (const item of cobrancaById.values()) {
      if (item.dt_cancelamento_recb && String(item.dt_cancelamento_recb).trim() !== '') {
        continue;
      }

      const dtLiq = item.dt_liquidacao_recb || item.dt_recebimento_recb || item.dt_baixa_recb || '';
      const dtBoletoRef =
        item.dt_competencia_recb ||
        item.DT_COMPETENCIA_RECB ||
        item.dt_vencimento_recb ||
        item.DT_VENCIMENTO_RECB ||
        '';

      if (tipoBusca === 'referencia_emissao') {
        if (!dtBoletoRef || !isDateInRange(dtBoletoRef)) continue;
      } else {
        if (!dtLiq || !isDateInRange(dtLiq)) continue;
      }

      const dtRef = dtLiq || dtBoletoRef;
      const dataReferenciaLabel = formatMesAnoFromDate(dtBoletoRef);

      const vlLiquidadoTotal = parseAbsNumber(
        item.vl_liquidado_recb ?? item.vl_total_recb ?? item.vl_emitido_recb ?? 0
      );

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
        idGs: string;
        nomeGs: string;
        valor: number;
      }> = [];

      if (Array.isArray(receitaApropriacao) && receitaApropriacao.length > 0) {
        for (const ap of receitaApropriacao) {
          const val = parseSignedNumber(
            ap.total_receita ?? ap.TOTAL_RECEITA ?? ap.vl_total ?? ap.vl_valor ?? ap.vl_valor_rec ?? 0
          );
          if (Math.abs(val) < 0.001) continue;
          linhas.push({
            conta: String(ap.st_conta_cont || ap.ST_CONTA_CONT || '').trim(),
            desc: String(
              ap.st_descricao_cont || ap.ST_DESCRICAO_CONT || ap.st_descricao_rec || ap.descricao || ''
            ).trim(),
            idGs: String(ap.id_gruposaldo_gs ?? ap.ID_GRUPOSALDO_GS ?? '').trim(),
            nomeGs: String(
              ap.st_nomegruposaldo_gs ?? ap.ST_NOMEGRUPOSALDO_GS ?? ap.st_grupo_saldo ?? ''
            ).trim(),
            valor: val,
          });
        }
      } else if (Array.isArray(composicoes) && composicoes.length > 0) {
        for (const comp of composicoes) {
          const val = parseSignedNumber(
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
            idGs: String(comp.id_gruposaldo_gs ?? comp.ID_GRUPOSALDO_GS ?? '').trim(),
            nomeGs: String(
              comp.st_nomegruposaldo_gs ??
                comp.ST_NOMEGRUPOSALDO_GS ??
                comp.st_grupo_saldo ??
                comp.nm_grupo_saldo ??
                ''
            ).trim(),
            valor: val,
          });
        }
      } else if (vlLiquidadoTotal > 0) {
        const mainDesc = `${item.st_label_recb || ''} ${item.st_observacao_recb || ''} ${item.nm_taxa_recb || ''} ${item.st_descricao_recb || ''}`.trim();
        linhas.push({
          conta: String(item.st_conta_cont || '').trim(),
          desc: mainDesc || 'Cobrança',
          idGs: String(item.id_gruposaldo_gs ?? '').trim(),
          nomeGs: String(item.st_nomegruposaldo_gs ?? '').trim(),
          valor: vlLiquidadoTotal,
        });
      }

      for (const linha of linhas) {
        const resolved = resolveGrupoForLine({
          idGrupoSaldo: linha.idGs,
          nomeGrupoSaldo: linha.nomeGs,
          descricao: linha.desc,
        });
        if (!resolved || !selectedSet.has(resolved)) continue;

        const bucket = buckets.get(resolved)!;
        const val = round2(linha.valor);
        bucket.totalReceitas = round2(bucket.totalReceitas + val);
        addContaResumo(bucket, linha.conta, linha.desc, val, 0);
        bucket.receitasItens.push({
          unidade: String(item.unidade || item.st_unidade_uni || item.id_unidade_uni || '-'),
          documento: String(item.st_documento_recb || item.id_recebimento_recb || '-'),
          dataLiquidacao: dtRef,
          dataReferencia: dataReferenciaLabel || undefined,
          descricao: `${linha.conta ? `${linha.conta} - ` : ''}${linha.desc}`,
          tipoOrigem: 'Receita',
          valor: val,
        });
      }
    }

    completedSteps += 1;
    onProgress?.(completedSteps, 2, `Receitas de ${condNome} processadas`);
  };

  const consultarDespesas = async () => {
    const fetchDespesasPorFiltro = async (filtrarPorApi: string): Promise<any[]> => {
      const seenDesp = new Set<string>();
      const listRes: any[] = [];
      const queryBase =
        `acao=despesas&idCondominio=${encodeURIComponent(idCond)}` +
        `&comStatus=liquidadas&filtrarpor=${encodeURIComponent(filtrarPorApi)}` +
        `&dtInicio=${encodeURIComponent(dtInicioUs)}&dtFim=${encodeURIComponent(dtFimUs)}`;

      for (let page = 1; page <= MAX_PAGES; page++) {
        const data = await fetchJson(`${baseUrl}?${queryBase}&itensPorPagina=50&pagina=${page}`);
        const list = extractArrayFromResponse(data);
        if (list.length === 0) break;

        let addedInPage = 0;
        for (const d of list) {
          const key = String(d.id_pagamentodespesa_pdes ?? d.id_despesa_des ?? d.id ?? `${page}_${addedInPage}`);
          if (!seenDesp.has(key)) {
            seenDesp.add(key);
            listRes.push(d);
            addedInPage += 1;
          }
        }
        if (list.length < 50 || addedInPage === 0) break;
      }
      return listRes;
    };

    let usedDespFallbackVencimento = false;
    let allDesp: any[];
    if (tipoBusca === 'referencia_emissao') {
      allDesp = await fetchDespesasPorFiltro('competencia');
      if (allDesp.length === 0) {
        allDesp = await fetchDespesasPorFiltro('vencimento');
        usedDespFallbackVencimento = true;
      }
    } else {
      allDesp = await fetchDespesasPorFiltro('liquidacao');
    }

    for (const d of allDesp) {
      const parcelas =
        Array.isArray(d.despesa_parcela) && d.despesa_parcela.length > 0
          ? d.despesa_parcela
          : [d];

      for (const p of parcelas) {
        const dtLiq =
          p.dt_liquidacao_pdes ||
          d.dt_liquidacao_pdes ||
          p.dt_pagamento_pdes ||
          d.dt_liquidacao_des ||
          '';
        const dtVenc = p.dt_vencimento_pdes || d.dt_vencimento_pdes || d.dt_despesa_des || '';
        const dtComp = p.dt_competencia_pdes || d.dt_competencia_des || '';

        if (tipoBusca === 'referencia_emissao') {
          if (dtComp) {
            if (!isDateInRange(dtComp)) continue;
          } else if (usedDespFallbackVencimento && dtVenc && !isDateInRange(dtVenc)) {
            continue;
          }
        } else {
          if (dtLiq && !isDateInRange(dtLiq)) continue;
        }

        const dtRef = dtLiq || dtVenc;
        const dataReferenciaLabel = formatMesAnoFromDate(dtComp || dtVenc);

        const valorFinal = Math.abs(
          parseSignedNumber(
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

        if (aprops.length > 0) {
          for (const ap of aprops) {
            const conta = String(ap.st_conta_cont || ap.ST_CONTA_CONT || '').trim();
            const desc = String(
              ap.st_descricao_cont || ap.ST_DESCRICAO_CONT || ap.st_complemento_apro || ''
            ).trim();
            const idGs = String(ap.id_gruposaldo_gs ?? ap.ID_GRUPOSALDO_GS ?? '').trim();
            const nomeGs = String(ap.st_nomegruposaldo_gs ?? ap.ST_NOMEGRUPOSALDO_GS ?? '').trim();
            const especial = String(ap.fl_especial_apro ?? ap.FL_ESPECIAL_APRO ?? '0') === '1';
            const rawVal = parseSignedNumber(ap.vl_valor_apro ?? ap.VL_VALOR_APRO ?? ap.vl_valor ?? 0);

            let valPago = 0;
            if (!especial && Math.abs(rawVal) <= 1.0001 && valorFinal > 0) {
              const prop = Math.abs(rawVal) > 0 ? Math.abs(rawVal) : 1 / aprops.length;
              valPago = round2(prop * valorFinal);
            } else if (especial) {
              valPago = 0;
            } else if (Math.abs(rawVal) > 0) {
              valPago = round2(Math.abs(rawVal));
            } else if (valorFinal > 0) {
              const prop = parseAbsNumber(ap.nm_proporcao_apro ?? ap.NM_PROPORCAO_APRO ?? 0);
              const fator = prop > 0 ? (prop > 1 ? prop / 100 : prop) : 1 / aprops.length;
              valPago = round2(valorFinal * fator);
            }

            if (valPago === 0) continue;

            const resolved = resolveGrupoForLine({
              idGrupoSaldo: idGs,
              nomeGrupoSaldo: nomeGs,
              descricao: desc,
            });
            if (!resolved || !selectedSet.has(resolved)) continue;

            const bucket = buckets.get(resolved)!;
            bucket.totalDespesas = round2(bucket.totalDespesas + valPago);
            addContaResumo(bucket, conta, desc, 0, valPago);
            bucket.despesasItens.push({
              unidade: String(d.st_nome_con || d.st_fantasia_con || p.st_nome_con || '-'),
              documento: String(d.st_documento_des || p.id_pagamentodespesa_pdes || d.id_despesa_des || '-'),
              dataLiquidacao: dtRef,
              dataReferencia: dataReferenciaLabel || undefined,
              descricao: `${conta ? `${conta} - ` : ''}${desc}${ap.st_complemento_apro ? ` (${ap.st_complemento_apro})` : ''}`,
              tipoOrigem: 'Despesa',
              valor: -valPago,
            });
          }
        } else if (valorFinal > 0) {
          const conta = String(d.st_conta_cont || '').trim();
          const desc = String(d.st_descricao_cont || d.st_complemento_des || '').trim();
          const resolved = resolveGrupoForLine({
            idGrupoSaldo: d.id_gruposaldo_gs,
            nomeGrupoSaldo: d.st_nomegruposaldo_gs,
            descricao: desc,
          });
          if (!resolved || !selectedSet.has(resolved)) continue;

          const bucket = buckets.get(resolved)!;
          bucket.totalDespesas = round2(bucket.totalDespesas + valorFinal);
          addContaResumo(bucket, conta, desc, 0, valorFinal);
          bucket.despesasItens.push({
            unidade: String(d.st_nome_con || '-'),
            documento: String(d.st_documento_des || d.id_despesa_des || '-'),
            dataLiquidacao: dtRef,
            dataReferencia: dataReferenciaLabel || undefined,
            descricao: `${conta ? `${conta} - ` : ''}${desc}`,
            tipoOrigem: 'Despesa',
            valor: -valorFinal,
          });
        }
      }
    }

    completedSteps += 1;
    onProgress?.(completedSteps, 2, `Despesas de ${condNome} processadas`);
  };

  await Promise.all([
    consultarReceitas().catch(() => undefined),
    consultarDespesas().catch(() => undefined),
  ]);

  const secoesPorSaldo: RelatorioFundoReservaItem[] = gruposOrdenados.map((g) => {
    const bucket = buckets.get(g)!;
    const meta = GRUPO_SALDO_META[g];
    const totalReceitas = round2(bucket.totalReceitas);
    const totalDespesas = round2(bucket.totalDespesas);
    const saldoPeriodo = round2(totalReceitas - totalDespesas);
    const contasEncontradas = Array.from(bucket.contasMap.values()).sort((a, b) => {
      const aIsRec = a.receitas !== 0 && a.despesas === 0;
      const bIsRec = b.receitas !== 0 && b.despesas === 0;
      if (aIsRec !== bIsRec) return aIsRec ? -1 : 1;
      return (
        a.conta.localeCompare(b.conta, 'pt-BR', { numeric: true }) ||
        a.descricao.localeCompare(b.descricao, 'pt-BR')
      );
    });

    return {
      idCondominio: idCond,
      condominioNome: condNome,
      cnpj: condominio.cnpj || '',
      mesSelecionado: periodoLabel,
      periodoLabel,
      grupoSaldo: g,
      grupoSaldoNome: meta.nome,
      valorTotalArrecadado: totalReceitas,
      totalReceitas,
      totalDespesas,
      saldoPeriodo,
      contasEncontradas,
      itensDetalhados: [...bucket.receitasItens, ...bucket.despesasItens],
    };
  });

  const totalReceitasGeral = round2(
    secoesPorSaldo.reduce((acc, s) => acc + (s.totalReceitas ?? s.valorTotalArrecadado ?? 0), 0)
  );
  const totalDespesasGeral = round2(
    secoesPorSaldo.reduce((acc, s) => acc + (s.totalDespesas ?? 0), 0)
  );
  const totalSaldoGeral = round2(totalReceitasGeral - totalDespesasGeral);

  return {
    idCondominio: idCond,
    condominioNome: condNome,
    cnpj: condominio.cnpj || '',
    periodoLabel,
    tipoBusca,
    tipoBuscaLabel,
    gruposSelecionados: gruposOrdenados,
    secoesPorSaldo,
    totalReceitasGeral,
    totalDespesasGeral,
    totalSaldoGeral,
  };
}

/**
 * Alias de compatibilidade legado (redireciona para o motor real 015A usando o mês completo).
 */
export async function fetchRelatorio004BArrecadacao(
  accessToken: string,
  options: FetchRelatorio004BOptions
) {
  const [anoStr, mesStr] = String(options.mesAno || '').split('-');
  const ano = parseInt(anoStr, 10) || new Date().getFullYear();
  const mes = parseInt(mesStr, 10) || new Date().getMonth() + 1;
  const ultimoDia = new Date(ano, mes, 0).getDate();
  const dataInicioIso = `${ano}-${String(mes).padStart(2, '0')}-01`;
  const dataFimIso = `${ano}-${String(mes).padStart(2, '0')}-${String(ultimoDia).padStart(2, '0')}`;

  return fetchRelatorio015AReceitasDespesas(accessToken, {
    dataInicioIso,
    dataFimIso,
    grupoSaldo: options.grupoSaldo,
    condominiosList: options.condominiosList,
    onProgress: options.onProgress,
  });
}

