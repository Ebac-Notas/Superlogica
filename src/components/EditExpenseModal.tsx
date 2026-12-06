import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  DespesaItem,
  DespesaParcelaResumo,
  DespesaRetencaoItem,
  ContaAnalitica,
  ContaBancariaItem,
  ImpostoItem,
  FORMAS_PAGAMENTO,
  TIPOS_DOCUMENTO,
  TipoRecorrencia,
  FavorecidoItem,
  getFormaPagamentoNome,
  GRUPOS_SALDO,
  resolveGrupoSaldo,
} from '../types';
import {
  updateDespesa,
  normalizeSuperlogicaDateToIso,
  fetchFavorecidos,
  fetchAllFavorecidosCatalog,
  getCachedFavorecidosCatalog,
  fetchContasBancarias,
  fetchDespesaDetalhe,
  fetchRetencoesVinculadas,
  fetchImpostos,
} from '../lib/superlogica';
import {
  CLASSIFICACOES_TRIBUTARIAS,
  SERVICOS_PRESTADOS,
  NATUREZAS_RENDIMENTO,
  NATUREZA_RENDIMENTO_PCC_PADRAO,
  calcularVencimentoRetencao,
  isImpostoPcc,
  isImpostoInss,
} from '../lib/tributacaoData';
import {
  getCondominioClosingDateIso,
  getDespesaClosedPeriodBlockReason,
  checkDateAgainstClosingPeriod,
  isInstallmentExpense,
  isDateInClosedPeriod,
  getNextOpenDateIso,
} from '../lib/closingDateGuard';
import {
  cleanParcelaNumericId,
  sortParcelasChronologically,
  computeValorLiquidoNotaAlvo,
} from '../lib/parcelasManager';
import { ParcelasManagerSection } from './ParcelasManagerSection';
import {
  X,
  Save,
  AlertCircle,
  Loader2,
  Lock,
  ChevronDown,
  Receipt,
  Calendar,
  CreditCard,
  FileText,
  Layers,
  MessageSquare,
  CheckCircle2,
  Clock,
  AlertTriangle,
  Droplets,
  ShieldCheck,
  Percent,
  Plus,
  Trash2,
  Link2,
} from 'lucide-react';
import { AccountCombobox } from './AccountCombobox';
import { ComplementoInput } from './ComplementoInput';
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
} from '../lib/complementoHistoryService';

interface EditExpenseModalProps {
  despesa: DespesaItem;
  contas: ContaAnalitica[];
  condominioNome?: string;
  todasDespesas?: DespesaItem[];
  accessToken: string;
  redirectedFromRetencao?: DespesaItem | null;
  allowStandaloneRetentionEdit?: boolean;
  onClose: () => void;
  onSuccess: (updated: DespesaItem) => void;
  onParcelasMutated?: () => void;
  onSwitchDespesa?: (
    target: DespesaItem,
    opts?: { fromRetencao?: DespesaItem | null; standaloneRetention?: boolean }
  ) => void;
}

interface RetencaoDraftRow {
  id: string;
  imposto: string;
  vencimento: string;
  valor: string;
  reter: boolean;
  complemento: string;
  existingIdDespesa?: string;
  liquidada?: boolean;
  fornecedor?: string;
}

const parseMoneyInput = (val: string): number => {
  const normalized = (val || '').trim().replace(/\s/g, '').replace(',', '.');
  const num = parseFloat(normalized);
  return Number.isFinite(num) ? num : 0;
};

const roundMoney = (val: number) => Math.round((val + Number.EPSILON) * 100) / 100;

const formatCurrency = (val: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(
    Number.isFinite(val) ? val : 0
  );

const formatDateBR = (dateStr?: string) => {
  if (!dateStr) return '—';
  const cleaned = dateStr.trim();
  if (!cleaned || cleaned === '0000-00-00') return '—';
  if (cleaned.includes('-')) {
    const parts = cleaned.split('T')[0].split('-');
    if (parts.length === 3) return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }
  return cleaned;
};

const cleanIdNum = (val?: string) => String(val || '').replace(/^[pd]_/, '').trim();

const DEFAULT_IMPOSTOS: ImpostoItem[] = [
  { id: '2', nome: '1. ISS' },
  { id: '3', nome: '2. PIS/COFINS/CSLL' },
  { id: '1', nome: '3. INSS' },
  { id: '5', nome: '4. IRRF' },
];

export const EditExpenseModal: React.FC<EditExpenseModalProps> = ({
  despesa,
  contas,
  condominioNome,
  todasDespesas = [],
  accessToken,
  redirectedFromRetencao = null,
  allowStandaloneRetentionEdit = false,
  onClose,
  onSuccess,
  onParcelasMutated,
  onSwitchDespesa,
}) => {
  const initialOriginal = despesa.valorOriginal ?? despesa.valor ?? 0;
  const initialDataDespesa = normalizeSuperlogicaDateToIso(despesa.dataDespesa || despesa.vencimento);
  const initialVencimento = normalizeSuperlogicaDateToIso(despesa.vencimento);
  const initialNumeroDocumento = (despesa.numeroDocumento || '').trim();
  const retencoesSectionRef = useRef<HTMLDivElement>(null);
  const highlightedRetencaoId = redirectedFromRetencao
    ? cleanIdNum(redirectedFromRetencao.idDespesa || redirectedFromRetencao.id)
    : '';

  // Identificação & Fornecedor
  const [fornecedor, setFornecedor] = useState(despesa.fornecedor || '');
  const [idContato, setIdContato] = useState(despesa.idContato || '');
  const initialFornecedorRef = useRef<string>(despesa.fornecedor || '');
  const initialIdContatoRef = useRef<string>(despesa.idContato || '');
  const [nomeRecebedor, setNomeRecebedor] = useState(despesa.nomeRecebedor || '');

  // Plano de Contas & Histórico
  const [contaContabil, setContaContabil] = useState(despesa.contaContabil || '');
  const [complemento, setComplemento] = useState(despesa.complemento || '');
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

  useEffect(() => {
    ingestDespesasIntoComplementoIndex([despesa, ...(todasDespesas || [])], knownCategoryNames);
  }, [despesa, todasDespesas, knownCategoryNames]);

  useEffect(() => {
    if (!accessToken) return;
    ensureComplementoHistoryLoaded(accessToken, despesa.idCondominio, knownCategoryNames).catch(
      () => {}
    );
  }, [accessToken, despesa.idCondominio, knownCategoryNames]);

  const editAccountSuggestions = useMemo(() => {
    void complementoIndexVersion;
    const rawDesp = (despesa.raw || {}) as Record<string, any>;
    const cpfCnpj = String(
      despesa.cpfCnpjFornecedor ||
        rawDesp.st_cpf_con ||
        rawDesp.ST_CPF_CON ||
        rawDesp.st_cnpj_con ||
        rawDesp.ST_CNPJ_CON ||
        rawDesp.st_cpfcnpjrecebedor_con ||
        rawDesp.st_cnpj_fav ||
        ''
    ).trim();
    if (!fornecedor.trim() && !idContato.trim() && !cpfCnpj) return [];
    return getAccountSuggestionsForSupplier({
      idCondominio: despesa.idCondominio,
      idContato: idContato.trim() || undefined,
      cpfCnpj: cpfCnpj || undefined,
      fornecedor: fornecedor.trim() || undefined,
      limit: 8,
    });
  }, [fornecedor, idContato, despesa, complementoIndexVersion]);

  const isEditAccountSuggestionsLoading = useMemo(() => {
    void complementoIndexVersion;
    return (
      Boolean(fornecedor.trim() || idContato.trim()) &&
      isComplementoHistoryLoading(despesa.idCondominio)
    );
  }, [fornecedor, idContato, despesa.idCondominio, complementoIndexVersion]);

  const editComplementoSuggestions = useMemo(() => {
    void complementoIndexVersion;
    if (!contaContabil.trim()) return [];
    return getComplementoSuggestionsForAccount({
      contaContabil,
      idCondominio: despesa.idCondominio,
      limit: 50,
    });
  }, [contaContabil, despesa.idCondominio, complementoIndexVersion]);

  const isEditComplementoLoading = useMemo(() => {
    void complementoIndexVersion;
    return Boolean(contaContabil.trim()) && isComplementoHistoryLoading(despesa.idCondominio);
  }, [contaContabil, despesa.idCondominio, complementoIndexVersion]);
  const [isLiquidada, setIsLiquidada] = useState<boolean>(
    Boolean(despesa.liquidada || (despesa.dataLiquidacao && despesa.dataLiquidacao !== '0000-00-00'))
  );
  const initialGrupoSaldoId = useMemo(() => {
    const firstNormalAp = (despesa.apropriacoes || []).find((a) => !a.especial);
    return resolveGrupoSaldo(
      despesa.idGrupoSaldo ||
        despesa.grupoSaldo ||
        firstNormalAp?.idGrupoSaldo ||
        firstNormalAp?.grupoSaldo
    ).id;
  }, [despesa]);
  const [idGrupoSaldo, setIdGrupoSaldo] = useState<string>(initialGrupoSaldoId);
  const initialGrupoSaldoRef = useRef<string>(initialGrupoSaldoId);
  const grupoSaldoTouchedRef = useRef<boolean>(false);

  // Valores & Encargos
  const [valorOriginalStr, setValorOriginalStr] = useState(initialOriginal.toFixed(2));
  const [valorDescontoStr, setValorDescontoStr] = useState((despesa.valorDesconto ?? 0).toFixed(2));
  const [valorJurosStr, setValorJurosStr] = useState((despesa.valorJuros ?? 0).toFixed(2));
  const [valorMultaStr, setValorMultaStr] = useState((despesa.valorMulta ?? 0).toFixed(2));
  const initialValoresRef = useRef({
    valor: despesa.valor ?? initialOriginal,
    valorOriginal: initialOriginal,
    valorDesconto: despesa.valorDesconto ?? 0,
    valorJuros: despesa.valorJuros ?? 0,
    valorMulta: despesa.valorMulta ?? 0,
  });

  // Datas & Documento
  const [vencimento, setVencimento] = useState(normalizeSuperlogicaDateToIso(despesa.vencimento));
  const [dataDespesa, setDataDespesa] = useState(
    normalizeSuperlogicaDateToIso(despesa.dataDespesa || despesa.vencimento)
  );
  const [tipoDocumento, setTipoDocumento] = useState(despesa.tipoDocumento || '');
  const [numeroDocumento, setNumeroDocumento] = useState(despesa.numeroDocumento || '');
  const [serieNota, setSerieNota] = useState(despesa.serieNota || '');

  // Pagamento, Banco & Recorrência
  const [formaPagamento, setFormaPagamento] = useState(despesa.formaPagamento || '0');
  const [idContaBancaria, setIdContaBancaria] = useState(despesa.idContaBancaria || '');
  const initialContaBancariaRef = useRef<string>(despesa.idContaBancaria || '');
  const initialDescricaoContaBancariaRef = useRef<string | undefined>(despesa.descricaoContaBancaria);
  const [tipoRecorrencia, setTipoRecorrencia] = useState<TipoRecorrencia>(
    despesa.recorrente === 'avulsa' ? 'extraordinaria' : (despesa.recorrente || 'extraordinaria')
  );
  const recorrenciaTouchedRef = useRef<boolean>(false);
  const [codigoBarras, setCodigoBarras] = useState(despesa.codigoBarras || '');

  // Consumo (Água, Energia, Gás)
  const [consumoMatricula, setConsumoMatricula] = useState(despesa.consumoMatricula || '');
  const [unidadeConsumo, setUnidadeConsumo] = useState(despesa.unidadeConsumo || '');
  const [diasConsumo, setDiasConsumo] = useState(despesa.diasConsumo || '');
  const [totalConsumo, setTotalConsumo] = useState(despesa.totalConsumo || '');
  const [codigoInstalacao, setCodigoInstalacao] = useState(despesa.codigoInstalacao || '');

  // Retenções de Impostos & Tributação (EFD-Reinf)
  const [reterImposto, setReterImposto] = useState<boolean>(despesa.reterImposto ?? false);
  const [valorTotalNfStr, setValorTotalNfStr] = useState(
    despesa.valorTotalNf ? despesa.valorTotalNf.toFixed(2) : ''
  );
  const [retencoesDraft, setRetencoesDraft] = useState<RetencaoDraftRow[]>([]);
  const [retencoesCarregadasIniciais, setRetencoesCarregadasIniciais] = useState<RetencaoDraftRow[]>([]);
  const [retencoesDirty, setRetencoesDirty] = useState<boolean>(false);
  const [idOrigemRetencao, setIdOrigemRetencao] = useState(despesa.idOrigemRetencao || '');
  const [idImpostoRetencao, setIdImpostoRetencao] = useState(despesa.idImpostoRetencao || '');
  const [switchingToParent, setSwitchingToParent] = useState(false);

  const [classificacaoTributaria, setClassificacaoTributaria] = useState(
    despesa.idClassificacaoTributaria || ''
  );
  const [servicoPrestado, setServicoPrestado] = useState(despesa.idServicoPrestado || '');
  const [naturezaRendimento, setNaturezaRendimento] = useState(despesa.idNaturezaRendimento || '');

  // Observações
  const [observacoes, setObservacoes] = useState(despesa.observacoes || '');
  const [observacoesInternas, setObservacoesInternas] = useState(despesa.observacoesInternas || '');

  const [contasBancarias, setContasBancarias] = useState<ContaBancariaItem[]>([]);
  const [impostosList, setImpostosList] = useState<ImpostoItem[]>(DEFAULT_IMPOSTOS);
  const [parcelasSerie, setParcelasSerie] = useState<DespesaParcelaResumo[]>(() => {
    if (despesa.parcelas && despesa.parcelas.length > 0) {
      return sortParcelasChronologically(despesa.parcelas);
    }
    return [
      {
        idParcela: despesa.idParcela || despesa.id,
        numParcela: despesa.numParcela || '1/1',
        vencimento: normalizeSuperlogicaDateToIso(despesa.vencimento),
        valor: despesa.valor ?? initialOriginal,
        valorOriginal: initialOriginal,
        valorDesconto: despesa.valorDesconto,
        valorJuros: despesa.valorJuros,
        valorMulta: despesa.valorMulta,
        liquidada: Boolean(despesa.liquidada),
        dataLiquidacao: despesa.dataLiquidacao,
        formaPagamento: despesa.formaPagamento,
        idContaBancaria: despesa.idContaBancaria,
        codigoBarras: despesa.codigoBarras,
      },
    ];
  });
  const [valorLiquidoNotaBaseline, setValorLiquidoNotaBaseline] = useState<number>(() =>
    computeValorLiquidoNotaAlvo(despesa, despesa.parcelas || [], 0)
  );
  const notaBaselineLockedRef = useRef<boolean>(false);
  const [loadingDetalhe, setLoadingDetalhe] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Favorecido Autocomplete States
  const [favorecidos, setFavorecidos] = useState<FavorecidoItem[]>(() => getCachedFavorecidosCatalog());
  const [isFavorecidoDropdownOpen, setIsFavorecidoDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, saving]);

  const carregarFavorecidos = async (query?: string, force = false) => {
    try {
      const trimmed = (query || '').trim();
      if (!trimmed) {
        const catalog = await fetchAllFavorecidosCatalog(accessToken, {
          forceRefresh: force,
          onBatch: (batch) => setFavorecidos(batch),
        });
        setFavorecidos(catalog);
        return;
      }
      const res = await fetchFavorecidos(accessToken, despesa.idCondominio, {
        search: trimmed,
        forceRefresh: force,
      });
      if (res.favorecidos && res.favorecidos.length > 0) {
        setFavorecidos((prev) => {
          const map = new Map<string, FavorecidoItem>();
          getCachedFavorecidosCatalog().forEach((f) => map.set(f.id, f));
          prev.forEach((f) => map.set(f.id, f));
          res.favorecidos.forEach((f) => map.set(f.id, f));
          return Array.from(map.values()).sort((a, b) => a.nome.localeCompare(b.nome));
        });
      }
    } catch {
      // ignore
    }
  };

  // Carrega favorecidos, contas bancárias, impostos, detalhamento completo e retenções vinculadas (inclusive de meses seguintes)
  useEffect(() => {
    let active = true;
    carregarFavorecidos();

    setLoadingDetalhe(true);
    const idDesp = despesa.idDespesa || despesa.id;
    const isChildRetention = !!despesa.idOrigemRetencao;

    Promise.all([
      fetchContasBancarias(accessToken, despesa.idCondominio).catch(() => ({ contasBancarias: [] })),
      fetchImpostos(accessToken).catch(() => ({ impostos: [] })),
      fetchDespesaDetalhe(accessToken, despesa.idCondominio, idDesp, despesa.idParcela).catch(() => ({
        despesa: undefined,
        parcelas: undefined,
      })),
      !isChildRetention
        ? fetchRetencoesVinculadas(
            accessToken,
            despesa.idCondominio,
            idDesp,
            initialDataDespesa,
            initialVencimento
          ).catch(() => ({ retencoes: [] }))
        : Promise.resolve({ retencoes: [] as DespesaItem[] }),
    ])
      .then(([cbRes, impRes, detRes, retVincRes]) => {
        if (!active) return;
        if (cbRes.contasBancarias) {
          setContasBancarias(cbRes.contasBancarias);
        }
        if (impRes.impostos && impRes.impostos.length > 0) {
          setImpostosList(impRes.impostos);
        }
        if (detRes.parcelas && detRes.parcelas.length > 0) {
          const sortedInit = sortParcelasChronologically(detRes.parcelas);
          setParcelasSerie(sortedInit);
          if (!notaBaselineLockedRef.current) {
            const retidosApi = (retVincRes.retencoes || [])
              .filter((r) => (r.reterImposto !== undefined ? r.reterImposto : true))
              .reduce((acc, r) => acc + Math.max(0, Number(r.valorRetido || r.valorOriginal || r.valor || 0)), 0);
            setValorLiquidoNotaBaseline(
              computeValorLiquidoNotaAlvo(detRes.despesa || despesa, sortedInit, retidosApi)
            );
            notaBaselineLockedRef.current = true;
          }
        }
        if (detRes.despesa) {
          const det = detRes.despesa;
          // Fallback: se a listagem não trazia idOrigemRetencao mas o detalhe revelou que esta despesa é uma retenção,
          // redireciona automaticamente para a Nota Fiscal de origem (a menos que o usuário tenha optado por editar somente o imposto).
          const detectedOrigin = cleanIdNum(det.idOrigemRetencao);
          const selfIdClean = cleanIdNum(idDesp);
          if (detectedOrigin && detectedOrigin !== selfIdClean && onSwitchDespesa && !allowStandaloneRetentionEdit) {
            const localParent = todasDespesas.find(
              (d) => cleanIdNum(d.idDespesa || d.id) === detectedOrigin
            );
            if (localParent) {
              onSwitchDespesa(localParent, { fromRetencao: { ...despesa, ...det } });
              return;
            }
            fetchDespesaDetalhe(accessToken, despesa.idCondominio, detectedOrigin)
              .then((parentRes) => {
                if (active && parentRes.despesa) {
                  onSwitchDespesa(parentRes.despesa, { fromRetencao: { ...despesa, ...det } });
                }
              })
              .catch(() => {
                // mantém na própria retenção
              });
          }

          if (det.consumoMatricula) setConsumoMatricula(det.consumoMatricula);
          if (det.unidadeConsumo) setUnidadeConsumo(det.unidadeConsumo);
          if (det.diasConsumo) setDiasConsumo(det.diasConsumo);
          if (det.totalConsumo) setTotalConsumo(det.totalConsumo);
          if (det.codigoInstalacao) setCodigoInstalacao(det.codigoInstalacao);

          if (det.reterImposto !== undefined) setReterImposto(det.reterImposto);
          if (det.valorTotalNf && det.valorTotalNf > 0) setValorTotalNfStr(det.valorTotalNf.toFixed(2));
          if (det.idOrigemRetencao) setIdOrigemRetencao(det.idOrigemRetencao);
          if (det.idImpostoRetencao) setIdImpostoRetencao(det.idImpostoRetencao);

          if (det.idClassificacaoTributaria) setClassificacaoTributaria(det.idClassificacaoTributaria);
          if (det.idServicoPrestado) setServicoPrestado(det.idServicoPrestado);
          if (det.idNaturezaRendimento) setNaturezaRendimento(det.idNaturezaRendimento);

          if (det.observacoes && !observacoes) setObservacoes(det.observacoes);
          if (det.observacoesInternas && !observacoesInternas) setObservacoesInternas(det.observacoesInternas);
          if (det.recorrente && !recorrenciaTouchedRef.current) {
            setTipoRecorrencia(det.recorrente === 'avulsa' ? 'extraordinaria' : det.recorrente);
          }
          const detLiquidada = Boolean(
            det.liquidada || (det.dataLiquidacao && det.dataLiquidacao !== '0000-00-00')
          );
          if (detLiquidada) {
            setIsLiquidada(true);
            setIsFavorecidoDropdownOpen(false);
            if (det.fornecedor) {
              initialFornecedorRef.current = det.fornecedor;
              setFornecedor(det.fornecedor);
            }
            if (det.idContato) {
              initialIdContatoRef.current = det.idContato;
              setIdContato(det.idContato);
            }
            if (det.idContaBancaria) {
              initialContaBancariaRef.current = det.idContaBancaria;
              initialDescricaoContaBancariaRef.current = det.descricaoContaBancaria;
              setIdContaBancaria(det.idContaBancaria);
            }
            const detOrig = det.valorOriginal ?? det.valor;
            if (typeof detOrig === 'number' && detOrig > 0) {
              initialValoresRef.current = {
                valor: det.valor ?? detOrig,
                valorOriginal: detOrig,
                valorDesconto: det.valorDesconto ?? 0,
                valorJuros: det.valorJuros ?? 0,
                valorMulta: det.valorMulta ?? 0,
              };
              setValorOriginalStr(detOrig.toFixed(2));
              setValorDescontoStr((det.valorDesconto ?? 0).toFixed(2));
              setValorJurosStr((det.valorJuros ?? 0).toFixed(2));
              setValorMultaStr((det.valorMulta ?? 0).toFixed(2));
            }
          }
          const detNormalAp = (det.apropriacoes || []).find((a) => !a.especial);
          const rawGs =
            det.idGrupoSaldo ||
            det.grupoSaldo ||
            detNormalAp?.idGrupoSaldo ||
            detNormalAp?.grupoSaldo;
          if (rawGs) {
            const serverGsId = resolveGrupoSaldo(rawGs).id;
            initialGrupoSaldoRef.current = serverGsId;
            if (detLiquidada || isLiquidada || !grupoSaldoTouchedRef.current) {
              setIdGrupoSaldo(serverGsId);
              grupoSaldoTouchedRef.current = false;
            }
          }
        }

        // Mescla retenções vinculadas já carregadas na listagem com as encontradas via API (ex.: vencimento no mês seguinte)
        if (!isChildRetention && !detRes.despesa?.idOrigemRetencao) {
          const originClean = cleanIdNum(idDesp);
          const mergedMap = new Map<string, DespesaItem>();
          for (const d of todasDespesas) {
            const dOrig = cleanIdNum(d.idOrigemRetencao);
            const dId = cleanIdNum(d.idDespesa || d.id);
            if (dOrig === originClean && dId && dId !== originClean) {
              mergedMap.set(dId, d);
            }
          }
          for (const d of retVincRes.retencoes || []) {
            const dId = cleanIdNum(d.idDespesa || d.id);
            if (dId && dId !== originClean) {
              const prev = mergedMap.get(dId);
              mergedMap.set(dId, prev ? { ...prev, ...d } : d);
            }
          }

          const linkedRows: RetencaoDraftRow[] = Array.from(mergedMap.values()).map((ret) => {
            const impId = String(ret.idImpostoRetencao || ret.raw?.id_rv2_imposto_des || '2');
            const vencIso = normalizeSuperlogicaDateToIso(ret.vencimento);
            const valNum = Number(ret.valorRetido || ret.valorOriginal || ret.valor || 0);
            return {
              id: `existing_${cleanIdNum(ret.idDespesa || ret.id)}`,
              existingIdDespesa: cleanIdNum(ret.idDespesa || ret.id),
              imposto: impId,
              vencimento: vencIso || initialVencimento,
              valor: valNum > 0 ? valNum.toFixed(2) : '',
              reter: ret.reterImposto !== undefined ? ret.reterImposto : true,
              complemento: ret.complemento || '',
              liquidada: !!ret.liquidada,
              fornecedor: ret.fornecedor,
            };
          });

          setRetencoesCarregadasIniciais(linkedRows);
          setRetencoesDraft((prev) => {
            // Se o usuário já adicionou linhas manualmente durante o carregamento, preserva-as após as vinculadas
            const userAdded = prev.filter((r) => !r.existingIdDespesa);
            return [...linkedRows, ...userAdded];
          });

          if (highlightedRetencaoId) {
            setTimeout(() => {
              retencoesSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }, 120);
          }
        }
      })
      .finally(() => {
        if (active) setLoadingDetalhe(false);
      });

    return () => {
      active = false;
    };
  }, [accessToken, despesa.idCondominio, despesa.idDespesa, despesa.id, despesa.idParcela]);

  useEffect(() => {
    if (!accessToken) return;
    const term = (fornecedor || '').trim();
    const timer = setTimeout(() => {
      carregarFavorecidos(term);
    }, 300);
    return () => clearTimeout(timer);
  }, [fornecedor, accessToken, despesa.idCondominio]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsFavorecidoDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const matchingFavorecidos = useMemo(() => {
    const term = (fornecedor || '').trim();
    if (!term) return favorecidos.slice(0, 15);
    const q = term.toLowerCase();
    const qNum = term.replace(/\D/g, '');
    const filtered = favorecidos.filter(
      (f) =>
        f.nome.toLowerCase().includes(q) ||
        (f.fantasia && f.fantasia.toLowerCase().includes(q)) ||
        (qNum.length > 0 && f.cpfCnpj && f.cpfCnpj.replace(/\D/g, '').includes(qNum)) ||
        (f.chavePix && f.chavePix.toLowerCase().includes(q)) ||
        (qNum.length > 0 && f.chavePix && f.chavePix.replace(/\D/g, '').includes(qNum))
    );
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
    return filtered.slice(0, 15);
  }, [favorecidos, fornecedor]);

  const handleSelectFavorecido = (fav: FavorecidoItem) => {
    setFornecedor(fav.nome);
    if (fav.id) setIdContato(fav.id);
    if (fav.formaPagamentoId) {
      setFormaPagamento(fav.formaPagamentoId);
    } else if (fav.chavePix) {
      setFormaPagamento('12'); // 12 = PIX
    }
    setIsFavorecidoDropdownOpen(false);
  };

  const resolveImpostoNome = (idImp?: string) => {
    if (!idImp) return 'Imposto';
    const found = impostosList.find((i) => String(i.id) === String(idImp));
    return found ? found.nome : `Imposto #${idImp}`;
  };

  const hasLiquidatedRetencao = useMemo(
    () => retencoesCarregadasIniciais.some((r) => r.liquidada),
    [retencoesCarregadasIniciais]
  );

  // Recalcula datas sugeridas das retenções não liquidadas quando o usuário altera emissão ou vencimento da NF
  const handleDataDespesaChange = (nextDate: string) => {
    setDataDespesa(nextDate);
    if (!hasLiquidatedRetencao && retencoesDraft.length > 0) {
      setRetencoesDraft((prev) =>
        prev.map((r) =>
          r.liquidada
            ? r
            : {
                ...r,
                vencimento: calcularVencimentoRetencao(r.imposto, nextDate, vencimento, impostosList),
              }
        )
      );
      setRetencoesDirty(true);
    }
  };

  const handleVencimentoChange = (nextDate: string) => {
    setVencimento(nextDate);
    if (!hasLiquidatedRetencao && retencoesDraft.length > 0) {
      setRetencoesDraft((prev) =>
        prev.map((r) =>
          r.liquidada
            ? r
            : {
                ...r,
                vencimento: calcularVencimentoRetencao(r.imposto, dataDespesa, nextDate, impostosList),
              }
        )
      );
      setRetencoesDirty(true);
    }
  };

  const hasPccRetencao = useMemo(
    () => retencoesDraft.some((r) => isImpostoPcc(r.imposto, impostosList)),
    [retencoesDraft, impostosList]
  );
  const hasInssRetencao = useMemo(
    () => retencoesDraft.some((r) => isImpostoInss(r.imposto, impostosList)),
    [retencoesDraft, impostosList]
  );
  const isNaturezaMissing = (hasPccRetencao || hasInssRetencao) && !naturezaRendimento;
  const isServicoPrestadoMissingForInss = hasInssRetencao && !servicoPrestado;

  const handleAddRetencaoRow = () => {
    const defaultImp = impostosList[0]?.id || '2';
    const suggestedVenc = calcularVencimentoRetencao(
      defaultImp,
      dataDespesa,
      vencimento,
      impostosList
    );
    setRetencoesDraft((prev) => [
      ...prev,
      {
        id: `ret_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        imposto: defaultImp,
        vencimento: suggestedVenc,
        valor: '',
        reter: true,
        complemento: '',
      },
    ]);
    if (isImpostoPcc(defaultImp, impostosList)) {
      setNaturezaRendimento(NATUREZA_RENDIMENTO_PCC_PADRAO);
    }
    setRetencoesDirty(true);
  };

  const handleRemoveRetencaoRow = (rowId: string) => {
    const hadPcc = retencoesDraft.some((r) => isImpostoPcc(r.imposto, impostosList));
    const next = retencoesDraft.filter((r) => r.id !== rowId);
    const stillHasPcc = next.some((r) => isImpostoPcc(r.imposto, impostosList));
    setRetencoesDraft(next);
    if (hadPcc && !stillHasPcc && naturezaRendimento === NATUREZA_RENDIMENTO_PCC_PADRAO) {
      setNaturezaRendimento('');
    }
    setRetencoesDirty(true);
  };

  const handleOpenParentExpense = async () => {
    if (!idOrigemRetencao || !onSwitchDespesa) return;
    const targetId = cleanIdNum(idOrigemRetencao);
    const localParent = todasDespesas.find(
      (d) => cleanIdNum(d.idDespesa || d.id) === targetId
    );
    if (localParent) {
      onSwitchDespesa(localParent, { fromRetencao: despesa });
      return;
    }
    setSwitchingToParent(true);
    try {
      const detRes = await fetchDespesaDetalhe(accessToken, despesa.idCondominio, targetId);
      if (detRes.despesa) {
        onSwitchDespesa(detRes.despesa, { fromRetencao: despesa });
      } else {
        setError(`Não foi possível localizar a despesa de origem #${targetId}.`);
      }
    } finally {
      setSwitchingToParent(false);
    }
  };

  const totalRetencoesAtuais = useMemo(
    () => retencoesDraft.reduce((acc, r) => acc + Math.max(0, parseMoneyInput(r.valor)), 0),
    [retencoesDraft]
  );

  const somaRetidasIniciais = useMemo(
    () =>
      roundMoney(
        retencoesCarregadasIniciais
          .filter((r) => r.reter)
          .reduce((acc, r) => acc + Math.max(0, parseMoneyInput(r.valor)), 0)
      ),
    [retencoesCarregadasIniciais]
  );

  const somaRetidasAtuais = useMemo(
    () =>
      roundMoney(
        retencoesDraft
          .filter((r) => r.reter)
          .reduce((acc, r) => acc + Math.max(0, parseMoneyInput(r.valor)), 0)
      ),
    [retencoesDraft]
  );

  // Accounts filtered strictly starting with '2'
  const expenseAccounts = (contas || []).filter((c) => c && c.codigo && c.codigo.startsWith('2'));

  // Cálculo em tempo real do Valor Líquido com encargos
  const principalNum = Math.max(0, parseMoneyInput(valorOriginalStr));
  const descontoNum = Math.max(0, parseMoneyInput(valorDescontoStr));
  const jurosNum = Math.max(0, parseMoneyInput(valorJurosStr));
  const multaNum = Math.max(0, parseMoneyInput(valorMultaStr));
  const valorLiquidoCalculado = roundMoney(Math.max(0, principalNum - descontoNum + jurosNum + multaNum));

  const normalApropriacoes = useMemo(
    () => (despesa.apropriacoes || []).filter((a) => !a.especial && a.contaContabil),
    [despesa.apropriacoes]
  );

  const hasTributosValores =
    (despesa.valorTributo ?? 0) > 0 ||
    (despesa.valorTributoMulta ?? 0) > 0 ||
    (despesa.valorTributoEncargos ?? 0) > 0 ||
    (despesa.valorOutrasEntidades ?? 0) > 0;

  const todayMs = new Date().setHours(0, 0, 0, 0);
  const vencMs = despesa.vencimento ? new Date(`${despesa.vencimento.split('T')[0]}T00:00:00`).getTime() : NaN;
  const isOverdue = !despesa.liquidada && Number.isFinite(vencMs) && vencMs < todayMs;

  const closingDateIso = useMemo(
    () => getCondominioClosingDateIso(despesa.idCondominio),
    [despesa.idCondominio]
  );

  const isMultiParcelSeries = useMemo(
    () => parcelasSerie.length > 1 || isInstallmentExpense(despesa),
    [parcelasSerie.length, despesa]
  );

  // Quando a emissão original (DT_DESPESA_DES) pertence a um mês fechado mas esta parcela está aberta em mês aberto,
  // bloqueia apenas a edição da data de emissão e libera a edição da parcela + gestão das parcelas em aberto.
  const isParcelEmissionLockedByClosing = useMemo(() => {
    if (!closingDateIso || isLiquidada || !isMultiParcelSeries) return false;
    const emissionClosed = isDateInClosedPeriod(initialDataDespesa, closingDateIso);
    const vencOpen = Boolean(vencimento) && !isDateInClosedPeriod(vencimento, closingDateIso);
    return emissionClosed && vencOpen;
  }, [closingDateIso, isLiquidada, isMultiParcelSeries, initialDataDespesa, vencimento]);

  const closedPeriodEditBlock = useMemo(() => {
    if (!closingDateIso) return null;
    const existingBlock = getDespesaClosedPeriodBlockReason(despesa, closingDateIso, 'editar', {
      scope: isMultiParcelSeries ? 'parcela' : 'despesa',
    });
    if (existingBlock) return existingBlock;
    const vencBlock = checkDateAgainstClosingPeriod(vencimento, closingDateIso, 'a data de vencimento');
    if (vencBlock) return vencBlock;
    if (!isParcelEmissionLockedByClosing) {
      const despBlock = checkDateAgainstClosingPeriod(dataDespesa, closingDateIso, 'a data da despesa');
      if (despBlock) return despBlock;
    }
    return null;
  }, [closingDateIso, despesa, isMultiParcelSeries, isParcelEmissionLockedByClosing, vencimento, dataDespesa]);

  const handleParcelasSectionUpdated = (
    refreshedDespesa: DespesaItem | undefined,
    refreshedParcelas: DespesaParcelaResumo[]
  ) => {
    const sorted = sortParcelasChronologically(refreshedParcelas);
    if (sorted.length > 0) {
      setParcelasSerie(sorted);
      const currId = cleanParcelaNumericId(despesa.idParcela);
      const matchingCurr =
        sorted.find((p) => cleanParcelaNumericId(p.idParcela) === currId) || sorted[0];
      if (matchingCurr && !matchingCurr.liquidada) {
        const nextVal = Number(matchingCurr.valorOriginal ?? matchingCurr.valor ?? 0);
        if (nextVal > 0) setValorOriginalStr(nextVal.toFixed(2));
        const nextVenc = normalizeSuperlogicaDateToIso(matchingCurr.vencimento);
        if (nextVenc) setVencimento(nextVenc);
        if (matchingCurr.formaPagamento) setFormaPagamento(String(matchingCurr.formaPagamento));
        if (matchingCurr.idContaBancaria) setIdContaBancaria(String(matchingCurr.idContaBancaria));
        if (matchingCurr.codigoBarras !== undefined) {
          setCodigoBarras(matchingCurr.codigoBarras || '');
        }
      }
    }
    if (refreshedDespesa?.parcelas && refreshedDespesa.parcelas.length > 0 && sorted.length === 0) {
      setParcelasSerie(sortParcelasChronologically(refreshedDespesa.parcelas));
    }
    onParcelasMutated?.();
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (closedPeriodEditBlock) {
      setError(closedPeriodEditBlock);
      return;
    }
    if (isNaN(principalNum) || principalNum <= 0) {
      setError('Informe um valor principal válido maior que zero.');
      return;
    }
    if (valorLiquidoCalculado <= 0) {
      setError('O valor líquido final (após desconto e encargos) deve ser maior que zero.');
      return;
    }
    if (!vencimento) {
      setError('Informe a data de vencimento.');
      return;
    }

    setSaving(true);
    setError(null);

    const contaObj = expenseAccounts.find((c) => c.codigo === contaContabil);
    const descConta = contaObj?.nome || despesa.descricaoConta;

    let flRec: string | number = 0;
    if (tipoRecorrencia === 'recorrente_fixa') flRec = 1;
    else if (tipoRecorrencia === 'recorrente_variavel') flRec = 2;
    else if (tipoRecorrencia === 'sindico') flRec = 3;
    else flRec = 0; // Extraordinária / Avulsa (Não recorrente)

    const normalizedRecorrencia: TipoRecorrencia =
      tipoRecorrencia === 'avulsa' ? 'extraordinaria' : tipoRecorrencia;

    const formaObj = (FORMAS_PAGAMENTO || []).find((f) => f.id === formaPagamento);
    const tipoDocObj = (TIPOS_DOCUMENTO || []).find((t) => t.id === tipoDocumento);
    const contaBancoObj = contasBancarias.find((cb) => cb.id === idContaBancaria);

    const effectiveGrupoSaldoId = isLiquidada ? initialGrupoSaldoRef.current : idGrupoSaldo;
    const resolvedGs = resolveGrupoSaldo(effectiveGrupoSaldoId);

    const effectiveFornecedor = isLiquidada ? initialFornecedorRef.current : (fornecedor || '').trim();
    const effectiveIdContato = isLiquidada
      ? initialIdContatoRef.current || despesa.idContato
      : idContato || despesa.idContato;
    const effectiveIdContaBancaria = isLiquidada
      ? initialContaBancariaRef.current
      : idContaBancaria;
    const effectiveDescricaoContaBancaria = isLiquidada
      ? initialDescricaoContaBancariaRef.current || despesa.descricaoContaBancaria
      : contaBancoObj?.descricao || despesa.descricaoContaBancaria;

    const effectiveValorOriginal = isLiquidada ? initialValoresRef.current.valorOriginal : principalNum;
    const effectiveValorDesconto = isLiquidada ? initialValoresRef.current.valorDesconto : (descontoNum > 0 ? descontoNum : 0);
    const effectiveValorJuros = isLiquidada ? initialValoresRef.current.valorJuros : (jurosNum > 0 ? jurosNum : 0);
    const effectiveValorMulta = isLiquidada ? initialValoresRef.current.valorMulta : (multaNum > 0 ? multaNum : 0);
    const effectiveValorLiquido = isLiquidada ? initialValoresRef.current.valor : valorLiquidoCalculado;

    // Se houver múltiplas apropriações normais e o valor principal foi alterado (apenas pendentes), ajusta proporcionalmente
    let updatedApropriacoes = despesa.apropriacoes;
    if (!isLiquidada && normalApropriacoes.length > 1 && initialOriginal > 0 && Math.abs(principalNum - initialOriginal) > 0.005) {
      const factor = principalNum / initialOriginal;
      updatedApropriacoes = (despesa.apropriacoes || []).map((ap) =>
        ap.especial ? ap : { ...ap, valor: roundMoney(ap.valor * factor) }
      );
    }
    if (!isLiquidada && grupoSaldoTouchedRef.current && updatedApropriacoes && updatedApropriacoes.length > 0) {
      updatedApropriacoes = updatedApropriacoes.map((ap) =>
        ap.especial
          ? ap
          : {
              ...ap,
              idGrupoSaldo: resolvedGs.id,
              grupoSaldo: resolvedGs.nome,
            }
      );
    }

    const retencoesAtuaisValidas: DespesaRetencaoItem[] = retencoesDraft
      .filter((r) => r.imposto && parseMoneyInput(r.valor) > 0)
      .map((r) => ({
        imposto: r.imposto,
        nomeImposto: resolveImpostoNome(r.imposto),
        valor: roundMoney(parseMoneyInput(r.valor)),
        vencimento: r.vencimento || vencimento,
        reter: r.reter,
        complemento: r.complemento.trim() || undefined,
      }));

    // Detecta se houve alteração nas retenções (edição, adição ou remoção) OU alteração na NF que impacta os impostos vinculados
    const hasExistingLinked = retencoesCarregadasIniciais.length > 0;
    const nfMetadataChanged =
      (numeroDocumento || '').trim() !== initialNumeroDocumento ||
      dataDespesa !== initialDataDespesa ||
      vencimento !== initialVencimento;

    const shouldSyncRetencoes =
      !idOrigemRetencao &&
      !hasLiquidatedRetencao &&
      (retencoesDirty ||
        (hasExistingLinked && nfMetadataChanged) ||
        (!hasExistingLinked && retencoesAtuaisValidas.length > 0));

    const totalNfNum = parseMoneyInput(valorTotalNfStr);
    const resolvedTotalNf =
      totalNfNum > 0
        ? totalNfNum
        : shouldSyncRetencoes && retencoesAtuaisValidas.length > 0
          ? roundMoney(principalNum + somaRetidasIniciais)
          : undefined;
    const hasConsumoEdited = !!(
      consumoMatricula.trim() ||
      diasConsumo.trim() ||
      totalConsumo.trim() ||
      codigoInstalacao.trim() ||
      unidadeConsumo
    );

    const updatedItem: DespesaItem = {
      ...despesa,
      fornecedor: effectiveFornecedor,
      idContato: effectiveIdContato,
      nomeRecebedor: (nomeRecebedor || '').trim() || undefined,
      contaContabil,
      descricaoConta: descConta,
      complemento: (complemento || '').trim(),
      idGrupoSaldo: resolvedGs.id,
      grupoSaldo: resolvedGs.nome,
      valor: effectiveValorLiquido,
      valorOriginal: effectiveValorOriginal,
      valorDesconto: effectiveValorDesconto,
      valorJuros: effectiveValorJuros,
      valorMulta: effectiveValorMulta,
      vencimento,
      dataDespesa: dataDespesa || vencimento,
      formaPagamento,
      formaPagamentoNome: formaObj?.nome.replace(/^\d+\s*-\s*/, '') || getFormaPagamentoNome(formaPagamento),
      recorrente: normalizedRecorrencia,
      flRecorrente: flRec,
      tipoDocumento: tipoDocumento || undefined,
      tipoDocumentoNome: tipoDocObj?.nome || despesa.tipoDocumentoNome,
      numeroDocumento: (numeroDocumento || '').trim(),
      serieNota: (serieNota || '').trim() || undefined,
      idContaBancaria: effectiveIdContaBancaria || undefined,
      descricaoContaBancaria: effectiveDescricaoContaBancaria,
      codigoBarras: (codigoBarras || '').trim() || undefined,
      observacoes: (observacoes || '').trim() || undefined,
      observacoesInternas: (observacoesInternas || '').trim() || undefined,
      // Consumo
      consumoMatricula: consumoMatricula.trim(),
      unidadeConsumo: hasConsumoEdited ? (unidadeConsumo || 'M³') : '',
      diasConsumo: diasConsumo.trim(),
      totalConsumo: totalConsumo.trim(),
      codigoInstalacao: codigoInstalacao.trim(),
      // Retenções & Tributação
      reterImposto,
      valorTotalNf: resolvedTotalNf,
      // undefined => preserva existentes; [] => remove vinculadas; [...] => sincroniza/atualiza vinculadas na Superlógica
      retencoes: shouldSyncRetencoes ? retencoesAtuaisValidas : undefined,
      idClassificacaoTributaria: classificacaoTributaria,
      idServicoPrestado: servicoPrestado,
      idNaturezaRendimento: naturezaRendimento,
      apropriacoes: updatedApropriacoes,
    };

    const res = await updateDespesa(accessToken, updatedItem, {
      syncRecorrencia: recorrenciaTouchedRef.current,
    });
    setSaving(false);

    if (res.success) {
      if (contaContabil.trim()) {
        const contaObj = (contas || []).find((c) => c.codigo === contaContabil.trim());
        if (complemento.trim()) {
          recordComplementoUsage(
            [
              {
                idCondominio: despesa.idCondominio,
                contaContabil: contaContabil.trim(),
                descricaoConta: contaObj?.nome || despesa.descricaoConta,
                complemento: complemento.trim(),
                date: vencimento || dataDespesa,
              },
            ],
            knownCategoryNames
          );
        }
        recordSupplierAccountUsage([
          {
            idCondominio: despesa.idCondominio,
            idContato: idContato.trim() || undefined,
            cpfCnpj: despesa.cpfCnpjFornecedor || undefined,
            fornecedor: fornecedor.trim() || despesa.fornecedor,
            contaContabil: contaContabil.trim(),
            date: vencimento || dataDespesa,
          },
        ]);
      }
      onSuccess(updatedItem);
      onClose();
    } else {
      setError(res.error || 'Erro ao atualizar a despesa na Superlógica.');
    }
  };

  const hasCurrentBankInList =
    !idContaBancaria || contasBancarias.some((cb) => cb.id === idContaBancaria);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-150">
      <div className="bg-white w-full max-w-3xl rounded-2xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[90vh]">
        {/* Modal Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-4 bg-slate-50">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-bold text-slate-900">Editar Despesa</h3>
              {despesa.liquidada ? (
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
              {loadingDetalhe && (
                <span className="inline-flex items-center gap-1 text-[11px] text-blue-600 font-medium">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  Carregando consumo e retenções...
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-1">
              ID Despesa: <strong className="text-slate-700 font-mono">{despesa.idDespesa || despesa.id}</strong>
              {despesa.idParcela && despesa.idParcela !== despesa.idDespesa && (
                <> • Parcela: <strong className="text-slate-700 font-mono">{despesa.idParcela}</strong></>
              )}
              {' • '}
              {condominioNome ? `${condominioNome} (#${despesa.idCondominio})` : `Condomínio #${despesa.idCondominio}`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-200/50 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Form */}
        <form onSubmit={handleSave} className="flex flex-col flex-1 min-h-0">
          <div className="p-6 overflow-y-auto space-y-5 flex-1">
            {closedPeriodEditBlock && (
              <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl flex items-start gap-2.5 text-xs text-amber-950">
                <Lock className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div className="leading-snug">
                  <strong className="font-semibold">Período contábil fechado:</strong>{' '}
                  {closedPeriodEditBlock}
                </div>
              </div>
            )}
            {redirectedFromRetencao && (
              <div className="p-3 bg-indigo-50 border border-indigo-200 rounded-xl flex flex-wrap items-center justify-between gap-2 text-xs text-indigo-950">
                <div className="flex items-start gap-2 min-w-0">
                  <Link2 className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
                  <div className="leading-snug">
                    <span>
                      Redirecionado da retenção{' '}
                      <strong className="font-mono">#{highlightedRetencaoId}</strong>
                      {redirectedFromRetencao.fornecedor ? ` (${redirectedFromRetencao.fornecedor})` : ''}.
                      Você está editando a <strong>Nota Fiscal de origem</strong> para manter a nota e o imposto sincronizados.
                    </span>
                  </div>
                </div>
                {onSwitchDespesa && (
                  <button
                    type="button"
                    onClick={() =>
                      onSwitchDespesa(redirectedFromRetencao, {
                        fromRetencao: null,
                        standaloneRetention: true,
                      })
                    }
                    className="text-[11px] font-semibold text-indigo-700 hover:text-indigo-900 underline underline-offset-2 shrink-0 cursor-pointer"
                  >
                    Editar somente o imposto #{highlightedRetencaoId}
                  </button>
                )}
              </div>
            )}

            {error && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-xl flex items-center gap-2 text-xs text-red-700">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {/* 1. Fornecedor & Recebedor */}
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div ref={dropdownRef} className="relative sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Fornecedor / Favorecido
                  </label>
                  <div className="relative">
                    <input
                      type="text"
                      value={isLiquidada ? initialFornecedorRef.current : fornecedor}
                      disabled={isLiquidada}
                      onChange={(e) => {
                        if (isLiquidada) return;
                        setFornecedor(e.target.value);
                        setIsFavorecidoDropdownOpen(true);
                      }}
                      onFocus={() => {
                        if (!isLiquidada) setIsFavorecidoDropdownOpen(true);
                      }}
                      required
                      autoComplete="off"
                      placeholder="Ex: Companhia de Energia..."
                      className={`w-full px-3 py-2 text-sm border rounded-xl focus:outline-none pr-9 ${
                        isLiquidada
                          ? 'border-slate-200 bg-slate-100 text-slate-500 cursor-not-allowed'
                          : 'border-slate-200 focus:ring-2 focus:ring-blue-600'
                      }`}
                    />
                    <div className="absolute inset-y-0 right-0 flex items-center pr-3 pointer-events-none text-slate-400">
                      <ChevronDown className="w-4 h-4" />
                    </div>
                  </div>

                  {!isLiquidada && isFavorecidoDropdownOpen && matchingFavorecidos.length > 0 && (
                    <div className="absolute z-20 w-full mt-1 bg-white border border-slate-200 rounded-xl shadow-xl max-h-56 overflow-y-auto">
                      <ul className="py-1">
                        {matchingFavorecidos.map((fav) => (
                          <li key={fav.id}>
                            <button
                              type="button"
                              onClick={() => handleSelectFavorecido(fav)}
                              className="w-full text-left px-4 py-2 hover:bg-slate-50 focus:bg-slate-50 focus:outline-none transition-colors cursor-pointer"
                            >
                              <div className="flex flex-col">
                                <span className="text-sm font-medium text-slate-900">
                                  {fav.nome}
                                </span>
                                <span className="text-[10px] text-slate-500 line-clamp-1">
                                  {fav.cpfCnpj ? `Doc: ${fav.cpfCnpj}` : 'Sem documento'}
                                  {fav.formaPagamentoId && ` • Pagamento: ${getFormaPagamentoNome(fav.formaPagamentoId)}`}
                                  {fav.chavePix && ` • PIX`}
                                </span>
                              </div>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Recebedor (Opcional)
                  </label>
                  <input
                    type="text"
                    value={nomeRecebedor}
                    onChange={(e) => setNomeRecebedor(e.target.value)}
                    placeholder="Se diferente do fornecedor"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </div>
              {despesa.cpfCnpjFornecedor && (
                <div className="text-[11px] text-slate-500">
                  CPF/CNPJ cadastrado: <span className="font-mono font-medium text-slate-700">{despesa.cpfCnpjFornecedor}</span>
                </div>
              )}
            </div>

            {/* 2. Valores e Encargos */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 uppercase tracking-wide">
                  <Receipt className="w-3.5 h-3.5 text-blue-600" />
                  <span>Valores e Encargos</span>
                </div>
                <span className="text-[11px] text-slate-500">
                  Grupo:{' '}
                  <strong className="text-slate-700">
                    {resolveGrupoSaldo(isLiquidada ? initialGrupoSaldoRef.current : idGrupoSaldo).label}
                  </strong>
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Valor Principal (R$)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={valorOriginalStr}
                    disabled={isLiquidada}
                    onChange={(e) => {
                      if (!isLiquidada) setValorOriginalStr(e.target.value);
                    }}
                    required
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600 font-mono disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-emerald-700 mb-1">
                    Desconto (-) (R$)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={valorDescontoStr}
                    disabled={isLiquidada}
                    onChange={(e) => {
                      if (!isLiquidada) setValorDescontoStr(e.target.value);
                    }}
                    placeholder="0.00"
                    className="w-full px-3 py-2 text-sm bg-white border border-emerald-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600 font-mono text-emerald-800 disabled:bg-slate-100 disabled:text-slate-500 disabled:border-slate-200 disabled:cursor-not-allowed"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-amber-700 mb-1">
                    Juros (+) (R$)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={valorJurosStr}
                    disabled={isLiquidada}
                    onChange={(e) => {
                      if (!isLiquidada) setValorJurosStr(e.target.value);
                    }}
                    placeholder="0.00"
                    className="w-full px-3 py-2 text-sm bg-white border border-amber-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-600 font-mono text-amber-800 disabled:bg-slate-100 disabled:text-slate-500 disabled:border-slate-200 disabled:cursor-not-allowed"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-rose-700 mb-1">
                    Multa (+) (R$)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={valorMultaStr}
                    disabled={isLiquidada}
                    onChange={(e) => {
                      if (!isLiquidada) setValorMultaStr(e.target.value);
                    }}
                    placeholder="0.00"
                    className="w-full px-3 py-2 text-sm bg-white border border-rose-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-rose-600 font-mono text-rose-800 disabled:bg-slate-100 disabled:text-slate-500 disabled:border-slate-200 disabled:cursor-not-allowed"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-900 text-white rounded-xl px-3.5 py-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-300 font-mono">
                  <span>{formatCurrency(principalNum)}</span>
                  {descontoNum > 0 && <span className="text-emerald-400">− {formatCurrency(descontoNum)}</span>}
                  {jurosNum > 0 && <span className="text-amber-300">+ {formatCurrency(jurosNum)}</span>}
                  {multaNum > 0 && <span className="text-rose-300">+ {formatCurrency(multaNum)}</span>}
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] uppercase tracking-wide text-slate-300 font-semibold">
                    Valor Líquido Final:
                  </span>
                  <span className="text-sm font-bold font-mono">
                    {formatCurrency(valorLiquidoCalculado)}
                  </span>
                </div>
              </div>

              {hasTributosValores && (
                <div className="flex flex-wrap gap-3 text-[11px] text-slate-600 pt-1">
                  {(despesa.valorTributo ?? 0) > 0 && (
                    <span>Principal Tributo: <strong className="font-mono text-slate-800">{formatCurrency(despesa.valorTributo!)}</strong></span>
                  )}
                  {(despesa.valorTributoMulta ?? 0) > 0 && (
                    <span>Multa Tributo: <strong className="font-mono text-rose-700">{formatCurrency(despesa.valorTributoMulta!)}</strong></span>
                  )}
                  {(despesa.valorTributoEncargos ?? 0) > 0 && (
                    <span>Encargos Tributo: <strong className="font-mono text-amber-700">{formatCurrency(despesa.valorTributoEncargos!)}</strong></span>
                  )}
                  {(despesa.valorOutrasEntidades ?? 0) > 0 && (
                    <span>Outras Entidades: <strong className="font-mono text-slate-800">{formatCurrency(despesa.valorOutrasEntidades!)}</strong></span>
                  )}
                </div>
              )}
            </div>

            {/* 2.5 Gestão Orgânica de Parcelas (centralizada no modal de edição) */}
            {!idOrigemRetencao && (
              <ParcelasManagerSection
                despesa={despesa}
                parcelas={parcelasSerie}
                valorLiquidoNotaAlvo={
                  valorLiquidoNotaBaseline > 0
                    ? valorLiquidoNotaBaseline
                    : computeValorLiquidoNotaAlvo(despesa, parcelasSerie, somaRetidasIniciais)
                }
                loadingParcelas={loadingDetalhe}
                closingDateIso={closingDateIso}
                contasBancarias={contasBancarias}
                todasDespesas={todasDespesas}
                hasRetencoes={retencoesDraft.length > 0 || retencoesCarregadasIniciais.length > 0}
                accessToken={accessToken}
                onParcelasUpdated={handleParcelasSectionUpdated}
              />
            )}

            {/* 3. Plano de Contas & Histórico */}
            <div className="space-y-3">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 uppercase tracking-wide">
                <Layers className="w-3.5 h-3.5 text-slate-500" />
                <span>Plano de Contas e Histórico</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                <div className="sm:col-span-8">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Plano de Contas Principal (Despesas Grupo 2)
                  </label>
                  <AccountCombobox
                    accounts={expenseAccounts}
                    value={contaContabil}
                    onChange={setContaContabil}
                    suggestedAccountItems={editAccountSuggestions}
                    suggestionsLoading={isEditAccountSuggestionsLoading}
                  />
                </div>

                <div className="sm:col-span-4">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Grupo de Saldo
                  </label>
                  <div className="relative">
                    <select
                      value={isLiquidada ? initialGrupoSaldoRef.current : idGrupoSaldo}
                      disabled={isLiquidada}
                      onChange={(e) => {
                        if (isLiquidada) return;
                        grupoSaldoTouchedRef.current = true;
                        setIdGrupoSaldo(e.target.value);
                      }}
                      className={`w-full appearance-none pl-3 pr-8 py-2 text-sm font-semibold border rounded-xl focus:outline-none transition-colors ${
                        isLiquidada
                          ? 'border-slate-200 bg-slate-100 text-slate-500 cursor-not-allowed'
                          : idGrupoSaldo === '3'
                            ? 'border-indigo-300 bg-indigo-50/70 text-indigo-800 focus:ring-2 focus:ring-indigo-500 cursor-pointer'
                            : idGrupoSaldo === '2'
                              ? 'border-amber-300 bg-amber-50/70 text-amber-800 focus:ring-2 focus:ring-amber-500 cursor-pointer'
                              : 'border-slate-200 bg-white text-slate-800 focus:ring-2 focus:ring-blue-600 cursor-pointer'
                      }`}
                    >
                      {GRUPOS_SALDO.map((gs) => (
                        <option key={gs.id} value={gs.id}>
                          {gs.label}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="w-4 h-4 text-slate-400 pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
                  </div>
                </div>
              </div>

              {normalApropriacoes.length > 1 && (
                <div className="rounded-xl border border-blue-200 bg-blue-50/50 p-3 space-y-1.5">
                  <div className="text-[11px] font-semibold text-blue-900">
                    Rateio atual ({normalApropriacoes.length} contas apropriadas):
                  </div>
                  <div className="space-y-1">
                    {normalApropriacoes.map((ap, i) => (
                      <div key={ap.id || i} className="flex items-center justify-between text-[11px] text-blue-900/90">
                        <span className="truncate pr-2">
                          <strong className="font-mono">{ap.contaContabil}</strong> • {ap.descricaoConta}
                        </span>
                        <span className="font-mono font-semibold shrink-0">{formatCurrency(ap.valor)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Histórico / Complemento <span className="font-normal text-slate-400">(Opcional)</span>
                </label>
                <ComplementoInput
                  value={complemento}
                  onChange={setComplemento}
                  suggestions={editComplementoSuggestions}
                  loading={isEditComplementoLoading}
                  placeholder="Opcional (ex.: competência ou detalhe adicional)"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>

            {/* 4. Datas & Documento */}
            <div className="space-y-3">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 uppercase tracking-wide">
                <FileText className="w-3.5 h-3.5 text-slate-500" />
                <span>Datas e Documento</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1 flex items-center justify-between gap-1">
                    <span className="inline-flex items-center gap-1">
                      <Calendar className="w-3 h-3 text-slate-400" />
                      Data da Despesa (Emissão)
                    </span>
                    {isParcelEmissionLockedByClosing && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-medium text-amber-700">
                        <Lock className="w-2.5 h-2.5" />
                        Mês fechado (preservada)
                      </span>
                    )}
                  </label>
                  <input
                    type="date"
                    value={dataDespesa}
                    disabled={isParcelEmissionLockedByClosing}
                    onChange={(e) => {
                      if (!isParcelEmissionLockedByClosing) {
                        handleDataDespesaChange(e.target.value);
                      }
                    }}
                    className={`w-full px-3 py-2 text-sm border rounded-xl focus:outline-none ${
                      isParcelEmissionLockedByClosing
                        ? 'border-slate-200 bg-slate-100 text-slate-500 cursor-not-allowed'
                        : 'border-slate-200 focus:ring-2 focus:ring-blue-600'
                    }`}
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1 flex items-center gap-1">
                    <Calendar className="w-3 h-3 text-slate-400" />
                    Data de Vencimento
                  </label>
                  <input
                    type="date"
                    value={vencimento}
                    min={closingDateIso && !isLiquidada ? getNextOpenDateIso(closingDateIso) || undefined : undefined}
                    onChange={(e) => handleVencimentoChange(e.target.value)}
                    required
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Tipo de Documento
                  </label>
                  <select
                    value={tipoDocumento}
                    onChange={(e) => setTipoDocumento(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600 bg-white"
                  >
                    <option value="">Não informado</option>
                    {TIPOS_DOCUMENTO.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.nome}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Nº do Documento / NF
                  </label>
                  <input
                    type="text"
                    value={numeroDocumento}
                    onChange={(e) => setNumeroDocumento(e.target.value)}
                    placeholder="Ex: NF-1293"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Série da Nota
                  </label>
                  <input
                    type="text"
                    value={serieNota}
                    onChange={(e) => setSerieNota(e.target.value)}
                    placeholder="Opcional"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </div>
            </div>

            {/* 5. Pagamento, Conta Bancária & Recorrência */}
            <div className="space-y-3">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 uppercase tracking-wide">
                <CreditCard className="w-3.5 h-3.5 text-slate-500" />
                <span>Pagamento, Banco e Recorrência</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Forma de Pagamento
                  </label>
                  <select
                    value={formaPagamento}
                    onChange={(e) => setFormaPagamento(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600 bg-white"
                  >
                    {FORMAS_PAGAMENTO.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.nome}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Conta Bancária
                  </label>
                  <select
                    value={isLiquidada ? initialContaBancariaRef.current : idContaBancaria}
                    disabled={isLiquidada}
                    onChange={(e) => {
                      if (!isLiquidada) setIdContaBancaria(e.target.value);
                    }}
                    className={`w-full px-3 py-2 text-sm border rounded-xl focus:outline-none ${
                      isLiquidada
                        ? 'border-slate-200 bg-slate-100 text-slate-500 cursor-not-allowed'
                        : 'border-slate-200 focus:ring-2 focus:ring-blue-600 bg-white'
                    }`}
                  >
                    <option value="">Padrão / Não definida</option>
                    {!hasCurrentBankInList && idContaBancaria && (
                      <option value={idContaBancaria}>
                        {despesa.descricaoContaBancaria || `Conta #${idContaBancaria}`}
                      </option>
                    )}
                    {contasBancarias.map((cb) => (
                      <option key={cb.id} value={cb.id}>
                        {cb.descricao || `Conta #${cb.id}`}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Classificação / Recorrência
                  </label>
                  <select
                    value={tipoRecorrencia}
                    onChange={(e) => {
                      recorrenciaTouchedRef.current = true;
                      setTipoRecorrencia(e.target.value as TipoRecorrencia);
                    }}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600 bg-white"
                  >
                    <option value="extraordinaria">Extraordinária / Avulsa (Não recorrente)</option>
                    <option value="recorrente_fixa">Recorrente Fixa (Contratos)</option>
                    <option value="recorrente_variavel">Recorrente Variável (Consumo)</option>
                    <option value="sindico">Recorrente Síndico</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Código de Barras / Linha Digitável (Opcional)
                </label>
                <input
                  type="text"
                  value={codigoBarras}
                  onChange={(e) => setCodigoBarras(e.target.value)}
                  placeholder="Digite ou cole a linha digitável / código de barras"
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>

            {/* 6. Retenções de Impostos */}
            <div ref={retencoesSectionRef} className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 uppercase tracking-wide">
                  <ShieldCheck className="w-3.5 h-3.5 text-indigo-600" />
                  <span>Retenções de Impostos</span>
                </div>
                {retencoesDraft.length > 0 && (
                  <span className="text-[11px] font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded-md">
                    {retencoesDraft.length}{' '}
                    {retencoesDraft.length === 1 ? 'retenção' : 'retenções'}
                  </span>
                )}
              </div>

              {idOrigemRetencao ? (
                <div className="p-3 rounded-lg bg-indigo-50/70 border border-indigo-200 text-xs text-indigo-950 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-semibold">
                      <Link2 className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                      <span>
                        Retenção de {resolveImpostoNome(idImpostoRetencao)} vinculada à Despesa #{cleanIdNum(idOrigemRetencao)}
                      </span>
                    </div>
                    {onSwitchDespesa && (
                      <button
                        type="button"
                        onClick={handleOpenParentExpense}
                        disabled={switchingToParent}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-60"
                      >
                        {switchingToParent ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Link2 className="w-3 h-3" />
                        )}
                        <span>Editar na Nota Fiscal #{cleanIdNum(idOrigemRetencao)}</span>
                      </button>
                    )}
                  </div>
                  <p className="text-[11px] text-indigo-800/90 leading-snug">
                    Para alterar o valor do imposto sincronizando automaticamente o saldo da Nota Fiscal, clique em <strong>Editar na Nota Fiscal #{cleanIdNum(idOrigemRetencao)}</strong>.
                  </p>
                  <label className="inline-flex items-center gap-2 text-xs text-indigo-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={reterImposto}
                      onChange={(e) => setReterImposto(e.target.checked)}
                      className="w-3.5 h-3.5 text-indigo-600 rounded border-indigo-300"
                    />
                    <span>Reter imposto na fonte</span>
                  </label>
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Valor Total da NF (R$) (Opcional)
                      </label>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={valorTotalNfStr}
                        onChange={(e) => setValorTotalNfStr(e.target.value)}
                        placeholder="Ex: 2567.47"
                        className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600 font-mono"
                      />
                    </div>
                    <div className="flex items-end pb-1.5">
                      <p className="text-[11px] text-slate-500 leading-snug">
                        Alterações nos encargos abaixo (imposto, vencimento, valor ou remoção) atualizam automaticamente os lançamentos de imposto vinculados na Superlógica.
                      </p>
                    </div>
                  </div>

                  {hasLiquidatedRetencao && (
                    <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-[11px] text-amber-800 flex items-start gap-2">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                      <span>
                        Esta despesa possui retenção já liquidada na Superlógica. Por segurança, as retenções ficam bloqueadas contra alteração automática pela nota fiscal.
                      </span>
                    </div>
                  )}

                  {retencoesDraft.length > 0 && (
                    <div className="space-y-2">
                      {retencoesDraft.map((row) => {
                        const rowLocked = hasLiquidatedRetencao || !!row.liquidada;
                        const isHighlighted =
                          !!highlightedRetencaoId && row.existingIdDespesa === highlightedRetencaoId;
                        return (
                          <div
                            key={row.id}
                            className={`p-2.5 border rounded-xl space-y-2 transition-all ${
                              isHighlighted
                                ? 'bg-indigo-50/40 border-indigo-400 ring-2 ring-indigo-300/70'
                                : row.existingIdDespesa
                                  ? 'bg-white border-indigo-200'
                                  : 'bg-white border-slate-200'
                            }`}
                          >
                            {row.existingIdDespesa && (
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]">
                                <span className="inline-flex items-center gap-1 font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 rounded">
                                  <Link2 className="w-2.5 h-2.5" />
                                  Lançamento vinculado #{row.existingIdDespesa}
                                  {row.fornecedor ? ` • ${row.fornecedor}` : ''}
                                </span>
                                {row.liquidada ? (
                                  <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded">
                                    <CheckCircle2 className="w-2.5 h-2.5" />
                                    Liquidada
                                  </span>
                                ) : (
                                  <span className="text-slate-400">
                                    Sincroniza ao salvar
                                  </span>
                                )}
                              </div>
                            )}
                            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                              <div className="sm:col-span-4">
                                <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                                  Imposto
                                </label>
                                <select
                                  value={row.imposto}
                                  disabled={rowLocked}
                                  onChange={(e) => {
                                    const newImpId = e.target.value;
                                    const newVenc = calcularVencimentoRetencao(
                                      newImpId,
                                      dataDespesa,
                                      vencimento,
                                      impostosList
                                    );
                                    const hadPcc = retencoesDraft.some((r) =>
                                      isImpostoPcc(r.imposto, impostosList)
                                    );
                                    const nextDraft = retencoesDraft.map((r) =>
                                      r.id === row.id
                                        ? { ...r, imposto: newImpId, vencimento: newVenc }
                                        : r
                                    );
                                    const stillHasPcc = nextDraft.some((r) =>
                                      isImpostoPcc(r.imposto, impostosList)
                                    );
                                    setRetencoesDraft(nextDraft);
                                    if (isImpostoPcc(newImpId, impostosList)) {
                                      setNaturezaRendimento(NATUREZA_RENDIMENTO_PCC_PADRAO);
                                    } else if (
                                      hadPcc &&
                                      !stillHasPcc &&
                                      naturezaRendimento === NATUREZA_RENDIMENTO_PCC_PADRAO
                                    ) {
                                      setNaturezaRendimento('');
                                    }
                                    setRetencoesDirty(true);
                                  }}
                                  className="w-full text-xs border border-slate-200 rounded-lg px-2 py-1.5 bg-white text-slate-800 disabled:bg-slate-100 disabled:text-slate-500"
                                >
                                  {impostosList.map((imp) => (
                                    <option key={imp.id} value={imp.id}>
                                      {imp.nome}
                                    </option>
                                  ))}
                                </select>
                              </div>

                              <div className="sm:col-span-3">
                                <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                                  Vencimento
                                </label>
                                <input
                                  type="date"
                                  value={row.vencimento}
                                  disabled={rowLocked}
                                  onChange={(e) => {
                                    setRetencoesDraft((prev) =>
                                      prev.map((r) => (r.id === row.id ? { ...r, vencimento: e.target.value } : r))
                                    );
                                    setRetencoesDirty(true);
                                  }}
                                  className="w-full text-xs border border-slate-200 rounded-lg px-2 py-1.5 bg-white text-slate-800 disabled:bg-slate-100 disabled:text-slate-500"
                                />
                              </div>

                              <div className="sm:col-span-2">
                                <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                                  Valor (R$)
                                </label>
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  value={row.valor}
                                  disabled={rowLocked}
                                  onChange={(e) => {
                                    setRetencoesDraft((prev) =>
                                      prev.map((r) => (r.id === row.id ? { ...r, valor: e.target.value } : r))
                                    );
                                    setRetencoesDirty(true);
                                  }}
                                  placeholder="0,00"
                                  className="w-full text-xs font-mono border border-slate-200 rounded-lg px-2 py-1.5 bg-white text-slate-800 disabled:bg-slate-100 disabled:text-slate-500"
                                />
                              </div>

                              <div className="sm:col-span-2 flex items-center pb-1.5">
                                <label className="flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={row.reter}
                                    disabled={rowLocked}
                                    onChange={(e) => {
                                      setRetencoesDraft((prev) =>
                                        prev.map((r) => (r.id === row.id ? { ...r, reter: e.target.checked } : r))
                                      );
                                      setRetencoesDirty(true);
                                    }}
                                    className="w-3.5 h-3.5 text-blue-600 rounded border-slate-300"
                                  />
                                  <span>Reter</span>
                                </label>
                              </div>

                              <div className="sm:col-span-1 flex justify-end pb-1">
                                {!rowLocked && (
                                  <button
                                    type="button"
                                    onClick={() => handleRemoveRetencaoRow(row.id)}
                                    className="p-1 text-slate-400 hover:text-rose-600 rounded hover:bg-rose-50 transition-colors cursor-pointer"
                                    title="Remover retenção"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {(totalRetencoesAtuais > 0 || (retencoesDirty && retencoesCarregadasIniciais.length > 0)) && !hasLiquidatedRetencao && (
                    <div className="rounded-lg bg-indigo-50/70 border border-indigo-200 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <div className="text-indigo-900">
                        Total impostos: <strong className="font-mono">{formatCurrency(totalRetencoesAtuais)}</strong>
                        {somaRetidasAtuais > 0 && (
                          <span className="ml-2 text-indigo-700">
                            (Retidos: <strong className="font-mono">-{formatCurrency(somaRetidasAtuais)}</strong>)
                          </span>
                        )}
                      </div>
                      <div className="text-indigo-950 font-semibold">
                        Valor líquido previsto da parcela:{' '}
                        <span className="font-mono">
                          {formatCurrency(Math.max(0, roundMoney(valorLiquidoCalculado + somaRetidasIniciais - somaRetidasAtuais)))}
                        </span>
                      </div>
                    </div>
                  )}

                  {!hasLiquidatedRetencao && (
                    <button
                      type="button"
                      onClick={handleAddRetencaoRow}
                      className="text-xs font-semibold text-blue-600 hover:text-blue-800 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Adicionar retenção de imposto (ISS, INSS, IRRF, PIS/COFINS/CSLL)</span>
                    </button>
                  )}
                </>
              )}
            </div>

            {/* 7. Consumo (Água, Energia, Gás) */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 uppercase tracking-wide">
                  <Droplets className="w-3.5 h-3.5 text-cyan-600" />
                  <span>Consumo (Água, Energia, Gás)</span>
                </div>
                {(consumoMatricula || diasConsumo || totalConsumo || codigoInstalacao) && (
                  <span className="text-[10px] font-semibold bg-cyan-50 text-cyan-700 border border-cyan-200 px-2 py-0.5 rounded-md">
                    Preenchido
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Consumo Matrícula
                  </label>
                  <input
                    type="text"
                    value={consumoMatricula}
                    onChange={(e) => setConsumoMatricula(e.target.value)}
                    placeholder="Ex: 502186-3"
                    className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Unidade de Consumo
                  </label>
                  <select
                    value={unidadeConsumo}
                    onChange={(e) => setUnidadeConsumo(e.target.value)}
                    className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
                  >
                    <option value="">Não informada</option>
                    <option value="M³">M³ (Água / Gás)</option>
                    <option value="Kw/H">Kw/H (Energia)</option>
                    <option value="Min">Min (Telefonia)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Dias de Consumo
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={diasConsumo}
                    onChange={(e) => setDiasConsumo(e.target.value)}
                    placeholder="Ex: 30"
                    className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Total de Consumo
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={totalConsumo}
                    onChange={(e) => setTotalConsumo(e.target.value)}
                    placeholder="Ex: 125"
                    className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Código da Instalação
                  </label>
                  <input
                    type="text"
                    value={codigoInstalacao}
                    onChange={(e) => setCodigoInstalacao(e.target.value)}
                    placeholder="Ex: Y19N373492"
                    className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </div>
            </div>

            {/* 8. Tributação (EFD-Reinf) */}
            <div className="space-y-3">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 uppercase tracking-wide">
                <Percent className="w-3.5 h-3.5 text-slate-500" />
                <span>Tributação (EFD-Reinf)</span>
              </div>

              <div className="space-y-2.5">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Classificação Tributária
                  </label>
                  <select
                    value={classificacaoTributaria}
                    onChange={(e) => setClassificacaoTributaria(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600 bg-white"
                  >
                    <option value="">Não informada</option>
                    {CLASSIFICACOES_TRIBUTARIAS.map((opt) => (
                      <option key={opt.codigo} value={opt.codigo}>
                        {opt.labelCompleto}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="flex items-center justify-between text-[11px] font-semibold text-slate-700 mb-1">
                    <span>Classificação do Serviço Prestado</span>
                    {isServicoPrestadoMissingForInss && (
                      <span className="text-[11px] font-semibold text-rose-600">
                        Obrigatório para INSS
                      </span>
                    )}
                  </label>
                  <select
                    value={servicoPrestado}
                    onChange={(e) => setServicoPrestado(e.target.value)}
                    className={`w-full px-3 py-2 text-xs border rounded-xl focus:outline-none focus:ring-2 transition-colors ${
                      isServicoPrestadoMissingForInss
                        ? 'border-rose-500 ring-1 ring-rose-500/30 bg-rose-50/40 focus:ring-rose-500'
                        : 'border-slate-200 bg-white focus:ring-blue-600'
                    }`}
                  >
                    <option value="">Não informada</option>
                    {SERVICOS_PRESTADOS.map((opt) => (
                      <option key={opt.codigo} value={opt.codigo}>
                        {opt.labelCompleto}
                      </option>
                    ))}
                  </select>
                  {isServicoPrestadoMissingForInss && (
                    <p className="mt-1 text-[11px] font-medium text-rose-600 flex items-center gap-1">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>Há retenção de INSS neste lançamento: informe a classificação do serviço prestado.</span>
                    </p>
                  )}
                </div>

                <div>
                  <label className="flex items-center justify-between text-[11px] font-semibold text-slate-700 mb-1">
                    <span>Natureza de Rendimento</span>
                    {isNaturezaMissing && (
                      <span className="text-[11px] font-semibold text-rose-600">
                        Não selecionado
                      </span>
                    )}
                  </label>
                  <select
                    value={naturezaRendimento}
                    onChange={(e) => setNaturezaRendimento(e.target.value)}
                    className={`w-full px-3 py-2 text-xs border rounded-xl focus:outline-none focus:ring-2 transition-colors ${
                      isNaturezaMissing
                        ? 'border-rose-500 ring-1 ring-rose-500/30 bg-rose-50/40 focus:ring-rose-500'
                        : 'border-slate-200 bg-white focus:ring-blue-600'
                    }`}
                  >
                    <option value="">Não informada</option>
                    {NATUREZAS_RENDIMENTO.map((opt) => (
                      <option key={opt.codigo} value={opt.codigo}>
                        {opt.labelCompleto}
                      </option>
                    ))}
                  </select>
                  {isNaturezaMissing && (
                    <p className="mt-1 text-[11px] font-medium text-rose-600 flex items-center gap-1">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>Atenção: selecione a natureza de rendimento para a EFD-Reinf.</span>
                    </p>
                  )}
                </div>
              </div>
            </div>

            {/* 9. Observações */}
            <div className="space-y-3">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 uppercase tracking-wide">
                <MessageSquare className="w-3.5 h-3.5 text-slate-500" />
                <span>Observações</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Observações
                  </label>
                  <textarea
                    rows={2}
                    value={observacoes}
                    onChange={(e) => setObservacoes(e.target.value)}
                    placeholder="Observações gerais do lançamento..."
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600 resize-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Observações Internas
                  </label>
                  <textarea
                    rows={2}
                    value={observacoesInternas}
                    onChange={(e) => setObservacoesInternas(e.target.value)}
                    placeholder="Notas internas da administradora..."
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600 resize-none"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Modal Footer */}
          <div className="px-6 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-200/70 rounded-xl transition-colors cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving || Boolean(closedPeriodEditBlock)}
              className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-xl transition-colors flex items-center gap-1.5 shadow-sm disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {saving ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Salvando...
                </>
              ) : (
                <>
                  <Save className="w-3.5 h-3.5" />
                  Salvar Alterações
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
