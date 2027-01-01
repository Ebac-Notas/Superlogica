import React, { useEffect, useMemo, useState } from 'react';
import {
  DespesaItem,
  DespesaParcelaResumo,
  ImpostoItem,
  getFormaPagamentoNome,
  getTipoDocumentoNome,
} from '../types';
import { fetchDespesaDetalhe, fetchImpostos, fetchRetencoesVinculadas } from '../lib/superlogica';
import { fetchCriadorDespesa, type DespesaCriadorInfo } from '../lib/despesaAuditoriaService';
import {
  CLASSIFICACOES_TRIBUTARIAS,
  SERVICOS_PRESTADOS,
  NATUREZAS_RENDIMENTO,
} from '../lib/tributacaoData';
import {
  X,
  Edit2,
  CheckCircle2,
  Clock,
  AlertTriangle,
  Building2,
  Calendar,
  CreditCard,
  FileText,
  Layers,
  Receipt,
  Landmark,
  Copy,
  Check,
  MessageSquare,
  Paperclip,
  AlertCircle,
  Barcode,
  Percent,
  Tag,
  Droplets,
  ShieldCheck,
  Loader2,
  Link2,
  ChevronDown,
  ChevronUp,
  User,
} from 'lucide-react';

interface ViewExpenseModalProps {
  despesa: DespesaItem;
  condominioNome?: string;
  accessToken?: string;
  todasDespesas?: DespesaItem[];
  onClose: () => void;
  onEdit?: () => void;
}

const formatCurrency = (val: number | undefined | null) => {
  const num = Number(val ?? 0);
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(Number.isFinite(num) ? num : 0);
};

const formatDate = (dateStr?: string) => {
  if (!dateStr) return '—';
  const cleaned = dateStr.trim();
  if (!cleaned || cleaned === '0000-00-00') return '—';
  if (cleaned.includes('-')) {
    const parts = cleaned.split('T')[0].split('-');
    if (parts.length === 3) {
      return `${parts[2]}/${parts[1]}/${parts[0]}`;
    }
  }
  return cleaned;
};

const getRecorrenciaLabel = (recorrente?: string) => {
  switch (recorrente) {
    case 'recorrente_fixa':
      return 'Recorrente Fixa (Contrato)';
    case 'recorrente_variavel':
      return 'Recorrente Variável (Consumo)';
    case 'extraordinaria':
      return 'Não Recorrente';
    case 'sindico':
      return 'Síndico / Isenção';
    default:
      return 'Avulsa / Pontual';
  }
};

const cleanIdNum = (val?: string) => String(val || '').replace(/^[pd]_/, '').trim();

const formatCpfCnpj = (value?: string): string => {
  if (!value) return '';
  const digits = value.replace(/\D/g, '');
  if (digits.length === 14) {
    return digits.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
  }
  if (digits.length === 11) {
    return digits.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
  }
  return value.trim();
};

const isNonEmptyFiscalVal = (val?: string | null): boolean => {
  const t = String(val ?? '').trim();
  return t !== '' && t !== '0' && t !== '0000-00-00';
};

const DEFAULT_IMPOSTOS_FALLBACK: Record<string, string> = {
  '1': 'INSS',
  '2': 'ISS',
  '3': 'PIS/COFINS/CSLL',
  '5': 'IRRF',
};

export const ViewExpenseModal: React.FC<ViewExpenseModalProps> = ({
  despesa,
  condominioNome,
  accessToken,
  todasDespesas = [],
  onClose,
  onEdit,
}) => {
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [detalhe, setDetalhe] = useState<DespesaItem | null>(null);
  const [retencoesApi, setRetencoesApi] = useState<DespesaItem[]>([]);
  const [loadingDetalhe, setLoadingDetalhe] = useState(false);
  const [impostosList, setImpostosList] = useState<ImpostoItem[]>([]);
  const [parcelasExpanded, setParcelasExpanded] = useState(false);
  const [consumoExpanded, setConsumoExpanded] = useState(false);
  const [criadorApp, setCriadorApp] = useState<DespesaCriadorInfo | null>(null);

  // Bloqueia o scroll da página principal enquanto o modal estiver aberto
  useEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    const prevHtmlOverflow = html.style.overflow;
    const prevBodyOverflow = body.style.overflow;
    const prevBodyPaddingRight = body.style.paddingRight;
    const scrollbarWidth = window.innerWidth - html.clientWidth;

    html.style.overflow = 'hidden';
    body.style.overflow = 'hidden';
    if (scrollbarWidth > 0) {
      body.style.paddingRight = `${scrollbarWidth}px`;
    }

    return () => {
      html.style.overflow = prevHtmlOverflow;
      body.style.overflow = prevBodyOverflow;
      body.style.paddingRight = prevBodyPaddingRight;
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  // Consulta no Supabase se a despesa foi lançada por um operador através do aplicativo
  useEffect(() => {
    let active = true;
    const idDesp = despesa.idDespesa || despesa.id;
    setCriadorApp(null);

    fetchCriadorDespesa(despesa.idCondominio, idDesp)
      .then((info) => {
        if (active && info) setCriadorApp(info);
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [despesa.idCondominio, despesa.idDespesa, despesa.id]);

  // Busca detalhamento completo, lista de impostos e retenções vinculadas de forma independente
  // (assim o detalhe e os dados de consumo não ficam travados aguardando a consulta de retenções)
  useEffect(() => {
    let active = true;
    if (!accessToken) return;

    const idDesp = despesa.idDespesa || despesa.id;
    setLoadingDetalhe(true);

    fetchDespesaDetalhe(accessToken, despesa.idCondominio, idDesp, despesa.idParcela)
      .then((detRes) => {
        if (active && detRes.despesa) {
          setDetalhe(detRes.despesa);
        }
      })
      .catch(() => {
        // fallback silencioso aos dados da listagem
      })
      .finally(() => {
        if (active) setLoadingDetalhe(false);
      });

    fetchImpostos(accessToken)
      .then((impRes) => {
        if (active && impRes.impostos && impRes.impostos.length > 0) {
          setImpostosList(impRes.impostos);
        }
      })
      .catch(() => {});

    if (!despesa.idOrigemRetencao) {
      fetchRetencoesVinculadas(
        accessToken,
        despesa.idCondominio,
        idDesp,
        despesa.dataDespesa,
        despesa.vencimento
      )
        .then((retRes) => {
          if (active && retRes.retencoes && retRes.retencoes.length > 0) {
            setRetencoesApi(retRes.retencoes);
          }
        })
        .catch(() => {});
    }

    return () => {
      active = false;
    };
  }, [
    accessToken,
    despesa.idCondominio,
    despesa.idDespesa,
    despesa.id,
    despesa.idParcela,
    despesa.idOrigemRetencao,
    despesa.dataDespesa,
    despesa.vencimento,
  ]);

  // Mescla os dados resumidos da listagem com o detalhamento completo da API
  const item: DespesaItem = useMemo(() => {
    if (!detalhe) return despesa;
    return {
      ...despesa,
      ...detalhe,
      // Preserva campos textuais resolvidos que possam estar apenas na listagem
      nomeBanco: detalhe.nomeBanco || despesa.nomeBanco,
      agencia: detalhe.agencia || despesa.agencia,
      contaBancaria: detalhe.contaBancaria || despesa.contaBancaria,
      descricaoContaBancaria: detalhe.descricaoContaBancaria || despesa.descricaoContaBancaria,
      classificacaoTributaria: detalhe.classificacaoTributaria || despesa.classificacaoTributaria,
      servicoPrestado: detalhe.servicoPrestado || despesa.servicoPrestado,
      naturezaRendimento: detalhe.naturezaRendimento || despesa.naturezaRendimento,
      criadoPorSuperlogica: detalhe.criadoPorSuperlogica || despesa.criadoPorSuperlogica,
      apropriacoes: detalhe.apropriacoes && detalhe.apropriacoes.length > 0 ? detalhe.apropriacoes : despesa.apropriacoes,
      documentosPendentes: detalhe.documentosPendentes || despesa.documentosPendentes,
      arquivos: detalhe.arquivos || despesa.arquivos,
      numParcela: detalhe.numParcela || despesa.numParcela,
      parcelaAtual: detalhe.parcelaAtual ?? despesa.parcelaAtual,
      totalParcelas: detalhe.totalParcelas ?? despesa.totalParcelas,
      valorTotalDespesa: detalhe.valorTotalDespesa ?? despesa.valorTotalDespesa,
      parcelas: detalhe.parcelas && detalhe.parcelas.length > 0 ? detalhe.parcelas : despesa.parcelas,
    };
  }, [despesa, detalhe]);

  const resolveImpostoNome = (idImposto?: string): string => {
    if (!idImposto) return 'Imposto Retido';
    const found = impostosList.find((i) => String(i.id) === String(idImposto));
    if (found) return found.nome;
    return DEFAULT_IMPOSTOS_FALLBACK[String(idImposto)] || `Imposto #${idImposto}`;
  };

  // Retenções filhas vinculadas a esta despesa (mesclando listagem atual + busca na API em meses seguintes)
  const currentDespesaIdClean = cleanIdNum(item.idDespesa || item.id);
  const retencoesVinculadas = useMemo(() => {
    if (!currentDespesaIdClean) return [];
    const map = new Map<string, DespesaItem>();
    for (const d of todasDespesas) {
      const dId = cleanIdNum(d.idDespesa || d.id);
      if (cleanIdNum(d.idOrigemRetencao) === currentDespesaIdClean && dId && dId !== currentDespesaIdClean) {
        map.set(dId, d);
      }
    }
    for (const d of retencoesApi) {
      const dId = cleanIdNum(d.idDespesa || d.id);
      if (dId && dId !== currentDespesaIdClean) {
        const prev = map.get(dId);
        map.set(dId, prev ? { ...prev, ...d } : d);
      }
    }
    return Array.from(map.values());
  }, [todasDespesas, retencoesApi, currentDespesaIdClean]);

  // Despesa origem (quando ESTA despesa é uma retenção gerada de outra despesa)
  const despesaOrigem = useMemo(() => {
    const origId = cleanIdNum(item.idOrigemRetencao);
    if (!origId || !todasDespesas.length) return null;
    return (
      todasDespesas.find((d) => cleanIdNum(d.idDespesa || d.id) === origId) || null
    );
  }, [todasDespesas, item.idOrigemRetencao]);

  // Todas as parcelas desta despesa (prioriza detalhamento completo da API e complementa com irmãs já carregadas na tela)
  const parcelasList: DespesaParcelaResumo[] = useMemo(() => {
    if (item.parcelas && item.parcelas.length > 1) {
      return item.parcelas;
    }
    if (!currentDespesaIdClean || !todasDespesas.length) return [];
    const siblings = todasDespesas.filter(
      (d) => cleanIdNum(d.idDespesa || d.id) === currentDespesaIdClean
    );
    if (siblings.length <= 1) return [];
    const sorted = [...siblings].sort((a, b) => {
      if (a.parcelaAtual && b.parcelaAtual && a.parcelaAtual !== b.parcelaAtual) {
        return a.parcelaAtual - b.parcelaAtual;
      }
      return String(a.vencimento || '').localeCompare(String(b.vencimento || ''));
    });
    const maxTot = Math.max(
      sorted.length,
      sorted.reduce((acc, s) => Math.max(acc, s.totalParcelas || 0), 0)
    );
    return sorted.map((s, idx) => {
      const atual = s.parcelaAtual && s.parcelaAtual > 0 ? s.parcelaAtual : idx + 1;
      return {
        idParcela: s.idParcela,
        numParcela: s.numParcela || `${atual} de ${maxTot}`,
        parcelaAtual: atual,
        totalParcelas: maxTot,
        vencimento: s.vencimento,
        valor: s.valor,
        valorOriginal: s.valorOriginal ?? s.valor,
        formaPagamento: s.formaPagamento,
        formaPagamentoNome: s.formaPagamentoNome || getFormaPagamentoNome(s.formaPagamento),
        liquidada: s.liquidada,
        dataLiquidacao: s.dataLiquidacao,
      };
    });
  }, [item.parcelas, todasDespesas, currentDespesaIdClean]);

  const isParcelada =
    parcelasList.length > 1 ||
    Boolean(item.numParcela) ||
    (item.totalParcelas ?? 0) > 1;

  const totalParcelasCount =
    parcelasList.length > 1
      ? parcelasList.length
      : item.totalParcelas && item.totalParcelas > 1
        ? item.totalParcelas
        : undefined;

  const valorTotalParcelas = useMemo(() => {
    if (parcelasList.length > 1) {
      return Math.round(
        parcelasList.reduce((acc, p) => acc + (p.valorOriginal ?? p.valor ?? 0), 0) * 100
      ) / 100;
    }
    if (item.valorTotalDespesa && item.valorTotalDespesa > 0) {
      return item.valorTotalDespesa;
    }
    return undefined;
  }, [parcelasList, item.valorTotalDespesa]);

  const parcelasPagasCount = useMemo(
    () => parcelasList.filter((p) => p.liquidada).length,
    [parcelasList]
  );

  const currentParcelaIdClean = cleanIdNum(item.idParcela);

  const handleCopy = (label: string, text: string) => {
    if (!text) return;
    navigator.clipboard?.writeText(text).then(() => {
      setCopiedField(label);
      setTimeout(() => setCopiedField(null), 2000);
    });
  };

  const todayMs = new Date().setHours(0, 0, 0, 0);
  const vencMs = item.vencimento ? new Date(`${item.vencimento.split('T')[0]}T00:00:00`).getTime() : NaN;
  const isOverdue = !item.liquidada && Number.isFinite(vencMs) && vencMs < todayMs;

  const apropriacoes = item.apropriacoes && item.apropriacoes.length > 0
    ? item.apropriacoes
    : [
        {
          contaContabil: item.contaContabil,
          descricaoConta: item.descricaoConta,
          complemento: item.complemento,
          valor: item.valorOriginal ?? item.valor ?? 0,
          especial: false,
          grupoSaldo: item.grupoSaldo,
        },
      ];

  const specialApros = apropriacoes.filter((ap) => ap.especial);
  const descontoFromApro =
    Math.round(
      specialApros
        .filter((ap) => ap.valor < 0 || /desconto/i.test(ap.descricaoConta || ''))
        .reduce((acc, ap) => acc + Math.abs(ap.valor || 0), 0) * 100
    ) / 100;
  const jurosFromApro =
    Math.round(
      specialApros
        .filter((ap) => ap.valor > 0 && /juro|mora/i.test(ap.descricaoConta || ''))
        .reduce((acc, ap) => acc + Math.abs(ap.valor || 0), 0) * 100
    ) / 100;
  const multaFromApro =
    Math.round(
      specialApros
        .filter((ap) => ap.valor > 0 && /multa/i.test(ap.descricaoConta || ''))
        .reduce((acc, ap) => acc + Math.abs(ap.valor || 0), 0) * 100
    ) / 100;

  const valorDesconto = (item.valorDesconto ?? 0) > 0 ? item.valorDesconto! : descontoFromApro;
  const valorJuros = (item.valorJuros ?? 0) > 0 ? item.valorJuros! : jurosFromApro;
  const valorMulta = (item.valorMulta ?? 0) > 0 ? item.valorMulta! : multaFromApro;

  const valorLiquido = item.valor ?? 0;
  const rawOriginal = item.valorOriginal ?? valorLiquido;
  const expectedOriginalFromCharges =
    Math.round((valorLiquido + valorDesconto - valorJuros - valorMulta) * 100) / 100;
  const valorOriginal =
    Math.abs(rawOriginal - valorLiquido) < 0.005 &&
    (valorDesconto > 0 || valorJuros > 0 || valorMulta > 0) &&
    expectedOriginalFromCharges > 0
      ? expectedOriginalFromCharges
      : rawOriginal;

  const totalRetencoesFilhas = retencoesVinculadas.reduce((acc, r) => acc + (r.valor || 0), 0);
  const totalRetidoEstimado =
    item.valorTotalNf && item.valorTotalNf > valorOriginal
      ? Math.round((item.valorTotalNf - valorOriginal) * 100) / 100
      : totalRetencoesFilhas > 0
        ? Math.round(totalRetencoesFilhas * 100) / 100
        : item.valorRetido ?? 0;

  const hasRetencoesData =
    !!item.idOrigemRetencao ||
    retencoesVinculadas.length > 0 ||
    (item.retencoes && item.retencoes.length > 0) ||
    (item.valorTotalNf ?? 0) > 0 ||
    (item.valorRetido ?? 0) > 0 ||
    item.reterImposto === true ||
    (item.valorMaoDeObra ?? 0) > 0 ||
    (item.valorMaterial ?? 0) > 0 ||
    (item.valorSubempreitada ?? 0) > 0;

  const hasConsumoData = !!(
    item.consumoMatricula?.trim() ||
    (item.diasConsumo && String(item.diasConsumo).trim() !== '' && String(item.diasConsumo).trim() !== '0') ||
    (item.totalConsumo &&
      String(item.totalConsumo).trim() !== '' &&
      String(item.totalConsumo).trim() !== '0' &&
      String(item.totalConsumo).trim() !== '0,00') ||
    item.codigoInstalacao?.trim() ||
    item.unidadeConsumo?.trim()
  );

  const hasTributosValores =
    (item.valorTributo ?? 0) > 0 ||
    (item.valorTributoMulta ?? 0) > 0 ||
    (item.valorTributoEncargos ?? 0) > 0 ||
    (item.valorOutrasEntidades ?? 0) > 0;

  // Resolve descrições legíveis da tabela EFD-Reinf caso venha só o código
  const classifTribLabel = useMemo(() => {
    if (isNonEmptyFiscalVal(item.classificacaoTributaria)) return item.classificacaoTributaria;
    if (!isNonEmptyFiscalVal(item.idClassificacaoTributaria)) return undefined;
    const opt = CLASSIFICACOES_TRIBUTARIAS.find((o) => o.codigo === item.idClassificacaoTributaria);
    return opt ? opt.labelCompleto : item.idClassificacaoTributaria;
  }, [item.classificacaoTributaria, item.idClassificacaoTributaria]);

  const servicoPrestadoLabel = useMemo(() => {
    if (isNonEmptyFiscalVal(item.servicoPrestado)) return item.servicoPrestado;
    if (!isNonEmptyFiscalVal(item.idServicoPrestado)) return undefined;
    const opt = SERVICOS_PRESTADOS.find((o) => o.codigo === item.idServicoPrestado);
    return opt ? opt.labelCompleto : item.idServicoPrestado;
  }, [item.servicoPrestado, item.idServicoPrestado]);

  const naturezaRendimentoLabel = useMemo(() => {
    if (isNonEmptyFiscalVal(item.naturezaRendimento)) return item.naturezaRendimento;
    if (!isNonEmptyFiscalVal(item.idNaturezaRendimento)) return undefined;
    const opt = NATUREZAS_RENDIMENTO.find((o) => o.codigo === item.idNaturezaRendimento);
    return opt ? opt.labelCompleto : item.idNaturezaRendimento;
  }, [item.naturezaRendimento, item.idNaturezaRendimento]);

  const hasInfoFiscal =
    hasTributosValores ||
    isNonEmptyFiscalVal(item.codigoReceita) ||
    isNonEmptyFiscalVal(item.periodoTributo) ||
    isNonEmptyFiscalVal(item.numeroRefTributo) ||
    !!classifTribLabel ||
    !!servicoPrestadoLabel ||
    !!naturezaRendimentoLabel ||
    isNonEmptyFiscalVal(item.competenciaReinf);

  const normalAproCount = apropriacoes.filter((a) => !a.especial).length;

  const contaBancariaLabel =
    item.descricaoContaBancaria ||
    (item.nomeBanco
      ? `${item.nomeBanco}${item.agencia ? ` • Ag ${item.agencia}` : ''}${item.contaBancaria ? ` • CC ${item.contaBancaria}` : ''}`
      : item.idContaBancaria
        ? `Conta #${item.idContaBancaria}`
        : null);

  const tipoDocDisplay =
    item.tipoDocumentoNome ||
    (item.tipoDocumento ? getTipoDocumentoNome(item.tipoDocumento) : null);

  const formaPagDisplay =
    item.formaPagamentoNome || getFormaPagamentoNome(item.formaPagamento);

  const formattedCnpjCpf = formatCpfCnpj(item.cpfCnpjFornecedor);

  const parcelaBadgeLabel = item.numParcela
    ? item.numParcela.toLowerCase().startsWith('parcela')
      ? item.numParcela
      : `Parcela ${item.numParcela}`
    : item.parcelaAtual && totalParcelasCount
      ? `Parcela ${item.parcelaAtual} de ${totalParcelasCount}`
      : null;

  const hasObservacoesOuPendencias = Boolean(
    item.observacoes ||
      item.observacoesInternas ||
      item.anotacao ||
      (item.documentosPendentes && item.documentosPendentes.length > 0) ||
      (item.arquivos && item.arquivos.length > 0) ||
      item.mensagemRetorno
  );

  const formattedDataGeracao =
    item.dataGeracao && formatDate(item.dataGeracao) !== '—' ? formatDate(item.dataGeracao) : null;

  // Prioriza o usuário autenticado registrado no app (quando lançado via API), e recorre ao usuário da Superlógica nos lançamentos diretos
  const criadorDisplay = criadorApp?.displayName || item.criadoPorSuperlogica || null;
  const criadorTooltip = criadorApp
    ? `Lançado via sistema${criadorApp.email && criadorApp.email !== criadorApp.displayName ? ` (${criadorApp.email})` : ''}`
    : item.criadoPorSuperlogica
      ? 'Cadastrado na Superlógica'
      : undefined;

  const consumoSummaryLabel = useMemo(() => {
    if (
      item.totalConsumo &&
      String(item.totalConsumo).trim() !== '' &&
      String(item.totalConsumo).trim() !== '0' &&
      String(item.totalConsumo).trim() !== '0,00'
    ) {
      return `${item.totalConsumo}${item.unidadeConsumo ? ` ${item.unidadeConsumo}` : ''}`;
    }
    if (item.consumoMatricula?.trim()) {
      return `Matrícula ${item.consumoMatricula.trim()}`;
    }
    if (item.diasConsumo && String(item.diasConsumo).trim() !== '0') {
      return `${item.diasConsumo} dias`;
    }
    return null;
  }, [item.totalConsumo, item.unidadeConsumo, item.consumoMatricula, item.diasConsumo]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-slate-900/60 backdrop-blur-sm overscroll-contain animate-in fade-in duration-150"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white w-full max-w-6xl rounded-2xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="px-6 py-3.5 border-b border-slate-200 flex items-center justify-between gap-4 bg-slate-50">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <h3 className="text-base font-bold text-slate-900">
              Detalhes da Despesa
            </h3>
            {item.liquidada ? (
              <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-100 text-emerald-800 border border-emerald-200 inline-flex items-center gap-1">
                <CheckCircle2 className="w-3 h-3" />
                Liquidada
              </span>
            ) : isOverdue ? (
              <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-rose-100 text-rose-800 border border-rose-200 inline-flex items-center gap-1">
                <AlertTriangle className="w-3 h-3" />
                Vencida
              </span>
            ) : (
              <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-amber-100 text-amber-800 border border-amber-200 inline-flex items-center gap-1">
                <Clock className="w-3 h-3" />
                Pendente
              </span>
            )}
            {parcelaBadgeLabel && (
              <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-violet-100 text-violet-800 border border-violet-200">
                {parcelaBadgeLabel}
              </span>
            )}
            {loadingDetalhe && (
              <span className="inline-flex items-center gap-1 text-[11px] text-blue-600 font-medium">
                <Loader2 className="w-3 h-3 animate-spin" />
                Carregando detalhes...
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-200/60 transition-colors cursor-pointer shrink-0"
            title="Fechar"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body — Fornecedor no topo + Layout amplo em 2 colunas no desktop */}
        <div className="p-5 sm:p-6 overflow-y-auto overscroll-contain flex-1 space-y-4">
          {/* Fornecedor / Favorecido em destaque limpo e neutro no topo */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[10px] font-bold text-slate-500 uppercase tracking-wider">
                <Tag className="w-3 h-3 text-slate-400 shrink-0" />
                <span>Fornecedor / Favorecido</span>
              </div>
              <div className="text-base font-bold text-slate-900 leading-snug mt-0.5 break-words">
                {item.fornecedor}
              </div>
              {item.nomeRecebedor && item.nomeRecebedor.toLowerCase() !== item.fornecedor.toLowerCase() && (
                <div className="text-xs text-slate-600 mt-0.5">
                  <span className="text-slate-400">Recebedor: </span>
                  <span className="font-medium text-slate-800">{item.nomeRecebedor}</span>
                </div>
              )}
            </div>

            {formattedCnpjCpf && (
              <div className="inline-flex items-center gap-2 self-start sm:self-center shrink-0 bg-white border border-slate-200 rounded-lg px-3 py-1.5">
                <span className="text-[11px] font-semibold text-slate-400 uppercase">
                  {formattedCnpjCpf.length > 14 ? 'CNPJ' : 'CPF'}
                </span>
                <span className="font-mono text-xs font-semibold text-slate-800 tabular-nums select-all">
                  {formattedCnpjCpf}
                </span>
                <button
                  type="button"
                  onClick={() => handleCopy('cpfcnpj', formattedCnpjCpf)}
                  className="text-slate-400 hover:text-slate-700 transition-colors cursor-pointer"
                  title="Copiar CNPJ/CPF"
                >
                  {copiedField === 'cpfcnpj' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* COLUNA ESQUERDA: Pagamento e Banco (com Resumo Financeiro + Vencimento), Documento/Datas */}
            <div className="lg:col-span-7 space-y-4">
              {/* 1. Pagamento e Banco (com valores integrados e Vencimento) */}
              <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 uppercase tracking-wide">
                    <CreditCard className="w-3.5 h-3.5 text-blue-600" />
                    <span>Pagamento e Banco</span>
                  </div>
                  {item.liquidada && (
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                      Liquidada em <strong>{formatDate(item.dataLiquidacao)}</strong>
                    </span>
                  )}
                </div>

                <div className="p-4 space-y-3.5">
                  {/* Valores Principais + Vencimento */}
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    <div className="bg-slate-900 text-white rounded-lg p-3 border border-slate-900">
                      <div className="text-[11px] font-semibold uppercase text-slate-300">
                        Valor Líquido
                      </div>
                      <div className="text-base font-bold font-mono tabular-nums mt-0.5">
                        {formatCurrency(valorLiquido)}
                      </div>
                    </div>

                    <div className="bg-slate-50 rounded-lg p-3 border border-slate-200/90">
                      <div className="text-[11px] font-semibold uppercase text-slate-500">
                        Valor Original
                      </div>
                      <div className="text-base font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                        {formatCurrency(valorOriginal)}
                      </div>
                    </div>

                    <div
                      className={`col-span-2 sm:col-span-1 rounded-lg p-3 border ${
                        isOverdue
                          ? 'bg-rose-50/70 border-rose-200'
                          : 'bg-slate-50 border-slate-200/90'
                      }`}
                    >
                      <div
                        className={`text-[11px] font-semibold uppercase ${
                          isOverdue ? 'text-rose-600' : 'text-slate-500'
                        }`}
                      >
                        Vencimento
                      </div>
                      <div
                        className={`text-base font-bold font-mono tabular-nums mt-0.5 inline-flex items-center gap-1.5 ${
                          isOverdue ? 'text-rose-800' : 'text-slate-900'
                        }`}
                      >
                        <Calendar
                          className={`w-3.5 h-3.5 shrink-0 ${
                            isOverdue ? 'text-rose-500' : 'text-slate-400'
                          }`}
                        />
                        {formatDate(item.vencimento)}
                      </div>
                    </div>
                  </div>

                  {/* Resumo de Parcelamento (quando parcelada) */}
                  {isParcelada && (parcelaBadgeLabel || (valorTotalParcelas && valorTotalParcelas > 0)) && (
                    <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-violet-50/70 border border-violet-200/80 text-xs">
                      <div className="flex items-center gap-2 text-violet-900">
                        <Receipt className="w-3.5 h-3.5 text-violet-600 shrink-0" />
                        <span className="font-semibold">
                          {parcelaBadgeLabel || `Parcela${totalParcelasCount ? ` (${totalParcelasCount}x)` : ''}`}
                        </span>
                        {parcelasList.length > 1 && (
                          <span className="text-violet-700">
                            • {parcelasPagasCount} de {parcelasList.length}{' '}
                            {parcelasPagasCount === 1 ? 'liquidada' : 'liquidadas'}
                          </span>
                        )}
                      </div>
                      {valorTotalParcelas && valorTotalParcelas > 0 && (
                        <div className="text-violet-900">
                          Total da despesa{totalParcelasCount ? ` (${totalParcelasCount}x)` : ''}:{' '}
                          <strong className="font-mono font-bold tabular-nums">
                            {formatCurrency(valorTotalParcelas)}
                          </strong>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Encargos e Desconto — fonte menor e discreta, sem cards */}
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500 px-0.5">
                    <span>
                      Desconto:{' '}
                      <strong
                        className={`font-mono tabular-nums ${
                          valorDesconto > 0 ? 'text-emerald-700 font-semibold' : 'text-slate-500 font-medium'
                        }`}
                      >
                        {valorDesconto > 0 ? `- ${formatCurrency(valorDesconto)}` : formatCurrency(0)}
                      </strong>
                    </span>
                    <span className="text-slate-300" aria-hidden="true">•</span>
                    <span>
                      Juros:{' '}
                      <strong
                        className={`font-mono tabular-nums ${
                          valorJuros > 0 ? 'text-amber-700 font-semibold' : 'text-slate-500 font-medium'
                        }`}
                      >
                        {valorJuros > 0 ? `+ ${formatCurrency(valorJuros)}` : formatCurrency(0)}
                      </strong>
                    </span>
                    <span className="text-slate-300" aria-hidden="true">•</span>
                    <span>
                      Multa:{' '}
                      <strong
                        className={`font-mono tabular-nums ${
                          valorMulta > 0 ? 'text-rose-700 font-semibold' : 'text-slate-500 font-medium'
                        }`}
                      >
                        {valorMulta > 0 ? `+ ${formatCurrency(valorMulta)}` : formatCurrency(0)}
                      </strong>
                    </span>
                    {item.liquidada && item.dataPrevisaoCredito && (
                      <>
                        <span className="text-slate-300" aria-hidden="true">•</span>
                        <span>
                          Prev. Crédito:{' '}
                          <strong className="font-mono text-slate-700">
                            {formatDate(item.dataPrevisaoCredito)}
                          </strong>
                        </span>
                      </>
                    )}
                  </div>

                  {hasTributosValores && (
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500 px-0.5">
                      {(item.valorTributo ?? 0) > 0 && (
                        <span>
                          Principal Tributo:{' '}
                          <strong className="font-mono text-slate-700">
                            {formatCurrency(item.valorTributo)}
                          </strong>
                        </span>
                      )}
                      {(item.valorTributoMulta ?? 0) > 0 && (
                        <span>
                          Multa Tributo:{' '}
                          <strong className="font-mono text-rose-700">
                            {formatCurrency(item.valorTributoMulta)}
                          </strong>
                        </span>
                      )}
                      {(item.valorTributoEncargos ?? 0) > 0 && (
                        <span>
                          Encargos / Juros Tributo:{' '}
                          <strong className="font-mono text-amber-700">
                            {formatCurrency(item.valorTributoEncargos)}
                          </strong>
                        </span>
                      )}
                      {(item.valorOutrasEntidades ?? 0) > 0 && (
                        <span>
                          Outras Entidades:{' '}
                          <strong className="font-mono text-slate-700">
                            {formatCurrency(item.valorOutrasEntidades)}
                          </strong>
                        </span>
                      )}
                    </div>
                  )}

                  {/* Dados Bancários e Forma de Pagamento */}
                  <div className="pt-3 border-t border-slate-200/80 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div>
                      <div className="text-[11px] text-slate-400">Forma de Pagamento</div>
                      <div className="font-semibold text-slate-900 mt-0.5">{formaPagDisplay}</div>
                    </div>

                    <div>
                      <div className="text-[11px] text-slate-400">Conta Bancária</div>
                      <div className="font-medium text-slate-800 mt-0.5 inline-flex items-center gap-1.5">
                        <Landmark className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span>{contaBancariaLabel || 'Não informada'}</span>
                      </div>
                    </div>

                    {item.idCheque && (
                      <div>
                        <div className="text-[11px] text-slate-400">Cheque</div>
                        <div className="font-mono font-medium text-slate-800 mt-0.5">
                          #{item.idCheque}
                        </div>
                      </div>
                    )}

                    {item.idBordero && (
                      <div>
                        <div className="text-[11px] text-slate-400">Borderô / Lote</div>
                        <div className="font-mono font-medium text-slate-800 mt-0.5">
                          #{item.idBordero}
                        </div>
                      </div>
                    )}

                    {item.codigoAutenticacao && (
                      <div className="sm:col-span-2">
                        <div className="text-[11px] text-slate-400">Autenticação</div>
                        <div
                          className="font-mono text-xs font-medium text-slate-800 mt-0.5 break-all"
                          title={item.codigoAutenticacao}
                        >
                          {item.codigoAutenticacao}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Código de Barras / PIX integrados quando existentes */}
                  {(item.codigoBarras || item.chavePix) && (
                    <div className="pt-3 border-t border-slate-200/80 space-y-2.5">
                      {item.codigoBarras && (
                        <div>
                          <div className="flex items-center justify-between mb-1">
                            <span className="text-[11px] font-semibold text-slate-600 inline-flex items-center gap-1.5">
                              <Barcode className="w-3.5 h-3.5 text-slate-500" />
                              Código de Barras / Linha Digitável
                            </span>
                            <button
                              type="button"
                              onClick={() => handleCopy('barcode', item.codigoBarras!)}
                              className="text-[11px] font-medium text-blue-600 hover:text-blue-800 inline-flex items-center gap-1 cursor-pointer"
                            >
                              {copiedField === 'barcode' ? (
                                <>
                                  <Check className="w-3 h-3 text-emerald-600" />
                                  <span className="text-emerald-600">Copiado</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3 h-3" />
                                  Copiar
                                </>
                              )}
                            </button>
                          </div>
                          <div className="font-mono text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-slate-800 break-all select-all">
                            {item.codigoBarras}
                          </div>
                        </div>
                      )}

                      {item.chavePix && (
                        <div>
                          <div className="flex items-center justify-between mb-1">
                            <span className="text-[11px] font-semibold text-slate-600">
                              Chave / Código PIX
                            </span>
                            <button
                              type="button"
                              onClick={() => handleCopy('pix', item.chavePix!)}
                              className="text-[11px] font-medium text-blue-600 hover:text-blue-800 inline-flex items-center gap-1 cursor-pointer"
                            >
                              {copiedField === 'pix' ? (
                                <>
                                  <Check className="w-3 h-3 text-emerald-600" />
                                  <span className="text-emerald-600">Copiado</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3 h-3" />
                                  Copiar
                                </>
                              )}
                            </button>
                          </div>
                          <div className="font-mono text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-slate-800 break-all select-all">
                            {item.chavePix}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* 2. Documento, Datas e Classificação (Reorganizado) */}
              <div className="rounded-xl border border-slate-200 p-4 space-y-3 bg-white">
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 uppercase tracking-wide">
                  <FileText className="w-3.5 h-3.5 text-slate-500" />
                  <span>Documento, Datas e Classificação</span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  <div>
                    <div className="text-[11px] text-slate-400">Tipo de Documento</div>
                    <div className="font-semibold text-slate-900 mt-0.5">
                      {tipoDocDisplay || '—'}
                    </div>
                  </div>

                  <div>
                    <div className="text-[11px] text-slate-400">Nº Documento / NF</div>
                    <div className="font-mono font-semibold text-slate-900 mt-0.5">
                      {item.numeroDocumento || '—'}
                      {item.serieNota ? ` (Série ${item.serieNota})` : ''}
                    </div>
                  </div>

                  <div>
                    <div className="text-[11px] text-slate-400">Data da Despesa (Emissão)</div>
                    <div className="font-semibold text-slate-900 mt-0.5 font-mono tabular-nums">
                      {formatDate(item.dataDespesa)}
                    </div>
                  </div>

                  <div>
                    <div className="text-[11px] text-slate-400">Grupo de Saldo</div>
                    <div className="font-medium text-slate-800 mt-0.5">
                      {item.grupoSaldo || 'Ordinário'}
                    </div>
                  </div>

                  <div className="sm:col-span-2">
                    <div className="text-[11px] text-slate-400">Recorrência / Tipo</div>
                    <div className="font-medium text-slate-800 mt-0.5">
                      {getRecorrenciaLabel(item.recorrente)}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* COLUNA DIREITA: Apropriação Contábil, Retenções, Parcelas (retrátil), Consumo (condicional), Fiscal (condicional), Observações */}
            <div className="lg:col-span-5 space-y-4">
              {/* 4. Apropriação Contábil */}
              <div className="rounded-xl border border-slate-200 overflow-hidden bg-white">
                <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 uppercase tracking-wide">
                    <Layers className="w-3.5 h-3.5 text-slate-500" />
                    <span>Apropriação Contábil ({apropriacoes.length})</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {isParcelada && valorTotalParcelas && valorTotalParcelas > 0 && (
                      <span className="text-[10px] font-semibold bg-slate-100 text-slate-600 border border-slate-200 px-2 py-0.5 rounded-md">
                        Valor total apropriado
                      </span>
                    )}
                    {normalAproCount > 1 && (
                      <span className="text-[10px] font-semibold bg-blue-50 text-blue-700 border border-blue-200 px-2 py-0.5 rounded-md">
                        Rateio entre {normalAproCount} contas
                      </span>
                    )}
                  </div>
                </div>

                <div className="divide-y divide-slate-100">
                  {apropriacoes.map((ap, idx) => {
                    const valorAproDisplay =
                      isParcelada &&
                      !ap.especial &&
                      valorTotalParcelas &&
                      valorTotalParcelas > 0 &&
                      ap.proporcao !== undefined
                        ? Math.round(ap.proporcao * valorTotalParcelas * 100) / 100
                        : ap.valor;
                    const showParcelaShare =
                      isParcelada &&
                      !ap.especial &&
                      Math.abs(valorAproDisplay - ap.valor) >= 0.01;
                    const gsNorm = (ap.grupoSaldo || '').toLowerCase();
                    const gsBadgeClass = gsNorm.includes('reserva') || gsNorm.includes('extra')
                      ? 'bg-violet-600 text-white border-violet-700 font-semibold'
                      : 'bg-slate-100 text-slate-600 border-slate-200';

                    return (
                      <div
                        key={ap.id || `${ap.contaContabil}_${idx}`}
                        className={`px-4 py-3 flex items-start justify-between gap-3 text-xs ${
                          ap.especial ? 'bg-amber-50/40' : 'bg-white'
                        }`}
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono font-semibold text-slate-900">
                              {ap.contaContabil || '—'}
                            </span>
                            <span className="text-slate-700 font-medium">
                              {ap.descricaoConta}
                            </span>
                            {ap.especial && (
                              <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded bg-amber-100 text-amber-800 border border-amber-200">
                                Encargo / Desconto
                              </span>
                            )}
                            {ap.grupoSaldo && (
                              <span className={`px-2 py-0.5 text-[10px] rounded border ${gsBadgeClass}`}>
                                {ap.grupoSaldo}
                              </span>
                            )}
                          </div>
                          {ap.complemento && ap.complemento.trim() !== '' && (
                            <p className="text-slate-500 text-[11px] leading-snug">
                              {ap.complemento}
                            </p>
                          )}
                        </div>
                        <div className="text-right shrink-0">
                          <div
                            className={`font-mono font-bold text-xs tabular-nums ${
                              valorAproDisplay < 0
                                ? 'text-emerald-700'
                                : ap.especial
                                  ? 'text-rose-700'
                                  : 'text-slate-900'
                            }`}
                          >
                            {formatCurrency(valorAproDisplay)}
                          </div>
                          {showParcelaShare && (
                            <div className="text-[10px] text-slate-400 font-mono tabular-nums">
                              Nesta parcela: {formatCurrency(ap.valor)}
                            </div>
                          )}
                          {!ap.especial && ap.proporcao !== undefined && normalAproCount > 1 && (
                            <div className="text-[10px] text-slate-400 font-mono">
                              {(ap.proporcao * 100).toFixed(1)}%
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* 5. Retenções de Impostos (sem a tag redundante "Total retido" no cabeçalho) */}
              <div className="rounded-xl border border-slate-200 overflow-hidden bg-white">
                <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 uppercase tracking-wide">
                    <ShieldCheck className="w-3.5 h-3.5 text-indigo-600" />
                    <span>Retenções de Impostos</span>
                  </div>
                  {item.idOrigemRetencao ? (
                    <span className="text-[10px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 px-2 py-0.5 rounded-md">
                      Retenção ({resolveImpostoNome(item.idImpostoRetencao)})
                    </span>
                  ) : !hasRetencoesData ? (
                    <span className="text-[10px] text-slate-400">Sem retenções</span>
                  ) : null}
                </div>

                <div className="p-4 space-y-3 bg-white text-xs">
                  {item.idOrigemRetencao ? (
                    <div className="space-y-3">
                      <div className="p-3 rounded-lg bg-indigo-50/70 border border-indigo-200 text-indigo-950 space-y-1">
                        <div className="flex items-center gap-1.5 font-semibold text-xs">
                          <Link2 className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                          <span>
                            Lançamento de retenção vinculado à Despesa #{item.idOrigemRetencao}
                          </span>
                        </div>
                        {despesaOrigem && (
                          <p className="text-[11px] text-indigo-800">
                            Fornecedor origem: <strong>{despesaOrigem.fornecedor}</strong>
                            {despesaOrigem.numeroDocumento ? ` • NF ${despesaOrigem.numeroDocumento}` : ''}
                            {despesaOrigem.valorTotalNf ? ` • Total NF: ${formatCurrency(despesaOrigem.valorTotalNf)}` : ''}
                          </p>
                        )}
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <div className="text-[11px] text-slate-400">Imposto</div>
                          <div className="font-semibold text-slate-800 mt-0.5">
                            {resolveImpostoNome(item.idImpostoRetencao)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-400">Reter Imposto</div>
                          <div className="font-semibold text-slate-800 mt-0.5">
                            {item.reterImposto === false ? 'Não' : 'Sim'}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-400">Valor Retido</div>
                          <div className="font-mono font-bold text-indigo-700 mt-0.5">
                            {formatCurrency(item.valorRetido ?? item.valorTributo ?? item.valor)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-400">Código Receita</div>
                          <div className="font-mono font-medium text-slate-800 mt-0.5">
                            {item.codigoReceita || '—'}
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : hasRetencoesData ? (
                    <div className="space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                        {item.valorTotalNf !== undefined && item.valorTotalNf > 0 && (
                          <div className="bg-slate-50 rounded-lg p-2.5 border border-slate-200">
                            <div className="text-[10px] uppercase font-semibold text-slate-400">Valor Total da NF</div>
                            <div className="text-sm font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                              {formatCurrency(item.valorTotalNf)}
                            </div>
                          </div>
                        )}
                        {totalRetidoEstimado > 0 && (
                          <div className="bg-indigo-50/60 rounded-lg p-2.5 border border-indigo-200">
                            <div className="text-[10px] uppercase font-semibold text-indigo-700">Total Impostos Retidos</div>
                            <div className="text-sm font-bold font-mono tabular-nums text-indigo-800 mt-0.5">
                              {formatCurrency(totalRetidoEstimado)}
                            </div>
                          </div>
                        )}
                        {item.valorTotalNf !== undefined && item.valorTotalNf > 0 && (
                          <div className="bg-slate-50 rounded-lg p-2.5 border border-slate-200">
                            <div className="text-[10px] uppercase font-semibold text-slate-400">Líquido ao Fornecedor</div>
                            <div className="text-sm font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                              {formatCurrency(valorLiquido)}
                            </div>
                          </div>
                        )}
                      </div>

                      {((item.valorMaoDeObra ?? 0) > 0 || (item.valorMaterial ?? 0) > 0 || (item.valorSubempreitada ?? 0) > 0) && (
                        <div className="flex flex-wrap gap-4 text-[11px] text-slate-600 pt-1">
                          {(item.valorMaoDeObra ?? 0) > 0 && (
                            <span>Mão de Obra: <strong className="font-mono text-slate-800">{formatCurrency(item.valorMaoDeObra)}</strong></span>
                          )}
                          {(item.valorMaterial ?? 0) > 0 && (
                            <span>Material: <strong className="font-mono text-slate-800">{formatCurrency(item.valorMaterial)}</strong></span>
                          )}
                          {(item.valorSubempreitada ?? 0) > 0 && (
                            <span>Subempreitada: <strong className="font-mono text-slate-800">{formatCurrency(item.valorSubempreitada)}</strong></span>
                          )}
                        </div>
                      )}

                      {retencoesVinculadas.length > 0 && (
                        <div className="rounded-lg border border-slate-200 divide-y divide-slate-100 overflow-hidden">
                          {retencoesVinculadas.map((ret) => (
                            <div key={ret.id} className="px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 bg-slate-50/40">
                              <div className="space-y-0.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-semibold text-slate-900">
                                    {resolveImpostoNome(ret.idImpostoRetencao)}
                                  </span>
                                  <span className="text-[10px] font-mono text-slate-500">
                                    ({ret.contaContabil} • {ret.descricaoConta})
                                  </span>
                                  <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                    ret.liquidada
                                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                      : 'bg-amber-50 text-amber-700 border border-amber-200'
                                  }`}>
                                    {ret.liquidada ? 'Liquidada' : 'Pendente'}
                                  </span>
                                </div>
                                <div className="text-[11px] text-slate-500">
                                  Órgão: {ret.fornecedor} • Venc: <strong>{formatDate(ret.vencimento)}</strong> • ID #{ret.idDespesa || ret.id}
                                </div>
                              </div>
                              <div className="font-mono font-bold text-indigo-700 text-xs tabular-nums">
                                {formatCurrency(ret.valor)}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : (
                    <p className="text-slate-400 italic">
                      Nenhuma retenção de imposto (ISS, INSS, IRRF, PIS/COFINS/CSLL) registrada neste lançamento.
                    </p>
                  )}
                </div>
              </div>

              {/* 6. Parcelas — retrátil, retraída por padrão (somente para despesas parceladas) */}
              {(parcelasList.length > 1 || (isParcelada && loadingDetalhe)) && (
                <div className="rounded-xl border border-slate-200 overflow-hidden bg-white">
                  <button
                    type="button"
                    onClick={() => setParcelasExpanded((prev) => !prev)}
                    className={`w-full px-4 py-2.5 bg-slate-50 hover:bg-slate-100/80 transition-colors flex flex-wrap items-center justify-between gap-2 text-left cursor-pointer ${
                      parcelasExpanded ? 'border-b border-slate-200' : ''
                    }`}
                    aria-expanded={parcelasExpanded}
                  >
                    <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 uppercase tracking-wide">
                      <Calendar className="w-3.5 h-3.5 text-violet-600" />
                      <span>
                        Parcelas{parcelasList.length > 0 ? ` (${parcelasList.length})` : ''}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      {parcelasList.length > 1 ? (
                        <span className="text-[11px] font-semibold bg-violet-50 text-violet-700 border border-violet-200 px-2 py-0.5 rounded-md">
                          {parcelasPagasCount} de {parcelasList.length}{' '}
                          {parcelasPagasCount === 1 ? 'liquidada' : 'liquidadas'}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[11px] text-blue-600 font-medium">
                          <Loader2 className="w-3 h-3 animate-spin" />
                          Carregando parcelas...
                        </span>
                      )}
                      {parcelasExpanded ? (
                        <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" />
                      ) : (
                        <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
                      )}
                    </div>
                  </button>

                  {parcelasExpanded && (
                    parcelasList.length > 1 ? (
                      <>
                        <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 bg-white">
                          <div className="grid grid-cols-12 gap-2 px-4 py-2 bg-slate-50/70 text-[10px] font-semibold uppercase tracking-wide text-slate-500 sticky top-0 z-10 border-b border-slate-100">
                            <div className="col-span-3">Parcela</div>
                            <div className="col-span-3">Vencimento</div>
                            <div className="col-span-3 text-right">Valor</div>
                            <div className="col-span-3 text-right">Status</div>
                          </div>

                          {parcelasList.map((parc, pIdx) => {
                            const parcIdClean = cleanIdNum(parc.idParcela);
                            const isCurrentParc =
                              (!!currentParcelaIdClean && parcIdClean === currentParcelaIdClean) ||
                              (!currentParcelaIdClean &&
                                parc.vencimento === item.vencimento &&
                                Math.abs(parc.valor - valorLiquido) < 0.01);
                            const pVencMs = parc.vencimento
                              ? new Date(`${parc.vencimento.split('T')[0]}T00:00:00`).getTime()
                              : NaN;
                            const isParcOverdue =
                              !parc.liquidada && Number.isFinite(pVencMs) && pVencMs < todayMs;

                            return (
                              <div
                                key={parc.idParcela || `${parc.vencimento}_${pIdx}`}
                                className={`grid grid-cols-12 gap-2 px-4 py-2.5 items-center text-xs ${
                                  isCurrentParc ? 'bg-violet-50/60' : 'hover:bg-slate-50/60'
                                }`}
                              >
                                <div className="col-span-3 flex items-center gap-1.5 min-w-0">
                                  <span className={`font-semibold truncate ${isCurrentParc ? 'text-violet-900' : 'text-slate-700'}`}>
                                    {parc.numParcela || `${pIdx + 1} de ${parcelasList.length}`}
                                  </span>
                                  {isCurrentParc && (
                                    <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-violet-600 text-white shrink-0">
                                      Atual
                                    </span>
                                  )}
                                </div>

                                <div className="col-span-3 font-mono text-slate-700 tabular-nums">
                                  {formatDate(parc.vencimento)}
                                </div>

                                <div className="col-span-3 text-right font-mono font-bold text-slate-900 tabular-nums">
                                  {formatCurrency(parc.valorOriginal ?? parc.valor)}
                                </div>

                                <div className="col-span-3 text-right">
                                  {parc.liquidada ? (
                                    <span
                                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200"
                                      title={parc.dataLiquidacao ? `Liquidada em ${formatDate(parc.dataLiquidacao)}` : 'Liquidada'}
                                    >
                                      <CheckCircle2 className="w-2.5 h-2.5" />
                                      Paga
                                    </span>
                                  ) : isParcOverdue ? (
                                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-rose-50 text-rose-700 border border-rose-200">
                                      Vencida
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                                      Pendente
                                    </span>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>

                        {valorTotalParcelas !== undefined && (
                          <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs">
                            <span className="font-semibold text-slate-600">
                              Total das parcelas ({parcelasList.length}x)
                            </span>
                            <span className="font-mono font-bold text-slate-900 tabular-nums">
                              {formatCurrency(valorTotalParcelas)}
                            </span>
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="px-4 py-4 text-xs text-slate-400 italic bg-white">
                        Consultando todas as parcelas na Superlógica...
                      </div>
                    )
                  )}
                </div>
              )}

              {/* 7. Consumo (Água, Energia, Gás) — retrátil e somente quando houver informação */}
              {hasConsumoData && (
                <div className="rounded-xl border border-slate-200 overflow-hidden bg-white">
                  <button
                    type="button"
                    onClick={() => setConsumoExpanded((prev) => !prev)}
                    className={`w-full px-4 py-2.5 bg-slate-50 hover:bg-slate-100/80 transition-colors flex flex-wrap items-center justify-between gap-2 text-left cursor-pointer ${
                      consumoExpanded ? 'border-b border-slate-200' : ''
                    }`}
                    aria-expanded={consumoExpanded}
                  >
                    <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 uppercase tracking-wide">
                      <Droplets className="w-3.5 h-3.5 text-cyan-600" />
                      <span>Consumo (Água, Energia, Gás)</span>
                    </div>
                    <div className="flex items-center gap-2">
                      {!consumoExpanded && consumoSummaryLabel && (
                        <span className="text-[11px] font-mono font-semibold text-cyan-800 bg-cyan-50 border border-cyan-200 px-2 py-0.5 rounded-md">
                          {consumoSummaryLabel}
                        </span>
                      )}
                      {consumoExpanded ? (
                        <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" />
                      ) : (
                        <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
                      )}
                    </div>
                  </button>

                  {consumoExpanded && (
                    <div className="p-4 bg-white">
                      <div className="grid grid-cols-2 gap-3 text-xs">
                        {item.consumoMatricula && (
                          <div>
                            <div className="text-[11px] text-slate-400">Consumo Matrícula</div>
                            <div className="font-mono font-semibold text-slate-900 mt-0.5">
                              {item.consumoMatricula}
                            </div>
                          </div>
                        )}
                        {item.unidadeConsumo && (
                          <div>
                            <div className="text-[11px] text-slate-400">Unidade de Consumo</div>
                            <div className="font-semibold text-slate-800 mt-0.5">
                              {item.unidadeConsumo}
                            </div>
                          </div>
                        )}
                        {item.diasConsumo && String(item.diasConsumo) !== '0' && (
                          <div>
                            <div className="text-[11px] text-slate-400">Dias de Consumo</div>
                            <div className="font-mono font-medium text-slate-800 mt-0.5">
                              {item.diasConsumo} dias
                            </div>
                          </div>
                        )}
                        {item.totalConsumo && String(item.totalConsumo) !== '0' && String(item.totalConsumo) !== '0,00' && (
                          <div>
                            <div className="text-[11px] text-slate-400">Total de Consumo</div>
                            <div className="font-mono font-bold text-cyan-800 mt-0.5">
                              {item.totalConsumo}
                              {item.unidadeConsumo ? ` ${item.unidadeConsumo}` : ''}
                            </div>
                          </div>
                        )}
                        {item.codigoInstalacao && (
                          <div className="col-span-2">
                            <div className="text-[11px] text-slate-400">Código da Instalação</div>
                            <div className="font-mono font-medium text-slate-800 mt-0.5">
                              {item.codigoInstalacao}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* 8. Tributação (EFD-Reinf) & Informações Fiscais — somente quando houver informação */}
              {hasInfoFiscal && (
                <div className="rounded-xl border border-slate-200 p-4 space-y-2.5 bg-white">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 uppercase tracking-wide">
                    <Percent className="w-3.5 h-3.5 text-slate-500" />
                    <span>Tributação (EFD-Reinf) e Dados Fiscais</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    {classifTribLabel && (
                      <div className="sm:col-span-2">
                        <div className="text-[11px] text-slate-400">Classificação Tributária</div>
                        <div className="font-medium text-slate-800 mt-0.5">{classifTribLabel}</div>
                      </div>
                    )}
                    {servicoPrestadoLabel && (
                      <div className="sm:col-span-2">
                        <div className="text-[11px] text-slate-400">Classificação do Serviço Prestado</div>
                        <div className="font-medium text-slate-800 mt-0.5">{servicoPrestadoLabel}</div>
                      </div>
                    )}
                    {naturezaRendimentoLabel && (
                      <div className="sm:col-span-2">
                        <div className="text-[11px] text-slate-400">Natureza de Rendimento</div>
                        <div className="font-medium text-slate-800 mt-0.5">{naturezaRendimentoLabel}</div>
                      </div>
                    )}
                    {isNonEmptyFiscalVal(item.competenciaReinf) && (
                      <div>
                        <div className="text-[11px] text-slate-400">Competência EFD-Reinf</div>
                        <div className="font-medium text-slate-800 mt-0.5">{formatDate(item.competenciaReinf)}</div>
                      </div>
                    )}
                    {isNonEmptyFiscalVal(item.codigoReceita) && (
                      <div>
                        <div className="text-[11px] text-slate-400">Código da Receita</div>
                        <div className="font-mono font-semibold text-slate-800 mt-0.5">{item.codigoReceita}</div>
                      </div>
                    )}
                    {isNonEmptyFiscalVal(item.periodoTributo) && (
                      <div>
                        <div className="text-[11px] text-slate-400">Período de Apuração</div>
                        <div className="font-medium text-slate-800 mt-0.5">{formatDate(item.periodoTributo)}</div>
                      </div>
                    )}
                    {isNonEmptyFiscalVal(item.numeroRefTributo) && (
                      <div>
                        <div className="text-[11px] text-slate-400">Nº Referência</div>
                        <div className="font-mono font-medium text-slate-800 mt-0.5">{item.numeroRefTributo}</div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* 9. Observações, Pendências e Anexos */}
              {hasObservacoesOuPendencias && (
                <div className="rounded-xl border border-slate-200 p-4 space-y-3 bg-white">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 uppercase tracking-wide">
                    <MessageSquare className="w-3.5 h-3.5 text-slate-500" />
                    <span>Observações e Pendências</span>
                  </div>

                  {item.observacoes && (
                    <div className="text-xs">
                      <div className="text-[11px] text-slate-400 mb-0.5">Observações</div>
                      <p className="text-slate-700 bg-slate-50 border border-slate-200/80 rounded-lg p-2.5 whitespace-pre-wrap">
                        {item.observacoes}
                      </p>
                    </div>
                  )}

                  {item.observacoesInternas && (
                    <div className="text-xs">
                      <div className="text-[11px] text-slate-400 mb-0.5">Observações Internas</div>
                      <p className="text-slate-700 bg-amber-50/50 border border-amber-200/70 rounded-lg p-2.5 whitespace-pre-wrap">
                        {item.observacoesInternas}
                      </p>
                    </div>
                  )}

                  {item.anotacao && (
                    <div className="text-xs">
                      <div className="text-[11px] text-slate-400 mb-0.5">Anotações</div>
                      <p className="text-slate-700 bg-slate-50 border border-slate-200/80 rounded-lg p-2.5 whitespace-pre-wrap">
                        {item.anotacao}
                      </p>
                    </div>
                  )}

                  {item.mensagemRetorno && (
                    <div className="text-xs">
                      <div className="text-[11px] text-slate-400 mb-0.5">Retorno Bancário / Remessa</div>
                      <p className="text-slate-700 bg-slate-50 border border-slate-200 rounded-lg p-2.5">
                        {item.mensagemRetorno}
                      </p>
                    </div>
                  )}

                  {item.documentosPendentes && item.documentosPendentes.length > 0 && (
                    <div className="text-xs">
                      <div className="text-[11px] text-slate-400 mb-1.5 flex items-center gap-1">
                        <AlertCircle className="w-3 h-3 text-amber-500" />
                        Documentos Pendentes
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {item.documentosPendentes.map((doc, idx) => (
                          <span
                            key={`${doc.idEtiqueta || idx}`}
                            className="px-2 py-1 rounded-md text-[11px] font-medium bg-amber-50 text-amber-800 border border-amber-200"
                          >
                            {doc.descricao}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {item.arquivos && item.arquivos.length > 0 && (
                    <div className="text-xs flex items-center gap-1.5 text-slate-600 pt-1">
                      <Paperclip className="w-3.5 h-3.5 text-slate-400" />
                      <span>
                        <strong>{item.arquivos.length}</strong> {item.arquivos.length === 1 ? 'arquivo anexado' : 'arquivos anexados'} na Superlógica
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer — IDs, Condomínio, Data de Cadastro/Geração e quem realizou o cadastro */}
        <div className="px-6 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs text-slate-500 space-y-1 min-w-0">
            <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
              <span>
                ID Despesa: <strong className="text-slate-700 font-mono">{item.idDespesa || item.id}</strong>
              </span>
              {item.idParcela && item.idParcela !== item.idDespesa && (
                <>
                  <span aria-hidden="true">•</span>
                  <span>
                    ID Parcela: <strong className="text-slate-700 font-mono">{item.idParcela}</strong>
                  </span>
                </>
              )}
              <span aria-hidden="true">•</span>
              <span className="inline-flex items-center gap-1 min-w-0">
                <Building2 className="w-3 h-3 text-slate-400 shrink-0" />
                <span className="truncate">
                  {condominioNome ? `${condominioNome} (#${item.idCondominio})` : `Condomínio #${item.idCondominio}`}
                </span>
              </span>
            </p>

            {(formattedDataGeracao || criadorDisplay) && (
              <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500">
                {formattedDataGeracao && (
                  <span>
                    Cadastro / Geração:{' '}
                    <strong className="text-slate-700 font-mono tabular-nums">
                      {formattedDataGeracao}
                    </strong>
                  </span>
                )}
                {formattedDataGeracao && criadorDisplay && <span aria-hidden="true">•</span>}
                {criadorDisplay && (
                  <span
                    className="inline-flex items-center gap-1"
                    title={criadorTooltip}
                  >
                    <User className="w-3 h-3 text-slate-400 shrink-0" />
                    <span>
                      Cadastrado por <strong className="text-slate-700">{criadorDisplay}</strong>
                    </span>
                  </span>
                )}
              </p>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-200/70 rounded-xl transition-colors cursor-pointer"
            >
              Fechar
            </button>
            {onEdit && (
              <button
                type="button"
                onClick={onEdit}
                className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-xl transition-colors flex items-center gap-1.5 shadow-sm cursor-pointer"
              >
                <Edit2 className="w-3.5 h-3.5" />
                Editar Despesa
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
