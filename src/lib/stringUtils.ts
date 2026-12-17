/**
 * Normaliza textos para busca flexível:
 * Remove acentos, caracteres especiais diacríticos e converte para minúsculas.
 * Exemplo: "Ministério" -> "ministerio", "São Paulo" -> "sao paulo"
 */
export function normalizeSearchText(str: string | null | undefined): string {
  if (!str) return '';
  return String(str)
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

/**
 * Remove condomínios ocultos (como "000 Ebac") e ordena por ordem crescente do código do cliente.
 */
export function sortCondominiosByClientCode<T extends SearchableCondominio>(condominios: T[]): T[] {
  return [...(condominios || [])]
    .filter((c) => !isHiddenCondominio(c))
    .sort((a, b) => {
      const codeA = extractCondominioClientCodeNumber(a);
      const codeB = extractCondominioClientCodeNumber(b);
      if (codeA !== null && codeB !== null && codeA !== codeB) {
        return codeA - codeB;
      }
      if (codeA !== null && codeB === null) return -1;
      if (codeA === null && codeB !== null) return 1;
      return (a.nome || '').localeCompare(b.nome || '', 'pt-BR', {
        numeric: true,
        sensitivity: 'base',
      });
    });
}

/**
 * Filtra e ordena condomínios na busca priorizando correspondência exata do código de 3 dígitos
 * no topo da lista (posição 0), seguido por prefixo do código e demais correspondências.
 * Sem termo de busca, retorna os condomínios visíveis ordenados pelo código do cliente.
 */
export function filterAndSortCondominios<T extends SearchableCondominio>(
  condominios: T[],
  rawQuery: string
): T[] {
  const visibleSorted = sortCondominiosByClientCode(condominios);
  const trimmed = (rawQuery || '').trim();
  if (!trimmed) return visibleSorted;

  const q = normalizeSearchText(trimmed);
  const qNum = trimmed.replace(/\D/g, '');
  const isExactThreeDigits = /^\d{3}$/.test(trimmed);
  const isOnlyDigits = /^\d+$/.test(trimmed);

  const matched = visibleSorted.filter((c) => {
    const nome = normalizeSearchText(c.nome);
    const fantasia = normalizeSearchText(c.fantasia);
    const id = String(c.id || '').trim().toLowerCase();
    const codigo = String(c.codigo || '').trim().toLowerCase();
    const cnpj = (c.cnpj || '').replace(/\D/g, '');

    return (
      nome.includes(q) ||
      fantasia.includes(q) ||
      id === q ||
      id.includes(q) ||
      codigo.includes(q) ||
      (qNum.length > 0 && cnpj.includes(qNum))
    );
  });

  const getRank = (c: T): number => {
    const code3 = extractCondominioCode3(c);
    const idStr = String(c.id || '').trim();
    const codigoStr = String(c.codigo || '').trim();
    const nomeNorm = normalizeSearchText(c.nome);
    const fantasiaNorm = normalizeSearchText(c.fantasia);

    // Prioridade máxima: correspondência exata do código de 3 dígitos do condomínio
    if (isExactThreeDigits && code3 === trimmed) return 0;
    if (isOnlyDigits && code3 === trimmed) return 0;

    // Segunda prioridade: código de 3 dígitos começa com os dígitos digitados (ex: "00" ou "34")
    if (isOnlyDigits && code3 !== null && code3.startsWith(trimmed)) return 1;

    // Terceira prioridade: correspondência exata no campo codigo/id da API
    if (codigoStr === trimmed || idStr === trimmed) return 2;

    // Quarta prioridade: nome ou fantasia começa com o termo pesquisado
    if (nomeNorm.startsWith(q) || fantasiaNorm.startsWith(q)) return 3;

    return 4;
  };

  return matched
    .map((item, idx) => ({ item, idx, rank: getRank(item) }))
    .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.idx - b.idx))
    .map((entry) => entry.item);
}

