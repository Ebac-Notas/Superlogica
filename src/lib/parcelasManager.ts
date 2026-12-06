import { DespesaItem, DespesaParcelaResumo } from '../types';
import {
  parseClosingOrApiDateToIso,
  formatIsoDateBR,
  formatClosingMonthShort,
  getNextOpenDateIso,
  isDateInClosedPeriod,
  checkDateAgainstClosingPeriod,
} from './closingDateGuard';

/**
 * Política de numeração visual das parcelas na interface (estritamente visual — NUNCA altera o complemento da despesa).
 *
 * - 'visual_all_chronological': reflete dinamicamente a contagem real da série ativa (ex.: 3 parcelas viram "1 de 2" e "2 de 2"
 *   mesmo para a parcela já liquidada, espelhando o demonstrativo visual da Superlógica sem tocar no registro liquidado nem no complemento).
 * - 'visual_open_only': mantém o rótulo original nas parcelas liquidadas e reordena apenas as parcelas em aberto.
 *
 * Isolada aqui para poder ser ajustada ou revogada instantaneamente caso necessário.
 */
export type ParcelaVisualNumberingPolicy =
  | 'visual_all_chronological'
  | 'visual_open_only';

export const ACTIVE_PARCELA_NUMBERING_POLICY: ParcelaVisualNumberingPolicy =
  'visual_all_chronological';

export type ParcelaLockState =
  | 'LIQUIDADA'
  | 'PERIODO_FECHADO'
  | 'EM_REMESSA'
  | 'ABERTA_EDITAVEL';

export interface ParcelaClassification {
  idParcela: string;
  state: ParcelaLockState;
  editable: boolean;
  reason?: string;
  vencimentoIso: string;
  dataLiquidacaoIso: string;
  valorEfetivo: number;
}

export interface VisualParcelaLabel {
  idParcela: string;
  index: number;
  total: number;
  label: string;
  shortLabel: string;
}

export interface MergeParcelasPreview {
  valid: boolean;
  error?: string;
  survivingParcela?: DespesaParcelaResumo;
  absorbedParcelas: DespesaParcelaResumo[];
  selectedParcelas: DespesaParcelaResumo[];
  beforeTotal: number;
  afterTotal: number;
  diffAmount: number;
  totalParcelasBefore: number;
  totalParcelasAfter: number;
}

export const roundMoney2 = (n: number): number =>
  Math.round((n + Number.EPSILON) * 100) / 100;

export function cleanParcelaNumericId(val?: string | number | null): string {
  if (val === undefined || val === null) return '';
  return String(val).replace(/^[pd]_/, '').split('_')[0].trim();
}

/**
 * Ordena parcelas cronologicamente pelo vencimento (desempate por ID numérico da parcela).
 */
export function sortParcelasChronologically(
  parcelas: DespesaParcelaResumo[]
): DespesaParcelaResumo[] {
  return [...(parcelas || [])].sort((a, b) => {
    const aIso = parseClosingOrApiDateToIso(a.vencimento) || '9999-12-31';
    const bIso = parseClosingOrApiDateToIso(b.vencimento) || '9999-12-31';
    if (aIso !== bIso) return aIso.localeCompare(bIso);
    const aNum = Number(cleanParcelaNumericId(a.idParcela)) || 0;
    const bNum = Number(cleanParcelaNumericId(b.idParcela)) || 0;
    return aNum - bNum;
  });
}

/**
 * Verifica se há indicação de remessa bancária ativa para impedir divergência com CNAB enviado.
 */
export function hasActiveRemessaLock(
  remessaStatus?: string | null
): boolean {
  const status = String(remessaStatus || '').trim().toLowerCase();
  if (!status) return false;
  if (
    status.includes('cancel') ||
    status.includes('rejeit') ||
    status.includes('estorn') ||
    status.includes('erro') ||
    status === '0' ||
    status === 'nao' ||
    status === 'não'
  ) {
    return false;
  }
  return (
    status.includes('enviad') ||
    status.includes('process') ||
    status.includes('agend') ||
    status.includes('gerad') ||
    status.includes('remessa') ||
    status.includes('confirm') ||
    status.includes('autoriz')
  );
}

/**
 * Classifica o estado de segurança e imutabilidade de uma parcela individual.
 */
export function classifyParcela(
  parcela: DespesaParcelaResumo,
  closingDateIso?: string | null,
  remessaStatusMap?: Map<string, string>
): ParcelaClassification {
  const idParcela = cleanParcelaNumericId(parcela.idParcela);
  const vencimentoIso = parseClosingOrApiDateToIso(parcela.vencimento);
  const dataLiquidacaoIso = parseClosingOrApiDateToIso(parcela.dataLiquidacao);
  const isLiq = Boolean(parcela.liquidada || dataLiquidacaoIso);
  const valorEfetivo = roundMoney2(
    Number(parcela.valor ?? parcela.valorOriginal ?? 0)
  );

  if (isLiq) {
    return {
      idParcela,
      state: 'LIQUIDADA',
      editable: false,
      reason: dataLiquidacaoIso
        ? `Liquidada em ${formatIsoDateBR(dataLiquidacaoIso)}`
        : 'Parcela já liquidada',
      vencimentoIso,
      dataLiquidacaoIso,
      valorEfetivo,
    };
  }

  const closingIso = parseClosingOrApiDateToIso(closingDateIso);
  if (closingIso && vencimentoIso && vencimentoIso <= closingIso) {
    return {
      idParcela,
      state: 'PERIODO_FECHADO',
      editable: false,
      reason: `Período contábil fechado (${formatClosingMonthShort(closingIso)})`,
      vencimentoIso,
      dataLiquidacaoIso,
      valorEfetivo,
    };
  }

  const remessaStatus = remessaStatusMap?.get(idParcela);
  if (hasActiveRemessaLock(remessaStatus)) {
    return {
      idParcela,
      state: 'EM_REMESSA',
      editable: false,
      reason: `Vinculada a remessa bancária (${remessaStatus})`,
      vencimentoIso,
      dataLiquidacaoIso,
      valorEfetivo,
    };
  }

  return {
    idParcela,
    state: 'ABERTA_EDITAVEL',
    editable: true,
    vencimentoIso,
    dataLiquidacaoIso,
    valorEfetivo,
  };
}

/**
 * Calcula rótulos estritamente visuais para exibição das parcelas (ex.: "1 de 2", "2 de 2").
 * NUNCA altera complemento/histórico de nenhuma despesa ou parcela.
 */
export function computeVisualParcelaLabels(
  parcelas: DespesaParcelaResumo[],
  policy: ParcelaVisualNumberingPolicy = ACTIVE_PARCELA_NUMBERING_POLICY
): Map<string, VisualParcelaLabel> {
  const sorted = sortParcelasChronologically(parcelas);
  const total = sorted.length;
  const result = new Map<string, VisualParcelaLabel>();

  if (policy === 'visual_all_chronological') {
    sorted.forEach((p, idx) => {
      const id = cleanParcelaNumericId(p.idParcela) || String(idx);
      const pos = idx + 1;
      result.set(id, {
        idParcela: id,
        index: pos,
        total,
        label: `${pos} de ${total}`,
        shortLabel: `${pos}/${total}`,
      });
    });
    return result;
  }

  // Política alternativa ('visual_open_only'): preserva o rótulo das liquidadas e reordena somente as abertas
  let openCursor = 0;
  const lockedCount = sorted.filter((p) => Boolean(p.liquidada || parseClosingOrApiDateToIso(p.dataLiquidacao))).length;
  sorted.forEach((p, idx) => {
    const id = cleanParcelaNumericId(p.idParcela) || String(idx);
    const isLiq = Boolean(p.liquidada || parseClosingOrApiDateToIso(p.dataLiquidacao));
    if (isLiq) {
      const parsedNum = String(p.numParcela || '').trim();
      const match = parsedNum.match(/^(\d+)\s*(?:\/|de)\s*(\d+)$/i);
      const origPos = match ? Number(match[1]) : idx + 1;
      const origTot = match ? Number(match[2]) : total;
      result.set(id, {
        idParcela: id,
        index: origPos,
        total: origTot,
        label: `${origPos} de ${origTot}`,
        shortLabel: `${origPos}/${origTot}`,
      });
    } else {
      openCursor += 1;
      const pos = lockedCount + openCursor;
      result.set(id, {
        idParcela: id,
        index: pos,
        total,
        label: `${pos} de ${total}`,
        shortLabel: `${pos}/${total}`,
      });
    }
  });

  return result;
}

/**
 * Valida edição individual de uma parcela em aberto.
 */
export function validateParcelaIndividualEdit(
  parcela: DespesaParcelaResumo,
  draft: { vencimento: string; valor: number },
  closingDateIso?: string | null,
  remessaStatusMap?: Map<string, string>
): string | null {
  const cls = classifyParcela(parcela, closingDateIso, remessaStatusMap);
  if (!cls.editable) {
    return cls.reason || 'Esta parcela está bloqueada para edição.';
  }
  if (!Number.isFinite(draft.valor) || draft.valor <= 0) {
    return 'Informe um valor válido maior que zero para a parcela.';
  }
  const vencIso = parseClosingOrApiDateToIso(draft.vencimento);
  if (!vencIso) {
    return 'Informe uma data de vencimento válida.';
  }
  const closedErr = checkDateAgainstClosingPeriod(
    vencIso,
    closingDateIso,
    'o novo vencimento da parcela'
  );
  if (closedErr) return closedErr;
  return null;
}

/**
 * Valida exclusão de uma parcela em aberto (garante mínimo de 1 parcela restante na série).
 */
export function validateParcelaDeletion(
  allParcelas: DespesaParcelaResumo[],
  targetIdParcela: string,
  closingDateIso?: string | null,
  remessaStatusMap?: Map<string, string>
): string | null {
  const cleanTarget = cleanParcelaNumericId(targetIdParcela);
  if (allParcelas.length <= 1) {
    return 'Não é possível excluir a única parcela da despesa por aqui. Para remover todo o lançamento, utilize a exclusão da despesa.';
  }
  const target = allParcelas.find(
    (p) => cleanParcelaNumericId(p.idParcela) === cleanTarget
  );
  if (!target) {
    return 'Parcela não localizada na série atual.';
  }
  const cls = classifyParcela(target, closingDateIso, remessaStatusMap);
  if (!cls.editable) {
    return cls.reason || 'Esta parcela está protegida e não pode ser excluída.';
  }
  return null;
}

/**
 * Monta e valida o plano de unificação / antecipação de 2+ parcelas em aberto (ex.: Pix único).
 * Nunca cria nem sobrescreve complemento da despesa.
 */
export function buildMergeParcelasPreview(
  allParcelas: DespesaParcelaResumo[],
  selectedIds: string[],
  targetDraft: { vencimento: string; valorFinal: number },
  closingDateIso?: string | null,
  remessaStatusMap?: Map<string, string>
): MergeParcelasPreview {
  const sortedAll = sortParcelasChronologically(allParcelas);
  const selectedSet = new Set(selectedIds.map((id) => cleanParcelaNumericId(id)).filter(Boolean));
  const selectedParcelas = sortedAll.filter((p) =>
    selectedSet.has(cleanParcelaNumericId(p.idParcela))
  );

  const beforeTotal = roundMoney2(
    selectedParcelas.reduce(
      (acc, p) => acc + Math.max(0, Number(p.valor ?? p.valorOriginal ?? 0)),
      0
    )
  );
  const afterTotal = roundMoney2(Math.max(0, Number(targetDraft.valorFinal || 0)));
  const diffAmount = roundMoney2(afterTotal - beforeTotal);

  if (selectedParcelas.length < 2) {
    return {
      valid: false,
      error: 'Selecione pelo menos 2 parcelas em aberto para unificar.',
      absorbedParcelas: [],
      selectedParcelas,
      beforeTotal,
      afterTotal,
      diffAmount,
      totalParcelasBefore: sortedAll.length,
      totalParcelasAfter: sortedAll.length,
    };
  }

  for (const p of selectedParcelas) {
    const cls = classifyParcela(p, closingDateIso, remessaStatusMap);
    if (!cls.editable) {
      return {
        valid: false,
        error: `Parcela #${cls.idParcela} não pode participar da unificação: ${cls.reason}.`,
        absorbedParcelas: [],
        selectedParcelas,
        beforeTotal,
        afterTotal,
        diffAmount,
        totalParcelasBefore: sortedAll.length,
        totalParcelasAfter: sortedAll.length,
      };
    }
  }

  if (!Number.isFinite(targetDraft.valorFinal) || targetDraft.valorFinal <= 0) {
    return {
      valid: false,
      error: 'Informe um valor final válido maior que zero para a parcela unificada.',
      survivingParcela: selectedParcelas[0],
      absorbedParcelas: selectedParcelas.slice(1),
      selectedParcelas,
      beforeTotal,
      afterTotal,
      diffAmount,
      totalParcelasBefore: sortedAll.length,
      totalParcelasAfter: sortedAll.length - (selectedParcelas.length - 1),
    };
  }

  const vencIso = parseClosingOrApiDateToIso(targetDraft.vencimento);
  if (!vencIso) {
    return {
      valid: false,
      error: 'Informe a data de vencimento da parcela unificada.',
      survivingParcela: selectedParcelas[0],
      absorbedParcelas: selectedParcelas.slice(1),
      selectedParcelas,
      beforeTotal,
      afterTotal,
      diffAmount,
      totalParcelasBefore: sortedAll.length,
      totalParcelasAfter: sortedAll.length - (selectedParcelas.length - 1),
    };
  }

  const closedErr = checkDateAgainstClosingPeriod(
    vencIso,
    closingDateIso,
    'o vencimento da parcela unificada'
  );
  if (closedErr) {
    return {
      valid: false,
      error: closedErr,
      survivingParcela: selectedParcelas[0],
      absorbedParcelas: selectedParcelas.slice(1),
      selectedParcelas,
      beforeTotal,
      afterTotal,
      diffAmount,
      totalParcelasBefore: sortedAll.length,
      totalParcelasAfter: sortedAll.length - (selectedParcelas.length - 1),
    };
  }

  const survivingParcela = selectedParcelas[0];
  const absorbedParcelas = selectedParcelas.slice(1);

  return {
    valid: true,
    survivingParcela,
    absorbedParcelas,
    selectedParcelas,
    beforeTotal,
    afterTotal,
    diffAmount,
    totalParcelasBefore: sortedAll.length,
    totalParcelasAfter: sortedAll.length - absorbedParcelas.length,
  };
}

/**
 * Sugere a próxima data de vencimento (+1 mês após a última parcela), sempre respeitando o fechamento contábil.
 */
export function suggestNextParcelaVencimento(
  allParcelas: DespesaParcelaResumo[],
  closingDateIso?: string | null
): string {
  const sorted = sortParcelasChronologically(allParcelas);
  const lastIso =
    sorted.length > 0
      ? parseClosingOrApiDateToIso(sorted[sorted.length - 1].vencimento)
      : '';
  const minOpenIso = getNextOpenDateIso(closingDateIso);

  let suggested = '';
  if (lastIso) {
    const [y, m, d] = lastIso.split('-').map(Number);
    const nextMonth = new Date(y, m, 1); // m is already 1-indexed -> next month day 1
    const maxDay = new Date(nextMonth.getFullYear(), nextMonth.getMonth() + 1, 0).getDate();
    const targetDay = Math.min(d, maxDay);
    suggested = `${nextMonth.getFullYear()}-${String(nextMonth.getMonth() + 1).padStart(2, '0')}-${String(targetDay).padStart(2, '0')}`;
  } else {
    const now = new Date();
    suggested = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }

  if (minOpenIso && suggested < minOpenIso) {
    return minOpenIso;
  }
  return suggested;
}

/**
 * Avalia se uma nova parcela pode ser incluída diretamente no cabeçalho da série (PUT despesas/index com DESPESA_PARCELA[])
 * ou se deve ser criada como lançamento complementar vinculado para não tocar em histórico liquidado/fechado.
 */
export function evaluateInPlaceParcelaAddition(
  despesa: Pick<DespesaItem, 'dataDespesa' | 'vencimento'>,
  allParcelas: DespesaParcelaResumo[],
  closingDateIso?: string | null
): { inPlaceAllowed: boolean; reason?: string } {
  const anyLiquidated = allParcelas.some((p) =>
    Boolean(p.liquidada || parseClosingOrApiDateToIso(p.dataLiquidacao))
  );
  if (anyLiquidated) {
    return {
      inPlaceAllowed: false,
      reason:
        'A série já possui parcela(s) liquidada(s). A nova parcela será criada como lançamento complementar vinculado em mês aberto, mantendo o histórico liquidado intacto.',
    };
  }

  const closingIso = parseClosingOrApiDateToIso(closingDateIso);
  if (closingIso) {
    const anyClosedParcela = allParcelas.some((p) =>
      isDateInClosedPeriod(p.vencimento, closingIso)
    );
    if (anyClosedParcela) {
      return {
        inPlaceAllowed: false,
        reason: `Há parcela(s) dentro do período fechado (${formatClosingMonthShort(closingIso)}). A nova parcela será criada como lançamento complementar vinculado em mês aberto.`,
      };
    }

    const parentEmissionIso = parseClosingOrApiDateToIso(
      despesa.dataDespesa || despesa.vencimento
    );
    if (parentEmissionIso && parentEmissionIso <= closingIso) {
      return {
        inPlaceAllowed: false,
        reason: `A emissão original (${formatIsoDateBR(parentEmissionIso)}) pertence a período fechado (${formatClosingMonthShort(closingIso)}). A nova parcela será criada como lançamento complementar vinculado em mês aberto.`,
      };
    }
  }

  return { inPlaceAllowed: true };
}

// ============================================================================
// RECÁLCULO DAS PARCELAS EM ABERTO PARA RESPEITAR O VALOR LÍQUIDO DA NOTA
// (Excluindo juros e multas por atraso)
// ============================================================================

/**
 * Retorna os encargos por atraso (juros + multa) da parcela.
 */
export function getParcelaEncargosAtraso(parcela: DespesaParcelaResumo): number {
  const juros = Math.max(0, Number(parcela.valorJuros || 0));
  const multa = Math.max(0, Number(parcela.valorMulta || 0));
  return roundMoney2(juros + multa);
}

/**
 * Retorna o valor principal da parcela sem multas e juros por atraso.
 * Mantém eventual desconto comercial refletido quando não há valorOriginal separado,
 * mas nunca conta juros/multas de atraso como parte do valor líquido da nota.
 */
export function getParcelaPrincipalSemEncargos(parcela: DespesaParcelaResumo): number {
  const orig = Number(parcela.valorOriginal ?? 0);
  if (Number.isFinite(orig) && orig > 0) {
    return roundMoney2(orig);
  }
  const encargos = getParcelaEncargosAtraso(parcela);
  const rawVal = Math.max(0, Number(parcela.valor || 0));
  const principal = roundMoney2(Math.max(0, rawVal - encargos));
  return principal > 0 ? principal : roundMoney2(rawVal);
}

/**
 * Determina o Valor Líquido Alvo da Nota (descontando retenções retidas quando houver valorTotalNf,
 * ou usando a soma principal das parcelas sem juros/multas de atraso).
 */
export function computeValorLiquidoNotaAlvo(
  despesa: Pick<DespesaItem, 'valorTotalNf' | 'valorTotalDespesa' | 'valorOriginal' | 'valor'>,
  parcelas: DespesaParcelaResumo[],
  totalImpostosRetidos = 0
): number {
  const nfBruta = Number(despesa.valorTotalNf || 0);
  const retidos = Math.max(0, Number(totalImpostosRetidos || 0));
  if (Number.isFinite(nfBruta) && nfBruta > 0) {
    const liqNf = roundMoney2(Math.max(0, nfBruta - retidos));
    if (liqNf > 0) return liqNf;
  }

  if (parcelas && parcelas.length > 0) {
    const sumPrincipal = roundMoney2(
      parcelas.reduce((acc, p) => acc + getParcelaPrincipalSemEncargos(p), 0)
    );
    if (sumPrincipal > 0) return sumPrincipal;
  }

  const totalDesp = Number(despesa.valorTotalDespesa || despesa.valorOriginal || despesa.valor || 0);
  return roundMoney2(Math.max(0, totalDesp));
}

/**
 * Distribui um montante em N parcelas iguais com ajuste exato de centavos na última parcela.
 */
export function distributeAmountAcrossCount(totalAmount: number, count: number): number[] {
  if (count <= 0) return [];
  const safeTotal = roundMoney2(Math.max(0, totalAmount));
  if (count === 1) return [safeTotal];

  const base = Math.floor((safeTotal / count) * 100) / 100;
  const values: number[] = [];
  let running = 0;
  for (let i = 0; i < count; i++) {
    if (i === count - 1) {
      values.push(roundMoney2(Math.max(0, safeTotal - running)));
    } else {
      values.push(roundMoney2(base));
      running = roundMoney2(running + base);
    }
  }
  return values;
}

export interface ParcelaRecalcAdjustment {
  idParcela: string;
  vencimento: string;
  currentPrincipal: number;
  newPrincipal: number;
  delta: number;
  formaPagamento?: string;
  idContaBancaria?: string;
  codigoBarras?: string;
}

export interface OpenParcelasRecalcPlan {
  valid: boolean;
  error?: string;
  targetNotaLiquida: number;
  lockedPrincipalTotal: number;
  fixedPrincipalTotal: number;
  remainingForRedistribution: number;
  adjustments: ParcelaRecalcAdjustment[];
  newParcelaSuggestedValue?: number;
}

/**
 * Calcula o plano exato de recálculo das parcelas em aberto para que a soma principal da série
 * (excluindo juros e multas por atraso) respeite rigorosamente o Valor Líquido da Nota.
 *
 * Suporta:
 * - Recálculo geral de todas as parcelas em aberto (sem exclusão/inclusão)
 * - Exclusão de 1 parcela em aberto (`excludeParcelaId`)
 * - Edição fixa de 1 parcela em aberto (`fixedOpenOverrides`: redistribui o saldo entre as demais abertas)
 * - Inclusão de 1 nova parcela em aberto (`includeNewParcela: true` com valor opcional fixo ou automático)
 */
export function computeOpenParcelasRecalculationPlan(params: {
  allParcelas: DespesaParcelaResumo[];
  targetNotaLiquida: number;
  closingDateIso?: string | null;
  remessaStatusMap?: Map<string, string>;
  excludeParcelaId?: string;
  fixedOpenOverrides?: Record<string, number>;
  includeNewParcela?: boolean;
  newParcelaFixedValue?: number;
}): OpenParcelasRecalcPlan {
  const sorted = sortParcelasChronologically(params.allParcelas);
  const targetNotaLiquida = roundMoney2(Math.max(0, params.targetNotaLiquida));
  const excludeId = cleanParcelaNumericId(params.excludeParcelaId);
  const overrides = params.fixedOpenOverrides || {};

  let lockedPrincipalTotal = 0;
  let fixedPrincipalTotal = 0;
  const redistributableOpen: DespesaParcelaResumo[] = [];

  for (const p of sorted) {
    const id = cleanParcelaNumericId(p.idParcela);
    if (excludeId && id === excludeId) continue;

    const cls = classifyParcela(p, params.closingDateIso, params.remessaStatusMap);
    const principal = getParcelaPrincipalSemEncargos(p);

    if (!cls.editable) {
      lockedPrincipalTotal = roundMoney2(lockedPrincipalTotal + principal);
    } else if (Object.prototype.hasOwnProperty.call(overrides, id)) {
      const fixedVal = roundMoney2(Math.max(0, Number(overrides[id] || 0)));
      fixedPrincipalTotal = roundMoney2(fixedPrincipalTotal + fixedVal);
    } else {
      redistributableOpen.push(p);
    }
  }

  const hasNewFixed =
    Boolean(params.includeNewParcela) &&
    typeof params.newParcelaFixedValue === 'number' &&
    Number.isFinite(params.newParcelaFixedValue) &&
    params.newParcelaFixedValue > 0;

  if (hasNewFixed) {
    fixedPrincipalTotal = roundMoney2(fixedPrincipalTotal + roundMoney2(params.newParcelaFixedValue!));
  }

  const remainingForRedistribution = roundMoney2(
    targetNotaLiquida - lockedPrincipalTotal - fixedPrincipalTotal
  );

  const dynamicSlotsCount =
    redistributableOpen.length + (params.includeNewParcela && !hasNewFixed ? 1 : 0);

  if (dynamicSlotsCount === 0) {
    const residualDiff = Math.abs(remainingForRedistribution);
    if (residualDiff >= 0.01) {
      return {
        valid: false,
        error:
          remainingForRedistribution < 0
            ? `O valor excede o líquido da nota em R$ ${Math.abs(remainingForRedistribution).toFixed(2).replace('.', ',')} e não há outras parcelas em aberto para absorver a diferença.`
            : `Resta um saldo de R$ ${remainingForRedistribution.toFixed(2).replace('.', ',')} sem parcelas em aberto disponíveis para redistribuição.`,
        targetNotaLiquida,
        lockedPrincipalTotal,
        fixedPrincipalTotal,
        remainingForRedistribution,
        adjustments: [],
      };
    }
    return {
      valid: true,
      targetNotaLiquida,
      lockedPrincipalTotal,
      fixedPrincipalTotal,
      remainingForRedistribution: 0,
      adjustments: [],
      newParcelaSuggestedValue: hasNewFixed ? roundMoney2(params.newParcelaFixedValue!) : undefined,
    };
  }

  const minRequired = roundMoney2(dynamicSlotsCount * 0.01);
  if (remainingForRedistribution < minRequired) {
    return {
      valid: false,
      error: `O saldo restante para as parcelas em aberto (R$ ${remainingForRedistribution.toFixed(2).replace('.', ',')}) é insuficiente para distribuir entre ${dynamicSlotsCount} ${dynamicSlotsCount === 1 ? 'parcela' : 'parcelas'} mantendo o valor líquido da nota.`,
      targetNotaLiquida,
      lockedPrincipalTotal,
      fixedPrincipalTotal,
      remainingForRedistribution,
      adjustments: [],
    };
  }

  const distributed = distributeAmountAcrossCount(remainingForRedistribution, dynamicSlotsCount);
  const adjustments: ParcelaRecalcAdjustment[] = redistributableOpen.map((p, idx) => {
    const id = cleanParcelaNumericId(p.idParcela);
    const currentPrincipal = getParcelaPrincipalSemEncargos(p);
    const newPrincipal = distributed[idx];
    return {
      idParcela: id,
      vencimento: parseClosingOrApiDateToIso(p.vencimento),
      currentPrincipal,
      newPrincipal,
      delta: roundMoney2(newPrincipal - currentPrincipal),
      formaPagamento: p.formaPagamento,
      idContaBancaria: p.idContaBancaria,
      codigoBarras: p.codigoBarras,
    };
  });

  const newParcelaSuggestedValue = params.includeNewParcela
    ? hasNewFixed
      ? roundMoney2(params.newParcelaFixedValue!)
      : distributed[distributed.length - 1]
    : undefined;

  return {
    valid: true,
    targetNotaLiquida,
    lockedPrincipalTotal,
    fixedPrincipalTotal,
    remainingForRedistribution,
    adjustments,
    newParcelaSuggestedValue,
  };
}

