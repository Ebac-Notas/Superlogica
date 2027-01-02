import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Wallet,
  Building2,
  Calendar,
  Search,
  X,
  ChevronDown,
  ChevronUp,
  Check,
  Play,
  Square,
  FileText,
  RefreshCw,
  AlertCircle,
  CheckCircle2,
  Copy,
  FileJson,
  CalendarCheck2,
  TrendingUp,
} from 'lucide-react';
import { CondominioItem, SaldosAtuaisResultado } from '../types';
import { fetchSaldosAtuaisCondominio } from '../lib/superlogica';
import { exportSaldosAtuaisPdf } from '../lib/relatorio004bExport';
import {
  extractCondominioCode3,
  filterAndSortCondominios,
  isTestCondominio888,
} from '../lib/stringUtils';

interface SaldosAtuaisViewProps {
  sessionToken: string;
  condominios: CondominioItem[];
  activeCondominioId?: string;
}

function toIsoDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function formatDateBr(iso: string): string {
  const [y, m, d] = String(iso || '').split('-');
  if (!y || !m || !d) return iso;
  return `${d}/${m}/${y}`;
}

function getFullMonthRange(baseDate: Date, offsetMonths = -1): { inicio: string; fim: string } {
  const first = new Date(baseDate.getFullYear(), baseDate.getMonth() + offsetMonths, 1);
  const last = new Date(baseDate.getFullYear(), baseDate.getMonth() + offsetMonths + 1, 0);
  return { inicio: toIsoDate(first), fim: toIsoDate(last) };
}

function formatAccountingCell(
  val: number,
  forceParentheses = false
): { text: string; isRed: boolean } {
  const safe = Number.isFinite(val) ? val : 0;
  const absFormatted = Math.abs(safe).toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (safe < -0.004) {
    return { text: `(${absFormatted})`, isRed: true };
  }
  if (forceParentheses && Math.abs(safe) >= 0.004) {
    return { text: `(${absFormatted})`, isRed: true };
  }
  return { text: absFormatted, isRed: false };
}

export const SaldosAtuaisView: React.FC<SaldosAtuaisViewProps> = ({
  sessionToken,
  condominios = [],
  activeCondominioId,
}) => {
  const todayIso = toIsoDate(new Date());
  const prevMonth = getFullMonthRange(new Date(), -1);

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

  const [modo, setModo] = useState<'previsao_atual' | 'periodo_fechado'>('previsao_atual');
  const [dataInicio, setDataInicio] = useState<string>(prevMonth.inicio);
  const [dataFim, setDataFim] = useState<string>(prevMonth.fim);
  const [dataAlvo, setDataAlvo] = useState<string>(todayIso);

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
    const condo162 = condominiosOficiais.find((c) => extractCondominioCode3(c) === '162');
    setSelectedCondominioId(String((condo162 || condominiosOficiais[0]).id));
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
  const [loading, setLoading] = useState<boolean>(false);
  const [progressMsg, setProgressMsg] = useState<string>('');
  const [resultado, setResultado] = useState<SaldosAtuaisResultado | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastDownloadedFile, setLastDownloadedFile] = useState<string | null>(null);
  const [copiedJson, setCopiedJson] = useState<boolean>(false);
  const [showDiagnostics, setShowDiagnostics] = useState<boolean>(false);

  const currentSelectedCond =
    condominiosOficiais.find((c) => String(c.id) === String(selectedCondominioId)) ||
    condominiosOficiais[0];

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

  const cancelarConsulta = () => {
    abortRef.current?.abort();
  };

  const executarConsulta = async () => {
    if (!sessionToken) {
      setErrorMsg('Sessão expirada. Por favor, recarregue a página.');
      return;
    }

    let targetCond = currentSelectedCond;
    if (condoSearch.trim() && filteredCondominios.length > 0) {
      targetCond = filteredCondominios[0];
      setSelectedCondominioId(String(targetCond.id));
      setCondoDropdownOpen(false);
      setCondoSearch('');
    }

    if (!targetCond) {
      setErrorMsg('Selecione um condomínio para consultar os saldos.');
      return;
    }

    if (modo === 'periodo_fechado' && (!dataInicio || !dataFim || dataInicio > dataFim)) {
      setErrorMsg('Informe um período válido (Data Inicial menor ou igual à Data Final).');
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setErrorMsg(null);
    setLastDownloadedFile(null);
    setCopiedJson(false);
    setProgressMsg('Iniciando consulta na Superlógica...');

    try {
      const res = await fetchSaldosAtuaisCondominio(sessionToken, {
        condominio: targetCond,
        modo,
        dataInicioIso: modo === 'periodo_fechado' ? dataInicio : undefined,
        dataFimIso: modo === 'periodo_fechado' ? dataFim : undefined,
        dataAlvoIso: modo === 'previsao_atual' ? dataAlvo || todayIso : undefined,
        signal: controller.signal,
        onProgress: (msg) => setProgressMsg(msg),
      });
      setResultado(res);
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        setErrorMsg('Consulta interrompida pelo usuário.');
      } else {
        setErrorMsg(err?.message || 'Erro ao consultar saldos do condomínio.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleBaixarPdf = () => {
    if (!resultado) return;
    const filename = exportSaldosAtuaisPdf(resultado);
    setLastDownloadedFile(filename);
  };

  const buildDebugJsonString = () => {
    if (!resultado) return '';
    return JSON.stringify(
      {
        geradoEm: new Date().toISOString(),
        relatorio: 'Saldos Atuais (Resumo Financeiro W016B)',
        ...resultado,
      },
      null,
      2
    );
  };

  const handleCopiarJson = async () => {
    if (!resultado) return;
    try {
      await navigator.clipboard.writeText(buildDebugJsonString());
      setCopiedJson(true);
      setTimeout(() => setCopiedJson(false), 2500);
    } catch {
      setErrorMsg('Não foi possível copiar o JSON para a área de transferência.');
    }
  };

  const handleBaixarJson = () => {
    if (!resultado) return;
    const content = buildDebugJsonString();
    const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeCond = (resultado.codigoCondominio || resultado.idCondominio || 'condominio').replace(
      /[^a-zA-Z0-9_-]+/g,
      '_'
    );
    a.download = `conferencia_saldos_${safeCond}_${resultado.modo}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const emitidoAgora = useMemo(
    () =>
      new Date().toLocaleString('pt-BR', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }),
    [resultado]
  );

  return (
    <div className="max-w-5xl mx-auto space-y-5 animate-in fade-in duration-200">
      {/* Cabeçalho */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-5 sm:p-6 shadow-xs">
        <div className="flex items-start gap-4">
          <div className="w-11 h-11 rounded-xl bg-blue-600/10 text-blue-700 flex items-center justify-center shrink-0 border border-blue-200/60">
            <Wallet className="w-5 h-5" />
          </div>
          <div className="flex-1 min-w-0">
            <h1 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight">
              Saldos Atuais (Resumo Financeiro)
            </h1>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              Consulta os saldos do último demonstrativo contábil fechado e apura as entradas e saídas reais por conta e grupo de saldo (Ordinário, Extraordinário e Fundo de Reserva).
            </p>
          </div>
        </div>
      </div>

      {/* Painel de Configuração */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-5 sm:p-6 shadow-xs space-y-5">
        {/* Seletor de Modo */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <button
            type="button"
            disabled={loading}
            onClick={() => setModo('previsao_atual')}
            className={`p-3.5 rounded-xl border text-left transition-colors cursor-pointer disabled:opacity-50 ${
              modo === 'previsao_atual'
                ? 'bg-slate-900 text-white border-slate-900 shadow-xs'
                : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100/80'
            }`}
          >
            <div className="flex items-center gap-2 text-xs font-bold">
              <TrendingUp className="w-4 h-4 shrink-0" />
              <span>Previsão Atual (Último Fechamento → Hoje)</span>
            </div>
            <p
              className={`text-[11px] mt-1 leading-snug ${
                modo === 'previsao_atual' ? 'text-slate-300' : 'text-slate-500'
              }`}
            >
              Parte dos saldos finais do último balancete fechado e soma entradas/saídas liquidadas até a data atual.
            </p>
          </button>

          <button
            type="button"
            disabled={loading}
            onClick={() => setModo('periodo_fechado')}
            className={`p-3.5 rounded-xl border text-left transition-colors cursor-pointer disabled:opacity-50 ${
              modo === 'periodo_fechado'
                ? 'bg-slate-900 text-white border-slate-900 shadow-xs'
                : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100/80'
            }`}
          >
            <div className="flex items-center gap-2 text-xs font-bold">
              <CalendarCheck2 className="w-4 h-4 shrink-0" />
              <span>Período Específico (Resumo W016B)</span>
            </div>
            <p
              className={`text-[11px] mt-1 leading-snug ${
                modo === 'periodo_fechado' ? 'text-slate-300' : 'text-slate-500'
              }`}
            >
              Consulta o Resumo Financeiro de um período fechado específico (ex.: 01/11/2026 a 30/11/2026) para conferência.
            </p>
          </button>
        </div>

        {/* Seleção de Condomínio + Período */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
          {/* Condomínio pesquisável */}
          <div className="lg:col-span-6" ref={condoPickerRef}>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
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
                disabled={loading}
                placeholder="Digite o código ou nome do condomínio (ex.: 162)..."
                className="w-full pl-9 pr-9 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs font-semibold text-slate-800 placeholder:font-normal placeholder:text-slate-400 focus:ring-2 focus:ring-blue-500 focus:bg-white focus:outline-none disabled:opacity-50"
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
                              ? 'bg-blue-50 text-blue-800 font-semibold'
                              : 'text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <span className="truncate">{c.nome}</span>
                          {isSelected && <Check className="w-3.5 h-3.5 shrink-0 text-blue-600" />}
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Datas conforme modo */}
          {modo === 'previsao_atual' ? (
            <div className="lg:col-span-6">
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                Posição de Saldo até a Data
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="date"
                  value={dataAlvo}
                  onChange={(e) => setDataAlvo(e.target.value)}
                  disabled={loading}
                  className="px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white disabled:opacity-50"
                />
                <button
                  type="button"
                  onClick={() => setDataAlvo(todayIso)}
                  disabled={loading}
                  className="px-3 py-2.5 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-xl transition-colors cursor-pointer disabled:opacity-50"
                >
                  Hoje ({formatDateBr(todayIso)})
                </button>
              </div>
            </div>
          ) : (
            <div className="lg:col-span-6 space-y-2">
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    Data inicial
                  </label>
                  <input
                    type="date"
                    value={dataInicio}
                    onChange={(e) => setDataInicio(e.target.value)}
                    disabled={loading}
                    className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white disabled:opacity-50"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    Data final
                  </label>
                  <input
                    type="date"
                    value={dataFim}
                    onChange={(e) => setDataFim(e.target.value)}
                    disabled={loading}
                    className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white disabled:opacity-50"
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        {modo === 'periodo_fechado' && (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={handleSetMesAnterior}
              disabled={loading}
              className="px-2.5 py-1 text-[11px] font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
            >
              Mês anterior
            </button>
            <button
              type="button"
              onClick={handleSetDoisMesesAtras}
              disabled={loading}
              className="px-2.5 py-1 text-[11px] font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
            >
              2 meses atrás
            </button>
            <button
              type="button"
              onClick={handleSetMesAtual}
              disabled={loading}
              className="px-2.5 py-1 text-[11px] font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
            >
              Mês atual
            </button>
          </div>
        )}

        {/* Barra de Ações */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-slate-100">
          <div className="flex items-center gap-2 text-xs text-slate-600 min-w-0">
            <Building2 className="w-4 h-4 text-slate-400 shrink-0" />
            <span className="truncate">
              <strong>{currentSelectedCond?.nome || 'Selecione um condomínio'}</strong>
              {' • '}
              <Calendar className="w-3.5 h-3.5 inline -mt-0.5 text-slate-400" />{' '}
              <strong>
                {modo === 'previsao_atual'
                  ? `Fechamento até ${formatDateBr(dataAlvo)}`
                  : `${formatDateBr(dataInicio)} a ${formatDateBr(dataFim)}`}
              </strong>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {loading ? (
              <button
                type="button"
                onClick={cancelarConsulta}
                className="px-4 py-2.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-xl shadow-xs transition-colors flex items-center gap-2 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                <span>Cancelar</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={executarConsulta}
                className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-xl shadow-xs transition-colors flex items-center gap-2 cursor-pointer"
              >
                <Play className="w-4 h-4" />
                <span>Consultar Saldos</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleBaixarPdf}
              disabled={loading || !resultado}
              className="px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              <FileText className="w-4 h-4" />
              <span>Baixar PDF</span>
            </button>
          </div>
        </div>

        {/* Loading */}
        {loading && (
          <div className="p-4 bg-slate-900 text-white rounded-xl flex items-center gap-3 text-xs font-medium">
            <RefreshCw className="w-4 h-4 text-blue-400 animate-spin shrink-0" />
            <span className="truncate">{progressMsg || 'Consultando saldos na Superlógica...'}</span>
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
          FOLHA DO RESUMO FINANCEIRO (ESTILO W016B)
         ===================================================================== */}
      {resultado && (
        <div className="space-y-4">
          {lastDownloadedFile && (
            <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 text-emerald-800 border border-emerald-200 text-xs font-semibold">
              <CheckCircle2 className="w-4 h-4" />
              <span>PDF salvo: {lastDownloadedFile}</span>
            </div>
          )}

          {resultado.fontesConsultadas.some(
            (f) => !f.ok && String(f.resumo || '').includes('Ação não permitida pelo proxy')
          ) && (
            <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl flex items-start gap-2.5 text-xs text-amber-900">
              <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">Atualização pendente na Edge Function do Supabase</p>
                <p className="text-[11px] text-amber-800 mt-0.5">
                  A Superlógica gerou o W016B oficial com sucesso, mas a Edge Function publicada ainda não inclui a rota de leitura do PDF. Reenvie o arquivo atualizado da Edge Function no Supabase para reconciliar automaticamente o <strong>Saldo ant.</strong> de Ordinário, Extraordinário e Fundo de Reserva.
                </p>
              </div>
            </div>
          )}

          {/* Documento Visual W016B */}
          <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-10 shadow-xs space-y-7">
            {/* Topo do documento */}
            <div className="space-y-3">
              <div className="text-center text-[11px] text-slate-400">
                Emitido em {emitidoAgora}
              </div>

              <div className="space-y-1">
                <p className="text-xs sm:text-sm text-slate-600 font-medium">
                  {resultado.modo === 'previsao_atual'
                    ? `Previsão • ${resultado.condominioNome}`
                    : `W016B ${resultado.condominioNome}`}
                </p>
                <h2 className="text-xl sm:text-2xl font-bold text-slate-950 tracking-tight">
                  {resultado.modo === 'previsao_atual'
                    ? 'Resumo Financeiro (Previsão Atual)'
                    : 'Resumo Financeiro'}
                </h2>
                <p className="text-xs sm:text-sm text-slate-600">
                  De {resultado.periodoExibidoLabel}
                </p>
                {resultado.modo === 'previsao_atual' && resultado.dataFechamentoLabel && (
                  <p className="text-[11px] text-slate-500 pt-0.5">
                    Último demonstrativo fechado pela contabilidade em{' '}
                    <strong className="text-slate-700">{resultado.dataFechamentoLabel}</strong>
                    {resultado.periodoPosFechamentoLabel
                      ? ` • Movimentações apuradas de ${resultado.periodoPosFechamentoLabel}`
                      : ''}
                  </p>
                )}
              </div>
            </div>

            {/* Tabela 1: Contas */}
            <div className="space-y-2.5">
              <div className="overflow-x-auto">
                <table className="w-full text-xs sm:text-[13px] border-collapse">
                  <thead>
                    <tr className="border-b-2 border-slate-300 text-slate-500 font-semibold">
                      <th className="py-2 px-2 text-left">Conta</th>
                      <th className="py-2 px-2 text-right whitespace-nowrap w-[125px]">
                        Saldo ant.
                      </th>
                      <th className="py-2 px-2 text-right whitespace-nowrap w-[125px]">
                        Créditos*
                      </th>
                      <th className="py-2 px-2 text-right whitespace-nowrap w-[125px]">
                        Débitos*
                      </th>
                      <th className="py-2 px-2 text-right whitespace-nowrap w-[125px]">
                        Saldo final
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {resultado.resumoPrincipal.contas.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-4 px-2 text-center text-slate-400">
                          Nenhuma conta bancária retornada pela API para este período.
                        </td>
                      </tr>
                    ) : (
                      resultado.resumoPrincipal.contas.map((c, idx) => {
                        const ant = formatAccountingCell(c.saldoAnterior);
                        const cred = formatAccountingCell(c.creditos);
                        const deb = formatAccountingCell(c.debitos);
                        const fin = formatAccountingCell(c.saldoFinal);
                        return (
                          <tr
                            key={`${c.idConta || c.nome}_${idx}`}
                            className={idx % 2 === 0 ? 'bg-slate-100/75' : 'bg-white'}
                          >
                            <td className="py-2 px-2 text-slate-800">{c.nome}</td>
                            <td
                              className={`py-2 px-2 text-right font-mono tabular-nums whitespace-nowrap ${
                                ant.isRed ? 'text-rose-700' : 'text-slate-800'
                              }`}
                            >
                              {ant.text}
                            </td>
                            <td
                              className={`py-2 px-2 text-right font-mono tabular-nums whitespace-nowrap ${
                                cred.isRed ? 'text-rose-700' : 'text-slate-800'
                              }`}
                            >
                              {cred.text}
                            </td>
                            <td
                              className={`py-2 px-2 text-right font-mono tabular-nums whitespace-nowrap ${
                                deb.isRed ? 'text-rose-700' : 'text-slate-800'
                              }`}
                            >
                              {deb.text}
                            </td>
                            <td
                              className={`py-2 px-2 text-right font-mono tabular-nums whitespace-nowrap ${
                                fin.isRed ? 'text-rose-700' : 'text-slate-800'
                              }`}
                            >
                              {fin.text}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                  <tfoot>
                    {(() => {
                      const tot = resultado.resumoPrincipal.totalContas;
                      const ant = formatAccountingCell(tot.saldoAnterior);
                      const cred = formatAccountingCell(tot.creditos);
                      const deb = formatAccountingCell(tot.debitos, true);
                      const fin = formatAccountingCell(tot.saldoFinal);
                      return (
                        <tr className="border-t-2 border-b-2 border-slate-300 bg-slate-100/80 font-bold">
                          <td className="py-2 px-2 text-slate-950">Saldo final</td>
                          <td
                            className={`py-2 px-2 text-right font-mono tabular-nums whitespace-nowrap ${
                              ant.isRed ? 'text-rose-700' : 'text-slate-950'
                            }`}
                          >
                            {ant.text}
                          </td>
                          <td
                            className={`py-2 px-2 text-right font-mono tabular-nums whitespace-nowrap ${
                              cred.isRed ? 'text-rose-700' : 'text-slate-950'
                            }`}
                          >
                            {cred.text}
                          </td>
                          <td
                            className={`py-2 px-2 text-right font-mono tabular-nums whitespace-nowrap ${
                              deb.isRed ? 'text-rose-700' : 'text-slate-950'
                            }`}
                          >
                            {deb.text}
                          </td>
                          <td
                            className={`py-2 px-2 text-right font-mono tabular-nums whitespace-nowrap ${
                              fin.isRed ? 'text-rose-700' : 'text-slate-950'
                            }`}
                          >
                            {fin.text}
                          </td>
                        </tr>
                      );
                    })()}
                  </tfoot>
                </table>
              </div>
              <p className="text-xs italic font-semibold text-slate-700">
                (*) Inclui transferência entre contas.
              </p>
            </div>

            {/* Tabela 2: Grupos de Saldo */}
            <div className="space-y-2.5 pt-2">
              <div className="overflow-x-auto">
                <table className="w-full text-xs sm:text-[13px] border-collapse">
                  <thead>
                    <tr className="border-b-2 border-slate-300 text-slate-500 font-semibold">
                      <th className="py-2 px-2 text-left">Grupos de saldo</th>
                      <th className="py-2 px-2 text-right whitespace-nowrap w-[125px]">
                        Saldo ant.
                      </th>
                      <th className="py-2 px-2 text-right whitespace-nowrap w-[125px]">
                        Créditos*
                      </th>
                      <th className="py-2 px-2 text-right whitespace-nowrap w-[125px]">
                        Débitos*
                      </th>
                      <th className="py-2 px-2 text-right whitespace-nowrap w-[125px]">
                        Saldo final
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {resultado.resumoPrincipal.gruposSaldo.map((g, idx) => {
                      const ant = formatAccountingCell(g.saldoAnterior);
                      const cred = formatAccountingCell(g.creditos);
                      const deb = formatAccountingCell(g.debitos);
                      const fin = formatAccountingCell(g.saldoFinal);
                      return (
                        <tr
                          key={`${g.idGrupo}_${idx}`}
                          className={idx % 2 === 0 ? 'bg-slate-100/75' : 'bg-white'}
                        >
                          <td className="py-2 px-2 text-slate-800">{g.nome}</td>
                          <td
                            className={`py-2 px-2 text-right font-mono tabular-nums whitespace-nowrap ${
                              ant.isRed ? 'text-rose-700' : 'text-slate-800'
                            }`}
                          >
                            {ant.text}
                          </td>
                          <td
                            className={`py-2 px-2 text-right font-mono tabular-nums whitespace-nowrap ${
                              cred.isRed ? 'text-rose-700' : 'text-slate-800'
                            }`}
                          >
                            {cred.text}
                          </td>
                          <td
                            className={`py-2 px-2 text-right font-mono tabular-nums whitespace-nowrap ${
                              deb.isRed ? 'text-rose-700' : 'text-slate-800'
                            }`}
                          >
                            {deb.text}
                          </td>
                          <td
                            className={`py-2 px-2 text-right font-mono tabular-nums whitespace-nowrap ${
                              fin.isRed ? 'text-rose-700' : 'text-slate-800'
                            }`}
                          >
                            {fin.text}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    {(() => {
                      const tot = resultado.resumoPrincipal.totalGrupos;
                      const ant = formatAccountingCell(tot.saldoAnterior);
                      const cred = formatAccountingCell(tot.creditos);
                      const deb = formatAccountingCell(tot.debitos, true);
                      const fin = formatAccountingCell(tot.saldoFinal);
                      return (
                        <tr className="border-t-2 border-b-2 border-slate-300 bg-slate-100/80 font-bold">
                          <td className="py-2 px-2 text-slate-950">Saldo final</td>
                          <td
                            className={`py-2 px-2 text-right font-mono tabular-nums whitespace-nowrap ${
                              ant.isRed ? 'text-rose-700' : 'text-slate-950'
                            }`}
                          >
                            {ant.text}
                          </td>
                          <td
                            className={`py-2 px-2 text-right font-mono tabular-nums whitespace-nowrap ${
                              cred.isRed ? 'text-rose-700' : 'text-slate-950'
                            }`}
                          >
                            {cred.text}
                          </td>
                          <td
                            className={`py-2 px-2 text-right font-mono tabular-nums whitespace-nowrap ${
                              deb.isRed ? 'text-rose-700' : 'text-slate-950'
                            }`}
                          >
                            {deb.text}
                          </td>
                          <td
                            className={`py-2 px-2 text-right font-mono tabular-nums whitespace-nowrap ${
                              fin.isRed ? 'text-rose-700' : 'text-slate-950'
                            }`}
                          >
                            {fin.text}
                          </td>
                        </tr>
                      );
                    })()}
                  </tfoot>
                </table>
              </div>
              <p className="text-xs text-slate-600 text-center pt-1">
                (*) Inclui transferência entre grupos de saldo.
              </p>
            </div>
          </div>

          {/* Barra discreta de conferência (para validar condomínio 162 e ajustar caso necessário) */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setShowDiagnostics((v) => !v)}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                {showDiagnostics ? (
                  <ChevronUp className="w-4 h-4" />
                ) : (
                  <ChevronDown className="w-4 h-4" />
                )}
                <span>
                  Conferência técnica da API ({resultado.fontesConsultadas.length} consultas)
                </span>
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleCopiarJson}
                  className="px-3 py-1.5 text-[11px] font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>{copiedJson ? 'JSON Copiado!' : 'Copiar JSON Conferência'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleBaixarJson}
                  className="px-3 py-1.5 text-[11px] font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-300 rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <FileJson className="w-3.5 h-3.5" />
                  <span>Baixar JSON</span>
                </button>
              </div>
            </div>

            {showDiagnostics && (
              <div className="pt-2 border-t border-slate-100 space-y-2 text-xs">
                <div className="text-[11px] text-slate-500">
                  Origem utilizada na tabela principal:{' '}
                  <strong className="text-slate-800">{resultado.resumoPrincipal.origem}</strong>
                </div>
                <div className="overflow-x-auto border border-slate-200 rounded-xl">
                  <table className="w-full text-left text-[11px] divide-y divide-slate-200">
                    <thead className="bg-slate-50 text-slate-600 font-semibold">
                      <tr>
                        <th className="px-3 py-2">Fonte</th>
                        <th className="px-3 py-2 text-center">HTTP</th>
                        <th className="px-3 py-2 text-center">Contas</th>
                        <th className="px-3 py-2 text-center">Grupos</th>
                        <th className="px-3 py-2 text-right">Saldo Final Contas</th>
                        <th className="px-3 py-2 text-right">Saldo Final Grupos</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 bg-white">
                      {resultado.fontesConsultadas.map((f, idx) => (
                        <tr key={idx}>
                          <td className="px-3 py-1.5 font-medium text-slate-800">
                            <div>{f.fonte}</div>
                            {f.resumo && (
                              <div className="text-[10px] text-slate-400">{f.resumo}</div>
                            )}
                          </td>
                          <td className="px-3 py-1.5 text-center font-mono">
                            <span
                              className={`px-1.5 py-0.5 rounded ${
                                f.ok
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : 'bg-rose-50 text-rose-700'
                              }`}
                            >
                              {f.httpStatus || '-'}
                            </span>
                          </td>
                          <td className="px-3 py-1.5 text-center font-mono">
                            {f.encontrouContas}
                          </td>
                          <td className="px-3 py-1.5 text-center font-mono">
                            {f.encontrouGrupos}
                          </td>
                          <td className="px-3 py-1.5 text-right font-mono">
                            {f.totalSaldoFinalContas !== null
                              ? formatAccountingCell(f.totalSaldoFinalContas).text
                              : '-'}
                          </td>
                          <td className="px-3 py-1.5 text-right font-mono">
                            {f.totalSaldoFinalGrupos !== null
                              ? formatAccountingCell(f.totalSaldoFinalGrupos).text
                              : '-'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
