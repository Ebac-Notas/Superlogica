import React from 'react';
import {
  Trash2,
  Loader2,
  CheckCircle2,
  Lock,
  Undo2,
  AlertTriangle,
  Terminal,
  X,
  Info,
  RefreshCw,
  Clock,
} from 'lucide-react';
import { ContaBancariaItem, DespesaItem } from '../../types';
import { BulkEligibilitySummary } from './expenseListHelpers';

interface ExpenseBulkDeleteModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  bulkActionRunning: boolean;
  bulkProgress: { done: number; total: number } | null;
  bulkEligibility: BulkEligibilitySummary;
  formatCurrency: (val: number) => string;
}

export const ExpenseBulkDeleteModal: React.FC<ExpenseBulkDeleteModalProps> = React.memo(
  ({
    isOpen,
    onClose,
    onConfirm,
    bulkActionRunning,
    bulkProgress,
    bulkEligibility,
    formatCurrency,
  }) => {
    if (!isOpen) return null;

    return (
      <div
        className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
        onClick={() => {
          if (!bulkActionRunning) onClose();
        }}
      >
        <div
          className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl border border-slate-200"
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
                  {bulkEligibility.deletable.length}{' '}
                  {bulkEligibility.deletable.length === 1 ? 'despesa' : 'despesas'}
                </strong>{' '}
                ({formatCurrency(bulkEligibility.deletableTotal)}) na Superlógica? Esta ação não
                poderá ser desfeita.
              </p>
            </div>
          </div>

          {(bulkEligibility.alreadyLiquidatedCount > 0 ||
            bulkEligibility.closedPeriodDeleteBlockedCount > 0) && (
            <div className="mt-3.5 px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600 space-y-1">
              {bulkEligibility.alreadyLiquidatedCount > 0 && (
                <p>
                  • {bulkEligibility.alreadyLiquidatedCount}{' '}
                  {bulkEligibility.alreadyLiquidatedCount === 1
                    ? 'item já liquidado será ignorado'
                    : 'itens já liquidados serão ignorados'}{' '}
                  (estorne antes para excluir).
                </p>
              )}
              {bulkEligibility.closedPeriodDeleteBlockedCount > 0 && (
                <p>
                  • {bulkEligibility.closedPeriodDeleteBlockedCount}{' '}
                  {bulkEligibility.closedPeriodDeleteBlockedCount === 1
                    ? 'item em período fechado será ignorado'
                    : 'itens em período fechado serão ignorados'}
                  .
                </p>
              )}
            </div>
          )}

          {bulkProgress && (
            <div className="mt-3.5 text-xs text-slate-600 flex items-center gap-2 tabular-nums">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-rose-600" />
              <span>
                Excluindo {bulkProgress.done} de {bulkProgress.total}...
              </span>
            </div>
          )}

          <div className="flex justify-end gap-2.5 mt-5">
            <button
              type="button"
              disabled={bulkActionRunning}
              onClick={onClose}
              className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-xl transition-colors cursor-pointer disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={bulkActionRunning || bulkEligibility.deletable.length === 0}
              onClick={onConfirm}
              className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold rounded-xl transition-colors cursor-pointer inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              {bulkActionRunning ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Excluindo...</span>
                </>
              ) : (
                <span>Confirmar exclusão</span>
              )}
            </button>
          </div>
        </div>
      </div>
    );
  }
);

interface ExpenseBulkLiquidateModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  bulkActionRunning: boolean;
  bulkProgress: { done: number; total: number } | null;
  bulkEligibility: BulkEligibilitySummary;
  bulkLiquidateDate: string;
  setBulkLiquidateDate: (val: string) => void;
  bulkLiquidateContaId: string;
  setBulkLiquidateContaId: (val: string) => void;
  bulkContasBancarias: ContaBancariaItem[];
  loadingBulkContas: boolean;
  bulkLiquidateClosedError: string | null;
  bulkModalError: string | null;
  setBulkModalError: (val: string | null) => void;
  formatCurrency: (val: number) => string;
}

export const ExpenseBulkLiquidateModal: React.FC<ExpenseBulkLiquidateModalProps> = React.memo(
  ({
    isOpen,
    onClose,
    onConfirm,
    bulkActionRunning,
    bulkProgress,
    bulkEligibility,
    bulkLiquidateDate,
    setBulkLiquidateDate,
    bulkLiquidateContaId,
    setBulkLiquidateContaId,
    bulkContasBancarias,
    loadingBulkContas,
    bulkLiquidateClosedError,
    bulkModalError,
    setBulkModalError,
    formatCurrency,
  }) => {
    if (!isOpen) return null;

    return (
      <div
        className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
        onClick={() => {
          if (!bulkActionRunning) onClose();
        }}
      >
        <div
          className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl border border-slate-200"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 bg-emerald-50 border border-emerald-100 rounded-xl flex items-center justify-center shrink-0">
              <CheckCircle2 className="w-5 h-5 text-emerald-600" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-semibold text-slate-900">
                Liquidar despesas selecionadas
              </h3>
              <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                Confirma a liquidação de{' '}
                <strong className="text-slate-900">
                  {bulkEligibility.liquidatable.length}{' '}
                  {bulkEligibility.liquidatable.length === 1
                    ? 'despesa em aberto'
                    : 'despesas em aberto'}
                </strong>{' '}
                totalizando{' '}
                <strong className="text-slate-900 tabular-nums">
                  {formatCurrency(bulkEligibility.liquidatableTotal)}
                </strong>
                ?
              </p>
            </div>
          </div>

          <div className="mt-4 space-y-3">
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                Data de pagamento *
              </label>
              <input
                type="date"
                value={bulkLiquidateDate}
                onChange={(e) => {
                  setBulkLiquidateDate(e.target.value);
                  setBulkModalError(null);
                }}
                disabled={bulkActionRunning}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
              />
            </div>

            {bulkEligibility.singleCondoIdForLiquidate && (
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">
                  Conta bancária
                </label>
                <select
                  value={bulkLiquidateContaId}
                  onChange={(e) => setBulkLiquidateContaId(e.target.value)}
                  disabled={bulkActionRunning || loadingBulkContas}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                >
                  <option value="">
                    {loadingBulkContas
                      ? 'Carregando contas...'
                      : 'Manter conta padrão de cada despesa'}
                  </option>
                  {bulkContasBancarias.map((cb) => (
                    <option key={cb.id} value={cb.id}>
                      {cb.descricao}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {bulkEligibility.alreadyLiquidatedCount > 0 && (
              <div className="px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
                {bulkEligibility.alreadyLiquidatedCount}{' '}
                {bulkEligibility.alreadyLiquidatedCount === 1
                  ? 'item já liquidado será ignorado.'
                  : 'itens já liquidados serão ignorados.'}
              </div>
            )}

            {(bulkLiquidateClosedError || bulkModalError) && (
              <div className="px-3 py-2 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 flex items-start gap-2">
                <Lock className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{bulkLiquidateClosedError || bulkModalError}</span>
              </div>
            )}

            {bulkProgress && (
              <div className="text-xs text-slate-600 flex items-center gap-2 tabular-nums">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-600" />
                <span>
                  Liquidando {bulkProgress.done} de {bulkProgress.total}...
                </span>
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2.5 mt-5">
            <button
              type="button"
              disabled={bulkActionRunning}
              onClick={onClose}
              className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-xl transition-colors cursor-pointer disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={
                bulkActionRunning ||
                bulkEligibility.liquidatable.length === 0 ||
                Boolean(bulkLiquidateClosedError)
              }
              onClick={onConfirm}
              className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-xl transition-colors cursor-pointer inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              {bulkActionRunning ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Liquidando...</span>
                </>
              ) : (
                <span>Confirmar liquidação</span>
              )}
            </button>
          </div>
        </div>
      </div>
    );
  }
);

interface ExpenseSingleDeleteModalProps {
  isOpen: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export const ExpenseSingleDeleteModal: React.FC<ExpenseSingleDeleteModalProps> = React.memo(
  ({ isOpen, onCancel, onConfirm }) => {
    if (!isOpen) return null;

    return (
      <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
        <div className="bg-white rounded-2xl max-w-sm w-full p-5 shadow-2xl border border-slate-200 animate-in fade-in zoom-in-95 duration-150">
          <div className="flex flex-col items-center text-center space-y-3">
            <div className="w-12 h-12 bg-rose-100 rounded-full flex items-center justify-center mb-1">
              <Trash2 className="w-6 h-6 text-rose-600" />
            </div>
            <h3 className="text-lg font-bold text-slate-900">Excluir Despesa</h3>
            <p className="text-sm text-slate-500">
              Tem certeza de que deseja excluir esta despesa na Superlógica? Esta ação não poderá ser
              desfeita.
            </p>
          </div>

          <div className="flex gap-3 mt-6">
            <button
              type="button"
              onClick={onCancel}
              className="flex-1 px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-sm font-semibold rounded-xl transition-colors"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={onConfirm}
              className="flex-1 px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white text-sm font-semibold rounded-xl transition-colors"
            >
              Excluir
            </button>
          </div>
        </div>
      </div>
    );
  }
);

interface ExpenseEstornoModalProps {
  despesa: DespesaItem | null;
  estornando: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  formatCurrency: (val: number) => string;
  formatDate: (dateStr: string) => string;
}

export const ExpenseEstornoModal: React.FC<ExpenseEstornoModalProps> = React.memo(
  ({ despesa, estornando, onCancel, onConfirm, formatCurrency, formatDate }) => {
    if (!despesa) return null;

    return (
      <div
        className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
        onClick={() => {
          if (!estornando) onCancel();
        }}
      >
        <div
          className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl border border-slate-200 animate-in fade-in zoom-in-95 duration-150"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex flex-col items-center text-center space-y-2.5">
            <div className="w-12 h-12 bg-amber-100 rounded-full flex items-center justify-center mb-1">
              <Undo2 className="w-6 h-6 text-amber-700" />
            </div>
            <h3 className="text-lg font-bold text-slate-900">Confirmar Estorno de Liquidação</h3>
            <p className="text-xs sm:text-sm text-slate-600">
              Tem certeza de que deseja estornar a liquidação desta despesa na Superlógica?
            </p>
          </div>

          <div className="mt-4 p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">Fornecedor:</span>
              <strong className="text-slate-900 truncate max-w-[230px]">
                {despesa.fornecedor}
              </strong>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">Valor:</span>
              <strong className="text-slate-900 font-mono">{formatCurrency(despesa.valor)}</strong>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">Liquidada em:</span>
              <strong className="text-emerald-700">
                {formatDate(despesa.dataLiquidacao || '')}
              </strong>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">Vencimento:</span>
              <span className="text-slate-700 font-medium">{formatDate(despesa.vencimento)}</span>
            </div>
          </div>

          <div className="mt-3 p-3 rounded-xl bg-amber-50 border border-amber-200 flex items-start gap-2 text-xs text-amber-900">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <span>
              Ao estornar, o lançamento voltará ao status <strong>Pendente</strong> e a movimentação
              será removida da conciliação e do demonstrativo do período.
            </span>
          </div>

          <div className="flex gap-3 mt-5">
            <button
              type="button"
              onClick={onCancel}
              disabled={estornando}
              className="flex-1 px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-sm font-semibold rounded-xl transition-colors cursor-pointer disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={onConfirm}
              disabled={estornando}
              className="flex-1 px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white text-sm font-semibold rounded-xl transition-colors cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              {estornando ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Estornando...</span>
                </>
              ) : (
                <>
                  <Undo2 className="w-4 h-4" />
                  <span>Confirmar Estorno</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    );
  }
);

interface ExpenseDiagnosticsModalProps {
  isOpen: boolean;
  onClose: () => void;
  despesas: DespesaItem[];
  condominioId?: string;
  onRefresh: (opts: {
    comStatus: 'todas' | 'liquidadas' | 'pendentes';
    filtrarpor?: 'vencimento' | 'liquidacao' | 'competencia';
    fetchAllPages: boolean;
    forceRefresh: boolean;
  }) => void;
}

export const ExpenseDiagnosticsModal: React.FC<ExpenseDiagnosticsModalProps> = React.memo(
  ({ isOpen, onClose, despesas, condominioId, onRefresh }) => {
    if (!isOpen) return null;

    return (
      <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
        <div className="bg-white rounded-2xl max-w-2xl w-full max-h-[90vh] flex flex-col shadow-2xl border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95 duration-150">
          <div className="p-4 border-b border-slate-200 bg-slate-900 text-white flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Terminal className="w-5 h-5 text-emerald-400" />
              <div>
                <h3 className="text-sm font-bold">Diagnóstico da API Superlógica</h3>
                <p className="text-[11px] text-slate-400">
                  Verificação de despesas liquidadas, pendentes e parâmetros da Edge Function
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="p-4 overflow-y-auto space-y-4 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl">
                <div className="text-slate-500 text-[10px] font-medium">Total em Memória</div>
                <div className="text-lg font-bold text-slate-900">{despesas.length}</div>
              </div>
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl">
                <div className="text-amber-700 text-[10px] font-medium">A Pagar (Pendentes)</div>
                <div className="text-lg font-bold text-amber-900">
                  {despesas.filter((d) => !d.liquidada).length}
                </div>
              </div>
              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl">
                <div className="text-emerald-700 text-[10px] font-medium">Pagas (Liquidadas)</div>
                <div className="text-lg font-bold text-emerald-900">
                  {despesas.filter((d) => d.liquidada).length}
                </div>
              </div>
              <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl">
                <div className="text-blue-700 text-[10px] font-medium">ID Condomínio Atual</div>
                <div className="text-lg font-bold text-blue-900">#{condominioId}</div>
              </div>
            </div>

            <div className="p-3 bg-blue-50/70 border border-blue-200 rounded-xl text-blue-900 text-xs space-y-1.5">
              <div className="font-semibold flex items-center gap-1.5 text-blue-950">
                <Info className="w-4 h-4 text-blue-600 shrink-0" />
                <span>Dica de Implementação no Supabase Edge Functions:</span>
              </div>
              <p className="text-[11px] text-blue-800 leading-relaxed">
                Para que a Edge Function do Supabase receba as despesas liquidadas, certifique-se de
                que a função foi implantada com os novos parâmetros:
              </p>
              <div className="p-2 bg-slate-900 text-slate-100 rounded-lg font-mono text-[11px] select-all">
                supabase functions deploy superlogica-proxy
              </div>
            </div>

            <div className="space-y-2">
              <div className="font-semibold text-slate-800">
                Testar Requisição Imediata na API:
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onRefresh({ comStatus: 'todas', fetchAllPages: true, forceRefresh: true });
                  }}
                  className="p-2.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-semibold flex items-center justify-center gap-1.5 cursor-pointer text-center"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Buscar TODAS</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onRefresh({
                      comStatus: 'liquidadas',
                      filtrarpor: 'liquidacao',
                      fetchAllPages: true,
                      forceRefresh: true,
                    });
                  }}
                  className="p-2.5 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl font-semibold flex items-center justify-center gap-1.5 cursor-pointer text-center"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Apenas LIQUIDADAS</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onRefresh({ comStatus: 'pendentes', fetchAllPages: true, forceRefresh: true });
                  }}
                  className="p-2.5 bg-amber-600 hover:bg-amber-700 text-white rounded-xl font-semibold flex items-center justify-center gap-1.5 cursor-pointer text-center"
                >
                  <Clock className="w-3.5 h-3.5" />
                  <span>Apenas PENDENTES</span>
                </button>
              </div>
            </div>

            {despesas.length > 0 && (
              <div className="space-y-1.5">
                <div className="font-semibold text-slate-800">
                  Amostra dos Dados Recebidos (Primeiras 5 despesas):
                </div>
                <div className="bg-slate-900 text-emerald-400 p-3 rounded-xl font-mono text-[10px] max-h-48 overflow-y-auto whitespace-pre-wrap">
                  {JSON.stringify(
                    despesas.slice(0, 5).map((d) => ({
                      id: d.id,
                      fornecedor: d.fornecedor,
                      valor: d.valor,
                      vencimento: d.vencimento,
                      liquidada: d.liquidada,
                      dataLiquidacao: d.dataLiquidacao,
                      recorrente: d.recorrente,
                    })),
                    null,
                    2
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="p-3 bg-slate-50 border-t border-slate-200 flex justify-end">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 bg-slate-200 hover:bg-slate-300 text-slate-800 rounded-xl font-semibold text-xs transition-colors cursor-pointer"
            >
              Fechar
            </button>
          </div>
        </div>
      </div>
    );
  }
);
