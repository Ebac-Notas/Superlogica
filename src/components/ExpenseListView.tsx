import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  DespesaItem,
  ContaAnalitica,
  ContaBancariaItem,
  TipoRecorrencia,
  CondominioItem,
  PrefillRecurrentData,
  FORMAS_PAGAMENTO,
  getFormaPagamentoNome,
  resolveTipoDocumentoId,
  resolveGrupoSaldo,
} from '../types';
import {
  deleteDespesa,
  estornarDespesa,
  liquidarDespesa,
  fetchContasBancarias,
  fetchAllDespesasCondominio,
  fetchDespesaDetalhe,
  fetchRetencoesVinculadas,
  getCachedParcelaLabel,
  resolveMissingParcelasForExpenses,
  ResolvedParcelaLabel,
  getCachedFavorecidosCatalog,
  subscribeFavorecidosCatalog,
  updateDespesaGrupoSaldo,
  updateDespesaRecorrenciaTipo,
  FetchDespesasOptions,
  normalizeSuperlogicaDateToIso,
} from '../lib/superlogica';
import {
  getCondominioClosingDateIso,
  getDespesaClosedPeriodBlockReason,
  checkDateAgainstClosingPeriod,
  getNextOpenDateIso,
} from '../lib/closingDateGuard';
import { sortCondominiosByClientCode } from '../lib/stringUtils';
import { EditExpenseModal } from './EditExpenseModal';
import { ViewExpenseModal } from './ViewExpenseModal';
import { LiquidarDespesaModal } from './LiquidarDespesaModal';
import {
  StatusSidebar,
  SoftBadge,
  ActionIconButton,
  EmptyState,
  SemanticStatus,
} from './ui/DesignSystem';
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
  Lock,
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
  Copy,
  Landmark,
  Tag,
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
  onDuplicateExpense?: (prefill: PrefillRecurrentData) => void;
  onOpenBatchImport?: () => void;
  onOpenPendingRecurrent?: () => void;
  countPendingRecurrent?: number;
  loading: boolean;
  loadingProgress?: { done: number; total: number } | null;
  initialTab?: 'avulsas' | 'recorrentes' | 'todas';
  onExpenseUpdatedOptimistic?: (updated: DespesaItem) => void;
  activeMonthRef?: { year: number; month: number };
  onChangeActiveMonthRef?: (monthRef: { year: number; month: number }) => void;
  sharedSearchTerm?: string;
  onSharedSearchTermChange?: (value: string) => void;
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
  onDuplicateExpense,
  onOpenBatchImport,
  onOpenPendingRecurrent,
  countPendingRecurrent = 0,
  loading,
  loadingProgress = null,
  initialTab = 'todas',
  onExpenseUpdatedOptimistic,
  activeMonthRef: sharedActiveMonthRef,
  onChangeActiveMonthRef,
  sharedSearchTerm,
  onSharedSearchTermChange,
}) => {
  const [activeTab, setActiveTab] = useState<'avulsas' | 'recorrentes' | 'todas'>(initialTab);
  const [internalSearchTerm, setInternalSearchTerm] = useState('');
  const searchTerm = sharedSearchTerm !== undefined ? sharedSearchTerm : internalSearchTerm;
  const setSearchTerm = (val: string) => {
    if (onSharedSearchTermChange) {
      onSharedSearchTermChange(val);
    } else {
      setInternalSearchTerm(val);
    }
  };
  const isAllCondominios = !condominioId || condominioId === '-1' || condominioId === '0';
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
  const [searchAllMode, setSearchAllMode] = useState(false);
  const [searchAllLoading, setSearchAllLoading] = useState(false);
  const [searchAllError, setSearchAllError] = useState<string | null>(null);
  const [searchAllRawExpenses, setSearchAllRawExpenses] = useState<DespesaItem[]>([]);
  const allCondoExpensesCacheRef = useRef<Map<string, DespesaItem[]>>(new Map());
  const searchAllAbortRef = useRef<AbortController | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [statusFilter, setStatusFilter] = useState<'todos' | 'pendentes' | 'liquidadas' | 'vencidas'>('todos');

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
  const [hideTributos, setHideTributos] = useState<boolean>(true);
  const [origemFilter, setOrigemFilter] = useState<'todos' | '1' | '3' | '2'>('todos');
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
  const [draftOrigemFilter, setDraftOrigemFilter] = useState<'todos' | '1' | '3' | '2'>('todos');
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
    setDraftOrigemFilter(origemFilter);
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

  const getExpenseClosingDateIso = (desp: DespesaItem): string => {
    const targetCondoId = String(desp.idCondominio || (condominioId !== '-1' ? condominioId : '')).trim();
    return getCondominioClosingDateIso(targetCondoId, condominios);
  };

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

  const getDespesaOrigemGrupo = (desp: DespesaItem) => {
    const normalAproWithGrupo = desp.apropriacoes?.find(
      (ap) => !ap.especial && (ap.idGrupoSaldo || ap.grupoSaldo)
    );
    const rawGrupoOrigem =
      desp.idGrupoSaldo ||
      desp.grupoSaldo ||
      normalAproWithGrupo?.idGrupoSaldo ||
      normalAproWithGrupo?.grupoSaldo ||
      desp.apropriacoes?.[0]?.idGrupoSaldo ||
      desp.apropriacoes?.[0]?.grupoSaldo ||
      desp.raw?.id_gruposaldo_gs ||
      desp.raw?.ID_GRUPOSALDO_GS ||
      desp.raw?.st_nomegruposaldo_gs ||
      desp.raw?.ST_NOMEGRUPOSALDO_GS;
    return resolveGrupoSaldo(rawGrupoOrigem);
  };

  const getOrigemDisplayMeta = (grupoId: string) => {
    if (grupoId === '2') {
      return {
        label: 'Taxa Extra',
        variant: 'danger' as const,
      };
    }
    if (grupoId === '3') {
      return {
        label: 'Fundo de Reserva',
        variant: 'purple' as const,
      };
    }
    return {
      label: 'Ordinário',
      variant: 'neutral' as const,
    };
  };

  const [origemModal, setOrigemModal] = useState<{
    isOpen: boolean;
    despesa: DespesaItem | null;
    origemAtualId: string;
    novaOrigemId: string;
    loading: boolean;
    error: string | null;
    successMessage: string | null;
  }>({
    isOpen: false,
    despesa: null,
    origemAtualId: '1',
    novaOrigemId: '1',
    loading: false,
    error: null,
    successMessage: null,
  });

  const handleOpenOrigemModal = (desp: DespesaItem) => {
    const isDespLiquidada = Boolean(
      desp.liquidada || (desp.dataLiquidacao && desp.dataLiquidacao !== '0000-00-00')
    );
    if (isDespLiquidada) return;

    const editBlock = getDespesaClosedPeriodBlockReason(
      desp,
      getExpenseClosingDateIso(desp),
      'editar'
    );
    if (editBlock) {
      setActionFeedback({ type: 'error', message: editBlock });
      setTimeout(() => setActionFeedback(null), 5000);
      return;
    }

    const atual = getDespesaOrigemGrupo(desp);
    setOrigemModal({
      isOpen: true,
      despesa: desp,
      origemAtualId: atual.id,
      novaOrigemId: atual.id,
      loading: false,
      error: null,
      successMessage: null,
    });
  };

  const handleConfirmChangeOrigem = async () => {
    const target = origemModal.despesa;
    if (!target || origemModal.loading) return;
    if (origemModal.novaOrigemId === origemModal.origemAtualId) return;

    setOrigemModal((prev) => ({
      ...prev,
      loading: true,
      error: null,
      successMessage: null,
    }));

    try {
      const targetCondoId = String(target.idCondominio || condominioId).trim();
      const targetDespId = String(target.idDespesa || target.id).trim();
      const detRes = await fetchDespesaDetalhe(
        accessToken,
        targetCondoId,
        targetDespId,
        target.idParcela
      );

      const liveDesp = detRes.despesa;
      if (
        liveDesp &&
        (liveDesp.liquidada || (liveDesp.dataLiquidacao && liveDesp.dataLiquidacao !== '0000-00-00'))
      ) {
        setOrigemModal((prev) => ({
          ...prev,
          loading: false,
          error: 'Esta despesa já foi liquidada na Superlógica e não permite alteração da origem.',
        }));
        return;
      }

      const baseDespesa: DespesaItem = liveDesp
        ? {
            ...target,
            ...liveDesp,
            idCondominio: liveDesp.idCondominio || targetCondoId,
          }
        : {
            ...target,
            idCondominio: targetCondoId,
          };

      const resolvedGs = resolveGrupoSaldo(origemModal.novaOrigemId);
      const res = await updateDespesaGrupoSaldo(accessToken, baseDespesa, resolvedGs);
      const updatedItem = res.updatedItem;

      if (!res.success) {
        setOrigemModal((prev) => ({
          ...prev,
          loading: false,
          error: res.error || 'Não foi possível alterar a origem do recurso na Superlógica.',
        }));
        return;
      }

      if (onExpenseUpdatedOptimistic) {
        onExpenseUpdatedOptimistic(updatedItem);
      }
      allCondoExpensesCacheRef.current.delete(condominioId);
      setSearchAllRawExpenses((prev) =>
        prev.map((item) =>
          item.id === target.id ||
          (target.idParcela && item.idParcela === target.idParcela) ||
          (target.idDespesa && item.idDespesa === target.idDespesa)
            ? {
                ...item,
                idGrupoSaldo: resolvedGs.id,
                grupoSaldo: resolvedGs.nome,
                apropriacoes:
                  item.apropriacoes && item.apropriacoes.length > 0
                    ? item.apropriacoes.map((ap) =>
                        ap.especial
                          ? ap
                          : { ...ap, idGrupoSaldo: resolvedGs.id, grupoSaldo: resolvedGs.nome }
                      )
                    : item.apropriacoes,
              }
            : item
        )
      );

      setOrigemModal((prev) => ({
        ...prev,
        loading: false,
        successMessage: `Origem alterada para ${getOrigemDisplayMeta(resolvedGs.id).label} com sucesso na Superlógica!`,
      }));
      syncWithApi();
      invalidateAllPeriodCacheAndRefreshIfActive();

      setTimeout(() => {
        setOrigemModal({
          isOpen: false,
          despesa: null,
          origemAtualId: '1',
          novaOrigemId: '1',
          loading: false,
          error: null,
          successMessage: null,
        });
      }, 950);
    } catch (err: any) {
      setOrigemModal((prev) => ({
        ...prev,
        loading: false,
        error: err?.message || 'Falha ao atualizar a origem do recurso.',
      }));
    }
  };
  const [actionFeedback, setActionFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const cleanNumericId = (val?: string | number | null) =>
    String(val || '').replace(/^[pd]_/, '').split('_')[0].trim();

  // Ao clicar em Editar em um imposto retido, redireciona diretamente para a edição na Nota Fiscal de origem
  const handleOpenEdit = async (desp: DespesaItem) => {
    const editBlock = getDespesaClosedPeriodBlockReason(
      desp,
      getExpenseClosingDateIso(desp),
      'editar'
    );
    if (editBlock) {
      setActionFeedback({ type: 'error', message: editBlock });
      setTimeout(() => setActionFeedback(null), 4500);
      return;
    }

    const originId = cleanNumericId(
      desp.idOrigemRetencao || desp.raw?.id_rv2_origem_des || desp.raw?.id_origemretencao_des
    );
    const selfId = cleanNumericId(desp.idDespesa || desp.id);

    if (originId && originId !== selfId) {
      const localParent = despesas.find(
        (d) => cleanNumericId(d.idDespesa || d.id) === originId
      );
      if (localParent) {
        const parentBlock = getDespesaClosedPeriodBlockReason(
          localParent,
          getExpenseClosingDateIso(localParent),
          'editar'
        );
        if (parentBlock) {
          setActionFeedback({ type: 'error', message: parentBlock });
          setTimeout(() => setActionFeedback(null), 4500);
          return;
        }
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

  const [loadingDuplicateId, setLoadingDuplicateId] = useState<string | null>(null);
  const [favCatalogVersion, setFavCatalogVersion] = useState<number>(0);

  useEffect(() => {
    return subscribeFavorecidosCatalog(() => {
      setFavCatalogVersion((v) => v + 1);
    });
  }, []);

  // Índice de CPF/CNPJ dos favorecidos para garantir busca por CNPJ mesmo quando a listagem de despesas não traz o documento inline
  const favorecidoDocLookup = useMemo(() => {
    const byId = new Map<string, string>();
    const byNormName = new Map<string, string[]>();
    const catalog = getCachedFavorecidosCatalog();
    for (const f of catalog) {
      const docDigits = String(f.cpfCnpj || '').replace(/\D/g, '');
      if (!docDigits) continue;
      if (f.id) {
        byId.set(String(f.id).trim(), docDigits);
      }
      const normName = String(f.nome || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
      if (normName) {
        const list = byNormName.get(normName) || [];
        if (!list.includes(docDigits)) {
          list.push(docDigits);
          byNormName.set(normName, list);
        }
      }
    }
    return { byId, byNormName };
  }, [favCatalogVersion]);

  const handleDuplicateExpense = async (desp: DespesaItem) => {
    if (!onDuplicateExpense || loadingDuplicateId) return;
    setLoadingDuplicateId(desp.id);
    try {
      const idDesp = cleanNumericId(desp.idDespesa || desp.id);
      const isChildRetention = Boolean(
        cleanNumericId(desp.idOrigemRetencao || desp.raw?.id_rv2_origem_des || desp.raw?.id_origemretencao_des)
      );

      let merged: DespesaItem = desp;
      let linkedRets: DespesaItem[] = [];

      if (accessToken && idDesp) {
        const [detRes, retVincRes] = await Promise.all([
          fetchDespesaDetalhe(accessToken, desp.idCondominio, idDesp, desp.idParcela).catch(() => ({
            despesa: undefined,
          })),
          !isChildRetention
            ? fetchRetencoesVinculadas(
                accessToken,
                desp.idCondominio,
                idDesp,
                desp.dataDespesa,
                desp.vencimento
              ).catch(() => ({ retencoes: [] as DespesaItem[] }))
            : Promise.resolve({ retencoes: [] as DespesaItem[] }),
        ]);

        if (detRes.despesa) {
          merged = {
            ...desp,
            ...detRes.despesa,
            apropriacoes:
              detRes.despesa.apropriacoes && detRes.despesa.apropriacoes.length > 0
                ? detRes.despesa.apropriacoes
                : desp.apropriacoes,
          };
        }

        if (!isChildRetention) {
          const mergedRetMap = new Map<string, DespesaItem>();
          for (const d of despesas) {
            const dOrig = cleanNumericId(d.idOrigemRetencao);
            const dId = cleanNumericId(d.idDespesa || d.id);
            if (dOrig === idDesp && dId && dId !== idDesp) {
              mergedRetMap.set(dId, d);
            }
          }
          for (const r of retVincRes.retencoes || []) {
            const rId = cleanNumericId(r.idDespesa || r.id);
            if (rId && rId !== idDesp) {
              const prev = mergedRetMap.get(rId);
              mergedRetMap.set(rId, prev ? { ...prev, ...r } : r);
            }
          }
          linkedRets = Array.from(mergedRetMap.values());
        }
      }

      const normalAps = (merged.apropriacoes || []).filter((a) => !a.especial && Number(a.valor) > 0);
      const apSum =
        Math.round(normalAps.reduce((sum, a) => sum + (Number(a.valor) || 0), 0) * 100) / 100;
      const retSum =
        Math.round(
          linkedRets
            .filter((r) => (r.reterImposto !== undefined ? r.reterImposto : true))
            .reduce((acc, r) => acc + Math.max(0, Number(r.valorRetido || r.valorOriginal || r.valor || 0)), 0) * 100
        ) / 100;
      const baseVal = merged.valorOriginal && merged.valorOriginal > 0 ? merged.valorOriginal : merged.valor || 0;
      const isSingleParcel = !merged.totalParcelas || merged.totalParcelas <= 1;

      const grossValue =
        isSingleParcel && merged.valorTotalNf && merged.valorTotalNf > 0
          ? merged.valorTotalNf
          : isSingleParcel && apSum > 0 && apSum >= baseVal - 0.005
            ? apSum
            : merged.valorRetido && merged.valorRetido > 0
              ? Math.round((baseVal + merged.valorRetido) * 100) / 100
              : retSum > 0
                ? Math.round((baseVal + retSum) * 100) / 100
                : baseVal;

      const todayIso = new Date().toISOString().split('T')[0];
      const vencIso = normalizeSuperlogicaDateToIso(merged.vencimento) || todayIso;
      const dataDocIso = normalizeSuperlogicaDateToIso(merged.dataDespesa) || vencIso;

      const prefill: PrefillRecurrentData = {
        prefillMode: 'duplicate',
        idCondominio: merged.idCondominio,
        condominioNome: getExpenseCondominioNome(merged),
        fornecedor: merged.fornecedor,
        idContato: merged.idContato,
        cpfCnpjFornecedor: merged.cpfCnpjFornecedor,
        contaContabil: merged.contaContabil || normalAps[0]?.contaContabil || '',
        descricaoConta: merged.descricaoConta || normalAps[0]?.descricaoConta || '',
        complemento: merged.complemento || normalAps[0]?.complemento || '',
        tipoRecorrencia: merged.recorrente || 'extraordinaria',
        valorSugerido: grossValue,
        vencimentoSugerido: vencIso,
        dataDocumentoSugerida: dataDocIso,
        formaPagamentoId: merged.formaPagamento || '0',
        idContaBancaria: merged.idContaBancaria,
        tipoDocumentoId:
          resolveTipoDocumentoId(merged.tipoDocumento || merged.tipoDocumentoNome) || '1',
        numeroDocumento: merged.numeroDocumento || '',
        idGrupoSaldo: merged.idGrupoSaldo || normalAps[0]?.idGrupoSaldo,
        grupoSaldo: merged.grupoSaldo || normalAps[0]?.grupoSaldo,
        consumoMatricula: merged.consumoMatricula,
        unidadeConsumo: merged.unidadeConsumo,
        diasConsumo: merged.diasConsumo,
        totalConsumo: merged.totalConsumo,
        codigoInstalacao: merged.codigoInstalacao,
        classificacaoTributaria: merged.idClassificacaoTributaria,
        servicoPrestado: merged.idServicoPrestado,
        naturezaRendimento: merged.idNaturezaRendimento,
        observacao: merged.observacoesInternas || merged.observacoes || '',
        apropriacoes:
          normalAps.length > 0
            ? normalAps.map((ap) => ({
                contaContabil: ap.contaContabil,
                descricaoConta: ap.descricaoConta,
                complemento: ap.complemento,
                valor: Number(ap.valor) || 0,
                idGrupoSaldo: ap.idGrupoSaldo || merged.idGrupoSaldo,
                grupoSaldo: ap.grupoSaldo || merged.grupoSaldo,
              }))
            : undefined,
        retencoes:
          linkedRets.length > 0
            ? linkedRets.map((r) => ({
                imposto: String(r.idImpostoRetencao || r.raw?.id_rv2_imposto_des || '2'),
                valor: Math.max(0, Number(r.valorRetido || r.valorOriginal || r.valor || 0)),
                reter: r.reterImposto !== undefined ? r.reterImposto : true,
                complemento: r.complemento || '',
                vencimento: normalizeSuperlogicaDateToIso(r.vencimento) || undefined,
              }))
            : undefined,
      };

      onDuplicateExpense(prefill);
    } finally {
      setLoadingDuplicateId(null);
    }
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
    if (searchDebounceTimerRef.current) {
      clearTimeout(searchDebounceTimerRef.current);
      searchDebounceTimerRef.current = null;
    }
    setDebouncedSearchTerm(searchTerm);
    exitSearchAllMode();
  };

  // Pesquisa em tudo: busca em todos os meses na Superlógica para o condomínio atual
  const handleSearchAllMonths = async (forceFresh: boolean = false) => {
    if (!searchTerm.trim()) {
      searchInputRef.current?.focus();
      setActionFeedback({
        type: 'error',
        message: 'Digite um parâmetro na busca para pesquisar em todos os meses.',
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
    if (searchDebounceTimerRef.current) {
      clearTimeout(searchDebounceTimerRef.current);
      searchDebounceTimerRef.current = null;
    }
    setDebouncedSearchTerm('');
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
    if (draftSelectedFormasPag.size === 1 && draftSelectedFormasPag.has('11')) {
      setHideTributos(false);
    }
    setOrigemFilter(draftOrigemFilter);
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

  const [resolvedParcelasMap, setResolvedParcelasMap] = useState<
    Record<string, ResolvedParcelaLabel>
  >({});

  const getParcelaLookupKey = (d: DespesaItem): string | null => {
    const cleanCondo = String(d.idCondominio || '').trim();
    const rawDesp = String(d.idDespesa || '')
      .replace(/^[pd]_/, '')
      .split('_')[0]
      .trim();
    const cleanParc = String(d.idParcela || '').replace(/^[pd]_/, '').trim();
    if (!cleanCondo || !rawDesp || !/^\d+$/.test(rawDesp) || !cleanParc) return null;
    return `${cleanCondo}::${String(Number(rawDesp))}::${cleanParc}`;
  };

  const getEffectiveNumParcela = (d: DespesaItem): string | undefined => {
    if (d.numParcela) return d.numParcela;
    const lookupKey = getParcelaLookupKey(d);
    if (lookupKey && resolvedParcelasMap[lookupKey]?.numParcela) {
      return resolvedParcelasMap[lookupKey].numParcela;
    }
    return getCachedParcelaLabel(d.idCondominio, d.idDespesa, d.idParcela)?.numParcela;
  };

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

    const rawDocValues = [
      d.cpfCnpjFornecedor,
      d.raw?.st_cpf_con,
      d.raw?.ST_CPF_CON,
      d.raw?.st_cnpj_con,
      d.raw?.ST_CNPJ_CON,
      d.raw?.st_cpfcnpj_con,
      d.raw?.st_cpfcnpjrecebedor_con,
      d.raw?.st_cnpj_fav,
      d.raw?.st_cpf_fav,
    ]
      .filter((v) => v !== undefined && v !== null && String(v).trim() !== '')
      .map((v) => String(v).trim());

    const docDigitsSet = new Set<string>();
    for (const v of rawDocValues) {
      const digits = v.replace(/\D/g, '');
      if (digits) docDigitsSet.add(digits);
    }
    const idContatoKey = String(d.idContato || d.raw?.id_contato_con || '').trim();
    if (idContatoKey && favorecidoDocLookup.byId.has(idContatoKey)) {
      docDigitsSet.add(favorecidoDocLookup.byId.get(idContatoKey)!);
    }
    if (docDigitsSet.size === 0 && d.fornecedor) {
      const normForn = normalizeSearchText(d.fornecedor);
      const fromName = favorecidoDocLookup.byNormName.get(normForn);
      if (fromName) {
        fromName.forEach((dig) => docDigitsSet.add(dig));
      }
    }
    const docDigitsJoined = Array.from(docDigitsSet).join(' ');

    const haystack = normalizeSearchText(
      [
        d.fornecedor || '',
        ...rawDocValues,
        docDigitsJoined,
        d.complemento || '',
        getEffectiveNumParcela(d) || '',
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

    return tokens.every((token) => {
      if (haystack.includes(token)) return true;
      if (docDigitsJoined && /^[\d.\-\/]+$/.test(token)) {
        const tokenDigits = token.replace(/\D/g, '');
        if (tokenDigits.length >= 2 && docDigitsJoined.includes(tokenDigits)) {
          return true;
        }
      }
      return false;
    });
  };

  // Base ativa: no modo "Buscar em tudo" usa todos os meses filtrados pela pesquisa; no modo normal usa os dados da tela
  const activeSourceExpenses = useMemo(() => {
    if (searchAllMode) {
      return searchAllRawExpenses.filter((d) => matchesExpenseSearch(d, effectiveSearchTerm));
    }
    return despesas;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchAllMode, searchAllRawExpenses, effectiveSearchTerm, despesas, favorecidoDocLookup]);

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

  const isTributoSemCodigoBarras = (d: DespesaItem): boolean => {
    const formaId = String(d.formaPagamento ?? '').trim();
    if (formaId === '11') return true;
    const formaNomeNorm = normalizeSearchText(d.formaPagamentoNome || '');
    return formaNomeNorm.includes('tributo sem codigo');
  };

  // Base filtrada por aba, período e busca textual (sem statusFilter, para manter o resumo Financeiro sempre clicável)
  const baseFilteredExpenses = useMemo(() => {
    const startTimestamp = !searchAllMode && startDate ? new Date(`${startDate}T00:00:00`).getTime() : null;
    const endTimestamp = !searchAllMode && endDate ? new Date(`${endDate}T23:59:59`).getTime() : null;

    return tabFiltered.filter((d) => {
      // 0. Ocultar "Tributo sem código de barras" (padrão dos encargos) quando marcado
      if (hideTributos && isTributoSemCodigoBarras(d)) {
        return false;
      }

      // 1. Forma de Pagamento Filter (quando todas estão marcadas, não descarta códigos novos/desconhecidos)
      if (selectedFormasPag.size < FORMAS_PAGAMENTO.length) {
        const itemFormaId = String(d.formaPagamento ?? '0').trim() || '0';
        if (!selectedFormasPag.has(itemFormaId)) {
          return false;
        }
      }

      // 1b. Origem (Grupo de Saldo: Ordinário = 1, Taxa Extra = 2, Fundo de Reserva = 3)
      if (origemFilter !== 'todos') {
        const itemOrigemId = getDespesaOrigemGrupo(d).id;
        if (itemOrigemId !== origemFilter) {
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
      return matchesExpenseSearch(d, effectiveSearchTerm);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabFiltered, effectiveSearchTerm, selectedFormasPag, hideTributos, origemFilter, startDate, endDate, filtrarPorDateType, searchAllMode, favorecidoDocLookup]);

  const condominioSortOrderMap = useMemo(() => {
    const sorted = sortCondominiosByClientCode(condominios || []);
    const map = new Map<string, number>();
    sorted.forEach((c, idx) => {
      map.set(String(c.id).trim(), idx);
    });
    return map;
  }, [condominios]);

  // Lista final aplicada ao statusFilter selecionado (em "Todos os Condomínios", ordena por Condomínio -> Vencimento)
  const displayedExpenses = useMemo(() => {
    const todayStart = new Date().setHours(0, 0, 0, 0);
    const filtered = baseFilteredExpenses.filter((d) => {
      const vTime = parseSafeDate(d.vencimento);
      const isOverdue = !d.liquidada && vTime !== null && vTime < todayStart;
      if (statusFilter === 'pendentes' && (d.liquidada || isOverdue)) return false;
      if (statusFilter === 'liquidadas' && !d.liquidada) return false;
      if (statusFilter === 'vencidas' && (!isOverdue || d.liquidada)) return false;
      return true;
    });

    if (condominioId === '-1' || condominioId === '0') {
      return [...filtered].sort((a, b) => {
        const idA = String(a.idCondominio || '').trim();
        const idB = String(b.idCondominio || '').trim();
        const rankA = condominioSortOrderMap.has(idA)
          ? condominioSortOrderMap.get(idA)!
          : Number.MAX_SAFE_INTEGER;
        const rankB = condominioSortOrderMap.has(idB)
          ? condominioSortOrderMap.get(idB)!
          : Number.MAX_SAFE_INTEGER;
        if (rankA !== rankB) return rankA - rankB;

        if (idA !== idB) {
          const nameA = getExpenseCondominioNome(a);
          const nameB = getExpenseCondominioNome(b);
          const nameCmp = nameA.localeCompare(nameB, 'pt-BR', { numeric: true, sensitivity: 'base' });
          if (nameCmp !== 0) return nameCmp;
        }

        const vencA = normalizeSuperlogicaDateToIso(a.vencimento) || '9999-99-99';
        const vencB = normalizeSuperlogicaDateToIso(b.vencimento) || '9999-99-99';
        if (vencA !== vencB) return vencA.localeCompare(vencB);

        return (a.fornecedor || '').localeCompare(b.fornecedor || '', 'pt-BR', { sensitivity: 'base' });
      });
    }

    return filtered;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseFilteredExpenses, statusFilter, condominioId, condominioSortOrderMap]);

  // Paginação configurável (10 / 25 / 50 / 100 por página) e seleção de linhas
  const listCardRef = useRef<HTMLDivElement>(null);
  const [pageSize, setPageSize] = useState<number>(25);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [selectedRowKeys, setSelectedRowKeys] = useState<Set<string>>(() => new Set());

  const totalPages = Math.max(1, Math.ceil(displayedExpenses.length / pageSize));
  const safeCurrentPage = Math.min(currentPage, totalPages);

  useEffect(() => {
    setCurrentPage(1);
    setSelectedRowKeys(new Set());
  }, [
    condominioId,
    activeTab,
    statusFilter,
    selectedFormasPag,
    hideTributos,
    origemFilter,
    effectiveSearchTerm,
    searchAllMode,
    startDate,
    endDate,
    apiStatusFilter,
    filtrarPorDateType,
    pageSize,
  ]);

  const pageStartIdx = (safeCurrentPage - 1) * pageSize;

  const paginatedExpenses = useMemo(() => {
    return displayedExpenses.slice(pageStartIdx, pageStartIdx + pageSize);
  }, [displayedExpenses, pageStartIdx, pageSize]);

  useEffect(() => {
    if (searchAllMode || loading || !accessToken || paginatedExpenses.length === 0) return;

    const controller = new AbortController();
    resolveMissingParcelasForExpenses(accessToken, paginatedExpenses, {
      signal: controller.signal,
      concurrency: 4,
    })
      .then((updates) => {
        if (controller.signal.aborted) return;
        const keys = Object.keys(updates);
        if (keys.length === 0) return;
        setResolvedParcelasMap((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const k of keys) {
            if (prev[k]?.numParcela !== updates[k].numParcela) {
              next[k] = updates[k];
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      })
      .catch(() => {
        // ignora erros silenciosos no enriquecimento de parcelas
      });

    return () => {
      controller.abort();
    };
  }, [paginatedExpenses, searchAllMode, loading, accessToken]);

  const getRowSelectionKey = (d: DespesaItem, fallbackIdx: number) =>
    `${d.idCondominio || 'c'}_${d.id}_${d.idParcela || fallbackIdx}`;

  const visibleRowKeys = useMemo(
    () => paginatedExpenses.map((d, idx) => getRowSelectionKey(d, pageStartIdx + idx)),
    [paginatedExpenses, pageStartIdx]
  );

  const allVisibleChecked =
    visibleRowKeys.length > 0 && visibleRowKeys.every((k) => selectedRowKeys.has(k));

  const toggleAllVisibleRows = () => {
    setSelectedRowKeys((prev) => {
      const next = new Set(prev);
      if (allVisibleChecked) {
        visibleRowKeys.forEach((k) => next.delete(k));
      } else {
        visibleRowKeys.forEach((k) => next.add(k));
      }
      return next;
    });
  };

  const toggleSingleRow = (key: string) => {
    setSelectedRowKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const selectedExpensesList = useMemo(() => {
    if (selectedRowKeys.size === 0) return [];
    const list: DespesaItem[] = [];
    displayedExpenses.forEach((d, idx) => {
      const key = getRowSelectionKey(d, idx);
      if (selectedRowKeys.has(key)) {
        list.push(d);
      }
    });
    return list;
  }, [displayedExpenses, selectedRowKeys]);

  const selectedVisibleSummary = useMemo(() => {
    if (selectedExpensesList.length === 0) return { count: 0, total: 0 };
    const total = selectedExpensesList.reduce((acc, d) => acc + (d.valor || 0), 0);
    return { count: selectedExpensesList.length, total };
  }, [selectedExpensesList]);

  const pageNumbersToShow = useMemo(() => {
    const pages: number[] = [];
    const maxButtons = 5;
    let start = Math.max(1, safeCurrentPage - Math.floor(maxButtons / 2));
    const end = Math.min(totalPages, start + maxButtons - 1);
    start = Math.max(1, end - maxButtons + 1);
    for (let p = start; p <= end; p++) {
      pages.push(p);
    }
    return pages;
  }, [safeCurrentPage, totalPages]);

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

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmDeleteParcelaId, setConfirmDeleteParcelaId] = useState<string | undefined>(undefined);
  const [confirmDeleteDespesa, setConfirmDeleteDespesa] = useState<DespesaItem | null>(null);
  const [confirmEstornoDespesa, setConfirmEstornoDespesa] = useState<DespesaItem | null>(null);
  const [estornando, setEstornando] = useState<boolean>(false);
  const [liquidatingExpense, setLiquidatingExpense] = useState<DespesaItem | null>(null);

  // Ações em lote para itens selecionados (excluir / liquidar com confirmação)
  const [bulkDeleteModalOpen, setBulkDeleteModalOpen] = useState<boolean>(false);
  const [bulkLiquidateModalOpen, setBulkLiquidateModalOpen] = useState<boolean>(false);
  const [bulkLiquidateDate, setBulkLiquidateDate] = useState<string>(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  });
  const [bulkLiquidateContaId, setBulkLiquidateContaId] = useState<string>('');
  const [bulkContasBancarias, setBulkContasBancarias] = useState<ContaBancariaItem[]>([]);
  const [loadingBulkContas, setLoadingBulkContas] = useState<boolean>(false);
  const [bulkActionRunning, setBulkActionRunning] = useState<boolean>(false);
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number } | null>(null);
  const [bulkModalError, setBulkModalError] = useState<string | null>(null);

  const bulkEligibility = useMemo(() => {
    const liquidatable: DespesaItem[] = [];
    const deletable: DespesaItem[] = [];
    let alreadyLiquidatedCount = 0;
    let closedPeriodDeleteBlockedCount = 0;

    for (const desp of selectedExpensesList) {
      const isPaid = Boolean(
        desp.liquidada || (desp.dataLiquidacao && desp.dataLiquidacao !== '0000-00-00')
      );
      if (isPaid) {
        alreadyLiquidatedCount += 1;
        continue;
      }
      liquidatable.push(desp);

      const delBlock = getDespesaClosedPeriodBlockReason(
        desp,
        getExpenseClosingDateIso(desp),
        'excluir'
      );
      if (delBlock) {
        closedPeriodDeleteBlockedCount += 1;
      } else {
        deletable.push(desp);
      }
    }

    const liquidatableCondoIds = Array.from(
      new Set(
        liquidatable
          .map((d) => String(d.idCondominio || (condominioId !== '-1' ? condominioId : '')).trim())
          .filter(Boolean)
      )
    );

    return {
      liquidatable,
      liquidatableTotal: liquidatable.reduce((acc, d) => acc + (d.valor || 0), 0),
      deletable,
      deletableTotal: deletable.reduce((acc, d) => acc + (d.valor || 0), 0),
      alreadyLiquidatedCount,
      closedPeriodDeleteBlockedCount,
      singleCondoIdForLiquidate: liquidatableCondoIds.length === 1 ? liquidatableCondoIds[0] : '',
    };
  }, [selectedExpensesList, condominioId, condominios]);

  // Carrega contas bancárias reais ao abrir a confirmação de liquidação em lote (quando há 1 condomínio)
  useEffect(() => {
    if (!bulkLiquidateModalOpen) return;
    const targetCondoId = bulkEligibility.singleCondoIdForLiquidate;
    if (!targetCondoId || !accessToken) {
      setBulkContasBancarias([]);
      setBulkLiquidateContaId('');
      return;
    }
    let active = true;
    setLoadingBulkContas(true);
    fetchContasBancarias(accessToken, targetCondoId)
      .then((res) => {
        if (!active) return;
        setBulkContasBancarias(res.contasBancarias || []);
      })
      .catch(() => {
        if (active) setBulkContasBancarias([]);
      })
      .finally(() => {
        if (active) setLoadingBulkContas(false);
      });
    return () => {
      active = false;
    };
  }, [bulkLiquidateModalOpen, bulkEligibility.singleCondoIdForLiquidate, accessToken]);

  const bulkLiquidateClosedError = useMemo(() => {
    if (!bulkLiquidateModalOpen || !bulkLiquidateDate) return null;
    for (const desp of bulkEligibility.liquidatable) {
      const closingIso = getExpenseClosingDateIso(desp);
      const err = checkDateAgainstClosingPeriod(
        bulkLiquidateDate,
        closingIso,
        'a data de liquidação'
      );
      if (err) return err;
    }
    return null;
  }, [bulkLiquidateModalOpen, bulkLiquidateDate, bulkEligibility.liquidatable]);

  const openBulkDeleteModal = () => {
    if (bulkEligibility.deletable.length === 0) return;
    setBulkModalError(null);
    setBulkProgress(null);
    setBulkDeleteModalOpen(true);
  };

  const openBulkLiquidateModal = () => {
    if (bulkEligibility.liquidatable.length === 0) return;
    setBulkModalError(null);
    setBulkProgress(null);
    setBulkLiquidateContaId('');
    const now = new Date();
    const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const singleClosing = bulkEligibility.singleCondoIdForLiquidate
      ? getCondominioClosingDateIso(bulkEligibility.singleCondoIdForLiquidate)
      : undefined;
    const minOpen = singleClosing ? getNextOpenDateIso(singleClosing) : undefined;
    setBulkLiquidateDate(minOpen && todayIso < minOpen ? minOpen : todayIso);
    setBulkLiquidateModalOpen(true);
  };

  const handleConfirmBulkDelete = async () => {
    const targets = bulkEligibility.deletable;
    if (targets.length === 0 || bulkActionRunning) return;

    setBulkActionRunning(true);
    setBulkModalError(null);
    setBulkProgress({ done: 0, total: targets.length });

    let succeeded = 0;
    const errors: string[] = [];

    try {
      for (let i = 0; i < targets.length; i++) {
        const desp = targets[i];
        const res = await deleteDespesa(accessToken, desp.id, desp.idParcela, {
          idCondominio: desp.idCondominio || (condominioId !== '-1' ? condominioId : undefined),
          vencimento: desp.vencimento,
          dataDespesa: desp.dataDespesa,
          dataLiquidacao: desp.dataLiquidacao,
          liquidada: desp.liquidada,
          raw: desp.raw,
        });
        if (res.success) {
          succeeded += 1;
        } else {
          errors.push(`${desp.fornecedor || `#${desp.id}`}: ${res.error || 'erro ao excluir'}`);
        }
        setBulkProgress({ done: i + 1, total: targets.length });
      }

      setBulkDeleteModalOpen(false);
      setSelectedRowKeys(new Set());
      if (succeeded > 0) {
        syncWithApi();
        invalidateAllPeriodCacheAndRefreshIfActive();
      }

      if (errors.length === 0) {
        setActionFeedback({
          type: 'success',
          message: `${succeeded} ${succeeded === 1 ? 'despesa excluída' : 'despesas excluídas'} com sucesso.`,
        });
      } else if (succeeded > 0) {
        setActionFeedback({
          type: 'error',
          message: `${succeeded} excluída(s), mas ${errors.length} falharam (${errors[0]}).`,
        });
      } else {
        setActionFeedback({
          type: 'error',
          message: `Não foi possível excluir os itens selecionados (${errors[0]}).`,
        });
      }
      setTimeout(() => setActionFeedback(null), 5000);
    } finally {
      setBulkActionRunning(false);
      setBulkProgress(null);
    }
  };

  const handleConfirmBulkLiquidate = async () => {
    const targets = bulkEligibility.liquidatable;
    if (targets.length === 0 || bulkActionRunning) return;

    if (!bulkLiquidateDate) {
      setBulkModalError('Informe a data de pagamento.');
      return;
    }
    if (bulkLiquidateClosedError) {
      setBulkModalError(bulkLiquidateClosedError);
      return;
    }

    setBulkActionRunning(true);
    setBulkModalError(null);
    setBulkProgress({ done: 0, total: targets.length });

    let succeeded = 0;
    const errors: string[] = [];

    try {
      for (let i = 0; i < targets.length; i++) {
        const desp = targets[i];
        const targetCondoId = desp.idCondominio || (condominioId !== '-1' ? condominioId : '');
        const res = await liquidarDespesa(accessToken, {
          idCondominio: targetCondoId,
          idDespesa: desp.idDespesa || desp.id,
          idParcela: desp.idParcela,
          valor: desp.valor,
          dataLiquidacao: bulkLiquidateDate,
          formaPagamento: desp.formaPagamento || '0',
          idContaBancaria: bulkLiquidateContaId || desp.idContaBancaria || undefined,
          expectedFornecedor: desp.fornecedor,
        });
        if (res.success) {
          succeeded += 1;
        } else {
          errors.push(`${desp.fornecedor || `#${desp.id}`}: ${res.error || 'erro ao liquidar'}`);
        }
        setBulkProgress({ done: i + 1, total: targets.length });
      }

      setBulkLiquidateModalOpen(false);
      setSelectedRowKeys(new Set());
      if (succeeded > 0) {
        syncWithApi();
        invalidateAllPeriodCacheAndRefreshIfActive();
      }

      if (errors.length === 0) {
        setActionFeedback({
          type: 'success',
          message: `${succeeded} ${succeeded === 1 ? 'despesa liquidada' : 'despesas liquidadas'} com sucesso.`,
        });
      } else if (succeeded > 0) {
        setActionFeedback({
          type: 'error',
          message: `${succeeded} liquidada(s), mas ${errors.length} falharam (${errors[0]}).`,
        });
      } else {
        setActionFeedback({
          type: 'error',
          message: `Não foi possível liquidar os itens selecionados (${errors[0]}).`,
        });
      }
      setTimeout(() => setActionFeedback(null), 5000);
    } finally {
      setBulkActionRunning(false);
      setBulkProgress(null);
    }
  };

  const requestDelete = (desp: DespesaItem) => {
    if (desp.liquidada || (desp.dataLiquidacao && desp.dataLiquidacao !== '0000-00-00')) {
      setActionFeedback({
        type: 'error',
        message: 'Despesas já liquidadas não podem ser excluídas. Estorne a liquidação primeiro.',
      });
      setTimeout(() => setActionFeedback(null), 3500);
      return;
    }
    const delBlock = getDespesaClosedPeriodBlockReason(
      desp,
      getExpenseClosingDateIso(desp),
      'excluir'
    );
    if (delBlock) {
      setActionFeedback({ type: 'error', message: delBlock });
      setTimeout(() => setActionFeedback(null), 4500);
      return;
    }
    setConfirmDeleteId(desp.id);
    setConfirmDeleteParcelaId(desp.idParcela);
    setConfirmDeleteDespesa(desp);
  };

  const confirmDelete = async () => {
    if (!confirmDeleteId) return;
    const id = confirmDeleteId;
    const parcelaId = confirmDeleteParcelaId;
    const targetDesp = confirmDeleteDespesa;
    
    setConfirmDeleteId(null);
    setConfirmDeleteParcelaId(undefined);
    setConfirmDeleteDespesa(null);
    setDeletingId(id);
    
    const res = await deleteDespesa(accessToken, id, parcelaId, {
      idCondominio: targetDesp?.idCondominio || (condominioId !== '-1' ? condominioId : undefined),
      vencimento: targetDesp?.vencimento,
      dataDespesa: targetDesp?.dataDespesa,
      dataLiquidacao: targetDesp?.dataLiquidacao,
      liquidada: targetDesp?.liquidada,
      raw: targetDesp?.raw,
    });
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
    const estornoBlock = getDespesaClosedPeriodBlockReason(
      item,
      getExpenseClosingDateIso(item),
      'estornar'
    );
    if (estornoBlock) {
      setConfirmEstornoDespesa(null);
      setActionFeedback({ type: 'error', message: estornoBlock });
      setTimeout(() => setActionFeedback(null), 4500);
      return;
    }
    setEstornando(true);
    try {
      const parcelaId = item.idParcela || item.idDespesa;
      if (parcelaId) {
        const res = await estornarDespesa(accessToken, parcelaId, {
          idCondominio: item.idCondominio || (condominioId !== '-1' ? condominioId : undefined),
          idDespesa: item.idDespesa,
          dataLiquidacao: item.dataLiquidacao,
          vencimento: item.vencimento,
          raw: item.raw,
        });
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
      const estornoBlock = getDespesaClosedPeriodBlockReason(
        item,
        getExpenseClosingDateIso(item),
        'estornar'
      );
      if (estornoBlock) {
        setActionFeedback({ type: 'error', message: estornoBlock });
        setTimeout(() => setActionFeedback(null), 4500);
        return;
      }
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

  const formatShortDayMonth = (dateStr?: string) => {
    if (!dateStr) return '';
    const full = formatDate(dateStr);
    const parts = full.split('/');
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : full;
  };

  const formatCleanFormaPagamento = (formaNome?: string) => {
    if (!formaNome) return '—';
    return formaNome.replace(/^\d+\s*[-–]\s*/, '').trim() || formaNome;
  };

  return (
    <div className="space-y-4 animate-in fade-in duration-200">
      {/* Cabeçalho da Página (estilo limpo e leve) */}
      <div className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-2xl sm:text-[28px] font-bold text-slate-900 tracking-tight leading-tight">
                Despesas
              </h1>

              <button
                type="button"
                onClick={openFilterModal}
                title="Clique para personalizar período, condomínio e filtros"
                className="group inline-flex items-center gap-2 px-3.5 py-1.5 rounded-xl bg-white border border-slate-200 hover:border-slate-300 hover:bg-slate-50/70 text-xs sm:text-[13px] font-medium text-slate-700 transition-colors cursor-pointer tabular-nums shadow-2xs"
              >
                <Calendar className="w-4 h-4 text-slate-400 group-hover:text-[#2563EB] transition-colors shrink-0" />
                {searchAllMode ? (
                  <span>Em todos os meses</span>
                ) : startDate || endDate ? (
                  <span>
                    {startDate ? formatDate(startDate) : 'Início'} até {endDate ? formatDate(endDate) : 'Fim'}
                  </span>
                ) : (
                  <span>Todo o período</span>
                )}
                <ChevronDown className="w-3.5 h-3.5 text-slate-400 group-hover:text-slate-600 transition-colors shrink-0" />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs sm:text-[13px] text-slate-500 mt-1.5">
              <span>{condominioNome}</span>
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
                {activeTab === 'recorrentes'
                  ? 'Recorrentes'
                  : activeTab === 'avulsas'
                  ? 'Avulsas'
                  : apiStatusFilter === 'liquidadas'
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
              {origemFilter !== 'todos' && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-medium text-blue-700">
                    Origem: {getOrigemDisplayMeta(origemFilter).label}
                  </span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {summaryMetrics.countExibido}{' '}
                {summaryMetrics.countExibido === 1 ? 'lançamento' : 'lançamentos'}
              </span>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                role="checkbox"
                aria-checked={hideTributos}
                onClick={() => setHideTributos((prev) => !prev)}
                title="Ocultar lançamentos com forma de pagamento 'Tributo sem código de barras'"
                className={`inline-flex items-center gap-1.5 text-xs sm:text-[13px] transition-colors cursor-pointer select-none ${
                  hideTributos
                    ? 'text-slate-600 hover:text-slate-800'
                    : 'text-slate-400 hover:text-slate-600'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`w-3.5 h-3.5 rounded-[4px] border flex items-center justify-center transition-colors shrink-0 ${
                    hideTributos
                      ? 'bg-slate-600 border-slate-600 text-white'
                      : 'bg-white border-slate-300'
                  }`}
                >
                  {hideTributos && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                </span>
                <span>Ocultar tributos</span>
              </button>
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

          {/* Botão "+ Nova Despesa" com menu dropdown à direita */}
          <div ref={novaMenuRef} className="relative shrink-0 self-start">
            <button
              type="button"
              id="btn-nova-despesa-from-list"
              onClick={() => setIsNovaMenuOpen((prev) => !prev)}
              aria-expanded={isNovaMenuOpen}
              aria-haspopup="menu"
              className="px-4 py-2.5 text-xs sm:text-[13px] font-semibold text-white bg-[#10B981] hover:bg-[#059669] rounded-xl transition-colors shadow-2xs inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              <span>Nova Despesa</span>
              <ChevronDown
                className={`w-3.5 h-3.5 opacity-90 transition-transform duration-150 ${
                  isNovaMenuOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {isNovaMenuOpen && (
              <div
                role="menu"
                className="absolute right-0 top-full mt-1.5 w-64 bg-white rounded-xl border border-slate-200 shadow-xl py-1.5 z-40 animate-in fade-in zoom-in-95 duration-100"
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
                        <span className="text-xs font-semibold tabular-nums text-amber-700 shrink-0">
                          {countPendingRecurrent}
                        </span>
                      )}
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Linha de Filtros Rápidos (esquerda) + Navegador de Meses (direita) */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Esquerda: Filtros rápidos segmentados (visíveis na aba Despesas) */}
          {workspaceSection === 'despesas' ? (
            <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-white border border-slate-200 shadow-2xs">
              {(
                [
                  { id: 'todos', label: 'Todas' },
                  { id: 'pendentes', label: 'A vencer' },
                  { id: 'liquidadas', label: 'Pagas' },
                  { id: 'vencidas', label: 'Em atraso' },
                ] as const
              ).map((st) => {
                const isActive = activeTab === 'todas' && statusFilter === st.id;
                return (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => {
                      setActiveTab('todas');
                      setStatusFilter(st.id);
                    }}
                    className={`px-3.5 py-1.5 text-xs sm:text-[13px] font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                      isActive
                        ? 'bg-[#0F172A] text-white shadow-2xs'
                        : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                    }`}
                  >
                    {st.label}
                  </button>
                );
              })}

              <button
                type="button"
                id="tab-despesas-recorrentes"
                onClick={() => {
                  if (activeTab === 'recorrentes') {
                    setActiveTab('todas');
                  } else {
                    setActiveTab('recorrentes');
                    setStatusFilter('todos');
                  }
                }}
                className={`px-3.5 py-1.5 text-xs sm:text-[13px] font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                  activeTab === 'recorrentes'
                    ? 'bg-[#0F172A] text-white shadow-2xs'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                Recorrentes
              </button>

              {activeTab === 'avulsas' && (
                <button
                  type="button"
                  id="tab-despesas-avulsas"
                  onClick={() => setActiveTab('todas')}
                  className="px-3.5 py-1.5 text-xs sm:text-[13px] font-medium rounded-lg bg-[#0F172A] text-white shadow-2xs transition-colors cursor-pointer whitespace-nowrap inline-flex items-center gap-1"
                  title="Clique para voltar a exibir todas"
                >
                  <span>Avulsas</span>
                  <X className="w-3 h-3 opacity-80" />
                </button>
              )}
            </div>
          ) : (
            <div />
          )}

          {/* Direita: Navegação rápida por mês (< Nov/2026 | Dez/2026 | Jan/2027 >) */}
          <div className="inline-flex items-center rounded-xl border border-slate-200 bg-white p-1 gap-0.5 shadow-2xs">
            <button
              type="button"
              onClick={() => navigateMonth(-1)}
              className="px-2.5 py-1.5 text-xs sm:text-[13px] font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 rounded-lg transition-colors inline-flex items-center gap-1 cursor-pointer whitespace-nowrap tabular-nums"
              title="Filtrar mês anterior"
            >
              <ChevronLeft className="w-3.5 h-3.5 text-slate-400" />
              <span>{formatShortMonthLabel(activeMonthRef.year, activeMonthRef.month - 1)}</span>
            </button>

            <button
              type="button"
              onClick={handleCenterMonthClick}
              className="px-3.5 py-1.5 text-xs sm:text-[13px] font-semibold bg-slate-100 text-slate-900 hover:bg-slate-200/80 rounded-lg transition-colors cursor-pointer whitespace-nowrap tabular-nums"
              title="Personalizar período e filtros"
            >
              {formatShortMonthLabel(activeMonthRef.year, activeMonthRef.month)}
            </button>

            <button
              type="button"
              onClick={() => navigateMonth(1)}
              className="px-2.5 py-1.5 text-xs sm:text-[13px] font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 rounded-lg transition-colors inline-flex items-center gap-1 cursor-pointer whitespace-nowrap tabular-nums"
              title="Filtrar próximo mês"
            >
              <span>{formatShortMonthLabel(activeMonthRef.year, activeMonthRef.month + 1)}</span>
              <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
            </button>
          </div>
        </div>

        {/* Barra de Busca (sem dropdown de Contas Contábeis) */}
        {workspaceSection === 'despesas' && (
          <div className="space-y-2">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleSearchLocal();
                }}
                className="flex-1 max-w-md flex items-stretch rounded-xl overflow-hidden border border-slate-200 focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-500/15 bg-white shadow-2xs transition-all"
              >
                <div className="relative flex-1 min-w-0">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder="Pesquisar por fornecedor, CNPJ/CPF, complemento, conta ou documento..."
                    className="w-full h-full pl-10 pr-3 py-2.5 text-xs sm:text-[13px] bg-white text-slate-800 placeholder:text-slate-400 focus:outline-none"
                  />
                </div>

                {(searchTerm || searchAllMode || searchAllError) && (
                  <button
                    type="button"
                    onClick={handleClearSearch}
                    title="Limpar pesquisa"
                    aria-label="Limpar pesquisa"
                    className="px-2.5 py-2 text-slate-400 hover:text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer shrink-0 flex items-center justify-center"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}

                <button
                  type="submit"
                  title="Pesquisar nas despesas do período atual"
                  className="px-4 py-2 text-xs sm:text-[13px] font-semibold text-slate-800 bg-white hover:bg-slate-50 border-l border-slate-200 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  Buscar
                </button>
              </form>

              <button
                type="button"
                onClick={() => void handleSearchAllMonths()}
                disabled={searchAllLoading}
                title="Pesquisar em todos os meses para este condomínio na Superlógica"
                className={`px-4 py-2.5 text-xs sm:text-[13px] font-semibold rounded-xl border transition-colors cursor-pointer whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1.5 shadow-2xs disabled:opacity-70 ${
                  searchAllMode
                    ? 'bg-[#0F172A] text-white border-[#0F172A]'
                    : 'bg-white text-[#2563EB] border-slate-200 hover:bg-blue-50/70 hover:border-blue-200'
                }`}
              >
                {searchAllLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Buscar em tudo</span>
              </button>
            </div>

            {searchAllMode && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-xl bg-blue-50/70 border border-blue-200/80 text-xs text-slate-700">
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
                      <Search className="w-3.5 h-3.5 text-blue-600 shrink-0" />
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
                  className="text-xs font-semibold text-blue-600 hover:text-blue-800 whitespace-nowrap cursor-pointer"
                >
                  {searchAllLoading ? 'Cancelar busca' : 'Voltar ao período da tela'}
                </button>
              </div>
            )}

            {searchAllError && (
              <div className="flex items-center justify-between gap-2 px-3.5 py-2 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700">
                <span>{searchAllError}</span>
                <button
                  type="button"
                  onClick={() => setSearchAllError(null)}
                  className="text-xs font-semibold underline cursor-pointer shrink-0"
                >
                  Fechar
                </button>
              </div>
            )}
          </div>
        )}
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

      {/* Aba Despesas: Data Grid Híbrido (Barra Lateral 4px + Status + Valor Centralizado) */}
      {workspaceSection === 'despesas' && (
        <div
          ref={listCardRef}
          className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden"
        >
          {/* Barra contextual de seleção */}
          {selectedVisibleSummary.count > 0 && (
            <div className="px-4 py-2.5 bg-blue-50/80 border-b border-blue-200/80 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 text-slate-800 tabular-nums">
                <span className="font-semibold">
                  {selectedVisibleSummary.count}{' '}
                  {selectedVisibleSummary.count === 1 ? 'lançamento selecionado' : 'lançamentos selecionados'}
                </span>
                <span className="text-slate-400" aria-hidden="true">·</span>
                <span>
                  Subtotal:{' '}
                  <strong className="font-semibold text-slate-900">
                    {formatCurrency(selectedVisibleSummary.total)}
                  </strong>
                </span>
              </div>
              <button
                type="button"
                onClick={() => setSelectedRowKeys(new Set())}
                className="text-xs font-medium text-blue-700 hover:text-blue-900 cursor-pointer"
              >
                Limpar seleção
              </button>
            </div>
          )}

          {/* Estados de Carregamento / Vazio / Data Grid */}
          {(loading && !searchAllMode && displayedExpenses.length === 0) ||
          (searchAllMode && searchAllLoading) ? (
            <EmptyState
              loading
              title={
                searchAllMode
                  ? 'Pesquisando em todos os meses...'
                  : 'Sincronizando despesas...'
              }
              description={
                searchAllMode
                  ? 'Consultando todo o histórico de lançamentos deste condomínio na Superlógica.'
                  : 'Buscando lançamentos atualizados na Superlógica.'
              }
            />
          ) : displayedExpenses.length === 0 ? (
            <EmptyState
              icon={<Layers className="w-5 h-5" />}
              title="Nenhuma despesa encontrada"
              description={
                searchAllMode
                  ? 'Nenhum lançamento em todo o histórico deste condomínio corresponde aos parâmetros informados.'
                  : searchTerm ||
                      statusFilter !== 'todos' ||
                      activeTab !== 'todas' ||
                      startDate ||
                      endDate ||
                      selectedFormasPag.size < FORMAS_PAGAMENTO.length ||
                      origemFilter !== 'todos'
                    ? 'Nenhum lançamento corresponde aos filtros ativos no momento. Tente buscar em todos os meses ou redefinir os filtros.'
                    : 'Nenhuma despesa registrada para este condomínio no período.'
              }
              actions={
                <>
                  {!searchAllMode && searchTerm.trim() && (
                    <button
                      type="button"
                      onClick={() => void handleSearchAllMonths()}
                      className="px-3.5 py-2 text-xs font-semibold text-white bg-slate-800 hover:bg-slate-900 rounded-lg transition-colors cursor-pointer"
                    >
                      Buscar em todos os meses
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      const now = new Date();
                      const range = getMonthIsoRange(now.getFullYear(), now.getMonth());
                      if (searchDebounceTimerRef.current) {
                        clearTimeout(searchDebounceTimerRef.current);
                        searchDebounceTimerRef.current = null;
                      }
                      setDebouncedSearchTerm('');
                      setSearchTerm('');
                      exitSearchAllMode();
                      setActiveTab('todas');
                      setStatusFilter('todos');
                      setSelectedFormasPag(new Set(FORMAS_PAGAMENTO.map((f) => f.id)));
                      setHideTributos(false);
                      setOrigemFilter('todos');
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
                    className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer"
                  >
                    Limpar filtros
                  </button>
                  <button
                    type="button"
                    onClick={onNavigateToForm}
                    className="px-3.5 py-2 text-xs font-semibold text-white bg-[#059669] hover:bg-emerald-700 rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Nova Despesa</span>
                  </button>
                </>
              }
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50/70 border-b border-slate-200 text-xs font-medium text-slate-500">
                    <th className="py-3.5 pl-4 pr-2 w-10">
                      <input
                        type="checkbox"
                        checked={allVisibleChecked}
                        onChange={toggleAllVisibleRows}
                        aria-label="Selecionar todas as despesas desta página"
                        className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-2 focus:ring-blue-500/30 cursor-pointer"
                      />
                    </th>
                    <th className="py-3.5 px-2 whitespace-nowrap">Status</th>
                    <th className="py-3.5 px-3">Fornecedor & Descrição</th>
                    <th className="py-3.5 px-2.5 text-right whitespace-nowrap">Valor</th>
                    <th className="py-3.5 px-2.5 whitespace-nowrap">Documento</th>
                    <th className="py-3.5 px-2.5 whitespace-nowrap">Vencimento</th>
                    <th className="py-3.5 px-2.5 whitespace-nowrap">Forma, Conta & Origem</th>
                    <th className="py-3.5 pl-2 pr-4 text-right whitespace-nowrap">Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {paginatedExpenses.map((despesa, rowIdx) => {
                    const todayStart = new Date().setHours(0, 0, 0, 0);
                    const vTime = parseSafeDate(despesa.vencimento);
                    const isOverdue = !despesa.liquidada && vTime !== null && vTime < todayStart;
                    const isDueSoon =
                      !despesa.liquidada &&
                      !isOverdue &&
                      vTime !== null &&
                      vTime <= todayStart + 3 * 24 * 60 * 60 * 1000;

                    const semanticStatus: SemanticStatus = despesa.liquidada
                      ? 'liquidada'
                      : isOverdue
                        ? 'atrasada'
                        : isDueSoon
                          ? 'pendente'
                          : 'a_vencer';

                    const rowKey = getRowSelectionKey(despesa, pageStartIdx + rowIdx);
                    const isChecked = selectedRowKeys.has(rowKey);
                    const rowCondoNome =
                      condominioId === '-1' ? getExpenseCondominioNome(despesa) : '';
                    const cleanForma = formatCleanFormaPagamento(despesa.formaPagamentoNome);

                    // Tag de tipo/recorrência
                    const rec = despesa.recorrente;
                    let recLabel = '';
                    let recVariant: 'info' | 'warning' | 'purple' | 'neutral' = 'neutral';
                    if (rec === 'recorrente_fixa') {
                      recLabel = 'Recorrente Fixa';
                      recVariant = 'info';
                    } else if (rec === 'recorrente_variavel') {
                      recLabel = 'Recorrente Variável';
                      recVariant = 'info';
                    } else if (rec === 'sindico') {
                      recLabel = 'Recorrente Síndico';
                      recVariant = 'purple';
                    } else if (rec === 'extraordinaria') {
                      recLabel = 'Não Recorrente';
                      recVariant = 'warning';
                    }

                    const categoriaSubtext = [
                      despesa.contaContabil,
                      despesa.descricaoConta,
                    ]
                      .filter(Boolean)
                      .join(' · ');

                    const descriptionLine = [
                      despesa.complemento?.trim(),
                      categoriaSubtext,
                    ]
                      .filter(Boolean)
                      .join(' · ');

                    const formaContaFull = despesa.descricaoContaBancaria
                      ? `${cleanForma} · ${despesa.descricaoContaBancaria}`
                      : cleanForma;

                    const origemGrupo = getDespesaOrigemGrupo(despesa);
                    const { label: origemLabel, variant: origemVariant } = getOrigemDisplayMeta(
                      origemGrupo.id
                    );
                    const isDespesaEmAberto = !despesa.liquidada && !(despesa.dataLiquidacao && despesa.dataLiquidacao !== '0000-00-00');
                    const rowClosingIso = getExpenseClosingDateIso(despesa);
                    const rowEditBlockedMsg = getDespesaClosedPeriodBlockReason(
                      despesa,
                      rowClosingIso,
                      'editar'
                    );
                    const canChangeOrigem = isDespesaEmAberto && !rowEditBlockedMsg;

                    return (
                      <tr
                        key={`${rowKey}_${rowIdx}`}
                        className={`group/row border-b border-slate-100 last:border-b-0 transition-colors ${
                          isChecked
                            ? 'bg-blue-50/45'
                            : 'bg-white hover:bg-slate-50/70'
                        }`}
                      >
                        {/* Coluna 1: Checkbox + Barra Lateral de Status 4px */}
                        <td className="relative py-4 pl-4 pr-2 align-middle">
                          <StatusSidebar status={semanticStatus} />
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => toggleSingleRow(rowKey)}
                            aria-label={`Selecionar ${despesa.fornecedor}`}
                            className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-2 focus:ring-blue-500/30 cursor-pointer"
                          />
                        </td>

                        {/* Coluna 2: Tag de Status */}
                        <td className="py-4 px-2 align-middle whitespace-nowrap">
                          {despesa.liquidada ? (
                            <SoftBadge
                              variant="success"
                              icon={<CheckCircle2 className="w-3.5 h-3.5" />}
                            >
                              Liquidada
                              {despesa.dataLiquidacao
                                ? ` (${formatShortDayMonth(despesa.dataLiquidacao)})`
                                : ''}
                            </SoftBadge>
                          ) : isOverdue ? (
                            <SoftBadge
                              variant="danger"
                              icon={<Clock className="w-3.5 h-3.5" />}
                            >
                              Em atraso
                            </SoftBadge>
                          ) : isDueSoon ? (
                            <SoftBadge
                              variant="warning"
                              icon={<Clock className="w-3.5 h-3.5" />}
                            >
                              Pendente
                            </SoftBadge>
                          ) : (
                            <SoftBadge
                              variant="neutral"
                              icon={<Calendar className="w-3.5 h-3.5" />}
                            >
                              A vencer
                            </SoftBadge>
                          )}
                        </td>

                        {/* Coluna 3: Fornecedor & Descrição (hierarquia leve e organizada) */}
                        <td className="py-4 px-3 align-middle min-w-[210px] max-w-[380px]">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {rowCondoNome && (
                              <SoftBadge
                                variant="info"
                                shape="rounded"
                                icon={<Building2 className="w-3 h-3" />}
                                className="text-[11px] px-1.5 py-0 max-w-[190px] truncate"
                              >
                                {rowCondoNome}
                              </SoftBadge>
                            )}

                            <span className="text-[13px] sm:text-[14px] font-semibold text-slate-900 leading-snug">
                              {despesa.fornecedor}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 mt-1">
                            {recLabel ? (
                              <button
                                type="button"
                                onClick={() => handleOpenRecorrenciaModal(despesa)}
                                title="Clique para alterar o tipo de recorrência"
                                className="cursor-pointer transition-opacity hover:opacity-80"
                              >
                                <SoftBadge
                                  variant={recVariant}
                                  shape="rounded"
                                  className="text-[11px] px-2 py-0.5 border-transparent"
                                >
                                  {recLabel}
                                </SoftBadge>
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleOpenRecorrenciaModal(despesa)}
                                title="Clique para definir recorrência"
                                className="opacity-0 group-hover/row:opacity-100 focus:opacity-100 transition-opacity text-[11px] text-slate-400 hover:text-slate-600 px-1.5 py-0.5 rounded border border-dashed border-slate-300 cursor-pointer"
                              >
                                + Tipo
                              </button>
                            )}

                            {(() => {
                              const effectiveNumParcela = getEffectiveNumParcela(despesa);
                              if (!effectiveNumParcela) return null;
                              return (
                                <SoftBadge
                                  variant="purple"
                                  shape="rounded"
                                  title="Parcela do lançamento"
                                  className="text-[11px] px-1.5 py-0.5 border-transparent"
                                >
                                  {effectiveNumParcela}
                                </SoftBadge>
                              );
                            })()}
                          </div>

                          {descriptionLine && (
                            <p
                              className="text-xs text-slate-500 mt-1 line-clamp-1"
                              title={descriptionLine}
                            >
                              {descriptionLine}
                            </p>
                          )}
                        </td>

                        {/* Coluna 4: VALOR */}
                        <td className="py-4 px-2.5 align-middle text-right whitespace-nowrap">
                          <div className="text-[13px] sm:text-[14px] font-semibold text-slate-900 tabular-nums">
                            {formatCurrency(despesa.valor)}
                          </div>
                          {((despesa.valorDesconto ?? 0) > 0 ||
                            (despesa.valorJuros ?? 0) > 0 ||
                            (despesa.valorMulta ?? 0) > 0) && (
                            <div className="flex flex-wrap justify-end gap-x-2 gap-y-0.5 text-[11px] tabular-nums mt-0.5">
                              {(despesa.valorDesconto ?? 0) > 0 && (
                                <span className="text-emerald-600 font-medium">
                                  Desc -{formatCurrency(despesa.valorDesconto!)}
                                </span>
                              )}
                              {(despesa.valorJuros ?? 0) > 0 && (
                                <span className="text-amber-600 font-medium">
                                  Juros +{formatCurrency(despesa.valorJuros!)}
                                </span>
                              )}
                              {(despesa.valorMulta ?? 0) > 0 && (
                                <span className="text-rose-600 font-medium">
                                  Multa +{formatCurrency(despesa.valorMulta!)}
                                </span>
                              )}
                            </div>
                          )}
                        </td>

                        {/* Coluna 5: Documento */}
                        <td className="py-4 px-2.5 align-middle text-xs text-slate-600 whitespace-nowrap tabular-nums">
                          {despesa.numeroDocumento ? (
                            <span>Doc: {despesa.numeroDocumento}</span>
                          ) : (
                            <span className="text-slate-300">—</span>
                          )}
                        </td>

                        {/* Coluna 6: Vencimento */}
                        <td className="py-4 px-2.5 align-middle text-xs whitespace-nowrap tabular-nums">
                          <span
                            className={
                              isOverdue
                                ? 'text-[#B91C1C] font-medium'
                                : 'text-slate-600'
                            }
                          >
                            {formatDate(despesa.vencimento)}
                          </span>
                        </td>

                        {/* Coluna 7: Forma, Conta & Origem */}
                        <td className="py-4 px-2.5 align-middle text-xs max-w-[210px]">
                          <div className="truncate" title={formaContaFull}>
                            <span className="font-medium text-slate-700">{cleanForma}</span>
                            {despesa.descricaoContaBancaria && (
                              <span className="text-slate-400">
                                {' '}· {despesa.descricaoContaBancaria}
                              </span>
                            )}
                          </div>
                          <div className="mt-1">
                            {canChangeOrigem ? (
                              <button
                                type="button"
                                onClick={() => handleOpenOrigemModal(despesa)}
                                title={`Origem do recurso: ${origemGrupo.label} — clique para alterar`}
                                className="cursor-pointer transition-opacity hover:opacity-80"
                              >
                                <SoftBadge
                                  variant={origemVariant}
                                  shape="rounded"
                                  icon={
                                    origemGrupo.id === '3' ? (
                                      <Landmark className="w-3 h-3" />
                                    ) : origemGrupo.id === '2' ? (
                                      <Tag className="w-3 h-3" />
                                    ) : (
                                      <Wallet className="w-3 h-3" />
                                    )
                                  }
                                  className="text-[11px] px-2 py-0.5"
                                >
                                  {origemLabel}
                                </SoftBadge>
                              </button>
                            ) : (
                              <SoftBadge
                                variant={origemVariant}
                                shape="rounded"
                                icon={
                                  origemGrupo.id === '3' ? (
                                    <Landmark className="w-3 h-3" />
                                  ) : origemGrupo.id === '2' ? (
                                    <Tag className="w-3 h-3" />
                                  ) : (
                                    <Wallet className="w-3 h-3" />
                                  )
                                }
                                title={
                                  !isDespesaEmAberto
                                    ? `Origem do recurso: ${origemGrupo.label} (despesa liquidada não permite alteração)`
                                    : `Origem do recurso: ${origemGrupo.label} (${rowEditBlockedMsg})`
                                }
                                className="text-[11px] px-2 py-0.5"
                              >
                                {origemLabel}
                              </SoftBadge>
                            )}
                          </div>
                        </td>

                        {/* Coluna 8: Ações (totalmente visíveis sem corte lateral) */}
                        <td className="py-4 pl-2 pr-4 align-middle text-right whitespace-nowrap">
                          {(() => {
                            const rowClosingIso = getExpenseClosingDateIso(despesa);
                            const estornoBlockedMsg = despesa.liquidada
                              ? getDespesaClosedPeriodBlockReason(despesa, rowClosingIso, 'estornar')
                              : null;
                            const editBlockedMsg = getDespesaClosedPeriodBlockReason(
                              despesa,
                              rowClosingIso,
                              'editar'
                            );
                            const deleteBlockedMsg = despesa.liquidada
                              ? 'Despesa liquidada não pode ser excluída. Estorne a liquidação primeiro.'
                              : getDespesaClosedPeriodBlockReason(despesa, rowClosingIso, 'excluir');

                            return (
                              <div className="inline-flex items-center justify-end gap-1">
                                {despesa.liquidada ? (
                                  <button
                                    type="button"
                                    onClick={() => handleToggleLiquidada(despesa)}
                                    disabled={Boolean(estornoBlockedMsg)}
                                    title={estornoBlockedMsg || 'Estornar liquidação'}
                                    className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                                      estornoBlockedMsg
                                        ? 'border-amber-200/80 bg-amber-50/60 text-amber-700/80 cursor-not-allowed opacity-80'
                                        : 'border-transparent hover:border-slate-200 bg-transparent hover:bg-slate-100 text-slate-700 hover:text-slate-900 cursor-pointer'
                                    }`}
                                  >
                                    {estornoBlockedMsg ? (
                                      <Lock className="w-3.5 h-3.5 text-amber-600" />
                                    ) : (
                                      <Undo2 className="w-3.5 h-3.5" />
                                    )}
                                    <span>{estornoBlockedMsg ? 'Fechado' : 'Estornar'}</span>
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => handleToggleLiquidada(despesa)}
                                    title="Liquidar despesa"
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-xs font-semibold text-white transition-colors shadow-2xs cursor-pointer"
                                  >
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                    <span>Liquidar</span>
                                  </button>
                                )}

                                <ActionIconButton
                                  tone="view"
                                  size="sm"
                                  label="Visualizar Despesa"
                                  onClick={() => setViewingExpense(despesa)}
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                </ActionIconButton>

                                <ActionIconButton
                                  tone="edit"
                                  size="sm"
                                  label={
                                    editBlockedMsg ||
                                    (despesa.idOrigemRetencao
                                      ? `Editar retenção na Nota Fiscal de origem #${cleanNumericId(despesa.idOrigemRetencao)}`
                                      : 'Editar Despesa')
                                  }
                                  disabled={loadingEditId === despesa.id || Boolean(editBlockedMsg)}
                                  onClick={() => handleOpenEdit(despesa)}
                                >
                                  {loadingEditId === despesa.id ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                                  ) : editBlockedMsg ? (
                                    <Lock className="w-3.5 h-3.5 text-amber-500" />
                                  ) : (
                                    <Edit2 className="w-3.5 h-3.5" />
                                  )}
                                </ActionIconButton>

                                {onDuplicateExpense && (
                                  <ActionIconButton
                                    tone="default"
                                    size="sm"
                                    label="Duplicar Despesa"
                                    disabled={loadingDuplicateId === despesa.id}
                                    onClick={() => handleDuplicateExpense(despesa)}
                                  >
                                    {loadingDuplicateId === despesa.id ? (
                                      <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                                    ) : (
                                      <Copy className="w-3.5 h-3.5" />
                                    )}
                                  </ActionIconButton>
                                )}

                                <ActionIconButton
                                  tone="danger"
                                  size="sm"
                                  label={deleteBlockedMsg || 'Excluir Despesa'}
                                  disabled={deletingId === despesa.id || Boolean(deleteBlockedMsg)}
                                  onClick={() => requestDelete(despesa)}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </ActionIconButton>
                              </div>
                            );
                          })()}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Barra discreta de ações em lote acima do rodapé quando houver itens selecionados */}
          {displayedExpenses.length > 0 && selectedExpensesList.length > 0 && (
            <div className="px-4 sm:px-5 py-2.5 bg-slate-50/90 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2.5 text-xs">
              <div className="flex items-center gap-2 text-slate-600 tabular-nums">
                <span>
                  <strong className="font-semibold text-slate-800">
                    {selectedVisibleSummary.count}
                  </strong>{' '}
                  {selectedVisibleSummary.count === 1 ? 'selecionado' : 'selecionados'}
                </span>
                <span className="text-slate-300" aria-hidden="true">·</span>
                <span className="font-medium text-slate-700">
                  {formatCurrency(selectedVisibleSummary.total)}
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedRowKeys(new Set())}
                  className="ml-1 text-slate-500 hover:text-slate-800 underline underline-offset-2 cursor-pointer"
                >
                  Limpar
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={openBulkLiquidateModal}
                  disabled={bulkEligibility.liquidatable.length === 0}
                  title={
                    bulkEligibility.liquidatable.length === 0
                      ? 'Todos os itens selecionados já estão liquidados'
                      : `Liquidar ${bulkEligibility.liquidatable.length} ${bulkEligibility.liquidatable.length === 1 ? 'item em aberto' : 'itens em aberto'}`
                  }
                  className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white border border-slate-200 text-slate-700 hover:bg-emerald-50 hover:text-emerald-800 hover:border-emerald-200 disabled:opacity-45 disabled:cursor-not-allowed inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Liquidar selecionados</span>
                </button>

                <button
                  type="button"
                  onClick={openBulkDeleteModal}
                  disabled={bulkEligibility.deletable.length === 0}
                  title={
                    bulkEligibility.deletable.length === 0
                      ? 'Nenhum item selecionado pode ser excluído (já liquidados ou em período fechado)'
                      : `Excluir ${bulkEligibility.deletable.length} ${bulkEligibility.deletable.length === 1 ? 'item selecionado' : 'itens selecionados'}`
                  }
                  className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white border border-slate-200 text-slate-700 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 disabled:opacity-45 disabled:cursor-not-allowed inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5 text-rose-600" />
                  <span>Excluir selecionados</span>
                </button>
              </div>
            </div>
          )}

          {/* Rodapé da Tabela: Contagem, Paginação Compacta e Resumo Consolidado */}
          {displayedExpenses.length > 0 && (
            <div className="px-4 sm:px-5 py-3 bg-slate-50/70 border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
              {/* Esquerda: Exibindo X-Y de Z lançamentos */}
              <div className="text-slate-600 tabular-nums">
                Exibindo{' '}
                <strong className="font-semibold text-slate-900">
                  {(safeCurrentPage - 1) * pageSize + 1}–
                  {Math.min(safeCurrentPage * pageSize, displayedExpenses.length)}
                </strong>{' '}
                de{' '}
                <strong className="font-semibold text-slate-900">
                  {displayedExpenses.length}
                </strong>{' '}
                {displayedExpenses.length === 1 ? 'lançamento' : 'lançamentos'}
              </div>

              {/* Centro: Controles de paginação + seletor de itens por página */}
              <div className="flex flex-wrap items-center justify-center gap-2">
                <div className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => handlePageChange(safeCurrentPage - 1)}
                    disabled={safeCurrentPage <= 1}
                    aria-label="Página anterior"
                    className="w-7 h-7 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center justify-center transition-colors cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>

                  {pageNumbersToShow.map((pageNum) => (
                    <button
                      key={pageNum}
                      type="button"
                      onClick={() => handlePageChange(pageNum)}
                      className={`min-w-[28px] h-7 px-2 rounded-lg text-xs font-medium tabular-nums transition-colors cursor-pointer ${
                        pageNum === safeCurrentPage
                          ? 'bg-blue-50 text-blue-700 border border-blue-200 font-semibold'
                          : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {pageNum}
                    </button>
                  ))}

                  <button
                    type="button"
                    onClick={() => handlePageChange(safeCurrentPage + 1)}
                    disabled={safeCurrentPage >= totalPages}
                    aria-label="Próxima página"
                    className="w-7 h-7 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center justify-center transition-colors cursor-pointer"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>

                <select
                  value={pageSize}
                  onChange={(e) => setPageSize(Number(e.target.value))}
                  aria-label="Itens por página"
                  className="px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500/20 cursor-pointer"
                >
                  <option value={10}>10 por página</option>
                  <option value={25}>25 por página</option>
                  <option value={50}>50 por página</option>
                  <option value={100}>100 por página</option>
                </select>
              </div>

              {/* Direita: Resumo financeiro consolidado */}
              <div className="text-slate-600 tabular-nums">
                Total:{' '}
                <strong className="text-sm font-semibold text-slate-900">
                  {formatCurrency(summaryMetrics.totalExibido)}
                </strong>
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
                  <p className="text-[11px] text-slate-500">Período, condomínio, situação, origem e forma de pagamento</p>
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

              {/* 6. Origem (Grupo de Saldo) */}
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700">
                  Origem
                </label>
                <select
                  value={draftOrigemFilter}
                  onChange={(e) => setDraftOrigemFilter(e.target.value as 'todos' | '1' | '3' | '2')}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:bg-white focus:outline-none text-slate-800 cursor-pointer"
                >
                  <option value="todos">Todos</option>
                  <option value="1">Ordinário</option>
                  <option value="3">Fundo de Reserva</option>
                  <option value="2">Taxa Extra</option>
                </select>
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
          onEdit={
            getDespesaClosedPeriodBlockReason(
              viewingExpense,
              getExpenseClosingDateIso(viewingExpense),
              'editar'
            )
              ? undefined
              : () => {
                  const target = viewingExpense;
                  setViewingExpense(null);
                  handleOpenEdit(target);
                }
          }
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
          onParcelasMutated={() => {
            syncWithApi();
            invalidateAllPeriodCacheAndRefreshIfActive();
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
                        ? 'Não Recorrente'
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
                    <div className="font-bold text-xs">Não Recorrente / Avulsa</div>
                    <div className="text-[10px] opacity-75 mt-0.5">Despesa pontual (sem recorrência)</div>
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

      {/* Modal Alterar Origem do Recurso (Grupo de Saldo) */}
      {origemModal.isOpen && origemModal.despesa && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs animate-in fade-in duration-150"
          onClick={() => {
            if (!origemModal.loading) {
              setOrigemModal((prev) => ({ ...prev, isOpen: false }));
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
                <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
                  <Landmark className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Alterar Origem do Recurso
                  </h3>
                  <p className="text-xs text-slate-500">
                    Confirmar alteração do grupo de saldo na Superlógica
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() =>
                  !origemModal.loading &&
                  setOrigemModal((prev) => ({ ...prev, isOpen: false }))
                }
                disabled={origemModal.loading}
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
                  Despesa em Aberto:
                </label>
                <div className="bg-slate-50 p-2.5 rounded-xl border border-slate-200">
                  <div className="text-xs text-slate-800 flex items-center justify-between gap-2 py-0.5">
                    <div className="truncate min-w-0">
                      <strong className="text-slate-900 font-semibold">
                        {origemModal.despesa.fornecedor}
                      </strong>
                      <span className="text-slate-500 ml-1.5 text-[11px] truncate">
                        ({formatCurrency(origemModal.despesa.valor)} • Venc. {formatDate(origemModal.despesa.vencimento)})
                      </span>
                    </div>
                    <SoftBadge
                      variant={getOrigemDisplayMeta(origemModal.origemAtualId).variant}
                      shape="rounded"
                      className="text-[10px] px-1.5 py-0.5 shrink-0"
                    >
                      {getOrigemDisplayMeta(origemModal.origemAtualId).label}
                    </SoftBadge>
                  </div>
                </div>
              </div>

              {/* Seletor da Nova Origem */}
              <div>
                <label className="block text-xs font-bold text-slate-800 mb-2">
                  Selecione a Nova Origem do Recurso:
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <button
                    type="button"
                    disabled={origemModal.loading}
                    onClick={() =>
                      setOrigemModal((prev) => ({ ...prev, novaOrigemId: '1', error: null }))
                    }
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer disabled:opacity-50 ${
                      origemModal.novaOrigemId === '1'
                        ? 'border-slate-600 bg-slate-100 text-slate-900 ring-2 ring-slate-400/50'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-bold text-xs">
                      <Wallet className="w-3.5 h-3.5 shrink-0" />
                      <span>Ordinário</span>
                    </div>
                    <div className="text-[10px] opacity-75 mt-1">Saldo ordinário</div>
                  </button>

                  <button
                    type="button"
                    disabled={origemModal.loading}
                    onClick={() =>
                      setOrigemModal((prev) => ({ ...prev, novaOrigemId: '2', error: null }))
                    }
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer disabled:opacity-50 ${
                      origemModal.novaOrigemId === '2'
                        ? 'border-rose-500 bg-[#FEF2F2] text-[#B91C1C] ring-2 ring-rose-300/60'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-bold text-xs">
                      <Tag className="w-3.5 h-3.5 shrink-0" />
                      <span>Taxa Extra</span>
                    </div>
                    <div className="text-[10px] opacity-75 mt-1">Extraordinário / obras</div>
                  </button>

                  <button
                    type="button"
                    disabled={origemModal.loading}
                    onClick={() =>
                      setOrigemModal((prev) => ({ ...prev, novaOrigemId: '3', error: null }))
                    }
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer disabled:opacity-50 ${
                      origemModal.novaOrigemId === '3'
                        ? 'border-purple-500 bg-purple-50 text-purple-800 ring-2 ring-purple-300/60'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-bold text-xs">
                      <Landmark className="w-3.5 h-3.5 shrink-0" />
                      <span>Fundo de Reserva</span>
                    </div>
                    <div className="text-[10px] opacity-75 mt-1">Reserva do condomínio</div>
                  </button>
                </div>
              </div>

              {/* Mensagem de confirmação */}
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl flex items-start gap-2.5 text-xs text-amber-900">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <span>
                  Esta alteração atualizará a origem do recurso (grupo de saldo) desta despesa em aberto diretamente na Superlógica.
                </span>
              </div>

              {/* Feedback de Erro ou Sucesso */}
              {origemModal.error && (
                <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs font-bold text-rose-700">
                  {origemModal.error}
                </div>
              )}

              {origemModal.successMessage && (
                <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs font-bold text-emerald-800 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>{origemModal.successMessage}</span>
                </div>
              )}
            </div>

            {/* Footer Buttons */}
            <div className="p-4 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setOrigemModal((prev) => ({ ...prev, isOpen: false }))}
                disabled={origemModal.loading}
                className="px-4 py-2 text-xs font-bold bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-xl transition-colors cursor-pointer disabled:opacity-50"
              >
                Cancelar
              </button>

              <button
                type="button"
                onClick={handleConfirmChangeOrigem}
                disabled={
                  origemModal.loading ||
                  !!origemModal.successMessage ||
                  origemModal.novaOrigemId === origemModal.origemAtualId
                }
                className="px-4 py-2 text-xs font-bold bg-[#2563EB] hover:bg-blue-700 text-white rounded-xl transition-colors shadow-2xs cursor-pointer flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {origemModal.loading ? (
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

      {/* Bulk Delete Confirmation Modal */}
      {bulkDeleteModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => {
            if (!bulkActionRunning) setBulkDeleteModalOpen(false);
          }}
        >
          <div
            className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl border border-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 bg-rose-50 border border-rose-100 rounded-xl flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5 text-rose-600" />
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-semibold text-slate-900">
                  Excluir despesas selecionadas
                </h3>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  Confirma a exclusão de{' '}
                  <strong className="text-slate-900">
                    {bulkEligibility.deletable.length}{' '}
                    {bulkEligibility.deletable.length === 1 ? 'despesa' : 'despesas'}
                  </strong>{' '}
                  ({formatCurrency(bulkEligibility.deletableTotal)}) na Superlógica? Esta ação não poderá ser desfeita.
                </p>
              </div>
            </div>

            {(bulkEligibility.alreadyLiquidatedCount > 0 ||
              bulkEligibility.closedPeriodDeleteBlockedCount > 0) && (
              <div className="mt-3.5 px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600 space-y-1">
                {bulkEligibility.alreadyLiquidatedCount > 0 && (
                  <p>
                    • {bulkEligibility.alreadyLiquidatedCount}{' '}
                    {bulkEligibility.alreadyLiquidatedCount === 1
                      ? 'item já liquidado será ignorado'
                      : 'itens já liquidados serão ignorados'}{' '}
                    (estorne antes para excluir).
                  </p>
                )}
                {bulkEligibility.closedPeriodDeleteBlockedCount > 0 && (
                  <p>
                    • {bulkEligibility.closedPeriodDeleteBlockedCount}{' '}
                    {bulkEligibility.closedPeriodDeleteBlockedCount === 1
                      ? 'item em período fechado será ignorado'
                      : 'itens em período fechado serão ignorados'}
                    .
                  </p>
                )}
              </div>
            )}

            {bulkProgress && (
              <div className="mt-3.5 text-xs text-slate-600 flex items-center gap-2 tabular-nums">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-rose-600" />
                <span>
                  Excluindo {bulkProgress.done} de {bulkProgress.total}...
                </span>
              </div>
            )}

            <div className="flex justify-end gap-2.5 mt-5">
              <button
                type="button"
                disabled={bulkActionRunning}
                onClick={() => setBulkDeleteModalOpen(false)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-xl transition-colors cursor-pointer disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={bulkActionRunning || bulkEligibility.deletable.length === 0}
                onClick={() => void handleConfirmBulkDelete()}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold rounded-xl transition-colors cursor-pointer inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                {bulkActionRunning ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Excluindo...</span>
                  </>
                ) : (
                  <span>Confirmar exclusão</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Liquidate Confirmation Modal */}
      {bulkLiquidateModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => {
            if (!bulkActionRunning) setBulkLiquidateModalOpen(false);
          }}
        >
          <div
            className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl border border-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 bg-emerald-50 border border-emerald-100 rounded-xl flex items-center justify-center shrink-0">
                <CheckCircle2 className="w-5 h-5 text-emerald-600" />
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-semibold text-slate-900">
                  Liquidar despesas selecionadas
                </h3>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  Confirma a liquidação de{' '}
                  <strong className="text-slate-900">
                    {bulkEligibility.liquidatable.length}{' '}
                    {bulkEligibility.liquidatable.length === 1 ? 'despesa em aberto' : 'despesas em aberto'}
                  </strong>{' '}
                  totalizando{' '}
                  <strong className="text-slate-900 tabular-nums">
                    {formatCurrency(bulkEligibility.liquidatableTotal)}
                  </strong>
                  ?
                </p>
              </div>
            </div>

            <div className="mt-4 space-y-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">
                  Data de pagamento *
                </label>
                <input
                  type="date"
                  value={bulkLiquidateDate}
                  onChange={(e) => {
                    setBulkLiquidateDate(e.target.value);
                    setBulkModalError(null);
                  }}
                  disabled={bulkActionRunning}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                />
              </div>

              {bulkEligibility.singleCondoIdForLiquidate && (
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">
                    Conta bancária
                  </label>
                  <select
                    value={bulkLiquidateContaId}
                    onChange={(e) => setBulkLiquidateContaId(e.target.value)}
                    disabled={bulkActionRunning || loadingBulkContas}
                    className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                  >
                    <option value="">
                      {loadingBulkContas
                        ? 'Carregando contas...'
                        : 'Manter conta padrão de cada despesa'}
                    </option>
                    {bulkContasBancarias.map((cb) => (
                      <option key={cb.id} value={cb.id}>
                        {cb.descricao}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {bulkEligibility.alreadyLiquidatedCount > 0 && (
                <div className="px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
                  {bulkEligibility.alreadyLiquidatedCount}{' '}
                  {bulkEligibility.alreadyLiquidatedCount === 1
                    ? 'item já liquidado será ignorado.'
                    : 'itens já liquidados serão ignorados.'}
                </div>
              )}

              {(bulkLiquidateClosedError || bulkModalError) && (
                <div className="px-3 py-2 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 flex items-start gap-2">
                  <Lock className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>{bulkLiquidateClosedError || bulkModalError}</span>
                </div>
              )}

              {bulkProgress && (
                <div className="text-xs text-slate-600 flex items-center gap-2 tabular-nums">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-600" />
                  <span>
                    Liquidando {bulkProgress.done} de {bulkProgress.total}...
                  </span>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2.5 mt-5">
              <button
                type="button"
                disabled={bulkActionRunning}
                onClick={() => setBulkLiquidateModalOpen(false)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-xl transition-colors cursor-pointer disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={
                  bulkActionRunning ||
                  bulkEligibility.liquidatable.length === 0 ||
                  Boolean(bulkLiquidateClosedError)
                }
                onClick={() => void handleConfirmBulkLiquidate()}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-xl transition-colors cursor-pointer inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                {bulkActionRunning ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Liquidando...</span>
                  </>
                ) : (
                  <span>Confirmar liquidação</span>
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
          closingDateIso={getExpenseClosingDateIso(liquidatingExpense)}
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
