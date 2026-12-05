import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  DespesaItem,
  ContaAnalitica,
  TipoRecorrencia,
  CondominioItem,
  FORMAS_PAGAMENTO,
  getFormaPagamentoNome,
} from '../types';
import {
  deleteDespesa,
  estornarDespesa,
  fetchAllDespesasCondominio,
  fetchDespesaDetalhe,
  updateDespesaRecorrenciaTipo,
  FetchDespesasOptions,
  normalizeSuperlogicaDateToIso,
} from '../lib/superlogica';
import { EditExpenseModal } from './EditExpenseModal';
import { ViewExpenseModal } from './ViewExpenseModal';
import { LiquidarDespesaModal } from './LiquidarDespesaModal';
import {
  Search,
  Calendar,
  Clock,
  CheckCircle2,
  AlertTriangle,
  Repeat,
  Eye,
  Edit2,
  Trash2,
  Undo2,
  Plus,
  RefreshCw,
  Layers,
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  X,
  FileSpreadsheet,
  Info,
  Terminal,
  Loader2,
  FilePlus2,
  Wallet,
  ListChecks,
  Edit3,
  Check,
  Building2,
} from 'lucide-react';

interface ExpenseListViewProps {
  workspaceSection?: 'geral' | 'despesas';
  onOpenDespesasTab?: () => void;
  despesas: DespesaItem[];
  contas: ContaAnalitica[];
  condominios?: CondominioItem[];
  condominioNome: string;
  condominioId: string;
  lastSpecificCondominio?: CondominioItem | null;
  onSelectCondominio?: (id: string, nextFetchOptions?: FetchDespesasOptions) => void;
  accessToken: string;
  onRefresh: (options?: FetchDespesasOptions) => void;
  onNavigateToForm: () => void;
  onOpenInstallmentForm?: () => void;
  onOpenBatchImport?: () => void;
  onOpenPendingRecurrent?: () => void;
  countPendingRecurrent?: number;
  loading: boolean;
  loadingProgress?: { done: number; total: number } | null;
  initialTab?: 'avulsas' | 'recorrentes' | 'todas';
  onExpenseUpdatedOptimistic?: (updated: DespesaItem) => void;
  activeMonthRef?: { year: number; month: number };
  onChangeActiveMonthRef?: (monthRef: { year: number; month: number }) => void;
}

type DateFilterMode = 'mes' | 'ano' | 'personalizado';
type ModalDateType = 'vencimento' | 'liquidacao' | 'competencia';

const MONTH_FULL_NAMES = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro',
];

const formatIsoDateObj = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const getMonthIsoRange = (year: number, month: number) => {
  const firstDay = new Date(year, month, 1);
  const lastDay = new Date(year, month + 1, 0);
  return {
    start: formatIsoDateObj(firstDay),
    end: formatIsoDateObj(lastDay),
    year: firstDay.getFullYear(),
    month: firstDay.getMonth(),
  };
};

const getYearIsoRange = (year: number) => ({
  start: `${year}-01-01`,
  end: `${year}-12-31`,
});

export const ExpenseListView: React.FC<ExpenseListViewProps> = ({
  workspaceSection = 'despesas',
  onOpenDespesasTab,
  despesas,
  contas,
  condominios = [],
  condominioNome,
  condominioId,
  lastSpecificCondominio = null,
  onSelectCondominio,
  accessToken,
  onRefresh,
  onNavigateToForm,
  onOpenInstallmentForm,
  onOpenBatchImport,
  onOpenPendingRecurrent,
  countPendingRecurrent = 0,
  loading,
  loadingProgress = null,
  initialTab = 'todas',
  onExpenseUpdatedOptimistic,
  activeMonthRef: sharedActiveMonthRef,
  onChangeActiveMonthRef,
}) => {
  const [activeTab, setActiveTab] = useState<'avulsas' | 'recorrentes' | 'todas'>(initialTab);
  const [searchTerm, setSearchTerm] = useState('');
  const [searchAllMode, setSearchAllMode] = useState(false);
  const [searchAllLoading, setSearchAllLoading] = useState(false);
  const [searchAllError, setSearchAllError] = useState<string | null>(null);
  const [searchAllRawExpenses, setSearchAllRawExpenses] = useState<DespesaItem[]>([]);
  const allCondoExpensesCacheRef = useRef<Map<string, DespesaItem[]>>(new Map());
  const searchAllAbortRef = useRef<AbortController | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [statusFilter, setStatusFilter] = useState<'todos' | 'pendentes' | 'liquidadas' | 'vencidas'>('todos');
  const [contaFilter, setContaFilter] = useState<string>('todas');

  // "Nova ▾" action dropdown menu state
  const [isNovaMenuOpen, setIsNovaMenuOpen] = useState<boolean>(false);
  const novaMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isNovaMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (novaMenuRef.current && !novaMenuRef.current.contains(e.target as Node)) {
        setIsNovaMenuOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsNovaMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, [isNovaMenuOpen]);

  // Date Range & API Filter States (inicializa no mês atual para exibir "Despesas de 01/MM/AAAA até DD/MM/AAAA")
  const initialMonthObj = sharedActiveMonthRef || {
    year: new Date().getFullYear(),
    month: new Date().getMonth(),
  };
  const initialRange = getMonthIsoRange(initialMonthObj.year, initialMonthObj.month);

  const [dateMode, setDateMode] = useState<DateFilterMode>('mes');
  const [startDate, setStartDate] = useState<string>(initialRange.start);
  const [endDate, setEndDate] = useState<string>(initialRange.end);
  const [activeMonthRef, setActiveMonthRef] = useState<{ year: number; month: number }>({
    year: initialRange.year,
    month: initialRange.month,
  });

  const updateActiveMonthRef = (next: { year: number; month: number }) => {
    setActiveMonthRef(next);
    onChangeActiveMonthRef?.(next);
  };
  const [filtrarPorDateType, setFiltrarPorDateType] = useState<ModalDateType>('vencimento');
  const [apiStatusFilter, setApiStatusFilter] = useState<'todas' | 'pendentes' | 'liquidadas'>('todas');
  const [selectedFormasPag, setSelectedFormasPag] = useState<Set<string>>(
    () => new Set(FORMAS_PAGAMENTO.map((f) => f.id))
  );
  const [showDiagnostics, setShowDiagnostics] = useState<boolean>(false);

  // Modal de Filtros (clicando na data no topo, estilo Superlógica)
  const [isFilterModalOpen, setIsFilterModalOpen] = useState<boolean>(false);
  const [draftClientScope, setDraftClientScope] = useState<'atual' | 'todos'>('atual');
  const [draftDateMode, setDraftDateMode] = useState<DateFilterMode>('mes');
  const [draftMonth, setDraftMonth] = useState<number>(initialRange.month);
  const [draftYear, setDraftYear] = useState<number>(initialRange.year);
  const [draftStartDate, setDraftStartDate] = useState<string>(initialRange.start);
  const [draftEndDate, setDraftEndDate] = useState<string>(initialRange.end);
  const [draftApiStatus, setDraftApiStatus] = useState<'todas' | 'pendentes' | 'liquidadas'>('todas');
  const [draftDateType, setDraftDateType] = useState<ModalDateType>('vencimento');
  const [draftSelectedFormasPag, setDraftSelectedFormasPag] = useState<Set<string>>(
    () => new Set(FORMAS_PAGAMENTO.map((f) => f.id))
  );
  const [isDraftFormaPagExpanded, setIsDraftFormaPagExpanded] = useState<boolean>(false);

  const openFilterModal = () => {
    setDraftClientScope(condominioId === '-1' ? 'todos' : 'atual');
    setDraftDateMode(dateMode);
    setDraftMonth(activeMonthRef.month);
    setDraftYear(activeMonthRef.year);
    setDraftStartDate(startDate || getMonthIsoRange(activeMonthRef.year, activeMonthRef.month).start);
    setDraftEndDate(endDate || getMonthIsoRange(activeMonthRef.year, activeMonthRef.month).end);
    setDraftApiStatus(apiStatusFilter);
    setDraftDateType(filtrarPorDateType);
    setDraftSelectedFormasPag(new Set(selectedFormasPag));
    setIsDraftFormaPagExpanded(false);
    setIsFilterModalOpen(true);
  };

  const toggleDraftFormaPag = (id: string) => {
    setDraftSelectedFormasPag((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const selectAllDraftFormasPag = () => {
    setDraftSelectedFormasPag(new Set(FORMAS_PAGAMENTO.map((f) => f.id)));
  };

  const selectNoneDraftFormasPag = () => {
    setDraftSelectedFormasPag(new Set());
  };

  useEffect(() => {
    if (!isFilterModalOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsFilterModalOpen(false);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isFilterModalOpen]);

  // Modal and Action States
  const [viewingExpense, setViewingExpense] = useState<DespesaItem | null>(null);
  const [editingExpense, setEditingExpense] = useState<DespesaItem | null>(null);
  const [redirectedFromRetencao, setRedirectedFromRetencao] = useState<DespesaItem | null>(null);
  const [editingChildStandalone, setEditingChildStandalone] = useState<boolean>(false);
  const [loadingEditId, setLoadingEditId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [recorrenciaModal, setRecorrenciaModal] = useState<{
    isOpen: boolean;
    despesa: DespesaItem | null;
    novoTipo: TipoRecorrencia;
    loading: boolean;
    error: string | null;
    successMessage: string | null;
  }>({
    isOpen: false,
    despesa: null,
    novoTipo: 'recorrente_fixa',
    loading: false,
    error: null,
    successMessage: null,
  });

  const handleOpenRecorrenciaModal = (desp: DespesaItem) => {
    const currentTipo: TipoRecorrencia =
      desp.recorrente === 'recorrente_fixa' ||
      desp.recorrente === 'recorrente_variavel' ||
      desp.recorrente === 'sindico' ||
      desp.recorrente === 'extraordinaria'
        ? desp.recorrente
        : 'extraordinaria';

    setRecorrenciaModal({
      isOpen: true,
      despesa: desp,
      novoTipo: currentTipo,
      loading: false,
      error: null,
      successMessage: null,
    });
  };

  const handleConfirmChangeRecorrencia = async () => {
    const target = recorrenciaModal.despesa;
    if (!target || recorrenciaModal.loading) return;

    setRecorrenciaModal((prev) => ({
      ...prev,
      loading: true,
      error: null,
      successMessage: null,
    }));

    try {
      const novoTipo = recorrenciaModal.novoTipo;
      const res = await updateDespesaRecorrenciaTipo(accessToken, {
        idCondominio: target.idCondominio || condominioId,
        idDespesaOuRecorrente: target.idDespesa || target.id,
        novoTipo,
        despesaRaw: target.raw,
      });

      if (!res.success) {
        setRecorrenciaModal((prev) => ({
          ...prev,
          loading: false,
          error: res.error || 'Não foi possível alterar o tipo de recorrência na Superlógica.',
        }));
        return;
      }

      let flRec: number = 0;
      if (novoTipo === 'recorrente_fixa') flRec = 1;
      else if (novoTipo === 'recorrente_variavel') flRec = 2;
      else if (novoTipo === 'sindico') flRec = 3;

      if (onExpenseUpdatedOptimistic) {
        onExpenseUpdatedOptimistic({
          ...target,
          recorrente: novoTipo,
          flRecorrente: flRec,
        });
      }
      allCondoExpensesCacheRef.current.delete(condominioId);
      setSearchAllRawExpenses((prev) =>
        prev.map((item) =>
          item.id === target.id ||
          (target.idParcela && item.idParcela === target.idParcela) ||
          (target.idDespesa && item.idDespesa === target.idDespesa)
            ? { ...item, recorrente: novoTipo, flRecorrente: flRec }
            : item
        )
      );

      setRecorrenciaModal((prev) => ({
        ...prev,
        loading: false,
        successMessage: 'Recorrência alterada com sucesso na Superlógica!',
      }));
      syncWithApi();
      invalidateAllPeriodCacheAndRefreshIfActive();

      setTimeout(() => {
        setRecorrenciaModal({
          isOpen: false,
          despesa: null,
          novoTipo: 'recorrente_fixa',
          loading: false,
          error: null,
          successMessage: null,
        });
      }, 950);
    } catch (err: any) {
      setRecorrenciaModal((prev) => ({
        ...prev,
        loading: false,
        error: err?.message || 'Falha ao atualizar tipo de recorrência.',
      }));
    }
  };
  const [actionFeedback, setActionFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const cleanNumericId = (val?: string | number | null) =>
    String(val || '').replace(/^[pd]_/, '').split('_')[0].trim();

  // Ao clicar em Editar em um imposto retido, redireciona diretamente para a edição na Nota Fiscal de origem
  const handleOpenEdit = async (desp: DespesaItem) => {
    const originId = cleanNumericId(
      desp.idOrigemRetencao || desp.raw?.id_rv2_origem_des || desp.raw?.id_origemretencao_des
    );
    const selfId = cleanNumericId(desp.idDespesa || desp.id);

    if (originId && originId !== selfId) {
      const localParent = despesas.find(
        (d) => cleanNumericId(d.idDespesa || d.id) === originId
      );
      if (localParent) {
        setEditingChildStandalone(false);
        setRedirectedFromRetencao(desp);
        setEditingExpense(localParent);
        return;
      }

      setLoadingEditId(desp.id);
      try {
        const detRes = await fetchDespesaDetalhe(accessToken, desp.idCondominio, originId);
        if (detRes.despesa) {
          setEditingChildStandalone(false);
          setRedirectedFromRetencao(desp);
          setEditingExpense(detRes.despesa);
          return;
        }
      } catch {
        // fallback para abrir a própria retenção caso a origem não seja encontrada
      } finally {
        setLoadingEditId(null);
      }
    }

    setEditingChildStandalone(false);
    setRedirectedFromRetencao(null);
    setEditingExpense(desp);
  };

  // Sync initialTab if changed externally
  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);

  // Sincroniza quando o mês de referência é alterado na aba "Recorrentes a Lançar"
  useEffect(() => {
    if (!sharedActiveMonthRef) return;
    if (
      sharedActiveMonthRef.year === activeMonthRef.year &&
      sharedActiveMonthRef.month === activeMonthRef.month
    ) {
      return;
    }
    const range = getMonthIsoRange(sharedActiveMonthRef.year, sharedActiveMonthRef.month);
    setActiveMonthRef({ year: range.year, month: range.month });
    setStartDate(range.start);
    setEndDate(range.end);
    setDateMode('mes');
    syncWithApi({ dtInicio: range.start, dtFim: range.end });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sharedActiveMonthRef?.year, sharedActiveMonthRef?.month]);

  // Dispara sincronização automática com a API preservando ou atualizando filtros ativos
  const syncWithApi = (overrides?: {
    dtInicio?: string;
    dtFim?: string;
    comStatus?: 'todas' | 'pendentes' | 'liquidadas';
    filtrarpor?: ModalDateType;
  }) => {
    const dtInicioVal = overrides && 'dtInicio' in overrides ? overrides.dtInicio : startDate;
    const dtFimVal = overrides && 'dtFim' in overrides ? overrides.dtFim : endDate;
    const comStatusVal = overrides?.comStatus ?? apiStatusFilter;
    const filtrarPorVal = overrides?.filtrarpor ?? filtrarPorDateType;

    onRefresh({
      forceRefresh: true,
      dtInicio: dtInicioVal || undefined,
      dtFim: dtFimVal || undefined,
      comStatus: comStatusVal,
      filtrarpor: filtrarPorVal,
      fetchAllPages: true,
      itensPorPagina: 50,
    });
  };

  const exitSearchAllMode = () => {
    if (searchAllAbortRef.current) {
      searchAllAbortRef.current.abort();
      searchAllAbortRef.current = null;
    }
    setSearchAllLoading(false);
    setSearchAllError(null);
    setSearchAllMode(false);
  };

  // Pesquisa normal: filtra apenas os dados carregados na tela (período atual)
  const handleSearchLocal = () => {
    exitSearchAllMode();
  };

  // Pesquisa em tudo: busca em todos os meses na Superlógica para o condomínio atual
  const handleSearchAllMonths = async (forceFresh: boolean = false) => {
    if (!searchTerm.trim() && contaFilter === 'todas') {
      searchInputRef.current?.focus();
      setActionFeedback({
        type: 'error',
        message: 'Digite um parâmetro na busca ou selecione uma conta contábil para buscar em todos os meses.',
      });
      setTimeout(() => setActionFeedback(null), 3500);
      return;
    }

    if (!condominioId || condominioId === '-1' || condominioId === '0') {
      setSearchAllError('Selecione um condomínio válido para pesquisar em todos os meses.');
      return;
    }

    if (searchAllAbortRef.current) {
      searchAllAbortRef.current.abort();
      searchAllAbortRef.current = null;
    }

    setSearchAllError(null);
    if (!forceFresh) {
      setActiveTab('todas');
    }

    const cached = !forceFresh ? allCondoExpensesCacheRef.current.get(condominioId) : undefined;
    if (cached) {
      setSearchAllRawExpenses(cached);
      setSearchAllMode(true);
      setSearchAllLoading(false);
      return;
    }

    const controller = new AbortController();
    searchAllAbortRef.current = controller;
    setSearchAllLoading(true);
    setSearchAllMode(true);

    try {
      const res = await fetchAllDespesasCondominio(accessToken, condominioId, {
        maxPages: 80,
        batchSize: 4,
        pesquisa: searchTerm.trim() || undefined,
        signal: controller.signal,
      });

      if (controller.signal.aborted || res.aborted) {
        return;
      }

      if (res.error && res.despesas.length === 0) {
        setSearchAllError(res.error);
        setSearchAllRawExpenses([]);
      } else {
        if (!res.truncated) {
          allCondoExpensesCacheRef.current.set(condominioId, res.despesas);
        }
        setSearchAllRawExpenses(res.despesas);
        if (res.error) {
          setSearchAllError(res.error);
        }
      }
    } catch (err: any) {
      if (!controller.signal.aborted) {
        setSearchAllError(err?.message || 'Erro ao buscar despesas em todos os meses.');
      }
    } finally {
      if (searchAllAbortRef.current === controller) {
        searchAllAbortRef.current = null;
        setSearchAllLoading(false);
      }
    }
  };

  const handleClearSearch = () => {
    setSearchTerm('');
    exitSearchAllMode();
    searchInputRef.current?.focus();
  };

  const invalidateAllPeriodCacheAndRefreshIfActive = () => {
    allCondoExpensesCacheRef.current.delete(condominioId);
    if (searchAllMode) {
      void handleSearchAllMonths(true);
    }
  };

  const prevCondominioIdRef = useRef<string | undefined>(condominioId);

  useEffect(() => {
    if (prevCondominioIdRef.current !== condominioId) {
      prevCondominioIdRef.current = condominioId;
      if (searchAllAbortRef.current) {
        searchAllAbortRef.current.abort();
        searchAllAbortRef.current = null;
      }
      setSearchAllMode(false);
      setSearchAllLoading(false);
      setSearchAllError(null);
      setSearchAllRawExpenses([]);
      setContaFilter('todas');
      setViewingExpense(null);
      setEditingExpense(null);
      setRedirectedFromRetencao(null);
      setEditingChildStandalone(false);
      setConfirmDeleteId(null);
    }
  }, [condominioId]);

  useEffect(() => {
    return () => {
      if (searchAllAbortRef.current) searchAllAbortRef.current.abort();
    };
  }, []);

  // Navegação rápida por mês (< Out/2026 | Nov/2026 | Dez/2026 >) com sincronização imediata
  const navigateMonth = (delta: number) => {
    exitSearchAllMode();
    const range = getMonthIsoRange(activeMonthRef.year, activeMonthRef.month + delta);
    updateActiveMonthRef({ year: range.year, month: range.month });
    setStartDate(range.start);
    setEndDate(range.end);
    setDateMode('mes');
    syncWithApi({ dtInicio: range.start, dtFim: range.end });
  };

  // Clique no mês central: se estiver em ano/personalizado/busca global volta ao mês; caso contrário abre o modal de filtros
  const handleCenterMonthClick = () => {
    const range = getMonthIsoRange(activeMonthRef.year, activeMonthRef.month);
    if (searchAllMode || dateMode !== 'mes' || startDate !== range.start || endDate !== range.end) {
      exitSearchAllMode();
      setStartDate(range.start);
      setEndDate(range.end);
      setDateMode('mes');
      syncWithApi({ dtInicio: range.start, dtFim: range.end });
    } else {
      openFilterModal();
    }
  };

  // Aplica filtros escolhidos no modal estilo Superlógica
  const handleApplyFilterModal = (e: React.FormEvent) => {
    e.preventDefault();
    exitSearchAllMode();

    let nextStart = startDate;
    let nextEnd = endDate;

    if (draftDateMode === 'mes') {
      const range = getMonthIsoRange(draftYear, draftMonth);
      nextStart = range.start;
      nextEnd = range.end;
      updateActiveMonthRef({ year: range.year, month: range.month });
    } else if (draftDateMode === 'ano') {
      const range = getYearIsoRange(draftYear);
      nextStart = range.start;
      nextEnd = range.end;
      updateActiveMonthRef({ year: draftYear, month: activeMonthRef.month });
    } else {
      let s = draftStartDate;
      let eDate = draftEndDate;
      if (s && eDate && s > eDate) {
        const tmp = s;
        s = eDate;
        eDate = tmp;
      }
      nextStart = s;
      nextEnd = eDate;
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
        const [y, m] = s.split('-').map(Number);
        if (y && m) updateActiveMonthRef({ year: y, month: m - 1 });
      }
    }

    const needsApiRefresh =
      searchAllMode ||
      nextStart !== startDate ||
      nextEnd !== endDate ||
      draftApiStatus !== apiStatusFilter ||
      draftDateType !== filtrarPorDateType;

    setDateMode(draftDateMode);
    setStartDate(nextStart);
    setEndDate(nextEnd);
    setApiStatusFilter(draftApiStatus);
    setFiltrarPorDateType(draftDateType);
    setSelectedFormasPag(new Set(draftSelectedFormasPag));
    setStatusFilter('todos');
    setIsFilterModalOpen(false);

    const nextFetchOpts: FetchDespesasOptions = {
      forceRefresh: true,
      dtInicio: nextStart || undefined,
      dtFim: nextEnd || undefined,
      comStatus: draftApiStatus,
      filtrarpor: draftDateType,
      fetchAllPages: true,
      itensPorPagina: 50,
    };

    const targetCondoId =
      draftClientScope === 'todos'
        ? '-1'
        : condominioId && condominioId !== '-1' && condominioId !== '0'
        ? condominioId
        : lastSpecificCondominio?.id || condominioId;

    if (targetCondoId !== condominioId && onSelectCondominio) {
      onSelectCondominio(targetCondoId, nextFetchOpts);
    } else if (needsApiRefresh) {
      onRefresh(nextFetchOpts);
    }
  };

  const formatShortMonthLabel = (year: number, monthIndex: number) => {
    const names = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
    const d = new Date(year, monthIndex, 1);
    return `${names[d.getMonth()]}/${d.getFullYear()}`;
  };

  const yearOptions = useMemo(() => {
    const baseYear = new Date().getFullYear();
    const list: number[] = [];
    for (let y = baseYear - 5; y <= baseYear + 2; y++) {
      list.push(y);
    }
    if (!list.includes(draftYear)) list.push(draftYear);
    return list.sort((a, b) => b - a);
  }, [draftYear]);

  const normalizeSearchText = (val: string) =>
    val.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

  const formatIsoBrDate = (dateStr?: string) => {
    if (!dateStr) return '';
    const iso = normalizeSuperlogicaDateToIso(dateStr);
    if (!iso) return dateStr;
    const parts = iso.split('-');
    return parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : dateStr;
  };

  const condominiosNameMap = useMemo(() => {
    const map = new Map<string, string>();
    (condominios || []).forEach((c) => {
      map.set(String(c.id), c.nome || `Condomínio #${c.id}`);
    });
    return map;
  }, [condominios]);

  const getExpenseCondominioNome = (desp?: DespesaItem | null) => {
    if (!desp) return condominioNome;
    const idStr = String(desp.idCondominio || '').trim();
    if (idStr && condominiosNameMap.has(idStr)) {
      return condominiosNameMap.get(idStr)!;
    }
    if (condominioId !== '-1') return condominioNome;
    return idStr ? `Condomínio #${idStr}` : condominioNome;
  };

  const matchesExpenseSearch = (d: DespesaItem, rawQuery: string) => {
    const trimmed = rawQuery.trim();
    if (!trimmed) return true;

    const normalizedQuery = normalizeSearchText(trimmed);
    const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return true;

    const valorNum = Number(d.valor) || 0;
    const valorPtBr = valorNum.toLocaleString('pt-BR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    const valorComma = valorNum.toFixed(2).replace('.', ',');
    const valorDot = valorNum.toFixed(2);
    const itemCondoNome = condominiosNameMap.get(String(d.idCondominio || '').trim()) || '';

    const haystack = normalizeSearchText(
      [
        itemCondoNome,
        d.idCondominio || '',
        d.fornecedor || '',
        d.complemento || '',
        d.numParcela || '',
        d.contaContabil || '',
        d.descricaoConta || '',
        d.numeroDocumento || '',
        d.idDespesa || '',
        d.idParcela || '',
        d.id || '',
        d.formaPagamento || '',
        d.contaBancaria || '',
        valorNum.toString(),
        valorPtBr,
        valorComma,
        valorDot,
        formatIsoBrDate(d.vencimento),
        formatIsoBrDate(d.dataLiquidacao),
        formatIsoBrDate(d.dataDespesa),
      ].join(' ')
    );

    return tokens.every((token) => haystack.includes(token));
  };

  // Base ativa: no modo "Buscar em tudo" usa todos os meses filtrados pela pesquisa; no modo normal usa os dados da tela
  const activeSourceExpenses = useMemo(() => {
    if (searchAllMode) {
      return searchAllRawExpenses.filter((d) => matchesExpenseSearch(d, searchTerm));
    }
    return despesas;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchAllMode, searchAllRawExpenses, searchTerm, despesas]);

  // Tab filtering: separate recurring expenses from one-off expenses
  const tabFiltered = useMemo(() => {
    return activeSourceExpenses.filter((d) => {
      if (activeTab === 'avulsas') {
        return d.recorrente === 'avulsa' || d.recorrente === 'extraordinaria';
      }
      if (activeTab === 'recorrentes') {
        return (
          d.recorrente === 'recorrente_fixa' ||
          d.recorrente === 'recorrente_variavel' ||
          d.recorrente === 'sindico'
        );
      }
      return true;
    });
  }, [activeSourceExpenses, activeTab]);

  const parseSafeDate = (str?: string) => {
    if (!str) return null;
    const iso = normalizeSuperlogicaDateToIso(str);
    if (!iso) return null;
    const t = new Date(`${iso}T12:00:00`).getTime();
    return isNaN(t) ? null : t;
  };

  // Base filtrada por aba, conta, período e busca textual (sem statusFilter, para manter o resumo Financeiro sempre clicável)
  const baseFilteredExpenses = useMemo(() => {
    const startTimestamp = !searchAllMode && startDate ? new Date(`${startDate}T00:00:00`).getTime() : null;
    const endTimestamp = !searchAllMode && endDate ? new Date(`${endDate}T23:59:59`).getTime() : null;

    return tabFiltered.filter((d) => {
      // 1. Conta Contábil Filter
      if (contaFilter !== 'todas' && d.contaContabil !== contaFilter) {
        return false;
      }

      // 1.1 Forma de Pagamento Filter (quando todas estão marcadas, não descarta códigos novos/desconhecidos)
      if (selectedFormasPag.size < FORMAS_PAGAMENTO.length) {
        const itemFormaId = String(d.formaPagamento ?? '0').trim() || '0';
        if (!selectedFormasPag.has(itemFormaId)) {
          return false;
        }
      }

      // 2. Date Filter (ignorado no modo "Buscar em tudo" e no filtro por "competencia", onde a API já filtra)
      if (
        !searchAllMode &&
        filtrarPorDateType !== 'competencia' &&
        (startTimestamp !== null || endTimestamp !== null)
      ) {
        const expenseDateStr = filtrarPorDateType === 'liquidacao'
          ? (d.dataLiquidacao || d.vencimento || d.dataDespesa)
          : (d.vencimento || d.dataDespesa);

        if (expenseDateStr) {
          const expTime = parseSafeDate(expenseDateStr);
          if (expTime !== null) {
            if (startTimestamp !== null && expTime < startTimestamp) return false;
            if (endTimestamp !== null && expTime > endTimestamp) return false;
          }
        }
      }

      // 3. Text Search Filter (no modo "Buscar em tudo" já foi aplicado em activeSourceExpenses)
      if (searchAllMode) return true;
      return matchesExpenseSearch(d, searchTerm);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabFiltered, searchTerm, contaFilter, selectedFormasPag, startDate, endDate, filtrarPorDateType, searchAllMode]);

  // Lista final aplicada ao statusFilter selecionado
  const displayedExpenses = useMemo(() => {
    const todayStart = new Date().setHours(0, 0, 0, 0);
    return baseFilteredExpenses.filter((d) => {
      const vTime = parseSafeDate(d.vencimento);
      const isOverdue = !d.liquidada && vTime !== null && vTime < todayStart;
      if (statusFilter === 'pendentes' && (d.liquidada || isOverdue)) return false;
      if (statusFilter === 'liquidadas' && !d.liquidada) return false;
      if (statusFilter === 'vencidas' && (!isOverdue || d.liquidada)) return false;
      return true;
    });
  }, [baseFilteredExpenses, statusFilter]);

  // Paginação de 30 itens ativa somente quando "Todos os Condomínios" está selecionado
  const ALL_CONDOS_PAGE_SIZE = 30;
  const listCardRef = useRef<HTMLDivElement>(null);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const isAllCondosPagination = condominioId === '-1';
  const totalPages = isAllCondosPagination
    ? Math.max(1, Math.ceil(displayedExpenses.length / ALL_CONDOS_PAGE_SIZE))
    : 1;
  const safeCurrentPage = Math.min(currentPage, totalPages);

  useEffect(() => {
    setCurrentPage(1);
  }, [
    condominioId,
    activeTab,
    statusFilter,
    contaFilter,
    selectedFormasPag,
    searchTerm,
    searchAllMode,
    startDate,
    endDate,
    apiStatusFilter,
    filtrarPorDateType,
  ]);

  const paginatedExpenses = useMemo(() => {
    if (!isAllCondosPagination) return displayedExpenses;
    const startIdx = (safeCurrentPage - 1) * ALL_CONDOS_PAGE_SIZE;
    return displayedExpenses.slice(startIdx, startIdx + ALL_CONDOS_PAGE_SIZE);
  }, [isAllCondosPagination, displayedExpenses, safeCurrentPage]);

  const handlePageChange = (nextPage: number) => {
    const clamped = Math.max(1, Math.min(totalPages, nextPage));
    setCurrentPage(clamped);
    listCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  // Métricas executivas (Pagas, A vencer, Em atraso) sobre a base filtrada
  const summaryMetrics = useMemo(() => {
    const todayStart = new Date().setHours(0, 0, 0, 0);
    let totalPagas = 0;
    let countPagas = 0;
    let totalAVencer = 0;
    let countAVencer = 0;
    let totalEmAtraso = 0;
    let countEmAtraso = 0;

    for (const d of baseFilteredExpenses) {
      if (d.liquidada) {
        totalPagas += d.valor;
        countPagas += 1;
      } else {
        const vTime = parseSafeDate(d.vencimento);
        if (vTime !== null && vTime < todayStart) {
          totalEmAtraso += d.valor;
          countEmAtraso += 1;
        } else {
          totalAVencer += d.valor;
          countAVencer += 1;
        }
      }
    }

    const totalExibido = displayedExpenses.reduce((acc, d) => acc + d.valor, 0);

    return {
      totalPagas,
      countPagas,
      totalAVencer,
      countAVencer,
      totalEmAtraso,
      countEmAtraso,
      totalExibido,
      countExibido: displayedExpenses.length,
      countBase: baseFilteredExpenses.length,
    };
  }, [baseFilteredExpenses, displayedExpenses]);

  const groupedContas = useMemo(() => {
    const map = new Map<string, ContaAnalitica[]>();
    const despesaContas = (contas || []).filter((c) => {
      if (c.categoria === 'receita') return false;
      if (c.categoria === 'despesa') return true;
      const cod = (c.codigo || '').trim();
      if (cod.startsWith('1.') || cod.startsWith('1')) {
        const nomeLower = (c.nome || '').toLowerCase();
        if (
          nomeLower.includes('receita') ||
          nomeLower.includes('taxa') ||
          nomeLower.includes('arrecada') ||
          nomeLower.includes('condominial')
        ) {
          return false;
        }
      }
      return true;
    });

    despesaContas.forEach((c) => {
      const parts = (c.codigo || '').split('.');
      const groupKey = parts.length >= 2 ? `${parts[0]}.${parts[1]}` : parts[0] || 'Outras';
      if (!map.has(groupKey)) {
        map.set(groupKey, []);
      }
      map.get(groupKey)!.push(c);
    });
    return Array.from(map.entries()).sort((a, b) =>
      a[0].localeCompare(b[0], undefined, { numeric: true, sensitivity: 'base' })
    );
  }, [contas]);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmDeleteParcelaId, setConfirmDeleteParcelaId] = useState<string | undefined>(undefined);
  const [confirmEstornoDespesa, setConfirmEstornoDespesa] = useState<DespesaItem | null>(null);
  const [estornando, setEstornando] = useState<boolean>(false);
  const [liquidatingExpense, setLiquidatingExpense] = useState<DespesaItem | null>(null);

  const requestDelete = (desp: DespesaItem) => {
    if (desp.liquidada || (desp.dataLiquidacao && desp.dataLiquidacao !== '0000-00-00')) {
      setActionFeedback({
        type: 'error',
        message: 'Despesas já liquidadas não podem ser excluídas. Estorne a liquidação primeiro.',
      });
      setTimeout(() => setActionFeedback(null), 3500);
      return;
    }
    setConfirmDeleteId(desp.id);
    setConfirmDeleteParcelaId(desp.idParcela);
  };

  const confirmDelete = async () => {
    if (!confirmDeleteId) return;
    const id = confirmDeleteId;
    const parcelaId = confirmDeleteParcelaId;
    
    setConfirmDeleteId(null);
    setConfirmDeleteParcelaId(undefined);
    setDeletingId(id);
    
    const res = await deleteDespesa(accessToken, id, parcelaId);
    setDeletingId(null);
    if (res.success) {
      setActionFeedback({ type: 'success', message: 'Despesa excluída com sucesso.' });
      syncWithApi();
      invalidateAllPeriodCacheAndRefreshIfActive();
      setTimeout(() => setActionFeedback(null), 3000);
    } else {
      setActionFeedback({ type: 'error', message: res.error || 'Erro ao excluir despesa.' });
    }
  };

  const handleConfirmEstorno = async () => {
    const item = confirmEstornoDespesa;
    if (!item || estornando) return;
    setEstornando(true);
    try {
      const parcelaId = item.idParcela || item.idDespesa;
      if (parcelaId) {
        const res = await estornarDespesa(accessToken, parcelaId);
        if (res.success) {
          setActionFeedback({ type: 'success', message: 'Despesa estornada com sucesso na Superlógica.' });
        } else {
          setActionFeedback({ type: 'error', message: res.error || 'Erro ao estornar na Superlógica.' });
        }
      }
      setConfirmEstornoDespesa(null);
      syncWithApi();
      invalidateAllPeriodCacheAndRefreshIfActive();
      setTimeout(() => setActionFeedback(null), 3500);
    } finally {
      setEstornando(false);
    }
  };

  const handleToggleLiquidada = (item: DespesaItem) => {
    if (item.liquidada) {
      // Solicitar confirmação explícita antes de estornar uma despesa liquidada
      setConfirmEstornoDespesa(item);
      return;
    }

    // Abrir modal de liquidação com data, forma de pagamento, conta bancária, cheque, acréscimos/desconto e arquivos
    setLiquidatingExpense(item);
  };

  const formatCurrency = (val: number) => {
    return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(val);
  };

  const formatDate = (dateStr: string) => {
    if (!dateStr) return '-';
    const iso = normalizeSuperlogicaDateToIso(dateStr);
    if (!iso) return dateStr;
    const parts = iso.split('-');
    if (parts.length === 3) {
      return `${parts[2]}/${parts[1]}/${parts[0]}`;
    }
    return dateStr;
  };

  return (
    <div className="space-y-5 animate-in fade-in duration-200">
      {/* Cabeçalho Dinâmico no estilo Superlógica (data clicável abre o modal de filtros) */}
      <div className="space-y-3">
        <div className="min-w-0">
          <h1 className="text-2xl sm:text-[26px] font-semibold text-slate-800 tracking-tight leading-tight flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className="font-normal text-slate-500">Despesas</span>
            <button
              type="button"
              onClick={openFilterModal}
              title="Clique para personalizar período, condomínio e filtros"
              className="group inline-flex items-center gap-1.5 font-semibold text-slate-900 hover:text-blue-700 border-b-2 border-dashed border-slate-300 hover:border-blue-500 pb-0.5 transition-colors cursor-pointer tabular-nums text-left"
            >
              {searchAllMode ? (
                <span>em todos os meses</span>
              ) : startDate || endDate ? (
                <span>
                  de {startDate ? formatDate(startDate) : 'Início'} até {endDate ? formatDate(endDate) : 'Fim'}
                </span>
              ) : (
                <span>do condomínio</span>
              )}
              <ChevronDown className="w-4 h-4 text-slate-400 group-hover:text-blue-600 transition-colors shrink-0" />
            </button>
          </h1>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 mt-1.5">
            <span className="font-medium text-slate-700">{condominioNome}</span>
            <span aria-hidden="true">·</span>
            <span>
              Por{' '}
              {filtrarPorDateType === 'vencimento'
                ? 'Vencimento'
                : filtrarPorDateType === 'liquidacao'
                ? 'Liquidação'
                : 'Competência'}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Status:{' '}
              {apiStatusFilter === 'liquidadas'
                ? 'Liquidadas'
                : apiStatusFilter === 'pendentes'
                ? 'Pendentes'
                : statusFilter === 'todos'
                ? 'Todas'
                : statusFilter === 'pendentes'
                ? 'A vencer'
                : statusFilter === 'liquidadas'
                ? 'Pagas'
                : 'Em atraso'}
            </span>
            {selectedFormasPag.size < FORMAS_PAGAMENTO.length && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-medium text-blue-700">
                  {selectedFormasPag.size === 0
                    ? 'Forma: Nenhuma'
                    : selectedFormasPag.size === 1
                    ? `Forma: ${getFormaPagamentoNome(Array.from<string>(selectedFormasPag)[0] || '')}`
                    : `Formas: ${selectedFormasPag.size} de ${FORMAS_PAGAMENTO.length}`}
                </span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">
              {summaryMetrics.countExibido}{' '}
              {summaryMetrics.countExibido === 1 ? 'lançamento' : 'lançamentos'}
            </span>
            {(loading || searchAllLoading) && (
              <>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1 text-blue-600 font-medium tabular-nums">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>
                    {loadingProgress && loadingProgress.total > 1
                      ? `Atualizando (${loadingProgress.done}/${loadingProgress.total} condomínios)...`
                      : 'Atualizando...'}
                  </span>
                </span>
              </>
            )}
          </div>
        </div>

        {/* Barra de Ação Principal: "+ Nova ▾" à esquerda + Seletor de mês centralizado na página */}
        <div className="grid grid-cols-1 md:grid-cols-3 items-center gap-3 pt-1">
          {/* Botão "+ Nova ▾" com menu dropdown flutuante */}
          <div ref={novaMenuRef} className="relative justify-self-start">
            <button
              type="button"
              id="btn-nova-despesa-from-list"
              onClick={() => setIsNovaMenuOpen((prev) => !prev)}
              aria-expanded={isNovaMenuOpen}
              aria-haspopup="menu"
              className="px-4 py-2 text-xs sm:text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors shadow-xs inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              <span>Nova</span>
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform duration-150 ${
                  isNovaMenuOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {isNovaMenuOpen && (
              <div
                role="menu"
                className="absolute left-0 top-full mt-1.5 w-64 bg-white rounded-xl border border-slate-200 shadow-xl py-1.5 z-40 animate-in fade-in zoom-in-95 duration-100"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setIsNovaMenuOpen(false);
                    onNavigateToForm();
                  }}
                  className="w-full text-left px-3.5 py-2.5 hover:bg-slate-50 transition-colors flex items-start gap-2.5 cursor-pointer"
                >
                  <FilePlus2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <span className="block text-xs font-semibold text-slate-900">
                      Apenas uma despesa
                    </span>
                    <span className="block text-[11px] text-slate-500 mt-0.5">
                      Abrir formulário sobreposto de lançamento
                    </span>
                  </div>
                </button>

                {onOpenInstallmentForm && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setIsNovaMenuOpen(false);
                      onOpenInstallmentForm();
                    }}
                    className="w-full text-left px-3.5 py-2.5 hover:bg-slate-50 transition-colors flex items-start gap-2.5 cursor-pointer"
                  >
                    <Layers className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <span className="block text-xs font-semibold text-slate-900">
                        Despesa parcelada
                      </span>
                      <span className="block text-[11px] text-slate-500 mt-0.5">
                        Dividir lançamento em várias parcelas
                      </span>
                    </div>
                  </button>
                )}

                {onOpenBatchImport && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setIsNovaMenuOpen(false);
                      onOpenBatchImport();
                    }}
                    className="w-full text-left px-3.5 py-2.5 hover:bg-slate-50 transition-colors flex items-start gap-2.5 cursor-pointer"
                  >
                    <FileSpreadsheet className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <span className="block text-xs font-semibold text-slate-900">
                        Várias despesas
                      </span>
                      <span className="block text-[11px] text-slate-500 mt-0.5">
                        Importar em lote (Excel, DARF ou FGTS)
                      </span>
                    </div>
                  </button>
                )}

                {onOpenPendingRecurrent && (
                  <>
                    <div className="my-1 border-t border-slate-100" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setIsNovaMenuOpen(false);
                        onOpenPendingRecurrent();
                      }}
                      className="w-full text-left px-3.5 py-2.5 hover:bg-slate-50 transition-colors flex items-start justify-between gap-2 cursor-pointer"
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        <Repeat className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          <span className="block text-xs font-semibold text-slate-900">
                            Despesas não lançadas
                          </span>
                          <span className="block text-[11px] text-slate-500 mt-0.5">
                            Lançar contratos recorrentes pendentes
                          </span>
                        </div>
                      </div>
                      {countPendingRecurrent > 0 && (
                        <span className="text-xs font-mono font-bold tabular-nums text-amber-700 shrink-0">
                          {countPendingRecurrent}
                        </span>
                      )}
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          {/* Navegação rápida por mês centralizada na página (< Out/2026 | Nov/2026 | Dez/2026 >) */}
          <div className="flex items-center justify-center">
            <div className="inline-flex items-center rounded-lg border border-slate-200 bg-white overflow-hidden divide-x divide-slate-200 shadow-2xs">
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
                onClick={handleCenterMonthClick}
                className="px-3.5 py-1.5 text-xs font-semibold bg-blue-50 text-blue-700 hover:bg-blue-100/70 transition-colors cursor-pointer whitespace-nowrap tabular-nums"
                title="Personalizar período e filtros"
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
          </div>

          <div className="hidden md:block" aria-hidden="true" />
        </div>
      </div>

      {/* Aba Geral: Resumo Financeiro | Pendências e resumo */}
      {workspaceSection === 'geral' && (
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
            {/* Coluna Financeiro */}
            <div className="p-4 sm:p-5">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                  <Wallet className="w-4 h-4 text-blue-600" />
                  <span>Financeiro</span>
                </div>
                {statusFilter !== 'todos' && (
                  <button
                    type="button"
                    onClick={() => setStatusFilter('todos')}
                    className="text-[11px] font-medium text-blue-600 hover:text-blue-800 cursor-pointer"
                  >
                    Mostrar todas
                  </button>
                )}
              </div>

              <div className="space-y-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter('liquidadas');
                    onOpenDespesasTab?.();
                  }}
                  className={`w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                    statusFilter === 'liquidadas'
                      ? 'bg-emerald-50 ring-1 ring-emerald-200'
                      : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="font-mono text-xs font-bold tabular-nums text-emerald-700 w-28 shrink-0">
                      {formatCurrency(summaryMetrics.totalPagas)}
                    </span>
                    <span className="text-xs text-slate-700 truncate">
                      <strong className="font-semibold tabular-nums">{summaryMetrics.countPagas}</strong>{' '}
                      {summaryMetrics.countPagas === 1 ? 'despesa paga' : 'despesas pagas'}
                    </span>
                  </div>
                  <span className="text-[11px] text-emerald-700 font-medium shrink-0">Pagas</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter('pendentes');
                    onOpenDespesasTab?.();
                  }}
                  className={`w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                    statusFilter === 'pendentes'
                      ? 'bg-amber-50 ring-1 ring-amber-200'
                      : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="font-mono text-xs font-bold tabular-nums text-amber-700 w-28 shrink-0">
                      {formatCurrency(summaryMetrics.totalAVencer)}
                    </span>
                    <span className="text-xs text-slate-700 truncate">
                      <strong className="font-semibold tabular-nums">{summaryMetrics.countAVencer}</strong>{' '}
                      {summaryMetrics.countAVencer === 1 ? 'despesa a vencer' : 'despesas a vencer'}
                    </span>
                  </div>
                  <span className="text-[11px] text-amber-700 font-medium shrink-0">A vencer</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter('vencidas');
                    onOpenDespesasTab?.();
                  }}
                  className={`w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                    statusFilter === 'vencidas'
                      ? 'bg-rose-50 ring-1 ring-rose-200'
                      : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="font-mono text-xs font-bold tabular-nums text-rose-700 w-28 shrink-0">
                      {formatCurrency(summaryMetrics.totalEmAtraso)}
                    </span>
                    <span className="text-xs text-slate-700 truncate">
                      <strong className="font-semibold tabular-nums">{summaryMetrics.countEmAtraso}</strong>{' '}
                      {summaryMetrics.countEmAtraso === 1 ? 'despesa em atraso' : 'despesas em atraso'}
                    </span>
                  </div>
                  <span className="text-[11px] text-rose-700 font-medium shrink-0">Em atraso</span>
                </button>
              </div>
            </div>

            {/* Coluna Pendências */}
            <div className="p-4 sm:p-5 flex flex-col justify-between">
              <div>
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 mb-3">
                  <ListChecks className="w-4 h-4 text-blue-600" />
                  <span>Pendências e resumo</span>
                </div>

                <div className="space-y-1.5">
                  {onOpenPendingRecurrent && (
                    <button
                      type="button"
                      onClick={onOpenPendingRecurrent}
                      className="w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-lg text-left hover:bg-slate-50 transition-colors cursor-pointer"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span
                          className={`font-mono text-xs font-bold tabular-nums w-12 shrink-0 ${
                            countPendingRecurrent > 0 ? 'text-amber-700' : 'text-emerald-700'
                          }`}
                        >
                          {countPendingRecurrent}
                        </span>
                        <span className="text-xs text-slate-700 truncate">
                          Despesas recorrentes não lançadas na competência
                        </span>
                      </div>
                      <span className="text-[11px] text-blue-600 font-medium shrink-0">Conferir</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setStatusFilter('todos');
                      onOpenDespesasTab?.();
                    }}
                    className="w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-lg text-left hover:bg-slate-50 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="font-mono text-xs font-bold tabular-nums text-slate-800 w-12 shrink-0">
                        {summaryMetrics.countBase}
                      </span>
                      <span className="text-xs text-slate-700 truncate">
                        Total de despesas no período
                      </span>
                    </div>
                    <span className="font-mono text-xs font-bold tabular-nums text-slate-900 shrink-0">
                      {formatCurrency(
                        summaryMetrics.totalPagas +
                          summaryMetrics.totalAVencer +
                          summaryMetrics.totalEmAtraso
                      )}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Action Feedback Banner (Fixed to Bottom Right) */}
      {actionFeedback && (
        <div className="fixed bottom-6 right-6 z-50 animate-in slide-in-from-bottom-5 fade-in duration-300">
          <div
            className={`p-4 rounded-xl border shadow-lg text-sm flex items-center gap-4 ${
              actionFeedback.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-red-50 border-red-200 text-red-800'
            }`}
          >
            <span>{actionFeedback.message}</span>
            <button
              type="button"
              onClick={() => setActionFeedback(null)}
              className="text-xs font-semibold underline hover:opacity-80"
            >
              Fechar
            </button>
          </div>
        </div>
      )}

      {/* Aba Despesas: Tabela limpa e barra de pesquisa */}
      {workspaceSection === 'despesas' && (
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        {/* Navigation Tabs */}
        <div className="border-b border-slate-100 px-4 pt-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50/50">
          <div className="flex items-center gap-1">
            <button
              type="button"
              id="tab-despesas-todas"
              onClick={() => setActiveTab('todas')}
              className={`px-3.5 py-2 text-xs font-semibold rounded-t-xl transition-colors cursor-pointer border-b-2 flex items-center gap-2 ${
                activeTab === 'todas'
                  ? 'border-blue-600 text-blue-600 bg-white shadow-xs'
                  : 'border-transparent text-slate-500 hover:text-slate-800 hover:bg-slate-100/60'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Todas as Despesas</span>
              <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-blue-100 text-blue-800 font-semibold">
                {activeSourceExpenses.length}
              </span>
            </button>

            <button
              type="button"
              id="tab-despesas-avulsas"
              onClick={() => setActiveTab('avulsas')}
              className={`px-3.5 py-2 text-xs font-semibold rounded-t-xl transition-colors cursor-pointer border-b-2 flex items-center gap-2 ${
                activeTab === 'avulsas'
                  ? 'border-blue-600 text-blue-600 bg-white shadow-xs'
                  : 'border-transparent text-slate-500 hover:text-slate-800 hover:bg-slate-100/60'
              }`}
            >
              <span>Despesas Avulsas</span>
              <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-slate-200 text-slate-700">
                {activeSourceExpenses.filter((d) => d.recorrente === 'avulsa' || d.recorrente === 'extraordinaria').length}
              </span>
            </button>

            <button
              type="button"
              id="tab-despesas-recorrentes"
              onClick={() => setActiveTab('recorrentes')}
              className={`px-3.5 py-2 text-xs font-semibold rounded-t-xl transition-colors cursor-pointer border-b-2 flex items-center gap-2 ${
                activeTab === 'recorrentes'
                  ? 'border-blue-600 text-blue-600 bg-white shadow-xs'
                  : 'border-transparent text-slate-500 hover:text-slate-800 hover:bg-slate-100/60'
              }`}
            >
              <Repeat className="w-3.5 h-3.5" />
              <span>Recorrentes</span>
              <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-purple-100 text-purple-800 font-semibold">
                {activeSourceExpenses.filter((d) => d.recorrente.startsWith('recorrente') || d.recorrente === 'sindico').length}
              </span>
            </button>
          </div>

          {/* Quick Status Filter Tabs */}
          <div className="flex items-center gap-1.5 pb-2 sm:pb-0">
            <span className="text-[11px] text-slate-400 font-medium mr-1">Status:</span>
            {(
              [
                { id: 'todos', label: 'Todas' },
                { id: 'pendentes', label: 'A vencer' },
                { id: 'liquidadas', label: 'Pagas' },
                { id: 'vencidas', label: 'Em atraso' },
              ] as const
            ).map((st) => (
              <button
                key={st.id}
                type="button"
                onClick={() => setStatusFilter(st.id)}
                className={`px-2 py-1 text-[11px] font-medium rounded-lg transition-colors cursor-pointer ${
                  statusFilter === st.id
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-200/70'
                }`}
              >
                {st.label}
              </button>
            ))}
          </div>
        </div>

        {/* Search & Category Filter Bar */}
        <div className="p-3 sm:p-4 border-b border-slate-100 bg-white space-y-2.5">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSearchLocal();
              }}
              className="md:col-span-2 flex items-stretch rounded-xl overflow-hidden border border-slate-300 focus-within:border-blue-600 focus-within:ring-2 focus-within:ring-blue-600/15 bg-white transition-all"
            >
              <div className="relative flex-1 min-w-0">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Pesquisar por fornecedor, complemento, conta ou documento..."
                  className="w-full h-full pl-9 pr-3 py-2 text-xs sm:text-sm bg-white text-slate-800 placeholder:text-slate-400 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                title="Pesquisar apenas nas despesas carregadas na tela atual"
                className="px-3 sm:px-4 py-2 text-xs sm:text-[13px] font-semibold text-white bg-[#86bc42] hover:bg-[#76ab35] active:bg-[#699a2d] transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                Buscar
              </button>

              <button
                type="button"
                onClick={() => void handleSearchAllMonths()}
                disabled={searchAllLoading}
                title="Pesquisar em todos os meses para este condomínio na Superlógica"
                className={`px-3 sm:px-4 py-2 text-xs sm:text-[13px] font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 border-l border-white/30 disabled:opacity-70 ${
                  searchAllMode
                    ? 'bg-slate-600 text-white hover:bg-slate-700'
                    : 'bg-slate-300/90 text-slate-700 hover:bg-slate-300'
                }`}
              >
                {searchAllLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Buscar em tudo</span>
              </button>

              <button
                type="button"
                onClick={handleClearSearch}
                disabled={!searchTerm && !searchAllMode && !searchAllError}
                title="Limpar pesquisa"
                aria-label="Limpar pesquisa"
                className="px-2.5 sm:px-3 py-2 bg-slate-300/90 hover:bg-slate-300 text-slate-600 hover:text-slate-900 border-l border-slate-400/40 transition-colors cursor-pointer shrink-0 flex items-center justify-center disabled:opacity-45 disabled:cursor-default"
              >
                <X className="w-4 h-4 stroke-[2.5]" />
              </button>
            </form>

            {/* Conta Contábil Filter */}
            <div>
              <select
                value={contaFilter}
                onChange={(e) => setContaFilter(e.target.value)}
                className="w-full h-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600 focus:bg-white transition-all text-slate-700"
              >
                <option value="todas">Todas as Contas Contábeis</option>
                {groupedContas.map(([groupKey, groupList]) => (
                  <optgroup key={groupKey} label={`Grupo ${groupKey}`}>
                    {groupList.map((c) => (
                      <option key={c.codigo} value={c.codigo}>
                        {c.codigo} - {c.nome}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>
          </div>

          {searchAllMode && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-100 border border-slate-200 text-xs text-slate-700">
              <div className="flex items-center gap-2 min-w-0">
                {searchAllLoading ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 text-blue-600 animate-spin shrink-0" />
                    <span>
                      Buscando lançamentos em todos os meses de <strong>{condominioNome}</strong> na Superlógica...
                    </span>
                  </>
                ) : (
                  <>
                    <Search className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    <span className="truncate">
                      Resultados em <strong>todos os meses</strong>
                      {searchTerm.trim() ? (
                        <>
                          {' '}para <strong className="text-slate-900">&ldquo;{searchTerm.trim()}&rdquo;</strong>
                        </>
                      ) : null}
                      {' '}· <strong className="tabular-nums">{displayedExpenses.length}</strong>{' '}
                      {displayedExpenses.length === 1 ? 'lançamento' : 'lançamentos'}
                    </span>
                  </>
                )}
              </div>
              <button
                type="button"
                onClick={exitSearchAllMode}
                className="text-[11px] font-semibold text-blue-600 hover:text-blue-800 whitespace-nowrap cursor-pointer"
              >
                {searchAllLoading ? 'Cancelar busca' : 'Voltar ao período da tela'}
              </button>
            </div>
          )}

          {searchAllError && (
            <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700">
              <span>{searchAllError}</span>
              <button
                type="button"
                onClick={() => setSearchAllError(null)}
                className="text-[11px] font-semibold underline cursor-pointer shrink-0"
              >
                Fechar
              </button>
            </div>
          )}
        </div>

        {/* List Table / Cards */}
        {(loading && !searchAllMode && displayedExpenses.length === 0) ||
        (searchAllMode && searchAllLoading) ? (
          <div className="p-12 text-center">
            <Loader2 className="w-7 h-7 text-blue-600 animate-spin mx-auto mb-3" />
            <h4 className="text-sm font-semibold text-slate-800">
              {searchAllMode ? 'Pesquisando em todos os meses...' : 'Sincronizando despesas...'}
            </h4>
            <p className="text-xs text-slate-500 mt-1">
              {searchAllMode
                ? 'Consultando todo o histórico de lançamentos deste condomínio na Superlógica.'
                : 'Buscando lançamentos atualizados na Superlógica.'}
            </p>
          </div>
        ) : displayedExpenses.length === 0 ? (
          <div className="p-12 text-center">
            <div className="w-12 h-12 rounded-2xl bg-slate-100 flex items-center justify-center text-slate-400 mx-auto mb-3">
              <Layers className="w-6 h-6" />
            </div>
            <h4 className="text-sm font-semibold text-slate-800">
              Nenhuma despesa encontrada
            </h4>
            <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
              {searchAllMode
                ? 'Nenhum lançamento em todo o histórico deste condomínio corresponde aos parâmetros informados.'
                : searchTerm || statusFilter !== 'todos' || startDate || endDate || contaFilter !== 'todas' || selectedFormasPag.size < FORMAS_PAGAMENTO.length
                ? 'Nenhum lançamento corresponde aos filtros ativos no momento. Tente buscar em todos os meses ou redefinir os filtros.'
                : 'Nenhuma despesa registrada para este condomínio.'}
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              {!searchAllMode && (searchTerm.trim() || contaFilter !== 'todas') && (
                <button
                  type="button"
                  onClick={() => void handleSearchAllMonths()}
                  className="px-3.5 py-2 text-xs font-semibold text-white bg-slate-700 hover:bg-slate-800 rounded-xl transition-colors cursor-pointer"
                >
                  Buscar em todos os meses
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  const now = new Date();
                  const range = getMonthIsoRange(now.getFullYear(), now.getMonth());
                  setSearchTerm('');
                  exitSearchAllMode();
                  setStatusFilter('todos');
                  setContaFilter('todas');
                  setSelectedFormasPag(new Set(FORMAS_PAGAMENTO.map((f) => f.id)));
                  setApiStatusFilter('todas');
                  setFiltrarPorDateType('vencimento');
                  setDateMode('mes');
                  setStartDate(range.start);
                  setEndDate(range.end);
                  updateActiveMonthRef({ year: range.year, month: range.month });
                  syncWithApi({
                    dtInicio: range.start,
                    dtFim: range.end,
                    comStatus: 'todas',
                    filtrarpor: 'vencimento',
                  });
                }}
                className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors cursor-pointer"
              >
                Limpar Todos os Filtros
              </button>
              <button
                type="button"
                onClick={onNavigateToForm}
                className="px-4 py-2 text-xs font-semibold text-blue-600 bg-blue-50 hover:bg-blue-100 rounded-xl transition-colors inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Lançar Despesa
              </button>
            </div>
          </div>
        ) : (
          <div ref={listCardRef} className="divide-y divide-slate-100">
            {paginatedExpenses.map((despesa, rowIdx) => {
              const isRecorrente = despesa.recorrente.startsWith('recorrente');
              const vTime = parseSafeDate(despesa.vencimento);
              const isOverdue = !despesa.liquidada && vTime !== null && vTime < new Date().setHours(0, 0, 0, 0);
              const rowCondoNome = condominioId === '-1' ? getExpenseCondominioNome(despesa) : '';

              return (
                <div
                  key={`${despesa.idCondominio || 'c'}_${despesa.id}_${rowIdx}`}
                  className="p-4 sm:p-5 hover:bg-slate-50/60 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                >
                  {/* Main Information */}
                  <div className="space-y-1.5 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {rowCondoNome && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold bg-blue-50 text-blue-700 border border-blue-200 max-w-[220px] truncate">
                          <Building2 className="w-3 h-3 shrink-0" />
                          <span className="truncate">{rowCondoNome}</span>
                        </span>
                      )}

                      <span className="font-semibold text-sm text-slate-900 truncate">
                        {despesa.fornecedor}
                      </span>

                      {/* Interactive Recurrence Badge */}
                      {(() => {
                        const rec = despesa.recorrente;
                        let label = 'Avulsa';
                        let badgeClass =
                          'bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200/80 hover:border-slate-300';

                        if (rec === 'recorrente_fixa') {
                          label = 'Recorrente Fixa (Contrato)';
                          badgeClass =
                            'bg-indigo-50 text-indigo-700 border-indigo-200 hover:bg-indigo-100 hover:border-indigo-300';
                        } else if (rec === 'recorrente_variavel') {
                          label = 'Recorrente Variável (Consumo)';
                          badgeClass =
                            'bg-cyan-50 text-cyan-700 border-cyan-200 hover:bg-cyan-100 hover:border-cyan-300';
                        } else if (rec === 'sindico') {
                          label = 'Recorrente Síndico';
                          badgeClass =
                            'bg-purple-50 text-purple-700 border-purple-200 hover:bg-purple-100 hover:border-purple-300';
                        } else if (rec === 'extraordinaria') {
                          label = 'Extraordinária';
                          badgeClass =
                            'bg-amber-50 text-amber-700 border-amber-200 hover:bg-amber-100 hover:border-amber-300';
                        }

                        return (
                          <button
                            type="button"
                            onClick={() => handleOpenRecorrenciaModal(despesa)}
                            title="Clique para alterar o tipo de recorrência"
                            className={`px-2 py-0.5 rounded-md text-[10px] font-semibold border inline-flex items-center gap-1 transition-colors cursor-pointer ${badgeClass}`}
                          >
                            <span>{label}</span>
                            <Edit3 className="w-2.5 h-2.5 opacity-75" />
                          </button>
                        );
                      })()}

                      {/* Parcela Badge ("1 de 2", "2 de 2", "1 de 12", etc.) */}
                      {despesa.numParcela && (
                        <span
                          title="Parcela do lançamento"
                          className="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-violet-50 text-violet-700 border border-violet-200 inline-flex items-center"
                        >
                          {despesa.numParcela}
                        </span>
                      )}

                      {/* Status Badge */}
                      {despesa.liquidada ? (
                        <span className="px-2 py-0.5 rounded-md text-[10px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200 flex items-center gap-1">
                          <CheckCircle2 className="w-3 h-3" />
                          Liquidada ({formatDate(despesa.dataLiquidacao || '')})
                        </span>
                      ) : isOverdue ? (
                        <span className="px-2 py-0.5 rounded-md text-[10px] font-medium bg-rose-50 text-rose-700 border border-rose-200 flex items-center gap-1">
                          <AlertTriangle className="w-3 h-3" />
                          Vencida
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-md text-[10px] font-medium bg-amber-50 text-amber-700 border border-amber-200 flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          Pendente
                        </span>
                      )}
                    </div>

                    {despesa.complemento && despesa.complemento.trim() !== '' && (
                      <p className="text-xs text-slate-600 line-clamp-1">
                        {despesa.complemento}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-400">
                      <span className="flex items-center gap-1 font-mono text-slate-500">
                        <Layers className="w-3 h-3 text-slate-400" />
                        {despesa.contaContabil} • {despesa.descricaoConta}
                      </span>

                      <span className="flex items-center gap-1">
                        <Calendar className="w-3 h-3 text-slate-400" />
                        Venc: <strong className="text-slate-600 font-semibold">{formatDate(despesa.vencimento)}</strong>
                      </span>

                      {despesa.numeroDocumento && (
                        <span className="text-slate-400">
                          Doc: <strong className="text-slate-600">{despesa.numeroDocumento}</strong>
                        </span>
                      )}

                      {despesa.formaPagamentoNome && (
                        <span className="text-slate-400">
                          Forma: <strong className="text-slate-600">{despesa.formaPagamentoNome}</strong>
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Amount and Action Controls */}
                  <div className="flex sm:flex-col items-center sm:items-end justify-between sm:justify-center gap-2 shrink-0 border-t sm:border-t-0 pt-3 sm:pt-0 border-slate-100">
                    <div className="text-right">
                      <span className="text-base sm:text-lg font-bold text-slate-900 font-mono">
                        {formatCurrency(despesa.valor)}
                      </span>
                      {((despesa.valorDesconto ?? 0) > 0 || (despesa.valorJuros ?? 0) > 0 || (despesa.valorMulta ?? 0) > 0) && (
                        <div className="flex flex-wrap justify-end gap-x-2 gap-y-0.5 text-[10px] font-mono mt-0.5">
                          {(despesa.valorDesconto ?? 0) > 0 && (
                            <span className="text-emerald-600">Desc -{formatCurrency(despesa.valorDesconto!)}</span>
                          )}
                          {(despesa.valorJuros ?? 0) > 0 && (
                            <span className="text-amber-600">Juros +{formatCurrency(despesa.valorJuros!)}</span>
                          )}
                          {(despesa.valorMulta ?? 0) > 0 && (
                            <span className="text-rose-600">Multa +{formatCurrency(despesa.valorMulta!)}</span>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleToggleLiquidada(despesa)}
                        title={despesa.liquidada ? 'Estornar liquidação' : 'Marcar como liquidada'}
                        className={`p-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer flex items-center gap-1 ${
                          despesa.liquidada
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                            : 'bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200'
                        }`}
                      >
                        {despesa.liquidada ? (
                          <>
                            <Undo2 className="w-3.5 h-3.5 text-emerald-700" />
                            <span className="text-[10px] hidden md:inline">Estornar</span>
                          </>
                        ) : (
                          <>
                            <CheckCircle2 className="w-3.5 h-3.5 text-slate-600" />
                            <span className="text-[10px] hidden md:inline">Liquidar</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => setViewingExpense(despesa)}
                        title="Visualizar Despesa"
                        className="p-1.5 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors border border-slate-200 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        onClick={() => handleOpenEdit(despesa)}
                        disabled={loadingEditId === despesa.id}
                        title={
                          despesa.idOrigemRetencao
                            ? `Editar retenção na Nota Fiscal de origem #${cleanNumericId(despesa.idOrigemRetencao)}`
                            : 'Editar Despesa'
                        }
                        className="p-1.5 text-slate-500 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors border border-slate-200 cursor-pointer disabled:opacity-50"
                      >
                        {loadingEditId === despesa.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600" />
                        ) : (
                          <Edit2 className="w-3.5 h-3.5" />
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => requestDelete(despesa)}
                        disabled={deletingId === despesa.id || despesa.liquidada}
                        title={
                          despesa.liquidada
                            ? 'Despesa liquidada não pode ser excluída. Estorne a liquidação primeiro.'
                            : 'Excluir Despesa'
                        }
                        className={`p-1.5 rounded-lg transition-colors border border-slate-200 ${
                          despesa.liquidada
                            ? 'text-slate-300 bg-slate-50 cursor-not-allowed opacity-60'
                            : 'text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer disabled:opacity-50'
                        }`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {isAllCondosPagination && displayedExpenses.length > ALL_CONDOS_PAGE_SIZE && (
          <div className="px-4 sm:px-5 py-3 bg-slate-50/80 border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-2.5 text-xs">
            <span className="text-slate-600 tabular-nums">
              Exibindo{' '}
              <strong className="text-slate-900">
                {(safeCurrentPage - 1) * ALL_CONDOS_PAGE_SIZE + 1}–
                {Math.min(safeCurrentPage * ALL_CONDOS_PAGE_SIZE, displayedExpenses.length)}
              </strong>{' '}
              de <strong className="text-slate-900">{displayedExpenses.length}</strong> despesas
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
      </div>
      )}

      {/* Modal de Personalização de Período e Filtros (estilo Superlógica) */}
      {isFilterModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs animate-in fade-in duration-150"
          onClick={() => setIsFilterModalOpen(false)}
        >
          <form
            onSubmit={handleApplyFilterModal}
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-md w-full max-h-[90vh] flex flex-col overflow-hidden animate-in zoom-in-95 duration-150"
          >
            {/* Header */}
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
                  <Calendar className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Personalizar filtros</h3>
                  <p className="text-[11px] text-slate-500">Período, condomínio, situação e forma de pagamento</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsFilterModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer"
                aria-label="Fechar filtros"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Body */}
            <div className="p-5 space-y-4 overflow-y-auto">
              {/* 1. Grupo de clientes */}
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700">
                  Grupo de clientes
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setDraftClientScope('atual')}
                    disabled={!lastSpecificCondominio && condominioId === '-1'}
                    className={`px-3 py-2.5 rounded-xl border text-left transition-all cursor-pointer disabled:opacity-50 ${
                      draftClientScope === 'atual'
                        ? 'border-blue-600 bg-blue-50/70 text-blue-900 ring-1 ring-blue-600/20'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 text-xs font-semibold">
                      <Building2 className="w-3.5 h-3.5 shrink-0" />
                      <span>Condomínio Atual</span>
                    </div>
                    <p className="text-[11px] text-slate-500 truncate mt-0.5">
                      {condominioId !== '-1'
                        ? condominioNome
                        : lastSpecificCondominio?.nome || 'Selecionar condomínio'}
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setDraftClientScope('todos')}
                    className={`px-3 py-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                      draftClientScope === 'todos'
                        ? 'border-blue-600 bg-blue-50/70 text-blue-900 ring-1 ring-blue-600/20'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 text-xs font-semibold">
                      <Layers className="w-3.5 h-3.5 shrink-0" />
                      <span>Todos os Condomínios</span>
                    </div>
                    <p className="text-[11px] text-slate-500 truncate mt-0.5">
                      Visão consolidada geral
                    </p>
                  </button>
                </div>
              </div>

              {/* 2. Período (Por mês, Por ano, Personalizado) */}
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-slate-700">Período</label>
                <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-100">
                  {(
                    [
                      { id: 'mes', label: 'Por mês' },
                      { id: 'ano', label: 'Por ano' },
                      { id: 'personalizado', label: 'Personalizado' },
                    ] as const
                  ).map((modeOpt) => (
                    <button
                      key={modeOpt.id}
                      type="button"
                      onClick={() => setDraftDateMode(modeOpt.id)}
                      className={`py-1.5 px-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                        draftDateMode === modeOpt.id
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {modeOpt.label}
                    </button>
                  ))}
                </div>

                {draftDateMode === 'mes' && (
                  <div className="grid grid-cols-3 gap-2 pt-1">
                    <div className="col-span-2">
                      <select
                        value={draftMonth}
                        onChange={(e) => setDraftMonth(Number(e.target.value))}
                        className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:bg-white focus:outline-none text-slate-800"
                      >
                        {MONTH_FULL_NAMES.map((name, idx) => (
                          <option key={name} value={idx}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <select
                        value={draftYear}
                        onChange={(e) => setDraftYear(Number(e.target.value))}
                        className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:bg-white focus:outline-none text-slate-800 tabular-nums"
                      >
                        {yearOptions.map((y) => (
                          <option key={y} value={y}>
                            {y}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}

                {draftDateMode === 'ano' && (
                  <div className="pt-1">
                    <select
                      value={draftYear}
                      onChange={(e) => setDraftYear(Number(e.target.value))}
                      className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:bg-white focus:outline-none text-slate-800 tabular-nums"
                    >
                      {yearOptions.map((y) => (
                        <option key={y} value={y}>
                          Ano completo de {y} (01/01/{y} até 31/12/{y})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {draftDateMode === 'personalizado' && (
                  <div className="grid grid-cols-2 gap-2.5 pt-1">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 mb-1">
                        Data inicial
                      </label>
                      <input
                        type="date"
                        value={draftStartDate}
                        onChange={(e) => setDraftStartDate(e.target.value)}
                        required
                        className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:bg-white focus:outline-none text-slate-800"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 mb-1">
                        Data final
                      </label>
                      <input
                        type="date"
                        value={draftEndDate}
                        onChange={(e) => setDraftEndDate(e.target.value)}
                        required
                        className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:bg-white focus:outline-none text-slate-800"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* 3. Situação (Liquidadas, Pendentes, Todas) */}
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700">Situação</label>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { id: 'todas', label: 'Todas' },
                      { id: 'pendentes', label: 'Pendentes' },
                      { id: 'liquidadas', label: 'Liquidadas' },
                    ] as const
                  ).map((stOpt) => (
                    <button
                      key={stOpt.id}
                      type="button"
                      onClick={() => setDraftApiStatus(stOpt.id)}
                      className={`py-2 px-2.5 text-xs font-semibold rounded-xl border transition-colors cursor-pointer ${
                        draftApiStatus === stOpt.id
                          ? 'border-blue-600 bg-blue-50 text-blue-800'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {stOpt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* 4. Filtrar data por (Vencimento, Liquidação, Competência) */}
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700">
                  Filtrar data por
                </label>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { id: 'vencimento', label: 'Vencimento' },
                      { id: 'liquidacao', label: 'Liquidação' },
                      { id: 'competencia', label: 'Competência' },
                    ] as const
                  ).map((dtOpt) => (
                    <button
                      key={dtOpt.id}
                      type="button"
                      onClick={() => setDraftDateType(dtOpt.id)}
                      className={`py-2 px-2.5 text-xs font-semibold rounded-xl border transition-colors cursor-pointer ${
                        draftDateType === dtOpt.id
                          ? 'border-blue-600 bg-blue-50 text-blue-800'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {dtOpt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* 5. Forma de pagamento (lista expansível com checkboxes marcados por padrão) */}
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700">
                  Forma de pagamento
                </label>
                <div className="border border-slate-200 rounded-xl overflow-hidden bg-slate-50">
                  <button
                    type="button"
                    onClick={() => setIsDraftFormaPagExpanded((prev) => !prev)}
                    aria-expanded={isDraftFormaPagExpanded}
                    className="w-full px-3 py-2 text-xs flex items-center justify-between gap-2 text-slate-800 hover:bg-slate-100/80 transition-colors cursor-pointer"
                  >
                    <span className="truncate font-medium">
                      {draftSelectedFormasPag.size === FORMAS_PAGAMENTO.length
                        ? `Todas (${FORMAS_PAGAMENTO.length} de ${FORMAS_PAGAMENTO.length})`
                        : draftSelectedFormasPag.size === 0
                        ? 'Nenhuma selecionada'
                        : draftSelectedFormasPag.size === 1
                        ? getFormaPagamentoNome(Array.from<string>(draftSelectedFormasPag)[0] || '')
                        : `${draftSelectedFormasPag.size} de ${FORMAS_PAGAMENTO.length} selecionadas`}
                    </span>
                    {isDraftFormaPagExpanded ? (
                      <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
                    )}
                  </button>

                  {isDraftFormaPagExpanded && (
                    <div className="bg-white border-t border-slate-200">
                      <div className="px-3 py-1.5 bg-slate-50/70 border-b border-slate-100 flex items-center justify-end gap-2 text-[11px]">
                        <button
                          type="button"
                          onClick={selectAllDraftFormasPag}
                          className="text-blue-600 hover:underline font-semibold cursor-pointer"
                        >
                          Marcar todas
                        </button>
                        <span className="text-slate-300">·</span>
                        <button
                          type="button"
                          onClick={selectNoneDraftFormasPag}
                          className="text-slate-500 hover:text-rose-600 hover:underline font-semibold cursor-pointer"
                        >
                          Desmarcar todas
                        </button>
                      </div>
                      <div className="max-h-48 overflow-y-auto divide-y divide-slate-100">
                        {FORMAS_PAGAMENTO.map((fp) => {
                          const isChecked = draftSelectedFormasPag.has(fp.id);
                          return (
                            <label
                              key={fp.id}
                              className="flex items-center gap-2.5 px-3 py-2 text-xs text-slate-700 hover:bg-slate-50 cursor-pointer select-none"
                            >
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={() => toggleDraftFormaPag(fp.id)}
                                className="w-3.5 h-3.5 text-blue-600 rounded border-slate-300 focus:ring-blue-500 cursor-pointer shrink-0"
                              />
                              <span className="truncate">{fp.nome}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Footer */}
            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setIsFilterModalOpen(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-xl transition-colors shadow-xs cursor-pointer"
              >
                Aplicar filtros
              </button>
            </div>
          </form>
        </div>
      )}

      {/* View Expense Modal */}
      {viewingExpense && (
        <ViewExpenseModal
          despesa={viewingExpense}
          condominioNome={getExpenseCondominioNome(viewingExpense)}
          accessToken={accessToken}
          todasDespesas={searchAllMode ? searchAllRawExpenses : despesas}
          onClose={() => setViewingExpense(null)}
          onEdit={() => {
            const target = viewingExpense;
            setViewingExpense(null);
            handleOpenEdit(target);
          }}
        />
      )}

      {/* Edit Expense Modal */}
      {editingExpense && (
        <EditExpenseModal
          key={`${editingExpense.idCondominio}_${editingExpense.idDespesa || editingExpense.id}_${editingExpense.idParcela || ''}`}
          despesa={editingExpense}
          contas={contas}
          condominioNome={getExpenseCondominioNome(editingExpense)}
          todasDespesas={searchAllMode ? searchAllRawExpenses : despesas}
          accessToken={accessToken}
          redirectedFromRetencao={redirectedFromRetencao}
          allowStandaloneRetentionEdit={editingChildStandalone}
          onClose={() => {
            setEditingExpense(null);
            setRedirectedFromRetencao(null);
            setEditingChildStandalone(false);
          }}
          onSwitchDespesa={(target, opts) => {
            setEditingExpense(target);
            setRedirectedFromRetencao(opts?.fromRetencao ?? null);
            setEditingChildStandalone(!!opts?.standaloneRetention);
          }}
          onSuccess={(updated) => {
            setEditingExpense(null);
            setRedirectedFromRetencao(null);
            setEditingChildStandalone(false);
            if (onExpenseUpdatedOptimistic) {
              onExpenseUpdatedOptimistic(updated);
            }
            setSearchAllRawExpenses((prev) =>
              prev.map((item) =>
                item.id === updated.id ||
                (updated.idParcela && item.idParcela === updated.idParcela) ||
                (updated.idDespesa && item.idDespesa === updated.idDespesa)
                  ? { ...item, ...updated }
                  : item
              )
            );
            setActionFeedback({ type: 'success', message: 'Despesa atualizada com sucesso.' });
            syncWithApi();
            invalidateAllPeriodCacheAndRefreshIfActive();
            setTimeout(() => setActionFeedback(null), 3000);
          }}
        />
      )}

      {/* Modal Alterar Tipo de Recorrência */}
      {recorrenciaModal.isOpen && recorrenciaModal.despesa && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs animate-in fade-in duration-150"
          onClick={() => {
            if (!recorrenciaModal.loading) {
              setRecorrenciaModal((prev) => ({ ...prev, isOpen: false }));
            }
          }}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-md w-full overflow-hidden animate-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="p-5 border-b border-slate-100 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-purple-100 text-purple-600 flex items-center justify-center shrink-0">
                  <Repeat className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Alterar Tipo de Recorrência
                  </h3>
                  <p className="text-xs text-slate-500">
                    Confirmar alteração para a despesa selecionada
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
              {/* Despesa Selecionada */}
              <div>
                <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1.5">
                  Despesa Selecionada:
                </label>
                <div className="bg-slate-50 p-2.5 rounded-xl border border-slate-200">
                  <div className="text-xs text-slate-800 flex items-center justify-between gap-2 py-0.5">
                    <div className="truncate min-w-0">
                      <strong className="text-slate-900 font-semibold">
                        {recorrenciaModal.despesa.fornecedor}
                      </strong>
                      <span className="text-slate-500 ml-1.5 text-[11px] truncate">
                        ({getExpenseCondominioNome(recorrenciaModal.despesa)} • Venc. {formatDate(recorrenciaModal.despesa.vencimento)})
                      </span>
                    </div>
                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 shrink-0">
                      {recorrenciaModal.despesa.recorrente === 'recorrente_fixa'
                        ? 'Fixa'
                        : recorrenciaModal.despesa.recorrente === 'recorrente_variavel'
                        ? 'Variável'
                        : recorrenciaModal.despesa.recorrente === 'sindico'
                        ? 'Síndico'
                        : recorrenciaModal.despesa.recorrente === 'extraordinaria'
                        ? 'Extraordinária'
                        : 'Avulsa'}
                    </span>
                  </div>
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
                    <div className="font-bold text-xs">Extraordinária / Avulsa</div>
                    <div className="text-[10px] opacity-75 mt-0.5">Não recorrente (pontual)</div>
                  </button>
                </div>
              </div>

              {/* Mensagem de confirmação explicativa */}
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl flex items-start gap-2.5 text-xs text-amber-900">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <span>
                  Esta alteração atualizará o cadastro de recorrência desta despesa na Superlógica e realocará automaticamente o item para a aba correspondente.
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
                    <span>Confirmar Alteração</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {confirmDeleteId && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full p-5 shadow-2xl border border-slate-200 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex flex-col items-center text-center space-y-3">
              <div className="w-12 h-12 bg-rose-100 rounded-full flex items-center justify-center mb-1">
                <Trash2 className="w-6 h-6 text-rose-600" />
              </div>
              <h3 className="text-lg font-bold text-slate-900">Excluir Despesa</h3>
              <p className="text-sm text-slate-500">
                Tem certeza de que deseja excluir esta despesa na Superlógica? Esta ação não poderá ser desfeita.
              </p>
            </div>
            
            <div className="flex gap-3 mt-6">
              <button
                type="button"
                onClick={() => {
                  setConfirmDeleteId(null);
                  setConfirmDeleteParcelaId(undefined);
                }}
                className="flex-1 px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-sm font-semibold rounded-xl transition-colors"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={confirmDelete}
                className="flex-1 px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white text-sm font-semibold rounded-xl transition-colors"
              >
                Excluir
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Estorno Confirmation Modal */}
      {confirmEstornoDespesa && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => {
            if (!estornando) setConfirmEstornoDespesa(null);
          }}
        >
          <div
            className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl border border-slate-200 animate-in fade-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex flex-col items-center text-center space-y-2.5">
              <div className="w-12 h-12 bg-amber-100 rounded-full flex items-center justify-center mb-1">
                <Undo2 className="w-6 h-6 text-amber-700" />
              </div>
              <h3 className="text-lg font-bold text-slate-900">Confirmar Estorno de Liquidação</h3>
              <p className="text-xs sm:text-sm text-slate-600">
                Tem certeza de que deseja estornar a liquidação desta despesa na Superlógica?
              </p>
            </div>

            <div className="mt-4 p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">Fornecedor:</span>
                <strong className="text-slate-900 truncate max-w-[230px]">
                  {confirmEstornoDespesa.fornecedor}
                </strong>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">Valor:</span>
                <strong className="text-slate-900 font-mono">
                  {formatCurrency(confirmEstornoDespesa.valor)}
                </strong>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">Liquidada em:</span>
                <strong className="text-emerald-700">
                  {formatDate(confirmEstornoDespesa.dataLiquidacao || '')}
                </strong>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">Vencimento:</span>
                <span className="text-slate-700 font-medium">
                  {formatDate(confirmEstornoDespesa.vencimento)}
                </span>
              </div>
            </div>

            <div className="mt-3 p-3 rounded-xl bg-amber-50 border border-amber-200 flex items-start gap-2 text-xs text-amber-900">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span>
                Ao estornar, o lançamento voltará ao status <strong>Pendente</strong> e a movimentação será removida da conciliação e do demonstrativo do período.
              </span>
            </div>

            <div className="flex gap-3 mt-5">
              <button
                type="button"
                onClick={() => setConfirmEstornoDespesa(null)}
                disabled={estornando}
                className="flex-1 px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-sm font-semibold rounded-xl transition-colors cursor-pointer disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirmEstorno}
                disabled={estornando}
                className="flex-1 px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white text-sm font-semibold rounded-xl transition-colors cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-50"
              >
                {estornando ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Estornando...</span>
                  </>
                ) : (
                  <>
                    <Undo2 className="w-4 h-4" />
                    <span>Confirmar Estorno</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Liquidar Despesa (estilo Superlógica) */}
      {liquidatingExpense && (
        <LiquidarDespesaModal
          despesa={liquidatingExpense}
          accessToken={accessToken}
          onClose={() => setLiquidatingExpense(null)}
          onSuccess={() => {
            setLiquidatingExpense(null);
            setActionFeedback({
              type: 'success',
              message: 'Despesa liquidada com sucesso na Superlógica!',
            });
            syncWithApi();
            invalidateAllPeriodCacheAndRefreshIfActive();
            setTimeout(() => setActionFeedback(null), 3500);
          }}
        />
      )}

      {/* Diagnostics Modal */}
      {showDiagnostics && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full max-h-[90vh] flex flex-col shadow-2xl border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            {/* Modal Header */}
            <div className="p-4 border-b border-slate-200 bg-slate-900 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Terminal className="w-5 h-5 text-emerald-400" />
                <div>
                  <h3 className="text-sm font-bold">Diagnóstico da API Superlógica</h3>
                  <p className="text-[11px] text-slate-400">Verificação de despesas liquidadas, pendentes e parâmetros da Edge Function</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowDiagnostics(false)}
                className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Content */}
            <div className="p-4 overflow-y-auto space-y-4 text-xs">
              {/* Summary Stats */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl">
                  <div className="text-slate-500 text-[10px] font-medium">Total em Memória</div>
                  <div className="text-lg font-bold text-slate-900">{despesas.length}</div>
                </div>
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl">
                  <div className="text-amber-700 text-[10px] font-medium">A Pagar (Pendentes)</div>
                  <div className="text-lg font-bold text-amber-900">{despesas.filter(d => !d.liquidada).length}</div>
                </div>
                <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl">
                  <div className="text-emerald-700 text-[10px] font-medium">Pagas (Liquidadas)</div>
                  <div className="text-lg font-bold text-emerald-900">{despesas.filter(d => d.liquidada).length}</div>
                </div>
                <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl">
                  <div className="text-blue-700 text-[10px] font-medium">ID Condomínio Atual</div>
                  <div className="text-lg font-bold text-blue-900">#{condominioId}</div>
                </div>
              </div>

              {/* Edge Function Deployment Notice */}
              <div className="p-3 bg-blue-50/70 border border-blue-200 rounded-xl text-blue-900 text-xs space-y-1.5">
                <div className="font-semibold flex items-center gap-1.5 text-blue-950">
                  <Info className="w-4 h-4 text-blue-600 shrink-0" />
                  <span>Dica de Implementação no Supabase Edge Functions:</span>
                </div>
                <p className="text-[11px] text-blue-800 leading-relaxed">
                  Para que a Edge Function do Supabase receba as despesas liquidadas, certifique-se de que a função foi implantada com os novos parâmetros:
                </p>
                <div className="p-2 bg-slate-900 text-slate-100 rounded-lg font-mono text-[11px] select-all">
                  supabase functions deploy superlogica-proxy
                </div>
              </div>

              {/* Action Buttons to test specific parameters */}
              <div className="space-y-2">
                <div className="font-semibold text-slate-800">Testar Requisição Imediata na API:</div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShowDiagnostics(false);
                      onRefresh({ comStatus: 'todas', fetchAllPages: true, forceRefresh: true });
                    }}
                    className="p-2.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-semibold flex items-center justify-center gap-1.5 cursor-pointer text-center"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Buscar TODAS</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setShowDiagnostics(false);
                      onRefresh({ comStatus: 'liquidadas', filtrarpor: 'liquidacao', fetchAllPages: true, forceRefresh: true });
                    }}
                    className="p-2.5 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl font-semibold flex items-center justify-center gap-1.5 cursor-pointer text-center"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Apenas LIQUIDADAS</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setShowDiagnostics(false);
                      onRefresh({ comStatus: 'pendentes', fetchAllPages: true, forceRefresh: true });
                    }}
                    className="p-2.5 bg-amber-600 hover:bg-amber-700 text-white rounded-xl font-semibold flex items-center justify-center gap-1.5 cursor-pointer text-center"
                  >
                    <Clock className="w-3.5 h-3.5" />
                    <span>Apenas PENDENTES</span>
                  </button>
                </div>
              </div>

              {/* Current Expenses Sample in Memory */}
              {despesas.length > 0 && (
                <div className="space-y-1.5">
                  <div className="font-semibold text-slate-800">Amostra dos Dados Recebidos (Primeiras 5 despesas):</div>
                  <div className="bg-slate-900 text-emerald-400 p-3 rounded-xl font-mono text-[10px] max-h-48 overflow-y-auto whitespace-pre-wrap">
                    {JSON.stringify(
                      despesas.slice(0, 5).map(d => ({
                        id: d.id,
                        fornecedor: d.fornecedor,
                        valor: d.valor,
                        vencimento: d.vencimento,
                        liquidada: d.liquidada,
                        dataLiquidacao: d.dataLiquidacao,
                        recorrente: d.recorrente,
                      })),
                      null,
                      2
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="p-3 bg-slate-50 border-t border-slate-200 flex justify-end">
              <button
                type="button"
                onClick={() => setShowDiagnostics(false)}
                className="px-4 py-2 bg-slate-200 hover:bg-slate-300 text-slate-800 rounded-xl font-semibold text-xs transition-colors cursor-pointer"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
