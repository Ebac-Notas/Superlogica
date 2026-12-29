import {
  CondominioItem,
  ContaAnalitica,
  DespesaItem,
  DespesaRecorrentePendente,
} from '../types';
import {
  fetchDespesas,
  fetchDespesasRecorrentesNaoLancadas,
  isValidAnalyticalAccountCode,
} from './superlogica';
import {
  calculateSuggestedDueDate,
  extractRealComplementFromDespesa,
  formatCompetenciaLabel,
  getCompetenciaString,
  getLaunchedRecurrentMap,
  isRecurrentOccurrenceLaunched,
} from './recurrentExpensesService';
import { normalizeSearchText } from './stringUtils';

export type PrevisaoOrigem =
  | 'recorrente_oficial'
  | 'consumo_historico'
  | 'manual';

export type PrevisaoCriterio =
  | 'ultimo_valor_fixa'
  | 'media_3_meses'
  | 'valor_recorrencia'
  | 'manual';

export type OpcionalMotivo =
  | 'historico_curto'
  | 'recorrencia_sem_uso_3m';

export interface DespesaMesAtualLancada {
  id: string;
  idDespesa?: string;
  idParcela?: string;
  fornecedor: string;
  contaContabil: string;
  descricaoConta: string;
  complemento: string;
  numeroDocumento: string;
  vencimento: string; // YYYY-MM-DD
  dataLiquidacao?: string; // YYYY-MM-DD
  valor: number;
  liquidada: boolean;
  vencida: boolean;
  numParcela?: string;
  consumoMatricula?: string;
  isRetencao?: boolean;
}

export interface DespesaMesAtualPrevista {
  id: string;
  fornecedor: string;
  idContato?: string;
  cpfCnpj?: string;
  contaContabil: string;
  descricaoConta: string;
  complemento: string;
  consumoMatricula?: string;
  dataPrevista: string; // YYYY-MM-DD
  valorEstimado: number;
  origem: PrevisaoOrigem;
  tipoNatureza: 'fixa' | 'variavel' | 'manual';
  criterio: PrevisaoCriterio;
  criterioLabel: string;
  mesesBaseCount: number; // 0..3
  valoresHistoricos: Array<{ competencia: string; valor: number }>;
  motivoOpcional?: OpcionalMotivo;
}

export interface DespesasMesAtualReport {
  idCondominio: string;
  condominioNome: string;
  competencia: string; // YYYY-MM
  competenciaLabel: string;
  mesesHistoricoAnalisados: string[]; // [M-3, M-2, M-1]
  mesesComDadosHistorico: string[]; // subset of mesesHistoricoAnalisados that actually have expenses
  historyMonthsAvailable: number; // 0..3
  isCondominioNovo: boolean; // true when < 3 months of history
  generatedAtIso: string;
  pagas: DespesaMesAtualLancada[];
  aPagarLancadas: DespesaMesAtualLancada[];
  previstas: DespesaMesAtualPrevista[];
  opcionaisDisponiveis: DespesaMesAtualPrevista[];
  totalPagas: number;
  totalAPagarLancadas: number;
  totalPrevistas: number;
  totalRestanteAPagar: number; // aPagarLancadas + previstas
  totalProjetadoMes: number; // pagas + aPagarLancadas + previstas
  error?: string;
}

function roundMoney(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function normKey(s: string | undefined): string {
  if (!s) return '';
  return normalizeSearchText(s).replace(/\s+/g, ' ').trim();
}

function getTodayLocalIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function shiftCompetencia(competencia: string, deltaMonths: number): string {
  const [y, m] = competencia.split('-').map(Number);
  const dt = new Date(y, m - 1 + deltaMonths, 1);
  return getCompetenciaString(dt);
}

function getMonthBounds(competencia: string): { startIso: string; endIso: string } {
  const [y, m] = competencia.split('-').map(Number);
  const lastDay = new Date(y, m, 0).getDate();
  return {
    startIso: `${competencia}-01`,
    endIso: `${competencia}-${String(lastDay).padStart(2, '0')}`,
  };
}

function isCancelledExpense(d: DespesaItem): boolean {
  const raw = d.raw || {};
  const statusFlag = String(raw.fl_status_pdes ?? raw.FL_STATUS_PDES ?? '').trim();
  const cancelFlag = String(raw.fl_cancelada_pdes ?? raw.FL_CANCELADA_PDES ?? '').trim();
  return statusFlag === '2' || cancelFlag === '1';
}

function extractSupplierIdentity(d: {
  idContato?: string;
  cpfCnpjFornecedor?: string;
  fornecedor?: string;
  raw?: any;
}): { idContato: string; cpfCnpjDigits: string; nomeNorm: string } {
  const raw = d.raw || {};
  const idContato = String(
    d.idContato || raw.id_contato_con || raw.id_favorecido_con || ''
  ).trim();
  const cpfCnpjDigits = String(
    d.cpfCnpjFornecedor ||
      raw.st_cpf_con ||
      raw.st_cnpj_con ||
      raw.st_cpfcnpjrecebedor_con ||
      ''
  ).replace(/\D/g, '');
  const nomeNorm = normKey(d.fornecedor);
  return { idContato, cpfCnpjDigits, nomeNorm };
}

function suppliersMatch(
  a: { idContato: string; cpfCnpjDigits: string; nomeNorm: string },
  b: { idContato: string; cpfCnpjDigits: string; nomeNorm: string }
): boolean {
  if (a.cpfCnpjDigits.length >= 11 && b.cpfCnpjDigits.length >= 11) {
    return a.cpfCnpjDigits === b.cpfCnpjDigits;
  }
  if (
    a.idContato &&
    b.idContato &&
    /^\d+$/.test(a.idContato) &&
    /^\d+$/.test(b.idContato) &&
    a.idContato === b.idContato
  ) {
    return true;
  }
  if (a.nomeNorm && b.nomeNorm) {
    if (a.nomeNorm === b.nomeNorm) return true;
    if (
      Math.min(a.nomeNorm.length, b.nomeNorm.length) >= 4 &&
      (a.nomeNorm.includes(b.nomeNorm) || b.nomeNorm.includes(a.nomeNorm))
    ) {
      return true;
    }
  }
  return false;
}

function buildSupplierKey(id: {
  idContato: string;
  cpfCnpjDigits: string;
  nomeNorm: string;
}): string {
  if (id.cpfCnpjDigits.length >= 11) return `doc:${id.cpfCnpjDigits}`;
  if (id.idContato && /^\d+$/.test(id.idContato)) return `cid:${id.idContato}`;
  return `name:${id.nomeNorm}`;
}

function getEffectiveExpenseValue(d: DespesaItem): number {
  const val = Number(d.valor ?? 0);
  if (Number.isFinite(val) && val > 0) return roundMoney(val);
  const orig = Number(d.valorOriginal ?? 0);
  return Number.isFinite(orig) && orig > 0 ? roundMoney(orig) : 0;
}

function isCompletedInstallment(d: DespesaItem): boolean {
  const total = Number(d.totalParcelas || 0);
  const atual = Number(d.parcelaAtual || 0);
  if (total > 1 && atual >= total) return true;
  if (d.numParcela) {
    const m = String(d.numParcela).match(/(\d+)\s*(?:\/|de)\s*(\d+)/i);
    if (m) {
      const a = parseInt(m[1], 10);
      const t = parseInt(m[2], 10);
      if (t > 1 && a >= t) return true;
    }
  }
  return false;
}

function isFixedRecurrenceItem(d: DespesaItem): boolean {
  const fl = String(d.flRecorrente ?? d.raw?.fl_recorrente_des ?? d.raw?.FL_RECORRENTE_DES ?? '').trim();
  return d.recorrente === 'recorrente_fixa' || fl === '1';
}

function isVariableRecurrenceItem(d: DespesaItem): boolean {
  const fl = String(d.flRecorrente ?? d.raw?.fl_recorrente_des ?? d.raw?.FL_RECORRENTE_DES ?? '').trim();
  return d.recorrente === 'recorrente_variavel' || fl === '2';
}

function isRetencaoText(text?: string): boolean {
  if (!text) return false;
  const norm = normKey(text);
  return norm.includes('retencao') || norm.includes('retencoes');
}

function isRetencaoDespesaItem(d: DespesaItem, descConta: string): boolean {
  const raw = d.raw || {};
  const hasOrigin = Boolean(
    d.idOrigemRetencao || raw.id_rv2_origem_des || raw.id_origemretencao_des
  );
  if (hasOrigin) return true;
  if (isRetencaoText(descConta)) return true;
  return false;
}

function isEbacSupplier(fornecedor?: string): boolean {
  if (!fornecedor) return false;
  return normKey(fornecedor).includes('ebac');
}

function resolveRetencaoDisplayLabel(item: {
  descricaoConta?: string;
  complemento?: string;
  contaContabil?: string;
}): string {
  const desc = (item.descricaoConta || '').trim();
  if (desc && !/^\d+$/.test(desc)) return desc;
  const comp = (item.complemento || '').trim();
  if (isRetencaoText(comp)) {
    const firstPart = comp.split(/[·•|-]/)[0]?.trim();
    if (firstPart) return firstPart;
  }
  return item.contaContabil ? `Retenção (Conta ${item.contaContabil})` : 'Retenção';
}

function consolidateLancadasForReport(
  items: DespesaMesAtualLancada[]
): DespesaMesAtualLancada[] {
  const regular: DespesaMesAtualLancada[] = [];
  const retencaoGroups = new Map<string, DespesaMesAtualLancada[]>();
  const ebacItems: DespesaMesAtualLancada[] = [];

  for (const item of items) {
    const isRet = Boolean(item.isRetencao || isRetencaoText(item.descricaoConta));
    if (isRet) {
      const label = resolveRetencaoDisplayLabel(item);
      const key = `ret::${normKey(item.fornecedor)}:::${normKey(label)}`;
      const bucket = retencaoGroups.get(key);
      if (bucket) bucket.push(item);
      else retencaoGroups.set(key, [item]);
      continue;
    }

    if (isEbacSupplier(item.fornecedor)) {
      ebacItems.push(item);
      continue;
    }

    regular.push(item);
  }

  // Retenções: sempre agrupadas por tipo de retenção e sem a descrição individual da NF recolhida
  retencaoGroups.forEach((group, key) => {
    const first = group[0];
    const label = resolveRetencaoDisplayLabel(first);
    const totalValor = roundMoney(group.reduce((acc, g) => acc + g.valor, 0));
    const vencimentos = group.map((g) => g.vencimento).filter(Boolean).sort();
    const liquidacoes = group
      .map((g) => g.dataLiquidacao)
      .filter((v): v is string => Boolean(v))
      .sort();

    regular.push({
      id: group.length === 1 ? first.id : `grp_${key}`,
      fornecedor: first.fornecedor,
      contaContabil: first.contaContabil,
      descricaoConta: label,
      complemento: '',
      numeroDocumento: '',
      vencimento: vencimentos[0] || first.vencimento,
      dataLiquidacao:
        liquidacoes.length > 0 ? liquidacoes[liquidacoes.length - 1] : first.dataLiquidacao,
      valor: totalValor,
      liquidada: group.every((g) => g.liquidada),
      vencida: group.some((g) => g.vencida),
      numParcela: undefined,
      consumoMatricula: undefined,
      isRetencao: true,
    });
  });

  // Exceção EBAC: agrupar todos os lançamentos da EBAC do bloco em um único lançamento
  if (ebacItems.length === 1) {
    regular.push(ebacItems[0]);
  } else if (ebacItems.length > 1) {
    const first = ebacItems[0];
    const totalValor = roundMoney(ebacItems.reduce((acc, g) => acc + g.valor, 0));
    const vencimentos = ebacItems.map((g) => g.vencimento).filter(Boolean).sort();
    const liquidacoes = ebacItems
      .map((g) => g.dataLiquidacao)
      .filter((v): v is string => Boolean(v))
      .sort();

    const uniqueCats = Array.from(
      new Set(
        ebacItems
          .map((g) => (g.descricaoConta || '').trim())
          .filter((c) => c && !/^\d+$/.test(c))
      )
    );
    const consolidatedDesc =
      uniqueCats.length === 1
        ? uniqueCats[0]
        : uniqueCats.length > 1 && uniqueCats.length <= 3
          ? uniqueCats.join(' · ')
          : `Lançamentos agrupados (${ebacItems.length} itens)`;

    regular.push({
      id: `grp_ebac_${first.liquidada ? 'pagas' : 'apagar'}`,
      fornecedor: first.fornecedor,
      contaContabil: uniqueCats.length === 1 ? first.contaContabil : '',
      descricaoConta: consolidatedDesc,
      complemento: '',
      numeroDocumento: '',
      vencimento: vencimentos[0] || first.vencimento,
      dataLiquidacao:
        liquidacoes.length > 0 ? liquidacoes[liquidacoes.length - 1] : first.dataLiquidacao,
      valor: totalValor,
      liquidada: ebacItems.every((g) => g.liquidada),
      vencida: ebacItems.some((g) => g.vencida),
      numParcela: undefined,
      consumoMatricula: undefined,
    });
  }

  return regular;
}

function consolidatePrevistasForReport(
  items: DespesaMesAtualPrevista[]
): DespesaMesAtualPrevista[] {
  const regular: DespesaMesAtualPrevista[] = [];
  const retencaoGroups = new Map<string, DespesaMesAtualPrevista[]>();
  const ebacItems: DespesaMesAtualPrevista[] = [];

  for (const item of items) {
    if (isRetencaoText(item.descricaoConta)) {
      const label = resolveRetencaoDisplayLabel(item);
      const key = `ret::${normKey(item.fornecedor)}:::${normKey(label)}`;
      const bucket = retencaoGroups.get(key);
      if (bucket) bucket.push(item);
      else retencaoGroups.set(key, [item]);
      continue;
    }

    if (isEbacSupplier(item.fornecedor)) {
      ebacItems.push(item);
      continue;
    }

    regular.push(item);
  }

  retencaoGroups.forEach((group, key) => {
    const first = group[0];
    const label = resolveRetencaoDisplayLabel(first);
    const totalValor = roundMoney(group.reduce((acc, g) => acc + g.valorEstimado, 0));
    const datas = group.map((g) => g.dataPrevista).filter(Boolean).sort();

    regular.push({
      ...first,
      id: group.length === 1 ? first.id : `grp_prev_${key}`,
      descricaoConta: label,
      complemento: '',
      consumoMatricula: undefined,
      dataPrevista: datas[0] || first.dataPrevista,
      valorEstimado: totalValor,
      valoresHistoricos: group.length === 1 ? first.valoresHistoricos : [],
    });
  });

  if (ebacItems.length === 1) {
    regular.push(ebacItems[0]);
  } else if (ebacItems.length > 1) {
    const first = ebacItems[0];
    const totalValor = roundMoney(ebacItems.reduce((acc, g) => acc + g.valorEstimado, 0));
    const datas = ebacItems.map((g) => g.dataPrevista).filter(Boolean).sort();
    const uniqueCats = Array.from(
      new Set(
        ebacItems
          .map((g) => (g.descricaoConta || '').trim())
          .filter((c) => c && !/^\d+$/.test(c))
      )
    );
    const consolidatedDesc =
      uniqueCats.length === 1
        ? uniqueCats[0]
        : uniqueCats.length > 1 && uniqueCats.length <= 3
          ? uniqueCats.join(' · ')
          : `Lançamentos agrupados (${ebacItems.length} itens)`;

    regular.push({
      ...first,
      id: `grp_prev_ebac_${first.motivoOpcional || 'ativa'}`,
      contaContabil: uniqueCats.length === 1 ? first.contaContabil : '',
      descricaoConta: consolidatedDesc,
      complemento: '',
      consumoMatricula: undefined,
      dataPrevista: datas[0] || first.dataPrevista,
      valorEstimado: totalValor,
      valoresHistoricos: [],
    });
  }

  return regular;
}

/**
 * Texto oficial de aviso exibido ao final da página, do PDF e do Excel.
 */
export function buildEstimativaDisclaimerText(report: {
  isCondominioNovo: boolean;
  historyMonthsAvailable: number;
}): string {
  const baseText =
    'Aviso sobre valores previstos: As despesas listadas na seção "Previstas até o fim do mês" representam projeções elaboradas a partir das recorrências ativas e da média de consumo dos últimos 3 meses do condomínio (utilizando o último valor para despesas de valor fixo e a média dos últimos 3 meses para despesas variáveis ainda não recebidas). Os valores sugeridos são uma estimativa para apoio ao planejamento financeiro e podem sofrer alterações conforme o recebimento e a conferência das faturas definitivas.';

  if (report.isCondominioNovo) {
    const mesesTxt =
      report.historyMonthsAvailable === 0
        ? 'nenhum mês anterior completo'
        : report.historyMonthsAvailable === 1
          ? 'apenas 1 mês anterior'
          : `apenas ${report.historyMonthsAvailable} meses anteriores`;
    return `${baseText} Observação: este condomínio possui base histórica inferior a 3 meses (${mesesTxt} com lançamentos), razão pela qual a análise automática priorizou apenas recorrências oficiais cadastradas para evitar falsos positivos.`;
  }

  return baseText;
}

/**
 * Gera o relatório completo "Despesas Mês Atual" a partir de dados reais da API Superlógica.
 */
export async function generateDespesasMesAtualReport(
  accessToken: string,
  params: {
    idCondominio: string;
    condominioNome: string;
    competencia: string; // YYYY-MM
    condominiosList?: CondominioItem[];
    contas?: ContaAnalitica[];
  }
): Promise<DespesasMesAtualReport> {
  const condId = String(params.idCondominio || '').trim();
  const condNome = params.condominioNome || `Condomínio #${condId}`;
  const competencia =
    params.competencia && /^\d{4}-\d{2}$/.test(params.competencia)
      ? params.competencia
      : getCompetenciaString(new Date());

  const prevMonths = [
    shiftCompetencia(competencia, -3),
    shiftCompetencia(competencia, -2),
    shiftCompetencia(competencia, -1),
  ];

  const startHistoryIso = getMonthBounds(prevMonths[0]).startIso;
  const { startIso: targetStartIso, endIso: targetEndIso } = getMonthBounds(competencia);

  const contasMap = new Map<string, ContaAnalitica>();
  (params.contas || []).forEach((c) => {
    if (c?.codigo) contasMap.set(c.codigo, c);
  });

  // Consultas reais em paralelo na API da Superlógica:
  // 1) Por vencimento (M-3..M): base para histórico, Bloco 2 (A Pagar) e deduplicação do Bloco 3 (Previstas)
  // 2) Por liquidação (M): base do Bloco 1 (Pagas no Mês), alinhada ao regime de caixa do Demonstrativo Acumulado
  // 3) Recorrentes não lançadas (M): base para previsões oficiais
  const [despesasRes, pagasLiquidadasRes, recorrentesRes] = await Promise.all([
    fetchDespesas(accessToken, condId, {
      dtInicio: startHistoryIso,
      dtFim: targetEndIso,
      comStatus: 'todas',
      filtrarpor: 'vencimento',
      fetchAllPages: true,
      forceRefresh: true,
    }),
    fetchDespesas(accessToken, condId, {
      dtInicio: targetStartIso,
      dtFim: targetEndIso,
      comStatus: 'liquidadas',
      filtrarpor: 'liquidacao',
      fetchAllPages: true,
      forceRefresh: true,
    }),
    fetchDespesasRecorrentesNaoLancadas(accessToken, {
      idCondominio: condId,
      dtInicio: targetStartIso,
      dtFim: targetEndIso,
      condominiosList: params.condominiosList || [{ id: condId, nome: condNome }],
      contasMap,
    }),
  ]);

  if (
    despesasRes.error &&
    (!despesasRes.despesas || despesasRes.despesas.length === 0) &&
    (!pagasLiquidadasRes.despesas || pagasLiquidadasRes.despesas.length === 0)
  ) {
    return {
      idCondominio: condId,
      condominioNome: condNome,
      competencia,
      competenciaLabel: formatCompetenciaLabel(competencia),
      mesesHistoricoAnalisados: prevMonths,
      mesesComDadosHistorico: [],
      historyMonthsAvailable: 0,
      isCondominioNovo: true,
      generatedAtIso: new Date().toISOString(),
      pagas: [],
      aPagarLancadas: [],
      previstas: [],
      opcionaisDisponiveis: [],
      totalPagas: 0,
      totalAPagarLancadas: 0,
      totalPrevistas: 0,
      totalRestanteAPagar: 0,
      totalProjetadoMes: 0,
      error: despesasRes.error,
    };
  }

  const allDespesas = (despesasRes.despesas || []).filter(
    (d) => d && String(d.idCondominio) === condId && !isCancelledExpense(d)
  );

  const todayIso = getTodayLocalIso();
  const prevMonthsSet = new Set(prevMonths);

  const currentMonthRaw: DespesaItem[] = [];
  const historyRaw: DespesaItem[] = [];
  const monthsWithDataSet = new Set<string>();

  for (const d of allDespesas) {
    const dueIso = String(d.vencimento || d.dataDespesa || '').trim().slice(0, 10);
    const comp = dueIso.slice(0, 7);
    if (comp === competencia) {
      currentMonthRaw.push(d);
    } else if (prevMonthsSet.has(comp)) {
      historyRaw.push(d);
      monthsWithDataSet.add(comp);
    }
  }

  const mesesComDadosHistorico = prevMonths.filter((m) => monthsWithDataSet.has(m));
  const historyMonthsAvailable = mesesComDadosHistorico.length;
  const isCondominioNovo = historyMonthsAvailable < 3;

  // Mapear Bloco 1 (Pagas no Mês por data de pagamento/liquidação) e Bloco 2 (A Pagar Lançadas por vencimento)
  const mapToLancada = (d: DespesaItem): DespesaMesAtualLancada => {
    const conta = isValidAnalyticalAccountCode(d.contaContabil) ? d.contaContabil.trim() : '';
    const descConta =
      (d.descricaoConta && !/^\d+$/.test(d.descricaoConta.trim())
        ? d.descricaoConta.trim()
        : contasMap.get(conta)?.nome || '') || '';
    const compl = extractRealComplementFromDespesa(d, descConta ? [descConta] : undefined);
    const dueIso = String(d.vencimento || d.dataDespesa || '').trim().slice(0, 10);
    const liqIso = d.dataLiquidacao ? String(d.dataLiquidacao).trim().slice(0, 10) : undefined;
    const isPaid = Boolean(d.liquidada || liqIso);

    return {
      id: String(d.id || d.idParcela || d.idDespesa || `${dueIso}_${d.fornecedor}`),
      idDespesa: d.idDespesa,
      idParcela: d.idParcela,
      fornecedor: (d.fornecedor || 'Fornecedor').trim(),
      contaContabil: conta,
      descricaoConta: descConta,
      complemento: compl,
      numeroDocumento: (d.numeroDocumento || '').trim(),
      vencimento: dueIso,
      dataLiquidacao: liqIso,
      valor: getEffectiveExpenseValue(d),
      liquidada: isPaid,
      vencida: !isPaid && Boolean(dueIso && dueIso < todayIso),
      numParcela: d.numParcela,
      consumoMatricula: d.consumoMatricula,
      isRetencao: isRetencaoDespesaItem(d, descConta),
    };
  };

  const usePaidFallback =
    Boolean(pagasLiquidadasRes.error) &&
    (!pagasLiquidadasRes.despesas || pagasLiquidadasRes.despesas.length === 0);
  const paidSourceRaw = usePaidFallback ? allDespesas : pagasLiquidadasRes.despesas || [];

  const seenPaidKeys = new Set<string>();
  const pagasRaw: DespesaMesAtualLancada[] = [];

  for (const d of paidSourceRaw) {
    if (!d || String(d.idCondominio) !== condId || isCancelledExpense(d)) continue;
    const liqIso = d.dataLiquidacao ? String(d.dataLiquidacao).trim().slice(0, 10) : '';
    const isPaidInMonth = liqIso
      ? liqIso.slice(0, 7) === competencia
      : Boolean(d.liquidada) && !usePaidFallback;
    if (!isPaidInMonth) continue;

    const dedupKey = String(d.idParcela || d.idDespesa || d.id || '');
    if (dedupKey && seenPaidKeys.has(dedupKey)) continue;
    if (dedupKey) seenPaidKeys.add(dedupKey);

    pagasRaw.push(mapToLancada(d));
  }

  const aPagarLancadasRaw: DespesaMesAtualLancada[] = [];

  for (const d of currentMonthRaw) {
    const mapped = mapToLancada(d);
    if (!mapped.liquidada) {
      aPagarLancadasRaw.push(mapped);
    }
  }

  const pagas = consolidateLancadasForReport(pagasRaw);
  const aPagarLancadas = consolidateLancadasForReport(aPagarLancadasRaw);

  pagas.sort((a, b) =>
    (a.dataLiquidacao || a.vencimento).localeCompare(b.dataLiquidacao || b.vencimento) ||
    a.fornecedor.localeCompare(b.fornecedor)
  );
  aPagarLancadas.sort((a, b) =>
    a.vencimento.localeCompare(b.vencimento) ||
    a.fornecedor.localeCompare(b.fornecedor)
  );

  // =========================================================================
  // Agrupamento do histórico dos últimos 3 meses (M-3, M-2, M-1)
  // =========================================================================
  interface HistoricalGroup {
    groupKey: string;
    fornecedor: string;
    identity: { idContato: string; cpfCnpjDigits: string; nomeNorm: string };
    contaContabil: string;
    descricaoConta: string;
    complemento: string;
    consumoMatricula?: string;
    items: DespesaItem[];
    byMonth: Map<string, DespesaItem[]>;
    monthsPresent: number;
    valoresHistoricos: Array<{ competencia: string; valor: number }>;
    media3Meses: number;
    ultimoValor: number;
    diaHabitual: number;
    isFixedLike: boolean;
    hasExplicitRecurrence: boolean;
    allCompletedInstallments: boolean;
  }

  const historyGroupsMap = new Map<string, DespesaItem[]>();
  for (const item of historyRaw) {
    const identity = extractSupplierIdentity(item);
    const supKey = buildSupplierKey(identity);
    const conta = isValidAnalyticalAccountCode(item.contaContabil) ? item.contaContabil.trim() : '';
    const mat = normKey(item.consumoMatricula);
    const gKey = `${supKey}:::${conta}:::${mat}`;
    const list = historyGroupsMap.get(gKey);
    if (list) list.push(item);
    else historyGroupsMap.set(gKey, [item]);
  }

  const historicalGroups: HistoricalGroup[] = [];

  historyGroupsMap.forEach((items, groupKey) => {
    const sortedItems = [...items].sort((a, b) =>
      String(b.vencimento || b.dataDespesa || '').localeCompare(
        String(a.vencimento || a.dataDespesa || '')
      )
    );
    const latest = sortedItems[0];
    const identity = extractSupplierIdentity(latest);
    const conta = isValidAnalyticalAccountCode(latest.contaContabil)
      ? latest.contaContabil.trim()
      : '';
    const descConta =
      (latest.descricaoConta && !/^\d+$/.test(latest.descricaoConta.trim())
        ? latest.descricaoConta.trim()
        : contasMap.get(conta)?.nome || '') || '';

    let complemento = '';
    for (const it of sortedItems) {
      const c = extractRealComplementFromDespesa(it, descConta ? [descConta] : undefined);
      if (c) {
        complemento = c;
        break;
      }
    }

    const byMonth = new Map<string, DespesaItem[]>();
    for (const it of sortedItems) {
      const comp = String(it.vencimento || it.dataDespesa || '').slice(0, 7);
      if (!prevMonthsSet.has(comp)) continue;
      const arr = byMonth.get(comp);
      if (arr) arr.push(it);
      else byMonth.set(comp, [it]);
    }

    const valoresHistoricos: Array<{ competencia: string; valor: number }> = [];
    for (const comp of prevMonths) {
      const mItems = byMonth.get(comp);
      if (!mItems || mItems.length === 0) continue;
      // Se houve mais de 1 lançamento na mesma competência para o mesmo grupo, soma o compromisso mensal
      const sumMonth = roundMoney(
        mItems.reduce((acc, it) => acc + getEffectiveExpenseValue(it), 0)
      );
      if (sumMonth > 0) {
        valoresHistoricos.push({ competencia: comp, valor: sumMonth });
      }
    }

    if (valoresHistoricos.length === 0) return;

    const monthsPresent = valoresHistoricos.length;
    const ultimoValor = valoresHistoricos[valoresHistoricos.length - 1].valor;
    const media3Meses = roundMoney(
      valoresHistoricos.reduce((acc, v) => acc + v.valor, 0) / monthsPresent
    );

    // Dia habitual de vencimento (mais recente válido)
    let diaHabitual = 10;
    const latestDue = String(latest.vencimento || latest.dataDespesa || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(latestDue)) {
      const parsedDay = parseInt(latestDue.split('-')[2], 10);
      if (parsedDay >= 1 && parsedDay <= 31) diaHabitual = parsedDay;
    }

    // Verifica se tem característica fixa (flag explícita fixa ou valores estáveis ≤ 0.5% entre meses)
    const explicitFixed = sortedItems.some((it) => isFixedRecurrenceItem(it));
    const explicitVar = sortedItems.some((it) => isVariableRecurrenceItem(it));
    const stableValues =
      monthsPresent >= 2 &&
      valoresHistoricos.every(
        (v) => Math.abs(v.valor - ultimoValor) / Math.max(ultimoValor, 1) <= 0.005
      );
    const isFixedLike = explicitFixed || (!explicitVar && stableValues);
    const hasExplicitRecurrence = explicitFixed || explicitVar;

    // Se o lançamento mais recente foi a última parcela de um parcelamento (ex: 3/3), não deve ser previsto novamente
    const latestMonthItems = byMonth.get(valoresHistoricos[valoresHistoricos.length - 1].competencia) || [];
    const allCompletedInstallments =
      latestMonthItems.length > 0 && latestMonthItems.every((it) => isCompletedInstallment(it));

    historicalGroups.push({
      groupKey,
      fornecedor: (latest.fornecedor || 'Fornecedor').trim(),
      identity,
      contaContabil: conta,
      descricaoConta: descConta,
      complemento,
      consumoMatricula: latest.consumoMatricula,
      items: sortedItems,
      byMonth,
      monthsPresent,
      valoresHistoricos,
      media3Meses,
      ultimoValor,
      diaHabitual,
      isFixedLike,
      hasExplicitRecurrence,
      allCompletedInstallments,
    });
  });

  // =========================================================================
  // Controle 1-para-1 de despesas já lançadas em M (para deduplicação estrita)
  // =========================================================================
  const consumedCurrentMonthIndices = new Set<number>();

  const consumeMatchingCurrentExpense = (candidate: {
    identity: { idContato: string; cpfCnpjDigits: string; nomeNorm: string };
    contaContabil?: string;
    consumoMatricula?: string;
  }): boolean => {
    const candConta = isValidAnalyticalAccountCode(candidate.contaContabil)
      ? candidate.contaContabil!.trim()
      : '';
    const candMat = normKey(candidate.consumoMatricula);

    let bestIdx = -1;
    let bestScore = -1;

    currentMonthRaw.forEach((d, idx) => {
      if (consumedCurrentMonthIndices.has(idx)) return;
      const dId = extractSupplierIdentity(d);
      if (!suppliersMatch(candidate.identity, dId)) return;

      const dMat = normKey(d.consumoMatricula);
      // Se ambos têm matrícula preenchida e são diferentes, são contas distintas do mesmo fornecedor
      if (candMat && dMat && candMat !== dMat) return;

      const dConta = isValidAnalyticalAccountCode(d.contaContabil) ? d.contaContabil.trim() : '';
      let score = 10;
      if (candMat && dMat && candMat === dMat) score += 50;
      if (candConta && dConta && candConta === dConta) score += 30;
      else if (candConta && dConta && candConta !== dConta) {
        // Mesma empresa com contas analíticas distintas (ex: manutenção vs peça avulsa): não consome se forem contas diferentes
        return;
      }

      if (score > bestScore) {
        bestScore = score;
        bestIdx = idx;
      }
    });

    if (bestIdx >= 0) {
      consumedCurrentMonthIndices.add(bestIdx);
      return true;
    }
    return false;
  };

  // =========================================================================
  // Construção do Bloco 3 (Previstas) + Opcionais Disponíveis (inserção manual/curadoria)
  // =========================================================================
  const previstas: DespesaMesAtualPrevista[] = [];
  const opcionaisDisponiveis: DespesaMesAtualPrevista[] = [];
  const consumedHistoryGroupKeys = new Set<string>();
  const launchedMap = getLaunchedRecurrentMap();

  const findBestHistoryGroupForRecurrent = (
    rec: DespesaRecorrentePendente
  ): HistoricalGroup | undefined => {
    const recId = extractSupplierIdentity({
      idContato: rec.idContato,
      cpfCnpjFornecedor: rec.cpfCnpjFornecedor,
      fornecedor: rec.fornecedor,
      raw: rec.ultimaDespesaRaw?.raw,
    });
    const recConta = isValidAnalyticalAccountCode(rec.contaContabil)
      ? rec.contaContabil.trim()
      : '';
    const recMat = normKey(rec.consumoMatricula);

    let best: HistoricalGroup | undefined;
    let bestScore = -1;

    for (const grp of historicalGroups) {
      if (consumedHistoryGroupKeys.has(grp.groupKey)) continue;
      if (!suppliersMatch(recId, grp.identity)) continue;

      const grpMat = normKey(grp.consumoMatricula);
      if (recMat && grpMat && recMat !== grpMat) continue;

      let score = 10;
      if (recMat && grpMat && recMat === grpMat) score += 60;
      if (recConta && grp.contaContabil && recConta === grp.contaContabil) score += 40;
      else if (recConta && grp.contaContabil && recConta !== grp.contaContabil) {
        continue;
      }
      score += grp.monthsPresent * 5;

      if (score > bestScore) {
        bestScore = score;
        best = grp;
      }
    }
    return best;
  };

  // Passo A: Recorrentes oficiais da Superlógica para a competência M
  const officialPending = (recorrentesRes.items || []).filter(
    (rec) =>
      rec &&
      String(rec.idCondominio) === condId &&
      rec.status !== 'ja_lancada' &&
      !isRecurrentOccurrenceLaunched({ ...rec, competenciaMesAno: competencia }, launchedMap)
  );

  for (const rec of officialPending) {
    const recId = extractSupplierIdentity({
      idContato: rec.idContato,
      cpfCnpjFornecedor: rec.cpfCnpjFornecedor,
      fornecedor: rec.fornecedor,
      raw: rec.ultimaDespesaRaw?.raw,
    });
    const recConta = isValidAnalyticalAccountCode(rec.contaContabil)
      ? rec.contaContabil.trim()
      : '';

    // Verifica se já existe despesa correspondente lançada em M (paga ou a pagar)
    const alreadyLaunchedInM = consumeMatchingCurrentExpense({
      identity: recId,
      contaContabil: recConta,
      consumoMatricula: rec.consumoMatricula,
    });

    const matchedHistory = findBestHistoryGroupForRecurrent(rec);
    if (matchedHistory) {
      consumedHistoryGroupKeys.add(matchedHistory.groupKey);
    }

    if (alreadyLaunchedInM) {
      continue;
    }

    const isFixa = rec.tipoRecorrencia === 'recorrente_fixa';
    const dataPrevista =
      rec.dataVencimentoSugerida && /^\d{4}-\d{2}-\d{2}$/.test(rec.dataVencimentoSugerida)
        ? rec.dataVencimentoSugerida
        : calculateSuggestedDueDate(
            matchedHistory?.diaHabitual || rec.diaVencimentoPrevisto || 10,
            competencia
          );

    let valorEstimado = roundMoney(rec.ultimoValor || 0);
    let criterio: PrevisaoCriterio = 'valor_recorrencia';
    let criterioLabel = isFixa ? 'Fixa · Valor cadastrado' : 'Variável · Valor cadastrado';

    if (isFixa) {
      valorEstimado = roundMoney(matchedHistory?.ultimoValor || rec.ultimoValor || 0);
      criterio = 'ultimo_valor_fixa';
      criterioLabel = matchedHistory
        ? 'Fixa · Último valor'
        : 'Fixa · Valor cadastrado';
    } else if (matchedHistory && matchedHistory.monthsPresent > 0) {
      valorEstimado = matchedHistory.media3Meses;
      criterio = 'media_3_meses';
      criterioLabel =
        matchedHistory.monthsPresent === 1
          ? 'Variável · Último mês (1m)'
          : `Variável · Média ${matchedHistory.monthsPresent}m`;
    }

    const descConta =
      (rec.descricaoConta && !/^\d+$/.test(rec.descricaoConta.trim())
        ? rec.descricaoConta.trim()
        : matchedHistory?.descricaoConta || contasMap.get(recConta)?.nome || '') || '';

    const itemPrev: DespesaMesAtualPrevista = {
      id: `rec::${rec.id}::${competencia}`,
      fornecedor: (rec.fornecedor || matchedHistory?.fornecedor || 'Fornecedor').trim(),
      idContato: rec.idContato || matchedHistory?.identity.idContato || undefined,
      cpfCnpj: rec.cpfCnpjFornecedor || matchedHistory?.identity.cpfCnpjDigits || undefined,
      contaContabil: recConta || matchedHistory?.contaContabil || '',
      descricaoConta: descConta,
      complemento: (rec.complemento || matchedHistory?.complemento || '').trim(),
      consumoMatricula: rec.consumoMatricula || matchedHistory?.consumoMatricula,
      dataPrevista,
      valorEstimado,
      origem: 'recorrente_oficial',
      tipoNatureza: isFixa ? 'fixa' : 'variavel',
      criterio,
      criterioLabel,
      mesesBaseCount: matchedHistory?.monthsPresent || 0,
      valoresHistoricos: matchedHistory?.valoresHistoricos || [],
    };

    // Em condomínio com base completa (3 meses), recorrentes oficiais sem uso recente nos últimos 3 meses
    // vão para opcionais para evitar falsos positivos (operador pode incluir se desejar)
    if (!isCondominioNovo && (!matchedHistory || matchedHistory.monthsPresent === 0)) {
      opcionaisDisponiveis.push({
        ...itemPrev,
        motivoOpcional: 'recorrencia_sem_uso_3m',
      });
    } else {
      previstas.push(itemPrev);
    }
  }

  // Passo B: Despesas habituais detectadas no histórico de consumo dos últimos 3 meses
  for (const grp of historicalGroups) {
    if (consumedHistoryGroupKeys.has(grp.groupKey)) continue;
    if (grp.allCompletedInstallments) continue;

    // Deduplicação rigorosa contra despesas já lançadas em M
    const alreadyLaunchedInM = consumeMatchingCurrentExpense({
      identity: grp.identity,
      contaContabil: grp.contaContabil,
      consumoMatricula: grp.consumoMatricula,
    });
    if (alreadyLaunchedInM) continue;

    const dataPrevista = calculateSuggestedDueDate(grp.diaHabitual, competencia);
    const valorEstimado = grp.isFixedLike ? grp.ultimoValor : grp.media3Meses;
    const criterio: PrevisaoCriterio = grp.isFixedLike
      ? 'ultimo_valor_fixa'
      : 'media_3_meses';
    const criterioLabel = grp.isFixedLike
      ? 'Fixa (Histórico) · Último valor'
      : grp.monthsPresent === 1
        ? 'Consumo (1m) · Último valor'
        : `Consumo · Média ${grp.monthsPresent}m`;

    const histPrev: DespesaMesAtualPrevista = {
      id: `hist::${grp.groupKey}::${competencia}`,
      fornecedor: grp.fornecedor,
      idContato: grp.identity.idContato || undefined,
      cpfCnpj: grp.identity.cpfCnpjDigits || undefined,
      contaContabil: grp.contaContabil,
      descricaoConta: grp.descricaoConta,
      complemento: grp.complemento,
      consumoMatricula: grp.consumoMatricula,
      dataPrevista,
      valorEstimado,
      origem: 'consumo_historico',
      tipoNatureza: grp.isFixedLike ? 'fixa' : 'variavel',
      criterio,
      criterioLabel,
      mesesBaseCount: grp.monthsPresent,
      valoresHistoricos: grp.valoresHistoricos,
    };

    if (!isCondominioNovo && grp.monthsPresent >= 2) {
      // Base completa de 3 meses + recorrência real em pelo menos 2 dos últimos 3 meses
      previstas.push(histPrev);
    } else if (isCondominioNovo) {
      // Condomínio novo (< 3 meses): bloqueia auto-inclusão contra falsos positivos,
      // mas disponibiliza para o operador incluir manualmente caso decida
      opcionaisDisponiveis.push({
        ...histPrev,
        motivoOpcional: 'historico_curto',
      });
    }
  }

  const consolidatedPrevistas = consolidatePrevistasForReport(previstas);
  const consolidatedOpcionais = consolidatePrevistasForReport(opcionaisDisponiveis);

  consolidatedPrevistas.sort(
    (a, b) => a.dataPrevista.localeCompare(b.dataPrevista) || a.fornecedor.localeCompare(b.fornecedor)
  );
  consolidatedOpcionais.sort(
    (a, b) => a.dataPrevista.localeCompare(b.dataPrevista) || a.fornecedor.localeCompare(b.fornecedor)
  );

  const totalPagas = roundMoney(pagas.reduce((acc, i) => acc + i.valor, 0));
  const totalAPagarLancadas = roundMoney(aPagarLancadas.reduce((acc, i) => acc + i.valor, 0));
  const totalPrevistas = roundMoney(
    consolidatedPrevistas.reduce((acc, i) => acc + i.valorEstimado, 0)
  );
  const totalRestanteAPagar = roundMoney(totalAPagarLancadas + totalPrevistas);
  const totalProjetadoMes = roundMoney(totalPagas + totalAPagarLancadas + totalPrevistas);

  return {
    idCondominio: condId,
    condominioNome: condNome,
    competencia,
    competenciaLabel: formatCompetenciaLabel(competencia),
    mesesHistoricoAnalisados: prevMonths,
    mesesComDadosHistorico,
    historyMonthsAvailable,
    isCondominioNovo,
    generatedAtIso: new Date().toISOString(),
    pagas,
    aPagarLancadas,
    previstas: consolidatedPrevistas,
    opcionaisDisponiveis: consolidatedOpcionais,
    totalPagas,
    totalAPagarLancadas,
    totalPrevistas,
    totalRestanteAPagar,
    totalProjetadoMes,
  };
}
