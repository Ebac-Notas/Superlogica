import { describe, it, expect } from 'vitest';
import {
  buildRecorrenciaChave,
  getMonthDateRange,
  getNextMonthDateRange,
  getPrevMonthDateRange,
  resolveReminderDateInCompetencia,
  evaluateLembreteDespesaStatus,
  isSupabaseMissingTableError,
  type LembreteRecord,
  type LembreteBaixaRecord,
} from '../lembretesService';
import type { DespesaItem } from '../../types';

function makeDespesa(overrides: Partial<DespesaItem>): DespesaItem {
  return {
    id: 'desp-1',
    idCondominio: '10',
    fornecedor: 'NEOENERGIA BRASILIA',
    contaContabil: '2.2.1',
    descricaoConta: 'Energia Eletrica',
    complemento: 'Energia area comum',
    valor: 850.4,
    vencimento: '2026-03-15',
    status: 'pendente',
    ...overrides,
  } as DespesaItem;
}

function makeLembreteDespesa(overrides: Partial<LembreteRecord> = {}): LembreteRecord {
  return {
    id: 'lemb-1',
    tipo: 'despesa',
    titulo: 'Contas de Energia',
    anotacoes: '',
    prioridade: 'media',
    id_condominio: '10',
    condominio_nome: 'EDIFICIO HORIZONTE',
    periodicidade: 'mensal',
    dia_lembrete: 15,
    data_lembrete: null,
    recorrencias_vinculadas: [],
    categoria: 'outro',
    login_usuario: null,
    senha_valor: null,
    possui_senha: false,
    fixado: false,
    ativo: true,
    criado_por_email: 'op@empresa.com',
    atualizado_por_email: 'op@empresa.com',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('lembretesService — chaves, calendário mensal e detecção de erros', () => {
  it('gera chave determinística de recorrência diferenciando matrículas', () => {
    const k1 = buildRecorrenciaChave({
      idCondominio: '10',
      fornecedor: '  Neoenergia Brasília ',
      contaContabil: '2.2.1',
      consumoMatricula: '123.456-7',
    });
    const k2 = buildRecorrenciaChave({
      idCondominio: '10',
      fornecedor: 'NEOENERGIA BRASILIA',
      contaContabil: '2.2.1',
      consumoMatricula: '1234567',
    });
    const k3 = buildRecorrenciaChave({
      idCondominio: '10',
      fornecedor: 'NEOENERGIA BRASILIA',
      contaContabil: '2.2.1',
      consumoMatricula: '9999999',
    });

    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);
  });

  it('calcula intervalos de mês atual, anterior e seguinte incluindo virada de ano e bissexto', () => {
    expect(getMonthDateRange('2024-02')).toEqual({
      dtInicio: '2024-02-01',
      dtFim: '2024-02-29',
    });
    expect(getMonthDateRange('2025-02')).toEqual({
      dtInicio: '2025-02-01',
      dtFim: '2025-02-28',
    });
    expect(getPrevMonthDateRange('2026-01')).toEqual({
      dtInicio: '2025-12-01',
      dtFim: '2025-12-31',
    });
    expect(getNextMonthDateRange('2025-12')).toEqual({
      dtInicio: '2026-01-01',
      dtFim: '2026-01-31',
    });
  });

  it('ajusta dia de lembrete mensal para último dia válido do mês (ex.: dia 31 em fevereiro)', () => {
    const lemb31 = makeLembreteDespesa({ periodicidade: 'mensal', dia_lembrete: 31 });
    expect(resolveReminderDateInCompetencia(lemb31, '2026-02')).toBe('2026-02-28');
    expect(resolveReminderDateInCompetencia(lemb31, '2024-02')).toBe('2024-02-29');
    expect(resolveReminderDateInCompetencia(lemb31, '2026-04')).toBe('2026-04-30');

    const lembUnica = makeLembreteDespesa({
      periodicidade: 'unica',
      dia_lembrete: null,
      data_lembrete: '2026-05-12',
    });
    expect(resolveReminderDateInCompetencia(lembUnica, '2026-05')).toBe('2026-05-12');
  });

  it('identifica erros de tabela ausente no Supabase sem falso positivo', () => {
    expect(isSupabaseMissingTableError({ code: '42P01', message: 'relation does not exist' })).toBe(true);
    expect(isSupabaseMissingTableError({ code: 'PGRST205', message: 'schema cache' })).toBe(true);
    expect(isSupabaseMissingTableError({ code: '23505', message: 'duplicate key' })).toBe(false);
    expect(isSupabaseMissingTableError(null)).toBe(false);
  });
});

describe('lembretesService — conciliação automática 1-para-1 e baixa manual', () => {
  it('impede que uma única despesa dê baixa em duas contas/matrículas distintas', () => {
    const itemMedidorA = {
      chave: buildRecorrenciaChave({
        idCondominio: '10',
        fornecedor: 'NEOENERGIA',
        contaContabil: '2.2.1',
        consumoMatricula: '111111',
      }),
      fornecedor: 'NEOENERGIA',
      contaContabil: '2.2.1',
      descricaoConta: 'Energia Eletrica',
      complemento: 'Medidor A',
      consumoMatricula: '111111',
      diaVencimentoPrevisto: 15,
    };
    const itemMedidorB = {
      chave: buildRecorrenciaChave({
        idCondominio: '10',
        fornecedor: 'NEOENERGIA',
        contaContabil: '2.2.1',
        consumoMatricula: '222222',
      }),
      fornecedor: 'NEOENERGIA',
      contaContabil: '2.2.1',
      descricaoConta: 'Energia Eletrica',
      complemento: 'Medidor B',
      consumoMatricula: '222222',
      diaVencimentoPrevisto: 15,
    };

    const lembrete = makeLembreteDespesa({
      recorrencias_vinculadas: [itemMedidorA, itemMedidorB],
    });

    const despesasMap = new Map<string, DespesaItem[]>([
      [
        '10',
        [
          makeDespesa({
            id: 'd1',
            fornecedor: 'NEOENERGIA',
            consumoMatricula: '111111',
          }),
        ],
      ],
    ]);

    const status = evaluateLembreteDespesaStatus(lembrete, '2026-03', despesasMap);
    expect(status.totalVinculadas).toBe(2);
    expect(status.lancadasCount).toBe(1);
    expect(status.faltantesCount).toBe(1);
    expect(status.autoConcluido).toBe(false);
    expect(status.concluido).toBe(false);
    expect(status.itens[0].lancada).toBe(true);
    expect(status.itens[1].lancada).toBe(false);

    // Agora com ambas as matrículas lançadas -> conclui automaticamente
    despesasMap.set('10', [
      makeDespesa({ id: 'd1', fornecedor: 'NEOENERGIA', consumoMatricula: '111111' }),
      makeDespesa({ id: 'd2', fornecedor: 'NEOENERGIA', consumoMatricula: '222222' }),
    ]);
    const statusFull = evaluateLembreteDespesaStatus(lembrete, '2026-03', despesasMap);
    expect(statusFull.lancadasCount).toBe(2);
    expect(statusFull.faltantesCount).toBe(0);
    expect(statusFull.autoConcluido).toBe(true);
    expect(statusFull.concluido).toBe(true);
    expect(statusFull.urgencia).toBe('concluido');
  });

  it('respeita baixa manual e hidrata status persistido quando hasLiveAudit=false', () => {
    const item = {
      chave: 'chave-agua-1',
      fornecedor: 'CAESB',
      contaContabil: '2.2.2',
      descricaoConta: 'Agua e Esgoto',
      complemento: 'Consumo mensal',
      diaVencimentoPrevisto: 10,
    };
    const lembrete = makeLembreteDespesa({
      dia_lembrete: 10,
      recorrencias_vinculadas: [item],
    });

    const baixaManual: LembreteBaixaRecord = {
      id: 'b1',
      lembrete_id: 'lemb-1',
      competencia: '2026-03',
      baixado_manual: true,
      auto_concluido: false,
      lancadas_count: 0,
      total_vinculadas: 1,
      itens_status: [],
      observacao: 'Isento este mês',
      baixado_por_email: 'op@empresa.com',
      created_at: '2026-03-05T10:00:00Z',
      updated_at: '2026-03-05T10:00:00Z',
    };

    const statusManual = evaluateLembreteDespesaStatus(
      lembrete,
      '2026-03',
      new Map(),
      baixaManual
    );
    expect(statusManual.baixadoManual).toBe(true);
    expect(statusManual.concluido).toBe(true);
    expect(statusManual.urgencia).toBe('concluido');

    const baixaPersistida: LembreteBaixaRecord = {
      ...baixaManual,
      baixado_manual: false,
      auto_concluido: true,
      lancadas_count: 1,
      itens_status: [{ chave: 'chave-agua-1', lancada: true }],
    };

    const statusOffline = evaluateLembreteDespesaStatus(
      lembrete,
      '2026-03',
      new Map(),
      baixaPersistida,
      { hasLiveAudit: false }
    );
    expect(statusOffline.lancadasCount).toBe(1);
    expect(statusOffline.autoConcluido).toBe(true);
    expect(statusOffline.concluido).toBe(true);
  });
});
