import React, { useState, useEffect, useRef, useMemo, useDeferredValue } from 'react';
import {
  Users,
  Plus,
  Search,
  Building2,
  X,
  Edit2,
  CheckCircle2,
  AlertCircle,
  Loader2,
  QrCode,
  CreditCard,
  Phone,
  Mail,
  MapPin,
  RefreshCw,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { FavorecidoItem, FavorecidoFormData, FORMAS_PAGAMENTO, getFormaPagamentoNome } from '../types';
import {
  fetchFavorecidos,
  fetchAllFavorecidosCatalog,
  getCachedFavorecidosCatalog,
  cadastrarFavorecido,
  editarFavorecido,
} from '../lib/superlogica';
import { normalizeSearchText } from '../lib/stringUtils';
import {
  lookupCnpj,
  isValidCnpj,
  formatCnpjDigits,
  formatCpfCnpjDigits,
  extractCompleteCpfCnpj,
} from '../lib/cnpjLookup';

interface FavorecidosModalProps {
  isOpen: boolean;
  onClose: () => void;
  sessionToken: string;
  activeCondominioId?: string;
  activeCondominioNome?: string;
  idCondominio?: string;
  condominioId?: string;
  onSelectFavorecido?: (fav: FavorecidoItem) => void;
  initialOpenForm?: boolean;
  initialCpfCnpj?: string;
}

export const FavorecidosModal: React.FC<FavorecidosModalProps> = ({
  isOpen,
  onClose,
  sessionToken,
  activeCondominioId,
  activeCondominioNome,
  idCondominio,
  condominioId,
  onSelectFavorecido,
  initialOpenForm = false,
  initialCpfCnpj = '',
}) => {
  const resolvedCondominioId = activeCondominioId || idCondominio || condominioId || '';
  const resolvedCondominioNome =
    activeCondominioNome || (resolvedCondominioId ? `Condomínio #${resolvedCondominioId}` : 'Geral');

  const [favorecidos, setFavorecidos] = useState<FavorecidoItem[]>(() => getCachedFavorecidosCatalog());
  const [loading, setLoading] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [showForm, setShowForm] = useState<boolean>(false);
  const [editingFavorecido, setEditingFavorecido] = useState<FavorecidoItem | null>(null);
  const [saving, setSaving] = useState<boolean>(false);
  const savingLockRef = useRef<boolean>(false);
  const [feedback, setFeedback] = useState<{ type: 'sucesso' | 'erro'; message: string } | null>(null);
  const [cnpjLoading, setCnpjLoading] = useState<boolean>(false);
  const [cnpjNotice, setCnpjNotice] = useState<{
    type: 'sucesso' | 'aviso' | 'erro';
    message: string;
    existing?: FavorecidoItem;
  } | null>(null);
  const cnpjAbortRef = useRef<AbortController | null>(null);
  const lastLookedUpCnpjRef = useRef<string>('');
  const nomeInputRef = useRef<HTMLInputElement | null>(null);
  const contentScrollRef = useRef<HTMLDivElement | null>(null);
  const lastAutoOpenedSearchDocRef = useRef<string>('');
  const searchRequestSeqRef = useRef<number>(0);
  const [showPagamentoSection, setShowPagamentoSection] = useState<boolean>(false);
  const [showEnderecoSection, setShowEnderecoSection] = useState<boolean>(false);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const ITEMS_PER_PAGE = 50;

  // Form fields
  const [formNome, setFormNome] = useState('');
  const [formFantasia, setFormFantasia] = useState('');
  const [formCpfCnpj, setFormCpfCnpj] = useState('');
  const [formRg, setFormRg] = useState('');
  const [formOrgaoEmissor, setFormOrgaoEmissor] = useState('');
  const [formInscricaoMunicipal, setFormInscricaoMunicipal] = useState('');
  const [formInss, setFormInss] = useState('');
  const [formTelefone, setFormTelefone] = useState('');
  const [formCelular, setFormCelular] = useState('');
  const [formEmail, setFormEmail] = useState('');
  const [formCep, setFormCep] = useState('');
  const [formEndereco, setFormEndereco] = useState('');
  const [formNumero, setFormNumero] = useState('');
  const [formComplemento, setFormComplemento] = useState('');
  const [formBairro, setFormBairro] = useState('');
  const [formCidade, setFormCidade] = useState('');
  const [formEstado, setFormEstado] = useState('');
  const [formTipoContato, setFormTipoContato] = useState('0'); // 0 = Fornecedor
  const [formFormaPagamento, setFormFormaPagamento] = useState('');
  const [formBanco, setFormBanco] = useState('');
  const [formAgencia, setFormAgencia] = useState('');
  const [formConta, setFormConta] = useState('');
  const [formTipoConta, setFormTipoConta] = useState('0'); // 0 = Corrente
  const [formOperacao, setFormOperacao] = useState('');
  const [formChavePix, setFormChavePix] = useState('');
  const [formTipoChavePix, setFormTipoChavePix] = useState('1'); // 1=CPF, 2=CNPJ, 3=Celular, 4=Email, 5=Aleatória

  const loadFavorecidos = async (
    query?: string,
    force: boolean = false,
    preserveFeedback: boolean = false,
    allowAutoOpenRegister: boolean = false
  ) => {
    if (!sessionToken) return;
    const rawQuery = query !== undefined ? query : searchQuery;
    const trimmedQuery = rawQuery.trim();
    const completeDoc = extractCompleteCpfCnpj(trimmedQuery);
    const digitsOnly = trimmedQuery.replace(/\D/g, '');
    const isNumericPartial = /^[\d.\-\/\s]+$/.test(trimmedQuery) && digitsOnly.length >= 2;
    const effectiveSearch = completeDoc ? completeDoc.digits : isNumericPartial ? digitsOnly : trimmedQuery;
    const reqSeq = ++searchRequestSeqRef.current;

    setLoading(true);
    if (!preserveFeedback) {
      setFeedback(null);
    }
    try {
      if (!trimmedQuery) {
        const allItems = await fetchAllFavorecidosCatalog(sessionToken, {
          forceRefresh: force,
          onBatch: (batch) => {
            if (reqSeq === searchRequestSeqRef.current) {
              setFavorecidos(batch);
            }
          },
        });
        if (reqSeq !== searchRequestSeqRef.current) return;
        setFavorecidos(allItems);
        return;
      }

      if (force) {
        await fetchAllFavorecidosCatalog(sessionToken, { forceRefresh: true }).catch(() => {});
      }

      const res = await fetchFavorecidos(sessionToken, resolvedCondominioId || undefined, {
        forceRefresh: force || Boolean(completeDoc),
        search: effectiveSearch,
      });
      if (reqSeq !== searchRequestSeqRef.current) return;
      const list = res.favorecidos || [];

      setFavorecidos((prev) => {
        const map = new Map<string, FavorecidoItem>();
        getCachedFavorecidosCatalog().forEach((f) => map.set(f.id, f));
        prev.forEach((f) => map.set(f.id, f));
        list.forEach((f) => map.set(f.id, f));
        return Array.from(map.values()).sort((a, b) => a.nome.localeCompare(b.nome));
      });

      if (
        allowAutoOpenRegister &&
        completeDoc &&
        lastAutoOpenedSearchDocRef.current !== completeDoc.digits
      ) {
        const hasExactMatch =
          list.some((f) => f.cpfCnpj && f.cpfCnpj.replace(/\D/g, '') === completeDoc.digits) ||
          getCachedFavorecidosCatalog().some(
            (f) => f.cpfCnpj && f.cpfCnpj.replace(/\D/g, '') === completeDoc.digits
          );
        if (!hasExactMatch) {
          lastAutoOpenedSearchDocRef.current = completeDoc.digits;
          openNewForm(completeDoc.formatted, { skipDuplicateCheck: true });
        }
      }
    } catch {
      // ignore
    } finally {
      if (reqSeq === searchRequestSeqRef.current) {
        setLoading(false);
      }
    }
  };

  // Single consolidated fetch effect (immediate real-time sync when search is empty, debounced while typing)
  useEffect(() => {
    if (!isOpen || !sessionToken || showForm) return;
    if (!searchQuery.trim()) {
      lastAutoOpenedSearchDocRef.current = '';
      loadFavorecidos('', true);
      return;
    }
    const digitsOnly = searchQuery.replace(/\D/g, '');
    const maybeTypingCnpjFromCpfLength = digitsOnly.length === 11 && !searchQuery.includes('/');
    const delay = maybeTypingCnpjFromCpfLength ? 600 : 300;
    const timer = setTimeout(() => {
      loadFavorecidos(searchQuery, false, false, true);
    }, delay);
    return () => clearTimeout(timer);
  }, [searchQuery, isOpen, sessionToken, resolvedCondominioId, showForm]);

  const resetCnpjLookup = () => {
    if (cnpjAbortRef.current) {
      cnpjAbortRef.current.abort();
      cnpjAbortRef.current = null;
    }
    lastLookedUpCnpjRef.current = '';
    setCnpjLoading(false);
    setCnpjNotice(null);
  };

  useEffect(() => {
    if (!isOpen || !showForm) {
      resetCnpjLookup();
    }
  }, [isOpen, showForm]);

  useEffect(() => {
    return () => {
      if (cnpjAbortRef.current) {
        cnpjAbortRef.current.abort();
      }
    };
  }, []);

  // Ao abrir o modal com initialOpenForm (ex: CPF/CNPJ não cadastrado), pula direto para o cadastro
  useEffect(() => {
    if (isOpen) {
      if (initialOpenForm) {
        openNewForm(initialCpfCnpj, { skipDuplicateCheck: Boolean(initialCpfCnpj) });
      } else {
        setShowForm(false);
        setEditingFavorecido(null);
      }
    } else {
      setShowForm(false);
      setEditingFavorecido(null);
      setSearchQuery('');
      lastAutoOpenedSearchDocRef.current = '';
      resetCnpjLookup();
    }
  }, [isOpen, initialOpenForm, initialCpfCnpj]);

  const triggerCnpjLookup = async (
    rawValue: string,
    force: boolean = false,
    skipDuplicateCheck: boolean = false
  ) => {
    if (editingFavorecido) return;
    const digits = rawValue.replace(/\D/g, '');
    if (digits.length !== 14) {
      resetCnpjLookup();
      return;
    }
    if (!force && lastLookedUpCnpjRef.current === digits) {
      return;
    }
    if (!isValidCnpj(digits)) {
      if (cnpjAbortRef.current) {
        cnpjAbortRef.current.abort();
        cnpjAbortRef.current = null;
      }
      lastLookedUpCnpjRef.current = '';
      setCnpjLoading(false);
      setCnpjNotice({ type: 'erro', message: 'CNPJ inválido. Verifique os 14 dígitos informados.' });
      return;
    }

    if (cnpjAbortRef.current) {
      cnpjAbortRef.current.abort();
    }
    const controller = new AbortController();
    cnpjAbortRef.current = controller;
    lastLookedUpCnpjRef.current = digits;
    setCnpjLoading(true);
    setCnpjNotice(null);

    try {
      if (!skipDuplicateCheck) {
        // Verifica primeiro se o CNPJ já existe na Superlógica (mantendo consulta antiga para já cadastrados)
        let existingMatch = favorecidos.find(
          (f) => f.cpfCnpj && f.cpfCnpj.replace(/\D/g, '') === digits
        );
        if (!existingMatch && sessionToken) {
          try {
            const checkRes = await fetchFavorecidos(sessionToken, resolvedCondominioId || undefined, {
              search: digits,
            });
            if (controller.signal.aborted) return;
            existingMatch = (checkRes.favorecidos || []).find(
              (f) => f.cpfCnpj && f.cpfCnpj.replace(/\D/g, '') === digits
            );
          } catch {
            // Segue para consulta de novo CNPJ caso a busca prévia falhe
          }
        }

        if (controller.signal.aborted) return;

        if (existingMatch) {
          setFormCpfCnpj(formatCnpjDigits(digits));
          setCnpjNotice({
            type: 'aviso',
            message: `CNPJ já cadastrado: "${existingMatch.nome}" (ID: ${existingMatch.id}).`,
            existing: existingMatch,
          });
          return;
        }
      }

      const result = await lookupCnpj(digits, controller.signal);
      if (controller.signal.aborted) return;

      setFormCpfCnpj(result.cnpj);
      setFormNome(result.razaoSocial);
      setFormFantasia(result.nomeFantasia);
      setCnpjNotice({
        type: 'sucesso',
        message: 'Razão Social preenchida automaticamente.',
      });
    } catch (err: any) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return;
      setCnpjNotice({
        type: 'erro',
        message: err?.message || 'Não foi possível consultar o CNPJ no momento.',
      });
    } finally {
      if (cnpjAbortRef.current === controller) {
        setCnpjLoading(false);
      }
    }
  };

  const handleCpfCnpjChange = (value: string) => {
    setFormCpfCnpj(value);
    if (editingFavorecido) return;
    const digits = value.replace(/\D/g, '');
    if (digits.length === 14) {
      triggerCnpjLookup(value);
    } else {
      resetCnpjLookup();
    }
  };

  const openNewForm = (prefillCpfCnpj?: string, options?: { skipDuplicateCheck?: boolean }) => {
    resetCnpjLookup();
    const formattedDoc = prefillCpfCnpj ? formatCpfCnpjDigits(prefillCpfCnpj) : '';
    setEditingFavorecido(null);
    setFormNome('');
    setFormFantasia('');
    setFormCpfCnpj(formattedDoc);
    setFormRg('');
    setFormOrgaoEmissor('');
    setFormInscricaoMunicipal('');
    setFormInss('');
    setFormTelefone('');
    setFormCelular('');
    setFormEmail('');
    setFormCep('');
    setFormEndereco('');
    setFormNumero('');
    setFormComplemento('');
    setFormBairro('');
    setFormCidade('');
    setFormEstado('');
    setFormTipoContato('0');
    setFormFormaPagamento('');
    setFormBanco('');
    setFormAgencia('');
    setFormConta('');
    setFormTipoConta('0');
    setFormOperacao('');
    setFormChavePix('');
    setFormTipoChavePix('1');
    setShowPagamentoSection(false);
    setShowEnderecoSection(false);
    setFeedback(null);
    setShowForm(true);

    if (formattedDoc) {
      const digits = formattedDoc.replace(/\D/g, '');
      if (digits.length === 14 && isValidCnpj(digits)) {
        triggerCnpjLookup(formattedDoc, true, options?.skipDuplicateCheck);
      } else if (digits.length === 11) {
        setTimeout(() => {
          nomeInputRef.current?.focus();
        }, 60);
      }
    }
  };

  const openEditForm = (fav: FavorecidoItem) => {
    resetCnpjLookup();
    setEditingFavorecido(fav);
    setFormNome(fav.nome || '');
    setFormFantasia(fav.fantasia || '');
    setFormCpfCnpj(fav.cpfCnpj || '');
    setFormRg(fav.rg || '');
    setFormOrgaoEmissor(fav.orgaoEmissor || '');
    setFormInscricaoMunicipal(fav.inscricaoMunicipal || '');
    setFormInss(fav.inss || '');
    setFormTelefone(fav.telefone || '');
    setFormCelular(fav.celular || '');
    setFormEmail(fav.email || '');
    setFormCep(fav.cep || '');
    setFormEndereco(fav.endereco || '');
    setFormNumero(fav.numero || '');
    setFormComplemento(fav.complemento || '');
    setFormBairro(fav.bairro || '');
    setFormCidade(fav.cidade || '');
    setFormEstado(fav.estado || '');
    setFormTipoContato(fav.tipoContato || '0');
    setFormFormaPagamento(fav.formaPagamentoId || '');
    setFormBanco(fav.banco || '');
    setFormAgencia(fav.agencia || '');
    setFormConta(fav.conta || '');
    setFormTipoConta(fav.tipoConta || '0');
    setFormOperacao(fav.operacao || '');
    setFormChavePix(fav.chavePix || '');
    setFormTipoChavePix(fav.tipoChavePix || '1');
    setShowPagamentoSection(false);
    setShowEnderecoSection(false);
    setFeedback(null);
    setShowForm(true);
  };

  const handleSaveFavorecido = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();

    // Prevent concurrent/double submission
    if (savingLockRef.current || saving) return;

    if (!formNome.trim()) {
      setFeedback({ type: 'erro', message: 'O nome do favorecido é obrigatório.' });
      return;
    }

    savingLockRef.current = true;
    setSaving(true);
    setFeedback(null);

    try {
      // Prevent accidental duplicate registration by checking exact CPF/CNPJ in Superlógica before creating
      if (!editingFavorecido) {
        const cpfDigits = formCpfCnpj.replace(/\D/g, '');
        if (cpfDigits.length === 11 || cpfDigits.length === 14) {
          let existingMatch = favorecidos.find(
            (f) => f.cpfCnpj && f.cpfCnpj.replace(/\D/g, '') === cpfDigits
          );
          if (!existingMatch && sessionToken) {
            const checkRes = await fetchFavorecidos(sessionToken, resolvedCondominioId || undefined, {
              search: cpfDigits,
              forceRefresh: true,
            });
            existingMatch = (checkRes.favorecidos || []).find(
              (f) => f.cpfCnpj && f.cpfCnpj.replace(/\D/g, '') === cpfDigits
            );
          }
          if (existingMatch) {
            setFeedback({
              type: 'erro',
              message: `Já existe um favorecido cadastrado com este CPF/CNPJ: "${existingMatch.nome}" (ID: ${existingMatch.id}). Selecione-o ou edite o cadastro existente.`,
            });
            return;
          }
        }
      }

      const validCondominioId =
        resolvedCondominioId && resolvedCondominioId !== '-1' && resolvedCondominioId !== '0'
          ? resolvedCondominioId
          : '80';

      const formData: FavorecidoFormData = {
        idCondominio: validCondominioId,
        idContato: editingFavorecido?.id,
        nome: formNome.trim(),
        fantasia: formFantasia.trim() || undefined,
        cpfCnpj: formCpfCnpj.trim() || undefined,
        rg: formRg.trim() || undefined,
        orgaoEmissor: formOrgaoEmissor.trim() || undefined,
        inscricaoMunicipal: formInscricaoMunicipal.trim() || undefined,
        inss: formInss.trim() || undefined,
        telefone: formTelefone.trim() || undefined,
        celular: formCelular.trim() || undefined,
        email: formEmail.trim() || undefined,
        cep: formCep.trim() || undefined,
        endereco: formEndereco.trim() || undefined,
        numero: formNumero.trim() || undefined,
        complemento: formComplemento.trim() || undefined,
        bairro: formBairro.trim() || undefined,
        cidade: formCidade.trim() || undefined,
        estado: formEstado.trim() || undefined,
        tipoContato: formTipoContato,
        formaPagamentoId: formFormaPagamento || undefined,
        banco: formBanco.trim() || undefined,
        agencia: formAgencia.trim() || undefined,
        conta: formConta.trim() || undefined,
        tipoConta: formTipoConta,
        operacao: formOperacao.trim() || undefined,
        chavePix: formChavePix.trim() || undefined,
        tipoChavePix: formTipoChavePix,
      };

      const result = editingFavorecido
        ? await editarFavorecido(sessionToken, formData)
        : await cadastrarFavorecido(sessionToken, formData);

      if (result.success) {
        if (result.favorecido) {
          const savedFav = result.favorecido;
          setFavorecidos((prev) => {
            const next = [...prev];
            const savedDigits = (savedFav.cpfCnpj || '').replace(/\D/g, '');
            const idx = next.findIndex(
              (f) =>
                (savedFav.id && f.id === savedFav.id) ||
                (savedDigits.length >= 11 && f.cpfCnpj && f.cpfCnpj.replace(/\D/g, '') === savedDigits)
            );
            if (idx >= 0) {
              next[idx] = savedFav;
            } else {
              next.unshift(savedFav);
            }
            return next;
          });
        }

        // Quando aberto a partir do formulário de lançamentos, volta direto para o formulário
        // com o novo fornecedor já selecionado, sem voltar para a lista de cadastrados nem
        // aguardar recarregamento paginado completo da API.
        if (!editingFavorecido && onSelectFavorecido && result.favorecido) {
          onSelectFavorecido(result.favorecido);
          return;
        }

        setFeedback({
          type: 'sucesso',
          message: editingFavorecido
            ? 'Favorecido atualizado com sucesso na Superlógica!'
            : `Favorecido cadastrado com sucesso na Superlógica!${result.favorecido?.id ? ` (ID: ${result.favorecido.id})` : ''}`,
        });
        setShowForm(false);
        if (onSelectFavorecido && result.favorecido) {
          onSelectFavorecido(result.favorecido);
        }
        // Recarrega em tempo real da API Superlógica preservando o feedback
        void loadFavorecidos(searchQuery, true, true);
      } else {
        setFeedback({
          type: 'erro',
          message: result.error || 'Erro ao processar favorecido na Superlógica.',
        });
      }
    } finally {
      savingLockRef.current = false;
      setSaving(false);
    }
  };

  const deferredSearchQuery = useDeferredValue(searchQuery);

  const indexedFavorecidos = useMemo(() => {
    if (!isOpen) return [];
    return favorecidos.map((f) => ({
      item: f,
      normNome: normalizeSearchText(f.nome),
      normFantasia: f.fantasia ? normalizeSearchText(f.fantasia) : '',
      docDigits: f.cpfCnpj ? f.cpfCnpj.replace(/\D/g, '') : '',
      normEmail: f.email ? normalizeSearchText(f.email) : '',
      normPix: f.chavePix ? normalizeSearchText(f.chavePix) : '',
      pixDigits: f.chavePix ? f.chavePix.replace(/\D/g, '') : '',
    }));
  }, [isOpen, favorecidos]);

  const filteredFavorecidos = useMemo(() => {
    if (!isOpen || showForm) return [];
    const trimmed = deferredSearchQuery.trim();
    if (!trimmed) return favorecidos;
    const q = normalizeSearchText(trimmed);
    const qNum = trimmed.replace(/\D/g, '');

    if (qNum.length > 0) {
      const b0: FavorecidoItem[] = [];
      const b1: FavorecidoItem[] = [];
      const b2: FavorecidoItem[] = [];
      for (let i = 0; i < indexedFavorecidos.length; i++) {
        const e = indexedFavorecidos[i];
        const docStarts = e.docDigits.startsWith(qNum);
        const docInc = docStarts || e.docDigits.includes(qNum);
        const matched =
          docInc ||
          (q !== '' &&
            (e.normNome.includes(q) ||
              e.normFantasia.includes(q) ||
              e.normEmail.includes(q) ||
              e.normPix.includes(q))) ||
          e.pixDigits.includes(qNum);
        if (!matched) continue;
        if (docStarts) b0.push(e.item);
        else if (docInc) b1.push(e.item);
        else b2.push(e.item);
      }
      return [...b0, ...b1, ...b2];
    }

    const out: FavorecidoItem[] = [];
    for (let i = 0; i < indexedFavorecidos.length; i++) {
      const e = indexedFavorecidos[i];
      if (
        e.normNome.includes(q) ||
        e.normFantasia.includes(q) ||
        e.normEmail.includes(q) ||
        e.normPix.includes(q)
      ) {
        out.push(e.item);
      }
    }
    return out;
  }, [isOpen, showForm, deferredSearchQuery, favorecidos, indexedFavorecidos]);

  const totalPages = Math.max(1, Math.ceil(filteredFavorecidos.length / ITEMS_PER_PAGE));
  const safePage = Math.min(currentPage, totalPages);
  const pageStartIndex = (safePage - 1) * ITEMS_PER_PAGE;
  const paginatedFavorecidos = filteredFavorecidos.slice(
    pageStartIndex,
    pageStartIndex + ITEMS_PER_PAGE
  );

  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, isOpen]);

  const handleChangePage = (nextPage: number) => {
    const clamped = Math.max(1, Math.min(totalPages, nextPage));
    setCurrentPage(clamped);
    contentScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60">
      <div className="bg-white rounded-2xl max-w-3xl w-full max-h-[90vh] flex flex-col shadow-2xl border border-slate-200 overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-blue-600 flex items-center justify-center text-white">
              <Users className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                {showForm
                  ? editingFavorecido
                    ? 'Editar Favorecido / Fornecedor'
                    : 'Cadastrar Novo Favorecido'
                  : 'Favorecidos & Fornecedores'}
              </h2>
              <p className="text-xs text-slate-500">
                Condomínio: <span className="font-semibold text-slate-700">{resolvedCondominioNome}</span>
                {resolvedCondominioId ? ` (ID: ${resolvedCondominioId})` : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-600 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Feedback Alert */}
        {feedback && (
          <div
            className={`mx-6 mt-4 p-3 rounded-xl text-xs flex items-center gap-2 ${
              feedback.type === 'sucesso'
                ? 'bg-emerald-50 text-emerald-900 border border-emerald-200'
                : 'bg-rose-50 text-rose-900 border border-rose-200'
            }`}
          >
            {feedback.type === 'sucesso' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            )}
            <p className="font-medium">{feedback.message}</p>
          </div>
        )}

        {/* Main Content Area */}
        <div ref={contentScrollRef} className="p-6 overflow-y-auto flex-1">
          {showForm ? (
            /* Form for Create / Edit Favorecido */
            <form onSubmit={handleSaveFavorecido} className="space-y-4">
              <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                <span className="text-xs font-semibold text-blue-700 uppercase tracking-wider">
                  Dados Principais
                </span>
                <button
                  type="button"
                  onClick={() => setShowForm(false)}
                  className="text-xs text-slate-500 hover:text-slate-800 underline cursor-pointer"
                >
                  ← Voltar para lista
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    CPF ou CNPJ
                  </label>
                  <div className="relative">
                    <input
                      type="text"
                      value={formCpfCnpj}
                      onChange={(e) => handleCpfCnpjChange(e.target.value)}
                      placeholder="Ex: 00.000.000/0000-00 ou 000.000.000-00"
                      className={`w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600 font-mono ${
                        !editingFavorecido ? 'pr-9' : ''
                      }`}
                    />
                    {!editingFavorecido && (
                      <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center">
                        {cnpjLoading ? (
                          <Loader2 className="w-4 h-4 text-blue-600 animate-spin" />
                        ) : formCpfCnpj.replace(/\D/g, '').length === 14 ? (
                          <button
                            type="button"
                            onClick={() => triggerCnpjLookup(formCpfCnpj, true)}
                            title="Consultar CNPJ novamente"
                            className="p-1 text-slate-400 hover:text-blue-600 rounded-md transition-colors cursor-pointer"
                          >
                            <Search className="w-3.5 h-3.5" />
                          </button>
                        ) : null}
                      </div>
                    )}
                  </div>
                  {!editingFavorecido && cnpjNotice && (
                    <div
                      className={`mt-1.5 text-[11px] flex flex-wrap items-center gap-x-2 gap-y-1 ${
                        cnpjNotice.type === 'sucesso'
                          ? 'text-emerald-700'
                          : cnpjNotice.type === 'aviso'
                          ? 'text-amber-700'
                          : 'text-rose-600'
                      }`}
                    >
                      <span>{cnpjNotice.message}</span>
                      {cnpjNotice.existing && (
                        <div className="flex items-center gap-2">
                          {onSelectFavorecido && (
                            <button
                              type="button"
                              onClick={() => {
                                onSelectFavorecido(cnpjNotice.existing!);
                                onClose();
                              }}
                              className="font-semibold underline hover:text-amber-900 cursor-pointer"
                            >
                              Selecionar
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openEditForm(cnpjNotice.existing!)}
                            className="font-semibold underline hover:text-amber-900 cursor-pointer"
                          >
                            Editar existente
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Nome Fantasia
                  </label>
                  <input
                    type="text"
                    value={formFantasia}
                    onChange={(e) => setFormFantasia(e.target.value)}
                    placeholder="Ex: Sabesp"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Nome / Razão Social *
                  </label>
                  <input
                    ref={nomeInputRef}
                    type="text"
                    value={formNome}
                    onChange={(e) => setFormNome(e.target.value)}
                    required
                    placeholder="Ex: Companhia de Saneamento Básico, Fulano de Tal..."
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    E-mail
                  </label>
                  <input
                    type="email"
                    value={formEmail}
                    onChange={(e) => setFormEmail(e.target.value)}
                    placeholder="contato@empresa.com.br"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Telefone / Celular
                  </label>
                  <input
                    type="text"
                    value={formTelefone}
                    onChange={(e) => setFormTelefone(e.target.value)}
                    placeholder="(11) 99999-9999"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </div>

              {/* Dados de Pagamento & PIX (Retrátil - recolhido por padrão) */}
              <div className="border border-slate-200 rounded-xl overflow-hidden bg-slate-50/40">
                <button
                  type="button"
                  onClick={() => setShowPagamentoSection((prev) => !prev)}
                  className="w-full px-3.5 py-2.5 flex items-center justify-between text-left hover:bg-slate-100/70 transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-2">
                    <CreditCard className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                    <span className="text-xs font-semibold text-blue-700 uppercase tracking-wider">
                      Dados de Pagamento & PIX
                    </span>
                    {!showPagamentoSection &&
                      (formFormaPagamento || formChavePix || formBanco || formAgencia || formConta) && (
                        <span className="text-[10px] font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded">
                          Preenchido
                        </span>
                      )}
                  </div>
                  <ChevronDown
                    className={`w-4 h-4 text-slate-400 transition-transform duration-150 ${
                      showPagamentoSection ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {showPagamentoSection && (
                  <div className="p-3.5 pt-2.5 border-t border-slate-200/80 bg-white grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Forma de Pagamento Padrão
                      </label>
                      <select
                        value={formFormaPagamento}
                        onChange={(e) => setFormFormaPagamento(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600 bg-white"
                      >
                        <option value="">Selecione uma forma de pagamento...</option>
                        {FORMAS_PAGAMENTO.map((fp) => (
                          <option key={fp.id} value={fp.id}>
                            {fp.nome}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Tipo de Chave PIX
                      </label>
                      <select
                        value={formTipoChavePix}
                        onChange={(e) => setFormTipoChavePix(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600 bg-white"
                      >
                        <option value="1">1 - CPF</option>
                        <option value="2">2 - CNPJ</option>
                        <option value="3">3 - Celular</option>
                        <option value="4">4 - E-mail</option>
                        <option value="5">5 - Chave Aleatória</option>
                      </select>
                    </div>

                    <div className="sm:col-span-2">
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Chave PIX
                      </label>
                      <input
                        type="text"
                        value={formChavePix}
                        onChange={(e) => setFormChavePix(e.target.value)}
                        placeholder="Chave PIX (ex: CNPJ, CPF, e-mail ou chave aleatória)"
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600 font-mono"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Banco
                      </label>
                      <input
                        type="text"
                        value={formBanco}
                        onChange={(e) => setFormBanco(e.target.value)}
                        placeholder="Ex: 001 - Banco do Brasil / 341 - Itaú"
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Agência / Conta
                      </label>
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          type="text"
                          value={formAgencia}
                          onChange={(e) => setFormAgencia(e.target.value)}
                          placeholder="Agência"
                          className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
                        />
                        <input
                          type="text"
                          value={formConta}
                          onChange={(e) => setFormConta(e.target.value)}
                          placeholder="Conta"
                          className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Endereço & Localização (Retrátil - recolhido por padrão) */}
              <div className="border border-slate-200 rounded-xl overflow-hidden bg-slate-50/40">
                <button
                  type="button"
                  onClick={() => setShowEnderecoSection((prev) => !prev)}
                  className="w-full px-3.5 py-2.5 flex items-center justify-between text-left hover:bg-slate-100/70 transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-2">
                    <MapPin className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                    <span className="text-xs font-semibold text-blue-700 uppercase tracking-wider">
                      Endereço & Localização
                    </span>
                    {!showEnderecoSection &&
                      (formCep || formEndereco || formBairro || formCidade || formEstado) && (
                        <span className="text-[10px] font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded">
                          Preenchido
                        </span>
                      )}
                  </div>
                  <ChevronDown
                    className={`w-4 h-4 text-slate-400 transition-transform duration-150 ${
                      showEnderecoSection ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {showEnderecoSection && (
                  <div className="p-3.5 pt-2.5 border-t border-slate-200/80 bg-white grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        CEP
                      </label>
                      <input
                        type="text"
                        value={formCep}
                        onChange={(e) => setFormCep(e.target.value)}
                        placeholder="00000-000"
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Logradouro / Endereço
                      </label>
                      <input
                        type="text"
                        value={formEndereco}
                        onChange={(e) => setFormEndereco(e.target.value)}
                        placeholder="Rua, Av..."
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Número / Compl.
                      </label>
                      <div className="grid grid-cols-2 gap-1.5">
                        <input
                          type="text"
                          value={formNumero}
                          onChange={(e) => setFormNumero(e.target.value)}
                          placeholder="Nº"
                          className="w-full px-2 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
                        />
                        <input
                          type="text"
                          value={formComplemento}
                          onChange={(e) => setFormComplemento(e.target.value)}
                          placeholder="Compl."
                          className="w-full px-2 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Bairro
                      </label>
                      <input
                        type="text"
                        value={formBairro}
                        onChange={(e) => setFormBairro(e.target.value)}
                        placeholder="Bairro"
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Cidade / UF
                      </label>
                      <div className="grid grid-cols-3 gap-1.5">
                        <input
                          type="text"
                          value={formCidade}
                          onChange={(e) => setFormCidade(e.target.value)}
                          placeholder="Cidade"
                          className="col-span-2 px-2 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
                        />
                        <input
                          type="text"
                          value={formEstado}
                          onChange={(e) => setFormEstado(e.target.value.toUpperCase())}
                          placeholder="UF"
                          maxLength={2}
                          className="px-2 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600 font-mono uppercase text-center"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Action Buttons */}
              <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => (initialOpenForm ? onClose() : setShowForm(false))}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-xl shadow-xs transition-colors flex items-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{editingFavorecido ? 'Salvar Alterações' : 'Cadastrar Favorecido'}</span>
                </button>
              </div>
            </form>
          ) : (
            /* Favorecidos List View */
            <div className="space-y-4">
              {/* Search & Actions Bar */}
              <div className="flex flex-col sm:flex-row items-center gap-3">
                <div className="relative flex-1 w-full">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      setSearchQuery(nextVal);
                      const doc = extractCompleteCpfCnpj(nextVal);
                      if (!doc || doc.digits !== lastAutoOpenedSearchDocRef.current) {
                        lastAutoOpenedSearchDocRef.current = '';
                      }
                    }}
                    placeholder="Pesquisar por nome, fantasia, CPF/CNPJ ou PIX..."
                    className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <div className="flex items-center gap-2 w-full sm:w-auto">
                  <button
                    type="button"
                    onClick={() => loadFavorecidos(searchQuery, true)}
                    disabled={loading}
                    className="p-2 border border-slate-200 text-slate-600 hover:bg-slate-50 rounded-xl transition-colors cursor-pointer"
                    title="Atualizar lista via API"
                  >
                    <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
                  </button>
                  <button
                    type="button"
                    onClick={() => openNewForm()}
                    className="flex-1 sm:flex-none px-3.5 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-xl shadow-xs transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Novo Favorecido</span>
                  </button>
                </div>
              </div>

              {/* Favorecidos Table / List */}
              {loading && favorecidos.length === 0 ? (
                <div className="p-8 text-center text-slate-500">
                  <Loader2 className="w-6 h-6 animate-spin mx-auto mb-2 text-blue-600" />
                  <p className="text-xs">Buscando favorecidos na Superlógica...</p>
                </div>
              ) : filteredFavorecidos.length === 0 ? (
                <div className="p-8 text-center bg-slate-50 rounded-2xl border border-slate-100">
                  <Users className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                  <p className="text-sm font-semibold text-slate-700">Nenhum favorecido encontrado</p>
                  <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
                    {searchQuery
                      ? 'Nenhum resultado corresponde à sua pesquisa. Tente outros termos ou cadastre um novo favorecido.'
                      : 'Clique em "Novo Favorecido" para cadastrar seu primeiro fornecedor no condomínio.'}
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-2xl overflow-hidden">
                  {paginatedFavorecidos.map((fav) => (
                    <div
                      key={fav.id}
                      className="p-3.5 hover:bg-slate-50/80 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-semibold text-slate-900 truncate">
                            {fav.nome}
                          </span>
                          {fav.fantasia && fav.fantasia !== fav.nome && (
                            <span className="text-[11px] text-slate-500 bg-slate-100 px-2 py-0.5 rounded-md font-medium truncate">
                              {fav.fantasia}
                            </span>
                          )}
                          <span className="text-[10px] text-slate-400 font-mono">
                            ID: {fav.id}
                          </span>
                        </div>

                        {/* Meta details */}
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1 text-xs text-slate-500">
                          {fav.cpfCnpj && (
                            <span className="font-mono text-slate-700 bg-slate-100/80 px-1.5 py-0.5 rounded">
                              {fav.cpfCnpj}
                            </span>
                          )}
                          {fav.chavePix && (
                            <span className="flex items-center gap-1 text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-100 font-mono text-[11px]">
                              <QrCode className="w-3 h-3" />
                              PIX: {fav.chavePix}
                            </span>
                          )}
                          {fav.banco && (
                            <span className="flex items-center gap-1 text-slate-600">
                              <CreditCard className="w-3 h-3" />
                              {fav.banco} {fav.agencia ? `Ag ${fav.agencia}` : ''} {fav.conta ? `Cc ${fav.conta}` : ''}
                            </span>
                          )}
                          {fav.email && (
                            <span className="flex items-center gap-1 text-slate-500 truncate">
                              <Mail className="w-3 h-3" />
                              {fav.email}
                            </span>
                          )}
                          {fav.cidade && (
                            <span className="flex items-center gap-1 text-slate-400">
                              <MapPin className="w-3 h-3" />
                              {fav.cidade}{fav.estado ? `/${fav.estado}` : ''}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Action buttons */}
                      <div className="flex items-center gap-2 shrink-0">
                        {onSelectFavorecido && (
                          <button
                            type="button"
                            onClick={() => {
                              onSelectFavorecido(fav);
                              onClose();
                            }}
                            className="px-3 py-1.5 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors cursor-pointer"
                          >
                            Selecionar
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openEditForm(fav)}
                          className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors cursor-pointer"
                          title="Editar Favorecido (PUT)"
                        >
                          <Edit2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <span>
            {filteredFavorecidos.length > ITEMS_PER_PAGE && !showForm
              ? `Exibindo ${pageStartIndex + 1}–${Math.min(
                  pageStartIndex + ITEMS_PER_PAGE,
                  filteredFavorecidos.length
                )} de ${filteredFavorecidos.length} favorecidos`
              : `${filteredFavorecidos.length} favorecidos listados`}
          </span>

          <div className="flex items-center gap-2">
            {!showForm && totalPages > 1 && (
              <div className="flex items-center gap-1 mr-1">
                <button
                  type="button"
                  onClick={() => handleChangePage(safePage - 1)}
                  disabled={safePage <= 1}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Anterior</span>
                </button>
                <span className="px-2 text-xs font-medium text-slate-600 tabular-nums">
                  {safePage} / {totalPages}
                </span>
                <button
                  type="button"
                  onClick={() => handleChangePage(safePage + 1)}
                  disabled={safePage >= totalPages}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <span>Próxima</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
            >
              Fechar
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
