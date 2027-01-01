import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { 
  fetchContasAnaliticas, 
  fetchContasBancarias,
  submitDespesa,
  fetchFavorecidos,
  fetchAllFavorecidosCatalog,
  getCachedFavorecidosCatalog,
  upsertGlobalFavorecidosCatalog,
  subscribeFavorecidosCatalog,
  fetchImpostos,
  fetchDespesas,
  isValidAnalyticalAccountCode,
  ApropriacaoInputItem,
  DespesaParcelaInput
} from '../lib/superlogica';
import { 
  ContaAnalitica, 
  ContaBancariaItem,
  FORMAS_PAGAMENTO, 
  TIPOS_DOCUMENTO, 
  TipoRecorrencia, 
  FavorecidoItem,
  ImpostoItem,
  CondominioItem,
  DespesaItem,
  PrefillRecurrentData,
  ExpenseCreatedCallbackOptions,
  GRUPOS_SALDO,
  resolveGrupoSaldo,
  resolveTipoDocumentoId
} from '../types';
import { FavorecidosModal } from './FavorecidosModal';
import { AccountCombobox } from './AccountCombobox';
import { ListSelectButton } from './ListSelectButton';
import { MaskedDateInput, MaskedDateInputHandle } from './MaskedDateInput';
import { DespesasSemelhantesModal } from './DespesasSemelhantesModal';
import { ViewExpenseModal } from './ViewExpenseModal';
import { RecorrenteSemelhanteModal, CurrentLaunchSummary } from './RecorrenteSemelhanteModal';
import { ComplementoInput } from './ComplementoInput';
import { ConsumoMatriculaInput } from './ConsumoMatriculaInput';
import { normalizeSearchText, filterAndSortCondominios } from '../lib/stringUtils';
import { extractCompleteCpfCnpj } from '../lib/cnpjLookup';
import {
  isComplementEqualToCategory,
  extractRealComplementFromDespesa,
  getCompetenciasForDueDate,
  prefetchPendingRecurrentForCondominio,
  getCachedOrAwaitedPendingRecurrent,
  findSimilarPendingRecurrentExpenses,
  SimilarRecurrentMatch,
} from '../lib/recurrentExpensesService';
import {
  ingestDespesasIntoComplementoIndex,
  ensureComplementoHistoryLoaded,
  getComplementoSuggestionsForAccount,
  getAccountSuggestionsForSupplier,
  recordComplementoUsage,
  recordSupplierAccountUsage,
  subscribeComplementoHistory,
  getComplementoIndexVersion,
  isComplementoHistoryLoading,
  ComplementoSuggestionItem,
  AccountSuggestionItem,
} from '../lib/complementoHistoryService';
import { 
  CLASSIFICACOES_TRIBUTARIAS, 
  SERVICOS_PRESTADOS, 
  NATUREZAS_RENDIMENTO, 
  NATUREZA_RENDIMENTO_PCC_PADRAO,
  ItemTributacaoOption,
  calcularVencimentoRetencao,
  isImpostoPcc,
  isImpostoInss,
} from '../lib/tributacaoData';
import { 
  Search, 
  ChevronDown, 
  ChevronRight,
  X, 
  Send, 
  CheckCircle2, 
  AlertCircle,
  Calendar,
  Users,
  Plus,
  Trash2,
  HelpCircle,
  UserCheck,
  FileSpreadsheet,
  Check,
  RefreshCw,
  Paperclip,
  Loader2,
  Building2,
  Repeat,
  Wand2,
  Calculator,
  Layers,
  Copy,
  FileText
} from 'lucide-react';

interface ExpenseFormProps {
  sessionToken: string;
  activeCondominioId: string;
  activeCondominioNome: string;
  contas: ContaAnalitica[];
  condominios?: CondominioItem[];
  despesas?: DespesaItem[];
  onSelectCondominio?: (id: string) => void;
  onExpenseCreated?: (opts?: ExpenseCreatedCallbackOptions) => void;
  onNavigateToList?: () => void;
  onNavigateToBatchImport?: () => void;
  prefillData?: PrefillRecurrentData | null;
  onClearPrefill?: () => void;
  modalMode?: boolean;
  installmentMode?: boolean;
  onCloseModal?: () => void;
}

interface ApropriacaoRow {
  id: string;
  contaId: string;
  complemento: string;
  valor: string;
  idGrupoSaldo: string;
}

interface RetencaoRow {
  id: string;
  imposto: string;
  vencimento: string;
  valor: string;
  reter: boolean;
  complemento: string;
}

interface ParcelaFormRow {
  id: string;
  numeroParcela: number;
  totalParcelas: number;
  vencimento: string;
  valor: string;
  formaPagamento: string;
  dirty?: boolean;
}

function addMonthsKeepingDay(isoDate: string, monthsToAdd: number): string {
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return isoDate;
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const day = Number(match[3]);
  const totalMonths = year * 12 + monthIndex + monthsToAdd;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = totalMonths % 12;
  const maxDayInMonth = new Date(targetYear, targetMonth + 1, 0).getDate();
  const clampedDay = Math.min(day, maxDayInMonth);
  return `${targetYear}-${String(targetMonth + 1).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

function distributeAmountEvenly(total: number, count: number): number[] {
  if (count <= 0) return [];
  const totalCents = Math.max(0, Math.round(total * 100));
  const baseCents = Math.floor(totalCents / count);
  const remainderCents = totalCents - baseCents * count;
  return Array.from({ length: count }, (_, idx) => {
    const cents = baseCents + (idx === 0 ? remainderCents : 0);
    return cents / 100;
  });
}

/**
 * Calcula o vencimento sugerido do imposto retido:
 * - ISS, INSS e IR/IRRF: dia 20 do mês posterior à emissão da nota
 * - PCC (PIS/COFINS/CSLL): dia 20 do mês posterior ao vencimento
 */
function calcularVencimentoEncargo(
  impostoIdOuNome: string,
  dataDocumentoIso: string,
  dataVencimentoIso: string,
  impostosList?: ImpostoItem[]
): string {
  return calcularVencimentoRetencao(
    impostoIdOuNome,
    dataDocumentoIso,
    dataVencimentoIso,
    impostosList
  );
}

function formatImpostoLabel(imp: ImpostoItem): string {
  const nome = (imp.nome || '').trim();
  if (/^\d+(\.\d+)*\s*[-.]/.test(nome)) {
    return nome;
  }
  return `${imp.id}. ${nome}`;
}

export const ExpenseForm: React.FC<ExpenseFormProps> = ({
  sessionToken,
  activeCondominioId,
  activeCondominioNome,
  contas: initialContas,
  condominios = [],
  despesas = [],
  onSelectCondominio,
  onExpenseCreated,
  onNavigateToList,
  onNavigateToBatchImport,
  prefillData = null,
  onClearPrefill,
  modalMode = false,
  installmentMode: initialInstallmentMode = false,
  onCloseModal,
}) => {
  const [installmentMode, setInstallmentMode] = useState<boolean>(initialInstallmentMode);
  const [cadastrarOutroAposSalvar, setCadastrarOutroAposSalvar] = useState<boolean>(false);
  // Installment (Despesa Parcelada) 2-step state
  const [installmentStep, setInstallmentStep] = useState<1 | 2>(1);

  useEffect(() => {
    setInstallmentMode(initialInstallmentMode);
    setInstallmentStep(1);
  }, [initialInstallmentMode]);
  const [numParcelas, setNumParcelas] = useState<string>('');
  const [parcelaInicial, setParcelaInicial] = useState<string>('1');
  const [serieNota, setSerieNota] = useState<string>('');
  const [parcelasList, setParcelasList] = useState<ParcelaFormRow[]>([]);
  const [parcelasError, setParcelasError] = useState<string | null>(null);
  const lastParcelasSignatureRef = useRef<string>('');
  const numParcelasInputRef = useRef<HTMLInputElement>(null);

  // Condomínio selector state
  const [isCondominioDropdownOpen, setIsCondominioDropdownOpen] = useState<boolean>(false);
  const [condominioSearch, setCondominioSearch] = useState<string>('');
  const condominioDropdownRef = useRef<HTMLDivElement>(null);

  // Top fields
  const [contaBancaria, setContaBancaria] = useState<string>('');
  const [contasBancarias, setContasBancarias] = useState<ContaBancariaItem[]>([]);
  const [loadingContasBancarias, setLoadingContasBancarias] = useState<boolean>(false);
  const [fornecedor, setFornecedor] = useState<string>('');
  const [favorecidoNome, setFavorecidoNome] = useState<string>('');
  const [vencimento, setVencimento] = useState<string>(() => {
    return new Date().toISOString().split('T')[0];
  });
  const [formaPagamento, setFormaPagamento] = useState<string>('0'); // 0: Boleto

  // Refs for keyboard navigation & focus jumps
  const vencimentoRef = useRef<MaskedDateInputHandle>(null);
  const dataDocRef = useRef<MaskedDateInputHandle>(null);
  const numDocInputRef = useRef<HTMLInputElement>(null);

  // DOCUMENTO Section
  const [dataDocumento, setDataDocumento] = useState<string>(() => {
    return new Date().toISOString().split('T')[0];
  });
  const [tipoDocumento, setTipoDocumento] = useState<string>('1'); // 1: Nota Fiscal
  const [numeroDocumento, setNumeroDocumento] = useState<string>('');

  // Duplicidade Modal State
  const [isDespesasSemelhantesOpen, setIsDespesasSemelhantesOpen] = useState<boolean>(false);
  const [viewingDuplicateDespesa, setViewingDuplicateDespesa] = useState<DespesaItem | null>(null);

  // Detecção inteligente de despesa recorrente semelhante ao salvar
  const [similarRecurrentMatches, setSimilarRecurrentMatches] = useState<SimilarRecurrentMatch[]>([]);
  const [isRecorrenteSemelhanteOpen, setIsRecorrenteSemelhanteOpen] = useState<boolean>(false);
  const [checkingSimilarRecurrent, setCheckingSimilarRecurrent] = useState<boolean>(false);

  // APROPRIAÇÕES Section
  const [apropriacoes, setApropriacoes] = useState<ApropriacaoRow[]>([
    { id: '1', contaId: '', complemento: '', valor: '', idGrupoSaldo: '1' }
  ]);

  // AGENDAMENTO & PAGAMENTO Section
  const [despesaPaga, setDespesaPaga] = useState<boolean>(false);
  const [dataLiquidacao, setDataLiquidacao] = useState<string>(() => {
    return new Date().toISOString().split('T')[0];
  });
  const [mostrarAcrescimos, setMostrarAcrescimos] = useState<boolean>(false);
  const [valorDesconto, setValorDesconto] = useState<string>('0');
  const [valorJuros, setValorJuros] = useState<string>('0');
  const [valorMulta, setValorMulta] = useState<string>('0');

  // Accordions (Retenções, Tributação, Consumo, Outros)
  const [openRetencoes, setOpenRetencoes] = useState<boolean>(false);
  const [retencoes, setRetencoes] = useState<RetencaoRow[]>([]);
  const [impostosList, setImpostosList] = useState<ImpostoItem[]>([
    { id: '2', nome: '1. ISS' },
    { id: '3', nome: '2. PIS/COFINS/CSLL' },
    { id: '1', nome: '3. INSS' },
    { id: '5', nome: '4. IRRF' },
  ]);

  // Tributação state (3 campos oficiais EFD-Reinf / eSocial)
  const [openTributacao, setOpenTributacao] = useState<boolean>(false);
  const [classificacaoTributaria, setClassificacaoTributaria] = useState<string>('');
  const [servicoPrestado, setServicoPrestado] = useState<string>('');
  const [naturezaRendimento, setNaturezaRendimento] = useState<string>('');

  // Consumo state (Layout oficial Superlógica)
  const [openConsumo, setOpenConsumo] = useState<boolean>(false);
  const [consumoMatricula, setConsumoMatricula] = useState<string>('');
  const [unidadeConsumo, setUnidadeConsumo] = useState<string>('M³');
  const [diasConsumo, setDiasConsumo] = useState<string>('');
  const [totalConsumo, setTotalConsumo] = useState<string>('');
  const [codigoInstalacao, setCodigoInstalacao] = useState<string>('');

  const [openOutros, setOpenOutros] = useState<boolean>(!installmentMode);
  const [tipoRecorrencia, setTipoRecorrencia] = useState<TipoRecorrencia>('extraordinaria');
  const [observacoesInternas, setObservacoesInternas] = useState<string>('');

  // Files attachment
  const [attachedFiles, setAttachedFiles] = useState<File[]>([]);

  // Contas & Favorecidos
  const [contas, setContas] = useState<ContaAnalitica[]>(initialContas || []);
  const [favorecidos, setFavorecidos] = useState<FavorecidoItem[]>(() => getCachedFavorecidosCatalog());
  const [loadingFornecedores, setLoadingFornecedores] = useState<boolean>(false);
  const [selectedFavorecido, setSelectedFavorecido] = useState<FavorecidoItem | null>(null);
  const [isFavorecidosModalOpen, setIsFavorecidosModalOpen] = useState<boolean>(false);
  const [favorecidosModalInitialOpenForm, setFavorecidosModalInitialOpenForm] = useState<boolean>(false);
  const [favorecidosModalInitialCpfCnpj, setFavorecidosModalInitialCpfCnpj] = useState<string>('');
  const [favorecidosModalTarget, setFavorecidosModalTarget] = useState<'fornecedor' | 'favorecido'>('fornecedor');
  const [isFavorecidoDropdownOpen, setIsFavorecidoDropdownOpen] = useState<boolean>(false);
  const [highlightedFavorecidoIndex, setHighlightedFavorecidoIndex] = useState<number>(0);

  // Reembolso: permite diferenciar o Favorecido do Fornecedor
  const [isReembolso, setIsReembolso] = useState<boolean>(false);
  const [selectedRecebedor, setSelectedRecebedor] = useState<FavorecidoItem | null>(null);
  const [loadingRecebedores, setLoadingRecebedores] = useState<boolean>(false);
  const [isRecebedorDropdownOpen, setIsRecebedorDropdownOpen] = useState<boolean>(false);
  const [highlightedRecebedorIndex, setHighlightedRecebedorIndex] = useState<number>(0);
  const recebedorDropdownRef = useRef<HTMLDivElement>(null);
  const favorecidoInputRef = useRef<HTMLInputElement>(null);
  const recebedorSearchTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const recebedorSearchSeqRef = useRef<number>(0);
  const lastAutoOpenedRecebedorDocRef = useRef<string>('');
  const selectedRecebedorRef = useRef<FavorecidoItem | null>(null);
  selectedRecebedorRef.current = selectedRecebedor;

  const [condominioHighlightedIndex, setCondominioHighlightedIndex] = useState<number>(0);
  const [globalDespesas, setGlobalDespesas] = useState<DespesaItem[]>([]);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const fornecedorInputRef = useRef<HTMLInputElement>(null);
  const skipNextFornecedorFocusDropdownRef = useRef<boolean>(false);
  const searchTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // Ao abrir o formulário de despesa única, posiciona o cursor no campo Fornecedor (apenas na abertura inicial)
  useEffect(() => {
    if (initialInstallmentMode) return;
    const timer = window.setTimeout(() => {
      skipNextFornecedorFocusDropdownRef.current = true;
      fornecedorInputRef.current?.focus();
    }, 30);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Pré-carregamento silencioso em segundo plano das recorrentes pendentes do condomínio ativo
  // (garante verificação instantânea em memória ao clicar em Salvar, sem lentidão)
  const isEligibleForRecurrentSimilarityCheck =
    !installmentMode &&
    !prefillData?.sourceRecurrentKey &&
    !!activeCondominioId &&
    activeCondominioId !== '-1' &&
    activeCondominioId !== 'todos';

  const contasMapForRecurrent = useMemo(() => {
    const map = new Map<string, ContaAnalitica>();
    (contas || []).forEach((c) => {
      if (c?.codigo) map.set(c.codigo, c);
    });
    return map;
  }, [contas]);

  const condominiosRef = useRef<CondominioItem[]>(condominios);
  condominiosRef.current = condominios;
  const contasMapRef = useRef<Map<string, ContaAnalitica>>(contasMapForRecurrent);
  contasMapRef.current = contasMapForRecurrent;
  const despesasRef = useRef<DespesaItem[]>(despesas);
  despesasRef.current = despesas;

  const prefetchCompetenciaKey = useMemo(
    () => getCompetenciasForDueDate(vencimento).join('|'),
    [vencimento]
  );

  useEffect(() => {
    if (!sessionToken || !isEligibleForRecurrentSimilarityCheck) return;
    void prefetchPendingRecurrentForCondominio(sessionToken, {
      idCondominio: activeCondominioId,
      dueDateIso: vencimento,
      condominiosList: condominiosRef.current,
      contasMap: contasMapRef.current,
      pastDespesas: despesasRef.current,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionToken, isEligibleForRecurrentSimilarityCheck, activeCondominioId, prefetchCompetenciaKey]);

  const handleToggleInstallmentMode = () => {
    setSubmitResult(null);
    setParcelasError(null);
    setInstallmentStep(1);
    setInstallmentMode((prev) => {
      const next = !prev;
      if (next && !numParcelas) {
        window.setTimeout(() => {
          numParcelasInputRef.current?.focus();
          numParcelasInputRef.current?.select();
        }, 40);
      }
      return next;
    });
  };

  // Seleciona automaticamente o conteúdo de campos de consumo ao entrar via Tab, Enter ou clique com o mouse
  const handleSelectAllOnMouseDown = (e: React.MouseEvent<HTMLInputElement>) => {
    const el = e.currentTarget;
    if (document.activeElement !== el) {
      el.dataset.selectOnMouseUp = '1';
    }
  };
  const handleSelectAllOnMouseUp = (e: React.MouseEvent<HTMLInputElement>) => {
    const el = e.currentTarget;
    if (el.dataset.selectOnMouseUp === '1') {
      e.preventDefault();
      el.select();
      delete el.dataset.selectOnMouseUp;
    }
  };
  const handleSelectAllOnFocus = (e: React.FocusEvent<HTMLInputElement>) => {
    e.currentTarget.select();
  };
  const favorecidosRef = useRef<FavorecidoItem[]>([]);
  const selectedFavorecidoRef = useRef<FavorecidoItem | null>(null);
  const lastAutoOpenedDocRef = useRef<string>('');
  const supplierSearchSeqRef = useRef<number>(0);

  favorecidosRef.current = favorecidos;
  selectedFavorecidoRef.current = selectedFavorecido;

  // Result messages
  const [submitResult, setSubmitResult] = useState<{
    type: 'sucesso' | 'erro';
    message: string;
  } | null>(null);

  // Helper: Currency parsing & formatting (aceita "1.137,00", "1137,00", "1137.00")
  const parseMoneyInput = (val: string): number => {
    if (!val) return 0;
    const sanitized = val.trim().replace(/[^0-9.,-]/g, '');
    if (!sanitized || sanitized === '-') return 0;

    let num: number;
    if (sanitized.includes(',') && sanitized.includes('.')) {
      if (sanitized.lastIndexOf(',') > sanitized.lastIndexOf('.')) {
        num = parseFloat(sanitized.replace(/\./g, '').replace(',', '.'));
      } else {
        num = parseFloat(sanitized.replace(/,/g, ''));
      }
    } else if (sanitized.includes(',')) {
      num = parseFloat(sanitized.replace(',', '.'));
    } else if (sanitized.includes('.')) {
      const parts = sanitized.split('.');
      if (parts.length === 2 && parts[1].length >= 1 && parts[1].length <= 2) {
        num = parseFloat(sanitized);
      } else {
        num = parseFloat(sanitized.replace(/\./g, ''));
      }
    } else {
      num = parseFloat(sanitized);
    }

    return isNaN(num) ? 0 : num;
  };

  const formatMoedaBR = (val: number): string => {
    if (isNaN(val)) return '0,00';
    return val.toLocaleString('pt-BR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  };

  // Formata valor monetário ao sair do campo (ex: "150" -> "150,00", "1500" -> "1.500,00", "150,5" -> "150,50")
  const formatMoneyOnBlur = (raw: string): string => {
    const trimmed = raw.trim();
    if (!trimmed) return '';
    const sanitized = trimmed.replace(/[^0-9.,-]/g, '');
    if (!sanitized || sanitized === '-') return '';

    let num: number;
    if (sanitized.includes(',') && sanitized.includes('.')) {
      if (sanitized.lastIndexOf(',') > sanitized.lastIndexOf('.')) {
        num = parseFloat(sanitized.replace(/\./g, '').replace(',', '.'));
      } else {
        num = parseFloat(sanitized.replace(/,/g, ''));
      }
    } else if (sanitized.includes(',')) {
      num = parseFloat(sanitized.replace(',', '.'));
    } else if (sanitized.includes('.')) {
      const parts = sanitized.split('.');
      if (parts.length === 2 && parts[1].length >= 1 && parts[1].length <= 2) {
        num = parseFloat(sanitized);
      } else {
        num = parseFloat(sanitized.replace(/\./g, ''));
      }
    } else {
      num = parseFloat(sanitized);
    }

    if (isNaN(num)) return trimmed;
    return formatMoedaBR(num);
  };

  // Faz a tecla Enter funcionar como TAB nos campos do formulário (evitando salvar acidentalmente)
  const handleFormKeyDown = (e: React.KeyboardEvent<HTMLFormElement>) => {
    if (e.key !== 'Enter') return;
    if (e.defaultPrevented) return;

    const target = e.target as HTMLElement | null;
    if (!target) return;

    const tag = target.tagName.toLowerCase();
    if (tag === 'textarea') return;

    if (tag === 'button') {
      const btn = target as HTMLButtonElement;
      const isListboxTrigger = btn.getAttribute('aria-haspopup') === 'listbox';
      // Botões comuns (ex: Salvar, + Mais um, abrir acordeão) mantêm comportamento normal de clique
      if (!isListboxTrigger) return;
    }

    if (tag !== 'input' && tag !== 'select' && tag !== 'button') return;

    e.preventDefault();

    const formEl = e.currentTarget;
    const selector = [
      'input:not([type="hidden"]):not([disabled]):not([readonly]):not([tabindex="-1"])',
      'select:not([disabled]):not([tabindex="-1"])',
      'textarea:not([disabled]):not([tabindex="-1"])',
      'button[aria-haspopup="listbox"]:not([disabled]):not([tabindex="-1"])',
    ].join(', ');

    const focusables = (Array.from(formEl.querySelectorAll(selector)) as HTMLElement[]).filter((el) => {
      if (el.offsetParent === null) return false;
      if (el.tabIndex < 0) return false;
      return true;
    });

    const currentIndex = focusables.indexOf(target);
    if (currentIndex >= 0 && currentIndex < focusables.length - 1) {
      const nextEl = focusables[currentIndex + 1];
      nextEl.focus();
      if (
        nextEl instanceof HTMLInputElement &&
        (nextEl.type === 'text' || nextEl.type === 'number' || nextEl.type === 'search')
      ) {
        nextEl.select();
      }
    }
  };

  // Carregar todas as despesas da licença globalmente em segundo plano para verificação ampla de duplicidade em todos os condomínios
  useEffect(() => {
    if (!sessionToken) return;
    fetchDespesas(sessionToken, '-1', { forceRefresh: false, itensPorPagina: 50, fetchAllPages: true })
      .then((res) => {
        if (res.despesas && res.despesas.length > 0) {
          setGlobalDespesas(res.despesas);
        }
      })
      .catch(() => {});
  }, [sessionToken]);

  // Auto-dismiss feedback message after 5 seconds on success
  useEffect(() => {
    if (submitResult?.type === 'sucesso') {
      const timer = setTimeout(() => {
        setSubmitResult(null);
      }, 5000);
      return () => clearTimeout(timer);
    }
  }, [submitResult]);

  // Handle Prefill Data when launching from Despesas Recorrentes Não Lançadas
  useEffect(() => {
    if (!prefillData) return;

    if (prefillData.idCondominio && onSelectCondominio && String(prefillData.idCondominio) !== String(activeCondominioId)) {
      onSelectCondominio(prefillData.idCondominio);
    }

    if (prefillData.fornecedor) {
      setFornecedor(prefillData.fornecedor);
      const prefId = String(prefillData.idContato || '').trim();
      const prefCnpj = String(prefillData.cpfCnpjFornecedor || '').trim();
      const prefCnpjDigits = prefCnpj.replace(/\D/g, '');

      const exactInList =
        (prefId && favorecidos.find((f) => String(f.id) === prefId)) ||
        (prefCnpjDigits.length >= 8
          ? favorecidos.find((f) => (f.cpfCnpj || '').replace(/\D/g, '') === prefCnpjDigits)
          : undefined);

      if (exactInList) {
        setSelectedFavorecido(exactInList);
        setFornecedor(exactInList.nome);
        setFavorecidoNome(exactInList.nome + (exactInList.cpfCnpj ? ` (${exactInList.cpfCnpj})` : ''));
      } else if (prefId && /^\d+$/.test(prefId)) {
        // Mantém imediatamente o ID_CONTATO_CON exato do último lançamento (evita seleção de CNPJ errado de homônimo como Claro)
        setSelectedFavorecido({
          id: prefId,
          nome: prefillData.fornecedor,
          cpfCnpj: prefCnpj || undefined,
        });
        setFavorecidoNome(prefillData.fornecedor + (prefCnpj ? ` (${prefCnpj})` : ''));
      } else {
        setSelectedFavorecido(null);
        setFavorecidoNome(prefillData.fornecedor + (prefCnpj ? ` (${prefCnpj})` : ''));
      }
    }

    if (prefillData.vencimentoSugerido) {
      setVencimento(prefillData.vencimentoSugerido);
      setDataDocumento(prefillData.dataDocumentoSugerida || prefillData.vencimentoSugerido);
    } else if (prefillData.dataDocumentoSugerida) {
      setDataDocumento(prefillData.dataDocumentoSugerida);
    }

    if (prefillData.tipoRecorrencia) {
      setTipoRecorrencia(prefillData.tipoRecorrencia);
    }

    if (prefillData.formaPagamentoId) {
      setFormaPagamento(prefillData.formaPagamentoId);
    }

    if (prefillData.idContaBancaria) {
      setContaBancaria(prefillData.idContaBancaria);
    }

    const resolvedPrefillDoc = resolveTipoDocumentoId(prefillData.tipoDocumentoId);
    setTipoDocumento(resolvedPrefillDoc || '1');
    setNumeroDocumento(prefillData.numeroDocumento || '');

    const knownCatNames = [
      prefillData.descricaoConta || '',
      ...(contas || []).map((c) => c.nome || ''),
    ].filter(Boolean);

    if (prefillData.apropriacoes && prefillData.apropriacoes.length > 0) {
      const mappedAps: ApropriacaoRow[] = prefillData.apropriacoes.map((ap, idx) => {
        const validConta = isValidAnalyticalAccountCode(ap.contaContabil)
          ? ap.contaContabil.trim()
          : '';
        const safeCompl =
          ap.complemento &&
          !isComplementEqualToCategory(ap.complemento, ap.descricaoConta, knownCatNames)
            ? ap.complemento.trim()
            : '';
        const gs = resolveGrupoSaldo(ap.idGrupoSaldo || ap.grupoSaldo);
        return {
          id: String(idx + 1),
          contaId: validConta,
          complemento: safeCompl,
          valor: ap.valor > 0 ? formatMoedaBR(ap.valor) : '',
          idGrupoSaldo: gs.id,
        };
      });
      setApropriacoes(mappedAps);
    } else {
      const valorStr = prefillData.valorSugerido > 0 ? formatMoedaBR(prefillData.valorSugerido) : '';

      const initialValidConta = isValidAnalyticalAccountCode(prefillData.contaContabil)
        ? prefillData.contaContabil.trim()
        : '';

      const safePrefillComplemento =
        prefillData.complemento &&
        !isComplementEqualToCategory(prefillData.complemento, prefillData.descricaoConta, knownCatNames)
          ? prefillData.complemento.trim()
          : '';

      const prefillGrupoSaldo = resolveGrupoSaldo(
        prefillData.idGrupoSaldo || prefillData.grupoSaldo
      );

      setApropriacoes([
        {
          id: '1',
          contaId: initialValidConta,
          complemento: safePrefillComplemento,
          valor: valorStr,
          idGrupoSaldo: prefillGrupoSaldo.id,
        },
      ]);
    }

    if (prefillData.retencoes && prefillData.retencoes.length > 0) {
      const baseDataDoc = prefillData.dataDocumentoSugerida || prefillData.vencimentoSugerido || dataDocumento;
      const baseVenc = prefillData.vencimentoSugerido || vencimento;
      const mappedRets: RetencaoRow[] = prefillData.retencoes.map((ret, idx) => ({
        id: `${Date.now()}_${idx}`,
        imposto: String(ret.imposto || '2'),
        vencimento:
          ret.vencimento ||
          calcularVencimentoEncargo(String(ret.imposto || '2'), baseDataDoc, baseVenc, impostosList),
        valor: ret.valor > 0 ? formatMoedaBR(ret.valor) : '',
        reter: ret.reter !== undefined ? ret.reter : true,
        complemento: ret.complemento || '',
      }));
      setRetencoes(mappedRets);
      setOpenRetencoes(true);
    } else {
      setRetencoes([]);
      setOpenRetencoes(false);
    }

    const hasPrefillTrib = Boolean(
      prefillData.classificacaoTributaria ||
      prefillData.servicoPrestado ||
      prefillData.naturezaRendimento
    );
    setClassificacaoTributaria(prefillData.classificacaoTributaria || '');
    setServicoPrestado(prefillData.servicoPrestado || '');
    setNaturezaRendimento(prefillData.naturezaRendimento || '');
    setOpenTributacao(hasPrefillTrib);

    const hasPrefillConsumo = Boolean(
      prefillData.consumoMatricula ||
      prefillData.unidadeConsumo ||
      prefillData.diasConsumo ||
      prefillData.totalConsumo ||
      prefillData.codigoInstalacao
    );
    setConsumoMatricula(prefillData.consumoMatricula || '');
    setUnidadeConsumo(prefillData.unidadeConsumo || 'M³');
    setDiasConsumo(prefillData.diasConsumo || '');
    setTotalConsumo(prefillData.totalConsumo || '');
    setCodigoInstalacao(prefillData.codigoInstalacao || '');
    setOpenConsumo(hasPrefillConsumo);

    // Em cópia de lançamento, reaproveita observações internas se houver; em recorrente, mantém limpo
    setObservacoesInternas(
      prefillData.prefillMode === 'duplicate' ? prefillData.observacao || '' : ''
    );
  }, [prefillData, activeCondominioId, onSelectCondominio]);

  // Hidratação exata do Favorecido/CNPJ quando o lançamento vem de Despesa Não Lançada (resolve homônimos como Claro com vários CNPJs)
  useEffect(() => {
    if (!prefillData || !sessionToken) return;
    const prefId = String(prefillData.idContato || '').trim();
    const prefCnpj = String(prefillData.cpfCnpjFornecedor || '').trim();
    const prefCnpjDigits = prefCnpj.replace(/\D/g, '');
    if (!prefId && prefCnpjDigits.length < 8) return;

    const findExactMatch = (list: FavorecidoItem[]): FavorecidoItem | undefined => {
      if (prefId) {
        const byId = list.find((f) => String(f.id) === prefId);
        if (byId) return byId;
      }
      if (prefCnpjDigits.length >= 8) {
        const byCnpj = list.find((f) => (f.cpfCnpj || '').replace(/\D/g, '') === prefCnpjDigits);
        if (byCnpj) return byCnpj;
      }
      return undefined;
    };

    const existingExact = findExactMatch(favorecidos);
    if (existingExact) {
      setSelectedFavorecido((prev) => {
        if (prev && prev.id === existingExact.id && prev.cpfCnpj === existingExact.cpfCnpj) return prev;
        return existingExact;
      });
      setFornecedor(existingExact.nome);
      setFavorecidoNome(existingExact.nome + (existingExact.cpfCnpj ? ` (${existingExact.cpfCnpj})` : ''));
      return;
    }

    let cancelled = false;
    const resolveExactContact = async () => {
      const searchTerms: string[] = [];
      if (prefCnpjDigits.length >= 8) searchTerms.push(prefCnpjDigits);
      if (prefillData.fornecedor && !searchTerms.includes(prefillData.fornecedor)) {
        searchTerms.push(prefillData.fornecedor);
      }

      for (const term of searchTerms) {
        if (cancelled) return;
        try {
          const res = await fetchFavorecidos(sessionToken, undefined, {
            search: term,
            itensPorPagina: 100,
            forceRefresh: true,
          });
          if (cancelled || !res.favorecidos || res.favorecidos.length === 0) continue;

          setFavorecidos((prev) => {
            const map = new Map<string, FavorecidoItem>();
            prev.forEach((f) => map.set(f.id, f));
            res.favorecidos.forEach((f) => map.set(f.id, f));
            return Array.from(map.values());
          });

          const exact = findExactMatch(res.favorecidos);
          if (exact) {
            setSelectedFavorecido(exact);
            setFornecedor(exact.nome);
            setFavorecidoNome(exact.nome + (exact.cpfCnpj ? ` (${exact.cpfCnpj})` : ''));
            return;
          }
        } catch {
          // tenta o próximo termo
        }
      }
    };

    resolveExactContact();
    return () => {
      cancelled = true;
    };
  }, [prefillData, sessionToken]);

  // Quando o plano de contas do condomínio carrega após um pré-preenchimento sem código válido,
  // tenta resolver automaticamente a conta analítica pelo nome da conta ou histórico do fornecedor
  useEffect(() => {
    if (!prefillData || !contas || contas.length === 0) return;

    setApropriacoes((prev) => {
      if (prev.length === 0) return prev;
      const first = prev[0];
      // Se já tem uma conta analítica válida presente no plano de contas atual, mantém
      if (first.contaId && isValidAnalyticalAccountCode(first.contaId) && contas.some((c) => c.codigo === first.contaId)) {
        return prev;
      }

      // Se a conta atual for inválida (ex: ID numérico "15"), limpa para evitar envio incorreto
      let resolved = '';

      if (prefillData.contaContabil && isValidAnalyticalAccountCode(prefillData.contaContabil)) {
        const byCode = contas.find((c) => c.codigo === prefillData.contaContabil.trim());
        if (byCode) resolved = byCode.codigo;
      }

      if (!resolved && prefillData.descricaoConta && !/^\d+$/.test(prefillData.descricaoConta.trim())) {
        const normDesc = normalizeSearchText(prefillData.descricaoConta);
        const byName = contas.find(
          (c) => isValidAnalyticalAccountCode(c.codigo) && normalizeSearchText(c.nome) === normDesc
        );
        if (byName) resolved = byName.codigo;
      }

      if (resolved === first.contaId) return prev;
      if (!resolved && (!first.contaId || isValidAnalyticalAccountCode(first.contaId))) return prev;

      return [{ ...first, contaId: resolved }, ...prev.slice(1)];
    });
  }, [prefillData, contas]);


  // Base completa de despesas para sugestões e duplicidade (do condomínio ativo + global)
  const allDespesasParaDuplicidade = useMemo(() => {
    const map = new Map<string, DespesaItem>();
    (despesas || []).forEach((d) => map.set(d.id, d));
    (globalDespesas || []).forEach((d) => map.set(d.id, d));
    return Array.from(map.values());
  }, [despesas, globalDespesas]);

  // Calculations for Total Final & Valor Líquido
  const parsedDesconto = useMemo(() => parseMoneyInput(valorDesconto), [valorDesconto]);
  const parsedJuros = useMemo(() => parseMoneyInput(valorJuros), [valorJuros]);
  const parsedMulta = useMemo(() => parseMoneyInput(valorMulta), [valorMulta]);

  const totalApropriacoesCalculado = useMemo(() => {
    return apropriacoes.reduce((sum, ap) => sum + parseMoneyInput(ap.valor), 0);
  }, [apropriacoes]);

  const valorTotalBruto = totalApropriacoesCalculado;

  const totalRetencoes = useMemo(() => {
    return retencoes.reduce((acc, r) => acc + parseMoneyInput(r.valor), 0);
  }, [retencoes]);

  const valorRetido = useMemo(() => {
    return retencoes
      .filter((r) => r.reter)
      .reduce((acc, r) => acc + parseMoneyInput(r.valor), 0);
  }, [retencoes]);

  const valorLiquidoDespesa = useMemo(() => {
    const val = valorTotalBruto - valorRetido - parsedDesconto + parsedJuros + parsedMulta;
    return Math.max(0, val);
  }, [valorTotalBruto, valorRetido, parsedDesconto, parsedJuros, parsedMulta]);

  // Índice histórico real compartilhado (Complementos por Conta + Contas por Fornecedor),
  // priorizando condomínio atual e depois demais condomínios, ordenado por frequência
  const [complementoIndexVersion, setComplementoIndexVersion] = useState<number>(() =>
    getComplementoIndexVersion()
  );

  useEffect(() => {
    return subscribeComplementoHistory(() => {
      setComplementoIndexVersion(getComplementoIndexVersion());
    });
  }, []);

  const knownCategoryNames = useMemo(
    () => (contas || []).map((c) => c.nome || '').filter(Boolean),
    [contas]
  );

  // Hidratação imediata com despesas já carregadas na tela (0ms)
  useEffect(() => {
    if (allDespesasParaDuplicidade.length > 0) {
      ingestDespesasIntoComplementoIndex(allDespesasParaDuplicidade, knownCategoryNames);
    }
  }, [allDespesasParaDuplicidade, knownCategoryNames]);

  // Carregamento em segundo plano (com cache) de 12 meses do condomínio ativo + histórico multi-condomínio
  useEffect(() => {
    if (!sessionToken) return;
    ensureComplementoHistoryLoaded(sessionToken, activeCondominioId, knownCategoryNames).catch(
      () => {}
    );
  }, [sessionToken, activeCondominioId, knownCategoryNames]);

  const hasSelectedSupplier = useMemo(() => {
    return Boolean(
      selectedFavorecido?.id ||
        selectedFavorecido?.cpfCnpj ||
        (selectedFavorecido?.nome || fornecedor || '').trim()
    );
  }, [selectedFavorecido, fornecedor]);

  // Sugestões reais de Conta (categoria) estritamente para o fornecedor selecionado:
  // condomínio atual primeiro, depois demais condomínios, ordenadas por frequência
  const suggestedAccountsForSupplier = useMemo<AccountSuggestionItem[]>(() => {
    void complementoIndexVersion;
    if (!hasSelectedSupplier) return [];

    const historySuggestions = getAccountSuggestionsForSupplier({
      idCondominio: activeCondominioId,
      idContato: selectedFavorecido?.id ? String(selectedFavorecido.id) : undefined,
      cpfCnpj: selectedFavorecido?.cpfCnpj || undefined,
      fornecedor: selectedFavorecido?.nome || fornecedor,
      limit: 8,
    });

    // Complementar com eventual conta vinculada diretamente no cadastro oficial do favorecido
    // caso ainda não conste no histórico
    const extraFromCadastro: AccountSuggestionItem[] = [];
    if (selectedFavorecido) {
      const favContaCandidates = [
        selectedFavorecido.contaContabil,
        selectedFavorecido.categoria,
        selectedFavorecido.raw?.st_conta_cont,
        selectedFavorecido.raw?.ST_CONTA_CONT,
        selectedFavorecido.raw?.st_mascara_cont,
      ];
      for (const candidate of favContaCandidates) {
        const val = String(candidate || '').trim();
        if (
          val &&
          isValidAnalyticalAccountCode(val) &&
          !historySuggestions.some((s) => s.contaContabil === val) &&
          !extraFromCadastro.some((s) => s.contaContabil === val)
        ) {
          extraFromCadastro.push({
            contaContabil: val,
            scope: 'condominio',
            count: 0,
            lastUsedAt: '',
          });
        }
      }
    }

    return [...historySuggestions, ...extraFromCadastro].slice(0, 8);
  }, [hasSelectedSupplier, selectedFavorecido, fornecedor, activeCondominioId, complementoIndexVersion]);

  const complementoSuggestionsByAccount = useMemo(() => {
    // Dependência explícita na versão do índice para reagir ao carregamento em 2º plano e novos lançamentos
    void complementoIndexVersion;
    const map = new Map<string, ComplementoSuggestionItem[]>();
    const uniqueContas = new Set<string>(
      apropriacoes
        .map((ap) => String(ap.contaId || '').trim())
        .filter((code): code is string => code.length > 0)
    );
    uniqueContas.forEach((contaCode) => {
      map.set(
        contaCode,
        getComplementoSuggestionsForAccount({
          contaContabil: contaCode,
          idCondominio: activeCondominioId,
          limit: 50,
        })
      );
    });
    return map;
  }, [apropriacoes, activeCondominioId, complementoIndexVersion]);

  const isComplementoSyncing = useMemo(() => {
    void complementoIndexVersion;
    return isComplementoHistoryLoading(activeCondominioId);
  }, [activeCondominioId, complementoIndexVersion]);

  // Sugestões dinâmicas de Consumo Matrícula (Exclusivamente do condomínio selecionado)
  const suggestedMatriculas = useMemo<string[]>(() => {
    const currentCondoDespesas = despesas || [];
    const list: string[] = [];
    for (const d of currentCondoDespesas) {
      const mat = (
        d.raw?.st_consumomatricula_des ||
        d.raw?.st_matricula_con ||
        d.raw?.st_matricula_des ||
        d.raw?.consumomatricula ||
        d.raw?.CONSUMOMATRICULA ||
        ''
      ).trim();
      if (mat && !list.includes(mat)) {
        list.push(mat);
      }
    }
    return list.slice(0, 8);
  }, [despesas]);

  // Auto-ajuste de unidade de consumo para concessionárias de energia (ex: Neoenergia = Kw/H); demais retornam ao padrão M³
  useEffect(() => {
    const norm = normalizeSearchText(selectedFavorecido?.nome || fornecedor);
    if (!norm) {
      setUnidadeConsumo('M³');
      return;
    }

    // Se veio preenchido explicitamente via prefillData para este mesmo fornecedor, preserva a unidade sugerida
    if (
      prefillData?.unidadeConsumo &&
      prefillData?.fornecedor &&
      normalizeSearchText(prefillData.fornecedor) === norm
    ) {
      setUnidadeConsumo(prefillData.unidadeConsumo);
      return;
    }

    const isConcessionariaEnergia =
      norm.includes('neoenergia') ||
      norm.includes('energisa') ||
      /\benel\b/.test(norm) ||
      norm.includes('copel') ||
      norm.includes('cemig') ||
      /\blight\b/.test(norm) ||
      /\bcpfl\b/.test(norm) ||
      /\bceb\b/.test(norm) ||
      norm.includes('eletrobras') ||
      norm.includes('equatorial') ||
      norm.includes('coelba') ||
      norm.includes('celpe') ||
      norm.includes('cosern') ||
      norm.includes('elektro') ||
      norm.includes('celesc') ||
      norm.includes('energia eletrica');

    if (isConcessionariaEnergia) {
      setUnidadeConsumo('Kw/H');
    } else {
      setUnidadeConsumo('M³');
    }
  }, [fornecedor, selectedFavorecido, prefillData]);

  // Duplicidade check: mesmo número de documento + mesmo fornecedor (nome ou CNPJ) em TODA a base
  const matchingDespesasDuplicadas = useMemo(() => {
    const numLimpo = numeroDocumento.trim().toLowerCase();
    if (!numLimpo) return [];

    const fornecedorBusca = normalizeSearchText(selectedFavorecido?.nome || fornecedor);
    const fornecedorCnpj = (selectedFavorecido?.cpfCnpj || '').replace(/\D/g, '');

    if (!fornecedorBusca && !fornecedorCnpj) return [];

    return allDespesasParaDuplicidade.filter((d) => {
      const dNum = String(d.numeroDocumento || d.raw?.st_documento_des || '').trim().toLowerCase();
      if (!dNum || dNum !== numLimpo) return false;

      const dFav = normalizeSearchText(d.favorecido || d.raw?.st_favorecido_des || d.raw?.st_nome_con || '');
      const dCnpj = String(d.cpfCnpj || d.raw?.st_cnpj_fav || d.raw?.st_cpf_fav || '').replace(/\D/g, '');

      if (fornecedorCnpj && dCnpj && (fornecedorCnpj === dCnpj || dCnpj.includes(fornecedorCnpj) || fornecedorCnpj.includes(dCnpj))) {
        return true;
      }
      if (fornecedorBusca && dFav && (dFav.includes(fornecedorBusca) || fornecedorBusca.includes(dFav))) {
        return true;
      }
      return false;
    });
  }, [numeroDocumento, fornecedor, selectedFavorecido, allDespesasParaDuplicidade]);

  const hasDuplicidade = matchingDespesasDuplicadas.length > 0;

  // Filtered condominiums for the Condominio combobox com priorização de código exato (3 dígitos)
  const filteredCondominios = useMemo(() => {
    return filterAndSortCondominios(condominios, condominioSearch);
  }, [condominios, condominioSearch]);

  useEffect(() => {
    setCondominioHighlightedIndex(0);
  }, [condominioSearch, isCondominioDropdownOpen]);

  // Close Condominio dropdown on outside click
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        condominioDropdownRef.current &&
        !condominioDropdownRef.current.contains(e.target as Node)
      ) {
        setIsCondominioDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Sync incoming initialContas or fetch if empty
  useEffect(() => {
    if (initialContas && initialContas.length > 0) {
      setContas(initialContas);
    } else if (sessionToken && activeCondominioId && activeCondominioId !== '-1') {
      fetchContasAnaliticas(sessionToken, '0', activeCondominioId)
        .then((res) => {
          if (res.contas && res.contas.length > 0) {
            setContas(res.contas);
          }
        })
        .catch(() => {});
    }
  }, [initialContas, sessionToken, activeCondominioId]);

  // Fetch real Impostos from Superlógica API
  useEffect(() => {
    if (!sessionToken) return;
    fetchImpostos(sessionToken)
      .then((res) => {
        if (res.impostos && res.impostos.length > 0) {
          setImpostosList(res.impostos);
        }
      })
      .catch(() => {});
  }, [sessionToken]);

  // Load Contas Bancárias directly from Superlógica API
  const [errorContasBancarias, setErrorContasBancarias] = useState<string | null>(null);

  const loadBankAccounts = useCallback((force = false) => {
    if (!sessionToken || !activeCondominioId || activeCondominioId === '-1') return;
    setLoadingContasBancarias(true);
    setErrorContasBancarias(null);

    fetchContasBancarias(sessionToken, activeCondominioId, force)
      .then((res) => {
        if (res.contasBancarias && res.contasBancarias.length > 0) {
          setContasBancarias(res.contasBancarias);
          const principal = res.contasBancarias.find((cb) => cb.principal);
          if (principal) {
            setContaBancaria(principal.id);
          } else if (res.contasBancarias[0]) {
            setContaBancaria(res.contasBancarias[0].id);
          }
        } else {
          setContasBancarias([]);
          setContaBancaria('');
          if (res.error) setErrorContasBancarias(res.error);
        }
      })
      .catch((err) => {
        setErrorContasBancarias(err.message || 'Erro ao consultar contas bancárias');
      })
      .finally(() => {
        setLoadingContasBancarias(false);
      });
  }, [sessionToken, activeCondominioId]);

  useEffect(() => {
    loadBankAccounts();
  }, [loadBankAccounts]);

  // Load full global Favorecidos catalog (paginated & cached) so partial CNPJ/CPF matches work immediately
  useEffect(() => {
    if (!sessionToken) return;
    let active = true;
    const mergeCatalog = (items: FavorecidoItem[]) => {
      if (!active || !items || items.length === 0) return;
      setFavorecidos((prev) => {
        const byId = new Map<string, FavorecidoItem>();
        const knownDocs = new Set<string>();
        const knownNames = new Set<string>();
        const pendingNoId: FavorecidoItem[] = [];

        const pushItem = (f: FavorecidoItem) => {
          if (!f || !f.nome) return;
          const isValidId = Boolean(f.id && !(Number(f.id) >= 1_000_000_000_000));
          if (isValidId) {
            const existing = byId.get(f.id);
            const merged = existing
              ? { ...existing, ...f, cpfCnpj: f.cpfCnpj || existing.cpfCnpj }
              : f;
            byId.set(f.id, merged);
            const d = (merged.cpfCnpj || '').replace(/\D/g, '');
            if (d.length >= 11) knownDocs.add(d);
            knownNames.add(normalizeSearchText(merged.nome));
          } else {
            pendingNoId.push(f);
          }
        };

        prev.forEach(pushItem);
        items.forEach(pushItem);

        const pendingMap = new Map<string, FavorecidoItem>();
        pendingNoId.forEach((f) => {
          const d = (f.cpfCnpj || '').replace(/\D/g, '');
          const n = normalizeSearchText(f.nome);
          if ((d.length >= 11 && knownDocs.has(d)) || (n && knownNames.has(n))) return;
          const key = d.length >= 11 ? `doc:${d}` : `name:${n}`;
          if (key && !pendingMap.has(key)) pendingMap.set(key, f);
        });

        return [...Array.from(byId.values()), ...Array.from(pendingMap.values())].sort((a, b) =>
          a.nome.localeCompare(b.nome)
        );
      });

      // Se o fornecedor atualmente selecionado aguardava resolução em segundo plano do ID real, atualiza automaticamente
      const currentSelected = selectedFavorecidoRef.current;
      if (currentSelected && !currentSelected.id) {
        const selDoc = (currentSelected.cpfCnpj || '').replace(/\D/g, '');
        const selName = normalizeSearchText(currentSelected.nome);
        const resolved = items.find(
          (f) =>
            f.id &&
            !(Number(f.id) >= 1_000_000_000_000) &&
            ((selDoc.length >= 11 && (f.cpfCnpj || '').replace(/\D/g, '') === selDoc) ||
              (selName !== '' && normalizeSearchText(f.nome) === selName))
        );
        if (resolved) {
          setSelectedFavorecido((prev) => (prev && !prev.id ? { ...prev, ...resolved } : prev));
        }
      }
    };

    const cachedNow = getCachedFavorecidosCatalog();
    if (cachedNow.length > 0) {
      mergeCatalog(cachedNow);
    } else {
      setLoadingFornecedores(true);
    }

    const unsubscribeCatalog = subscribeFavorecidosCatalog((updatedCatalog) => {
      mergeCatalog(updatedCatalog);
    });

    fetchAllFavorecidosCatalog(sessionToken, {
      onBatch: (batch) => {
        mergeCatalog(batch);
        if (active) setLoadingFornecedores(false);
      },
    })
      .then((allItems) => {
        mergeCatalog(allItems);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingFornecedores(false);
      });

    return () => {
      active = false;
      unsubscribeCatalog();
    };
  }, [sessionToken]);

  const openFavorecidosModalDirect = useCallback(
    (
      openFormDirect: boolean,
      prefillDoc: string = '',
      target: 'fornecedor' | 'favorecido' = 'fornecedor'
    ) => {
      setFavorecidosModalTarget(target);
      setFavorecidosModalInitialOpenForm(openFormDirect);
      setFavorecidosModalInitialCpfCnpj(prefillDoc);
      setIsFavorecidosModalOpen(true);
    },
    []
  );

  const closeFavorecidosModal = useCallback(() => {
    setIsFavorecidosModalOpen(false);
    setFavorecidosModalInitialOpenForm(false);
    setFavorecidosModalInitialCpfCnpj('');
    setFavorecidosModalTarget('fornecedor');
  }, []);

  // Supplier live search across Superlógica API
  const handleLiveSupplierSearch = useCallback((term: string) => {
    if (!sessionToken || !term.trim() || term.trim().length < 2) return;
    const trimmed = term.trim();

    // Evita busca remota desnecessária quando o fornecedor já está selecionado exatamente
    if (selectedFavorecidoRef.current && selectedFavorecidoRef.current.nome === trimmed) {
      return;
    }

    const completeDoc = extractCompleteCpfCnpj(trimmed);
    const digitsOnly = trimmed.replace(/\D/g, '');
    const isNumericPartial = /^[\d.\-\/\s]+$/.test(trimmed) && digitsOnly.length >= 2;

    // Reconhecimento instantâneo (0ms) se o CPF/CNPJ completo já estiver no estado local ou catálogo em cache
    if (completeDoc) {
      const cachedCatalog = getCachedFavorecidosCatalog();
      const matchInLocal = favorecidosRef.current.find(
        (f) => f.cpfCnpj && f.cpfCnpj.replace(/\D/g, '') === completeDoc.digits
      );
      const matchInCatalog =
        matchInLocal ||
        cachedCatalog.find(
          (f) => f.cpfCnpj && f.cpfCnpj.replace(/\D/g, '') === completeDoc.digits
        );
      if (matchInCatalog) {
        if (!matchInLocal) {
          setFavorecidos((prev) => [matchInCatalog, ...prev]);
        }
        return;
      }
    }

    const searchParam = completeDoc ? completeDoc.digits : isNumericPartial ? digitsOnly : trimmed;
    const seq = ++supplierSearchSeqRef.current;

    setLoadingFornecedores(true);
    fetchFavorecidos(sessionToken, undefined, { search: searchParam, itensPorPagina: 50, forceRefresh: true })
      .then((res) => {
        if (seq !== supplierSearchSeqRef.current) return;

        const fetchedList = res.favorecidos || [];
        if (fetchedList.length > 0) {
          setFavorecidos((prev) => {
            const map = new Map<string, FavorecidoItem>();
            prev.forEach((f) => {
              const key = f.id && !(Number(f.id) >= 1_000_000_000_000)
                ? f.id
                : `doc:${(f.cpfCnpj || '').replace(/\D/g, '') || normalizeSearchText(f.nome)}`;
              map.set(key, f);
            });
            fetchedList.forEach((f) => {
              const key = f.id && !(Number(f.id) >= 1_000_000_000_000)
                ? f.id
                : `doc:${(f.cpfCnpj || '').replace(/\D/g, '') || normalizeSearchText(f.nome)}`;
              map.set(key, f);
            });
            return Array.from(map.values());
          });
        }

        // Se o usuário digitou um CPF ou CNPJ completo e válido que não existe na Superlógica,
        // abre diretamente a tela de cadastro (pulando a lista) com o documento já preenchido.
        if (
          completeDoc &&
          !selectedFavorecidoRef.current &&
          lastAutoOpenedDocRef.current !== completeDoc.digits
        ) {
          const existsInFetched = fetchedList.some(
            (f) => f.cpfCnpj && f.cpfCnpj.replace(/\D/g, '') === completeDoc.digits
          );
          const existsInLocal = favorecidosRef.current.some(
            (f) => f.cpfCnpj && f.cpfCnpj.replace(/\D/g, '') === completeDoc.digits
          );
          const existsInCatalog = getCachedFavorecidosCatalog().some(
            (f) => f.cpfCnpj && f.cpfCnpj.replace(/\D/g, '') === completeDoc.digits
          );
          if (!existsInFetched && !existsInLocal && !existsInCatalog) {
            lastAutoOpenedDocRef.current = completeDoc.digits;
            setIsFavorecidoDropdownOpen(false);
            openFavorecidosModalDirect(true, completeDoc.formatted);
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (seq === supplierSearchSeqRef.current) {
          setLoadingFornecedores(false);
        }
      });
  }, [sessionToken, openFavorecidosModalDirect]);

  useEffect(() => {
    const trimmed = fornecedor.trim();
    if (trimmed.length >= 2) {
      if (selectedFavorecido && selectedFavorecido.nome === trimmed) {
        return;
      }
      if (searchTimeoutRef.current) clearTimeout(searchTimeoutRef.current);
      const digitsOnly = fornecedor.replace(/\D/g, '');
      const maybeTypingCnpjFromCpfLength = digitsOnly.length === 11 && !fornecedor.includes('/');
      const delay = maybeTypingCnpjFromCpfLength ? 600 : 250;
      searchTimeoutRef.current = setTimeout(() => {
        handleLiveSupplierSearch(fornecedor);
      }, delay);
    }
    return () => {
      if (searchTimeoutRef.current) clearTimeout(searchTimeoutRef.current);
    };
  }, [fornecedor, selectedFavorecido, handleLiveSupplierSearch]);

  const matchingFavorecidos = useMemo(() => {
    if (!fornecedor.trim()) return favorecidos.slice(0, 20);
    const q = normalizeSearchText(fornecedor);
    const qNum = fornecedor.replace(/\D/g, '');
    const filtered = favorecidos.filter((f) => {
      const nomeMatch = q !== '' && normalizeSearchText(f.nome).includes(q);
      const cnpjMatch = qNum.length > 0 && f.cpfCnpj ? f.cpfCnpj.replace(/\D/g, '').includes(qNum) : false;
      const fantasiaMatch = q !== '' && f.fantasia ? normalizeSearchText(f.fantasia).includes(q) : false;
      const pixMatch =
        qNum.length > 0 && f.chavePix ? f.chavePix.replace(/\D/g, '').includes(qNum) : false;
      return nomeMatch || cnpjMatch || fantasiaMatch || pixMatch;
    });

    if (qNum.length > 0) {
      filtered.sort((a, b) => {
        const aDoc = (a.cpfCnpj || '').replace(/\D/g, '');
        const bDoc = (b.cpfCnpj || '').replace(/\D/g, '');
        const aRank = aDoc.startsWith(qNum) ? 0 : aDoc.includes(qNum) ? 1 : 2;
        const bRank = bDoc.startsWith(qNum) ? 0 : bDoc.includes(qNum) ? 1 : 2;
        if (aRank !== bRank) return aRank - bRank;
        return a.nome.localeCompare(b.nome);
      });
    }

    return filtered.slice(0, 20);
  }, [favorecidos, fornecedor]);

  useEffect(() => {
    setHighlightedFavorecidoIndex(0);
  }, [matchingFavorecidos]);

  const focusNextAfterFornecedor = () => {
    if (installmentMode) {
      numParcelasInputRef.current?.focus();
      numParcelasInputRef.current?.select();
    } else {
      vencimentoRef.current?.focus();
      vencimentoRef.current?.select();
    }
  };

  // Handle supplier selection: jump to Nº Parcelas (installment) or Vencimento (single)
  const handleSelectFavorecido = (fav: FavorecidoItem) => {
    setSelectedFavorecido(fav);
    setFornecedor(fav.nome);
    if (!isReembolso) {
      setFavorecidoNome(fav.nome + (fav.cpfCnpj ? ` (${fav.cpfCnpj})` : ''));
    }
    setIsFavorecidoDropdownOpen(false);

    if (fav.formaPagamentoId) {
      setFormaPagamento(fav.formaPagamentoId);
    }

    setTimeout(() => {
      focusNextAfterFornecedor();
    }, 20);
  };

  // Busca ao vivo na Superlógica para o campo Favorecido (quando "É reembolso" está marcado)
  const handleLiveRecebedorSearch = useCallback((term: string) => {
    if (!sessionToken || !term.trim() || term.trim().length < 2) return;
    const trimmed = term.trim();

    if (selectedRecebedorRef.current && selectedRecebedorRef.current.nome === trimmed) {
      return;
    }

    const completeDoc = extractCompleteCpfCnpj(trimmed);
    const digitsOnly = trimmed.replace(/\D/g, '');
    const isNumericPartial = /^[\d.\-\/\s]+$/.test(trimmed) && digitsOnly.length >= 2;

    if (completeDoc) {
      const cachedCatalog = getCachedFavorecidosCatalog();
      const matchInLocal = favorecidosRef.current.find(
        (f) => f.cpfCnpj && f.cpfCnpj.replace(/\D/g, '') === completeDoc.digits
      );
      const matchInCatalog =
        matchInLocal ||
        cachedCatalog.find(
          (f) => f.cpfCnpj && f.cpfCnpj.replace(/\D/g, '') === completeDoc.digits
        );
      if (matchInCatalog) {
        if (!matchInLocal) {
          setFavorecidos((prev) => [matchInCatalog, ...prev]);
        }
        return;
      }
    }

    const searchParam = completeDoc ? completeDoc.digits : isNumericPartial ? digitsOnly : trimmed;
    const seq = ++recebedorSearchSeqRef.current;

    setLoadingRecebedores(true);
    fetchFavorecidos(sessionToken, undefined, { search: searchParam, itensPorPagina: 50, forceRefresh: true })
      .then((res) => {
        if (seq !== recebedorSearchSeqRef.current) return;

        const fetchedList = res.favorecidos || [];
        if (fetchedList.length > 0) {
          setFavorecidos((prev) => {
            const map = new Map<string, FavorecidoItem>();
            prev.forEach((f) => {
              const key = f.id && !(Number(f.id) >= 1_000_000_000_000)
                ? f.id
                : `doc:${(f.cpfCnpj || '').replace(/\D/g, '') || normalizeSearchText(f.nome)}`;
              map.set(key, f);
            });
            fetchedList.forEach((f) => {
              const key = f.id && !(Number(f.id) >= 1_000_000_000_000)
                ? f.id
                : `doc:${(f.cpfCnpj || '').replace(/\D/g, '') || normalizeSearchText(f.nome)}`;
              map.set(key, f);
            });
            return Array.from(map.values());
          });
        }

        if (
          completeDoc &&
          !selectedRecebedorRef.current &&
          lastAutoOpenedRecebedorDocRef.current !== completeDoc.digits
        ) {
          const existsInFetched = fetchedList.some(
            (f) => f.cpfCnpj && f.cpfCnpj.replace(/\D/g, '') === completeDoc.digits
          );
          const existsInLocal = favorecidosRef.current.some(
            (f) => f.cpfCnpj && f.cpfCnpj.replace(/\D/g, '') === completeDoc.digits
          );
          const existsInCatalog = getCachedFavorecidosCatalog().some(
            (f) => f.cpfCnpj && f.cpfCnpj.replace(/\D/g, '') === completeDoc.digits
          );
          if (!existsInFetched && !existsInLocal && !existsInCatalog) {
            lastAutoOpenedRecebedorDocRef.current = completeDoc.digits;
            setIsRecebedorDropdownOpen(false);
            openFavorecidosModalDirect(true, completeDoc.formatted, 'favorecido');
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (seq === recebedorSearchSeqRef.current) {
          setLoadingRecebedores(false);
        }
      });
  }, [sessionToken, openFavorecidosModalDirect]);

  useEffect(() => {
    if (!isReembolso) return;
    const trimmed = favorecidoNome.trim();
    if (trimmed.length >= 2) {
      if (selectedRecebedor && selectedRecebedor.nome === trimmed) {
        return;
      }
      if (recebedorSearchTimeoutRef.current) clearTimeout(recebedorSearchTimeoutRef.current);
      const digitsOnly = favorecidoNome.replace(/\D/g, '');
      const maybeTypingCnpjFromCpfLength = digitsOnly.length === 11 && !favorecidoNome.includes('/');
      const delay = maybeTypingCnpjFromCpfLength ? 600 : 250;
      recebedorSearchTimeoutRef.current = setTimeout(() => {
        handleLiveRecebedorSearch(favorecidoNome);
      }, delay);
    }
    return () => {
      if (recebedorSearchTimeoutRef.current) clearTimeout(recebedorSearchTimeoutRef.current);
    };
  }, [isReembolso, favorecidoNome, selectedRecebedor, handleLiveRecebedorSearch]);

  const matchingRecebedores = useMemo(() => {
    if (!isReembolso) return [];
    if (!favorecidoNome.trim()) return favorecidos.slice(0, 20);
    const q = normalizeSearchText(favorecidoNome);
    const qNum = favorecidoNome.replace(/\D/g, '');
    const filtered = favorecidos.filter((f) => {
      const nomeMatch = q !== '' && normalizeSearchText(f.nome).includes(q);
      const cnpjMatch = qNum.length > 0 && f.cpfCnpj ? f.cpfCnpj.replace(/\D/g, '').includes(qNum) : false;
      const fantasiaMatch = q !== '' && f.fantasia ? normalizeSearchText(f.fantasia).includes(q) : false;
      const pixMatch =
        qNum.length > 0 && f.chavePix ? f.chavePix.replace(/\D/g, '').includes(qNum) : false;
      return nomeMatch || cnpjMatch || fantasiaMatch || pixMatch;
    });

    if (qNum.length > 0) {
      filtered.sort((a, b) => {
        const aDoc = (a.cpfCnpj || '').replace(/\D/g, '');
        const bDoc = (b.cpfCnpj || '').replace(/\D/g, '');
        const aRank = aDoc.startsWith(qNum) ? 0 : aDoc.includes(qNum) ? 1 : 2;
        const bRank = bDoc.startsWith(qNum) ? 0 : bDoc.includes(qNum) ? 1 : 2;
        if (aRank !== bRank) return aRank - bRank;
        return a.nome.localeCompare(b.nome);
      });
    }

    return filtered.slice(0, 20);
  }, [isReembolso, favorecidos, favorecidoNome]);

  useEffect(() => {
    setHighlightedRecebedorIndex(0);
  }, [matchingRecebedores]);

  const handleSelectRecebedor = (fav: FavorecidoItem) => {
    setSelectedRecebedor(fav);
    setFavorecidoNome(fav.nome);
    setIsRecebedorDropdownOpen(false);
  };

  const handleToggleReembolso = (checked: boolean) => {
    setIsReembolso(checked);
    lastAutoOpenedRecebedorDocRef.current = '';
    if (checked) {
      setSelectedRecebedor(null);
      setFavorecidoNome('');
      if (installmentMode && installmentStep === 2) {
        setInstallmentStep(1);
      }
      window.setTimeout(() => {
        recebedorDropdownRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        favorecidoInputRef.current?.focus();
        setIsRecebedorDropdownOpen(true);
      }, 60);
    } else {
      setSelectedRecebedor(null);
      setIsRecebedorDropdownOpen(false);
      setFavorecidoNome(
        selectedFavorecido
          ? selectedFavorecido.nome + (selectedFavorecido.cpfCnpj ? ` (${selectedFavorecido.cpfCnpj})` : '')
          : fornecedor
      );
    }
  };

  // Close Fornecedor & Favorecido dropdowns on outside click
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setIsFavorecidoDropdownOpen(false);
      }
      if (recebedorDropdownRef.current && !recebedorDropdownRef.current.contains(e.target as Node)) {
        setIsRecebedorDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Update dynamic retencoes vencimento when dataDocumento or vencimento changes
  useEffect(() => {
    setRetencoes((prev) =>
      prev.map((r) => {
        const recalculated = calcularVencimentoEncargo(
          r.imposto,
          dataDocumento,
          vencimento,
          impostosList
        );
        return { ...r, vencimento: recalculated };
      })
    );
  }, [dataDocumento, vencimento, impostosList]);

  // Apropriações Row Handlers
  const handleAddApropriacao = () => {
    const newId = String(Date.now());
    setApropriacoes((prev) => [
      ...prev,
      {
        id: newId,
        contaId: '',
        complemento: '',
        valor: '',
        idGrupoSaldo: prev[0]?.idGrupoSaldo || '1',
      },
    ]);
  };

  const handleRemoveApropriacao = (id: string) => {
    if (apropriacoes.length <= 1) return;
    setApropriacoes((prev) => prev.filter((r) => r.id !== id));
  };

  const handleUpdateApropriacao = (id: string, field: keyof ApropriacaoRow, val: string) => {
    setApropriacoes((prev) =>
      prev.map((r) => (r.id === id ? { ...r, [field]: val } : r))
    );
  };

  const hasPccRetencao = useMemo(
    () => retencoes.some((r) => isImpostoPcc(r.imposto, impostosList)),
    [retencoes, impostosList]
  );
  const hasInssRetencao = useMemo(
    () => retencoes.some((r) => isImpostoInss(r.imposto, impostosList)),
    [retencoes, impostosList]
  );
  const isNaturezaMissing = (hasPccRetencao || hasInssRetencao) && !naturezaRendimento;
  const isServicoPrestadoMissingForInss = hasInssRetencao && !servicoPrestado;

  const applyTributacaoHintsForImposto = (impostoId: string) => {
    if (isImpostoPcc(impostoId, impostosList)) {
      setNaturezaRendimento(NATUREZA_RENDIMENTO_PCC_PADRAO);
    }
    if (isImpostoInss(impostoId, impostosList) && !servicoPrestado) {
      setOpenTributacao(true);
    }
  };

  // Retenções Row Handlers
  const handleToggleRetencoes = () => {
    setOpenRetencoes((prev) => {
      const next = !prev;
      if (next && retencoes.length === 0) {
        const defaultImpostoId = impostosList[0]?.id || '2';
        const vencEncargo = calcularVencimentoEncargo(
          defaultImpostoId,
          dataDocumento,
          vencimento,
          impostosList
        );
        setRetencoes([
          {
            id: String(Date.now()),
            imposto: defaultImpostoId,
            vencimento: vencEncargo,
            valor: '',
            reter: true,
            complemento: '',
          },
        ]);
        applyTributacaoHintsForImposto(defaultImpostoId);
      }
      return next;
    });
  };

  const handleAddRetencao = () => {
    const usedIds = new Set(retencoes.map((r) => String(r.imposto)));
    let nextImpostoId = impostosList[0]?.id || '2';

    if (impostosList.length > 0 && retencoes.length > 0) {
      const lastImpostoId = String(retencoes[retencoes.length - 1].imposto);
      const lastIdx = impostosList.findIndex((imp) => String(imp.id) === lastImpostoId);

      // Avança para o próximo imposto ainda não ativo na sequência (ex.: ISS -> PCC -> INSS -> IRRF)
      let foundUnused: ImpostoItem | undefined;
      for (let offset = 1; offset <= impostosList.length; offset += 1) {
        const candidate = impostosList[(Math.max(0, lastIdx) + offset) % impostosList.length];
        if (!usedIds.has(String(candidate.id))) {
          foundUnused = candidate;
          break;
        }
      }

      if (foundUnused) {
        nextImpostoId = foundUnused.id;
      } else if (lastIdx >= 0) {
        nextImpostoId = impostosList[(lastIdx + 1) % impostosList.length].id;
      }
    }

    const vencEncargo = calcularVencimentoEncargo(
      nextImpostoId,
      dataDocumento,
      vencimento,
      impostosList
    );
    setRetencoes((prev) => [
      ...prev,
      {
        id: String(Date.now()),
        imposto: nextImpostoId,
        vencimento: vencEncargo,
        valor: '',
        reter: true,
        complemento: '',
      },
    ]);
    applyTributacaoHintsForImposto(nextImpostoId);
  };

  const handleRemoveRetencao = (id: string) => {
    const hadPcc = retencoes.some((r) => isImpostoPcc(r.imposto, impostosList));
    const next = retencoes.filter((r) => r.id !== id);
    const stillHasPcc = next.some((r) => isImpostoPcc(r.imposto, impostosList));
    setRetencoes(next);
    if (hadPcc && !stillHasPcc && naturezaRendimento === NATUREZA_RENDIMENTO_PCC_PADRAO) {
      setNaturezaRendimento('');
    }
  };

  const handleCalcularPcc = (retencaoId: string) => {
    if (valorTotalBruto <= 0) return;
    const valorCalculado = Math.round((valorTotalBruto * 0.0465 + Number.EPSILON) * 100) / 100;
    const valorFormatado = formatMoedaBR(valorCalculado);
    setRetencoes((prev) =>
      prev.map((r) => (r.id === retencaoId ? { ...r, valor: valorFormatado } : r))
    );
  };

  const handleFileAttachment = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      const newFiles = Array.from(e.target.files);
      setAttachedFiles((prev) => [...prev, ...newFiles]);
    }
  };

  // Helpers do fluxo de Despesa Parcelada (Etapa 1 -> Etapa 2)
  const targetTotalParcelas = useMemo(() => {
    return Math.max(0, Math.round((valorTotalBruto - valorRetido) * 100) / 100);
  }, [valorTotalBruto, valorRetido]);

  const somaParcelas = useMemo(() => {
    return (
      Math.round(
        parcelasList.reduce((acc, p) => acc + parseMoneyInput(p.valor), 0) * 100
      ) / 100
    );
  }, [parcelasList]);

  const diferencaParcelas = useMemo(() => {
    return Math.round((somaParcelas - targetTotalParcelas) * 100) / 100;
  }, [somaParcelas, targetTotalParcelas]);

  const buildParcelasRows = (count: number, initialNum: number, total: number): ParcelaFormRow[] => {
    const values = distributeAmountEvenly(total, count);
    const totalDenominator = initialNum + count - 1;
    return values.map((val, idx) => ({
      id: `parc_${idx + 1}_${Date.now()}`,
      numeroParcela: initialNum + idx,
      totalParcelas: totalDenominator,
      vencimento: addMonthsKeepingDay(vencimento, idx),
      valor: formatMoedaBR(val),
      formaPagamento,
      dirty: false,
    }));
  };

  const handleGoToParcelasStep = () => {
    setSubmitResult(null);
    setParcelasError(null);

    if (!fornecedor.trim()) {
      setSubmitResult({
        type: 'erro',
        message: 'Por favor, informe o fornecedor ou favorecido da despesa.',
      });
      return;
    }

    if (isReembolso && !favorecidoNome.trim()) {
      setSubmitResult({
        type: 'erro',
        message: 'Por favor, informe o favorecido para este reembolso.',
      });
      recebedorDropdownRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      favorecidoInputRef.current?.focus();
      return;
    }

    const parsedNum = parseInt(numParcelas.trim(), 10);
    if (!parsedNum || parsedNum < 2 || parsedNum > 120) {
      setSubmitResult({
        type: 'erro',
        message: 'Informe um Nº de Parcelas válido (entre 2 e 120).',
      });
      numParcelasInputRef.current?.focus();
      return;
    }

    const parsedInicial = Math.max(1, parseInt(parcelaInicial.trim(), 10) || 1);

    if (!vencimento) {
      setSubmitResult({
        type: 'erro',
        message: 'Por favor, informe a data de vencimento da 1ª parcela.',
      });
      vencimentoRef.current?.focus();
      return;
    }

    const firstConta = (apropriacoes[0]?.contaId || '').trim();
    const invalidAproIndex = apropriacoes.findIndex(
      (ap) => !isValidAnalyticalAccountCode((ap.contaId || '').trim())
    );
    if (!firstConta || invalidAproIndex !== -1) {
      const invalidCode = apropriacoes[invalidAproIndex]?.contaId;
      setSubmitResult({
        type: 'erro',
        message: invalidCode
          ? `Conta contábil inválida ("${invalidCode}") na apropriação ${invalidAproIndex + 1}. Selecione uma conta analítica válida no plano de contas (ex: 2.1.1).`
          : 'Por favor, selecione uma conta contábil analítica válida nas Apropriações.',
      });
      return;
    }

    if (valorTotalBruto <= 0) {
      setSubmitResult({
        type: 'erro',
        message: 'Por favor, informe o valor total nas Apropriações.',
      });
      return;
    }

    if (targetTotalParcelas <= 0) {
      setSubmitResult({
        type: 'erro',
        message: 'O valor das retenções não pode ser maior ou igual ao valor total das apropriações.',
      });
      return;
    }

    const signature = `${parsedNum}|${parsedInicial}|${vencimento}|${formaPagamento}|${targetTotalParcelas.toFixed(2)}`;
    if (parcelasList.length !== parsedNum || lastParcelasSignatureRef.current !== signature) {
      const generated = buildParcelasRows(parsedNum, parsedInicial, targetTotalParcelas);
      setParcelasList(generated);
      lastParcelasSignatureRef.current = signature;
      if (despesaPaga && generated[0]?.vencimento) {
        setDataLiquidacao(generated[0].vencimento);
      }
    }

    setInstallmentStep(2);
  };

  const handleUpdateParcela = (
    idx: number,
    field: 'vencimento' | 'valor' | 'formaPagamento',
    val: string
  ) => {
    setParcelasError(null);
    setParcelasList((prev) =>
      prev.map((row, i) =>
        i === idx
          ? {
              ...row,
              [field]: val,
              dirty: field === 'valor' ? true : row.dirty,
            }
          : row
      )
    );
  };

  const handleRecalculateFromParcela = (idx: number) => {
    setParcelasError(null);
    const total = targetTotalParcelas;
    const count = parcelasList.length;
    if (count < 2) return;

    const currentValues = parcelasList.map((p) => Math.round(parseMoneyInput(p.valor) * 100) / 100);

    if (idx < count - 1) {
      const lockedSum = Math.round(
        currentValues.slice(0, idx + 1).reduce((a, b) => a + b, 0) * 100
      ) / 100;
      const remaining = Math.round((total - lockedSum) * 100) / 100;
      if (remaining < 0) {
        setParcelasError(
          `A soma até a parcela ${idx + 1} (R$ ${formatMoedaBR(lockedSum)}) excede o ${valorRetido > 0 ? 'valor líquido a parcelar (após retenções)' : 'valor total da despesa'} (R$ ${formatMoedaBR(total)}).`
        );
        return;
      }
      const distributed = distributeAmountEvenly(remaining, count - 1 - idx);
      setParcelasList((prev) =>
        prev.map((row, i) => {
          if (i <= idx) {
            return { ...row, valor: formatMoedaBR(currentValues[i]), dirty: false };
          }
          const nextVal = distributed[i - idx - 1] ?? 0;
          return { ...row, valor: formatMoedaBR(nextVal), dirty: false };
        })
      );
    } else {
      const lastVal = currentValues[idx];
      const remaining = Math.round((total - lastVal) * 100) / 100;
      if (remaining < 0) {
        setParcelasError(
          `O valor da última parcela (R$ ${formatMoedaBR(lastVal)}) excede o ${valorRetido > 0 ? 'valor líquido a parcelar (após retenções)' : 'valor total da despesa'} (R$ ${formatMoedaBR(total)}).`
        );
        return;
      }
      const distributed = distributeAmountEvenly(remaining, count - 1);
      setParcelasList((prev) =>
        prev.map((row, i) => {
          if (i === idx) {
            return { ...row, valor: formatMoedaBR(lastVal), dirty: false };
          }
          return { ...row, valor: formatMoedaBR(distributed[i] ?? 0), dirty: false };
        })
      );
    }
  };

  const handleDistributeParcelasEvenly = () => {
    setParcelasError(null);
    if (parcelasList.length === 0) return;
    const distributed = distributeAmountEvenly(targetTotalParcelas, parcelasList.length);
    setParcelasList((prev) =>
      prev.map((row, i) => ({
        ...row,
        valor: formatMoedaBR(distributed[i] ?? 0),
        dirty: false,
      }))
    );
  };

  // Executa o envio real à API Superlógica (preservando 100% dos campos digitados;
  // se `linkedRecurrentMatch` for informado, apenas aplica o vínculo e a baixa cirúrgica da recorrência)
  const executeSubmit = async (linkedRecurrentMatch: SimilarRecurrentMatch | null = null) => {
    const firstConta = (apropriacoes[0]?.contaId || '').trim();
    const totalApropriacoes = apropriacoes.reduce(
      (sum, ap) => sum + parseMoneyInput(ap.valor),
      0
    );
    const finalValor = totalApropriacoes;

    let parcelasPayload: DespesaParcelaInput[] | undefined = undefined;
    let resolvedParcelaInicial: number | undefined = undefined;
    if (installmentMode) {
      resolvedParcelaInicial = Math.max(1, parseInt(parcelaInicial.trim(), 10) || 1);
      parcelasPayload = parcelasList.map((p) => ({
        vencimento: p.vencimento,
        valor: Math.round(parseMoneyInput(p.valor) * 100) / 100,
        formaPagamento: p.formaPagamento || formaPagamento,
        numeroParcela: p.numeroParcela,
        totalParcelas: p.totalParcelas,
      }));
    }

    setSubmitting(true);

    let flRec: string | number = -1;
    if (installmentMode) {
      flRec = 0; // Despesas parceladas são extraordinárias / não recorrentes
    } else if (linkedRecurrentMatch) {
      if (linkedRecurrentMatch.item.tipoRecorrencia === 'recorrente_variavel') flRec = 2;
      else if (linkedRecurrentMatch.item.tipoRecorrencia === 'sindico') flRec = 3;
      else flRec = 1;
    } else if (tipoRecorrencia === 'recorrente_fixa') flRec = 1;
    else if (tipoRecorrencia === 'recorrente_variavel') flRec = 2;
    else if (tipoRecorrencia === 'extraordinaria') flRec = 0;

    const apropriacoesPayload: ApropriacaoInputItem[] = apropriacoes.map((ap) => {
      const contaObj = (contas || []).find((c) => c.codigo === ap.contaId);
      const v = parseMoneyInput(ap.valor) || (finalValor / Math.max(1, apropriacoes.length));
      const gs = resolveGrupoSaldo(ap.idGrupoSaldo);
      return {
        conta: ap.contaId || firstConta,
        descricao: contaObj?.nome || ap.contaId,
        complemento: ap.complemento.trim(),
        valor: v,
        idGrupoSaldo: gs.id,
        grupoSaldo: gs.nome,
      };
    });
    const firstGrupoSaldo = resolveGrupoSaldo(apropriacoes[0]?.idGrupoSaldo);

    const validRetencoes = retencoes
      .filter((r) => r.imposto && (parseMoneyInput(r.valor) > 0 || r.valor.trim() !== ''))
      .map((r) => ({
        imposto: r.imposto,
        vencimento: r.vencimento || vencimento,
        valor: parseMoneyInput(r.valor),
        reter: r.reter,
        complemento: r.complemento || '',
      }));

    const isSameAsPrefillSupplier =
      !!prefillData?.fornecedor &&
      normalizeSearchText(fornecedor.trim()) === normalizeSearchText(prefillData.fornecedor);
    const resolvedSubmitContactId =
      (selectedFavorecido?.id && /^\d+$/.test(String(selectedFavorecido.id)) ? String(selectedFavorecido.id) : undefined) ||
      (isSameAsPrefillSupplier && prefillData?.idContato && /^\d+$/.test(String(prefillData.idContato))
        ? String(prefillData.idContato)
        : undefined);
    const resolvedSubmitCpfCnpj =
      selectedFavorecido?.cpfCnpj ||
      (isSameAsPrefillSupplier ? prefillData?.cpfCnpjFornecedor : undefined);

    const resolvedSubmitRecebedorId = isReembolso
      ? selectedRecebedor?.id && /^\d+$/.test(String(selectedRecebedor.id))
        ? String(selectedRecebedor.id)
        : undefined
      : resolvedSubmitContactId;

    const res = await submitDespesa(sessionToken, {
      origemAuditoria: prefillData?.prefillMode === 'recurrent' ? 'recorrente' : 'manual',
      ID_CONDOMINIO_COND: activeCondominioId,
      ID_PLANODECONTAS_PLC: firstConta,
      ID_CONTABANCO_CB: contaBancaria,
      ST_CONTA_CONT: firstConta,
      ST_DESCRICAO_CONT: apropriacoesPayload[0]?.descricao || firstConta,
      ST_DESCRICAO_DES: apropriacoes[0]?.complemento || '',
      ST_NOME_CON: fornecedor.trim(),
      ID_CONTATO_CON: resolvedSubmitContactId,
      ID_FAVORECIDO_CON: resolvedSubmitRecebedorId,
      ST_CPF_CON: resolvedSubmitCpfCnpj || undefined,
      ST_NOMERECEBEDOR_FAV: isReembolso
        ? selectedRecebedor?.nome || favorecidoNome.trim() || fornecedor.trim()
        : favorecidoNome.trim() || selectedFavorecido?.nome || fornecedor.trim(),
      VL_VALOR_DES: finalValor.toFixed(2),
      DT_VENCIMENTO_DES: parcelasPayload?.[0]?.vencimento || vencimento,
      DT_DESPESA_DES: dataDocumento || vencimento,
      ID_FORMA_PAG: parcelasPayload?.[0]?.formaPagamento || formaPagamento,
      ID_FORMAPAGAMENTO_FPG: parcelasPayload?.[0]?.formaPagamento || formaPagamento,
      ID_TIPO_DOC: tipoDocumento,
      ST_DOCUMENTO_DES: numeroDocumento.trim(),
      ST_SERIENOTA_DES: serieNota.trim() || undefined,
      ST_OBSERVACOES_DES: observacoesInternas.trim(),
      FL_RECORRENTE_DES: flRec,
      FL_RECORRENTEMANUAL_DES: flRec === 1 || flRec === 2 ? 1 : 0,
      NM_PARCELAS: parcelasPayload ? parcelasPayload.length : 1,
      NM_PARCELAINICIAL: resolvedParcelaInicial,
      parcelas: parcelasPayload,
      IS_LIQUIDADA_IMEDIATA: despesaPaga,
      DT_LIQUIDACAO_PDES: dataLiquidacao || parcelasPayload?.[0]?.vencimento || vencimento,
      ID_GRUPOSALDO_GS: firstGrupoSaldo.id,
      ST_NOMEGRUPOSALDO_GS: firstGrupoSaldo.nome,
      apropriacoes: apropriacoesPayload,
      retencoes: validRetencoes,
      classificacaoTributaria: classificacaoTributaria || undefined,
      servicoPrestado: servicoPrestado || undefined,
      naturezaRendimento: naturezaRendimento || undefined,
      consumoMatricula: consumoMatricula.trim() || undefined,
      unidadeConsumo:
        consumoMatricula.trim() ||
        diasConsumo.trim() ||
        totalConsumo.trim() ||
        codigoInstalacao.trim()
          ? unidadeConsumo || 'M³'
          : undefined,
      diasConsumo: diasConsumo.trim() || undefined,
      totalConsumo: totalConsumo.trim() || undefined,
      codigoInstalacao: codigoInstalacao.trim() || undefined,
      valorDesconto: parsedDesconto > 0 ? parsedDesconto : undefined,
      valorJuros: parsedJuros > 0 ? parsedJuros : undefined,
      valorMulta: parsedMulta > 0 ? parsedMulta : undefined,
      valorLiquido: valorLiquidoDespesa > 0 ? valorLiquidoDespesa : undefined,
    });

    setSubmitting(false);
    setIsRecorrenteSemelhanteOpen(false);
    setSimilarRecurrentMatches([]);

    if (res.error) {
      setSubmitResult({
        type: 'erro',
        message: res.error,
      });
    } else {
      const respData = Array.isArray(res.data) ? res.data[0] : res.data;
      const successMsg =
        respData?.msg ||
        respData?.message ||
        respData?.description ||
        (installmentMode
          ? `Despesa parcelada (${parcelasList.length}x) lançada com sucesso no Superlógica!`
          : linkedRecurrentMatch
            ? 'Despesa lançada e vinculada à recorrência com sucesso!'
            : 'Despesa lançada com sucesso no Superlógica!');
      setSubmitResult({
        type: 'sucesso',
        message: successMsg,
      });

      // Registra imediatamente os complementos e vínculos fornecedor -> conta gravados no índice histórico
      recordComplementoUsage(
        apropriacoesPayload.map((ap) => ({
          idCondominio: activeCondominioId,
          contaContabil: ap.conta,
          descricaoConta: ap.descricao,
          complemento: ap.complemento,
          date: parcelasPayload?.[0]?.vencimento || vencimento,
        })),
        knownCategoryNames
      );
      recordSupplierAccountUsage(
        apropriacoesPayload.map((ap) => ({
          idCondominio: activeCondominioId,
          idContato: selectedFavorecido?.id ? String(selectedFavorecido.id) : undefined,
          cpfCnpj: selectedFavorecido?.cpfCnpj || undefined,
          fornecedor: selectedFavorecido?.nome || fornecedor.trim(),
          contaContabil: ap.conta,
          date: parcelasPayload?.[0]?.vencimento || vencimento,
        }))
      );

      const launchedRecurrentKey =
        linkedRecurrentMatch?.occurrenceKey || prefillData?.sourceRecurrentKey;
      const launchedRecurrentId =
        linkedRecurrentMatch?.item.id || prefillData?.sourceRecurrentId;
      const launchedCondominioId =
        linkedRecurrentMatch?.item.idCondominio || prefillData?.idCondominio || activeCondominioId;
      const launchedFornecedor =
        linkedRecurrentMatch?.item.fornecedor || prefillData?.fornecedor || fornecedor.trim();
      const launchedCompetencia =
        linkedRecurrentMatch?.competencia ||
        prefillData?.sourceCompetencia ||
        (vencimento && /^\d{4}-\d{2}/.test(vencimento) ? vencimento.slice(0, 7) : undefined);
      const createdDespesaId = respData?.id_despesa || respData?.id_despesa_des || respData?.id;

      // Clear & Sanitize all fields
      setFornecedor('');
      setSelectedFavorecido(null);
      setFavorecidoNome('');
      setIsReembolso(false);
      setSelectedRecebedor(null);
      setIsRecebedorDropdownOpen(false);
      lastAutoOpenedRecebedorDocRef.current = '';
      setNumeroDocumento('');
      setSerieNota('');
      setTipoDocumento('1');
      setApropriacoes([{ id: '1', contaId: '', complemento: '', valor: '', idGrupoSaldo: '1' }]);
      setDespesaPaga(false);
      setDataLiquidacao('');
      setMostrarAcrescimos(false);
      setValorDesconto('');
      setValorJuros('');
      setValorMulta('');
      setTipoRecorrencia('extraordinaria');
      setObservacoesInternas('');
      setRetencoes([]);
      setOpenRetencoes(false);
      setClassificacaoTributaria('');
      setServicoPrestado('');
      setNaturezaRendimento('');
      setOpenTributacao(false);
      setConsumoMatricula('');
      setUnidadeConsumo('M³');
      setDiasConsumo('');
      setTotalConsumo('');
      setCodigoInstalacao('');
      setOpenConsumo(false);
      setAttachedFiles([]);
      setInstallmentStep(1);
      setNumParcelas('');
      setParcelaInicial('1');
      setParcelasList([]);
      setParcelasError(null);
      lastParcelasSignatureRef.current = '';

      if (onExpenseCreated) {
        onExpenseCreated({
          keepOpen: cadastrarOutroAposSalvar,
          launchedRecurrentKey,
          launchedRecurrentId,
          launchedCondominioId,
          launchedFornecedor,
          launchedCompetencia,
          createdDespesaId: createdDespesaId ? String(createdDespesaId) : undefined,
        });
      }
      if (modalMode && !cadastrarOutroAposSalvar && onCloseModal) {
        onCloseModal();
      }
    }
  };

  // Form Submission
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitResult(null);

    if (installmentMode && installmentStep === 1) {
      handleGoToParcelasStep();
      return;
    }

    if (!fornecedor.trim()) {
      setSubmitResult({
        type: 'erro',
        message: 'Por favor, informe o fornecedor ou favorecido da despesa.',
      });
      return;
    }

    if (isReembolso && !favorecidoNome.trim()) {
      setSubmitResult({
        type: 'erro',
        message: 'Por favor, informe o favorecido para este reembolso.',
      });
      recebedorDropdownRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      favorecidoInputRef.current?.focus();
      return;
    }

    const firstConta = (apropriacoes[0]?.contaId || '').trim();
    const invalidAproIndex = apropriacoes.findIndex(
      (ap) => !isValidAnalyticalAccountCode((ap.contaId || '').trim())
    );
    if (!firstConta || invalidAproIndex !== -1) {
      const invalidCode = apropriacoes[invalidAproIndex]?.contaId;
      setSubmitResult({
        type: 'erro',
        message: invalidCode
          ? `Conta contábil inválida ("${invalidCode}") na apropriação ${invalidAproIndex + 1}. Selecione uma conta analítica válida no plano de contas (ex: 2.1.1).`
          : 'Por favor, selecione uma conta contábil analítica válida nas Apropriações.',
      });
      return;
    }

    const totalApropriacoes = apropriacoes.reduce(
      (sum, ap) => sum + parseMoneyInput(ap.valor),
      0
    );
    const finalValor = totalApropriacoes;

    if (finalValor <= 0) {
      setSubmitResult({
        type: 'erro',
        message: 'Por favor, informe o valor nas Apropriações.',
      });
      return;
    }

    if (!vencimento) {
      setSubmitResult({
        type: 'erro',
        message: 'Por favor, informe a data de vencimento.',
      });
      return;
    }

    if (installmentMode) {
      if (parcelasList.length < 2) {
        setSubmitResult({
          type: 'erro',
          message: 'Gere ao menos 2 parcelas antes de salvar.',
        });
        return;
      }

      const missingDueIdx = parcelasList.findIndex((p) => !p.vencimento);
      if (missingDueIdx !== -1) {
        setSubmitResult({
          type: 'erro',
          message: `Informe a data de vencimento da parcela ${parcelasList[missingDueIdx].numeroParcela}.`,
        });
        return;
      }

      const invalidValIdx = parcelasList.findIndex((p) => parseMoneyInput(p.valor) <= 0);
      if (invalidValIdx !== -1) {
        setSubmitResult({
          type: 'erro',
          message: `Informe um valor maior que zero para a parcela ${parcelasList[invalidValIdx].numeroParcela}.`,
        });
        return;
      }

      const totalParcelasCheck =
        Math.round(parcelasList.reduce((acc, p) => acc + parseMoneyInput(p.valor), 0) * 100) / 100;
      const expectedTotal = Math.max(0, Math.round((finalValor - valorRetido) * 100) / 100);
      if (Math.abs(totalParcelasCheck - expectedTotal) >= 0.005) {
        setSubmitResult({
          type: 'erro',
          message: `A soma das parcelas (R$ ${formatMoedaBR(totalParcelasCheck)}) difere do ${valorRetido > 0 ? 'total líquido da despesa (após retenções)' : 'total da despesa'} (R$ ${formatMoedaBR(expectedTotal)}). Clique em "Atualizar" ou "Dividir igualmente" antes de salvar.`,
        });
        return;
      }
    }

    // Verificação inteligente de despesa recorrente semelhante (somente lançamento único manual)
    if (isEligibleForRecurrentSimilarityCheck && sessionToken) {
      setCheckingSimilarRecurrent(true);
      try {
        const { items: pendingPool } = await getCachedOrAwaitedPendingRecurrent(
          sessionToken,
          {
            idCondominio: activeCondominioId,
            dueDateIso: vencimento,
            condominiosList: condominiosRef.current,
            contasMap: contasMapRef.current,
            pastDespesas: despesasRef.current,
          },
          1500
        );

        const isSameAsPrefillSupplier =
          !!prefillData?.fornecedor &&
          normalizeSearchText(fornecedor.trim()) === normalizeSearchText(prefillData.fornecedor);
        const checkContactId =
          (selectedFavorecido?.id && /^\d+$/.test(String(selectedFavorecido.id))
            ? String(selectedFavorecido.id)
            : undefined) ||
          (isSameAsPrefillSupplier && prefillData?.idContato && /^\d+$/.test(String(prefillData.idContato))
            ? String(prefillData.idContato)
            : undefined);
        const checkCpfCnpj =
          selectedFavorecido?.cpfCnpj ||
          (isSameAsPrefillSupplier ? prefillData?.cpfCnpjFornecedor : undefined);

        const matches = findSimilarPendingRecurrentExpenses(pendingPool, {
          idCondominio: activeCondominioId,
          fornecedor: selectedFavorecido?.nome || fornecedor.trim(),
          idContato: checkContactId,
          cpfCnpj: checkCpfCnpj,
          vencimentoIso: vencimento,
          valorBruto: finalValor,
          valorLiquido: valorLiquidoDespesa > 0 ? valorLiquidoDespesa : undefined,
          contaContabil: firstConta,
          consumoMatricula: consumoMatricula.trim() || undefined,
        });

        if (matches.length > 0) {
          setCheckingSimilarRecurrent(false);
          setSimilarRecurrentMatches(matches);
          setIsRecorrenteSemelhanteOpen(true);
          return;
        }
      } catch {
        // Fail-open: nunca bloqueia o lançamento em caso de falha momentânea na consulta
      } finally {
        setCheckingSimilarRecurrent(false);
      }
    }

    await executeSubmit(null);
  };

  // Resumo atual para exibição no modal de recorrência semelhante
  const currentLaunchSummaryForModal = useMemo<CurrentLaunchSummary>(() => {
    const firstContaCode = (apropriacoes[0]?.contaId || '').trim();
    const firstContaObj = (contas || []).find((c) => c.codigo === firstContaCode);
    const contaResumo = firstContaCode
      ? `${firstContaCode}${firstContaObj?.nome ? ` - ${firstContaObj.nome}` : ''}`
      : undefined;
    return {
      fornecedor: selectedFavorecido?.nome || fornecedor.trim(),
      vencimentoIso: vencimento,
      valorBruto: valorTotalBruto,
      valorLiquido: valorLiquidoDespesa,
      contaResumo,
    };
  }, [apropriacoes, contas, selectedFavorecido, fornecedor, vencimento, valorTotalBruto, valorLiquidoDespesa]);

  // Fechar modal com Escape quando nenhum submodal estiver aberto
  useEffect(() => {
    if (!modalMode || !onCloseModal) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' &&
        !isFavorecidosModalOpen &&
        !isDespesasSemelhantesOpen &&
        !viewingDuplicateDespesa &&
        !isRecorrenteSemelhanteOpen &&
        !isCondominioDropdownOpen &&
        !submitting &&
        !checkingSimilarRecurrent
      ) {
        onCloseModal();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    modalMode,
    onCloseModal,
    isFavorecidosModalOpen,
    isDespesasSemelhantesOpen,
    viewingDuplicateDespesa,
    isRecorrenteSemelhanteOpen,
    isCondominioDropdownOpen,
    submitting,
    checkingSimilarRecurrent,
  ]);

  const formElementId = modalMode ? 'nova-despesa-modal-form' : 'nova-despesa-page-form';

  return (
    <div
      className={
        modalMode
          ? 'flex flex-col h-full min-h-0 relative bg-white'
          : 'max-w-4xl mx-auto px-2 sm:px-4 py-4 animate-in fade-in duration-150 relative'
      }
    >
      {/* Floating Feedback Notification */}
      {submitResult && (
        <div className="fixed top-4 right-4 z-[60] max-w-md w-full animate-in fade-in slide-in-from-top-3 duration-200 shadow-2xl rounded-2xl overflow-hidden">
          <div
            className={`p-4 border flex items-start gap-3 text-xs sm:text-sm ${
              submitResult.type === 'sucesso'
                ? 'bg-white border-emerald-300 text-emerald-950 shadow-emerald-500/15'
                : 'bg-white border-rose-300 text-rose-950 shadow-rose-500/15'
            }`}
          >
            {submitResult.type === 'sucesso' ? (
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
            )}
            <div className="flex-1">
              <p className="font-bold text-sm">
                {submitResult.type === 'sucesso' ? 'Despesa cadastrada!' : 'Não foi possível cadastrar'}
              </p>
              <p className="text-xs text-slate-600 mt-1 leading-relaxed">{submitResult.message}</p>
            </div>
            <button
              type="button"
              onClick={() => setSubmitResult(null)}
              className="text-slate-400 hover:text-slate-700 cursor-pointer p-1 rounded-lg hover:bg-slate-100 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Modal Sticky Header */}
      {modalMode && (
        <div className="px-5 sm:px-6 py-3.5 border-b border-slate-200 bg-white flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            {installmentMode && (
              <div className="w-10 h-10 rounded-full bg-sky-400/90 text-white flex items-center justify-center shrink-0">
                <Wand2 className="w-5 h-5" />
              </div>
            )}
            <div className="min-w-0">
              <h2
                id="nova-despesa-modal-title"
                className="text-lg font-semibold text-slate-800 tracking-tight leading-snug"
              >
                {installmentMode
                  ? installmentStep === 1
                    ? 'Quantas parcelas?'
                    : 'Quais as outras informações da despesa?'
                  : prefillData?.prefillMode === 'duplicate'
                    ? 'Nova despesa (Cópia)'
                    : prefillData
                      ? 'Nova despesa recorrente'
                      : 'Nova despesa'}
              </h2>
              <p className="text-xs text-slate-500 truncate mt-0.5">
                {installmentMode ? 'Nova despesa parcelada · ' : ''}
                {activeCondominioId && activeCondominioId !== '-1'
                  ? `${activeCondominioId} · ${activeCondominioNome}`
                  : 'Selecione o condomínio abaixo'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {installmentMode && (
              <span className="hidden sm:inline-flex items-center px-2.5 py-1 rounded-md bg-slate-100 border border-slate-200 text-[11px] font-semibold text-slate-600 whitespace-nowrap">
                Etapa {installmentStep} de 2
              </span>
            )}
            <button
              type="button"
              onClick={handleToggleInstallmentMode}
              disabled={submitting}
              title={
                installmentMode
                  ? 'Alternar para lançamento único mantendo os dados preenchidos'
                  : 'Alternar para lançamento parcelado mantendo os dados preenchidos'
              }
              className={`inline-flex px-3 py-1.5 border rounded-lg text-xs font-medium items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50 ${
                installmentMode
                  ? 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-700'
                  : 'bg-indigo-50/70 hover:bg-indigo-100/80 border-indigo-200 text-indigo-700'
              }`}
            >
              {installmentMode ? (
                <>
                  <FileText className="w-3.5 h-3.5 text-slate-600" />
                  <span>Lançamento único</span>
                </>
              ) : (
                <>
                  <Layers className="w-3.5 h-3.5 text-indigo-600" />
                  <span>Lançamento parcelado</span>
                </>
              )}
            </button>
            {onCloseModal && (
              <button
                type="button"
                onClick={onCloseModal}
                disabled={submitting}
                className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                aria-label="Fechar modal"
                title="Fechar (Esc)"
              >
                <X className="w-5 h-5" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Superlógica Nova Despesa Form Container */}
      <div
        className={
          modalMode
            ? 'flex-1 overflow-y-auto px-5 sm:px-6 py-5'
            : 'bg-white rounded-xl border border-slate-200/90 shadow-2xs p-5 sm:p-7'
        }
      >
        {/* Title and Quick Actions (Page mode only) */}
        {!modalMode && (
          <div className="flex items-center justify-between gap-4 mb-6">
            <h1 className="text-xl font-normal text-slate-700 tracking-tight">
              {installmentMode ? 'Nova despesa parcelada' : 'Nova despesa'}
            </h1>

            <button
              type="button"
              onClick={handleToggleInstallmentMode}
              disabled={submitting}
              className={`px-3 py-1.5 border rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 ${
                installmentMode
                  ? 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-700'
                  : 'bg-indigo-50/70 hover:bg-indigo-100/80 border-indigo-200 text-indigo-700'
              }`}
            >
              {installmentMode ? (
                <>
                  <FileText className="w-4 h-4 text-slate-600" />
                  <span>Lançamento único</span>
                </>
              ) : (
                <>
                  <Layers className="w-4 h-4 text-indigo-600" />
                  <span>Lançamento parcelado</span>
                </>
              )}
            </button>
          </div>
        )}

        {/* Banner de Pré-carregamento (Recorrente ou Cópia de Lançamento) */}
        {prefillData && (
          <div
            className={`mb-6 rounded-xl p-4 flex items-start justify-between gap-3 animate-in fade-in slide-in-from-top-2 duration-150 border ${
              prefillData.prefillMode === 'duplicate'
                ? 'bg-blue-50/80 border-blue-200'
                : 'bg-purple-50/80 border-purple-200'
            }`}
          >
            <div className="flex items-start gap-3 min-w-0">
              <div
                className={`w-8 h-8 rounded-lg text-white flex items-center justify-center shrink-0 ${
                  prefillData.prefillMode === 'duplicate' ? 'bg-blue-600' : 'bg-purple-600'
                }`}
              >
                {prefillData.prefillMode === 'duplicate' ? (
                  <Copy className="w-4 h-4" />
                ) : (
                  <Repeat className="w-4 h-4" />
                )}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span
                    className={`text-xs font-bold ${
                      prefillData.prefillMode === 'duplicate' ? 'text-blue-900' : 'text-purple-900'
                    }`}
                  >
                    {prefillData.prefillMode === 'duplicate'
                      ? 'Cópia de Lançamento'
                      : 'Pré-carregamento de Despesa Recorrente'}
                  </span>
                  {prefillData.prefillMode !== 'duplicate' && (
                    <span className="text-[11px] text-purple-700 font-medium">
                      · {prefillData.tipoRecorrencia === 'recorrente_fixa' ? 'Fixa' : 'Variável (Consumo)'}
                    </span>
                  )}
                </div>
                <p
                  className={`text-xs mt-0.5 ${
                    prefillData.prefillMode === 'duplicate' ? 'text-blue-700' : 'text-purple-700'
                  }`}
                >
                  {prefillData.prefillMode === 'duplicate' ? (
                    <>
                      Os dados foram copiados do lançamento de <strong>{prefillData.fornecedor}</strong>. Revise vencimento, documento e valores antes de salvar o novo lançamento.
                    </>
                  ) : (
                    <>
                      Os dados foram pré-carregados com base no último lançamento de <strong>{prefillData.fornecedor}</strong> ({prefillData.valorSugerido > 0 ? `R$ ${formatMoedaBR(prefillData.valorSugerido)}` : 'Sem valor anterior'}). Termine de preencher ou ajustar os dados e confirme o lançamento.
                    </>
                  )}
                </p>
              </div>
            </div>

            {onClearPrefill && (
              <button
                type="button"
                onClick={onClearPrefill}
                className={`p-1.5 rounded-lg transition-colors cursor-pointer shrink-0 text-xs font-semibold flex items-center gap-1 ${
                  prefillData.prefillMode === 'duplicate'
                    ? 'text-blue-500 hover:text-blue-800 hover:bg-blue-100'
                    : 'text-purple-500 hover:text-purple-800 hover:bg-purple-100'
                }`}
                title="Descartar pré-carregamento"
              >
                <X className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Descartar</span>
              </button>
            )}
          </div>
        )}

        <form id={formElementId} onSubmit={handleSubmit} onKeyDown={handleFormKeyDown} className="space-y-6">
          {/* ============================================================ */}
          {/* ETAPA 2 (DESPESA PARCELADA): PARCELAS & LIQUIDAÇÃO 1ª PARCELA */}
          {/* ============================================================ */}
          {installmentMode && installmentStep === 2 && (
            <div className="space-y-6 animate-in fade-in duration-150">
              {/* PARCELAS */}
              <div>
                <div className="border-b border-slate-200 pb-1.5 mb-4 flex items-center justify-between gap-2">
                  <h2 className="text-xs font-bold text-slate-700 tracking-wider uppercase">
                    Parcelas
                  </h2>
                  <button
                    type="button"
                    onClick={handleDistributeParcelasEvenly}
                    className="text-xs font-semibold text-blue-600 hover:text-blue-800 transition-colors cursor-pointer"
                  >
                    Dividir igualmente
                  </button>
                </div>

                {/* Cabeçalho da grade de parcelas (sem Número do cheque, Linha digitável e Favorecido) */}
                <div className="hidden sm:grid sm:grid-cols-12 gap-3 mb-2 px-1 text-[11px] font-semibold text-slate-500">
                  <div className="sm:col-span-3">Vencimento</div>
                  <div className="sm:col-span-2">Valor</div>
                  <div className="sm:col-span-2" />
                  <div className="sm:col-span-3">Forma de pagamento</div>
                  <div className="sm:col-span-2 text-right">Parcela</div>
                </div>

                <div className="space-y-2.5">
                  {parcelasList.map((parc, idx) => {
                    const isDirtyOrMismatch = parc.dirty || Math.abs(diferencaParcelas) >= 0.005;
                    return (
                      <div
                        key={parc.id}
                        className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 sm:gap-3 items-center p-2.5 sm:p-0 bg-slate-50/70 sm:bg-transparent border sm:border-0 border-slate-200 rounded-lg"
                      >
                        {/* Vencimento */}
                        <div className="sm:col-span-3">
                          <label className="block sm:hidden text-[11px] font-semibold text-slate-500 mb-1">
                            Vencimento
                          </label>
                          <MaskedDateInput
                            value={parc.vencimento}
                            onChange={(val) => handleUpdateParcela(idx, 'vencimento', val)}
                            required
                          />
                        </div>

                        {/* Valor */}
                        <div className="sm:col-span-2">
                          <label className="block sm:hidden text-[11px] font-semibold text-slate-500 mb-1">
                            Valor
                          </label>
                          <input
                            type="text"
                            value={parc.valor}
                            onChange={(e) => handleUpdateParcela(idx, 'valor', e.target.value)}
                            onBlur={() => {
                              const formatted = formatMoneyOnBlur(parc.valor);
                              if (formatted !== parc.valor) {
                                handleUpdateParcela(idx, 'valor', formatted);
                              }
                            }}
                            placeholder="0,00"
                            className={`w-full px-3 py-2 text-xs sm:text-sm border rounded-lg focus:outline-none focus:ring-2 text-slate-800 font-semibold font-mono tabular-nums text-right bg-white transition-colors ${
                              parc.dirty
                                ? 'border-amber-400 focus:ring-amber-400'
                                : 'border-emerald-400/80 focus:ring-blue-500'
                            }`}
                          />
                        </div>

                        {/* Botão Atualizar (redistribui saldo restante nas demais parcelas) */}
                        <div className="sm:col-span-2">
                          <button
                            type="button"
                            onClick={() => handleRecalculateFromParcela(idx)}
                            title="Recalcular o valor das demais parcelas com base neste valor"
                            className={`w-full px-3 py-2 text-xs font-semibold rounded-lg border transition-colors cursor-pointer whitespace-nowrap ${
                              isDirtyOrMismatch
                                ? 'bg-slate-700 hover:bg-slate-800 text-white border-slate-700'
                                : 'bg-slate-200/80 hover:bg-slate-300 text-slate-700 border-slate-300/80'
                            }`}
                          >
                            Atualizar
                          </button>
                        </div>

                        {/* Forma de pagamento */}
                        <div className="sm:col-span-3">
                          <label className="block sm:hidden text-[11px] font-semibold text-slate-500 mb-1">
                            Forma de pagamento
                          </label>
                          <div className="relative">
                            <select
                              value={parc.formaPagamento}
                              onChange={(e) => handleUpdateParcela(idx, 'formaPagamento', e.target.value)}
                              className="w-full appearance-none px-3 py-2 pr-8 text-xs sm:text-sm border border-slate-300 rounded-lg bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer"
                            >
                              {FORMAS_PAGAMENTO.map((fp) => (
                                <option key={fp.id} value={fp.id}>
                                  {fp.nome}
                                </option>
                              ))}
                            </select>
                            <ChevronDown className="w-4 h-4 text-slate-400 pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
                          </div>
                        </div>

                        {/* Identificação da Parcela */}
                        <div className="sm:col-span-2 flex items-center justify-between sm:justify-end">
                          <span className="text-[11px] sm:hidden font-semibold text-slate-500">
                            Parcela
                          </span>
                          <span className="text-xs font-medium text-slate-600 tabular-nums whitespace-nowrap">
                            Parcela {parc.numeroParcela} de {parc.totalParcelas}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {parcelasError && (
                  <div className="mt-3 p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                    <span>{parcelasError}</span>
                  </div>
                )}
              </div>

              {/* LIQUIDAÇÃO PRIMEIRA PARCELA */}
              <div className="pt-2">
                <div className="border-b border-slate-200 pb-1.5 mb-4">
                  <h2 className="text-xs font-bold text-slate-700 tracking-wider uppercase">
                    Liquidação primeira parcela
                  </h2>
                </div>

                {!despesaPaga ? (
                  <button
                    type="button"
                    onClick={() => {
                      setDespesaPaga(true);
                      if (parcelasList[0]?.vencimento) {
                        setDataLiquidacao(parcelasList[0].vencimento);
                      }
                    }}
                    className="px-4 py-2 bg-[#86bc42] hover:bg-[#76ab35] text-white text-xs sm:text-sm font-semibold rounded-lg transition-colors cursor-pointer shadow-2xs"
                  >
                    Liquidar primeira parcela
                  </button>
                ) : (
                  <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-4 animate-in fade-in duration-150">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-emerald-700 inline-flex items-center gap-1.5">
                        <CheckCircle2 className="w-4 h-4" />
                        A 1ª parcela será liquidada imediatamente ao salvar
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setDespesaPaga(false);
                          setMostrarAcrescimos(false);
                          setValorDesconto('0');
                          setValorJuros('0');
                          setValorMulta('0');
                        }}
                        className="text-xs font-semibold text-slate-500 hover:text-rose-600 cursor-pointer"
                      >
                        Cancelar liquidação
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Data de liquidação (1ª parcela)
                        </label>
                        <MaskedDateInput
                          value={dataLiquidacao}
                          onChange={setDataLiquidacao}
                          required
                        />
                      </div>
                    </div>

                    <div>
                      <button
                        type="button"
                        onClick={() => setMostrarAcrescimos((prev) => !prev)}
                        className="text-xs font-semibold text-blue-600 hover:text-blue-800 transition-colors flex items-center gap-1 cursor-pointer"
                      >
                        <ChevronRight
                          className={`w-3.5 h-3.5 transition-transform ${mostrarAcrescimos ? 'rotate-90' : ''}`}
                        />
                        <span>Acréscimos / Descontos</span>
                      </button>

                      {mostrarAcrescimos && (
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-3 pt-3 border-t border-slate-200">
                          <div>
                            <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                              Desconto (R$)
                            </label>
                            <input
                              type="text"
                              value={valorDesconto}
                              onChange={(e) => setValorDesconto(e.target.value)}
                              placeholder="0,00"
                              className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white text-slate-800"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                              Juros (R$)
                            </label>
                            <input
                              type="text"
                              value={valorJuros}
                              onChange={(e) => setValorJuros(e.target.value)}
                              placeholder="0,00"
                              className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white text-slate-800"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                              Multa (R$)
                            </label>
                            <input
                              type="text"
                              value={valorMulta}
                              onChange={(e) => setValorMulta(e.target.value)}
                              placeholder="0,00"
                              className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white text-slate-800"
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* TOTAL DAS PARCELAS */}
              <div className="pt-1 flex flex-wrap items-center gap-3">
                {Math.abs(diferencaParcelas) < 0.005 ? (
                  <div className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-sky-50 border border-sky-200 text-sky-900 text-xs sm:text-sm font-semibold font-mono tabular-nums">
                    <span>Total: R$ {formatMoedaBR(somaParcelas)}</span>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-3 px-4 py-2.5 rounded-lg bg-amber-50 border border-amber-300 text-amber-900 text-xs">
                    <span>
                      Soma das parcelas: <strong className="font-mono tabular-nums">R$ {formatMoedaBR(somaParcelas)}</strong>
                      {' · '}
                      Total esperado: <strong className="font-mono tabular-nums">R$ {formatMoedaBR(targetTotalParcelas)}</strong>
                      {' '}
                      ({diferencaParcelas > 0 ? `+R$ ${formatMoedaBR(diferencaParcelas)}` : `-R$ ${formatMoedaBR(Math.abs(diferencaParcelas))}`})
                    </span>
                    <button
                      type="button"
                      onClick={handleDistributeParcelasEvenly}
                      className="font-semibold text-blue-700 hover:underline cursor-pointer"
                    >
                      Dividir igualmente
                    </button>
                  </div>
                )}

                {valorRetido > 0 && (
                  <span className="text-xs text-slate-500 tabular-nums">
                    Bruto: R$ {formatMoedaBR(valorTotalBruto)} · Retenções: -R$ {formatMoedaBR(valorRetido)}
                  </span>
                )}
              </div>
            </div>
          )}

          {/* ============================================================ */}
          {/* ETAPA 1 (OU MODO DESPESA ÚNICA) */}
          {/* ============================================================ */}
          <div className={installmentMode && installmentStep === 2 ? 'hidden' : 'space-y-6'}>
          {/* TOP SECTION: Condomínio, Conta bancária, Fornecedor, Vencimento, Forma de pagamento, Favorecido */}
          <div className="space-y-4">
            {/* Row 1: Condomínio & Conta bancária */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* Item 1: Permitir alteração de condomínios através do campo 'Condominio' */}
              <div ref={condominioDropdownRef} className="relative">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Condomínio
                </label>
                <div className="relative flex items-center">
                  <button
                    type="button"
                    onClick={() => setIsCondominioDropdownOpen((prev) => !prev)}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setIsCondominioDropdownOpen(true);
                      }
                    }}
                    className="w-full px-3 py-2 pr-10 text-xs sm:text-sm border border-slate-300 rounded-lg bg-white hover:bg-slate-50 text-slate-800 cursor-pointer flex items-center justify-between transition-colors shadow-2xs text-left focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <span className="truncate font-medium">
                      {activeCondominioId && activeCondominioId !== '-1'
                        ? `[ID: ${activeCondominioId}] ${activeCondominioNome}`
                        : 'Selecione o condomínio...'}
                    </span>
                  </button>

                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => setIsCondominioDropdownOpen((prev) => !prev)}
                    className="absolute right-2 text-slate-400 hover:text-blue-600 p-1 rounded-md transition-colors cursor-pointer font-bold tracking-widest"
                    title="Alterar condomínio"
                  >
                    ...
                  </button>
                </div>

                {/* Dropdown de Seleção de Condomínio */}
                {isCondominioDropdownOpen && (
                  <div className="absolute z-50 w-full mt-1 bg-white border border-slate-200 rounded-xl shadow-xl max-h-72 flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-100">
                    <div className="p-2 border-b border-slate-100 bg-slate-50 flex items-center gap-2">
                      <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <input
                        type="text"
                        value={condominioSearch}
                        onChange={(e) => setCondominioSearch(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'ArrowDown') {
                            e.preventDefault();
                            if (filteredCondominios.length > 0) {
                              setCondominioHighlightedIndex((prev) =>
                                (prev + 1) % filteredCondominios.length
                              );
                            }
                          } else if (e.key === 'ArrowUp') {
                            e.preventDefault();
                            if (filteredCondominios.length > 0) {
                              setCondominioHighlightedIndex((prev) =>
                                (prev - 1 + filteredCondominios.length) % filteredCondominios.length
                              );
                            }
                          } else if (e.key === 'Enter') {
                            e.preventDefault();
                            const target = filteredCondominios[condominioHighlightedIndex] || filteredCondominios[0];
                            if (target && onSelectCondominio) {
                              onSelectCondominio(target.id);
                            }
                            setIsCondominioDropdownOpen(false);
                            setCondominioSearch('');
                          } else if (e.key === 'Tab') {
                            if (filteredCondominios.length > 0) {
                              const target = filteredCondominios[condominioHighlightedIndex] || filteredCondominios[0];
                              if (target && onSelectCondominio) {
                                onSelectCondominio(target.id);
                              }
                            }
                            setIsCondominioDropdownOpen(false);
                            setCondominioSearch('');
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            setIsCondominioDropdownOpen(false);
                            setCondominioSearch('');
                          }
                        }}
                        placeholder="Buscar por nome ou ID..."
                        autoFocus
                        className="w-full bg-transparent text-xs text-slate-800 focus:outline-none placeholder:text-slate-400"
                      />
                      {condominioSearch && (
                        <button
                          type="button"
                          tabIndex={-1}
                          onClick={() => setCondominioSearch('')}
                          className="text-slate-400 hover:text-slate-600 p-0.5"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    <div className="overflow-y-auto flex-1 divide-y divide-slate-50">
                      {filteredCondominios.length === 0 ? (
                        <div className="p-4 text-center text-xs text-slate-400">
                          Nenhum condomínio encontrado.
                        </div>
                      ) : (
                        filteredCondominios.map((c, index) => {
                          const isSelected = c.id === activeCondominioId;
                          const isHighlighted = index === condominioHighlightedIndex;
                          return (
                            <button
                              key={c.id}
                              type="button"
                              tabIndex={-1}
                              onClick={() => {
                                if (onSelectCondominio) {
                                  onSelectCondominio(c.id);
                                }
                                setIsCondominioDropdownOpen(false);
                                setCondominioSearch('');
                              }}
                              onMouseEnter={() => setCondominioHighlightedIndex(index)}
                              className={`w-full px-3.5 py-2.5 text-left text-xs flex items-center justify-between transition-colors cursor-pointer ${
                                isSelected
                                  ? 'bg-blue-50 text-blue-900 font-semibold'
                                  : isHighlighted
                                  ? 'bg-blue-50/70 text-blue-900'
                                  : 'hover:bg-slate-50 text-slate-700'
                              }`}
                            >
                              <div className="min-w-0 pr-2">
                                <p className="truncate">
                                  <span className="font-bold text-slate-900">[{c.id}]</span> {c.nome}
                                </p>
                                {c.cnpj && (
                                  <p className="text-[11px] text-slate-400 font-normal">
                                    CNPJ: {c.cnpj}
                                  </p>
                                )}
                              </div>
                              {isSelected && (
                                <Check className="w-4 h-4 text-blue-600 shrink-0" />
                              )}
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Conta Bancária */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-semibold text-slate-700">
                    Conta bancária
                  </label>
                  <button
                    type="button"
                    onClick={() => loadBankAccounts(true)}
                    disabled={loadingContasBancarias}
                    title="Recarregar contas bancárias da API"
                    className="text-[11px] text-blue-600 hover:text-blue-800 disabled:text-slate-400 flex items-center gap-1 transition-colors"
                  >
                    <RefreshCw className={`w-3 h-3 ${loadingContasBancarias ? 'animate-spin' : ''}`} />
                    <span>Recarregar</span>
                  </button>
                </div>
                <div className="relative">
                  <select
                    value={contaBancaria}
                    onChange={(e) => setContaBancaria(e.target.value)}
                    disabled={loadingContasBancarias || contasBancarias.length === 0}
                    className="w-full px-3 py-2 pr-8 text-xs sm:text-sm border border-slate-300 rounded-lg bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 appearance-none cursor-pointer disabled:bg-slate-100 disabled:cursor-not-allowed"
                  >
                    {loadingContasBancarias && (
                      <option value="">Carregando contas bancárias...</option>
                    )}
                    {!loadingContasBancarias && contasBancarias.length === 0 && (
                      <option value="">
                        {errorContasBancarias ? `Erro: ${errorContasBancarias}` : 'Nenhuma conta bancária encontrada'}
                      </option>
                    )}
                    {!loadingContasBancarias && contasBancarias.map((cb) => (
                      <option key={cb.id} value={cb.id}>
                        {cb.descricao} {cb.principal ? '(Principal)' : ''}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-2.5 pointer-events-none" />
                </div>
              </div>
            </div>

            {/* Row 2: Fornecedor (+ Vencimento e Forma de pagamento no modo único) */}
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-start">
              {/* Fornecedor */}
              <div ref={dropdownRef} className={`${installmentMode ? 'sm:col-span-12' : 'sm:col-span-6'} relative`}>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block text-xs font-semibold text-slate-700">
                    Fornecedor <span className="text-rose-500">*</span>
                  </label>
                  {selectedFavorecido?.cpfCnpj && (
                    <span
                      className="text-[11px] font-medium text-blue-700 bg-blue-50 border border-blue-200 px-1.5 py-0.5 rounded truncate max-w-[200px]"
                      title={`Fornecedor vinculado (ID ${selectedFavorecido.id}) — CPF/CNPJ: ${selectedFavorecido.cpfCnpj}`}
                    >
                      {selectedFavorecido.cpfCnpj}
                    </span>
                  )}
                </div>
                <div className="relative flex items-center">
                  <input
                    ref={fornecedorInputRef}
                    type="text"
                    value={fornecedor}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      setFornecedor(nextVal);
                      const detectedDoc = extractCompleteCpfCnpj(nextVal);
                      if (!detectedDoc || detectedDoc.digits !== lastAutoOpenedDocRef.current) {
                        lastAutoOpenedDocRef.current = '';
                      }
                      if (selectedFavorecido && nextVal.trim() !== selectedFavorecido.nome) {
                        setSelectedFavorecido(null);
                      }
                      setIsFavorecidoDropdownOpen(true);
                    }}
                    onFocus={() => {
                      if (skipNextFornecedorFocusDropdownRef.current) {
                        skipNextFornecedorFocusDropdownRef.current = false;
                        return;
                      }
                      setIsFavorecidoDropdownOpen(true);
                    }}
                    onClick={() => setIsFavorecidoDropdownOpen(true)}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowDown' && isFavorecidoDropdownOpen && matchingFavorecidos.length > 0) {
                        e.preventDefault();
                        setHighlightedFavorecidoIndex((prev) => (prev + 1) % matchingFavorecidos.length);
                      } else if (e.key === 'ArrowUp' && isFavorecidoDropdownOpen && matchingFavorecidos.length > 0) {
                        e.preventDefault();
                        setHighlightedFavorecidoIndex((prev) => (prev - 1 + matchingFavorecidos.length) % matchingFavorecidos.length);
                      } else if (e.key === 'Enter' || (e.key === 'Tab' && !e.shiftKey)) {
                        // Ao selecionar um fornecedor com Tab ou Enter, avança para Nº Parcelas (parcelada) ou Vencimento (única)
                        if (isFavorecidoDropdownOpen && matchingFavorecidos.length > 0) {
                          e.preventDefault();
                          e.stopPropagation();
                          const chosen = matchingFavorecidos[highlightedFavorecidoIndex] || matchingFavorecidos[0];
                          if (chosen) handleSelectFavorecido(chosen);
                        } else if (e.key === 'Enter') {
                          e.preventDefault();
                          e.stopPropagation();
                          focusNextAfterFornecedor();
                        }
                      } else if (e.key === 'Escape') {
                        setIsFavorecidoDropdownOpen(false);
                      }
                    }}
                    placeholder="Digite o nome, CPF ou CNPJ do fornecedor..."
                    required
                    className="w-full px-3 py-2 pr-16 text-xs sm:text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 transition-all text-slate-800"
                  />
                  <div className="absolute right-2 flex items-center gap-1">
                    {loadingFornecedores && (
                      <Loader2 className="w-4 h-4 text-blue-500 animate-spin" />
                    )}
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={() => {
                        const detectedDoc = extractCompleteCpfCnpj(fornecedor);
                        if (detectedDoc && !selectedFavorecido && matchingFavorecidos.length === 0) {
                          openFavorecidosModalDirect(true, detectedDoc.formatted);
                        } else {
                          openFavorecidosModalDirect(false, '');
                        }
                      }}
                      className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-slate-100 rounded-md transition-colors cursor-pointer"
                      title="Pesquisar ou cadastrar fornecedor"
                    >
                      <Users className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Favorecidos Auto-suggest list */}
                {isFavorecidoDropdownOpen && (
                  <div className="absolute z-40 w-full mt-1 bg-white border border-slate-200 rounded-xl shadow-xl max-h-60 overflow-y-auto py-1">
                    {matchingFavorecidos.length > 0 ? (
                      matchingFavorecidos.map((fav, index) => {
                        const isHighlighted = index === highlightedFavorecidoIndex;
                        return (
                          <button
                            key={fav.id || fav.cpfCnpj || fav.nome}
                            type="button"
                            onClick={() => handleSelectFavorecido(fav)}
                            onMouseEnter={() => setHighlightedFavorecidoIndex(index)}
                            className={`w-full px-3.5 py-2 text-left transition-colors flex items-center justify-between text-xs border-b border-slate-50 last:border-0 cursor-pointer ${
                              isHighlighted ? 'bg-blue-50 text-blue-900 font-medium' : 'hover:bg-slate-50 text-slate-800'
                            }`}
                          >
                            <div className="min-w-0 pr-2">
                              <p className="font-semibold break-words">{fav.nome}</p>
                              {fav.cpfCnpj && (
                                <p className="text-[11px] text-slate-400">{fav.cpfCnpj}</p>
                              )}
                            </div>
                            {selectedFavorecido?.id === fav.id && (
                              <Check className="w-4 h-4 text-blue-600 shrink-0" />
                            )}
                          </button>
                        );
                      })
                    ) : loadingFornecedores ? (
                      <div className="p-3 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                        <span>Buscando fornecedor na Superlógica...</span>
                      </div>
                    ) : fornecedor.trim().length >= 2 ? (
                      <div className="p-3 text-center text-xs text-slate-500 space-y-2">
                        <p>Nenhum fornecedor encontrado para &quot;{fornecedor}&quot;.</p>
                        <button
                          type="button"
                          onClick={() => {
                            const detectedDoc = extractCompleteCpfCnpj(fornecedor);
                            setIsFavorecidoDropdownOpen(false);
                            openFavorecidosModalDirect(
                              true,
                              detectedDoc ? detectedDoc.formatted : ''
                            );
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>Cadastrar novo fornecedor</span>
                        </button>
                      </div>
                    ) : null}
                  </div>
                )}
              </div>

              {/* Item 2 & 3: Vencimento com MaskedDateInput & TAB navigation (modo único) */}
              {!installmentMode && (
                <div className="sm:col-span-3">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Vencimento <span className="text-rose-500">*</span>
                  </label>
                  <MaskedDateInput
                    ref={vencimentoRef}
                    value={vencimento}
                    onChange={setVencimento}
                    required
                  />
                </div>
              )}

              {/* Item 4: Forma de pagamento (modo único) */}
              {!installmentMode && (
                <div className="sm:col-span-3">
                  <ListSelectButton
                    id="forma-pagamento-select"
                    label="Forma de pagamento"
                    options={FORMAS_PAGAMENTO}
                    value={formaPagamento}
                    enterAdvancesFocus
                    onChange={setFormaPagamento}
                    required
                  />
                </div>
              )}
            </div>

            {/* Row 3: Favorecido (bloqueado por padrão; liberado para pesquisa/cadastro quando "É reembolso" estiver marcado) */}
            <div ref={recebedorDropdownRef} className="relative">
              <div className="flex items-center justify-between gap-2 mb-1">
                <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                  <span>Favorecido</span>
                  {isReembolso ? (
                    <span className="text-[10px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">
                      Reembolso
                    </span>
                  ) : (
                    <HelpCircle className="w-3.5 h-3.5 text-slate-400" />
                  )}
                </label>
                {isReembolso && selectedRecebedor?.cpfCnpj && (
                  <span
                    className="text-[11px] font-medium text-blue-700 bg-blue-50 border border-blue-200 px-1.5 py-0.5 rounded truncate max-w-[200px]"
                    title={`Favorecido vinculado (ID ${selectedRecebedor.id}) — CPF/CNPJ: ${selectedRecebedor.cpfCnpj}`}
                  >
                    {selectedRecebedor.cpfCnpj}
                  </span>
                )}
              </div>
              <div className="relative flex items-center">
                <input
                  ref={favorecidoInputRef}
                  type="text"
                  readOnly={!isReembolso}
                  tabIndex={isReembolso ? 0 : -1}
                  value={favorecidoNome}
                  onChange={(e) => {
                    if (!isReembolso) return;
                    const nextVal = e.target.value;
                    setFavorecidoNome(nextVal);
                    const detectedDoc = extractCompleteCpfCnpj(nextVal);
                    if (!detectedDoc || detectedDoc.digits !== lastAutoOpenedRecebedorDocRef.current) {
                      lastAutoOpenedRecebedorDocRef.current = '';
                    }
                    if (selectedRecebedor && nextVal.trim() !== selectedRecebedor.nome) {
                      setSelectedRecebedor(null);
                    }
                    setIsRecebedorDropdownOpen(true);
                  }}
                  onFocus={() => {
                    if (isReembolso) {
                      setIsRecebedorDropdownOpen(true);
                    }
                  }}
                  onClick={() => {
                    if (isReembolso) {
                      setIsRecebedorDropdownOpen(true);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (!isReembolso) return;
                    if (e.key === 'ArrowDown' && isRecebedorDropdownOpen && matchingRecebedores.length > 0) {
                      e.preventDefault();
                      setHighlightedRecebedorIndex((prev) => (prev + 1) % matchingRecebedores.length);
                    } else if (e.key === 'ArrowUp' && isRecebedorDropdownOpen && matchingRecebedores.length > 0) {
                      e.preventDefault();
                      setHighlightedRecebedorIndex((prev) => (prev - 1 + matchingRecebedores.length) % matchingRecebedores.length);
                    } else if (e.key === 'Enter' || (e.key === 'Tab' && !e.shiftKey)) {
                      if (isRecebedorDropdownOpen && matchingRecebedores.length > 0) {
                        e.preventDefault();
                        e.stopPropagation();
                        const chosen = matchingRecebedores[highlightedRecebedorIndex] || matchingRecebedores[0];
                        if (chosen) handleSelectRecebedor(chosen);
                      } else if (e.key === 'Enter') {
                        e.preventDefault();
                        setIsRecebedorDropdownOpen(false);
                      }
                    } else if (e.key === 'Escape') {
                      setIsRecebedorDropdownOpen(false);
                    }
                  }}
                  placeholder={
                    isReembolso
                      ? 'Digite o nome, CPF ou CNPJ do favorecido do reembolso...'
                      : 'Nome do recebedor/favorecido (preenchido automaticamente)'
                  }
                  className={
                    isReembolso
                      ? 'w-full px-3 py-2 pr-16 text-xs sm:text-sm border border-amber-400 rounded-lg bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 transition-all'
                      : 'w-full px-3 py-2 pr-10 text-xs sm:text-sm border border-slate-300 rounded-lg bg-slate-50/80 text-slate-700 cursor-default select-none focus:outline-none'
                  }
                />
                {isReembolso ? (
                  <div className="absolute right-2 flex items-center gap-1">
                    {loadingRecebedores && (
                      <Loader2 className="w-4 h-4 text-blue-500 animate-spin" />
                    )}
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={() => {
                        const detectedDoc = extractCompleteCpfCnpj(favorecidoNome);
                        if (detectedDoc && !selectedRecebedor && matchingRecebedores.length === 0) {
                          openFavorecidosModalDirect(true, detectedDoc.formatted, 'favorecido');
                        } else {
                          openFavorecidosModalDirect(false, '', 'favorecido');
                        }
                      }}
                      className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-slate-100 rounded-md transition-colors cursor-pointer"
                      title="Pesquisar ou cadastrar favorecido"
                    >
                      <Users className="w-4 h-4" />
                    </button>
                  </div>
                ) : (
                  <div className="absolute right-2 text-slate-400 p-1 pointer-events-none">
                    <UserCheck className="w-4 h-4" />
                  </div>
                )}
              </div>

              {/* Favorecido Auto-suggest list (apenas quando "É reembolso" está marcado) */}
              {isReembolso && isRecebedorDropdownOpen && (
                <div className="absolute z-40 w-full mt-1 bg-white border border-slate-200 rounded-xl shadow-xl max-h-60 overflow-y-auto py-1">
                  {matchingRecebedores.length > 0 ? (
                    matchingRecebedores.map((fav, index) => {
                      const isHighlighted = index === highlightedRecebedorIndex;
                      return (
                        <button
                          key={fav.id || fav.cpfCnpj || fav.nome}
                          type="button"
                          onClick={() => handleSelectRecebedor(fav)}
                          onMouseEnter={() => setHighlightedRecebedorIndex(index)}
                          className={`w-full px-3.5 py-2 text-left transition-colors flex items-center justify-between text-xs border-b border-slate-50 last:border-0 cursor-pointer ${
                            isHighlighted ? 'bg-blue-50 text-blue-900 font-medium' : 'hover:bg-slate-50 text-slate-800'
                          }`}
                        >
                          <div className="min-w-0 pr-2">
                            <p className="font-semibold break-words">{fav.nome}</p>
                            {fav.cpfCnpj && (
                              <p className="text-[11px] text-slate-400">{fav.cpfCnpj}</p>
                            )}
                          </div>
                          {selectedRecebedor?.id === fav.id && (
                            <Check className="w-4 h-4 text-blue-600 shrink-0" />
                          )}
                        </button>
                      );
                    })
                  ) : loadingRecebedores ? (
                    <div className="p-3 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                      <span>Buscando favorecido na Superlógica...</span>
                    </div>
                  ) : favorecidoNome.trim().length >= 2 ? (
                    <div className="p-3 text-center text-xs text-slate-500 space-y-2">
                      <p>Nenhum favorecido encontrado para &quot;{favorecidoNome}&quot;.</p>
                      <button
                        type="button"
                        onClick={() => {
                          const detectedDoc = extractCompleteCpfCnpj(favorecidoNome);
                          setIsRecebedorDropdownOpen(false);
                          openFavorecidosModalDirect(
                            true,
                            detectedDoc ? detectedDoc.formatted : '',
                            'favorecido'
                          );
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Cadastrar novo favorecido</span>
                      </button>
                    </div>
                  ) : null}
                </div>
              )}
            </div>

            {/* Row 4 (Apenas Despesa Parcelada): Nº Parcelas, Parcela inicial, Vencimento 1ª parcela, Forma de pagamento */}
            {installmentMode && (
              <div className="grid grid-cols-2 sm:grid-cols-12 gap-3 sm:gap-4 items-end pt-1">
                <div className="col-span-1 sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Nº Parcelas <span className="text-rose-500">*</span>
                  </label>
                  <input
                    ref={numParcelasInputRef}
                    type="number"
                    min={2}
                    max={120}
                    value={numParcelas}
                    onChange={(e) => setNumParcelas(e.target.value)}
                    placeholder="Ex: 5"
                    className="w-full px-3 py-2 text-xs sm:text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800 font-semibold tabular-nums"
                  />
                </div>

                <div className="col-span-1 sm:col-span-2">
                  <div className="flex items-center gap-1 mb-1">
                    <label className="text-xs font-semibold text-slate-700 truncate">
                      Parcela inicial
                    </label>
                    <span title="Se o parcelamento já está em andamento, informe o número da 1ª parcela a lançar (padrão: 1).">
                      <HelpCircle className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    </span>
                  </div>
                  <input
                    type="number"
                    min={1}
                    max={120}
                    value={parcelaInicial}
                    onChange={(e) => setParcelaInicial(e.target.value)}
                    placeholder="1"
                    className="w-full px-3 py-2 text-xs sm:text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800 tabular-nums"
                  />
                </div>

                <div className="col-span-2 sm:col-span-4">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Vencimento 1ª parcela <span className="text-rose-500">*</span>
                  </label>
                  <MaskedDateInput
                    ref={vencimentoRef}
                    value={vencimento}
                    onChange={setVencimento}
                    required
                  />
                </div>

                <div className="col-span-2 sm:col-span-4">
                  <ListSelectButton
                    id="forma-pagamento-parcelada-select"
                    label="Forma de pagamento"
                    options={FORMAS_PAGAMENTO}
                    value={formaPagamento}
                    enterAdvancesFocus
                    onChange={setFormaPagamento}
                    required
                  />
                </div>
              </div>
            )}
          </div>

          {/* ============================================================ */}
          {/* SECTION: DOCUMENTO */}
          {/* ============================================================ */}
          <div className="pt-2">
            <div className="border-b border-slate-200 pb-1 mb-4">
              <h2 className="text-xs font-bold text-slate-700 tracking-wider uppercase">
                Documento
              </h2>
            </div>

            <div className={`grid grid-cols-1 ${installmentMode ? 'sm:grid-cols-4' : 'sm:grid-cols-3'} gap-3 sm:gap-4 items-end`}>
              {/* Item 2 & 4: Data do documento com MaskedDateInput */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Data do documento
                </label>
                <MaskedDateInput
                  ref={dataDocRef}
                  value={dataDocumento}
                  onChange={setDataDocumento}
                />
              </div>

              {/* Tipo */}
              <div>
                <div className="flex items-center gap-1 mb-1">
                  <label className="text-xs font-semibold text-slate-700">Tipo</label>
                  <HelpCircle className="w-3.5 h-3.5 text-slate-400" />
                </div>
                <ListSelectButton
                  id="tipo-doc-select"
                  options={TIPOS_DOCUMENTO}
                  value={tipoDocumento}
                  onChange={setTipoDocumento}
                  enterAdvancesFocus
                  required
                />
              </div>

              {/* Número documento */}
              <div>
                <div className="flex items-center gap-1 mb-1">
                  <label className="text-xs font-semibold text-slate-700 truncate">
                    Número documento
                  </label>
                  <HelpCircle className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                </div>
                <input
                  ref={numDocInputRef}
                  type="text"
                  value={numeroDocumento}
                  onChange={(e) => setNumeroDocumento(e.target.value)}
                  placeholder="Ex: 1042"
                  className="w-full px-3 py-2 text-xs sm:text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800"
                />
              </div>

              {/* Série da nota (Despesa Parcelada) */}
              {installmentMode && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Série da nota
                  </label>
                  <input
                    type="text"
                    value={serieNota}
                    onChange={(e) => setSerieNota(e.target.value)}
                    placeholder="Série"
                    className="w-full px-3 py-2 text-xs sm:text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800"
                  />
                </div>
              )}

            </div>

            {/* Item 6: Sistema de conferência de duplicidade de nº de nota fiscal (Imagens 5 & 6) */}
            {hasDuplicidade && (
              <div className="mt-3 p-3 bg-rose-50 border border-rose-200 rounded-lg flex items-center justify-between gap-3 text-xs text-rose-900 animate-in fade-in duration-150">
                <div className="flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                  <span>
                    Documento Nº <strong>{numeroDocumento}</strong> deste fornecedor já está cadastrado.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (matchingDespesasDuplicadas.length === 1) {
                      setViewingDuplicateDespesa(matchingDespesasDuplicadas[0]);
                    } else {
                      setIsDespesasSemelhantesOpen(true);
                    }
                  }}
                  className="text-rose-700 hover:text-rose-900 underline font-bold cursor-pointer shrink-0"
                >
                  Clique aqui para visualizar este lançamento.
                </button>
              </div>
            )}
          </div>

          {/* ============================================================ */}
          {/* SECTION: APROPRIAÇÕES */}
          {/* ============================================================ */}
          <div className="pt-2">
            <div className="border-b border-slate-200 pb-1 mb-4 flex items-center justify-between gap-2">
              <h2 className="text-xs font-bold text-slate-700 tracking-wider uppercase">
                Apropriações
              </h2>
              {installmentMode && (
                <span className="text-[11px] text-slate-500">
                  Informe o valor total a ser dividido entre as parcelas
                </span>
              )}
            </div>

            <div className="hidden sm:grid sm:grid-cols-12 gap-2 sm:gap-2.5 mb-1.5 px-0.5 text-[11px] font-semibold text-slate-500">
              <div className="sm:col-span-4">Conta (categoria)</div>
              <div className="sm:col-span-3">Complemento</div>
              <div className="sm:col-span-2">Valor</div>
              <div className="sm:col-span-2">Grupo de Saldo</div>
              <div className="sm:col-span-1" />
            </div>

            <div className="space-y-3">
              {apropriacoes.map((row) => {
                const gsColorClass =
                  row.idGrupoSaldo === '3'
                    ? 'border-indigo-300 bg-indigo-50/70 text-indigo-800 focus:ring-indigo-500'
                    : row.idGrupoSaldo === '2'
                      ? 'border-amber-300 bg-amber-50/70 text-amber-800 focus:ring-amber-500'
                      : 'border-slate-300 bg-white text-slate-800 focus:ring-blue-500';

                return (
                  <div
                    key={row.id}
                    className="grid grid-cols-1 sm:grid-cols-12 gap-2 sm:gap-2.5 items-center"
                  >
                    <div className="sm:col-span-4">
                      <label className="block sm:hidden text-[11px] font-semibold text-slate-500 mb-1">
                        Conta (categoria)
                      </label>
                      <AccountCombobox
                        contas={contas}
                        value={row.contaId}
                        onChange={(val) => handleUpdateApropriacao(row.id, 'contaId', val)}
                        placeholder="Pesquise pelo nome ou número da conta..."
                        suggestedAccountItems={suggestedAccountsForSupplier}
                        suggestionsLoading={hasSelectedSupplier && isComplementoSyncing}
                      />
                    </div>

                    <div className="sm:col-span-3">
                      <label className="block sm:hidden text-[11px] font-semibold text-slate-500 mb-1">
                        Complemento
                      </label>
                      <ComplementoInput
                        value={row.complemento}
                        onChange={(val) => handleUpdateApropriacao(row.id, 'complemento', val)}
                        suggestions={
                          row.contaId
                            ? complementoSuggestionsByAccount.get(row.contaId.trim()) || []
                            : []
                        }
                        loading={Boolean(row.contaId?.trim()) && isComplementoSyncing}
                        placeholder="Complemento"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <label className="block sm:hidden text-[11px] font-semibold text-slate-500 mb-1">
                        Valor
                      </label>
                      <input
                        type="text"
                        value={row.valor}
                        onChange={(e) => handleUpdateApropriacao(row.id, 'valor', e.target.value)}
                        onBlur={() => {
                          const formatted = formatMoneyOnBlur(row.valor);
                          if (formatted !== row.valor) {
                            handleUpdateApropriacao(row.id, 'valor', formatted);
                          }
                        }}
                        placeholder="0,00"
                        className="w-full px-3 py-2 text-xs sm:text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800 font-semibold"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <label className="block sm:hidden text-[11px] font-semibold text-slate-500 mb-1">
                        Grupo de Saldo
                      </label>
                      <div className="relative">
                        <select
                          value={row.idGrupoSaldo || '1'}
                          onChange={(e) => handleUpdateApropriacao(row.id, 'idGrupoSaldo', e.target.value)}
                          title="Classificação do grupo de saldo (Ordinário, Extraordinário ou Fundo de Reserva)"
                          className={`w-full appearance-none pl-2.5 pr-7 py-2 text-xs font-semibold border rounded-lg focus:outline-none focus:ring-2 cursor-pointer transition-colors ${gsColorClass}`}
                        >
                          {GRUPOS_SALDO.map((gs) => (
                            <option key={gs.id} value={gs.id}>
                              {gs.label}
                            </option>
                          ))}
                        </select>
                        <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
                      </div>
                    </div>

                    <div className="sm:col-span-1 flex items-center justify-end">
                      {apropriacoes.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveApropriacao(row.id)}
                          className="p-2 text-slate-400 hover:text-rose-600 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer"
                          title="Remover linha"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="mt-3">
              <button
                type="button"
                onClick={handleAddApropriacao}
                className="text-xs font-semibold text-blue-600 hover:text-blue-800 transition-colors flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Mais um</span>
              </button>
            </div>
          </div>

          {/* ============================================================ */}
          {/* SECTION: AGENDAMENTO E PAGAMENTO (somente no modo despesa única) */}
          {/* ============================================================ */}
          {!installmentMode && (
          <div className="pt-2">
            <div className="border-b border-slate-200 pb-1 mb-4">
              <h2 className="text-xs font-bold text-slate-700 tracking-wider uppercase">
                Agendamento e Pagamento
              </h2>
            </div>

            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id="despesa-paga-checkbox"
                  checked={despesaPaga}
                  onChange={(e) => setDespesaPaga(e.target.checked)}
                  className="w-4 h-4 text-blue-600 rounded border-slate-300 focus:ring-blue-500 cursor-pointer"
                />
                <label
                  htmlFor="despesa-paga-checkbox"
                  className="text-xs font-semibold text-slate-700 cursor-pointer select-none"
                >
                  Esta despesa já foi paga
                </label>
              </div>

              {despesaPaga && (
                <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-4 animate-in fade-in duration-150">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Data de liquidação
                      </label>
                      <MaskedDateInput
                        value={dataLiquidacao}
                        onChange={setDataLiquidacao}
                        required
                      />
                    </div>
                  </div>

                  <div>
                    <button
                      type="button"
                      onClick={() => setMostrarAcrescimos((prev) => !prev)}
                      className="text-xs font-semibold text-blue-600 hover:text-blue-800 transition-colors flex items-center gap-1 cursor-pointer"
                    >
                      <ChevronRight
                        className={`w-3.5 h-3.5 transition-transform ${mostrarAcrescimos ? 'rotate-90' : ''}`}
                      />
                      <span>Acréscimos / Descontos</span>
                    </button>

                    {mostrarAcrescimos && (
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-3 pt-3 border-t border-slate-200">
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                            Desconto (R$)
                          </label>
                          <input
                            type="text"
                            value={valorDesconto}
                            onChange={(e) => setValorDesconto(e.target.value)}
                            placeholder="0,00"
                            className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white text-slate-800"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                            Juros (R$)
                          </label>
                          <input
                            type="text"
                            value={valorJuros}
                            onChange={(e) => setValorJuros(e.target.value)}
                            placeholder="0,00"
                            className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white text-slate-800"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                            Multa (R$)
                          </label>
                          <input
                            type="text"
                            value={valorMulta}
                            onChange={(e) => setValorMulta(e.target.value)}
                            placeholder="0,00"
                            className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white text-slate-800"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
          )}

          {/* ============================================================ */}
          {/* ACCORDION: RETENÇÕES */}
          {/* ============================================================ */}
          <div className="border border-slate-200 rounded-lg overflow-hidden">
            <button
              type="button"
              onClick={handleToggleRetencoes}
              className="w-full px-4 py-3 bg-slate-50/80 hover:bg-slate-100 flex items-center justify-between text-left text-xs font-bold text-slate-700 uppercase tracking-wider cursor-pointer"
            >
              <div className="flex items-center gap-2">
                {openRetencoes ? (
                  <ChevronDown className="w-4 h-4 text-slate-500" />
                ) : (
                  <ChevronRight className="w-4 h-4 text-slate-500" />
                )}
                <span>Retenções de Impostos</span>
              </div>
              {retencoes.length > 0 && (
                <span className="text-xs font-semibold text-blue-600 bg-blue-50 px-2 py-0.5 rounded-full">
                  {retencoes.length} {retencoes.length === 1 ? 'item' : 'itens'} (R$ {formatMoedaBR(totalRetencoes)})
                </span>
              )}
            </button>

            {openRetencoes && (
              <div className="p-4 space-y-4 bg-white border-t border-slate-200">
                {retencoes.length === 0 ? (
                  <p className="text-xs text-slate-500 italic">
                    Nenhuma retenção adicionada. Clique abaixo para incluir impostos (ISS, INSS, IRRF, PIS/COFINS/CSLL).
                  </p>
                ) : (
                  <div className="space-y-3">
                    {retencoes.map((ret) => {
                      const isPccRow = isImpostoPcc(ret.imposto, impostosList);
                      return (
                        <div
                          key={ret.id}
                          className="grid grid-cols-1 sm:grid-cols-12 gap-2 sm:gap-3 p-3 bg-slate-50/70 border border-slate-200 rounded-lg items-center"
                        >
                          <div className="sm:col-span-3">
                            <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                              Imposto
                            </label>
                            <select
                              value={ret.imposto}
                              onChange={(e) => {
                                const newImpId = e.target.value;
                                const newVenc = calcularVencimentoEncargo(
                                  newImpId,
                                  dataDocumento,
                                  vencimento,
                                  impostosList
                                );
                                const hadPcc = retencoes.some((r) => isImpostoPcc(r.imposto, impostosList));
                                const nextRetencoes = retencoes.map((r) =>
                                  r.id === ret.id
                                    ? { ...r, imposto: newImpId, vencimento: newVenc }
                                    : r
                                );
                                const stillHasPcc = nextRetencoes.some((r) =>
                                  isImpostoPcc(r.imposto, impostosList)
                                );
                                setRetencoes(nextRetencoes);
                                if (
                                  hadPcc &&
                                  !stillHasPcc &&
                                  naturezaRendimento === NATUREZA_RENDIMENTO_PCC_PADRAO
                                ) {
                                  setNaturezaRendimento('');
                                }
                                applyTributacaoHintsForImposto(newImpId);
                              }}
                              className="w-full text-xs border border-slate-300 rounded px-2 py-1.5 bg-white text-slate-800"
                            >
                              {impostosList.map((imp) => (
                                <option key={imp.id} value={imp.id}>
                                  {formatImpostoLabel(imp)}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div className="sm:col-span-3">
                            <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                              Vencimento
                            </label>
                            <MaskedDateInput
                              value={ret.vencimento}
                              onChange={(v) => {
                                setRetencoes((prev) =>
                                  prev.map((r) => (r.id === ret.id ? { ...r, vencimento: v } : r))
                                );
                              }}
                            />
                          </div>

                          <div className="sm:col-span-4">
                            <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                              Valor (R$)
                            </label>
                            <div className="flex items-center gap-1.5">
                              <input
                                type="text"
                                value={ret.valor}
                                onChange={(e) => {
                                  const v = e.target.value;
                                  setRetencoes((prev) =>
                                    prev.map((r) => (r.id === ret.id ? { ...r, valor: v } : r))
                                  );
                                }}
                                placeholder="0,00"
                                className="min-w-0 flex-1 text-xs border border-slate-300 rounded px-2 py-1.5 bg-white text-slate-800 font-semibold"
                              />
                              {isPccRow && (
                                <button
                                  type="button"
                                  onClick={() => handleCalcularPcc(ret.id)}
                                  disabled={valorTotalBruto <= 0}
                                  title={
                                    valorTotalBruto > 0
                                      ? `Calcular 4,65% sobre o valor bruto (R$ ${formatMoedaBR(valorTotalBruto)})`
                                      : 'Informe o valor bruto nas apropriações para calcular 4,65%'
                                  }
                                  className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                                >
                                  <Calculator className="w-3.5 h-3.5" />
                                  <span>Calcular</span>
                                </button>
                              )}
                            </div>
                          </div>

                          <div className="sm:col-span-2 flex items-center justify-between gap-2 sm:pt-4">
                            <label className="flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={ret.reter}
                                onChange={(e) => {
                                  const checked = e.target.checked;
                                  setRetencoes((prev) =>
                                    prev.map((r) => (r.id === ret.id ? { ...r, reter: checked } : r))
                                  );
                                }}
                                className="w-3.5 h-3.5 text-blue-600 rounded border-slate-300"
                              />
                              <span>Reter</span>
                            </label>

                            <button
                              type="button"
                              onClick={() => handleRemoveRetencao(ret.id)}
                              className="p-1 text-slate-400 hover:text-rose-600 rounded hover:bg-slate-100 transition-colors cursor-pointer"
                              title="Remover retenção"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                <button
                  type="button"
                  onClick={handleAddRetencao}
                  className="text-xs font-semibold text-blue-600 hover:text-blue-800 transition-colors flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Mais um</span>
                </button>
              </div>
            )}
          </div>

          {/* ============================================================ */}
          {/* ACCORDION: TRIBUTAÇÃO (Item 5: Dados oficiais EFD-Reinf / API Superlógica) */}
          {/* ============================================================ */}
          <div
            className={`border rounded-lg overflow-hidden transition-colors ${
              isServicoPrestadoMissingForInss || isNaturezaMissing
                ? 'border-rose-400'
                : 'border-slate-200'
            }`}
          >
            <button
              type="button"
              onClick={() => setOpenTributacao((prev) => !prev)}
              className="w-full px-4 py-3 bg-slate-50/80 hover:bg-slate-100 flex items-center justify-between text-left text-xs font-bold text-slate-700 uppercase tracking-wider cursor-pointer"
            >
              <div className="flex items-center gap-2">
                {openTributacao ? (
                  <ChevronDown className="w-4 h-4 text-slate-500" />
                ) : (
                  <ChevronRight className="w-4 h-4 text-slate-500" />
                )}
                <span>Tributação</span>
              </div>
              <div className="flex items-center gap-1.5">
                {isServicoPrestadoMissingForInss && (
                  <span className="text-[11px] font-semibold text-rose-700 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded-md normal-case">
                    Serviço pendente (INSS)
                  </span>
                )}
                {isNaturezaMissing && (
                  <span className="text-[11px] font-semibold text-rose-700 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded-md normal-case">
                    Natureza não informada
                  </span>
                )}
                {!isServicoPrestadoMissingForInss &&
                  !isNaturezaMissing &&
                  (classificacaoTributaria || servicoPrestado || naturezaRendimento) && (
                    <span className="text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md normal-case">
                      Preenchido
                    </span>
                  )}
              </div>
            </button>

            {openTributacao && (
              <div className="p-4 space-y-4 bg-white border-t border-slate-200">
                {/* 1. Classificação tributária */}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Classificação tributária
                  </label>
                  <div className="relative">
                    <select
                      value={classificacaoTributaria}
                      onChange={(e) => setClassificacaoTributaria(e.target.value)}
                      className="w-full px-3 py-2 pr-8 text-xs sm:text-sm border border-slate-300 rounded-lg bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 appearance-none cursor-pointer"
                    >
                      <option value="">Selecione a classificação tributária...</option>
                      {CLASSIFICACOES_TRIBUTARIAS.map((opt) => (
                        <option key={opt.codigo} value={opt.codigo}>
                          {opt.labelCompleto}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-2.5 pointer-events-none" />
                  </div>
                </div>

                {/* 2. Classificação do serviço prestado */}
                <div>
                  <label className="flex items-center justify-between text-xs font-semibold text-slate-700 mb-1">
                    <span>Classificação do serviço prestado</span>
                    {isServicoPrestadoMissingForInss && (
                      <span className="text-[11px] font-semibold text-rose-600">
                        Obrigatório para INSS
                      </span>
                    )}
                  </label>
                  <div className="relative">
                    <select
                      value={servicoPrestado}
                      onChange={(e) => setServicoPrestado(e.target.value)}
                      className={`w-full px-3 py-2 pr-8 text-xs sm:text-sm border rounded-lg text-slate-800 focus:outline-none focus:ring-2 appearance-none cursor-pointer transition-colors ${
                        isServicoPrestadoMissingForInss
                          ? 'border-rose-500 ring-1 ring-rose-500/30 bg-rose-50/40 focus:ring-rose-500'
                          : 'border-slate-300 bg-white focus:ring-blue-500'
                      }`}
                    >
                      <option value="">Selecione o serviço prestado...</option>
                      {SERVICOS_PRESTADOS.map((opt) => (
                        <option key={opt.codigo} value={opt.codigo}>
                          {opt.labelCompleto}
                        </option>
                      ))}
                    </select>
                    <ChevronDown
                      className={`w-4 h-4 absolute right-3 top-2.5 pointer-events-none ${
                        isServicoPrestadoMissingForInss ? 'text-rose-500' : 'text-slate-400'
                      }`}
                    />
                  </div>
                  {isServicoPrestadoMissingForInss && (
                    <p className="mt-1 text-[11px] font-medium text-rose-600 flex items-center gap-1">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>Há retenção de INSS neste lançamento: informe a classificação do serviço prestado.</span>
                    </p>
                  )}
                </div>

                {/* 3. Natureza de rendimento */}
                <div>
                  <label className="flex items-center justify-between text-xs font-semibold text-slate-700 mb-1">
                    <span>Natureza de rendimento</span>
                    {isNaturezaMissing && (
                      <span className="text-[11px] font-semibold text-rose-600">
                        Não selecionado
                      </span>
                    )}
                  </label>
                  <div className="relative">
                    <select
                      value={naturezaRendimento}
                      onChange={(e) => setNaturezaRendimento(e.target.value)}
                      className={`w-full px-3 py-2 pr-8 text-xs sm:text-sm border rounded-lg text-slate-800 focus:outline-none focus:ring-2 appearance-none cursor-pointer transition-colors ${
                        isNaturezaMissing
                          ? 'border-rose-500 ring-1 ring-rose-500/30 bg-rose-50/40 focus:ring-rose-500'
                          : 'border-slate-300 bg-white focus:ring-blue-500'
                      }`}
                    >
                      <option value="">Selecione a natureza de rendimento...</option>
                      {NATUREZAS_RENDIMENTO.map((opt) => (
                        <option key={opt.codigo} value={opt.codigo}>
                          {opt.labelCompleto}
                        </option>
                      ))}
                    </select>
                    <ChevronDown
                      className={`w-4 h-4 absolute right-3 top-2.5 pointer-events-none ${
                        isNaturezaMissing ? 'text-rose-500' : 'text-slate-400'
                      }`}
                    />
                  </div>
                  {isNaturezaMissing && (
                    <p className="mt-1 text-[11px] font-medium text-rose-600 flex items-center gap-1">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>Atenção: selecione a natureza de rendimento para a EFD-Reinf.</span>
                    </p>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* ============================================================ */}
          {/* ACCORDION: CONSUMO (Layout Oficial Superlógica) */}
          {/* ============================================================ */}
          <div className="border border-slate-200 rounded-lg overflow-hidden">
            <button
              type="button"
              onClick={() => setOpenConsumo((prev) => !prev)}
              className="w-full px-4 py-3 bg-slate-50/80 hover:bg-slate-100 flex items-center justify-between text-left text-xs font-bold text-slate-700 uppercase tracking-wider cursor-pointer"
            >
              <div className="flex items-center gap-2">
                {openConsumo ? (
                  <ChevronDown className="w-4 h-4 text-slate-500" />
                ) : (
                  <ChevronRight className="w-4 h-4 text-slate-500" />
                )}
                <span>Consumo</span>
              </div>
              {(consumoMatricula || diasConsumo || totalConsumo || codigoInstalacao) && (
                <span className="text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full">
                  Preenchido
                </span>
              )}
            </button>

            {openConsumo && (
              <div className="p-4 space-y-4 bg-white border-t border-slate-200">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* Consumo matrícula */}
                  <div>
                    <label className="flex items-center gap-1 text-xs font-semibold text-slate-700 mb-1">
                      <span>Consumo matrícula</span>
                      <HelpCircle className="w-3.5 h-3.5 text-slate-400" />
                    </label>
                    <ConsumoMatriculaInput
                      value={consumoMatricula}
                      onChange={setConsumoMatricula}
                      suggestions={suggestedMatriculas}
                      placeholder="Ex: 12345678"
                    />
                  </div>

                  {/* Unidade de consumo */}
                  <div>
                    <label className="flex items-center gap-1 text-xs font-semibold text-slate-700 mb-1">
                      <span>Unidade de consumo</span>
                      <HelpCircle className="w-3.5 h-3.5 text-slate-400" />
                    </label>
                    <div className="relative">
                      <select
                        value={unidadeConsumo}
                        onChange={(e) => setUnidadeConsumo(e.target.value)}
                        className="w-full px-3 py-2 pr-8 text-xs sm:text-sm border border-slate-300 rounded-lg bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 appearance-none cursor-pointer"
                      >
                        <option value="M³">M³</option>
                        <option value="Kw/H">Kw/H</option>
                        <option value="Min">Min</option>
                      </select>
                      <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-2.5 pointer-events-none" />
                    </div>
                  </div>

                  {/* Dias de consumo */}
                  <div>
                    <label className="flex items-center gap-1 text-xs font-semibold text-slate-700 mb-1">
                      <span>Dias de consumo</span>
                      <HelpCircle className="w-3.5 h-3.5 text-slate-400" />
                    </label>
                    <input
                      type="text"
                      value={diasConsumo}
                      onChange={(e) => setDiasConsumo(e.target.value)}
                      onMouseDown={handleSelectAllOnMouseDown}
                      onMouseUp={handleSelectAllOnMouseUp}
                      onFocus={handleSelectAllOnFocus}
                      className="w-full px-3 py-2 text-xs sm:text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800"
                    />
                  </div>

                  {/* Total de consumo */}
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Total de consumo
                    </label>
                    <input
                      type="text"
                      value={totalConsumo}
                      onChange={(e) => setTotalConsumo(e.target.value)}
                      onMouseDown={handleSelectAllOnMouseDown}
                      onMouseUp={handleSelectAllOnMouseUp}
                      onFocus={handleSelectAllOnFocus}
                      className="w-full px-3 py-2 text-xs sm:text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800"
                    />
                  </div>

                  {/* Código da instalação */}
                  <div className="sm:col-span-1">
                    <label className="flex items-center gap-1 text-xs font-semibold text-slate-700 mb-1">
                      <span>Código da instalação</span>
                      <HelpCircle className="w-3.5 h-3.5 text-slate-400" />
                    </label>
                    <input
                      type="text"
                      value={codigoInstalacao}
                      onChange={(e) => setCodigoInstalacao(e.target.value)}
                      onMouseDown={handleSelectAllOnMouseDown}
                      onMouseUp={handleSelectAllOnMouseUp}
                      onFocus={handleSelectAllOnFocus}
                      className="w-full px-3 py-2 text-xs sm:text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* ============================================================ */}
          {/* ACCORDION: OUTROS */}
          {/* ============================================================ */}
          <div className="border border-slate-200 rounded-lg overflow-hidden">
            <button
              type="button"
              onClick={() => setOpenOutros((prev) => !prev)}
              className="w-full px-4 py-3 bg-slate-50/80 hover:bg-slate-100 flex items-center justify-between text-left text-xs font-bold text-slate-700 uppercase tracking-wider cursor-pointer"
            >
              <div className="flex items-center gap-2">
                {openOutros ? (
                  <ChevronDown className="w-4 h-4 text-slate-500" />
                ) : (
                  <ChevronRight className="w-4 h-4 text-slate-500" />
                )}
                <span>Outros</span>
              </div>
            </button>

            {openOutros && (
              <div className="p-4 space-y-4 bg-white border-t border-slate-200">
                {/* Despesa recorrente */}
                <div className="max-w-md">
                  <div className="flex items-center gap-1 mb-1">
                    <label className="text-xs font-semibold text-slate-700">
                      Despesa recorrente
                    </label>
                    <HelpCircle className="w-3.5 h-3.5 text-slate-400" />
                  </div>
                  <select
                    value={tipoRecorrencia}
                    onChange={(e) => setTipoRecorrencia(e.target.value as TipoRecorrencia)}
                    className="w-full px-3 py-2 text-xs sm:text-sm border border-slate-300 rounded-lg bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer"
                  >
                    <option value="extraordinaria">Não Recorrente</option>
                    <option value="recorrente_fixa">Recorrente com valor fixo</option>
                    <option value="recorrente_variavel">Recorrente com valor variável</option>
                    <option value="avulsa">Automática</option>
                  </select>
                </div>

                {/* Observações internas */}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Observações internas
                  </label>
                  <textarea
                    value={observacoesInternas}
                    onChange={(e) => setObservacoesInternas(e.target.value)}
                    placeholder="Observações que não saem no balancete ou extrato..."
                    rows={2}
                    className="w-full px-3 py-2 text-xs sm:text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800 resize-none"
                  />
                </div>

                {/*
                  DESATIVADO ATÉ SEGUNDA ORDEM:
                  Botão "Selecionar arquivos" (anexos) ocultado intencionalmente a pedido do usuário.
                  O estado `attachedFiles` e o handler `handleFileAttachment` permanecem preservados no código
                  para reativação futura quando solicitado — NÃO reincluir este botão sem pedido explícito.
                */}
              </div>
            )}
          </div>
          </div>

          {/* ============================================================ */}
          {/* TOTAL FINAL & SUBMIT (Page Mode) */}
          {/* ============================================================ */}
          {!modalMode && (
            <div className="pt-4 border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-4">
              <div className="text-left w-full sm:w-auto">
                <span className="text-xs text-slate-500 block">
                  Valor líquido da despesa
                </span>
                <span className="text-xl sm:text-2xl font-bold text-slate-900 font-mono tabular-nums">
                  R$ {formatMoedaBR(valorLiquidoDespesa)}
                </span>
                {valorRetido > 0 && (
                  <span className="text-xs text-slate-500 block tabular-nums">
                    (R$ {formatMoedaBR(valorTotalBruto)} total - R$ {formatMoedaBR(valorRetido)} retidos)
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3 w-full sm:w-auto justify-end">
                {onNavigateToList && (
                  <button
                    type="button"
                    onClick={onNavigateToList}
                    className="px-4 py-2 text-xs font-semibold text-slate-600 hover:text-slate-800 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
                  >
                    Ver listagem
                  </button>
                )}

                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer select-none px-2 py-1.5 rounded-lg hover:bg-slate-100 transition-colors">
                  <span>É reembolso:</span>
                  <input
                    type="checkbox"
                    checked={isReembolso}
                    onChange={(e) => handleToggleReembolso(e.target.checked)}
                    className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                  />
                </label>

                <button
                  type="submit"
                  disabled={submitting || checkingSimilarRecurrent}
                  className="px-6 py-2.5 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white rounded-lg text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 shadow-sm transition-all cursor-pointer disabled:cursor-not-allowed"
                >
                  {submitting || checkingSimilarRecurrent ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>{checkingSimilarRecurrent ? 'Verificando...' : 'Salvando...'}</span>
                    </>
                  ) : (
                    <>
                      <Send className="w-4 h-4" />
                      <span>Salvar</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </form>
      </div>

      {/* Modal Sticky Footer (Superlógica-style: "Após salvar cadastrar outro" + Valor líquido + Próximo/Anterior/Salvar/Fechar) */}
      {modalMode && (
        <div className="px-5 sm:px-6 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={cadastrarOutroAposSalvar}
                onChange={(e) => setCadastrarOutroAposSalvar(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
              />
              <span>Após salvar cadastrar outro</span>
            </label>

            {(!installmentMode || installmentStep === 1) && (
              <>
                <span className="hidden sm:inline text-slate-300" aria-hidden="true">|</span>

                <div className="flex items-baseline gap-1.5 text-xs">
                  <span className="text-slate-500">Valor líquido:</span>
                  <span className="text-sm font-bold text-slate-900 font-mono tabular-nums">
                    R$ {formatMoedaBR(valorLiquidoDespesa)}
                  </span>
                  {valorRetido > 0 && (
                    <span className="text-[11px] text-slate-500 tabular-nums">
                      (-R$ {formatMoedaBR(valorRetido)} ret.)
                    </span>
                  )}
                </div>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 shrink-0">
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer select-none px-2 py-1.5 rounded-lg hover:bg-slate-200/60 transition-colors whitespace-nowrap">
              <span>É reembolso:</span>
              <input
                type="checkbox"
                checked={isReembolso}
                onChange={(e) => handleToggleReembolso(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
              />
            </label>

            {installmentMode && installmentStep === 1 ? (
              <button
                type="button"
                onClick={handleGoToParcelasStep}
                className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5 shadow-xs transition-colors cursor-pointer whitespace-nowrap"
              >
                <span>Próximo &gt;&gt;</span>
              </button>
            ) : (
              <>
                {installmentMode && installmentStep === 2 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSubmitResult(null);
                      setParcelasError(null);
                      setInstallmentStep(1);
                    }}
                    disabled={submitting}
                    className="px-4 py-2 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-lg text-xs sm:text-sm font-semibold transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    &lt;&lt; Anterior
                  </button>
                )}

                <button
                  type="submit"
                  form={formElementId}
                  disabled={
                    submitting ||
                    checkingSimilarRecurrent ||
                    (installmentMode && Math.abs(diferencaParcelas) >= 0.005)
                  }
                  className={`px-5 py-2 text-white rounded-lg text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-xs transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap ${
                    installmentMode
                      ? 'bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-300'
                      : 'bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400'
                  }`}
                >
                  {submitting || checkingSimilarRecurrent ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>{checkingSimilarRecurrent ? 'Verificando...' : 'Salvando...'}</span>
                    </>
                  ) : (
                    <span>Salvar</span>
                  )}
                </button>
              </>
            )}

            {onCloseModal && (
              <button
                type="button"
                onClick={onCloseModal}
                disabled={submitting || checkingSimilarRecurrent}
                className="px-4 py-2 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-lg text-xs sm:text-sm font-medium transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                Fechar
              </button>
            )}
          </div>
        </div>
      )}

      {/* Modal de Fornecedores / Favorecidos */}
      <FavorecidosModal
        isOpen={isFavorecidosModalOpen}
        onClose={closeFavorecidosModal}
        sessionToken={sessionToken}
        activeCondominioId={activeCondominioId}
        activeCondominioNome={activeCondominioNome}
        initialOpenForm={favorecidosModalInitialOpenForm}
        initialCpfCnpj={favorecidosModalInitialCpfCnpj}
        onSelectFavorecido={(fav) => {
          upsertGlobalFavorecidosCatalog([fav]);
          setFavorecidos((prev) => {
            const next = [...prev];
            const favDoc = (fav.cpfCnpj || '').replace(/\D/g, '');
            const idx = next.findIndex(
              (f) =>
                (fav.id && f.id === fav.id) ||
                (favDoc.length >= 11 && f.cpfCnpj && f.cpfCnpj.replace(/\D/g, '') === favDoc)
            );
            if (idx >= 0) {
              next[idx] = { ...next[idx], ...fav };
            } else {
              next.unshift(fav);
            }
            return next;
          });
          if (favorecidosModalTarget === 'favorecido') {
            lastAutoOpenedRecebedorDocRef.current = '';
            handleSelectRecebedor(fav);
          } else {
            lastAutoOpenedDocRef.current = '';
            handleSelectFavorecido(fav);
          }
          closeFavorecidosModal();
        }}
      />

      {/* Modal de Despesas Semelhantes (quando há múltiplos lançamentos com o mesmo documento) */}
      <DespesasSemelhantesModal
        isOpen={isDespesasSemelhantesOpen}
        onClose={() => setIsDespesasSemelhantesOpen(false)}
        fornecedorNome={selectedFavorecido?.nome || fornecedor}
        fornecedorCpfCnpj={selectedFavorecido?.cpfCnpj}
        numeroDocumento={numeroDocumento}
        despesasSemelhantes={matchingDespesasDuplicadas}
        onSelectDespesa={(desp) => {
          setIsDespesasSemelhantesOpen(false);
          setViewingDuplicateDespesa(desp);
        }}
      />

      {/* Modal de Detalhes da Despesa já lançada */}
      {viewingDuplicateDespesa && (
        <ViewExpenseModal
          despesa={viewingDuplicateDespesa}
          condominioNome={
            condominios.find((c) => String(c.id) === String(viewingDuplicateDespesa.idCondominio))?.nome ||
            viewingDuplicateDespesa.condominioNome ||
            activeCondominioNome
          }
          accessToken={sessionToken}
          todasDespesas={allDespesasParaDuplicidade}
          onClose={() => setViewingDuplicateDespesa(null)}
        />
      )}

      {/* Modal de Confirmação de Despesa Recorrente Semelhante */}
      <RecorrenteSemelhanteModal
        isOpen={isRecorrenteSemelhanteOpen}
        matches={similarRecurrentMatches}
        currentLaunch={currentLaunchSummaryForModal}
        submitting={submitting}
        onConfirmLink={(selectedMatch) => {
          void executeSubmit(selectedMatch);
        }}
        onSaveIndependent={() => {
          void executeSubmit(null);
        }}
        onCancel={() => {
          if (!submitting) {
            setIsRecorrenteSemelhanteOpen(false);
          }
        }}
      />
    </div>
  );
};
