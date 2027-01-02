import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  clearComplementoHistoryCache,
  flushComplementoHistoryStorage,
  getComplementoSuggestionsForAccount,
  ingestDespesasIntoComplementoIndex,
  recordComplementoUsage,
} from '../complementoHistoryService';
import type { DespesaItem } from '../../types';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function makeDespesa(overrides: Partial<DespesaItem>): DespesaItem {
  return {
    id: '1',
    idDespesa: '1',
    idParcela: '1',
    idCondominio: '10',
    fornecedor: 'Elevadores Atlas',
    contaContabil: '2.1.01',
    descricaoConta: 'Manutencao de Elevadores',
    complemento: 'Manutencao preventiva mensal',
    valor: 1200,
    vencimento: '2026-03-10',
    liquidada: false,
    formaPagamento: 'Boleto',
    recorrente: 'avulsa',
    flRecorrente: 0,
    ...overrides,
  };
}

describe('complementoHistoryService cache & ranking', () => {
  let memoryStorage: Storage;

  beforeEach(() => {
    memoryStorage = createMemoryStorage();
    vi.stubGlobal('localStorage', memoryStorage);
    clearComplementoHistoryCache();
  });

  it('persists complementos to localStorage and hydrates them accurately without double-counting', () => {
    ingestDespesasIntoComplementoIndex([
      makeDespesa({ id: '1', idParcela: '1', idCondominio: '10', complemento: 'Manutencao preventiva mensal', vencimento: '2026-01-10' }),
      makeDespesa({ id: '2', idParcela: '2', idCondominio: '10', complemento: 'Manutencao preventiva mensal', vencimento: '2026-02-10' }),
      makeDespesa({ id: '3', idParcela: '3', idCondominio: '20', complemento: 'Troca de cabo de aco', vencimento: '2026-02-15' }),
    ]);

    flushComplementoHistoryStorage();
    const rawSaved = memoryStorage.getItem('ebac_complemento_history_v1');
    expect(rawSaved).toBeTruthy();

    // Simula recarregamento preservando o conteúdo salvo no localStorage
    clearComplementoHistoryCache();
    memoryStorage.setItem('ebac_complemento_history_v1', rawSaved!);

    const hydrated = getComplementoSuggestionsForAccount({
      contaContabil: '2.1.01',
      idCondominio: '10',
    });

    expect(hydrated).toHaveLength(2);
    expect(hydrated[0]).toMatchObject({
      text: 'Manutencao preventiva mensal',
      scope: 'condominio',
      count: 2,
    });
    expect(hydrated[1]).toMatchObject({
      text: 'Troca de cabo de aco',
      scope: 'outros',
      count: 1,
    });

    // Re-ingerir as mesmas 2 despesas na nova sessão não deve duplicar a contagem (continua 2, não 4)
    ingestDespesasIntoComplementoIndex([
      makeDespesa({ id: '1', idParcela: '1', idCondominio: '10', complemento: 'Manutencao preventiva mensal', vencimento: '2026-01-10' }),
      makeDespesa({ id: '2', idParcela: '2', idCondominio: '10', complemento: 'Manutencao preventiva mensal', vencimento: '2026-02-10' }),
    ]);

    const afterReingest = getComplementoSuggestionsForAccount({
      contaContabil: '2.1.01',
      idCondominio: '10',
    });
    expect(afterReingest[0].count).toBe(2);
  });

  it('returns stable memoized array and invalidates immediately on recordComplementoUsage', () => {
    ingestDespesasIntoComplementoIndex([
      makeDespesa({ id: '10', idParcela: '10', idCondominio: '10', complemento: 'Vistoria trimestral' }),
    ]);

    const first = getComplementoSuggestionsForAccount({
      contaContabil: '2.1.01',
      idCondominio: '10',
    });
    const second = getComplementoSuggestionsForAccount({
      contaContabil: '2.1.01',
      idCondominio: '10',
    });

    // Mesma referência em memória (O(1) cache hit)
    expect(second).toBe(first);
    expect(first).toHaveLength(1);

    // Novo lançamento do usuário aparece imediatamente e invalida o cache da consulta
    recordComplementoUsage([
      {
        idCondominio: '10',
        contaContabil: '2.1.01',
        descricaoConta: 'Manutencao de Elevadores',
        complemento: 'Atendimento emergencial 24h',
        date: '2026-04-01',
      },
    ]);

    const third = getComplementoSuggestionsForAccount({
      contaContabil: '2.1.01',
      idCondominio: '10',
    });

    expect(third).not.toBe(first);
    expect(third.map((s) => s.text)).toContain('Atendimento emergencial 24h');
  });

  it('clears both memory and persisted localStorage cache on clearComplementoHistoryCache', () => {
    recordComplementoUsage([
      {
        idCondominio: '10',
        contaContabil: '2.1.01',
        complemento: 'Revisao anual de freios',
      },
    ]);
    flushComplementoHistoryStorage();
    expect(memoryStorage.getItem('ebac_complemento_history_v1')).toBeTruthy();

    clearComplementoHistoryCache();

    expect(memoryStorage.getItem('ebac_complemento_history_v1')).toBeNull();
    expect(
      getComplementoSuggestionsForAccount({
        contaContabil: '2.1.01',
        idCondominio: '10',
      })
    ).toEqual([]);
  });
});
