import React from 'react';
import {
  ChevronDown,
  ChevronUp,
  Plus,
  Trash2,
} from 'lucide-react';
import {
  FORMAS_PAGAMENTO,
  ImpostoItem,
} from '../../types';
import {
  CLASSIFICACOES_TRIBUTARIAS,
  NATUREZA_RENDIMENTO_PCC_PADRAO,
  NATUREZAS_RENDIMENTO,
  SERVICOS_PRESTADOS,
  calcularVencimentoRetencao,
  isImpostoPcc,
} from '../../lib/tributacaoData';
import {
  DraftRetencaoRow,
  PdfLaunchDraft,
  formatLinhaDigitavelDisplay,
  formatNumberPtBr,
  onlyDigits,
} from '../../lib/pdfInvoiceService';
import { MaskedDateInput } from '../MaskedDateInput';
import {
  DraftMetrics,
  distributeNetEvenly,
  formatImpostoOptionLabel,
} from './pdfInvoiceLaunchHelpers';

export interface PdfInvoiceRetencoesSectionProps {
  draft: PdfLaunchDraft;
  impostosList: ImpostoItem[];
  hasPccRetencao: boolean;
  hasInssRetencao: boolean;
  showTributacao: boolean;
  isNaturezaMissing: boolean;
  isServicoMissingForInss: boolean;
  onToggleShowTributacao: () => void;
  onUpdateDraft: (updater: (d: PdfLaunchDraft) => PdfLaunchDraft) => void;
}

export const PdfInvoiceRetencoesSection: React.FC<PdfInvoiceRetencoesSectionProps> = React.memo(({
  draft,
  impostosList,
  hasPccRetencao,
  hasInssRetencao,
  showTributacao,
  isNaturezaMissing,
  isServicoMissingForInss,
  onToggleShowTributacao,
  onUpdateDraft,
}) => {
  return (
    <div className="space-y-2.5 pt-3 border-t border-slate-100">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          Retenções de Impostos ({draft.retencoes.length})
        </span>
        <button
          type="button"
          onClick={() =>
            onUpdateDraft((d) => {
              const defaultImpId = impostosList[0]?.id || '2';
              const nextRow: DraftRetencaoRow = {
                id: `ret_add_${Date.now()}`,
                imposto: defaultImpId,
                aliquota: '',
                vencimento: calcularVencimentoRetencao(
                  defaultImpId,
                  d.dataEmissao,
                  d.vencimento || d.parcelas[0]?.vencimento || d.dataEmissao,
                  impostosList
                ),
                valor: '',
                reter: true,
                complemento: '',
              };
              return { ...d, retencoes: [...d.retencoes, nextRow] };
            })
          }
          className="text-xs font-medium text-blue-600 hover:text-blue-800 inline-flex items-center gap-1 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Adicionar imposto</span>
        </button>
      </div>

      {draft.retencoes.length === 0 ? (
        <p className="text-xs text-slate-400">
          Nenhuma retenção identificada nesta nota.
        </p>
      ) : (
        <div className="space-y-2">
          {draft.retencoes.map((ret) => (
            <div
              key={ret.id}
              className="p-2.5 rounded-lg border border-slate-200 bg-slate-50/50 space-y-2"
            >
              <div className="grid grid-cols-12 gap-2 items-center">
                <div className="col-span-5">
                  <select
                    value={ret.imposto}
                    onChange={(e) => {
                      const newImpId = e.target.value;
                      onUpdateDraft((d) => {
                        const nextRets = d.retencoes.map((r) =>
                          r.id === ret.id
                            ? {
                                ...r,
                                imposto: newImpId,
                                vencimento: calcularVencimentoRetencao(
                                  newImpId,
                                  d.dataEmissao,
                                  d.vencimento || d.parcelas[0]?.vencimento || d.dataEmissao,
                                  impostosList
                                ),
                              }
                            : r
                        );
                        const hasPcc = nextRets.some((r) =>
                          isImpostoPcc(r.imposto, impostosList)
                        );
                        return {
                          ...d,
                          retencoes: nextRets,
                          naturezaRendimento:
                            hasPcc && !d.naturezaRendimento
                              ? NATUREZA_RENDIMENTO_PCC_PADRAO
                              : d.naturezaRendimento,
                        };
                      });
                    }}
                    className="w-full px-2 py-1.5 text-xs border border-slate-200 rounded-md bg-white text-slate-800"
                  >
                    {impostosList.map((imp) => (
                      <option key={imp.id} value={imp.id}>
                        {formatImpostoOptionLabel(imp)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="col-span-3">
                  <input
                    type="text"
                    value={ret.valor}
                    onChange={(e) =>
                      onUpdateDraft((d) => ({
                        ...d,
                        retencoes: d.retencoes.map((r) =>
                          r.id === ret.id ? { ...r, valor: e.target.value } : r
                        ),
                      }))
                    }
                    placeholder="Valor R$"
                    className="w-full px-2 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md bg-white"
                  />
                </div>

                <div className="col-span-3">
                  <MaskedDateInput
                    value={ret.vencimento}
                    onChange={(iso) =>
                      onUpdateDraft((d) => ({
                        ...d,
                        retencoes: d.retencoes.map((r) =>
                          r.id === ret.id ? { ...r, vencimento: iso } : r
                        ),
                      }))
                    }
                    className="w-full px-2 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md bg-white"
                  />
                </div>

                <div className="col-span-1 flex justify-end">
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateDraft((d) => ({
                        ...d,
                        retencoes: d.retencoes.filter((r) => r.id !== ret.id),
                      }))
                    }
                    className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                    title="Remover retenção"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 text-[11px] text-slate-600">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={ret.reter}
                    onChange={(e) =>
                      onUpdateDraft((d) => ({
                        ...d,
                        retencoes: d.retencoes.map((r) =>
                          r.id === ret.id ? { ...r, reter: e.target.checked } : r
                        ),
                      }))
                    }
                    className="rounded border-slate-300 text-blue-600"
                  />
                  <span>Reter (abater do líquido)</span>
                </label>
                {ret.aliquota && (
                  <span className="font-mono tabular-nums text-slate-500">
                    Alíquota: {ret.aliquota}%
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Tributação EFD-Reinf (exibida quando houver PCC/INSS ou expandida manualmente) */}
      {(hasPccRetencao || hasInssRetencao || showTributacao) && (
        <div className="border border-slate-200 rounded-lg overflow-hidden">
          <button
            type="button"
            onClick={onToggleShowTributacao}
            className="w-full px-3 py-2 bg-slate-50 flex items-center justify-between text-xs font-medium text-slate-700 cursor-pointer"
          >
            <span className="flex items-center gap-1.5">
              <span>Tributação EFD-Reinf</span>
              {(isNaturezaMissing || isServicoMissingForInss) && (
                <span className="text-[11px] text-amber-700 font-semibold">
                  · Atenção: preencher dados fiscais
                </span>
              )}
            </span>
            {showTributacao ? (
              <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
            )}
          </button>

          {(showTributacao || isNaturezaMissing || isServicoMissingForInss) && (
            <div className="p-3 space-y-2.5 bg-white border-t border-slate-200">
              <div>
                <label className="block text-[11px] font-medium text-slate-700 mb-1">
                  Natureza de Rendimento
                </label>
                <select
                  value={draft.naturezaRendimento}
                  onChange={(e) =>
                    onUpdateDraft((d) => ({
                      ...d,
                      naturezaRendimento: e.target.value,
                    }))
                  }
                  className="w-full px-2 py-1.5 text-xs border border-slate-200 rounded-md bg-white"
                >
                  <option value="">Selecionar...</option>
                  {NATUREZAS_RENDIMENTO.map((n) => (
                    <option key={n.codigo} value={n.codigo}>
                      {n.codigo} - {n.descricao}
                    </option>
                  ))}
                </select>
              </div>

              {hasInssRetencao && (
                <div>
                  <label className="block text-[11px] font-medium text-slate-700 mb-1">
                    Serviço Prestado (INSS / Cessão de Mão de Obra)
                  </label>
                  <select
                    value={draft.servicoPrestado}
                    onChange={(e) =>
                      onUpdateDraft((d) => ({
                        ...d,
                        servicoPrestado: e.target.value,
                      }))
                    }
                    className="w-full px-2 py-1.5 text-xs border border-slate-200 rounded-md bg-white"
                  >
                    <option value="">Selecionar...</option>
                    {SERVICOS_PRESTADOS.map((s) => (
                      <option key={s.codigo} value={s.codigo}>
                        {s.codigo} - {s.descricao}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block text-[11px] font-medium text-slate-700 mb-1">
                  Classificação Tributária (opcional)
                </label>
                <select
                  value={draft.classificacaoTributaria}
                  onChange={(e) =>
                    onUpdateDraft((d) => ({
                      ...d,
                      classificacaoTributaria: e.target.value,
                    }))
                  }
                  className="w-full px-2 py-1.5 text-xs border border-slate-200 rounded-md bg-white"
                >
                  <option value="">Selecionar...</option>
                  {CLASSIFICACOES_TRIBUTARIAS.map((c) => (
                    <option key={c.codigo} value={c.codigo}>
                      {c.codigo} - {c.descricao}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
});

export interface PdfInvoiceParcelasSectionProps {
  draft: PdfLaunchDraft;
  draftMetrics: DraftMetrics;
  parcelasCountInput: string;
  onParcelasCountChange: (value: string) => void;
  onSetParcelasCountInput: (value: string) => void;
  onUpdateDraft: (updater: (d: PdfLaunchDraft) => PdfLaunchDraft) => void;
}

export const PdfInvoiceParcelasSection: React.FC<PdfInvoiceParcelasSectionProps> = React.memo(({
  draft,
  draftMetrics,
  parcelasCountInput,
  onParcelasCountChange,
  onSetParcelasCountInput,
  onUpdateDraft,
}) => {
  if (draft.modoLancamento !== 'parcelada') return null;

  return (
    <div className="space-y-2.5 pt-3 border-t border-slate-100">
      <div className="flex items-end justify-between gap-3">
        <div>
          <label
            htmlFor="pdf-num-parcelas-input"
            className="block text-xs font-medium text-slate-700 mb-1"
          >
            Nº de Parcelas
          </label>
          <input
            id="pdf-num-parcelas-input"
            type="text"
            inputMode="numeric"
            value={parcelasCountInput}
            onChange={(e) => onParcelasCountChange(e.target.value)}
            onBlur={() => {
              const parsed = parseInt(parcelasCountInput, 10);
              if (!Number.isFinite(parsed) || parsed < 2) {
                onSetParcelasCountInput(String(draft.parcelas.length || 2));
              } else if (parsed > 60) {
                onParcelasCountChange('60');
              }
            }}
            placeholder="Ex: 3"
            className="w-24 px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
        </div>
        <button
          type="button"
          onClick={() =>
            onUpdateDraft((d) => {
              const values = distributeNetEvenly(
                draftMetrics.liquido,
                d.parcelas.length || 2
              );
              return {
                ...d,
                parcelas: d.parcelas.map((p, idx) => ({
                  ...p,
                  valor: formatNumberPtBr(values[idx] ?? 0),
                })),
              };
            })
          }
          className="text-xs font-medium text-blue-600 hover:text-blue-800 pb-1.5 cursor-pointer"
        >
          Dividir igualmente
        </button>
      </div>

      <div className="space-y-2">
        {draft.parcelas.map((parc, idx) => (
          <div
            key={parc.id}
            className="p-2.5 rounded-lg border border-slate-200 bg-slate-50/50 space-y-2"
          >
            <div className="flex items-center justify-between text-[11px] font-medium text-slate-600">
              <span className="font-mono tabular-nums">
                Parcela {idx + 1} de {draft.parcelas.length}
              </span>
              {draft.parcelas.length > 2 && (
                <button
                  type="button"
                  onClick={() =>
                    onUpdateDraft((d) => ({
                      ...d,
                      parcelas: d.parcelas
                        .filter((p) => p.id !== parc.id)
                        .map((p, i, arr) => ({
                          ...p,
                          numeroParcela: i + 1,
                          totalParcelas: arr.length,
                        })),
                    }))
                  }
                  className="text-slate-400 hover:text-rose-600 cursor-pointer"
                >
                  Remover
                </button>
              )}
            </div>
            <div className="grid grid-cols-3 gap-2">
              <MaskedDateInput
                value={parc.vencimento}
                onChange={(iso) =>
                  onUpdateDraft((d) => ({
                    ...d,
                    parcelas: d.parcelas.map((p) =>
                      p.id === parc.id ? { ...p, vencimento: iso } : p
                    ),
                  }))
                }
                className="w-full px-2 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md bg-white"
              />
              <input
                type="text"
                value={parc.valor}
                onChange={(e) =>
                  onUpdateDraft((d) => ({
                    ...d,
                    parcelas: d.parcelas.map((p) =>
                      p.id === parc.id ? { ...p, valor: e.target.value } : p
                    ),
                  }))
                }
                placeholder="Valor líquido"
                className="w-full px-2 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md bg-white"
              />
              <select
                value={parc.formaPagamento}
                onChange={(e) =>
                  onUpdateDraft((d) => ({
                    ...d,
                    parcelas: d.parcelas.map((p) =>
                      p.id === parc.id
                        ? { ...p, formaPagamento: e.target.value }
                        : p
                    ),
                  }))
                }
                className="w-full px-2 py-1.5 text-xs border border-slate-200 rounded-md bg-white"
              >
                {FORMAS_PAGAMENTO.map((fp) => (
                  <option key={fp.id} value={fp.id}>
                    {fp.nome}
                  </option>
                ))}
              </select>
            </div>
            {parc.formaPagamento === '0' && (
              <input
                type="text"
                value={formatLinhaDigitavelDisplay(parc.codigoBarras)}
                onChange={(e) =>
                  onUpdateDraft((d) => ({
                    ...d,
                    parcelas: d.parcelas.map((p) =>
                      p.id === parc.id
                        ? { ...p, codigoBarras: onlyDigits(e.target.value) }
                        : p
                    ),
                  }))
                }
                placeholder="Linha digitável desta parcela"
                className="w-full px-2 py-1.5 text-[11px] font-mono tabular-nums border border-slate-200 rounded-md bg-white"
              />
            )}
          </div>
        ))}
      </div>

      {Math.abs(draftMetrics.parcelasDiff) >= 0.01 && (
        <div className="p-2 rounded-md bg-amber-50 border border-amber-200 text-[11px] font-mono tabular-nums text-amber-900">
          Soma das parcelas: R$ {formatNumberPtBr(draftMetrics.somaParcelas)} · Líquido esperado: R$ {formatNumberPtBr(draftMetrics.liquido)} (Dif.: R$ {formatNumberPtBr(draftMetrics.parcelasDiff)})
        </div>
      )}
    </div>
  );
});
