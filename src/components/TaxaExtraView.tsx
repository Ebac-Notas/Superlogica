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
  Sparkles,
  Search,
  X,
  Check,
  AlertTriangle,
  ArrowRight,
} from 'lucide-react';
import {
  CondominioItem,
  OutraReceitaCategoria,
  RelatorioFundoReservaItem,
  RelatorioTaxaExtraTesteCondominio,
} from '../types';
import { fetchRelatorioTaxaExtraOtimizado } from '../lib/superlogica';
import {
  exportTaxaExtraPdf,
  exportTaxaExtraPorTipoPdf,
  exportTaxaExtraTesteExcel,
  groupTaxaExtraTipos,
} from '../lib/relatorio004bExport';
import { filterAndSortCondominios, isTestCondominio888 } from '../lib/stringUtils';

interface TaxaExtraViewProps {
  sessionToken: string;
  condominios: CondominioItem[];
  activeCondominioId?: string;
}

type ResultTab = 'consolidado' | 'por_tipo' | 'outras_especiais' | 'alertas';
type PdfExportKind = 'simples' | 'por_tipo';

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

function getCiclo16a15(baseDate: Date, offsetMonths = 0): { inicio: string; fim: string } {
  const endMonthOffset = baseDate.getDate() >= 15 ? offsetMonths : offsetMonths - 1;
  const endDate = new Date(baseDate.getFullYear(), baseDate.getMonth() + endMonthOffset, 15);
  const startDate = new Date(endDate.getFullYear(), endDate.getMonth() - 1, 16);
  return { inicio: toIsoDate(startDate), fim: toIsoDate(endDate) };
}

export const TaxaExtraView: React.FC<TaxaExtraViewProps> = ({
  sessionToken,
  condominios = [],
  activeCondominioId,
}) => {
  const initialCycle = getCiclo16a15(new Date(), 0);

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

  const [dataInicio, setDataInicio] = useState<string>(initialCycle.inicio);
  const [dataFim, setDataFim] = useState<string>(initialCycle.fim);
  const [scopeMode, setScopeMode] = useState<'todos' | 'unico'>(() =>
    initialGlobalCondo ? 'unico' : 'todos'
  );
  const [selectedCondominioId, setSelectedCondominioId] = useState<string>(initialGlobalCondo);
  const lastSyncedGlobalCondoRef = useRef<string>(initialGlobalCondo);
  const [condoSearch, setCondoSearch] = useState<string>('');
  const [condoDropdownOpen, setCondoDropdownOpen] = useState<boolean>(false);
  const condoPickerRef = useRef<HTMLDivElement | null>(null);
  const [pdfKind, setPdfKind] = useState<PdfExportKind>('simples');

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

  useEffect(() => {
    if (!condoDropdownOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (condoPickerRef.current && !condoPickerRef.current.contains(e.target as Node)) {
        setCondoDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [condoDropdownOpen]);

  const filteredCondominios = useMemo(
    () => filterAndSortCondominios(condominiosOficiais, condoSearch),
    [condominiosOficiais, condoSearch]
  );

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

  const [streamItems, setStreamItems] = useState<RelatorioTaxaExtraTesteCondominio[]>([]);
  const [failedCondIds, setFailedCondIds] = useState<string[]>([]);
  const [lastDownloadedFile, setLastDownloadedFile] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<ResultTab>('consolidado');
  const [categoriaEspecialFiltro, setCategoriaEspecialFiltro] = useState<
    'todas' | OutraReceitaCategoria
  >('todas');
  const [expandedCondId, setExpandedCondId] = useState<string | null>(null);

  const periodoFormatado = `${formatDateBr(dataInicio)} a ${formatDateBr(dataFim)}`;

  const handleSetCicloAtual = () => {
    const c = getCiclo16a15(new Date(), 0);
    setDataInicio(c.inicio);
    setDataFim(c.fim);
  };

  const handleSetCicloAnterior = () => {
    const c = getCiclo16a15(new Date(), -1);
    setDataInicio(c.inicio);
    setDataFim(c.fim);
  };

  const handleSetMesAnterior = () => {
    const ref = new Date();
    const first = new Date(ref.getFullYear(), ref.getMonth() - 1, 1);
    const last = new Date(ref.getFullYear(), ref.getMonth(), 0);
    setDataInicio(toIsoDate(first));
    setDataFim(toIsoDate(last));
  };

  const handleSetMesAtual = () => {
    const ref = new Date();
    const first = new Date(ref.getFullYear(), ref.getMonth(), 1);
    const last = new Date(ref.getFullYear(), ref.getMonth() + 1, 0);
    setDataInicio(toIsoDate(first));
    setDataFim(toIsoDate(last));
  };

  const targetCondominiosList = () => {
    if (scopeMode === 'unico') {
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
      currentNome: 'Consultando arrecadações...',
    });

    try {
      const summary = await fetchRelatorioTaxaExtraOtimizado(sessionToken, {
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
            let next: RelatorioTaxaExtraTesteCondominio[];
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
        setErrorMsg(err?.message || 'Ocorreu um erro ao consultar as arrecadações.');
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

  const taxaExtraAtivos = useMemo(
    () => visibleItems.filter((it) => it.totalTaxaExtra > 0.004),
    [visibleItems]
  );

  const totalTaxaExtraVisivel = useMemo(
    () => Number(taxaExtraAtivos.reduce((acc, it) => acc + it.totalTaxaExtra, 0).toFixed(2)),
    [taxaExtraAtivos]
  );

  const taxaExtraColumns = useMemo(() => {
    if (taxaExtraAtivos.length <= 12) return [taxaExtraAtivos];
    const mid = Math.ceil(taxaExtraAtivos.length / 2);
    return [taxaExtraAtivos.slice(0, mid), taxaExtraAtivos.slice(mid)];
  }, [taxaExtraAtivos]);

  const especiaisAtivos = useMemo(() => {
    return visibleItems
      .map((cond) => {
        const filtered =
          categoriaEspecialFiltro === 'todas'
            ? cond.outrasReceitasEspeciais
            : cond.outrasReceitasEspeciais.filter((e) => e.categoria === categoriaEspecialFiltro);
        const total = Number(filtered.reduce((acc, e) => acc + e.valor, 0).toFixed(2));
        return { cond, linhas: filtered, total };
      })
      .filter((entry) => entry.linhas.length > 0 && Math.abs(entry.total) > 0.004);
  }, [visibleItems, categoriaEspecialFiltro]);

  const totalOutrasEspeciaisVisivel = useMemo(
    () => Number(especiaisAtivos.reduce((acc, e) => acc + e.total, 0).toFixed(2)),
    [especiaisAtivos]
  );

  const alertasCondos = useMemo(
    () =>
      visibleItems
        .filter((it) => (it.alertasDivergencia?.length || 0) > 0)
        .sort((a, b) => Math.abs(b.diferencaAlerta || 0) - Math.abs(a.diferencaAlerta || 0)),
    [visibleItems]
  );

  const totalAlertasLancamentos = useMemo(
    () =>
      alertasCondos.reduce(
        (acc, c) =>
          acc + (c.alertasDivergencia || []).reduce((s, al) => s + (al.quantidade || 1), 0),
        0
      ),
    [alertasCondos]
  );

  const totalValorForaGrupo2 = useMemo(
    () =>
      Number(
        alertasCondos
          .reduce(
            (acc, c) =>
              acc +
              (c.alertasDivergencia || [])
                .filter((al) => al.tipoAlerta === 'fora_grupo_extraordinario')
                .reduce((s, al) => s + al.valor, 0),
            0
          )
          .toFixed(2)
      ),
    [alertasCondos]
  );

  const totalValorNaoExtraNoGrupo2 = useMemo(
    () =>
      Number(
        alertasCondos
          .reduce(
            (acc, c) =>
              acc +
              (c.alertasDivergencia || [])
                .filter((al) => al.tipoAlerta === 'nao_extraordinario_no_grupo_2')
                .reduce((s, al) => s + al.valor, 0),
            0
          )
          .toFixed(2)
      ),
    [alertasCondos]
  );

  const handleBaixarPdfSelecionado = () => {
    if (visibleItems.length === 0) return;
    if (pdfKind === 'por_tipo') {
      const filename = exportTaxaExtraPorTipoPdf(visibleItems, { periodoFormatado });
      setLastDownloadedFile(filename);
      return;
    }

    const compat: RelatorioFundoReservaItem[] = visibleItems.map((it) => ({
      idCondominio: it.idCondominio,
      condominioNome: it.condominioNome,
      cnpj: it.cnpj,
      mesSelecionado: periodoFormatado,
      periodoLabel: periodoFormatado,
      grupoSaldo: 'extraordinario',
      grupoSaldoNome: 'Extraordinário',
      valorTotalArrecadado: it.totalTaxaExtra,
      totalReceitas: it.totalTaxaExtra,
      totalDespesas: 0,
      saldoPeriodo: it.totalTaxaExtra,
    }));
    const filename = exportTaxaExtraPdf(compat, { periodoFormatado });
    setLastDownloadedFile(filename);
  };

  const handleBaixarExcel = () => {
    if (visibleItems.length === 0) return;
    const filename = exportTaxaExtraTesteExcel(visibleItems, {
      periodoFormatado,
      ocultarCondominioTeste: true,
    });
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
            <FileSpreadsheet className="w-5 h-5" />
          </div>
          <div className="flex-1 min-w-0">
            <h1 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight">
              Taxa Extra
            </h1>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              Arrecadações de Taxa Extra consolidadas, separadas por tipo e receitas de espaços/aluguéis no período informado.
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

        {/* Período */}
        <div className="space-y-2">
          <label className="block text-xs font-bold text-slate-700">
            Período de Arrecadação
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
              onClick={handleSetCicloAtual}
              disabled={generating}
              className="px-2.5 py-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
            >
              16 a 15 (Atual)
            </button>
            <button
              type="button"
              onClick={handleSetCicloAnterior}
              disabled={generating}
              className="px-2.5 py-1 text-[11px] font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
            >
              16 a 15 (Anterior)
            </button>
            <button
              type="button"
              onClick={handleSetMesAnterior}
              disabled={generating}
              className="px-2.5 py-1 text-[11px] font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
            >
              Mês anterior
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
                <span>Consultar Taxa Extra</span>
              </button>
            )}

            {/* Seletor de modelo do PDF + Botão Baixar PDF */}
            <div className="flex items-center rounded-xl border border-slate-300 bg-white overflow-hidden">
              <select
                value={pdfKind}
                onChange={(e) => setPdfKind(e.target.value as PdfExportKind)}
                disabled={generating}
                aria-label="Modelo do PDF"
                className="px-3 py-2.5 text-xs font-semibold text-slate-700 bg-slate-50 border-r border-slate-300 focus:outline-none cursor-pointer disabled:opacity-50"
              >
                <option value="simples">Taxa Extra Simples</option>
                <option value="por_tipo">Taxa Extra Por Tipo</option>
              </select>
              <button
                type="button"
                onClick={handleBaixarPdfSelecionado}
                disabled={generating || visibleItems.length === 0}
                className="px-3.5 py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
              >
                <FileText className="w-4 h-4" />
                <span>Baixar PDF</span>
              </button>
            </div>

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

        {/* Barra de Progresso Limpa */}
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

        {/* Reconsultar falhas somente se algum condomínio falhou */}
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
          RESULTADOS ORGANIZADOS
         ===================================================================== */}
      {visibleItems.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-xs space-y-5">
          {/* Cabeçalho do Resultado + KPIs */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Arrecadações de Taxa Extra de {periodoFormatado}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {taxaExtraAtivos.length}{' '}
                {taxaExtraAtivos.length === 1 ? 'condomínio' : 'condomínios'} com Taxa Extra •{' '}
                {especiaisAtivos.length} com Salão e Aluguéis
              </p>
              {lastDownloadedFile && (
                <div className="mt-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-semibold">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Arquivo salvo: {lastDownloadedFile}</span>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="px-4 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-right min-w-[165px]">
                <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-700">
                  Total Taxa Extra
                </div>
                <div className="text-lg font-bold font-mono text-emerald-950">
                  {formatCurrency(totalTaxaExtraVisivel)}
                </div>
              </div>
              <div className="px-4 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-right min-w-[165px]">
                <div className="text-[10px] font-bold uppercase tracking-wider text-amber-800">
                  Salão e Aluguéis
                </div>
                <div className="text-lg font-bold font-mono text-amber-950">
                  {formatCurrency(totalOutrasEspeciaisVisivel)}
                </div>
              </div>
            </div>
          </div>

          {/* Navegação por Abas */}
          <div className="flex flex-wrap items-center justify-between gap-3">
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
                <span>Consolidado ({taxaExtraAtivos.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('por_tipo')}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer ${
                  activeTab === 'por_tipo'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                <span>Por Tipo</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('outras_especiais')}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer ${
                  activeTab === 'outras_especiais'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Salão e Aluguéis ({especiaisAtivos.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('alertas')}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer ${
                  activeTab === 'alertas'
                    ? alertasCondos.length > 0
                      ? 'bg-amber-600 text-white shadow-xs'
                      : 'bg-white text-slate-900 shadow-xs'
                    : alertasCondos.length > 0
                    ? 'text-amber-700 hover:text-amber-900 bg-amber-50/80'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>Alertas ({alertasCondos.length})</span>
              </button>
            </div>

            {activeTab === 'outras_especiais' && (
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: 'todas', label: 'Todas' },
                    { id: 'salao_espacos', label: 'Salão / Espaços' },
                    { id: 'alugueis_locacoes', label: 'Aluguéis' },
                    { id: 'garagem_vagas', label: 'Garagem / Vagas' },
                    { id: 'outras_1_3', label: 'Outras' },
                  ] as const
                ).map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setCategoriaEspecialFiltro(cat.id)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                      categoriaEspecialFiltro === cat.id
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* ABA 1: TAXA EXTRA CONSOLIDADO (2 COLUNAS LIMPAS) */}
          {activeTab === 'consolidado' && (
            <>
              {taxaExtraAtivos.length === 0 ? (
                <p className="text-xs text-slate-500 py-6 text-center bg-slate-50 rounded-xl border border-slate-200">
                  {generating
                    ? 'Carregando condomínios com arrecadação...'
                    : 'Nenhum condomínio teve arrecadação de Taxa Extra no período informado.'}
                </p>
              ) : (
                <div
                  className={`grid grid-cols-1 ${
                    taxaExtraColumns.length > 1 ? 'lg:grid-cols-2' : ''
                  } gap-4`}
                >
                  {taxaExtraColumns.map((colItems, colIdx) => (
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
                            const groups = groupTaxaExtraTipos(cond.tiposTaxaExtra);
                            const totalRows = groups.reduce((acc, g) => acc + g.items.length, 0);
                            const hasMultiple = totalRows > 1;
                            const isExpanded = expandedCondId === cond.idCondominio;
                            const badgeLabel =
                              groups.length > 1
                                ? `${groups.length} tipos`
                                : `${totalRows} meses`;
                            return (
                              <React.Fragment key={cond.idCondominio}>
                                <tr
                                  onClick={() =>
                                    hasMultiple &&
                                    setExpandedCondId(isExpanded ? null : cond.idCondominio)
                                  }
                                  className={`${
                                    hasMultiple ? 'cursor-pointer hover:bg-slate-50' : 'hover:bg-slate-50/50'
                                  }`}
                                >
                                  <td className="px-3.5 py-2.5 font-medium text-slate-800 align-top">
                                    <div className="flex items-start gap-1.5 min-w-0">
                                      <span className="leading-snug break-words" title={cond.condominioNome}>
                                        {cond.condominioNome}
                                      </span>
                                      {hasMultiple && (
                                        <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-slate-500 shrink-0 mt-0.5">
                                          ({badgeLabel})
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
                                    {formatCurrency(cond.totalTaxaExtra)}
                                  </td>
                                </tr>
                                {isExpanded && hasMultiple && (
                                  <tr className="bg-slate-50/80">
                                    <td colSpan={2} className="px-3.5 py-2.5">
                                      <div className="space-y-2">
                                        {groups.map((g) => {
                                          if (!g.hasMultipleMonths) {
                                            const t = g.items[0];
                                            const m = String(t.mesVencimento || '').match(/^(\d{2})\/(\d{4})$/);
                                            const vencYm = m ? `${m[2]}-${m[1]}` : '';
                                            const isAtrasado = Boolean(vencYm && dataInicio && vencYm < dataInicio.slice(0, 7));
                                            return (
                                              <div
                                                key={g.key}
                                                className="flex items-start justify-between gap-3 text-[11px] text-slate-600 px-1"
                                              >
                                                <div className="min-w-0 leading-snug break-words">
                                                  <span>{t.tipo}</span>
                                                  {t.mesVencimento && (
                                                    <span
                                                      className={`ml-2 font-mono text-[10px] ${
                                                        isAtrasado
                                                          ? 'text-amber-700 font-semibold'
                                                          : 'text-slate-400'
                                                      }`}
                                                    >
                                                      Venc. {t.mesVencimento}
                                                    </span>
                                                  )}
                                                </div>
                                                <span className="font-mono tabular-nums font-semibold text-emerald-700 whitespace-nowrap shrink-0">
                                                  {formatCurrency(t.valor)}
                                                </span>
                                              </div>
                                            );
                                          }

                                          return (
                                            <div
                                              key={g.key}
                                              className="rounded-lg border border-emerald-200/80 bg-white overflow-hidden"
                                            >
                                              <div className="divide-y divide-slate-100">
                                                {g.items.map((t, idx) => {
                                                  const m = String(t.mesVencimento || '').match(/^(\d{2})\/(\d{4})$/);
                                                  const vencYm = m ? `${m[2]}-${m[1]}` : '';
                                                  const isAtrasado = Boolean(vencYm && dataInicio && vencYm < dataInicio.slice(0, 7));
                                                  return (
                                                    <div
                                                      key={idx}
                                                      className="px-2.5 py-1.5 flex items-start justify-between gap-3 text-[11px] text-slate-600"
                                                    >
                                                      <div className="min-w-0 leading-snug break-words">
                                                        <span className={idx > 0 ? 'text-slate-400' : 'text-slate-700'}>
                                                          {t.tipo}
                                                        </span>
                                                        {t.mesVencimento && (
                                                          <span
                                                            className={`ml-2 font-mono text-[10px] ${
                                                              isAtrasado
                                                                ? 'text-amber-700 font-semibold'
                                                                : 'text-slate-400'
                                                            }`}
                                                          >
                                                            Venc. {t.mesVencimento}
                                                          </span>
                                                        )}
                                                      </div>
                                                      <span className="font-mono tabular-nums text-slate-600 whitespace-nowrap shrink-0">
                                                        {formatCurrency(t.valor)}
                                                      </span>
                                                    </div>
                                                  );
                                                })}
                                              </div>
                                              <div className="px-2.5 py-1.5 bg-emerald-50/90 border-t border-emerald-200/80 flex items-center justify-between gap-3 text-[11px]">
                                                <span className="font-bold text-emerald-900">
                                                  Total da taxa ({g.items.length} meses)
                                                </span>
                                                <span className="font-mono tabular-nums font-bold text-emerald-800 whitespace-nowrap shrink-0">
                                                  {formatCurrency(g.totalValor)}
                                                </span>
                                              </div>
                                            </div>
                                          );
                                        })}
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

          {/* ABA 2: TAXA EXTRA POR TIPO (AGRUPADO POR CONDOMÍNIO, COM SUBTOTAL POR TAXA QUANDO HÁ MAIS DE UM MÊS) */}
          {activeTab === 'por_tipo' && (
            <>
              {taxaExtraAtivos.length === 0 ? (
                <p className="text-xs text-slate-500 py-6 text-center bg-slate-50 rounded-xl border border-slate-200">
                  Nenhuma arrecadação de Taxa Extra encontrada no período.
                </p>
              ) : (
                <div className="space-y-3 max-h-[38rem] overflow-y-auto pr-1">
                  {taxaExtraAtivos.map((cond) => {
                    const groups = groupTaxaExtraTipos(cond.tiposTaxaExtra);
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
                            {formatCurrency(cond.totalTaxaExtra)}
                          </span>
                        </div>
                        <div className="divide-y divide-slate-200/80">
                          {groups.map((g) => {
                            if (!g.hasMultipleMonths) {
                              const t = g.items[0];
                              const m = String(t.mesVencimento || '').match(/^(\d{2})\/(\d{4})$/);
                              const vencYm = m ? `${m[2]}-${m[1]}` : '';
                              const isAtrasado = Boolean(vencYm && dataInicio && vencYm < dataInicio.slice(0, 7));
                              return (
                                <div
                                  key={g.key}
                                  className="px-4 py-2 flex items-center justify-between gap-4 text-xs hover:bg-slate-50/60"
                                >
                                  <span className="text-slate-700 font-medium leading-snug break-words min-w-0">
                                    {t.tipo}
                                  </span>
                                  <div className="flex items-center gap-4 shrink-0">
                                    <span
                                      className={`text-[11px] font-mono tabular-nums whitespace-nowrap min-w-[78px] text-right ${
                                        isAtrasado
                                          ? 'text-amber-700 font-semibold'
                                          : 'text-slate-500'
                                      }`}
                                      title={
                                        isAtrasado
                                          ? 'Mês de vencimento anterior ao período selecionado'
                                          : 'Mês de vencimento da cobrança'
                                      }
                                    >
                                      {t.mesVencimento ? `Venc. ${t.mesVencimento}` : '—'}
                                    </span>
                                    <span className="text-[11px] text-slate-400 font-mono min-w-[54px] text-right">
                                      {t.quantidade} lanç.
                                    </span>
                                    <span className="font-mono font-semibold text-emerald-700 min-w-[96px] text-right">
                                      {formatCurrency(t.valor)}
                                    </span>
                                  </div>
                                </div>
                              );
                            }

                            return (
                              <div key={g.key} className="border-l-[3px] border-l-emerald-500 bg-slate-50/30">
                                <div className="divide-y divide-slate-100">
                                  {g.items.map((t, idx) => {
                                    const m = String(t.mesVencimento || '').match(/^(\d{2})\/(\d{4})$/);
                                    const vencYm = m ? `${m[2]}-${m[1]}` : '';
                                    const isAtrasado = Boolean(vencYm && dataInicio && vencYm < dataInicio.slice(0, 7));
                                    return (
                                      <div
                                        key={idx}
                                        className="pl-3.5 pr-4 py-2 flex items-center justify-between gap-4 text-xs hover:bg-slate-50/80"
                                      >
                                        <span
                                          className={`leading-snug break-words min-w-0 ${
                                            idx === 0
                                              ? 'text-slate-700 font-medium'
                                              : 'text-slate-500 font-normal'
                                          }`}
                                        >
                                          {t.tipo}
                                        </span>
                                        <div className="flex items-center gap-4 shrink-0">
                                          <span
                                            className={`text-[11px] font-mono tabular-nums whitespace-nowrap min-w-[78px] text-right ${
                                              isAtrasado
                                                ? 'text-amber-700 font-semibold'
                                                : 'text-slate-500'
                                            }`}
                                            title={
                                              isAtrasado
                                                ? 'Mês de vencimento anterior ao período selecionado'
                                                : 'Mês de vencimento da cobrança'
                                            }
                                          >
                                            {t.mesVencimento ? `Venc. ${t.mesVencimento}` : '—'}
                                          </span>
                                          <span className="text-[11px] text-slate-400 font-mono min-w-[54px] text-right">
                                            {t.quantidade} lanç.
                                          </span>
                                          <span className="font-mono font-normal text-slate-600 min-w-[96px] text-right">
                                            {formatCurrency(t.valor)}
                                          </span>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                                <div className="pl-3.5 pr-4 py-2 bg-emerald-50/85 border-t border-emerald-200/80 flex items-center justify-between gap-4 text-xs">
                                  <span className="font-bold text-emerald-900">
                                    Total da taxa ({g.items.length} meses)
                                  </span>
                                  <div className="flex items-center gap-4 shrink-0">
                                    <span className="min-w-[78px]" />
                                    <span className="text-[11px] text-emerald-800 font-mono font-semibold min-w-[54px] text-right">
                                      {g.totalQuantidade} lanç.
                                    </span>
                                    <span className="font-mono font-bold text-emerald-800 min-w-[96px] text-right">
                                      {formatCurrency(g.totalValor)}
                                    </span>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {/* ABA 3: SALÃO, ALUGUÉIS E ESPAÇOS (AGRUPADO POR CONDOMÍNIO, SEM REPETIÇÃO E SEM COLUNA CONTA) */}
          {activeTab === 'outras_especiais' && (
            <>
              {especiaisAtivos.length === 0 ? (
                <p className="text-xs text-slate-500 py-6 text-center bg-slate-50 rounded-xl border border-slate-200">
                  Nenhuma receita de salão, aluguéis ou garagem encontrada para este filtro.
                </p>
              ) : (
                <div className="space-y-2.5 max-h-[38rem] overflow-y-auto pr-1">
                  {especiaisAtivos.map(({ cond, linhas, total }) => (
                    <div
                      key={cond.idCondominio}
                      className="border border-slate-200 rounded-xl overflow-hidden bg-white"
                    >
                      <div className="px-4 py-2 bg-slate-50 border-b border-slate-100 flex items-center justify-between gap-3">
                        <span className="text-xs font-bold text-slate-800 truncate">
                          {cond.condominioNome}
                        </span>
                        <span className="text-xs font-mono font-bold text-amber-800 whitespace-nowrap">
                          {formatCurrency(total)}
                        </span>
                      </div>
                      <div className="divide-y divide-slate-100">
                        {linhas.map((esp, idx) => (
                          <div
                            key={idx}
                            className="px-4 py-2 flex items-center justify-between gap-3 text-xs hover:bg-slate-50/60"
                          >
                            <div className="flex items-start gap-2.5 min-w-0">
                              <span className="text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-200/80 px-2 py-0.5 rounded-md shrink-0">
                                {esp.categoriaLabel}
                              </span>
                              <span className="text-slate-700 font-medium break-words leading-snug" title={esp.tipo}>
                                {esp.tipo}
                              </span>
                            </div>
                            <div className="flex items-center gap-4 shrink-0">
                              <span className="text-[11px] text-slate-400 font-mono">
                                {esp.quantidade} lanç.
                              </span>
                              <span className="font-mono font-semibold text-slate-800 min-w-[96px] text-right whitespace-nowrap">
                                {formatCurrency(esp.valor)}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {/* ABA 4: ALERTAS DE DIVERGÊNCIA (CONFRONTO GRUPO EXTRAORDINÁRIO 015A × COMPOSIÇÃO POR CONTA W004B) */}
          {activeTab === 'alertas' && (
            <div className="space-y-4">
              {alertasCondos.length === 0 ? (
                <div className="p-6 rounded-xl bg-emerald-50/70 border border-emerald-200 flex items-center gap-3 text-xs text-emerald-900">
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                  <div>
                    <p className="font-bold">Nenhuma divergência encontrada no período</p>
                    <p className="text-emerald-800/90 mt-0.5">
                      Todos os lançamentos de Taxa Extra e Fundo de Obras estão consistentes entre o Grupo Extraordinário (015A) e as contas/composições das cobranças (W004B).
                    </p>
                  </div>
                </div>
              ) : (
                <>
                  {/* Resumo dos Alertas */}
                  <div className="p-4 rounded-xl bg-amber-50/80 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-start gap-2.5">
                      <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                      <div className="text-xs text-amber-950">
                        <p className="font-bold">
                          {alertasCondos.length}{' '}
                          {alertasCondos.length === 1 ? 'condomínio' : 'condomínios'} com divergência de Grupo de Saldo ({totalAlertasLancamentos}{' '}
                          {totalAlertasLancamentos === 1 ? 'lançamento' : 'lançamentos'})
                        </p>
                        <p className="text-[11px] text-amber-900/85 mt-0.5">
                          Confronto automático entre o critério do relatório 015A (Grupo Extraordinário) e o W004B (Conta/Descrição da composição).
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {totalValorForaGrupo2 > 0.004 && (
                        <div className="px-3 py-1.5 rounded-lg bg-white border border-amber-300 text-right">
                          <div className="text-[10px] font-bold uppercase text-amber-800">
                            Fora do Extraordinário
                          </div>
                          <div className="text-xs font-mono font-bold text-amber-950">
                            {formatCurrency(totalValorForaGrupo2)}
                          </div>
                        </div>
                      )}
                      {totalValorNaoExtraNoGrupo2 > 0.004 && (
                        <div className="px-3 py-1.5 rounded-lg bg-white border border-rose-300 text-right">
                          <div className="text-[10px] font-bold uppercase text-rose-700">
                            Não Extra no Grupo 2
                          </div>
                          <div className="text-xs font-mono font-bold text-rose-900">
                            {formatCurrency(totalValorNaoExtraNoGrupo2)}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Cards por Condomínio com Confronto Lado a Lado */}
                  <div className="space-y-3 max-h-[40rem] overflow-y-auto pr-1">
                    {alertasCondos.map((cond) => {
                      const alertas = cond.alertasDivergencia || [];
                      const valorGrupo2 = cond.totalTaxaExtra;
                      const valorComposicao =
                        cond.totalTaxaExtraComposicao !== undefined
                          ? cond.totalTaxaExtraComposicao
                          : valorGrupo2;
                      const diferenca =
                        cond.diferencaAlerta !== undefined
                          ? cond.diferencaAlerta
                          : Number((valorComposicao - valorGrupo2).toFixed(2));

                      return (
                        <div
                          key={cond.idCondominio}
                          className="border border-amber-200 rounded-xl overflow-hidden bg-white"
                        >
                          {/* Cabeçalho do condomínio + Confronto 015A × W004B */}
                          <div className="px-4 py-3 bg-amber-50/60 border-b border-amber-200/80 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div className="text-xs font-bold text-slate-900 truncate">
                                {cond.condominioNome}
                              </div>
                              <div className="text-[11px] text-amber-900 mt-0.5">
                                {alertas.length}{' '}
                                {alertas.length === 1
                                  ? 'lançamento com grupo divergente'
                                  : 'lançamentos com grupo divergente'}
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 text-[11px] shrink-0">
                              <div className="px-2.5 py-1 rounded-lg bg-white border border-slate-200">
                                <span className="text-slate-500">Grupo Extra (015A): </span>
                                <strong className="font-mono text-slate-900">
                                  {formatCurrency(valorGrupo2)}
                                </strong>
                              </div>
                              <div className="px-2.5 py-1 rounded-lg bg-white border border-slate-200">
                                <span className="text-slate-500">Por Composição (W004B): </span>
                                <strong className="font-mono text-slate-900">
                                  {formatCurrency(valorComposicao)}
                                </strong>
                              </div>
                              <div
                                className={`px-2.5 py-1 rounded-lg border font-mono font-bold ${
                                  diferenca > 0
                                    ? 'bg-amber-100 text-amber-950 border-amber-300'
                                    : 'bg-rose-100 text-rose-900 border-rose-300'
                                }`}
                              >
                                Dif.: {diferenca > 0 ? '+' : ''}
                                {formatCurrency(diferenca)}
                              </div>
                            </div>
                          </div>

                          {/* Tabela detalhada das cobranças divergentes */}
                          <div className="overflow-x-auto">
                            <table className="w-full text-left text-xs divide-y divide-slate-200">
                              <thead className="bg-slate-50 text-[11px] font-bold text-slate-600">
                                <tr>
                                  <th className="px-3.5 py-2 whitespace-nowrap">Unidade</th>
                                  <th className="px-3.5 py-2">Conta / Descrição</th>
                                  <th className="px-3.5 py-2 whitespace-nowrap">Venc. / Liq.</th>
                                  <th className="px-3.5 py-2 whitespace-nowrap">Grupo de Saldo</th>
                                  <th className="px-3.5 py-2 text-right whitespace-nowrap">Valor</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100 bg-white">
                                {alertas.map((al, idx) => {
                                  const isFora = al.tipoAlerta === 'fora_grupo_extraordinario';
                                  return (
                                    <tr key={idx} className="hover:bg-amber-50/30">
                                      <td className="px-3.5 py-2.5 font-mono font-bold text-slate-900 whitespace-nowrap align-top">
                                        {al.unidade || `${al.quantidade} lanç.`}
                                      </td>
                                      <td className="px-3.5 py-2.5 align-top">
                                        <div className="font-medium text-slate-800 leading-snug">
                                          {al.conta && al.conta !== '-' && (
                                            <span className="font-mono text-[11px] text-slate-500 mr-1.5">
                                              {al.conta}
                                            </span>
                                          )}
                                          <span>{al.descricao}</span>
                                        </div>
                                        <div className="text-[11px] text-slate-500 mt-0.5">
                                          {al.motivoDetalhado}
                                        </div>
                                      </td>
                                      <td className="px-3.5 py-2.5 font-mono text-[11px] text-slate-600 whitespace-nowrap align-top">
                                        <div>{al.vencimento ? `Venc. ${al.vencimento}` : '—'}</div>
                                        {al.dataLiquidacao && (
                                          <div className="text-slate-400">
                                            Liq. {al.dataLiquidacao}
                                          </div>
                                        )}
                                      </td>
                                      <td className="px-3.5 py-2.5 whitespace-nowrap align-top">
                                        <div className="inline-flex items-center gap-1.5 text-[11px]">
                                          <span
                                            className={`px-2 py-0.5 rounded font-semibold ${
                                              isFora
                                                ? 'bg-amber-100 text-amber-900'
                                                : 'bg-rose-100 text-rose-800'
                                            }`}
                                          >
                                            {al.grupoSaldoAtualNome}
                                          </span>
                                          <ArrowRight className="w-3 h-3 text-slate-400" />
                                          <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 font-semibold border border-emerald-200/70">
                                            {al.grupoSaldoEsperadoNome}
                                          </span>
                                        </div>
                                      </td>
                                      <td className="px-3.5 py-2.5 text-right font-mono tabular-nums font-bold text-slate-900 whitespace-nowrap align-top">
                                        {formatCurrency(al.valor)}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
