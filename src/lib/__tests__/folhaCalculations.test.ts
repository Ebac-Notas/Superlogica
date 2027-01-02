import { describe, it, expect } from 'vitest';
import type { PaystubRow } from '../folha/types';
import {
  parseCurrency,
  classify13thRow,
  calculateTotals,
  calculateReferences,
  calculateFullReferences,
  getDefaultPayrollDueDate,
  adjustPaystubValues,
  adjustPaystubValuesForPdf,
} from '../folha/calculations';

describe('folha/calculations — rubricas, 13º salário e rateio de folha', () => {
  it('converte valores monetários brasileiros corretamente', () => {
    expect(parseCurrency('1.234,56')).toBe(1234.56);
    expect(parseCurrency('0,00')).toBe(0);
    expect(parseCurrency('')).toBe(0);
  });

  it('soma alimentação e transporte ignorando linhas de transporte com percentual (%)', () => {
    const rows: PaystubRow[] = [
      { Rubrica: '001', Descrição: 'SALÁRIO BASE', Rendimentos: '3.000,00', Descontos: '0,00' },
      { Rubrica: '010', Descrição: 'VALE ALIMENTAÇÃO', Rendimentos: '600,00', Descontos: '0,00' },
      { Rubrica: '011', Descrição: 'DESC. ALIMENTAÇÃO', Rendimentos: '0,00', Descontos: '50,00' },
      { Rubrica: '020', Descrição: 'VALE TRANSPORTE', Rendimentos: '220,00', Descontos: '0,00' },
      { Rubrica: '021', Descrição: 'DESC. VALE TRANSPORTE 6%', Rendimentos: '0,00', Descontos: '180,00' },
    ];

    const res = calculateTotals(rows);
    expect(res.alimentacaoSum).toBe(550);
    expect(res.transporteSum).toBe(220);
    expect(res.decimoTerceiroTipo).toBe('none');
    expect(res.decimoTerceiroSum).toBe(0);
  });

  it('classifica 1ª parcela (adiantamento) de 13º sem deduções', () => {
    const rows: PaystubRow[] = [
      { Rubrica: '050', Descrição: 'ADIANTAMENTO 13º SALÁRIO', Rendimentos: '1.500,00', Descontos: '0,00' },
    ];

    expect(classify13thRow(rows[0])).toBe('adiantamento');
    const res = calculateTotals(rows);
    expect(res.decimoTerceiroTipo).toBe('adiantamento');
    expect(res.decimoTerceiroComplemento).toBe('Adiantamento');
    expect(res.decimoTerceiroSum).toBe(1500);
  });

  it('calcula 2ª parcela de 13º abatendo INSS, IRRF e desconto de adiantamento', () => {
    const rows: PaystubRow[] = [
      { Rubrica: '051', Descrição: '13º SALÁRIO INTEGRAL', Rendimentos: '3.000,00', Descontos: '0,00' },
      { Rubrica: '052', Descrição: 'DESCONTO DE ADIANTAMENTO 13º', Rendimentos: '0,00', Descontos: '1.500,00' },
      { Rubrica: '053', Descrição: 'INSS 13º SALÁRIO', Rendimentos: '0,00', Descontos: '263,06' },
      { Rubrica: '054', Descrição: 'I.R.R.F. 13º SALÁRIO', Rendimentos: '0,00', Descontos: '45,10' },
    ];

    expect(classify13thRow(rows[0])).toBe('rendimento');
    expect(classify13thRow(rows[1])).toBe('deducao');
    expect(classify13thRow(rows[2])).toBe('deducao');
    expect(classify13thRow(rows[3])).toBe('deducao');

    const res = calculateTotals(rows);
    expect(res.decimoTerceiroTipo).toBe('segunda_parcela');
    expect(res.decimoTerceiroBruto).toBe(3000);
    expect(res.decimoTerceiroDeducoes).toBe(1808.16);
    expect(res.decimoTerceiroSum).toBe(1191.84);
  });

  it('calcula referências mensais e 5º dia útil corretamente (inclusive virada de ano)', () => {
    expect(calculateReferences('2026-12')).toEqual({ salarioRef: '12/26', beneficioRef: '01/27' });
    expect(calculateFullReferences('2026-12')).toEqual({ salarioRefFull: '12/2026', beneficioRefFull: '01/2027' });

    // Ref 2026-09 -> Outubro/2026: 1=Qui(1), 2=Sex(2), 3=Sab, 4=Dom, 5=Seg(3), 6=Ter(4), 7=Qua(5)
    expect(getDefaultPayrollDueDate('2026-09')).toBe('2026-10-07');
  });

  it('mantém soma exata no rateio para PDF e preserva total líquido no Excel', () => {
    const excel = adjustPaystubValues(4000, -20, 200, 500);
    expect(excel.salario).toBe(4000);
    expect(excel.alimentacao).toBe(0);
    expect(excel.transporte).toBe(200);
    expect(excel.decimoTerceiro).toBe(500);

    const pdf = adjustPaystubValuesForPdf(4000, 500, 200, 300);
    expect(pdf.salario).toBe(3000);
    expect(pdf.salario + pdf.alimentacao + pdf.transporte + pdf.decimoTerceiro).toBe(4000);
  });
});
