import React from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Repeat,
  X,
} from 'lucide-react';
import { TipoRecorrencia } from '../../types';
import { isValidAnalyticalAccountCode } from '../../lib/superlogica';
import { sumMoney } from '../../lib/money';
import {
  BulkLaunchModalState,
  RecorrenciaChangeModalState,
  formatMoneyBR,
  parseMoneyBR,
} from './pendingRecurrentHelpers';

export interface RecorrenciaChangeModalProps {
  modal: RecorrenciaChangeModalState;
  onClose: () => void;
  onSelectTipo: (tipo: TipoRecorrencia) => void;
  onConfirm: () => void;
}

export const RecorrenciaChangeModal: React.FC<RecorrenciaChangeModalProps> = React.memo(({
  modal,
  onClose,
  onSelectTipo,
  onConfirm,
}) => {
  if (!modal.isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs animate-in fade-in duration-150">
      <div className="bg-white border border-slate-200 rounded-2xl shadow-2xl max-w-lg w-full overflow-hidden animate-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="p-5 border-b border-slate-100 flex items-center justify-between bg-slate-50/70">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-purple-100 text-purple-700 flex items-center justify-center">
              <Repeat className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900">
                Alterar Tipo de Recorrência
              </h3>
              <p className="text-xs text-slate-500">
                {modal.items.length === 1
                  ? 'Confirmar alteração para a despesa selecionada'
                  : `Confirmar alteração em lote para ${modal.items.length} despesas`}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => !modal.loading && onClose()}
            disabled={modal.loading}
            className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer disabled:opacity-50"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {/* Itens afetados */}
          <div>
            <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1.5">
              {modal.items.length === 1 ? 'Despesa Selecionada:' : 'Despesas Afetadas:'}
            </label>
            <div className="max-h-40 overflow-y-auto space-y-1.5 bg-slate-50 p-2.5 rounded-xl border border-slate-200">
              {modal.items.map((it) => (
                <div
                  key={it.id}
                  className="text-xs text-slate-800 flex items-center justify-between gap-2 py-0.5"
                >
                  <div className="truncate min-w-0">
                    <strong className="text-slate-900 font-semibold">{it.fornecedor}</strong>
                    <span className="text-slate-500 ml-1.5 text-[11px] truncate">
                      ({it.condominioNome} • Dia {String(it.diaVencimentoPrevisto).padStart(2, '0')})
                    </span>
                  </div>
                  <span className="text-[10px] font-bold px-1.5 py-0.2 rounded bg-slate-200 text-slate-700 shrink-0">
                    {it.tipoRecorrencia === 'recorrente_fixa'
                      ? 'Fixa'
                      : it.tipoRecorrencia === 'sindico'
                      ? 'Síndico'
                      : 'Variável'}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Seletor do Novo Tipo */}
          <div>
            <label className="block text-xs font-bold text-slate-800 mb-2">
              Selecione o Novo Tipo de Recorrência:
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => onSelectTipo('recorrente_fixa')}
                className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                  modal.novoTipo === 'recorrente_fixa'
                    ? 'border-[#8cc63f] bg-[#8cc63f]/10 text-[#3b5e12] ring-2 ring-[#8cc63f]/50'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <div className="font-bold text-xs">Recorrente Fixa</div>
                <div className="text-[10px] opacity-75 mt-0.5">Valor e vencimento constantes</div>
              </button>

              <button
                type="button"
                onClick={() => onSelectTipo('recorrente_variavel')}
                className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                  modal.novoTipo === 'recorrente_variavel'
                    ? 'border-amber-500 bg-amber-50 text-amber-900 ring-2 ring-amber-400/50'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <div className="font-bold text-xs">Recorrente Variável</div>
                <div className="text-[10px] opacity-75 mt-0.5">Água, luz, gás, consumo</div>
              </button>

              <button
                type="button"
                onClick={() => onSelectTipo('sindico')}
                className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                  modal.novoTipo === 'sindico'
                    ? 'border-purple-500 bg-purple-50 text-purple-900 ring-2 ring-purple-400/50'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <div className="font-bold text-xs">Síndico</div>
                <div className="text-[10px] opacity-75 mt-0.5">Pró-labore ou honorários</div>
              </button>

              <button
                type="button"
                onClick={() => onSelectTipo('extraordinaria')}
                className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                  modal.novoTipo === 'extraordinaria'
                    ? 'border-slate-600 bg-slate-100 text-slate-900 ring-2 ring-slate-400/50'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <div className="font-bold text-xs">Não Recorrente / Avulsa</div>
                <div className="text-[10px] opacity-75 mt-0.5">Retirar da recorrência (pontual)</div>
              </button>
            </div>
          </div>

          {/* Mensagem de confirmação explicativa */}
          <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl flex items-start gap-2.5 text-xs text-amber-900">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <span>
              {modal.novoTipo === 'extraordinaria'
                ? 'Esta alteração marcará esta(s) despesa(s) como Não Recorrente na Superlógica e a(s) removerá automaticamente da lista de Despesas Recorrentes Não Lançadas.'
                : 'Esta alteração atualizará o cadastro de recorrência desta(s) despesa(s) na Superlógica e realocará automaticamente o item para a aba correspondente.'}
            </span>
          </div>

          {/* Feedback de Erro ou Sucesso */}
          {modal.error && (
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs font-bold text-rose-700">
              {modal.error}
            </div>
          )}

          {modal.successMessage && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs font-bold text-emerald-800 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              <span>{modal.successMessage}</span>
            </div>
          )}
        </div>

        {/* Footer Buttons */}
        <div className="p-4 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            disabled={modal.loading}
            className="px-4 py-2 text-xs font-bold bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-xl transition-colors cursor-pointer disabled:opacity-50"
          >
            Cancelar
          </button>

          <button
            type="button"
            onClick={onConfirm}
            disabled={modal.loading || !!modal.successMessage}
            className="px-4 py-2 text-xs font-bold bg-purple-600 hover:bg-purple-700 text-white rounded-xl transition-colors shadow-2xs cursor-pointer flex items-center gap-2 disabled:opacity-50"
          >
            {modal.loading ? (
              <>
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                <span>Salvando...</span>
              </>
            ) : (
              <>
                <Check className="w-4 h-4" />
                <span>
                  {modal.novoTipo === 'extraordinaria'
                    ? 'Remover da Recorrência'
                    : 'Confirmar Alteração'}
                </span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
});

export interface BulkRecurrentLaunchModalProps {
  modal: BulkLaunchModalState;
  onClose: () => void;
  onChangeRowVencimento: (idx: number, val: string) => void;
  onChangeRowValor: (idx: number, val: string) => void;
  onRemoveRow: (idx: number) => void;
  onConfirm: () => void;
}

export const BulkRecurrentLaunchModal: React.FC<BulkRecurrentLaunchModalProps> = React.memo(({
  modal,
  onClose,
  onChangeRowVencimento,
  onChangeRowValor,
  onRemoveRow,
  onConfirm,
}) => {
  if (!modal.isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/55 backdrop-blur-xs animate-in fade-in duration-150">
      <div className="bg-white border border-slate-200 rounded-2xl shadow-2xl max-w-3xl w-full max-h-[88vh] flex flex-col overflow-hidden animate-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50/80 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
              <Repeat className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm sm:text-base font-bold text-slate-900">
                Lançar Despesas Recorrentes Marcadas
              </h3>
              <p className="text-xs text-slate-500">
                {modal.preparing
                  ? `Preparando ${modal.preparedCount} de ${modal.totalToPrepare} despesas...`
                  : `Revise vencimentos e valores antes de confirmar o envio para a Superlógica`}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={modal.submitting || modal.preparing}
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-200/70 cursor-pointer disabled:opacity-40"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 overflow-y-auto flex-1 space-y-3">
          {modal.preparing ? (
            <div className="py-12 text-center space-y-3">
              <Loader2 className="w-7 h-7 text-emerald-600 animate-spin mx-auto" />
              <p className="text-xs font-semibold text-slate-700">
                Carregando complementos e contas contábeis ({modal.preparedCount}/{modal.totalToPrepare})...
              </p>
            </div>
          ) : (
            <>
              {modal.finished && (() => {
                const okCount = modal.rows.filter((r) => r.status === 'success').length;
                const errCount = modal.rows.filter((r) => r.status === 'error').length;
                return (
                  <div
                    className={`p-3 rounded-xl border text-xs font-semibold flex items-center gap-2 ${
                      errCount === 0
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                        : 'bg-amber-50 border-amber-200 text-amber-900'
                    }`}
                  >
                    {errCount === 0 ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    )}
                    <span>
                      {errCount === 0
                        ? `${okCount} ${okCount === 1 ? 'despesa lançada' : 'despesas lançadas'} com sucesso na Superlógica!`
                        : `${okCount} lançada(s) com sucesso e ${errCount} com pendência/erro.`}
                    </span>
                  </div>
                );
              })()}

              <div className="border border-slate-200 rounded-xl overflow-hidden divide-y divide-slate-100">
                {modal.rows.map((row, idx) => {
                  const isLocked = modal.submitting || row.status === 'success';
                  const missingConta = !isValidAnalyticalAccountCode(row.prefill.contaContabil);

                  return (
                    <div
                      key={row.item.id}
                      className={`p-3 flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-3 ${
                        row.status === 'success'
                          ? 'bg-emerald-50/40'
                          : row.status === 'error'
                          ? 'bg-rose-50/40'
                          : 'bg-white'
                      }`}
                    >
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-slate-900 truncate">
                            {row.prefill.fornecedor}
                          </span>
                          {row.status === 'launching' && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-blue-700 bg-blue-50 px-1.5 py-0.5 rounded shrink-0">
                              <Loader2 className="w-3 h-3 animate-spin" />
                              Lançando...
                            </span>
                          )}
                          {row.status === 'success' && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700 bg-emerald-100 px-1.5 py-0.5 rounded shrink-0">
                              <Check className="w-3 h-3" />
                              Lançada
                            </span>
                          )}
                        </div>

                        <p className="text-[11px] text-slate-500 truncate mt-0.5">
                          {row.prefill.contaContabil
                            ? `${row.prefill.contaContabil} · ${row.prefill.descricaoConta || ''}`
                            : 'Conta categoria não identificada'}
                          {row.prefill.complemento ? ` — ${row.prefill.complemento}` : ''}
                        </p>

                        {missingConta && row.status === 'pending' && (
                          <p className="text-[11px] font-medium text-amber-700 mt-0.5">
                            Sem conta analítica vinculada: remova do lote ou lance individualmente.
                          </p>
                        )}

                        {row.status === 'error' && row.errorMsg && (
                          <p className="text-[11px] font-semibold text-rose-600 mt-0.5">
                            {row.errorMsg}
                          </p>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <div>
                          <label className="block text-[10px] font-semibold text-slate-400 mb-0.5">
                            Vencimento
                          </label>
                          <input
                            type="date"
                            value={row.vencimento}
                            disabled={isLocked}
                            onChange={(e) => onChangeRowVencimento(idx, e.target.value)}
                            className="px-2 py-1 text-xs border border-slate-200 rounded-lg bg-white text-slate-800 disabled:bg-slate-100"
                          />
                        </div>

                        <div className="w-28">
                          <label className="block text-[10px] font-semibold text-slate-400 mb-0.5">
                            Valor (R$)
                          </label>
                          <input
                            type="text"
                            value={row.valorText}
                            disabled={isLocked}
                            onChange={(e) => onChangeRowValor(idx, e.target.value)}
                            onBlur={() => {
                              const parsed = parseMoneyBR(row.valorText);
                              if (parsed > 0) {
                                onChangeRowValor(idx, formatMoneyBR(parsed));
                              }
                            }}
                            placeholder="0,00"
                            className="w-full px-2 py-1 text-xs font-semibold text-right border border-slate-200 rounded-lg bg-white text-slate-800 disabled:bg-slate-100 tabular-nums"
                          />
                        </div>

                        {!modal.submitting && row.status !== 'success' && (
                          <button
                            type="button"
                            onClick={() => onRemoveRow(idx)}
                            className="mt-4 p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                            title="Remover este item do lote"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        {!modal.preparing && (() => {
          const pendingRows = modal.rows.filter((r) => r.status !== 'success');
          const totalLote = sumMoney(modal.rows.map((r) => parseMoneyBR(r.valorText)));
          return (
            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
              <div className="text-xs text-slate-600">
                <strong>{modal.rows.length}</strong>{' '}
                {modal.rows.length === 1 ? 'despesa' : 'despesas'} · Total:{' '}
                <strong className="text-slate-900 tabular-nums">
                  {totalLote.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                </strong>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={modal.submitting}
                  onClick={onClose}
                  className="px-4 py-2 text-xs font-bold bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-xl transition-colors cursor-pointer disabled:opacity-50"
                >
                  {modal.finished && pendingRows.length === 0 ? 'Fechar' : 'Cancelar'}
                </button>

                {pendingRows.length > 0 && (
                  <button
                    type="button"
                    disabled={modal.submitting}
                    onClick={onConfirm}
                    className="px-4 py-2 text-xs font-bold bg-[#8cc63f] hover:bg-[#7bb334] text-white rounded-xl transition-colors shadow-2xs cursor-pointer inline-flex items-center gap-1.5 disabled:opacity-60"
                  >
                    {modal.submitting ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Lançando...</span>
                      </>
                    ) : (
                      <>
                        <Check className="w-4 h-4" />
                        <span>
                          {modal.finished
                            ? `Tentar novamente (${pendingRows.length})`
                            : `Confirmar e Lançar (${pendingRows.length})`}
                        </span>
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>
          );
        })()}
      </div>
    </div>
  );
});
