import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  Repeat,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  RefreshCw,
  Search,
  X,
  Building2,
  Layers,
  List,
  Trash2,
  ArrowLeftRight,
  ShieldCheck,
  ShieldAlert,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Check,
  Lock,
} from 'lucide-react';
import {
  CondominioItem,
  RecorrenciaControleItem,
  RecorrenciaControleTipo,
  RecorrenciaControleAcao,
} from '../types';
import {
  fetchRecorrenciasParaControle,
  syncRecorrenciaCompletaNaSuperlogica,
} from '../lib/superlogica';
import { filterAndSortCondominios, normalizeSearchText } from '../lib/stringUtils';

interface RecurrenceControlViewProps {
  sessionToken: string;
  condominios: CondominioItem[];
  selectedCondominioId: string;
  activeMonthRef?: { year: number; month: number };
  onChangeActiveMonthRef?: (next: { year: number; month: number }) => void;
  onDataMutated?: (affectedCondominioIds: string[]) => void;
}

type ScopeMode = 'condominio' | 'todos';
type GlobalLayout = 'agrupado' | 'lista';
type TypeFilter = 'todas' | 'recorrente_fixa' | 'recorrente_variavel';
type OrigemFilter = 'todas' | 'pendente' | 'lancada';

interface FornecedorGroup {
  fornecedorKey: string;
  fornecedorNome: string;
  cpfCnpj?: string;
  items: RecorrenciaControleItem[];
  condominiosCount: number;
  fixasCount: number;
  variaveisCount: number;
  valorTotal: number;
}

interface ExecutionResultEntry {
  item: RecorrenciaControleItem;
  updatedIds?: string[];
  error?: string;
}

interface AuditModalState {
  isOpen: boolean;
  targetAction: RecorrenciaControleAcao;
  snapshotItems: RecorrenciaControleItem[];
  includedUids: Set<string>;
  status: 'review' | 'running' | 'done';
  progress: {
    current: number;
    total: number;
    currentLabel: string;
  };
  succeeded: ExecutionResultEntry[];
  blocked: ExecutionResultEntry[];
  failed: ExecutionResultEntry[];
}

const MONTH_SHORT_NAMES = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

const formatCurrency = (val: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(val || 0);

const getMonthKey = (year: number, month: number) => `${year}-${String(month + 1).padStart(2, '0')}`;

const shiftMonth = (ref: { year: number; month: number }, delta: number) => {
  const d = new Date(ref.year, ref.month + delta, 1);
  return { year: d.getFullYear(), month: d.getMonth() };
};

const formatMonthShort = (ref: { year: number; month: number }) =>
  `${MONTH_SHORT_NAMES[ref.month]}/${ref.year}`;

const getActionMeta = (action: RecorrenciaControleAcao) => {
  if (action === 'extraordinaria') {
    return {
      title: 'Remover Recorrência',
      shortLabel: 'Não recorrente (0)',
      apiCode: 'FL_RECORRENTE_DES = 0',
      description:
        'Classifica as despesas vinculadas como Não Recorrente e limpa a projeção dos meses seguintes na Superlógica.',
      confirmLabel: 'Confirmar Remoção',
      isDestructive: true,
    };
  }
  if (action === 'recorrente_fixa') {
    return {
      title: 'Alterar para Recorrente Fixa',
      shortLabel: 'Recorrente Fixa (1)',
      apiCode: 'FL_RECORRENTE_DES = 1',
      description: 'Define o tipo de recorrência das despesas marcadas como Recorrente Fixa na Superlógica.',
      confirmLabel: 'Confirmar Alteração',
      isDestructive: false,
    };
  }
  return {
    title: 'Alterar para Recorrente Variável',
    shortLabel: 'Recorrente Variável (2)',
    apiCode: 'FL_RECORRENTE_DES = 2',
    description: 'Define o tipo de recorrência das despesas marcadas como Recorrente Variável na Superlógica.',
    confirmLabel: 'Confirmar Alteração',
    isDestructive: false,
  };
};

const getTipoLabel = (tipo: RecorrenciaControleTipo) =>
  tipo === 'recorrente_fixa' ? 'Fixa' : 'Variável';

const itemNeedsTypeChange = (
  item: RecorrenciaControleItem,
  target: RecorrenciaControleTipo
): boolean => {
  if (item.tipoRecorrencia !== target) return true;
  return (item.linkedDespesas || []).some((d) => d.tipoRecorrencia !== target);
};

const formatLinkedIdsCompact = (item: RecorrenciaControleItem): string => {
  const linked = item.linkedDespesas && item.linkedDespesas.length > 0 ? item.linkedDespesas : [];
  if (linked.length > 1) {
    const shown = linked.slice(0, 3).map((d) => `#${d.idDespesa}`);
    const extra = linked.length > 3 ? ` +${linked.length - 3}` : '';
    return `IDs ${shown.join(', ')}${extra} (${linked.length} lançamentos ativos)`;
  }
  if (linked.length === 1) {
    return `Despesa #${linked[0].idDespesa}`;
  }
  return item.idDespesa ? `Despesa #${item.idDespesa}` : 'Sem ID numérico';
};

const formatLinkedIdsDetailed = (item: RecorrenciaControleItem): string => {
  const linked = item.linkedDespesas && item.linkedDespesas.length > 0 ? item.linkedDespesas : [];
  if (linked.length === 0) {
    return item.idDespesa ? `Despesa #${item.idDespesa}` : 'Sem ID numérico';
  }
  return linked
    .map((d) => {
      const m = /^(\d{4})-(\d{2})/.exec(String(d.vencimento || '').trim());
      const comp = m ? ` (${m[2]}/${m[1]})` : '';
      return `#${d.idDespesa}${comp}`;
    })
    .join(', ');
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

export const RecurrenceControlView: React.FC<RecurrenceControlViewProps> = ({
  sessionToken,
  condominios,
  selectedCondominioId,
  activeMonthRef,
  onChangeActiveMonthRef,
  onDataMutated,
}) => {
  const validCondominios = useMemo(
    () => (condominios || []).filter((c) => /^\d+$/.test(String(c.id).trim()) && Number(c.id) > 0),
    [condominios]
  );

  // Mês de referência (padrão: mês atual)
  const [internalMonthRef, setInternalMonthRef] = useState<{ year: number; month: number }>(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });
  const monthRef = activeMonthRef || internalMonthRef;
  const setMonthRef = useCallback(
    (next: { year: number; month: number }) => {
      if (onChangeActiveMonthRef) {
        onChangeActiveMonthRef(next);
      } else {
        setInternalMonthRef(next);
      }
    },
    [onChangeActiveMonthRef]
  );

  // Escopo & Layout
  const [scopeMode, setScopeMode] = useState<ScopeMode>('condominio');
  const [globalLayout, setGlobalLayout] = useState<GlobalLayout>('agrupado');

  // Condomínio selecionado no modo "Por Condomínio"
  const [targetCondominioId, setTargetCondominioId] = useState<string>(() => {
    if (/^\d+$/.test(String(selectedCondominioId || '').trim()) && Number(selectedCondominioId) > 0) {
      return String(selectedCondominioId).trim();
    }
    return validCondominios[0]?.id ? String(validCondominios[0].id).trim() : '';
  });

  // Sincroniza quando a lista de condomínios chega inicialmente ou o condomínio do header muda
  useEffect(() => {
    if (!targetCondominioId) {
      if (/^\d+$/.test(String(selectedCondominioId || '').trim()) && Number(selectedCondominioId) > 0) {
        setTargetCondominioId(String(selectedCondominioId).trim());
      } else if (validCondominios.length > 0) {
        setTargetCondominioId(String(validCondominios[0].id).trim());
      }
    }
  }, [selectedCondominioId, validCondominios, targetCondominioId]);

  // Seletor pesquisável de condomínio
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

  const filteredCondominios = useMemo(
    () => filterAndSortCondominios(validCondominios, condoSearch),
    [validCondominios, condoSearch]
  );

  const activeCondoObj = useMemo(
    () => validCondominios.find((c) => String(c.id).trim() === String(targetCondominioId).trim()) || null,
    [validCondominios, targetCondominioId]
  );

  const activeCondoIndex = useMemo(
    () => validCondominios.findIndex((c) => String(c.id).trim() === String(targetCondominioId).trim()),
    [validCondominios, targetCondominioId]
  );

  // Filtros
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('todas');
  const [origemFilter, setOrigemFilter] = useState<OrigemFilter>('todas');

  // Cache em memória por competência (YYYY-MM)
  // allMonthCache: dados completos de TODOS os condomínios para YYYY-MM
  // singleCondoCache: dados de 1 condomínio específico para YYYY-MM::condId
  const allMonthCacheRef = useRef<Map<string, RecorrenciaControleItem[]>>(new Map());
  const singleCondoCacheRef = useRef<Map<string, RecorrenciaControleItem[]>>(new Map());
  const activeReqIdRef = useRef<number>(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  const [items, setItems] = useState<RecorrenciaControleItem[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [loadProgress, setLoadProgress] = useState<{
    processed: number;
    total: number;
    currentName: string;
  } | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);

  // Seleção & Expansão
  const [selectedUids, setSelectedUids] = useState<Set<string>>(new Set());
  const [expandedSuppliers, setExpandedSuppliers] = useState<Set<string>>(new Set());

  // Modal de Auditoria e Execução Segura
  const [auditModal, setAuditModal] = useState<AuditModalState>({
    isOpen: false,
    targetAction: 'extraordinaria',
    snapshotItems: [],
    includedUids: new Set(),
    status: 'review',
    progress: { current: 0, total: 0, currentLabel: '' },
    succeeded: [],
    blocked: [],
    failed: [],
  });

  const monthKey = getMonthKey(monthRef.year, monthRef.month);

  // Carregamento inteligente (usa cache de sessão quando disponível; forceRefresh ignora cache)
  const loadData = useCallback(
    async (forceRefresh = false) => {
      if (!sessionToken) return;
      if (scopeMode === 'condominio' && !targetCondominioId) {
        setItems([]);
        return;
      }
      if (scopeMode === 'todos' && validCondominios.length === 0) {
        setItems([]);
        return;
      }

      const reqId = ++activeReqIdRef.current;
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
      setApiError(null);

      // Verifica cache de memória quando não for forceRefresh
      if (!forceRefresh) {
        if (scopeMode === 'todos') {
          const cachedAll = allMonthCacheRef.current.get(monthKey);
          if (cachedAll) {
            setItems(cachedAll);
            setLoading(false);
            setLoadProgress(null);
            return;
          }
        } else {
          // Se o consolidado completo do mês já está em cache, filtra instantaneamente sem nova chamada
          const cachedAll = allMonthCacheRef.current.get(monthKey);
          if (cachedAll) {
            setItems(cachedAll.filter((it) => it.idCondominio === targetCondominioId));
            setLoading(false);
            setLoadProgress(null);
            return;
          }
          const singleKey = `${monthKey}:::${targetCondominioId}`;
          const cachedSingle = singleCondoCacheRef.current.get(singleKey);
          if (cachedSingle) {
            setItems(cachedSingle);
            setLoading(false);
            setLoadProgress(null);
            return;
          }
        }
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;

      setItems([]);
      setLoading(true);
      setLoadProgress(
        scopeMode === 'todos'
          ? { processed: 0, total: validCondominios.length, currentName: 'Iniciando consulta...' }
          : null
      );

      const res = await fetchRecorrenciasParaControle(sessionToken, {
        year: monthRef.year,
        month: monthRef.month,
        condominios: validCondominios,
        targetCondominioId: scopeMode === 'condominio' ? targetCondominioId : undefined,
        signal: controller.signal,
        onProgress: (processed, total, currentName) => {
          if (activeReqIdRef.current !== reqId || controller.signal.aborted) return;
          if (scopeMode === 'todos') {
            setLoadProgress({ processed, total, currentName });
          }
        },
        onPartialData: (partialItems) => {
          if (activeReqIdRef.current !== reqId || controller.signal.aborted) return;
          setItems(partialItems);
        },
      });

      if (activeReqIdRef.current !== reqId || controller.signal.aborted) return;

      if (res.error) {
        setApiError(res.error);
        setLoading(false);
        setLoadProgress(null);
        return;
      }

      if (scopeMode === 'todos') {
        allMonthCacheRef.current.set(monthKey, res.items);
      } else {
        singleCondoCacheRef.current.set(`${monthKey}:::${targetCondominioId}`, res.items);
      }

      setItems(res.items);
      setLoading(false);
      setLoadProgress(null);
    },
    [sessionToken, scopeMode, targetCondominioId, validCondominios, monthRef.year, monthRef.month, monthKey]
  );

  // Dispara carga ao trocar mês, escopo ou condomínio; SEMPRE zera seleção (Camada 2 de Segurança)
  useEffect(() => {
    setSelectedUids(new Set());
    setExpandedSuppliers(new Set());
    loadData(false);
  }, [loadData]);

  // Cancela qualquer consulta em andamento ao desmontar o componente
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  // Itens visíveis após filtros (estritamente Fixa e Variável)
  const displayedItems = useMemo(() => {
    const q = normalizeSearchText(searchQuery).trim();
    const qDigits = searchQuery.replace(/\D/g, '');

    return items.filter((item) => {
      if (typeFilter !== 'todas' && item.tipoRecorrencia !== typeFilter) return false;
      if (origemFilter !== 'todas' && item.origemNoMes !== origemFilter) return false;

      if (q) {
        const linkedIdsText = (item.linkedDespesas || []).map((d) => d.idDespesa).join(' ');
        const haystack = normalizeSearchText(
          `${item.fornecedor} ${item.condominioNome} ${item.idCondominio} ${item.idDespesa} ${linkedIdsText} ${item.contaContabil} ${item.descricaoConta} ${item.complemento}`
        );
        const docDigits = String(item.cpfCnpj || '').replace(/\D/g, '');
        const textMatch = haystack.includes(q);
        const docMatch = qDigits.length >= 2 && docDigits.includes(qDigits);
        if (!textMatch && !docMatch) return false;
      }

      return true;
    });
  }, [items, typeFilter, origemFilter, searchQuery]);

  // Higiene Rigorosa de Seleção (Camada 2): remove automaticamente qualquer item que deixou de estar visível ou mutável
  useEffect(() => {
    const visibleMutableSet = new Set(
      displayedItems.filter((it) => it.canMutate).map((it) => it.uid)
    );
    setSelectedUids((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      prev.forEach((uid) => {
        if (visibleMutableSet.has(uid)) {
          next.add(uid);
        } else {
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, [displayedItems]);

  // Agrupamento por fornecedor (para Visão Geral > Agrupado por Fornecedor)
  const supplierGroups = useMemo<FornecedorGroup[]>(() => {
    const map = new Map<string, FornecedorGroup>();
    for (const item of displayedItems) {
      let grp = map.get(item.fornecedorKey);
      if (!grp) {
        grp = {
          fornecedorKey: item.fornecedorKey,
          fornecedorNome: item.fornecedor,
          cpfCnpj: item.cpfCnpj,
          items: [],
          condominiosCount: 0,
          fixasCount: 0,
          variaveisCount: 0,
          valorTotal: 0,
        };
        map.set(item.fornecedorKey, grp);
      }
      grp.items.push(item);
      if (!grp.cpfCnpj && item.cpfCnpj) grp.cpfCnpj = item.cpfCnpj;
      if (item.tipoRecorrencia === 'recorrente_fixa') grp.fixasCount += 1;
      else grp.variaveisCount += 1;
      grp.valorTotal += item.valor || 0;
    }

    const groups = Array.from(map.values()).map((g) => {
      const uniqueCondos = new Set(g.items.map((it) => it.idCondominio));
      return {
        ...g,
        condominiosCount: uniqueCondos.size,
      };
    });

    // Ordena por maior quantidade de ocorrências (ideal para limpeza em massa) e depois alfabético
    groups.sort((a, b) => {
      if (b.items.length !== a.items.length) return b.items.length - a.items.length;
      return a.fornecedorNome.localeCompare(b.fornecedorNome, 'pt-BR', { sensitivity: 'base' });
    });

    return groups;
  }, [displayedItems]);

  // Contadores de resumo (sobre os itens carregados no escopo atual)
  const summaryStats = useMemo(() => {
    let fixas = 0;
    let variaveis = 0;
    const suppliers = new Set<string>();
    const condos = new Set<string>();
    for (const it of displayedItems) {
      if (it.tipoRecorrencia === 'recorrente_fixa') fixas += 1;
      else variaveis += 1;
      suppliers.add(it.fornecedorKey);
      condos.add(it.idCondominio);
    }
    return {
      total: displayedItems.length,
      fixas,
      variaveis,
      fornecedores: suppliers.size,
      condominios: condos.size,
    };
  }, [displayedItems]);

  const mutableDisplayedItems = useMemo(
    () => displayedItems.filter((it) => it.canMutate),
    [displayedItems]
  );

  const selectedItems = useMemo(
    () => mutableDisplayedItems.filter((it) => selectedUids.has(it.uid)),
    [mutableDisplayedItems, selectedUids]
  );

  const selectedCondosCount = useMemo(
    () => new Set(selectedItems.map((it) => it.idCondominio)).size,
    [selectedItems]
  );

  const allVisibleSelected =
    mutableDisplayedItems.length > 0 && selectedItems.length === mutableDisplayedItems.length;
  const someVisibleSelected =
    selectedItems.length > 0 && selectedItems.length < mutableDisplayedItems.length;

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      setSelectedUids(new Set());
    } else {
      setSelectedUids(new Set(mutableDisplayedItems.map((it) => it.uid)));
    }
  };

  const toggleItemSelection = (item: RecorrenciaControleItem) => {
    if (!item.canMutate) return;
    setSelectedUids((prev) => {
      const next = new Set(prev);
      if (next.has(item.uid)) next.delete(item.uid);
      else next.add(item.uid);
      return next;
    });
  };

  const toggleGroupSelection = (group: FornecedorGroup) => {
    const mutableInGroup = group.items.filter((it) => it.canMutate);
    if (mutableInGroup.length === 0) return;
    const allInGroupSelected = mutableInGroup.every((it) => selectedUids.has(it.uid));
    setSelectedUids((prev) => {
      const next = new Set(prev);
      if (allInGroupSelected) {
        mutableInGroup.forEach((it) => next.delete(it.uid));
      } else {
        mutableInGroup.forEach((it) => next.add(it.uid));
      }
      return next;
    });
  };

  const toggleExpandSupplier = (key: string) => {
    setExpandedSuppliers((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  // Abre o Modal de Revisão Auditável com snapshot imutável dos itens elegíveis
  const openAuditModal = (action: RecorrenciaControleAcao, targetItems: RecorrenciaControleItem[]) => {
    const validTargets = targetItems.filter((it) => {
      if (!it.canMutate) return false;
      // Evita disparos desnecessários caso o item e todos os seus lançamentos vinculados já estejam no tipo solicitado
      if (action !== 'extraordinaria' && !itemNeedsTypeChange(it, action)) return false;
      return true;
    });

    if (validTargets.length === 0) return;

    setAuditModal({
      isOpen: true,
      targetAction: action,
      snapshotItems: validTargets,
      includedUids: new Set(validTargets.map((it) => it.uid)),
      status: 'review',
      progress: { current: 0, total: validTargets.length, currentLabel: '' },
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

  // Aplica atualizações confirmadas na lista atual e atualiza/invalida caches de sessão
  const applyConfirmedMutationsLocally = useCallback(
    (confirmedUids: Set<string>, affectedCondoIds: Set<string>, action: RecorrenciaControleAcao) => {
      const mutateArray = (arr: RecorrenciaControleItem[]): RecorrenciaControleItem[] => {
        if (action === 'extraordinaria') {
          return arr.filter((it) => !confirmedUids.has(it.uid));
        }
        return arr.map((it) =>
          confirmedUids.has(it.uid)
            ? {
                ...it,
                tipoRecorrencia: action,
                linkedDespesas: (it.linkedDespesas || []).map((d) => ({
                  ...d,
                  tipoRecorrencia: action,
                })),
              }
            : it
        );
      };

      setItems((prev) => mutateArray(prev));

      const cachedAll = allMonthCacheRef.current.get(monthKey);
      if (cachedAll) {
        allMonthCacheRef.current.set(monthKey, mutateArray(cachedAll));
      }
      // Invalida outros meses no cache global (pois alterações de recorrência impactam projeções de meses vizinhos)
      Array.from(allMonthCacheRef.current.keys()).forEach((k) => {
        if (k !== monthKey) {
          allMonthCacheRef.current.delete(k);
        }
      });

      Array.from(singleCondoCacheRef.current.entries()).forEach(([key, list]) => {
        if (key.startsWith(`${monthKey}:::`)) {
          singleCondoCacheRef.current.set(key, mutateArray(list));
        } else {
          const condoPart = key.split(':::')[1] || '';
          if (affectedCondoIds.has(condoPart)) {
            singleCondoCacheRef.current.delete(key);
          }
        }
      });
    },
    [monthKey]
  );

  // Execução Cirúrgica Segura: estritamente sequencial dentro de cada condomínio,
  // processando até 2 condomínios independentes em paralelo (respeitando MAX_CONCURRENT_WRITES = 2)
  // com validação individual completa antes e depois de cada gravação na Superlógica.
  const handleConfirmExecution = async () => {
    if (auditModal.status !== 'review') return;

    const toProcess = auditModal.snapshotItems.filter((it) => auditModal.includedUids.has(it.uid));
    if (toProcess.length === 0) return;

    const action = auditModal.targetAction;
    setAuditModal((prev) => ({
      ...prev,
      status: 'running',
      progress: { current: 0, total: toProcess.length, currentLabel: 'Preparando disparos...' },
      succeeded: [],
      blocked: [],
      failed: [],
    }));

    const succeeded: ExecutionResultEntry[] = [];
    const blocked: ExecutionResultEntry[] = [];
    const failed: ExecutionResultEntry[] = [];

    // Agrupa por condomínio para garantir ordem sequencial estrita dentro do mesmo condomínio
    const byCondoMap = new Map<string, RecorrenciaControleItem[]>();
    for (const item of toProcess) {
      const key = String(item.idCondominio || 'sem_condo');
      const arr = byCondoMap.get(key);
      if (arr) arr.push(item);
      else byCondoMap.set(key, [item]);
    }
    const condoQueues = Array.from(byCondoMap.values());
    let queueCursor = 0;
    let completedCount = 0;

    const updateProgressUI = (currentLabel: string) => {
      setAuditModal((prev) => ({
        ...prev,
        progress: {
          current: completedCount,
          total: toProcess.length,
          currentLabel,
        },
        succeeded: [...succeeded],
        blocked: [...blocked],
        failed: [...failed],
      }));
    };

    const runCondoWorker = async () => {
      while (true) {
        const qIdx = queueCursor++;
        if (qIdx >= condoQueues.length) break;
        const condoItems = condoQueues[qIdx];

        for (const item of condoItems) {
          const itemLabel = `${item.fornecedor} · Cond. #${item.idCondominio} (${item.condominioNome})`;
          updateProgressUI(itemLabel);

          // Trava local adicional antes de acionar a camada de API
          const hasValidId =
            Boolean(item.idDespesa) || (item.linkedDespesas && item.linkedDespesas.length > 0);
          if (!item.canMutate || !item.idCondominio || !hasValidId) {
            blocked.push({
              item,
              error: item.blockedReason || 'Identificadores inválidos para alteração segura.',
            });
            completedCount += 1;
            updateProgressUI(itemLabel);
            continue;
          }

          const res = await syncRecorrenciaCompletaNaSuperlogica(sessionToken, {
            item,
            novoTipo: action,
            referenceMonth: monthRef,
          });

          if (res.success) {
            succeeded.push({ item, updatedIds: res.updatedIds });
          } else if (res.blocked) {
            blocked.push({ item, error: res.error || 'Bloqueado pela pré-verificação de segurança.' });
          } else {
            failed.push({ item, error: res.error || 'A Superlógica não confirmou a alteração.' });
          }

          completedCount += 1;
          updateProgressUI(itemLabel);
        }
      }
    };

    const workerCount = Math.max(1, Math.min(2, condoQueues.length));
    await Promise.all(Array.from({ length: workerCount }, () => runCondoWorker()));

    if (succeeded.length > 0) {
      const confirmedUids = new Set(succeeded.map((s) => s.item.uid));
      const affectedCondos = Array.from(new Set(succeeded.map((s) => s.item.idCondominio)));
      applyConfirmedMutationsLocally(confirmedUids, new Set(affectedCondos), action);
      // Remove da seleção apenas os confirmados (mantém selecionados os que falharam para inspeção)
      setSelectedUids((prev) => {
        const next = new Set(prev);
        confirmedUids.forEach((uid) => next.delete(uid));
        return next;
      });

      onDataMutated?.(affectedCondos);
    }

    setAuditModal((prev) => ({
      ...prev,
      status: 'done',
      progress: {
        current: toProcess.length,
        total: toProcess.length,
        currentLabel: 'Concluído',
      },
      succeeded,
      blocked,
      failed,
    }));
  };

  const closeAuditModal = () => {
    if (auditModal.status === 'running') return;
    setAuditModal((prev) => ({ ...prev, isOpen: false }));
  };

  const prevMonth = shiftMonth(monthRef, -1);
  const nextMonth = shiftMonth(monthRef, 1);
  const actionMeta = getActionMeta(auditModal.targetAction);
  const modalIncludedItems = useMemo(
    () => auditModal.snapshotItems.filter((it) => auditModal.includedUids.has(it.uid)),
    [auditModal.snapshotItems, auditModal.includedUids]
  );
  const modalIncludedCondosCount = useMemo(
    () => new Set(modalIncludedItems.map((it) => it.idCondominio)).size,
    [modalIncludedItems]
  );
  const modalTotalLinkedCount = useMemo(
    () =>
      modalIncludedItems.reduce(
        (acc, it) => acc + (it.linkedDespesas?.length || (it.idDespesa ? 1 : 0)),
        0
      ),
    [modalIncludedItems]
  );
  const doneTotalUpdatedIds = useMemo(
    () =>
      auditModal.succeeded.reduce(
        (acc, entry) => acc + (entry.updatedIds?.length || 1),
        0
      ),
    [auditModal.succeeded]
  );

  // Quantos dos itens selecionados realmente mudam em cada ação
  const countEligibleForFixa = useMemo(
    () => selectedItems.filter((it) => itemNeedsTypeChange(it, 'recorrente_fixa')).length,
    [selectedItems]
  );
  const countEligibleForVariavel = useMemo(
    () => selectedItems.filter((it) => itemNeedsTypeChange(it, 'recorrente_variavel')).length,
    [selectedItems]
  );

  const hasActiveFilters = searchQuery.trim() !== '' || typeFilter !== 'todas' || origemFilter !== 'todas';

  return (
    <div className="space-y-4">
      {/* Cabeçalho Operacional */}
      <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-lg bg-slate-900 text-white flex items-center justify-center shrink-0">
                <Repeat className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <h1 className="text-base sm:text-lg font-bold text-slate-900 tracking-tight truncate">
                  Controle de Recorrências
                </h1>
                <p className="text-xs text-slate-500">
                  Auditoria e limpeza de despesas cadastradas como Recorrente Fixa e Variável
                </p>
              </div>
            </div>
          </div>

          {/* Controles do Topo: Mês Selecionável + Alternador de Escopo + Atualizar */}
          <div className="flex flex-wrap items-center gap-2.5">
            {/* Navegador de Mês */}
            <div className="inline-flex items-center bg-slate-50 border border-slate-200 rounded-lg p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setMonthRef(prevMonth)}
                className="px-2 py-1.5 rounded-md text-slate-600 hover:text-slate-900 hover:bg-white transition-colors inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                title="Mês anterior"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span className="hidden sm:inline tabular-nums">{formatMonthShort(prevMonth)}</span>
              </button>
              <span className="px-2.5 py-1.5 font-semibold text-blue-700 bg-white rounded-md shadow-2xs tabular-nums whitespace-nowrap shrink-0">
                {formatMonthShort(monthRef)}
              </span>
              <button
                type="button"
                onClick={() => setMonthRef(nextMonth)}
                className="px-2 py-1.5 rounded-md text-slate-600 hover:text-slate-900 hover:bg-white transition-colors inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                title="Próximo mês"
              >
                <span className="hidden sm:inline tabular-nums">{formatMonthShort(nextMonth)}</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Alternador de Escopo: Por Condomínio | Todos os Condomínios */}
            <div className="inline-flex items-center bg-slate-100 p-0.5 rounded-lg border border-slate-200/70">
              <button
                type="button"
                onClick={() => setScopeMode('condominio')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
                  scopeMode === 'condominio'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Building2 className="w-3.5 h-3.5" />
                <span>Por Condomínio</span>
              </button>
              <button
                type="button"
                onClick={() => setScopeMode('todos')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
                  scopeMode === 'todos'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                <span>Todos os Condomínios</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => loadData(true)}
              disabled={loading}
              className="px-3 py-2 text-xs font-semibold rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
              title="Recarregar dados reais da Superlógica"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Atualizar</span>
            </button>
          </div>
        </div>

        {/* Linha de Resumo Compacto (sem pílulas estáticas, separadores tipográficos ·) */}
        <div className="mt-3.5 pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 tabular-nums">
            <span className="font-semibold text-slate-800">{summaryStats.total} recorrências</span>
            <span aria-hidden="true">·</span>
            <span>
              <strong className="font-semibold text-blue-700">{summaryStats.fixas}</strong> fixas
            </span>
            <span aria-hidden="true">·</span>
            <span>
              <strong className="font-semibold text-amber-700">{summaryStats.variaveis}</strong> variáveis
            </span>
            <span aria-hidden="true">·</span>
            <span>{summaryStats.fornecedores} fornecedores</span>
            {scopeMode === 'todos' && (
              <>
                <span aria-hidden="true">·</span>
                <span>{summaryStats.condominios} condomínios</span>
              </>
            )}
          </div>

          <div className="inline-flex items-center gap-1.5 text-[11px] text-slate-500">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span>Pré-verificação ativa por condomínio e ID da despesa antes de cada disparo</span>
          </div>
        </div>
      </section>

      {/* Barra de Filtros e Seletor de Condomínio / Layout */}
      <section className="bg-white border border-slate-200 rounded-xl p-3.5 sm:p-4 space-y-3">
        <div className="flex flex-col md:flex-row md:items-center gap-2.5">
          {/* Seletor de Condomínio (apenas no modo Por Condomínio) */}
          {scopeMode === 'condominio' && (
            <div className="flex items-center gap-1.5 md:w-[340px] shrink-0">
              <div ref={condoPickerRef} className="relative flex-1 min-w-0">
                <button
                  type="button"
                  onClick={() => setCondoPickerOpen((v) => !v)}
                  className="w-full px-3 py-2 text-left text-xs bg-slate-50 hover:bg-slate-100/80 border border-slate-200 rounded-lg flex items-center justify-between gap-2 transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Building2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    {activeCondoObj ? (
                      <span className="truncate font-semibold text-slate-800">
                        <span className="font-mono tabular-nums text-slate-500 mr-1.5">
                          #{activeCondoObj.id}
                        </span>
                        {activeCondoObj.nome}
                      </span>
                    ) : (
                      <span className="text-slate-400">Selecionar condomínio...</span>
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
                          placeholder="Pesquisar condomínio por nome, ID ou CNPJ..."
                          className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                      </div>
                    </div>
                    <div className="max-h-64 overflow-y-auto py-1">
                      {filteredCondominios.length === 0 ? (
                        <p className="px-3 py-4 text-center text-xs text-slate-400">
                          Nenhum condomínio encontrado
                        </p>
                      ) : (
                        filteredCondominios.map((cond) => {
                          const isSelected = String(cond.id).trim() === targetCondominioId;
                          return (
                            <button
                              key={cond.id}
                              type="button"
                              onClick={() => {
                                setTargetCondominioId(String(cond.id).trim());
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
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Botões rápidos Anterior / Próximo Condomínio */}
              {validCondominios.length > 1 && (
                <div className="inline-flex items-center border border-slate-200 rounded-lg bg-white overflow-hidden shrink-0">
                  <button
                    type="button"
                    disabled={activeCondoIndex <= 0}
                    onClick={() => {
                      if (activeCondoIndex > 0) {
                        setTargetCondominioId(String(validCondominios[activeCondoIndex - 1].id).trim());
                      }
                    }}
                    className="p-2 text-slate-500 hover:text-slate-900 hover:bg-slate-50 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                    title="Condomínio anterior"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <div className="w-px h-4 bg-slate-200" />
                  <button
                    type="button"
                    disabled={activeCondoIndex < 0 || activeCondoIndex >= validCondominios.length - 1}
                    onClick={() => {
                      if (activeCondoIndex >= 0 && activeCondoIndex < validCondominios.length - 1) {
                        setTargetCondominioId(String(validCondominios[activeCondoIndex + 1].id).trim());
                      }
                    }}
                    className="p-2 text-slate-500 hover:text-slate-900 hover:bg-slate-50 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                    title="Próximo condomínio"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Campo de Busca Instantânea */}
          <div className="relative flex-1 min-w-0">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={
                scopeMode === 'todos'
                  ? 'Buscar por fornecedor, CNPJ, condomínio, categoria ou ID da despesa...'
                  : 'Buscar por fornecedor, CNPJ, categoria, complemento ou ID...'
              }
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
        </div>

        {/* Segunda linha de filtros: Tipo (Fixa / Variável), Origem no Mês e Alternador de Layout (no modo Todos) */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-slate-100">
          <div className="flex flex-wrap items-center gap-2.5">
            {/* Filtro de Tipo: estritamente Fixa e Variável (sem Síndico) */}
            <div className="inline-flex items-center bg-slate-100 p-0.5 rounded-lg">
              {(
                [
                  { id: 'todas', label: 'Todas' },
                  { id: 'recorrente_fixa', label: 'Recorrente Fixa' },
                  { id: 'recorrente_variavel', label: 'Recorrente Variável' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setTypeFilter(opt.id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    typeFilter === opt.id
                      ? 'bg-white text-slate-900 font-semibold shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {/* Filtro de Origem no Mês */}
            <div className="inline-flex items-center bg-slate-100 p-0.5 rounded-lg">
              {(
                [
                  { id: 'todas', label: 'Pendentes + Lançadas' },
                  { id: 'pendente', label: 'Não lançadas' },
                  { id: 'lancada', label: 'Já lançadas' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setOrigemFilter(opt.id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    origemFilter === opt.id
                      ? 'bg-white text-slate-900 font-semibold shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Alternador de Visualização (Modo Todos os Condomínios) */}
          {scopeMode === 'todos' && (
            <div className="inline-flex items-center bg-slate-100 p-0.5 rounded-lg">
              <button
                type="button"
                onClick={() => setGlobalLayout('agrupado')}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
                  globalLayout === 'agrupado'
                    ? 'bg-white text-slate-900 font-semibold shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                <span>Agrupado por Fornecedor</span>
              </button>
              <button
                type="button"
                onClick={() => setGlobalLayout('lista')}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
                  globalLayout === 'lista'
                    ? 'bg-white text-slate-900 font-semibold shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <List className="w-3.5 h-3.5" />
                <span>Lista Plana</span>
              </button>
            </div>
          )}
        </div>
      </section>

      {/* Barra Contextual de Ações em Massa (visível apenas quando há itens selecionados) */}
      {selectedItems.length > 0 && (
        <section className="sticky top-2 z-20 bg-slate-900 text-white rounded-xl px-4 py-3 shadow-lg border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs sm:text-sm tabular-nums">
            <span className="font-bold">{selectedItems.length}</span>{' '}
            {selectedItems.length === 1 ? 'despesa selecionada' : 'despesas selecionadas'}
            <span className="text-slate-400 mx-1.5">·</span>
            <span className="text-slate-300">
              {selectedCondosCount} {selectedCondosCount === 1 ? 'condomínio' : 'condomínios'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {countEligibleForFixa > 0 && (
              <button
                type="button"
                onClick={() => openAuditModal('recorrente_fixa', selectedItems)}
                className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                Definir como Fixa ({countEligibleForFixa})
              </button>
            )}
            {countEligibleForVariavel > 0 && (
              <button
                type="button"
                onClick={() => openAuditModal('recorrente_variavel', selectedItems)}
                className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                Definir como Variável ({countEligibleForVariavel})
              </button>
            )}
            <button
              type="button"
              onClick={() => openAuditModal('extraordinaria', selectedItems)}
              className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Remover Recorrência ({selectedItems.length})</span>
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

      {/* Área Principal de Dados */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {/* Estado de Erro */}
        {apiError && !loading && (
          <div className="p-8 text-center space-y-3">
            <AlertTriangle className="w-8 h-8 text-rose-500 mx-auto" />
            <div>
              <p className="text-sm font-semibold text-slate-900">
                Não foi possível carregar as despesas recorrentes
              </p>
              <p className="text-xs text-slate-500 mt-1">{apiError}</p>
            </div>
            <button
              type="button"
              onClick={() => loadData(true)}
              className="px-4 py-2 text-xs font-semibold rounded-lg bg-slate-900 hover:bg-slate-800 text-white cursor-pointer"
            >
              Tentar novamente
            </button>
          </div>
        )}

        {/* Estado de Carregamento com Progresso Real + Skeletons apenas enquanto vazio */}
        {loading && (
          <div className={items.length > 0 ? 'px-5 py-3 bg-blue-50/40 border-b border-slate-200' : 'p-5 space-y-4'}>
            {loadProgress ? (
              <div className={items.length > 0 ? 'space-y-1.5' : 'space-y-2 pb-3 border-b border-slate-100'}>
                <div className="flex items-center justify-between text-xs gap-3">
                  <span className="font-semibold text-slate-800 inline-flex items-center gap-2">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600 shrink-0" />
                    <span>
                      {loadProgress.processed > 0
                        ? `Consultando ${loadProgress.processed} de ${loadProgress.total} condomínios...`
                        : `Preparando consulta de ${loadProgress.total} condomínios...`}
                    </span>
                  </span>
                  <span className="text-slate-500 truncate max-w-[280px]">
                    {loadProgress.currentName}
                  </span>
                </div>
                <div className="w-full h-1.5 bg-slate-200/80 rounded-full overflow-hidden">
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
            ) : items.length > 0 ? (
              <div className="flex items-center gap-2 text-xs font-medium text-slate-700">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600 shrink-0" />
                <span>Atualizando despesas recorrentes...</span>
              </div>
            ) : null}

            {items.length === 0 && (
              <div className="space-y-2">
                {Array.from({ length: 6 }).map((_, idx) => (
                  <div
                    key={idx}
                    className="h-11 rounded-lg bg-slate-100/80 animate-pulse flex items-center px-3 gap-4"
                  >
                    <div className="w-4 h-4 rounded bg-slate-200" />
                    <div className="h-3 bg-slate-200 rounded w-1/3" />
                    <div className="h-3 bg-slate-200 rounded w-1/5 ml-auto" />
                    <div className="h-3 bg-slate-200 rounded w-20" />
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Estado Vazio */}
        {!loading && !apiError && displayedItems.length === 0 && (
          <div className="p-10 text-center space-y-2.5">
            <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto" />
            <p className="text-sm font-semibold text-slate-900">
              Nenhuma despesa recorrente encontrada
            </p>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              {hasActiveFilters
                ? 'Nenhum registro corresponde aos filtros aplicados para este período.'
                : `Não há despesas marcadas como Recorrente Fixa ou Variável em ${formatMonthShort(monthRef)} para o escopo selecionado.`}
            </p>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setTypeFilter('todas');
                  setOrigemFilter('todas');
                }}
                className="mt-2 px-3.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Limpar filtros
              </button>
            )}
          </div>
        )}

        {/* VISÃO A: AGRUPADO POR FORNECEDOR (Todos os Condomínios) */}
        {!apiError && displayedItems.length > 0 && scopeMode === 'todos' && globalLayout === 'agrupado' && (
          <div>
            {/* Cabeçalho de Seleção Geral */}
            <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-3 text-xs text-slate-600">
              <label className="inline-flex items-center gap-2.5 cursor-pointer select-none font-medium text-slate-700">
                <IndeterminateCheckbox
                  checked={allVisibleSelected}
                  indeterminate={someVisibleSelected}
                  disabled={mutableDisplayedItems.length === 0}
                  onChange={toggleSelectAllVisible}
                  ariaLabel="Selecionar todas as despesas visíveis"
                />
                <span>
                  Selecionar todas visíveis ({mutableDisplayedItems.length})
                </span>
              </label>

              <span className="text-[11px] text-slate-500 tabular-nums">
                {supplierGroups.length}{' '}
                {supplierGroups.length === 1 ? 'fornecedor encontrado' : 'fornecedores encontrados'}
              </span>
            </div>

            <div className="divide-y divide-slate-100">
              {supplierGroups.map((group) => {
                const isExpanded = expandedSuppliers.has(group.fornecedorKey);
                const mutableGroupItems = group.items.filter((it) => it.canMutate);
                const selectedInGroupCount = mutableGroupItems.filter((it) =>
                  selectedUids.has(it.uid)
                ).length;
                const allGroupSelected =
                  mutableGroupItems.length > 0 &&
                  selectedInGroupCount === mutableGroupItems.length;
                const someGroupSelected =
                  selectedInGroupCount > 0 && selectedInGroupCount < mutableGroupItems.length;
                const groupEligibleFixa = mutableGroupItems.filter((it) =>
                  itemNeedsTypeChange(it, 'recorrente_fixa')
                ).length;
                const groupEligibleVar = mutableGroupItems.filter((it) =>
                  itemNeedsTypeChange(it, 'recorrente_variavel')
                ).length;

                return (
                  <div key={group.fornecedorKey} className="bg-white">
                    {/* Linha Cabeçalho do Fornecedor */}
                    <div
                      className={`px-4 py-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3 transition-colors ${
                        allGroupSelected || someGroupSelected ? 'bg-blue-50/40' : 'hover:bg-slate-50/80'
                      }`}
                    >
                      <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
                        <div className="pt-0.5 sm:pt-0 shrink-0">
                          <IndeterminateCheckbox
                            checked={allGroupSelected}
                            indeterminate={someGroupSelected}
                            disabled={mutableGroupItems.length === 0}
                            title={
                              mutableGroupItems.length === 0
                                ? 'Nenhum item elegível para alteração neste fornecedor'
                                : `Selecionar ${mutableGroupItems.length} ocorrências visíveis de ${group.fornecedorNome}`
                            }
                            onChange={() => toggleGroupSelection(group)}
                            ariaLabel={`Selecionar todas as ocorrências de ${group.fornecedorNome}`}
                          />
                        </div>

                        <button
                          type="button"
                          onClick={() => toggleExpandSupplier(group.fornecedorKey)}
                          className="flex items-start sm:items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                        >
                          <span className="p-0.5 text-slate-400 shrink-0 mt-0.5 sm:mt-0">
                            {isExpanded ? (
                              <ChevronDown className="w-4 h-4 text-slate-700" />
                            ) : (
                              <ChevronRight className="w-4 h-4" />
                            )}
                          </span>

                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                              <span className="text-sm font-semibold text-slate-900 truncate">
                                {group.fornecedorNome}
                              </span>
                              {group.cpfCnpj && (
                                <span className="text-[11px] font-mono tabular-nums text-slate-400">
                                  {group.cpfCnpj}
                                </span>
                              )}
                            </div>

                            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 tabular-nums">
                              <span className="font-medium text-slate-700">
                                {group.condominiosCount}{' '}
                                {group.condominiosCount === 1 ? 'condomínio' : 'condomínios'}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>
                                {group.items.length}{' '}
                                {group.items.length === 1 ? 'recorrência' : 'recorrências'}
                              </span>
                              {group.fixasCount > 0 && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="text-blue-700 font-medium">
                                    {group.fixasCount} {group.fixasCount === 1 ? 'fixa' : 'fixas'}
                                  </span>
                                </>
                              )}
                              {group.variaveisCount > 0 && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="text-amber-700 font-medium">
                                    {group.variaveisCount}{' '}
                                    {group.variaveisCount === 1 ? 'variável' : 'variáveis'}
                                  </span>
                                </>
                              )}
                              {group.valorTotal > 0 && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span>{formatCurrency(group.valorTotal)}</span>
                                </>
                              )}
                            </div>
                          </div>
                        </button>
                      </div>

                      {/* Ações Diretas no Nível do Fornecedor (abrem Modal de Auditoria) */}
                      <div className="flex flex-wrap items-center gap-1.5 pl-7 lg:pl-0 shrink-0">
                        {groupEligibleFixa > 0 && (
                          <button
                            type="button"
                            onClick={() => openAuditModal('recorrente_fixa', mutableGroupItems)}
                            className="px-2.5 py-1.5 text-[11px] font-semibold rounded-md border border-slate-200 text-blue-700 hover:bg-blue-50 hover:border-blue-200 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                            title="Definir todas as ocorrências visíveis deste fornecedor como Fixa"
                          >
                            Tornar Fixa
                          </button>
                        )}
                        {groupEligibleVar > 0 && (
                          <button
                            type="button"
                            onClick={() => openAuditModal('recorrente_variavel', mutableGroupItems)}
                            className="px-2.5 py-1.5 text-[11px] font-semibold rounded-md border border-slate-200 text-amber-700 hover:bg-amber-50 hover:border-amber-200 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                            title="Definir todas as ocorrências visíveis deste fornecedor como Variável"
                          >
                            Tornar Variável
                          </button>
                        )}
                        {mutableGroupItems.length > 0 && (
                          <button
                            type="button"
                            onClick={() => openAuditModal('extraordinaria', mutableGroupItems)}
                            className="px-2.5 py-1.5 text-[11px] font-semibold rounded-md border border-rose-200 text-rose-700 hover:bg-rose-50 transition-colors inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                            title="Remover recorrência de todas as ocorrências visíveis deste fornecedor"
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>Remover todas</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Sub-tabela Expandida com Cada Condomínio do Fornecedor */}
                    {isExpanded && (
                      <div className="bg-slate-50/70 border-t border-slate-100 overflow-x-auto">
                        <table className="w-full text-left border-collapse">
                          <thead>
                            <tr className="border-b border-slate-200/80 text-[11px] font-semibold text-slate-500">
                              <th className="py-2 pl-10 pr-2 w-12" />
                              <th className="py-2 px-3">Condomínio</th>
                              <th className="py-2 px-3">Categoria / Complemento</th>
                              <th className="py-2 px-3 whitespace-nowrap">Venc.</th>
                              <th className="py-2 px-3 text-right whitespace-nowrap">Valor</th>
                              <th className="py-2 px-3 whitespace-nowrap">Tipo</th>
                              <th className="py-2 pl-3 pr-4 text-right whitespace-nowrap">Ações</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200/60 text-xs">
                            {group.items.map((item) => {
                              const isChecked = selectedUids.has(item.uid);
                              const oppositeTipo: RecorrenciaControleTipo =
                                item.tipoRecorrencia === 'recorrente_fixa'
                                  ? 'recorrente_variavel'
                                  : 'recorrente_fixa';

                              return (
                                <tr
                                  key={item.uid}
                                  className={`transition-colors ${
                                    isChecked ? 'bg-blue-50/70' : 'hover:bg-white'
                                  }`}
                                >
                                  <td className="py-2.5 pl-10 pr-2 align-middle">
                                    {item.canMutate ? (
                                      <input
                                        type="checkbox"
                                        checked={isChecked}
                                        onChange={() => toggleItemSelection(item)}
                                        aria-label={`Selecionar despesa #${item.idDespesa} de ${item.condominioNome}`}
                                        className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-2 focus:ring-blue-500/40 cursor-pointer"
                                      />
                                    ) : (
                                      <span title={item.blockedReason}>
                                        <Lock className="w-3.5 h-3.5 text-slate-400" />
                                      </span>
                                    )}
                                  </td>
                                  <td className="py-2.5 px-3 align-middle">
                                    <div className="font-medium text-slate-800 truncate max-w-[260px]">
                                      <span className="font-mono tabular-nums text-[11px] text-slate-400 mr-1.5">
                                        #{item.idCondominio}
                                      </span>
                                      {item.condominioNome}
                                    </div>
                                    <div
                                      className="text-[11px] text-slate-400 tabular-nums mt-0.5"
                                      title={formatLinkedIdsDetailed(item)}
                                    >
                                      <span>{formatLinkedIdsCompact(item)}</span>
                                      <span className="mx-1.5">·</span>
                                      <span>
                                        {item.origemNoMes === 'pendente' ? 'Não lançada no mês' : 'Já lançada no mês'}
                                      </span>
                                    </div>
                                  </td>
                                  <td className="py-2.5 px-3 align-middle">
                                    <div className="text-slate-700 truncate max-w-[260px]">
                                      {item.descricaoConta || item.contaContabil || '—'}
                                    </div>
                                    {item.complemento && (
                                      <div className="text-[11px] text-slate-400 truncate max-w-[260px]">
                                        {item.complemento}
                                      </div>
                                    )}
                                  </td>
                                  <td className="py-2.5 px-3 align-middle tabular-nums text-slate-600 whitespace-nowrap">
                                    Dia {String(item.diaVencimento).padStart(2, '0')}
                                  </td>
                                  <td className="py-2.5 px-3 align-middle text-right font-mono tabular-nums text-slate-800 whitespace-nowrap">
                                    {item.valor > 0 ? formatCurrency(item.valor) : '—'}
                                  </td>
                                  <td className="py-2.5 px-3 align-middle whitespace-nowrap">
                                    <span
                                      className={`font-semibold ${
                                        item.tipoRecorrencia === 'recorrente_fixa'
                                          ? 'text-blue-700'
                                          : 'text-amber-700'
                                      }`}
                                    >
                                      {getTipoLabel(item.tipoRecorrencia)}
                                    </span>
                                  </td>
                                  <td className="py-2.5 pl-3 pr-4 align-middle text-right whitespace-nowrap">
                                    {item.canMutate ? (
                                      <div className="inline-flex items-center gap-1.5">
                                        <button
                                          type="button"
                                          onClick={() => openAuditModal(oppositeTipo, [item])}
                                          className="px-2 py-1 text-[11px] font-medium rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 inline-flex items-center gap-1 cursor-pointer"
                                          title={`Alterar para Recorrente ${getTipoLabel(oppositeTipo)}`}
                                        >
                                          <ArrowLeftRight className="w-3 h-3 text-slate-400" />
                                          <span>{getTipoLabel(oppositeTipo)}</span>
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => openAuditModal('extraordinaria', [item])}
                                          className="px-2 py-1 text-[11px] font-medium rounded-md border border-rose-200 bg-white text-rose-700 hover:bg-rose-50 inline-flex items-center gap-1 cursor-pointer"
                                          title="Remover recorrência (Não Recorrente)"
                                        >
                                          <Trash2 className="w-3 h-3" />
                                          <span>Remover</span>
                                        </button>
                                      </div>
                                    ) : (
                                      <span className="text-[11px] text-slate-400" title={item.blockedReason}>
                                        Bloqueado
                                      </span>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* VISÃO B: GRADE PLANA (Por Condomínio OU Todos os Condomínios > Lista Plana) */}
        {!apiError &&
          displayedItems.length > 0 &&
          (scopeMode === 'condominio' || globalLayout === 'lista') && (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                    <th className="py-2.5 pl-4 pr-2 w-10">
                      <IndeterminateCheckbox
                        checked={allVisibleSelected}
                        indeterminate={someVisibleSelected}
                        disabled={mutableDisplayedItems.length === 0}
                        onChange={toggleSelectAllVisible}
                        ariaLabel="Selecionar todas as despesas visíveis"
                      />
                    </th>
                    <th className="py-2.5 px-3">Fornecedor & Categoria</th>
                    {scopeMode === 'todos' && <th className="py-2.5 px-3">Condomínio</th>}
                    <th className="py-2.5 px-3 whitespace-nowrap">Venc.</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">Valor</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Tipo Atual</th>
                    <th className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {displayedItems.map((item) => {
                    const isChecked = selectedUids.has(item.uid);
                    const oppositeTipo: RecorrenciaControleTipo =
                      item.tipoRecorrencia === 'recorrente_fixa'
                        ? 'recorrente_variavel'
                        : 'recorrente_fixa';

                    return (
                      <tr
                        key={item.uid}
                        className={`transition-colors ${
                          isChecked ? 'bg-blue-50/50' : 'hover:bg-slate-50/80'
                        }`}
                      >
                        <td className="py-2.5 pl-4 pr-2 align-middle">
                          {item.canMutate ? (
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => toggleItemSelection(item)}
                              aria-label={`Selecionar ${item.fornecedor} (#${item.idDespesa})`}
                              className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-2 focus:ring-blue-500/40 cursor-pointer"
                            />
                          ) : (
                            <span title={item.blockedReason}>
                              <Lock className="w-3.5 h-3.5 text-slate-400" />
                            </span>
                          )}
                        </td>

                        <td className="py-2.5 px-3 align-middle">
                          <div className="font-semibold text-slate-900 truncate max-w-[320px]">
                            {item.fornecedor}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                            <span className="truncate max-w-[240px]">
                              {item.descricaoConta || item.contaContabil || 'Sem categoria'}
                            </span>
                            {item.complemento && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="truncate max-w-[200px] text-slate-400">
                                  {item.complemento}
                                </span>
                              </>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-400 tabular-nums mt-0.5 flex flex-wrap items-center gap-x-1.5">
                            <span title={formatLinkedIdsDetailed(item)}>
                              {formatLinkedIdsCompact(item)}
                            </span>
                            {item.cpfCnpj && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono">{item.cpfCnpj}</span>
                              </>
                            )}
                            <span aria-hidden="true">·</span>
                            <span>
                              {item.origemNoMes === 'pendente' ? 'Não lançada' : 'Lançada no mês'}
                            </span>
                          </div>
                        </td>

                        {scopeMode === 'todos' && (
                          <td className="py-2.5 px-3 align-middle">
                            <div className="font-medium text-slate-800 truncate max-w-[240px]">
                              {item.condominioNome}
                            </div>
                            <div className="text-[11px] font-mono tabular-nums text-slate-400">
                              Cond. #{item.idCondominio}
                            </div>
                          </td>
                        )}

                        <td className="py-2.5 px-3 align-middle tabular-nums text-slate-600 whitespace-nowrap">
                          Dia {String(item.diaVencimento).padStart(2, '0')}
                        </td>

                        <td className="py-2.5 px-3 align-middle text-right font-mono tabular-nums text-slate-800 whitespace-nowrap">
                          {item.valor > 0 ? formatCurrency(item.valor) : '—'}
                        </td>

                        <td className="py-2.5 px-3 align-middle whitespace-nowrap">
                          <span
                            className={`font-semibold ${
                              item.tipoRecorrencia === 'recorrente_fixa'
                                ? 'text-blue-700'
                                : 'text-amber-700'
                            }`}
                          >
                            {item.tipoRecorrencia === 'recorrente_fixa'
                              ? 'Recorrente Fixa'
                              : 'Recorrente Variável'}
                          </span>
                        </td>

                        <td className="py-2.5 pl-3 pr-4 align-middle text-right whitespace-nowrap">
                          {item.canMutate ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => openAuditModal(oppositeTipo, [item])}
                                className="px-2.5 py-1.5 text-[11px] font-medium rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 inline-flex items-center gap-1 transition-colors cursor-pointer"
                                title={`Alterar para Recorrente ${getTipoLabel(oppositeTipo)}`}
                              >
                                <ArrowLeftRight className="w-3 h-3 text-slate-400" />
                                <span>{getTipoLabel(oppositeTipo)}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => openAuditModal('extraordinaria', [item])}
                                className="px-2.5 py-1.5 text-[11px] font-medium rounded-md border border-rose-200 bg-white text-rose-700 hover:bg-rose-50 inline-flex items-center gap-1 transition-colors cursor-pointer"
                                title="Remover recorrência (Não Recorrente)"
                              >
                                <Trash2 className="w-3 h-3" />
                                <span>Remover</span>
                              </button>
                            </div>
                          ) : (
                            <span
                              className="text-[11px] text-slate-400 inline-flex items-center gap-1"
                              title={item.blockedReason}
                            >
                              <Lock className="w-3 h-3" />
                              <span>Bloqueado</span>
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
      </section>

      {/* Modal de Revisão Auditável e Execução Segura (1 a 1) */}
      {auditModal.isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-slate-950/55 backdrop-blur-2xs"
            onClick={closeAuditModal}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="audit-modal-title"
            className="relative z-10 w-full max-w-2xl bg-white rounded-2xl shadow-2xl border border-slate-200 flex flex-col max-h-[88vh] overflow-hidden"
          >
            {/* Header do Modal */}
            <div className="px-5 py-4 border-b border-slate-100 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2
                  id="audit-modal-title"
                  className="text-base font-bold text-slate-900 flex items-center gap-2"
                >
                  <ShieldCheck
                    className={`w-4 h-4 shrink-0 ${
                      actionMeta.isDestructive ? 'text-rose-600' : 'text-blue-600'
                    }`}
                  />
                  <span>{actionMeta.title}</span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {actionMeta.description}{' '}
                  <span className="font-mono text-[11px] text-slate-600">
                    ({actionMeta.apiCode})
                  </span>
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
              {/* FASE 1: REVISÃO EXPLÍCITA ANTES DO DISPARO */}
              {auditModal.status === 'review' && (
                <>
                  <div
                    className={`rounded-xl border p-3.5 text-xs space-y-1 ${
                      actionMeta.isDestructive
                        ? 'bg-rose-50/70 border-rose-200 text-rose-900'
                        : 'bg-slate-50 border-slate-200 text-slate-700'
                    }`}
                  >
                    <p className="font-semibold tabular-nums">
                      Resumo do disparo: {modalIncludedItems.length}{' '}
                      {modalIncludedItems.length === 1 ? 'recorrência' : 'recorrências'} (
                      {modalTotalLinkedCount}{' '}
                      {modalTotalLinkedCount === 1 ? 'lançamento ativo' : 'lançamentos ativos'}) em{' '}
                      {modalIncludedCondosCount}{' '}
                      {modalIncludedCondosCount === 1 ? 'condomínio' : 'condomínios'}.
                    </p>
                    <p className="text-[11px] opacity-85">
                      {actionMeta.isDestructive
                        ? 'Todos os lançamentos ativos vinculados listados abaixo serão alterados para Não recorrente (0) com pré-verificação (Condomínio + ID + Fornecedor), e as projeções dos meses seguintes serão revalidadas para impedir que o item volte a aparecer em "Despesas não lançadas".'
                        : 'Cada lançamento vinculado será validado individualmente na Superlógica (Condomínio + ID da Despesa + Fornecedor) antes de gravar. Desmarque abaixo qualquer item que não queira alterar.'}
                    </p>
                  </div>

                  <div className="border border-slate-200 rounded-xl overflow-hidden">
                    <div className="bg-slate-50 px-3.5 py-2 border-b border-slate-200 flex items-center justify-between text-[11px] font-semibold text-slate-500">
                      <span>Itens incluídos neste disparo ({modalIncludedItems.length} de {auditModal.snapshotItems.length})</span>
                      <span>Alteração</span>
                    </div>
                    <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
                      {auditModal.snapshotItems.map((item) => {
                        const included = auditModal.includedUids.has(item.uid);
                        return (
                          <label
                            key={item.uid}
                            className={`px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs cursor-pointer transition-colors ${
                              included ? 'bg-white hover:bg-slate-50' : 'bg-slate-50/70 opacity-55'
                            }`}
                          >
                            <div className="flex items-start gap-2.5 min-w-0 flex-1">
                              <input
                                type="checkbox"
                                checked={included}
                                onChange={() => toggleModalItemIncluded(item.uid)}
                                className="mt-0.5 w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-2 focus:ring-blue-500/40 cursor-pointer shrink-0"
                              />
                              <div className="min-w-0">
                                <div className="font-semibold text-slate-900 truncate">
                                  {item.fornecedor}
                                </div>
                                <div className="text-[11px] text-slate-500 tabular-nums truncate">
                                  Cond. #{item.idCondominio} · {item.condominioNome}
                                </div>
                                <div className="text-[11px] text-slate-400 tabular-nums truncate">
                                  IDs vinculados: {formatLinkedIdsDetailed(item)}
                                </div>
                              </div>
                            </div>

                            <div className="text-[11px] whitespace-nowrap shrink-0 tabular-nums">
                              <span className="text-slate-500">
                                {getTipoLabel(item.tipoRecorrencia)}
                              </span>
                              <span className="mx-1.5 text-slate-400">→</span>
                              <span
                                className={`font-semibold ${
                                  actionMeta.isDestructive
                                    ? 'text-rose-700'
                                    : auditModal.targetAction === 'recorrente_fixa'
                                    ? 'text-blue-700'
                                    : 'text-amber-700'
                                }`}
                              >
                                {actionMeta.shortLabel}
                              </span>
                            </div>
                          </label>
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
                        Processando {auditModal.progress.current} de {auditModal.progress.total}...
                      </span>
                    </span>
                    <span className="text-slate-500 tabular-nums">
                      {auditModal.progress.total > 0
                        ? Math.round((auditModal.progress.current / auditModal.progress.total) * 100)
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
                            ? Math.round((auditModal.progress.current / auditModal.progress.total) * 100)
                            : 0
                        }%`,
                      }}
                    />
                  </div>

                  <div className="grid grid-cols-3 gap-2.5 text-center">
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 py-2 px-2">
                      <div className="text-sm font-bold text-emerald-700 tabular-nums">
                        {auditModal.succeeded.length}
                      </div>
                      <div className="text-[10px] font-medium text-emerald-800">Confirmados</div>
                    </div>
                    <div className="rounded-lg border border-amber-200 bg-amber-50/70 py-2 px-2">
                      <div className="text-sm font-bold text-amber-700 tabular-nums">
                        {auditModal.blocked.length}
                      </div>
                      <div className="text-[10px] font-medium text-amber-800">Bloqueados</div>
                    </div>
                    <div className="rounded-lg border border-rose-200 bg-rose-50/70 py-2 px-2">
                      <div className="text-sm font-bold text-rose-700 tabular-nums">
                        {auditModal.failed.length}
                      </div>
                      <div className="text-[10px] font-medium text-rose-800">Falhas</div>
                    </div>
                  </div>

                  <p className="text-xs text-slate-600 truncate">
                    Validando e gravando: <strong>{auditModal.progress.currentLabel}</strong>
                  </p>
                  <p className="text-[11px] text-slate-400">
                    Aguarde a conclusão. Cada despesa é pré-verificada e revalidada na Superlógica
                    após a gravação, mantendo execução sequencial dentro de cada condomínio.
                  </p>
                </div>
              )}

              {/* FASE 3: RELATÓRIO AUDITÁVEL PÓS-EXECUÇÃO */}
              {auditModal.status === 'done' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-3 gap-3 text-center">
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3">
                      <div className="text-lg font-bold text-emerald-700 tabular-nums">
                        {auditModal.succeeded.length}
                      </div>
                      <div className="text-[11px] font-medium text-emerald-800">Confirmados</div>
                    </div>
                    <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3">
                      <div className="text-lg font-bold text-amber-700 tabular-nums">
                        {auditModal.blocked.length}
                      </div>
                      <div className="text-[11px] font-medium text-amber-800">
                        Bloqueados (Segurança)
                      </div>
                    </div>
                    <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-3">
                      <div className="text-lg font-bold text-rose-700 tabular-nums">
                        {auditModal.failed.length}
                      </div>
                      <div className="text-[11px] font-medium text-rose-800">Falhas da API</div>
                    </div>
                  </div>

                  {auditModal.blocked.length > 0 && (
                    <div className="border border-amber-200 rounded-xl overflow-hidden">
                      <div className="px-3.5 py-2 bg-amber-50 text-xs font-semibold text-amber-900 flex items-center gap-1.5">
                        <ShieldAlert className="w-3.5 h-3.5" />
                        <span>Bloqueados pela pré-verificação (nenhuma escrita enviada)</span>
                      </div>
                      <div className="divide-y divide-amber-100 max-h-40 overflow-y-auto text-xs">
                        {auditModal.blocked.map((entry) => (
                          <div key={entry.item.uid} className="px-3.5 py-2 space-y-0.5">
                            <div className="font-semibold text-slate-900">
                              {entry.item.fornecedor} · Cond. #{entry.item.idCondominio} · Despesa #
                              {entry.item.idDespesa || '?'}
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
                      <div className="divide-y divide-rose-100 max-h-40 overflow-y-auto text-xs">
                        {auditModal.failed.map((entry) => (
                          <div key={entry.item.uid} className="px-3.5 py-2 space-y-0.5">
                            <div className="font-semibold text-slate-900">
                              {entry.item.fornecedor} · Cond. #{entry.item.idCondominio} · Despesa #
                              {entry.item.idDespesa}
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
                          <span>Confirmados na Superlógica</span>
                        </span>
                        <span className="text-[11px] font-medium tabular-nums text-emerald-700">
                          {doneTotalUpdatedIds}{' '}
                          {doneTotalUpdatedIds === 1 ? 'lançamento atualizado' : 'lançamentos atualizados'}
                        </span>
                      </div>
                      <div className="divide-y divide-emerald-100 max-h-40 overflow-y-auto text-xs bg-white">
                        {auditModal.succeeded.map((entry) => (
                          <div key={entry.item.uid} className="px-3.5 py-2 space-y-0.5">
                            <div className="font-semibold text-slate-900">
                              {entry.item.fornecedor} · Cond. #{entry.item.idCondominio}
                            </div>
                            <div className="text-[11px] text-slate-500 tabular-nums">
                              IDs confirmados:{' '}
                              {entry.updatedIds && entry.updatedIds.length > 0
                                ? entry.updatedIds.map((id) => `#${id}`).join(', ')
                                : `#${entry.item.idDespesa}`}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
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
                    disabled={modalIncludedItems.length === 0}
                    onClick={handleConfirmExecution}
                    className={`px-4 py-2 text-xs font-semibold rounded-lg text-white transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                      actionMeta.isDestructive
                        ? 'bg-rose-600 hover:bg-rose-700'
                        : 'bg-blue-600 hover:bg-blue-700'
                    }`}
                  >
                    {actionMeta.confirmLabel} ({modalIncludedItems.length})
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
    </div>
  );
};
