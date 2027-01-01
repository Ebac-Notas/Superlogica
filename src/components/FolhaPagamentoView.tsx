import React, { useState, useMemo, useRef } from 'react';
import {
  UploadCloud,
  FileText,
  FileSpreadsheet,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Send,
  Download,
  Trash2,
  RotateCcw,
  ChevronDown,
  ChevronUp,
  Search,
  Edit2,
  Check,
  X,
  Building2,
  Calendar,
  Copy,
  Printer,
  Layers,
  Loader2,
  ShieldAlert,
  FolderSearch,
} from 'lucide-react';
import {
  CondominioItem,
  FORMAS_PAGAMENTO,
  getFormaPagamentoNome,
} from '../types';
import {
  submitDespesa,
  resolveOrCreateFavorecidoId,
  ApropriacaoInputItem,
} from '../lib/superlogica';
import type { FolhaDocumentItem, BatchExtractionResult } from '../lib/folha/types';
import {
  calculateTotals,
  classify13thRow,
  calculateReferences,
  calculateFullReferences,
  getDefaultReferenceMonth,
  getDefaultPayrollDueDate,
  parseCurrency,
  adjustPaystubValuesForPdf,
  formatWindowsSearchQuery,
  normalizeText,
  type DecimoTerceiroTipo,
  type DecimoTerceiroItem,
} from '../lib/folha/calculations';
import {
  processPdf,
  extractFolhaCondoHints,
  matchCondominioParaFolha,
} from '../lib/folha/pdfProcessor';
import {
  exportClassificationPdf,
  exportBatchClassificationPdf,
  ClassificationPdfData,
} from '../lib/folha/pdfGenerator';
import { buildExcel, buildBatchExcel } from '../lib/folha/excelGenerator';

interface FolhaPagamentoViewProps {
  sessionToken: string;
  condominios: CondominioItem[];
  activeCondominioId: string;
  onExpenseCreated?: () => void;
  onNavigateToList?: () => void;
}

const round2 = (val: number) => Math.round(val * 100) / 100;

const formatBrl = (val: number) =>
  val.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const formatPdfCurrencyDisplay = (val: number) => {
  if (val === undefined || val === null || val <= 0) return 'Ausente';
  return val.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

const triggerBlobDownload = (blob: Blob, fileName: string) => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

interface ComputedFolhaValues {
  rawSalarioLiquido: number;
  rawAlimentacao: number;
  rawTransporte: number;
  decimoTerceiro: number;
  decimoTerceiroBruto: number;
  decimoTerceiroDeducoes: number;
  decimoTerceiroTipo: DecimoTerceiroTipo;
  decimoTerceiroComplemento: string;
  decimoTerceiroItens: DecimoTerceiroItem[];
  hasDecimoTerceiro: boolean;
  isFolhaExclusiva13: boolean;
  diferencaConferencia13: number;
  // Valores exatos da regra de classificação (PDF + Rateio Contábil)
  salario: number;
  alimentacao: number;
  transporte: number;
  isSalarioNegativo: boolean;
  totalRateio: number;
  hasManualOverride: boolean;
}

const computeFolhaValues = (doc: FolhaDocumentItem): ComputedFolhaValues => {
  if (!doc.result) {
    return {
      rawSalarioLiquido: 0,
      rawAlimentacao: 0,
      rawTransporte: 0,
      decimoTerceiro: 0,
      decimoTerceiroBruto: 0,
      decimoTerceiroDeducoes: 0,
      decimoTerceiroTipo: 'none',
      decimoTerceiroComplemento: '',
      decimoTerceiroItens: [],
      hasDecimoTerceiro: false,
      isFolhaExclusiva13: false,
      diferencaConferencia13: 0,
      salario: 0,
      alimentacao: 0,
      transporte: 0,
      isSalarioNegativo: false,
      totalRateio: 0,
      hasManualOverride: false,
    };
  }

  const {
    alimentacaoSum,
    transporteSum,
    decimoTerceiroSum,
    decimoTerceiroBruto,
    decimoTerceiroDeducoes,
    decimoTerceiroTipo,
    decimoTerceiroComplemento,
    decimoTerceiroItens,
  } = calculateTotals(doc.result.rows);

  const rawSalarioLiquido = doc.result.totals['Salário Líquido Total']
    ? parseCurrency(doc.result.totals['Salário Líquido Total'])
    : 0;

  const adjusted = adjustPaystubValuesForPdf(
    rawSalarioLiquido,
    alimentacaoSum,
    transporteSum,
    decimoTerceiroSum
  );

  const hasManualOverride =
    doc.salarioOverride !== undefined ||
    doc.alimentacaoOverride !== undefined ||
    doc.transporteOverride !== undefined ||
    doc.decimoTerceiroOverride !== undefined;

  const salario = round2(doc.salarioOverride !== undefined ? doc.salarioOverride : adjusted.salario);
  const alimentacao = round2(
    doc.alimentacaoOverride !== undefined ? doc.alimentacaoOverride : adjusted.alimentacao
  );
  const transporte = round2(
    doc.transporteOverride !== undefined ? doc.transporteOverride : adjusted.transporte
  );
  const decimoTerceiro = round2(
    doc.decimoTerceiroOverride !== undefined ? doc.decimoTerceiroOverride : adjusted.decimoTerceiro
  );

  const hasDecimoTerceiro = decimoTerceiroTipo !== 'none' || decimoTerceiro > 0;
  const isFolhaExclusiva13 =
    hasDecimoTerceiro && salario === 0 && alimentacao === 0 && transporte === 0;
  const diferencaConferencia13 = isFolhaExclusiva13
    ? round2(rawSalarioLiquido - decimoTerceiroSum)
    : 0;

  const totalRateio = round2(
    Math.max(0, salario) +
      Math.max(0, alimentacao) +
      Math.max(0, transporte) +
      Math.max(0, decimoTerceiro)
  );

  return {
    rawSalarioLiquido: round2(rawSalarioLiquido),
    rawAlimentacao: round2(alimentacaoSum),
    rawTransporte: round2(transporteSum),
    decimoTerceiro,
    decimoTerceiroBruto: round2(decimoTerceiroBruto),
    decimoTerceiroDeducoes: round2(decimoTerceiroDeducoes),
    decimoTerceiroTipo,
    decimoTerceiroComplemento,
    decimoTerceiroItens,
    hasDecimoTerceiro,
    isFolhaExclusiva13,
    diferencaConferencia13,
    salario,
    alimentacao,
    transporte,
    isSalarioNegativo: salario < 0,
    totalRateio,
    hasManualOverride,
  };
};

export const FolhaPagamentoView: React.FC<FolhaPagamentoViewProps> = ({
  sessionToken,
  condominios = [],
  onExpenseCreated,
  onNavigateToList,
}) => {
  // Sub-aba do módulo: Lançamentos vs Classificação (Impressão PDF)
  const [activeSubTab, setActiveSubTab] = useState<'lancamentos' | 'classificacao'>('lancamentos');
  const [classificacaoViewTab, setClassificacaoViewTab] = useState<'disponiveis' | 'ignorados'>('disponiveis');

  // Documentos PDF processados (compartilhados entre Lançamentos e Classificação)
  const [docs, setDocs] = useState<FolhaDocumentItem[]>([]);
  const [isReadingPdfs, setIsReadingPdfs] = useState<boolean>(false);
  const [readProgress, setReadProgress] = useState<{ done: number; total: number; currentName: string }>({
    done: 0,
    total: 0,
    currentName: '',
  });
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Mês de referência (padrão: mês anterior ao atual)
  const [referenceMonth, setReferenceMonth] = useState<string>(() => getDefaultReferenceMonth());
  const [dueDateTouched, setDueDateTouched] = useState<boolean>(false);
  const [vencimentoGlobal, setVencimentoGlobal] = useState<string>(() =>
    getDefaultPayrollDueDate(getDefaultReferenceMonth())
  );
  const [dataEmissaoGlobal, setDataEmissaoGlobal] = useState<string>(() =>
    getDefaultPayrollDueDate(getDefaultReferenceMonth())
  );
  const [fornecedorGlobal, setFornecedorGlobal] = useState<string>('Folha de Pagamento');
  const [formaPagamentoGlobal, setFormaPagamentoGlobal] = useState<string>('8'); // 8: Trans. bancária
  const [recorrenciaGlobal, setRecorrenciaGlobal] = useState<'2' | '1' | '0'>('0'); // 0: Extraordinária
  const [cadastrarComLiquidacao, setCadastrarComLiquidacao] = useState<boolean>(true);
  const [dataLiquidacaoGlobal, setDataLiquidacaoGlobal] = useState<string>(() =>
    getDefaultPayrollDueDate(getDefaultReferenceMonth())
  );

  // Filtros e UI da aba Lançamentos
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<'todos' | 'prontos' | 'alertas' | 'nao_lancados' | 'enviados'>('todos');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editSalario, setEditSalario] = useState<string>('');
  const [editAlimentacao, setEditAlimentacao] = useState<string>('');
  const [editTransporte, setEditTransporte] = useState<string>('');
  const [editDecimoTerceiro, setEditDecimoTerceiro] = useState<string>('');
  const [editVencimento, setEditVencimento] = useState<string>('');

  // Envio direto em lote para a Superlógica
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [submitProgress, setSubmitProgress] = useState<{ done: number; total: number; currentLabel: string }>({
    done: 0,
    total: 0,
    currentLabel: '',
  });
  const [submitSummary, setSubmitSummary] = useState<{
    sucessos: number;
    erros: number;
  } | null>(null);
  const [showDuplicateConfirm, setShowDuplicateConfirm] = useState<boolean>(false);

  // UI da aba Classificação (Impressão PDF) + Utilitário Pesquisa Windows
  const [expandedRubricasPdf, setExpandedRubricasPdf] = useState<Record<string, boolean>>({});
  const [showWindowsSearch, setShowWindowsSearch] = useState<boolean>(false);
  const [windowsCodesInput, setWindowsCodesInput] = useState<string>('');
  const [windowsIncludePdf, setWindowsIncludePdf] = useState<boolean>(true);
  const [copiedWindowsQuery, setCopiedWindowsQuery] = useState<boolean>(false);

  const { salarioRef, beneficioRef } = useMemo(
    () => calculateReferences(referenceMonth),
    [referenceMonth]
  );
  const { salarioRefFull, beneficioRefFull } = useMemo(
    () => calculateFullReferences(referenceMonth),
    [referenceMonth]
  );

  const handleReferenceMonthChange = (nextMonth: string) => {
    setReferenceMonth(nextMonth);
    if (!dueDateTouched && nextMonth) {
      const nextDue = getDefaultPayrollDueDate(nextMonth);
      setVencimentoGlobal(nextDue);
      setDataEmissaoGlobal(nextDue);
      setDataLiquidacaoGlobal(nextDue);
    }
  };

  // Leitura sequencial de PDFs (preservando 100% do motor processPdf sem sobrecarregar o PDF.js)
  const handleFilesSelected = async (files: FileList | File[]) => {
    setUploadNotice(null);
    const pdfFiles = Array.from(files).filter(
      (f) => f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf'
    );

    if (pdfFiles.length === 0) {
      setUploadNotice('Selecione ao menos um arquivo PDF da folha de pagamento Nasajon.');
      return;
    }

    setIsReadingPdfs(true);
    setSubmitSummary(null);
    setReadProgress({ done: 0, total: pdfFiles.length, currentName: pdfFiles[0].name });

    const newlyParsed: FolhaDocumentItem[] = [];

    for (let i = 0; i < pdfFiles.length; i++) {
      const file = pdfFiles[i];
      setReadProgress({ done: i, total: pdfFiles.length, currentName: file.name });

      const cleanFileName = file.name.replace(/\.pdf$/i, '');
      const hints = await extractFolhaCondoHints(file);
      const matched = matchCondominioParaFolha(file.name, hints, condominios);

      try {
        const result = await processPdf(file);
        const tempDoc: FolhaDocumentItem = {
          id: `folha_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 7)}`,
          fileName: cleanFileName,
          result,
          hints,
          condominioId: matched.condominioId,
          condominioNome: matched.condominioNome,
          matchConfidence: matched.confidence,
          selected: true,
          statusEnvio: 'pendente',
        };
        const computed = computeFolhaValues(tempDoc);
        // Desmarca automaticamente se salário negativo ou sem condomínio identificado
        tempDoc.selected =
          Boolean(matched.condominioId) &&
          !computed.isSalarioNegativo &&
          computed.totalRateio > 0;
        newlyParsed.push(tempDoc);
      } catch (err: any) {
        newlyParsed.push({
          id: `folha_err_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 7)}`,
          fileName: cleanFileName,
          result: null,
          error: err?.message || 'Erro ao processar arquivo PDF.',
          hints,
          condominioId: matched.condominioId,
          condominioNome: matched.condominioNome,
          matchConfidence: matched.confidence,
          selected: false,
          statusEnvio: 'pendente',
        });
      }
    }

    setReadProgress({ done: pdfFiles.length, total: pdfFiles.length, currentName: '' });
    setDocs((prev) => {
      const byName = new Map<string, FolhaDocumentItem>();
      prev.forEach((d) => byName.set(d.fileName.toLowerCase(), d));
      newlyParsed.forEach((d) => byName.set(d.fileName.toLowerCase(), d));
      return Array.from(byName.values());
    });
    setIsReadingPdfs(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragenter' || e.type === 'dragover') {
      setDragActive(true);
    } else if (e.type === 'dragleave') {
      setDragActive(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      void handleFilesSelected(e.dataTransfer.files);
    }
  };

  // Valores calculados por documento
  const computedMap = useMemo(() => {
    const map = new Map<string, ComputedFolhaValues>();
    docs.forEach((d) => {
      map.set(d.id, computeFolhaValues(d));
    });
    return map;
  }, [docs]);

  // Detecção de condomínios duplicados no lote carregado
  const duplicateCondoIds = useMemo(() => {
    const counts = new Map<string, number>();
    docs.forEach((d) => {
      if (d.condominioId && d.result) {
        counts.set(d.condominioId, (counts.get(d.condominioId) || 0) + 1);
      }
    });
    const dups = new Set<string>();
    counts.forEach((count, condoId) => {
      if (count > 1) dups.add(condoId);
    });
    return dups;
  }, [docs]);

  // Alerta condicional de salário negativo (regra 4 da especificação)
  const negativeSalaryDocs = useMemo(() => {
    return docs.filter((d) => {
      if (!d.result) return false;
      const calc = computedMap.get(d.id);
      return Boolean(calc?.isSalarioNegativo);
    });
  }, [docs, computedMap]);

  // Verifica se o documento está apto a ser lançado
  const isDocLaunchReady = (doc: FolhaDocumentItem): boolean => {
    if (!doc.result || doc.statusEnvio === 'sucesso') return false;
    const calc = computedMap.get(doc.id);
    if (!calc || calc.isSalarioNegativo || calc.totalRateio <= 0) return false;
    if (!doc.condominioId || doc.condominioId === '-1' || doc.condominioId === '0') return false;
    const venc = doc.vencimentoOverride || vencimentoGlobal;
    if (!venc) return false;
    return true;
  };

  // KPIs consolidados
  const metrics = useMemo(() => {
    let validCount = 0;
    let alertCount = 0;
    let sentCount = 0;
    let totalSalario = 0;
    let totalAlimentacao = 0;
    let totalTransporte = 0;
    let totalDecimoTerceiro = 0;
    let totalLiquido = 0;

    docs.forEach((d) => {
      const calc = computedMap.get(d.id);
      if (d.statusEnvio === 'sucesso') sentCount += 1;

      const hasProblem =
        !d.result ||
        !d.condominioId ||
        Boolean(calc?.isSalarioNegativo) ||
        (calc?.totalRateio ?? 0) <= 0 ||
        (d.condominioId && duplicateCondoIds.has(d.condominioId));

      if (d.result && !hasProblem) validCount += 1;
      if (hasProblem) alertCount += 1;

      if (d.result && calc) {
        totalSalario += Math.max(0, calc.salario);
        totalAlimentacao += Math.max(0, calc.alimentacao);
        totalTransporte += Math.max(0, calc.transporte);
        totalDecimoTerceiro += Math.max(0, calc.decimoTerceiro);
        totalLiquido += calc.totalRateio;
      }
    });

    return {
      totalDocs: docs.length,
      validCount,
      alertCount,
      sentCount,
      totalSalario: round2(totalSalario),
      totalAlimentacao: round2(totalAlimentacao),
      totalTransporte: round2(totalTransporte),
      totalDecimoTerceiro: round2(totalDecimoTerceiro),
      totalLiquido: round2(totalLiquido),
    };
  }, [docs, computedMap, duplicateCondoIds]);

  // Lista filtrada na aba Lançamentos
  const filteredDocs = useMemo(() => {
    const q = normalizeText(searchTerm.trim());
    return docs.filter((d) => {
      const calc = computedMap.get(d.id);
      const isDuplicate = Boolean(d.condominioId && duplicateCondoIds.has(d.condominioId));
      const hasAlert =
        !d.result ||
        !d.condominioId ||
        Boolean(calc?.isSalarioNegativo) ||
        (calc?.totalRateio ?? 0) <= 0 ||
        isDuplicate ||
        d.statusEnvio === 'erro';

      if (statusFilter === 'prontos' && (!isDocLaunchReady(d) || isDuplicate)) return false;
      if (statusFilter === 'alertas' && !hasAlert) return false;
      if (statusFilter === 'nao_lancados' && d.statusEnvio === 'sucesso') return false;
      if (statusFilter === 'enviados' && d.statusEnvio !== 'sucesso') return false;

      if (q) {
        const hay = normalizeText(
          `${d.fileName} ${d.condominioNome} ${d.hints?.cnpj || ''} ${d.hints?.empresaNome || ''}`
        );
        if (!hay.includes(q)) return false;
      }

      return true;
    });
  }, [docs, computedMap, duplicateCondoIds, statusFilter, searchTerm, vencimentoGlobal]);

  const notLaunchedCount = useMemo(
    () => docs.filter((d) => d.statusEnvio !== 'sucesso').length,
    [docs]
  );

  const selectedReadyDocs = useMemo(
    () => docs.filter((d) => d.selected && isDocLaunchReady(d)),
    [docs, computedMap, vencimentoGlobal]
  );

  const selectedReadyTotal = useMemo(
    () =>
      round2(
        selectedReadyDocs.reduce((acc, d) => acc + (computedMap.get(d.id)?.totalRateio ?? 0), 0)
      ),
    [selectedReadyDocs, computedMap]
  );

  const selectedHasDuplicates = useMemo(() => {
    const seen = new Set<string>();
    for (const d of selectedReadyDocs) {
      if (seen.has(d.condominioId)) return true;
      seen.add(d.condominioId);
    }
    return false;
  }, [selectedReadyDocs]);

  const allFilteredSelectable = useMemo(
    () => filteredDocs.filter((d) => isDocLaunchReady(d)),
    [filteredDocs, computedMap, vencimentoGlobal]
  );

  const isAllFilteredSelected =
    allFilteredSelectable.length > 0 && allFilteredSelectable.every((d) => d.selected);

  const handleToggleSelectAll = () => {
    const targetIds = new Set(allFilteredSelectable.map((d) => d.id));
    const nextVal = !isAllFilteredSelected;
    setDocs((prev) =>
      prev.map((d) => (targetIds.has(d.id) ? { ...d, selected: nextVal } : d))
    );
  };

  const handleToggleSelectOne = (id: string) => {
    setDocs((prev) =>
      prev.map((d) => (d.id === id ? { ...d, selected: !d.selected } : d))
    );
  };

  const handleAssignCondominio = (docId: string, condoId: string) => {
    const condo = condominios.find((c) => String(c.id) === String(condoId));
    setDocs((prev) =>
      prev.map((d) => {
        if (d.id !== docId) return d;
        const nextDoc: FolhaDocumentItem = {
          ...d,
          condominioId: condo ? condo.id : '',
          condominioNome: condo ? condo.nome : '',
          matchConfidence: condo ? 'manual' : 'none',
        };
        const calc = computeFolhaValues(nextDoc);
        if (
          condo &&
          d.result &&
          !calc.isSalarioNegativo &&
          calc.totalRateio > 0 &&
          d.statusEnvio !== 'sucesso'
        ) {
          nextDoc.selected = true;
        }
        return nextDoc;
      })
    );
  };

  const handleRemoveDoc = (id: string) => {
    setDocs((prev) => prev.filter((d) => d.id !== id));
    if (editingId === id) setEditingId(null);
  };

  const handleClearAll = () => {
    setDocs([]);
    setExpandedIds({});
    setExpandedRubricasPdf({});
    setClassificacaoViewTab('disponiveis');
    setEditingId(null);
    setSubmitSummary(null);
    setUploadNotice(null);
    setShowDuplicateConfirm(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleStartEdit = (doc: FolhaDocumentItem) => {
    const calc = computedMap.get(doc.id);
    setEditingId(doc.id);
    setEditSalario(String(calc ? calc.salario.toFixed(2) : '0.00'));
    setEditAlimentacao(String(calc ? calc.alimentacao.toFixed(2) : '0.00'));
    setEditTransporte(String(calc ? calc.transporte.toFixed(2) : '0.00'));
    setEditDecimoTerceiro(String(calc ? calc.decimoTerceiro.toFixed(2) : '0.00'));
    setEditVencimento(doc.vencimentoOverride || vencimentoGlobal);
    setExpandedIds((prev) => ({ ...prev, [doc.id]: true }));
  };

  const parseEditNumber = (raw: string): number => {
    const cleaned = raw.trim().replace(/[R$\s]/g, '');
    if (!cleaned) return 0;
    if (cleaned.includes(',') && cleaned.includes('.')) {
      return parseFloat(cleaned.replace(/\./g, '').replace(',', '.')) || 0;
    }
    if (cleaned.includes(',')) {
      return parseFloat(cleaned.replace(',', '.')) || 0;
    }
    return parseFloat(cleaned) || 0;
  };

  const handleSaveEdit = (docId: string) => {
    const sal = round2(parseEditNumber(editSalario));
    const alim = round2(Math.max(0, parseEditNumber(editAlimentacao)));
    const trans = round2(Math.max(0, parseEditNumber(editTransporte)));
    const decimo = round2(Math.max(0, parseEditNumber(editDecimoTerceiro)));
    const venc = editVencimento.trim();

    setDocs((prev) =>
      prev.map((d) => {
        if (d.id !== docId) return d;
        const prevCalc = computedMap.get(d.id);
        const shouldSetDecimoOverride =
          Boolean(prevCalc?.hasDecimoTerceiro) ||
          decimo > 0 ||
          d.decimoTerceiroOverride !== undefined;
        const nextDoc: FolhaDocumentItem = {
          ...d,
          salarioOverride: sal,
          alimentacaoOverride: alim,
          transporteOverride: trans,
          decimoTerceiroOverride: shouldSetDecimoOverride ? decimo : undefined,
          vencimentoOverride:
            venc &&
            (venc !== vencimentoGlobal ||
              (cadastrarComLiquidacao && venc !== dataLiquidacaoGlobal))
              ? venc
              : undefined,
        };
        if (
          nextDoc.condominioId &&
          sal >= 0 &&
          sal + alim + trans + decimo > 0 &&
          nextDoc.statusEnvio !== 'sucesso'
        ) {
          nextDoc.selected = true;
        }
        return nextDoc;
      })
    );
    setEditingId(null);
  };

  const buildApropriacoesForDoc = (doc: FolhaDocumentItem): ApropriacaoInputItem[] => {
    const calc = computedMap.get(doc.id);
    if (!calc) return [];
    const list: ApropriacaoInputItem[] = [];

    if (calc.salario > 0) {
      list.push({
        conta: '2.1.1',
        descricao: 'Salários e Adiantamentos',
        complemento: salarioRefFull,
        valor: round2(calc.salario),
        idGrupoSaldo: '1',
        grupoSaldo: 'Ordinário',
      });
    }
    if (calc.alimentacao > 0) {
      list.push({
        conta: '2.1.14',
        descricao: 'Vale Alimentação',
        complemento: beneficioRefFull,
        valor: round2(calc.alimentacao),
        idGrupoSaldo: '1',
        grupoSaldo: 'Ordinário',
      });
    }
    if (calc.transporte > 0) {
      list.push({
        conta: '2.1.12',
        descricao: 'Vale Transporte',
        complemento: beneficioRefFull,
        valor: round2(calc.transporte),
        idGrupoSaldo: '1',
        grupoSaldo: 'Ordinário',
      });
    }
    if (calc.decimoTerceiro > 0) {
      list.push({
        conta: '2.1.3',
        descricao: '13o. Salário',
        complemento: calc.decimoTerceiroComplemento,
        valor: round2(calc.decimoTerceiro),
        idGrupoSaldo: '1',
        grupoSaldo: 'Ordinário',
      });
    }
    return list;
  };

  // Envio direto para a Superlógica (sem precisar exportar/reimportar planilha)
  const executeBatchLaunch = async () => {
    const targets = selectedReadyDocs;
    if (targets.length === 0 || isSubmitting) return;

    setShowDuplicateConfirm(false);
    setIsSubmitting(true);
    setSubmitSummary(null);
    setSubmitProgress({ done: 0, total: targets.length, currentLabel: '' });

    let sucessos = 0;
    let erros = 0;
    const fornecedorFinal = fornecedorGlobal.trim() || 'Folha de Pagamento';
    const flRecNum = Number(recorrenciaGlobal);

    for (let i = 0; i < targets.length; i++) {
      const target = targets[i];
      const label = target.condominioNome || target.fileName;
      setSubmitProgress({ done: i, total: targets.length, currentLabel: label });

      setDocs((prev) =>
        prev.map((d) =>
          d.id === target.id ? { ...d, statusEnvio: 'enviando', respostaApi: undefined } : d
        )
      );

      try {
        const apropriacoes = buildApropriacoesForDoc(target);
        const totalValor = round2(apropriacoes.reduce((acc, a) => acc + Number(a.valor || 0), 0));

        if (apropriacoes.length === 0 || totalValor <= 0) {
          throw new Error('Nenhuma apropriação contábil positiva encontrada para envio.');
        }

        const vencFinal = target.vencimentoOverride || vencimentoGlobal;
        const emissaoFinal = dataEmissaoGlobal || vencFinal;
        const liqFinal = target.vencimentoOverride || dataLiquidacaoGlobal || vencFinal;

        // Resolver ou cadastrar o fornecedor "Folha de Pagamento" no condomínio
        let resolvedFornecedorId: string | undefined = undefined;
        try {
          resolvedFornecedorId = await resolveOrCreateFavorecidoId(
            sessionToken,
            target.condominioId,
            fornecedorFinal,
            formaPagamentoGlobal || '8',
            []
          );
        } catch {
          // Segue com ST_NOME_CON se lookup falhar
        }

        const primaryAp = apropriacoes[0];
        const primaryDescricaoDes =
          primaryAp.conta === '2.1.3'
            ? primaryAp.complemento
            : primaryAp.complemento || salarioRefFull;
        const res = await submitDespesa(sessionToken, {
          origemAuditoria: 'folha',
          ID_CONDOMINIO_COND: target.condominioId,
          ID_PLANODECONTAS_PLC: primaryAp.conta,
          ST_CONTA_CONT: primaryAp.conta,
          ST_DESCRICAO_CONT: primaryAp.descricao || primaryAp.conta,
          ST_DESCRICAO_DES: primaryDescricaoDes,
          ID_GRUPOSALDO_GS: '1',
          ST_NOMEGRUPOSALDO_GS: 'Ordinário',
          ST_NOME_CON: fornecedorFinal,
          ID_CONTATO_CON: resolvedFornecedorId,
          ID_FAVORECIDO_CON: resolvedFornecedorId,
          ST_NOMERECEBEDOR_FAV: fornecedorFinal,
          VL_VALOR_DES: totalValor.toFixed(2),
          DT_VENCIMENTO_DES: vencFinal,
          DT_DESPESA_DES: emissaoFinal,
          ID_FORMA_PAG: formaPagamentoGlobal || '8',
          ID_FORMAPAGAMENTO_FPG: formaPagamentoGlobal || '8',
          ID_TIPO_DOC: '7', // Folha de pagamento
          ST_DOCUMENTO_DES: salarioRefFull,
          ST_OBSERVACOES_DES: '',
          FL_RECORRENTE_DES: flRecNum,
          FL_RECORRENTEMANUAL_DES: flRecNum === 1 || flRecNum === 2 ? 1 : 0,
          apropriacoes,
          ...(cadastrarComLiquidacao && {
            IS_LIQUIDADA_IMEDIATA: true,
            DT_LIQUIDACAO_PDES: liqFinal,
            cadastrarComLiquidacao: true,
            dataLiquidacao: liqFinal,
            FL_LIQUIDAR_DES: '1',
            DT_LIQUIDACAO_DES: liqFinal,
          }),
        });

        if (res.error) {
          erros += 1;
          setDocs((prev) =>
            prev.map((d) =>
              d.id === target.id
                ? { ...d, statusEnvio: 'erro', respostaApi: res.error }
                : d
            )
          );
        } else {
          sucessos += 1;
          const respData = Array.isArray(res.data) ? res.data[0] : res.data;
          const idGerado = String(
            respData?.id_despesa || respData?.id_despesa_des || respData?.id || 'Lançada'
          );
          setDocs((prev) =>
            prev.map((d) =>
              d.id === target.id
                ? {
                    ...d,
                    statusEnvio: 'sucesso',
                    selected: false,
                    idGerado,
                    respostaApi: respData?.msg || respData?.message || 'Lançada com sucesso',
                  }
                : d
            )
          );
        }
      } catch (err: any) {
        erros += 1;
        setDocs((prev) =>
          prev.map((d) =>
            d.id === target.id
              ? { ...d, statusEnvio: 'erro', respostaApi: err?.message || 'Erro inesperado no envio.' }
              : d
          )
        );
      }
    }

    setSubmitProgress({ done: targets.length, total: targets.length, currentLabel: '' });
    setSubmitSummary({ sucessos, erros });
    setIsSubmitting(false);

    if (sucessos > 0) {
      onExpenseCreated?.();
    }
  };

  const handleRequestLaunch = () => {
    if (selectedReadyDocs.length === 0) return;
    if (selectedHasDuplicates) {
      setShowDuplicateConfirm(true);
      return;
    }
    void executeBatchLaunch();
  };

  // Exportações da aba Classificação (Impressão PDF) & Excel
  const buildPdfDataForDoc = (doc: FolhaDocumentItem): ClassificationPdfData => {
    const calc = computedMap.get(doc.id);
    return {
      salarioRef,
      beneficioRef,
      salario: calc?.salario ?? 0,
      alimentacao: calc?.alimentacao ?? 0,
      transporte: calc?.transporte ?? 0,
      decimoTerceiro: calc?.decimoTerceiro ?? 0,
      decimoTerceiroRef: salarioRef,
    };
  };

  const handleExportSinglePdf = (doc: FolhaDocumentItem) => {
    if (!doc.result || computedMap.get(doc.id)?.isFolhaExclusiva13) return;
    exportClassificationPdf(doc.fileName, buildPdfDataForDoc(doc));
  };

  const handleExportBatchPdf = () => {
    const valid = docs.filter(
      (d) => d.result !== null && !computedMap.get(d.id)?.isFolhaExclusiva13
    );
    if (valid.length === 0) return;
    exportBatchClassificationPdf(
      valid.map((d) => ({
        fileName: d.fileName,
        data: buildPdfDataForDoc(d),
      }))
    );
  };

  const handleExportSingleExcel = (doc: FolhaDocumentItem) => {
    if (!doc.result) return;
    const blob = buildExcel(doc.result.rows, doc.result.totals);
    triggerBlobDownload(blob, `Resumo_Folha_${doc.fileName}.xlsx`);
  };

  const handleExportBatchExcel = () => {
    const batchResults: BatchExtractionResult[] = docs.map((d) => ({
      fileName: d.fileName,
      result: d.result,
      error: d.error,
    }));
    if (batchResults.filter((b) => b.result !== null).length === 0) return;
    const blob = buildBatchExcel(batchResults);
    triggerBlobDownload(blob, `Folha_Consolidado_${referenceMonth || 'lote'}.xlsx`);
  };

  const windowsSearchOutput = useMemo(
    () => formatWindowsSearchQuery(windowsCodesInput, windowsIncludePdf),
    [windowsCodesInput, windowsIncludePdf]
  );

  const handleCopyWindowsQuery = async () => {
    if (!windowsSearchOutput) return;
    try {
      await navigator.clipboard.writeText(windowsSearchOutput);
      setCopiedWindowsQuery(true);
      setTimeout(() => setCopiedWindowsQuery(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const extractedDocs = useMemo(() => docs.filter((d) => d.result !== null), [docs]);
  const pdfEligibleDocs = useMemo(
    () => extractedDocs.filter((d) => !computedMap.get(d.id)?.isFolhaExclusiva13),
    [extractedDocs, computedMap]
  );
  const pdfIgnoredDocs = useMemo(
    () => extractedDocs.filter((d) => Boolean(computedMap.get(d.id)?.isFolhaExclusiva13)),
    [extractedDocs, computedMap]
  );

  return (
    <div className="max-w-6xl mx-auto space-y-5 animate-in fade-in duration-150">
      {/* Cabeçalho do Módulo + Navegação entre Lançamentos e Classificação (Impressão PDF) */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs p-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
                <FileText className="w-5 h-5" />
              </div>
              <div>
                <h1 className="text-xl font-semibold text-slate-900 tracking-tight">
                  Folha de Pagamento
                </h1>
                <p className="text-xs text-slate-500">
                  Leitura de PDFs Nasajon com rateio automático (2.1.1, 2.1.14, 2.1.12 e 2.1.3), lançamento direto e classificação em PDF.
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* Mês de Referência compartilhado — botão inteiro clicável */}
            <div className="relative flex items-center gap-3 bg-blue-50/90 border-2 border-blue-200 hover:border-blue-400 hover:bg-blue-50 focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-500/20 rounded-xl px-4 py-2.5 shadow-2xs transition-all cursor-pointer select-none">
              <div className="w-8 h-8 rounded-lg bg-blue-600 text-white flex items-center justify-center shrink-0 pointer-events-none">
                <Calendar className="w-4 h-4" />
              </div>
              <div className="flex flex-col pr-1 pointer-events-none">
                <span className="text-[11px] font-bold uppercase tracking-wider text-blue-700 leading-none mb-1">
                  Ref. da Folha
                </span>
                <span className="text-sm sm:text-base font-bold text-slate-900 leading-tight whitespace-nowrap">
                  {(() => {
                    if (!referenceMonth || !referenceMonth.includes('-')) return 'Selecionar mês';
                    const [y, m] = referenceMonth.split('-').map(Number);
                    if (!y || !m) return referenceMonth;
                    return new Intl.DateTimeFormat('pt-BR', {
                      month: 'long',
                      year: 'numeric',
                    }).format(new Date(y, m - 1, 1));
                  })()}
                </span>
              </div>
              <ChevronDown className="w-4 h-4 text-blue-500 shrink-0 pointer-events-none ml-1" />
              <input
                id="folha-ref-month"
                type="month"
                aria-label="Ref. da Folha"
                value={referenceMonth}
                onChange={(e) => handleReferenceMonthChange(e.target.value)}
                onClick={(e) => {
                  try {
                    e.currentTarget.showPicker?.();
                  } catch {
                    // Fallback nativo via indicator
                  }
                }}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer [&::-webkit-calendar-picker-indicator]:absolute [&::-webkit-calendar-picker-indicator]:inset-0 [&::-webkit-calendar-picker-indicator]:w-full [&::-webkit-calendar-picker-indicator]:h-full [&::-webkit-calendar-picker-indicator]:opacity-0 [&::-webkit-calendar-picker-indicator]:cursor-pointer"
              />
            </div>

            {docs.length > 0 && (
              <button
                type="button"
                onClick={handleClearAll}
                disabled={isReadingPdfs || isSubmitting}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-600 hover:text-rose-600 bg-white border border-slate-200 hover:border-rose-200 hover:bg-rose-50/50 rounded-xl transition-colors cursor-pointer disabled:opacity-50"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Limpar lote</span>
              </button>
            )}
          </div>
        </div>

        {/* Sub-abas separadas: Lançamentos | Classificação (Impressão PDF) */}
        <div className="mt-4 pt-4 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="inline-flex p-1 bg-slate-100 rounded-xl border border-slate-200/80 gap-1">
            <button
              type="button"
              onClick={() => setActiveSubTab('lancamentos')}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-all cursor-pointer ${
                activeSubTab === 'lancamentos'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Send className="w-4 h-4 text-blue-600" />
              <span>Lançamentos</span>
              {docs.length > 0 && (
                <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-blue-50 text-blue-700 tabular-nums">
                  {docs.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveSubTab('classificacao')}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-all cursor-pointer ${
                activeSubTab === 'classificacao'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Printer className="w-4 h-4 text-indigo-600" />
              <span>Classificação (Impressão PDF)</span>
              {extractedDocs.length > 0 && (
                <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-indigo-50 text-indigo-700 tabular-nums">
                  {extractedDocs.length}
                </span>
              )}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
            <span className="px-2 py-1 rounded-lg bg-slate-50 border border-slate-200">
              Salários: <strong className="text-slate-800">{salarioRefFull || '—'}</strong>
            </span>
            <span className="px-2 py-1 rounded-lg bg-slate-50 border border-slate-200">
              VA / VT: <strong className="text-slate-800">{beneficioRefFull || '—'}</strong>
            </span>
          </div>
        </div>
      </div>

      {/* Área de Upload compartilhada (sempre acessível para adicionar 1 ou mais PDFs Nasajon) */}
      <div
        onDragEnter={handleDrag}
        onDragOver={handleDrag}
        onDragLeave={handleDrag}
        onDrop={handleDrop}
        className={`rounded-2xl border-2 border-dashed transition-all p-5 ${
          dragActive
            ? 'border-blue-500 bg-blue-50/70'
            : 'border-slate-300 bg-white hover:border-blue-400/70'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,application/pdf"
          multiple
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              void handleFilesSelected(e.target.files);
            }
          }}
          className="hidden"
        />

        <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 text-center sm:text-left">
            <div className="w-11 h-11 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
              {isReadingPdfs ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : (
                <UploadCloud className="w-5 h-5" />
              )}
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                {isReadingPdfs
                  ? `Lendo folhas PDF (${readProgress.done}/${readProgress.total})...`
                  : docs.length > 0
                  ? 'Adicionar mais PDFs de Folha de Pagamento (Nasajon)'
                  : 'Arraste os PDFs da Folha de Pagamento (Nasajon) aqui'}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {isReadingPdfs && readProgress.currentName
                  ? `Processando: ${readProgress.currentName}`
                  : 'Aceita arquivo único ou múltiplos PDFs em lote. Os arquivos ficam disponíveis nas abas Lançamentos e Classificação.'}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isReadingPdfs || isSubmitting}
            onClick={() => fileInputRef.current?.click()}
            className="px-4 py-2.5 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-xs font-semibold rounded-xl shadow-xs transition-colors inline-flex items-center gap-2 cursor-pointer shrink-0"
          >
            <UploadCloud className="w-4 h-4" />
            <span>{docs.length > 0 ? 'Adicionar PDFs' : 'Selecionar PDFs'}</span>
          </button>
        </div>

        {isReadingPdfs && readProgress.total > 0 && (
          <div className="mt-4">
            <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
              <div
                className="h-full bg-blue-600 transition-all duration-200"
                style={{ width: `${Math.round((readProgress.done / readProgress.total) * 100)}%` }}
              />
            </div>
          </div>
        )}

        {uploadNotice && (
          <div className="mt-3 p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              {uploadNotice}
            </span>
            <button
              type="button"
              onClick={() => setUploadNotice(null)}
              className="text-amber-600 hover:text-amber-800 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Alerta Condicional de Salário Negativo — renderizado APENAS quando houver casos negativos */}
      {negativeSalaryDocs.length > 0 && (
        <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-900 space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-bold text-rose-800">
            <ShieldAlert className="w-4 h-4 text-rose-600 shrink-0" />
            <span>
              Atenção manual necessária: {negativeSalaryDocs.length}{' '}
              {negativeSalaryDocs.length === 1 ? 'documento ficou' : 'documentos ficaram'} com Salário negativo após o abatimento de benefícios
            </span>
          </div>
          <p className="text-xs text-rose-700">
            Documentos afetados:{' '}
            <strong>{negativeSalaryDocs.map((d) => d.fileName).join(', ')}</strong>. Revise as rubricas ou ajuste os valores antes de lançar ou gerar o PDF.
          </p>
        </div>
      )}


      {/* ===================================================================== */}
      {/* ABA 1: LANÇAMENTOS (Conferência Dinâmica + Envio Direto Superlógica)  */}
      {/* ===================================================================== */}
      {activeSubTab === 'lancamentos' && (
        <div className="space-y-5">
          {/* Parâmetros Padrão do Lançamento */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                Configuração dos Lançamentos na Superlógica
              </h3>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 font-medium">
                  Tipo Doc: Folha de pagamento
                </span>
                <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 font-medium">
                  Nº Doc: {salarioRefFull || '—'}
                </span>
                <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 font-medium">
                  Saldo: Ordinário
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Vencimento
                </label>
                <input
                  type="date"
                  value={vencimentoGlobal}
                  onChange={(e) => {
                    setDueDateTouched(true);
                    setVencimentoGlobal(e.target.value);
                    setDataEmissaoGlobal(e.target.value);
                    setDataLiquidacaoGlobal(e.target.value);
                  }}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:bg-white focus:outline-none text-slate-800"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Data da Despesa (Emissão)
                </label>
                <input
                  type="date"
                  value={dataEmissaoGlobal}
                  onChange={(e) => setDataEmissaoGlobal(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:bg-white focus:outline-none text-slate-800"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Fornecedor / Favorecido
                </label>
                <input
                  type="text"
                  value={fornecedorGlobal}
                  onChange={(e) => setFornecedorGlobal(e.target.value)}
                  placeholder="Folha de Pagamento"
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:bg-white focus:outline-none text-slate-800"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Forma de Pagamento
                </label>
                <select
                  value={formaPagamentoGlobal}
                  onChange={(e) => setFormaPagamentoGlobal(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:bg-white focus:outline-none text-slate-800"
                >
                  {FORMAS_PAGAMENTO.map((fp) => (
                    <option key={fp.id} value={fp.id}>
                      {fp.nome}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Recorrência
                </label>
                <select
                  value={recorrenciaGlobal}
                  onChange={(e) => setRecorrenciaGlobal(e.target.value as '2' | '1' | '0')}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:bg-white focus:outline-none text-slate-800"
                >
                  <option value="0">Não Recorrente</option>
                  <option value="2">Recorrente Variável</option>
                  <option value="1">Recorrente Fixa</option>
                </select>
              </div>
            </div>

            {/* Opção de Liquidação Imediata */}
            <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={cadastrarComLiquidacao}
                  onChange={(e) => setCadastrarComLiquidacao(e.target.checked)}
                  className="w-4 h-4 rounded text-blue-600 border-slate-300 focus:ring-blue-500 cursor-pointer"
                />
                <span className="font-medium">Cadastrar despesas já liquidadas</span>
              </label>

              {cadastrarComLiquidacao && (
                <div className="flex items-center gap-2">
                  <label className="text-[11px] font-semibold text-slate-600">
                    Data de liquidação:
                  </label>
                  <input
                    type="date"
                    value={dataLiquidacaoGlobal}
                    onChange={(e) => setDataLiquidacaoGlobal(e.target.value)}
                    className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-600 focus:bg-white focus:outline-none text-slate-800"
                  />
                </div>
              )}
            </div>
          </div>

          {/* KPIs + Tabela de Conferência & Lançamento Direto */}
          {docs.length > 0 && (
            <>
              {/* Resumo Financeiro da Conferência */}
              <div
                className={`grid grid-cols-2 gap-3 ${
                  metrics.totalDecimoTerceiro > 0 ? 'lg:grid-cols-6' : 'lg:grid-cols-5'
                }`}
              >
                <div className="bg-white rounded-xl border border-slate-200 p-3.5">
                  <span className="text-[11px] font-medium text-slate-500 block">Folhas no lote</span>
                  <span className="text-lg font-bold text-slate-900 tabular-nums mt-0.5 block">
                    {metrics.totalDocs}
                  </span>
                  <span className="text-[11px] text-slate-500">
                    {metrics.validCount} prontas · {metrics.sentCount} lançadas
                  </span>
                </div>

                <div className="bg-white rounded-xl border border-slate-200 p-3.5">
                  <span className="text-[11px] font-medium text-slate-500 block">
                    2.1.1 Salários ({salarioRefFull})
                  </span>
                  <span className="text-base font-bold text-slate-900 font-mono tabular-nums mt-0.5 block">
                    {formatBrl(metrics.totalSalario)}
                  </span>
                </div>

                <div className="bg-white rounded-xl border border-slate-200 p-3.5">
                  <span className="text-[11px] font-medium text-slate-500 block">
                    2.1.14 Vale Alim. ({beneficioRefFull})
                  </span>
                  <span className="text-base font-bold text-slate-900 font-mono tabular-nums mt-0.5 block">
                    {formatBrl(metrics.totalAlimentacao)}
                  </span>
                </div>

                <div className="bg-white rounded-xl border border-slate-200 p-3.5">
                  <span className="text-[11px] font-medium text-slate-500 block">
                    2.1.12 Vale Transp. ({beneficioRefFull})
                  </span>
                  <span className="text-base font-bold text-slate-900 font-mono tabular-nums mt-0.5 block">
                    {formatBrl(metrics.totalTransporte)}
                  </span>
                </div>

                {metrics.totalDecimoTerceiro > 0 && (
                  <div className="bg-sky-50/70 rounded-xl border border-sky-200 p-3.5">
                    <span className="text-[11px] font-semibold text-sky-700 block">
                      2.1.3 13º Salário
                    </span>
                    <span className="text-base font-bold text-sky-950 font-mono tabular-nums mt-0.5 block">
                      {formatBrl(metrics.totalDecimoTerceiro)}
                    </span>
                  </div>
                )}

                <div
                  className={`${
                    metrics.totalDecimoTerceiro > 0 ? '' : 'col-span-2 lg:col-span-1'
                  } bg-slate-900 text-white rounded-xl p-3.5`}
                >
                  <span className="text-[11px] font-medium text-slate-300 block">Total Líquido</span>
                  <span className="text-base font-bold font-mono tabular-nums mt-0.5 block">
                    {formatBrl(metrics.totalLiquido)}
                  </span>
                </div>
              </div>

              {/* Aviso de Condomínios Duplicados no Lote */}
              {duplicateCondoIds.size > 0 && (
                <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <strong className="font-semibold">Condomínio duplicado detectado no lote:</strong>{' '}
                    Há mais de um PDF vinculado ao mesmo condomínio. Revise os itens marcados como{' '}
                    <span className="font-semibold">Duplicado</span> antes de enviar para evitar lançamentos em dobro.
                  </div>
                </div>
              )}

              {/* Feedback de Conclusão de Envio */}
              {submitSummary && (
                <div
                  className={`p-4 rounded-xl border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                    submitSummary.erros === 0
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-amber-50 border-amber-200 text-amber-900'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>
                      Envio concluído: <strong>{submitSummary.sucessos}</strong> lançada(s) com sucesso na Superlógica
                      {submitSummary.erros > 0 ? (
                        <>
                          {' '}· <strong className="text-rose-700">{submitSummary.erros}</strong> com erro (verifique os detalhes na linha).
                        </>
                      ) : (
                        '.'
                      )}
                    </span>
                  </div>
                  {onNavigateToList && submitSummary.sucessos > 0 && (
                    <button
                      type="button"
                      onClick={onNavigateToList}
                      className="px-3 py-1.5 bg-white border border-emerald-300 hover:bg-emerald-100 text-emerald-800 font-semibold rounded-lg transition-colors cursor-pointer shrink-0"
                    >
                      Ver despesas lançadas
                    </button>
                  )}
                </div>
              )}

              {/* Barra de Progresso de Envio */}
              {isSubmitting && (
                <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 space-y-2">
                  <div className="flex items-center justify-between text-xs text-blue-900">
                    <span className="inline-flex items-center gap-2 font-semibold">
                      <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
                      Enviando folha {submitProgress.done + 1} de {submitProgress.total}: {submitProgress.currentLabel}
                    </span>
                    <span className="font-mono font-bold tabular-nums">
                      {Math.round((submitProgress.done / Math.max(1, submitProgress.total)) * 100)}%
                    </span>
                  </div>
                  <div className="h-2 bg-blue-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-blue-600 transition-all duration-200"
                      style={{
                        width: `${Math.round((submitProgress.done / Math.max(1, submitProgress.total)) * 100)}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              {/* Card da Tabela de Conferência */}
              <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
                {/* Filtros da Tabela */}
                <div className="p-4 border-b border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="relative flex-1 max-w-sm">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
                    <input
                      type="text"
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      placeholder="Buscar por arquivo, condomínio ou CNPJ..."
                      className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:bg-white focus:outline-none text-slate-800"
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { id: 'todos', label: `Todos (${docs.length})` },
                        { id: 'prontos', label: `Prontos (${metrics.validCount})` },
                        { id: 'alertas', label: `Alertas (${metrics.alertCount})` },
                        { id: 'enviados', label: `Lançados (${metrics.sentCount})` },
                        { id: 'nao_lancados', label: `Não Lançados (${notLaunchedCount})` },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setStatusFilter(opt.id)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                          statusFilter === opt.id
                            ? 'bg-slate-900 text-white'
                            : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Cabeçalho da Tabela */}
                <div className="hidden lg:grid grid-cols-12 gap-2 px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                  <div className="col-span-4 flex items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={isAllFilteredSelected}
                      onChange={handleToggleSelectAll}
                      disabled={allFilteredSelectable.length === 0 || isSubmitting}
                      className="w-4 h-4 rounded text-blue-600 border-slate-300 focus:ring-blue-500 cursor-pointer"
                    />
                    <span>Arquivo / Condomínio</span>
                  </div>
                  <div className="col-span-1 text-right">2.1.1 Sal.</div>
                  <div className="col-span-1 text-right">2.1.14 VA</div>
                  <div className="col-span-1 text-right">2.1.12 VT</div>
                  <div className="col-span-2 text-right">Total Líquido</div>
                  <div className="col-span-2 text-center">Status</div>
                  <div className="col-span-1 text-right">Ações</div>
                </div>

                {/* Linhas */}
                <div className="divide-y divide-slate-100">
                  {filteredDocs.length === 0 ? (
                    <div className="p-10 text-center text-xs text-slate-500">
                      Nenhuma folha encontrada para os filtros aplicados.
                    </div>
                  ) : (
                    filteredDocs.map((doc) => {
                      const calc = computedMap.get(doc.id)!;
                      const isExpanded = Boolean(expandedIds[doc.id]);
                      const isEditing = editingId === doc.id;
                      const isDuplicate = Boolean(doc.condominioId && duplicateCondoIds.has(doc.condominioId));
                      const launchReady = isDocLaunchReady(doc);
                      const apropriacoesPreview = buildApropriacoesForDoc(doc);

                      return (
                        <div key={doc.id} className="transition-colors hover:bg-slate-50/50">
                          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 lg:gap-2 px-4 py-3.5 items-center">
                            {/* Checkbox + Arquivo + Seletor de Condomínio */}
                            <div className="lg:col-span-4 flex items-start gap-2.5 min-w-0">
                              <input
                                type="checkbox"
                                checked={doc.selected && launchReady}
                                disabled={!launchReady || isSubmitting}
                                onChange={() => handleToggleSelectOne(doc.id)}
                                className="mt-1 w-4 h-4 rounded text-blue-600 border-slate-300 focus:ring-blue-500 cursor-pointer disabled:opacity-40 shrink-0"
                              />
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="text-xs font-bold text-slate-900 truncate" title={doc.fileName}>
                                    {doc.fileName}.pdf
                                  </span>
                                  {calc.hasManualOverride && (
                                    <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                                      Editado
                                    </span>
                                  )}
                                  {calc.decimoTerceiro > 0 && (
                                    <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-sky-50 text-sky-700 border border-sky-200">
                                      2.1.3{' '}
                                      {calc.decimoTerceiroTipo === 'adiantamento'
                                        ? '13º Adiant.'
                                        : calc.decimoTerceiroTipo === 'segunda_parcela'
                                        ? '13º 2ª Parc.'
                                        : '13º'}
                                      : {formatBrl(calc.decimoTerceiro)}
                                    </span>
                                  )}
                                </div>

                                <div className="flex items-center gap-1.5">
                                  <Building2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                  <select
                                    value={doc.condominioId}
                                    disabled={isSubmitting || doc.statusEnvio === 'sucesso'}
                                    onChange={(e) => handleAssignCondominio(doc.id, e.target.value)}
                                    className={`w-full max-w-[270px] px-2 py-1 text-[11px] rounded-lg border focus:outline-none focus:ring-2 focus:ring-blue-500 ${
                                      doc.condominioId
                                        ? 'bg-white border-slate-200 text-slate-800 font-medium'
                                        : 'bg-amber-50 border-amber-300 text-amber-900 font-semibold'
                                    }`}
                                  >
                                    <option value="">— Selecionar condomínio —</option>
                                    {condominios.map((c) => (
                                      <option key={c.id} value={c.id}>
                                        {c.nome}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              </div>
                            </div>

                            {/* Valores de Rateio */}
                            <div className="lg:col-span-1 flex lg:block justify-between text-xs font-mono tabular-nums lg:text-right">
                              <span className="lg:hidden text-slate-500 font-sans">2.1.1 Salários:</span>
                              <span
                                className={
                                  calc.isSalarioNegativo
                                    ? 'text-rose-700 font-bold'
                                    : calc.salario > 0
                                    ? 'text-slate-700'
                                    : 'text-slate-400'
                                }
                              >
                                {doc.result
                                  ? calc.salario === 0 && calc.decimoTerceiro > 0
                                    ? 'Ausente'
                                    : formatBrl(calc.salario)
                                  : '—'}
                              </span>
                            </div>

                            <div className="lg:col-span-1 flex lg:block justify-between text-xs font-mono tabular-nums lg:text-right">
                              <span className="lg:hidden text-slate-500 font-sans">2.1.14 Vale Alim.:</span>
                              <span className={calc.alimentacao > 0 ? 'text-slate-700' : 'text-slate-400'}>
                                {doc.result ? (calc.alimentacao > 0 ? formatBrl(calc.alimentacao) : 'Ausente') : '—'}
                              </span>
                            </div>

                            <div className="lg:col-span-1 flex lg:block justify-between text-xs font-mono tabular-nums lg:text-right">
                              <span className="lg:hidden text-slate-500 font-sans">2.1.12 Vale Transp.:</span>
                              <span className={calc.transporte > 0 ? 'text-slate-700' : 'text-slate-400'}>
                                {doc.result ? (calc.transporte > 0 ? formatBrl(calc.transporte) : 'Ausente') : '—'}
                              </span>
                            </div>

                            <div className="lg:col-span-2 flex lg:block justify-between text-xs font-mono font-bold tabular-nums lg:text-right text-slate-900">
                              <span className="lg:hidden text-slate-500 font-sans font-normal">Total Líquido:</span>
                              <span>{doc.result ? formatBrl(calc.totalRateio) : '—'}</span>
                            </div>

                            {/* Status Badge */}
                            <div className="lg:col-span-2 flex lg:justify-center">
                              {doc.statusEnvio === 'sucesso' ? (
                                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  <span>Lançado #{doc.idGerado}</span>
                                </span>
                              ) : doc.statusEnvio === 'enviando' ? (
                                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  <span>Enviando...</span>
                                </span>
                              ) : doc.statusEnvio === 'erro' ? (
                                <span
                                  title={doc.respostaApi}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200"
                                >
                                  <XCircle className="w-3.5 h-3.5" />
                                  <span>Erro API</span>
                                </span>
                              ) : !doc.result ? (
                                <span
                                  title={doc.error}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200"
                                >
                                  <XCircle className="w-3.5 h-3.5" />
                                  <span>Erro leitura</span>
                                </span>
                              ) : calc.isSalarioNegativo ? (
                                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200">
                                  <AlertTriangle className="w-3.5 h-3.5" />
                                  <span>Salário negativo</span>
                                </span>
                              ) : !doc.condominioId ? (
                                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                                  <AlertTriangle className="w-3.5 h-3.5" />
                                  <span>Sem condomínio</span>
                                </span>
                              ) : isDuplicate ? (
                                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                                  <AlertTriangle className="w-3.5 h-3.5" />
                                  <span>Duplicado</span>
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-emerald-50/70 text-emerald-700 border border-emerald-200/80">
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  <span>Pronto</span>
                                </span>
                              )}
                            </div>

                            {/* Ações */}
                            <div className="lg:col-span-1 flex items-center justify-end gap-1">
                              {doc.result && doc.statusEnvio !== 'sucesso' && (
                                <button
                                  type="button"
                                  onClick={() => handleStartEdit(doc)}
                                  disabled={isSubmitting}
                                  title={
                                    cadastrarComLiquidacao
                                      ? 'Ajustar valores, vencimento e liquidação'
                                      : 'Ajustar valores ou vencimento'
                                  }
                                  className="p-1.5 rounded-lg text-slate-500 hover:text-blue-600 hover:bg-blue-50 transition-colors cursor-pointer"
                                >
                                  <Edit2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedIds((prev) => ({ ...prev, [doc.id]: !prev[doc.id] }))
                                }
                                title="Ver rateio contábil e rubricas"
                                className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
                              >
                                {isExpanded ? (
                                  <ChevronUp className="w-4 h-4" />
                                ) : (
                                  <ChevronDown className="w-4 h-4" />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRemoveDoc(doc.id)}
                                disabled={isSubmitting}
                                title="Remover do lote"
                                className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>

                          {/* Erro de leitura ou erro da API */}
                          {(doc.error || doc.statusEnvio === 'erro') && (
                            <div className="mx-4 mb-3 px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-[11px] text-rose-800">
                              {doc.error || doc.respostaApi}
                            </div>
                          )}

                          {/* Painel Expandido: Rateio Contábil + Edição Inline + Rubricas */}
                          {isExpanded && doc.result && (
                            <div className="px-4 pb-4 pt-1 bg-slate-50/70 border-t border-slate-100 space-y-4">
                              {/* Edição Inline de Valores */}
                              {isEditing && (
                                <div className="bg-white border border-blue-200 rounded-xl p-3.5 space-y-3">
                                  <div className="flex items-center justify-between">
                                    <span className="text-xs font-bold text-blue-900">
                                      {cadastrarComLiquidacao
                                        ? 'Ajuste manual de valores, vencimento e liquidação'
                                        : 'Ajuste manual de valores e vencimento'}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => setEditingId(null)}
                                      className="text-slate-400 hover:text-slate-600 cursor-pointer"
                                    >
                                      <X className="w-4 h-4" />
                                    </button>
                                  </div>
                                  <div
                                    className={`grid grid-cols-2 gap-2.5 ${
                                      calc.hasDecimoTerceiro || doc.decimoTerceiroOverride !== undefined
                                        ? 'sm:grid-cols-5'
                                        : 'sm:grid-cols-4'
                                    }`}
                                  >
                                    <div>
                                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                                        2.1.1 Salários (R$)
                                      </label>
                                      <input
                                        type="text"
                                        value={editSalario}
                                        onChange={(e) => setEditSalario(e.target.value)}
                                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg font-mono"
                                      />
                                    </div>
                                    <div>
                                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                                        2.1.14 Vale Alim. (R$)
                                      </label>
                                      <input
                                        type="text"
                                        value={editAlimentacao}
                                        onChange={(e) => setEditAlimentacao(e.target.value)}
                                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg font-mono"
                                      />
                                    </div>
                                    <div>
                                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                                        2.1.12 Vale Transp. (R$)
                                      </label>
                                      <input
                                        type="text"
                                        value={editTransporte}
                                        onChange={(e) => setEditTransporte(e.target.value)}
                                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg font-mono"
                                      />
                                    </div>
                                    {(calc.hasDecimoTerceiro || doc.decimoTerceiroOverride !== undefined) && (
                                      <div>
                                        <label className="block text-[11px] font-medium text-sky-700 mb-1">
                                          2.1.3 13º Salário (R$)
                                        </label>
                                        <input
                                          type="text"
                                          value={editDecimoTerceiro}
                                          onChange={(e) => setEditDecimoTerceiro(e.target.value)}
                                          className="w-full px-2.5 py-1.5 text-xs border border-sky-300 rounded-lg font-mono"
                                        />
                                      </div>
                                    )}
                                    <div>
                                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                                        {cadastrarComLiquidacao
                                          ? 'Vencimento e liquidação'
                                          : 'Vencimento individual'}
                                      </label>
                                      <input
                                        type="date"
                                        value={editVencimento}
                                        onChange={(e) => setEditVencimento(e.target.value)}
                                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg"
                                      />
                                    </div>
                                  </div>
                                  <div className="flex justify-end gap-2">
                                    <button
                                      type="button"
                                      onClick={() => setEditingId(null)}
                                      className="px-3 py-1.5 text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                                    >
                                      Cancelar
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleSaveEdit(doc.id)}
                                      className="px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                                    >
                                      <Check className="w-3.5 h-3.5" />
                                      <span>Salvar ajuste</span>
                                    </button>
                                  </div>
                                </div>
                              )}

                              {/* Conferência do 13º Salário (Bruto - Deduções 13º = Líquido) */}
                              {calc.hasDecimoTerceiro && (
                                <div className="bg-sky-50/70 border border-sky-200 rounded-xl p-3.5 space-y-2.5">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex items-center gap-2">
                                      <span className="text-[11px] font-bold text-sky-900 uppercase tracking-wider">
                                        Conferência do 13º Salário
                                      </span>
                                      <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-white text-sky-800 border border-sky-200">
                                        {calc.decimoTerceiroTipo === 'adiantamento'
                                          ? '1ª Parcela · Adiantamento (sem deduções)'
                                          : '2ª Parcela · Valor Líquido'}
                                      </span>
                                    </div>
                                    {calc.isFolhaExclusiva13 &&
                                      (Math.abs(calc.diferencaConferencia13) < 0.01 ? (
                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                          <CheckCircle2 className="w-3 h-3" />
                                          Conferido com Salário Líquido da folha
                                        </span>
                                      ) : (
                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                                          <AlertTriangle className="w-3 h-3" />
                                          Diferença de {formatBrl(calc.diferencaConferencia13)} vs Líquido da folha
                                        </span>
                                      ))}
                                  </div>

                                  {calc.decimoTerceiroItens.length > 0 && (
                                    <div className="bg-white/90 border border-sky-100 rounded-lg divide-y divide-sky-100/80 text-xs">
                                      {calc.decimoTerceiroItens.map((item, idx) => (
                                        <div
                                          key={`${item.rubrica}_${idx}`}
                                          className="px-3 py-1.5 flex items-center justify-between gap-2"
                                        >
                                          <div className="flex items-center gap-2 min-w-0">
                                            <span className="font-mono text-[11px] text-slate-400">
                                              {item.rubrica}
                                            </span>
                                            <span className="text-slate-700 truncate">{item.descricao}</span>
                                          </div>
                                          <span
                                            className={`font-mono font-semibold tabular-nums shrink-0 ${
                                              item.categoria === 'deducao'
                                                ? 'text-rose-700'
                                                : 'text-sky-800'
                                            }`}
                                          >
                                            {item.categoria === 'deducao' ? '− ' : '+ '}
                                            {formatBrl(item.valor)}
                                          </span>
                                        </div>
                                      ))}
                                      <div className="px-3 py-2 bg-sky-50/60 flex flex-wrap items-center justify-between gap-2 font-semibold">
                                        <span className="text-[11px] text-sky-900">
                                          Bruto: {formatBrl(calc.decimoTerceiroBruto)}
                                          {calc.decimoTerceiroDeducoes > 0
                                            ? ` · Deduções 13º: − ${formatBrl(calc.decimoTerceiroDeducoes)}`
                                            : ''}
                                        </span>
                                        <span className="font-mono text-sky-950 tabular-nums">
                                          Líquido 13º (2.1.3): {formatBrl(calc.decimoTerceiro)}
                                        </span>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              )}

                              {/* Prévia da Apropriação Contábil (espelho do lançamento Superlógica) */}
                              <div className="bg-white border border-slate-200 rounded-xl p-3.5 space-y-2.5">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="text-[11px] font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                                    <Layers className="w-3.5 h-3.5 text-blue-600" />
                                    Apropriação Contábil ({apropriacoesPreview.length})
                                  </span>
                                  <span className="text-[11px] text-slate-500">
                                    {fornecedorGlobal || 'Folha de Pagamento'} · {getFormaPagamentoNome(formaPagamentoGlobal)} · Venc:{' '}
                                    {(doc.vencimentoOverride || vencimentoGlobal).split('-').reverse().join('/')}
                                    {cadastrarComLiquidacao && (
                                      <>
                                        {' '}· Liq:{' '}
                                        {(doc.vencimentoOverride || dataLiquidacaoGlobal || vencimentoGlobal)
                                          .split('-')
                                          .reverse()
                                          .join('/')}
                                      </>
                                    )}{' '}
                                    · Doc: {salarioRefFull}
                                  </span>
                                </div>

                                <div className="divide-y divide-slate-100">
                                  {apropriacoesPreview.map((ap) => {
                                    const pct =
                                      calc.totalRateio > 0
                                        ? ((Number(ap.valor) / calc.totalRateio) * 100).toFixed(1)
                                        : '0.0';
                                    return (
                                      <div
                                        key={`${ap.conta}_${ap.complemento}`}
                                        className="py-2 flex items-center justify-between gap-3 text-xs"
                                      >
                                        <div>
                                          <div className="flex items-center gap-2">
                                            <span className="font-mono font-bold text-slate-900">
                                              {ap.conta}
                                            </span>
                                            <span className="font-medium text-slate-800">{ap.descricao}</span>
                                            <span className="px-1.5 py-0.5 text-[10px] rounded bg-slate-100 text-slate-600">
                                              Ordinário
                                            </span>
                                          </div>
                                          <span className="text-[11px] text-slate-500">
                                            {ap.complemento || (
                                              <span className="italic text-slate-400">Sem complemento</span>
                                            )}
                                          </span>
                                        </div>
                                        <div className="text-right font-mono tabular-nums">
                                          <div className="font-bold text-slate-900">
                                            {formatBrl(Number(ap.valor))}
                                          </div>
                                          <div className="text-[10px] text-slate-400">{pct}%</div>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>

                              {/* Rubricas Extraídas para Auditoria */}
                              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                                <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-[11px]">
                                  <span className="font-bold text-slate-700 uppercase tracking-wider">
                                    Rubricas Extraídas ({doc.result.rows.length})
                                  </span>
                                  <span className="font-mono text-slate-600">
                                    Salário Líquido Folha:{' '}
                                    <strong className="text-slate-900">
                                      {doc.result.totals['Salário Líquido Total'] || 'Não localizado'}
                                    </strong>
                                  </span>
                                </div>
                                <div className="max-h-56 overflow-y-auto">
                                  <table className="w-full text-left text-xs">
                                    <thead className="bg-slate-50/70 text-[10px] text-slate-500 uppercase sticky top-0">
                                      <tr>
                                        <th className="px-3 py-1.5">Rubrica</th>
                                        <th className="px-3 py-1.5">Descrição</th>
                                        <th className="px-3 py-1.5 text-right">Rendimentos</th>
                                        <th className="px-3 py-1.5 text-right">Descontos</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100">
                                      {doc.result.rows.map((r, idx) => {
                                        const dn = normalizeText(r.Descrição);
                                        const isAlim = dn.includes('alimentacao') || dn.includes('cesta');
                                        const isTrans = dn.includes('transporte') && !r.Descrição.includes('%');
                                        const is13 = classify13thRow(r) !== 'none';
                                        const rowTone = is13
                                          ? 'text-blue-700 bg-blue-50/40 font-medium'
                                          : isAlim
                                          ? 'text-rose-700 bg-rose-50/40 font-medium'
                                          : isTrans
                                          ? 'text-emerald-700 bg-emerald-50/40 font-medium'
                                          : 'text-slate-700';

                                        return (
                                          <tr key={`${r.Rubrica}_${idx}`} className={rowTone}>
                                            <td className="px-3 py-1.5 font-mono">{r.Rubrica}</td>
                                            <td className="px-3 py-1.5">{r.Descrição}</td>
                                            <td className="px-3 py-1.5 text-right font-mono">{r.Rendimentos}</td>
                                            <td className="px-3 py-1.5 text-right font-mono">{r.Descontos}</td>
                                          </tr>
                                        );
                                      })}
                                    </tbody>
                                  </table>
                                </div>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Barra Flutuante de Envio (acompanha a rolagem para alterar data e lançar sem voltar ao topo) */}
              <div className="sticky bottom-3 z-30 bg-white/95 backdrop-blur-md rounded-2xl border border-slate-200/90 shadow-xl px-4 py-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-slate-600">
                  <div className="flex items-center gap-1.5 tabular-nums">
                    <strong className="text-slate-900 text-sm">{selectedReadyDocs.length}</strong>
                    <span>
                      {selectedReadyDocs.length === 1 ? 'folha selecionada' : 'folhas selecionadas'}
                    </span>
                    {selectedReadyDocs.length > 0 && (
                      <>
                        <span className="text-slate-300" aria-hidden="true">·</span>
                        <span className="font-mono font-bold text-slate-900">
                          {formatBrl(selectedReadyTotal)}
                        </span>
                      </>
                    )}
                  </div>

                  <span className="hidden sm:inline text-slate-300" aria-hidden="true">|</span>

                  <div className="flex items-center gap-1.5">
                    <label
                      htmlFor="folha-floating-vencimento"
                      className="text-[11px] font-semibold text-slate-600 whitespace-nowrap"
                    >
                      Vencimento:
                    </label>
                    <input
                      id="folha-floating-vencimento"
                      type="date"
                      value={vencimentoGlobal}
                      disabled={isSubmitting}
                      onChange={(e) => {
                        setDueDateTouched(true);
                        setVencimentoGlobal(e.target.value);
                        setDataEmissaoGlobal(e.target.value);
                        setDataLiquidacaoGlobal(e.target.value);
                      }}
                      className="px-2.5 py-1.5 text-xs font-medium bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-600 focus:bg-white focus:outline-none text-slate-800 disabled:opacity-50"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={handleExportBatchExcel}
                    disabled={extractedDocs.length === 0 || isSubmitting}
                    className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-50 rounded-xl inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                    <span>Exportar Excel</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleRequestLaunch}
                    disabled={selectedReadyDocs.length === 0 || isSubmitting}
                    className="px-5 py-2 text-xs sm:text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 rounded-xl shadow-xs inline-flex items-center gap-2 transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
                  >
                    {isSubmitting ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>
                          Lançando ({submitProgress.done}/{submitProgress.total})...
                        </span>
                      </>
                    ) : (
                      <>
                        <Send className="w-4 h-4" />
                        <span>Lançar na Superlógica ({selectedReadyDocs.length})</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* ===================================================================== */}
      {/* ABA 2: CLASSIFICAÇÃO (IMPRESSÃO PDF) — Separada dos Lançamentos       */}
      {/* ===================================================================== */}
      {activeSubTab === 'classificacao' && (
        <div className="space-y-5">
          {/* Barra de Ferramentas da Classificação */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-slate-600">
              <strong className="text-slate-900">{pdfEligibleDocs.length}</strong>{' '}
              {pdfEligibleDocs.length === 1 ? 'folha pronta' : 'folhas prontas'} para geração do carimbo{' '}
              <strong className="text-slate-900">EBAC - Classificação</strong> em A4 (125mm × 220mm)
              {pdfIgnoredDocs.length > 0 && (
                <span className="text-slate-500">
                  {' '}· <strong className="text-slate-700">{pdfIgnoredDocs.length}</strong>{' '}
                  {pdfIgnoredDocs.length === 1 ? 'ignorada' : 'ignoradas'} (somente 13º)
                </span>
              )}
              .
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowWindowsSearch((v) => !v)}
                className={`px-3 py-2 text-xs font-semibold rounded-xl border inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                  showWindowsSearch
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                <FolderSearch className="w-4 h-4" />
                <span>Pesquisa Windows</span>
              </button>

              <button
                type="button"
                onClick={handleExportBatchExcel}
                disabled={extractedDocs.length === 0}
                className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-xl inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                <span>Excel Consolidado</span>
              </button>

              <button
                type="button"
                onClick={handleExportBatchPdf}
                disabled={pdfEligibleDocs.length === 0}
                className="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-300 rounded-xl shadow-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:cursor-not-allowed"
              >
                <Download className="w-4 h-4" />
                <span>
                  {pdfEligibleDocs.length > 1
                    ? `Baixar PDF em Lote (${pdfEligibleDocs.length} págs)`
                    : 'Baixar PDF de Classificação'}
                </span>
              </button>
            </div>
          </div>

          {/* Utilitário Auxiliar: Gerador de Pesquisa do Windows */}
          {showWindowsSearch && (
            <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Gerador de Pesquisa do Windows</h3>
                  <p className="text-xs text-slate-500">
                    Cole um código de condomínio por linha (ex: 003, 009, 011) para gerar o filtro de busca no Explorer.
                  </p>
                </div>
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={windowsIncludePdf}
                    onChange={(e) => setWindowsIncludePdf(e.target.checked)}
                    className="w-4 h-4 rounded text-blue-600 border-slate-300 focus:ring-blue-500 cursor-pointer"
                  />
                  <span>Incluir .pdf</span>
                </label>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <textarea
                  rows={4}
                  value={windowsCodesInput}
                  onChange={(e) => setWindowsCodesInput(e.target.value)}
                  placeholder={'003\n009\n011'}
                  className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:bg-white focus:outline-none text-slate-800"
                />

                <div className="flex flex-col justify-between bg-slate-50 border border-slate-200 rounded-xl p-3 gap-2">
                  <div className="text-xs font-mono text-slate-800 break-all min-h-[56px]">
                    {windowsSearchOutput || (
                      <span className="text-slate-400">003.pdf OR 009.pdf OR 011.pdf</span>
                    )}
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={!windowsSearchOutput}
                      onClick={() => void handleCopyWindowsQuery()}
                      className="px-3 py-1.5 text-xs font-semibold bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-white rounded-lg inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      {copiedWindowsQuery ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                          <span>Copiado!</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copiar pesquisa</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Sub-abas da Classificação: Disponíveis para PDF vs Ignorados (somente 13º) */}
          {extractedDocs.length > 0 && (
            <div className="flex items-center justify-between gap-3">
              <div className="inline-flex p-1 bg-slate-100 rounded-xl border border-slate-200/80 gap-1">
                <button
                  type="button"
                  onClick={() => setClassificacaoViewTab('disponiveis')}
                  className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                    classificacaoViewTab === 'disponiveis'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <span>Disponíveis para PDF</span>
                  <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-indigo-50 text-indigo-700 tabular-nums">
                    {pdfEligibleDocs.length}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setClassificacaoViewTab('ignorados')}
                  className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                    classificacaoViewTab === 'ignorados'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <span>Ignorados</span>
                  <span
                    className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold tabular-nums ${
                      pdfIgnoredDocs.length > 0
                        ? 'bg-slate-200 text-slate-800'
                        : 'bg-slate-200/60 text-slate-500'
                    }`}
                  >
                    {pdfIgnoredDocs.length}
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* Prévia dos Cards de Classificação (espelho do bloco EBAC - Classificação) */}
          {extractedDocs.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-2">
              <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
                <Printer className="w-6 h-6" />
              </div>
              <h3 className="text-sm font-semibold text-slate-800">
                Nenhuma folha carregada para classificação
              </h3>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Envie um ou mais PDFs Nasajon na área acima para visualizar o bloco de classificação e baixar o PDF A4 pronto para impressão.
              </p>
            </div>
          ) : classificacaoViewTab === 'disponiveis' ? (
            pdfEligibleDocs.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-2">
                <div className="w-11 h-11 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
                  <Printer className="w-5 h-5" />
                </div>
                <h3 className="text-sm font-semibold text-slate-800">
                  Nenhuma folha disponível para geração de PDF
                </h3>
                <p className="text-xs text-slate-500 max-w-md mx-auto">
                  As folhas carregadas possuem apenas 13º salário e foram movidas para a aba{' '}
                  <button
                    type="button"
                    onClick={() => setClassificacaoViewTab('ignorados')}
                    className="font-semibold text-blue-600 hover:underline cursor-pointer"
                  >
                    Ignorados ({pdfIgnoredDocs.length})
                  </button>
                  .
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {pdfEligibleDocs.map((doc) => {
                  const calc = computedMap.get(doc.id)!;
                  const showRubricas = Boolean(expandedRubricasPdf[doc.id]);

                  return (
                    <div
                      key={doc.id}
                      className={`bg-white rounded-2xl border shadow-2xs overflow-hidden flex flex-col ${
                        calc.isSalarioNegativo
                          ? 'border-rose-300 ring-1 ring-rose-200'
                          : 'border-slate-200'
                      }`}
                    >
                      <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <h4 className="text-xs font-bold text-slate-900 truncate" title={doc.fileName}>
                              {doc.fileName}.pdf
                            </h4>
                            {calc.decimoTerceiro > 0 && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-sky-50 text-sky-700 border border-sky-200">
                                {calc.decimoTerceiroTipo === 'adiantamento'
                                  ? '13º Adiantamento'
                                  : calc.decimoTerceiroTipo === 'segunda_parcela'
                                  ? '13º 2ª Parcela'
                                  : '13º Salário'}
                              </span>
                            )}
                          </div>
                          {doc.condominioNome && (
                            <p className="text-[11px] text-slate-500 truncate">{doc.condominioNome}</p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemoveDoc(doc.id)}
                          title="Remover"
                          className="p-1 text-slate-400 hover:text-rose-600 rounded-md cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      {/* Espelho Visual do Carimbo EBAC - Classificação */}
                      <div className="p-4 flex-1 flex flex-col justify-between space-y-3">
                        <div className="border border-slate-900 rounded-xs text-[12px] text-slate-950 font-sans bg-white">
                          <div className="px-2.5 py-1 border-b border-slate-300 text-[11px]">
                            EBAC - Classificação
                          </div>

                          <div className="px-2.5 py-1.5 border-b border-slate-900 space-y-0.5">
                            <div className="font-bold">Salários</div>
                            <div className="flex items-center justify-between tabular-nums">
                              <span>Ref.:  {salarioRef || 'Ausente'}</span>
                              <span className="flex items-center gap-2">
                                <span>R$</span>
                                <span className={calc.isSalarioNegativo ? 'text-rose-700 font-bold' : ''}>
                                  {calc.isSalarioNegativo
                                    ? calc.salario.toLocaleString('pt-BR', {
                                        minimumFractionDigits: 2,
                                        maximumFractionDigits: 2,
                                      })
                                    : formatPdfCurrencyDisplay(calc.salario)}
                                </span>
                              </span>
                            </div>
                          </div>

                          <div className="px-2.5 py-1.5 border-b border-slate-900 space-y-0.5">
                            <div className="font-bold">Vale Alimentação</div>
                            <div className="flex items-center justify-between tabular-nums">
                              <span>Ref.:  {beneficioRef || 'Ausente'}</span>
                              <span className="flex items-center gap-2">
                                <span>R$</span>
                                <span>{formatPdfCurrencyDisplay(calc.alimentacao)}</span>
                              </span>
                            </div>
                          </div>

                          <div
                            className={`px-2.5 py-1.5 space-y-0.5 ${
                              calc.decimoTerceiro > 0 ? 'border-b border-slate-900' : ''
                            }`}
                          >
                            <div className="font-bold">Vale Transporte</div>
                            <div className="flex items-center justify-between tabular-nums">
                              <span>Ref.:  {beneficioRef || 'Ausente'}</span>
                              <span className="flex items-center gap-2">
                                <span>R$</span>
                                <span>{formatPdfCurrencyDisplay(calc.transporte)}</span>
                              </span>
                            </div>
                          </div>

                          {calc.decimoTerceiro > 0 && (
                            <div className="px-2.5 py-1.5 space-y-0.5">
                              <div className="font-bold">13º Salário</div>
                              <div className="flex items-center justify-between tabular-nums">
                                <span>Ref.:  {salarioRef || 'Ausente'}</span>
                                <span className="flex items-center gap-2">
                                  <span>R$</span>
                                  <span>{formatPdfCurrencyDisplay(calc.decimoTerceiro)}</span>
                                </span>
                              </div>
                            </div>
                          )}
                        </div>

                        <div className="flex items-center justify-between text-[11px] text-slate-500">
                          <span>
                            Total Folha:{' '}
                            <strong className="font-mono text-slate-800">
                              {formatBrl(calc.rawSalarioLiquido)}
                            </strong>
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedRubricasPdf((prev) => ({
                                ...prev,
                                [doc.id]: !prev[doc.id],
                              }))
                            }
                            className="text-blue-600 hover:underline font-semibold cursor-pointer"
                          >
                            {showRubricas ? 'Ocultar rubricas' : `Rubricas (${doc.result?.rows.length || 0})`}
                          </button>
                        </div>

                        {showRubricas && doc.result && (
                          <div className="max-h-40 overflow-y-auto border border-slate-200 rounded-lg text-[11px]">
                            <table className="w-full text-left">
                              <tbody className="divide-y divide-slate-100">
                                {doc.result.rows.map((r, i) => (
                                  <tr key={`${r.Rubrica}_${i}`}>
                                    <td className="px-2 py-1 font-mono text-slate-500">{r.Rubrica}</td>
                                    <td className="px-2 py-1 text-slate-700 truncate max-w-[130px]" title={r.Descrição}>
                                      {r.Descrição}
                                    </td>
                                    <td className="px-2 py-1 text-right font-mono text-slate-800">
                                      {r.Rendimentos || (r.Descontos ? `-${r.Descontos}` : '')}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}

                        <div className="pt-2 border-t border-slate-100 flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleExportSinglePdf(doc)}
                            title="Baixar PDF de classificação A4"
                            className="flex-1 py-2 px-3 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold rounded-xl inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>Baixar PDF</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleExportSingleExcel(doc)}
                            className="py-2 px-3 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 text-xs font-semibold rounded-xl inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                            title="Baixar Excel individual com todas as rubricas"
                          >
                            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
                            <span>Excel</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : pdfIgnoredDocs.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-1.5">
              <h3 className="text-sm font-semibold text-slate-800">
                Nenhuma folha ignorada na emissão de PDF
              </h3>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Folhas que possuam exclusivamente 13º salário (sem Salário, Vale Alimentação e Vale Transporte) aparecem aqui apenas para informação.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
                As folhas abaixo contêm <strong className="text-slate-900">apenas 13º salário</strong> (sem Salário, Vale Alimentação ou Vale Transporte) e, por isso, não geram PDF de classificação. O lançamento na Superlógica permanece normalmente disponível na aba{' '}
                <strong className="text-slate-900">Lançamentos</strong>.
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {pdfIgnoredDocs.map((doc) => {
                  const calc = computedMap.get(doc.id)!;
                  const showRubricas = Boolean(expandedRubricasPdf[doc.id]);

                  return (
                    <div
                      key={doc.id}
                      className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden flex flex-col"
                    >
                      <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <h4 className="text-xs font-bold text-slate-900 truncate" title={doc.fileName}>
                              {doc.fileName}.pdf
                            </h4>
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-200 text-slate-700">
                              Sem PDF · Somente 13º
                            </span>
                          </div>
                          {doc.condominioNome && (
                            <p className="text-[11px] text-slate-500 truncate">{doc.condominioNome}</p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemoveDoc(doc.id)}
                          title="Remover"
                          className="p-1 text-slate-400 hover:text-rose-600 rounded-md cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="p-4 flex-1 flex flex-col justify-between space-y-3">
                        <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-2 text-xs">
                          <div className="flex items-center justify-between">
                            <span className="text-slate-500">Tipo detectado</span>
                            <span className="font-semibold text-sky-800">
                              {calc.decimoTerceiroTipo === 'adiantamento'
                                ? '13º Adiantamento'
                                : '13º Salário (2ª Parcela)'}
                            </span>
                          </div>
                          <div className="flex items-center justify-between">
                            <span className="text-slate-500">2.1.3 13º Salário</span>
                            <span className="font-mono font-bold text-slate-900">
                              {formatBrl(calc.decimoTerceiro)}
                            </span>
                          </div>
                          <div className="pt-2 border-t border-slate-200 text-[11px] text-slate-500">
                            PDF não disponibilizado por não haver Salário, Alimentação ou Transporte nesta folha.
                          </div>
                        </div>

                        <div className="flex items-center justify-between text-[11px] text-slate-500">
                          <span>
                            Total Folha:{' '}
                            <strong className="font-mono text-slate-800">
                              {formatBrl(calc.rawSalarioLiquido)}
                            </strong>
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedRubricasPdf((prev) => ({
                                ...prev,
                                [doc.id]: !prev[doc.id],
                              }))
                            }
                            className="text-blue-600 hover:underline font-semibold cursor-pointer"
                          >
                            {showRubricas ? 'Ocultar rubricas' : `Rubricas (${doc.result?.rows.length || 0})`}
                          </button>
                        </div>

                        {showRubricas && doc.result && (
                          <div className="max-h-40 overflow-y-auto border border-slate-200 rounded-lg text-[11px]">
                            <table className="w-full text-left">
                              <tbody className="divide-y divide-slate-100">
                                {doc.result.rows.map((r, i) => (
                                  <tr key={`${r.Rubrica}_${i}`}>
                                    <td className="px-2 py-1 font-mono text-slate-500">{r.Rubrica}</td>
                                    <td className="px-2 py-1 text-slate-700 truncate max-w-[130px]" title={r.Descrição}>
                                      {r.Descrição}
                                    </td>
                                    <td className="px-2 py-1 text-right font-mono text-slate-800">
                                      {r.Rendimentos || (r.Descontos ? `-${r.Descontos}` : '')}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}

                        <div className="pt-2 border-t border-slate-100 flex items-center justify-end">
                          <button
                            type="button"
                            onClick={() => handleExportSingleExcel(doc)}
                            className="py-2 px-3 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 text-xs font-semibold rounded-xl inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                            title="Baixar Excel individual com todas as rubricas"
                          >
                            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
                            <span>Excel</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Modal de Confirmação caso haja Condomínios Duplicados selecionados */}
      {showDuplicateConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs"
          onClick={() => setShowDuplicateConfirm(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-md w-full p-5 space-y-4"
          >
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Condomínios duplicados selecionados
                </h3>
                <p className="text-xs text-slate-600 mt-1">
                  Há mais de uma folha marcada para o mesmo condomínio. Deseja prosseguir com o lançamento de todas as selecionadas mesmo assim?
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowDuplicateConfirm(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl cursor-pointer"
              >
                Voltar e revisar
              </button>
              <button
                type="button"
                onClick={() => void executeBatchLaunch()}
                className="px-4 py-2 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 rounded-xl cursor-pointer"
              >
                Confirmar e lançar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
