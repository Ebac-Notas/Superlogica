import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import {
  Landmark,
  FileDown,
  RefreshCw,
  Search,
  Loader2,
  X,
  AlertCircle,
  Building2,
  ArrowLeft,
  ChevronRight,
  LayoutGrid,
  List,
  Users,
  Save,
  Check,
  Shield,
  BarChart3,
} from 'lucide-react';
import { CondominioItem } from '../types';
import {
  CondominioContasBancariasReportItem,
  fetchContasBancariasAtivasPorCondominio,
  exportContasBancariasAtivasPdf,
} from '../lib/contasBancariasReportService';
import {
  AdminUserItem,
  UserRole,
  fetchAdminUsersList,
  updateAdminUserProfile,
} from '../lib/userProfileService';
import { AdminStatisticsDataset } from '../lib/adminStatisticsService';
import { AdminStatisticsView } from './AdminStatisticsView';
import { isTestCondominio888, normalizeSearchText } from '../lib/stringUtils';

interface AdminPrivateViewProps {
  sessionToken: string;
  condominios: CondominioItem[];
}

type AdminToolId = 'estatisticas' | 'contas_bancarias' | 'usuarios';
type HubLayoutMode = 'grid' | 'list';

interface AdminToolItem {
  id: AdminToolId;
  title: string;
  category: string;
  description: string;
  outputLabel: string;
  icon: React.ReactNode;
}

const HUB_LAYOUT_STORAGE_KEY = 'admin_hub_layout_v1';

export const AdminPrivateView: React.FC<AdminPrivateViewProps> = ({
  sessionToken,
  condominios,
}) => {
  const [activeTool, setActiveTool] = useState<AdminToolId | null>(null);
  const [hubLayout, setHubLayout] = useState<HubLayoutMode>(() => {
    try {
      const saved = localStorage.getItem(HUB_LAYOUT_STORAGE_KEY);
      return saved === 'list' ? 'list' : 'grid';
    } catch {
      return 'grid';
    }
  });

  // Estado preservado da ferramenta Contas Bancárias Ativas ao alternar entre Hub e ferramenta
  const [items, setItems] = useState<CondominioContasBancariasReportItem[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [progress, setProgress] = useState<{ done: number; total: number; current?: string } | null>(
    null
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [includeEmpty, setIncludeEmpty] = useState<boolean>(false);

  // Estado da ferramenta Manutenção de Usuários
  const [usersList, setUsersList] = useState<AdminUserItem[]>([]);
  const [currentUserId, setCurrentUserId] = useState<string | undefined>(undefined);
  const [usersLoading, setUsersLoading] = useState<boolean>(false);
  const [usersLoadedOnce, setUsersLoadedOnce] = useState<boolean>(false);
  const [usersError, setUsersError] = useState<string | null>(null);
  const [usersSearch, setUsersSearch] = useState<string>('');
  const [userDrafts, setUserDrafts] = useState<Record<string, { nome: string; role: UserRole }>>({});
  const [savingUserId, setSavingUserId] = useState<string | null>(null);
  const [savedUserId, setSavedUserId] = useState<string | null>(null);
  const [saveUserError, setSaveUserError] = useState<string | null>(null);

  // Cache em sessão da ferramenta Estatísticas do Sistema
  const [statsDataset, setStatsDataset] = useState<AdminStatisticsDataset | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const officialCondosCount = useMemo(
    () =>
      (condominios || []).filter((c) => c && c.id && c.id !== '-1' && !isTestCondominio888(c))
        .length,
    [condominios]
  );

  const handleChangeHubLayout = (mode: HubLayoutMode) => {
    setHubLayout(mode);
    try {
      localStorage.setItem(HUB_LAYOUT_STORAGE_KEY, mode);
    } catch {
      // ignora erro de armazenamento local
    }
  };

  // Cancelar consultas pendentes ao desmontar a view
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const handleLoadReport = useCallback(async () => {
    if (!sessionToken) return;
    abortRef.current?.abort();

    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setErrorMsg(null);
    setProgress({ done: 0, total: officialCondosCount });

    try {
      const result = await fetchContasBancariasAtivasPorCondominio(sessionToken, condominios, {
        signal: controller.signal,
        concurrency: 3,
        onProgress: (done, total, current) => {
          setProgress({ done, total, current });
        },
        onPartialData: (partial) => {
          setItems(partial);
        },
      });

      if (!controller.signal.aborted) {
        setItems(result);
        setLastUpdatedAt(new Date());
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        setErrorMsg(err?.message || 'Não foi possível consultar as contas bancárias.');
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setLoading(false);
    }
  }, [sessionToken, condominios, officialCondosCount]);

  const handleCancelLoad = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(false);
  }, []);

  const filteredItems = useMemo(() => {
    const base = items.filter((item) => (includeEmpty ? true : item.totalContasAtivas > 0));
    const q = normalizeSearchText(searchTerm);
    if (!q) return base;

    return base.filter((item) => {
      if (normalizeSearchText(item.nome).includes(q)) return true;
      if (item.codigo && normalizeSearchText(item.codigo).includes(q)) return true;
      return item.agencias.some(
        (ag) =>
          normalizeSearchText(ag.agencia).includes(q) ||
          ag.contas.some((c) => normalizeSearchText(c).includes(q))
      );
    });
  }, [items, includeEmpty, searchTerm]);

  const stats = useMemo(() => {
    const withAccounts = items.filter((i) => i.totalContasAtivas > 0);
    const totalContas = items.reduce((sum, i) => sum + i.totalContasAtivas, 0);
    const errorCount = items.filter((i) => Boolean(i.error)).length;
    return {
      condosComConta: withAccounts.length,
      totalCondosConsultados: items.length,
      totalContas,
      errorCount,
    };
  }, [items]);

  const handleExportPdf = () => {
    exportContasBancariasAtivasPdf(filteredItems, {
      includeEmptyCondominios: includeEmpty,
      generatedAt: lastUpdatedAt || new Date(),
    });
  };

  const handleLoadUsers = useCallback(async () => {
    setUsersLoading(true);
    setUsersError(null);
    setSaveUserError(null);
    const res = await fetchAdminUsersList();
    setUsersLoading(false);
    setUsersLoadedOnce(true);
    if (res.currentUserId) {
      setCurrentUserId(res.currentUserId);
    }
    if (res.error) {
      setUsersError(res.error);
      return;
    }
    setUsersList(res.users);
    const nextDrafts: Record<string, { nome: string; role: UserRole }> = {};
    for (const u of res.users) {
      nextDrafts[u.user_id] = {
        nome: u.nome || '',
        role: u.role,
      };
    }
    setUserDrafts(nextDrafts);
  }, []);

  useEffect(() => {
    if (activeTool === 'usuarios' && !usersLoadedOnce && !usersLoading) {
      void handleLoadUsers();
    }
  }, [activeTool, usersLoadedOnce, usersLoading, handleLoadUsers]);

  const handleSaveUser = useCallback(
    async (user: AdminUserItem) => {
      const draft = userDrafts[user.user_id] ?? { nome: user.nome || '', role: user.role };
      const cleanNome = draft.nome.trim();
      const isSelf = Boolean(currentUserId && currentUserId === user.user_id);
      const roleToSend: UserRole | undefined = isSelf ? undefined : draft.role;

      setSavingUserId(user.user_id);
      setSaveUserError(null);

      const res = await updateAdminUserProfile({
        userId: user.user_id,
        nome: cleanNome,
        role: roleToSend,
      });

      setSavingUserId(null);

      if (!res.ok) {
        setSaveUserError(res.error || 'Não foi possível salvar o usuário.');
        return;
      }

      const appliedRole = roleToSend ?? user.role;
      setUsersList((prev) =>
        prev.map((u) =>
          u.user_id === user.user_id
            ? { ...u, nome: cleanNome || null, role: appliedRole }
            : u
        )
      );
      setUserDrafts((prev) => ({
        ...prev,
        [user.user_id]: { nome: cleanNome, role: appliedRole },
      }));
      setSavedUserId(user.user_id);
      setTimeout(() => {
        setSavedUserId((curr) => (curr === user.user_id ? null : curr));
      }, 2200);
    },
    [userDrafts, currentUserId]
  );

  const filteredUsers = useMemo(() => {
    const q = normalizeSearchText(usersSearch);
    if (!q) return usersList;
    return usersList.filter(
      (u) =>
        normalizeSearchText(u.email).includes(q) ||
        normalizeSearchText(u.nome || '').includes(q) ||
        normalizeSearchText(u.role).includes(q)
    );
  }, [usersList, usersSearch]);

  const usersStats = useMemo(() => {
    const total = usersList.length;
    const semNome = usersList.filter((u) => !u.nome || !u.nome.trim()).length;
    const admins = usersList.filter((u) => u.role === 'admin').length;
    return { total, semNome, admins };
  }, [usersList]);

  const formatDateTimePtBr = (iso: string | null) => {
    if (!iso) return 'Nunca acessou';
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return '—';
    return dt.toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const tools: AdminToolItem[] = useMemo(
    () => [
      {
        id: 'estatisticas',
        title: 'Estatísticas do Sistema',
        category: 'Indicadores',
        description:
          'Gráficos de lançamentos por operador, ritmo operacional, condomínios mais movimentados, repositório de notas, lembretes, aprendizado de PDF e acessos.',
        outputLabel: statsDataset
          ? `${statsDataset.launches.length.toLocaleString('pt-BR')} lançamentos · ${statsDataset.notas.length.toLocaleString('pt-BR')} notas`
          : 'Gráficos e indicadores',
        icon: <BarChart3 className="w-5 h-5" />,
      },
      {
        id: 'usuarios',
        title: 'Manutenção de Usuários',
        category: 'Administração',
        description:
          'Defina o nome de exibição e o perfil de acesso dos usuários do sistema (usado para identificar quem cadastrou cada despesa).',
        outputLabel:
          usersList.length > 0
            ? `${usersStats.total} usuário${usersStats.total === 1 ? '' : 's'}${
                usersStats.semNome > 0 ? ` · ${usersStats.semNome} sem nome` : ''
              }`
            : 'Nomes e perfis',
        icon: <Users className="w-5 h-5" />,
      },
      {
        id: 'contas_bancarias',
        title: 'Contas Bancárias Ativas',
        category: 'Relatórios',
        description:
          'Lista agência e conta ativa por condomínio (sem saldos), agrupando múltiplas contas da mesma agência e gerando PDF.',
        outputLabel:
          items.length > 0
            ? `${stats.totalContas} contas em ${stats.condosComConta} condomínios`
            : 'Consulta ao vivo + PDF',
        icon: <Landmark className="w-5 h-5" />,
      },
    ],
    [
      statsDataset,
      items.length,
      stats.totalContas,
      stats.condosComConta,
      usersList.length,
      usersStats.total,
      usersStats.semNome,
    ]
  );

  const progressPercent =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.done / progress.total) * 100))
      : 0;

  // =========================================================================
  // HUB PRINCIPAL DA ÁREA RESTRITA
  // =========================================================================
  if (activeTool === null) {
    return (
      <div className="space-y-6">
        {/* Cabeçalho limpo do Hub */}
        <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 pb-4 border-b border-slate-200">
          <div>
            <h1 className="text-xl font-bold text-slate-900 tracking-tight">Área Restrita</h1>
            <p className="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span>Hub exclusivo</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {tools.length} {tools.length === 1 ? 'ferramenta' : 'ferramentas'}
              </span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{officialCondosCount} condomínios na base</span>
            </p>
          </div>

          {/* Seletor de visualização: Ícones ou Lista */}
          <div
            className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start sm:self-auto"
            role="group"
            aria-label="Modo de visualização do hub"
          >
            <button
              type="button"
              onClick={() => handleChangeHubLayout('grid')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                hubLayout === 'grid'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              <span>Ícones</span>
            </button>
            <button
              type="button"
              onClick={() => handleChangeHubLayout('list')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                hubLayout === 'list'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <List className="w-3.5 h-3.5" />
              <span>Lista</span>
            </button>
          </div>
        </div>

        {/* Grade de ícones ou Lista organizada */}
        {hubLayout === 'grid' ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {tools.map((tool) => (
              <button
                key={tool.id}
                type="button"
                onClick={() => setActiveTool(tool.id)}
                className="group text-left bg-white border border-slate-200 hover:border-slate-300 rounded-xl p-5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="w-11 h-11 rounded-xl bg-slate-900 text-white flex items-center justify-center shrink-0 group-hover:bg-blue-600 transition-colors">
                    {tool.icon}
                  </div>
                  <ChevronRight className="w-4 h-4 text-slate-400 group-hover:text-slate-700 group-hover:translate-x-0.5 transition-colors mt-1 shrink-0" />
                </div>

                <div className="mt-4">
                  <h2 className="text-sm font-semibold text-slate-900 group-hover:text-blue-700 transition-colors">
                    {tool.title}
                  </h2>
                  <p className="text-xs text-slate-500 mt-1.5 leading-relaxed">
                    {tool.description}
                  </p>
                </div>

                <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
                  <span>{tool.category}</span>
                  <span className="tabular-nums font-medium text-slate-600">
                    {tool.outputLabel}
                  </span>
                </div>
              </button>
            ))}
          </div>
        ) : (
          <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-200 overflow-hidden">
            {tools.map((tool) => (
              <button
                key={tool.id}
                type="button"
                onClick={() => setActiveTool(tool.id)}
                className="group w-full text-left px-5 py-4 flex items-center justify-between gap-4 hover:bg-slate-50 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600"
              >
                <div className="flex items-center gap-4 min-w-0">
                  <div className="w-10 h-10 rounded-lg bg-slate-900 text-white flex items-center justify-center shrink-0 group-hover:bg-blue-600 transition-colors">
                    {tool.icon}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 group-hover:text-blue-700 transition-colors">
                      <span className="truncate">{tool.title}</span>
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5 truncate">{tool.description}</p>
                  </div>
                </div>

                <div className="flex items-center gap-4 shrink-0">
                  <div className="hidden md:flex items-center gap-2 text-xs text-slate-500">
                    <span>{tool.category}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums text-slate-600 font-medium">
                      {tool.outputLabel}
                    </span>
                  </div>
                  <ChevronRight className="w-4 h-4 text-slate-400 group-hover:text-slate-700 group-hover:translate-x-0.5 transition-colors" />
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // FERRAMENTA: ESTATÍSTICAS DO SISTEMA
  // =========================================================================
  if (activeTool === 'estatisticas') {
    return (
      <AdminStatisticsView
        condominios={condominios}
        onBack={() => setActiveTool(null)}
        cachedDataset={statsDataset}
        onDatasetLoaded={setStatsDataset}
      />
    );
  }

  // =========================================================================
  // FERRAMENTA: MANUTENÇÃO DE USUÁRIOS
  // =========================================================================
  if (activeTool === 'usuarios') {
    return (
      <div className="space-y-5">
        {/* Cabeçalho com breadcrumb e ação de recarregar */}
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div className="space-y-1.5 min-w-0">
              <nav
                aria-label="Navegação da área restrita"
                className="flex items-center gap-2 text-xs text-slate-500"
              >
                <button
                  type="button"
                  onClick={() => setActiveTool(null)}
                  className="inline-flex items-center gap-1.5 font-medium text-slate-600 hover:text-slate-900 transition-colors cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Área Restrita</span>
                </button>
                <span aria-hidden="true">/</span>
                <span className="text-slate-900 font-medium truncate">Manutenção de Usuários</span>
              </nav>

              <h1 className="text-lg font-bold text-slate-900 tracking-tight">
                Manutenção de Usuários
              </h1>
              <p className="text-xs text-slate-500">
                Atribua um nome amigável para cada e-mail cadastrado e gerencie os perfis de acesso. O nome definido aparece automaticamente no rodapé das despesas lançadas pelo aplicativo.
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleLoadUsers}
                disabled={usersLoading}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${usersLoading ? 'animate-spin' : ''}`} />
                <span>Atualizar</span>
              </button>
            </div>
          </div>

          {usersList.length > 0 && !usersLoading && (
            <div className="mt-4 pt-3.5 border-t border-slate-100 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
              <span>
                <strong className="text-slate-900 font-semibold tabular-nums">
                  {usersStats.total}
                </strong>{' '}
                {usersStats.total === 1 ? 'usuário cadastrado' : 'usuários cadastrados'}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                <strong className="text-slate-900 font-semibold tabular-nums">
                  {usersStats.admins}
                </strong>{' '}
                {usersStats.admins === 1 ? 'administrador' : 'administradores'}
              </span>
              {usersStats.semNome > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-amber-700 font-medium tabular-nums">
                    {usersStats.semNome} sem nome definido
                  </span>
                </>
              )}
            </div>
          )}
        </div>

        {usersError && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-xs text-amber-900 flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
            <span>{usersError}</span>
          </div>
        )}

        {saveUserError && (
          <div className="bg-rose-50 border border-rose-200 rounded-xl px-4 py-3 text-xs text-rose-700 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{saveUserError}</span>
            </div>
            <button
              type="button"
              onClick={() => setSaveUserError(null)}
              className="text-rose-500 hover:text-rose-700 cursor-pointer"
              aria-label="Fechar aviso"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Tabela de Usuários */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={usersSearch}
                onChange={(e) => setUsersSearch(e.target.value)}
                placeholder="Buscar por nome ou e-mail..."
                className="w-full pl-9 pr-8 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 text-slate-800 placeholder:text-slate-400"
              />
              {usersSearch && (
                <button
                  type="button"
                  onClick={() => setUsersSearch('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                  aria-label="Limpar busca"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <span className="text-[11px] text-slate-400">
              Pressione Enter no campo de nome ou clique em Salvar para confirmar.
            </span>
          </div>

          {usersLoading && usersList.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
              <span>Carregando usuários...</span>
            </div>
          ) : filteredUsers.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-400">
              {usersList.length === 0
                ? 'Nenhum usuário encontrado.'
                : 'Nenhum usuário corresponde à busca informada.'}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <th className="py-2.5 px-4 w-[34%]">Usuário (E-mail)</th>
                    <th className="py-2.5 px-4 w-[34%]">Nome de Exibição</th>
                    <th className="py-2.5 px-4 w-[18%]">Perfil</th>
                    <th className="py-2.5 px-4 w-[14%] text-right">Ação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-xs">
                  {filteredUsers.map((user) => {
                    const draft = userDrafts[user.user_id] ?? {
                      nome: user.nome || '',
                      role: user.role,
                    };
                    const isSelf = Boolean(currentUserId && currentUserId === user.user_id);
                    const isDirty =
                      draft.nome.trim() !== (user.nome || '').trim() ||
                      (!isSelf && draft.role !== user.role);
                    const isSaving = savingUserId === user.user_id;
                    const isSaved = savedUserId === user.user_id;

                    return (
                      <tr key={user.user_id} className="hover:bg-slate-50/60">
                        <td className="py-3 px-4 align-middle">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-slate-900 break-all">
                              {user.email || 'Sem e-mail'}
                            </span>
                            {isSelf && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-100 text-slate-600 border border-slate-200">
                                Você
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-400 mt-0.5 tabular-nums">
                            Último acesso: {formatDateTimePtBr(user.last_sign_in_at)}
                          </div>
                        </td>

                        <td className="py-3 px-4 align-middle">
                          <input
                            type="text"
                            value={draft.nome}
                            onChange={(e) =>
                              setUserDrafts((prev) => ({
                                ...prev,
                                [user.user_id]: {
                                  nome: e.target.value,
                                  role: draft.role,
                                },
                              }))
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && isDirty && !isSaving) {
                                e.preventDefault();
                                void handleSaveUser(user);
                              }
                            }}
                            placeholder="Digite o nome de exibição..."
                            className="w-full px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 text-slate-900 placeholder:text-slate-400"
                          />
                        </td>

                        <td className="py-3 px-4 align-middle">
                          <div className="relative inline-flex items-center w-full max-w-[165px]">
                            <select
                              value={draft.role}
                              disabled={isSelf || isSaving}
                              title={
                                isSelf
                                  ? 'Você não pode alterar seu próprio perfil de administrador'
                                  : 'Perfil de acesso do usuário'
                              }
                              onChange={(e) =>
                                setUserDrafts((prev) => ({
                                  ...prev,
                                  [user.user_id]: {
                                    nome: draft.nome,
                                    role: e.target.value === 'admin' ? 'admin' : 'operador',
                                  },
                                }))
                              }
                              className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 text-slate-800 disabled:bg-slate-50 disabled:text-slate-500 disabled:cursor-not-allowed"
                            >
                              <option value="operador">Operador</option>
                              <option value="admin">Administrador</option>
                            </select>
                            {draft.role === 'admin' && (
                              <Shield className="w-3.5 h-3.5 text-slate-400 ml-1.5 shrink-0" />
                            )}
                          </div>
                        </td>

                        <td className="py-3 px-4 align-middle text-right">
                          <div className="inline-flex items-center justify-end gap-2">
                            {isSaved && !isDirty ? (
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1.5 rounded-lg">
                                <Check className="w-3.5 h-3.5" />
                                Salvo
                              </span>
                            ) : (
                              <button
                                type="button"
                                disabled={!isDirty || isSaving}
                                onClick={() => void handleSaveUser(user)}
                                className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                                  isDirty && !isSaving
                                    ? 'bg-blue-600 hover:bg-blue-700 text-white cursor-pointer shadow-2xs'
                                    : 'bg-slate-100 text-slate-400 cursor-not-allowed'
                                }`}
                              >
                                {isSaving ? (
                                  <>
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    <span>Salvando</span>
                                  </>
                                ) : (
                                  <>
                                    <Save className="w-3.5 h-3.5" />
                                    <span>Salvar</span>
                                  </>
                                )}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    );
  }

  // =========================================================================
  // FERRAMENTA: CONTAS BANCÁRIAS ATIVAS POR CONDOMÍNIO
  // =========================================================================
  return (
    <div className="space-y-5">
      {/* Barra superior com breadcrumb de retorno ao Hub + ações principais */}
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="space-y-1.5 min-w-0">
            <nav
              aria-label="Navegação da área restrita"
              className="flex items-center gap-2 text-xs text-slate-500"
            >
              <button
                type="button"
                onClick={() => setActiveTool(null)}
                className="inline-flex items-center gap-1.5 font-medium text-slate-600 hover:text-slate-900 transition-colors cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Área Restrita</span>
              </button>
              <span aria-hidden="true">/</span>
              <span className="text-slate-900 font-medium truncate">Contas Bancárias Ativas</span>
            </nav>

            <h1 className="text-lg font-bold text-slate-900 tracking-tight">
              Contas Bancárias Ativas por Condomínio
            </h1>
            <p className="text-xs text-slate-500">
              Numeração das contas bancárias ativas (agência e conta, sem saldos). Múltiplas contas na mesma agência são agrupadas automaticamente.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {loading ? (
              <button
                type="button"
                onClick={handleCancelLoad}
                className="px-4 py-2 rounded-lg text-xs font-semibold border border-slate-300 text-slate-700 hover:bg-slate-50 flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              >
                <X className="w-3.5 h-3.5" />
                <span>Cancelar</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleLoadReport}
                disabled={officialCondosCount === 0}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{items.length > 0 ? 'Atualizar Consulta' : 'Consultar Contas Ativas'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleExportPdf}
              disabled={loading || filteredItems.length === 0}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 disabled:opacity-45 disabled:cursor-not-allowed text-white flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <FileDown className="w-3.5 h-3.5" />
              <span>Gerar PDF</span>
            </button>
          </div>
        </div>

        {/* Barra de progresso durante a consulta */}
        {loading && progress && (
          <div className="mt-4 pt-4 border-t border-slate-100 space-y-2">
            <div className="flex items-center justify-between text-xs text-slate-600">
              <span className="flex items-center gap-2 truncate">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600 shrink-0" />
                <span className="truncate">
                  Consultando contas ativas na Superlógica
                  {progress.current ? ` — ${progress.current}` : '...'}
                </span>
              </span>
              <span className="font-mono tabular-nums font-semibold text-slate-700 shrink-0 ml-3">
                {progress.done}/{progress.total} ({progressPercent}%)
              </span>
            </div>
            <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
              <div
                className="h-full bg-blue-600 transition-colors duration-200"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
          </div>
        )}

        {/* Resumo compacto após carregar */}
        {items.length > 0 && !loading && (
          <div className="mt-4 pt-3.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>
                <strong className="text-slate-900 font-semibold tabular-nums">
                  {stats.condosComConta}
                </strong>{' '}
                condomínios com contas ativas
              </span>
              <span aria-hidden="true">·</span>
              <span>
                <strong className="text-slate-900 font-semibold tabular-nums">
                  {stats.totalContas}
                </strong>{' '}
                contas bancárias ativas
              </span>
              {stats.errorCount > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-amber-700 font-medium">
                    {stats.errorCount} condomínio{stats.errorCount === 1 ? '' : 's'} com falha na leitura
                  </span>
                </>
              )}
            </div>
            {lastUpdatedAt && (
              <span className="text-[11px] text-slate-400 tabular-nums">
                Atualizado às{' '}
                {lastUpdatedAt.toLocaleTimeString('pt-BR', {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
            )}
          </div>
        )}
      </div>

      {errorMsg && (
        <div className="bg-rose-50 border border-rose-200 rounded-xl px-4 py-3 text-xs text-rose-700 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Filtros e Tabela */}
      {items.length > 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Buscar por condomínio, agência ou conta..."
                className="w-full pl-9 pr-8 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 text-slate-800 placeholder:text-slate-400"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => setSearchTerm('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                  aria-label="Limpar busca"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-slate-600 select-none cursor-pointer">
              <input
                type="checkbox"
                checked={includeEmpty}
                onChange={(e) => setIncludeEmpty(e.target.checked)}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              <span>Exibir condomínios sem contas ativas</span>
            </label>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="py-2.5 px-4 w-[52%]">Condomínio</th>
                  <th className="py-2.5 px-4 w-[20%]">Agência</th>
                  <th className="py-2.5 px-4 w-[28%]">Conta(s)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {filteredItems.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="py-10 text-center text-slate-400">
                      Nenhum condomínio corresponde ao filtro informado.
                    </td>
                  </tr>
                ) : (
                  filteredItems.map((condo) => {
                    if (condo.agencias.length === 0) {
                      return (
                        <tr key={condo.idCondominio} className="hover:bg-slate-50/60">
                          <td className="py-3 px-4 font-semibold text-slate-900 align-top">
                            {condo.nome}
                          </td>
                          <td colSpan={2} className="py-3 px-4 text-slate-400 italic align-top">
                            {condo.error
                              ? `Erro ao consultar: ${condo.error}`
                              : 'Sem contas bancárias ativas'}
                          </td>
                        </tr>
                      );
                    }

                    return condo.agencias.map((grupo, groupIdx) => (
                      <tr
                        key={`${condo.idCondominio}-${grupo.agencia}-${groupIdx}`}
                        className={`hover:bg-slate-50/70 ${
                          groupIdx > 0 ? 'border-t border-slate-100' : ''
                        }`}
                      >
                        {groupIdx === 0 && (
                          <td
                            rowSpan={condo.agencias.length}
                            className="py-3 px-4 font-semibold text-slate-900 align-top"
                          >
                            {condo.nome}
                          </td>
                        )}
                        <td className="py-3 px-4 font-mono font-semibold text-slate-700 tabular-nums align-top whitespace-nowrap">
                          {grupo.agencia}
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-900 tabular-nums align-top">
                          <div className="flex flex-col gap-1">
                            {grupo.contas.map((conta) => (
                              <span key={conta} className="leading-snug">
                                {conta}
                              </span>
                            ))}
                          </div>
                        </td>
                      </tr>
                    ));
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        !loading && (
          <div className="bg-white border border-slate-200 rounded-xl py-14 px-6 text-center">
            <div className="w-11 h-11 rounded-xl bg-slate-100 text-slate-500 flex items-center justify-center mx-auto mb-3">
              <Building2 className="w-5 h-5" />
            </div>
            <h2 className="text-sm font-semibold text-slate-900">
              Pronto para consultar as contas bancárias ativas
            </h2>
            <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
              Clique em <strong>Consultar Contas Ativas</strong> para buscar a numeração de agência e conta dos{' '}
              <span className="font-semibold text-slate-700 tabular-nums">{officialCondosCount}</span>{' '}
              condomínios cadastrados na Superlógica e gerar o PDF.
            </p>
          </div>
        )
      )}
    </div>
  );
};
