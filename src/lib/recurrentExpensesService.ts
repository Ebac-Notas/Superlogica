import { DespesaItem, DespesaRecorrentePendente, CondominioItem, TipoRecorrencia } from '../types';
import { normalizeSearchText } from './stringUtils';
import { normalizeUnidadeConsumo, isValidAnalyticalAccountCode } from './superlogica';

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

export interface LaunchedRecurrentRecord {
  key: string;
  idCondominio: string;
  fornecedor: string;
  competencia: string;
  launchedAt: string;
  createdDespesaId?: string;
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
  try {
    const raw = localStorage.getItem(LAUNCHED_RECURRENT_STORAGE_KEY);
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
      localStorage.setItem(LAUNCHED_RECURRENT_STORAGE_KEY, JSON.stringify(cleaned));
    }
    return cleaned;
  } catch {
    return {};
  }
}

/**
 * Registra baixa APENAS para a chave exata da ocorrência lançada com sucesso.
 */
export function markRecurrentOccurrenceLaunched(record: {
  key: string;
  idCondominio: string;
  fornecedor: string;
  competencia: string;
  createdDespesaId?: string;
}): void {
  const cleanKey = (record.key || '').trim();
  const cleanCond = String(record.idCondominio || '').trim();
  const cleanComp = String(record.competencia || '').trim();
  // Proteção rigorosa: nunca salvar chave vazia, genérica ou sem competência
  if (!cleanKey || !cleanKey.startsWith('v1::') || !cleanCond || !/^\d{4}-\d{2}$/.test(cleanComp)) {
    return;
  }

  try {
    const map = getLaunchedRecurrentMap();
    map[cleanKey] = {
      key: cleanKey,
      idCondominio: cleanCond,
      fornecedor: (record.fornecedor || '').trim(),
      competencia: cleanComp,
      launchedAt: new Date().toISOString(),
      createdDespesaId: record.createdDespesaId ? String(record.createdDespesaId) : undefined,
    };
    localStorage.setItem(LAUNCHED_RECURRENT_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Desfaz a baixa de UMA única ocorrência específica (caso o usuário exclua o lançamento na Superlógica).
 */
export function unmarkRecurrentOccurrence(key: string): void {
  const cleanKey = (key || '').trim();
  if (!cleanKey) return;
  try {
    const map = getLaunchedRecurrentMap();
    if (map[cleanKey]) {
      delete map[cleanKey];
      localStorage.setItem(LAUNCHED_RECURRENT_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // ignore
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
  const raw = despesa.raw || {};
  const rawApro = raw.apropriacao ?? raw.APROPRIACAO;
  const rawAproArr: any[] = Array.isArray(rawApro)
    ? rawApro
    : rawApro && typeof rawApro === 'object'
      ? Object.values(rawApro)
      : [];
  const primaryRawApro =
    rawAproArr.find((a) => a && String(a.fl_especial_apro ?? a.FL_ESPECIAL_APRO ?? '0') !== '1') ||
    rawAproArr[0];

  const candidates = [
    nonSpecialApro?.complemento,
    despesa.apropriacoes?.[0]?.complemento,
    primaryRawApro?.st_complemento_apro,
    primaryRawApro?.ST_COMPLEMENTO_APRO,
    raw.st_complemento_apro,
    raw.ST_COMPLEMENTO_APRO,
    raw.st_complemento_des,
    raw.ST_COMPLEMENTO_DES,
    raw.st_complemento_pdes,
    raw.ST_COMPLEMENTO_PDES,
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

  const targetComp =
    params.targetCompetencia && /^\d{4}-\d{2}$/.test(params.targetCompetencia)
      ? params.targetCompetencia
      : params.targetDateIso?.slice(0, 7) || getCompetenciaString(new Date());
  const prevComp = getPreviousCompetencia(targetComp);
  const targetConta = isValidAnalyticalAccountCode(params.contaContabil)
    ? params.contaContabil!.trim()
    : '';
  const targetMat = normalizeKey(params.consumoMatricula || '');

  const candidates = despesasPool.filter((d) => {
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

    // Excluir lançamentos do próprio mês-alvo ou futuros (queremos o último lançamento anterior)
    const dDate = (d.vencimento || d.dataDespesa || '').trim();
    if (dDate && dDate.slice(0, 7) >= targetComp) return false;
    return true;
  });

  if (candidates.length === 0) return undefined;

  const scoreCandidate = (d: DespesaItem): number => {
    let score = 0;
    const dDate = (d.vencimento || d.dataDespesa || '').trim();
    const dComp = dDate.slice(0, 7);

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

    // Match exato de matrícula de consumo (essencial quando o mesmo fornecedor tem várias contas de água/energia)
    if (targetMat) {
      const dMat = normalizeKey(d.consumoMatricula || '');
      if (dMat && dMat === targetMat) score += 80;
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
    if (extractRealComplementFromDespesa(d)) {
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


