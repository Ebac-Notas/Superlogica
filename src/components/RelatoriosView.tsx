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
  Search,
  Play,
} from 'lucide-react';
import {
  CondominioItem,
  GrupoSaldoRelatorio,
  RelatorioArrecadacoesCompletasResultado,
  RelatorioFundoReservaItem,
  TipoBuscaArrecadacao,
} from '../types';
import {
  fetchRelatorio015ACompletoPorSaldos,
  fetchRelatorio015AReceitasDespesas,
} from '../lib/superlogica';
import {
  exportRelatorio015ACompletoPorSaldosExcel,
  exportTaxaExtraExcel,
  exportTaxaExtraPdf,
  filterCondominiosComTaxaExtra,
} from '../lib/relatorio004bExport';
import { extractCondominioCode3 } from '../lib/stringUtils';

interface RelatoriosViewProps {
  sessionToken: string;
  condominios: CondominioItem[];
  mode?: 'completo' | 'taxa_extra';
  activeCondominioId?: string;
}

const ALL_GRUPOS_SALDO: GrupoSaldoRelatorio[] = ['ordinario', 'extraordinario', 'fundo_reserva'];

const GRUPO_LABELS: Record<GrupoSaldoRelatorio, { nome: string; sub: string; badge: string }> = {
  ordinario: { nome: 'Ordinário', sub: 'Grupo 1 • Cota Ordinária', badge: 'Grupo 1' },
  extraordinario: {
    nome: 'Extraordinário (Taxa Extra)',
    sub: 'Grupo 2 • Taxa Extra / Obras',
    badge: 'Grupo 2',
  },
  fundo_reserva: {
    nome: 'Fundo de Reserva',
    sub: 'Grupo 3 • Fundo de Reserva',
    badge: 'Grupo 3',
  },
};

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
 * Calcula o ciclo padrão 16 a 15 (usado no modo legado taxa_extra).
 */
function getCiclo16a15(baseDate: Date, offsetMonths = 0): { inicio: string; fim: string } {
  const endMonthOffset = baseDate.getDate() >= 15 ? offsetMonths : offsetMonths - 1;
  const endDate = new Date(baseDate.getFullYear(), baseDate.getMonth() + endMonthOffset, 15);
  const startDate = new Date(endDate.getFullYear(), endDate.getMonth() - 1, 16);
  return { inicio: toIsoDate(startDate), fim: toIsoDate(endDate) };
}

/**
 * Retorna YYYY-MM deslocado em offsetMonths a partir da data base (ex.: -1 = mês anterior).
 */
function getYearMonthOffset(baseDate: Date, offsetMonths = -1): string {
  const ref = new Date(baseDate.getFullYear(), baseDate.getMonth() + offsetMonths, 1);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${ref.getFullYear()}-${pad(ref.getMonth() + 1)}`;
}

/**
 * Calcula o mês completo (dia 01 até o último dia real do mês: 28, 29, 30 ou 31).
 */
function getFullMonthRangeFromYearMonth(yearMonth: string): { inicio: string; fim: string } {
  const [yStr, mStr] = String(yearMonth || '').split('-');
  const now = new Date();
  const year = parseInt(yStr, 10) || now.getFullYear();
  const month = parseInt(mStr, 10) || now.getMonth() + 1;
  const lastDay = new Date(year, month, 0).getDate();
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    inicio: `${year}-${pad(month)}-01`,
    fim: `${year}-${pad(month)}-${pad(lastDay)}`,
  };
}

const TIPO_BUSCA_OPCOES: Array<{
  value: TipoBuscaArrecadacao;
  titulo: string;
  descricao: string;
  curto: string;
}> = [
  {
    value: 'referencia_emissao',
    titulo: 'Por referência da emissão do boleto',
    descricao: 'Boletos liquidados com referência/competência no mês selecionado',
    curto: 'Referência da emissão do boleto',
  },
  {
    value: 'data_pagamento',
    titulo: 'Por data de pagamento',
    descricao: 'Liquidações efetuadas dentro do mês selecionado',
    curto: 'Data de pagamento',
  },
];

export const RelatoriosView: React.FC<RelatoriosViewProps> = ({
  sessionToken,
  condominios = [],
  mode = 'completo',
  activeCondominioId,
}) => {
  const isTaxaExtra = mode === 'taxa_extra';
  const now = new Date();
  const initialCycle = getCiclo16a15(now, 0);
  const initialYearMonth = getYearMonthOffset(now, -1);
  const initialFullMonth = getFullMonthRangeFromYearMonth(initialYearMonth);

  const resolveValidGlobalCondo = (rawId: string | undefined, list: CondominioItem[]): string => {
    const clean = String(rawId || '').trim();
    if (!clean || clean === '-1' || clean === '0' || clean === 'all') return '';
    return list.some((c) => String(c.id) === clean) ? clean : '';
  };

  const initialGlobalCondo = resolveValidGlobalCondo(activeCondominioId, condominios);

  const [selectedYearMonth, setSelectedYearMonth] = useState<string>(initialYearMonth);
  const [dataInicio, setDataInicio] = useState<string>(
    isTaxaExtra ? initialCycle.inicio : initialFullMonth.inicio
  );
  const [dataFim, setDataFim] = useState<string>(
    isTaxaExtra ? initialCycle.fim : initialFullMonth.fim
  );
  const [tipoBusca, setTipoBusca] = useState<TipoBuscaArrecadacao>('referencia_emissao');
  // Em Arrecadações Completas, todos os saldos contábeis iniciam marcados por padrão
  const [selectedGruposSaldo, setSelectedGruposSaldo] =
    useState<GrupoSaldoRelatorio[]>(ALL_GRUPOS_SALDO);

  // Escopo: Arrecadações Completas é sempre 1 condomínio por vez
  const [scopeMode, setScopeMode] = useState<'todos' | 'unico'>(() =>
    isTaxaExtra ? (initialGlobalCondo ? 'unico' : 'todos') : 'unico'
  );
  const [selectedCondominioId, setSelectedCondominioId] = useState<string>(initialGlobalCondo);
  const lastSyncedGlobalCondoRef = useRef<string>(initialGlobalCondo);

  useEffect(() => {
    if (condominios.length === 0) return;

    const validGlobal = resolveValidGlobalCondo(activeCondominioId, condominios);
    if (validGlobal) {
      if (validGlobal !== lastSyncedGlobalCondoRef.current) {
        lastSyncedGlobalCondoRef.current = validGlobal;
        setSelectedCondominioId(validGlobal);
        if (isTaxaExtra) setScopeMode('unico');
        return;
      }
    } else {
      lastSyncedGlobalCondoRef.current = '';
    }

    if (selectedCondominioId && condominios.some((c) => String(c.id) === String(selectedCondominioId))) {
      return;
    }
    setSelectedCondominioId(String(condominios[0].id));
  }, [condominios, activeCondominioId, selectedCondominioId, isTaxaExtra]);

  const [generating, setGenerating] = useState<boolean>(false);
  const [progress, setProgress] = useState<{ processed: number; total: number; currentNome: string }>({
    processed: 0,
    total: 0,
    currentNome: '',
  });

  // Resultado para modo taxa_extra
  const [resultInfo, setResultInfo] = useState<{
    totalCondominiosConsultados: number;
    totalReceitasGeral: number;
    totalDespesasGeral: number;
    totalSaldoGeral: number;
    items: RelatorioFundoReservaItem[];
    lastDownloadedFile?: string;
  } | null>(null);

  // Resultado para modo Arrecadações Completas (1 condomínio com saldos contábeis separados)
  const [completeResult, setCompleteResult] = useState<
    (RelatorioArrecadacoesCompletasResultado & {
      lastDownloadedFile?: string;
      filterKey: string;
    }) | null
  >(null);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [expandedDetailsByGrupo, setExpandedDetailsByGrupo] = useState<Record<string, boolean>>({});

  const periodoFormatado = `${formatDateBr(dataInicio)} a ${formatDateBr(dataFim)}`;
  const currentFilterKey = `${selectedCondominioId}|${dataInicio}|${dataFim}|${tipoBusca}|${selectedGruposSaldo.join(',')}`;
  const tipoBuscaAtualMeta =
    TIPO_BUSCA_OPCOES.find((o) => o.value === tipoBusca) || TIPO_BUSCA_OPCOES[0];

  const selectedGruposLabel =
    selectedGruposSaldo.length > 0
      ? selectedGruposSaldo.map((g) => GRUPO_LABELS[g].nome).join(', ')
      : 'Nenhum saldo selecionado';

  const toggleGrupoSaldo = (grupo: GrupoSaldoRelatorio) => {
    setSelectedGruposSaldo((prev) => {
      const next = prev.includes(grupo) ? prev.filter((g) => g !== grupo) : [...prev, grupo];
      return ALL_GRUPOS_SALDO.filter((g) => next.includes(g));
    });
  };

  const applyFullMonth = (ym: string) => {
    if (!ym || !/^\d{4}-\d{2}$/.test(ym)) return;
    setSelectedYearMonth(ym);
    const range = getFullMonthRangeFromYearMonth(ym);
    setDataInicio(range.inicio);
    setDataFim(range.fim);
  };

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
    applyFullMonth(getYearMonthOffset(new Date(), -1));
  };

  const handleSetDoisMesesAtras = () => {
    applyFullMonth(getYearMonthOffset(new Date(), -2));
  };

  const handleSetMesAtual = () => {
    applyFullMonth(getYearMonthOffset(new Date(), 0));
  };

  const currentSelectedCond =
    condominios.find((c) => String(c.id) === String(selectedCondominioId)) || condominios[0];

  const targetCondominiosList = () => {
    if (!isTaxaExtra || scopeMode === 'unico') {
      return currentSelectedCond ? [currentSelectedCond] : [];
    }
    return condominios;
  };

  const executarConsulta = async (autoExport: 'none' | 'pdf' | 'excel') => {
    if (!sessionToken) {
      setErrorMsg('Sessão expirada. Por favor, recarregue a página.');
      return;
    }
    if (!dataInicio || !dataFim || dataInicio > dataFim) {
      setErrorMsg('Informe um período válido (Data Inicial menor ou igual à Data Final).');
      return;
    }

    if (!isTaxaExtra) {
      if (!currentSelectedCond) {
        setErrorMsg('Selecione um condomínio. Aguarde o carregamento dos condomínios.');
        return;
      }
      if (selectedGruposSaldo.length === 0) {
        setErrorMsg('Selecione pelo menos um saldo contábil para gerar o relatório.');
        return;
      }

      setGenerating(true);
      setErrorMsg(null);
      setCompleteResult(null);
      setExpandedDetailsByGrupo({});
      setProgress({
        processed: 0,
        total: 2,
        currentNome: `Consultando ${currentSelectedCond.nome}...`,
      });

      try {
        const resultado = await fetchRelatorio015ACompletoPorSaldos(sessionToken, {
          dataInicioIso: dataInicio,
          dataFimIso: dataFim,
          gruposSaldo: selectedGruposSaldo,
          condominio: currentSelectedCond,
          tipoBusca,
          onProgress: (processed, total, currentNome) => {
            setProgress({ processed, total, currentNome });
          },
        });

        let downloadedFile: string | undefined;
        if (autoExport === 'excel') {
          downloadedFile = exportRelatorio015ACompletoPorSaldosExcel(resultado);
        }

        setCompleteResult({
          ...resultado,
          lastDownloadedFile: downloadedFile,
          filterKey: currentFilterKey,
        });
      } catch (err: any) {
        setErrorMsg(err?.message || 'Ocorreu um erro ao consultar o relatório.');
      } finally {
        setGenerating(false);
      }
      return;
    }

    // Fluxo legado modo taxa_extra
    const list = targetCondominiosList();
    if (!list || list.length === 0) {
      setErrorMsg('Nenhum condomínio selecionado. Aguarde o carregamento dos condomínios.');
      return;
    }

    setGenerating(true);
    setErrorMsg(null);
    setResultInfo(null);
    setProgress({ processed: 0, total: list.length, currentNome: 'Consultando Superlógica...' });

    try {
      const result = await fetchRelatorio015AReceitasDespesas(sessionToken, {
        dataInicioIso: dataInicio,
        dataFimIso: dataFim,
        grupoSaldo: 'extraordinario',
        condominiosList: list,
        somenteReceitas: true,
        onProgress: (processed, total, currentNome) => {
          setProgress({ processed, total, currentNome });
        },
      });

      let downloadedFile: string | undefined;
      if (autoExport === 'pdf') {
        downloadedFile = exportTaxaExtraPdf(result.items, { periodoFormatado });
      } else if (autoExport === 'excel' && result.items.length > 0) {
        downloadedFile = exportTaxaExtraExcel(result.items, { periodoFormatado });
      }

      setResultInfo({
        totalCondominiosConsultados: result.totalCondominios,
        totalReceitasGeral: result.totalReceitasGeral,
        totalDespesasGeral: result.totalDespesasGeral,
        totalSaldoGeral: result.totalSaldoGeral,
        items: result.items,
        lastDownloadedFile: downloadedFile,
      });
    } catch (err: any) {
      setErrorMsg(err?.message || 'Ocorreu um erro ao consultar o relatório.');
    } finally {
      setGenerating(false);
    }
  };

  const handleBaixarPdfTaxaExtra = () => {
    if (!resultInfo) {
      void executarConsulta('pdf');
      return;
    }
    const filename = exportTaxaExtraPdf(resultInfo.items, { periodoFormatado });
    setResultInfo((prev) => (prev ? { ...prev, lastDownloadedFile: filename } : prev));
  };

  const handleBaixarExcelAtual = () => {
    if (!isTaxaExtra) {
      if (!completeResult || completeResult.filterKey !== currentFilterKey) {
        void executarConsulta('excel');
        return;
      }
      const filename = exportRelatorio015ACompletoPorSaldosExcel(completeResult);
      setCompleteResult((prev) => (prev ? { ...prev, lastDownloadedFile: filename } : prev));
      return;
    }

    if (!resultInfo || resultInfo.items.length === 0) {
      void executarConsulta('excel');
      return;
    }
    const filename = exportTaxaExtraExcel(resultInfo.items, { periodoFormatado });
    setResultInfo((prev) => (prev ? { ...prev, lastDownloadedFile: filename } : prev));
  };

  const percentProgress = progress.total > 0 ? Math.round((progress.processed / progress.total) * 100) : 0;

  // Para o relatório de Taxa Extra: apenas condomínios com arrecadação > 0 (excluindo condomínio teste 888)
  const taxaExtraAtivos = useMemo(() => {
    if (!isTaxaExtra || !resultInfo) return [];
    return filterCondominiosComTaxaExtra(resultInfo.items);
  }, [isTaxaExtra, resultInfo]);

  const taxaExtraTotalVisivel = useMemo(() => {
    return Number(taxaExtraAtivos.reduce((acc, it) => acc + it.valor, 0).toFixed(2));
  }, [taxaExtraAtivos]);

  const taxaExtraColumns = useMemo(() => {
    if (taxaExtraAtivos.length <= 12) return [taxaExtraAtivos];
    const mid = Math.ceil(taxaExtraAtivos.length / 2);
    return [taxaExtraAtivos.slice(0, mid), taxaExtraAtivos.slice(mid)];
  }, [taxaExtraAtivos]);

  return (
    <div className="max-w-5xl mx-auto space-y-5 animate-in fade-in duration-200">
      {/* Cabeçalho */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-5 sm:p-6 shadow-xs">
        <div className="flex items-start gap-4">
          <div className="w-11 h-11 rounded-xl bg-emerald-600/10 text-emerald-700 flex items-center justify-center shrink-0 border border-emerald-200/60">
            <FileSpreadsheet className="w-5 h-5" />
          </div>
          <div className="flex-1 min-w-0">
            <h1 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight">
              {isTaxaExtra ? 'Taxa Extra' : 'Arrecadações Completas'}
            </h1>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              {isTaxaExtra
                ? 'Arrecadação total de Taxa Extra no período informado (somente condomínios com arrecadação, pronto para 1 folha).'
                : 'Relatório completo de receitas, despesas e saldo para 1 condomínio por vez, exibindo cada saldo contábil selecionado separadamente no mesmo relatório.'}
            </p>
          </div>
        </div>
      </div>

      {/* Painel de Filtros */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-5 sm:p-6 shadow-xs space-y-5">
        {/* Condomínio */}
        {isTaxaExtra ? (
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
                  Todos ({condominios.length})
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
              <div className="pt-1">
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Condomínio
                </label>
                <select
                  value={selectedCondominioId}
                  onChange={(e) => setSelectedCondominioId(e.target.value)}
                  disabled={generating}
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs font-semibold text-slate-800 focus:ring-2 focus:ring-emerald-500 focus:outline-none cursor-pointer disabled:opacity-50"
                >
                  {condominios.map((c) => {
                    const code3 = extractCondominioCode3(c);
                    return (
                      <option key={c.id} value={c.id}>
                        {code3 ? `[${code3}] ` : ''}
                        {c.nome}
                      </option>
                    );
                  })}
                </select>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            <label
              htmlFor="arrecadacoes-condominio-select"
              className="flex items-center gap-1.5 text-xs font-bold text-slate-700"
            >
              <Building2 className="w-3.5 h-3.5 text-slate-500" />
              <span>1. Condomínio</span>
            </label>
            <select
              id="arrecadacoes-condominio-select"
              value={selectedCondominioId}
              onChange={(e) => setSelectedCondominioId(e.target.value)}
              disabled={generating}
              className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs font-semibold text-slate-800 focus:ring-2 focus:ring-emerald-500 focus:bg-white focus:outline-none cursor-pointer disabled:opacity-50"
            >
              {condominios.map((c) => {
                const code3 = extractCondominioCode3(c);
                return (
                  <option key={c.id} value={c.id}>
                    {code3 ? `[${code3}] ` : ''}
                    {c.nome}
                  </option>
                );
              })}
            </select>
          </div>
        )}

        {/* Período e Critério de Busca */}
        {isTaxaExtra ? (
          <div className="space-y-2">
            <label className="block text-xs font-bold text-slate-700">Período de Arrecadação</label>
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
        ) : (
          <>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {/* 2. Mês Completo (dia 01 ao último dia do mês) */}
              <div className="space-y-2">
                <label
                  htmlFor="arrecadacoes-mes-input"
                  className="block text-xs font-bold text-slate-700"
                >
                  2. Mês do Relatório (Mês Completo)
                </label>
                <div className="flex flex-wrap items-center gap-2.5">
                  <input
                    id="arrecadacoes-mes-input"
                    type="month"
                    value={selectedYearMonth}
                    onChange={(e) => e.target.value && applyFullMonth(e.target.value)}
                    disabled={generating}
                    className="px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:bg-white cursor-pointer disabled:opacity-50"
                  />
                  <span className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-700">
                    <Calendar className="w-3.5 h-3.5 text-slate-500" />
                    <span>{periodoFormatado}</span>
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={handleSetMesAnterior}
                    disabled={generating}
                    className="px-2.5 py-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                  >
                    Mês anterior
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

              {/* 3. Critério da Busca */}
              <div className="space-y-2">
                <span className="block text-xs font-bold text-slate-700">
                  3. Critério da Busca
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {TIPO_BUSCA_OPCOES.map((opt) => {
                    const active = tipoBusca === opt.value;
                    return (
                      <label
                        key={opt.value}
                        className={`p-2.5 rounded-xl border text-left transition-colors flex items-start gap-2.5 select-none ${
                          generating ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
                        } ${
                          active
                            ? 'border-emerald-600 bg-emerald-50/80 text-emerald-950 ring-1 ring-emerald-500/30'
                            : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <input
                          type="radio"
                          name="arrecadacoes-tipo-busca"
                          value={opt.value}
                          checked={active}
                          onChange={() => setTipoBusca(opt.value)}
                          disabled={generating}
                          className="mt-0.5 h-4 w-4 accent-emerald-600 shrink-0 cursor-pointer disabled:cursor-not-allowed"
                        />
                        <div className="min-w-0">
                          <div className="font-bold text-xs leading-tight">{opt.titulo}</div>
                          <div className="text-[10px] text-slate-500 mt-0.5 leading-snug">
                            {opt.descricao}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* 4. Saldos Contábeis — Caixas de seleção (todas marcadas por padrão) */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="block text-xs font-bold text-slate-700">
                  4. Saldos Contábeis
                </span>
                <span className="text-[11px] font-medium text-slate-500">
                  {selectedGruposSaldo.length} de {ALL_GRUPOS_SALDO.length} selecionados
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {ALL_GRUPOS_SALDO.map((key) => {
                  const info = GRUPO_LABELS[key];
                  const checked = selectedGruposSaldo.includes(key);
                  return (
                    <label
                      key={key}
                      className={`p-2.5 rounded-xl border text-left transition-colors flex items-start gap-2.5 select-none ${
                        generating ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
                      } ${
                        checked
                          ? 'border-emerald-600 bg-emerald-50/80 text-emerald-950 ring-1 ring-emerald-500/30'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleGrupoSaldo(key)}
                        disabled={generating}
                        className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-emerald-600 shrink-0 cursor-pointer disabled:cursor-not-allowed"
                      />
                      <div className="min-w-0">
                        <div className="font-bold text-xs leading-tight">{info.nome}</div>
                        <div className="text-[10px] text-slate-500 mt-0.5">{info.sub}</div>
                      </div>
                    </label>
                  );
                })}
              </div>
              {selectedGruposSaldo.length === 0 && (
                <p className="text-[11px] font-medium text-rose-600">
                  Marque pelo menos um saldo contábil para consultar o relatório.
                </p>
              )}
            </div>
          </>
        )}

        {/* Resumo e Ações */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-slate-100">
          <div className="flex items-center gap-2 text-xs text-slate-600">
            <Building2 className="w-4 h-4 text-slate-400 shrink-0" />
            <span>
              <strong>
                {!isTaxaExtra || scopeMode === 'unico'
                  ? currentSelectedCond?.nome || 'Condomínio selecionado'
                  : `${condominios.length} condomínios`}
              </strong>{' '}
              • <Calendar className="w-3.5 h-3.5 inline -mt-0.5 text-slate-400" />{' '}
              <strong>{periodoFormatado}</strong>
              {!isTaxaExtra && (
                <>
                  {' '}
                  • <strong>{tipoBuscaAtualMeta.curto}</strong> •{' '}
                  <strong className={selectedGruposSaldo.length === 0 ? 'text-rose-600' : ''}>
                    {selectedGruposLabel}
                  </strong>
                </>
              )}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => executarConsulta('none')}
              disabled={generating || (!isTaxaExtra && selectedGruposSaldo.length === 0)}
              className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl shadow-xs transition-colors flex items-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {generating ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>Consultando ({percentProgress}%)...</span>
                </>
              ) : (
                <>
                  <Play className="w-4 h-4" />
                  <span>{isTaxaExtra ? 'Consultar Taxa Extra' : 'Consultar Relatório'}</span>
                </>
              )}
            </button>

            {isTaxaExtra && (
              <button
                type="button"
                onClick={handleBaixarPdfTaxaExtra}
                disabled={generating}
                className="px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl transition-colors flex items-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <FileText className="w-4 h-4" />
                <span>Baixar PDF (1 Folha)</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleBaixarExcelAtual}
              disabled={generating || (!isTaxaExtra && selectedGruposSaldo.length === 0)}
              className="px-4 py-2.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs font-bold rounded-xl transition-colors flex items-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Download className="w-4 h-4" />
              <span>Baixar Excel (.xlsx)</span>
            </button>
          </div>
        </div>

        {/* Barra de Progresso */}
        {generating && (
          <div className="p-4 bg-slate-900 text-white rounded-xl space-y-2.5">
            <div className="flex items-center justify-between text-xs font-semibold">
              <span className="flex items-center gap-2 text-emerald-400">
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                <span>Consultando Superlógica...</span>
              </span>
              <span>
                {progress.processed} / {progress.total} ({percentProgress}%)
              </span>
            </div>
            <div className="w-full bg-slate-800 rounded-full h-1.5 overflow-hidden">
              <div
                className="bg-emerald-500 h-full transition-colors duration-300"
                style={{ width: `${percentProgress}%` }}
              />
            </div>
            <p className="text-[11px] text-slate-400 truncate">{progress.currentNome}</p>
          </div>
        )}

        {/* Erro */}
        {errorMsg && !generating && (
          <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl flex items-start gap-2.5 text-xs text-rose-800">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">Falha ao consultar o relatório</p>
              <p className="mt-0.5">{errorMsg}</p>
            </div>
          </div>
        )}
      </div>

      {/* =====================================================================
          RESULTADO: TAXA EXTRA (SOMENTE ARRECADAÇÃO, SOMENTE COM MOVIMENTAÇÃO)
         ===================================================================== */}
      {isTaxaExtra && resultInfo && !generating && (
        <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
            <div>
              <h2 className="text-sm sm:text-base font-bold text-slate-900">
                Arrecadações de Taxa Extra de {periodoFormatado}
              </h2>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {taxaExtraAtivos.length}{' '}
                {taxaExtraAtivos.length === 1
                  ? 'condomínio com arrecadação'
                  : 'condomínios com arrecadação'}
                {resultInfo.totalCondominiosConsultados > taxaExtraAtivos.length
                  ? ` (de ${resultInfo.totalCondominiosConsultados} consultados)`
                  : ''}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <div className="px-4 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-right">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-emerald-700">
                  Total Arrecadado
                </div>
                <div className="text-base font-bold font-mono text-emerald-950">
                  {formatCurrency(taxaExtraTotalVisivel)}
                </div>
              </div>
              {resultInfo.lastDownloadedFile && (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 border border-slate-200 text-[11px] font-semibold">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                  Salvo: {resultInfo.lastDownloadedFile}
                </span>
              )}
            </div>
          </div>

          {taxaExtraAtivos.length === 0 ? (
            <p className="text-xs text-slate-500 py-4 px-4 bg-slate-50 rounded-xl border border-slate-200">
              Nenhum condomínio teve arrecadação de Taxa Extra no período informado.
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
                  className="border border-slate-200 rounded-xl overflow-hidden self-start"
                >
                  <table className="w-full text-left text-xs divide-y divide-slate-200">
                    <thead className="bg-slate-50 text-[11px] font-bold text-slate-600">
                      <tr>
                        <th className="px-3 py-2">Condomínio</th>
                        <th className="px-3 py-2 text-right whitespace-nowrap">Valor Arrecadado</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 bg-white">
                      {colItems.map((it) => (
                        <tr key={it.idCondominio} className="hover:bg-slate-50">
                          <td className="px-3 py-1.5 font-medium text-slate-800">{it.nome}</td>
                          <td className="px-3 py-1.5 text-right font-mono font-semibold text-emerald-700 whitespace-nowrap">
                            {formatCurrency(it.valor)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* =====================================================================
          RESULTADO: ARRECADAÇÕES COMPLETAS (1 CONDOMÍNIO • POR SALDO CONTÁBIL)
         ===================================================================== */}
      {!isTaxaExtra && completeResult && !generating && (
        <div className="space-y-5">
          {/* Resumo Consolidado do Condomínio */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm sm:text-base font-bold text-slate-900">
                  {completeResult.condominioNome}
                </h2>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Período: {completeResult.periodoLabel} • Critério: {completeResult.tipoBuscaLabel}{' '}
                  • Saldos: {completeResult.secoesPorSaldo.map((s) => s.grupoSaldoNome).join(', ')}
                </p>
              </div>
              {completeResult.lastDownloadedFile && (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-semibold">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Excel salvo: {completeResult.lastDownloadedFile}
                </span>
              )}
            </div>

            {/* KPIs Consolidados */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="p-3.5 rounded-xl bg-emerald-50/70 border border-emerald-200/80">
                <div className="text-[11px] font-semibold text-emerald-800">
                  {completeResult.secoesPorSaldo.length > 1
                    ? 'Receitas Totais (Saldos Selecionados)'
                    : 'Receitas no Período'}
                </div>
                <div className="text-lg font-bold text-emerald-950 font-mono mt-0.5">
                  {formatCurrency(completeResult.totalReceitasGeral)}
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-rose-50/70 border border-rose-200/80">
                <div className="text-[11px] font-semibold text-rose-800">
                  {completeResult.secoesPorSaldo.length > 1
                    ? 'Despesas Totais (Saldos Selecionados)'
                    : 'Despesas no Período'}
                </div>
                <div className="text-lg font-bold text-rose-950 font-mono mt-0.5">
                  {formatCurrency(completeResult.totalDespesasGeral)}
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-[11px] font-semibold text-slate-600">
                  Saldo do Período (Rec. − Desp.)
                </div>
                <div
                  className={`text-lg font-bold font-mono mt-0.5 ${
                    completeResult.totalSaldoGeral < 0 ? 'text-rose-700' : 'text-slate-900'
                  }`}
                >
                  {formatCurrency(completeResult.totalSaldoGeral)}
                </div>
              </div>
            </div>

            {/* Quadro Resumo por Saldo Contábil (quando 2+ saldos selecionados) */}
            {completeResult.secoesPorSaldo.length > 1 && (
              <div className="space-y-2 pt-1">
                <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                  Resumo por Saldo Contábil
                </h3>
                <div className="border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-left text-xs divide-y divide-slate-200">
                    <thead className="bg-slate-50 text-[11px] font-bold text-slate-600">
                      <tr>
                        <th className="px-3 py-2">Saldo Contábil</th>
                        <th className="px-2.5 py-2 text-center">Lanç.</th>
                        <th className="px-3 py-2 text-right">Receitas (Arrecadação)</th>
                        <th className="px-3 py-2 text-right">Despesas</th>
                        <th className="px-3 py-2 text-right">Saldo do Período</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 bg-white">
                      {completeResult.secoesPorSaldo.map((secao) => {
                        const rec = secao.totalReceitas ?? secao.valorTotalArrecadado ?? 0;
                        const desp = secao.totalDespesas ?? 0;
                        const saldo = secao.saldoPeriodo ?? rec - desp;
                        const qtd = secao.itensDetalhados?.length ?? 0;
                        const meta = GRUPO_LABELS[secao.grupoSaldo];
                        return (
                          <tr key={secao.grupoSaldo} className="hover:bg-slate-50">
                            <td className="px-3 py-2 font-semibold text-slate-800">
                              <span>{secao.grupoSaldoNome}</span>
                              {meta && (
                                <span className="ml-2 text-[10px] font-medium text-slate-500">
                                  ({meta.badge})
                                </span>
                              )}
                            </td>
                            <td className="px-2.5 py-2 text-center font-mono text-slate-500">
                              {qtd}
                            </td>
                            <td className="px-3 py-2 text-right font-mono font-semibold text-emerald-700">
                              {formatCurrency(rec)}
                            </td>
                            <td className="px-3 py-2 text-right font-mono text-rose-700">
                              {formatCurrency(desp)}
                            </td>
                            <td
                              className={`px-3 py-2 text-right font-mono font-semibold ${
                                saldo < 0 ? 'text-rose-700' : 'text-slate-900'
                              }`}
                            >
                              {formatCurrency(saldo)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot className="bg-slate-50 font-bold text-slate-900 border-t border-slate-200">
                      <tr>
                        <td className="px-3 py-2">Total Consolidado</td>
                        <td className="px-2.5 py-2 text-center font-mono text-slate-600">
                          {completeResult.secoesPorSaldo.reduce(
                            (acc, s) => acc + (s.itensDetalhados?.length ?? 0),
                            0
                          )}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-emerald-800">
                          {formatCurrency(completeResult.totalReceitasGeral)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-rose-800">
                          {formatCurrency(completeResult.totalDespesasGeral)}
                        </td>
                        <td
                          className={`px-3 py-2 text-right font-mono ${
                            completeResult.totalSaldoGeral < 0 ? 'text-rose-700' : 'text-slate-900'
                          }`}
                        >
                          {formatCurrency(completeResult.totalSaldoGeral)}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            )}
          </div>

          {/* Seções Separadas por Saldo Contábil no mesmo relatório */}
          {completeResult.secoesPorSaldo.map((secao) => {
            const meta = GRUPO_LABELS[secao.grupoSaldo];
            const rec = secao.totalReceitas ?? secao.valorTotalArrecadado ?? 0;
            const desp = secao.totalDespesas ?? 0;
            const saldo = secao.saldoPeriodo ?? rec - desp;
            const contas = secao.contasEncontradas || [];
            const detalhes = secao.itensDetalhados || [];
            const isDetailsOpen = Boolean(expandedDetailsByGrupo[secao.grupoSaldo]);

            return (
              <div
                key={secao.grupoSaldo}
                className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-4"
              >
                {/* Cabeçalho do Saldo Contábil */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-[10px] font-bold text-slate-600 uppercase">
                        {meta?.badge || secao.grupoSaldo}
                      </span>
                      <h3 className="text-sm font-bold text-slate-900">{secao.grupoSaldoNome}</h3>
                    </div>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      {meta?.sub || secao.grupoSaldoNome} • {detalhes.length}{' '}
                      {detalhes.length === 1 ? 'lançamento' : 'lançamentos'} no período
                    </p>
                  </div>

                  <div className="grid grid-cols-3 gap-2 sm:gap-3 text-right">
                    <div className="px-3 py-1.5 rounded-lg bg-emerald-50/70 border border-emerald-200/70">
                      <div className="text-[10px] font-semibold text-emerald-700">Receitas</div>
                      <div className="text-xs font-bold font-mono text-emerald-900">
                        {formatCurrency(rec)}
                      </div>
                    </div>
                    <div className="px-3 py-1.5 rounded-lg bg-rose-50/70 border border-rose-200/70">
                      <div className="text-[10px] font-semibold text-rose-700">Despesas</div>
                      <div className="text-xs font-bold font-mono text-rose-900">
                        {formatCurrency(desp)}
                      </div>
                    </div>
                    <div className="px-3 py-1.5 rounded-lg bg-slate-50 border border-slate-200">
                      <div className="text-[10px] font-semibold text-slate-600">Saldo</div>
                      <div
                        className={`text-xs font-bold font-mono ${
                          saldo < 0 ? 'text-rose-700' : 'text-slate-900'
                        }`}
                      >
                        {formatCurrency(saldo)}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Demonstrativo por Conta deste Saldo */}
                <div className="space-y-2">
                  <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                    Demonstrativo por Conta — {secao.grupoSaldoNome}
                  </h4>
                  {contas.length > 0 ? (
                    <div className="border border-slate-200 rounded-xl overflow-x-auto">
                      <table className="w-full text-left text-xs divide-y divide-slate-200">
                        <thead className="bg-slate-50 text-[11px] font-bold text-slate-600">
                          <tr>
                            <th className="px-3 py-2">Conta</th>
                            <th className="px-3 py-2">Descrição</th>
                            <th className="px-2.5 py-2 text-center">Lanç.</th>
                            <th className="px-3 py-2 text-right">Receitas</th>
                            <th className="px-3 py-2 text-right">Despesas</th>
                            <th className="px-3 py-2 text-right">Saldo</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 bg-white">
                          {contas.map((c, idx) => (
                            <tr key={idx} className="hover:bg-slate-50">
                              <td className="px-3 py-2 font-mono text-slate-600">{c.conta}</td>
                              <td className="px-3 py-2 font-medium text-slate-800">{c.descricao}</td>
                              <td className="px-2.5 py-2 text-center font-mono text-slate-500">
                                {c.quantidade}
                              </td>
                              <td className="px-3 py-2 text-right font-mono text-emerald-700">
                                {c.receitas !== 0 ? formatCurrency(c.receitas) : '-'}
                              </td>
                              <td className="px-3 py-2 text-right font-mono text-rose-700">
                                {c.despesas !== 0 ? formatCurrency(c.despesas) : '-'}
                              </td>
                              <td
                                className={`px-3 py-2 text-right font-mono font-semibold ${
                                  c.saldo < 0 ? 'text-rose-700' : 'text-slate-900'
                                }`}
                              >
                                {formatCurrency(c.saldo)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                        <tfoot className="bg-slate-50 font-bold text-slate-900 border-t border-slate-200">
                          <tr>
                            <td colSpan={2} className="px-3 py-2">
                              Subtotal — {secao.grupoSaldoNome}
                            </td>
                            <td className="px-2.5 py-2 text-center font-mono text-slate-600">
                              {contas.reduce((acc, c) => acc + c.quantidade, 0)}
                            </td>
                            <td className="px-3 py-2 text-right font-mono text-emerald-800">
                              {formatCurrency(rec)}
                            </td>
                            <td className="px-3 py-2 text-right font-mono text-rose-800">
                              {formatCurrency(desp)}
                            </td>
                            <td
                              className={`px-3 py-2 text-right font-mono ${
                                saldo < 0 ? 'text-rose-700' : 'text-slate-900'
                              }`}
                            >
                              {formatCurrency(saldo)}
                            </td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  ) : (
                    <p className="text-xs text-slate-500 py-3 px-4 bg-slate-50 rounded-xl border border-slate-200">
                      Nenhuma movimentação liquidada encontrada para {secao.grupoSaldoNome} neste período.
                    </p>
                  )}
                </div>

                {/* Lançamentos Detalhados deste Saldo */}
                {detalhes.length > 0 && (
                  <div className="pt-2 border-t border-slate-100 space-y-2">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedDetailsByGrupo((prev) => ({
                          ...prev,
                          [secao.grupoSaldo]: !prev[secao.grupoSaldo],
                        }))
                      }
                      className="flex items-center gap-1.5 text-xs font-bold text-slate-700 hover:text-slate-900 cursor-pointer"
                    >
                      <Search className="w-3.5 h-3.5 text-emerald-600" />
                      <span>
                        {isDetailsOpen ? 'Ocultar' : 'Ver'} lançamentos detalhados de{' '}
                        {secao.grupoSaldoNome} ({detalhes.length})
                      </span>
                      {isDetailsOpen ? (
                        <ChevronUp className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" />
                      )}
                    </button>

                    {isDetailsOpen && (
                      <div className="max-h-80 overflow-y-auto border border-slate-200 rounded-xl overflow-x-auto text-[11px]">
                        <table className="w-full text-left divide-y divide-slate-200">
                          <thead className="bg-slate-50 font-bold text-slate-600 sticky top-0">
                            <tr>
                              <th className="px-2.5 py-1.5">Unidade / Favorecido</th>
                              <th className="px-2.5 py-1.5">Doc</th>
                              <th className="px-2.5 py-1.5">Referência</th>
                              <th className="px-2.5 py-1.5">Liquidação</th>
                              <th className="px-2.5 py-1.5">Conta / Descrição</th>
                              <th className="px-2.5 py-1.5">Tipo</th>
                              <th className="px-2.5 py-1.5 text-right">Valor</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 bg-white">
                            {detalhes.map((item, idx) => (
                              <tr key={idx} className="hover:bg-slate-50">
                                <td className="px-2.5 py-1.5 font-medium text-slate-800">
                                  {item.unidade}
                                </td>
                                <td className="px-2.5 py-1.5 font-mono text-slate-600">
                                  {item.documento}
                                </td>
                                <td className="px-2.5 py-1.5 font-mono text-slate-600">
                                  {item.dataReferencia || '-'}
                                </td>
                                <td className="px-2.5 py-1.5 text-slate-600">
                                  {item.dataLiquidacao}
                                </td>
                                <td
                                  className="px-2.5 py-1.5 text-slate-700 max-w-xs truncate"
                                  title={item.descricao}
                                >
                                  {item.descricao}
                                </td>
                                <td className="px-2.5 py-1.5 text-slate-500">{item.tipoOrigem}</td>
                                <td
                                  className={`px-2.5 py-1.5 text-right font-mono font-semibold ${
                                    item.valor < 0 ? 'text-rose-700' : 'text-emerald-700'
                                  }`}
                                >
                                  {formatCurrency(item.valor)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
