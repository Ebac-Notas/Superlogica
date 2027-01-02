import { describe, it, expect } from 'vitest';
import type { DespesaParcelaResumo } from '../../types';
import {
  distributeAmountAcrossCount,
  classifyParcela,
  computeVisualParcelaLabels,
  validateParcelaIndividualEdit,
  validateParcelaDeletion,
  buildMergeParcelasPreview,
  suggestNextParcelaVencimento,
  computeValorLiquidoNotaAlvo,
  computeOpenParcelasRecalculationPlan,
} from '../parcelasManager';

function makeParcela(overrides: Partial<DespesaParcelaResumo> = {}): DespesaParcelaResumo {
  return {
    idParcela: '101',
    vencimento: '2026-05-10',
    valor: 100,
    valorOriginal: 100,
    liquidada: false,
    ...overrides,
  };
}

describe('parcelasManager — rateio exato de centavos e classificação', () => {
  it('distribui centavos exatos na última parcela sem drift de ponto flutuante', () => {
    expect(distributeAmountAcrossCount(100, 3)).toEqual([33.33, 33.33, 33.34]);
    expect(distributeAmountAcrossCount(1000, 6)).toEqual([166.66, 166.66, 166.66, 166.66, 166.66, 166.7]);
    expect(distributeAmountAcrossCount(250.5, 1)).toEqual([250.5]);
    expect(distributeAmountAcrossCount(100, 0)).toEqual([]);
  });

  it('classifica corretamente parcelas liquidadas, em remessa bancária e abertas editáveis', () => {
    const liq = classifyParcela(makeParcela({ idParcela: 'p_10', liquidada: true, dataLiquidacao: '2026-04-02' }));
    expect(liq.state).toBe('LIQUIDADA');
    expect(liq.editable).toBe(false);

    const remessaMap = new Map<string, string>([
      ['20', 'Remessa enviada'],
      ['21', 'Cancelada'],
    ]);
    const emRemessa = classifyParcela(makeParcela({ idParcela: '20' }), null, remessaMap);
    expect(emRemessa.state).toBe('EM_REMESSA');
    expect(emRemessa.editable).toBe(false);

    const cancelada = classifyParcela(makeParcela({ idParcela: '21' }), null, remessaMap);
    expect(cancelada.state).toBe('ABERTA_EDITAVEL');
    expect(cancelada.editable).toBe(true);
  });

  it('gera rótulos visuais cronológicos corretamente', () => {
    const parcelas = [
      makeParcela({ idParcela: '3', vencimento: '2026-07-10' }),
      makeParcela({ idParcela: '1', vencimento: '2026-05-10' }),
      makeParcela({ idParcela: '2', vencimento: '2026-06-10' }),
    ];

    const labels = computeVisualParcelaLabels(parcelas, 'visual_all_chronological');
    expect(labels.get('1')?.label).toBe('1 de 3');
    expect(labels.get('2')?.label).toBe('2 de 3');
    expect(labels.get('3')?.shortLabel).toBe('3/3');
  });
});

describe('parcelasManager — validações de edição, exclusão e unificação', () => {
  it('bloqueia edição de parcela liquidada e valores/datas inválidos', () => {
    const liq = makeParcela({ idParcela: '1', liquidada: true });
    expect(validateParcelaIndividualEdit(liq, { vencimento: '2026-05-10', valor: 100 })).not.toBeNull();

    const aberta = makeParcela({ idParcela: '2', liquidada: false });
    expect(validateParcelaIndividualEdit(aberta, { vencimento: '2026-05-10', valor: 0 })).not.toBeNull();
    expect(validateParcelaIndividualEdit(aberta, { vencimento: '2026-02-30', valor: 150 })).not.toBeNull();
    expect(validateParcelaIndividualEdit(aberta, { vencimento: '2026-05-20', valor: 150 })).toBeNull();
  });

  it('impede excluir a última parcela da série ou uma parcela protegida', () => {
    const unica = [makeParcela({ idParcela: '1' })];
    expect(validateParcelaDeletion(unica, '1')).toContain('única parcela');

    const serie = [
      makeParcela({ idParcela: '1', liquidada: true }),
      makeParcela({ idParcela: '2', liquidada: false }),
    ];
    expect(validateParcelaDeletion(serie, '1')).not.toBeNull();
    expect(validateParcelaDeletion(serie, '2')).toBeNull();
  });

  it('monta preview de unificação de parcelas abertas e bloqueia se houver liquidada selecionada', () => {
    const serie = [
      makeParcela({ idParcela: '1', vencimento: '2026-05-10', valor: 200, liquidada: true }),
      makeParcela({ idParcela: '2', vencimento: '2026-06-10', valor: 200, liquidada: false }),
      makeParcela({ idParcela: '3', vencimento: '2026-07-10', valor: 200, liquidada: false }),
    ];

    const invalid = buildMergeParcelasPreview(serie, ['1', '2'], { vencimento: '2026-06-10', valorFinal: 400 });
    expect(invalid.valid).toBe(false);

    const valid = buildMergeParcelasPreview(serie, ['2', '3'], { vencimento: '2026-06-15', valorFinal: 380 });
    expect(valid.valid).toBe(true);
    expect(valid.survivingParcela?.idParcela).toBe('2');
    expect(valid.absorbedParcelas.map((p) => p.idParcela)).toEqual(['3']);
    expect(valid.beforeTotal).toBe(400);
    expect(valid.afterTotal).toBe(380);
    expect(valid.diffAmount).toBe(-20);
    expect(valid.totalParcelasAfter).toBe(2);
  });

  it('sugere vencimento +1 mês ajustando o último dia do mês corretamente', () => {
    const parcelas = [makeParcela({ idParcela: '1', vencimento: '2026-01-31' })];
    expect(suggestNextParcelaVencimento(parcelas)).toBe('2026-02-28');
  });
});

describe('parcelasManager — recálculo do saldo líquido da nota', () => {
  it('desconta retenções do valor total da NF e ignora juros/multas no principal', () => {
    const parcelas = [
      makeParcela({ idParcela: '1', valor: 515, valorOriginal: 500, valorJuros: 5, valorMulta: 10 }),
      makeParcela({ idParcela: '2', valor: 500, valorOriginal: 500 }),
    ];

    expect(
      computeValorLiquidoNotaAlvo({ valorTotalNf: 1100, valor: 1000 }, parcelas, 100)
    ).toBe(1000);

    expect(
      computeValorLiquidoNotaAlvo({ valor: 1015 }, parcelas, 0)
    ).toBe(1000);
  });

  it('recalcula parcelas abertas preservando parcelas liquidadas e edição fixa', () => {
    const serie = [
      makeParcela({ idParcela: '1', vencimento: '2026-04-10', valor: 300, valorOriginal: 300, liquidada: true }),
      makeParcela({ idParcela: '2', vencimento: '2026-05-10', valor: 350, valorOriginal: 350, liquidada: false }),
      makeParcela({ idParcela: '3', vencimento: '2026-06-10', valor: 350, valorOriginal: 350, liquidada: false }),
    ];

    // Total líquido alvo = 1000. Parcela 1 travada em 300. Operador fixa parcela 2 em 500 -> parcela 3 deve virar 200.
    const plan = computeOpenParcelasRecalculationPlan({
      allParcelas: serie,
      targetNotaLiquida: 1000,
      fixedOpenOverrides: { '2': 500 },
    });

    expect(plan.valid).toBe(true);
    expect(plan.lockedPrincipalTotal).toBe(300);
    expect(plan.fixedPrincipalTotal).toBe(500);
    expect(plan.remainingForRedistribution).toBe(200);
    expect(plan.adjustments).toHaveLength(1);
    expect(plan.adjustments[0].idParcela).toBe('3');
    expect(plan.adjustments[0].newPrincipal).toBe(200);
    expect(plan.adjustments[0].delta).toBe(-150);
  });

  it('recalcula corretamente ao incluir nova parcela automática mantendo soma exata', () => {
    const serie = [
      makeParcela({ idParcela: '1', vencimento: '2026-05-10', valor: 500, valorOriginal: 500 }),
      makeParcela({ idParcela: '2', vencimento: '2026-06-10', valor: 500, valorOriginal: 500 }),
    ];

    const plan = computeOpenParcelasRecalculationPlan({
      allParcelas: serie,
      targetNotaLiquida: 1000,
      includeNewParcela: true,
    });

    expect(plan.valid).toBe(true);
    expect(plan.adjustments.map((a) => a.newPrincipal)).toEqual([333.33, 333.33]);
    expect(plan.newParcelaSuggestedValue).toBe(333.34);
  });

  it('rejeita plano quando valor fixo excede o líquido da nota', () => {
    const serie = [
      makeParcela({ idParcela: '1', vencimento: '2026-04-10', valor: 600, valorOriginal: 600, liquidada: true }),
      makeParcela({ idParcela: '2', vencimento: '2026-05-10', valor: 400, valorOriginal: 400, liquidada: false }),
    ];

    const plan = computeOpenParcelasRecalculationPlan({
      allParcelas: serie,
      targetNotaLiquida: 1000,
      fixedOpenOverrides: { '2': 500 },
    });

    expect(plan.valid).toBe(false);
    expect(plan.error).toContain('excede o líquido da nota');
  });
});
