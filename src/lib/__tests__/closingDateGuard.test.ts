import { describe, it, expect, beforeEach } from 'vitest';
import {
  parseClosingOrApiDateToIso,
  parseBrazilianDateToIso,
  parseSuperlogicaApiDateToIso,
  isDateInClosedPeriod,
  checkDateAgainstClosingPeriod,
  getDespesaClosedPeriodBlockReason,
  getParcelaClosedPeriodBlockReason,
  getNextOpenDateIso,
  formatIsoDateBR,
  setCondominioClosingDateIso,
  getCondominioClosingDateIso,
  clearClosingDateRegistry,
  isInstallmentExpense,
} from '../closingDateGuard';

describe('closingDateGuard — parsing e validação de calendário', () => {
  it('interpreta datas ISO válidas e rejeita datas de calendário impossíveis', () => {
    expect(parseClosingOrApiDateToIso('2026-03-31')).toBe('2026-03-31');
    expect(parseClosingOrApiDateToIso('2026-03-31T14:25:00Z')).toBe('2026-03-31');
    expect(parseClosingOrApiDateToIso('2026-02-30')).toBe('');
    expect(parseClosingOrApiDateToIso('2025-02-29')).toBe(''); // não bissexto
    expect(parseClosingOrApiDateToIso('2024-02-29')).toBe('2024-02-29'); // bissexto
    expect(parseClosingOrApiDateToIso('0000-00-00')).toBe('');
    expect(parseClosingOrApiDateToIso('00/00/0000')).toBe('');
    expect(parseClosingOrApiDateToIso('')).toBe('');
  });

  it('separa estritamente formato BR (DMY) e API Superlógica (MDY) em datas ambíguas', () => {
    // 04/05/2026 é ambíguo (ambos <= 12)
    expect(parseBrazilianDateToIso('04/05/2026')).toBe('2026-05-04');
    expect(parseSuperlogicaApiDateToIso('04/05/2026')).toBe('2026-04-05');

    // Incompatibilidades explícitas de formato são rejeitadas
    expect(parseBrazilianDateToIso('03/31/2026')).toBe('');
    expect(parseSuperlogicaApiDateToIso('31/03/2026')).toBe('');

    // AUTO_API continua compatível com payloads da API Superlógica
    expect(parseClosingOrApiDateToIso('03/31/2026')).toBe('2026-03-31');
    expect(parseClosingOrApiDateToIso('31/03/2026')).toBe('2026-03-31');
    expect(parseClosingOrApiDateToIso('04/05/2026')).toBe('2026-04-05');
  });

  it('calcula corretamente o próximo dia aberto e formata em padrão BR', () => {
    expect(getNextOpenDateIso('2026-03-31')).toBe('2026-04-01');
    expect(getNextOpenDateIso('2026-12-31')).toBe('2027-01-01');
    expect(formatIsoDateBR('2026-04-01')).toBe('01/04/2026');
  });
});

describe('closingDateGuard — trava de período contábil fechado', () => {
  beforeEach(() => {
    clearClosingDateRegistry();
  });

  it('avalia corretamente datas dentro e fora do fechamento usando formatHint explícito', () => {
    // Fechamento em 31/03/2026
    expect(isDateInClosedPeriod('2026-03-31', '2026-03-31')).toBe(true);
    expect(isDateInClosedPeriod('2026-04-01', '2026-03-31')).toBe(false);

    // 05/03/2026 em BR = 5 de março (fechado); em MDY = 3 de maio (aberto)
    expect(isDateInClosedPeriod('05/03/2026', '2026-03-31', 'DMY')).toBe(true);
    expect(isDateInClosedPeriod('05/03/2026', '2026-03-31', 'MDY')).toBe(false);
  });

  it('retorna mensagem clara com próximo dia aberto em checkDateAgainstClosingPeriod', () => {
    const blocked = checkDateAgainstClosingPeriod('2026-03-15', '2026-03-31', 'Data de liquidação');
    expect(blocked).toContain('Operação bloqueada');
    expect(blocked).toContain('01/04/2026');

    const allowed = checkDateAgainstClosingPeriod('2026-04-01', '2026-03-31', 'Data de liquidação');
    expect(allowed).toBeNull();
  });

  it('bloqueia estorno, edição, exclusão e liquidação para despesa liquidada em mês fechado', () => {
    const despesaFechada = {
      liquidada: true,
      dataLiquidacao: '2026-03-20',
      vencimento: '2026-03-18',
    };

    expect(getDespesaClosedPeriodBlockReason(despesaFechada, '2026-03-31', 'estornar')).not.toBeNull();
    expect(getDespesaClosedPeriodBlockReason(despesaFechada, '2026-03-31', 'editar')).not.toBeNull();
    expect(getDespesaClosedPeriodBlockReason(despesaFechada, '2026-03-31', 'excluir')).not.toBeNull();
    expect(getDespesaClosedPeriodBlockReason(despesaFechada, '2026-03-31', 'liquidar')).not.toBeNull();
  });

  it('permite operar despesa em aberto ou liquidada após o fechamento', () => {
    const despesaAberta = {
      liquidada: false,
      vencimento: '2026-03-10',
    };
    const despesaLiquidadaEmAberto = {
      liquidada: true,
      dataLiquidacao: '2026-04-02',
      vencimento: '2026-03-28',
    };

    expect(getDespesaClosedPeriodBlockReason(despesaAberta, '2026-03-31', 'editar')).toBeNull();
    expect(getDespesaClosedPeriodBlockReason(despesaAberta, '2026-03-31', 'excluir')).toBeNull();
    expect(getDespesaClosedPeriodBlockReason(despesaLiquidadaEmAberto, '2026-03-31', 'estornar')).toBeNull();
  });

  it('bloqueia edição e exclusão de parcela já liquidada e permite parcela em aberto', () => {
    expect(
      getParcelaClosedPeriodBlockReason(
        { liquidada: true, dataLiquidacao: '2026-04-05' },
        '2026-03-31',
        'editar'
      )
    ).toContain('parcela já liquidada');

    expect(
      getParcelaClosedPeriodBlockReason(
        { liquidada: false, vencimento: '2026-03-15' },
        '2026-03-31',
        'excluir'
      )
    ).toBeNull();
  });

  it('armazena e recupera datas de fechamento no registro em memória e identifica parcelamento', () => {
    setCondominioClosingDateIso('42', '03/31/2026');
    expect(getCondominioClosingDateIso('42')).toBe('2026-03-31');

    expect(isInstallmentExpense({ totalParcelas: 3 })).toBe(true);
    expect(isInstallmentExpense({ numParcela: '1/4' })).toBe(true);
    expect(isInstallmentExpense({ totalParcelas: 1, numParcela: '1/1' })).toBe(false);
  });
});
