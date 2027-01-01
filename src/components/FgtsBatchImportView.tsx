import React, { useState, useRef, useMemo, useCallback, useEffect } from 'react';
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
  Building2,
  Calendar,
  Layers,
  FileSpreadsheet,
  Trash2,
  Edit2,
  Check,
  Percent,
  Sparkles,
  Info,
  DollarSign,
  Send,
  ClipboardList,
  X,
  ShieldAlert,
  Copy,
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
  FgtsDocumento,
  parseLoteFgtsPdfs,
  calcularApropriacoesFgts,
  calcularVencimentoPadraoFgts,
  criarGuiaExemploAnexo,
  parseFgtsText,
  isCondominioAtivo,
  matchCondominioParaFgts,
} from '../lib/fgtsParser';
import { formatMoedaBr, detectarDuplicidadesCondominio } from '../lib/darfParser';
import {
  CONDOMINIOS_LISTA_NEGRA_LIQUIDACAO,
  isCondominioNaListaNegraLiquidacao,
} from '../lib/stringUtils';

export const FORNECEDOR_PADRAO_FGTS =
  'Fgts - Fundo de Investimento do Fundo de Garantia do Tempo de Serviço (09234078000145)';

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

interface FgtsBatchImportViewProps {
  sessionToken: string;
  condominios: CondominioItem[];
  contas: ContaAnalitica[];
  activeCondominioId: string;
  activeCondominioNome: string;
  onExpenseCreated?: () => void;
  onNavigateToList?: () => void;
}

export const FgtsBatchImportView: React.FC<FgtsBatchImportViewProps> = ({
  sessionToken,
  condominios,
  contas,
  activeCondominioId,
  activeCondominioNome,
  onExpenseCreated,
  onNavigateToList,
}) => {
  const [guias, setGuias] = useState<FgtsDocumento[]>([]);
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [progress, setProgress] = useState<{ processados: number; total: number; atualNome: string }>({
    processados: 0,
    total: 0,
    atualNome: '',
  });

  const [dragActive, setDragActive] = useState<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Modal para colar texto / inspecionar guia
  const [showPasteModal, setShowPasteModal] = useState<boolean>(false);
  const [pasteText, setPasteText] = useState<string>('');

  // Filtros e busca
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [filtroConsignado, setFiltroConsignado] = useState<'todos' | 'com_consignado' | 'sem_consignado'>('todos');
  const [filtroCadastro, setFiltroCadastro] = useState<'todos' | 'ativos' | 'inativos' | 'nao_cadastrado'>('todos');
  const [apenasDuplicados, setApenasDuplicados] = useState<boolean>(false);
  const [duplicateConfirmAction, setDuplicateConfirmAction] = useState<'launch' | 'excel' | null>(null);
  const [expandedDocs, setExpandedDocs] = useState<Record<string, boolean>>({});
  const [notice, setNotice] = useState<{ type: 'info' | 'warning' | 'error' | 'success'; text: string } | null>(null);

  // Configurações de Lançamento Direto
  const [cadastrarComLiquidacao, setCadastrarComLiquidacao] = useState<boolean>(false);
  const [liquidarListaNegra, setLiquidarListaNegra] = useState<boolean>(false);
  const [dataLiquidacao, setDataLiquidacao] = useState<string>(new Date().toISOString().split('T')[0]);
  const [fornecedorNome, setFornecedorNome] = useState<string>(FORNECEDOR_PADRAO_FGTS);
  const [formaPagamentoId, setFormaPagamentoId] = useState<string>('12'); // 12: PIX

  // Seleção e Status de Envio Direto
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

  // Edição inline de valores de uma guia
  const [editingDocId, setEditingDocId] = useState<string | null>(null);
  const [editFgtsVal, setEditFgtsVal] = useState<string>('');
  const [editConsignadoVal, setEditConsignadoVal] = useState<string>('');
  const [editVencimentoVal, setEditVencimentoVal] = useState<string>('');

  // Processar arquivos selecionados
  const handleFilesSelected = async (files: FileList | File[]) => {
    setNotice(null);
    const pdfFiles = Array.from(files).filter(
      (f) => f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf'
    );

    if (pdfFiles.length === 0) {
      setNotice({ type: 'warning', text: 'Selecione arquivos no formato PDF das guias do FGTS Digital.' });
      return;
    }

    setIsProcessing(true);
    setSubmitSummary(null);
    setProgress({ processados: 0, total: pdfFiles.length, atualNome: pdfFiles[0].name });

    try {
      const novosDocs = await parseLoteFgtsPdfs(pdfFiles, condominios, (proc, tot, nome) => {
        setProgress({ processados: proc, total: tot, atualNome: nome });
      });

      setGuias((prev) => {
        const mapa = new Map<string, FgtsDocumento>();
        prev.forEach((d) => mapa.set(`${d.nomeArquivo}_${d.numeroGuia || d.valorTotal}`, d));
        novosDocs.forEach((d) => mapa.set(`${d.nomeArquivo}_${d.numeroGuia || d.valorTotal}`, d));
        return Array.from(mapa.values());
      });
    } catch (err: any) {
      console.error('Erro ao processar lote FGTS:', err);
      setNotice({ type: 'error', text: `Erro no processamento das guias: ${err?.message || 'Falha inesperada'}` });
    } finally {
      setIsProcessing(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleClear = () => {
    setGuias([]);
    setExpandedDocs({});
    setDeselectedIds({});
    setLaunchStatusMap({});
    setSubmitSummary(null);
    setEditingDocId(null);
    setNotice(null);
    setSearchTerm('');
    setApenasDuplicados(false);
    setDuplicateConfirmAction(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleProcessPastedText = () => {
    if (!pasteText.trim()) {
      setNotice({ type: 'warning', text: 'Cole o texto ou conteúdo da guia FGTS antes de processar.' });
      return;
    }
    const lines = pasteText.split('\n').map((l) => l.trim()).filter(Boolean);
    const doc = parseFgtsText(
      pasteText,
      lines,
      'guia_fgts_analisada.pdf',
      pasteText.length,
      1,
      condominios
    );
    setGuias((prev) => [doc, ...prev]);
    setShowPasteModal(false);
    setPasteText('');
  };

  const handleLoadSample = () => {
    setNotice(null);
    const sample = criarGuiaExemploAnexo(condominios);
    setGuias((prev) => [sample, ...prev.filter((g) => g.id !== sample.id)]);
  };

  const handleRemoveDoc = (id: string) => {
    setGuias((prev) => prev.filter((d) => d.id !== id));
  };

  const toggleExpand = (id: string) => {
    setExpandedDocs((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  // Iniciar edição manual da divisão FGTS / Consignado e Vencimento
  const handleStartEdit = (doc: FgtsDocumento) => {
    setEditingDocId(doc.id);
    setEditFgtsVal(String(doc.valorFgts.toFixed(2)));
    setEditConsignadoVal(String(doc.valorConsignado.toFixed(2)));
    setEditVencimentoVal(doc.dataVencimento || calcularVencimentoPadraoFgts(doc.periodoApuracao) || '');
  };

  const handleSaveEdit = (docId: string) => {
    const numFgts = parseFloat(editFgtsVal.replace(',', '.')) || 0;
    const numConsignado = parseFloat(editConsignadoVal.replace(',', '.')) || 0;
    const novoVencimento = editVencimentoVal.trim();

    setGuias((prev) =>
      prev.map((d) => {
        if (d.id !== docId) return d;
        const total = Math.round((numFgts + numConsignado) * 100) / 100;
        return {
          ...d,
          valorFgts: numFgts,
          valorConsignado: numConsignado,
          valorTotal: total > 0 ? total : d.valorTotal,
          temConsignado: numConsignado > 0,
          dataVencimento: novoVencimento || d.dataVencimento || calcularVencimentoPadraoFgts(d.periodoApuracao),
          status: 'valido',
          mensagemStatus:
            numConsignado > 0
              ? `Ajustado manualmente: FGTS (2.1.6: ${formatMoedaBr(numFgts)}) + Consignado (2.1.8: ${formatMoedaBr(numConsignado)}) = Total ${formatMoedaBr(total)}.`
              : `Ajustado manualmente: 100% destinado ao FGTS (Conta 2.1.6: ${formatMoedaBr(numFgts)}).`,
        };
      })
    );
    setEditingDocId(null);
  };

  // Mapa rápido de condomínios para verificação de status ativo
  const mapaCondominios = useMemo(() => {
    const map = new Map<string, CondominioItem>();
    condominios.forEach((c) => {
      map.set(String(c.id), c);
    });
    return map;
  }, [condominios]);

  // Função auxiliar para verificar se o condomínio vinculado à guia está ativo no Superlógica
  const checarCondominioAtivo = useCallback(
    (doc: FgtsDocumento): boolean => {
      if (!doc.condominioSugeridoId) return false;
      const cond = mapaCondominios.get(String(doc.condominioSugeridoId));
      if (!cond) return false;
      return isCondominioAtivo(cond);
    },
    [mapaCondominios]
  );

  // Recalcula vínculo de guias ainda não vinculadas sempre que a lista de condomínios da API atualizar
  useEffect(() => {
    if (!condominios || condominios.length === 0) return;
    setGuias((prev) => {
      if (prev.length === 0) return prev;
      let changed = false;
      const next = prev.map((doc) => {
        if (doc.cadastradoNoSuperlogica && doc.condominioSugeridoId) return doc;
        const match = matchCondominioParaFgts(doc.cnpjLimpo, doc.razaoSocial, condominios);
        if (!match.condominioSugeridoId) return doc;
        changed = true;
        return {
          ...doc,
          condominioSugeridoId: match.condominioSugeridoId,
          condominioSugeridoNome: match.condominioSugeridoNome || doc.razaoSocial,
          razaoSocial: (!doc.razaoSocial || doc.razaoSocial.length < 3) && match.condominioSugeridoNome
            ? match.condominioSugeridoNome
            : doc.razaoSocial,
          cadastradoNoSuperlogica: true,
          condominioAtivo: match.condominioAtivo,
        };
      });
      return changed ? next : prev;
    });
  }, [condominios]);

  // Alterar Condomínio vinculado
  const handleVincularCondominio = (docId: string, condId: string) => {
    const cond = condominios.find((c) => String(c.id) === String(condId));
    if (!cond) return;

    setGuias((prev) =>
      prev.map((d) => {
        if (d.id !== docId) return d;
        return {
          ...d,
          condominioSugeridoId: cond.id,
          condominioSugeridoNome: cond.nome,
          cadastradoNoSuperlogica: true,
          condominioAtivo: isCondominioAtivo(cond),
        };
      })
    );
  };

  // Estatísticas do Lote
  const stats = useMemo(() => {
    const totalGuias = guias.length;
    const guiasComConsignado = guias.filter((g) => g.temConsignado && g.valorConsignado > 0).length;
    const totalFgts = guias.reduce((acc, g) => acc + (g.valorFgts || 0), 0);
    const totalConsignado = guias.reduce((acc, g) => acc + (g.valorConsignado || 0), 0);
    const totalGeral = guias.reduce((acc, g) => acc + (g.valorTotal || 0), 0);

    const guiasAtivasParaPlanilha = guias.filter(
      (g) => g.status !== 'erro' && checarCondominioAtivo(g)
    );
    const cadastradasAtivas = guiasAtivasParaPlanilha.length;
    const inativasRemovidas = guias.filter((g) => {
      if (g.status === 'erro') return false;
      return !checarCondominioAtivo(g);
    }).length;

    return {
      totalGuias,
      guiasComConsignado,
      totalFgts,
      totalConsignado,
      totalGeral,
      cadastradasAtivas,
      inativasRemovidas,
      totalParaPlanilha: guiasAtivasParaPlanilha.length,
    };
  }, [guias, checarCondominioAtivo]);

  // Análise de Duplicidades por Condomínio (mesmo condomínio com mais de um lançamento/PDF)
  const analiseDuplicidades = useMemo(
    () => detectarDuplicidadesCondominio(guias),
    [guias]
  );

  // Duplicidades entre guias ativas que vão para a planilha / envio em lote
  const duplicidadesExportacao = useMemo(() => {
    return analiseDuplicidades.grupos.filter(
      (g) => g.documentos.filter((d) => d.status !== 'erro' && checarCondominioAtivo(d)).length > 1
    );
  }, [analiseDuplicidades, checarCondominioAtivo]);

  // Lista Filtrada
  const filteredGuias = useMemo(() => {
    return guias.filter((doc) => {
      if (
        apenasDuplicados &&
        analiseDuplicidades.totalDocumentosEmDuplicidade > 0 &&
        !analiseDuplicidades.docIdParaGrupo.has(doc.id)
      ) {
        return false;
      }
      if (filtroConsignado === 'com_consignado' && (!doc.temConsignado || doc.valorConsignado <= 0)) return false;
      if (filtroConsignado === 'sem_consignado' && doc.temConsignado && doc.valorConsignado > 0) return false;

      const ativo = checarCondominioAtivo(doc);
      if (filtroCadastro === 'ativos' && !ativo) return false;
      if (filtroCadastro === 'inativos' && (!doc.condominioSugeridoId || ativo)) return false;
      if (filtroCadastro === 'nao_cadastrado' && doc.condominioSugeridoId) return false;

      if (searchTerm.trim()) {
        const s = searchTerm.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        const docText = [
          doc.nomeArquivo,
          doc.razaoSocial,
          doc.cnpj,
          doc.periodoApuracao,
          doc.dataVencimento,
          doc.dataEmissao,
          doc.numeroGuia,
          doc.condominioSugeridoNome,
        ]
          .join(' ')
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '');

        if (!docText.includes(s)) return false;
      }

      return true;
    });
  }, [guias, apenasDuplicados, analiseDuplicidades, filtroConsignado, filtroCadastro, searchTerm, checarCondominioAtivo]);

  // Verifica se a guia está apta para lançamento direto na Superlógica (somente condomínios ATIVOS)
  const isDocLaunchReady = useCallback(
    (doc: FgtsDocumento): boolean => {
      if (doc.status === 'erro') return false;
      if (!doc.condominioSugeridoId || !checarCondominioAtivo(doc)) return false;
      if ((doc.valorTotal || 0) <= 0) return false;
      if (launchStatusMap[doc.id]?.status === 'sucesso') return false;
      return true;
    },
    [checarCondominioAtivo, launchStatusMap]
  );

  const isDocSelected = useCallback(
    (doc: FgtsDocumento): boolean => isDocLaunchReady(doc) && !deselectedIds[doc.id],
    [isDocLaunchReady, deselectedIds]
  );

  const selectedReadyGuias = useMemo(
    () => guias.filter((d) => isDocSelected(d)),
    [guias, isDocSelected]
  );

  const filteredSelectableGuias = useMemo(
    () => filteredGuias.filter((d) => isDocLaunchReady(d)),
    [filteredGuias, isDocLaunchReady]
  );

  const isAllFilteredSelected =
    filteredSelectableGuias.length > 0 && filteredSelectableGuias.every((d) => !deselectedIds[d.id]);

  const handleToggleSelectAll = () => {
    const nextDeselect = isAllFilteredSelected;
    setDeselectedIds((prev) => {
      const next = { ...prev };
      filteredSelectableGuias.forEach((d) => {
        if (nextDeselect) next[d.id] = true;
        else delete next[d.id];
      });
      return next;
    });
  };

  const handleToggleSelectOne = (docId: string) => {
    setDeselectedIds((prev) => {
      const next = { ...prev };
      if (next[docId]) delete next[docId];
      else next[docId] = true;
      return next;
    });
  };

  const selectedHasDuplicates = useMemo(() => {
    const counts = new Map<string, number>();
    selectedReadyGuias.forEach((d) => {
      if (d.condominioSugeridoId) {
        counts.set(d.condominioSugeridoId, (counts.get(d.condominioSugeridoId) || 0) + 1);
      }
    });
    for (const c of counts.values()) {
      if (c > 1) return true;
    }
    return false;
  }, [selectedReadyGuias]);

  // Lançamento Direto em Lote na Superlógica (sem exportar/reimportar planilha)
  const executeDirectLaunch = async () => {
    const targets = selectedReadyGuias;
    if (targets.length === 0 || isSubmitting) return;

    setNotice(null);
    setDuplicateConfirmAction(null);
    setIsSubmitting(true);
    setSubmitSummary(null);
    setSubmitProgress({ done: 0, total: targets.length, currentLabel: '' });

    let sucessos = 0;
    let erros = 0;
    const fornecedorFinal = fornecedorNome.trim() || FORNECEDOR_PADRAO_FGTS;
    const formaPag = formaPagamentoId || '12';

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
        const apropriacoesCalc = calcularApropriacoesFgts(doc);
        const apropriacoesPayload: ApropriacaoInputItem[] = apropriacoesCalc
          .filter((a) => a.valor > 0)
          .map((a) => ({
            conta: a.codigoConta,
            descricao: a.nomeConta,
            complemento: doc.periodoApuracao || '',
            valor: round2(a.valor),
            idGrupoSaldo: '1',
            grupoSaldo: 'Ordinário',
          }));

        const totalValor = round2(apropriacoesPayload.reduce((acc, a) => acc + Number(a.valor || 0), 0));
        if (apropriacoesPayload.length === 0 || totalValor <= 0) {
          throw new Error('Nenhuma apropriação contábil positiva encontrada para esta guia.');
        }

        const vencRaw = doc.dataVencimento || calcularVencimentoPadraoFgts(doc.periodoApuracao) || '';
        const emissaoRaw = doc.dataEmissao || doc.dataVencimento || vencRaw;
        const vencIso = normalizeDateToIso(vencRaw);
        const emissaoIso = normalizeDateToIso(emissaoRaw);
        const liqIso = dataLiquidacao || vencIso;

        let resolvedFornecedorId: string | undefined = undefined;
        try {
          resolvedFornecedorId = await resolveOrCreateFavorecidoId(
            sessionToken,
            condId,
            fornecedorFinal,
            formaPag,
            []
          );
        } catch {
          // Segue com ST_NOME_CON se lookup falhar
        }

        const primaryAp = apropriacoesPayload[0];
        const condObj = mapaCondominios.get(String(condId));
        const isListaNegra = isCondominioNaListaNegraLiquidacao(
          condObj,
          doc.condominioSugeridoNome || doc.razaoSocial
        );
        const shouldLiquidar = cadastrarComLiquidacao && (!isListaNegra || liquidarListaNegra);

        const res = await submitDespesa(sessionToken, {
          origemAuditoria: 'fgts',
          ID_CONDOMINIO_COND: condId,
          ID_PLANODECONTAS_PLC: primaryAp.conta,
          ST_CONTA_CONT: primaryAp.conta,
          ST_DESCRICAO_CONT: primaryAp.descricao || primaryAp.conta,
          ST_DESCRICAO_DES: doc.periodoApuracao || '',
          ID_GRUPOSALDO_GS: '1',
          ST_NOMEGRUPOSALDO_GS: 'Ordinário',
          ST_NOME_CON: fornecedorFinal,
          ID_CONTATO_CON: resolvedFornecedorId,
          ID_FAVORECIDO_CON: resolvedFornecedorId,
          ST_NOMERECEBEDOR_FAV: fornecedorFinal,
          VL_VALOR_DES: totalValor.toFixed(2),
          DT_VENCIMENTO_DES: vencIso,
          DT_DESPESA_DES: emissaoIso,
          ID_FORMA_PAG: formaPag,
          ID_FORMAPAGAMENTO_FPG: formaPag,
          ID_TIPO_DOC: '6', // Outros (conforme modelo FGTS)
          ST_DOCUMENTO_DES: '', // Número de documento em branco conforme regra FGTS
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
    if (selectedReadyGuias.length === 0) {
      setNotice({
        type: 'warning',
        text: 'Nenhuma guia FGTS de condomínio ativo está selecionada para lançamento.',
      });
      return;
    }

    if (selectedHasDuplicates) {
      setDuplicateConfirmAction('launch');
      return;
    }

    void executeDirectLaunch();
  };

  // Gerar linhas da planilha Excel (opção secundária de controle)
  const gerarLinhasPlanilha = () => {
    const guiasValidas = guias.filter((d) => {
      if (d.status === 'erro') return false;
      return checarCondominioAtivo(d);
    });

    const rows: any[] = [];
    let despesaCount = 1;
    const formaPagNome = getFormaPagamentoNome(formaPagamentoId || '12');

    guiasValidas.forEach((doc) => {
      const condNome = doc.condominioSugeridoNome || doc.razaoSocial || 'Condomínio';
      const condFormatado = doc.condominioSugeridoId
        ? `[ID: ${doc.condominioSugeridoId}] ${condNome}`
        : condNome;

      const grupoDespesaNome = `Despesa${despesaCount}`;
      despesaCount++;

      const apropriacoes = calcularApropriacoesFgts(doc);

      const condObj = doc.condominioSugeridoId
        ? mapaCondominios.get(String(doc.condominioSugeridoId))
        : undefined;
      const isListaNegra = isCondominioNaListaNegraLiquidacao(
        condObj,
        doc.condominioSugeridoNome || doc.razaoSocial
      );
      const shouldLiquidar = cadastrarComLiquidacao && (!isListaNegra || liquidarListaNegra);

      apropriacoes.forEach((aprop) => {
        const vencimentoFinal =
          doc.dataVencimento ||
          calcularVencimentoPadraoFgts(doc.periodoApuracao) ||
          '';

        const emissaoFinal =
          doc.dataEmissao ||
          doc.dataVencimento ||
          vencimentoFinal ||
          '';

        const rowObj: Record<string, any> = {
          'Condomínio *': condFormatado,
          'Vencimento *': vencimentoFinal,
          Data_Emissao: emissaoFinal,
          'Fornecedor *': fornecedorNome || FORNECEDOR_PADRAO_FGTS,
          Favorecido: fornecedorNome || FORNECEDOR_PADRAO_FGTS,
          'Conta_Categoria *': aprop.codigoConta,
          'Valor *': aprop.valor,
          Complemento: doc.periodoApuracao || '',
          Tipo_de_Documento: 'Outros',
          Numero_Documento: '',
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

    return rows;
  };

  // Exportar para Planilha Excel (.xlsx) como opção secundária de controle
  const executarExportToExcel = () => {
    if (guias.length === 0) {
      setNotice({ type: 'warning', text: 'Nenhuma guia FGTS carregada para exportação.' });
      return;
    }

    const rows = gerarLinhasPlanilha();
    if (rows.length === 0) {
      setNotice({
        type: 'warning',
        text: 'Nenhuma guia de condomínio ativo no Superlógica encontrada para exportar.',
      });
      return;
    }

    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [
      { wch: 36 },
      { wch: 14 },
      { wch: 16 },
      { wch: 55 },
      { wch: 55 },
      { wch: 18 },
      { wch: 14 },
      { wch: 16 },
      { wch: 18 },
      { wch: 18 },
      { wch: 20 },
      { wch: 20 },
      ...(cadastrarComLiquidacao ? [{ wch: 16 }, { wch: 12 }] : []),
    ];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Despesas_Lote');
    const dataIso = new Date().toISOString().slice(0, 10);
    XLSX.writeFile(wb, `Importacao_FGTS_Digital_${dataIso}.xlsx`);

    setNotice({
      type: 'success',
      text: `Planilha Excel de controle exportada com sucesso (${stats.cadastradasAtivas} guia(s) ativa(s)).`,
    });
  };

  const handleExportToExcel = () => {
    setNotice(null);
    if (guias.length === 0) {
      setNotice({ type: 'warning', text: 'Nenhuma guia FGTS carregada para exportação.' });
      return;
    }

    const rows = gerarLinhasPlanilha();
    if (rows.length === 0) {
      setNotice({
        type: 'warning',
        text: 'Nenhuma guia de condomínio ativo no Superlógica encontrada para exportar.',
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
      {/* 1. Cabeçalho Informativo & Exemplo R$ 1.852,76 */}
      <div className="bg-gradient-to-r from-emerald-900 via-teal-900 to-slate-900 rounded-2xl p-5 text-white shadow-lg relative overflow-hidden">
        <div className="absolute top-0 right-0 w-80 h-80 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none" />
        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1.5">
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                FGTS Digital • GFD
              </span>
              <span className="text-xs text-emerald-200/80 font-medium">
                Segregação Contábil Automatizada
              </span>
            </div>
            <h2 className="text-xl sm:text-2xl font-black text-white tracking-tight">
              Importação de Guias FGTS Digital
            </h2>
            <p className="text-xs sm:text-sm text-slate-300 mt-1 max-w-2xl leading-relaxed">
              Extrai automaticamente a <strong>Data de Emissão</strong>, <strong>Vencimento</strong>, <strong>Competência</strong>, 
              <strong>CNPJ</strong> e segrega os valores conforme as contas contábeis da sua gestão:
              <span className="inline-block mx-1.5 px-2 py-0.5 rounded bg-emerald-800/80 text-emerald-100 font-bold border border-emerald-600/40">
                2.1.6 FGTS
              </span>
              e quando houver consignado:
              <span className="inline-block mx-1.5 px-2 py-0.5 rounded bg-amber-800/80 text-amber-100 font-bold border border-amber-600/40">
                2.1.8 Empréstimos Consignados
              </span>.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 self-start md:self-auto">
            <button
              type="button"
              onClick={handleLoadSample}
              className="px-3.5 py-2.5 bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 hover:text-white border border-emerald-400/30 rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition-all cursor-pointer shadow-xs"
              title="Carrega o caso de teste do anexo com valor total de R$ 1.852,76"
            >
              <Sparkles className="w-4 h-4 text-emerald-300" />
              Carregar Exemplo do Anexo (R$ 1.852,76)
            </button>

            <button
              type="button"
              onClick={() => setShowPasteModal(true)}
              className="px-3.5 py-2.5 bg-white/10 hover:bg-white/20 text-slate-100 hover:text-white border border-white/20 rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition-all cursor-pointer shadow-xs"
              title="Permite colar texto de uma guia PDF ou dados para análise direta"
            >
              <ClipboardList className="w-4 h-4 text-emerald-300" />
              Colar Texto / Diagnóstico
            </button>

            {guias.length > 0 && (
              <button
                type="button"
                onClick={handleClear}
                className="px-3 py-2 bg-white/10 hover:bg-white/20 text-slate-200 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Limpar Guias
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 2. Área de Upload (Drag & Drop) */}
      <div
        onDragEnter={(e) => { e.preventDefault(); setDragActive(true); }}
        onDragLeave={(e) => { e.preventDefault(); setDragActive(false); }}
        onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            handleFilesSelected(e.dataTransfer.files);
          }
        }}
        onClick={() => fileInputRef.current?.click()}
        className={`border-2 border-dashed rounded-2xl p-6 sm:p-8 text-center cursor-pointer transition-all ${
          dragActive
            ? 'border-emerald-500 bg-emerald-50/50 scale-[1.005]'
            : 'border-slate-300 hover:border-emerald-500 bg-white hover:bg-slate-50/60 shadow-xs'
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
            }
          }}
        />

        <div className="max-w-md mx-auto space-y-3">
          <div className="w-14 h-14 bg-emerald-100 text-emerald-700 rounded-2xl flex items-center justify-center mx-auto shadow-inner">
            <UploadCloud className="w-7 h-7" />
          </div>

          <div>
            <p className="text-sm sm:text-base font-bold text-slate-800">
              Arraste as Guias FGTS Digital (PDF) aqui ou clique para selecionar
            </p>
            <p className="text-xs text-slate-500 mt-1">
              Suporta múltiplos arquivos simultaneamente (lote de 100+ condomínios).
            </p>
          </div>

          <div className="inline-flex items-center gap-2 px-3 py-1 bg-slate-100 rounded-full text-[11px] text-slate-600 font-medium">
            <Info className="w-3.5 h-3.5 text-emerald-600" />
            Extração inteligente: Data de Emissão, Vencimento, FGTS (2.1.6) e Consignado (2.1.8)
          </div>
        </div>

        {isProcessing && (
          <div className="mt-4 pt-4 border-t border-slate-100 max-w-sm mx-auto">
            <div className="flex items-center justify-between text-xs text-slate-600 font-semibold mb-1">
              <span>Lendo PDFs ({progress.processados} de {progress.total})...</span>
              <span>{Math.round((progress.processados / (progress.total || 1)) * 100)}%</span>
            </div>
            <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
              <div
                className="h-full bg-emerald-600 transition-all duration-200"
                style={{ width: `${(progress.processados / (progress.total || 1)) * 100}%` }}
              />
            </div>
            <p className="text-[11px] text-slate-400 mt-1 truncate">{progress.atualNome}</p>
          </div>
        )}
      </div>

      {/* 2.1 Aviso de Segurança: Duplicidade de Lançamentos por Condomínio */}
      {analiseDuplicidades.totalCondominiosDuplicados > 0 && (
        <div className="bg-rose-50/95 border-2 border-rose-400 rounded-xl p-4 shadow-sm">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-rose-600 text-white flex items-center justify-center shrink-0 mt-0.5 shadow-xs">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div className="flex-1 min-w-0 space-y-2.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-bold text-sm text-rose-950">
                    Aviso de Segurança: Duplicidade de Guias FGTS Detectada
                  </span>
                  <span className="px-2.5 py-0.5 rounded-full text-[11px] font-extrabold bg-rose-200 text-rose-950 border border-rose-300">
                    {analiseDuplicidades.totalCondominiosDuplicados} condomínio(s) • {analiseDuplicidades.totalDocumentosEmDuplicidade} arquivos PDF
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => setApenasDuplicados((prev) => !prev)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-bold transition-colors cursor-pointer shrink-0 ${
                    apenasDuplicados
                      ? 'bg-rose-700 text-white shadow-xs'
                      : 'bg-white text-rose-800 border border-rose-300 hover:bg-rose-100'
                  }`}
                >
                  <Copy className="w-3.5 h-3.5" />
                  {apenasDuplicados ? 'Mostrar Todas as Guias' : 'Filtrar Apenas Duplicidades'}
                </button>
              </div>

              <p className="text-xs text-rose-900 leading-relaxed">
                O mesmo condomínio possui mais de uma guia FGTS carregada. Verifique os arquivos PDF listados abaixo para evitar lançamentos duplicados (mesmo documento importado com nomes de arquivo diferentes):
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
                              <span className="text-slate-500">Comp: {doc.periodoApuracao}</span>
                            )}
                            {doc.dataVencimento && (
                              <span className="text-slate-500">Venc: {doc.dataVencimento}</span>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={() => handleRemoveDoc(doc.id)}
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

      {/* 3. Indicadores e Métricas do Lote */}
      {guias.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs">
            <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
              Total de Guias
            </span>
            <div className="text-xl font-black text-slate-900 mt-0.5">
              {stats.totalGuias}
            </div>
            <span className="text-[11px] text-emerald-600 font-semibold block">
              {stats.cadastradasAtivas} apta(s) para lançamento
            </span>
            {stats.inativasRemovidas > 0 && (
              <span className="text-[10px] text-rose-500 font-medium block">
                {stats.inativasRemovidas} inativa(s) fora do lançamento
              </span>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs">
            <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
              Com Consignado
            </span>
            <div className="text-xl font-black text-amber-600 mt-0.5">
              {stats.guiasComConsignado}
            </div>
            <span className="text-[11px] text-amber-700 font-medium">
              Destinado à Conta 2.1.8
            </span>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs">
            <span className="text-[10px] font-bold text-emerald-700 uppercase tracking-wider block">
              Total FGTS (2.1.6)
            </span>
            <div className="text-lg sm:text-xl font-black text-emerald-700 mt-0.5">
              {formatMoedaBr(stats.totalFgts)}
            </div>
            <span className="text-[11px] text-slate-400">
              Depósito trabalhadores
            </span>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs">
            <span className="text-[10px] font-bold text-amber-700 uppercase tracking-wider block">
              Total Consignado (2.1.8)
            </span>
            <div className="text-lg sm:text-xl font-black text-amber-600 mt-0.5">
              {formatMoedaBr(stats.totalConsignado)}
            </div>
            <span className="text-[11px] text-slate-400">
              Descontado em folha
            </span>
          </div>

          <div className="bg-emerald-50/70 border border-emerald-200/80 rounded-xl p-3.5 shadow-2xs col-span-2 sm:col-span-1">
            <span className="text-[10px] font-bold text-emerald-800 uppercase tracking-wider block">
              Valor Total Geral
            </span>
            <div className="text-lg sm:text-xl font-black text-emerald-900 mt-0.5">
              {formatMoedaBr(stats.totalGeral)}
            </div>
            <span className="text-[11px] text-emerald-700 font-semibold">
              Soma total das guias
            </span>
          </div>
        </div>
      )}

      {/* Avisos inline & Resultado do Lançamento Direto */}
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
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between text-xs font-bold text-emerald-900">
            <span className="flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
              Lançando guias FGTS na Superlógica ({submitProgress.done}/{submitProgress.total})...
            </span>
            <span className="truncate max-w-xs font-normal text-emerald-700">
              {submitProgress.currentLabel}
            </span>
          </div>
          <div className="h-2 bg-emerald-100 rounded-full overflow-hidden">
            <div
              className="h-full bg-emerald-600 transition-all duration-200"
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

      {/* 4. Barra de Configurações de Lançamento Direto & Ações */}
      {guias.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            {/* Opções de Liquidação e Fornecedor */}
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 cursor-pointer text-xs select-none">
                <input
                  type="checkbox"
                  checked={cadastrarComLiquidacao}
                  onChange={(e) => setCadastrarComLiquidacao(e.target.checked)}
                  className="w-4 h-4 text-emerald-600 rounded border-slate-300 focus:ring-emerald-500 cursor-pointer"
                />
                <span className="font-semibold text-slate-800">
                  Cadastrar já liquidada
                </span>
              </label>

              {cadastrarComLiquidacao && (
                <div className="flex items-center gap-1.5 pl-2 border-l border-slate-200">
                  <span className="text-[11px] text-slate-500 font-medium">Data:</span>
                  <input
                    type="date"
                    value={dataLiquidacao}
                    onChange={(e) => setDataLiquidacao(e.target.value)}
                    className="px-2 py-1 bg-emerald-50/50 border border-emerald-200 rounded text-xs font-semibold text-emerald-900 outline-none focus:ring-1 focus:ring-emerald-500"
                  />
                </div>
              )}

              <label
                className="flex items-center gap-2 pl-2 border-l border-slate-200 cursor-pointer text-xs select-none"
                title={`Lista negra (${CONDOMINIOS_LISTA_NEGRA_LIQUIDACAO.length}): ${CONDOMINIOS_LISTA_NEGRA_LIQUIDACAO.join(', ')}`}
              >
                <input
                  type="checkbox"
                  checked={liquidarListaNegra}
                  onChange={(e) => setLiquidarListaNegra(e.target.checked)}
                  className="w-4 h-4 text-emerald-600 rounded border-slate-300 focus:ring-emerald-500 cursor-pointer"
                />
                <span className="font-semibold text-slate-800">
                  Liquidar também lista negra
                </span>
              </label>

              <div className="flex items-center gap-1.5 pl-2 border-l border-slate-200">
                <span className="text-[11px] text-slate-500 font-medium">Fornecedor:</span>
                <input
                  type="text"
                  value={fornecedorNome}
                  onChange={(e) => setFornecedorNome(e.target.value)}
                  placeholder={FORNECEDOR_PADRAO_FGTS}
                  title={fornecedorNome}
                  className="w-48 sm:w-72 px-2 py-1 bg-slate-50 border border-slate-200 rounded text-xs font-semibold text-slate-800 outline-none focus:ring-1 focus:ring-emerald-500 truncate"
                />
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-slate-500 font-medium">Pagamento:</span>
                <select
                  value={formaPagamentoId}
                  onChange={(e) => setFormaPagamentoId(e.target.value)}
                  className="px-2 py-1 bg-slate-50 border border-slate-200 rounded text-xs font-semibold text-slate-800 outline-none cursor-pointer"
                >
                  {FORMAS_PAGAMENTO.map((fp) => (
                    <option key={fp.id} value={fp.id}>
                      {fp.nome}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Botões de Ação Principal: Lançamento Direto + Excel Secundário */}
            <div className="flex items-center gap-2.5 flex-wrap">
              <button
                type="button"
                onClick={handleRequestDirectLaunch}
                disabled={isSubmitting || selectedReadyGuias.length === 0}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-lg text-xs font-bold flex items-center gap-2 shadow-md shadow-emerald-600/20 transition-all cursor-pointer"
                title="Lança as guias FGTS selecionadas diretamente na API da Superlógica (somente condomínios ativos)"
              >
                {isSubmitting ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Send className="w-4 h-4" />
                )}
                Lançar na Superlógica ({selectedReadyGuias.length})
              </button>

              <button
                type="button"
                onClick={handleExportToExcel}
                disabled={isSubmitting}
                className="px-3 py-2 bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                title="Opção secundária: exporta planilha Excel (.xlsx) para controle externo"
              >
                <Download className="w-3.5 h-3.5 text-emerald-600" />
                Excel (.xlsx)
              </button>
            </div>
          </div>

          {/* Aviso de Condomínios Inativos / Não Vinculados Fora do Lançamento */}
          {stats.inativasRemovidas > 0 && (
            <div className="flex items-center gap-2 p-2.5 bg-amber-50/90 border border-amber-200 rounded-lg text-xs text-amber-900">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              <span>
                <strong>Regra Superlógica:</strong> {stats.inativasRemovidas} guia(s) de condomínio(s) inativo(s) ou não localizados ficaram <strong>fora do lançamento</strong> e não serão enviadas.
              </span>
            </div>
          )}

          {/* Filtros de Listagem */}
          <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-sm">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
              <input
                type="text"
                placeholder="Buscar por condomínio, CNPJ, competência..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full text-xs bg-slate-50 border border-slate-200 rounded-lg pl-8 pr-3 py-1.5 text-slate-800 placeholder-slate-400 outline-none focus:ring-1 focus:ring-emerald-500"
              />
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <select
                value={filtroConsignado}
                onChange={(e: any) => setFiltroConsignado(e.target.value)}
                className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 font-medium text-slate-700 outline-none cursor-pointer"
              >
                <option value="todos">Todos os Débitos</option>
                <option value="com_consignado">Somente com Consignado (2.1.8)</option>
                <option value="sem_consignado">Apenas FGTS Integral (2.1.6)</option>
              </select>

              <select
                value={filtroCadastro}
                onChange={(e: any) => setFiltroCadastro(e.target.value)}
                className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 font-medium text-slate-700 outline-none cursor-pointer"
              >
                <option value="todos">Todos os Condomínios</option>
                <option value="ativos">Ativos no Superlógica (aptos)</option>
                <option value="inativos">Inativos (fora do lançamento)</option>
                <option value="nao_cadastrado">Não Cadastrados / Sem Vínculo</option>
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
            </div>
          </div>
        </div>
      )}

      {/* 5. Lista Detalhada de Guias */}
      {guias.length > 0 && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
            <div className="flex items-center gap-3">
              {filteredSelectableGuias.length > 0 && (
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={isAllFilteredSelected}
                    onChange={handleToggleSelectAll}
                    disabled={isSubmitting}
                    className="w-4 h-4 rounded text-emerald-600 border-slate-300 focus:ring-emerald-500 cursor-pointer"
                  />
                  <span>Selecionar todas aptas ({filteredSelectableGuias.length})</span>
                </label>
              )}
              <span className="text-xs font-bold text-slate-500">
                Guias Carregadas ({filteredGuias.length} de {guias.length})
              </span>
            </div>
            <span className="text-[11px] text-slate-500 font-medium">
              {selectedReadyGuias.length} selecionada(s) para envio
            </span>
          </div>

          <div className="space-y-3">
            {filteredGuias.map((doc) => {
              const isExpanded = Boolean(expandedDocs[doc.id]);
              const isEditing = editingDocId === doc.id;
              const apropriacoes = calcularApropriacoesFgts(doc);
              const grupoDuplicidade = analiseDuplicidades.docIdParaGrupo.get(doc.id);
              const isDuplicado = Boolean(grupoDuplicidade);
              const launchInfo = launchStatusMap[doc.id];
              const canSelect = isDocLaunchReady(doc);
              const isChecked = isDocSelected(doc);

              return (
                <div
                  key={doc.id}
                  className={`bg-white border rounded-xl overflow-hidden transition-all shadow-2xs ${
                    launchInfo?.status === 'sucesso'
                      ? 'border-emerald-300 bg-emerald-50/20'
                      : isDuplicado
                      ? 'border-rose-400 ring-1 ring-rose-200 bg-rose-50/20'
                      : doc.status === 'erro'
                      ? 'border-rose-200 bg-rose-50/20'
                      : doc.temConsignado
                      ? 'border-amber-200/90 hover:border-amber-300'
                      : 'border-slate-200 hover:border-emerald-300'
                  }`}
                >
                  {/* Linha Principal do Card */}
                  <div className="p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
                    <div className="flex items-start gap-3 flex-1 min-w-0">
                      <input
                        type="checkbox"
                        checked={isChecked}
                        disabled={!canSelect || isSubmitting}
                        onChange={() => handleToggleSelectOne(doc.id)}
                        className="mt-1 w-4 h-4 rounded text-emerald-600 border-slate-300 focus:ring-emerald-500 cursor-pointer disabled:opacity-35 shrink-0"
                        title={
                          canSelect
                            ? 'Incluir ou remover esta guia do lançamento'
                            : launchInfo?.status === 'sucesso'
                            ? 'Guia já lançada na Superlógica'
                            : 'Somente condomínios ativos podem ser lançados'
                        }
                      />

                      <div className="space-y-1.5 flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        {/* Status do Condomínio no Superlógica */}
                        {doc.cadastradoNoSuperlogica ? (
                          checarCondominioAtivo(doc) ? (
                            <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">
                              <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                              <span>[ID: {doc.condominioSugeridoId}] {doc.condominioSugeridoNome} (Ativo)</span>
                              <select
                                value={doc.condominioSugeridoId || ''}
                                onChange={(e) => handleVincularCondominio(doc.id, e.target.value)}
                                className="text-[10px] bg-white border border-emerald-300 rounded px-1 py-0.5 ml-1 text-slate-700 outline-none cursor-pointer"
                                title="Trocar condomínio vinculado"
                              >
                                {condominios.map((c) => (
                                  <option key={c.id} value={c.id}>
                                    [{c.id}] {c.nome} {!isCondominioAtivo(c) ? '(Inativo)' : ''}
                                  </option>
                                ))}
                              </select>
                            </div>
                          ) : (
                            <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-200">
                              <AlertTriangle className="w-3 h-3 text-rose-600" />
                              <span>[ID: {doc.condominioSugeridoId}] {doc.condominioSugeridoNome} (Inativo • Fora do lançamento)</span>
                              <select
                                value={doc.condominioSugeridoId || ''}
                                onChange={(e) => handleVincularCondominio(doc.id, e.target.value)}
                                className="text-[10px] bg-white border border-rose-300 rounded px-1 py-0.5 ml-1 text-slate-700 outline-none cursor-pointer"
                                title="Trocar condomínio vinculado"
                              >
                                {condominios.map((c) => (
                                  <option key={c.id} value={c.id}>
                                    [{c.id}] {c.nome} {!isCondominioAtivo(c) ? '(Inativo)' : ''}
                                  </option>
                                ))}
                              </select>
                            </div>
                          )
                        ) : (
                          <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800">
                            <AlertTriangle className="w-3 h-3 text-amber-600" />
                            <span>Vincular ao Superlógica (Fora do lançamento):</span>
                            <select
                              value={doc.condominioSugeridoId || ''}
                              onChange={(e) => handleVincularCondominio(doc.id, e.target.value)}
                              className="text-[10px] bg-white border border-amber-300 rounded px-1.5 py-0.5 text-slate-800 font-semibold outline-none cursor-pointer shadow-xs"
                            >
                              <option value="">Selecione o condomínio...</option>
                              {condominios.map((c) => (
                                <option key={c.id} value={c.id}>
                                  [{c.id}] {c.nome} {!isCondominioAtivo(c) ? '(Inativo)' : ''}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}

                        {/* Status de Envio Direto */}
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

                        {/* Tag de Duplicidade */}
                        {isDuplicado && grupoDuplicidade && (
                          <span
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-rose-600 text-white shadow-2xs"
                            title={`Condomínio com ${grupoDuplicidade.documentos.length} guias carregadas: ${grupoDuplicidade.documentos.map((d) => d.nomeArquivo).join(', ')}`}
                          >
                            <ShieldAlert className="w-3 h-3" />
                            Duplicidade ({grupoDuplicidade.documentos.length} PDFs)
                          </span>
                        )}

                        {/* Tag de Consignado */}
                        {doc.temConsignado && doc.valorConsignado > 0 && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
                            <Percent className="w-3 h-3" />
                            Possui Consignado (2.1.8)
                          </span>
                        )}

                        <span className="text-[11px] text-slate-600 font-mono bg-slate-100 px-1.5 py-0.5 rounded">
                          {doc.nomeArquivo}
                        </span>
                      </div>

                      <div className="flex items-center gap-3 text-xs text-slate-600 flex-wrap">
                        <span className="font-semibold text-slate-800">
                          {doc.razaoSocial || 'Razão Social não informada'}
                        </span>
                        {doc.cnpj && (
                          <span className="text-slate-500 font-mono">
                            CNPJ: {doc.cnpj}
                          </span>
                        )}
                        {doc.periodoApuracao && (
                          <span className="px-1.5 py-0.5 bg-slate-100 rounded text-slate-700 font-semibold text-[11px]">
                            Comp: {doc.periodoApuracao}
                          </span>
                        )}
                        <span className="text-slate-600">
                          Venc: <strong>{doc.dataVencimento || calcularVencimentoPadraoFgts(doc.periodoApuracao) || 'Não inf.'}</strong>
                        </span>
                        {doc.dataEmissao && (
                          <span className="px-2 py-0.5 bg-blue-50 text-blue-800 rounded font-semibold text-[11px] border border-blue-200/60">
                            Emissão: <strong>{doc.dataEmissao}</strong>
                          </span>
                        )}
                      </div>
                    </div>
                    </div>

                    {/* Bloco de Valores & Ações */}
                    <div className="flex items-center justify-between md:justify-end gap-3 pt-2 md:pt-0 border-t md:border-t-0 border-slate-100">
                      <div className="text-right">
                        <span className="text-[10px] uppercase font-bold text-slate-400 block">
                          Total da Guia
                        </span>
                        <div className="text-base sm:text-lg font-black text-slate-900">
                          {formatMoedaBr(doc.valorTotal)}
                        </div>
                        <div className="flex items-center gap-2 text-[11px] font-semibold justify-end">
                          <span className="text-emerald-700" title="Conta 2.1.6 FGTS">
                            FGTS: {formatMoedaBr(doc.valorFgts)}
                          </span>
                          {doc.temConsignado && doc.valorConsignado > 0 && (
                            <span className="text-amber-700" title="Conta 2.1.8 Empréstimos Consignados">
                              Consig: {formatMoedaBr(doc.valorConsignado)}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleStartEdit(doc)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                          title="Ajustar valores manualmente"
                        >
                          <Edit2 className="w-4 h-4" />
                        </button>

                        <button
                          type="button"
                          onClick={() => toggleExpand(doc.id)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                          title="Ver detalhes da apropriação contábil"
                        >
                          {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                        </button>

                        <button
                          type="button"
                          onClick={() => handleRemoveDoc(doc.id)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                          title="Remover esta guia"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Edição Rápida de Valores Inline */}
                  {isEditing && (
                    <div className="p-3 bg-amber-50/60 border-t border-amber-200 text-xs">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="flex items-center gap-3 flex-wrap">
                          <span className="font-bold text-amber-900">
                            Ajustar Distribuição das Contas:
                          </span>
                          <div className="flex items-center gap-1.5">
                            <span className="text-slate-600 font-semibold">2.1.6 FGTS (R$):</span>
                            <input
                              type="text"
                              value={editFgtsVal}
                              onChange={(e) => setEditFgtsVal(e.target.value)}
                              className="w-24 px-2 py-1 bg-white border border-slate-300 rounded font-semibold text-slate-800 outline-none focus:ring-1 focus:ring-emerald-500"
                            />
                          </div>

                          <div className="flex items-center gap-1.5">
                            <span className="text-amber-800 font-semibold">2.1.8 Consignado (R$):</span>
                            <input
                              type="text"
                              value={editConsignadoVal}
                              onChange={(e) => setEditConsignadoVal(e.target.value)}
                              className="w-24 px-2 py-1 bg-white border border-amber-300 rounded font-semibold text-amber-900 outline-none focus:ring-1 focus:ring-amber-500"
                            />
                          </div>

                          <div className="flex items-center gap-1.5">
                            <span className="text-slate-600 font-semibold">Vencimento:</span>
                            <input
                              type="text"
                              placeholder="DD/MM/AAAA"
                              value={editVencimentoVal}
                              onChange={(e) => setEditVencimentoVal(e.target.value)}
                              className="w-28 px-2 py-1 bg-white border border-slate-300 rounded font-semibold text-slate-800 outline-none focus:ring-1 focus:ring-emerald-500"
                              title="Data de vencimento da guia"
                            />
                          </div>
                        </div>

                        <div className="flex items-center gap-2 self-end sm:self-auto">
                          <button
                            type="button"
                            onClick={() => handleSaveEdit(doc.id)}
                            className="px-3 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded text-xs font-bold flex items-center gap-1 cursor-pointer transition-colors"
                          >
                            <Check className="w-3.5 h-3.5" />
                            Salvar
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingDocId(null)}
                            className="px-2.5 py-1 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded text-xs font-semibold cursor-pointer transition-colors"
                          >
                            Cancelar
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Detalhes Expandidos: Apropriações Contábeis & Vínculo */}
                  {isExpanded && (
                    <div className="p-4 bg-slate-50 border-t border-slate-200 text-xs space-y-3">
                      <div>
                        <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1.5">
                          Linhas de Despesa Geradas para o Superlógica
                        </span>
                        <div className="overflow-x-auto border border-slate-200 rounded-lg bg-white">
                          <table className="w-full text-left text-xs">
                            <thead className="bg-slate-100 text-slate-700 font-bold border-b border-slate-200">
                              <tr>
                                <th className="px-3 py-2">Conta / Grupo</th>
                                <th className="px-3 py-2">Descrição da Conta</th>
                                <th className="px-3 py-2">Valor (R$)</th>
                                <th className="px-3 py-2">Origem da Regra</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 text-slate-800">
                              {apropriacoes.map((aprop, idx) => (
                                <tr key={idx} className="hover:bg-slate-50/60">
                                  <td className="px-3 py-2 font-mono font-bold text-slate-900">
                                    <span className={`px-2 py-0.5 rounded font-bold ${
                                      aprop.codigoConta === '2.1.8'
                                        ? 'bg-amber-100 text-amber-900 border border-amber-200'
                                        : 'bg-emerald-100 text-emerald-900 border border-emerald-200'
                                    }`}>
                                      {aprop.codigoConta}
                                    </span>
                                  </td>
                                  <td className="px-3 py-2 font-semibold">
                                    {aprop.nomeConta}
                                  </td>
                                  <td className="px-3 py-2 font-black text-slate-900">
                                    {formatMoedaBr(aprop.valor)}
                                  </td>
                                  <td className="px-3 py-2 text-slate-500">
                                    {aprop.origem}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>

                      {/* Vínculo Manual de Condomínio caso não tenha sido detectado */}
                      <div className="pt-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-t border-slate-200/60">
                        <div className="text-[11px] text-slate-500">
                          {doc.mensagemStatus}
                        </div>

                        <div className="flex items-center gap-2">
                          <span className="text-[11px] text-slate-600 font-semibold">
                            Vincular Condomínio:
                          </span>
                          <select
                            value={doc.condominioSugeridoId || ''}
                            onChange={(e) => handleVincularCondominio(doc.id, e.target.value)}
                            className="px-2 py-1 bg-white border border-slate-200 rounded text-xs font-medium text-slate-800 outline-none cursor-pointer max-w-xs"
                          >
                            <option value="">Selecione um condomínio...</option>
                            {condominios.map((c) => (
                              <option key={c.id} value={c.id}>
                                [{c.id}] {c.nome}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
      {/* Modal para Colar Texto da Guia */}
      {showPasteModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-2xl w-full p-5 sm:p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-100 text-emerald-800 flex items-center justify-center">
                  <ClipboardList className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Colar Texto / Diagnóstico da Guia FGTS Digital
                  </h3>
                  <p className="text-xs text-slate-500">
                    Cole o texto extraído do PDF ou digite os dados para teste do parser
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowPasteModal(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-2">
              <label className="text-xs font-bold text-slate-700 flex items-center justify-between">
                <span>Conteúdo / Texto da Guia:</span>
                <span className="text-[11px] text-slate-400 font-normal">
                  Identifica CNPJ, Competência, Vencimento, Emissão, FGTS e Consignado
                </span>
              </label>
              <textarea
                rows={9}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder={`MINISTÉRIO DO TRABALHO E EMPREGO\nFGTS DIGITAL - GUIA DO FGTS DIGITAL\nEmpregador: CONDOMINIO DO EDIFICIO...\nInscrição / CNPJ: 03.653.342/0001-07\nCompetência: 08/2026\nData de Vencimento: 20/09/2026\nData de Emissão: 04/09/2026 14:30\nValor Total a Recolher: R$ 1.852,76\nFGTS Mensal: R$ 1.510,26\nEmpréstimo Consignado: R$ 342,50`}
                className="w-full p-3 font-mono text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none leading-relaxed"
              />
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => {
                  setPasteText(`MINISTÉRIO DO TRABALHO E EMPREGO - FGTS DIGITAL
GUIA DO FGTS DIGITAL - GFD
Razão Social: CONDOMINIO DO EDIFICIO RESIDENCIAL PARK
CNPJ: 03.653.342/0001-07
Competência de Apuração: 08/2026
Data de Emissão da Guia: 04/09/2026
Data de Vencimento: 20/09/2026
Identificador da Guia: 20260820.001928374
Linha Digitável: 85870000018 5 52760385262 6 61071626247 4 43714578307 8
Discriminação dos Débitos:
FGTS Mensal (Depósito Trabalhadores): R$ 1.510,26
Empréstimo Consignado (Desconto em Folha): R$ 342,50
Valor Total da Guia a Recolher: R$ 1.852,76`);
                }}
                className="text-xs font-semibold text-emerald-700 hover:text-emerald-800 underline cursor-pointer text-left"
              >
                Preencher com modelo da guia de R$ 1.852,76
              </button>

              <div className="flex items-center gap-2 self-end">
                <button
                  type="button"
                  onClick={() => setShowPasteModal(false)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-semibold cursor-pointer transition-colors"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={handleProcessPastedText}
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer shadow-xs transition-colors"
                >
                  <Sparkles className="w-4 h-4" />
                  Processar Guia
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Confirmação de Segurança quando há Duplicidade na Exportação / Envio */}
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
                    Confirmação de Segurança: Guias FGTS em Duplicidade
                  </h3>
                  <p className="text-[11px] text-rose-800">
                    Existem condomínios ativos com mais de uma guia FGTS carregada.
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
                Se você continuar, todos os arquivos PDF listados abaixo serão incluídos, gerando múltiplos lançamentos no mesmo condomínio:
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
                  else if (action === 'excel') executarExportToExcel();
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
