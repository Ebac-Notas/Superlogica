import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  CalendarCheck2,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  RefreshCw,
  Search,
  X,
  Building2,
  ShieldCheck,
  ShieldAlert,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Check,
  Lock,
  SlidersHorizontal,
  Clock,
  ListChecks,
  Trash2,
} from 'lucide-react';
import {
  CondominioItem,
  ContaBancariaItem,
  DespesaItem,
  FORMAS_PAGAMENTO,
  LiquidacaoDiariaItem,
  LiquidacaoDiariaOverride,
  getFormaPagamentoNome,
  resolveGrupoSaldo,
} from '../types';
import {
  deleteDespesa,
  fetchContasBancarias,
  fetchDespesas,
  fetchDespesasPendentesLiquidacaoDiaria,
  liquidarDespesa,
} from '../lib/superlogica';
import {
  extractCondominioCode3,
  filterAndSortCondominios,
  normalizeSearchText,
} from '../lib/stringUtils';
import {
  getCondominioClosingDateIso,
  checkDateAgainstClosingPeriod,
} from '../lib/closingDateGuard';
import {
  computeBusinessDayRolloverWindow,
  describeRolloverWindow,
} from '../lib/brazilHolidays';
import { LiquidarDespesaModal } from './LiquidarDespesaModal';
import {
  PageHeader,
  StatusSidebar,
  SoftBadge,
  EmptyState,
  SemanticStatus,
} from './ui/DesignSystem';

interface DailyLiquidationViewProps {
  sessionToken: string;
  condominios: CondominioItem[];
  onDataMutated?: (affectedCondominioIds: string[]) => void;
}

interface CondoGroup {
  idCondominio: string;
  condominioNome: string;
  items: LiquidacaoDiariaItem[];
  atrasadasCount: number;
}

interface LiquidationResultEntry {
  item: LiquidacaoDiariaItem;
  valorLiquidado: number;
  error?: string;
}

interface AuditLiquidationModalState {
  isOpen: boolean;
  dataLiquidacao: string;
  snapshotItems: LiquidacaoDiariaItem[];
  includedUids: Set<string>;
  overrides: Record<string, LiquidacaoDiariaOverride>;
  expandedOverrideUids: Set<string>;
  status: 'review' | 'running' | 'done';
  progress: {
    current: number;
    total: number;
    currentLabel: string;
  };
  succeeded: LiquidationResultEntry[];
  blocked: LiquidationResultEntry[];
  failed: LiquidationResultEntry[];
}

interface BatchMarkParsedLine {
  lineNumber: number;
  rawCode: string;
  normalizedCode: string;
  valor: number;
  valorCents: number;
}

interface BatchMarkMatchedEntry {
  rawCode: string;
  valor: number;
  item: LiquidacaoDiariaItem;
  alreadySelected: boolean;
}

interface BatchMarkMultipleEntry {
  key: string;
  rawCode: string;
  condominioNome: string;
  valor: number;
  pastedCount: number;
  candidates: LiquidacaoDiariaItem[];
}

interface BatchMarkLiquidatedEntry {
  key: string;
  rawCode: string;
  condominioNome: string;
  valor: number;
  fornecedor: string;
  dataLiquidacao?: string;
  count: number;
}

interface BatchMarkNotFoundEntry {
  key: string;
  rawCode: string;
  condominioNome?: string;
  valor?: number;
  rawLine?: string;
  reason: string;
  count: number;
}

interface BatchMarkSummary {
  totalLines: number;
  matched: BatchMarkMatchedEntry[];
  multiple: BatchMarkMultipleEntry[];
  alreadyLiquidated: BatchMarkLiquidatedEntry[];
  notFound: BatchMarkNotFoundEntry[];
}

const parsePastedMoney = (raw: string): number | null => {
  const cleaned = (raw || '')
    .replace(/R\$/gi, '')
    .replace(/[\s\u00A0]/g, '')
    .trim();
  if (!cleaned || !/^-?[\d.,]+$/.test(cleaned)) return null;

  let normalized = cleaned;
  const hasComma = cleaned.includes(',');
  const hasDot = cleaned.includes('.');

  if (hasComma && hasDot) {
    if (cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')) {
      normalized = cleaned.replace(/\./g, '').replace(',', '.');
    } else {
      normalized = cleaned.replace(/,/g, '');
    }
  } else if (hasComma) {
    normalized = cleaned.replace(',', '.');
  } else if (hasDot) {
    const parts = cleaned.split('.');
    if (parts.length === 2 && parts[1].length >= 1 && parts[1].length <= 2) {
      normalized = cleaned;
    } else {
      normalized = cleaned.replace(/\./g, '');
    }
  }

  const num = parseFloat(normalized);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.round((num + Number.EPSILON) * 100) / 100;
};

const normalizeCondoCode = (raw: string): string => {
  const trimmed = (raw || '').trim();
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return trimmed.toUpperCase();
  return digits.length <= 3 ? digits.padStart(3, '0') : digits;
};

const parseExcelBatchLines = (
  rawText: string
): {
  valid: BatchMarkParsedLine[];
  invalid: Array<{ lineNumber: number; rawLine: string; reason: string }>;
} => {
  const rawLines = (rawText || '').split(/\r?\n/);
  const valid: BatchMarkParsedLine[] = [];
  const invalid: Array<{ lineNumber: number; rawLine: string; reason: string }> = [];

  rawLines.forEach((rawLine, idx) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;

    let col1 = '';
    let col2 = '';

    if (trimmed.includes('\t')) {
      const parts = rawLine
        .split('\t')
        .map((p) => p.trim())
        .filter((p) => p !== '');
      col1 = parts[0] || '';
      col2 = parts[1] || '';
    } else if (trimmed.includes(';')) {
      const parts = trimmed
        .split(';')
        .map((p) => p.trim())
        .filter((p) => p !== '');
      col1 = parts[0] || '';
      col2 = parts[1] || '';
    } else {
      const m = trimmed.match(/^(\S+)\s+(.+)$/);
      if (m) {
        col1 = m[1].trim();
        col2 = m[2].trim();
      }
    }

    const valor = parsePastedMoney(col2);
    const hasDigitsInCode = /\d/.test(col1);

    // Ignora eventual linha de cabeçalho colada do Excel (ex: "Condomínio\tValor")
    if (valid.length === 0 && !hasDigitsInCode && valor === null) {
      return;
    }

    if (!col1 || !hasDigitsInCode) {
      invalid.push({
        lineNumber: idx + 1,
        rawLine: trimmed,
        reason: 'Código do condomínio não identificado na linha.',
      });
      return;
    }

    if (valor === null) {
      invalid.push({
        lineNumber: idx + 1,
        rawLine: trimmed,
        reason: 'Valor monetário inválido ou ausente.',
      });
      return;
    }

    valid.push({
      lineNumber: idx + 1,
      rawCode: col1,
      normalizedCode: normalizeCondoCode(col1),
      valor,
      valorCents: Math.round(valor * 100),
    });
  });

  return { valid, invalid };
};

const resolveCondominioByCode = (
  rawCode: string,
  condos: CondominioItem[]
): CondominioItem | null => {
  const digits = (rawCode || '').replace(/\D/g, '');
  if (!digits) return null;
  const code3 = digits.length <= 3 ? digits.padStart(3, '0') : digits;
  const numVal = Number(digits);

  // 1. Prioridade: código de 3 dígitos no início do nome/fantasia (ex: "009 Condomínio...")
  for (const c of condos) {
    const cCode3 = extractCondominioCode3(c);
    if (cCode3 && (cCode3 === code3 || Number(cCode3) === numVal)) {
      return c;
    }
    const prefixMatch = (c.nome || '').trim().match(/^(\d+)(?=\D|$)/);
    if (prefixMatch && Number(prefixMatch[1]) === numVal) {
      return c;
    }
  }

  // 2. Fallback: ID interno do condomínio na Superlógica
  for (const c of condos) {
    const idDigits = String(c.id || '').replace(/\D/g, '');
    if (idDigits && (idDigits === digits || Number(idDigits) === numVal)) {
      return c;
    }
  }

  return null;
};

const getTodayLocalIso = (): string => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

const shiftIsoDate = (isoDate: string, deltaDays: number): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || '').trim());
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date();
  d.setDate(d.getDate() + deltaDays);
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${mo}-${day}`;
};

const MONTHS_PT_LIST = [
  { value: 1, label: 'Janeiro' },
  { value: 2, label: 'Fevereiro' },
  { value: 3, label: 'Março' },
  { value: 4, label: 'Abril' },
  { value: 5, label: 'Maio' },
  { value: 6, label: 'Junho' },
  { value: 7, label: 'Julho' },
  { value: 8, label: 'Agosto' },
  { value: 9, label: 'Setembro' },
  { value: 10, label: 'Outubro' },
  { value: 11, label: 'Novembro' },
  { value: 12, label: 'Dezembro' },
];

type OverdueScopeMode = 'month' | 'year' | 'days';

const getDefaultOverdueMonthYear = (dayWindowStartIso: string): { year: number; month: number } => {
  const maxOverdueEnd = shiftIsoDate(dayWindowStartIso, -1);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(maxOverdueEnd);
  if (m) {
    return { year: Number(m[1]), month: Number(m[2]) };
  }
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() + 1 };
};

const formatIsoToBr = (isoDate: string): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || '').trim());
  if (!m) return isoDate || '—';
  return `${m[3]}/${m[2]}/${m[1]}`;
};

const formatDateWeekday = (isoDate: string): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || '').trim());
  if (!m) return '';
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const weekday = new Intl.DateTimeFormat('pt-BR', { weekday: 'long' }).format(d);
  return weekday.charAt(0).toUpperCase() + weekday.slice(1);
};

const formatCurrency = (val: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(val || 0);

const formatMoneyPlain = (val: number): string =>
  new Intl.NumberFormat('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(val) ? val : 0);

const parseMoney = (val: string): number => {
  const rawTrim = (val || '').trim().replace(/\s/g, '');
  if (!rawTrim) return 0;
  if (!rawTrim.includes(',') && /^\d+(\.\d{1,2})?$/.test(rawTrim)) {
    const n = parseFloat(rawTrim);
    return Number.isFinite(n) ? Math.max(0, n) : 0;
  }
  const normalized = rawTrim.replace(/\./g, '').replace(',', '.');
  const num = parseFloat(normalized);
  return Number.isFinite(num) ? Math.max(0, num) : 0;
};

const roundMoney = (val: number) => Math.round((val + Number.EPSILON) * 100) / 100;

const computeFinalValor = (
  item: LiquidacaoDiariaItem,
  override?: LiquidacaoDiariaOverride
): number => {
  const base = item.valorOriginal ?? item.valor ?? 0;
  const desconto = override?.valorDesconto ?? item.valorDesconto ?? 0;
  const juros = override?.valorJuros ?? item.valorJuros ?? 0;
  const multa = override?.valorMulta ?? item.valorMulta ?? 0;
  return roundMoney(Math.max(0, base - desconto + juros + multa));
};

const hasAnyOverride = (override?: LiquidacaoDiariaOverride): boolean => {
  if (!override) return false;
  return (
    (override.valorDesconto !== undefined && override.valorDesconto > 0) ||
    (override.valorJuros !== undefined && override.valorJuros > 0) ||
    (override.valorMulta !== undefined && override.valorMulta > 0) ||
    override.idContaBancaria !== undefined ||
    override.formaPagamento !== undefined ||
    (override.numeroCheque !== undefined && override.numeroCheque.trim() !== '')
  );
};

const isEncargoGovernamental = (fornecedor: string): boolean => {
  const norm = normalizeSearchText(fornecedor);
  return (
    norm.includes('governo do distrito federal') ||
    norm.includes('ministerio da fazenda')
  );
};

const IndeterminateCheckbox: React.FC<{
  checked: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  title?: string;
  onChange: () => void;
  ariaLabel: string;
}> = ({ checked, indeterminate = false, disabled = false, title, onChange, ariaLabel }) => {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) {
      ref.current.indeterminate = indeterminate;
    }
  }, [indeterminate]);

  return (
    <input
      ref={ref}
      type="checkbox"
      checked={checked}
      disabled={disabled}
      title={title}
      onChange={onChange}
      aria-label={ariaLabel}
      className={`w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-2 focus:ring-blue-500/40 ${
        disabled ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'
      }`}
    />
  );
};

export const DailyLiquidationView: React.FC<DailyLiquidationViewProps> = ({
  sessionToken,
  condominios,
  onDataMutated,
}) => {
  const validCondominios = useMemo(
    () =>
      (condominios || [])
        .filter((c) => /^\d+$/.test(String(c.id).trim()) && Number(c.id) > 0)
        .sort((a, b) =>
          (a.nome || '').localeCompare(b.nome || '', 'pt-BR', {
            numeric: true,
            sensitivity: 'base',
          })
        ),
    [condominios]
  );

  const todayIso = useMemo(() => getTodayLocalIso(), []);

  // Data de referência, janela de fim de semana/feriados, atrasadas e omissão de encargos (marcada por padrão)
  const [selectedDate, setSelectedDate] = useState<string>(todayIso);
  const dayWindow = useMemo(
    () => computeBusinessDayRolloverWindow(selectedDate),
    [selectedDate]
  );
  const maxOverdueEndIso = useMemo(
    () => shiftIsoDate(dayWindow.startDate, -1),
    [dayWindow.startDate]
  );
  const maxOverdueParts = useMemo(() => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(maxOverdueEndIso);
    return m
      ? { year: Number(m[1]), month: Number(m[2]) }
      : { year: new Date().getFullYear(), month: new Date().getMonth() + 1 };
  }, [maxOverdueEndIso]);

  const [includeOverdue, setIncludeOverdue] = useState<boolean>(false);
  const [overdueScopeMode, setOverdueScopeMode] = useState<OverdueScopeMode>('month');
  const [overdueYear, setOverdueYear] = useState<number>(
    () => getDefaultOverdueMonthYear(computeBusinessDayRolloverWindow(todayIso).startDate).year
  );
  const [overdueMonth, setOverdueMonth] = useState<number>(
    () => getDefaultOverdueMonthYear(computeBusinessDayRolloverWindow(todayIso).startDate).month
  );
  const [overdueDaysPreset, setOverdueDaysPreset] = useState<7 | 30>(30);
  const [omitEncargos, setOmitEncargos] = useState<boolean>(true);

  // Mantém mês/ano de atrasadas sempre válido (<= maxOverdueEndIso) quando a data selecionada muda
  useEffect(() => {
    if (!includeOverdue) {
      const def = getDefaultOverdueMonthYear(dayWindow.startDate);
      setOverdueYear(def.year);
      setOverdueMonth(def.month);
      return;
    }
    if (overdueYear > maxOverdueParts.year) {
      setOverdueYear(maxOverdueParts.year);
      setOverdueMonth(maxOverdueParts.month);
    } else if (overdueYear === maxOverdueParts.year && overdueMonth > maxOverdueParts.month) {
      setOverdueMonth(maxOverdueParts.month);
    }
  }, [includeOverdue, dayWindow.startDate, maxOverdueParts.year, maxOverdueParts.month, overdueYear, overdueMonth]);

  const overdueRange = useMemo<{ startDate: string; endDate: string } | null>(() => {
    if (!includeOverdue) return null;
    if (overdueScopeMode === 'month') {
      const startDate = `${String(overdueYear).padStart(4, '0')}-${String(overdueMonth).padStart(2, '0')}-01`;
      const lastDay = new Date(overdueYear, overdueMonth, 0).getDate();
      const monthEnd = `${String(overdueYear).padStart(4, '0')}-${String(overdueMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
      const endDate = monthEnd < maxOverdueEndIso ? monthEnd : maxOverdueEndIso;
      return startDate <= endDate ? { startDate, endDate } : null;
    }
    if (overdueScopeMode === 'year') {
      const startDate = `${String(overdueYear).padStart(4, '0')}-01-01`;
      const yearEnd = `${String(overdueYear).padStart(4, '0')}-12-31`;
      const endDate = yearEnd < maxOverdueEndIso ? yearEnd : maxOverdueEndIso;
      return startDate <= endDate ? { startDate, endDate } : null;
    }
    const startDate = shiftIsoDate(dayWindow.startDate, -overdueDaysPreset);
    return startDate <= maxOverdueEndIso ? { startDate, endDate: maxOverdueEndIso } : null;
  }, [
    includeOverdue,
    overdueScopeMode,
    overdueYear,
    overdueMonth,
    overdueDaysPreset,
    dayWindow.startDate,
    maxOverdueEndIso,
  ]);

  const overdueYearOptions = useMemo(() => {
    const years: number[] = [];
    for (let y = maxOverdueParts.year; y >= maxOverdueParts.year - 5; y--) {
      years.push(y);
    }
    return years;
  }, [maxOverdueParts.year]);

  const overdueScopeLabel = useMemo(() => {
    if (!includeOverdue) return '';
    if (overdueScopeMode === 'month') {
      const mObj = MONTHS_PT_LIST.find((m) => m.value === overdueMonth);
      return `${mObj?.label || overdueMonth}/${overdueYear}`;
    }
    if (overdueScopeMode === 'year') {
      return `Ano ${overdueYear}`;
    }
    return `Últimos ${overdueDaysPreset} dias`;
  }, [includeOverdue, overdueScopeMode, overdueMonth, overdueYear, overdueDaysPreset]);

  const handleEnableOverdue = useCallback(() => {
    if (!includeOverdue) {
      const def = getDefaultOverdueMonthYear(dayWindow.startDate);
      setOverdueYear(def.year);
      setOverdueMonth(def.month);
    }
    setIncludeOverdue(true);
  }, [includeOverdue, dayWindow.startDate]);

  // Filtros locais instantâneos
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [filterCondominioId, setFilterCondominioId] = useState<string>('');
  const [filterFormaPagamento, setFilterFormaPagamento] = useState<string>('');

  // Dropdown pesquisável de condomínio
  const [condoPickerOpen, setCondoPickerOpen] = useState(false);
  const [condoSearch, setCondoSearch] = useState('');
  const condoPickerRef = useRef<HTMLDivElement>(null);
  const condoInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!condoPickerOpen) {
      setCondoSearch('');
      return;
    }
    setTimeout(() => condoInputRef.current?.focus(), 30);
    const onOutside = (e: MouseEvent) => {
      if (condoPickerRef.current && !condoPickerRef.current.contains(e.target as Node)) {
        setCondoPickerOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, [condoPickerOpen]);

  const filteredCondominiosDropdown = useMemo(
    () => filterAndSortCondominios(validCondominios, condoSearch),
    [validCondominios, condoSearch]
  );

  const selectedCondoFilterObj = useMemo(
    () =>
      filterCondominioId
        ? validCondominios.find((c) => String(c.id).trim() === filterCondominioId) || null
        : null,
    [validCondominios, filterCondominioId]
  );

  // Cache em memória por (data + incluirAtrasadas)
  const dataCacheRef = useRef<Map<string, LiquidacaoDiariaItem[]>>(new Map());
  const activeReqIdRef = useRef<number>(0);

  // Cache de contas bancárias carregadas sob demanda por condomínio (para ajustes no modal em lote)
  const [bankAccountsByCondo, setBankAccountsByCondo] = useState<
    Record<string, ContaBancariaItem[]>
  >({});
  const [loadingBankCondos, setLoadingBankCondos] = useState<Record<string, boolean>>({});
  const bankAccountsLoadedRef = useRef<Set<string>>(new Set());

  const [items, setItems] = useState<LiquidacaoDiariaItem[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [loadProgress, setLoadProgress] = useState<{
    processed: number;
    total: number;
    currentName: string;
  } | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);

  // Seleção para lote
  const [selectedUids, setSelectedUids] = useState<Set<string>>(new Set());

  // Histórico local de itens liquidados na sessão atual (detecção imediata na Marcação em Lote)
  const recentlyLiquidatedRef = useRef<
    Array<{ item: LiquidacaoDiariaItem; dataLiquidacao: string }>
  >([]);

  // Modal de Marcação em Lote (colagem de 2 colunas do Excel)
  const [isBatchMarkModalOpen, setIsBatchMarkModalOpen] = useState<boolean>(false);
  const [batchMarkText, setBatchMarkText] = useState<string>('');
  const [batchMarkProcessing, setBatchMarkProcessing] = useState<boolean>(false);
  const [batchMarkSummary, setBatchMarkSummary] = useState<BatchMarkSummary | null>(null);

  // Modal individual (reaproveita LiquidarDespesaModal com data pré-preenchida e pré-verificação estrita)
  const [singleModalItem, setSingleModalItem] = useState<LiquidacaoDiariaItem | null>(null);

  // Exclusão individual e em lote (com confirmação)
  const [confirmDeleteItem, setConfirmDeleteItem] = useState<LiquidacaoDiariaItem | null>(null);
  const [singleDeleting, setSingleDeleting] = useState<boolean>(false);
  const [singleDeleteError, setSingleDeleteError] = useState<string | null>(null);

  const [bulkDeleteModalOpen, setBulkDeleteModalOpen] = useState<boolean>(false);
  const [bulkDeleting, setBulkDeleting] = useState<boolean>(false);
  const [bulkDeleteProgress, setBulkDeleteProgress] = useState<{
    done: number;
    total: number;
    currentLabel: string;
  } | null>(null);
  const [bulkDeleteErrors, setBulkDeleteErrors] = useState<string[]>([]);

  // Modal de Auditoria em Lote (3 fases)
  const [auditModal, setAuditModal] = useState<AuditLiquidationModalState>({
    isOpen: false,
    dataLiquidacao: todayIso,
    snapshotItems: [],
    includedUids: new Set(),
    overrides: {},
    expandedOverrideUids: new Set(),
    status: 'review',
    progress: { current: 0, total: 0, currentLabel: '' },
    succeeded: [],
    blocked: [],
    failed: [],
  });

  // Strings de input monetário por item dentro do modal de lote (para digitação fluida com vírgula)
  const [moneyInputs, setMoneyInputs] = useState<
    Record<string, { desconto: string; juros: string; multa: string }>
  >({});

  const cacheKey = `${dayWindow.startDate}..${selectedDate}:::${
    includeOverdue
      ? overdueRange
        ? `ov:${overdueRange.startDate}..${overdueRange.endDate}`
        : 'ov:none'
      : 'exact'
  }`;

  const loadData = useCallback(
    async (forceRefresh = false) => {
      if (!sessionToken || validCondominios.length === 0) {
        setItems([]);
        return;
      }

      const reqId = ++activeReqIdRef.current;
      setApiError(null);

      if (!forceRefresh) {
        const cached = dataCacheRef.current.get(cacheKey);
        if (cached) {
          setItems(cached);
          setLoading(false);
          setLoadProgress(null);
          return;
        }
      }

      setLoading(true);
      setLoadProgress({
        processed: 0,
        total: validCondominios.length,
        currentName: 'Iniciando consulta...',
      });

      const res = await fetchDespesasPendentesLiquidacaoDiaria(sessionToken, {
        targetDate: selectedDate,
        dayWindowStartDate: dayWindow.startDate,
        includeOverdue,
        overdueRange,
        condominios: validCondominios,
        onProgress: (processed, total, currentName) => {
          if (activeReqIdRef.current !== reqId) return;
          setLoadProgress({ processed, total, currentName });
        },
      });

      if (activeReqIdRef.current !== reqId) return;

      if (res.error && res.items.length === 0) {
        setApiError(res.error);
        setLoading(false);
        setLoadProgress(null);
        return;
      }

      dataCacheRef.current.set(cacheKey, res.items);
      setItems(res.items);
      setLoading(false);
      setLoadProgress(null);
    },
    [sessionToken, validCondominios, selectedDate, dayWindow.startDate, includeOverdue, overdueRange, cacheKey]
  );

  // Recarrega ao mudar data ou modo de atrasadas e zera seleção (higiene estrita)
  useEffect(() => {
    setSelectedUids(new Set());
    loadData(false);
  }, [loadData]);

  // Quantidade de encargos governamentais (GDF / Ministério da Fazenda) na carga atual
  const encargosCount = useMemo(
    () => items.filter((it) => isEncargoGovernamental(it.fornecedor)).length,
    [items]
  );

  // Itens filtrados localmente (mantém estritamente a ordenação por Condomínio)
  const displayedItems = useMemo(() => {
    const q = normalizeSearchText(searchQuery).trim();
    const qDigits = searchQuery.replace(/\D/g, '');

    return items.filter((item) => {
      if (omitEncargos && isEncargoGovernamental(item.fornecedor)) return false;
      if (filterCondominioId && item.idCondominio !== filterCondominioId) return false;
      if (filterFormaPagamento && String(item.formaPagamento || '0') !== filterFormaPagamento) {
        return false;
      }

      if (q) {
        const haystack = normalizeSearchText(
          `${item.condominioNome} ${item.idCondominio} ${item.fornecedor} ${item.descricao} ${
            item.descricaoConta || ''
          } ${item.contaContabil} ${item.numeroDocumento || ''} ${item.idDespesa} ${
            item.idParcela || ''
          }`
        );
        const textMatch = haystack.includes(q);
        const idMatch =
          qDigits.length >= 2 &&
          (item.idDespesa.includes(qDigits) ||
            String(item.idParcela || '').includes(qDigits) ||
            String(item.numeroDocumento || '').replace(/\D/g, '').includes(qDigits));
        if (!textMatch && !idMatch) return false;
      }

      return true;
    });
  }, [items, omitEncargos, filterCondominioId, filterFormaPagamento, searchQuery]);

  // Higiene rigorosa de seleção: remove automaticamente itens ocultos ou não elegíveis
  useEffect(() => {
    const visibleLiquidatableSet = new Set(
      displayedItems.filter((it) => it.canLiquidate).map((it) => it.uid)
    );
    setSelectedUids((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      prev.forEach((uid) => {
        if (visibleLiquidatableSet.has(uid)) {
          next.add(uid);
        } else {
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, [displayedItems]);

  // Agrupamento ordenado por Condomínio
  const condoGroups = useMemo<CondoGroup[]>(() => {
    const map = new Map<string, CondoGroup>();
    for (const item of displayedItems) {
      let grp = map.get(item.idCondominio);
      if (!grp) {
        grp = {
          idCondominio: item.idCondominio,
          condominioNome: item.condominioNome,
          items: [],
          atrasadasCount: 0,
        };
        map.set(item.idCondominio, grp);
      }
      grp.items.push(item);
      if (item.isAtrasada) grp.atrasadasCount += 1;
    }
    return Array.from(map.values()).sort((a, b) =>
      a.condominioNome.localeCompare(b.condominioNome, 'pt-BR', {
        numeric: true,
        sensitivity: 'base',
      })
    );
  }, [displayedItems]);

  // Resumo compacto do topo
  const summaryStats = useMemo(() => {
    let valorTotal = 0;
    let atrasadas = 0;
    const condos = new Set<string>();
    for (const it of displayedItems) {
      valorTotal = roundMoney(valorTotal + (it.valor || 0));
      if (it.isAtrasada) atrasadas += 1;
      condos.add(it.idCondominio);
    }
    return {
      total: displayedItems.length,
      condominios: condos.size,
      valorTotal,
      atrasadas,
    };
  }, [displayedItems]);

  const liquidatableDisplayedItems = useMemo(
    () => displayedItems.filter((it) => it.canLiquidate),
    [displayedItems]
  );

  const selectedItems = useMemo(
    () => liquidatableDisplayedItems.filter((it) => selectedUids.has(it.uid)),
    [liquidatableDisplayedItems, selectedUids]
  );

  const selectedCondosCount = useMemo(
    () => new Set(selectedItems.map((it) => it.idCondominio)).size,
    [selectedItems]
  );

  const selectedTotalValue = useMemo(
    () => roundMoney(selectedItems.reduce((acc, it) => acc + (it.valor || 0), 0)),
    [selectedItems]
  );

  const allVisibleSelected =
    liquidatableDisplayedItems.length > 0 &&
    selectedItems.length === liquidatableDisplayedItems.length;
  const someVisibleSelected =
    selectedItems.length > 0 && selectedItems.length < liquidatableDisplayedItems.length;

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      setSelectedUids(new Set());
    } else {
      setSelectedUids(new Set(liquidatableDisplayedItems.map((it) => it.uid)));
    }
  };

  const toggleItemSelection = (item: LiquidacaoDiariaItem) => {
    if (!item.canLiquidate) return;
    setSelectedUids((prev) => {
      const next = new Set(prev);
      if (next.has(item.uid)) next.delete(item.uid);
      else next.add(item.uid);
      return next;
    });
  };

  // Carrega contas bancárias de um condomínio sob demanda (usado ao abrir ajustes no modal de lote)
  const ensureBankAccountsLoaded = useCallback(
    async (idCondominio: string) => {
      const condoId = String(idCondominio || '').trim();
      if (!condoId || bankAccountsLoadedRef.current.has(condoId)) return;
      bankAccountsLoadedRef.current.add(condoId);
      setLoadingBankCondos((prev) => ({ ...prev, [condoId]: true }));
      try {
        const res = await fetchContasBancarias(sessionToken, condoId);
        setBankAccountsByCondo((prev) => ({
          ...prev,
          [condoId]: res.contasBancarias || [],
        }));
      } catch {
        bankAccountsLoadedRef.current.delete(condoId);
      } finally {
        setLoadingBankCondos((prev) => ({ ...prev, [condoId]: false }));
      }
    },
    [sessionToken]
  );

  // Remove itens liquidados confirmados da tela e limpa caches de outras datas
  const removeConfirmedItemsLocally = useCallback(
    (
      confirmedUids: Set<string>,
      affectedCondoIds: string[],
      liquidatedSnapshot?: { items: LiquidacaoDiariaItem[]; dataLiquidacao: string }
    ) => {
      if (liquidatedSnapshot && liquidatedSnapshot.items.length > 0) {
        const existing = recentlyLiquidatedRef.current;
        const existingUids = new Set(existing.map((e) => e.item.uid));
        for (const it of liquidatedSnapshot.items) {
          if (!existingUids.has(it.uid)) {
            existing.push({ item: it, dataLiquidacao: liquidatedSnapshot.dataLiquidacao });
          }
        }
      }

      setItems((prev) => prev.filter((it) => !confirmedUids.has(it.uid)));
      setSelectedUids((prev) => {
        const next = new Set(prev);
        confirmedUids.forEach((uid) => next.delete(uid));
        return next;
      });

      const currentCached = dataCacheRef.current.get(cacheKey);
      if (currentCached) {
        dataCacheRef.current.set(
          cacheKey,
          currentCached.filter((it) => !confirmedUids.has(it.uid))
        );
      }
      // Invalida outras chaves de cache (ex: se alternar entre Exato e Atrasadas ou trocar data)
      Array.from(dataCacheRef.current.keys()).forEach((k) => {
        if (k !== cacheKey) {
          dataCacheRef.current.delete(k);
        }
      });

      if (affectedCondoIds.length > 0) {
        onDataMutated?.(affectedCondoIds);
      }
    },
    [cacheKey, onDataMutated]
  );

  // Exclusão individual confirmada na Superlógica
  const handleConfirmSingleDelete = async () => {
    if (!confirmDeleteItem || singleDeleting) return;
    const target = confirmDeleteItem;
    setSingleDeleting(true);
    setSingleDeleteError(null);

    try {
      const res = await deleteDespesa(sessionToken, target.idDespesa, target.idParcela, {
        idCondominio: target.idCondominio,
        vencimento: target.vencimento,
        dataDespesa: target.despesa?.dataDespesa,
        liquidada: false,
        raw: target.despesa?.raw,
      });

      if (!res.success) {
        setSingleDeleteError(res.error || 'Não foi possível excluir a despesa na Superlógica.');
        return;
      }

      setConfirmDeleteItem(null);
      removeConfirmedItemsLocally(new Set([target.uid]), [target.idCondominio]);
    } catch (err: any) {
      setSingleDeleteError(err?.message || 'Erro inesperado ao excluir despesa.');
    } finally {
      setSingleDeleting(false);
    }
  };

  // Exclusão em lote confirmada na Superlógica
  const handleConfirmBulkDelete = async () => {
    if (bulkDeleting || selectedItems.length === 0) return;
    const targets = [...selectedItems];
    setBulkDeleting(true);
    setBulkDeleteErrors([]);
    setBulkDeleteProgress({ done: 0, total: targets.length, currentLabel: targets[0]?.fornecedor || '' });

    const confirmedUids = new Set<string>();
    const affectedCondos = new Set<string>();
    const errors: string[] = [];

    for (let i = 0; i < targets.length; i++) {
      const item = targets[i];
      setBulkDeleteProgress({
        done: i,
        total: targets.length,
        currentLabel: `${item.condominioNome} · ${item.fornecedor}`,
      });
      try {
        const res = await deleteDespesa(sessionToken, item.idDespesa, item.idParcela, {
          idCondominio: item.idCondominio,
          vencimento: item.vencimento,
          dataDespesa: item.despesa?.dataDespesa,
          liquidada: false,
          raw: item.despesa?.raw,
        });
        if (res.success) {
          confirmedUids.add(item.uid);
          affectedCondos.add(item.idCondominio);
        } else {
          errors.push(
            `${item.condominioNome} — ${item.fornecedor} (${formatCurrency(item.valor)}): ${
              res.error || 'Erro ao excluir.'
            }`
          );
        }
      } catch (err: any) {
        errors.push(
          `${item.condominioNome} — ${item.fornecedor} (${formatCurrency(item.valor)}): ${
            err?.message || 'Erro inesperado.'
          }`
        );
      }
      setBulkDeleteProgress({
        done: i + 1,
        total: targets.length,
        currentLabel: `${item.condominioNome} · ${item.fornecedor}`,
      });
    }

    if (confirmedUids.size > 0) {
      removeConfirmedItemsLocally(confirmedUids, Array.from(affectedCondos));
    }

    setBulkDeleting(false);
    if (errors.length === 0) {
      setBulkDeleteModalOpen(false);
      setBulkDeleteProgress(null);
    } else {
      setBulkDeleteErrors(errors);
    }
  };

  const openBatchMarkModal = () => {
    setBatchMarkSummary(null);
    setIsBatchMarkModalOpen(true);
  };

  const closeBatchMarkModal = () => {
    if (batchMarkProcessing) return;
    setIsBatchMarkModalOpen(false);
  };

  useEffect(() => {
    if (!isBatchMarkModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !batchMarkProcessing) {
        setIsBatchMarkModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isBatchMarkModalOpen, batchMarkProcessing]);

  const parsedBatchPreview = useMemo(() => parseExcelBatchLines(batchMarkText), [batchMarkText]);

  const handleProcessBatchMark = async () => {
    if (batchMarkProcessing) return;
    const { valid, invalid } = parseExcelBatchLines(batchMarkText);
    if (valid.length === 0 && invalid.length === 0) return;

    setBatchMarkProcessing(true);

    try {
      const matched: BatchMarkMatchedEntry[] = [];
      const multiple: BatchMarkMultipleEntry[] = [];
      const alreadyLiquidated: BatchMarkLiquidatedEntry[] = [];
      const notFound: BatchMarkNotFoundEntry[] = [];
      const uidsToMark = new Set<string>();

      for (const inv of invalid) {
        notFound.push({
          key: `inv_${inv.lineNumber}`,
          rawCode: `Linha ${inv.lineNumber}`,
          rawLine: inv.rawLine,
          reason: inv.reason,
          count: 1,
        });
      }

      // Agrupa linhas coladas por (condomínio resolvido + valor em centavos) mantendo ordem
      type PastedGroup = {
        key: string;
        rawCode: string;
        normalizedCode: string;
        condo: CondominioItem | null;
        valor: number;
        valorCents: number;
        count: number;
      };

      const groups: PastedGroup[] = [];
      const groupMap = new Map<string, PastedGroup>();

      for (const line of valid) {
        const condo = resolveCondominioByCode(line.rawCode, validCondominios);
        const condoKey = condo ? `id:${condo.id}` : `raw:${line.normalizedCode}`;
        const key = `${condoKey}:::${line.valorCents}`;
        const existing = groupMap.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          const grp: PastedGroup = {
            key,
            rawCode: line.normalizedCode,
            normalizedCode: line.normalizedCode,
            condo,
            valor: line.valor,
            valorCents: line.valorCents,
            count: 1,
          };
          groupMap.set(key, grp);
          groups.push(grp);
        }
      }

      const pendingLiquidatedCheck: Array<{ group: PastedGroup; neededCount: number }> = [];

      for (const grp of groups) {
        if (!grp.condo) {
          notFound.push({
            key: grp.key,
            rawCode: grp.rawCode,
            valor: grp.valor,
            reason: 'Código do condomínio não localizado na base.',
            count: grp.count,
          });
          continue;
        }

        const condoId = String(grp.condo.id).trim();
        const visibleMatches = displayedItems.filter(
          (it) => it.idCondominio === condoId && Math.round((it.valor || 0) * 100) === grp.valorCents
        );

        if (visibleMatches.length > 1) {
          // Mais de uma box para o mesmo condomínio e valor: não marca automaticamente e inclui no resumo
          multiple.push({
            key: grp.key,
            rawCode: grp.rawCode,
            condominioNome: grp.condo.nome,
            valor: grp.valor,
            pastedCount: grp.count,
            candidates: visibleMatches,
          });
          continue;
        }

        if (visibleMatches.length === 1) {
          const target = visibleMatches[0];
          if (!target.canLiquidate) {
            notFound.push({
              key: grp.key,
              rawCode: grp.rawCode,
              condominioNome: grp.condo.nome,
              valor: grp.valor,
              reason: target.blockedReason || 'Despesa bloqueada para liquidação.',
              count: grp.count,
            });
            continue;
          }

          uidsToMark.add(target.uid);
          matched.push({
            rawCode: grp.rawCode,
            valor: grp.valor,
            item: target,
            alreadySelected: selectedUids.has(target.uid),
          });

          // Caso o Excel tenha trazido a mesma linha mais de uma vez, verifica as ocorrências excedentes
          if (grp.count > 1) {
            pendingLiquidatedCheck.push({ group: grp, neededCount: grp.count - 1 });
          }
          continue;
        }

        // Não encontrada nas visíveis: verifica se existe pendente oculta pelos filtros atuais (ex: Omitir encargos)
        const hiddenMatches = items.filter(
          (it) => it.idCondominio === condoId && Math.round((it.valor || 0) * 100) === grp.valorCents
        );

        if (hiddenMatches.length > 0) {
          const isEncargoHidden =
            omitEncargos && hiddenMatches.every((it) => isEncargoGovernamental(it.fornecedor));
          notFound.push({
            key: grp.key,
            rawCode: grp.rawCode,
            condominioNome: grp.condo.nome,
            valor: grp.valor,
            reason: isEncargoHidden
              ? `Pendente oculta pela opção "Omitir encargos" (${hiddenMatches[0].fornecedor}).`
              : `Pendente oculta pelos filtros ativos na tela (${hiddenMatches[0].fornecedor}).`,
            count: grp.count,
          });
          continue;
        }

        pendingLiquidatedCheck.push({ group: grp, neededCount: grp.count });
      }

      // Para linhas não encontradas nas pendentes, verifica na sessão e na Superlógica se já estão liquidadas
      if (pendingLiquidatedCheck.length > 0) {
        const liqRanges: Array<{ dtInicio: string; dtFim: string }> = [];
        if (!includeOverdue || !overdueRange) {
          liqRanges.push({ dtInicio: dayWindow.startDate, dtFim: selectedDate });
        } else if (shiftIsoDate(overdueRange.endDate, 1) >= dayWindow.startDate) {
          liqRanges.push({ dtInicio: overdueRange.startDate, dtFim: selectedDate });
        } else {
          liqRanges.push({ dtInicio: overdueRange.startDate, dtFim: overdueRange.endDate });
          liqRanges.push({ dtInicio: dayWindow.startDate, dtFim: selectedDate });
        }

        const isVencInActivePeriod = (venc: string) => {
          const inDay = venc >= dayWindow.startDate && venc <= selectedDate;
          const inOv =
            includeOverdue &&
            overdueRange !== null &&
            venc >= overdueRange.startDate &&
            venc <= overdueRange.endDate;
          return inDay || inOv;
        };

        const uniqueCondoIdsToFetch = Array.from(
          new Set(
            pendingLiquidatedCheck
              .map((entry) => (entry.group.condo ? String(entry.group.condo.id).trim() : ''))
              .filter(Boolean)
          )
        );

        const liquidatedByCondo = new Map<string, DespesaItem[]>();

        const CONCURRENCY = 5;
        for (let i = 0; i < uniqueCondoIdsToFetch.length; i += CONCURRENCY) {
          const batch = uniqueCondoIdsToFetch.slice(i, i + CONCURRENCY);
          await Promise.all(
            batch.map(async (cId) => {
              try {
                const rangeResponses = await Promise.all(
                  liqRanges.map((rg) =>
                    fetchDespesas(sessionToken, cId, {
                      comStatus: 'liquidadas',
                      filtrarpor: 'vencimento',
                      dtInicio: rg.dtInicio,
                      dtFim: rg.dtFim,
                      forceRefresh: true,
                    })
                  )
                );
                const merged: DespesaItem[] = [];
                rangeResponses.forEach((r) => {
                  if (Array.isArray(r.despesas)) merged.push(...r.despesas);
                });
                const filtered = merged.filter((d) => {
                  const isLiq = Boolean(
                    d.liquidada ||
                      (d.dataLiquidacao &&
                        d.dataLiquidacao !== '0000-00-00' &&
                        String(d.dataLiquidacao).trim() !== '')
                  );
                  if (!isLiq) return false;
                  const itemCondoId = String(d.idCondominio || cId).trim();
                  if (itemCondoId !== cId) return false;
                  const venc = String(d.vencimento || '').trim();
                  if (!/^\d{4}-\d{2}-\d{2}$/.test(venc)) return false;
                  return isVencInActivePeriod(venc);
                });
                liquidatedByCondo.set(cId, filtered);
              } catch {
                liquidatedByCondo.set(cId, []);
              }
            })
          );
        }

        for (const { group: grp, neededCount } of pendingLiquidatedCheck) {
          const condoId = String(grp.condo!.id).trim();

          // 1. Verifica itens recém-liquidados na própria sessão
          const sessionLiq = recentlyLiquidatedRef.current.filter((entry) => {
            if (entry.item.idCondominio !== condoId) return false;
            const venc = entry.item.vencimento;
            if (!isVencInActivePeriod(venc)) return false;
            const vCents = Math.round((entry.item.valor || 0) * 100);
            const origCents = Math.round((entry.item.valorOriginal ?? 0) * 100);
            return vCents === grp.valorCents || origCents === grp.valorCents;
          });

          // 2. Verifica despesas liquidadas retornadas pela Superlógica
          const apiLiq = (liquidatedByCondo.get(condoId) || []).filter((d) => {
            const vCents = Math.round((Number(d.valor) || 0) * 100);
            const origCents = Math.round((Number(d.valorOriginal) || 0) * 100);
            return vCents === grp.valorCents || origCents === grp.valorCents;
          });

          if (sessionLiq.length > 0) {
            alreadyLiquidated.push({
              key: `liq_${grp.key}`,
              rawCode: grp.rawCode,
              condominioNome: grp.condo!.nome,
              valor: grp.valor,
              fornecedor: sessionLiq[0].item.fornecedor,
              dataLiquidacao: sessionLiq[0].dataLiquidacao,
              count: neededCount,
            });
          } else if (apiLiq.length > 0) {
            alreadyLiquidated.push({
              key: `liq_${grp.key}`,
              rawCode: grp.rawCode,
              condominioNome: grp.condo!.nome,
              valor: grp.valor,
              fornecedor: apiLiq[0].fornecedor || 'Fornecedor não informado',
              dataLiquidacao: apiLiq[0].dataLiquidacao,
              count: neededCount,
            });
          } else {
            notFound.push({
              key: `nf_${grp.key}`,
              rawCode: grp.rawCode,
              condominioNome: grp.condo!.nome,
              valor: grp.valor,
              reason:
                grp.count > neededCount
                  ? 'Linha repetida na colagem — apenas 1 despesa pendente encontrada.'
                  : includeOverdue
                  ? `Não encontrada entre as pendentes ou liquidadas no período selecionado (${overdueScopeLabel} + ${formatIsoToBr(selectedDate)}).`
                  : dayWindow.hasRollover
                  ? `Não encontrada com vencimento entre ${formatIsoToBr(dayWindow.startDate)} e ${formatIsoToBr(selectedDate)}.`
                  : `Não encontrada com vencimento em ${formatIsoToBr(selectedDate)}.`,
              count: neededCount,
            });
          }
        }
      }

      if (uidsToMark.size > 0) {
        setSelectedUids((prev) => {
          const next = new Set(prev);
          uidsToMark.forEach((uid) => next.add(uid));
          return next;
        });
      }

      setBatchMarkSummary({
        totalLines: valid.length + invalid.length,
        matched,
        multiple,
        alreadyLiquidated,
        notFound,
      });
    } finally {
      setBatchMarkProcessing(false);
    }
  };

  // Abre Modal de Auditoria em Lote
  const openBatchAuditModal = (targetItems: LiquidacaoDiariaItem[]) => {
    const eligible = targetItems.filter((it) => it.canLiquidate);
    if (eligible.length === 0) return;

    const initialInputs: Record<string, { desconto: string; juros: string; multa: string }> = {};
    for (const it of eligible) {
      initialInputs[it.uid] = {
        desconto: it.valorDesconto && it.valorDesconto > 0 ? formatMoneyPlain(it.valorDesconto) : '',
        juros: it.valorJuros && it.valorJuros > 0 ? formatMoneyPlain(it.valorJuros) : '',
        multa: it.valorMulta && it.valorMulta > 0 ? formatMoneyPlain(it.valorMulta) : '',
      };
    }

    setMoneyInputs(initialInputs);
    setAuditModal({
      isOpen: true,
      dataLiquidacao: selectedDate,
      snapshotItems: eligible,
      includedUids: new Set(eligible.map((it) => it.uid)),
      overrides: {},
      expandedOverrideUids: new Set(),
      status: 'review',
      progress: { current: 0, total: eligible.length, currentLabel: '' },
      succeeded: [],
      blocked: [],
      failed: [],
    });
  };

  const toggleModalItemIncluded = (uid: string) => {
    if (auditModal.status !== 'review') return;
    setAuditModal((prev) => {
      const next = new Set(prev.includedUids);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return { ...prev, includedUids: next };
    });
  };

  const toggleModalItemAdjust = (item: LiquidacaoDiariaItem) => {
    if (auditModal.status !== 'review') return;
    const isOpening = !auditModal.expandedOverrideUids.has(item.uid);
    setAuditModal((prev) => {
      const next = new Set(prev.expandedOverrideUids);
      if (next.has(item.uid)) next.delete(item.uid);
      else next.add(item.uid);
      return { ...prev, expandedOverrideUids: next };
    });
    if (isOpening) {
      ensureBankAccountsLoaded(item.idCondominio);
    }
  };

  const updateModalItemOverride = (
    uid: string,
    patch: Partial<LiquidacaoDiariaOverride>
  ) => {
    setAuditModal((prev) => ({
      ...prev,
      overrides: {
        ...prev.overrides,
        [uid]: {
          ...(prev.overrides[uid] || {}),
          ...patch,
        },
      },
    }));
  };

  const handleMoneyInputChange = (
    uid: string,
    field: 'desconto' | 'juros' | 'multa',
    rawValue: string
  ) => {
    setMoneyInputs((prev) => ({
      ...prev,
      [uid]: {
        desconto: prev[uid]?.desconto ?? '',
        juros: prev[uid]?.juros ?? '',
        multa: prev[uid]?.multa ?? '',
        [field]: rawValue,
      },
    }));
    const numericVal = parseMoney(rawValue);
    if (field === 'desconto') updateModalItemOverride(uid, { valorDesconto: numericVal });
    if (field === 'juros') updateModalItemOverride(uid, { valorJuros: numericVal });
    if (field === 'multa') updateModalItemOverride(uid, { valorMulta: numericVal });
  };

  // Execução Sequencial 1 a 1 com Pré-verificação Estrita na Superlógica
  const handleConfirmBatchLiquidation = async () => {
    if (auditModal.status !== 'review') return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(auditModal.dataLiquidacao)) return;

    const toProcess = auditModal.snapshotItems.filter((it) =>
      auditModal.includedUids.has(it.uid)
    );
    if (toProcess.length === 0) return;

    const dtLiquidacao = auditModal.dataLiquidacao;
    const overridesSnapshot = { ...auditModal.overrides };

    setAuditModal((prev) => ({
      ...prev,
      status: 'running',
      progress: {
        current: 0,
        total: toProcess.length,
        currentLabel: 'Iniciando validações de segurança...',
      },
      succeeded: [],
      blocked: [],
      failed: [],
    }));

    const succeeded: LiquidationResultEntry[] = [];
    const blocked: LiquidationResultEntry[] = [];
    const failed: LiquidationResultEntry[] = [];

    for (let i = 0; i < toProcess.length; i++) {
      const item = toProcess[i];
      const ov = overridesSnapshot[item.uid];
      const valorFinal = computeFinalValor(item, ov);

      setAuditModal((prev) => ({
        ...prev,
        progress: {
          current: i + 1,
          total: toProcess.length,
          currentLabel: `Cond. #${item.idCondominio} · ${item.fornecedor} (${formatCurrency(
            valorFinal
          )})`,
        },
      }));

      if (!item.canLiquidate || !item.idCondominio || (!item.idDespesa && !item.idParcela)) {
        blocked.push({
          item,
          valorLiquidado: valorFinal,
          error: item.blockedReason || 'Identificadores inválidos para liquidação segura.',
        });
        continue;
      }

      if (valorFinal <= 0) {
        blocked.push({
          item,
          valorLiquidado: valorFinal,
          error: 'Valor final calculado deve ser maior que zero.',
        });
        continue;
      }

      const itemClosingIso = getCondominioClosingDateIso(item.idCondominio, condominios);
      const closedPeriodBlock = checkDateAgainstClosingPeriod(
        dtLiquidacao,
        itemClosingIso,
        'a data de liquidação'
      );
      if (closedPeriodBlock) {
        blocked.push({
          item,
          valorLiquidado: valorFinal,
          error: closedPeriodBlock,
        });
        continue;
      }

      const res = await liquidarDespesa(sessionToken, {
        idCondominio: item.idCondominio,
        idDespesa: item.idDespesa || undefined,
        idParcela: item.idParcela || undefined,
        valor: valorFinal,
        dataLiquidacao: dtLiquidacao,
        formaPagamento: ov?.formaPagamento ?? item.formaPagamento,
        idContaBancaria: ov?.idContaBancaria ?? item.idContaBancaria,
        numeroCheque: (ov?.numeroCheque ?? item.numeroCheque)?.trim() || undefined,
        valorDesconto: ov?.valorDesconto ?? item.valorDesconto ?? 0,
        valorJuros: ov?.valorJuros ?? item.valorJuros ?? 0,
        valorMulta: ov?.valorMulta ?? item.valorMulta ?? 0,
        strictPreVerify: true,
        expectedFornecedor: item.fornecedor,
      });

      if (res.success) {
        succeeded.push({ item, valorLiquidado: valorFinal });
      } else if (res.blocked) {
        blocked.push({
          item,
          valorLiquidado: valorFinal,
          error: res.error || 'Bloqueado pela pré-verificação de segurança.',
        });
      } else {
        failed.push({
          item,
          valorLiquidado: valorFinal,
          error: res.error || 'A Superlógica não confirmou a liquidação.',
        });
      }
    }

    if (succeeded.length > 0) {
      const confirmedUids = new Set(succeeded.map((s) => s.item.uid));
      const affectedCondos = Array.from(new Set(succeeded.map((s) => s.item.idCondominio)));
      removeConfirmedItemsLocally(confirmedUids, affectedCondos, {
        items: succeeded.map((s) => s.item),
        dataLiquidacao: dtLiquidacao,
      });
    }

    setAuditModal((prev) => ({
      ...prev,
      status: 'done',
      succeeded,
      blocked,
      failed,
    }));
  };

  const closeAuditModal = () => {
    if (auditModal.status === 'running') return;
    setAuditModal((prev) => ({ ...prev, isOpen: false }));
  };

  const modalIncludedItems = useMemo(
    () => auditModal.snapshotItems.filter((it) => auditModal.includedUids.has(it.uid)),
    [auditModal.snapshotItems, auditModal.includedUids]
  );

  const modalIncludedCondosCount = useMemo(
    () => new Set(modalIncludedItems.map((it) => it.idCondominio)).size,
    [modalIncludedItems]
  );

  const modalIncludedTotalValor = useMemo(
    () =>
      roundMoney(
        modalIncludedItems.reduce(
          (acc, it) => acc + computeFinalValor(it, auditModal.overrides[it.uid]),
          0
        )
      ),
    [modalIncludedItems, auditModal.overrides]
  );

  const doneTotalLiquidado = useMemo(
    () => roundMoney(auditModal.succeeded.reduce((acc, s) => acc + s.valorLiquidado, 0)),
    [auditModal.succeeded]
  );

  const hasActiveFilters =
    searchQuery.trim() !== '' || filterCondominioId !== '' || filterFormaPagamento !== '';

  const isTodaySelected = selectedDate === todayIso;

  return (
    <div className="space-y-4 animate-in fade-in duration-150">
      {/* Cabeçalho Padronizado */}
      <PageHeader
        icon={<CalendarCheck2 className="w-4 h-4 text-blue-600" />}
        title="Liquidação Diária"
        badge={
          <SoftBadge variant="info" shape="rounded">
            Em Lote
          </SoftBadge>
        }
        subtitle="Despesas pendentes ordenadas por condomínio para conferência e baixa na Superlógica."
        actions={
          <>
            <div className="inline-flex items-center bg-slate-50 border border-slate-200 rounded-lg p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setSelectedDate((prev) => shiftIsoDate(prev, -1))}
                className="p-1.5 rounded-md text-slate-600 hover:text-slate-900 hover:bg-white transition-colors cursor-pointer"
                title="Dia anterior"
                aria-label="Dia anterior"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>

              <input
                type="date"
                value={selectedDate}
                onChange={(e) => {
                  if (e.target.value) setSelectedDate(e.target.value);
                }}
                aria-label="Data de vencimento para liquidação"
                className="px-2 py-1 text-xs font-semibold text-blue-700 bg-white rounded-md border border-transparent focus:outline-none focus:border-blue-500 tabular-nums cursor-pointer"
              />

              <button
                type="button"
                onClick={() => setSelectedDate((prev) => shiftIsoDate(prev, 1))}
                className="p-1.5 rounded-md text-slate-600 hover:text-slate-900 hover:bg-white transition-colors cursor-pointer"
                title="Próximo dia"
                aria-label="Próximo dia"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            {!isTodaySelected && (
              <button
                type="button"
                onClick={() => setSelectedDate(todayIso)}
                className="px-3 py-2 text-xs font-semibold rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                Hoje
              </button>
            )}

            <div className="inline-flex items-center bg-slate-100 p-0.5 rounded-lg border border-slate-200/80">
              <button
                type="button"
                onClick={() => setIncludeOverdue(false)}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  !includeOverdue
                    ? 'bg-white text-slate-900 font-semibold shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Somente do dia
              </button>
              <button
                type="button"
                onClick={handleEnableOverdue}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 ${
                  includeOverdue
                    ? 'bg-white text-rose-700 font-semibold shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Clock className="w-3.5 h-3.5" />
                <span>Incluir atrasadas</span>
              </button>
            </div>

            <label
              className="inline-flex items-center gap-1.5 px-2.5 py-2 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100/80 border border-slate-200 rounded-lg transition-colors cursor-pointer select-none whitespace-nowrap shrink-0"
              title="Omitir lançamentos de Governo do Distrito Federal e Ministério da Fazenda"
            >
              <input
                type="checkbox"
                checked={omitEncargos}
                onChange={(e) => setOmitEncargos(e.target.checked)}
                className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 focus:ring-2 focus:ring-blue-500/40 cursor-pointer"
              />
              <span>Omitir encargos</span>
            </label>

            <button
              type="button"
              onClick={() => loadData(true)}
              disabled={loading}
              className="px-3 py-2 text-xs font-semibold rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
              title="Recarregar despesas pendentes da Superlógica"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Atualizar</span>
            </button>

            <button
              type="button"
              onClick={openBatchMarkModal}
              disabled={loading}
              className="px-3 py-2 text-xs font-semibold rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100/80 text-blue-700 inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
              title="Colar duas colunas do Excel (código do condomínio e valor) para marcar as despesas automaticamente"
            >
              <ListChecks className="w-3.5 h-3.5" />
              <span>Marcação em Lote</span>
            </button>
          </>
        }
        footer={
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 tabular-nums">
              <span className="font-semibold text-slate-800">
                {formatIsoToBr(selectedDate)}
                {formatDateWeekday(selectedDate) ? ` (${formatDateWeekday(selectedDate)})` : ''}
              </span>
              {dayWindow.hasRollover && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center px-2 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200/80 text-[11px] font-medium">
                    {describeRolloverWindow(dayWindow)}
                  </span>
                </>
              )}
              {dayWindow.targetIsNonBusiness && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200/80 text-[11px] font-medium">
                    {dayWindow.targetHolidayName
                      ? `Feriado: ${dayWindow.targetHolidayName}`
                      : 'Fim de semana'}
                  </span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span>
                <strong className="font-semibold text-slate-800">{summaryStats.total}</strong>{' '}
                {summaryStats.total === 1 ? 'despesa pendente' : 'despesas pendentes'}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                <strong className="font-semibold text-slate-800">{summaryStats.condominios}</strong>{' '}
                {summaryStats.condominios === 1 ? 'condomínio' : 'condomínios'}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Total:{' '}
                <strong className="font-semibold text-slate-900 tabular-nums">
                  {formatCurrency(summaryStats.valorTotal)}
                </strong>
              </span>
              {includeOverdue && summaryStats.atrasadas > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-semibold text-[#B91C1C]">
                    {summaryStats.atrasadas} em atraso ({overdueScopeLabel})
                  </span>
                </>
              )}
            </div>

            <div className="inline-flex items-center gap-1.5 text-[11px] text-slate-500">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span>Pré-verificação por condomínio, ID e status pendente antes de cada baixa</span>
            </div>
          </div>
        }
      />

      {/* Barra de Filtros */}
      <section className="bg-white border border-slate-200 rounded-xl p-3.5 sm:p-4">
        <div className="flex flex-col md:flex-row md:items-center gap-2.5">
          {/* Busca instantânea */}
          <div className="relative flex-1 min-w-0">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar por fornecedor, condomínio, documento, categoria ou ID..."
              className="w-full pl-8 pr-16 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white text-slate-900"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1.5 px-1.5 py-0.5 text-[11px] font-medium text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                Limpar
              </button>
            )}
          </div>

          {/* Filtro por Condomínio */}
          <div ref={condoPickerRef} className="relative md:w-[290px] shrink-0">
            <button
              type="button"
              onClick={() => setCondoPickerOpen((v) => !v)}
              className="w-full px-3 py-2 text-left text-xs bg-slate-50 hover:bg-slate-100/80 border border-slate-200 rounded-lg flex items-center justify-between gap-2 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2 min-w-0">
                <Building2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                {selectedCondoFilterObj ? (
                  <span className="truncate font-semibold text-slate-800">
                    <span className="font-mono tabular-nums text-slate-500 mr-1.5">
                      #{selectedCondoFilterObj.id}
                    </span>
                    {selectedCondoFilterObj.nome}
                  </span>
                ) : (
                  <span className="text-slate-600 truncate">Todos os condomínios</span>
                )}
              </div>
              <ChevronDown
                className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform ${
                  condoPickerOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {condoPickerOpen && (
              <div className="absolute left-0 right-0 top-full mt-1.5 bg-white border border-slate-200 rounded-xl shadow-xl z-40 overflow-hidden">
                <div className="p-2 border-b border-slate-100">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2 pointer-events-none" />
                    <input
                      ref={condoInputRef}
                      type="text"
                      value={condoSearch}
                      onChange={(e) => setCondoSearch(e.target.value)}
                      placeholder="Filtrar condomínio..."
                      className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                </div>
                <div className="max-h-64 overflow-y-auto py-1">
                  <button
                    type="button"
                    onClick={() => {
                      setFilterCondominioId('');
                      setCondoPickerOpen(false);
                    }}
                    className={`w-full text-left px-3 py-2 text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                      filterCondominioId === ''
                        ? 'bg-blue-50 text-blue-700 font-semibold'
                        : 'text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <span>Todos os condomínios</span>
                    {filterCondominioId === '' && <Check className="w-3.5 h-3.5 shrink-0" />}
                  </button>
                  {filteredCondominiosDropdown.map((cond) => {
                    const isSelected = String(cond.id).trim() === filterCondominioId;
                    return (
                      <button
                        key={cond.id}
                        type="button"
                        onClick={() => {
                          setFilterCondominioId(String(cond.id).trim());
                          setCondoPickerOpen(false);
                        }}
                        className={`w-full text-left px-3 py-2 text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                          isSelected
                            ? 'bg-blue-50 text-blue-700 font-semibold'
                            : 'text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-mono tabular-nums text-[11px] text-slate-400 shrink-0">
                            #{cond.id}
                          </span>
                          <span className="truncate">{cond.nome}</span>
                        </div>
                        {isSelected && <Check className="w-3.5 h-3.5 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Filtro por Forma de Pagamento */}
          <select
            value={filterFormaPagamento}
            onChange={(e) => setFilterFormaPagamento(e.target.value)}
            aria-label="Filtrar por forma de pagamento"
            className="md:w-[190px] shrink-0 px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white cursor-pointer"
          >
            <option value="">Todas as formas</option>
            {FORMAS_PAGAMENTO.map((fp) => (
              <option key={fp.id} value={fp.id}>
                {fp.nome.replace(/^\d+\s*-\s*/, '')}
              </option>
            ))}
          </select>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setFilterCondominioId('');
                setFilterFormaPagamento('');
              }}
              className="px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              Limpar filtros
            </button>
          )}
        </div>

        {/* Seletor de Período das Atrasadas (exibido apenas quando "Incluir atrasadas" está ativo) */}
        {includeOverdue && (
          <div className="mt-3 pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 font-semibold text-rose-700 whitespace-nowrap">
                <Clock className="w-3.5 h-3.5 shrink-0" />
                <span>Período das atrasadas:</span>
              </span>

              <div className="inline-flex items-center bg-slate-100 p-0.5 rounded-lg border border-slate-200/80">
                <button
                  type="button"
                  onClick={() => setOverdueScopeMode('month')}
                  className={`px-2.5 py-1 text-xs rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    overdueScopeMode === 'month'
                      ? 'bg-white text-slate-900 font-semibold shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Mês específico
                </button>
                <button
                  type="button"
                  onClick={() => setOverdueScopeMode('year')}
                  className={`px-2.5 py-1 text-xs rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    overdueScopeMode === 'year'
                      ? 'bg-white text-slate-900 font-semibold shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Ano específico
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOverdueScopeMode('days');
                    setOverdueDaysPreset(7);
                  }}
                  className={`px-2.5 py-1 text-xs rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    overdueScopeMode === 'days' && overdueDaysPreset === 7
                      ? 'bg-white text-slate-900 font-semibold shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Últimos 7d
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOverdueScopeMode('days');
                    setOverdueDaysPreset(30);
                  }}
                  className={`px-2.5 py-1 text-xs rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    overdueScopeMode === 'days' && overdueDaysPreset === 30
                      ? 'bg-white text-slate-900 font-semibold shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Últimos 30d
                </button>
              </div>

              {overdueScopeMode === 'month' && (
                <div className="inline-flex items-center gap-1.5">
                  <select
                    value={overdueMonth}
                    onChange={(e) => setOverdueMonth(Number(e.target.value))}
                    aria-label="Mês das despesas atrasadas"
                    className="px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer"
                  >
                    {MONTHS_PT_LIST.map((m) => {
                      const disabled =
                        overdueYear === maxOverdueParts.year && m.value > maxOverdueParts.month;
                      return (
                        <option key={m.value} value={m.value} disabled={disabled}>
                          {m.label}
                        </option>
                      );
                    })}
                  </select>
                  <select
                    value={overdueYear}
                    onChange={(e) => {
                      const nextYear = Number(e.target.value);
                      setOverdueYear(nextYear);
                      if (nextYear === maxOverdueParts.year && overdueMonth > maxOverdueParts.month) {
                        setOverdueMonth(maxOverdueParts.month);
                      }
                    }}
                    aria-label="Ano das despesas atrasadas"
                    className="px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 tabular-nums cursor-pointer"
                  >
                    {overdueYearOptions.map((y) => (
                      <option key={y} value={y}>
                        {y}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {overdueScopeMode === 'year' && (
                <select
                  value={overdueYear}
                  onChange={(e) => setOverdueYear(Number(e.target.value))}
                  aria-label="Ano das despesas atrasadas"
                  className="px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 tabular-nums cursor-pointer"
                >
                  {overdueYearOptions.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="text-[11px] text-slate-500 tabular-nums">
              {overdueRange ? (
                <span>
                  Atrasadas de{' '}
                  <strong className="font-semibold text-slate-700">
                    {formatIsoToBr(overdueRange.startDate)}
                  </strong>{' '}
                  a{' '}
                  <strong className="font-semibold text-slate-700">
                    {formatIsoToBr(overdueRange.endDate)}
                  </strong>
                </span>
              ) : (
                <span>Nenhuma data anterior disponível neste período</span>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Barra Contextual Fixa para Liquidação em Lote */}
      {selectedItems.length > 0 && (
        <section className="sticky top-2 z-20 bg-slate-900 text-white rounded-xl px-4 py-3 shadow-lg border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs sm:text-sm tabular-nums flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span>
              <strong className="font-bold">{selectedItems.length}</strong>{' '}
              {selectedItems.length === 1 ? 'despesa selecionada' : 'despesas selecionadas'}
            </span>
            <span className="text-slate-500" aria-hidden="true">
              ·
            </span>
            <span className="text-slate-300">
              {selectedCondosCount} {selectedCondosCount === 1 ? 'condomínio' : 'condomínios'}
            </span>
            <span className="text-slate-500" aria-hidden="true">
              ·
            </span>
            <span className="font-mono font-bold text-emerald-400">
              {formatCurrency(selectedTotalValue)}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => openBatchAuditModal(selectedItems)}
              className="px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <CalendarCheck2 className="w-3.5 h-3.5" />
              <span>Liquidar Selecionadas ({selectedItems.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setSelectedUids(new Set())}
              className="px-2.5 py-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              Limpar
            </button>
          </div>
        </section>
      )}

      {/* Área Principal de Dados — Data Grid Híbrido */}
      <section className="bg-white border border-slate-200 rounded-xl shadow-2xs overflow-hidden">
        {/* Estado de Erro */}
        {apiError && !loading && (
          <EmptyState
            tone="danger"
            icon={<AlertTriangle className="w-5 h-5" />}
            title="Não foi possível carregar as despesas pendentes"
            description={apiError}
            actions={
              <button
                type="button"
                onClick={() => loadData(true)}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-[#0F172A] hover:bg-slate-800 text-white cursor-pointer"
              >
                Tentar novamente
              </button>
            }
          />
        )}

        {/* Estado de Carregamento com Progresso Real + Skeletons */}
        {loading && (
          <div className="p-5 space-y-4">
            {loadProgress && (
              <div className="space-y-2 pb-3 border-b border-slate-100">
                <div className="flex items-center justify-between text-xs gap-3">
                  <span className="font-semibold text-slate-800 inline-flex items-center gap-2">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600 shrink-0" />
                    <span className="tabular-nums">
                      Consultando {loadProgress.processed} de {loadProgress.total} condomínios...
                    </span>
                  </span>
                  <span className="text-slate-500 truncate max-w-[260px]">
                    {loadProgress.currentName}
                  </span>
                </div>
                <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-blue-600 transition-all duration-150"
                    style={{
                      width: `${Math.min(
                        100,
                        loadProgress.total > 0
                          ? Math.round((loadProgress.processed / loadProgress.total) * 100)
                          : 0
                      )}%`,
                    }}
                  />
                </div>
              </div>
            )}

            <div className="space-y-2">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div
                  key={idx}
                  className="h-11 rounded-lg bg-slate-100/80 animate-pulse flex items-center px-3 gap-4"
                >
                  <div className="w-4 h-4 rounded bg-slate-200" />
                  <div className="h-3 bg-slate-200 rounded w-1/3" />
                  <div className="h-3 bg-slate-200 rounded w-1/6 ml-auto" />
                  <div className="h-3 bg-slate-200 rounded w-20" />
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Estado Vazio */}
        {!loading && !apiError && displayedItems.length === 0 && (
          <EmptyState
            tone="success"
            icon={<CheckCircle2 className="w-5 h-5" />}
            title="Nenhuma despesa pendente encontrada"
            description={
              hasActiveFilters
                ? 'Nenhum lançamento pendente corresponde aos filtros aplicados nesta data.'
                : omitEncargos && encargosCount > 0
                ? `Os ${encargosCount} lançamentos pendentes desta data são encargos (GDF / Ministério da Fazenda) e estão ocultos pelo filtro.`
                : includeOverdue
                ? overdueRange
                  ? `Não há despesas pendentes em atraso no período ${overdueScopeLabel} (${formatIsoToBr(
                      overdueRange.startDate
                    )} a ${formatIsoToBr(overdueRange.endDate)}) nem para ${formatIsoToBr(
                      selectedDate
                    )}.`
                  : `Não há despesas pendentes para ${formatIsoToBr(selectedDate)}.`
                : dayWindow.hasRollover
                ? `Não há despesas pendentes com vencimento entre ${formatIsoToBr(
                    dayWindow.startDate
                  )} e ${formatIsoToBr(selectedDate)}.`
                : `Não há despesas pendentes com vencimento em ${formatIsoToBr(selectedDate)}.`
            }
            actions={
              <>
                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setFilterCondominioId('');
                      setFilterFormaPagamento('');
                    }}
                    className="px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Limpar filtros
                  </button>
                )}
                {omitEncargos && encargosCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setOmitEncargos(false)}
                    className="px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Mostrar encargos ({encargosCount})
                  </button>
                )}
                {!includeOverdue && !hasActiveFilters && (
                  <button
                    type="button"
                    onClick={handleEnableOverdue}
                    className="px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Incluir despesas atrasadas
                  </button>
                )}
              </>
            }
          />
        )}

        {/* Lista Ordenada por Condomínio — Data Grid Híbrido Unificado */}
        {!loading && !apiError && displayedItems.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50/90 border-b border-slate-200 text-xs font-medium text-slate-500">
                  <th className="py-3 pl-4 pr-2 w-10">
                    <IndeterminateCheckbox
                      checked={allVisibleSelected}
                      indeterminate={someVisibleSelected}
                      disabled={liquidatableDisplayedItems.length === 0}
                      onChange={toggleSelectAllVisible}
                      ariaLabel="Selecionar todas as despesas pendentes visíveis"
                    />
                  </th>
                  <th className="py-3 px-3">Fornecedor & Descrição</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Valor</th>
                  <th className="py-3 px-3 whitespace-nowrap">Vencimento</th>
                  <th className="py-3 px-3 whitespace-nowrap">Forma & Conta</th>
                  <th className="py-3 pl-3 pr-4 text-right whitespace-nowrap">Ação</th>
                </tr>
              </thead>
              <tbody className="text-xs">
                {condoGroups.map((group) => (
                  <React.Fragment key={group.idCondominio}>
                    {/* Cabeçalho do Condomínio */}
                    <tr className="bg-slate-100/90 border-y border-slate-200">
                      <td colSpan={6} className="px-4 py-2 align-middle">
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                          <span className="tabular-nums text-[11px] font-semibold text-slate-500">
                            #{group.idCondominio}
                          </span>
                          <span className="text-xs font-semibold text-slate-900">
                            {group.condominioNome}
                          </span>
                          <span className="text-slate-400" aria-hidden="true">
                            ·
                          </span>
                          <span className="text-[11px] font-medium text-slate-600 tabular-nums">
                            {group.items.length}{' '}
                            {group.items.length === 1 ? 'pendente' : 'pendentes'}
                          </span>
                          {group.atrasadasCount > 0 && (
                            <>
                              <span className="text-slate-400" aria-hidden="true">
                                ·
                              </span>
                              <span className="text-[11px] font-semibold text-[#B91C1C] tabular-nums">
                                {group.atrasadasCount} em atraso
                              </span>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>

                    {/* Linhas de Despesas Pendentes do Condomínio */}
                    {group.items.map((item) => {
                      const isChecked = selectedUids.has(item.uid);
                      const formaLabel = getFormaPagamentoNome(item.formaPagamento).replace(
                        /^\d+\s*-\s*/,
                        ''
                      );
                      const semanticStatus: SemanticStatus = item.isAtrasada
                        ? 'atrasada'
                        : 'pendente';

                      return (
                        <tr
                          key={item.uid}
                          className={`border-b-2 border-slate-200 last:border-b-0 transition-colors ${
                            isChecked
                              ? 'bg-blue-50/45'
                              : 'bg-white even:bg-slate-50/50 hover:bg-blue-50/25'
                          }`}
                        >
                          {/* Checkbox + Barra Lateral 4px */}
                          <td className="relative py-3 pl-4 pr-2 align-middle">
                            <StatusSidebar status={semanticStatus} />
                            {item.canLiquidate ? (
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={() => toggleItemSelection(item)}
                                aria-label={`Selecionar ${item.fornecedor} (${formatCurrency(
                                  item.valor
                                )})`}
                                className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-2 focus:ring-blue-500/40 cursor-pointer"
                              />
                            ) : (
                              <span title={item.blockedReason}>
                                <Lock className="w-3.5 h-3.5 text-slate-400" />
                              </span>
                            )}
                          </td>

                          {/* Fornecedor & Descrição */}
                          <td className="py-3 px-3 align-middle min-w-[240px]">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-[13px] sm:text-sm font-semibold text-slate-900 truncate max-w-[340px]">
                                {item.fornecedor}
                              </span>
                              {item.despesa?.numParcela && (
                                <SoftBadge
                                  variant="purple"
                                  shape="rounded"
                                  className="text-[11px] px-1.5 py-0"
                                >
                                  {item.despesa.numParcela}
                                </SoftBadge>
                              )}
                            </div>
                            <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                              <span className="truncate max-w-[260px]">
                                {item.descricaoConta || item.contaContabil || 'Sem categoria'}
                              </span>
                              {item.descricao &&
                                item.descricao !== item.descricaoConta &&
                                item.descricao !== item.fornecedor && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="truncate max-w-[220px] text-slate-400">
                                      {item.descricao}
                                    </span>
                                  </>
                                )}
                            </div>
                            <div className="text-[11px] text-slate-400 tabular-nums mt-0.5 flex flex-wrap items-center gap-x-1.5">
                              {item.idDespesa && <span>Despesa #{item.idDespesa}</span>}
                              {item.idParcela && (
                                <>
                                  {item.idDespesa && <span aria-hidden="true">·</span>}
                                  <span>Parc. #{item.idParcela}</span>
                                </>
                              )}
                              {item.numeroDocumento && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span>Doc: {item.numeroDocumento}</span>
                                </>
                              )}
                            </div>
                          </td>

                          {/* VALOR — Centralizado ao lado do Fornecedor */}
                          <td className="py-3 px-3 align-middle text-right text-[14px] tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                            {formatCurrency(item.valor)}
                          </td>

                          {/* Vencimento */}
                          <td className="py-3 px-3 align-middle whitespace-nowrap tabular-nums">
                            <div
                              className={`text-xs font-medium ${
                                item.isAtrasada
                                  ? 'text-[#B91C1C]'
                                  : item.isRolloverNaoUtil
                                  ? 'text-blue-700'
                                  : 'text-slate-600'
                              }`}
                            >
                              {formatIsoToBr(item.vencimento)}
                            </div>
                            {item.isAtrasada && item.diasAtraso > 0 && (
                              <div className="text-[11px] text-[#B91C1C] mt-0.5">
                                Atrasada há {item.diasAtraso}d
                              </div>
                            )}
                            {!item.isAtrasada && item.isRolloverNaoUtil && item.rolloverLabel && (
                              <div className="text-[11px] text-blue-600 mt-0.5">
                                {item.rolloverLabel}
                              </div>
                            )}
                          </td>

                          {/* Forma & Conta */}
                          <td className="py-3 px-3 align-middle">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs text-slate-700 font-medium whitespace-nowrap">
                                {formaLabel}
                              </span>
                              {(() => {
                                const grupo = resolveGrupoSaldo(
                                  item.despesa?.grupoSaldo ||
                                    item.despesa?.idGrupoSaldo ||
                                    item.despesa?.apropriacoes?.[0]?.grupoSaldo ||
                                    item.despesa?.apropriacoes?.[0]?.idGrupoSaldo
                                );
                                const badgeStyle =
                                  grupo.id === '3'
                                    ? 'bg-[#ECFDF5] text-[#047857] border-emerald-200 font-medium'
                                    : grupo.id === '2'
                                      ? 'bg-[#FEF2F2] text-[#B91C1C] border-rose-200 font-medium'
                                      : 'bg-slate-100 text-slate-600 border-slate-200 font-medium';
                                return (
                                  <span
                                    className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] border whitespace-nowrap ${badgeStyle}`}
                                  >
                                    {grupo.label}
                                  </span>
                                );
                              })()}
                            </div>
                            <div className="text-[11px] text-slate-500 truncate max-w-[190px] mt-0.5">
                              {item.descricaoContaBancaria ||
                                (item.idContaBancaria
                                  ? `Conta #${item.idContaBancaria}`
                                  : 'Conta Principal')}
                            </div>
                          </td>

                          {/* Ação (Extrema Direita): Liquidar + Excluir */}
                          <td className="py-3 pl-3 pr-4 align-middle text-right whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              {item.canLiquidate ? (
                                <button
                                  type="button"
                                  onClick={() => setSingleModalItem(item)}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white shadow-2xs transition-colors cursor-pointer whitespace-nowrap shrink-0"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  <span>Liquidar</span>
                                </button>
                              ) : (
                                <span
                                  className="text-xs text-slate-400 inline-flex items-center gap-1"
                                  title={item.blockedReason}
                                >
                                  <Lock className="w-3.5 h-3.5" />
                                  <span>Bloqueado</span>
                                </span>
                              )}

                              <button
                                type="button"
                                onClick={() => {
                                  setSingleDeleteError(null);
                                  setConfirmDeleteItem(item);
                                }}
                                title="Excluir despesa"
                                aria-label={`Excluir despesa ${item.fornecedor}`}
                                className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer shrink-0"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Barra discreta de ações em lote no final da página (mesmo layout de Despesas) */}
        {!loading && !apiError && displayedItems.length > 0 && selectedItems.length > 0 && (
          <div className="px-4 sm:px-5 py-2.5 bg-slate-50/90 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2.5 text-xs">
            <div className="flex items-center gap-2 text-slate-600 tabular-nums">
              <span>
                <strong className="font-semibold text-slate-800">
                  {selectedItems.length}
                </strong>{' '}
                {selectedItems.length === 1 ? 'selecionado' : 'selecionados'}
              </span>
              <span className="text-slate-300" aria-hidden="true">·</span>
              <span className="font-medium text-slate-700">
                {formatCurrency(selectedTotalValue)}
              </span>
              <button
                type="button"
                onClick={() => setSelectedUids(new Set())}
                className="ml-1 text-slate-500 hover:text-slate-800 underline underline-offset-2 cursor-pointer"
              >
                Limpar
              </button>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => openBatchAuditModal(selectedItems)}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white border border-slate-200 text-slate-700 hover:bg-emerald-50 hover:text-emerald-800 hover:border-emerald-200 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                <span>Liquidar selecionados</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setBulkDeleteErrors([]);
                  setBulkDeleteProgress(null);
                  setBulkDeleteModalOpen(true);
                }}
                title={`Excluir ${selectedItems.length} ${
                  selectedItems.length === 1 ? 'item selecionado' : 'itens selecionados'
                }`}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white border border-slate-200 text-slate-700 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5 text-rose-600" />
                <span>Excluir selecionados</span>
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Modal Individual de Liquidação (pré-preenchido com a data selecionada no topo) */}
      {singleModalItem && (
        <LiquidarDespesaModal
          despesa={singleModalItem.despesa}
          accessToken={sessionToken}
          defaultDataLiquidacao={selectedDate}
          closingDateIso={getCondominioClosingDateIso(singleModalItem.idCondominio, condominios)}
          onClose={() => setSingleModalItem(null)}
          onSuccess={() => {
            const doneItem = singleModalItem;
            setSingleModalItem(null);
            removeConfirmedItemsLocally(new Set([doneItem.uid]), [doneItem.idCondominio], {
              items: [doneItem],
              dataLiquidacao: selectedDate,
            });
          }}
        />
      )}

      {/* Modal de Auditoria e Liquidação em Lote (3 Fases — Execução 1 a 1) */}
      {auditModal.isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-slate-950/55 backdrop-blur-2xs"
            onClick={closeAuditModal}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="daily-liq-modal-title"
            className="relative z-10 w-full max-w-3xl bg-white rounded-2xl shadow-2xl border border-slate-200 flex flex-col max-h-[90vh] overflow-hidden"
          >
            {/* Header do Modal */}
            <div className="px-5 py-4 border-b border-slate-100 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2
                  id="daily-liq-modal-title"
                  className="text-base font-bold text-slate-900 flex items-center gap-2"
                >
                  <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0" />
                  <span>Auditoria de Liquidação em Lote</span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Confira a data de pagamento, os valores e os condomínios antes de confirmar a baixa
                  individual na Superlógica.
                </p>
              </div>
              <button
                type="button"
                onClick={closeAuditModal}
                disabled={auditModal.status === 'running'}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                aria-label="Fechar modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Corpo do Modal */}
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {/* FASE 1: REVISÃO EXPLÍCITA + DATA EDITÁVEL + AJUSTE OPCIONAL POR ITEM */}
              {auditModal.status === 'review' && (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-stretch">
                    <div className="sm:col-span-4 rounded-xl border border-slate-200 bg-slate-50 p-3">
                      <label
                        htmlFor="batch-liq-date"
                        className="block text-[11px] font-semibold text-slate-600 mb-1.5"
                      >
                        Data de Liquidação (Superlógica)
                      </label>
                      <input
                        id="batch-liq-date"
                        type="date"
                        value={auditModal.dataLiquidacao}
                        onChange={(e) => {
                          if (e.target.value) {
                            setAuditModal((prev) => ({
                              ...prev,
                              dataLiquidacao: e.target.value,
                            }));
                          }
                        }}
                        className="w-full px-2.5 py-1.5 text-xs font-semibold text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 tabular-nums"
                      />
                    </div>

                    <div className="sm:col-span-8 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs space-y-1 flex flex-col justify-center">
                      <p className="font-semibold text-slate-900 tabular-nums">
                        Resumo da baixa: {modalIncludedItems.length}{' '}
                        {modalIncludedItems.length === 1 ? 'despesa' : 'despesas'} em{' '}
                        {modalIncludedCondosCount}{' '}
                        {modalIncludedCondosCount === 1 ? 'condomínio' : 'condomínios'} · Total{' '}
                        <span className="font-mono text-blue-700">
                          {formatCurrency(modalIncludedTotalValor)}
                        </span>
                      </p>
                      <p className="text-[11px] text-slate-500">
                        Cada despesa será pré-verificada na Superlógica (Condomínio + ID + Fornecedor
                        + Status Pendente) e liquidada individualmente. Use{' '}
                        <strong>Ajustar</strong> em qualquer linha para editar desconto, juros, multa
                        ou conta bancária.
                      </p>
                    </div>
                  </div>

                  <div className="border border-slate-200 rounded-xl overflow-hidden">
                    <div className="bg-slate-50 px-3.5 py-2 border-b border-slate-200 flex items-center justify-between text-[11px] font-semibold text-slate-500">
                      <span>
                        Itens incluídos nesta baixa ({modalIncludedItems.length} de{' '}
                        {auditModal.snapshotItems.length})
                      </span>
                      <span>Valor Final</span>
                    </div>

                    <div className="divide-y divide-slate-100 max-h-[340px] overflow-y-auto">
                      {auditModal.snapshotItems.map((item) => {
                        const included = auditModal.includedUids.has(item.uid);
                        const ov = auditModal.overrides[item.uid];
                        const expanded = auditModal.expandedOverrideUids.has(item.uid);
                        const valorFinal = computeFinalValor(item, ov);
                        const adjusted = hasAnyOverride(ov);
                        const condoBanks = bankAccountsByCondo[item.idCondominio] || [];
                        const loadingBanks = Boolean(loadingBankCondos[item.idCondominio]);
                        const currentBankId = ov?.idContaBancaria ?? item.idContaBancaria ?? '';
                        const currentForma = ov?.formaPagamento ?? item.formaPagamento ?? '0';
                        const currentCheque = ov?.numeroCheque ?? item.numeroCheque ?? '';
                        const hasBankInList =
                          !currentBankId || condoBanks.some((cb) => cb.id === currentBankId);

                        return (
                          <div
                            key={item.uid}
                            className={`transition-colors ${
                              included ? 'bg-white' : 'bg-slate-50/70 opacity-55'
                            }`}
                          >
                            <div className="px-3.5 py-2.5 flex items-start justify-between gap-3 text-xs">
                              <div className="flex items-start gap-2.5 min-w-0 flex-1">
                                <input
                                  type="checkbox"
                                  checked={included}
                                  onChange={() => toggleModalItemIncluded(item.uid)}
                                  className="mt-0.5 w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-2 focus:ring-blue-500/40 cursor-pointer shrink-0"
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="font-semibold text-slate-900 truncate">
                                    {item.fornecedor}
                                  </div>
                                  <div className="text-[11px] text-slate-500 tabular-nums truncate">
                                    Cond. #{item.idCondominio} · {item.condominioNome}
                                  </div>
                                  <div className="text-[11px] text-slate-400 tabular-nums flex flex-wrap items-center gap-x-1.5">
                                    <span>
                                      {item.idDespesa ? `Despesa #${item.idDespesa}` : ''}
                                      {item.idDespesa && item.idParcela ? ' · ' : ''}
                                      {item.idParcela ? `Parc. #${item.idParcela}` : ''}
                                    </span>
                                    <span aria-hidden="true">·</span>
                                    <span>Venc. {formatIsoToBr(item.vencimento)}</span>
                                    {adjusted && (
                                      <>
                                        <span aria-hidden="true">·</span>
                                        <span className="text-blue-700 font-semibold">
                                          Valores/conta ajustados
                                        </span>
                                      </>
                                    )}
                                  </div>
                                </div>
                              </div>

                              <div className="flex items-center gap-2.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => toggleModalItemAdjust(item)}
                                  className={`px-2 py-1 text-[11px] font-medium rounded-md border inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                                    expanded || adjusted
                                      ? 'border-blue-200 bg-blue-50 text-blue-700'
                                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                                  }`}
                                >
                                  <SlidersHorizontal className="w-3 h-3" />
                                  <span>{expanded ? 'Ocultar' : 'Ajustar'}</span>
                                </button>
                                <div className="text-right font-mono tabular-nums font-semibold text-slate-900 min-w-[88px]">
                                  {formatCurrency(valorFinal)}
                                </div>
                              </div>
                            </div>

                            {/* Painel Opcional de Edição (Desconto / Juros / Multa / Forma / Conta / Cheque) */}
                            {expanded && (
                              <div className="px-10 pb-3 pt-1">
                                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2.5">
                                  <div className="grid grid-cols-3 gap-2.5">
                                    <div>
                                      <label className="block text-[11px] font-medium text-emerald-700 mb-1">
                                        Desconto (-)
                                      </label>
                                      <input
                                        type="text"
                                        inputMode="decimal"
                                        value={moneyInputs[item.uid]?.desconto ?? ''}
                                        onChange={(e) =>
                                          handleMoneyInputChange(item.uid, 'desconto', e.target.value)
                                        }
                                        placeholder="0,00"
                                        className="w-full px-2 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                                      />
                                    </div>
                                    <div>
                                      <label className="block text-[11px] font-medium text-amber-700 mb-1">
                                        Juros (+)
                                      </label>
                                      <input
                                        type="text"
                                        inputMode="decimal"
                                        value={moneyInputs[item.uid]?.juros ?? ''}
                                        onChange={(e) =>
                                          handleMoneyInputChange(item.uid, 'juros', e.target.value)
                                        }
                                        placeholder="0,00"
                                        className="w-full px-2 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-amber-500/40"
                                      />
                                    </div>
                                    <div>
                                      <label className="block text-[11px] font-medium text-rose-700 mb-1">
                                        Multa (+)
                                      </label>
                                      <input
                                        type="text"
                                        inputMode="decimal"
                                        value={moneyInputs[item.uid]?.multa ?? ''}
                                        onChange={(e) =>
                                          handleMoneyInputChange(item.uid, 'multa', e.target.value)
                                        }
                                        placeholder="0,00"
                                        className="w-full px-2 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-rose-500/40"
                                      />
                                    </div>
                                  </div>

                                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                                    <div>
                                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                                        Forma de pagamento
                                      </label>
                                      <select
                                        value={currentForma}
                                        onChange={(e) =>
                                          updateModalItemOverride(item.uid, {
                                            formaPagamento: e.target.value,
                                          })
                                        }
                                        className="w-full px-2 py-1.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                                      >
                                        {FORMAS_PAGAMENTO.map((fp) => (
                                          <option key={fp.id} value={fp.id}>
                                            {fp.nome.replace(/^\d+\s*-\s*/, '')}
                                          </option>
                                        ))}
                                      </select>
                                    </div>

                                    <div>
                                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                                        Conta bancária
                                      </label>
                                      <select
                                        value={currentBankId}
                                        disabled={loadingBanks}
                                        onChange={(e) =>
                                          updateModalItemOverride(item.uid, {
                                            idContaBancaria: e.target.value,
                                          })
                                        }
                                        className="w-full px-2 py-1.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500/40 disabled:bg-slate-100"
                                      >
                                        {loadingBanks && condoBanks.length === 0 ? (
                                          <option value={currentBankId}>Carregando contas...</option>
                                        ) : (
                                          <>
                                            {!currentBankId && (
                                              <option value="">Conta vinculada (padrão)</option>
                                            )}
                                            {!hasBankInList && currentBankId && (
                                              <option value={currentBankId}>
                                                {item.descricaoContaBancaria ||
                                                  `Conta #${currentBankId}`}
                                              </option>
                                            )}
                                            {condoBanks.map((cb) => (
                                              <option key={cb.id} value={cb.id}>
                                                {cb.descricao || `Conta #${cb.id}`}
                                              </option>
                                            ))}
                                          </>
                                        )}
                                      </select>
                                    </div>

                                    <div>
                                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                                        Nº Cheque (opcional)
                                      </label>
                                      <input
                                        type="text"
                                        value={currentCheque}
                                        onChange={(e) =>
                                          updateModalItemOverride(item.uid, {
                                            numeroCheque: e.target.value,
                                          })
                                        }
                                        placeholder="—"
                                        className="w-full px-2 py-1.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                                      />
                                    </div>
                                  </div>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </>
              )}

              {/* FASE 2: EXECUÇÃO SEQUENCIAL (1 A 1) */}
              {auditModal.status === 'running' && (
                <div className="py-6 space-y-4">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-900 inline-flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
                      <span className="tabular-nums">
                        Liquidando {auditModal.progress.current} de {auditModal.progress.total}...
                      </span>
                    </span>
                    <span className="text-slate-500 tabular-nums">
                      {auditModal.progress.total > 0
                        ? Math.round(
                            (auditModal.progress.current / auditModal.progress.total) * 100
                          )
                        : 0}
                      %
                    </span>
                  </div>

                  <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-blue-600 transition-all duration-150"
                      style={{
                        width: `${
                          auditModal.progress.total > 0
                            ? Math.round(
                                (auditModal.progress.current / auditModal.progress.total) * 100
                              )
                            : 0
                        }%`,
                      }}
                    />
                  </div>

                  <p className="text-xs text-slate-600 truncate">
                    Validando e baixando: <strong>{auditModal.progress.currentLabel}</strong>
                  </p>
                  <p className="text-[11px] text-slate-400">
                    Aguarde a conclusão. Cada despesa é pré-verificada e liquidada individualmente na
                    Superlógica com data {formatIsoToBr(auditModal.dataLiquidacao)}.
                  </p>
                </div>
              )}

              {/* FASE 3: RELATÓRIO AUDITÁVEL PÓS-EXECUÇÃO */}
              {auditModal.status === 'done' && (() => {
                const hasBlocked = auditModal.blocked.length > 0;
                const hasFailed = auditModal.failed.length > 0;
                const summaryCols =
                  1 + (hasBlocked ? 1 : 0) + (hasFailed ? 1 : 0);
                const gridClass =
                  summaryCols === 3
                    ? 'grid-cols-3'
                    : summaryCols === 2
                    ? 'grid-cols-2'
                    : 'grid-cols-1';

                return (
                <div className="space-y-4">
                  <div className={`grid ${gridClass} gap-3 text-center`}>
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3">
                      <div className="text-lg font-bold text-emerald-700 tabular-nums">
                        {auditModal.succeeded.length}
                      </div>
                      <div className="text-[11px] font-medium text-emerald-800">
                        {auditModal.succeeded.length === 1 ? 'Liquidada' : 'Liquidadas'}
                      </div>
                    </div>
                    {hasBlocked && (
                      <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3">
                        <div className="text-lg font-bold text-amber-700 tabular-nums">
                          {auditModal.blocked.length}
                        </div>
                        <div className="text-[11px] font-medium text-amber-800">
                          Bloqueadas (Segurança)
                        </div>
                      </div>
                    )}
                    {hasFailed && (
                      <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-3">
                        <div className="text-lg font-bold text-rose-700 tabular-nums">
                          {auditModal.failed.length}
                        </div>
                        <div className="text-[11px] font-medium text-rose-800">Falhas da API</div>
                      </div>
                    )}
                  </div>

                  {auditModal.blocked.length > 0 && (
                    <div className="border border-amber-200 rounded-xl overflow-hidden">
                      <div className="px-3.5 py-2 bg-amber-50 text-xs font-semibold text-amber-900 flex items-center gap-1.5">
                        <ShieldAlert className="w-3.5 h-3.5" />
                        <span>Bloqueadas pela pré-verificação (nenhuma baixa enviada)</span>
                      </div>
                      <div className="divide-y divide-amber-100 max-h-40 overflow-y-auto text-xs bg-white">
                        {auditModal.blocked.map((entry) => (
                          <div key={entry.item.uid} className="px-3.5 py-2 space-y-0.5">
                            <div className="font-semibold text-slate-900">
                              {entry.item.fornecedor} · Cond. #{entry.item.idCondominio} ·{' '}
                              {formatCurrency(entry.valorLiquidado)}
                            </div>
                            <div className="text-[11px] text-amber-800">{entry.error}</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {auditModal.failed.length > 0 && (
                    <div className="border border-rose-200 rounded-xl overflow-hidden">
                      <div className="px-3.5 py-2 bg-rose-50 text-xs font-semibold text-rose-900 flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        <span>Falhas retornadas pela Superlógica</span>
                      </div>
                      <div className="divide-y divide-rose-100 max-h-40 overflow-y-auto text-xs bg-white">
                        {auditModal.failed.map((entry) => (
                          <div key={entry.item.uid} className="px-3.5 py-2 space-y-0.5">
                            <div className="font-semibold text-slate-900">
                              {entry.item.fornecedor} · Cond. #{entry.item.idCondominio} ·{' '}
                              {formatCurrency(entry.valorLiquidado)}
                            </div>
                            <div className="text-[11px] text-rose-700">{entry.error}</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {auditModal.succeeded.length > 0 && (
                    <div className="border border-emerald-200 rounded-xl overflow-hidden">
                      <div className="px-3.5 py-2 bg-emerald-50/80 text-xs font-semibold text-emerald-900 flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5">
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                          <span>
                            Baixas confirmadas em {formatIsoToBr(auditModal.dataLiquidacao)}
                          </span>
                        </span>
                        <span className="font-mono tabular-nums text-emerald-800">
                          {formatCurrency(doneTotalLiquidado)}
                        </span>
                      </div>
                      <div className="divide-y divide-emerald-100 max-h-40 overflow-y-auto text-xs bg-white">
                        {auditModal.succeeded.map((entry) => (
                          <div
                            key={entry.item.uid}
                            className="px-3.5 py-2 flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0">
                              <div className="font-semibold text-slate-900 truncate">
                                {entry.item.fornecedor}
                              </div>
                              <div className="text-[11px] text-slate-500 tabular-nums truncate">
                                Cond. #{entry.item.idCondominio} · {entry.item.condominioNome} ·{' '}
                                {entry.item.idDespesa ? `Despesa #${entry.item.idDespesa}` : ''}
                                {entry.item.idParcela ? ` Parc. #${entry.item.idParcela}` : ''}
                              </div>
                            </div>
                            <span className="font-mono tabular-nums font-semibold text-emerald-700 shrink-0">
                              {formatCurrency(entry.valorLiquidado)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
                );
              })()}
            </div>

            {/* Rodapé do Modal */}
            <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50/70 flex items-center justify-end gap-2">
              {auditModal.status === 'review' && (
                <>
                  <button
                    type="button"
                    onClick={closeAuditModal}
                    className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={
                      modalIncludedItems.length === 0 ||
                      !/^\d{4}-\d{2}-\d{2}$/.test(auditModal.dataLiquidacao)
                    }
                    onClick={handleConfirmBatchLiquidation}
                    className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
                  >
                    Confirmar Liquidação ({modalIncludedItems.length})
                  </button>
                </>
              )}

              {auditModal.status === 'running' && (
                <button
                  type="button"
                  disabled
                  className="px-4 py-2 text-xs font-semibold rounded-lg bg-slate-200 text-slate-500 cursor-not-allowed"
                >
                  Processando...
                </button>
              )}

              {auditModal.status === 'done' && (
                <button
                  type="button"
                  onClick={closeAuditModal}
                  className="px-4 py-2 text-xs font-semibold rounded-lg bg-slate-900 hover:bg-slate-800 text-white cursor-pointer"
                >
                  Concluir
                </button>
              )}
            </div>
          </div>
        </div>
      )}
      {/* Modal de Marcação em Lote (Colagem de 2 colunas do Excel) */}
      {isBatchMarkModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-slate-950/55 backdrop-blur-2xs"
            onClick={closeBatchMarkModal}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="batch-mark-modal-title"
            className="relative z-10 w-full max-w-2xl bg-white rounded-2xl shadow-2xl border border-slate-200 flex flex-col max-h-[90vh] overflow-hidden"
          >
            {/* Header */}
            <div className="px-5 py-4 border-b border-slate-100 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2
                  id="batch-mark-modal-title"
                  className="text-base font-bold text-slate-900 flex items-center gap-2"
                >
                  <ListChecks className="w-4 h-4 text-blue-600 shrink-0" />
                  <span>Marcação em Lote</span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Cole duas colunas do Excel (<strong>Código do Condomínio</strong> e{' '}
                  <strong>Valor</strong>) para marcar automaticamente as despesas de{' '}
                  <span className="font-semibold text-slate-700 tabular-nums">
                    {formatIsoToBr(selectedDate)}
                  </span>
                  .
                </p>
              </div>
              <button
                type="button"
                onClick={closeBatchMarkModal}
                disabled={batchMarkProcessing}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                aria-label="Fechar modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Corpo */}
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {!batchMarkSummary ? (
                <div className="space-y-3">
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <label
                        htmlFor="batch-mark-textarea"
                        className="text-xs font-semibold text-slate-700"
                      >
                        Colar dados do Excel (Condomínio e Valor)
                      </label>
                      {batchMarkText.trim() !== '' && (
                        <button
                          type="button"
                          onClick={() => setBatchMarkText('')}
                          className="text-[11px] font-medium text-slate-500 hover:text-slate-800 cursor-pointer"
                        >
                          Limpar texto
                        </button>
                      )}
                    </div>
                    <textarea
                      id="batch-mark-textarea"
                      rows={11}
                      value={batchMarkText}
                      onChange={(e) => setBatchMarkText(e.target.value)}
                      disabled={batchMarkProcessing}
                      placeholder={'009\t33,43\n009\t111,64\n011\t66,24\n100\t2.079,76'}
                      className="w-full px-3 py-2.5 text-xs font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-xl text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white resize-y"
                      autoFocus
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                    <span>
                      Separação automática por tabulação (Excel), ponto e vírgula ou espaços.
                    </span>
                    <span className="font-semibold text-slate-700 tabular-nums">
                      {parsedBatchPreview.valid.length}{' '}
                      {parsedBatchPreview.valid.length === 1 ? 'linha válida' : 'linhas válidas'}
                      {parsedBatchPreview.invalid.length > 0 && (
                        <span className="text-rose-600 ml-1.5">
                          · {parsedBatchPreview.invalid.length}{' '}
                          {parsedBatchPreview.invalid.length === 1 ? 'inválida' : 'inválidas'}
                        </span>
                      )}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* Cards de Contagem do Resumo */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-center">
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-2.5">
                      <div className="text-lg font-bold text-emerald-700 tabular-nums">
                        {batchMarkSummary.matched.length}
                      </div>
                      <div className="text-[11px] font-medium text-emerald-800">Marcadas</div>
                    </div>
                    <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-2.5">
                      <div className="text-lg font-bold text-amber-700 tabular-nums">
                        {batchMarkSummary.multiple.length}
                      </div>
                      <div className="text-[11px] font-medium text-amber-800">Múltiplas boxes</div>
                    </div>
                    <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-2.5">
                      <div className="text-lg font-bold text-blue-700 tabular-nums">
                        {batchMarkSummary.alreadyLiquidated.length}
                      </div>
                      <div className="text-[11px] font-medium text-blue-800">Já liquidadas</div>
                    </div>
                    <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-2.5">
                      <div className="text-lg font-bold text-rose-700 tabular-nums">
                        {batchMarkSummary.notFound.length}
                      </div>
                      <div className="text-[11px] font-medium text-rose-800">Não encontradas</div>
                    </div>
                  </div>

                  {/* 1. Múltiplas boxes para o mesmo condomínio e valor */}
                  {batchMarkSummary.multiple.length > 0 && (
                    <div className="border border-amber-200 rounded-xl overflow-hidden">
                      <div className="px-3.5 py-2 bg-amber-50 text-xs font-semibold text-amber-900 flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          Mais de uma despesa para o mesmo condomínio e valor (selecione manualmente)
                        </span>
                      </div>
                      <div className="divide-y divide-amber-100 max-h-56 overflow-y-auto bg-white">
                        {batchMarkSummary.multiple.map((entry) => (
                          <div key={entry.key} className="p-3 space-y-2 text-xs">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="font-semibold text-slate-900 min-w-0 truncate">
                                <span className="font-mono text-amber-800 mr-1.5">
                                  {entry.rawCode}
                                </span>
                                {entry.condominioNome}
                              </div>
                              <div className="flex items-center gap-2 shrink-0 tabular-nums">
                                <span className="text-[11px] text-amber-800 font-medium">
                                  {entry.candidates.length} boxes
                                  {entry.pastedCount > 1
                                    ? ` · ${entry.pastedCount}x na lista`
                                    : ''}
                                </span>
                                <span className="font-mono font-bold text-slate-900">
                                  {formatCurrency(entry.valor)}
                                </span>
                              </div>
                            </div>
                            <div className="space-y-1 pl-2 border-l-2 border-amber-200">
                              {entry.candidates.map((cand) => {
                                const isChecked = selectedUids.has(cand.uid);
                                return (
                                  <label
                                    key={cand.uid}
                                    className={`flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg border text-[11px] transition-colors ${
                                      cand.canLiquidate
                                        ? isChecked
                                          ? 'bg-blue-50/70 border-blue-200 cursor-pointer'
                                          : 'bg-slate-50/70 border-slate-200/70 hover:bg-slate-100/70 cursor-pointer'
                                        : 'bg-slate-50 border-slate-200 opacity-60 cursor-not-allowed'
                                    }`}
                                  >
                                    <div className="flex items-center gap-2 min-w-0">
                                      <input
                                        type="checkbox"
                                        checked={isChecked}
                                        disabled={!cand.canLiquidate}
                                        onChange={() => toggleItemSelection(cand)}
                                        className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 focus:ring-2 focus:ring-blue-500/40 cursor-pointer shrink-0"
                                      />
                                      <div className="min-w-0 truncate">
                                        <span className="font-semibold text-slate-800">
                                          {cand.fornecedor}
                                        </span>
                                        {cand.descricao && cand.descricao !== cand.fornecedor && (
                                          <span className="text-slate-500">
                                            {' '}
                                            · {cand.descricao}
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                    <span className="text-slate-500 tabular-nums whitespace-nowrap shrink-0">
                                      Venc. {formatIsoToBr(cand.vencimento)}
                                    </span>
                                  </label>
                                );
                              })}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* 2. Já liquidadas */}
                  {batchMarkSummary.alreadyLiquidated.length > 0 && (
                    <div className="border border-blue-200 rounded-xl overflow-hidden">
                      <div className="px-3.5 py-2 bg-blue-50 text-xs font-semibold text-blue-900 flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        <span>Despesas já liquidadas</span>
                      </div>
                      <div className="divide-y divide-blue-100 max-h-48 overflow-y-auto text-xs bg-white">
                        {batchMarkSummary.alreadyLiquidated.map((entry) => (
                          <div
                            key={entry.key}
                            className="px-3.5 py-2 flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0">
                              <div className="font-semibold text-slate-900 truncate">
                                <span className="font-mono text-blue-700 mr-1.5">
                                  {entry.rawCode}
                                </span>
                                {entry.condominioNome}
                                {entry.count > 1 && (
                                  <span className="ml-1.5 text-[11px] font-medium text-blue-700">
                                    ({entry.count}x)
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-500 truncate">
                                {entry.fornecedor}
                                {entry.dataLiquidacao
                                  ? ` · Liquidada em ${formatIsoToBr(entry.dataLiquidacao)}`
                                  : ' · Já liquidada'}
                              </div>
                            </div>
                            <span className="font-mono tabular-nums font-semibold text-blue-800 shrink-0">
                              {formatCurrency(entry.valor)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* 3. Não encontradas */}
                  {batchMarkSummary.notFound.length > 0 && (
                    <div className="border border-rose-200 rounded-xl overflow-hidden">
                      <div className="px-3.5 py-2 bg-rose-50 text-xs font-semibold text-rose-900 flex items-center gap-1.5">
                        <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                        <span>Não encontradas</span>
                      </div>
                      <div className="divide-y divide-rose-100 max-h-48 overflow-y-auto text-xs bg-white">
                        {batchMarkSummary.notFound.map((entry) => (
                          <div
                            key={entry.key}
                            className="px-3.5 py-2 flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0">
                              <div className="font-semibold text-slate-900 truncate">
                                <span className="font-mono text-rose-700 mr-1.5">
                                  {entry.rawCode}
                                </span>
                                {entry.condominioNome || entry.rawLine || '—'}
                                {entry.count > 1 && (
                                  <span className="ml-1.5 text-[11px] font-medium text-rose-700">
                                    ({entry.count}x)
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-rose-700">{entry.reason}</div>
                            </div>
                            {entry.valor !== undefined && (
                              <span className="font-mono tabular-nums font-semibold text-slate-900 shrink-0">
                                {formatCurrency(entry.valor)}
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* 4. Marcadas automaticamente */}
                  {batchMarkSummary.matched.length > 0 && (
                    <div className="border border-emerald-200 rounded-xl overflow-hidden">
                      <div className="px-3.5 py-2 bg-emerald-50/80 text-xs font-semibold text-emerald-900 flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5">
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                          <span>Boxes marcadas automaticamente</span>
                        </span>
                        <span className="font-mono tabular-nums text-emerald-800">
                          {formatCurrency(
                            roundMoney(
                              batchMarkSummary.matched.reduce((acc, m) => acc + m.valor, 0)
                            )
                          )}
                        </span>
                      </div>
                      <div className="divide-y divide-emerald-100 max-h-40 overflow-y-auto text-xs bg-white">
                        {batchMarkSummary.matched.map((entry) => (
                          <div
                            key={entry.item.uid}
                            className="px-3.5 py-2 flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0">
                              <div className="font-semibold text-slate-900 truncate">
                                <span className="font-mono text-emerald-700 mr-1.5">
                                  {entry.rawCode}
                                </span>
                                {entry.item.fornecedor}
                              </div>
                              <div className="text-[11px] text-slate-500 truncate">
                                {entry.item.condominioNome} · Venc.{' '}
                                {formatIsoToBr(entry.item.vencimento)}
                              </div>
                            </div>
                            <span className="font-mono tabular-nums font-semibold text-emerald-700 shrink-0">
                              {formatCurrency(entry.valor)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Rodapé */}
            <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50/70 flex items-center justify-between gap-2">
              {!batchMarkSummary ? (
                <>
                  <button
                    type="button"
                    onClick={closeBatchMarkModal}
                    disabled={batchMarkProcessing}
                    className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-40"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={
                      batchMarkProcessing ||
                      (parsedBatchPreview.valid.length === 0 &&
                        parsedBatchPreview.invalid.length === 0)
                    }
                    onClick={handleProcessBatchMark}
                    className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
                  >
                    {batchMarkProcessing ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Verificando e marcando...</span>
                      </>
                    ) : (
                      <>
                        <ListChecks className="w-3.5 h-3.5" />
                        <span>
                          Processar e Marcar ({parsedBatchPreview.valid.length})
                        </span>
                      </>
                    )}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => setBatchMarkSummary(null)}
                    className="px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Editar / Nova colagem
                  </button>
                  <button
                    type="button"
                    onClick={closeBatchMarkModal}
                    className="px-4 py-2 text-xs font-semibold rounded-lg bg-slate-900 hover:bg-slate-800 text-white cursor-pointer"
                  >
                    Concluir
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal de Confirmação de Exclusão Individual */}
      {confirmDeleteItem && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => {
            if (!singleDeleting) {
              setConfirmDeleteItem(null);
              setSingleDeleteError(null);
            }
          }}
        >
          <div
            className="bg-white rounded-2xl max-w-sm w-full p-5 shadow-2xl border border-slate-200 animate-in fade-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex flex-col items-center text-center space-y-2.5">
              <div className="w-12 h-12 bg-rose-100 rounded-full flex items-center justify-center mb-1">
                <Trash2 className="w-6 h-6 text-rose-600" />
              </div>
              <h3 className="text-base font-bold text-slate-900">Excluir Despesa</h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Tem certeza de que deseja excluir esta despesa na Superlógica? Esta ação não poderá ser desfeita.
              </p>
              <div className="w-full mt-1 px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-left text-xs space-y-0.5">
                <p className="font-semibold text-slate-900 truncate">{confirmDeleteItem.fornecedor}</p>
                <p className="text-[11px] text-slate-500 truncate">{confirmDeleteItem.condominioNome}</p>
                <p className="text-[11px] text-slate-600 tabular-nums">
                  Venc. {formatIsoToBr(confirmDeleteItem.vencimento)} ·{' '}
                  <strong className="text-slate-900">{formatCurrency(confirmDeleteItem.valor)}</strong>
                </p>
              </div>
              {singleDeleteError && (
                <div className="w-full px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700 text-left">
                  {singleDeleteError}
                </div>
              )}
            </div>

            <div className="flex gap-3 mt-5">
              <button
                type="button"
                disabled={singleDeleting}
                onClick={() => {
                  setConfirmDeleteItem(null);
                  setSingleDeleteError(null);
                }}
                className="flex-1 px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-xl transition-colors cursor-pointer disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={singleDeleting}
                onClick={handleConfirmSingleDelete}
                className="flex-1 px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold rounded-xl transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {singleDeleting ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Excluindo...</span>
                  </>
                ) : (
                  <span>Excluir</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Confirmação de Exclusão em Lote */}
      {bulkDeleteModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => {
            if (!bulkDeleting) setBulkDeleteModalOpen(false);
          }}
        >
          <div
            className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl border border-slate-200 animate-in fade-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 bg-rose-50 border border-rose-100 rounded-xl flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5 text-rose-600" />
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-semibold text-slate-900">
                  Excluir despesas selecionadas
                </h3>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  Confirma a exclusão de{' '}
                  <strong className="text-slate-900">
                    {selectedItems.length}{' '}
                    {selectedItems.length === 1 ? 'despesa' : 'despesas'}
                  </strong>{' '}
                  ({formatCurrency(selectedTotalValue)}) em {selectedCondosCount}{' '}
                  {selectedCondosCount === 1 ? 'condomínio' : 'condomínios'} na Superlógica? Esta
                  ação não poderá ser desfeita.
                </p>
              </div>
            </div>

            {bulkDeleteProgress && (
              <div className="mt-3.5 text-xs text-slate-600 flex items-center gap-2 tabular-nums">
                {bulkDeleting && <Loader2 className="w-3.5 h-3.5 animate-spin text-rose-600 shrink-0" />}
                <span className="truncate">
                  Excluindo {bulkDeleteProgress.done} de {bulkDeleteProgress.total}
                  {bulkDeleteProgress.currentLabel ? ` — ${bulkDeleteProgress.currentLabel}` : ''}...
                </span>
              </div>
            )}

            {bulkDeleteErrors.length > 0 && (
              <div className="mt-3.5 max-h-36 overflow-y-auto px-3 py-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 space-y-1">
                <p className="font-semibold">Não foi possível excluir alguns itens:</p>
                {bulkDeleteErrors.map((errMsg, idx) => (
                  <p key={idx} className="text-[11px] leading-snug">
                    • {errMsg}
                  </p>
                ))}
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 mt-5">
              <button
                type="button"
                disabled={bulkDeleting}
                onClick={() => setBulkDeleteModalOpen(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer disabled:opacity-50"
              >
                {bulkDeleteErrors.length > 0 ? 'Fechar' : 'Cancelar'}
              </button>
              {selectedItems.length > 0 && (
                <button
                  type="button"
                  disabled={bulkDeleting}
                  onClick={handleConfirmBulkDelete}
                  className="px-4 py-2 text-xs font-semibold bg-rose-600 hover:bg-rose-700 text-white rounded-xl transition-colors inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {bulkDeleting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Excluindo...</span>
                    </>
                  ) : (
                    <>
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Confirmar Exclusão ({selectedItems.length})</span>
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
