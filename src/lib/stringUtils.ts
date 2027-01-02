const NON_ASCII_RE = /[^\x00-\x7f]/;

/**
 * Normaliza textos para busca flexível:
 * Remove acentos, caracteres especiais diacríticos e converte para minúsculas.
 * Exemplo: "Ministério" -> "ministerio", "São Paulo" -> "sao paulo"
 */
export function normalizeSearchText(str: string | null | undefined): string {
  if (!str) return '';
  const raw = String(str);
  if (!NON_ASCII_RE.test(raw)) {
    return raw.toLowerCase().trim();
  }
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export interface SearchableCondominio {
  id: string;
  nome: string;
  fantasia?: string;
  codigo?: string;
  cnpj?: string;
}

/**
 * Extrai o código numérico de 3 dígitos do início do nome/fantasia/código do condomínio.
 * Exemplo: "343 Condomínio do SMPW 20..." -> "343", "003 Condomínio..." -> "003"
 */
export function extractCondominioCode3(c: SearchableCondominio): string | null {
  const fromNome = (c.nome || '').trim().match(/^(\d{3})(?=\D|$)/);
  if (fromNome) return fromNome[1];
  const fromFantasia = (c.fantasia || '').trim().match(/^(\d{3})(?=\D|$)/);
  if (fromFantasia) return fromFantasia[1];
  const cod = String(c.codigo || '').trim();
  if (/^\d{3}$/.test(cod)) return cod;
  return null;
}

/**
 * Retorna true para condomínios internos que devem ficar ocultos em todo o sistema (ex.: "000 Ebac").
 */
export function isHiddenCondominio(c: SearchableCondominio | null | undefined): boolean {
  if (!c) return false;
  const code3 = extractCondominioCode3(c);
  const combined = `${normalizeSearchText(c.nome)} ${normalizeSearchText(c.fantasia)}`;
  if (code3 === '000' && combined.includes('ebac')) return true;
  if (/\b000\b/.test(combined) && combined.includes('ebac')) return true;
  return false;
}

/**
 * Retorna true para o condomínio de testes (código 888).
 */
export function isTestCondominio888(
  c?: SearchableCondominio | null,
  fallbackNome?: string | null
): boolean {
  if (c) {
    const code3 = extractCondominioCode3(c);
    if (code3 === '888') return true;
    const codeNum = extractCondominioClientCodeNumber(c);
    if (codeNum === 888) return true;
    const idClean = String(c.id || '').trim();
    const codClean = String(c.codigo || '').trim();
    if (codClean === '888') return true;
    const combined = `${normalizeSearchText(c.nome)} ${normalizeSearchText(c.fantasia)}`;
    if (/\b888\b/.test(combined)) return true;
    if (idClean === '888' && combined.includes('test')) return true;
  }
  if (fallbackNome) {
    const norm = normalizeSearchText(fallbackNome);
    if (/^0*888(?=\D|$)/.test(norm) || /\b888\b/.test(norm)) return true;
  }
  return false;
}

/**
 * Lista negra de códigos de condomínios (3 dígitos) cujas despesas não devem ser
 * liquidadas automaticamente nos módulos importadores/lançamento de DARF e FGTS,
 * exceto quando o usuário marcar explicitamente "Liquidar também lista negra".
 * (Mantida em código por enquanto; estruturada para futura configuração via Supabase.)
 */
export const CONDOMINIOS_LISTA_NEGRA_LIQUIDACAO: readonly string[] = [
  '020',
  '138',
  '225',
  '282',
  '290',
  '305',
  '308',
  '309',
  '310',
  '311',
  '312',
  '313',
  '326',
  '332',
  '337',
  '344',
  '345',
];

const CONDOMINIOS_LISTA_NEGRA_LIQUIDACAO_SET = new Set(
  CONDOMINIOS_LISTA_NEGRA_LIQUIDACAO.map((code) => code.trim().padStart(3, '0'))
);

/**
 * Verifica se o condomínio pertence à lista negra de liquidação automática (DARF/FGTS).
 */
export function isCondominioNaListaNegraLiquidacao(
  cond?: SearchableCondominio | null,
  fallbackNome?: string | null
): boolean {
  if (cond) {
    const code3 = extractCondominioCode3(cond);
    if (code3 && CONDOMINIOS_LISTA_NEGRA_LIQUIDACAO_SET.has(code3)) return true;
    const codeNum = extractCondominioClientCodeNumber(cond);
    if (
      codeNum !== null &&
      CONDOMINIOS_LISTA_NEGRA_LIQUIDACAO_SET.has(String(codeNum).padStart(3, '0'))
    ) {
      return true;
    }
  }
  if (fallbackNome) {
    const match = String(fallbackNome).trim().match(/^(\d{1,3})(?=\D|$)/);
    if (match && CONDOMINIOS_LISTA_NEGRA_LIQUIDACAO_SET.has(match[1].padStart(3, '0'))) {
      return true;
    }
  }
  return false;
}

/**
 * Extrai o número inteiro do código do cliente para ordenação crescente (001, 002, 003, ...).
 */
export function extractCondominioClientCodeNumber(c: SearchableCondominio): number | null {
  const code3 = extractCondominioCode3(c);
  if (code3 !== null) {
    const n = parseInt(code3, 10);
    if (Number.isFinite(n)) return n;
  }
  const fromNome = (c.nome || '').trim().match(/^(\d{1,5})(?=\D|$)/);
  if (fromNome) {
    const n = parseInt(fromNome[1], 10);
    if (Number.isFinite(n)) return n;
  }
  const fromFantasia = (c.fantasia || '').trim().match(/^(\d{1,5})(?=\D|$)/);
  if (fromFantasia) {
    const n = parseInt(fromFantasia[1], 10);
    if (Number.isFinite(n)) return n;
  }
  const cod = String(c.codigo || '').trim();
  if (/^\d+$/.test(cod)) {
    const n = parseInt(cod, 10);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

interface IndexedCondominio<T extends SearchableCondominio> {
  item: T;
  code3: string | null;
  codeNum: number | null;
  nomeNorm: string;
  fantasiaNorm: string;
  idStr: string;
  idLower: string;
  codigoStr: string;
  codigoLower: string;
  cnpjDigits: string;
}

interface CondominioIndexCache<T extends SearchableCondominio> {
  entries: IndexedCondominio<T>[];
  sortedItems: T[];
}

const condominioIndexCache = new WeakMap<
  readonly SearchableCondominio[],
  CondominioIndexCache<SearchableCondominio>
>();

function getOrBuildCondominioIndex<T extends SearchableCondominio>(
  condominios: T[]
): CondominioIndexCache<T> {
  if (!condominios || condominios.length === 0) {
    return { entries: [], sortedItems: [] };
  }

  const cached = condominioIndexCache.get(condominios);
  if (cached) {
    return cached as CondominioIndexCache<T>;
  }

  const entries: IndexedCondominio<T>[] = [];
  for (let i = 0; i < condominios.length; i++) {
    const c = condominios[i];
    if (!c) continue;
    const code3 = extractCondominioCode3(c);
    const nomeNorm = normalizeSearchText(c.nome);
    const fantasiaNorm = normalizeSearchText(c.fantasia);

    // Mesma lógica de isHiddenCondominio sem recomputar normalizações
    const combined = `${nomeNorm} ${fantasiaNorm}`;
    if (
      (code3 === '000' && combined.includes('ebac')) ||
      (/\b000\b/.test(combined) && combined.includes('ebac'))
    ) {
      continue;
    }

    const idStr = String(c.id || '').trim();
    const codigoStr = String(c.codigo || '').trim();

    entries.push({
      item: c,
      code3,
      codeNum: extractCondominioClientCodeNumber(c),
      nomeNorm,
      fantasiaNorm,
      idStr,
      idLower: idStr.toLowerCase(),
      codigoStr,
      codigoLower: codigoStr.toLowerCase(),
      cnpjDigits: (c.cnpj || '').replace(/\D/g, ''),
    });
  }

  entries.sort((a, b) => {
    if (a.codeNum !== null && b.codeNum !== null && a.codeNum !== b.codeNum) {
      return a.codeNum - b.codeNum;
    }
    if (a.codeNum !== null && b.codeNum === null) return -1;
    if (a.codeNum === null && b.codeNum !== null) return 1;
    return (a.item.nome || '').localeCompare(b.item.nome || '', 'pt-BR', {
      numeric: true,
      sensitivity: 'base',
    });
  });

  const sortedItems = entries.map((e) => e.item);
  const built: CondominioIndexCache<T> = { entries, sortedItems };
  condominioIndexCache.set(condominios, built as CondominioIndexCache<SearchableCondominio>);
  return built;
}

/**
 * Remove condomínios ocultos (como "000 Ebac") e ordena por ordem crescente do código do cliente.
 */
export function sortCondominiosByClientCode<T extends SearchableCondominio>(condominios: T[]): T[] {
  return getOrBuildCondominioIndex(condominios).sortedItems.slice();
}

/**
 * Filtra e ordena condomínios na busca priorizando correspondência exata do código de 3 dígitos
 * no topo da lista (posição 0), seguido por prefixo do código e demais correspondências.
 * Sem termo de busca, retorna os condomínios visíveis ordenados pelo código do cliente.
 * Utiliza pré-indexação em WeakMap + bucket sort linear O(N) para fluidez em CPUs lentas.
 */
export function filterAndSortCondominios<T extends SearchableCondominio>(
  condominios: T[],
  rawQuery: string
): T[] {
  const index = getOrBuildCondominioIndex(condominios);
  const trimmed = (rawQuery || '').trim();
  if (!trimmed) return index.sortedItems.slice();

  const q = normalizeSearchText(trimmed);
  const qNum = trimmed.replace(/\D/g, '');
  const isExactThreeDigits = /^\d{3}$/.test(trimmed);
  const isOnlyDigits = /^\d+$/.test(trimmed);

  // 5 baldes de prioridade (0..4) preservam a ordenação relativa original em tempo linear O(N)
  const b0: T[] = [];
  const b1: T[] = [];
  const b2: T[] = [];
  const b3: T[] = [];
  const b4: T[] = [];

  const entries = index.entries;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const isMatch =
      e.nomeNorm.includes(q) ||
      e.fantasiaNorm.includes(q) ||
      e.idLower === q ||
      e.idLower.includes(q) ||
      e.codigoLower.includes(q) ||
      (qNum.length > 0 && e.cnpjDigits.includes(qNum));

    if (!isMatch) continue;

    if ((isExactThreeDigits && e.code3 === trimmed) || (isOnlyDigits && e.code3 === trimmed)) {
      b0.push(e.item);
    } else if (isOnlyDigits && e.code3 !== null && e.code3.startsWith(trimmed)) {
      b1.push(e.item);
    } else if (e.codigoStr === trimmed || e.idStr === trimmed) {
      b2.push(e.item);
    } else if (e.nomeNorm.startsWith(q) || e.fantasiaNorm.startsWith(q)) {
      b3.push(e.item);
    } else {
      b4.push(e.item);
    }
  }

  return [...b0, ...b1, ...b2, ...b3, ...b4];
}


