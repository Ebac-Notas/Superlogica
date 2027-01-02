import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  FileText,
  Play,
  RefreshCw,
  Search,
  Square,
  Table2,
  X,
} from 'lucide-react';
import { CondominioItem, DemonstrativoAcumuladoResultado, GrupoSaldoRelatorio } from '../types';
import {
  fetchDemonstrativoAcumuladoMensal,
  filterDemonstrativoAcumuladoPorSaldos,
} from '../lib/superlogica';
import {
  exportDemonstrativoAcumuladoExcel,
  exportDemonstrativoAcumuladoPdf,
} from '../lib/relatorio004bExport';
import {
  extractCondominioCode3,
  filterAndSortCondominios,
  isTestCondominio888,
} from '../lib/stringUtils';

const ALL_GRUPOS_SALDO: GrupoSaldoRelatorio[] = ['ordinario', 'extraordinario', 'fundo_reserva'];

const GRUPO_SALDO_OPCOES: Array<{ key: GrupoSaldoRelatorio; nome: string; sub: string }> = [
  { key: 'ordinario', nome: 'Ordinário', sub: 'Movimentações do saldo ordinário' },
  { key: 'extraordinario', nome: 'Extraordinário', sub: 'Taxa extra e rateios extraordinários' },
  { key: 'fundo_reserva', nome: 'Fundo de Reserva', sub: 'Arrecadações e usos do FR' },
];

const MONTH_ABREV_PT = [
  'Jan',
  'Fev',
  'Mar',
  'Abr',
  'Mai',
  'Jun',
  'Jul',
  'Ago',
  'Set',
  'Out',
  'Nov',
  'Dez',
];

interface DemonstrativoAcumuladoViewProps {
  sessionToken: string;
  condominios: CondominioItem[];
  activeCondominioId?: string;
}

function getYearMonthOffset(baseDate: Date, offsetMonths: number): string {
  const d = new Date(baseDate.getFullYear(), baseDate.getMonth() + offsetMonths, 1);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

function countMonthsInclusive(inicioYm: string, fimYm: string): number {
  const m1 = String(inicioYm || '').match(/^(\d{4})-(\d{2})$/);
  const m2 = String(fimYm || '').match(/^(\d{4})-(\d{2})$/);
  if (!m1 || !m2) return 0;
  return (
    (parseInt(m2[1], 10) - parseInt(m1[1], 10)) * 12 +
    (parseInt(m2[2], 10) - parseInt(m1[2], 10)) +
    1
  );
}

function formatYmToBr(ym: string): string {
  const m = String(ym || '').match(/^(\d{4})-(\d{2})$/);
  if (!m) return '';
  return `${m[2]}/${m[1]}`;
}

function parseYmParts(ym: string): { year: number; month: number } | null {
  const m = String(ym || '').match(/^(\d{4})-(\d{2})$/);
  if (!m) return null;
  const year = parseInt(m[1], 10);
  const month = parseInt(m[2], 10) - 1;
  if (year < 2000 || year > 2100 || month < 0 || month > 11) return null;
  return { year, month };
}

function maskMonthTyping(raw: string): string {
  const cleaned = raw.replace(/[^0-9/\-]/g, '');
  if (cleaned.includes('/') || cleaned.includes('-')) {
    const normalized = cleaned.replace(/-/g, '/');
    const parts = normalized.split('/');
    const left = parts[0].slice(0, 2);
    const right = parts.slice(1).join('').slice(0, 4);
    return `${left}/${right}`;
  }
  const digits = cleaned.slice(0, 6);
  if (digits.length > 2) {
    return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  }
  return digits;
}

function parseTypedMonthToYm(raw: string, allowTwoDigitYear: boolean): string | null {
  const text = String(raw || '').trim();
  if (!text) return null;

  const isoMatch = text.match(/^(\d{4})[\/\-](\d{1,2})$/);
  if (isoMatch) {
    const y = parseInt(isoMatch[1], 10);
    const m = parseInt(isoMatch[2], 10);
    if (y >= 2000 && y <= 2100 && m >= 1 && m <= 12) {
      return `${y}-${String(m).padStart(2, '0')}`;
    }
    return null;
  }

  const brFull = text.match(/^(\d{1,2})[\/\-](\d{4})$/);
  if (brFull) {
    const m = parseInt(brFull[1], 10);
    const y = parseInt(brFull[2], 10);
    if (y >= 2000 && y <= 2100 && m >= 1 && m <= 12) {
      return `${y}-${String(m).padStart(2, '0')}`;
    }
    return null;
  }

  const digits6 = text.match(/^(\d{2})(\d{4})$/);
  if (digits6) {
    const m = parseInt(digits6[1], 10);
    const y = parseInt(digits6[2], 10);
    if (y >= 2000 && y <= 2100 && m >= 1 && m <= 12) {
      return `${y}-${String(m).padStart(2, '0')}`;
    }
    return null;
  }

  if (allowTwoDigitYear) {
    const brShort = text.match(/^(\d{1,2})[\/\-](\d{2})$/);
    if (brShort) {
      const m = parseInt(brShort[1], 10);
      const y = 2000 + parseInt(brShort[2], 10);
      if (y >= 2000 && y <= 2100 && m >= 1 && m <= 12) {
        return `${y}-${String(m).padStart(2, '0')}`;
      }
    }
  }

  return null;
}

interface MaskedMonthInputProps {
  value: string; // YYYY-MM
  onChange: (ym: string) => void;
  disabled?: boolean;
  ariaLabel?: string;
}

const MaskedMonthInput: React.FC<MaskedMonthInputProps> = ({
  value,
  onChange,
  disabled = false,
  ariaLabel,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [displayVal, setDisplayVal] = useState<string>(() => formatYmToBr(value));
  const [isOpen, setIsOpen] = useState<boolean>(false);

  const today = useMemo(() => {
    const d = new Date();
    return { year: d.getFullYear(), month: d.getMonth() };
  }, []);

  const parsedSelected = useMemo(() => parseYmParts(value), [value]);
  const [viewYear, setViewYear] = useState<number>(() => parsedSelected?.year ?? today.year);

  useEffect(() => {
    setDisplayVal(formatYmToBr(value));
    const parsed = parseYmParts(value);
    if (parsed) setViewYear(parsed.year);
  }, [value]);

  useEffect(() => {
    if (!isOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [isOpen]);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const masked = maskMonthTyping(e.target.value);
    setDisplayVal(masked);
    const parsed = parseTypedMonthToYm(masked, false);
    if (parsed) {
      onChange(parsed);
      const parts = parseYmParts(parsed);
      if (parts) setViewYear(parts.year);
    }
  };

  const commitDisplay = () => {
    const parsed = parseTypedMonthToYm(displayVal, true);
    if (parsed) {
      onChange(parsed);
      setDisplayVal(formatYmToBr(parsed));
    } else {
      setDisplayVal(formatYmToBr(value));
    }
  };

  const handleSelectMonth = (monthIdx: number) => {
    const ym = `${viewYear}-${String(monthIdx + 1).padStart(2, '0')}`;
    onChange(ym);
    setDisplayVal(formatYmToBr(ym));
    setIsOpen(false);
  };

  const handleSelectCurrentMonth = () => {
    const ym = `${today.year}-${String(today.month + 1).padStart(2, '0')}`;
    setViewYear(today.year);
    onChange(ym);
    setDisplayVal(formatYmToBr(ym));
    setIsOpen(false);
  };

  return (
    <div ref={containerRef} className="relative flex items-center w-full">
      <input
        ref={inputRef}
        type="text"
        inputMode="numeric"
        value={displayVal}
        onChange={handleInputChange}
        onFocus={(e) => e.currentTarget.select()}
        onClick={(e) => {
          if (disabled) return;
          e.currentTarget.select();
          const parsed = parseYmParts(value);
          if (parsed) setViewYear(parsed.year);
          setIsOpen(true);
        }}
        onBlur={commitDisplay}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            commitDisplay();
            setIsOpen(false);
          } else if (e.key === 'Escape') {
            setIsOpen(false);
          }
        }}
        placeholder="mm/aaaa"
        maxLength={7}
        disabled={disabled}
        autoComplete="off"
        aria-label={ariaLabel}
        className="w-full px-3 py-2 pr-9 text-xs sm:text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 transition-colors text-slate-800 bg-white tabular-nums disabled:opacity-60"
      />

      <div className="absolute right-2 flex items-center justify-center">
        <button
          type="button"
          tabIndex={-1}
          disabled={disabled}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (disabled) return;
            if (!isOpen) {
              const parsed = parseYmParts(value);
              if (parsed) setViewYear(parsed.year);
              inputRef.current?.focus();
              inputRef.current?.select();
            }
            setIsOpen((prev) => !prev);
          }}
          className={`p-1 rounded-md transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
            isOpen
              ? 'text-blue-600 bg-blue-50'
              : 'text-slate-400 hover:text-blue-600 hover:bg-slate-100'
          }`}
          title="Selecionar mês"
          aria-label="Selecionar mês"
        >
          <Calendar className="w-4 h-4 pointer-events-none" />
        </button>
      </div>

      {isOpen && !disabled && (
        <div
          onMouseDown={(e) => e.preventDefault()}
          className="absolute z-50 top-full left-0 mt-1.5 w-[252px] bg-white border border-slate-200 rounded-xl shadow-xl p-3 select-none"
        >
          {/* Cabeçalho do Ano com setas esquerda / direita */}
          <div className="flex items-center justify-between mb-2.5">
            <button
              type="button"
              tabIndex={-1}
              onClick={() => setViewYear((y) => Math.max(2000, y - 1))}
              className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
              title="Ano anterior"
              aria-label="Ano anterior"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>

            <span className="text-sm font-semibold text-slate-800 tabular-nums">{viewYear}</span>

            <button
              type="button"
              tabIndex={-1}
              onClick={() => setViewYear((y) => Math.min(2100, y + 1))}
              className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
              title="Próximo ano"
              aria-label="Próximo ano"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          {/* Grade de 12 meses */}
          <div className="grid grid-cols-3 gap-1.5">
            {MONTH_ABREV_PT.map((label, idx) => {
              const isSelected =
                parsedSelected !== null &&
                parsedSelected.year === viewYear &&
                parsedSelected.month === idx;
              const isCurrentMonth = today.year === viewYear && today.month === idx;

              return (
                <button
                  key={label}
                  type="button"
                  tabIndex={-1}
                  onClick={() => handleSelectMonth(idx)}
                  className={`h-9 w-full flex items-center justify-center rounded-lg text-xs transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-blue-600 text-white font-semibold shadow-xs'
                      : isCurrentMonth
                        ? 'bg-blue-50 text-blue-700 font-semibold ring-1 ring-blue-300 hover:bg-blue-100'
                        : 'text-slate-700 font-medium hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {/* Rodapé compacto */}
          <div className="mt-2.5 pt-2 border-t border-slate-100 flex items-center justify-between">
            <button
              type="button"
              tabIndex={-1}
              onClick={handleSelectCurrentMonth}
              className="text-xs font-semibold text-blue-600 hover:text-blue-700 hover:underline cursor-pointer"
            >
              Mês atual
            </button>
            <button
              type="button"
              tabIndex={-1}
              onClick={() => setIsOpen(false)}
              className="text-xs font-medium text-slate-500 hover:text-slate-700 cursor-pointer"
            >
              Fechar
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

function formatCompactNumber(val: number): string {
  const safe = Number.isFinite(val) ? val : 0;
  const norm = Math.abs(safe) < 0.005 ? 0 : safe;
  return norm.toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatBRL(val: number): string {
  const safe = Number.isFinite(val) ? val : 0;
  const norm = Math.abs(safe) < 0.005 ? 0 : safe;
  return norm.toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
}

export const DemonstrativoAcumuladoView: React.FC<DemonstrativoAcumuladoViewProps> = ({
  sessionToken,
  condominios = [],
  activeCondominioId,
}) => {
  const now = new Date();
  // Padrão: últimos 12 meses fechados (ex.: em Dez/2026 -> Dez/2025 a Nov/2026)
  const [mesInicio, setMesInicio] = useState<string>(() => getYearMonthOffset(now, -12));
  const [mesFim, setMesFim] = useState<string>(() => getYearMonthOffset(now, -1));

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
    setSelectedCondominioId(String(condominiosOficiais[0].id));
  }, [condominiosOficiais, activeCondominioId, selectedCondominioId]);

  const filteredCondominios = useMemo(
    () => filterAndSortCondominios(condominiosOficiais, condoSearch),
    [condominiosOficiais, condoSearch]
  );

  const selectedCondominio = useMemo(
    () => condominiosOficiais.find((c) => String(c.id) === String(selectedCondominioId)) || null,
    [condominiosOficiais, selectedCondominioId]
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

  const [selectedGruposSaldo, setSelectedGruposSaldo] =
    useState<GrupoSaldoRelatorio[]>(ALL_GRUPOS_SALDO);
  const [loading, setLoading] = useState<boolean>(false);
  const [progress, setProgress] = useState<{ processed: number; total: number; label: string }>({
    processed: 0,
    total: 0,
    label: '',
  });
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [baseResultado, setBaseResultado] = useState<DemonstrativoAcumuladoResultado | null>(null);

  const toggleGrupoSaldo = (grupo: GrupoSaldoRelatorio) => {
    setSelectedGruposSaldo((prev) => {
      const next = prev.includes(grupo) ? prev.filter((g) => g !== grupo) : [...prev, grupo];
      return ALL_GRUPOS_SALDO.filter((g) => next.includes(g));
    });
  };

  const resultado = useMemo<DemonstrativoAcumuladoResultado | null>(() => {
    if (!baseResultado || selectedGruposSaldo.length === 0) return null;
    return filterDemonstrativoAcumuladoPorSaldos(baseResultado, selectedGruposSaldo);
  }, [baseResultado, selectedGruposSaldo]);

  const saldosResumoLabel = useMemo(() => {
    if (selectedGruposSaldo.length === 0) return 'Nenhum saldo selecionado';
    if (selectedGruposSaldo.length === ALL_GRUPOS_SALDO.length) {
      return 'Todos os saldos (Ordinário, Extraordinário e Fundo de Reserva)';
    }
    return selectedGruposSaldo
      .map((k) => GRUPO_SALDO_OPCOES.find((o) => o.key === k)?.nome || k)
      .join(', ');
  }, [selectedGruposSaldo]);

  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const monthsCount = useMemo(
    () => countMonthsInclusive(mesInicio, mesFim),
    [mesInicio, mesFim]
  );

  const periodError = useMemo(() => {
    if (!/^\d{4}-\d{2}$/.test(mesInicio) || !/^\d{4}-\d{2}$/.test(mesFim)) {
      return 'Informe mês inicial e mês final válidos (MM/AAAA).';
    }
    if (monthsCount < 1) return 'O mês final deve ser igual ou posterior ao mês inicial.';
    if (monthsCount > 12) return 'Selecione no máximo 12 meses consecutivos.';
    return null;
  }, [mesInicio, mesFim, monthsCount]);

  const applyPreset = (preset: 'ultimos_12' | 'ultimos_6' | 'ano_atual' | 'ano_anterior') => {
    const ref = new Date();
    if (preset === 'ultimos_12') {
      setMesInicio(getYearMonthOffset(ref, -12));
      setMesFim(getYearMonthOffset(ref, -1));
    } else if (preset === 'ultimos_6') {
      setMesInicio(getYearMonthOffset(ref, -6));
      setMesFim(getYearMonthOffset(ref, -1));
    } else if (preset === 'ano_atual') {
      const y = ref.getFullYear();
      const pad = (n: number) => String(n).padStart(2, '0');
      setMesInicio(`${y}-01`);
      setMesFim(`${y}-${pad(ref.getMonth() + 1)}`);
    } else if (preset === 'ano_anterior') {
      const y = ref.getFullYear() - 1;
      setMesInicio(`${y}-01`);
      setMesFim(`${y}-12`);
    }
  };

  const handleConsultar = async () => {
    if (!selectedCondominio) {
      setError('Selecione um condomínio para gerar o demonstrativo.');
      return;
    }
    if (periodError) {
      setError(periodError);
      return;
    }
    if (selectedGruposSaldo.length === 0) {
      setError('Marque ao menos um saldo (Ordinário, Extraordinário ou Fundo de Reserva).');
      return;
    }

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setLoading(true);
    setError(null);
    setSuccessMsg(null);
    setProgress({ processed: 0, total: monthsCount, label: 'Iniciando consulta...' });

    try {
      const data = await fetchDemonstrativoAcumuladoMensal(sessionToken, {
        condominio: selectedCondominio,
        mesInicio,
        mesFim,
        signal: controller.signal,
        onProgress: (processed, total, currentLabel) => {
          setProgress({ processed, total, label: currentLabel });
        },
      });
      setBaseResultado(data);
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        setError('Consulta cancelada.');
      } else {
        setError(err?.message || 'Erro ao consultar demonstrativo acumulado na Superlógica.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleCancel = () => {
    abortControllerRef.current?.abort();
  };

  const handleExportPdf = () => {
    if (!resultado) return;
    try {
      const file = exportDemonstrativoAcumuladoPdf(resultado);
      setSuccessMsg(`PDF compacto gerado: ${file}`);
      setError(null);
    } catch (err: any) {
      setError(err?.message || 'Não foi possível gerar o PDF.');
    }
  };

  const handleExportExcel = () => {
    if (!resultado) return;
    try {
      const file = exportDemonstrativoAcumuladoExcel(resultado);
      setSuccessMsg(`Planilha Excel gerada: ${file}`);
      setError(null);
    } catch (err: any) {
      setError(err?.message || 'Não foi possível gerar o Excel.');
    }
  };

  const progressPct =
    progress.total > 0 ? Math.min(100, Math.round((progress.processed / progress.total) * 100)) : 0;

  return (
    <div className="space-y-4">
      {/* Cabeçalho */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-slate-900 text-white flex items-center justify-center shrink-0">
              <Table2 className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-slate-900 tracking-tight">
                Demonstrativo Acumulado (Mês a Mês)
              </h1>
              <p className="text-xs text-slate-500 mt-0.5">
                Resumo compacto das receitas e despesas liquidadas por apropriação contábil, com
                colunas mensais, acumulado e média do período.
              </p>
            </div>
          </div>

          {resultado && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleExportPdf}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl bg-slate-900 text-white hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>Baixar PDF Compacto</span>
              </button>
              <button
                type="button"
                onClick={handleExportExcel}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl bg-emerald-600 text-white hover:bg-emerald-700 transition-colors cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>Baixar Excel</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Filtros */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-xs space-y-4">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
          {/* Condomínio */}
          <div className="lg:col-span-5" ref={condoPickerRef}>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Condomínio
            </label>
            <div className="relative">
              <button
                type="button"
                onClick={() => setCondoDropdownOpen((o) => !o)}
                disabled={loading}
                className="w-full flex items-center justify-between gap-2 px-3 py-2.5 text-left text-xs bg-white border border-slate-300 rounded-xl hover:border-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 disabled:opacity-60 cursor-pointer"
              >
                <span className="flex items-center gap-2 min-w-0">
                  <Building2 className="w-4 h-4 text-slate-400 shrink-0" />
                  <span className="truncate font-medium text-slate-800">
                    {selectedCondominio
                      ? selectedCondominio.nome
                      : 'Selecione um condomínio...'}
                  </span>
                </span>
                <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
              </button>

              {condoDropdownOpen && (
                <div className="absolute z-40 mt-1.5 w-full bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden">
                  <div className="p-2 border-b border-slate-100 flex items-center gap-2">
                    <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <input
                      type="text"
                      value={condoSearch}
                      onChange={(e) => setCondoSearch(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && filteredCondominios.length > 0) {
                          e.preventDefault();
                          setSelectedCondominioId(String(filteredCondominios[0].id));
                          setCondoDropdownOpen(false);
                          setCondoSearch('');
                        } else if (e.key === 'Escape') {
                          setCondoDropdownOpen(false);
                          setCondoSearch('');
                        }
                      }}
                      placeholder="Buscar por código ou nome..."
                      autoFocus
                      className="w-full text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none"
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
                  <div className="max-h-60 overflow-y-auto divide-y divide-slate-50">
                    {filteredCondominios.length === 0 ? (
                      <div className="px-3 py-4 text-xs text-slate-400 text-center">
                        Nenhum condomínio encontrado.
                      </div>
                    ) : (
                      filteredCondominios.map((c) => {
                        const isSel = String(c.id) === String(selectedCondominioId);
                        const code3 = extractCondominioCode3(c);
                        return (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() => {
                              setSelectedCondominioId(String(c.id));
                              setCondoDropdownOpen(false);
                              setCondoSearch('');
                            }}
                            className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors cursor-pointer ${
                              isSel
                                ? 'bg-blue-50 text-blue-700 font-semibold'
                                : 'text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            <span className="truncate flex items-center gap-2">
                              {code3 && (
                                <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 shrink-0">
                                  {code3}
                                </span>
                              )}
                              <span className="truncate">{c.nome}</span>
                            </span>
                            {isSel && <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" />}
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Mês inicial */}
          <div className="lg:col-span-2">
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Mês inicial
            </label>
            <MaskedMonthInput
              value={mesInicio}
              onChange={setMesInicio}
              disabled={loading}
              ariaLabel="Mês inicial (MM/AAAA)"
            />
          </div>

          {/* Mês final */}
          <div className="lg:col-span-2">
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Mês final
            </label>
            <MaskedMonthInput
              value={mesFim}
              onChange={setMesFim}
              disabled={loading}
              ariaLabel="Mês final (MM/AAAA)"
            />
          </div>

          {/* Botão Consultar / Cancelar */}
          <div className="lg:col-span-3 flex items-center gap-2">
            {loading ? (
              <button
                type="button"
                onClick={handleCancel}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-xl bg-rose-600 text-white hover:bg-rose-700 transition-colors cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
                <span>Cancelar Consulta</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleConsultar}
                disabled={
                  !selectedCondominio ||
                  Boolean(periodError) ||
                  selectedGruposSaldo.length === 0
                }
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-xl bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>Consultar Demonstrativo</span>
              </button>
            )}
          </div>
        </div>

        {/* Saldos Contábeis */}
        <div className="pt-3 border-t border-slate-100 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-700">Saldos do relatório</span>
            <span className="text-[11px] font-medium text-slate-500">
              {selectedGruposSaldo.length} de {ALL_GRUPOS_SALDO.length} selecionados
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {GRUPO_SALDO_OPCOES.map((opt) => {
              const checked = selectedGruposSaldo.includes(opt.key);
              return (
                <label
                  key={opt.key}
                  className={`flex items-start gap-2.5 px-3 py-2 rounded-xl border transition-colors select-none ${
                    loading ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'
                  } ${
                    checked
                      ? 'border-blue-600 bg-blue-50/70 text-slate-900'
                      : 'border-slate-200 bg-slate-50/70 text-slate-600 hover:bg-slate-100/80'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleGrupoSaldo(opt.key)}
                    disabled={loading}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-blue-600 shrink-0 cursor-pointer disabled:cursor-not-allowed"
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold leading-tight">{opt.nome}</div>
                    <div className="text-[11px] text-slate-500 mt-0.5 leading-tight">
                      {opt.sub}
                    </div>
                  </div>
                </label>
              );
            })}
          </div>
          {selectedGruposSaldo.length === 0 && (
            <p className="text-[11px] font-medium text-rose-600">
              Marque pelo menos um saldo para gerar o demonstrativo.
            </p>
          )}
        </div>

        {/* Atalhos de período + contagem de meses */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-medium text-slate-500 mr-1">Período rápido:</span>
            <button
              type="button"
              onClick={() => applyPreset('ultimos_12')}
              disabled={loading}
              className="px-2.5 py-1 text-[11px] font-medium rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-50"
            >
              Últimos 12 meses
            </button>
            <button
              type="button"
              onClick={() => applyPreset('ultimos_6')}
              disabled={loading}
              className="px-2.5 py-1 text-[11px] font-medium rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-50"
            >
              Últimos 6 meses
            </button>
            <button
              type="button"
              onClick={() => applyPreset('ano_atual')}
              disabled={loading}
              className="px-2.5 py-1 text-[11px] font-medium rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-50"
            >
              Ano atual
            </button>
            <button
              type="button"
              onClick={() => applyPreset('ano_anterior')}
              disabled={loading}
              className="px-2.5 py-1 text-[11px] font-medium rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-50"
            >
              Ano anterior
            </button>
          </div>

          <div className="text-[11px] font-medium">
            {periodError ? (
              <span className="text-rose-600">{periodError}</span>
            ) : (
              <span className="text-slate-500">
                {monthsCount} {monthsCount === 1 ? 'mês selecionado' : 'meses selecionados'} (máx. 12)
              </span>
            )}
          </div>
        </div>

        {/* Progresso */}
        {loading && (
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="flex items-center gap-2 font-medium text-slate-700">
                <RefreshCw className="w-3.5 h-3.5 animate-spin text-blue-600" />
                <span>{progress.label || 'Consultando meses...'}</span>
              </span>
              <span className="font-mono text-[11px] text-slate-500">
                {progress.processed}/{progress.total} ({progressPct}%)
              </span>
            </div>
            <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
              <div
                className="h-full bg-blue-600 transition-colors duration-300"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>
        )}

        {/* Alertas */}
        {error && (
          <div className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}
        {successMsg && !error && (
          <div className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}
      </div>

      {/* Resultado */}
      {resultado && (
        <div className="space-y-4">
          {/* Resumo KPI */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-700">
                Total de Receitas
              </div>
              <div className="text-xl font-bold text-slate-900 mt-1 tabular-nums">
                {formatBRL(resultado.totalReceitasAcumulado)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                Média mensal: <span className="font-semibold text-slate-700">{formatBRL(resultado.totalReceitasMedia)}</span> • {resultado.receitas.length} {resultado.receitas.length === 1 ? 'conta' : 'contas'}
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-rose-700">
                Total de Despesas
              </div>
              <div className="text-xl font-bold text-slate-900 mt-1 tabular-nums">
                {formatBRL(resultado.totalDespesasAcumulado)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                Média mensal: <span className="font-semibold text-slate-700">{formatBRL(resultado.totalDespesasMedia)}</span> • {resultado.despesas.length} {resultado.despesas.length === 1 ? 'conta' : 'contas'}
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                Resultado Acumulado (Rec. − Desp.)
              </div>
              <div
                className={`text-xl font-bold mt-1 tabular-nums ${
                  resultado.resultadoAcumulado < -0.004
                    ? 'text-rose-700'
                    : resultado.resultadoAcumulado > 0.004
                      ? 'text-emerald-700'
                      : 'text-slate-900'
                }`}
              >
                {formatBRL(resultado.resultadoAcumulado)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                Média mensal:{' '}
                <span
                  className={`font-semibold ${
                    resultado.resultadoMedia < -0.004
                      ? 'text-rose-700'
                      : resultado.resultadoMedia > 0.004
                        ? 'text-emerald-700'
                        : 'text-slate-700'
                  }`}
                >
                  {formatBRL(resultado.resultadoMedia)}
                </span>{' '}
                • {resultado.periodoLabel}
              </div>
            </div>
          </div>

          {/* Tabela Matriz Compacta */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div>
                <h2 className="text-xs font-bold uppercase tracking-wide text-slate-800">
                  {resultado.condominioNome}
                  {resultado.cnpj ? ` — CNPJ: ${resultado.cnpj}` : ''}
                </h2>
                <p className="text-[11px] text-slate-500">
                  DEMONSTRATIVO CONDOMINIAL DO PERÍODO {resultado.periodoLabel.toUpperCase()} •{' '}
                  {saldosResumoLabel} (valores em R$)
                </p>
              </div>
              <div className="text-[11px] text-slate-500">
                Exibindo apenas contas com movimentação nos saldos marcados
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[11px] tabular-nums">
                <thead>
                  <tr className="bg-slate-100 border-b border-slate-300 text-slate-700">
                    <th className="sticky left-0 z-20 bg-slate-100 text-left font-bold px-3 py-2 min-w-[230px] max-w-[280px] border-r border-slate-200">
                      Conta Contábil
                    </th>
                    {resultado.meses.map((m) => (
                      <th
                        key={m.key}
                        className="text-right font-bold px-2 py-2 whitespace-nowrap min-w-[76px]"
                      >
                        {m.label}
                      </th>
                    ))}
                    <th className="text-right font-bold px-2.5 py-2 whitespace-nowrap min-w-[88px] bg-slate-200/70 border-l border-slate-300">
                      ACUMULADO
                    </th>
                    <th className="text-right font-bold px-2.5 py-2 whitespace-nowrap min-w-[80px] bg-slate-200/40">
                      MÉDIA
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {/* Bloco Receitas */}
                  {resultado.receitas.length === 0 ? (
                    <tr className="border-b border-slate-100">
                      <td
                        colSpan={resultado.meses.length + 3}
                        className="px-3 py-2 text-slate-400 italic"
                      >
                        Nenhuma receita liquidada no período selecionado.
                      </td>
                    </tr>
                  ) : (
                    resultado.receitas.map((linha, idx) => {
                      const rowBg = idx % 2 === 1 ? 'bg-slate-50/70' : 'bg-white';
                      const label =
                        linha.conta && linha.conta !== '-'
                          ? `${linha.conta} - ${linha.descricao}`
                          : linha.descricao;
                      return (
                        <tr
                          key={`rec_${linha.conta}_${linha.descricao}_${idx}`}
                          className={`${rowBg} hover:bg-blue-50/40 border-b border-slate-100`}
                        >
                          <td
                            title={label}
                            className={`sticky left-0 z-10 ${rowBg} px-3 py-1 text-slate-800 border-r border-slate-200 max-w-[280px] truncate`}
                          >
                            {label}
                          </td>
                          {resultado.meses.map((m) => {
                            const val = linha.valoresPorMes[m.key] || 0;
                            const colorCls =
                              val < -0.004
                                ? 'text-rose-700'
                                : Math.abs(val) < 0.005
                                  ? 'text-slate-300'
                                  : 'text-slate-800';
                            return (
                              <td
                                key={m.key}
                                className={`text-right px-2 py-1 whitespace-nowrap ${colorCls}`}
                              >
                                {formatCompactNumber(val)}
                              </td>
                            );
                          })}
                          <td
                            className={`text-right px-2.5 py-1 whitespace-nowrap font-semibold border-l border-slate-200 bg-slate-50/60 ${
                              linha.acumulado < -0.004 ? 'text-rose-700' : 'text-slate-900'
                            }`}
                          >
                            {formatCompactNumber(linha.acumulado)}
                          </td>
                          <td
                            className={`text-right px-2.5 py-1 whitespace-nowrap ${
                              linha.media < -0.004 ? 'text-rose-700' : 'text-slate-600'
                            }`}
                          >
                            {formatCompactNumber(linha.media)}
                          </td>
                        </tr>
                      );
                    })
                  )}

                  {/* Total de Receitas */}
                  <tr className="bg-emerald-50 border-y border-emerald-300 font-bold text-emerald-900">
                    <td className="sticky left-0 z-10 bg-emerald-50 px-3 py-1.5 border-r border-emerald-200">
                      TOTAL DE RECEITAS
                    </td>
                    {resultado.meses.map((m) => (
                      <td key={m.key} className="text-right px-2 py-1.5 whitespace-nowrap">
                        {formatCompactNumber(resultado.totaisReceitasPorMes[m.key] || 0)}
                      </td>
                    ))}
                    <td className="text-right px-2.5 py-1.5 whitespace-nowrap border-l border-emerald-200">
                      {formatCompactNumber(resultado.totalReceitasAcumulado)}
                    </td>
                    <td className="text-right px-2.5 py-1.5 whitespace-nowrap">
                      {formatCompactNumber(resultado.totalReceitasMedia)}
                    </td>
                  </tr>

                  {/* Separador discreto entre Receitas e Despesas */}
                  <tr className="h-2 bg-slate-50">
                    <td colSpan={resultado.meses.length + 3} />
                  </tr>

                  {/* Bloco Despesas */}
                  {resultado.despesas.length === 0 ? (
                    <tr className="border-b border-slate-100">
                      <td
                        colSpan={resultado.meses.length + 3}
                        className="px-3 py-2 text-slate-400 italic"
                      >
                        Nenhuma despesa liquidada no período selecionado.
                      </td>
                    </tr>
                  ) : (
                    resultado.despesas.map((linha, idx) => {
                      const rowBg = idx % 2 === 1 ? 'bg-slate-50/70' : 'bg-white';
                      const label =
                        linha.conta && linha.conta !== '-'
                          ? `${linha.conta} - ${linha.descricao}`
                          : linha.descricao;
                      return (
                        <tr
                          key={`desp_${linha.conta}_${linha.descricao}_${idx}`}
                          className={`${rowBg} hover:bg-blue-50/40 border-b border-slate-100`}
                        >
                          <td
                            title={label}
                            className={`sticky left-0 z-10 ${rowBg} px-3 py-1 text-slate-800 border-r border-slate-200 max-w-[280px] truncate`}
                          >
                            {label}
                          </td>
                          {resultado.meses.map((m) => {
                            const val = linha.valoresPorMes[m.key] || 0;
                            const colorCls =
                              val < -0.004
                                ? 'text-rose-700'
                                : Math.abs(val) < 0.005
                                  ? 'text-slate-300'
                                  : 'text-slate-800';
                            return (
                              <td
                                key={m.key}
                                className={`text-right px-2 py-1 whitespace-nowrap ${colorCls}`}
                              >
                                {formatCompactNumber(val)}
                              </td>
                            );
                          })}
                          <td
                            className={`text-right px-2.5 py-1 whitespace-nowrap font-semibold border-l border-slate-200 bg-slate-50/60 ${
                              linha.acumulado < -0.004 ? 'text-rose-700' : 'text-slate-900'
                            }`}
                          >
                            {formatCompactNumber(linha.acumulado)}
                          </td>
                          <td
                            className={`text-right px-2.5 py-1 whitespace-nowrap ${
                              linha.media < -0.004 ? 'text-rose-700' : 'text-slate-600'
                            }`}
                          >
                            {formatCompactNumber(linha.media)}
                          </td>
                        </tr>
                      );
                    })
                  )}

                  {/* Total de Despesas */}
                  <tr className="bg-rose-50 border-y border-rose-300 font-bold text-rose-900">
                    <td className="sticky left-0 z-10 bg-rose-50 px-3 py-1.5 border-r border-rose-200">
                      TOTAL DE DESPESAS
                    </td>
                    {resultado.meses.map((m) => (
                      <td key={m.key} className="text-right px-2 py-1.5 whitespace-nowrap">
                        {formatCompactNumber(resultado.totaisDespesasPorMes[m.key] || 0)}
                      </td>
                    ))}
                    <td className="text-right px-2.5 py-1.5 whitespace-nowrap border-l border-rose-200">
                      {formatCompactNumber(resultado.totalDespesasAcumulado)}
                    </td>
                    <td className="text-right px-2.5 py-1.5 whitespace-nowrap">
                      {formatCompactNumber(resultado.totalDespesasMedia)}
                    </td>
                  </tr>

                  {/* Resultado Líquido */}
                  <tr className="bg-slate-100 border-t-2 border-slate-400 font-bold text-slate-900">
                    <td className="sticky left-0 z-10 bg-slate-100 px-3 py-2 border-r border-slate-300">
                      RESULTADO (REC. − DESP.)
                    </td>
                    {resultado.meses.map((m) => {
                      const val = resultado.resultadoPorMes[m.key] || 0;
                      const cls =
                        val < -0.004
                          ? 'text-rose-700'
                          : val > 0.004
                            ? 'text-emerald-700'
                            : 'text-slate-700';
                      return (
                        <td
                          key={m.key}
                          className={`text-right px-2 py-2 whitespace-nowrap ${cls}`}
                        >
                          {formatCompactNumber(val)}
                        </td>
                      );
                    })}
                    <td
                      className={`text-right px-2.5 py-2 whitespace-nowrap border-l border-slate-300 ${
                        resultado.resultadoAcumulado < -0.004
                          ? 'text-rose-700'
                          : resultado.resultadoAcumulado > 0.004
                            ? 'text-emerald-700'
                            : 'text-slate-900'
                      }`}
                    >
                      {formatCompactNumber(resultado.resultadoAcumulado)}
                    </td>
                    <td
                      className={`text-right px-2.5 py-2 whitespace-nowrap ${
                        resultado.resultadoMedia < -0.004
                          ? 'text-rose-700'
                          : resultado.resultadoMedia > 0.004
                            ? 'text-emerald-700'
                            : 'text-slate-700'
                      }`}
                    >
                      {formatCompactNumber(resultado.resultadoMedia)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
