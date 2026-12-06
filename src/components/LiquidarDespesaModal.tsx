import React, { useState, useEffect, useRef } from 'react';
import { DespesaItem, ContaBancariaItem, FORMAS_PAGAMENTO } from '../types';
import { fetchContasBancarias, liquidarDespesa } from '../lib/superlogica';
import {
  getCondominioClosingDateIso,
  getNextOpenDateIso,
  checkDateAgainstClosingPeriod,
  formatIsoDateBR,
} from '../lib/closingDateGuard';
import { X, Loader2, Paperclip, AlertCircle, Trash2, Lock } from 'lucide-react';

interface LiquidarDespesaModalProps {
  despesa: DespesaItem;
  accessToken: string;
  defaultDataLiquidacao?: string;
  closingDateIso?: string;
  onClose: () => void;
  onSuccess: () => void;
}

const getTodayLocalIso = (): string => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

const parseMoney = (val: string): number => {
  const normalized = (val || '').trim().replace(/\s/g, '').replace(/\./g, '').replace(',', '.');
  // Caso o usuário digite "125.50" com ponto decimal (sem vírgula)
  const rawTrim = (val || '').trim().replace(/\s/g, '');
  if (rawTrim && !rawTrim.includes(',') && /^\d+(\.\d{1,2})?$/.test(rawTrim)) {
    const n = parseFloat(rawTrim);
    return Number.isFinite(n) ? n : 0;
  }
  const num = parseFloat(normalized);
  return Number.isFinite(num) ? num : 0;
};

const roundMoney = (val: number) => Math.round((val + Number.EPSILON) * 100) / 100;

const formatMoneyPlain = (val: number): string =>
  new Intl.NumberFormat('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(val) ? val : 0);

const formatFileSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

export const LiquidarDespesaModal: React.FC<LiquidarDespesaModalProps> = ({
  despesa,
  accessToken,
  defaultDataLiquidacao,
  closingDateIso: propClosingDateIso,
  onClose,
  onSuccess,
}) => {
  const effectiveClosingDateIso =
    propClosingDateIso || getCondominioClosingDateIso(despesa.idCondominio);
  const minOpenDateIso = getNextOpenDateIso(effectiveClosingDateIso);
  const baseValor = despesa.valorOriginal ?? despesa.valor ?? 0;
  const initialDesconto = despesa.valorDesconto ?? 0;
  const initialJuros = despesa.valorJuros ?? 0;
  const initialMulta = despesa.valorMulta ?? 0;

  const [dataLiquidacao, setDataLiquidacao] = useState<string>(() =>
    defaultDataLiquidacao && /^\d{4}-\d{2}-\d{2}$/.test(defaultDataLiquidacao)
      ? defaultDataLiquidacao
      : getTodayLocalIso()
  );
  const [formaPagamento, setFormaPagamento] = useState<string>(despesa.formaPagamento || '0');
  const [idContaBancaria, setIdContaBancaria] = useState<string>(despesa.idContaBancaria || '');
  const [numeroCheque, setNumeroCheque] = useState<string>(
    String(despesa.raw?.nm_numero_ch ?? despesa.raw?.st_cheque_pdes ?? '').trim()
  );
  const [emitirRecibo, setEmitirRecibo] = useState<boolean>(false);

  // Acréscimos ou desconto
  const [showAcrescimos, setShowAcrescimos] = useState<boolean>(
    initialDesconto > 0 || initialJuros > 0 || initialMulta > 0
  );
  const [descontoStr, setDescontoStr] = useState<string>(
    initialDesconto > 0 ? formatMoneyPlain(initialDesconto) : ''
  );
  const [jurosStr, setJurosStr] = useState<string>(
    initialJuros > 0 ? formatMoneyPlain(initialJuros) : ''
  );
  const [multaStr, setMultaStr] = useState<string>(
    initialMulta > 0 ? formatMoneyPlain(initialMulta) : ''
  );

  // Arquivos anexados
  const [attachedFiles, setAttachedFiles] = useState<File[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Contas bancárias
  const [contasBancarias, setContasBancarias] = useState<ContaBancariaItem[]>([]);
  const [loadingContas, setLoadingContas] = useState<boolean>(false);

  // Submissão
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, submitting]);

  useEffect(() => {
    let active = true;
    setLoadingContas(true);
    fetchContasBancarias(accessToken, despesa.idCondominio)
      .then((res) => {
        if (!active) return;
        const list = res.contasBancarias || [];
        setContasBancarias(list);
        if (!idContaBancaria && list.length > 0) {
          const principal =
            list.find((c) => (c.descricao || '').toLowerCase().includes('principal')) || list[0];
          if (principal?.id) {
            setIdContaBancaria(principal.id);
          }
        }
      })
      .catch(() => {
        // mantém seleção atual
      })
      .finally(() => {
        if (active) setLoadingContas(false);
      });
    return () => {
      active = false;
    };
  }, [accessToken, despesa.idCondominio]);

  const descontoNum = Math.max(0, parseMoney(descontoStr));
  const jurosNum = Math.max(0, parseMoney(jurosStr));
  const multaNum = Math.max(0, parseMoney(multaStr));
  const valorCalculado = roundMoney(Math.max(0, baseValor - descontoNum + jurosNum + multaNum));

  const hasCurrentBankInList =
    !idContaBancaria || contasBancarias.some((cb) => cb.id === idContaBancaria);

  const handleFilesSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    if (files.length > 0) {
      setAttachedFiles((prev) => [...prev, ...files]);
    }
    e.target.value = '';
  };

  const handleRemoveFile = (index: number) => {
    setAttachedFiles((prev) => prev.filter((_, idx) => idx !== index));
  };

  const closedPeriodBlockMsg = checkDateAgainstClosingPeriod(
    dataLiquidacao,
    effectiveClosingDateIso,
    'a data de liquidação'
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;

    if (!dataLiquidacao) {
      setError('Informe a data de liquidação.');
      return;
    }
    if (closedPeriodBlockMsg) {
      setError(closedPeriodBlockMsg);
      return;
    }
    if (valorCalculado <= 0) {
      setError('O valor final para liquidação deve ser maior que zero.');
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const res = await liquidarDespesa(accessToken, {
        idCondominio: despesa.idCondominio,
        idDespesa: despesa.idDespesa,
        idParcela: despesa.idParcela,
        valor: valorCalculado,
        dataLiquidacao,
        formaPagamento,
        idContaBancaria: idContaBancaria || undefined,
        numeroCheque: numeroCheque.trim() || undefined,
        valorDesconto: descontoNum,
        valorJuros: jurosNum,
        valorMulta: multaNum,
        emitirRecibo,
        strictPreVerify: true,
        expectedFornecedor: despesa.fornecedor,
      });

      if (!res.success) {
        setError(res.error || 'Erro ao liquidar despesa na Superlógica.');
        setSubmitting(false);
        return;
      }

      onSuccess();
    } catch (err: any) {
      setError(err?.message || 'Erro inesperado ao liquidar a despesa.');
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/55 backdrop-blur-xs animate-in fade-in duration-150"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        className="bg-white w-full max-w-lg rounded-xl shadow-2xl border border-slate-200 overflow-hidden animate-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 pt-5 pb-3 flex items-center justify-between">
          <div>
            <h3 className="text-lg font-medium text-slate-700 tracking-tight">Liquidar despesa</h3>
            <p className="text-[11px] text-slate-400 truncate max-w-[380px] mt-0.5 tabular-nums">
              {despesa.idCondominio ? `Cond. #${despesa.idCondominio} · ` : ''}
              {despesa.fornecedor}
              {despesa.numeroDocumento ? ` · Doc: ${despesa.numeroDocumento}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={() => !submitting && onClose()}
            disabled={submitting}
            className="p-1 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer disabled:opacity-50"
            aria-label="Fechar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="px-6 py-4 space-y-4">
            {error && (
              <div className="p-3 bg-rose-50 border border-rose-200 rounded-lg flex items-start gap-2 text-xs text-rose-700">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            {closedPeriodBlockMsg && (
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg flex items-start gap-2 text-xs text-amber-900">
                <Lock className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <span>{closedPeriodBlockMsg}</span>
              </div>
            )}

            {/* Linha 1: Liquidação + Forma de pagamento */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1.5">
                  Liquidação
                </label>
                <input
                  type="date"
                  value={dataLiquidacao}
                  min={minOpenDateIso || undefined}
                  onChange={(e) => setDataLiquidacao(e.target.value)}
                  required
                  className="w-full px-3 py-2 text-sm text-slate-800 bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-500"
                />
                {effectiveClosingDateIso && (
                  <p className="text-[11px] text-amber-700 mt-1">
                    Fechamento contábil até {formatIsoDateBR(effectiveClosingDateIso)}.
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1.5">
                  Forma de pagamento
                </label>
                <select
                  value={formaPagamento}
                  onChange={(e) => setFormaPagamento(e.target.value)}
                  className="w-full px-3 py-2 text-sm text-slate-800 bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-500"
                >
                  {FORMAS_PAGAMENTO.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.nome.replace(/^\d+\s*-\s*/, '')}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Linha 2: Conta bancária + Número do cheque */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1.5">
                  Conta bancária
                </label>
                <select
                  value={idContaBancaria}
                  onChange={(e) => setIdContaBancaria(e.target.value)}
                  disabled={loadingContas}
                  className="w-full px-3 py-2 text-sm text-slate-800 bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-500 disabled:bg-slate-50"
                >
                  {loadingContas && contasBancarias.length === 0 ? (
                    <option value={idContaBancaria}>Carregando contas...</option>
                  ) : (
                    <>
                      {!idContaBancaria && <option value="">Conta Principal</option>}
                      {!hasCurrentBankInList && idContaBancaria && (
                        <option value={idContaBancaria}>
                          {despesa.descricaoContaBancaria || `Conta #${idContaBancaria}`}
                        </option>
                      )}
                      {contasBancarias.map((cb) => (
                        <option key={cb.id} value={cb.id}>
                          {cb.descricao || `Conta #${cb.id}`}
                        </option>
                      ))}
                    </>
                  )}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1.5">
                  Número do cheque
                </label>
                <input
                  type="text"
                  value={numeroCheque}
                  onChange={(e) => setNumeroCheque(e.target.value)}
                  placeholder=""
                  className="w-full px-3 py-2 text-sm text-slate-800 bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-500"
                />
              </div>
            </div>

            {/* Linha 3: Valor (somente leitura, metade esquerda como na Superlógica) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1.5">
                  Valor
                </label>
                <input
                  type="text"
                  value={formatMoneyPlain(valorCalculado)}
                  readOnly
                  tabIndex={-1}
                  className="w-full px-3 py-2 text-sm text-right font-mono text-slate-600 bg-slate-100 border border-slate-200 rounded-md cursor-default focus:outline-none"
                />
              </div>
            </div>

            {/* Emitir recibo */}
            <div className="pt-1">
              <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={emitirRecibo}
                  onChange={(e) => setEmitirRecibo(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                />
                <span>Emitir recibo</span>
              </label>
            </div>

            {/* Botão expansível Acréscimos ou desconto */}
            <div className="space-y-3">
              <button
                type="button"
                onClick={() => setShowAcrescimos((prev) => !prev)}
                className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  showAcrescimos
                    ? 'bg-indigo-100 text-indigo-800 border border-indigo-200'
                    : 'bg-slate-200/90 hover:bg-slate-300/80 text-slate-700'
                }`}
              >
                Acréscimos ou desconto
              </button>

              {showAcrescimos && (
                <div className="grid grid-cols-3 gap-3 p-3 rounded-lg bg-slate-50 border border-slate-200 animate-in fade-in duration-150">
                  <div>
                    <label className="block text-[11px] font-medium text-emerald-700 mb-1">
                      Desconto (-)
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={descontoStr}
                      onChange={(e) => setDescontoStr(e.target.value)}
                      placeholder="0,00"
                      className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-amber-700 mb-1">
                      Juros (+)
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={jurosStr}
                      onChange={(e) => setJurosStr(e.target.value)}
                      placeholder="0,00"
                      className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-amber-500/40"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-rose-700 mb-1">
                      Multa (+)
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={multaStr}
                      onChange={(e) => setMultaStr(e.target.value)}
                      placeholder="0,00"
                      className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-rose-500/40"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* ARQUIVOS */}
            <div className="pt-1 space-y-2.5">
              <div className="border-b border-slate-200 pb-1">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                  ARQUIVOS
                </span>
              </div>

              <div className="border-l-2 border-slate-200 pl-3 py-1 space-y-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept=".pdf,.png,.jpg,.jpeg,.webp"
                  onChange={handleFilesSelected}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-3.5 py-1.5 text-xs font-medium bg-slate-200/90 hover:bg-slate-300/80 text-slate-700 rounded-md transition-colors cursor-pointer inline-flex items-center gap-1.5"
                >
                  <Paperclip className="w-3.5 h-3.5" />
                  <span>Anexar</span>
                </button>

                {attachedFiles.length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    {attachedFiles.map((file, idx) => (
                      <div
                        key={`${file.name}_${idx}`}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md bg-slate-50 border border-slate-200 text-xs text-slate-700"
                      >
                        <span className="truncate">
                          {file.name}{' '}
                          <span className="text-slate-400">({formatFileSize(file.size)})</span>
                        </span>
                        <button
                          type="button"
                          onClick={() => handleRemoveFile(idx)}
                          className="text-slate-400 hover:text-rose-600 p-0.5 rounded cursor-pointer shrink-0"
                          title="Remover arquivo"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Footer */}
          <div className="px-6 py-4 border-t border-slate-100 flex items-center justify-end gap-2">
            <button
              type="submit"
              disabled={submitting || Boolean(closedPeriodBlockMsg)}
              className="px-5 py-2 text-xs font-semibold text-white bg-indigo-700 hover:bg-indigo-800 rounded-md transition-colors cursor-pointer flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Liquidando...</span>
                </>
              ) : (
                <span>Liquidar</span>
              )}
            </button>
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-4 py-2 text-xs font-medium text-slate-600 bg-slate-200 hover:bg-slate-300 rounded-md transition-colors cursor-pointer disabled:opacity-50"
            >
              Fechar
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
