import { getEdgeFunctionUrl, DEFAULT_SUPABASE_ANON_KEY } from './supabase';
import { queuedSuperlogicaFetch as fetch } from './superlogicaQueue';

function getSuperlogicaHeaders(accessToken?: string) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    apikey: DEFAULT_SUPABASE_ANON_KEY,
  };
  if (accessToken && accessToken.trim()) {
    headers['Authorization'] = `Bearer ${accessToken.trim()}`;
  }
  return headers;
}
import {
  PlanoMacro,
  ContaAnalitica,
  ContaBancariaItem,
  CondominioItem,
  DespesaItem,
  DespesaApropriacaoItem,
  DespesaParcelaResumo,
  TipoRecorrencia,
  getFormaPagamentoNome,
  getTipoDocumentoNome,
  resolveTipoDocumentoId,
  resolveGrupoSaldo,
  FavorecidoItem,
  FavorecidoFormData,
  ImpostoItem,
  DespesaRecorrentePendente,
  RecorrenciaControleItem,
  RecorrenciaControleTipo,
  RecorrenciaLinkedDespesa,
  LiquidacaoDiariaItem,
  RelatorioFundoReservaItem,
  RelatorioArrecadacoesCompletasResultado,
  TipoBuscaArrecadacao,
  DemonstrativoAcumuladoMes,
  DemonstrativoAcumuladoLinha,
  DemonstrativoAcumuladoResultado,
  Relatorio015AContaResumo,
  GrupoSaldoRelatorio,
  TaxaExtraMatchMotivo,
  OutraReceitaCategoria,
  TaxaExtraTipoResumo,
  OutraReceitaEspecialResumo,
  ContaAuditoriaItem,
  TaxaExtraAlertaItem,
  RelatorioTaxaExtraTesteCondominio,
  RelatorioTaxaExtraTesteResumo,
  FundoReservaMatchMotivo,
  FundoReservaTipoResumo,
  FundoReservaDespesaResumo,
  FundoReservaCaixaItem,
  FundoReservaBancoInfo,
  FundoReservaCondominioResultado,
  RelatorioFundoReservaInvestigacaoResumo,
  SaldoContaBancariaLinha,
  SaldoGrupoLinha,
  SaldosAtuaisTabelaResumo,
  SaldosAtuaisTentativaDiagnostico,
  SaldosAtuaisResultado,
} from '../types';
import { detectCategoria } from './defaultAccounts';
import { useDebugStore } from './debugStore';
import {
  normalizeSearchText,
  isHiddenCondominio,
  isTestCondominio888,
  sortCondominiosByClientCode,
} from './stringUtils';
import {
  registerCondominiosClosingDates,
  getCondominioClosingDateIso,
  hasCondominioClosingDateCached,
  setCondominioClosingDateIso,
  checkDateAgainstClosingPeriod,
  getDespesaClosedPeriodBlockReason,
  parseClosingOrApiDateToIso,
} from './closingDateGuard';
import {
  computeBusinessDayRolloverWindow,
  getNonBusinessDayShortLabel,
} from './brazilHolidays';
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
} from './parcelasManager';

// In-memory high-speed cache
const cache = new Map<string, { data: any; timestamp: number }>();
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

function getCached<T>(key: string): T | null {
  const item = cache.get(key);
  if (!item) {
    try {
      const stored = sessionStorage.getItem(`sl_cache_${key}`);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Date.now() - parsed.timestamp < CACHE_TTL_MS) {
          cache.set(key, parsed);
          return parsed.data as T;
        }
      }
    } catch {
      // ignore
    }
    return null;
  }
  if (Date.now() - item.timestamp > CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return item.data as T;
}

function setCached(key: string, data: any): void {
  const entry = { data, timestamp: Date.now() };
  cache.set(key, entry);
  try {
    sessionStorage.setItem(`sl_cache_${key}`, JSON.stringify(entry));
  } catch {
    // ignore quota errors
  }
}

export interface ResolvedParcelaLabel {
  numParcela: string;
  parcelaAtual?: number;
  totalParcelas?: number;
}

interface ParcelasCacheEntry {
  resolved: boolean;
  byParcelaId: Record<string, ResolvedParcelaLabel>;
  fallback?: ResolvedParcelaLabel;
}

const parcelasLabelCache = new Map<string, ParcelasCacheEntry>();
const parcelasInFlightMap = new Map<string, Promise<ParcelasCacheEntry | null>>();

function normalizeDespCacheKey(idCondominio?: string, idDespesa?: string): string | null {
  const cleanCondo = String(idCondominio || '').trim();
  const rawDesp = String(idDespesa || '')
    .replace(/^[pd]_/, '')
    .split('_')[0]
    .trim();
  if (!cleanCondo || !rawDesp || !/^\d+$/.test(rawDesp) || rawDesp === '0') return null;
  return `${cleanCondo}::${String(Number(rawDesp))}`;
}

function normalizeParcelaCacheKey(idParcela?: string): string {
  return String(idParcela || '').replace(/^[pd]_/, '').trim();
}

function recordParcelasInCache(
  idCondominio: string | undefined,
  idDespesa: string | undefined,
  parcelas: Array<{
    idParcela?: string;
    numParcela?: string;
    parcelaAtual?: number;
    totalParcelas?: number;
  }>
): void {
  const despKey = normalizeDespCacheKey(idCondominio, idDespesa);
  if (!despKey) return;

  const byParcelaId: Record<string, ResolvedParcelaLabel> = {};
  let fallback: ResolvedParcelaLabel | undefined;

  for (const p of parcelas) {
    const label =
      p.numParcela ||
      (p.parcelaAtual && p.totalParcelas && p.totalParcelas > 1
        ? `${p.parcelaAtual} de ${p.totalParcelas}`
        : undefined);
    if (!label || (p.totalParcelas !== undefined && p.totalParcelas <= 1)) continue;
    const entry: ResolvedParcelaLabel = {
      numParcela: label,
      parcelaAtual: p.parcelaAtual,
      totalParcelas: p.totalParcelas,
    };
    const pKey = normalizeParcelaCacheKey(p.idParcela);
    if (pKey) {
      byParcelaId[pKey] = entry;
    }
    if (!fallback) {
      fallback = entry;
    }
  }

  parcelasLabelCache.set(despKey, {
    resolved: true,
    byParcelaId,
    fallback,
  });
}

export function getCachedParcelaLabel(
  idCondominio?: string,
  idDespesa?: string,
  idParcela?: string
): ResolvedParcelaLabel | undefined {
  const despKey = normalizeDespCacheKey(idCondominio, idDespesa);
  if (!despKey) return undefined;
  const cached = parcelasLabelCache.get(despKey);
  if (!cached) return undefined;
  const pKey = normalizeParcelaCacheKey(idParcela);
  if (pKey && cached.byParcelaId[pKey]) {
    return cached.byParcelaId[pKey];
  }
  return undefined;
}

export function clearSuperlogicaCache(): void {
  cache.clear();
  parcelasLabelCache.clear();
  parcelasInFlightMap.clear();
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('sl_despesas_local_store');
      localStorage.removeItem('sl_deleted_despesas_blacklist');
      localStorage.removeItem('sl_custom_despesas');
      Object.keys(localStorage).forEach((k) => {
        if (k.startsWith('sl_despesa') || k.startsWith('sl_deleted_') || k.startsWith('sl_cache_')) {
          localStorage.removeItem(k);
        }
      });
    }
    if (typeof sessionStorage !== 'undefined') {
      Object.keys(sessionStorage).forEach((k) => {
        if (k.startsWith('sl_cache_') || k.startsWith('sl_despesa')) {
          sessionStorage.removeItem(k);
        }
      });
    }
  } catch {
    // ignore
  }
}

// Immediately purge any stale local expense caches on bundle initialization
clearSuperlogicaCache();

const CUSTOM_CONDOMINIOS_KEY = 'sl_custom_condominios';

export function getCustomCondominios(): CondominioItem[] {
  try {
    const raw = localStorage.getItem(CUSTOM_CONDOMINIOS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveCustomCondominio(cond: CondominioItem): void {
  try {
    const current = getCustomCondominios();
    const updated = [cond, ...current.filter((c) => c.id !== cond.id)];
    localStorage.setItem(CUSTOM_CONDOMINIOS_KEY, JSON.stringify(updated));
  } catch {
    // ignore
  }
}

const SUPERLOGICA_UF_BY_ID: Record<string, string> = {
  '1': 'AC',
  '2': 'AL',
  '3': 'AM',
  '4': 'AP',
  '5': 'BA',
  '6': 'CE',
  '7': 'DF',
  '8': 'ES',
  '9': 'GO',
  '10': 'MA',
  '11': 'MG',
  '12': 'MS',
  '13': 'MT',
  '14': 'PA',
  '15': 'PB',
  '16': 'PE',
  '17': 'PI',
  '18': 'PR',
  '19': 'RJ',
  '20': 'RN',
  '21': 'RO',
  '22': 'RS',
  '23': 'SC',
  '24': 'SE',
  '25': 'SP',
  '26': 'TO',
  '27': 'RR',
};

function normalizeSuperlogicaUf(raw: unknown): string | undefined {
  if (raw === null || raw === undefined) return undefined;
  const trimmed = String(raw).trim();
  if (!trimmed) return undefined;
  if (SUPERLOGICA_UF_BY_ID[trimmed]) {
    return SUPERLOGICA_UF_BY_ID[trimmed];
  }
  return trimmed.toUpperCase();
}

function cleanCondoText(raw: unknown): string | undefined {
  if (raw === null || raw === undefined) return undefined;
  const trimmed = String(raw).trim();
  return trimmed ? trimmed : undefined;
}

function buildEnderecoCompleto(parts: {
  endereco?: string;
  numero?: string;
  complemento?: string;
  bairro?: string;
  cidade?: string;
  estado?: string;
  cep?: string;
}): string | undefined {
  const streetParts: string[] = [];
  if (parts.endereco) {
    streetParts.push(parts.numero ? `${parts.endereco}, ${parts.numero}` : parts.endereco);
  } else if (parts.numero) {
    streetParts.push(parts.numero);
  }
  if (parts.complemento) {
    streetParts.push(parts.complemento);
  }
  if (parts.bairro) {
    streetParts.push(parts.bairro);
  }
  const cityUf = [parts.cidade, parts.estado].filter(Boolean).join('/');
  if (cityUf) {
    streetParts.push(cityUf);
  }
  if (parts.cep) {
    const cepDigits = parts.cep.replace(/\D/g, '');
    const formattedCep =
      cepDigits.length === 8 ? `${cepDigits.slice(0, 5)}-${cepDigits.slice(5)}` : parts.cep;
    streetParts.push(`CEP ${formattedCep}`);
  }
  return streetParts.length > 0 ? streetParts.join(' - ') : undefined;
}

export function parseCondominiosResponse(data: any): CondominioItem[] {
  if (!data) return [];

  let lista: any[] = [];
  if (Array.isArray(data)) {
    lista = data;
  } else if (Array.isArray(data?.data)) {
    lista = data.data;
  } else if (Array.isArray(data?.condominios)) {
    lista = data.condominios;
  } else if (Array.isArray(data?.retorno)) {
    lista = data.retorno;
  } else if (Array.isArray(data?.itens)) {
    lista = data.itens;
  } else if (Array.isArray(data?.resultado)) {
    lista = data.resultado;
  } else if (typeof data === 'object' && data !== null) {
    // Check if data itself is a single condominium item (e.g. from an ID lookup)
    const hasId =
      data.ID_CONDOMINIO_COND !== undefined ||
      data.id_condominio_cond !== undefined ||
      data.ID_COND !== undefined ||
      data.id_cond !== undefined ||
      data.id !== undefined;
    const hasNome =
      data.ST_NOME_COND ||
      data.st_nome_cond ||
      data.ST_FANTASIA_COND ||
      data.st_fantasia_cond ||
      data.ST_NOME_CON ||
      data.nome;

    if (hasId || hasNome) {
      lista = [data];
    } else {
      const values = Object.values(data).filter(
        (v: any) =>
          v &&
          typeof v === 'object' &&
          (v.ID_CONDOMINIO_COND ||
            v.id_condominio_cond ||
            v.ID_COND ||
            v.id_cond ||
            v.ST_NOME_COND ||
            v.st_nome_cond ||
            v.ST_FANTASIA_COND ||
            v.nome ||
            v.id)
      );
      if (values.length > 0) {
        lista = values as any[];
      }
    }
  }

  return lista
    .map((item: any, idx: number): CondominioItem | null => {
      if (!item || typeof item !== 'object') return null;

      const id = String(
        item.ID_CONDOMINIO_COND ??
          item.id_condominio_cond ??
          item.ID_COND ??
          item.id_cond ??
          item.id ??
          item.codigo ??
          item.ID ??
          idx + 1
      ).trim();

      const nome =
        item.ST_NOME_COND ||
        item.st_nome_cond ||
        item.ST_FANTASIA_COND ||
        item.st_fantasia_cond ||
        item.ST_NOME_CON ||
        item.st_nome_con ||
        item.ST_DESCRICAO_COND ||
        item.st_descricao_cond ||
        item.nome ||
        item.name ||
        item.descricao ||
        `Condomínio ID ${id}`;

      const endereco = cleanCondoText(
        item.ST_ENDERECO_COND ??
          item.st_endereco_cond ??
          item.ST_LOGRADOURO_COND ??
          item.st_logradouro_cond ??
          item.endereco
      );
      const numero = cleanCondoText(
        item.ST_NUMEROENDERECO_COND ??
          item.st_numeroendereco_cond ??
          item.ST_NUMERO_COND ??
          item.st_numero_cond ??
          item.numero
      );
      const complemento = cleanCondoText(
        item.ST_COMPLEMENTO_COND ??
          item.st_complemento_cond ??
          item.ST_COMPLEMENTOENDERECO_COND ??
          item.st_complementoendereco_cond ??
          item.complemento
      );
      const bairro = cleanCondoText(
        item.ST_BAIRRO_COND ?? item.st_bairro_cond ?? item.bairro
      );
      const cep = cleanCondoText(item.ST_CEP_COND ?? item.st_cep_cond ?? item.cep);
      const cidade = cleanCondoText(
        item.ST_CIDADE_COND ?? item.st_cidade_cond ?? item.cidade
      );
      const estado = normalizeSuperlogicaUf(
        item.ST_ESTADO_COND ??
          item.st_estado_cond ??
          item.ST_UF_COND ??
          item.st_uf_cond ??
          item.estado ??
          item.uf
      );
      const enderecoCompleto = buildEnderecoCompleto({
        endereco,
        numero,
        complemento,
        bairro,
        cidade,
        estado,
        cep,
      });

      return {
        id,
        nome: String(nome).trim(),
        fantasia: cleanCondoText(item.ST_FANTASIA_COND ?? item.st_fantasia_cond),
        cnpj: cleanCondoText(
          item.ST_CNPJ_COND ??
            item.st_cnpj_cond ??
            item.ST_CPF_COND ??
            item.st_cpf_cond ??
            item.cnpj
        ),
        cidade,
        estado,
        endereco,
        numero,
        complemento,
        bairro,
        cep,
        enderecoCompleto,
        fechamento:
          item.DT_FECHAMENTO_COND ||
          item.dt_fechamento_cond ||
          item.DT_ULTIMOFECHAMENTO_COND ||
          item.dt_ultimofechamento_cond ||
          item.DT_FECHAMENTOMES_COND ||
          item.dt_fechamentomes_cond ||
          item.fechamento,
        idPlanoConta: item.ID_PLANOCONTA_PLC || item.id_planoconta_plc || item.idPlanoConta,
        ativo:
          item.FL_ATIVO_COND === undefined
            ? true
            : item.FL_ATIVO_COND === '1' ||
              item.fl_ativo_cond === '1' ||
              item.fl_ativo_cond === 1 ||
              item.FL_ATIVO_COND === 1,
        raw: item,
      };
    })
    .filter((c): c is CondominioItem => c !== null && Boolean(c.id) && !isHiddenCondominio(c));
}

export interface FetchCondominiosOptions {
  forceRefresh?: boolean;
  search?: string;
  id?: string;
  includeFullDetails?: boolean;
}

export async function fetchCondominios(
  accessToken: string,
  options?: boolean | FetchCondominiosOptions
): Promise<{ condominios: CondominioItem[]; raw: any; fromCache?: boolean; error?: string }> {
  const forceRefresh = typeof options === 'boolean' ? options : options?.forceRefresh ?? false;
  const searchQuery = typeof options === 'object' ? options?.search?.trim() : undefined;
  const targetId = typeof options === 'object' ? options?.id?.trim() : undefined;
  const includeFullDetails = typeof options === 'object' ? options?.includeFullDetails ?? false : false;

  const fullSuffix = includeFullDetails ? '_full' : '';
  const cacheKey = searchQuery
    ? `condominios_search_${searchQuery}${fullSuffix}`
    : targetId
    ? `condominios_id_${targetId}${fullSuffix}`
    : `condominios_list${fullSuffix}`;

  if (!forceRefresh) {
    const cached = getCached<CondominioItem[]>(cacheKey);
    if (cached && cached.length > 0) {
      const cleanCached = sortCondominiosByClientCode(cached);
      if (cleanCached.length > 0) {
        registerCondominiosClosingDates(cleanCached);
        return { condominios: cleanCached, raw: { cached: true }, fromCache: true };
      }
    }
  }

  const baseUrl = getEdgeFunctionUrl();
  const fullDetailsParam = includeFullDetails ? '&apenasColunasPrincipais=0' : '';

  // Candidate endpoints on Supabase Edge Function (sempre com comDataFechamento=1)
  const candidateUrls: string[] = [];

  if (targetId) {
    candidateUrls.push(
      `${baseUrl}?acao=condominios&id=${encodeURIComponent(targetId)}&comDataFechamento=1${fullDetailsParam}`,
      `${baseUrl}?acao=condominios/get&id=${encodeURIComponent(targetId)}&comDataFechamento=1${fullDetailsParam}`,
      `${baseUrl}?acao=condominio&id=${encodeURIComponent(targetId)}&comDataFechamento=1${fullDetailsParam}`,
      `${baseUrl}?acao=condominios&idCondominio=${encodeURIComponent(targetId)}&comDataFechamento=1${fullDetailsParam}`,
      `${baseUrl}?acao=condominios&id=-1&pesquisa=${encodeURIComponent(targetId)}&comDataFechamento=1${fullDetailsParam}`
    );
  } else if (searchQuery) {
    candidateUrls.push(
      `${baseUrl}?acao=condominios&id=-1&pesquisa=${encodeURIComponent(searchQuery)}&somenteCondominiosAtivos=1&comDataFechamento=1&itensPorPagina=100${fullDetailsParam}`,
      `${baseUrl}?acao=condominios&pesquisa=${encodeURIComponent(searchQuery)}&comDataFechamento=1&itensPorPagina=100${fullDetailsParam}`,
      `${baseUrl}?acao=condominios/get&id=-1&pesquisa=${encodeURIComponent(searchQuery)}&comDataFechamento=1&itensPorPagina=100${fullDetailsParam}`
    );
  } else {
    candidateUrls.push(
      `${baseUrl}?acao=condominios&id=-1&somenteCondominiosAtivos=1&comDataFechamento=1&itensPorPagina=100${fullDetailsParam}`,
      `${baseUrl}?acao=condominios&id=-1&comDataFechamento=1&itensPorPagina=100${fullDetailsParam}`,
      `${baseUrl}?acao=condominios/get&id=-1&comDataFechamento=1&itensPorPagina=100${fullDetailsParam}`,
      `${baseUrl}?acao=condominios&comDataFechamento=1&itensPorPagina=100${fullDetailsParam}`
    );
  }

  let lastError: string | undefined;
  let lastData: any = null;
  let stopCandidateLoop = false;
  const maxPages = targetId ? 1 : 50;

  for (const baseCandidateUrl of candidateUrls) {
    if (stopCandidateLoop) break;
    const collectedMap = new Map<string, CondominioItem>();
    let page = 1;
    let hasMore = true;

    while (hasMore && page <= maxPages) {
      const url = targetId
        ? baseCandidateUrl
        : `${baseCandidateUrl}${baseCandidateUrl.includes('?') ? '&' : '?'}pagina=${page}`;

      try {
        const response = await fetch(url, {
          method: 'GET',
          headers: getSuperlogicaHeaders(accessToken),
        });

        const text = await response.text();
        let data: any;
        try {
          data = JSON.parse(text);
        } catch {
          const isScheduledPause = /pausa programada|manuten[çc][ãa]o/i.test(text);
          if (isScheduledPause) {
            lastError = `A API da Superlógica está em pausa programada / manutenção no momento (HTTP ${response.status}). Aguarde alguns minutos e clique em Tentar novamente.`;
            stopCandidateLoop = true;
          } else if (response.status === 429) {
            lastError =
              'A API da Superlógica atingiu o limite temporário de requisições (HTTP 429). Aguarde alguns instantes e clique em Tentar novamente.';
            stopCandidateLoop = true;
          } else {
            lastError = `Resposta da API não é JSON válido (HTTP ${response.status}): ${text.slice(0, 100)}`;
            if (response.status === 401 || response.status === 403) {
              stopCandidateLoop = true;
            }
          }
          break;
        }

        if (!response.ok) {
          const codeSuffix = data?.code ? ` (${data.code})` : '';
          lastError = `${data?.error || data?.message || data?.msg || `Erro HTTP ${response.status}`}${codeSuffix}`;
          lastData = data;
          if (response.status === 401 || response.status === 403 || response.status === 429) {
            stopCandidateLoop = true;
          }
          break;
        }

        const parsedList = parseCondominiosResponse(data);
        lastData = data;

        if (parsedList.length > 0) {
          let newCount = 0;
          parsedList.forEach((c) => {
            if (!collectedMap.has(c.id)) {
              newCount++;
            }
            collectedMap.set(c.id, c);
          });

          if (targetId || newCount === 0 || parsedList.length < 50) {
            hasMore = false;
          } else {
            page++;
          }
        } else {
          if (page === 1 && data?.status && data?.description && !Array.isArray(data)) {
            lastError = `Superlógica status ${data.status}: ${data.description}`;
          }
          hasMore = false;
        }
      } catch (err: any) {
        lastError = `Falha ao conectar: ${err.message}`;
        break;
      }
    }

    if (collectedMap.size > 0) {
      // Merge with any custom condominiums
      const custom = getCustomCondominios();
      custom.forEach((c) => {
        if (!collectedMap.has(c.id) && !isHiddenCondominio(c)) collectedMap.set(c.id, c);
      });
      const combined = sortCondominiosByClientCode(Array.from(collectedMap.values()));

      registerCondominiosClosingDates(combined);
      setCached(cacheKey, combined);
      return { condominios: combined, raw: lastData };
    }
  }

  // If API returned custom condominiums registered by user, return those
  const custom = sortCondominiosByClientCode(getCustomCondominios());

  if (searchQuery || targetId) {
    const q = (searchQuery || targetId || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const filteredCustom = custom.filter((c) => {
      const nome = (c.nome || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const id = String(c.id);
      return nome.includes(q) || id === q || id.includes(q);
    });

    return {
      condominios: filteredCustom,
      raw: lastData,
      error: lastError,
    };
  }

  return {
    condominios: custom,
    raw: lastData,
    error: lastError,
  };
}

/**
 * Resolve a data de fechamento contábil/financeiro (YYYY-MM-DD) de um condomínio,
 * consultando a API (`condominios/get?comDataFechamento=1`) caso ainda não esteja em cache.
 */
export async function resolveCondominioClosingDateIso(
  accessToken: string,
  idCondominio?: string | null
): Promise<string> {
  const cleanId = String(idCondominio || '').trim();
  if (!cleanId || cleanId === '-1' || cleanId === '0') return '';

  if (hasCondominioClosingDateCached(cleanId)) {
    return getCondominioClosingDateIso(cleanId);
  }

  try {
    const res = await fetchCondominios(accessToken, { id: cleanId });
    if (res.condominios && res.condominios.length > 0) {
      registerCondominiosClosingDates(res.condominios);
    }
    if (!hasCondominioClosingDateCached(cleanId)) {
      setCondominioClosingDateIso(cleanId, '');
    }
  } catch {
    // Em caso de falha transitória, retorna o valor em cache (vazio se desconhecido)
  }

  return getCondominioClosingDateIso(cleanId);
}

export async function fetchPlanos(
  accessToken: string,
  idCondominio: string = '-1',
  forceRefresh: boolean = false
): Promise<{ planos: PlanoMacro[]; raw: any; fromCache?: boolean; error?: string }> {
  const cacheKey = `planos_${idCondominio}`;

  if (!forceRefresh) {
    const cached = getCached<PlanoMacro[]>(cacheKey);
    if (cached && cached.length > 0) {
      return { planos: cached, raw: { cached: true }, fromCache: true };
    }
  }

  const baseUrl = getEdgeFunctionUrl();
  const url = `${baseUrl}?acao=planos&idCondominio=${encodeURIComponent(idCondominio)}`;

  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: getSuperlogicaHeaders(accessToken),
    });

    const text = await response.text();
    let data: any;
    try {
      data = JSON.parse(text);
    } catch {
      return {
        planos: [],
        raw: text,
        error: `Resposta da API não é um JSON válido (HTTP ${response.status}): ${text.slice(0, 150)}`,
      };
    }

    if (!response.ok) {
      const errorMsg =
        data?.error ||
        data?.message ||
        data?.msg ||
        (typeof data === 'string' ? data : `Erro HTTP ${response.status}`);
      return { planos: [], raw: data, error: errorMsg };
    }

    // Inspect list structure
    let lista: any[] = [];
    if (Array.isArray(data)) {
      lista = data;
    } else if (Array.isArray(data?.data)) {
      lista = data.data;
    } else if (Array.isArray(data?.planos)) {
      lista = data.planos;
    } else if (Array.isArray(data?.retorno)) {
      lista = data.retorno;
    } else if (typeof data === 'object' && data !== null) {
      if (data.status && data.description && !Array.isArray(data)) {
        return {
          planos: [],
          raw: data,
          error: `Superlógica retornou status ${data.status}: ${data.description}`,
        };
      }
      const values = Object.values(data);
      if (values.length > 0 && typeof values[0] === 'object') {
        lista = values as any[];
      }
    }

    // If list is empty and user requested -1, attempt automatic fallback without idCondominio or with acao=planocontas
    if (lista.length === 0 && idCondominio === '-1') {
      try {
        const fallbackUrl = `${baseUrl}?acao=planocontas`;
        const fallbackResp = await fetch(fallbackUrl, {
          method: 'GET',
          headers: getSuperlogicaHeaders(accessToken),
        });
        if (fallbackResp.ok) {
          const fallbackData = await fallbackResp.json();
          const fallbackList = Array.isArray(fallbackData) ? fallbackData : fallbackData?.data || [];
          if (fallbackList.length > 0) {
            lista = fallbackList;
            data = fallbackData;
          }
        }
      } catch {
        // ignore fallback failure
      }
    }

    const planos: PlanoMacro[] = lista.map((item: any, idx: number) => {
      const id = String(
        item.ID_PLANODECONTAS_PLC ??
          item.id ??
          item.ID_PLANO_PLC ??
          item.id_planodecontas_plc ??
          item.id_plano ??
          item.ST_CODIGO_PLC ??
          idx
      );

      const nome =
        item.ST_NOME_PLC ||
        item.st_nome_plc ||
        item.ST_DESCRICAO_PLC ||
        item.st_descricao_plc ||
        item.ST_DESCRICAO_PLAN ||
        item.st_descricao_plan ||
        item.nome ||
        item.name ||
        `Plano ID ${id}`;

      return {
        id,
        nome,
        codigo: item.ST_CODIGO_PLC || item.ST_CONTA_PLC,
        raw: item,
      };
    });

    if (planos.length > 0) {
      setCached(cacheKey, planos);
    }

    return { planos, raw: data };
  } catch (err: any) {
    return {
      planos: [],
      raw: null,
      error: `Falha de conexão com a Edge Function: ${err.message}`,
    };
  }
}

// Helper to verify if a string has real descriptive words (contains letters, not just numeric masks or codes)
export function containsWords(val: any): boolean {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (trimmed.length < 2) return false;
  // If it's purely digits, dots, dashes, slashes, colons, underscores:
  if (/^[\d\.\-\/\:_\s]+$/.test(trimmed)) return false;
  // Must have at least one alphabetic character (including Portuguese accents):
  if (!/[a-zA-ZáéíóúÁÉÍÓÚãõÃÕâêôÂÊÔçÇàèìòùÀÈÌÒÙäëïöüÄËÏÖÜ]/.test(trimmed)) return false;
  // Exclude raw technical tokens or generic labels:
  if (/^Conta\s+\d+$/i.test(trimmed)) return false;
  if (/^Plano\s+Mestre/i.test(trimmed)) return false;
  if (trimmed.toLowerCase().includes('atualize a edge function')) return false;
  return true;
}

export function parseContasBancariasResponse(data: any): ContaBancariaItem[] {
  if (!data) return [];
  
  const candidates: any[] = [];

  const extractItems = (obj: any, depth = 0) => {
    if (!obj || depth > 5) return;
    if (Array.isArray(obj)) {
      for (const item of obj) {
        if (item && typeof item === 'object') {
          if (Array.isArray(item.CONTASBANCARIAS)) extractItems(item.CONTASBANCARIAS, depth + 1);
          if (Array.isArray(item.contasbancarias)) extractItems(item.contasbancarias, depth + 1);
          if (Array.isArray(item.contas)) extractItems(item.contas, depth + 1);
          if (Array.isArray(item.data)) extractItems(item.data, depth + 1);

          if (
            item.ID_CONTABANCO_CB ||
            item.id_contabanco_cb ||
            item.ID_CONTA_CB ||
            item.id_conta_cb ||
            item.ST_CONTA_CB ||
            item.st_conta_cb ||
            item.ST_DESCRICAO_CB ||
            item.st_descricao_cb ||
            item.ID_CB ||
            item.id_cb ||
            item.ST_BANCO_BANC ||
            item.st_banco_banc ||
            (item.id && (item.agencia || item.conta || item.banco || item.nome_banco))
          ) {
            candidates.push(item);
          }
        }
      }
    } else if (typeof obj === 'object') {
      if (Array.isArray(obj.data)) extractItems(obj.data, depth + 1);
      if (Array.isArray(obj.CONTASBANCARIAS)) extractItems(obj.CONTASBANCARIAS, depth + 1);
      if (Array.isArray(obj.contasbancarias)) extractItems(obj.contasbancarias, depth + 1);
      if (Array.isArray(obj.contas)) extractItems(obj.contas, depth + 1);
      if (Array.isArray(obj.retorno)) extractItems(obj.retorno, depth + 1);
      if (Array.isArray(obj.itens)) extractItems(obj.itens, depth + 1);
      if (Array.isArray(obj.resultado)) extractItems(obj.resultado, depth + 1);

      if (
        obj.ID_CONTABANCO_CB ||
        obj.id_contabanco_cb ||
        obj.ID_CONTA_CB ||
        obj.id_conta_cb ||
        obj.ST_CONTA_CB ||
        obj.st_conta_cb ||
        obj.ST_DESCRICAO_CB ||
        obj.st_descricao_cb ||
        obj.ID_CB ||
        obj.id_cb
      ) {
        candidates.push(obj);
      }

      // Handle associative objects with numeric keys { "0": {...}, "1": {...} }
      const keys = Object.keys(obj);
      if (keys.length > 0 && keys.every((k) => !isNaN(Number(k)))) {
        extractItems(Object.values(obj), depth + 1);
      }
    }
  };

  extractItems(data);

  // Fallback: If no candidate identified by specific fields, but data is an array of objects
  let rawList = candidates;
  if (rawList.length === 0 && Array.isArray(data) && data.length > 0 && typeof data[0] === 'object') {
    rawList = data;
  }

  const result: ContaBancariaItem[] = [];
  const seenIds = new Set<string>();

  rawList.forEach((item, index) => {
    if (!item || typeof item !== 'object') return;
    const id = String(
      item.ID_CONTABANCO_CB ??
      item.id_contabanco_cb ??
      item.ID_CONTA_CB ??
      item.id_conta_cb ??
      item.ID_CB ??
      item.id_cb ??
      item.id ??
      item.ID ??
      index + 1
    ).trim();

    if (seenIds.has(id)) return;
    seenIds.add(id);

    const idBanco = String(
      item.ID_BANCO_BANC ??
      item.id_banco_banc ??
      item.ID_BANCO ??
      item.id_banco ??
      ''
    ).trim();

    const nomeBanco = (
      item.ST_NOME_BANC ??
      item.st_nome_banc ??
      item.ST_BANCO_BANC ??
      item.st_banco_banc ??
      item.ST_BANCO ??
      item.st_banco ??
      item.banco ??
      item.nome_banco ??
      ''
    ).trim();

    const agencia = (
      item.ST_NUMERO_AGB ??
      item.st_numero_agb ??
      item.ST_AGENCIA_AGB ??
      item.st_agencia_agb ??
      item.agencia ??
      ''
    ).trim();

    const conta = (
      item.ST_CONTA_CB ??
      item.st_conta_cb ??
      item.ST_NUMERO_CB ??
      item.st_numero_cb ??
      item.conta ??
      ''
    ).trim();

    const descricao = (
      item.ST_DESCRICAO_CB ??
      item.st_descricao_cb ??
      item.ST_NOME_CB ??
      item.st_nome_cb ??
      item.descricao ??
      item.nome ??
      ''
    ).trim();

    const isPrincipal =
      String(
        item.FL_PRINCIPAL_CB ??
        item.fl_principal_cb ??
        item.FL_PADRAO_CB ??
        item.fl_padrao_cb ??
        item.principal ??
        '0'
      ) === '1' ||
      item.FL_PRINCIPAL_CB === 1 ||
      item.principal === true;

    const saldo = parseFloat(String(item.VL_SALDO_CB ?? item.vl_saldo_cb ?? item.saldo ?? 0).replace(',', '.')) || 0;

    let fullDesc = descricao;
    if (!fullDesc) {
      if (nomeBanco) {
        fullDesc = conta ? `${nomeBanco} (Ag: ${agencia || '-'} CC: ${conta})` : nomeBanco;
      } else if (conta) {
        fullDesc = `Conta CC: ${conta} ${agencia ? `(Ag: ${agencia})` : ''}`;
      } else {
        fullDesc = `Conta Bancária #${id}`;
      }
    }

    result.push({
      id,
      idBanco: idBanco || undefined,
      nomeBanco: nomeBanco || undefined,
      agencia: agencia || undefined,
      conta: conta || undefined,
      descricao: fullDesc,
      principal: isPrincipal,
      saldo,
      raw: item,
    });
  });

  return result;
}

export async function fetchContasBancarias(
  accessToken: string,
  idCondominio: string,
  forceRefresh: boolean = false
): Promise<{ contasBancarias: ContaBancariaItem[]; error?: string }> {
  if (!idCondominio || idCondominio === '-1') {
    return { contasBancarias: [] };
  }

  const cacheKey = `contas_bancarias_${idCondominio}`;
  if (!forceRefresh) {
    const cached = getCached<ContaBancariaItem[]>(cacheKey);
    if (cached && cached.length > 0) {
      return { contasBancarias: cached };
    }
  }

  const baseUrl = getEdgeFunctionUrl();

  const attempts = [
    {
      label: 'contabancos/index (Oficial)',
      url: `${baseUrl}?acao=contabancos/index&exibirDadosAgencia=1&exibirContasFechadas=1&exibirDadosBanco=1&exibirContasAtivas=1&idCondominio=${encodeURIComponent(idCondominio)}`,
    },
    {
      label: 'contabancos',
      url: `${baseUrl}?acao=contabancos&exibirDadosAgencia=1&exibirContasFechadas=1&exibirDadosBanco=1&exibirContasAtivas=1&idCondominio=${encodeURIComponent(idCondominio)}`,
    },
    {
      label: 'contasbancarias/index',
      url: `${baseUrl}?acao=contasbancarias/index&idCondominio=${encodeURIComponent(idCondominio)}&ID_CONDOMINIO_COND=${encodeURIComponent(idCondominio)}&apenasContasAtivas=1`,
    },
    {
      label: 'condominios/get (comDadosDasContasEReceitas)',
      url: `${baseUrl}?acao=condominios/get&id=${encodeURIComponent(idCondominio)}&comDadosDasContasEReceitas=1&apenasColunasPrincipais=0`,
    },
  ];

  let lastErrorMsg = '';

  for (const attempt of attempts) {
    try {
      const response = await fetch(attempt.url, {
        method: 'GET',
        headers: getSuperlogicaHeaders(accessToken),
      });

      const text = await response.text();
      let data: any;
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }

      // Log directly to debug store so errors/responses appear in Debug Panel
      useDebugStore.getState().addLog({
        url: attempt.url,
        method: 'GET',
        requestBody: null,
        responseStatus: response.status,
        responseBody: data,
        error: !response.ok ? (typeof data === 'object' ? data?.error || data?.message || data?.msg || `HTTP ${response.status}` : text) : undefined,
      });

      if (response.ok && data) {
        const parsed = parseContasBancariasResponse(data);
        if (parsed.length > 0) {
          setCached(cacheKey, parsed);
          return { contasBancarias: parsed };
        }
      } else if (!response.ok) {
        lastErrorMsg = typeof data === 'object' && (data?.error || data?.message || data?.msg)
          ? (data.error || data.message || data.msg)
          : `HTTP ${response.status}: ${String(text).slice(0, 100)}`;
      }
    } catch (err: any) {
      lastErrorMsg = err?.message || 'Erro de conexão';
      useDebugStore.getState().addLog({
        url: attempt.url,
        method: 'GET',
        requestBody: null,
        responseStatus: null,
        responseBody: null,
        error: `Exceção na requisição de Contas Bancárias (${attempt.label}): ${err.message}`,
      });
      console.warn(`[Superlógica] Falha na tentativa (${attempt.label}):`, err);
    }
  }

  // Fallback: check if the cached/loaded condominium list has raw data with contas
  const cachedCondos = getCached<CondominioItem[]>('condominios_list') || [];
  const activeCondo = cachedCondos.find((c) => String(c.id) === String(idCondominio));
  if (activeCondo?.raw) {
    const parsedFromCondo = parseContasBancariasResponse(activeCondo.raw);
    if (parsedFromCondo.length > 0) {
      setCached(cacheKey, parsedFromCondo);
      return { contasBancarias: parsedFromCondo };
    }
  }

  return { contasBancarias: [], error: lastErrorMsg || 'Nenhuma conta bancária retornada pela API' };
}

// Helper to strip redundant mask prefixes if the description has them (e.g. "1.1.7 - Telefone" -> "Telefone")
export function cleanAccountName(text: string, code?: string): string {
  let cleaned = text.trim();
  if (code && cleaned.startsWith(code)) {
    cleaned = cleaned.substring(code.length).replace(/^[\s\-–—\:\.]+/g, '').trim();
  }
  // Also strip any leading structural numbering like "1.1.7 - " or "1.1.07 "
  cleaned = cleaned.replace(/^\d+(\.\d+)+[\s\-–—\:\.]+/g, '').trim();
  return cleaned || text.trim();
}

export async function fetchContasAnaliticas(
  accessToken: string,
  idPlano: string,
  idCondominio: string = '-1',
  forceRefresh: boolean = false
): Promise<{ contas: ContaAnalitica[]; raw: any; fromCache?: boolean; error?: string }> {
  const cacheKey = `contas_${idPlano}_${idCondominio}`;

  if (!forceRefresh) {
    const cached = getCached<ContaAnalitica[]>(cacheKey);
    if (cached && cached.length > 0) {
      // Invalidate cache if it contains generic "Conta 1", "Plano Mestre", OR if names lack real descriptive words (like raw "1.1.7")
      const isStaleOrGeneric = cached.some(
        (c) =>
          !containsWords(c.nome) ||
          c.nome.includes('Plano Mestre') ||
          c.nome.includes('Atualize a Edge Function') ||
          /^Conta\s+\d+$/i.test(c.nome.trim()) ||
          /^[\d\.\-\/\:_\s]+$/.test(c.nome.trim())
      );
      if (!isStaleOrGeneric) {
        return { contas: cached, raw: { cached: true }, fromCache: true };
      }
    }
  }

  const baseUrl = getEdgeFunctionUrl();

  // Helper to extract the database ID (e.g. "8")
  const resolveAccountId = (item: any, idx: number): string => {
    if (!item || typeof item !== 'object') return String(idx);
    return String(
      item.ID_CONTA_CONT ??
        item.id_conta_cont ??
        item.ID_PLANODECONTAS_PLC ??
        item.id_planodecontas_plc ??
        item.ID_PLANOCONTA_PLC ??
        item.id_planoconta_plc ??
        item.ID_CONTA_PLC ??
        item.id_conta_plc ??
        item.ID_CONTA ??
        item.id_conta ??
        item.id ??
        item.ID ??
        idx
    );
  };

  // Helper to extract the accounting code/mask (e.g. "1.1.7")
  const resolveAccountCode = (item: any, fallbackId: string): string => {
    if (!item || typeof item !== 'object') return fallbackId;

    const candidates = [
      item.ST_CONTA_CONT,
      item.st_conta_cont,
      item.ST_CONTA_PLC,
      item.st_conta_plc,
      item.ST_CONTA_CON,
      item.st_conta_con,
      item.ST_CONTA,
      item.st_conta,
      item.CD_CONTA_CONT,
      item.cd_conta_cont,
      item.CD_CONTA_PLC,
      item.cd_conta_plc,
      item.CD_CONTA,
      item.cd_conta,
      item.ST_MASCARA_CONT,
      item.st_mascara_cont,
      item.ST_MASCARA_PLC,
      item.st_mascara_plc,
      item.ST_MASCARA,
      item.st_mascara,
      item.ST_ESTRUTURAL_CONT,
      item.st_estrutural_cont,
      item.ST_ESTRUTURAL_PLC,
      item.st_estrutural_plc,
      item.ST_ESTRUTURAL,
      item.st_estrutural,
      item.ST_CODIGO_CONT,
      item.st_codigo_cont,
      item.ST_CODIGO_PLC,
      item.st_codigo_plc,
      item.ST_CODIGO,
      item.st_codigo,
      item.CODIGO,
      item.codigo,
    ];

    for (const c of candidates) {
      if (typeof c === 'string' && c.trim().length > 0) {
        return c.trim();
      }
    }

    // Scan for any string formatted like an accounting mask e.g. "1.1.7" or "1.01.002"
    for (const [, v] of Object.entries(item)) {
      if (typeof v === 'string' && /^\d+(\.\d+)+$/.test(v.trim())) {
        return v.trim();
      }
    }

    return fallbackId;
  };

  // Resolve real descriptive name from Superlógica account attributes (Água, Energia, Salários, etc.)
  const resolveAccountName = (item: any, codigo?: string): string => {
    if (!item || typeof item !== 'object') return '';

    // Primary candidates: Superlógica fields for description and name
    const candidates = [
      item.ST_DESCRICAO_CONT,
      item.st_descricao_cont,
      item.ST_DESCRICAO_PLC,
      item.st_descricao_plc,
      item.ST_DESCRICAO_CON,
      item.st_descricao_con,
      item.ST_DESCRICAO_CTA,
      item.st_descricao_cta,
      item.ST_DESCRICAO,
      item.st_descricao,
      item.DESCRICAO,
      item.descricao,
      item.ST_NOME_CONT,
      item.st_nome_cont,
      item.ST_NOME_PLC,
      item.st_nome_plc,
      item.ST_NOME_CON,
      item.st_nome_con,
      item.ST_NOME,
      item.st_nome,
      item.NOME,
      item.nome,
      item.NAME,
      item.name,
      item.DS_CONTA_CONT,
      item.ds_conta_cont,
      item.DS_CONTA_PLC,
      item.ds_conta_plc,
      item.DS_CONTA,
      item.ds_conta,
      item.NM_CONTA_CONT,
      item.nm_conta_cont,
      item.NM_CONTA_PLC,
      item.nm_conta_plc,
      item.NM_CONTA,
      item.nm_conta,
      item.ST_TITULO_CONT,
      item.st_titulo_cont,
      item.ST_TITULO_PLC,
      item.st_titulo_plc,
      item.ST_TITULO,
      item.st_titulo,
      item.TITULO,
      item.titulo,
      item.ST_APELIDO_CONT,
      item.st_apelido_cont,
      item.ST_APELIDO_PLC,
      item.st_apelido_plc,
      item.ST_APELIDO,
      item.st_apelido,
      item.ST_HISTORICO_CONT,
      item.st_historico_cont,
      item.ST_HISTORICO,
      item.st_historico,
      item.HISTORICO,
      item.historico,
      item.ST_COMPLEMENTO,
      item.st_complemento,
      item.label,
      item.LABEL,
      item.title,
      item.TITLE,
      item.description,
      item.DESCRIPTION,
      item.text,
      item.TEXT,
    ];

    for (const val of candidates) {
      if (containsWords(val)) {
        return cleanAccountName(val, codigo);
      }
    }

    // Secondary scan: inspect properties whose key names indicate description or title
    for (const [k, v] of Object.entries(item)) {
      if (typeof v === 'string' && containsWords(v)) {
        const kLower = k.toLowerCase();
        if (
          kLower.includes('desc') ||
          kLower.includes('nom') ||
          kLower.includes('name') ||
          kLower.includes('tit') ||
          kLower.includes('label') ||
          kLower.includes('hist') ||
          kLower.includes('apel') ||
          kLower.includes('compl')
        ) {
          return cleanAccountName(v, codigo);
        }
      }
    }

    // Tertiary scan: any string property containing letters (excluding technical metadata)
    for (const [, v] of Object.entries(item)) {
      if (typeof v === 'string' && containsWords(v)) {
        const trimmed = v.trim();
        if (
          !trimmed.startsWith('http') &&
          !trimmed.startsWith('ey') &&
          !/^[0-9a-f-]{36}$/i.test(trimmed) &&
          trimmed.length > 2 &&
          trimmed.length < 120
        ) {
          return cleanAccountName(trimmed, codigo);
        }
      }
    }

    // Check nested objects if present
    for (const [, sub] of Object.entries(item)) {
      if (sub && typeof sub === 'object' && !Array.isArray(sub)) {
        const subName = resolveAccountName(sub, codigo);
        if (subName) return subName;
      }
    }

    return '';
  };

  // Recursive helper to flatten tree structures if Superlógica returns accounts with children
  const extractAccountsList = (input: any): any[] => {
    if (!input) return [];
    if (Array.isArray(input)) {
      let acc: any[] = [];
      for (const item of input) {
        const hasChildren =
          (Array.isArray(item.contas) && item.contas.length > 0) ||
          (Array.isArray(item.itens) && item.itens.length > 0) ||
          (Array.isArray(item.subcontas) && item.subcontas.length > 0) ||
          (Array.isArray(item.filhos) && item.filhos.length > 0);

        if (hasChildren) {
          if (Array.isArray(item.contas)) acc = acc.concat(extractAccountsList(item.contas));
          if (Array.isArray(item.itens)) acc = acc.concat(extractAccountsList(item.itens));
          if (Array.isArray(item.subcontas)) acc = acc.concat(extractAccountsList(item.subcontas));
          if (Array.isArray(item.filhos)) acc = acc.concat(extractAccountsList(item.filhos));
          // Keep container as synthetic only if it has a real name
          if (resolveAccountName(item)) {
            acc.push({ ...item, FL_SINTETICA_PLC: '1' });
          }
        } else {
          acc.push(item);
        }
      }
      return acc;
    }
    if (typeof input === 'object') {
      if (Array.isArray(input.contas)) return extractAccountsList(input.contas);
      if (Array.isArray(input.itens)) return extractAccountsList(input.itens);
      if (Array.isArray(input.data)) return extractAccountsList(input.data);
      if (Array.isArray(input.subcontas)) return extractAccountsList(input.subcontas);
      if (Array.isArray(input.retorno)) return extractAccountsList(input.retorno);
      const vals = Object.values(input);
      if (vals.length > 0 && typeof vals[0] === 'object') {
        return extractAccountsList(vals);
      }
    }
    return [];
  };

  // Check if a list of accounts has real, meaningful descriptions (Água, Energia, Salários, etc.)
  const hasRealDescriptions = (list: any[]): boolean => {
    if (!list || list.length === 0) return false;
    return list.some((it) => {
      const name = resolveAccountName(it);
      return (
        name.length > 0 &&
        !/^Conta\s+\d+$/i.test(name.trim()) &&
        !name.toLowerCase().includes('plano mestre')
      );
    });
  };

  // URL priority list:
  // We prioritize fetching with the specific idPlano first (defaulting to '0')!
  try {
    const planoTarget = (idPlano !== undefined && idPlano !== '') ? idPlano : '0';
    const baseCandidateQueries = [
      `acao=planocontas&idCondominio=${encodeURIComponent(idCondominio)}&comEstrutura=1&itensPorPagina=500`,
      `acao=planocontas/index&idCondominio=${encodeURIComponent(idCondominio)}&comEstrutura=1&itensPorPagina=500`,
      `acao=planocontas&idPlano=${encodeURIComponent(planoTarget)}&idCondominio=${encodeURIComponent(idCondominio)}&itensPorPagina=500`,
      `acao=contas&idPlano=${encodeURIComponent(planoTarget)}&idCondominio=${encodeURIComponent(idCondominio)}&itensPorPagina=500`,
      `acao=planocontas&itensPorPagina=500`,
    ];

    let bestList: any[] = [];
    let bestRawData: any = null;
    let lastError: string | undefined = undefined;

    for (const baseQuery of baseCandidateQueries) {
      let page = 1;
      let hasMore = true;
      let accumulatedForQuery: any[] = [];
      const seenPageKeys = new Set<string>();
      let lastDataForQuery: any = null;

      while (hasMore && page <= 10) {
        const url = `${baseUrl}?${baseQuery}${baseQuery.includes('?') ? '&' : (baseQuery ? '&' : '')}pagina=${page}`;
        const reqLog = {
          url,
          method: 'GET',
          requestBody: { idPlano, idCondominio, baseQuery, pagina: page },
          responseStatus: null as number | null,
          responseBody: null as any,
        };
        try {
          const response = await fetch(url, {
            method: 'GET',
            headers: getSuperlogicaHeaders(accessToken),
          });

          reqLog.responseStatus = response.status;
          const text = await response.text();
          reqLog.responseBody = text;

          useDebugStore.getState().addLog(reqLog);

          if (!response.ok) {
            lastError = `HTTP ${response.status}: ${text.slice(0, 150)}`;
            break;
          }

          let data: any;
          try {
            data = JSON.parse(text);
          } catch {
            break;
          }

          const extracted = extractAccountsList(data);
          if (extracted.length > 0) {
            let addedOnThisPage = 0;
            for (let i = 0; i < extracted.length; i++) {
              const entry = extracted[i];
              const entryKey = `${resolveAccountId(entry, i)}|${resolveAccountCode(entry, String(i))}|${resolveAccountName(entry)}`;
              if (!seenPageKeys.has(entryKey)) {
                seenPageKeys.add(entryKey);
                accumulatedForQuery.push(entry);
                addedOnThisPage++;
              }
            }
            lastDataForQuery = data;
            if (addedOnThisPage === 0 || extracted.length < 25) {
              hasMore = false;
            } else {
              page++;
            }
          } else {
            hasMore = false;
          }
        } catch (err: any) {
          lastError = err.message;
          useDebugStore.getState().addLog({
            ...reqLog,
            error: err.message,
          });
          break;
        }
      }

      if (accumulatedForQuery.length > 0) {
        // If this URL returned real accounts with descriptions, save and break IMMEDIATELY!
        if (hasRealDescriptions(accumulatedForQuery)) {
          bestList = accumulatedForQuery;
          bestRawData = lastDataForQuery;
          break;
        }
        // If we haven't found any real descriptions yet, keep the best candidate found so far
        if (bestList.length === 0 || (!hasRealDescriptions(bestList) && accumulatedForQuery.length > bestList.length)) {
          bestList = accumulatedForQuery;
          bestRawData = lastDataForQuery;
        }
      }
    }

    let lista = bestList;

    if (lista.length === 0) {
      return {
        contas: [],
        raw: bestRawData,
        error: lastError || 'Nenhuma conta contábil retornada pela API do Superlógica.',
      };
    }

    // If we have items with real names, filter out any nameless container wrappers
    const countWithRealNames = lista.filter((it) => resolveAccountName(it).length > 0).length;
    if (countWithRealNames > 0) {
      lista = lista.filter((it) => resolveAccountName(it).length > 0);
    }

    const contas: ContaAnalitica[] = lista.map((item: any, idx: number) => {
      const id = resolveAccountId(item, idx);
      const codigo = resolveAccountCode(item, id);

      // Prioritize resolved real name with descriptive words
      let nome = resolveAccountName(item, codigo);

      if (!nome) {
        nome = `Conta ${codigo}`;
      }

      // In Superlogica Condomínios: FL_SINTETICA_PLC === '1' means group/synthetic account (cannot receive expense)
      const isSintetica =
        item.FL_SINTETICA_PLC === '1' ||
        item.FL_SINTETICA_PLC === 1 ||
        item.FL_SINTETICA_PLC === true ||
        item.TIPO === 'S' ||
        item.tipo === 'sintetica';

      const categoria = detectCategoria(nome, codigo);

      return {
        id,
        codigo,
        nome,
        idPlano,
        tipo: isSintetica ? 'sintetica' : 'analitica',
        categoria,
        raw: item,
      };
    });

    if (contas.length > 0) {
      setCached(cacheKey, contas);
    }

    return { contas, raw: bestRawData };
  } catch (err: any) {
    return {
      contas: [],
      raw: null,
      error: `Falha de conexão com a Edge Function: ${err.message}`,
    };
  }
}

export interface ApropriacaoInputItem {
  conta: string;
  descricao?: string;
  complemento?: string;
  valor: number;
  idGrupoSaldo?: string;
  grupoSaldo?: string;
}

export interface RetencaoInputItem {
  id?: string;
  imposto: string; // ID or Code of tax (e.g. 1, 2, 3)
  nomeImposto?: string;
  aliquota?: string | number;
  valor: string | number;
  vencimento: string; // DD/MM/YYYY or MM/DD/YYYY
  reter: boolean;
  codigoBarras?: string;
  complemento?: string;
}

export interface DespesaParcelaInput {
  vencimento: string; // YYYY-MM-DD or DD/MM/YYYY or MM/DD/YYYY
  valor: string | number;
  formaPagamento?: string;
  numeroParcela?: number;
  totalParcelas?: number;
  codigoBarras?: string;
}

export interface SubmitDespesaInput {
  ID_CONDOMINIO_COND: string;
  ID_PLANODECONTAS_PLC: string;
  ID_CONTABANCO_CB?: string;
  ST_CONTA_CONT?: string;
  ST_DESCRICAO_CONT?: string;
  ST_DESCRICAO_DES: string; // Complemento / Descrição
  ST_NOME_CON?: string; // Fornecedor / Favorecido
  ID_CONTATO_CON?: string; // ID do Favorecido / Contato
  ID_FAVORECIDO_CON?: string; // ID do Favorecido
  ST_CPF_CON?: string; // CPF/CNPJ exato do Fornecedor (para desambiguar homônimos)
  ST_CNPJ_CON?: string;
  ST_NOMERECEBEDOR_FAV?: string;
  ST_CODIGOBARRAS_PDES?: string;
  DADOS_PAGAMENTOS?: string;
  VL_VALOR_DES: string | number;
  VL_VALORDOCUMENTO_DES?: string | number;
  DT_VENCIMENTO_DES: string; // MM/DD/YYYY or DD/MM/YYYY
  DT_DESPESA_DES?: string; // MM/DD/YYYY or DD/MM/YYYY
  ID_FORMA_PAG?: string;
  ID_FORMAPAGAMENTO_FPG?: string;
  ID_TIPO_DOC?: string;
  ST_SERIENOTA_DES?: string;
  ST_OBSERVACOES_DES?: string;
  FL_RECORRENTE_DES?: string | number; // -1, 0, 1, 2
  FL_RECORRENTEMANUAL_DES?: string | number;
  ST_DOCUMENTO_DES?: string;
  NM_PARCELAS?: string | number;
  NM_PARCELAINICIAL?: string | number;
  parcelas?: DespesaParcelaInput[];
  FL_MARCARPARAREMESSA?: string | number;
  IS_LIQUIDADA_IMEDIATA?: boolean;
  DT_LIQUIDACAO_PDES?: string;
  FL_LIQUIDAR_DES?: string;
  FL_PAGA_DES?: string;
  DT_LIQUIDACAO_DES?: string;
  DT_PAGAMENTO_PDES?: string;
  cadastrarComLiquidacao?: boolean;
  dataLiquidacao?: string;
  apropriacoes?: ApropriacaoInputItem[];
  ID_GRUPOSALDO_GS?: string;
  ST_NOMEGRUPOSALDO_GS?: string;
  retencoes?: RetencaoInputItem[];
  classificacaoTributaria?: string;
  servicoPrestado?: string;
  naturezaRendimento?: string;
  consumoMatricula?: string;
  unidadeConsumo?: string;
  diasConsumo?: string;
  totalConsumo?: string;
  codigoInstalacao?: string;
  valorDesconto?: string | number;
  valorJuros?: string | number;
  valorMulta?: string | number;
  valorLiquido?: string | number;
  origemAuditoria?: string;
}

// Local storage caching for expenses removed - all data is strictly fetched from and managed via the Superlógica API
export function getLocalDespesas(_idCondominio?: string): DespesaItem[] {
  return [];
}

export function saveLocalDespesa(_item: DespesaItem): void {
  // No-op: strictly relying on Superlógica API
}

export function removeLocalDespesa(_id: string): void {
  // No-op: strictly relying on Superlógica API
}

/**
 * Valida se um código representa uma conta analítica hierárquica válida do plano de contas Superlógica
 * (ex: "2.1.1", "2.01.003", "2.3.10").
 * Rejeita IDs numéricos internos de plano de contas como "15", "8", "2", "0" ou máscaras inválidas como "2.0" / "2.".
 */
export function isValidAnalyticalAccountCode(code?: string | number | null): boolean {
  const trimmed = String(code ?? '').trim();
  if (!trimmed) return false;
  // Exige ao menos 3 níveis (ex.: "2.1.1", "2.01.003"); rejeita grupos de 1 ou 2 dígitos (ex.: "2", "2.1")
  if (!/^\d+(\.\d+){2,}$/.test(trimmed)) return false;
  if (/^\d+\.0+(\.0+)*$/.test(trimmed)) return false;
  return true;
}

/**
 * Retorna o primeiro candidato que seja um código de conta analítica hierárquico válido.
 */
export function pickValidAnalyticalAccountCode(...candidates: unknown[]): string {
  for (const candidate of candidates) {
    if (candidate === null || candidate === undefined) continue;
    const trimmed = String(candidate).trim();
    if (isValidAnalyticalAccountCode(trimmed)) {
      return trimmed;
    }
  }
  return '';
}

export async function submitDespesa(
  accessToken: string,
  payload: SubmitDespesaInput
): Promise<{ success: boolean; data?: any; error?: string }> {
  const baseUrl = getEdgeFunctionUrl();

  if (!payload.ID_CONDOMINIO_COND || payload.ID_CONDOMINIO_COND === '-1' || payload.ID_CONDOMINIO_COND === '0') {
    return {
      success: false,
      error: 'ID do condomínio não especificado ou inválido.',
    };
  }

  // Trava de segurança contábil: permite lançamento com vencimento ou data do documento em mês fechado,
  // mas bloqueia estritamente qualquer liquidação imediata em data igual ou anterior ao fechamento.
  const hasImmediateLiq = Boolean(
    payload.IS_LIQUIDADA_IMEDIATA ||
      payload.cadastrarComLiquidacao ||
      payload.FL_LIQUIDAR_DES === '1' ||
      payload.FL_PAGA_DES === '1' ||
      payload.DT_LIQUIDACAO_PDES ||
      payload.DT_LIQUIDACAO_DES ||
      payload.DT_PAGAMENTO_PDES ||
      payload.dataLiquidacao
  );
  if (hasImmediateLiq) {
    const closingDateIso = await resolveCondominioClosingDateIso(
      accessToken,
      String(payload.ID_CONDOMINIO_COND).trim()
    );
    if (closingDateIso) {
      const liqDateCandidate =
        payload.DT_LIQUIDACAO_PDES ||
        payload.DT_LIQUIDACAO_DES ||
        payload.DT_PAGAMENTO_PDES ||
        payload.dataLiquidacao ||
        payload.DT_DESPESA_DES ||
        payload.DT_VENCIMENTO_DES;
      const blockedMsg = checkDateAgainstClosingPeriod(
        liqDateCandidate,
        closingDateIso,
        'a data de liquidação'
      );
      if (blockedMsg) {
        return { success: false, error: blockedMsg };
      }
    }
  }

  const formaPag = String(payload.ID_FORMA_PAG ?? payload.ID_FORMAPAGAMENTO_FPG ?? '0');
  const rawPrimaryConta = String(payload.ST_CONTA_CONT || payload.ID_PLANODECONTAS_PLC || '').trim();

  // Validar códigos de conta analítica antes de enviar à Superlógica
  // Evita erro 500 "Conta categoria inválida : '15'" quando um ID numérico de plano de contas vaza para ST_CONTA_CONT
  if (payload.apropriacoes && payload.apropriacoes.length > 0) {
    for (const ap of payload.apropriacoes) {
      const candidate = String(ap.conta || rawPrimaryConta || '').trim();
      if (!isValidAnalyticalAccountCode(candidate)) {
        return {
          success: false,
          error: `Conta contábil inválida ("${candidate || 'não informada'}"). Selecione uma conta analítica válida no plano de contas (ex: 2.1.1) antes de lançar.`,
        };
      }
    }
  } else if (!isValidAnalyticalAccountCode(rawPrimaryConta)) {
    return {
      success: false,
      error: `Conta contábil inválida ("${rawPrimaryConta || 'não informada'}"). Selecione uma conta analítica válida no plano de contas (ex: 2.1.1) antes de lançar.`,
    };
  }

  const contaContabil = isValidAnalyticalAccountCode(rawPrimaryConta)
    ? rawPrimaryConta
    : String(payload.apropriacoes?.[0]?.conta || '').trim();
  const descricaoConta = String(payload.ST_DESCRICAO_CONT || contaContabil).trim();
  const fornecedor = String(payload.ST_NOME_CON || 'Fornecedor Diversos').trim();
  const parseMonetaryValue = (val: unknown): number => {
    if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
    if (val === null || val === undefined) return 0;
    const sanitized = String(val).trim().replace(/[^0-9.,-]/g, '');
    if (!sanitized || sanitized === '-') return 0;
    let parsed: number;
    if (sanitized.includes(',') && sanitized.includes('.')) {
      parsed =
        sanitized.lastIndexOf(',') > sanitized.lastIndexOf('.')
          ? parseFloat(sanitized.replace(/\./g, '').replace(',', '.'))
          : parseFloat(sanitized.replace(/,/g, ''));
    } else if (sanitized.includes(',')) {
      parsed = parseFloat(sanitized.replace(',', '.'));
    } else if (sanitized.includes('.')) {
      const parts = sanitized.split('.');
      parsed =
        parts.length === 2 && parts[1].length >= 1 && parts[1].length <= 2
          ? parseFloat(sanitized)
          : parseFloat(sanitized.replace(/\./g, ''));
    } else {
      parsed = parseFloat(sanitized);
    }
    return isNaN(parsed) ? 0 : parsed;
  };

  const valorNum = parseMonetaryValue(payload.VL_VALOR_DES);
  const flRec = payload.FL_RECORRENTE_DES !== undefined ? String(payload.FL_RECORRENTE_DES) : '-1';
  const flRecManual = flRec === '1' || flRec === '2' ? '1' : '0';

  let idContato = String(payload.ID_CONTATO_CON || '').trim();
  let idFavorecido = String(payload.ID_FAVORECIDO_CON || '').trim();
  const cpfCnpjFornecedor = String(payload.ST_CPF_CON || payload.ST_CNPJ_CON || '').trim();
  const nomeRecebedor = String(payload.ST_NOMERECEBEDOR_FAV || fornecedor).trim();
  const isDistinctRecebedor =
    Boolean(nomeRecebedor) &&
    nomeRecebedor.trim().toLowerCase() !== fornecedor.trim().toLowerCase();
  const parcelasList = Array.isArray(payload.parcelas) && payload.parcelas.length > 0 ? payload.parcelas : null;
  const numParcelas = parcelasList
    ? String(parcelasList.length)
    : payload.NM_PARCELAS
      ? String(payload.NM_PARCELAS)
      : '1';
  const parcelaInicialNum = payload.NM_PARCELAINICIAL !== undefined ? Math.max(1, parseInt(String(payload.NM_PARCELAINICIAL), 10) || 1) : 1;

  // If no valid numeric Superlógica contact ID was provided (or a temporary timestamp ID was passed),
  // automatically resolve or register the supplier (prioritizing exact CNPJ match when provided)
  if (!idContato || isTempLocalFavorecidoId(idContato)) {
    try {
      const resolvedId = await resolveOrCreateFavorecidoId(
        accessToken,
        String(payload.ID_CONDOMINIO_COND).trim(),
        fornecedor,
        formaPag,
        undefined,
        cpfCnpjFornecedor || undefined
      );
      if (resolvedId && !isTempLocalFavorecidoId(resolvedId)) {
        idContato = resolvedId;
      }
    } catch (favErr) {
      console.warn('[submitDespesa] Auto-resolução do fornecedor:', favErr);
    }
  }

  // Se for reembolso (favorecido diferente do fornecedor) sem ID_FAVORECIDO_CON explícito, tenta resolver o ID do recebedor
  if ((!idFavorecido || isTempLocalFavorecidoId(idFavorecido)) && isDistinctRecebedor) {
    try {
      const resolvedFavId = await resolveOrCreateFavorecidoId(
        accessToken,
        String(payload.ID_CONDOMINIO_COND).trim(),
        nomeRecebedor,
        formaPag
      );
      if (resolvedFavId && !isTempLocalFavorecidoId(resolvedFavId)) {
        idFavorecido = resolvedFavId;
      }
    } catch (favErr) {
      console.warn('[submitDespesa] Auto-resolução do favorecido (reembolso):', favErr);
    }
  }

  if (!idFavorecido || isTempLocalFavorecidoId(idFavorecido)) {
    idFavorecido = idContato;
  }

  const firstParcelaVencSource = parcelasList?.[0]?.vencimento || payload.DT_VENCIMENTO_DES;
  const dtVenc = formatDataSuperlogica(firstParcelaVencSource);
  const dtDesp = formatDataSuperlogica(payload.DT_DESPESA_DES || firstParcelaVencSource);

  // Body structure according to official Superlógica API specification:
  // https://api.superlogica.net/v2/condor/despesas/
  const body: Record<string, any> = {
    acao: 'cadastrar_despesa',
    ID_CONDOMINIO_COND: String(payload.ID_CONDOMINIO_COND).trim(),
    ST_NOME_CON: fornecedor,
    ST_NOMERECEBEDOR_FAV: nomeRecebedor,
    DT_VENCIMENTOPRIMEIRAPARCELA: dtVenc,
    ID_FORMA_PAG: formaPag,
    NM_PARCELAS: numParcelas,
    DT_DESPESA_DES: dtDesp,
    FL_RECORRENTE_DES: flRec,
    FL_RECORRENTEMANUAL_DES: flRecManual,
    ST_DOCUMENTO_DES: payload.ST_DOCUMENTO_DES || '',
    ST_SERIENOTA_DES: payload.ST_SERIENOTA_DES || '',
    ID_TIPO_DOC: payload.ID_TIPO_DOC || '1',
    ST_OBSERVACOES_DES: payload.ST_OBSERVACOES_DES || '',
  };

  if (parcelaInicialNum > 1) {
    body.NM_PARCELAINICIAL = String(parcelaInicialNum);
  }

  // Handle Retenções de Impostos primeiro para conhecer o total retido antes de montar DESPESA_PARCELA
  const targetCreateGs = resolveDominantGrupoSaldo(
    payload.apropriacoes,
    payload.ID_GRUPOSALDO_GS || payload.ST_NOMEGRUPOSALDO_GS
  );
  let totalRetido = 0;
  let validRetsCount = 0;
  const retencaoDatesIso: string[] = [];
  if (payload.retencoes && payload.retencoes.length > 0) {
    const validRets = payload.retencoes.filter((ret) => {
      const vRet = parseMonetaryValue(ret.valor);
      return !!ret.imposto && vRet > 0;
    });

    if (validRets.length > 0) {
      validRetsCount = validRets.length;
      const parsedTotalDoc =
        payload.VL_VALORDOCUMENTO_DES !== undefined ? parseMonetaryValue(payload.VL_VALORDOCUMENTO_DES) : 0;
      const totalNf = parsedTotalDoc > 0 ? parsedTotalDoc : valorNum;
      body.VL_RV2_TOTALNF_DES = totalNf.toFixed(2);

      validRets.forEach((ret, idx) => {
        const vRet = parseMonetaryValue(ret.valor);
        if (ret.reter) {
          totalRetido = Math.round((totalRetido + vRet) * 100) / 100;
        }
        const vAliq = ret.aliquota ? parseFloat(String(ret.aliquota).replace(',', '.')) : undefined;
        const retVencSource = ret.vencimento || payload.DT_VENCIMENTO_DES;
        const retVencIso = normalizeSuperlogicaDateToIso(retVencSource);
        if (retVencIso) retencaoDatesIso.push(retVencIso);

        body[`RETENCOES[${idx}][ID_RV2_IMPOSTO_DES]`] = String(ret.imposto || '2');
        body[`RETENCOES[${idx}][DT_VENCIMENTO_PDES]`] = formatDataSuperlogica(retVencSource);
        body[`RETENCOES[${idx}][FL_RETERIMPOSTO_DES]`] = ret.reter ? '1' : '0';
        // Campo oficial exigido pela Superlógica para reconhecer e gerar a retenção
        body[`RETENCOES[${idx}][VL_RV2_VALORRETIDO_DES]`] = vRet.toFixed(2);
        body[`RETENCOES[${idx}][VL_VALOR_PDES]`] = vRet.toFixed(2);
        if (targetCreateGs.id !== '1') {
          body[`RETENCOES[${idx}][ID_GRUPOSALDO_GS]`] = targetCreateGs.id;
          body[`RETENCOES[${idx}][ST_NOMEGRUPOSALDO_GS]`] = targetCreateGs.nome;
        }
        if (ret.complemento) {
          body[`RETENCOES[${idx}][ST_COMPLEMENTO_PDES]`] = ret.complemento;
        }
        if (ret.codigoBarras) {
          body[`RETENCOES[${idx}][ST_CODIGOBARRAS_PDES]`] = ret.codigoBarras;
        }
        if (vAliq !== undefined && !isNaN(vAliq)) {
          body[`RETENCOES[${idx}][NM_ALIQUOTA_PDES]`] = vAliq.toString();
        }
      });
    }
  }

  let parcelasSum = 0;
  let firstParcelaValor = valorNum;
  const targetNetParcelas: number[] = [];
  if (parcelasList && parcelasList.length > 0) {
    parcelasList.forEach((parc, idx) => {
      const pVenc = formatDataSuperlogica(parc.vencimento || firstParcelaVencSource);
      const pVal = Math.round(parseMonetaryValue(parc.valor) * 100) / 100;
      const pForma = String(parc.formaPagamento ?? formaPag);
      targetNetParcelas.push(pVal);
      parcelasSum = Math.round((parcelasSum + pVal) * 100) / 100;
      if (idx === 0) firstParcelaValor = pVal;

      body[`DESPESA_PARCELA[${idx}][DT_VENCIMENTO_PDES]`] = pVenc;
      body[`DESPESA_PARCELA[${idx}][VL_VALOR_PDES]`] = pVal.toFixed(2);
      body[`DESPESA_PARCELA[${idx}][ID_FORMA_PAG]`] = pForma;
      body[`DESPESA_PARCELA[${idx}][ST_NOMERECEBEDOR_FAV]`] = nomeRecebedor;
      if (parc.numeroParcela !== undefined && parc.totalParcelas !== undefined) {
        body[`DESPESA_PARCELA[${idx}][ST_PARCELA_PDES]`] = `${parc.numeroParcela}/${parc.totalParcelas}`;
      }
      if (parc.codigoBarras && parc.codigoBarras.trim()) {
        body[`DESPESA_PARCELA[${idx}][ST_CODIGOBARRAS_PDES]`] = parc.codigoBarras.replace(/\D/g, '') || parc.codigoBarras.trim();
      }
      if (idContato && !isNaN(Number(idContato))) {
        body[`DESPESA_PARCELA[${idx}][ID_FAVORECIDO_CON]`] = idFavorecido || idContato;
      }
    });
    const firstParcBarcode = parcelasList[0]?.codigoBarras?.trim() || payload.ST_CODIGOBARRAS_PDES?.trim();
    if (firstParcBarcode) {
      body.ST_CODIGOBARRAS_PDES = firstParcBarcode.replace(/\D/g, '') || firstParcBarcode;
    }
  } else {
    body['DESPESA_PARCELA[0][DT_VENCIMENTO_PDES]'] = dtVenc;
    body['DESPESA_PARCELA[0][VL_VALOR_PDES]'] = valorNum.toFixed(2);
    body['DESPESA_PARCELA[0][ST_NOMERECEBEDOR_FAV]'] = nomeRecebedor;
    if (payload.ST_CODIGOBARRAS_PDES && payload.ST_CODIGOBARRAS_PDES.trim()) {
      const cleanBar = payload.ST_CODIGOBARRAS_PDES.replace(/\D/g, '') || payload.ST_CODIGOBARRAS_PDES.trim();
      body.ST_CODIGOBARRAS_PDES = cleanBar;
      body['DESPESA_PARCELA[0][ST_CODIGOBARRAS_PDES]'] = cleanBar;
    }
  }

  // Handle Consumo (Metragem / Energia / Água)
  if (payload.consumoMatricula) {
    const mat = payload.consumoMatricula.trim();
    body.ST_CONSUMOMATRICULA_DES = mat;
    body.ST_MATRICULA_DES = mat;
    body.ST_MATRICULA_CON = mat;
    body.CONSUMOMATRICULA = mat;
  }
  if (payload.unidadeConsumo) {
    const un = payload.unidadeConsumo.trim();
    const idUnidade = unidadeConsumoToFlag(un);
    body.FL_CONSUMOUNIDADE_DES = idUnidade;
    body.ID_UNIDADECONSUMO_DES = idUnidade;
    body.FL_UNIDADECONSUMO_DES = idUnidade;
    body.NM_UNIDADECONSUMO_DES = idUnidade;
    body.ID_UNIDADE_DES = idUnidade;
    body.ST_UNIDADECONSUMO_DES = un;
    body.ST_UNIDADE_DES = un;
    body.ST_UNIDADEMEDIDA_DES = un;
    body.ST_TIPOUNIDADE_DES = un;
    body.UNIDADECONSUMO = un;
  }
  if (payload.diasConsumo) {
    const dias = payload.diasConsumo.trim();
    body.NM_CONSUMODIAS_DES = dias;
    body.NM_DIASCONSUMO_DES = dias;
    body.ST_DIASCONSUMO_DES = dias;
    body.ST_CONSUMODIAS_DES = dias;
  }
  if (payload.totalConsumo) {
    const totalRaw = payload.totalConsumo.trim();
    const totalClean = totalRaw.replace(/\./g, '').replace(',', '.');
    body.NM_CONSUMOTOTAL_DES = totalClean;
    body.VL_TOTALCONSUMO_DES = totalClean;
    body.NM_TOTALCONSUMO_DES = totalClean;
    body.ST_TOTALCONSUMO_DES = totalRaw;
    body.VL_CONSUMOTOTAL_DES = totalClean;
    body.ST_CONSUMOTOTAL_DES = totalRaw;
    body.VL_CONSUMO_DES = totalClean;
    body.NM_CONSUMO_DES = totalClean;
    body.ST_CONSUMO_DES = totalRaw;
  }
  if (payload.codigoInstalacao) {
    const inst = payload.codigoInstalacao.trim();
    body.ST_CONSUMOCODIGOINSTALACAO_DES = inst;
    body.ST_CODIGOINSTALACAO_DES = inst;
    body.ST_INSTALACAO_DES = inst;
    body.ST_CODIGOINSTALACAO_CON = inst;
    body.ST_INSTALACAO_CON = inst;
    body.ST_CONSUMOINSTALACAO_DES = inst;
  }

  // Handle Tributação (EFD-Reinf / eSocial)
  if (payload.classificacaoTributaria) {
    body.ID_CLASSIFICACAOTRIBUTARIA_DES = payload.classificacaoTributaria.trim();
  }
  if (payload.servicoPrestado) {
    const serv = payload.servicoPrestado.trim();
    body.ID_CLASSSERVICOPRESTADO_DES = serv;
    body.ID_SERVICOPRESTADO_DES = serv;
  }
  if (payload.naturezaRendimento) {
    const nat = payload.naturezaRendimento.trim();
    body.ID_NATREND_DES = nat;
    body.ID_NATUREZARENDIMENTO_DES = nat;
  }

  // Handle Descontos, Juros e Multas
  if (payload.valorDesconto) {
    body.VL_DESCONTO_PDES = String(payload.valorDesconto).trim();
  }
  if (payload.valorJuros) {
    body.VL_JUROS_PDES = String(payload.valorJuros).trim();
  }
  if (payload.valorMulta) {
    body.VL_MULTA_PDES = String(payload.valorMulta).trim();
  }

  if (payload.VL_VALORDOCUMENTO_DES !== undefined && String(payload.VL_VALORDOCUMENTO_DES).trim() !== '') {
    body.VL_VALORDOCUMENTO_DES = String(payload.VL_VALORDOCUMENTO_DES);
  }

  // Suporte a cadastro com Liquidação / Pagamento imediato
  if (payload.FL_LIQUIDAR_DES === '1' || payload.FL_PAGA_DES === '1' || payload.DT_LIQUIDACAO_DES || payload.cadastrarComLiquidacao) {
    const dtLiq = formatDataSuperlogica(payload.DT_LIQUIDACAO_DES || payload.DT_PAGAMENTO_PDES || payload.dataLiquidacao || dtVenc);
    body.FL_LIQUIDAR_DES = '1';
    body.FL_PAGA_DES = '1';
    body.DT_LIQUIDACAO_DES = dtLiq;
    body.DT_PAGAMENTO_PDES = dtLiq;
    body.ST_LIQUIDAR_DES = '1';
    body.ST_SITUACAO_DES = '1';
    body['DESPESA_PARCELA[0][DT_LIQUIDACAO_PDES]'] = dtLiq;
    body['DESPESA_PARCELA[0][DT_PAGAMENTO_PDES]'] = dtLiq;
    body['DESPESA_PARCELA[0][FL_LIQUIDADA_PDES]'] = '1';
    body['DESPESA_PARCELA[0][FL_PAGA_PDES]'] = '1';
  }

  if (payload.ID_CONTABANCO_CB && payload.ID_CONTABANCO_CB !== 'principal' && payload.ID_CONTABANCO_CB !== 'fundo_reserva') {
    body.ID_CONTABANCO_CB = String(payload.ID_CONTABANCO_CB).trim();
  }

  if (payload.DADOS_PAGAMENTOS) {
    body.DADOS_PAGAMENTOS = payload.DADOS_PAGAMENTOS;
  }

  // Handle Appropriations
  let effectiveTotalValor = valorNum;
  if (payload.apropriacoes && payload.apropriacoes.length > 0) {
    let apropriacoesSum = 0;
    payload.apropriacoes.forEach((ap, idx) => {
      const cCont = String(ap.conta || contaContabil).trim();
      const dCont = String(ap.descricao || cCont).trim();
      const vAp = Math.round(parseMonetaryValue(ap.valor) * 100) / 100;
      apropriacoesSum = Math.round((apropriacoesSum + vAp) * 100) / 100;
      const gs = resolveGrupoSaldo(
        ap.idGrupoSaldo || ap.grupoSaldo || payload.ID_GRUPOSALDO_GS || payload.ST_NOMEGRUPOSALDO_GS
      );
      body[`APROPRIACAO[${idx}][ST_CONTA_CONT]`] = cCont;
      body[`APROPRIACAO[${idx}][ST_DESCRICAO_CONT]`] = dCont.startsWith(cCont) ? dCont : `${cCont} ${dCont}`.trim();
      body[`APROPRIACAO[${idx}][ST_COMPLEMENTO_APRO]`] =
        ap.complemento !== undefined ? ap.complemento : payload.ST_DESCRICAO_DES || '';
      body[`APROPRIACAO[${idx}][VL_VALOR_PDES]`] = vAp.toFixed(2);
      body[`APROPRIACAO[${idx}][ST_NOMEGRUPOSALDO_GS]`] = gs.nome;
      body[`APROPRIACAO[${idx}][ID_GRUPOSALDO_GS]`] = gs.id;
    });
    if (apropriacoesSum > 0) {
      effectiveTotalValor = apropriacoesSum;
      const expectedParcelasSum = Math.max(0, Math.round((apropriacoesSum - totalRetido) * 100) / 100);
      // Garante que a soma das parcelas informadas pelo usuário bata com o líquido esperado (apropriações - retenções)
      if (!parcelasList && numParcelas === '1') {
        body['DESPESA_PARCELA[0][VL_VALOR_PDES]'] = apropriacoesSum.toFixed(2);
      } else if (parcelasList && parcelasList.length > 0 && Math.abs(parcelasSum - expectedParcelasSum) >= 0.005) {
        return {
          success: false,
          error:
            totalRetido > 0
              ? `A soma das parcelas (R$ ${parcelasSum.toFixed(2).replace('.', ',')}) precisa ser igual ao valor líquido após retenções (R$ ${expectedParcelasSum.toFixed(2).replace('.', ',')}).`
              : `A soma das parcelas (R$ ${parcelasSum.toFixed(2).replace('.', ',')}) precisa ser igual ao valor total das apropriações (R$ ${apropriacoesSum.toFixed(2).replace('.', ',')}).`,
        };
      }
      if (body.VL_RV2_TOTALNF_DES && (!payload.VL_VALORDOCUMENTO_DES || parseMonetaryValue(payload.VL_VALORDOCUMENTO_DES) <= 0)) {
        body.VL_RV2_TOTALNF_DES = apropriacoesSum.toFixed(2);
      }
    }
  } else {
    const cCont = contaContabil;
    const dCont = String(descricaoConta).trim();
    const gs = resolveGrupoSaldo(payload.ID_GRUPOSALDO_GS || payload.ST_NOMEGRUPOSALDO_GS);
    const fallbackGross =
      parcelasList && parcelasSum > 0 ? Math.round((parcelasSum + totalRetido) * 100) / 100 : valorNum;
    effectiveTotalValor = fallbackGross;
    body['APROPRIACAO[0][ST_CONTA_CONT]'] = cCont;
    body['APROPRIACAO[0][ST_DESCRICAO_CONT]'] = dCont.startsWith(cCont) ? dCont : `${cCont} ${dCont}`.trim();
    body['APROPRIACAO[0][ST_COMPLEMENTO_APRO]'] = payload.ST_DESCRICAO_DES || '';
    body['APROPRIACAO[0][VL_VALOR_PDES]'] = fallbackGross.toFixed(2);
    body['APROPRIACAO[0][ST_NOMEGRUPOSALDO_GS]'] = gs.nome;
    body['APROPRIACAO[0][ID_GRUPOSALDO_GS]'] = gs.id;
  }

  // Regra da API POST /v2/condor/despesas da Superlógica:
  // A soma de DESPESA_PARCELA[*][VL_VALOR_PDES] precisa ser exatamente igual à soma de APROPRIACAO[*][VL_VALOR_PDES] (valor bruto)
  // antes de a Superlógica aplicar o abatimento das RETENCOES (FL_RETERIMPOSTO_DES = 1).
  // Por isso, quando há retenções em despesa parcelada, enviamos no POST o valor bruto proporcional por parcela
  // e, logo após a criação, verificamos/sincronizamos os valores líquidos exatos definidos na etapa 2.
  if (parcelasList && parcelasList.length > 0 && totalRetido > 0 && parcelasSum > 0) {
    const grossTarget = effectiveTotalValor;
    let grossAccum = 0;
    targetNetParcelas.forEach((netVal, idx) => {
      const grossShare =
        idx === targetNetParcelas.length - 1
          ? Math.max(0, Math.round((grossTarget - grossAccum) * 100) / 100)
          : Math.round((netVal + totalRetido * (netVal / parcelasSum)) * 100) / 100;
      grossAccum = Math.round((grossAccum + grossShare) * 100) / 100;
      body[`DESPESA_PARCELA[${idx}][VL_VALOR_PDES]`] = grossShare.toFixed(2);
    });
  }

  if (idContato && !isNaN(Number(idContato))) {
    body.ID_CONTATO_CON = idContato;
    body.ID_FAVORECIDO_CON = idFavorecido || idContato;
    if (!parcelasList) {
      body['DESPESA_PARCELA[0][ID_FAVORECIDO_CON]'] = idFavorecido || idContato;
    }
  }

  const reqLog = { url: baseUrl, method: 'POST', requestBody: body };
  console.log('%c[Superlógica API -> submitDespesa]', 'background: #2563eb; color: #fff; font-weight: bold; padding: 2px 6px; border-radius: 4px;', {
    condominio: payload.ID_CONDOMINIO_COND,
    fornecedor: payload.ST_NOME_CON,
    valor: payload.VL_VALOR_DES,
    vencimento: payload.DT_VENCIMENTO_DES,
    body,
  });

  try {
    const response = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: DEFAULT_SUPABASE_ANON_KEY,
        Authorization: `Bearer ${accessToken || DEFAULT_SUPABASE_ANON_KEY}`,
      },
      body: JSON.stringify(body),
    });

    const text = await response.text();
    
    useDebugStore.getState().addLog({
      ...reqLog,
      responseStatus: response.status,
      responseBody: text,
    });

    let data: any;
    try {
      data = JSON.parse(text);
    } catch {
      data = { rawText: text };
    }

    console.log('%c[Superlógica API <- Resposta submitDespesa]', 'background: #059669; color: #fff; font-weight: bold; padding: 2px 6px; border-radius: 4px;', {
      status: response.status,
      ok: response.ok,
      data,
    });

    const itemData = Array.isArray(data) ? data[0] : data;

    if (!response.ok) {
      const errMsg =
        itemData?.error ||
        itemData?.message ||
        itemData?.msg ||
        itemData?.description ||
        `Erro HTTP ${response.status}: ${text.slice(0, 200)}`;
      console.error('[Superlógica API Erro HTTP]', errMsg, { responseStatus: response.status, body, data });
      return {
        success: false,
        data,
        error: errMsg,
      };
    }

    const arrayErrorItem = Array.isArray(data)
      ? data.find((d: any) => d?.status && (String(d.status).startsWith('4') || String(d.status).startsWith('5')))
      : undefined;
    const errorTarget = arrayErrorItem || (itemData?.status && (String(itemData.status).startsWith('4') || String(itemData.status).startsWith('5')) ? itemData : undefined);

    if (errorTarget) {
      const errMsg = `Superlógica (Status ${errorTarget.status}): ${errorTarget.description || errorTarget.msg || errorTarget.message || 'Erro no processamento da despesa'}`;
      console.error('[Superlógica API Erro de Negócio]', errMsg, { errorTarget, body });
      return {
        success: false,
        data,
        error: errMsg,
      };
    }

    const createdDespesaId = itemData?.id_despesa_des || itemData?.data?.id_despesa_des || itemData?.ID_DESPESA_DES;
    const isMultiParcel = !!(parcelasList && parcelasList.length > 1);
    const expectedFirstDueIso = parcelasList?.[0]?.vencimento || payload.DT_VENCIMENTO_DES;
    const expectedFirstParcelaNum = parcelasList?.[0]?.numeroParcela ?? parcelaInicialNum;

    // IMPORTANTE: Em despesas parceladas (NM_PARCELAS > 1), o campo escalar `id_parcela_pdes` retornado
    // pelo POST /v2/condor/despesas/ corresponde frequentemente à ÚLTIMA parcela inserida (LAST_INSERT_ID).
    // Portanto, para despesas parceladas NUNCA confiamos no escalar `id_parcela_pdes`; só usamos o escalar em parcela única.
    let resolvedFirstParcelaId: string | undefined = !isMultiParcel
      ? cleanStr(
          itemData?.data?.despesa_parcela?.[0]?.id_parcela_pdes ||
          itemData?.despesa_parcela?.[0]?.id_parcela_pdes ||
          itemData?.id_parcela_pdes ||
          itemData?.data?.id_parcela_pdes ||
          itemData?.ID_PARCELA_PDES
        ) || undefined
      : undefined;

    const parseCleanParcelaId = (rawId: any): string =>
      String(rawId || '').replace(/^[pd]_/, '').split('_')[0].trim();

    const compareParcelasChronologically = (
      a: { parcelaAtual?: number; vencimento?: string; idParcela?: string },
      b: { parcelaAtual?: number; vencimento?: string; idParcela?: string }
    ): number => {
      if (a.parcelaAtual && b.parcelaAtual && a.parcelaAtual !== b.parcelaAtual) {
        return a.parcelaAtual - b.parcelaAtual;
      }
      const dateCmp = String(a.vencimento || '').localeCompare(String(b.vencimento || ''));
      if (dateCmp !== 0) return dateCmp;
      const numA = parseInt(parseCleanParcelaId(a.idParcela), 10);
      const numB = parseInt(parseCleanParcelaId(b.idParcela), 10);
      if (Number.isFinite(numA) && Number.isFinite(numB) && numA !== numB) {
        return numA - numB;
      }
      return String(a.idParcela || '').localeCompare(String(b.idParcela || ''));
    };

    const pickExactFirstParcela = (
      candidates: Array<{ idParcela?: string; vencimento?: string; parcelaAtual?: number; valor?: number; valorOriginal?: number }>
    ) => {
      const valid = candidates.filter((p) => {
        const cid = parseCleanParcelaId(p?.idParcela);
        return /^\d+$/.test(cid) && Number(cid) > 0;
      });
      if (valid.length === 0) return undefined;

      const sorted = [...valid].sort(compareParcelasChronologically);

      // 1. Correspondência exata de vencimento + número da 1ª parcela
      const exactBoth = sorted.find(
        (p) =>
          expectedFirstDueIso &&
          p.vencimento === expectedFirstDueIso &&
          p.parcelaAtual === expectedFirstParcelaNum
      );
      if (exactBoth) return exactBoth;

      // 2. Correspondência exata do vencimento da 1ª parcela (menor número / menor ID em empate)
      if (expectedFirstDueIso) {
        const exactDue = sorted.find((p) => p.vencimento === expectedFirstDueIso);
        if (exactDue) return exactDue;
      }

      // 3. Correspondência exata do número da 1ª parcela
      const exactNum = sorted.find((p) => p.parcelaAtual === expectedFirstParcelaNum);
      if (exactNum) return exactNum;

      // 4. Trava de segurança: se só encontramos 1 parcela de uma despesa multiparcela e ela tem
      // vencimento da última parcela (diferente da 1ª), nunca liquidar a parcela errada
      if (isMultiParcel && sorted.length === 1 && expectedFirstDueIso) {
        const onlyDue = String(sorted[0].vencimento || '').trim();
        if (onlyDue && onlyDue !== expectedFirstDueIso) {
          return undefined;
        }
      }

      return sorted[0];
    };

    // Busca todas as parcelas criadas para uma despesa parcelada cobrindo toda a janela de vencimentos
    let cachedCreatedDetalhe: { despesa?: DespesaItem; parcelas?: DespesaParcelaResumo[] } | null = null;
    const fetchAllCreatedParcelas = async (): Promise<DespesaParcelaResumo[]> => {
      if (!createdDespesaId) return [];
      const condoIdStr = String(payload.ID_CONDOMINIO_COND).trim();
      const despIdStr = String(createdDespesaId).replace(/^[pd]_/, '').split('_')[0].trim();

      const det = await fetchDespesaDetalhe(accessToken, condoIdStr, despIdStr);
      cachedCreatedDetalhe = det;

      const byId = new Map<string, DespesaParcelaResumo>();
      const addCandidate = (p: DespesaParcelaResumo | undefined) => {
        if (!p) return;
        const cid = parseCleanParcelaId(p.idParcela);
        if (!cid || byId.has(cid)) return;
        byId.set(cid, { ...p, idParcela: cid });
      };

      (det.parcelas || []).forEach(addCandidate);
      if (byId.size === 0 && det.despesa?.idParcela) {
        addCandidate({
          idParcela: parseCleanParcelaId(det.despesa.idParcela),
          vencimento: det.despesa.vencimento,
          valor: det.despesa.valor,
          valorOriginal: det.despesa.valorOriginal ?? det.despesa.valor,
          liquidada: det.despesa.liquidada,
          dataLiquidacao: det.despesa.dataLiquidacao,
          formaPagamento: det.despesa.formaPagamento,
          numParcela: det.despesa.numParcela,
          parcelaAtual: det.despesa.parcelaAtual,
          totalParcelas: det.despesa.totalParcelas,
        });
      }

      // Se ainda faltam parcelas (ex.: filtro de mês padrão da API omitiu a 1ª ou outras parcelas),
      // consulta explicitamente toda a janela de vencimentos da despesa parcelada
      const expectedCount = parcelasList?.length || 1;
      const hasFirstDue =
        !expectedFirstDueIso ||
        Array.from(byId.values()).some((p) => p.vencimento === expectedFirstDueIso);

      if (isMultiParcel && (byId.size < expectedCount || !hasFirstDue)) {
        const dueDates = (parcelasList || [])
          .map((p) => p.vencimento)
          .filter((d): d is string => Boolean(d && /^\d{4}-\d{2}-\d{2}$/.test(d)))
          .sort();

        const shiftIsoDays = (iso: string, days: number): string => {
          const [y, m, d] = iso.split('-').map(Number);
          const dt = new Date(Date.UTC(y, m - 1, d + days));
          return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
        };

        const rangeStartIso = dueDates[0] ? shiftIsoDays(dueDates[0], -10) : undefined;
        const rangeEndIso = dueDates[dueDates.length - 1]
          ? shiftIsoDays(dueDates[dueDates.length - 1], 10)
          : undefined;

        const wideQuery = new URLSearchParams({
          acao: 'despesas',
          idDespesa: despIdStr,
          idCondominio: condoIdStr,
          comStatus: 'todas',
          comParcelas: '1',
          itensPorPagina: '150',
        });
        if (rangeStartIso) wideQuery.set('dtInicio', formatDataSuperlogica(rangeStartIso));
        if (rangeEndIso) wideQuery.set('dtFim', formatDataSuperlogica(rangeEndIso));

        try {
          const wRes = await fetch(`${baseUrl}?${wideQuery.toString()}`, {
            method: 'GET',
            headers: getSuperlogicaHeaders(accessToken),
          });
          if (wRes.ok) {
            const wData = await wRes.json();
            const wRawList: any[] = Array.isArray(wData)
              ? wData
              : Array.isArray(wData?.data)
                ? wData.data
                : [];
            wRawList.forEach((row, idx) => {
              const rowDespId = cleanStr(row?.id_despesa_des);
              if (rowDespId && rowDespId !== despIdStr) return;
              const parsedItems = parseApiDespesaRaw(row, condoIdStr, idx);
              parsedItems.forEach((it) => {
                const cid = parseCleanParcelaId(it.idParcela || it.id);
                if (!cid || byId.has(cid)) return;
                byId.set(cid, {
                  idParcela: cid,
                  vencimento: it.vencimento,
                  valor: it.valor,
                  valorOriginal: it.valorOriginal ?? it.valor,
                  liquidada: it.liquidada,
                  dataLiquidacao: it.dataLiquidacao,
                  formaPagamento: it.formaPagamento,
                  numParcela: it.numParcela,
                  parcelaAtual: it.parcelaAtual,
                  totalParcelas: it.totalParcelas,
                });
              });
            });
          }
        } catch {
          // non-blocking
        }
      }

      return Array.from(byId.values()).sort(compareParcelasChronologically);
    };

    let fetchedCreatedParcelas: DespesaParcelaResumo[] | null = null;

    // Pós-criação para despesa parcelada com retenções:
    // Verifica os valores efetivamente gravados pela Superlógica nas parcelas e, se divergirem
    // dos valores líquidos exatos definidos pelo usuário na etapa 2 (ex.: abatimento concentrado na 1ª parcela
    // ou diferença de centavos), ajusta as parcelas via PUT preservando as retenções criadas.
    if (isMultiParcel && totalRetido > 0 && createdDespesaId) {
      try {
        const savedParcelas = await fetchAllCreatedParcelas();
        fetchedCreatedParcelas = savedParcelas;
        const det = cachedCreatedDetalhe || {};
        const firstMatched = pickExactFirstParcela(savedParcelas);
        if (firstMatched?.idParcela) {
          resolvedFirstParcelaId = firstMatched.idParcela;
        }
        if (savedParcelas.length === targetNetParcelas.length) {
          const needsParcelaSync = savedParcelas.some((sp, idx) => {
            const savedVal = sp.valorOriginal ?? sp.valor ?? 0;
            return Math.abs(savedVal - targetNetParcelas[idx]) >= 0.005;
          });

          if (needsParcelaSync) {
            const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
            const syncParcelas = savedParcelas.map((sp, idx) => {
              const cleanParcId = String(sp.idParcela || '').replace(/^[pd]_/, '').trim();
              const pObj: Record<string, string> = {
                DT_VENCIMENTO_PDES: formatDataSuperlogica(parcelasList![idx].vencimento || sp.vencimento),
                VL_VALOR_PDES: targetNetParcelas[idx].toFixed(2),
                ID_FORMA_PAG: String(parcelasList![idx].formaPagamento ?? formaPag),
              };
              if (cleanParcId) pObj.ID_PARCELA_PDES = cleanParcId;
              return pObj;
            });

            // Monta APROPRIACAO com soma idêntica ao total líquido das parcelas (parcelasSum),
            // preservando ID_APROPRIACAO_APRO quando disponível e sem enviar RETENCOES para manter os tributos intactos.
            const existingNormalApro = (det.despesa?.apropriacoes || []).filter(
              (a) => !a.especial && a.contaContabil
            );
            let syncApro: Record<string, string>[] = [];
            if (existingNormalApro.length > 0) {
              const rawSum = existingNormalApro.reduce((acc, a) => acc + Math.max(0, Number(a.valor || 0)), 0);
              let accNet = 0;
              syncApro = existingNormalApro.map((ap, idx) => {
                let apVal: number;
                if (idx === existingNormalApro.length - 1) {
                  apVal = round2(Math.max(0, parcelasSum - accNet));
                } else if (rawSum > 0) {
                  apVal = round2((Math.max(0, Number(ap.valor || 0)) / rawSum) * parcelasSum);
                } else {
                  apVal = round2(parcelasSum / existingNormalApro.length);
                }
                accNet = round2(accNet + apVal);
                const gs = resolveGrupoSaldo(ap.idGrupoSaldo || ap.grupoSaldo || payload.ID_GRUPOSALDO_GS || payload.ST_NOMEGRUPOSALDO_GS);
                const item: Record<string, string> = {
                  ST_CONTA_CONT: ap.contaContabil,
                  ST_DESCRICAO_CONT: `${ap.contaContabil} ${ap.descricaoConta || ''}`.trim(),
                  ST_COMPLEMENTO_APRO: ap.complemento || payload.ST_DESCRICAO_DES || '',
                  VL_VALOR_PDES: apVal.toFixed(2),
                  ID_GRUPOSALDO_GS: gs.id,
                  ST_NOMEGRUPOSALDO_GS: gs.nome,
                };
                if (ap.id) item.ID_APROPRIACAO_APRO = String(ap.id);
                return item;
              });
            } else if (payload.apropriacoes && payload.apropriacoes.length > 0) {
              const rawSum = payload.apropriacoes.reduce((acc, a) => acc + Math.max(0, parseMonetaryValue(a.valor)), 0);
              let accNet = 0;
              syncApro = payload.apropriacoes.map((ap, idx) => {
                const cCont = String(ap.conta || contaContabil).trim();
                const dCont = String(ap.descricao || cCont).trim();
                let apVal: number;
                if (idx === payload.apropriacoes!.length - 1) {
                  apVal = round2(Math.max(0, parcelasSum - accNet));
                } else if (rawSum > 0) {
                  apVal = round2((Math.max(0, parseMonetaryValue(ap.valor)) / rawSum) * parcelasSum);
                } else {
                  apVal = round2(parcelasSum / payload.apropriacoes!.length);
                }
                accNet = round2(accNet + apVal);
                const gs = resolveGrupoSaldo(ap.idGrupoSaldo || ap.grupoSaldo || payload.ID_GRUPOSALDO_GS || payload.ST_NOMEGRUPOSALDO_GS);
                return {
                  ST_CONTA_CONT: cCont,
                  ST_DESCRICAO_CONT: dCont.startsWith(cCont) ? dCont : `${cCont} ${dCont}`.trim(),
                  ST_COMPLEMENTO_APRO:
                    ap.complemento !== undefined ? ap.complemento : payload.ST_DESCRICAO_DES || '',
                  VL_VALOR_PDES: apVal.toFixed(2),
                  ID_GRUPOSALDO_GS: gs.id,
                  ST_NOMEGRUPOSALDO_GS: gs.nome,
                };
              });
            } else {
              const gs = resolveGrupoSaldo(payload.ID_GRUPOSALDO_GS || payload.ST_NOMEGRUPOSALDO_GS);
              syncApro = [
                {
                  ST_CONTA_CONT: contaContabil,
                  ST_DESCRICAO_CONT: String(descricaoConta).trim().startsWith(contaContabil)
                    ? String(descricaoConta).trim()
                    : `${contaContabil} ${String(descricaoConta).trim()}`.trim(),
                  ST_COMPLEMENTO_APRO: payload.ST_DESCRICAO_DES || '',
                  VL_VALOR_PDES: parcelasSum.toFixed(2),
                  ID_GRUPOSALDO_GS: gs.id,
                  ST_NOMEGRUPOSALDO_GS: gs.nome,
                },
              ];
            }

            const syncPayload: Record<string, any> = {
              acao: 'despesas/index',
              ID_CONDOMINIO_COND: String(payload.ID_CONDOMINIO_COND).trim(),
              ID_DESPESA_DES: String(createdDespesaId),
              ID_PLANOCONTA_PLC: contaContabil,
              ST_NOME_CON: fornecedor,
              ST_NOMERECEBEDOR_FAV: nomeRecebedor,
              DT_DESPESA_DES: dtDesp,
              ID_FORMA_PAG: formaPag,
              FL_RECORRENTE_DES: flRec,
              FL_RECORRENTEMANUAL_DES: flRecManual,
              ID_TIPO_DOC: payload.ID_TIPO_DOC || '1',
              ST_DOCUMENTO_DES: payload.ST_DOCUMENTO_DES || '',
              VL_RV2_TOTALNF_DES: effectiveTotalValor.toFixed(2),
              DESPESA_PARCELA: syncParcelas,
              APROPRIACAO: syncApro,
            };
            if (payload.ST_SERIENOTA_DES) syncPayload.ST_SERIENOTA_DES = payload.ST_SERIENOTA_DES;
            if (idContato && !isNaN(Number(idContato))) {
              syncPayload.ID_CONTATO_CON = idContato;
            }
            if (payload.ID_CONTABANCO_CB && payload.ID_CONTABANCO_CB !== 'principal' && payload.ID_CONTABANCO_CB !== 'fundo_reserva') {
              syncPayload.ID_CONTABANCO_CB = String(payload.ID_CONTABANCO_CB).trim();
            }

            const syncRes = await fetch(baseUrl, {
              method: 'PUT',
              headers: getSuperlogicaHeaders(accessToken),
              body: JSON.stringify(syncPayload),
            });
            const syncText = await syncRes.text();
            useDebugStore.getState().addLog({
              url: baseUrl,
              method: 'PUT',
              requestBody: syncPayload,
              responseStatus: syncRes.status,
              responseBody: syncText,
            });
            clearSuperlogicaCache();
          }
        }
      } catch (syncErr) {
        console.warn('[submitDespesa] Sincronização pós-criação de parcelas líquidas:', syncErr);
      }
    }

    // Pós-criação: a Superlógica cria as despesas filhas de retenção sempre no saldo Ordinário (id=1).
    // Quando a despesa principal é apropriada em Fundo de Reserva (3) ou Extraordinário / Taxa Extra (2),
    // sincroniza automaticamente o Grupo de Saldo de todas as retenções vinculadas.
    if (validRetsCount > 0 && targetCreateGs.id !== '1' && createdDespesaId) {
      try {
        await syncLinkedRetencoesGrupoSaldo(accessToken, {
          idCondominio: String(payload.ID_CONDOMINIO_COND).trim(),
          idDespesaOrigem: String(createdDespesaId),
          targetGrupoSaldo: targetCreateGs,
          dataEmissaoIso: normalizeSuperlogicaDateToIso(payload.DT_DESPESA_DES) || undefined,
          dataVencimentoIso: normalizeSuperlogicaDateToIso(payload.DT_VENCIMENTO_DES) || undefined,
          extraDatesIso: retencaoDatesIso,
          retryIfEmpty: true,
        });
      } catch (gsSyncErr) {
        console.warn('[submitDespesa] Sincronização pós-criação do Grupo de Saldo nas retenções:', gsSyncErr);
      }
    }

    // If marked as already paid (immediate liquidation / "Liquidar primeira parcela"), trigger liquidation strictly on the 1st parcel
    if (payload.IS_LIQUIDADA_IMEDIATA) {
      let createdParcelaId = resolvedFirstParcelaId;

      // Para despesa parcelada, SEMPRE localizamos a 1ª parcela real (por vencimento, nº da parcela e menor ID numérico)
      // evitando liquidar a última parcela cujo ID costuma vir no campo escalar `id_parcela_pdes` do POST.
      if (isMultiParcel && createdDespesaId) {
        try {
          const allCreatedParcelas =
            fetchedCreatedParcelas && fetchedCreatedParcelas.length > 0
              ? fetchedCreatedParcelas
              : await fetchAllCreatedParcelas();

          // Fallback extra: se o próprio POST retornou a lista completa `despesa_parcela` com todas as parcelas
          const postParcelasRaw: any[] = Array.isArray(itemData?.data?.despesa_parcela)
            ? itemData.data.despesa_parcela
            : Array.isArray(itemData?.despesa_parcela)
              ? itemData.despesa_parcela
              : Array.isArray(data) && data.length >= (parcelasList?.length || 2)
                ? data
                : [];

          const parsedPostParcelas = postParcelasRaw.map((rp: any) => {
            const rawNumStr = cleanStr(rp?.st_parcela_pdes || rp?.ST_PARCELA_PDES || rp?.num_parcela);
            const numMatch = rawNumStr.match(/^(\d+)/);
            return {
              idParcela: parseCleanParcelaId(rp?.id_parcela_pdes || rp?.ID_PARCELA_PDES || rp?.data?.id_parcela_pdes),
              vencimento: normalizeSuperlogicaDateToIso(rp?.dt_vencimento_pdes || rp?.DT_VENCIMENTO_PDES) || undefined,
              parcelaAtual: numMatch ? parseInt(numMatch[1], 10) : undefined,
            };
          });

          const bestFirst =
            pickExactFirstParcela(allCreatedParcelas) ||
            pickExactFirstParcela(parsedPostParcelas);

          createdParcelaId = bestFirst?.idParcela || undefined;
        } catch {
          createdParcelaId = undefined;
        }
      }

      if (createdParcelaId || (!isMultiParcel && createdDespesaId)) {
        const parsedValorLiquido = parseMonetaryValue(payload.valorLiquido);
        const descVal = parseMonetaryValue(payload.valorDesconto);
        const jurVal = parseMonetaryValue(payload.valorJuros);
        const mulVal = parseMonetaryValue(payload.valorMulta);
        const valorLiquidoParaBaixa = isMultiParcel
          ? Math.max(0, Math.round((firstParcelaValor - descVal + jurVal + mulVal) * 100) / 100)
          : parsedValorLiquido > 0
            ? parsedValorLiquido
            : Math.max(0, Math.round((effectiveTotalValor - totalRetido) * 100) / 100);
        try {
          await liquidarDespesa(accessToken, {
            idCondominio: payload.ID_CONDOMINIO_COND,
            idDespesa: createdDespesaId ? String(createdDespesaId) : undefined,
            idParcela: createdParcelaId ? String(createdParcelaId) : undefined,
            valor: valorLiquidoParaBaixa,
            dataLiquidacao: payload.DT_LIQUIDACAO_PDES || payload.DT_DESPESA_DES,
            formaPagamento: parcelasList?.[0]?.formaPagamento || formaPag,
            idContaBancaria:
              payload.ID_CONTABANCO_CB &&
              payload.ID_CONTABANCO_CB !== 'principal' &&
              payload.ID_CONTABANCO_CB !== 'fundo_reserva'
                ? String(payload.ID_CONTABANCO_CB).trim()
                : undefined,
            valorDesconto: descVal > 0 ? descVal : undefined,
            valorJuros: jurVal > 0 ? jurVal : undefined,
            valorMulta: mulVal > 0 ? mulVal : undefined,
          });
        } catch {
          // non-blocking
        }
      }
    }

    // Registro não-bloqueante de auditoria no Supabase (identifica qual operador do app lançou esta despesa)
    if (createdDespesaId) {
      void import('./despesaAuditoriaService')
        .then((mod) =>
          mod.registrarCriadorDespesa({
            idCondominio: String(payload.ID_CONDOMINIO_COND).trim(),
            idDespesa: String(createdDespesaId),
            origem: payload.origemAuditoria || 'app',
          })
        )
        .catch(() => {});
    }

    // Reconciliação automática (em segundo plano e agrupada) dos lembretes deste condomínio no Supabase
    const vencIsoForReminder =
      normalizeSuperlogicaDateToIso(payload.DT_VENCIMENTO_DES) ||
      normalizeSuperlogicaDateToIso(payload.DT_DESPESA_DES);
    const compForReminder = vencIsoForReminder ? vencIsoForReminder.slice(0, 7) : undefined;
    void import('./lembretesService')
      .then((mod) =>
        mod.scheduleCondominioLembretesReconcile(
          accessToken,
          String(payload.ID_CONDOMINIO_COND).trim(),
          compForReminder
        )
      )
      .catch(() => {});

    return { success: true, data };
  } catch (err: any) {
    console.error('[Superlógica API Exception]', err);
    useDebugStore.getState().addLog({
      ...reqLog,
      responseStatus: null,
      responseBody: null,
      error: err.message,
    });
    return {
      success: false,
      error: `Erro ao enviar despesa: ${err.message}.`,
    };
  }
}

export function formatDataSuperlogica(isoOrDateStr?: string | Date | number): string {
  if (!isoOrDateStr) return '';
  if (isoOrDateStr instanceof Date) {
    if (isNaN(isoOrDateStr.getTime())) return '';
    const m = String(isoOrDateStr.getMonth() + 1).padStart(2, '0');
    const d = String(isoOrDateStr.getDate()).padStart(2, '0');
    const y = isoOrDateStr.getFullYear();
    return `${m}/${d}/${y}`;
  }
  const trimmed = String(isoOrDateStr).trim();
  if (!trimmed) return '';

  // If format is YYYY-MM-DD or YYYY/MM/DD
  if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(trimmed)) {
    const parts = trimmed.split(/[-/]/);
    const ano = parts[0];
    const mes = parts[1].padStart(2, '0');
    const dia = parts[2].substring(0, 2).padStart(2, '0');
    return `${mes}/${dia}/${ano}`;
  }

  // If format is DD/MM/YYYY or MM/DD/YYYY
  if (/^\d{1,2}\/\d{1,2}\/\d{4}/.test(trimmed)) {
    const [p1, p2, anoRaw] = trimmed.split('/');
    const ano = anoRaw.substring(0, 4);
    const n1 = parseInt(p1, 10);
    const n2 = parseInt(p2, 10);
    if (n1 > 12) {
      // p1 is day (n1), p2 is month (n2) (DD/MM/YYYY) -> convert to MM/DD/YYYY
      return `${String(n2).padStart(2, '0')}/${String(n1).padStart(2, '0')}/${ano}`;
    }
    if (n2 > 12) {
      // p1 is month (n1), p2 is day (n2) (MM/DD/YYYY)
      return `${String(n1).padStart(2, '0')}/${String(n2).padStart(2, '0')}/${ano}`;
    }
    // Ambiguous: default to Brazilian DD/MM/YYYY converted to MM/DD/YYYY
    return `${String(n2).padStart(2, '0')}/${String(n1).padStart(2, '0')}/${ano}`;
  }

  // If format is DD-MM-YYYY
  if (/^\d{1,2}-\d{1,2}-\d{4}/.test(trimmed)) {
    const [p1, p2, anoRaw] = trimmed.split('-');
    const ano = anoRaw.substring(0, 4);
    const n1 = parseInt(p1, 10);
    const n2 = parseInt(p2, 10);
    if (n1 > 12) {
      return `${String(n2).padStart(2, '0')}/${String(n1).padStart(2, '0')}/${ano}`;
    }
    return `${String(n2).padStart(2, '0')}/${String(n1).padStart(2, '0')}/${ano}`;
  }

  return trimmed;
}

export function normalizeSuperlogicaDateToIso(dStr?: string): string {
  if (!dStr) return '';
  const trimmed = String(dStr).trim();

  // Already ISO: YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return trimmed.slice(0, 10);
  }

  // Format: A/B/YYYY or A-B-YYYY
  const match = trimmed.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (match) {
    const part1 = parseInt(match[1], 10);
    const part2 = parseInt(match[2], 10);
    const year = match[3];

    let month: number;
    let day: number;

    if (part1 > 12) {
      // First part > 12: Must be DD/MM/YYYY (Brazilian)
      day = part1;
      month = part2;
    } else if (part2 > 12) {
      // Second part > 12: Must be MM/DD/YYYY (Superlogica API output, e.g. 09/17/2026)
      month = part1;
      day = part2;
    } else {
      // Both <= 12: Superlogica Condor JSON responses are standard MM/DD/YYYY
      // (e.g. 09/05/2026 is September 5th, 2026)
      month = part1;
      day = part2;
    }

    month = Math.max(1, Math.min(12, month));
    day = Math.max(1, Math.min(31, day));

    const mm = String(month).padStart(2, '0');
    const dd = String(day).padStart(2, '0');
    return `${year}-${mm}-${dd}`;
  }

  return trimmed;
}

export function formatToSuperlogicaApiDate(dateStr?: string): string {
  if (!dateStr) return '';
  const trimmed = String(dateStr).trim();

  // If ISO YYYY-MM-DD -> MM/DD/YYYY
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    const [y, m, d] = trimmed.split('-');
    return `${m}/${d}/${y}`;
  }

  // If DD/MM/YYYY with day > 12 -> MM/DD/YYYY
  const match = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (match) {
    const p1 = parseInt(match[1], 10);
    const p2 = parseInt(match[2], 10);
    const year = match[3];
    if (p1 > 12) {
      return `${String(p2).padStart(2, '0')}/${String(p1).padStart(2, '0')}/${year}`;
    }
    return trimmed;
  }

  return trimmed;
}

function parseSafeNumber(value: any): number {
  if (value === null || value === undefined || value === '') return 0;
  const parsed = parseFloat(String(value).replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : 0;
}

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function cleanStr(value: any): string | undefined {
  if (value === null || value === undefined) return undefined;
  const s = String(value).trim();
  if (!s || s === '0000-00-00' || s === '00/00/0000') return undefined;
  return s;
}

function formatConsumoNumber(value: any): string | undefined {
  if (value === null || value === undefined) return undefined;
  const raw = String(value).trim();
  if (!raw) return undefined;
  const num = parseFloat(raw.replace(',', '.'));
  if (!Number.isFinite(num) || num === 0) return undefined;
  // Remove trailing unnecessary zeros (e.g. "1.0000000000" -> "1", "12.500000" -> "12,5")
  const formatted = Number(num.toFixed(4)).toString().replace('.', ',');
  return formatted;
}

export function unidadeConsumoToFlag(rawVal?: string | number | null): string {
  if (rawVal === null || rawVal === undefined) return '0';
  const s = String(rawVal).trim().toLowerCase();
  if (!s) return '0';
  if (s === '1' || s.includes('kw')) return '1';
  if (s === '2' || s.includes('min')) return '2';
  return '0';
}

export function normalizeUnidadeConsumo(rawVal: any, hasOtherConsumoData: boolean): string | undefined {
  if (rawVal === null || rawVal === undefined) return undefined;
  const s = String(rawVal).trim();
  if (!s) return undefined;
  if (s === '0') return hasOtherConsumoData ? 'M³' : undefined;
  if (s === '1') return 'Kw/H';
  if (s === '2') return 'Min';
  const low = s.toLowerCase();
  if (low.includes('kw')) return 'Kw/H';
  if (low.includes('min')) return 'Min';
  if (low.includes('m³') || low.includes('m3')) return 'M³';
  return s;
}

function extractDespesaExtraFields(source: any, parentRaw: any, valorFinal: number) {
  const getField = (...keys: string[]) => {
    for (const k of keys) {
      if (source && source[k] !== undefined && source[k] !== null && String(source[k]).trim() !== '') {
        return source[k];
      }
      if (parentRaw && parentRaw[k] !== undefined && parentRaw[k] !== null && String(parentRaw[k]).trim() !== '') {
        return parentRaw[k];
      }
    }
    return undefined;
  };

  const valorDesconto = Math.abs(parseSafeNumber(getField('vl_desconto_pdes', 'vl_desconto_des')));
  const valorJuros = Math.abs(parseSafeNumber(getField('vl_juros_pdes', 'vl_juros_des')));
  const valorMulta = Math.abs(parseSafeNumber(getField('vl_multa_pdes', 'vl_multa_des')));
  const rawTotalEspeciais = getField('vl_totalespeciais_pdes');
  const valorTotalEspeciais = rawTotalEspeciais !== undefined
    ? parseSafeNumber(rawTotalEspeciais)
    : roundMoney(valorDesconto - valorJuros - valorMulta);

  // Na API Superlógica: vl_valor_pdes é o valor líquido/final; vl_totalespeciais_pdes = desconto - juros - multa
  let valorOriginal = valorFinal;
  if (rawTotalEspeciais !== undefined && Math.abs(valorTotalEspeciais) > 0.0001) {
    valorOriginal = roundMoney(valorFinal + valorTotalEspeciais);
  } else if (valorDesconto > 0 || valorJuros > 0 || valorMulta > 0) {
    valorOriginal = roundMoney(valorFinal + valorDesconto - valorJuros - valorMulta);
  }
  if (valorOriginal < 0) valorOriginal = valorFinal;

  // Tributos & encargos fiscais
  const valorTributo = parseSafeNumber(getField('vl_tributo_pdes'));
  const valorTributoMulta = parseSafeNumber(getField('vl_tributomulta_pdes'));
  const valorTributoEncargos = parseSafeNumber(getField('vl_tributoencargos_pdes'));
  const valorOutrasEntidades = parseSafeNumber(getField('vl_outrasentidades_pdes'));

  // Retenções de Impostos (RV2) e Valor do Documento
  const valorTotalNf = parseSafeNumber(getField('vl_valordocumento_des', 'vl_rv2_totalnf_des', 'vl_documento_des'));
  const valorRetido = parseSafeNumber(getField('vl_rv2_valorretido_des'));
  const valorMaoDeObra = parseSafeNumber(getField('vl_rv2_maodeobra_des'));
  const valorMaterial = parseSafeNumber(getField('vl_rv2_material_des'));
  const valorSubempreitada = parseSafeNumber(getField('vl_rv2_subempreitada_des'));
  const flReterImposto = cleanStr(getField('fl_reterimposto_des'));
  const reterImposto = flReterImposto === '1' ? true : flReterImposto === '0' ? false : undefined;
  const idOrigemRetencaoRaw = cleanStr(getField('id_rv2_origem_des', 'id_origemretencao_des'));
  const idOrigemRetencao = idOrigemRetencaoRaw && idOrigemRetencaoRaw !== '0' ? idOrigemRetencaoRaw : undefined;
  const idImpostoRetencaoRaw = cleanStr(getField('id_rv2_imposto_des'));
  const idImpostoRetencao = idImpostoRetencaoRaw && idImpostoRetencaoRaw !== '0' ? idImpostoRetencaoRaw : undefined;

  // Consumo (Água, Energia, Gás / Medição)
  const consumoMatricula = cleanStr(getField(
    'st_consumomatricula_des',
    'ST_CONSUMOMATRICULA_DES',
    'st_matricula_des',
    'st_matricula_con',
    'consumomatricula'
  ));
  const diasConsumoRaw = cleanStr(getField(
    'nm_consumodias_des',
    'nm_diasconsumo_des',
    'nu_diasconsumo_des',
    'st_diasconsumo_des',
    'st_consumodias_des'
  ));
  const diasConsumo = diasConsumoRaw && diasConsumoRaw !== '0' ? diasConsumoRaw : undefined;
  const totalConsumo = formatConsumoNumber(getField(
    'nm_consumototal_des',
    'vl_totalconsumo_des',
    'vl_consumototal_des',
    'vl_consumo_des',
    'nm_totalconsumo_des',
    'st_totalconsumo_des'
  ));
  const codigoInstalacao = cleanStr(getField(
    'st_consumocodigoinstalacao_des',
    'st_codigoinstalacao_des',
    'st_instalacao_des',
    'st_consumoinstalacao_des'
  ));
  const hasOtherConsumoData = !!(consumoMatricula || diasConsumo || totalConsumo || codigoInstalacao);
  const unidadeConsumo = normalizeUnidadeConsumo(
    getField(
      'st_unidadeconsumo_des',
      'fl_consumounidade_des',
      'id_unidadeconsumo_des',
      'st_unidade_des'
    ),
    hasOtherConsumoData
  );

  // Parse apropriações
  const rawAproSource = source?.apropriacao ?? parentRaw?.apropriacao;
  const rawAproList: any[] = Array.isArray(rawAproSource)
    ? rawAproSource
    : rawAproSource && typeof rawAproSource === 'object'
      ? Object.values(rawAproSource).filter((a) => a && typeof a === 'object')
      : [];

  const apropriacoes: DespesaApropriacaoItem[] = rawAproList
    .filter((ap) => ap && typeof ap === 'object')
    .map((ap) => {
      const especial = String(ap.fl_especial_apro ?? '0') === '1';
      const rawVal = parseSafeNumber(ap.vl_valor_apro ?? ap.vl_valor_pdes);
      let valorMonetario = rawVal;
      let proporcao: number | undefined = undefined;

      if (!especial && Math.abs(rawVal) <= 1.0001 && valorOriginal > 0) {
        proporcao = rawVal;
        valorMonetario = roundMoney(rawVal * valorOriginal);
      } else {
        valorMonetario = roundMoney(rawVal);
      }

      return {
        id: cleanStr(ap.id_apropriacao_apro),
        contaContabil: cleanStr(ap.st_conta_cont) || '',
        descricaoConta: cleanStr(ap.st_descricao_cont) || cleanStr(ap.st_conta_cont) || '',
        complemento: cleanStr(ap.st_complemento_apro),
        valor: valorMonetario,
        proporcao,
        especial,
        grupoSaldo: cleanStr(ap.st_nomegruposaldo_gs),
        idGrupoSaldo: cleanStr(ap.id_gruposaldo_gs),
        referencia: cleanStr(ap.st_referencia_apro),
      };
    });

  const primaryApro = apropriacoes.find((a) => !a.especial && a.contaContabil) || apropriacoes.find((a) => a.contaContabil) || apropriacoes[0];

  const tipoDocumento =
    resolveTipoDocumentoId(
      getField('id_tipo_doc', 'id_tipodocumento_doc', 'st_tipo_doc', 'st_descricao_doc', 'st_tipodocumento_doc')
    ) || cleanStr(getField('id_tipo_doc'));
  const tipoDocumentoNome = tipoDocumento ? getTipoDocumentoNome(tipoDocumento) : undefined;

  const rawDocsPendentes = source?.documentos_pendentes ?? parentRaw?.documentos_pendentes;
  const documentosPendentes = Array.isArray(rawDocsPendentes)
    ? rawDocsPendentes
        .filter((d: any) => d && (d.descricao || d.st_descricao_eti))
        .map((d: any) => ({
          descricao: String(d.descricao || d.st_descricao_eti),
          idEtiqueta: cleanStr(d.id_etiqueta_eti),
        }))
    : undefined;

  const rawArquivos = source?.arquivos ?? parentRaw?.arquivos;
  const arquivos = Array.isArray(rawArquivos) && rawArquivos.length > 0 ? rawArquivos : undefined;

  const idChequeRaw = cleanStr(getField('id_cheque_pdes', 'st_cheque_pdes'));
  const idBorderoRaw = cleanStr(getField('id_bordero_bor'));
  const idContaBancariaRaw = cleanStr(getField('id_contabanco_cb'));
  const nomeBanco = cleanStr(getField('st_nome_banc'));
  const agencia = cleanStr(getField('st_numero_agb', 'st_agencia_cb'));
  const contaBancaria = cleanStr(getField('st_conta_cb'));
  let descricaoContaBancaria = cleanStr(getField('st_descricao_cb'));
  if (!descricaoContaBancaria && (nomeBanco || contaBancaria)) {
    descricaoContaBancaria = nomeBanco
      ? (contaBancaria ? `${nomeBanco} (Ag: ${agencia || '-'} CC: ${contaBancaria})` : nomeBanco)
      : `CC: ${contaBancaria}${agencia ? ` (Ag: ${agencia})` : ''}`;
  }

  let criadoPorSuperlogica = cleanStr(
    getField(
      'st_nome_usu',
      'st_apelido_usu',
      'st_login_usu',
      'st_usuario_des',
      'st_usuariogeracao_des',
      'st_nomeusuario_des',
      'st_usuario_geracao',
      'st_usuario_criacao',
      'st_criadopor_des',
      'st_operador_des',
      'st_email_usu',
      'st_usuario_pdes',
      'nm_usuario_des',
      'st_nome_operador',
      'st_login_operador'
    )
  );
  if (!criadoPorSuperlogica) {
    // Fallback dinâmico para chaves de usuário/operador retornadas pela Superlógica em diferentes versões do payload
    for (const obj of [source, parentRaw]) {
      if (!obj || typeof obj !== 'object') continue;
      for (const [k, v] of Object.entries(obj)) {
        if (typeof v !== 'string') continue;
        const val = v.trim();
        if (!val || /^\d+$/.test(val) || val === '0') continue;
        if (/(?:^|_)(?:usu|usuario|usuariogeracao|operador|criadopor|autor)(?:$|_)/i.test(k) && !/^id_/i.test(k) && !/^dt_/i.test(k) && !/^fl_/i.test(k)) {
          criadoPorSuperlogica = val;
          break;
        }
      }
      if (criadoPorSuperlogica) break;
    }
  }

  return {
    primaryApro,
    apropriacoes: apropriacoes.length > 0 ? apropriacoes : undefined,
    valorOriginal,
    valorDesconto: valorDesconto > 0 ? valorDesconto : undefined,
    valorJuros: valorJuros > 0 ? valorJuros : undefined,
    valorMulta: valorMulta > 0 ? valorMulta : undefined,
    valorTotalEspeciais: Math.abs(valorTotalEspeciais) > 0.0001 ? valorTotalEspeciais : undefined,
    valorTributo: valorTributo > 0 ? valorTributo : undefined,
    valorTributoMulta: valorTributoMulta > 0 ? valorTributoMulta : undefined,
    valorTributoEncargos: valorTributoEncargos > 0 ? valorTributoEncargos : undefined,
    valorOutrasEntidades: valorOutrasEntidades > 0 ? valorOutrasEntidades : undefined,
    codigoReceita: cleanStr(getField('st_codigoreceita_pdes')),
    periodoTributo: normalizeSuperlogicaDateToIso(getField('dt_tributoperiodo_pdes')) || undefined,
    numeroRefTributo: cleanStr(getField('st_tributonumeroref_pdes')),
    tipoDocumento,
    tipoDocumentoNome,
    serieNota: cleanStr(getField('st_serienota_des')),
    dataGeracao: normalizeSuperlogicaDateToIso(getField('dt_geracao_des')) || undefined,
    criadoPorSuperlogica: criadoPorSuperlogica || undefined,
    dataAlteracao: cleanStr(getField('dt_alteracao_des')),
    dataPrevisaoCredito: normalizeSuperlogicaDateToIso(getField('dt_previsaocredito_pdes')) || undefined,
    idContato: cleanStr(getField('id_contato_con', 'id_favorecido_con', 'id_fornecedor_con')),
    cpfCnpjFornecedor: cleanStr(
      getField('st_cpf_con', 'st_cpfcnpjrecebedor_con', 'st_cnpj_con', 'st_cpfcnpj_con', 'st_cnpj_fav', 'st_cpf_fav')
    ),
    nomeRecebedor: cleanStr(getField('st_nomerecebedor_fav')),
    idContaBancaria: idContaBancariaRaw && idContaBancariaRaw !== '0' ? idContaBancariaRaw : undefined,
    nomeBanco,
    agencia,
    contaBancaria,
    descricaoContaBancaria,
    codigoBarras: cleanStr(getField('st_codigobarras_pdes', 'st_linhadigitavel_pdes')),
    chavePix: cleanStr(getField('st_pixchave_pdes', 'st_pixqrcode_pdes')),
    idCheque: idChequeRaw && idChequeRaw !== '0' ? idChequeRaw : undefined,
    idBordero: idBorderoRaw && idBorderoRaw !== '0' ? idBorderoRaw : undefined,
    codigoAutenticacao: cleanStr(getField('st_codautenticacaopag_pdes')),
    remessaStatus: cleanStr(getField('fl_remessastatus_pdes')),
    mensagemRetorno: cleanStr(getField('st_msgretorno_pdes')),
    observacoes: cleanStr(getField('st_observacao_des', 'st_observacoes_des')),
    observacoesInternas: cleanStr(getField('st_observacaointerna_des')),
    anotacao: cleanStr(getField('tx_anotacao_des')),
    // Tributação (EFD-Reinf)
    idClassificacaoTributaria: cleanStr(getField('id_classificacaotributaria_des')),
    classificacaoTributaria: cleanStr(getField('st_classificacao_tributaria')),
    idServicoPrestado: cleanStr(getField('id_classservicoprestado_des', 'id_servicoprestado_des')),
    servicoPrestado: cleanStr(getField('st_classificacao_servico_prestado')),
    idNaturezaRendimento: cleanStr(getField('id_natrend_des', 'id_naturezarendimento_des')),
    naturezaRendimento: cleanStr(getField('st_natureza_rendimento')),
    competenciaReinf: normalizeSuperlogicaDateToIso(getField('dt_competenciareinf_des')) || undefined,
    // Retenções de Impostos (RV2)
    reterImposto,
    idOrigemRetencao,
    idImpostoRetencao,
    valorTotalNf: valorTotalNf > 0 ? valorTotalNf : undefined,
    valorRetido: valorRetido > 0 ? valorRetido : undefined,
    valorMaoDeObra: valorMaoDeObra > 0 ? valorMaoDeObra : undefined,
    valorMaterial: valorMaterial > 0 ? valorMaterial : undefined,
    valorSubempreitada: valorSubempreitada > 0 ? valorSubempreitada : undefined,
    // Consumo
    consumoMatricula,
    unidadeConsumo,
    diasConsumo,
    totalConsumo,
    codigoInstalacao,
    documentosPendentes: documentosPendentes && documentosPendentes.length > 0 ? documentosPendentes : undefined,
    arquivos,
  };
}

export function formatParcelaLabel(parcelaAtual?: number, totalParcelas?: number): string | undefined {
  if (parcelaAtual && totalParcelas && totalParcelas > 1) {
    return `${parcelaAtual} de ${totalParcelas}`;
  }
  if (parcelaAtual && parcelaAtual > 1 && (!totalParcelas || totalParcelas <= 0)) {
    return `Parcela ${parcelaAtual}`;
  }
  return undefined;
}

function extractParcelaInfo(
  source: any,
  parentRaw: any,
  fallbackIdx?: number,
  fallbackTotal?: number
): { numParcela?: string; parcelaAtual?: number; totalParcelas?: number } {
  const getVal = (...keys: string[]): string | undefined => {
    for (const k of keys) {
      if (source && source[k] !== undefined && source[k] !== null && String(source[k]).trim() !== '') {
        return String(source[k]).trim();
      }
      if (parentRaw && parentRaw[k] !== undefined && parentRaw[k] !== null && String(parentRaw[k]).trim() !== '') {
        return String(parentRaw[k]).trim();
      }
    }
    return undefined;
  };

  let current: number | undefined;
  let total: number | undefined;

  const combinedStr = getVal(
    'st_parcela_pdes',
    'ST_PARCELA_PDES',
    'st_parcela_des',
    'st_parcela',
    'num_parcela_pdes',
    'st_numparcela_pdes',
    'st_parcela_formatada',
    'st_parcelamento_pdes',
    'st_parcelamento_des',
    'parcela_formatada',
    'st_label_pdes'
  );

  if (combinedStr) {
    // Ex: "1/12", "01 / 12", "1 de 12", "2 DE 2", "1 de 12 parcelas"
    const matchRatio = combinedStr.match(/(\d+)\s*(?:\/|\bde\b)\s*(\d+)/i);
    if (matchRatio) {
      const c = parseInt(matchRatio[1], 10);
      const t = parseInt(matchRatio[2], 10);
      if (Number.isFinite(c) && c > 0) current = c;
      if (Number.isFinite(t) && t > 0) total = t;
    } else {
      const matchSingle = combinedStr.match(/^(\d+)$/);
      if (matchSingle) {
        const c = parseInt(matchSingle[1], 10);
        if (Number.isFinite(c) && c > 0) current = c;
      }
    }
  }

  if (current === undefined) {
    const rawCurrent = getVal(
      'nm_parcela_pdes',
      'NM_PARCELA_PDES',
      'nm_parcela',
      'nu_parcela_pdes',
      'nr_parcela_pdes',
      'parcela_atual',
      'nm_parcelaatual_pdes'
    );
    if (rawCurrent) {
      const c = parseInt(rawCurrent, 10);
      if (Number.isFinite(c) && c > 0) current = c;
    }
  }

  if (total === undefined) {
    const rawTotal = getVal(
      'nm_parcelas_des',
      'NM_PARCELAS_DES',
      'nm_parcelas',
      'NM_PARCELAS',
      'nm_parcelas_pdes',
      'qtd_parcelas_des',
      'qtd_parcelas',
      'nm_qtdparcelas_des',
      'nm_qtdparcelas_pdes',
      'nm_totalparcelas_des',
      'nm_totalparcelas_pdes',
      'total_parcelas',
      'st_totalparcelas_des',
      'st_qtdparcelas_des',
      'qtdparcelas'
    );
    if (rawTotal) {
      const t = parseInt(rawTotal, 10);
      if (Number.isFinite(t) && t > 0) total = t;
    }
  }

  if (fallbackTotal && fallbackTotal > 1) {
    const rawInicial = getVal('nm_parcelainicial_des', 'NM_PARCELAINICIAL', 'nm_parcelainicial', 'nm_parcela_inicial');
    const inicial = rawInicial ? Math.max(1, parseInt(rawInicial, 10) || 1) : 1;
    if (current === undefined && fallbackIdx !== undefined) {
      current = inicial + fallbackIdx;
    }
    if (total === undefined || total < fallbackTotal) {
      total = inicial > 1 ? inicial + fallbackTotal - 1 : fallbackTotal;
    }
  }

  // Não exibe "1 de 1" para despesas à vista (parcela única)
  if (total !== undefined && total <= 1 && (!current || current <= 1)) {
    return { numParcela: undefined, parcelaAtual: 1, totalParcelas: 1 };
  }

  const numParcela = formatParcelaLabel(current, total);
  return {
    numParcela,
    parcelaAtual: current,
    totalParcelas: total,
  };
}

function buildParcelasResumoList(items: DespesaItem[]): DespesaParcelaResumo[] {
  const totalCount = items.length;
  const maxTotalFromItems = items.reduce((acc, it) => Math.max(acc, it.totalParcelas || 0), 0);
  const effectiveTotal = Math.max(totalCount, maxTotalFromItems);

  return items.map((it, idx) => {
    const atual = it.parcelaAtual && it.parcelaAtual > 0 ? it.parcelaAtual : idx + 1;
    const total = effectiveTotal > 1 ? effectiveTotal : it.totalParcelas;
    const label = formatParcelaLabel(atual, total) || it.numParcela;
    return {
      idParcela: it.idParcela,
      numParcela: label,
      parcelaAtual: atual,
      totalParcelas: total,
      vencimento: it.vencimento,
      valor: it.valor,
      valorOriginal: it.valorOriginal ?? it.valor,
      valorDesconto: it.valorDesconto,
      valorJuros: it.valorJuros,
      valorMulta: it.valorMulta,
      formaPagamento: it.formaPagamento,
      formaPagamentoNome: it.formaPagamentoNome || getFormaPagamentoNome(it.formaPagamento),
      liquidada: it.liquidada,
      dataLiquidacao: it.dataLiquidacao,
      idCheque: it.idCheque,
      codigoBarras: it.codigoBarras,
      nomeRecebedor: it.nomeRecebedor,
      idContaBancaria: it.idContaBancaria,
    };
  });
}

function enrichSiblingParcelas(items: DespesaItem[]): DespesaItem[] {
  if (items.length === 0) return items;

  if (items.length >= 2) {
    const groups = new Map<string, DespesaItem[]>();
    for (const item of items) {
      const rawId = String(item.idDespesa || '').trim();
      if (!rawId || !/^\d+$/.test(rawId) || rawId === '0') continue;
      const normalizedId = String(Number(rawId));
      const condoKey = String(item.idCondominio || '').trim();
      const key = `${condoKey}::${normalizedId}`;
      const arr = groups.get(key);
      if (arr) {
        arr.push(item);
      } else {
        groups.set(key, [item]);
      }
    }

    for (const group of groups.values()) {
      if (group.length < 2) continue;

      const distinctKeys = new Set(
        group.map((g) => String(g.idParcela || g.vencimento || g.id).trim())
      );
      if (distinctKeys.size < 2) continue;

      const sorted = [...group].sort((a, b) => {
        if (a.parcelaAtual && b.parcelaAtual && a.parcelaAtual !== b.parcelaAtual) {
          return a.parcelaAtual - b.parcelaAtual;
        }
        const ta = new Date(a.vencimento || 0).getTime();
        const tb = new Date(b.vencimento || 0).getTime();
        if (!isNaN(ta) && !isNaN(tb) && ta !== tb) return ta - tb;
        return String(a.idParcela || '').localeCompare(String(b.idParcela || ''), undefined, {
          numeric: true,
        });
      });

      const maxTotal = sorted.reduce(
        (acc, it) => Math.max(acc, it.totalParcelas || 0),
        sorted.length
      );

      sorted.forEach((it, idx) => {
        const atual = it.parcelaAtual && it.parcelaAtual > 0 ? it.parcelaAtual : idx + 1;
        const total = Math.max(maxTotal, atual);
        const label = formatParcelaLabel(atual, total);
        if (label && (!it.numParcela || !it.totalParcelas || it.totalParcelas < total)) {
          it.parcelaAtual = atual;
          it.totalParcelas = total;
          it.numParcela = label;
        }
      });

      if (sorted[0]) {
        recordParcelasInCache(sorted[0].idCondominio, sorted[0].idDespesa, sorted);
      }
    }
  }

  // Aplica rótulos de parcelas já conhecidos em cache (ex.: quando o usuário alterna de mês)
  for (const item of items) {
    if (!item.numParcela || !item.totalParcelas || item.totalParcelas <= 1) {
      const cached = getCachedParcelaLabel(item.idCondominio, item.idDespesa, item.idParcela);
      if (cached && cached.numParcela) {
        item.numParcela = cached.numParcela;
        item.parcelaAtual = cached.parcelaAtual ?? item.parcelaAtual;
        item.totalParcelas = cached.totalParcelas ?? item.totalParcelas;
      }
    }
  }

  return items;
}

function parseApiDespesaRaw(raw: any, idCondominio: string, indexOffset: number): DespesaItem[] {
  if (!raw || typeof raw !== 'object') return [];

  // 1. Look for nested parcelas/installments (including lowercase despesa_parcela returned by idDespesa detail query)
  let rawParcelas: any[] = [];
  if (Array.isArray(raw.parcelas) && raw.parcelas.length > 0) {
    rawParcelas = raw.parcelas;
  } else if (Array.isArray(raw.com_parcelas) && raw.com_parcelas.length > 0) {
    rawParcelas = raw.com_parcelas;
  } else if (Array.isArray(raw.despesa_parcela) && raw.despesa_parcela.length > 0) {
    rawParcelas = raw.despesa_parcela;
  } else if (Array.isArray(raw.DESPESA_PARCELA) && raw.DESPESA_PARCELA.length > 0) {
    rawParcelas = raw.DESPESA_PARCELA;
  } else if (Array.isArray(raw.parcela) && raw.parcela.length > 0) {
    rawParcelas = raw.parcela;
  } else if (raw.parcelas && typeof raw.parcelas === 'object') {
    rawParcelas = Object.values(raw.parcelas).filter((p) => p && typeof p === 'object');
  } else if (raw.despesa_parcela && typeof raw.despesa_parcela === 'object') {
    rawParcelas = Object.values(raw.despesa_parcela).filter((p) => p && typeof p === 'object');
  } else if (raw.DESPESA_PARCELA && typeof raw.DESPESA_PARCELA === 'object') {
    rawParcelas = Object.values(raw.DESPESA_PARCELA).filter((p) => p && typeof p === 'object');
  }

  const masterDespesaId = raw.id_despesa_des ? String(raw.id_despesa_des) : undefined;
  const flRec = String(
    raw.fl_recorrente_des ??
    raw.FL_RECORRENTE_DES ??
    raw.fl_recorrente ??
    raw.FL_RECORRENTE ??
    '-1'
  ).trim();
  let tipoRec: TipoRecorrencia = 'avulsa';
  if (flRec === '1') tipoRec = 'recorrente_fixa';
  else if (flRec === '2') tipoRec = 'recorrente_variavel';
  else if (flRec === '0') tipoRec = 'extraordinaria';
  else if (flRec === '3') tipoRec = 'sindico';

  // Extrai apropriação principal do registro pai caso st_conta_cont não esteja no nível raiz
  const masterAproArr: any[] = Array.isArray(raw.apropriacao)
    ? raw.apropriacao
    : raw.apropriacao && typeof raw.apropriacao === 'object'
      ? Object.values(raw.apropriacao)
      : [];
  const masterPrimaryApro = masterAproArr.find((a) => a && String(a.fl_especial_apro ?? '0') !== '1' && a.st_conta_cont) || masterAproArr[0];

  const masterConta =
    pickValidAnalyticalAccountCode(
      raw.st_conta_cont,
      raw.ST_CONTA_CONT,
      masterPrimaryApro?.st_conta_cont,
      masterPrimaryApro?.ST_CONTA_CONT,
      raw.st_conta_plc,
      raw.ST_CONTA_PLC,
      raw.st_codigoconta_plc,
      raw.ST_CODIGOCONTA_PLC,
      raw.st_mascara_cont,
      raw.ST_MASCARA_CONT
    ) || '';
  const masterDescConta = cleanStr(raw.st_descricao_cont) || cleanStr(masterPrimaryApro?.st_descricao_cont) || masterConta;
  const masterFornecedor = cleanStr(raw.st_nome_con) || cleanStr(raw.st_nomerecebedor_fav) || cleanStr(raw.st_favorecido_fav) || cleanStr(raw.st_nome_fav) || 'Fornecedor';
  const masterFormaPag = String(raw.id_forma_pag ?? raw.id_formapagamento_fpg ?? '0');
  const masterDoc = cleanStr(raw.st_documento_des) || cleanStr(raw.st_notafiscal_des) || '';
  const masterGrupo = cleanStr(raw.st_nomegruposaldo_gs) || cleanStr(masterPrimaryApro?.st_nomegruposaldo_gs) || 'Ordinário';
  const masterIdGrupo = cleanStr(raw.id_gruposaldo_gs) || cleanStr(masterPrimaryApro?.id_gruposaldo_gs) || resolveGrupoSaldo(masterGrupo).id;
  const masterCompl =
    cleanStr(masterPrimaryApro?.st_complemento_apro) ||
    cleanStr(raw.st_complemento_apro) ||
    cleanStr(raw.st_complemento_pdes) ||
    cleanStr(raw.st_descricao_des) ||
    '';

  if (rawParcelas.length > 0) {
    const mappedItems: DespesaItem[] = rawParcelas.map((parc: any, pIdx: number) => {
      const parcelId = parc.id_parcela_pdes ? String(parc.id_parcela_pdes) : undefined;
      const parcInfo = extractParcelaInfo(parc, raw, pIdx, rawParcelas.length);
      const id = parcelId ? `p_${parcelId}` : `d_${masterDespesaId || indexOffset}_p_${pIdx}`;

      const valor = parseSafeNumber(parc.vl_valor_pdes || parc.vl_liquido_pdes || parc.vl_total_pdes || raw.vl_valor_pdes || raw.vl_total_des || raw.valor);
      const extra = extractDespesaExtraFields(parc, raw, valor);

      const conta =
        pickValidAnalyticalAccountCode(
          parc.st_conta_cont,
          parc.ST_CONTA_CONT,
          extra.primaryApro?.contaContabil,
          parc.st_conta_plc,
          parc.ST_CONTA_PLC,
          parc.st_codigoconta_plc,
          parc.ST_CODIGOCONTA_PLC,
          masterConta
        ) || '';
      const descConta = cleanStr(parc.st_descricao_cont) || extra.primaryApro?.descricaoConta || masterDescConta;
      const fornecedor = cleanStr(parc.st_nome_con) || cleanStr(parc.st_nome_fav) || cleanStr(parc.st_nomerecebedor_fav) || cleanStr(parc.st_favorecido_fav) || masterFornecedor;
      const formaPag = String(parc.id_forma_pag ?? parc.id_formapagamento_fpg ?? masterFormaPag);

      const venc = normalizeSuperlogicaDateToIso(parc.dt_vencimento_pdes || parc.dt_vencimento || raw.dt_vencimento_pdes || raw.dt_vencimento_des) || new Date().toISOString().split('T')[0];
      const dataDesp = normalizeSuperlogicaDateToIso(parc.dt_despesa_des || parc.dt_emissao_pdes || raw.dt_despesa_des || raw.dt_vencimento_pdes);
      const dataLiq = normalizeSuperlogicaDateToIso(parc.dt_liquidacao_pdes || parc.dt_liquidacao_des || parc.dt_pagamento_pdes || parc.dt_baixa_pdes || raw.dt_liquidacao_pdes || raw.dt_liquidacao_des || raw.dt_pagamento_des);

      const statusText = String(parc.st_status_pdes || parc.st_status || raw.st_status_des || raw.st_status || '').toLowerCase();
      const isStatusLiquidado = statusText.includes('liquid') || statusText.includes('pag') || statusText.includes('quit') || statusText.includes('baix') || statusText === '1' || statusText === 'paga' || statusText === 'liquidada';

      const isLiquidada = parc.fl_liquidado_pdes === '1' || parc.fl_liquidado_pdes === 1 ||
                          parc.fl_liquidado === '1' || parc.fl_liquidado === 1 ||
                          parc.fl_pago_pdes === '1' || parc.fl_pago_pdes === 1 ||
                          parc.fl_liquidada_pdes === '1' || parc.fl_liquidada === '1' ||
                          raw.fl_liquidado_pdes === '1' || raw.fl_liquidado_pdes === 1 ||
                          raw.fl_liquidado_des === '1' || raw.fl_liquidado_des === 1 ||
                          raw.fl_liquidado === '1' || raw.fl_liquidado === 1 ||
                          raw.fl_pago_des === '1' || raw.fl_pago_des === 1 ||
                          isStatusLiquidado ||
                          (!!dataLiq && dataLiq !== '0000-00-00' && dataLiq !== '');

      // Preserva o complemento exatamente como registrado na apropriação (não injeta "1 de 2" no complemento)
      const compl =
        extra.primaryApro?.complemento ||
        cleanStr(parc.st_complemento_apro) ||
        cleanStr(parc.st_complemento_pdes) ||
        cleanStr(parc.st_descricao_des) ||
        masterCompl;

      return {
        id,
        idDespesa: masterDespesaId || parcelId || id,
        idParcela: parcelId || id,
        idCondominio: String(raw.id_condominio_cond || idCondominio),
        fornecedor,
        idContato: extra.idContato,
        cpfCnpjFornecedor: extra.cpfCnpjFornecedor,
        nomeRecebedor: extra.nomeRecebedor,
        contaContabil: conta,
        descricaoConta: descConta,
        complemento: compl,
        valor,
        valorOriginal: extra.valorOriginal,
        valorDesconto: extra.valorDesconto,
        valorJuros: extra.valorJuros,
        valorMulta: extra.valorMulta,
        valorTotalEspeciais: extra.valorTotalEspeciais,
        valorTributo: extra.valorTributo,
        valorTributoMulta: extra.valorTributoMulta,
        valorTributoEncargos: extra.valorTributoEncargos,
        valorOutrasEntidades: extra.valorOutrasEntidades,
        codigoReceita: extra.codigoReceita,
        periodoTributo: extra.periodoTributo,
        numeroRefTributo: extra.numeroRefTributo,
        vencimento: venc,
        dataDespesa: dataDesp,
        dataGeracao: extra.dataGeracao,
        criadoPorSuperlogica: extra.criadoPorSuperlogica,
        dataAlteracao: extra.dataAlteracao,
        dataPrevisaoCredito: extra.dataPrevisaoCredito,
        numParcela: parcInfo.numParcela,
        parcelaAtual: parcInfo.parcelaAtual,
        totalParcelas: parcInfo.totalParcelas,
        formaPagamento: formaPag,
        formaPagamentoNome: getFormaPagamentoNome(formaPag),
        liquidada: isLiquidada,
        dataLiquidacao: dataLiq,
        recorrente: tipoRec,
        flRecorrente: flRec,
        tipoDocumento: extra.tipoDocumento,
        tipoDocumentoNome: extra.tipoDocumentoNome,
        numeroDocumento: cleanStr(parc.st_documento_des) || cleanStr(parc.st_notafiscal_des) || cleanStr(parc.st_numdocumento_pdes) || masterDoc,
        serieNota: extra.serieNota,
        grupoSaldo: cleanStr(parc.st_nomegruposaldo_gs) || extra.primaryApro?.grupoSaldo || masterGrupo,
        idGrupoSaldo: cleanStr(parc.id_gruposaldo_gs) || extra.primaryApro?.idGrupoSaldo || masterIdGrupo,
        idContaBancaria: extra.idContaBancaria,
        nomeBanco: extra.nomeBanco,
        agencia: extra.agencia,
        contaBancaria: extra.contaBancaria,
        descricaoContaBancaria: extra.descricaoContaBancaria,
        codigoBarras: extra.codigoBarras,
        chavePix: extra.chavePix,
        idCheque: extra.idCheque,
        idBordero: extra.idBordero,
        codigoAutenticacao: extra.codigoAutenticacao,
        remessaStatus: extra.remessaStatus,
        mensagemRetorno: extra.mensagemRetorno,
        observacoes: extra.observacoes,
        observacoesInternas: extra.observacoesInternas,
        anotacao: extra.anotacao,
        idClassificacaoTributaria: extra.idClassificacaoTributaria,
        classificacaoTributaria: extra.classificacaoTributaria,
        idServicoPrestado: extra.idServicoPrestado,
        servicoPrestado: extra.servicoPrestado,
        idNaturezaRendimento: extra.idNaturezaRendimento,
        naturezaRendimento: extra.naturezaRendimento,
        competenciaReinf: extra.competenciaReinf,
        reterImposto: extra.reterImposto,
        idOrigemRetencao: extra.idOrigemRetencao,
        idImpostoRetencao: extra.idImpostoRetencao,
        valorTotalNf: extra.valorTotalNf,
        valorRetido: extra.valorRetido,
        valorMaoDeObra: extra.valorMaoDeObra,
        valorMaterial: extra.valorMaterial,
        valorSubempreitada: extra.valorSubempreitada,
        consumoMatricula: extra.consumoMatricula,
        unidadeConsumo: extra.unidadeConsumo,
        diasConsumo: extra.diasConsumo,
        totalConsumo: extra.totalConsumo,
        codigoInstalacao: extra.codigoInstalacao,
        apropriacoes: extra.apropriacoes,
        documentosPendentes: extra.documentosPendentes,
        arquivos: extra.arquivos,
        raw: { ...raw, ...parc },
      };
    });

    if (mappedItems.length > 1) {
      const parcelasResumo = buildParcelasResumoList(mappedItems);
      const totalDespesa = roundMoney(
        parcelasResumo.reduce((acc, p) => acc + (p.valorOriginal ?? p.valor), 0)
      );
      return mappedItems.map((it) => ({
        ...it,
        valorTotalDespesa: totalDespesa,
        parcelas: parcelasResumo,
      }));
    }

    return mappedItems;
  }

  // Single expense item (flat row returned by GET /despesas/index)
  const parcelId = raw.id_parcela_pdes ? String(raw.id_parcela_pdes) : undefined;
  const parcInfo = extractParcelaInfo(raw, raw);
  const id = parcelId ? `p_${parcelId}` : (masterDespesaId ? `d_${masterDespesaId}_${parcInfo.numParcela || indexOffset}` : `item_${indexOffset}`);

  const venc = normalizeSuperlogicaDateToIso(raw.dt_vencimento_pdes || raw.dt_vencimento_des) || new Date().toISOString().split('T')[0];
  const dataDesp = normalizeSuperlogicaDateToIso(raw.dt_despesa_des || raw.dt_vencimento_pdes || raw.dt_vencimento_des);
  const dataLiq = normalizeSuperlogicaDateToIso(raw.dt_liquidacao_pdes || raw.dt_liquidacao_des || raw.dt_pagamento_pdes || raw.dt_baixa_pdes || raw.dt_pagamento_des);

  const statusText = String(raw.st_status_pdes || raw.st_status_des || raw.st_status || '').toLowerCase();
  const isStatusLiquidado = statusText.includes('liquid') || statusText.includes('pag') || statusText.includes('quit') || statusText.includes('baix') || statusText === '1' || statusText === 'paga' || statusText === 'liquidada';

  const isLiquidada = raw.fl_liquidado_pdes === '1' || raw.fl_liquidado_pdes === 1 ||
                      raw.fl_liquidado_des === '1' || raw.fl_liquidado_des === 1 ||
                      raw.fl_liquidado === '1' || raw.fl_liquidado === 1 ||
                      raw.fl_pago_pdes === '1' || raw.fl_pago_pdes === 1 ||
                      raw.fl_pago_des === '1' || raw.fl_pago_des === 1 ||
                      isStatusLiquidado ||
                      (!!dataLiq && dataLiq !== '0000-00-00' && dataLiq !== '');

  const valor = parseSafeNumber(raw.vl_valor_pdes || raw.vl_total_des || raw.valor || raw.vl_valor_des);
  const rawTotalDespesa = parseSafeNumber(raw.vl_total_des || raw.vl_despesa_des);
  const extra = extractDespesaExtraFields(raw, raw, valor);

  return [{
    id,
    idDespesa: masterDespesaId || parcelId || id,
    idParcela: parcelId || id,
    idCondominio: String(raw.id_condominio_cond || idCondominio),
    fornecedor: masterFornecedor,
    idContato: extra.idContato,
    cpfCnpjFornecedor: extra.cpfCnpjFornecedor,
    nomeRecebedor: extra.nomeRecebedor,
    contaContabil: pickValidAnalyticalAccountCode(extra.primaryApro?.contaContabil, masterConta) || '',
    descricaoConta: extra.primaryApro?.descricaoConta || masterDescConta,
    complemento: extra.primaryApro?.complemento || masterCompl,
    valor,
    valorOriginal: extra.valorOriginal,
    valorTotalDespesa: rawTotalDespesa > valor + 0.01 ? rawTotalDespesa : undefined,
    valorDesconto: extra.valorDesconto,
    valorJuros: extra.valorJuros,
    valorMulta: extra.valorMulta,
    valorTotalEspeciais: extra.valorTotalEspeciais,
    valorTributo: extra.valorTributo,
    valorTributoMulta: extra.valorTributoMulta,
    valorTributoEncargos: extra.valorTributoEncargos,
    valorOutrasEntidades: extra.valorOutrasEntidades,
    codigoReceita: extra.codigoReceita,
    periodoTributo: extra.periodoTributo,
    numeroRefTributo: extra.numeroRefTributo,
    vencimento: venc,
    dataDespesa: dataDesp,
    dataGeracao: extra.dataGeracao,
    criadoPorSuperlogica: extra.criadoPorSuperlogica,
    dataAlteracao: extra.dataAlteracao,
    dataPrevisaoCredito: extra.dataPrevisaoCredito,
    numParcela: parcInfo.numParcela,
    parcelaAtual: parcInfo.parcelaAtual,
    totalParcelas: parcInfo.totalParcelas,
    formaPagamento: masterFormaPag,
    formaPagamentoNome: getFormaPagamentoNome(masterFormaPag),
    liquidada: isLiquidada,
    dataLiquidacao: dataLiq,
    recorrente: tipoRec,
    flRecorrente: flRec,
    tipoDocumento: extra.tipoDocumento,
    tipoDocumentoNome: extra.tipoDocumentoNome,
    numeroDocumento: masterDoc,
    serieNota: extra.serieNota,
    grupoSaldo: extra.primaryApro?.grupoSaldo || masterGrupo,
    idGrupoSaldo: extra.primaryApro?.idGrupoSaldo || masterIdGrupo,
    idContaBancaria: extra.idContaBancaria,
    nomeBanco: extra.nomeBanco,
    agencia: extra.agencia,
    contaBancaria: extra.contaBancaria,
    descricaoContaBancaria: extra.descricaoContaBancaria,
    codigoBarras: extra.codigoBarras,
    chavePix: extra.chavePix,
    idCheque: extra.idCheque,
    idBordero: extra.idBordero,
    codigoAutenticacao: extra.codigoAutenticacao,
    remessaStatus: extra.remessaStatus,
    mensagemRetorno: extra.mensagemRetorno,
    observacoes: extra.observacoes,
    observacoesInternas: extra.observacoesInternas,
    anotacao: extra.anotacao,
    idClassificacaoTributaria: extra.idClassificacaoTributaria,
    classificacaoTributaria: extra.classificacaoTributaria,
    idServicoPrestado: extra.idServicoPrestado,
    servicoPrestado: extra.servicoPrestado,
    idNaturezaRendimento: extra.idNaturezaRendimento,
    naturezaRendimento: extra.naturezaRendimento,
    competenciaReinf: extra.competenciaReinf,
    reterImposto: extra.reterImposto,
    idOrigemRetencao: extra.idOrigemRetencao,
    idImpostoRetencao: extra.idImpostoRetencao,
    valorTotalNf: extra.valorTotalNf,
    valorRetido: extra.valorRetido,
    valorMaoDeObra: extra.valorMaoDeObra,
    valorMaterial: extra.valorMaterial,
    valorSubempreitada: extra.valorSubempreitada,
    consumoMatricula: extra.consumoMatricula,
    unidadeConsumo: extra.unidadeConsumo,
    diasConsumo: extra.diasConsumo,
    totalConsumo: extra.totalConsumo,
    codigoInstalacao: extra.codigoInstalacao,
    apropriacoes: extra.apropriacoes,
    documentosPendentes: extra.documentosPendentes,
    arquivos: extra.arquivos,
    raw,
  }];
}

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

function resolveDominantGrupoSaldo(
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
async function syncLinkedRetencoesGrupoSaldo(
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

function mapTipoRecorrenciaToFlRec(
  tipo?: TipoRecorrencia,
  fallback?: string | number,
  isEdit = true
): string {
  if (tipo === 'recorrente_fixa') return '1';
  if (tipo === 'recorrente_variavel') return '2';
  if (tipo === 'extraordinaria') return '0';
  if (tipo === 'sindico') return '3';
  if (tipo === 'avulsa') return isEdit ? '0' : '-1';
  if (fallback !== undefined && fallback !== null && String(fallback).trim() !== '') {
    const fb = String(fallback).trim();
    if (isEdit && fb === '-1') return '0';
    return fb;
  }
  return isEdit ? '0' : '-1';
}

function parseSuperlogicaWriteError(status: number, data: any): string | null {
  if (status >= 400) {
    const errMsg = Array.isArray(data)
      ? data.find((d: any) => d?.msg || d?.error)?.msg || data.find((d: any) => d?.error)?.error
      : data?.msg || data?.error;
    return errMsg || `Erro HTTP ${status}`;
  }
  if (Array.isArray(data)) {
    const errorItem = data.find(
      (item: any) =>
        item &&
        item.status &&
        (String(item.status).startsWith('4') || String(item.status).startsWith('5'))
    );
    if (errorItem) {
      return errorItem.msg || errorItem.error || `Superlógica [${errorItem.status}]`;
    }
  } else if (
    data &&
    data.status &&
    (String(data.status).startsWith('4') || String(data.status).startsWith('5'))
  ) {
    return data?.msg || data?.error || `Superlógica [${data.status}]`;
  }
  return null;
}

function isPositiveNumericId(val?: string | number | null): boolean {
  if (val === undefined || val === null) return false;
  const s = String(val).trim();
  return /^\d+$/.test(s) && Number(s) > 0;
}

function suppliersMatchStrictly(expected?: string, actual?: string): boolean {
  const normExp = normalizeSearchText(expected || '').replace(/\s+/g, ' ').trim();
  const normAct = normalizeSearchText(actual || '').replace(/\s+/g, ' ').trim();
  if (!normExp || !normAct) return false;
  if (normExp === normAct) return true;
  if (normExp.length >= 3 && normAct.includes(normExp)) return true;
  if (normAct.length >= 3 && normExp.includes(normAct)) return true;
  const expTokens = normExp.split(' ').filter((t) => t.length >= 3);
  const actTokens = normAct.split(' ').filter((t) => t.length >= 3);
  if (expTokens.length > 0 && actTokens.length > 0 && expTokens[0] === actTokens[0]) {
    return true;
  }
  return false;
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

async function applyDespesaRecorrenciaOnApi(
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
          extraDatesIso: (despesa.retencoes || []).map((r) => r.vencimento).filter(Boolean),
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
      void import('./lembretesService')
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
  // If YYYY-MM-DD -> MM/DD/YYYY
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [y, m, d] = trimmed.split('-');
    return `${m}/${d}/${y}`;
  }
  // If DD/MM/YYYY with day > 12 -> MM/DD/YYYY
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(trimmed)) {
    const [p1, p2, y] = trimmed.split('/');
    if (parseInt(p1, 10) > 12) {
      return `${p2}/${p1}/${y}`;
    }
  }
  return trimmed;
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

const ORDEM_GRUPOS_SALDO: GrupoSaldoRelatorio[] = ['ordinario', 'extraordinario', 'fundo_reserva'];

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

// ============================================================================
// RELATÓRIO DE SALDOS ATUAIS (RESUMO FINANCEIRO — PADRÃO W016B)
// Consulta real na API Superlógica:
//  1) Último fechamento contábil do condomínio (condominios/get?comDataFechamento=1)
//  2) Relatório nativo W016B (relatorios/id/016B) + W015A Resumo Financeiro
//  3) Extrato bancário por conta (contabancos/index + caixa?semSaldoInicial=0)
//  4) Movimentações liquidadas por Grupo de Saldo (cobranca/index + despesas)
//     para apuração de previsão de saldos atuais (último fechamento -> hoje).
// ============================================================================
export interface FetchSaldosAtuaisOptions {
  condominio: CondominioItem;
  modo: 'periodo_fechado' | 'previsao_atual';
  dataInicioIso?: string;
  dataFimIso?: string;
  dataAlvoIso?: string; // usado em previsao_atual (padrão: hoje)
  signal?: AbortSignal;
  onProgress?: (msg: string) => void;
}

export async function fetchSaldosAtuaisCondominio(
  accessToken: string,
  options: FetchSaldosAtuaisOptions
): Promise<SaldosAtuaisResultado> {
  const { condominio, modo, signal, onProgress } = options;
  const idCond = String(condominio.id || '').trim();
  const baseUrl = getEdgeFunctionUrl();

  const pad2 = (n: number) => String(n).padStart(2, '0');
  const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
  const toIso = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const isoToBr = (iso: string) => {
    const [y, m, d] = String(iso || '').split('-');
    return y && m && d ? `${d}/${m}/${y}` : iso;
  };
  const isoToUs = (iso: string) => {
    const [y, m, d] = String(iso || '').split('-');
    return y && m && d ? `${m}/${d}/${y}` : iso;
  };
  const addDaysIso = (iso: string, days: number): string => {
    const [y, m, d] = iso.split('-').map(Number);
    const dt = new Date(y, (m || 1) - 1, (d || 1) + days);
    return toIso(dt);
  };
  const normTxt = (t: any) =>
    String(t || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();

  const parseNum = (v: any): number => {
    if (v === null || v === undefined || v === '') return 0;
    if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
    let s = String(v).replace(/R\$/gi, '').replace(/\u00a0/g, ' ').trim();
    if (!s) return 0;
    const isParenNeg = /^\(.*\)$/.test(s);
    if (isParenNeg) s = s.slice(1, -1).trim();
    const isTrailingNeg = s.endsWith('-');
    if (isTrailingNeg) s = s.slice(0, -1).trim();
    const clean = s.replace(/\s+/g, '');
    let num = 0;
    if (clean.includes(',') && clean.includes('.')) {
      num =
        clean.lastIndexOf(',') > clean.lastIndexOf('.')
          ? parseFloat(clean.replace(/\./g, '').replace(',', '.'))
          : parseFloat(clean.replace(/,/g, ''));
    } else if (clean.includes(',')) {
      num = parseFloat(clean.replace(',', '.'));
    } else {
      num = parseFloat(clean.replace(/[^0-9.-]/g, ''));
    }
    if (!Number.isFinite(num)) return 0;
    return isParenNeg || isTrailingNeg ? -Math.abs(num) : num;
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
      if (a > 12) return `${y}-${pad2(b)}-${pad2(a)}`;
      if (b > 12) return `${y}-${pad2(a)}-${pad2(b)}`;
      return `${y}-${pad2(a)}-${pad2(b)}`;
    }
    return null;
  };

  const extractArr = (data: any): any[] => {
    if (!data) return [];
    if (Array.isArray(data)) return data;
    if (Array.isArray(data.data)) return data.data;
    if (Array.isArray(data.itens)) return data.itens;
    if (Array.isArray(data.cobrancas)) return data.cobrancas;
    if (Array.isArray(data.despesas)) return data.despesas;
    if (typeof data === 'object') {
      const vals = Object.values(data).filter((v) => v && typeof v === 'object' && !Array.isArray(v));
      if (vals.length > 0 && !data.status && !data.error) return vals;
    }
    return [];
  };

  const sumContas = (contas: SaldoContaBancariaLinha[]) => ({
    saldoAnterior: round2(contas.reduce((a, c) => a + c.saldoAnterior, 0)),
    creditos: round2(contas.reduce((a, c) => a + c.creditos, 0)),
    debitos: round2(contas.reduce((a, c) => a + Math.abs(c.debitos), 0)),
    saldoFinal: round2(contas.reduce((a, c) => a + c.saldoFinal, 0)),
  });

  const sumGrupos = (grupos: SaldoGrupoLinha[]) => ({
    saldoAnterior: round2(grupos.reduce((a, g) => a + g.saldoAnterior, 0)),
    creditos: round2(grupos.reduce((a, g) => a + g.creditos, 0)),
    debitos: round2(grupos.reduce((a, g) => a + Math.abs(g.debitos), 0)),
    saldoFinal: round2(grupos.reduce((a, g) => a + g.saldoFinal, 0)),
  });

  const normalizeGrupoMeta = (rawName: string, rawId?: string): { id: string; nome: string } | null => {
    const id = String(rawId || '').trim();
    const s = normTxt(rawName);
    if (id === '2' || s === 'extraordinario' || s.includes('extraordinari') || s.includes('taxa extra')) {
      return { id: '2', nome: 'Extraordinário' };
    }
    if (id === '3' || s.includes('fundo de reserva') || s.includes('fundo reserva')) {
      return { id: '3', nome: 'Fundo de Reserva' };
    }
    if (id === '1' || s === 'ordinario' || (!s.includes('extraordinari') && s.includes('ordinari'))) {
      return { id: '1', nome: 'Ordinário' };
    }
    return null;
  };

  const fetchRaw = async (
    url: string
  ): Promise<{ ok: boolean; status: number; contentType: string; text: string; json: any }> => {
    if (signal?.aborted) throw new DOMException('Consulta cancelada.', 'AbortError');
    const res = await fetch(url, {
      method: 'GET',
      headers: getSuperlogicaHeaders(accessToken),
      signal,
    });
    const contentType = res.headers.get('content-type') || '';
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { ok: res.ok, status: res.status, contentType, text, json };
  };

  const parseResumoFromHtml = (
    html: string
  ): { contas: SaldoContaBancariaLinha[]; grupos: SaldoGrupoLinha[] } => {
    const contas: SaldoContaBancariaLinha[] = [];
    const grupos: SaldoGrupoLinha[] = [];
    if (!html || typeof DOMParser === 'undefined') return { contas, grupos };
    try {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const tables = Array.from(doc.querySelectorAll('table'));
      for (const table of tables) {
        const trs = Array.from(table.querySelectorAll('tr'));
        let mode: 'none' | 'contas' | 'grupos' = 'none';
        for (const tr of trs) {
          const cells = Array.from(tr.querySelectorAll('th, td')).map((el) =>
            (el.textContent || '').replace(/\s+/g, ' ').trim()
          );
          if (cells.length < 4) continue;
          const c0 = normTxt(cells[0]);
          const rowJoined = normTxt(cells.join(' '));
          if (rowJoined.includes('saldo ant') && (rowJoined.includes('creditos') || rowJoined.includes('debitos'))) {
            if (c0.includes('grupo')) mode = 'grupos';
            else if (c0.includes('conta')) mode = 'contas';
            continue;
          }
          if (c0 === 'saldo final' || c0 === 'total' || c0.startsWith('total ')) {
            mode = 'none';
            continue;
          }
          if (mode === 'none') continue;
          const nums = cells.slice(1).map((c) => parseNum(c));
          if (nums.length >= 4) {
            const saldoAnterior = round2(nums[0]);
            const creditos = round2(Math.abs(nums[1]));
            const debitos = round2(Math.abs(nums[2]));
            const saldoFinal = round2(nums[3]);
            if (mode === 'contas') {
              contas.push({ nome: cells[0], saldoAnterior, creditos, debitos, saldoFinal });
            } else {
              const gm = normalizeGrupoMeta(cells[0]);
              grupos.push({
                idGrupo: gm?.id || String(grupos.length + 1),
                nome: gm?.nome || cells[0],
                saldoAnterior,
                creditos,
                debitos,
                saldoFinal,
              });
            }
          }
        }
      }
    } catch {
      // ignore HTML parse errors
    }
    return { contas, grupos };
  };

  const parseResumoFromJson = (
    payload: any
  ): { contas: SaldoContaBancariaLinha[]; grupos: SaldoGrupoLinha[] } => {
    const contas: SaldoContaBancariaLinha[] = [];
    const grupos: SaldoGrupoLinha[] = [];
    if (!payload || typeof payload !== 'object') return { contas, grupos };

    const seenContas = new Set<string>();
    const seenGrupos = new Set<string>();

    const extractRowNumbers = (obj: any) => {
      const saldoAnt = parseNum(
        obj.vl_saldoanterior ??
          obj.vl_saldo_anterior ??
          obj.saldo_anterior ??
          obj.saldoAnterior ??
          obj.saldo_ant ??
          obj.VL_SALDOANTERIOR ??
          obj.VL_SALDO_ANTERIOR ??
          obj.saldoInicial ??
          obj.saldo_inicial ??
          0
      );
      const creditos = Math.abs(
        parseNum(
          obj.vl_creditos ??
            obj.vl_credito ??
            obj.creditos ??
            obj.credito ??
            obj.VL_CREDITOS ??
            obj.VL_CREDITO ??
            obj.receitas ??
            obj.vl_receitas ??
            obj.entradas ??
            0
        )
      );
      const debitos = Math.abs(
        parseNum(
          obj.vl_debitos ??
            obj.vl_debito ??
            obj.debitos ??
            obj.debito ??
            obj.VL_DEBITOS ??
            obj.VL_DEBITO ??
            obj.despesas ??
            obj.vl_despesas ??
            obj.saidas ??
            0
        )
      );
      const rawFinal =
        obj.vl_saldofinal ??
        obj.vl_saldo_final ??
        obj.saldo_final ??
        obj.saldoFinal ??
        obj.VL_SALDOFINAL ??
        obj.VL_SALDO_FINAL ??
        obj.saldo ??
        obj.vl_saldo;
      const saldoFinal =
        rawFinal !== undefined && rawFinal !== null && String(rawFinal).trim() !== ''
          ? parseNum(rawFinal)
          : round2(saldoAnt + creditos - debitos);

      const hasNumericKey = [
        'vl_saldoanterior', 'vl_saldo_anterior', 'saldo_anterior', 'saldoAnterior', 'saldo_ant',
        'VL_SALDOANTERIOR', 'VL_SALDO_ANTERIOR', 'vl_saldofinal', 'vl_saldo_final', 'saldo_final',
        'saldoFinal', 'VL_SALDOFINAL', 'VL_SALDO_FINAL', 'vl_creditos', 'creditos', 'vl_debitos', 'debitos',
      ].some((k) => obj[k] !== undefined && obj[k] !== null && String(obj[k]).trim() !== '');

      return {
        hasNumericKey,
        saldoAnterior: round2(saldoAnt),
        creditos: round2(creditos),
        debitos: round2(debitos),
        saldoFinal: round2(saldoFinal),
      };
    };

    const visit = (node: any, parentKey = '', depth = 0) => {
      if (!node || depth > 7) return;
      if (typeof node === 'string') {
        if (node.includes('<table') || node.includes('<tr')) {
          const parsedHtml = parseResumoFromHtml(node);
          parsedHtml.contas.forEach((c) => {
            const k = normTxt(c.nome);
            if (!seenContas.has(k)) {
              seenContas.add(k);
              contas.push(c);
            }
          });
          parsedHtml.grupos.forEach((g) => {
            const k = normTxt(g.nome);
            if (!seenGrupos.has(k)) {
              seenGrupos.add(k);
              grupos.push(g);
            }
          });
        }
        return;
      }
      if (Array.isArray(node)) {
        for (const item of node) visit(item, parentKey, depth + 1);
        return;
      }
      if (typeof node !== 'object') return;

      const pKeyNorm = normTxt(parentKey);
      const label = String(
        node.st_nomegruposaldo_gs ??
          node.ST_NOMEGRUPOSALDO_GS ??
          node.st_grupo_saldo ??
          node.grupo_saldo ??
          node.st_descricao_cb ??
          node.ST_DESCRICAO_CB ??
          node.st_nome_cb ??
          node.st_conta_cb ??
          node.conta ??
          node.descricao ??
          node.nome ??
          node.st_descricao ??
          ''
      ).trim();

      const nums = extractRowNumbers(node);
      const isTotalRow = /^(saldo final|total|subtotal)$/i.test(normTxt(label));

      if (label && nums.hasNumericKey && !isTotalRow) {
        const gm = normalizeGrupoMeta(
          label,
          String(node.id_gruposaldo_gs ?? node.ID_GRUPOSALDO_GS ?? '')
        );
        const isGrupoContext =
          Boolean(node.id_gruposaldo_gs || node.ID_GRUPOSALDO_GS || node.st_nomegruposaldo_gs) ||
          pKeyNorm.includes('grupo') ||
          Boolean(gm && !pKeyNorm.includes('conta') && !node.id_contabanco_cb);

        if (isGrupoContext && gm) {
          if (!seenGrupos.has(gm.id)) {
            seenGrupos.add(gm.id);
            grupos.push({
              idGrupo: gm.id,
              nome: gm.nome,
              saldoAnterior: nums.saldoAnterior,
              creditos: nums.creditos,
              debitos: nums.debitos,
              saldoFinal: nums.saldoFinal,
            });
          }
        } else if (
          node.id_contabanco_cb ||
          node.ID_CONTABANCO_CB ||
          node.st_descricao_cb ||
          pKeyNorm.includes('conta') ||
          pKeyNorm.includes('banco')
        ) {
          const k = normTxt(label);
          if (!seenContas.has(k)) {
            seenContas.add(k);
            contas.push({
              idConta: String(node.id_contabanco_cb ?? node.ID_CONTABANCO_CB ?? '').trim() || undefined,
              nome: label,
              saldoAnterior: nums.saldoAnterior,
              creditos: nums.creditos,
              debitos: nums.debitos,
              saldoFinal: nums.saldoFinal,
            });
          }
        }
      }

      for (const [k, v] of Object.entries(node)) {
        if (v && (typeof v === 'object' || (typeof v === 'string' && v.includes('<table')))) {
          visit(v, k, depth + 1);
        }
      }
    };

    visit(payload, '', 0);
    grupos.sort((a, b) => Number(a.idGrupo || 99) - Number(b.idGrupo || 99));
    return { contas, grupos };
  };

  const fontesConsultadas: SaldosAtuaisTentativaDiagnostico[] = [];

  const parseResumoFromPdfBytes = async (
    pdfBytes: Uint8Array
  ): Promise<{ contas: SaldoContaBancariaLinha[]; grupos: SaldoGrupoLinha[]; sampleLines: string[] }> => {
    const contas: SaldoContaBancariaLinha[] = [];
    const grupos: SaldoGrupoLinha[] = [];
    const sampleLines: string[] = [];
    if (!pdfBytes || pdfBytes.length < 32) return { contas, grupos, sampleLines };

    try {
      const pdfjsLib = await import('pdfjs-dist');
      if (typeof window !== 'undefined' && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
        pdfjsLib.GlobalWorkerOptions.workerSrc = `${import.meta.env.BASE_URL}pdf.worker.min.mjs`;
      }

      const loadingTask = pdfjsLib.getDocument({ data: pdfBytes.slice() });
      const pdf = await loadingTask.promise;

      const allLines: string[] = [];
      for (let p = 1; p <= pdf.numPages; p++) {
        const page = await pdf.getPage(p);
        const textContent = await page.getTextContent();

        type Token = { x: number; y: number; text: string };
        const rowsByY: Array<{ y: number; tokens: Token[] }> = [];

        for (const item of textContent.items as any[]) {
          const str = String(item?.str || '').trim();
          if (!str) continue;
          const x = Number(item?.transform?.[4] ?? 0);
          const y = Number(item?.transform?.[5] ?? 0);

          let row = rowsByY.find((r) => Math.abs(r.y - y) <= 3.5);
          if (!row) {
            row = { y, tokens: [] };
            rowsByY.push(row);
          }
          row.tokens.push({ x, y, text: str });
        }

        rowsByY.sort((a, b) => b.y - a.y);
        for (const r of rowsByY) {
          r.tokens.sort((a, b) => a.x - b.x);
          const line = r.tokens.map((t) => t.text).join(' ').replace(/\s+/g, ' ').trim();
          if (line) allLines.push(line);
        }
      }

      for (const l of allLines.slice(0, 20)) sampleLines.push(l);
      if (allLines.length > 20) {
        for (const l of allLines.slice(-20)) sampleLines.push(l);
      }

      // Regex para capturar 4 colunas numéricas BR no final da linha:
      // ex: "Conta Principal 2.714,17 194.075,20 185.857,39 10.931,98"
      // ou  "Extraordinário (130.853,17) 38.347,32 60.716,29 (153.222,14)"
      const NUM_TOKEN = '\\(?-?\\d{1,3}(?:\\.\\d{3})*,\\d{2}\\)?';
      const FOUR_COL_RE = new RegExp(
        `^(.+?)\\s+(${NUM_TOKEN})\\s+(${NUM_TOKEN})\\s+(${NUM_TOKEN})\\s+(${NUM_TOKEN})$`
      );

      let mode: 'none' | 'contas' | 'grupos' = 'none';
      const seenContas = new Set<string>();
      const seenGrupos = new Set<string>();

      for (const line of allLines) {
        const nl = normTxt(line);
        if (nl.includes('saldo ant') && (nl.includes('creditos') || nl.includes('debitos'))) {
          if (
            nl.includes('grupos de saldo') ||
            nl.includes('grupo de saldo') ||
            nl.startsWith('grupos ') ||
            nl.startsWith('grupo ')
          ) {
            mode = 'grupos';
          } else if (nl.startsWith('conta') || nl.includes('conta saldo')) {
            mode = 'contas';
          }
          continue;
        }

        if (mode === 'none') continue;

        const m = line.match(FOUR_COL_RE);
        if (!m) {
          if (
            nl.startsWith('(*)') ||
            nl.includes('inclui transferencia') ||
            nl.startsWith('ebac -') ||
            nl.startsWith('www.') ||
            /^\d+\s+de\s+\d+$/.test(nl)
          ) {
            mode = 'none';
          } else if (
            !/\d{1,3},\d{2}/.test(line) &&
            line.length <= 60 &&
            !nl.startsWith('emitido em') &&
            !nl.startsWith('resumo financeiro') &&
            !nl.startsWith('de ')
          ) {
            if (mode === 'contas' && contas.length > 0) {
              contas[contas.length - 1].nome = `${contas[contas.length - 1].nome} ${line.trim()}`
                .replace(/\s+/g, ' ')
                .trim();
            } else if (mode === 'grupos' && grupos.length > 0) {
              grupos[grupos.length - 1].nome = `${grupos[grupos.length - 1].nome} ${line.trim()}`
                .replace(/\s+/g, ' ')
                .trim();
            }
          }
          continue;
        }

        const label = m[1].trim();
        const labelNorm = normTxt(label);
        if (labelNorm === 'saldo final' || labelNorm === 'total' || labelNorm.startsWith('total ')) {
          mode = 'none';
          continue;
        }

        const saldoAnterior = round2(parseNum(m[2]));
        const creditos = round2(Math.abs(parseNum(m[3])));
        const debitos = round2(Math.abs(parseNum(m[4])));
        const saldoFinal = round2(parseNum(m[5]));

        if (mode === 'contas') {
          if (!seenContas.has(labelNorm)) {
            seenContas.add(labelNorm);
            contas.push({ nome: label, saldoAnterior, creditos, debitos, saldoFinal });
          }
        } else if (mode === 'grupos') {
          const gm = normalizeGrupoMeta(label);
          const key = gm?.id || labelNorm;
          if (!seenGrupos.has(key)) {
            seenGrupos.add(key);
            grupos.push({
              idGrupo: gm?.id || String(grupos.length + 1),
              nome: gm?.nome || label,
              saldoAnterior,
              creditos,
              debitos,
              saldoFinal,
            });
          }
        }
      }

      grupos.sort((a, b) => Number(a.idGrupo || 99) - Number(b.idGrupo || 99));
      await loadingTask.destroy();
    } catch (err: any) {
      sampleLines.push(`PDF parse error: ${err?.message || String(err)}`);
    }

    return { contas, grupos, sampleLines };
  };

  const extractImpressaoInfo = (
    payload: any,
    rawText: string
  ): { idImpressao: string; linkExterno: string } => {
    let idImpressao = '';
    let linkExterno = '';

    const visit = (node: any, depth = 0) => {
      if (!node || depth > 6) return;
      if (typeof node === 'string') {
        const trimmed = node.trim();
        if (!linkExterno && /^https?:\/\//i.test(trimmed)) {
          linkExterno = trimmed;
        }
        return;
      }
      if (Array.isArray(node)) {
        for (const it of node) visit(it, depth + 1);
        return;
      }
      if (typeof node !== 'object') return;

      for (const [k, v] of Object.entries(node)) {
        const kl = k.toLowerCase();
        if (
          !idImpressao &&
          (kl === 'id_impressao' ||
            kl === 'id_impressao_fimp' ||
            kl === 'idimpressao' ||
            kl === 'idfimp') &&
          v !== null &&
          v !== undefined &&
          String(v).trim() !== ''
        ) {
          idImpressao = String(v).trim();
        }
        if (
          !linkExterno &&
          (kl === 'link_externo' ||
            kl === 'st_linkexterno_fimp' ||
            kl === 'link' ||
            kl === 'url' ||
            kl === 'url_pdf' ||
            kl === 'arquivo') &&
          typeof v === 'string' &&
          /^https?:\/\//i.test(v.trim())
        ) {
          linkExterno = v.trim();
        }
        if (v && typeof v === 'object') visit(v, depth + 1);
      }
    };

    if (payload) visit(payload, 0);

    if (!linkExterno && rawText) {
      const mUrl = rawText.match(/https?:\/\/[^\s"'<>\\]+/i);
      if (mUrl) linkExterno = mUrl[0].replace(/\\+/g, '');
    }
    if (!idImpressao && rawText && /^\s*"?\d{1,12}"?\s*$/.test(rawText)) {
      idImpressao = rawText.replace(/["\s]/g, '');
    }

    return { idImpressao, linkExterno };
  };

  const downloadPdfBytesFromUrl = async (
    pdfUrl: string
  ): Promise<{ bytes: Uint8Array | null; via: string; error?: string }> => {
    // 1) Tentativa direta no navegador (funciona quando o link S3/Superlógica permite CORS)
    try {
      const directRes = await fetch(pdfUrl, { method: 'GET', signal });
      if (directRes.ok) {
        const buf = new Uint8Array(await directRes.arrayBuffer());
        if (buf.length > 32 && buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46) {
          return { bytes: buf, via: 'direct' };
        }
      }
    } catch {
      // Provável restrição CORS -> cai para o proxy autenticado da Edge Function
    }

    // 2) Fallback via Edge Function (baixar_relatorio_pdf)
    try {
      const proxyRes = await fetch(`${baseUrl}?acao=baixar_relatorio_pdf`, {
        method: 'POST',
        headers: getSuperlogicaHeaders(accessToken),
        body: JSON.stringify({ acao: 'baixar_relatorio_pdf', url: pdfUrl }),
        signal,
      });
      const proxyJson = await proxyRes.json().catch(() => null);
      if (proxyRes.ok && proxyJson?.ok && typeof proxyJson?.base64 === 'string' && proxyJson.base64.length > 32) {
        const binStr = atob(proxyJson.base64);
        const bytes = new Uint8Array(binStr.length);
        for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
        return { bytes, via: 'edge_proxy' };
      }
      return {
        bytes: null,
        via: 'edge_proxy',
        error: proxyJson?.error || `HTTP ${proxyRes.status}`,
      };
    } catch (err: any) {
      return { bytes: null, via: 'edge_proxy', error: err?.message || 'Erro ao baixar PDF' };
    }
  };

  const parseDescricaoBrRange = (
    raw: string
  ): { startIso: string; endIso: string } | null => {
    const m = String(raw || '').match(
      /De\s+(\d{2})\/(\d{2})\/(\d{4})\s+at[eé]\s+(\d{2})\/(\d{2})\/(\d{4})/i
    );
    if (!m) return null;
    return {
      startIso: `${m[3]}-${m[2]}-${m[1]}`,
      endIso: `${m[6]}-${m[5]}-${m[4]}`,
    };
  };

  const extractDescricaoFimp = (payload: any): string => {
    let found = '';
    const visit = (node: any, depth = 0) => {
      if (!node || found || depth > 5) return;
      if (Array.isArray(node)) {
        for (const it of node) visit(it, depth + 1);
        return;
      }
      if (typeof node !== 'object') return;
      for (const [k, v] of Object.entries(node)) {
        const kl = k.toLowerCase();
        if (kl === 'st_descricao_fimp' && typeof v === 'string' && v.trim()) {
          found = v.trim();
          return;
        }
        if (v && typeof v === 'object') visit(v, depth + 1);
      }
    };
    visit(payload, 0);
    return found;
  };

  type NativeReportResult = SaldosAtuaisTabelaResumo & {
    pdfRange?: { startIso: string; endIso: string } | null;
  };

  const mergeNativeWithRange = (
    nativeRes: NativeReportResult | null,
    movRes: {
      contas: SaldoContaBancariaLinha[];
      grupos: SaldoGrupoLinha[];
    },
    reqStartIso: string,
    reqEndIso: string
  ): SaldosAtuaisTabelaResumo => {
    if (!nativeRes || (nativeRes.contas.length === 0 && nativeRes.gruposSaldo.length === 0)) {
      return {
        origem: 'Extrato Caixa + Cobranças/Despesas Liquidadas',
        contas: movRes.contas,
        totalContas: sumContas(movRes.contas),
        gruposSaldo: movRes.grupos,
        totalGrupos: sumGrupos(movRes.grupos),
      };
    }

    const r = nativeRes.pdfRange;
    const isExactRange = !r || (r.startIso === reqStartIso && r.endIso === reqEndIso);
    const hasNativeGrupos = nativeRes.gruposSaldo.length > 0;

    // Caso 1: W016B cobriu exatamente o período solicitado
    if (isExactRange) {
      const contasFinal =
        nativeRes.contas.length > 0
          ? nativeRes.contas.map((nc) => {
              const ncNorm = normTxt(nc.nome);
              const matched = movRes.contas.find((mc) => {
                const mcNorm = normTxt(mc.nome);
                return mcNorm === ncNorm || mcNorm.startsWith(ncNorm) || ncNorm.startsWith(mcNorm);
              });
              return matched ? { ...nc, idConta: matched.idConta, nome: matched.nome } : nc;
            })
          : movRes.contas;
      const gruposFinal = hasNativeGrupos ? nativeRes.gruposSaldo : movRes.grupos;
      return {
        origem: hasNativeGrupos
          ? nativeRes.origem
          : `${nativeRes.origem} (Contas) + Cobranças/Despesas (Grupos)`,
        contas: contasFinal,
        totalContas: sumContas(contasFinal),
        gruposSaldo: gruposFinal,
        totalGrupos: sumGrupos(gruposFinal),
      };
    }

    // Caso 2: W016B tem a mesma data inicial (ex.: 01/12 até 31/12) enquanto o usuário pediu até uma data específica (ex.: 01/12 até 01/12)
    // Aproveita o Saldo ant. oficial do W016B (100% conciliado) + movimentações estritamente filtradas até reqEndIso!
    if (r.startIso === reqStartIso) {
      const contasFinal = movRes.contas.length > 0 ? movRes.contas : nativeRes.contas;
      const movGruposById = new Map<string, SaldoGrupoLinha>();
      for (const g of movRes.grupos) movGruposById.set(g.idGrupo, g);

      const gruposFinal: SaldoGrupoLinha[] = hasNativeGrupos
        ? nativeRes.gruposSaldo.map((ng) => {
            const mg = movGruposById.get(ng.idGrupo);
            const saldoAnterior = round2(ng.saldoAnterior);
            const creditos = round2(mg?.creditos || 0);
            const debitos = round2(mg?.debitos || 0);
            return {
              idGrupo: ng.idGrupo,
              nome: ng.nome,
              saldoAnterior,
              creditos,
              debitos,
              saldoFinal: round2(saldoAnterior + creditos - debitos),
            };
          })
        : movRes.grupos;

      return {
        origem: hasNativeGrupos
          ? `${nativeRes.origem} (Saldo ant. Oficial + Movimentações até ${isoToBr(reqEndIso)})`
          : 'Extrato Caixa + Cobranças/Despesas Liquidadas',
        contas: contasFinal,
        totalContas: sumContas(contasFinal),
        gruposSaldo: gruposFinal,
        totalGrupos: sumGrupos(gruposFinal),
      };
    }

    // Caso 3: W016B retornou o mês imediatamente seguinte (ex.: 01/12 a 31/12) para consulta do mês fechado (01/11 a 30/11)
    // O Saldo ant. do dia seguinte (01/12) é exatamente o Saldo final de 30/11!
    // IMPORTANTE: só aplica a inversão quando o PDF oficial realmente trouxe a tabela "Grupos de saldo"!
    if (r.startIso === addDaysIso(reqEndIso, 1)) {
      const contasFinal = movRes.contas.length > 0 ? movRes.contas : nativeRes.contas;
      const movGruposById = new Map<string, SaldoGrupoLinha>();
      for (const g of movRes.grupos) movGruposById.set(g.idGrupo, g);

      const gruposFinal: SaldoGrupoLinha[] = hasNativeGrupos
        ? nativeRes.gruposSaldo.map((ng) => {
            const mg = movGruposById.get(ng.idGrupo);
            const saldoFinal = round2(ng.saldoAnterior);
            const creditos = round2(mg?.creditos || 0);
            const debitos = round2(mg?.debitos || 0);
            const saldoAnterior = round2(saldoFinal - creditos + debitos);
            return {
              idGrupo: ng.idGrupo,
              nome: ng.nome,
              saldoAnterior,
              creditos,
              debitos,
              saldoFinal,
            };
          })
        : movRes.grupos;

      return {
        origem: hasNativeGrupos
          ? `${nativeRes.origem} (Saldo Final Conciliado em ${isoToBr(reqEndIso)})`
          : 'Extrato Caixa + Cobranças/Despesas Liquidadas',
        contas: contasFinal,
        totalContas: sumContas(contasFinal),
        gruposSaldo: gruposFinal,
        totalGrupos: sumGrupos(gruposFinal),
      };
    }

    // Caso 4: Período diferente/incompatível — não mistura saldos de outro mês
    return {
      origem: 'Extrato Caixa + Cobranças/Despesas Liquidadas',
      contas: movRes.contas,
      totalContas: sumContas(movRes.contas),
      gruposSaldo: movRes.grupos,
      totalGrupos: sumGrupos(movRes.grupos),
    };
  };

  const querySingleReportPdf = async (
    reportId: string,
    reportLabel: string,
    extraParams: Record<string, string>,
    startIso: string,
    endIso: string,
    tagPrefix: string
  ): Promise<NativeReportResult | null> => {
    const dtIniBr = isoToBr(startIso);
    const dtFimBr = isoToBr(endIso);

    const qs = new URLSearchParams({
      acao: `relatorios/id/${reportId}`,
      ID_CONDOMINIO_COND: idCond,
      ...extraParams,
      render: 'pdf',
      getId: '1',
    });
    const reportPdfUrl = `${baseUrl}?${qs.toString()}`;

    try {
      const genRes = await fetchRaw(reportPdfUrl);
      let { idImpressao, linkExterno } = extractImpressaoInfo(genRes.json, genRes.text);
      let descricaoPeriodoFimp = extractDescricaoFimp(genRes.json);

      if (genRes.json && typeof genRes.json === 'object') {
        const directParsed = parseResumoFromJson(genRes.json);
        if (directParsed.contas.length > 0 || directParsed.grupos.length > 0) {
          fontesConsultadas.push({
            fonte: `${tagPrefix}${reportLabel} (JSON)`,
            url: reportPdfUrl.replace(baseUrl, ''),
            httpStatus: genRes.status,
            ok: genRes.ok,
            contentType: genRes.contentType,
            encontrouContas: directParsed.contas.length,
            encontrouGrupos: directParsed.grupos.length,
            totalSaldoFinalContas:
              directParsed.contas.length > 0 ? sumContas(directParsed.contas).saldoFinal : null,
            totalSaldoFinalGrupos:
              directParsed.grupos.length > 0 ? sumGrupos(directParsed.grupos).saldoFinal : null,
            resumo: `Período ${dtIniBr} a ${dtFimBr}`,
            amostraResposta: JSON.stringify(genRes.json).slice(0, 1400),
          });
          return {
            origem: `${tagPrefix}${reportLabel}`,
            contas: directParsed.contas,
            totalContas: sumContas(directParsed.contas),
            gruposSaldo: directParsed.grupos,
            totalGrupos: sumGrupos(directParsed.grupos),
            pdfRange: parseDescricaoBrRange(descricaoPeriodoFimp),
          };
        }
      }

      fontesConsultadas.push({
        fonte: `${tagPrefix}${reportLabel} (render=pdf&getId=1)`,
        url: reportPdfUrl.replace(baseUrl, ''),
        httpStatus: genRes.status,
        ok: genRes.ok,
        contentType: genRes.contentType,
        encontrouContas: 0,
        encontrouGrupos: 0,
        totalSaldoFinalContas: null,
        totalSaldoFinalGrupos: null,
        resumo: idImpressao
          ? `id_impressao=${idImpressao}${linkExterno ? ' (link direto)' : ''}`
          : `Período ${dtIniBr} a ${dtFimBr} (sem id_impressao)`,
        amostraResposta:
          genRes.json && typeof genRes.json === 'object'
            ? JSON.stringify(genRes.json).slice(0, 1400)
            : genRes.text.slice(0, 1400),
      });

      if (idImpressao && !linkExterno) {
        const impUrl = `${baseUrl}?acao=impressoes/post&FL_COMPARTILHAR=1&ID_IMPRESSAO_FIMP=${encodeURIComponent(idImpressao)}`;
        let lastImpRes: { ok: boolean; status: number; contentType: string; text: string; json: any } | null = null;
        for (let attempt = 1; attempt <= 3; attempt++) {
          if (attempt > 1) {
            await new Promise((r) => setTimeout(r, 750));
          }
          lastImpRes = await fetchRaw(impUrl);
          const info = extractImpressaoInfo(lastImpRes.json, lastImpRes.text);
          if (!descricaoPeriodoFimp) {
            descricaoPeriodoFimp = extractDescricaoFimp(lastImpRes.json);
          }
          if (info.linkExterno) {
            linkExterno = info.linkExterno;
            break;
          }
        }
        fontesConsultadas.push({
          fonte: `${tagPrefix}Fila de Impressão ${reportLabel} (impressoes/post)`,
          url: impUrl.replace(baseUrl, ''),
          httpStatus: lastImpRes?.status || 0,
          ok: Boolean(lastImpRes?.ok),
          contentType: lastImpRes?.contentType || '',
          encontrouContas: 0,
          encontrouGrupos: 0,
          totalSaldoFinalContas: null,
          totalSaldoFinalGrupos: null,
          resumo: linkExterno
            ? `PDF liberado${descricaoPeriodoFimp ? ` (${descricaoPeriodoFimp})` : ''}`
            : `Sem link_externo para id_impressao=${idImpressao}`,
          amostraResposta:
            lastImpRes?.json && typeof lastImpRes.json === 'object'
              ? JSON.stringify(lastImpRes.json).slice(0, 1400)
              : (lastImpRes?.text || '').slice(0, 1400),
        });
      }

      if (linkExterno) {
        const dl = await downloadPdfBytesFromUrl(linkExterno);
        if (dl.bytes) {
          const parsedPdf = await parseResumoFromPdfBytes(dl.bytes);
          let pdfRange = parseDescricaoBrRange(descricaoPeriodoFimp);
          if (!pdfRange) {
            for (const line of parsedPdf.sampleLines) {
              const found = parseDescricaoBrRange(line);
              if (found) {
                pdfRange = found;
                break;
              }
            }
          }
          const totC = parsedPdf.contas.length > 0 ? sumContas(parsedPdf.contas).saldoFinal : null;
          const totG = parsedPdf.grupos.length > 0 ? sumGrupos(parsedPdf.grupos).saldoFinal : null;
          fontesConsultadas.push({
            fonte: `${tagPrefix}Leitura PDF Oficial ${reportLabel} (${dl.via})`,
            url: linkExterno.slice(0, 140),
            httpStatus: 200,
            ok: true,
            contentType: 'application/pdf',
            encontrouContas: parsedPdf.contas.length,
            encontrouGrupos: parsedPdf.grupos.length,
            totalSaldoFinalContas: totC,
            totalSaldoFinalGrupos: totG,
            resumo: `${parsedPdf.contas.length} contas • ${parsedPdf.grupos.length} grupos${pdfRange ? ` • PDF: ${isoToBr(pdfRange.startIso)} a ${isoToBr(pdfRange.endIso)}` : ''}`,
            amostraResposta: parsedPdf.sampleLines.slice(0, 35),
          });
          if (parsedPdf.contas.length > 0 || parsedPdf.grupos.length > 0) {
            return {
              origem: `${tagPrefix}${reportLabel} Superlógica`,
              contas: parsedPdf.contas,
              totalContas: sumContas(parsedPdf.contas),
              gruposSaldo: parsedPdf.grupos,
              totalGrupos: sumGrupos(parsedPdf.grupos),
              pdfRange,
            };
          }
        } else {
          fontesConsultadas.push({
            fonte: `${tagPrefix}Download PDF Oficial ${reportLabel}`,
            url: linkExterno.slice(0, 140),
            httpStatus: 0,
            ok: false,
            contentType: '',
            encontrouContas: 0,
            encontrouGrupos: 0,
            totalSaldoFinalContas: null,
            totalSaldoFinalGrupos: null,
            resumo: `Não foi possível baixar o PDF (${dl.via}): ${dl.error || 'erro desconhecido'}`,
          });
        }
      }
    } catch (err: any) {
      fontesConsultadas.push({
        fonte: `${tagPrefix}${reportLabel} (render=pdf&getId=1)`,
        url: reportPdfUrl.replace(baseUrl, ''),
        httpStatus: 0,
        ok: false,
        contentType: '',
        encontrouContas: 0,
        encontrouGrupos: 0,
        totalSaldoFinalContas: null,
        totalSaldoFinalGrupos: null,
        resumo: err?.message || 'Erro de rede',
      });
    }

    return null;
  };

  const queryNativeReportsForRange = async (
    startIso: string,
    endIso: string,
    tagPrefix: string
  ): Promise<NativeReportResult | null> => {
    const dtIniUs = isoToUs(startIso);
    const dtFimUs = isoToUs(endIso);
    const official016bParams: Record<string, string> = {
      // Parâmetros oficiais capturados do relatório 016B (Resumo Financeiro) na Superlógica
      // MOSTRAR_SALDO_POR=1 habilita a tabela "Grupos de saldo" com Saldo ant. conciliado
      PERIODO: 'selecionar',
      PERIODO_INICIO: dtIniUs,
      PERIODO_FIM: dtFimUs,
      MOSTRAR_SALDO_POR: '1',
      DETALHAR_TRANSFERENCIAS: '0',
      LAYOUT_HORIZONTAL: '0',
      ORIENTACAO: '0',
    };

    // Consulta o relatório oficial W016B (Resumo Financeiro) para o período solicitado
    return await querySingleReportPdf(
      '016B',
      'W016B Oficial',
      official016bParams,
      startIso,
      endIso,
      tagPrefix
    );
  };

  const queryCaixaAndMovimentosForRange = async (
    startIso: string,
    endIso: string,
    tagPrefix: string
  ): Promise<{
    contas: SaldoContaBancariaLinha[];
    grupos: SaldoGrupoLinha[];
    cobrancasNoPeriodo: number;
    despesasNoPeriodo: number;
    caixaLancamentosNoPeriodo: number;
  }> => {
    const dtIniUs = isoToUs(startIso);
    const dtFimUs = isoToUs(endIso);
    const inRange = (raw: any) => {
      const iso = parseDateIso(raw);
      return Boolean(iso && iso >= startIso && iso <= endIso);
    };

    // 1) Contas bancárias + Cobranças liquidadas + Despesas liquidadas em paralelo
    const [bancosRes, cobResPages, despResPages] = await Promise.all([
      fetchRaw(
        `${baseUrl}?acao=contabancos/index&idCondominio=${encodeURIComponent(idCond)}&exibirContasAtivas=1&exibirContasFechadas=1`
      ).catch(() => null),
      (async () => {
        const map = new Map<string, any>();
        for (let page = 1; page <= 12; page++) {
          const q = new URLSearchParams({
            acao: 'cobranca/index',
            idCondominio: idCond,
            status: 'liquidadas',
            filtrarpor: 'liquidacao',
            dtInicio: dtIniUs,
            dtFim: dtFimUs,
            comDadosDasContasEReceitas: '1',
            comComposicoes: '1',
            itensPorPagina: '50',
            pagina: String(page),
          });
          const r = await fetchRaw(`${baseUrl}?${q.toString()}`).catch(() => null);
          if (!r || !r.ok) break;
          const list = extractArr(r.json);
          if (list.length === 0) break;
          let added = 0;
          for (const it of list) {
            const k = String(it.id_recebimento_recb ?? it.ID_RECEBIMENTO_RECB ?? `${page}_${added}`);
            if (!map.has(k)) {
              map.set(k, it);
              added++;
            }
          }
          if (list.length < 50 || added === 0) break;
        }
        return map;
      })(),
      (async () => {
        const listAll: any[] = [];
        const seen = new Set<string>();
        for (let page = 1; page <= 12; page++) {
          const q = new URLSearchParams({
            acao: 'despesas',
            idCondominio: idCond,
            comStatus: 'liquidadas',
            filtrarpor: 'liquidacao',
            dtInicio: dtIniUs,
            dtFim: dtFimUs,
            itensPorPagina: '50',
            pagina: String(page),
          });
          const r = await fetchRaw(`${baseUrl}?${q.toString()}`).catch(() => null);
          if (!r || !r.ok) break;
          const list = extractArr(r.json);
          if (list.length === 0) break;
          let added = 0;
          for (const d of list) {
            const k = String(d.id_despesa_des ?? d.id_parcela_pdes ?? `${page}_${added}`);
            if (!seen.has(k)) {
              seen.add(k);
              listAll.push(d);
              added++;
            }
          }
          if (list.length < 50 || added === 0) break;
        }
        return listAll;
      })(),
    ]);

    const rawBancos = bancosRes?.ok ? extractArr(bancosRes.json) : [];
    const contas: SaldoContaBancariaLinha[] = [];
    let caixaLancamentosNoPeriodo = 0;

    // 2) Consulta `caixa` por conta bancária (documentação oficial: semSaldoInicial=0)
    const caixaPerBank = await Promise.all(
      rawBancos.map(async (b: any) => {
        const idCb = String(b.id_contabanco_cb ?? b.ID_CONTABANCO_CB ?? b.id ?? '').trim();
        const nomeCb =
          String(b.st_descricao_cb ?? b.ST_DESCRICAO_CB ?? b.st_nome_cb ?? b.descricao ?? '').trim() ||
          `Conta ${idCb}`;
        if (!idCb) return null;
        const urlCaixa =
          `${baseUrl}?acao=caixa&idCondominio=${encodeURIComponent(idCond)}` +
          `&dtInicio=${encodeURIComponent(dtIniUs)}` +
          `&dtFim=${encodeURIComponent(dtFimUs)}` +
          `&tipoFiltroData=periodo&idContaBancaria=${encodeURIComponent(idCb)}&semSaldoInicial=0`;
        const r = await fetchRaw(urlCaixa).catch(() => null);
        return { idCb, nomeCb, urlCaixa, res: r };
      })
    );

    const sampleCaixaRows: any[] = [];
    for (const entry of caixaPerBank) {
      if (!entry || !entry.res || !entry.res.ok) continue;
      const rows = extractArr(entry.res.json);
      let saldoAnterior = 0;
      let hasSaldoAnt = false;
      let creditos = 0;
      let debitos = 0;
      let lastRunningBalance: number | null = null;

      for (const row of rows) {
        if (sampleCaixaRows.length < 6) sampleCaixaRows.push(row);
        const hist = normTxt(
          row.st_historico_mov ?? row.st_descricao_mov ?? row.historico ?? row.descricao ?? row.st_conta_cont ?? ''
        );
        const hasSaldoInicialField =
          (row.saldoinicialconta !== undefined &&
            row.saldoinicialconta !== null &&
            String(row.saldoinicialconta).trim() !== '') ||
          (row.SALDOINICIALCONTA !== undefined &&
            row.SALDOINICIALCONTA !== null &&
            String(row.SALDOINICIALCONTA).trim() !== '');
        const isSaldoAntRow =
          hasSaldoInicialField ||
          String(row.fl_origem_mov ?? row.FL_ORIGEM_MOV ?? '') === '5' ||
          hist.includes('saldo anterior') ||
          hist.includes('saldo inicial');

        if (isSaldoAntRow) {
          const sa = parseNum(
            row.saldoinicialconta ??
              row.SALDOINICIALCONTA ??
              row.vl_saldoinicial_cb ??
              row.vl_saldo_mov ??
              row.vl_saldo ??
              row.saldo ??
              row.vl_valor_mov ??
              row.vl_credito ??
              0
          );
          saldoAnterior = round2(sa);
          hasSaldoAnt = true;
          continue;
        }
        const dtMov = row.dt_movimento_mov ?? row.dt_data_mov ?? row.dt_liquidacao ?? row.data ?? '';
        if (dtMov && !inRange(dtMov)) continue;

        const rawCred = parseNum(row.vl_credito_mov ?? row.vl_credito ?? row.credito ?? 0);
        const rawDeb = parseNum(row.vl_debito_mov ?? row.vl_debito ?? row.debito ?? 0);
        if (Math.abs(rawCred) > 0.0001 || Math.abs(rawDeb) > 0.0001) {
          creditos = round2(creditos + Math.abs(rawCred));
          debitos = round2(debitos + Math.abs(rawDeb));
          caixaLancamentosNoPeriodo++;
        } else {
          const rawVal = parseNum(
            row.vl_valor_mov ?? row.vl_lancamento ?? row.vl_movimento ?? row.vl_valor ?? row.valor ?? 0
          );
          if (Math.abs(rawVal) > 0.0001) {
            const flTipo = String(
              row.fl_dc_mov ?? row.FL_DC_MOV ?? row.fl_tipo_mov ?? row.tipo ?? row.st_tipo ?? ''
            )
              .toUpperCase()
              .trim();
            const isDeb = rawVal < 0 || flTipo === 'D' || flTipo === 'DEBITO' || flTipo === '2' || flTipo === 'SAIDA';
            if (isDeb) debitos = round2(debitos + Math.abs(rawVal));
            else creditos = round2(creditos + Math.abs(rawVal));
            caixaLancamentosNoPeriodo++;
          }
        }
        if (row.vl_saldo_mov !== undefined || row.vl_saldo !== undefined || row.saldo !== undefined) {
          lastRunningBalance = round2(parseNum(row.vl_saldo_mov ?? row.vl_saldo ?? row.saldo));
        }
      }

      if (!hasSaldoAnt && lastRunningBalance !== null) {
        saldoAnterior = round2(lastRunningBalance - creditos + debitos);
      }
      const saldoFinal = round2(saldoAnterior + creditos - debitos);
      if (
        Math.abs(saldoAnterior) > 0.001 ||
        Math.abs(creditos) > 0.001 ||
        Math.abs(debitos) > 0.001 ||
        Math.abs(saldoFinal) > 0.001
      ) {
        contas.push({
          idConta: entry.idCb,
          nome: entry.nomeCb,
          saldoAnterior,
          creditos,
          debitos,
          saldoFinal,
        });
      }
    }

    fontesConsultadas.push({
      fonte: `${tagPrefix}Extrato Caixa por Conta (contabancos + caixa)`,
      url: `?acao=caixa&idCondominio=${idCond}&dtInicio=${dtIniUs}&dtFim=${dtFimUs}&semSaldoInicial=0`,
      httpStatus: bancosRes?.status || 0,
      ok: Boolean(bancosRes?.ok),
      contentType: 'application/json',
      encontrouContas: contas.length,
      encontrouGrupos: 0,
      totalSaldoFinalContas: contas.length > 0 ? sumContas(contas).saldoFinal : null,
      totalSaldoFinalGrupos: null,
      resumo: `${rawBancos.length} contas bancárias • ${caixaLancamentosNoPeriodo} movimentações`,
      amostraResposta: sampleCaixaRows.slice(0, 3),
    });

    // 3) Apuração de entradas e saídas por Grupo de Saldo (1=Ordinário, 2=Extraordinário, 3=Fundo de Reserva)
    const gruposMap = new Map<string, SaldoGrupoLinha>([
      ['1', { idGrupo: '1', nome: 'Ordinário', saldoAnterior: 0, creditos: 0, debitos: 0, saldoFinal: 0 }],
      ['2', { idGrupo: '2', nome: 'Extraordinário', saldoAnterior: 0, creditos: 0, debitos: 0, saldoFinal: 0 }],
      ['3', { idGrupo: '3', nome: 'Fundo de Reserva', saldoAnterior: 0, creditos: 0, debitos: 0, saldoFinal: 0 }],
    ]);

    let cobrancasNoPeriodo = 0;
    for (const item of cobResPages.values()) {
      if (item.dt_cancelamento_recb && String(item.dt_cancelamento_recb).trim() !== '') continue;
      const dtRef = item.dt_liquidacao_recb || item.dt_recebimento_recb || item.dt_baixa_recb || '';
      if (!dtRef || !inRange(dtRef)) continue;
      cobrancasNoPeriodo++;

      const aps = item.receita_apropriacao || item.RECEITA_APROPRIACAO || [];
      const comps = item.COMPOSICAO || item.composicao || item.COMPOSICOES || item.composicoes || [];
      if (Array.isArray(aps) && aps.length > 0) {
        for (const ap of aps) {
          const val = parseNum(ap.total_receita ?? ap.TOTAL_RECEITA ?? ap.vl_total ?? ap.vl_valor ?? ap.vl_valor_rec ?? 0);
          if (Math.abs(val) < 0.001) continue;
          const idGs = String(ap.id_gruposaldo_gs ?? ap.ID_GRUPOSALDO_GS ?? '1').trim() || '1';
          const bucket = gruposMap.get(idGs) || gruposMap.get('1')!;
          bucket.creditos = round2(bucket.creditos + val);
        }
      } else if (Array.isArray(comps) && comps.length > 0) {
        for (const comp of comps) {
          const val = parseNum(
            comp.VL_LIQUIDADO_COMP ?? comp.vl_liquidado_comp ?? comp.VL_VALOR_COMP ?? comp.vl_valor_comp ?? comp.VL_VALOR ?? 0
          );
          if (Math.abs(val) < 0.001) continue;
          const idGs = String(comp.id_gruposaldo_gs ?? comp.ID_GRUPOSALDO_GS ?? '1').trim() || '1';
          const bucket = gruposMap.get(idGs) || gruposMap.get('1')!;
          bucket.creditos = round2(bucket.creditos + val);
        }
      } else {
        const vl = parseNum(item.vl_liquidado_recb ?? item.vl_total_recb ?? 0);
        if (Math.abs(vl) > 0.001) {
          const idGs = String(item.id_gruposaldo_gs ?? '1').trim() || '1';
          const bucket = gruposMap.get(idGs) || gruposMap.get('1')!;
          bucket.creditos = round2(bucket.creditos + vl);
        }
      }
    }

    // Despesas liquidadas: na API Superlógica, vl_valor_apro <= 1 é PROPORÇÃO (ex: 1 = 100%)
    // que deve ser multiplicada por vl_valor_pdes (valor líquido efetivamente pago na parcela).
    let despesasNoPeriodo = 0;
    for (const d of despResPages) {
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
          d.dt_pagamento_des ||
          '';
        if (!dtLiq || !inRange(dtLiq)) continue;
        despesasNoPeriodo++;

        const valorFinal = Math.abs(
          parseNum(
            p.vl_valor_pdes ??
              d.vl_valor_pdes ??
              p.vl_liquidado_pdes ??
              d.vl_liquidado_pdes ??
              p.vl_pago_pdes ??
              d.vl_pago_pdes ??
              p.vl_total_des ??
              d.vl_total_des ??
              d.vl_valor_des ??
              0
          )
        );

        const rawAproSource =
          p.apropriacao ??
          d.apropriacao ??
          p.APROPRIACAO ??
          d.APROPRIACAO ??
          p.despesa_apropriacao ??
          d.despesa_apropriacao;
        const aprops: any[] = Array.isArray(rawAproSource)
          ? rawAproSource
          : rawAproSource && typeof rawAproSource === 'object'
            ? Object.values(rawAproSource).filter((a) => a && typeof a === 'object')
            : [];

        if (aprops.length > 0) {
          for (const ap of aprops) {
            const especial = String(ap.fl_especial_apro ?? ap.FL_ESPECIAL_APRO ?? '0') === '1';
            const rawVal = parseNum(ap.vl_valor_apro ?? ap.VL_VALOR_APRO ?? ap.vl_valor ?? 0);

            let valPago = 0;
            if (!especial && Math.abs(rawVal) <= 1.0001 && valorFinal > 0) {
              const prop = Math.abs(rawVal) > 0 ? Math.abs(rawVal) : 1 / aprops.length;
              valPago = round2(prop * valorFinal);
            } else if (especial) {
              valPago = 0;
            } else if (Math.abs(rawVal) > 0) {
              valPago = round2(Math.abs(rawVal));
            } else if (valorFinal > 0) {
              const prop = Math.abs(parseNum(ap.nm_proporcao_apro ?? ap.NM_PROPORCAO_APRO ?? 0));
              const fator = prop > 0 ? (prop > 1 ? prop / 100 : prop) : 1 / aprops.length;
              valPago = round2(valorFinal * fator);
            }

            if (valPago < 0.001) continue;
            const idGs =
              String(ap.id_gruposaldo_gs ?? ap.ID_GRUPOSALDO_GS ?? p.id_gruposaldo_gs ?? d.id_gruposaldo_gs ?? '1').trim() ||
              '1';
            const bucket = gruposMap.get(idGs) || gruposMap.get('1')!;
            bucket.debitos = round2(bucket.debitos + valPago);
          }
        } else if (valorFinal > 0.001) {
          const idGs = String(p.id_gruposaldo_gs ?? d.id_gruposaldo_gs ?? '1').trim() || '1';
          const bucket = gruposMap.get(idGs) || gruposMap.get('1')!;
          bucket.debitos = round2(bucket.debitos + valorFinal);
        }
      }
    }

    const grupos = Array.from(gruposMap.values()).map((g) => ({
      ...g,
      saldoFinal: round2(g.saldoAnterior + g.creditos - g.debitos),
    }));

    fontesConsultadas.push({
      fonte: `${tagPrefix}Cobranças + Despesas por Grupo de Saldo`,
      url: `?acao=cobranca/index + despesas (${dtIniUs} a ${dtFimUs})`,
      httpStatus: 200,
      ok: true,
      contentType: 'application/json',
      encontrouContas: 0,
      encontrouGrupos: grupos.length,
      totalSaldoFinalContas: null,
      totalSaldoFinalGrupos: sumGrupos(grupos).saldoFinal,
      resumo: `${cobrancasNoPeriodo} cobranças liquidadas • ${despesasNoPeriodo} despesas liquidadas`,
      amostraResposta: grupos,
    });

    return {
      contas,
      grupos,
      cobrancasNoPeriodo,
      despesasNoPeriodo,
      caixaLancamentosNoPeriodo,
    };
  };

  // 1) Sempre resolve a data real do último fechamento contábil do condomínio
  onProgress?.('Consultando último fechamento contábil do condomínio...');
  const dataFechamentoIso = await resolveCondominioClosingDateIso(accessToken, idCond);
  const dataFechamentoLabel = dataFechamentoIso ? isoToBr(dataFechamentoIso) : undefined;

  const todayIso = options.dataAlvoIso || toIso(new Date());

  // MODO A: Período específico / fechado (ex: 01/11/2026 a 30/11/2026 — conferência direta do W016B)
  if (modo === 'periodo_fechado') {
    const startIso =
      options.dataInicioIso ||
      (dataFechamentoIso
        ? `${dataFechamentoIso.slice(0, 7)}-01`
        : (() => {
            const now = new Date();
            const first = new Date(now.getFullYear(), now.getMonth() - 1, 1);
            return toIso(first);
          })());
    const endIso =
      options.dataFimIso ||
      dataFechamentoIso ||
      (() => {
        const now = new Date();
        const last = new Date(now.getFullYear(), now.getMonth(), 0);
        return toIso(last);
      })();

    onProgress?.(`Consultando Resumo Financeiro (W016B) de ${isoToBr(startIso)} até ${isoToBr(endIso)}...`);
    const [nativeRes, movRes] = await Promise.all([
      queryNativeReportsForRange(startIso, endIso, ''),
      queryCaixaAndMovimentosForRange(startIso, endIso, ''),
    ]);

    const resumoPrincipal = mergeNativeWithRange(nativeRes, movRes, startIso, endIso);

    return {
      idCondominio: idCond,
      condominioNome: condominio.nome,
      codigoCondominio:
        condominio.nome.match(/^(\d{2,4})\b/)?.[1] ||
        String(condominio.raw?.st_codigo_cond || condominio.id || ''),
      modo,
      dataFechamentoIso: dataFechamentoIso || undefined,
      dataFechamentoLabel,
      periodoExibidoInicioIso: startIso,
      periodoExibidoFimIso: endIso,
      periodoExibidoLabel: `${isoToBr(startIso)} até ${isoToBr(endIso)}`,
      resumoPrincipal,
      fontesConsultadas,
    };
  }

  // MODO B: Previsão de Saldos Atuais (Último Demonstrativo Fechado -> Data Alvo)
  const closedEndIso =
    dataFechamentoIso ||
    (() => {
      const now = new Date();
      return toIso(new Date(now.getFullYear(), now.getMonth(), 0));
    })();
  const closedStartIso = `${closedEndIso.slice(0, 7)}-01`;

  // Se o usuário escolheu uma data alvo ANTERIOR ou IGUAL ao último fechamento (ex.: 30/11/2026 ou 15/11/2026),
  // respeita estritamente a data escolhida (01/MM/AAAA até dataAlvo), sem avançar para o mês seguinte!
  if (todayIso <= closedEndIso) {
    const targetStartIso = `${todayIso.slice(0, 7)}-01`;
    const targetEndIso = todayIso;

    onProgress?.(
      `Consultando posição de saldos de ${isoToBr(targetStartIso)} até ${isoToBr(targetEndIso)}...`
    );

    const [nativeRes, movRes] = await Promise.all([
      queryNativeReportsForRange(targetStartIso, targetEndIso, '[Data Alvo] '),
      queryCaixaAndMovimentosForRange(targetStartIso, targetEndIso, '[Data Alvo] '),
    ]);

    const resumoPrincipal = mergeNativeWithRange(nativeRes, movRes, targetStartIso, targetEndIso);

    return {
      idCondominio: idCond,
      condominioNome: condominio.nome,
      codigoCondominio:
        condominio.nome.match(/^(\d{2,4})\b/)?.[1] ||
        String(condominio.raw?.st_codigo_cond || condominio.id || ''),
      modo,
      dataFechamentoIso: closedEndIso,
      dataFechamentoLabel: isoToBr(closedEndIso),
      periodoExibidoInicioIso: targetStartIso,
      periodoExibidoFimIso: targetEndIso,
      periodoExibidoLabel: `${isoToBr(targetStartIso)} até ${isoToBr(targetEndIso)}`,
      periodoBaseFechadoLabel: `${isoToBr(closedStartIso)} até ${isoToBr(closedEndIso)}`,
      resumoPrincipal,
      fontesConsultadas,
    };
  }

  const posStartIso = addDaysIso(closedEndIso, 1);
  const posEndIso = todayIso;

  onProgress?.(
    `Buscando saldos conciliados em ${isoToBr(closedEndIso)} e movimentações de ${isoToBr(posStartIso)} até ${isoToBr(posEndIso)}...`
  );

  const [posNative, posMov] = await Promise.all([
    queryNativeReportsForRange(posStartIso, posEndIso, '[Pós-Fechamento] '),
    queryCaixaAndMovimentosForRange(posStartIso, posEndIso, '[Pós-Fechamento] '),
  ]);

  let resumoPrincipal: SaldosAtuaisTabelaResumo;
  let closedBase: SaldosAtuaisTabelaResumo | undefined;

  // Se o W016B nativo já trouxe o período pós-fechamento (ou o mês iniciado em posStartIso com Saldo ant. conciliado),
  // mergeNativeWithRange já produz Contas + Grupos 100% reconciliados estritamente até posEndIso!
  if (
    posNative &&
    (posNative.contas.length > 0 || posNative.gruposSaldo.length > 0) &&
    (!posNative.pdfRange || posNative.pdfRange.startIso === posStartIso)
  ) {
    resumoPrincipal = mergeNativeWithRange(posNative, posMov, posStartIso, posEndIso);
  } else {
    // Fallback quando o PDF oficial W016B ainda não pôde ser baixado pelo proxy
    const [closedNative, closedMov] = await Promise.all([
      queryNativeReportsForRange(closedStartIso, closedEndIso, '[Fechamento] '),
      queryCaixaAndMovimentosForRange(closedStartIso, closedEndIso, '[Fechamento Fallback] '),
    ]);

    closedBase = mergeNativeWithRange(closedNative, closedMov, closedStartIso, closedEndIso);

    const contasProj: SaldoContaBancariaLinha[] = [];
    const posContasByKey = new Map<string, SaldoContaBancariaLinha>();
    for (const c of posMov.contas) {
      posContasByKey.set(normTxt(c.nome), c);
    }
    const usedContas = new Set<string>();

    for (const baseC of closedBase.contas) {
      const k = normTxt(baseC.nome);
      usedContas.add(k);
      const mov = posContasByKey.get(k);
      const saldoAnterior =
        mov && Math.abs(mov.saldoAnterior) > 0.001
          ? round2(mov.saldoAnterior)
          : round2(baseC.saldoFinal);
      const creditos = round2(mov?.creditos || 0);
      const debitos = round2(mov?.debitos || 0);
      contasProj.push({
        idConta: baseC.idConta || mov?.idConta,
        nome: baseC.nome,
        saldoAnterior,
        creditos,
        debitos,
        saldoFinal: round2(saldoAnterior + creditos - debitos),
      });
    }
    for (const [k, mov] of posContasByKey.entries()) {
      if (!usedContas.has(k)) {
        contasProj.push(mov);
      }
    }

    const posGruposById = new Map<string, SaldoGrupoLinha>();
    for (const g of posMov.grupos) {
      posGruposById.set(g.idGrupo, g);
    }

    const baseGruposList =
      closedBase.gruposSaldo.length > 0
        ? closedBase.gruposSaldo
        : [
            { idGrupo: '1', nome: 'Ordinário', saldoAnterior: 0, creditos: 0, debitos: 0, saldoFinal: 0 },
            { idGrupo: '2', nome: 'Extraordinário', saldoAnterior: 0, creditos: 0, debitos: 0, saldoFinal: 0 },
            { idGrupo: '3', nome: 'Fundo de Reserva', saldoAnterior: 0, creditos: 0, debitos: 0, saldoFinal: 0 },
          ];

    const gruposProj: SaldoGrupoLinha[] = baseGruposList.map((baseG) => {
      const mov = posGruposById.get(baseG.idGrupo);
      const saldoAnterior = round2(baseG.saldoFinal);
      const creditos = round2(mov?.creditos || 0);
      const debitos = round2(mov?.debitos || 0);
      return {
        idGrupo: baseG.idGrupo,
        nome: baseG.nome,
        saldoAnterior,
        creditos,
        debitos,
        saldoFinal: round2(saldoAnterior + creditos - debitos),
      };
    });

    resumoPrincipal = {
      origem: 'Último Fechamento + Apuração Real Pós-Fechamento',
      contas: contasProj,
      totalContas: sumContas(contasProj),
      gruposSaldo: gruposProj,
      totalGrupos: sumGrupos(gruposProj),
    };
  }

  return {
    idCondominio: idCond,
    condominioNome: condominio.nome,
    codigoCondominio:
      condominio.nome.match(/^(\d{2,4})\b/)?.[1] ||
      String(condominio.raw?.st_codigo_cond || condominio.id || ''),
    modo,
    dataFechamentoIso: closedEndIso,
    dataFechamentoLabel: isoToBr(closedEndIso),
    periodoExibidoInicioIso: posStartIso,
    periodoExibidoFimIso: posEndIso,
    periodoExibidoLabel: `${isoToBr(posStartIso)} até ${isoToBr(posEndIso)}`,
    periodoBaseFechadoLabel: `${isoToBr(closedStartIso)} até ${isoToBr(closedEndIso)}`,
    periodoPosFechamentoLabel: `${isoToBr(posStartIso)} até ${isoToBr(posEndIso)}`,
    resumoPrincipal,
    fechamentoBase: closedBase,
    movimentacaoPosFechamento: {
      periodoLabel: `${isoToBr(posStartIso)} até ${isoToBr(posEndIso)}`,
      cobrancasNoPeriodo: posMov.cobrancasNoPeriodo,
      despesasNoPeriodo: posMov.despesasNoPeriodo,
      caixaLancamentosNoPeriodo: posMov.caixaLancamentosNoPeriodo,
      grupos: posMov.grupos,
      contas: posMov.contas,
    },
    fontesConsultadas,
  };
}

// ============================================================================
// FAVORECIDOS / FORNECEDORES (SUPERLÓGICA CONDOR API)
// ============================================================================

const CUSTOM_FAVORECIDOS_KEY = 'sl_custom_favorecidos';

/**
 * Checks whether a favorecido ID is invalid or a temporary client-side Date.now() timestamp
 * (13+ digits, >= 1000000000000) rather than a real Superlógica ID_CONTATO_CON.
 */
export function isTempLocalFavorecidoId(id?: string | number | null): boolean {
  if (id === undefined || id === null) return true;
  const str = String(id).trim();
  if (!str) return true;
  const num = Number(str);
  if (!Number.isFinite(num) || num <= 0) return true;
  // Superlógica IDs are sequential integers (e.g., 1..99999999); JS Date.now() is >= 1_000_000_000_000
  return num >= 1_000_000_000_000;
}

function normalizeFavorecidoName(name?: string): string {
  return String(name || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

function normalizeFavorecidoDigits(doc?: string): string {
  return String(doc || '').replace(/\D/g, '');
}

function extractFavorecidoIdFromResponse(resJson: any): string | undefined {
  if (!resJson) return undefined;

  const candidates: any[] = [];
  if (Array.isArray(resJson)) {
    for (const entry of resJson) {
      if (entry && typeof entry === 'object') {
        candidates.push(entry);
        if (entry.data && typeof entry.data === 'object') {
          if (Array.isArray(entry.data)) {
            candidates.push(...entry.data);
          } else {
            candidates.push(entry.data);
          }
        }
      }
    }
  } else if (typeof resJson === 'object') {
    candidates.push(resJson);
    if (resJson.data && typeof resJson.data === 'object') {
      if (Array.isArray(resJson.data)) {
        candidates.push(...resJson.data);
      } else {
        candidates.push(resJson.data);
      }
    }
  }

  for (const obj of candidates) {
    if (!obj || typeof obj !== 'object') continue;
    const raw =
      obj.ID_CONTATO_CON ??
      obj.id_contato_con ??
      obj.ID_FAVORECIDO_CON ??
      obj.id_favorecido_con ??
      obj.ID_CONTATO ??
      obj.id_contato ??
      obj.id ??
      obj.ID;
    if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
      const idStr = String(raw).trim();
      if (!isTempLocalFavorecidoId(idStr)) {
        return idStr;
      }
    }
  }
  return undefined;
}

function extractSuperlogicaStatusError(resJson: any): string | null {
  if (!resJson) return null;
  const entries = Array.isArray(resJson) ? resJson : [resJson];
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const st = String(entry.status ?? '').trim();
    if (st && (st.startsWith('4') || st.startsWith('5') || st.toLowerCase() === 'error')) {
      return (
        entry.msg ||
        entry.message ||
        entry.error ||
        entry.description ||
        `Erro Superlógica (status ${st})`
      );
    }
    if (entry.error && typeof entry.error === 'string') {
      return entry.error;
    }
  }
  return null;
}

export function removeLocalFavorecido(_matcher?: { id?: string; nome?: string; cpfCnpj?: string }): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(CUSTOM_FAVORECIDOS_KEY);
    }
  } catch {
    // ignore
  }
}

export function getLocalFavorecidos(_idCondominio?: string): FavorecidoItem[] {
  // Fornecedores são integrados exclusivamente à API Superlógica em tempo real (sem cache offline em localStorage)
  removeLocalFavorecido();
  return [];
}

export function saveLocalFavorecido(_fav: FavorecidoItem): void {
  // Não grava fornecedores em localStorage; fonte de verdade é exclusivamente a API Superlógica
  removeLocalFavorecido();
}

export function parseFavorecidosResponse(data: any): FavorecidoItem[] {
  if (!data) return [];

  let rawList: any[] = [];
  if (Array.isArray(data)) {
    rawList = data;
  } else if (Array.isArray(data?.data)) {
    rawList = data.data;
  } else if (Array.isArray(data?.fornecedores)) {
    rawList = data.fornecedores;
  } else if (Array.isArray(data?.favorecidos)) {
    rawList = data.favorecidos;
  } else if (Array.isArray(data?.contatos)) {
    rawList = data.contatos;
  } else if (Array.isArray(data?.itens)) {
    rawList = data.itens;
  } else if (Array.isArray(data?.retorno)) {
    rawList = data.retorno;
  } else if (typeof data === 'object' && data !== null) {
    if (data.ID_CONTATO_CON || data.ST_NOME_CON || data.st_nome_con || data.ST_CREDOR_DES || data.ST_FAVORECIDO_DES) {
      rawList = [data];
    } else {
      rawList = Object.values(data).filter(
        (v: any) => v && typeof v === 'object' && (v.ID_CONTATO_CON || v.ST_NOME_CON || v.st_nome_con || v.ST_CREDOR_DES || v.ST_FAVORECIDO_DES || v.nome)
      );
    }
  }

  const result: FavorecidoItem[] = [];
  const seenKeys = new Set<string>();

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;

    const nome = (
      item.ST_NOME_CON ??
      item.st_nome_con ??
      item.ST_CREDOR_DES ??
      item.st_credor_des ??
      item.ST_FAVORECIDO_DES ??
      item.st_favorecido_des ??
      item.ST_FORNECEDOR_DES ??
      item.st_fornecedor_des ??
      item.ST_NOME ??
      item.nome ??
      item.razao_social ??
      item.ST_FANTASIA_CON ??
      ''
    ).trim();

    if (!nome || nome.toLowerCase() === 'null' || nome.toLowerCase() === 'undefined') continue;

    const rawId = item.ID_CONTATO_CON ??
      item.id_contato_con ??
      item.ID_CONTATO ??
      item.ID_FAVORECIDO_DES ??
      item.id_favorecido_des ??
      item.id ??
      item.idContato;

    const cpfCnpj = (item.ST_CPF_CON ?? item.st_cpf_con ?? item.cpf ?? item.cnpj ?? item.ST_CNPJ_CON ?? '').trim();
    const id = rawId ? String(rawId) : (cpfCnpj ? `${nome}_${cpfCnpj}` : nome);

    // Dedup only by exact unique ID or exact (ID/CNPJ) pair, never by name alone
    const dedupKey = rawId ? `id_${rawId}` : (cpfCnpj ? `cnpj_${cpfCnpj}` : `nome_${nome.toLowerCase()}`);
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    const fantasia = (item.ST_FANTASIA_CON ?? item.st_fantasia_con ?? item.fantasia ?? '').trim();
    const rg = (item.ST_RG_CON ?? item.st_rg_con ?? item.rg ?? '').trim();
    const orgaoEmissor = (item.ST_ORGAOEMISSOR_CON ?? item.st_orgaoemissor_con ?? '').trim();
    const inscricaoMunicipal = (item.ST_INSCRICAOMUNICIPAL_CON ?? item.st_inscricaomunicipal_con ?? '').trim();
    const inss = (item.ST_INSS_CON ?? item.st_inss_con ?? '').trim();
    const telefone = (item.ST_TELEFONE_CON ?? item.st_telefone_con ?? item.telefone ?? '').trim();
    const celular = (item.ST_FAX_CON ?? item.st_fax_con ?? item.celular ?? '').trim();
    const email = (item.ST_EMAIL_CON ?? item.st_email_con ?? item.email ?? '').trim();
    const cep = (item.ST_CEP_CON ?? item.st_cep_con ?? item.cep ?? '').trim();
    const endereco = (item.ST_ENDERECO_CON ?? item.st_endereco_con ?? item.endereco ?? '').trim();
    const numero = (item.ST_NUMEROENDERECO_CON ?? item.st_numeroendereco_con ?? item.numero ?? '').trim();
    const complemento = (item.ST_COMPLEMENTO_CON ?? item.st_complemento_con ?? item.complemento ?? '').trim();
    const bairro = (item.ST_BAIRRO_CON ?? item.st_bairro_con ?? item.bairro ?? '').trim();
    const cidade = (item.ST_CIDADE_CON ?? item.st_cidade_con ?? item.cidade ?? '').trim();
    const estado = (item.ST_ESTADO_CON ?? item.st_estado_con ?? item.estado ?? item.uf ?? '').trim();
    const tipoContato = String(item.ID_TIPOCONTATO_TCON ?? item.id_tipocontato_tcon ?? '0');
    // Filtrar condôminos/proprietários de unidades (tipo 1) - aceitar somente fornecedores (tipo 0 ou outros não-condôminos)
    if (tipoContato === '1' || item.FL_PROPRIETARIO_CON === '1' || item.ID_SACADO_SAC) {
      continue;
    }
    const formaPagamentoId = item.ID_FORMA_PAG !== undefined ? String(item.ID_FORMA_PAG) : (item.ID_FORMAPAGAMENTO_FPG !== undefined ? String(item.ID_FORMAPAGAMENTO_FPG) : undefined);
    const banco = (item.ST_BANCO_CON ?? item.st_banco_con ?? item.banco ?? '').trim();
    const agencia = (item.ST_AGENCIA_CON ?? item.st_agencia_con ?? item.agencia ?? '').trim();
    const conta = (item.ST_CONTABANCARIA_CON ?? item.st_contabancaria_con ?? item.conta ?? '').trim();
    const tipoConta = item.FL_TIPOCONTA_CON !== undefined ? String(item.FL_TIPOCONTA_CON) : undefined;
    const operacao = (item.ST_OPERACAO_CON ?? item.st_operacao_con ?? '').trim();

    // PIX detection
    let chavePix = '';
    let tipoChavePix = '';
    if (Array.isArray(item.FAVORECIDO_PIX) && item.FAVORECIDO_PIX.length > 0) {
      chavePix = item.FAVORECIDO_PIX[0]?.ST_CHAVE_PIX || item.FAVORECIDO_PIX[0]?.st_chave_pix || '';
      tipoChavePix = String(item.FAVORECIDO_PIX[0]?.FL_TIPOCHAVE_PIX ?? '');
    } else if (item.ST_CHAVE_PIX || item.st_chave_pix) {
      chavePix = item.ST_CHAVE_PIX || item.st_chave_pix;
      tipoChavePix = String(item.FL_TIPOCHAVE_PIX ?? '');
    }

    result.push({
      id,
      idCondominio: item.ID_CONDOMINIO_COND ? String(item.ID_CONDOMINIO_COND) : undefined,
      nome,
      fantasia: fantasia || undefined,
      cpfCnpj: cpfCnpj || undefined,
      rg: rg || undefined,
      orgaoEmissor: orgaoEmissor || undefined,
      inscricaoMunicipal: inscricaoMunicipal || undefined,
      inss: inss || undefined,
      telefone: telefone || undefined,
      celular: celular || undefined,
      email: email || undefined,
      cep: cep || undefined,
      endereco: endereco || undefined,
      numero: numero || undefined,
      complemento: complemento || undefined,
      bairro: bairro || undefined,
      cidade: cidade || undefined,
      estado: estado || undefined,
      tipoContato,
      formaPagamentoId,
      banco: banco || undefined,
      agencia: agencia || undefined,
      conta: conta || undefined,
      tipoConta,
      operacao: operacao || undefined,
      chavePix: chavePix || undefined,
      tipoChavePix: tipoChavePix || undefined,
      raw: item,
    });
  }

  return result;
}

export interface FetchFavorecidosOptions {
  search?: string;
  page?: number;
  itensPorPagina?: number;
  forceRefresh?: boolean;
}

let globalFavorecidosCatalog: FavorecidoItem[] | null = null;
let globalFavorecidosCatalogTimestamp = 0;
let globalFavorecidosCatalogPromise: Promise<FavorecidoItem[]> | null = null;
let globalFavorecidosCatalogPartial: FavorecidoItem[] = [];
let recentlyCreatedFavorecidos: FavorecidoItem[] = [];
const favorecidosCatalogListeners = new Set<(items: FavorecidoItem[]) => void>();
const FAVORECIDOS_CATALOG_TTL_MS = 15 * 60 * 1000; // 15 minutos

function clearFavorecidosSearchCache(): void {
  for (const key of Array.from(cache.keys())) {
    if (key.startsWith('favorecidos_clean_')) {
      cache.delete(key);
    }
  }
  try {
    if (typeof sessionStorage !== 'undefined') {
      Object.keys(sessionStorage).forEach((k) => {
        if (k.startsWith('sl_cache_favorecidos_clean_')) {
          sessionStorage.removeItem(k);
        }
      });
    }
  } catch {
    // ignore
  }
}

function mergeFavorecidosUnique(lists: FavorecidoItem[][]): FavorecidoItem[] {
  const byId = new Map<string, FavorecidoItem>();
  const noIdItems: FavorecidoItem[] = [];
  const knownDocs = new Set<string>();
  const knownNames = new Set<string>();

  const addWithId = (item: FavorecidoItem) => {
    const existing = byId.get(item.id);
    const merged: FavorecidoItem = existing
      ? {
          ...existing,
          ...item,
          cpfCnpj: item.cpfCnpj || existing.cpfCnpj,
          fantasia: item.fantasia || existing.fantasia,
          formaPagamentoId: item.formaPagamentoId || existing.formaPagamentoId,
          chavePix: item.chavePix || existing.chavePix,
        }
      : item;
    byId.set(merged.id, merged);
    const d = normalizeFavorecidoDigits(merged.cpfCnpj);
    if (d.length >= 11) knownDocs.add(d);
    const n = normalizeFavorecidoName(merged.nome);
    if (n) knownNames.add(n);
  };

  for (const list of lists) {
    if (!list || list.length === 0) continue;
    for (const item of list) {
      if (!item || item.tipoContato === '1') continue;
      if (item.id && !isTempLocalFavorecidoId(item.id)) {
        addWithId(item);
      } else if (item.nome && item.nome.trim()) {
        noIdItems.push(item);
      }
    }
  }

  const pendingByKey = new Map<string, FavorecidoItem>();
  for (const item of noIdItems) {
    const d = normalizeFavorecidoDigits(item.cpfCnpj);
    const n = normalizeFavorecidoName(item.nome);
    if ((d.length >= 11 && knownDocs.has(d)) || (n && knownNames.has(n))) {
      continue;
    }
    const dedupeKey = d.length >= 11 ? `doc:${d}` : `name:${n}`;
    if (dedupeKey && !pendingByKey.has(dedupeKey)) {
      pendingByKey.set(dedupeKey, item);
    }
  }

  return [...Array.from(byId.values()), ...Array.from(pendingByKey.values())].sort((a, b) =>
    a.nome.localeCompare(b.nome)
  );
}

function notifyFavorecidosCatalogListeners(): void {
  if (favorecidosCatalogListeners.size === 0) return;
  const snapshot = getCachedFavorecidosCatalog();
  favorecidosCatalogListeners.forEach((listener) => {
    try {
      listener(snapshot);
    } catch {
      // ignore
    }
  });
}

export function subscribeFavorecidosCatalog(
  listener: (items: FavorecidoItem[]) => void
): () => void {
  favorecidosCatalogListeners.add(listener);
  return () => {
    favorecidosCatalogListeners.delete(listener);
  };
}

export function getCachedFavorecidosCatalog(): FavorecidoItem[] {
  const base =
    globalFavorecidosCatalog && globalFavorecidosCatalog.length > 0
      ? globalFavorecidosCatalog
      : globalFavorecidosCatalogPartial;
  const confirmedRecent = recentlyCreatedFavorecidos.filter(
    (item) => item && item.id && !isTempLocalFavorecidoId(item.id)
  );
  if (confirmedRecent.length === 0) {
    return base;
  }
  return mergeFavorecidosUnique([base, confirmedRecent]);
}

export function upsertGlobalFavorecidosCatalog(items: FavorecidoItem[]): void {
  if (!items || items.length === 0) return;
  // Somente aceita fornecedores confirmados com ID_CONTATO_CON real da API Superlógica
  const validWithId = items.filter(
    (item) =>
      item &&
      item.tipoContato !== '1' &&
      item.nome &&
      item.nome.trim() &&
      item.id &&
      !isTempLocalFavorecidoId(item.id)
  );
  if (validWithId.length === 0) return;

  recentlyCreatedFavorecidos = mergeFavorecidosUnique([
    recentlyCreatedFavorecidos,
    validWithId,
  ]);

  if (globalFavorecidosCatalog) {
    globalFavorecidosCatalog = mergeFavorecidosUnique([globalFavorecidosCatalog, validWithId]);
  }
  if (globalFavorecidosCatalogPartial.length > 0 || !globalFavorecidosCatalog) {
    globalFavorecidosCatalogPartial = mergeFavorecidosUnique([
      globalFavorecidosCatalogPartial,
      validWithId,
    ]);
  }

  notifyFavorecidosCatalogListeners();
}

/**
 * Carrega e mantém em memória o catálogo completo de fornecedores da conta Superlógica
 * (paginando todas as páginas) para permitir busca instantânea por CNPJ/CPF parcial.
 */
export async function fetchAllFavorecidosCatalog(
  accessToken: string,
  options?: {
    forceRefresh?: boolean;
    onBatch?: (items: FavorecidoItem[]) => void;
  }
): Promise<FavorecidoItem[]> {
  if (!accessToken) return getCachedFavorecidosCatalog();

  const isFresh =
    !options?.forceRefresh &&
    globalFavorecidosCatalog !== null &&
    globalFavorecidosCatalog.length > 0 &&
    Date.now() - globalFavorecidosCatalogTimestamp < FAVORECIDOS_CATALOG_TTL_MS;

  if (isFresh && globalFavorecidosCatalog) {
    options?.onBatch?.(globalFavorecidosCatalog);
    return globalFavorecidosCatalog;
  }

  if (globalFavorecidosCatalogPromise && !options?.forceRefresh) {
    if (globalFavorecidosCatalogPartial.length > 0) {
      options?.onBatch?.(globalFavorecidosCatalogPartial);
    }
    const result = await globalFavorecidosCatalogPromise;
    options?.onBatch?.(result);
    return result;
  }

  const baseUrl = getEdgeFunctionUrl();
  const headers = {
    'Content-Type': 'application/json',
    apikey: DEFAULT_SUPABASE_ANON_KEY,
    Authorization: `Bearer ${accessToken || DEFAULT_SUPABASE_ANON_KEY}`,
  };

  const loadPromise = (async (): Promise<FavorecidoItem[]> => {
    const combinedMap = new Map<string, FavorecidoItem>();
    const REQUESTED_PAGE_SIZE = 200;
    const MAX_PAGES = 35;

    const fetchPage = async (pageNum: number): Promise<FavorecidoItem[]> => {
      try {
        const params = new URLSearchParams({
          acao: 'fornecedores',
          contatosDoTipo: 'fornecedores',
          itensPorPagina: String(REQUESTED_PAGE_SIZE),
          pagina: String(pageNum),
          buscarGlobal: '1',
        });
        const res = await fetch(`${baseUrl}?${params.toString()}`, { method: 'GET', headers });
        if (!res.ok) return [];
        const json = await res.json().catch(() => null);
        return parseFavorecidosResponse(json).filter((item) => item.tipoContato !== '1');
      } catch {
        return [];
      }
    };

    const page1 = await fetchPage(1);
    page1.forEach((item) => combinedMap.set(item.id, item));

    const firstPageCount = page1.length;
    if (firstPageCount > 0) {
      const partialSorted = mergeFavorecidosUnique([
        Array.from(combinedMap.values()),
        getLocalFavorecidos(),
        recentlyCreatedFavorecidos,
      ]);
      globalFavorecidosCatalogPartial = partialSorted;
      options?.onBatch?.(partialSorted);
    }

    // Se a página 1 veio cheia (ex: 50, 100 ou 200 itens), pagina em lotes paralelos de 3 páginas
    if (firstPageCount >= 20) {
      let nextPage = 2;
      let hasMore = true;

      while (hasMore && nextPage <= MAX_PAGES) {
        const batchPages: number[] = [];
        for (let i = 0; i < 3 && nextPage <= MAX_PAGES; i++, nextPage++) {
          batchPages.push(nextPage);
        }

        const results = await Promise.all(batchPages.map((p) => fetchPage(p)));
        let addedInBatch = 0;

        for (const pageItems of results) {
          if (pageItems.length === 0) {
            hasMore = false;
            continue;
          }
          let addedOnPage = 0;
          pageItems.forEach((item) => {
            if (!combinedMap.has(item.id)) {
              combinedMap.set(item.id, item);
              addedOnPage++;
              addedInBatch++;
            }
          });
          if (addedOnPage === 0 || pageItems.length < firstPageCount) {
            hasMore = false;
          }
        }

        if (addedInBatch === 0) {
          hasMore = false;
        } else {
          const partialSorted = mergeFavorecidosUnique([
            Array.from(combinedMap.values()),
            getLocalFavorecidos(),
            recentlyCreatedFavorecidos,
          ]);
          globalFavorecidosCatalogPartial = partialSorted;
          options?.onBatch?.(partialSorted);
        }
      }
    }

    const apiItems = Array.from(combinedMap.values());
    const apiIds = new Set(apiItems.map((i) => i.id));
    const apiDocs = new Set(
      apiItems.map((i) => normalizeFavorecidoDigits(i.cpfCnpj)).filter((d) => d.length >= 11)
    );
    // Prune recentlyCreated entries that are already present in the API catalog
    recentlyCreatedFavorecidos = recentlyCreatedFavorecidos.filter((item) => {
      if (item.id && apiIds.has(item.id)) return false;
      const d = normalizeFavorecidoDigits(item.cpfCnpj);
      if (d.length >= 11 && apiDocs.has(d)) return false;
      return true;
    });

    const finalList = mergeFavorecidosUnique([
      apiItems,
      getLocalFavorecidos(),
      recentlyCreatedFavorecidos,
    ]);
    if (finalList.length > 0) {
      globalFavorecidosCatalog = finalList;
      globalFavorecidosCatalogPartial = finalList;
      globalFavorecidosCatalogTimestamp = Date.now();
    }
    return finalList;
  })();

  globalFavorecidosCatalogPromise = loadPromise;
  try {
    return await loadPromise;
  } finally {
    if (globalFavorecidosCatalogPromise === loadPromise) {
      globalFavorecidosCatalogPromise = null;
    }
  }
}

export async function fetchFavorecidos(
  accessToken: string,
  idCondominio?: string,
  options?: FetchFavorecidosOptions
): Promise<{ favorecidos: FavorecidoItem[]; totalFound: number; error?: string }> {
  const isSearching = !!(options?.search && options.search.trim());
  const searchTerm = options?.search ? options.search.trim() : '';
  const searchDigits = searchTerm.replace(/\D/g, '');
  const isNumericDocSearch =
    isSearching && /^[\d.\-\/\s]+$/.test(searchTerm) && searchDigits.length >= 2;
  const apiSearchTerm = isNumericDocSearch ? searchDigits : searchTerm;

  // Consulta sempre em tempo real na API Superlógica (sem cache offline/sessionStorage)
  const baseUrl = getEdgeFunctionUrl();
  const headers = {
    'Content-Type': 'application/json',
    apikey: DEFAULT_SUPABASE_ANON_KEY,
    Authorization: `Bearer ${accessToken || DEFAULT_SUPABASE_ANON_KEY}`,
  };

  const combinedMap = new Map<string, FavorecidoItem>();

  // Para busca por CPF/CNPJ (inclusive parcial), consulta imediatamente o catálogo em memória
  // (que já inclui fornecedores recém-cadastrados). Só aguarda paginação completa para buscas parciais
  // quando o catálogo ainda não estiver carregado — para CPF/CNPJ completo (11 ou 14 dígitos),
  // o endpoint direto /fornecedores/index?pesquisa= já responde em ~200ms sem travar em 35 páginas.
  const isCompleteCpfCnpj = searchDigits.length === 11 || searchDigits.length === 14;
  let catalogPromise: Promise<FavorecidoItem[]> | null = null;
  if (isNumericDocSearch && accessToken) {
    const currentCatalog = getCachedFavorecidosCatalog();
    let foundExactInCache = false;
    currentCatalog.forEach((item) => {
      const docDigits = normalizeFavorecidoDigits(item.cpfCnpj);
      const pixDigits = normalizeFavorecidoDigits(item.chavePix);
      if (docDigits.includes(searchDigits) || pixDigits.includes(searchDigits)) {
        const key = item.id || `doc:${docDigits}`;
        combinedMap.set(key, item);
        if (isCompleteCpfCnpj && docDigits === searchDigits) {
          foundExactInCache = true;
        }
      }
    });

    if (
      !foundExactInCache &&
      !isCompleteCpfCnpj &&
      !(globalFavorecidosCatalog && Date.now() - globalFavorecidosCatalogTimestamp < FAVORECIDOS_CATALOG_TTL_MS)
    ) {
      catalogPromise = fetchAllFavorecidosCatalog(accessToken);
    }
  }

  // 1. Fetch from /fornecedores/index
  try {
    const params = new URLSearchParams({
      acao: 'fornecedores',
      contatosDoTipo: 'fornecedores',
      itensPorPagina: String(options?.itensPorPagina || 100),
      pagina: String(options?.page || 1),
    });

    if (isSearching) {
      params.set('pesquisa', apiSearchTerm);
      params.set('buscarGlobal', '1');
    } else if (idCondominio && idCondominio !== '-1' && idCondominio !== '0') {
      params.set('ID_CONDOMINIO_COND', idCondominio);
      params.set('idCondominio', idCondominio);
    }

    const res = await fetch(`${baseUrl}?${params.toString()}`, { method: 'GET', headers });
    if (res.ok) {
      const json = await res.json();
      const parsed = parseFavorecidosResponse(json);
      parsed.forEach((item) => {
        if (item.tipoContato !== '1') {
          combinedMap.set(item.id, item);
        }
      });
    }
  } catch (err) {
    console.warn('[Superlógica Favorecidos] Erro na busca principal:', err);
  }

  // 2. If 0 items returned or if we want to ensure we have global suppliers in license
  if (combinedMap.size === 0 || (!isSearching && combinedMap.size < 10)) {
    try {
      const globalParams = new URLSearchParams({
        acao: 'fornecedores',
        contatosDoTipo: 'fornecedores',
        itensPorPagina: String(options?.itensPorPagina || 100),
        pagina: String(options?.page || 1),
        buscarGlobal: '1',
      });
      if (isSearching) {
        globalParams.set('pesquisa', apiSearchTerm);
      }
      const res = await fetch(`${baseUrl}?${globalParams.toString()}`, { method: 'GET', headers });
      if (res.ok) {
        const json = await res.json();
        const parsed = parseFavorecidosResponse(json);
        parsed.forEach((item) => {
          if (item.tipoContato !== '1') {
            combinedMap.set(item.id, item);
          }
        });
      }
    } catch (err) {
      console.warn('[Superlógica Favorecidos] Erro na busca global:', err);
    }
  }

  if (catalogPromise) {
    try {
      const catalogList = await catalogPromise;
      catalogList.forEach((item) => {
        const docDigits = normalizeFavorecidoDigits(item.cpfCnpj);
        const pixDigits = normalizeFavorecidoDigits(item.chavePix);
        if (docDigits.includes(searchDigits) || pixDigits.includes(searchDigits)) {
          combinedMap.set(item.id, item);
        }
      });
    } catch {
      // ignore
    }
  }

  // Inclui fornecedores recém-confirmados com ID real da Superlógica caso a busca paginada ainda esteja indexando
  const apiDocs = new Set<string>();
  const apiNames = new Set<string>();
  combinedMap.forEach((item) => {
    const d = normalizeFavorecidoDigits(item.cpfCnpj);
    if (d.length >= 11) apiDocs.add(d);
    const n = normalizeFavorecidoName(item.nome);
    if (n) apiNames.add(n);
  });

  recentlyCreatedFavorecidos.forEach((item) => {
    if (item.tipoContato === '1' || !item.id || isTempLocalFavorecidoId(item.id)) return;
    const itemDoc = normalizeFavorecidoDigits(item.cpfCnpj);
    const itemName = normalizeFavorecidoName(item.nome);
    const alreadyPresent =
      combinedMap.has(item.id) ||
      (itemDoc.length >= 11 && apiDocs.has(itemDoc)) ||
      (itemName !== '' && apiNames.has(itemName));
    if (!alreadyPresent) {
      combinedMap.set(item.id, item);
    }
  });

  let finalFavorecidos = Array.from(combinedMap.values()).filter((f) => f.tipoContato !== '1');

  // Filter by search query if present (normalizing accents and CPF/CNPJ digits)
  if (isSearching) {
    const q = normalizeFavorecidoName(searchTerm);
    const filtered = finalFavorecidos.filter((f) => {
      const nomeMatch = q !== '' && normalizeFavorecidoName(f.nome).includes(q);
      const fantasiaMatch = q !== '' && f.fantasia ? normalizeFavorecidoName(f.fantasia).includes(q) : false;
      const docDigits = normalizeFavorecidoDigits(f.cpfCnpj);
      const pixDigits = normalizeFavorecidoDigits(f.chavePix);
      const docMatch = searchDigits.length > 0 && docDigits.includes(searchDigits);
      const pixMatch =
        (q !== '' && f.chavePix ? normalizeFavorecidoName(f.chavePix).includes(q) : false) ||
        (searchDigits.length > 0 && pixDigits.includes(searchDigits));
      return nomeMatch || fantasiaMatch || docMatch || pixMatch;
    });
    if (filtered.length > 0 || isNumericDocSearch) {
      finalFavorecidos = filtered;
    }
  }

  if (isNumericDocSearch && searchDigits.length > 0) {
    finalFavorecidos.sort((a, b) => {
      const aDoc = normalizeFavorecidoDigits(a.cpfCnpj);
      const bDoc = normalizeFavorecidoDigits(b.cpfCnpj);
      const aStarts = aDoc.startsWith(searchDigits) ? 0 : 1;
      const bStarts = bDoc.startsWith(searchDigits) ? 0 : 1;
      if (aStarts !== bStarts) return aStarts - bStarts;
      return a.nome.localeCompare(b.nome);
    });
  } else {
    finalFavorecidos.sort((a, b) => a.nome.localeCompare(b.nome));
  }

  return { favorecidos: finalFavorecidos, totalFound: finalFavorecidos.length };
}

export async function cadastrarFavorecido(
  accessToken: string,
  data: FavorecidoFormData | (Partial<FavorecidoItem> & Record<string, any>)
): Promise<{ success: boolean; data?: any; error?: string; favorecido?: FavorecidoItem }> {
  const baseUrl = getEdgeFunctionUrl();
  const cleanNome = data.nome?.trim() || '';
  const cleanCpfCnpj = data.cpfCnpj?.trim() || '';

  const payload: Record<string, any> = {
    acao: 'cadastrar_favorecido',
    ID_CONDOMINIO_COND: data.idCondominio || '80',
    ST_NOME_CON: cleanNome,
    ST_FANTASIA_CON: data.fantasia?.trim() || '',
    ST_CPF_CON: cleanCpfCnpj,
    ST_INSCRICAOMUNICIPAL_CON: data.inscricaoMunicipal?.trim() || '',
    ST_RG_CON: data.rg?.trim() || '',
    ST_ORGAOEMISSOR_CON: data.orgaoEmissor?.trim() || '',
    ST_TELEFONE_CON: data.telefone?.trim() || '',
    ST_FAX_CON: data.celular?.trim() || '',
    ST_EMAIL_CON: data.email?.trim() || '',
    ST_CEP_CON: data.cep?.trim() || '',
    ST_ENDERECO_CON: data.endereco?.trim() || '',
    ST_NUMEROENDERECO_CON: data.numero?.trim() || '',
    ST_COMPLEMENTO_CON: data.complemento?.trim() || '',
    ST_BAIRRO_CON: data.bairro?.trim() || '',
    ST_CIDADE_CON: data.cidade?.trim() || '',
    ST_ESTADO_CON: data.estado?.trim() || '',
    ST_INSS_CON: data.inss?.trim() || '',
    ID_TIPOCONTATO_TCON: data.tipoContato !== undefined ? String(data.tipoContato) : '0',
    ID_FORMA_PAG: data.formaPagamentoId !== undefined ? String(data.formaPagamentoId) : '',
    ST_AGENCIA_CON: data.agencia?.trim() || '',
    ST_BANCO_CON: data.banco?.trim() || '',
    ST_CONTABANCARIA_CON: data.conta?.trim() || '',
    FL_TIPOCONTA_CON: data.tipoConta !== undefined ? String(data.tipoConta) : '',
    ST_OPERACAO_CON: data.operacao?.trim() || '',
  };

  if (data.chavePix) {
    payload['FAVORECIDO_PIX[0][FL_TIPOCHAVE_PIX]'] = data.tipoChavePix !== undefined ? String(data.tipoChavePix) : '1';
    payload['FAVORECIDO_PIX[0][ST_CHAVE_PIX]'] = data.chavePix.trim();
  }

  const headers = {
    'Content-Type': 'application/json',
    apikey: DEFAULT_SUPABASE_ANON_KEY,
    Authorization: `Bearer ${accessToken || DEFAULT_SUPABASE_ANON_KEY}`,
  };

  try {
    const res = await fetch(baseUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });

    const rawText = await res.text().catch(() => '');
    let resJson: any = {};
    if (rawText.trim()) {
      try {
        resJson = JSON.parse(rawText);
      } catch {
        resJson = { rawText: rawText.trim() };
      }
    }
    const slError = extractSuperlogicaStatusError(resJson);

    if (!res.ok || slError) {
      const msg =
        slError ||
        resJson?.msg ||
        resJson?.message ||
        resJson?.error ||
        resJson?.description ||
        (typeof resJson?.rawText === 'string' && resJson.rawText.length > 0
          ? resJson.rawText.slice(0, 200)
          : `Erro HTTP ${res.status} ao cadastrar favorecido na Superlógica`);
      return { success: false, error: msg, data: resJson };
    }

    // Extract real Superlógica contact ID (unwrapping array & nested .data objects)
    let realId = extractFavorecidoIdFromResponse(resJson);

    // Limpa caches antigos de busca/catálogo e garante que nada fique salvo offline
    removeLocalFavorecido();
    clearFavorecidosSearchCache();
    globalFavorecidosCatalogTimestamp = 0;

    const cpfDigits = normalizeFavorecidoDigits(cleanCpfCnpj);
    const targetNome = normalizeFavorecidoName(cleanNome);

    const lookupCreatedFavorecidoByTerm = async (term: string): Promise<FavorecidoItem | undefined> => {
      if (!term) return undefined;
      try {
        const lookupParams = new URLSearchParams({
          acao: 'fornecedores',
          contatosDoTipo: 'fornecedores',
          itensPorPagina: '50',
          pagina: '1',
          buscarGlobal: '1',
          pesquisa: term,
        });
        const lookupRes = await fetch(`${baseUrl}?${lookupParams.toString()}`, {
          method: 'GET',
          headers,
        });
        if (!lookupRes.ok) return undefined;
        const lookupJson = await lookupRes.json().catch(() => null);
        const parsed = parseFavorecidosResponse(lookupJson);
        const match =
          parsed.find(
            (f) =>
              (cpfDigits.length >= 11 && normalizeFavorecidoDigits(f.cpfCnpj) === cpfDigits) ||
              (targetNome !== '' && normalizeFavorecidoName(f.nome) === targetNome)
          ) || (cpfDigits.length < 11 ? parsed[0] : undefined);
        return match && !isTempLocalFavorecidoId(match.id) ? match : undefined;
      } catch {
        return undefined;
      }
    };

    // Se a Superlógica retornou 200 OK com corpo vazio (conforme doc oficial), confirma o ID real na API em tempo real
    let matchedFromApi: FavorecidoItem | undefined;
    if (!realId) {
      const searchTerms = Array.from(
        new Set([cpfDigits.length >= 11 ? cpfDigits : '', cleanNome].filter(Boolean))
      );
      const retryDelays = [0, 700];
      for (const delayMs of retryDelays) {
        if (delayMs > 0) {
          await new Promise((r) => setTimeout(r, delayMs));
        }
        for (const term of searchTerms) {
          const found = await lookupCreatedFavorecidoByTerm(term);
          if (found && !isTempLocalFavorecidoId(found.id)) {
            matchedFromApi = found;
            realId = found.id;
            break;
          }
        }
        if (realId) break;
      }
    }

    // Não permite falso positivo sem ID real confirmado pela API Superlógica
    if (!realId || isTempLocalFavorecidoId(realId)) {
      return {
        success: false,
        error:
          'A API da Superlógica não confirmou a gravação do fornecedor (ID_CONTATO_CON não retornado). Verifique os dados informados e se a Edge Function está atualizada no Supabase.',
        data: resJson,
      };
    }

    const createdFav: FavorecidoItem = matchedFromApi
      ? {
          ...matchedFromApi,
          id: realId,
          cpfCnpj: matchedFromApi.cpfCnpj || cleanCpfCnpj || undefined,
          formaPagamentoId: matchedFromApi.formaPagamentoId || data.formaPagamentoId,
        }
      : {
          id: realId,
          idCondominio: data.idCondominio,
          nome: cleanNome,
          fantasia: data.fantasia?.trim() || undefined,
          cpfCnpj: cleanCpfCnpj || undefined,
          rg: data.rg?.trim() || undefined,
          orgaoEmissor: data.orgaoEmissor?.trim() || undefined,
          inscricaoMunicipal: data.inscricaoMunicipal?.trim() || undefined,
          inss: data.inss?.trim() || undefined,
          telefone: data.telefone?.trim() || undefined,
          celular: data.celular?.trim() || undefined,
          email: data.email?.trim() || undefined,
          cep: data.cep?.trim() || undefined,
          endereco: data.endereco?.trim() || undefined,
          numero: data.numero?.trim() || undefined,
          complemento: data.complemento?.trim() || undefined,
          bairro: data.bairro?.trim() || undefined,
          cidade: data.cidade?.trim() || undefined,
          estado: data.estado?.trim() || undefined,
          tipoContato: data.tipoContato || '0',
          formaPagamentoId: data.formaPagamentoId,
          banco: data.banco?.trim() || undefined,
          agencia: data.agencia?.trim() || undefined,
          conta: data.conta?.trim() || undefined,
          tipoConta: data.tipoConta,
          operacao: data.operacao?.trim() || undefined,
          chavePix: data.chavePix?.trim() || undefined,
          tipoChavePix: data.tipoChavePix,
        };

    upsertGlobalFavorecidosCatalog([createdFav]);

    return { success: true, data: resJson, favorecido: createdFav };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Erro de conexão ao cadastrar favorecido na Superlógica.',
    };
  }
}

/**
 * Automatically resolves an existing favorecido ID or registers a new supplier in Superlógica
 * to ensure all expenses pass the required ID_CONTATO_CON / ID_FAVORECIDO_CON.
 */
export async function resolveOrCreateFavorecidoId(
  accessToken: string,
  idCondominio: string,
  nomeFornecedor: string,
  formaPagamentoId: string = '0',
  knownFavorecidos?: FavorecidoItem[],
  cpfCnpj?: string
): Promise<string> {
  const cleanName = String(nomeFornecedor || '').trim();
  if (!cleanName) return knownFavorecidos?.[0]?.id && !isTempLocalFavorecidoId(knownFavorecidos[0].id) ? String(knownFavorecidos[0].id) : '1';

  const normFornecedor = cleanName.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const explicitCnpjDigits = String(cpfCnpj || '').replace(/\D/g, '');
  const extractedCnpj = explicitCnpjDigits.length >= 8 ? explicitCnpjDigits : cleanName.replace(/\D/g, '');

  // 1. Check knownFavorecidos if provided (prioridade absoluta para correspondência exata de CPF/CNPJ)
  if (knownFavorecidos && knownFavorecidos.length > 0) {
    if (explicitCnpjDigits.length >= 8) {
      const exactCnpjMatch = knownFavorecidos.find((f) => {
        if (isTempLocalFavorecidoId(f.id)) return false;
        const fCpf = (f.cpfCnpj || '').replace(/\D/g, '');
        return !!fCpf && fCpf === explicitCnpjDigits;
      });
      if (exactCnpjMatch && exactCnpjMatch.id) {
        return String(exactCnpjMatch.id);
      }
    }

    const matched = knownFavorecidos.find((f) => {
      if (isTempLocalFavorecidoId(f.id)) return false;
      const fNomeNorm = f.nome.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
      const fFantasiaNorm = (f.fantasia || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
      const fCpf = (f.cpfCnpj || '').replace(/\D/g, '');
      return (
        fNomeNorm === normFornecedor ||
        fFantasiaNorm === normFornecedor ||
        (fCpf && extractedCnpj && (fCpf === extractedCnpj || fCpf.includes(extractedCnpj) || extractedCnpj.includes(fCpf))) ||
        (normFornecedor.length >= 4 && (fNomeNorm.includes(normFornecedor) || normFornecedor.includes(fNomeNorm)))
      );
    });
    if (matched && matched.id && !isTempLocalFavorecidoId(matched.id)) {
      return String(matched.id);
    }
  }

  // 2. Search Superlógica API for this supplier (se temos CNPJ explícito, priorizar correspondência exata de CNPJ)
  try {
    const searchRes = await fetchFavorecidos(accessToken, idCondominio, {
      search: extractedCnpj.length >= 8 ? extractedCnpj : cleanName,
      forceRefresh: true,
    });
    const list = searchRes.favorecidos || [];

    if (explicitCnpjDigits.length >= 8) {
      const exactCnpjMatch = list.find((f) => {
        if (isTempLocalFavorecidoId(f.id)) return false;
        const fCpf = (f.cpfCnpj || '').replace(/\D/g, '');
        return !!fCpf && fCpf === explicitCnpjDigits;
      });
      if (exactCnpjMatch && exactCnpjMatch.id) {
        return String(exactCnpjMatch.id);
      }
      // Se a busca pelo CNPJ não retornou na primeira chamada, tenta buscar pelo nome e filtrar exatamente pelo CNPJ
      const byNameRes = await fetchFavorecidos(accessToken, idCondominio, {
        search: cleanName,
        itensPorPagina: 100,
        forceRefresh: true,
      });
      const exactCnpjByName = (byNameRes.favorecidos || []).find((f) => {
        if (isTempLocalFavorecidoId(f.id)) return false;
        const fCpf = (f.cpfCnpj || '').replace(/\D/g, '');
        return !!fCpf && fCpf === explicitCnpjDigits;
      });
      if (exactCnpjByName && exactCnpjByName.id) {
        return String(exactCnpjByName.id);
      }
    }

    const matched = list.find((f) => {
      if (isTempLocalFavorecidoId(f.id)) return false;
      const fNomeNorm = f.nome.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
      const fCpf = (f.cpfCnpj || '').replace(/\D/g, '');
      return (
        fNomeNorm === normFornecedor ||
        (fCpf && extractedCnpj && (fCpf === extractedCnpj || fCpf.includes(extractedCnpj))) ||
        (normFornecedor.length >= 4 && fNomeNorm.includes(normFornecedor))
      );
    });

    if (matched && matched.id && !isTempLocalFavorecidoId(matched.id)) {
      return String(matched.id);
    }
    const firstValid = list.find((f) => !isTempLocalFavorecidoId(f.id));
    if (firstValid) {
      return String(firstValid.id);
    }
  } catch (err) {
    console.warn('[resolveOrCreateFavorecidoId] Falha ao pesquisar favorecido:', err);
  }

  // 3. If still not found, automatically register supplier in Superlógica
  try {
    const cadRes = await cadastrarFavorecido(accessToken, {
      idCondominio: idCondominio || '80',
      nome: cleanName.split('(')[0].trim() || cleanName,
      fantasia: cleanName,
      cpfCnpj: extractedCnpj.length >= 11 ? extractedCnpj : undefined,
      tipoContato: '0',
      formaPagamentoId: formaPagamentoId || '0',
    });

    if (cadRes.success && cadRes.favorecido?.id && !isTempLocalFavorecidoId(cadRes.favorecido.id)) {
      return String(cadRes.favorecido.id);
    }

    const reSearch = await fetchFavorecidos(accessToken, idCondominio, {
      search: extractedCnpj.length >= 8 ? extractedCnpj : cleanName,
      forceRefresh: true,
    });
    const reMatched = (reSearch.favorecidos || []).find((f) => {
      if (isTempLocalFavorecidoId(f.id)) return false;
      const fNomeNorm = f.nome.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
      return fNomeNorm === normFornecedor || fNomeNorm.includes(normFornecedor) || normFornecedor.includes(fNomeNorm);
    });
    if (reMatched && reMatched.id && !isTempLocalFavorecidoId(reMatched.id)) {
      return String(reMatched.id);
    }
    const firstReValid = (reSearch.favorecidos || []).find((f) => !isTempLocalFavorecidoId(f.id));
    if (firstReValid) {
      return String(firstReValid.id);
    }
  } catch (cadErr) {
    console.warn('[resolveOrCreateFavorecidoId] Falha ao cadastrar favorecido:', cadErr);
  }

  const fallbackValid = knownFavorecidos?.find((f) => !isTempLocalFavorecidoId(f.id));
  if (fallbackValid) {
    return String(fallbackValid.id);
  }
  return '1';
}

export async function editarFavorecido(
  accessToken: string,
  data: FavorecidoFormData | (Partial<FavorecidoItem> & Record<string, any>)
): Promise<{ success: boolean; data?: any; error?: string; favorecido?: FavorecidoItem }> {
  const baseUrl = getEdgeFunctionUrl();

  const idContato = (data as any).idContato || (data as any).id;
  if (!idContato || isTempLocalFavorecidoId(idContato)) {
    return { success: false, error: 'ID_CONTATO_CON válido é obrigatório para edição do favorecido.' };
  }

  const payload: Record<string, any> = {
    acao: 'editar_favorecido',
    ID_CONTATO_CON: String(idContato),
    ID_CONDOMINIO_COND: data.idCondominio || '80',
    ST_NOME_CON: data.nome?.trim() || '',
    ST_FANTASIA_CON: data.fantasia?.trim() || '',
    ST_CPF_CON: data.cpfCnpj?.trim() || '',
    ST_INSCRICAOMUNICIPAL_CON: data.inscricaoMunicipal?.trim() || '',
    ST_RG_CON: data.rg?.trim() || '',
    ST_ORGAOEMISSOR_CON: data.orgaoEmissor?.trim() || '',
    ST_TELEFONE_CON: data.telefone?.trim() || '',
    ST_FAX_CON: data.celular?.trim() || '',
    ST_EMAIL_CON: data.email?.trim() || '',
    ST_CEP_CON: data.cep?.trim() || '',
    ST_ENDERECO_CON: data.endereco?.trim() || '',
    ST_NUMEROENDERECO_CON: data.numero?.trim() || '',
    ST_COMPLEMENTO_CON: data.complemento?.trim() || '',
    ST_BAIRRO_CON: data.bairro?.trim() || '',
    ST_CIDADE_CON: data.cidade?.trim() || '',
    ST_ESTADO_CON: data.estado?.trim() || '',
    ST_INSS_CON: data.inss?.trim() || '',
    ID_TIPOCONTATO_TCON: data.tipoContato !== undefined ? String(data.tipoContato) : '0',
    ID_FORMA_PAG: data.formaPagamentoId !== undefined ? String(data.formaPagamentoId) : '',
    ST_AGENCIA_CON: data.agencia?.trim() || '',
    ST_BANCO_CON: data.banco?.trim() || '',
    ST_CONTABANCARIA_CON: data.conta?.trim() || '',
    FL_TIPOCONTA_CON: data.tipoConta !== undefined ? String(data.tipoConta) : '',
    ST_OPERACAO_CON: data.operacao?.trim() || '',
  };

  if (data.chavePix) {
    payload['FAVORECIDO_PIX[0][FL_TIPOCHAVE_PIX]'] = data.tipoChavePix !== undefined ? String(data.tipoChavePix) : '1';
    payload['FAVORECIDO_PIX[0][ST_CHAVE_PIX]'] = data.chavePix.trim();
  }

  const updatedFav: FavorecidoItem = {
    id: String(idContato),
    idCondominio: data.idCondominio,
    nome: data.nome?.trim() || '',
    fantasia: data.fantasia?.trim() || undefined,
    cpfCnpj: data.cpfCnpj?.trim() || undefined,
    rg: data.rg?.trim() || undefined,
    orgaoEmissor: data.orgaoEmissor?.trim() || undefined,
    inscricaoMunicipal: data.inscricaoMunicipal?.trim() || undefined,
    inss: data.inss?.trim() || undefined,
    telefone: data.telefone?.trim() || undefined,
    celular: data.celular?.trim() || undefined,
    email: data.email?.trim() || undefined,
    cep: data.cep?.trim() || undefined,
    endereco: data.endereco?.trim() || undefined,
    numero: data.numero?.trim() || undefined,
    complemento: data.complemento?.trim() || undefined,
    bairro: data.bairro?.trim() || undefined,
    cidade: data.cidade?.trim() || undefined,
    estado: data.estado?.trim() || undefined,
    tipoContato: data.tipoContato || '0',
    formaPagamentoId: data.formaPagamentoId,
    banco: data.banco?.trim() || undefined,
    agencia: data.agencia?.trim() || undefined,
    conta: data.conta?.trim() || undefined,
    tipoConta: data.tipoConta,
    operacao: data.operacao?.trim() || undefined,
    chavePix: data.chavePix?.trim() || undefined,
    tipoChavePix: data.tipoChavePix,
  };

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

    const rawText = await res.text().catch(() => '');
    let resJson: any = {};
    if (rawText.trim()) {
      try {
        resJson = JSON.parse(rawText);
      } catch {
        resJson = { rawText: rawText.trim() };
      }
    }
    const slError = extractSuperlogicaStatusError(resJson);

    if (res.ok && !slError) {
      removeLocalFavorecido();
      globalFavorecidosCatalogTimestamp = 0;
      clearFavorecidosSearchCache();
      upsertGlobalFavorecidosCatalog([updatedFav]);
      return { success: true, data: resJson, favorecido: updatedFav };
    } else {
      const msg =
        slError ||
        resJson?.msg ||
        resJson?.message ||
        resJson?.error ||
        (typeof resJson?.rawText === 'string' && resJson.rawText.length > 0
          ? resJson.rawText.slice(0, 200)
          : `Erro HTTP ${res.status} ao editar favorecido na Superlógica`);
      return { success: false, error: msg, data: resJson };
    }
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Erro de conexão ao editar favorecido na Superlógica.',
    };
  }
}

/**
 * Converte a resposta da API Superlógica para ImpostoItem[]
 */
export function parseImpostosResponse(data: any): ImpostoItem[] {
  if (!data) return [];
  const list = Array.isArray(data)
    ? data
    : data.data && Array.isArray(data.data)
    ? data.data
    : data.impostos && Array.isArray(data.impostos)
    ? data.impostos
    : [];

  const result: ImpostoItem[] = [];

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const id = String(
      item.ID_RV2_COD_IMP ||
        item.id_rv2_cod_imp ||
        item.ID_IMPOSTO_IMP ||
        item.id_imposto ||
        item.ID_IMPOSTO ||
        item.id ||
        ''
    ).trim();

    const nome = String(
      item.ST_RV2_NOME_IMP ||
        item.st_rv2_nome_imp ||
        item.ST_NOME_IMP ||
        item.st_nome_imp ||
        item.nome ||
        item.descricao ||
        item.label ||
        ''
    ).trim();

    if (!id && !nome) continue;

    const aliquotaRaw =
      item.nm_rv2_aliquota_imp ??
      item.NM_RV2_ALIQUOTA_IMP ??
      item.NM_RV2_ALIQUOTA_CIMP ??
      item.nm_rv2_aliquota_cimp ??
      item.aliquota ??
      item.VL_ALIQUOTA_IMP ??
      item.taxa;
    const aliquota = aliquotaRaw !== undefined ? parseFloat(String(aliquotaRaw).replace(',', '.')) : undefined;

    result.push({
      id: id || String(result.length + 1),
      nome: nome || `Imposto ${id}`,
      aliquota: isNaN(aliquota as number) ? undefined : aliquota,
      raw: item,
    });
  }

  // Se a API não retornou dados, lista canônica com os IDs oficiais da Superlógica (RV2)
  if (result.length === 0) {
    return [
      { id: '2', nome: 'ISS', aliquota: 5 },
      { id: '3', nome: 'PIS/COFINS/CSLL', aliquota: 4.65 },
      { id: '1', nome: 'INSS', aliquota: 11 },
      { id: '5', nome: 'IRRF', aliquota: 1.5 },
    ];
  }

  return result;
}

/**
 * Busca a lista de impostos da Superlógica (GET /impostos)
 */
export async function fetchImpostos(
  accessToken: string,
  options?: { search?: string; forceRefresh?: boolean }
): Promise<{ impostos: ImpostoItem[]; error?: string }> {
  const cacheKey = `impostos_${options?.search || 'all'}`;
  if (!options?.forceRefresh) {
    const cached = getCached<ImpostoItem[]>(cacheKey);
    if (cached && cached.length > 0) {
      return { impostos: cached };
    }
  }

  const baseUrl = getEdgeFunctionUrl();
  const headers = {
    'Content-Type': 'application/json',
    apikey: DEFAULT_SUPABASE_ANON_KEY,
    Authorization: `Bearer ${accessToken || DEFAULT_SUPABASE_ANON_KEY}`,
  };

  try {
    const params = new URLSearchParams({ acao: 'impostos' });
    if (options?.search) params.set('pesquisa', options.search);

    const res = await fetch(`${baseUrl}?${params.toString()}`, { method: 'GET', headers });
    if (res.ok) {
      const json = await res.json();
      const impostos = parseImpostosResponse(json);
      if (impostos.length > 0) {
        setCached(cacheKey, impostos);
      }
      return { impostos };
    }
  } catch (err: any) {
    console.warn('[Superlógica Impostos] Erro ao buscar impostos:', err);
  }

  const fallbackList: ImpostoItem[] = [
    { id: '2', nome: 'ISS', aliquota: 5 },
    { id: '3', nome: 'PIS/COFINS/CSLL', aliquota: 4.65 },
    { id: '1', nome: 'INSS', aliquota: 11 },
    { id: '5', nome: 'IRRF', aliquota: 1.5 },
  ];
  return { impostos: fallbackList };
}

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





