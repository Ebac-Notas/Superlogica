import React, { useEffect } from 'react';
import { ExpenseForm } from './ExpenseForm';
import {
  CondominioItem,
  ContaAnalitica,
  DespesaItem,
  PrefillRecurrentData,
  ExpenseCreatedCallbackOptions,
} from '../types';

interface NovaDespesaModalProps {
  isOpen: boolean;
  onClose: () => void;
  sessionToken: string;
  activeCondominioId: string;
  activeCondominioNome: string;
  contas: ContaAnalitica[];
  condominios?: CondominioItem[];
  despesas?: DespesaItem[];
  onSelectCondominio?: (id: string) => void;
  prefillData?: PrefillRecurrentData | null;
  onClearPrefill?: () => void;
  onExpenseCreated?: (opts?: ExpenseCreatedCallbackOptions) => void;
  onNavigateToBatchImport?: () => void;
  mode?: 'single' | 'installment';
}

export const NovaDespesaModal: React.FC<NovaDespesaModalProps> = ({
  isOpen,
  onClose,
  sessionToken,
  activeCondominioId,
  activeCondominioNome,
  contas,
  condominios = [],
  despesas = [],
  onSelectCondominio,
  prefillData = null,
  onClearPrefill,
  onExpenseCreated,
  onNavigateToBatchImport,
  mode = 'single',
}) => {
  // Lock background scroll while modal is open
  useEffect(() => {
    if (!isOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isOpen]);

  if (!isOpen) return null;

  return (
    <div
      id="nova-despesa-modal-backdrop"
      className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-[2px] flex items-center justify-center p-2 sm:p-5 animate-in fade-in duration-150"
      role="dialog"
      aria-modal="true"
      aria-labelledby="nova-despesa-modal-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-4xl h-[94vh] sm:h-[90vh] flex flex-col overflow-hidden animate-in zoom-in-95 fade-in duration-150">
        <ExpenseForm
          key={mode}
          modalMode
          installmentMode={mode === 'installment'}
          onCloseModal={onClose}
          sessionToken={sessionToken}
          activeCondominioId={activeCondominioId}
          activeCondominioNome={activeCondominioNome}
          contas={contas}
          condominios={condominios}
          despesas={despesas}
          onSelectCondominio={onSelectCondominio}
          prefillData={prefillData}
          onClearPrefill={onClearPrefill}
          onExpenseCreated={onExpenseCreated}
          onNavigateToBatchImport={
            onNavigateToBatchImport
              ? () => {
                  onClose();
                  onNavigateToBatchImport();
                }
              : undefined
          }
        />
      </div>
    </div>
  );
};
