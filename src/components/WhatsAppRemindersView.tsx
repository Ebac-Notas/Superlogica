import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  MessageSquare,
  Send,
  Building2,
  Calendar,
  User,
  Share2,
  CheckCircle2,
  Copy,
  Check,
  Search,
  RefreshCw,
  ChevronRight,
  AlertCircle,
  ArrowRight,
  X,
  RotateCcw,
  Eye,
  Info,
  CreditCard,
  ChevronDown,
  ChevronUp
} from 'lucide-react';
import {
  CondominioItem,
  ContaAnalitica,
  DespesaItem,
  DespesaRecorrentePendente,
  FORMAS_PAGAMENTO,
  getFormaPagamentoNome
} from '../types';
import { fetchDespesasRecorrentesNaoLancadas } from '../lib/superlogica';
import {
  PageHeader,
  SoftBadge,
  StatusSidebar,
  EmptyState,
} from './ui/DesignSystem';

interface WhatsAppRemindersViewProps {
  sessionToken: string;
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

/**
 * Extrai o código numérico de 3 ou mais dígitos que antecede o nome do condomínio.
 * Exemplo: "001 - Condomínio Alpha" -> { code: "001", cleanName: "Condomínio Alpha", sortNumber: 1 }
 *          "123 - Edifício Beta"   -> { code: "123", cleanName: "Edifício Beta", sortNumber: 123 }
 */
export function parseCondominioDisplay(rawName: string, rawId: string): {
  code: string;
  cleanName: string;
  fullName: string;
  sortNumber: number;
} {
  const nameStr = (rawName || '').trim();

  // Procura padrão de 3 dígitos no início do nome: ex: "001 - ...", "001 – ...", "001 ...", "(001) ..."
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

  // Se o próprio ID for numérico, formata com pelo menos 3 dígitos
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

  // Rastreador de foco dos inputs do calendário para aguardar seleção
  const [isStartDateFocused, setIsStartDateFocused] = useState<boolean>(false);
  const [isEndDateFocused, setIsEndDateFocused] = useState<boolean>(false);

  // 3. Filtro de Formas de Pagamento (Padrão: Boletos ['0'] e Débito Automático ['7'])
  const [selectedFormasPag, setSelectedFormasPag] = useState<Set<string>>(() => {
    return new Set(['0', '7']); // 0 = Boleto, 7 = Débito automático
  });
  const [isFormaPagDropdownOpen, setIsFormaPagDropdownOpen] = useState<boolean>(false);

  // 4. Despesas removidas/excluídas do envio (IDs de despesas desmarcadas pelo usuário)
  const [excludedExpenseIds, setExcludedExpenseIds] = useState<Set<string>>(new Set());

  // 5. Busca textual
  const [searchTerm, setSearchTerm] = useState<string>('');

  // 6. Carregamento de dados da API Superlógica
  const [recorrentes, setRecorrentes] = useState<DespesaRecorrentePendente[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [apiError, setApiError] = useState<string | null>(null);

  // 7. Feedback de cópia
  const [copiedCondKey, setCopiedCondKey] = useState<string | null>(null);

  // Mapa de Contas Analíticas
  const contasMap = useMemo(() => {
    const map = new Map<string, ContaAnalitica>();
    (contas || []).forEach((c) => {
      map.set(c.codigo, c);
      map.set(c.id, c);
    });
    return map;
  }, [contas]);

  // Aplicar Preset de Data de forma limpa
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

  // Debounce de 3 segundos para intervalo personalizado de datas
  // Espera os inputs saírem de foco (ou usuário selecionar a data) antes de disparar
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

  // Ação manual de aplicar período imediatamente sem aguardar debounce
  const handleApplyCustomDateNow = () => {
    setAppliedStartDate(startDate);
    setAppliedEndDate(endDate);
  };

  // Busca dados oficiais de todos os condomínios
  const loadRecorrentesData = useCallback(async () => {
    if (!sessionToken) return;
    setLoading(true);
    setApiError(null);

    try {
      const res = await fetchDespesasRecorrentesNaoLancadas(sessionToken, {
        idCondominio: 'todos',
        dtInicio: appliedStartDate,
        dtFim: appliedEndDate,
        condominiosList: condominios,
        contasMap,
        pastDespesas: despesas,
      });

      if (res.error && (!res.items || res.items.length === 0)) {
        setApiError(res.error);
      } else {
        const filtered = (res.items || []).filter((item) => !isEbacExpense(item));
        setRecorrentes(filtered);
      }
    } catch (err: any) {
      setApiError(err?.message || 'Falha ao carregar despesas recorrentes.');
    } finally {
      setLoading(false);
    }
  }, [sessionToken, appliedStartDate, appliedEndDate, condominios, contasMap, despesas]);

  useEffect(() => {
    loadRecorrentesData();
  }, [loadRecorrentesData]);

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
  const isDateInSelectedRange = useCallback((item: DespesaRecorrentePendente): boolean => {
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
  }, [appliedStartDate, appliedEndDate, datePreset]);

  // Toggle remoção/inclusão de despesa do lembrete de WhatsApp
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

  // Restaurar todas as despesas excluídas de um condomínio
  const handleRestoreExpensesForCondo = (expenses: DespesaRecorrentePendente[]) => {
    setExcludedExpenseIds((prev) => {
      const next = new Set(prev);
      expenses.forEach((d) => next.delete(d.id));
      return next;
    });
  };

  // Agrupamento por condomínio (apenas condomínios com pendências no período e forma de pagamento selecionada)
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

  const groupedCondominios = useMemo(() => {
    const map = new Map<string, CondominioGroup>();

    // 1. Filtrar despesas válidas no período e com formas de pagamento ativas
    const validItems = recorrentes
      .filter((item) => !isEbacExpense(item))
      .filter((item) => isDateInSelectedRange(item))
      .filter((item) => {
        const formaId = String(item.ultimaFormaPagamento ?? '0');
        return selectedFormasPag.has(formaId);
      });

    // 2. Agrupar por condomínio usando o código e nome normalizados (sem IDs internos de banco)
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

    // 3. Ordenar as despesas internas por data e extrair fornecedores únicos ativos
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

    // 4. Ordenar rigorosamente pelo código numérico de 3 dígitos (001, 002, 003...)
    list.sort((a, b) => {
      if (a.sortNumber !== b.sortNumber) {
        return a.sortNumber - b.sortNumber;
      }
      return a.condCleanName.localeCompare(b.condCleanName, 'pt-BR');
    });

    // 5. Filtro de busca textual
    if (searchTerm.trim()) {
      const q = searchTerm.toLowerCase().trim();
      return list.filter(
        (grp) =>
          grp.condCode.toLowerCase().includes(q) ||
          grp.condCleanName.toLowerCase().includes(q) ||
          grp.allDespesas.some((d) => d.fornecedor.toLowerCase().includes(q) || d.descricaoConta.toLowerCase().includes(q))
      );
    }

    return list;
  }, [recorrentes, isDateInSelectedRange, selectedFormasPag, excludedExpenseIds, searchTerm]);

  // Totalizadores gerais
  const totalCondominiosComPendencias = groupedCondominios.length;
  const totalDespesasPendentesAtivas = useMemo(() => {
    return groupedCondominios.reduce((acc, grp) => acc + grp.activeDespesas.length, 0);
  }, [groupedCondominios]);

  // Gerador da mensagem formatada no modelo exato solicitado
  const generateMessageText = useCallback(
    (grp: CondominioGroup): string => {
      const dataInicioBr = formatBrDate(appliedStartDate);
      const dataFimBr = formatBrDate(appliedEndDate);
      const autor = senderName.trim() || '[Nome do Remetente]';

      // Lista formatada de fornecedores das despesas ativas selecionadas
      const fornecedoresList = grp.activeFornecedores.length > 0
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

  // Ação de Enviar via WhatsApp (suporte a Web, App e navigator.share)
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

  // Copiar mensagem para área de transferência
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

  // Badge count de formas de pagamento ativas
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

  return (
    <div className="space-y-4 animate-in fade-in duration-150">
      {/* Cabeçalho Padronizado (sem banner verde sólido) */}
      <PageHeader
        icon={<MessageSquare className="w-4 h-4 text-[#059669]" />}
        title="Lembretes de Pendências via WhatsApp"
        badge={
          <SoftBadge variant="success" dot>
            Comunicação
          </SoftBadge>
        }
        subtitle="Envie lembretes diretos e padronizados aos síndicos com as despesas recorrentes a vencer. Clique no nome de qualquer despesa para incluí-la ou removê-la do lembrete."
        actions={
          <>
            {onNavigateToRecurrent && (
              <button
                type="button"
                onClick={onNavigateToRecurrent}
                className="px-3.5 py-2 rounded-lg bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors border border-slate-200 cursor-pointer inline-flex items-center gap-1.5 shadow-2xs"
              >
                <span>Ver Recorrentes</span>
                <ArrowRight className="w-3.5 h-3.5 text-slate-400" />
              </button>
            )}

            <button
              type="button"
              onClick={loadRecorrentesData}
              disabled={loading}
              className="px-3 py-2 rounded-lg bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors border border-slate-200 cursor-pointer inline-flex items-center gap-1.5 disabled:opacity-50 shadow-2xs"
              title="Atualizar lista de despesas da Superlógica"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Atualizar</span>
            </button>
          </>
        }
      />

      {/* ============================================================ */}
      {/* FILTER & SENDER CONFIGURATION BAR */}
      {/* ============================================================ */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 shadow-2xs space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3.5 items-end">
          {/* 1. Autor da Mensagem (Salvo no navegador) */}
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
                placeholder="Ex: Vinícius / EBAC Administração"
                className="w-full text-xs font-medium text-slate-800 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 focus:bg-white focus:outline-none placeholder:text-slate-400 transition-colors"
              />
            </div>
            <p className="text-[11px] text-slate-400 mt-1">
              Salvo automaticamente no navegador para os próximos acessos.
            </p>
          </div>

          {/* 2. Filtro de Período de Vencimento */}
          <div className="md:col-span-5">
            <label className="block text-[11px] font-bold text-slate-600 uppercase tracking-wider mb-1 flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5 text-emerald-600" />
              <span>Período de Vencimento</span>
            </label>
            <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-1 rounded-xl border border-slate-200">
              <button
                type="button"
                onClick={() => applyDatePreset('proximos_7')}
                className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-all cursor-pointer ${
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
                className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-all cursor-pointer ${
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
                className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                  datePreset === 'custom'
                    ? 'bg-white text-purple-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Personalizado
              </button>
            </div>
          </div>

          {/* 3. Busca por Condomínio ou Fornecedor */}
          <div className="md:col-span-3">
            <label className="block text-[11px] font-bold text-slate-600 uppercase tracking-wider mb-1 flex items-center gap-1.5">
              <Search className="w-3.5 h-3.5 text-slate-400" />
              <span>Filtrar Lista</span>
            </label>
            <div className="relative">
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Código, condomínio ou fornecedor..."
                className="w-full text-xs font-semibold text-slate-800 bg-slate-50 border border-slate-300 rounded-xl pl-3 pr-8 py-2 focus:ring-2 focus:ring-emerald-500 focus:bg-white focus:outline-none"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => setSearchTerm('')}
                  className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600 text-xs font-bold"
                >
                  ✕
                </button>
              )}
            </div>
          </div>
        </div>

        {/* CUSTOM DATE PICKER (WHEN 'PERSONALIZADO' IS ACTIVE) */}
        {datePreset === 'custom' && (
          <div className="p-3 bg-purple-50/70 border border-purple-200 rounded-xl flex flex-wrap items-center gap-3 animate-in fade-in duration-150">
            <span className="text-xs font-bold text-purple-950 flex items-center gap-1">
              <Calendar className="w-4 h-4 text-purple-700" />
              <span>Intervalo Personalizado:</span>
            </span>
            <div className="flex items-center gap-2 flex-wrap">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-semibold text-slate-600">De:</span>
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  onFocus={() => setIsStartDateFocused(true)}
                  onBlur={() => setIsStartDateFocused(false)}
                  className="text-xs font-semibold bg-white border border-slate-300 rounded-lg px-2.5 py-1 text-slate-800 focus:ring-2 focus:ring-purple-500"
                />
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-semibold text-slate-600">Até:</span>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  onFocus={() => setIsEndDateFocused(true)}
                  onBlur={() => setIsEndDateFocused(false)}
                  className="text-xs font-semibold bg-white border border-slate-300 rounded-lg px-2.5 py-1 text-slate-800 focus:ring-2 focus:ring-purple-500"
                />
              </div>

              <button
                type="button"
                onClick={handleApplyCustomDateNow}
                className="px-3 py-1 bg-purple-600 hover:bg-purple-700 text-white rounded-lg text-xs font-bold transition-colors cursor-pointer shadow-2xs"
                title="Pesquisar agora sem aguardar o intervalo de 3s"
              >
                Pesquisar
              </button>
            </div>
          </div>
        )}

        {/* FORMA DE PAGAMENTO & QUICK FILTER ROW */}
        <div className="pt-2 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          {/* Multi-select Forma de Pagamento */}
          <div className="relative">
            <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1 flex items-center gap-1">
              <CreditCard className="w-3 h-3 text-emerald-600" />
              <span>Formas de Pagamento</span>
            </label>
            <button
              type="button"
              onClick={() => setIsFormaPagDropdownOpen(!isFormaPagDropdownOpen)}
              className="flex items-center justify-between gap-2 px-3 py-1.5 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-500" />
                <span>{formaPagBadgeText}</span>
              </div>
              {isFormaPagDropdownOpen ? (
                <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
              )}
            </button>

            {/* Dropdown Menu */}
            {isFormaPagDropdownOpen && (
              <div className="absolute left-0 top-full mt-1.5 w-64 bg-white border border-slate-200 rounded-2xl shadow-xl p-2.5 z-40 animate-in fade-in zoom-in-95 duration-100 space-y-2">
                <div className="flex items-center justify-between px-1 pb-1.5 border-b border-slate-100">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Filtrar Formas
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={selectDefaultFormasPag}
                      className="text-[10px] font-bold text-emerald-700 hover:text-emerald-900 cursor-pointer"
                    >
                      Padrão
                    </button>
                    <button
                      type="button"
                      onClick={selectAllFormasPag}
                      className="text-[10px] font-bold text-blue-600 hover:text-blue-800 cursor-pointer"
                    >
                      Todas
                    </button>
                    <button
                      type="button"
                      onClick={selectNoneFormasPag}
                      className="text-[10px] font-bold text-rose-600 hover:text-rose-800 cursor-pointer"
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
                        {f.badge && (
                          <span className="ml-auto text-[9px] px-1.5 py-0.2 bg-slate-100 text-slate-500 rounded border border-slate-200">
                            {f.badge}
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>

                <div className="pt-1.5 border-t border-slate-100 text-right">
                  <button
                    type="button"
                    onClick={() => setIsFormaPagDropdownOpen(false)}
                    className="w-full py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold transition-colors cursor-pointer shadow-2xs"
                  >
                    Concluído
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Informative Period Banner */}
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <span className="font-bold text-slate-700">Período na mensagem:</span>
            <span className="font-bold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
              {formatBrDate(appliedStartDate)} até {formatBrDate(appliedEndDate)}
            </span>
          </div>

          {/* Stats summary */}
          <div className="flex items-center gap-3 font-semibold text-slate-500 text-xs">
            <span>
              <strong className="text-slate-800">{totalCondominiosComPendencias}</strong> condomínio(s)
            </span>
            <span>•</span>
            <span>
              <strong className="text-slate-800">{totalDespesasPendentesAtivas}</strong> despesa(s) ativa(s)
            </span>
          </div>
        </div>

        <div className="bg-slate-50 border border-slate-200/80 rounded-xl px-3 py-2 text-[11px] text-slate-600 flex items-center gap-2">
          <Info className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>
            <strong>Dica de uso:</strong> Clique sobre qualquer botão de despesa/fornecedor no cartão para retirá-lo da mensagem de WhatsApp antes de disparar.
          </span>
        </div>
      </div>

      {/* ============================================================ */}
      {/* CONDOCARD LIST: Agrupado por Código de 3 dígitos do Condomínio */}
      {/* ============================================================ */}
      {loading ? (
        <div className="bg-white border border-slate-200 rounded-xl shadow-2xs">
          <EmptyState
            loading
            title="Carregando despesas da Superlógica..."
            description="Consultando despesas recorrentes programadas em todos os condomínios ativos."
          />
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
                onClick={loadRecorrentesData}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold rounded-lg cursor-pointer transition-colors"
              >
                Tentar Novamente
              </button>
            }
          />
        </div>
      ) : groupedCondominios.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl shadow-2xs">
          <EmptyState
            tone="success"
            icon={<CheckCircle2 className="w-5 h-5" />}
            title="Nenhuma pendência encontrada para o período"
            description={
              <>
                Não há despesas recorrentes pendentes de recebimento entre{' '}
                <strong className="text-slate-700">{formatBrDate(appliedStartDate)}</strong> e{' '}
                <strong className="text-slate-700">{formatBrDate(appliedEndDate)}</strong> com as formas de pagamento selecionadas.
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
                  {/* Condominium Information & Badges (Sorted by 3-digit code) */}
                  <div className="space-y-2.5 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <SoftBadge variant="success" shape="rounded" className="font-semibold tabular-nums">
                        {grp.condCode}
                      </SoftBadge>
                      <h3 className="text-sm sm:text-[15px] font-semibold text-slate-900 truncate">
                        {grp.condCleanName}
                      </h3>
                      <SoftBadge variant="neutral" shape="rounded" className="text-[11px] tabular-nums">
                        {grp.activeDespesas.length} de {grp.allDespesas.length} pendências ativas
                      </SoftBadge>
                    </div>

                    {/* Interactive Clickable Expenses List: Click to Exclude / Include */}
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider shrink-0">
                          Despesas no Lembrete (Clique para remover):
                        </span>
                        {grp.activeDespesas.length === 0 ? (
                          <span className="text-xs italic text-rose-600 font-medium">
                            Todas as despesas foram removidas do envio.
                          </span>
                        ) : (
                          grp.activeDespesas.map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => handleToggleExcludeExpense(item.id)}
                              className="group inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-emerald-50 hover:bg-rose-50 text-emerald-900 hover:text-rose-700 border border-emerald-200 hover:border-rose-300 transition-colors cursor-pointer"
                              title={`Clique para retirar "${item.fornecedor}" do lembrete deste condomínio`}
                            >
                              <span>{item.fornecedor}</span>
                              <span className="text-[10px] text-emerald-700 group-hover:text-rose-600 font-bold">
                                (Dia {String(item.diaVencimentoPrevisto).padStart(2, '0')})
                              </span>
                              <X className="w-3 h-3 text-emerald-600 group-hover:text-rose-600 shrink-0 ml-0.5" />
                            </button>
                          ))
                        )}
                      </div>

                      {/* Excluded Expenses Recovery Section */}
                      {hasExcludedExpenses && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-1 text-xs">
                          <span className="text-[10px] font-bold text-rose-400 uppercase tracking-wider shrink-0">
                            Removidas (Clique para reincluir):
                          </span>
                          {grp.excludedDespesas.map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => handleToggleExcludeExpense(item.id)}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-xs font-medium bg-slate-100 hover:bg-emerald-50 text-slate-500 hover:text-emerald-800 border border-slate-200 hover:border-emerald-300 transition-colors line-through hover:no-underline cursor-pointer"
                              title={`Clique para readicionar "${item.fornecedor}" no lembrete`}
                            >
                              <span>{item.fornecedor}</span>
                              <span className="text-[10px] text-slate-400">
                                (Dia {String(item.diaVencimentoPrevisto).padStart(2, '0')})
                              </span>
                              <span className="text-emerald-600 text-[10px] font-bold not-italic no-underline ml-1">
                                + Incluir
                              </span>
                            </button>
                          ))}

                          <button
                            type="button"
                            onClick={() => handleRestoreExpensesForCondo(grp.allDespesas)}
                            className="text-[11px] font-bold text-emerald-700 hover:text-emerald-800 underline ml-2 cursor-pointer"
                          >
                            Restaurar todas
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Actions Bar (WhatsApp & Copy) */}
                  <div className="flex items-center gap-2.5 shrink-0 self-stretch sm:self-auto justify-end border-t sm:border-t-0 pt-3 sm:pt-0 border-slate-100">
                    {/* Copy text button */}
                    <button
                      type="button"
                      onClick={() => handleCopyMessage(grp)}
                      className="px-3 py-2.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer"
                      title="Copiar texto formatado da mensagem para a área de transferência"
                    >
                      {isCopied ? (
                        <>
                          <Check className="w-4 h-4 text-emerald-600" />
                          <span className="text-emerald-700">Copiado!</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-4 h-4 text-slate-500" />
                          <span>Copiar</span>
                        </>
                      )}
                    </button>

                    {/* WhatsApp Primary Send Button */}
                    <button
                      type="button"
                      onClick={() => handleSendWhatsApp(grp)}
                      disabled={!hasActiveExpenses}
                      className="flex-1 sm:flex-initial px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 disabled:bg-slate-300 disabled:cursor-not-allowed text-white text-xs font-bold transition-all shadow-xs flex items-center justify-center gap-2 cursor-pointer"
                      title={hasActiveExpenses ? 'Abrir WhatsApp com mensagem preenchida' : 'Selecione ao menos uma despesa para enviar'}
                    >
                      <Send className="w-4 h-4" />
                      <span>Enviar via WhatsApp</span>
                    </button>
                  </div>
                </div>

                {/* Message Preview Collapsible */}
                <details className="mt-3 pt-3 border-t border-slate-100 text-xs group">
                  <summary className="font-bold text-emerald-700 cursor-pointer hover:text-emerald-800 select-none flex items-center gap-1">
                    <span>Pré-visualizar mensagem formatada</span>
                    <ChevronRight className="w-3.5 h-3.5 transition-transform group-open:rotate-90" />
                  </summary>
                  <div className="mt-2.5 p-3.5 bg-slate-50 rounded-xl border border-slate-200 font-mono text-[11px] leading-relaxed text-slate-800 whitespace-pre-wrap">
                    {generateMessageText(grp)}
                  </div>
                </details>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
