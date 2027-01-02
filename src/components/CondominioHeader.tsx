import React, { useState, useMemo, useEffect, useRef, useCallback, useDeferredValue } from 'react';
import { CondominioItem, ContaBancariaItem } from '../types';
import { fetchContasBancarias } from '../lib/superlogica';
import {
  Building2,
  ChevronDown,
  Check,
  Search,
  AlertCircle,
  X,
  Menu,
  Landmark,
  RefreshCw,
  Loader2,
  Copy,
  Lock,
  Unlock,
} from 'lucide-react';
import { filterAndSortCondominios } from '../lib/stringUtils';
import {
  extractCondominioClosingDateIso,
  formatClosingMonthShort,
  formatIsoDateBR,
} from '../lib/closingDateGuard';

interface CondominioHeaderProps {
  condominios: CondominioItem[];
  selectedId: string;
  sessionToken?: string;
  onSelect: (id: string) => void;
  onRefresh?: () => void;
  onSearchLive?: (query: string) => Promise<void>;
  onAddCustom?: (item: CondominioItem) => void;
  onOpenApiTest?: () => void;
  onOpenSidebar?: () => void;
  loading?: boolean;
  error?: string | null;
  searchingLive?: boolean;
}

const isContaEncerrada = (conta: ContaBancariaItem): boolean => {
  const raw = conta.raw;
  if (!raw) return false;
  const flFechada = String(raw.fl_fechada_cb ?? raw.FL_FECHADA_CB ?? raw.fl_encerrada_cb ?? '0').trim();
  const dtFechamento = String(raw.dt_fechamento_cb ?? raw.DT_FECHAMENTO_CB ?? '').trim();
  return flFechada === '1' || (dtFechamento !== '' && dtFechamento !== '0000-00-00' && dtFechamento !== '00/00/0000');
};

const formatSaldoBRL = (val: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(
    Number.isFinite(val) ? val : 0
  );

const INITIAL_HEADER_CONDO_LIMIT = 60;

export const CondominioHeader: React.FC<CondominioHeaderProps> = React.memo(({
  condominios,
  selectedId,
  sessionToken,
  onSelect,
  onRefresh,
  onOpenSidebar,
  loading = false,
  error = null,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_HEADER_CONDO_LIMIT);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listContainerRef = useRef<HTMLDivElement>(null);

  // Estado das Contas Bancárias do condomínio ativo
  const [isBankOpen, setIsBankOpen] = useState(false);
  const [contasBancarias, setContasBancarias] = useState<ContaBancariaItem[]>([]);
  const [loadingContas, setLoadingContas] = useState(false);
  const [contasError, setContasError] = useState<string | null>(null);
  const [copiedAccountKey, setCopiedAccountKey] = useState<string | null>(null);

  const safeCondominios = condominios || [];

  const activeCondominio = useMemo(() => {
    return safeCondominios.find((c) => String(c.id) === String(selectedId)) || safeCondominios[0] || null;
  }, [safeCondominios, selectedId]);

  const activeCondominioId = activeCondominio ? String(activeCondominio.id) : String(selectedId || '');

  const activeClosingDateIso = useMemo(() => {
    if (!activeCondominio || activeCondominioId === '-1') return '';
    return extractCondominioClosingDateIso(activeCondominio);
  }, [activeCondominio, activeCondominioId]);

  const activeClosingMonthLabel = useMemo(
    () => formatClosingMonthShort(activeClosingDateIso),
    [activeClosingDateIso]
  );

  const activeClosingDateBR = useMemo(
    () => formatIsoDateBR(activeClosingDateIso),
    [activeClosingDateIso]
  );

  const loadContasBancarias = useCallback(
    async (forceRefresh = false) => {
      if (!sessionToken || !activeCondominioId || activeCondominioId === '-1') {
        setContasBancarias([]);
        setContasError(null);
        return;
      }

      setLoadingContas(true);
      setContasError(null);
      try {
        const res = await fetchContasBancarias(sessionToken, activeCondominioId, forceRefresh);
        const sorted = [...(res.contasBancarias || [])].sort((a, b) => {
          const aClosed = isContaEncerrada(a) ? 1 : 0;
          const bClosed = isContaEncerrada(b) ? 1 : 0;
          if (aClosed !== bClosed) return aClosed - bClosed;
          const aPrin = a.principal ? 0 : 1;
          const bPrin = b.principal ? 0 : 1;
          if (aPrin !== bPrin) return aPrin - bPrin;
          return (a.descricao || '').localeCompare(b.descricao || '', 'pt-BR');
        });
        setContasBancarias(sorted);
        if (res.error && sorted.length === 0) {
          setContasError(res.error);
        }
      } catch (err: any) {
        setContasBancarias([]);
        setContasError(err?.message || 'Erro ao consultar contas bancárias.');
      } finally {
        setLoadingContas(false);
      }
    },
    [sessionToken, activeCondominioId]
  );

  // Carrega automaticamente ao trocar de condomínio
  useEffect(() => {
    setIsBankOpen(false);
    void loadContasBancarias(false);
  }, [loadContasBancarias]);

  // Fecha dropdown de contas bancárias com Escape
  useEffect(() => {
    if (!isBankOpen) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsBankOpen(false);
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [isBankOpen]);

  const handleCopyAccount = (key: string, text: string) => {
    if (!text) return;
    navigator.clipboard?.writeText(text).then(() => {
      setCopiedAccountKey(key);
      setTimeout(() => setCopiedAccountKey((prev) => (prev === key ? null : prev)), 1800);
    });
  };

  const activeContasCount = useMemo(
    () => contasBancarias.filter((c) => !isContaEncerrada(c)).length,
    [contasBancarias]
  );

  const filtered = useMemo(() => {
    if (!isOpen) return [];
    return filterAndSortCondominios(safeCondominios, deferredSearch);
  }, [isOpen, safeCondominios, deferredSearch]);

  const visibleFiltered = useMemo(
    () => (filtered.length > visibleLimit ? filtered.slice(0, visibleLimit) : filtered),
    [filtered, visibleLimit]
  );

  useEffect(() => {
    setHighlightedIndex(0);
    setVisibleLimit(INITIAL_HEADER_CONDO_LIMIT);
  }, [deferredSearch, isOpen]);

  useEffect(() => {
    if (isOpen) {
      setTimeout(() => {
        searchInputRef.current?.focus();
      }, 30);
    }
  }, [isOpen]);

  // Scroll active item into view
  useEffect(() => {
    if (!isOpen) return;
    if (listContainerRef.current) {
      const activeEl = listContainerRef.current.children[highlightedIndex] as HTMLElement;
      if (activeEl) {
        activeEl.scrollIntoView({ block: 'nearest' });
      }
    }
  }, [highlightedIndex, isOpen]);

  const handleSelectCondominio = (id: string) => {
    onSelect(id);
    setIsOpen(false);
    setSearch('');
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isOpen || filtered.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIndex((prev) => {
        const next = (prev + 1) % filtered.length;
        if (next >= visibleLimit) {
          setVisibleLimit((lim) => Math.max(lim, next + 40));
        }
        return next;
      });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex((prev) => {
        const next = (prev - 1 + filtered.length) % filtered.length;
        if (next >= visibleLimit) {
          setVisibleLimit(filtered.length);
        }
        return next;
      });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = filtered[highlightedIndex] || filtered[0];
      if (target) {
        handleSelectCondominio(target.id);
      }
    } else if (e.key === 'Tab') {
      const target = filtered[highlightedIndex] || filtered[0];
      if (target) {
        handleSelectCondominio(target.id);
      }
    } else if (e.key === 'Escape') {
      setIsOpen(false);
    }
  };

  return (
    <div className="bg-white border-b border-slate-100 text-slate-900 relative z-30">
      <div className="max-w-[1480px] mx-auto px-4 sm:px-6 py-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            {/* Top-left menu hamburger button matching light visual identity */}
            {onOpenSidebar && (
              <button
                type="button"
                id="btn-open-sidebar-header"
                onClick={onOpenSidebar}
                className="px-3 py-2 rounded-xl bg-white hover:bg-slate-50 text-slate-700 hover:text-slate-900 border border-slate-200 transition-colors cursor-pointer shadow-2xs flex items-center gap-2 text-xs sm:text-[13px] font-medium shrink-0"
                title="Abrir Menu Lateral"
              >
                <Menu className="w-4 h-4 text-slate-600" />
                <span className="hidden sm:inline">Menu</span>
              </button>
            )}

            {/* Active Condominium Pill Selector */}
            <div className="relative min-w-0">
              <button
                type="button"
                id="btn-select-condominio-header"
                onClick={() => {
                  setIsBankOpen(false);
                  setIsOpen(!isOpen);
                }}
                title={
                  activeCondominio
                    ? `${activeCondominio.nome} (ID: ${activeCondominio.id}) — Clique para trocar`
                    : 'Selecionar condomínio'
                }
                className={`flex items-center gap-2 text-left px-3.5 py-2 rounded-xl transition-colors cursor-pointer border max-w-full ${
                  error && safeCondominios.length === 0
                    ? 'bg-red-50 hover:bg-red-100/80 border-red-200 text-red-900'
                    : 'bg-slate-100/80 hover:bg-slate-200/70 border-transparent hover:border-slate-200/80'
                }`}
              >
                {loading && safeCondominios.length === 0 && (
                  <Loader2 className="w-3.5 h-3.5 text-blue-600 animate-spin shrink-0" />
                )}
                {!loading && error && safeCondominios.length === 0 && (
                  <AlertCircle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                )}
                <span className="text-xs sm:text-[14px] font-semibold truncate max-w-[200px] sm:max-w-[440px]">
                  {activeCondominio
                    ? activeCondominio.nome
                    : loading
                      ? 'Carregando condomínios...'
                      : error
                        ? 'Falha ao carregar condomínios'
                        : 'Selecione um condomínio...'}
                </span>
                <ChevronDown
                  className={`w-4 h-4 text-slate-500 transition-transform shrink-0 ${
                    isOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {/* Clean Dropdown Modal */}
              {isOpen && (
                <>
                  <div
                    className="fixed inset-0 z-40 bg-black/25"
                    onClick={() => setIsOpen(false)}
                  />
                  <div className="absolute left-0 top-full mt-2 w-[92vw] sm:w-[560px] md:w-[620px] bg-white text-slate-900 rounded-2xl shadow-lg border border-slate-200 z-50 overflow-hidden">
                    {/* Header */}
                    <div className="px-4 py-3 border-b border-slate-100 bg-slate-50 flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Building2 className="w-4 h-4 text-blue-600" />
                        <span className="text-xs font-bold text-slate-800">
                          Trocar Condomínio ({filtered.length} encontrados)
                        </span>
                      </div>
                      <div className="flex items-center gap-1">
                        {onRefresh && (
                          <button
                            type="button"
                            onClick={onRefresh}
                            disabled={loading}
                            className="p-1 text-slate-400 hover:text-blue-600 rounded-lg hover:bg-slate-200/50 cursor-pointer transition-colors disabled:opacity-50"
                            title="Recarregar lista de condomínios"
                          >
                            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setIsOpen(false)}
                          className="p-1 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-200/50 cursor-pointer transition-colors"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    {/* Clean Search Input */}
                    <div className="p-3 border-b border-slate-100 bg-white">
                      <div className="relative">
                        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
                        <input
                          ref={searchInputRef}
                          type="text"
                          value={search}
                          onChange={(e) => setSearch(e.target.value)}
                          onKeyDown={handleKeyDown}
                          placeholder="Digite para pesquisar..."
                          className="w-full pl-9 pr-4 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600 focus:bg-white text-slate-900"
                        />
                      </div>
                    </div>

                    {/* Single-Line Clean Condominium List */}
                    <div
                      ref={listContainerRef}
                      onScroll={(e) => {
                        const el = e.currentTarget;
                        if (
                          visibleLimit < filtered.length &&
                          el.scrollTop + el.clientHeight >= el.scrollHeight - 160
                        ) {
                          setVisibleLimit((prev) => prev + 80);
                        }
                      }}
                      className="max-h-80 overflow-y-auto divide-y divide-slate-100"
                    >
                      {loading && filtered.length === 0 ? (
                        <div className="p-6 text-center text-xs text-slate-500 flex flex-col items-center gap-2">
                          <Loader2 className="w-5 h-5 text-blue-600 animate-spin" />
                          <span>Carregando lista de condomínios...</span>
                        </div>
                      ) : filtered.length === 0 ? (
                        <div className="p-6 text-center text-xs text-slate-500 space-y-2.5">
                          <AlertCircle className={`w-6 h-6 mx-auto ${error ? 'text-red-500' : 'text-slate-400'}`} />
                          {error && safeCondominios.length === 0 ? (
                            <>
                              <p className="font-semibold text-red-700">
                                Não foi possível carregar os condomínios.
                              </p>
                              <p className="text-[11px] text-slate-600 max-w-md mx-auto break-words">
                                {error}
                              </p>
                              {onRefresh && (
                                <button
                                  type="button"
                                  onClick={onRefresh}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium cursor-pointer transition-colors"
                                >
                                  <RefreshCw className="w-3.5 h-3.5" />
                                  <span>Tentar novamente</span>
                                </button>
                              )}
                            </>
                          ) : (
                            <p className="font-semibold text-slate-700">
                              Nenhum condomínio encontrado para &quot;{search}&quot;.
                            </p>
                          )}
                        </div>
                      ) : (
                        visibleFiltered.map((cond, index) => {
                          const isSelected = String(cond.id) === String(selectedId);
                          const isHighlighted = index === highlightedIndex;
                          const codigoDisplay = (cond as any).codigo || cond.id;

                          return (
                            <button
                              key={cond.id}
                              type="button"
                              onClick={() => handleSelectCondominio(cond.id)}
                              className={`w-full text-left px-3.5 py-2.5 text-xs flex items-center justify-between gap-3 cursor-pointer ${
                                isHighlighted
                                  ? 'bg-blue-50 text-blue-900'
                                  : isSelected
                                  ? 'bg-slate-50 text-slate-900 font-medium'
                                  : 'text-slate-700 hover:bg-blue-50/60'
                              }`}
                            >
                              {/* Left: Code + Name */}
                              <div className="flex items-center gap-2 min-w-0 flex-1 truncate">
                                <span className="font-mono text-slate-500 font-semibold text-[11px] shrink-0">
                                  {codigoDisplay}
                                </span>
                                <span className="text-slate-300 shrink-0">###</span>
                                <span className="font-medium text-slate-900 truncate">
                                  {cond.nome}
                                </span>
                              </div>

                              {/* Right: CNPJ (small) and ID */}
                              <div className="flex items-center gap-2 shrink-0 text-[11px]">
                                {cond.cnpj && (
                                  <span className="text-[10px] text-slate-400 font-mono hidden sm:inline">
                                    CNPJ: {cond.cnpj}
                                  </span>
                                )}
                                <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-mono font-bold text-[10px]">
                                  ID: {cond.id}
                                </span>
                                {isSelected && (
                                  <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                                )}
                              </div>
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Top-right: Fechamento Contábil banner + Contas Bancárias expandable button */}
          <div className="flex items-center gap-2 shrink-0">
            {activeCondominio && activeCondominioId !== '-1' && (
              activeClosingDateIso ? (
                <div
                  id="banner-fechamento-condominio"
                  className="px-3 py-2 rounded-xl border border-amber-200/90 bg-amber-50/80 text-amber-900 flex items-center gap-2 text-xs sm:text-[13px] shadow-2xs"
                  title={`Fechamento contábil/financeiro realizado até ${activeClosingDateBR}. Lançamentos, edições, exclusões, liquidações e estornos até esta data estão bloqueados para preservar a conciliação.`}
                >
                  <Lock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                  <span className="text-amber-800/90 font-medium hidden md:inline">Fechamento:</span>
                  <span className="font-semibold text-amber-950 tabular-nums whitespace-nowrap">
                    {activeClosingMonthLabel}
                  </span>
                </div>
              ) : (
                <div
                  id="banner-fechamento-condominio"
                  className="px-3 py-2 rounded-xl border border-slate-200/80 bg-slate-50/80 text-slate-500 flex items-center gap-1.5 text-xs shadow-2xs"
                  title="Nenhuma data de fechamento contábil informada na API da Superlógica para este condomínio."
                >
                  <Unlock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span className="hidden sm:inline whitespace-nowrap">Sem fechamento</span>
                </div>
              )
            )}

            <div className="relative shrink-0">
            <button
              type="button"
              id="btn-contas-bancarias-header"
              onClick={() => {
                setIsOpen(false);
                const nextOpen = !isBankOpen;
                setIsBankOpen(nextOpen);
                if (nextOpen && contasBancarias.length === 0 && !loadingContas) {
                  void loadContasBancarias(false);
                }
              }}
              className={`px-3.5 py-2 rounded-xl border transition-colors cursor-pointer shadow-2xs flex items-center gap-2 text-xs sm:text-[13px] font-medium ${
                isBankOpen
                  ? 'bg-slate-100 text-slate-900 border-slate-300'
                  : 'bg-white hover:bg-slate-50 text-slate-800 border-slate-200 hover:border-slate-300'
              }`}
              title="Consultar contas bancárias do condomínio ativo"
            >
              <Landmark className="w-4 h-4 text-slate-600 shrink-0" />
              <span className="hidden sm:inline">Contas Bancárias</span>
              {loadingContas ? (
                <Loader2 className="w-3.5 h-3.5 text-slate-500 animate-spin shrink-0" />
              ) : contasBancarias.length > 0 ? (
                <span className="px-1.5 py-0.5 rounded-md text-[10px] font-mono font-semibold bg-slate-100 text-slate-600 border border-slate-200/80">
                  {activeContasCount > 0 ? activeContasCount : contasBancarias.length}
                </span>
              ) : null}
              <ChevronDown
                className={`w-4 h-4 text-slate-500 transition-transform shrink-0 ${
                  isBankOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {isBankOpen && (
              <>
                <div
                  className="fixed inset-0 z-40 bg-black/25"
                  onClick={() => setIsBankOpen(false)}
                />
                <div className="absolute right-0 top-full mt-2 w-[92vw] sm:w-[420px] bg-white text-slate-900 rounded-2xl shadow-lg border border-slate-200 z-50 overflow-hidden">
                  {/* Dropdown Header */}
                  <div className="px-4 py-3 border-b border-slate-100 bg-slate-50 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <Landmark className="w-4 h-4 text-blue-600 shrink-0" />
                        <span className="text-xs font-bold text-slate-800">
                          Contas Bancárias
                        </span>
                        {contasBancarias.length > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 text-[10px] font-mono font-bold">
                            {contasBancarias.length}
                          </span>
                        )}
                      </div>
                      {activeCondominio && (
                        <p className="text-[11px] text-slate-500 truncate mt-0.5">
                          {activeCondominio.nome}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => void loadContasBancarias(true)}
                        disabled={loadingContas}
                        className="p-1.5 text-slate-400 hover:text-blue-600 rounded-lg hover:bg-slate-200/60 cursor-pointer transition-colors disabled:opacity-50"
                        title="Atualizar contas bancárias"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${loadingContas ? 'animate-spin' : ''}`} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setIsBankOpen(false)}
                        className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-200/60 cursor-pointer transition-colors"
                        title="Fechar"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {/* Dropdown Body */}
                  <div className="max-h-96 overflow-y-auto divide-y divide-slate-100">
                    {loadingContas && contasBancarias.length === 0 ? (
                      <div className="p-6 text-center text-xs text-slate-500 flex flex-col items-center gap-2">
                        <Loader2 className="w-5 h-5 text-blue-600 animate-spin" />
                        <span>Carregando contas bancárias...</span>
                      </div>
                    ) : contasError && contasBancarias.length === 0 ? (
                      <div className="p-6 text-center text-xs text-slate-500 space-y-2">
                        <AlertCircle className="w-5 h-5 text-amber-500 mx-auto" />
                        <p className="font-medium text-slate-700">{contasError}</p>
                      </div>
                    ) : contasBancarias.length === 0 ? (
                      <div className="p-6 text-center text-xs text-slate-500 space-y-1.5">
                        <Landmark className="w-5 h-5 text-slate-300 mx-auto" />
                        <p className="font-medium text-slate-700">
                          Nenhuma conta bancária encontrada para este condomínio.
                        </p>
                      </div>
                    ) : (
                      contasBancarias.map((conta) => {
                        const encerrada = isContaEncerrada(conta);
                        const hasApiSaldo =
                          conta.raw &&
                          (conta.raw.vl_saldo_cb !== undefined ||
                            conta.raw.VL_SALDO_CB !== undefined ||
                            conta.raw.saldo !== undefined);
                        const copyPayload = [
                          conta.nomeBanco ? `${conta.nomeBanco}` : null,
                          conta.agencia ? `Ag: ${conta.agencia}` : null,
                          conta.conta ? `CC: ${conta.conta}` : null,
                        ]
                          .filter(Boolean)
                          .join(' | ');

                        return (
                          <div
                            key={conta.id}
                            className={`px-4 py-3 transition-colors ${
                              encerrada ? 'bg-slate-50/70 opacity-75' : 'hover:bg-slate-50/80'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="text-xs font-bold text-slate-900 truncate">
                                    {conta.descricao || `Conta #${conta.id}`}
                                  </span>
                                  {conta.principal && !encerrada && (
                                    <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                      Principal
                                    </span>
                                  )}
                                  {encerrada && (
                                    <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-200/80 text-slate-600 border border-slate-300">
                                      Encerrada
                                    </span>
                                  )}
                                </div>

                                {(conta.nomeBanco || conta.idBanco) && (
                                  <div className="text-[11px] font-medium text-slate-600">
                                    {conta.nomeBanco || `Banco #${conta.idBanco}`}
                                    {conta.nomeBanco && conta.idBanco && !conta.nomeBanco.includes(conta.idBanco)
                                      ? ` (${conta.idBanco})`
                                      : ''}
                                  </div>
                                )}

                                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono text-slate-600 pt-0.5">
                                  <span>
                                    <span className="text-slate-400 font-sans">Ag:</span>{' '}
                                    <strong className="text-slate-800">{conta.agencia || '—'}</strong>
                                  </span>
                                  <span>
                                    <span className="text-slate-400 font-sans">Conta:</span>{' '}
                                    <strong className="text-slate-800">{conta.conta || '—'}</strong>
                                  </span>
                                  <span className="text-[10px] text-slate-400">
                                    ID #{conta.id}
                                  </span>
                                </div>
                              </div>

                              <div className="flex flex-col items-end gap-1.5 shrink-0">
                                {copyPayload && (
                                  <button
                                    type="button"
                                    onClick={() => handleCopyAccount(conta.id, copyPayload)}
                                    className="p-1.5 rounded-lg text-slate-400 hover:text-blue-600 hover:bg-blue-50 transition-colors cursor-pointer"
                                    title="Copiar dados da conta"
                                  >
                                    {copiedAccountKey === conta.id ? (
                                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                                    ) : (
                                      <Copy className="w-3.5 h-3.5" />
                                    )}
                                  </button>
                                )}
                                {hasApiSaldo && conta.saldo !== undefined && (
                                  <span className="text-[11px] font-mono font-semibold text-slate-700">
                                    {formatSaldoBRL(conta.saldo)}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              </>
            )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
});

CondominioHeader.displayName = 'CondominioHeader';
