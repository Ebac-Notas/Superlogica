import { getEdgeFunctionUrl, DEFAULT_SUPABASE_ANON_KEY } from '../supabase';
import { queuedSuperlogicaFetch as fetch } from '../superlogicaQueue';
import { FavorecidoItem, FavorecidoFormData } from '../../types';
import { useDebugStore } from '../debugStore';
import { superlogicaCache } from './core';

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

export function extractSuperlogicaStatusError(resJson: any): string | null {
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
  superlogicaCache.deleteByPrefix('favorecidos_');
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

