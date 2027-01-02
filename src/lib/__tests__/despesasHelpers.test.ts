import { describe, it, expect } from 'vitest';
import {
  isValidAnalyticalAccountCode,
  pickValidAnalyticalAccountCode,
  formatParcelaLabel,
  mapTipoRecorrenciaToFlRec,
  parseSuperlogicaWriteError,
  isPositiveNumericId,
  suppliersMatchStrictly,
  cleanStr,
  formatConsumoNumber,
  unidadeConsumoToFlag,
  normalizeUnidadeConsumo,
} from '../superlogica/despesasHelpers';
import { calcularApropriacoesDarf } from '../../components/darf/darfHelpers';
import { sumMoney } from '../money';
import type { DarfDocumento } from '../darfParser';

describe('despesasHelpers — validações contábeis, recorrência, fornecedores e erros de escrita', () => {
  it('valida códigos analíticos hierárquicos e ignora IDs internos inválidos', () => {
    expect(isValidAnalyticalAccountCode('2.1.1')).toBe(true);
    expect(isValidAnalyticalAccountCode('2.01.003')).toBe(true);
    expect(isValidAnalyticalAccountCode('15')).toBe(false);
    expect(isValidAnalyticalAccountCode('2.1')).toBe(false);
    expect(isValidAnalyticalAccountCode('2.0.0')).toBe(false);
    expect(isValidAnalyticalAccountCode('')).toBe(false);

    expect(pickValidAnalyticalAccountCode('15', '2.0', '2.3.10', '2.1.1')).toBe('2.3.10');
    expect(pickValidAnalyticalAccountCode(null, '0', '99')).toBe('');
  });

  it('formata rótulos de parcela e mapeia flags de recorrência (criação vs edição)', () => {
    expect(formatParcelaLabel(2, 6)).toBe('2 de 6');
    expect(formatParcelaLabel(3, 0)).toBe('Parcela 3');
    expect(formatParcelaLabel(1, 1)).toBeUndefined();

    expect(mapTipoRecorrenciaToFlRec('recorrente_fixa')).toBe('1');
    expect(mapTipoRecorrenciaToFlRec('recorrente_variavel')).toBe('2');
    expect(mapTipoRecorrenciaToFlRec('extraordinaria')).toBe('0');
    expect(mapTipoRecorrenciaToFlRec('sindico')).toBe('3');
    expect(mapTipoRecorrenciaToFlRec('avulsa', undefined, false)).toBe('-1');
    expect(mapTipoRecorrenciaToFlRec('avulsa', undefined, true)).toBe('0');
  });

  it('interpreta erros de escrita HTTP e status embutido no payload da Superlógica', () => {
    expect(parseSuperlogicaWriteError(500, { msg: 'Falha interna' })).toBe('Falha interna');
    expect(parseSuperlogicaWriteError(200, [{ status: '500', msg: 'Período fechado' }])).toBe(
      'Período fechado'
    );
    expect(parseSuperlogicaWriteError(200, { status: '400', error: 'Conta inválida' })).toBe(
      'Conta inválida'
    );
    expect(parseSuperlogicaWriteError(200, [{ status: '200', data: { id: 123 } }])).toBeNull();
  });

  it('valida IDs positivos, correspondência de fornecedores e normalizadores de consumo', () => {
    expect(isPositiveNumericId('42')).toBe(true);
    expect(isPositiveNumericId('0')).toBe(false);
    expect(isPositiveNumericId('-1')).toBe(false);
    expect(isPositiveNumericId('abc')).toBe(false);

    expect(suppliersMatchStrictly('NEOENERGIA BRASILIA', 'Neoenergia Brasília S/A')).toBe(true);
    expect(suppliersMatchStrictly('CAESB', 'ELEVADORES ATLAS')).toBe(false);

    expect(cleanStr('  0000-00-00  ')).toBeUndefined();
    expect(cleanStr('  NF 123  ')).toBe('NF 123');
    expect(formatConsumoNumber('12.500000')).toBe('12,5');
    expect(formatConsumoNumber('0')).toBeUndefined();
    expect(unidadeConsumoToFlag('Kw/H')).toBe('1');
    expect(unidadeConsumoToFlag('Min')).toBe('2');
    expect(normalizeUnidadeConsumo('0', true)).toBe('M³');
    expect(normalizeUnidadeConsumo('0', false)).toBeUndefined();
    expect(normalizeUnidadeConsumo('1', false)).toBe('Kw/H');
  });
});

describe('darfHelpers — rateio contábil DARF com precisão em centavos inteiros', () => {
  it('distribui retenções (1162, 5952, 1708), contribuintes individuais e sobra exata em Encargos Sociais', () => {
    const doc = {
      valorTotal: 1000.03,
      totaisPorCodigo: [
        { codigo: '1162', valorTotal: 110.01 },
        { codigo: '5952', valorTotal: 46.51 },
        { codigo: '1708', valorTotal: 15.01 },
      ],
      itens: [
        { codigo: '1162', denominacao: 'CP RETIDA NF', total: 110.01 },
        { codigo: '1082', denominacao: 'CP SEGURADOS - CONTRIBUINTE INDIVIDUAL', total: 120.1 },
        { codigo: '1082', denominacao: 'CONTRIBUINTE INDIVIDUAL AUTONOMO', total: 80.2 },
        { codigo: '1138', denominacao: 'CP PATRONAL EMPREGADOS', total: 628.2 },
      ],
      dadosPersonaSql: {
        inssTotalIndividuais: 200.3,
        irContribuintesIndividuais: 35.15,
      },
    } as unknown as DarfDocumento;

    const apropriacoes = calcularApropriacoesDarf(doc);
    const byCode = new Map(apropriacoes.map((a) => [a.codigoConta, a.valor]));

    expect(byCode.get('2.8.2')).toBe(110.01);
    expect(byCode.get('2.8.3')).toBe(46.51);
    expect(byCode.get('2.8.4')).toBe(15.01);
    expect(byCode.get('2.8.1')).toBe(200.3);
    expect(byCode.get('2.8.7')).toBe(35.15);
    expect(byCode.get('2.1.5')).toBe(593.05);
    expect(sumMoney(apropriacoes.map((a) => a.valor))).toBe(1000.03);
  });
});
