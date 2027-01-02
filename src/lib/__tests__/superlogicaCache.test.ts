import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SuperlogicaLruCache } from '../superlogica/core';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

describe('SuperlogicaLruCache — LRU, TTL e proteção de cota do sessionStorage', () => {
  const originalSessionStorage = (globalThis as any).sessionStorage;

  beforeEach(() => {
    (globalThis as any).sessionStorage = createMemoryStorage();
  });

  afterEach(() => {
    if (originalSessionStorage === undefined) {
      delete (globalThis as any).sessionStorage;
    } else {
      (globalThis as any).sessionStorage = originalSessionStorage;
    }
  });

  it('respeita o teto máximo de entradas descartando a menos recentemente usada (LRU)', () => {
    const cache = new SuperlogicaLruCache({
      maxEntries: 2,
      ttlMs: 60_000,
      enableSessionStorage: false,
    });

    cache.set('a', 1, 1000);
    cache.set('b', 2, 1001);
    // Acessa 'a' para torná-la mais recente que 'b'
    expect(cache.get<number>('a', 1002)).toBe(1);

    cache.set('c', 3, 1003);
    expect(cache.size).toBe(2);
    expect(cache.get<number>('b', 1004)).toBeNull();
    expect(cache.get<number>('a', 1004)).toBe(1);
    expect(cache.get<number>('c', 1004)).toBe(3);
  });

  it('expira entradas vencidas pelo TTL tanto em memória quanto no sessionStorage', () => {
    const cache = new SuperlogicaLruCache({ ttlMs: 1000, maxEntries: 10 });
    cache.set('k1', { ok: true }, 10_000);

    expect(cache.get<{ ok: boolean }>('k1', 10_500)).toEqual({ ok: true });
    expect(cache.get<{ ok: boolean }>('k1', 11_500)).toBeNull();
    expect(sessionStorage.getItem('sl_cache_k1')).toBeNull();
  });

  it('não grava payloads acima do teto de bytes no sessionStorage, mantendo-os em memória', () => {
    const cache = new SuperlogicaLruCache({
      maxSessionStorageBytes: 100,
      ttlMs: 60_000,
    });

    const small = { id: '1' };
    const large = { payload: 'x'.repeat(200) };

    cache.set('small', small, 1000);
    cache.set('large', large, 1000);

    expect(sessionStorage.getItem('sl_cache_small')).not.toBeNull();
    expect(sessionStorage.getItem('sl_cache_large')).toBeNull();
    expect(cache.get('large', 1001)).toEqual(large);
  });

  it('hidrata do sessionStorage e remove chaves por prefixo corretamente', () => {
    const writer = new SuperlogicaLruCache({ ttlMs: 60_000 });
    writer.set('favorecidos_abc', ['A'], 1000);
    writer.set('favorecidos_xyz', ['B'], 1000);
    writer.set('condominios_all', ['C'], 1000);

    // Nova instância com memória fria deve hidratar do sessionStorage
    const reader = new SuperlogicaLruCache({ ttlMs: 60_000 });
    expect(reader.get<string[]>('favorecidos_abc', 1500)).toEqual(['A']);

    reader.deleteByPrefix('favorecidos_');
    expect(reader.get('favorecidos_abc', 1600)).toBeNull();
    expect(reader.get('favorecidos_xyz', 1600)).toBeNull();
    expect(reader.get<string[]>('condominios_all', 1600)).toEqual(['C']);
  });
});
