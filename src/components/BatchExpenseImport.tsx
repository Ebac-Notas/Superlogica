import React, { useState, useRef, useEffect, lazy, Suspense } from 'react';
import * as XLSX from 'xlsx';
import {
  FileSpreadsheet,
  UploadCloud,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Download,
  Play,
  RotateCcw,
  ArrowRight,
  HelpCircle,
  FileText,
  ListOrdered,
  Layers,
  Building2,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  Info,
} from 'lucide-react';
import { ContaAnalitica, FavorecidoItem, ContaBancariaItem, CondominioItem, resolveGrupoSaldo } from '../types';

const DarfBatchImportView = lazy(() =>
  import('./DarfBatchImportView').then((m) => ({ default: m.DarfBatchImportView }))
);
const FgtsBatchImportView = lazy(() =>
  import('./FgtsBatchImportView').then((m) => ({ default: m.FgtsBatchImportView }))
);
import {
  submitDespesa,
  fetchFavorecidos,
  fetchContasBancarias,
  formatDataSuperlogica,
  resolveOrCreateFavorecidoId,
  ApropriacaoInputItem,
} from '../lib/superlogica';
import { PageHeader, SoftBadge } from './ui/DesignSystem';

export interface BatchApropriacao {
  contaCodigo: string;
  contaNome: string;
  complemento: string;
  valor: number;
  grupoSaldo: string;
}

export interface BatchDespesaItem {
  idTemp: string;
  grupoChave: string; // Chave de agrupamento local
  condominioId: string;
  condominioNome: string;
  fornecedorNome: string;
  favorecidoNome?: string;
  fornecedorId?: string;
  dataVencimento: string; // YYYY-MM-DD
  dataDocumento?: string; // YYYY-MM-DD
  dataLiquidacao?: string; // YYYY-MM-DD
  liquidado?: boolean;
  tipoDocumento: string; // ID numérico para API
  tipoDocumentoNome: string;
  numeroDocumento?: string;
  serieNota?: string;
  formaPagamentoId: string; // ID numérico para API
  formaPagamentoNome: string;
  contaBancariaId?: string;
  observacoes?: string;
  apropriacoes: BatchApropriacao[];
  valorTotal: number;
  // Status de validação
  statusValidacao: 'valido' | 'alerta' | 'invalido';
  erros: string[];
  // Status de envio
  statusEnvio: 'pendente' | 'enviando' | 'sucesso' | 'erro';
  respostaApi?: string;
  idGerado?: string;
}

interface BatchExpenseImportProps {
  sessionToken: string;
  activeCondominioId: string;
  activeCondominioNome: string;
  condominios?: CondominioItem[];
  contas: ContaAnalitica[];
  onExpenseCreated?: () => void;
  onNavigateToList?: () => void;
}

// Opções Oficiais com Nomes e IDs
export const FORMAS_PAGAMENTO_MAP: Record<string, { id: string; label: string }> = {
  boleto: { id: '0', label: 'Boleto' },
  pix: { id: '12', label: 'PIX' },
  'transferencia bancaria': { id: '8', label: 'Transferência Bancária' },
  transferencia: { id: '8', label: 'Transferência Bancária' },
  ted: { id: '8', label: 'Transferência Bancária (TED)' },
  doc: { id: '8', label: 'Transferência Bancária (DOC)' },
  cheque: { id: '1', label: 'Cheque' },
  dinheiro: { id: '2', label: 'Dinheiro' },
  'cartao de credito': { id: '3', label: 'Cartão de Crédito' },
  credito: { id: '3', label: 'Cartão de Crédito' },
  'cartao de debito': { id: '4', label: 'Cartão de Débito' },
  debito: { id: '4', label: 'Cartão de Débito' },
  'debito automatico': { id: '7', label: 'Débito Automático' },
  dctfweb: { id: '13', label: 'DCTFWeb' },
  outros: { id: '10', label: 'Outros' },
  outro: { id: '10', label: 'Outros' },
};

export const TIPOS_DOCUMENTO_MAP: Record<string, { id: string; label: string }> = {
  'nota fiscal': { id: '1', label: 'Nota Fiscal' },
  nf: { id: '1', label: 'Nota Fiscal' },
  'imposto / guia': { id: '2', label: 'Imposto' },
  imposto: { id: '2', label: 'Imposto' },
  guia: { id: '2', label: 'Imposto' },
  gps: { id: '2', label: 'Imposto' },
  darf: { id: '2', label: 'Imposto' },
  fatura: { id: '3', label: 'Fatura' },
  recibo: { id: '4', label: 'Recibo' },
  'cupom fiscal': { id: '5', label: 'Cupom Fiscal' },
  cupom: { id: '5', label: 'Cupom Fiscal' },
  'folha de pagamento': { id: '7', label: 'Folha de Pagamento' },
  folha: { id: '7', label: 'Folha de Pagamento' },
  outros: { id: '6', label: 'Outros' },
  outro: { id: '6', label: 'Outros' },
};

export const BatchExpenseImport: React.FC<BatchExpenseImportProps> = ({
  sessionToken,
  activeCondominioId,
  activeCondominioNome,
  condominios = [],
  contas = [],
  onExpenseCreated,
  onNavigateToList,
}) => {
  // Mode: 'excel' (Spreadsheet) vs 'darf_pdf' (DARF / DCTFWeb PDF) vs 'fgts_pdf' (FGTS Digital PDF)
  const [importMode, setImportMode] = useState<'excel' | 'darf_pdf' | 'fgts_pdf'>('excel');
  const [mountedModes, setMountedModes] = useState<{ darf_pdf: boolean; fgts_pdf: boolean }>({
    darf_pdf: false,
    fgts_pdf: false,
  });

  useEffect(() => {
    if (importMode === 'darf_pdf' && !mountedModes.darf_pdf) {
      setMountedModes((prev) => ({ ...prev, darf_pdf: true }));
    } else if (importMode === 'fgts_pdf' && !mountedModes.fgts_pdf) {
      setMountedModes((prev) => ({ ...prev, fgts_pdf: true }));
    }
  }, [importMode, mountedModes.darf_pdf, mountedModes.fgts_pdf]);

  // Config
  const [preValidarEmTela, setPreValidarEmTela] = useState<boolean>(true);
  const [cadastrarComLiquidacao, setCadastrarComLiquidacao] = useState<boolean>(false);
  const [dataLiquidacao, setDataLiquidacao] = useState<string>(
    new Date().toISOString().split('T')[0]
  );

  // States
  const [favorecidos, setFavorecidos] = useState<FavorecidoItem[]>([]);
  const [contasBancarias, setContasBancarias] = useState<ContaBancariaItem[]>([]);
  const [loadingContext, setLoadingContext] = useState<boolean>(true);

  // File parsing
  const [fileName, setFileName] = useState<string>('');
  const [items, setItems] = useState<BatchDespesaItem[]>([]);
  const [expandedRows, setExpandedRows] = useState<Record<string, boolean>>({});

  // Execution state
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [currentIndex, setCurrentIndex] = useState<number>(0);
  const [isFinished, setIsFinished] = useState<boolean>(false);
  const [dragActive, setDragActive] = useState<boolean>(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Load Favorecidos & Bank Accounts for Active Condominium
  useEffect(() => {
    let isMounted = true;
    const loadContext = async () => {
      setLoadingContext(true);
      try {
        const [favRes, cbRes] = await Promise.all([
          fetchFavorecidos(sessionToken, activeCondominioId),
          fetchContasBancarias(sessionToken, activeCondominioId),
        ]);
        if (isMounted) {
          if (favRes.favorecidos) setFavorecidos(favRes.favorecidos);
          if (cbRes.contasBancarias) setContasBancarias(cbRes.contasBancarias);
        }
      } catch (err) {
        console.warn('Erro ao carregar contexto para importação em lote:', err);
      } finally {
        if (isMounted) setLoadingContext(false);
      }
    };

    if (sessionToken && activeCondominioId) {
      loadContext();
    }

    return () => {
      isMounted = false;
    };
  }, [sessionToken, activeCondominioId]);

  // Normalize Brazilian currency strings or numbers
  const parseValorNumber = (val: any): number => {
    if (val === undefined || val === null || val === '') return 0;
    if (typeof val === 'number') return isNaN(val) ? 0 : val;
    let str = String(val).trim();
    // Remove currency symbols and non-numeric junk except dots, commas, minus
    str = str.replace(/[R$\s]/gi, '').trim();
    if (!str) return 0;

    // Handle Brazilian format: 1.234,56 or 1234,56 or 1234.56
    if (str.includes(',') && str.includes('.')) {
      if (str.lastIndexOf(',') > str.lastIndexOf('.')) {
        // 1.234,56 -> 1234.56
        str = str.replace(/\./g, '').replace(',', '.');
      } else {
        // 1,234.56 -> 1234.56
        str = str.replace(/,/g, '');
      }
    } else if (str.includes(',')) {
      // 1234,56 -> 1234.56
      str = str.replace(',', '.');
    }
    const num = parseFloat(str);
    return isNaN(num) ? 0 : num;
  };

  // Normalize date to YYYY-MM-DD
  const normalizeDateIso = (val: any): string => {
    if (!val) return new Date().toISOString().split('T')[0];
    if (val instanceof Date) {
      const y = val.getFullYear();
      const m = String(val.getMonth() + 1).padStart(2, '0');
      const d = String(val.getDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
    const str = String(val).trim();
    if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(str)) {
      const [d, m, y] = str.split('/');
      return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
    }
    if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(str)) {
      const [y, m, d] = str.split('-');
      return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
    }
    if (typeof val === 'number' || /^\d{5}$/.test(str)) {
      const num = Number(val);
      const jsDate = new Date((num - 25569) * 86400 * 1000);
      if (!isNaN(jsDate.getTime())) {
        const y = jsDate.getUTCFullYear();
        const m = String(jsDate.getUTCMonth() + 1).padStart(2, '0');
        const d = String(jsDate.getUTCDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
      }
    }
    return new Date().toISOString().split('T')[0];
  };

  // Convert key names from sheet (strip spaces, accents, special characters, asterisks, lowercase)
  const sanitizeKey = (key: string): string => {
    return key
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '') // remove accents
      .replace(/[^a-z0-9]/g, '');      // keep only alphanumeric
  };

  // Helper to extract field value with multiple alias candidates
  const getFieldValue = (
    cleanRow: Record<string, any>,
    possibleKeys: string[],
    defaultValue = ''
  ): any => {
    // 1. Direct match with normalized candidate key
    for (const pKey of possibleKeys) {
      const norm = sanitizeKey(pKey);
      if (
        cleanRow[norm] !== undefined &&
        cleanRow[norm] !== null &&
        String(cleanRow[norm]).trim() !== ''
      ) {
        return cleanRow[norm];
      }
    }
    return defaultValue;
  };

  // Known standard Superlógica account titles for accurate display
  const STANDARD_ACCOUNT_NAMES: Record<string, string> = {
    '2.8.1': 'INSS - Contribuintes Individuais',
    '2.8.2': 'INSS Retenção de NF (Cód. 1162)',
    '2.8.3': 'PIS/COFINS/CSLL Retido (Cód. 5952)',
    '2.8.4': 'IR Retido na Fonte (Cód. 1708)',
    '2.8.7': 'IR - Contribuintes Individuais',
    '2.1.5': 'Encargos Sociais',
    '2.1.6': 'FGTS',
    '2.1.8': 'Empréstimos Consignados',
    '2.1.1': 'Salários e Adiantamentos',
    '2.1.2': 'Energia Elétrica',
    '2.1.3': 'Água e Esgoto',
    '2.1.4': 'Gás',
  };

  // Map Forma de Pagamento name/number
  const resolveFormaPagamento = (val: any): { id: string; label: string } => {
    if (val === undefined || val === null || val === '') {
      return { id: '0', label: 'Boleto' };
    }
    const str = String(val).trim().toLowerCase();
    // Direct ID check
    if (str === '0') return { id: '0', label: 'Boleto' };
    if (str === '1') return { id: '1', label: 'Cheque' };
    if (str === '2') return { id: '2', label: 'Dinheiro' };
    if (str === '3') return { id: '3', label: 'Cartão de Crédito' };
    if (str === '4') return { id: '4', label: 'Cartão de Débito' };
    if (str === '7') return { id: '7', label: 'Débito Automático' };
    if (str === '8') return { id: '8', label: 'Transferência Bancária' };
    if (str === '9') return { id: '9', label: 'DOC / TED' };
    if (str === '12') return { id: '12', label: 'PIX' };
    if (str === '13') return { id: '13', label: 'DCTFWeb' };
    if (str === '10') return { id: '10', label: 'Outros' };

    // Text match
    const cleanStr = str.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    for (const [key, item] of Object.entries(FORMAS_PAGAMENTO_MAP)) {
      if (cleanStr.includes(key)) {
        return item;
      }
    }
    return { id: '0', label: String(val) || 'Boleto' };
  };

  // Map Tipo de Documento name/number
  const resolveTipoDocumento = (val: any): { id: string; label: string } => {
    if (val === undefined || val === null || val === '') {
      return { id: '1', label: 'Nota Fiscal' };
    }
    const str = String(val).trim().toLowerCase();
    if (str === '1') return { id: '1', label: 'Nota Fiscal' };
    if (str === '2') return { id: '2', label: 'Imposto' };
    if (str === '3') return { id: '3', label: 'Fatura' };
    if (str === '4') return { id: '4', label: 'Recibo' };
    if (str === '5') return { id: '5', label: 'Cupom Fiscal' };
    if (str === '6') return { id: '6', label: 'Outros' };
    if (str === '7') return { id: '7', label: 'Folha de Pagamento' };

    const cleanStr = str.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    for (const [key, item] of Object.entries(TIPOS_DOCUMENTO_MAP)) {
      if (cleanStr.includes(key)) {
        return item;
      }
    }
    return { id: '1', label: String(val) || 'Nota Fiscal' };
  };

  // Helper to intelligently resolve analytical account (avoiding synthetic macro codes like '2')
  const resolveContaAnalitica = (
    primaryVal: any,
    extraContexts: any[],
    contasList: ContaAnalitica[]
  ): { codigo: string; nome: string } => {
    const rawStr = String(primaryVal || '').trim();

    // Check if rawStr contains an explicit code like "2.8.2", "2.1.5", "2.8.1 - INSS", etc.
    const codeMatch = rawStr.match(/^(\d+(\.\d+)+)/);
    const extractedCode = codeMatch ? codeMatch[1] : '';

    // Filter to analytical accounts (non-synthetic)
    const analiticas = contasList.filter(
      (c) => c.tipo !== 'sintetica' && c.codigo !== '1' && c.codigo !== '2' && c.codigo !== '2.0' && c.codigo !== '2.1'
    );

    // 1. Direct code match in chart of accounts
    if (extractedCode && extractedCode.length >= 3) {
      const byCode = analiticas.find(
        (c) =>
          c.codigo.trim() === extractedCode ||
          c.codigo.replace(/\D/g, '') === extractedCode.replace(/\D/g, '')
      );
      if (byCode) return { codigo: byCode.codigo, nome: byCode.nome };

      // If not in active condo chart of accounts list, preserve the explicit code with standard or extracted label
      const stdName = STANDARD_ACCOUNT_NAMES[extractedCode] || rawStr.replace(extractedCode, '').replace(/^[\s\-.:]+/, '').trim() || `Conta ${extractedCode}`;
      return { codigo: extractedCode, nome: stdName };
    }

    // 2. Match rawStr directly against account code (if format like 2.8.2 or 282)
    if (rawStr && rawStr.length >= 3 && rawStr !== '2' && rawStr !== '1' && rawStr !== '2.0' && rawStr !== '2.1') {
      const byExactCode = analiticas.find((c) => c.codigo.trim().toLowerCase() === rawStr.toLowerCase());
      if (byExactCode) return { codigo: byExactCode.codigo, nome: byExactCode.nome };

      if (/^\d+(\.\d+)+$/.test(rawStr)) {
        const stdName = STANDARD_ACCOUNT_NAMES[rawStr] || `Conta ${rawStr}`;
        return { codigo: rawStr, nome: stdName };
      }

      const rawDigits = rawStr.replace(/\D/g, '');
      if (rawDigits.length >= 3) {
        const byDigits = analiticas.find((c) => c.codigo.replace(/\D/g, '') === rawDigits);
        if (byDigits) return { codigo: byDigits.codigo, nome: byDigits.nome };
      }
    }

    // 3. Match against account names using rawStr and all extraContexts (despesa, complemento, fornecedor, descricao)
    const searchTerms = [rawStr, ...extraContexts]
      .map((s) => String(s || '').trim())
      .filter(
        (s) =>
          s.length > 2 &&
          s.toLowerCase() !== 'despesas' &&
          s.toLowerCase() !== 'despesa' &&
          s !== '2' &&
          s !== '1'
      );

    for (const term of searchTerms) {
      const normTerm = term.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

      // Exact or partial name match
      const byName = analiticas.find((c) => {
        const cNomeNorm = c.nome.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        return (
          cNomeNorm === normTerm ||
          cNomeNorm.includes(normTerm) ||
          (normTerm.length >= 5 && normTerm.includes(cNomeNorm))
        );
      });
      if (byName) return { codigo: byName.codigo, nome: byName.nome };
    }

    // 4. Keyword fuzzy matching (e.g. agua -> 2.1.3, energia/luz -> 2.1.2, etc.)
    const combinedContext = [rawStr, ...extraContexts]
      .join(' ')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

    const keywordRules: { keywords: string[]; matchAccount: string }[] = [
      { keywords: ['agua', 'esgoto', 'sabesp', 'sanepar', 'copasa', 'cedae', 'embasa', 'saae', 'daae'], matchAccount: 'agua' },
      { keywords: ['energia', 'eletrica', 'luz', 'enel', 'cemig', 'copel', 'cpfl', 'light', 'eletrobras', 'coelba', 'neoenergia', 'edp'], matchAccount: 'energia' },
      { keywords: ['gas', 'comgas', 'ultragaz', 'supergasbras', 'liquigas', 'copagaz', 'nacional gas'], matchAccount: 'gas' },
      { keywords: ['elevador', 'elevadores', 'otis', 'atlas', 'schindler', 'thyssen', 'tk elevator', 'orona'], matchAccount: 'elevador' },
      { keywords: ['limpeza', 'conservacao', 'material de limpeza', 'produtos de limpeza'], matchAccount: 'limpeza' },
      { keywords: ['seguranca', 'portaria', 'vigilancia', 'monitoramento', 'alarme', 'cameras', 'cftv'], matchAccount: 'seguranca' },
      { keywords: ['honorario', 'advocacia', 'advogado', 'juridico', 'contabilidade', 'contabil', 'auditoria', 'sindico', 'administracao'], matchAccount: 'honorario' },
      { keywords: ['manutencao', 'reparo', 'conserto', 'instalacao', 'pintura', 'hidraulica', 'eletrica', 'portao', 'bomba'], matchAccount: 'manutencao' },
      { keywords: ['seguro', 'apolice', 'porto seguro', 'tokio marine', 'allianz', 'bradesco seguro', 'sulamerica', 'sompo', 'mapfre'], matchAccount: 'seguro' },
      { keywords: ['tarifa', 'bancaria', 'taxa bancaria', 'cobranca', 'ted', 'pix', 'manutencao conta', 'extrato'], matchAccount: 'bancaria' },
      { keywords: ['telefone', 'internet', 'telefonia', 'vivo', 'claro', 'tim', 'oi', 'embratel'], matchAccount: 'telefone' },
    ];

    for (const rule of keywordRules) {
      if (rule.keywords.some((kw) => combinedContext.includes(kw))) {
        const found = analiticas.find((c) => {
          const cNomeNorm = c.nome.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
          return cNomeNorm.includes(rule.matchAccount) || rule.keywords.some((kw) => cNomeNorm.includes(kw));
        });
        if (found) return { codigo: found.codigo, nome: found.nome };
      }
    }

    // 5. Fallback: return the first available analytical expense account (starting with 2) or '2.1.1'
    const defaultAnalitica = analiticas.find((c) => c.codigo.startsWith('2')) || analiticas[0];
    if (defaultAnalitica) {
      return { codigo: defaultAnalitica.codigo, nome: defaultAnalitica.nome };
    }

    return { codigo: '2.1.1', nome: 'Despesas Gerais' };
  };

  // Resolve Condominio by ID, CNPJ, Código or Name without ambiguity
  const resolveCondominio = (
    val: any,
    explicitId?: any,
    explicitCnpj?: any
  ): { id: string; nome: string } => {
    if (!val && !explicitId && !explicitCnpj) {
      return { id: activeCondominioId, nome: activeCondominioNome };
    }

    // 1. Explicit ID column (from dedicated id_condominio column)
    if (explicitId && String(explicitId).trim() !== '') {
      const targetId = String(explicitId).trim();
      const byId = condominios.find((c) => String(c.id).trim() === targetId);
      if (byId) return { id: String(byId.id), nome: byId.nome };
    }

    const search = String(val || '').trim();
    if (!search) {
      return { id: activeCondominioId, nome: activeCondominioNome };
    }

    // 2. Check for explicit [ID: 80] or (ID: 80) format in the name cell
    const explicitTagMatch = search.match(/\[\s*id\s*[:=]?\s*(\d+)\s*\]/i) || search.match(/\(\s*id\s*[:=]?\s*(\d+)\s*\)/i);
    if (explicitTagMatch && explicitTagMatch[1]) {
      const targetId = explicitTagMatch[1];
      const byId = condominios.find((c) => String(c.id).trim() === targetId);
      if (byId) return { id: String(byId.id), nome: byId.nome };
    }

    // 3. Match by CNPJ (if search contains a CNPJ with 14 digits or explicitCnpj)
    const rawCnpj = String(explicitCnpj || search).replace(/\D/g, '');
    if (rawCnpj.length === 14) {
      const byCnpj = condominios.find((c) => {
        const cCnpj = String(c.cnpj || '').replace(/\D/g, '');
        return cCnpj && (cCnpj === rawCnpj || cCnpj.padStart(14, '0') === rawCnpj);
      });
      if (byCnpj) return { id: String(byCnpj.id), nome: byCnpj.nome };
    }

    // 4. Exact full name / fantasy match (normalized, case-insensitive)
    const cleanSearch = search
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim();

    const byExactName = condominios.find((c) => {
      const cNomeNorm = c.nome.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
      const cFantasiaNorm = (c.fantasia || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
      return cNomeNorm === cleanSearch || (cFantasiaNorm && cFantasiaNorm === cleanSearch);
    });
    if (byExactName) return { id: String(byExactName.id), nome: byExactName.nome };

    // 5. Match on client code (st_codigo_cond / codigo) vs full search string
    const byCodigo = condominios.find((c) => {
      const cod = String(c.raw?.st_codigo_cond || c.raw?.codigo || '').trim().toLowerCase();
      return cod && cod === cleanSearch;
    });
    if (byCodigo) return { id: String(byCodigo.id), nome: byCodigo.nome };

    // 6. Direct numeric ID match ONLY if cell value is PURE digits (e.g. "80")
    if (/^\d+$/.test(search)) {
      const byId = condominios.find((c) => String(c.id).trim() === search);
      if (byId) return { id: String(byId.id), nome: byId.nome };
    }

    // 7. Strict Substring Name Match (ignoring generic prefixes like "condominio", "edificio", "residencial")
    const stripStopwords = (str: string) =>
      str
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\b(condominio|edificio|residencial|bloco|conjunto|assoc|associacao|do|da|de|dos|das|e)\b/g, ' ')
        .replace(/[^a-z0-9]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    const searchStripped = stripStopwords(search);
    if (searchStripped.length >= 4) {
      const byStrippedName = condominios.find((c) => {
        const cStripped = stripStopwords(c.nome);
        const cFantasiaStripped = stripStopwords(c.fantasia || '');
        return (
          (cStripped.length >= 4 && (cStripped === searchStripped || cStripped.includes(searchStripped) || searchStripped.includes(cStripped))) ||
          (cFantasiaStripped.length >= 4 && (cFantasiaStripped === searchStripped || cFantasiaStripped.includes(searchStripped) || searchStripped.includes(cFantasiaStripped)))
        );
      });
      if (byStrippedName) return { id: String(byStrippedName.id), nome: byStrippedName.nome };
    }

    return { id: activeCondominioId, nome: String(val) };
  };

  // Process and parse workbook
  const processWorkbook = (workbook: XLSX.WorkBook) => {
    const firstSheetName = workbook.SheetNames[0];
    const worksheet = workbook.Sheets[firstSheetName];
    const rawRows: any[] = XLSX.utils.sheet_to_json(worksheet, { defval: '' });

    console.group('%c[BatchExpenseImport] 📥 Leitura do Arquivo Excel', 'background: #4f46e5; color: #fff; font-weight: bold; padding: 2px 6px; border-radius: 4px;');
    console.log('Abas disponíveis no arquivo:', workbook.SheetNames);
    console.log(`Lendo aba "${firstSheetName}" com ${rawRows.length} linhas brutas.`);
    if (rawRows.length > 0) {
      console.log('Cabeçalhos brutos da 1ª linha:', Object.keys(rawRows[0]));
      console.log('Primeiras 3 linhas brutas:', rawRows.slice(0, 3));
    }

    if (rawRows.length === 0) {
      console.warn('[BatchExpenseImport] Planilha vazia ou sem dados válidos.');
      console.groupEnd();
      alert('A planilha está vazia ou não contém dados válidos.');
      return;
    }

    // Map rows with sanitized keys
    const parsedRows = rawRows.map((row, index) => {
      const cleanObj: Record<string, any> = {};
      Object.keys(row).forEach((k) => {
        cleanObj[sanitizeKey(k)] = row[k];
      });
      return { raw: row, clean: cleanObj, rowIndex: index + 2 };
    });

    // Grouping by Document / Expense Key
    const groupMap = new Map<string, BatchDespesaItem>();

    parsedRows.forEach((item, idx) => {
      const c = item.clean;

      // Condomínio
      const condIdRaw = getFieldValue(c, [
        'id_condominio',
        'idcondominio',
        'id_condominio_cond',
        'id_cond',
      ]);
      const condNomeRaw = getFieldValue(c, [
        'condominio',
        'condominio_nome',
        'nome_condominio',
        'cliente',
      ]);
      const condCnpjRaw = getFieldValue(c, [
        'cnpj_condominio',
        'cnpjcondominio',
        'cnpj',
      ]);
      const condRaw = condNomeRaw || condIdRaw || condCnpjRaw;
      const condResolved = resolveCondominio(condRaw, condIdRaw, condCnpjRaw);

      // Fornecedor & Favorecido
      const fornecedorRaw =
        getFieldValue(c, [
          'fornecedor',
          'fornecedor_nome',
          'nome_fornecedor',
          'st_nome_con',
          'empresa',
          'prestador',
        ]) || 'Fornecedor';

      const favorecidoRaw =
        getFieldValue(c, [
          'favorecido',
          'favorecido_nome',
          'nome_favorecido',
          'st_nomerecebedor_fav',
          'recebedor',
        ]) || fornecedorRaw;

      // Número do Documento
      const numDocRaw = getFieldValue(c, [
        'numero_documento',
        'numerodocumento',
        'numero_doc',
        'documento',
        'num_doc',
        'doc',
        'nota_fiscal',
        'nf',
        'st_documento_des',
      ]);

      // Vencimento
      const vencimentoRaw = getFieldValue(c, [
        'vencimento',
        'data_vencimento',
        'dt_vencimento',
        'dt_vencimento_des',
        'data_venc',
        'dt_venc',
      ]);

      // Competência / Data do Documento
      const dataDocRaw = getFieldValue(c, [
        'competencia_emissao',
        'competencia',
        'data_documento',
        'dt_documento',
        'data_emissao',
        'dt_emissao',
        'dt_despesa_des',
      ]);

      // Agrupador / ID da Despesa (Opcional - Chave local para agrupar várias linhas na mesma despesa com múltiplas apropriações)
      const agrupadorRaw = getFieldValue(c, [
        'agrupador_despesa',
        'agrupadordespesa',
        'agrupador',
        'id_despesa',
        'iddespesa',
        'despesa_id',
        'chave_despesa',
        'grupo_despesa',
      ]);

      // Se informou Agrupador_Despesa: todas as linhas com o mesmo agrupador para aquele condomínio são consolidadas em 1 única despesa com várias apropriações/contas.
      // Se NÃO preencheu nada no campo Agrupador_Despesa: cada linha é tratada como um lançamento individual independente.
      const idDespesaChave =
        agrupadorRaw !== ''
          ? `${condResolved.id}_${agrupadorRaw}`
          : `item_${idx}`;

      // Conta Categoria / Conta Contábil / Plano de Contas (Apropriação)
      const contaCategoriaRaw = getFieldValue(c, [
        'conta_categoria',
        'contacategoria',
        'conta_contabil',
        'contacontabil',
        'plano_contas',
        'planodecontas',
        'plano_de_contas',
        'codigo_conta',
        'codigoconta',
        'st_conta_cont',
        'conta_analitica',
        'contaanalitica',
        'codigo_analitico',
        'categoria_despesa',
        'categoriadespesa',
        'categoria',
        'conta',
      ]);

      const subcontaRaw = getFieldValue(c, [
        'subconta',
        'sub_conta',
        'subcategoria',
        'sub_categoria',
        'rubrica',
        'classificacao',
      ]);

      // Complemento
      const complementoRaw = getFieldValue(c, [
        'complemento',
        'complemento_apropriacao',
        'historico',
        'descricao_apropriacao',
        'st_complemento_apro',
        'obs_apropriacao',
        'descricao',
      ]);

      // Valor
      const rawVal = getFieldValue(c, [
        'valor',
        'valor_apropriacao',
        'vl_valor_pdes',
        'valor_total',
        'valortotal',
        'total',
        'vl_apropriacao',
      ]);
      const valorApropriacaoRaw = parseValorNumber(rawVal);

      // Grupo de Saldo
      const grupoSaldoRaw = getFieldValue(
        c,
        ['grupo_saldo', 'gruposaldo', 'st_nomegruposaldo_gs', 'saldo'],
        'Ordinário'
      );

      // Forma de Pagamento & Tipo de Documento
      const formaPagRaw = getFieldValue(
        c,
        [
          'forma_de_pagamento',
          'formadepagamento',
          'forma_pagamento',
          'id_forma_pag',
          'forma_pag',
          'pagamento',
        ],
        'Boleto'
      );
      const formaPagResolved = resolveFormaPagamento(formaPagRaw);

      const tipoDocRaw = getFieldValue(
        c,
        [
          'tipo_de_documento',
          'tipodedocumento',
          'tipo_documento',
          'tipo_doc',
          'id_tipo_doc',
          'documento_tipo',
        ],
        'Nota Fiscal'
      );
      const tipoDocResolved = resolveTipoDocumento(tipoDocRaw);

      const serieNotaRaw = String(
        getFieldValue(c, ['serie_nota', 'serienota', 'serie', 'st_serienota_des'])
      ).trim();
      const obsRaw = String(
        getFieldValue(c, ['observacoes', 'observacao', 'obs', 'st_observacoes_des'])
      ).trim();
      const contaBancoRaw = String(
        getFieldValue(c, ['conta_bancaria', 'contabancaria', 'id_contabanco_cb', 'banco'])
      ).trim();

      // Resolve analytical account accurately (preventing synthetic codes like '2')
      const primaryContaVal = contaCategoriaRaw || subcontaRaw;
      const extraContaContexts = [
        contaCategoriaRaw,
        subcontaRaw,
        complementoRaw,
        fornecedorRaw,
        obsRaw,
      ];
      const resolvedConta = resolveContaAnalitica(primaryContaVal, extraContaContexts, contas);

      const apropriacao: BatchApropriacao = {
        contaCodigo: resolvedConta.codigo,
        contaNome: resolvedConta.nome,
        complemento: String(complementoRaw).trim(),
        valor: valorApropriacaoRaw,
        grupoSaldo: String(grupoSaldoRaw).trim() || 'Ordinário',
      };

      if (!groupMap.has(idDespesaChave)) {
        // Resolve Favorecido if exists in loaded list (by normalized name, fantasy name, or CNPJ/CPF)
        const normFornecedor = String(fornecedorRaw || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
        const rawCpf = String(fornecedorRaw || '').replace(/\D/g, '');
        const matchedFav = favorecidos.find((f) => {
          const fNomeNorm = f.nome.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
          const fFantasiaNorm = (f.fantasia || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
          const fCpf = (f.cpfCnpj || '').replace(/\D/g, '');
          return (
            fNomeNorm === normFornecedor ||
            fFantasiaNorm === normFornecedor ||
            (fCpf && rawCpf && fCpf === rawCpf) ||
            (normFornecedor.length >= 4 && (fNomeNorm.includes(normFornecedor) || normFornecedor.includes(fNomeNorm)))
          );
        });

        const dataLiqRaw = getFieldValue(c, [
          'data_liquidacao',
          'dataliquidacao',
          'dt_liquidacao',
          'dt_liquidacao_des',
          'dt_liquidacao_pdes',
          'liquidado_em',
        ]);
        const isLiqRaw = getFieldValue(c, [
          'liquidado',
          'liquidar',
          'cadastrar_com_liquidacao',
          'fl_liquidar_des',
        ]);

        const hasLiquidacao =
          dataLiqRaw !== '' ||
          String(isLiqRaw).toLowerCase() === 'sim' ||
          String(isLiqRaw).toLowerCase() === '1' ||
          String(isLiqRaw).toLowerCase() === 'true';

        groupMap.set(idDespesaChave, {
          idTemp: `batch_${Date.now()}_${idx}`,
          grupoChave: agrupadorRaw || numDocRaw || `Despesa #${idx + 1}`,
          condominioId: condResolved.id,
          condominioNome: condResolved.nome,
          fornecedorNome: String(fornecedorRaw).trim(),
          favorecidoNome: String(favorecidoRaw).trim(),
          fornecedorId: matchedFav?.id,
          dataVencimento: normalizeDateIso(vencimentoRaw),
          dataDocumento: dataDocRaw ? normalizeDateIso(dataDocRaw) : undefined,
          dataLiquidacao: dataLiqRaw ? normalizeDateIso(dataLiqRaw) : undefined,
          liquidado: hasLiquidacao,
          tipoDocumento: tipoDocResolved.id,
          tipoDocumentoNome: tipoDocResolved.label,
          numeroDocumento: String(numDocRaw).trim(),
          serieNota: serieNotaRaw,
          formaPagamentoId: formaPagResolved.id,
          formaPagamentoNome: formaPagResolved.label,
          contaBancariaId: contaBancoRaw,
          observacoes: obsRaw,
          apropriacoes: [apropriacao],
          valorTotal: valorApropriacaoRaw,
          statusValidacao: 'valido',
          erros: [],
          statusEnvio: 'pendente',
        });
      } else {
        const existing = groupMap.get(idDespesaChave)!;
        existing.apropriacoes.push(apropriacao);
        existing.valorTotal += valorApropriacaoRaw;
      }
    });

    const parsedList = Array.from(groupMap.values());

    // Validate each expense item
    parsedList.forEach((item) => {
      const erros: string[] = [];

      if (!item.condominioId || item.condominioId === '-1') {
        erros.push('Condomínio não identificado ou não selecionado.');
      }
      if (!item.fornecedorNome) {
        erros.push('Fornecedor não especificado.');
      }
      if (!item.dataVencimento) {
        erros.push('Data de vencimento ausente.');
      }
      if (item.valorTotal <= 0) {
        erros.push('O valor total da despesa deve ser maior que zero.');
      }
      if (item.apropriacoes.length === 0) {
        erros.push('Nenhuma apropriação contábil associada.');
      }

      // Check conta codes in plan of accounts
      item.apropriacoes.forEach((ap, aIdx) => {
        // Auto-correct synthetic or root codes like '2', '1', '2.0', '2.'
        if (
          !ap.contaCodigo ||
          ap.contaCodigo === '2' ||
          ap.contaCodigo === '1' ||
          ap.contaCodigo === '2.0' ||
          ap.contaCodigo === '2.'
        ) {
          const fallbackResolved = resolveContaAnalitica(
            item.observacoes || item.fornecedorNome,
            [item.fornecedorNome, item.observacoes, ap.complemento],
            contas
          );
          ap.contaCodigo = fallbackResolved.codigo;
          ap.contaNome = fallbackResolved.nome;
        }

        if (!ap.contaCodigo) {
          erros.push(`Apropriação #${aIdx + 1} sem conta categoria.`);
        } else if (item.condominioId === activeCondominioId && contas.length > 0) {
          const match = contas.find(
            (c) =>
              c.codigo === ap.contaCodigo ||
              c.codigo.replace(/\./g, '') === ap.contaCodigo.replace(/\./g, '')
          );
          if (!match) {
            erros.push(`Conta "${ap.contaCodigo}" não localizada no plano de contas ativo.`);
          } else if (match.tipo === 'sintetica') {
            // If the matched account is synthetic, auto-replace with an analytical one
            const analiticaSub = contas.find(
              (c) => c.tipo !== 'sintetica' && c.codigo.startsWith(match.codigo)
            ) || contas.find((c) => c.tipo !== 'sintetica' && c.codigo.startsWith('2'));
            if (analiticaSub) {
              ap.contaCodigo = analiticaSub.codigo;
              ap.contaNome = analiticaSub.nome;
            }
          }
        }
      });

      item.erros = erros;
      item.statusValidacao = erros.length === 0 ? 'valido' : 'invalido';
    });

    console.log(`%c[BatchExpenseImport] ✅ Processadas ${parsedList.length} despesas agrupadas:`, 'color: #059669; font-weight: bold;', parsedList);
    console.groupEnd();

    // Store in global window for easy debugging from browser DevTools
    (window as any).__LAST_BATCH_IMPORT_DEBUG__ = {
      timestamp: new Date().toISOString(),
      rawRowsCount: rawRows.length,
      rawRowsSample: rawRows.slice(0, 5),
      parsedList,
    };

    setItems(parsedList);
    setIsFinished(false);
    setCurrentIndex(0);

    // If preValidarEmTela is unchecked, trigger direct submission immediately!
    if (!preValidarEmTela) {
      setTimeout(() => {
        handleStartSubmission(parsedList);
      }, 300);
    }
  };

  // Carrega linhas geradas (ex: por DARF ou FGTS Digital) diretamente para a tabela em lote
  const loadRowsDirectly = (rows: any[], sourceName: string = 'Importação') => {
    if (!rows || rows.length === 0) return;
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Despesas');
    setFileName(`${sourceName} (${rows.length} lançamentos)`);
    processWorkbook(wb);
    setImportMode('excel');
  };

  // File Input Handler
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);

    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const data = new Uint8Array(evt.target?.result as ArrayBuffer);
        const workbook = XLSX.read(data, { type: 'array', cellDates: true });
        processWorkbook(workbook);
      } catch (err) {
        console.error('Erro ao ler arquivo Excel/CSV:', err);
        alert('Erro ao processar o arquivo. Verifique o formato do arquivo Excel ou CSV.');
      }
    };
    reader.readAsArrayBuffer(file);
  };

  // Drag and Drop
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

    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      const file = e.dataTransfer.files[0];
      setFileName(file.name);
      const reader = new FileReader();
      reader.onload = (evt) => {
        try {
          const data = new Uint8Array(evt.target?.result as ArrayBuffer);
          const workbook = XLSX.read(data, { type: 'array', cellDates: true });
          processWorkbook(workbook);
        } catch (err) {
          console.error('Erro ao ler arquivo Excel/CSV:', err);
          alert('Erro ao processar o arquivo. Verifique o formato do arquivo Excel ou CSV.');
        }
      };
      reader.readAsArrayBuffer(file);
    }
  };

  // Download Sample Excel Template with Formatted Headers and Reference Options
  const handleDownloadTemplate = () => {
    const today = new Date();
    const yyyy = today.getFullYear();
    const mm = String(today.getMonth() + 1).padStart(2, '0');
    const dd = String(today.getDate()).padStart(2, '0');
    const todayStr = `${dd}/${mm}/${yyyy}`;
    const compStr = `${mm}/${yyyy}`;

    const defaultCond = activeCondominioNome || (condominios[0]?.nome ?? '80');

    // Aba 1: Despesas_Lote (com nomes amigáveis e colunas claras)
    const sampleRows = [
      {
        'Condomínio *': defaultCond,
        'Vencimento *': todayStr,
        Data_Emissao: todayStr,
        'Fornecedor *': 'Ministério da Fazenda',
        Favorecido: 'Ministério da Fazenda',
        'Conta_Categoria *': '2.1.5',
        'Valor *': 12877.91,
        Complemento: '',
        Tipo_de_Documento: 'Outros',
        Numero_Documento: '09/2026',
        Forma_de_Pagamento: 'Boleto',
        Agrupador_Despesa: 'Despesa1',
      },
      {
        'Condomínio *': defaultCond,
        'Vencimento *': todayStr,
        Data_Emissao: todayStr,
        'Fornecedor *': 'Ministério da Fazenda',
        Favorecido: 'Ministério da Fazenda',
        'Conta_Categoria *': '2.8.3',
        'Valor *': 24.65,
        Complemento: '',
        Tipo_de_Documento: 'Outros',
        Numero_Documento: '09/2026',
        Forma_de_Pagamento: 'Boleto',
        Agrupador_Despesa: 'Despesa1',
      },
      {
        'Condomínio *': defaultCond,
        'Vencimento *': todayStr,
        Data_Emissao: todayStr,
        'Fornecedor *': 'Ministério da Fazenda',
        Favorecido: 'Ministério da Fazenda',
        'Conta_Categoria *': '2.8.1',
        'Valor *': 2015.58,
        Complemento: '',
        Tipo_de_Documento: 'Outros',
        Numero_Documento: '09/2026',
        Forma_de_Pagamento: 'Boleto',
        Agrupador_Despesa: 'Despesa1',
      },
      {
        'Condomínio *': condominios[1]?.nome || defaultCond,
        'Vencimento *': todayStr,
        Data_Emissao: todayStr,
        'Fornecedor *': 'Ministério da Fazenda',
        Favorecido: 'Ministério da Fazenda',
        'Conta_Categoria *': '2.1.2',
        'Valor *': 1450.0,
        Complemento: '',
        Tipo_de_Documento: 'Outros',
        Numero_Documento: '10/2026',
        Forma_de_Pagamento: 'Boleto',
        Agrupador_Despesa: 'Despesa2',
      },
      {
        'Condomínio *': defaultCond,
        'Vencimento *': todayStr,
        Data_Emissao: todayStr,
        'Fornecedor *': 'Ministério da Fazenda',
        Favorecido: 'Ministério da Fazenda',
        'Conta_Categoria *': '2.3.1',
        'Valor *': 890.5,
        Complemento: '',
        Tipo_de_Documento: 'Outros',
        Numero_Documento: '10/2026',
        Forma_de_Pagamento: 'Boleto',
        Agrupador_Despesa: 'Despesa3',
      },
    ];

    const ws = XLSX.utils.json_to_sheet(sampleRows);

    // Ajuste de largura das colunas
    ws['!cols'] = [
      { wch: 30 }, // Condomínio
      { wch: 14 }, // Vencimento
      { wch: 16 }, // Data_Emissao
      { wch: 28 }, // Fornecedor
      { wch: 28 }, // Favorecido
      { wch: 18 }, // Conta_Categoria
      { wch: 14 }, // Valor
      { wch: 30 }, // Complemento
      { wch: 20 }, // Tipo_de_Documento
      { wch: 20 }, // Numero_Documento
      { wch: 24 }, // Forma_de_Pagamento
      { wch: 20 }, // Agrupador_Despesa
    ];

    // Aba 2: Opções Válidas e Lista de Condomínios para Consulta
    const refCondominios = condominios.map((c) => ({
      ID: c.id,
      'Nome do Condomínio': c.nome,
      CNPJ: c.cnpj || '—',
    }));

    const refFormas = Object.values(FORMAS_PAGAMENTO_MAP).map((f) => ({
      'Nome Aceito na Planilha': f.label,
      'Código Superlógica': f.id,
    }));

    const refTipos = [
      { 'Nome Aceito na Planilha': 'Nota Fiscal', 'Código Superlógica': '1' },
      { 'Nome Aceito na Planilha': 'Imposto', 'Código Superlógica': '2' },
      { 'Nome Aceito na Planilha': 'Fatura', 'Código Superlógica': '3' },
      { 'Nome Aceito na Planilha': 'Recibo', 'Código Superlógica': '4' },
      { 'Nome Aceito na Planilha': 'Cupom Fiscal', 'Código Superlógica': '5' },
      { 'Nome Aceito na Planilha': 'Folha de Pagamento', 'Código Superlógica': '7' },
      { 'Nome Aceito na Planilha': 'Outros', 'Código Superlógica': '6' },
    ];

    const wsCond = XLSX.utils.json_to_sheet(
      refCondominios.length > 0
        ? refCondominios
        : [{ ID: activeCondominioId, 'Nome do Condomínio': activeCondominioNome }]
    );
    wsCond['!cols'] = [{ wch: 10 }, { wch: 40 }, { wch: 20 }];

    const wsFormas = XLSX.utils.json_to_sheet(refFormas);
    wsFormas['!cols'] = [{ wch: 32 }, { wch: 20 }];

    const wsTipos = XLSX.utils.json_to_sheet(refTipos);
    wsTipos['!cols'] = [{ wch: 28 }, { wch: 20 }];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Despesas_Lote');
    XLSX.utils.book_append_sheet(wb, wsCond, 'Condominios_Cadastrados');
    XLSX.utils.book_append_sheet(wb, wsFormas, 'Formas_de_Pagamento');
    XLSX.utils.book_append_sheet(wb, wsTipos, 'Tipos_de_Documento');

    XLSX.writeFile(wb, `Modelo_Importacao_Despesas_Superlogica.xlsx`);
  };

  // Execution: Submit items to Superlógica API
  const handleStartSubmission = async (targetItems?: BatchDespesaItem[]) => {
    const listToSubmit = targetItems || items;
    if (listToSubmit.length === 0) return;

    console.group('%c[BatchExpenseImport] 🚀 Iniciando Envio em Lote', 'background: #0284c7; color: #fff; font-weight: bold; padding: 2px 6px; border-radius: 4px;');
    console.log(`Total de despesas a enviar: ${listToSubmit.length}`);

    setIsProcessing(true);
    setIsFinished(false);

    const updatedList = [...listToSubmit];

    for (let i = 0; i < updatedList.length; i++) {
      setCurrentIndex(i + 1);
      const item = updatedList[i];

      console.group(`[Item ${i + 1}/${updatedList.length}] Enviando: "${item.fornecedorNome}" - R$ ${item.valorTotal.toFixed(2)}`);
      console.log('Dados do item:', item);

      item.statusEnvio = 'enviando';
      setItems([...updatedList]);

      try {
        const condId = item.condominioId || activeCondominioId;
        let resolvedFornecedorId = item.fornecedorId;

        // Auto-resolve or register the Favorecido in Superlógica if not already known
        if (!resolvedFornecedorId || isNaN(Number(resolvedFornecedorId))) {
          try {
            resolvedFornecedorId = await resolveOrCreateFavorecidoId(
              sessionToken,
              condId,
              item.fornecedorNome,
              item.formaPagamentoId || '0',
              favorecidos
            );
            if (resolvedFornecedorId) {
              item.fornecedorId = resolvedFornecedorId;
            }
          } catch (resFavErr) {
            console.warn('[BatchExpenseImport] Auto-resolução do favorecido:', resFavErr);
          }
        }

        const firstConta = item.apropriacoes[0]?.contaCodigo || '2.1.1';
        const apropriacoesPayload: ApropriacaoInputItem[] = item.apropriacoes.map((ap) => {
          const gs = resolveGrupoSaldo(ap.grupoSaldo);
          return {
            conta: ap.contaCodigo,
            descricao: ap.contaNome,
            complemento: ap.complemento,
            valor: ap.valor,
            idGrupoSaldo: gs.id,
            grupoSaldo: gs.nome,
          };
        });
        const firstGs = resolveGrupoSaldo(item.apropriacoes[0]?.grupoSaldo);

        const dtLiq = item.dataLiquidacao || (cadastrarComLiquidacao ? dataLiquidacao : undefined);
        const shouldLiquidar = Boolean(cadastrarComLiquidacao || item.liquidado || item.dataLiquidacao);

        const submissionData = {
          ID_CONDOMINIO_COND: condId,
          ID_PLANODECONTAS_PLC: firstConta,
          ID_CONTABANCO_CB: item.contaBancariaId,
          ST_CONTA_CONT: firstConta,
          ST_DESCRICAO_CONT: item.apropriacoes[0]?.contaNome || firstConta,
          ST_DESCRICAO_DES: item.apropriacoes[0]?.complemento || item.observacoes || '',
          ID_GRUPOSALDO_GS: firstGs.id,
          ST_NOMEGRUPOSALDO_GS: firstGs.nome,
          ST_NOME_CON: item.fornecedorNome,
          ID_CONTATO_CON: item.fornecedorId || resolvedFornecedorId,
          ID_FAVORECIDO_CON: item.fornecedorId || resolvedFornecedorId,
          ST_NOMERECEBEDOR_FAV: item.favorecidoNome || item.fornecedorNome,
          VL_VALOR_DES: item.valorTotal.toFixed(2),
          DT_VENCIMENTO_DES: item.dataVencimento,
          DT_DESPESA_DES: item.dataDocumento || item.dataVencimento,
          ID_FORMA_PAG: item.formaPagamentoId,
          ID_FORMAPAGAMENTO_FPG: item.formaPagamentoId,
          ID_TIPO_DOC: item.tipoDocumento || '1',
          ST_DOCUMENTO_DES: item.numeroDocumento || '',
          ST_SERIENOTA_DES: item.serieNota || '',
          ST_OBSERVACOES_DES: '',
          FL_RECORRENTE_DES: -1,
          apropriacoes: apropriacoesPayload,
          ...(shouldLiquidar && {
            cadastrarComLiquidacao: true,
            dataLiquidacao: dtLiq || item.dataVencimento,
            FL_LIQUIDAR_DES: '1',
            DT_LIQUIDACAO_DES: dtLiq || item.dataVencimento,
          }),
        };

        console.log('Payload formatado para API:', submissionData);

        // Submit via official Superlógica API for the specific Condomínio
        const res = await submitDespesa(sessionToken, { ...submissionData, origemAuditoria: 'lote' });

        if (res.error) {
          console.error(`❌ [Item ${i + 1}] Erro retornado pela API:`, res.error);
          item.statusEnvio = 'erro';
          item.respostaApi = res.error;
        } else {
          const respData = Array.isArray(res.data) ? res.data[0] : res.data;
          console.log(`✅ [Item ${i + 1}] Sucesso:`, respData);
          item.statusEnvio = 'sucesso';
          item.idGerado = respData?.id_despesa || respData?.id || respData?.msg || 'Cadastrada';
          item.respostaApi = respData?.msg || respData?.message || 'Sucesso';
        }
      } catch (err: any) {
        console.error(`❌ [Item ${i + 1}] Exceção não tratada:`, err);
        item.statusEnvio = 'erro';
        item.respostaApi = err?.message || 'Erro inesperado na chamada da API.';
      }

      console.groupEnd();
      setItems([...updatedList]);
    }

    console.log('%c[BatchExpenseImport] 🏁 Fim do Envio em Lote', 'background: #0284c7; color: #fff; font-weight: bold; padding: 2px 6px; border-radius: 4px;', {
      total: updatedList.length,
      sucessos: updatedList.filter(i => i.statusEnvio === 'sucesso').length,
      erros: updatedList.filter(i => i.statusEnvio === 'erro').length,
    });
    console.groupEnd();

    setIsProcessing(false);
    setIsFinished(true);

    if (onExpenseCreated) {
      onExpenseCreated();
    }
  };

  const handleToggleExpand = (id: string) => {
    setExpandedRows((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleReset = () => {
    setItems([]);
    setFileName('');
    setIsFinished(false);
    setCurrentIndex(0);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  // Metrics
  const totalDespesas = items.length;
  const totalApropriacoes = items.reduce((acc, item) => acc + item.apropriacoes.length, 0);
  const valorTotalGeral = items.reduce((acc, item) => acc + item.valorTotal, 0);
  const totalValidos = items.filter((i) => i.statusValidacao === 'valido').length;
  const totalComErros = items.filter((i) => i.statusValidacao === 'invalido').length;
  const totalSucessos = items.filter((i) => i.statusEnvio === 'sucesso').length;
  const totalFalhas = items.filter((i) => i.statusEnvio === 'erro').length;

  const formatCurrency = (val: number) => {
    return val.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  };

  return (
    <div className="space-y-4 animate-in fade-in duration-150">
      {/* Cabeçalho Padronizado */}
      <PageHeader
        icon={
          importMode === 'excel' ? (
            <FileSpreadsheet className="w-4 h-4 text-blue-600" />
          ) : importMode === 'fgts_pdf' ? (
            <FileText className="w-4 h-4 text-emerald-600" />
          ) : (
            <FileText className="w-4 h-4 text-indigo-600" />
          )
        }
        title={
          importMode === 'excel'
            ? 'Importação de Despesas em Lote'
            : importMode === 'fgts_pdf'
              ? 'Processamento e Lançamento de Guias FGTS Digital (PDF)'
              : 'Processamento e Lançamento de Guias DARF (PDF)'
        }
        badge={
          <SoftBadge variant="info" shape="rounded">
            {importMode === 'excel'
              ? 'Excel (.xlsx)'
              : importMode === 'fgts_pdf'
                ? 'FGTS Digital'
                : 'DARF / DCTFWeb'}
          </SoftBadge>
        }
        subtitle={
          importMode === 'excel'
            ? 'Envio em lote via planilha Excel (.xlsx) com suporte a múltiplos condomínios e múltiplas contas categoria por despesa.'
            : importMode === 'fgts_pdf'
              ? 'Leitura de guias FGTS Digital em PDF com conferência, segregação 2.1.6 / 2.1.8 e lançamento direto na Superlógica.'
              : 'Leitura algorítmica em lote de guias DARF / DCTFWeb em PDF com conferência, cruzamento Persona SQL e lançamento direto na Superlógica.'
        }
        actions={
          importMode === 'excel' ? (
            <button
              type="button"
              onClick={handleDownloadTemplate}
              className="px-3.5 py-2 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 transition-colors cursor-pointer shadow-2xs"
            >
              <Download className="w-4 h-4 text-[#059669]" />
              <span>Baixar Modelo Excel (.xlsx)</span>
            </button>
          ) : undefined
        }
        footer={
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="inline-flex flex-wrap p-1 bg-slate-100 border border-slate-200/80 rounded-lg gap-1">
              <button
                type="button"
                onClick={() => setImportMode('excel')}
                className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  importMode === 'excel'
                    ? 'bg-white text-slate-900 shadow-2xs border border-slate-200/80'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-blue-600" />
                <span>Planilha Excel (.xlsx)</span>
                {items.length > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-blue-50 text-blue-700 border border-blue-200 tabular-nums">
                    {items.length}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => setImportMode('darf_pdf')}
                className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  importMode === 'darf_pdf'
                    ? 'bg-white text-slate-900 shadow-2xs border border-slate-200/80'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <FileText className="w-3.5 h-3.5 text-indigo-600" />
                <span>Guias DARF / DCTFWeb (PDF)</span>
                <span className="px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-indigo-50 text-indigo-700 border border-indigo-200/80">
                  Lote 100+
                </span>
              </button>

              <button
                type="button"
                onClick={() => setImportMode('fgts_pdf')}
                className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  importMode === 'fgts_pdf'
                    ? 'bg-white text-slate-900 shadow-2xs border border-slate-200/80'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <FileText className="w-3.5 h-3.5 text-[#059669]" />
                <span>Guias FGTS Digital (PDF)</span>
                <span className="px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-[#ECFDF5] text-[#047857] border border-emerald-200/80">
                  2.1.6 / 2.1.8
                </span>
              </button>
            </div>

            {importMode === 'excel' && (
              <div className="flex items-center gap-3 flex-wrap">
                <div className="flex items-center gap-2 px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg">
                  <label className="flex items-center gap-2 cursor-pointer text-xs select-none">
                    <input
                      type="checkbox"
                      checked={cadastrarComLiquidacao}
                      onChange={(e) => setCadastrarComLiquidacao(e.target.checked)}
                      className="w-4 h-4 text-blue-600 rounded border-slate-300 focus:ring-blue-500 cursor-pointer"
                    />
                    <span className="font-medium text-slate-700">
                      Cadastrar com Liquidação
                    </span>
                  </label>

                  {cadastrarComLiquidacao && (
                    <div className="flex items-center gap-1.5 pl-2 border-l border-slate-200">
                      <input
                        type="date"
                        value={dataLiquidacao}
                        onChange={(e) => setDataLiquidacao(e.target.value)}
                        className="px-2 py-0.5 bg-white border border-blue-200 rounded text-xs font-medium text-blue-800 outline-none focus:ring-1 focus:ring-blue-500 tabular-nums"
                        title="Data de Liquidação das despesas enviadas"
                      />
                    </div>
                  )}
                </div>

                <label className="flex items-center gap-2 cursor-pointer text-xs select-none">
                  <input
                    type="checkbox"
                    checked={preValidarEmTela}
                    onChange={(e) => setPreValidarEmTela(e.target.checked)}
                    className="w-4 h-4 text-blue-600 rounded border-slate-300 focus:ring-blue-500 cursor-pointer"
                  />
                  <span className="font-medium text-slate-700">
                    Pré-visualizar e validar antes de enviar
                  </span>
                </label>
              </div>
            )}
          </div>
        }
      />

      {/* Visualização de DARFs (Carregada sob demanda na primeira abertura e preservada ao alternar) */}
      {(mountedModes.darf_pdf || importMode === 'darf_pdf') && (
        <div className={importMode === 'darf_pdf' ? 'block' : 'hidden'}>
          <Suspense
            fallback={
              <div className="bg-white border border-slate-200 rounded-xl p-10 flex items-center justify-center gap-2 text-sm text-slate-500">
                <RefreshCw className="w-4 h-4 animate-spin text-blue-600" />
                <span>Carregando importador de DARFs...</span>
              </div>
            }
          >
            <DarfBatchImportView
              sessionToken={sessionToken}
              condominios={condominios}
              contas={contas}
              activeCondominioId={activeCondominioId}
              activeCondominioNome={activeCondominioNome}
              onExpenseCreated={onExpenseCreated}
              onNavigateToList={onNavigateToList}
            />
          </Suspense>
        </div>
      )}

      {/* Visualização de FGTS Digital (Carregada sob demanda na primeira abertura e preservada ao alternar) */}
      {(mountedModes.fgts_pdf || importMode === 'fgts_pdf') && (
        <div className={importMode === 'fgts_pdf' ? 'block' : 'hidden'}>
          <Suspense
            fallback={
              <div className="bg-white border border-slate-200 rounded-xl p-10 flex items-center justify-center gap-2 text-sm text-slate-500">
                <RefreshCw className="w-4 h-4 animate-spin text-blue-600" />
                <span>Carregando importador de FGTS Digital...</span>
              </div>
            }
          >
            <FgtsBatchImportView
              sessionToken={sessionToken}
              condominios={condominios}
              contas={contas}
              activeCondominioId={activeCondominioId}
              activeCondominioNome={activeCondominioNome}
              onExpenseCreated={onExpenseCreated}
              onNavigateToList={onNavigateToList}
            />
          </Suspense>
        </div>
      )}

      {/* Visualização de Importação Excel */}
      <div className={importMode === 'excel' ? 'block' : 'hidden'}>
        <>
          {/* Upload Zone Padronizado */}
          {items.length === 0 && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 shadow-2xs space-y-5">
              <div
                onDragEnter={handleDrag}
                onDragLeave={handleDrag}
                onDragOver={handleDrag}
                onDrop={handleDrop}
                className={`border-2 border-dashed rounded-xl p-8 sm:p-12 text-center transition-colors ${
                  dragActive
                    ? 'border-blue-500 bg-blue-50/60'
                    : 'border-blue-200 bg-[#F8FAFC] hover:border-blue-400 hover:bg-blue-50/30'
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx, .xls, .csv"
                  onChange={handleFileChange}
                  className="hidden"
                  id="excel-file-input"
                />

                <div className="max-w-lg mx-auto space-y-3.5">
                  <div className="w-12 h-12 mx-auto rounded-xl bg-blue-50 border border-blue-200/80 flex items-center justify-center text-[#2563EB]">
                    <UploadCloud className="w-6 h-6" />
                  </div>

                  <div>
                    <h2 className="text-sm sm:text-base font-semibold text-slate-900">
                      Arraste e solte sua planilha aqui ou clique para selecionar
                    </h2>
                    <p className="text-xs text-slate-500 mt-1">
                      Formatos aceitos: <strong className="font-semibold text-slate-700">.xlsx</strong>,{' '}
                      <strong className="font-semibold text-slate-700">.xls</strong> ou{' '}
                      <strong className="font-semibold text-slate-700">.csv</strong>
                    </p>
                  </div>

                  <div className="pt-1">
                    <label
                      htmlFor="excel-file-input"
                      className="inline-flex items-center gap-2 px-4 py-2 bg-[#2563EB] hover:bg-blue-700 text-white rounded-lg text-xs font-semibold shadow-2xs cursor-pointer transition-colors"
                    >
                      <FileSpreadsheet className="w-4 h-4" />
                      <span>Selecionar Arquivo do Computador</span>
                    </label>
                  </div>
                </div>
              </div>

              <div className="text-left text-xs text-slate-600 space-y-2 bg-[#F8FAFC] border border-slate-200/80 p-4 rounded-xl">
                <p className="font-semibold text-slate-800 flex items-center gap-1.5">
                  <Info className="w-4 h-4 text-blue-600 shrink-0" />
                  <span>Orientações para preenchimento da planilha</span>
                </p>
                <ul className="space-y-1.5 pl-4 list-disc text-[11px] text-slate-500 leading-relaxed">
                  <li>
                    <strong className="text-slate-700">Múltiplos Condomínios:</strong> Preencha a coluna{' '}
                    <code className="px-1 py-0.5 rounded bg-slate-200/70 text-slate-800">Condomínio</code> com o nome ou ID de cada cliente. Se deixada em branco, será usado o condomínio ativo (<strong className="text-slate-700">{activeCondominioNome}</strong>).
                  </li>
                  <li>
                    <strong className="text-slate-700">Nomes Amigáveis:</strong> Nas colunas{' '}
                    <code className="px-1 py-0.5 rounded bg-slate-200/70 text-slate-800">Forma_de_Pagamento</code> e{' '}
                    <code className="px-1 py-0.5 rounded bg-slate-200/70 text-slate-800">Tipo_de_Documento</code>, use nomes normais como <em>Boleto</em>, <em>PIX</em>, <em>Transferência Bancária</em>, <em>Nota Fiscal</em>, <em>Imposto</em> ou <em>Fatura</em>.
                  </li>
                  <li>
                    <strong className="text-slate-700">Múltiplas Apropriações (Agrupador_Despesa):</strong> Para lançar uma única despesa com várias contas categorias (ex: Guia com INSS, PIS e IRRF), repita o mesmo identificador em{' '}
                    <code className="px-1 py-0.5 rounded bg-slate-200/70 text-slate-800">Agrupador_Despesa</code> (ex: <code className="px-1 py-0.5 rounded bg-slate-200/70 text-slate-800">DESP-01</code>).
                  </li>
                  <li>
                    <strong className="text-slate-700">Despesas Individuais:</strong> Se{' '}
                    <code className="px-1 py-0.5 rounded bg-slate-200/70 text-slate-800">Agrupador_Despesa</code> ficar em branco, cada linha será lançada como uma despesa independente.
                  </li>
                </ul>
              </div>
            </div>
          )}

      {/* Preview & Execution Table */}
      {items.length > 0 && (
        <div className="space-y-4 animate-in fade-in duration-200">
          {/* Summary Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-2xs">
              <span className="text-[11px] font-medium text-slate-500 block mb-0.5">
                Despesas no Arquivo
              </span>
              <p className="text-lg font-bold text-slate-800 font-mono">{totalDespesas}</p>
              <span className="text-[10px] text-slate-400">{totalApropriacoes} apropriações no total</span>
            </div>

            <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-2xs">
              <span className="text-[11px] font-medium text-slate-500 block mb-0.5">
                Valor Total do Lote
              </span>
              <p className="text-lg font-bold text-slate-900 font-mono">
                {formatCurrency(valorTotalGeral)}
              </p>
              <span className="text-[10px] text-emerald-600 font-medium">Soma consolidada</span>
            </div>

            <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-2xs">
              <span className="text-[11px] font-medium text-slate-500 block mb-0.5">
                Status Validação
              </span>
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md">
                  {totalValidos} Válidos
                </span>
                {totalComErros > 0 && (
                  <span className="text-xs font-semibold text-rose-700 bg-rose-50 px-2 py-0.5 rounded-md">
                    {totalComErros} c/ Alerta
                  </span>
                )}
              </div>
            </div>

            <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-2xs">
              <span className="text-[11px] font-medium text-slate-500 block mb-0.5">
                Envio Superlógica
              </span>
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-emerald-700">
                  {totalSucessos} Enviadas
                </span>
                {totalFalhas > 0 && (
                  <span className="text-xs font-semibold text-rose-700">
                    {totalFalhas} Erros
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Progress Bar when Sending */}
          {isProcessing && (
            <div className="bg-white p-4 rounded-xl border border-blue-200 shadow-2xs space-y-2 animate-in fade-in duration-150">
              <div className="flex items-center justify-between text-xs font-semibold text-blue-900">
                <span className="flex items-center gap-2">
                  <RefreshCw className="w-4 h-4 animate-spin text-blue-600" />
                  Enviando despesas para o Superlógica...
                </span>
                <span>
                  {currentIndex} de {totalDespesas} (
                  {Math.round((currentIndex / totalDespesas) * 100)}%)
                </span>
              </div>
              <div className="w-full bg-slate-100 rounded-full h-2.5 overflow-hidden">
                <div
                  className="bg-blue-600 h-2.5 rounded-full transition-colors duration-300"
                  style={{ width: `${(currentIndex / totalDespesas) * 100}%` }}
                />
              </div>
            </div>
          )}

          {/* Completion Banner */}
          {isFinished && (
            <div
              className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                totalFalhas === 0
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-amber-50 border-amber-200 text-amber-900'
              }`}
            >
              <div className="flex items-center gap-2.5">
                {totalFalhas === 0 ? (
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                ) : (
                  <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
                )}
                <div>
                  <p className="font-bold text-xs sm:text-sm">
                    {totalFalhas === 0
                      ? 'Todas as despesas foram cadastradas com sucesso no Superlógica!'
                      : `Importação concluída: ${totalSucessos} sucessos e ${totalFalhas} erros.`}
                  </p>
                  <p className="text-[11px] opacity-90 mt-0.5">
                    {totalFalhas === 0
                      ? 'Você pode conferir as despesas cadastradas na lista de despesas do condomínio.'
                      : 'Verifique as linhas destacadas em vermelho abaixo com o motivo retornado pelo Superlógica.'}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 self-end sm:self-center">
                {totalFalhas > 0 && (
                  <button
                    type="button"
                    onClick={() => handleStartSubmission(items.filter((i) => i.statusEnvio === 'erro'))}
                    disabled={isProcessing}
                    className="px-3.5 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-semibold shadow-2xs transition-colors cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Reenviar ({totalFalhas}) com Erro
                  </button>
                )}

                {onNavigateToList && (
                  <button
                    type="button"
                    onClick={onNavigateToList}
                    className="px-3.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-800 shadow-2xs hover:bg-slate-50 transition-colors cursor-pointer flex items-center gap-1.5"
                  >
                    Ver Lista
                    <ArrowRight className="w-3.5 h-3.5 text-blue-600" />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Table Container */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
            <div className="p-3.5 border-b border-slate-100 bg-slate-50/60 flex items-center justify-between flex-wrap gap-2">
              <span className="text-xs font-semibold text-slate-700">
                Arquivo carregado: <span className="font-mono text-blue-600">{fileName}</span>
              </span>

              <div className="flex items-center gap-2 flex-wrap">
                {/* Toggle de Liquidação na Barra de Ação */}
                <div className="flex items-center gap-2 px-2.5 py-1 bg-white border border-slate-200 rounded-lg shadow-2xs">
                  <label className="flex items-center gap-1.5 cursor-pointer text-xs select-none">
                    <input
                      type="checkbox"
                      checked={cadastrarComLiquidacao}
                      onChange={(e) => setCadastrarComLiquidacao(e.target.checked)}
                      className="w-3.5 h-3.5 text-blue-600 rounded border-slate-300 focus:ring-blue-500 cursor-pointer"
                    />
                    <span className="font-semibold text-slate-700">
                      Cadastrar com Liquidação
                    </span>
                  </label>

                  {cadastrarComLiquidacao && (
                    <input
                      type="date"
                      value={dataLiquidacao}
                      onChange={(e) => setDataLiquidacao(e.target.value)}
                      className="px-1.5 py-0.5 bg-blue-50 border border-blue-200 rounded text-xs font-medium text-blue-900 outline-none focus:ring-1 focus:ring-blue-500"
                      title="Data de liquidação das despesas do lote"
                    />
                  )}
                </div>

                <button
                  type="button"
                  onClick={handleReset}
                  disabled={isProcessing}
                  className="px-2.5 py-1 text-xs font-medium text-slate-600 hover:text-slate-900 bg-white border border-slate-200 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                >
                  Carregar Outro Arquivo
                </button>

                {!isFinished && (
                  <button
                    type="button"
                    onClick={() => handleStartSubmission()}
                    disabled={isProcessing || totalDespesas === 0}
                    className="px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-lg shadow-2xs flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {isProcessing ? (
                      <>
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        Processando...
                      </>
                    ) : (
                      <>
                        <Play className="w-3.5 h-3.5 fill-current" />
                        Confirmar e Enviar Lote
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>

            <div className="overflow-x-auto max-h-[520px] overflow-y-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-slate-50 sticky top-0 z-10 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="py-2.5 px-3 font-semibold w-8 text-center">#</th>
                    <th className="py-2.5 px-3 font-semibold">Condomínio</th>
                    <th className="py-2.5 px-3 font-semibold">Fornecedor</th>
                    <th className="py-2.5 px-3 font-semibold">Documento</th>
                    <th className="py-2.5 px-3 font-semibold">Vencimento</th>
                    <th className="py-2.5 px-3 font-semibold">Pagamento</th>
                    <th className="py-2.5 px-3 font-semibold text-center">Apropriações</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Valor Total</th>
                    <th className="py-2.5 px-3 font-semibold text-center">Status / Retorno</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {items.map((item, index) => {
                    const isExpanded = expandedRows[item.idTemp];

                    return (
                      <React.Fragment key={item.idTemp}>
                        <tr
                          className={`hover:bg-slate-50/70 transition-colors ${
                            item.statusEnvio === 'erro'
                              ? 'bg-rose-50/30'
                              : item.statusEnvio === 'sucesso'
                              ? 'bg-emerald-50/20'
                              : ''
                          }`}
                        >
                          <td className="py-2.5 px-3 text-center text-slate-400 font-mono text-[11px]">
                            {index + 1}
                          </td>
                          <td className="py-2.5 px-3">
                            <span className="font-semibold text-slate-800 block truncate max-w-[160px]" title={item.condominioNome}>
                              {item.condominioNome}
                            </span>
                            <span className="text-[10px] text-slate-400 font-mono">
                              ID: {item.condominioId}
                            </span>
                          </td>
                          <td className="py-2.5 px-3">
                            <p className="font-semibold text-slate-800 break-words max-w-[180px]">
                              {item.fornecedorNome}
                            </p>
                            {item.favorecidoNome && item.favorecidoNome !== item.fornecedorNome && (
                              <span className="text-[10px] text-slate-500 block">
                                Fav: {item.favorecidoNome}
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-slate-600 font-mono">
                            {item.numeroDocumento || '—'}
                          </td>
                          <td className="py-2.5 px-3 text-slate-700 font-medium">
                            {item.dataVencimento}
                          </td>
                          <td className="py-2.5 px-3 text-slate-600">
                            <span className="inline-block px-2 py-0.5 rounded bg-slate-100 text-[11px] font-medium text-slate-700">
                              {item.formaPagamentoNome}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-center">
                            <button
                              type="button"
                              onClick={() => handleToggleExpand(item.idTemp)}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-semibold cursor-pointer transition-colors"
                            >
                              <Layers className="w-3 h-3 text-blue-600" />
                              {item.apropriacoes.length} conta(s)
                              {isExpanded ? (
                                <ChevronUp className="w-3 h-3" />
                              ) : (
                                <ChevronDown className="w-3 h-3" />
                              )}
                            </button>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900">
                            {formatCurrency(item.valorTotal)}
                          </td>
                          <td className="py-2.5 px-3 text-center">
                            {item.statusEnvio === 'sucesso' ? (
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                                Sucesso
                              </span>
                            ) : item.statusEnvio === 'erro' ? (
                              <span
                                className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-700 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded-full"
                                title={item.respostaApi}
                              >
                                <XCircle className="w-3.5 h-3.5 text-rose-600" />
                                Erro
                              </span>
                            ) : item.statusEnvio === 'enviando' ? (
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded-full">
                                <RefreshCw className="w-3.5 h-3.5 animate-spin text-blue-600" />
                                Enviando...
                              </span>
                            ) : item.statusValidacao === 'invalido' ? (
                              <span
                                className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full"
                                title={item.erros.join(', ')}
                              >
                                <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                                Alerta
                              </span>
                            ) : (
                              <span className="text-[11px] text-slate-400 font-medium">Pendente</span>
                            )}
                          </td>
                        </tr>

                        {/* Automatic Error Notice if failed */}
                        {item.statusEnvio === 'erro' && (
                          <tr className="bg-rose-50/80 border-b border-rose-200">
                            <td colSpan={9} className="px-4 py-2">
                              <div className="flex items-center gap-2 text-xs text-rose-800">
                                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                                <span className="font-bold">Motivo do Erro:</span>
                                <span className="font-mono text-rose-950 bg-rose-100 px-2 py-0.5 rounded text-[11px]">
                                  {item.respostaApi || 'Falha na comunicação com a API do Superlógica'}
                                </span>
                              </div>
                            </td>
                          </tr>
                        )}

                        {/* Expandable Breakdown of Multiple Apropriations */}
                        {isExpanded && (
                          <tr className="bg-slate-50/90">
                            <td colSpan={9} className="p-3">
                              <div className="bg-white rounded-lg border border-slate-200 p-3 space-y-2">
                                <div className="flex items-center justify-between border-b border-slate-100 pb-1.5">
                                  <span className="text-[11px] font-bold text-slate-700 uppercase tracking-wide flex items-center gap-1.5">
                                    <Layers className="w-3.5 h-3.5 text-blue-600" />
                                    Detalhamento das Apropriações Contábeis ({item.condominioNome})
                                  </span>
                                  <span className="text-[11px] text-slate-500">
                                    Agrupador: <code className="font-mono text-slate-700">{item.grupoChave}</code>
                                  </span>
                                </div>

                                <div className="divide-y divide-slate-100">
                                  {item.apropriacoes.map((ap, apIdx) => (
                                    <div
                                      key={apIdx}
                                      className="py-1.5 flex flex-col sm:flex-row sm:items-center justify-between text-xs gap-2"
                                    >
                                      <div className="flex items-center gap-2">
                                        <span className="font-mono font-bold text-blue-700 bg-blue-50 px-2 py-0.5 rounded border border-blue-100">
                                          {ap.contaCodigo}
                                        </span>
                                        <span className="text-slate-800 font-medium">{ap.contaNome}</span>
                                        {ap.complemento && (
                                          <span className="text-slate-500 text-[11px] italic">
                                            ({ap.complemento})
                                          </span>
                                        )}
                                      </div>

                                      <div className="flex items-center gap-3">
                                        <span className="text-[10px] bg-indigo-50 text-indigo-700 font-semibold px-2 py-0.5 rounded border border-indigo-100">
                                          {ap.grupoSaldo}
                                        </span>
                                        <span className="font-mono font-bold text-slate-900">
                                          {formatCurrency(ap.valor)}
                                        </span>
                                      </div>
                                    </div>
                                  ))}
                                </div>

                                {item.erros.length > 0 && (
                                  <div className="mt-2 p-2 rounded bg-amber-50 border border-amber-200 text-[11px] text-amber-800">
                                    <strong>Avisos de Validação:</strong> {item.erros.join(' | ')}
                                  </div>
                                )}

                                {item.respostaApi && (
                                  <div
                                    className={`mt-2 p-2 rounded text-[11px] ${
                                      item.statusEnvio === 'sucesso'
                                        ? 'bg-emerald-50 border border-emerald-200 text-emerald-800'
                                        : 'bg-rose-50 border border-rose-200 text-rose-800'
                                    }`}
                                  >
                                    <strong>Retorno Superlógica:</strong> {item.respostaApi}
                                  </div>
                                )}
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
        </div>
      )}
        </>
      </div>
    </div>
  );
};
