import { getEdgeFunctionUrl } from '../supabase';
import { queuedSuperlogicaFetch as fetch } from '../superlogicaQueue';
import { CondominioItem } from '../../types';
import { useDebugStore } from '../debugStore';
import {
  isHiddenCondominio,
  isTestCondominio888,
  sortCondominiosByClientCode,
} from '../stringUtils';
import {
  registerCondominiosClosingDates,
  getCondominioClosingDateIso,
  hasCondominioClosingDateCached,
  setCondominioClosingDateIso,
  parseClosingOrApiDateToIso,
} from '../closingDateGuard';
import { getSuperlogicaHeaders, getCached, setCached } from './core';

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

