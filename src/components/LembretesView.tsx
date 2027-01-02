import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Bell,
  Plus,
  RefreshCw,
  Search,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  CheckCircle2,
  Clock,
  AlertTriangle,
  Pin,
  Eye,
  EyeOff,
  Copy,
  Check,
  Edit2,
  Trash2,
  X,
  ArrowUpRight,
  Loader2,
  FileText,
  KeyRound,
  Building2,
  Calendar,
  Database,
  RotateCcw,
} from 'lucide-react';
import { CondominioItem, ContaAnalitica, DespesaItem } from '../types';
import { filterAndSortCondominios, normalizeSearchText } from '../lib/stringUtils';
import { formatCompetenciaLabel } from '../lib/recurrentExpensesService';
import {
  AnotacaoCategoria,
  LembreteBaixaRecord,
  LembreteDespesaStatus,
  LembreteInput,
  LembretePeriodicidade,
  LembretePrioridade,
  LembreteRecord,
  LembreteTipo,
  RecorrenciaVinculadaItem,
  createLembrete,
  deleteLembrete,
  evaluateLembreteDespesaStatus,
  fetchCondominiosMonthAuditData,
  fetchLembreteBaixas,
  fetchLembretes,
  fetchSelectableRecorrenciasForCondominio,
  revelarSenhaLembrete,
  setLembreteBaixaManual,
  subscribeLembretesRealtime,
  syncLembretesAutoStatusToSupabase,
  updateLembrete,
} from '../lib/lembretesService';

interface LembretesViewProps {
  sessionToken: string;
  userEmail: string;
  condominios: CondominioItem[];
  contas: ContaAnalitica[];
  selectedCondominioId: string;
  activeMonthRef?: { year: number; month: number };
  onChangeActiveMonthRef?: (next: { year: number; month: number }) => void;
  onOpenCondominioRecorrentes: (condominioId: string) => void;
  onUrgentCountChange?: (count: number) => void;
}

import {
  PRIORIDADE_META,
  CATEGORIA_LABELS,
  formatCurrency,
  formatDateBr,
  toCompetencia,
} from './lembretes/lembretesHelpers';

export const LembretesView: React.FC<LembretesViewProps> = ({
  sessionToken,
  userEmail,
  condominios,
  contas,
  selectedCondominioId,
  activeMonthRef,
  onChangeActiveMonthRef,
  onOpenCondominioRecorrentes,
  onUrgentCountChange,
}) => {
  const [internalMonthRef, setInternalMonthRef] = useState<{ year: number; month: number }>(() => {
    const now = new Date();
    return activeMonthRef || { year: now.getFullYear(), month: now.getMonth() };
  });

  const currentMonthRef = activeMonthRef || internalMonthRef;
  const setCurrentMonthRef = (next: { year: number; month: number }) => {
    if (onChangeActiveMonthRef) onChangeActiveMonthRef(next);
    else setInternalMonthRef(next);
  };

  const competencia = toCompetencia(currentMonthRef);

  const [activeTab, setActiveTab] = useState<LembreteTipo>('despesa');
  const [lembretes, setLembretes] = useState<LembreteRecord[]>([]);
  const [baixasMap, setBaixasMap] = useState<Map<string, LembreteBaixaRecord>>(new Map());
  const [despesasByCondo, setDespesasByCondo] = useState<Map<string, DespesaItem[]>>(new Map());
  const [auditedCondos, setAuditedCondos] = useState<Set<string>>(new Set());

  const [loading, setLoading] = useState<boolean>(true);
  const [checkingAudit, setCheckingAudit] = useState<boolean>(false);
  const [missingTable, setMissingTable] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Filtros
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [priorityFilter, setPriorityFilter] = useState<'todas' | LembretePrioridade>('todas');
  const [condoFilterId, setCondoFilterId] = useState<string>('todos');
  const [categoryFilter, setCategoryFilter] = useState<'todas' | AnotacaoCategoria>('todas');

  // UI interativa dos cards
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});
  const [revealedPasswords, setRevealedPasswords] = useState<Record<string, string>>({});
  const [loadingPasswordIds, setLoadingPasswordIds] = useState<Record<string, boolean>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [togglingBaixaId, setTogglingBaixaId] = useState<string | null>(null);

  // Modal Criar / Editar
  const [modalOpen, setModalOpen] = useState<boolean>(false);
  const [editingRecord, setEditingRecord] = useState<LembreteRecord | null>(null);
  const [formTipo, setFormTipo] = useState<LembreteTipo>('despesa');
  const [formTitulo, setFormTitulo] = useState<string>('');
  const [formAnotacoes, setFormAnotacoes] = useState<string>('');
  const [formPrioridade, setFormPrioridade] = useState<LembretePrioridade>('media');
  const [formCondoId, setFormCondoId] = useState<string>('');
  const [formCondoQuery, setFormCondoQuery] = useState<string>('');
  const [formCondoDropdownOpen, setFormCondoDropdownOpen] = useState<boolean>(false);
  const condoPickerRef = useRef<HTMLDivElement>(null);

  // Campos específicos Despesa
  const [formPeriodicidade, setFormPeriodicidade] = useState<LembretePeriodicidade>('mensal');
  const [formDiaLembrete, setFormDiaLembrete] = useState<string>('15');
  const [formDataLembrete, setFormDataLembrete] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [selectableRecs, setSelectableRecs] = useState<RecorrenciaVinculadaItem[]>([]);
  const [loadingSelectableRecs, setLoadingSelectableRecs] = useState<boolean>(false);
  const [recSearchQuery, setRecSearchQuery] = useState<string>('');
  const [selectedRecs, setSelectedRecs] = useState<RecorrenciaVinculadaItem[]>([]);

  // Campos específicos Anotação
  const [formCategoria, setFormCategoria] = useState<AnotacaoCategoria>('acesso');
  const [formLoginUsuario, setFormLoginUsuario] = useState<string>('');
  const [formSenhaValor, setFormSenhaValor] = useState<string>('');
  const [formRemoverSenha, setFormRemoverSenha] = useState<boolean>(false);
  const [showFormSenha, setShowFormSenha] = useState<boolean>(false);
  const [formFixado, setFormFixado] = useState<boolean>(false);

  const [savingForm, setSavingForm] = useState<boolean>(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Modal Excluir
  const [deleteTarget, setDeleteTarget] = useState<LembreteRecord | null>(null);
  const [deleting, setDeleting] = useState<boolean>(false);

  const validCondominios = useMemo(
    () => (condominios || []).filter((c) => c && c.id && String(c.id) !== '-1'),
    [condominios]
  );

  const condoNameById = useMemo(() => {
    const m = new Map<string, string>();
    validCondominios.forEach((c) => m.set(String(c.id), c.nome));
    return m;
  }, [validCondominios]);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setTimeout(() => {
      setToastMsg((prev) => (prev === msg ? null : prev));
    }, 3000);
  }, []);

  const loadAll = useCallback(
    async (forceFullAudit = false) => {
      setLoading(true);
      setErrorMsg(null);

      const [remRes, baixasRes] = await Promise.all([
        fetchLembretes(),
        fetchLembreteBaixas(competencia),
      ]);

      if (remRes.missingTable || baixasRes.missingTable) {
        setMissingTable(true);
        setLembretes([]);
        setBaixasMap(new Map());
        setDespesasByCondo(new Map());
        setAuditedCondos(new Set());
        setLoading(false);
        return;
      }

      setMissingTable(false);
      if (remRes.error) {
        setErrorMsg(remRes.error);
        setLoading(false);
        return;
      }

      const list = remRes.data || [];
      setLembretes(list);

      const bMap = new Map<string, LembreteBaixaRecord>();
      (baixasRes.data || []).forEach((b) => bMap.set(b.lembrete_id, b));
      setBaixasMap(bMap);
      setDespesasByCondo(new Map());
      setAuditedCondos(new Set());
      setLoading(false);

      // Lembretes de despesa ativos nesta competência
      const monthDespesaReminders = list.filter((r) => {
        if (r.tipo !== 'despesa' || !r.id_condominio) return false;
        if (r.periodicidade === 'unica' && r.data_lembrete) {
          return r.data_lembrete.startsWith(competencia);
        }
        return true;
      });

      // No carregamento normal, só consulta na Superlógica os condomínios com lembretes
      // que ainda NÃO estão concluídos (auto ou manual) no Supabase.
      // No clique de "Atualizar" (forceFullAudit = true), revalida todos os condomínios.
      const condoIdsToAudit = Array.from(
        new Set(
          monthDespesaReminders
            .filter((r) => {
              if (forceFullAudit) return true;
              const existing = bMap.get(r.id);
              return !(existing?.baixado_manual || existing?.auto_concluido);
            })
            .map((r) => String(r.id_condominio))
        )
      );

      if (condoIdsToAudit.length > 0 && sessionToken) {
        setCheckingAudit(true);
        try {
          const audit = await fetchCondominiosMonthAuditData(
            sessionToken,
            condoIdsToAudit,
            competencia,
            validCondominios,
            contas
          );
          const auditedSet = new Set(condoIdsToAudit);
          setDespesasByCondo(audit.despesasByCondo);
          setAuditedCondos(auditedSet);

          // Persistir no Supabase os resultados automáticos para leitura instantânea e Realtime
          const syncEntries = monthDespesaReminders
            .filter((r) => auditedSet.has(String(r.id_condominio)))
            .map((r) => {
              const existingBaixa = bMap.get(r.id);
              const evaluated = evaluateLembreteDespesaStatus(
                r,
                competencia,
                audit.despesasByCondo,
                existingBaixa,
                { hasLiveAudit: true }
              );
              return { lembreteId: r.id, status: evaluated, existingBaixa };
            });

          const syncedMap = await syncLembretesAutoStatusToSupabase(
            competencia,
            syncEntries,
            userEmail
          );
          if (syncedMap.size > 0) {
            setBaixasMap((prev) => {
              const next = new Map(prev);
              syncedMap.forEach((val, key) => next.set(key, val));
              return next;
            });
          }
        } finally {
          setCheckingAudit(false);
        }
      }
    },
    [competencia, sessionToken, validCondominios, contas, userEmail]
  );

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  // Assinatura Supabase Realtime: atualiza instantaneamente a lista e baixas
  // sempre que qualquer operador lançar uma despesa, der baixa ou alterar um lembrete.
  useEffect(() => {
    const unsubscribe = subscribeLembretesRealtime(() => {
      void Promise.all([fetchLembretes(), fetchLembreteBaixas(competencia)]).then(
        ([remRes, baixasRes]) => {
          if (remRes.missingTable || remRes.error || baixasRes.missingTable) return;
          setLembretes(remRes.data || []);
          const bMap = new Map<string, LembreteBaixaRecord>();
          (baixasRes.data || []).forEach((b) => bMap.set(b.lembrete_id, b));
          setBaixasMap(bMap);
          setAuditedCondos(new Set());
        }
      );
    });
    return unsubscribe;
  }, [competencia]);

  // Fechar dropdown de condomínio no modal ao clicar fora
  useEffect(() => {
    if (!formCondoDropdownOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (condoPickerRef.current && !condoPickerRef.current.contains(e.target as Node)) {
        setFormCondoDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [formCondoDropdownOpen]);

  // Carregar recorrentes reais quando escolher condomínio no modal de Despesas
  useEffect(() => {
    if (!modalOpen || formTipo !== 'despesa' || !formCondoId) {
      setSelectableRecs([]);
      return;
    }

    let cancelled = false;
    setLoadingSelectableRecs(true);
    fetchSelectableRecorrenciasForCondominio(
      sessionToken,
      formCondoId,
      competencia,
      validCondominios,
      contas
    )
      .then((items) => {
        if (!cancelled) setSelectableRecs(items);
      })
      .finally(() => {
        if (!cancelled) setLoadingSelectableRecs(false);
      });

    return () => {
      cancelled = true;
    };
  }, [modalOpen, formTipo, formCondoId, sessionToken, competencia, validCondominios, contas]);

  const handleShiftMonth = (delta: number) => {
    const d = new Date(currentMonthRef.year, currentMonthRef.month + delta, 1);
    setCurrentMonthRef({ year: d.getFullYear(), month: d.getMonth() });
  };

  // Avaliar status mensal dos lembretes de despesa
  const despesaLembretesWithStatus = useMemo(() => {
    return lembretes
      .filter((r) => r.tipo === 'despesa')
      .filter((r) => {
        // Lembrete de data única só aparece no mês da data escolhida
        if (r.periodicidade === 'unica' && r.data_lembrete) {
          return r.data_lembrete.startsWith(competencia);
        }
        return true;
      })
      .map((record) => ({
        record,
        status: evaluateLembreteDespesaStatus(
          record,
          competencia,
          despesasByCondo,
          baixasMap.get(record.id),
          { hasLiveAudit: auditedCondos.has(String(record.id_condominio || '').trim()) }
        ),
      }));
  }, [lembretes, competencia, despesasByCondo, baixasMap, auditedCondos]);

  const anotacoesAll = useMemo(
    () => lembretes.filter((r) => r.tipo === 'anotacao'),
    [lembretes]
  );

  // Resumo superior
  const summaryStats = useMemo(() => {
    let atencao = 0;
    let proximos = 0;
    let ok = 0;
    despesaLembretesWithStatus.forEach(({ status }) => {
      if (status.concluido) ok += 1;
      else if (status.urgencia === 'atrasado' || status.urgencia === 'hoje') atencao += 1;
      else proximos += 1;
    });
    return {
      atencao,
      proximos,
      ok,
      totalDespesas: despesaLembretesWithStatus.length,
      totalAnotacoes: anotacoesAll.length,
    };
  }, [despesaLembretesWithStatus, anotacoesAll]);

  useEffect(() => {
    if (!onUrgentCountChange || loading || checkingAudit) return;
    const now = new Date();
    const currentRealComp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    if (competencia === currentRealComp) {
      onUrgentCountChange(summaryStats.atencao);
    }
  }, [onUrgentCountChange, loading, checkingAudit, competencia, summaryStats.atencao]);

  // Filtragem comum
  const filteredDespesas = useMemo(() => {
    const q = normalizeSearchText(searchTerm).trim();
    return despesaLembretesWithStatus.filter(({ record }) => {
      if (priorityFilter !== 'todas' && record.prioridade !== priorityFilter) return false;
      if (condoFilterId !== 'todos' && String(record.id_condominio || '') !== condoFilterId) {
        return false;
      }
      if (q) {
        const recsText = (record.recorrencias_vinculadas || [])
          .map((x) => `${x.fornecedor} ${x.complemento} ${x.consumoMatricula || ''} ${x.contaContabil}`)
          .join(' ');
        const hay = normalizeSearchText(
          `${record.titulo} ${record.anotacoes} ${record.condominio_nome || ''} ${recsText}`
        );
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [despesaLembretesWithStatus, searchTerm, priorityFilter, condoFilterId]);

  const groupedDespesas = useMemo(() => {
    const atencao: Array<{ record: LembreteRecord; status: LembreteDespesaStatus }> = [];
    const proximos: Array<{ record: LembreteRecord; status: LembreteDespesaStatus }> = [];
    const concluidos: Array<{ record: LembreteRecord; status: LembreteDespesaStatus }> = [];

    const prioWeight: Record<LembretePrioridade, number> = { alta: 0, media: 1, baixa: 2 };
    const sortByDateAndPrio = (
      a: { record: LembreteRecord; status: LembreteDespesaStatus },
      b: { record: LembreteRecord; status: LembreteDespesaStatus }
    ) => {
      const dCmp = (a.status.dataAlvoIso || '9999-99-99').localeCompare(
        b.status.dataAlvoIso || '9999-99-99'
      );
      if (dCmp !== 0) return dCmp;
      return prioWeight[a.record.prioridade] - prioWeight[b.record.prioridade];
    };

    filteredDespesas.forEach((entry) => {
      if (entry.status.concluido) concluidos.push(entry);
      else if (entry.status.urgencia === 'atrasado' || entry.status.urgencia === 'hoje') {
        atencao.push(entry);
      } else {
        proximos.push(entry);
      }
    });

    atencao.sort(sortByDateAndPrio);
    proximos.sort(sortByDateAndPrio);
    concluidos.sort(sortByDateAndPrio);

    return { atencao, proximos, concluidos };
  }, [filteredDespesas]);

  const filteredAnotacoes = useMemo(() => {
    const q = normalizeSearchText(searchTerm).trim();
    const prioWeight: Record<LembretePrioridade, number> = { alta: 0, media: 1, baixa: 2 };
    return anotacoesAll
      .filter((record) => {
        if (priorityFilter !== 'todas' && record.prioridade !== priorityFilter) return false;
        if (categoryFilter !== 'todas' && record.categoria !== categoryFilter) return false;
        if (condoFilterId !== 'todos') {
          if (condoFilterId === 'geral') {
            if (record.id_condominio) return false;
          } else if (String(record.id_condominio || '') !== condoFilterId) {
            return false;
          }
        }
        if (q) {
          const hay = normalizeSearchText(
            `${record.titulo} ${record.anotacoes} ${record.condominio_nome || ''} ${record.login_usuario || ''} ${CATEGORIA_LABELS[record.categoria] || ''}`
          );
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (a.fixado !== b.fixado) return a.fixado ? -1 : 1;
        if (prioWeight[a.prioridade] !== prioWeight[b.prioridade]) {
          return prioWeight[a.prioridade] - prioWeight[b.prioridade];
        }
        return b.updated_at.localeCompare(a.updated_at);
      });
  }, [anotacoesAll, searchTerm, priorityFilter, categoryFilter, condoFilterId]);

  const openCreateModal = (initialTipo?: LembreteTipo) => {
    setEditingRecord(null);
    setFormTipo(initialTipo || activeTab);
    setFormTitulo('');
    setFormAnotacoes('');
    setFormPrioridade('media');
    const defaultCondo =
      selectedCondominioId && selectedCondominioId !== '-1' ? selectedCondominioId : '';
    setFormCondoId((initialTipo || activeTab) === 'despesa' ? defaultCondo : '');
    setFormCondoQuery('');
    setFormCondoDropdownOpen(false);
    setFormPeriodicidade('mensal');
    setFormDiaLembrete('15');
    setFormDataLembrete(new Date().toISOString().slice(0, 10));
    setSelectedRecs([]);
    setRecSearchQuery('');
    setFormCategoria('acesso');
    setFormLoginUsuario('');
    setFormSenhaValor('');
    setFormRemoverSenha(false);
    setShowFormSenha(false);
    setFormFixado(false);
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (record: LembreteRecord) => {
    setEditingRecord(record);
    setFormTipo(record.tipo);
    setFormTitulo(record.titulo);
    setFormAnotacoes(record.anotacoes || '');
    setFormPrioridade(record.prioridade || 'baixa');
    setFormCondoId(record.id_condominio || '');
    setFormCondoQuery('');
    setFormCondoDropdownOpen(false);
    setFormPeriodicidade(record.periodicidade || 'mensal');
    setFormDiaLembrete(record.dia_lembrete ? String(record.dia_lembrete) : '15');
    setFormDataLembrete(record.data_lembrete || new Date().toISOString().slice(0, 10));
    setSelectedRecs(record.recorrencias_vinculadas || []);
    setRecSearchQuery('');
    setFormCategoria(record.categoria || 'outro');
    setFormLoginUsuario(record.login_usuario || '');
    setFormSenhaValor('');
    setFormRemoverSenha(false);
    setShowFormSenha(false);
    setFormFixado(Boolean(record.fixado));
    setFormError(null);
    setModalOpen(true);
  };

  const handleToggleRecSelection = (rec: RecorrenciaVinculadaItem) => {
    setSelectedRecs((prev) => {
      const exists = prev.some((r) => r.chave === rec.chave);
      const next = exists ? prev.filter((r) => r.chave !== rec.chave) : [...prev, rec];

      // Auto-sugerir título limpo se ainda estiver vazio
      if (!formTitulo.trim() && next.length > 0) {
        const uniqueSuppliers = Array.from(new Set(next.map((n) => n.fornecedor)));
        if (uniqueSuppliers.length === 1) {
          setFormTitulo(
            next.length === 1
              ? uniqueSuppliers[0]
              : `${next.length} contas — ${uniqueSuppliers[0]}`
          );
        } else {
          setFormTitulo(`${next.length} despesas recorrentes`);
        }
      }
      return next;
    });
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!formTitulo.trim()) {
      setFormError('Informe um título para o lembrete.');
      return;
    }

    if (formTipo === 'despesa') {
      if (!formCondoId) {
        setFormError('Selecione o condomínio do lembrete de despesa.');
        return;
      }
      if (selectedRecs.length === 0) {
        setFormError('Selecione pelo menos uma despesa recorrente para acompanhar.');
        return;
      }
      if (formPeriodicidade === 'mensal') {
        const diaNum = parseInt(formDiaLembrete, 10);
        if (isNaN(diaNum) || diaNum < 1 || diaNum > 31) {
          setFormError('Informe um dia do mês válido (entre 1 e 31).');
          return;
        }
      } else if (!formDataLembrete) {
        setFormError('Informe a data do lembrete.');
        return;
      }
    }

    const condoNome = formCondoId ? condoNameById.get(formCondoId) || `Condomínio #${formCondoId}` : null;

    const payload: LembreteInput = {
      tipo: formTipo,
      titulo: formTitulo.trim(),
      anotacoes: formAnotacoes.trim(),
      prioridade: formPrioridade,
      id_condominio: formCondoId || null,
      condominio_nome: condoNome,
      periodicidade: formTipo === 'despesa' ? formPeriodicidade : 'mensal',
      dia_lembrete:
        formTipo === 'despesa' && formPeriodicidade === 'mensal'
          ? parseInt(formDiaLembrete, 10)
          : null,
      data_lembrete:
        formTipo === 'despesa' && formPeriodicidade === 'unica' ? formDataLembrete : null,
      recorrencias_vinculadas: formTipo === 'despesa' ? selectedRecs : [],
      categoria: formTipo === 'anotacao' ? formCategoria : 'outro',
      login_usuario: formTipo === 'anotacao' ? formLoginUsuario.trim() || null : null,
      senha_valor:
        formTipo === 'anotacao' && !formRemoverSenha && formSenhaValor.trim()
          ? formSenhaValor.trim()
          : undefined,
      remover_senha: formTipo === 'anotacao' && formRemoverSenha,
      fixado: formTipo === 'anotacao' ? formFixado : false,
    };

    setSavingForm(true);
    try {
      if (editingRecord) {
        const res = await updateLembrete(editingRecord.id, payload, userEmail);
        if (res.error) {
          setFormError(res.error);
          return;
        }
        showToast('Lembrete atualizado com sucesso.');
      } else {
        const res = await createLembrete(payload, userEmail);
        if (res.missingTable) {
          setMissingTable(true);
          setModalOpen(false);
          return;
        }
        if (res.error) {
          setFormError(res.error);
          return;
        }
        showToast(
          formTipo === 'despesa'
            ? 'Lembrete de despesa criado com sucesso.'
            : 'Anotação salva com sucesso.'
        );
      }

      setActiveTab(formTipo);
      setModalOpen(false);
      await loadAll(true);
    } finally {
      setSavingForm(false);
    }
  };

  const handleToggleBaixaManual = async (record: LembreteRecord, currentBaixado: boolean) => {
    setTogglingBaixaId(record.id);
    try {
      const existingBaixa = baixasMap.get(record.id);
      const res = await setLembreteBaixaManual(
        record.id,
        competencia,
        !currentBaixado,
        userEmail,
        undefined,
        existingBaixa
      );
      if (res.error) {
        setErrorMsg(res.error);
        return;
      }
      setBaixasMap((prev) => {
        const next = new Map(prev);
        if (res.data) {
          next.set(record.id, res.data);
        } else {
          next.delete(record.id);
        }
        return next;
      });
      showToast(
        !currentBaixado
          ? `Baixa manual registrada para ${formatCompetenciaLabel(competencia)}.`
          : 'Baixa manual desfeita.'
      );
    } finally {
      setTogglingBaixaId(null);
    }
  };

  const handleTogglePin = async (record: LembreteRecord) => {
    const res = await updateLembrete(record.id, { fixado: !record.fixado }, userEmail);
    if (res.error) {
      setErrorMsg(res.error);
      return;
    }
    setLembretes((prev) =>
      prev.map((item) => (item.id === record.id ? { ...item, fixado: !record.fixado } : item))
    );
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const res = await deleteLembrete(deleteTarget.id);
      if (res.error) {
        setErrorMsg(res.error);
        return;
      }
      setLembretes((prev) => prev.filter((item) => item.id !== deleteTarget.id));
      setDeleteTarget(null);
      showToast('Registro excluído com sucesso.');
    } finally {
      setDeleting(false);
    }
  };

  const handleCopyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleToggleRevealPassword = async (record: LembreteRecord) => {
    if (revealedPasswords[record.id]) {
      setRevealedPasswords((prev) => {
        const next = { ...prev };
        delete next[record.id];
        return next;
      });
      return;
    }

    setLoadingPasswordIds((prev) => ({ ...prev, [record.id]: true }));
    try {
      const res = await revelarSenhaLembrete(record.id);
      if (res.error) {
        setErrorMsg(`Não foi possível revelar a senha: ${res.error}`);
        return;
      }
      if (!res.senha) {
        showToast('Nenhuma senha encontrada para este registro.');
        return;
      }
      setRevealedPasswords((prev) => ({ ...prev, [record.id]: res.senha! }));
    } finally {
      setLoadingPasswordIds((prev) => ({ ...prev, [record.id]: false }));
    }
  };

  const handleCopyPasswordOnDemand = async (record: LembreteRecord) => {
    const existing = revealedPasswords[record.id];
    if (existing) {
      await handleCopyText(`p-${record.id}`, existing);
      return;
    }

    setLoadingPasswordIds((prev) => ({ ...prev, [record.id]: true }));
    try {
      const res = await revelarSenhaLembrete(record.id);
      if (res.error) {
        setErrorMsg(`Não foi possível copiar a senha: ${res.error}`);
        return;
      }
      if (!res.senha) {
        showToast('Nenhuma senha encontrada para este registro.');
        return;
      }
      await handleCopyText(`p-${record.id}`, res.senha);
    } finally {
      setLoadingPasswordIds((prev) => ({ ...prev, [record.id]: false }));
    }
  };

  const filteredModalCondos = useMemo(
    () => filterAndSortCondominios(validCondominios, formCondoQuery),
    [validCondominios, formCondoQuery]
  );

  // Combinar recorrentes carregadas + já selecionadas (caso alguma salva anteriormente não esteja na projeção atual)
  const combinedSelectableRecs = useMemo(() => {
    const map = new Map<string, RecorrenciaVinculadaItem>();
    selectableRecs.forEach((r) => map.set(r.chave, r));
    selectedRecs.forEach((r) => {
      if (!map.has(r.chave)) map.set(r.chave, r);
    });
    const list = Array.from(map.values());
    const q = normalizeSearchText(recSearchQuery).trim();
    if (!q) return list;
    return list.filter((r) =>
      normalizeSearchText(
        `${r.fornecedor} ${r.contaContabil} ${r.descricaoConta} ${r.complemento} ${r.consumoMatricula || ''}`
      ).includes(q)
    );
  }, [selectableRecs, selectedRecs, recSearchQuery]);

  const renderDespesaCard = (entry: { record: LembreteRecord; status: LembreteDespesaStatus }) => {
    const { record, status } = entry;
    const prio = PRIORIDADE_META[record.prioridade || 'baixa'];
    const isExpanded =
      expandedCards[record.id] !== undefined
        ? expandedCards[record.id]
        : status.itens.length <= 4 && !status.concluido;

    const cardSurfaceClass = status.concluido
      ? 'bg-emerald-50/70 border-emerald-400 ring-1 ring-emerald-200/70'
      : prio.borderClass;

    return (
      <div
        key={record.id}
        className={`rounded-xl border p-4 transition-all ${cardSurfaceClass}`}
      >
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex items-center gap-2 flex-wrap">
              {status.concluido ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : status.urgencia === 'atrasado' ? (
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
              ) : (
                <Clock className="w-4 h-4 text-slate-400 shrink-0" />
              )}
              <h3 className="text-sm font-semibold text-slate-900 leading-snug">
                {record.titulo}
              </h3>
            </div>

            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
              <span className="font-medium text-slate-800">
                {record.condominio_nome || `Condomínio #${record.id_condominio}`}
              </span>
              <span aria-hidden="true" className="text-slate-300">·</span>
              <span className="font-mono tabular-nums text-slate-700">
                {record.periodicidade === 'mensal'
                  ? `Lembrete dia ${String(record.dia_lembrete || 1).padStart(2, '0')} (${formatDateBr(status.dataAlvoIso)})`
                  : `Data única ${formatDateBr(status.dataAlvoIso)}`}
              </span>
              <span aria-hidden="true" className="text-slate-300">·</span>
              <span className={status.concluido ? 'text-emerald-700 font-semibold' : prio.textClass}>
                {status.concluido ? 'Tudo OK' : `Prioridade ${prio.label}`}
              </span>
              <span aria-hidden="true" className="text-slate-300">·</span>
              <span
                className={`font-mono tabular-nums font-semibold ${
                  status.concluido ? 'text-emerald-700' : 'text-slate-800'
                }`}
              >
                {status.lancadasCount}/{status.totalVinculadas} lançadas
              </span>
              {status.baixadoManual && !status.autoConcluido && (
                <>
                  <span aria-hidden="true" className="text-slate-300">·</span>
                  <span className="text-emerald-700 font-medium">Baixado manualmente</span>
                </>
              )}
            </div>

            {record.anotacoes && (
              <p className="text-xs text-slate-600 leading-relaxed whitespace-pre-line pt-0.5">
                {record.anotacoes}
              </p>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
            {!status.autoConcluido && (
              <button
                type="button"
                disabled={togglingBaixaId === record.id}
                onClick={() => void handleToggleBaixaManual(record, status.baixadoManual)}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5 disabled:opacity-60 ${
                  status.baixadoManual
                    ? 'bg-white border-emerald-300 text-emerald-800 hover:bg-emerald-50'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-emerald-50 hover:border-emerald-300 hover:text-emerald-800'
                }`}
              >
                {togglingBaixaId === record.id ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : status.baixadoManual ? (
                  <RotateCcw className="w-3.5 h-3.5" />
                ) : (
                  <Check className="w-3.5 h-3.5" />
                )}
                <span>{status.baixadoManual ? 'Desfazer baixa' : 'Dar baixa'}</span>
              </button>
            )}

            {!status.concluido && record.id_condominio && (
              <button
                type="button"
                onClick={() => onOpenCondominioRecorrentes(String(record.id_condominio))}
                className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-white border border-slate-200 text-blue-700 hover:bg-blue-50 hover:border-blue-200 transition-colors cursor-pointer whitespace-nowrap inline-flex items-center gap-1"
                title="Abrir Recorrentes a Lançar deste condomínio"
              >
                <span>Recorrentes</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            )}

            <button
              type="button"
              onClick={() => openEditModal(record)}
              className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100/80 transition-colors cursor-pointer"
              title="Editar lembrete"
              aria-label="Editar lembrete"
            >
              <Edit2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setDeleteTarget(record)}
              className="p-1.5 rounded-lg text-slate-500 hover:text-rose-700 hover:bg-rose-50 transition-colors cursor-pointer"
              title="Excluir lembrete"
              aria-label="Excluir lembrete"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Checklist de Recorrências Vinculadas */}
        {status.itens.length > 0 && (
          <div className="mt-3 pt-2.5 border-t border-slate-200/70">
            <button
              type="button"
              onClick={() =>
                setExpandedCards((prev) => ({ ...prev, [record.id]: !isExpanded }))
              }
              className="flex items-center justify-between w-full text-left text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
            >
              <span>
                Contas vinculadas ({status.lancadasCount} de {status.totalVinculadas} lançadas em{' '}
                {formatCompetenciaLabel(competencia)})
              </span>
              {isExpanded ? (
                <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
              )}
            </button>

            {isExpanded && (
              <div className="mt-2 divide-y divide-slate-200/60">
                {status.itens.map((sub, i) => (
                  <div
                    key={`${sub.item.chave}-${i}`}
                    className="py-1.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {sub.lancada ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      ) : (
                        <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      )}
                      <span
                        className={`font-medium truncate ${
                          sub.lancada ? 'text-emerald-900' : 'text-slate-800'
                        }`}
                      >
                        {sub.item.fornecedor}
                      </span>
                      {sub.item.consumoMatricula && (
                        <>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="font-mono tabular-nums text-slate-600 shrink-0">
                            Insc. {sub.item.consumoMatricula}
                          </span>
                        </>
                      )}
                      {sub.item.complemento && (
                        <>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="text-slate-500 truncate">{sub.item.complemento}</span>
                        </>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0 text-[11px] font-mono tabular-nums pl-5 sm:pl-0">
                      {sub.lancada ? (
                        <span className="text-emerald-700 font-semibold">
                          Lançada
                          {sub.despesaEncontrada
                            ? ` · ${formatDateBr(sub.despesaEncontrada.vencimento)} · ${formatCurrency(sub.despesaEncontrada.valor)}`
                            : ''}
                        </span>
                      ) : (
                        <span className="text-amber-700 font-medium">
                          Pendente
                          {sub.item.diaVencimentoPrevisto
                            ? ` · Venc. habitual dia ${String(sub.item.diaVencimentoPrevisto).padStart(2, '0')}`
                            : ''}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="max-w-6xl mx-auto space-y-5 animate-in fade-in duration-150">
      {/* Cabeçalho */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs p-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
              <Bell className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-xl font-semibold text-slate-900 tracking-tight">Lembretes</h1>
              <p className="text-xs text-slate-500 mt-0.5">
                Controle mensal de despesas recorrentes com baixa automática e anotações compartilhadas da equipe.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Navegador de Competência */}
            <div className="inline-flex items-center rounded-xl border border-slate-200 bg-slate-50 p-0.5">
              <button
                type="button"
                onClick={() => handleShiftMonth(-1)}
                className="p-1.5 rounded-lg text-slate-600 hover:bg-white hover:text-slate-900 transition-colors cursor-pointer"
                title="Mês anterior"
                aria-label="Mês anterior"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="px-3 text-xs font-semibold text-slate-800 whitespace-nowrap tabular-nums">
                {formatCompetenciaLabel(competencia)}
              </span>
              <button
                type="button"
                onClick={() => handleShiftMonth(1)}
                className="p-1.5 rounded-lg text-slate-600 hover:bg-white hover:text-slate-900 transition-colors cursor-pointer"
                title="Próximo mês"
                aria-label="Próximo mês"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => void loadAll(true)}
              disabled={loading || checkingAudit}
              className="px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading || checkingAudit ? 'animate-spin' : ''}`} />
              <span>Atualizar</span>
            </button>

            <button
              type="button"
              onClick={() => openCreateModal()}
              className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Novo Lembrete</span>
            </button>
          </div>
        </div>

        {/* Faixa de Resumo Enxuta */}
        <div className="mt-5 pt-4 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-4 gap-4">
          <div>
            <div className="text-xs text-slate-500">Atenção (atrasados / hoje)</div>
            <div className="text-xl font-bold font-mono tabular-nums text-rose-700 mt-0.5">
              {summaryStats.atencao}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Próximos no mês</div>
            <div className="text-xl font-bold font-mono tabular-nums text-amber-700 mt-0.5">
              {summaryStats.proximos}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Tudo OK no mês</div>
            <div className="text-xl font-bold font-mono tabular-nums text-emerald-700 mt-0.5">
              {summaryStats.ok}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Anotações registradas</div>
            <div className="text-xl font-bold font-mono tabular-nums text-slate-900 mt-0.5">
              {summaryStats.totalAnotacoes}
            </div>
          </div>
        </div>
      </div>

      {/* Aviso de Setup SQL caso tabelas ainda não tenham sido executadas no Supabase */}
      {missingTable && (
        <div className="bg-amber-50 border border-amber-300 rounded-2xl p-5 space-y-2">
          <div className="flex items-start gap-3">
            <Database className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
            <div className="space-y-1.5 text-xs text-amber-950">
              <h2 className="text-sm font-semibold">Tabelas do Supabase ainda não criadas</h2>
              <p className="leading-relaxed">
                Para ativar o módulo de Lembretes, execute o script SQL salvo em{' '}
                <span className="font-mono font-semibold">docs/Supabase_Lembretes_e_Inscricoes.sql</span>{' '}
                no SQL Editor do seu painel Supabase e depois clique em <strong>Tentar novamente</strong>.
              </p>
              <button
                type="button"
                onClick={() => void loadAll()}
                className="mt-1 px-3 py-1.5 rounded-lg bg-amber-900 hover:bg-amber-800 text-white text-xs font-semibold cursor-pointer"
              >
                Tentar novamente
              </button>
            </div>
          </div>
        </div>
      )}

      {errorMsg && !missingTable && (
        <div className="bg-rose-50 border border-rose-200 rounded-xl px-4 py-3 text-xs text-rose-800 flex items-center justify-between gap-3">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="text-rose-600 hover:text-rose-900 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Barra de Abas e Filtros */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs p-4 space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          {/* Seletor de Tipo Principal: Despesas | Anotações */}
          <div className="inline-flex items-center p-1 bg-slate-100 rounded-xl w-fit">
            <button
              type="button"
              onClick={() => setActiveTab('despesa')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5 ${
                activeTab === 'despesa'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Calendar className="w-3.5 h-3.5" />
              <span>Despesas ({summaryStats.totalDespesas})</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('anotacao')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5 ${
                activeTab === 'anotacao'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Anotações ({summaryStats.totalAnotacoes})</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Filtro de Prioridade */}
            <div className="flex items-center gap-1">
              {(
                [
                  { id: 'todas', label: 'Todas' },
                  { id: 'alta', label: 'Alta' },
                  { id: 'media', label: 'Média' },
                  { id: 'baixa', label: 'Baixa' },
                ] as const
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPriorityFilter(p.id)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    priorityFilter === p.id
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="flex flex-col md:flex-row md:items-center gap-2.5">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder={
                activeTab === 'despesa'
                  ? 'Buscar por título, condomínio, fornecedor ou matrícula...'
                  : 'Buscar por título, condomínio, categoria, login ou anotação...'
              }
              className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:bg-white focus:outline-none text-slate-800"
            />
          </div>

          <select
            value={condoFilterId}
            onChange={(e) => setCondoFilterId(e.target.value)}
            className="px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:bg-white focus:outline-none text-slate-700 md:max-w-[260px]"
          >
            <option value="todos">Todos os condomínios</option>
            {activeTab === 'anotacao' && (
              <option value="geral">Geral da Administradora</option>
            )}
            {validCondominios.map((c) => (
              <option key={c.id} value={c.id}>
                {c.nome}
              </option>
            ))}
          </select>

          {activeTab === 'anotacao' && (
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as any)}
              className="px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:bg-white focus:outline-none text-slate-700"
            >
              <option value="todas">Todas as categorias</option>
              {(Object.keys(CATEGORIA_LABELS) as AnotacaoCategoria[]).map((cat) => (
                <option key={cat} value={cat}>
                  {CATEGORIA_LABELS[cat]}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Conteúdo Principal */}
      {loading ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-2">
          <Loader2 className="w-6 h-6 text-blue-600 animate-spin mx-auto" />
          <p className="text-xs text-slate-500">Carregando lembretes e verificando lançamentos do mês...</p>
        </div>
      ) : activeTab === 'despesa' ? (
        filteredDespesas.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-3">
            <Bell className="w-8 h-8 text-slate-300 mx-auto" />
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-slate-900">
                Nenhum lembrete de despesa para os filtros aplicados
              </h3>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Vincule despesas recorrentes de um condomínio a uma data de lembrete para o sistema acompanhar automaticamente o que já foi lançado no mês.
              </p>
            </div>
            <button
              type="button"
              onClick={() => openCreateModal('despesa')}
              className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Criar Lembrete de Despesa</span>
            </button>
          </div>
        ) : (
          <div className="space-y-6">
            {checkingAudit && (
              <div className="text-xs text-slate-500 flex items-center gap-2 px-1">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                <span>Conferindo lançamentos reais da Superlógica em {formatCompetenciaLabel(competencia)}...</span>
              </div>
            )}

            {groupedDespesas.atencao.length > 0 && (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between px-1">
                  <h2 className="text-xs font-semibold text-rose-800">
                    Atenção Imediata — Atrasados e Hoje ({groupedDespesas.atencao.length})
                  </h2>
                </div>
                <div className="space-y-2.5">
                  {groupedDespesas.atencao.map(renderDespesaCard)}
                </div>
              </section>
            )}

            {groupedDespesas.proximos.length > 0 && (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between px-1">
                  <h2 className="text-xs font-semibold text-slate-700">
                    Próximos no Mês ({groupedDespesas.proximos.length})
                  </h2>
                </div>
                <div className="space-y-2.5">
                  {groupedDespesas.proximos.map(renderDespesaCard)}
                </div>
              </section>
            )}

            {groupedDespesas.concluidos.length > 0 && (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between px-1">
                  <h2 className="text-xs font-semibold text-emerald-800">
                    Tudo OK no Mês ({groupedDespesas.concluidos.length})
                  </h2>
                </div>
                <div className="space-y-2.5">
                  {groupedDespesas.concluidos.map(renderDespesaCard)}
                </div>
              </section>
            )}
          </div>
        )
      ) : filteredAnotacoes.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-3">
          <FileText className="w-8 h-8 text-slate-300 mx-auto" />
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-slate-900">
              Nenhuma anotação encontrada
            </h3>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Guarde senhas de portais, inscrições especiais, contatos e procedimentos internos organizados por condomínio para consulta rápida da equipe.
            </p>
          </div>
          <button
            type="button"
            onClick={() => openCreateModal('anotacao')}
            className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Nova Anotação</span>
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {filteredAnotacoes.map((record) => {
            const prio = PRIORIDADE_META[record.prioridade || 'baixa'];
            const revealedPass = revealedPasswords[record.id];
            const isPassVisible = Boolean(revealedPass);
            const isLoadingPass = Boolean(loadingPasswordIds[record.id]);
            const hasSavedPassword = Boolean(record.possui_senha || record.senha_valor);
            const hasCredentials = Boolean(record.login_usuario || hasSavedPassword);

            return (
              <div
                key={record.id}
                className={`rounded-xl border p-4 flex flex-col justify-between gap-3 transition-all ${prio.borderClass}`}
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        {record.fixado && (
                          <Pin className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                        )}
                        <h3 className="text-sm font-semibold text-slate-900 leading-snug">
                          {record.titulo}
                        </h3>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 mt-1">
                        <span className="font-medium text-slate-700">
                          {record.condominio_nome || 'Geral da Administradora'}
                        </span>
                        <span aria-hidden="true" className="text-slate-300">·</span>
                        <span>{CATEGORIA_LABELS[record.categoria] || 'Outro'}</span>
                        <span aria-hidden="true" className="text-slate-300">·</span>
                        <span className={prio.textClass}>Prioridade {prio.label}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleTogglePin(record)}
                        className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                          record.fixado
                            ? 'text-blue-600 bg-blue-50 hover:bg-blue-100'
                            : 'text-slate-400 hover:text-slate-800 hover:bg-slate-100'
                        }`}
                        title={record.fixado ? 'Desafixar do topo' : 'Fixar no topo'}
                        aria-label={record.fixado ? 'Desafixar do topo' : 'Fixar no topo'}
                      >
                        <Pin className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditModal(record)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-slate-800 hover:bg-slate-100 transition-colors cursor-pointer"
                        title="Editar anotação"
                        aria-label="Editar anotação"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(record)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-700 hover:bg-rose-50 transition-colors cursor-pointer"
                        title="Excluir anotação"
                        aria-label="Excluir anotação"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {record.anotacoes && (
                    <p className="text-xs text-slate-600 leading-relaxed whitespace-pre-line">
                      {record.anotacoes}
                    </p>
                  )}

                  {hasCredentials && (
                    <div className="pt-2.5 border-t border-slate-100 space-y-1.5 text-xs">
                      {record.login_usuario && (
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0 flex items-center gap-1.5">
                            <span className="text-slate-400 shrink-0">Usuário:</span>
                            <span className="font-mono text-slate-800 truncate">
                              {record.login_usuario}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleCopyText(`u-${record.id}`, record.login_usuario!)}
                            className="px-2 py-1 rounded-md text-[11px] font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 inline-flex items-center gap-1 cursor-pointer shrink-0"
                          >
                            {copiedKey === `u-${record.id}` ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-600" />
                                <span className="text-emerald-700">Copiado</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                <span>Copiar</span>
                              </>
                            )}
                          </button>
                        </div>
                      )}

                      {hasSavedPassword && (
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0 flex items-center gap-1.5">
                            <KeyRound className="w-3 h-3 text-slate-400 shrink-0" />
                            <span className="text-slate-400 shrink-0">Senha:</span>
                            <span className="font-mono text-slate-800 truncate">
                              {isPassVisible ? revealedPass : '••••••••'}
                            </span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              disabled={isLoadingPass}
                              onClick={() => void handleToggleRevealPassword(record)}
                              className="p-1 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                              title={isPassVisible ? 'Ocultar senha' : 'Revelar senha sob demanda'}
                              aria-label={isPassVisible ? 'Ocultar senha' : 'Revelar senha sob demanda'}
                            >
                              {isLoadingPass ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : isPassVisible ? (
                                <EyeOff className="w-3.5 h-3.5" />
                              ) : (
                                <Eye className="w-3.5 h-3.5" />
                              )}
                            </button>
                            <button
                              type="button"
                              disabled={isLoadingPass}
                              onClick={() => void handleCopyPasswordOnDemand(record)}
                              className="px-2 py-1 rounded-md text-[11px] font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-50 inline-flex items-center gap-1 cursor-pointer"
                            >
                              {copiedKey === `p-${record.id}` ? (
                                <>
                                  <Check className="w-3 h-3 text-emerald-600" />
                                  <span className="text-emerald-700">Copiado</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3 h-3" />
                                  <span>Copiar</span>
                                </>
                              )}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-400">
                  <span className="truncate">
                    {record.atualizado_por_email || record.criado_por_email || 'Equipe'}
                  </span>
                  <span className="font-mono tabular-nums shrink-0">
                    {formatDateBr(record.updated_at?.slice(0, 10))}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Modal Criar / Editar Lembrete */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-2xs flex items-center justify-center p-4"
          onClick={() => !savingForm && setModalOpen(false)}
        >
          <div
            className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-clip"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  {editingRecord ? 'Editar Lembrete' : 'Novo Lembrete'}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Escolha entre acompanhar despesas recorrentes ou registrar uma anotação permanente.
                </p>
              </div>
              <button
                type="button"
                onClick={() => !savingForm && setModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                aria-label="Fechar modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveForm} className="flex-1 overflow-y-auto p-5 space-y-4">
              {/* Seletor de Tipo */}
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700">
                  Selecione o tipo
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setFormTipo('despesa')}
                    className={`py-2.5 px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                      formTipo === 'despesa'
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    <Calendar className="w-4 h-4" />
                    <span>Despesas</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setFormTipo('anotacao')}
                    className={`py-2.5 px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                      formTipo === 'anotacao'
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    <FileText className="w-4 h-4" />
                    <span>Anotações</span>
                  </button>
                </div>
              </div>

              {/* Seletor de Condomínio Pesquisável */}
              <div className="space-y-1.5" ref={condoPickerRef}>
                <label className="block text-xs font-semibold text-slate-700">
                  Condomínio {formTipo === 'despesa' ? '*' : '(opcional)'}
                </label>
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setFormCondoDropdownOpen((v) => !v)}
                    className="w-full px-3 py-2.5 text-left text-xs rounded-xl border border-slate-200 bg-white hover:border-slate-300 flex items-center justify-between gap-2 cursor-pointer"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <Building2 className="w-4 h-4 text-slate-400 shrink-0" />
                      <span className="truncate text-slate-800 font-medium">
                        {formCondoId
                          ? condoNameById.get(formCondoId) || `Condomínio #${formCondoId}`
                          : formTipo === 'despesa'
                          ? 'Selecione o condomínio...'
                          : 'Geral da Administradora (sem condomínio específico)'}
                      </span>
                    </span>
                    <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                  </button>

                  {formCondoDropdownOpen && (
                    <div className="absolute z-30 left-0 right-0 mt-1 bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden">
                      <div className="p-2 border-b border-slate-100">
                        <div className="relative">
                          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2 pointer-events-none" />
                          <input
                            type="text"
                            value={formCondoQuery}
                            onChange={(e) => setFormCondoQuery(e.target.value)}
                            placeholder="Filtrar condomínio por nome ou código..."
                            autoFocus
                            className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                          />
                        </div>
                      </div>
                      <div className="max-h-52 overflow-y-auto divide-y divide-slate-50">
                        {formTipo === 'anotacao' && (
                          <button
                            type="button"
                            onClick={() => {
                              setFormCondoId('');
                              setFormCondoDropdownOpen(false);
                            }}
                            className="w-full text-left px-3 py-2 text-xs hover:bg-slate-50 text-slate-700 font-medium cursor-pointer"
                          >
                            Geral da Administradora
                          </button>
                        )}
                        {filteredModalCondos.map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() => {
                              if (formCondoId !== c.id) {
                                setSelectedRecs([]);
                              }
                              setFormCondoId(c.id);
                              setFormCondoDropdownOpen(false);
                            }}
                            className={`w-full text-left px-3 py-2 text-xs hover:bg-slate-50 flex items-center justify-between gap-2 cursor-pointer ${
                              formCondoId === c.id
                                ? 'bg-blue-50/70 text-blue-900 font-semibold'
                                : 'text-slate-700'
                            }`}
                          >
                            <span className="truncate">{c.nome}</span>
                            {formCondoId === c.id && <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" />}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Bloco Específico: Despesas */}
              {formTipo === 'despesa' && (
                <>
                  {/* Seletor de Despesas Recorrentes do Condomínio */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-xs font-semibold text-slate-700">
                        Despesas recorrentes vinculadas * ({selectedRecs.length} selecionada
                        {selectedRecs.length === 1 ? '' : 's'})
                      </label>
                      {combinedSelectableRecs.length > 0 && (
                        <div className="flex items-center gap-2 text-[11px]">
                          <button
                            type="button"
                            onClick={() => setSelectedRecs(combinedSelectableRecs)}
                            className="text-blue-600 hover:underline font-medium cursor-pointer"
                          >
                            Selecionar visíveis
                          </button>
                          {selectedRecs.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setSelectedRecs([])}
                              className="text-slate-500 hover:underline font-medium cursor-pointer"
                            >
                              Limpar
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {!formCondoId ? (
                      <div className="p-4 rounded-xl border border-dashed border-slate-200 bg-slate-50 text-xs text-slate-500 text-center">
                        Selecione um condomínio acima para carregar a base de despesas recorrentes da Superlógica.
                      </div>
                    ) : loadingSelectableRecs ? (
                      <div className="p-5 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-center gap-2 text-xs text-slate-500">
                        <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
                        <span>Buscando despesas recorrentes do condomínio na Superlógica...</span>
                      </div>
                    ) : (
                      <div className="rounded-xl border border-slate-200 overflow-hidden">
                        <div className="p-2 border-b border-slate-100 bg-slate-50">
                          <div className="relative">
                            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2 pointer-events-none" />
                            <input
                              type="text"
                              value={recSearchQuery}
                              onChange={(e) => setRecSearchQuery(e.target.value)}
                              placeholder="Filtrar fornecedor (ex: CAESB, Neoenergia), conta ou matrícula..."
                              className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                            />
                          </div>
                        </div>

                        {combinedSelectableRecs.length === 0 ? (
                          <div className="p-4 text-xs text-slate-500 text-center">
                            Nenhuma despesa recorrente encontrada para este filtro neste condomínio.
                          </div>
                        ) : (
                          <div className="max-h-48 overflow-y-auto divide-y divide-slate-100">
                            {combinedSelectableRecs.map((rec) => {
                              const checked = selectedRecs.some((s) => s.chave === rec.chave);
                              return (
                                <label
                                  key={rec.chave}
                                  className={`px-3 py-2 flex items-start gap-2.5 cursor-pointer transition-colors ${
                                    checked ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => handleToggleRecSelection(rec)}
                                    className="mt-0.5 w-4 h-4 rounded text-blue-600 border-slate-300 focus:ring-blue-500 cursor-pointer shrink-0"
                                  />
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center justify-between gap-2 text-xs">
                                      <span className="font-semibold text-slate-800 truncate">
                                        {rec.fornecedor}
                                      </span>
                                      {rec.ultimoValor ? (
                                        <span className="font-mono tabular-nums text-slate-600 shrink-0">
                                          {formatCurrency(rec.ultimoValor)}
                                        </span>
                                      ) : null}
                                    </div>
                                    <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-slate-500 mt-0.5">
                                      <span>{rec.contaContabil}</span>
                                      {rec.consumoMatricula && (
                                        <>
                                          <span aria-hidden="true">·</span>
                                          <span className="font-mono text-slate-700">
                                            Insc. {rec.consumoMatricula}
                                          </span>
                                        </>
                                      )}
                                      {rec.diaVencimentoPrevisto && (
                                        <>
                                          <span aria-hidden="true">·</span>
                                          <span className="font-mono tabular-nums">
                                            Venc. dia {String(rec.diaVencimentoPrevisto).padStart(2, '0')}
                                          </span>
                                        </>
                                      )}
                                      {rec.complemento && (
                                        <>
                                          <span aria-hidden="true">·</span>
                                          <span className="truncate">{rec.complemento}</span>
                                        </>
                                      )}
                                    </div>
                                  </div>
                                </label>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Periodicidade e Data do Lembrete */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label className="block text-xs font-semibold text-slate-700">
                        Repetição do lembrete
                      </label>
                      <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-xl">
                        <button
                          type="button"
                          onClick={() => setFormPeriodicidade('mensal')}
                          className={`py-1.5 px-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                            formPeriodicidade === 'mensal'
                              ? 'bg-white text-slate-900 shadow-2xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          Mensal
                        </button>
                        <button
                          type="button"
                          onClick={() => setFormPeriodicidade('unica')}
                          className={`py-1.5 px-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                            formPeriodicidade === 'unica'
                              ? 'bg-white text-slate-900 shadow-2xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          Data única
                        </button>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="block text-xs font-semibold text-slate-700">
                        {formPeriodicidade === 'mensal'
                          ? 'Dia do lembrete (todo mês) *'
                          : 'Data do lembrete *'}
                      </label>
                      {formPeriodicidade === 'mensal' ? (
                        <input
                          type="number"
                          min={1}
                          max={31}
                          value={formDiaLembrete}
                          onChange={(e) => setFormDiaLembrete(e.target.value)}
                          className="w-full px-3 py-2 text-xs font-mono tabular-nums border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800"
                        />
                      ) : (
                        <input
                          type="date"
                          value={formDataLembrete}
                          onChange={(e) => setFormDataLembrete(e.target.value)}
                          className="w-full px-3 py-2 text-xs font-mono tabular-nums border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800"
                        />
                      )}
                    </div>
                  </div>
                </>
              )}

              {/* Bloco Específico: Anotações */}
              {formTipo === 'anotacao' && (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label className="block text-xs font-semibold text-slate-700">Categoria</label>
                      <select
                        value={formCategoria}
                        onChange={(e) => setFormCategoria(e.target.value as AnotacaoCategoria)}
                        className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800"
                      >
                        {(Object.keys(CATEGORIA_LABELS) as AnotacaoCategoria[]).map((cat) => (
                          <option key={cat} value={cat}>
                            {CATEGORIA_LABELS[cat]}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="flex items-end pb-1">
                      <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={formFixado}
                          onChange={(e) => setFormFixado(e.target.checked)}
                          className="w-4 h-4 rounded text-blue-600 border-slate-300 focus:ring-blue-500 cursor-pointer"
                        />
                        <span>Fixar anotação no topo</span>
                      </label>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label className="block text-xs font-semibold text-slate-700">
                        Login / Usuário (opcional)
                      </label>
                      <input
                        type="text"
                        value={formLoginUsuario}
                        onChange={(e) => setFormLoginUsuario(e.target.value)}
                        placeholder="Ex: e-mail, CNPJ ou código de acesso"
                        className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="block text-xs font-semibold text-slate-700">
                        Senha (protegida no cofre Supabase)
                      </label>
                      <div className="relative">
                        <input
                          type={showFormSenha ? 'text' : 'password'}
                          value={formSenhaValor}
                          disabled={formRemoverSenha}
                          onChange={(e) => {
                            setFormSenhaValor(e.target.value);
                            if (formRemoverSenha) setFormRemoverSenha(false);
                          }}
                          placeholder={
                            editingRecord && (editingRecord.possui_senha || editingRecord.senha_valor)
                              ? formRemoverSenha
                                ? 'Senha será removida ao salvar'
                                : 'Deixe em branco para manter a senha salva'
                              : '••••••••'
                          }
                          autoComplete="new-password"
                          className="w-full pl-3 pr-9 py-2 text-xs font-mono border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800 disabled:bg-slate-50 disabled:text-slate-400"
                        />
                        <button
                          type="button"
                          onClick={() => setShowFormSenha((v) => !v)}
                          className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-700 cursor-pointer"
                          aria-label={showFormSenha ? 'Ocultar senha' : 'Mostrar senha'}
                        >
                          {showFormSenha ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                      {editingRecord && (editingRecord.possui_senha || editingRecord.senha_valor) && (
                        <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer select-none pt-0.5">
                          <input
                            type="checkbox"
                            checked={formRemoverSenha}
                            onChange={(e) => {
                              setFormRemoverSenha(e.target.checked);
                              if (e.target.checked) setFormSenhaValor('');
                            }}
                            className="w-3.5 h-3.5 rounded text-red-600 border-slate-300 focus:ring-red-500 cursor-pointer"
                          />
                          <span>Remover senha salva deste cartão</span>
                        </label>
                      )}
                    </div>
                  </div>
                </>
              )}

              {/* Título */}
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700">Título *</label>
                <input
                  type="text"
                  value={formTitulo}
                  onChange={(e) => setFormTitulo(e.target.value)}
                  placeholder={
                    formTipo === 'despesa'
                      ? 'Ex: 3 contas CAESB — vencem até dia 18'
                      : 'Ex: Acesso Portal Neoenergia / Inscrição Extra'
                  }
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800"
                />
              </div>

              {/* Prioridade nas bordas */}
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700">
                  Prioridade (cor da borda)
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {(['baixa', 'media', 'alta'] as LembretePrioridade[]).map((p) => {
                    const meta = PRIORIDADE_META[p];
                    const selected = formPrioridade === p;
                    return (
                      <button
                        key={p}
                        type="button"
                        onClick={() => setFormPrioridade(p)}
                        className={`py-2 px-3 rounded-xl border text-xs font-semibold transition-all cursor-pointer text-center ${
                          p === 'baixa'
                            ? selected
                              ? 'border-slate-500 bg-slate-50 text-slate-900 ring-1 ring-slate-300'
                              : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                            : p === 'media'
                            ? selected
                              ? 'border-amber-400 bg-amber-50/70 text-amber-900 ring-1 ring-amber-300'
                              : 'border-amber-300 bg-white text-amber-800 hover:bg-amber-50/40'
                            : selected
                            ? 'border-rose-500 bg-rose-50/70 text-rose-900 ring-1 ring-rose-300'
                            : 'border-rose-300 bg-white text-rose-800 hover:bg-rose-50/40'
                        }`}
                      >
                        <div>{meta.label}</div>
                        <div className="text-[10px] font-normal opacity-75">{meta.dotLabel}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Anotações */}
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700">Anotações</label>
                <textarea
                  rows={3}
                  value={formAnotacoes}
                  onChange={(e) => setFormAnotacoes(e.target.value)}
                  placeholder="Detalhes, orientações para a equipe, contatos ou observações..."
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800 resize-y"
                />
              </div>

              {formError && (
                <div className="px-3 py-2 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800">
                  {formError}
                </div>
              )}

              <div className="pt-2 border-t border-slate-100 flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={savingForm}
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingForm}
                  className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  {savingForm && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{editingRecord ? 'Salvar Alterações' : 'Salvar Lembrete'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal de Confirmação de Exclusão */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-2xs flex items-center justify-center p-4"
          onClick={() => !deleting && setDeleteTarget(null)}
        >
          <div
            className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-md p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1.5">
              <h3 className="text-sm font-semibold text-slate-900">Excluir registro</h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Tem certeza que deseja excluir{' '}
                <strong className="text-slate-900">{deleteTarget.titulo}</strong>? Esta ação remove o registro para toda a equipe.
              </p>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="px-3.5 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
                className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                {deleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Excluir</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast de Feedback */}
      {toastMsg && (
        <div className="fixed bottom-6 right-6 z-50 animate-in slide-in-from-bottom-4 fade-in duration-200">
          <div className="bg-white border border-emerald-200 shadow-xl rounded-xl px-4 py-3 flex items-center gap-2.5 text-xs font-medium text-emerald-950">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{toastMsg}</span>
          </div>
        </div>
      )}
    </div>
  );
};
