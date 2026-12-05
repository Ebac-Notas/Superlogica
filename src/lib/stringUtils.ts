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
 * Filtra e ordena condomínios na busca priorizando correspondência exata do código de 3 dígitos
 * no topo da lista (posição 0), seguido por prefixo do código e demais correspondências.
 */
export function filterAndSortCondominios<T extends SearchableCondominio>(
  condominios: T[],
  rawQuery: string
): T[] {
  const trimmed = (rawQuery || '').trim();
  if (!trimmed) return condominios;

  const q = normalizeSearchText(trimmed);
  const qNum = trimmed.replace(/\D/g, '');
  const isExactThreeDigits = /^\d{3}$/.test(trimmed);
  const isOnlyDigits = /^\d+$/.test(trimmed);

  const matched = condominios.filter((c) => {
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

