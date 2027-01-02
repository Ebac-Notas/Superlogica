import React from 'react';
import {
  Repeat,
  X,
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  Check,
  Landmark,
  Wallet,
  Tag,
} from 'lucide-react';
import { DespesaItem } from '../../types';
import { SoftBadge } from '../ui/DesignSystem';
import {
  RecorrenciaModalState,
  OrigemModalState,
  getOrigemDisplayMeta,
} from './expenseListHelpers';

interface ExpenseRecorrenciaModalProps {
  modal: RecorrenciaModalState;
  setModal: React.Dispatch<React.SetStateAction<RecorrenciaModalState>>;
  onConfirm: () => void;
  getExpenseCondominioNome: (desp?: DespesaItem | null) => string;
  formatDate: (dateStr: string) => string;
}

export const ExpenseRecorrenciaModal: React.FC<ExpenseRecorrenciaModalProps> = React.memo(
  ({ modal, setModal, onConfirm, getExpenseCondominioNome, formatDate }) => {
    if (!modal.isOpen || !modal.despesa) return null;

    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs animate-in fade-in duration-150"
        onClick={() => {
          if (!modal.loading) {
            setModal((prev) => ({ ...prev, isOpen: false }));
          }
        }}
      >
        <div
          className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-md w-full overflow-hidden animate-in zoom-in-95 duration-150"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="p-5 border-b border-slate-100 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-purple-100 text-purple-600 flex items-center justify-center shrink-0">
                <Repeat className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Alterar Tipo de Recorrência
                </h3>
                <p className="text-xs text-slate-500">
                  Confirmar alteração para a despesa selecionada
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => !modal.loading && setModal((prev) => ({ ...prev, isOpen: false }))}
              disabled={modal.loading}
              className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer disabled:opacity-50"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="p-5 space-y-4">
            <div>
              <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1.5">
                Despesa Selecionada:
              </label>
              <div className="bg-slate-50 p-2.5 rounded-xl border border-slate-200">
                <div className="text-xs text-slate-800 flex items-center justify-between gap-2 py-0.5">
                  <div className="truncate min-w-0">
                    <strong className="text-slate-900 font-semibold">
                      {modal.despesa.fornecedor}
                    </strong>
                    <span className="text-slate-500 ml-1.5 text-[11px] truncate">
                      ({getExpenseCondominioNome(modal.despesa)} • Venc.{' '}
                      {formatDate(modal.despesa.vencimento)})
                    </span>
                  </div>
                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 shrink-0">
                    {modal.despesa.recorrente === 'recorrente_fixa'
                      ? 'Fixa'
                      : modal.despesa.recorrente === 'recorrente_variavel'
                      ? 'Variável'
                      : modal.despesa.recorrente === 'sindico'
                      ? 'Síndico'
                      : modal.despesa.recorrente === 'extraordinaria'
                      ? 'Não Recorrente'
                      : 'Avulsa'}
                  </span>
                </div>
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-800 mb-2">
                Selecione o Novo Tipo de Recorrência:
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setModal((prev) => ({ ...prev, novoTipo: 'recorrente_fixa' }))}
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
                  onClick={() => setModal((prev) => ({ ...prev, novoTipo: 'recorrente_variavel' }))}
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
                  onClick={() => setModal((prev) => ({ ...prev, novoTipo: 'sindico' }))}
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
                  onClick={() => setModal((prev) => ({ ...prev, novoTipo: 'extraordinaria' }))}
                  className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                    modal.novoTipo === 'extraordinaria'
                      ? 'border-slate-600 bg-slate-100 text-slate-900 ring-2 ring-slate-400/50'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <div className="font-bold text-xs">Não Recorrente / Avulsa</div>
                  <div className="text-[10px] opacity-75 mt-0.5">
                    Despesa pontual (sem recorrência)
                  </div>
                </button>
              </div>
            </div>

            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl flex items-start gap-2.5 text-xs text-amber-900">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span>
                Esta alteração atualizará o cadastro de recorrência desta despesa na Superlógica e
                realocará automaticamente o item para a aba correspondente.
              </span>
            </div>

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

          <div className="p-4 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setModal((prev) => ({ ...prev, isOpen: false }))}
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
                  <span>Confirmar Alteração</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    );
  }
);

interface ExpenseOrigemModalProps {
  modal: OrigemModalState;
  setModal: React.Dispatch<React.SetStateAction<OrigemModalState>>;
  onConfirm: () => void;
  formatCurrency: (val: number) => string;
  formatDate: (dateStr: string) => string;
}

export const ExpenseOrigemModal: React.FC<ExpenseOrigemModalProps> = React.memo(
  ({ modal, setModal, onConfirm, formatCurrency, formatDate }) => {
    if (!modal.isOpen || !modal.despesa) return null;

    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs animate-in fade-in duration-150"
        onClick={() => {
          if (!modal.loading) {
            setModal((prev) => ({ ...prev, isOpen: false }));
          }
        }}
      >
        <div
          className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-md w-full overflow-hidden animate-in zoom-in-95 duration-150"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="p-5 border-b border-slate-100 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
                <Landmark className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">Alterar Origem do Recurso</h3>
                <p className="text-xs text-slate-500">
                  Confirmar alteração do grupo de saldo na Superlógica
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => !modal.loading && setModal((prev) => ({ ...prev, isOpen: false }))}
              disabled={modal.loading}
              className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer disabled:opacity-50"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="p-5 space-y-4">
            <div>
              <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1.5">
                Despesa em Aberto:
              </label>
              <div className="bg-slate-50 p-2.5 rounded-xl border border-slate-200">
                <div className="text-xs text-slate-800 flex items-center justify-between gap-2 py-0.5">
                  <div className="truncate min-w-0">
                    <strong className="text-slate-900 font-semibold">
                      {modal.despesa.fornecedor}
                    </strong>
                    <span className="text-slate-500 ml-1.5 text-[11px] truncate">
                      ({formatCurrency(modal.despesa.valor)} • Venc.{' '}
                      {formatDate(modal.despesa.vencimento)})
                    </span>
                  </div>
                  <SoftBadge
                    variant={getOrigemDisplayMeta(modal.origemAtualId).variant}
                    shape="rounded"
                    className="text-[10px] px-1.5 py-0.5 shrink-0"
                  >
                    {getOrigemDisplayMeta(modal.origemAtualId).label}
                  </SoftBadge>
                </div>
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-800 mb-2">
                Selecione a Nova Origem do Recurso:
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <button
                  type="button"
                  disabled={modal.loading}
                  onClick={() => setModal((prev) => ({ ...prev, novaOrigemId: '1', error: null }))}
                  className={`p-3 rounded-xl border text-left transition-all cursor-pointer disabled:opacity-50 ${
                    modal.novaOrigemId === '1'
                      ? 'border-slate-600 bg-slate-100 text-slate-900 ring-2 ring-slate-400/50'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-bold text-xs">
                    <Wallet className="w-3.5 h-3.5 shrink-0" />
                    <span>Ordinário</span>
                  </div>
                  <div className="text-[10px] opacity-75 mt-1">Saldo ordinário</div>
                </button>

                <button
                  type="button"
                  disabled={modal.loading}
                  onClick={() => setModal((prev) => ({ ...prev, novaOrigemId: '2', error: null }))}
                  className={`p-3 rounded-xl border text-left transition-all cursor-pointer disabled:opacity-50 ${
                    modal.novaOrigemId === '2'
                      ? 'border-rose-500 bg-[#FEF2F2] text-[#B91C1C] ring-2 ring-rose-300/60'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-bold text-xs">
                    <Tag className="w-3.5 h-3.5 shrink-0" />
                    <span>Taxa Extra</span>
                  </div>
                  <div className="text-[10px] opacity-75 mt-1">Extraordinário / obras</div>
                </button>

                <button
                  type="button"
                  disabled={modal.loading}
                  onClick={() => setModal((prev) => ({ ...prev, novaOrigemId: '3', error: null }))}
                  className={`p-3 rounded-xl border text-left transition-all cursor-pointer disabled:opacity-50 ${
                    modal.novaOrigemId === '3'
                      ? 'border-purple-500 bg-purple-50 text-purple-800 ring-2 ring-purple-300/60'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-bold text-xs">
                    <Landmark className="w-3.5 h-3.5 shrink-0" />
                    <span>Fundo de Reserva</span>
                  </div>
                  <div className="text-[10px] opacity-75 mt-1">Reserva do condomínio</div>
                </button>
              </div>
            </div>

            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl flex items-start gap-2.5 text-xs text-amber-900">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span>
                Esta alteração atualizará a origem do recurso (grupo de saldo) desta despesa em
                aberto diretamente na Superlógica.
              </span>
            </div>

            {modal.error && (
              <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs font-bold text-rose-700">
                {modal.error}
              </div>
            )}

            {modal.successMessage && (
              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs font-bold text-emerald-800 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>{modal.successMessage}</span>
              </div>
            )}
          </div>

          <div className="p-4 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setModal((prev) => ({ ...prev, isOpen: false }))}
              disabled={modal.loading}
              className="px-4 py-2 text-xs font-bold bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-xl transition-colors cursor-pointer disabled:opacity-50"
            >
              Cancelar
            </button>

            <button
              type="button"
              onClick={onConfirm}
              disabled={
                modal.loading ||
                !!modal.successMessage ||
                modal.novaOrigemId === modal.origemAtualId
              }
              className="px-4 py-2 text-xs font-bold bg-[#2563EB] hover:bg-blue-700 text-white rounded-xl transition-colors shadow-2xs cursor-pointer flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {modal.loading ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>Salvando...</span>
                </>
              ) : (
                <>
                  <Check className="w-4 h-4" />
                  <span>Confirmar Alteração</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    );
  }
);
