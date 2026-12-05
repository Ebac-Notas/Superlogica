import React from 'react';
import { X, AlertCircle } from 'lucide-react';
import { DespesaItem } from '../types';

export interface DespesasSemelhantesModalProps {
  isOpen: boolean;
  onClose: () => void;
  fornecedorNome: string;
  fornecedorCpfCnpj?: string;
  numeroDocumento: string;
  despesasSemelhantes: DespesaItem[];
  onSelectDespesa?: (despesa: DespesaItem) => void;
}

function formatMoeda(val: number | string | undefined): string {
  if (val === undefined || val === null || val === '') return '0,00';
  const num = typeof val === 'number' ? val : parseFloat(String(val).replace(',', '.'));
  if (isNaN(num)) return '0,00';
  return num.toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export const DespesasSemelhantesModal: React.FC<DespesasSemelhantesModalProps> = ({
  isOpen,
  onClose,
  fornecedorNome,
  fornecedorCpfCnpj,
  numeroDocumento,
  despesasSemelhantes,
  onSelectDespesa,
}) => {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
      <div className="bg-white rounded-xl shadow-2xl border border-slate-200 max-w-2xl w-full max-h-[85vh] flex flex-col overflow-hidden animate-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between bg-white">
          <h2 className="text-base font-bold text-slate-800">Despesas semelhantes</h2>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 p-1 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer"
            title="Fechar"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="p-5 overflow-y-auto space-y-4 flex-1">
          {/* Banner de Aviso */}
          <div className="bg-amber-50/90 border border-amber-200 rounded-lg p-3.5 text-xs text-amber-900 leading-relaxed flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <span>Foram identificadas despesas de </span>
              <strong>{fornecedorNome || 'Fornecedor'}</strong>
              {fornecedorCpfCnpj ? <span> ({fornecedorCpfCnpj})</span> : null}
              <span> com o mesmo número de documento</span>
              {numeroDocumento ? <strong> ({numeroDocumento})</strong> : null}.
            </div>
          </div>

          {/* Lista de Despesas */}
          <div className="border border-slate-200 rounded-lg overflow-hidden bg-white">
            <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs font-bold text-slate-600">
              <span>Despesa</span>
              <span>Valor</span>
            </div>

            <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
              {despesasSemelhantes.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-400">
                  Nenhuma despesa correspondente encontrada no histórico.
                </div>
              ) : (
                despesasSemelhantes.map((item, idx) => {
                  const condId = item.idCondominio || item.raw?.id_condominio_cond || '';
                  const condNome = item.condominioNome || item.raw?.st_nome_cond || item.raw?.nome_condominio || '';
                  const descTitulo = item.descricao || `Pagamentos diversos para ${item.favorecido || fornecedorNome}`;
                  const docNum = item.numeroDocumento || numeroDocumento || item.raw?.st_documento_des || '';

                  return (
                    <div
                      key={item.id || idx}
                      onClick={() => onSelectDespesa && onSelectDespesa(item)}
                      className={`px-4 py-3 flex items-center justify-between gap-4 transition-colors ${
                        idx % 2 === 0 ? 'bg-slate-50/60' : 'bg-white'
                      } ${onSelectDespesa ? 'hover:bg-blue-50/60 cursor-pointer' : ''}`}
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-medium text-slate-800 truncate">
                          {descTitulo}
                        </p>
                        <p className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-1.5 flex-wrap">
                          {docNum && <span>Documento: <strong>{docNum}</strong></span>}
                          {(condId || condNome) && (
                            <span className="text-slate-400 italic">
                              {condId ? `${condId} ` : ''}{condNome}
                            </span>
                          )}
                          {item.vencimento && (
                            <span className="text-slate-400">
                              • Venc: {item.vencimento}
                            </span>
                          )}
                        </p>
                      </div>

                      <div className="text-right shrink-0">
                        <span className="text-xs font-semibold text-slate-800">
                          {formatMoeda(item.valor)}
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-100 bg-slate-50 flex items-center justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-700 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
          >
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
};
