import React from 'react';
import { CheckCircle2, Lock, Trash2 } from 'lucide-react';
import {
  LiquidacaoDiariaItem,
  getFormaPagamentoNome,
  resolveGrupoSaldo,
} from '../../types';
import { formatCurrency, formatIsoToBr } from './dailyLiquidationHelpers';
import { StatusSidebar, SoftBadge, SemanticStatus } from '../ui/DesignSystem';

export interface DailyLiquidationRowProps {
  item: LiquidacaoDiariaItem;
  isChecked: boolean;
  onToggleSelect: (item: LiquidacaoDiariaItem) => void;
  onLiquidateSingle: (item: LiquidacaoDiariaItem) => void;
  onRequestDelete: (item: LiquidacaoDiariaItem) => void;
}

export const DailyLiquidationRow: React.FC<DailyLiquidationRowProps> = React.memo(
  ({ item, isChecked, onToggleSelect, onLiquidateSingle, onRequestDelete }) => {
    const formaLabel = getFormaPagamentoNome(item.formaPagamento).replace(/^\d+\s*-\s*/, '');
    const semanticStatus: SemanticStatus = item.isAtrasada ? 'atrasada' : 'pendente';

    const grupo = resolveGrupoSaldo(
      item.despesa?.grupoSaldo ||
        item.despesa?.idGrupoSaldo ||
        item.despesa?.apropriacoes?.[0]?.grupoSaldo ||
        item.despesa?.apropriacoes?.[0]?.idGrupoSaldo
    );
    const badgeStyle =
      grupo.id === '3'
        ? 'bg-[#ECFDF5] text-[#047857] border-emerald-200 font-medium'
        : grupo.id === '2'
          ? 'bg-[#FEF2F2] text-[#B91C1C] border-rose-200 font-medium'
          : 'bg-slate-100 text-slate-600 border-slate-200 font-medium';

    return (
      <tr
        className={`cv-auto-row border-b-2 border-slate-200 last:border-b-0 ${
          isChecked
            ? 'bg-blue-50/45'
            : 'bg-white even:bg-slate-50/50 hover:bg-blue-50/25'
        }`}
      >
        {/* Checkbox + Barra Lateral 4px */}
        <td className="relative py-3 pl-4 pr-2 align-middle">
          <StatusSidebar status={semanticStatus} />
          {item.canLiquidate ? (
            <input
              type="checkbox"
              checked={isChecked}
              onChange={() => onToggleSelect(item)}
              aria-label={`Selecionar ${item.fornecedor} (${formatCurrency(item.valor)})`}
              className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-2 focus:ring-blue-500/40 cursor-pointer"
            />
          ) : (
            <span title={item.blockedReason}>
              <Lock className="w-3.5 h-3.5 text-slate-400" />
            </span>
          )}
        </td>

        {/* Fornecedor & Descrição */}
        <td className="py-3 px-3 align-middle min-w-[240px]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[13px] sm:text-sm font-semibold text-slate-900 truncate max-w-[340px]">
              {item.fornecedor}
            </span>
            {item.despesa?.numParcela && (
              <SoftBadge variant="purple" shape="rounded" className="text-[11px] px-1.5 py-0">
                {item.despesa.numParcela}
              </SoftBadge>
            )}
          </div>
          <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <span className="truncate max-w-[260px]">
              {item.descricaoConta || item.contaContabil || 'Sem categoria'}
            </span>
            {item.descricao &&
              item.descricao !== item.descricaoConta &&
              item.descricao !== item.fornecedor && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="truncate max-w-[220px] text-slate-400">
                    {item.descricao}
                  </span>
                </>
              )}
          </div>
          <div className="text-[11px] text-slate-400 tabular-nums mt-0.5 flex flex-wrap items-center gap-x-1.5">
            {item.idDespesa && <span>Despesa #{item.idDespesa}</span>}
            {item.idParcela && (
              <>
                {item.idDespesa && <span aria-hidden="true">·</span>}
                <span>Parc. #{item.idParcela}</span>
              </>
            )}
            {item.numeroDocumento && (
              <>
                <span aria-hidden="true">·</span>
                <span>Doc: {item.numeroDocumento}</span>
              </>
            )}
          </div>
        </td>

        {/* VALOR */}
        <td className="py-3 px-3 align-middle text-right text-[14px] tabular-nums font-semibold text-slate-900 whitespace-nowrap">
          {formatCurrency(item.valor)}
        </td>

        {/* Vencimento */}
        <td className="py-3 px-3 align-middle whitespace-nowrap tabular-nums">
          <div
            className={`text-xs font-medium ${
              item.isAtrasada
                ? 'text-[#B91C1C]'
                : item.isRolloverNaoUtil
                  ? 'text-blue-700'
                  : 'text-slate-600'
            }`}
          >
            {formatIsoToBr(item.vencimento)}
          </div>
          {item.isAtrasada && item.diasAtraso > 0 && (
            <div className="text-[11px] text-[#B91C1C] mt-0.5">
              Atrasada há {item.diasAtraso}d
            </div>
          )}
          {!item.isAtrasada && item.isRolloverNaoUtil && item.rolloverLabel && (
            <div className="text-[11px] text-blue-600 mt-0.5">{item.rolloverLabel}</div>
          )}
        </td>

        {/* Forma & Conta */}
        <td className="py-3 px-3 align-middle">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-slate-700 font-medium whitespace-nowrap">
              {formaLabel}
            </span>
            <span
              className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] border whitespace-nowrap ${badgeStyle}`}
            >
              {grupo.label}
            </span>
          </div>
          <div className="text-[11px] text-slate-500 truncate max-w-[190px] mt-0.5">
            {item.descricaoContaBancaria ||
              (item.idContaBancaria ? `Conta #${item.idContaBancaria}` : 'Conta Principal')}
          </div>
        </td>

        {/* Ação */}
        <td className="py-3 pl-3 pr-4 align-middle text-right whitespace-nowrap">
          <div className="inline-flex items-center justify-end gap-1.5">
            {item.canLiquidate ? (
              <button
                type="button"
                onClick={() => onLiquidateSingle(item)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white cursor-pointer whitespace-nowrap shrink-0"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Liquidar</span>
              </button>
            ) : (
              <span
                className="text-xs text-slate-400 inline-flex items-center gap-1"
                title={item.blockedReason}
              >
                <Lock className="w-3.5 h-3.5" />
                <span>Bloqueado</span>
              </span>
            )}

            <button
              type="button"
              onClick={() => onRequestDelete(item)}
              title="Excluir despesa"
              aria-label={`Excluir despesa ${item.fornecedor}`}
              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer shrink-0"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        </td>
      </tr>
    );
  }
);

DailyLiquidationRow.displayName = 'DailyLiquidationRow';
