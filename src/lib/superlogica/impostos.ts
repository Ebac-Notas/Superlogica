import { getEdgeFunctionUrl, DEFAULT_SUPABASE_ANON_KEY } from '../supabase';
import { queuedSuperlogicaFetch as fetch } from '../superlogicaQueue';
import { ImpostoItem } from '../../types';
import { useDebugStore } from '../debugStore';
import { getCached, setCached } from './core';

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

