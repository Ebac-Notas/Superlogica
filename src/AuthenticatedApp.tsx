import React, { useState, useEffect, useCallback, useRef, lazy, Suspense } from 'react';
import { supabase } from './lib/supabase';
import { SidebarDrawer } from './components/SidebarDrawer';
import { AppView } from './types';
import { CondominioHeader } from './components/CondominioHeader';
import { ExpenseListView } from './components/ExpenseListView';
import { CheckCircle2, X } from 'lucide-react';
import {
  fetchCondominios,
  fetchDespesas,
  fetchContasAnaliticas,
  fetchAllFavorecidosCatalog,
  clearSuperlogicaCache,
  FetchDespesasOptions,
} from './lib/superlogica';
import {
  CondominioItem,
  DespesaItem,
  ContaAnalitica,
  PrefillRecurrentData,
  ExpenseCreatedCallbackOptions,
} from './types';
import {
  analyzeRecurrentExpenses,
  getCompetenciaString,
  markRecurrentOccurrenceLaunched,
  getLaunchedRecurrentMap,
  isRecurrentOccurrenceLaunched,
  hydrateLaunchedRecurrentFromSupabase,
  subscribeLaunchedRecurrentRealtime,
} from './lib/recurrentExpensesService';
import {
  extractCondominioCode3,
  sortCondominiosByClientCode,
} from './lib/stringUtils';
import {
  fetchLembretesUrgentCount,
  subscribeLembretesRealtime,
} from './lib/lembretesService';
import { fetchIsCurrentUserAdmin } from './lib/userProfileService';
import {
  ingestDespesasIntoComplementoIndex,
  clearComplementoHistoryCache,
} from './lib/complementoHistoryService';
import {
  readCurrentAppRoute,
  syncBrowserHash,
  isAdminOnlyView,
  DEFAULT_APP_VIEW,
} from './lib/appRouter';

// Carregamento sob demanda dos módulos secundários (e painel admin somente quando autorizado)
const PendingRecurrentExpensesView = lazy(() =>
  import('./components/PendingRecurrentExpensesView').then((m) => ({
    default: m.PendingRecurrentExpensesView,
  }))
);
const ExpenseForm = lazy(() =>
  import('./components/ExpenseForm').then((m) => ({ default: m.ExpenseForm }))
);
const BatchExpenseImport = lazy(() =>
  import('./components/BatchExpenseImport').then((m) => ({ default: m.BatchExpenseImport }))
);
const PdfInvoiceLaunchView = lazy(() =>
  import('./components/PdfInvoiceLaunchView').then((m) => ({ default: m.PdfInvoiceLaunchView }))
);
const FolhaPagamentoView = lazy(() =>
  import('./components/FolhaPagamentoView').then((m) => ({ default: m.FolhaPagamentoView }))
);
const DailyLiquidationView = lazy(() =>
  import('./components/DailyLiquidationView').then((m) => ({ default: m.DailyLiquidationView }))
);
const RecurrenceControlView = lazy(() =>
  import('./components/RecurrenceControlView').then((m) => ({ default: m.RecurrenceControlView }))
);
const LembretesView = lazy(() =>
  import('./components/LembretesView').then((m) => ({ default: m.LembretesView }))
);
const RepositorioNotasView = lazy(() =>
  import('./components/RepositorioNotasView').then((m) => ({ default: m.RepositorioNotasView }))
);
const InscricoesConsumoView = lazy(() =>
  import('./components/InscricoesConsumoView').then((m) => ({ default: m.InscricoesConsumoView }))
);
const WhatsAppRemindersView = lazy(() =>
  import('./components/WhatsAppRemindersView').then((m) => ({ default: m.WhatsAppRemindersView }))
);
const RelatoriosView = lazy(() =>
  import('./components/RelatoriosView').then((m) => ({ default: m.RelatoriosView }))
);
const TaxaExtraView = lazy(() =>
  import('./components/TaxaExtraView').then((m) => ({ default: m.TaxaExtraView }))
);
const FundoReservaView = lazy(() =>
  import('./components/FundoReservaView').then((m) => ({ default: m.FundoReservaView }))
);
const SaldosAtuaisView = lazy(() =>
  import('./components/SaldosAtuaisView').then((m) => ({ default: m.SaldosAtuaisView }))
);
const DemonstrativoAcumuladoView = lazy(() =>
  import('./components/DemonstrativoAcumuladoView').then((m) => ({
    default: m.DemonstrativoAcumuladoView,
  }))
);
const DespesasMesAtualView = lazy(() =>
  import('./components/DespesasMesAtualView').then((m) => ({ default: m.DespesasMesAtualView }))
);
const LocalizarCondominioView = lazy(() =>
  import('./components/LocalizarCondominioView').then((m) => ({
    default: m.LocalizarCondominioView,
  }))
);
const CondominiosApiTestView = lazy(() =>
  import('./components/CondominiosApiTestView').then((m) => ({
    default: m.CondominiosApiTestView,
  }))
);
const DebugPanel = lazy(() =>
  import('./components/DebugPanel').then((m) => ({ default: m.DebugPanel }))
);
const AdminPrivateView = lazy(() =>
  import('./components/AdminPrivateView').then((m) => ({ default: m.AdminPrivateView }))
);
const FavorecidosModal = lazy(() =>
  import('./components/FavorecidosModal').then((m) => ({ default: m.FavorecidosModal }))
);
const NovaDespesaModal = lazy(() =>
  import('./components/NovaDespesaModal').then((m) => ({ default: m.NovaDespesaModal }))
);

interface AuthenticatedAppProps {
  session: any;
  initialToast?: string | null;
  onClearInitialToast?: () => void;
  onLogout: () => Promise<void>;
}

const ModuleLoadingFallback: React.FC = () => (
  <div className="py-16 flex flex-col items-center justify-center gap-3 text-slate-500">
    <div className="w-7 h-7 border-2 border-blue-600/25 border-t-blue-600 rounded-full animate-spin" />
    <span className="text-xs font-medium">Carregando módulo...</span>
  </div>
);

export default function AuthenticatedApp({
  session,
  initialToast = null,
  onClearInitialToast,
  onLogout,
}: AuthenticatedAppProps) {
  // Sidebar Drawer state
  const [isSidebarOpen, setIsSidebarOpen] = useState<boolean>(false);
  const [isFavorecidosModalOpen, setIsFavorecidosModalOpen] = useState<boolean>(false);

  // Rota inicial lida da URL hash (#/despesas?condo=...&mes=AAAA-MM)
  const initialRouteRef = useRef(readCurrentAppRoute());
  const initialCondoFromUrlRef = useRef<string>(initialRouteRef.current.condominioId || '');
  const lastSyncedViewRef = useRef<AppView>(initialRouteRef.current.view);
  const lastSyncedHashRef = useRef<string>('');
  const isApplyingHashRef = useRef<boolean>(false);

  // Active View — entra direto na listagem de despesas (ou restaura rota da URL no F5)
  const [activeView, setActiveView] = useState<AppView>(() => initialRouteRef.current.view);
  const [isNewExpenseModalOpen, setIsNewExpenseModalOpen] = useState<boolean>(false);
  const [globalToast, setGlobalToast] = useState<string | null>(initialToast);

  // Condominiums & Active Selection (sempre inicia no condomínio da URL ou 003 ao abrir o programa)
  const [condominios, setCondominios] = useState<CondominioItem[]>([]);
  const [selectedCondominioId, setSelectedCondominioId] = useState<string>('');
  const [lastSpecificCondominioId, setLastSpecificCondominioId] = useState<string>('');
  const [loadingCondominios, setLoadingCondominios] = useState<boolean>(false);
  const [condominiosError, setCondominiosError] = useState<string | null>(null);
  const [searchingLive, setSearchingLive] = useState<boolean>(false);

  // Expenses & Analytical Accounts for Active Condominium
  const [despesas, setDespesas] = useState<DespesaItem[]>([]);
  const [contas, setContas] = useState<ContaAnalitica[]>([]);
  const [loadingDespesas, setLoadingDespesas] = useState<boolean>(false);
  const [loadingDespesasProgress, setLoadingDespesasProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);

  // Recurrent Expense Prefill State & Surgical Baixa Version
  const [prefillRecurrentData, setPrefillRecurrentData] = useState<PrefillRecurrentData | null>(
    null
  );
  const [recurrentBaixaVersion, setRecurrentBaixaVersion] = useState<number>(0);
  const [pendingRecurrentSyncTick, setPendingRecurrentSyncTick] = useState<number>(0);

  // Mês de referência e busca textual compartilhados entre Geral, Despesas e Recorrentes a Lançar
  const [sharedMonthRef, setSharedMonthRef] = useState<{ year: number; month: number }>(() => {
    if (initialRouteRef.current.monthRef) {
      return initialRouteRef.current.monthRef;
    }
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });
  const [sharedSearchTerm, setSharedSearchTerm] = useState<string>('');
  const [officialPendingRecurrentCount, setOfficialPendingRecurrentCount] = useState<number | null>(
    null
  );
  const [urgentLembretesCount, setUrgentLembretesCount] = useState<number>(0);
  const [isAdmin, setIsAdmin] = useState<boolean>(false);
  const [adminCheckLoaded, setAdminCheckLoaded] = useState<boolean>(false);

  // Refs para sincronização sem race conditions (inicializa no mês da URL ou atual)
  const despesasReqIdRef = useRef<number>(0);
  const despesasAbortRef = useRef<AbortController | null>(null);
  const condominiosRef = useRef<CondominioItem[]>(condominios);
  condominiosRef.current = condominios;
  const lastFetchOptionsRef = useRef<FetchDespesasOptions | undefined>(
    (() => {
      const baseMonth = initialRouteRef.current.monthRef || {
        year: new Date().getFullYear(),
        month: new Date().getMonth(),
      };
      const firstDay = new Date(baseMonth.year, baseMonth.month, 1);
      const lastDay = new Date(baseMonth.year, baseMonth.month + 1, 0);
      const fmt = (d: Date) =>
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
          d.getDate()
        ).padStart(2, '0')}`;
      return {
        dtInicio: fmt(firstDay),
        dtFim: fmt(lastDay),
        comStatus: 'todas',
        filtrarpor: 'vencimento',
        fetchAllPages: true,
        itensPorPagina: 50,
      };
    })()
  );
  const prevCondominioIdRef = useRef<string>(selectedCondominioId);
  const prevActiveViewRef = useRef<AppView>(activeView);
  const sessionTokenRef = useRef<string>(session?.access_token || '');
  sessionTokenRef.current = session?.access_token || '';
  const sessionUserId = session?.user?.id || '';
  const sessionAccessToken = session?.access_token || '';

  useEffect(() => {
    if (initialToast) {
      setGlobalToast(initialToast);
      onClearInitialToast?.();
    }
  }, [initialToast, onClearInitialToast]);

  // Verifica permissão de administrador diretamente no Supabase (public.perfis_usuario com RLS)
  useEffect(() => {
    if (!sessionUserId) {
      setIsAdmin(false);
      setAdminCheckLoaded(false);
      return;
    }
    let cancelled = false;
    setAdminCheckLoaded(false);
    fetchIsCurrentUserAdmin(sessionUserId).then((allowed) => {
      if (!cancelled) {
        setIsAdmin(allowed);
        setAdminCheckLoaded(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [sessionUserId]);

  // Garante que usuários sem permissão admin nunca permaneçam em abas administrativas ou técnicas
  useEffect(() => {
    if (adminCheckLoaded && !isAdmin && isAdminOnlyView(activeView)) {
      setActiveView(DEFAULT_APP_VIEW);
    }
  }, [adminCheckLoaded, isAdmin, activeView]);

  // Sincroniza estado -> URL hash (push em mudança de tela, replace em troca de condomínio/mês)
  useEffect(() => {
    if (isApplyingHashRef.current) {
      isApplyingHashRef.current = false;
      lastSyncedViewRef.current = activeView;
      return;
    }
    if (adminCheckLoaded && !isAdmin && isAdminOnlyView(activeView)) {
      return;
    }
    const viewChanged = lastSyncedViewRef.current !== activeView;
    lastSyncedViewRef.current = activeView;
    const effectiveCondo = selectedCondominioId || initialCondoFromUrlRef.current || undefined;
    const nextHash = syncBrowserHash(
      {
        view: activeView,
        condominioId: effectiveCondo,
        monthRef: sharedMonthRef,
      },
      viewChanged ? 'push' : 'replace'
    );
    lastSyncedHashRef.current = nextHash;
  }, [activeView, selectedCondominioId, sharedMonthRef, adminCheckLoaded, isAdmin]);

  // Escuta botão Voltar / Avançar do navegador e edição direta da URL hash
  useEffect(() => {
    const handleHashChange = () => {
      if (typeof window === 'undefined') return;
      if (window.location.hash && window.location.hash === lastSyncedHashRef.current) {
        return;
      }
      const parsed = readCurrentAppRoute();
      const targetView =
        adminCheckLoaded && !isAdmin && isAdminOnlyView(parsed.view)
          ? DEFAULT_APP_VIEW
          : parsed.view;

      isApplyingHashRef.current = true;
      lastSyncedHashRef.current = window.location.hash;
      lastSyncedViewRef.current = targetView;

      setActiveView((prev) => (prev === targetView ? prev : targetView));

      if (parsed.monthRef) {
        setSharedMonthRef((prev) =>
          prev.year === parsed.monthRef!.year && prev.month === parsed.monthRef!.month
            ? prev
            : parsed.monthRef!
        );
      }

      if (parsed.condominioId) {
        const list = condominiosRef.current;
        if (
          parsed.condominioId === '-1' ||
          list.some((c) => String(c.id) === String(parsed.condominioId))
        ) {
          setSelectedCondominioId((prev) =>
            prev === parsed.condominioId ? prev : parsed.condominioId!
          );
          if (parsed.condominioId !== '-1') {
            setLastSpecificCondominioId(parsed.condominioId);
          }
          sessionStorage.setItem('sl_active_condominio_id', parsed.condominioId);
        }
      }
    };

    window.addEventListener('hashchange', handleHashChange);
    return () => {
      window.removeEventListener('hashchange', handleHashChange);
    };
  }, [adminCheckLoaded, isAdmin]);

  // Carregar contagem leve de lembretes vencendo hoje / vencidos direto do Supabase
  useEffect(() => {
    if (!sessionUserId) {
      setUrgentLembretesCount(0);
      return;
    }
    let cancelled = false;
    const refreshUrgentCount = () => {
      fetchLembretesUrgentCount().then((count) => {
        if (!cancelled) setUrgentLembretesCount(count);
      });
    };
    refreshUrgentCount();
    const unsubscribe = subscribeLembretesRealtime(refreshUrgentCount);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [sessionUserId]);

  // Hidrata e escuta baixas cirúrgicas de despesas recorrentes em tempo real (multi-operador)
  useEffect(() => {
    if (!sessionUserId) return;
    let cancelled = false;
    void hydrateLaunchedRecurrentFromSupabase(true).then(() => {
      if (!cancelled) {
        setRecurrentBaixaVersion((v) => v + 1);
      }
    });
    const unsubscribe = subscribeLaunchedRecurrentRealtime(() => {
      if (!cancelled) {
        setRecurrentBaixaVersion((v) => v + 1);
      }
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [sessionUserId]);

  const [newExpenseMode, setNewExpenseMode] = useState<'single' | 'installment'>('single');

  const openNewExpenseModal = useCallback(
    (prefill: PrefillRecurrentData | null = null, mode: 'single' | 'installment' = 'single') => {
      setPrefillRecurrentData(prefill);
      setNewExpenseMode(mode);
      setIsNewExpenseModalOpen(true);
    },
    []
  );

  const closeNewExpenseModal = useCallback(() => {
    setIsNewExpenseModalOpen(false);
    setPrefillRecurrentData(null);
    setNewExpenseMode('single');
  }, []);

  const showSuccessToast = useCallback((message: string) => {
    setGlobalToast(message);
  }, []);

  useEffect(() => {
    if (!globalToast) return;
    const t = setTimeout(() => setGlobalToast(null), 4000);
    return () => clearTimeout(t);
  }, [globalToast]);

  // Clear stale cache on authenticated workspace initialization
  useEffect(() => {
    clearSuperlogicaCache();
  }, []);

  // Pré-carrega o catálogo global de fornecedores em segundo plano
  useEffect(() => {
    if (!sessionUserId) return;
    const timer = setTimeout(() => {
      if (sessionTokenRef.current) {
        fetchAllFavorecidosCatalog(sessionTokenRef.current).catch(() => {});
      }
    }, 2000);
    return () => clearTimeout(timer);
  }, [sessionUserId]);

  // Obtém sempre o token mais atualizado do Supabase (evitando chamadas com token expirado recém-restaurado)
  const getFreshAccessToken = useCallback(async (): Promise<string> => {
    try {
      const { data } = await supabase.auth.getSession();
      const fresh = data?.session?.access_token;
      if (fresh) {
        sessionTokenRef.current = fresh;
        return fresh;
      }
    } catch {
      // fallback para ref atual
    }
    return sessionTokenRef.current;
  }, []);

  // Load Condominiums (com tratamento claro de erro e recuperação após refresh de token)
  const loadCondominios = useCallback(
    async (force: boolean = false) => {
      const token = await getFreshAccessToken();
      if (!token) return;
      setLoadingCondominios(true);
      setCondominiosError(null);
      try {
        let res = await fetchCondominios(token, force);

        // Se falhou por token expirado, tenta 1 refresh explícito da sessão antes de exibir erro
        if (
          (!res.condominios || res.condominios.length === 0) &&
          res.error &&
          /401|UNAUTHORIZED|expirad|inv[aá]lid/i.test(res.error) &&
          !/UNAUTHORIZED_ASYMMETRIC_JWT/i.test(res.error)
        ) {
          try {
            const { data: refreshed } = await supabase.auth.refreshSession();
            const renewedToken = refreshed?.session?.access_token;
            if (renewedToken && renewedToken !== token) {
              sessionTokenRef.current = renewedToken;
              res = await fetchCondominios(renewedToken, true);
            }
          } catch {
            // mantém erro original
          }
        }

        if (res.condominios && res.condominios.length > 0) {
          const sortedCondominios = sortCondominiosByClientCode(res.condominios);
          setCondominios(sortedCondominios);
          setCondominiosError(null);

          const defaultCondo =
            sortedCondominios.find((c) => extractCondominioCode3(c) === '003') ||
            sortedCondominios[0];
          const defaultId = defaultCondo.id;

          const requestedUrlCondo = initialCondoFromUrlRef.current;
          initialCondoFromUrlRef.current = '';

          setSelectedCondominioId((prev) => {
            if (requestedUrlCondo) {
              if (
                requestedUrlCondo === '-1' ||
                sortedCondominios.some((c) => String(c.id) === String(requestedUrlCondo))
              ) {
                sessionStorage.setItem('sl_active_condominio_id', requestedUrlCondo);
                if (requestedUrlCondo !== '-1') {
                  setLastSpecificCondominioId(requestedUrlCondo);
                }
                return requestedUrlCondo;
              }
            }
            if (prev === '-1') {
              return prev;
            }
            const exists = sortedCondominios.some((c) => c.id === prev);
            if (exists) {
              setLastSpecificCondominioId(prev);
              return prev;
            }
            sessionStorage.setItem('sl_active_condominio_id', defaultId);
            setLastSpecificCondominioId(defaultId);
            return defaultId;
          });
          setLastSpecificCondominioId((prev) => {
            if (prev && sortedCondominios.some((c) => c.id === prev)) return prev;
            if (
              requestedUrlCondo &&
              requestedUrlCondo !== '-1' &&
              sortedCondominios.some((c) => String(c.id) === String(requestedUrlCondo))
            ) {
              return requestedUrlCondo;
            }
            return defaultId;
          });
        } else if (res.error) {
          setCondominiosError(res.error);
        } else {
          setCondominiosError('Nenhum condomínio ativo retornado pela API.');
        }
      } catch (err: any) {
        setCondominiosError(err?.message || 'Erro ao carregar condomínios.');
      } finally {
        setLoadingCondominios(false);
      }
    },
    [getFreshAccessToken]
  );

  // Carrega condomínios no login inicial e recupera automaticamente caso o token seja renovado enquanto a lista estiver vazia
  useEffect(() => {
    if (!sessionUserId || !sessionAccessToken) return;
    if (condominiosRef.current.length === 0) {
      void loadCondominios();
    }
  }, [sessionUserId, sessionAccessToken, loadCondominios]);

  // Load Despesas & Contas with race-condition protection, AbortController and option preservation
  const loadDespesasData = useCallback(
    async (options?: boolean | FetchDespesasOptions) => {
      const token = sessionTokenRef.current;
      if (!token || !selectedCondominioId) return;
      if (despesasAbortRef.current) {
        despesasAbortRef.current.abort();
      }
      const controller = new AbortController();
      despesasAbortRef.current = controller;
      const reqId = ++despesasReqIdRef.current;

      let resolvedOpts: FetchDespesasOptions;
      if (typeof options === 'boolean') {
        resolvedOpts = { ...(lastFetchOptionsRef.current || {}), forceRefresh: options };
      } else if (options && typeof options === 'object') {
        const {
          condominiosList: _c,
          onProgress: _p,
          onPartialData: _pd,
          signal: _s,
          ...persistableOpts
        } = options;
        lastFetchOptionsRef.current = { ...persistableOpts };
        resolvedOpts = { ...persistableOpts };
      } else {
        resolvedOpts = { ...(lastFetchOptionsRef.current || {}), forceRefresh: true };
      }

      const isAllMode = selectedCondominioId === '-1' || selectedCondominioId === '0';
      setLoadingDespesas(true);
      setLoadingDespesasProgress(
        isAllMode ? { done: 0, total: condominiosRef.current.length } : null
      );
      try {
        const res = await fetchDespesas(token, selectedCondominioId, {
          ...resolvedOpts,
          signal: controller.signal,
          condominiosList: isAllMode ? condominiosRef.current : undefined,
          onProgress: isAllMode
            ? (done, total) => {
                if (reqId === despesasReqIdRef.current) {
                  setLoadingDespesasProgress({ done, total });
                }
              }
            : undefined,
          onPartialData: isAllMode
            ? (partialDespesas) => {
                if (reqId === despesasReqIdRef.current && !controller.signal.aborted) {
                  setDespesas(partialDespesas);
                }
              }
            : undefined,
        });
        if (reqId === despesasReqIdRef.current && !controller.signal.aborted) {
          const loaded = res.despesas || [];
          setDespesas(loaded);
          if (loaded.length > 0) {
            ingestDespesasIntoComplementoIndex(loaded);
          }
        }
      } catch {
        // ignore
      } finally {
        if (reqId === despesasReqIdRef.current) {
          setLoadingDespesas(false);
          setLoadingDespesasProgress(null);
        }
      }
    },
    [sessionUserId, selectedCondominioId]
  );

  const loadContasData = useCallback(async () => {
    const token = sessionTokenRef.current;
    if (!token) return;
    const activeCondo = condominiosRef.current.find(
      (c) => String(c.id) === String(selectedCondominioId)
    );
    const condoPlanoId =
      String(
        activeCondo?.raw?.id_planoconta_plc ??
          activeCondo?.raw?.ID_PLANOCONTA_PLC ??
          activeCondo?.raw?.id_planodecontas_plc ??
          activeCondo?.raw?.ID_PLANODECONTAS_PLC ??
          '0'
      ).trim() || '0';
    try {
      const res = await fetchContasAnaliticas(token, condoPlanoId, selectedCondominioId, true);
      if (res.contas) {
        setContas(res.contas);
      } else {
        setContas([]);
      }
    } catch {
      setContas([]);
    }
  }, [sessionUserId, selectedCondominioId]);

  useEffect(() => {
    if (!sessionUserId || !selectedCondominioId) return;

    const condoChanged = prevCondominioIdRef.current !== selectedCondominioId;
    prevCondominioIdRef.current = selectedCondominioId;

    clearSuperlogicaCache();
    if (condoChanged) {
      setDespesas([]);
      setContas([]);
    }

    const activeOpts: FetchDespesasOptions = {
      ...(lastFetchOptionsRef.current || {}),
      forceRefresh: true,
      fetchAllPages: true,
      itensPorPagina: 50,
    };

    loadDespesasData(activeOpts);
    loadContasData();
  }, [sessionUserId, selectedCondominioId, loadDespesasData, loadContasData]);

  useEffect(() => {
    if (prevActiveViewRef.current === activeView) return;
    prevActiveViewRef.current = activeView;
    if (!sessionUserId || !selectedCondominioId) return;

    if (
      activeView === 'expenses_overview' ||
      activeView === 'list_all' ||
      activeView === 'list_avulsas' ||
      activeView === 'list_recorrentes'
    ) {
      loadDespesasData(true);
    } else if (activeView === 'pending_recurrent') {
      setPendingRecurrentSyncTick((t) => t + 1);
    }
  }, [activeView, sessionUserId, selectedCondominioId, loadDespesasData]);

  const handleExpenseUpdatedOptimistic = useCallback((updated: DespesaItem) => {
    setDespesas((prev) =>
      prev.map((item) => {
        const sameId =
          item.id === updated.id ||
          (item.idDespesa &&
            updated.idDespesa &&
            String(item.idDespesa) === String(updated.idDespesa) &&
            (!item.idParcela ||
              !updated.idParcela ||
              String(item.idParcela) === String(updated.idParcela)));
        return sameId ? { ...item, ...updated } : item;
      })
    );
  }, []);

  const handleSearchLive = useCallback(
    async (query: string) => {
      if (!session?.access_token || !query.trim()) return;
      setSearchingLive(true);
      try {
        const isNumeric = /^\d+$/.test(query.trim());
        const res = await fetchCondominios(session.access_token, {
          forceRefresh: true,
          search: query.trim(),
          id: isNumeric ? query.trim() : undefined,
        });

        if (res.condominios && res.condominios.length > 0) {
          setCondominios((prev) => {
            const map = new Map<string, CondominioItem>();
            prev.forEach((c) => map.set(c.id, c));
            res.condominios.forEach((c) => map.set(c.id, c));
            return sortCondominiosByClientCode(Array.from(map.values()));
          });
        }
      } catch {
        // handled silently
      } finally {
        setSearchingLive(false);
      }
    },
    [session?.access_token]
  );

  const handleAddCustomCondominio = useCallback((item: CondominioItem) => {
    setCondominios((prev) => {
      const map = new Map<string, CondominioItem>();
      map.set(item.id, item);
      prev.forEach((c) => {
        if (!map.has(c.id)) map.set(c.id, c);
      });
      return sortCondominiosByClientCode(Array.from(map.values()));
    });
  }, []);

  const handleSelectCondominio = (id: string, nextFetchOptions?: FetchDespesasOptions) => {
    if (nextFetchOptions) {
      lastFetchOptionsRef.current = {
        ...(lastFetchOptionsRef.current || {}),
        ...nextFetchOptions,
      };
    }
    if (id && id !== '-1' && id !== '0') {
      setLastSpecificCondominioId(id);
    }
    setSelectedCondominioId(id);
    setOfficialPendingRecurrentCount(null);
    sessionStorage.setItem('sl_active_condominio_id', id);
  };

  const handleLocalLogout = async () => {
    if (despesasAbortRef.current) {
      despesasAbortRef.current.abort();
      despesasAbortRef.current = null;
    }
    setIsSidebarOpen(false);
    setIsNewExpenseModalOpen(false);
    setIsFavorecidosModalOpen(false);
    setPrefillRecurrentData(null);
    setDespesas([]);
    setContas([]);
    setCondominios([]);
    setSelectedCondominioId('');
    setLastSpecificCondominioId('');
    setOfficialPendingRecurrentCount(null);
    sessionStorage.removeItem('sl_active_condominio_id');
    clearSuperlogicaCache();
    clearComplementoHistoryCache();
    await onLogout();
  };

  const activeCondominioObj = (condominios || []).find(
    (c) => String(c.id) === String(selectedCondominioId)
  );
  const activeCondominioNome =
    selectedCondominioId === '-1'
      ? 'Todos os Condomínios'
      : activeCondominioObj?.nome || `Condomínio #${selectedCondominioId}`;
  const lastSpecificCondominioObj =
    (condominios || []).find((c) => String(c.id) === String(lastSpecificCondominioId)) ||
    (condominios || [])[0] ||
    null;

  const safeDespesas = despesas || [];

  const currentCompetencia = getCompetenciaString(new Date());
  const recurrentAnalysis = analyzeRecurrentExpenses(
    safeDespesas,
    condominios,
    currentCompetencia,
    selectedCondominioId
  );
  const launchedBaixasMap = recurrentBaixaVersion >= 0 ? getLaunchedRecurrentMap() : {};
  const countPendingRecurrent =
    officialPendingRecurrentCount !== null
      ? officialPendingRecurrentCount
      : recurrentAnalysis.pendentes.filter(
          (p) => !isRecurrentOccurrenceLaunched(p, launchedBaixasMap)
        ).length;

  const isExpensesWorkspace =
    activeView === 'expenses_overview' ||
    activeView === 'list_all' ||
    activeView === 'list_avulsas' ||
    activeView === 'list_recorrentes' ||
    activeView === 'pending_recurrent';

  const handleExpenseCreated = (opts?: ExpenseCreatedCallbackOptions) => {
    let gaveSurgicalBaixa = false;
    if (opts?.launchedRecurrentKey && opts?.launchedCondominioId && opts?.launchedCompetencia) {
      markRecurrentOccurrenceLaunched({
        key: opts.launchedRecurrentKey,
        idCondominio: opts.launchedCondominioId,
        fornecedor: opts.launchedFornecedor || '',
        competencia: opts.launchedCompetencia,
        createdDespesaId: opts.createdDespesaId,
      });
      setRecurrentBaixaVersion((v) => v + 1);
      setOfficialPendingRecurrentCount((prev) => (prev !== null && prev > 0 ? prev - 1 : prev));
      gaveSurgicalBaixa = true;
    }

    setPrefillRecurrentData(null);
    clearSuperlogicaCache();
    loadDespesasData(true);

    if (!opts?.keepOpen) {
      showSuccessToast(
        gaveSurgicalBaixa
          ? 'Despesa lançada com sucesso e baixada da lista de não lançadas!'
          : 'Despesa cadastrada com sucesso na Superlógica!'
      );
    }
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-900 flex flex-col antialiased font-sans">
      {/* Sidebar Drawer Menu */}
      <SidebarDrawer
        isOpen={isSidebarOpen}
        onClose={() => setIsSidebarOpen(false)}
        activeView={activeView}
        onSelectView={(view) => {
          if (
            (view === 'admin_privado' ||
              view === 'test_condominios' ||
              view === 'debug_proxy') &&
            !isAdmin
          ) {
            return;
          }
          if (view === 'form') {
            if (activeView === 'debug_proxy' || activeView === 'test_condominios') {
              setActiveView('list_all');
            }
            openNewExpenseModal(null);
            return;
          }
          setActiveView(view);
        }}
        userEmail={session.user.email || 'Usuário'}
        isAdmin={isAdmin}
        onLogout={handleLocalLogout}
        condominios={condominios}
        selectedCondominioId={selectedCondominioId}
        onSelectCondominio={handleSelectCondominio}
        onOpenFavorecidos={() => setIsFavorecidosModalOpen(true)}
        urgentLembretesCount={urgentLembretesCount}
      />

      {/* Condominium Header with Menu Hamburger button on the top-left */}
      <CondominioHeader
        condominios={condominios}
        selectedId={selectedCondominioId}
        sessionToken={session.access_token}
        onSelect={handleSelectCondominio}
        onRefresh={() => loadCondominios(true)}
        onSearchLive={handleSearchLive}
        onAddCustom={handleAddCustomCondominio}
        onOpenApiTest={isAdmin ? () => setActiveView('test_condominios') : undefined}
        onOpenSidebar={() => setIsSidebarOpen(true)}
        loading={loadingCondominios}
        error={condominiosError}
        searchingLive={searchingLive}
      />

      {/* Abas superiores de navegação fluida: Geral | Despesas | Recorrentes a Lançar */}
      {isExpensesWorkspace && (
        <div className="bg-white border-b border-slate-200">
          <div
            role="tablist"
            aria-label="Visualização de despesas"
            className="max-w-[1480px] mx-auto px-4 sm:px-6 flex items-end gap-6"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeView === 'expenses_overview'}
              onClick={() => setActiveView('expenses_overview')}
              className={`py-3 text-xs sm:text-sm font-medium border-b-2 transition-colors cursor-pointer whitespace-nowrap -mb-px ${
                activeView === 'expenses_overview'
                  ? 'text-[#2563EB] font-semibold border-[#2563EB]'
                  : 'text-slate-600 border-transparent hover:text-slate-900'
              }`}
            >
              Geral
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={
                activeView === 'list_all' ||
                activeView === 'list_avulsas' ||
                activeView === 'list_recorrentes'
              }
              onClick={() => setActiveView('list_all')}
              className={`py-3 text-xs sm:text-sm font-medium border-b-2 transition-colors cursor-pointer whitespace-nowrap -mb-px ${
                activeView === 'list_all' ||
                activeView === 'list_avulsas' ||
                activeView === 'list_recorrentes'
                  ? 'text-[#2563EB] font-semibold border-[#2563EB]'
                  : 'text-slate-600 border-transparent hover:text-slate-900'
              }`}
            >
              Despesas
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeView === 'pending_recurrent'}
              onClick={() => setActiveView('pending_recurrent')}
              className={`py-3 text-xs sm:text-sm font-medium border-b-2 transition-colors cursor-pointer whitespace-nowrap inline-flex items-center gap-2 -mb-px ${
                activeView === 'pending_recurrent'
                  ? 'text-[#2563EB] font-semibold border-[#2563EB]'
                  : 'text-slate-600 border-transparent hover:text-slate-900'
              }`}
            >
              <span>Recorrentes a Lançar</span>
              {countPendingRecurrent > 0 && (
                <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-semibold tabular-nums bg-amber-100 text-amber-800">
                  {countPendingRecurrent}
                </span>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <main
        className={`flex-1 w-full mx-auto py-5 sm:py-6 ${
          activeView === 'pdf_launch' || activeView === 'relatorio_demonstrativo_acumulado'
            ? 'max-w-[1780px] px-3 sm:px-5'
            : 'max-w-[1480px] px-4 sm:px-6'
        }`}
      >
        <Suspense fallback={<ModuleLoadingFallback />}>
          {activeView === 'admin_privado' && isAdmin ? (
            <AdminPrivateView sessionToken={session.access_token} condominios={condominios} />
          ) : activeView === 'debug_proxy' && isAdmin ? (
            <DebugPanel />
          ) : activeView === 'test_condominios' && isAdmin ? (
            <CondominiosApiTestView
              onSelectCondominioForApp={(cond) => {
                handleAddCustomCondominio(cond);
                handleSelectCondominio(cond.id);
                setActiveView('list_all');
              }}
              onBackToApp={() => setActiveView('list_all')}
            />
          ) : activeView === 'daily_liquidation' ? (
            <DailyLiquidationView
              sessionToken={session.access_token}
              condominios={condominios}
              onDataMutated={(affectedCondos) => {
                if (
                  selectedCondominioId === '-1' ||
                  affectedCondos.includes(String(selectedCondominioId).trim())
                ) {
                  loadDespesasData(true);
                }
              }}
            />
          ) : activeView === 'recurrence_control' ? (
            <RecurrenceControlView
              sessionToken={session.access_token}
              condominios={condominios}
              selectedCondominioId={selectedCondominioId}
              activeMonthRef={sharedMonthRef}
              onChangeActiveMonthRef={setSharedMonthRef}
              onDataMutated={(affectedCondos) => {
                if (
                  selectedCondominioId === '-1' ||
                  affectedCondos.includes(String(selectedCondominioId).trim())
                ) {
                  loadDespesasData(true);
                }
              }}
            />
          ) : activeView === 'lembretes' ? (
            <LembretesView
              sessionToken={session.access_token}
              userEmail={session.user?.email || ''}
              condominios={condominios}
              contas={contas}
              selectedCondominioId={selectedCondominioId}
              activeMonthRef={sharedMonthRef}
              onChangeActiveMonthRef={setSharedMonthRef}
              onOpenCondominioRecorrentes={(condId) => {
                if (condId && condId !== selectedCondominioId) {
                  handleSelectCondominio(condId);
                }
                setActiveView('pending_recurrent');
              }}
              onUrgentCountChange={setUrgentLembretesCount}
            />
          ) : activeView === 'repositorio_notas' ? (
            <RepositorioNotasView
              condominios={condominios}
              selectedCondominioId={selectedCondominioId}
              onSelectCondominio={handleSelectCondominio}
              activeMonthRef={sharedMonthRef}
              onChangeActiveMonthRef={setSharedMonthRef}
              userEmail={session.user?.email || ''}
              onNotify={showSuccessToast}
            />
          ) : activeView === 'inscricoes_consumo' ? (
            <InscricoesConsumoView
              sessionToken={session.access_token}
              userEmail={session.user?.email || ''}
              condominios={condominios}
              contas={contas}
              selectedCondominioId={selectedCondominioId}
            />
          ) : activeView === 'whatsapp_reminders' ? (
            <WhatsAppRemindersView
              sessionToken={session.access_token}
              userEmail={session.user?.email || ''}
              condominios={condominios}
              contas={contas}
              despesas={despesas}
              selectedCondominioId={selectedCondominioId}
              onSelectCondominio={handleSelectCondominio}
              onNavigateToRecurrent={() => setActiveView('pending_recurrent')}
            />
          ) : activeView === 'relatorio_taxa_extra' ? (
            <TaxaExtraView
              key="relatorio_taxa_extra"
              sessionToken={session.access_token}
              condominios={condominios}
              activeCondominioId={selectedCondominioId}
            />
          ) : activeView === 'relatorio_fundo_reserva' ? (
            <FundoReservaView
              key="relatorio_fundo_reserva"
              sessionToken={session.access_token}
              condominios={condominios}
              activeCondominioId={selectedCondominioId}
            />
          ) : activeView === 'relatorio_saldos_atuais' ? (
            <SaldosAtuaisView
              key="relatorio_saldos_atuais"
              sessionToken={session.access_token}
              condominios={condominios}
              activeCondominioId={selectedCondominioId}
            />
          ) : activeView === 'relatorio_demonstrativo_acumulado' ? (
            <DemonstrativoAcumuladoView
              key="relatorio_demonstrativo_acumulado"
              sessionToken={session.access_token}
              condominios={condominios}
              activeCondominioId={selectedCondominioId}
            />
          ) : activeView === 'relatorios' ? (
            <RelatoriosView
              key="relatorios"
              mode="completo"
              sessionToken={session.access_token}
              condominios={condominios}
              activeCondominioId={selectedCondominioId}
            />
          ) : activeView === 'despesas_mes_atual' ? (
            <DespesasMesAtualView
              sessionToken={session.access_token}
              condominios={condominios}
              contas={contas}
              selectedCondominioId={selectedCondominioId}
            />
          ) : activeView === 'localizar_condominio' ? (
            <LocalizarCondominioView
              sessionToken={session.access_token}
              initialCondominios={condominios}
              selectedCondominioId={selectedCondominioId}
              onSelectCondominio={(condId) => {
                handleSelectCondominio(condId);
                setActiveView('list_all');
              }}
            />
          ) : activeView === 'form' ? (
            <ExpenseForm
              sessionToken={session.access_token}
              activeCondominioId={selectedCondominioId}
              activeCondominioNome={activeCondominioNome}
              contas={contas}
              condominios={condominios}
              despesas={despesas}
              onSelectCondominio={handleSelectCondominio}
              prefillData={prefillRecurrentData}
              onClearPrefill={() => setPrefillRecurrentData(null)}
              onExpenseCreated={handleExpenseCreated}
              onNavigateToList={() => setActiveView('list_all')}
              onNavigateToBatchImport={() => setActiveView('batch_import')}
            />
          ) : activeView === 'batch_import' ? (
            <BatchExpenseImport
              sessionToken={session.access_token}
              activeCondominioId={selectedCondominioId}
              activeCondominioNome={activeCondominioNome}
              condominios={condominios}
              contas={contas}
              onExpenseCreated={() => loadDespesasData(true)}
              onNavigateToList={() => setActiveView('list_all')}
            />
          ) : activeView === 'pdf_launch' ? (
            <PdfInvoiceLaunchView
              sessionToken={session.access_token}
              condominios={condominios}
              onExpenseCreated={(condoId) => {
                clearSuperlogicaCache();
                if (
                  selectedCondominioId === '-1' ||
                  String(selectedCondominioId) === String(condoId)
                ) {
                  loadDespesasData(true);
                }
              }}
            />
          ) : activeView === 'folha_pagamento' ? (
            <FolhaPagamentoView
              sessionToken={session.access_token}
              condominios={condominios}
              activeCondominioId={selectedCondominioId}
              onExpenseCreated={() => loadDespesasData(true)}
              onNavigateToList={() => setActiveView('list_all')}
            />
          ) : activeView === 'pending_recurrent' ? (
            <PendingRecurrentExpensesView
              despesas={despesas}
              condominios={condominios}
              contas={contas}
              selectedCondominioId={selectedCondominioId}
              sessionToken={session.access_token}
              onSelectCondominio={handleSelectCondominio}
              onRefresh={() => loadDespesasData(true)}
              onOpenNewExpense={() => openNewExpenseModal(null, 'single')}
              onOpenWhatsAppReminders={() => setActiveView('whatsapp_reminders')}
              loading={loadingDespesas}
              baixaVersion={recurrentBaixaVersion}
              refreshTrigger={pendingRecurrentSyncTick}
              activeMonthRef={sharedMonthRef}
              onChangeActiveMonthRef={setSharedMonthRef}
              sharedSearchTerm={sharedSearchTerm}
              onSharedSearchTermChange={setSharedSearchTerm}
              onPendingCountChange={setOfficialPendingRecurrentCount}
              onLaunchRecurrent={(prefill) => {
                if (prefill.idCondominio && prefill.idCondominio !== selectedCondominioId) {
                  handleSelectCondominio(prefill.idCondominio);
                }
                openNewExpenseModal(prefill);
              }}
            />
          ) : (
            <ExpenseListView
              workspaceSection={activeView === 'expenses_overview' ? 'geral' : 'despesas'}
              onOpenDespesasTab={() => setActiveView('list_all')}
              despesas={despesas}
              contas={contas}
              condominios={condominios}
              condominioNome={activeCondominioNome}
              condominioId={selectedCondominioId}
              lastSpecificCondominio={lastSpecificCondominioObj}
              onSelectCondominio={handleSelectCondominio}
              accessToken={session.access_token}
              onRefresh={(opts) => loadDespesasData(opts || true)}
              onNavigateToForm={() => openNewExpenseModal(null, 'single')}
              onOpenInstallmentForm={() => openNewExpenseModal(null, 'installment')}
              onDuplicateExpense={(prefill) => {
                if (
                  prefill.idCondominio &&
                  selectedCondominioId !== '-1' &&
                  prefill.idCondominio !== selectedCondominioId
                ) {
                  handleSelectCondominio(prefill.idCondominio);
                }
                openNewExpenseModal(prefill, 'single');
              }}
              onOpenBatchImport={() => setActiveView('batch_import')}
              onOpenPendingRecurrent={() => setActiveView('pending_recurrent')}
              countPendingRecurrent={countPendingRecurrent}
              loading={loadingDespesas}
              loadingProgress={loadingDespesasProgress}
              initialTab={
                activeView === 'list_recorrentes'
                  ? 'recorrentes'
                  : activeView === 'list_avulsas'
                    ? 'avulsas'
                    : 'todas'
              }
              onExpenseUpdatedOptimistic={handleExpenseUpdatedOptimistic}
              activeMonthRef={sharedMonthRef}
              onChangeActiveMonthRef={setSharedMonthRef}
              sharedSearchTerm={sharedSearchTerm}
              onSharedSearchTermChange={setSharedSearchTerm}
            />
          )}
        </Suspense>
      </main>

      {/* Notificação Global de Sucesso */}
      {globalToast && (
        <div className="fixed bottom-6 right-6 z-50 animate-in slide-in-from-bottom-4 fade-in duration-200">
          <div className="bg-white border border-emerald-200 shadow-xl rounded-xl px-4 py-3 flex items-center gap-3 text-sm text-emerald-950">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
            <span className="font-medium text-xs sm:text-sm">{globalToast}</span>
            <button
              type="button"
              onClick={() => setGlobalToast(null)}
              className="text-slate-400 hover:text-slate-700 p-1 rounded-lg hover:bg-slate-100 cursor-pointer"
              aria-label="Fechar aviso"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Modal Sobreposto de Nova Despesa */}
      {isNewExpenseModalOpen && (
        <Suspense fallback={null}>
          <NovaDespesaModal
            isOpen={isNewExpenseModalOpen}
            onClose={closeNewExpenseModal}
            mode={newExpenseMode}
            sessionToken={session.access_token}
            activeCondominioId={selectedCondominioId}
            activeCondominioNome={activeCondominioNome}
            contas={contas}
            condominios={condominios}
            despesas={despesas}
            onSelectCondominio={handleSelectCondominio}
            prefillData={prefillRecurrentData}
            onClearPrefill={() => setPrefillRecurrentData(null)}
            onExpenseCreated={handleExpenseCreated}
            onNavigateToBatchImport={() => setActiveView('batch_import')}
          />
        </Suspense>
      )}

      {/* Favorecidos Modal */}
      {isFavorecidosModalOpen && (
        <Suspense fallback={null}>
          <FavorecidosModal
            isOpen={isFavorecidosModalOpen}
            onClose={() => setIsFavorecidosModalOpen(false)}
            sessionToken={session.access_token}
            activeCondominioId={selectedCondominioId}
            activeCondominioNome={activeCondominioNome}
          />
        </Suspense>
      )}
    </div>
  );
}
