import { DEFAULT_SUPABASE_ANON_KEY } from '../supabase';

export const SUPERLOGICA_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const SUPERLOGICA_CACHE_MAX_ENTRIES = 120;
export const SUPERLOGICA_SESSION_STORAGE_MAX_BYTES = 350_000; // ~350 KB por chave

export interface SuperlogicaCacheEntry<T = unknown> {
  data: T;
  timestamp: number;
}

export interface SuperlogicaLruCacheOptions {
  ttlMs?: number;
  maxEntries?: number;
  maxSessionStorageBytes?: number;
  storagePrefix?: string;
  enableSessionStorage?: boolean;
}

function getSafeSessionStorage(): Storage | null {
  try {
    if (typeof sessionStorage !== 'undefined') {
      return sessionStorage;
    }
  } catch {
    // ignore restricted storage contexts
  }
  return null;
}

/**
 * Cache LRU em memória com TTL e persistência segura em sessionStorage.
 * - Limita o número de entradas em memória (descarta as mais antigas menos usadas).
 * - Evita serializar payloads gigantes no sessionStorage (> 350 KB), protegendo a cota de 5 MB.
 * - Limpa entradas expiradas automaticamente quando o storage estiver cheio.
 */
export class SuperlogicaLruCache {
  private readonly store = new Map<string, SuperlogicaCacheEntry>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly maxSessionStorageBytes: number;
  private readonly storagePrefix: string;
  private readonly enableSessionStorage: boolean;

  constructor(options: SuperlogicaLruCacheOptions = {}) {
    this.ttlMs = options.ttlMs ?? SUPERLOGICA_CACHE_TTL_MS;
    this.maxEntries = Math.max(1, options.maxEntries ?? SUPERLOGICA_CACHE_MAX_ENTRIES);
    this.maxSessionStorageBytes =
      options.maxSessionStorageBytes ?? SUPERLOGICA_SESSION_STORAGE_MAX_BYTES;
    this.storagePrefix = options.storagePrefix ?? 'sl_cache_';
    this.enableSessionStorage = options.enableSessionStorage ?? true;
  }

  get size(): number {
    return this.store.size;
  }

  keys(): string[] {
    return Array.from(this.store.keys());
  }

  private touch(key: string, entry: SuperlogicaCacheEntry): void {
    this.store.delete(key);
    this.store.set(key, entry);
  }

  private evictOverflow(): void {
    while (this.store.size > this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) break;
      this.store.delete(oldestKey);
    }
  }

  private pruneExpiredSessionStorage(storage: Storage, now: number): void {
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (!k || !k.startsWith(this.storagePrefix)) continue;
        try {
          const raw = storage.getItem(k);
          if (!raw) {
            keysToRemove.push(k);
            continue;
          }
          const parsed = JSON.parse(raw) as Partial<SuperlogicaCacheEntry>;
          if (!parsed.timestamp || now - parsed.timestamp > this.ttlMs) {
            keysToRemove.push(k);
          }
        } catch {
          keysToRemove.push(k);
        }
      }
      keysToRemove.forEach((k) => storage.removeItem(k));
    } catch {
      // ignore
    }
  }

  get<T>(key: string, now: number = Date.now()): T | null {
    const item = this.store.get(key);
    if (item) {
      if (now - item.timestamp > this.ttlMs) {
        this.store.delete(key);
        const storage = this.enableSessionStorage ? getSafeSessionStorage() : null;
        try {
          storage?.removeItem(`${this.storagePrefix}${key}`);
        } catch {
          // ignore
        }
        return null;
      }
      // Atualiza recência LRU
      this.touch(key, item);
      return item.data as T;
    }

    if (!this.enableSessionStorage) return null;
    const storage = getSafeSessionStorage();
    if (!storage) return null;

    try {
      const stored = storage.getItem(`${this.storagePrefix}${key}`);
      if (!stored) return null;
      const parsed = JSON.parse(stored) as SuperlogicaCacheEntry<T>;
      if (parsed && typeof parsed.timestamp === 'number' && now - parsed.timestamp <= this.ttlMs) {
        this.touch(key, parsed);
        this.evictOverflow();
        return parsed.data;
      }
      storage.removeItem(`${this.storagePrefix}${key}`);
    } catch {
      // ignore corrupted storage entry
    }
    return null;
  }

  set<T>(key: string, data: T, now: number = Date.now()): void {
    const entry: SuperlogicaCacheEntry<T> = { data, timestamp: now };
    this.touch(key, entry);
    this.evictOverflow();

    if (!this.enableSessionStorage) return;
    const storage = getSafeSessionStorage();
    if (!storage) return;

    try {
      const serialized = JSON.stringify(entry);
      if (serialized.length > this.maxSessionStorageBytes) {
        // Mantém apenas em memória para não travar a UI nem estourar a cota de 5 MB do sessionStorage
        storage.removeItem(`${this.storagePrefix}${key}`);
        return;
      }
      try {
        storage.setItem(`${this.storagePrefix}${key}`, serialized);
      } catch {
        // Se estourou cota, limpa expirados e tenta uma vez; falhando novamente, permanece apenas em memória
        this.pruneExpiredSessionStorage(storage, now);
        try {
          storage.setItem(`${this.storagePrefix}${key}`, serialized);
        } catch {
          // ignore quota error
        }
      }
    } catch {
      // ignore non-serializable values
    }
  }

  delete(key: string): void {
    this.store.delete(key);
    if (!this.enableSessionStorage) return;
    const storage = getSafeSessionStorage();
    try {
      storage?.removeItem(`${this.storagePrefix}${key}`);
    } catch {
      // ignore
    }
  }

  deleteByPrefix(prefix: string): void {
    for (const key of Array.from(this.store.keys())) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
      }
    }
    if (!this.enableSessionStorage) return;
    const storage = getSafeSessionStorage();
    if (!storage) return;
    try {
      const storagePrefixKey = `${this.storagePrefix}${prefix}`;
      const keysToRemove: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (k && k.startsWith(storagePrefixKey)) {
          keysToRemove.push(k);
        }
      }
      keysToRemove.forEach((k) => storage.removeItem(k));
    } catch {
      // ignore
    }
  }

  clear(): void {
    this.store.clear();
    if (!this.enableSessionStorage) return;
    const storage = getSafeSessionStorage();
    if (!storage) return;
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (k && k.startsWith(this.storagePrefix)) {
          keysToRemove.push(k);
        }
      }
      keysToRemove.forEach((k) => storage.removeItem(k));
    } catch {
      // ignore
    }
  }
}

export const superlogicaCache = new SuperlogicaLruCache();

export function getSuperlogicaHeaders(accessToken?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    apikey: DEFAULT_SUPABASE_ANON_KEY,
  };
  if (accessToken && accessToken.trim()) {
    headers['Authorization'] = `Bearer ${accessToken.trim()}`;
  }
  return headers;
}

export function getCached<T>(key: string): T | null {
  return superlogicaCache.get<T>(key);
}

export function setCached<T>(key: string, data: T): void {
  superlogicaCache.set(key, data);
}

export interface ResolvedParcelaLabel {
  numParcela: string;
  parcelaAtual?: number;
  totalParcelas?: number;
}

export interface ParcelasCacheEntry {
  resolved: boolean;
  byParcelaId: Record<string, ResolvedParcelaLabel>;
  fallback?: ResolvedParcelaLabel;
}

export const parcelasLabelCache = new Map<string, ParcelasCacheEntry>();
export const parcelasInFlightMap = new Map<string, Promise<ParcelasCacheEntry | null>>();

export function normalizeDespCacheKey(idCondominio?: string, idDespesa?: string): string | null {
  const cleanCondo = String(idCondominio || '').trim();
  const rawDesp = String(idDespesa || '')
    .replace(/^[pd]_/, '')
    .split('_')[0]
    .trim();
  if (!cleanCondo || !rawDesp || !/^\d+$/.test(rawDesp) || rawDesp === '0') return null;
  return `${cleanCondo}::${String(Number(rawDesp))}`;
}

export function normalizeParcelaCacheKey(idParcela?: string): string {
  return String(idParcela || '').replace(/^[pd]_/, '').trim();
}

export function recordParcelasInCache(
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
  superlogicaCache.clear();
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
