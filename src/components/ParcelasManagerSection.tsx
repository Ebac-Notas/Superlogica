import React, { useState, useMemo } from 'react';
import {
  DespesaItem,
  DespesaParcelaResumo,
  ContaBancariaItem,
  FORMAS_PAGAMENTO,
  getFormaPagamentoNome,
} from '../types';
import {
  editarParcelaComRecalculo,
  deleteParcelaIndividual,
  unificarParcelasEmAberto,
  adicionarParcelaDespesa,
  recalcularParcelasEmAberto,
} from '../lib/superlogica';
import {
  formatIsoDateBR,
  formatClosingMonthShort,
  getNextOpenDateIso,
  parseClosingOrApiDateToIso,
} from '../lib/closingDateGuard';
import {
  cleanParcelaNumericId,
  sortParcelasChronologically,
  classifyParcela,
  computeVisualParcelaLabels,
  buildMergeParcelasPreview,
  suggestNextParcelaVencimento,
  evaluateInPlaceParcelaAddition,
  getParcelaPrincipalSemEncargos,
  getParcelaEncargosAtraso,
  computeOpenParcelasRecalculationPlan,
  roundMoney2,
} from '../lib/parcelasManager';
import {
  Layers,
  Lock,
  Pencil,
  Trash2,
  Plus,
  Merge,
  Check,
  X,
  Loader2,
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Info,
  RefreshCw,
} from 'lucide-react';

interface ParcelasManagerSectionProps {
  despesa: DespesaItem;
  parcelas: DespesaParcelaResumo[];
  valorLiquidoNotaAlvo: number;
  loadingParcelas: boolean;
  closingDateIso: string;
  contasBancarias: ContaBancariaItem[];
  todasDespesas: DespesaItem[];
  hasRetencoes: boolean;
  accessToken: string;
  onParcelasUpdated: (
    refreshedDespesa: DespesaItem | undefined,
    refreshedParcelas: DespesaParcelaResumo[]
  ) => void;
}

const formatBRL = (val: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(
    Number.isFinite(val) ? val : 0
  );

const parseMoneyField = (str: string): number => {
  const cleaned = (str || '').trim().replace(/\s/g, '').replace(',', '.');
  const num = parseFloat(cleaned);
  return Number.isFinite(num) ? num : 0;
};

export const ParcelasManagerSection: React.FC<ParcelasManagerSectionProps> = ({
  despesa,
  parcelas,
  valorLiquidoNotaAlvo,
  loadingParcelas,
  closingDateIso,
  contasBancarias,
  todasDespesas,
  hasRetencoes,
  accessToken,
  onParcelasUpdated,
}) => {
  const currentParcelaId = cleanParcelaNumericId(despesa.idParcela);
  const idDespesa = cleanParcelaNumericId(despesa.idDespesa || despesa.id);
  const minOpenDateIso = useMemo(
    () => getNextOpenDateIso(closingDateIso),
    [closingDateIso]
  );

  // Mapa de status de remessa bancária obtido dos lançamentos reais carregados
  const remessaStatusMap = useMemo(() => {
    const map = new Map<string, string>();
    const addFromItem = (item?: DespesaItem) => {
      if (!item) return;
      const pId = cleanParcelaNumericId(item.idParcela);
      if (pId && item.remessaStatus) {
        map.set(pId, item.remessaStatus);
      }
    };
    addFromItem(despesa);
    for (const item of todasDespesas || []) {
      if (cleanParcelaNumericId(item.idDespesa || item.id) === idDespesa) {
        addFromItem(item);
      }
    }
    return map;
  }, [despesa, todasDespesas, idDespesa]);

  const sortedParcelas = useMemo(
    () => sortParcelasChronologically(parcelas),
    [parcelas]
  );

  const isMultiParcel = sortedParcelas.length > 1;
  const [expandedSingle, setExpandedSingle] = useState(false);

  // Classificação de imutabilidade e rótulos puramente visuais ("1 de 2", "2 de 2")
  const classifications = useMemo(() => {
    const map = new Map<string, ReturnType<typeof classifyParcela>>();
    for (const p of sortedParcelas) {
      const id = cleanParcelaNumericId(p.idParcela);
      map.set(id, classifyParcela(p, closingDateIso, remessaStatusMap));
    }
    return map;
  }, [sortedParcelas, closingDateIso, remessaStatusMap]);

  const visualLabels = useMemo(
    () => computeVisualParcelaLabels(sortedParcelas),
    [sortedParcelas]
  );

  // Resumo financeiro consolidado baseado no principal (excluindo multas e juros por atraso)
  const summary = useMemo(() => {
    let totalPrincipalSerie = 0;
    let totalBloqueadoPrincipal = 0;
    let totalAbertoPrincipal = 0;
    let totalEncargosAtraso = 0;
    let qtdAbertas = 0;
    let qtdBloqueadas = 0;

    for (const p of sortedParcelas) {
      const id = cleanParcelaNumericId(p.idParcela);
      const cls = classifications.get(id);
      const principal = getParcelaPrincipalSemEncargos(p);
      const encargos = getParcelaEncargosAtraso(p);

      totalPrincipalSerie = roundMoney2(totalPrincipalSerie + principal);
      totalEncargosAtraso = roundMoney2(totalEncargosAtraso + encargos);

      if (cls?.editable) {
        totalAbertoPrincipal = roundMoney2(totalAbertoPrincipal + principal);
        qtdAbertas += 1;
      } else {
        totalBloqueadoPrincipal = roundMoney2(totalBloqueadoPrincipal + principal);
        qtdBloqueadas += 1;
      }
    }

    const targetNota =
      valorLiquidoNotaAlvo > 0 ? roundMoney2(valorLiquidoNotaAlvo) : totalPrincipalSerie;
    const diferencaNota = roundMoney2(totalPrincipalSerie - targetNota);

    return {
      targetNota,
      totalPrincipalSerie,
      totalBloqueadoPrincipal,
      totalAbertoPrincipal,
      totalEncargosAtraso,
      diferencaNota,
      qtdAbertas,
      qtdBloqueadas,
    };
  }, [sortedParcelas, classifications, valorLiquidoNotaAlvo]);

  // Estados de interação
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [sectionError, setSectionError] = useState<string | null>(null);
  const [sectionSuccess, setSectionSuccess] = useState<string | null>(null);

  // Edição inline de 1 parcela em aberto
  const [editingParcelaId, setEditingParcelaId] = useState<string | null>(null);
  const [editVencimento, setEditVencimento] = useState('');
  const [editValorStr, setEditValorStr] = useState('');
  const [editFormaPag, setEditFormaPag] = useState('0');
  const [editContaBanco, setEditContaBanco] = useState('');
  const [editCodigoBarras, setEditCodigoBarras] = useState('');
  const [editKeepNotaLiquida, setEditKeepNotaLiquida] = useState(true);

  // Confirmação inline de exclusão
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deleteKeepNotaLiquida, setDeleteKeepNotaLiquida] = useState(true);

  // Painel de Unificação / Antecipação (ex.: Pix)
  const [showMergePanel, setShowMergePanel] = useState(false);
  const [mergeVencimento, setMergeVencimento] = useState('');
  const [mergeValorStr, setMergeValorStr] = useState('');
  const [mergeFormaPag, setMergeFormaPag] = useState('12'); // 12 = PIX
  const [mergeContaBanco, setMergeContaBanco] = useState('');
  const [mergeCodigoBarras, setMergeCodigoBarras] = useState('');

  // Painel de Inclusão de Nova Parcela
  const [showAddPanel, setShowAddPanel] = useState(false);
  const [addVencimento, setAddVencimento] = useState('');
  const [addValorStr, setAddValorStr] = useState('');
  const [addFormaPag, setAddFormaPag] = useState(despesa.formaPagamento || '0');
  const [addContaBanco, setAddContaBanco] = useState(despesa.idContaBancaria || '');
  const [addCodigoBarras, setAddCodigoBarras] = useState('');
  const [addKeepNotaLiquida, setAddKeepNotaLiquida] = useState(true);

  const inPlaceAddEval = useMemo(
    () => evaluateInPlaceParcelaAddition(despesa, sortedParcelas, closingDateIso),
    [despesa, sortedParcelas, closingDateIso]
  );

  // Prévia de recálculo geral (botão "Recalcular parcelas em aberto")
  const globalRecalcPlan = useMemo(
    () =>
      computeOpenParcelasRecalculationPlan({
        allParcelas: sortedParcelas,
        targetNotaLiquida: summary.targetNota,
        closingDateIso,
        remessaStatusMap,
      }),
    [sortedParcelas, summary.targetNota, closingDateIso, remessaStatusMap]
  );

  // Prévia de recálculo ao editar uma parcela em aberto
  const editRecalcPreview = useMemo(() => {
    if (!editingParcelaId || !editKeepNotaLiquida || summary.qtdAbertas < 2) return null;
    const val = parseMoneyField(editValorStr);
    if (!Number.isFinite(val) || val <= 0) return null;
    return computeOpenParcelasRecalculationPlan({
      allParcelas: sortedParcelas,
      targetNotaLiquida: summary.targetNota,
      closingDateIso,
      remessaStatusMap,
      fixedOpenOverrides: { [editingParcelaId]: roundMoney2(val) },
    });
  }, [
    editingParcelaId,
    editKeepNotaLiquida,
    summary.qtdAbertas,
    editValorStr,
    sortedParcelas,
    summary.targetNota,
    closingDateIso,
    remessaStatusMap,
  ]);

  // Prévia de recálculo ao incluir nova parcela mantendo o valor líquido da nota
  const addRecalcPreview = useMemo(() => {
    if (!showAddPanel || !addKeepNotaLiquida) return null;
    const val = parseMoneyField(addValorStr);
    return computeOpenParcelasRecalculationPlan({
      allParcelas: sortedParcelas,
      targetNotaLiquida: summary.targetNota,
      closingDateIso,
      remessaStatusMap,
      includeNewParcela: true,
      newParcelaFixedValue: Number.isFinite(val) && val > 0 ? val : undefined,
    });
  }, [
    showAddPanel,
    addKeepNotaLiquida,
    addValorStr,
    sortedParcelas,
    summary.targetNota,
    closingDateIso,
    remessaStatusMap,
  ]);

  // Prévia de recálculo ao excluir uma parcela em aberto
  const deleteRecalcPreview = useMemo(() => {
    if (!confirmDeleteId || !deleteKeepNotaLiquida || summary.qtdAbertas < 2) return null;
    return computeOpenParcelasRecalculationPlan({
      allParcelas: sortedParcelas,
      targetNotaLiquida: summary.targetNota,
      closingDateIso,
      remessaStatusMap,
      excludeParcelaId: confirmDeleteId,
    });
  }, [
    confirmDeleteId,
    deleteKeepNotaLiquida,
    summary.qtdAbertas,
    sortedParcelas,
    summary.targetNota,
    closingDateIso,
    remessaStatusMap,
  ]);

  // Limpa seleções que deixaram de existir ou deixaram de ser editáveis
  const validSelectedIds = useMemo(
    () =>
      selectedIds.filter((id) => {
        const cls = classifications.get(id);
        return Boolean(cls?.editable);
      }),
    [selectedIds, classifications]
  );

  const selectedSum = useMemo(() => {
    const set = new Set(validSelectedIds);
    return roundMoney2(
      sortedParcelas
        .filter((p) => set.has(cleanParcelaNumericId(p.idParcela)))
        .reduce((acc, p) => acc + getParcelaPrincipalSemEncargos(p), 0)
    );
  }, [sortedParcelas, validSelectedIds]);

  const mergePreview = useMemo(
    () =>
      buildMergeParcelasPreview(
        sortedParcelas,
        validSelectedIds,
        {
          vencimento: mergeVencimento,
          valorFinal: parseMoneyField(mergeValorStr),
        },
        closingDateIso,
        remessaStatusMap
      ),
    [sortedParcelas, validSelectedIds, mergeVencimento, mergeValorStr, closingDateIso, remessaStatusMap]
  );

  const clearFeedback = () => {
    setSectionError(null);
    setSectionSuccess(null);
  };

  const toggleSelectParcela = (id: string) => {
    clearFeedback();
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleGlobalRecalculate = async () => {
    clearFeedback();
    if (!globalRecalcPlan.valid) {
      setSectionError(globalRecalcPlan.error || 'Não foi possível recalcular as parcelas em aberto.');
      return;
    }
    setBusy(true);
    try {
      const res = await recalcularParcelasEmAberto(accessToken, {
        idCondominio: despesa.idCondominio,
        idDespesa,
        targetNotaLiquida: summary.targetNota,
        remessaStatusMap,
      });
      if (!res.success) {
        setSectionError(res.error || 'Erro ao recalcular as parcelas em aberto.');
        if (res.parcelas && res.parcelas.length > 0) {
          onParcelasUpdated(res.despesa, res.parcelas);
        }
        return;
      }
      setSectionSuccess(
        `Parcelas em aberto recalculadas para manter o valor líquido da nota (${formatBRL(summary.targetNota)}).`
      );
      onParcelasUpdated(res.despesa, res.parcelas || []);
    } finally {
      setBusy(false);
    }
  };

  const startInlineEdit = (p: DespesaParcelaResumo) => {
    clearFeedback();
    const id = cleanParcelaNumericId(p.idParcela);
    setConfirmDeleteId(null);
    setShowMergePanel(false);
    setShowAddPanel(false);
    setEditingParcelaId(id);
    setEditVencimento(parseClosingOrApiDateToIso(p.vencimento));
    setEditValorStr(getParcelaPrincipalSemEncargos(p).toFixed(2));
    setEditFormaPag(String(p.formaPagamento ?? despesa.formaPagamento ?? '0'));
    setEditContaBanco(p.idContaBancaria || despesa.idContaBancaria || '');
    setEditCodigoBarras(p.codigoBarras || '');
    setEditKeepNotaLiquida(summary.qtdAbertas >= 2);
  };

  const handleSaveInlineEdit = async (p: DespesaParcelaResumo) => {
    clearFeedback();
    const id = cleanParcelaNumericId(p.idParcela);
    const valNum = parseMoneyField(editValorStr);
    if (!Number.isFinite(valNum) || valNum <= 0) {
      setSectionError('Informe um valor válido maior que zero para a parcela.');
      return;
    }
    if (!editVencimento) {
      setSectionError('Informe a data de vencimento da parcela.');
      return;
    }
    if (editKeepNotaLiquida && summary.qtdAbertas >= 2 && editRecalcPreview && !editRecalcPreview.valid) {
      setSectionError(
        editRecalcPreview.error ||
          'O novo valor não permite manter o valor líquido da nota nas demais parcelas em aberto.'
      );
      return;
    }

    setBusy(true);
    try {
      const res = await editarParcelaComRecalculo(accessToken, {
        idCondominio: despesa.idCondominio,
        idDespesa,
        idParcela: id,
        vencimento: editVencimento,
        valor: valNum,
        formaPagamento: editFormaPag,
        idContaBancaria: editContaBanco || undefined,
        codigoBarras: editCodigoBarras,
        remessaStatusMap,
        recalcularParaValorLiquido:
          editKeepNotaLiquida && summary.qtdAbertas >= 2 ? summary.targetNota : undefined,
      });
      if (!res.success) {
        setSectionError(res.error || 'Erro ao atualizar a parcela.');
        if (res.parcelas && res.parcelas.length > 0) {
          onParcelasUpdated(res.despesa, res.parcelas);
        }
        return;
      }
      setEditingParcelaId(null);
      setSectionSuccess(
        editKeepNotaLiquida && summary.qtdAbertas >= 2
          ? `Parcela atualizada e demais abertas recalculadas para manter ${formatBRL(summary.targetNota)}.`
          : 'Parcela atualizada na Superlógica.'
      );
      onParcelasUpdated(res.despesa, res.parcelas || []);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDelete = async (id: string) => {
    clearFeedback();
    const shouldRecalc = deleteKeepNotaLiquida && summary.qtdAbertas >= 2;
    if (shouldRecalc && deleteRecalcPreview && !deleteRecalcPreview.valid) {
      setSectionError(
        deleteRecalcPreview.error ||
          'Não foi possível redistribuir o valor líquido da nota nas parcelas restantes.'
      );
      return;
    }

    setBusy(true);
    try {
      const res = await deleteParcelaIndividual(accessToken, {
        idCondominio: despesa.idCondominio,
        idDespesa,
        idParcela: id,
        remessaStatusMap,
        recalcularParaValorLiquido: shouldRecalc ? summary.targetNota : undefined,
      });
      if (!res.success) {
        setSectionError(res.error || 'Erro ao excluir a parcela.');
        return;
      }
      setConfirmDeleteId(null);
      setSelectedIds((prev) => prev.filter((item) => item !== id));
      setSectionSuccess(
        shouldRecalc
          ? `Parcela excluída e saldo redistribuído nas parcelas em aberto mantendo ${formatBRL(summary.targetNota)}.`
          : 'Parcela em aberto excluída com segurança.'
      );
      onParcelasUpdated(res.despesa, res.parcelas || []);
    } finally {
      setBusy(false);
    }
  };

  const openMergePanel = () => {
    clearFeedback();
    if (validSelectedIds.length < 2) return;
    setEditingParcelaId(null);
    setConfirmDeleteId(null);
    setShowAddPanel(false);

    const set = new Set(validSelectedIds);
    const selectedSorted = sortedParcelas.filter((p) =>
      set.has(cleanParcelaNumericId(p.idParcela))
    );
    const first = selectedSorted[0];
    const firstVenc = parseClosingOrApiDateToIso(first?.vencimento);
    const initialVenc =
      minOpenDateIso && firstVenc && firstVenc < minOpenDateIso
        ? minOpenDateIso
        : firstVenc || minOpenDateIso || new Date().toISOString().slice(0, 10);

    setMergeVencimento(initialVenc);
    setMergeValorStr(selectedSum.toFixed(2));
    setMergeFormaPag('12'); // Sugere Pix como padrão de antecipação, totalmente editável
    setMergeContaBanco(first?.idContaBancaria || despesa.idContaBancaria || '');
    setMergeCodigoBarras('');
    setShowMergePanel(true);
  };

  const handleConfirmMerge = async () => {
    clearFeedback();
    if (!mergePreview.valid) {
      setSectionError(mergePreview.error || 'Verifique os dados da unificação.');
      return;
    }

    setBusy(true);
    try {
      const res = await unificarParcelasEmAberto(accessToken, {
        idCondominio: despesa.idCondominio,
        idDespesa,
        selectedParcelaIds: validSelectedIds,
        vencimento: mergeVencimento,
        valorFinal: parseMoneyField(mergeValorStr),
        formaPagamento: mergeFormaPag,
        idContaBancaria: mergeContaBanco || undefined,
        codigoBarras: mergeCodigoBarras,
        remessaStatusMap,
      });

      if (!res.success) {
        setSectionError(res.error || 'Não foi possível concluir a unificação.');
        if (res.parcelas && res.parcelas.length > 0) {
          onParcelasUpdated(res.despesa, res.parcelas);
        }
        return;
      }

      setShowMergePanel(false);
      setSelectedIds([]);
      const qtdAbs = res.deletedParcelaIds?.length || 0;
      setSectionSuccess(
        `Unificação concluída: ${qtdAbs + 1} parcelas consolidadas em 1 parcela de ${formatBRL(parseMoneyField(mergeValorStr))}.`
      );
      onParcelasUpdated(res.despesa, res.parcelas || []);
    } finally {
      setBusy(false);
    }
  };

  const openAddPanel = () => {
    clearFeedback();
    setEditingParcelaId(null);
    setConfirmDeleteId(null);
    setShowMergePanel(false);

    const lastParcela = sortedParcelas[sortedParcelas.length - 1];
    const suggestedDate = suggestNextParcelaVencimento(sortedParcelas, closingDateIso);

    // Calcula divisão igualitária do saldo em aberto já considerando a nova parcela
    const autoPlan = computeOpenParcelasRecalculationPlan({
      allParcelas: sortedParcelas,
      targetNotaLiquida: summary.targetNota,
      closingDateIso,
      remessaStatusMap,
      includeNewParcela: true,
    });
    const canKeepNota = autoPlan.valid && (autoPlan.newParcelaSuggestedValue ?? 0) > 0;
    const suggestedVal = canKeepNota
      ? autoPlan.newParcelaSuggestedValue!
      : roundMoney2(
          lastParcela
            ? getParcelaPrincipalSemEncargos(lastParcela)
            : Number(despesa.valorOriginal ?? despesa.valor ?? 0)
        );

    setAddVencimento(suggestedDate);
    setAddValorStr(suggestedVal > 0 ? suggestedVal.toFixed(2) : '');
    setAddFormaPag(String(lastParcela?.formaPagamento ?? despesa.formaPagamento ?? '0'));
    setAddContaBanco(lastParcela?.idContaBancaria || despesa.idContaBancaria || '');
    setAddCodigoBarras('');
    setAddKeepNotaLiquida(canKeepNota && summary.qtdAbertas >= 1);
    setShowAddPanel(true);
  };

  const handleConfirmAdd = async () => {
    clearFeedback();
    const valNum = parseMoneyField(addValorStr);
    if (!Number.isFinite(valNum) || valNum <= 0) {
      setSectionError('Informe um valor válido maior que zero para a nova parcela.');
      return;
    }
    if (!addVencimento) {
      setSectionError('Informe a data de vencimento da nova parcela.');
      return;
    }
    if (addKeepNotaLiquida && addRecalcPreview && !addRecalcPreview.valid) {
      setSectionError(
        addRecalcPreview.error ||
          'Não foi possível redistribuir as parcelas em aberto mantendo o valor líquido da nota.'
      );
      return;
    }

    setBusy(true);
    try {
      const res = await adicionarParcelaDespesa(accessToken, {
        despesa,
        vencimento: addVencimento,
        valor: valNum,
        formaPagamento: addFormaPag,
        idContaBancaria: addContaBanco || undefined,
        codigoBarras: addCodigoBarras,
        recalcularParaValorLiquido: addKeepNotaLiquida ? summary.targetNota : undefined,
        remessaStatusMap,
      });

      if (!res.success) {
        setSectionError(res.error || 'Erro ao incluir nova parcela.');
        return;
      }

      setShowAddPanel(false);
      if (res.mode === 'complementar') {
        setSectionSuccess(
          `Parcela incluída como lançamento complementar em aberto${res.createdIdDespesa ? ` (#${res.createdIdDespesa})` : ''}${addKeepNotaLiquida ? ` e parcelas abertas recalculadas para manter ${formatBRL(summary.targetNota)}` : ''}.`
        );
      } else {
        setSectionSuccess(
          addKeepNotaLiquida
            ? `Nova parcela incluída e parcelas em aberto recalculadas para manter o valor líquido da nota (${formatBRL(summary.targetNota)}).`
            : 'Nova parcela incluída na série com sucesso.'
        );
      }
      onParcelasUpdated(res.despesa, res.parcelas || sortedParcelas);
    } finally {
      setBusy(false);
    }
  };

  // Para despesas de parcela única (não retenção), exibe um gatilho discreto recolhido
  if (!loadingParcelas && !isMultiParcel && !expandedSingle) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <Layers className="w-4 h-4 text-slate-400 shrink-0" />
          <div className="text-xs text-slate-600">
            <span className="font-semibold text-slate-800">Parcelamento</span>
            <span className="text-slate-400 mx-1.5">·</span>
            <span>Parcela única</span>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            setExpandedSingle(true);
            openAddPanel();
          }}
          className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 hover:text-blue-800 px-2.5 py-1 rounded-lg hover:bg-blue-50 transition-colors cursor-pointer shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Incluir nova parcela</span>
        </button>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      {/* Cabeçalho da Seção */}
      <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {!isMultiParcel && (
            <button
              type="button"
              onClick={() => setExpandedSingle((prev) => !prev)}
              className="text-slate-400 hover:text-slate-600 cursor-pointer"
              aria-label="Recolher parcelamento"
            >
              {expandedSingle ? (
                <ChevronDown className="w-4 h-4" />
              ) : (
                <ChevronRight className="w-4 h-4" />
              )}
            </button>
          )}
          <Layers className="w-4 h-4 text-blue-600 shrink-0" />
          <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wide">
            Parcelas da Despesa
          </h4>
          {!loadingParcelas && (
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              ({sortedParcelas.length} {sortedParcelas.length === 1 ? 'parcela' : 'parcelas'})
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {closingDateIso && (
            <span className="inline-flex items-center gap-1 text-[11px] text-amber-800 font-medium">
              <Lock className="w-3 h-3 text-amber-600" />
              <span>Fechamento: {formatClosingMonthShort(closingDateIso)}</span>
            </span>
          )}
          <button
            type="button"
            disabled={busy || loadingParcelas}
            onClick={openAddPanel}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg transition-colors disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Incluir parcela</span>
          </button>
        </div>
      </div>

      {/* Resumo Financeiro Tabular (Principal sem juros/multas de atraso) */}
      <div className="grid grid-cols-3 divide-x divide-slate-200 border-b border-slate-200 bg-white">
        <div className="px-4 py-2.5">
          <div className="text-[11px] font-medium text-slate-500">Valor Líquido da Nota</div>
          <div className="text-sm font-bold text-slate-900 font-mono tabular-nums mt-0.5">
            {formatBRL(summary.targetNota)}
          </div>
          {summary.totalEncargosAtraso > 0 && (
            <div className="text-[10px] text-amber-700 font-mono tabular-nums mt-0.5">
              +{formatBRL(summary.totalEncargosAtraso)} juros/multa à parte
            </div>
          )}
        </div>
        <div className="px-4 py-2.5">
          <div className="text-[11px] font-medium text-slate-500">
            Liquidado / Fechado ({summary.qtdBloqueadas})
          </div>
          <div className="text-sm font-semibold text-slate-600 font-mono tabular-nums mt-0.5">
            {formatBRL(summary.totalBloqueadoPrincipal)}
          </div>
        </div>
        <div className="px-4 py-2.5">
          <div className="text-[11px] font-medium text-slate-500">
            Em Aberto Editável ({summary.qtdAbertas})
          </div>
          <div className="text-sm font-bold text-blue-700 font-mono tabular-nums mt-0.5">
            {formatBRL(summary.totalAbertoPrincipal)}
          </div>
        </div>
      </div>

      {/* Alerta de divergência vs. Valor Líquido da Nota com botão 1-clique de Recálculo */}
      {Math.abs(summary.diferencaNota) >= 0.01 && summary.qtdAbertas >= 1 && (
        <div className="px-4 py-2.5 bg-amber-50 border-b border-amber-200 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950">
          <div className="flex items-start gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div className="leading-snug">
              Soma principal das parcelas ({' '}
              <strong className="font-mono tabular-nums">
                {formatBRL(summary.totalPrincipalSerie)}
              </strong>{' '}
              ) difere em{' '}
              <strong className="font-mono tabular-nums">
                {summary.diferencaNota > 0 ? '+' : '−'}
                {formatBRL(Math.abs(summary.diferencaNota))}
              </strong>{' '}
              do valor líquido da nota ({' '}
              <strong className="font-mono tabular-nums">{formatBRL(summary.targetNota)}</strong>{' '}
              , desconsiderando juros/multas por atraso).
            </div>
          </div>
          {globalRecalcPlan.valid && (
            <button
              type="button"
              disabled={busy}
              onClick={handleGlobalRecalculate}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-amber-950 bg-amber-200/80 hover:bg-amber-300/80 rounded-lg transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {busy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              <span>Recalcular parcelas em aberto</span>
            </button>
          )}
        </div>
      )}

      {/* Avisos contextuais */}
      {hasRetencoes && (
        <div className="px-4 py-2 bg-slate-50 border-b border-slate-200 flex items-center gap-2 text-[11px] text-slate-600">
          <Info className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <span>
            Esta despesa possui retenções tributárias vinculadas. Ajustes nas parcelas mantêm todas as guias de impostos intactas.
          </span>
        </div>
      )}

      {sectionError && (
        <div className="mx-4 mt-3 p-2.5 bg-rose-50 border border-rose-200 rounded-lg flex items-start gap-2 text-xs text-rose-700">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span className="leading-snug">{sectionError}</span>
        </div>
      )}

      {sectionSuccess && (
        <div className="mx-4 mt-3 p-2.5 bg-emerald-50 border border-emerald-200 rounded-lg flex items-start gap-2 text-xs text-emerald-800">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
          <span className="leading-snug">{sectionSuccess}</span>
        </div>
      )}

      {/* Barra contextual de seleção para Unificação / Antecipação */}
      {validSelectedIds.length >= 2 && !showMergePanel && (
        <div className="mx-4 mt-3 px-3.5 py-2.5 bg-blue-50 border border-blue-200 rounded-lg flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-blue-950">
            <strong className="font-semibold">{validSelectedIds.length} parcelas em aberto selecionadas</strong>
            <span className="mx-1.5 text-blue-400">·</span>
            <span>
              Soma atual:{' '}
              <strong className="font-mono tabular-nums">{formatBRL(selectedSum)}</strong>
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              className="text-xs font-medium text-slate-600 hover:text-slate-800 px-2 py-1 cursor-pointer"
            >
              Limpar
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={openMergePanel}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
            >
              <Merge className="w-3.5 h-3.5" />
              <span>Unificar / Antecipar selecionadas</span>
            </button>
          </div>
        </div>
      )}

      {/* Painel Guiado de Unificação / Antecipação (Antes × Depois) */}
      {showMergePanel && (
        <div className="mx-4 mt-3 p-4 bg-slate-50 border border-blue-200 rounded-xl space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Merge className="w-4 h-4 text-blue-600" />
              <span className="text-xs font-bold text-slate-900">
                Unificar / Antecipar Parcelas em Aberto
              </span>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => setShowMergePanel(false)}
              className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Comparativo Antes × Depois */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="p-3 bg-white border border-slate-200 rounded-lg space-y-1.5">
              <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                Antes ({mergePreview.selectedParcelas.length} parcelas)
              </div>
              <ul className="space-y-1">
                {mergePreview.selectedParcelas.map((p) => {
                  const id = cleanParcelaNumericId(p.idParcela);
                  const lbl = visualLabels.get(id)?.label || p.numParcela || `#${id}`;
                  return (
                    <li key={id} className="flex items-center justify-between text-slate-700">
                      <span>
                        Parcela <strong className="font-mono">{lbl}</strong> ·{' '}
                        <span className="font-mono tabular-nums">
                          {formatIsoDateBR(p.vencimento)}
                        </span>
                      </span>
                      <span className="font-mono tabular-nums font-medium">
                        {formatBRL(getParcelaPrincipalSemEncargos(p))}
                      </span>
                    </li>
                  );
                })}
              </ul>
              <div className="pt-1.5 mt-1.5 border-t border-slate-100 flex items-center justify-between font-semibold text-slate-900">
                <span>Total selecionado</span>
                <span className="font-mono tabular-nums">{formatBRL(mergePreview.beforeTotal)}</span>
              </div>
            </div>

            <div className="p-3 bg-white border border-blue-200 rounded-lg space-y-1.5">
              <div className="text-[11px] font-bold uppercase tracking-wide text-blue-700">
                Depois (1 parcela consolidada)
              </div>
              <div className="text-slate-700 leading-relaxed">
                A série passará de{' '}
                <strong className="font-mono">{mergePreview.totalParcelasBefore}</strong> para{' '}
                <strong className="font-mono">{mergePreview.totalParcelasAfter}</strong>{' '}
                {mergePreview.totalParcelasAfter === 1 ? 'parcela' : 'parcelas'}.
              </div>
              <div className="flex items-center justify-between text-slate-700">
                <span>Novo valor consolidado</span>
                <strong className="font-mono tabular-nums text-blue-700">
                  {formatBRL(mergePreview.afterTotal)}
                </strong>
              </div>
              {Math.abs(mergePreview.diffAmount) >= 0.01 && (
                <div
                  className={`flex items-center justify-between font-medium ${
                    mergePreview.diffAmount < 0 ? 'text-emerald-700' : 'text-amber-700'
                  }`}
                >
                  <span>
                    {mergePreview.diffAmount < 0
                      ? 'Desconto na antecipação'
                      : 'Diferença a maior'}
                  </span>
                  <span className="font-mono tabular-nums">
                    {mergePreview.diffAmount < 0 ? '− ' : '+ '}
                    {formatBRL(Math.abs(mergePreview.diffAmount))}
                  </span>
                </div>
              )}
              <div className="text-[11px] text-slate-500 pt-1">
                Sequência segura: primeiro atualiza e confirma a parcela consolidada; só depois remove as absorvidas.
              </div>
            </div>
          </div>

          {/* Campos da parcela unificada (sem alteração de complemento) */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Novo Vencimento
              </label>
              <input
                type="date"
                value={mergeVencimento}
                min={minOpenDateIso || undefined}
                onChange={(e) => setMergeVencimento(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Valor Consolidado (R$)
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={mergeValorStr}
                onChange={(e) => setMergeValorStr(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Forma de Pagamento
              </label>
              <select
                value={mergeFormaPag}
                onChange={(e) => setMergeFormaPag(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                {FORMAS_PAGAMENTO.map((fp) => (
                  <option key={fp.id} value={fp.id}>
                    {fp.nome}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Conta Bancária
              </label>
              <select
                value={mergeContaBanco}
                onChange={(e) => setMergeContaBanco(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="">Padrão da despesa</option>
                {contasBancarias.map((cb) => (
                  <option key={cb.id} value={cb.id}>
                    {cb.descricao}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-700 mb-1">
              Código de Barras / Linha Digitável (Opcional)
            </label>
            <input
              type="text"
              value={mergeCodigoBarras}
              onChange={(e) => setMergeCodigoBarras(e.target.value)}
              placeholder="Deixe vazio para pagamento via Pix ou informe nova linha digitável"
              className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 font-mono"
            />
          </div>

          {!mergePreview.valid && mergePreview.error && (
            <div className="text-xs text-rose-700 font-medium flex items-center gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{mergePreview.error}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={busy}
              onClick={() => setShowMergePanel(false)}
              className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-200/70 rounded-lg cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={busy || !mergePreview.valid}
              onClick={handleConfirmMerge}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg disabled:opacity-50 cursor-pointer"
            >
              {busy ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Unificando...</span>
                </>
              ) : (
                <>
                  <Check className="w-3.5 h-3.5" />
                  <span>Confirmar Unificação</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Painel de Inclusão de Nova Parcela */}
      {showAddPanel && (
        <div className="mx-4 mt-3 p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Plus className="w-4 h-4 text-blue-600" />
              <span className="text-xs font-bold text-slate-900">
                Incluir Nova Parcela em Aberto
              </span>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => setShowAddPanel(false)}
              className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {!inPlaceAddEval.inPlaceAllowed && inPlaceAddEval.reason && (
            <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-lg text-[11px] text-amber-900 flex items-start gap-2">
              <Info className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
              <span className="leading-snug">{inPlaceAddEval.reason}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Vencimento
              </label>
              <input
                type="date"
                value={addVencimento}
                min={minOpenDateIso || undefined}
                onChange={(e) => setAddVencimento(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Valor (R$)
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={addValorStr}
                onChange={(e) => setAddValorStr(e.target.value)}
                placeholder="0.00"
                className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Forma de Pagamento
              </label>
              <select
                value={addFormaPag}
                onChange={(e) => setAddFormaPag(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                {FORMAS_PAGAMENTO.map((fp) => (
                  <option key={fp.id} value={fp.id}>
                    {fp.nome}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Conta Bancária
              </label>
              <select
                value={addContaBanco}
                onChange={(e) => setAddContaBanco(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="">Padrão da despesa</option>
                {contasBancarias.map((cb) => (
                  <option key={cb.id} value={cb.id}>
                    {cb.descricao}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {summary.qtdAbertas >= 1 && (
            <div className="space-y-1.5">
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={addKeepNotaLiquida}
                  onChange={(e) => setAddKeepNotaLiquida(e.target.checked)}
                  className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                <span>
                  Recalcular parcelas em aberto para manter o valor líquido da nota (
                  <strong className="font-mono tabular-nums">{formatBRL(summary.targetNota)}</strong>)
                </span>
              </label>

              {addKeepNotaLiquida && addRecalcPreview && (
                addRecalcPreview.valid ? (
                  addRecalcPreview.adjustments.length > 0 && (
                    <div className="p-2.5 bg-white border border-slate-200 rounded-lg text-[11px] text-slate-600 space-y-1">
                      <div className="font-semibold text-slate-700">
                        Prévia do recálculo nas parcelas em aberto existentes:
                      </div>
                      <div className="flex flex-wrap gap-x-4 gap-y-1">
                        {addRecalcPreview.adjustments.map((adj) => {
                          const lbl = visualLabels.get(adj.idParcela)?.shortLabel || `#${adj.idParcela}`;
                          return (
                            <span key={adj.idParcela} className="font-mono tabular-nums">
                              Parc. {lbl}: {formatBRL(adj.currentPrincipal)} →{' '}
                              <strong className="text-blue-700">{formatBRL(adj.newPrincipal)}</strong>
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  )
                ) : (
                  <div className="text-[11px] text-rose-700 font-medium flex items-center gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>{addRecalcPreview.error}</span>
                  </div>
                )
              )}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={busy}
              onClick={() => setShowAddPanel(false)}
              className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-200/70 rounded-lg cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={busy || Boolean(addKeepNotaLiquida && addRecalcPreview && !addRecalcPreview.valid)}
              onClick={handleConfirmAdd}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg disabled:opacity-50 cursor-pointer"
            >
              {busy ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Incluindo...</span>
                </>
              ) : (
                <>
                  <Check className="w-3.5 h-3.5" />
                  <span>Confirmar Inclusão</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Confirmação detalhada de Exclusão com Recálculo (quando há outras parcelas abertas) */}
      {confirmDeleteId && (
        <div className="mx-4 mt-3 p-3.5 bg-rose-50/70 border border-rose-200 rounded-xl space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-rose-900">
              Confirmar exclusão da parcela {visualLabels.get(confirmDeleteId)?.label || `#${confirmDeleteId}`}
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmDeleteId(null)}
              className="text-slate-400 hover:text-slate-600 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {summary.qtdAbertas >= 2 && (
            <div className="space-y-1.5">
              <label className="inline-flex items-center gap-2 text-xs text-slate-800 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={deleteKeepNotaLiquida}
                  onChange={(e) => setDeleteKeepNotaLiquida(e.target.checked)}
                  className="w-3.5 h-3.5 rounded border-slate-300 text-rose-600 focus:ring-rose-500"
                />
                <span>
                  Redistribuir saldo nas demais parcelas em aberto para manter o valor líquido da nota (
                  <strong className="font-mono tabular-nums">{formatBRL(summary.targetNota)}</strong>)
                </span>
              </label>

              {deleteKeepNotaLiquida && deleteRecalcPreview && (
                deleteRecalcPreview.valid ? (
                  <div className="p-2 bg-white border border-rose-200/80 rounded-lg text-[11px] text-slate-700 flex flex-wrap gap-x-4 gap-y-1">
                    {deleteRecalcPreview.adjustments.map((adj) => {
                      const lbl = visualLabels.get(adj.idParcela)?.shortLabel || `#${adj.idParcela}`;
                      return (
                        <span key={adj.idParcela} className="font-mono tabular-nums">
                          Parc. {lbl}: {formatBRL(adj.currentPrincipal)} →{' '}
                          <strong className="text-blue-700">{formatBRL(adj.newPrincipal)}</strong>
                        </span>
                      );
                    })}
                  </div>
                ) : (
                  <div className="text-[11px] text-rose-700 font-medium">
                    {deleteRecalcPreview.error}
                  </div>
                )
              )}
            </div>
          )}

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmDeleteId(null)}
              className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-200/70 rounded-lg cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={
                busy ||
                Boolean(
                  deleteKeepNotaLiquida &&
                    summary.qtdAbertas >= 2 &&
                    deleteRecalcPreview &&
                    !deleteRecalcPreview.valid
                )
              }
              onClick={() => handleConfirmDelete(confirmDeleteId)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-lg disabled:opacity-50 cursor-pointer"
            >
              {busy ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Processando...</span>
                </>
              ) : (
                <>
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Excluir parcela</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Tabela Compacta de Parcelas */}
      <div className="mt-3 overflow-x-auto">
        {loadingParcelas && sortedParcelas.length === 0 ? (
          <div className="px-4 py-6 flex items-center justify-center gap-2 text-xs text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
            <span>Carregando parcelas da despesa...</span>
          </div>
        ) : (
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-y border-slate-200 bg-slate-50/80 text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
                <th className="py-2 pl-3 pr-1 w-8">
                  <span className="sr-only">Selecionar</span>
                </th>
                <th className="py-2 px-2">Parcela</th>
                <th className="py-2 px-2">Vencimento</th>
                <th className="py-2 px-2 text-right">Valor</th>
                <th className="py-2 px-2">Pagamento</th>
                <th className="py-2 px-2">Situação</th>
                <th className="py-2 pl-2 pr-3 text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {sortedParcelas.map((p) => {
                const id = cleanParcelaNumericId(p.idParcela);
                const cls = classifications.get(id);
                const isEditable = Boolean(cls?.editable);
                const isCurrent = Boolean(currentParcelaId && id === currentParcelaId);
                const isEditing = editingParcelaId === id;
                const isChecked = validSelectedIds.includes(id);
                const vLabel = visualLabels.get(id)?.label || p.numParcela || '—';
                const principalVal = getParcelaPrincipalSemEncargos(p);
                const encargosVal = getParcelaEncargosAtraso(p);
                const formaLabel = getFormaPagamentoNome(
                  p.formaPagamento ?? despesa.formaPagamento
                ).replace(/^\d+\s*-\s*/, '');

                if (isEditing) {
                  return (
                    <tr key={id} className="bg-blue-50/60">
                      <td colSpan={7} className="p-3">
                        <div className="space-y-2.5">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-bold text-blue-900">
                              Editando parcela {vLabel}{' '}
                              <span className="font-mono text-slate-500 font-normal">(#{id})</span>
                            </span>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => setEditingParcelaId(null)}
                              className="text-slate-400 hover:text-slate-600 cursor-pointer"
                            >
                              <X className="w-4 h-4" />
                            </button>
                          </div>
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                            <div>
                              <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">
                                Vencimento
                              </label>
                              <input
                                type="date"
                                value={editVencimento}
                                min={minOpenDateIso || undefined}
                                onChange={(e) => setEditVencimento(e.target.value)}
                                className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded-lg font-mono tabular-nums"
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">
                                Valor Principal (R$)
                              </label>
                              <input
                                type="text"
                                inputMode="decimal"
                                value={editValorStr}
                                onChange={(e) => setEditValorStr(e.target.value)}
                                className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded-lg font-mono tabular-nums"
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">
                                Forma Pgto
                              </label>
                              <select
                                value={editFormaPag}
                                onChange={(e) => setEditFormaPag(e.target.value)}
                                className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                              >
                                {FORMAS_PAGAMENTO.map((fp) => (
                                  <option key={fp.id} value={fp.id}>
                                    {fp.nome}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div>
                              <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">
                                Conta Bancária
                              </label>
                              <select
                                value={editContaBanco}
                                onChange={(e) => setEditContaBanco(e.target.value)}
                                className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                              >
                                <option value="">Padrão</option>
                                {contasBancarias.map((cb) => (
                                  <option key={cb.id} value={cb.id}>
                                    {cb.descricao}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>

                          {summary.qtdAbertas >= 2 && (
                            <div className="space-y-1">
                              <label className="inline-flex items-center gap-2 text-[11px] text-slate-700 cursor-pointer select-none">
                                <input
                                  type="checkbox"
                                  checked={editKeepNotaLiquida}
                                  onChange={(e) => setEditKeepNotaLiquida(e.target.checked)}
                                  className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                                />
                                <span>
                                  Recalcular demais parcelas em aberto para manter o valor líquido da nota (
                                  <strong className="font-mono tabular-nums">
                                    {formatBRL(summary.targetNota)}
                                  </strong>
                                  )
                                </span>
                              </label>
                              {editKeepNotaLiquida && editRecalcPreview && (
                                editRecalcPreview.valid ? (
                                  editRecalcPreview.adjustments.some((a) => Math.abs(a.delta) >= 0.01) && (
                                    <div className="text-[11px] text-slate-600 flex flex-wrap gap-x-3 gap-y-0.5 pl-5">
                                      {editRecalcPreview.adjustments
                                        .filter((a) => Math.abs(a.delta) >= 0.01)
                                        .map((adj) => {
                                          const lbl =
                                            visualLabels.get(adj.idParcela)?.shortLabel ||
                                            `#${adj.idParcela}`;
                                          return (
                                            <span key={adj.idParcela} className="font-mono tabular-nums">
                                              Parc. {lbl}: {formatBRL(adj.currentPrincipal)} →{' '}
                                              <strong className="text-blue-700">
                                                {formatBRL(adj.newPrincipal)}
                                              </strong>
                                            </span>
                                          );
                                        })}
                                    </div>
                                  )
                                ) : (
                                  <div className="text-[11px] text-rose-700 font-medium pl-5">
                                    {editRecalcPreview.error}
                                  </div>
                                )
                              )}
                            </div>
                          )}

                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <input
                              type="text"
                              value={editCodigoBarras}
                              onChange={(e) => setEditCodigoBarras(e.target.value)}
                              placeholder="Código de barras / linha digitável (opcional)"
                              className="flex-1 min-w-[200px] px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg font-mono"
                            />
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => setEditingParcelaId(null)}
                                className="px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-200/70 rounded-lg cursor-pointer"
                              >
                                Cancelar
                              </button>
                              <button
                                type="button"
                                disabled={
                                  busy ||
                                  Boolean(
                                    editKeepNotaLiquida &&
                                      summary.qtdAbertas >= 2 &&
                                      editRecalcPreview &&
                                      !editRecalcPreview.valid
                                  )
                                }
                                onClick={() => handleSaveInlineEdit(p)}
                                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg disabled:opacity-50 cursor-pointer"
                              >
                                {busy ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Check className="w-3.5 h-3.5" />
                                )}
                                <span>Salvar parcela</span>
                              </button>
                            </div>
                          </div>
                        </div>
                      </td>
                    </tr>
                  );
                }

                return (
                  <tr
                    key={id}
                    className={`transition-colors ${
                      !isEditable
                        ? 'bg-slate-50/70 text-slate-500'
                        : isChecked
                          ? 'bg-blue-50/50'
                          : 'hover:bg-slate-50'
                    } ${isCurrent ? 'border-l-2 border-l-blue-600' : ''}`}
                  >
                    <td className="py-2.5 pl-3 pr-1">
                      {isEditable ? (
                        <input
                          type="checkbox"
                          checked={isChecked}
                          disabled={busy || summary.qtdAbertas < 2}
                          onChange={() => toggleSelectParcela(id)}
                          title={
                            summary.qtdAbertas < 2
                              ? 'São necessárias ao menos 2 parcelas em aberto para unificar'
                              : 'Selecionar parcela para unificação / antecipação'
                          }
                          className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer disabled:opacity-40"
                        />
                      ) : (
                        <span title={cls?.reason || 'Parcela protegida'}>
                          <Lock className="w-3.5 h-3.5 text-slate-400" />
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-2 whitespace-nowrap">
                      <span
                        className={`font-mono tabular-nums font-semibold ${
                          isEditable ? 'text-slate-900' : 'text-slate-500'
                        }`}
                      >
                        {vLabel}
                      </span>
                      {isCurrent && (
                        <span className="ml-1.5 text-[10px] font-semibold text-blue-700">
                          (atual)
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-2 whitespace-nowrap font-mono tabular-nums">
                      {formatIsoDateBR(p.vencimento) || '—'}
                    </td>
                    <td className="py-2.5 px-2 whitespace-nowrap text-right font-mono tabular-nums">
                      <div
                        className={`font-semibold ${
                          isEditable ? 'text-slate-900' : 'text-slate-500'
                        }`}
                      >
                        {formatBRL(principalVal)}
                      </div>
                      {encargosVal > 0 && (
                        <div className="text-[10px] text-amber-700 font-normal">
                          +{formatBRL(encargosVal)} juros/multa
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-2 whitespace-nowrap text-slate-600 max-w-[120px] truncate">
                      {formaLabel || '—'}
                    </td>
                    <td className="py-2.5 px-2 whitespace-nowrap">
                      {cls?.state === 'LIQUIDADA' ? (
                        <span
                          className="text-[11px] font-medium text-emerald-700"
                          title={cls.reason}
                        >
                          Liquidada{cls.dataLiquidacaoIso ? ` ${formatIsoDateBR(cls.dataLiquidacaoIso)}` : ''}
                        </span>
                      ) : cls?.state === 'PERIODO_FECHADO' ? (
                        <span
                          className="text-[11px] font-medium text-amber-700"
                          title={cls.reason}
                        >
                          Mês fechado
                        </span>
                      ) : cls?.state === 'EM_REMESSA' ? (
                        <span
                          className="text-[11px] font-medium text-amber-700"
                          title={cls.reason}
                        >
                          Em remessa
                        </span>
                      ) : (
                        <span className="text-[11px] font-medium text-slate-600">
                          Em aberto
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 pl-2 pr-3 whitespace-nowrap text-right">
                      {!isEditable ? (
                        <span
                          className="text-[11px] text-slate-400"
                          title={cls?.reason}
                        >
                          Bloqueada
                        </span>
                      ) : (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => startInlineEdit(p)}
                            title="Editar vencimento, valor ou forma de pagamento desta parcela"
                            className="p-1 text-slate-500 hover:text-blue-700 hover:bg-blue-50 rounded transition-colors cursor-pointer disabled:opacity-40"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={busy || sortedParcelas.length <= 1}
                            onClick={() => {
                              clearFeedback();
                              setEditingParcelaId(null);
                              setShowAddPanel(false);
                              setShowMergePanel(false);
                              setDeleteKeepNotaLiquida(summary.qtdAbertas >= 2);
                              setConfirmDeleteId(id);
                            }}
                            title={
                              sortedParcelas.length <= 1
                                ? 'Não é possível excluir a única parcela da despesa'
                                : 'Excluir esta parcela em aberto'
                            }
                            className="p-1 text-slate-500 hover:text-rose-700 hover:bg-rose-50 rounded transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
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
        )}
      </div>

      {/* Dica de rodapé discreta */}
      {summary.qtdAbertas >= 2 && validSelectedIds.length < 2 && !showMergePanel && (
        <div className="px-4 py-2 bg-slate-50/70 border-t border-slate-100 text-[11px] text-slate-500">
          Marque 2 ou mais parcelas em aberto para unificar ou antecipar em um único pagamento (ex.: Pix).
        </div>
      )}
    </div>
  );
};
