import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  FileSpreadsheet,
  FileText,
  Download,
  Calendar,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Building2,
  ChevronDown,
  ChevronUp,
  Play,
  Square,
  Layers,
  Search,
  X,
  Check,
  PiggyBank,
} from 'lucide-react';
import {
  CondominioItem,
  FundoReservaCondominioResultado,
} from '../types';
import { fetchRelatorioFundoReservaOficial } from '../lib/superlogica';
import {
  exportFundoReservaPdf,
  exportFundoReservaExcel,
} from '../lib/relatorio004bExport';
import { filterAndSortCondominios, isTestCondominio888 } from '../lib/stringUtils';

interface FundoReservaViewProps {
  sessionToken: string;
  condominios: CondominioItem[];
  activeCondominioId?: string;
}

type ResultTab = 'consolidado' | 'por_vencimento';

function formatCurrency(val: number): string {
  return (Number.isFinite(val) ? val : 0).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
}

function formatDateBr(iso: string): string {
  const [y, m, d] = String(iso || '').split('-');
  if (!y || !m || !d) return iso;
  return `${d}/${m}/${y}`;
}

function toIsoDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Período oficial de apuração do Fundo de Reserva:
 * Primeiro ao último dia do mês anterior (ex.: em Dez/2026 -> 01/11/2026 a 30/11/2026).
 */
function getFullMonthRange(baseDate: Date, offsetMonths = -1): { inicio: string; fim: string } {
  const first = new Date(baseDate.getFullYear(), baseDate.getMonth() + offsetMonths, 1);
  const last = new Date(baseDate.getFullYear(), baseDate.getMonth() + offsetMonths + 1, 0);
  return { inicio: toIsoDate(first), fim: toIsoDate(last) };
}

export const FundoReservaView: React.FC<FundoReservaViewProps> = ({
  sessionToken,
  condominios = [],
  activeCondominioId,
}) => {
  const initialPeriod = getFullMonthRange(new Date(), -1);

  // Lista oficial sem condomínio teste (888)
  const condominiosOficiais = useMemo(
    () => condominios.filter((c) => !isTestCondominio888(c)),
    [condominios]
  );

  const resolveValidGlobalCondo = (rawId: string | undefined, list: CondominioItem[]): string => {
    const clean = String(rawId || '').trim();
    if (!clean || clean === '-1' || clean === '0' || clean === 'all') return '';
    return list.some((c) => String(c.id) === clean) ? clean : '';
  };

  const initialGlobalCondo = resolveValidGlobalCondo(activeCondominioId, condominiosOficiais);

  const [dataInicio, setDataInicio] = useState<string>(initialPeriod.inicio);
  const [dataFim, setDataFim] = useState<string>(initialPeriod.fim);
  const [scopeMode, setScopeMode] = useState<'todos' | 'unico'>(() =>
    initialGlobalCondo ? 'unico' : 'todos'
  );
  const [selectedCondominioId, setSelectedCondominioId] = useState<string>(initialGlobalCondo);
  const lastSyncedGlobalCondoRef = useRef<string>(initialGlobalCondo);
  const [condoSearch, setCondoSearch] = useState<string>('');
  const [condoDropdownOpen, setCondoDropdownOpen] = useState<boolean>(false);
  const condoPickerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (condominiosOficiais.length === 0) return;

    const validGlobal = resolveValidGlobalCondo(activeCondominioId, condominiosOficiais);
    if (validGlobal) {
      if (validGlobal !== lastSyncedGlobalCondoRef.current) {
        lastSyncedGlobalCondoRef.current = validGlobal;
        setSelectedCondominioId(validGlobal);
        setScopeMode('unico');
        return;
      }
    } else {
      lastSyncedGlobalCondoRef.current = '';
    }

    if (
      selectedCondominioId &&
      condominiosOficiais.some((c) => String(c.id) === String(selectedCondominioId))
    ) {
      return;
    }
    setSelectedCondominioId(String(condominiosOficiais[0].id));
  }, [condominiosOficiais, activeCondominioId, selectedCondominioId]);

  const filteredCondominios = useMemo(
    () => filterAndSortCondominios(condominiosOficiais, condoSearch),
    [condominiosOficiais, condoSearch]
  );

  useEffect(() => {
    if (!condoDropdownOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (condoPickerRef.current && !condoPickerRef.current.contains(e.target as Node)) {
        if (condoSearch.trim() && filteredCondominios.length > 0) {
          setSelectedCondominioId(String(filteredCondominios[0].id));
        }
        setCondoDropdownOpen(false);
        setCondoSearch('');
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [condoDropdownOpen, condoSearch, filteredCondominios]);

  const abortRef = useRef<AbortController | null>(null);
  const [generating, setGenerating] = useState<boolean>(false);
  const [progress, setProgress] = useState<{
    processed: number;
    total: number;
    currentNome: string;
  }>({
    processed: 0,
    total: 0,
    currentNome: '',
  });

  const [streamItems, setStreamItems] = useState<FundoReservaCondominioResultado[]>([]);
  const [failedCondIds, setFailedCondIds] = useState<string[]>([]);
  const [lastDownloadedFile, setLastDownloadedFile] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<ResultTab>('consolidado');
  const [expandedCondId, setExpandedCondId] = useState<string | null>(null);

  const periodoFormatado = `${formatDateBr(dataInicio)} a ${formatDateBr(dataFim)}`;

  const handleSetMesAnterior = () => {
    const r = getFullMonthRange(new Date(), -1);
    setDataInicio(r.inicio);
    setDataFim(r.fim);
  };

  const handleSetDoisMesesAtras = () => {
    const r = getFullMonthRange(new Date(), -2);
    setDataInicio(r.inicio);
    setDataFim(r.fim);
  };

  const handleSetMesAtual = () => {
    const r = getFullMonthRange(new Date(), 0);
    setDataInicio(r.inicio);
    setDataFim(r.fim);
  };

  const targetCondominiosList = () => {
    if (scopeMode === 'unico') {
      if (condoSearch.trim() && filteredCondominios.length > 0) {
        const picked = filteredCondominios[0];
        setSelectedCondominioId(String(picked.id));
        setCondoDropdownOpen(false);
        setCondoSearch('');
        return [picked];
      }
      const found = condominiosOficiais.find((c) => String(c.id) === String(selectedCondominioId));
      return found ? [found] : condominiosOficiais.slice(0, 1);
    }
    return condominiosOficiais;
  };

  const cancelarConsulta = () => {
    abortRef.current?.abort();
  };

  const executarConsulta = async (overrideList?: CondominioItem[], isRetryFailed = false) => {
    if (!sessionToken) {
      setErrorMsg('Sessão expirada. Por favor, recarregue a página.');
      return;
    }
    if (!dataInicio || !dataFim || dataInicio > dataFim) {
      setErrorMsg('Informe um período válido (Data Inicial menor ou igual à Data Final).');
      return;
    }

    const list = overrideList || targetCondominiosList();
    if (!list || list.length === 0) {
      setErrorMsg('Nenhum condomínio selecionado.');
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setGenerating(true);
    setErrorMsg(null);
    setLastDownloadedFile(null);
    if (!isRetryFailed) {
      setStreamItems([]);
      setFailedCondIds([]);
      setExpandedCondId(null);
    }
    setProgress({
      processed: 0,
      total: list.length,
      currentNome: 'Consultando arrecadações de Fundo de Reserva...',
    });

    try {
      const summary = await fetchRelatorioFundoReservaOficial(sessionToken, {
        dataInicioIso: dataInicio,
        dataFimIso: dataFim,
        condominiosList: list,
        concurrency: 10,
        preferEdgeBatch: true,
        signal: controller.signal,
        onProgress: (processed, total, currentNome) => {
          setProgress({ processed, total, currentNome });
        },
        onCondominioReady: (item) => {
          if (item.isCondominioTeste888 || isTestCondominio888(null, item.condominioNome)) {
            return;
          }
          setStreamItems((prev) => {
            const idx = prev.findIndex((p) => p.idCondominio === item.idCondominio);
            let next: FundoReservaCondominioResultado[];
            if (idx >= 0) {
              next = [...prev];
              next[idx] = item;
            } else {
              next = [...prev, item];
            }
            next.sort((a, b) =>
              a.condominioNome.localeCompare(b.condominioNome, 'pt-BR', { numeric: true })
            );
            return next;
          });
        },
      });

      const failedNow = summary.condominiosComErro.map((e) => e.idCondominio);
      setFailedCondIds((prev) => {
        if (!isRetryFailed) return failedNow;
        const retriedSet = new Set(list.map((c) => String(c.id)));
        return prev.filter((id) => !retriedSet.has(id)).concat(failedNow);
      });
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        setErrorMsg('Consulta interrompida. Os condomínios já carregados permanecem disponíveis.');
      } else {
        setErrorMsg(err?.message || 'Ocorreu um erro ao consultar o Fundo de Reserva.');
      }
    } finally {
      setGenerating(false);
    }
  };

  const handleReconsultarFalhas = () => {
    if (failedCondIds.length === 0) return;
    const failedSet = new Set(failedCondIds);
    const retryList = condominiosOficiais.filter((c) => failedSet.has(String(c.id)));
    if (retryList.length > 0) {
      void executarConsulta(retryList, true);
    }
  };

  const visibleItems = useMemo(
    () =>
      streamItems.filter(
        (it) => !it.isCondominioTeste888 && !isTestCondominio888(null, it.condominioNome)
      ),
    [streamItems]
  );

  const ativos = useMemo(
    () => visibleItems.filter((it) => (it.totalGrupoSaldo3 || 0) > 0.004),
    [visibleItems]
  );

  const totalGeralVisivel = useMemo(
    () => Number(ativos.reduce((acc, it) => acc + (it.totalGrupoSaldo3 || 0), 0).toFixed(2)),
    [ativos]
  );

  const columns = useMemo(() => {
    if (ativos.length <= 12) return [ativos];
    const mid = Math.ceil(ativos.length / 2);
    return [ativos.slice(0, mid), ativos.slice(mid)];
  }, [ativos]);

  const handleBaixarPdf = () => {
    if (visibleItems.length === 0) return;
    const filename = exportFundoReservaPdf(visibleItems, { periodoFormatado });
    setLastDownloadedFile(filename);
  };

  const handleBaixarExcel = () => {
    if (visibleItems.length === 0) return;
    const filename = exportFundoReservaExcel(visibleItems, { periodoFormatado });
    setLastDownloadedFile(filename);
  };

  const percentProgress =
    progress.total > 0 ? Math.round((progress.processed / progress.total) * 100) : 0;
  const currentSelectedCond =
    condominiosOficiais.find((c) => String(c.id) === String(selectedCondominioId)) ||
    condominiosOficiais[0];

  return (
    <div className="max-w-6xl mx-auto space-y-5 animate-in fade-in duration-200">
      {/* Cabeçalho */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-5 sm:p-6 shadow-xs">
        <div className="flex items-start gap-4">
          <div className="w-11 h-11 rounded-xl bg-emerald-600/10 text-emerald-700 flex items-center justify-center shrink-0 border border-emerald-200/60">
            <PiggyBank className="w-5 h-5" />
          </div>
          <div className="flex-1 min-w-0">
            <h1 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight">
              Fundo de Reserva
            </h1>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              Arrecadações liquidadas do Fundo de Reserva no período mensal selecionado (padrão: mês anterior completo).
            </p>
          </div>
        </div>
      </div>

      {/* Painel de Filtros e Ações */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-5 sm:p-6 shadow-xs space-y-5">
        {/* Escopo */}
        <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Building2 className="w-4 h-4 text-slate-600" />
              <span className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                Escopo da Consulta
              </span>
            </div>
            <div className="flex items-center bg-white p-1 rounded-lg border border-slate-200">
              <button
                type="button"
                onClick={() => setScopeMode('todos')}
                disabled={generating}
                className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  scopeMode === 'todos'
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                } disabled:opacity-50`}
              >
                Todos ({condominiosOficiais.length})
              </button>
              <button
                type="button"
                onClick={() => setScopeMode('unico')}
                disabled={generating}
                className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  scopeMode === 'unico'
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                } disabled:opacity-50`}
              >
                1 Condomínio
              </button>
            </div>
          </div>

          {scopeMode === 'unico' && (
            <div className="pt-1" ref={condoPickerRef}>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                Condomínio
              </label>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={condoDropdownOpen ? condoSearch : currentSelectedCond?.nome || ''}
                  onFocus={() => {
                    setCondoSearch('');
                    setCondoDropdownOpen(true);
                  }}
                  onChange={(e) => {
                    setCondoSearch(e.target.value);
                    setCondoDropdownOpen(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setCondoDropdownOpen(false);
                      setCondoSearch('');
                    } else if (e.key === 'Enter' && filteredCondominios.length > 0) {
                      e.preventDefault();
                      setSelectedCondominioId(String(filteredCondominios[0].id));
                      setCondoDropdownOpen(false);
                      setCondoSearch('');
                    }
                  }}
                  disabled={generating}
                  placeholder="Digite o código ou nome do condomínio..."
                  className="w-full pl-9 pr-9 py-2 bg-white border border-slate-300 rounded-lg text-xs font-semibold text-slate-800 placeholder:font-normal placeholder:text-slate-400 focus:ring-2 focus:ring-emerald-500 focus:outline-none disabled:opacity-50"
                />
                {condoDropdownOpen && condoSearch ? (
                  <button
                    type="button"
                    onClick={() => setCondoSearch('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                    aria-label="Limpar busca"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                ) : (
                  <ChevronDown
                    className={`w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none transition-transform ${
                      condoDropdownOpen ? 'rotate-180' : ''
                    }`}
                  />
                )}

                {condoDropdownOpen && (
                  <div className="absolute left-0 right-0 top-full mt-1 bg-white border border-slate-200 rounded-xl shadow-lg z-30 max-h-64 overflow-y-auto py-1">
                    {filteredCondominios.length === 0 ? (
                      <div className="px-3 py-4 text-center text-xs text-slate-400">
                        Nenhum condomínio encontrado
                      </div>
                    ) : (
                      filteredCondominios.map((c) => {
                        const isSelected = String(c.id) === String(selectedCondominioId);
                        return (
                          <button
                            key={c.id}
                            type="button"
                            onMouseDown={(e) => {
                              e.preventDefault();
                              setSelectedCondominioId(String(c.id));
                              setCondoDropdownOpen(false);
                              setCondoSearch('');
                            }}
                            className={`w-full text-left px-3 py-2 text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                              isSelected
                                ? 'bg-emerald-50 text-emerald-800 font-semibold'
                                : 'text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            <span className="truncate">{c.nome}</span>
                            {isSelected && <Check className="w-3.5 h-3.5 shrink-0 text-emerald-600" />}
                          </button>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Período (padrão: primeiro ao último dia do mês anterior) */}
        <div className="space-y-2">
          <label className="block text-xs font-bold text-slate-700">
            Período de Apuração (Mês Completo)
          </label>
          <div className="grid grid-cols-2 gap-2.5 max-w-md">
            <div>
              <span className="block text-[11px] text-slate-500 mb-1">Data inicial</span>
              <input
                type="date"
                value={dataInicio}
                onChange={(e) => setDataInicio(e.target.value)}
                disabled={generating}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:bg-white disabled:opacity-50"
              />
            </div>
            <div>
              <span className="block text-[11px] text-slate-500 mb-1">Data final</span>
              <input
                type="date"
                value={dataFim}
                onChange={(e) => setDataFim(e.target.value)}
                disabled={generating}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:bg-white disabled:opacity-50"
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            <button
              type="button"
              onClick={handleSetMesAnterior}
              disabled={generating}
              className="px-2.5 py-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
            >
              Mês anterior (Padrão)
            </button>
            <button
              type="button"
              onClick={handleSetDoisMesesAtras}
              disabled={generating}
              className="px-2.5 py-1 text-[11px] font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
            >
              2 meses atrás
            </button>
            <button
              type="button"
              onClick={handleSetMesAtual}
              disabled={generating}
              className="px-2.5 py-1 text-[11px] font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
            >
              Mês atual
            </button>
          </div>
        </div>

        {/* Barra de Ações e Exportação */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pt-3 border-t border-slate-100">
          <div className="flex items-center gap-2 text-xs text-slate-600">
            <Building2 className="w-4 h-4 text-slate-400 shrink-0" />
            <span>
              <strong>
                {scopeMode === 'unico'
                  ? currentSelectedCond?.nome || 'Condomínio selecionado'
                  : `${condominiosOficiais.length} condomínios`}
              </strong>{' '}
              • <Calendar className="w-3.5 h-3.5 inline -mt-0.5 text-slate-400" />{' '}
              <strong>{periodoFormatado}</strong>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {generating ? (
              <button
                type="button"
                onClick={cancelarConsulta}
                className="px-4 py-2.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-xl shadow-xs transition-colors flex items-center gap-2 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                <span>Cancelar ({percentProgress}%)</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => executarConsulta()}
                className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl shadow-xs transition-colors flex items-center gap-2 cursor-pointer"
              >
                <Play className="w-4 h-4" />
                <span>Consultar Fundo de Reserva</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleBaixarPdf}
              disabled={generating || visibleItems.length === 0}
              className="px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              <FileText className="w-4 h-4" />
              <span>Baixar PDF</span>
            </button>

            <button
              type="button"
              onClick={handleBaixarExcel}
              disabled={generating || visibleItems.length === 0}
              className="px-4 py-2.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs font-bold rounded-xl transition-colors flex items-center gap-2 cursor-pointer disabled:opacity-40"
            >
              <Download className="w-4 h-4" />
              <span>Baixar Excel (.xlsx)</span>
            </button>
          </div>
        </div>

        {/* Barra de Progresso */}
        {generating && (
          <div className="p-4 bg-slate-900 text-white rounded-xl space-y-2">
            <div className="flex items-center justify-between text-xs font-semibold">
              <span className="flex items-center gap-2 text-emerald-400">
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                <span>Consultando arrecadações...</span>
              </span>
              <span>
                {progress.processed} / {progress.total} ({percentProgress}%)
              </span>
            </div>
            <div className="w-full bg-slate-800 rounded-full h-1.5 overflow-hidden">
              <div
                className="bg-emerald-500 h-full transition-colors duration-200"
                style={{ width: `${percentProgress}%` }}
              />
            </div>
            <p className="text-[11px] text-slate-400 truncate">{progress.currentNome}</p>
          </div>
        )}

        {/* Reconsultar falhas */}
        {!generating && failedCondIds.length > 0 && (
          <div className="flex items-center justify-between gap-3 p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900">
            <span>
              {failedCondIds.length}{' '}
              {failedCondIds.length === 1
                ? 'condomínio não pôde ser consultado.'
                : 'condomínios não puderam ser consultados.'}
            </span>
            <button
              type="button"
              onClick={handleReconsultarFalhas}
              className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold rounded-lg cursor-pointer shrink-0"
            >
              Tentar novamente
            </button>
          </div>
        )}

        {/* Erro */}
        {errorMsg && (
          <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl flex items-start gap-2.5 text-xs text-rose-800">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <p>{errorMsg}</p>
          </div>
        )}
      </div>

      {/* =====================================================================
          RESULTADOS
         ===================================================================== */}
      {visibleItems.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-xs space-y-5">
          {/* Cabeçalho do Resultado + KPI */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Arrecadações de Fundo de Reserva de {periodoFormatado}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {ativos.length}{' '}
                {ativos.length === 1 ? 'condomínio' : 'condomínios'} com arrecadação no período
              </p>
              {lastDownloadedFile && (
                <div className="mt-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-semibold">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Arquivo salvo: {lastDownloadedFile}</span>
                </div>
              )}
            </div>

            <div className="px-4 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-right min-w-[180px]">
              <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-700">
                Total Geral
              </div>
              <div className="text-lg font-bold font-mono text-emerald-950">
                {formatCurrency(totalGeralVisivel)}
              </div>
            </div>
          </div>

          {/* Navegação por Abas */}
          <div className="inline-flex flex-wrap items-center gap-1 bg-slate-100 p-1 rounded-xl">
            <button
              type="button"
              onClick={() => setActiveTab('consolidado')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer ${
                activeTab === 'consolidado'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>Consolidado ({ativos.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('por_vencimento')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer ${
                activeTab === 'por_vencimento'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Por Mês de Vencimento</span>
            </button>
          </div>

          {/* ABA 1: CONSOLIDADO */}
          {activeTab === 'consolidado' && (
            <>
              {ativos.length === 0 ? (
                <p className="text-xs text-slate-500 py-6 text-center bg-slate-50 rounded-xl border border-slate-200">
                  {generating
                    ? 'Carregando condomínios com arrecadação...'
                    : 'Nenhum condomínio teve arrecadação de Fundo de Reserva no período informado.'}
                </p>
              ) : (
                <div
                  className={`grid grid-cols-1 ${
                    columns.length > 1 ? 'lg:grid-cols-2' : ''
                  } gap-4`}
                >
                  {columns.map((colItems, colIdx) => (
                    <div
                      key={colIdx}
                      className="border border-slate-200 rounded-xl overflow-hidden self-start min-w-0"
                    >
                      <table className="w-full table-fixed text-left text-xs divide-y divide-slate-200">
                        <colgroup>
                          <col />
                          <col className="w-[136px]" />
                        </colgroup>
                        <thead className="bg-slate-50 text-[11px] font-bold text-slate-600">
                          <tr>
                            <th className="px-3.5 py-2.5">Condomínio</th>
                            <th className="px-3.5 py-2.5 text-right whitespace-nowrap">
                              Valor Arrecadado
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 bg-white">
                          {colItems.map((cond) => {
                            const detalhes = (cond.tiposFundoReserva || []).filter(
                              (t) => Math.abs(t.valor) >= 0.004
                            );
                            const hasMultiple = detalhes.length > 1;
                            const isExpanded = expandedCondId === cond.idCondominio;
                            return (
                              <React.Fragment key={cond.idCondominio}>
                                <tr
                                  onClick={() =>
                                    hasMultiple &&
                                    setExpandedCondId(isExpanded ? null : cond.idCondominio)
                                  }
                                  className={
                                    hasMultiple
                                      ? 'cursor-pointer hover:bg-slate-50'
                                      : 'hover:bg-slate-50/50'
                                  }
                                >
                                  <td className="px-3.5 py-2.5 font-medium text-slate-800 align-top">
                                    <div className="flex items-start gap-1.5 min-w-0">
                                      <span
                                        className="leading-snug break-words"
                                        title={cond.condominioNome}
                                      >
                                        {cond.condominioNome}
                                      </span>
                                      {hasMultiple && (
                                        <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-slate-500 shrink-0 mt-0.5">
                                          ({detalhes.length} meses)
                                          {isExpanded ? (
                                            <ChevronUp className="w-3 h-3" />
                                          ) : (
                                            <ChevronDown className="w-3 h-3" />
                                          )}
                                        </span>
                                      )}
                                    </div>
                                  </td>
                                  <td className="px-3.5 py-2.5 text-right font-mono tabular-nums font-semibold text-emerald-700 whitespace-nowrap align-top">
                                    {formatCurrency(cond.totalGrupoSaldo3)}
                                  </td>
                                </tr>
                                {isExpanded && hasMultiple && (
                                  <tr className="bg-slate-50/80">
                                    <td colSpan={2} className="px-3.5 py-2">
                                      <div className="rounded-lg border border-slate-200 bg-white divide-y divide-slate-100">
                                        {detalhes.map((t, idx) => (
                                          <div
                                            key={idx}
                                            className="px-2.5 py-1.5 flex items-center justify-between gap-3 text-[11px] text-slate-600"
                                          >
                                            <div className="min-w-0 truncate">
                                              <span>{t.tipo || 'Fundo de Reserva'}</span>
                                              {t.mesVencimento && (
                                                <span className="ml-2 font-mono text-[10px] text-slate-400">
                                                  Venc. {t.mesVencimento}
                                                </span>
                                              )}
                                            </div>
                                            <span className="font-mono tabular-nums font-semibold text-emerald-700 whitespace-nowrap shrink-0">
                                              {formatCurrency(t.valor)}
                                            </span>
                                          </div>
                                        ))}
                                      </div>
                                    </td>
                                  </tr>
                                )}
                              </React.Fragment>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {/* ABA 2: POR MÊS DE VENCIMENTO */}
          {activeTab === 'por_vencimento' && (
            <>
              {ativos.length === 0 ? (
                <p className="text-xs text-slate-500 py-6 text-center bg-slate-50 rounded-xl border border-slate-200">
                  Nenhuma arrecadação de Fundo de Reserva encontrada no período.
                </p>
              ) : (
                <div className="space-y-3 max-h-[38rem] overflow-y-auto pr-1">
                  {ativos.map((cond) => {
                    const detalhes = (cond.tiposFundoReserva || []).filter(
                      (t) => Math.abs(t.valor) >= 0.004
                    );
                    return (
                      <div
                        key={cond.idCondominio}
                        className="border border-slate-200 rounded-xl overflow-hidden bg-white"
                      >
                        <div className="px-4 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-3">
                          <span className="text-xs font-bold text-slate-800 truncate">
                            {cond.condominioNome}
                          </span>
                          <span className="text-xs font-mono font-bold text-emerald-700 whitespace-nowrap">
                            {formatCurrency(cond.totalGrupoSaldo3)}
                          </span>
                        </div>
                        <div className="divide-y divide-slate-100">
                          {detalhes.length === 0 ? (
                            <div className="px-4 py-2 text-xs flex items-center justify-between">
                              <span className="text-slate-600">Fundo de Reserva</span>
                              <span className="font-mono font-semibold text-emerald-700">
                                {formatCurrency(cond.totalGrupoSaldo3)}
                              </span>
                            </div>
                          ) : (
                            detalhes.map((t, idx) => (
                              <div
                                key={idx}
                                className="px-4 py-2 text-xs flex items-center justify-between gap-3"
                              >
                                <div className="min-w-0 flex-1 flex items-center gap-2">
                                  <span className="text-slate-700 truncate">
                                    {t.tipo || 'Fundo de Reserva'}
                                  </span>
                                  {t.mesVencimento && (
                                    <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-mono text-[10px] shrink-0">
                                      Venc. {t.mesVencimento}
                                    </span>
                                  )}
                                </div>
                                <div className="flex items-center gap-4 shrink-0">
                                  <span className="text-[11px] text-slate-400">
                                    {t.quantidade} lanç.
                                  </span>
                                  <span className="font-mono tabular-nums font-semibold text-emerald-700 min-w-[96px] text-right">
                                    {formatCurrency(t.valor)}
                                  </span>
                                </div>
                              </div>
                            ))
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {/* Rodapé Total Geral */}
          {ativos.length > 0 && (
            <div className="px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-between">
              <span className="text-xs font-bold text-emerald-900">Total Geral</span>
              <span className="text-sm font-bold font-mono text-emerald-900">
                {formatCurrency(totalGeralVisivel)}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
