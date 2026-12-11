import React, { useEffect, useState } from 'react';
import { X, Repeat, Check, Loader2 } from 'lucide-react';
import { SimilarRecurrentMatch } from '../lib/recurrentExpensesService';

export interface CurrentLaunchSummary {
  fornecedor: string;
  vencimentoIso: string;
  valorBruto: number;
  valorLiquido: number;
  contaResumo?: string;
}

export interface RecorrenteSemelhanteModalProps {
  isOpen: boolean;
  matches: SimilarRecurrentMatch[];
  currentLaunch: CurrentLaunchSummary;
  submitting?: boolean;
  onConfirmLink: (selectedMatch: SimilarRecurrentMatch) => void;
  onSaveIndependent: () => void;
  onCancel: () => void;
}

function formatMoedaBR(val: number): string {
  const num = Number.isFinite(val) ? val : 0;
  return num.toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatDateBr(iso: string | undefined): string {
  if (!iso) return '—';
  const m = String(iso).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return iso;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function formatTipoRecorrenciaLabel(
  tipo: 'recorrente_fixa' | 'recorrente_variavel' | 'sindico'
): string {
  if (tipo === 'recorrente_variavel') return 'Recorrente variável';
  if (tipo === 'sindico') return 'Síndico';
  return 'Recorrente fixa';
}

function formatDaysDeltaLabel(daysDiff: number): string {
  if (daysDiff === 0) return 'Mesma data';
  if (daysDiff === 1) return '1 dia de diferença';
  return `${daysDiff} dias de diferença`;
}

function formatValueDeltaLabel(
  valueDiffAbs: number,
  valueDiffPct: number,
  formVal: number,
  recVal: number
): string {
  if (valueDiffAbs < 0.01) return 'Valor idêntico';
  const sign = formVal >= recVal ? '+' : '-';
  const pctFormatted = (valueDiffPct * 100).toLocaleString('pt-BR', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  return `${sign}${pctFormatted}% (dif. R$ ${formatMoedaBR(valueDiffAbs)})`;
}

export const RecorrenteSemelhanteModal: React.FC<RecorrenteSemelhanteModalProps> = ({
  isOpen,
  matches,
  currentLaunch,
  submitting = false,
  onConfirmLink,
  onSaveIndependent,
  onCancel,
}) => {
  const [selectedKey, setSelectedKey] = useState<string>('');

  useEffect(() => {
    if (isOpen && matches.length > 0) {
      setSelectedKey(matches[0].occurrenceKey);
    }
  }, [isOpen, matches]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, submitting, onCancel]);

  if (!isOpen || matches.length === 0) return null;

  const selectedMatch =
    matches.find((m) => m.occurrenceKey === selectedKey) || matches[0];
  const hasMultiple = matches.length > 1;
  const hasRetentionDiff =
    currentLaunch.valorLiquido > 0 &&
    Math.abs(currentLaunch.valorBruto - currentLaunch.valorLiquido) >= 0.01;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150"
      role="dialog"
      aria-modal="true"
      aria-labelledby="recorrente-semelhante-modal-title"
    >
      <div className="bg-white rounded-xl shadow-2xl border border-slate-200 max-w-2xl w-full max-h-[88vh] flex flex-col overflow-hidden animate-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-4 bg-white shrink-0">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-blue-50 border border-blue-200/80 text-blue-600 flex items-center justify-center shrink-0 mt-0.5">
              <Repeat className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2
                id="recorrente-semelhante-modal-title"
                className="text-base font-semibold text-slate-900 leading-snug"
              >
                {hasMultiple
                  ? `${matches.length} despesas recorrentes semelhantes encontradas`
                  : 'Despesa recorrente semelhante encontrada'}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                {hasMultiple
                  ? 'Selecione abaixo se este lançamento corresponde a uma das recorrências pendentes deste condomínio.'
                  : 'Existe uma despesa recorrente ainda não lançada com favorecido, data e valor parecidos. Deseja vincular este lançamento a ela?'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onCancel}
            disabled={submitting}
            className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer disabled:opacity-40 shrink-0"
            title="Voltar e revisar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-5 flex-1">
          {/* Resumo do lançamento atual */}
          <div>
            <p className="text-xs font-semibold text-slate-500 mb-2">
              Seu lançamento atual
            </p>
            <div className="bg-slate-50 border border-slate-200 rounded-lg px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900 truncate">
                  {currentLaunch.fornecedor || 'Fornecedor'}
                </p>
                <div className="text-xs text-slate-600 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="tabular-nums">
                    Vencimento: <strong className="font-medium text-slate-800">{formatDateBr(currentLaunch.vencimentoIso)}</strong>
                  </span>
                  {currentLaunch.contaResumo && (
                    <>
                      <span className="text-slate-300" aria-hidden="true">·</span>
                      <span className="truncate">{currentLaunch.contaResumo}</span>
                    </>
                  )}
                </div>
              </div>
              <div className="sm:text-right shrink-0">
                <p className="text-sm font-bold text-slate-900 font-mono tabular-nums">
                  R$ {formatMoedaBR(currentLaunch.valorBruto)}
                </p>
                {hasRetentionDiff && (
                  <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                    Líq. R$ {formatMoedaBR(currentLaunch.valorLiquido)}
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Lista de recorrentes semelhantes encontradas */}
          <div>
            <p className="text-xs font-semibold text-slate-500 mb-2">
              {hasMultiple
                ? 'Recorrentes pendentes encontradas (selecione a correta)'
                : 'Recorrente pendente encontrada'}
            </p>
            <div className="border border-slate-200 rounded-lg divide-y divide-slate-200 overflow-hidden bg-white">
              {matches.map((match) => {
                const { item } = match;
                const isSelected = match.occurrenceKey === selectedMatch.occurrenceKey;
                const contaText = item.contaContabil
                  ? `${item.contaContabil}${item.descricaoConta && item.descricaoConta !== item.contaContabil ? ` - ${item.descricaoConta}` : ''}`
                  : item.descricaoConta || '';

                return (
                  <button
                    key={match.occurrenceKey}
                    type="button"
                    disabled={submitting}
                    onClick={() => setSelectedKey(match.occurrenceKey)}
                    className={`w-full text-left px-4 py-3.5 transition-colors flex items-start gap-3 cursor-pointer disabled:cursor-not-allowed ${
                      isSelected
                        ? 'bg-blue-50/70'
                        : 'bg-white hover:bg-slate-50'
                    }`}
                  >
                    <div
                      className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 mt-0.5 transition-colors ${
                        isSelected
                          ? 'border-blue-600 bg-blue-600 text-white'
                          : 'border-slate-300 bg-white'
                      }`}
                    >
                      {isSelected && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-slate-900 truncate">
                            {item.fornecedor}
                          </p>
                          <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                            <span className="font-medium text-slate-700">
                              {formatTipoRecorrenciaLabel(item.tipoRecorrencia)}
                            </span>
                            {contaText && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="truncate">{contaText}</span>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="text-right shrink-0">
                          <p className="text-sm font-bold text-slate-900 font-mono tabular-nums">
                            R$ {formatMoedaBR(match.matchedAgainstValor)}
                          </p>
                          <p className="text-[11px] text-slate-500 tabular-nums">
                            Venc. {formatDateBr(match.targetDueDateIso)}
                          </p>
                        </div>
                      </div>

                      {(item.complemento || item.consumoMatricula) && (
                        <p className="text-xs text-slate-600 mt-1.5 truncate">
                          {item.complemento}
                          {item.complemento && item.consumoMatricula ? ' · ' : ''}
                          {item.consumoMatricula ? `Matrícula: ${item.consumoMatricula}` : ''}
                        </p>
                      )}

                      <div className="text-[11px] mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span
                          className={
                            match.daysDiff === 0
                              ? 'text-emerald-700 font-medium'
                              : 'text-slate-600'
                          }
                        >
                          {formatDaysDeltaLabel(match.daysDiff)}
                        </span>
                        <span className="text-slate-300" aria-hidden="true">·</span>
                        <span
                          className={
                            match.valueDiffAbs < 0.01
                              ? 'text-emerald-700 font-medium'
                              : 'text-slate-600'
                          }
                        >
                          {formatValueDeltaLabel(
                            match.valueDiffAbs,
                            match.valueDiffPct,
                            currentLaunch.valorBruto,
                            match.matchedAgainstValor
                          )}
                        </span>
                        {match.sameMatricula && (
                          <>
                            <span className="text-slate-300" aria-hidden="true">·</span>
                            <span className="text-blue-700 font-medium">Mesma matrícula</span>
                          </>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Garantia explícita de preservação dos dados digitados */}
          <p className="text-xs text-slate-600 leading-relaxed pt-1 border-t border-slate-100">
            Todos os dados já preenchidos no formulário (valor, vencimento, documento, retenções e apropriações) serão mantidos exatamente como você digitou — apenas o vínculo da recorrência e a baixa em <span className="font-medium text-slate-800">Recorrentes a Lançar</span> serão aplicados.
          </p>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onCancel}
            disabled={submitting}
            className="px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-200/70 rounded-lg transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            Voltar e revisar
          </button>

          <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center gap-2">
            <button
              type="button"
              onClick={onSaveIndependent}
              disabled={submitting}
              className="px-4 py-2 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-lg text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              Não, lançar sem vincular
            </button>

            <button
              type="button"
              onClick={() => onConfirmLink(selectedMatch)}
              disabled={submitting}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-xs transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Salvando...</span>
                </>
              ) : (
                <span>Sim, vincular à recorrência e salvar</span>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
