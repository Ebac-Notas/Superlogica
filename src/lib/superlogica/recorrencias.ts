import { getEdgeFunctionUrl } from '../supabase';
import { queuedSuperlogicaFetch as fetch } from '../superlogicaQueue';
import {
  CondominioItem,
  ContaAnalitica,
  DespesaItem,
  TipoRecorrencia,
  getFormaPagamentoNome,
  resolveTipoDocumentoId,
  DespesaRecorrentePendente,
  RecorrenciaControleItem,
  RecorrenciaControleTipo,
  RecorrenciaLinkedDespesa,
} from '../../types';
import { useDebugStore } from '../debugStore';
import { normalizeSearchText, sortCondominiosByClientCode } from '../stringUtils';
import { formatIsoToSuperlogicaMdy } from '../closingDateGuard';
import { getSuperlogicaHeaders, clearSuperlogicaCache } from './core';
import {
  isValidAnalyticalAccountCode,
  pickValidAnalyticalAccountCode,
  normalizeSuperlogicaDateToIso,
  cleanStr,
  formatConsumoNumber,
  normalizeUnidadeConsumo,
  fetchDespesaDetalhe,
  fetchDespesas,
  mapTipoRecorrenciaToFlRec,
  isPositiveNumericId,
  suppliersMatchStrictly,
  applyDespesaRecorrenciaOnApi,
  updateDespesa,
} from './despesas';

// ============================================================================
// DESPESAS RECORRENTES NÃO LANÇADAS (SUPERLÓGICA CONDOR API OFICIAL)
// Endpoint: GET /v2/condor/despesas/despesasrecorrente
// ============================================================================

export interface FetchDespesasRecorrentesOptions {
  idCondominio?: string;
  dtInicio?: string; // MM/DD/YYYY or YYYY-MM-DD
  dtFim?: string;    // MM/DD/YYYY or YYYY-MM-DD
  condominiosList?: CondominioItem[];
  contasMap?: Map<string, ContaAnalitica>;
  pastDespesas?: DespesaItem[];
  forceRefresh?: boolean;
  signal?: AbortSignal;
  onProgress?: (processed: number, total: number, currentCondominioNome: string) => void;
  onPartialData?: (items: DespesaRecorrentePendente[]) => void;
}

let preferredRecorrenciaReadAction: 'despesas/despesasrecorrente' | 'despesasrecorrente' | null = null;
let edgeRecorrentesBatchSupported: boolean | null = null;

export function formatSuperlogicaDateParam(dateStr?: string): string {
  if (!dateStr) return '';
  const trimmed = dateStr.trim();
  if (!trimmed) return '';
  return formatIsoToSuperlogicaMdy(trimmed, 'AUTO_API') || trimmed;
}

export async function fetchDespesasRecorrentesNaoLancadas(
  accessToken: string,
  options: FetchDespesasRecorrentesOptions = {}
): Promise<{
  items: DespesaRecorrentePendente[];
  total: number;
  error?: string;
}> {
  const baseUrl = getEdgeFunctionUrl();
  const condominiosList = options.condominiosList || [];
  const contasMap = options.contasMap || new Map<string, ContaAnalitica>();
  const pastDespesas = options.pastDespesas || [];

  const condMap = new Map<string, string>();
  condominiosList.forEach((c) => {
    condMap.set(String(c.id), c.nome || `Condomínio #${c.id}`);
  });

  const dtInicio = formatSuperlogicaDateParam(options.dtInicio) || '01/01/2020';
  const dtFim = formatSuperlogicaDateParam(options.dtFim) || '12/31/2030';

  // Helper para buscar página a página de um condomínio (preservando o número da página para evitar descartar contratos distintos na mesma página)
  const fetchRecorrentesForCondominio = async (condId: string): Promise<Array<{ raw: any; page: number }>> => {
    const rawEntries: Array<{ raw: any; page: number }> = [];
    let page = 1;
    let hasMore = true;
    const maxPages = 10;

    const baseCandidates: Array<'despesas/despesasrecorrente' | 'despesasrecorrente'> = [
      'despesas/despesasrecorrente',
      'despesasrecorrente',
    ];
    const actionCandidates =
      preferredRecorrenciaReadAction === 'despesasrecorrente'
        ? [baseCandidates[1], baseCandidates[0]]
        : baseCandidates;

    while (hasMore && page <= maxPages && !options.signal?.aborted) {
      let pageFetched = false;

      for (const action of actionCandidates) {
        if (options.signal?.aborted) break;
        try {
          const queryParams = new URLSearchParams();
          queryParams.set('acao', action);
          if (condId && condId !== '-1' && condId !== 'todos') {
            queryParams.set('idCondominio', condId);
          }
          queryParams.set('dtInicio', dtInicio);
          queryParams.set('dtFim', dtFim);
          queryParams.set('itensPorPagina', '50');
          queryParams.set('pagina', String(page));

          const url = `${baseUrl}?${queryParams.toString()}`;
          const response = await fetch(url, {
            method: 'GET',
            cache: 'no-store',
            headers: getSuperlogicaHeaders(accessToken),
            signal: options.signal,
          });

          if (!response.ok) continue;

          const data = await response.json();
          let pageItems: any[] = [];

          if (Array.isArray(data)) {
            pageItems = data;
          } else if (Array.isArray(data?.data)) {
            pageItems = data.data;
          } else if (Array.isArray(data?.despesas)) {
            pageItems = data.despesas;
          } else if (Array.isArray(data?.recorrentes)) {
            pageItems = data.recorrentes;
          } else if (Array.isArray(data?.retorno)) {
            pageItems = data.retorno;
          } else if (data && typeof data === 'object') {
            const entries = Object.entries(data)
              .filter(([k, v]) => !['status', 'msg', 'total', 'success', 'pagina', 'itensPorPagina'].includes(k) && v && typeof v === 'object')
              .map(([, v]) => v);
            if (entries.length > 0) {
              pageItems = entries;
            } else if (data.id_despesa_des || data.id_despesarecorrente_drec || data.st_nome_con || data.st_descricao_des) {
              pageItems = [data];
            }
          }

          if (pageItems.length > 0) {
            preferredRecorrenciaReadAction = action;
            const currentPage = page;
            pageItems.forEach((item) => rawEntries.push({ raw: item, page: currentPage }));
            if (pageItems.length < 50) {
              hasMore = false;
            } else {
              page += 1;
            }
            pageFetched = true;
            break;
          } else if (response.ok && data?.status !== '500') {
            preferredRecorrenciaReadAction = action;
            hasMore = false;
            pageFetched = true;
            break;
          }
        } catch {
          // tentar próximo candidato
        }
      }

      if (!pageFetched) {
        hasMore = false;
      }
    }

    return rawEntries;
  };

  try {
    const isSingleCondominio = options.idCondominio && options.idCondominio !== '-1' && options.idCondominio !== 'todos';

    const pickNonEmptyStr = (...vals: any[]): string => {
      for (const v of vals) {
        if (v !== undefined && v !== null) {
          const s = String(v).trim();
          if (s) return s;
        }
      }
      return '';
    };

    const pickNonEmptyId = (...vals: any[]): string => {
      for (const v of vals) {
        if (v !== undefined && v !== null) {
          const s = String(v).trim();
          if (s && s !== '0') return s;
        }
      }
      return '';
    };

    // Parser incremental dos registros retornados da API (O(N) com streaming progressivo)
    const parsedList: DespesaRecorrentePendente[] = [];
    const seenCrossPageSignatures = new Map<string, number>();
    const usedItemIds = new Set<string>();

    const appendRawEntries = (
      entries: Array<{ raw: any; page: number }>,
      fallbackCondId?: string
    ) => {
      entries.forEach(({ raw, page }) => {
        if (!raw || typeof raw !== 'object') return;

        const idCond =
          pickNonEmptyStr(
            raw.ID_CONDOMINIO_COND,
            raw.id_condominio_cond,
            raw.ID_COND,
            raw.id_cond,
            fallbackCondId,
            options.idCondominio
          ) || '1';

      const condNome = condMap.get(idCond) || pickNonEmptyStr(raw.st_nome_cond, raw.ST_NOME_COND) || `Condomínio #${idCond}`;

      const firstParcelaForId = Array.isArray(raw.despesa_parcela) ? raw.despesa_parcela[0] : undefined;
      const explicitRecId = pickNonEmptyId(
        raw.ID_DESPESARECORRENTE_DREC,
        raw.id_despesarecorrente_drec,
        raw.ID_RECORRENTE,
        raw.id_recorrente
      );
      const explicitDespId = pickNonEmptyId(raw.ID_DESPESA_DES, raw.id_despesa_des);
      const explicitParcId = pickNonEmptyId(
        raw.ID_PARCELA_PDES,
        raw.id_parcela_pdes,
        firstParcelaForId?.id_parcela_pdes,
        firstParcelaForId?.ID_PARCELA_PDES
      );
      const explicitGenericId = pickNonEmptyId(raw.id, raw.ID);

      const fornecedor =
        pickNonEmptyStr(
          raw.ST_NOME_CON,
          raw.st_nome_con,
          raw.ST_FANTASIA_CON,
          raw.st_fantasia_con,
          raw.ST_NOMERECEBEDOR_FAV,
          raw.st_nomerecebedor_fav,
          raw.ST_FAVORECIDO_FAV,
          raw.st_favorecido_fav,
          raw.ST_NOME_FAV,
          raw.st_nome_fav,
          raw.fornecedor
        ) || 'Fornecedor';

      const rawIdContato = cleanStr(
        raw.ID_CONTATO_CON ??
        raw.id_contato_con ??
        raw.ID_FAVORECIDO_CON ??
        raw.id_favorecido_con ??
        raw.ID_FORNECEDOR_CON ??
        raw.id_fornecedor_con ??
        raw.ID_CONTATO ??
        raw.id_contato
      );

      const rawCpfCnpj = cleanStr(
        raw.ST_CPF_CON ??
        raw.st_cpf_con ??
        raw.ST_CNPJ_CON ??
        raw.st_cnpj_con ??
        raw.ST_CPFCNPJ_CON ??
        raw.st_cpfcnpj_con ??
        raw.ST_CPFCNPJRECEBEDOR_CON ??
        raw.st_cpfcnpjrecebedor_con ??
        raw.ST_CNPJ_FAV ??
        raw.st_cnpj_fav ??
        raw.ST_CPF_FAV ??
        raw.st_cpf_fav
      );

      // Ocultar silenciosamente despesas que contenham EBAC Administração de Condomínios
      const checkEbac = (txt: any) => {
        if (!txt) return false;
        return String(txt)
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase()
          .includes('ebac');
      };

      if (
        checkEbac(fornecedor) ||
        checkEbac(raw.st_nomerecebedor_fav) ||
        checkEbac(raw.ST_NOMERECEBEDOR_FAV) ||
        checkEbac(raw.st_favorecido_fav) ||
        checkEbac(raw.ST_FAVORECIDO_FAV) ||
        checkEbac(raw.st_descricao_des) ||
        checkEbac(raw.ST_DESCRICAO_DES) ||
        checkEbac(raw.st_complemento_des) ||
        checkEbac(raw.ST_COMPLEMENTO_DES)
      ) {
        return;
      }

      // Extrair apropriação do registro recorrente caso exista (evita confundir ID_PLANOCONTA_PLC numérico como "15" com ST_CONTA_CONT)
      const rawAproSource = raw.apropriacao ?? raw.APROPRIACAO;
      const rawAproArr: any[] = Array.isArray(rawAproSource)
        ? rawAproSource
        : rawAproSource && typeof rawAproSource === 'object'
          ? Object.values(rawAproSource)
          : [];
      const primaryRecApro =
        rawAproArr.find((a) => a && String(a.fl_especial_apro ?? a.FL_ESPECIAL_APRO ?? '0') !== '1' && isValidAnalyticalAccountCode(a.st_conta_cont ?? a.ST_CONTA_CONT)) ||
        rawAproArr[0];

      const rawDesc = String(
        raw.ST_DESCRICAO_CONT ??
        raw.st_descricao_cont ??
        primaryRecApro?.ST_DESCRICAO_CONT ??
        primaryRecApro?.st_descricao_cont ??
        raw.ST_TITULO_PLC ??
        raw.st_titulo_plc ??
        raw.ST_NOME_PLC ??
        raw.st_nome_plc ??
        raw.ST_TITULO_CONT ??
        raw.st_titulo_cont ??
        raw.ST_DESCRICAO_PLC ??
        raw.st_descricao_plc ??
        raw.NM_CONTA ??
        raw.nm_conta ??
        ''
      ).trim();

      // Resolver conta contábil real (NUNCA usar ID_PLANOCONTA_PLC numérico como "15" no lugar de ST_CONTA_CONT!)
      let contaContabil = pickValidAnalyticalAccountCode(
        raw.ST_CONTA_CONT,
        raw.st_conta_cont,
        primaryRecApro?.ST_CONTA_CONT,
        primaryRecApro?.st_conta_cont,
        raw.ST_CONTA_PLC,
        raw.st_conta_plc,
        raw.ST_CODIGOCONTA_PLC,
        raw.st_codigoconta_plc,
        raw.ST_MASCARA_CONT,
        raw.st_mascara_cont
      );
      let descricaoConta = '';

      // 1. Se ainda não encontrou código analítico válido, tentar recuperar pelo histórico real do mesmo fornecedor/condomínio
      if (!contaContabil && pastDespesas && pastDespesas.length > 0) {
        const normFornecedor = fornecedor
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase()
          .trim();
        const pastMatch = pastDespesas.find((d) => {
          if (String(d.idCondominio) !== idCond) return false;
          if (!isValidAnalyticalAccountCode(d.contaContabil)) return false;
          const f = (d.fornecedor || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .trim();
          return !!f && !!normFornecedor && (f === normFornecedor || f.includes(normFornecedor) || normFornecedor.includes(f));
        });
        if (pastMatch) {
          contaContabil = pastMatch.contaContabil.trim();
          if (pastMatch.descricaoConta && !/^\d+$/.test(pastMatch.descricaoConta.trim())) {
            descricaoConta = pastMatch.descricaoConta.trim();
          }
        }
      }

      // 2. Resolver nome/código no contasMap (apenas por código analítico válido ou descrição textual)
      if (contaContabil && contasMap.has(contaContabil)) {
        const found = contasMap.get(contaContabil)!;
        if (isValidAnalyticalAccountCode(found.codigo)) {
          contaContabil = found.codigo;
          descricaoConta = found.nome;
        }
      } else if (!contaContabil && rawDesc && !/^\d+$/.test(rawDesc)) {
        const normRawDesc = rawDesc
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase()
          .trim();
        for (const acc of contasMap.values()) {
          if (!isValidAnalyticalAccountCode(acc.codigo)) continue;
          const normAccName = (acc.nome || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .trim();
          if (normAccName && normAccName === normRawDesc) {
            contaContabil = acc.codigo;
            descricaoConta = acc.nome;
            break;
          }
        }
      }

      if (!descricaoConta) {
        // Se a descrição for idêntica ao código numérico (ex: "15"), descartar
        if (rawDesc && rawDesc !== contaContabil && !/^\d+$/.test(rawDesc)) {
          descricaoConta = rawDesc;
        } else {
          descricaoConta = fornecedor ? `Despesa com ${fornecedor}` : 'Despesas Administrativas';
        }
      }

      // Limpar prefixo "Outros para", "Outros", "Outro para" indesejado na descrição da conta
      descricaoConta = descricaoConta
        .replace(/^(?:outros?\s+para\s*|outros?\s*[-–—:]*\s*)/i, '')
        .trim();

      const normText = (s: string) =>
        (s || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/\s+/g, ' ')
          .toLowerCase()
          .trim();

      const isSameAsAccountCategory = (cand: string): boolean => {
        const nc = normText(cand);
        if (!nc) return true;
        if (descricaoConta && nc === normText(descricaoConta)) return true;
        if (rawDesc && nc === normText(rawDesc)) return true;
        if (contaContabil && contasMap.has(contaContabil)) {
          const accName = contasMap.get(contaContabil)?.nome || '';
          if (accName && nc === normText(accName)) return true;
        }
        return false;
      };

      const rawComplementCandidates = [
        primaryRecApro?.ST_COMPLEMENTO_APRO,
        primaryRecApro?.st_complemento_apro,
        raw.ST_COMPLEMENTO_APRO,
        raw.st_complemento_apro,
        raw.ST_COMPLEMENTO_DES,
        raw.st_complemento_des,
        raw.ST_COMPLEMENTO_PDES,
        raw.st_complemento_pdes,
        raw.complemento,
        raw.ST_DESCRICAO_DES,
        raw.st_descricao_des,
        raw.ST_DESCRICAO,
        raw.st_descricao,
      ];

      let complemento = '';
      for (const rawCand of rawComplementCandidates) {
        const cleaned = String(rawCand ?? '')
          .trim()
          .replace(/^(?:outros?\s+para\s*|outros?\s*[-–—:]*\s*)/i, '')
          .trim();
        if (cleaned && !isSameAsAccountCategory(cleaned)) {
          complemento = cleaned;
          break;
        }
      }

      // Extrair matrícula de consumo antecipadamente para evitar cruzamento entre medidores do mesmo fornecedor nos fallbacks
      const consumoMatricula =
        pickNonEmptyStr(
          raw.ST_CONSUMOMATRICULA_DES,
          raw.st_consumomatricula_des,
          raw.ST_MATRICULA_DES,
          raw.st_matricula_des
        ) || undefined;
      const normRecMatricula = normText(consumoMatricula || '');
      const getPastDespMatriculaNorm = (d: DespesaItem): string => {
        const dr = d.raw || {};
        return normText(
          d.consumoMatricula ||
            dr.st_consumomatricula_des ||
            dr.ST_CONSUMOMATRICULA_DES ||
            dr.st_matricula_des ||
            dr.ST_MATRICULA_DES ||
            dr.st_matricula_con ||
            dr.ST_MATRICULA_CON ||
            ''
        );
      };

      // Se o endpoint de recorrentes não trouxe complemento real (ou trouxe apenas o nome da categoria),
      // puxa o complemento real do último lançamento anterior em pastDespesas
      if (!complemento && pastDespesas && pastDespesas.length > 0) {
        const normForn = normText(fornecedor);
        const matchingPast = pastDespesas
          .filter((d) => {
            if (!d || String(d.idCondominio) !== idCond) return false;
            const df = normText(d.fornecedor || '');
            if (!df || !normForn || !(df === normForn || df.includes(normForn) || normForn.includes(df))) {
              return false;
            }
            if (normRecMatricula) {
              const dMat = getPastDespMatriculaNorm(d);
              if (dMat && dMat !== normRecMatricula) return false;
            }
            return true;
          })
          .sort((a, b) => {
            if (normRecMatricula) {
              const aMatMatch = getPastDespMatriculaNorm(a) === normRecMatricula ? 1 : 0;
              const bMatMatch = getPastDespMatriculaNorm(b) === normRecMatricula ? 1 : 0;
              if (bMatMatch !== aMatMatch) return bMatMatch - aMatMatch;
            }
            const aContaMatch = contaContabil && a.contaContabil === contaContabil ? 1 : 0;
            const bContaMatch = contaContabil && b.contaContabil === contaContabil ? 1 : 0;
            if (bContaMatch !== aContaMatch) return bContaMatch - aContaMatch;
            const da = new Date(a.vencimento || a.dataDespesa || 0).getTime();
            const db = new Date(b.vencimento || b.dataDespesa || 0).getTime();
            return db - da;
          });

        for (const past of matchingPast) {
          const pastApro = (past.apropriacoes || []).find((a) => !a.especial && a.complemento?.trim());
          const pastCand = String(
            pastApro?.complemento ||
            past.apropriacoes?.[0]?.complemento ||
            past.complemento ||
            ''
          ).trim();
          if (pastCand && !isSameAsAccountCategory(pastCand) && normText(pastCand) !== normText(past.descricaoConta || '')) {
            complemento = pastCand;
            break;
          }
        }
      }

      // Tipo de Recorrência
      const flRec = String(
        raw.FL_RECORRENTE_DES ??
        raw.fl_recorrente_des ??
        raw.FL_TIPO_DES ??
        raw.fl_tipo_des ??
        raw.FL_RECORRENTE ??
        raw.fl_recorrente ??
        raw.tipo ??
        '1'
      );

      let tipoRecorrencia: 'recorrente_fixa' | 'recorrente_variavel' | 'sindico' = 'recorrente_fixa';
      if (flRec === '2' || flRec.toLowerCase().includes('var')) {
        tipoRecorrencia = 'recorrente_variavel';
      } else if (flRec === '3' || flRec.toLowerCase().includes('sind')) {
        tipoRecorrencia = 'sindico';
      }

      // Dia de Vencimento
      let diaVencimento = 10;
      const rawDia = raw.NU_DIA_VENCIMENTO ?? raw.nu_dia_vencimento ?? raw.NU_DIAVENCIMENTO_DES ?? raw.nu_diavencimento_des ?? raw.dia_vencimento ?? raw.NU_DIA_DES ?? raw.nu_dia_des ?? raw.dia;
      if (rawDia !== undefined && !isNaN(Number(rawDia))) {
        diaVencimento = Math.min(Math.max(parseInt(String(rawDia), 10), 1), 31);
      } else {
        const rawDate = raw.DT_VENCIMENTO_DES ?? raw.dt_vencimento_des ?? raw.DT_VENCIMENTO_PDES ?? raw.dt_vencimento_pdes ?? raw.dt_vencimento;
        if (rawDate) {
          const iso = normalizeSuperlogicaDateToIso(rawDate);
          if (iso) {
            const day = parseInt(iso.split('-')[2], 10);
            if (!isNaN(day)) diaVencimento = day;
          }
        }
      }

      // Data de Vencimento sugerida para a competência da busca
      let targetYear = new Date().getFullYear();
      let targetMonth = new Date().getMonth() + 1;

      // Se options.dtInicio ou options.dtFim foi informado no formato ISO (YYYY-MM-DD) ou BR (DD/MM/YYYY)
      if (options.dtInicio) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(options.dtInicio.trim())) {
          const [y, m] = options.dtInicio.trim().split('-');
          targetYear = parseInt(y, 10) || targetYear;
          targetMonth = parseInt(m, 10) || targetMonth;
        } else if (/^\d{2}\/\d{2}\/\d{4}$/.test(options.dtInicio.trim())) {
          const [, m, y] = options.dtInicio.trim().split('/');
          targetYear = parseInt(y, 10) || targetYear;
          targetMonth = parseInt(m, 10) || targetMonth;
        }
      } else if (options.dtFim) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(options.dtFim.trim())) {
          const [y, m] = options.dtFim.trim().split('-');
          targetYear = parseInt(y, 10) || targetYear;
          targetMonth = parseInt(m, 10) || targetMonth;
        }
      }

      // A Superlógica envia `ordenacao` no formato YYYYMMDD + flRecorrente (ex.: "202611302" para dia 31 ajustado em Nov/2026)
      const rawOrdenacao = String(raw.ordenacao ?? raw.ORDENACAO ?? '').trim();
      let ordenacaoIso = '';
      if (/^\d{8}/.test(rawOrdenacao)) {
        const oy = parseInt(rawOrdenacao.slice(0, 4), 10);
        const om = parseInt(rawOrdenacao.slice(4, 6), 10);
        const od = parseInt(rawOrdenacao.slice(6, 8), 10);
        if (oy >= 2000 && om >= 1 && om <= 12 && od >= 1 && od <= 31) {
          const maxDayOrd = new Date(oy, om, 0).getDate();
          const safeOrdDay = Math.min(od, maxDayOrd);
          ordenacaoIso = `${oy}-${String(om).padStart(2, '0')}-${String(safeOrdDay).padStart(2, '0')}`;
          diaVencimento = safeOrdDay;
        }
      }

      // Garante dia válido no mês alvo (evita data inválida como "2026-11-31" que seria descartada pelo filtro de período)
      const lastDayOfTargetMonth = new Date(targetYear, targetMonth, 0).getDate();
      const safeTargetDay = Math.min(Math.max(diaVencimento, 1), lastDayOfTargetMonth);
      const targetMonthStr = String(targetMonth).padStart(2, '0');
      const targetDayStr = String(safeTargetDay).padStart(2, '0');
      const defaultCalculatedDate = `${targetYear}-${targetMonthStr}-${targetDayStr}`;
      // Só usa ordenacaoIso diretamente se estiver dentro da janela solicitada (dtInicio..dtFim);
      // caso contrário, preserva o item no mês alvo retornado pela Superlógica para evitar ocultação indevida.
      const reqStartIso =
        options.dtInicio && /^\d{4}-\d{2}-\d{2}$/.test(options.dtInicio.trim())
          ? options.dtInicio.trim()
          : '';
      const reqEndIso =
        options.dtFim && /^\d{4}-\d{2}-\d{2}$/.test(options.dtFim.trim())
          ? options.dtFim.trim()
          : '';
      const ordenacaoInRequestedRange =
        Boolean(ordenacaoIso) &&
        (!reqStartIso || ordenacaoIso >= reqStartIso) &&
        (!reqEndIso || ordenacaoIso <= reqEndIso);
      const dataVencimentoSugerida = ordenacaoInRequestedRange ? ordenacaoIso : defaultCalculatedDate;

      // Valor (prioriza vl_total e despesa_parcela oficiais da Superlógica antes de fallbacks)
      const firstRecParcela = Array.isArray(raw.despesa_parcela) ? raw.despesa_parcela[0] : undefined;
      let valorNum = parseFloat(
        String(
          raw.vl_total ??
          raw.VL_TOTAL ??
          firstRecParcela?.vl_valor_pdes ??
          firstRecParcela?.VL_VALOR_PDES ??
          firstRecParcela?.vl_valorbruto_pdes ??
          raw.vl_documento_des ??
          raw.VL_DOCUMENTO_DES ??
          raw.VL_VALOR_DES ??
          raw.vl_valor_des ??
          raw.VL_VALOR_DREC ??
          raw.vl_valor_drec ??
          raw.VL_VALOR_PDES ??
          raw.vl_valor_pdes ??
          raw.VL_TOTAL_DES ??
          raw.vl_total_des ??
          raw.VL_ULTIMOVALOR_DES ??
          raw.vl_ultimovalor_des ??
          raw.VL_VALORULTIMO_DES ??
          raw.vl_valorultimo_des ??
          raw.VL_PRECO_DES ??
          raw.vl_preco_des ??
          raw.VL_VALOR_CON ??
          raw.vl_valor_con ??
          raw.VL_VALOR ??
          raw.vl_valor ??
          raw.valor ??
          raw.VALOR ??
          raw.preco ??
          raw.total ??
          0
        ).replace(',', '.')
      ) || 0;

      // Se o endpoint retornou valor zerado (comum em contratos de valor variável ou sem parcela recente),
      // busca o último valor real pago no histórico do sistema (despesas do condomínio), respeitando a matrícula
      if (valorNum <= 0 && pastDespesas && pastDespesas.length > 0) {
        const normFornecedor = fornecedor.toLowerCase().trim();
        const pastCandidates = pastDespesas.filter((d) => {
          if (String(d.idCondominio) !== idCond) return false;
          const f = (d.fornecedor || '').toLowerCase().trim();
          if (!f || !(f === normFornecedor || f.includes(normFornecedor) || normFornecedor.includes(f))) {
            return false;
          }
          if (normRecMatricula) {
            const dMat = getPastDespMatriculaNorm(d);
            if (dMat && dMat !== normRecMatricula) return false;
          }
          return true;
        });
        const pastMatch =
          (normRecMatricula
            ? pastCandidates.find((d) => getPastDespMatriculaNorm(d) === normRecMatricula)
            : undefined) || (!normRecMatricula ? pastCandidates[0] : undefined);
        if (pastMatch && pastMatch.valor > 0) {
          valorNum = pastMatch.valor;
        }
      }

      // Forma de pagamento
      const formaPag = String(
        raw.ID_FORMA_PAG ??
        raw.id_forma_pag ??
        raw.ID_FORMAPAGAMENTO_FPG ??
        raw.id_formapagamento_fpg ??
        raw.id_forma ??
        '0'
      );

      // Tipo de Documento
      const ultimoTipoDocumento = resolveTipoDocumentoId(
        raw.ID_TIPO_DOC ??
          raw.id_tipo_doc ??
          raw.ID_TIPODOCUMENTO_DOC ??
          raw.id_tipodocumento_doc ??
          firstRecParcela?.id_tipo_doc ??
          firstRecParcela?.ID_TIPO_DOC ??
          raw.ST_TIPO_DOC ??
          raw.st_tipo_doc ??
          raw.ST_DESCRICAO_DOC ??
          raw.st_descricao_doc
      );

      // Conta Bancária
      const contaBancaria = String(
        raw.ST_CONTABANCARIA_CB ??
        raw.st_contabancaria_cb ??
        raw.ST_NOME_CB ??
        raw.st_nome_cb ??
        raw.ST_DESCRICAO_CB ??
        raw.st_descricao_cb ??
        raw.ST_BANCO_CB ??
        raw.st_banco_cb ??
        'Conta Principal'
      );

      // Consumo (consumoMatricula já extraído acima)
      const totalConsumo = formatConsumoNumber(raw.NM_CONSUMOTOTAL_DES ?? raw.nm_consumototal_des ?? raw.VL_TOTALCONSUMO_DES ?? raw.vl_totalconsumo_des ?? raw.VL_CONSUMO_DES ?? raw.vl_consumo_des);
      const diasConsumo = cleanStr(raw.NM_CONSUMODIAS_DES ?? raw.nm_consumodias_des ?? raw.NU_DIASCONSUMO_DES ?? raw.nu_diasconsumo_des);
      const codigoInstalacao = cleanStr(raw.ST_CONSUMOCODIGOINSTALACAO_DES ?? raw.st_consumocodigoinstalacao_des ?? raw.ST_CODIGOINSTALACAO_DES ?? raw.st_codigoinstalacao_des);
      const hasOtherRecConsumo = !!(consumoMatricula || totalConsumo || diasConsumo || codigoInstalacao);
      const unidadeConsumo = normalizeUnidadeConsumo(
        raw.FL_CONSUMOUNIDADE_DES ?? raw.fl_consumounidade_des ?? raw.ST_UNIDADECONSUMO_DES ?? raw.st_unidadeconsumo_des ?? raw.ST_UNIDADE_DES ?? raw.st_unidade_des,
        hasOtherRecConsumo
      );

      // Identificação estável e livre de colisões:
      // 1) Nunca descarta contratos distintos retornados na MESMA página (ex.: 2 contas da CAESB no mesmo dia).
      // 2) Deduplica apenas duplicatas reais repetidas entre páginas diferentes na paginação.
      // 3) Nunca usa índice de array (idx) como chave primária, evitando colisão na baixa local quando um item é lançado e os demais mudam de posição.
      const baseExplicitId = explicitRecId || explicitDespId || explicitParcId || explicitGenericId;
      const contentSignature = [
        idCond,
        normText(fornecedor),
        String(diaVencimento),
        tipoRecorrencia,
        contaContabil || '',
        normText(consumoMatricula || ''),
        normText(codigoInstalacao || ''),
        normText(complemento || ''),
        valorNum.toFixed(2),
      ].join('|');

      const crossPageKey = baseExplicitId
        ? `${idCond}:::id:${baseExplicitId}:::parc:${explicitParcId || ''}:::${contentSignature}`
        : `${idCond}:::fp:${contentSignature}`;
      const firstPageSeen = seenCrossPageSignatures.get(crossPageKey);
      if (firstPageSeen !== undefined && firstPageSeen !== page) {
        return;
      }
      if (firstPageSeen === undefined) {
        seenCrossPageSignatures.set(crossPageKey, page);
      }

      let resolvedItemId = baseExplicitId || `fp_${contentSignature}`;
      if (usedItemIds.has(resolvedItemId)) {
        const extraDiscriminator = pickNonEmptyStr(
          explicitParcId && explicitParcId !== resolvedItemId ? explicitParcId : '',
          consumoMatricula,
          codigoInstalacao,
          normText(complemento).slice(0, 24),
          valorNum > 0 ? valorNum.toFixed(2) : ''
        );
        if (extraDiscriminator && !usedItemIds.has(`${resolvedItemId}__${extraDiscriminator}`)) {
          resolvedItemId = `${resolvedItemId}__${extraDiscriminator}`;
        } else {
          let dupSeq = 2;
          while (usedItemIds.has(`${resolvedItemId}__${dupSeq}`)) {
            dupSeq += 1;
          }
          resolvedItemId = `${resolvedItemId}__${dupSeq}`;
        }
      }
      usedItemIds.add(resolvedItemId);

      parsedList.push({
        id: resolvedItemId,
        idCondominio: idCond,
        condominioNome: condNome,
        fornecedor,
        idContato: rawIdContato,
        cpfCnpjFornecedor: rawCpfCnpj,
        contaContabil,
        descricaoConta,
        complemento,
        tipoRecorrencia,
        diaVencimentoPrevisto: diaVencimento,
        dataVencimentoSugerida,
        competenciaMesAno: `${targetYear}-${targetMonthStr}`,
        ultimoValor: valorNum,
        ultimoVencimento: dataVencimentoSugerida,
        ultimaFormaPagamento: formaPag,
        ultimaContaBancaria: contaBancaria,
        ultimoTipoDocumento,
        consumoMatricula,
        unidadeConsumo,
        totalConsumo,
        diasConsumo,
        codigoInstalacao,
        status: 'nao_lancada',
        ultimaDespesaRaw: raw,
      });
      });
    };

    const emitPartialSnapshot = () => {
      if (options.signal?.aborted || !options.onPartialData) return;
      const snapshot = [...parsedList].sort(
        (a, b) => a.diaVencimentoPrevisto - b.diaVencimentoPrevisto
      );
      options.onPartialData(snapshot);
    };

    if (isSingleCondominio) {
      const condIdStr = String(options.idCondominio);
      const rawEntries = await fetchRecorrentesForCondominio(condIdStr);
      if (options.signal?.aborted) {
        return { items: [], total: 0 };
      }
      appendRawEntries(rawEntries, condIdStr);
      options.onProgress?.(1, 1, condMap.get(condIdStr) || `Condomínio #${condIdStr}`);
    } else {
      // Modo Geral: buscar despesas recorrentes de todos os condomínios
      const targetCondominios =
        condominiosList.length > 0
          ? sortCondominiosByClientCode(condominiosList)
          : [{ id: '-1', nome: 'Todos os Condomínios' }];

      const totalCondos = targetCondominios.length;
      let processedCount = 0;
      const remainingForFallback: CondominioItem[] = [];

      // Fase 1: tenta server-side batching na Edge Function (8 condomínios/requisição, 3 lotes em paralelo)
      if (totalCondos > 1 && edgeRecorrentesBatchSupported !== false && !options.signal?.aborted) {
        const BATCH_SIZE = 8;
        const batches: CondominioItem[][] = [];
        for (let i = 0; i < targetCondominios.length; i += BATCH_SIZE) {
          batches.push(targetCondominios.slice(i, i + BATCH_SIZE));
        }

        const batchUrl = `${baseUrl}?acao=despesas_recorrentes_lote`;
        let batchCursor = 0;
        let fallbackTriggered = false;

        const runBatchWorker = async () => {
          while (!options.signal?.aborted && !fallbackTriggered) {
            const bIdx = batchCursor++;
            if (bIdx >= batches.length) break;
            const batch = batches[bIdx];

            try {
              const res = await fetch(batchUrl, {
                method: 'POST',
                headers: getSuperlogicaHeaders(accessToken),
                signal: options.signal,
                body: JSON.stringify({
                  acao: 'despesas_recorrentes_lote',
                  condominios: batch.map((c) => ({ id: String(c.id), nome: c.nome || `Condomínio #${c.id}` })),
                  dtInicio,
                  dtFim,
                }),
              });

              if (options.signal?.aborted) break;

              let data: any = null;
              try {
                data = await res.json();
              } catch {
                data = null;
              }

              if (res.ok && data?.source === 'supabase_edge_batch' && Array.isArray(data.items)) {
                edgeRecorrentesBatchSupported = true;
                for (const item of data.items) {
                  const cid = String(item?.idCondominio || '').trim();
                  const entries = Array.isArray(item?.rawEntries) ? item.rawEntries : [];
                  if (entries.length > 0) {
                    appendRawEntries(entries, cid);
                  }
                  processedCount += 1;
                  options.onProgress?.(
                    processedCount,
                    totalCondos,
                    item?.condominioNome || condMap.get(cid) || `Condomínio #${cid}`
                  );
                }
                emitPartialSnapshot();
              } else {
                // Edge Function ainda sem rota despesas_recorrentes_lote -> aciona fallback contínuo
                edgeRecorrentesBatchSupported = false;
                fallbackTriggered = true;
                remainingForFallback.push(...batch);
                for (let k = batchCursor; k < batches.length; k++) {
                  remainingForFallback.push(...batches[k]);
                }
                batchCursor = batches.length;
                break;
              }
            } catch (err: any) {
              if (options.signal?.aborted || err?.name === 'AbortError') break;
              edgeRecorrentesBatchSupported = false;
              fallbackTriggered = true;
              remainingForFallback.push(...batch);
              for (let k = batchCursor; k < batches.length; k++) {
                remainingForFallback.push(...batches[k]);
              }
              batchCursor = batches.length;
              break;
            }
          }
        };

        const batchWorkers = Math.max(1, Math.min(3, batches.length));
        await Promise.all(Array.from({ length: batchWorkers }, () => runBatchWorker()));
      } else {
        remainingForFallback.push(...targetCondominios);
      }

      // Fase 2 (Fallback contínuo): Worker Pool sem barreira de lotes fixos, respeitando fila global 429
      if (remainingForFallback.length > 0 && !options.signal?.aborted) {
        const seenFallbackIds = new Set<string>();
        const uniqueFallback = remainingForFallback.filter((c) => {
          const cid = String(c.id).trim();
          if (seenFallbackIds.has(cid)) return false;
          seenFallbackIds.add(cid);
          return true;
        });

        const workerCount = Math.max(1, Math.min(6, uniqueFallback.length));
        let cursor = 0;
        let completedSinceEmit = 0;

        const worker = async () => {
          while (!options.signal?.aborted) {
            const idx = cursor++;
            if (idx >= uniqueFallback.length) break;
            const cond = uniqueFallback[idx];
            const cid = String(cond.id).trim();
            const rawEntries = await fetchRecorrentesForCondominio(cid);
            if (options.signal?.aborted) break;
            if (rawEntries.length > 0) {
              appendRawEntries(rawEntries, cid);
            }
            processedCount += 1;
            options.onProgress?.(
              processedCount,
              totalCondos,
              cond.nome || `Condomínio #${cid}`
            );
            completedSinceEmit += 1;
            if (totalCondos > 1 && completedSinceEmit >= 4) {
              completedSinceEmit = 0;
              emitPartialSnapshot();
            }
          }
        };

        await Promise.all(Array.from({ length: workerCount }, () => worker()));
      }
    }

    if (options.signal?.aborted) {
      return { items: [], total: 0 };
    }

    // Ordenar estritamente por data de vencimento crescente (dia previsto)
    parsedList.sort((a, b) => a.diaVencimentoPrevisto - b.diaVencimentoPrevisto);

    return {
      items: parsedList,
      total: parsedList.length,
    };
  } catch (err: any) {
    if (options.signal?.aborted || err?.name === 'AbortError') {
      return { items: [], total: 0 };
    }
    console.error('[Superlógica Despesas Recorrentes] Erro ao buscar da API oficial:', err);
    return {
      items: [],
      total: 0,
      error: err.message || 'Falha ao buscar despesas recorrentes da API oficial.',
    };
  }
}

/**
 * Atualiza o tipo de recorrência de uma despesa na API da Superlógica (ou contrato recorrente)
 * Tipo: 'recorrente_fixa' (1), 'recorrente_variavel' (2), 'sindico' (3), 'extraordinaria' (0), 'avulsa' (-1)
 */
export async function updateDespesaRecorrenciaTipo(
  accessToken: string,
  params: {
    idCondominio: string;
    idDespesaOuRecorrente: string;
    novoTipo: TipoRecorrencia;
    despesaRaw?: any;
    strictPreVerify?: boolean;
    expectedFornecedor?: string;
  }
): Promise<{ success: boolean; blocked?: boolean; error?: string }> {
  const flRec = mapTipoRecorrenciaToFlRec(params.novoTipo, undefined, true);
  const rawObj = (params.despesaRaw || {}) as Record<string, any>;
  const cleanCondo = String(params.idCondominio || '').trim();

  if (!isPositiveNumericId(cleanCondo)) {
    return {
      success: false,
      blocked: true,
      error: `Disparo bloqueado por segurança: ID de condomínio inválido ("${cleanCondo || 'vazio'}").`,
    };
  }

  const rawDespIdCandidate = String(
    rawObj.id_despesa_des ??
    rawObj.ID_DESPESA_DES ??
    rawObj.idDespesa ??
    params.idDespesaOuRecorrente ??
    ''
  ).replace(/^[pd]_/, '').split('_')[0].trim();

  const rawParcIdCandidate = String(
    rawObj.id_parcela_pdes ??
    rawObj.ID_PARCELA_PDES ??
    rawObj.idParcela ??
    ''
  ).replace(/^[pd]_/, '').split('_')[0].trim();

  if (!isPositiveNumericId(rawDespIdCandidate)) {
    return {
      success: false,
      blocked: true,
      error: 'Disparo bloqueado por segurança: ID numérico da despesa (ID_DESPESA_DES) não encontrado.',
    };
  }

  // 1. Caminho oficial e direto: endpoints dedicados de recorrência (despesas/postrecorrente -> despesas/putrecorrente)
  // com pré-verificação e confirmação real pós-atualização via fetchDespesaDetalhe
  const directRes = await applyDespesaRecorrenciaOnApi(
    accessToken,
    cleanCondo,
    rawDespIdCandidate,
    flRec,
    isPositiveNumericId(rawParcIdCandidate) ? rawParcIdCandidate : undefined,
    {
      strictPreVerify: params.strictPreVerify,
      expectedFornecedor: params.expectedFornecedor,
    }
  );

  if (directRes.applied) {
    clearSuperlogicaCache();
    return { success: true };
  }

  // Se foi bloqueado pela camada de segurança (divergência de condomínio, ID ou fornecedor), nunca tenta fallback
  if (directRes.blocked) {
    return {
      success: false,
      blocked: true,
      error: directRes.error || 'Alteração bloqueada pela pré-verificação de segurança.',
    };
  }

  // 2. Fallback seguro: recarregar a despesa completa, revalidar condomínio + ID + fornecedor e executar updateDespesa
  try {
    const detRes = await fetchDespesaDetalhe(accessToken, cleanCondo, rawDespIdCandidate);
    if (detRes.despesa) {
      const det = detRes.despesa;
      const rawCondo = det.raw?.id_condominio_cond ?? det.raw?.ID_CONDOMINIO_COND ?? det.idCondominio;
      if (String(rawCondo || '').trim() !== cleanCondo) {
        return {
          success: false,
          blocked: true,
          error: `Divergência de condomínio detectada no fallback (#${String(rawCondo)} vs #${cleanCondo}). Alteração bloqueada.`,
        };
      }
      if (params.strictPreVerify && params.expectedFornecedor && !suppliersMatchStrictly(params.expectedFornecedor, det.fornecedor)) {
        return {
          success: false,
          blocked: true,
          error: `Fornecedor divergente detectado no fallback ("${det.fornecedor}"). Alteração bloqueada.`,
        };
      }

      const updRes = await updateDespesa(
        accessToken,
        {
          ...det,
          idCondominio: cleanCondo,
          recorrente: params.novoTipo,
          flRecorrente: flRec,
        },
        { syncRecorrencia: true }
      );
      if (updRes.success) {
        clearSuperlogicaCache();
        return { success: true };
      }
      return {
        success: false,
        error: updRes.error || directRes.error || 'A Superlógica rejeitou a alteração de recorrência.',
      };
    }
  } catch (err: any) {
    console.warn('[updateDespesaRecorrenciaTipo] Erro no fallback updateDespesa:', err);
  }

  return {
    success: false,
    error: directRes.error || 'Não foi possível confirmar a alteração de recorrência na Superlógica.',
  };
}

export interface FetchRecorrenciasControleOptions {
  year: number;
  month: number; // 0-indexed (0 = Jan, 11 = Dez)
  condominios: CondominioItem[];
  targetCondominioId?: string;
  signal?: AbortSignal;
  onProgress?: (processed: number, total: number, currentCondominioNome: string) => void;
  onPartialData?: (items: RecorrenciaControleItem[]) => void;
}

/**
 * Consulta consolidada para o módulo "Controle de Recorrências":
 * - Combina projeções de despesas recorrentes (mês selecionado M e próximo mês M+1) com despesas
 *   já lançadas na janela [M-1 .. M+1] marcadas como Fixa (1) ou Variável (2).
 * - Em modo "Todos os Condomínios", pré-carrega as despesas lançadas em lote via `despesas_lote`
 *   na Edge Function e processa as projeções em Worker Pool contínuo com envio progressivo (onPartialData).
 * - Agrupa por contrato recorrente (Condomínio + Fornecedor + Categoria) mantendo TODOS os
 *   IDs de despesas ativos (`linkedDespesas`) que mantêm a recorrência viva na Superlógica.
 * - Exclui estritamente o tipo Síndico (3), Avulsa (-1), Extraordinária (0) e registros EBAC.
 * - Valida estritamente idCondominio > 0 e idDespesa > 0 para blindar disparos.
 */
export async function fetchRecorrenciasParaControle(
  accessToken: string,
  options: FetchRecorrenciasControleOptions
): Promise<{
  items: RecorrenciaControleItem[];
  error?: string;
}> {
  const { year, month, condominios, targetCondominioId, signal, onProgress, onPartialData } = options;

  const buildMonthBounds = (baseYear: number, baseMonth: number, deltaMonths: number) => {
    const d = new Date(baseYear, baseMonth + deltaMonths, 1);
    const y = d.getFullYear();
    const mNum = d.getMonth() + 1;
    const mm = String(mNum).padStart(2, '0');
    const lastDay = new Date(y, mNum, 0).getDate();
    return {
      dtInicio: `${y}-${mm}-01`,
      dtFim: `${y}-${mm}-${String(lastDay).padStart(2, '0')}`,
      ym: `${y}-${mm}`,
    };
  };

  const mPrev = buildMonthBounds(year, month, -1);
  const mCurr = buildMonthBounds(year, month, 0);
  const mNext1 = buildMonthBounds(year, month, 1);

  const validCondos = (condominios || []).filter((c) => isPositiveNumericId(c.id));
  let targetList: CondominioItem[] = sortCondominiosByClientCode(validCondos);

  if (targetCondominioId && isPositiveNumericId(targetCondominioId)) {
    const found = validCondos.find((c) => String(c.id).trim() === String(targetCondominioId).trim());
    targetList = found ? [found] : [{ id: String(targetCondominioId).trim(), nome: `Condomínio #${targetCondominioId}` }];
  }

  if (targetList.length === 0) {
    return { items: [] };
  }

  const isEbacEntry = (txt?: any) => {
    if (!txt) return false;
    return normalizeSearchText(String(txt)).includes('ebac');
  };

  const buildFornecedorKey = (fornecedor: string, cpfCnpj?: string) => {
    const cleanDoc = String(cpfCnpj || '').replace(/\D/g, '');
    const cleanName = normalizeSearchText(fornecedor || 'Fornecedor').replace(/\s+/g, ' ').trim();
    if (cleanDoc.length === 11 || cleanDoc.length === 14) {
      return `${cleanName}::${cleanDoc}`;
    }
    return cleanName || 'fornecedor';
  };

  const buildContaKey = (contaContabil?: string, descricaoConta?: string) => {
    const c = String(contaContabil || '').trim();
    if (c && isValidAnalyticalAccountCode(c)) return c;
    return normalizeSearchText(descricaoConta || '').replace(/\s+/g, ' ').trim();
  };

  // Fase 1 (múltiplos condomínios): pré-busca TODAS as despesas lançadas na janela [M-1 .. M+1]
  // usando o endpoint em lote da Edge Function (`despesas_lote`, 8 condomínios/requisição),
  // reduzindo drasticamente o volume de chamadas HTTP antes da fase de projeções.
  let prefetchedLaunchedByCondo: Map<string, DespesaItem[]> | null = null;
  if (targetList.length > 1 && !signal?.aborted) {
    onProgress?.(0, targetList.length, 'Carregando lançamentos em lote...');
    const bulkLaunched = await fetchDespesas(accessToken, '-1', {
      comStatus: 'todas',
      dtInicio: mPrev.dtInicio,
      dtFim: mNext1.dtFim,
      filtrarpor: 'vencimento',
      forceRefresh: true,
      skipLiquidatedFallback: true,
      condominiosList: targetList,
      signal,
      onProgress: (done, total) => {
        if (!signal?.aborted) {
          onProgress?.(0, total, `Lançamentos em lote (${done}/${total})...`);
        }
      },
    }).catch(() => ({ despesas: [] as DespesaItem[], error: 'fallback' }));

    if (signal?.aborted) {
      return { items: [] };
    }

    if (!bulkLaunched.error || (bulkLaunched.despesas && bulkLaunched.despesas.length > 0)) {
      prefetchedLaunchedByCondo = new Map<string, DespesaItem[]>();
      for (const c of targetList) {
        prefetchedLaunchedByCondo.set(String(c.id).trim(), []);
      }
      for (const d of bulkLaunched.despesas || []) {
        const cid = String(d.idCondominio || '').trim();
        if (!cid) continue;
        const arr = prefetchedLaunchedByCondo.get(cid);
        if (arr) arr.push(d);
      }
    }
  }

  const fetchSingleCondominio = async (cond: CondominioItem): Promise<RecorrenciaControleItem[]> => {
    if (signal?.aborted) return [];
    const condoId = String(cond.id).trim();
    const condoNome = cond.nome || `Condomínio #${condoId}`;

    // Consulta em paralelo:
    // 1. Despesas lançadas na janela [M-1 .. M+1] (usa pré-carga em lote quando disponível)
    // 2. Projeções oficiais de recorrentes não lançadas para M e M+1 (100% de cobertura mensal;
    //    na remoção, syncRecorrenciaCompletaNaSuperlogica ainda revalida M, M+1 e M+2)
    const launchedPromise: Promise<{ despesas: DespesaItem[] }> = prefetchedLaunchedByCondo
      ? Promise.resolve({ despesas: prefetchedLaunchedByCondo.get(condoId) || [] })
      : fetchDespesas(accessToken, condoId, {
          comStatus: 'todas',
          dtInicio: mPrev.dtInicio,
          dtFim: mNext1.dtFim,
          filtrarpor: 'vencimento',
          forceRefresh: true,
          skipLiquidatedFallback: true,
          signal,
        }).catch(() => ({ despesas: [] as DespesaItem[] }));

    const [launchedRes, recCurrRes, recNext1Res] = await Promise.all([
      launchedPromise,
      fetchDespesasRecorrentesNaoLancadas(accessToken, {
        idCondominio: condoId,
        dtInicio: mCurr.dtInicio,
        dtFim: mCurr.dtFim,
        condominiosList: [cond],
        signal,
      }).catch(() => ({ items: [] as DespesaRecorrentePendente[], total: 0 })),
      fetchDespesasRecorrentesNaoLancadas(accessToken, {
        idCondominio: condoId,
        dtInicio: mNext1.dtInicio,
        dtFim: mNext1.dtFim,
        condominiosList: [cond],
        signal,
      }).catch(() => ({ items: [] as DespesaRecorrentePendente[], total: 0 })),
    ]);

    // Índice auxiliar por idDespesa vindo das despesas lançadas (para enriquecer conta/vencimento/complemento)
    const launchedMetaByDespId = new Map<string, DespesaItem>();
    for (const d of launchedRes.despesas || []) {
      const raw = (d.raw || {}) as Record<string, any>;
      const despId = String(raw.id_despesa_des ?? raw.ID_DESPESA_DES ?? d.idDespesa ?? '')
        .replace(/^[pd]_/, '')
        .split('_')[0]
        .trim();
      if (isPositiveNumericId(despId) && !launchedMetaByDespId.has(despId)) {
        launchedMetaByDespId.set(despId, d);
      }
    }

    // Agrupa todos os gatilhos recorrentes ativos por contrato: (Condomínio + Fornecedor + Categoria)
    interface ContractAccumulator {
      uid: string;
      idCondominio: string;
      condominioNome: string;
      fornecedor: string;
      fornecedorKey: string;
      cpfCnpj?: string;
      contaContabil: string;
      descricaoConta: string;
      complemento: string;
      diaVencimento: number;
      hasPendingInSelectedMonth: boolean;
      hasLaunchedInSelectedMonth: boolean;
      linkedByDespId: Map<string, RecorrenciaLinkedDespesa>;
      fallbackUnmutable?: {
        tipoRecorrencia: RecorrenciaControleTipo;
        valor: number;
        raw?: Record<string, any>;
      };
    }

    const contractsMap = new Map<string, ContractAccumulator>();

    const upsertContract = (params: {
      fornecedor: string;
      cpfCnpj?: string;
      contaContabil: string;
      descricaoConta: string;
      complemento: string;
      diaVencimento: number;
      idDespesa: string;
      idParcela?: string;
      vencimento?: string;
      tipoRecorrencia: RecorrenciaControleTipo;
      valor: number;
      origem: 'pendente' | 'lancada' | 'projecao_futura';
      inSelectedMonthPending?: boolean;
      inSelectedMonthLaunched?: boolean;
      raw?: Record<string, any>;
    }) => {
      const fKey = buildFornecedorKey(params.fornecedor, params.cpfCnpj);
      const cKey = buildContaKey(params.contaContabil, params.descricaoConta);
      const contractKey = `${condoId}:::${fKey}:::${cKey}`;

      let acc = contractsMap.get(contractKey);
      if (!acc) {
        acc = {
          uid: contractKey,
          idCondominio: condoId,
          condominioNome: condoNome,
          fornecedor: params.fornecedor,
          fornecedorKey: fKey,
          cpfCnpj: params.cpfCnpj,
          contaContabil: params.contaContabil,
          descricaoConta: params.descricaoConta,
          complemento: params.complemento,
          diaVencimento: params.diaVencimento || 10,
          hasPendingInSelectedMonth: false,
          hasLaunchedInSelectedMonth: false,
          linkedByDespId: new Map(),
        };
        contractsMap.set(contractKey, acc);
      }

      if (!acc.cpfCnpj && params.cpfCnpj) acc.cpfCnpj = params.cpfCnpj;
      if (!acc.contaContabil && params.contaContabil) acc.contaContabil = params.contaContabil;
      if (!acc.descricaoConta && params.descricaoConta) acc.descricaoConta = params.descricaoConta;
      if (!acc.complemento && params.complemento) acc.complemento = params.complemento;
      if (params.inSelectedMonthPending) acc.hasPendingInSelectedMonth = true;
      if (params.inSelectedMonthLaunched) acc.hasLaunchedInSelectedMonth = true;

      if (isPositiveNumericId(params.idDespesa)) {
        const existing = acc.linkedByDespId.get(params.idDespesa);
        if (!existing) {
          acc.linkedByDespId.set(params.idDespesa, {
            idDespesa: params.idDespesa,
            idParcela: params.idParcela,
            vencimento: params.vencimento,
            tipoRecorrencia: params.tipoRecorrencia,
            valor: params.valor,
            origem: params.origem,
            raw: params.raw,
          });
        } else {
          // Enriquece dados caso já exista sob outra origem
          if (!existing.vencimento && params.vencimento) existing.vencimento = params.vencimento;
          if (!existing.idParcela && params.idParcela) existing.idParcela = params.idParcela;
          if (existing.valor <= 0 && params.valor > 0) existing.valor = params.valor;
          if (params.origem === 'lancada') existing.origem = 'lancada';
        }
      } else if (!acc.fallbackUnmutable) {
        acc.fallbackUnmutable = {
          tipoRecorrencia: params.tipoRecorrencia,
          valor: params.valor,
          raw: params.raw,
        };
      }
    };

    // 1. Processa despesas lançadas na janela [M-1 .. M+1] com fl_recorrente_des = 1 ou 2
    for (const desp of launchedRes.despesas || []) {
      const flRecStr = String(
        desp.raw?.fl_recorrente_des ??
        desp.raw?.FL_RECORRENTE_DES ??
        desp.flRecorrente ??
        ''
      ).trim();

      let tipoRec: RecorrenciaControleTipo | null = null;
      if (flRecStr === '1' || desp.recorrente === 'recorrente_fixa') {
        tipoRec = 'recorrente_fixa';
      } else if (flRecStr === '2' || desp.recorrente === 'recorrente_variavel') {
        tipoRec = 'recorrente_variavel';
      }
      if (!tipoRec) continue;

      if (isEbacEntry(desp.fornecedor) || isEbacEntry(desp.complemento)) continue;

      const raw = (desp.raw || {}) as Record<string, any>;
      const rawCondo = raw.id_condominio_cond ?? raw.ID_CONDOMINIO_COND ?? desp.idCondominio;
      if (rawCondo !== undefined && rawCondo !== null && String(rawCondo).trim() !== '' && String(rawCondo).trim() !== condoId) {
        continue;
      }

      const explicitDespId = String(
        raw.id_despesa_des ?? raw.ID_DESPESA_DES ?? desp.idDespesa ?? ''
      ).replace(/^[pd]_/, '').split('_')[0].trim();
      const explicitParcId = String(
        raw.id_parcela_pdes ?? raw.ID_PARCELA_PDES ?? desp.idParcela ?? ''
      ).replace(/^[pd]_/, '').split('_')[0].trim();

      let diaVenc = 10;
      if (desp.vencimento && /^\d{4}-\d{2}-\d{2}/.test(desp.vencimento)) {
        const d = parseInt(desp.vencimento.slice(8, 10), 10);
        if (!isNaN(d) && d >= 1 && d <= 31) diaVenc = d;
      }

      const inSelectedMonth = Boolean(desp.vencimento && desp.vencimento.startsWith(mCurr.ym));

      upsertContract({
        fornecedor: (desp.fornecedor || 'Fornecedor').trim(),
        cpfCnpj: desp.cpfCnpjFornecedor,
        contaContabil: desp.contaContabil || '',
        descricaoConta: desp.descricaoConta || desp.contaContabil || '',
        complemento: desp.complemento || '',
        diaVencimento: diaVenc,
        idDespesa: isPositiveNumericId(explicitDespId) ? explicitDespId : '',
        idParcela: isPositiveNumericId(explicitParcId) ? explicitParcId : undefined,
        vencimento: desp.vencimento || desp.dataDespesa,
        tipoRecorrencia: tipoRec,
        valor: Number(desp.valor || 0),
        origem: 'lancada',
        inSelectedMonthLaunched: inSelectedMonth,
        raw,
      });
    }

    // 2. Processa projeções oficiais de recorrentes (M, M+1, M+2)
    const processPendingBatch = (
      list: DespesaRecorrentePendente[],
      origem: 'pendente' | 'projecao_futura',
      isSelectedMonth: boolean
    ) => {
      for (const item of list || []) {
        if (item.tipoRecorrencia !== 'recorrente_fixa' && item.tipoRecorrencia !== 'recorrente_variavel') {
          continue;
        }

        const raw = (item.ultimaDespesaRaw || {}) as Record<string, any>;
        const rawCondo = raw.id_condominio_cond ?? raw.ID_CONDOMINIO_COND ?? raw.id_cond ?? raw.ID_COND;
        if (rawCondo !== undefined && rawCondo !== null && String(rawCondo).trim() !== '' && String(rawCondo).trim() !== condoId) {
          continue;
        }

        const explicitDespId = String(raw.id_despesa_des ?? raw.ID_DESPESA_DES ?? '')
          .replace(/^[pd]_/, '')
          .split('_')[0]
          .trim();
        const explicitParcId = String(raw.id_parcela_pdes ?? raw.ID_PARCELA_PDES ?? '')
          .replace(/^[pd]_/, '')
          .split('_')[0]
          .trim();

        const matchedLaunched = isPositiveNumericId(explicitDespId)
          ? launchedMetaByDespId.get(explicitDespId)
          : undefined;

        const contaContabil = item.contaContabil || matchedLaunched?.contaContabil || '';
        const descricaoConta =
          item.descricaoConta || matchedLaunched?.descricaoConta || contaContabil || '';
        const complemento = item.complemento || matchedLaunched?.complemento || '';
        const rawDateIso =
          matchedLaunched?.vencimento ||
          normalizeSuperlogicaDateToIso(
            raw.dt_vencimento_des ?? raw.DT_VENCIMENTO_DES ?? raw.dt_despesa_des ?? raw.DT_DESPESA_DES
          ) ||
          item.dataVencimentoSugerida;

        upsertContract({
          fornecedor: (item.fornecedor || matchedLaunched?.fornecedor || 'Fornecedor').trim(),
          cpfCnpj: item.cpfCnpjFornecedor || matchedLaunched?.cpfCnpjFornecedor,
          contaContabil,
          descricaoConta,
          complemento,
          diaVencimento: item.diaVencimentoPrevisto || 10,
          idDespesa: isPositiveNumericId(explicitDespId) ? explicitDespId : '',
          idParcela: isPositiveNumericId(explicitParcId) ? explicitParcId : matchedLaunched?.idParcela,
          vencimento: rawDateIso,
          tipoRecorrencia: item.tipoRecorrencia as RecorrenciaControleTipo,
          valor: Number(item.ultimoValor || matchedLaunched?.valor || 0),
          origem,
          inSelectedMonthPending: isSelectedMonth,
          raw,
        });
      }
    };

    processPendingBatch(recCurrRes.items || [], 'pendente', true);
    processPendingBatch(recNext1Res.items || [], 'projecao_futura', false);

    // Converte contratos acumulados em RecorrenciaControleItem
    const results: RecorrenciaControleItem[] = [];
    contractsMap.forEach((acc) => {
      const linkedList = Array.from(acc.linkedByDespId.values()).sort((a, b) => {
        const da = a.vencimento || '';
        const db = b.vencimento || '';
        if (db !== da) return db.localeCompare(da);
        return Number(b.idDespesa) - Number(a.idDespesa);
      });

      const primary = linkedList[0];
      const hasValidLinked = linkedList.length > 0 && isPositiveNumericId(acc.idCondominio);

      const tipoRec: RecorrenciaControleTipo =
        primary?.tipoRecorrencia || acc.fallbackUnmutable?.tipoRecorrencia || 'recorrente_fixa';
      const valor = primary?.valor ?? acc.fallbackUnmutable?.valor ?? 0;

      results.push({
        uid: acc.uid,
        idDespesa: primary?.idDespesa || '',
        idParcela: primary?.idParcela,
        idCondominio: acc.idCondominio,
        condominioNome: acc.condominioNome,
        fornecedor: acc.fornecedor,
        fornecedorKey: acc.fornecedorKey,
        cpfCnpj: acc.cpfCnpj,
        contaContabil: acc.contaContabil,
        descricaoConta: acc.descricaoConta || acc.contaContabil || '',
        complemento: acc.complemento,
        tipoRecorrencia: tipoRec,
        diaVencimento: acc.diaVencimento,
        valor,
        origemNoMes: acc.hasPendingInSelectedMonth ? 'pendente' : 'lancada',
        canMutate: hasValidLinked,
        blockedReason: hasValidLinked
          ? undefined
          : 'Sem ID numérico da despesa (ID_DESPESA_DES) na API. Alteração bloqueada por segurança.',
        linkedDespesas: linkedList,
        raw: primary?.raw || acc.fallbackUnmutable?.raw,
      });
    });

    return results;
  };

  try {
    const allItems: RecorrenciaControleItem[] = [];
    let processed = 0;

    const sortControleItems = (list: RecorrenciaControleItem[]) => {
      list.sort((a, b) => {
        const fCmp = a.fornecedor.localeCompare(b.fornecedor, 'pt-BR', { sensitivity: 'base' });
        if (fCmp !== 0) return fCmp;
        const cCmp = a.condominioNome.localeCompare(b.condominioNome, 'pt-BR', { numeric: true, sensitivity: 'base' });
        if (cCmp !== 0) return cCmp;
        return a.diaVencimento - b.diaVencimento;
      });
    };

    const emitPartial = () => {
      if (signal?.aborted || !onPartialData) return;
      sortControleItems(allItems);
      onPartialData([...allItems]);
    };

    // Worker Pool contínuo (sem barreira de lotes fixos), respeitando AbortSignal e fila global
    const workerCount = Math.max(1, Math.min(6, targetList.length));
    let cursor = 0;
    let completedSinceEmit = 0;

    const worker = async () => {
      while (!signal?.aborted) {
        const idx = cursor++;
        if (idx >= targetList.length) break;
        const cond = targetList[idx];
        const list = await fetchSingleCondominio(cond);
        if (signal?.aborted) break;
        if (list.length > 0) {
          allItems.push(...list);
        }
        processed += 1;
        onProgress?.(processed, targetList.length, cond.nome || `Condomínio #${cond.id}`);
        completedSinceEmit += 1;
        if (targetList.length > 1 && completedSinceEmit >= 4) {
          completedSinceEmit = 0;
          emitPartial();
        }
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    if (signal?.aborted) {
      return { items: [] };
    }

    sortControleItems(allItems);
    return { items: allItems };
  } catch (err: any) {
    return {
      items: [],
      error: err?.message || 'Falha ao consultar despesas recorrentes na Superlógica.',
    };
  }
}

/**
 * Executa alteração/remoção completa e cirúrgica de uma recorrência na Superlógica:
 * 1. Atualiza sequencialmente TODOS os IDs ativos vinculados ao contrato (ex.: mês anterior,
 *    mês atual e mês seguinte já lançado) com pré-verificação estrita (Condomínio + ID + Fornecedor).
 * 2. Quando a ação for remoção (`extraordinaria` / FL_RECORRENTE_DES = 0), reconsulta as projeções
 *    de despesas recorrentes não lançadas dos meses M, M+1 e M+2 daquele MESMO condomínio para
 *    detectar caso algum lançamento ainda mais antigo tenha assumido como gatilho e o remove também
 *    (com a mesma trava estrita de condomínio + ID + fornecedor + categoria), garantindo que o item
 *    desapareça de fato das "Despesas não lançadas" dos meses seguintes.
 */
export async function syncRecorrenciaCompletaNaSuperlogica(
  accessToken: string,
  params: {
    item: RecorrenciaControleItem;
    novoTipo: 'recorrente_fixa' | 'recorrente_variavel' | 'extraordinaria';
    referenceMonth: { year: number; month: number };
  }
): Promise<{
  success: boolean;
  blocked?: boolean;
  updatedIds: string[];
  error?: string;
}> {
  const { item, novoTipo, referenceMonth } = params;
  const condoId = String(item.idCondominio || '').trim();

  if (!isPositiveNumericId(condoId)) {
    return {
      success: false,
      blocked: true,
      updatedIds: [],
      error: `Disparo bloqueado por segurança: ID de condomínio inválido ("${condoId || 'vazio'}").`,
    };
  }

  const initialLinked = (item.linkedDespesas && item.linkedDespesas.length > 0
    ? item.linkedDespesas
    : item.idDespesa
      ? [
          {
            idDespesa: item.idDespesa,
            idParcela: item.idParcela,
            tipoRecorrencia: item.tipoRecorrencia,
            valor: item.valor,
            origem: item.origemNoMes,
            raw: item.raw,
          },
        ]
      : []
  ).filter((d) => isPositiveNumericId(d.idDespesa));

  if (initialLinked.length === 0) {
    return {
      success: false,
      blocked: true,
      updatedIds: [],
      error: item.blockedReason || 'Nenhum ID numérico de despesa válido encontrado para este item.',
    };
  }

  const processedIds = new Set<string>();
  const updatedIds: string[] = [];
  let blockedError: string | undefined;
  let apiError: string | undefined;

  // Passo 1: Atualiza cada despesa vinculada listada no modal (1 por vez, com strictPreVerify)
  for (const linked of initialLinked) {
    if (processedIds.has(linked.idDespesa)) continue;
    processedIds.add(linked.idDespesa);

    const res = await updateDespesaRecorrenciaTipo(accessToken, {
      idCondominio: condoId,
      idDespesaOuRecorrente: linked.idDespesa,
      novoTipo,
      despesaRaw: linked.raw,
      strictPreVerify: true,
      expectedFornecedor: item.fornecedor,
    });

    if (res.success) {
      updatedIds.push(linked.idDespesa);
    } else if (res.blocked) {
      blockedError = blockedError || res.error;
    } else {
      apiError = apiError || res.error;
    }
  }

  // Se houve bloqueio de segurança ou nenhum sucesso na fase inicial, interrompe imediatamente
  if (updatedIds.length === 0) {
    return {
      success: false,
      blocked: Boolean(blockedError && !apiError),
      updatedIds: [],
      error: blockedError || apiError || 'Não foi possível confirmar a alteração na Superlógica.',
    };
  }

  // Passo 2 (somente ao remover recorrência = 0): verifica se algum lançamento histórico mais antigo
  // do MESMO condomínio + fornecedor + categoria assumiu o lugar na projeção de M, M+1 ou M+2
  if (novoTipo === 'extraordinaria' && !blockedError) {
    const buildBounds = (delta: number) => {
      const d = new Date(referenceMonth.year, referenceMonth.month + delta, 1);
      const y = d.getFullYear();
      const mNum = d.getMonth() + 1;
      const mm = String(mNum).padStart(2, '0');
      const lastDay = new Date(y, mNum, 0).getDate();
      return {
        dtInicio: `${y}-${mm}-01`,
        dtFim: `${y}-${mm}-${String(lastDay).padStart(2, '0')}`,
      };
    };

    const monthsToVerify = [buildBounds(0), buildBounds(1), buildBounds(2)];
    const targetConta = String(item.contaContabil || '').trim();
    const targetDescConta = normalizeSearchText(item.descricaoConta || '').trim();

    for (let pass = 0; pass < 3; pass++) {
      const resurfaced = new Map<string, { idDespesa: string; raw?: Record<string, any> }>();

      const projResults = await Promise.all(
        monthsToVerify.map((b) =>
          fetchDespesasRecorrentesNaoLancadas(accessToken, {
            idCondominio: condoId,
            dtInicio: b.dtInicio,
            dtFim: b.dtFim,
            condominiosList: [{ id: condoId, nome: item.condominioNome }],
          }).catch(() => ({ items: [] as DespesaRecorrentePendente[], total: 0 }))
        )
      );

      for (const proj of projResults) {
        for (const rec of proj.items || []) {
          if (rec.tipoRecorrencia !== 'recorrente_fixa' && rec.tipoRecorrencia !== 'recorrente_variavel') {
            continue;
          }
          const raw = (rec.ultimaDespesaRaw || {}) as Record<string, any>;
          const rawCondo = raw.id_condominio_cond ?? raw.ID_CONDOMINIO_COND ?? rec.idCondominio;
          if (String(rawCondo || '').trim() !== condoId) continue;

          if (!suppliersMatchStrictly(item.fornecedor, rec.fornecedor)) continue;

          // Se ambos têm categoria definida, exige correspondência da categoria para não tocar em outro contrato do mesmo fornecedor
          const recConta = String(rec.contaContabil || '').trim();
          const recDesc = normalizeSearchText(rec.descricaoConta || '').trim();
          if (targetConta && recConta && targetConta !== recConta) continue;
          if (!targetConta && targetDescConta && recDesc && targetDescConta !== recDesc) continue;

          const despId = String(raw.id_despesa_des ?? raw.ID_DESPESA_DES ?? '')
            .replace(/^[pd]_/, '')
            .split('_')[0]
            .trim();
          if (isPositiveNumericId(despId) && !processedIds.has(despId)) {
            resurfaced.set(despId, { idDespesa: despId, raw });
          }
        }
      }

      if (resurfaced.size === 0) {
        break;
      }

      let anyClearedInPass = false;
      for (const extra of resurfaced.values()) {
        processedIds.add(extra.idDespesa);
        const res = await updateDespesaRecorrenciaTipo(accessToken, {
          idCondominio: condoId,
          idDespesaOuRecorrente: extra.idDespesa,
          novoTipo: 'extraordinaria',
          despesaRaw: extra.raw,
          strictPreVerify: true,
          expectedFornecedor: item.fornecedor,
        });
        if (res.success) {
          updatedIds.push(extra.idDespesa);
          anyClearedInPass = true;
        }
      }

      if (!anyClearedInPass) {
        break;
      }
    }
  }

  return {
    success: updatedIds.length > 0 && !apiError && !blockedError,
    blocked: Boolean(blockedError),
    updatedIds,
    error: blockedError || apiError,
  };
}

