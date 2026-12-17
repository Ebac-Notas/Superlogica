import React, { useEffect, useMemo, useState } from 'react';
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
  RelatorioFundoReservaItem,
} from '../types';
import { fetchRelatorio015AReceitasDespesas } from '../lib/superlogica';
import {
  exportRelatorio015AExcel,
  exportTaxaExtraExcel,
  exportTaxaExtraPdf,
  filterCondominiosComTaxaExtra,
} from '../lib/relatorio004bExport';
import { extractCondominioCode3 } from '../lib/stringUtils';

interface RelatoriosViewProps {
  sessionToken: string;
  condominios: CondominioItem[];
  mode?: 'completo' | 'taxa_extra';
}

const GRUPO_LABELS: Record<GrupoSaldoRelatorio, { nome: string; sub: string }> = {
  extraordinario: { nome: 'Extraordinário (Taxa Extra)', sub: 'Grupo 2 • Taxa Extra / Obras' },
  fundo_reserva: { nome: 'Fundo de Reserva', sub: 'Grupo 3 • Fundo de Reserva' },
  ordinario: { nome: 'Ordinário', sub: 'Grupo 1 • Cota Ordinária' },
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
 * Calcula o ciclo padrão 16 a 15 (offsetMonths = 0 para o ciclo mais recente, -1 para o anterior).
 */
function getCiclo16a15(baseDate: Date, offsetMonths = 0): { inicio: string; fim: string } {
  const endMonthOffset = baseDate.getDate() >= 15 ? offsetMonths : offsetMonths - 1;
  const endDate = new Date(baseDate.getFullYear(), baseDate.getMonth() + endMonthOffset, 15);
  const startDate = new Date(endDate.getFullYear(), endDate.getMonth() - 1, 16);
  return { inicio: toIsoDate(startDate), fim: toIsoDate(endDate) };
}

export const RelatoriosView: React.FC<RelatoriosViewProps> = ({
  sessionToken,
  condominios = [],
  mode = 'completo',
}) => {
  const isTaxaExtra = mode === 'taxa_extra';
  const now = new Date();
  const initialCycle = getCiclo16a15(now, 0);

  const [dataInicio, setDataInicio] = useState<string>(initialCycle.inicio);
  const [dataFim, setDataFim] = useState<string>(initialCycle.fim);
  const [selectedGrupoSaldo, setSelectedGrupoSaldo] = useState<GrupoSaldoRelatorio>('extraordinario');

  const [scopeMode, setScopeMode] = useState<'todos' | 'unico'>(isTaxaExtra ? 'todos' : 'unico');
  const [selectedCondominioId, setSelectedCondominioId] = useState<string>('');

  useEffect(() => {
    if (condominios.length === 0) return;
    if (selectedCondominioId && condominios.some((c) => String(c.id) === String(selectedCondominioId))) {
      return;
    }
    setSelectedCondominioId(String(condominios[0].id));
  }, [condominios, selectedCondominioId]);

  const [generating, setGenerating] = useState<boolean>(false);
  const [progress, setProgress] = useState<{ processed: number; total: number; currentNome: string }>({
    processed: 0,
    total: 0,
    currentNome: '',
  });
  const [resultInfo, setResultInfo] = useState<{
    totalCondominiosConsultados: number;
    totalReceitasGeral: number;
    totalDespesasGeral: number;
    totalSaldoGeral: number;
    items: RelatorioFundoReservaItem[];
    lastDownloadedFile?: string;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [showDetailsTable, setShowDetailsTable] = useState<boolean>(false);
  const [expandedCondId, setExpandedCondId] = useState<string | null>(null);

  const periodoFormatado = `${formatDateBr(dataInicio)} a ${formatDateBr(dataFim)}`;
  const grupoEfetivo: GrupoSaldoRelatorio = isTaxaExtra ? 'extraordinario' : selectedGrupoSaldo;
  const grupoLabel = GRUPO_LABELS[grupoEfetivo]?.nome || grupoEfetivo;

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
      const found = condominios.find((c) => String(c.id) === String(selectedCondominioId));
      return found ? [found] : condominios.slice(0, 1);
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

    const list = targetCondominiosList();
    if (!list || list.length === 0) {
      setErrorMsg('Nenhum condomínio selecionado. Aguarde o carregamento dos condomínios.');
      return;
    }

    setGenerating(true);
    setErrorMsg(null);
    setResultInfo(null);
    setShowDetailsTable(false);
    setExpandedCondId(null);
    setProgress({ processed: 0, total: list.length, currentNome: 'Consultando Superlógica...' });

    try {
      const result = await fetchRelatorio015AReceitasDespesas(sessionToken, {
        dataInicioIso: dataInicio,
        dataFimIso: dataFim,
        grupoSaldo: grupoEfetivo,
        condominiosList: list,
        somenteReceitas: isTaxaExtra,
        onProgress: (processed, total, currentNome) => {
          setProgress({ processed, total, currentNome });
        },
      });

      let downloadedFile: string | undefined;
      if (autoExport === 'pdf' && isTaxaExtra) {
        downloadedFile = exportTaxaExtraPdf(result.items, { periodoFormatado });
      } else if (autoExport === 'excel' && result.items.length > 0) {
        downloadedFile = isTaxaExtra
          ? exportTaxaExtraExcel(result.items, { periodoFormatado })
          : exportRelatorio015AExcel(result.items, {
              periodoFormatado,
              grupoSaldo: grupoEfetivo,
              grupoSaldoNome: grupoLabel,
            });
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
    if (!resultInfo || resultInfo.items.length === 0) {
      void executarConsulta('excel');
      return;
    }
    const filename = isTaxaExtra
      ? exportTaxaExtraExcel(resultInfo.items, { periodoFormatado })
      : exportRelatorio015AExcel(resultInfo.items, {
          periodoFormatado,
          grupoSaldo: grupoEfetivo,
          grupoSaldoNome: grupoLabel,
        });
    setResultInfo((prev) => (prev ? { ...prev, lastDownloadedFile: filename } : prev));
  };

  const percentProgress = progress.total > 0 ? Math.round((progress.processed / progress.total) * 100) : 0;
  const currentSelectedCond =
    condominios.find((c) => String(c.id) === String(selectedCondominioId)) || condominios[0];

  const singleCondItem = resultInfo && resultInfo.items.length === 1 ? resultInfo.items[0] : null;

  // Para o relatório de Taxa Extra: apenas condomínios com arrecadação > 0 (excluindo condomínio teste 888), divididos em 2 colunas na tela quando há muitos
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
                : 'Relatório completo de receitas, despesas e saldo por período e grupo de saldo diretamente na Superlógica.'}
            </p>
          </div>
        </div>
      </div>

      {/* Painel de Filtros */}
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
                className={`px-3 py-1 rounded-md text-xs font-semibold transition-all cursor-pointer ${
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
                className={`px-3 py-1 rounded-md text-xs font-semibold transition-all cursor-pointer ${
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

        {/* Período (e Grupo de Saldo apenas no modo Completo) */}
        <div className={`grid grid-cols-1 ${isTaxaExtra ? '' : 'lg:grid-cols-2'} gap-5`}>
          {/* Período */}
          <div className="space-y-2">
            <label className="block text-xs font-bold text-slate-700">
              {isTaxaExtra ? 'Período de Arrecadação' : '1. Período do Relatório'}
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

          {/* Grupo de Saldo — apenas em Arrecadações Completas */}
          {!isTaxaExtra && (
            <div className="space-y-2">
              <label className="block text-xs font-bold text-slate-700">
                2. Grupo de Saldo
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {(['extraordinario', 'fundo_reserva', 'ordinario'] as GrupoSaldoRelatorio[]).map((key) => {
                  const info = GRUPO_LABELS[key];
                  const active = selectedGrupoSaldo === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setSelectedGrupoSaldo(key)}
                      disabled={generating}
                      className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                        active
                          ? 'border-emerald-600 bg-emerald-50/80 text-emerald-950 ring-1 ring-emerald-500/40'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                      } disabled:opacity-50`}
                    >
                      <div className="font-bold text-xs leading-tight">{info.nome}</div>
                      <div className="text-[10px] text-slate-500 mt-0.5">{info.sub}</div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Resumo e Ações */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-slate-100">
          <div className="flex items-center gap-2 text-xs text-slate-600">
            <Building2 className="w-4 h-4 text-slate-400 shrink-0" />
            <span>
              <strong>
                {scopeMode === 'unico'
                  ? currentSelectedCond?.nome || 'Condomínio selecionado'
                  : `${condominios.length} condomínios`}
              </strong>{' '}
              • <Calendar className="w-3.5 h-3.5 inline -mt-0.5 text-slate-400" />{' '}
              <strong>{periodoFormatado}</strong>
              {!isTaxaExtra && (
                <>
                  {' '}
                  • <strong>{grupoLabel}</strong>
                </>
              )}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => executarConsulta('none')}
              disabled={generating}
              className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl shadow-xs transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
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
                className="px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <FileText className="w-4 h-4" />
                <span>Baixar PDF (1 Folha)</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleBaixarExcelAtual}
              disabled={generating}
              className="px-4 py-2.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs font-bold rounded-xl transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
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
                className="bg-emerald-500 h-full transition-all duration-300"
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
          RESULTADO: ARRECADAÇÕES COMPLETAS (RECEITAS, DESPESAS E SALDO)
         ===================================================================== */}
      {!isTaxaExtra && resultInfo && !generating && (
        <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                {resultInfo.totalCondominiosConsultados === 1
                  ? singleCondItem?.condominioNome
                  : `Consolidado — ${resultInfo.totalCondominiosConsultados} condomínios`}
              </h2>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Período: {periodoFormatado} • Grupo: {grupoLabel}
              </p>
            </div>
            {resultInfo.lastDownloadedFile && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-semibold">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Excel salvo: {resultInfo.lastDownloadedFile}
              </span>
            )}
          </div>

          {/* KPIs */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="p-3.5 rounded-xl bg-emerald-50/70 border border-emerald-200/80">
              <div className="text-[11px] font-semibold text-emerald-800">Receitas no Período</div>
              <div className="text-lg font-bold text-emerald-950 font-mono mt-0.5">
                {formatCurrency(resultInfo.totalReceitasGeral)}
              </div>
            </div>
            <div className="p-3.5 rounded-xl bg-rose-50/70 border border-rose-200/80">
              <div className="text-[11px] font-semibold text-rose-800">Despesas no Período</div>
              <div className="text-lg font-bold text-rose-950 font-mono mt-0.5">
                {formatCurrency(resultInfo.totalDespesasGeral)}
              </div>
            </div>
            <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
              <div className="text-[11px] font-semibold text-slate-600">Saldo do Período (Rec. − Desp.)</div>
              <div
                className={`text-lg font-bold font-mono mt-0.5 ${
                  resultInfo.totalSaldoGeral < 0 ? 'text-rose-700' : 'text-slate-900'
                }`}
              >
                {formatCurrency(resultInfo.totalSaldoGeral)}
              </div>
            </div>
          </div>

          {/* Demonstrativo por Conta (1 Condomínio) */}
          {singleCondItem && (
            <div className="space-y-2 pt-1">
              <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                Demonstrativo por Conta ({grupoLabel})
              </h3>
              {singleCondItem.contasEncontradas && singleCondItem.contasEncontradas.length > 0 ? (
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
                      {singleCondItem.contasEncontradas.map((c, idx) => (
                        <tr key={idx} className="hover:bg-slate-50">
                          <td className="px-3 py-2 font-mono text-slate-600">{c.conta}</td>
                          <td className="px-3 py-2 font-medium text-slate-800">{c.descricao}</td>
                          <td className="px-2.5 py-2 text-center font-mono text-slate-500">{c.quantidade}</td>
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
                  </table>
                </div>
              ) : (
                <p className="text-xs text-slate-500 py-3 px-4 bg-slate-50 rounded-xl border border-slate-200">
                  Nenhuma movimentação liquidada encontrada para {grupoLabel} neste período.
                </p>
              )}
            </div>
          )}

          {/* Lançamentos Detalhados (1 Condomínio) */}
          {singleCondItem && singleCondItem.itensDetalhados && singleCondItem.itensDetalhados.length > 0 && (
            <div className="pt-2 border-t border-slate-100 space-y-2">
              <button
                type="button"
                onClick={() => setShowDetailsTable(!showDetailsTable)}
                className="flex items-center gap-1.5 text-xs font-bold text-slate-700 hover:text-slate-900 cursor-pointer"
              >
                <Search className="w-3.5 h-3.5 text-emerald-600" />
                <span>
                  {showDetailsTable ? 'Ocultar' : 'Ver'} lançamentos detalhados ({singleCondItem.itensDetalhados.length})
                </span>
                {showDetailsTable ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>

              {showDetailsTable && (
                <div className="max-h-80 overflow-y-auto border border-slate-200 rounded-xl overflow-x-auto text-[11px]">
                  <table className="w-full text-left divide-y divide-slate-200">
                    <thead className="bg-slate-50 font-bold text-slate-600 sticky top-0">
                      <tr>
                        <th className="px-2.5 py-1.5">Unidade / Favorecido</th>
                        <th className="px-2.5 py-1.5">Doc</th>
                        <th className="px-2.5 py-1.5">Liquidação</th>
                        <th className="px-2.5 py-1.5">Conta / Descrição</th>
                        <th className="px-2.5 py-1.5">Tipo</th>
                        <th className="px-2.5 py-1.5 text-right">Valor</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 bg-white">
                      {singleCondItem.itensDetalhados.map((item, idx) => (
                        <tr key={idx} className="hover:bg-slate-50">
                          <td className="px-2.5 py-1.5 font-medium text-slate-800">{item.unidade}</td>
                          <td className="px-2.5 py-1.5 font-mono text-slate-600">{item.documento}</td>
                          <td className="px-2.5 py-1.5 text-slate-600">{item.dataLiquidacao}</td>
                          <td className="px-2.5 py-1.5 text-slate-700 max-w-xs truncate" title={item.descricao}>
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

          {/* Tabela Consolidada (Todos os Condomínios) */}
          {resultInfo.items.length > 1 && (
            <div className="border border-slate-200 rounded-xl overflow-x-auto max-h-[32rem] overflow-y-auto">
              <table className="w-full text-left text-xs divide-y divide-slate-200">
                <thead className="bg-slate-50 text-[11px] font-bold text-slate-600 sticky top-0 z-10">
                  <tr>
                    <th className="px-3 py-2">Condomínio</th>
                    <th className="px-3 py-2 text-right">Receitas</th>
                    <th className="px-3 py-2 text-right">Despesas</th>
                    <th className="px-3 py-2 text-right">Saldo Período</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {resultInfo.items.map((it) => {
                    const isExpanded = expandedCondId === it.idCondominio;
                    const hasContas = Boolean(it.contasEncontradas && it.contasEncontradas.length > 0);
                    const rec = it.totalReceitas ?? it.valorTotalArrecadado ?? 0;
                    const desp = it.totalDespesas ?? 0;
                    const saldo = it.saldoPeriodo ?? rec - desp;
                    return (
                      <React.Fragment key={it.idCondominio}>
                        <tr
                          onClick={() => hasContas && setExpandedCondId(isExpanded ? null : it.idCondominio)}
                          className={`${hasContas ? 'cursor-pointer hover:bg-slate-50' : ''}`}
                        >
                          <td className="px-3 py-2 font-medium text-slate-800 flex items-center gap-1.5">
                            {hasContas ? (
                              isExpanded ? (
                                <ChevronUp className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              ) : (
                                <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              )
                            ) : (
                              <span className="w-3.5 inline-block shrink-0" />
                            )}
                            <span>{it.condominioNome}</span>
                          </td>
                          <td className="px-3 py-2 text-right font-mono text-emerald-700">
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
                        {isExpanded && it.contasEncontradas && (
                          <tr className="bg-slate-50/80">
                            <td colSpan={4} className="px-6 py-2.5">
                              <table className="w-full text-[11px] divide-y divide-slate-200/70">
                                <thead>
                                  <tr className="text-slate-500">
                                    <th className="py-1 text-left font-semibold">Conta</th>
                                    <th className="py-1 text-left font-semibold">Descrição</th>
                                    <th className="py-1 text-right font-semibold">Receitas</th>
                                    <th className="py-1 text-right font-semibold">Despesas</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-200/50">
                                  {it.contasEncontradas.map((c, idx) => (
                                    <tr key={idx}>
                                      <td className="py-1 font-mono text-slate-600">{c.conta}</td>
                                      <td className="py-1 text-slate-700">{c.descricao}</td>
                                      <td className="py-1 text-right font-mono text-emerald-700">
                                        {c.receitas !== 0 ? formatCurrency(c.receitas) : '-'}
                                      </td>
                                      <td className="py-1 text-right font-mono text-rose-700">
                                        {c.despesas !== 0 ? formatCurrency(c.despesas) : '-'}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
