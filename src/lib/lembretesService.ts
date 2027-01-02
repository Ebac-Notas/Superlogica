import { supabase } from './supabase';
import {
  CondominioItem,
  ContaAnalitica,
  DespesaItem,
  DespesaRecorrentePendente,
} from '../types';
import { normalizeSearchText } from './stringUtils';
import {
  fetchDespesas,
  fetchDespesasRecorrentesNaoLancadas,
} from './superlogica';
import {
  getLaunchedRecurrentMap,
  getRecurrentOccurrenceKey,
} from './recurrentExpensesService';

export type LembreteTipo = 'despesa' | 'anotacao';
export type LembretePrioridade = 'baixa' | 'media' | 'alta';
export type LembretePeriodicidade = 'mensal' | 'unica';
export type AnotacaoCategoria = 'acesso' | 'inscricao' | 'rotina' | 'contato' | 'outro';

export interface RecorrenciaVinculadaItem {
  chave: string;
  fornecedor: string;
  contaContabil: string;
  descricaoConta: string;
  complemento: string;
  consumoMatricula?: string;
  codigoInstalacao?: string;
  diaVencimentoPrevisto?: number;
  ultimoValor?: number;
}

export interface LembreteRecord {
  id: string;
  tipo: LembreteTipo;
  titulo: string;
  anotacoes: string;
  prioridade: LembretePrioridade;
  id_condominio: string | null;
  condominio_nome: string | null;
  periodicidade: LembretePeriodicidade;
  dia_lembrete: number | null;
  data_lembrete: string | null; // YYYY-MM-DD
  recorrencias_vinculadas: RecorrenciaVinculadaItem[];
  categoria: AnotacaoCategoria;
  login_usuario: string | null;
  senha_valor?: string | null;
  possui_senha?: boolean;
  fixado: boolean;
  ativo: boolean;
  criado_por_email: string | null;
  atualizado_por_email: string | null;
  created_at: string;
  updated_at: string;
}

export interface PersistedLinkedItemStatus {
  chave: string;
  lancada: boolean;
  despesaEncontrada?: {
    id: string;
    vencimento: string;
    valor: number;
    liquidada: boolean;
  };
}

export interface LembreteBaixaRecord {
  id: string;
  lembrete_id: string;
  competencia: string; // YYYY-MM
  baixado_manual: boolean;
  auto_concluido?: boolean;
  lancadas_count?: number;
  total_vinculadas?: number;
  itens_status?: PersistedLinkedItemStatus[];
  verificado_em?: string | null;
  observacao: string | null;
  baixado_por_email: string | null;
  created_at: string;
  updated_at: string;
}

export interface LembreteInput {
  tipo: LembreteTipo;
  titulo: string;
  anotacoes: string;
  prioridade: LembretePrioridade;
  id_condominio?: string | null;
  condominio_nome?: string | null;
  periodicidade?: LembretePeriodicidade;
  dia_lembrete?: number | null;
  data_lembrete?: string | null;
  recorrencias_vinculadas?: RecorrenciaVinculadaItem[];
  categoria?: AnotacaoCategoria;
  login_usuario?: string | null;
  senha_valor?: string | null;
  remover_senha?: boolean;
  fixado?: boolean;
}

export interface LinkedRecurrenceStatus {
  item: RecorrenciaVinculadaItem;
  lancada: boolean;
  despesaEncontrada?: {
    id: string;
    vencimento: string;
    valor: number;
    liquidada: boolean;
  };
}

export interface LembreteDespesaStatus {
  totalVinculadas: number;
  lancadasCount: number;
  faltantesCount: number;
  itens: LinkedRecurrenceStatus[];
  autoConcluido: boolean;
  baixadoManual: boolean;
  baixaManualRecord?: LembreteBaixaRecord;
  concluido: boolean;
  dataAlvoIso: string | null; // YYYY-MM-DD na competência
  urgencia: 'concluido' | 'atrasado' | 'hoje' | 'proximo';
}

function extractSupabaseErrorInfo(error: unknown): { code: string; message: string } {
  if (!error || typeof error !== 'object') {
    return { code: '', message: typeof error === 'string' ? error : '' };
  }
  const obj = error as { code?: unknown; message?: unknown };
  return {
    code: typeof obj.code === 'string' || typeof obj.code === 'number' ? String(obj.code) : '',
    message: typeof obj.message === 'string' ? obj.message : '',
  };
}

export function isSupabaseMissingTableError(error: unknown): boolean {
  if (!error) return false;
  const { code, message } = extractSupabaseErrorInfo(error);
  const msg = message.toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('does not exist') ||
    msg.includes('could not find the table') ||
    msg.includes('schema cache')
  );
}

function norm(val?: string | null): string {
  return normalizeSearchText(val || '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normDocCode(val?: string | null): string {
  return String(val || '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toLowerCase();
}

export function buildRecorrenciaChave(input: {
  idCondominio: string;
  fornecedor: string;
  contaContabil: string;
  complemento?: string;
  consumoMatricula?: string;
  codigoInstalacao?: string;
  diaVencimentoPrevisto?: number;
}): string {
  const cond = String(input.idCondominio || '').trim();
  const forn = norm(input.fornecedor);
  const conta = String(input.contaContabil || '').trim();
  const mat = normDocCode(input.consumoMatricula);
  const inst = normDocCode(input.codigoInstalacao);

  if (mat) {
    return `${cond}|${forn}|${conta}|mat:${mat}`;
  }
  if (inst) {
    return `${cond}|${forn}|${conta}|inst:${inst}`;
  }
  const comp = norm(input.complemento);
  const dia = input.diaVencimentoPrevisto ? String(input.diaVencimentoPrevisto) : '0';
  return `${cond}|${forn}|${conta}|comp:${comp}|dia:${dia}`;
}

export function getMonthDateRange(competencia: string): { dtInicio: string; dtFim: string } {
  const [yStr, mStr] = competencia.split('-');
  const y = parseInt(yStr, 10) || new Date().getFullYear();
  const m = parseInt(mStr, 10) || new Date().getMonth() + 1;
  const lastDay = new Date(y, m, 0).getDate();
  const mm = String(m).padStart(2, '0');
  return {
    dtInicio: `${y}-${mm}-01`,
    dtFim: `${y}-${mm}-${String(lastDay).padStart(2, '0')}`,
  };
}

export function getNextMonthDateRange(competencia: string): { dtInicio: string; dtFim: string } {
  const [yStr, mStr] = competencia.split('-');
  const y = parseInt(yStr, 10) || new Date().getFullYear();
  const m = parseInt(mStr, 10) || new Date().getMonth() + 1;
  const d = new Date(y, m, 1); // próximo mês (m já é 1-based)
  const ny = d.getFullYear();
  const nm = d.getMonth() + 1;
  const lastDay = new Date(ny, nm, 0).getDate();
  return {
    dtInicio: `${ny}-${String(nm).padStart(2, '0')}-01`,
    dtFim: `${ny}-${String(nm).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
  };
}

export function getPrevMonthDateRange(competencia: string): { dtInicio: string; dtFim: string } {
  const [yStr, mStr] = competencia.split('-');
  const y = parseInt(yStr, 10) || new Date().getFullYear();
  const m = parseInt(mStr, 10) || new Date().getMonth() + 1;
  const d = new Date(y, m - 2, 1);
  const py = d.getFullYear();
  const pm = d.getMonth() + 1;
  const lastDay = new Date(py, pm, 0).getDate();
  return {
    dtInicio: `${py}-${String(pm).padStart(2, '0')}-01`,
    dtFim: `${py}-${String(pm).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
  };
}

/**
 * Carrega a base real de despesas recorrentes de um condomínio para o seletor de Lembretes.
 * Combina a projeção oficial de recorrentes (mês atual + próximo mês) com as despesas recorrentes
 * lançadas recentemente, garantindo que contas já lançadas no mês continuem selecionáveis.
 */
export async function fetchSelectableRecorrenciasForCondominio(
  accessToken: string,
  condominioId: string,
  competencia: string,
  condominiosList: CondominioItem[],
  contas: ContaAnalitica[]
): Promise<RecorrenciaVinculadaItem[]> {
  if (!accessToken || !condominioId || condominioId === '-1') return [];

  const contasMap = new Map<string, ContaAnalitica>();
  (contas || []).forEach((c) => contasMap.set(String(c.codigo), c));

  const currRange = getMonthDateRange(competencia);
  const nextRange = getNextMonthDateRange(competencia);
  const prevRange = getPrevMonthDateRange(competencia);

  const [recCurr, recNext, despCurr, despPrev] = await Promise.all([
    fetchDespesasRecorrentesNaoLancadas(accessToken, {
      idCondominio: condominioId,
      dtInicio: currRange.dtInicio,
      dtFim: currRange.dtFim,
      condominiosList,
      contasMap,
    }).catch(() => ({ items: [] as DespesaRecorrentePendente[], total: 0 })),
    fetchDespesasRecorrentesNaoLancadas(accessToken, {
      idCondominio: condominioId,
      dtInicio: nextRange.dtInicio,
      dtFim: nextRange.dtFim,
      condominiosList,
      contasMap,
    }).catch(() => ({ items: [] as DespesaRecorrentePendente[], total: 0 })),
    fetchDespesas(accessToken, condominioId, {
      dtInicio: currRange.dtInicio,
      dtFim: currRange.dtFim,
    }).catch(() => ({ despesas: [] as DespesaItem[] })),
    fetchDespesas(accessToken, condominioId, {
      dtInicio: prevRange.dtInicio,
      dtFim: prevRange.dtFim,
    }).catch(() => ({ despesas: [] as DespesaItem[] })),
  ]);

  const map = new Map<string, RecorrenciaVinculadaItem>();

  const registerFromPending = (item: DespesaRecorrentePendente) => {
    if (!item || !item.fornecedor) return;
    if (norm(item.fornecedor).includes('ebac')) return;
    const chave = buildRecorrenciaChave({
      idCondominio: condominioId,
      fornecedor: item.fornecedor,
      contaContabil: item.contaContabil,
      complemento: item.complemento,
      consumoMatricula: item.consumoMatricula,
      codigoInstalacao: item.codigoInstalacao,
      diaVencimentoPrevisto: item.diaVencimentoPrevisto,
    });
    if (!map.has(chave)) {
      map.set(chave, {
        chave,
        fornecedor: item.fornecedor,
        contaContabil: item.contaContabil || '',
        descricaoConta: item.descricaoConta || item.contaContabil || '',
        complemento: item.complemento || '',
        consumoMatricula: item.consumoMatricula || undefined,
        codigoInstalacao: item.codigoInstalacao || undefined,
        diaVencimentoPrevisto: item.diaVencimentoPrevisto || undefined,
        ultimoValor: item.ultimoValor || undefined,
      });
    }
  };

  (recCurr.items || []).forEach(registerFromPending);
  (recNext.items || []).forEach(registerFromPending);

  const registerFromDespesa = (d: DespesaItem) => {
    if (!d || !d.fornecedor) return;
    if (norm(d.fornecedor).includes('ebac')) return;
    const isRec =
      d.recorrente === 'recorrente_fixa' ||
      d.recorrente === 'recorrente_variavel' ||
      String(d.flRecorrente) === '1' ||
      String(d.flRecorrente) === '2' ||
      String(d.raw?.fl_recorrente_des) === '1' ||
      String(d.raw?.fl_recorrente_des) === '2';
    if (!isRec) return;

    const diaMatch = (d.vencimento || '').match(/^\d{4}-\d{2}-(\d{2})/);
    const dia = diaMatch ? parseInt(diaMatch[1], 10) : undefined;
    const chave = buildRecorrenciaChave({
      idCondominio: condominioId,
      fornecedor: d.fornecedor,
      contaContabil: d.contaContabil,
      complemento: d.complemento,
      consumoMatricula: d.consumoMatricula,
      codigoInstalacao: d.codigoInstalacao,
      diaVencimentoPrevisto: dia,
    });
    if (!map.has(chave)) {
      map.set(chave, {
        chave,
        fornecedor: d.fornecedor,
        contaContabil: d.contaContabil || '',
        descricaoConta: d.descricaoConta || d.contaContabil || '',
        complemento: d.complemento || '',
        consumoMatricula: d.consumoMatricula || undefined,
        codigoInstalacao: d.codigoInstalacao || undefined,
        diaVencimentoPrevisto: dia,
        ultimoValor: d.valor || undefined,
      });
    }
  };

  (despCurr.despesas || []).forEach(registerFromDespesa);
  (despPrev.despesas || []).forEach(registerFromDespesa);

  return Array.from(map.values()).sort((a, b) => {
    const f = a.fornecedor.localeCompare(b.fornecedor, 'pt-BR');
    if (f !== 0) return f;
    return (a.diaVencimentoPrevisto || 99) - (b.diaVencimentoPrevisto || 99);
  });
}

/**
 * Carrega despesas lançadas e recorrentes pendentes na competência para um conjunto de condomínios
 * para avaliar o status mensal exato (ex: 2/3 lançadas) sem falsos positivos.
 */
export async function fetchCondominiosMonthAuditData(
  accessToken: string,
  condominioIds: string[],
  competencia: string,
  condominiosList: CondominioItem[],
  contas: ContaAnalitica[]
): Promise<{
  despesasByCondo: Map<string, DespesaItem[]>;
  pendingByCondo: Map<string, DespesaRecorrentePendente[]>;
}> {
  const uniqueIds = Array.from(
    new Set(condominioIds.map((id) => String(id || '').trim()).filter((id) => id && id !== '-1'))
  );

  const despesasByCondo = new Map<string, DespesaItem[]>();
  const pendingByCondo = new Map<string, DespesaRecorrentePendente[]>();

  if (!accessToken || uniqueIds.length === 0) {
    return { despesasByCondo, pendingByCondo };
  }

  const contasMap = new Map<string, ContaAnalitica>();
  (contas || []).forEach((c) => contasMap.set(String(c.codigo), c));
  const { dtInicio, dtFim } = getMonthDateRange(competencia);

  const CONCURRENCY = 4;
  for (let i = 0; i < uniqueIds.length; i += CONCURRENCY) {
    const chunk = uniqueIds.slice(i, i + CONCURRENCY);
    await Promise.all(
      chunk.map(async (condId) => {
        const [despRes, pendRes] = await Promise.all([
          fetchDespesas(accessToken, condId, { dtInicio, dtFim }).catch(() => ({
            despesas: [] as DespesaItem[],
          })),
          fetchDespesasRecorrentesNaoLancadas(accessToken, {
            idCondominio: condId,
            dtInicio,
            dtFim,
            condominiosList,
            contasMap,
          }).catch(() => ({ items: [] as DespesaRecorrentePendente[], total: 0 })),
        ]);
        despesasByCondo.set(condId, despRes.despesas || []);
        pendingByCondo.set(condId, pendRes.items || []);
      })
    );
  }

  return { despesasByCondo, pendingByCondo };
}

function getTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function resolveReminderDateInCompetencia(
  lembrete: LembreteRecord,
  competencia: string
): string | null {
  if (lembrete.periodicidade === 'unica') {
    return lembrete.data_lembrete || null;
  }
  const dia = lembrete.dia_lembrete;
  if (!dia || dia < 1 || dia > 31) return null;
  const [yStr, mStr] = competencia.split('-');
  const y = parseInt(yStr, 10);
  const m = parseInt(mStr, 10);
  if (!y || !m) return null;
  const lastDay = new Date(y, m, 0).getDate();
  const safeDay = Math.min(Math.max(dia, 1), lastDay);
  return `${yStr}-${mStr.padStart(2, '0')}-${String(safeDay).padStart(2, '0')}`;
}

function scoreExpenseMatch(
  linked: RecorrenciaVinculadaItem,
  desp: DespesaItem
): number {
  const linkedMat = normDocCode(linked.consumoMatricula);
  const despMat = normDocCode(desp.consumoMatricula);
  const linkedInst = normDocCode(linked.codigoInstalacao);
  const despInst = normDocCode(desp.codigoInstalacao);

  // Se o item vinculado tem matrícula específica e a despesa tem outra matrícula diferente, bloqueia falso positivo!
  if (linkedMat && despMat && linkedMat !== despMat) return 0;
  if (linkedInst && despInst && linkedInst !== despInst) return 0;

  const linkedForn = norm(linked.fornecedor);
  const despForn = norm(desp.fornecedor);
  const fornExact = Boolean(linkedForn && despForn && linkedForn === despForn);
  const fornPartial = Boolean(
    linkedForn &&
      despForn &&
      (despForn.includes(linkedForn) || linkedForn.includes(despForn))
  );

  // Match absoluto por matrícula + fornecedor compatível
  if (linkedMat && despMat && linkedMat === despMat) {
    return fornExact ? 100 : fornPartial ? 95 : 85;
  }
  // Match absoluto por código de instalação
  if (linkedInst && despInst && linkedInst === despInst) {
    return fornExact ? 95 : fornPartial ? 90 : 80;
  }

  // Se o vínculo exige matrícula específica e a despesa não tem matrícula nenhuma, tenta achar a matrícula no complemento
  if (linkedMat && !despMat) {
    const compDigits = normDocCode(desp.complemento);
    if (compDigits.includes(linkedMat)) {
      return fornExact ? 88 : 78;
    }
    return 0;
  }

  if (!fornExact && !fornPartial) return 0;

  const linkedConta = String(linked.contaContabil || '').trim();
  const despConta = String(desp.contaContabil || '').trim();
  const contaMatch = !linkedConta || !despConta || linkedConta === despConta;
  if (!contaMatch) return 0;

  let score = fornExact ? 60 : 45;
  if (linkedConta && despConta && linkedConta === despConta) score += 15;

  const linkedComp = norm(linked.complemento);
  const despComp = norm(desp.complemento);
  if (linkedComp && despComp && (despComp.includes(linkedComp) || linkedComp.includes(despComp))) {
    score += 15;
  }

  if (linked.diaVencimentoPrevisto && desp.vencimento) {
    const m = desp.vencimento.match(/^\d{4}-\d{2}-(\d{2})/);
    if (m) {
      const diff = Math.abs(parseInt(m[1], 10) - linked.diaVencimentoPrevisto);
      if (diff <= 5) score += 8;
    }
  }

  return score;
}

/**
 * Avalia o status completo de um lembrete de despesa em uma competência (YYYY-MM),
 * fazendo pareamento 1-para-1 para impedir que uma única despesa dê baixa em 2 contas distintas.
 */
export function evaluateLembreteDespesaStatus(
  lembrete: LembreteRecord,
  competencia: string,
  despesasByCondo: Map<string, DespesaItem[]>,
  baixaManual?: LembreteBaixaRecord,
  options?: { hasLiveAudit?: boolean }
): LembreteDespesaStatus {
  const condId = String(lembrete.id_condominio || '').trim();
  const linkedList = Array.isArray(lembrete.recorrencias_vinculadas)
    ? lembrete.recorrencias_vinculadas
    : [];

  const hasLiveAudit = options?.hasLiveAudit !== false;
  const launchedLocalMap = getLaunchedRecurrentMap();
  const resultItems: LinkedRecurrenceStatus[] = new Array(linkedList.length);

  if (!hasLiveAudit) {
    // Sem auditoria viva da Superlógica para este condomínio (ex.: já salvo como OK no Supabase ou ainda carregando):
    // hidrata diretamente do status persistido em lembrete_baixas + baixas locais da sessão.
    const persistedByChave = new Map<string, PersistedLinkedItemStatus>();
    (Array.isArray(baixaManual?.itens_status) ? baixaManual.itens_status : []).forEach((st) => {
      if (st && st.chave) persistedByChave.set(st.chave, st);
    });

    const fallbackAllAuto = Boolean(baixaManual?.auto_concluido) && persistedByChave.size === 0;

    linkedList.forEach((item, idx) => {
      const persisted = persistedByChave.get(item.chave);
      if (persisted?.lancada) {
        resultItems[idx] = {
          item,
          lancada: true,
          despesaEncontrada: persisted.despesaEncontrada,
        };
        return;
      }

      if (fallbackAllAuto) {
        resultItems[idx] = {
          item,
          lancada: true,
        };
        return;
      }

      const occKey = getRecurrentOccurrenceKey({
        idCondominio: condId,
        fornecedor: item.fornecedor,
        diaVencimentoPrevisto: item.diaVencimentoPrevisto,
        consumoMatricula: item.consumoMatricula,
        competenciaMesAno: competencia,
      });
      if (launchedLocalMap[occKey]) {
        resultItems[idx] = {
          item,
          lancada: true,
        };
        return;
      }

      resultItems[idx] = {
        item,
        lancada: false,
      };
    });
  } else {
    const condoDespesas = (despesasByCondo.get(condId) || []).filter((d) => {
      const v = d.vencimento || d.dataDespesa || '';
      return v.startsWith(competencia);
    });

    const usedExpenseIndices = new Set<number>();

    // Ordenar vínculos mais específicos primeiro (os com matrícula/instalação primeiro)
    const indexedLinks = linkedList.map((item, idx) => ({ item, idx }));
    const sortedForMatching = [...indexedLinks].sort((a, b) => {
      const aSpec = a.item.consumoMatricula || a.item.codigoInstalacao ? 1 : 0;
      const bSpec = b.item.consumoMatricula || b.item.codigoInstalacao ? 1 : 0;
      return bSpec - aSpec;
    });

    for (const { item, idx } of sortedForMatching) {
      let bestIdx = -1;
      let bestScore = 0;

      condoDespesas.forEach((desp, dIdx) => {
        if (usedExpenseIndices.has(dIdx)) return;
        const sc = scoreExpenseMatch(item, desp);
        if (sc > bestScore) {
          bestScore = sc;
          bestIdx = dIdx;
        }
      });

      if (bestIdx >= 0 && bestScore >= 45) {
        usedExpenseIndices.add(bestIdx);
        const matched = condoDespesas[bestIdx];
        resultItems[idx] = {
          item,
          lancada: true,
          despesaEncontrada: {
            id: matched.id,
            vencimento: matched.vencimento,
            valor: matched.valor,
            liquidada: matched.liquidada,
          },
        };
        continue;
      }

      // Fallback: verificar baixa local recém-lançada na sessão para a mesma competência
      const occKey = getRecurrentOccurrenceKey({
        idCondominio: condId,
        fornecedor: item.fornecedor,
        diaVencimentoPrevisto: item.diaVencimentoPrevisto,
        consumoMatricula: item.consumoMatricula,
        competenciaMesAno: competencia,
      });
      if (launchedLocalMap[occKey]) {
        resultItems[idx] = {
          item,
          lancada: true,
        };
        continue;
      }

      resultItems[idx] = {
        item,
        lancada: false,
      };
    }
  }

  const totalVinculadas = linkedList.length;
  const lancadasCount = resultItems.filter((r) => r.lancada).length;
  const faltantesCount = Math.max(0, totalVinculadas - lancadasCount);
  const autoConcluido =
    (totalVinculadas > 0 && lancadasCount === totalVinculadas) ||
    (!hasLiveAudit && Boolean(baixaManual?.auto_concluido));
  const baixadoManual = Boolean(baixaManual?.baixado_manual);
  const concluido = autoConcluido || baixadoManual;

  const dataAlvoIso = resolveReminderDateInCompetencia(lembrete, competencia);
  const todayIso = getTodayIso();

  let urgencia: LembreteDespesaStatus['urgencia'] = 'proximo';
  if (concluido) {
    urgencia = 'concluido';
  } else if (dataAlvoIso) {
    if (dataAlvoIso < todayIso) urgencia = 'atrasado';
    else if (dataAlvoIso === todayIso) urgencia = 'hoje';
    else urgencia = 'proximo';
  }

  return {
    totalVinculadas,
    lancadasCount,
    faltantesCount,
    itens: resultItems,
    autoConcluido,
    baixadoManual,
    baixaManualRecord: baixaManual,
    concluido,
    dataAlvoIso,
    urgencia,
  };
}

// ============================================================================
// CRUD SUPABASE — lembretes & lembrete_baixas (com cofre criptografado sob demanda)
// ============================================================================

const SAFE_LEMBRETES_SELECT_COLUMNS = [
  'id',
  'tipo',
  'titulo',
  'anotacoes',
  'prioridade',
  'id_condominio',
  'condominio_nome',
  'periodicidade',
  'dia_lembrete',
  'data_lembrete',
  'recorrencias_vinculadas',
  'categoria',
  'login_usuario',
  'possui_senha',
  'fixado',
  'ativo',
  'criado_por_email',
  'atualizado_por_email',
  'created_at',
  'updated_at',
].join(',');

function isMissingVaultColumnOrRpcError(error: unknown): boolean {
  if (!error) return false;
  const { code: rawCode, message } = extractSupabaseErrorInfo(error);
  const code = rawCode.toUpperCase();
  const msg = message.toLowerCase();
  return (
    code === '42703' ||
    code === '42883' ||
    code === 'PGRST202' ||
    code === 'PGRST204' ||
    msg.includes('possui_senha') ||
    msg.includes('salvar_senha_lembrete') ||
    msg.includes('revelar_senha_lembrete')
  );
}

function normalizeLembreteRow(
  row: Record<string, unknown>,
  stripPlaintextPassword: boolean
): LembreteRecord {
  const senhaValor = typeof row.senha_valor === 'string' ? row.senha_valor : null;
  const hasLegacyPass = Boolean(senhaValor && senhaValor.trim());
  const possuiSenha =
    typeof row.possui_senha === 'boolean' ? row.possui_senha || hasLegacyPass : hasLegacyPass;
  return {
    ...row,
    senha_valor: stripPlaintextPassword ? null : senhaValor,
    possui_senha: possuiSenha,
    recorrencias_vinculadas: Array.isArray(row.recorrencias_vinculadas)
      ? row.recorrencias_vinculadas
      : [],
  } as LembreteRecord;
}

export async function salvarSenhaLembrete(
  lembreteId: string,
  senha: string | null
): Promise<{ possuiSenha?: boolean; error?: string; usedVault?: boolean }> {
  const clean = senha && senha.trim() ? senha.trim() : '';
  const { data, error } = await supabase.rpc('salvar_senha_lembrete', {
    p_lembrete_id: lembreteId,
    p_senha: clean,
  });

  if (!error) {
    return { possuiSenha: Boolean(data), usedVault: true };
  }

  // Fallback compatível caso o SQL de criptografia ainda não tenha sido aplicado no Supabase
  if (isMissingVaultColumnOrRpcError(error)) {
    const { error: legacyErr } = await supabase
      .from('lembretes')
      .update({ senha_valor: clean || null })
      .eq('id', lembreteId);
    if (legacyErr) return { error: legacyErr.message };
    return { possuiSenha: Boolean(clean), usedVault: false };
  }

  return { error: error.message };
}

export async function revelarSenhaLembrete(
  lembreteId: string
): Promise<{ senha: string | null; error?: string; usedVault?: boolean }> {
  const { data, error } = await supabase.rpc('revelar_senha_lembrete', {
    p_lembrete_id: lembreteId,
  });

  if (!error) {
    const plain = typeof data === 'string' && data.length > 0 ? data : null;
    return { senha: plain, usedVault: true };
  }

  // Fallback compatível caso a RPC ainda não exista no Supabase
  if (isMissingVaultColumnOrRpcError(error)) {
    const { data: row, error: legacyErr } = await supabase
      .from('lembretes')
      .select('senha_valor')
      .eq('id', lembreteId)
      .single();
    if (legacyErr) return { senha: null, error: legacyErr.message };
    const rowObj = row as { senha_valor?: unknown } | null;
    const plain =
      rowObj && typeof rowObj.senha_valor === 'string' && rowObj.senha_valor.trim()
        ? rowObj.senha_valor
        : null;
    return { senha: plain, usedVault: false };
  }

  return { senha: null, error: error.message };
}

export async function fetchLembretes(): Promise<{
  data: LembreteRecord[];
  missingTable?: boolean;
  vaultPendingMigration?: boolean;
  error?: string;
}> {
  const primaryRes = await supabase
    .from('lembretes')
    .select(SAFE_LEMBRETES_SELECT_COLUMNS)
    .eq('ativo', true)
    .order('created_at', { ascending: false });

  if (!primaryRes.error) {
    const normalized = ((primaryRes.data || []) as unknown as Array<Record<string, unknown>>).map(
      (row) => normalizeLembreteRow(row, true)
    );
    return { data: normalized, vaultPendingMigration: false };
  }

  if (isSupabaseMissingTableError(primaryRes.error)) {
    return { data: [], missingTable: true, error: primaryRes.error.message };
  }

  // Fallback caso a coluna `possui_senha` ainda não tenha sido criada no Supabase
  if (isMissingVaultColumnOrRpcError(primaryRes.error)) {
    const legacyRes = await supabase
      .from('lembretes')
      .select('*')
      .eq('ativo', true)
      .order('created_at', { ascending: false });

    if (legacyRes.error) {
      if (isSupabaseMissingTableError(legacyRes.error)) {
        return { data: [], missingTable: true, error: legacyRes.error.message };
      }
      return { data: [], error: legacyRes.error.message };
    }

    // Não expõe senha_valor na listagem; o card consulta sob demanda ao clicar em Mostrar/Copiar
    const normalized = ((legacyRes.data || []) as unknown as Array<Record<string, unknown>>).map(
      (row) => normalizeLembreteRow(row, true)
    );
    return { data: normalized, vaultPendingMigration: true };
  }

  return { data: [], error: primaryRes.error.message };
}

export async function fetchLembreteBaixas(competencia: string): Promise<{
  data: LembreteBaixaRecord[];
  missingTable?: boolean;
  error?: string;
}> {
  const { data, error } = await supabase
    .from('lembrete_baixas')
    .select('*')
    .eq('competencia', competencia);

  if (error) {
    if (isSupabaseMissingTableError(error)) {
      return { data: [], missingTable: true, error: error.message };
    }
    return { data: [], error: error.message };
  }

  const normalized = ((data || []) as unknown as Array<Record<string, unknown>>).map((row) => ({
    ...row,
    baixado_manual: Boolean(row.baixado_manual),
    auto_concluido: Boolean(row.auto_concluido),
    lancadas_count: typeof row.lancadas_count === 'number' ? row.lancadas_count : 0,
    total_vinculadas: typeof row.total_vinculadas === 'number' ? row.total_vinculadas : 0,
    itens_status: Array.isArray(row.itens_status) ? row.itens_status : [],
  })) as unknown as LembreteBaixaRecord[];

  return { data: normalized };
}

export async function createLembrete(
  input: LembreteInput,
  userEmail: string
): Promise<{ data?: LembreteRecord; missingTable?: boolean; error?: string }> {
  const payload = {
    tipo: input.tipo,
    titulo: input.titulo.trim(),
    anotacoes: (input.anotacoes || '').trim(),
    prioridade: input.prioridade || 'baixa',
    id_condominio: input.id_condominio ? String(input.id_condominio).trim() : null,
    condominio_nome: input.condominio_nome ? input.condominio_nome.trim() : null,
    periodicidade: input.periodicidade || 'mensal',
    dia_lembrete: input.tipo === 'despesa' && (input.periodicidade || 'mensal') === 'mensal'
      ? input.dia_lembrete ?? null
      : null,
    data_lembrete: input.tipo === 'despesa' && input.periodicidade === 'unica'
      ? input.data_lembrete || null
      : null,
    recorrencias_vinculadas: input.tipo === 'despesa' ? input.recorrencias_vinculadas || [] : [],
    categoria: input.tipo === 'anotacao' ? input.categoria || 'outro' : 'outro',
    login_usuario: input.tipo === 'anotacao' && input.login_usuario?.trim() ? input.login_usuario.trim() : null,
    senha_valor: null,
    fixado: Boolean(input.fixado),
    ativo: true,
    criado_por_email: userEmail || null,
    atualizado_por_email: userEmail || null,
  };

  const { data, error } = await supabase
    .from('lembretes')
    .insert(payload)
    .select('id')
    .single();

  if (error) {
    if (isSupabaseMissingTableError(error)) {
      return { missingTable: true, error: error.message };
    }
    return { error: error.message };
  }

  const createdId = String((data as { id?: unknown } | null)?.id || '');
  let possuiSenha = false;
  if (createdId && input.tipo === 'anotacao' && input.senha_valor?.trim()) {
    const passRes = await salvarSenhaLembrete(createdId, input.senha_valor.trim());
    if (passRes.error) {
      return { error: `Lembrete criado, mas falhou ao proteger a senha: ${passRes.error}` };
    }
    possuiSenha = Boolean(passRes.possuiSenha);
  }

  return {
    data: normalizeLembreteRow(
      {
        ...payload,
        id: createdId,
        possui_senha: possuiSenha,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      true
    ),
  };
}

export async function updateLembrete(
  id: string,
  input: Partial<LembreteInput>,
  userEmail: string
): Promise<{ data?: LembreteRecord; error?: string }> {
  const payload: Record<string, unknown> = {
    atualizado_por_email: userEmail || null,
  };

  if (input.tipo !== undefined) payload.tipo = input.tipo;
  if (input.titulo !== undefined) payload.titulo = input.titulo.trim();
  if (input.anotacoes !== undefined) payload.anotacoes = (input.anotacoes || '').trim();
  if (input.prioridade !== undefined) payload.prioridade = input.prioridade;
  if (input.id_condominio !== undefined) {
    payload.id_condominio = input.id_condominio ? String(input.id_condominio).trim() : null;
  }
  if (input.condominio_nome !== undefined) {
    payload.condominio_nome = input.condominio_nome ? input.condominio_nome.trim() : null;
  }
  if (input.periodicidade !== undefined) payload.periodicidade = input.periodicidade;
  if (input.dia_lembrete !== undefined) payload.dia_lembrete = input.dia_lembrete;
  if (input.data_lembrete !== undefined) payload.data_lembrete = input.data_lembrete || null;
  if (input.recorrencias_vinculadas !== undefined) {
    payload.recorrencias_vinculadas = input.recorrencias_vinculadas;
  }
  if (input.categoria !== undefined) payload.categoria = input.categoria;
  if (input.login_usuario !== undefined) {
    payload.login_usuario = input.login_usuario?.trim() ? input.login_usuario.trim() : null;
  }
  if (input.fixado !== undefined) payload.fixado = Boolean(input.fixado);

  const { error } = await supabase
    .from('lembretes')
    .update(payload)
    .eq('id', id);

  if (error) return { error: error.message };

  if (input.tipo === 'despesa' || input.remover_senha) {
    const clearRes = await salvarSenhaLembrete(id, null);
    if (clearRes.error) {
      return { error: `Lembrete atualizado, mas falhou ao remover a senha: ${clearRes.error}` };
    }
  } else if (input.senha_valor && input.senha_valor.trim()) {
    const passRes = await salvarSenhaLembrete(id, input.senha_valor.trim());
    if (passRes.error) {
      return { error: `Lembrete atualizado, mas falhou ao atualizar a senha: ${passRes.error}` };
    }
  }

  return {};
}

export async function deleteLembrete(id: string): Promise<{ error?: string }> {
  const { error } = await supabase.from('lembretes').delete().eq('id', id);
  if (error) return { error: error.message };
  return {};
}

export async function setLembreteBaixaManual(
  lembreteId: string,
  competencia: string,
  baixado: boolean,
  userEmail: string,
  observacao?: string,
  existingRecord?: LembreteBaixaRecord
): Promise<{ data?: LembreteBaixaRecord; error?: string }> {
  if (!baixado) {
    const keepAutoRow =
      Boolean(existingRecord?.auto_concluido) || (existingRecord?.lancadas_count ?? 0) > 0;

    if (keepAutoRow) {
      const { data, error } = await supabase
        .from('lembrete_baixas')
        .update({
          baixado_manual: false,
          observacao: null,
        })
        .eq('lembrete_id', lembreteId)
        .eq('competencia', competencia)
        .select('*')
        .single();
      if (error) return { error: error.message };
      return { data: data as LembreteBaixaRecord };
    }

    const { error } = await supabase
      .from('lembrete_baixas')
      .delete()
      .eq('lembrete_id', lembreteId)
      .eq('competencia', competencia);
    if (error) return { error: error.message };
    return {};
  }

  const { data, error } = await supabase
    .from('lembrete_baixas')
    .upsert(
      {
        lembrete_id: lembreteId,
        competencia,
        baixado_manual: true,
        observacao: observacao?.trim() || null,
        baixado_por_email: userEmail || null,
      },
      { onConflict: 'lembrete_id,competencia' }
    )
    .select('*')
    .single();

  if (error) return { error: error.message };
  return { data: data as LembreteBaixaRecord };
}

function serializeLinkedItemsStatus(itens: LinkedRecurrenceStatus[]): PersistedLinkedItemStatus[] {
  return itens.map((it) => ({
    chave: it.item.chave,
    lancada: Boolean(it.lancada),
    ...(it.despesaEncontrada ? { despesaEncontrada: it.despesaEncontrada } : {}),
  }));
}

function hasAutoStatusChanged(
  nextStatus: LembreteDespesaStatus,
  existing?: LembreteBaixaRecord
): boolean {
  const nextAuto = Boolean(nextStatus.autoConcluido);
  const nextLancadas = nextStatus.lancadasCount;
  const nextTotal = nextStatus.totalVinculadas;
  const nextItemsJson = JSON.stringify(serializeLinkedItemsStatus(nextStatus.itens));

  if (!existing) {
    // Só grava no Supabase se já há ao menos 1 lançamento encontrado ou conclusão automática
    return nextAuto || nextLancadas > 0;
  }

  const prevAuto = Boolean(existing.auto_concluido);
  const prevLancadas = typeof existing.lancadas_count === 'number' ? existing.lancadas_count : 0;
  const prevTotal = typeof existing.total_vinculadas === 'number' ? existing.total_vinculadas : 0;
  const prevItemsJson = JSON.stringify(Array.isArray(existing.itens_status) ? existing.itens_status : []);

  return (
    prevAuto !== nextAuto ||
    prevLancadas !== nextLancadas ||
    prevTotal !== nextTotal ||
    prevItemsJson !== nextItemsJson
  );
}

/**
 * Persiste no Supabase (`lembrete_baixas`) o resultado da auditoria automática dos lembretes
 * de uma competência (somente quando houver diferença real em relação ao registro atual).
 * Isso garante leitura instantânea ao entrar no sistema e propagação via Supabase Realtime.
 */
export async function syncLembretesAutoStatusToSupabase(
  competencia: string,
  entries: Array<{
    lembreteId: string;
    status: LembreteDespesaStatus;
    existingBaixa?: LembreteBaixaRecord;
  }>,
  userEmail?: string
): Promise<Map<string, LembreteBaixaRecord>> {
  const updatedMap = new Map<string, LembreteBaixaRecord>();
  if (!competencia || entries.length === 0) return updatedMap;

  const nowIso = new Date().toISOString();
  const rowsToUpsert: Array<Record<string, unknown>> = [];
  const idsToDelete: string[] = [];

  for (const { lembreteId, status, existingBaixa } of entries) {
    if (!hasAutoStatusChanged(status, existingBaixa)) continue;

    const isManual = Boolean(existingBaixa?.baixado_manual);
    if (!status.autoConcluido && status.lancadasCount === 0 && !isManual) {
      if (existingBaixa) {
        idsToDelete.push(lembreteId);
      }
      continue;
    }

    rowsToUpsert.push({
      lembrete_id: lembreteId,
      competencia,
      baixado_manual: isManual,
      auto_concluido: Boolean(status.autoConcluido),
      lancadas_count: status.lancadasCount,
      total_vinculadas: status.totalVinculadas,
      itens_status: serializeLinkedItemsStatus(status.itens),
      verificado_em: nowIso,
      observacao: existingBaixa?.observacao ?? null,
      baixado_por_email: existingBaixa?.baixado_por_email || userEmail || null,
    });
  }

  try {
    if (rowsToUpsert.length > 0) {
      const { data, error } = await supabase
        .from('lembrete_baixas')
        .upsert(rowsToUpsert, { onConflict: 'lembrete_id,competencia' })
        .select('*');

      if (!error && Array.isArray(data)) {
        (data as unknown as Array<Record<string, unknown>>).forEach((row) => {
          const lembreteId = String(row.lembrete_id || '');
          if (!lembreteId) return;
          updatedMap.set(lembreteId, {
            ...row,
            baixado_manual: Boolean(row.baixado_manual),
            auto_concluido: Boolean(row.auto_concluido),
            lancadas_count: typeof row.lancadas_count === 'number' ? row.lancadas_count : 0,
            total_vinculadas: typeof row.total_vinculadas === 'number' ? row.total_vinculadas : 0,
            itens_status: Array.isArray(row.itens_status) ? row.itens_status : [],
          } as unknown as LembreteBaixaRecord);
        });
      }
    }

    if (idsToDelete.length > 0) {
      await supabase
        .from('lembrete_baixas')
        .delete()
        .eq('competencia', competencia)
        .in('lembrete_id', idsToDelete);
    }
  } catch {
    // Não bloqueia a UI caso as novas colunas ainda não tenham sido aplicadas no Supabase
  }

  return updatedMap;
}

const condoReconcileTimers = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Reconcilia automaticamente os lembretes de um único condomínio logo após lançar ou excluir
 * uma despesa pelo sistema. Usa debounce por (condomínio + competência) para agrupar lotes
 * em uma única consulta leve e grava o status atualizado no Supabase (disparando Realtime).
 */
export function scheduleCondominioLembretesReconcile(
  accessToken: string,
  idCondominio: string,
  competencia?: string
): void {
  const cleanCondo = String(idCondominio || '').trim();
  if (!accessToken || !cleanCondo || cleanCondo === '-1' || cleanCondo === '0') return;

  const now = new Date();
  const comp =
    competencia && /^\d{4}-\d{2}$/.test(competencia)
      ? competencia
      : `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

  const key = `${cleanCondo}|${comp}`;
  const prevTimer = condoReconcileTimers.get(key);
  if (prevTimer) clearTimeout(prevTimer);

  const timer = setTimeout(() => {
    condoReconcileTimers.delete(key);
    void reconcileCondominioLembretesNow(accessToken, cleanCondo, comp);
  }, 850);

  condoReconcileTimers.set(key, timer);
}

async function reconcileCondominioLembretesNow(
  accessToken: string,
  idCondominio: string,
  competencia: string
): Promise<void> {
  try {
    // 1. Consulta ultraleve no Supabase: verifica se este condomínio possui lembretes de despesa ativos
    const { data: rawLembretes, error: remErr } = await supabase
      .from('lembretes')
      .select('*')
      .eq('ativo', true)
      .eq('tipo', 'despesa')
      .eq('id_condominio', idCondominio);

    if (remErr || !rawLembretes || rawLembretes.length === 0) return;

    const condoLembretes = (rawLembretes as unknown as Array<Record<string, unknown>>)
      .map((row) => normalizeLembreteRow(row, true))
      .filter((r: LembreteRecord) => {
        if (r.periodicidade === 'unica' && r.data_lembrete) {
          return r.data_lembrete.startsWith(competencia);
        }
        return true;
      });

    if (condoLembretes.length === 0) return;

    // 2. Busca apenas as despesas deste condomínio na competência + baixas atuais do mês
    const { dtInicio, dtFim } = getMonthDateRange(competencia);
    const [despRes, baixasRes] = await Promise.all([
      fetchDespesas(accessToken, idCondominio, { dtInicio, dtFim }).catch(() => ({
        despesas: [] as DespesaItem[],
      })),
      fetchLembreteBaixas(competencia),
    ]);

    if (baixasRes.missingTable || baixasRes.error) return;

    const baixasMap = new Map<string, LembreteBaixaRecord>();
    (baixasRes.data || []).forEach((b) => baixasMap.set(b.lembrete_id, b));

    const despesasByCondo = new Map<string, DespesaItem[]>();
    despesasByCondo.set(idCondominio, despRes.despesas || []);

    const entries = condoLembretes.map((lembrete) => {
      const existingBaixa = baixasMap.get(lembrete.id);
      const status = evaluateLembreteDespesaStatus(
        lembrete,
        competencia,
        despesasByCondo,
        existingBaixa,
        { hasLiveAudit: true }
      );
      return { lembreteId: lembrete.id, status, existingBaixa };
    });

    await syncLembretesAutoStatusToSupabase(competencia, entries);
  } catch {
    // Reconciliação em segundo plano nunca deve interromper o fluxo do usuário
  }
}

/**
 * Inscreve o cliente no Supabase Realtime para receber alterações instantâneas
 * nas tabelas `lembretes` e `lembrete_baixas` feitas por qualquer operador.
 */
export function subscribeLembretesRealtime(onChange: () => void): () => void {
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  const trigger = () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      onChange();
    }, 250);
  };

  const channelName = `lembretes-realtime-${Math.random().toString(36).slice(2, 10)}`;
  const channel = supabase
    .channel(channelName)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'lembretes' },
      trigger
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'lembrete_baixas' },
      trigger
    )
    .subscribe();

  return () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    void supabase.removeChannel(channel);
  };
}

/**
 * Consulta leve (apenas Supabase, zero chamadas à Superlógica) para contar quantos
 * lembretes de despesas do mês atual estão vencendo hoje ou vencidos e ainda pendentes
 * (sem baixa manual nem conclusão automática já gravada).
 */
export async function fetchLembretesUrgentCount(competencia?: string): Promise<number> {
  const now = new Date();
  const comp =
    competencia ||
    `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const todayIso = getTodayIso();

  try {
    const [remRes, baixasRes] = await Promise.all([
      fetchLembretes(),
      fetchLembreteBaixas(comp),
    ]);

    if (remRes.missingTable || remRes.error || baixasRes.missingTable) {
      return 0;
    }

    const concluidosSet = new Set<string>(
      (baixasRes.data || [])
        .filter((b) => Boolean(b.baixado_manual) || Boolean(b.auto_concluido))
        .map((b) => b.lembrete_id)
    );

    const launchedLocalMap = getLaunchedRecurrentMap();
    let count = 0;

    for (const r of remRes.data || []) {
      if (r.tipo !== 'despesa') continue;
      if (concluidosSet.has(r.id)) continue;

      if (r.periodicidade === 'unica' && r.data_lembrete && !r.data_lembrete.startsWith(comp)) {
        continue;
      }

      const dataAlvo = resolveReminderDateInCompetencia(r, comp);
      if (!dataAlvo || dataAlvo > todayIso) continue;

      // Se todas as recorrências vinculadas já receberam baixa local nesta sessão, considerar concluído
      const links = Array.isArray(r.recorrencias_vinculadas) ? r.recorrencias_vinculadas : [];
      if (links.length > 0 && r.id_condominio) {
        const allLocalLaunched = links.every((item) => {
          const occKey = getRecurrentOccurrenceKey({
            idCondominio: String(r.id_condominio),
            fornecedor: item.fornecedor,
            diaVencimentoPrevisto: item.diaVencimentoPrevisto,
            consumoMatricula: item.consumoMatricula,
            competenciaMesAno: comp,
          });
          return Boolean(launchedLocalMap[occKey]);
        });
        if (allLocalLaunched) continue;
      }

      count += 1;
    }

    return count;
  } catch {
    return 0;
  }
}
