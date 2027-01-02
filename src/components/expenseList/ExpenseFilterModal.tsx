import React from 'react';
import { Calendar, X, Building2, Layers, ChevronUp, ChevronDown } from 'lucide-react';
import { FORMAS_PAGAMENTO, getFormaPagamentoNome } from '../../types';
import {
  DateFilterMode,
  ModalDateType,
  MONTH_FULL_NAMES,
} from './expenseListHelpers';

interface ExpenseFilterModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (e: React.FormEvent) => void;
  condominioId?: string;
  condominioNome?: string;
  lastSpecificCondominio?: { id: string; nome: string } | null;
  draftClientScope: 'atual' | 'todos';
  setDraftClientScope: (val: 'atual' | 'todos') => void;
  draftDateMode: DateFilterMode;
  setDraftDateMode: (val: DateFilterMode) => void;
  draftMonth: number;
  setDraftMonth: (val: number) => void;
  draftYear: number;
  setDraftYear: (val: number) => void;
  yearOptions: number[];
  draftStartDate: string;
  setDraftStartDate: (val: string) => void;
  draftEndDate: string;
  setDraftEndDate: (val: string) => void;
  draftApiStatus: 'todas' | 'pendentes' | 'liquidadas';
  setDraftApiStatus: (val: 'todas' | 'pendentes' | 'liquidadas') => void;
  draftDateType: ModalDateType;
  setDraftDateType: (val: ModalDateType) => void;
  isDraftFormaPagExpanded: boolean;
  setIsDraftFormaPagExpanded: React.Dispatch<React.SetStateAction<boolean>>;
  draftSelectedFormasPag: Set<string>;
  toggleDraftFormaPag: (id: string) => void;
  selectAllDraftFormasPag: () => void;
  selectNoneDraftFormasPag: () => void;
  draftOrigemFilter: 'todos' | '1' | '3' | '2';
  setDraftOrigemFilter: (val: 'todos' | '1' | '3' | '2') => void;
}

export const ExpenseFilterModal: React.FC<ExpenseFilterModalProps> = React.memo(
  ({
    isOpen,
    onClose,
    onSubmit,
    condominioId,
    condominioNome,
    lastSpecificCondominio,
    draftClientScope,
    setDraftClientScope,
    draftDateMode,
    setDraftDateMode,
    draftMonth,
    setDraftMonth,
    draftYear,
    setDraftYear,
    yearOptions,
    draftStartDate,
    setDraftStartDate,
    draftEndDate,
    setDraftEndDate,
    draftApiStatus,
    setDraftApiStatus,
    draftDateType,
    setDraftDateType,
    isDraftFormaPagExpanded,
    setIsDraftFormaPagExpanded,
    draftSelectedFormasPag,
    toggleDraftFormaPag,
    selectAllDraftFormasPag,
    selectNoneDraftFormasPag,
    draftOrigemFilter,
    setDraftOrigemFilter,
  }) => {
    if (!isOpen) return null;

    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs animate-in fade-in duration-150"
        onClick={onClose}
      >
        <form
          onSubmit={onSubmit}
          onClick={(e) => e.stopPropagation()}
          className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-md w-full max-h-[90vh] flex flex-col overflow-hidden animate-in zoom-in-95 duration-150"
        >
          <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between shrink-0">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
                <Calendar className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900">Personalizar filtros</h3>
                <p className="text-[11px] text-slate-500">
                  Período, condomínio, situação, origem e forma de pagamento
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer"
              aria-label="Fechar filtros"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-5 space-y-4 overflow-y-auto">
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700">
                Grupo de clientes
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setDraftClientScope('atual')}
                  disabled={!lastSpecificCondominio && condominioId === '-1'}
                  className={`px-3 py-2.5 rounded-xl border text-left transition-all cursor-pointer disabled:opacity-50 ${
                    draftClientScope === 'atual'
                      ? 'border-blue-600 bg-blue-50/70 text-blue-900 ring-1 ring-blue-600/20'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-1.5 text-xs font-semibold">
                    <Building2 className="w-3.5 h-3.5 shrink-0" />
                    <span>Condomínio Atual</span>
                  </div>
                  <p className="text-[11px] text-slate-500 truncate mt-0.5">
                    {condominioId !== '-1'
                      ? condominioNome
                      : lastSpecificCondominio?.nome || 'Selecionar condomínio'}
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setDraftClientScope('todos')}
                  className={`px-3 py-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                    draftClientScope === 'todos'
                      ? 'border-blue-600 bg-blue-50/70 text-blue-900 ring-1 ring-blue-600/20'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-1.5 text-xs font-semibold">
                    <Layers className="w-3.5 h-3.5 shrink-0" />
                    <span>Todos os Condomínios</span>
                  </div>
                  <p className="text-[11px] text-slate-500 truncate mt-0.5">
                    Visão consolidada geral
                  </p>
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-700">Período</label>
              <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-100">
                {(
                  [
                    { id: 'mes', label: 'Por mês' },
                    { id: 'ano', label: 'Por ano' },
                    { id: 'personalizado', label: 'Personalizado' },
                  ] as const
                ).map((modeOpt) => (
                  <button
                    key={modeOpt.id}
                    type="button"
                    onClick={() => setDraftDateMode(modeOpt.id)}
                    className={`py-1.5 px-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                      draftDateMode === modeOpt.id
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {modeOpt.label}
                  </button>
                ))}
              </div>

              {draftDateMode === 'mes' && (
                <div className="grid grid-cols-3 gap-2 pt-1">
                  <div className="col-span-2">
                    <select
                      value={draftMonth}
                      onChange={(e) => setDraftMonth(Number(e.target.value))}
                      className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:bg-white focus:outline-none text-slate-800"
                    >
                      {MONTH_FULL_NAMES.map((name, idx) => (
                        <option key={name} value={idx}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <select
                      value={draftYear}
                      onChange={(e) => setDraftYear(Number(e.target.value))}
                      className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:bg-white focus:outline-none text-slate-800 tabular-nums"
                    >
                      {yearOptions.map((y) => (
                        <option key={y} value={y}>
                          {y}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              {draftDateMode === 'ano' && (
                <div className="pt-1">
                  <select
                    value={draftYear}
                    onChange={(e) => setDraftYear(Number(e.target.value))}
                    className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:bg-white focus:outline-none text-slate-800 tabular-nums"
                  >
                    {yearOptions.map((y) => (
                      <option key={y} value={y}>
                        Ano completo de {y} (01/01/{y} até 31/12/{y})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {draftDateMode === 'personalizado' && (
                <div className="grid grid-cols-2 gap-2.5 pt-1">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 mb-1">
                      Data inicial
                    </label>
                    <input
                      type="date"
                      value={draftStartDate}
                      onChange={(e) => setDraftStartDate(e.target.value)}
                      required
                      className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:bg-white focus:outline-none text-slate-800"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 mb-1">
                      Data final
                    </label>
                    <input
                      type="date"
                      value={draftEndDate}
                      onChange={(e) => setDraftEndDate(e.target.value)}
                      required
                      className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:bg-white focus:outline-none text-slate-800"
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700">Situação</label>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    { id: 'todas', label: 'Todas' },
                    { id: 'pendentes', label: 'Pendentes' },
                    { id: 'liquidadas', label: 'Liquidadas' },
                  ] as const
                ).map((stOpt) => (
                  <button
                    key={stOpt.id}
                    type="button"
                    onClick={() => setDraftApiStatus(stOpt.id)}
                    className={`py-2 px-2.5 text-xs font-semibold rounded-xl border transition-colors cursor-pointer ${
                      draftApiStatus === stOpt.id
                        ? 'border-blue-600 bg-blue-50 text-blue-800'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {stOpt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700">
                Filtrar data por
              </label>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    { id: 'vencimento', label: 'Vencimento' },
                    { id: 'liquidacao', label: 'Liquidação' },
                    { id: 'competencia', label: 'Competência' },
                  ] as const
                ).map((dtOpt) => (
                  <button
                    key={dtOpt.id}
                    type="button"
                    onClick={() => setDraftDateType(dtOpt.id)}
                    className={`py-2 px-2.5 text-xs font-semibold rounded-xl border transition-colors cursor-pointer ${
                      draftDateType === dtOpt.id
                        ? 'border-blue-600 bg-blue-50 text-blue-800'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {dtOpt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700">
                Forma de pagamento
              </label>
              <div className="border border-slate-200 rounded-xl overflow-hidden bg-slate-50">
                <button
                  type="button"
                  onClick={() => setIsDraftFormaPagExpanded((prev) => !prev)}
                  aria-expanded={isDraftFormaPagExpanded}
                  className="w-full px-3 py-2 text-xs flex items-center justify-between gap-2 text-slate-800 hover:bg-slate-100/80 transition-colors cursor-pointer"
                >
                  <span className="truncate font-medium">
                    {draftSelectedFormasPag.size === FORMAS_PAGAMENTO.length
                      ? `Todas (${FORMAS_PAGAMENTO.length} de ${FORMAS_PAGAMENTO.length})`
                      : draftSelectedFormasPag.size === 0
                      ? 'Nenhuma selecionada'
                      : draftSelectedFormasPag.size === 1
                      ? getFormaPagamentoNome(Array.from<string>(draftSelectedFormasPag)[0] || '')
                      : `${draftSelectedFormasPag.size} de ${FORMAS_PAGAMENTO.length} selecionadas`}
                  </span>
                  {isDraftFormaPagExpanded ? (
                    <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
                  )}
                </button>

                {isDraftFormaPagExpanded && (
                  <div className="bg-white border-t border-slate-200">
                    <div className="px-3 py-1.5 bg-slate-50/70 border-b border-slate-100 flex items-center justify-end gap-2 text-[11px]">
                      <button
                        type="button"
                        onClick={selectAllDraftFormasPag}
                        className="text-blue-600 hover:underline font-semibold cursor-pointer"
                      >
                        Marcar todas
                      </button>
                      <span className="text-slate-300">·</span>
                      <button
                        type="button"
                        onClick={selectNoneDraftFormasPag}
                        className="text-slate-500 hover:text-rose-600 hover:underline font-semibold cursor-pointer"
                      >
                        Desmarcar todas
                      </button>
                    </div>
                    <div className="max-h-48 overflow-y-auto divide-y divide-slate-100">
                      {FORMAS_PAGAMENTO.map((fp) => {
                        const isChecked = draftSelectedFormasPag.has(fp.id);
                        return (
                          <label
                            key={fp.id}
                            className="flex items-center gap-2.5 px-3 py-2 text-xs text-slate-700 hover:bg-slate-50 cursor-pointer select-none"
                          >
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => toggleDraftFormaPag(fp.id)}
                              className="w-3.5 h-3.5 text-blue-600 rounded border-slate-300 focus:ring-blue-500 cursor-pointer shrink-0"
                            />
                            <span className="truncate">{fp.nome}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700">Origem</label>
              <select
                value={draftOrigemFilter}
                onChange={(e) => setDraftOrigemFilter(e.target.value as 'todos' | '1' | '3' | '2')}
                className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:bg-white focus:outline-none text-slate-800 cursor-pointer"
              >
                <option value="todos">Todos</option>
                <option value="1">Ordinário</option>
                <option value="3">Fundo de Reserva</option>
                <option value="2">Taxa Extra</option>
              </select>
            </div>
          </div>

          <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-xl transition-colors shadow-xs cursor-pointer"
            >
              Aplicar filtros
            </button>
          </div>
        </form>
      </div>
    );
  }
);
