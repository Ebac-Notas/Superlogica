import React, { useState, useRef, useMemo } from 'react';
import * as XLSX from 'xlsx';
import {
  FileText,
  UploadCloud,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Download,
  RotateCcw,
  Search,
  ChevronDown,
  ChevronUp,
  Layers,
  Building2,
  Calendar,
  ShieldCheck,
  Percent,
  Trash2,
  Users,
  Info,
  Check,
  FileSpreadsheet,
  Lock,
  ShieldAlert,
  Copy,
  X,
  Send,
  Edit2,
  Loader2,
} from 'lucide-react';
import {
  CondominioItem,
  ContaAnalitica,
  FORMAS_PAGAMENTO,
  getFormaPagamentoNome,
} from '../types';
import {
  submitDespesa,
  resolveOrCreateFavorecidoId,
  ApropriacaoInputItem,
} from '../lib/superlogica';
import {
  DarfDocumento,
  DarfCodigoTotal,
  DarfCodigoItem,
  parseLoteDarfPdfs,
  parsePersonaSqlReport,
  vincularDarfComPersonaSql,
  PersonaSqlRelatorio,
  formatMoedaBr,
  normalizarPeriodoApuracao,
  isReferenciaDecimoTerceiro,
  detectarDuplicidadesCondominio,
} from '../lib/darfParser';
import {
  CONDOMINIOS_LISTA_NEGRA_LIQUIDACAO,
  isCondominioNaListaNegraLiquidacao,
} from '../lib/stringUtils';

interface DarfBatchImportViewProps {
  sessionToken: string;
  condominios: CondominioItem[];
  contas: ContaAnalitica[];
  activeCondominioId: string;
  activeCondominioNome: string;
  onExpenseCreated?: () => void;
  onNavigateToList?: () => void;
}

const normalizeDateToIso = (raw?: string): string => {
  const s = String(raw || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const br = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (br) {
    return `${br[3]}-${br[2].padStart(2, '0')}-${br[1].padStart(2, '0')}`;
  }
  return new Date().toISOString().split('T')[0];
};

const round2 = (v: number) => Math.round(v * 100) / 100;

const getComplementoDarf = (periodoApuracao?: string): string =>
  isReferenciaDecimoTerceiro(periodoApuracao) ? '13º Salário' : '';

export interface ApropriacaoCalculada {
  codigoConta: string;
  nomeConta: string;
  valor: number;
  origem: string;
}

/**
 * Verifica se um item da guia DARF refere-se especificamente a Contribuintes Individuais
 * através da análise da Denominação e Detalhe da linha (e não pelo código de arrecadação).
 */
export function isItemContribuinteIndividual(item: DarfCodigoItem): boolean {
  const textoParaAnalise = `${item.denominacao} ${item.detalhe || ''}`
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  return (
    textoParaAnalise.includes('contribuinte individual') ||
    textoParaAnalise.includes('contribuintes individuais') ||
    textoParaAnalise.includes('contrib individual') ||
    textoParaAnalise.includes('contrib. indiv') ||
    textoParaAnalise.includes('contrib indiv') ||
    textoParaAnalise.includes('contrib.individual') ||
    textoParaAnalise.includes('autonomo') ||
    textoParaAnalise.includes('autonoma')
  );
}

/**
 * Calcula a separação de contas contábeis conforme as regras tributárias:
 * - 2.8.2 para INSS de nota (Cód 1162 - Guia DARF)
 * - 2.8.3 para PIS/COFINS/CSLL (Cód 5952 - Guia DARF)
 * - 2.8.4 para Imposto de Renda de nota (Cód 1708 - Guia DARF)
 * - 2.8.1 para INSS de contribuintes individuais (Análise da DESCRIÇÃO/Denominação das linhas da Guia DARF)
 * - 2.8.7 para IR de contribuintes individuais (Relatório Persona SQL)
 * - 2.1.5 para Encargos Sociais (todo o restante da guia)
 */
export function calcularApropriacoesDarf(doc: DarfDocumento): ApropriacaoCalculada[] {
  const apropriacoes: ApropriacaoCalculada[] = [];

  // 1. Retenções de Notas Fiscais (extraídas da Guia DARF)
  const item1162 = doc.totaisPorCodigo.find((t) => t.codigo === '1162');
  if (item1162 && item1162.valorTotal > 0) {
    apropriacoes.push({
      codigoConta: '2.8.2',
      nomeConta: 'INSS Retenção de NF (Cód. 1162)',
      valor: item1162.valorTotal,
      origem: 'Guia DARF (Cód. 1162)',
    });
  }

  const item5952 = doc.totaisPorCodigo.find((t) => t.codigo === '5952');
  if (item5952 && item5952.valorTotal > 0) {
    apropriacoes.push({
      codigoConta: '2.8.3',
      nomeConta: 'PIS/COFINS/CSLL Retido (Cód. 5952)',
      valor: item5952.valorTotal,
      origem: 'Guia DARF (Cód. 5952)',
    });
  }

  const item1708 = doc.totaisPorCodigo.find((t) => t.codigo === '1708');
  if (item1708 && item1708.valorTotal > 0) {
    apropriacoes.push({
      codigoConta: '2.8.4',
      nomeConta: 'IR Retido na Fonte (Cód. 1708)',
      valor: item1708.valorTotal,
      origem: 'Guia DARF (Cód. 1708)',
    });
  }

  // 2. INSS sobre Contribuintes Individuais (Conta 2.8.1)
  // Analisa estritamente a DESCRIÇÃO (Denominação e Detalhe) de cada linha da guia DARF
  let valorInssIndividuaisGuia = 0;
  const fontesIndividuais: string[] = [];

  doc.itens.forEach((item) => {
    // Ignora os códigos de retenção de nota já processados acima
    if (item.codigo === '1162' || item.codigo === '5952' || item.codigo === '1708') {
      return;
    }

    if (isItemContribuinteIndividual(item)) {
      valorInssIndividuaisGuia = Math.round((valorInssIndividuaisGuia + item.total) * 100) / 100;
      fontesIndividuais.push(`Cód. ${item.codigo} (${item.denominacao})`);
    }
  });

  // Se identificado pela descrição na guia DARF, utiliza com prioridade
  if (valorInssIndividuaisGuia > 0) {
    apropriacoes.push({
      codigoConta: '2.8.1',
      nomeConta: 'INSS - Contribuintes Individuais',
      valor: valorInssIndividuaisGuia,
      origem: `Guia DARF (Descrição: ${Array.from(new Set(fontesIndividuais)).join(', ')})`,
    });
  } else if (doc.dadosPersonaSql && doc.dadosPersonaSql.inssTotalIndividuais > 0) {
    // Fallback secundário se não detalhado nominalmente nas linhas da guia
    apropriacoes.push({
      codigoConta: '2.8.1',
      nomeConta: 'INSS - Contribuintes Individuais',
      valor: doc.dadosPersonaSql.inssTotalIndividuais,
      origem: 'Relatório Folha (Contribuição + Segurados)',
    });
  }

  // 3. IR sobre Contribuintes Individuais (Conta 2.8.7) - Obtido do Relatório Persona SQL
  if (doc.dadosPersonaSql && doc.dadosPersonaSql.irContribuintesIndividuais > 0) {
    apropriacoes.push({
      codigoConta: '2.8.7',
      nomeConta: 'IR - Contribuintes Individuais',
      valor: doc.dadosPersonaSql.irContribuintesIndividuais,
      origem: 'Relatório Folha (IR Contrib. Indiv.)',
    });
  }

  // 4. Encargos Sociais (Conta 2.1.5) -> Recebe a sobra exata da Guia DARF
  const somaOutras = apropriacoes.reduce((acc, a) => acc + a.valor, 0);
  const valorEncargos = Math.round((doc.valorTotal - somaOutras) * 100) / 100;

  if (valorEncargos > 0) {
    apropriacoes.push({
      codigoConta: '2.1.5',
      nomeConta: 'Encargos Sociais',
      valor: valorEncargos,
      origem: 'Restante da Guia (Previdência & Folha)',
    });
  } else if (apropriacoes.length === 0 && doc.valorTotal > 0) {
    apropriacoes.push({
      codigoConta: '2.1.5',
      nomeConta: 'Encargos Sociais',
      valor: doc.valorTotal,
      origem: 'Total da Guia DARF',
    });
  }

  return apropriacoes;
}

export const DarfBatchImportView: React.FC<DarfBatchImportViewProps> = ({
  sessionToken,
  condominios = [],
  contas = [],
  activeCondominioId,
  activeCondominioNome,
  onExpenseCreated,
  onNavigateToList,
}) => {
  const [darfs, setDarfs] = useState<DarfDocumento[]>([]);
  const [relatorioPersonaSql, setRelatorioPersonaSql] = useState<PersonaSqlRelatorio | null>(null);
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [isProcessingRelatorio, setIsProcessingRelatorio] = useState<boolean>(false);
  const [progresso, setProgresso] = useState<{ processados: number; total: number }>({ processados: 0, total: 0 });
  const [dragActive, setDragActive] = useState<boolean>(false);
  const [dragActiveRelatorio, setDragActiveRelatorio] = useState<boolean>(false);
  const [expandedDocs, setExpandedDocs] = useState<Record<string, boolean>>({});
  const [activeTab, setActiveTab] = useState<'documentos' | 'codigos_resumo' | 'apropriacoes'>('documentos');
  const [notice, setNotice] = useState<{ type: 'info' | 'warning' | 'error' | 'success'; text: string } | null>(null);

  // Filtros
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [filtroStatus, setFiltroStatus] = useState<'todos' | 'valido' | 'divergente' | 'erro'>('todos');
  const [filtroCodigo, setFiltroCodigo] = useState<string>('');
  const [filtroCadastro, setFiltroCadastro] = useState<'todos' | 'cadastrado' | 'nao_cadastrado'>('todos');
  const [apenasDuplicados, setApenasDuplicados] = useState<boolean>(false);
  const [duplicateConfirmAction, setDuplicateConfirmAction] = useState<'launch' | 'excel' | null>(null);

  // Parâmetros de Lançamento Direto
  const [fornecedorGlobal, setFornecedorGlobal] = useState<string>('Ministério da Fazenda');
  const [formaPagamentoGlobal, setFormaPagamentoGlobal] = useState<string>('0'); // 0: Boleto
  const [cadastrarComLiquidacao, setCadastrarComLiquidacao] = useState<boolean>(false);
  const [liquidarListaNegra, setLiquidarListaNegra] = useState<boolean>(false);
  const [dataLiquidacao, setDataLiquidacao] = useState<string>(
    new Date().toISOString().split('T')[0]
  );

  // Seleção, Edição Inline e Status de Envio Direto
  const [deselectedIds, setDeselectedIds] = useState<Record<string, boolean>>({});
  const [launchStatusMap, setLaunchStatusMap] = useState<
    Record<string, { status: 'pendente' | 'enviando' | 'sucesso' | 'erro'; idGerado?: string; respostaApi?: string }>
  >({});
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [submitProgress, setSubmitProgress] = useState<{ done: number; total: number; currentLabel: string }>({
    done: 0,
    total: 0,
    currentLabel: '',
  });
  const [submitSummary, setSubmitSummary] = useState<{ sucessos: number; erros: number } | null>(null);

  const [editingDocId, setEditingDocId] = useState<string | null>(null);
  const [editVencimento, setEditVencimento] = useState<string>('');
  const [editEmissao, setEditEmissao] = useState<string>('');
  const [editPeriodo, setEditPeriodo] = useState<string>('');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const relatorioInputRef = useRef<HTMLInputElement>(null);

  // Recalcula o cruzamento de DARFs sempre que relatorioPersonaSql ou a lista de condomínios da API mudar
  // Alterar ou vincular condomínio manualmente
  const handleVincularCondominio = (docId: string, condId: string) => {
    setDarfs((prev) =>
      prev.map((d) => {
        if (d.id !== docId) return d;
        if (!condId) {
          return {
            ...d,
            condominioSugeridoId: undefined,
            condominioSugeridoNome: d.razaoSocial || d.nomeArquivo,
            cadastradoNoSuperlogica: false,
          };
        }
        const cond = condominios.find((c) => String(c.id) === String(condId));
        return {
          ...d,
          condominioSugeridoId: cond ? cond.id : condId,
          condominioSugeridoNome: cond ? cond.nome : d.condominioSugeridoNome,
          cadastradoNoSuperlogica: Boolean(cond),
        };
      })
    );
  };

  // Recalcula o cruzamento de DARFs sempre que relatorioPersonaSql ou a lista de condomínios da API mudar
  const darfsCruzados = useMemo(() => {
    const vinculados = vincularDarfComPersonaSql(darfs, relatorioPersonaSql);
    return vinculados.map((doc) => {
      const cnpjLimpo = doc.cnpjLimpo;
      let matchedCondId: string | undefined = undefined;
      let matchedCondNome: string | undefined = undefined;

      if (condominios && condominios.length > 0) {
        // 1. Busca em tempo real por CNPJ (critério oficial unívoco)
        if (cnpjLimpo && cnpjLimpo.length >= 8) {
          const byCnpj = condominios.find((c) => {
            const cLimpo = String(c.cnpj || '').replace(/\D/g, '');
            return cLimpo && (cLimpo === cnpjLimpo || cLimpo.padStart(14, '0') === cnpjLimpo.padStart(14, '0'));
          });
          if (byCnpj) {
            matchedCondId = byCnpj.id;
            matchedCondNome = byCnpj.nome;
          }
        }

        // 2. Busca em tempo real por Nome / Razão Social APENAS se não achou por CNPJ
        // e APENAS entre condomínios que não tenham CNPJ conflitante cadastrado
        if (!matchedCondId && doc.razaoSocial) {
          const cleanNorm = (str: string) =>
            str
              .toLowerCase()
              .normalize('NFD')
              .replace(/[\u0300-\u036f]/g, '')
              .replace(/\b(condominio|edificio|residencial|bloco|conjunto|assoc|associacao|do|da|de|dos|das|e)\b/g, ' ')
              .replace(/[^a-z0-9]/g, ' ')
              .replace(/\s+/g, ' ')
              .trim();

          const docClean = cleanNorm(doc.razaoSocial);

          const candidatosSemConflito = condominios.filter((c) => {
            const cLimpo = String(c.cnpj || '').replace(/\D/g, '');
            if (cnpjLimpo && cLimpo && cLimpo !== cnpjLimpo && cLimpo.padStart(14, '0') !== cnpjLimpo.padStart(14, '0')) {
              return false;
            }
            return true;
          });

          const byNome = candidatosSemConflito.find((c) => {
            const cClean = cleanNorm(c.nome);
            const cFantasiaClean = cleanNorm(c.fantasia || '');
            return docClean.length >= 4 && (cClean === docClean || (cFantasiaClean && cFantasiaClean === docClean));
          });
          if (byNome) {
            matchedCondId = byNome.id;
            matchedCondNome = byNome.nome;
          }
        }
      }

      // Se o usuário vinculou manualmente ou se achou no sistema
      const finalCondId = matchedCondId || (doc.cadastradoNoSuperlogica ? doc.condominioSugeridoId : undefined);
      const isCadastrado = Boolean(finalCondId);

      // Se cadastrado no Superlógica, usa o nome do cadastro oficial.
      // Se NÃO for cadastrado no Superlógica, exibe a Razão Social da própria Guia!
      const finalCondNome = isCadastrado
        ? (matchedCondNome || (doc.cadastradoNoSuperlogica ? doc.condominioSugeridoNome : undefined) || doc.razaoSocial)
        : (doc.razaoSocial || doc.nomeArquivo);

      return {
        ...doc,
        condominioSugeridoId: finalCondId,
        condominioSugeridoNome: finalCondNome,
        cadastradoNoSuperlogica: isCadastrado,
      };
    });
  }, [darfs, relatorioPersonaSql, condominios]);

  // Manipulação de Arquivos DARF
  const handleFilesSelected = async (filesList: FileList | File[]) => {
    setNotice(null);
    const pdfFiles = Array.from(filesList).filter(
      (f) => f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf'
    );

    if (pdfFiles.length === 0) {
      setNotice({ type: 'warning', text: 'Selecione arquivos no formato PDF (Guias DARF / DCTFWeb).' });
      return;
    }

    setIsProcessing(true);
    setSubmitSummary(null);
    setProgresso({ processados: 0, total: pdfFiles.length });

    try {
      const resultados = await parseLoteDarfPdfs(
        pdfFiles,
        condominios,
        (processados, total) => {
          setProgresso({ processados, total });
        }
      );

      setDarfs((prev) => {
        const prevIds = new Set(prev.map((d) => d.nomeArquivo));
        const novos = resultados.filter((r) => !prevIds.has(r.nomeArquivo));
        return [...prev, ...novos];
      });
    } catch (err: any) {
      console.error('Erro ao processar lote de DARFs:', err);
      setNotice({ type: 'error', text: 'Ocorreu um erro no processamento de alguns arquivos PDF.' });
    } finally {
      setIsProcessing(false);
    }
  };

  // Upload do Relatório Resumo de Impostos (Nasajon Persona SQL)
  const handleRelatorioSelected = async (file: File) => {
    setNotice(null);
    if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
      setNotice({ type: 'warning', text: 'Selecione o arquivo PDF do Resumo de Impostos (Persona SQL).' });
      return;
    }

    setIsProcessingRelatorio(true);
    try {
      const relatorio = await parsePersonaSqlReport(file);
      setRelatorioPersonaSql(relatorio);
    } catch (err: any) {
      console.error('Erro ao processar relatório Persona SQL:', err);
      setNotice({ type: 'error', text: 'Falha ao processar o Relatório Persona SQL. Verifique se o PDF está acessível.' });
    } finally {
      setIsProcessingRelatorio(false);
    }
  };

  const handleRemoveRelatorio = () => {
    setRelatorioPersonaSql(null);
    if (relatorioInputRef.current) relatorioInputRef.current.value = '';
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
      handleFilesSelected(e.dataTransfer.files);
    }
  };

  const handleClear = () => {
    setDarfs([]);
    setExpandedDocs({});
    setDeselectedIds({});
    setLaunchStatusMap({});
    setSubmitSummary(null);
    setEditingDocId(null);
    setNotice(null);
    setSearchTerm('');
    setFiltroCodigo('');
    setFiltroCadastro('todos');
    setApenasDuplicados(false);
    setDuplicateConfirmAction(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleRemoveDoc = (id: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setDarfs((prev) => prev.filter((d) => d.id !== id));
    if (editingDocId === id) setEditingDocId(null);
  };

  const handleStartEditDoc = (doc: DarfDocumento, e: React.MouseEvent) => {
    e.stopPropagation();
    setEditingDocId(doc.id);
    setEditVencimento(doc.dataVencimento || '');
    setEditEmissao(doc.dataEmissao || doc.dataVencimento || '');
    setEditPeriodo(doc.periodoApuracao || '');
  };

  const handleSaveEditDoc = (docId: string) => {
    const periodoEditado = editPeriodo.trim();
    const periodoNormalizado = periodoEditado ? normalizarPeriodoApuracao(periodoEditado) : '';
    setDarfs((prev) =>
      prev.map((d) =>
        d.id === docId
          ? {
              ...d,
              dataVencimento: editVencimento.trim() || d.dataVencimento,
              dataEmissao: editEmissao.trim() || d.dataEmissao,
              periodoApuracao: periodoNormalizado || d.periodoApuracao,
            }
          : d
      )
    );
    setEditingDocId(null);
  };

  const toggleExpand = (id: string) => {
    setExpandedDocs((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const expandAll = () => {
    const next: Record<string, boolean> = {};
    darfsCruzados.forEach((d) => { next[d.id] = true; });
    setExpandedDocs(next);
  };

  const collapseAll = () => {
    setExpandedDocs({});
  };

  // Consolidação Global de Todos os Códigos de Receita
  const consolidadoCodigos = useMemo(() => {
    const mapa = new Map<string, { codigo: string; denominacao: string; totalGeral: number; numGuias: number; ocorrencias: number }>();

    darfsCruzados.forEach((doc) => {
      if (doc.status === 'erro') return;
      const codigosVistosNestaGuia = new Set<string>();

      doc.itens.forEach((item) => {
        const existente = mapa.get(item.codigo);
        const ehPrimeiraVezNestaGuia = !codigosVistosNestaGuia.has(item.codigo);
        codigosVistosNestaGuia.add(item.codigo);

        if (existente) {
          existente.totalGeral = Math.round((existente.totalGeral + item.total) * 100) / 100;
          existente.ocorrencias += 1;
          if (ehPrimeiraVezNestaGuia) existente.numGuias += 1;
        } else {
          mapa.set(item.codigo, {
            codigo: item.codigo,
            denominacao: item.denominacao,
            totalGeral: item.total,
            numGuias: 1,
            ocorrencias: 1,
          });
        }
      });
    });

    return Array.from(mapa.values()).sort((a, b) => b.totalGeral - a.totalGeral);
  }, [darfsCruzados]);

  // Estatísticas Gerais
  const stats = useMemo(() => {
    const totalGuias = darfsCruzados.length;
    const guiasValidas = darfsCruzados.filter((d) => d.status === 'valido').length;
    const guiasDivergentes = darfsCruzados.filter((d) => d.status === 'divergente').length;
    const guiasErro = darfsCruzados.filter((d) => d.status === 'erro').length;
    const guiasCadastradas = darfsCruzados.filter((d) => d.cadastradoNoSuperlogica).length;
    const guiasNaoCadastradas = darfsCruzados.filter((d) => !d.cadastradoNoSuperlogica).length;
    const guiasVinculadasRelatorio = darfsCruzados.filter((d) => !!d.dadosPersonaSql).length;
    const valorTotalGeral = darfsCruzados.reduce((acc, d) => acc + (d.valorTotal || 0), 0);
    const totalItensExtraidos = darfsCruzados.reduce((acc, d) => acc + (d.itens?.length || 0), 0);

    return {
      totalGuias,
      guiasValidas,
      guiasDivergentes,
      guiasErro,
      guiasCadastradas,
      guiasNaoCadastradas,
      guiasVinculadasRelatorio,
      valorTotalGeral,
      totalItensExtraidos,
    };
  }, [darfsCruzados]);

  // Cruzamento e Validação da Referência (Competência do Relatório vs Período de Apuração das Guias DARF)
  const analiseReferencias = useMemo(() => {
    if (!relatorioPersonaSql || darfsCruzados.length === 0) {
      return {
        temRelatorio: !!relatorioPersonaSql,
        temDivergencia: false,
        referenciaRelatorio: relatorioPersonaSql?.competenciaGlobal ? normalizarPeriodoApuracao(relatorioPersonaSql.competenciaGlobal) : '',
        referenciasGuias: [],
        guiasDivergentesRef: [],
        guiasValidasRef: [],
      };
    }

    const refRelatorio = normalizarPeriodoApuracao(relatorioPersonaSql.competenciaGlobal || '');
    const setGuias = new Set<string>();
    const guiasDivergentes: DarfDocumento[] = [];
    const guiasValidas: DarfDocumento[] = [];

    darfsCruzados.forEach((doc) => {
      const refDoc = normalizarPeriodoApuracao(doc.periodoApuracao || '');
      if (refDoc) setGuias.add(refDoc);

      // Se temos referência definida em ambos e elas não coincidem
      if (refRelatorio && refDoc && refDoc !== refRelatorio) {
        guiasDivergentes.push(doc);
      } else {
        guiasValidas.push(doc);
      }
    });

    const referenciasGuias = Array.from(setGuias);
    const temDivergencia = Boolean(refRelatorio && guiasDivergentes.length > 0);

    return {
      temRelatorio: true,
      temDivergencia,
      referenciaRelatorio: refRelatorio,
      referenciasGuias,
      guiasDivergentesRef: guiasDivergentes,
      guiasValidasRef: guiasValidas,
    };
  }, [relatorioPersonaSql, darfsCruzados]);

  // Análise de Duplicidades por Condomínio (mesmo condomínio com mais de um lançamento/PDF)
  const analiseDuplicidades = useMemo(
    () => detectarDuplicidadesCondominio(darfsCruzados),
    [darfsCruzados]
  );

  // Lista Filtrada de Documentos
  const filteredDarfs = useMemo(() => {
    return darfsCruzados.filter((doc) => {
      if (
        apenasDuplicados &&
        analiseDuplicidades.totalDocumentosEmDuplicidade > 0 &&
        !analiseDuplicidades.docIdParaGrupo.has(doc.id)
      ) {
        return false;
      }
      if (filtroStatus !== 'todos' && doc.status !== filtroStatus) return false;
      if (filtroCodigo && !doc.itens.some((i) => i.codigo === filtroCodigo)) return false;
      if (filtroCadastro === 'cadastrado' && !doc.cadastradoNoSuperlogica) return false;
      if (filtroCadastro === 'nao_cadastrado' && doc.cadastradoNoSuperlogica) return false;

      if (searchTerm.trim()) {
        const s = searchTerm.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        const docText = [
          doc.nomeArquivo,
          doc.razaoSocial,
          doc.cnpj,
          doc.periodoApuracao,
          doc.dataVencimento,
          doc.numeroDocumento,
          doc.condominioSugeridoNome,
          ...doc.itens.map((i) => `${i.codigo} ${i.denominacao}`),
        ]
          .join(' ')
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '');

        if (!docText.includes(s)) return false;
      }

      return true;
    });
  }, [darfsCruzados, apenasDuplicados, analiseDuplicidades, filtroStatus, filtroCodigo, filtroCadastro, searchTerm]);

  // Verifica se a guia está apta para lançamento direto na Superlógica
  const isDocLaunchReady = (doc: DarfDocumento): boolean => {
    if (doc.status === 'erro') return false;
    if (!doc.cadastradoNoSuperlogica || !doc.condominioSugeridoId) return false;
    if ((doc.valorTotal || 0) <= 0) return false;
    if (launchStatusMap[doc.id]?.status === 'sucesso') return false;
    return true;
  };

  const isDocSelected = (doc: DarfDocumento): boolean =>
    isDocLaunchReady(doc) && !deselectedIds[doc.id];

  const selectedReadyDarfs = useMemo(
    () => darfsCruzados.filter((d) => isDocSelected(d)),
    [darfsCruzados, deselectedIds, launchStatusMap]
  );

  const filteredSelectableDarfs = useMemo(
    () => filteredDarfs.filter((d) => isDocLaunchReady(d)),
    [filteredDarfs, launchStatusMap]
  );

  const isAllFilteredSelected =
    filteredSelectableDarfs.length > 0 && filteredSelectableDarfs.every((d) => !deselectedIds[d.id]);

  const handleToggleSelectAll = () => {
    const nextDeselect = isAllFilteredSelected;
    setDeselectedIds((prev) => {
      const next = { ...prev };
      filteredSelectableDarfs.forEach((d) => {
        if (nextDeselect) next[d.id] = true;
        else delete next[d.id];
      });
      return next;
    });
  };

  const handleToggleSelectOne = (docId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setDeselectedIds((prev) => {
      const next = { ...prev };
      if (next[docId]) delete next[docId];
      else next[docId] = true;
      return next;
    });
  };

  // Grupos duplicados que impactam o lançamento direto ou a planilha exportada
  const duplicidadesExportacao = useMemo(() => {
    return analiseDuplicidades.grupos.filter(
      (g) => g.cadastrado && g.documentos.filter((d) => d.status !== 'erro' && d.cadastradoNoSuperlogica).length > 1
    );
  }, [analiseDuplicidades]);

  const selectedHasDuplicates = useMemo(() => {
    const counts = new Map<string, number>();
    selectedReadyDarfs.forEach((d) => {
      if (d.condominioSugeridoId) {
        counts.set(d.condominioSugeridoId, (counts.get(d.condominioSugeridoId) || 0) + 1);
      }
    });
    for (const c of counts.values()) {
      if (c > 1) return true;
    }
    return false;
  }, [selectedReadyDarfs]);

  // Lançamento Direto em Lote na Superlógica (sem precisar exportar/reimportar Excel)
  const executeDirectLaunch = async () => {
    const targets = selectedReadyDarfs;
    if (targets.length === 0 || isSubmitting) return;

    setNotice(null);
    setDuplicateConfirmAction(null);
    setIsSubmitting(true);
    setSubmitSummary(null);
    setSubmitProgress({ done: 0, total: targets.length, currentLabel: '' });

    let sucessos = 0;
    let erros = 0;
    const fornecedorFinal = fornecedorGlobal.trim() || 'Ministério da Fazenda';
    const formaPagId = formaPagamentoGlobal || '0';

    for (let i = 0; i < targets.length; i++) {
      const doc = targets[i];
      const condId = doc.condominioSugeridoId!;
      const label = doc.condominioSugeridoNome || doc.razaoSocial || doc.nomeArquivo;

      setSubmitProgress({ done: i, total: targets.length, currentLabel: label });
      setLaunchStatusMap((prev) => ({
        ...prev,
        [doc.id]: { status: 'enviando' },
      }));

      try {
        const complementoDarf = getComplementoDarf(doc.periodoApuracao);
        const apropriacoesCalc = calcularApropriacoesDarf(doc);
        const apropriacoesPayload: ApropriacaoInputItem[] = apropriacoesCalc
          .filter((a) => a.valor > 0)
          .map((a) => ({
            conta: a.codigoConta,
            descricao: a.nomeConta,
            complemento: complementoDarf,
            valor: round2(a.valor),
            idGrupoSaldo: '1',
            grupoSaldo: 'Ordinário',
          }));

        const totalValor = round2(apropriacoesPayload.reduce((acc, a) => acc + Number(a.valor || 0), 0));
        if (apropriacoesPayload.length === 0 || totalValor <= 0) {
          throw new Error('Nenhuma apropriação contábil positiva encontrada para esta guia.');
        }

        const vencIso = normalizeDateToIso(doc.dataVencimento);
        const emissaoIso = normalizeDateToIso(doc.dataEmissao || doc.dataVencimento);
        const liqIso = dataLiquidacao || vencIso;

        let resolvedFornecedorId: string | undefined = undefined;
        try {
          resolvedFornecedorId = await resolveOrCreateFavorecidoId(
            sessionToken,
            condId,
            fornecedorFinal,
            formaPagId,
            []
          );
        } catch {
          // Segue com ST_NOME_CON se lookup falhar
        }

        const primaryAp = apropriacoesPayload[0];
        const condObj = condominios.find((c) => String(c.id) === String(condId));
        const isListaNegra = isCondominioNaListaNegraLiquidacao(
          condObj,
          doc.condominioSugeridoNome || doc.razaoSocial
        );
        const shouldLiquidar = cadastrarComLiquidacao && (!isListaNegra || liquidarListaNegra);

        const res = await submitDespesa(sessionToken, {
          origemAuditoria: 'darf',
          ID_CONDOMINIO_COND: condId,
          ID_PLANODECONTAS_PLC: primaryAp.conta,
          ST_CONTA_CONT: primaryAp.conta,
          ST_DESCRICAO_CONT: primaryAp.descricao || primaryAp.conta,
          ST_DESCRICAO_DES: complementoDarf,
          ID_GRUPOSALDO_GS: '1',
          ST_NOMEGRUPOSALDO_GS: 'Ordinário',
          ST_NOME_CON: fornecedorFinal,
          ID_CONTATO_CON: resolvedFornecedorId,
          ID_FAVORECIDO_CON: resolvedFornecedorId,
          ST_NOMERECEBEDOR_FAV: fornecedorFinal,
          VL_VALOR_DES: totalValor.toFixed(2),
          DT_VENCIMENTO_DES: vencIso,
          DT_DESPESA_DES: emissaoIso,
          ID_FORMA_PAG: formaPagId,
          ID_FORMAPAGAMENTO_FPG: formaPagId,
          ID_TIPO_DOC: '6', // Outros (conforme modelo DARF)
          ST_DOCUMENTO_DES: doc.periodoApuracao || '',
          ST_OBSERVACOES_DES: '',
          FL_RECORRENTE_DES: -1,
          apropriacoes: apropriacoesPayload,
          ...(shouldLiquidar && {
            IS_LIQUIDADA_IMEDIATA: true,
            DT_LIQUIDACAO_PDES: liqIso,
            cadastrarComLiquidacao: true,
            dataLiquidacao: liqIso,
            FL_LIQUIDAR_DES: '1',
            DT_LIQUIDACAO_DES: liqIso,
          }),
        });

        if (res.error) {
          erros += 1;
          setLaunchStatusMap((prev) => ({
            ...prev,
            [doc.id]: { status: 'erro', respostaApi: res.error },
          }));
        } else {
          sucessos += 1;
          const respData = Array.isArray(res.data) ? res.data[0] : res.data;
          const idGerado = String(
            respData?.id_despesa || respData?.id_despesa_des || respData?.id || 'Lançada'
          );
          setLaunchStatusMap((prev) => ({
            ...prev,
            [doc.id]: {
              status: 'sucesso',
              idGerado,
              respostaApi: respData?.msg || respData?.message || 'Lançada com sucesso',
            },
          }));
        }
      } catch (err: any) {
        erros += 1;
        setLaunchStatusMap((prev) => ({
          ...prev,
          [doc.id]: { status: 'erro', respostaApi: err?.message || 'Erro inesperado no envio.' },
        }));
      }
    }

    setSubmitProgress({ done: targets.length, total: targets.length, currentLabel: '' });
    setSubmitSummary({ sucessos, erros });
    setIsSubmitting(false);

    if (sucessos > 0) {
      onExpenseCreated?.();
    }
  };

  const handleRequestDirectLaunch = () => {
    setNotice(null);
    if (darfsCruzados.length === 0) return;

    // TRAVA OBRIGATÓRIA: É obrigatório anexar o Relatório de Contribuintes Individuais (Persona SQL)
    if (!relatorioPersonaSql) {
      setNotice({
        type: 'warning',
        text: 'Ação bloqueada: anexe o Relatório de Contribuintes Individuais (Persona SQL) acima antes de lançar as guias DARF.',
      });
      const el = document.getElementById('persona-sql-upload-card');
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    if (selectedReadyDarfs.length === 0) {
      setNotice({
        type: 'warning',
        text: 'Nenhuma guia DARF válida e vinculada a um condomínio cadastrado está selecionada para lançamento.',
      });
      return;
    }

    if (selectedHasDuplicates) {
      setDuplicateConfirmAction('launch');
      return;
    }

    void executeDirectLaunch();
  };

  // Exportar dados extraídos para Planilha Excel (opção secundária de controle)
  const executarExportToExcel = () => {
    if (darfsCruzados.length === 0) return;

    const darfsValidosCadastrados = darfsCruzados.filter(
      (doc) => doc.status !== 'erro' && doc.cadastradoNoSuperlogica
    );
    const darfsNaoCadastrados = darfsCruzados.filter(
      (doc) => doc.status !== 'erro' && !doc.cadastradoNoSuperlogica
    );

    if (darfsValidosCadastrados.length === 0) {
      setNotice({
        type: 'warning',
        text: 'Nenhuma das guias DARF analisadas pertence a um condomínio cadastrado no Superlógica.',
      });
      return;
    }

    const rows: any[] = [];
    let despesaCount = 1;
    const fornecedorFinal = fornecedorGlobal.trim() || 'Ministério da Fazenda';
    const formaPagNome = getFormaPagamentoNome(formaPagamentoGlobal || '0');

    darfsValidosCadastrados.forEach((doc) => {
      const condNome = doc.condominioSugeridoNome || 'Condomínio';
      const condFormatado = doc.condominioSugeridoId
        ? `[ID: ${doc.condominioSugeridoId}] ${condNome}`
        : condNome;

      const grupoDespesaNome = `Despesa${despesaCount}`;
      despesaCount++;

      const apropriacoes = calcularApropriacoesDarf(doc);

      const condObj = condominios.find((c) => String(c.id) === String(doc.condominioSugeridoId));
      const isListaNegra = isCondominioNaListaNegraLiquidacao(
        condObj,
        doc.condominioSugeridoNome || doc.razaoSocial
      );
      const shouldLiquidar = cadastrarComLiquidacao && (!isListaNegra || liquidarListaNegra);

      const complementoDarf = getComplementoDarf(doc.periodoApuracao);

      apropriacoes.forEach((aprop) => {
        const rowObj: Record<string, any> = {
          'Condomínio *': condFormatado,
          'Vencimento *': doc.dataVencimento || '',
          Data_Emissao: doc.dataEmissao || doc.dataVencimento || '',
          'Fornecedor *': fornecedorFinal,
          Favorecido: fornecedorFinal,
          'Conta_Categoria *': aprop.codigoConta,
          'Valor *': aprop.valor,
          Complemento: complementoDarf,
          Tipo_de_Documento: 'Outros',
          Numero_Documento: doc.periodoApuracao || '',
          Forma_de_Pagamento: formaPagNome,
          Agrupador_Despesa: grupoDespesaNome,
        };

        if (cadastrarComLiquidacao && dataLiquidacao) {
          rowObj['Data_Liquidacao'] = shouldLiquidar ? dataLiquidacao : '';
          rowObj['Liquidado'] = shouldLiquidar ? 'Sim' : 'Não';
        }

        rows.push(rowObj);
      });
    });

    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [
      { wch: 32 },
      { wch: 14 },
      { wch: 16 },
      { wch: 26 },
      { wch: 26 },
      { wch: 18 },
      { wch: 14 },
      { wch: 24 },
      { wch: 18 },
      { wch: 18 },
      { wch: 22 },
      { wch: 20 },
      ...(cadastrarComLiquidacao ? [{ wch: 16 }, { wch: 12 }] : []),
    ];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Despesas_Lote');
    XLSX.writeFile(wb, `Importacao_DARF_Consolidado_${new Date().toISOString().slice(0, 10)}.xlsx`);

    setNotice({
      type: 'success',
      text:
        darfsNaoCadastrados.length > 0
          ? `Planilha de controle gerada com ${darfsValidosCadastrados.length} guia(s) cadastradas (${darfsNaoCadastrados.length} guia(s) de condomínios não cadastrados foram ignoradas).`
          : `Planilha Excel de controle gerada com sucesso (${darfsValidosCadastrados.length} guia(s)).`,
    });
  };

  const handleExportToExcel = () => {
    setNotice(null);
    if (darfsCruzados.length === 0) return;

    if (!relatorioPersonaSql) {
      setNotice({
        type: 'warning',
        text: 'Ação bloqueada: anexe o Relatório de Contribuintes Individuais (Persona SQL) acima antes de exportar a planilha do DARF.',
      });
      const el = document.getElementById('persona-sql-upload-card');
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    const darfsValidosCadastrados = darfsCruzados.filter(
      (doc) => doc.status !== 'erro' && doc.cadastradoNoSuperlogica
    );

    if (darfsValidosCadastrados.length === 0) {
      setNotice({
        type: 'warning',
        text: 'Nenhuma das guias DARF analisadas pertence a um condomínio cadastrado no Superlógica.',
      });
      return;
    }

    if (duplicidadesExportacao.length > 0) {
      setDuplicateConfirmAction('excel');
      return;
    }

    executarExportToExcel();
  };

  return (
    <div className="space-y-5">
      {/* 1. Módulo Dedicado de Carregamento do Relatório Persona SQL (Resumo de Impostos / Contribuintes Individuais) */}
      <div
        id="persona-sql-upload-card"
        className={`bg-white border rounded-xl p-4 shadow-2xs transition-all ${
          !relatorioPersonaSql && darfsCruzados.length > 0
            ? 'border-amber-300 ring-2 ring-amber-200/60'
            : 'border-slate-200'
        }`}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
          <div className="flex items-center gap-2.5">
            <div
              className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                !relatorioPersonaSql && darfsCruzados.length > 0
                  ? 'bg-amber-100 text-amber-800'
                  : 'bg-indigo-50 text-indigo-700'
              }`}
            >
              <Users className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm font-bold text-slate-800">
                  Relatório de Contribuintes Individuais (Persona SQL)
                </h3>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wide bg-rose-100 text-rose-800 border border-rose-200 flex items-center gap-1">
                  <Lock className="w-2.5 h-2.5" /> Obrigatório para Lançar
                </span>
              </div>
              <p className="text-[11px] text-slate-500">
                PDF contendo o resumo da folha dos condomínios para segregar o <strong>2.8.7 (IR sobre Contribuintes Individuais)</strong>. Obrigatório anexar para lançar as guias DARF.
              </p>
            </div>
          </div>

          {relatorioPersonaSql && (
            <button
              type="button"
              onClick={handleRemoveRelatorio}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-semibold rounded-lg border border-rose-200 transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Descarregar / Excluir Relatório
            </button>
          )}
        </div>

        {!relatorioPersonaSql ? (
          <div
            onDragEnter={(e) => { e.preventDefault(); setDragActiveRelatorio(true); }}
            onDragLeave={(e) => { e.preventDefault(); setDragActiveRelatorio(false); }}
            onDragOver={(e) => { e.preventDefault(); setDragActiveRelatorio(true); }}
            onDrop={(e) => {
              e.preventDefault();
              setDragActiveRelatorio(false);
              if (e.dataTransfer.files && e.dataTransfer.files[0]) {
                handleRelatorioSelected(e.dataTransfer.files[0]);
              }
            }}
            onClick={() => relatorioInputRef.current?.click()}
            className={`mt-3 border-2 border-dashed rounded-lg p-4 text-center cursor-pointer transition-all ${
              dragActiveRelatorio
                ? 'border-indigo-500 bg-indigo-50/70'
                : 'border-slate-200 hover:border-indigo-400 bg-slate-50/50 hover:bg-slate-50'
            }`}
          >
            <input
              ref={relatorioInputRef}
              type="file"
              accept=".pdf,application/pdf"
              className="hidden"
              onChange={(e) => {
                if (e.target.files && e.target.files[0]) {
                  handleRelatorioSelected(e.target.files[0]);
                  e.target.value = '';
                }
              }}
            />
            <div className="flex items-center justify-center gap-2 text-xs text-slate-600 font-medium">
              {isProcessingRelatorio ? (
                <div className="w-4 h-4 border-2 border-indigo-600/30 border-t-indigo-600 rounded-full animate-spin" />
              ) : (
                <UploadCloud className="w-4 h-4 text-indigo-600" />
              )}
              <span>
                {isProcessingRelatorio
                  ? 'Processando todas as páginas do relatório...'
                  : 'Clique ou arraste o arquivo PDF do Resumo de Impostos (Folha Nasajon Persona SQL)'}
              </span>
            </div>
          </div>
        ) : (
          <div className="mt-3 bg-indigo-50/60 border border-indigo-200/80 rounded-lg p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-indigo-600 text-white flex items-center justify-center font-bold">
                <Check className="w-4 h-4" />
              </div>
              <div>
                <div className="font-bold text-slate-800 flex items-center gap-2">
                  <span>{relatorioPersonaSql.nomeArquivo}</span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-100 text-indigo-800">
                    {relatorioPersonaSql.totalPaginas} páginas
                  </span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">
                    {relatorioPersonaSql.condominios.length} condomínios apurados
                  </span>
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  Competência identificada: <strong>{relatorioPersonaSql.competenciaGlobal || 'Geral'}</strong> • Cruzamento automático ativo com as guias DARF.
                </div>
              </div>
            </div>

            <div className="text-right text-[11px] text-indigo-900 font-medium">
              {stats.guiasVinculadasRelatorio} de {stats.totalGuias} guias cruzadas
            </div>
          </div>
        )}
      </div>

      {/* 2. Área de Upload em Lote das Guias DARF (Drag and Drop para 100+ Arquivos) */}
      <div
        id="darf-drop-zone"
        onDragEnter={handleDrag}
        onDragLeave={handleDrag}
        onDragOver={handleDrag}
        onDrop={handleDrop}
        onClick={() => fileInputRef.current?.click()}
        className={`relative border-2 border-dashed rounded-xl p-8 sm:p-9 text-center transition-all cursor-pointer ${
          dragActive
            ? 'border-blue-500 bg-blue-50/60 shadow-md scale-[1.002]'
            : 'border-slate-300 hover:border-blue-400 bg-white hover:bg-slate-50/70 shadow-2xs'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,application/pdf"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              handleFilesSelected(e.target.files);
              e.target.value = '';
            }
          }}
        />

        <div className="max-w-xl mx-auto flex flex-col items-center justify-center space-y-2.5">
          <div className="w-12 h-12 rounded-2xl bg-blue-50 text-blue-700 flex items-center justify-center shadow-inner">
            {isProcessing ? (
              <div className="w-6 h-6 border-3 border-blue-700/30 border-t-blue-700 rounded-full animate-spin" />
            ) : (
              <UploadCloud className="w-6 h-6" />
            )}
          </div>

          <div>
            <h3 className="text-sm sm:text-base font-bold text-slate-800">
              {isProcessing
                ? `Analisando ${progresso.processados} de ${progresso.total} guias DARF...`
                : 'Upload em Lote de Guias DARF (PDF)'}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Arraste e solte até centenas de guias <strong>.pdf</strong> aqui ou clique para selecionar.
            </p>
          </div>

          {/* Barra de Progresso */}
          {isProcessing && (
            <div className="w-full max-w-md mt-2 space-y-1.5">
              <div className="w-full bg-slate-200 h-2.5 rounded-full overflow-hidden">
                <div
                  className="bg-blue-600 h-full rounded-full transition-all duration-150"
                  style={{
                    width: `${Math.round((progresso.processados / (progresso.total || 1)) * 100)}%`,
                  }}
                />
              </div>
              <div className="flex justify-between text-xs text-slate-500 font-medium">
                <span>Processamento algorítmico</span>
                <span>
                  {progresso.processados} / {progresso.total} ({Math.round((progresso.processados / (progresso.total || 1)) * 100)}%)
                </span>
              </div>
            </div>
          )}

          <div className="flex items-center gap-3 pt-1 text-[11px] text-slate-400 font-medium">
            <span className="flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" /> Leitura 100% Determinística
            </span>
            <span>•</span>
            <span>DCTFWeb / DARF</span>
            <span>•</span>
            <span>Até centenas de guias</span>
          </div>
        </div>
      </div>

      {/* 2.0 Trava de Segurança: Relatório Persona SQL Obrigatório */}
      {!relatorioPersonaSql && darfsCruzados.length > 0 && (
        <div className="bg-rose-50/95 border-2 border-rose-300 rounded-xl p-4 shadow-sm animate-in fade-in duration-200">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-rose-600 text-white flex items-center justify-center shrink-0 mt-0.5 shadow-xs">
              <Lock className="w-5 h-5" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-bold text-sm text-rose-950">
                  Trava Ativa: Relatório de Contribuintes Individuais (Persona SQL) Obrigatório
                </span>
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase bg-rose-200 text-rose-900 border border-rose-300">
                  Lançamento Bloqueado
                </span>
              </div>
              <div className="text-xs text-rose-900 mt-1 leading-relaxed">
                Para lançar as guias DARF na Superlógica, é indispensável anexar o <strong>Relatório de Contribuintes Individuais (Persona SQL)</strong> no campo acima. O cruzamento dos dados da folha garante que as retenções e a conta contábil <strong>2.8.7</strong> sejam calculadas com exatidão.
              </div>
              <button
                type="button"
                onClick={() => {
                  const el = document.getElementById('persona-sql-upload-card');
                  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  relatorioInputRef.current?.click();
                }}
                className="mt-2.5 inline-flex items-center gap-1.5 px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-lg shadow-xs transition-colors cursor-pointer"
              >
                <UploadCloud className="w-3.5 h-3.5" />
                Anexar Relatório Persona SQL Agora
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2.1 Aviso na Tela de Cruzamento de Referência / Competência */}
      {analiseReferencias.temRelatorio && darfsCruzados.length > 0 && (
        <>
          {analiseReferencias.temDivergencia ? (
            <div className="bg-amber-50/95 border-2 border-amber-400 rounded-xl p-4 shadow-sm animate-in fade-in duration-200">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-xl bg-amber-500 text-white flex items-center justify-center shrink-0 mt-0.5 shadow-xs">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-bold text-sm text-amber-950">
                      Aviso: Referência / Competência Divergente Detectada
                    </span>
                    <span className="px-2.5 py-0.5 rounded-full text-[11px] font-extrabold bg-amber-200 text-amber-950 border border-amber-300">
                      {analiseReferencias.guiasDivergentesRef.length} de {darfsCruzados.length} guia(s) divergente(s)
                    </span>
                  </div>
                  <div className="text-xs text-amber-900 mt-1.5 leading-relaxed">
                    A competência do relatório <strong>Persona SQL ({analiseReferencias.referenciaRelatorio})</strong> não coincide com o período de apuração das guias DARF carregadas (<strong>{analiseReferencias.referenciasGuias.join(', ') || 'Não identificado'}</strong>).
                  </div>
                  <div className="text-[11px] text-amber-800/90 mt-1">
                    ⚠️ <em>Atenção:</em> O cruzamento de retenções e valores da folha pode estar comparando meses distintos. Verifique se o relatório do Persona SQL pertence ao mesmo mês/ano das guias DARF.
                  </div>
                </div>
              </div>
            </div>
          ) : (
            analiseReferencias.referenciaRelatorio && (
              <div className="bg-emerald-50/90 border border-emerald-300/80 rounded-xl p-3 flex items-center justify-between gap-3 text-xs text-emerald-900 shadow-2xs">
                <div className="flex items-center gap-2.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>
                    <strong>Referência Validada:</strong> O relatório Persona SQL e as guias DARF correspondem à mesma competência contábil (<strong>{analiseReferencias.referenciaRelatorio}</strong>).
                  </span>
                </div>
              </div>
            )
          )}
        </>
      )}

      {/* 2.2 Aviso de Segurança: Duplicidade de Lançamentos por Condomínio */}
      {analiseDuplicidades.totalCondominiosDuplicados > 0 && (
        <div className="bg-rose-50/95 border-2 border-rose-400 rounded-xl p-4 shadow-sm animate-in fade-in duration-200">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-rose-600 text-white flex items-center justify-center shrink-0 mt-0.5 shadow-xs">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div className="flex-1 min-w-0 space-y-2.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-bold text-sm text-rose-950">
                    Aviso de Segurança: Duplicidade de Lançamentos Detectada
                  </span>
                  <span className="px-2.5 py-0.5 rounded-full text-[11px] font-extrabold bg-rose-200 text-rose-950 border border-rose-300">
                    {analiseDuplicidades.totalCondominiosDuplicados} condomínio(s) • {analiseDuplicidades.totalDocumentosEmDuplicidade} arquivos PDF
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('documentos');
                    setApenasDuplicados((prev) => !prev);
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-bold transition-colors cursor-pointer shrink-0 ${
                    apenasDuplicados
                      ? 'bg-rose-700 text-white shadow-xs'
                      : 'bg-white text-rose-800 border border-rose-300 hover:bg-rose-100'
                  }`}
                >
                  <Copy className="w-3.5 h-3.5" />
                  {apenasDuplicados ? 'Mostrar Todos os Condomínios' : 'Filtrar Apenas Duplicidades'}
                </button>
              </div>

              <p className="text-xs text-rose-900 leading-relaxed">
                O mesmo condomínio possui mais de uma guia DARF carregada. Verifique os arquivos PDF listados abaixo para evitar lançamentos duplicados (mesmo documento importado com nomes de arquivo diferentes):
              </p>

              <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                {analiseDuplicidades.grupos.map((grupo) => (
                  <div
                    key={grupo.key}
                    className="bg-white/95 border border-rose-200 rounded-lg p-2.5 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-bold text-slate-900">
                          {grupo.condominioNome}
                        </span>
                        {grupo.cnpj && (
                          <span className="text-[11px] font-mono text-slate-500">
                            CNPJ: {grupo.cnpj}
                          </span>
                        )}
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-200">
                          {grupo.documentos.length} lançamentos
                        </span>
                        {grupo.documentoIdenticoProvavel && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-100 text-amber-900 border border-amber-300">
                            Mesmo documento / valor detectado
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="divide-y divide-rose-100 border border-rose-100 rounded-md bg-rose-50/40">
                      {grupo.documentos.map((doc) => (
                        <div
                          key={doc.id}
                          className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]"
                        >
                          <div className="flex items-center gap-2 min-w-0 flex-wrap">
                            <FileText className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                            <span className="font-mono font-bold text-slate-800 truncate max-w-[260px] sm:max-w-md" title={doc.nomeArquivo}>
                              {doc.nomeArquivo}
                            </span>
                            <span className="text-slate-600 font-semibold font-mono">
                              {formatMoedaBr(doc.valorTotal)}
                            </span>
                            {doc.periodoApuracao && (
                              <span className="text-slate-500">Ref: {doc.periodoApuracao}</span>
                            )}
                            {doc.dataVencimento && (
                              <span className="text-slate-500">Venc: {doc.dataVencimento}</span>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={(e) => handleRemoveDoc(doc.id, e)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 bg-white hover:bg-rose-600 text-rose-700 hover:text-white border border-rose-200 rounded text-[10px] font-bold transition-colors cursor-pointer shrink-0"
                            title={`Remover ${doc.nomeArquivo}`}
                          >
                            <Trash2 className="w-3 h-3" />
                            Remover
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 3. Indicadores e Estatísticas */}
      {darfsCruzados.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs">
            <div className="text-xs font-medium text-slate-500 flex items-center gap-1.5">
              <FileText className="w-4 h-4 text-blue-600" /> Total de Guias
            </div>
            <div className="text-xl font-bold text-slate-800 mt-1">
              {stats.totalGuias}
            </div>
            <div className="text-[11px] font-medium mt-0.5 flex items-center gap-1">
              <span className="text-emerald-600">{stats.guiasCadastradas} cadastrados</span>
              {stats.guiasNaoCadastradas > 0 && (
                <>
                  <span className="text-slate-300">•</span>
                  <span className="text-rose-600">{stats.guiasNaoCadastradas} não cadastrados</span>
                </>
              )}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs">
            <div className="text-xs font-medium text-slate-500 flex items-center gap-1.5">
              <Percent className="w-4 h-4 text-emerald-600" /> Valor Total
            </div>
            <div className="text-xl font-bold text-emerald-700 mt-1 font-mono">
              {formatMoedaBr(stats.valorTotalGeral)}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">
              Soma total de todas as guias
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs">
            <div className="text-xs font-medium text-slate-500 flex items-center gap-1.5">
              <Layers className="w-4 h-4 text-indigo-600" /> Códigos Apurados
            </div>
            <div className="text-xl font-bold text-indigo-700 mt-1">
              {consolidadoCodigos.length}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">
              {stats.totalItensExtraidos} ocorrências
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs">
            <div className="text-xs font-medium text-slate-500 flex items-center gap-1.5">
              <Users className="w-4 h-4 text-indigo-600" /> Cruzamento Folha
            </div>
            <div className="text-xl font-bold text-slate-800 mt-1">
              {stats.guiasVinculadasRelatorio > 0 ? (
                <span className="text-indigo-600">{stats.guiasVinculadasRelatorio}/{stats.totalGuias}</span>
              ) : (
                <span className="text-slate-400 text-sm font-normal">Não carregado</span>
              )}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">
              {stats.guiasVinculadasRelatorio > 0 ? 'Individuais segregados' : 'Carregue o relatório acima'}
            </div>
          </div>
        </div>
      )}

      {/* Avisos inline & Resultado do Lançamento */}
      {notice && (
        <div
          className={`p-3.5 rounded-xl border text-xs flex items-center justify-between gap-3 ${
            notice.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-900'
              : notice.type === 'warning'
              ? 'bg-amber-50 border-amber-200 text-amber-900'
              : notice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-blue-50 border-blue-200 text-blue-900'
          }`}
        >
          <span className="flex items-center gap-2 font-medium">
            {notice.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            {notice.text}
          </span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {isSubmitting && (
        <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between text-xs font-bold text-blue-900">
            <span className="flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
              Lançando guias DARF na Superlógica ({submitProgress.done}/{submitProgress.total})...
            </span>
            <span className="truncate max-w-xs font-normal text-blue-700">
              {submitProgress.currentLabel}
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

      {submitSummary && !isSubmitting && (
        <div
          className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
            submitSummary.erros === 0
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-amber-50 border-amber-200 text-amber-900'
          }`}
        >
          <div className="flex items-center gap-2.5 text-xs">
            {submitSummary.erros === 0 ? (
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
            ) : (
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
            )}
            <div>
              <strong className="block text-sm">Lançamento concluído</strong>
              <span>
                {submitSummary.sucessos} guia(s) lançada(s) com sucesso
                {submitSummary.erros > 0 ? ` • ${submitSummary.erros} erro(s) (revise e tente novamente)` : ''}.
              </span>
            </div>
          </div>
          {onNavigateToList && submitSummary.sucessos > 0 && (
            <button
              type="button"
              onClick={onNavigateToList}
              className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-lg transition-colors cursor-pointer shrink-0"
            >
              Ver em Despesas
            </button>
          )}
        </div>
      )}

      {/* 4. Lista de Documentos, Apropriações e Lançamento Direto */}
      {darfsCruzados.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl shadow-2xs overflow-hidden">
          {/* Configurações de Lançamento Direto */}
          <div className="p-3.5 sm:p-4 border-b border-slate-200 bg-slate-50/70 space-y-3">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  onClick={() => setActiveTab('documentos')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    activeTab === 'documentos'
                      ? 'bg-blue-600 text-white shadow-xs'
                      : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  Guias DARF ({filteredDarfs.length})
                </button>

                <button
                  type="button"
                  onClick={() => setActiveTab('codigos_resumo')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    activeTab === 'codigos_resumo'
                      ? 'bg-blue-600 text-white shadow-xs'
                      : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  Totais por Código ({consolidadoCodigos.length})
                </button>
              </div>

              {/* Ações Principais: Lançar Direto + Excel Secundário */}
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={handleRequestDirectLaunch}
                  disabled={isSubmitting || selectedReadyDarfs.length === 0}
                  className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-lg shadow-xs transition-all cursor-pointer disabled:opacity-50 ${
                    !relatorioPersonaSql
                      ? 'bg-amber-600 hover:bg-amber-700 text-white'
                      : 'bg-blue-600 hover:bg-blue-700 text-white'
                  }`}
                  title={
                    !relatorioPersonaSql
                      ? 'Bloqueado: anexe o Relatório de Contribuintes Individuais (Persona SQL) para lançar'
                      : 'Lança as guias DARF selecionadas diretamente na API da Superlógica'
                  }
                >
                  {isSubmitting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : !relatorioPersonaSql ? (
                    <Lock className="w-3.5 h-3.5" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  <span>Lançar na Superlógica ({selectedReadyDarfs.length})</span>
                  {!relatorioPersonaSql && (
                    <span className="ml-0.5 px-1.5 py-0.5 rounded bg-black/20 text-[10px] font-bold">
                      Requer Relatório
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleExportToExcel}
                  disabled={isSubmitting}
                  className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-semibold rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                  title="Opção secundária: exporta planilha Excel (.xlsx) para controle externo"
                >
                  <Download className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Excel (.xlsx)</span>
                </button>

                <button
                  type="button"
                  onClick={handleClear}
                  disabled={isSubmitting}
                  className="inline-flex items-center gap-1 px-3 py-2 bg-white border border-slate-200 hover:bg-rose-50 hover:text-rose-700 text-slate-600 text-xs font-medium rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Limpar
                </button>
              </div>
            </div>

            {/* Parâmetros Globais do Lançamento */}
            <div className="pt-2.5 border-t border-slate-200/70 flex flex-wrap items-center gap-3 text-xs">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-semibold text-slate-500">Fornecedor:</span>
                <input
                  type="text"
                  value={fornecedorGlobal}
                  onChange={(e) => setFornecedorGlobal(e.target.value)}
                  className="px-2.5 py-1 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-800 w-48 focus:ring-1 focus:ring-blue-500 outline-none"
                />
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-semibold text-slate-500">Pagamento:</span>
                <select
                  value={formaPagamentoGlobal}
                  onChange={(e) => setFormaPagamentoGlobal(e.target.value)}
                  className="px-2.5 py-1 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-800 outline-none cursor-pointer"
                >
                  {FORMAS_PAGAMENTO.map((fp) => (
                    <option key={fp.id} value={fp.id}>
                      {fp.nome}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-2 px-3 py-1 bg-white border border-slate-200 rounded-lg">
                <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={cadastrarComLiquidacao}
                    onChange={(e) => setCadastrarComLiquidacao(e.target.checked)}
                    className="w-4 h-4 rounded text-blue-600 focus:ring-blue-500 border-slate-300 cursor-pointer"
                  />
                  <span>Cadastrar já liquidada</span>
                </label>

                {cadastrarComLiquidacao && (
                  <div className="flex items-center gap-1.5 pl-2 border-l border-slate-200">
                    <Calendar className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                    <input
                      type="date"
                      value={dataLiquidacao}
                      onChange={(e) => setDataLiquidacao(e.target.value)}
                      className="px-2 py-0.5 bg-blue-50/50 border border-blue-200 rounded text-xs font-medium text-blue-900 outline-none focus:ring-1 focus:ring-blue-500"
                      title="Data da liquidação das despesas lançadas"
                    />
                  </div>
                )}

                <label
                  className="flex items-center gap-2 pl-2 border-l border-slate-200 text-xs font-semibold text-slate-700 cursor-pointer select-none"
                  title={`Lista negra (${CONDOMINIOS_LISTA_NEGRA_LIQUIDACAO.length}): ${CONDOMINIOS_LISTA_NEGRA_LIQUIDACAO.join(', ')}`}
                >
                  <input
                    type="checkbox"
                    checked={liquidarListaNegra}
                    onChange={(e) => setLiquidarListaNegra(e.target.checked)}
                    className="w-4 h-4 rounded text-blue-600 focus:ring-blue-500 border-slate-300 cursor-pointer"
                  />
                  <span>Liquidar também lista negra</span>
                </label>
              </div>
            </div>
          </div>

          {/* Barra de Busca e Filtros */}
          <div className="p-3 border-b border-slate-100 flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-center justify-between text-xs bg-white">
            <div className="relative flex-1 max-w-md">
              <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Buscar por condomínio, CNPJ, código, documento..."
                className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs focus:ring-2 focus:ring-blue-500 focus:bg-white outline-none transition-all"
              />
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <select
                value={filtroCadastro}
                onChange={(e) => setFiltroCadastro(e.target.value as any)}
                className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700 font-medium outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="todos">Todos os Condomínios ({darfsCruzados.length})</option>
                <option value="cadastrado">Cadastrados no Superlógica ({stats.guiasCadastradas})</option>
                <option value="nao_cadastrado">Não Cadastrados ({stats.guiasNaoCadastradas})</option>
              </select>

              <select
                value={filtroCodigo}
                onChange={(e) => setFiltroCodigo(e.target.value)}
                className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700 font-medium outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="">Todos os Códigos</option>
                {consolidadoCodigos.map((c) => (
                  <option key={c.codigo} value={c.codigo}>
                    {c.codigo} - {c.denominacao.slice(0, 30)}...
                  </option>
                ))}
              </select>

              <select
                value={filtroStatus}
                onChange={(e) => setFiltroStatus(e.target.value as any)}
                className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700 font-medium outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="todos">Todos os Status</option>
                <option value="valido">Válidos (Íntegros)</option>
                <option value="divergente">Com Divergência</option>
                <option value="erro">Com Erro</option>
              </select>

              {analiseDuplicidades.totalDocumentosEmDuplicidade > 0 && (
                <button
                  type="button"
                  onClick={() => setApenasDuplicados((prev) => !prev)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                    apenasDuplicados
                      ? 'bg-rose-600 text-white border-rose-600 shadow-xs'
                      : 'bg-rose-50 text-rose-800 border-rose-300 hover:bg-rose-100'
                  }`}
                >
                  <ShieldAlert className="w-3.5 h-3.5" />
                  <span>Duplicidades ({analiseDuplicidades.totalDocumentosEmDuplicidade})</span>
                </button>
              )}

              {activeTab === 'documentos' && (
                <div className="flex items-center gap-1 border-l border-slate-200 pl-2">
                  <button
                    type="button"
                    onClick={expandAll}
                    className="px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded text-[11px] font-medium transition-colors cursor-pointer"
                  >
                    Expandir
                  </button>
                  <button
                    type="button"
                    onClick={collapseAll}
                    className="px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded text-[11px] font-medium transition-colors cursor-pointer"
                  >
                    Recolher
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Aba 1: Lista de Guias DARF com Apropriações */}
          {activeTab === 'documentos' && (
            <div className="divide-y divide-slate-100">
              {filteredSelectableDarfs.length > 0 && (
                <div className="px-4 py-2 bg-slate-50/80 flex items-center justify-between text-xs">
                  <label className="inline-flex items-center gap-2 font-semibold text-slate-700 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={isAllFilteredSelected}
                      onChange={handleToggleSelectAll}
                      disabled={isSubmitting}
                      className="w-4 h-4 rounded text-blue-600 border-slate-300 focus:ring-blue-500 cursor-pointer"
                    />
                    <span>
                      Selecionar todas aptas ({filteredSelectableDarfs.length})
                    </span>
                  </label>
                  <span className="text-[11px] text-slate-500 font-medium">
                    {selectedReadyDarfs.length} selecionada(s) para envio
                  </span>
                </div>
              )}

              {filteredDarfs.length === 0 ? (
                <div className="p-8 text-center text-slate-500 text-xs sm:text-sm">
                  Nenhuma guia encontrada com os filtros selecionados.
                </div>
              ) : (
                filteredDarfs.map((doc, idx) => {
                  const isExpanded = !!expandedDocs[doc.id];
                  const isEditing = editingDocId === doc.id;
                  const hasDiscrepancy = doc.status === 'divergente';
                  const isError = doc.status === 'erro';
                  const apropriacoes = calcularApropriacoesDarf(doc);
                  const grupoDuplicidade = analiseDuplicidades.docIdParaGrupo.get(doc.id);
                  const isDuplicado = Boolean(grupoDuplicidade);
                  const launchInfo = launchStatusMap[doc.id];
                  const canSelect = isDocLaunchReady(doc);
                  const isChecked = isDocSelected(doc);

                  return (
                    <div
                      key={doc.id}
                      className={`transition-colors ${
                        launchInfo?.status === 'sucesso'
                          ? 'bg-emerald-50/30'
                          : isDuplicado
                          ? 'bg-rose-50/40 border-l-4 border-l-rose-500'
                          : isError
                          ? 'bg-rose-50/40'
                          : hasDiscrepancy
                          ? 'bg-amber-50/30'
                          : idx % 2 === 0
                          ? 'bg-white'
                          : 'bg-slate-50/25'
                      }`}
                    >
                      {/* Linha Resumo do Documento */}
                      <div
                        onClick={() => toggleExpand(doc.id)}
                        className="p-3.5 sm:p-4 cursor-pointer hover:bg-slate-100/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="flex items-start gap-2.5 flex-1 min-w-0">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            disabled={!canSelect || isSubmitting}
                            onClick={(e) => handleToggleSelectOne(doc.id, e)}
                            onChange={() => {}}
                            className="mt-1 w-4 h-4 rounded text-blue-600 border-slate-300 focus:ring-blue-500 cursor-pointer disabled:opacity-35 shrink-0"
                            title={
                              canSelect
                                ? 'Incluir ou remover esta guia do lançamento'
                                : launchInfo?.status === 'sucesso'
                                ? 'Guia já lançada na Superlógica'
                                : 'Vincule a um condomínio cadastrado para habilitar o lançamento'
                            }
                          />

                          <button
                            type="button"
                            className="mt-0.5 text-slate-400 hover:text-slate-600 cursor-pointer"
                          >
                            {isExpanded ? (
                              <ChevronUp className="w-4 h-4 text-blue-600" />
                            ) : (
                              <ChevronDown className="w-4 h-4" />
                            )}
                          </button>

                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-bold text-xs sm:text-sm text-slate-900 truncate">
                                {doc.cadastradoNoSuperlogica
                                  ? (doc.condominioSugeridoNome || doc.razaoSocial || doc.nomeArquivo)
                                  : (doc.razaoSocial || doc.nomeArquivo)}
                              </span>

                              {doc.cadastradoNoSuperlogica ? (
                                <div
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <Building2 className="w-3 h-3 text-emerald-600 shrink-0" />
                                  <span>Condomínio Cadastrado {doc.condominioSugeridoId ? `(ID ${doc.condominioSugeridoId})` : ''}</span>
                                  <select
                                    value={doc.condominioSugeridoId || ''}
                                    onChange={(e) => handleVincularCondominio(doc.id, e.target.value)}
                                    className="text-[10px] bg-white border border-emerald-300 rounded px-1 py-0.5 ml-1 text-slate-700 outline-none cursor-pointer"
                                    title="Trocar condomínio vinculado"
                                  >
                                    {condominios.map((c) => (
                                      <option key={c.id} value={c.id}>
                                        [{c.id}] {c.nome}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              ) : (
                                <div
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-200"
                                  onClick={(e) => e.stopPropagation()}
                                  title="Condomínio não encontrado no Superlógica pelo CNPJ. Esta guia não entrará na planilha automaticamente a menos que vinculada."
                                >
                                  <AlertTriangle className="w-3 h-3 text-rose-600 shrink-0" />
                                  <span>Não Cadastrado no Superlógica (Não será lançada)</span>
                                  <select
                                    value={doc.condominioSugeridoId || ''}
                                    onChange={(e) => handleVincularCondominio(doc.id, e.target.value)}
                                    className="text-[10px] bg-white border border-rose-300 rounded px-1 py-0.5 ml-1 text-slate-700 outline-none cursor-pointer"
                                    title="Vincular manualmente a um condomínio cadastrado"
                                  >
                                    <option value="">Vincular manualmente...</option>
                                    {condominios.map((c) => (
                                      <option key={c.id} value={c.id}>
                                        [{c.id}] {c.nome}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              )}

                              {doc.dadosPersonaSql && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-100 text-indigo-800">
                                  <Users className="w-3 h-3" /> Folha Vinculada
                                </span>
                              )}

                              {analiseReferencias.temRelatorio && doc.periodoApuracao && analiseReferencias.referenciaRelatorio && normalizarPeriodoApuracao(doc.periodoApuracao) !== analiseReferencias.referenciaRelatorio && (
                                <span
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300"
                                  title={`Esta guia possui período de apuração (${doc.periodoApuracao}) diferente da competência do relatório Persona SQL (${analiseReferencias.referenciaRelatorio}).`}
                                >
                                  <AlertTriangle className="w-3 h-3 text-amber-700" />
                                  Ref. Guia ({doc.periodoApuracao}) ≠ Relatório ({analiseReferencias.referenciaRelatorio})
                                </span>
                              )}

                              {doc.status === 'valido' && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-100 text-emerald-800">
                                  <CheckCircle2 className="w-3 h-3" /> Íntegro
                                </span>
                              )}

                              {doc.status === 'divergente' && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-100 text-amber-800">
                                  <AlertTriangle className="w-3 h-3" /> Diferença ({formatMoedaBr(doc.diferenca)})
                                </span>
                              )}

                              {isDuplicado && grupoDuplicidade && (
                                <span
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-rose-600 text-white shadow-2xs"
                                  title={`Condomínio com ${grupoDuplicidade.documentos.length} guias carregadas: ${grupoDuplicidade.documentos.map((d) => d.nomeArquivo).join(', ')}`}
                                >
                                  <ShieldAlert className="w-3 h-3" />
                                  Duplicidade ({grupoDuplicidade.documentos.length} PDFs)
                                </span>
                              )}

                              {doc.status === 'erro' && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-rose-100 text-rose-800">
                                  <XCircle className="w-3 h-3" /> Erro de Leitura
                                </span>
                              )}

                              {launchInfo?.status === 'enviando' && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-100 text-blue-800">
                                  <Loader2 className="w-3 h-3 animate-spin" /> Enviando...
                                </span>
                              )}

                              {launchInfo?.status === 'sucesso' && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-600 text-white">
                                  <CheckCircle2 className="w-3 h-3" /> Lançada {launchInfo.idGerado ? `(#${launchInfo.idGerado})` : ''}
                                </span>
                              )}

                              {launchInfo?.status === 'erro' && (
                                <span
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-300"
                                  title={launchInfo.respostaApi}
                                >
                                  <XCircle className="w-3 h-3" /> Erro no envio: {launchInfo.respostaApi?.slice(0, 60)}
                                </span>
                              )}
                            </div>

                            {/* Detalhes de Identificação */}
                            <div className="flex items-center gap-3 sm:gap-4 mt-1 text-[11px] text-slate-500 flex-wrap">
                              <span className="inline-flex items-center gap-1 font-mono text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded" title={doc.nomeArquivo}>
                                <FileText className="w-3 h-3 text-slate-400 shrink-0" />
                                {doc.nomeArquivo}
                              </span>
                              {doc.cnpj && (
                                <span className="font-mono text-slate-600">CNPJ: {doc.cnpj}</span>
                              )}
                              {doc.periodoApuracao && (
                                <span>Ref/PA: <strong>{doc.periodoApuracao}</strong></span>
                              )}
                              {isReferenciaDecimoTerceiro(doc.periodoApuracao) && (
                                <span className="text-indigo-700 font-medium">
                                  Complemento: <strong>13º Salário</strong>
                                </span>
                              )}
                              {doc.dataEmissao && (
                                <span>Emissão: <strong>{doc.dataEmissao}</strong></span>
                              )}
                              {doc.dataVencimento && (
                                <span className="flex items-center gap-1">
                                  <Calendar className="w-3 h-3" /> Venc: <strong>{doc.dataVencimento}</strong>
                                </span>
                              )}
                              <span className="text-slate-400">
                                ({doc.itens.length} códigos • {apropriacoes.length} contas)
                              </span>
                            </div>
                          </div>
                        </div>

                        {/* Valor Total da Guia e Remover */}
                        <div className="flex items-center justify-between sm:justify-end gap-3 pl-7 sm:pl-0">
                          <div className="text-left sm:text-right">
                            <div className="text-sm sm:text-base font-bold text-slate-900 font-mono">
                              {formatMoedaBr(doc.valorTotal)}
                            </div>
                            {doc.linhaDigitavel && (
                              <div className="text-[10px] text-slate-400 font-mono hidden sm:block truncate max-w-[200px]">
                                {doc.linhaDigitavel}
                              </div>
                            )}
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={(e) => handleStartEditDoc(doc, e)}
                              disabled={isSubmitting || launchInfo?.status === 'sucesso'}
                              className="p-1.5 rounded-lg text-slate-400 hover:text-blue-600 hover:bg-blue-50 transition-colors cursor-pointer disabled:opacity-40"
                              title="Editar vencimento, emissão ou referência"
                            >
                              <Edit2 className="w-4 h-4" />
                            </button>

                            <button
                              type="button"
                              onClick={(e) => handleRemoveDoc(doc.id, e)}
                              disabled={isSubmitting}
                              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer disabled:opacity-40"
                              title={`Remover guia ${doc.nomeArquivo}`}
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      </div>

                      {/* Edição Inline de Datas / Referência */}
                      {isEditing && (
                        <div
                          className="px-4 py-3 bg-blue-50/60 border-t border-blue-200 flex flex-wrap items-center justify-between gap-3 text-xs"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="flex flex-wrap items-center gap-3">
                            <span className="font-bold text-blue-900">Editar dados da guia:</span>
                            <label className="flex items-center gap-1.5">
                              <span className="text-slate-600 font-semibold">Vencimento:</span>
                              <input
                                type="text"
                                placeholder="DD/MM/AAAA"
                                value={editVencimento}
                                onChange={(e) => setEditVencimento(e.target.value)}
                                className="w-28 px-2 py-1 bg-white border border-slate-300 rounded font-semibold text-slate-800 outline-none focus:ring-1 focus:ring-blue-500"
                              />
                            </label>
                            <label className="flex items-center gap-1.5">
                              <span className="text-slate-600 font-semibold">Emissão:</span>
                              <input
                                type="text"
                                placeholder="DD/MM/AAAA"
                                value={editEmissao}
                                onChange={(e) => setEditEmissao(e.target.value)}
                                className="w-28 px-2 py-1 bg-white border border-slate-300 rounded font-semibold text-slate-800 outline-none focus:ring-1 focus:ring-blue-500"
                              />
                            </label>
                            <label className="flex items-center gap-1.5">
                              <span className="text-slate-600 font-semibold">Ref/Nº Doc:</span>
                              <input
                                type="text"
                                placeholder="MM/AAAA"
                                value={editPeriodo}
                                onChange={(e) => setEditPeriodo(e.target.value)}
                                className="w-24 px-2 py-1 bg-white border border-slate-300 rounded font-semibold text-slate-800 outline-none focus:ring-1 focus:ring-blue-500"
                              />
                            </label>
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleSaveEditDoc(doc.id)}
                              className="px-3 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded font-bold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" />
                              Salvar
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingDocId(null)}
                              className="px-2.5 py-1 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded font-semibold cursor-pointer"
                            >
                              Cancelar
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Tabela de Composição Interna e Apropriações */}
                      {isExpanded && (
                        <div className="px-4 pb-4 pt-1 bg-slate-50/70 border-t border-slate-100 space-y-3">
                          {/* 1. Mapeamento para Lançamento Superlógica */}
                          <div className="bg-white rounded-lg border border-indigo-200 overflow-hidden shadow-xs">
                            <div className="px-3 py-2 bg-indigo-50/70 border-b border-indigo-100 flex items-center justify-between text-xs font-bold text-indigo-900">
                              <span className="flex items-center gap-1.5">
                                <FileSpreadsheet className="w-3.5 h-3.5 text-indigo-600" />
                                Apropriações Geradas para o Superlógica ({apropriacoes.length} contas na mesma despesa)
                              </span>
                              <span className="text-[11px] font-normal text-indigo-700">
                                Agrupador: <strong className="font-mono">Despesa{idx + 1}</strong>
                              </span>
                            </div>

                            <div className="overflow-x-auto">
                              <table className="w-full text-left text-xs">
                                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 text-[11px] uppercase tracking-wider font-semibold">
                                  <tr>
                                    <th className="px-3 py-2 w-24">Conta Categoria</th>
                                    <th className="px-3 py-2">Descrição Contábil</th>
                                    <th className="px-3 py-2">Origem da Informação</th>
                                    <th className="px-3 py-2 w-32 text-right">Valor Apropriado</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100 font-sans">
                                  {apropriacoes.map((aprop, aIdx) => (
                                    <tr key={aIdx} className="hover:bg-indigo-50/20">
                                      <td className="px-3 py-2 font-mono font-bold text-indigo-700 bg-indigo-50/30">
                                        {aprop.codigoConta}
                                      </td>
                                      <td className="px-3 py-2 font-medium text-slate-800">
                                        {aprop.nomeConta}
                                      </td>
                                      <td className="px-3 py-2 text-slate-500 text-[11px]">
                                        {aprop.origem}
                                      </td>
                                      <td className="px-3 py-2 text-right font-mono font-bold text-slate-900">
                                        {formatMoedaBr(aprop.valor)}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                                <tfoot className="bg-indigo-50/40 border-t border-indigo-100 font-semibold text-xs">
                                  <tr>
                                    <td colSpan={3} className="px-3 py-2 text-right text-indigo-900">
                                      Soma das Apropriações Contábeis:
                                    </td>
                                    <td className="px-3 py-2 text-right font-mono text-indigo-900 font-bold">
                                      {formatMoedaBr(apropriacoes.reduce((acc, a) => acc + a.valor, 0))}
                                    </td>
                                  </tr>
                                </tfoot>
                              </table>
                            </div>
                          </div>

                          {/* 2. Códigos Originais Extraídos da Guia */}
                          <div className="bg-white rounded-lg border border-slate-200 overflow-hidden shadow-xs">
                            <div className="px-3 py-1.5 bg-slate-100/70 border-b border-slate-200 flex items-center justify-between text-[11px] font-semibold text-slate-700">
                              <span>Detalhamento dos Códigos de Receita do DARF Oficial</span>
                              <span className="font-mono text-slate-500">{doc.linhaDigitavel || '—'}</span>
                            </div>

                            <div className="overflow-x-auto">
                              <table className="w-full text-left text-xs">
                                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 text-[10px] uppercase font-semibold">
                                  <tr>
                                    <th className="px-3 py-1.5 w-16">Código</th>
                                    <th className="px-3 py-1.5">Denominação</th>
                                    <th className="px-3 py-1.5 w-24 text-right">Principal</th>
                                    <th className="px-3 py-1.5 w-24 text-right">Multa/Juros</th>
                                    <th className="px-3 py-1.5 w-28 text-right">Total</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100">
                                  {doc.itens.map((item, itIdx) => (
                                    <tr key={itIdx} className="hover:bg-slate-50">
                                      <td className="px-3 py-1.5 font-mono font-bold text-blue-700">
                                        {item.codigo}
                                      </td>
                                      <td className="px-3 py-1.5 text-slate-700 text-[11px]">
                                        {item.denominacao}
                                      </td>
                                      <td className="px-3 py-1.5 text-right font-mono text-slate-600 text-[11px]">
                                        {formatMoedaBr(item.principal)}
                                      </td>
                                      <td className="px-3 py-1.5 text-right font-mono text-slate-500 text-[11px]">
                                        {item.multa > 0 || item.juros > 0
                                          ? `${formatMoedaBr(item.multa + item.juros)}`
                                          : '—'}
                                      </td>
                                      <td className="px-3 py-1.5 text-right font-mono font-bold text-slate-800">
                                        {formatMoedaBr(item.total)}
                                      </td>
                                    </tr>
                                  ))}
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
          )}

          {/* Aba 2: Resumo Consolidado de Códigos de Receita */}
          {activeTab === 'codigos_resumo' && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 text-[11px] uppercase tracking-wider font-semibold">
                  <tr>
                    <th className="px-4 py-3 w-28">Código</th>
                    <th className="px-4 py-3">Denominação Oficial da Receita Federal</th>
                    <th className="px-4 py-3 w-32 text-center">Guias Presentes</th>
                    <th className="px-4 py-3 w-32 text-center">Ocorrências</th>
                    <th className="px-4 py-3 w-36 text-right">Valor Total Acumulado</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {consolidadoCodigos.map((cod) => (
                    <tr key={cod.codigo} className="hover:bg-slate-50/80 transition-colors">
                      <td className="px-4 py-3 font-mono font-bold text-blue-700 text-sm">
                        {cod.codigo}
                      </td>
                      <td className="px-4 py-3 font-medium text-slate-800">
                        {cod.denominacao}
                      </td>
                      <td className="px-4 py-3 text-center text-slate-600 font-semibold">
                        {cod.numGuias} guia(s)
                      </td>
                      <td className="px-4 py-3 text-center text-slate-500">
                        {cod.ocorrencias}x
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-bold text-slate-900 text-sm">
                        {formatMoedaBr(cod.totalGeral)}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="bg-slate-100/80 border-t-2 border-slate-200 font-bold text-xs text-slate-900">
                  <tr>
                    <td colSpan={4} className="px-4 py-3 text-right">
                      Total Geral Consolidado ({consolidadoCodigos.length} códigos de receita):
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-emerald-700 text-sm">
                      {formatMoedaBr(stats.valorTotalGeral)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Modal de Confirmação de Segurança quando há Duplicidade no Lançamento / Exportação */}
      {duplicateConfirmAction && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-xl w-full shadow-2xl border border-rose-200 overflow-hidden">
            <div className="px-5 py-4 border-b border-rose-100 bg-rose-50 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-rose-600 text-white flex items-center justify-center shrink-0">
                  <ShieldAlert className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-rose-950">
                    Confirmação de Segurança: Duplicidades Detectadas
                  </h3>
                  <p className="text-[11px] text-rose-800">
                    Existem condomínios cadastrados com mais de um arquivo PDF DARF selecionado.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDuplicateConfirmAction(null)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3 max-h-[60vh] overflow-y-auto text-xs">
              <p className="text-slate-700 leading-relaxed">
                {duplicateConfirmAction === 'launch'
                  ? 'Se você continuar, os arquivos abaixo serão lançados diretamente na Superlógica, gerando múltiplos lançamentos no mesmo condomínio:'
                  : 'Se você continuar, os arquivos abaixo serão exportados para a planilha, gerando múltiplos lançamentos no mesmo condomínio:'}
              </p>

              <div className="space-y-2">
                {duplicidadesExportacao.map((grupo) => (
                  <div key={grupo.key} className="p-3 bg-rose-50/60 border border-rose-200 rounded-xl space-y-1.5">
                    <div className="font-bold text-slate-900 flex items-center justify-between gap-2">
                      <span>{grupo.condominioNome}</span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] bg-rose-100 text-rose-800">
                        {grupo.documentos.length} PDFs
                      </span>
                    </div>
                    <ul className="space-y-1 text-[11px] text-slate-700">
                      {grupo.documentos.map((d) => (
                        <li key={d.id} className="flex items-center justify-between gap-2 font-mono bg-white px-2 py-1 rounded border border-rose-100">
                          <span className="truncate">{d.nomeArquivo}</span>
                          <span className="font-bold text-slate-900 shrink-0">{formatMoedaBr(d.valorTotal)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </div>

            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setDuplicateConfirmAction(null);
                  setActiveTab('documentos');
                  setApenasDuplicados(true);
                }}
                className="px-4 py-2 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-lg text-xs font-bold transition-colors cursor-pointer"
              >
                Voltar e Revisar Duplicidades
              </button>
              <button
                type="button"
                onClick={() => {
                  const action = duplicateConfirmAction;
                  setDuplicateConfirmAction(null);
                  if (action === 'launch') void executeDirectLaunch();
                  else executarExportToExcel();
                }}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-bold shadow-xs transition-colors cursor-pointer"
              >
                {duplicateConfirmAction === 'launch' ? 'Lançar Mesmo Assim' : 'Exportar Mesmo Assim'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
