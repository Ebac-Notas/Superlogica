import { describe, it, expect } from 'vitest';
import {
  getPreviousCompetencia,
  formatCompetenciaLabel,
  calculateSuggestedDueDate,
  getMonthsInRange,
  getRecurrentOccurrenceKey,
  isComplementEqualToCategory,
  extractRealComplementFromDespesa,
  getCompetenciasForDueDate,
  findSimilarPendingRecurrentExpenses,
} from '../recurrentExpensesService';
import type { DespesaItem, DespesaRecorrentePendente } from '../../types';

describe('recurrentExpensesService — competências, chaves e complemento real', () => {
  it('calcula competência anterior, rótulos e meses no intervalo incluindo virada de ano', () => {
    expect(getPreviousCompetencia('2026-01')).toBe('2025-12');
    expect(getPreviousCompetencia('2026-03')).toBe('2026-02');
    expect(formatCompetenciaLabel('2026-03')).toMatch(/mar/i);

    expect(calculateSuggestedDueDate(31, '2026-02')).toBe('2026-02-28');
    expect(calculateSuggestedDueDate(31, '2024-02')).toBe('2024-02-29');
    expect(calculateSuggestedDueDate(10, '2026-04')).toBe('2026-04-10');

    expect(getMonthsInRange('2025-11-15', '2026-02-05')).toEqual([
      '2025-11',
      '2025-12',
      '2026-01',
      '2026-02',
    ]);
  });

  it('gera chave única de ocorrência recorrente sem colisão entre meses ou matrículas', () => {
    const kMar = getRecurrentOccurrenceKey({
      id: 'rec-5',
      idCondominio: '10',
      competenciaMesAno: '2026-03',
      fornecedor: 'CAESB',
      diaVencimentoPrevisto: 12,
      consumoMatricula: '445566',
    });
    const kAbr = getRecurrentOccurrenceKey({
      id: 'rec-5',
      idCondominio: '10',
      competenciaMesAno: '2026-04',
      fornecedor: 'CAESB',
      diaVencimentoPrevisto: 12,
      consumoMatricula: '445566',
    });
    const kOutroMedidor = getRecurrentOccurrenceKey({
      id: 'rec-5',
      idCondominio: '10',
      competenciaMesAno: '2026-03',
      fornecedor: 'CAESB',
      diaVencimentoPrevisto: 12,
      consumoMatricula: '778899',
    });

    expect(kMar).not.toBe(kAbr);
    expect(kMar).not.toBe(kOutroMedidor);
  });

  it('filtra complementos iguais ao nome da categoria e prioriza apropriação real', () => {
    expect(isComplementEqualToCategory('Energia Elétrica', 'Energia Eletrica')).toBe(true);
    expect(isComplementEqualToCategory('Bloco A - Medidor 12', 'Energia Eletrica')).toBe(false);

    const desp: DespesaItem = {
      id: '1',
      idCondominio: '10',
      fornecedor: 'NEOENERGIA',
      contaContabil: '2.2.1',
      descricaoConta: 'Energia Elétrica',
      complemento: 'Energia Elétrica',
      valor: 500,
      vencimento: '2026-03-10',
      formaPagamento: 'Boleto',
      liquidada: false,
      recorrente: 'recorrente_fixa',
      flRecorrente: '1',
      apropriacoes: [
        {
          contaContabil: '2.2.1',
          descricaoConta: 'Energia Elétrica',
          complemento: 'Consumo Quadro Bombas',
          valor: 500,
          especial: false,
        },
      ],
    };

    expect(extractRealComplementFromDespesa(desp)).toBe('Consumo Quadro Bombas');
  });

  it('retorna competências vizinhas quando o vencimento está nas bordas do mês', () => {
    const inicioMes = getCompetenciasForDueDate('2026-04-02');
    expect(inicioMes).toContain('2026-04');
    expect(inicioMes).toContain('2026-03');

    const fimMes = getCompetenciasForDueDate('2026-03-30');
    expect(fimMes).toContain('2026-03');
    expect(fimMes).toContain('2026-04');
  });
});

describe('recurrentExpensesService — detecção de recorrentes semelhantes ao lançamento', () => {
  const pool: DespesaRecorrentePendente[] = [
    {
      id: 'rec-100',
      idCondominio: '42',
      condominioNome: 'EDIFICIO HORIZONTE',
      fornecedor: 'ELEVADORES ATLAS SCHINDLER S/A',
      idContato: '501',
      contaContabil: '2.3.1',
      descricaoConta: 'Manutencao de Elevadores',
      complemento: 'Contrato mensal',
      ultimoValor: 2400,
      diaVencimentoPrevisto: 15,
      dataVencimentoSugerida: '2026-03-15',
      competenciaMesAno: '2026-03',
      tipoRecorrencia: 'recorrente_fixa',
      status: 'nao_lancada',
    },
    {
      id: 'rec-200',
      idCondominio: '99',
      condominioNome: 'OUTRO CONDOMINIO',
      fornecedor: 'ELEVADORES ATLAS SCHINDLER S/A',
      idContato: '501',
      contaContabil: '2.3.1',
      descricaoConta: 'Manutencao de Elevadores',
      complemento: 'Contrato mensal',
      ultimoValor: 2400,
      diaVencimentoPrevisto: 15,
      dataVencimentoSugerida: '2026-03-15',
      competenciaMesAno: '2026-03',
      tipoRecorrencia: 'recorrente_fixa',
      status: 'nao_lancada',
    },
  ];

  it('encontra correspondência forte quando condomínio, fornecedor, data (±10d) e valor (±15%) batem', () => {
    const matches = findSimilarPendingRecurrentExpenses(pool, {
      idCondominio: '42',
      fornecedor: 'ELEVADORES ATLAS SCHINDLER LTDA',
      idContato: '501',
      vencimentoIso: '2026-03-17',
      valorBruto: 2450,
      contaContabil: '2.3.1',
    });

    expect(matches).toHaveLength(1);
    expect(matches[0].item.id).toBe('rec-100');
    expect(matches[0].supplierMatchReason).toBe('id_contato');
    expect(matches[0].daysDiff).toBe(2);
    expect(matches[0].sameConta).toBe(true);
  });

  it('rejeita quando a data excede 10 dias ou o valor diverge muito do previsto', () => {
    const farDate = findSimilarPendingRecurrentExpenses(pool, {
      idCondominio: '42',
      fornecedor: 'ELEVADORES ATLAS SCHINDLER',
      idContato: '501',
      vencimentoIso: '2026-03-30', // 15 dias de diferença
      valorBruto: 2400,
    });
    expect(farDate).toHaveLength(0);

    const farValue = findSimilarPendingRecurrentExpenses(pool, {
      idCondominio: '42',
      fornecedor: 'ELEVADORES ATLAS SCHINDLER',
      idContato: '501',
      vencimentoIso: '2026-03-15',
      valorBruto: 4500, // quase o dobro
    });
    expect(farValue).toHaveLength(0);
  });
});
