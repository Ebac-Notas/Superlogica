import React, { useEffect, useMemo, useState } from 'react';
import {
  DespesaItem,
  DespesaParcelaResumo,
  ImpostoItem,
  getFormaPagamentoNome,
  getTipoDocumentoNome,
} from '../types';
import { fetchDespesaDetalhe, fetchImpostos, fetchRetencoesVinculadas } from '../lib/superlogica';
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
      return 'Extraordinária';
    case 'sindico':
      return 'Síndico / Isenção';
    default:
      return 'Avulsa / Pontual';
  }
};

const cleanIdNum = (val?: string) => String(val || '').replace(/^[pd]_/, '').trim();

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

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  // Busca detalhamento completo da despesa (consumo, retenções RV2, tributação EFD-Reinf), lista de impostos e retenções vinculadas
  useEffect(() => {
    let active = true;
    if (!accessToken) return;

    setLoadingDetalhe(true);
    const idDesp = despesa.idDespesa || despesa.id;

    Promise.all([
      fetchDespesaDetalhe(accessToken, despesa.idCondominio, idDesp, despesa.idParcela),
      fetchImpostos(accessToken),
      !despesa.idOrigemRetencao
        ? fetchRetencoesVinculadas(
            accessToken,
            despesa.idCondominio,
            idDesp,
            despesa.dataDespesa,
            despesa.vencimento
          ).catch(() => ({ retencoes: [] as DespesaItem[] }))
        : Promise.resolve({ retencoes: [] as DespesaItem[] }),
    ])
      .then(([detRes, impRes, retRes]) => {
        if (!active) return;
        if (detRes.despesa) {
          setDetalhe(detRes.despesa);
        }
        if (impRes.impostos && impRes.impostos.length > 0) {
          setImpostosList(impRes.impostos);
        }
        if (retRes.retencoes && retRes.retencoes.length > 0) {
          setRetencoesApi(retRes.retencoes);
        }
      })
      .catch(() => {
        // fallback silencioso aos dados da listagem
      })
      .finally(() => {
        if (active) setLoadingDetalhe(false);
      });

    return () => {
      active = false;
    };
  }, [accessToken, despesa.idCondominio, despesa.idDespesa, despesa.id, despesa.idParcela]);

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

  const valorOriginal = item.valorOriginal ?? item.valor ?? 0;
  const valorDesconto = item.valorDesconto ?? 0;
  const valorJuros = item.valorJuros ?? 0;
  const valorMulta = item.valorMulta ?? 0;
  const hasEncargos = valorDesconto > 0 || valorJuros > 0 || valorMulta > 0;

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
    item.consumoMatricula ||
    item.diasConsumo ||
    item.totalConsumo ||
    item.codigoInstalacao ||
    item.unidadeConsumo
  );

  const hasTributosValores =
    (item.valorTributo ?? 0) > 0 ||
    (item.valorTributoMulta ?? 0) > 0 ||
    (item.valorTributoEncargos ?? 0) > 0 ||
    (item.valorOutrasEntidades ?? 0) > 0;

  // Resolve descrições legíveis da tabela EFD-Reinf caso venha só o código
  const classifTribLabel = useMemo(() => {
    if (item.classificacaoTributaria) return item.classificacaoTributaria;
    if (!item.idClassificacaoTributaria) return undefined;
    const opt = CLASSIFICACOES_TRIBUTARIAS.find((o) => o.codigo === item.idClassificacaoTributaria);
    return opt ? opt.labelCompleto : item.idClassificacaoTributaria;
  }, [item.classificacaoTributaria, item.idClassificacaoTributaria]);

  const servicoPrestadoLabel = useMemo(() => {
    if (item.servicoPrestado) return item.servicoPrestado;
    if (!item.idServicoPrestado) return undefined;
    const opt = SERVICOS_PRESTADOS.find((o) => o.codigo === item.idServicoPrestado);
    return opt ? opt.labelCompleto : item.idServicoPrestado;
  }, [item.servicoPrestado, item.idServicoPrestado]);

  const naturezaRendimentoLabel = useMemo(() => {
    if (item.naturezaRendimento) return item.naturezaRendimento;
    if (!item.idNaturezaRendimento) return undefined;
    const opt = NATUREZAS_RENDIMENTO.find((o) => o.codigo === item.idNaturezaRendimento);
    return opt ? opt.labelCompleto : item.idNaturezaRendimento;
  }, [item.naturezaRendimento, item.idNaturezaRendimento]);

  const hasInfoFiscal =
    hasTributosValores ||
    !!item.codigoReceita ||
    !!item.periodoTributo ||
    !!item.numeroRefTributo ||
    !!classifTribLabel ||
    !!servicoPrestadoLabel ||
    !!naturezaRendimentoLabel ||
    !!item.competenciaReinf;

  const apropriacoes = item.apropriacoes && item.apropriacoes.length > 0
    ? item.apropriacoes
    : [
        {
          contaContabil: item.contaContabil,
          descricaoConta: item.descricaoConta,
          complemento: item.complemento,
          valor: valorOriginal,
          especial: false,
          grupoSaldo: item.grupoSaldo,
        },
      ];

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

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-150"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white w-full max-w-2xl rounded-2xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-4 bg-slate-50">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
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
              {item.numParcela && (
                <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-violet-100 text-violet-800 border border-violet-200">
                  {item.numParcela.toLowerCase().startsWith('parcela') ? item.numParcela : `Parcela ${item.numParcela}`}
                </span>
              )}
              {loadingDetalhe && (
                <span className="inline-flex items-center gap-1 text-[11px] text-blue-600 font-medium">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  Carregando detalhes...
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span>ID Despesa: <strong className="text-slate-700 font-mono">{item.idDespesa || item.id}</strong></span>
              {item.idParcela && item.idParcela !== item.idDespesa && (
                <>
                  <span>•</span>
                  <span>ID Parcela: <strong className="text-slate-700 font-mono">{item.idParcela}</strong></span>
                </>
              )}
              <span>•</span>
              <span className="inline-flex items-center gap-1">
                <Building2 className="w-3 h-3 text-slate-400" />
                {condominioNome ? `${condominioNome} (#${item.idCondominio})` : `Condomínio #${item.idCondominio}`}
              </span>
            </p>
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

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-5 flex-1">
          {/* 1. Resumo Financeiro & Encargos */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-200/80 bg-white flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 uppercase tracking-wide">
                <Receipt className="w-3.5 h-3.5 text-blue-600" />
                <span>
                  {isParcelada
                    ? `Resumo Financeiro da Parcela${item.numParcela ? ` (${item.numParcela})` : ''}`
                    : 'Resumo Financeiro e Encargos'}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {valorTotalParcelas && valorTotalParcelas > 0 && totalParcelasCount && (
                  <span className="text-[11px] font-semibold text-violet-700 bg-violet-50 border border-violet-200 px-2 py-0.5 rounded-md font-mono">
                    Total ({totalParcelasCount}x): {formatCurrency(valorTotalParcelas)}
                  </span>
                )}
                {hasEncargos && (
                  <span className="text-[11px] font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded-md">
                    Possui encargos / descontos
                  </span>
                )}
              </div>
            </div>

            <div className="p-4 grid grid-cols-2 sm:grid-cols-5 gap-3">
              <div className="bg-white rounded-lg p-2.5 border border-slate-200/80">
                <div className="text-[10px] font-semibold uppercase text-slate-400">Valor Original</div>
                <div className="text-sm font-bold font-mono text-slate-800 mt-0.5">
                  {formatCurrency(valorOriginal)}
                </div>
              </div>

              <div className={`rounded-lg p-2.5 border ${valorDesconto > 0 ? 'bg-emerald-50/70 border-emerald-200' : 'bg-white border-slate-200/80'}`}>
                <div className={`text-[10px] font-semibold uppercase ${valorDesconto > 0 ? 'text-emerald-700' : 'text-slate-400'}`}>
                  Desconto (-)
                </div>
                <div className={`text-sm font-bold font-mono mt-0.5 ${valorDesconto > 0 ? 'text-emerald-700' : 'text-slate-400'}`}>
                  {valorDesconto > 0 ? `- ${formatCurrency(valorDesconto)}` : formatCurrency(0)}
                </div>
              </div>

              <div className={`rounded-lg p-2.5 border ${valorJuros > 0 ? 'bg-amber-50/70 border-amber-200' : 'bg-white border-slate-200/80'}`}>
                <div className={`text-[10px] font-semibold uppercase ${valorJuros > 0 ? 'text-amber-700' : 'text-slate-400'}`}>
                  Juros (+)
                </div>
                <div className={`text-sm font-bold font-mono mt-0.5 ${valorJuros > 0 ? 'text-amber-700' : 'text-slate-400'}`}>
                  {valorJuros > 0 ? `+ ${formatCurrency(valorJuros)}` : formatCurrency(0)}
                </div>
              </div>

              <div className={`rounded-lg p-2.5 border ${valorMulta > 0 ? 'bg-rose-50/70 border-rose-200' : 'bg-white border-slate-200/80'}`}>
                <div className={`text-[10px] font-semibold uppercase ${valorMulta > 0 ? 'text-rose-700' : 'text-slate-400'}`}>
                  Multa (+)
                </div>
                <div className={`text-sm font-bold font-mono mt-0.5 ${valorMulta > 0 ? 'text-rose-700' : 'text-slate-400'}`}>
                  {valorMulta > 0 ? `+ ${formatCurrency(valorMulta)}` : formatCurrency(0)}
                </div>
              </div>

              <div className="col-span-2 sm:col-span-1 bg-slate-900 text-white rounded-lg p-2.5 border border-slate-900">
                <div className="text-[10px] font-semibold uppercase text-slate-300">Valor Líquido</div>
                <div className="text-sm font-bold font-mono mt-0.5">
                  {formatCurrency(item.valor)}
                </div>
              </div>
            </div>

            {hasTributosValores && (
              <div className="px-4 pb-3 flex flex-wrap gap-3 text-[11px] text-slate-600 border-t border-slate-200/60 pt-2.5 mx-4">
                {(item.valorTributo ?? 0) > 0 && (
                  <span>Principal Tributo: <strong className="font-mono text-slate-800">{formatCurrency(item.valorTributo)}</strong></span>
                )}
                {(item.valorTributoMulta ?? 0) > 0 && (
                  <span>Multa Tributo: <strong className="font-mono text-rose-700">{formatCurrency(item.valorTributoMulta)}</strong></span>
                )}
                {(item.valorTributoEncargos ?? 0) > 0 && (
                  <span>Encargos / Juros Tributo: <strong className="font-mono text-amber-700">{formatCurrency(item.valorTributoEncargos)}</strong></span>
                )}
                {(item.valorOutrasEntidades ?? 0) > 0 && (
                  <span>Outras Entidades: <strong className="font-mono text-slate-800">{formatCurrency(item.valorOutrasEntidades)}</strong></span>
                )}
              </div>
            )}

            {item.liquidada && (
              <div className="px-4 py-2 bg-emerald-50 border-t border-emerald-200/80 flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-800">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                  Liquidada em <strong>{formatDate(item.dataLiquidacao)}</strong>
                </span>
                {item.dataPrevisaoCredito && (
                  <span className="text-[11px] text-emerald-700">
                    Previsão de Crédito: <strong>{formatDate(item.dataPrevisaoCredito)}</strong>
                  </span>
                )}
              </div>
            )}
          </div>

          {/* 2. Fornecedor & Pagamento */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-xl border border-slate-200 p-4 space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 uppercase tracking-wide">
                <Tag className="w-3.5 h-3.5 text-slate-500" />
                <span>Fornecedor / Favorecido</span>
              </div>
              <div className="space-y-1.5 text-xs">
                <div>
                  <div className="text-[11px] text-slate-400">Nome / Razão Social</div>
                  <div className="font-semibold text-slate-900 text-sm">{item.fornecedor}</div>
                </div>
                {item.cpfCnpjFornecedor && (
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <span className="text-slate-400">CPF/CNPJ: </span>
                      <span className="font-mono font-medium text-slate-700">{item.cpfCnpjFornecedor}</span>
                    </div>
                    {item.idContato && (
                      <span className="text-[10px] text-slate-400 font-mono">Contato #{item.idContato}</span>
                    )}
                  </div>
                )}
                {item.nomeRecebedor && item.nomeRecebedor.toLowerCase() !== item.fornecedor.toLowerCase() && (
                  <div>
                    <div className="text-[11px] text-slate-400">Recebedor</div>
                    <div className="font-medium text-slate-800">{item.nomeRecebedor}</div>
                  </div>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 p-4 space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 uppercase tracking-wide">
                <CreditCard className="w-3.5 h-3.5 text-slate-500" />
                <span>Pagamento e Banco</span>
              </div>
              <div className="space-y-1.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-400">Forma de Pagamento:</span>
                  <span className="font-semibold text-slate-800">{formaPagDisplay}</span>
                </div>
                <div className="flex items-start justify-between gap-2">
                  <span className="text-slate-400 shrink-0">Conta Bancária:</span>
                  <span className="font-medium text-slate-800 text-right inline-flex items-center gap-1">
                    <Landmark className="w-3 h-3 text-slate-400 shrink-0" />
                    {contaBancariaLabel || 'Não informada'}
                  </span>
                </div>
                {item.idCheque && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-400">Cheque:</span>
                    <span className="font-mono font-medium text-slate-800">#{item.idCheque}</span>
                  </div>
                )}
                {item.idBordero && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-400">Borderô / Lote:</span>
                    <span className="font-mono font-medium text-slate-800">#{item.idBordero}</span>
                  </div>
                )}
                {item.codigoAutenticacao && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-400">Autenticação:</span>
                    <span className="font-mono text-[11px] font-medium text-slate-800 truncate max-w-[180px]" title={item.codigoAutenticacao}>
                      {item.codigoAutenticacao}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Código de Barras / PIX */}
          {(item.codigoBarras || item.chavePix) && (
            <div className="rounded-xl border border-slate-200 p-4 space-y-2.5 bg-slate-50/50">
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
                  <div className="font-mono text-xs bg-white border border-slate-200 rounded-lg px-3 py-2 text-slate-800 break-all select-all">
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
                  <div className="font-mono text-xs bg-white border border-slate-200 rounded-lg px-3 py-2 text-slate-800 break-all select-all">
                    {item.chavePix}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 3. Documento & Datas */}
          <div className="rounded-xl border border-slate-200 p-4 space-y-3">
            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 uppercase tracking-wide">
              <FileText className="w-3.5 h-3.5 text-slate-500" />
              <span>Documento, Datas e Classificação</span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
              <div>
                <div className="text-[11px] text-slate-400">Vencimento</div>
                <div className="font-semibold text-slate-900 mt-0.5 inline-flex items-center gap-1">
                  <Calendar className="w-3 h-3 text-slate-400" />
                  {formatDate(item.vencimento)}
                </div>
              </div>

              <div>
                <div className="text-[11px] text-slate-400">Data da Despesa (Emissão)</div>
                <div className="font-semibold text-slate-800 mt-0.5">
                  {formatDate(item.dataDespesa)}
                </div>
              </div>

              <div>
                <div className="text-[11px] text-slate-400">Data de Cadastro / Geração</div>
                <div className="font-medium text-slate-700 mt-0.5">
                  {formatDate(item.dataGeracao)}
                </div>
              </div>

              <div>
                <div className="text-[11px] text-slate-400">Tipo de Documento</div>
                <div className="font-medium text-slate-800 mt-0.5">
                  {tipoDocDisplay || '—'}
                </div>
              </div>

              <div>
                <div className="text-[11px] text-slate-400">Nº Documento / NF</div>
                <div className="font-mono font-medium text-slate-800 mt-0.5">
                  {item.numeroDocumento || '—'}
                  {item.serieNota ? ` (Série ${item.serieNota})` : ''}
                </div>
              </div>

              <div>
                <div className="text-[11px] text-slate-400">Recorrência / Tipo</div>
                <div className="font-medium text-slate-800 mt-0.5">
                  {getRecorrenciaLabel(item.recorrente)}
                </div>
              </div>

              <div>
                <div className="text-[11px] text-slate-400">Grupo de Saldo</div>
                <div className="font-medium text-slate-800 mt-0.5">
                  {item.grupoSaldo || 'Ordinário'}
                </div>
              </div>
            </div>
          </div>

          {/* 4. Apropriação Contábil */}
          <div className="rounded-xl border border-slate-200 overflow-hidden">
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
                    className={`px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs ${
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
                        className={`font-mono font-bold text-xs ${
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
                        <div className="text-[10px] text-slate-400 font-mono">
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

          {/* 4.5. Parcelas (somente para despesas parceladas) */}
          {(parcelasList.length > 1 || (isParcelada && loadingDetalhe)) && (
            <div className="rounded-xl border border-slate-200 overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 uppercase tracking-wide">
                  <Calendar className="w-3.5 h-3.5 text-violet-600" />
                  <span>
                    Parcelas{parcelasList.length > 0 ? ` (${parcelasList.length})` : ''}
                  </span>
                </div>
                {parcelasList.length > 1 ? (
                  <span className="text-[11px] font-semibold bg-violet-50 text-violet-700 border border-violet-200 px-2 py-0.5 rounded-md">
                    {parcelasPagasCount} de {parcelasList.length} {parcelasPagasCount === 1 ? 'liquidada' : 'liquidadas'}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-[11px] text-blue-600 font-medium">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    Carregando parcelas...
                  </span>
                )}
              </div>

              {parcelasList.length > 1 ? (
                <>
                  <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 bg-white">
                    <div className="grid grid-cols-12 gap-2 px-4 py-2 bg-slate-50/70 text-[10px] font-semibold uppercase tracking-wide text-slate-500 sticky top-0 z-10 border-b border-slate-100">
                      <div className="col-span-3">Parcela</div>
                      <div className="col-span-3">Vencimento</div>
                      <div className="col-span-2 text-right">Valor</div>
                      <div className="col-span-2">Forma</div>
                      <div className="col-span-2 text-right">Status</div>
                    </div>

                    {parcelasList.map((parc, pIdx) => {
                      const parcIdClean = cleanIdNum(parc.idParcela);
                      const isCurrentParc =
                        (!!currentParcelaIdClean && parcIdClean === currentParcelaIdClean) ||
                        (!currentParcelaIdClean && parc.vencimento === item.vencimento && Math.abs(parc.valor - item.valor) < 0.01);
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
                            <span className={`font-semibold ${isCurrentParc ? 'text-violet-900' : 'text-slate-700'}`}>
                              {parc.numParcela || `${pIdx + 1} de ${parcelasList.length}`}
                            </span>
                            {isCurrentParc && (
                              <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-violet-600 text-white shrink-0">
                                Atual
                              </span>
                            )}
                          </div>

                          <div className="col-span-3 font-mono text-slate-700">
                            {formatDate(parc.vencimento)}
                          </div>

                          <div className="col-span-2 text-right font-mono font-bold text-slate-900">
                            {formatCurrency(parc.valorOriginal ?? parc.valor)}
                          </div>

                          <div className="col-span-2 text-[11px] text-slate-500 truncate" title={parc.formaPagamentoNome}>
                            {parc.formaPagamentoNome || '—'}
                          </div>

                          <div className="col-span-2 text-right">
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
                      <span className="font-mono font-bold text-slate-900">
                        {formatCurrency(valorTotalParcelas)}
                      </span>
                    </div>
                  )}
                </>
              ) : (
                <div className="px-4 py-4 text-xs text-slate-400 italic bg-white">
                  Consultando todas as parcelas na Superlógica...
                </div>
              )}
            </div>
          )}

          {/* 5. Retenções de Impostos */}
          <div className="rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 uppercase tracking-wide">
                <ShieldCheck className="w-3.5 h-3.5 text-indigo-600" />
                <span>Retenções de Impostos</span>
              </div>
              {hasRetencoesData ? (
                <span className="text-[10px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 px-2 py-0.5 rounded-md">
                  {item.idOrigemRetencao
                    ? `Retenção (${resolveImpostoNome(item.idImpostoRetencao)})`
                    : totalRetidoEstimado > 0
                      ? `Total retido: ${formatCurrency(totalRetidoEstimado)}`
                      : 'Vinculado'}
                </span>
              ) : (
                <span className="text-[10px] text-slate-400">Sem retenções</span>
              )}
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

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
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
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    {item.valorTotalNf !== undefined && item.valorTotalNf > 0 && (
                      <div className="bg-slate-50 rounded-lg p-2.5 border border-slate-200">
                        <div className="text-[10px] uppercase font-semibold text-slate-400">Valor Total da NF</div>
                        <div className="text-sm font-bold font-mono text-slate-900 mt-0.5">
                          {formatCurrency(item.valorTotalNf)}
                        </div>
                      </div>
                    )}
                    {totalRetidoEstimado > 0 && (
                      <div className="bg-indigo-50/60 rounded-lg p-2.5 border border-indigo-200">
                        <div className="text-[10px] uppercase font-semibold text-indigo-700">Total Impostos Retidos</div>
                        <div className="text-sm font-bold font-mono text-indigo-800 mt-0.5">
                          {formatCurrency(totalRetidoEstimado)}
                        </div>
                      </div>
                    )}
                    {item.valorTotalNf !== undefined && item.valorTotalNf > 0 && (
                      <div className="bg-slate-50 rounded-lg p-2.5 border border-slate-200">
                        <div className="text-[10px] uppercase font-semibold text-slate-400">Líquido ao Fornecedor</div>
                        <div className="text-sm font-bold font-mono text-slate-900 mt-0.5">
                          {formatCurrency(item.valor)}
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
                          <div className="font-mono font-bold text-indigo-700 text-xs">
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

          {/* 6. Consumo (Água, Energia, Gás / Medição) */}
          <div className="rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 uppercase tracking-wide">
                <Droplets className="w-3.5 h-3.5 text-cyan-600" />
                <span>Consumo (Água, Energia, Gás)</span>
              </div>
              {hasConsumoData ? (
                <span className="text-[10px] font-semibold bg-cyan-50 text-cyan-700 border border-cyan-200 px-2 py-0.5 rounded-md">
                  Preenchido
                </span>
              ) : (
                <span className="text-[10px] text-slate-400">Não informado</span>
              )}
            </div>

            <div className="p-4 bg-white">
              {hasConsumoData ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                  <div>
                    <div className="text-[11px] text-slate-400">Consumo Matrícula</div>
                    <div className="font-mono font-semibold text-slate-900 mt-0.5">
                      {item.consumoMatricula || '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-400">Unidade de Consumo</div>
                    <div className="font-semibold text-slate-800 mt-0.5">
                      {item.unidadeConsumo || '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-400">Dias de Consumo</div>
                    <div className="font-mono font-medium text-slate-800 mt-0.5">
                      {item.diasConsumo ? `${item.diasConsumo} dias` : '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-400">Total de Consumo</div>
                    <div className="font-mono font-bold text-cyan-800 mt-0.5">
                      {item.totalConsumo
                        ? `${item.totalConsumo}${item.unidadeConsumo ? ` ${item.unidadeConsumo}` : ''}`
                        : '—'}
                    </div>
                  </div>
                  <div className="col-span-2 sm:col-span-2">
                    <div className="text-[11px] text-slate-400">Código da Instalação</div>
                    <div className="font-mono font-medium text-slate-800 mt-0.5">
                      {item.codigoInstalacao || '—'}
                    </div>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-slate-400 italic">
                  {loadingDetalhe
                    ? 'Consultando dados de consumo na Superlógica...'
                    : 'Sem dados de consumo (matrícula, unidade, dias, total ou código de instalação) registrados neste lançamento.'}
                </p>
              )}
            </div>
          </div>

          {/* 7. Tributação (EFD-Reinf) & Informações Fiscais */}
          {hasInfoFiscal && (
            <div className="rounded-xl border border-slate-200 p-4 space-y-2.5">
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
                {item.competenciaReinf && (
                  <div>
                    <div className="text-[11px] text-slate-400">Competência EFD-Reinf</div>
                    <div className="font-medium text-slate-800 mt-0.5">{formatDate(item.competenciaReinf)}</div>
                  </div>
                )}
                {item.codigoReceita && (
                  <div>
                    <div className="text-[11px] text-slate-400">Código da Receita</div>
                    <div className="font-mono font-semibold text-slate-800 mt-0.5">{item.codigoReceita}</div>
                  </div>
                )}
                {item.periodoTributo && (
                  <div>
                    <div className="text-[11px] text-slate-400">Período de Apuração</div>
                    <div className="font-medium text-slate-800 mt-0.5">{formatDate(item.periodoTributo)}</div>
                  </div>
                )}
                {item.numeroRefTributo && (
                  <div>
                    <div className="text-[11px] text-slate-400">Nº Referência</div>
                    <div className="font-mono font-medium text-slate-800 mt-0.5">{item.numeroRefTributo}</div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 8. Observações, Pendências e Anexos */}
          {(item.observacoes ||
            item.observacoesInternas ||
            item.anotacao ||
            (item.documentosPendentes && item.documentosPendentes.length > 0) ||
            (item.arquivos && item.arquivos.length > 0) ||
            item.mensagemRetorno) && (
            <div className="rounded-xl border border-slate-200 p-4 space-y-3">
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

        {/* Footer */}
        <div className="px-6 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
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
  );
};
