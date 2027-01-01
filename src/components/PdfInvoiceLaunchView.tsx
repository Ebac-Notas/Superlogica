import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  Upload,
  FileText,
  Pause,
  Play,
  RefreshCw,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  UserPlus,
  Link2,
  Sparkles,
  Send,
  Search,
  ChevronDown,
  ChevronUp,
  Layers,
  Check,
  X,
  BookOpen,
} from 'lucide-react';
import {
  CondominioItem,
  ContaAnalitica,
  DespesaItem,
  FavorecidoItem,
  FORMAS_PAGAMENTO,
  GRUPOS_SALDO,
  ImpostoItem,
  TIPOS_DOCUMENTO,
} from '../types';
import {
  fetchAllFavorecidosCatalog,
  fetchContasAnaliticas,
  fetchDespesas,
  fetchImpostos,
  getCachedFavorecidosCatalog,
  isValidAnalyticalAccountCode,
  submitDespesa,
  subscribeFavorecidosCatalog,
} from '../lib/superlogica';
import {
  ensureComplementoHistoryLoaded,
  getAccountSuggestionsForSupplier,
  getComplementoIndexVersion,
  getComplementoSuggestionsForAccount,
  isComplementoHistoryLoading,
  recordComplementoUsage,
  recordSupplierAccountUsage,
  subscribeComplementoHistory,
} from '../lib/complementoHistoryService';
import { PageHeader, SoftBadge } from './ui/DesignSystem';
import {
  CLASSIFICACOES_TRIBUTARIAS,
  NATUREZA_RENDIMENTO_PCC_PADRAO,
  NATUREZAS_RENDIMENTO,
  SERVICOS_PRESTADOS,
  calcularVencimentoRetencao,
  isImpostoInss,
  isImpostoPcc,
} from '../lib/tributacaoData';
import {
  extractCondominioCode3,
  filterAndSortCondominios,
  normalizeSearchText,
} from '../lib/stringUtils';
import { formatSupplierNamePtBr } from '../lib/cnpjLookup';
import {
  DraftParcelaRow,
  DraftRetencaoRow,
  PdfExtractionMode,
  PdfLaunchDraft,
  PdfLaunchItem,
  buildDraftFromItemData,
  createInitialEmptyItem,
  extractInvoicePdf,
  formatConfidencePercent,
  formatLinhaDigitavelDisplay,
  formatNumberPtBr,
  getAllBoletosForItem,
  matchCondominioFromExtraction,
  matchFavorecidoFromExtraction,
  normalizeDocNumber,
  onlyDigits,
  parseMoneyPtBr,
  reapplyRulesToLocalItem,
  reconcileAndSortPdfQueue,
  sortPdfQueueByCondoCode,
} from '../lib/pdfInvoiceService';
import type {
  ExtractionOrigin,
  PdfLayoutRuleRecord,
} from '../lib/pdfDeterministicExtractor';
import {
  deleteLayoutRule,
  deleteLearningQueueItem,
  fetchActiveLayoutRules,
  fetchLearningQueue,
  saveOperatorLearnedRule,
  toggleLayoutRuleActive,
  triggerCloudAiInstructorBatch,
  type PdfLearningQueueRecord,
} from '../lib/pdfLayoutMemoryService';
import { AccountCombobox } from './AccountCombobox';
import { ComplementoInput } from './ComplementoInput';
import { MaskedDateInput } from './MaskedDateInput';
import { PdfLayoutLearningDrawer } from './PdfLayoutLearningDrawer';
import { PdfPreviewPane, PdfTabDocument } from './PdfPreviewPane';
import { QuickRegisterSupplierModal } from './QuickRegisterSupplierModal';

interface PdfInvoiceLaunchViewProps {
  sessionToken: string;
  condominios: CondominioItem[];
  onExpenseCreated?: (condominioId: string) => void;
}

type QueueFilterTab = 'todos' | 'pendentes' | 'pendencia' | 'lancados';

const DEFAULT_IMPOSTOS: ImpostoItem[] = [
  { id: '2', nome: '1. ISS' },
  { id: '3', nome: '2. PIS/COFINS/CSLL' },
  { id: '1', nome: '3. INSS' },
  { id: '5', nome: '4. IRRF' },
];

function distributeNetEvenly(total: number, count: number): number[] {
  if (count <= 0) return [];
  const totalCents = Math.max(0, Math.round(total * 100));
  const baseCents = Math.floor(totalCents / count);
  const remainder = totalCents - baseCents * count;
  return Array.from({ length: count }, (_, idx) => (baseCents + (idx === 0 ? remainder : 0)) / 100);
}

function addMonthsIso(isoDate: string, months: number): string {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return isoDate;
  const year = Number(m[1]);
  const monthIdx = Number(m[2]) - 1;
  const day = Number(m[3]);
  const total = year * 12 + monthIdx + months;
  const ty = Math.floor(total / 12);
  const tm = total % 12;
  const maxDay = new Date(ty, tm + 1, 0).getDate();
  return `${ty}-${String(tm + 1).padStart(2, '0')}-${String(Math.min(day, maxDay)).padStart(2, '0')}`;
}

function formatImpostoOptionLabel(imp: ImpostoItem): string {
  const nome = (imp.nome || '').trim();
  if (/^\d+(\.\d+)*\s*[-.]/.test(nome)) return nome;
  return `${imp.id}. ${nome}`;
}

function formatExtractionOriginShort(origin?: ExtractionOrigin): string {
  switch (origin) {
    case 'regra_layout':
      return 'Layout aprendido';
    case 'ocr_local':
      return 'OCR local';
    case 'ia_fallback':
      return 'IA (fallback)';
    case 'parser_local':
    default:
      return 'Leitura local';
  }
}

export const PdfInvoiceLaunchView: React.FC<PdfInvoiceLaunchViewProps> = ({
  sessionToken,
  condominios,
  onExpenseCreated,
}) => {
  const [queue, setQueue] = useState<PdfLaunchItem[]>([]);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [filterTab, setFilterTab] = useState<QueueFilterTab>('todos');
  const [queueCollapsed, setQueueCollapsed] = useState<boolean>(false);
  const [isPaused, setIsPaused] = useState<boolean>(false);
  const [isDragOver, setIsDragOver] = useState<boolean>(false);

  // Catálogos reais do Superlógica
  const [favorecidosCatalog, setFavorecidosCatalog] = useState<FavorecidoItem[]>(() =>
    getCachedFavorecidosCatalog()
  );
  const [impostosList, setImpostosList] = useState<ImpostoItem[]>(DEFAULT_IMPOSTOS);
  const [contasByCondo, setContasByCondo] = useState<Record<string, ContaAnalitica[]>>({});
  const [loadingContasCondoId, setLoadingContasCondoId] = useState<string | null>(null);
  const [historyVersion, setHistoryVersion] = useState<number>(() => getComplementoIndexVersion());

  // Verificação real de duplicidade por condomínio+competência
  const [despesasCacheByKey, setDespesasCacheByKey] = useState<Record<string, DespesaItem[]>>({});
  const fetchedDupKeysRef = useRef<Set<string>>(new Set());

  // Estados de formulário/UI
  const [condoSearch, setCondoSearch] = useState<string>('');
  const [condoPickerOpen, setCondoPickerOpen] = useState<boolean>(false);
  const [supplierSearch, setSupplierSearch] = useState<string>('');
  const [supplierPickerOpen, setSupplierPickerOpen] = useState<boolean>(false);
  const [showTributacao, setShowTributacao] = useState<boolean>(false);
  const [manualLinkTargetNfId, setManualLinkTargetNfId] = useState<string>('');
  const [quickSupplierModalOpen, setQuickSupplierModalOpen] = useState<boolean>(false);
  const [parcelasCountInput, setParcelasCountInput] = useState<string>('');

  const [submitting, setSubmitting] = useState<boolean>(false);
  const [submitFeedback, setSubmitFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  // Memória compartilhada de layouts e fila da IA Instrutora (Supabase)
  const [layoutDrawerOpen, setLayoutDrawerOpen] = useState<boolean>(false);
  const [layoutRules, setLayoutRules] = useState<PdfLayoutRuleRecord[]>([]);
  const [learningQueue, setLearningQueue] = useState<PdfLearningQueueRecord[]>([]);
  const [loadingLayoutMemory, setLoadingLayoutMemory] = useState<boolean>(false);
  const [processingLearningQueue, setProcessingLearningQueue] = useState<boolean>(false);
  const [layoutDrawerFeedback, setLayoutDrawerFeedback] = useState<{
    type: 'success' | 'info' | 'error';
    message: string;
  } | null>(null);
  const autoInstructorTriggeredRef = useRef<boolean>(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const uploadOrderSeqRef = useRef<number>(1);
  const inFlightIdsRef = useRef<Set<string>>(new Set());
  const pendingHighPrecisionIdsRef = useRef<Set<string>>(new Set());
  const [workerTick, setWorkerTick] = useState<number>(0);
  const condoPickerRef = useRef<HTMLDivElement | null>(null);
  const supplierPickerRef = useRef<HTMLDivElement | null>(null);

  const layoutRulesRef = useRef<PdfLayoutRuleRecord[]>(layoutRules);
  layoutRulesRef.current = layoutRules;

  // Refs atualizados para o worker de extração
  const condominiosRef = useRef<CondominioItem[]>(condominios);
  condominiosRef.current = condominios;
  const favorecidosRef = useRef<FavorecidoItem[]>(favorecidosCatalog);
  favorecidosRef.current = favorecidosCatalog;
  const impostosRef = useRef<ImpostoItem[]>(impostosList);
  impostosRef.current = impostosList;

  // Limpa objectUrls ao desmontar
  const allUrlsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    return () => {
      allUrlsRef.current.forEach((url) => {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore
        }
      });
      allUrlsRef.current.clear();
    };
  }, []);

  // Carrega catálogos reais do Superlógica (fornecedores + impostos)
  useEffect(() => {
    if (!sessionToken) return;
    fetchAllFavorecidosCatalog(sessionToken)
      .then((list) => {
        if (list && list.length > 0) setFavorecidosCatalog(list);
      })
      .catch(() => {});

    fetchImpostos(sessionToken)
      .then((res) => {
        if (res.impostos && res.impostos.length > 0) {
          setImpostosList(res.impostos);
        }
      })
      .catch(() => {});

    const unsubFav = subscribeFavorecidosCatalog(() => {
      setFavorecidosCatalog(getCachedFavorecidosCatalog());
    });
    const unsubHist = subscribeComplementoHistory(() => {
      setHistoryVersion(getComplementoIndexVersion());
    });

    return () => {
      unsubFav();
      unsubHist();
    };
  }, [sessionToken]);

  const refreshLayoutMemory = useCallback(async (forceRules = true) => {
    setLoadingLayoutMemory(true);
    try {
      const [rules, qItems] = await Promise.all([
        fetchActiveLayoutRules(forceRules),
        fetchLearningQueue(),
      ]);
      setLayoutRules(rules);
      setLearningQueue(qItems);
      return { rules, qItems };
    } finally {
      setLoadingLayoutMemory(false);
    }
  }, []);

  // Carrega regras de layout do Supabase e dispara tentativa silenciosa se houver itens vencidos na fila
  useEffect(() => {
    if (!sessionToken) return;
    let cancelled = false;
    refreshLayoutMemory(true)
      .then((res) => {
        if (cancelled || !res || autoInstructorTriggeredRef.current) return;
        const nowMs = Date.now();
        const hasDue = res.qItems.some(
          (q) =>
            q.status === 'pendente' &&
            q.attempts < q.max_attempts &&
            new Date(q.next_retry_at).getTime() <= nowMs
        );
        if (hasDue) {
          autoInstructorTriggeredRef.current = true;
          void triggerCloudAiInstructorBatch(sessionToken, { maxItems: 2 }).then(() => {
            if (!cancelled) void refreshLayoutMemory(true);
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [sessionToken, refreshLayoutMemory]);

  // Fecha dropdowns ao clicar fora
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (condoPickerRef.current && !condoPickerRef.current.contains(e.target as Node)) {
        setCondoPickerOpen(false);
      }
      if (supplierPickerRef.current && !supplierPickerRef.current.contains(e.target as Node)) {
        setSupplierPickerOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Item atualmente selecionado
  const selectedItem = useMemo(
    () => queue.find((it) => it.id === selectedItemId) || queue[0] || null,
    [queue, selectedItemId]
  );

  // Garante seleção válida quando a fila muda
  useEffect(() => {
    if (!queue.length) {
      setSelectedItemId(null);
      return;
    }
    if (!selectedItemId || !queue.some((it) => it.id === selectedItemId)) {
      setSelectedItemId(queue[0].id);
    }
  }, [queue, selectedItemId]);

  // Limpa feedback ao trocar de item
  useEffect(() => {
    setSubmitFeedback(null);
    setManualLinkTargetNfId('');
  }, [selectedItem?.id]);

  // Carrega plano de contas analíticas + histórico real de sugestões do condomínio selecionado
  const activeCondominioId = selectedItem?.draft.condominioId || '';
  useEffect(() => {
    if (!sessionToken || !activeCondominioId || activeCondominioId === '-1') return;

    if (!contasByCondo[activeCondominioId]) {
      setLoadingContasCondoId(activeCondominioId);
      fetchContasAnaliticas(sessionToken, '0', activeCondominioId)
        .then((res) => {
          setContasByCondo((prev) => ({
            ...prev,
            [activeCondominioId]: res.contas || [],
          }));
        })
        .catch(() => {
          setContasByCondo((prev) => ({ ...prev, [activeCondominioId]: [] }));
        })
        .finally(() => {
          setLoadingContasCondoId((curr) => (curr === activeCondominioId ? null : curr));
        });
    }

    ensureComplementoHistoryLoaded(sessionToken, activeCondominioId).catch(() => {});
  }, [sessionToken, activeCondominioId, contasByCondo]);

  // Verificação real de duplicidade (carrega despesas do mês do vencimento/emissão do condomínio ativo)
  const dupRefDate =
    selectedItem?.draft.vencimento ||
    selectedItem?.draft.parcelas[0]?.vencimento ||
    selectedItem?.draft.dataEmissao ||
    '';
  const dupCompetenciaKey =
    activeCondominioId && dupRefDate && /^\d{4}-\d{2}/.test(dupRefDate)
      ? `${activeCondominioId}::${dupRefDate.slice(0, 7)}`
      : '';

  useEffect(() => {
    if (!sessionToken || !dupCompetenciaKey) return;
    if (fetchedDupKeysRef.current.has(dupCompetenciaKey)) return;
    fetchedDupKeysRef.current.add(dupCompetenciaKey);

    const [condoId, yearMonth] = dupCompetenciaKey.split('::');
    const [yStr, mStr] = yearMonth.split('-');
    const year = Number(yStr);
    const month = Number(mStr);
    if (!year || !month) return;

    const firstDay = new Date(year, month - 2, 1);
    const lastDay = new Date(year, month + 1, 0);
    const toIso = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

    fetchDespesas(sessionToken, condoId, {
      comStatus: 'todas',
      filtrarpor: 'vencimento',
      dtInicio: toIso(firstDay),
      dtFim: toIso(lastDay),
      itensPorPagina: 50,
      fetchAllPages: true,
      maxPages: 6,
    })
      .then((res) => {
        setDespesasCacheByKey((prev) => ({
          ...prev,
          [dupCompetenciaKey]: res.despesas || [],
        }));
      })
      .catch(() => {});
  }, [sessionToken, dupCompetenciaKey]);

  // Worker de extração individual: pipeline determinística local por padrão (sem IA);
  // fallback via IA somente quando o operador clica explicitamente em "Reextrair com IA"
  const processQueueItem = useCallback(
    async (item: PdfLaunchItem, mode: PdfExtractionMode) => {
      inFlightIdsRef.current.add(item.id);
      const isAiFallback = mode === 'high_precision';

      setQueue((prev) =>
        prev.map((it) =>
          it.id === item.id
            ? {
                ...it,
                status: 'extraindo',
                errorMessage: undefined,
                extractionModeUsed: mode,
                extractionStageLabel: isAiFallback
                  ? 'Consultando IA (fallback manual)...'
                  : 'Lendo texto posicional do PDF...',
              }
            : it
        )
      );

      try {
        const result = await extractInvoicePdf({
          sessionToken,
          file: item.file,
          condominios: condominiosRef.current,
          mode,
          forceAiFallback: isAiFallback,
          onProgress: (stageLabel) => {
            setQueue((prev) =>
              prev.map((it) =>
                it.id === item.id && it.status === 'extraindo'
                  ? { ...it, extractionStageLabel: stageLabel }
                  : it
              )
            );
          },
        });

        setQueue((prev) => {
          const updated = prev.map((it) => {
            if (it.id !== item.id) return it;

            if (!result || !result.success || !result.data) {
              return {
                ...it,
                status: 'erro' as const,
                extractionStageLabel: undefined,
                errorMessage:
                  result?.error || 'Falha ao extrair dados deste PDF.',
                extractionSource: result?.source,
                extractionModel: result?.model,
              };
            }

            const extraction = result.data;
            const { condominio, codigo3 } = matchCondominioFromExtraction(
              extraction,
              condominiosRef.current
            );
            const matchedFav = matchFavorecidoFromExtraction(
              extraction,
              favorecidosRef.current
            );
            const resolvedCondoId = condominio?.id || it.draft.condominioId || '';
            const built = buildDraftFromItemData({
              extraction,
              linkedBoletos: it.linkedBoletos,
              condominioId: resolvedCondoId,
              matchedFavorecido: matchedFav,
              impostosList: impostosRef.current,
              existingDraft: it.draft.dirty ? it.draft : undefined,
            });

            return {
              ...it,
              extraction,
              extractionSource: result.source,
              extractionOrigin: result.extractionOrigin || (isAiFallback ? 'ia_fallback' : 'parser_local'),
              extractionStageLabel: undefined,
              extractionModel: result.model,
              extractionModeUsed: mode,
              matchedRuleId: result.matchedRule?.id,
              matchedRuleName: result.matchedRule?.layout_name,
              layoutFingerprint: result.docMap?.layoutFingerprint || it.layoutFingerprint,
              docMap: result.docMap || it.docMap,
              fieldConfidence: result.fieldConfidence,
              lowConfidenceFields: result.lowConfidenceFields,
              mathValidation: result.mathValidation,
              autoQueuedForLearning: Boolean(result.autoQueuedForLearning),
              condominioId: resolvedCondoId,
              codigoCondominio3: codigo3,
              draft: built.draft,
              pendingReasons: built.pendingReasons,
              boletoDivergencia: built.boletoDivergencia,
              status: (built.pendingReasons.length > 0 ? 'pendencia' : 'pronto') as PdfLaunchItem['status'],
              errorMessage: undefined,
            };
          });

          // Executa pareamento automático NF × Boleto(s) e reordena por código do condomínio
          return reconcileAndSortPdfQueue(
            updated,
            condominiosRef.current,
            favorecidosRef.current,
            impostosRef.current
          );
        });

        if (result?.autoQueuedForLearning) {
          void fetchLearningQueue().then(setLearningQueue).catch(() => {});
        }
      } catch (err: any) {
        setQueue((prev) =>
          prev.map((it) =>
            it.id === item.id
              ? {
                  ...it,
                  status: 'erro',
                  extractionStageLabel: undefined,
                  errorMessage: err?.message || 'Erro inesperado durante a leitura do PDF.',
                }
              : it
          )
        );
      } finally {
        inFlightIdsRef.current.delete(item.id);
        pendingHighPrecisionIdsRef.current.delete(item.id);
        setWorkerTick((t) => t + 1);
      }
    },
    [sessionToken]
  );

  // Dispara até 2 extrações individuais simultâneas (1 arquivo PDF por chamada)
  useEffect(() => {
    if (isPaused || !sessionToken) return;
    if (inFlightIdsRef.current.size >= 2) return;

    const waiting = queue.filter(
      (it) => it.status === 'aguardando' && !inFlightIdsRef.current.has(it.id)
    );
    if (waiting.length === 0) return;

    const availableSlots = 2 - inFlightIdsRef.current.size;
    const toStart = waiting.slice(0, availableSlots);

    for (const item of toStart) {
      const mode: PdfExtractionMode = pendingHighPrecisionIdsRef.current.has(item.id)
        ? 'high_precision'
        : 'standard';
      void processQueueItem(item, mode);
    }
  }, [queue, isPaused, sessionToken, workerTick, processQueueItem]);

  // Adicionar arquivos PDF à fila
  const handleAddFiles = (fileList: FileList | File[]) => {
    const files = Array.from(fileList || []).filter(
      (f) => f && (f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'))
    );
    if (files.length === 0) return;

    const newItems = files.map((file) => {
      const item = createInitialEmptyItem(file, uploadOrderSeqRef.current++);
      allUrlsRef.current.add(item.objectUrl);
      return item;
    });

    setQueue((prev) => sortPdfQueueByCondoCode([...prev, ...newItems]));
    if (!selectedItemId && newItems.length > 0) {
      setSelectedItemId(newItems[0].id);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(false);
    if (e.dataTransfer?.files?.length) {
      handleAddFiles(e.dataTransfer.files);
    }
  };

  const handleReprocessItem = (itemId: string, mode: PdfExtractionMode) => {
    if (inFlightIdsRef.current.has(itemId)) return;
    if (mode === 'high_precision') {
      pendingHighPrecisionIdsRef.current.add(itemId);
    } else {
      pendingHighPrecisionIdsRef.current.delete(itemId);
    }
    setIsPaused(false);
    setQueue((prev) =>
      prev.map((it) =>
        it.id === itemId
          ? {
              ...it,
              status: 'aguardando',
              errorMessage: undefined,
            }
          : it
      )
    );
  };

  const handleRemoveItem = (itemId: string) => {
    setQueue((prev) => {
      const target = prev.find((it) => it.id === itemId);
      if (target) {
        try {
          URL.revokeObjectURL(target.objectUrl);
          allUrlsRef.current.delete(target.objectUrl);
        } catch {}
        target.linkedBoletos.forEach((lb) => {
          try {
            URL.revokeObjectURL(lb.objectUrl);
            allUrlsRef.current.delete(lb.objectUrl);
          } catch {}
        });
      }
      const next = prev.filter((it) => it.id !== itemId);
      if (selectedItemId === itemId) {
        setSelectedItemId(next[0]?.id || null);
      }
      return next;
    });
  };

  const handleClearLaunched = () => {
    setQueue((prev) => {
      const remaining = prev.filter((it) => it.status !== 'lancado');
      if (selectedItemId && !remaining.some((it) => it.id === selectedItemId)) {
        setSelectedItemId(remaining[0]?.id || null);
      }
      return remaining;
    });
  };

  // Ações do Drawer "Layouts & Aprendizado"
  const handleRunCloudInstructorNow = useCallback(
    async (queueId?: string) => {
      setProcessingLearningQueue(true);
      setLayoutDrawerFeedback(null);
      try {
        const res = await triggerCloudAiInstructorBatch(sessionToken, {
          queueId,
          maxItems: queueId ? 1 : 3,
        });
        const refreshed = await refreshLayoutMemory(true);
        if (!res.success) {
          setLayoutDrawerFeedback({
            type: 'error',
            message: res.error || 'Não foi possível processar a fila da IA Instrutora.',
          });
        } else if (res.processed === 0) {
          setLayoutDrawerFeedback({
            type: 'info',
            message: 'Nenhum layout elegível para processamento imediato (os demais aguardam janela de retentativa).',
          });
        } else if (res.learned > 0) {
          const activeRules = refreshed?.rules || layoutRulesRef.current;
          setQueue((prev) => {
            let changed = false;
            const updated = prev.map((it) => {
              if (
                it.status === 'lancado' ||
                it.status === 'aguardando' ||
                it.status === 'extraindo' ||
                it.draft.dirty ||
                !it.docMap
              ) {
                return it;
              }
              changed = true;
              return reapplyRulesToLocalItem({
                item: it,
                rules: activeRules,
                condominios: condominiosRef.current,
                favorecidos: favorecidosRef.current,
                impostosList: impostosRef.current,
              });
            });
            return changed
              ? reconcileAndSortPdfQueue(
                  updated,
                  condominiosRef.current,
                  favorecidosRef.current,
                  impostosRef.current
                )
              : prev;
          });
          setLayoutDrawerFeedback({
            type: 'success',
            message: `${res.learned} ${res.learned === 1 ? 'layout aprendido' : 'layouts aprendidos'}${res.modelUsed ? ` (${res.modelUsed})` : ''}${res.retrying > 0 ? ` · ${res.retrying} reagendado(s)` : ''} e reaplicado(s) à fila aberta.`,
          });
        } else {
          setLayoutDrawerFeedback({
            type: 'info',
            message: `${res.retrying} ${res.retrying === 1 ? 'layout reagendado' : 'layouts reagendados'} automaticamente (IA temporariamente indisponível).`,
          });
        }
        return res;
      } finally {
        setProcessingLearningQueue(false);
      }
    },
    [sessionToken, refreshLayoutMemory]
  );

  const handleToggleRuleActive = useCallback(async (ruleId: string, nextActive: boolean) => {
    const ok = await toggleLayoutRuleActive(ruleId, nextActive);
    if (ok) {
      setLayoutRules((prev) =>
        prev.map((r) => (r.id === ruleId ? { ...r, is_active: nextActive } : r))
      );
    }
  }, []);

  const handleDeleteRule = useCallback(async (ruleId: string) => {
    const ok = await deleteLayoutRule(ruleId);
    if (ok) {
      setLayoutRules((prev) => prev.filter((r) => r.id !== ruleId));
    }
  }, []);

  const handleDeleteQueueItem = useCallback(async (queueId: string) => {
    const ok = await deleteLearningQueueItem(queueId);
    if (ok) {
      setLearningQueue((prev) => prev.filter((q) => q.id !== queueId));
    }
  }, []);

  const handleReapplyRulesToBatch = useCallback(() => {
    const activeRules = layoutRulesRef.current;
    let reappliedCount = 0;
    setQueue((prev) => {
      const updated = prev.map((it) => {
        if (
          it.status === 'lancado' ||
          it.status === 'aguardando' ||
          it.status === 'extraindo' ||
          !it.docMap
        ) {
          return it;
        }
        reappliedCount++;
        return reapplyRulesToLocalItem({
          item: it,
          rules: activeRules,
          condominios: condominiosRef.current,
          favorecidos: favorecidosRef.current,
          impostosList: impostosRef.current,
        });
      });
      return reconcileAndSortPdfQueue(
        updated,
        condominiosRef.current,
        favorecidosRef.current,
        impostosRef.current
      );
    });
    setLayoutDrawerFeedback({
      type: 'success',
      message:
        reappliedCount > 0
          ? `Regras reaplicadas instantaneamente em ${reappliedCount} ${reappliedCount === 1 ? 'documento aberto' : 'documentos abertos'}.`
          : 'Não há documentos abertos com mapa posicional para reaplicar.',
    });
  }, []);

  // Atualizar campos do draft do item selecionado
  const updateSelectedDraft = useCallback(
    (updater: (draft: PdfLaunchDraft, item: PdfLaunchItem) => PdfLaunchDraft) => {
      if (!selectedItem) return;
      const targetId = selectedItem.id;
      setQueue((prev) => {
        const mapped = prev.map((it) => {
          if (it.id !== targetId) return it;
          const nextDraft = { ...updater(it.draft, it), dirty: true };
          const condoObj = condominiosRef.current.find(
            (c) => String(c.id) === String(nextDraft.condominioId)
          );
          const nextCode3 = condoObj ? extractCondominioCode3(condoObj) : null;

          // Recalcula pendências dinâmicas do item
          const reasons: string[] = [];
          if (it.extraction?.tipoArquivo === 'boleto') {
            reasons.push('Boleto sem NF vinculada');
          }
          if (!nextDraft.condominioId) reasons.push('Condomínio não identificado');
          if (!nextDraft.fornecedorId) reasons.push('Fornecedor não cadastrado');
          if (nextDraft.modoLancamento === 'unica' && !nextDraft.vencimento) {
            reasons.push('Vencimento em aberto');
          }
          if (it.boletoDivergencia) {
            reasons.push('Divergência entre boleto e líquido da NF');
          }

          const nextStatus: PdfLaunchItem['status'] =
            it.status === 'lancado'
              ? 'lancado'
              : it.status === 'aguardando' || it.status === 'extraindo' || it.status === 'erro'
                ? it.status
                : reasons.length > 0
                  ? 'pendencia'
                  : 'pronto';

          return {
            ...it,
            condominioId: nextDraft.condominioId,
            codigoCondominio3: nextCode3,
            pendingReasons: reasons,
            status: nextStatus,
            draft: nextDraft,
          };
        });
        return sortPdfQueueByCondoCode(mapped);
      });
    },
    [selectedItem]
  );

  // Vincular manualmente um boleto avulso a uma NF da fila
  const handleManualLinkBoletoToNf = (boletoItemId: string, targetNfId: string) => {
    if (!targetNfId) return;
    setQueue((prev) => {
      const boletoItem = prev.find((it) => it.id === boletoItemId);
      const targetNf = prev.find((it) => it.id === targetNfId);
      if (!boletoItem || !targetNf || !boletoItem.extraction || !targetNf.extraction) {
        return prev;
      }

      const boletosFromCandidate =
        boletoItem.extraction.boletos.length > 0
          ? boletoItem.extraction.boletos
          : [
              {
                vencimento: boletoItem.extraction.documento.dataVencimentoNota || '',
                valor:
                  boletoItem.extraction.documento.valorLiquido ||
                  boletoItem.extraction.documento.valorBruto,
                linhaDigitavel: '',
                nossoNumero: '',
                numeroDocumentoRef: boletoItem.extraction.documento.numero || '',
                parcelaLabel: '',
              },
            ];

      const nextLinked = [
        ...targetNf.linkedBoletos,
        {
          id: boletoItem.id,
          file: boletoItem.file,
          fileName: boletoItem.fileName,
          objectUrl: boletoItem.objectUrl,
          extraction: boletoItem.extraction,
          boletos: boletosFromCandidate,
          matchedBy: 'manual' as const,
          matchReason: 'vinculado manualmente',
        },
      ];

      const matchedFav =
        favorecidosRef.current.find((f) => f.id === targetNf.draft.fornecedorId) ||
        matchFavorecidoFromExtraction(targetNf.extraction, favorecidosRef.current);

      const rebuilt = buildDraftFromItemData({
        extraction: targetNf.extraction,
        linkedBoletos: nextLinked,
        condominioId: targetNf.draft.condominioId || targetNf.condominioId,
        matchedFavorecido: matchedFav,
        impostosList: impostosRef.current,
        existingDraft: targetNf.draft,
      });

      const updated = prev
        .filter((it) => it.id !== boletoItemId)
        .map((it) =>
          it.id === targetNfId
            ? {
                ...it,
                linkedBoletos: nextLinked,
                draft: rebuilt.draft,
                pendingReasons: rebuilt.pendingReasons,
                boletoDivergencia: rebuilt.boletoDivergencia,
                status: (rebuilt.pendingReasons.length > 0 ? 'pendencia' : 'pronto') as PdfLaunchItem['status'],
              }
            : it
        );

      setSelectedItemId(targetNfId);
      return sortPdfQueueByCondoCode(updated);
    });
  };

  // Desvincular um boleto da NF selecionada (devolvendo-o como item separado na fila)
  const handleUnlinkBoleto = (linkedBoletoId: string) => {
    if (!selectedItem) return;
    const parentId = selectedItem.id;
    setQueue((prev) => {
      const parent = prev.find((it) => it.id === parentId);
      if (!parent || !parent.extraction) return prev;
      const lb = parent.linkedBoletos.find((b) => b.id === linkedBoletoId);
      if (!lb) return prev;

      const remainingLinked = parent.linkedBoletos.filter((b) => b.id !== linkedBoletoId);
      const matchedFavParent =
        favorecidosRef.current.find((f) => f.id === parent.draft.fornecedorId) ||
        matchFavorecidoFromExtraction(parent.extraction, favorecidosRef.current);
      const rebuiltParent = buildDraftFromItemData({
        extraction: parent.extraction,
        linkedBoletos: remainingLinked,
        condominioId: parent.draft.condominioId || parent.condominioId,
        matchedFavorecido: matchedFavParent,
        impostosList: impostosRef.current,
        existingDraft: parent.draft,
      });

      const { condominio: bCondo, codigo3: bCode3 } = matchCondominioFromExtraction(
        lb.extraction,
        condominiosRef.current
      );
      const matchedFavBoleto = matchFavorecidoFromExtraction(
        lb.extraction,
        favorecidosRef.current
      );
      const rebuiltBoleto = buildDraftFromItemData({
        extraction: lb.extraction,
        linkedBoletos: [],
        condominioId: bCondo?.id || '',
        matchedFavorecido: matchedFavBoleto,
        impostosList: impostosRef.current,
      });

      const restoredBoletoItem: PdfLaunchItem = {
        id: lb.id,
        uploadOrder: uploadOrderSeqRef.current++,
        file: lb.file,
        fileName: lb.fileName,
        fileSize: lb.file.size,
        objectUrl: lb.objectUrl,
        status: 'pendencia',
        extraction: lb.extraction,
        linkedBoletos: [],
        condominioId: bCondo?.id || '',
        codigoCondominio3: bCode3,
        pendingReasons: rebuiltBoleto.pendingReasons,
        boletoDivergencia: null,
        draft: rebuiltBoleto.draft,
      };

      const mapped = prev.map((it) =>
        it.id === parentId
          ? {
              ...it,
              linkedBoletos: remainingLinked,
              draft: rebuiltParent.draft,
              pendingReasons: rebuiltParent.pendingReasons,
              boletoDivergencia: rebuiltParent.boletoDivergencia,
              status: (rebuiltParent.pendingReasons.length > 0 ? 'pendencia' : 'pronto') as PdfLaunchItem['status'],
            }
          : it
      );

      return sortPdfQueueByCondoCode([...mapped, restoredBoletoItem]);
    });
  };

  // Quando um novo fornecedor é cadastrado no modal rápido: vincula o item atual e todos os demais pendentes com o mesmo CPF/CNPJ
  const handleQuickSupplierCreated = (newFav: FavorecidoItem) => {
    const newDigits = onlyDigits(newFav.cpfCnpj);
    setFavorecidosCatalog((prev) => {
      const exists = prev.some((f) => f.id === newFav.id);
      return exists ? prev : [newFav, ...prev];
    });

    setQueue((prev) =>
      prev.map((it) => {
        if (it.status === 'lancado') return it;
        const itemDigits = onlyDigits(
          it.draft.fornecedorCpfCnpj || it.extraction?.emissor.cpfCnpj
        );
        const matchesCurrent = it.id === selectedItem?.id;
        const matchesDoc = newDigits.length >= 11 && itemDigits === newDigits;
        if (!matchesCurrent && !matchesDoc) return it;

        const nextDraft: PdfLaunchDraft = {
          ...it.draft,
          fornecedorId: newFav.id,
          fornecedorNome: newFav.nome,
          fornecedorCpfCnpj: newFav.cpfCnpj || it.draft.fornecedorCpfCnpj,
        };
        const nextReasons = it.pendingReasons.filter(
          (r) => r !== 'Fornecedor não cadastrado'
        );
        return {
          ...it,
          draft: nextDraft,
          pendingReasons: nextReasons,
          status:
            it.status === 'pendencia' && nextReasons.length === 0 ? 'pronto' : it.status,
        };
      })
    );
  };

  // Alternância entre Despesa Única e Despesa Parcelada
  const handleToggleModoLancamento = (nextModo: 'unica' | 'parcelada') => {
    updateSelectedDraft((draft) => {
      if (nextModo === draft.modoLancamento) return draft;
      if (nextModo === 'parcelada') {
        const bruto = parseMoneyPtBr(draft.valorBruto);
        const retSum = draft.retencoes
          .filter((r) => r.reter)
          .reduce((acc, r) => acc + parseMoneyPtBr(r.valor), 0);
        const liquido = Math.max(0, Math.round((bruto - retSum) * 100) / 100);
        if (draft.parcelas.length >= 2) {
          return { ...draft, modoLancamento: 'parcelada' };
        }
        const values = distributeNetEvenly(liquido, 2);
        const baseVenc = draft.vencimento || draft.dataEmissao || new Date().toISOString().split('T')[0];
        const parcelas: DraftParcelaRow[] = values.map((v, idx) => ({
          id: `parc_${idx}_${Date.now()}`,
          numeroParcela: idx + 1,
          totalParcelas: 2,
          vencimento: idx === 0 ? baseVenc : addMonthsIso(baseVenc, idx),
          valor: formatNumberPtBr(v),
          formaPagamento: draft.formaPagamento || '0',
          codigoBarras: idx === 0 ? draft.codigoBarras : '',
        }));
        return { ...draft, modoLancamento: 'parcelada', parcelas };
      }
      return {
        ...draft,
        modoLancamento: 'unica',
        vencimento: draft.vencimento || draft.parcelas[0]?.vencimento || '',
        codigoBarras: draft.codigoBarras || draft.parcelas[0]?.codigoBarras || '',
      };
    });
  };

  // Documentos para as abas do visualizador PDF
  const previewDocuments = useMemo<PdfTabDocument[]>(() => {
    if (!selectedItem) return [];
    const tabs: PdfTabDocument[] = [
      {
        id: selectedItem.id,
        label:
          selectedItem.extraction?.tipoArquivo === 'boleto'
            ? 'Boleto'
            : selectedItem.extraction?.tipoArquivo === 'nf_com_boleto'
              ? 'NF + Boleto'
              : 'Nota Fiscal',
        fileName: selectedItem.fileName,
        file: selectedItem.file,
      },
    ];
    selectedItem.linkedBoletos.forEach((lb, idx) => {
      tabs.push({
        id: lb.id,
        label: `Boleto ${idx + 1}`,
        fileName: lb.fileName,
        file: lb.file,
        canUnlink: true,
        linkedBoletoId: lb.id,
      });
    });
    return tabs;
  }, [selectedItem]);

  // Cálculos numéricos em tempo real do item selecionado
  const draftMetrics = useMemo(() => {
    if (!selectedItem) {
      return { bruto: 0, totalRetido: 0, liquido: 0, somaParcelas: 0, parcelasDiff: 0 };
    }
    const d = selectedItem.draft;
    const bruto = parseMoneyPtBr(d.valorBruto);
    const totalRetido = d.retencoes
      .filter((r) => r.reter)
      .reduce((acc, r) => Math.round((acc + parseMoneyPtBr(r.valor)) * 100) / 100, 0);
    const liquido = Math.max(0, Math.round((bruto - totalRetido) * 100) / 100);
    const somaParcelas = d.parcelas.reduce(
      (acc, p) => Math.round((acc + parseMoneyPtBr(p.valor)) * 100) / 100,
      0
    );
    const parcelasDiff = Math.round((somaParcelas - liquido) * 100) / 100;
    return { bruto, totalRetido, liquido, somaParcelas, parcelasDiff };
  }, [selectedItem]);

  useEffect(() => {
    if (!selectedItem || selectedItem.draft.modoLancamento !== 'parcelada') {
      setParcelasCountInput('');
      return;
    }
    setParcelasCountInput(String(selectedItem.draft.parcelas.length || 2));
  }, [
    selectedItem?.id,
    selectedItem?.draft.modoLancamento,
    selectedItem?.draft.parcelas.length,
  ]);

  const handleParcelasCountChange = (rawValue: string) => {
    const digits = rawValue.replace(/\D/g, '').slice(0, 2);
    setParcelasCountInput(digits);
    const parsed = parseInt(digits, 10);
    if (!Number.isFinite(parsed) || parsed < 2 || parsed > 60) return;

    updateSelectedDraft((d) => {
      if (d.parcelas.length === parsed) return d;
      const baseList = [...d.parcelas];
      let resized: DraftParcelaRow[];

      if (parsed < baseList.length) {
        resized = baseList.slice(0, parsed);
      } else {
        resized = [...baseList];
        while (resized.length < parsed) {
          const last = resized[resized.length - 1];
          const nextVenc = last?.vencimento
            ? addMonthsIso(last.vencimento, 1)
            : d.vencimento || '';
          resized.push({
            id: `parc_n_${Date.now()}_${resized.length + 1}`,
            numeroParcela: resized.length + 1,
            totalParcelas: parsed,
            vencimento: nextVenc,
            valor: '0,00',
            formaPagamento: last?.formaPagamento || d.formaPagamento || '0',
            codigoBarras: '',
          });
        }
      }

      const values = distributeNetEvenly(draftMetrics.liquido, parsed);
      return {
        ...d,
        parcelas: resized.map((p, idx) => ({
          ...p,
          numeroParcela: idx + 1,
          totalParcelas: parsed,
          valor: formatNumberPtBr(values[idx] ?? 0),
        })),
      };
    });
  };

  // Sugestões reais em 1 clique do histórico do fornecedor no Superlógica (até 3 pares Conta · Complemento)
  const activeContas = useMemo(
    () => (activeCondominioId ? contasByCondo[activeCondominioId] || [] : []),
    [activeCondominioId, contasByCondo]
  );

  const accountSuggestions = useMemo(() => {
    if (!selectedItem || historyVersion < 0) return [];
    const d = selectedItem.draft;
    if (!d.fornecedorId && !d.fornecedorCpfCnpj && !d.fornecedorNome) return [];
    return getAccountSuggestionsForSupplier({
      idCondominio: d.condominioId,
      idContato: d.fornecedorId,
      cpfCnpj: d.fornecedorCpfCnpj,
      fornecedor: d.fornecedorNome,
      limit: 6,
    });
  }, [selectedItem, historyVersion]);

  const oneClickSuggestions = useMemo(() => {
    if (!selectedItem || accountSuggestions.length === 0) return [];
    const d = selectedItem.draft;
    const contasMap = new Map<string, ContaAnalitica>();
    activeContas.forEach((c) => contasMap.set(c.codigo, c));

    const results: Array<{
      contaCodigo: string;
      contaNome: string;
      complemento: string;
      scope: 'condominio' | 'outros';
      count: number;
    }> = [];

    for (const acc of accountSuggestions) {
      const contaObj = contasMap.get(acc.contaContabil);
      if (activeContas.length > 0 && !contaObj) continue;
      const compSugs = getComplementoSuggestionsForAccount({
        contaContabil: acc.contaContabil,
        idCondominio: d.condominioId,
        limit: 1,
      });
      results.push({
        contaCodigo: acc.contaContabil,
        contaNome: contaObj?.nome || acc.contaContabil,
        complemento: compSugs[0]?.text || '',
        scope: acc.scope,
        count: acc.count,
      });
      if (results.length >= 3) break;
    }
    return results;
  }, [selectedItem, accountSuggestions, activeContas]);

  const complementoSuggestions = useMemo(() => {
    if (!selectedItem || !selectedItem.draft.contaContabil || historyVersion < 0) return [];
    return getComplementoSuggestionsForAccount({
      contaContabil: selectedItem.draft.contaContabil,
      idCondominio: selectedItem.draft.condominioId,
      limit: 12,
    });
  }, [selectedItem, historyVersion]);

  // Detecção real de possível duplicidade na Superlógica
  const duplicateMatches = useMemo(() => {
    if (!selectedItem || !dupCompetenciaKey) return [];
    const existingList = despesasCacheByKey[dupCompetenciaKey] || [];
    if (existingList.length === 0) return [];

    const d = selectedItem.draft;
    const targetDoc = normalizeDocNumber(d.numeroDocumento);
    const targetSupplierDoc = onlyDigits(d.fornecedorCpfCnpj);
    const targetSupplierName = normalizeSearchText(d.fornecedorNome);
    const targetBruto = draftMetrics.bruto;
    const targetLiquido = draftMetrics.liquido;

    const parseAnyDateMs = (raw?: string): number | null => {
      if (!raw) return null;
      const trimmed = String(raw).trim();
      const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
      if (isoMatch) {
        return new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3])).getTime();
      }
      const brMatch = trimmed.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
      if (brMatch) {
        return new Date(Number(brMatch[3]), Number(brMatch[2]) - 1, Number(brMatch[1])).getTime();
      }
      return null;
    };

    const refDateMs = parseAnyDateMs(dupRefDate);
    const MAX_VALUE_ONLY_DAY_DIFF = 25;

    const exactDocMatches: DespesaItem[] = [];
    const valueOnlyMatches: DespesaItem[] = [];

    for (const exp of existingList) {
      const expSupplierDoc = onlyDigits(exp.cpfCnpjFornecedor);
      const expSupplierName = normalizeSearchText(exp.fornecedor);
      const sameSupplier =
        (d.fornecedorId && exp.idContato && String(exp.idContato) === String(d.fornecedorId)) ||
        (targetSupplierDoc.length >= 11 && expSupplierDoc === targetSupplierDoc) ||
        (targetSupplierName.length >= 5 &&
          expSupplierName.length >= 5 &&
          (expSupplierName.includes(targetSupplierName) ||
            targetSupplierName.includes(expSupplierName)));
      if (!sameSupplier) continue;

      const expDoc = normalizeDocNumber(exp.numeroDocumento);

      // Se ambos possuem nº de documento e são diferentes (ex: notas de meses anteriores de contrato fixo), dispensa
      if (targetDoc.length >= 1 && expDoc.length >= 1 && expDoc !== targetDoc) {
        continue;
      }

      const sameDoc = targetDoc.length >= 1 && expDoc === targetDoc;
      if (sameDoc) {
        exactDocMatches.push(exp);
        continue;
      }

      // Sem nº de documento em um dos lados: só alerta se valor bater e data estiver próxima (<= 25 dias)
      const expVal = Number(exp.valor || 0);
      const expOrig = Number(exp.valorOriginal || exp.valor || 0);
      const sameValue =
        (targetLiquido > 0 && Math.abs(expVal - targetLiquido) <= 0.05) ||
        (targetBruto > 0 &&
          (Math.abs(expVal - targetBruto) <= 0.05 || Math.abs(expOrig - targetBruto) <= 0.05));
      if (!sameValue) continue;

      if (refDateMs !== null) {
        const expDateMs = parseAnyDateMs(exp.vencimento) ?? parseAnyDateMs(exp.dataDespesa);
        if (expDateMs !== null) {
          const daysDiff = Math.abs(expDateMs - refDateMs) / 86_400_000;
          if (daysDiff > MAX_VALUE_ONLY_DAY_DIFF) continue;
        }
      }

      valueOnlyMatches.push(exp);
    }

    // Prioriza sempre correspondências exatas de número do documento
    if (exactDocMatches.length > 0) {
      return exactDocMatches.slice(0, 3);
    }
    return valueOnlyMatches.slice(0, 3);
  }, [selectedItem, dupCompetenciaKey, dupRefDate, despesasCacheByKey, draftMetrics]);

  // Alertas EFD-Reinf
  const hasPccRetencao = useMemo(
    () =>
      Boolean(
        selectedItem?.draft.retencoes.some(
          (r) => parseMoneyPtBr(r.valor) > 0 && isImpostoPcc(r.imposto, impostosList)
        )
      ),
    [selectedItem, impostosList]
  );
  const hasInssRetencao = useMemo(
    () =>
      Boolean(
        selectedItem?.draft.retencoes.some(
          (r) => parseMoneyPtBr(r.valor) > 0 && isImpostoInss(r.imposto, impostosList)
        )
      ),
    [selectedItem, impostosList]
  );
  const isNaturezaMissing =
    (hasPccRetencao || hasInssRetencao) && !selectedItem?.draft.naturezaRendimento;
  const isServicoMissingForInss =
    hasInssRetencao && !selectedItem?.draft.servicoPrestado;

  // Contadores e filtro da fila
  const counts = useMemo(() => {
    const total = queue.length;
    const lancados = queue.filter((it) => it.status === 'lancado').length;
    const pendencia = queue.filter(
      (it) => it.status === 'pendencia' || it.status === 'erro'
    ).length;
    const pendentes = queue.filter((it) => it.status !== 'lancado').length;
    const processando = queue.filter(
      (it) => it.status === 'aguardando' || it.status === 'extraindo'
    ).length;
    return { total, lancados, pendencia, pendentes, processando };
  }, [queue]);

  const filteredQueue = useMemo(() => {
    switch (filterTab) {
      case 'pendentes':
        return queue.filter((it) => it.status !== 'lancado');
      case 'pendencia':
        return queue.filter((it) => it.status === 'pendencia' || it.status === 'erro');
      case 'lancados':
        return queue.filter((it) => it.status === 'lancado');
      default:
        return queue;
    }
  }, [queue, filterTab]);

  // Lista de NFs elegíveis para vinculação manual de um boleto avulso
  const linkableNfTargets = useMemo(() => {
    if (!selectedItem) return [];
    return queue.filter(
      (it) =>
        it.id !== selectedItem.id &&
        it.status !== 'lancado' &&
        it.extraction &&
        it.extraction.tipoArquivo !== 'boleto'
    );
  }, [queue, selectedItem]);

  // Condomínios e fornecedores filtrados nos pickers
  const filteredCondominios = useMemo(
    () => filterAndSortCondominios(condominios, condoSearch),
    [condominios, condoSearch]
  );

  const filteredSuppliers = useMemo(() => {
    const q = normalizeSearchText(supplierSearch);
    const qDigits = onlyDigits(supplierSearch);
    if (!q && !qDigits) return favorecidosCatalog.slice(0, 40);
    return favorecidosCatalog
      .filter((f) => {
        const matchName = q && (normalizeSearchText(f.nome).includes(q) || normalizeSearchText(f.fantasia).includes(q));
        const matchDoc = qDigits && onlyDigits(f.cpfCnpj).includes(qDigits);
        return Boolean(matchName || matchDoc);
      })
      .slice(0, 40);
  }, [favorecidosCatalog, supplierSearch]);

  // Envio oficial da despesa para o Superlógica (NÃO anexa o PDF automaticamente)
  const handleSubmitExpense = async (advanceToNext: boolean) => {
    if (!selectedItem || submitting) return;
    const d = selectedItem.draft;

    if (!d.condominioId || d.condominioId === '-1') {
      setSubmitFeedback({ type: 'error', message: 'Selecione o condomínio antes de salvar.' });
      return;
    }
    if (!d.fornecedorNome.trim()) {
      setSubmitFeedback({
        type: 'error',
        message: 'Selecione ou cadastre o fornecedor antes de salvar.',
      });
      return;
    }
    if (!isValidAnalyticalAccountCode(d.contaContabil)) {
      setSubmitFeedback({
        type: 'error',
        message: 'Selecione uma conta contábil analítica válida (ex: 2.3.1) antes de salvar.',
      });
      return;
    }
    if (draftMetrics.bruto <= 0) {
      setSubmitFeedback({
        type: 'error',
        message: 'Informe um valor bruto maior que zero.',
      });
      return;
    }

    if (d.modoLancamento === 'unica') {
      if (!d.vencimento) {
        setSubmitFeedback({
          type: 'error',
          message: 'Informe a data de vencimento da despesa.',
        });
        return;
      }
    } else {
      if (d.parcelas.length < 2) {
        setSubmitFeedback({
          type: 'error',
          message: 'Despesa parcelada precisa ter ao menos 2 parcelas.',
        });
        return;
      }
      if (d.parcelas.some((p) => !p.vencimento || parseMoneyPtBr(p.valor) <= 0)) {
        setSubmitFeedback({
          type: 'error',
          message: 'Preencha vencimento e valor maior que zero em todas as parcelas.',
        });
        return;
      }
      if (Math.abs(draftMetrics.parcelasDiff) >= 0.01) {
        setSubmitFeedback({
          type: 'error',
          message: `A soma das parcelas (R$ ${formatNumberPtBr(draftMetrics.somaParcelas)}) precisa ser igual ao valor líquido (R$ ${formatNumberPtBr(draftMetrics.liquido)}).`,
        });
        return;
      }
    }

    setSubmitting(true);
    setSubmitFeedback(null);

    try {
      const contaObj = activeContas.find((c) => c.codigo === d.contaContabil);
      const grupoSaldoObj =
        GRUPOS_SALDO.find((g) => g.id === d.idGrupoSaldo) || GRUPOS_SALDO[0];

      const validRetencoes = d.retencoes
        .filter((r) => parseMoneyPtBr(r.valor) > 0 && r.imposto)
        .map((r) => ({
          imposto: r.imposto,
          aliquota: r.aliquota ? r.aliquota.replace(',', '.') : undefined,
          valor: parseMoneyPtBr(r.valor),
          vencimento:
            r.vencimento ||
            calcularVencimentoRetencao(
              r.imposto,
              d.dataEmissao,
              d.vencimento || d.parcelas[0]?.vencimento || d.dataEmissao,
              impostosList
            ),
          reter: r.reter,
          complemento: r.complemento || undefined,
        }));

      const res = await submitDespesa(sessionToken, {
        origemAuditoria: 'pdf',
        ID_CONDOMINIO_COND: d.condominioId,
        ID_PLANODECONTAS_PLC: d.contaContabil,
        ST_CONTA_CONT: d.contaContabil,
        ST_DESCRICAO_CONT: contaObj?.nome || d.contaContabil,
        ST_DESCRICAO_DES: d.complemento.trim(),
        ST_NOME_CON: d.fornecedorNome.trim(),
        ID_CONTATO_CON: d.fornecedorId || undefined,
        ID_FAVORECIDO_CON: d.fornecedorId || undefined,
        ST_CPF_CON: onlyDigits(d.fornecedorCpfCnpj) || undefined,
        ST_NOMERECEBEDOR_FAV: d.fornecedorNome.trim(),
        VL_VALOR_DES: draftMetrics.bruto,
        VL_VALORDOCUMENTO_DES: draftMetrics.bruto,
        DT_VENCIMENTO_DES:
          d.modoLancamento === 'parcelada'
            ? d.parcelas[0].vencimento
            : d.vencimento,
        DT_DESPESA_DES: d.dataEmissao || d.vencimento || d.parcelas[0]?.vencimento,
        ID_FORMA_PAG:
          d.modoLancamento === 'parcelada'
            ? d.parcelas[0].formaPagamento || '0'
            : d.formaPagamento || '0',
        ID_TIPO_DOC: d.tipoDocumentoId || '1',
        ST_DOCUMENTO_DES: d.numeroDocumento.trim(),
        ST_OBSERVACOES_DES: d.observacoes.trim(),
        ST_CODIGOBARRAS_PDES:
          d.modoLancamento === 'unica' && d.formaPagamento === '0' && d.codigoBarras.trim()
            ? onlyDigits(d.codigoBarras)
            : undefined,
        FL_RECORRENTE_DES: '-1',
        ID_GRUPOSALDO_GS: grupoSaldoObj.id,
        ST_NOMEGRUPOSALDO_GS: grupoSaldoObj.nome,
        apropriacoes: [
          {
            conta: d.contaContabil,
            descricao: contaObj?.nome || d.contaContabil,
            complemento: d.complemento.trim(),
            valor: draftMetrics.bruto,
            idGrupoSaldo: grupoSaldoObj.id,
            grupoSaldo: grupoSaldoObj.nome,
          },
        ],
        retencoes: validRetencoes.length > 0 ? validRetencoes : undefined,
        parcelas:
          d.modoLancamento === 'parcelada'
            ? d.parcelas.map((p, idx) => ({
                vencimento: p.vencimento,
                valor: parseMoneyPtBr(p.valor),
                formaPagamento: p.formaPagamento || '0',
                numeroParcela: idx + 1,
                totalParcelas: d.parcelas.length,
                codigoBarras: p.codigoBarras ? onlyDigits(p.codigoBarras) : undefined,
              }))
            : undefined,
        classificacaoTributaria: d.classificacaoTributaria || undefined,
        servicoPrestado: d.servicoPrestado || undefined,
        naturezaRendimento: d.naturezaRendimento || undefined,
      });

      if (!res.success) {
        setSubmitFeedback({
          type: 'error',
          message: res.error || 'Erro ao lançar despesa na Superlógica.',
        });
        return;
      }

      // Atualiza índice real de histórico para sugestões em 1 clique nas próximas notas
      recordSupplierAccountUsage([
        {
          idCondominio: d.condominioId,
          idContato: d.fornecedorId || undefined,
          cpfCnpj: d.fornecedorCpfCnpj || undefined,
          fornecedor: d.fornecedorNome,
          contaContabil: d.contaContabil,
          date: d.vencimento || d.dataEmissao,
        },
      ]);
      if (d.complemento.trim()) {
        recordComplementoUsage([
          {
            idCondominio: d.condominioId,
            contaContabil: d.contaContabil,
            descricaoConta: contaObj?.nome,
            complemento: d.complemento.trim(),
            date: d.vencimento || d.dataEmissao,
          },
        ]);
      }

      const createdId = String(
        res.data?.id_despesa_des ||
          res.data?.ID_DESPESA_DES ||
          res.data?.data?.id_despesa_des ||
          ''
      );

      // Aprendizado incremental automático no Supabase ao confirmar o lançamento
      let layoutLearned = false;
      let learnedSummary = '';
      const shouldLearnLayout =
        Boolean(selectedItem.docMap) &&
        (Boolean(selectedItem.draft.dirty) ||
          !selectedItem.matchedRuleId ||
          formatConfidencePercent(selectedItem.extraction?.confianca) < 85);

      let refreshedRulesAfterLearn: PdfLayoutRuleRecord[] | null = null;
      const learnedFingerprint = selectedItem.docMap?.layoutFingerprint || '';

      if (shouldLearnLayout && selectedItem.docMap) {
        const existingRule =
          layoutRulesRef.current.find(
            (r) =>
              r.id === selectedItem.matchedRuleId ||
              r.layout_fingerprint === selectedItem.docMap?.layoutFingerprint
          ) || null;
        const learnedRes = await saveOperatorLearnedRule({
          docMap: selectedItem.docMap,
          draft: d,
          existingRule,
          impostosList: impostosRef.current,
        });
        layoutLearned = learnedRes.saved;
        if (learnedRes.saved) {
          const metaParts: string[] = [];
          if (learnedRes.version) metaParts.push(`v${learnedRes.version}`);
          if (typeof learnedRes.fieldCount === 'number' && learnedRes.fieldCount > 0) {
            metaParts.push(`${learnedRes.fieldCount} ${learnedRes.fieldCount === 1 ? 'campo' : 'campos'}`);
          }
          learnedSummary = metaParts.length > 0 ? ` (${metaParts.join(' · ')})` : '';
          const refreshed = await refreshLayoutMemory(true).catch(() => null);
          refreshedRulesAfterLearn = refreshed?.rules || layoutRulesRef.current;
        }
      }

      // Marca item como lançado na fila, reaplica a regra recém-aprendida às notas pendentes do mesmo layout e avança
      const launchedId = selectedItem.id;
      let nextToSelect: string | null = null;
      setQueue((prev) => {
        let reappliedAny = false;
        const updated = prev.map((it) => {
          if (it.id === launchedId) {
            return {
              ...it,
              status: 'lancado' as const,
              createdDespesaId: createdId || undefined,
              launchedAt: new Date().toISOString(),
              layoutLearnedOnLaunch: layoutLearned || it.layoutLearnedOnLaunch,
            };
          }
          if (
            refreshedRulesAfterLearn &&
            learnedFingerprint &&
            it.status !== 'lancado' &&
            it.status !== 'aguardando' &&
            it.status !== 'extraindo' &&
            !it.draft.dirty &&
            it.docMap?.layoutFingerprint === learnedFingerprint
          ) {
            reappliedAny = true;
            return reapplyRulesToLocalItem({
              item: it,
              rules: refreshedRulesAfterLearn,
              condominios: condominiosRef.current,
              favorecidos: favorecidosRef.current,
              impostosList: impostosRef.current,
            });
          }
          return it;
        });

        const finalQueue = reappliedAny
          ? reconcileAndSortPdfQueue(
              updated,
              condominiosRef.current,
              favorecidosRef.current,
              impostosRef.current
            )
          : updated;

        if (advanceToNext) {
          const currentIdx = finalQueue.findIndex((it) => it.id === launchedId);
          const after = finalQueue
            .slice(currentIdx + 1)
            .find((it) => it.status !== 'lancado');
          const before = finalQueue
            .slice(0, currentIdx)
            .find((it) => it.status !== 'lancado');
          nextToSelect = after?.id || before?.id || null;
        }
        return finalQueue;
      });

      onExpenseCreated?.(d.condominioId);

      if (advanceToNext && nextToSelect) {
        setSelectedItemId(nextToSelect);
      } else {
        const baseMsg = createdId
          ? `Despesa lançada com sucesso na Superlógica (ID #${createdId}).`
          : 'Despesa lançada com sucesso na Superlógica.';
        setSubmitFeedback({
          type: 'success',
          message: layoutLearned
            ? `${baseMsg} Layout atualizado na biblioteca compartilhada${learnedSummary}.`
            : baseMsg,
        });
      }
    } catch (err: any) {
      setSubmitFeedback({
        type: 'error',
        message: err?.message || 'Falha inesperada ao gravar despesa.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const activeCondoObj = useMemo(
    () => condominios.find((c) => String(c.id) === String(activeCondominioId)) || null,
    [condominios, activeCondominioId]
  );

  return (
    <div className="space-y-3">
      {/* Input oculto para seleção de arquivos */}
      <input
        ref={fileInputRef}
        type="file"
        accept="application/pdf,.pdf"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) {
            handleAddFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />

      {/* Cabeçalho Padronizado */}
      <PageHeader
        icon={<FileText className="w-4 h-4 text-[#2563EB]" />}
        title="Lançamento via PDF"
        badge={
          counts.total > 0 ? (
            <SoftBadge variant="info" shape="rounded" className="tabular-nums">
              {counts.lancados}/{counts.total} lançados
              {counts.pendentes > 0 ? ` · ${counts.pendentes} pendentes` : ''}
              {counts.pendencia > 0 ? ` · ${counts.pendencia} alertas` : ''}
            </SoftBadge>
          ) : (
            <SoftBadge variant="info" shape="rounded">
              NF & Boleto
            </SoftBadge>
          )
        }
        subtitle="Arraste notas fiscais, PDFs combinados (NF + boleto) e boletos avulsos juntos. A fila pareia boletos automaticamente e ordena por código do condomínio."
        actions={
          <>
            {counts.total > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => setQueueCollapsed((v) => !v)}
                  className="px-3 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  {queueCollapsed ? (
                    <>
                      <PanelLeftOpen className="w-3.5 h-3.5" />
                      <span>Expandir fila</span>
                    </>
                  ) : (
                    <>
                      <PanelLeftClose className="w-3.5 h-3.5" />
                      <span>Recolher fila</span>
                    </>
                  )}
                </button>

                {(counts.processando > 0 || isPaused) && (
                  <button
                    type="button"
                    onClick={() => setIsPaused((p) => !p)}
                    className={`px-3 py-2 text-xs font-medium border rounded-lg inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                      isPaused
                        ? 'bg-[#FFFBEB] border-amber-200 text-[#B45309] hover:bg-amber-100/70'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {isPaused ? (
                      <>
                        <Play className="w-3.5 h-3.5" />
                        <span>Retomar leitura</span>
                      </>
                    ) : (
                      <>
                        <Pause className="w-3.5 h-3.5" />
                        <span>Pausar leitura</span>
                      </>
                    )}
                  </button>
                )}

                {counts.lancados > 0 && (
                  <button
                    type="button"
                    onClick={handleClearLaunched}
                    className="px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg cursor-pointer transition-colors"
                  >
                    Limpar lançados
                  </button>
                )}
              </>
            )}

            <button
              type="button"
              onClick={() => {
                setLayoutDrawerOpen(true);
                void refreshLayoutMemory(true);
              }}
              className="px-3 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              title="Gerenciar layouts compartilhados no Supabase e acompanhar a fila automática da IA Instrutora"
            >
              <BookOpen className="w-3.5 h-3.5 text-[#2563EB]" />
              <span>Layouts & Aprendizado</span>
              {learningQueue.filter((q) => q.status === 'pendente' || q.status === 'processando').length > 0 && (
                <span className="text-[11px] font-mono tabular-nums text-amber-700 font-semibold">
                  · {learningQueue.filter((q) => q.status === 'pendente' || q.status === 'processando').length} na fila
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-3.5 py-2 text-xs font-semibold text-white bg-[#2563EB] hover:bg-blue-700 rounded-lg inline-flex items-center gap-1.5 cursor-pointer shadow-2xs transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Adicionar PDFs</span>
            </button>
          </>
        }
      />

      {/* Estado Inicial (Fila Vazia): Área de Upload Padronizada */}
      {queue.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 shadow-2xs">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragOver(true);
            }}
            onDragLeave={() => setIsDragOver(false)}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            className={`border-2 border-dashed rounded-xl p-10 sm:p-14 text-center transition-colors cursor-pointer ${
              isDragOver
                ? 'border-blue-500 bg-blue-50/60'
                : 'border-blue-200 bg-[#F8FAFC] hover:border-blue-400 hover:bg-blue-50/30'
            }`}
          >
            <div className="max-w-xl mx-auto space-y-3.5">
              <div className="w-12 h-12 rounded-xl bg-blue-50 border border-blue-200/80 flex items-center justify-center mx-auto text-[#2563EB]">
                <Upload className="w-5 h-5" />
              </div>

              <div>
                <h2 className="text-sm sm:text-base font-semibold text-slate-900">
                  Arraste e solte os PDFs aqui ou clique para selecionar
                </h2>
                <p className="text-xs text-slate-500 mt-1.5 leading-relaxed">
                  Aceita múltiplos arquivos PDF misturados: Notas Fiscais (1 ou várias páginas), PDFs combinados de NF + Boleto e Boletos separados. Cada PDF é lido individualmente, pareado ao respectivo boleto e ordenado pelo código do condomínio para revisão lado a lado.
                </p>
              </div>

              <div className="pt-1">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    fileInputRef.current?.click();
                  }}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-[#2563EB] hover:bg-blue-700 text-white rounded-lg text-xs font-semibold shadow-2xs cursor-pointer transition-colors"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Selecionar Arquivos PDF</span>
                </button>
              </div>

              <div className="pt-3 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
                <span>Leitura local instantânea (sem depender de IA)</span>
                <span aria-hidden="true">·</span>
                <span>OCR automático apenas em PDFs escaneados</span>
                <span aria-hidden="true">·</span>
                <span>Biblioteca compartilhada de layouts no Supabase</span>
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* Estação Split-Screen 3 Zonas */
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragOver(true);
          }}
          onDragLeave={() => setIsDragOver(false)}
          onDrop={handleDrop}
          className={`bg-white border rounded-xl overflow-hidden flex flex-col lg:flex-row lg:h-[calc(100vh-178px)] lg:min-h-[680px] ${
            isDragOver ? 'border-blue-500 ring-2 ring-blue-500/20' : 'border-slate-200'
          }`}
        >
          {/* ZONA 1: Coluna Esquerda Recolhível — Fila Ordenada por Código do Condomínio */}
          {!queueCollapsed && (
            <aside className="w-full lg:w-[250px] xl:w-[265px] shrink-0 border-b lg:border-b-0 lg:border-r border-slate-200 flex flex-col bg-slate-50/50 max-h-[320px] lg:max-h-none">
              {/* Filtros segmentados */}
              <div className="p-2.5 border-b border-slate-200 bg-white">
                <div className="grid grid-cols-4 gap-1 bg-slate-100 p-0.5 rounded-lg text-[11px]">
                  {(
                    [
                      { id: 'todos', label: 'Todos', count: counts.total },
                      { id: 'pendentes', label: 'Pend.', count: counts.pendentes },
                      { id: 'pendencia', label: 'Alertas', count: counts.pendencia },
                      { id: 'lancados', label: 'OK', count: counts.lancados },
                    ] as Array<{ id: QueueFilterTab; label: string; count: number }>
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setFilterTab(tab.id)}
                      className={`py-1 px-1 rounded-md font-medium transition-colors cursor-pointer truncate ${
                        filterTab === tab.id
                          ? 'bg-white text-slate-900 font-semibold shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {tab.label} ({tab.count})
                    </button>
                  ))}
                </div>
              </div>

              {/* Lista ordenada */}
              <div className="flex-1 overflow-y-auto divide-y divide-slate-200/80">
                {filteredQueue.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-400">
                    Nenhum item neste filtro.
                  </div>
                ) : (
                  filteredQueue.map((item) => {
                    const isSelected = selectedItem?.id === item.id;
                    const allBols = getAllBoletosForItem(item);
                    const bruto = parseMoneyPtBr(item.draft.valorBruto);
                    const isExtracting = item.status === 'extraindo';
                    const isWaiting = item.status === 'aguardando';
                    const isLaunched = item.status === 'lancado';
                    const isError = item.status === 'erro';
                    const hasAlert = item.status === 'pendencia';

                    const docTag =
                      item.extraction?.tipoArquivo === 'boleto'
                        ? 'Boleto avulso'
                        : allBols.length >= 2
                          ? `NF + ${allBols.length} boletos · Parcelada`
                          : allBols.length === 1
                            ? 'NF + 1 boleto'
                            : item.extraction
                              ? 'NF isolada · Pix'
                              : '';

                    return (
                      <div
                        key={item.id}
                        onClick={() => setSelectedItemId(item.id)}
                        className={`px-3 py-2.5 transition-colors cursor-pointer border-l-2 ${
                          isSelected
                            ? 'bg-blue-50/70 border-l-blue-600'
                            : 'bg-white hover:bg-slate-50 border-l-transparent'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 text-xs">
                              <span
                                className={`font-mono tabular-nums font-bold shrink-0 ${
                                  item.codigoCondominio3
                                    ? 'text-slate-900'
                                    : 'text-amber-700'
                                }`}
                              >
                                {item.codigoCondominio3 || '---'}
                              </span>
                              <span className="text-slate-300">·</span>
                              <span className="font-medium text-slate-800 truncate">
                                {item.draft.fornecedorNome || item.fileName}
                              </span>
                            </div>

                            <div className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-500 flex-wrap">
                              {bruto > 0 && (
                                <span className="font-mono tabular-nums font-semibold text-slate-700">
                                  R$ {formatNumberPtBr(bruto)}
                                </span>
                              )}
                              {bruto > 0 && docTag && <span className="text-slate-300">·</span>}
                              {docTag && <span className="truncate">{docTag}</span>}
                            </div>

                            <div className="mt-1 flex items-center gap-1.5 text-[11px]">
                              {isWaiting && (
                                <span className="text-slate-500">Na fila...</span>
                              )}
                              {isExtracting && (
                                <span className="inline-flex items-center gap-1 text-blue-700 font-medium truncate">
                                  <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                                  <span className="truncate">
                                    {item.extractionStageLabel || 'Lendo PDF...'}
                                  </span>
                                </span>
                              )}
                              {isLaunched && (
                                <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                                  <CheckCircle2 className="w-3 h-3" />
                                  Lançado
                                </span>
                              )}
                              {isError && (
                                <span className="inline-flex items-center gap-1 text-rose-700 font-medium truncate">
                                  <AlertCircle className="w-3 h-3 shrink-0" />
                                  Erro na leitura
                                </span>
                              )}
                              {hasAlert && (
                                <span className="inline-flex items-center gap-1 text-amber-700 font-medium truncate">
                                  <AlertTriangle className="w-3 h-3 shrink-0" />
                                  {item.pendingReasons[0] || 'Revisar pendência'}
                                </span>
                              )}
                              {item.status === 'pronto' && (
                                <span className="text-slate-600 font-medium">
                                  Pronto para revisar
                                </span>
                              )}
                            </div>

                            {item.extraction && !isExtracting && !isWaiting && (
                              <div className="mt-1 flex items-center gap-1.5 text-[10px] text-slate-500">
                                <span>{formatExtractionOriginShort(item.extractionOrigin)}</span>
                                <span className="text-slate-300">·</span>
                                <span className="font-mono tabular-nums">
                                  {formatConfidencePercent(item.extraction.confianca)}%
                                </span>
                              </div>
                            )}
                          </div>

                          <div
                            className="flex items-center gap-0.5 shrink-0"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {!isLaunched && !isExtracting && (
                              <button
                                type="button"
                                onClick={() => handleReprocessItem(item.id, 'standard')}
                                className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
                                title="Reprocessar leitura"
                              >
                                <RefreshCw className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleRemoveItem(item.id)}
                              className="p-1 text-slate-400 hover:text-rose-600 rounded cursor-pointer"
                              title="Remover da fila"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </aside>
          )}

          {/* ZONA 2: Painel Central — Visualizador PDF */}
          <section className="flex-1 min-w-0 lg:min-w-[340px] min-h-[420px] lg:min-h-0 border-b lg:border-b-0 lg:border-r border-slate-200 flex flex-col">
            <PdfPreviewPane
              documents={previewDocuments}
              onUnlinkBoleto={handleUnlinkBoleto}
            />
          </section>

          {/* ZONA 3: Painel Direito — Formulário de Revisão e Lançamento (Soberania Humana) */}
          <section className="w-full lg:w-[540px] xl:w-[610px] 2xl:w-[650px] shrink-0 flex flex-col bg-white min-h-0">
            {!selectedItem ? (
              <div className="flex-1 flex items-center justify-center p-6 text-xs text-slate-400">
                Selecione um arquivo na fila para revisar os dados.
              </div>
            ) : (
              <>
                {/* Cabeçalho do Item */}
                <div className="px-4 py-2.5 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 truncate">
                      <span>Conferência de Lançamento</span>
                      {selectedItem.extraction && (
                        <>
                          <span className="text-slate-300">·</span>
                          <span className="text-[11px] font-normal text-slate-600 truncate">
                            {formatExtractionOriginShort(selectedItem.extractionOrigin)}
                            {selectedItem.matchedRuleName ? ` (${selectedItem.matchedRuleName})` : ''}
                          </span>
                          <span className="text-slate-300">·</span>
                          <span className="text-[11px] font-mono tabular-nums font-medium text-slate-700">
                            {formatConfidencePercent(selectedItem.extraction.confianca)}%
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  {selectedItem.status !== 'lancado' && selectedItem.status !== 'extraindo' && (
                    <button
                      type="button"
                      onClick={() =>
                        handleReprocessItem(selectedItem.id, 'high_precision')
                      }
                      className="px-2 py-1 text-[11px] font-medium text-slate-700 hover:text-slate-900 bg-white hover:bg-slate-100 border border-slate-200 rounded-md inline-flex items-center gap-1 shrink-0 cursor-pointer"
                      title="Fallback opcional: reextrair este PDF usando IA caso o layout local precise de apoio"
                    >
                      <Sparkles className="w-3 h-3 text-blue-600" />
                      <span>Reextrair com IA</span>
                    </button>
                  )}
                </div>

                {/* Corpo rolável do formulário */}
                <div className="flex-1 overflow-y-auto p-4 space-y-4">
                  {/* Estado de erro ou leitura em andamento */}
                  {selectedItem.status === 'extraindo' && (
                    <div className="p-3 rounded-lg bg-blue-50 border border-blue-200 text-xs text-blue-900 flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin text-blue-600 shrink-0" />
                      <span>
                        {selectedItem.extractionStageLabel ||
                          'Lendo camadas de texto, regras de layout e códigos de barras localmente...'}
                      </span>
                    </div>
                  )}

                  {selectedItem.status === 'erro' && (
                    <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-900 space-y-2">
                      <div className="flex items-start gap-2">
                        <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          <p className="font-semibold">Erro na extração automática</p>
                          <p className="mt-0.5 text-rose-800">{selectedItem.errorMessage}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => handleReprocessItem(selectedItem.id, 'standard')}
                          className="px-2.5 py-1 text-[11px] font-semibold bg-white border border-rose-300 text-rose-800 rounded-md hover:bg-rose-100 cursor-pointer"
                        >
                          Reler localmente
                        </button>
                        <button
                          type="button"
                          onClick={() => handleReprocessItem(selectedItem.id, 'high_precision')}
                          className="px-2.5 py-1 text-[11px] font-semibold bg-white border border-slate-300 text-slate-800 rounded-md hover:bg-slate-100 cursor-pointer"
                        >
                          Tentar com IA (fallback)
                        </button>
                      </div>
                    </div>
                  )}

                  {selectedItem.status === 'lancado' && (
                    <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      <span>
                        Despesa lançada com sucesso no Superlógica
                        {selectedItem.createdDespesaId ? ` (ID #${selectedItem.createdDespesaId})` : ''}
                        {selectedItem.layoutLearnedOnLaunch
                          ? ' · Layout atualizado na biblioteca compartilhada.'
                          : '.'}
                      </span>
                    </div>
                  )}

                  {selectedItem.autoQueuedForLearning &&
                    selectedItem.status !== 'lancado' &&
                    selectedItem.status !== 'extraindo' && (
                      <div className="px-3 py-2 rounded-lg bg-slate-50 border border-slate-200 text-[11px] text-slate-600 flex items-center justify-between gap-2">
                        <span>
                          Layout inédito ou com baixa confiança — enviado automaticamente à fila de aprendizado na nuvem. Ao confirmar o lançamento, suas correções também atualizam a regra.
                        </span>
                      </div>
                    )}

                  {selectedItem.mathValidation?.checked &&
                    !selectedItem.mathValidation.valid &&
                    !selectedItem.boletoDivergencia &&
                    selectedItem.status !== 'lancado' && (
                      <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-950 flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                        <div>
                          <p className="font-semibold">Conferência matemática pendente</p>
                          <p className="text-[11px] text-amber-900 mt-0.5">
                            {selectedItem.mathValidation.notes[0] ||
                              'Verifique se o Valor Bruto menos as retenções confere com o valor líquido/boleto.'}
                          </p>
                        </div>
                      </div>
                    )}

                  {/* Faixa de vinculação manual quando for Boleto avulso sem NF */}
                  {selectedItem.extraction?.tipoArquivo === 'boleto' &&
                    selectedItem.status !== 'lancado' && (
                      <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 space-y-2">
                        <div className="flex items-start gap-2 text-xs text-amber-950">
                          <Link2 className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                          <div>
                            <p className="font-semibold">Boleto sem NF vinculada</p>
                            <p className="text-[11px] text-amber-800 mt-0.5">
                              Vincule este boleto a uma Nota Fiscal da fila ou continue o lançamento avulso abaixo.
                            </p>
                          </div>
                        </div>
                        {linkableNfTargets.length > 0 && (
                          <div className="flex items-center gap-2">
                            <select
                              value={manualLinkTargetNfId}
                              onChange={(e) => setManualLinkTargetNfId(e.target.value)}
                              className="flex-1 px-2.5 py-1.5 text-xs bg-white border border-amber-300 rounded-md text-slate-800"
                            >
                              <option value="">Selecionar NF da fila...</option>
                              {linkableNfTargets.map((nf) => (
                                <option key={nf.id} value={nf.id}>
                                  {(nf.codigoCondominio3 || '---')} · {nf.draft.fornecedorNome || nf.fileName}
                                  {nf.draft.numeroDocumento ? ` · NF ${nf.draft.numeroDocumento}` : ''}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              disabled={!manualLinkTargetNfId}
                              onClick={() =>
                                handleManualLinkBoletoToNf(selectedItem.id, manualLinkTargetNfId)
                              }
                              className="px-3 py-1.5 text-xs font-semibold bg-amber-600 hover:bg-amber-700 text-white rounded-md disabled:opacity-40 cursor-pointer shrink-0"
                            >
                              Vincular
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                  {/* Alerta de divergência Boleto x Valor Líquido NF */}
                  {selectedItem.boletoDivergencia && (
                    <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-950 flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      <div>
                        <p className="font-semibold">Divergência entre valor do boleto e líquido da NF</p>
                        <p className="text-[11px] font-mono tabular-nums text-amber-900 mt-0.5">
                          Líquido NF: R$ {formatNumberPtBr(selectedItem.boletoDivergencia.valorLiquidoNf)} · Boletos: R$ {formatNumberPtBr(selectedItem.boletoDivergencia.somaBoletos)} · Dif.: R$ {formatNumberPtBr(selectedItem.boletoDivergencia.diferenca)}
                        </p>
                      </div>
                    </div>
                  )}

                  {/* Alerta real de possível duplicidade na Superlógica */}
                  {duplicateMatches.length > 0 && selectedItem.status !== 'lancado' && (
                    <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-950 space-y-1.5">
                      <div className="flex items-center gap-1.5 font-semibold text-rose-800">
                        <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                        <span>Possível despesa duplicada encontrada no Superlógica</span>
                      </div>
                      <div className="space-y-1 pl-5">
                        {duplicateMatches.map((dup) => (
                          <div
                            key={dup.id}
                            className="text-[11px] text-rose-900 font-mono tabular-nums"
                          >
                            Doc {dup.numeroDocumento || 'S/N'} · Venc {dup.vencimento.split('-').reverse().join('/')} · R$ {formatNumberPtBr(dup.valor)} · {dup.liquidada ? 'Paga' : 'Pendente'}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Feedback de submissão */}
                  {submitFeedback && (
                    <div
                      className={`p-3 rounded-lg border text-xs flex items-start justify-between gap-2 ${
                        submitFeedback.type === 'success'
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                          : 'bg-rose-50 border-rose-200 text-rose-900'
                      }`}
                    >
                      <div className="flex items-start gap-2">
                        {submitFeedback.type === 'success' ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                        ) : (
                          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                        )}
                        <span>{submitFeedback.message}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSubmitFeedback(null)}
                        className="text-slate-400 hover:text-slate-700 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}

                  {/* Tipo de lançamento: Despesa Única | Despesa Parcelada */}
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-700">Tipo de lançamento</span>
                    <div className="inline-flex bg-slate-100 p-0.5 rounded-lg text-xs">
                      <button
                        type="button"
                        onClick={() => handleToggleModoLancamento('unica')}
                        className={`px-3 py-1 rounded-md transition-colors cursor-pointer ${
                          selectedItem.draft.modoLancamento === 'unica'
                            ? 'bg-white text-slate-900 font-semibold shadow-2xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Despesa Única
                      </button>
                      <button
                        type="button"
                        onClick={() => handleToggleModoLancamento('parcelada')}
                        className={`px-3 py-1 rounded-md transition-colors inline-flex items-center gap-1 cursor-pointer ${
                          selectedItem.draft.modoLancamento === 'parcelada'
                            ? 'bg-white text-slate-900 font-semibold shadow-2xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <Layers className="w-3 h-3" />
                        <span>Despesa Parcelada</span>
                      </button>
                    </div>
                  </div>

                  {/* SEÇÃO 1: Condomínio e Fornecedor */}
                  <div className="space-y-3 pt-2 border-t border-slate-100">
                    {/* Condomínio */}
                    <div ref={condoPickerRef} className="relative">
                      <div className="flex items-center justify-between mb-1">
                        <label className="text-xs font-medium text-slate-700">
                          Condomínio *
                        </label>
                        {selectedItem.extraction?.tomador.cnpj && (
                          <span className="text-[11px] font-mono tabular-nums text-slate-400">
                            CNPJ Tomador: {selectedItem.extraction.tomador.cnpj}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => setCondoPickerOpen((o) => !o)}
                        className={`w-full px-3 py-2 text-left text-xs border rounded-lg flex items-center justify-between gap-2 cursor-pointer ${
                          activeCondoObj
                            ? 'bg-white border-slate-200 text-slate-900 hover:border-slate-300'
                            : 'bg-amber-50/50 border-amber-300 text-amber-900'
                        }`}
                      >
                        <span className="truncate">
                          {activeCondoObj ? (() => {
                            const code = extractCondominioCode3(activeCondoObj) || activeCondoObj.id;
                            const cleanNome = String(activeCondoObj.nome || '')
                              .replace(new RegExp(`^0*${String(code).replace(/^0+/, '')}\\s*[-–—]?\\s*`), '')
                              .trim();
                            return (
                              <>
                                <span className="font-mono tabular-nums font-semibold mr-1.5">
                                  {code}
                                </span>
                                {cleanNome || activeCondoObj.nome}
                              </>
                            );
                          })() : (
                            'Selecionar condomínio (não identificado automaticamente)...'
                          )}
                        </span>
                        <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      </button>

                      {condoPickerOpen && (
                        <div className="absolute left-0 right-0 top-full mt-1 bg-white border border-slate-200 rounded-lg shadow-lg z-30 overflow-hidden">
                          <div className="p-2 border-b border-slate-100">
                            <div className="relative">
                              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                              <input
                                type="text"
                                value={condoSearch}
                                onChange={(e) => setCondoSearch(e.target.value)}
                                placeholder="Buscar por código, nome ou CNPJ..."
                                autoFocus
                                className="w-full pl-8 pr-2.5 py-1.5 text-xs border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                              />
                            </div>
                          </div>
                          <div className="max-h-52 overflow-y-auto py-1">
                            {filteredCondominios.map((c) => {
                              const selected = String(c.id) === String(activeCondominioId);
                              const code = extractCondominioCode3(c) || c.id;
                              const cleanNome = String(c.nome || '')
                                .replace(new RegExp(`^0*${String(code).replace(/^0+/, '')}\\s*[-–—]?\\s*`), '')
                                .trim();
                              return (
                                <button
                                  key={c.id}
                                  type="button"
                                  onClick={() => {
                                    updateSelectedDraft((d) => ({
                                      ...d,
                                      condominioId: c.id,
                                    }));
                                    setCondoPickerOpen(false);
                                    setCondoSearch('');
                                  }}
                                  className={`w-full px-3 py-1.5 text-left text-xs flex items-center justify-between gap-2 cursor-pointer ${
                                    selected
                                      ? 'bg-blue-50 text-blue-700 font-semibold'
                                      : 'text-slate-700 hover:bg-slate-50'
                                  }`}
                                >
                                  <span className="truncate">
                                    <span className="font-mono tabular-nums opacity-70 mr-1.5">
                                      {code}
                                    </span>
                                    {cleanNome || c.nome}
                                  </span>
                                  {selected && <Check className="w-3.5 h-3.5 shrink-0" />}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Fornecedor */}
                    <div ref={supplierPickerRef} className="relative">
                      <div className="flex items-center justify-between mb-1">
                        <label className="text-xs font-medium text-slate-700">
                          Fornecedor *
                        </label>
                        {selectedItem.draft.fornecedorCpfCnpj && (
                          <span className="text-[11px] font-mono tabular-nums text-slate-400">
                            {selectedItem.draft.fornecedorCpfCnpj}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setSupplierPickerOpen((o) => !o)}
                          className={`flex-1 min-w-0 px-3 py-2 text-left text-xs border rounded-lg flex items-center justify-between gap-2 cursor-pointer ${
                            selectedItem.draft.fornecedorId
                              ? 'bg-white border-slate-200 text-slate-900 hover:border-slate-300'
                              : 'bg-amber-50/50 border-amber-300 text-slate-900'
                          }`}
                        >
                          <span className="truncate">
                            {selectedItem.draft.fornecedorNome || 'Selecionar fornecedor...'}
                          </span>
                          <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        </button>

                        {!selectedItem.draft.fornecedorId && (
                          <button
                            type="button"
                            onClick={() => setQuickSupplierModalOpen(true)}
                            className="px-2.5 py-2 text-xs font-semibold text-amber-900 bg-amber-100 hover:bg-amber-200 border border-amber-300 rounded-lg inline-flex items-center gap-1 shrink-0 cursor-pointer"
                            title="Cadastrar fornecedor na Superlógica com revisão rápida"
                          >
                            <UserPlus className="w-3.5 h-3.5" />
                            <span>Cadastrar</span>
                          </button>
                        )}
                      </div>

                      {!selectedItem.draft.fornecedorId && selectedItem.draft.fornecedorNome && (
                        <p className="mt-1 text-[11px] text-amber-700">
                          Fornecedor não localizado no Superlógica. Clique em <strong>Cadastrar</strong> para revisar o nome formatado e criar em 1 clique, ou selecione um existente.
                        </p>
                      )}

                      {supplierPickerOpen && (
                        <div className="absolute left-0 right-0 top-full mt-1 bg-white border border-slate-200 rounded-lg shadow-lg z-30 overflow-hidden">
                          <div className="p-2 border-b border-slate-100 flex items-center gap-1.5">
                            <div className="relative flex-1">
                              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                              <input
                                type="text"
                                value={supplierSearch}
                                onChange={(e) => setSupplierSearch(e.target.value)}
                                placeholder="Buscar fornecedor por nome ou CPF/CNPJ..."
                                autoFocus
                                className="w-full pl-8 pr-2.5 py-1.5 text-xs border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                              />
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setSupplierPickerOpen(false);
                                setQuickSupplierModalOpen(true);
                              }}
                              className="px-2.5 py-1.5 text-[11px] font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md whitespace-nowrap cursor-pointer"
                            >
                              + Novo
                            </button>
                          </div>
                          <div className="max-h-52 overflow-y-auto py-1">
                            {filteredSuppliers.length === 0 ? (
                              <p className="px-3 py-3 text-center text-xs text-slate-400">
                                Nenhum fornecedor encontrado.
                              </p>
                            ) : (
                              filteredSuppliers.map((fav) => {
                                const selected = fav.id === selectedItem.draft.fornecedorId;
                                return (
                                  <button
                                    key={fav.id}
                                    type="button"
                                    onClick={() => {
                                      updateSelectedDraft((d) => ({
                                        ...d,
                                        fornecedorId: fav.id,
                                        fornecedorNome: fav.nome,
                                        fornecedorCpfCnpj: fav.cpfCnpj || d.fornecedorCpfCnpj,
                                      }));
                                      setSupplierPickerOpen(false);
                                      setSupplierSearch('');
                                    }}
                                    className={`w-full px-3 py-1.5 text-left text-xs flex items-center justify-between gap-2 cursor-pointer ${
                                      selected
                                        ? 'bg-blue-50 text-blue-700 font-semibold'
                                        : 'text-slate-700 hover:bg-slate-50'
                                    }`}
                                  >
                                    <div className="min-w-0">
                                      <div className="truncate">{fav.nome}</div>
                                      {fav.cpfCnpj && (
                                        <div className="text-[10px] font-mono text-slate-400">
                                          {fav.cpfCnpj}
                                        </div>
                                      )}
                                    </div>
                                    {selected && <Check className="w-3.5 h-3.5 shrink-0" />}
                                  </button>
                                );
                              })
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* SEÇÃO 2: Documento & Pagamento */}
                  <div className="space-y-3 pt-3 border-t border-slate-100">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      Documento e Pagamento
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Tipo
                        </label>
                        <select
                          value={selectedItem.draft.tipoDocumentoId}
                          onChange={(e) =>
                            updateSelectedDraft((d) => ({
                              ...d,
                              tipoDocumentoId: e.target.value,
                            }))
                          }
                          className="w-full px-2.5 py-2 text-xs border border-slate-200 rounded-lg bg-white text-slate-900"
                        >
                          {TIPOS_DOCUMENTO.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.nome}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Nº Documento
                        </label>
                        <input
                          type="text"
                          value={selectedItem.draft.numeroDocumento}
                          onChange={(e) =>
                            updateSelectedDraft((d) => ({
                              ...d,
                              numeroDocumento: e.target.value,
                            }))
                          }
                          placeholder="Ex: 64162"
                          className="w-full px-2.5 py-2 text-xs font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Emissão
                        </label>
                        <MaskedDateInput
                          value={selectedItem.draft.dataEmissao}
                          onChange={(iso) =>
                            updateSelectedDraft((d) => ({
                              ...d,
                              dataEmissao: iso,
                              retencoes: d.retencoes.map((r) => ({
                                ...r,
                                vencimento: calcularVencimentoRetencao(
                                  r.imposto,
                                  iso,
                                  d.vencimento || d.parcelas[0]?.vencimento || iso,
                                  impostosList
                                ),
                              })),
                            }))
                          }
                          className="w-full px-2.5 py-2 text-xs font-mono tabular-nums border border-slate-200 rounded-lg"
                        />
                      </div>

                      {selectedItem.draft.modoLancamento === 'unica' && (
                        <>
                          <div>
                            <label className="block text-xs font-medium text-slate-700 mb-1">
                              Vencimento *
                            </label>
                            <MaskedDateInput
                              value={selectedItem.draft.vencimento}
                              onChange={(iso) =>
                                updateSelectedDraft((d) => ({
                                  ...d,
                                  vencimento: iso,
                                  retencoes: d.retencoes.map((r) => ({
                                    ...r,
                                    vencimento: calcularVencimentoRetencao(
                                      r.imposto,
                                      d.dataEmissao,
                                      iso,
                                      impostosList
                                    ),
                                  })),
                                }))
                              }
                              className={`w-full px-2.5 py-2 text-xs font-mono tabular-nums border rounded-lg ${
                                !selectedItem.draft.vencimento
                                  ? 'border-amber-400 bg-amber-50/40'
                                  : 'border-slate-200'
                              }`}
                            />
                          </div>

                          <div className="col-span-2 sm:col-span-1">
                            <label className="block text-xs font-medium text-slate-700 mb-1">
                              Forma Pagto
                            </label>
                            <select
                              value={selectedItem.draft.formaPagamento}
                              onChange={(e) =>
                                updateSelectedDraft((d) => ({
                                  ...d,
                                  formaPagamento: e.target.value,
                                }))
                              }
                              className="w-full px-2.5 py-2 text-xs border border-slate-200 rounded-lg bg-white text-slate-900"
                            >
                              {FORMAS_PAGAMENTO.map((fp) => (
                                <option key={fp.id} value={fp.id}>
                                  {fp.nome}
                                </option>
                              ))}
                            </select>
                          </div>
                        </>
                      )}
                    </div>

                    {selectedItem.draft.modoLancamento === 'unica' &&
                      selectedItem.draft.formaPagamento === '0' && (
                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">
                            Linha Digitável do Boleto
                          </label>
                          <input
                            type="text"
                            value={formatLinhaDigitavelDisplay(selectedItem.draft.codigoBarras)}
                            onChange={(e) =>
                              updateSelectedDraft((d) => ({
                                ...d,
                                codigoBarras: onlyDigits(e.target.value),
                              }))
                            }
                            placeholder="47 ou 48 dígitos do código de barras"
                            className="w-full px-2.5 py-2 text-xs font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                          />
                        </div>
                      )}
                  </div>

                  {/* SEÇÃO 3: Sugestões em 1 Clique + Apropriação Contábil */}
                  <div className="space-y-3 pt-3 border-t border-slate-100">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                        Classificação Contábil (Apropriação)
                      </span>
                      {loadingContasCondoId === activeCondominioId && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                          <Loader2 className="w-3 h-3 animate-spin" />
                          Carregando plano de contas...
                        </span>
                      )}
                    </div>

                    {/* Sugestões do Histórico Real do Fornecedor (apenas 1 clique — nunca auto-preenche) */}
                    {oneClickSuggestions.length > 0 && (
                      <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1.5">
                        <div className="text-[11px] font-medium text-slate-600">
                          Sugestões do histórico real deste fornecedor (clique para aplicar):
                        </div>
                        <div className="flex flex-col gap-1">
                          {oneClickSuggestions.map((sug, idx) => (
                            <button
                              key={`${sug.contaCodigo}_${idx}`}
                              type="button"
                              onClick={() =>
                                updateSelectedDraft((d) => ({
                                  ...d,
                                  contaContabil: sug.contaCodigo,
                                  complemento: sug.complemento || d.complemento,
                                }))
                              }
                              className="w-full text-left px-2.5 py-1.5 rounded-md bg-white hover:bg-blue-50 border border-slate-200 hover:border-blue-300 text-xs transition-colors flex items-center justify-between gap-2 cursor-pointer"
                            >
                              <span className="truncate text-slate-800">
                                <span className="font-mono font-semibold text-blue-700 mr-1.5">
                                  {sug.contaCodigo}
                                </span>
                                {sug.contaNome}
                                {sug.complemento ? ` · ${sug.complemento}` : ''}
                              </span>
                              <span className="text-[10px] text-slate-400 shrink-0 font-mono tabular-nums">
                                {sug.scope === 'condominio' ? 'neste cond.' : 'outros'} ({sug.count}x)
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Conta Contábil (Categoria) *
                      </label>
                      <AccountCombobox
                        contas={activeContas}
                        value={selectedItem.draft.contaContabil}
                        onChange={(codigo) =>
                          updateSelectedDraft((d) => ({
                            ...d,
                            contaContabil: codigo,
                          }))
                        }
                        suggestedAccountItems={accountSuggestions}
                        suggestionsLoading={isComplementoHistoryLoading(activeCondominioId)}
                        placeholder={
                          activeCondominioId
                            ? 'Selecione a conta analítica...'
                            : 'Selecione o condomínio primeiro'
                        }
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Complemento
                      </label>
                      <ComplementoInput
                        value={selectedItem.draft.complemento}
                        onChange={(val) =>
                          updateSelectedDraft((d) => ({
                            ...d,
                            complemento: val,
                          }))
                        }
                        suggestions={complementoSuggestions}
                        loading={isComplementoHistoryLoading(activeCondominioId)}
                        placeholder="Ex: Manutenção mensal elevadores 12/2026"
                        className="w-full px-2.5 py-2 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Valor Bruto (R$) *
                        </label>
                        <input
                          type="text"
                          value={selectedItem.draft.valorBruto}
                          onChange={(e) =>
                            updateSelectedDraft((d) => ({
                              ...d,
                              valorBruto: e.target.value,
                            }))
                          }
                          placeholder="0,00"
                          className="w-full px-2.5 py-2 text-xs font-mono tabular-nums font-semibold border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Grupo de Saldo
                        </label>
                        <select
                          value={selectedItem.draft.idGrupoSaldo}
                          onChange={(e) =>
                            updateSelectedDraft((d) => ({
                              ...d,
                              idGrupoSaldo: e.target.value,
                            }))
                          }
                          className="w-full px-2.5 py-2 text-xs border border-slate-200 rounded-lg bg-white text-slate-900"
                        >
                          {GRUPOS_SALDO.map((gs) => (
                            <option key={gs.id} value={gs.id}>
                              {gs.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </div>

                  {/* SEÇÃO 4: Impostos a Recolher (ISS, PIS/COFINS/CSLL, INSS, IR) */}
                  <div className="space-y-2.5 pt-3 border-t border-slate-100">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                        Retenções de Impostos ({selectedItem.draft.retencoes.length})
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          updateSelectedDraft((d) => {
                            const defaultImpId = impostosList[0]?.id || '2';
                            const nextRow: DraftRetencaoRow = {
                              id: `ret_add_${Date.now()}`,
                              imposto: defaultImpId,
                              aliquota: '',
                              vencimento: calcularVencimentoRetencao(
                                defaultImpId,
                                d.dataEmissao,
                                d.vencimento || d.parcelas[0]?.vencimento || d.dataEmissao,
                                impostosList
                              ),
                              valor: '',
                              reter: true,
                              complemento: '',
                            };
                            return { ...d, retencoes: [...d.retencoes, nextRow] };
                          })
                        }
                        className="text-xs font-medium text-blue-600 hover:text-blue-800 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Adicionar imposto</span>
                      </button>
                    </div>

                    {selectedItem.draft.retencoes.length === 0 ? (
                      <p className="text-xs text-slate-400">
                        Nenhuma retenção identificada nesta nota.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {selectedItem.draft.retencoes.map((ret) => (
                          <div
                            key={ret.id}
                            className="p-2.5 rounded-lg border border-slate-200 bg-slate-50/50 space-y-2"
                          >
                            <div className="grid grid-cols-12 gap-2 items-center">
                              <div className="col-span-5">
                                <select
                                  value={ret.imposto}
                                  onChange={(e) => {
                                    const newImpId = e.target.value;
                                    updateSelectedDraft((d) => {
                                      const nextRets = d.retencoes.map((r) =>
                                        r.id === ret.id
                                          ? {
                                              ...r,
                                              imposto: newImpId,
                                              vencimento: calcularVencimentoRetencao(
                                                newImpId,
                                                d.dataEmissao,
                                                d.vencimento || d.parcelas[0]?.vencimento || d.dataEmissao,
                                                impostosList
                                              ),
                                            }
                                          : r
                                      );
                                      const hasPcc = nextRets.some((r) =>
                                        isImpostoPcc(r.imposto, impostosList)
                                      );
                                      return {
                                        ...d,
                                        retencoes: nextRets,
                                        naturezaRendimento:
                                          hasPcc && !d.naturezaRendimento
                                            ? NATUREZA_RENDIMENTO_PCC_PADRAO
                                            : d.naturezaRendimento,
                                      };
                                    });
                                  }}
                                  className="w-full px-2 py-1.5 text-xs border border-slate-200 rounded-md bg-white text-slate-800"
                                >
                                  {impostosList.map((imp) => (
                                    <option key={imp.id} value={imp.id}>
                                      {formatImpostoOptionLabel(imp)}
                                    </option>
                                  ))}
                                </select>
                              </div>

                              <div className="col-span-3">
                                <input
                                  type="text"
                                  value={ret.valor}
                                  onChange={(e) =>
                                    updateSelectedDraft((d) => ({
                                      ...d,
                                      retencoes: d.retencoes.map((r) =>
                                        r.id === ret.id ? { ...r, valor: e.target.value } : r
                                      ),
                                    }))
                                  }
                                  placeholder="Valor R$"
                                  className="w-full px-2 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md bg-white"
                                />
                              </div>

                              <div className="col-span-3">
                                <MaskedDateInput
                                  value={ret.vencimento}
                                  onChange={(iso) =>
                                    updateSelectedDraft((d) => ({
                                      ...d,
                                      retencoes: d.retencoes.map((r) =>
                                        r.id === ret.id ? { ...r, vencimento: iso } : r
                                      ),
                                    }))
                                  }
                                  className="w-full px-2 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md bg-white"
                                />
                              </div>

                              <div className="col-span-1 flex justify-end">
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateSelectedDraft((d) => ({
                                      ...d,
                                      retencoes: d.retencoes.filter((r) => r.id !== ret.id),
                                    }))
                                  }
                                  className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                                  title="Remover retenção"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>

                            <div className="flex items-center justify-between gap-2 text-[11px] text-slate-600">
                              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={ret.reter}
                                  onChange={(e) =>
                                    updateSelectedDraft((d) => ({
                                      ...d,
                                      retencoes: d.retencoes.map((r) =>
                                        r.id === ret.id ? { ...r, reter: e.target.checked } : r
                                      ),
                                    }))
                                  }
                                  className="rounded border-slate-300 text-blue-600"
                                />
                                <span>Reter (abater do líquido)</span>
                              </label>
                              {ret.aliquota && (
                                <span className="font-mono tabular-nums text-slate-500">
                                  Alíquota: {ret.aliquota}%
                                </span>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Tributação EFD-Reinf (exibida quando houver PCC/INSS ou expandida manualmente) */}
                    {(hasPccRetencao || hasInssRetencao || showTributacao) && (
                      <div className="border border-slate-200 rounded-lg overflow-hidden">
                        <button
                          type="button"
                          onClick={() => setShowTributacao((v) => !v)}
                          className="w-full px-3 py-2 bg-slate-50 flex items-center justify-between text-xs font-medium text-slate-700 cursor-pointer"
                        >
                          <span className="flex items-center gap-1.5">
                            <span>Tributação EFD-Reinf</span>
                            {(isNaturezaMissing || isServicoMissingForInss) && (
                              <span className="text-[11px] text-amber-700 font-semibold">
                                · Atenção: preencher dados fiscais
                              </span>
                            )}
                          </span>
                          {showTributacao ? (
                            <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                          )}
                        </button>

                        {(showTributacao || isNaturezaMissing || isServicoMissingForInss) && (
                          <div className="p-3 space-y-2.5 bg-white border-t border-slate-200">
                            <div>
                              <label className="block text-[11px] font-medium text-slate-700 mb-1">
                                Natureza de Rendimento
                              </label>
                              <select
                                value={selectedItem.draft.naturezaRendimento}
                                onChange={(e) =>
                                  updateSelectedDraft((d) => ({
                                    ...d,
                                    naturezaRendimento: e.target.value,
                                  }))
                                }
                                className="w-full px-2 py-1.5 text-xs border border-slate-200 rounded-md bg-white"
                              >
                                <option value="">Selecionar...</option>
                                {NATUREZAS_RENDIMENTO.map((n) => (
                                  <option key={n.codigo} value={n.codigo}>
                                    {n.codigo} - {n.descricao}
                                  </option>
                                ))}
                              </select>
                            </div>

                            {hasInssRetencao && (
                              <div>
                                <label className="block text-[11px] font-medium text-slate-700 mb-1">
                                  Serviço Prestado (INSS / Cessão de Mão de Obra)
                                </label>
                                <select
                                  value={selectedItem.draft.servicoPrestado}
                                  onChange={(e) =>
                                    updateSelectedDraft((d) => ({
                                      ...d,
                                      servicoPrestado: e.target.value,
                                    }))
                                  }
                                  className="w-full px-2 py-1.5 text-xs border border-slate-200 rounded-md bg-white"
                                >
                                  <option value="">Selecionar...</option>
                                  {SERVICOS_PRESTADOS.map((s) => (
                                    <option key={s.codigo} value={s.codigo}>
                                      {s.codigo} - {s.descricao}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            )}

                            <div>
                              <label className="block text-[11px] font-medium text-slate-700 mb-1">
                                Classificação Tributária (opcional)
                              </label>
                              <select
                                value={selectedItem.draft.classificacaoTributaria}
                                onChange={(e) =>
                                  updateSelectedDraft((d) => ({
                                    ...d,
                                    classificacaoTributaria: e.target.value,
                                  }))
                                }
                                className="w-full px-2 py-1.5 text-xs border border-slate-200 rounded-md bg-white"
                              >
                                <option value="">Selecionar...</option>
                                {CLASSIFICACOES_TRIBUTARIAS.map((c) => (
                                  <option key={c.codigo} value={c.codigo}>
                                    {c.codigo} - {c.descricao}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* SEÇÃO 5: Grade de Parcelas (quando modoLancamento === 'parcelada') */}
                  {selectedItem.draft.modoLancamento === 'parcelada' && (
                    <div className="space-y-2.5 pt-3 border-t border-slate-100">
                      <div className="flex items-end justify-between gap-3">
                        <div>
                          <label
                            htmlFor="pdf-num-parcelas-input"
                            className="block text-xs font-medium text-slate-700 mb-1"
                          >
                            Nº de Parcelas
                          </label>
                          <input
                            id="pdf-num-parcelas-input"
                            type="text"
                            inputMode="numeric"
                            value={parcelasCountInput}
                            onChange={(e) => handleParcelasCountChange(e.target.value)}
                            onBlur={() => {
                              const parsed = parseInt(parcelasCountInput, 10);
                              if (!Number.isFinite(parsed) || parsed < 2) {
                                setParcelasCountInput(
                                  String(selectedItem.draft.parcelas.length || 2)
                                );
                              } else if (parsed > 60) {
                                handleParcelasCountChange('60');
                              }
                            }}
                            placeholder="Ex: 3"
                            className="w-24 px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            updateSelectedDraft((d) => {
                              const values = distributeNetEvenly(
                                draftMetrics.liquido,
                                d.parcelas.length || 2
                              );
                              return {
                                ...d,
                                parcelas: d.parcelas.map((p, idx) => ({
                                  ...p,
                                  valor: formatNumberPtBr(values[idx] ?? 0),
                                })),
                              };
                            })
                          }
                          className="text-xs font-medium text-blue-600 hover:text-blue-800 pb-1.5 cursor-pointer"
                        >
                          Dividir igualmente
                        </button>
                      </div>

                      <div className="space-y-2">
                        {selectedItem.draft.parcelas.map((parc, idx) => (
                          <div
                            key={parc.id}
                            className="p-2.5 rounded-lg border border-slate-200 bg-slate-50/50 space-y-2"
                          >
                            <div className="flex items-center justify-between text-[11px] font-medium text-slate-600">
                              <span className="font-mono tabular-nums">
                                Parcela {idx + 1} de {selectedItem.draft.parcelas.length}
                              </span>
                              {selectedItem.draft.parcelas.length > 2 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateSelectedDraft((d) => ({
                                      ...d,
                                      parcelas: d.parcelas
                                        .filter((p) => p.id !== parc.id)
                                        .map((p, i, arr) => ({
                                          ...p,
                                          numeroParcela: i + 1,
                                          totalParcelas: arr.length,
                                        })),
                                    }))
                                  }
                                  className="text-slate-400 hover:text-rose-600 cursor-pointer"
                                >
                                  Remover
                                </button>
                              )}
                            </div>
                            <div className="grid grid-cols-3 gap-2">
                              <MaskedDateInput
                                value={parc.vencimento}
                                onChange={(iso) =>
                                  updateSelectedDraft((d) => ({
                                    ...d,
                                    parcelas: d.parcelas.map((p) =>
                                      p.id === parc.id ? { ...p, vencimento: iso } : p
                                    ),
                                  }))
                                }
                                className="w-full px-2 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md bg-white"
                              />
                              <input
                                type="text"
                                value={parc.valor}
                                onChange={(e) =>
                                  updateSelectedDraft((d) => ({
                                    ...d,
                                    parcelas: d.parcelas.map((p) =>
                                      p.id === parc.id ? { ...p, valor: e.target.value } : p
                                    ),
                                  }))
                                }
                                placeholder="Valor líquido"
                                className="w-full px-2 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md bg-white"
                              />
                              <select
                                value={parc.formaPagamento}
                                onChange={(e) =>
                                  updateSelectedDraft((d) => ({
                                    ...d,
                                    parcelas: d.parcelas.map((p) =>
                                      p.id === parc.id
                                        ? { ...p, formaPagamento: e.target.value }
                                        : p
                                    ),
                                  }))
                                }
                                className="w-full px-2 py-1.5 text-xs border border-slate-200 rounded-md bg-white"
                              >
                                {FORMAS_PAGAMENTO.map((fp) => (
                                  <option key={fp.id} value={fp.id}>
                                    {fp.nome}
                                  </option>
                                ))}
                              </select>
                            </div>
                            {parc.formaPagamento === '0' && (
                              <input
                                type="text"
                                value={formatLinhaDigitavelDisplay(parc.codigoBarras)}
                                onChange={(e) =>
                                  updateSelectedDraft((d) => ({
                                    ...d,
                                    parcelas: d.parcelas.map((p) =>
                                      p.id === parc.id
                                        ? { ...p, codigoBarras: onlyDigits(e.target.value) }
                                        : p
                                    ),
                                  }))
                                }
                                placeholder="Linha digitável desta parcela"
                                className="w-full px-2 py-1.5 text-[11px] font-mono tabular-nums border border-slate-200 rounded-md bg-white"
                              />
                            )}
                          </div>
                        ))}
                      </div>

                      {Math.abs(draftMetrics.parcelasDiff) >= 0.01 && (
                        <div className="p-2 rounded-md bg-amber-50 border border-amber-200 text-[11px] font-mono tabular-nums text-amber-900">
                          Soma das parcelas: R$ {formatNumberPtBr(draftMetrics.somaParcelas)} · Líquido esperado: R$ {formatNumberPtBr(draftMetrics.liquido)} (Dif.: R$ {formatNumberPtBr(draftMetrics.parcelasDiff)})
                        </div>
                      )}
                    </div>
                  )}

                  {/* Observações */}
                  <div className="pt-2 border-t border-slate-100">
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Observações (opcional)
                    </label>
                    <input
                      type="text"
                      value={selectedItem.draft.observacoes}
                      onChange={(e) =>
                        updateSelectedDraft((d) => ({
                          ...d,
                          observacoes: e.target.value,
                        }))
                      }
                      placeholder="Observações internas da despesa"
                      className="w-full px-2.5 py-2 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>
                </div>

                {/* Rodapé fixo com resumo financeiro e CTAs */}
                <div className="px-4 py-3 border-t border-slate-200 bg-slate-50 space-y-2.5">
                  <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                    <span className="text-slate-600">
                      Bruto R$ {formatNumberPtBr(draftMetrics.bruto)}
                      {draftMetrics.totalRetido > 0
                        ? ` · Ret. -R$ ${formatNumberPtBr(draftMetrics.totalRetido)}`
                        : ''}
                    </span>
                    <span className="font-bold text-slate-900">
                      Líquido R$ {formatNumberPtBr(draftMetrics.liquido)}
                    </span>
                  </div>

                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      disabled={
                        submitting ||
                        selectedItem.status === 'lancado' ||
                        selectedItem.status === 'extraindo'
                      }
                      onClick={() => handleSubmitExpense(false)}
                      className="px-3 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg cursor-pointer disabled:opacity-45"
                    >
                      Salvar e permanecer
                    </button>
                    <button
                      type="button"
                      disabled={
                        submitting ||
                        selectedItem.status === 'lancado' ||
                        selectedItem.status === 'extraindo'
                      }
                      onClick={() => handleSubmitExpense(true)}
                      className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
                    >
                      {submitting ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Send className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {selectedItem.status === 'lancado'
                          ? 'Já lançada'
                          : 'Salvar e ir para a próxima'}
                      </span>
                    </button>
                  </div>
                </div>
              </>
            )}
          </section>
        </div>
      )}

      {/* Modal de Cadastro Semi-Automático de Fornecedor */}
      <QuickRegisterSupplierModal
        isOpen={quickSupplierModalOpen}
        onClose={() => setQuickSupplierModalOpen(false)}
        sessionToken={sessionToken}
        condominioId={activeCondominioId}
        initialCpfCnpj={
          selectedItem?.draft.fornecedorCpfCnpj ||
          selectedItem?.extraction?.emissor.cpfCnpj ||
          ''
        }
        initialNome={formatSupplierNamePtBr(
          selectedItem?.draft.fornecedorNome ||
            selectedItem?.extraction?.emissor.razaoSocial ||
            ''
        )}
        initialFantasia={formatSupplierNamePtBr(
          selectedItem?.extraction?.emissor.nomeFantasia || ''
        )}
        onCreated={handleQuickSupplierCreated}
      />

      {/* Painel Lateral de Layouts Compartilhados e Fila da IA Instrutora */}
      <PdfLayoutLearningDrawer
        isOpen={layoutDrawerOpen}
        onClose={() => setLayoutDrawerOpen(false)}
        rules={layoutRules}
        learningQueue={learningQueue}
        loading={loadingLayoutMemory}
        processingQueue={processingLearningQueue}
        openLocalItemsCount={
          queue.filter(
            (it) =>
              it.status !== 'lancado' &&
              it.status !== 'aguardando' &&
              it.status !== 'extraindo' &&
              Boolean(it.docMap)
          ).length
        }
        lastRunFeedback={layoutDrawerFeedback}
        onRefresh={() => void refreshLayoutMemory(true)}
        onRunInstructorNow={handleRunCloudInstructorNow}
        onToggleRuleActive={handleToggleRuleActive}
        onDeleteRule={handleDeleteRule}
        onDeleteQueueItem={handleDeleteQueueItem}
        onReapplyRulesToBatch={handleReapplyRulesToBatch}
      />
    </div>
  );
};
