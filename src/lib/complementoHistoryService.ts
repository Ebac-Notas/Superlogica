import { DespesaItem } from '../types';
import { fetchDespesas, isValidAnalyticalAccountCode } from './superlogica';
import {
  extractRealComplementFromDespesa,
  isComplementEqualToCategory,
} from './recurrentExpensesService';
import { normalizeSearchText } from './stringUtils';

export interface ComplementoSuggestionItem {
  text: string;
  scope: 'condominio' | 'outros';
  count: number;
  lastUsedAt: string;
}

export interface AccountSuggestionItem {
  contaContabil: string;
  scope: 'condominio' | 'outros';
  count: number;
  lastUsedAt: string;
}

interface ComplementoBucket {
  normalized: string;
  count: number;
  lastUsedAt: string;
  variantCounts: Map<string, number>;
}

interface AccountUsageBucket {
  contaContabil: string;
  occurrenceIds: Set<string>;
  lastUsedAt: string;
}

const HISTORY_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutos

// contaCode -> idCondominio -> normalizedComplemento -> ComplementoBucket
const indexByContaAndCondo = new Map<string, Map<string, Map<string, ComplementoBucket>>>();
// supplierKey (cnpj:..., contato:..., nome:...) -> idCondominio -> contaCode -> AccountUsageBucket
const indexBySupplierAndCondo = new Map<string, Map<string, Map<string, AccountUsageBucket>>>();
// Deduplicação por ocorrência real para não inflar contagens ao re-ingerir despesas já indexadas
const ingestedOccurrenceKeys = new Set<string>();

const condoFetchedAt = new Map<string, number>();
const condoInFlight = new Map<string, Promise<void>>();
let globalFetchedAt = 0;
let globalInFlight: Promise<void> | null = null;
let indexVersion = 0;
const listeners = new Set<() => void>();

function notifyListeners(): void {
  indexVersion += 1;
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // ignore listener errors
    }
  });
}

export function getComplementoIndexVersion(): number {
  return indexVersion;
}

export function subscribeComplementoHistory(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function normalizeContaCode(code?: string): string {
  const clean = String(code || '').trim();
  if (!clean) return '';
  if (isValidAnalyticalAccountCode(clean)) return clean;
  return clean;
}

function normalizeComplementKey(text: string): string {
  return normalizeSearchText(text).replace(/\s+/g, ' ').trim();
}

function isExpenseAnalyticalCode(code?: string): boolean {
  const clean = String(code || '').trim();
  if (!clean || !isValidAnalyticalAccountCode(clean)) return false;
  if (clean === '1' || clean === '01' || clean.startsWith('1.') || clean.startsWith('01.')) {
    return false;
  }
  return true;
}

function buildSupplierKeys(params: {
  idContato?: string;
  cpfCnpj?: string;
  fornecedor?: string;
  extraNames?: string[];
}): string[] {
  const keys = new Set<string>();

  const digits = String(params.cpfCnpj || '').replace(/\D/g, '');
  if (digits.length >= 11) {
    keys.add(`cnpj:${digits}`);
  }

  const cleanContato = String(params.idContato || '').trim();
  if (/^\d+$/.test(cleanContato) && cleanContato !== '0') {
    keys.add(`contato:${cleanContato}`);
  }

  const allNames = [params.fornecedor || '', ...(params.extraNames || [])];
  for (const name of allNames) {
    const norm = normalizeSearchText(String(name || '')).replace(/\s+/g, ' ').trim();
    if (norm.length >= 2) {
      keys.add(`nome:${norm}`);
    }
  }

  return Array.from(keys);
}

function addSupplierAccountToIndex(params: {
  occurrenceKey: string;
  idCondominio: string;
  supplierKeys: string[];
  contaCode: string;
  date?: string;
}): boolean {
  const { occurrenceKey, idCondominio, supplierKeys, contaCode, date } = params;
  const cleanConta = String(contaCode || '').trim();
  if (!isExpenseAnalyticalCode(cleanConta) || supplierKeys.length === 0) return false;

  const condoKey = String(idCondominio || '0').trim() || '0';
  const cleanDate = String(date || '').trim();
  let changed = false;

  for (const sKey of supplierKeys) {
    let condoMap = indexBySupplierAndCondo.get(sKey);
    if (!condoMap) {
      condoMap = new Map<string, Map<string, AccountUsageBucket>>();
      indexBySupplierAndCondo.set(sKey, condoMap);
    }

    let accMap = condoMap.get(condoKey);
    if (!accMap) {
      accMap = new Map<string, AccountUsageBucket>();
      condoMap.set(condoKey, accMap);
    }

    let bucket = accMap.get(cleanConta);
    if (!bucket) {
      bucket = {
        contaContabil: cleanConta,
        occurrenceIds: new Set<string>(),
        lastUsedAt: '',
      };
      accMap.set(cleanConta, bucket);
    }

    if (!bucket.occurrenceIds.has(occurrenceKey)) {
      bucket.occurrenceIds.add(occurrenceKey);
      changed = true;
    }

    if (cleanDate && (!bucket.lastUsedAt || cleanDate > bucket.lastUsedAt)) {
      bucket.lastUsedAt = cleanDate;
    }
  }

  return changed;
}

function extractSupplierKeysFromDespesa(despesa: DespesaItem): string[] {
  const raw = (despesa.raw || {}) as Record<string, any>;
  const idContato = String(
    despesa.idContato ||
      raw.id_contato_con ||
      raw.ID_CONTATO_CON ||
      raw.id_favorecido_con ||
      raw.ID_FAVORECIDO_CON ||
      ''
  ).trim();

  const cpfCnpj = String(
    despesa.cpfCnpjFornecedor ||
      raw.st_cpf_con ||
      raw.ST_CPF_CON ||
      raw.st_cnpj_con ||
      raw.ST_CNPJ_CON ||
      raw.st_cpfcnpjrecebedor_con ||
      raw.ST_CPFCNPJRECEBEDOR_CON ||
      raw.st_cnpj_fav ||
      raw.ST_CNPJ_FAV ||
      raw.st_cpf_fav ||
      raw.ST_CPF_FAV ||
      ''
  ).trim();

  const extraNames = [
    String(raw.st_nome_con || raw.ST_NOME_CON || ''),
    String(raw.st_fantasia_con || raw.ST_FANTASIA_CON || ''),
    String(raw.st_nomerecebedor_fav || raw.ST_NOMERECEBEDOR_FAV || ''),
    String(raw.st_favorecido_fav || raw.ST_FAVORECIDO_FAV || ''),
    String(raw.st_favorecido_des || raw.ST_FAVORECIDO_DES || ''),
  ].filter(Boolean);

  return buildSupplierKeys({
    idContato,
    cpfCnpj,
    fornecedor: despesa.fornecedor,
    extraNames,
  });
}

function extractAccountCodesFromDespesa(
  despesa: DespesaItem
): Array<{ contaCode: string; apKey: string }> {
  const results: Array<{ contaCode: string; apKey: string }> = [];
  const raw = (despesa.raw || {}) as Record<string, any>;

  const structuredApros = (despesa.apropriacoes || []).filter((a) => a && !a.especial);
  if (structuredApros.length > 0) {
    structuredApros.forEach((ap, idx) => {
      const code = normalizeContaCode(ap.contaContabil || despesa.contaContabil);
      if (isExpenseAnalyticalCode(code)) {
        results.push({ contaCode: code, apKey: `s_${idx}_${code}` });
      }
    });
  }

  if (results.length === 0) {
    const rawApro = raw.apropriacao ?? raw.APROPRIACAO;
    const rawAproArr: any[] = Array.isArray(rawApro)
      ? rawApro
      : rawApro && typeof rawApro === 'object'
        ? Object.values(rawApro)
        : [];
    rawAproArr.forEach((ap: any, idx: number) => {
      if (!ap || String(ap.fl_especial_apro ?? ap.FL_ESPECIAL_APRO ?? '0') === '1') return;
      const code = normalizeContaCode(
        ap.st_conta_cont || ap.ST_CONTA_CONT || despesa.contaContabil
      );
      if (isExpenseAnalyticalCode(code)) {
        results.push({ contaCode: code, apKey: `r_${idx}_${code}` });
      }
    });
  }

  if (results.length === 0) {
    const mainCode = normalizeContaCode(
      despesa.contaContabil || raw.st_conta_cont || raw.ST_CONTA_CONT || ''
    );
    if (isExpenseAnalyticalCode(mainCode)) {
      results.push({ contaCode: mainCode, apKey: `main_${mainCode}` });
    }
  }

  return results;
}

function getBestDisplayText(bucket: ComplementoBucket): string {
  let bestText = '';
  let bestCount = -1;
  bucket.variantCounts.forEach((cnt, variant) => {
    if (cnt > bestCount) {
      bestCount = cnt;
      bestText = variant;
    }
  });
  return bestText;
}

function addEntryToIndex(params: {
  occurrenceKey: string;
  idCondominio: string;
  contaCode: string;
  complemento: string;
  date?: string;
}): boolean {
  const { occurrenceKey, idCondominio, contaCode, complemento, date } = params;
  const cleanConta = normalizeContaCode(contaCode);
  const cleanText = String(complemento || '').replace(/\s+/g, ' ').trim();
  if (!cleanConta || !cleanText) return false;

  const normComp = normalizeComplementKey(cleanText);
  if (!normComp) return false;

  if (ingestedOccurrenceKeys.has(occurrenceKey)) {
    return false;
  }
  ingestedOccurrenceKeys.add(occurrenceKey);

  const condoKey = String(idCondominio || '0').trim() || '0';
  let condoMap = indexByContaAndCondo.get(cleanConta);
  if (!condoMap) {
    condoMap = new Map<string, Map<string, ComplementoBucket>>();
    indexByContaAndCondo.set(cleanConta, condoMap);
  }

  let compMap = condoMap.get(condoKey);
  if (!compMap) {
    compMap = new Map<string, ComplementoBucket>();
    condoMap.set(condoKey, compMap);
  }

  let bucket = compMap.get(normComp);
  if (!bucket) {
    bucket = {
      normalized: normComp,
      count: 0,
      lastUsedAt: '',
      variantCounts: new Map<string, number>(),
    };
    compMap.set(normComp, bucket);
  }

  bucket.count += 1;
  bucket.variantCounts.set(cleanText, (bucket.variantCounts.get(cleanText) || 0) + 1);

  const cleanDate = String(date || '').trim();
  if (cleanDate && (!bucket.lastUsedAt || cleanDate > bucket.lastUsedAt)) {
    bucket.lastUsedAt = cleanDate;
  }

  return true;
}

function extractAccountComplementPairsFromDespesa(
  despesa: DespesaItem,
  knownCategoryNames?: string[]
): Array<{ contaCode: string; complemento: string; apKey: string }> {
  const pairs: Array<{ contaCode: string; complemento: string; apKey: string }> = [];
  const raw = despesa.raw || {};
  const baseCatNames = [
    ...(knownCategoryNames || []),
    despesa.descricaoConta || '',
    String(raw.st_descricao_cont || raw.ST_DESCRICAO_CONT || ''),
  ].filter(Boolean);

  // 1. Extrair de TODAS as apropriações estruturadas (não apenas a primeira)
  const structuredApros = (despesa.apropriacoes || []).filter((a) => a && !a.especial);
  if (structuredApros.length > 0) {
    structuredApros.forEach((ap, idx) => {
      const contaCode = normalizeContaCode(ap.contaContabil || despesa.contaContabil);
      const comp = String(ap.complemento || '').trim();
      if (!contaCode || !comp) return;
      const catNames = [...baseCatNames, ap.descricaoConta || ''].filter(Boolean);
      if (isComplementEqualToCategory(comp, ap.descricaoConta || despesa.descricaoConta, catNames)) {
        return;
      }
      pairs.push({ contaCode, complemento: comp, apKey: `s_${idx}_${contaCode}` });
    });
  }

  // 2. Complementar com apropriações brutas da API caso alguma não tenha sido mapeada acima
  if (pairs.length === 0) {
    const rawApro = raw.apropriacao ?? raw.APROPRIACAO;
    const rawAproArr: any[] = Array.isArray(rawApro)
      ? rawApro
      : rawApro && typeof rawApro === 'object'
        ? Object.values(rawApro)
        : [];
    rawAproArr.forEach((ap: any, idx: number) => {
      if (!ap || String(ap.fl_especial_apro ?? ap.FL_ESPECIAL_APRO ?? '0') === '1') return;
      const contaCode = normalizeContaCode(
        ap.st_conta_cont || ap.ST_CONTA_CONT || despesa.contaContabil
      );
      const comp = String(
        ap.st_complemento_apro || ap.ST_COMPLEMENTO_APRO || ''
      ).trim();
      if (!contaCode || !comp) return;
      const desc = String(ap.st_descricao_cont || ap.ST_DESCRICAO_CONT || despesa.descricaoConta || '');
      const catNames = [...baseCatNames, desc].filter(Boolean);
      if (isComplementEqualToCategory(comp, desc, catNames)) return;
      pairs.push({ contaCode, complemento: comp, apKey: `r_${idx}_${contaCode}` });
    });
  }

  // 3. Fallback para o complemento principal da despesa quando não há array de apropriações detalhado
  if (pairs.length === 0) {
    const contaCode = normalizeContaCode(
      despesa.contaContabil || raw.st_conta_cont || raw.ST_CONTA_CONT || ''
    );
    const comp = extractRealComplementFromDespesa(despesa, knownCategoryNames);
    if (contaCode && comp) {
      pairs.push({ contaCode, complemento: comp, apKey: `main_${contaCode}` });
    }
  }

  return pairs;
}

/**
 * Indexa uma lista de despesas reais da API Superlógica no índice histórico de complementos.
 * Seguro para chamar repetidamente: deduplica por ocorrência real da despesa/apropriação.
 */
export function ingestDespesasIntoComplementoIndex(
  despesas: DespesaItem[],
  knownCategoryNames?: string[]
): void {
  if (!despesas || despesas.length === 0) return;

  let changed = false;
  for (const d of despesas) {
    if (!d) continue;
    const idCondo = String(d.idCondominio || d.raw?.id_condominio_cond || '0').trim() || '0';
    const baseExpId = String(d.idParcela || d.idDespesa || d.id || '').trim();
    if (!baseExpId) continue;

    const dateStr = d.vencimento || d.dataDespesa || '';
    const pairs = extractAccountComplementPairsFromDespesa(d, knownCategoryNames);

    for (const pair of pairs) {
      const occKey = `${idCondo}::${baseExpId}::${pair.apKey}`;
      const added = addEntryToIndex({
        occurrenceKey: occKey,
        idCondominio: idCondo,
        contaCode: pair.contaCode,
        complemento: pair.complemento,
        date: dateStr,
      });
      if (added) changed = true;
    }

    // Indexar também o vínculo Fornecedor -> Condomínio -> Conta Analítica usando o mesmo histórico real
    const supplierKeys = extractSupplierKeysFromDespesa(d);
    if (supplierKeys.length > 0) {
      const accountEntries = extractAccountCodesFromDespesa(d);
      for (const acc of accountEntries) {
        const occKey = `${idCondo}::${baseExpId}::${acc.apKey}`;
        const addedAcc = addSupplierAccountToIndex({
          occurrenceKey: occKey,
          idCondominio: idCondo,
          supplierKeys,
          contaCode: acc.contaCode,
          date: dateStr,
        });
        if (addedAcc) changed = true;
      }
    }
  }

  if (changed) {
    notifyListeners();
  }
}

/**
 * Registra imediatamente complementos recém-salvos ou editados pelo usuário na sessão atual
 * para que apareçam nas sugestões do próximo lançamento sem esperar nova sincronização.
 */
export function recordComplementoUsage(
  entries: Array<{
    idCondominio?: string;
    contaContabil?: string;
    descricaoConta?: string;
    complemento?: string;
    date?: string;
  }>,
  knownCategoryNames?: string[]
): void {
  if (!entries || entries.length === 0) return;

  const nowIso = new Date().toISOString().split('T')[0];
  let changed = false;

  entries.forEach((entry, idx) => {
    const contaCode = normalizeContaCode(entry.contaContabil);
    const comp = String(entry.complemento || '').trim();
    if (!contaCode || !comp) return;
    const catNames = [...(knownCategoryNames || []), entry.descricaoConta || ''].filter(Boolean);
    if (isComplementEqualToCategory(comp, entry.descricaoConta, catNames)) return;

    const idCondo = String(entry.idCondominio || '0').trim() || '0';
    const occKey = `live::${Date.now()}::${idx}::${idCondo}::${contaCode}::${normalizeComplementKey(comp)}`;
    const added = addEntryToIndex({
      occurrenceKey: occKey,
      idCondominio: idCondo,
      contaCode,
      complemento: comp,
      date: entry.date || nowIso,
    });
    if (added) changed = true;
  });

  if (changed) {
    notifyListeners();
  }
}

/**
 * Registra imediatamente o vínculo Fornecedor -> Conta (categoria) de lançamentos recém-salvos ou editados
 * para refletir instantaneamente nas sugestões da sessão atual.
 */
export function recordSupplierAccountUsage(
  entries: Array<{
    idCondominio?: string;
    idContato?: string;
    cpfCnpj?: string;
    fornecedor?: string;
    contaContabil?: string;
    date?: string;
  }>
): void {
  if (!entries || entries.length === 0) return;

  const nowIso = new Date().toISOString().split('T')[0];
  let changed = false;

  entries.forEach((entry, idx) => {
    const contaCode = normalizeContaCode(entry.contaContabil);
    if (!isExpenseAnalyticalCode(contaCode)) return;

    const supplierKeys = buildSupplierKeys({
      idContato: entry.idContato,
      cpfCnpj: entry.cpfCnpj,
      fornecedor: entry.fornecedor,
    });
    if (supplierKeys.length === 0) return;

    const idCondo = String(entry.idCondominio || '0').trim() || '0';
    const occKey = `live_acc::${Date.now()}::${idx}::${idCondo}::${contaCode}`;
    const added = addSupplierAccountToIndex({
      occurrenceKey: occKey,
      idCondominio: idCondo,
      supplierKeys,
      contaCode,
      date: entry.date || nowIso,
    });
    if (added) changed = true;
  });

  if (changed) {
    notifyListeners();
  }
}

/**
 * Retorna as contas contábeis analíticas mais usadas para o fornecedor selecionado:
 * - Estritamente vinculado ao fornecedor (retorna vazio se nenhum fornecedor for informado).
 * - Tier 1: Condomínio atual (mais frequentes primeiro, desempate por data mais recente).
 * - Tier 2: Demais condomínios (mais frequentes primeiro, excluindo contas já presentes no Tier 1).
 */
export function getAccountSuggestionsForSupplier(params: {
  idCondominio?: string;
  idContato?: string;
  cpfCnpj?: string;
  fornecedor?: string;
  limit?: number;
}): AccountSuggestionItem[] {
  const queryKeys = buildSupplierKeys({
    idContato: params.idContato,
    cpfCnpj: params.cpfCnpj,
    fornecedor: params.fornecedor,
  });
  if (queryKeys.length === 0) return [];

  const matchedCondoMaps: Array<Map<string, Map<string, AccountUsageBucket>>> = [];
  for (const key of queryKeys) {
    const condoMap = indexBySupplierAndCondo.get(key);
    if (condoMap && condoMap.size > 0) {
      matchedCondoMaps.push(condoMap);
    }
  }

  // Fallback por correspondência parcial de nome normalizado quando não houve match exato
  // (ex.: variações de razão social / nome fantasia entre condomínios)
  if (matchedCondoMaps.length === 0 && params.fornecedor) {
    const normQueryName = normalizeSearchText(params.fornecedor).replace(/\s+/g, ' ').trim();
    if (normQueryName.length >= 4) {
      indexBySupplierAndCondo.forEach((condoMap, indexedKey) => {
        if (!indexedKey.startsWith('nome:')) return;
        const indexedName = indexedKey.slice(5);
        if (indexedName.length < 4) return;
        if (indexedName.includes(normQueryName) || normQueryName.includes(indexedName)) {
          matchedCondoMaps.push(condoMap);
        }
      });
    }
  }

  if (matchedCondoMaps.length === 0) return [];

  const activeCondoKey = String(params.idCondominio || '').trim();
  const limit = params.limit ?? 8;

  const mergeBucket = (
    targetMap: Map<string, AccountUsageBucket>,
    srcBucket: AccountUsageBucket
  ) => {
    let agg = targetMap.get(srcBucket.contaContabil);
    if (!agg) {
      agg = {
        contaContabil: srcBucket.contaContabil,
        occurrenceIds: new Set<string>(),
        lastUsedAt: '',
      };
      targetMap.set(srcBucket.contaContabil, agg);
    }
    srcBucket.occurrenceIds.forEach((occId) => agg!.occurrenceIds.add(occId));
    if (srcBucket.lastUsedAt && (!agg.lastUsedAt || srcBucket.lastUsedAt > agg.lastUsedAt)) {
      agg.lastUsedAt = srcBucket.lastUsedAt;
    }
  };

  // Tier 1: Condomínio atual
  const condoAgg = new Map<string, AccountUsageBucket>();
  if (activeCondoKey && activeCondoKey !== '-1' && activeCondoKey !== '0') {
    for (const condoMap of matchedCondoMaps) {
      const activeAccMap = condoMap.get(activeCondoKey);
      if (!activeAccMap) continue;
      activeAccMap.forEach((bucket) => mergeBucket(condoAgg, bucket));
    }
  }

  // Tier 2: Demais condomínios (excluindo contas já presentes no condomínio atual)
  const othersAgg = new Map<string, AccountUsageBucket>();
  for (const condoMap of matchedCondoMaps) {
    condoMap.forEach((accMap, condoKey) => {
      if (activeCondoKey && condoKey === activeCondoKey) return;
      accMap.forEach((bucket) => {
        if (condoAgg.has(bucket.contaContabil)) return;
        mergeBucket(othersAgg, bucket);
      });
    });
  }

  const rankBuckets = (
    map: Map<string, AccountUsageBucket>,
    scope: 'condominio' | 'outros'
  ): AccountSuggestionItem[] => {
    const items: AccountSuggestionItem[] = [];
    map.forEach((bucket) => {
      items.push({
        contaContabil: bucket.contaContabil,
        scope,
        count: bucket.occurrenceIds.size,
        lastUsedAt: bucket.lastUsedAt,
      });
    });
    items.sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      if (b.lastUsedAt !== a.lastUsedAt) return b.lastUsedAt.localeCompare(a.lastUsedAt);
      return a.contaContabil.localeCompare(b.contaContabil, undefined, {
        numeric: true,
        sensitivity: 'base',
      });
    });
    return items;
  };

  const tier1 = rankBuckets(condoAgg, 'condominio');
  const tier2 = rankBuckets(othersAgg, 'outros');

  return [...tier1, ...tier2].slice(0, limit);
}

/**
 * Retorna as sugestões reais de complemento para uma conta (categoria) específica:
 * - Tier 1: Condomínio atual (mais frequentes primeiro, desempate por data mais recente)
 * - Tier 2: Demais condomínios (mais frequentes primeiro, excluindo itens já presentes no Tier 1)
 * - Filtro opcional por texto digitado (sem acento/caixa, priorizando prefixo dentro de cada tier)
 */
export function getComplementoSuggestionsForAccount(params: {
  contaContabil?: string;
  idCondominio?: string;
  query?: string;
  limit?: number;
}): ComplementoSuggestionItem[] {
  const cleanConta = normalizeContaCode(params.contaContabil);
  if (!cleanConta) return [];

  const condoMap = indexByContaAndCondo.get(cleanConta);
  if (!condoMap || condoMap.size === 0) return [];

  const activeCondoKey = String(params.idCondominio || '').trim();
  const normQuery = normalizeComplementKey(params.query || '');
  const limit = params.limit ?? 15;

  const condoItems: Array<ComplementoSuggestionItem & { normalized: string }> = [];
  const seenInActiveCondo = new Set<string>();

  // Tier 1: Condomínio atual
  if (activeCondoKey && activeCondoKey !== '-1' && activeCondoKey !== '0') {
    const activeCompMap = condoMap.get(activeCondoKey);
    if (activeCompMap) {
      activeCompMap.forEach((bucket) => {
        const display = getBestDisplayText(bucket);
        if (!display) return;
        seenInActiveCondo.add(bucket.normalized);
        condoItems.push({
          text: display,
          scope: 'condominio',
          count: bucket.count,
          lastUsedAt: bucket.lastUsedAt,
          normalized: bucket.normalized,
        });
      });
    }
  }

  // Tier 2: Demais condomínios (agrega frequências de todos os outros condomínios para a mesma conta)
  const othersAggregated = new Map<string, ComplementoBucket>();
  condoMap.forEach((compMap, condoKey) => {
    if (activeCondoKey && condoKey === activeCondoKey) return;
    compMap.forEach((bucket) => {
      if (seenInActiveCondo.has(bucket.normalized)) return;
      let agg = othersAggregated.get(bucket.normalized);
      if (!agg) {
        agg = {
          normalized: bucket.normalized,
          count: 0,
          lastUsedAt: '',
          variantCounts: new Map<string, number>(),
        };
        othersAggregated.set(bucket.normalized, agg);
      }
      agg.count += bucket.count;
      if (bucket.lastUsedAt && (!agg.lastUsedAt || bucket.lastUsedAt > agg.lastUsedAt)) {
        agg.lastUsedAt = bucket.lastUsedAt;
      }
      bucket.variantCounts.forEach((cnt, variant) => {
        agg!.variantCounts.set(variant, (agg!.variantCounts.get(variant) || 0) + cnt);
      });
    });
  });

  const otherItems: Array<ComplementoSuggestionItem & { normalized: string }> = [];
  othersAggregated.forEach((bucket) => {
    const display = getBestDisplayText(bucket);
    if (!display) return;
    otherItems.push({
      text: display,
      scope: 'outros',
      count: bucket.count,
      lastUsedAt: bucket.lastUsedAt,
      normalized: bucket.normalized,
    });
  });

  const filterAndRank = (
    list: Array<ComplementoSuggestionItem & { normalized: string }>
  ): ComplementoSuggestionItem[] => {
    const filtered = normQuery
      ? list.filter((item) => item.normalized.includes(normQuery))
      : list;

    filtered.sort((a, b) => {
      if (normQuery) {
        const aStarts = a.normalized.startsWith(normQuery) ? 0 : 1;
        const bStarts = b.normalized.startsWith(normQuery) ? 0 : 1;
        if (aStarts !== bStarts) return aStarts - bStarts;
      }
      if (b.count !== a.count) return b.count - a.count;
      if (b.lastUsedAt !== a.lastUsedAt) return b.lastUsedAt.localeCompare(a.lastUsedAt);
      return a.text.localeCompare(b.text);
    });

    return filtered.map(({ text, scope, count, lastUsedAt }) => ({
      text,
      scope,
      count,
      lastUsedAt,
    }));
  };

  const rankedCondo = filterAndRank(condoItems);
  const rankedOthers = filterAndRank(otherItems);

  return [...rankedCondo, ...rankedOthers].slice(0, limit);
}

function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function isComplementoHistoryLoading(idCondominio?: string): boolean {
  const key = String(idCondominio || '').trim();
  if (key && condoInFlight.has(key)) return true;
  return Boolean(globalInFlight);
}

/**
 * Garante o carregamento em segundo plano (com cache TTL 15 min) do histórico real de despesas:
 * 1. Últimos 12 meses do condomínio ativo (prioridade máxima).
 * 2. Últimos 6 meses de todos os condomínios da administradora (fallback de demais condomínios).
 */
export async function ensureComplementoHistoryLoaded(
  accessToken: string,
  idCondominio?: string,
  knownCategoryNames?: string[]
): Promise<void> {
  if (!accessToken) return;

  const now = Date.now();
  const tasks: Promise<void>[] = [];

  // 1. Histórico 12 meses do condomínio ativo
  const cleanCondo = String(idCondominio || '').trim();
  if (cleanCondo && cleanCondo !== '-1' && cleanCondo !== '0') {
    const lastFetched = condoFetchedAt.get(cleanCondo) || 0;
    const isFresh = now - lastFetched < HISTORY_CACHE_TTL_MS;
    if (!isFresh) {
      let existingPromise = condoInFlight.get(cleanCondo);
      if (!existingPromise) {
        const dtInicioDate = new Date();
        dtInicioDate.setMonth(dtInicioDate.getMonth() - 12);
        const dtFimDate = new Date();
        dtFimDate.setMonth(dtFimDate.getMonth() + 2);

        existingPromise = (async () => {
          try {
            const res = await fetchDespesas(accessToken, cleanCondo, {
              comStatus: 'todas',
              filtrarpor: 'vencimento',
              dtInicio: toIsoDate(dtInicioDate),
              dtFim: toIsoDate(dtFimDate),
              itensPorPagina: 50,
              fetchAllPages: true,
              maxPages: 12,
            });
            if (res.despesas && res.despesas.length > 0) {
              ingestDespesasIntoComplementoIndex(res.despesas, knownCategoryNames);
            }
            condoFetchedAt.set(cleanCondo, Date.now());
          } catch {
            // degradação silenciosa mantendo o cache já existente
          } finally {
            condoInFlight.delete(cleanCondo);
            notifyListeners();
          }
        })();
        condoInFlight.set(cleanCondo, existingPromise);
        notifyListeners();
      }
      tasks.push(existingPromise);
    }
  }

  // 2. Histórico multi-mês global (demais condomínios)
  const isGlobalFresh = now - globalFetchedAt < HISTORY_CACHE_TTL_MS;
  if (!isGlobalFresh) {
    if (!globalInFlight) {
      const dtInicioGlobal = new Date();
      dtInicioGlobal.setMonth(dtInicioGlobal.getMonth() - 6);
      const dtFimGlobal = new Date();
      dtFimGlobal.setMonth(dtFimGlobal.getMonth() + 1);

      globalInFlight = (async () => {
        try {
          const res = await fetchDespesas(accessToken, '-1', {
            comStatus: 'todas',
            filtrarpor: 'vencimento',
            dtInicio: toIsoDate(dtInicioGlobal),
            dtFim: toIsoDate(dtFimGlobal),
            itensPorPagina: 50,
            fetchAllPages: true,
            maxPages: 10,
          });
          if (res.despesas && res.despesas.length > 0) {
            ingestDespesasIntoComplementoIndex(res.despesas, knownCategoryNames);
          }
          globalFetchedAt = Date.now();
        } catch {
          // degradação silenciosa mantendo o cache já existente
        } finally {
          globalInFlight = null;
          notifyListeners();
        }
      })();
      notifyListeners();
    }
    tasks.push(globalInFlight);
  }

  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }
}
