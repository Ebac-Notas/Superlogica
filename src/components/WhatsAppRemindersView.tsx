import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  MessageSquare,
  Send,
  Calendar,
  User,
  CheckCircle2,
  Copy,
  Check,
  Search,
  RefreshCw,
  ChevronRight,
  AlertCircle,
  ArrowRight,
  X,
  Info,
  CreditCard,
  ChevronDown,
  ChevronUp,
  Ban,
  Plus,
  Trash2,
  Loader2,
  AlertTriangle,
} from 'lucide-react';
import {
  CondominioItem,
  ContaAnalitica,
  DespesaItem,
  DespesaRecorrentePendente,
  FORMAS_PAGAMENTO,
} from '../types';
import { fetchDespesasRecorrentesNaoLancadas } from '../lib/superlogica';
import {
  WhatsappBlacklistRecord,
  fetchWhatsappBlacklist,
  addWhatsappBlacklistEntry,
  removeWhatsappBlacklistEntry,
  subscribeWhatsappBlacklistChanges,
  buildBlacklistLookup,
  isSupplierBlacklisted,
  normalizeBlacklistSupplierKey,
  formatBlacklistDoc,
} from '../lib/whatsappBlacklistService';
import {
  detectConcessionaria,
  normalizeInscricaoCode,
} from '../lib/inscricoesConsumoService';
import {
  PageHeader,
  SoftBadge,
  StatusSidebar,
  EmptyState,
} from './ui/DesignSystem';

interface WhatsAppRemindersViewProps {
  sessionToken: string;
  userEmail?: string;
  condominios: CondominioItem[];
  contas?: ContaAnalitica[];
  despesas?: DespesaItem[];
  selectedCondominioId?: string;
  onSelectCondominio?: (id: string) => void;
  onNavigateToRecurrent?: () => void;
}

type DatePreset = 'proximos_7' | 'mes_atual' | 'custom';

const SENDER_NAME_STORAGE_KEY = 'sl_whatsapp_sender_name';

/**
 * Função de verificação para ocultar silenciosamente despesas da Ebac
 */
function isEbacExpense(item: DespesaRecorrentePendente): boolean {
  if (!item) return false;
  const str = `${item.fornecedor || ''} ${item.complemento || ''} ${item.descricaoConta || ''} ${item.condominioNome || ''}`
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  return str.includes('ebac');
}

/**
 * Extrai a inscrição/matrícula de contas CAESB e Neoenergia de forma limpa
 */
function getUtilityInscricao(item: DespesaRecorrentePendente): string | null {
  if (!item) return null;
  const concessionaria = detectConcessionaria(
    item.fornecedor,
    item.descricaoConta,
    item.complemento
  );
  if (!concessionaria) return null;

  const raw = (item.ultimaDespesaRaw || {}) as Record<string, any>;
  const directCandidates = [
    item.consumoMatricula,
    item.codigoInstalacao,
    raw.ST_CONSUMOMATRICULA_DES,
    raw.st_consumomatricula_des,
    raw.ST_MATRICULA_DES,
    raw.st_matricula_des,
    raw.ST_CONSUMOCODIGOINSTALACAO_DES,
    raw.st_consumocodigoinstalacao_des,
    raw.ST_CODIGOINSTALACAO_DES,
    raw.st_codigoinstalacao_des,
    raw.ST_MATRICULA_CON,
    raw.st_matricula_con,
  ];

  for (const cand of directCandidates) {
    const cleaned = normalizeInscricaoCode(cand);
    if (cleaned && cleaned !== '0') return cleaned;
  }

  const textSources = [
    item.complemento,
    raw.ST_COMPLEMENTO_DES,
    raw.st_complemento_des,
    raw.ST_DESCRICAO_DES,
    raw.st_descricao_des,
  ]
    .filter(Boolean)
    .map((v) => String(v));

  for (const text of textSources) {
    const labeled = text.match(
      /(?:inscri[cç][aã]o|insc\.?|matr[ií]cula|mat\.?|u\.?c\.?|conta\s*contrato|c[oó]d\.?\s*cliente)\s*[:#\-]?\s*([0-9][0-9.\-\/]{3,20})/i
    );
    if (labeled && labeled[1]) {
      const cleaned = labeled[1].replace(/[.,;:\-]+$/, '').trim();
      if (cleaned.replace(/\D/g, '').length >= 4) return cleaned;
    }
  }

  // Fallback discreto: código numérico isolado (5 a 14 dígitos, opcionalmente com dígito verificador "-X"), ignorando datas
  for (const text of textSources) {
    const withoutDates = text.replace(/\b\d{1,2}\/\d{2,4}(?:\/\d{2,4})?\b/g, ' ');
    const numMatch = withoutDates.match(/\b(\d{5,14}(?:-\d{1,2})?)\b/);
    if (numMatch && numMatch[1]) {
      return numMatch[1];
    }
  }

  return null;
}

/**
 * Formata data ISO (YYYY-MM-DD) para padrão brasileiro DD/MM/YYYY
 */
function formatBrDate(isoDate: string): string {
  if (!isoDate) return '';
  const parts = isoDate.split('-');
  if (parts.length === 3) {
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }
  return isoDate;
}

function formatShortTimestamp(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

/**
 * Extrai o código numérico de 3 ou mais dígitos que antecede o nome do condomínio.
 */
export function parseCondominioDisplay(rawName: string, rawId: string): {
  code: string;
  cleanName: string;
  fullName: string;
  sortNumber: number;
} {
  const nameStr = (rawName || '').trim();

  const matchLeadingCode = nameStr.match(/^(?:\(?\s*(\d{2,5})\s*\)?\s*[-–—:]*\s*)(.*)$/);
  if (matchLeadingCode) {
    const code = matchLeadingCode[1].padStart(3, '0');
    const cleanName = (matchLeadingCode[2] || nameStr).trim();
    const sortNumber = parseInt(code, 10);
    return {
      code,
      cleanName: cleanName || nameStr,
      fullName: `(${code}) ${cleanName || nameStr}`,
      sortNumber: isNaN(sortNumber) ? 999999 : sortNumber,
    };
  }

  const idNum = parseInt(rawId, 10);
  if (!isNaN(idNum)) {
    const code = String(idNum).padStart(3, '0');
    return {
      code,
      cleanName: nameStr || `Condomínio #${rawId}`,
      fullName: `(${code}) ${nameStr || `Condomínio #${rawId}`}`,
      sortNumber: idNum,
    };
  }

  return {
    code: rawId || '000',
    cleanName: nameStr || `Condomínio #${rawId}`,
    fullName: nameStr || `Condomínio #${rawId}`,
    sortNumber: 999999,
  };
}

export const WhatsAppRemindersView: React.FC<WhatsAppRemindersViewProps> = ({
  sessionToken,
  userEmail = '',
  condominios = [],
  contas = [],
  despesas = [],
  onNavigateToRecurrent,
}) => {
  // 1. Autor da Mensagem (Salvo no localStorage)
  const [senderName, setSenderName] = useState<string>(() => {
    try {
      return localStorage.getItem(SENDER_NAME_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });

  const handleSenderNameChange = (val: string) => {
    setSenderName(val);
    try {
      localStorage.setItem(SENDER_NAME_STORAGE_KEY, val);
    } catch {
      // ignore
    }
  };

  // 2. Filtro de Período estável com Debounce de 3s
  const formatDateIso = (d: Date) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  const getInitialDatesForPreset = (preset: DatePreset) => {
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth();
    if (preset === 'proximos_7') {
      const today = new Date();
      const future7 = new Date();
      future7.setDate(today.getDate() + 7);
      return { start: formatDateIso(today), end: formatDateIso(future7) };
    } else if (preset === 'mes_atual') {
      const firstDay = new Date(currentYear, currentMonth, 1);
      const lastDay = new Date(currentYear, currentMonth + 1, 0);
      return { start: formatDateIso(firstDay), end: formatDateIso(lastDay) };
    }
    const today = new Date();
    const future7 = new Date();
    future7.setDate(today.getDate() + 7);
    return { start: formatDateIso(today), end: formatDateIso(future7) };
  };

  const initialDates = getInitialDatesForPreset('proximos_7');
  const [datePreset, setDatePreset] = useState<DatePreset>('proximos_7');
  const [startDate, setStartDate] = useState<string>(initialDates.start);
  const [endDate, setEndDate] = useState<string>(initialDates.end);
  const [appliedStartDate, setAppliedStartDate] = useState<string>(initialDates.start);
  const [appliedEndDate, setAppliedEndDate] = useState<string>(initialDates.end);

  const [isStartDateFocused, setIsStartDateFocused] = useState<boolean>(false);
  const [isEndDateFocused, setIsEndDateFocused] = useState<boolean>(false);

  // 3. Filtro de Formas de Pagamento (Padrão: Boletos ['0'] e Débito Automático ['7'])
  const [selectedFormasPag, setSelectedFormasPag] = useState<Set<string>>(() => {
    return new Set(['0', '7']);
  });
  const [isFormaPagDropdownOpen, setIsFormaPagDropdownOpen] = useState<boolean>(false);

  // 4. Despesas removidas temporariamente apenas do envio atual
  const [excludedExpenseIds, setExcludedExpenseIds] = useState<Set<string>>(new Set());

  // 5. Busca textual
  const [searchTerm, setSearchTerm] = useState<string>('');

  // 6. Carregamento otimizado de dados da API Superlógica (cache + streaming + AbortController)
  const [recorrentes, setRecorrentes] = useState<DespesaRecorrentePendente[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [loadProgress, setLoadProgress] = useState<{
    processed: number;
    total: number;
    currentName: string;
  } | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);

  const periodCacheRef = useRef<Map<string, DespesaRecorrentePendente[]>>(new Map());
  const activeReqIdRef = useRef<number>(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Refs auxiliares para evitar recargas completas quando apenas despesas/contas mudam em segundo plano
  const contasMap = useMemo(() => {
    const map = new Map<string, ContaAnalitica>();
    (contas || []).forEach((c) => {
      map.set(c.codigo, c);
      map.set(c.id, c);
    });
    return map;
  }, [contas]);

  const contasMapRef = useRef<Map<string, ContaAnalitica>>(contasMap);
  contasMapRef.current = contasMap;
  const despesasRef = useRef<DespesaItem[]>(despesas);
  despesasRef.current = despesas;

  // 7. Feedback de cópia & feedback rápido de ações
  const [copiedCondKey, setCopiedCondKey] = useState<string | null>(null);
  const [toastFeedback, setToastFeedback] = useState<{ tone: 'success' | 'error'; message: string } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((tone: 'success' | 'error', message: string) => {
    setToastFeedback({ tone, message });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastFeedback(null), 3500);
  }, []);

  // 8. Lista Negra Global (Supabase + Realtime)
  const [blacklist, setBlacklist] = useState<WhatsappBlacklistRecord[]>([]);
  const [blacklistLoading, setBlacklistLoading] = useState<boolean>(false);
  const [blacklistMissingTable, setBlacklistMissingTable] = useState<boolean>(false);
  const [blacklistError, setBlacklistError] = useState<string | null>(null);

  // Modal de gerenciamento completo da Lista Negra
  const [isBlacklistModalOpen, setIsBlacklistModalOpen] = useState<boolean>(false);
  const [blacklistSearch, setBlacklistSearch] = useState<string>('');
  const [manualSupplierName, setManualSupplierName] = useState<string>('');
  const [manualSupplierDoc, setManualSupplierDoc] = useState<string>('');
  const [manualReason, setManualReason] = useState<string>('');
  const [savingBlacklist, setSavingBlacklist] = useState<boolean>(false);
  const [removingBlacklistId, setRemovingBlacklistId] = useState<string | null>(null);

  // Modal de confirmação rápida ao clicar no ícone de bloqueio no chip da despesa
  const [confirmBlockTarget, setConfirmBlockTarget] = useState<{
    fornecedor: string;
    cpfCnpj?: string;
    condominioLabel: string;
  } | null>(null);
  const [confirmBlockReason, setConfirmBlockReason] = useState<string>('');

  const loadBlacklist = useCallback(async () => {
    setBlacklistLoading(true);
    setBlacklistError(null);
    const res = await fetchWhatsappBlacklist();
    setBlacklistLoading(false);
    if (res.missingTable) {
      setBlacklistMissingTable(true);
      setBlacklist([]);
      return;
    }
    setBlacklistMissingTable(false);
    if (res.error) {
      setBlacklistError(res.error);
      return;
    }
    setBlacklist(res.items);
  }, []);

  useEffect(() => {
    loadBlacklist();
    const unsubscribe = subscribeWhatsappBlacklistChanges(() => {
      loadBlacklist();
    });
    return () => {
      unsubscribe();
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, [loadBlacklist]);

  const blacklistLookup = useMemo(() => buildBlacklistLookup(blacklist), [blacklist]);

  // Aplicar Preset de Data
  const applyDatePreset = useCallback((preset: DatePreset) => {
    setDatePreset(preset);
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth();

    if (preset === 'proximos_7') {
      const today = new Date();
      const future7 = new Date();
      future7.setDate(today.getDate() + 7);
      const s = formatDateIso(today);
      const e = formatDateIso(future7);
      setStartDate(s);
      setEndDate(e);
      setAppliedStartDate(s);
      setAppliedEndDate(e);
    } else if (preset === 'mes_atual') {
      const firstDay = new Date(currentYear, currentMonth, 1);
      const lastDay = new Date(currentYear, currentMonth + 1, 0);
      const s = formatDateIso(firstDay);
      const e = formatDateIso(lastDay);
      setStartDate(s);
      setEndDate(e);
      setAppliedStartDate(s);
      setAppliedEndDate(e);
    }
  }, []);

  // Debounce de 3s para intervalo personalizado
  useEffect(() => {
    if (datePreset !== 'custom') return;
    if (!startDate || !endDate) return;
    if (isStartDateFocused || isEndDateFocused) return;

    const timer = setTimeout(() => {
      setAppliedStartDate(startDate);
      setAppliedEndDate(endDate);
    }, 3000);

    return () => clearTimeout(timer);
  }, [startDate, endDate, datePreset, isStartDateFocused, isEndDateFocused]);

  const handleApplyCustomDateNow = () => {
    setAppliedStartDate(startDate);
    setAppliedEndDate(endDate);
  };

  // Busca otimizada de todos os condomínios (cache de sessão + lote Edge Function + Worker Pool + streaming)
  const loadRecorrentesData = useCallback(
    async (forceRefresh = false) => {
      if (!sessionToken) return;

      const reqId = ++activeReqIdRef.current;
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }

      const periodKey = `${appliedStartDate}:::${appliedEndDate}`;
      setApiError(null);

      if (!forceRefresh) {
        const cached = periodCacheRef.current.get(periodKey);
        if (cached) {
          setRecorrentes(cached);
          setLoading(false);
          setLoadProgress(null);
          return;
        }
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;

      setRecorrentes([]);
      setLoading(true);
      setLoadProgress(
        condominios.length > 0
          ? { processed: 0, total: condominios.length, currentName: 'Iniciando consulta em lote...' }
          : null
      );

      try {
        const res = await fetchDespesasRecorrentesNaoLancadas(sessionToken, {
          idCondominio: 'todos',
          dtInicio: appliedStartDate,
          dtFim: appliedEndDate,
          condominiosList: condominios,
          contasMap: contasMapRef.current,
          pastDespesas: despesasRef.current,
          signal: controller.signal,
          onProgress: (processed, total, currentName) => {
            if (activeReqIdRef.current !== reqId || controller.signal.aborted) return;
            setLoadProgress({ processed, total, currentName });
          },
          onPartialData: (partialItems) => {
            if (activeReqIdRef.current !== reqId || controller.signal.aborted) return;
            const filtered = partialItems.filter((item) => !isEbacExpense(item));
            setRecorrentes(filtered);
          },
        });

        if (activeReqIdRef.current !== reqId || controller.signal.aborted) return;

        if (res.error && (!res.items || res.items.length === 0)) {
          setApiError(res.error);
        } else {
          const filtered = (res.items || []).filter((item) => !isEbacExpense(item));
          periodCacheRef.current.set(periodKey, filtered);
          setRecorrentes(filtered);
        }
      } catch (err: any) {
        if (activeReqIdRef.current !== reqId || controller.signal.aborted) return;
        setApiError(err?.message || 'Falha ao carregar despesas recorrentes.');
      } finally {
        if (activeReqIdRef.current === reqId && !controller.signal.aborted) {
          setLoading(false);
          setLoadProgress(null);
        }
      }
    },
    [sessionToken, appliedStartDate, appliedEndDate, condominios]
  );

  useEffect(() => {
    loadRecorrentesData(false);
  }, [loadRecorrentesData]);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  // Toggle Forma de Pagamento
  const toggleFormaPag = (id: string) => {
    setSelectedFormasPag((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const selectAllFormasPag = () => {
    setSelectedFormasPag(new Set(FORMAS_PAGAMENTO.map((f) => f.id)));
  };

  const selectNoneFormasPag = () => {
    setSelectedFormasPag(new Set());
  };

  const selectDefaultFormasPag = () => {
    setSelectedFormasPag(new Set(['0', '7']));
  };

  // Validador de data dentro do período ativo
  const isDateInSelectedRange = useCallback(
    (item: DespesaRecorrentePendente): boolean => {
      if (!appliedStartDate && !appliedEndDate) return true;

      let itemDateIso = item.dataVencimentoSugerida;
      if (!itemDateIso || !/^\d{4}-\d{2}-\d{2}$/.test(itemDateIso)) {
        const yearMonth = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`;
        const dayStr = String(item.diaVencimentoPrevisto || 10).padStart(2, '0');
        itemDateIso = `${yearMonth}-${dayStr}`;
      }

      if (datePreset === 'proximos_7') {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const future7 = new Date();
        future7.setDate(today.getDate() + 7);
        future7.setHours(23, 59, 59, 999);

        const dNow = new Date(today.getFullYear(), today.getMonth(), item.diaVencimentoPrevisto);
        if (dNow >= today && dNow <= future7) return true;

        const dNextMonth = new Date(today.getFullYear(), today.getMonth() + 1, item.diaVencimentoPrevisto);
        if (dNextMonth >= today && dNextMonth <= future7) return true;

        return false;
      }

      if (appliedStartDate && itemDateIso < appliedStartDate) return false;
      if (appliedEndDate && itemDateIso > appliedEndDate) return false;

      return true;
    },
    [appliedStartDate, appliedEndDate, datePreset]
  );

  // Toggle remoção temporária de despesa do lembrete atual
  const handleToggleExcludeExpense = (expenseId: string) => {
    setExcludedExpenseIds((prev) => {
      const next = new Set(prev);
      if (next.has(expenseId)) {
        next.delete(expenseId);
      } else {
        next.add(expenseId);
      }
      return next;
    });
  };

  const handleRestoreExpensesForCondo = (expenses: DespesaRecorrentePendente[]) => {
    setExcludedExpenseIds((prev) => {
      const next = new Set(prev);
      expenses.forEach((d) => next.delete(d.id));
      return next;
    });
  };

  // Ações da Lista Negra
  const openQuickBlockConfirm = (item: DespesaRecorrentePendente, condFullName: string) => {
    setConfirmBlockTarget({
      fornecedor: (item.fornecedor || 'Fornecedor').trim(),
      cpfCnpj: item.cpfCnpjFornecedor,
      condominioLabel: condFullName,
    });
    setConfirmBlockReason('');
  };

  const handleConfirmQuickBlock = async () => {
    if (!confirmBlockTarget || savingBlacklist) return;
    setSavingBlacklist(true);
    const res = await addWhatsappBlacklistEntry({
      fornecedorNome: confirmBlockTarget.fornecedor,
      cpfCnpj: confirmBlockTarget.cpfCnpj,
      motivo: confirmBlockReason,
      userEmail,
    });
    setSavingBlacklist(false);

    if (res.missingTable) {
      setBlacklistMissingTable(true);
      setConfirmBlockTarget(null);
      setIsBlacklistModalOpen(true);
      showToast('error', 'Crie a tabela da Lista Negra no Supabase para ativar o bloqueio.');
      return;
    }

    if (res.error || !res.item) {
      showToast('error', res.error || 'Não foi possível adicionar à Lista Negra.');
      return;
    }

    const saved = res.item;
    setBlacklist((prev) => {
      const filtered = prev.filter((r) => r.id !== saved.id && r.fornecedor_chave !== saved.fornecedor_chave);
      return [...filtered, saved].sort((a, b) =>
        a.fornecedor_nome.localeCompare(b.fornecedor_nome, 'pt-BR', { sensitivity: 'base' })
      );
    });
    setConfirmBlockTarget(null);
    setConfirmBlockReason('');
    showToast('success', `"${saved.fornecedor_nome}" foi incluído na Lista Negra global.`);
  };

  const handleManualAddBlacklist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualSupplierName.trim() || savingBlacklist) return;

    setSavingBlacklist(true);
    const res = await addWhatsappBlacklistEntry({
      fornecedorNome: manualSupplierName,
      cpfCnpj: manualSupplierDoc,
      motivo: manualReason,
      userEmail,
    });
    setSavingBlacklist(false);

    if (res.missingTable) {
      setBlacklistMissingTable(true);
      showToast('error', 'Tabela da Lista Negra ainda não criada no Supabase.');
      return;
    }

    if (res.error || !res.item) {
      showToast('error', res.error || 'Não foi possível adicionar fornecedor à Lista Negra.');
      return;
    }

    const saved = res.item;
    setBlacklist((prev) => {
      const filtered = prev.filter((r) => r.id !== saved.id && r.fornecedor_chave !== saved.fornecedor_chave);
      return [...filtered, saved].sort((a, b) =>
        a.fornecedor_nome.localeCompare(b.fornecedor_nome, 'pt-BR', { sensitivity: 'base' })
      );
    });
    setManualSupplierName('');
    setManualSupplierDoc('');
    setManualReason('');
    showToast('success', `"${saved.fornecedor_nome}" adicionado à Lista Negra.`);
  };

  const handleRemoveBlacklist = async (record: WhatsappBlacklistRecord) => {
    if (removingBlacklistId) return;
    setRemovingBlacklistId(record.id);
    const res = await removeWhatsappBlacklistEntry(record.id);
    setRemovingBlacklistId(null);

    if (!res.success) {
      showToast('error', res.error || 'Não foi possível remover da Lista Negra.');
      return;
    }

    setBlacklist((prev) => prev.filter((r) => r.id !== record.id));
    showToast('success', `"${record.fornecedor_nome}" retirado da Lista Negra.`);
  };

  // Agrupamento por condomínio (ocultando fornecedores da Lista Negra e contabilizando quantos foram filtrados)
  interface CondominioGroup {
    groupKey: string;
    condCode: string;
    condCleanName: string;
    condFullName: string;
    sortNumber: number;
    allDespesas: DespesaRecorrentePendente[];
    activeDespesas: DespesaRecorrentePendente[];
    excludedDespesas: DespesaRecorrentePendente[];
    activeFornecedores: string[];
  }

  const { groupedCondominios, blacklistedHiddenCount, visibleSupplierSuggestions } = useMemo(() => {
    const map = new Map<string, CondominioGroup>();
    let hiddenByBlacklist = 0;

    // 1. Filtrar despesas válidas no período e com formas de pagamento ativas
    const periodAndPaymentItems = recorrentes
      .filter((item) => !isEbacExpense(item))
      .filter((item) => isDateInSelectedRange(item))
      .filter((item) => {
        const formaId = String(item.ultimaFormaPagamento ?? '0');
        return selectedFormasPag.has(formaId);
      });

    // 2. Separar fornecedores bloqueados globalmente pela Lista Negra
    const validItems: DespesaRecorrentePendente[] = [];
    const suggestionMap = new Map<string, { nome: string; cpfCnpj?: string; count: number }>();

    for (const item of periodAndPaymentItems) {
      if (isSupplierBlacklisted(item.fornecedor, item.cpfCnpjFornecedor, blacklistLookup)) {
        hiddenByBlacklist += 1;
        continue;
      }
      validItems.push(item);

      const sKey = normalizeBlacklistSupplierKey(item.fornecedor);
      if (sKey) {
        const existing = suggestionMap.get(sKey);
        if (existing) {
          existing.count += 1;
          if (!existing.cpfCnpj && item.cpfCnpjFornecedor) {
            existing.cpfCnpj = item.cpfCnpjFornecedor;
          }
        } else {
          suggestionMap.set(sKey, {
            nome: (item.fornecedor || '').trim(),
            cpfCnpj: item.cpfCnpjFornecedor,
            count: 1,
          });
        }
      }
    }

    // 3. Agrupar por condomínio usando o código e nome normalizados
    validItems.forEach((item) => {
      const parsed = parseCondominioDisplay(item.condominioNome, item.idCondominio);
      const groupKey = `${parsed.code}:::${parsed.cleanName}`;

      if (!map.has(groupKey)) {
        map.set(groupKey, {
          groupKey,
          condCode: parsed.code,
          condCleanName: parsed.cleanName,
          condFullName: parsed.fullName,
          sortNumber: parsed.sortNumber,
          allDespesas: [],
          activeDespesas: [],
          excludedDespesas: [],
          activeFornecedores: [],
        });
      }

      const grp = map.get(groupKey)!;
      grp.allDespesas.push(item);

      if (excludedExpenseIds.has(item.id)) {
        grp.excludedDespesas.push(item);
      } else {
        grp.activeDespesas.push(item);
      }
    });

    // 4. Ordenar despesas internas por data e extrair fornecedores únicos ativos
    const list = Array.from(map.values()).map((grp) => {
      const sortDespesas = (a: DespesaRecorrentePendente, b: DespesaRecorrentePendente) => {
        if (a.dataVencimentoSugerida && b.dataVencimentoSugerida && a.dataVencimentoSugerida !== b.dataVencimentoSugerida) {
          return new Date(a.dataVencimentoSugerida).getTime() - new Date(b.dataVencimentoSugerida).getTime();
        }
        return a.diaVencimentoPrevisto - b.diaVencimentoPrevisto;
      };

      grp.allDespesas.sort(sortDespesas);
      grp.activeDespesas.sort(sortDespesas);
      grp.excludedDespesas.sort(sortDespesas);

      const fornSet = new Set<string>();
      grp.activeDespesas.forEach((d) => {
        const forn = (d.fornecedor || 'Fornecedor').trim();
        if (forn) fornSet.add(forn);
      });
      grp.activeFornecedores = Array.from(fornSet);

      return grp;
    });

    // 5. Ordenar rigorosamente pelo código numérico de 3 dígitos (001, 002, 003...)
    list.sort((a, b) => {
      if (a.sortNumber !== b.sortNumber) {
        return a.sortNumber - b.sortNumber;
      }
      return a.condCleanName.localeCompare(b.condCleanName, 'pt-BR');
    });

    const suggestions = Array.from(suggestionMap.values()).sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return a.nome.localeCompare(b.nome, 'pt-BR', { sensitivity: 'base' });
    });

    // 6. Filtro de busca textual
    if (searchTerm.trim()) {
      const q = searchTerm.toLowerCase().trim();
      const filteredList = list.filter(
        (grp) =>
          grp.condCode.toLowerCase().includes(q) ||
          grp.condCleanName.toLowerCase().includes(q) ||
          grp.allDespesas.some((d) => {
            const insc = getUtilityInscricao(d);
            return (
              d.fornecedor.toLowerCase().includes(q) ||
              d.descricaoConta.toLowerCase().includes(q) ||
              (insc ? insc.toLowerCase().includes(q) : false)
            );
          })
      );
      return {
        groupedCondominios: filteredList,
        blacklistedHiddenCount: hiddenByBlacklist,
        visibleSupplierSuggestions: suggestions,
      };
    }

    return {
      groupedCondominios: list,
      blacklistedHiddenCount: hiddenByBlacklist,
      visibleSupplierSuggestions: suggestions,
    };
  }, [recorrentes, isDateInSelectedRange, selectedFormasPag, excludedExpenseIds, searchTerm, blacklistLookup]);

  // Sugestões filtradas para o campo de inclusão manual no modal
  const filteredSuggestions = useMemo(() => {
    const q = normalizeBlacklistSupplierKey(manualSupplierName);
    const pool = q
      ? visibleSupplierSuggestions.filter((s) => normalizeBlacklistSupplierKey(s.nome).includes(q))
      : visibleSupplierSuggestions;
    return pool.slice(0, 8);
  }, [visibleSupplierSuggestions, manualSupplierName]);

  // Lista Negra filtrada pela busca no modal
  const filteredBlacklist = useMemo(() => {
    const q = normalizeBlacklistSupplierKey(blacklistSearch);
    const qDigits = blacklistSearch.replace(/\D/g, '');
    if (!q && !qDigits) return blacklist;

    return blacklist.filter((rec) => {
      const textMatch =
        normalizeBlacklistSupplierKey(rec.fornecedor_nome).includes(q) ||
        normalizeBlacklistSupplierKey(rec.motivo).includes(q) ||
        normalizeBlacklistSupplierKey(rec.criado_por_email || '').includes(q);
      const docMatch = qDigits.length >= 2 && String(rec.cpf_cnpj || '').includes(qDigits);
      return textMatch || docMatch;
    });
  }, [blacklist, blacklistSearch]);

  // Totalizadores gerais
  const totalCondominiosComPendencias = groupedCondominios.length;
  const totalDespesasPendentesAtivas = useMemo(() => {
    return groupedCondominios.reduce((acc, grp) => acc + grp.activeDespesas.length, 0);
  }, [groupedCondominios]);

  // Gerador da mensagem formatada
  const generateMessageText = useCallback(
    (grp: CondominioGroup): string => {
      const dataInicioBr = formatBrDate(appliedStartDate);
      const dataFimBr = formatBrDate(appliedEndDate);
      const autor = senderName.trim() || '[Nome do Remetente]';

      const fornecedoresList =
        grp.activeFornecedores.length > 0
          ? grp.activeFornecedores.map((f) => `- ${f}`).join('\n')
          : '- (Nenhuma despesa selecionada)';

      return `📌Lembrete📝:

Prezado(a), as despesas com vencimento entre os dias ${dataInicioBr} e ${dataFimBr} ainda não foram enviadas para que possamos realizar a programação de pagamentos, a saber:

(${grp.condCode}) ${grp.condCleanName}
${fornecedoresList}

Solicitamos, por gentileza, que verifique as pendências aplicáveis e as encaminhe com a maior brevidade possível.

Qualquer dúvida, estamos à disposição. 

At.te,
${autor}`;
    },
    [appliedStartDate, appliedEndDate, senderName]
  );

  const handleSendWhatsApp = (grp: CondominioGroup) => {
    const text = generateMessageText(grp);
    const encodedText = encodeURIComponent(text);
    const whatsappUrl = `https://wa.me/?text=${encodedText}`;

    if (navigator.share && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) {
      navigator
        .share({
          title: `Lembrete de Despesas - ${grp.condFullName}`,
          text: text,
        })
        .catch(() => {
          window.open(whatsappUrl, '_blank', 'noopener,noreferrer');
        });
    } else {
      window.open(whatsappUrl, '_blank', 'noopener,noreferrer');
    }
  };

  const handleCopyMessage = async (grp: CondominioGroup) => {
    try {
      const text = generateMessageText(grp);
      await navigator.clipboard.writeText(text);
      setCopiedCondKey(grp.groupKey);
      setTimeout(() => setCopiedCondKey(null), 2500);
    } catch {
      // fallback
    }
  };

  const formaPagBadgeText = useMemo(() => {
    if (selectedFormasPag.size === FORMAS_PAGAMENTO.length) {
      return 'Todas';
    }
    if (selectedFormasPag.size === 2 && selectedFormasPag.has('0') && selectedFormasPag.has('7')) {
      return 'Boletos e Débito Aut. (Padrão)';
    }
    if (selectedFormasPag.size === 0) {
      return 'Nenhuma';
    }
    return `${selectedFormasPag.size} selecionadas`;
  }, [selectedFormasPag]);

  const progressPercent = useMemo(() => {
    if (!loadProgress || loadProgress.total <= 0) return 0;
    return Math.min(100, Math.round((loadProgress.processed / loadProgress.total) * 100));
  }, [loadProgress]);

  return (
    <div className="space-y-4 animate-in fade-in duration-150">
      {/* Cabeçalho Padronizado */}
      <PageHeader
        icon={<MessageSquare className="w-4 h-4 text-[#059669]" />}
        title="Lembretes de Pendências via WhatsApp"
        badge={
          <SoftBadge variant="success" dot>
            Comunicação
          </SoftBadge>
        }
        subtitle="Envie lembretes diretos e padronizados aos síndicos com as despesas recorrentes a vencer. Use o X para remover só deste envio ou o ícone de bloqueio para incluir o fornecedor na Lista Negra global."
        actions={
          <>
            <button
              type="button"
              onClick={() => setIsBlacklistModalOpen(true)}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors border cursor-pointer inline-flex items-center gap-1.5 shadow-2xs whitespace-nowrap shrink-0 ${
                blacklist.length > 0
                  ? 'bg-rose-50/80 hover:bg-rose-100/80 text-rose-700 border-rose-200'
                  : 'bg-white hover:bg-slate-50 text-slate-700 border-slate-200'
              }`}
              title="Gerenciar Lista Negra global de fornecedores"
            >
              <Ban className="w-3.5 h-3.5 shrink-0" />
              <span>Lista Negra</span>
              <span className="tabular-nums font-bold">({blacklist.length})</span>
            </button>

            {onNavigateToRecurrent && (
              <button
                type="button"
                onClick={onNavigateToRecurrent}
                className="px-3.5 py-2 rounded-lg bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors border border-slate-200 cursor-pointer inline-flex items-center gap-1.5 shadow-2xs whitespace-nowrap shrink-0"
              >
                <span>Ver Recorrentes</span>
                <ArrowRight className="w-3.5 h-3.5 text-slate-400" />
              </button>
            )}

            <button
              type="button"
              onClick={() => loadRecorrentesData(true)}
              disabled={loading}
              className="px-3 py-2 rounded-lg bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors border border-slate-200 cursor-pointer inline-flex items-center gap-1.5 disabled:opacity-50 shadow-2xs whitespace-nowrap shrink-0"
              title="Atualizar lista de despesas da Superlógica"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Atualizar</span>
            </button>
          </>
        }
      />

      {/* Feedback rápido de inclusão/remoção da Lista Negra */}
      {toastFeedback && (
        <div
          className={`rounded-xl border px-4 py-2.5 text-xs font-medium flex items-center justify-between gap-3 ${
            toastFeedback.tone === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <span className="flex items-center gap-2">
            {toastFeedback.tone === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            )}
            <span>{toastFeedback.message}</span>
          </span>
          <button
            type="button"
            onClick={() => setToastFeedback(null)}
            className="text-current opacity-60 hover:opacity-100 cursor-pointer"
            aria-label="Fechar aviso"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* ============================================================ */}
      {/* BARRA DE FILTROS E CONFIGURAÇÃO                              */}
      {/* ============================================================ */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 shadow-2xs space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3.5 items-end">
          {/* 1. Autor da Mensagem */}
          <div className="md:col-span-4">
            <label className="block text-xs font-semibold text-slate-700 mb-1.5 flex items-center gap-1.5">
              <User className="w-3.5 h-3.5 text-slate-400" />
              <span>Autor da Mensagem (Assinatura)</span>
            </label>
            <div className="relative">
              <input
                type="text"
                value={senderName}
                onChange={(e) => handleSenderNameChange(e.target.value)}
                placeholder="Ex: Seu nome / Setor Financeiro"
                className="w-full text-xs font-medium text-slate-800 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 focus:bg-white focus:outline-none placeholder:text-slate-400 transition-colors"
              />
            </div>
            <p className="text-[11px] text-slate-400 mt-1">
              Salvo automaticamente no navegador para os próximos acessos.
            </p>
          </div>

          {/* 2. Filtro de Período de Vencimento */}
          <div className="md:col-span-5">
            <label className="block text-xs font-semibold text-slate-700 mb-1.5 flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5 text-emerald-600" />
              <span>Período de Vencimento</span>
            </label>
            <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-1 rounded-xl border border-slate-200">
              <button
                type="button"
                onClick={() => applyDatePreset('proximos_7')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer whitespace-nowrap shrink-0 ${
                  datePreset === 'proximos_7'
                    ? 'bg-white text-emerald-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Próximos 7 dias
              </button>

              <button
                type="button"
                onClick={() => applyDatePreset('mes_atual')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer whitespace-nowrap shrink-0 ${
                  datePreset === 'mes_atual'
                    ? 'bg-white text-emerald-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Mês Atual
              </button>

              <button
                type="button"
                onClick={() => applyDatePreset('custom')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer whitespace-nowrap shrink-0 ${
                  datePreset === 'custom'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Personalizado
              </button>
            </div>
          </div>

          {/* 3. Busca por Condomínio ou Fornecedor */}
          <div className="md:col-span-3">
            <label className="block text-xs font-semibold text-slate-700 mb-1.5 flex items-center gap-1.5">
              <Search className="w-3.5 h-3.5 text-slate-400" />
              <span>Filtrar Lista</span>
            </label>
            <div className="relative">
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Código, condomínio ou fornecedor..."
                className="w-full text-xs font-medium text-slate-800 bg-slate-50 border border-slate-200 rounded-lg pl-3 pr-8 py-2 focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 focus:bg-white focus:outline-none"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => setSearchTerm('')}
                  className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-600 cursor-pointer"
                  aria-label="Limpar busca"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Intervalo Personalizado */}
        {datePreset === 'custom' && (
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl flex flex-wrap items-center gap-3 animate-in fade-in duration-150">
            <span className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5 text-slate-500" />
              <span>Intervalo Personalizado:</span>
            </span>
            <div className="flex items-center gap-2 flex-wrap">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-medium text-slate-600">De:</span>
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  onFocus={() => setIsStartDateFocused(true)}
                  onBlur={() => setIsStartDateFocused(false)}
                  className="text-xs font-medium bg-white border border-slate-300 rounded-lg px-2.5 py-1 text-slate-800 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 focus:outline-none tabular-nums"
                />
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-medium text-slate-600">Até:</span>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  onFocus={() => setIsEndDateFocused(true)}
                  onBlur={() => setIsEndDateFocused(false)}
                  className="text-xs font-medium bg-white border border-slate-300 rounded-lg px-2.5 py-1 text-slate-800 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 focus:outline-none tabular-nums"
                />
              </div>

              <button
                type="button"
                onClick={handleApplyCustomDateNow}
                className="px-3 py-1 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-semibold transition-colors cursor-pointer"
                title="Pesquisar agora sem aguardar o intervalo de 3s"
              >
                Pesquisar
              </button>
            </div>
          </div>
        )}

        {/* Forma de Pagamento + Resumo + Contador da Lista Negra */}
        <div className="pt-2.5 border-t border-slate-100 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* Multi-select Forma de Pagamento */}
          <div className="relative">
            <label className="block text-[11px] font-semibold text-slate-500 mb-1 flex items-center gap-1">
              <CreditCard className="w-3 h-3 text-emerald-600" />
              <span>Formas de Pagamento</span>
            </label>
            <button
              type="button"
              onClick={() => setIsFormaPagDropdownOpen(!isFormaPagDropdownOpen)}
              className="flex items-center justify-between gap-2 px-3 py-1.5 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg text-xs font-semibold text-slate-800 transition-colors cursor-pointer whitespace-nowrap"
            >
              <span>{formaPagBadgeText}</span>
              {isFormaPagDropdownOpen ? (
                <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
              )}
            </button>

            {isFormaPagDropdownOpen && (
              <div className="absolute left-0 top-full mt-1.5 w-64 bg-white border border-slate-200 rounded-xl shadow-xl p-2.5 z-40 animate-in fade-in zoom-in-95 duration-100 space-y-2">
                <div className="flex items-center justify-between px-1 pb-1.5 border-b border-slate-100">
                  <span className="text-[11px] font-semibold text-slate-500">Filtrar Formas</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={selectDefaultFormasPag}
                      className="text-[11px] font-semibold text-emerald-700 hover:text-emerald-900 cursor-pointer"
                    >
                      Padrão
                    </button>
                    <button
                      type="button"
                      onClick={selectAllFormasPag}
                      className="text-[11px] font-semibold text-blue-600 hover:text-blue-800 cursor-pointer"
                    >
                      Todas
                    </button>
                    <button
                      type="button"
                      onClick={selectNoneFormasPag}
                      className="text-[11px] font-semibold text-rose-600 hover:text-rose-800 cursor-pointer"
                    >
                      Limpar
                    </button>
                  </div>
                </div>

                <div className="max-h-56 overflow-y-auto space-y-0.5 pr-1">
                  {FORMAS_PAGAMENTO.map((f) => {
                    const isChecked = selectedFormasPag.has(f.id);
                    return (
                      <label
                        key={f.id}
                        className={`flex items-center gap-2 px-2 py-1.5 rounded-lg text-xs cursor-pointer transition-colors ${
                          isChecked ? 'bg-emerald-50/60 font-semibold text-emerald-950' : 'text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleFormaPag(f.id)}
                          className="w-3.5 h-3.5 rounded text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                        />
                        <span className="truncate">{f.nome}</span>
                      </label>
                    );
                  })}
                </div>

                <div className="pt-1.5 border-t border-slate-100 text-right">
                  <button
                    type="button"
                    onClick={() => setIsFormaPagDropdownOpen(false)}
                    className="w-full py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold transition-colors cursor-pointer"
                  >
                    Concluído
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Período na mensagem (metadado limpo) */}
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 tabular-nums">
            <span className="text-slate-500">Período na mensagem:</span>
            <span className="font-semibold text-slate-900">
              {formatBrDate(appliedStartDate)} até {formatBrDate(appliedEndDate)}
            </span>
          </div>

          {/* Resumo + Indicador da Lista Negra */}
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500 tabular-nums">
            <span>
              <strong className="text-slate-900">{totalCondominiosComPendencias}</strong>{' '}
              {totalCondominiosComPendencias === 1 ? 'condomínio' : 'condomínios'}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              <strong className="text-slate-900">{totalDespesasPendentesAtivas}</strong>{' '}
              {totalDespesasPendentesAtivas === 1 ? 'pendência ativa' : 'pendências ativas'}
            </span>
            {blacklistedHiddenCount > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => setIsBlacklistModalOpen(true)}
                  className="inline-flex items-center gap-1 font-semibold text-rose-700 hover:text-rose-800 hover:underline cursor-pointer"
                  title="Abrir gerenciador da Lista Negra"
                >
                  <Ban className="w-3 h-3 shrink-0" />
                  <span>
                    {blacklistedHiddenCount}{' '}
                    {blacklistedHiddenCount === 1
                      ? 'ocorrência ocultada pela Lista Negra'
                      : 'ocorrências ocultadas pela Lista Negra'}
                  </span>
                </button>
              </>
            )}
          </div>
        </div>

        <div className="bg-slate-50 border border-slate-200/80 rounded-lg px-3 py-2 text-[11px] text-slate-600 flex items-center gap-2">
          <Info className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          <span>
            Clique no nome ou no <strong>X</strong> para retirar a despesa apenas deste envio, ou no ícone{' '}
            <strong className="text-rose-700">Bloquear</strong> ao lado do X para enviar o fornecedor à Lista Negra global.
          </span>
        </div>
      </div>

      {/* ============================================================ */}
      {/* BARRA DE PROGRESSO INLINE (STREAMING PROGRESSIVO)            */}
      {/* ============================================================ */}
      {loading && (
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 shadow-2xs space-y-2">
          <div className="flex items-center justify-between text-xs gap-3">
            <span className="font-semibold text-slate-800 inline-flex items-center gap-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-600 shrink-0" />
              <span className="tabular-nums">
                {loadProgress && loadProgress.total > 0
                  ? `Consultando ${loadProgress.processed} de ${loadProgress.total} condomínios (${progressPercent}%)...`
                  : 'Carregando despesas recorrentes da Superlógica...'}
              </span>
            </span>
            {loadProgress?.currentName && (
              <span className="text-slate-500 truncate max-w-[260px]">
                {loadProgress.currentName}
              </span>
            )}
          </div>
          {loadProgress && loadProgress.total > 0 && (
            <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
              <div
                className="h-full bg-emerald-600 transition-all duration-150"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
          )}
        </div>
      )}

      {/* ============================================================ */}
      {/* LISTA DE CARTÕES POR CONDOMÍNIO                              */}
      {/* ============================================================ */}
      {loading && recorrentes.length === 0 ? (
        <div className="space-y-3">
          {Array.from({ length: 4 }).map((_, idx) => (
            <div
              key={idx}
              className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 animate-pulse"
            >
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-5 bg-slate-200 rounded" />
                <div className="h-4 bg-slate-200 rounded w-1/3" />
                <div className="h-4 bg-slate-100 rounded w-24 ml-auto" />
              </div>
              <div className="flex flex-wrap gap-2">
                <div className="h-7 bg-slate-100 rounded-lg w-40" />
                <div className="h-7 bg-slate-100 rounded-lg w-32" />
                <div className="h-7 bg-slate-100 rounded-lg w-44" />
              </div>
            </div>
          ))}
        </div>
      ) : apiError ? (
        <div className="bg-white border border-rose-200 rounded-xl shadow-2xs">
          <EmptyState
            tone="danger"
            icon={<AlertCircle className="w-5 h-5" />}
            title="Erro ao carregar despesas"
            description={apiError}
            actions={
              <button
                type="button"
                onClick={() => loadRecorrentesData(true)}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold rounded-lg cursor-pointer transition-colors"
              >
                Tentar Novamente
              </button>
            }
          />
        </div>
      ) : !loading && groupedCondominios.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl shadow-2xs">
          <EmptyState
            tone="success"
            icon={<CheckCircle2 className="w-5 h-5" />}
            title="Nenhuma pendência encontrada para o período"
            description={
              <>
                Não há despesas recorrentes pendentes de recebimento entre{' '}
                <strong className="text-slate-700">{formatBrDate(appliedStartDate)}</strong> e{' '}
                <strong className="text-slate-700">{formatBrDate(appliedEndDate)}</strong> com as formas de pagamento selecionadas
                {blacklistedHiddenCount > 0 ? ` (${blacklistedHiddenCount} ocultada(s) pela Lista Negra)` : ''}.
              </>
            }
          />
        </div>
      ) : (
        <div className="space-y-3">
          {groupedCondominios.map((grp) => {
            const isCopied = copiedCondKey === grp.groupKey;
            const hasActiveExpenses = grp.activeDespesas.length > 0;
            const hasExcludedExpenses = grp.excludedDespesas.length > 0;

            return (
              <div
                key={grp.groupKey}
                className="relative overflow-hidden bg-white border border-slate-200 rounded-xl pl-5 pr-4 py-4 sm:pl-6 sm:pr-5 sm:py-5 shadow-2xs hover:border-slate-300 transition-colors"
              >
                <StatusSidebar status={hasActiveExpenses ? 'liquidada' : 'a_vencer'} />
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  {/* Informações do Condomínio */}
                  <div className="space-y-2.5 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <SoftBadge variant="success" shape="rounded" className="font-semibold tabular-nums">
                        {grp.condCode}
                      </SoftBadge>
                      <h3 className="text-sm sm:text-[15px] font-semibold text-slate-900 truncate">
                        {grp.condCleanName}
                      </h3>
                      <span className="text-xs text-slate-500 tabular-nums">
                        · {grp.activeDespesas.length} de {grp.allDespesas.length} pendências ativas
                      </span>
                    </div>

                    {/* Lista Interativa de Despesas (X = remover temporário | Ban = Lista Negra global) */}
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="text-[11px] font-medium text-slate-500 shrink-0 mr-0.5">
                          Despesas no Lembrete:
                        </span>
                        {grp.activeDespesas.length === 0 ? (
                          <span className="text-xs italic text-rose-600 font-medium">
                            Todas as despesas foram removidas deste envio.
                          </span>
                        ) : (
                          grp.activeDespesas.map((item) => {
                            const inscricao = getUtilityInscricao(item);
                            return (
                              <div
                                key={item.id}
                                className="inline-flex items-center rounded-lg bg-emerald-50 border border-emerald-200 overflow-hidden"
                              >
                                <button
                                  type="button"
                                  onClick={() => handleToggleExcludeExpense(item.id)}
                                  className="group inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 text-xs font-semibold text-emerald-900 hover:bg-amber-50 hover:text-amber-900 transition-colors cursor-pointer"
                                  title={
                                    inscricao
                                      ? `Retirar "${item.fornecedor}" (Inscrição ${inscricao}) apenas deste envio`
                                      : `Retirar "${item.fornecedor}" apenas deste envio`
                                  }
                                >
                                  <span>{item.fornecedor}</span>
                                  {inscricao && (
                                    <span className="text-[10px] font-mono font-medium text-emerald-700/80 group-hover:text-amber-700/90 tabular-nums">
                                      · Insc. {inscricao}
                                    </span>
                                  )}
                                  <span className="text-[10px] text-emerald-700 group-hover:text-amber-700 font-bold tabular-nums">
                                    (Dia {String(item.diaVencimentoPrevisto).padStart(2, '0')})
                                  </span>
                                  <X className="w-3 h-3 text-emerald-600 group-hover:text-amber-700 shrink-0 ml-0.5" />
                                </button>

                                <button
                                  type="button"
                                  onClick={() => openQuickBlockConfirm(item, grp.condFullName)}
                                  className="px-1.5 py-1 self-stretch inline-flex items-center justify-center border-l border-emerald-200/90 text-slate-400 hover:bg-rose-600 hover:text-white hover:border-rose-600 transition-colors cursor-pointer"
                                  title={`Enviar "${item.fornecedor}" para a Lista Negra global`}
                                  aria-label={`Bloquear ${item.fornecedor} na Lista Negra global`}
                                >
                                  <Ban className="w-3 h-3" />
                                </button>
                              </div>
                            );
                          })
                        )}
                      </div>

                      {/* Seção de Removidas Temporariamente */}
                      {hasExcludedExpenses && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-1 text-xs">
                          <span className="text-[11px] font-medium text-rose-600 shrink-0">
                            Removidas deste envio:
                          </span>
                          {grp.excludedDespesas.map((item) => {
                            const inscricao = getUtilityInscricao(item);
                            return (
                              <div
                                key={item.id}
                                className="inline-flex items-center rounded-lg bg-slate-100 border border-slate-200 overflow-hidden"
                              >
                                <button
                                  type="button"
                                  onClick={() => handleToggleExcludeExpense(item.id)}
                                  className="inline-flex items-center gap-1 pl-2 pr-1.5 py-0.5 text-xs font-medium text-slate-500 hover:bg-emerald-50 hover:text-emerald-800 transition-colors line-through hover:no-underline cursor-pointer"
                                  title={
                                    inscricao
                                      ? `Readicionar "${item.fornecedor}" (Inscrição ${inscricao}) neste lembrete`
                                      : `Readicionar "${item.fornecedor}" neste lembrete`
                                  }
                                >
                                  <span>{item.fornecedor}</span>
                                  {inscricao && (
                                    <span className="text-[10px] font-mono text-slate-400 tabular-nums">
                                      · Insc. {inscricao}
                                    </span>
                                  )}
                                  <span className="text-[10px] text-slate-400 tabular-nums">
                                    (Dia {String(item.diaVencimentoPrevisto).padStart(2, '0')})
                                  </span>
                                  <span className="text-emerald-600 text-[10px] font-bold no-underline ml-1">
                                    + Incluir
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openQuickBlockConfirm(item, grp.condFullName)}
                                  className="px-1.5 py-0.5 self-stretch inline-flex items-center justify-center border-l border-slate-200 text-slate-400 hover:bg-rose-600 hover:text-white transition-colors cursor-pointer"
                                  title={`Enviar "${item.fornecedor}" para a Lista Negra global`}
                                  aria-label={`Bloquear ${item.fornecedor} na Lista Negra global`}
                                >
                                  <Ban className="w-3 h-3" />
                                </button>
                              </div>
                            );
                          })}

                          <button
                            type="button"
                            onClick={() => handleRestoreExpensesForCondo(grp.allDespesas)}
                            className="text-[11px] font-semibold text-emerald-700 hover:text-emerald-800 underline ml-2 cursor-pointer"
                          >
                            Restaurar todas
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Ações de Envio */}
                  <div className="flex items-center gap-2.5 shrink-0 self-stretch sm:self-auto justify-end border-t sm:border-t-0 pt-3 sm:pt-0 border-slate-100">
                    <button
                      type="button"
                      onClick={() => handleCopyMessage(grp)}
                      className="px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                      title="Copiar texto formatado da mensagem para a área de transferência"
                    >
                      {isCopied ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                          <span className="text-emerald-700">Copiado!</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5 text-slate-500" />
                          <span>Copiar</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => handleSendWhatsApp(grp)}
                      disabled={!hasActiveExpenses}
                      className="flex-1 sm:flex-initial px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 disabled:bg-slate-300 disabled:cursor-not-allowed text-white text-xs font-semibold transition-colors shadow-xs flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
                      title={
                        hasActiveExpenses
                          ? 'Abrir WhatsApp com mensagem preenchida'
                          : 'Selecione ao menos uma despesa para enviar'
                      }
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>Enviar via WhatsApp</span>
                    </button>
                  </div>
                </div>

                {/* Pré-visualização da mensagem */}
                <details className="mt-3 pt-3 border-t border-slate-100 text-xs group">
                  <summary className="font-semibold text-emerald-700 cursor-pointer hover:text-emerald-800 select-none flex items-center gap-1">
                    <span>Pré-visualizar mensagem formatada</span>
                    <ChevronRight className="w-3.5 h-3.5 transition-transform group-open:rotate-90" />
                  </summary>
                  <div className="mt-2.5 p-3.5 bg-slate-50 rounded-lg border border-slate-200 font-mono text-[11px] leading-relaxed text-slate-800 whitespace-pre-wrap">
                    {generateMessageText(grp)}
                  </div>
                </details>
              </div>
            );
          })}
        </div>
      )}

      {/* ============================================================ */}
      {/* MODAL 1: CONFIRMAÇÃO RÁPIDA DE BLOQUEIO PELO CARTÃO          */}
      {/* ============================================================ */}
      {confirmBlockTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-slate-950/50 backdrop-blur-2xs"
            onClick={() => !savingBlacklist && setConfirmBlockTarget(null)}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="quick-block-title"
            className="relative z-10 w-full max-w-md bg-white rounded-xl shadow-2xl border border-slate-200 overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-100 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2
                  id="quick-block-title"
                  className="text-sm font-bold text-slate-900 flex items-center gap-2"
                >
                  <Ban className="w-4 h-4 text-rose-600 shrink-0" />
                  <span>Incluir na Lista Negra global</span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Este fornecedor será ocultado automaticamente em todos os condomínios.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setConfirmBlockTarget(null)}
                disabled={savingBlacklist}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer disabled:opacity-40"
                aria-label="Fechar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 space-y-1">
                <div className="text-xs font-semibold text-slate-900">
                  {confirmBlockTarget.fornecedor}
                </div>
                <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
                  {confirmBlockTarget.cpfCnpj && (
                    <span className="font-mono">{formatBlacklistDoc(confirmBlockTarget.cpfCnpj)}</span>
                  )}
                  {confirmBlockTarget.cpfCnpj && <span aria-hidden="true">·</span>}
                  <span>Origem: {confirmBlockTarget.condominioLabel}</span>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Motivo / Observação (opcional)
                </label>
                <input
                  type="text"
                  value={confirmBlockReason}
                  onChange={(e) => setConfirmBlockReason(e.target.value)}
                  placeholder="Ex: Boleto obtido direto no portal / Não cobrar síndico"
                  className="w-full text-xs text-slate-800 bg-white border border-slate-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 focus:outline-none"
                />
              </div>
            </div>

            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmBlockTarget(null)}
                disabled={savingBlacklist}
                className="px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirmQuickBlock}
                disabled={savingBlacklist}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {savingBlacklist ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Ban className="w-3.5 h-3.5" />
                )}
                <span>Adicionar à Lista Negra</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ============================================================ */}
      {/* MODAL 2: GERENCIADOR COMPLETO DA LISTA NEGRA GLOBAL          */}
      {/* ============================================================ */}
      {isBlacklistModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-slate-950/55 backdrop-blur-2xs"
            onClick={() => setIsBlacklistModalOpen(false)}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="blacklist-manager-title"
            className="relative z-10 w-full max-w-2xl bg-white rounded-xl shadow-2xl border border-slate-200 flex flex-col max-h-[88vh] overflow-hidden"
          >
            {/* Cabeçalho */}
            <div className="px-5 py-4 border-b border-slate-100 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2
                  id="blacklist-manager-title"
                  className="text-base font-bold text-slate-900 flex items-center gap-2"
                >
                  <Ban className="w-4 h-4 text-rose-600 shrink-0" />
                  <span>Lista Negra Global de Fornecedores</span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Fornecedores cadastrados aqui são ocultados automaticamente de todos os cartões de lembretes via WhatsApp.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsBlacklistModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                aria-label="Fechar gerenciador"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Conteúdo */}
            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {/* Aviso caso tabela ainda não tenha sido criada no Supabase */}
              {blacklistMissingTable && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900 space-y-1">
                  <p className="font-semibold flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>Tabela ainda não configurada no Supabase</span>
                  </p>
                  <p className="text-[11px] leading-relaxed">
                    Execute o script SQL de criação da tabela{' '}
                    <code className="font-mono bg-amber-100/80 px-1 py-0.5 rounded">
                      public.whatsapp_fornecedores_bloqueados
                    </code>{' '}
                    no SQL Editor do Supabase e clique em atualizar para ativar a Lista Negra compartilhada.
                  </p>
                </div>
              )}

              {blacklistError && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
                  {blacklistError}
                </div>
              )}

              {/* Formulário de Inclusão Manual */}
              <form
                onSubmit={handleManualAddBlacklist}
                className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 space-y-3"
              >
                <div className="text-xs font-semibold text-slate-800">
                  Incluir fornecedor manualmente
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                  <div className="sm:col-span-6">
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Nome do fornecedor *
                    </label>
                    <input
                      type="text"
                      value={manualSupplierName}
                      onChange={(e) => setManualSupplierName(e.target.value)}
                      placeholder="Ex: Neoenergia Brasília / CAESB"
                      required
                      className="w-full text-xs text-slate-800 bg-white border border-slate-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 focus:outline-none"
                    />
                  </div>

                  <div className="sm:col-span-6">
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      CPF / CNPJ (opcional)
                    </label>
                    <input
                      type="text"
                      value={manualSupplierDoc}
                      onChange={(e) => setManualSupplierDoc(e.target.value)}
                      placeholder="Somente números ou formatado"
                      className="w-full text-xs text-slate-800 bg-white border border-slate-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 focus:outline-none font-mono"
                    />
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-2.5">
                  <div className="flex-1">
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Motivo / Observação (opcional)
                    </label>
                    <input
                      type="text"
                      value={manualReason}
                      onChange={(e) => setManualReason(e.target.value)}
                      placeholder="Ex: Concessionária com consulta automática"
                      className="w-full text-xs text-slate-800 bg-white border border-slate-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 focus:outline-none"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={savingBlacklist || !manualSupplierName.trim()}
                    className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:bg-slate-300 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:cursor-not-allowed whitespace-nowrap shrink-0"
                  >
                    {savingBlacklist ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Plus className="w-3.5 h-3.5" />
                    )}
                    <span>Incluir na Lista</span>
                  </button>
                </div>

                {/* Sugestões rápidas vindas da tela atual */}
                {filteredSuggestions.length > 0 && (
                  <div className="pt-1.5 space-y-1.5">
                    <div className="text-[11px] text-slate-500">
                      Sugestões dos lembretes carregados (clique para preencher):
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {filteredSuggestions.map((s) => (
                        <button
                          key={s.nome}
                          type="button"
                          onClick={() => {
                            setManualSupplierName(s.nome);
                            if (s.cpfCnpj) setManualSupplierDoc(formatBlacklistDoc(s.cpfCnpj));
                          }}
                          className="px-2 py-1 rounded-md border border-slate-200 bg-white hover:border-rose-300 hover:bg-rose-50/60 text-[11px] font-medium text-slate-700 transition-colors cursor-pointer"
                        >
                          {s.nome}{' '}
                          <span className="text-slate-400 tabular-nums">({s.count})</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </form>

              {/* Busca + Listagem dos Bloqueados */}
              <div className="space-y-2.5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-slate-800 tabular-nums">
                    Fornecedores bloqueados ({blacklist.length})
                  </div>
                  <div className="relative w-full sm:w-64">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                    <input
                      type="text"
                      value={blacklistSearch}
                      onChange={(e) => setBlacklistSearch(e.target.value)}
                      placeholder="Buscar na Lista Negra..."
                      className="w-full text-xs text-slate-800 bg-slate-50 border border-slate-200 rounded-lg pl-8 pr-7 py-1.5 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 focus:bg-white focus:outline-none"
                    />
                    {blacklistSearch && (
                      <button
                        type="button"
                        onClick={() => setBlacklistSearch('')}
                        className="absolute right-2 top-2 text-slate-400 hover:text-slate-600 cursor-pointer"
                        aria-label="Limpar busca"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="border border-slate-200 rounded-xl overflow-hidden">
                  {blacklistLoading ? (
                    <div className="p-6 text-center text-xs text-slate-500 inline-flex items-center justify-center gap-2 w-full">
                      <Loader2 className="w-4 h-4 animate-spin text-slate-400" />
                      <span>Carregando Lista Negra...</span>
                    </div>
                  ) : filteredBlacklist.length === 0 ? (
                    <div className="p-6 text-center space-y-1">
                      <p className="text-xs font-semibold text-slate-700">
                        {blacklist.length === 0
                          ? 'Nenhum fornecedor na Lista Negra'
                          : 'Nenhum resultado para a busca'}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {blacklist.length === 0
                          ? 'Adicione fornecedores acima ou clique no ícone de bloqueio nos cartões de lembrete.'
                          : 'Tente buscar por outro nome ou documento.'}
                      </p>
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
                      {filteredBlacklist.map((rec) => {
                        const isRemoving = removingBlacklistId === rec.id;
                        return (
                          <div
                            key={rec.id}
                            className="px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-slate-50/70 transition-colors"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-semibold text-slate-900 truncate">
                                {rec.fornecedor_nome}
                              </div>
                              <div className="mt-0.5 text-[11px] text-slate-500 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 tabular-nums">
                                {rec.cpf_cnpj && (
                                  <span className="font-mono text-slate-600">
                                    {formatBlacklistDoc(rec.cpf_cnpj)}
                                  </span>
                                )}
                                {rec.motivo && (
                                  <>
                                    {rec.cpf_cnpj && <span aria-hidden="true">·</span>}
                                    <span className="text-slate-600">{rec.motivo}</span>
                                  </>
                                )}
                                {rec.criado_por_email && (
                                  <>
                                    {(rec.cpf_cnpj || rec.motivo) && <span aria-hidden="true">·</span>}
                                    <span>{rec.criado_por_email}</span>
                                  </>
                                )}
                                {rec.created_at && (
                                  <>
                                    {(rec.cpf_cnpj || rec.motivo || rec.criado_por_email) && (
                                      <span aria-hidden="true">·</span>
                                    )}
                                    <span>{formatShortTimestamp(rec.created_at)}</span>
                                  </>
                                )}
                              </div>
                            </div>

                            <button
                              type="button"
                              onClick={() => handleRemoveBlacklist(rec)}
                              disabled={isRemoving}
                              className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:border-rose-200 hover:bg-rose-50 text-slate-600 hover:text-rose-700 text-[11px] font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                              title="Retirar fornecedor da Lista Negra"
                            >
                              {isRemoving ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Trash2 className="w-3 h-3" />
                              )}
                              <span>Retirar</span>
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Rodapé */}
            <div className="px-5 py-3 bg-slate-50 border-t border-slate-100 flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={loadBlacklist}
                disabled={blacklistLoading}
                className="text-xs font-semibold text-slate-600 hover:text-slate-900 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${blacklistLoading ? 'animate-spin' : ''}`} />
                <span>Sincronizar lista</span>
              </button>

              <button
                type="button"
                onClick={() => setIsBlacklistModalOpen(false)}
                className="px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
