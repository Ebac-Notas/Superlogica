import { describe, it, expect } from 'vitest';
import {
  isImpostoPcc,
  isImpostoInss,
  calcularVencimentoRetencao,
} from '../tributacaoData';

const IMPOSTOS_MOCK = [
  { id: '1', nome: 'INSS Retido 11%' },
  { id: '2', nome: 'ISSQN' },
  { id: '3', nome: 'PCC (PIS/COFINS/CSLL)' },
  { id: '4', nome: 'IRRF' },
];

describe('tributacaoData — identificação de retenções e vencimentos fiscais', () => {
  it('identifica corretamente impostos PCC/CSRF e INSS por ID ou descrição', () => {
    expect(isImpostoPcc('3', IMPOSTOS_MOCK)).toBe(true);
    expect(isImpostoPcc('CSRF 4,65%')).toBe(true);
    expect(isImpostoPcc('PIS/COFINS')).toBe(true);
    expect(isImpostoPcc('2', IMPOSTOS_MOCK)).toBe(false);

    expect(isImpostoInss('1', IMPOSTOS_MOCK)).toBe(true);
    expect(isImpostoInss('Retenção Previdenciária')).toBe(true);
    expect(isImpostoInss('4', IMPOSTOS_MOCK)).toBe(false);
  });

  it('calcula vencimento de ISS, INSS e IR no dia 20 do mês seguinte à emissão', () => {
    // Emissão em março, vencimento da nota em maio -> INSS/ISS/IR usam emissão (abril/20)
    expect(calcularVencimentoRetencao('1', '2026-03-10', '2026-05-05', IMPOSTOS_MOCK)).toBe('2026-04-20');
    expect(calcularVencimentoRetencao('2', '2026-03-28', '2026-05-05', IMPOSTOS_MOCK)).toBe('2026-04-20');
    expect(calcularVencimentoRetencao('4', '10/03/2026', '05/05/2026', IMPOSTOS_MOCK)).toBe('2026-04-20');
  });

  it('calcula vencimento de PCC no dia 20 do mês seguinte ao vencimento da despesa', () => {
    // Emissão em março, vencimento da nota em maio -> PCC usa vencimento (junho/20)
    expect(calcularVencimentoRetencao('3', '2026-03-10', '2026-05-05', IMPOSTOS_MOCK)).toBe('2026-06-20');
  });

  it('trata corretamente a virada de dezembro para janeiro do ano seguinte', () => {
    expect(calcularVencimentoRetencao('1', '2026-12-15', '2027-01-10', IMPOSTOS_MOCK)).toBe('2027-01-20');
    expect(calcularVencimentoRetencao('3', '2026-11-20', '2026-12-28', IMPOSTOS_MOCK)).toBe('2027-01-20');
  });
});
