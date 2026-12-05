import React, { useEffect, useState } from 'react';
import { X, Loader2, Search, CheckCircle2, AlertCircle, UserPlus } from 'lucide-react';
import { FavorecidoItem } from '../types';
import {
  formatCpfCnpjDigits,
  formatSupplierNamePtBr,
  isValidCnpj,
  lookupCnpj,
} from '../lib/cnpjLookup';
import {
  cadastrarFavorecido,
  fetchFavorecidos,
  upsertGlobalFavorecidosCatalog,
} from '../lib/superlogica';

interface QuickRegisterSupplierModalProps {
  isOpen: boolean;
  onClose: () => void;
  sessionToken: string;
  condominioId: string;
  initialCpfCnpj: string;
  initialNome: string;
  initialFantasia?: string;
  onCreated: (fav: FavorecidoItem) => void;
}

export const QuickRegisterSupplierModal: React.FC<QuickRegisterSupplierModalProps> = ({
  isOpen,
  onClose,
  sessionToken,
  condominioId,
  initialCpfCnpj,
  initialNome,
  initialFantasia = '',
  onCreated,
}) => {
  const [cpfCnpj, setCpfCnpj] = useState('');
  const [nome, setNome] = useState('');
  const [fantasia, setFantasia] = useState('');
  const [lookingUp, setLookingUp] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ type: 'info' | 'error' | 'success'; text: string } | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const formattedDoc = initialCpfCnpj ? formatCpfCnpjDigits(initialCpfCnpj) : '';
    setCpfCnpj(formattedDoc);
    setNome(formatSupplierNamePtBr(initialNome || ''));
    setFantasia(formatSupplierNamePtBr(initialFantasia || ''));
    setNotice(null);
    setSaving(false);
    setLookingUp(false);
  }, [isOpen, initialCpfCnpj, initialNome, initialFantasia]);

  if (!isOpen) return null;

  const docDigits = cpfCnpj.replace(/\D/g, '');
  const canLookupCnpj = docDigits.length === 14 && isValidCnpj(docDigits);

  const handleLookupReceita = async () => {
    if (!canLookupCnpj) return;
    setLookingUp(true);
    setNotice(null);
    try {
      const res = await lookupCnpj(docDigits);
      setCpfCnpj(res.cnpj);
      if (res.razaoSocial) setNome(res.razaoSocial);
      if (res.nomeFantasia) setFantasia(res.nomeFantasia);
      setNotice({
        type: 'success',
        text: 'Dados consultados na Receita Federal e formatados em pt-BR.',
      });
    } catch (err: any) {
      setNotice({
        type: 'error',
        text: err?.message || 'Não foi possível consultar o CNPJ na Receita Federal.',
      });
    } finally {
      setLookingUp(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanNome = formatSupplierNamePtBr(nome);
    if (!cleanNome) {
      setNotice({ type: 'error', text: 'Informe a Razão Social / Nome do fornecedor.' });
      return;
    }

    setSaving(true);
    setNotice(null);

    try {
      // Verifica antes na Superlógica se esse CPF/CNPJ já existe para evitar duplicidade
      if (docDigits.length === 11 || docDigits.length === 14) {
        const existingCheck = await fetchFavorecidos(sessionToken, condominioId || undefined, {
          search: docDigits,
          forceRefresh: true,
        }).catch(() => ({ favorecidos: [] as FavorecidoItem[] }));
        const existing = (existingCheck.favorecidos || []).find(
          (f) => f.cpfCnpj && f.cpfCnpj.replace(/\D/g, '') === docDigits
        );
        if (existing) {
          upsertGlobalFavorecidosCatalog([existing]);
          onCreated(existing);
          onClose();
          return;
        }
      }

      const result = await cadastrarFavorecido(sessionToken, {
        idCondominio: condominioId && condominioId !== '-1' ? condominioId : '80',
        nome: cleanNome,
        fantasia: formatSupplierNamePtBr(fantasia) || undefined,
        cpfCnpj: cpfCnpj.trim() || undefined,
        tipoContato: '0',
      });

      if (!result.success || !result.favorecido) {
        setNotice({
          type: 'error',
          text: result.error || 'Erro ao cadastrar fornecedor na Superlógica.',
        });
        return;
      }

      upsertGlobalFavorecidosCatalog([result.favorecido]);
      onCreated(result.favorecido);
      onClose();
    } catch (err: any) {
      setNotice({
        type: 'error',
        text: err?.message || 'Falha inesperada ao salvar fornecedor.',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50">
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-lg shadow-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between bg-slate-50">
          <div className="flex items-center gap-2">
            <UserPlus className="w-4 h-4 text-blue-600" />
            <h3 className="text-sm font-semibold text-slate-900">
              Cadastro Rápido de Fornecedor
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-slate-700 rounded-md cursor-pointer"
            aria-label="Fechar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <p className="text-xs text-slate-600 leading-relaxed">
            Revise os dados extraídos da nota antes de criar o fornecedor no Superlógica. Todos os demais PDFs da fila com este mesmo CPF/CNPJ serão vinculados automaticamente.
          </p>

          {notice && (
            <div
              className={`px-3 py-2 rounded-lg text-xs border flex items-start gap-2 ${
                notice.type === 'error'
                  ? 'bg-rose-50 border-rose-200 text-rose-800'
                  : notice.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-blue-50 border-blue-200 text-blue-800'
              }`}
            >
              {notice.type === 'error' ? (
                <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              )}
              <span>{notice.text}</span>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              CPF / CNPJ
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={cpfCnpj}
                onChange={(e) => setCpfCnpj(e.target.value)}
                placeholder="00.000.000/0000-00"
                className="flex-1 px-3 py-2 text-xs font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
              {canLookupCnpj && (
                <button
                  type="button"
                  onClick={handleLookupReceita}
                  disabled={lookingUp}
                  className="px-3 py-2 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {lookingUp ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Search className="w-3.5 h-3.5" />
                  )}
                  <span>Consultar Receita</span>
                </button>
              )}
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-xs font-medium text-slate-700">
                Razão Social / Nome *
              </label>
              <button
                type="button"
                onClick={() => setNome((prev) => formatSupplierNamePtBr(prev))}
                className="text-[11px] font-medium text-blue-600 hover:text-blue-800 cursor-pointer"
              >
                Reaplicar formatação pt-BR
              </button>
            </div>
            <input
              type="text"
              value={nome}
              onChange={(e) => setNome(e.target.value)}
              required
              placeholder="Ex: Elevadores Atlas Schindler LTDA"
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Nome Fantasia (opcional)
            </label>
            <input
              type="text"
              value={fantasia}
              onChange={(e) => setFantasia(e.target.value)}
              placeholder="Nome fantasia"
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Cadastrar no Superlógica</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
