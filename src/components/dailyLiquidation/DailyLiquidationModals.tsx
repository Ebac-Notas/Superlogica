import React, { useEffect, useRef } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ListChecks,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import {
  ContaBancariaItem,
  FORMAS_PAGAMENTO,
  LiquidacaoDiariaItem,
  LiquidacaoDiariaOverride,
} from '../../types';
import { sumMoney } from '../../lib/money';
import {
  AuditLiquidationModalState,
  BatchMarkParsedLine,
  BatchMarkSummary,
  computeFinalValor,
  formatCurrency,
  formatIsoToBr,
  hasAnyOverride,
} from './dailyLiquidationHelpers';

export const IndeterminateCheckbox: React.FC<{
  checked: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  title?: string;
  onChange: () => void;
  ariaLabel: string;
}> = React.memo(({ checked, indeterminate = false, disabled = false, title, onChange, ariaLabel }) => {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) {
      ref.current.indeterminate = indeterminate;
    }
  }, [indeterminate]);

  return (
    <input
      ref={ref}
      type="checkbox"
      checked={checked}
      disabled={disabled}
      title={title}
      onChange={onChange}
      aria-label={ariaLabel}
      className={`w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-2 focus:ring-blue-500/40 ${
        disabled ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'
      }`}
    />
  );
});

export interface AuditLiquidationModalProps {
  auditModal: AuditLiquidationModalState;
  modalIncludedItems: LiquidacaoDiariaItem[];
  modalIncludedCondosCount: number;
  modalIncludedTotalValor: number;
  doneTotalLiquidado: number;
  bankAccountsByCondo: Record<string, ContaBancariaItem[]>;
  loadingBankCondos: Record<string, boolean>;
  moneyInputs: Record<string, { desconto: string; juros: string; multa: string }>;
  onClose: () => void;
  onChangeDataLiquidacao: (isoDate: string) => void;
  onToggleItemIncluded: (uid: string) => void;
  onToggleItemAdjust: (item: LiquidacaoDiariaItem) => void;
  onMoneyInputChange: (uid: string, field: 'desconto' | 'juros' | 'multa', value: string) => void;
  onUpdateItemOverride: (uid: string, patch: Partial<LiquidacaoDiariaOverride>) => void;
  onConfirmBatchLiquidation: () => void;
}

export const AuditLiquidationModal: React.FC<AuditLiquidationModalProps> = React.memo(({
  auditModal,
  modalIncludedItems,
  modalIncludedCondosCount,
  modalIncludedTotalValor,
  doneTotalLiquidado,
  bankAccountsByCondo,
  loadingBankCondos,
  moneyInputs,
  onClose,
  onChangeDataLiquidacao,
  onToggleItemIncluded,
  onToggleItemAdjust,
  onMoneyInputChange,
  onUpdateItemOverride,
  onConfirmBatchLiquidation,
}) => {
  if (!auditModal.isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="fixed inset-0 bg-slate-950/55 backdrop-blur-2xs"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="daily-liq-modal-title"
        className="relative z-10 w-full max-w-3xl bg-white rounded-2xl shadow-2xl border border-slate-200 flex flex-col max-h-[90vh] overflow-hidden"
      >
        {/* Header do Modal */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2
              id="daily-liq-modal-title"
              className="text-base font-bold text-slate-900 flex items-center gap-2"
            >
              <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0" />
              <span>Auditoria de Liquidação em Lote</span>
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Confira a data de pagamento, os valores e os condomínios antes de confirmar a baixa
              individual na Superlógica.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={auditModal.status === 'running'}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
            aria-label="Fechar modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Corpo do Modal */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* FASE 1: REVISÃO EXPLÍCITA + DATA EDITÁVEL + AJUSTE OPCIONAL POR ITEM */}
          {auditModal.status === 'review' && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-stretch">
                <div className="sm:col-span-4 rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <label
                    htmlFor="batch-liq-date"
                    className="block text-[11px] font-semibold text-slate-600 mb-1.5"
                  >
                    Data de Liquidação (Superlógica)
                  </label>
                  <input
                    id="batch-liq-date"
                    type="date"
                    value={auditModal.dataLiquidacao}
                    onChange={(e) => {
                      if (e.target.value) {
                        onChangeDataLiquidacao(e.target.value);
                      }
                    }}
                    className="w-full px-2.5 py-1.5 text-xs font-semibold text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 tabular-nums"
                  />
                </div>

                <div className="sm:col-span-8 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs space-y-1 flex flex-col justify-center">
                  <p className="font-semibold text-slate-900 tabular-nums">
                    Resumo da baixa: {modalIncludedItems.length}{' '}
                    {modalIncludedItems.length === 1 ? 'despesa' : 'despesas'} em{' '}
                    {modalIncludedCondosCount}{' '}
                    {modalIncludedCondosCount === 1 ? 'condomínio' : 'condomínios'} · Total{' '}
                    <span className="font-mono text-blue-700">
                      {formatCurrency(modalIncludedTotalValor)}
                    </span>
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Cada despesa será pré-verificada na Superlógica (Condomínio + ID + Fornecedor
                    + Status Pendente) e liquidada individualmente. Use{' '}
                    <strong>Ajustar</strong> em qualquer linha para editar desconto, juros, multa
                    ou conta bancária.
                  </p>
                </div>
              </div>

              <div className="border border-slate-200 rounded-xl overflow-hidden">
                <div className="bg-slate-50 px-3.5 py-2 border-b border-slate-200 flex items-center justify-between text-[11px] font-semibold text-slate-500">
                  <span>
                    Itens incluídos nesta baixa ({modalIncludedItems.length} de{' '}
                    {auditModal.snapshotItems.length})
                  </span>
                  <span>Valor Final</span>
                </div>

                <div className="divide-y divide-slate-100 max-h-[340px] overflow-y-auto">
                  {auditModal.snapshotItems.map((item) => {
                    const included = auditModal.includedUids.has(item.uid);
                    const ov = auditModal.overrides[item.uid];
                    const expanded = auditModal.expandedOverrideUids.has(item.uid);
                    const valorFinal = computeFinalValor(item, ov);
                    const adjusted = hasAnyOverride(ov);
                    const condoBanks = bankAccountsByCondo[item.idCondominio] || [];
                    const loadingBanks = Boolean(loadingBankCondos[item.idCondominio]);
                    const currentBankId = ov?.idContaBancaria ?? item.idContaBancaria ?? '';
                    const currentForma = ov?.formaPagamento ?? item.formaPagamento ?? '0';
                    const currentCheque = ov?.numeroCheque ?? item.numeroCheque ?? '';
                    const hasBankInList =
                      !currentBankId || condoBanks.some((cb) => cb.id === currentBankId);

                    return (
                      <div
                        key={item.uid}
                        className={`transition-colors ${
                          included ? 'bg-white' : 'bg-slate-50/70 opacity-55'
                        }`}
                      >
                        <div className="px-3.5 py-2.5 flex items-start justify-between gap-3 text-xs">
                          <div className="flex items-start gap-2.5 min-w-0 flex-1">
                            <input
                              type="checkbox"
                              checked={included}
                              onChange={() => onToggleItemIncluded(item.uid)}
                              className="mt-0.5 w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-2 focus:ring-blue-500/40 cursor-pointer shrink-0"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="font-semibold text-slate-900 truncate">
                                {item.fornecedor}
                              </div>
                              <div className="text-[11px] text-slate-500 tabular-nums truncate">
                                Cond. #{item.idCondominio} · {item.condominioNome}
                              </div>
                              <div className="text-[11px] text-slate-400 tabular-nums flex flex-wrap items-center gap-x-1.5">
                                <span>
                                  {item.idDespesa ? `Despesa #${item.idDespesa}` : ''}
                                  {item.idDespesa && item.idParcela ? ' · ' : ''}
                                  {item.idParcela ? `Parc. #${item.idParcela}` : ''}
                                </span>
                                <span aria-hidden="true">·</span>
                                <span>Venc. {formatIsoToBr(item.vencimento)}</span>
                                {adjusted && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="text-blue-700 font-semibold">
                                      Valores/conta ajustados
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-2.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => onToggleItemAdjust(item)}
                              className={`px-2 py-1 text-[11px] font-medium rounded-md border inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                                expanded || adjusted
                                  ? 'border-blue-200 bg-blue-50 text-blue-700'
                                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                              }`}
                            >
                              <SlidersHorizontal className="w-3 h-3" />
                              <span>{expanded ? 'Ocultar' : 'Ajustar'}</span>
                            </button>
                            <div className="text-right font-mono tabular-nums font-semibold text-slate-900 min-w-[88px]">
                              {formatCurrency(valorFinal)}
                            </div>
                          </div>
                        </div>

                        {/* Painel Opcional de Edição (Desconto / Juros / Multa / Forma / Conta / Cheque) */}
                        {expanded && (
                          <div className="px-10 pb-3 pt-1">
                            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2.5">
                              <div className="grid grid-cols-3 gap-2.5">
                                <div>
                                  <label className="block text-[11px] font-medium text-emerald-700 mb-1">
                                    Desconto (-)
                                  </label>
                                  <input
                                    type="text"
                                    inputMode="decimal"
                                    value={moneyInputs[item.uid]?.desconto ?? ''}
                                    onChange={(e) =>
                                      onMoneyInputChange(item.uid, 'desconto', e.target.value)
                                    }
                                    placeholder="0,00"
                                    className="w-full px-2 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                                  />
                                </div>
                                <div>
                                  <label className="block text-[11px] font-medium text-amber-700 mb-1">
                                    Juros (+)
                                  </label>
                                  <input
                                    type="text"
                                    inputMode="decimal"
                                    value={moneyInputs[item.uid]?.juros ?? ''}
                                    onChange={(e) =>
                                      onMoneyInputChange(item.uid, 'juros', e.target.value)
                                    }
                                    placeholder="0,00"
                                    className="w-full px-2 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-amber-500/40"
                                  />
                                </div>
                                <div>
                                  <label className="block text-[11px] font-medium text-rose-700 mb-1">
                                    Multa (+)
                                  </label>
                                  <input
                                    type="text"
                                    inputMode="decimal"
                                    value={moneyInputs[item.uid]?.multa ?? ''}
                                    onChange={(e) =>
                                      onMoneyInputChange(item.uid, 'multa', e.target.value)
                                    }
                                    placeholder="0,00"
                                    className="w-full px-2 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-rose-500/40"
                                  />
                                </div>
                              </div>

                              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                                <div>
                                  <label className="block text-[11px] font-medium text-slate-600 mb-1">
                                    Forma de pagamento
                                  </label>
                                  <select
                                    value={currentForma}
                                    onChange={(e) =>
                                      onUpdateItemOverride(item.uid, {
                                        formaPagamento: e.target.value,
                                      })
                                    }
                                    className="w-full px-2 py-1.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                                  >
                                    {FORMAS_PAGAMENTO.map((fp) => (
                                      <option key={fp.id} value={fp.id}>
                                        {fp.nome.replace(/^\d+\s*-\s*/, '')}
                                      </option>
                                    ))}
                                  </select>
                                </div>

                                <div>
                                  <label className="block text-[11px] font-medium text-slate-600 mb-1">
                                    Conta bancária
                                  </label>
                                  <select
                                    value={currentBankId}
                                    disabled={loadingBanks}
                                    onChange={(e) =>
                                      onUpdateItemOverride(item.uid, {
                                        idContaBancaria: e.target.value,
                                      })
                                    }
                                    className="w-full px-2 py-1.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500/40 disabled:bg-slate-100"
                                  >
                                    {loadingBanks && condoBanks.length === 0 ? (
                                      <option value={currentBankId}>Carregando contas...</option>
                                    ) : (
                                      <>
                                        {!currentBankId && (
                                          <option value="">Conta vinculada (padrão)</option>
                                        )}
                                        {!hasBankInList && currentBankId && (
                                          <option value={currentBankId}>
                                            {item.descricaoContaBancaria ||
                                              `Conta #${currentBankId}`}
                                          </option>
                                        )}
                                        {condoBanks.map((cb) => (
                                          <option key={cb.id} value={cb.id}>
                                            {cb.descricao || `Conta #${cb.id}`}
                                          </option>
                                        ))}
                                      </>
                                    )}
                                  </select>
                                </div>

                                <div>
                                  <label className="block text-[11px] font-medium text-slate-600 mb-1">
                                    Nº Cheque (opcional)
                                  </label>
                                  <input
                                    type="text"
                                    value={currentCheque}
                                    onChange={(e) =>
                                      onUpdateItemOverride(item.uid, {
                                        numeroCheque: e.target.value,
                                      })
                                    }
                                    placeholder="—"
                                    className="w-full px-2 py-1.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                                  />
                                </div>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          {/* FASE 2: EXECUÇÃO SEQUENCIAL (1 A 1) */}
          {auditModal.status === 'running' && (
            <div className="py-6 space-y-4">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-900 inline-flex items-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
                  <span className="tabular-nums">
                    Liquidando {auditModal.progress.current} de {auditModal.progress.total}...
                  </span>
                </span>
                <span className="text-slate-500 tabular-nums">
                  {auditModal.progress.total > 0
                    ? Math.round(
                        (auditModal.progress.current / auditModal.progress.total) * 100
                      )
                    : 0}
                  %
                </span>
              </div>

              <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                <div
                  className="h-full bg-blue-600 transition-all duration-150"
                  style={{
                    width: `${
                      auditModal.progress.total > 0
                        ? Math.round(
                            (auditModal.progress.current / auditModal.progress.total) * 100
                          )
                        : 0
                    }%`,
                  }}
                />
              </div>

              <p className="text-xs text-slate-600 truncate">
                Validando e baixando: <strong>{auditModal.progress.currentLabel}</strong>
              </p>
              <p className="text-[11px] text-slate-400">
                Aguarde a conclusão. Cada despesa é pré-verificada e liquidada individualmente na
                Superlógica com data {formatIsoToBr(auditModal.dataLiquidacao)}.
              </p>
            </div>
          )}

          {/* FASE 3: RELATÓRIO AUDITÁVEL PÓS-EXECUÇÃO */}
          {auditModal.status === 'done' && (() => {
            const hasBlocked = auditModal.blocked.length > 0;
            const hasFailed = auditModal.failed.length > 0;
            const summaryCols =
              1 + (hasBlocked ? 1 : 0) + (hasFailed ? 1 : 0);
            const gridClass =
              summaryCols === 3
                ? 'grid-cols-3'
                : summaryCols === 2
                ? 'grid-cols-2'
                : 'grid-cols-1';

            return (
              <div className="space-y-4">
                <div className={`grid ${gridClass} gap-3 text-center`}>
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3">
                    <div className="text-lg font-bold text-emerald-700 tabular-nums">
                      {auditModal.succeeded.length}
                    </div>
                    <div className="text-[11px] font-medium text-emerald-800">
                      {auditModal.succeeded.length === 1 ? 'Liquidada' : 'Liquidadas'}
                    </div>
                  </div>
                  {hasBlocked && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3">
                      <div className="text-lg font-bold text-amber-700 tabular-nums">
                        {auditModal.blocked.length}
                      </div>
                      <div className="text-[11px] font-medium text-amber-800">
                        Bloqueadas (Segurança)
                      </div>
                    </div>
                  )}
                  {hasFailed && (
                    <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-3">
                      <div className="text-lg font-bold text-rose-700 tabular-nums">
                        {auditModal.failed.length}
                      </div>
                      <div className="text-[11px] font-medium text-rose-800">Falhas da API</div>
                    </div>
                  )}
                </div>

                {auditModal.blocked.length > 0 && (
                  <div className="border border-amber-200 rounded-xl overflow-hidden">
                    <div className="px-3.5 py-2 bg-amber-50 text-xs font-semibold text-amber-900 flex items-center gap-1.5">
                      <ShieldAlert className="w-3.5 h-3.5" />
                      <span>Bloqueadas pela pré-verificação (nenhuma baixa enviada)</span>
                    </div>
                    <div className="divide-y divide-amber-100 max-h-40 overflow-y-auto text-xs bg-white">
                      {auditModal.blocked.map((entry) => (
                        <div key={entry.item.uid} className="px-3.5 py-2 space-y-0.5">
                          <div className="font-semibold text-slate-900">
                            {entry.item.fornecedor} · Cond. #{entry.item.idCondominio} ·{' '}
                            {formatCurrency(entry.valorLiquidado)}
                          </div>
                          <div className="text-[11px] text-amber-800">{entry.error}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {auditModal.failed.length > 0 && (
                  <div className="border border-rose-200 rounded-xl overflow-hidden">
                    <div className="px-3.5 py-2 bg-rose-50 text-xs font-semibold text-rose-900 flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      <span>Falhas retornadas pela Superlógica</span>
                    </div>
                    <div className="divide-y divide-rose-100 max-h-40 overflow-y-auto text-xs bg-white">
                      {auditModal.failed.map((entry) => (
                        <div key={entry.item.uid} className="px-3.5 py-2 space-y-0.5">
                          <div className="font-semibold text-slate-900">
                            {entry.item.fornecedor} · Cond. #{entry.item.idCondominio} ·{' '}
                            {formatCurrency(entry.valorLiquidado)}
                          </div>
                          <div className="text-[11px] text-rose-700">{entry.error}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {auditModal.succeeded.length > 0 && (
                  <div className="border border-emerald-200 rounded-xl overflow-hidden">
                    <div className="px-3.5 py-2 bg-emerald-50/80 text-xs font-semibold text-emerald-900 flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                        <span>
                          Baixas confirmadas em {formatIsoToBr(auditModal.dataLiquidacao)}
                        </span>
                      </span>
                      <span className="font-mono tabular-nums text-emerald-800">
                        {formatCurrency(doneTotalLiquidado)}
                      </span>
                    </div>
                    <div className="divide-y divide-emerald-100 max-h-40 overflow-y-auto text-xs bg-white">
                      {auditModal.succeeded.map((entry) => (
                        <div
                          key={entry.item.uid}
                          className="px-3.5 py-2 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-900 truncate">
                              {entry.item.fornecedor}
                            </div>
                            <div className="text-[11px] text-slate-500 tabular-nums truncate">
                              Cond. #{entry.item.idCondominio} · {entry.item.condominioNome} ·{' '}
                              {entry.item.idDespesa ? `Despesa #${entry.item.idDespesa}` : ''}
                              {entry.item.idParcela ? ` Parc. #${entry.item.idParcela}` : ''}
                            </div>
                          </div>
                          <span className="font-mono tabular-nums font-semibold text-emerald-700 shrink-0">
                            {formatCurrency(entry.valorLiquidado)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })()}
        </div>

        {/* Rodapé do Modal */}
        <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50/70 flex items-center justify-end gap-2">
          {auditModal.status === 'review' && (
            <>
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={
                  modalIncludedItems.length === 0 ||
                  !/^\d{4}-\d{2}-\d{2}$/.test(auditModal.dataLiquidacao)
                }
                onClick={onConfirmBatchLiquidation}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
              >
                Confirmar Liquidação ({modalIncludedItems.length})
              </button>
            </>
          )}

          {auditModal.status === 'running' && (
            <button
              type="button"
              disabled
              className="px-4 py-2 text-xs font-semibold rounded-lg bg-slate-200 text-slate-500 cursor-not-allowed"
            >
              Processando...
            </button>
          )}

          {auditModal.status === 'done' && (
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-semibold rounded-lg bg-slate-900 hover:bg-slate-800 text-white cursor-pointer"
            >
              Concluir
            </button>
          )}
        </div>
      </div>
    </div>
  );
});

export interface BatchMarkModalProps {
  isOpen: boolean;
  selectedDate: string;
  batchMarkText: string;
  batchMarkProcessing: boolean;
  batchMarkSummary: BatchMarkSummary | null;
  parsedBatchPreview: {
    valid: BatchMarkParsedLine[];
    invalid: Array<{ lineNumber: number; rawLine: string; reason: string }>;
  };
  selectedUids: Set<string>;
  onClose: () => void;
  onChangeText: (text: string) => void;
  onProcessBatchMark: () => void;
  onResetSummary: () => void;
  onToggleItemSelection: (item: LiquidacaoDiariaItem) => void;
}

export const BatchMarkModal: React.FC<BatchMarkModalProps> = React.memo(({
  isOpen,
  selectedDate,
  batchMarkText,
  batchMarkProcessing,
  batchMarkSummary,
  parsedBatchPreview,
  selectedUids,
  onClose,
  onChangeText,
  onProcessBatchMark,
  onResetSummary,
  onToggleItemSelection,
}) => {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="fixed inset-0 bg-slate-950/55 backdrop-blur-2xs"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="batch-mark-modal-title"
        className="relative z-10 w-full max-w-2xl bg-white rounded-2xl shadow-2xl border border-slate-200 flex flex-col max-h-[90vh] overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2
              id="batch-mark-modal-title"
              className="text-base font-bold text-slate-900 flex items-center gap-2"
            >
              <ListChecks className="w-4 h-4 text-blue-600 shrink-0" />
              <span>Marcação em Lote</span>
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Cole duas colunas do Excel (<strong>Código do Condomínio</strong> e{' '}
              <strong>Valor</strong>) para marcar automaticamente as despesas de{' '}
              <span className="font-semibold text-slate-700 tabular-nums">
                {formatIsoToBr(selectedDate)}
              </span>
              .
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={batchMarkProcessing}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
            aria-label="Fechar modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Corpo */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {!batchMarkSummary ? (
            <div className="space-y-3">
              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label
                    htmlFor="batch-mark-textarea"
                    className="text-xs font-semibold text-slate-700"
                  >
                    Colar dados do Excel (Condomínio e Valor)
                  </label>
                  {batchMarkText.trim() !== '' && (
                    <button
                      type="button"
                      onClick={() => onChangeText('')}
                      className="text-[11px] font-medium text-slate-500 hover:text-slate-800 cursor-pointer"
                    >
                      Limpar texto
                    </button>
                  )}
                </div>
                <textarea
                  id="batch-mark-textarea"
                  rows={11}
                  value={batchMarkText}
                  onChange={(e) => onChangeText(e.target.value)}
                  disabled={batchMarkProcessing}
                  placeholder={'009\t33,43\n009\t111,64\n011\t66,24\n100\t2.079,76'}
                  className="w-full px-3 py-2.5 text-xs font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-xl text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white resize-y"
                  autoFocus
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                <span>
                  Separação automática por tabulação (Excel), ponto e vírgula ou espaços.
                </span>
                <span className="font-semibold text-slate-700 tabular-nums">
                  {parsedBatchPreview.valid.length}{' '}
                  {parsedBatchPreview.valid.length === 1 ? 'linha válida' : 'linhas válidas'}
                  {parsedBatchPreview.invalid.length > 0 && (
                    <span className="text-rose-600 ml-1.5">
                      · {parsedBatchPreview.invalid.length}{' '}
                      {parsedBatchPreview.invalid.length === 1 ? 'inválida' : 'inválidas'}
                    </span>
                  )}
                </span>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Cards de Contagem do Resumo */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-center">
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-2.5">
                  <div className="text-lg font-bold text-emerald-700 tabular-nums">
                    {batchMarkSummary.matched.length}
                  </div>
                  <div className="text-[11px] font-medium text-emerald-800">Marcadas</div>
                </div>
                <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-2.5">
                  <div className="text-lg font-bold text-amber-700 tabular-nums">
                    {batchMarkSummary.multiple.length}
                  </div>
                  <div className="text-[11px] font-medium text-amber-800">Múltiplas boxes</div>
                </div>
                <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-2.5">
                  <div className="text-lg font-bold text-blue-700 tabular-nums">
                    {batchMarkSummary.alreadyLiquidated.length}
                  </div>
                  <div className="text-[11px] font-medium text-blue-800">Já liquidadas</div>
                </div>
                <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-2.5">
                  <div className="text-lg font-bold text-rose-700 tabular-nums">
                    {batchMarkSummary.notFound.length}
                  </div>
                  <div className="text-[11px] font-medium text-rose-800">Não encontradas</div>
                </div>
              </div>

              {/* 1. Múltiplas boxes para o mesmo condomínio e valor */}
              {batchMarkSummary.multiple.length > 0 && (
                <div className="border border-amber-200 rounded-xl overflow-hidden">
                  <div className="px-3.5 py-2 bg-amber-50 text-xs font-semibold text-amber-900 flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      Mais de uma despesa para o mesmo condomínio e valor (selecione manualmente)
                    </span>
                  </div>
                  <div className="divide-y divide-amber-100 max-h-56 overflow-y-auto bg-white">
                    {batchMarkSummary.multiple.map((entry) => (
                      <div key={entry.key} className="p-3 space-y-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="font-semibold text-slate-900 min-w-0 truncate">
                            <span className="font-mono text-amber-800 mr-1.5">
                              {entry.rawCode}
                            </span>
                            {entry.condominioNome}
                          </div>
                          <div className="flex items-center gap-2 shrink-0 tabular-nums">
                            <span className="text-[11px] text-amber-800 font-medium">
                              {entry.candidates.length} boxes
                              {entry.pastedCount > 1
                                ? ` · ${entry.pastedCount}x na lista`
                                : ''}
                            </span>
                            <span className="font-mono font-bold text-slate-900">
                              {formatCurrency(entry.valor)}
                            </span>
                          </div>
                        </div>
                        <div className="space-y-1 pl-2 border-l-2 border-amber-200">
                          {entry.candidates.map((cand) => {
                            const isChecked = selectedUids.has(cand.uid);
                            return (
                              <label
                                key={cand.uid}
                                className={`flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg border text-[11px] transition-colors ${
                                  cand.canLiquidate
                                    ? isChecked
                                      ? 'bg-blue-50/70 border-blue-200 cursor-pointer'
                                      : 'bg-slate-50/70 border-slate-200/70 hover:bg-slate-100/70 cursor-pointer'
                                    : 'bg-slate-50 border-slate-200 opacity-60 cursor-not-allowed'
                                }`}
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <input
                                    type="checkbox"
                                    checked={isChecked}
                                    disabled={!cand.canLiquidate}
                                    onChange={() => onToggleItemSelection(cand)}
                                    className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 focus:ring-2 focus:ring-blue-500/40 cursor-pointer shrink-0"
                                  />
                                  <div className="min-w-0 truncate">
                                    <span className="font-semibold text-slate-800">
                                      {cand.fornecedor}
                                    </span>
                                    {cand.descricao && cand.descricao !== cand.fornecedor && (
                                      <span className="text-slate-500">
                                        {' '}
                                        · {cand.descricao}
                                      </span>
                                    )}
                                  </div>
                                </div>
                                <span className="text-slate-500 tabular-nums whitespace-nowrap shrink-0">
                                  Venc. {formatIsoToBr(cand.vencimento)}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* 2. Já liquidadas */}
              {batchMarkSummary.alreadyLiquidated.length > 0 && (
                <div className="border border-blue-200 rounded-xl overflow-hidden">
                  <div className="px-3.5 py-2 bg-blue-50 text-xs font-semibold text-blue-900 flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span>Despesas já liquidadas</span>
                  </div>
                  <div className="divide-y divide-blue-100 max-h-48 overflow-y-auto text-xs bg-white">
                    {batchMarkSummary.alreadyLiquidated.map((entry) => (
                      <div
                        key={entry.key}
                        className="px-3.5 py-2 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 truncate">
                            <span className="font-mono text-blue-700 mr-1.5">
                              {entry.rawCode}
                            </span>
                            {entry.condominioNome}
                            {entry.count > 1 && (
                              <span className="ml-1.5 text-[11px] font-medium text-blue-700">
                                ({entry.count}x)
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate">
                            {entry.fornecedor}
                            {entry.dataLiquidacao
                              ? ` · Liquidada em ${formatIsoToBr(entry.dataLiquidacao)}`
                              : ' · Já liquidada'}
                          </div>
                        </div>
                        <span className="font-mono tabular-nums font-semibold text-blue-800 shrink-0">
                          {formatCurrency(entry.valor)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* 3. Não encontradas */}
              {batchMarkSummary.notFound.length > 0 && (
                <div className="border border-rose-200 rounded-xl overflow-hidden">
                  <div className="px-3.5 py-2 bg-rose-50 text-xs font-semibold text-rose-900 flex items-center gap-1.5">
                    <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                    <span>Não encontradas</span>
                  </div>
                  <div className="divide-y divide-rose-100 max-h-48 overflow-y-auto text-xs bg-white">
                    {batchMarkSummary.notFound.map((entry) => (
                      <div
                        key={entry.key}
                        className="px-3.5 py-2 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 truncate">
                            <span className="font-mono text-rose-700 mr-1.5">
                              {entry.rawCode}
                            </span>
                            {entry.condominioNome || entry.rawLine || '—'}
                            {entry.count > 1 && (
                              <span className="ml-1.5 text-[11px] font-medium text-rose-700">
                                ({entry.count}x)
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-rose-700">{entry.reason}</div>
                        </div>
                        {entry.valor !== undefined && (
                          <span className="font-mono tabular-nums font-semibold text-slate-900 shrink-0">
                            {formatCurrency(entry.valor)}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* 4. Marcadas automaticamente */}
              {batchMarkSummary.matched.length > 0 && (
                <div className="border border-emerald-200 rounded-xl overflow-hidden">
                  <div className="px-3.5 py-2 bg-emerald-50/80 text-xs font-semibold text-emerald-900 flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5">
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                      <span>Boxes marcadas automaticamente</span>
                    </span>
                    <span className="font-mono tabular-nums text-emerald-800">
                      {formatCurrency(sumMoney(batchMarkSummary.matched.map((m) => m.valor)))}
                    </span>
                  </div>
                  <div className="divide-y divide-emerald-100 max-h-40 overflow-y-auto text-xs bg-white">
                    {batchMarkSummary.matched.map((entry) => (
                      <div
                        key={entry.item.uid}
                        className="px-3.5 py-2 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 truncate">
                            <span className="font-mono text-emerald-700 mr-1.5">
                              {entry.rawCode}
                            </span>
                            {entry.item.fornecedor}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate">
                            {entry.item.condominioNome} · Venc.{' '}
                            {formatIsoToBr(entry.item.vencimento)}
                          </div>
                        </div>
                        <span className="font-mono tabular-nums font-semibold text-emerald-700 shrink-0">
                          {formatCurrency(entry.valor)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Rodapé */}
        <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50/70 flex items-center justify-between gap-2">
          {!batchMarkSummary ? (
            <>
              <button
                type="button"
                onClick={onClose}
                disabled={batchMarkProcessing}
                className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-40"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={
                  batchMarkProcessing ||
                  (parsedBatchPreview.valid.length === 0 &&
                    parsedBatchPreview.invalid.length === 0)
                }
                onClick={onProcessBatchMark}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
              >
                {batchMarkProcessing ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Verificando e marcando...</span>
                  </>
                ) : (
                  <>
                    <ListChecks className="w-3.5 h-3.5" />
                    <span>
                      Processar e Marcar ({parsedBatchPreview.valid.length})
                    </span>
                  </>
                )}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={onResetSummary}
                className="px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Editar / Nova colagem
              </button>
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-slate-900 hover:bg-slate-800 text-white cursor-pointer"
              >
                Concluir
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
});

export interface DailySingleDeleteModalProps {
  item: LiquidacaoDiariaItem | null;
  deleting: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: () => void;
}

export const DailySingleDeleteModal: React.FC<DailySingleDeleteModalProps> = React.memo(({
  item,
  deleting,
  error,
  onClose,
  onConfirm,
}) => {
  if (!item) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={() => {
        if (!deleting) onClose();
      }}
    >
      <div
        className="bg-white rounded-2xl max-w-sm w-full p-5 shadow-2xl border border-slate-200 animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-col items-center text-center space-y-2.5">
          <div className="w-12 h-12 bg-rose-100 rounded-full flex items-center justify-center mb-1">
            <Trash2 className="w-6 h-6 text-rose-600" />
          </div>
          <h3 className="text-base font-bold text-slate-900">Excluir Despesa</h3>
          <p className="text-xs text-slate-600 leading-relaxed">
            Tem certeza de que deseja excluir esta despesa na Superlógica? Esta ação não poderá ser desfeita.
          </p>
          <div className="w-full mt-1 px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-left text-xs space-y-0.5">
            <p className="font-semibold text-slate-900 truncate">{item.fornecedor}</p>
            <p className="text-[11px] text-slate-500 truncate">{item.condominioNome}</p>
            <p className="text-[11px] text-slate-600 tabular-nums">
              Venc. {formatIsoToBr(item.vencimento)} ·{' '}
              <strong className="text-slate-900">{formatCurrency(item.valor)}</strong>
            </p>
          </div>
          {error && (
            <div className="w-full px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700 text-left">
              {error}
            </div>
          )}
        </div>

        <div className="flex gap-3 mt-5">
          <button
            type="button"
            disabled={deleting}
            onClick={onClose}
            className="flex-1 px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-xl transition-colors cursor-pointer disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={deleting}
            onClick={onConfirm}
            className="flex-1 px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold rounded-xl transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {deleting ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Excluindo...</span>
              </>
            ) : (
              <span>Excluir</span>
            )}
          </button>
        </div>
      </div>
    </div>
  );
});

export interface DailyBulkDeleteModalProps {
  isOpen: boolean;
  selectedCount: number;
  selectedTotalValue: number;
  selectedCondosCount: number;
  bulkDeleting: boolean;
  bulkDeleteProgress: { done: number; total: number; currentLabel: string } | null;
  bulkDeleteErrors: string[];
  onClose: () => void;
  onConfirm: () => void;
}

export const DailyBulkDeleteModal: React.FC<DailyBulkDeleteModalProps> = React.memo(({
  isOpen,
  selectedCount,
  selectedTotalValue,
  selectedCondosCount,
  bulkDeleting,
  bulkDeleteProgress,
  bulkDeleteErrors,
  onClose,
  onConfirm,
}) => {
  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={() => {
        if (!bulkDeleting) onClose();
      }}
    >
      <div
        className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl border border-slate-200 animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 bg-rose-50 border border-rose-100 rounded-xl flex items-center justify-center shrink-0">
            <Trash2 className="w-5 h-5 text-rose-600" />
          </div>
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-slate-900">
              Excluir despesas selecionadas
            </h3>
            <p className="text-xs text-slate-600 mt-1 leading-relaxed">
              Confirma a exclusão de{' '}
              <strong className="text-slate-900">
                {selectedCount}{' '}
                {selectedCount === 1 ? 'despesa' : 'despesas'}
              </strong>{' '}
              ({formatCurrency(selectedTotalValue)}) em {selectedCondosCount}{' '}
              {selectedCondosCount === 1 ? 'condomínio' : 'condomínios'} na Superlógica? Esta
              ação não poderá ser desfeita.
            </p>
          </div>
        </div>

        {bulkDeleteProgress && (
          <div className="mt-3.5 text-xs text-slate-600 flex items-center gap-2 tabular-nums">
            {bulkDeleting && <Loader2 className="w-3.5 h-3.5 animate-spin text-rose-600 shrink-0" />}
            <span className="truncate">
              Excluindo {bulkDeleteProgress.done} de {bulkDeleteProgress.total}
              {bulkDeleteProgress.currentLabel ? ` — ${bulkDeleteProgress.currentLabel}` : ''}...
            </span>
          </div>
        )}

        {bulkDeleteErrors.length > 0 && (
          <div className="mt-3.5 max-h-36 overflow-y-auto px-3 py-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 space-y-1">
            <p className="font-semibold">Não foi possível excluir alguns itens:</p>
            {bulkDeleteErrors.map((errMsg, idx) => (
              <p key={idx} className="text-[11px] leading-snug">
                • {errMsg}
              </p>
            ))}
          </div>
        )}

        <div className="flex items-center justify-end gap-2.5 mt-5">
          <button
            type="button"
            disabled={bulkDeleting}
            onClick={onClose}
            className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer disabled:opacity-50"
          >
            {bulkDeleteErrors.length > 0 ? 'Fechar' : 'Cancelar'}
          </button>
          {selectedCount > 0 && (
            <button
              type="button"
              disabled={bulkDeleting}
              onClick={onConfirm}
              className="px-4 py-2 text-xs font-semibold bg-rose-600 hover:bg-rose-700 text-white rounded-xl transition-colors inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {bulkDeleting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Excluindo...</span>
                </>
              ) : (
                <>
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Confirmar Exclusão ({selectedCount})</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
});
