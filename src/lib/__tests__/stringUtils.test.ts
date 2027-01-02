import { describe, it, expect } from 'vitest';
import {
  normalizeSearchText,
  sortCondominiosByClientCode,
  filterAndSortCondominios,
  type SearchableCondominio,
} from '../stringUtils';

const SAMPLE_CONDOMINIOS: SearchableCondominio[] = [
  { id: '999', nome: '000 Ebac Administração Interna', codigo: '000' },
  { id: '50', nome: '343 Condomínio São Paulo', fantasia: 'SMPW 20', cnpj: '12.345.678/0001-99' },
  { id: '12', nome: '003 Edifício Águas Claras', fantasia: 'Aguas Claras', cnpj: '98.765.432/0001-10' },
  { id: '343', nome: '110 Residencial Horizonte', codigo: '110', cnpj: '11.222.333/0001-44' },
  { id: '77', nome: '340 Condomínio Bela Vista', codigo: '340' },
  { id: '88', nome: 'Condomínio Sem Código', fantasia: 'Bela Vista Sul' },
];

describe('stringUtils — normalização e busca pré-indexada de condomínios', () => {
  it('normaliza textos ASCII e com acentuação de forma consistente', () => {
    expect(normalizeSearchText('  São Paulo - Águas  ')).toBe('sao paulo - aguas');
    expect(normalizeSearchText('  EBAC 123  ')).toBe('ebac 123');
    expect(normalizeSearchText(null)).toBe('');
  });

  it('oculta condomínio interno 000 Ebac e ordena pelo código do cliente crescente', () => {
    const sorted = sortCondominiosByClientCode(SAMPLE_CONDOMINIOS);
    expect(sorted.map((c) => c.id)).toEqual(['12', '343', '77', '50', '88']);
  });

  it('prioriza código de 3 dígitos exato acima de id da API, prefixo e nome', () => {
    // '343' casa exatamente no código3 de id=50 e no id de id=343 -> id=50 vem primeiro!
    const exactCode = filterAndSortCondominios(SAMPLE_CONDOMINIOS, '343');
    expect(exactCode.map((c) => c.id)).toEqual(['50', '343']);

    // Prefixo numérico '34' prioriza 340 e 343 por ordem de código
    const prefix = filterAndSortCondominios(SAMPLE_CONDOMINIOS, '34');
    expect(prefix.slice(0, 2).map((c) => c.id)).toEqual(['77', '50']);
  });

  it('busca por acentuação ignorada e por CNPJ parcial mantendo consistência em chamadas repetidas', () => {
    const byName1 = filterAndSortCondominios(SAMPLE_CONDOMINIOS, 'sao paulo');
    const byName2 = filterAndSortCondominios(SAMPLE_CONDOMINIOS, 'São Paulo');
    expect(byName1.map((c) => c.id)).toEqual(['50']);
    expect(byName2.map((c) => c.id)).toEqual(['50']);

    const byCnpj = filterAndSortCondominios(SAMPLE_CONDOMINIOS, '98765432');
    expect(byCnpj.map((c) => c.id)).toEqual(['12']);
  });
});
