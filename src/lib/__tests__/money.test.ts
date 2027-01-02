import { describe, it, expect } from 'vitest';
import {
  toCents,
  fromCents,
  roundMoney2,
  addMoney,
  subMoney,
  sumMoney,
  absDiffMoney,
  isMoneyEqual,
  distributeMoney,
  distributeMoneyByWeights,
  parseMoneyBr,
  formatMoneyBr,
} from '../money';
import { formatIsoToSuperlogicaMdy, parseClosingOrApiDateToIso } from '../closingDateGuard';
import {
  formatDataSuperlogica,
  normalizeSuperlogicaDateToIso,
  formatToSuperlogicaApiDate,
} from '../superlogica/despesas';
import { formatSuperlogicaDateParam } from '../superlogica/recorrencias';

describe('money — precisão monetária em centavos inteiros', () => {
  it('elimina desvios clássicos de ponto flutuante (0.1 + 0.2, 19.99 * 3, 100 - 99.99)', () => {
    expect(addMoney(0.1, 0.2)).toBe(0.3);
    expect(sumMoney([0.1, 0.2, 0.3])).toBe(0.6);
    expect(sumMoney([19.99, 19.99, 19.99])).toBe(59.97);
    expect(subMoney(100, 99.99)).toBe(0.01);
    expect(absDiffMoney(10.05, 10.07)).toBe(0.02);
    expect(roundMoney2(1.005)).toBe(1.01);
    expect(roundMoney2(-0)).toBe(0);
    expect(Object.is(toCents(-0), 0)).toBe(true);
  });

  it('converte strings brasileiras, internacionais e negativas com arredondamento half-up', () => {
    expect(toCents('R$ 1.234,56')).toBe(123456);
    expect(toCents('8.275,81')).toBe(827581);
    expect(toCents('-R$ 45,10')).toBe(-4510);
    expect(toCents('(250,47)')).toBe(-25047);
    expect(toCents('1234.567')).toBe(123457);
    expect(toCents('1234.564')).toBe(123456);
    expect(toCents('1,234.56')).toBe(123456);
    expect(toCents('')).toBe(0);
    expect(toCents(null)).toBe(0);
    expect(toCents(undefined)).toBe(0);
    expect(toCents(Number.NaN)).toBe(0);
    expect(fromCents(123456)).toBe(1234.56);
    expect(parseMoneyBr('R$ 10.500,05')).toBe(10500.05);
  });

  it('compara valores com tolerância opcional em centavos', () => {
    expect(isMoneyEqual(0.1 + 0.2, 0.3)).toBe(true);
    expect(isMoneyEqual(100.0, 100.01, 0)).toBe(false);
    expect(isMoneyEqual(100.0, 100.01, 1)).toBe(true);
    expect(isMoneyEqual(100.0, 100.05, 5)).toBe(true);
    expect(isMoneyEqual(100.0, 100.06, 5)).toBe(false);
  });

  it('distribui parcelas iguais concentrando resto de centavos sem perder 1 centavo', () => {
    const tresParcelas = distributeMoney(100, 3);
    expect(tresParcelas).toEqual([33.33, 33.33, 33.34]);
    expect(sumMoney(tresParcelas)).toBe(100);

    const seteParcelas = distributeMoney(1000, 7);
    expect(seteParcelas).toHaveLength(7);
    expect(sumMoney(seteParcelas)).toBe(1000);

    expect(distributeMoney(0.01, 3)).toEqual([0, 0, 0.01]);
    expect(distributeMoney(100, 0)).toEqual([]);
    expect(distributeMoney(100, 1)).toEqual([100]);
  });

  it('distribui proporcionalmente por pesos (Hamilton) mantendo soma exata em centavos', () => {
    const rateio = distributeMoneyByWeights(100, [1, 1, 1]);
    expect(rateio).toEqual([33.34, 33.33, 33.33]);
    expect(sumMoney(rateio)).toBe(100);

    const rateioDesigual = distributeMoneyByWeights(250.01, [10, 20, 70]);
    expect(sumMoney(rateioDesigual)).toBe(250.01);
    expect(rateioDesigual[2]).toBeGreaterThan(rateioDesigual[1]);
    expect(rateioDesigual[1]).toBeGreaterThan(rateioDesigual[0]);

    expect(distributeMoneyByWeights(100, [])).toEqual([]);
  });

  it('formata valores no padrão monetário brasileiro', () => {
    const formatted = formatMoneyBr(1234.56).replace(/\u00A0/g, ' ');
    expect(formatted).toBe('R$ 1.234,56');
    expect(formatMoneyBr(null)).toBe('R$ 0,00');
  });
});

describe('datas estritas — validação real de calendário e conversão Superlógica', () => {
  it('aceita datas válidas incluindo ano bissexto e rejeita datas impossíveis', () => {
    expect(parseClosingOrApiDateToIso('2024-02-29', 'ISO')).toBe('2024-02-29');
    expect(parseClosingOrApiDateToIso('2025-02-29', 'ISO')).toBe('');
    expect(parseClosingOrApiDateToIso('31/02/2026', 'DMY')).toBe('');
    expect(parseClosingOrApiDateToIso('31/04/2026', 'DMY')).toBe('');
    expect(parseClosingOrApiDateToIso('0000-00-00', 'AUTO_API')).toBe('');
    expect(parseClosingOrApiDateToIso('00/00/0000', 'AUTO_API')).toBe('');
  });

  it('converte entre ISO, BR (DMY) e API Superlógica (MM/DD/YYYY) sem ambiguidade', () => {
    expect(formatIsoToSuperlogicaMdy('2026-03-15', 'ISO')).toBe('03/15/2026');
    expect(formatIsoToSuperlogicaMdy('15/03/2026', 'DMY')).toBe('03/15/2026');
    expect(formatIsoToSuperlogicaMdy('2025-02-29', 'ISO')).toBe('');

    expect(formatDataSuperlogica('2026-04-05')).toBe('04/05/2026');
    expect(formatDataSuperlogica('05/04/2026')).toBe('04/05/2026');
    expect(formatDataSuperlogica('2025-02-29')).toBe('');
    expect(formatDataSuperlogica('31/02/2026')).toBe('');

    expect(normalizeSuperlogicaDateToIso('03/31/2026')).toBe('2026-03-31');
    expect(normalizeSuperlogicaDateToIso('31/03/2026')).toBe('2026-03-31');
    expect(normalizeSuperlogicaDateToIso('31/02/2026')).toBe('');

    expect(formatToSuperlogicaApiDate('2026-05-20')).toBe('05/20/2026');
    expect(formatSuperlogicaDateParam('2026-05-20')).toBe('05/20/2026');
  });
});
