import React, { useState } from 'react';
import {
  FileSpreadsheet,
  Download,
  Calendar,
  Layers,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Building2,
  FlaskConical,
  ChevronDown,
  ChevronUp,
  Terminal,
  Search
} from 'lucide-react';
import { CondominioItem, GrupoSaldoRelatorio, RelatorioFundoReservaItem } from '../types';
import { fetchRelatorio004BArrecadacao } from '../lib/superlogica';
import { exportRelatorio004BExcel } from '../lib/relatorio004bExport';

interface RelatoriosViewProps {
  sessionToken: string;
  condominios: CondominioItem[];
}

export const RelatoriosView: React.FC<RelatoriosViewProps> = ({
  sessionToken,
  condominios = [],
}) => {
  // Obter mês atual e mês anterior no formato YYYY-MM
  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;
  const defaultMesAno = `${currentYear}-${String(currentMonth).padStart(2, '0')}`;

  const [selectedMesAno, setSelectedMesAno] = useState<string>(defaultMesAno);
  const [selectedGrupoSaldo, setSelectedGrupoSaldo] = useState<GrupoSaldoRelatorio>('fundo_reserva');

  // Modo de Escopo: 'todos' | 'unico' (para testes rápidos)
  const [scopeMode, setScopeMode] = useState<'todos' | 'unico'>('unico');
  const [testCondominioId, setTestCondominioId] = useState<string>(() => {
    return condominios[0]?.id || '';
  });

  // Estados do processo de geração
  const [generating, setGenerating] = useState<boolean>(false);
  const [progress, setProgress] = useState<{ processed: number; total: number; currentNome: string }>({
    processed: 0,
    total: 0,
    currentNome: '',
  });
  const [successInfo, setSuccessInfo] = useState<{
    totalCondominios: number;
    totalGeral: number;
    filename: string;
    items: RelatorioFundoReservaItem[];
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Inspector de Debug e Detalhes
  const [debugLogs, setDebugLogs] = useState<any[]>([]);
  const [showDebugLogs, setShowDebugLogs] = useState<boolean>(false);
  const [showDetailsTable, setShowDetailsTable] = useState<boolean>(false);

  // Formatar rótulo do mês selecionado (Ex: "Outubro de 2026")
  const getMesLabel = (isoMes: string) => {
    try {
      const [ano, mes] = isoMes.split('-');
      const d = new Date(parseInt(ano, 10), parseInt(mes, 10) - 1, 1);
      return d.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
    } catch {
      return isoMes;
    }
  };

  // Preset rápido para "Mês Anterior"
  const handleSetMesAnterior = () => {
    const prevDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const y = prevDate.getFullYear();
    const m = String(prevDate.getMonth() + 1).padStart(2, '0');
    setSelectedMesAno(`${y}-${m}`);
  };

  // Preset rápido para "Mês Atual"
  const handleSetMesAtual = () => {
    setSelectedMesAno(defaultMesAno);
  };

  // Determinar lista de condomínios alvos
  const targetCondominiosList = () => {
    if (scopeMode === 'unico') {
      const found = condominios.find((c) => String(c.id) === String(testCondominioId));
      return found ? [found] : condominios.slice(0, 1);
    }
    return condominios;
  };

  // Executar a busca de dados e baixar a planilha diretamente
  const handleGerarEBaixarPlanilha = async () => {
    if (!sessionToken) {
      setErrorMsg('Sessão expirada. Por favor, recarregue a página.');
      return;
    }

    const list = targetCondominiosList();
    if (!list || list.length === 0) {
      setErrorMsg('Nenhum condomínio selecionado. Aguarde o carregamento dos condomínios da Superlógica.');
      return;
    }

    setGenerating(true);
    setErrorMsg(null);
    setSuccessInfo(null);
    setDebugLogs([]);
    setProgress({ processed: 0, total: list.length, currentNome: 'Iniciando consulta...' });

    try {
      const result = await fetchRelatorio004BArrecadacao(sessionToken, {
        mesAno: selectedMesAno,
        grupoSaldo: selectedGrupoSaldo,
        condominiosList: list,
        onProgress: (processed, total, currentNome) => {
          setProgress({ processed, total, currentNome });
        },
      });

      if (result.debugLogs) {
        setDebugLogs(result.debugLogs);
        if (result.totalGeral === 0 || scopeMode === 'unico') {
          setShowDebugLogs(true);
        }
      }

      const [ano, mes] = selectedMesAno.split('-');
      const mesAnoFormatado = `${mes}/${ano}`;
      const grupoNome = selectedGrupoSaldo === 'fundo_reserva' ? 'Fundo de Reserva' : 'Extraordinário';

      // Exportar e disparar download automático da planilha Excel
      exportRelatorio004BExcel(result.items, {
        mesAnoFormatado,
        grupoSaldo: selectedGrupoSaldo,
        grupoSaldoNome: grupoNome,
      });

      const safeGrupo = grupoNome.toLowerCase().replace(/\s+/g, '_');
      const filename = `relatorio_004b_${safeGrupo}_${mes}-${ano}.xlsx`;

      setSuccessInfo({
        totalCondominios: result.totalCondominios,
        totalGeral: result.totalGeral,
        filename,
        items: result.items,
      });
    } catch (err: any) {
      setErrorMsg(err.message || 'Ocorreu um erro ao gerar o relatório.');
    } finally {
      setGenerating(false);
    }
  };

  const percentProgress = progress.total > 0 ? Math.round((progress.processed / progress.total) * 100) : 0;
  const currentTestCond = condominios.find((c) => String(c.id) === String(testCondominioId)) || condominios[0];

  return (
    <div className="max-w-4xl mx-auto space-y-6 animate-in fade-in duration-200">
      {/* Header do Módulo */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-6 sm:p-7 shadow-xs">
        <div className="flex items-start gap-4">
          <div className="w-12 h-12 rounded-2xl bg-emerald-600/10 text-emerald-700 flex items-center justify-center shrink-0 border border-emerald-200/60 shadow-2xs">
            <FileSpreadsheet className="w-6 h-6" />
          </div>
          <div className="flex-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl font-bold text-slate-900 tracking-tight">
                Relatório 004B - Composição das Cobranças (Arrecadação)
              </h1>
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                Excel Direto (.xlsx)
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1 max-w-2xl leading-relaxed">
              Extrai o <strong>valor total arrecadado no mês</strong> correspondente ao <strong>Relatório 004B da Superlógica</strong> (Fundo de Reserva / Extraordinário).
            </p>
          </div>
        </div>
      </div>

      {/* Card de Configuração e Exportação */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-6 sm:p-7 shadow-xs space-y-6">
        {/* Switcher de Modo: Teste Rápido (1 Condomínio) vs Todos */}
        <div className="p-4 bg-purple-50/70 border border-purple-200 rounded-xl space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <FlaskConical className="w-4 h-4 text-purple-700" />
              <span className="text-xs font-bold text-purple-950 uppercase tracking-wider">
                Modo de Execução
              </span>
            </div>
            
            <div className="flex items-center bg-white p-1 rounded-lg border border-purple-200 shadow-2xs">
              <button
                type="button"
                onClick={() => setScopeMode('unico')}
                disabled={generating}
                className={`px-3 py-1 rounded-md text-xs font-bold transition-all cursor-pointer ${
                  scopeMode === 'unico'
                    ? 'bg-purple-600 text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                } disabled:opacity-50`}
              >
                ⚡ Teste em 1 Condomínio (Instantâneo)
              </button>

              <button
                type="button"
                onClick={() => setScopeMode('todos')}
                disabled={generating}
                className={`px-3 py-1 rounded-md text-xs font-bold transition-all cursor-pointer ${
                  scopeMode === 'todos'
                    ? 'bg-purple-600 text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                } disabled:opacity-50`}
              >
                🏢 Todos os Condomínios ({condominios.length})
              </button>
            </div>
          </div>

          {/* Seletor do Condomínio de Teste */}
          {scopeMode === 'unico' && (
            <div className="pt-1">
              <label className="block text-[11px] font-bold text-purple-900 uppercase tracking-wider mb-1">
                Selecione o condomínio para o teste:
              </label>
              <select
                value={testCondominioId}
                onChange={(e) => setTestCondominioId(e.target.value)}
                disabled={generating}
                className="w-full px-3 py-2 bg-white border border-purple-300 rounded-lg text-xs font-bold text-slate-800 focus:ring-2 focus:ring-purple-500 focus:outline-none cursor-pointer disabled:opacity-50"
              >
                {condominios.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.nome} (ID #{c.id}) {c.cnpj ? `• CNPJ: ${c.cnpj}` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
          {/* 1. Seleção do Mês Desejado */}
          <div className="space-y-2">
            <label className="block text-xs font-bold text-slate-700">
              1. Mês de Liquidação (Referência)
            </label>
            <div className="relative">
              <input
                type="month"
                value={selectedMesAno}
                onChange={(e) => setSelectedMesAno(e.target.value)}
                disabled={generating}
                className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-sm font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:bg-white transition-all cursor-pointer disabled:opacity-50"
              />
              <Calendar className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>

            {/* Botões de atalho */}
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={handleSetMesAnterior}
                disabled={generating}
                className="px-2.5 py-1 text-[11px] font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
              >
                Mês anterior
              </button>
              <button
                type="button"
                onClick={handleSetMesAtual}
                disabled={generating}
                className="px-2.5 py-1 text-[11px] font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
              >
                Mês atual
              </button>
            </div>
          </div>

          {/* 2. Seleção do Grupo de Saldo */}
          <div className="space-y-2">
            <label className="block text-xs font-bold text-slate-700">
              2. Grupo de Saldo
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setSelectedGrupoSaldo('fundo_reserva')}
                disabled={generating}
                className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                  selectedGrupoSaldo === 'fundo_reserva'
                    ? 'border-emerald-600 bg-emerald-50/80 text-emerald-900 ring-2 ring-emerald-500/30'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                } disabled:opacity-50`}
              >
                <div className="font-bold text-xs">Fundo de Reserva</div>
                <div className="text-[10px] text-slate-500 mt-0.5">Arrecadação F. Reserva</div>
              </button>

              <button
                type="button"
                onClick={() => setSelectedGrupoSaldo('extraordinario')}
                disabled={generating}
                className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                  selectedGrupoSaldo === 'extraordinario'
                    ? 'border-emerald-600 bg-emerald-50/80 text-emerald-900 ring-2 ring-emerald-500/30'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                } disabled:opacity-50`}
              >
                <div className="font-bold text-xs">Extraordinário</div>
                <div className="text-[10px] text-slate-500 mt-0.5">Fundo de Obras / Extras</div>
              </button>
            </div>
          </div>
        </div>

        {/* Resumo do Pedido */}
        <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-600">
          <div className="flex items-center gap-2">
            <Building2 className="w-4 h-4 text-slate-400 shrink-0" />
            <span>
              Escopo:{' '}
              <strong>
                {scopeMode === 'unico'
                  ? `1 Condomínio (${currentTestCond?.nome || 'Selecionado'})`
                  : `Todos os ${condominios.length} condomínios`}
              </strong>{' '}
              • Competência: <strong className="capitalize text-slate-800">{getMesLabel(selectedMesAno)}</strong> • Grupo:{' '}
              <strong className="text-slate-800">
                {selectedGrupoSaldo === 'fundo_reserva' ? 'Fundo de Reserva' : 'Extraordinário'}
              </strong>
            </span>
          </div>
        </div>

        {/* Barra de Progresso durante a geração */}
        {generating && (
          <div className="p-5 bg-slate-900 text-white rounded-xl shadow-lg space-y-3 animate-in fade-in duration-200">
            <div className="flex items-center justify-between text-xs font-bold">
              <span className="flex items-center gap-2 text-emerald-400">
                <RefreshCw className="w-4 h-4 animate-spin" />
                <span>Consultando dados na Superlógica...</span>
              </span>
              <span>
                {progress.processed} de {progress.total} ({percentProgress}%)
              </span>
            </div>

            <div className="w-full bg-slate-800 rounded-full h-2 overflow-hidden border border-slate-700">
              <div
                className="bg-emerald-500 h-full transition-all duration-300 rounded-full"
                style={{ width: `${percentProgress}%` }}
              />
            </div>

            <p className="text-[11px] text-slate-400 truncate">
              Processando: <span className="text-slate-200 font-medium">{progress.currentNome}</span>
            </p>
          </div>
        )}

        {/* Alerta de Sucesso com Dados Imediatos */}
        {successInfo && !generating && (
          <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-xl space-y-2 animate-in fade-in duration-150">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
              <div className="text-xs text-emerald-900 space-y-1 flex-1">
                <p className="font-bold text-sm">Planilha Excel gerada e baixada com sucesso!</p>
                <p>
                  Processado: <strong>{successInfo.totalCondominios} {successInfo.totalCondominios === 1 ? 'condomínio' : 'condomínios'}</strong> • Total Arrecadado apurado:{' '}
                  <strong className="text-emerald-900 text-sm">
                    {successInfo.totalGeral.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                  </strong>
                </p>
                <p className="text-[11px] text-emerald-700 font-medium">Arquivo salvo: {successInfo.filename}</p>
              </div>
            </div>

            {/* Tabela de resultado do teste se for 1 condomínio */}
            {successInfo.items && successInfo.items.length <= 3 && (
              <div className="mt-2 bg-white p-3 rounded-lg border border-emerald-200 text-xs space-y-2">
                {successInfo.items.map((it) => (
                  <div key={it.idCondominio} className="space-y-2">
                    <div className="flex items-center justify-between py-1">
                      <span className="font-semibold text-slate-800">{it.condominioNome}:</span>
                      <span className="font-bold text-emerald-700 text-sm">
                        {it.valorTotalArrecadado.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                      </span>
                    </div>

                    {it.itensDetalhados && it.itensDetalhados.length > 0 && (
                      <div className="pt-1 border-t border-slate-100">
                        <button
                          type="button"
                          onClick={() => setShowDetailsTable(!showDetailsTable)}
                          className="flex items-center gap-1.5 text-[11px] font-bold text-purple-700 hover:text-purple-900 cursor-pointer"
                        >
                          <Search className="w-3.5 h-3.5" />
                          <span>
                            {showDetailsTable
                              ? `Ocultar detalhamento (${it.itensDetalhados.length} lançamentos)`
                              : `Conferir detalhamento dos ${it.itensDetalhados.length} lançamentos apurados (para comparar com o PDF 004B)`}
                          </span>
                          {showDetailsTable ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                        </button>

                        {showDetailsTable && (
                          <div className="mt-2 max-h-60 overflow-y-auto border border-slate-200 rounded-lg overflow-x-auto text-[11px]">
                            <table className="w-full text-left divide-y divide-slate-200">
                              <thead className="bg-slate-50 font-bold text-slate-700 sticky top-0">
                                <tr>
                                  <th className="px-2.5 py-1.5">Unidade</th>
                                  <th className="px-2.5 py-1.5">Documento</th>
                                  <th className="px-2.5 py-1.5">Liquidação</th>
                                  <th className="px-2.5 py-1.5">Descrição</th>
                                  <th className="px-2.5 py-1.5 text-right">Valor</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100 bg-white">
                                {it.itensDetalhados.map((item, idx) => (
                                  <tr key={idx} className="hover:bg-slate-50">
                                    <td className="px-2.5 py-1 font-semibold text-slate-800">{item.unidade}</td>
                                    <td className="px-2.5 py-1 font-mono text-slate-600">{item.documento}</td>
                                    <td className="px-2.5 py-1 text-slate-600">{item.dataLiquidacao}</td>
                                    <td className="px-2.5 py-1 text-slate-700 truncate max-w-xs">{item.descricao}</td>
                                    <td className="px-2.5 py-1 text-right font-bold text-emerald-700">
                                      {item.valor.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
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
                ))}
              </div>
            )}
          </div>
        )}

        {/* Alerta de Erro */}
        {errorMsg && !generating && (
          <div className="p-4 bg-rose-50 border border-rose-200 rounded-xl flex items-start gap-3 text-xs text-rose-800">
            <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">Não foi possível gerar o relatório</p>
              <p className="mt-0.5">{errorMsg}</p>
            </div>
          </div>
        )}

        {/* Botão Principal de Ação */}
        <div className="pt-2">
          <button
            type="button"
            onClick={handleGerarEBaixarPlanilha}
            disabled={generating}
            className="w-full sm:w-auto px-6 py-3.5 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold rounded-xl shadow-xs hover:shadow-sm transition-all flex items-center justify-center gap-2.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {generating ? (
              <>
                <RefreshCw className="w-4 h-4 animate-spin" />
                <span>Gerando Planilha ({percentProgress}%)...</span>
              </>
            ) : (
              <>
                <Download className="w-4 h-4" />
                <span>
                  {scopeMode === 'unico'
                    ? '⚡ Testar e Baixar Planilha deste Condomínio'
                    : 'Gerar e Baixar Planilha de Todos os Condomínios'}
                </span>
              </>
            )}
          </button>
        </div>

        {/* Painel de Diagnóstico Superlógica (Debug) */}
        {debugLogs.length > 0 && (
          <div className="border-t border-slate-200 pt-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setShowDebugLogs(!showDebugLogs)}
                className="flex items-center gap-2 text-xs font-bold text-slate-800 hover:text-slate-900 cursor-pointer"
              >
                <Terminal className="w-4 h-4 text-purple-600" />
                <span>Diagnóstico em Tempo Real da API ({debugLogs.length} endpoints consultados)</span>
                {showDebugLogs ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>

              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(JSON.stringify(debugLogs, null, 2));
                  alert('Diagnóstico copiado para a área de transferência!');
                }}
                className="px-2.5 py-1 bg-purple-100 hover:bg-purple-200 text-purple-800 font-bold text-[11px] rounded-lg transition-colors cursor-pointer"
              >
                📋 Copiar Diagnóstico Completo
              </button>
            </div>

            {showDebugLogs && (
              <div className="p-3 bg-slate-900 text-slate-100 rounded-xl text-[11px] font-mono overflow-x-auto max-h-72 overflow-y-auto border border-slate-800">
                <pre>{JSON.stringify(debugLogs, null, 2)}</pre>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
