import React from 'react';
import {
  CheckCircle2,
  Clock,
  Calendar,
  Building2,
  Landmark,
  Tag,
  Wallet,
  Lock,
  Undo2,
  Eye,
  Loader2,
  Edit2,
  Copy,
  Trash2,
} from 'lucide-react';
import { DespesaItem } from '../../types';
import { normalizeSuperlogicaDateToIso } from '../../lib/superlogica';
import { getDespesaClosedPeriodBlockReason } from '../../lib/closingDateGuard';
import { getDespesaOrigemGrupo, getOrigemDisplayMeta } from './expenseListHelpers';
import {
  StatusSidebar,
  SoftBadge,
  ActionIconButton,
  SemanticStatus,
} from '../ui/DesignSystem';

const BRL_FORMATTER = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
});

const formatCurrency = (val: number) => BRL_FORMATTER.format(val || 0);

const formatDate = (dateStr?: string) => {
  if (!dateStr) return '-';
  const iso = normalizeSuperlogicaDateToIso(dateStr);
  if (!iso) return dateStr;
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
};

const formatShortDayMonth = (dateStr?: string) => {
  if (!dateStr) return '';
  const iso = normalizeSuperlogicaDateToIso(dateStr);
  if (!iso) return '';
  const [, m, d] = iso.split('-');
  return `${d}/${m}`;
};

const formatCleanFormaPagamento = (formaNome?: string) => {
  if (!formaNome) return '—';
  const cleaned = formaNome.replace(/^\s*\d+\s*[-–—]\s*/, '').trim();
  return cleaned || formaNome;
};

const parseSafeDate = (str?: string) => {
  if (!str) return null;
  const iso = normalizeSuperlogicaDateToIso(str);
  if (!iso) return null;
  const t = new Date(`${iso}T12:00:00`).getTime();
  return Number.isNaN(t) ? null : t;
};

const cleanNumericId = (val?: string | number) =>
  String(val || '')
    .replace(/^[pd]_/, '')
    .split('_')[0]
    .trim();

export interface ExpenseTableRowProps {
  despesa: DespesaItem;
  rowKey: string;
  isChecked: boolean;
  todayStart: number;
  rowCondoNome: string;
  effectiveNumParcela: string | null;
  rowClosingIso: string | null;
  isLoadingEdit: boolean;
  isLoadingDuplicate: boolean;
  isDeleting: boolean;
  hasDuplicateHandler: boolean;
  onToggleSelect: (rowKey: string) => void;
  onOpenRecorrencia: (despesa: DespesaItem) => void;
  onOpenOrigem: (despesa: DespesaItem) => void;
  onToggleLiquidada: (despesa: DespesaItem) => void;
  onView: (despesa: DespesaItem) => void;
  onEdit: (despesa: DespesaItem) => void;
  onDuplicate: (despesa: DespesaItem) => void;
  onDelete: (despesa: DespesaItem) => void;
}

export const ExpenseTableRow: React.FC<ExpenseTableRowProps> = React.memo(
  ({
    despesa,
    rowKey,
    isChecked,
    todayStart,
    rowCondoNome,
    effectiveNumParcela,
    rowClosingIso,
    isLoadingEdit,
    isLoadingDuplicate,
    isDeleting,
    hasDuplicateHandler,
    onToggleSelect,
    onOpenRecorrencia,
    onOpenOrigem,
    onToggleLiquidada,
    onView,
    onEdit,
    onDuplicate,
    onDelete,
  }) => {
    const vTime = parseSafeDate(despesa.vencimento);
    const isOverdue = !despesa.liquidada && vTime !== null && vTime < todayStart;
    const isDueSoon =
      !despesa.liquidada &&
      !isOverdue &&
      vTime !== null &&
      vTime <= todayStart + 3 * 24 * 60 * 60 * 1000;

    const semanticStatus: SemanticStatus = despesa.liquidada
      ? 'liquidada'
      : isOverdue
        ? 'atrasada'
        : isDueSoon
          ? 'pendente'
          : 'a_vencer';

    const cleanForma = formatCleanFormaPagamento(despesa.formaPagamentoNome);

    const rec = despesa.recorrente;
    let recLabel = '';
    let recVariant: 'info' | 'warning' | 'purple' | 'neutral' = 'neutral';
    if (rec === 'recorrente_fixa') {
      recLabel = 'Recorrente Fixa';
      recVariant = 'info';
    } else if (rec === 'recorrente_variavel') {
      recLabel = 'Recorrente Variável';
      recVariant = 'info';
    } else if (rec === 'sindico') {
      recLabel = 'Recorrente Síndico';
      recVariant = 'purple';
    } else if (rec === 'extraordinaria') {
      recLabel = 'Não Recorrente';
      recVariant = 'warning';
    }

    const categoriaSubtext = [despesa.contaContabil, despesa.descricaoConta]
      .filter(Boolean)
      .join(' · ');

    const descriptionLine = [despesa.complemento?.trim(), categoriaSubtext]
      .filter(Boolean)
      .join(' · ');

    const formaContaFull = despesa.descricaoContaBancaria
      ? `${cleanForma} · ${despesa.descricaoContaBancaria}`
      : cleanForma;

    const origemGrupo = getDespesaOrigemGrupo(despesa);
    const { label: origemLabel, variant: origemVariant } = getOrigemDisplayMeta(origemGrupo.id);
    const isDespesaEmAberto =
      !despesa.liquidada && !(despesa.dataLiquidacao && despesa.dataLiquidacao !== '0000-00-00');
    const editBlockedMsg = getDespesaClosedPeriodBlockReason(despesa, rowClosingIso, 'editar');
    const estornoBlockedMsg = despesa.liquidada
      ? getDespesaClosedPeriodBlockReason(despesa, rowClosingIso, 'estornar')
      : null;
    const deleteBlockedMsg = despesa.liquidada
      ? 'Despesa liquidada não pode ser excluída. Estorne a liquidação primeiro.'
      : getDespesaClosedPeriodBlockReason(despesa, rowClosingIso, 'excluir');
    const canChangeOrigem = isDespesaEmAberto && !editBlockedMsg;

    return (
      <tr
        className={`cv-auto-row group/row border-b border-slate-100 last:border-b-0 ${
          isChecked ? 'bg-blue-50/45' : 'bg-white hover:bg-slate-50/70'
        }`}
      >
        {/* Coluna 1: Checkbox + Barra Lateral de Status 4px */}
        <td className="relative py-4 pl-4 pr-2 align-middle">
          <StatusSidebar status={semanticStatus} />
          <input
            type="checkbox"
            checked={isChecked}
            onChange={() => onToggleSelect(rowKey)}
            aria-label={`Selecionar ${despesa.fornecedor}`}
            className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-2 focus:ring-blue-500/30 cursor-pointer"
          />
        </td>

        {/* Coluna 2: Tag de Status */}
        <td className="py-4 px-2 align-middle whitespace-nowrap">
          {despesa.liquidada ? (
            <SoftBadge variant="success" icon={<CheckCircle2 className="w-3.5 h-3.5" />}>
              Liquidada
              {despesa.dataLiquidacao ? ` (${formatShortDayMonth(despesa.dataLiquidacao)})` : ''}
            </SoftBadge>
          ) : isOverdue ? (
            <SoftBadge variant="danger" icon={<Clock className="w-3.5 h-3.5" />}>
              Em atraso
            </SoftBadge>
          ) : isDueSoon ? (
            <SoftBadge variant="warning" icon={<Clock className="w-3.5 h-3.5" />}>
              Pendente
            </SoftBadge>
          ) : (
            <SoftBadge variant="neutral" icon={<Calendar className="w-3.5 h-3.5" />}>
              A vencer
            </SoftBadge>
          )}
        </td>

        {/* Coluna 3: Fornecedor & Descrição */}
        <td className="py-4 px-3 align-middle min-w-[210px] max-w-[380px]">
          <div className="flex flex-wrap items-center gap-1.5">
            {rowCondoNome && (
              <SoftBadge
                variant="info"
                shape="rounded"
                icon={<Building2 className="w-3 h-3" />}
                className="text-[11px] px-1.5 py-0 max-w-[190px] truncate"
              >
                {rowCondoNome}
              </SoftBadge>
            )}

            <span className="text-[13px] sm:text-[14px] font-semibold text-slate-900 leading-snug">
              {despesa.fornecedor}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 mt-1">
            {recLabel ? (
              <button
                type="button"
                onClick={() => onOpenRecorrencia(despesa)}
                title="Clique para alterar o tipo de recorrência"
                className="cursor-pointer hover:opacity-80"
              >
                <SoftBadge
                  variant={recVariant}
                  shape="rounded"
                  className="text-[11px] px-2 py-0.5 border-transparent"
                >
                  {recLabel}
                </SoftBadge>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onOpenRecorrencia(despesa)}
                title="Clique para definir recorrência"
                className="opacity-0 group-hover/row:opacity-100 focus:opacity-100 text-[11px] text-slate-400 hover:text-slate-600 px-1.5 py-0.5 rounded border border-dashed border-slate-300 cursor-pointer"
              >
                + Tipo
              </button>
            )}

            {effectiveNumParcela && (
              <SoftBadge
                variant="purple"
                shape="rounded"
                title="Parcela do lançamento"
                className="text-[11px] px-1.5 py-0.5 border-transparent"
              >
                {effectiveNumParcela}
              </SoftBadge>
            )}
          </div>

          {descriptionLine && (
            <p className="text-xs text-slate-500 mt-1 line-clamp-1" title={descriptionLine}>
              {descriptionLine}
            </p>
          )}
        </td>

        {/* Coluna 4: VALOR */}
        <td className="py-4 px-2.5 align-middle text-right whitespace-nowrap">
          <div className="text-[13px] sm:text-[14px] font-semibold text-slate-900 tabular-nums">
            {formatCurrency(despesa.valor)}
          </div>
          {((despesa.valorDesconto ?? 0) > 0 ||
            (despesa.valorJuros ?? 0) > 0 ||
            (despesa.valorMulta ?? 0) > 0) && (
            <div className="flex flex-wrap justify-end gap-x-2 gap-y-0.5 text-[11px] tabular-nums mt-0.5">
              {(despesa.valorDesconto ?? 0) > 0 && (
                <span className="text-emerald-600 font-medium">
                  Desc -{formatCurrency(despesa.valorDesconto!)}
                </span>
              )}
              {(despesa.valorJuros ?? 0) > 0 && (
                <span className="text-amber-600 font-medium">
                  Juros +{formatCurrency(despesa.valorJuros!)}
                </span>
              )}
              {(despesa.valorMulta ?? 0) > 0 && (
                <span className="text-rose-600 font-medium">
                  Multa +{formatCurrency(despesa.valorMulta!)}
                </span>
              )}
            </div>
          )}
        </td>

        {/* Coluna 5: Documento */}
        <td className="py-4 px-2.5 align-middle text-xs text-slate-600 whitespace-nowrap tabular-nums">
          {despesa.numeroDocumento ? (
            <span>Doc: {despesa.numeroDocumento}</span>
          ) : (
            <span className="text-slate-300">—</span>
          )}
        </td>

        {/* Coluna 6: Vencimento */}
        <td className="py-4 px-2.5 align-middle text-xs whitespace-nowrap tabular-nums">
          <span className={isOverdue ? 'text-[#B91C1C] font-medium' : 'text-slate-600'}>
            {formatDate(despesa.vencimento)}
          </span>
        </td>

        {/* Coluna 7: Forma, Conta & Origem */}
        <td className="py-4 px-2.5 align-middle text-xs max-w-[210px]">
          <div className="truncate" title={formaContaFull}>
            <span className="font-medium text-slate-700">{cleanForma}</span>
            {despesa.descricaoContaBancaria && (
              <span className="text-slate-400"> · {despesa.descricaoContaBancaria}</span>
            )}
          </div>
          <div className="mt-1">
            {canChangeOrigem ? (
              <button
                type="button"
                onClick={() => onOpenOrigem(despesa)}
                title={`Origem do recurso: ${origemGrupo.label} — clique para alterar`}
                className="cursor-pointer hover:opacity-80"
              >
                <SoftBadge
                  variant={origemVariant}
                  shape="rounded"
                  icon={
                    origemGrupo.id === '3' ? (
                      <Landmark className="w-3 h-3" />
                    ) : origemGrupo.id === '2' ? (
                      <Tag className="w-3 h-3" />
                    ) : (
                      <Wallet className="w-3 h-3" />
                    )
                  }
                  className="text-[11px] px-2 py-0.5"
                >
                  {origemLabel}
                </SoftBadge>
              </button>
            ) : (
              <SoftBadge
                variant={origemVariant}
                shape="rounded"
                icon={
                  origemGrupo.id === '3' ? (
                    <Landmark className="w-3 h-3" />
                  ) : origemGrupo.id === '2' ? (
                    <Tag className="w-3 h-3" />
                  ) : (
                    <Wallet className="w-3 h-3" />
                  )
                }
                title={
                  !isDespesaEmAberto
                    ? `Origem do recurso: ${origemGrupo.label} (despesa liquidada não permite alteração)`
                    : `Origem do recurso: ${origemGrupo.label} (${editBlockedMsg})`
                }
                className="text-[11px] px-2 py-0.5"
              >
                {origemLabel}
              </SoftBadge>
            )}
          </div>
        </td>

        {/* Coluna 8: Ações */}
        <td className="py-4 pl-2 pr-4 align-middle text-right whitespace-nowrap">
          <div className="inline-flex items-center justify-end gap-1">
            {despesa.liquidada ? (
              <button
                type="button"
                onClick={() => onToggleLiquidada(despesa)}
                disabled={Boolean(estornoBlockedMsg)}
                title={estornoBlockedMsg || 'Estornar liquidação'}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium ${
                  estornoBlockedMsg
                    ? 'border-amber-200/80 bg-amber-50/60 text-amber-700/80 cursor-not-allowed opacity-80'
                    : 'border-transparent hover:border-slate-200 bg-transparent hover:bg-slate-100 text-slate-700 hover:text-slate-900 cursor-pointer'
                }`}
              >
                {estornoBlockedMsg ? (
                  <Lock className="w-3.5 h-3.5 text-amber-600" />
                ) : (
                  <Undo2 className="w-3.5 h-3.5" />
                )}
                <span>{estornoBlockedMsg ? 'Fechado' : 'Estornar'}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onToggleLiquidada(despesa)}
                title="Liquidar despesa"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-xs font-semibold text-white cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Liquidar</span>
              </button>
            )}

            <ActionIconButton
              tone="view"
              size="sm"
              label="Visualizar Despesa"
              onClick={() => onView(despesa)}
            >
              <Eye className="w-3.5 h-3.5" />
            </ActionIconButton>

            <ActionIconButton
              tone="edit"
              size="sm"
              label={
                editBlockedMsg ||
                (despesa.idOrigemRetencao
                  ? `Editar retenção na Nota Fiscal de origem #${cleanNumericId(despesa.idOrigemRetencao)}`
                  : 'Editar Despesa')
              }
              disabled={isLoadingEdit || Boolean(editBlockedMsg)}
              onClick={() => onEdit(despesa)}
            >
              {isLoadingEdit ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
              ) : editBlockedMsg ? (
                <Lock className="w-3.5 h-3.5 text-amber-500" />
              ) : (
                <Edit2 className="w-3.5 h-3.5" />
              )}
            </ActionIconButton>

            {hasDuplicateHandler && (
              <ActionIconButton
                tone="default"
                size="sm"
                label="Duplicar Despesa"
                disabled={isLoadingDuplicate}
                onClick={() => onDuplicate(despesa)}
              >
                {isLoadingDuplicate ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
              </ActionIconButton>
            )}

            <ActionIconButton
              tone="danger"
              size="sm"
              label={deleteBlockedMsg || 'Excluir Despesa'}
              disabled={isDeleting || Boolean(deleteBlockedMsg)}
              onClick={() => onDelete(despesa)}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </ActionIconButton>
          </div>
        </td>
      </tr>
    );
  }
);

ExpenseTableRow.displayName = 'ExpenseTableRow';
