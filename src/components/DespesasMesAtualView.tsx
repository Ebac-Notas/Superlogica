import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Building2,
  Calendar,
  Check,
  ChevronDown,
  ChevronUp,
  FileSpreadsheet,
  FileText,
  Info,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { CondominioItem, ContaAnalitica } from '../types';
import {
  buildEstimativaDisclaimerText,
  DespesaMesAtualPrevista,
  DespesasMesAtualReport,
  generateDespesasMesAtualReport,
} from '../lib/despesasMesAtualService';
import { normalizeSearchText } from '../lib/stringUtils';

interface DespesasMesAtualViewProps {
  sessionToken: string;
  condominios: CondominioItem[];
  contas?: ContaAnalitica[];
  selectedCondominioId?: string;
}

function roundMoney(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function formatBRL(value: number): string {
  return (Number(value) || 0).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
}

function formatIsoDateBr(iso?: string): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return '-';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

function formatCompShort(comp: string): string {
  if (!/^\d{4}-\d{2}$/.test(comp)) return comp;
  const [y, m] = comp.split('-');
  return `${m}/${y.slice(2)}`;
}

function parseCurrencyInput(raw: string): number {
  const cleaned = raw
    .replace(/R\$/gi, '')
    .replace(/\s+/g, '')
    .replace(/\./g, '')
    .replace(',', '.')
    .replace(/[^0-9.-]/g, '');
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) && parsed >= 0 ? roundMoney(parsed) : NaN;
}

function getCurrentMonthIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function getPreviousMonthIso(): string {
  const now = new Date();
  const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  return `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}`;
}

function getDefaultDateForCompetencia(competencia: string): string {
  const today = new Date();
  const currentComp = getCurrentMonthIso();
  const [y, m] = competencia.split('-').map(Number);
  const lastDay = new Date(y, m, 0).getDate();
  if (competencia === currentComp) {
    const day = Math.min(today.getDate(), lastDay);
    return `${competencia}-${String(day).padStart(2, '0')}`;
  }
  return `${competencia}-${String(lastDay).padStart(2, '0')}`;
}

export const DespesasMesAtualView: React.FC<DespesasMesAtualViewProps> = ({
  sessionToken,
  condominios,
  contas = [],
  selectedCondominioId,
}) => {
  const resolveValidGlobalCondo = (rawId: string | undefined, list: CondominioItem[]): string => {
    const clean = String(rawId || '').trim();
    if (!clean || clean === '-1' || clean === '0' || clean === 'all') return '';
    return list.some((c) => String(c.id) === clean) ? clean : '';
  };

  const initialGlobalCondo = resolveValidGlobalCondo(selectedCondominioId, condominios);
  const initialCondoId = useMemo(() => {
    const valid = resolveValidGlobalCondo(selectedCondominioId, condominios);
    if (valid) return valid;
    return condominios[0]?.id ? String(condominios[0].id) : '';
  }, [selectedCondominioId, condominios]);

  const [condominioId, setCondominioId] = useState<string>(initialCondoId);
  const lastSyncedGlobalCondoRef = useRef<string>(initialGlobalCondo);
  const [condoSearch, setCondoSearch] = useState<string>('');
  const [condoDropdownOpen, setCondoDropdownOpen] = useState<boolean>(false);
  const condoDropdownRef = useRef<HTMLDivElement>(null);

  const [competencia, setCompetencia] = useState<string>(getCurrentMonthIso);
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [report, setReport] = useState<DespesasMesAtualReport | null>(null);

  // Curadoria local sobre Bloco 3 (não altera a Superlógica; reflete nos totais, PDF e Excel)
  const [excludedIds, setExcludedIds] = useState<Set<string>>(new Set());
  const [editedValues, setEditedValues] = useState<Record<string, number>>({});
  const [promotedOptionals, setPromotedOptionals] = useState<DespesaMesAtualPrevista[]>([]);
  const [manualItems, setManualItems] = useState<DespesaMesAtualPrevista[]>([]);

  // Edição inline de valor estimado
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingValueStr, setEditingValueStr] = useState<string>('');

  // Formulário compacto de inserção manual de despesa prevista
  const [showManualForm, setShowManualForm] = useState<boolean>(false);
  const [manualFornecedor, setManualFornecedor] = useState<string>('');
  const [manualDescricao, setManualDescricao] = useState<string>('');
  const [manualDataPrevista, setManualDataPrevista] = useState<string>(() =>
    getDefaultDateForCompetencia(getCurrentMonthIso())
  );
  const [manualValorStr, setManualValorStr] = useState<string>('');
  const [manualFormError, setManualFormError] = useState<string | null>(null);

  // Controle de exibição de seções
  const [openPagas, setOpenPagas] = useState<boolean>(true);
  const [openAPagar, setOpenAPagar] = useState<boolean>(true);
  const [openPrevistas, setOpenPrevistas] = useState<boolean>(true);
  const [openOpcionais, setOpenOpcionais] = useState<boolean>(false);

  // Sincroniza o condomínio quando o condomínio global muda ou quando a lista termina de carregar
  useEffect(() => {
    if (condominios.length === 0) return;

    const validGlobal = resolveValidGlobalCondo(selectedCondominioId, condominios);
    if (validGlobal) {
      if (validGlobal !== lastSyncedGlobalCondoRef.current) {
        lastSyncedGlobalCondoRef.current = validGlobal;
        setCondominioId(validGlobal);
        return;
      }
    } else {
      lastSyncedGlobalCondoRef.current = '';
    }

    if (!condominioId && initialCondoId) {
      setCondominioId(initialCondoId);
    }
  }, [condominios, selectedCondominioId, condominioId, initialCondoId]);

  // Fecha dropdown de condomínios ao clicar fora
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        condoDropdownRef.current &&
        !condoDropdownRef.current.contains(e.target as Node)
      ) {
        setCondoDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const selectedCondominio = useMemo(
    () => condominios.find((c) => String(c.id) === String(condominioId)),
    [condominios, condominioId]
  );

  const filteredCondominios = useMemo(() => {
    const q = normalizeSearchText(condoSearch);
    if (!q) return condominios;
    return condominios.filter(
      (c) =>
        normalizeSearchText(c.nome).includes(q) ||
        String(c.id).includes(q) ||
        (c.cnpj && c.cnpj.replace(/\D/g, '').includes(q.replace(/\D/g, '')))
    );
  }, [condominios, condoSearch]);

  const loadReport = async (targetCondId: string, targetComp: string) => {
    if (!sessionToken || !targetCondId) return;
    const condo = condominios.find((c) => String(c.id) === String(targetCondId));
    setLoading(true);
    setErrorMsg(null);
    setEditingId(null);

    try {
      const result = await generateDespesasMesAtualReport(sessionToken, {
        idCondominio: targetCondId,
        condominioNome: condo?.nome || `Condomínio #${targetCondId}`,
        competencia: targetComp,
        condominiosList: condominios,
        contas,
      });

      if (result.error) {
        setErrorMsg(result.error);
      }
      setReport(result);
      setExcludedIds(new Set());
      setEditedValues({});
      setPromotedOptionals([]);
      setManualItems([]);
      setShowManualForm(false);
      setManualDataPrevista(getDefaultDateForCompetencia(targetComp));
      // Em condomínios novos com candidatas parciais, deixa o painel opcional acessível (fechado ou aberto se houver itens)
      setOpenOpcionais(result.isCondominioNovo && result.opcionaisDisponiveis.length > 0);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Não foi possível carregar os dados do relatório.');
    } finally {
      setLoading(false);
    }
  };

  // Carrega automaticamente quando o condomínio ou a competência mudar
  useEffect(() => {
    if (sessionToken && condominioId && competencia) {
      loadReport(condominioId, competencia);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionToken, condominioId, competencia]);

  // Lista combinada de todas as previstas exibidas no Bloco 3 (originais + promovidas + manuais)
  const allPrevistasDisplayed = useMemo<DespesaMesAtualPrevista[]>(() => {
    if (!report) return [];
    const combined = [...report.previstas, ...promotedOptionals, ...manualItems].map((item) => {
      const overridden = editedValues[item.id];
      return overridden !== undefined ? { ...item, valorEstimado: overridden } : item;
    });
    return combined.sort(
      (a, b) =>
        a.dataPrevista.localeCompare(b.dataPrevista) ||
        a.fornecedor.localeCompare(b.fornecedor)
    );
  }, [report, promotedOptionals, manualItems, editedValues]);

  // Previstas ativas (marcadas) que entram nos totais e nas exportações PDF/Excel
  const activePrevistas = useMemo(
    () => allPrevistasDisplayed.filter((item) => !excludedIds.has(item.id)),
    [allPrevistasDisplayed, excludedIds]
  );

  // Opcionais ainda não promovidas
  const remainingOptionals = useMemo(() => {
    if (!report) return [];
    const promotedSet = new Set(promotedOptionals.map((i) => i.id));
    return report.opcionaisDisponiveis.filter((i) => !promotedSet.has(i.id));
  }, [report, promotedOptionals]);

  // Totais dinâmicos refletindo exatamente o que está marcado/editado na tela
  const liveTotals = useMemo(() => {
    const totalPagas = report ? report.totalPagas : 0;
    const totalAPagarLancadas = report ? report.totalAPagarLancadas : 0;
    const totalPrevistas = roundMoney(
      activePrevistas.reduce((acc, i) => acc + i.valorEstimado, 0)
    );
    const totalRestanteAPagar = roundMoney(totalAPagarLancadas + totalPrevistas);
    const totalProjetadoMes = roundMoney(totalPagas + totalRestanteAPagar);
    return {
      totalPagas,
      totalAPagarLancadas,
      totalPrevistas,
      totalRestanteAPagar,
      totalProjetadoMes,
    };
  }, [report, activePrevistas]);

  const togglePrevistaSelection = (id: string) => {
    setExcludedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleStartEditValue = (item: DespesaMesAtualPrevista) => {
    setEditingId(item.id);
    setEditingValueStr(
      item.valorEstimado.toLocaleString('pt-BR', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })
    );
  };

  const handleCommitEditValue = (id: string) => {
    const parsed = parseCurrencyInput(editingValueStr);
    if (!Number.isNaN(parsed)) {
      setEditedValues((prev) => ({ ...prev, [id]: parsed }));
    }
    setEditingId(null);
    setEditingValueStr('');
  };

  const handlePromoteOptional = (item: DespesaMesAtualPrevista) => {
    setPromotedOptionals((prev) => {
      if (prev.some((x) => x.id === item.id)) return prev;
      return [...prev, item];
    });
    setExcludedIds((prev) => {
      if (!prev.has(item.id)) return prev;
      const next = new Set(prev);
      next.delete(item.id);
      return next;
    });
    setOpenPrevistas(true);
  };

  const handleRemovePromotedOrManual = (id: string) => {
    setPromotedOptionals((prev) => prev.filter((x) => x.id !== id));
    setManualItems((prev) => prev.filter((x) => x.id !== id));
    setExcludedIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  };

  const handleAddManualItem = (e: React.FormEvent) => {
    e.preventDefault();
    setManualFormError(null);

    const forn = manualFornecedor.trim();
    const val = parseCurrencyInput(manualValorStr);
    if (!forn) {
      setManualFormError('Informe o fornecedor ou descrição da despesa.');
      return;
    }
    if (Number.isNaN(val) || val <= 0) {
      setManualFormError('Informe um valor estimado maior que zero.');
      return;
    }
    const dt =
      manualDataPrevista && /^\d{4}-\d{2}-\d{2}$/.test(manualDataPrevista)
        ? manualDataPrevista
        : getDefaultDateForCompetencia(competencia);

    const newItem: DespesaMesAtualPrevista = {
      id: `manual::${Date.now()}::${Math.random().toString(36).slice(2, 7)}`,
      fornecedor: forn,
      contaContabil: '',
      descricaoConta: manualDescricao.trim(),
      complemento: '',
      dataPrevista: dt,
      valorEstimado: val,
      origem: 'manual',
      tipoNatureza: 'manual',
      criterio: 'manual',
      criterioLabel: 'Manual · Inserido pelo operador',
      mesesBaseCount: 0,
      valoresHistoricos: [],
    };

    setManualItems((prev) => [...prev, newItem]);
    setManualFornecedor('');
    setManualDescricao('');
    setManualValorStr('');
    setManualDataPrevista(getDefaultDateForCompetencia(competencia));
    setShowManualForm(false);
    setOpenPrevistas(true);
  };

  const promotedIdSet = useMemo(
    () => new Set(promotedOptionals.map((i) => i.id)),
    [promotedOptionals]
  );
  const manualIdSet = useMemo(
    () => new Set(manualItems.map((i) => i.id)),
    [manualItems]
  );

  const disclaimerText = report ? buildEstimativaDisclaimerText(report) : '';

  return (
    <div className="max-w-6xl mx-auto space-y-5">
      {/* Cabeçalho e Barra de Filtros */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h1 className="text-lg font-bold text-slate-900 tracking-tight">
              Despesas Mês Atual
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Visão consolidada das despesas pagas, a pagar lançadas e estimativa das recorrências e consumos até o fim do mês.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => condominioId && loadReport(condominioId, competencia)}
              disabled={loading || !condominioId}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Atualizar</span>
            </button>

            <button
              type="button"
              onClick={async () => {
                if (!report) return;
                const { exportDespesasMesAtualToPdf } = await import(
                  '../lib/despesasMesAtualExport'
                );
                exportDespesasMesAtualToPdf(report, activePrevistas);
              }}
              disabled={loading || !report}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors cursor-pointer disabled:opacity-40"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Exportar PDF</span>
            </button>

            <button
              type="button"
              onClick={async () => {
                if (!report) return;
                const { exportDespesasMesAtualToExcel } = await import(
                  '../lib/despesasMesAtualExport'
                );
                exportDespesasMesAtualToExcel(report, activePrevistas);
              }}
              disabled={loading || !report}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg transition-colors cursor-pointer disabled:opacity-40"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>Exportar Excel</span>
            </button>
          </div>
        </div>

        {/* Controles: Condomínio + Competência */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 pt-3 border-t border-slate-100">
          {/* Seletor pesquisável de Condomínio */}
          <div className="md:col-span-7 relative" ref={condoDropdownRef}>
            <label className="block text-[11px] font-semibold text-slate-500 uppercase tracking-wider mb-1">
              Condomínio
            </label>
            <button
              type="button"
              onClick={() => setCondoDropdownOpen((o) => !o)}
              disabled={loading}
              className="w-full flex items-center justify-between gap-2 px-3 py-2 bg-slate-50 hover:bg-white border border-slate-300 rounded-lg text-left text-xs font-semibold text-slate-800 transition-colors cursor-pointer disabled:opacity-50"
            >
              <span className="flex items-center gap-2 truncate">
                <Building2 className="w-4 h-4 text-slate-400 shrink-0" />
                <span className="truncate">
                  {selectedCondominio
                    ? `${selectedCondominio.nome} (#${selectedCondominio.id})`
                    : 'Selecione um condomínio'}
                </span>
              </span>
              <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
            </button>

            {condoDropdownOpen && (
              <div className="absolute left-0 right-0 mt-1.5 bg-white border border-slate-200 rounded-xl shadow-lg z-30 overflow-hidden">
                <div className="p-2 border-b border-slate-100 flex items-center gap-2">
                  <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <input
                    type="text"
                    value={condoSearch}
                    onChange={(e) => setCondoSearch(e.target.value)}
                    placeholder="Buscar condomínio por nome ou ID..."
                    autoFocus
                    className="w-full text-xs text-slate-800 focus:outline-none"
                  />
                  {condoSearch && (
                    <button
                      type="button"
                      onClick={() => setCondoSearch('')}
                      className="text-slate-400 hover:text-slate-600 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                <div className="max-h-64 overflow-y-auto divide-y divide-slate-50">
                  {filteredCondominios.length === 0 ? (
                    <div className="px-3 py-4 text-xs text-slate-400 text-center">
                      Nenhum condomínio encontrado.
                    </div>
                  ) : (
                    filteredCondominios.map((c) => {
                      const active = String(c.id) === String(condominioId);
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => {
                            setCondominioId(String(c.id));
                            setCondoDropdownOpen(false);
                            setCondoSearch('');
                          }}
                          className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 hover:bg-slate-50 cursor-pointer ${
                            active ? 'bg-slate-100 font-semibold text-slate-900' : 'text-slate-700'
                          }`}
                        >
                          <span className="truncate">{c.nome}</span>
                          <span className="text-[11px] font-mono text-slate-400 shrink-0">
                            #{c.id}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Competência */}
          <div className="md:col-span-5">
            <label className="block text-[11px] font-semibold text-slate-500 uppercase tracking-wider mb-1">
              Competência
            </label>
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <input
                  type="month"
                  value={competencia}
                  onChange={(e) => e.target.value && setCompetencia(e.target.value)}
                  disabled={loading}
                  className="w-full px-3 py-2 bg-slate-50 hover:bg-white border border-slate-300 rounded-lg text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-slate-900/15 cursor-pointer disabled:opacity-50"
                />
                <Calendar className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
              <button
                type="button"
                onClick={() => setCompetencia(getPreviousMonthIso())}
                disabled={loading}
                className="px-2.5 py-2 text-[11px] font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer disabled:opacity-50 shrink-0"
              >
                Anterior
              </button>
              <button
                type="button"
                onClick={() => setCompetencia(getCurrentMonthIso())}
                disabled={loading}
                className="px-2.5 py-2 text-[11px] font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer disabled:opacity-50 shrink-0"
              >
                Atual
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Estado de Carregamento */}
      {loading && (
        <div className="bg-white border border-slate-200 rounded-xl p-10 flex flex-col items-center justify-center gap-3 text-center">
          <RefreshCw className="w-6 h-6 text-slate-600 animate-spin" />
          <div>
            <p className="text-sm font-semibold text-slate-800">
              Analisando despesas e histórico dos últimos 3 meses...
            </p>
            <p className="text-xs text-slate-500 mt-0.5">
              Consultando lançamentos e recorrências reais na Superlógica.
            </p>
          </div>
        </div>
      )}

      {/* Alerta de Erro */}
      {!loading && errorMsg && (
        <div className="bg-rose-50 border border-rose-200 rounded-xl px-4 py-3 flex items-start gap-2.5 text-xs text-rose-800">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <div>
            <span className="font-semibold">Erro na consulta: </span>
            <span>{errorMsg}</span>
          </div>
        </div>
      )}

      {/* Conteúdo do Relatório */}
      {!loading && report && (
        <>
          {/* Faixa de Resumo Financeiro (KPIs) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                Pagas no Mês
              </div>
              <div className="text-xl font-bold text-emerald-700 font-mono tabular-nums mt-1">
                {formatBRL(liveTotals.totalPagas)}
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                {report.pagas.length}{' '}
                {report.pagas.length === 1 ? 'despesa liquidada' : 'despesas liquidadas'}
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                A Pagar (Já Lançadas)
              </div>
              <div className="text-xl font-bold text-slate-900 font-mono tabular-nums mt-1">
                {formatBRL(liveTotals.totalAPagarLancadas)}
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                {report.aPagarLancadas.length}{' '}
                {report.aPagarLancadas.length === 1 ? 'despesa em aberto' : 'despesas em aberto'}
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                Previstas (Estimativa)
              </div>
              <div className="text-xl font-bold text-amber-700 font-mono tabular-nums mt-1">
                {formatBRL(liveTotals.totalPrevistas)}
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                {activePrevistas.length}{' '}
                {activePrevistas.length === 1 ? 'despesa prevista' : 'despesas previstas'}
                {report.historyMonthsAvailable > 0
                  ? ` · base ${report.historyMonthsAvailable}/3m`
                  : ' · sem histórico'}
              </div>
            </div>

            <div className="bg-slate-900 text-white border border-slate-900 rounded-xl p-4">
              <div className="text-[11px] font-semibold text-slate-300 uppercase tracking-wider">
                Restante até o Fim do Mês
              </div>
              <div className="text-xl font-bold text-white font-mono tabular-nums mt-1">
                {formatBRL(liveTotals.totalRestanteAPagar)}
              </div>
              <div className="text-[11px] text-slate-300 mt-1 font-mono tabular-nums">
                Projetado mês: {formatBRL(liveTotals.totalProjetadoMes)}
              </div>
            </div>
          </div>

          {/* Aviso de Condomínio Novo (< 3 meses de histórico) */}
          {report.isCondominioNovo && (
            <div className="bg-amber-50/80 border border-amber-200 rounded-xl px-4 py-3 flex items-start gap-2.5 text-xs text-amber-950">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div className="leading-relaxed">
                <span className="font-semibold">
                  Base histórica reduzida ({report.historyMonthsAvailable} de 3 meses):
                </span>{' '}
                como este condomínio ainda possui menos de 3 meses anteriores de lançamentos, a previsão automática considerou apenas as recorrências oficiais cadastradas na Superlógica para evitar falsos positivos.{' '}
                {remainingOptionals.length > 0
                  ? 'Caso deseje, você pode revisar e incluir abaixo as despesas encontradas no histórico parcial ou adicionar uma despesa prevista manualmente.'
                  : 'Caso deseje complementar a projeção, utilize o botão "+ Inserir previsão manual" no bloco de despesas previstas.'}
              </div>
            </div>
          )}

          {/* =============================================================== */}
          {/* BLOCO 1: DESPESAS PAGAS NO MÊS                                  */}
          {/* =============================================================== */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <button
              type="button"
              onClick={() => setOpenPagas((v) => !v)}
              className="w-full px-5 py-3.5 flex items-center justify-between gap-3 bg-slate-50/70 hover:bg-slate-50 transition-colors cursor-pointer text-left"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="text-xs font-bold text-slate-900">
                  1. Despesas Pagas no Mês
                </span>
                <span className="text-xs text-slate-500">
                  · {report.pagas.length}{' '}
                  {report.pagas.length === 1 ? 'lançamento' : 'lançamentos'}
                </span>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <span className="text-sm font-bold text-emerald-700 font-mono tabular-nums">
                  {formatBRL(liveTotals.totalPagas)}
                </span>
                {openPagas ? (
                  <ChevronUp className="w-4 h-4 text-slate-400" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-slate-400" />
                )}
              </div>
            </button>

            {openPagas && (
              <div className="border-t border-slate-200 overflow-x-auto">
                {report.pagas.length === 0 ? (
                  <div className="px-5 py-6 text-xs text-slate-500 text-center">
                    Nenhuma despesa paga registrada em {report.competenciaLabel}.
                  </div>
                ) : (
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-white text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                        <th className="py-2.5 pl-5 pr-3 w-28">Vencimento</th>
                        <th className="py-2.5 px-3 w-28">Pagamento</th>
                        <th className="py-2.5 px-3">Fornecedor</th>
                        <th className="py-2.5 px-3">Categoria / Descrição</th>
                        <th className="py-2.5 pl-3 pr-5 text-right w-36">Valor</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {report.pagas.map((item) => (
                        <tr key={item.id} className="hover:bg-slate-50/70">
                          <td className="py-2.5 pl-5 pr-3 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                            {formatIsoDateBr(item.vencimento)}
                          </td>
                          <td className="py-2.5 px-3 font-mono tabular-nums text-emerald-700 whitespace-nowrap">
                            {formatIsoDateBr(item.dataLiquidacao)}
                          </td>
                          <td className="py-2.5 px-3 font-semibold text-slate-800">
                            {item.fornecedor}
                          </td>
                          <td className="py-2.5 px-3 text-slate-600">
                            {[
                              item.descricaoConta || (item.contaContabil ? `Conta ${item.contaContabil}` : ''),
                              item.complemento,
                              item.numParcela ? `Parc. ${item.numParcela}` : '',
                            ]
                              .filter(Boolean)
                              .join(' · ') || '-'}
                          </td>
                          <td className="py-2.5 pl-3 pr-5 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                            {formatBRL(item.valor)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}
          </section>

          {/* =============================================================== */}
          {/* BLOCO 2: DESPESAS A PAGAR — JÁ LANÇADAS                         */}
          {/* =============================================================== */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <button
              type="button"
              onClick={() => setOpenAPagar((v) => !v)}
              className="w-full px-5 py-3.5 flex items-center justify-between gap-3 bg-slate-50/70 hover:bg-slate-50 transition-colors cursor-pointer text-left"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="text-xs font-bold text-slate-900">
                  2. Despesas A Pagar — Já Lançadas
                </span>
                <span className="text-xs text-slate-500">
                  · {report.aPagarLancadas.length}{' '}
                  {report.aPagarLancadas.length === 1 ? 'lançamento' : 'lançamentos'}
                </span>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <span className="text-sm font-bold text-slate-900 font-mono tabular-nums">
                  {formatBRL(liveTotals.totalAPagarLancadas)}
                </span>
                {openAPagar ? (
                  <ChevronUp className="w-4 h-4 text-slate-400" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-slate-400" />
                )}
              </div>
            </button>

            {openAPagar && (
              <div className="border-t border-slate-200 overflow-x-auto">
                {report.aPagarLancadas.length === 0 ? (
                  <div className="px-5 py-6 text-xs text-slate-500 text-center">
                    Nenhuma despesa em aberto já lançada em {report.competenciaLabel}.
                  </div>
                ) : (
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-white text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                        <th className="py-2.5 pl-5 pr-3 w-32">Vencimento</th>
                        <th className="py-2.5 px-3">Fornecedor</th>
                        <th className="py-2.5 px-3">Categoria / Descrição</th>
                        <th className="py-2.5 pl-3 pr-5 text-right w-36">Valor</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {report.aPagarLancadas.map((item) => (
                        <tr key={item.id} className="hover:bg-slate-50/70">
                          <td className="py-2.5 pl-5 pr-3 whitespace-nowrap">
                            <span className="font-mono tabular-nums text-slate-700">
                              {formatIsoDateBr(item.vencimento)}
                            </span>
                            {item.vencida && (
                              <span className="ml-2 text-[10px] font-bold uppercase text-rose-700">
                                Vencida
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 font-semibold text-slate-800">
                            {item.fornecedor}
                          </td>
                          <td className="py-2.5 px-3 text-slate-600">
                            {[
                              item.descricaoConta || (item.contaContabil ? `Conta ${item.contaContabil}` : ''),
                              item.complemento,
                              item.numParcela ? `Parc. ${item.numParcela}` : '',
                            ]
                              .filter(Boolean)
                              .join(' · ') || '-'}
                          </td>
                          <td className="py-2.5 pl-3 pr-5 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                            {formatBRL(item.valor)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}
          </section>

          {/* =============================================================== */}
          {/* BLOCO 3: DESPESAS PREVISTAS ATÉ O FIM DO MÊS (ESTIMATIVA)       */}
          {/* =============================================================== */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 bg-amber-50/50">
              <button
                type="button"
                onClick={() => setOpenPrevistas((v) => !v)}
                className="flex items-center gap-2.5 text-left cursor-pointer"
              >
                <span className="text-xs font-bold text-slate-900">
                  3. Despesas Previstas até o Fim do Mês (Estimativa)
                </span>
                <span className="text-xs text-slate-500">
                  · {activePrevistas.length}{' '}
                  {activePrevistas.length === 1 ? 'item ativo' : 'itens ativos'}
                </span>
              </button>

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setShowManualForm((v) => !v);
                    setOpenPrevistas(true);
                    setManualFormError(null);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-300 rounded-lg transition-colors cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Inserir previsão manual</span>
                </button>

                <span className="text-sm font-bold text-amber-800 font-mono tabular-nums">
                  {formatBRL(liveTotals.totalPrevistas)}
                </span>

                <button
                  type="button"
                  onClick={() => setOpenPrevistas((v) => !v)}
                  className="text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  {openPrevistas ? (
                    <ChevronUp className="w-4 h-4" />
                  ) : (
                    <ChevronDown className="w-4 h-4" />
                  )}
                </button>
              </div>
            </div>

            {openPrevistas && (
              <div className="border-t border-slate-200">
                {/* Formulário inline para inserir previsão manual */}
                {showManualForm && (
                  <form
                    onSubmit={handleAddManualItem}
                    className="px-5 py-4 bg-slate-50 border-b border-slate-200 space-y-3"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-800">
                        Adicionar despesa prevista manualmente (apenas para este relatório)
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setShowManualForm(false);
                          setManualFormError(null);
                        }}
                        className="text-slate-400 hover:text-slate-600 cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                      <div className="sm:col-span-4">
                        <label className="block text-[10px] font-semibold text-slate-500 uppercase mb-1">
                          Fornecedor / Despesa *
                        </label>
                        <input
                          type="text"
                          value={manualFornecedor}
                          onChange={(e) => setManualFornecedor(e.target.value)}
                          placeholder="Ex: Energia elétrica, Elevador..."
                          className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
                        />
                      </div>

                      <div className="sm:col-span-3">
                        <label className="block text-[10px] font-semibold text-slate-500 uppercase mb-1">
                          Categoria / Observação
                        </label>
                        <input
                          type="text"
                          value={manualDescricao}
                          onChange={(e) => setManualDescricao(e.target.value)}
                          placeholder="Opcional"
                          className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
                        />
                      </div>

                      <div className="sm:col-span-2">
                        <label className="block text-[10px] font-semibold text-slate-500 uppercase mb-1">
                          Data Prevista
                        </label>
                        <input
                          type="date"
                          value={manualDataPrevista}
                          onChange={(e) => setManualDataPrevista(e.target.value)}
                          className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-mono text-slate-800 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
                        />
                      </div>

                      <div className="sm:col-span-3 flex items-end gap-2">
                        <div className="flex-1">
                          <label className="block text-[10px] font-semibold text-slate-500 uppercase mb-1">
                            Valor Estimado (R$) *
                          </label>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={manualValorStr}
                            onChange={(e) => setManualValorStr(e.target.value)}
                            placeholder="0,00"
                            className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-mono text-slate-800 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
                          />
                        </div>
                        <button
                          type="submit"
                          className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer shrink-0"
                        >
                          Incluir
                        </button>
                      </div>
                    </div>

                    {manualFormError && (
                      <p className="text-[11px] font-medium text-rose-700">{manualFormError}</p>
                    )}
                  </form>
                )}

                <div className="overflow-x-auto">
                  {allPrevistasDisplayed.length === 0 ? (
                    <div className="px-5 py-6 text-xs text-slate-500 text-center">
                      Nenhuma despesa prevista adicional detectada para {report.competenciaLabel}.
                    </div>
                  ) : (
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 bg-white text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                          <th className="py-2.5 pl-5 pr-2 w-10">Inc.</th>
                          <th className="py-2.5 px-3 w-28">Prevista</th>
                          <th className="py-2.5 px-3">Fornecedor</th>
                          <th className="py-2.5 px-3">Categoria / Descrição</th>
                          <th className="py-2.5 px-3 w-52">Critério</th>
                          <th className="py-2.5 pl-3 pr-5 text-right w-40">Valor Estimado</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {allPrevistasDisplayed.map((item) => {
                          const included = !excludedIds.has(item.id);
                          const isEditing = editingId === item.id;
                          const canRemove =
                            promotedIdSet.has(item.id) || manualIdSet.has(item.id);

                          return (
                            <tr
                              key={item.id}
                              className={`transition-colors ${
                                included ? 'hover:bg-slate-50/70' : 'bg-slate-50/60 opacity-55'
                              }`}
                            >
                              <td className="py-2.5 pl-5 pr-2 align-top">
                                <input
                                  type="checkbox"
                                  checked={included}
                                  onChange={() => togglePrevistaSelection(item.id)}
                                  aria-label={`Incluir ${item.fornecedor} no relatório`}
                                  className="mt-0.5 rounded border-slate-300 text-slate-900 focus:ring-slate-900 cursor-pointer"
                                />
                              </td>
                              <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600 whitespace-nowrap align-top">
                                {formatIsoDateBr(item.dataPrevista)}
                              </td>
                              <td className="py-2.5 px-3 align-top">
                                <div className="font-semibold text-slate-800">{item.fornecedor}</div>
                                {item.consumoMatricula && (
                                  <div className="text-[11px] text-slate-400 font-mono">
                                    Matr. {item.consumoMatricula}
                                  </div>
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-slate-600 align-top">
                                {[
                                  item.descricaoConta ||
                                    (item.contaContabil ? `Conta ${item.contaContabil}` : ''),
                                  item.complemento,
                                ]
                                  .filter(Boolean)
                                  .join(' · ') || '-'}
                              </td>
                              <td className="py-2.5 px-3 align-top">
                                <div className="text-[11px] font-medium text-slate-700">
                                  {item.criterioLabel}
                                </div>
                                {item.valoresHistoricos.length > 0 && (
                                  <div className="text-[10px] text-slate-400 font-mono tabular-nums mt-0.5">
                                    {item.valoresHistoricos
                                      .map(
                                        (h) =>
                                          `${formatCompShort(h.competencia)}: ${formatBRL(h.valor)}`
                                      )
                                      .join(' · ')}
                                  </div>
                                )}
                              </td>
                              <td className="py-2.5 pl-3 pr-5 text-right align-top whitespace-nowrap">
                                {isEditing ? (
                                  <div className="inline-flex items-center justify-end gap-1">
                                    <input
                                      type="text"
                                      inputMode="decimal"
                                      value={editingValueStr}
                                      onChange={(e) => setEditingValueStr(e.target.value)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') handleCommitEditValue(item.id);
                                        if (e.key === 'Escape') setEditingId(null);
                                      }}
                                      autoFocus
                                      className="w-24 px-2 py-1 text-right text-xs font-mono bg-white border border-slate-400 rounded focus:outline-none"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => handleCommitEditValue(item.id)}
                                      className="p-1 text-emerald-700 hover:bg-emerald-50 rounded cursor-pointer"
                                      title="Salvar valor"
                                    >
                                      <Check className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setEditingId(null)}
                                      className="p-1 text-slate-400 hover:bg-slate-100 rounded cursor-pointer"
                                      title="Cancelar"
                                    >
                                      <X className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                ) : (
                                  <div className="inline-flex items-center justify-end gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => handleStartEditValue(item)}
                                      className="inline-flex items-center gap-1 font-mono tabular-nums font-semibold text-slate-900 hover:text-amber-700 cursor-pointer group"
                                      title="Clique para ajustar o valor estimado neste relatório"
                                    >
                                      <span>{formatBRL(item.valorEstimado)}</span>
                                      <Pencil className="w-3 h-3 text-slate-300 group-hover:text-amber-600" />
                                    </button>
                                    {canRemove && (
                                      <button
                                        type="button"
                                        onClick={() => handleRemovePromotedOrManual(item.id)}
                                        className="p-1 text-slate-400 hover:text-rose-600 rounded cursor-pointer"
                                        title="Remover da previsão"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    )}
                                  </div>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>

                {/* Gaveta de Candidatas Opcionais (Histórico curto ou Recorrências sem uso recente) */}
                {remainingOptionals.length > 0 && (
                  <div className="border-t border-slate-200 bg-slate-50/70">
                    <button
                      type="button"
                      onClick={() => setOpenOpcionais((v) => !v)}
                      className="w-full px-5 py-2.5 flex items-center justify-between gap-2 text-left text-xs font-semibold text-slate-700 hover:bg-slate-100/70 transition-colors cursor-pointer"
                    >
                      <span>
                        {report.isCondominioNovo
                          ? `Despesas encontradas no histórico parcial (${remainingOptionals.length}) — não incluídas automaticamente`
                          : `Recorrências cadastradas sem uso nos últimos 3 meses (${remainingOptionals.length}) — opcionais`}
                      </span>
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500">
                        <span>{openOpcionais ? 'Ocultar' : 'Revisar e incluir'}</span>
                        {openOpcionais ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </span>
                    </button>

                    {openOpcionais && (
                      <div className="border-t border-slate-200 bg-white divide-y divide-slate-100">
                        {remainingOptionals.map((opt) => (
                          <div
                            key={opt.id}
                            className="px-5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs hover:bg-slate-50/60"
                          >
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                <span className="font-semibold text-slate-800">
                                  {opt.fornecedor}
                                </span>
                                <span className="text-[11px] text-slate-500">
                                  · Prevista {formatIsoDateBr(opt.dataPrevista)}
                                </span>
                                <span className="text-[11px] text-slate-500">
                                  · {opt.criterioLabel}
                                </span>
                              </div>
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                {opt.motivoOpcional === 'historico_curto'
                                  ? 'Histórico menor que 3 meses (bloqueada automaticamente contra falso positivo).'
                                  : 'Recorrência oficial sem lançamentos nos últimos 3 meses.'}
                                {opt.descricaoConta ? ` · ${opt.descricaoConta}` : ''}
                              </div>
                            </div>

                            <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                              <span className="font-mono tabular-nums font-semibold text-slate-700">
                                {formatBRL(opt.valorEstimado)}
                              </span>
                              <button
                                type="button"
                                onClick={() => handlePromoteOptional(opt)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-amber-900 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg transition-colors cursor-pointer"
                              >
                                <Plus className="w-3 h-3" />
                                <span>Incluir mesmo assim</span>
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* =============================================================== */}
          {/* AVISO DE ESTIMATIVA NO FINAL DA PÁGINA (COMPACTO E LEGÍVEL)     */}
          {/* =============================================================== */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 flex items-start gap-2.5">
            <Info className="w-3.5 h-3.5 text-slate-500 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <div className="text-[11px] font-semibold text-slate-700">
                Nota sobre estimativas e critérios de previsão
              </div>
              <p className="text-[11px] leading-relaxed text-slate-600">
                {disclaimerText}
              </p>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
