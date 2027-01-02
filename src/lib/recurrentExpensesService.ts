import { DespesaItem, DespesaRecorrentePendente, CondominioItem, TipoRecorrencia, ContaAnalitica } from '../types';
import { normalizeSearchText } from './stringUtils';
import { supabase } from './supabase';
import {
  normalizeUnidadeConsumo,
  isValidAnalyticalAccountCode,
  fetchDespesasRecorrentesNaoLancadas,
} from './superlogica';

/**
 * Normaliza um texto para agrupamento de templates de despesas recorrentes
 */
function normalizeKey(str: string | undefined): string {
  if (!str) return '';
  return normalizeSearchText(str)
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Retorna a competência no formato YYYY-MM
 */
export function getCompetenciaString(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

/**
 * Formata a competência YYYY-MM para texto legível (ex: "Setembro / 2026")
 */
export function formatCompetenciaLabel(competencia: string): string {
  if (!competencia || !competencia.includes('-')) return competencia;
  const [yearStr, monthStr] = competencia.split('-');
  const monthNum = parseInt(monthStr, 10);
  const months = [
    'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
    'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'
  ];
  const monthName = months[monthNum - 1] || monthStr;
  return `${monthName} / ${yearStr}`;
}

/**
 * Gera a data de vencimento prevista no mês da competência mantendo o dia habitual
 */
export function calculateSuggestedDueDate(diaPrevisto: number, competencia: string): string {
  if (!competencia || !competencia.includes('-')) {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    return `${y}-${m}-${String(Math.min(Math.max(diaPrevisto, 1), 28)).padStart(2, '0')}`;
  }

  const [yearStr, monthStr] = competencia.split('-');
  const year = parseInt(yearStr, 10);
  const month = parseInt(monthStr, 10);

  // Determinar o último dia do mês alvo
  const lastDayOfMonth = new Date(year, month, 0).getDate();
  const safeDay = Math.min(Math.max(diaPrevisto, 1), lastDayOfMonth);

  return `${yearStr}-${monthStr.padStart(2, '0')}-${String(safeDay).padStart(2, '0')}`;
}

/**
 * Analisa a base histórica de despesas e identifica despesas recorrentes cadastradas
 * e compara com a competência selecionada para apontar as pendências de lançamento.
 */
export function analyzeRecurrentExpenses(
  allDespesas: DespesaItem[],
  condominios: CondominioItem[],
  competenciaTarget: string, // YYYY-MM
  filtroCondominioId?: string // '-1' ou '' = todos
): {
  recorrentes: DespesaRecorrentePendente[];
  pendentes: DespesaRecorrentePendente[];
  lancadas: DespesaRecorrentePendente[];
  totalEstimadoPendentes: number;
  totalFixasPendentes: number;
  totalVariaveisPendentes: number;
} {
  const condominiosMap = new Map<string, string>();
  (condominios || []).forEach((c) => {
    condominiosMap.set(String(c.id), c.nome || `Condomínio #${c.id}`);
  });

  const despesasFiltradas = (allDespesas || []).filter((d) => {
    if (!d) return false;
    if (filtroCondominioId && filtroCondominioId !== '-1' && filtroCondominioId !== 'todos') {
      return String(d.idCondominio) === String(filtroCondominioId);
    }
    return true;
  });

  // Agrupamento por chave única de contrato recorrente: Condominio + Fornecedor + Conta + Complemento Base
  interface RecurrentGroup {
    idCondominio: string;
    fornecedor: string;
    contaContabil: string;
    descricaoConta: string;
    complemento: string;
    tipoRecorrencia: 'recorrente_fixa' | 'recorrente_variavel';
    historico: DespesaItem[];
  }

  const groupsMap = new Map<string, RecurrentGroup>();

  for (const item of despesasFiltradas) {
    // É recorrente se tiver a flag explícita do Superlógica ou se o tipo for recorrente
    const isExplicitRecorrente =
      item.recorrente === 'recorrente_fixa' ||
      item.recorrente === 'recorrente_variavel' ||
      String(item.flRecorrente) === '1' ||
      String(item.flRecorrente) === '2' ||
      String(item.raw?.fl_recorrente_des) === '1' ||
      String(item.raw?.fl_recorrente_des) === '2' ||
      String(item.raw?.fl_recorrentemanual_des) === '1';

    if (!isExplicitRecorrente) continue;

    const tipoRec: 'recorrente_fixa' | 'recorrente_variavel' =
      item.recorrente === 'recorrente_variavel' || String(item.flRecorrente) === '2' || String(item.raw?.fl_recorrente_des) === '2'
        ? 'recorrente_variavel'
        : 'recorrente_fixa';

    const cleanFornecedor = (item.fornecedor || 'Fornecedor').trim();
    const cleanConta = isValidAnalyticalAccountCode(item.contaContabil) ? item.contaContabil.trim() : '';
    const cleanDescConta = (item.descricaoConta && !/^\d+$/.test(item.descricaoConta.trim()) ? item.descricaoConta : cleanConta).trim();
    const cleanCompl = (item.complemento || '').trim();

    // Remove parcelas ou datas variáveis do complemento para criar chave estável
    const baseComplKey = normalizeKey(
      cleanCompl.replace(/\(parc.*?\)/i, '').replace(/\b\d{2}\/\d{2,4}\b/g, '')
    );

    const groupKey = `${item.idCondominio}:::${normalizeKey(cleanFornecedor)}:::${cleanConta}:::${baseComplKey}`;

    const isSameAsCategory =
      cleanCompl &&
      cleanDescConta &&
      normalizeKey(cleanCompl) === normalizeKey(cleanDescConta);

    if (!groupsMap.has(groupKey)) {
      groupsMap.set(groupKey, {
        idCondominio: String(item.idCondominio),
        fornecedor: cleanFornecedor,
        contaContabil: cleanConta,
        descricaoConta: cleanDescConta,
        complemento: isSameAsCategory ? '' : cleanCompl,
        tipoRecorrencia: tipoRec,
        historico: [],
      });
    }

    const group = groupsMap.get(groupKey)!;
    group.historico.push(item);
  }

  const resultList: DespesaRecorrentePendente[] = [];

  groupsMap.forEach((group, groupKey) => {
    // Ordena histórico por data de vencimento decrescente (mais recente primeiro)
    group.historico.sort((a, b) => {
      const dateA = new Date(a.vencimento || a.dataDespesa || 0).getTime();
      const dateB = new Date(b.vencimento || b.dataDespesa || 0).getTime();
      return dateB - dateA;
    });

    const latest = group.historico[0];
    const ultimoValor = latest.valor || 0;
    const ultimoVencimento = latest.vencimento;
    const ultimaDataDespesa = latest.dataDespesa;
    const ultimaFormaPag = latest.formaPagamento;

    // Extrair dia de vencimento padrão da despesa mais recente
    let diaPrevisto = 10;
    if (ultimoVencimento && ultimoVencimento.includes('-')) {
      const parts = ultimoVencimento.split('-');
      const day = parseInt(parts[2], 10);
      if (!isNaN(day) && day >= 1 && day <= 31) {
        diaPrevisto = day;
      }
    }

    const dataVencimentoSugerida = calculateSuggestedDueDate(diaPrevisto, competenciaTarget);

    // Verificar se já existe lançamento para essa despesa recorrente no mês/competência alvo
    const lancadaNoPeriodo = despesasFiltradas.find((d) => {
      if (String(d.idCondominio) !== String(group.idCondominio)) return false;
      
      const fornecedorMatch =
        normalizeKey(d.fornecedor) === normalizeKey(group.fornecedor) ||
        (d.fornecedor && group.fornecedor && (
          normalizeKey(d.fornecedor).includes(normalizeKey(group.fornecedor)) ||
          normalizeKey(group.fornecedor).includes(normalizeKey(d.fornecedor))
        ));

      const contaMatch = d.contaContabil === group.contaContabil;

      if (!fornecedorMatch || !contaMatch) return false;

      // Verifica se a data de vencimento ou competência da despesa coincide com o target
      const vDate = d.vencimento || d.dataDespesa || '';
      if (vDate.startsWith(competenciaTarget)) {
        return true;
      }

      return false;
    });

    // Extrair dados de consumo da última despesa se existirem
    const raw = latest.raw || {};
    const consumoMatricula =
      latest.consumoMatricula ||
      raw.st_consumomatricula_des ||
      raw.ST_CONSUMOMATRICULA_DES ||
      raw.st_matricula_des ||
      raw.ST_MATRICULA_DES ||
      raw.st_matricula_con ||
      raw.ST_MATRICULA_CON ||
      undefined;

    const totalConsumo =
      latest.totalConsumo ||
      raw.nm_consumototal_des ||
      raw.NM_CONSUMOTOTAL_DES ||
      raw.vl_totalconsumo_des ||
      raw.VL_TOTALCONSUMO_DES ||
      raw.vl_consumo_des ||
      undefined;

    const diasConsumo =
      latest.diasConsumo ||
      raw.nm_consumodias_des ||
      raw.NM_CONSUMODIAS_DES ||
      raw.nu_diasconsumo_des ||
      raw.NU_DIASCONSUMO_DES ||
      undefined;

    const codigoInstalacao =
      latest.codigoInstalacao ||
      raw.st_consumocodigoinstalacao_des ||
      raw.ST_CONSUMOCODIGOINSTALACAO_DES ||
      raw.st_codigoinstalacao_des ||
      raw.ST_CODIGOINSTALACAO_DES ||
      raw.st_instalacao_des ||
      undefined;

    const hasOtherConsumo = !!(consumoMatricula || totalConsumo || diasConsumo || codigoInstalacao);
    const unidadeConsumo =
      latest.unidadeConsumo ||
      normalizeUnidadeConsumo(
        raw.fl_consumounidade_des ??
          raw.FL_CONSUMOUNIDADE_DES ??
          raw.st_unidadeconsumo_des ??
          raw.ST_UNIDADECONSUMO_DES ??
          raw.st_unidade_des,
        hasOtherConsumo
      );

    const condominioNome =
      condominiosMap.get(String(group.idCondominio)) || `Condomínio #${group.idCondominio}`;

    const isLancada = !!lancadaNoPeriodo;

    resultList.push({
      id: groupKey,
      idCondominio: group.idCondominio,
      condominioNome,
      fornecedor: group.fornecedor,
      idContato: latest.idContato,
      cpfCnpjFornecedor: latest.cpfCnpjFornecedor,
      contaContabil: group.contaContabil,
      descricaoConta: group.descricaoConta,
      complemento: group.complemento,
      tipoRecorrencia: group.tipoRecorrencia,
      diaVencimentoPrevisto: diaPrevisto,
      dataVencimentoSugerida,
      competenciaMesAno: competenciaTarget,
      ultimoValor,
      ultimoVencimento,
      ultimaDataDespesa,
      ultimaFormaPagamento: ultimaFormaPag,
      consumoMatricula,
      unidadeConsumo,
      totalConsumo,
      diasConsumo,
      codigoInstalacao,
      status: isLancada ? 'ja_lancada' : 'nao_lancada',
      despesaLancadaNoPeriodo: lancadaNoPeriodo,
      ultimaDespesaRaw: latest,
    });
  });

  // Ordenar: primeiro as não lançadas por dia de vencimento previsto crescente, depois as já lançadas
  resultList.sort((a, b) => {
    if (a.status !== b.status) {
      return a.status === 'nao_lancada' ? -1 : 1;
    }
    return a.diaVencimentoPrevisto - b.diaVencimentoPrevisto;
  });

  const pendentes = resultList.filter((r) => r.status === 'nao_lancada');
  const lancadas = resultList.filter((r) => r.status === 'ja_lancada');

  const totalEstimadoPendentes = pendentes.reduce((acc, curr) => acc + (curr.ultimoValor || 0), 0);
  const totalFixasPendentes = pendentes.filter((p) => p.tipoRecorrencia === 'recorrente_fixa').length;
  const totalVariaveisPendentes = pendentes.filter((p) => p.tipoRecorrencia === 'recorrente_variavel').length;

  return {
    recorrentes: resultList,
    pendentes,
    lancadas,
    totalEstimadoPendentes,
    totalFixasPendentes,
    totalVariaveisPendentes,
  };
}

/**
 * Retorna a lista de meses (YYYY-MM) compreendidos em um intervalo de datas
 */
export function getMonthsInRange(startDateIso: string, endDateIso: string): string[] {
  if (!startDateIso || !endDateIso) return [getCompetenciaString(new Date())];

  const [startYear, startMonth] = startDateIso.split('-').map(Number);
  const [endYear, endMonth] = endDateIso.split('-').map(Number);

  const months: string[] = [];
  let curY = startYear;
  let curM = startMonth;

  while (curY < endYear || (curY === endYear && curM <= endMonth)) {
    months.push(`${curY}-${String(curM).padStart(2, '0')}`);
    curM += 1;
    if (curM > 12) {
      curM = 1;
      curY += 1;
    }
  }

  return months.length > 0 ? months : [getCompetenciaString(new Date())];
}

/**
 * Analisa as despesas recorrentes para um INTERVALO DE DATAS (Modo Geral / Todos os Condomínios)
 * As despesas não lançadas são calculadas e disponibilizadas em ORDEM DE DATA CRESCENTE.
 */
export function analyzeRecurrentExpensesForDateRange(
  allDespesas: DespesaItem[],
  condominios: CondominioItem[],
  startDateIso: string, // YYYY-MM-DD
  endDateIso: string,   // YYYY-MM-DD
  filtroCondominioId?: string
): {
  recorrentes: DespesaRecorrentePendente[];
  pendentes: DespesaRecorrentePendente[];
  lancadas: DespesaRecorrentePendente[];
  totalEstimadoPendentes: number;
  totalFixasPendentes: number;
  totalVariaveisPendentes: number;
} {
  const condominiosMap = new Map<string, string>();
  (condominios || []).forEach((c) => {
    condominiosMap.set(String(c.id), c.nome || `Condomínio #${c.id}`);
  });

  const despesasFiltradas = (allDespesas || []).filter((d) => {
    if (!d) return false;
    if (filtroCondominioId && filtroCondominioId !== '-1' && filtroCondominioId !== 'todos') {
      return String(d.idCondominio) === String(filtroCondominioId);
    }
    return true;
  });

  // 1. Identificar grupos recorrentes
  interface RecurrentGroup {
    idCondominio: string;
    fornecedor: string;
    contaContabil: string;
    descricaoConta: string;
    complemento: string;
    tipoRecorrencia: 'recorrente_fixa' | 'recorrente_variavel';
    historico: DespesaItem[];
  }

  const groupsMap = new Map<string, RecurrentGroup>();

  for (const item of despesasFiltradas) {
    const isExplicitRecorrente =
      item.recorrente === 'recorrente_fixa' ||
      item.recorrente === 'recorrente_variavel' ||
      String(item.flRecorrente) === '1' ||
      String(item.flRecorrente) === '2' ||
      String(item.raw?.fl_recorrente_des) === '1' ||
      String(item.raw?.fl_recorrente_des) === '2' ||
      String(item.raw?.fl_recorrentemanual_des) === '1';

    if (!isExplicitRecorrente) continue;

    const tipoRec: 'recorrente_fixa' | 'recorrente_variavel' =
      item.recorrente === 'recorrente_variavel' || String(item.flRecorrente) === '2' || String(item.raw?.fl_recorrente_des) === '2'
        ? 'recorrente_variavel'
        : 'recorrente_fixa';

    const cleanFornecedor = (item.fornecedor || 'Fornecedor').trim();
    const cleanConta = isValidAnalyticalAccountCode(item.contaContabil) ? item.contaContabil.trim() : '';
    const cleanDescConta = (item.descricaoConta && !/^\d+$/.test(item.descricaoConta.trim()) ? item.descricaoConta : cleanConta).trim();
    const cleanCompl = (item.complemento || '').trim();

    const baseComplKey = normalizeKey(
      cleanCompl.replace(/\(parc.*?\)/i, '').replace(/\b\d{2}\/\d{2,4}\b/g, '')
    );

    const groupKey = `${item.idCondominio}:::${normalizeKey(cleanFornecedor)}:::${cleanConta}:::${baseComplKey}`;

    const isSameAsCategory =
      cleanCompl &&
      cleanDescConta &&
      normalizeKey(cleanCompl) === normalizeKey(cleanDescConta);

    if (!groupsMap.has(groupKey)) {
      groupsMap.set(groupKey, {
        idCondominio: String(item.idCondominio),
        fornecedor: cleanFornecedor,
        contaContabil: cleanConta,
        descricaoConta: cleanDescConta,
        complemento: isSameAsCategory ? '' : cleanCompl,
        tipoRecorrencia: tipoRec,
        historico: [],
      });
    }

    const group = groupsMap.get(groupKey)!;
    group.historico.push(item);
  }

  const months = getMonthsInRange(startDateIso, endDateIso);
  const resultList: DespesaRecorrentePendente[] = [];

  // 2. Para cada mês no período, projetar o vencimento de cada grupo recorrente
  groupsMap.forEach((group, groupKey) => {
    group.historico.sort((a, b) => {
      const dateA = new Date(a.vencimento || a.dataDespesa || 0).getTime();
      const dateB = new Date(b.vencimento || b.dataDespesa || 0).getTime();
      return dateB - dateA;
    });

    const latest = group.historico[0];
    const ultimoValor = latest.valor || 0;
    const ultimoVencimento = latest.vencimento;
    const ultimaDataDespesa = latest.dataDespesa;
    const ultimaFormaPag = latest.formaPagamento;

    let diaPrevisto = 10;
    if (ultimoVencimento && ultimoVencimento.includes('-')) {
      const parts = ultimoVencimento.split('-');
      const day = parseInt(parts[2], 10);
      if (!isNaN(day) && day >= 1 && day <= 31) {
        diaPrevisto = day;
      }
    }

    const raw = latest.raw || {};
    const consumoMatricula =
      latest.consumoMatricula ||
      raw.st_consumomatricula_des ||
      raw.ST_CONSUMOMATRICULA_DES ||
      raw.st_matricula_des ||
      raw.ST_MATRICULA_DES ||
      raw.st_matricula_con ||
      raw.ST_MATRICULA_CON ||
      undefined;

    const totalConsumo =
      latest.totalConsumo ||
      raw.nm_consumototal_des ||
      raw.NM_CONSUMOTOTAL_DES ||
      raw.vl_totalconsumo_des ||
      raw.VL_TOTALCONSUMO_DES ||
      raw.vl_consumo_des ||
      undefined;

    const diasConsumo =
      latest.diasConsumo ||
      raw.nm_consumodias_des ||
      raw.NM_CONSUMODIAS_DES ||
      raw.nu_diasconsumo_des ||
      raw.NU_DIASCONSUMO_DES ||
      undefined;

    const codigoInstalacao =
      latest.codigoInstalacao ||
      raw.st_consumocodigoinstalacao_des ||
      raw.ST_CONSUMOCODIGOINSTALACAO_DES ||
      raw.st_codigoinstalacao_des ||
      raw.ST_CODIGOINSTALACAO_DES ||
      raw.st_instalacao_des ||
      undefined;

    const hasOtherConsumo = !!(consumoMatricula || totalConsumo || diasConsumo || codigoInstalacao);
    const unidadeConsumo =
      latest.unidadeConsumo ||
      normalizeUnidadeConsumo(
        raw.fl_consumounidade_des ??
          raw.FL_CONSUMOUNIDADE_DES ??
          raw.st_unidadeconsumo_des ??
          raw.ST_UNIDADECONSUMO_DES ??
          raw.st_unidade_des,
        hasOtherConsumo
      );

    const condominioNome =
      condominiosMap.get(String(group.idCondominio)) || `Condomínio #${group.idCondominio}`;

    for (const comp of months) {
      const dataVencimentoSugerida = calculateSuggestedDueDate(diaPrevisto, comp);

      // Verificar se a data sugerida está dentro do intervalo solicitado
      if (dataVencimentoSugerida < startDateIso || dataVencimentoSugerida > endDateIso) {
        continue;
      }

      // Verificar se já existe despesa lançada para essa competência
      const lancadaNoPeriodo = despesasFiltradas.find((d) => {
        if (String(d.idCondominio) !== String(group.idCondominio)) return false;

        const fornecedorMatch =
          normalizeKey(d.fornecedor) === normalizeKey(group.fornecedor) ||
          (d.fornecedor && group.fornecedor && (
            normalizeKey(d.fornecedor).includes(normalizeKey(group.fornecedor)) ||
            normalizeKey(group.fornecedor).includes(normalizeKey(d.fornecedor))
          ));

        const contaMatch = d.contaContabil === group.contaContabil;
        if (!fornecedorMatch || !contaMatch) return false;

        const vDate = d.vencimento || d.dataDespesa || '';
        if (vDate.startsWith(comp)) {
          return true;
        }

        return false;
      });

      const isLancada = !!lancadaNoPeriodo;

      resultList.push({
        id: `${groupKey}___${comp}`,
        idCondominio: group.idCondominio,
        condominioNome,
        fornecedor: group.fornecedor,
        idContato: latest.idContato,
        cpfCnpjFornecedor: latest.cpfCnpjFornecedor,
        contaContabil: group.contaContabil,
        descricaoConta: group.descricaoConta,
        complemento: group.complemento,
        tipoRecorrencia: group.tipoRecorrencia,
        diaVencimentoPrevisto: diaPrevisto,
        dataVencimentoSugerida,
        competenciaMesAno: comp,
        ultimoValor,
        ultimoVencimento,
        ultimaDataDespesa,
        ultimaFormaPagamento: ultimaFormaPag,
        consumoMatricula,
        unidadeConsumo,
        totalConsumo,
        diasConsumo,
        codigoInstalacao,
        status: isLancada ? 'ja_lancada' : 'nao_lancada',
        despesaLancadaNoPeriodo: lancadaNoPeriodo,
        ultimaDespesaRaw: latest,
      });
    }
  });

  // CRÍTICO: Ordenação estritamente por DATA DE VENCIMENTO CRESCENTE
  resultList.sort((a, b) => {
    // 1. Status: não lançadas primeiro
    if (a.status !== b.status) {
      return a.status === 'nao_lancada' ? -1 : 1;
    }
    // 2. Data de vencimento prevista crescente (da mais próxima até a mais distante)
    const cmpData = a.dataVencimentoSugerida.localeCompare(b.dataVencimentoSugerida);
    if (cmpData !== 0) return cmpData;

    // 3. Nome do condomínio
    const cmpCond = a.condominioNome.localeCompare(b.condominioNome);
    if (cmpCond !== 0) return cmpCond;

    // 4. Fornecedor
    return a.fornecedor.localeCompare(b.fornecedor);
  });

  const pendentes = resultList.filter((r) => r.status === 'nao_lancada');
  const lancadas = resultList.filter((r) => r.status === 'ja_lancada');

  const totalEstimadoPendentes = pendentes.reduce((acc, curr) => acc + (curr.ultimoValor || 0), 0);
  const totalFixasPendentes = pendentes.filter((p) => p.tipoRecorrencia === 'recorrente_fixa').length;
  const totalVariaveisPendentes = pendentes.filter((p) => p.tipoRecorrencia === 'recorrente_variavel').length;

  return {
    recorrentes: resultList,
    pendentes,
    lancadas,
    totalEstimadoPendentes,
    totalFixasPendentes,
    totalVariaveisPendentes,
  };
}

// ============================================================================
// BAIXA CIRÚRGICA DE DESPESAS NÃO LANÇADAS (RECORRENTES)
// Garante que APENAS o item exato lançado com sucesso receba baixa na competência.
// ============================================================================

const LAUNCHED_RECURRENT_STORAGE_KEY = 'sl_launched_recurrent_baixas_v1';
const LAUNCHED_RECURRENT_MAX_AGE_MS = 120 * 24 * 60 * 60 * 1000; // 120 dias
const TABLE_RECORRENCIAS_BAIXAS = 'recorrencias_baixas';

export interface LaunchedRecurrentRecord {
  key: string;
  idCondominio: string;
  fornecedor: string;
  competencia: string;
  launchedAt: string;
  createdDespesaId?: string;
  launchedByEmail?: string;
}

// Espelho em memória sincronizado com `public.recorrencias_baixas` (Supabase Realtime)
// para consultas síncronas instantâneas e visibilidade multi-operador em tempo real.
let remoteRecurrentBaixasCache: Record<string, LaunchedRecurrentRecord> = {};
let remoteBaixasTableUnavailable = false;
let remoteHydratePromise: Promise<Record<string, LaunchedRecurrentRecord>> | null = null;

function isMissingRecorrenciasBaixasTableError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const errObj = error as { code?: unknown; message?: unknown };
  const code = String(errObj.code || '').toUpperCase();
  const msg = String(errObj.message || '').toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    (msg.includes('recorrencias_baixas') &&
      (msg.includes('does not exist') || msg.includes('could not find the table')))
  );
}

function readLocalLaunchedRecurrentMap(): Record<string, LaunchedRecurrentRecord> {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return {};
    const raw = window.localStorage.getItem(LAUNCHED_RECURRENT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

    const now = Date.now();
    const cleaned: Record<string, LaunchedRecurrentRecord> = {};
    let pruned = false;

    for (const [k, rec] of Object.entries(parsed)) {
      const r = rec as LaunchedRecurrentRecord;
      if (!k || !r || typeof r !== 'object' || !r.key || !r.competencia) {
        pruned = true;
        continue;
      }
      const ts = r.launchedAt ? new Date(r.launchedAt).getTime() : now;
      if (!isNaN(ts) && now - ts > LAUNCHED_RECURRENT_MAX_AGE_MS) {
        pruned = true;
        continue;
      }
      cleaned[k] = r;
    }

    if (pruned) {
      window.localStorage.setItem(LAUNCHED_RECURRENT_STORAGE_KEY, JSON.stringify(cleaned));
    }
    return cleaned;
  } catch {
    return {};
  }
}

function writeLocalLaunchedRecurrentMap(map: Record<string, LaunchedRecurrentRecord>): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(LAUNCHED_RECURRENT_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Gera uma chave única, determinística e estritamente vinculada a UMA única
 * ocorrência de despesa recorrente (Condomínio + Competência YYYY-MM + ID exato + Fornecedor + Dia + Matrícula).
 * Nunca colide com outros itens nem com outros meses.
 */
export function getRecurrentOccurrenceKey(item: {
  id?: string;
  idCondominio: string;
  competenciaMesAno?: string;
  dataVencimentoSugerida?: string;
  fornecedor?: string;
  diaVencimentoPrevisto?: number;
  consumoMatricula?: string;
}): string {
  const condId = String(item.idCondominio || '').trim();
  const comp =
    item.competenciaMesAno && /^\d{4}-\d{2}$/.test(item.competenciaMesAno.trim())
      ? item.competenciaMesAno.trim()
      : item.dataVencimentoSugerida && /^\d{4}-\d{2}/.test(item.dataVencimentoSugerida.trim())
        ? item.dataVencimentoSugerida.trim().slice(0, 7)
        : '';
  const rawId = String(item.id || '').trim();
  const fornNorm = normalizeKey(item.fornecedor || '');
  const dia = String(item.diaVencimentoPrevisto ?? '').trim();
  const mat = normalizeKey(item.consumoMatricula || '');

  return `v1::${condId}::${comp}::${rawId}::${fornNorm}::${dia}::${mat}`;
}

export function getLaunchedRecurrentMap(): Record<string, LaunchedRecurrentRecord> {
  const localMap = readLocalLaunchedRecurrentMap();
  return {
    ...localMap,
    ...remoteRecurrentBaixasCache,
  };
}

/**
 * Carrega as baixas compartilhadas dos últimos 120 dias a partir do Supabase
 * (`public.recorrencias_baixas`) e sincroniza o espelho em memória.
 */
export async function hydrateLaunchedRecurrentFromSupabase(
  force = false
): Promise<Record<string, LaunchedRecurrentRecord>> {
  if (remoteBaixasTableUnavailable && !force) {
    return getLaunchedRecurrentMap();
  }
  if (remoteHydratePromise && !force) {
    return remoteHydratePromise;
  }

  remoteHydratePromise = (async () => {
    try {
      const cutoffIso = new Date(Date.now() - LAUNCHED_RECURRENT_MAX_AGE_MS).toISOString();
      const { data, error } = await supabase
        .from(TABLE_RECORRENCIAS_BAIXAS)
        .select('chave, id_condominio, competencia, fornecedor, created_despesa_id, lancado_por_email, lancado_em')
        .gte('lancado_em', cutoffIso)
        .order('lancado_em', { ascending: false })
        .limit(1000);

      if (error) {
        if (isMissingRecorrenciasBaixasTableError(error)) {
          remoteBaixasTableUnavailable = true;
        }
        return getLaunchedRecurrentMap();
      }

      remoteBaixasTableUnavailable = false;
      const nextRemote: Record<string, LaunchedRecurrentRecord> = {};
      for (const row of (data || []) as Array<Record<string, unknown>>) {
        const key = String(row?.chave || '').trim();
        const idCondominio = String(row?.id_condominio || '').trim();
        const competencia = String(row?.competencia || '').trim();
        if (!key || !idCondominio || !/^\d{4}-\d{2}$/.test(competencia)) continue;
        nextRemote[key] = {
          key,
          idCondominio,
          fornecedor: String(row?.fornecedor || '').trim(),
          competencia,
          launchedAt: String(row?.lancado_em || new Date().toISOString()),
          createdDespesaId: row?.created_despesa_id ? String(row.created_despesa_id) : undefined,
          launchedByEmail: row?.lancado_por_email ? String(row.lancado_por_email) : undefined,
        };
      }

      remoteRecurrentBaixasCache = nextRemote;

      // Sincroniza eventuais baixas criadas localmente antes da hidratação para o Supabase
      const localMap = readLocalLaunchedRecurrentMap();
      const missingRemotely = Object.values(localMap).filter(
        (rec) => rec.key.startsWith('v1::') && !nextRemote[rec.key]
      );
      if (missingRemotely.length > 0) {
        void supabase
          .from(TABLE_RECORRENCIAS_BAIXAS)
          .upsert(
            missingRemotely.map((r) => ({
              chave: r.key,
              id_condominio: r.idCondominio,
              competencia: r.competencia,
              fornecedor: r.fornecedor || '',
              created_despesa_id: r.createdDespesaId || null,
              lancado_por_email: r.launchedByEmail || null,
              lancado_em: r.launchedAt || new Date().toISOString(),
            })),
            { onConflict: 'chave' }
          )
          .then(() => {
            // sincronizado em segundo plano
          });
      }

      return getLaunchedRecurrentMap();
    } catch {
      return getLaunchedRecurrentMap();
    } finally {
      remoteHydratePromise = null;
    }
  })();

  return remoteHydratePromise;
}

/**
 * Inscreve a sessão no Supabase Realtime para refletir baixas cirúrgicas de
 * outros operadores instantaneamente sem precisar recarregar a página.
 */
export function subscribeLaunchedRecurrentRealtime(onChange: () => void): () => void {
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  const trigger = () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void hydrateLaunchedRecurrentFromSupabase(true).then(() => {
        onChange();
      });
    }, 250);
  };

  const channelName = `recorrencias-baixas-rt-${Math.random().toString(36).slice(2, 10)}`;
  const channel = supabase
    .channel(channelName)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: TABLE_RECORRENCIAS_BAIXAS },
      trigger
    )
    .subscribe();

  return () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    void supabase.removeChannel(channel);
  };
}

/**
 * Registra baixa APENAS para a chave exata da ocorrência lançada com sucesso.
 * Atualiza imediatamente o estado local e persiste no Supabase para todos os operadores.
 */
export function markRecurrentOccurrenceLaunched(record: {
  key: string;
  idCondominio: string;
  fornecedor: string;
  competencia: string;
  createdDespesaId?: string;
  userEmail?: string;
}): void {
  const cleanKey = (record.key || '').trim();
  const cleanCond = String(record.idCondominio || '').trim();
  const cleanComp = String(record.competencia || '').trim();
  // Proteção rigorosa: nunca salvar chave vazia, genérica ou sem competência
  if (!cleanKey || !cleanKey.startsWith('v1::') || !cleanCond || !/^\d{4}-\d{2}$/.test(cleanComp)) {
    return;
  }

  const nowIso = new Date().toISOString();
  const entry: LaunchedRecurrentRecord = {
    key: cleanKey,
    idCondominio: cleanCond,
    fornecedor: (record.fornecedor || '').trim(),
    competencia: cleanComp,
    launchedAt: nowIso,
    createdDespesaId: record.createdDespesaId ? String(record.createdDespesaId) : undefined,
    launchedByEmail: record.userEmail ? record.userEmail.trim() : undefined,
  };

  remoteRecurrentBaixasCache = {
    ...remoteRecurrentBaixasCache,
    [cleanKey]: entry,
  };

  const localMap = readLocalLaunchedRecurrentMap();
  localMap[cleanKey] = entry;
  writeLocalLaunchedRecurrentMap(localMap);
  removePendingRecurrentFromCache(cleanCond, cleanComp, cleanKey);

  if (!remoteBaixasTableUnavailable) {
    void supabase
      .from(TABLE_RECORRENCIAS_BAIXAS)
      .upsert(
        {
          chave: entry.key,
          id_condominio: entry.idCondominio,
          competencia: entry.competencia,
          fornecedor: entry.fornecedor,
          created_despesa_id: entry.createdDespesaId || null,
          lancado_por_email: entry.launchedByEmail || null,
          lancado_em: entry.launchedAt,
        },
        { onConflict: 'chave' }
      )
      .then(({ error }) => {
        if (error && isMissingRecorrenciasBaixasTableError(error)) {
          remoteBaixasTableUnavailable = true;
        }
      });
  }
}

/**
 * Desfaz a baixa de UMA única ocorrência específica (localmente e no Supabase).
 */
export function unmarkRecurrentOccurrence(key: string): void {
  const cleanKey = (key || '').trim();
  if (!cleanKey) return;

  if (remoteRecurrentBaixasCache[cleanKey]) {
    const nextRemote = { ...remoteRecurrentBaixasCache };
    delete nextRemote[cleanKey];
    remoteRecurrentBaixasCache = nextRemote;
  }

  const localMap = readLocalLaunchedRecurrentMap();
  if (localMap[cleanKey]) {
    delete localMap[cleanKey];
    writeLocalLaunchedRecurrentMap(localMap);
  }

  if (!remoteBaixasTableUnavailable) {
    void supabase
      .from(TABLE_RECORRENCIAS_BAIXAS)
      .delete()
      .eq('chave', cleanKey)
      .then(({ error }) => {
        if (error && isMissingRecorrenciasBaixasTableError(error)) {
          remoteBaixasTableUnavailable = true;
        }
      });
  }
}

export function isRecurrentOccurrenceLaunched(
  item: {
    id?: string;
    idCondominio: string;
    competenciaMesAno?: string;
    dataVencimentoSugerida?: string;
    fornecedor?: string;
    diaVencimentoPrevisto?: number;
    consumoMatricula?: string;
  },
  launchedMap?: Record<string, LaunchedRecurrentRecord>
): boolean {
  const map = launchedMap || getLaunchedRecurrentMap();
  const exactKey = getRecurrentOccurrenceKey(item);
  return Boolean(exactKey && map[exactKey]);
}

// ============================================================================
// EXTRAÇÃO DE COMPLEMENTO DO ÚLTIMO LANÇAMENTO (MÊS ANTERIOR)
// ============================================================================

/**
 * Verifica se o texto candidato de complemento é na verdade apenas o nome da conta categoria.
 */
export function isComplementEqualToCategory(
  candidate: string | undefined,
  descricaoConta?: string,
  knownCategoryNames?: string[]
): boolean {
  const normCand = normalizeKey(candidate);
  if (!normCand) return true;
  if (descricaoConta && normCand === normalizeKey(descricaoConta)) return true;
  if (knownCategoryNames && knownCategoryNames.length > 0) {
    for (const catName of knownCategoryNames) {
      if (catName && normCand === normalizeKey(catName)) return true;
    }
  }
  return false;
}

/**
 * Extrai o complemento real de uma despesa (priorizando apropriação real, descartando nome da conta categoria).
 */
export function extractRealComplementFromDespesa(
  despesa: DespesaItem | undefined,
  knownCategoryNames?: string[]
): string {
  if (!despesa) return '';

  const nonSpecialApro = (despesa.apropriacoes || []).find((a) => !a.especial && a.complemento?.trim());
  const raw = (despesa.raw || {}) as Record<string, unknown>;
  const rawApro = raw.apropriacao ?? raw.APROPRIACAO;
  const rawAproArr: Array<Record<string, unknown>> = (
    Array.isArray(rawApro)
      ? rawApro
      : rawApro && typeof rawApro === 'object'
        ? Object.values(rawApro as Record<string, unknown>)
        : []
  ).filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null);
  const primaryRawApro =
    rawAproArr.find((a) => String(a.fl_especial_apro ?? a.FL_ESPECIAL_APRO ?? '0') !== '1') ||
    rawAproArr[0];

  const asOptStr = (val: unknown): string | undefined =>
    typeof val === 'string' ? val : undefined;

  const candidates = [
    nonSpecialApro?.complemento,
    despesa.apropriacoes?.[0]?.complemento,
    asOptStr(primaryRawApro?.st_complemento_apro),
    asOptStr(primaryRawApro?.ST_COMPLEMENTO_APRO),
    asOptStr(raw.st_complemento_apro),
    asOptStr(raw.ST_COMPLEMENTO_APRO),
    asOptStr(raw.st_complemento_des),
    asOptStr(raw.ST_COMPLEMENTO_DES),
    asOptStr(raw.st_complemento_pdes),
    asOptStr(raw.ST_COMPLEMENTO_PDES),
    despesa.complemento,
  ];

  const catNames = [
    ...(knownCategoryNames || []),
    despesa.descricaoConta || '',
    nonSpecialApro?.descricaoConta || '',
    despesa.apropriacoes?.[0]?.descricaoConta || '',
    String(raw.st_descricao_cont || raw.ST_DESCRICAO_CONT || ''),
  ].filter(Boolean);

  for (const cand of candidates) {
    const text = String(cand || '').trim();
    if (!text) continue;
    if (!isComplementEqualToCategory(text, despesa.descricaoConta, catNames)) {
      return text;
    }
  }
  return '';
}

/**
 * Retorna a competência do mês anterior no formato YYYY-MM.
 */
export function getPreviousCompetencia(competencia: string): string {
  if (!competencia || !/^\d{4}-\d{2}$/.test(competencia)) {
    const d = new Date();
    d.setMonth(d.getMonth() - 1);
    return getCompetenciaString(d);
  }
  const [y, m] = competencia.split('-').map(Number);
  const prevDate = new Date(y, m - 2, 1);
  return getCompetenciaString(prevDate);
}

/**
 * Encontra o lançamento mais adequado do mês anterior (ou lançamento anterior mais recente)
 * para o mesmo condomínio + fornecedor (priorizando mesma conta, mesma matrícula e mês anterior).
 */
export function findPreviousLaunchForRecurrent(
  despesasPool: DespesaItem[],
  params: {
    idCondominio: string;
    fornecedor: string;
    idContato?: string;
    cpfCnpjFornecedor?: string;
    contaContabil?: string;
    consumoMatricula?: string;
    expectedIdDespesa?: string;
    expectedValor?: number;
    expectedComplemento?: string;
    targetCompetencia?: string; // YYYY-MM
    targetDateIso?: string; // YYYY-MM-DD
  }
): DespesaItem | undefined {
  if (!despesasPool || despesasPool.length === 0) return undefined;

  const targetCond = String(params.idCondominio || '').trim();
  const targetForn = normalizeKey(params.fornecedor);
  const targetIdContato = String(params.idContato || '').trim();
  const targetCnpjDigits = String(params.cpfCnpjFornecedor || '').replace(/\D/g, '');
  if (!targetCond || (!targetForn && !targetIdContato && !targetCnpjDigits)) return undefined;

  const getDespesaMatriculaNorm = (d: DespesaItem): string => {
    const r = d.raw || {};
    return normalizeKey(
      d.consumoMatricula ||
        r.st_consumomatricula_des ||
        r.ST_CONSUMOMATRICULA_DES ||
        r.st_matricula_des ||
        r.ST_MATRICULA_DES ||
        r.st_matricula_con ||
        r.ST_MATRICULA_CON ||
        r.consumomatricula ||
        ''
    );
  };

  const targetMat = normalizeKey(params.consumoMatricula || '');
  const expectedId = String(params.expectedIdDespesa || '')
    .replace(/^[pd]_/, '')
    .trim();
  const expectedValor =
    typeof params.expectedValor === 'number' && Number.isFinite(params.expectedValor) && params.expectedValor > 0
      ? params.expectedValor
      : 0;
  const expectedComplNorm = normalizeKey(params.expectedComplemento || '');

  // Prioridade absoluta: match exato pelo ID da despesa de origem do registro recorrente
  if (expectedId) {
    const exactById = despesasPool.find((d) => {
      if (!d || String(d.idCondominio) !== targetCond) return false;
      const dId = String(d.idDespesa || d.id || '')
        .replace(/^[pd]_/, '')
        .trim();
      if (dId !== expectedId) return false;
      if (targetMat) {
        const dMat = getDespesaMatriculaNorm(d);
        if (dMat && dMat !== targetMat) return false;
      }
      return true;
    });
    if (exactById) return exactById;
  }

  const targetComp =
    params.targetCompetencia && /^\d{4}-\d{2}$/.test(params.targetCompetencia)
      ? params.targetCompetencia
      : params.targetDateIso?.slice(0, 7) || getCompetenciaString(new Date());
  const prevComp = getPreviousCompetencia(targetComp);
  const targetConta = isValidAnalyticalAccountCode(params.contaContabil)
    ? params.contaContabil!.trim()
    : '';

  const isValueCloseToExpected = (d: DespesaItem): boolean => {
    if (expectedValor <= 0) return false;
    const tol = 0.05;
    const principal = d.valorOriginal && d.valorOriginal > 0 ? d.valorOriginal : d.valor || 0;
    return (
      Math.abs((d.valor || 0) - expectedValor) <= tol ||
      Math.abs(principal - expectedValor) <= tol ||
      Boolean(d.valorTotalNf && Math.abs(d.valorTotalNf - expectedValor) <= tol)
    );
  };

  let candidates = despesasPool.filter((d) => {
    if (!d) return false;
    if (String(d.idCondominio) !== targetCond) return false;

    const dIdContato = String(d.idContato || d.raw?.id_contato_con || d.raw?.id_favorecido_con || '').trim();
    const dCnpjDigits = String(
      d.cpfCnpjFornecedor || d.raw?.st_cpf_con || d.raw?.st_cnpj_con || d.raw?.st_cpfcnpjrecebedor_con || ''
    ).replace(/\D/g, '');
    const f = normalizeKey(d.fornecedor || d.nomeRecebedor || '');

    const idMatches = !!targetIdContato && !!dIdContato && dIdContato === targetIdContato;
    const cnpjMatches = targetCnpjDigits.length >= 8 && !!dCnpjDigits && dCnpjDigits === targetCnpjDigits;
    const fornMatches = !!f && !!targetForn && (f === targetForn || f.includes(targetForn) || targetForn.includes(f));
    if (!idMatches && !cnpjMatches && !fornMatches) return false;

    // Nunca cruzar matrículas de consumo diferentes do mesmo fornecedor (ex: várias contas Neoenergia/CAESB)
    if (targetMat) {
      const dMat = getDespesaMatriculaNorm(d);
      if (dMat && dMat !== targetMat) return false;
    }

    // Excluir lançamentos do próprio mês-alvo ou futuros (queremos o último lançamento anterior)
    const dDate = (d.vencimento || d.dataDespesa || '').trim();
    if (dDate && dDate.slice(0, 7) >= targetComp) return false;
    return true;
  });

  if (candidates.length === 0) return undefined;

  // Quando há matrícula alvo, isolar estritamente lançamentos da mesma matrícula;
  // se o endpoint de listagem não trouxe matrícula em nenhum candidato, exigir compatibilidade de valor
  // (quando conhecido) para evitar puxar outra conta/medidor do mesmo fornecedor.
  if (targetMat) {
    const exactMatCandidates = candidates.filter((d) => getDespesaMatriculaNorm(d) === targetMat);
    if (exactMatCandidates.length > 0) {
      candidates = exactMatCandidates;
    } else if (expectedValor > 0) {
      const valueCompatibleCandidates = candidates.filter((d) => isValueCloseToExpected(d));
      if (valueCompatibleCandidates.length > 0) {
        candidates = valueCompatibleCandidates;
      } else {
        return undefined;
      }
    }
  }

  const scoreCandidate = (d: DespesaItem): number => {
    let score = 0;
    const dDate = (d.vencimento || d.dataDespesa || '').trim();
    const dComp = dDate.slice(0, 7);

    // Match exato de matrícula de consumo tem prioridade absoluta sobre o mês (evita puxar outro medidor do mês anterior)
    if (targetMat) {
      const dMat = getDespesaMatriculaNorm(d);
      if (dMat && dMat === targetMat) score += 500;
    }

    // Match exato do valor esperado do último lançamento
    if (isValueCloseToExpected(d)) {
      score += 250;
    }

    // Match de complemento esperado
    const realCompl = extractRealComplementFromDespesa(d);
    if (expectedComplNorm && realCompl && normalizeKey(realCompl) === expectedComplNorm) {
      score += 120;
    }

    // Forte prioridade para o mês imediatamente anterior
    if (dComp === prevComp) score += 100;

    // Prioridade máxima quando ID do contato ou CNPJ coincide exatamente (ex: Claro com múltiplos CNPJs)
    const dIdContato = String(d.idContato || d.raw?.id_contato_con || d.raw?.id_favorecido_con || '').trim();
    if (targetIdContato && dIdContato && dIdContato === targetIdContato) {
      score += 95;
    }
    const dCnpjDigits = String(
      d.cpfCnpjFornecedor || d.raw?.st_cpf_con || d.raw?.st_cnpj_con || d.raw?.st_cpfcnpjrecebedor_con || ''
    ).replace(/\D/g, '');
    if (targetCnpjDigits.length >= 8 && dCnpjDigits && dCnpjDigits === targetCnpjDigits) {
      score += 90;
    }

    // Match de conta contábil
    if (targetConta && d.contaContabil && d.contaContabil.trim() === targetConta) {
      score += 50;
    }

    // Match exato do nome do fornecedor
    if (normalizeKey(d.fornecedor) === targetForn) {
      score += 20;
    }

    // Possui complemento real (não igual à conta categoria)
    if (realCompl) {
      score += 30;
    }

    return score;
  };

  candidates.sort((a, b) => {
    const diffScore = scoreCandidate(b) - scoreCandidate(a);
    if (diffScore !== 0) return diffScore;
    const dateA = new Date(a.vencimento || a.dataDespesa || 0).getTime();
    const dateB = new Date(b.vencimento || b.dataDespesa || 0).getTime();
    return dateB - dateA;
  });

  return candidates[0];
}

// ============================================================================
// CACHE COMPARTILHADO E DETECÇÃO INTELIGENTE DE RECORRENTES SEMELHANTES
// (Usado em Nova Despesa com pré-carregamento silencioso em segundo plano)
// ============================================================================

const PENDING_RECURRENT_CACHE_TTL_MS = 3 * 60 * 1000; // 3 minutos
const SIMILAR_DATE_TOLERANCE_DAYS = 10;
const SIMILAR_VALUE_TOLERANCE_PCT = 0.15;
const SIMILAR_VALUE_TOLERANCE_ABS = 25.0;

interface PendingRecurrentCacheEntry {
  items: DespesaRecorrentePendente[];
  fetchedAt: number;
}

const pendingRecurrentCache = new Map<string, PendingRecurrentCacheEntry>();
const pendingRecurrentInFlight = new Map<string, Promise<DespesaRecorrentePendente[]>>();

function makePendingCacheKey(idCondominio: string, competencia: string): string {
  return `${String(idCondominio || '').trim()}::${String(competencia || '').trim()}`;
}

function getMonthDateBounds(competencia: string): { startIso: string; endIso: string } | null {
  if (!competencia || !/^\d{4}-\d{2}$/.test(competencia)) return null;
  const [y, m] = competencia.split('-').map(Number);
  if (!y || !m || m < 1 || m > 12) return null;
  const lastDay = new Date(y, m, 0).getDate();
  return {
    startIso: `${competencia}-01`,
    endIso: `${competencia}-${String(lastDay).padStart(2, '0')}`,
  };
}

function shiftCompetencia(competencia: string, deltaMonths: number): string {
  const [y, m] = competencia.split('-').map(Number);
  const dt = new Date(y, m - 1 + deltaMonths, 1);
  return getCompetenciaString(dt);
}

/**
 * Retorna a(s) competência(s) YYYY-MM que devem ser consultadas para uma data de vencimento,
 * incluindo automaticamente o mês adjacente quando a data está a até `dayTolerance` dias da virada do mês.
 */
export function getCompetenciasForDueDate(
  dueDateIso: string,
  dayTolerance: number = SIMILAR_DATE_TOLERANCE_DAYS
): string[] {
  const trimmed = String(dueDateIso || '').trim();
  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return [getCompetenciaString(new Date())];

  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  const day = parseInt(match[3], 10);
  const baseComp = `${match[1]}-${match[2]}`;
  const lastDayOfMonth = new Date(year, month, 0).getDate();

  const comps = [baseComp];
  if (day <= dayTolerance) {
    comps.push(shiftCompetencia(baseComp, -1));
  }
  if (day >= lastDayOfMonth - dayTolerance + 1) {
    comps.push(shiftCompetencia(baseComp, 1));
  }
  return comps;
}

/**
 * Alimenta o cache compartilhado a partir dos dados já carregados pela aba "Recorrentes a Lançar".
 * Só grava no cache competências cujo mês inteiro esteja coberto pelo intervalo carregado.
 */
export function seedPendingRecurrentCacheFromRange(
  selectedCondominioId: string,
  startDateIso: string,
  endDateIso: string,
  items: DespesaRecorrentePendente[]
): void {
  if (!startDateIso || !endDateIso) return;
  const months = getMonthsInRange(startDateIso, endDateIso);
  const fullMonths = months.filter((comp) => {
    const bounds = getMonthDateBounds(comp);
    return bounds !== null && startDateIso <= bounds.startIso && endDateIso >= bounds.endIso;
  });
  if (fullMonths.length === 0) return;

  const now = Date.now();
  const isSingleCond =
    !!selectedCondominioId &&
    selectedCondominioId !== '-1' &&
    selectedCondominioId !== 'todos';

  const grouped = new Map<string, DespesaRecorrentePendente[]>();

  if (isSingleCond) {
    for (const comp of fullMonths) {
      grouped.set(makePendingCacheKey(selectedCondominioId, comp), []);
    }
  }

  for (const item of items || []) {
    if (!item || !item.idCondominio) continue;
    const itemComp =
      item.competenciaMesAno && /^\d{4}-\d{2}$/.test(item.competenciaMesAno)
        ? item.competenciaMesAno
        : item.dataVencimentoSugerida?.slice(0, 7) || '';
    if (!fullMonths.includes(itemComp)) continue;

    const k = makePendingCacheKey(item.idCondominio, itemComp);
    const list = grouped.get(k);
    if (list) {
      list.push(item);
    } else {
      grouped.set(k, [item]);
    }
  }

  grouped.forEach((list, key) => {
    pendingRecurrentCache.set(key, { items: list, fetchedAt: now });
  });
}

/**
 * Remove incrementalmente do cache apenas a ocorrência que acabou de receber baixa,
 * preservando o restante em memória para manter os próximos lançamentos instantâneos.
 */
export function removePendingRecurrentFromCache(
  idCondominio: string,
  competencia: string,
  exactKey: string
): void {
  const key = makePendingCacheKey(idCondominio, competencia);
  const entry = pendingRecurrentCache.get(key);
  if (!entry) return;
  const nextItems = entry.items.filter((item) => {
    const itemKey = getRecurrentOccurrenceKey({
      ...item,
      competenciaMesAno: item.competenciaMesAno || competencia,
    });
    return itemKey !== exactKey;
  });
  pendingRecurrentCache.set(key, {
    items: nextItems,
    fetchedAt: entry.fetchedAt,
  });
}

export function clearPendingRecurrentCache(): void {
  pendingRecurrentCache.clear();
}

function getFreshCachedItemsForCompetencia(
  idCondominio: string,
  competencia: string
): DespesaRecorrentePendente[] | null {
  const key = makePendingCacheKey(idCondominio, competencia);
  const entry = pendingRecurrentCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.fetchedAt > PENDING_RECURRENT_CACHE_TTL_MS) {
    pendingRecurrentCache.delete(key);
    return null;
  }
  return entry.items;
}

async function fetchAndCacheSingleCompetencia(
  accessToken: string,
  params: {
    idCondominio: string;
    competencia: string;
    condominiosList?: CondominioItem[];
    contasMap?: Map<string, ContaAnalitica>;
    pastDespesas?: DespesaItem[];
  }
): Promise<DespesaRecorrentePendente[]> {
  const condId = String(params.idCondominio || '').trim();
  const comp = String(params.competencia || '').trim();
  if (!accessToken || !condId || condId === '-1' || condId === 'todos') return [];

  const cached = getFreshCachedItemsForCompetencia(condId, comp);
  if (cached !== null) return cached;

  const cacheKey = makePendingCacheKey(condId, comp);
  const existingPromise = pendingRecurrentInFlight.get(cacheKey);
  if (existingPromise) return existingPromise;

  const bounds = getMonthDateBounds(comp);
  if (!bounds) return [];

  const reqPromise = (async (): Promise<DespesaRecorrentePendente[]> => {
    try {
      const res = await fetchDespesasRecorrentesNaoLancadas(accessToken, {
        idCondominio: condId,
        dtInicio: bounds.startIso,
        dtFim: bounds.endIso,
        condominiosList: params.condominiosList,
        contasMap: params.contasMap,
        pastDespesas: params.pastDespesas,
      });

      const items = (res.items || []).filter((item) => item && item.status !== 'ja_lancada');
      if (!res.error || items.length > 0) {
        pendingRecurrentCache.set(cacheKey, {
          items,
          fetchedAt: Date.now(),
        });
      }
      return items;
    } catch {
      return [];
    } finally {
      pendingRecurrentInFlight.delete(cacheKey);
    }
  })();

  pendingRecurrentInFlight.set(cacheKey, reqPromise);
  return reqPromise;
}

/**
 * Pré-carrega silenciosamente em segundo plano as recorrentes pendentes do condomínio
 * para a janela de competência correspondente à data de vencimento.
 */
export async function prefetchPendingRecurrentForCondominio(
  accessToken: string,
  params: {
    idCondominio: string;
    dueDateIso: string;
    condominiosList?: CondominioItem[];
    contasMap?: Map<string, ContaAnalitica>;
    pastDespesas?: DespesaItem[];
  }
): Promise<DespesaRecorrentePendente[]> {
  const condId = String(params.idCondominio || '').trim();
  if (!accessToken || !condId || condId === '-1' || condId === 'todos') return [];

  const comps = getCompetenciasForDueDate(params.dueDateIso);
  const batches = await Promise.all(
    comps.map((competencia) =>
      fetchAndCacheSingleCompetencia(accessToken, {
        idCondominio: condId,
        competencia,
        condominiosList: params.condominiosList,
        contasMap: params.contasMap,
        pastDespesas: params.pastDespesas,
      })
    )
  );
  return batches.flat();
}

/**
 * Obtém as recorrentes pendentes do cache instantaneamente (< 1ms) quando já prontas,
 * ou aguarda a requisição já em andamento respeitando um timeout curto (fail-open).
 */
export async function getCachedOrAwaitedPendingRecurrent(
  accessToken: string,
  params: {
    idCondominio: string;
    dueDateIso: string;
    condominiosList?: CondominioItem[];
    contasMap?: Map<string, ContaAnalitica>;
    pastDespesas?: DespesaItem[];
  },
  timeoutMs: number = 1500
): Promise<{ items: DespesaRecorrentePendente[]; fromCache: boolean; timedOut: boolean }> {
  const condId = String(params.idCondominio || '').trim();
  if (!accessToken || !condId || condId === '-1' || condId === 'todos') {
    return { items: [], fromCache: true, timedOut: false };
  }

  const comps = getCompetenciasForDueDate(params.dueDateIso);
  const cachedPerComp = comps.map((c) => getFreshCachedItemsForCompetencia(condId, c));
  const allCached = cachedPerComp.every((entry) => entry !== null);

  if (allCached) {
    return {
      items: (cachedPerComp as DespesaRecorrentePendente[][]).flat(),
      fromCache: true,
      timedOut: false,
    };
  }

  const partialCached = cachedPerComp.flatMap((entry) => entry || []);
  const fetchPromise = prefetchPendingRecurrentForCondominio(accessToken, params).then((items) => ({
    items,
    fromCache: false,
    timedOut: false,
  }));

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<{
    items: DespesaRecorrentePendente[];
    fromCache: boolean;
    timedOut: boolean;
  }>((resolve) => {
    timer = setTimeout(() => {
      resolve({
        items: partialCached,
        fromCache: partialCached.length > 0,
        timedOut: true,
      });
    }, timeoutMs);
  });

  try {
    return await Promise.race([fetchPromise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface SimilarRecurrentCandidateInput {
  idCondominio: string;
  fornecedor: string;
  idContato?: string;
  cpfCnpj?: string;
  vencimentoIso: string;
  valorBruto: number;
  valorLiquido?: number;
  contaContabil?: string;
  consumoMatricula?: string;
}

export interface SimilarRecurrentMatch {
  item: DespesaRecorrentePendente;
  occurrenceKey: string;
  competencia: string;
  targetDueDateIso: string;
  score: number;
  daysDiff: number;
  signedDaysDiff: number;
  valueDiffAbs: number;
  valueDiffPct: number;
  matchedAgainstValor: number;
  supplierMatchReason: 'id_contato' | 'cpf_cnpj' | 'nome';
  sameConta: boolean;
  sameMatricula: boolean;
}

const LEGAL_SUFFIX_STOPWORDS = new Set([
  'ltda',
  'me',
  'epp',
  'eireli',
  'sa',
  'ss',
  's/a',
  'comercio',
  'servicos',
  'servico',
  'prestacao',
  'administracao',
  'de',
  'da',
  'do',
  'das',
  'dos',
  'e',
  'em',
  'para',
  'com',
]);

function normalizeSupplierCoreTokens(name: string): string[] {
  return normalizeKey(name)
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((tok) => tok.length >= 2 && !LEGAL_SUFFIX_STOPWORDS.has(tok));
}

function parseIsoDateUtcMs(iso: string | undefined): number | null {
  if (!iso) return null;
  const m = String(iso).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const y = parseInt(m[1], 10);
  const mo = parseInt(m[2], 10);
  const d = parseInt(m[3], 10);
  if (!y || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return Date.UTC(y, mo - 1, d);
}

function resolveRecurrentDueDateIso(item: DespesaRecorrentePendente): {
  dueDateIso: string;
  competencia: string;
} {
  const rawSuggested = String(item.dataVencimentoSugerida || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(rawSuggested)) {
    const comp =
      item.competenciaMesAno && /^\d{4}-\d{2}$/.test(item.competenciaMesAno)
        ? item.competenciaMesAno
        : rawSuggested.slice(0, 7);
    return { dueDateIso: rawSuggested, competencia: comp };
  }
  const comp =
    item.competenciaMesAno && /^\d{4}-\d{2}$/.test(item.competenciaMesAno)
      ? item.competenciaMesAno
      : getCompetenciaString(new Date());
  return {
    dueDateIso: calculateSuggestedDueDate(item.diaVencimentoPrevisto || 10, comp),
    competencia: comp,
  };
}

/**
 * Identifica despesas recorrentes não lançadas semelhantes ao lançamento atual em Nova Despesa.
 * Critério estrito: SOMENTE quando Favorecido + Data próxima (±10 dias) + Valor parecido (±15% ou ≤ R$ 25) coincidirem.
 */
export function findSimilarPendingRecurrentExpenses(
  pendingPool: DespesaRecorrentePendente[],
  input: SimilarRecurrentCandidateInput
): SimilarRecurrentMatch[] {
  if (!pendingPool || pendingPool.length === 0) return [];

  const targetCond = String(input.idCondominio || '').trim();
  const formDateUtc = parseIsoDateUtcMs(input.vencimentoIso);
  if (!targetCond || formDateUtc === null) return [];

  const formValues: number[] = [];
  if (typeof input.valorBruto === 'number' && input.valorBruto > 0) {
    formValues.push(input.valorBruto);
  }
  if (
    typeof input.valorLiquido === 'number' &&
    input.valorLiquido > 0 &&
    !formValues.some((v) => Math.abs(v - input.valorLiquido!) < 0.005)
  ) {
    formValues.push(input.valorLiquido);
  }
  if (formValues.length === 0) return [];

  const inputIdContato = String(input.idContato || '').trim();
  const inputDocDigits = String(input.cpfCnpj || '').replace(/\D/g, '');
  const inputNameNorm = normalizeKey(input.fornecedor);
  const inputCoreTokens = normalizeSupplierCoreTokens(input.fornecedor);
  const inputConta = isValidAnalyticalAccountCode(input.contaContabil)
    ? input.contaContabil!.trim()
    : '';
  const inputMat = normalizeKey(input.consumoMatricula || '');

  const launchedMap = getLaunchedRecurrentMap();
  const bestByOccurrenceKey = new Map<string, SimilarRecurrentMatch>();

  for (const item of pendingPool) {
    if (!item || item.status === 'ja_lancada') continue;
    if (String(item.idCondominio || '').trim() !== targetCond) continue;

    const { dueDateIso: recDueIso, competencia: recComp } = resolveRecurrentDueDateIso(item);
    const occurrenceKey = getRecurrentOccurrenceKey({
      ...item,
      competenciaMesAno: recComp,
      dataVencimentoSugerida: recDueIso,
    });

    if (isRecurrentOccurrenceLaunched({ ...item, competenciaMesAno: recComp, dataVencimentoSugerida: recDueIso }, launchedMap)) {
      continue;
    }

    // ---------------------------------------------------------
    // 1) Critério Favorecido (ID contato, CPF/CNPJ ou Nome)
    // ---------------------------------------------------------
    const recIdContato = String(
      item.idContato ||
        item.ultimaDespesaRaw?.idContato ||
        item.ultimaDespesaRaw?.raw?.id_contato_con ||
        item.ultimaDespesaRaw?.raw?.id_favorecido_con ||
        ''
    ).trim();
    const recDocDigits = String(
      item.cpfCnpjFornecedor ||
        item.ultimaDespesaRaw?.cpfCnpjFornecedor ||
        item.ultimaDespesaRaw?.raw?.st_cpf_con ||
        item.ultimaDespesaRaw?.raw?.st_cnpj_con ||
        item.ultimaDespesaRaw?.raw?.st_cpfcnpjrecebedor_con ||
        ''
    ).replace(/\D/g, '');

    // Proteção: se ambos têm CPF/CNPJ completo e são diferentes, não são o mesmo favorecido
    if (
      inputDocDigits.length >= 11 &&
      recDocDigits.length >= 11 &&
      inputDocDigits !== recDocDigits
    ) {
      continue;
    }

    let supplierMatchReason: 'id_contato' | 'cpf_cnpj' | 'nome' | null = null;
    let supplierScore = 0;

    if (
      inputIdContato &&
      /^\d+$/.test(inputIdContato) &&
      recIdContato &&
      recIdContato === inputIdContato
    ) {
      supplierMatchReason = 'id_contato';
      supplierScore = 50;
    } else if (
      inputDocDigits.length >= 11 &&
      recDocDigits.length >= 11 &&
      inputDocDigits === recDocDigits
    ) {
      supplierMatchReason = 'cpf_cnpj';
      supplierScore = 45;
    } else {
      const recNameNorm = normalizeKey(item.fornecedor);
      if (inputNameNorm && recNameNorm) {
        if (inputNameNorm === recNameNorm) {
          supplierMatchReason = 'nome';
          supplierScore = 35;
        } else if (
          Math.min(inputNameNorm.length, recNameNorm.length) >= 4 &&
          (inputNameNorm.includes(recNameNorm) || recNameNorm.includes(inputNameNorm))
        ) {
          supplierMatchReason = 'nome';
          supplierScore = 26;
        } else if (inputCoreTokens.length > 0) {
          const recCoreTokens = normalizeSupplierCoreTokens(item.fornecedor);
          if (recCoreTokens.length > 0) {
            const recSet = new Set(recCoreTokens);
            const common = inputCoreTokens.filter((t) => recSet.has(t));
            const minLen = Math.min(inputCoreTokens.length, recCoreTokens.length);
            const overlap = common.length / Math.max(1, minLen);
            if (
              (minLen >= 2 && overlap >= 0.65) ||
              (minLen === 1 && common.length === 1 && common[0].length >= 4)
            ) {
              supplierMatchReason = 'nome';
              supplierScore = 22;
            }
          }
        }
      }
    }

    if (!supplierMatchReason) continue;

    // ---------------------------------------------------------
    // 2) Critério Data Próxima (± 10 dias)
    // ---------------------------------------------------------
    const recDateUtc = parseIsoDateUtcMs(recDueIso);
    if (recDateUtc === null) continue;
    const signedDaysDiff = Math.round((formDateUtc - recDateUtc) / 86400000);
    const daysDiff = Math.abs(signedDaysDiff);
    if (daysDiff > SIMILAR_DATE_TOLERANCE_DAYS) continue;

    // ---------------------------------------------------------
    // 3) Critério Valor Parecido (± 15% ou ≤ R$ 25,00)
    // ---------------------------------------------------------
    const recValueCandidates: number[] = [];
    if (typeof item.ultimoValor === 'number' && item.ultimoValor > 0) {
      recValueCandidates.push(item.ultimoValor);
    }
    const rawGross = item.ultimaDespesaRaw?.valorTotalNf;
    if (
      typeof rawGross === 'number' &&
      rawGross > 0 &&
      !recValueCandidates.some((v) => Math.abs(v - rawGross) < 0.005)
    ) {
      recValueCandidates.push(rawGross);
    }
    if (recValueCandidates.length === 0) continue;

    let bestValPair: { diffAbs: number; diffPct: number; recVal: number } | null = null;
    for (const fVal of formValues) {
      for (const rVal of recValueCandidates) {
        const diffAbs = Math.abs(fVal - rVal);
        const diffPct = diffAbs / Math.max(fVal, rVal, 0.01);
        const withinTolerance =
          diffPct <= SIMILAR_VALUE_TOLERANCE_PCT || diffAbs <= SIMILAR_VALUE_TOLERANCE_ABS;
        if (!withinTolerance) continue;

        if (
          !bestValPair ||
          diffPct < bestValPair.diffPct ||
          (diffPct === bestValPair.diffPct && diffAbs < bestValPair.diffAbs)
        ) {
          bestValPair = { diffAbs, diffPct, recVal: rVal };
        }
      }
    }

    if (!bestValPair) continue;

    // ---------------------------------------------------------
    // Pontuação composta para ordenar a melhor candidata primeiro
    // ---------------------------------------------------------
    const sameConta =
      !!inputConta &&
      !!item.contaContabil &&
      item.contaContabil.trim() === inputConta;
    const sameMatricula =
      !!inputMat &&
      !!item.consumoMatricula &&
      normalizeKey(item.consumoMatricula) === inputMat;

    const dateScore = (SIMILAR_DATE_TOLERANCE_DAYS - daysDiff) * 5;
    const valueScore =
      Math.max(0, 1 - bestValPair.diffPct / SIMILAR_VALUE_TOLERANCE_PCT) * 50 +
      (bestValPair.diffAbs < 0.01 ? 15 : 0);
    const totalScore =
      supplierScore +
      dateScore +
      valueScore +
      (sameConta ? 25 : 0) +
      (sameMatricula ? 30 : 0);

    const candidateMatch: SimilarRecurrentMatch = {
      item,
      occurrenceKey,
      competencia: recComp,
      targetDueDateIso: recDueIso,
      score: Math.round(totalScore * 100) / 100,
      daysDiff,
      signedDaysDiff,
      valueDiffAbs: Math.round(bestValPair.diffAbs * 100) / 100,
      valueDiffPct: bestValPair.diffPct,
      matchedAgainstValor: bestValPair.recVal,
      supplierMatchReason,
      sameConta,
      sameMatricula,
    };

    const existing = bestByOccurrenceKey.get(occurrenceKey);
    if (!existing || candidateMatch.score > existing.score) {
      bestByOccurrenceKey.set(occurrenceKey, candidateMatch);
    }
  }

  return Array.from(bestByOccurrenceKey.values()).sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.valueDiffAbs !== b.valueDiffAbs) return a.valueDiffAbs - b.valueDiffAbs;
    return a.daysDiff - b.daysDiff;
  });
}



