import React from 'react';
import {
  ChevronDown,
  ChevronRight,
  Calculator,
  Trash2,
  Plus,
  AlertCircle,
  HelpCircle,
} from 'lucide-react';
import { ImpostoItem, TipoRecorrencia } from '../../types';
import {
  CLASSIFICACOES_TRIBUTARIAS,
  SERVICOS_PRESTADOS,
  NATUREZAS_RENDIMENTO,
  NATUREZA_RENDIMENTO_PCC_PADRAO,
  isImpostoPcc,
} from '../../lib/tributacaoData';
import { MaskedDateInput } from '../MaskedDateInput';
import { ConsumoMatriculaInput } from '../ConsumoMatriculaInput';
import {
  RetencaoRow,
  calcularVencimentoEncargo,
  formatImpostoLabel,
  formatMoedaBR,
} from './expenseFormHelpers';

interface RetencoesAccordionProps {
  open: boolean;
  onToggle: () => void;
  retencoes: RetencaoRow[];
  setRetencoes: React.Dispatch<React.SetStateAction<RetencaoRow[]>>;
  impostosList: ImpostoItem[];
  totalRetencoes: number;
  valorTotalBruto: number;
  dataDocumento: string;
  vencimento: string;
  naturezaRendimento: string;
  setNaturezaRendimento: React.Dispatch<React.SetStateAction<string>>;
  applyTributacaoHintsForImposto: (impostoIdOuNome: string) => void;
  onCalcularPcc: (retId: string) => void;
  onRemoveRetencao: (retId: string) => void;
  onAddRetencao: () => void;
}

export const RetencoesAccordion: React.FC<RetencoesAccordionProps> = React.memo(
  ({
    open,
    onToggle,
    retencoes,
    setRetencoes,
    impostosList,
    totalRetencoes,
    valorTotalBruto,
    dataDocumento,
    vencimento,
    naturezaRendimento,
    setNaturezaRendimento,
    applyTributacaoHintsForImposto,
    onCalcularPcc,
    onRemoveRetencao,
    onAddRetencao,
  }) => {
    return (
      <div className="border border-slate-200 rounded-lg overflow-hidden">
        <button
          type="button"
          onClick={onToggle}
          className="w-full px-4 py-3 bg-slate-50/80 hover:bg-slate-100 flex items-center justify-between text-left text-xs font-bold text-slate-700 uppercase tracking-wider cursor-pointer"
        >
          <div className="flex items-center gap-2">
            {open ? (
              <ChevronDown className="w-4 h-4 text-slate-500" />
            ) : (
              <ChevronRight className="w-4 h-4 text-slate-500" />
            )}
            <span>Retenções de Impostos</span>
          </div>
          {retencoes.length > 0 && (
            <span className="text-xs font-semibold text-blue-600 bg-blue-50 px-2 py-0.5 rounded-full">
              {retencoes.length} {retencoes.length === 1 ? 'item' : 'itens'} (R${' '}
              {formatMoedaBR(totalRetencoes)})
            </span>
          )}
        </button>

        {open && (
          <div className="p-4 space-y-4 bg-white border-t border-slate-200">
            {retencoes.length === 0 ? (
              <p className="text-xs text-slate-500 italic">
                Nenhuma retenção adicionada. Clique abaixo para incluir impostos (ISS, INSS, IRRF,
                PIS/COFINS/CSLL).
              </p>
            ) : (
              <div className="space-y-3">
                {retencoes.map((ret) => {
                  const isPccRow = isImpostoPcc(ret.imposto, impostosList);
                  return (
                    <div
                      key={ret.id}
                      className="grid grid-cols-1 sm:grid-cols-12 gap-2 sm:gap-3 p-3 bg-slate-50/70 border border-slate-200 rounded-lg items-center"
                    >
                      <div className="sm:col-span-3">
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          Imposto
                        </label>
                        <select
                          value={ret.imposto}
                          onChange={(e) => {
                            const newImpId = e.target.value;
                            const newVenc = calcularVencimentoEncargo(
                              newImpId,
                              dataDocumento,
                              vencimento,
                              impostosList
                            );
                            const hadPcc = retencoes.some((r) =>
                              isImpostoPcc(r.imposto, impostosList)
                            );
                            const nextRetencoes = retencoes.map((r) =>
                              r.id === ret.id
                                ? { ...r, imposto: newImpId, vencimento: newVenc }
                                : r
                            );
                            const stillHasPcc = nextRetencoes.some((r) =>
                              isImpostoPcc(r.imposto, impostosList)
                            );
                            setRetencoes(nextRetencoes);
                            if (
                              hadPcc &&
                              !stillHasPcc &&
                              naturezaRendimento === NATUREZA_RENDIMENTO_PCC_PADRAO
                            ) {
                              setNaturezaRendimento('');
                            }
                            applyTributacaoHintsForImposto(newImpId);
                          }}
                          className="w-full text-xs border border-slate-300 rounded px-2 py-1.5 bg-white text-slate-800"
                        >
                          {impostosList.map((imp) => (
                            <option key={imp.id} value={imp.id}>
                              {formatImpostoLabel(imp)}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="sm:col-span-3">
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          Vencimento
                        </label>
                        <MaskedDateInput
                          value={ret.vencimento}
                          onChange={(v) => {
                            setRetencoes((prev) =>
                              prev.map((r) => (r.id === ret.id ? { ...r, vencimento: v } : r))
                            );
                          }}
                        />
                      </div>

                      <div className="sm:col-span-4">
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          Valor (R$)
                        </label>
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={ret.valor}
                            onChange={(e) => {
                              const v = e.target.value;
                              setRetencoes((prev) =>
                                prev.map((r) => (r.id === ret.id ? { ...r, valor: v } : r))
                              );
                            }}
                            placeholder="0,00"
                            className="min-w-0 flex-1 text-xs border border-slate-300 rounded px-2 py-1.5 bg-white text-slate-800 font-semibold"
                          />
                          {isPccRow && (
                            <button
                              type="button"
                              onClick={() => onCalcularPcc(ret.id)}
                              disabled={valorTotalBruto <= 0}
                              title={
                                valorTotalBruto > 0
                                  ? `Calcular 4,65% sobre o valor bruto (R$ ${formatMoedaBR(valorTotalBruto)})`
                                  : 'Informe o valor bruto nas apropriações para calcular 4,65%'
                              }
                              className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                            >
                              <Calculator className="w-3.5 h-3.5" />
                              <span>Calcular</span>
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="sm:col-span-2 flex items-center justify-between gap-2 sm:pt-4">
                        <label className="flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={ret.reter}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setRetencoes((prev) =>
                                prev.map((r) => (r.id === ret.id ? { ...r, reter: checked } : r))
                              );
                            }}
                            className="w-3.5 h-3.5 text-blue-600 rounded border-slate-300"
                          />
                          <span>Reter</span>
                        </label>

                        <button
                          type="button"
                          onClick={() => onRemoveRetencao(ret.id)}
                          className="p-1 text-slate-400 hover:text-rose-600 rounded hover:bg-slate-100 transition-colors cursor-pointer"
                          title="Remover retenção"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <button
              type="button"
              onClick={onAddRetencao}
              className="text-xs font-semibold text-blue-600 hover:text-blue-800 transition-colors flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Mais um</span>
            </button>
          </div>
        )}
      </div>
    );
  }
);

interface TributacaoAccordionProps {
  open: boolean;
  onToggle: () => void;
  classificacaoTributaria: string;
  setClassificacaoTributaria: (val: string) => void;
  servicoPrestado: string;
  setServicoPrestado: (val: string) => void;
  naturezaRendimento: string;
  setNaturezaRendimento: (val: string) => void;
  isServicoPrestadoMissingForInss: boolean;
  isNaturezaMissing: boolean;
}

export const TributacaoAccordion: React.FC<TributacaoAccordionProps> = React.memo(
  ({
    open,
    onToggle,
    classificacaoTributaria,
    setClassificacaoTributaria,
    servicoPrestado,
    setServicoPrestado,
    naturezaRendimento,
    setNaturezaRendimento,
    isServicoPrestadoMissingForInss,
    isNaturezaMissing,
  }) => {
    return (
      <div
        className={`border rounded-lg overflow-hidden transition-colors ${
          isServicoPrestadoMissingForInss || isNaturezaMissing
            ? 'border-rose-400'
            : 'border-slate-200'
        }`}
      >
        <button
          type="button"
          onClick={onToggle}
          className="w-full px-4 py-3 bg-slate-50/80 hover:bg-slate-100 flex items-center justify-between text-left text-xs font-bold text-slate-700 uppercase tracking-wider cursor-pointer"
        >
          <div className="flex items-center gap-2">
            {open ? (
              <ChevronDown className="w-4 h-4 text-slate-500" />
            ) : (
              <ChevronRight className="w-4 h-4 text-slate-500" />
            )}
            <span>Tributação</span>
          </div>
          <div className="flex items-center gap-1.5">
            {isServicoPrestadoMissingForInss && (
              <span className="text-[11px] font-semibold text-rose-700 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded-md normal-case">
                Serviço pendente (INSS)
              </span>
            )}
            {isNaturezaMissing && (
              <span className="text-[11px] font-semibold text-rose-700 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded-md normal-case">
                Natureza não informada
              </span>
            )}
            {!isServicoPrestadoMissingForInss &&
              !isNaturezaMissing &&
              (classificacaoTributaria || servicoPrestado || naturezaRendimento) && (
                <span className="text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md normal-case">
                  Preenchido
                </span>
              )}
          </div>
        </button>

        {open && (
          <div className="p-4 space-y-4 bg-white border-t border-slate-200">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Classificação tributária
              </label>
              <div className="relative">
                <select
                  value={classificacaoTributaria}
                  onChange={(e) => setClassificacaoTributaria(e.target.value)}
                  className="w-full px-3 py-2 pr-8 text-xs sm:text-sm border border-slate-300 rounded-lg bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 appearance-none cursor-pointer"
                >
                  <option value="">Selecione a classificação tributária...</option>
                  {CLASSIFICACOES_TRIBUTARIAS.map((opt) => (
                    <option key={opt.codigo} value={opt.codigo}>
                      {opt.labelCompleto}
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-2.5 pointer-events-none" />
              </div>
            </div>

            <div>
              <label className="flex items-center justify-between text-xs font-semibold text-slate-700 mb-1">
                <span>Classificação do serviço prestado</span>
                {isServicoPrestadoMissingForInss && (
                  <span className="text-[11px] font-semibold text-rose-600">
                    Obrigatório para INSS
                  </span>
                )}
              </label>
              <div className="relative">
                <select
                  value={servicoPrestado}
                  onChange={(e) => setServicoPrestado(e.target.value)}
                  className={`w-full px-3 py-2 pr-8 text-xs sm:text-sm border rounded-lg text-slate-800 focus:outline-none focus:ring-2 appearance-none cursor-pointer transition-colors ${
                    isServicoPrestadoMissingForInss
                      ? 'border-rose-500 ring-1 ring-rose-500/30 bg-rose-50/40 focus:ring-rose-500'
                      : 'border-slate-300 bg-white focus:ring-blue-500'
                  }`}
                >
                  <option value="">Selecione o serviço prestado...</option>
                  {SERVICOS_PRESTADOS.map((opt) => (
                    <option key={opt.codigo} value={opt.codigo}>
                      {opt.labelCompleto}
                    </option>
                  ))}
                </select>
                <ChevronDown
                  className={`w-4 h-4 absolute right-3 top-2.5 pointer-events-none ${
                    isServicoPrestadoMissingForInss ? 'text-rose-500' : 'text-slate-400'
                  }`}
                />
              </div>
              {isServicoPrestadoMissingForInss && (
                <p className="mt-1 text-[11px] font-medium text-rose-600 flex items-center gap-1">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    Há retenção de INSS neste lançamento: informe a classificação do serviço
                    prestado.
                  </span>
                </p>
              )}
            </div>

            <div>
              <label className="flex items-center justify-between text-xs font-semibold text-slate-700 mb-1">
                <span>Natureza de rendimento</span>
                {isNaturezaMissing && (
                  <span className="text-[11px] font-semibold text-rose-600">Não selecionado</span>
                )}
              </label>
              <div className="relative">
                <select
                  value={naturezaRendimento}
                  onChange={(e) => setNaturezaRendimento(e.target.value)}
                  className={`w-full px-3 py-2 pr-8 text-xs sm:text-sm border rounded-lg text-slate-800 focus:outline-none focus:ring-2 appearance-none cursor-pointer transition-colors ${
                    isNaturezaMissing
                      ? 'border-rose-500 ring-1 ring-rose-500/30 bg-rose-50/40 focus:ring-rose-500'
                      : 'border-slate-300 bg-white focus:ring-blue-500'
                  }`}
                >
                  <option value="">Selecione a natureza de rendimento...</option>
                  {NATUREZAS_RENDIMENTO.map((opt) => (
                    <option key={opt.codigo} value={opt.codigo}>
                      {opt.labelCompleto}
                    </option>
                  ))}
                </select>
                <ChevronDown
                  className={`w-4 h-4 absolute right-3 top-2.5 pointer-events-none ${
                    isNaturezaMissing ? 'text-rose-500' : 'text-slate-400'
                  }`}
                />
              </div>
              {isNaturezaMissing && (
                <p className="mt-1 text-[11px] font-medium text-rose-600 flex items-center gap-1">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>Atenção: selecione a natureza de rendimento para a EFD-Reinf.</span>
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }
);

interface ConsumoAccordionProps {
  open: boolean;
  onToggle: () => void;
  consumoMatricula: string;
  setConsumoMatricula: (val: string) => void;
  suggestedMatriculas: string[];
  unidadeConsumo: string;
  setUnidadeConsumo: (val: string) => void;
  diasConsumo: string;
  setDiasConsumo: (val: string) => void;
  totalConsumo: string;
  setTotalConsumo: (val: string) => void;
  codigoInstalacao: string;
  setCodigoInstalacao: (val: string) => void;
  onSelectAllMouseDown: (e: React.MouseEvent<HTMLInputElement>) => void;
  onSelectAllMouseUp: (e: React.MouseEvent<HTMLInputElement>) => void;
  onSelectAllFocus: (e: React.FocusEvent<HTMLInputElement>) => void;
}

export const ConsumoAccordion: React.FC<ConsumoAccordionProps> = React.memo(
  ({
    open,
    onToggle,
    consumoMatricula,
    setConsumoMatricula,
    suggestedMatriculas,
    unidadeConsumo,
    setUnidadeConsumo,
    diasConsumo,
    setDiasConsumo,
    totalConsumo,
    setTotalConsumo,
    codigoInstalacao,
    setCodigoInstalacao,
    onSelectAllMouseDown,
    onSelectAllMouseUp,
    onSelectAllFocus,
  }) => {
    return (
      <div className="border border-slate-200 rounded-lg overflow-hidden">
        <button
          type="button"
          onClick={onToggle}
          className="w-full px-4 py-3 bg-slate-50/80 hover:bg-slate-100 flex items-center justify-between text-left text-xs font-bold text-slate-700 uppercase tracking-wider cursor-pointer"
        >
          <div className="flex items-center gap-2">
            {open ? (
              <ChevronDown className="w-4 h-4 text-slate-500" />
            ) : (
              <ChevronRight className="w-4 h-4 text-slate-500" />
            )}
            <span>Consumo</span>
          </div>
          {(consumoMatricula || diasConsumo || totalConsumo || codigoInstalacao) && (
            <span className="text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full">
              Preenchido
            </span>
          )}
        </button>

        {open && (
          <div className="p-4 space-y-4 bg-white border-t border-slate-200">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="flex items-center gap-1 text-xs font-semibold text-slate-700 mb-1">
                  <span>Consumo matrícula</span>
                  <HelpCircle className="w-3.5 h-3.5 text-slate-400" />
                </label>
                <ConsumoMatriculaInput
                  value={consumoMatricula}
                  onChange={setConsumoMatricula}
                  suggestions={suggestedMatriculas}
                  placeholder="Ex: 12345678"
                />
              </div>

              <div>
                <label className="flex items-center gap-1 text-xs font-semibold text-slate-700 mb-1">
                  <span>Unidade de consumo</span>
                  <HelpCircle className="w-3.5 h-3.5 text-slate-400" />
                </label>
                <div className="relative">
                  <select
                    value={unidadeConsumo}
                    onChange={(e) => setUnidadeConsumo(e.target.value)}
                    className="w-full px-3 py-2 pr-8 text-xs sm:text-sm border border-slate-300 rounded-lg bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 appearance-none cursor-pointer"
                  >
                    <option value="M³">M³</option>
                    <option value="Kw/H">Kw/H</option>
                    <option value="Min">Min</option>
                  </select>
                  <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-2.5 pointer-events-none" />
                </div>
              </div>

              <div>
                <label className="flex items-center gap-1 text-xs font-semibold text-slate-700 mb-1">
                  <span>Dias de consumo</span>
                  <HelpCircle className="w-3.5 h-3.5 text-slate-400" />
                </label>
                <input
                  type="text"
                  value={diasConsumo}
                  onChange={(e) => setDiasConsumo(e.target.value)}
                  onMouseDown={onSelectAllMouseDown}
                  onMouseUp={onSelectAllMouseUp}
                  onFocus={onSelectAllFocus}
                  className="w-full px-3 py-2 text-xs sm:text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Total de consumo
                </label>
                <input
                  type="text"
                  value={totalConsumo}
                  onChange={(e) => setTotalConsumo(e.target.value)}
                  onMouseDown={onSelectAllMouseDown}
                  onMouseUp={onSelectAllMouseUp}
                  onFocus={onSelectAllFocus}
                  className="w-full px-3 py-2 text-xs sm:text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800"
                />
              </div>

              <div className="sm:col-span-1">
                <label className="flex items-center gap-1 text-xs font-semibold text-slate-700 mb-1">
                  <span>Código da instalação</span>
                  <HelpCircle className="w-3.5 h-3.5 text-slate-400" />
                </label>
                <input
                  type="text"
                  value={codigoInstalacao}
                  onChange={(e) => setCodigoInstalacao(e.target.value)}
                  onMouseDown={onSelectAllMouseDown}
                  onMouseUp={onSelectAllMouseUp}
                  onFocus={onSelectAllFocus}
                  className="w-full px-3 py-2 text-xs sm:text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800"
                />
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }
);

interface OutrosAccordionProps {
  open: boolean;
  onToggle: () => void;
  tipoRecorrencia: TipoRecorrencia;
  setTipoRecorrencia: (val: TipoRecorrencia) => void;
  observacoesInternas: string;
  setObservacoesInternas: (val: string) => void;
}

export const OutrosAccordion: React.FC<OutrosAccordionProps> = React.memo(
  ({
    open,
    onToggle,
    tipoRecorrencia,
    setTipoRecorrencia,
    observacoesInternas,
    setObservacoesInternas,
  }) => {
    return (
      <div className="border border-slate-200 rounded-lg overflow-hidden">
        <button
          type="button"
          onClick={onToggle}
          className="w-full px-4 py-3 bg-slate-50/80 hover:bg-slate-100 flex items-center justify-between text-left text-xs font-bold text-slate-700 uppercase tracking-wider cursor-pointer"
        >
          <div className="flex items-center gap-2">
            {open ? (
              <ChevronDown className="w-4 h-4 text-slate-500" />
            ) : (
              <ChevronRight className="w-4 h-4 text-slate-500" />
            )}
            <span>Outros</span>
          </div>
        </button>

        {open && (
          <div className="p-4 space-y-4 bg-white border-t border-slate-200">
            <div className="max-w-md">
              <div className="flex items-center gap-1 mb-1">
                <label className="text-xs font-semibold text-slate-700">
                  Despesa recorrente
                </label>
                <HelpCircle className="w-3.5 h-3.5 text-slate-400" />
              </div>
              <select
                value={tipoRecorrencia}
                onChange={(e) => setTipoRecorrencia(e.target.value as TipoRecorrencia)}
                className="w-full px-3 py-2 text-xs sm:text-sm border border-slate-300 rounded-lg bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer"
              >
                <option value="extraordinaria">Não Recorrente</option>
                <option value="recorrente_fixa">Recorrente com valor fixo</option>
                <option value="recorrente_variavel">Recorrente com valor variável</option>
                <option value="avulsa">Automática</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Observações internas
              </label>
              <textarea
                value={observacoesInternas}
                onChange={(e) => setObservacoesInternas(e.target.value)}
                placeholder="Observações que não saem no balancete ou extrato..."
                rows={2}
                className="w-full px-3 py-2 text-xs sm:text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800 resize-none"
              />
            </div>

            {/*
              DESATIVADO ATÉ SEGUNDA ORDEM:
              Botão "Selecionar arquivos" (anexos) ocultado intencionalmente a pedido do usuário.
              O estado `attachedFiles` e o handler `handleFileAttachment` permanecem preservados no código
              para reativação futura quando solicitado — NÃO reincluir este botão sem pedido explícito.
            */}
          </div>
        )}
      </div>
    );
  }
);
