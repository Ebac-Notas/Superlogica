import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  PiggyBank,
  Play,
  Square,
  Loader2,
  AlertCircle,
  Search,
  ChevronDown,
  ChevronUp,
  Copy,
  Check,
  FileJson,
  Calendar,
  Building2,
  Landmark,
  X,
} from 'lucide-react';
import {
  CondominioItem,
  FundoReservaCondominioResultado,
  RelatorioFundoReservaInvestigacaoResumo,
} from '../types';
import { fetchRelatorioFundoReservaInvestigacao } from '../lib/superlogica';
import { filterAndSortCondominios, isTestCondominio888 } from '../lib/stringUtils';

interface FundoReservaViewProps {
  sessionToken: string;
  condominios: CondominioItem[];
}

function getDefaultCycle16To15(): { startIso: string; endIso: string } {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const toIso = (dt: Date) => `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
  const endMonthOffset = now.getDate() >= 15 ? 0 : -1;
  const endDate = new Date(now.getFullYear(), now.getMonth() + endMonthOffset, 15);
  const startDate = new Date(endDate.getFullYear(), endDate.getMonth() - 1, 16);
  return {
    startIso: toIso(startDate),
    endIso: toIso(endDate),
  };
}

function formatIsoToBr(iso: string): string {
  const [y, m, d] = String(iso || '').split('-');
  if (!y || !m || !d) return iso;
  return `${d}/${m}/${y}`;
}

function formatBRL(value: number): string {
  return (value || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function parseRefValue(raw: string): number | null {
  const clean = String(raw || '').replace(/R\$/gi, '').replace(/\s+/g, '').trim();
  if (!clean) return null;
  const num =
    clean.includes(',') && clean.includes('.')
      ? parseFloat(clean.replace(/\./g, '').replace(',', '.'))
      : clean.includes(',')
      ? parseFloat(clean.replace(',', '.'))
      : parseFloat(clean);
  return Number.isFinite(num) ? num : null;
}

const MOTIVO_LABEL: Record<string, string> = {
  id_gruposaldo_3: 'Grupo de Saldo 3',
  nome_grupo_fundo_reserva: 'Nome do Grupo',
  conta_1_1_3: 'Conta 1.1.3*',
  texto_fallback: 'Descrição (Texto)',
};

export const FundoReservaView: React.FC<FundoReservaViewProps> = ({
  sessionToken,
  condominios,
}) => {
  const defaultCycle = useMemo(() => getDefaultCycle16To15(), []);
  const [dataInicioIso, setDataInicioIso] = useState<string>(defaultCycle.startIso);
  const [dataFimIso, setDataFimIso] = useState<string>(defaultCycle.endIso);
  const [scopeMode, setScopeMode] = useState<'unico' | 'todos'>('unico');
  const [selectedCondominioId, setSelectedCondominioId] = useState<string>('');
  const [condoSearch, setCondoSearch] = useState<string>('');
  const [condoDropdownOpen, setCondoDropdownOpen] = useState<boolean>(false);
  const [valorReferenciaInput, setValorReferenciaInput] = useState<string>('');

  const [loading, setLoading] = useState<boolean>(false);
  const [progress, setProgress] = useState<{ processed: number; total: number; currentNome: string }>({
    processed: 0,
    total: 0,
    currentNome: '',
  });
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RelatorioFundoReservaInvestigacaoResumo | null>(null);
  const [streamItems, setStreamItems] = useState<FundoReservaCondominioResultado[]>([]);
  const [detailTab, setDetailTab] = useState<'contas_fr' | 'todas_contas' | 'despesas' | 'caixa'>('contas_fr');
  const [expandedCondoId, setExpandedCondoId] = useState<string | null>(null);
  const [copiedJson, setCopiedJson] = useState<boolean>(false);

  const abortRef = useRef<AbortController | null>(null);
  const condoPickerRef = useRef<HTMLDivElement | null>(null);

  const validCondominios = useMemo(
    () =>
      (condominios || []).filter(
        (c) => c && c.id && c.id !== '-1' && c.id !== '0' && !isTestCondominio888(c)
      ),
    [condominios]
  );

  useEffect(() => {
    if (!selectedCondominioId && validCondominios.length > 0) {
      const condo003 = validCondominios.find((c) => /^\s*003\b/.test(c.nome) || c.codigo === '003');
      setSelectedCondominioId(condo003 ? condo003.id : validCondominios[0].id);
    }
  }, [validCondominios, selectedCondominioId]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const filteredCondominios = useMemo(
    () => filterAndSortCondominios(validCondominios, condoSearch),
    [validCondominios, condoSearch]
  );

  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      if (condoPickerRef.current && !condoPickerRef.current.contains(event.target as Node)) {
        if (condoDropdownOpen) {
          if (condoSearch.trim() && filteredCondominios.length > 0) {
            setSelectedCondominioId(String(filteredCondominios[0].id));
          }
          setCondoDropdownOpen(false);
          setCondoSearch('');
        }
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [condoDropdownOpen, condoSearch, filteredCondominios]);

  const selectedCondominio = useMemo(
    () => validCondominios.find((c) => String(c.id) === String(selectedCondominioId)) || null,
    [validCondominios, selectedCondominioId]
  );

  const valorReferencia = useMemo(() => parseRefValue(valorReferenciaInput), [valorReferenciaInput]);

  const applyPreset = (preset: 'ciclo_atual' | 'ciclo_anterior' | 'mes_anterior' | 'mes_atual') => {
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth() + 1;

    if (preset === 'ciclo_atual') {
      const c = getDefaultCycle16To15();
      setDataInicioIso(c.startIso);
      setDataFimIso(c.endIso);
      return;
    }
    if (preset === 'ciclo_anterior') {
      const cur = getDefaultCycle16To15();
      const [sy, sm] = cur.startIso.split('-').map(Number);
      let prevStartY = sy;
      let prevStartM = sm - 1;
      if (prevStartM < 1) {
        prevStartM = 12;
        prevStartY -= 1;
      }
      setDataInicioIso(`${prevStartY}-${String(prevStartM).padStart(2, '0')}-16`);
      setDataFimIso(`${sy}-${String(sm).padStart(2, '0')}-15`);
      return;
    }
    if (preset === 'mes_anterior') {
      let py = y;
      let pm = m - 1;
      if (pm < 1) {
        pm = 12;
        py -= 1;
      }
      const lastDay = new Date(py, pm, 0).getDate();
      setDataInicioIso(`${py}-${String(pm).padStart(2, '0')}-01`);
      setDataFimIso(`${py}-${String(pm).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`);
      return;
    }
    const lastDay = new Date(y, m, 0).getDate();
    setDataInicioIso(`${y}-${String(m).padStart(2, '0')}-01`);
    setDataFimIso(`${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`);
  };

  const handleCancel = () => {
    abortRef.current?.abort();
  };

  const handleRun = async () => {
    if (!sessionToken) {
      setError('Sessão inválida. Faça login novamente.');
      return;
    }
    if (!dataInicioIso || !dataFimIso || dataInicioIso > dataFimIso) {
      setError('Informe um período válido (data inicial menor ou igual à data final).');
      return;
    }
    let effectiveSingleCondo = selectedCondominio;
    if (scopeMode === 'unico' && condoSearch.trim() && filteredCondominios.length > 0) {
      effectiveSingleCondo = filteredCondominios[0];
      setSelectedCondominioId(String(effectiveSingleCondo.id));
      setCondoDropdownOpen(false);
      setCondoSearch('');
    }

    const targetList =
      scopeMode === 'unico'
        ? effectiveSingleCondo
          ? [effectiveSingleCondo]
          : []
        : validCondominios;

    if (targetList.length === 0) {
      setError('Selecione pelo menos um condomínio válido.');
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);
    setResult(null);
    setStreamItems([]);
    setExpandedCondoId(null);
    setProgress({ processed: 0, total: targetList.length, currentNome: targetList[0]?.nome || '' });

    try {
      const resumo = await fetchRelatorioFundoReservaInvestigacao(sessionToken, {
        dataInicioIso,
        dataFimIso,
        condominiosList: targetList,
        incluirDetalhesCaixaEDespesas: scopeMode === 'unico',
        concurrency: 8,
        signal: controller.signal,
        onCondominioReady: (item) => {
          setStreamItems((prev) => [...prev, item]);
        },
        onProgress: (processed, total, currentNome) => {
          setProgress({ processed, total, currentNome });
        },
      });
      setResult(resumo);
    } catch (e: any) {
      if (e?.name === 'AbortError') {
        setError('Consulta cancelada pelo usuário.');
      } else {
        setError(e?.message || 'Erro ao consultar Fundo de Reserva na Superlógica.');
      }
    } finally {
      setLoading(false);
    }
  };

  const activeItems = useMemo(() => {
    const raw = result ? result.items : streamItems;
    return raw.filter((c) => !c.isCondominioTeste888);
  }, [result, streamItems]);

  const singleResult = useMemo(
    () => (scopeMode === 'unico' && activeItems.length === 1 ? activeItems[0] : null),
    [scopeMode, activeItems]
  );

  const condosComFundoReserva = useMemo(
    () =>
      activeItems
        .filter((c) => Math.abs(c.totalGrupo3OuTexto) > 0.001 || Math.abs(c.totalGrupoSaldo3) > 0.001)
        .sort((a, b) => a.condominioNome.localeCompare(b.condominioNome, 'pt-BR', { numeric: true })),
    [activeItems]
  );

  const totalGrupo3Visivel = useMemo(
    () => Math.round(activeItems.reduce((acc, c) => acc + c.totalGrupoSaldo3, 0) * 100) / 100,
    [activeItems]
  );
  const totalGrupo3OuTextoVisivel = useMemo(
    () => Math.round(activeItems.reduce((acc, c) => acc + c.totalGrupo3OuTexto, 0) * 100) / 100,
    [activeItems]
  );
  const totalConta113Visivel = useMemo(
    () => Math.round(activeItems.reduce((acc, c) => acc + c.totalConta113, 0) * 100) / 100,
    [activeItems]
  );

  const buildTestJsonPayload = () => {
    return {
      geradoEm: new Date().toISOString(),
      relatorio: 'Fundo de Reserva (Investigação Real)',
      periodo: {
        dataInicioIso,
        dataFimIso,
        label: `${formatIsoToBr(dataInicioIso)} a ${formatIsoToBr(dataFimIso)}`,
      },
      escopo: scopeMode === 'unico' ? selectedCondominio?.nome || selectedCondominioId : 'todos',
      valorReferenciaInformado: valorReferencia,
      resumoGeral: {
        totalCondominiosConsultados: activeItems.length,
        condominiosComFundoReserva: condosComFundoReserva.length,
        totalGrupoSaldo3: totalGrupo3Visivel,
        totalGrupo3OuTexto: totalGrupo3OuTextoVisivel,
        totalConta113: totalConta113Visivel,
        totalPaginasBuscadas: result?.totalPagesFetched ?? activeItems.reduce((acc, c) => acc + c.pagesFetched, 0),
        erros: result?.condominiosComErro || [],
      },
      condominios: activeItems.map((c) => ({
        idCondominio: c.idCondominio,
        condominioNome: c.condominioNome,
        criterios: {
          cobrancasGrupoSaldo3_liquidacao: c.totalGrupoSaldo3,
          cobrancasGrupo3OuTexto_liquidacao: c.totalGrupo3OuTexto,
          cobrancasConta113_liquidacao: c.totalConta113,
          cobrancasGrupoSaldo3_credito: c.totalGrupoSaldo3Credito ?? null,
          cobrancasGrupo3OuTexto_credito: c.totalGrupo3OuTextoCredito ?? null,
          despesasGrupo3_liquidacao: c.totalDespesasGrupo3 ?? null,
          saldoLiquidoGrupo3: c.saldoLiquidoGrupo3 ?? null,
          caixaCreditosFR: c.caixaCreditosFR ?? null,
          caixaDebitosFR: c.caixaDebitosFR ?? null,
          caixaSaldoFR: c.caixaSaldoFR ?? null,
          caixaCreditosBancoFR: c.caixaCreditosBancoFR ?? null,
          caixaDebitosBancoFR: c.caixaDebitosBancoFR ?? null,
          caixaSaldoBancoFR: c.caixaSaldoBancoFR ?? null,
        },
        cobrancasBrutas: c.cobrancasBrutas,
        cobrancasNoPeriodo: c.cobrancasNoPeriodo,
        cobrancasCreditoNoPeriodo: c.cobrancasCreditoNoPeriodo ?? null,
        tiposFundoReserva: c.tiposFundoReserva,
        todasContasLiquidadas: c.todasContas,
        despesasGrupo3: c.despesasGrupo3 ?? [],
        todasDespesasContas: c.todasDespesasContas ?? [],
        contasBancarias: c.contasBancarias ?? [],
        caixaTotalLancamentos: c.caixaTotalLancamentos ?? null,
        caixaLancamentosFR: c.caixaLancamentos ?? [],
        erro: c.erro || null,
        erroDetalhe: c.erroDetalhe || null,
      })),
    };
  };

  const handleCopyJson = async () => {
    const json = JSON.stringify(buildTestJsonPayload(), null, 2);
    try {
      await navigator.clipboard.writeText(json);
      setCopiedJson(true);
      setTimeout(() => setCopiedJson(false), 2500);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = json;
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      setCopiedJson(true);
      setTimeout(() => setCopiedJson(false), 2500);
    }
  };

  const handleDownloadJson = () => {
    const json = JSON.stringify(buildTestJsonPayload(), null, 2);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const condoSlug =
      scopeMode === 'unico' && selectedCondominio
        ? `_${selectedCondominio.nome.slice(0, 12).replace(/[^a-zA-Z0-9]/g, '_')}`
        : '_todos';
    a.download = `fundo_reserva_testes${condoSlug}_${dataInicioIso}_a_${dataFimIso}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const renderDiffBadge = (value: number | undefined) => {
    if (valorReferencia === null || value === undefined) {
      return <span className="text-xs text-slate-400">—</span>;
    }
    const diff = Math.round((value - valorReferencia) * 100) / 100;
    if (Math.abs(diff) < 0.01) {
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
          EXATO!
        </span>
      );
    }
    const sign = diff > 0 ? '+' : '';
    return (
      <span className="text-xs font-mono tabular-nums text-slate-600">
        {sign}
        {formatBRL(diff)}
      </span>
    );
  };

  const progressPct =
    progress.total > 0 ? Math.min(100, Math.round((progress.processed / progress.total) * 100)) : 0;

  return (
    <div className="space-y-5">
      {/* Cabeçalho */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-700 shrink-0">
              <PiggyBank className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-slate-900 leading-tight">Fundo de Reserva</h1>
              <p className="text-xs text-slate-500 mt-0.5">
                Consulta real na API Superlógica para validação dos lançamentos de Fundo de Reserva e exportação do JSON de testes.
              </p>
            </div>
          </div>

          {activeItems.length > 0 && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleCopyJson}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
              >
                {copiedJson ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    <span className="text-emerald-700">JSON Copiado!</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copiar JSON Testes</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={handleDownloadJson}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
              >
                <FileJson className="w-3.5 h-3.5 text-slate-600" />
                <span>Baixar JSON</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Filtros e Ações */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-700">
            <Building2 className="w-4 h-4 text-slate-400" />
            <span>Escopo da Consulta</span>
          </div>
          <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-1">
            <button
              type="button"
              onClick={() => setScopeMode('unico')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                scopeMode === 'unico'
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              1 Condomínio (Detalhado)
            </button>
            <button
              type="button"
              onClick={() => setScopeMode('todos')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                scopeMode === 'todos'
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Todos ({validCondominios.length})
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
          {/* Período */}
          <div className="lg:col-span-5 space-y-2">
            <label className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5 text-slate-400" />
              <span>Período de Arrecadação</span>
            </label>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <span className="block text-[11px] text-slate-500 mb-1">Data inicial</span>
                <input
                  type="date"
                  value={dataInicioIso}
                  onChange={(e) => setDataInicioIso(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-medium bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>
              <div>
                <span className="block text-[11px] text-slate-500 mb-1">Data final</span>
                <input
                  type="date"
                  value={dataFimIso}
                  onChange={(e) => setDataFimIso(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-medium bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              <button
                type="button"
                onClick={() => applyPreset('ciclo_atual')}
                className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors cursor-pointer"
              >
                16 a 15 (Atual)
              </button>
              <button
                type="button"
                onClick={() => applyPreset('ciclo_anterior')}
                className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors cursor-pointer"
              >
                16 a 15 (Anterior)
              </button>
              <button
                type="button"
                onClick={() => applyPreset('mes_anterior')}
                className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors cursor-pointer"
              >
                Mês anterior
              </button>
              <button
                type="button"
                onClick={() => applyPreset('mes_atual')}
                className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors cursor-pointer"
              >
                Mês atual
              </button>
            </div>
          </div>

          {/* Condomínio (quando 1 Condomínio) */}
          {scopeMode === 'unico' && (
            <div className="lg:col-span-4 space-y-2" ref={condoPickerRef}>
              <label className="text-xs font-semibold text-slate-700 block">Condomínio</label>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={condoDropdownOpen ? condoSearch : selectedCondominio?.nome || ''}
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
                  disabled={loading}
                  placeholder="Digite o código ou nome do condomínio..."
                  className="w-full pl-9 pr-9 py-2 bg-white border border-slate-200 rounded-xl text-xs font-medium text-slate-800 placeholder:font-normal placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500 disabled:opacity-50"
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
                            className={`w-full text-left px-3 py-2 text-xs transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                              isSelected
                                ? 'bg-emerald-50 text-emerald-800 font-semibold'
                                : 'text-slate-700 hover:bg-slate-50 font-medium'
                            }`}
                          >
                            <span className="truncate">{c.nome}</span>
                          </button>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
              <p className="text-[11px] text-slate-400">
                Digite o número ou nome e clique no condomínio (ou pressione Enter).
              </p>
            </div>
          )}

          {/* Valor de Referência opcional */}
          <div className={scopeMode === 'unico' ? 'lg:col-span-3 space-y-2' : 'lg:col-span-4 space-y-2'}>
            <label className="text-xs font-semibold text-slate-700 block">
              Valor de Referência Superlógica (opcional)
            </label>
            <input
              type="text"
              value={valorReferenciaInput}
              onChange={(e) => setValorReferenciaInput(e.target.value)}
              placeholder="Ex: 4.520,80"
              className="w-full px-3 py-2 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
            <p className="text-[11px] text-slate-400">
              Informe o valor do relatório no Superlógica para conferência automática.
            </p>
          </div>
        </div>

        {/* Botão de Consulta */}
        <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-500">
            <span className="font-semibold text-slate-700">
              {scopeMode === 'unico'
                ? selectedCondominio?.nome || 'Selecione um condomínio'
                : `${validCondominios.length} condomínios`}
            </span>
            <span className="mx-2 text-slate-300">•</span>
            <span>
              {formatIsoToBr(dataInicioIso)} a {formatIsoToBr(dataFimIso)}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {loading ? (
              <button
                type="button"
                onClick={handleCancel}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold transition-colors cursor-pointer"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                <span>Cancelar</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleRun}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-xs transition-colors cursor-pointer"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>Consultar Fundo de Reserva</span>
              </button>
            )}
          </div>
        </div>

        {/* Barra de Progresso */}
        {loading && (
          <div className="space-y-1.5 pt-1">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-600 flex items-center gap-2 truncate">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-600 shrink-0" />
                <span className="truncate">Consultando: {progress.currentNome || '...'}</span>
              </span>
              <span className="font-mono tabular-nums text-slate-500 shrink-0">
                {progress.processed}/{progress.total} ({progressPct}%)
              </span>
            </div>
            <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
              <div
                className="h-full bg-emerald-600 transition-all duration-200 rounded-full"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>
        )}

        {error && (
          <div className="rounded-xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-xs text-rose-800 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
            <span>{error}</span>
          </div>
        )}
      </div>

      {/* RESULTADO MODO 1 CONDOMÍNIO (COMPARATIVO DETALHADO) */}
      {singleResult && (
        <div className="space-y-4">
          {/* Tabela Comparativa de Critérios Reais */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  Comparativo de Critérios Reais — {singleResult.condominioNome}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Período {formatIsoToBr(dataInicioIso)} a {formatIsoToBr(dataFimIso)} •{' '}
                  {singleResult.cobrancasNoPeriodo} cobranças liquidadas no período
                </p>
              </div>
              {valorReferencia !== null && (
                <div className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5">
                  <span className="text-slate-500">Referência: </span>
                  <span className="font-bold font-mono tabular-nums text-slate-900">
                    {formatBRL(valorReferencia)}
                  </span>
                </div>
              )}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    <th className="py-2.5 px-5">Critério / Origem Real na API</th>
                    <th className="py-2.5 px-4 text-right">Valor Apurado</th>
                    <th className="py-2.5 px-5 text-right">Conferência</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  <tr className="hover:bg-slate-50/70">
                    <td className="py-3 px-5">
                      <div className="font-semibold text-slate-900">
                        Cobranças Liquidadas • Grupo de Saldo 3 (Fundo de Reserva)
                      </div>
                      <div className="text-[11px] text-slate-500">
                        cobranca/index (filtrarpor=liquidacao) • id_gruposaldo_gs = 3
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-bold text-emerald-700 text-sm">
                      {formatBRL(singleResult.totalGrupoSaldo3)}
                    </td>
                    <td className="py-3 px-5 text-right">{renderDiffBadge(singleResult.totalGrupoSaldo3)}</td>
                  </tr>

                  <tr className="hover:bg-slate-50/70">
                    <td className="py-3 px-5">
                      <div className="font-semibold text-slate-900">
                        Cobranças Liquidadas • Grupo 3 + Conta 1.1.3* + Texto Fundo de Reserva
                      </div>
                      <div className="text-[11px] text-slate-500">
                        Inclui contas 1.1.3* ou descrições de Fundo de Reserva mesmo fora do Grupo 3
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-bold text-slate-900 text-sm">
                      {formatBRL(singleResult.totalGrupo3OuTexto)}
                    </td>
                    <td className="py-3 px-5 text-right">{renderDiffBadge(singleResult.totalGrupo3OuTexto)}</td>
                  </tr>

                  <tr className="hover:bg-slate-50/70">
                    <td className="py-3 px-5">
                      <div className="font-semibold text-slate-900">
                        Cobranças Liquidadas • Apenas Conta 1.1.3*
                      </div>
                      <div className="text-[11px] text-slate-500">
                        Filtra estritamente pelo código de conta contábil 1.1.3*
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-800">
                      {formatBRL(singleResult.totalConta113)}
                    </td>
                    <td className="py-3 px-5 text-right">{renderDiffBadge(singleResult.totalConta113)}</td>
                  </tr>

                  <tr className="hover:bg-slate-50/70">
                    <td className="py-3 px-5">
                      <div className="font-semibold text-slate-900">
                        Cobranças Liquidadas • Data de Crédito (Grupo 3)
                      </div>
                      <div className="text-[11px] text-slate-500">
                        cobranca/index (filtrarpor=credito) • {singleResult.cobrancasCreditoNoPeriodo ?? 0} cobranças
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-800">
                      {formatBRL(singleResult.totalGrupoSaldo3Credito ?? 0)}
                    </td>
                    <td className="py-3 px-5 text-right">
                      {renderDiffBadge(singleResult.totalGrupoSaldo3Credito)}
                    </td>
                  </tr>

                  <tr className="hover:bg-slate-50/70">
                    <td className="py-3 px-5">
                      <div className="font-semibold text-slate-900">
                        Saldo Líquido Grupo 3 (Receitas − Despesas Grupo 3)
                      </div>
                      <div className="text-[11px] text-slate-500">
                        Despesas Grupo 3 no período: {formatBRL(singleResult.totalDespesasGrupo3 ?? 0)}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-800">
                      {formatBRL(singleResult.saldoLiquidoGrupo3 ?? singleResult.totalGrupoSaldo3)}
                    </td>
                    <td className="py-3 px-5 text-right">
                      {renderDiffBadge(singleResult.saldoLiquidoGrupo3)}
                    </td>
                  </tr>

                  <tr className="hover:bg-slate-50/70">
                    <td className="py-3 px-5">
                      <div className="font-semibold text-slate-900">
                        Extrato / Caixa • Conta Bancária de Fundo de Reserva (Créditos)
                      </div>
                      <div className="text-[11px] text-slate-500">
                        Débitos na conta FR: {formatBRL(singleResult.caixaDebitosBancoFR ?? 0)} • Saldo:{' '}
                        {formatBRL(singleResult.caixaSaldoBancoFR ?? 0)}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-800">
                      {formatBRL(singleResult.caixaCreditosBancoFR ?? 0)}
                    </td>
                    <td className="py-3 px-5 text-right">
                      {renderDiffBadge(singleResult.caixaCreditosBancoFR)}
                    </td>
                  </tr>

                  <tr className="hover:bg-slate-50/70">
                    <td className="py-3 px-5">
                      <div className="font-semibold text-slate-900">
                        Extrato / Caixa • Lançamentos classificados como FR (Créditos)
                      </div>
                      <div className="text-[11px] text-slate-500">
                        Débitos FR no caixa: {formatBRL(singleResult.caixaDebitosFR ?? 0)} • Saldo:{' '}
                        {formatBRL(singleResult.caixaSaldoFR ?? 0)}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-800">
                      {formatBRL(singleResult.caixaCreditosFR ?? 0)}
                    </td>
                    <td className="py-3 px-5 text-right">{renderDiffBadge(singleResult.caixaCreditosFR)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* Abas de Inspeção dos Lançamentos Reais */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="px-5 pt-3 border-b border-slate-200 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setDetailTab('contas_fr')}
                className={`px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors cursor-pointer -mb-px ${
                  detailTab === 'contas_fr'
                    ? 'border-emerald-600 text-emerald-700'
                    : 'border-transparent text-slate-500 hover:text-slate-900'
                }`}
              >
                Contas de Fundo de Reserva ({singleResult.tiposFundoReserva.length})
              </button>
              <button
                type="button"
                onClick={() => setDetailTab('todas_contas')}
                className={`px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors cursor-pointer -mb-px ${
                  detailTab === 'todas_contas'
                    ? 'border-emerald-600 text-emerald-700'
                    : 'border-transparent text-slate-500 hover:text-slate-900'
                }`}
              >
                Todas as Contas Liquidadas ({singleResult.todasContas.length})
              </button>
              <button
                type="button"
                onClick={() => setDetailTab('despesas')}
                className={`px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors cursor-pointer -mb-px ${
                  detailTab === 'despesas'
                    ? 'border-emerald-600 text-emerald-700'
                    : 'border-transparent text-slate-500 hover:text-slate-900'
                }`}
              >
                Despesas Grupo 3 ({singleResult.despesasGrupo3?.length ?? 0})
              </button>
              <button
                type="button"
                onClick={() => setDetailTab('caixa')}
                className={`px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors cursor-pointer -mb-px ${
                  detailTab === 'caixa'
                    ? 'border-emerald-600 text-emerald-700'
                    : 'border-transparent text-slate-500 hover:text-slate-900'
                }`}
              >
                Caixa / Bancos ({singleResult.caixaLancamentos?.length ?? 0})
              </button>
            </div>

            <div className="p-5">
              {detailTab === 'contas_fr' && (
                singleResult.tiposFundoReserva.length === 0 ? (
                  <p className="text-xs text-slate-500 text-center py-6">
                    Nenhuma conta classificada como Fundo de Reserva nas cobranças liquidadas deste período.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 text-[11px] uppercase text-slate-500">
                          <th className="py-2 pr-3">Conta</th>
                          <th className="py-2 px-3">Descrição / Tipo</th>
                          <th className="py-2 px-3">Grupo Saldo</th>
                          <th className="py-2 px-3">Critério</th>
                          <th className="py-2 px-3 text-right">Lanç.</th>
                          <th className="py-2 pl-3 text-right">Valor</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {singleResult.tiposFundoReserva.map((t, idx) => (
                          <tr key={`${t.conta}_${t.tipo}_${idx}`}>
                            <td className="py-2.5 pr-3 font-mono text-slate-600">{t.conta}</td>
                            <td className="py-2.5 px-3">
                              <div className="font-semibold text-slate-900">{t.tipo}</div>
                              {t.descricoesOriginais.length > 0 && (
                                <div className="text-[11px] text-slate-400">
                                  {t.descricoesOriginais.join(' • ')}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-slate-600">
                              {t.idGrupoSaldo ? `${t.idGrupoSaldo} — ${t.grupoSaldoNome || '-'}` : '-'}
                            </td>
                            <td className="py-2.5 px-3">
                              <span className="inline-flex px-2 py-0.5 rounded-md text-[11px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                                {MOTIVO_LABEL[t.matchMotivo] || t.matchMotivo}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600">
                              {t.quantidade}
                            </td>
                            <td className="py-2.5 pl-3 text-right font-mono tabular-nums font-bold text-emerald-700">
                              {formatBRL(t.valor)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              )}

              {detailTab === 'todas_contas' && (
                singleResult.todasContas.length === 0 ? (
                  <p className="text-xs text-slate-500 text-center py-6">
                    Nenhuma conta liquidada encontrada no período.
                  </p>
                ) : (
                  <div className="overflow-x-auto max-h-[420px] overflow-y-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="sticky top-0 bg-white">
                        <tr className="border-b border-slate-200 text-[11px] uppercase text-slate-500">
                          <th className="py-2 pr-3">Conta</th>
                          <th className="py-2 px-3">Descrição</th>
                          <th className="py-2 px-3">Grupo Saldo</th>
                          <th className="py-2 px-3 text-right">Lanç.</th>
                          <th className="py-2 pl-3 text-right">Valor</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {singleResult.todasContas.map((c, idx) => (
                          <tr
                            key={`${c.conta}_${c.descricao}_${idx}`}
                            className={c.classificacao === 'fundo_reserva' ? 'bg-emerald-50/50' : ''}
                          >
                            <td className="py-2 pr-3 font-mono text-slate-600">{c.conta}</td>
                            <td className="py-2 px-3 font-medium text-slate-900">
                              {c.descricao}
                              {c.complemento ? (
                                <span className="text-slate-400 font-normal"> ({c.complemento})</span>
                              ) : null}
                            </td>
                            <td className="py-2 px-3 text-slate-600">
                              {c.idGrupoSaldo} — {c.grupoSaldoNome}
                            </td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-600">
                              {c.quantidade}
                            </td>
                            <td className="py-2 pl-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                              {formatBRL(c.valor)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              )}

              {detailTab === 'despesas' && (
                (singleResult.despesasGrupo3?.length ?? 0) === 0 ? (
                  <p className="text-xs text-slate-500 text-center py-6">
                    Nenhuma despesa liquidada no Grupo 3 (Fundo de Reserva) neste período.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 text-[11px] uppercase text-slate-500">
                          <th className="py-2 pr-3">Conta</th>
                          <th className="py-2 px-3">Descrição</th>
                          <th className="py-2 px-3">Grupo Saldo</th>
                          <th className="py-2 px-3 text-right">Lanç.</th>
                          <th className="py-2 pl-3 text-right">Valor</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {(singleResult.despesasGrupo3 || []).map((d, idx) => (
                          <tr key={`${d.conta}_${d.descricao}_${idx}`}>
                            <td className="py-2 pr-3 font-mono text-slate-600">{d.conta}</td>
                            <td className="py-2 px-3 font-medium text-slate-900">{d.descricao}</td>
                            <td className="py-2 px-3 text-slate-600">
                              {d.idGrupoSaldo} — {d.grupoSaldoNome}
                            </td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-600">
                              {d.quantidade}
                            </td>
                            <td className="py-2 pl-3 text-right font-mono tabular-nums font-semibold text-rose-700">
                              {formatBRL(d.valor)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              )}

              {detailTab === 'caixa' && (
                <div className="space-y-4">
                  {/* Contas bancárias do condomínio */}
                  {singleResult.contasBancarias && singleResult.contasBancarias.length > 0 && (
                    <div>
                      <h3 className="text-xs font-semibold text-slate-700 mb-2 flex items-center gap-1.5">
                        <Landmark className="w-3.5 h-3.5 text-slate-400" />
                        <span>Contas Bancárias Cadastradas ({singleResult.contasBancarias.length})</span>
                      </h3>
                      <div className="flex flex-wrap gap-2">
                        {singleResult.contasBancarias.map((b) => (
                          <div
                            key={`${b.id}_${b.conta}`}
                            className={`px-3 py-1.5 rounded-lg border text-xs ${
                              b.isContaFR
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-900 font-semibold'
                                : 'bg-slate-50 border-slate-200 text-slate-600'
                            }`}
                          >
                            #{b.id} • {b.descricao} {b.conta ? `(${b.conta})` : ''}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Lançamentos de caixa relacionados a FR */}
                  {(singleResult.caixaLancamentos?.length ?? 0) === 0 ? (
                    <p className="text-xs text-slate-500 text-center py-6">
                      Nenhum lançamento de caixa relacionado a Fundo de Reserva encontrado no período (total no caixa:{' '}
                      {singleResult.caixaTotalLancamentos ?? 0}).
                    </p>
                  ) : (
                    <div className="overflow-x-auto max-h-[380px] overflow-y-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead className="sticky top-0 bg-white">
                          <tr className="border-b border-slate-200 text-[11px] uppercase text-slate-500">
                            <th className="py-2 pr-3">Data</th>
                            <th className="py-2 px-3">Conta Bancária</th>
                            <th className="py-2 px-3">Descrição / Histórico</th>
                            <th className="py-2 px-3">Tipo</th>
                            <th className="py-2 pl-3 text-right">Valor</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {(singleResult.caixaLancamentos || []).map((cx, idx) => (
                            <tr key={`${cx.data}_${cx.idContaBancaria}_${idx}`}>
                              <td className="py-2 pr-3 font-mono text-slate-600 whitespace-nowrap">{cx.data}</td>
                              <td className="py-2 px-3 text-slate-700">{cx.nomeContaBancaria}</td>
                              <td className="py-2 px-3 text-slate-900">
                                <div className="font-medium">{cx.descricao}</div>
                                {cx.historico && cx.historico !== '-' && cx.historico !== cx.descricao && (
                                  <div className="text-[11px] text-slate-400">{cx.historico}</div>
                                )}
                              </td>
                              <td className="py-2 px-3">
                                <span
                                  className={`inline-flex px-2 py-0.5 rounded text-[11px] font-medium ${
                                    cx.tipo === 'credito'
                                      ? 'bg-emerald-50 text-emerald-700'
                                      : 'bg-rose-50 text-rose-700'
                                  }`}
                                >
                                  {cx.tipo === 'credito' ? 'Crédito' : 'Débito'}
                                </span>
                              </td>
                              <td
                                className={`py-2 pl-3 text-right font-mono tabular-nums font-semibold ${
                                  cx.tipo === 'credito' ? 'text-emerald-700' : 'text-rose-700'
                                }`}
                              >
                                {cx.tipo === 'debito' ? '-' : ''}
                                {formatBRL(cx.valor)}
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
          </div>
        </div>
      )}

      {/* RESULTADO MODO TODOS OS CONDOMÍNIOS */}
      {scopeMode === 'todos' && activeItems.length > 0 && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="p-5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Fundo de Reserva de {formatIsoToBr(dataInicioIso)} a {formatIsoToBr(dataFimIso)}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {condosComFundoReserva.length} condomínios com arrecadação de Fundo de Reserva ({activeItems.length}{' '}
                consultados)
              </p>
            </div>

            <div className="flex flex-wrap gap-3">
              <div className="px-4 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200">
                <div className="text-[10px] font-bold uppercase tracking-wide text-emerald-700">
                  Grupo 3 (Oficial)
                </div>
                <div className="text-base font-bold font-mono tabular-nums text-emerald-900">
                  {formatBRL(totalGrupo3Visivel)}
                </div>
              </div>
              <div className="px-4 py-2.5 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                  Grupo 3 + Texto/1.1.3
                </div>
                <div className="text-base font-bold font-mono tabular-nums text-slate-900">
                  {formatBRL(totalGrupo3OuTextoVisivel)}
                </div>
              </div>
              <div className="px-4 py-2.5 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                  Conta 1.1.3*
                </div>
                <div className="text-base font-bold font-mono tabular-nums text-slate-900">
                  {formatBRL(totalConta113Visivel)}
                </div>
              </div>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  <th className="py-2.5 px-5">Condomínio</th>
                  <th className="py-2.5 px-4 text-right">Grupo 3</th>
                  <th className="py-2.5 px-4 text-right">Grupo 3 + Texto/1.1.3</th>
                  <th className="py-2.5 px-4 text-right">Conta 1.1.3*</th>
                  <th className="py-2.5 px-4 text-center w-12">Detalhes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {condosComFundoReserva.map((c) => {
                  const isOpen = expandedCondoId === c.idCondominio;
                  const hasDiff = Math.abs(c.totalGrupoSaldo3 - c.totalGrupo3OuTexto) > 0.01;
                  return (
                    <React.Fragment key={c.idCondominio}>
                      <tr
                        onClick={() => setExpandedCondoId(isOpen ? null : c.idCondominio)}
                        className="hover:bg-slate-50 cursor-pointer"
                      >
                        <td className="py-3 px-5 font-semibold text-slate-900">
                          <div className="flex items-center gap-2">
                            <span>{c.condominioNome}</span>
                            {hasDiff && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-100 text-amber-800">
                                Diferença entre critérios
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums font-bold text-emerald-700">
                          {formatBRL(c.totalGrupoSaldo3)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-900">
                          {formatBRL(c.totalGrupo3OuTexto)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-600">
                          {formatBRL(c.totalConta113)}
                        </td>
                        <td className="py-3 px-4 text-center text-slate-400">
                          {isOpen ? (
                            <ChevronUp className="w-4 h-4 mx-auto" />
                          ) : (
                            <ChevronDown className="w-4 h-4 mx-auto" />
                          )}
                        </td>
                      </tr>
                      {isOpen && (
                        <tr className="bg-slate-50/70">
                          <td colSpan={5} className="px-5 py-3">
                            <div className="space-y-2">
                              {c.tiposFundoReserva.map((t, idx) => (
                                <div
                                  key={`${t.conta}_${t.tipo}_${idx}`}
                                  className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-lg px-3 py-2 text-xs"
                                >
                                  <div className="flex items-center gap-2 min-w-0">
                                    <span className="font-mono text-slate-500">{t.conta}</span>
                                    <span className="font-semibold text-slate-900 truncate">{t.tipo}</span>
                                    <span className="px-2 py-0.5 rounded text-[10px] bg-emerald-50 text-emerald-700">
                                      {MOTIVO_LABEL[t.matchMotivo] || t.matchMotivo}
                                    </span>
                                  </div>
                                  <div className="flex items-center gap-4 font-mono tabular-nums">
                                    <span className="text-slate-500">{t.quantidade} lanç.</span>
                                    <span className="font-bold text-emerald-700">{formatBRL(t.valor)}</span>
                                  </div>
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
        </div>
      )}
    </div>
  );
};
