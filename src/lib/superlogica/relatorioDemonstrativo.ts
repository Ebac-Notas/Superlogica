import { getEdgeFunctionUrl } from '../supabase';
import { queuedSuperlogicaFetch as fetch } from '../superlogicaQueue';
import {
  CondominioItem,
  DemonstrativoAcumuladoMes,
  DemonstrativoAcumuladoLinha,
  DemonstrativoAcumuladoResultado,
  GrupoSaldoRelatorio,
} from '../../types';
import { normalizeSearchText } from '../stringUtils';
import { getSuperlogicaHeaders } from './core';
import { ORDEM_GRUPOS_SALDO } from './relatorio015A';

export interface FetchDemonstrativoAcumuladoOptions {
  condominio: CondominioItem;
  mesInicio: string; // YYYY-MM (ex: "2025-11")
  mesFim: string; // YYYY-MM (ex: "2026-10")
  dataInicioIso?: string; // YYYY-MM-DD (opcional; quando informado, delimita o início exato)
  dataFimIso?: string; // YYYY-MM-DD (opcional; quando informado, delimita o fim exato)
  gruposSaldo?: GrupoSaldoRelatorio[];
  signal?: AbortSignal;
  onProgress?: (processed: number, total: number, currentLabel: string) => void;
}

const MESES_ABREV_PT = [
  'JAN',
  'FEV',
  'MAR',
  'ABR',
  'MAI',
  'JUN',
  'JUL',
  'AGO',
  'SET',
  'OUT',
  'NOV',
  'DEZ',
];

/**
 * Consulta o Demonstrativo Acumulado mês a mês (Receitas e Despesas por conta contábil)
 * para 1 condomínio em um intervalo de até 12 meses consecutivos, usando dados reais liquidados
 * de `cobranca/index` e `despesas` via proxy Superlógica.
 */
export async function fetchDemonstrativoAcumuladoMensal(
  accessToken: string,
  options: FetchDemonstrativoAcumuladoOptions
): Promise<DemonstrativoAcumuladoResultado> {
  const { condominio, mesInicio, mesFim, dataInicioIso, dataFimIso, signal, onProgress } = options;
  const baseUrl = getEdgeFunctionUrl();

  const pad2 = (n: number) => String(n).padStart(2, '0');
  const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

  const isIsoDate = (v?: string): v is string => Boolean(v && /^\d{4}-\d{2}-\d{2}$/.test(v.trim()));
  const formatIsoBr = (iso: string): string => {
    const [y, m, d] = iso.split('-');
    return `${d}/${m}/${y}`;
  };

  const validStartIso = isIsoDate(dataInicioIso) ? dataInicioIso.trim() : undefined;
  const validEndIso = isIsoDate(dataFimIso) ? dataFimIso.trim() : undefined;

  if (validStartIso && validEndIso && validEndIso < validStartIso) {
    throw new Error('A data final deve ser igual ou posterior à data inicial.');
  }

  const parseYearMonth = (ym: string): { y: number; m: number } | null => {
    const match = String(ym || '').trim().match(/^(\d{4})-(\d{2})$/);
    if (!match) return null;
    const y = parseInt(match[1], 10);
    const m = parseInt(match[2], 10);
    if (y < 2000 || y > 2100 || m < 1 || m > 12) return null;
    return { y, m };
  };

  const iniYm = parseYearMonth(validStartIso ? validStartIso.slice(0, 7) : mesInicio);
  const fimYm = parseYearMonth(validEndIso ? validEndIso.slice(0, 7) : mesFim);
  if (!iniYm || !fimYm) {
    throw new Error('Período inválido. Informe data inicial e data final válidas.');
  }

  const totalMonthsDiff = (fimYm.y - iniYm.y) * 12 + (fimYm.m - iniYm.m) + 1;
  if (totalMonthsDiff < 1) {
    throw new Error('A data final deve ser igual ou posterior à data inicial.');
  }
  if (totalMonthsDiff > 12) {
    throw new Error('Selecione no máximo 12 meses consecutivos para manter o demonstrativo compacto.');
  }

  const meses: DemonstrativoAcumuladoMes[] = [];
  for (let i = 0; i < totalMonthsDiff; i++) {
    const d = new Date(iniYm.y, iniYm.m - 1 + i, 1);
    const y = d.getFullYear();
    const m = d.getMonth() + 1;
    const lastDay = new Date(y, m, 0).getDate();
    const monthStart = `${y}-${pad2(m)}-01`;
    const monthEnd = `${y}-${pad2(m)}-${pad2(lastDay)}`;
    const inicioIso = i === 0 && validStartIso ? validStartIso : monthStart;
    const fimIso = i === totalMonthsDiff - 1 && validEndIso ? validEndIso : monthEnd;
    meses.push({
      key: `${y}-${pad2(m)}`,
      label: `${MESES_ABREV_PT[m - 1]}/${y}`,
      inicioIso,
      fimIso,
    });
  }

  const isFullMonthRange =
    meses[0].inicioIso.endsWith('-01') &&
    (() => {
      const last = meses[meses.length - 1];
      const [ly, lm] = last.key.split('-').map(Number);
      const lastDay = new Date(ly, lm, 0).getDate();
      return last.fimIso === `${ly}-${pad2(lm)}-${pad2(lastDay)}`;
    })();

  const periodoLabel = isFullMonthRange
    ? meses.length === 1
      ? meses[0].label
      : `${meses[0].label} a ${meses[meses.length - 1].label}`
    : `${formatIsoBr(meses[0].inicioIso)} a ${formatIsoBr(meses[meses.length - 1].fimIso)}`;

  const normalizeText = (txt: any): string =>
    String(txt || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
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
    if (signal?.aborted) {
      throw new DOMException('Consulta cancelada pelo usuário.', 'AbortError');
    }
    const res = await fetch(url, {
      method: 'GET',
      headers: getSuperlogicaHeaders(accessToken),
      signal,
    });
    const rawText = await res.text();
    try {
      return JSON.parse(rawText);
    } catch {
      return null;
    }
  };

  const cleanDescricao = (contaCodigo: string, rawDesc: string): string => {
    let desc = String(rawDesc || '').replace(/\s+/g, ' ').trim();
    if (contaCodigo && contaCodigo !== '-') {
      const escapedCode = contaCodigo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      desc = desc.replace(new RegExp(`^${escapedCode}\\s*[-–—:]\\s*`, 'i'), '').trim();
    }
    return desc || contaCodigo || 'Sem descrição';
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

  type SaldoBucket = GrupoSaldoRelatorio | 'outros';

  const classifySaldoBucket = (params: {
    idGrupoSaldo?: any;
    nomeGrupoSaldo?: any;
    descricao?: any;
  }): SaldoBucket => {
    const idGs = String(params.idGrupoSaldo ?? '').trim();
    if (idGs) {
      if (idGs === '1') return 'ordinario';
      if (idGs === '2') return 'extraordinario';
      if (idGs === '3') return 'fundo_reserva';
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

    // Se veio um id de grupo de saldo desconhecido (!= 1,2,3) sem texto identificável, preserva em 'outros'
    // (entra quando todos os saldos estão marcados e é dispensado ao filtrar por um saldo específico).
    if (idGs && idGs !== '0') return 'outros';

    // Padrão oficial Superlógica quando não há grupo de saldo explícito: Ordinário (1)
    return 'ordinario';
  };

  type AcumuladorRow = {
    conta: string;
    descricao: string;
    tipo: 'receita' | 'despesa';
    valoresPorMes: Record<string, number>;
    valoresPorSaldo: Partial<Record<SaldoBucket, Record<string, number>>>;
  };

  const receitasMap = new Map<string, AcumuladorRow>();
  const despesasMap = new Map<string, AcumuladorRow>();

  const addValor = (
    tipo: 'receita' | 'despesa',
    monthKey: string,
    rawConta: string,
    rawDesc: string,
    valor: number,
    saldoBucket: SaldoBucket
  ) => {
    const val = round2(valor);
    if (Math.abs(val) < 0.005) return;

    const contaClean = String(rawConta || '').trim();
    const descClean = cleanDescricao(contaClean, rawDesc);
    const map = tipo === 'receita' ? receitasMap : despesasMap;

    // Agrupa por código contábil quando existir (evita duplicação por variações de complemento)
    const rowKey = contaClean ? `code::${contaClean}` : `desc::${normalizeText(descClean)}`;

    let existing = map.get(rowKey);
    if (!existing) {
      const valoresPorMes: Record<string, number> = {};
      for (const m of meses) valoresPorMes[m.key] = 0;
      existing = {
        conta: contaClean || '-',
        descricao: descClean,
        tipo,
        valoresPorMes,
        valoresPorSaldo: {},
      };
      map.set(rowKey, existing);
    } else if (
      (!existing.descricao || existing.descricao === existing.conta || existing.descricao === 'Sem descrição') &&
      descClean &&
      descClean !== existing.conta
    ) {
      existing.descricao = descClean;
    }

    existing.valoresPorMes[monthKey] = round2((existing.valoresPorMes[monthKey] || 0) + val);

    if (!existing.valoresPorSaldo[saldoBucket]) {
      const initBucket: Record<string, number> = {};
      for (const m of meses) initBucket[m.key] = 0;
      existing.valoresPorSaldo[saldoBucket] = initBucket;
    }
    const bucketMonths = existing.valoresPorSaldo[saldoBucket]!;
    bucketMonths[monthKey] = round2((bucketMonths[monthKey] || 0) + val);
  };

  const idCond = String(condominio.id).trim();
  const condNome = condominio.nome || `Condomínio #${idCond}`;
  const MAX_PAGES = 20;

  let processedMonths = 0;
  onProgress?.(0, meses.length, `Iniciando consulta (${meses.length} ${meses.length === 1 ? 'mês' : 'meses'})...`);

  const processSingleMonth = async (mes: DemonstrativoAcumuladoMes) => {
    if (signal?.aborted) {
      throw new DOMException('Consulta cancelada pelo usuário.', 'AbortError');
    }

    const [startY, startM, startD] = mes.inicioIso.split('-');
    const [endY, endM, endD] = mes.fimIso.split('-');
    const dtInicioUs = `${startM}/${startD}/${startY}`;
    const dtFimUs = `${endM}/${endD}/${endY}`;

    const isDateInMonth = (dateStr: any): boolean => {
      const iso = parseSuperlogicaDateToIso(dateStr);
      if (!iso) return false;
      return iso >= mes.inicioIso && iso <= mes.fimIso;
    };

    const fetchReceitasMes = async () => {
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

      for (const item of cobrancaById.values()) {
        if (item.dt_cancelamento_recb && String(item.dt_cancelamento_recb).trim() !== '') {
          continue;
        }
        const dtLiq = item.dt_liquidacao_recb || item.dt_recebimento_recb || item.dt_baixa_recb || '';
        if (!dtLiq || !isDateInMonth(dtLiq)) continue;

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

        if (Array.isArray(receitaApropriacao) && receitaApropriacao.length > 0) {
          for (const ap of receitaApropriacao) {
            const val = parseSignedNumber(
              ap.total_receita ?? ap.TOTAL_RECEITA ?? ap.vl_total ?? ap.vl_valor ?? ap.vl_valor_rec ?? 0
            );
            if (Math.abs(val) < 0.005) continue;
            const conta = String(ap.st_conta_cont || ap.ST_CONTA_CONT || '').trim();
            const desc = String(
              ap.st_descricao_cont || ap.ST_DESCRICAO_CONT || ap.st_descricao_rec || ap.descricao || ''
            ).trim();
            const bucket = classifySaldoBucket({
              idGrupoSaldo: ap.id_gruposaldo_gs ?? ap.ID_GRUPOSALDO_GS ?? item.id_gruposaldo_gs ?? item.ID_GRUPOSALDO_GS,
              nomeGrupoSaldo: ap.st_nomegruposaldo_gs ?? ap.ST_NOMEGRUPOSALDO_GS ?? ap.st_grupo_saldo ?? item.st_nomegruposaldo_gs,
              descricao: desc,
            });
            addValor('receita', mes.key, conta, desc, val, bucket);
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
            if (Math.abs(val) < 0.005) continue;
            const conta = String(comp.st_conta_cont || comp.ST_CONTA_CONT || '').trim();
            const desc = String(
              comp.st_descricao_cont ||
                comp.ST_DESCRICAO_CONT ||
                comp.st_descricao_comp ||
                comp.ST_DESCRICAO_COMP ||
                comp.st_nome_plc ||
                comp.descricao ||
                ''
            ).trim();
            const bucket = classifySaldoBucket({
              idGrupoSaldo: comp.id_gruposaldo_gs ?? comp.ID_GRUPOSALDO_GS ?? item.id_gruposaldo_gs ?? item.ID_GRUPOSALDO_GS,
              nomeGrupoSaldo:
                comp.st_nomegruposaldo_gs ??
                comp.ST_NOMEGRUPOSALDO_GS ??
                comp.st_grupo_saldo ??
                comp.nm_grupo_saldo ??
                item.st_nomegruposaldo_gs,
              descricao: desc,
            });
            addValor('receita', mes.key, conta, desc, val, bucket);
          }
        } else if (vlLiquidadoTotal > 0) {
          const conta = String(item.st_conta_cont || '').trim();
          const mainDesc = `${item.st_label_recb || ''} ${item.st_observacao_recb || ''} ${item.nm_taxa_recb || ''} ${item.st_descricao_recb || ''}`.trim();
          const bucket = classifySaldoBucket({
            idGrupoSaldo: item.id_gruposaldo_gs ?? item.ID_GRUPOSALDO_GS,
            nomeGrupoSaldo: item.st_nomegruposaldo_gs ?? item.ST_NOMEGRUPOSALDO_GS,
            descricao: mainDesc,
          });
          addValor('receita', mes.key, conta, mainDesc || 'Outras Receitas', vlLiquidadoTotal, bucket);
        }
      }
    };

    const fetchDespesasMes = async () => {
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
          const key = String(
            d.id_pagamentodespesa_pdes ?? d.id_despesa_des ?? d.id ?? `${page}_${addedInPage}`
          );
          if (!seenDesp.has(key)) {
            seenDesp.add(key);
            allDesp.push(d);
            addedInPage += 1;
          }
        }
        if (list.length < 50 || addedInPage === 0) break;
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
          if (dtLiq && !isDateInMonth(dtLiq)) continue;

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
              const bucket = classifySaldoBucket({
                idGrupoSaldo:
                  ap.id_gruposaldo_gs ??
                  ap.ID_GRUPOSALDO_GS ??
                  p.id_gruposaldo_gs ??
                  d.id_gruposaldo_gs,
                nomeGrupoSaldo:
                  ap.st_nomegruposaldo_gs ??
                  ap.ST_NOMEGRUPOSALDO_GS ??
                  p.st_nomegruposaldo_gs ??
                  d.st_nomegruposaldo_gs,
                descricao: desc,
              });
              addValor('despesa', mes.key, conta, desc, valPago, bucket);
            }
          } else if (valorFinal > 0) {
            const conta = String(d.st_conta_cont || '').trim();
            const desc = String(d.st_descricao_cont || d.st_complemento_des || '').trim();
            const bucket = classifySaldoBucket({
              idGrupoSaldo: p.id_gruposaldo_gs ?? d.id_gruposaldo_gs,
              nomeGrupoSaldo: p.st_nomegruposaldo_gs ?? d.st_nomegruposaldo_gs,
              descricao: desc,
            });
            addValor('despesa', mes.key, conta, desc || 'Outras Despesas', valorFinal, bucket);
          }
        }
      }
    };

    await Promise.all([fetchReceitasMes(), fetchDespesasMes()]);

    processedMonths += 1;
    onProgress?.(processedMonths, meses.length, `${mes.label} consolidado`);
  };

  // Processa em lotes de 3 meses em paralelo para rapidez sem sobrecarregar a API
  const BATCH_SIZE = 3;
  for (let i = 0; i < meses.length; i += BATCH_SIZE) {
    if (signal?.aborted) {
      throw new DOMException('Consulta cancelada pelo usuário.', 'AbortError');
    }
    const batch = meses.slice(i, i + BATCH_SIZE);
    await Promise.all(batch.map((m) => processSingleMonth(m)));
  }

  const buildLinhas = (map: Map<string, AcumuladorRow>): DemonstrativoAcumuladoLinha[] => {
    const linhas: DemonstrativoAcumuladoLinha[] = [];
    for (const row of map.values()) {
      let acumulado = 0;
      let hasMovement = false;
      for (const m of meses) {
        const v = round2(row.valoresPorMes[m.key] || 0);
        row.valoresPorMes[m.key] = v;
        if (Math.abs(v) >= 0.005) hasMovement = true;
        acumulado = round2(acumulado + v);
      }
      if (!hasMovement && Math.abs(acumulado) < 0.005) continue;
      linhas.push({
        conta: row.conta,
        descricao: row.descricao,
        tipo: row.tipo,
        valoresPorMes: row.valoresPorMes,
        valoresPorSaldo: row.valoresPorSaldo,
        acumulado,
        media: round2(acumulado / meses.length),
      });
    }

    return linhas.sort((a, b) => {
      const aHasCode = a.conta && a.conta !== '-';
      const bHasCode = b.conta && b.conta !== '-';
      if (aHasCode !== bHasCode) return aHasCode ? -1 : 1;
      const cmpCode = a.conta.localeCompare(b.conta, 'pt-BR', { numeric: true });
      if (cmpCode !== 0) return cmpCode;
      return a.descricao.localeCompare(b.descricao, 'pt-BR');
    });
  };

  const receitas = buildLinhas(receitasMap);
  const despesas = buildLinhas(despesasMap);

  const totaisReceitasPorMes: Record<string, number> = {};
  const totaisDespesasPorMes: Record<string, number> = {};
  const resultadoPorMes: Record<string, number> = {};

  let totalReceitasAcumulado = 0;
  let totalDespesasAcumulado = 0;

  for (const m of meses) {
    const totRec = round2(
      receitas.reduce((acc, r) => acc + (r.valoresPorMes[m.key] || 0), 0)
    );
    const totDesp = round2(
      despesas.reduce((acc, d) => acc + (d.valoresPorMes[m.key] || 0), 0)
    );
    totaisReceitasPorMes[m.key] = totRec;
    totaisDespesasPorMes[m.key] = totDesp;
    resultadoPorMes[m.key] = round2(totRec - totDesp);
    totalReceitasAcumulado = round2(totalReceitasAcumulado + totRec);
    totalDespesasAcumulado = round2(totalDespesasAcumulado + totDesp);
  }

  const totalReceitasMedia = round2(totalReceitasAcumulado / meses.length);
  const totalDespesasMedia = round2(totalDespesasAcumulado / meses.length);
  const resultadoAcumulado = round2(totalReceitasAcumulado - totalDespesasAcumulado);
  const resultadoMedia = round2(resultadoAcumulado / meses.length);

  const codeMatch = condNome.match(/^(\d{1,4})\s*[-–—]/);
  const codigoCondominio = codeMatch ? codeMatch[1] : idCond;

  const fullResultado: DemonstrativoAcumuladoResultado = {
    idCondominio: idCond,
    codigoCondominio,
    condominioNome: condNome,
    cnpj: condominio.cnpj || '',
    meses,
    periodoLabel,
    gruposSaldoSelecionados: [...ORDEM_GRUPOS_SALDO],
    receitas,
    despesas,
    totaisReceitasPorMes,
    totalReceitasAcumulado,
    totalReceitasMedia,
    totaisDespesasPorMes,
    totalDespesasAcumulado,
    totalDespesasMedia,
    resultadoPorMes,
    resultadoAcumulado,
    resultadoMedia,
  };

  if (options.gruposSaldo && options.gruposSaldo.length > 0) {
    return filterDemonstrativoAcumuladoPorSaldos(fullResultado, options.gruposSaldo);
  }

  return fullResultado;
}

/**
 * Filtra e recalcula um DemonstrativoAcumuladoResultado com base nos saldos marcados
 * (Ordinário, Extraordinário e/ou Fundo de Reserva). Quando todos os 3 estão marcados,
 * mantém todos os lançamentos (incluindo eventuais saldos auxiliares em 'outros').
 */
export function filterDemonstrativoAcumuladoPorSaldos(
  base: DemonstrativoAcumuladoResultado,
  gruposSaldo: GrupoSaldoRelatorio[]
): DemonstrativoAcumuladoResultado {
  const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
  const normalizedSelected = ORDEM_GRUPOS_SALDO.filter((g) => gruposSaldo.includes(g));
  const includeAll = normalizedSelected.length === ORDEM_GRUPOS_SALDO.length;
  const activeBuckets: Array<GrupoSaldoRelatorio | 'outros'> = includeAll
    ? [...ORDEM_GRUPOS_SALDO, 'outros']
    : normalizedSelected;

  const meses = base.meses || [];
  const monthDiv = Math.max(1, meses.length);

  const filterLinhas = (linhas: DemonstrativoAcumuladoLinha[]): DemonstrativoAcumuladoLinha[] => {
    const out: DemonstrativoAcumuladoLinha[] = [];
    for (const linha of linhas) {
      const valoresPorMes: Record<string, number> = {};
      let acumulado = 0;
      let hasMovement = false;

      for (const m of meses) {
        let valMes = 0;
        if (includeAll && !linha.valoresPorSaldo) {
          valMes = round2(linha.valoresPorMes[m.key] || 0);
        } else if (linha.valoresPorSaldo) {
          for (const b of activeBuckets) {
            valMes = round2(valMes + (linha.valoresPorSaldo[b]?.[m.key] || 0));
          }
        }
        valoresPorMes[m.key] = valMes;
        if (Math.abs(valMes) >= 0.005) hasMovement = true;
        acumulado = round2(acumulado + valMes);
      }

      if (!hasMovement && Math.abs(acumulado) < 0.005) continue;

      out.push({
        ...linha,
        valoresPorMes,
        acumulado,
        media: round2(acumulado / monthDiv),
      });
    }
    return out;
  };

  const receitas = filterLinhas(base.receitas);
  const despesas = filterLinhas(base.despesas);

  const totaisReceitasPorMes: Record<string, number> = {};
  const totaisDespesasPorMes: Record<string, number> = {};
  const resultadoPorMes: Record<string, number> = {};

  let totalReceitasAcumulado = 0;
  let totalDespesasAcumulado = 0;

  for (const m of meses) {
    const totRec = round2(
      receitas.reduce((acc, r) => acc + (r.valoresPorMes[m.key] || 0), 0)
    );
    const totDesp = round2(
      despesas.reduce((acc, d) => acc + (d.valoresPorMes[m.key] || 0), 0)
    );
    totaisReceitasPorMes[m.key] = totRec;
    totaisDespesasPorMes[m.key] = totDesp;
    resultadoPorMes[m.key] = round2(totRec - totDesp);
    totalReceitasAcumulado = round2(totalReceitasAcumulado + totRec);
    totalDespesasAcumulado = round2(totalDespesasAcumulado + totDesp);
  }

  const totalReceitasMedia = round2(totalReceitasAcumulado / monthDiv);
  const totalDespesasMedia = round2(totalDespesasAcumulado / monthDiv);
  const resultadoAcumulado = round2(totalReceitasAcumulado - totalDespesasAcumulado);
  const resultadoMedia = round2(resultadoAcumulado / monthDiv);

  return {
    ...base,
    gruposSaldoSelecionados: normalizedSelected,
    receitas,
    despesas,
    totaisReceitasPorMes,
    totalReceitasAcumulado,
    totalReceitasMedia,
    totaisDespesasPorMes,
    totalDespesasAcumulado,
    totalDespesasMedia,
    resultadoPorMes,
    resultadoAcumulado,
    resultadoMedia,
  };
}
