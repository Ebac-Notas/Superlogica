import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Code2,
  Copy,
  Database,
  Eye,
  FileDown,
  FileText,
  FileUp,
  Link2,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { CondominioItem } from '../types';
import {
  ImportBatchResult,
  NotaFiscalEstruturada,
  RepositorioNotaResumo,
  getCodigoEventoCancelamentoLabel,
  getTipoPadraoLabel,
} from '../lib/repositorioNotasTypes';
import {
  ImportProgress,
  RepositorioScope,
  downloadOriginalXml,
  excluirNotaRepositorio,
  fetchRepositorioNotaPayload,
  fetchRepositorioNotas,
  fetchUnlinkedCountForMonth,
  importXmlBatchToRepositorio,
  mergeCancellationIntoNota,
  syncCondominioDirectoryAndAutoLinkOnce,
  vincularNotaCondominio,
} from '../lib/repositorioNotasService';
import {
  GeneratedNotaPdfResult,
  downloadNotaFiscalPdf,
  generateNotaFiscalPdf,
} from '../lib/notaFiscalPdfGenerator';
import { formatChaveAcessoGrupos, formatCnpjCpf } from '../lib/xmlNotaParser';
import { normalizeSearchText } from '../lib/stringUtils';
import { PdfPreviewPane, PdfTabDocument } from './PdfPreviewPane';

interface RepositorioNotasViewProps {
  condominios: CondominioItem[];
  selectedCondominioId: string;
  onSelectCondominio: (id: string) => void;
  activeMonthRef: { year: number; month: number };
  onChangeActiveMonthRef: (next: { year: number; month: number }) => void;
  userEmail: string;
  onNotify?: (message: string) => void;
}

const MONTH_NAMES_PT = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro',
];

function formatBRL(value: number): string {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(Number.isFinite(value) ? value : 0);
}

function formatDateBR(iso?: string | null): string {
  if (!iso) return '—';
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return String(iso);
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function formatDateTimeBR(iso?: string | null, compact = false): string {
  if (!iso) return '—';
  const trimmed = String(iso).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return formatDateBR(trimmed);
  }
  const sep = compact ? ' ' : ' às ';
  const hasExplicitTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
  if (hasExplicitTz) {
    const dt = new Date(trimmed);
    if (!Number.isNaN(dt.getTime())) {
      const parts = new Intl.DateTimeFormat('pt-BR', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(dt);
      const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
      return `${get('day')}/${get('month')}/${get('year')}${sep}${get('hour')}:${get('minute')}`;
    }
  }
  const m = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}:\d{2})/);
  if (m) {
    return `${m[3]}/${m[2]}/${m[1]}${sep}${m[4]}`;
  }
  return formatDateBR(trimmed);
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const SETUP_SQL_SNIPPET = `-- Execute no SQL Editor do Supabase (ver arquivo docs/Supabase_Repositorio_Notas.sql)
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.repositorio_notas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  id_condominio TEXT NULL,
  condominio_nome TEXT NULL,
  cnpj_tomador TEXT NOT NULL DEFAULT '',
  tomador_nome TEXT NOT NULL DEFAULT '',
  mes_emissao TEXT NOT NULL CHECK (mes_emissao ~ '^\\d{4}-\\d{2}$'),
  data_emissao DATE NOT NULL,
  numero_nota TEXT NOT NULL,
  serie TEXT NOT NULL DEFAULT '',
  tipo_padrao TEXT NOT NULL CHECK (tipo_padrao IN ('nfse_nacional', 'nfse_abrasf', 'nfe_servico')),
  chave_acesso TEXT NULL,
  codigo_verificacao TEXT NULL,
  prestador_cnpj_cpf TEXT NOT NULL DEFAULT '',
  prestador_nome TEXT NOT NULL,
  valor_servicos NUMERIC(14, 2) NOT NULL DEFAULT 0,
  valor_retencoes NUMERIC(14, 2) NOT NULL DEFAULT 0,
  valor_liquido NUMERIC(14, 2) NOT NULL DEFAULT 0,
  discriminacao_resumo TEXT NOT NULL DEFAULT '',
  chave_deduplicacao TEXT NOT NULL,
  nome_arquivo_original TEXT NOT NULL DEFAULT '',
  tamanho_xml_bytes INTEGER NOT NULL DEFAULT 0,
  tamanho_comprimido_bytes INTEGER NOT NULL DEFAULT 0,
  criado_por_email TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_repositorio_notas_deduplicacao UNIQUE (chave_deduplicacao)
);

CREATE INDEX IF NOT EXISTS idx_repositorio_notas_condo_mes ON public.repositorio_notas (id_condominio, mes_emissao, data_emissao DESC);
CREATE INDEX IF NOT EXISTS idx_repositorio_notas_mes_emissao ON public.repositorio_notas (mes_emissao, data_emissao DESC);
CREATE INDEX IF NOT EXISTS idx_repositorio_notas_nao_vinculadas ON public.repositorio_notas (mes_emissao, data_emissao DESC) WHERE id_condominio IS NULL;

CREATE TABLE IF NOT EXISTS public.repositorio_notas_xml (
  nota_id UUID PRIMARY KEY REFERENCES public.repositorio_notas(id) ON DELETE CASCADE,
  compressao TEXT NOT NULL DEFAULT 'gzip' CHECK (compressao IN ('gzip', 'plain')),
  xml_payload_base64 TEXT NOT NULL,
  dados_fiscais JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.repositorio_notas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.repositorio_notas_xml ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Equipe autenticada pode ler repositorio_notas" ON public.repositorio_notas;
CREATE POLICY "Equipe autenticada pode ler repositorio_notas" ON public.repositorio_notas FOR SELECT TO authenticated USING (auth.role() = 'authenticated');
DROP POLICY IF EXISTS "Equipe autenticada pode inserir repositorio_notas" ON public.repositorio_notas;
CREATE POLICY "Equipe autenticada pode inserir repositorio_notas" ON public.repositorio_notas FOR INSERT TO authenticated WITH CHECK (auth.role() = 'authenticated');
DROP POLICY IF EXISTS "Equipe autenticada pode atualizar repositorio_notas" ON public.repositorio_notas;
CREATE POLICY "Equipe autenticada pode atualizar repositorio_notas" ON public.repositorio_notas FOR UPDATE TO authenticated USING (auth.role() = 'authenticated') WITH CHECK (auth.role() = 'authenticated');
DROP POLICY IF EXISTS "Equipe autenticada pode excluir repositorio_notas" ON public.repositorio_notas;
CREATE POLICY "Equipe autenticada pode excluir repositorio_notas" ON public.repositorio_notas FOR DELETE TO authenticated USING (auth.role() = 'authenticated');

DROP POLICY IF EXISTS "Equipe autenticada pode ler repositorio_notas_xml" ON public.repositorio_notas_xml;
CREATE POLICY "Equipe autenticada pode ler repositorio_notas_xml" ON public.repositorio_notas_xml FOR SELECT TO authenticated USING (auth.role() = 'authenticated');
DROP POLICY IF EXISTS "Equipe autenticada pode inserir repositorio_notas_xml" ON public.repositorio_notas_xml;
CREATE POLICY "Equipe autenticada pode inserir repositorio_notas_xml" ON public.repositorio_notas_xml FOR INSERT TO authenticated WITH CHECK (auth.role() = 'authenticated');
DROP POLICY IF EXISTS "Equipe autenticada pode excluir repositorio_notas_xml" ON public.repositorio_notas_xml;
CREATE POLICY "Equipe autenticada pode excluir repositorio_notas_xml" ON public.repositorio_notas_xml FOR DELETE TO authenticated USING (auth.role() = 'authenticated');`;

export const RepositorioNotasView: React.FC<RepositorioNotasViewProps> = ({
  condominios,
  selectedCondominioId,
  activeMonthRef,
  onChangeActiveMonthRef,
  userEmail,
  onNotify,
}) => {
  const [scope, setScope] = useState<RepositorioScope>(() =>
    selectedCondominioId && selectedCondominioId !== '-1' ? 'condominio' : 'todos'
  );
  const [statusFilter, setStatusFilter] = useState<'todas' | 'ativas' | 'canceladas'>('todas');
  const [searchTerm, setSearchTerm] = useState('');
  const [sortConfig, setSortConfig] = useState<{
    key: 'numero' | 'fornecedor' | 'condominio' | 'emissao' | 'valor';
    dir: 'asc' | 'desc';
  }>({ key: 'emissao', dir: 'desc' });
  const [notas, setNotas] = useState<RepositorioNotaResumo[]>([]);
  const [unlinkedCount, setUnlinkedCount] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(true);
  const [missingTable, setMissingTable] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedSql, setCopiedSql] = useState(false);

  // Estados de ação por linha
  const [busyRowId, setBusyRowId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<'pdf' | 'xml' | 'delete' | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Modal de importação em lote
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<ImportProgress | null>(null);
  const [importResult, setImportResult] = useState<ImportBatchResult | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [showImportDetails, setShowImportDetails] = useState(false);
  const [linkingItemId, setLinkingItemId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Modal de visualização / prévia do PDF oficial
  const [previewNota, setPreviewNota] = useState<RepositorioNotaResumo | null>(null);
  const [previewStructured, setPreviewStructured] = useState<NotaFiscalEstruturada | null>(null);
  const [previewPdf, setPreviewPdf] = useState<GeneratedNotaPdfResult | null>(null);
  const [previewTab, setPreviewTab] = useState<'pdf' | 'dados'>('pdf');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [copiedChave, setCopiedChave] = useState(false);
  const [selectedLinkCondoId, setSelectedLinkCondoId] = useState<string>('');
  const [savingLink, setSavingLink] = useState(false);

  const mesEmissao = useMemo(
    () => `${activeMonthRef.year}-${String(activeMonthRef.month + 1).padStart(2, '0')}`,
    [activeMonthRef.year, activeMonthRef.month]
  );

  const activeCondominio = useMemo(
    () =>
      (condominios || []).find((c) => String(c.id) === String(selectedCondominioId)) || null,
    [condominios, selectedCondominioId]
  );

  const selectableCondominios = useMemo(
    () => (condominios || []).filter((c) => String(c.id) !== '-1'),
    [condominios]
  );

  // Mantém coerência se o usuário trocar para "Todos" (-1) no cabeçalho
  useEffect(() => {
    if (selectedCondominioId === '-1' && scope === 'condominio') {
      setScope('todos');
    }
  }, [selectedCondominioId, scope]);

  const loadNotas = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    setMissingTable(false);

    if (selectableCondominios.length > 0) {
      await syncCondominioDirectoryAndAutoLinkOnce(selectableCondominios);
    }

    const effectiveScope: RepositorioScope =
      scope === 'condominio' && (!selectedCondominioId || selectedCondominioId === '-1')
        ? 'todos'
        : scope;

    const [res, unlinked] = await Promise.all([
      fetchRepositorioNotas({
        mesEmissao,
        scope: effectiveScope,
        condominioId: selectedCondominioId,
      }),
      fetchUnlinkedCountForMonth(mesEmissao),
    ]);

    if (res.missingTable) {
      setMissingTable(true);
      setNotas([]);
      setUnlinkedCount(0);
    } else if (res.error) {
      setErrorMsg(res.error);
      setNotas([]);
    } else {
      setNotas(res.items);
      setUnlinkedCount(unlinked);
    }
    setLoading(false);
  }, [mesEmissao, scope, selectedCondominioId, selectableCondominios]);

  useEffect(() => {
    void loadNotas();
  }, [loadNotas]);

  // Limpa objectUrl do PDF ao fechar modal de visualização
  useEffect(() => {
    return () => {
      if (previewPdf?.objectUrl) {
        URL.revokeObjectURL(previewPdf.objectUrl);
      }
    };
  }, [previewPdf]);

  // Documento File estável para o renderizador pdfjs-dist (funciona mesmo dentro de iframes onde <iframe src="blob:"> é bloqueado)
  const previewPdfDocuments = useMemo<PdfTabDocument[]>(() => {
    if (!previewPdf || !previewNota) return [];
    const file = new File([previewPdf.blob], previewPdf.fileName, {
      type: 'application/pdf',
    });
    return [
      {
        id: `${previewNota.id}-${previewPdf.fileName}`,
        label: `Nota nº ${previewNota.numero_nota}`,
        fileName: previewPdf.fileName,
        file,
      },
    ];
  }, [previewPdf, previewNota]);

  // Navegação de mês sincronizada com sharedMonthRef
  const handleStepMonth = (delta: number) => {
    const nextDate = new Date(activeMonthRef.year, activeMonthRef.month + delta, 1);
    onChangeActiveMonthRef({
      year: nextDate.getFullYear(),
      month: nextDate.getMonth(),
    });
  };

  const handleMonthInputChange = (value: string) => {
    const m = value.match(/^(\d{4})-(\d{2})$/);
    if (!m) return;
    onChangeActiveMonthRef({
      year: Number(m[1]),
      month: Number(m[2]) - 1,
    });
  };

  const handleToggleSort = (
    key: 'numero' | 'fornecedor' | 'condominio' | 'emissao' | 'valor'
  ) => {
    setSortConfig((prev) => {
      if (prev.key === key) {
        return { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' };
      }
      const defaultDesc = key === 'emissao' || key === 'valor';
      return { key, dir: defaultDesc ? 'desc' : 'asc' };
    });
  };

  const cancelledCount = useMemo(
    () => notas.filter((n) => n.status_nota === 'cancelada').length,
    [notas]
  );

  // Filtragem e ordenação local instantânea (em memória, sem novas consultas ao banco)
  const filteredNotas = useMemo(() => {
    const q = normalizeSearchText(searchTerm);
    const digitsQ = searchTerm.replace(/\D+/g, '');
    const byStatus =
      statusFilter === 'todas'
        ? notas
        : statusFilter === 'canceladas'
          ? notas.filter((n) => n.status_nota === 'cancelada')
          : notas.filter((n) => n.status_nota !== 'cancelada');

    const base = !q
      ? [...byStatus]
      : byStatus.filter((n) => {
          const hay = normalizeSearchText(
            `${n.numero_nota} ${n.prestador_nome} ${n.condominio_nome || ''} ${n.discriminacao_resumo} ${n.tomador_nome} ${n.status_nota === 'cancelada' ? 'cancelada' : 'ativa'}`
          );
          if (hay.includes(q)) return true;
          if (digitsQ && (n.prestador_cnpj_cpf.includes(digitsQ) || n.cnpj_tomador.includes(digitsQ))) {
            return true;
          }
          return false;
        });

    const factor = sortConfig.dir === 'asc' ? 1 : -1;
    base.sort((a, b) => {
      let cmp = 0;
      switch (sortConfig.key) {
        case 'numero':
          cmp = String(a.numero_nota || '').localeCompare(String(b.numero_nota || ''), 'pt-BR', {
            numeric: true,
            sensitivity: 'base',
          });
          break;
        case 'fornecedor':
          cmp = String(a.prestador_nome || '').localeCompare(
            String(b.prestador_nome || ''),
            'pt-BR',
            { sensitivity: 'base' }
          );
          break;
        case 'condominio':
          cmp = String(a.condominio_nome || a.tomador_nome || '').localeCompare(
            String(b.condominio_nome || b.tomador_nome || ''),
            'pt-BR',
            { sensitivity: 'base' }
          );
          break;
        case 'valor':
          cmp = Number(a.valor_servicos || 0) - Number(b.valor_servicos || 0);
          break;
        case 'emissao':
        default:
          cmp = String(a.data_emissao || '').localeCompare(String(b.data_emissao || ''));
          break;
      }
      if (cmp !== 0) return cmp * factor;
      return (
        String(a.numero_nota || '').localeCompare(String(b.numero_nota || ''), 'pt-BR', {
          numeric: true,
        }) * factor
      );
    });

    return base;
  }, [notas, searchTerm, sortConfig, statusFilter]);

  const totals = useMemo(() => {
    return filteredNotas.reduce(
      (acc, n) => {
        acc.count += 1;
        const isCancelada = n.status_nota === 'cancelada';
        if (isCancelada) {
          acc.canceladasCount += 1;
          acc.canceladasBruto += Number(n.valor_servicos || 0);
        }
        // Quando visualizando "Todas" ou "Ativas", soma valores financeiros apenas das notas ativas
        if (statusFilter === 'canceladas' || !isCancelada) {
          acc.bruto += Number(n.valor_servicos || 0);
          acc.retencoes += Number(n.valor_retencoes || 0);
          acc.liquido += Number(n.valor_liquido || 0);
        }
        return acc;
      },
      { count: 0, canceladasCount: 0, canceladasBruto: 0, bruto: 0, retencoes: 0, liquido: 0 }
    );
  }, [filteredNotas, statusFilter]);

  // --- AÇÕES DE IMPORTAÇÃO EM LOTE ---
  const processSelectedFiles = async (fileList: FileList | File[]) => {
    const arr = Array.from(fileList || []);
    if (arr.length === 0) return;

    setImporting(true);
    setImportError(null);
    setImportResult(null);
    setShowImportDetails(false);
    setImportProgress({ phase: 'reading', done: 0, total: arr.length });

    try {
      const result = await importXmlBatchToRepositorio(
        arr,
        selectableCondominios,
        userEmail,
        (prog) => setImportProgress(prog)
      );
      setImportResult(result);
      const totalSaved = result.importedCount + result.unlinkedCount;
      const updatedCanc = result.updatedCancelledCount;
      if (totalSaved > 0 || updatedCanc > 0) {
        const msgParts: string[] = [];
        if (totalSaved > 0) {
          msgParts.push(
            `${totalSaved} nota${totalSaved === 1 ? '' : 's'} importada${totalSaved === 1 ? '' : 's'}`
          );
        }
        if (updatedCanc > 0) {
          msgParts.push(
            `${updatedCanc} nota${updatedCanc === 1 ? '' : 's'} atualizada${updatedCanc === 1 ? '' : 's'} para cancelada`
          );
        }
        onNotify?.(`${msgParts.join(' e ')} no Repositório de Notas.`);
        await loadNotas();
      }
    } catch (err: any) {
      setImportError(err?.message || 'Erro ao processar o lote de arquivos XML.');
    } finally {
      setImporting(false);
      setImportProgress(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleDropFiles = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (importing) return;
    if (e.dataTransfer?.files?.length) {
      void processSelectedFiles(e.dataTransfer.files);
    }
  };

  // --- AÇÕES POR NOTA (PDF, XML, VISUALIZAR, VINCULAR, EXCLUIR) ---
  const handleExportPdfRow = async (nota: RepositorioNotaResumo) => {
    setBusyRowId(nota.id);
    setBusyAction('pdf');
    setErrorMsg(null);
    try {
      const res = await fetchRepositorioNotaPayload(nota.id);
      if (res.error || !res.payload?.dados_fiscais) {
        setErrorMsg(res.error || 'Não foi possível carregar os dados fiscais desta nota.');
        return;
      }
      const structuredWithStatus = mergeCancellationIntoNota(res.payload.dados_fiscais, nota);
      downloadNotaFiscalPdf(structuredWithStatus);
      onNotify?.(`PDF da nota nº ${nota.numero_nota} exportado.`);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erro ao gerar o PDF da nota.');
    } finally {
      setBusyRowId(null);
      setBusyAction(null);
    }
  };

  const handleDownloadXmlRow = async (nota: RepositorioNotaResumo) => {
    setBusyRowId(nota.id);
    setBusyAction('xml');
    setErrorMsg(null);
    try {
      const res = await downloadOriginalXml(nota);
      if (!res.ok) {
        setErrorMsg(res.error || 'Falha ao baixar o XML original.');
      } else {
        onNotify?.(`XML original da nota nº ${nota.numero_nota} baixado.`);
      }
    } finally {
      setBusyRowId(null);
      setBusyAction(null);
    }
  };

  const handleOpenPreview = async (nota: RepositorioNotaResumo) => {
    if (previewPdf?.objectUrl) {
      URL.revokeObjectURL(previewPdf.objectUrl);
    }
    setPreviewNota(nota);
    setPreviewStructured(null);
    setPreviewPdf(null);
    setPreviewTab('pdf');
    setPreviewError(null);
    setPreviewLoading(true);
    setSelectedLinkCondoId(nota.id_condominio || '');
    setCopiedChave(false);

    const res = await fetchRepositorioNotaPayload(nota.id);
    if (res.error || !res.payload?.dados_fiscais) {
      setPreviewError(res.error || 'Não foi possível carregar os detalhes desta nota.');
      setPreviewLoading(false);
      return;
    }

    const structured = mergeCancellationIntoNota(res.payload.dados_fiscais, nota);
    setPreviewStructured(structured);
    try {
      const generated = generateNotaFiscalPdf(structured);
      setPreviewPdf(generated);
    } catch (err: any) {
      setPreviewError(err?.message || 'Erro ao montar a pré-visualização do PDF.');
      setPreviewTab('dados');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleClosePreview = useCallback(() => {
    if (previewPdf?.objectUrl) {
      URL.revokeObjectURL(previewPdf.objectUrl);
    }
    setPreviewNota(null);
    setPreviewStructured(null);
    setPreviewPdf(null);
    setPreviewError(null);
  }, [previewPdf]);

  useEffect(() => {
    if (!previewNota && !isImportOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (previewNota) {
        handleClosePreview();
      } else if (isImportOpen && !importing) {
        setIsImportOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewNota, isImportOpen, importing, handleClosePreview]);

  const handleVincularManual = async (notaId: string, condominioId: string) => {
    const cond = selectableCondominios.find((c) => String(c.id) === String(condominioId));
    if (!cond) return;
    setSavingLink(true);
    setLinkingItemId(notaId);
    const res = await vincularNotaCondominio(notaId, cond);
    setSavingLink(false);
    setLinkingItemId(null);

    if (!res.ok) {
      setErrorMsg(res.error || 'Erro ao vincular condomínio.');
      return;
    }

    onNotify?.(`Nota vinculada ao condomínio ${cond.nome}.`);
    if (previewNota && previewNota.id === notaId) {
      setPreviewNota({
        ...previewNota,
        id_condominio: String(cond.id),
        condominio_nome: cond.nome,
      });
    }
    if (importResult) {
      setImportResult({
        ...importResult,
        items: importResult.items.map((it) =>
          it.notaId === notaId
            ? {
                ...it,
                status: 'imported',
                condominioId: String(cond.id),
                condominioNome: cond.nome,
                reason: undefined,
              }
            : it
        ),
        importedCount: importResult.importedCount + 1,
        unlinkedCount: Math.max(0, importResult.unlinkedCount - 1),
      });
    }
    await loadNotas();
  };

  const handleDeleteNota = async (nota: RepositorioNotaResumo) => {
    setBusyRowId(nota.id);
    setBusyAction('delete');
    const res = await excluirNotaRepositorio(nota.id);
    setBusyRowId(null);
    setBusyAction(null);
    setConfirmDeleteId(null);
    if (!res.ok) {
      setErrorMsg(res.error || 'Erro ao excluir nota do repositório.');
      return;
    }
    onNotify?.(`Nota nº ${nota.numero_nota} removida do repositório.`);
    if (previewNota?.id === nota.id) {
      handleClosePreview();
    }
    await loadNotas();
  };

  const handleCopySql = () => {
    navigator.clipboard?.writeText(SETUP_SQL_SNIPPET).then(() => {
      setCopiedSql(true);
      setTimeout(() => setCopiedSql(false), 2200);
    });
  };

  const showCondoColumn = scope !== 'condominio' || selectedCondominioId === '-1';

  return (
    <div className="space-y-5">
      {/* Cabeçalho do Módulo com Botão Principal de Importação no Topo */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-4 border-b border-slate-200">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 text-balance">
            Repositório de Notas
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span>Arquivo fiscal XML com conversão oficial DANFSE / DANFE</span>
            <span aria-hidden="true">·</span>
            <span className="font-medium text-slate-700">
              {scope === 'condominio' && activeCondominio
                ? activeCondominio.nome
                : scope === 'nao_vinculadas'
                  ? 'Notas sem condomínio identificado'
                  : 'Todos os condomínios'}
            </span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">
              {MONTH_NAMES_PT[activeMonthRef.month]} de {activeMonthRef.year}
            </span>
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => void loadNotas()}
            disabled={loading}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 hover:border-slate-300 transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
            title="Atualizar lista"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Atualizar</span>
          </button>

          <button
            type="button"
            id="btn-importar-xml-repositorio"
            onClick={() => {
              setImportError(null);
              setIsImportOpen(true);
            }}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs sm:text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg shadow-xs transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <FileUp className="w-4 h-4" />
            <span>Importar XMLs</span>
          </button>
        </div>
      </div>

      {/* Aviso de Setup SQL caso as tabelas ainda não tenham sido criadas no Supabase */}
      {missingTable && (
        <div className="bg-white border border-amber-300 rounded-xl p-5 space-y-3">
          <div className="flex items-start gap-3">
            <Database className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-semibold text-slate-900">
                Configuração inicial do banco pendente no Supabase
              </h2>
              <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                As tabelas <code className="font-mono text-slate-800">public.repositorio_notas</code> e{' '}
                <code className="font-mono text-slate-800">public.repositorio_notas_xml</code> ainda não existem no seu projeto Supabase.
                Copie o script SQL abaixo (também salvo em{' '}
                <code className="font-mono text-slate-800">docs/Supabase_Repositorio_Notas.sql</code>), execute uma única vez no SQL Editor do Supabase e clique em verificar novamente.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={handleCopySql}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
            >
              {copiedSql ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedSql ? 'SQL copiado!' : 'Copiar script SQL'}</span>
            </button>
            <button
              type="button"
              onClick={() => void loadNotas()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Já executei, verificar novamente</span>
            </button>
          </div>
        </div>
      )}

      {/* Erro genérico */}
      {errorMsg && (
        <div className="bg-rose-50 border border-rose-200 rounded-lg px-4 py-3 flex items-center justify-between gap-3 text-xs text-rose-800">
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span className="truncate">{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="p-1 text-rose-500 hover:text-rose-800 cursor-pointer"
            aria-label="Fechar erro"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Barra de Filtros: Mês de Emissão (Sincronizado) + Escopo + Busca */}
      <div className="bg-white border border-slate-200 rounded-xl p-3.5 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          {/* Esquerda: Mês de Emissão + Escopo */}
          <div className="flex flex-wrap items-center gap-2.5">
            {/* Navegador de Mês sincronizado com sharedMonthRef */}
            <div className="inline-flex items-center bg-slate-50 border border-slate-200 rounded-lg p-0.5">
              <button
                type="button"
                onClick={() => handleStepMonth(-1)}
                className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-white rounded-md transition-colors cursor-pointer"
                title="Mês anterior"
                aria-label="Mês anterior"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <label className="relative flex items-center px-2.5 py-1 text-xs font-semibold text-slate-800 cursor-pointer select-none whitespace-nowrap">
                <span className="tabular-nums">
                  {MONTH_NAMES_PT[activeMonthRef.month]} / {activeMonthRef.year}
                </span>
                <input
                  type="month"
                  value={mesEmissao}
                  onChange={(e) => handleMonthInputChange(e.target.value)}
                  className="absolute inset-0 opacity-0 cursor-pointer"
                  aria-label="Selecionar mês de emissão"
                />
              </label>
              <button
                type="button"
                onClick={() => handleStepMonth(1)}
                className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-white rounded-md transition-colors cursor-pointer"
                title="Próximo mês"
                aria-label="Próximo mês"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            {/* Controle Segmentado de Escopo */}
            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {selectedCondominioId && selectedCondominioId !== '-1' && (
                <button
                  type="button"
                  onClick={() => setScope('condominio')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    scope === 'condominio'
                      ? 'bg-white text-slate-900 shadow-xs font-semibold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Condomínio atual
                </button>
              )}
              <button
                type="button"
                onClick={() => setScope('todos')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  scope === 'todos'
                    ? 'bg-white text-slate-900 shadow-xs font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Todos os condomínios
              </button>
              <button
                type="button"
                onClick={() => setScope('nao_vinculadas')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5 ${
                  scope === 'nao_vinculadas'
                    ? 'bg-white text-amber-800 shadow-xs font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <span>Não vinculados</span>
                {unlinkedCount > 0 && (
                  <span className="font-mono tabular-nums text-[11px] font-bold text-amber-700">
                    ({unlinkedCount})
                  </span>
                )}
              </button>
            </div>

            {/* Filtro de Status Fiscal (Todas / Ativas / Canceladas) */}
            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setStatusFilter('todas')}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  statusFilter === 'todas'
                    ? 'bg-white text-slate-900 shadow-xs font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Todas
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter('ativas')}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  statusFilter === 'ativas'
                    ? 'bg-white text-slate-900 shadow-xs font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Ativas
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter('canceladas')}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap inline-flex items-center gap-1 ${
                  statusFilter === 'canceladas'
                    ? 'bg-white text-rose-700 shadow-xs font-semibold'
                    : 'text-slate-600 hover:text-rose-700'
                }`}
              >
                <span>Canceladas</span>
                {cancelledCount > 0 && (
                  <span className="font-mono tabular-nums text-[11px] font-bold text-rose-600">
                    ({cancelledCount})
                  </span>
                )}
              </button>
            </div>
          </div>

          {/* Direita: Busca instantânea */}
          <div className="relative w-full lg:w-72">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Buscar nº nota, fornecedor ou CNPJ..."
              className="w-full pl-8 pr-8 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/25 focus:border-blue-500 transition-colors"
            />
            {searchTerm && (
              <button
                type="button"
                onClick={() => setSearchTerm('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label="Limpar busca"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Faixa de Resumo Numérico Limpa (sem cards aninhados) */}
        <div className="pt-2.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-x-6 gap-y-1.5 text-xs text-slate-600">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span>
              <strong className="font-semibold text-slate-900 tabular-nums">{totals.count}</strong>{' '}
              {totals.count === 1 ? 'nota encontrada' : 'notas encontradas'}
            </span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span>
              {statusFilter === 'canceladas' ? 'Total cancelado: ' : 'Total bruto ativo: '}
              <strong
                className={`font-semibold font-mono tabular-nums ${
                  statusFilter === 'canceladas' ? 'text-rose-700' : 'text-slate-900'
                }`}
              >
                {formatBRL(totals.bruto)}
              </strong>
            </span>
            {statusFilter !== 'canceladas' && totals.canceladasCount > 0 && (
              <>
                <span aria-hidden="true" className="text-slate-300">·</span>
                <span className="text-rose-700 font-medium">
                  <strong className="tabular-nums">{totals.canceladasCount}</strong>{' '}
                  {totals.canceladasCount === 1
                    ? 'cancelada (fora do total)'
                    : 'canceladas (fora do total)'}
                </span>
              </>
            )}
            {statusFilter !== 'canceladas' && totals.retencoes > 0 && (
              <>
                <span aria-hidden="true" className="text-slate-300">·</span>
                <span>
                  Retenções:{' '}
                  <strong className="font-medium text-slate-700 font-mono tabular-nums">
                    {formatBRL(totals.retencoes)}
                  </strong>
                </span>
                <span aria-hidden="true" className="text-slate-300">·</span>
                <span>
                  Líquido:{' '}
                  <strong className="font-semibold text-slate-900 font-mono tabular-nums">
                    {formatBRL(totals.liquido)}
                  </strong>
                </span>
              </>
            )}
          </div>
          <span className="text-[11px] text-slate-400">
            Listagem leve · XML carregado sob demanda ao exportar
          </span>
        </div>
      </div>

      {/* Tabela Principal do Repositório */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="divide-y divide-slate-100">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div key={idx} className="px-4 py-3.5 flex items-center justify-between gap-4 animate-pulse">
                <div className="w-24 h-4 bg-slate-100 rounded" />
                <div className="flex-1 h-4 bg-slate-100 rounded max-w-md" />
                <div className="w-20 h-4 bg-slate-100 rounded" />
                <div className="w-24 h-4 bg-slate-100 rounded" />
                <div className="w-36 h-7 bg-slate-100 rounded" />
              </div>
            ))}
          </div>
        ) : filteredNotas.length === 0 ? (
          <div className="px-6 py-14 text-center max-w-md mx-auto">
            <div className="w-11 h-11 rounded-xl bg-slate-100 text-slate-500 flex items-center justify-center mx-auto mb-3">
              <FileText className="w-5 h-5" />
            </div>
            <h3 className="text-sm font-semibold text-slate-900">
              {searchTerm
                ? 'Nenhuma nota corresponde à sua busca'
                : 'Nenhuma nota arquivada neste período'}
            </h3>
            <p className="text-xs text-slate-500 mt-1.5 leading-relaxed">
              {searchTerm
                ? 'Tente limpar o campo de busca ou conferir outro mês de emissão.'
                : `Importe arquivos XML de NFS-e (Padrão Nacional, ABRASF) ou NF-e de serviços para organizá-los automaticamente por condomínio em ${MONTH_NAMES_PT[activeMonthRef.month]}/${activeMonthRef.year}.`}
            </p>
            {!searchTerm && !missingTable && (
              <button
                type="button"
                onClick={() => {
                  setImportError(null);
                  setIsImportOpen(true);
                }}
                className="mt-4 inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors cursor-pointer"
              >
                <FileUp className="w-3.5 h-3.5" />
                <span>Importar XMLs agora</span>
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50/90 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                  <th
                    className="py-2 pl-4 pr-3 whitespace-nowrap"
                    aria-sort={
                      sortConfig.key === 'numero'
                        ? sortConfig.dir === 'asc'
                          ? 'ascending'
                          : 'descending'
                        : 'none'
                    }
                  >
                    <button
                      type="button"
                      onClick={() => handleToggleSort('numero')}
                      className={`inline-flex items-center gap-1 py-0.5 rounded transition-colors cursor-pointer select-none ${
                        sortConfig.key === 'numero'
                          ? 'text-slate-900'
                          : 'text-slate-500 hover:text-slate-800'
                      }`}
                    >
                      <span>Número</span>
                      {sortConfig.key === 'numero' ? (
                        sortConfig.dir === 'asc' ? (
                          <ArrowUp className="w-3 h-3 text-blue-600" />
                        ) : (
                          <ArrowDown className="w-3 h-3 text-blue-600" />
                        )
                      ) : (
                        <ArrowUpDown className="w-3 h-3 text-slate-300" />
                      )}
                    </button>
                  </th>

                  <th
                    className="py-2 px-3"
                    aria-sort={
                      sortConfig.key === 'fornecedor'
                        ? sortConfig.dir === 'asc'
                          ? 'ascending'
                          : 'descending'
                        : 'none'
                    }
                  >
                    <button
                      type="button"
                      onClick={() => handleToggleSort('fornecedor')}
                      className={`inline-flex items-center gap-1 py-0.5 rounded transition-colors cursor-pointer select-none ${
                        sortConfig.key === 'fornecedor'
                          ? 'text-slate-900'
                          : 'text-slate-500 hover:text-slate-800'
                      }`}
                    >
                      <span>Fornecedor</span>
                      {sortConfig.key === 'fornecedor' ? (
                        sortConfig.dir === 'asc' ? (
                          <ArrowUp className="w-3 h-3 text-blue-600" />
                        ) : (
                          <ArrowDown className="w-3 h-3 text-blue-600" />
                        )
                      ) : (
                        <ArrowUpDown className="w-3 h-3 text-slate-300" />
                      )}
                    </button>
                  </th>

                  {showCondoColumn && (
                    <th
                      className="py-2 px-3"
                      aria-sort={
                        sortConfig.key === 'condominio'
                          ? sortConfig.dir === 'asc'
                            ? 'ascending'
                            : 'descending'
                          : 'none'
                      }
                    >
                      <button
                        type="button"
                        onClick={() => handleToggleSort('condominio')}
                        className={`inline-flex items-center gap-1 py-0.5 rounded transition-colors cursor-pointer select-none ${
                          sortConfig.key === 'condominio'
                            ? 'text-slate-900'
                            : 'text-slate-500 hover:text-slate-800'
                        }`}
                      >
                        <span>Condomínio</span>
                        {sortConfig.key === 'condominio' ? (
                          sortConfig.dir === 'asc' ? (
                            <ArrowUp className="w-3 h-3 text-blue-600" />
                          ) : (
                            <ArrowDown className="w-3 h-3 text-blue-600" />
                          )
                        ) : (
                          <ArrowUpDown className="w-3 h-3 text-slate-300" />
                        )}
                      </button>
                    </th>
                  )}

                  <th
                    className="py-2 px-3 whitespace-nowrap"
                    aria-sort={
                      sortConfig.key === 'emissao'
                        ? sortConfig.dir === 'asc'
                          ? 'ascending'
                          : 'descending'
                        : 'none'
                    }
                  >
                    <button
                      type="button"
                      onClick={() => handleToggleSort('emissao')}
                      className={`inline-flex items-center gap-1 py-0.5 rounded transition-colors cursor-pointer select-none ${
                        sortConfig.key === 'emissao'
                          ? 'text-slate-900'
                          : 'text-slate-500 hover:text-slate-800'
                      }`}
                    >
                      <span>Emissão</span>
                      {sortConfig.key === 'emissao' ? (
                        sortConfig.dir === 'asc' ? (
                          <ArrowUp className="w-3 h-3 text-blue-600" />
                        ) : (
                          <ArrowDown className="w-3 h-3 text-blue-600" />
                        )
                      ) : (
                        <ArrowUpDown className="w-3 h-3 text-slate-300" />
                      )}
                    </button>
                  </th>

                  <th
                    className="py-2 px-3 text-right whitespace-nowrap"
                    aria-sort={
                      sortConfig.key === 'valor'
                        ? sortConfig.dir === 'asc'
                          ? 'ascending'
                          : 'descending'
                        : 'none'
                    }
                  >
                    <button
                      type="button"
                      onClick={() => handleToggleSort('valor')}
                      className={`inline-flex items-center justify-end gap-1 py-0.5 rounded transition-colors cursor-pointer select-none ml-auto ${
                        sortConfig.key === 'valor'
                          ? 'text-slate-900'
                          : 'text-slate-500 hover:text-slate-800'
                      }`}
                    >
                      <span>Valor</span>
                      {sortConfig.key === 'valor' ? (
                        sortConfig.dir === 'asc' ? (
                          <ArrowUp className="w-3 h-3 text-blue-600" />
                        ) : (
                          <ArrowDown className="w-3 h-3 text-blue-600" />
                        )
                      ) : (
                        <ArrowUpDown className="w-3 h-3 text-slate-300" />
                      )}
                    </button>
                  </th>

                  <th className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filteredNotas.map((nota) => {
                  const isBusy = busyRowId === nota.id;
                  const isConfirmingDel = confirmDeleteId === nota.id;
                  const isCancelada = nota.status_nota === 'cancelada';
                  const cancelTooltip = isCancelada
                    ? [
                        getCodigoEventoCancelamentoLabel(nota.codigo_evento_cancelamento),
                        nota.cancelada_em ? `Cancelada em ${formatDateTimeBR(nota.cancelada_em)}` : '',
                        nota.motivo_cancelamento ? `Motivo: ${nota.motivo_cancelamento}` : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')
                    : undefined;

                  return (
                    <tr
                      key={nota.id}
                      className={`transition-colors group ${
                        isCancelada ? 'bg-rose-50/35 hover:bg-rose-50/60' : 'hover:bg-slate-50/80'
                      }`}
                    >
                      {/* Número + Padrão Fiscal + Tag CANCELADA quando aplicável */}
                      <td className="py-3 pl-4 pr-3 align-top whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <span
                            className={`font-mono font-semibold tabular-nums text-[13px] ${
                              isCancelada ? 'text-slate-500 line-through' : 'text-slate-900'
                            }`}
                          >
                            {nota.numero_nota}
                          </span>
                          {isCancelada && (
                            <span
                              title={cancelTooltip}
                              className="inline-flex items-center px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 border border-rose-200 text-[10px] font-bold tracking-wide leading-none"
                            >
                              CANCELADA
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          {getTipoPadraoLabel(nota.tipo_padrao)}
                          {nota.serie ? ` · Série ${nota.serie}` : ''}
                        </div>
                      </td>

                      {/* Fornecedor + CNPJ + resumo discreto */}
                      <td className="py-3 px-3 align-top max-w-[360px]">
                        <div
                          className={`font-medium truncate ${
                            isCancelada ? 'text-slate-500' : 'text-slate-900'
                          }`}
                          title={nota.prestador_nome}
                        >
                          {nota.prestador_nome}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-1.5 min-w-0">
                          <span className="font-mono tabular-nums shrink-0">
                            {formatCnpjCpf(nota.prestador_cnpj_cpf) || 'CNPJ não informado'}
                          </span>
                          {nota.discriminacao_resumo && (
                            <>
                              <span aria-hidden="true" className="text-slate-300 shrink-0">·</span>
                              <span className="truncate text-slate-400" title={nota.discriminacao_resumo}>
                                {nota.discriminacao_resumo}
                              </span>
                            </>
                          )}
                        </div>
                      </td>

                      {/* Condomínio (quando em Todos ou Não vinculados) */}
                      {showCondoColumn && (
                        <td className="py-3 px-3 align-top max-w-[240px]">
                          {nota.condominio_nome ? (
                            <>
                              <div className="font-medium text-slate-800 truncate" title={nota.condominio_nome}>
                                {nota.condominio_nome}
                              </div>
                              <div className="text-[11px] text-slate-400 font-mono tabular-nums mt-0.5">
                                {formatCnpjCpf(nota.cnpj_tomador)}
                              </div>
                            </>
                          ) : (
                            <div>
                              <div className="font-medium text-amber-700">Não identificado</div>
                              <div className="text-[11px] text-slate-500 font-mono tabular-nums mt-0.5 truncate">
                                {formatCnpjCpf(nota.cnpj_tomador) || nota.tomador_nome || 'Sem CNPJ'}
                              </div>
                            </div>
                          )}
                        </td>
                      )}

                      {/* Data de Emissão (com competência retroativa e data/hora de cancelamento discretas) */}
                      <td className="py-3 px-3 align-top whitespace-nowrap font-mono tabular-nums text-slate-700">
                        <div>{formatDateBR(nota.data_emissao)}</div>
                        {nota.data_emissao &&
                          nota.mes_emissao &&
                          nota.data_emissao.slice(0, 7) !== nota.mes_emissao && (
                            <div className="text-[11px] font-sans text-slate-500 mt-0.5">
                              Comp. {nota.mes_emissao.slice(5, 7)}/{nota.mes_emissao.slice(0, 4)}
                            </div>
                          )}
                        {isCancelada && nota.cancelada_em && (
                          <div
                            className="text-[11px] font-mono tabular-nums text-rose-600/85 mt-0.5 leading-tight"
                            title={`Cancelada em ${formatDateTimeBR(nota.cancelada_em)}`}
                          >
                            Canc. {formatDateTimeBR(nota.cancelada_em, true)}
                          </div>
                        )}
                      </td>

                      {/* Valor (alinhado à direita, tabular) */}
                      <td className="py-3 px-3 align-top text-right whitespace-nowrap">
                        <div
                          className={`font-mono font-semibold tabular-nums text-[13px] ${
                            isCancelada ? 'text-slate-400 line-through' : 'text-slate-900'
                          }`}
                        >
                          {formatBRL(nota.valor_servicos)}
                        </div>
                        {nota.valor_retencoes > 0 && (
                          <div className="text-[11px] text-slate-500 font-mono tabular-nums mt-0.5">
                            Líq. {formatBRL(nota.valor_liquido)}
                          </div>
                        )}
                      </td>

                      {/* Ações compactas de 1 clique */}
                      <td className="py-3 pl-3 pr-4 align-top text-right whitespace-nowrap">
                        {isConfirmingDel ? (
                          <div className="inline-flex items-center gap-1.5 justify-end">
                            <span className="text-[11px] text-rose-700 font-medium mr-1">Excluir?</span>
                            <button
                              type="button"
                              onClick={() => void handleDeleteNota(nota)}
                              disabled={isBusy}
                              className="px-2.5 py-1 text-[11px] font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-md cursor-pointer disabled:opacity-50"
                            >
                              Sim
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="px-2 py-1 text-[11px] font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
                            >
                              Não
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1.5 justify-end">
                            <button
                              type="button"
                              onClick={() => void handleOpenPreview(nota)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 hover:border-slate-300 rounded-md transition-colors cursor-pointer"
                              title="Visualizar nota e prévia do PDF"
                            >
                              <Eye className="w-3.5 h-3.5 text-slate-500" />
                              <span>Ver</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => void handleExportPdfRow(nota)}
                              disabled={isBusy}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-blue-700 bg-blue-50/80 border border-blue-200/80 hover:bg-blue-100 rounded-md transition-colors cursor-pointer disabled:opacity-50"
                              title="Exportar PDF oficial (DANFSE / DANFE)"
                            >
                              {isBusy && busyAction === 'pdf' ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <FileDown className="w-3.5 h-3.5" />
                              )}
                              <span>PDF</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => void handleDownloadXmlRow(nota)}
                              disabled={isBusy}
                              className="inline-flex items-center gap-1 px-2 py-1.5 text-[11px] font-medium text-slate-600 bg-white border border-slate-200 hover:bg-slate-50 hover:text-slate-900 rounded-md transition-colors cursor-pointer disabled:opacity-50"
                              title="Baixar arquivo XML original"
                            >
                              {isBusy && busyAction === 'xml' ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Code2 className="w-3.5 h-3.5 text-slate-500" />
                              )}
                              <span>XML</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(nota.id)}
                              className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md transition-colors cursor-pointer"
                              title="Remover nota do repositório"
                              aria-label={`Remover nota ${nota.numero_nota}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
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

      {/* ===================================================================== */}
      {/* MODAL DE IMPORTAÇÃO EM LOTE (RESUMO LIMPO + BOTÃO "MAIS DETALHES")    */}
      {/* ===================================================================== */}
      {isImportOpen && (
        <div
          onMouseDown={(e) => {
            if (!importing && e.target === e.currentTarget) {
              setIsImportOpen(false);
            }
          }}
          className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-2xs flex items-center justify-center p-4"
        >
          <div className="bg-white border border-slate-200 rounded-xl shadow-2xl w-full max-w-2xl max-h-[88vh] flex flex-col overflow-hidden">
            {/* Cabeçalho do Modal */}
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">Importar XMLs de Notas Fiscais</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Envie múltiplos arquivos XML de todos os condomínios — a separação por CNPJ e verificação de duplicidades são automáticas.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (!importing) setIsImportOpen(false);
                }}
                disabled={importing}
                className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer disabled:opacity-40"
                aria-label="Fechar modal de importação"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Corpo */}
            <div className="p-5 overflow-y-auto space-y-4">
              {/* Área Drag & Drop */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDropFiles}
                onClick={() => {
                  if (!importing) fileInputRef.current?.click();
                }}
                className={`border-2 border-dashed rounded-xl p-6 text-center transition-colors cursor-pointer ${
                  isDragging
                    ? 'border-blue-500 bg-blue-50/70'
                    : 'border-slate-300 bg-slate-50/60 hover:border-blue-400 hover:bg-slate-50'
                } ${importing ? 'pointer-events-none opacity-60' : ''}`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xml,application/xml,text/xml"
                  multiple
                  onChange={(e) => {
                    if (e.target.files?.length) {
                      void processSelectedFiles(e.target.files);
                    }
                  }}
                  className="hidden"
                />
                <div className="w-10 h-10 rounded-xl bg-white border border-slate-200 text-blue-600 flex items-center justify-center mx-auto mb-2.5">
                  {importing ? <Loader2 className="w-5 h-5 animate-spin" /> : <Upload className="w-5 h-5" />}
                </div>
                <p className="text-sm font-semibold text-slate-800">
                  {importing
                    ? importProgress?.phase === 'reading'
                      ? `Lendo arquivos XML (${importProgress.done}/${importProgress.total})...`
                      : importProgress?.phase === 'checking'
                        ? `Verificando duplicidades (${importProgress.done}/${importProgress.total})...`
                        : `Comprimindo e gravando notas (${importProgress?.done ?? 0}/${importProgress?.total ?? 0})...`
                    : 'Clique para selecionar ou arraste os arquivos XML aqui'}
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  Suporta NFS-e Padrão Nacional, NFS-e Municipal ABRASF (inclusive lotes) e NF-e Modelo 55 com serviços.
                </p>
              </div>

              {/* Erro de importação */}
              {importError && (
                <div className="bg-rose-50 border border-rose-200 rounded-lg px-4 py-3 text-xs text-rose-800 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{importError}</span>
                </div>
              )}

              {/* Resumo Conciso da Importação + Botão "Mais detalhes" */}
              {importResult && (
                <div className="border border-slate-200 rounded-xl overflow-hidden">
                  <div className="p-4 bg-slate-50/70 space-y-3">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                        <span className="text-xs font-semibold text-slate-900">
                          Processamento concluído · {importResult.totalFiles}{' '}
                          {importResult.totalFiles === 1 ? 'arquivo' : 'arquivos'} ({importResult.totalNotesFound}{' '}
                          {importResult.totalNotesFound === 1 ? 'nota lida' : 'notas lidas'})
                        </span>
                      </div>

                      <button
                        type="button"
                        onClick={() => setShowImportDetails((v) => !v)}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 hover:text-blue-900 cursor-pointer whitespace-nowrap"
                      >
                        <span>{showImportDetails ? 'Ocultar detalhes' : 'Mais detalhes'}</span>
                        {showImportDetails ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>

                    {/* 4 Métricas Resumidas em Linha */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1">
                      <div className="bg-white border border-slate-200 rounded-lg px-3 py-2">
                        <div className="text-[11px] text-slate-500">Importadas</div>
                        <div className="text-lg font-bold font-mono tabular-nums text-emerald-700 mt-0.5">
                          {importResult.importedCount}
                        </div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-lg px-3 py-2">
                        <div className="text-[11px] text-slate-500">Duplicadas ignoradas</div>
                        <div className="text-lg font-bold font-mono tabular-nums text-slate-700 mt-0.5">
                          {importResult.duplicateCount}
                        </div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-lg px-3 py-2">
                        <div className="text-[11px] text-slate-500">Não vinculadas</div>
                        <div className="text-lg font-bold font-mono tabular-nums text-amber-700 mt-0.5">
                          {importResult.unlinkedCount}
                        </div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-lg px-3 py-2">
                        <div className="text-[11px] text-slate-500">Erros / inválidos</div>
                        <div className="text-lg font-bold font-mono tabular-nums text-rose-700 mt-0.5">
                          {importResult.errorCount}
                        </div>
                      </div>
                    </div>

                    {importResult.updatedCancelledCount > 0 && (
                      <div className="bg-rose-50 border border-rose-200 rounded-lg px-3 py-2 text-xs text-rose-800 flex items-center gap-2">
                        <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                        <span>
                          <strong className="font-semibold">
                            {importResult.updatedCancelledCount}{' '}
                            {importResult.updatedCancelledCount === 1
                              ? 'nota existente foi atualizada'
                              : 'notas existentes foram atualizadas'}
                          </strong>{' '}
                          para <span className="font-semibold">CANCELADA</span>.
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Seção Expandida sob demanda ("Mais detalhes") */}
                  {showImportDetails && (
                    <div className="p-4 border-t border-slate-200 bg-white space-y-4 text-xs">
                      {/* Notas existentes atualizadas para cancelada */}
                      {importResult.items.some((i) => i.status === 'updated_cancelled') && (
                        <div>
                          <h4 className="font-semibold text-rose-800 mb-2">
                            Notas existentes atualizadas para cancelada
                          </h4>
                          <div className="max-h-40 overflow-y-auto divide-y divide-rose-100 border border-rose-200 rounded-lg">
                            {importResult.items
                              .filter((i) => i.status === 'updated_cancelled')
                              .map((it, idx) => (
                                <div
                                  key={`${it.notaId || it.fileName}-${idx}`}
                                  className="px-3 py-2 flex items-center justify-between gap-3 bg-rose-50/30"
                                >
                                  <div className="min-w-0">
                                    <span className="font-mono font-semibold text-slate-900">
                                      NF {it.numeroNota || '—'}
                                    </span>{' '}
                                    <span className="text-slate-600">· {it.prestadorNome || it.fileName}</span>
                                  </div>
                                  <span className="text-[11px] font-medium text-rose-700 shrink-0">
                                    Atualizada para cancelada
                                  </span>
                                </div>
                              ))}
                          </div>
                        </div>
                      )}
                      {/* Distribuição por Condomínio */}
                      {importResult.byCondominio.length > 0 && (
                        <div>
                          <h4 className="font-semibold text-slate-800 mb-2">
                            Notas gravadas por condomínio
                          </h4>
                          <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
                            {importResult.byCondominio.map((g, idx) => (
                              <div
                                key={`${g.condominioId ?? 'unlinked'}-${idx}`}
                                className="px-3 py-2 flex items-center justify-between gap-3"
                              >
                                <span
                                  className={`truncate ${
                                    g.condominioId === null ? 'text-amber-700 font-medium' : 'text-slate-800'
                                  }`}
                                >
                                  {g.condominioNome}
                                </span>
                                <span className="font-mono tabular-nums text-slate-600 shrink-0">
                                  {g.count} {g.count === 1 ? 'nota' : 'notas'} · {formatBRL(g.totalValor)}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Notas sem vínculo (com vinculação rápida inline) */}
                      {importResult.items.some((i) => i.status === 'unlinked') && (
                        <div>
                          <h4 className="font-semibold text-amber-800 mb-2">
                            Sem condomínio identificado (vincular manualmente)
                          </h4>
                          <div className="divide-y divide-slate-100 border border-amber-200 rounded-lg overflow-hidden">
                            {importResult.items
                              .filter((i) => i.status === 'unlinked')
                              .map((it, idx) => (
                                <div
                                  key={`${it.notaId || it.fileName}-${idx}`}
                                  className="px-3 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-amber-50/30"
                                >
                                  <div className="min-w-0">
                                    <div className="font-medium text-slate-900 truncate">
                                      NF {it.numeroNota || '—'} · {it.prestadorNome || it.fileName}
                                    </div>
                                    <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                                      CNPJ Tomador: {formatCnpjCpf(it.cnpjTomador) || 'Não informado'}
                                    </div>
                                  </div>
                                  {it.notaId && (
                                    <select
                                      defaultValue=""
                                      disabled={linkingItemId === it.notaId}
                                      onChange={(e) => {
                                        if (e.target.value && it.notaId) {
                                          void handleVincularManual(it.notaId, e.target.value);
                                        }
                                      }}
                                      className="text-xs bg-white border border-slate-300 rounded-md px-2 py-1.5 text-slate-700 max-w-[220px]"
                                    >
                                      <option value="">Selecionar condomínio...</option>
                                      {selectableCondominios.map((c) => (
                                        <option key={c.id} value={c.id}>
                                          {c.nome}
                                        </option>
                                      ))}
                                    </select>
                                  )}
                                </div>
                              ))}
                          </div>
                        </div>
                      )}

                      {/* Duplicadas ignoradas */}
                      {importResult.items.some((i) => i.status === 'duplicate') && (
                        <div>
                          <h4 className="font-semibold text-slate-800 mb-2">
                            Duplicadas ignoradas
                          </h4>
                          <div className="max-h-40 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-lg">
                            {importResult.items
                              .filter((i) => i.status === 'duplicate')
                              .map((it, idx) => (
                                <div key={`${it.fileName}-${idx}`} className="px-3 py-2 flex items-center justify-between gap-3">
                                  <div className="min-w-0">
                                    <span className="font-mono font-semibold text-slate-800">
                                      NF {it.numeroNota || '—'}
                                    </span>{' '}
                                    <span className="text-slate-600">· {it.prestadorNome || it.fileName}</span>
                                  </div>
                                  <span className="text-[11px] text-slate-500 shrink-0">{it.reason}</span>
                                </div>
                              ))}
                          </div>
                        </div>
                      )}

                      {/* Erros de leitura */}
                      {importResult.items.some((i) => i.status === 'error') && (
                        <div>
                          <h4 className="font-semibold text-rose-800 mb-2">
                            Arquivos com erro
                          </h4>
                          <div className="max-h-36 overflow-y-auto divide-y divide-rose-100 border border-rose-200 rounded-lg">
                            {importResult.items
                              .filter((i) => i.status === 'error')
                              .map((it, idx) => (
                                <div key={`${it.fileName}-${idx}`} className="px-3 py-2 flex items-center justify-between gap-3">
                                  <span className="font-medium text-slate-800 truncate">{it.fileName}</span>
                                  <span className="text-[11px] text-rose-700 shrink-0">{it.reason}</span>
                                </div>
                              ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Rodapé do Modal */}
            <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
              <span className="text-[11px] text-slate-500">
                XMLs são comprimidos em GZIP antes de salvar para manter o banco leve.
              </span>
              <button
                type="button"
                onClick={() => setIsImportOpen(false)}
                disabled={importing}
                className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer disabled:opacity-40"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL DE VISUALIZAÇÃO & PRÉVIA DO PDF OFICIAL (DANFSE / DANFE)        */}
      {/* ===================================================================== */}
      {previewNota && (
        <div
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              handleClosePreview();
            }
          }}
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-2xs flex items-center justify-center p-3 sm:p-5"
        >
          <div className="bg-white border border-slate-200 rounded-xl shadow-2xl w-full max-w-5xl h-[90vh] flex flex-col overflow-hidden">
            {/* Cabeçalho */}
            <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
                  <span className="font-mono tabular-nums">Nota nº {previewNota.numero_nota}</span>
                  {previewNota.status_nota === 'cancelada' && (
                    <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 border border-rose-200 text-[10px] font-bold tracking-wide leading-none shrink-0">
                      CANCELADA
                    </span>
                  )}
                  <span className="text-slate-300 font-normal">·</span>
                  <span className="truncate font-semibold">{previewNota.prestador_nome}</span>
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span>{getTipoPadraoLabel(previewNota.tipo_padrao)}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">Emissão {formatDateBR(previewNota.data_emissao)}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums font-semibold text-slate-700">
                    {formatBRL(previewNota.valor_servicos)}
                  </span>
                  {previewNota.tamanho_xml_bytes > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        XML {formatBytes(previewNota.tamanho_xml_bytes)} →{' '}
                        {formatBytes(previewNota.tamanho_comprimido_bytes)} comprimido
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {/* Alternador Prévia PDF / Dados Fiscais */}
                <div className="inline-flex items-center gap-1 p-0.5 bg-slate-100 rounded-lg mr-1">
                  <button
                    type="button"
                    onClick={() => setPreviewTab('pdf')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                      previewTab === 'pdf'
                        ? 'bg-white text-slate-900 shadow-xs font-semibold'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    PDF Oficial
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewTab('dados')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                      previewTab === 'dados'
                        ? 'bg-white text-slate-900 shadow-xs font-semibold'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Dados Fiscais
                  </button>
                </div>

                {previewStructured && (
                  <button
                    type="button"
                    onClick={() => {
                      downloadNotaFiscalPdf(previewStructured);
                      onNotify?.(`PDF da nota nº ${previewNota.numero_nota} exportado.`);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors cursor-pointer"
                  >
                    <FileDown className="w-3.5 h-3.5" />
                    <span>Baixar PDF</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => void handleDownloadXmlRow(previewNota)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer"
                >
                  <Code2 className="w-3.5 h-3.5" />
                  <span>Baixar XML</span>
                </button>

                <button
                  type="button"
                  onClick={handleClosePreview}
                  className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
                  aria-label="Fechar visualização"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {previewNota.status_nota === 'cancelada' && (
              <div className="px-5 py-2.5 bg-rose-50 border-b border-rose-200 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-800">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                  <span className="font-semibold">
                    {getCodigoEventoCancelamentoLabel(previewNota.codigo_evento_cancelamento)}
                  </span>
                  {previewNota.cancelada_em && (
                    <span className="text-rose-700 font-mono tabular-nums">
                      · Cancelada em {formatDateTimeBR(previewNota.cancelada_em)}
                    </span>
                  )}
                  {previewNota.motivo_cancelamento && (
                    <span className="text-rose-700 truncate max-w-md" title={previewNota.motivo_cancelamento}>
                      · {previewNota.motivo_cancelamento}
                    </span>
                  )}
                </div>
                {previewNota.protocolo_cancelamento && (
                  <span className="text-[11px] font-mono text-rose-700 shrink-0">
                    Prot. {previewNota.protocolo_cancelamento}
                  </span>
                )}
              </div>
            )}

            {/* Conteúdo do Modal */}
            <div
              className={`flex-1 min-h-0 bg-slate-100 ${
                previewTab === 'pdf' && previewPdf && !previewLoading && !previewError
                  ? 'overflow-hidden'
                  : 'overflow-auto'
              }`}
            >
              {previewLoading ? (
                <div className="h-full flex flex-col items-center justify-center gap-2 text-slate-500">
                  <Loader2 className="w-6 h-6 animate-spin text-blue-600" />
                  <span className="text-xs font-medium">Descomprimindo XML e montando documento oficial...</span>
                </div>
              ) : previewError ? (
                <div className="p-6 max-w-lg mx-auto text-center">
                  <AlertCircle className="w-6 h-6 text-rose-600 mx-auto mb-2" />
                  <p className="text-sm font-semibold text-slate-900">Não foi possível exibir esta nota</p>
                  <p className="text-xs text-slate-600 mt-1">{previewError}</p>
                </div>
              ) : previewTab === 'pdf' && previewPdfDocuments.length > 0 ? (
                <PdfPreviewPane documents={previewPdfDocuments} />
              ) : previewStructured ? (
                <div className="p-5 max-w-4xl mx-auto space-y-4">
                  {/* Registro de Cancelamento (organizado, exibido apenas para notas canceladas) */}
                  {previewNota.status_nota === 'cancelada' && (
                    <div className="bg-rose-50/70 border border-rose-200 rounded-xl p-4 space-y-2.5">
                      <div className="flex items-center gap-2 text-xs font-bold text-rose-800">
                        <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                        <span>Registro de Cancelamento</span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                        <div>
                          <div className="text-[11px] text-rose-700/80">Evento</div>
                          <div className="font-semibold text-rose-950 mt-0.5">
                            {getCodigoEventoCancelamentoLabel(previewNota.codigo_evento_cancelamento)}
                          </div>
                        </div>
                        {previewNota.cancelada_em && (
                          <div>
                            <div className="text-[11px] text-rose-700/80">Data e hora do cancelamento</div>
                            <div className="font-mono font-semibold tabular-nums text-rose-950 mt-0.5">
                              {formatDateTimeBR(previewNota.cancelada_em)}
                            </div>
                          </div>
                        )}
                        {previewNota.protocolo_cancelamento && (
                          <div>
                            <div className="text-[11px] text-rose-700/80">Protocolo</div>
                            <div className="font-mono font-semibold text-rose-950 mt-0.5 break-all">
                              {previewNota.protocolo_cancelamento}
                            </div>
                          </div>
                        )}
                      </div>
                      {previewNota.motivo_cancelamento && (
                        <div className="pt-2 border-t border-rose-200/70 text-xs">
                          <span className="text-[11px] text-rose-700/80 block">Motivo</span>
                          <span className="text-rose-950 font-medium">{previewNota.motivo_cancelamento}</span>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Vínculo com Condomínio */}
                  <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-[11px] font-semibold text-slate-500">Condomínio vinculado</div>
                      <div className="text-sm font-semibold text-slate-900 mt-0.5 truncate">
                        {previewNota.condominio_nome || 'Não vinculado automaticamente'}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <select
                        value={selectedLinkCondoId}
                        onChange={(e) => setSelectedLinkCondoId(e.target.value)}
                        className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2 text-slate-800 max-w-[240px]"
                      >
                        <option value="">Selecionar condomínio...</option>
                        {selectableCondominios.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.nome}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={
                          savingLink ||
                          !selectedLinkCondoId ||
                          selectedLinkCondoId === (previewNota.id_condominio || '')
                        }
                        onClick={() => void handleVincularManual(previewNota.id, selectedLinkCondoId)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer disabled:opacity-40"
                      >
                        <Link2 className="w-3.5 h-3.5" />
                        <span>Salvar vínculo</span>
                      </button>
                    </div>
                  </div>

                  {/* Chave de acesso / Código de verificação */}
                  {(previewStructured.chaveAcesso || previewStructured.codigoVerificacao) && (
                    <div className="bg-white border border-slate-200 rounded-xl p-4 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-[11px] font-semibold text-slate-500">
                          {previewStructured.chaveAcesso ? 'Chave de Acesso' : 'Código de Verificação'}
                        </div>
                        <div className="text-xs font-mono font-semibold text-slate-900 mt-1 break-all">
                          {previewStructured.chaveAcesso
                            ? formatChaveAcessoGrupos(previewStructured.chaveAcesso)
                            : previewStructured.codigoVerificacao}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          const val = previewStructured.chaveAcesso || previewStructured.codigoVerificacao || '';
                          navigator.clipboard?.writeText(val).then(() => {
                            setCopiedChave(true);
                            setTimeout(() => setCopiedChave(false), 1800);
                          });
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer shrink-0"
                      >
                        {copiedChave ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{copiedChave ? 'Copiado' : 'Copiar'}</span>
                      </button>
                    </div>
                  )}

                  {/* Prestador & Tomador */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5 text-xs">
                      <div className="text-[11px] font-semibold text-slate-500">Prestador / Emitente</div>
                      <div className="text-sm font-semibold text-slate-900">{previewStructured.prestador.razaoSocial}</div>
                      <div className="font-mono text-slate-600 tabular-nums">
                        {formatCnpjCpf(previewStructured.prestador.cnpjCpf)}
                        {previewStructured.prestador.inscricaoMunicipal
                          ? ` · IM ${previewStructured.prestador.inscricaoMunicipal}`
                          : ''}
                      </div>
                      <div className="text-slate-600">
                        {[
                          previewStructured.prestador.endereco.logradouro,
                          previewStructured.prestador.endereco.numero,
                          previewStructured.prestador.endereco.bairro,
                          previewStructured.prestador.endereco.municipio,
                          previewStructured.prestador.endereco.uf,
                        ]
                          .filter(Boolean)
                          .join(', ') || 'Endereço não informado'}
                      </div>
                    </div>

                    <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5 text-xs">
                      <div className="text-[11px] font-semibold text-slate-500">Tomador / Destinatário</div>
                      <div className="text-sm font-semibold text-slate-900">{previewStructured.tomador.razaoSocial}</div>
                      <div className="font-mono text-slate-600 tabular-nums">
                        {formatCnpjCpf(previewStructured.tomador.cnpjCpf)}
                      </div>
                      <div className="text-slate-600">
                        {[
                          previewStructured.tomador.endereco.logradouro,
                          previewStructured.tomador.endereco.numero,
                          previewStructured.tomador.endereco.bairro,
                          previewStructured.tomador.endereco.municipio,
                          previewStructured.tomador.endereco.uf,
                        ]
                          .filter(Boolean)
                          .join(', ') || 'Endereço não informado'}
                      </div>
                    </div>
                  </div>

                  {/* Discriminação dos Serviços */}
                  <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2 text-xs">
                    <div className="text-[11px] font-semibold text-slate-500">Discriminação dos Serviços</div>
                    <p className="text-slate-800 whitespace-pre-wrap leading-relaxed">
                      {previewStructured.discriminacao || 'Não informada no XML.'}
                    </p>
                  </div>

                  {/* Valores & Impostos Retidos */}
                  <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 text-xs">
                    <div className="text-[11px] font-semibold text-slate-500">Valores e Retenções</div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono tabular-nums">
                      <div>
                        <div className="text-[11px] font-sans text-slate-500">Valor dos Serviços</div>
                        <div className="text-sm font-bold text-slate-900 mt-0.5">
                          {formatBRL(previewStructured.valores.valorServicos)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] font-sans text-slate-500">
                          ISS ({previewStructured.valores.aliquotaIss.toFixed(2)}%){' '}
                          {previewStructured.valores.issRetido ? '· Retido' : ''}
                        </div>
                        <div className="text-sm font-semibold text-slate-800 mt-0.5">
                          {formatBRL(previewStructured.valores.valorIss)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] font-sans text-slate-500">Total de Retenções</div>
                        <div className="text-sm font-semibold text-slate-800 mt-0.5">
                          {formatBRL(previewStructured.valores.valorTotalRetencoes)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] font-sans text-slate-500">Valor Líquido</div>
                        <div className="text-sm font-bold text-blue-700 mt-0.5">
                          {formatBRL(previewStructured.valores.valorLiquido)}
                        </div>
                      </div>
                    </div>

                    <div className="pt-2.5 border-t border-slate-100 grid grid-cols-3 sm:grid-cols-5 gap-2 text-[11px] font-mono tabular-nums text-slate-600">
                      <div>PIS: {formatBRL(previewStructured.valores.valorPis)}</div>
                      <div>COFINS: {formatBRL(previewStructured.valores.valorCofins)}</div>
                      <div>INSS: {formatBRL(previewStructured.valores.valorInss)}</div>
                      <div>IRRF: {formatBRL(previewStructured.valores.valorIr)}</div>
                      <div>CSLL: {formatBRL(previewStructured.valores.valorCsll)}</div>
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
