import React, { useState, useEffect, useCallback, useRef } from 'react';
import { supabase, clearAllSupabaseSessionStorage } from './lib/supabase';
import { SidebarDrawer } from './components/SidebarDrawer';
import { AppView } from './components/Navbar';
import { CondominioHeader } from './components/CondominioHeader';
import { AuthScreen } from './components/AuthScreen';
import { ExpenseForm } from './components/ExpenseForm';
import { BatchExpenseImport } from './components/BatchExpenseImport';
import { PdfInvoiceLaunchView } from './components/PdfInvoiceLaunchView';
import { FolhaPagamentoView } from './components/FolhaPagamentoView';
import { ExpenseListView } from './components/ExpenseListView';
import { PendingRecurrentExpensesView } from './components/PendingRecurrentExpensesView';
import { RecurrenceControlView } from './components/RecurrenceControlView';
import { DailyLiquidationView } from './components/DailyLiquidationView';
import { WhatsAppRemindersView } from './components/WhatsAppRemindersView';
import { RelatoriosView } from './components/RelatoriosView';
import { CondominiosApiTestView } from './components/CondominiosApiTestView';
import { DebugPanel } from './components/DebugPanel';
import { FavorecidosModal } from './components/FavorecidosModal';
import { NovaDespesaModal } from './components/NovaDespesaModal';
import { CheckCircle2, X } from 'lucide-react';
import {
  fetchCondominios,
  fetchDespesas,
  fetchContasAnaliticas,
  fetchAllFavorecidosCatalog,
  clearSuperlogicaCache,
  FetchDespesasOptions
} from './lib/superlogica';
import {
  CondominioItem,
  DespesaItem,
  ContaAnalitica,
  PrefillRecurrentData,
  ExpenseCreatedCallbackOptions
} from './types';
import {
  analyzeRecurrentExpenses,
  getCompetenciaString,
  markRecurrentOccurrenceLaunched,
  getLaunchedRecurrentMap,
  isRecurrentOccurrenceLaunched
} from './lib/recurrentExpensesService';

export default function App() {
  const [session, setSession] = useState<any>(null);
  const [authLoading, setAuthLoading] = useState<boolean>(true);

  // Sidebar Drawer state
  const [isSidebarOpen, setIsSidebarOpen] = useState<boolean>(false);
  const [isFavorecidosModalOpen, setIsFavorecidosModalOpen] = useState<boolean>(false);

  // Active View — entra direto na listagem de despesas (estilo Superlógica Condor)
  const [activeView, setActiveView] = useState<AppView>('list_all');
  const [isNewExpenseModalOpen, setIsNewExpenseModalOpen] = useState<boolean>(false);
  const [globalToast, setGlobalToast] = useState<string | null>(null);

  // Condominiums & Active Selection
  const [condominios, setCondominios] = useState<CondominioItem[]>([]);
  const [selectedCondominioId, setSelectedCondominioId] = useState<string>(() => {
    return sessionStorage.getItem('sl_active_condominio_id') || '-1';
  });
  // Condomínio específico lembrado para alternar entre "Condomínio Atual" e "Todos os Condomínios" no modal de filtros
  const [lastSpecificCondominioId, setLastSpecificCondominioId] = useState<string>(() => {
    const stored = sessionStorage.getItem('sl_active_condominio_id') || '';
    return stored && stored !== '-1' && stored !== '0' ? stored : '';
  });
  const [loadingCondominios, setLoadingCondominios] = useState<boolean>(false);
  const [searchingLive, setSearchingLive] = useState<boolean>(false);

  // Expenses & Analytical Accounts for Active Condominium
  const [despesas, setDespesas] = useState<DespesaItem[]>([]);
  const [contas, setContas] = useState<ContaAnalitica[]>([]);
  const [loadingDespesas, setLoadingDespesas] = useState<boolean>(false);
  const [loadingDespesasProgress, setLoadingDespesasProgress] = useState<{ done: number; total: number } | null>(null);

  // Recurrent Expense Prefill State & Surgical Baixa Version
  const [prefillRecurrentData, setPrefillRecurrentData] = useState<PrefillRecurrentData | null>(null);
  const [recurrentBaixaVersion, setRecurrentBaixaVersion] = useState<number>(0);
  const [pendingRecurrentSyncTick, setPendingRecurrentSyncTick] = useState<number>(0);

  // Mês de referência compartilhado entre Geral, Despesas e Recorrentes a Lançar
  const [sharedMonthRef, setSharedMonthRef] = useState<{ year: number; month: number }>(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });
  const [officialPendingRecurrentCount, setOfficialPendingRecurrentCount] = useState<number | null>(null);

  // Refs para sincronização sem race conditions (inicializa no mês atual)
  const despesasReqIdRef = useRef<number>(0);
  const despesasAbortRef = useRef<AbortController | null>(null);
  const condominiosRef = useRef<CondominioItem[]>(condominios);
  condominiosRef.current = condominios;
  const lastFetchOptionsRef = useRef<FetchDespesasOptions | undefined>((() => {
    const now = new Date();
    const firstDay = new Date(now.getFullYear(), now.getMonth(), 1);
    const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    const fmt = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return {
      dtInicio: fmt(firstDay),
      dtFim: fmt(lastDay),
      comStatus: 'todas',
      filtrarpor: 'vencimento',
      fetchAllPages: true,
      itensPorPagina: 50,
    };
  })());
  const prevCondominioIdRef = useRef<string>(selectedCondominioId);
  const prevActiveViewRef = useRef<AppView>(activeView);
  const sessionTokenRef = useRef<string>(session?.access_token || '');
  sessionTokenRef.current = session?.access_token || '';
  const sessionUserId = session?.user?.id || '';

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

  // Clear stale cache on app initialization
  useEffect(() => {
    clearSuperlogicaCache();
  }, []);

  // Pré-carrega o catálogo global de fornecedores em segundo plano (sem travar a carga inicial)
  // para que a busca por CNPJ/CPF parcial seja instantânea já nos primeiros dígitos.
  useEffect(() => {
    if (!sessionUserId) return;
    const timer = setTimeout(() => {
      fetchAllFavorecidosCatalog(sessionTokenRef.current).catch(() => {});
    }, 2000);
    return () => clearTimeout(timer);
  }, [sessionUserId]);

  // Supabase Auth listener (exige sessão autenticada real na sessão atual do navegador)
  useEffect(() => {
    let isMounted = true;
    const initAuth = async () => {
      try {
        const timeoutPromise = new Promise<{ data: { session: any } }>((_, reject) =>
          setTimeout(() => reject(new Error('timeout')), 3000)
        );
        const sessionPromise = supabase.auth.getSession();
        const res = await Promise.race([sessionPromise, timeoutPromise]);
        if (isMounted) {
          setSession(res?.data?.session ?? null);
        }
      } catch {
        if (isMounted) {
          setSession(null);
        }
      } finally {
        if (isMounted) {
          setAuthLoading(false);
        }
      }
    };

    initAuth();

    const { data: authListener } = supabase.auth.onAuthStateChange((_event, userSession) => {
      if (!isMounted) return;
      setSession((prev: any) => {
        if (!userSession) return null;
        if (
          prev?.access_token === userSession?.access_token &&
          prev?.user?.id === userSession?.user?.id
        ) {
          return prev;
        }
        return userSession;
      });
      setAuthLoading(false);
    });

    return () => {
      isMounted = false;
      authListener?.subscription?.unsubscribe();
    };
  }, []);

  // Load Condominiums
  const loadCondominios = useCallback(async (force: boolean = false) => {
    const token = sessionTokenRef.current;
    if (!token) return;
    setLoadingCondominios(true);
    try {
      const res = await fetchCondominios(token, force);
      if (res.condominios && res.condominios.length > 0) {
        setCondominios(res.condominios);
        // Default to first condominium if none or invalid is selected
        setSelectedCondominioId((prev) => {
          if (prev === '-1' && sessionStorage.getItem('sl_active_condominio_id') === '-1') {
            return prev;
          }
          const exists = res.condominios.some((c) => c.id === prev);
          if (exists) {
            setLastSpecificCondominioId(prev);
            return prev;
          }
          const firstId = res.condominios[0].id;
          sessionStorage.setItem('sl_active_condominio_id', firstId);
          setLastSpecificCondominioId(firstId);
          return firstId;
        });
        setLastSpecificCondominioId((prev) => {
          if (prev && res.condominios.some((c) => c.id === prev)) return prev;
          return res.condominios[0].id;
        });
      }
    } catch {
      // keep existing state
    } finally {
      setLoadingCondominios(false);
    }
  }, [sessionUserId]);

  useEffect(() => {
    if (sessionUserId) {
      loadCondominios();
    }
  }, [sessionUserId, loadCondominios]);

  // Load Despesas & Contas with race-condition protection, AbortController and option preservation
  const loadDespesasData = useCallback(async (options?: boolean | FetchDespesasOptions) => {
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
      const { condominiosList: _c, onProgress: _p, signal: _s, ...persistableOpts } = options;
      lastFetchOptionsRef.current = { ...persistableOpts };
      resolvedOpts = { ...persistableOpts };
    } else {
      resolvedOpts = { ...(lastFetchOptionsRef.current || {}), forceRefresh: true };
    }

    const isAllMode = selectedCondominioId === '-1' || selectedCondominioId === '0';
    setLoadingDespesas(true);
    setLoadingDespesasProgress(isAllMode ? { done: 0, total: condominiosRef.current.length } : null);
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
      });
      // Ignora respostas antigas caso uma sincronização mais recente já tenha sido iniciada
      if (reqId === despesasReqIdRef.current && !controller.signal.aborted) {
        setDespesas(res.despesas || []);
      }
    } catch {
      // ignore
    } finally {
      if (reqId === despesasReqIdRef.current) {
        setLoadingDespesas(false);
        setLoadingDespesasProgress(null);
      }
    }
  }, [sessionUserId, selectedCondominioId]);

  const loadContasData = useCallback(async () => {
    const token = sessionTokenRef.current;
    if (!token) return;
    const activeCondo = condominiosRef.current.find(
      (c) => String(c.id) === String(selectedCondominioId)
    );
    const condoPlanoId = String(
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

  // Sincronização dinâmica imediata ao trocar de condomínio:
  // limpa cache e lista do condomínio anterior (mostrando loading), mantém os filtros de período/status ativos
  // da tela de despesas e dispara uma única busca limpa para o novo condomínio.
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

  // Sincronização automática por evento ao navegar entre páginas e abas (sem temporizadores)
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

  // Atualização otimista imediata na listagem após edição no modal (ex: tipo de recorrência)
  const handleExpenseUpdatedOptimistic = useCallback((updated: DespesaItem) => {
    setDespesas((prev) =>
      prev.map((item) => {
        const sameId =
          item.id === updated.id ||
          (item.idDespesa && updated.idDespesa && String(item.idDespesa) === String(updated.idDespesa) &&
            (!item.idParcela || !updated.idParcela || String(item.idParcela) === String(updated.idParcela)));
        return sameId ? { ...item, ...updated } : item;
      })
    );
  }, []);

  // Search Condominiums Live in Superlógica API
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
            // Add existing
            prev.forEach((c) => map.set(c.id, c));
            // Add or overwrite with fresh search results
            res.condominios.forEach((c) => map.set(c.id, c));
            return Array.from(map.values());
          });
        }
      } catch (err) {
        console.error('Erro ao buscar condomínios na Superlógica:', err);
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
      return Array.from(map.values());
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

  const handleLogout = async () => {
    const currentEmail = session?.user?.email;
    if (currentEmail) {
      try {
        localStorage.setItem('superlogica_saved_email', currentEmail);
      } catch {}
    }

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
    setOfficialPendingRecurrentCount(null);
    clearSuperlogicaCache();
    setSession(null);

    try {
      await supabase.auth.signOut();
    } catch {
      try {
        await supabase.auth.signOut({ scope: 'local' });
      } catch {}
    } finally {
      clearAllSupabaseSessionStorage();
    }
  };

  if (authLoading) {
    return (
      <div className="min-h-screen bg-slate-900 flex items-center justify-center">
        <div className="text-center space-y-3">
          <div className="w-8 h-8 border-2 border-blue-500/30 border-t-blue-500 rounded-full animate-spin mx-auto" />
          <p className="text-xs text-slate-400 font-medium">Carregando aplicação...</p>
        </div>
      </div>
    );
  }

  // Não autenticado: exige login com senha na tela de autenticação
  if (!session) {
    return (
      <AuthScreen
        onLoginSuccess={(userSession) => {
          if (userSession) {
            setSession(userSession);
          }
        }}
      />
    );
  }

  const activeCondominioObj = (condominios || []).find((c) => String(c.id) === String(selectedCondominioId));
  const activeCondominioNome =
    selectedCondominioId === '-1'
      ? 'Todos os Condomínios'
      : activeCondominioObj?.nome || `Condomínio #${selectedCondominioId}`;
  const lastSpecificCondominioObj =
    (condominios || []).find((c) => String(c.id) === String(lastSpecificCondominioId)) ||
    (condominios || [])[0] ||
    null;

  const safeDespesas = despesas || [];
  const countTotal = safeDespesas.length;
  const countAvulsas = safeDespesas.filter(
    (d) => d && (d.recorrente === 'avulsa' || d.recorrente === 'extraordinaria')
  ).length;
  const countRecorrentes = safeDespesas.filter(
    (d) => d && d.recorrente && (d.recorrente.startsWith('recorrente') || d.recorrente === 'sindico')
  ).length;

  // Análise de Despesas Recorrentes Pendentes para a competência atual
  const currentCompetencia = getCompetenciaString(new Date());
  const recurrentAnalysis = analyzeRecurrentExpenses(
    safeDespesas,
    condominios,
    currentCompetencia,
    selectedCondominioId
  );
  // Recalcula mapa de baixas quando recurrentBaixaVersion muda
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
        onLogout={handleLogout}
        condominios={condominios}
        selectedCondominioId={selectedCondominioId}
        onSelectCondominio={handleSelectCondominio}
        onOpenFavorecidos={() => setIsFavorecidosModalOpen(true)}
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
        onOpenApiTest={() => setActiveView('test_condominios')}
        onOpenSidebar={() => setIsSidebarOpen(true)}
        loading={loadingCondominios}
        searchingLive={searchingLive}
      />

      {/* Abas superiores de navegação fluida: Geral | Despesas | Recorrentes a Lançar */}
      {isExpensesWorkspace && (
        <div className="bg-slate-100/80 border-b border-slate-200">
          <div
            role="tablist"
            aria-label="Visualização de despesas"
            className="max-w-7xl mx-auto px-4 sm:px-6 pt-2 flex items-end gap-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeView === 'expenses_overview'}
              onClick={() => setActiveView('expenses_overview')}
              className={`px-4 py-2 text-xs sm:text-sm font-medium rounded-t-xl border-x border-t transition-colors cursor-pointer whitespace-nowrap relative ${
                activeView === 'expenses_overview'
                  ? 'bg-white text-slate-900 font-semibold border-slate-200 -mb-px pb-[9px] after:content-[""] after:absolute after:bottom-0 after:left-3 after:right-3 after:h-[2px] after:bg-blue-600 after:rounded-full'
                  : 'bg-transparent text-slate-600 border-transparent hover:bg-white/70 hover:text-slate-900'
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
              className={`px-4 py-2 text-xs sm:text-sm font-medium rounded-t-xl border-x border-t transition-colors cursor-pointer whitespace-nowrap relative ${
                activeView === 'list_all' ||
                activeView === 'list_avulsas' ||
                activeView === 'list_recorrentes'
                  ? 'bg-white text-slate-900 font-semibold border-slate-200 -mb-px pb-[9px] after:content-[""] after:absolute after:bottom-0 after:left-3 after:right-3 after:h-[2px] after:bg-blue-600 after:rounded-full'
                  : 'bg-transparent text-slate-600 border-transparent hover:bg-white/70 hover:text-slate-900'
              }`}
            >
              Despesas
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeView === 'pending_recurrent'}
              onClick={() => setActiveView('pending_recurrent')}
              className={`px-4 py-2 text-xs sm:text-sm font-medium rounded-t-xl border-x border-t transition-colors cursor-pointer whitespace-nowrap inline-flex items-center gap-2 relative ${
                activeView === 'pending_recurrent'
                  ? 'bg-white text-slate-900 font-semibold border-slate-200 -mb-px pb-[9px] after:content-[""] after:absolute after:bottom-0 after:left-3 after:right-3 after:h-[2px] after:bg-blue-600 after:rounded-full'
                  : 'bg-transparent text-slate-600 border-transparent hover:bg-white/70 hover:text-slate-900'
              }`}
            >
              <span>Recorrentes a Lançar</span>
              <span
                className={`inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-semibold tabular-nums ${
                  countPendingRecurrent > 0
                    ? 'bg-amber-400 text-amber-950'
                    : 'bg-amber-100 text-amber-800 border border-amber-200'
                }`}
              >
                {countPendingRecurrent}
              </span>
            </button>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <main
        className={`flex-1 w-full mx-auto px-4 sm:px-6 py-5 sm:py-6 ${
          activeView === 'pdf_launch' ? 'max-w-[1560px]' : 'max-w-7xl'
        }`}
      >
        {activeView === 'debug_proxy' ? (
          <DebugPanel />
        ) : activeView === 'test_condominios' ? (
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
        ) : activeView === 'whatsapp_reminders' ? (
          <WhatsAppRemindersView
            sessionToken={session.access_token}
            condominios={condominios}
            contas={contas}
            despesas={despesas}
            selectedCondominioId={selectedCondominioId}
            onSelectCondominio={handleSelectCondominio}
            onNavigateToRecurrent={() => setActiveView('pending_recurrent')}
          />
        ) : activeView === 'relatorios' ? (
          <RelatoriosView
            sessionToken={session.access_token}
            condominios={condominios}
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
        ) : (
          <>
            <div className={activeView === 'pending_recurrent' ? 'hidden' : ''}>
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
                onOpenBatchImport={() => setActiveView('batch_import')}
                onOpenPendingRecurrent={() => setActiveView('pending_recurrent')}
                countPendingRecurrent={countPendingRecurrent}
                loading={loadingDespesas}
                loadingProgress={loadingDespesasProgress}
                initialTab={activeView === 'list_recorrentes' ? 'recorrentes' : activeView === 'list_avulsas' ? 'avulsas' : 'todas'}
                onExpenseUpdatedOptimistic={handleExpenseUpdatedOptimistic}
                activeMonthRef={sharedMonthRef}
                onChangeActiveMonthRef={setSharedMonthRef}
              />
            </div>

            <div className={activeView === 'pending_recurrent' ? '' : 'hidden'}>
              <PendingRecurrentExpensesView
                despesas={despesas}
                condominios={condominios}
                contas={contas}
                selectedCondominioId={selectedCondominioId}
                sessionToken={session.access_token}
                onSelectCondominio={handleSelectCondominio}
                onRefresh={() => loadDespesasData(true)}
                onOpenWhatsAppReminders={() => setActiveView('whatsapp_reminders')}
                loading={loadingDespesas}
                baixaVersion={recurrentBaixaVersion}
                refreshTrigger={pendingRecurrentSyncTick}
                activeMonthRef={sharedMonthRef}
                onChangeActiveMonthRef={setSharedMonthRef}
                onPendingCountChange={setOfficialPendingRecurrentCount}
                onLaunchRecurrent={(prefill) => {
                  if (prefill.idCondominio && prefill.idCondominio !== selectedCondominioId) {
                    handleSelectCondominio(prefill.idCondominio);
                  }
                  openNewExpenseModal(prefill);
                }}
              />
            </div>
          </>
        )}
      </main>

      {/* Notificação Global de Sucesso ao fechar Modal de Nova Despesa */}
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

      {/* Modal Sobreposto de Nova Despesa (estilo Superlógica Condor) */}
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

      {/* Favorecidos Modal */}
      <FavorecidosModal
        isOpen={isFavorecidosModalOpen}
        onClose={() => setIsFavorecidosModalOpen(false)}
        sessionToken={session.access_token}
        activeCondominioId={selectedCondominioId}
        activeCondominioNome={activeCondominioNome}
      />
    </div>
  );
}
