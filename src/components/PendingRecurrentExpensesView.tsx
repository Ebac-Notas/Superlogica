import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Repeat,
  Calendar,
  Search,
  CheckCircle2,
  ArrowRight,
  RefreshCw,
  CreditCard,
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  CalendarDays,
  Edit3,
  Check,
  X,
  AlertTriangle,
  Layers,
  Loader2,
  RotateCcw,
  Plus,
  Ban
} from 'lucide-react';
import {
  DespesaItem,
  CondominioItem,
  ContaAnalitica,
  DespesaRecorrentePendente,
  PrefillRecurrentData,
  TipoRecorrencia,
  FORMAS_PAGAMENTO,
  getFormaPagamentoNome,
  resolveTipoDocumentoId,
  resolveGrupoSaldo,
} from '../types';
import {
  fetchDespesasRecorrentesNaoLancadas,
  fetchDespesas,
  fetchDespesaDetalhe,
  fetchRetencoesVinculadas,
  getCachedFavorecidosCatalog,
  updateDespesaRecorrenciaTipo,
  isValidAnalyticalAccountCode,
  submitDespesa,
  clearSuperlogicaCache,
} from '../lib/superlogica';
import {
  getCompetenciaString,
  getRecurrentOccurrenceKey,
  getLaunchedRecurrentMap,
  isRecurrentOccurrenceLaunched,
  markRecurrentOccurrenceLaunched,
  unmarkRecurrentOccurrence,
  findPreviousLaunchForRecurrent,
  extractRealComplementFromDespesa,
  isComplementEqualToCategory,
  getPreviousCompetencia,
  seedPendingRecurrentCacheFromRange,
  LaunchedRecurrentRecord
} from '../lib/recurrentExpensesService';

interface PendingRecurrentExpensesViewProps {
  sessionToken: string;
  despesas: DespesaItem[];
  condominios: CondominioItem[];
  contas: ContaAnalitica[];
  selectedCondominioId: string;
  onSelectCondominio: (id: string) => void;
  onLaunchRecurrent: (data: PrefillRecurrentData) => void;
  onOpenNewExpense?: () => void;
  onRefresh: () => void;
  onOpenWhatsAppReminders?: () => void;
  loading?: boolean;
  baixaVersion?: number;
  activeMonthRef?: { year: number; month: number };
  onChangeActiveMonthRef?: (monthRef: { year: number; month: number }) => void;
  sharedSearchTerm?: string;
  onSharedSearchTermChange?: (value: string) => void;
  onPendingCountChange?: (count: number) => void;
  refreshTrigger?: number;
}

type TabType = 'todas' | 'fixas' | 'variaveis';
type DatePreset = 'mes_atual' | 'mes_anterior' | 'proximo_mes' | 'custom';

/**
 * Função de verificação para ocultar silenciosamente despesas da Ebac
 */
function isEbacExpense(item: DespesaRecorrentePendente): boolean {
  if (!item) return false;
  const str = `${item.fornecedor || ''} ${item.complemento || ''} ${item.descricaoConta || ''}`
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  return str.includes('ebac');
}

export const PendingRecurrentExpensesView: React.FC<PendingRecurrentExpensesViewProps> = ({
  sessionToken,
  despesas = [],
  condominios = [],
  contas = [],
  selectedCondominioId,
  onLaunchRecurrent,
  onOpenNewExpense,
  onRefresh,
  baixaVersion = 0,
  activeMonthRef: sharedActiveMonthRef,
  onChangeActiveMonthRef,
  sharedSearchTerm,
  onSharedSearchTermChange,
  onPendingCountChange,
  refreshTrigger = 0,
}) => {
  // Abas: 'todas' (padrão) | 'fixas' | 'variaveis'
  const [activeTab, setActiveTab] = useState<TabType>('todas');

  // Data helpers
  const formatDateIso = (d: Date) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  const formatShortMonthLabel = (year: number, monthIndex: number) => {
    const names = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
    const d = new Date(year, monthIndex, 1);
    return `${names[d.getMonth()]}/${d.getFullYear()}`;
  };

  const getMonthBounds = (year: number, monthIndex: number) => {
    const firstDay = new Date(year, monthIndex, 1);
    const lastDay = new Date(year, monthIndex + 1, 0);
    return {
      start: formatDateIso(firstDay),
      end: formatDateIso(lastDay),
      competencia: `${firstDay.getFullYear()}-${String(firstDay.getMonth() + 1).padStart(2, '0')}`,
      year: firstDay.getFullYear(),
      month: firstDay.getMonth(),
    };
  };

  // Filtro de Competência / Período (preserva o mês visualizado na tela de Despesas)
  const resolvedInitialMonth = sharedActiveMonthRef || {
    year: new Date().getFullYear(),
    month: new Date().getMonth(),
  };
  const initialBounds = getMonthBounds(resolvedInitialMonth.year, resolvedInitialMonth.month);
  const nowInit = new Date();
  const prevMonthDate = new Date(nowInit.getFullYear(), nowInit.getMonth() - 1, 1);
  const nextMonthDate = new Date(nowInit.getFullYear(), nowInit.getMonth() + 1, 1);
  const initialPreset: DatePreset =
    initialBounds.year === nowInit.getFullYear() && initialBounds.month === nowInit.getMonth()
      ? 'mes_atual'
      : initialBounds.year === prevMonthDate.getFullYear() &&
          initialBounds.month === prevMonthDate.getMonth()
        ? 'mes_anterior'
        : initialBounds.year === nextMonthDate.getFullYear() &&
            initialBounds.month === nextMonthDate.getMonth()
          ? 'proximo_mes'
          : 'custom';

  const [activeMonthRef, setActiveMonthRef] = useState<{ year: number; month: number }>(() => ({
    year: initialBounds.year,
    month: initialBounds.month,
  }));
  const [showDateControls, setShowDateControls] = useState<boolean>(false);
  const [competencia, setCompetencia] = useState<string>(initialBounds.competencia);
  const [datePreset, setDatePreset] = useState<DatePreset>(initialPreset);

  const [startDate, setStartDate] = useState<string>(initialBounds.start);
  const [endDate, setEndDate] = useState<string>(initialBounds.end);
  const [appliedStartDate, setAppliedStartDate] = useState<string>(initialBounds.start);
  const [appliedEndDate, setAppliedEndDate] = useState<string>(initialBounds.end);

  // Sincroniza quando o mês de referência é alterado na aba "Todas as Despesas"
  useEffect(() => {
    if (!sharedActiveMonthRef) return;
    if (
      sharedActiveMonthRef.year === activeMonthRef.year &&
      sharedActiveMonthRef.month === activeMonthRef.month
    ) {
      return;
    }
    const bounds = getMonthBounds(sharedActiveMonthRef.year, sharedActiveMonthRef.month);
    const now = new Date();
    const isCurrentMonth = bounds.year === now.getFullYear() && bounds.month === now.getMonth();
    setActiveMonthRef({ year: bounds.year, month: bounds.month });
    setStartDate(bounds.start);
    setEndDate(bounds.end);
    setAppliedStartDate(bounds.start);
    setAppliedEndDate(bounds.end);
    setCompetencia(bounds.competencia);
    setDatePreset(isCurrentMonth ? 'mes_atual' : 'custom');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sharedActiveMonthRef?.year, sharedActiveMonthRef?.month]);

  // Busca textual sincronizada com a tela de Despesas
  const [internalSearchTerm, setInternalSearchTerm] = useState<string>('');
  const searchTerm = sharedSearchTerm !== undefined ? sharedSearchTerm : internalSearchTerm;
  const setSearchTerm = (val: string) => {
    if (onSharedSearchTermChange) {
      onSharedSearchTermChange(val);
    } else {
      setInternalSearchTerm(val);
    }
  };
  const isAllCondominios = !selectedCondominioId || selectedCondominioId === '-1' || selectedCondominioId === '0';
  const [debouncedSearchTerm, setDebouncedSearchTerm] = useState<string>(searchTerm);
  const searchDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (searchDebounceTimerRef.current) {
      clearTimeout(searchDebounceTimerRef.current);
      searchDebounceTimerRef.current = null;
    }
    if (!isAllCondominios) {
      setDebouncedSearchTerm(searchTerm);
      return;
    }
    searchDebounceTimerRef.current = setTimeout(() => {
      setDebouncedSearchTerm(searchTerm);
      searchDebounceTimerRef.current = null;
    }, 2000);
    return () => {
      if (searchDebounceTimerRef.current) {
        clearTimeout(searchDebounceTimerRef.current);
        searchDebounceTimerRef.current = null;
      }
    };
  }, [searchTerm, isAllCondominios]);

  const effectiveSearchTerm = isAllCondominios ? debouncedSearchTerm : searchTerm;

  // Filtro de Formas de Pagamento (Multi-select)
  const [selectedFormasPag, setSelectedFormasPag] = useState<Set<string>>(() => {
    return new Set(FORMAS_PAGAMENTO.map((f) => f.id));
  });
  const [isFormaPagDropdownOpen, setIsFormaPagDropdownOpen] = useState<boolean>(false);

  // Seleção de itens via Checkbox (para marcar todos / lançar marcados)
  const [selectedItemIds, setSelectedItemIds] = useState<Set<string>>(new Set());

  // Estado dos dados da API oficial
  const [recorrentesApi, setRecorrentesApi] = useState<DespesaRecorrentePendente[]>([]);
  const [loadingApi, setLoadingApi] = useState<boolean>(false);
  const [apiError, setApiError] = useState<string | null>(null);

  // Estado de carregamento ao buscar complemento do mês anterior para o item clicado
  const [launchingItemId, setLaunchingItemId] = useState<string | null>(null);

  // Mapa de baixas cirúrgicas (apenas ocorrências exatas já lançadas com sucesso)
  const [launchedMap, setLaunchedMap] = useState<Record<string, LaunchedRecurrentRecord>>(() =>
    getLaunchedRecurrentMap()
  );
  const [showBaixadosList, setShowBaixadosList] = useState<boolean>(false);

  // Mapa de Contas Analíticas para resolução rápida (apenas por código analítico válido, evitando colisão com ID_PLANOCONTA_PLC numérico como "15")
  const contasMap = useMemo(() => {
    const map = new Map<string, ContaAnalitica>();
    (contas || []).forEach((c) => {
      if (isValidAnalyticalAccountCode(c.codigo)) {
        map.set(c.codigo, c);
      }
    });
    return map;
  }, [contas]);

  // Navegação rápida por mês (< Out/2026 | Nov/2026 | Dez/2026 >) igual à tela de Despesas
  const navigateMonth = useCallback((delta: number) => {
    const bounds = getMonthBounds(activeMonthRef.year, activeMonthRef.month + delta);
    const now = new Date();
    const isCurrentMonth = bounds.year === now.getFullYear() && bounds.month === now.getMonth();
    const nextMonthRef = { year: bounds.year, month: bounds.month };
    setActiveMonthRef(nextMonthRef);
    onChangeActiveMonthRef?.(nextMonthRef);
    setStartDate(bounds.start);
    setEndDate(bounds.end);
    setAppliedStartDate(bounds.start);
    setAppliedEndDate(bounds.end);
    setCompetencia(bounds.competencia);
    setDatePreset(isCurrentMonth ? 'mes_atual' : 'custom');
  }, [activeMonthRef, onChangeActiveMonthRef]);

  // Aplicar datas com base nos atalhos de período
  const applyDatePreset = useCallback((preset: DatePreset) => {
    setDatePreset(preset);
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth();

    if (preset === 'mes_atual') {
      const bounds = getMonthBounds(currentYear, currentMonth);
      const nextMonthRef = { year: bounds.year, month: bounds.month };
      setActiveMonthRef(nextMonthRef);
      onChangeActiveMonthRef?.(nextMonthRef);
      setStartDate(bounds.start);
      setEndDate(bounds.end);
      setAppliedStartDate(bounds.start);
      setAppliedEndDate(bounds.end);
      setCompetencia(bounds.competencia);
    } else if (preset === 'mes_anterior') {
      const bounds = getMonthBounds(currentYear, currentMonth - 1);
      const nextMonthRef = { year: bounds.year, month: bounds.month };
      setActiveMonthRef(nextMonthRef);
      onChangeActiveMonthRef?.(nextMonthRef);
      setStartDate(bounds.start);
      setEndDate(bounds.end);
      setAppliedStartDate(bounds.start);
      setAppliedEndDate(bounds.end);
      setCompetencia(bounds.competencia);
    } else if (preset === 'proximo_mes') {
      const bounds = getMonthBounds(currentYear, currentMonth + 1);
      const nextMonthRef = { year: bounds.year, month: bounds.month };
      setActiveMonthRef(nextMonthRef);
      onChangeActiveMonthRef?.(nextMonthRef);
      setStartDate(bounds.start);
      setEndDate(bounds.end);
      setAppliedStartDate(bounds.start);
      setAppliedEndDate(bounds.end);
      setCompetencia(bounds.competencia);
    }
  }, [onChangeActiveMonthRef]);

  // Refs para metadados auxiliares sem disparar recarregamentos indesejados
  const condominiosRef = useRef<CondominioItem[]>(condominios);
  condominiosRef.current = condominios;
  const contasMapRef = useRef<Map<string, ContaAnalitica>>(contasMap);
  contasMapRef.current = contasMap;
  const despesasRef = useRef<DespesaItem[]>(despesas);
  despesasRef.current = despesas;

  // Ação manual de aplicar período imediatamente
  const handleApplyCustomDateNow = () => {
    setAppliedStartDate(startDate);
    setAppliedEndDate(endDate);
    if (/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
      const [y, m] = startDate.split('-').map(Number);
      if (y && m) {
        const nextMonthRef = { year: y, month: m - 1 };
        setActiveMonthRef(nextMonthRef);
        onChangeActiveMonthRef?.(nextMonthRef);
        setCompetencia(`${y}-${String(m).padStart(2, '0')}`);
      }
    }
  };

  const loadReqSeqRef = useRef<number>(0);

  const matchesRecurrentSearch = useCallback((item: DespesaRecorrentePendente, rawTerm: string): boolean => {
    const normalizeText = (txt: string) =>
      String(txt || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
    const q = normalizeText(rawTerm);
    if (!q) return true;
    const rawObj = (item.ultimaDespesaRaw || {}) as Record<string, any>;
    const rawDocCandidates = [
      item.cpfCnpjFornecedor,
      rawObj.st_cpf_con,
      rawObj.ST_CPF_CON,
      rawObj.st_cnpj_con,
      rawObj.ST_CNPJ_CON,
      rawObj.st_cpfcnpjrecebedor_con,
      rawObj.ST_CPFCNPJRECEBEDOR_CON,
      rawObj.st_cnpj_fav,
      rawObj.ST_CNPJ_FAV,
    ];
    let docStr = rawDocCandidates.find((v) => v && String(v).trim()) ? String(rawDocCandidates.find((v) => v && String(v).trim())) : '';
    if (!docStr) {
      const catalog = getCachedFavorecidosCatalog();
      if (catalog.length > 0) {
        const itemIdContato = String(item.idContato || rawObj.id_contato_con || rawObj.ID_CONTATO_CON || '').trim();
        const normForn = normalizeText(item.fornecedor);
        const matchFav = catalog.find(
          (f) =>
            (itemIdContato && String(f.id) === itemIdContato) ||
            (normForn && normalizeText(f.nome) === normForn)
        );
        if (matchFav?.cpfCnpj) {
          docStr = matchFav.cpfCnpj;
        }
      }
    }
    const docDigits = docStr.replace(/\D/g, '');
    const queryDigits = rawTerm.replace(/\D/g, '');
    const isDocLikeQuery = queryDigits.length >= 2 && /^[\d.\-\/\s]+$/.test(rawTerm.trim());
    if (isDocLikeQuery && docDigits && docDigits.includes(queryDigits)) {
      return true;
    }

    const searchableFields = [
      item.fornecedor,
      item.descricaoConta,
      item.complemento,
      item.consumoMatricula,
      item.codigoInstalacao,
      docStr,
      docDigits,
      rawObj.st_fantasia_con,
      rawObj.ST_FANTASIA_CON,
      rawObj.st_nome_con,
      rawObj.ST_NOME_CON,
      rawObj.st_nomerecebedor_fav,
      rawObj.ST_NOMERECEBEDOR_FAV,
      rawObj.st_favorecido_fav,
      rawObj.ST_FAVORECIDO_FAV,
      rawObj.st_nome_fav,
      rawObj.ST_NOME_FAV,
      rawObj.st_descricao_des,
      rawObj.ST_DESCRICAO_DES,
      rawObj.st_complemento_des,
      rawObj.ST_COMPLEMENTO_DES,
      rawObj.st_complemento_apro,
      rawObj.ST_COMPLEMENTO_APRO,
      rawObj.st_descricao_cont,
      rawObj.ST_DESCRICAO_CONT,
    ];
    return searchableFields.some((val) => val && normalizeText(String(val)).includes(q));
  }, []);

  // Carregar dados oficiais diretamente do endpoint Superlógica
  const loadRecorrentesOficial = useCallback(async () => {
    if (!sessionToken) return;
    const reqSeq = ++loadReqSeqRef.current;
    setLoadingApi(true);
    setApiError(null);

    try {
      const res = await fetchDespesasRecorrentesNaoLancadas(sessionToken, {
        idCondominio: selectedCondominioId,
        dtInicio: appliedStartDate,
        dtFim: appliedEndDate,
        condominiosList: condominiosRef.current,
        contasMap: contasMapRef.current,
        pastDespesas: despesasRef.current,
      });

      if (reqSeq !== loadReqSeqRef.current) return;

      if (res.error && (!res.items || res.items.length === 0)) {
        setApiError(res.error);
      } else {
        // Filtrar silenciosamente Ebac
        const filtered = (res.items || []).filter((item) => !isEbacExpense(item));
        setRecorrentesApi(filtered);
        seedPendingRecurrentCacheFromRange(
          selectedCondominioId,
          appliedStartDate,
          appliedEndDate,
          filtered
        );
      }
    } catch (err: any) {
      if (reqSeq !== loadReqSeqRef.current) return;
      setApiError(err?.message || 'Falha ao carregar despesas recorrentes.');
    } finally {
      if (reqSeq === loadReqSeqRef.current) {
        setLoadingApi(false);
      }
    }
  }, [sessionToken, selectedCondominioId, appliedStartDate, appliedEndDate]);

  // Carrega somente ao montar, mudar condomínio ativo ou alterar período aplicado
  useEffect(() => {
    loadRecorrentesOficial();
  }, [loadRecorrentesOficial]);

  // Atualiza baixas cirúrgicas e limpa seleções quando uma despesa recorrente é lançada com sucesso
  // (mantém searchTerm preservado para facilitar lançamento em sequência entre condomínios)
  useEffect(() => {
    const freshMap = getLaunchedRecurrentMap();
    setLaunchedMap(freshMap);
    if (baixaVersion > 0) {
      setSelectedItemIds((prev) => {
        if (prev.size === 0) return prev;
        const next = new Set(prev);
        recorrentesApi.forEach((item) => {
          if (isRecurrentOccurrenceLaunched(item, freshMap)) {
            next.delete(item.id);
          }
        });
        return next;
      });

      loadRecorrentesOficial();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baixaVersion]);

  // Sincronização automática ao navegar para a aba "Recorrentes a Lançar" (sem limpar busca nem filtros)
  const prevRefreshTriggerRef = useRef<number>(refreshTrigger);
  useEffect(() => {
    if (refreshTrigger > 0 && prevRefreshTriggerRef.current !== refreshTrigger) {
      prevRefreshTriggerRef.current = refreshTrigger;
      setLaunchedMap(getLaunchedRecurrentMap());
      loadRecorrentesOficial();
    }
  }, [refreshTrigger, loadRecorrentesOficial]);

  const handleUndoSingleBaixa = (item: DespesaRecorrentePendente) => {
    const exactKey = getRecurrentOccurrenceKey(item);
    unmarkRecurrentOccurrence(exactKey);
    setLaunchedMap(getLaunchedRecurrentMap());
  };

  // Toggle Forma de Pagamento filter
  const toggleFormaPag = (id: string) => {
    setSelectedFormasPag((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const selectAllFormasPag = () => {
    setSelectedFormasPag(new Set(FORMAS_PAGAMENTO.map((f) => f.id)));
  };

  const selectNoneFormasPag = () => {
    setSelectedFormasPag(new Set());
  };

  // Helper para verificar se a data de vencimento da despesa recorrente está dentro do período selecionado
  const isDateInSelectedRange = useCallback((item: DespesaRecorrentePendente): boolean => {
    if (!startDate && !endDate) return true;

    // Se o item tem uma data de vencimento sugerida calculada ou da API
    let itemDateIso = item.dataVencimentoSugerida;

    // Se a data sugerida não estiver preenchida ou for apenas o dia, compõe a data com a competência alvo
    if (!itemDateIso || !/^\d{4}-\d{2}-\d{2}$/.test(itemDateIso)) {
      const yearMonth = competencia || `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`;
      const [ymYear, ymMonth] = yearMonth.split('-').map(Number);
      const lastDay = ymYear && ymMonth ? new Date(ymYear, ymMonth, 0).getDate() : 28;
      const safeDay = Math.min(Math.max(item.diaVencimentoPrevisto || 10, 1), lastDay);
      const dayStr = String(safeDay).padStart(2, '0');
      itemDateIso = `${yearMonth}-${dayStr}`;
    }

    // Compara os limites [appliedStartDate, appliedEndDate]
    if (appliedStartDate && itemDateIso < appliedStartDate) return false;
    if (appliedEndDate && itemDateIso > appliedEndDate) return false;

    return true;
  }, [appliedStartDate, appliedEndDate, competencia, startDate, endDate]);

  // Itens que já receberam baixa cirúrgica neste período (mantidos acessíveis para desfazer individualmente se necessário)
  const baixadosNoPeriodo = useMemo(() => {
    return recorrentesApi.filter(
      (item) =>
        !isEbacExpense(item) &&
        isDateInSelectedRange(item) &&
        isRecurrentOccurrenceLaunched(item, launchedMap)
    );
  }, [recorrentesApi, isDateInSelectedRange, launchedMap]);

  // Filtro e Ordenação dos itens exibidos
  const displayedItems = useMemo(() => {
    // 1. Filtrar Ebac silenciosamente e remover APENAS os itens exatos que já receberam baixa
    let list = recorrentesApi.filter(
      (item) => !isEbacExpense(item) && !isRecurrentOccurrenceLaunched(item, launchedMap)
    );

    // 2. Filtro estrito pelo período de vencimento selecionado (Mês atual, Próximos 7 dias, Próximo mês, Custom)
    list = list.filter((item) => isDateInSelectedRange(item));

    // 3. Filtro de aba
    if (activeTab === 'fixas') {
      list = list.filter((item) => item.tipoRecorrencia === 'recorrente_fixa');
    } else if (activeTab === 'variaveis') {
      list = list.filter((item) => item.tipoRecorrencia === 'recorrente_variavel');
    }

    // 4. Filtro por Forma de Pagamento (quando todas estão selecionadas, não descarta códigos novos/desconhecidos)
    if (selectedFormasPag.size < FORMAS_PAGAMENTO.length) {
      list = list.filter((item) => {
        const formaId = String(item.ultimaFormaPagamento ?? '0');
        return selectedFormasPag.has(formaId);
      });
    }

    // 5. Filtro textual (insensível a acentos e maiúsculas/minúsculas)
    if (effectiveSearchTerm.trim()) {
      list = list.filter((item) => matchesRecurrentSearch(item, effectiveSearchTerm));
    }

    // 6. Ordenação cronológica por data de vencimento prevista
    list.sort((a, b) => {
      if (a.dataVencimentoSugerida && b.dataVencimentoSugerida && a.dataVencimentoSugerida !== b.dataVencimentoSugerida) {
        return new Date(a.dataVencimentoSugerida).getTime() - new Date(b.dataVencimentoSugerida).getTime();
      }
      return a.diaVencimentoPrevisto - b.diaVencimentoPrevisto;
    });

    return list;
  }, [recorrentesApi, launchedMap, isDateInSelectedRange, activeTab, selectedFormasPag, effectiveSearchTerm, matchesRecurrentSearch]);

  // Paginação de 30 itens ativa somente quando "Todos os Condomínios" está selecionado
  const ALL_CONDOS_PAGE_SIZE = 30;
  const listContainerRef = useRef<HTMLDivElement>(null);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const isAllCondosPagination = selectedCondominioId === '-1';
  const totalPages = isAllCondosPagination
    ? Math.max(1, Math.ceil(displayedItems.length / ALL_CONDOS_PAGE_SIZE))
    : 1;
  const safeCurrentPage = Math.min(currentPage, totalPages);

  useEffect(() => {
    setCurrentPage(1);
  }, [selectedCondominioId, activeTab, effectiveSearchTerm, appliedStartDate, appliedEndDate, selectedFormasPag]);

  const paginatedItems = useMemo(() => {
    if (!isAllCondosPagination) return displayedItems;
    const startIdx = (safeCurrentPage - 1) * ALL_CONDOS_PAGE_SIZE;
    return displayedItems.slice(startIdx, startIdx + ALL_CONDOS_PAGE_SIZE);
  }, [isAllCondosPagination, displayedItems, safeCurrentPage]);

  const handlePageChange = (nextPage: number) => {
    const clamped = Math.max(1, Math.min(totalPages, nextPage));
    setCurrentPage(clamped);
    listContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const hasActiveFilter = Boolean(effectiveSearchTerm.trim()) || selectedFormasPag.size < FORMAS_PAGAMENTO.length;

  // Base pendente do período (sem filtro de aba, busca ou forma de pagamento)
  const pendingInRange = useMemo(() => {
    return recorrentesApi.filter(
      (item) =>
        !isEbacExpense(item) &&
        !isRecurrentOccurrenceLaunched(item, launchedMap) &&
        isDateInSelectedRange(item)
    );
  }, [recorrentesApi, launchedMap, isDateInSelectedRange]);

  // Base pendente filtrada por busca + forma de pagamento (em todas as abas)
  const filteredPendingInRange = useMemo(() => {
    let list = pendingInRange;
    if (selectedFormasPag.size < FORMAS_PAGAMENTO.length) {
      list = list.filter((item) => {
        const formaId = String(item.ultimaFormaPagamento ?? '0');
        return selectedFormasPag.has(formaId);
      });
    }
    if (effectiveSearchTerm.trim()) {
      list = list.filter((item) => matchesRecurrentSearch(item, effectiveSearchTerm));
    }
    return list;
  }, [pendingInRange, selectedFormasPag, effectiveSearchTerm, matchesRecurrentSearch]);

  // Contagens totais por aba (respeitando o período selecionado e excluindo itens já baixados)
  const countFixas = useMemo(
    () => pendingInRange.filter((item) => item.tipoRecorrencia === 'recorrente_fixa').length,
    [pendingInRange]
  );

  const countVariaveis = useMemo(
    () => pendingInRange.filter((item) => item.tipoRecorrencia === 'recorrente_variavel').length,
    [pendingInRange]
  );

  const totalPendingCount = pendingInRange.length;

  // Contagens filtradas por aba (para indicar imediatamente resultados em outras abas quando há busca ativa)
  const filteredCountFixas = useMemo(
    () => filteredPendingInRange.filter((item) => item.tipoRecorrencia === 'recorrente_fixa').length,
    [filteredPendingInRange]
  );

  const filteredCountVariaveis = useMemo(
    () => filteredPendingInRange.filter((item) => item.tipoRecorrencia === 'recorrente_variavel').length,
    [filteredPendingInRange]
  );

  const filteredCountTodas = filteredPendingInRange.length;

  useEffect(() => {
    onPendingCountChange?.(totalPendingCount);
  }, [totalPendingCount, onPendingCountChange]);

  const totalValorDisplayed = useMemo(() => {
    return displayedItems.reduce((acc, curr) => acc + (curr.ultimoValor || 0), 0);
  }, [displayedItems]);

  const selectedDisplayedItems = useMemo(
    () => displayedItems.filter((item) => selectedItemIds.has(item.id)),
    [displayedItems, selectedItemIds]
  );

  const selectedDisplayedSummary = useMemo(() => {
    let total = 0;
    for (const item of selectedDisplayedItems) {
      total += item.ultimoValor || 0;
    }
    return {
      count: selectedDisplayedItems.length,
      total,
    };
  }, [selectedDisplayedItems]);

  // Checkbox handlers (escopados aos itens visíveis na aba/filtros atuais)
  const handleToggleSelectAll = () => {
    if (displayedItems.length === 0) return;
    if (selectedDisplayedItems.length === displayedItems.length) {
      setSelectedItemIds((prev) => {
        const next = new Set(prev);
        displayedItems.forEach((i) => next.delete(i.id));
        return next;
      });
    } else {
      setSelectedItemIds((prev) => {
        const next = new Set(prev);
        displayedItems.forEach((i) => next.add(i.id));
        return next;
      });
    }
  };

  const handleToggleSelectItem = (id: string) => {
    setSelectedItemIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  // Estado para Modal de Lançamento em Lote (múltiplas despesas recorrentes marcadas)
  interface BulkLaunchRow {
    item: DespesaRecorrentePendente;
    prefill: PrefillRecurrentData;
    vencimento: string;
    valorText: string;
    status: 'pending' | 'launching' | 'success' | 'error';
    errorMsg?: string;
  }

  const [bulkLaunchModal, setBulkLaunchModal] = useState<{
    isOpen: boolean;
    preparing: boolean;
    preparedCount: number;
    totalToPrepare: number;
    rows: BulkLaunchRow[];
    submitting: boolean;
    finished: boolean;
  }>({
    isOpen: false,
    preparing: false,
    preparedCount: 0,
    totalToPrepare: 0,
    rows: [],
    submitting: false,
    finished: false,
  });

  const parseMoneyBR = (raw: string): number => {
    const cleaned = String(raw || '')
      .replace(/[^\d.,-]/g, '')
      .trim();
    if (!cleaned) return 0;
    const normalized = cleaned.includes(',')
      ? cleaned.replace(/\./g, '').replace(',', '.')
      : cleaned;
    const num = Number(normalized);
    return Number.isFinite(num) ? num : 0;
  };

  const formatMoneyBR = (val: number): string => {
    return val.toLocaleString('pt-BR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  };

  // Estado para Modal de Alteração de Recorrência (Individual ou Múltipla)
  const [recorrenciaModal, setRecorrenciaModal] = useState<{
    isOpen: boolean;
    items: DespesaRecorrentePendente[];
    novoTipo: TipoRecorrencia;
    loading: boolean;
    error: string | null;
    successMessage: string | null;
  }>({
    isOpen: false,
    items: [],
    novoTipo: 'recorrente_fixa',
    loading: false,
    error: null,
    successMessage: null,
  });

  // Abrir modal para alterar uma única despesa
  const handleOpenChangeRecorrenciaSingle = (item: DespesaRecorrentePendente) => {
    setRecorrenciaModal({
      isOpen: true,
      items: [item],
      novoTipo: item.tipoRecorrencia || 'recorrente_fixa',
      loading: false,
      error: null,
      successMessage: null,
    });
  };

  // Abrir modal para alterar múltiplas despesas selecionadas
  const handleOpenChangeRecorrenciaBulk = (initialTipo: TipoRecorrencia = 'recorrente_fixa') => {
    const selectedItems = displayedItems.filter((item) => selectedItemIds.has(item.id));
    if (selectedItems.length === 0) return;

    setRecorrenciaModal({
      isOpen: true,
      items: selectedItems,
      novoTipo: initialTipo,
      loading: false,
      error: null,
      successMessage: null,
    });
  };

  // Executar a alteração com confirmação
  const handleConfirmChangeRecorrencia = async () => {
    if (recorrenciaModal.items.length === 0) return;

    setRecorrenciaModal((prev) => ({ ...prev, loading: true, error: null }));

    try {
      const targetTipo = recorrenciaModal.novoTipo;
      const validTipo: TipoRecorrencia =
        targetTipo === 'recorrente_fixa' ||
        targetTipo === 'recorrente_variavel' ||
        targetTipo === 'sindico' ||
        targetTipo === 'extraordinaria'
          ? targetTipo
          : 'recorrente_fixa';

      // Executa as chamadas na API para cada despesa selecionada
      const updatedIds = new Set<string>();
      const failedErrors: string[] = [];
      for (const item of recorrenciaModal.items) {
        const res = await updateDespesaRecorrenciaTipo(sessionToken, {
          idCondominio: item.idCondominio,
          idDespesaOuRecorrente: item.id,
          novoTipo: validTipo,
          despesaRaw: item.ultimaDespesaRaw,
        });
        if (res.success) {
          updatedIds.add(item.id);
        } else {
          failedErrors.push(`${item.fornecedor}: ${res.error || 'falha ao atualizar'}`);
        }
      }

      if (updatedIds.size > 0) {
        if (validTipo === 'extraordinaria') {
          setRecorrentesApi((prev) => prev.filter((item) => !updatedIds.has(item.id)));
        } else {
          setRecorrentesApi((prev) =>
            prev.map((item) =>
              updatedIds.has(item.id)
                ? { ...item, tipoRecorrencia: validTipo }
                : item
            )
          );
        }
      }

      if (failedErrors.length > 0 && updatedIds.size === 0) {
        setRecorrenciaModal((prev) => ({
          ...prev,
          loading: false,
          error: failedErrors[0],
        }));
        return;
      }

      setRecorrenciaModal((prev) => ({
        ...prev,
        loading: false,
        error: failedErrors.length > 0 ? `Alguns itens falharam: ${failedErrors.join(' | ')}` : null,
        successMessage:
          validTipo === 'extraordinaria'
            ? `${updatedIds.size} ${
                updatedIds.size === 1 ? 'despesa removida' : 'despesas removidas'
              } da recorrência (marcada como Não Recorrente)!`
            : `Recorrência alterada com sucesso para ${updatedIds.size} ${
                updatedIds.size === 1 ? 'despesa' : 'despesas'
              }!`,
      }));

      // Re-sincroniza em segundo plano para refletir o estado real na Superlógica
      loadRecorrentesOficial();

      // Fecha o modal após 1.2s e limpa as seleções
      setTimeout(() => {
        setRecorrenciaModal({
          isOpen: false,
          items: [],
          novoTipo: 'recorrente_fixa',
          loading: false,
          error: null,
          successMessage: null,
        });
        setSelectedItemIds(new Set());
      }, 1200);
    } catch (err: any) {
      setRecorrenciaModal((prev) => ({
        ...prev,
        loading: false,
        error: err?.message || 'Falha ao atualizar tipo de recorrência.',
      }));
    }
  };

  // Resolve os dados completos (complemento, CNPJ/ID contato, conta analítica, grupo de saldo e tipo de documento do mês anterior)
  const buildPrefillForItem = async (
    item: DespesaRecorrentePendente
  ): Promise<PrefillRecurrentData> => {
    const targetComp =
      item.competenciaMesAno && /^\d{4}-\d{2}$/.test(item.competenciaMesAno)
        ? item.competenciaMesAno
        : item.dataVencimentoSugerida?.slice(0, 7) || competencia;

    // Garantir que apenas um código analítico válido (ex: "2.1.1") seja enviado ao formulário — nunca IDs internos como "15"
    let resolvedConta = isValidAnalyticalAccountCode(item.contaContabil)
      ? item.contaContabil.trim()
      : '';
    let resolvedDescConta = item.descricaoConta;

    const rawItemObj = (item.ultimaDespesaRaw || {}) as Record<string, any>;
    let resolvedIdContato = String(
      item.idContato ||
        rawItemObj.id_contato_con ||
        rawItemObj.ID_CONTATO_CON ||
        rawItemObj.id_favorecido_con ||
        rawItemObj.ID_FAVORECIDO_CON ||
        ''
    ).trim();
    let resolvedCpfCnpj = String(
      item.cpfCnpjFornecedor ||
        rawItemObj.st_cpf_con ||
        rawItemObj.ST_CPF_CON ||
        rawItemObj.st_cnpj_con ||
        rawItemObj.ST_CNPJ_CON ||
        rawItemObj.st_cpfcnpjrecebedor_con ||
        rawItemObj.ST_CPFCNPJRECEBEDOR_CON ||
        rawItemObj.st_cnpj_fav ||
        rawItemObj.ST_CNPJ_FAV ||
        ''
    ).trim();

    if (!resolvedConta && item.descricaoConta && !/^\d+$/.test(item.descricaoConta.trim())) {
      const normDesc = item.descricaoConta
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
      const matchedByName = (contas || []).find(
        (c) =>
          isValidAnalyticalAccountCode(c.codigo) &&
          (c.nome || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .trim() === normDesc
      );
      if (matchedByName) {
        resolvedConta = matchedByName.codigo;
        resolvedDescConta = matchedByName.nome;
      }
    }

    const knownCategoryNames = [
      resolvedDescConta || '',
      item.descricaoConta || '',
      ...(contas || []).map((c) => c.nome || ''),
    ].filter(Boolean);

    let resolvedComplemento = '';
    const rawApro0 = Array.isArray(rawItemObj.apropriacao) ? rawItemObj.apropriacao[0] : undefined;
    let resolvedIdGrupoSaldo = String(
      rawApro0?.id_gruposaldo_gs ??
        rawApro0?.ID_GRUPOSALDO_GS ??
        rawItemObj.id_gruposaldo_gs ??
        rawItemObj.ID_GRUPOSALDO_GS ??
        ''
    ).trim();
    let resolvedGrupoSaldo = String(
      rawApro0?.st_nomegruposaldo_gs ??
        rawApro0?.ST_NOMEGRUPOSALDO_GS ??
        rawItemObj.st_nomegruposaldo_gs ??
        rawItemObj.ST_NOMEGRUPOSALDO_GS ??
        ''
    ).trim();
    const firstRawParc = Array.isArray(rawItemObj.despesa_parcela)
      ? rawItemObj.despesa_parcela[0]
      : undefined;
    let resolvedTipoDocumento =
      resolveTipoDocumentoId(
        item.ultimoTipoDocumento ??
          rawItemObj.id_tipo_doc ??
          rawItemObj.ID_TIPO_DOC ??
          rawItemObj.id_tipodocumento_doc ??
          rawItemObj.ID_TIPODOCUMENTO_DOC ??
          firstRawParc?.id_tipo_doc ??
          firstRawParc?.ID_TIPO_DOC ??
          rawItemObj.st_tipo_doc ??
          rawItemObj.st_descricao_doc
      ) || '';

    const applyContactFromDespesa = (d: DespesaItem) => {
      const dId = String(
        d.idContato || d.raw?.id_contato_con || d.raw?.id_favorecido_con || ''
      ).trim();
      const dCnpj = String(
        d.cpfCnpjFornecedor ||
          d.raw?.st_cpf_con ||
          d.raw?.st_cnpj_con ||
          d.raw?.st_cpfcnpjrecebedor_con ||
          d.raw?.st_cnpj_fav ||
          ''
      ).trim();
      if (dId && /^\d+$/.test(dId)) {
        resolvedIdContato = dId;
      }
      if (dCnpj) {
        resolvedCpfCnpj = dCnpj;
      }
      const dNormalAp = (d.apropriacoes || []).find((a) => !a.especial);
      const dGsId = String(d.idGrupoSaldo || dNormalAp?.idGrupoSaldo || '').trim();
      const dGsNome = String(d.grupoSaldo || dNormalAp?.grupoSaldo || '').trim();
      if (dGsId) resolvedIdGrupoSaldo = dGsId;
      if (dGsNome) resolvedGrupoSaldo = dGsNome;
      const dTipoDoc = resolveTipoDocumentoId(
        d.tipoDocumento ||
          d.tipoDocumentoNome ||
          d.raw?.id_tipo_doc ||
          d.raw?.ID_TIPO_DOC ||
          d.raw?.st_tipo_doc ||
          d.raw?.st_descricao_doc
      );
      if (dTipoDoc) resolvedTipoDocumento = dTipoDoc;
    };

    const parseSafeAmount = (val: unknown): number => {
      if (val === null || val === undefined || val === '') return 0;
      if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
      const str = String(val).trim();
      if (!str) return 0;
      const cleaned = str.includes(',') && str.includes('.')
        ? str.replace(/\./g, '').replace(',', '.')
        : str.replace(',', '.');
      const num = parseFloat(cleaned);
      return Number.isFinite(num) ? num : 0;
    };
    const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

    // Extrai o valor BRUTO (antes de retenções de impostos e descontos) de um objeto raw da Superlógica
    const extractGrossFromRawObj = (
      raw: Record<string, any>,
      fallbackNet: number
    ): { value: number; confirmedGross: boolean } => {
      const firstParc = Array.isArray(raw.despesa_parcela) ? raw.despesa_parcela[0] : undefined;
      const totalNf = parseSafeAmount(
        raw.vl_valordocumento_des ??
          raw.VL_VALORDOCUMENTO_DES ??
          raw.vl_rv2_totalnf_des ??
          raw.VL_RV2_TOTALNF_DES ??
          raw.vl_documento_des ??
          raw.VL_DOCUMENTO_DES ??
          firstParc?.vl_valorbruto_pdes ??
          firstParc?.VL_VALORBRUTO_PDES ??
          raw.vl_valorbruto_pdes ??
          raw.VL_VALORBRUTO_PDES
      );
      if (totalNf > 0) {
        return { value: round2(totalNf), confirmedGross: true };
      }

      if (Array.isArray(raw.apropriacao) && raw.apropriacao.length > 0) {
        const normalAps = raw.apropriacao.filter(
          (ap: any) => String(ap?.fl_especial_apro ?? ap?.FL_ESPECIAL_APRO ?? '0') !== '1'
        );
        const apSum = round2(
          normalAps.reduce(
            (sum: number, ap: any) =>
              sum + parseSafeAmount(ap?.vl_valor_apro ?? ap?.VL_VALOR_APRO ?? ap?.vl_valor_pdes ?? ap?.VL_VALOR_PDES),
            0
          )
        );
        if (apSum > 0) {
          return {
            value: apSum,
            confirmedGross: apSum > fallbackNet + 0.005,
          };
        }
      }

      const retidoRaw = parseSafeAmount(raw.vl_rv2_valorretido_des ?? raw.VL_RV2_VALORRETIDO_DES);
      if (retidoRaw > 0 && fallbackNet > 0) {
        return { value: round2(fallbackNet + retidoRaw), confirmedGross: true };
      }

      return { value: fallbackNet, confirmedGross: false };
    };

    // Extrai o valor BRUTO de um DespesaItem completo (e opcionais retenções vinculadas)
    const extractGrossFromDespesa = (
      d: DespesaItem,
      linkedRets?: DespesaItem[]
    ): { value: number; confirmedGross: boolean } => {
      const isSingleParcel = !d.totalParcelas || d.totalParcelas <= 1;
      const basePrincipal = d.valorOriginal && d.valorOriginal > 0 ? d.valorOriginal : d.valor || 0;

      if (isSingleParcel && d.valorTotalNf && d.valorTotalNf > 0) {
        return { value: round2(d.valorTotalNf), confirmedGross: true };
      }

      if (isSingleParcel && Array.isArray(d.apropriacoes) && d.apropriacoes.length > 0) {
        const apSum = round2(
          d.apropriacoes
            .filter((a) => !a.especial)
            .reduce((sum, a) => sum + (Number(a.valor) || 0), 0)
        );
        if (apSum > 0 && apSum >= basePrincipal - 0.005) {
          return {
            value: apSum,
            confirmedGross: apSum > basePrincipal + 0.005 || Boolean(d.valorRetido && d.valorRetido > 0),
          };
        }
      }

      if (d.valorRetido && d.valorRetido > 0 && basePrincipal > 0) {
        return { value: round2(basePrincipal + d.valorRetido), confirmedGross: true };
      }

      if (linkedRets && linkedRets.length > 0 && basePrincipal > 0) {
        const retSum = round2(
          linkedRets
            .filter((r) => (r.reterImposto !== undefined ? r.reterImposto : true))
            .reduce((acc, r) => acc + Math.max(0, Number(r.valorRetido || r.valorOriginal || r.valor || 0)), 0)
        );
        if (retSum > 0) {
          return { value: round2(basePrincipal + retSum), confirmedGross: true };
        }
      }

      if (d.raw) {
        const fromRaw = extractGrossFromRawObj(d.raw, basePrincipal);
        if (fromRaw.confirmedGross && fromRaw.value > 0) {
          return fromRaw;
        }
      }

      return {
        value: round2(basePrincipal),
        confirmedGross: Boolean(d.valorOriginal && d.valorOriginal > (d.valor || 0) + 0.005),
      };
    };

    const baseUltimoValor = round2(item.ultimoValor || 0);
    const initialRawGross = extractGrossFromRawObj(rawItemObj, baseUltimoValor);
    let resolvedValorBruto = initialRawGross.value > 0 ? initialRawGross.value : baseUltimoValor;
    let hasConfirmedGross = initialRawGross.confirmedGross;

    const normMat = (s?: string) =>
      (s || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .toLowerCase()
        .trim();

    const itemMatNorm = normMat(item.consumoMatricula);
    const isSameMatriculaOrEmpty = (d: DespesaItem): boolean => {
      if (!itemMatNorm) return true;
      const r = d.raw || {};
      const dMatNorm = normMat(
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
      return !dMatNorm || dMatNorm === itemMatNorm;
    };

    const isDespesaCompatibleWithBaseValor = (d: DespesaItem): boolean => {
      if (baseUltimoValor <= 0) return true;
      const tol = 0.05;
      const principal = d.valorOriginal && d.valorOriginal > 0 ? d.valorOriginal : d.valor || 0;
      return (
        Math.abs((d.valor || 0) - baseUltimoValor) <= tol ||
        Math.abs(principal - baseUltimoValor) <= tol ||
        Boolean(d.valorTotalNf && Math.abs(d.valorTotalNf - baseUltimoValor) <= tol)
      );
    };

    const applyGrossCandidate = (
      candidate: { value: number; confirmedGross: boolean },
      options?: {
        fromExactOrigin?: boolean;
        checkedAuthoritativeRetentions?: boolean;
        sourceDespesa?: DespesaItem;
      }
    ) => {
      if (candidate.value <= 0) return;

      const sourceDesp = options?.sourceDespesa;
      if (sourceDesp && !isSameMatriculaOrEmpty(sourceDesp)) {
        return;
      }

      if (options?.fromExactOrigin) {
        if (candidate.confirmedGross) {
          resolvedValorBruto = candidate.value;
          hasConfirmedGross = true;
          return;
        }
        // Quando consultamos o detalhe oficial + retenções da despesa exata de origem e não há retenções,
        // o valor principal é o próprio valor bruto confirmado (evita que buscas heurísticas posteriores sobrescrevam).
        if (
          options.checkedAuthoritativeRetentions &&
          (baseUltimoValor <= 0 || Math.abs(candidate.value - baseUltimoValor) <= 0.05)
        ) {
          resolvedValorBruto = candidate.value;
          hasConfirmedGross = true;
        } else if (baseUltimoValor <= 0 && !hasConfirmedGross) {
          resolvedValorBruto = candidate.value;
        }
        return;
      }

      // Para correspondências heurísticas (não pelo ID exato de origem):
      // só altera o valor se item.ultimoValor estiver zerado OU se a despesa corresponder ao mesmo valor base
      // e revelar valor bruto confirmado (ex: contrato com retenções de impostos).
      if (baseUltimoValor <= 0) {
        if (candidate.confirmedGross) {
          resolvedValorBruto = candidate.value;
          hasConfirmedGross = true;
        } else if (!hasConfirmedGross && resolvedValorBruto <= 0) {
          resolvedValorBruto = candidate.value;
        }
        return;
      }

      if (sourceDesp && !isDespesaCompatibleWithBaseValor(sourceDesp)) {
        return;
      }

      if (candidate.confirmedGross) {
        resolvedValorBruto = candidate.value;
        hasConfirmedGross = true;
      }
    };

    const explicitOriginDespId = String(
      rawItemObj.id_despesa_des ??
        rawItemObj.ID_DESPESA_DES ??
        rawItemObj.idDespesa ??
        ''
    )
      .replace(/^[pd]_/, '')
      .trim();

    // 1. Prioridade absoluta: verificar se a despesa EXATA de origem já está na base local ou consultar seu detalhe oficial
    const localExactOrigin = explicitOriginDespId
      ? despesas.find(
          (d) =>
            String(d.idCondominio) === String(item.idCondominio) &&
            String(d.idDespesa || d.id || '')
              .replace(/^[pd]_/, '')
              .trim() === explicitOriginDespId &&
            isSameMatriculaOrEmpty(d)
        )
      : undefined;

    if (localExactOrigin) {
      if (!resolvedConta && isValidAnalyticalAccountCode(localExactOrigin.contaContabil)) {
        resolvedConta = localExactOrigin.contaContabil.trim();
        if (localExactOrigin.descricaoConta) resolvedDescConta = localExactOrigin.descricaoConta;
      }
      applyContactFromDespesa(localExactOrigin);
      resolvedComplemento = extractRealComplementFromDespesa(localExactOrigin, knownCategoryNames);

      const localLinkedRets = despesas.filter(
        (d) =>
          String(d.idOrigemRetencao || '').replace(/^[pd]_/, '').trim() === explicitOriginDespId &&
          String(d.idDespesa || d.id || '').replace(/^[pd]_/, '').trim() !== explicitOriginDespId
      );
      applyGrossCandidate(extractGrossFromDespesa(localExactOrigin, localLinkedRets), {
        fromExactOrigin: true,
        sourceDespesa: localExactOrigin,
      });
    }

    // 2. Se não havia match exato pelo ID de origem, tentar localizar o lançamento do mês anterior na base local
    const localPrevMatch = !localExactOrigin
      ? findPreviousLaunchForRecurrent(despesas, {
          idCondominio: item.idCondominio,
          fornecedor: item.fornecedor,
          idContato: resolvedIdContato || undefined,
          cpfCnpjFornecedor: resolvedCpfCnpj || undefined,
          contaContabil: resolvedConta,
          consumoMatricula: item.consumoMatricula,
          expectedIdDespesa: explicitOriginDespId || undefined,
          expectedValor: baseUltimoValor > 0 ? baseUltimoValor : undefined,
          expectedComplemento: item.complemento || undefined,
          targetCompetencia: targetComp,
          targetDateIso: item.dataVencimentoSugerida,
        })
      : undefined;

    if (localPrevMatch && isSameMatriculaOrEmpty(localPrevMatch)) {
      if (!resolvedConta && isValidAnalyticalAccountCode(localPrevMatch.contaContabil)) {
        resolvedConta = localPrevMatch.contaContabil.trim();
        if (localPrevMatch.descricaoConta) resolvedDescConta = localPrevMatch.descricaoConta;
      }
      applyContactFromDespesa(localPrevMatch);
      if (!resolvedComplemento) {
        resolvedComplemento = extractRealComplementFromDespesa(localPrevMatch, knownCategoryNames);
      }

      const localOriginId = String(localPrevMatch.idDespesa || localPrevMatch.id || '')
        .replace(/^[pd]_/, '')
        .trim();
      const localLinkedRets = localOriginId
        ? despesas.filter(
            (d) =>
              String(d.idOrigemRetencao || '').replace(/^[pd]_/, '').trim() === localOriginId &&
              String(d.idDespesa || d.id || '').replace(/^[pd]_/, '').trim() !== localOriginId
          )
        : [];
      applyGrossCandidate(extractGrossFromDespesa(localPrevMatch, localLinkedRets), {
        fromExactOrigin: Boolean(explicitOriginDespId && localOriginId === explicitOriginDespId),
        sourceDespesa: localPrevMatch,
      });
    }

    // 3. Consultar detalhe e retenções da despesa de origem para garantir valor bruto e metadados completos
    const rawDespId = explicitOriginDespId || String(localPrevMatch?.idDespesa ?? '').replace(/^[pd]_/, '').trim();
    const isRawDespIdExactOrigin = Boolean(explicitOriginDespId && rawDespId === explicitOriginDespId);

    if (
      (!hasConfirmedGross ||
        !resolvedComplemento ||
        !resolvedConta ||
        !resolvedIdContato ||
        !resolvedCpfCnpj ||
        !resolvedTipoDocumento) &&
      sessionToken &&
      /^\d+$/.test(rawDespId)
    ) {
      try {
        const shouldCheckRetentions = !hasConfirmedGross;
        const [detRes, retVincRes] = await Promise.all([
          fetchDespesaDetalhe(sessionToken, item.idCondominio, rawDespId).catch(() => ({
            despesa: undefined,
          })),
          shouldCheckRetentions
            ? fetchRetencoesVinculadas(
                sessionToken,
                item.idCondominio,
                rawDespId,
                localExactOrigin?.dataDespesa || localPrevMatch?.dataDespesa || item.ultimaDataDespesa,
                localExactOrigin?.vencimento ||
                  localPrevMatch?.vencimento ||
                  item.ultimoVencimento ||
                  item.dataVencimentoSugerida
              ).catch(() => ({ retencoes: [] as DespesaItem[] }))
            : Promise.resolve({ retencoes: [] as DespesaItem[] }),
        ]);

        if (detRes.despesa && isSameMatriculaOrEmpty(detRes.despesa)) {
          if (!resolvedConta && isValidAnalyticalAccountCode(detRes.despesa.contaContabil)) {
            resolvedConta = detRes.despesa.contaContabil.trim();
            if (detRes.despesa.descricaoConta) resolvedDescConta = detRes.despesa.descricaoConta;
          }
          applyContactFromDespesa(detRes.despesa);
          if (!resolvedComplemento) {
            resolvedComplemento = extractRealComplementFromDespesa(detRes.despesa, knownCategoryNames);
          }
          applyGrossCandidate(extractGrossFromDespesa(detRes.despesa, retVincRes.retencoes), {
            fromExactOrigin: isRawDespIdExactOrigin,
            checkedAuthoritativeRetentions: shouldCheckRetentions,
            sourceDespesa: detRes.despesa,
          });
        } else if (
          isRawDespIdExactOrigin &&
          retVincRes.retencoes &&
          retVincRes.retencoes.length > 0 &&
          resolvedValorBruto > 0
        ) {
          const retSum = round2(
            retVincRes.retencoes
              .filter((r) => (r.reterImposto !== undefined ? r.reterImposto : true))
              .reduce((acc, r) => acc + Math.max(0, Number(r.valorRetido || r.valorOriginal || r.valor || 0)), 0)
          );
          if (retSum > 0) {
            applyGrossCandidate(
              { value: round2(resolvedValorBruto + retSum), confirmedGross: true },
              { fromExactOrigin: true }
            );
          }
        }
      } catch {
        // fallback silencioso para a busca por período abaixo
      }
    }

    // 4. Se ainda faltar valor bruto, complemento, CNPJ/idContato ou tipo de documento do mês anterior, buscar os 2 meses anteriores
    if (
      (!hasConfirmedGross || !resolvedComplemento || !resolvedIdContato || !resolvedCpfCnpj || !resolvedTipoDocumento) &&
      sessionToken &&
      item.idCondominio
    ) {
      try {
        const prevComp1 = getPreviousCompetencia(targetComp);
        const prevComp2 = getPreviousCompetencia(prevComp1);
        const [p1Y, p1M] = prevComp1.split('-').map(Number);
        const lastDayPrev1 = new Date(p1Y, p1M, 0).getDate();
        const dtInicioPrev = `${prevComp2}-01`;
        const dtFimPrev = `${prevComp1}-${String(lastDayPrev1).padStart(2, '0')}`;

        const prevRes = await fetchDespesas(sessionToken, item.idCondominio, {
          dtInicio: dtInicioPrev,
          dtFim: dtFimPrev,
          comStatus: 'todas',
          itensPorPagina: 100,
          fetchAllPages: false,
        });

        if (prevRes.despesas && prevRes.despesas.length > 0) {
          const apiPrevMatch = findPreviousLaunchForRecurrent(prevRes.despesas, {
            idCondominio: item.idCondominio,
            fornecedor: item.fornecedor,
            idContato: resolvedIdContato || undefined,
            cpfCnpjFornecedor: resolvedCpfCnpj || undefined,
            contaContabil: resolvedConta,
            consumoMatricula: item.consumoMatricula,
            expectedIdDespesa: explicitOriginDespId || undefined,
            expectedValor: baseUltimoValor > 0 ? baseUltimoValor : undefined,
            expectedComplemento: item.complemento || undefined,
            targetCompetencia: targetComp,
            targetDateIso: item.dataVencimentoSugerida,
          });

          if (apiPrevMatch && isSameMatriculaOrEmpty(apiPrevMatch)) {
            if (!resolvedConta && isValidAnalyticalAccountCode(apiPrevMatch.contaContabil)) {
              resolvedConta = apiPrevMatch.contaContabil.trim();
              if (apiPrevMatch.descricaoConta) resolvedDescConta = apiPrevMatch.descricaoConta;
            }
            applyContactFromDespesa(apiPrevMatch);
            if (!resolvedComplemento) {
              resolvedComplemento = extractRealComplementFromDespesa(apiPrevMatch, knownCategoryNames);
            }
            const prevMatchId = String(apiPrevMatch.idDespesa || apiPrevMatch.id || '')
              .replace(/^[pd]_/, '')
              .trim();
            const isApiMatchExactOrigin = Boolean(explicitOriginDespId && prevMatchId === explicitOriginDespId);
            const prevLinkedRets = prevMatchId
              ? prevRes.despesas.filter(
                  (d) =>
                    String(d.idOrigemRetencao || '').replace(/^[pd]_/, '').trim() === prevMatchId &&
                    String(d.idDespesa || d.id || '').replace(/^[pd]_/, '').trim() !== prevMatchId
                )
              : [];
            applyGrossCandidate(extractGrossFromDespesa(apiPrevMatch, prevLinkedRets), {
              fromExactOrigin: isApiMatchExactOrigin,
              sourceDespesa: apiPrevMatch,
            });

            if (
              !hasConfirmedGross &&
              /^\d+$/.test(prevMatchId) &&
              prevMatchId !== rawDespId &&
              (isApiMatchExactOrigin || isDespesaCompatibleWithBaseValor(apiPrevMatch))
            ) {
              const [detPrevRes, retPrevRes] = await Promise.all([
                fetchDespesaDetalhe(sessionToken, item.idCondominio, prevMatchId).catch(() => ({
                  despesa: undefined,
                })),
                fetchRetencoesVinculadas(
                  sessionToken,
                  item.idCondominio,
                  prevMatchId,
                  apiPrevMatch.dataDespesa,
                  apiPrevMatch.vencimento
                ).catch(() => ({ retencoes: [] as DespesaItem[] })),
              ]);
              if (detPrevRes.despesa && isSameMatriculaOrEmpty(detPrevRes.despesa)) {
                applyGrossCandidate(extractGrossFromDespesa(detPrevRes.despesa, retPrevRes.retencoes), {
                  fromExactOrigin: isApiMatchExactOrigin,
                  checkedAuthoritativeRetentions: isApiMatchExactOrigin,
                  sourceDespesa: detPrevRes.despesa,
                });
              }
            }
          }
        }
      } catch {
        // prossegue sem travar o lançamento
      }
    }

    // 4. Último recurso: usar item.complemento SOMENTE se for diferente do nome da conta categoria
    if (
      !resolvedComplemento &&
      item.complemento &&
      !isComplementEqualToCategory(item.complemento, resolvedDescConta, knownCategoryNames)
    ) {
      resolvedComplemento = item.complemento.trim();
    }

    const exactRecurrentKey = getRecurrentOccurrenceKey({
      ...item,
      competenciaMesAno: targetComp,
    });

    // Garantir data de vencimento ISO válida
    let vencimentoIso = item.dataVencimentoSugerida;
    if (!vencimentoIso || !/^\d{4}-\d{2}-\d{2}$/.test(vencimentoIso)) {
      const [ymY, ymM] = targetComp.split('-').map(Number);
      const lastDay = ymY && ymM ? new Date(ymY, ymM, 0).getDate() : 28;
      const safeDay = Math.min(Math.max(item.diaVencimentoPrevisto || 10, 1), lastDay);
      vencimentoIso = `${targetComp}-${String(safeDay).padStart(2, '0')}`;
    }

    return {
      idCondominio: item.idCondominio,
      condominioNome: item.condominioNome,
      fornecedor: item.fornecedor,
      idContato: resolvedIdContato || undefined,
      cpfCnpjFornecedor: resolvedCpfCnpj || undefined,
      contaContabil: resolvedConta,
      descricaoConta: resolvedDescConta,
      complemento: resolvedComplemento,
      idGrupoSaldo: resolvedIdGrupoSaldo || undefined,
      grupoSaldo: resolvedGrupoSaldo || undefined,
      tipoRecorrencia: item.tipoRecorrencia,
      valorSugerido: resolvedValorBruto,
      vencimentoSugerido: vencimentoIso,
      formaPagamentoId: item.ultimaFormaPagamento || '0',
      tipoDocumentoId: resolvedTipoDocumento || undefined,
      consumoMatricula: item.consumoMatricula,
      unidadeConsumo: item.unidadeConsumo,
      totalConsumo: item.totalConsumo,
      diasConsumo: item.diasConsumo,
      codigoInstalacao: item.codigoInstalacao,
      sourceRecurrentId: item.id,
      sourceRecurrentKey: exactRecurrentKey,
      sourceCompetencia: targetComp,
    };
  };

  // Disparar lançamento individual no formulário
  const handleStartLaunch = async (item: DespesaRecorrentePendente) => {
    if (launchingItemId) return;
    setLaunchingItemId(item.id);
    try {
      const prefill = await buildPrefillForItem(item);
      onLaunchRecurrent(prefill);
    } finally {
      setLaunchingItemId(null);
    }
  };

  // Lançar item(ns) marcado(s): 1 item abre o formulário; 2+ itens abre modal de lançamento múltiplo em lote
  const handleLaunchSelected = async () => {
    if (selectedDisplayedItems.length === 0) return;

    if (selectedDisplayedItems.length === 1) {
      await handleStartLaunch(selectedDisplayedItems[0]);
      return;
    }

    const targets = [...selectedDisplayedItems];
    setBulkLaunchModal({
      isOpen: true,
      preparing: true,
      preparedCount: 0,
      totalToPrepare: targets.length,
      rows: [],
      submitting: false,
      finished: false,
    });

    const preparedRows: BulkLaunchRow[] = [];
    for (let i = 0; i < targets.length; i++) {
      const it = targets[i];
      const prefill = await buildPrefillForItem(it);
      preparedRows.push({
        item: it,
        prefill,
        vencimento: prefill.vencimentoSugerido || '',
        valorText: prefill.valorSugerido > 0 ? formatMoneyBR(prefill.valorSugerido) : '',
        status: 'pending',
      });
      setBulkLaunchModal((prev) => ({
        ...prev,
        preparedCount: i + 1,
      }));
    }

    setBulkLaunchModal((prev) => ({
      ...prev,
      preparing: false,
      rows: preparedRows,
    }));
  };

  const handleConfirmBulkLaunch = async () => {
    if (bulkLaunchModal.submitting || bulkLaunchModal.preparing) return;
    const rowsSnapshot = [...bulkLaunchModal.rows];
    if (rowsSnapshot.length === 0) return;

    setBulkLaunchModal((prev) => ({ ...prev, submitting: true, finished: false }));

    let anySucceeded = false;

    for (let i = 0; i < rowsSnapshot.length; i++) {
      const row = rowsSnapshot[i];
      if (row.status === 'success') continue;

      const valorNum = parseMoneyBR(row.valorText);
      const vencimentoIso = row.vencimento.trim();
      const contaCod = String(row.prefill.contaContabil || '').trim();

      if (!isValidAnalyticalAccountCode(contaCod)) {
        setBulkLaunchModal((prev) => ({
          ...prev,
          rows: prev.rows.map((r, idx) =>
            idx === i
              ? {
                  ...r,
                  status: 'error',
                  errorMsg: 'Conta categoria não identificada. Lance este item individualmente.',
                }
              : r
          ),
        }));
        continue;
      }

      if (valorNum <= 0) {
        setBulkLaunchModal((prev) => ({
          ...prev,
          rows: prev.rows.map((r, idx) =>
            idx === i ? { ...r, status: 'error', errorMsg: 'Informe um valor maior que zero.' } : r
          ),
        }));
        continue;
      }

      if (!/^\d{4}-\d{2}-\d{2}$/.test(vencimentoIso)) {
        setBulkLaunchModal((prev) => ({
          ...prev,
          rows: prev.rows.map((r, idx) =>
            idx === i ? { ...r, status: 'error', errorMsg: 'Data de vencimento inválida.' } : r
          ),
        }));
        continue;
      }

      setBulkLaunchModal((prev) => ({
        ...prev,
        rows: prev.rows.map((r, idx) =>
          idx === i ? { ...r, status: 'launching', errorMsg: undefined } : r
        ),
      }));

      let flRec: number = -1;
      if (row.prefill.tipoRecorrencia === 'recorrente_fixa') flRec = 1;
      else if (row.prefill.tipoRecorrencia === 'recorrente_variavel') flRec = 2;
      else if (row.prefill.tipoRecorrencia === 'sindico') flRec = 3;

      const grupoSaldo = resolveGrupoSaldo(row.prefill.idGrupoSaldo || row.prefill.grupoSaldo);
      const hasConsumo = Boolean(
        row.prefill.consumoMatricula ||
          row.prefill.diasConsumo ||
          row.prefill.totalConsumo ||
          row.prefill.codigoInstalacao
      );

      try {
        const res = await submitDespesa(sessionToken, {
          origemAuditoria: 'recorrente_lote',
          ID_CONDOMINIO_COND: row.prefill.idCondominio,
          ID_PLANODECONTAS_PLC: contaCod,
          ID_CONTATO_CON: row.prefill.idContato || undefined,
          ID_FAVORECIDO_CON: row.prefill.idContato || undefined,
          ST_CPF_CON: row.prefill.cpfCnpjFornecedor || undefined,
          ST_CNPJ_CON: row.prefill.cpfCnpjFornecedor || undefined,
          ST_NOME_CON: row.prefill.fornecedor,
          ST_NOMERECEBEDOR_FAV: row.prefill.fornecedor,
          ST_CONTA_CONT: contaCod,
          ST_DESCRICAO_CONT: row.prefill.descricaoConta || contaCod,
          ST_DESCRICAO_DES: row.prefill.complemento || row.prefill.descricaoConta || contaCod,
          VL_VALOR_DES: valorNum.toFixed(2),
          VL_VALORDOCUMENTO_DES: valorNum.toFixed(2),
          DT_VENCIMENTO_DES: vencimentoIso,
          DT_DESPESA_DES: vencimentoIso,
          ID_FORMA_PAG: row.prefill.formaPagamentoId || '0',
          ID_FORMAPAGAMENTO_FPG: row.prefill.formaPagamentoId || '0',
          ID_TIPO_DOC: row.prefill.tipoDocumentoId || '1',
          FL_RECORRENTE_DES: flRec,
          FL_RECORRENTEMANUAL_DES: flRec === 1 || flRec === 2 ? 1 : 0,
          ID_GRUPOSALDO_GS: grupoSaldo.id,
          ST_NOMEGRUPOSALDO_GS: grupoSaldo.nome,
          apropriacoes: [
            {
              conta: contaCod,
              descricao: row.prefill.descricaoConta || contaCod,
              complemento: row.prefill.complemento || '',
              valor: valorNum,
              idGrupoSaldo: grupoSaldo.id,
              grupoSaldo: grupoSaldo.nome,
            },
          ],
          consumoMatricula: row.prefill.consumoMatricula || undefined,
          unidadeConsumo: hasConsumo ? row.prefill.unidadeConsumo || 'M³' : undefined,
          diasConsumo: row.prefill.diasConsumo || undefined,
          totalConsumo: row.prefill.totalConsumo || undefined,
          codigoInstalacao: row.prefill.codigoInstalacao || undefined,
        });

        if (res.error) {
          setBulkLaunchModal((prev) => ({
            ...prev,
            rows: prev.rows.map((r, idx) =>
              idx === i ? { ...r, status: 'error', errorMsg: res.error } : r
            ),
          }));
        } else {
          anySucceeded = true;
          const respData = Array.isArray(res.data) ? res.data[0] : res.data;
          const createdId = respData?.id_despesa || respData?.id_despesa_des || respData?.id;

          if (row.prefill.sourceRecurrentKey && row.prefill.sourceCompetencia) {
            markRecurrentOccurrenceLaunched({
              key: row.prefill.sourceRecurrentKey,
              idCondominio: row.prefill.idCondominio,
              fornecedor: row.prefill.fornecedor,
              competencia: row.prefill.sourceCompetencia,
              createdDespesaId: createdId ? String(createdId) : undefined,
            });
          }

          setSelectedItemIds((prev) => {
            const next = new Set(prev);
            next.delete(row.item.id);
            return next;
          });

          setBulkLaunchModal((prev) => ({
            ...prev,
            rows: prev.rows.map((r, idx) =>
              idx === i ? { ...r, status: 'success', errorMsg: undefined } : r
            ),
          }));
        }
      } catch (err: any) {
        setBulkLaunchModal((prev) => ({
          ...prev,
          rows: prev.rows.map((r, idx) =>
            idx === i
              ? { ...r, status: 'error', errorMsg: err?.message || 'Erro ao lançar despesa.' }
              : r
          ),
        }));
      }
    }

    if (anySucceeded) {
      const freshMap = getLaunchedRecurrentMap();
      setLaunchedMap(freshMap);
      clearSuperlogicaCache();
      onRefresh();
      loadRecorrentesOficial();
    }

    setBulkLaunchModal((prev) => ({ ...prev, submitting: false, finished: true }));
  };

  const activeCondominioObj = condominios.find((c) => String(c.id) === String(selectedCondominioId));
  const activeCondominioNome = activeCondominioObj?.nome || `Condomínio #${selectedCondominioId}`;

  return (
    <div className="space-y-5 animate-in fade-in duration-200">
      {/* ============================================================ */}
      {/* TOP HEADER & MONTH PERIOD SELECTOR (Estilo Despesas) */}
      {/* ============================================================ */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-5 sm:p-6 shadow-xs">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-xl bg-purple-600/10 text-purple-700 flex items-center justify-center shrink-0 border border-purple-200/60 shadow-2xs">
              <Repeat className="w-6 h-6" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl font-bold text-slate-900 tracking-tight">
                  Despesas Recorrentes Não Lançadas
                </h1>
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-900 border border-amber-300">
                  {totalPendingCount} {totalPendingCount === 1 ? 'pendência' : 'pendências'}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Exibindo pendências do {activeCondominioNome}
              </p>
            </div>
          </div>

          {/* Botão Nova Despesa logo acima dos botões de troca de referência */}
          <div className="flex flex-col items-start lg:items-end gap-2 self-start lg:self-center">
            {onOpenNewExpense && (
              <button
                type="button"
                onClick={onOpenNewExpense}
                className="px-3.5 py-2 text-xs font-semibold text-white bg-[#10B981] hover:bg-[#059669] rounded-xl transition-colors shadow-2xs inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                <span>Nova Despesa</span>
              </button>
            )}

            {/* Navegação rápida por competência mensal (< Out/2026 | Nov/2026 | Dez/2026 >) */}
            <div className="flex items-center gap-1.5">
              <div className="inline-flex items-center rounded-lg border border-slate-200 bg-white overflow-hidden divide-x divide-slate-200">
                <button
                  type="button"
                  onClick={() => navigateMonth(-1)}
                  className="px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors inline-flex items-center gap-1 cursor-pointer whitespace-nowrap tabular-nums"
                  title="Filtrar mês anterior"
                >
                  <ChevronLeft className="w-3.5 h-3.5 text-slate-400" />
                  <span>{formatShortMonthLabel(activeMonthRef.year, activeMonthRef.month - 1)}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowDateControls((prev) => !prev)}
                  className={`px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
                    showDateControls
                      ? 'bg-blue-100 text-blue-800'
                      : 'bg-blue-50 text-blue-700 hover:bg-blue-100/70'
                  }`}
                  title="Clique para abrir opções de período personalizado"
                >
                  {formatShortMonthLabel(activeMonthRef.year, activeMonthRef.month)}
                </button>

                <button
                  type="button"
                  onClick={() => navigateMonth(1)}
                  className="px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors inline-flex items-center gap-1 cursor-pointer whitespace-nowrap tabular-nums"
                  title="Filtrar próximo mês"
                >
                  <span>{formatShortMonthLabel(activeMonthRef.year, activeMonthRef.month + 1)}</span>
                  <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                </button>
              </div>

              {datePreset !== 'mes_atual' && (
                <button
                  type="button"
                  onClick={() => {
                    applyDatePreset('mes_atual');
                    setShowDateControls(false);
                  }}
                  className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                  title="Voltar para o mês atual"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Painel Expansível de Período Personalizado (igual à página Despesas) */}
      {showDateControls && (
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden animate-in fade-in duration-150">
          <div className="p-4 bg-white space-y-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-semibold text-slate-400 mr-1 uppercase tracking-wider">
                Atalhos:
              </span>
              {(
                [
                  { id: 'mes_anterior', label: 'Mês Anterior' },
                  { id: 'mes_atual', label: 'Mês Atual' },
                  { id: 'proximo_mes', label: 'Próximo Mês' },
                ] as const
              ).map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => applyDatePreset(preset.id)}
                  className={`px-2.5 py-1 text-xs rounded-lg font-medium transition-colors cursor-pointer ${
                    datePreset === preset.id
                      ? 'bg-blue-600 text-white shadow-xs'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-end gap-3 pt-2 border-t border-slate-100">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Data Inicial
                </label>
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => {
                    setStartDate(e.target.value);
                    setDatePreset('custom');
                  }}
                  className="px-3 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-600 focus:bg-white focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Data Final
                </label>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => {
                    setEndDate(e.target.value);
                    setDatePreset('custom');
                  }}
                  className="px-3 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-600 focus:bg-white focus:outline-none"
                />
              </div>

              <button
                type="button"
                onClick={handleApplyCustomDateNow}
                className="px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-semibold transition-colors cursor-pointer shadow-2xs flex items-center gap-1.5"
              >
                <CalendarDays className="w-3.5 h-3.5" />
                <span>Aplicar</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ============================================================ */}
      {/* FILTER CONTROLS BAR: Busca & Forma de Pagamento */}
      {/* ============================================================ */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-5 shadow-xs space-y-3">
        {/* SEARCH AND FORMA DE PAGAMENTO ROW */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          {/* Quick Search com botão Limpar */}
          <div className="relative flex-1 max-w-md flex items-center">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 pointer-events-none" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  if (searchDebounceTimerRef.current) {
                    clearTimeout(searchDebounceTimerRef.current);
                    searchDebounceTimerRef.current = null;
                  }
                  setDebouncedSearchTerm(searchTerm);
                }
              }}
              placeholder="Buscar por fornecedor, CNPJ/CPF, complemento ou conta..."
              className="w-full text-xs bg-slate-50 border border-slate-200 rounded-xl pl-8 pr-16 py-2 focus:ring-2 focus:ring-blue-500 focus:bg-white focus:outline-none"
            />
            <button
              type="button"
              onClick={() => {
                if (searchDebounceTimerRef.current) {
                  clearTimeout(searchDebounceTimerRef.current);
                  searchDebounceTimerRef.current = null;
                }
                setDebouncedSearchTerm('');
                setSearchTerm('');
                if (selectedFormasPag.size < FORMAS_PAGAMENTO.length) {
                  selectAllFormasPag();
                }
              }}
              disabled={!searchTerm && selectedFormasPag.size === FORMAS_PAGAMENTO.length}
              className={`absolute right-2.5 text-xs font-medium px-1.5 py-0.5 rounded transition-colors ${
                searchTerm || selectedFormasPag.size < FORMAS_PAGAMENTO.length
                  ? 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/70 cursor-pointer'
                  : 'text-slate-400 cursor-default'
              }`}
              title="Limpar busca e filtros"
            >
              Limpar
            </button>
          </div>

          {/* Forma de Pagamento Toggle */}
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setIsFormaPagDropdownOpen((prev) => !prev)}
              className="flex items-center gap-1.5 text-xs font-bold text-slate-700 hover:text-blue-600 transition-colors cursor-pointer"
            >
              <CreditCard className="w-3.5 h-3.5 text-slate-500" />
              <span className="uppercase tracking-wider text-[11px]">FORMA DE PAGAMENTO</span>
              <span className="text-[10px] bg-slate-100 text-slate-600 font-bold px-1.5 py-0.2 rounded">
                {selectedFormasPag.size} de {FORMAS_PAGAMENTO.length}
              </span>
              {isFormaPagDropdownOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>

            {isFormaPagDropdownOpen && (
              <div className="flex items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={selectAllFormasPag}
                  className="text-blue-600 hover:underline font-semibold cursor-pointer"
                >
                  Marcar todos
                </button>
                <span className="text-slate-300">•</span>
                <button
                  type="button"
                  onClick={selectNoneFormasPag}
                  className="text-rose-600 hover:underline font-semibold cursor-pointer"
                >
                  Nenhum
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Formas de Pagamento Checkbox Matrix */}
        {isFormaPagDropdownOpen && (
          <div className="mt-2 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2 p-3 bg-slate-50 rounded-xl border border-slate-200/80 animate-in fade-in duration-100">
            {FORMAS_PAGAMENTO.map((forma) => {
              const isChecked = selectedFormasPag.has(forma.id);
              return (
                <label
                  key={forma.id}
                  className="flex items-center gap-2 text-xs text-slate-700 hover:text-slate-900 cursor-pointer select-none"
                >
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onChange={() => toggleFormaPag(forma.id)}
                    className="w-3.5 h-3.5 text-purple-600 rounded border-slate-300 focus:ring-purple-500 cursor-pointer"
                  />
                  <span className="truncate">{forma.nome}</span>
                </label>
              );
            })}
          </div>
        )}
      </div>

      {/* ============================================================ */}
      {/* SUPERLÓGICA CONDOR TABS & BULK ACTION BAR */}
      {/* ============================================================ */}
      <div className="bg-white border border-slate-200/90 rounded-2xl shadow-xs overflow-hidden">
        {/* Tabs Bar matching Superlógica Condor style */}
        <div className="border-b border-slate-200 px-4 pt-3 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70">
          <div className="flex items-center gap-1 overflow-x-auto">
            <button
              type="button"
              onClick={() => setActiveTab('todas')}
              className={`px-4 py-2 text-xs font-bold rounded-t-xl transition-colors cursor-pointer border-b-2 flex items-center gap-2 ${
                activeTab === 'todas'
                  ? 'border-purple-600 text-purple-700 bg-white shadow-2xs'
                  : 'border-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
            >
              <span>Todas</span>
              <span
                className={`px-2 py-0.2 rounded-full text-[10px] font-extrabold ${
                  hasActiveFilter
                    ? filteredCountTodas > 0
                      ? 'bg-purple-100 text-purple-800'
                      : 'bg-slate-100 text-slate-400'
                    : 'bg-slate-200 text-slate-700'
                }`}
              >
                {hasActiveFilter ? `${filteredCountTodas}/${totalPendingCount}` : totalPendingCount}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('fixas')}
              className={`px-4 py-2 text-xs font-bold rounded-t-xl transition-colors cursor-pointer border-b-2 flex items-center gap-2 ${
                activeTab === 'fixas'
                  ? 'border-purple-600 text-purple-700 bg-white shadow-2xs'
                  : 'border-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
            >
              <span>Recorrente fixa</span>
              <span
                className={`px-2 py-0.2 rounded-full text-[10px] font-extrabold ${
                  hasActiveFilter
                    ? filteredCountFixas > 0
                      ? 'bg-purple-100 text-purple-800'
                      : 'bg-slate-100 text-slate-400'
                    : 'bg-amber-100 text-amber-900'
                }`}
              >
                {hasActiveFilter ? `${filteredCountFixas}/${countFixas}` : countFixas}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('variaveis')}
              className={`px-4 py-2 text-xs font-bold rounded-t-xl transition-colors cursor-pointer border-b-2 flex items-center gap-2 ${
                activeTab === 'variaveis'
                  ? 'border-purple-600 text-purple-700 bg-white shadow-2xs'
                  : 'border-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
            >
              <span>Recorrente variável</span>
              <span
                className={`px-2 py-0.2 rounded-full text-[10px] font-extrabold ${
                  hasActiveFilter
                    ? filteredCountVariaveis > 0
                      ? 'bg-purple-100 text-purple-800'
                      : 'bg-slate-100 text-slate-400'
                    : 'bg-amber-100 text-amber-900'
                }`}
              >
                {hasActiveFilter ? `${filteredCountVariaveis}/${countVariaveis}` : countVariaveis}
              </span>
            </button>
          </div>

          <div className="text-xs text-slate-500 pb-2 sm:pb-0">
            Total exibido: <strong className="text-slate-900">{totalValorDisplayed.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}</strong>
          </div>
        </div>

        {/* Table Column Headers */}
        <div className="grid grid-cols-12 gap-2 px-4 py-2.5 bg-slate-100/60 border-b border-slate-200 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
          <div className="col-span-1 flex items-center">
            <input
              type="checkbox"
              checked={
                displayedItems.length > 0 && selectedDisplayedItems.length === displayedItems.length
              }
              onChange={handleToggleSelectAll}
              className="w-4 h-4 rounded text-purple-600 border-slate-300 focus:ring-purple-500 cursor-pointer"
            />
          </div>
          <div className="col-span-2">Vencimento</div>
          <div className="col-span-6 sm:col-span-7">Despesa & Fornecedor</div>
          <div className="col-span-3 sm:col-span-2 text-right">Valor (R$)</div>
        </div>

        {/* Items List */}
        <div className="divide-y divide-slate-100">
          {loadingApi ? (
            <div className="p-12 text-center">
              <div className="w-8 h-8 border-2 border-purple-600/30 border-t-purple-600 rounded-full animate-spin mx-auto mb-3" />
              <p className="text-xs font-bold text-slate-700">Carregando despesas recorrentes da Superlógica...</p>
              <p className="text-[11px] text-slate-400 mt-0.5">Consultando endpoint oficial de despesas recorrentes</p>
            </div>
          ) : apiError ? (
            <div className="p-10 text-center">
              <p className="text-xs font-bold text-rose-600">{apiError}</p>
              <button
                type="button"
                onClick={loadRecorrentesOficial}
                className="mt-3 px-3 py-1.5 bg-rose-50 text-rose-700 text-xs font-bold rounded-lg border border-rose-200 hover:bg-rose-100 cursor-pointer"
              >
                Tentar novamente
              </button>
            </div>
          ) : displayedItems.length === 0 ? (() => {
            const otherTabsWithMatches: Array<{ tab: TabType; label: string; count: number }> = [];
            if (activeTab !== 'fixas' && filteredCountFixas > 0) {
              otherTabsWithMatches.push({ tab: 'fixas', label: 'Recorrente fixa', count: filteredCountFixas });
            }
            if (activeTab !== 'variaveis' && filteredCountVariaveis > 0) {
              otherTabsWithMatches.push({ tab: 'variaveis', label: 'Recorrente variável', count: filteredCountVariaveis });
            }

            if (hasActiveFilter && otherTabsWithMatches.length > 0) {
              return (
                <div className="p-12 text-center">
                  <div className="w-12 h-12 rounded-full bg-purple-50 text-purple-600 flex items-center justify-center mx-auto mb-3">
                    <Search className="w-5 h-5" />
                  </div>
                  <h3 className="text-sm font-bold text-slate-800">
                    {filteredCountTodas === 1
                      ? 'Há 1 despesa correspondente em outra aba'
                      : `Há ${filteredCountTodas} despesas correspondentes em outras abas`}
                  </h3>
                  <p className="text-xs text-slate-500 max-w-md mx-auto mt-1">
                    {effectiveSearchTerm.trim()
                      ? `A busca "${effectiveSearchTerm.trim()}" encontrou pendências fora desta aba.`
                      : 'Os filtros aplicados encontraram pendências fora desta aba.'}
                  </p>
                  <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                    {otherTabsWithMatches.map((entry) => (
                      <button
                        key={entry.tab}
                        type="button"
                        onClick={() => setActiveTab(entry.tab)}
                        className="px-3.5 py-1.5 text-xs font-semibold text-white bg-purple-600 hover:bg-purple-700 rounded-lg transition-colors cursor-pointer"
                      >
                        Ver em {entry.label} ({entry.count})
                      </button>
                    ))}
                    {otherTabsWithMatches.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setActiveTab('todas')}
                        className="px-3.5 py-1.5 text-xs font-semibold text-purple-700 bg-purple-50 hover:bg-purple-100 border border-purple-200 rounded-lg transition-colors cursor-pointer"
                      >
                        Ver em Todas ({filteredCountTodas})
                      </button>
                    )}
                  </div>
                </div>
              );
            }

            if (hasActiveFilter && totalPendingCount > 0) {
              return (
                <div className="p-12 text-center">
                  <div className="w-12 h-12 rounded-full bg-slate-100 text-slate-500 flex items-center justify-center mx-auto mb-3">
                    <Search className="w-5 h-5" />
                  </div>
                  <h3 className="text-sm font-bold text-slate-800">
                    {effectiveSearchTerm.trim()
                      ? `Nenhuma pendência para "${effectiveSearchTerm.trim()}" neste condomínio`
                      : 'Nenhuma despesa encontrada para os filtros selecionados'}
                  </h3>
                  <p className="text-xs text-slate-500 max-w-md mx-auto mt-1">
                    {effectiveSearchTerm.trim()
                      ? `A busca permanece ativa para você continuar nos próximos condomínios. Ainda há ${totalPendingCount} ${
                          totalPendingCount === 1 ? 'outra despesa pendente' : 'outras despesas pendentes'
                        } neste período.`
                      : `Ainda há ${totalPendingCount} ${
                          totalPendingCount === 1 ? 'despesa pendente' : 'despesas pendentes'
                        } ocultadas pelo filtro de forma de pagamento.`}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      if (searchDebounceTimerRef.current) {
                        clearTimeout(searchDebounceTimerRef.current);
                        searchDebounceTimerRef.current = null;
                      }
                      setDebouncedSearchTerm('');
                      setSearchTerm('');
                      selectAllFormasPag();
                    }}
                    className="mt-4 px-3.5 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
                  >
                    Limpar filtros ({totalPendingCount})
                  </button>
                </div>
              );
            }

            return (
              <div className="p-12 text-center">
                <div className="w-12 h-12 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center mx-auto mb-3">
                  <CheckCircle2 className="w-6 h-6" />
                </div>
                <h3 className="text-sm font-bold text-slate-800">
                  Nenhuma despesa recorrente pendente nesta categoria!
                </h3>
                <p className="text-xs text-slate-500 max-w-md mx-auto mt-1">
                  Todas as despesas recorrentes programadas para este período já foram lançadas ou não há contratos cadastrados para os filtros selecionados.
                </p>
              </div>
            );
          })() : (
            <div ref={listContainerRef} className="divide-y divide-slate-100">
              {paginatedItems.map((item) => {
              const isSelected = selectedItemIds.has(item.id);
              const isFixa = item.tipoRecorrencia === 'recorrente_fixa';
              const isSindico = item.tipoRecorrencia === 'sindico';
              const formaNome = getFormaPagamentoNome(item.ultimaFormaPagamento || '0');

              return (
                <div
                  key={item.id}
                  className={`grid grid-cols-12 gap-2 px-4 py-3.5 items-center transition-colors hover:bg-slate-50/90 ${
                    isSelected ? 'bg-purple-50/40' : ''
                  }`}
                >
                  {/* Checkbox */}
                  <div className="col-span-1 flex items-center">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => handleToggleSelectItem(item.id)}
                      className="w-4 h-4 rounded text-purple-600 border-slate-300 focus:ring-purple-500 cursor-pointer"
                    />
                  </div>

                  {/* Vencimento Badge */}
                  <div className="col-span-2">
                    <span className="inline-flex items-center justify-center px-2 py-1 rounded-md text-[11px] font-bold bg-[#8cc63f]/20 text-[#54801e] border border-[#8cc63f]/40">
                      Dia {String(item.diaVencimentoPrevisto).padStart(2, '0')}
                    </span>
                    {datePreset === 'custom' && item.dataVencimentoSugerida && (
                      <p className="text-[10px] text-slate-400 mt-0.5 font-medium">
                        {item.dataVencimentoSugerida.split('-').reverse().join('/')}
                      </p>
                    )}
                  </div>

                  {/* Despesa Title, Subtitle & Condomínio (sem conta categoria) */}
                  <div className="col-span-6 sm:col-span-7 min-w-0 pr-2">
                    {/* Tag de Recorrência (clicável para alterar), Condomínio e Ação Rápida */}
                    <div className="flex flex-wrap items-center gap-1.5 mb-1">
                      <button
                        type="button"
                        onClick={() => handleOpenChangeRecorrenciaSingle(item)}
                        className={`text-[9px] font-bold uppercase tracking-wider px-2 py-0.5 rounded transition-all cursor-pointer inline-flex items-center gap-1 group/rec hover:ring-1 hover:ring-offset-1 ${
                          isFixa
                            ? 'bg-[#8cc63f]/30 text-[#446d14] hover:bg-[#8cc63f]/40 hover:ring-[#8cc63f]'
                            : isSindico
                            ? 'bg-purple-100 text-purple-800 hover:bg-purple-200 hover:ring-purple-400'
                            : 'bg-amber-100 text-amber-800 hover:bg-amber-200 hover:ring-amber-400'
                        }`}
                        title="Clique para alterar o tipo de recorrência desta despesa"
                      >
                        <span>{isFixa ? 'Recorrente fixa' : isSindico ? 'Síndico' : 'Recorrente variável'}</span>
                        <Edit3 className="w-2.5 h-2.5 opacity-60 group-hover/rec:opacity-100" />
                      </button>

                      {selectedCondominioId === '-1' && (
                        <span className="text-[10px] font-bold text-slate-600 bg-slate-100 px-1.5 py-0.2 rounded border border-slate-200 truncate max-w-[220px]">
                          {item.condominioNome}
                        </span>
                      )}
                    </div>

                    {/* Descrição Principal / Fornecedor */}
                    <h4 className="text-xs font-bold text-slate-900 leading-snug truncate">
                      {item.complemento || item.descricaoConta} para {item.fornecedor}
                    </h4>

                    {/* Subtítulo: Forma de Pagamento e Conta Bancária (sem conta categoria) */}
                    <p className="text-[11px] text-slate-500 italic mt-0.5 truncate">
                      Com {formaNome.toLowerCase()} em {item.ultimaContaBancaria || 'Conta Principal'}.
                      {item.consumoMatricula && (
                        <span className="not-italic text-blue-600 ml-1 font-semibold">
                          [Matrícula: {item.consumoMatricula}]
                        </span>
                      )}
                    </p>
                  </div>

                  {/* Valor & Botão Lançar */}
                  <div className="col-span-3 sm:col-span-2 text-right flex items-center justify-end gap-2">
                    <span className="text-xs font-bold text-slate-900">
                      {item.ultimoValor.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>

                    <button
                      type="button"
                      disabled={launchingItemId !== null}
                      onClick={() => handleStartLaunch(item)}
                      className="px-2.5 py-1 text-[11px] font-bold bg-[#8cc63f] hover:bg-[#7bb334] disabled:opacity-60 text-white rounded-md transition-colors shadow-2xs cursor-pointer shrink-0 inline-flex items-center gap-1"
                      title="Lançar esta despesa no formulário puxando o complemento do mês anterior"
                    >
                      {launchingItemId === item.id ? (
                        <>
                          <Loader2 className="w-3 h-3 animate-spin" />
                          <span>Abrindo...</span>
                        </>
                      ) : (
                        <span>Lançar</span>
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
            </div>
          )}
        </div>

        {isAllCondosPagination && displayedItems.length > ALL_CONDOS_PAGE_SIZE && (
          <div className="px-4 py-3 bg-slate-50/70 border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-2.5 text-xs">
            <span className="text-slate-600 tabular-nums">
              Exibindo{' '}
              <strong className="text-slate-900">
                {(safeCurrentPage - 1) * ALL_CONDOS_PAGE_SIZE + 1}–
                {Math.min(safeCurrentPage * ALL_CONDOS_PAGE_SIZE, displayedItems.length)}
              </strong>{' '}
              de <strong className="text-slate-900">{displayedItems.length}</strong> pendências
            </span>
            <div className="inline-flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => handlePageChange(safeCurrentPage - 1)}
                disabled={safeCurrentPage <= 1}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 font-medium hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Anterior</span>
              </button>
              <span className="px-2.5 py-1 text-slate-600 font-medium tabular-nums">
                Página <strong className="text-slate-900">{safeCurrentPage}</strong> de{' '}
                <strong className="text-slate-900">{totalPages}</strong>
              </span>
              <button
                type="button"
                onClick={() => handlePageChange(safeCurrentPage + 1)}
                disabled={safeCurrentPage >= totalPages}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 font-medium hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                <span>Próxima</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Barra de ações em lote acima do rodapé quando houver itens selecionados */}
        {displayedItems.length > 0 && selectedDisplayedItems.length > 0 && (
          <div className="px-4 sm:px-5 py-2.5 bg-slate-50/90 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2.5 text-xs">
            <div className="flex items-center gap-2 text-slate-600 tabular-nums">
              <span>
                <strong className="font-semibold text-slate-800">
                  {selectedDisplayedSummary.count}
                </strong>{' '}
                {selectedDisplayedSummary.count === 1 ? 'selecionado' : 'selecionados'}
              </span>
              <span className="text-slate-300" aria-hidden="true">·</span>
              <span className="font-medium text-slate-700">
                {selectedDisplayedSummary.total.toLocaleString('pt-BR', {
                  style: 'currency',
                  currency: 'BRL',
                })}
              </span>
              <button
                type="button"
                onClick={() => setSelectedItemIds(new Set())}
                className="ml-1 text-slate-500 hover:text-slate-800 underline underline-offset-2 cursor-pointer"
              >
                Limpar
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => handleOpenChangeRecorrenciaBulk('extraordinaria')}
                title="Marcar todas as despesas selecionadas como Não Recorrente e remover da recorrência"
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white border border-slate-200 text-slate-700 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Ban className="w-3.5 h-3.5 text-rose-600" />
                <span>Remover da recorrência</span>
              </button>

              <button
                type="button"
                onClick={() => handleOpenChangeRecorrenciaBulk('recorrente_fixa')}
                title="Alterar tipo de recorrência de todas as despesas selecionadas"
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white border border-slate-200 text-slate-700 hover:bg-purple-50 hover:text-purple-800 hover:border-purple-200 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Layers className="w-3.5 h-3.5 text-purple-600" />
                <span>Alterar recorrência</span>
              </button>

              <button
                type="button"
                onClick={handleLaunchSelected}
                disabled={launchingItemId !== null || bulkLaunchModal.preparing || bulkLaunchModal.submitting}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white border border-slate-200 text-slate-700 hover:bg-emerald-50 hover:text-emerald-800 hover:border-emerald-200 disabled:opacity-45 disabled:cursor-not-allowed inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <ArrowRight className="w-3.5 h-3.5 text-[#7bb334]" />
                <span>
                  {selectedDisplayedItems.length === 1
                    ? 'Lançar selecionado'
                    : 'Lançar selecionados'}
                </span>
              </button>
            </div>
          </div>
        )}

        {/* Footer Summary */}
        <div className="p-4 bg-slate-50/70 border-t border-slate-200 space-y-2.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
              <span>
                Listando <strong>{displayedItems.length}</strong> despesas recorrentes{' '}
                {activeTab === 'fixas' ? 'fixas' : activeTab === 'variaveis' ? 'variáveis' : ''}, total{' '}
                <strong className="text-slate-900">{totalValorDisplayed.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}</strong>.
              </span>

              {baixadosNoPeriodo.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowBaixadosList((v) => !v)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 transition-colors cursor-pointer"
                  title="Ver despesas que receberam baixa após lançamento neste período"
                >
                  <CheckCircle2 className="w-3 h-3" />
                  <span>
                    {baixadosNoPeriodo.length} {baixadosNoPeriodo.length === 1 ? 'baixada' : 'baixadas'} neste período
                  </span>
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleToggleSelectAll}
                disabled={displayedItems.length === 0}
                className="px-3 py-1.5 text-xs font-bold bg-slate-200 hover:bg-slate-300 disabled:opacity-50 text-slate-700 rounded-md transition-colors cursor-pointer"
              >
                {selectedDisplayedItems.length === displayedItems.length && displayedItems.length > 0
                  ? 'Desmarcar todos'
                  : 'Marcar todos'}
              </button>
            </div>
          </div>

          {showBaixadosList && baixadosNoPeriodo.length > 0 && (
            <div className="bg-white border border-emerald-200 rounded-lg p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold text-emerald-800 uppercase tracking-wide">
                  Despesas já lançadas e baixadas neste período
                </span>
                <button
                  type="button"
                  onClick={() => setShowBaixadosList(false)}
                  className="text-slate-400 hover:text-slate-600 p-0.5 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="divide-y divide-slate-100">
                {baixadosNoPeriodo.map((bItem) => (
                  <div key={bItem.id} className="py-1.5 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <span className="font-semibold text-slate-800">{bItem.fornecedor}</span>
                      <span className="text-slate-400 mx-1.5">·</span>
                      <span className="text-slate-500">
                        Dia {String(bItem.diaVencimentoPrevisto).padStart(2, '0')} · {bItem.condominioNome}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleUndoSingleBaixa(bItem)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 rounded transition-colors cursor-pointer shrink-0"
                      title="Restaurar apenas esta despesa na lista de não lançadas"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Restaurar</span>
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ============================================================ */}
      {/* MODAL DE CONFIRMAÇÃO: ALTERAR TIPO DE RECORRÊNCIA */}
      {/* ============================================================ */}
      {recorrenciaModal.isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white border border-slate-200 rounded-2xl shadow-2xl max-w-lg w-full overflow-hidden animate-in zoom-in-95 duration-150">
            {/* Header */}
            <div className="p-5 border-b border-slate-100 flex items-center justify-between bg-slate-50/70">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-purple-100 text-purple-700 flex items-center justify-center">
                  <Repeat className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Alterar Tipo de Recorrência
                  </h3>
                  <p className="text-xs text-slate-500">
                    {recorrenciaModal.items.length === 1
                      ? 'Confirmar alteração para a despesa selecionada'
                      : `Confirmar alteração em lote para ${recorrenciaModal.items.length} despesas`}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() =>
                  !recorrenciaModal.loading &&
                  setRecorrenciaModal((prev) => ({ ...prev, isOpen: false }))
                }
                disabled={recorrenciaModal.loading}
                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer disabled:opacity-50"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Body */}
            <div className="p-5 space-y-4">
              {/* Itens afetados */}
              <div>
                <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1.5">
                  {recorrenciaModal.items.length === 1 ? 'Despesa Selecionada:' : 'Despesas Afetadas:'}
                </label>
                <div className="max-h-40 overflow-y-auto space-y-1.5 bg-slate-50 p-2.5 rounded-xl border border-slate-200">
                  {recorrenciaModal.items.map((it) => (
                    <div
                      key={it.id}
                      className="text-xs text-slate-800 flex items-center justify-between gap-2 py-0.5"
                    >
                      <div className="truncate min-w-0">
                        <strong className="text-slate-900 font-semibold">{it.fornecedor}</strong>
                        <span className="text-slate-500 ml-1.5 text-[11px] truncate">
                          ({it.condominioNome} • Dia {String(it.diaVencimentoPrevisto).padStart(2, '0')})
                        </span>
                      </div>
                      <span className="text-[10px] font-bold px-1.5 py-0.2 rounded bg-slate-200 text-slate-700 shrink-0">
                        {it.tipoRecorrencia === 'recorrente_fixa'
                          ? 'Fixa'
                          : it.tipoRecorrencia === 'sindico'
                          ? 'Síndico'
                          : 'Variável'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Seletor do Novo Tipo */}
              <div>
                <label className="block text-xs font-bold text-slate-800 mb-2">
                  Selecione o Novo Tipo de Recorrência:
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setRecorrenciaModal((prev) => ({ ...prev, novoTipo: 'recorrente_fixa' }))
                    }
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                      recorrenciaModal.novoTipo === 'recorrente_fixa'
                        ? 'border-[#8cc63f] bg-[#8cc63f]/10 text-[#3b5e12] ring-2 ring-[#8cc63f]/50'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="font-bold text-xs">Recorrente Fixa</div>
                    <div className="text-[10px] opacity-75 mt-0.5">Valor e vencimento constantes</div>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setRecorrenciaModal((prev) => ({ ...prev, novoTipo: 'recorrente_variavel' }))
                    }
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                      recorrenciaModal.novoTipo === 'recorrente_variavel'
                        ? 'border-amber-500 bg-amber-50 text-amber-900 ring-2 ring-amber-400/50'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="font-bold text-xs">Recorrente Variável</div>
                    <div className="text-[10px] opacity-75 mt-0.5">Água, luz, gás, consumo</div>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setRecorrenciaModal((prev) => ({ ...prev, novoTipo: 'sindico' }))
                    }
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                      recorrenciaModal.novoTipo === 'sindico'
                        ? 'border-purple-500 bg-purple-50 text-purple-900 ring-2 ring-purple-400/50'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="font-bold text-xs">Síndico</div>
                    <div className="text-[10px] opacity-75 mt-0.5">Pró-labore ou honorários</div>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setRecorrenciaModal((prev) => ({ ...prev, novoTipo: 'extraordinaria' }))
                    }
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                      recorrenciaModal.novoTipo === 'extraordinaria'
                        ? 'border-slate-600 bg-slate-100 text-slate-900 ring-2 ring-slate-400/50'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="font-bold text-xs">Não Recorrente / Avulsa</div>
                    <div className="text-[10px] opacity-75 mt-0.5">Retirar da recorrência (pontual)</div>
                  </button>
                </div>
              </div>

              {/* Mensagem de confirmação explicativa */}
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl flex items-start gap-2.5 text-xs text-amber-900">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <span>
                  {recorrenciaModal.novoTipo === 'extraordinaria'
                    ? 'Esta alteração marcará esta(s) despesa(s) como Não Recorrente na Superlógica e a(s) removerá automaticamente da lista de Despesas Recorrentes Não Lançadas.'
                    : 'Esta alteração atualizará o cadastro de recorrência desta(s) despesa(s) na Superlógica e realocará automaticamente o item para a aba correspondente.'}
                </span>
              </div>

              {/* Feedback de Erro ou Sucesso */}
              {recorrenciaModal.error && (
                <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs font-bold text-rose-700">
                  {recorrenciaModal.error}
                </div>
              )}

              {recorrenciaModal.successMessage && (
                <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs font-bold text-emerald-800 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  <span>{recorrenciaModal.successMessage}</span>
                </div>
              )}
            </div>

            {/* Footer Buttons */}
            <div className="p-4 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setRecorrenciaModal((prev) => ({ ...prev, isOpen: false }))}
                disabled={recorrenciaModal.loading}
                className="px-4 py-2 text-xs font-bold bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-xl transition-colors cursor-pointer disabled:opacity-50"
              >
                Cancelar
              </button>

              <button
                type="button"
                onClick={handleConfirmChangeRecorrencia}
                disabled={recorrenciaModal.loading || !!recorrenciaModal.successMessage}
                className="px-4 py-2 text-xs font-bold bg-purple-600 hover:bg-purple-700 text-white rounded-xl transition-colors shadow-2xs cursor-pointer flex items-center gap-2 disabled:opacity-50"
              >
                {recorrenciaModal.loading ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Salvando...</span>
                  </>
                ) : (
                  <>
                    <Check className="w-4 h-4" />
                    <span>
                      {recorrenciaModal.novoTipo === 'extraordinaria'
                        ? 'Remover da Recorrência'
                        : 'Confirmar Alteração'}
                    </span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* ============================================================ */}
      {/* MODAL DE LANÇAMENTO EM LOTE: MÚLTIPLAS RECORRENTES MARCADAS */}
      {/* ============================================================ */}
      {bulkLaunchModal.isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/55 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white border border-slate-200 rounded-2xl shadow-2xl max-w-3xl w-full max-h-[88vh] flex flex-col overflow-hidden animate-in zoom-in-95 duration-150">
            {/* Header */}
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50/80 shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
                  <Repeat className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm sm:text-base font-bold text-slate-900">
                    Lançar Despesas Recorrentes Marcadas
                  </h3>
                  <p className="text-xs text-slate-500">
                    {bulkLaunchModal.preparing
                      ? `Preparando ${bulkLaunchModal.preparedCount} de ${bulkLaunchModal.totalToPrepare} despesas...`
                      : `Revise vencimentos e valores antes de confirmar o envio para a Superlógica`}
                  </p>
                </div>
              </div>

              <button
                type="button"
                disabled={bulkLaunchModal.submitting || bulkLaunchModal.preparing}
                onClick={() =>
                  setBulkLaunchModal((prev) => ({ ...prev, isOpen: false }))
                }
                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-200/70 cursor-pointer disabled:opacity-40"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Body */}
            <div className="p-4 sm:p-5 overflow-y-auto flex-1 space-y-3">
              {bulkLaunchModal.preparing ? (
                <div className="py-12 text-center space-y-3">
                  <Loader2 className="w-7 h-7 text-emerald-600 animate-spin mx-auto" />
                  <p className="text-xs font-semibold text-slate-700">
                    Carregando complementos e contas contábeis ({bulkLaunchModal.preparedCount}/{bulkLaunchModal.totalToPrepare})...
                  </p>
                </div>
              ) : (
                <>
                  {bulkLaunchModal.finished && (() => {
                    const okCount = bulkLaunchModal.rows.filter((r) => r.status === 'success').length;
                    const errCount = bulkLaunchModal.rows.filter((r) => r.status === 'error').length;
                    return (
                      <div
                        className={`p-3 rounded-xl border text-xs font-semibold flex items-center gap-2 ${
                          errCount === 0
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-amber-50 border-amber-200 text-amber-900'
                        }`}
                      >
                        {errCount === 0 ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                        ) : (
                          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                        )}
                        <span>
                          {errCount === 0
                            ? `${okCount} ${okCount === 1 ? 'despesa lançada' : 'despesas lançadas'} com sucesso na Superlógica!`
                            : `${okCount} lançada(s) com sucesso e ${errCount} com pendência/erro.`}
                        </span>
                      </div>
                    );
                  })()}

                  <div className="border border-slate-200 rounded-xl overflow-hidden divide-y divide-slate-100">
                    {bulkLaunchModal.rows.map((row, idx) => {
                      const isLocked =
                        bulkLaunchModal.submitting || row.status === 'success';
                      const missingConta = !isValidAnalyticalAccountCode(row.prefill.contaContabil);

                      return (
                        <div
                          key={row.item.id}
                          className={`p-3 flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-3 ${
                            row.status === 'success'
                              ? 'bg-emerald-50/40'
                              : row.status === 'error'
                              ? 'bg-rose-50/40'
                              : 'bg-white'
                          }`}
                        >
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-bold text-slate-900 truncate">
                                {row.prefill.fornecedor}
                              </span>
                              {row.status === 'launching' && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-blue-700 bg-blue-50 px-1.5 py-0.5 rounded shrink-0">
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                  Lançando...
                                </span>
                              )}
                              {row.status === 'success' && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700 bg-emerald-100 px-1.5 py-0.5 rounded shrink-0">
                                  <Check className="w-3 h-3" />
                                  Lançada
                                </span>
                              )}
                            </div>

                            <p className="text-[11px] text-slate-500 truncate mt-0.5">
                              {row.prefill.contaContabil
                                ? `${row.prefill.contaContabil} · ${row.prefill.descricaoConta || ''}`
                                : 'Conta categoria não identificada'}
                              {row.prefill.complemento ? ` — ${row.prefill.complemento}` : ''}
                            </p>

                            {missingConta && row.status === 'pending' && (
                              <p className="text-[11px] font-medium text-amber-700 mt-0.5">
                                Sem conta analítica vinculada: remova do lote ou lance individualmente.
                              </p>
                            )}

                            {row.status === 'error' && row.errorMsg && (
                              <p className="text-[11px] font-semibold text-rose-600 mt-0.5">
                                {row.errorMsg}
                              </p>
                            )}
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <div>
                              <label className="block text-[10px] font-semibold text-slate-400 mb-0.5">
                                Vencimento
                              </label>
                              <input
                                type="date"
                                value={row.vencimento}
                                disabled={isLocked}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setBulkLaunchModal((prev) => ({
                                    ...prev,
                                    rows: prev.rows.map((r, i) =>
                                      i === idx ? { ...r, vencimento: val } : r
                                    ),
                                  }));
                                }}
                                className="px-2 py-1 text-xs border border-slate-200 rounded-lg bg-white text-slate-800 disabled:bg-slate-100"
                              />
                            </div>

                            <div className="w-28">
                              <label className="block text-[10px] font-semibold text-slate-400 mb-0.5">
                                Valor (R$)
                              </label>
                              <input
                                type="text"
                                value={row.valorText}
                                disabled={isLocked}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setBulkLaunchModal((prev) => ({
                                    ...prev,
                                    rows: prev.rows.map((r, i) =>
                                      i === idx ? { ...r, valorText: val } : r
                                    ),
                                  }));
                                }}
                                onBlur={() => {
                                  const parsed = parseMoneyBR(row.valorText);
                                  if (parsed > 0) {
                                    const fmt = formatMoneyBR(parsed);
                                    setBulkLaunchModal((prev) => ({
                                      ...prev,
                                      rows: prev.rows.map((r, i) =>
                                        i === idx ? { ...r, valorText: fmt } : r
                                      ),
                                    }));
                                  }
                                }}
                                placeholder="0,00"
                                className="w-full px-2 py-1 text-xs font-semibold text-right border border-slate-200 rounded-lg bg-white text-slate-800 disabled:bg-slate-100 tabular-nums"
                              />
                            </div>

                            {!bulkLaunchModal.submitting && row.status !== 'success' && (
                              <button
                                type="button"
                                onClick={() => {
                                  setBulkLaunchModal((prev) => {
                                    const nextRows = prev.rows.filter((_, i) => i !== idx);
                                    return {
                                      ...prev,
                                      rows: nextRows,
                                      isOpen: nextRows.length > 0,
                                    };
                                  });
                                }}
                                className="mt-4 p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                                title="Remover este item do lote"
                              >
                                <X className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>

            {/* Footer */}
            {!bulkLaunchModal.preparing && (() => {
              const pendingRows = bulkLaunchModal.rows.filter((r) => r.status !== 'success');
              const totalLote = bulkLaunchModal.rows.reduce(
                (acc, r) => acc + parseMoneyBR(r.valorText),
                0
              );
              return (
                <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
                  <div className="text-xs text-slate-600">
                    <strong>{bulkLaunchModal.rows.length}</strong>{' '}
                    {bulkLaunchModal.rows.length === 1 ? 'despesa' : 'despesas'} · Total:{' '}
                    <strong className="text-slate-900 tabular-nums">
                      {totalLote.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                    </strong>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={bulkLaunchModal.submitting}
                      onClick={() =>
                        setBulkLaunchModal((prev) => ({ ...prev, isOpen: false }))
                      }
                      className="px-4 py-2 text-xs font-bold bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-xl transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {bulkLaunchModal.finished && pendingRows.length === 0 ? 'Fechar' : 'Cancelar'}
                    </button>

                    {pendingRows.length > 0 && (
                      <button
                        type="button"
                        disabled={bulkLaunchModal.submitting}
                        onClick={handleConfirmBulkLaunch}
                        className="px-4 py-2 text-xs font-bold bg-[#8cc63f] hover:bg-[#7bb334] text-white rounded-xl transition-colors shadow-2xs cursor-pointer inline-flex items-center gap-1.5 disabled:opacity-60"
                      >
                        {bulkLaunchModal.submitting ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>Lançando...</span>
                          </>
                        ) : (
                          <>
                            <Check className="w-4 h-4" />
                            <span>
                              {bulkLaunchModal.finished
                                ? `Tentar novamente (${pendingRows.length})`
                                : `Confirmar e Lançar (${pendingRows.length})`}
                            </span>
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      )}
    </div>
  );
};
