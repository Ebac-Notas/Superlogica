import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Zap,
  Droplets,
  Search,
  RefreshCw,
  Plus,
  Copy,
  Check,
  Edit2,
  Trash2,
  X,
  Download,
  Building2,
  Loader2,
  Database,
  ChevronDown,
  CheckCircle2,
} from 'lucide-react';
import { CondominioItem, ContaAnalitica } from '../types';
import { filterAndSortCondominios, normalizeSearchText } from '../lib/stringUtils';
import {
  ConcessionariaTipo,
  InscricaoConsumoMergedItem,
  InscricaoConsumoSupabaseRecord,
  SuperlogicaInscricaoDetected,
  deleteInscricaoSupabase,
  exportInscricoesToExcel,
  fetchInscricoesFromSuperlogica,
  fetchInscricoesSupabase,
  mergeInscricoes,
  updateInscricaoByIdSupabase,
  upsertInscricaoSupabase,
} from '../lib/inscricoesConsumoService';

interface InscricoesConsumoViewProps {
  sessionToken: string;
  userEmail: string;
  condominios: CondominioItem[];
  contas: ContaAnalitica[];
  selectedCondominioId: string;
}

const formatCurrency = (val?: number) => {
  if (val === undefined || val === null || isNaN(val)) return '—';
  return val.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
};

export const InscricoesConsumoView: React.FC<InscricoesConsumoViewProps> = ({
  sessionToken,
  userEmail,
  condominios,
  contas,
  selectedCondominioId,
}) => {
  const validCondominios = useMemo(
    () => (condominios || []).filter((c) => c && c.id && String(c.id) !== '-1'),
    [condominios]
  );

  const [savedRecords, setSavedRecords] = useState<InscricaoConsumoSupabaseRecord[]>([]);
  const [detectedRecords, setDetectedRecords] = useState<SuperlogicaInscricaoDetected[]>([]);
  const [loadingSupabase, setLoadingSupabase] = useState<boolean>(true);
  const [syncingSuperlogica, setSyncingSuperlogica] = useState<boolean>(false);
  const [syncProgress, setSyncProgress] = useState<{ done: number; total: number }>({
    done: 0,
    total: 0,
  });
  const [missingTable, setMissingTable] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Filtros — padrão: condomínio específico selecionado (para economizar requisições à Superlógica)
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [concessionariaFilter, setConcessionariaFilter] = useState<'todas' | ConcessionariaTipo>('todas');
  const [condoFilterId, setCondoFilterId] = useState<string>(() =>
    selectedCondominioId && selectedCondominioId !== '-1' ? String(selectedCondominioId) : ''
  );
  const [showInactive, setShowInactive] = useState<boolean>(false);
  const syncedCondoIdsRef = useRef<Set<string>>(new Set());

  // Cópia rápida
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Modal Criar / Editar
  const [modalOpen, setModalOpen] = useState<boolean>(false);
  const [editingItem, setEditingItem] = useState<InscricaoConsumoMergedItem | null>(null);
  const [formCondoId, setFormCondoId] = useState<string>('');
  const [formCondoQuery, setFormCondoQuery] = useState<string>('');
  const [formCondoOpen, setFormCondoOpen] = useState<boolean>(false);
  const condoPickerRef = useRef<HTMLDivElement>(null);

  const [formConcessionaria, setFormConcessionaria] = useState<ConcessionariaTipo>('neoenergia');
  const [formInscricao, setFormInscricao] = useState<string>('');
  const [formCodigoInstalacao, setFormCodigoInstalacao] = useState<string>('');
  const [formRotulo, setFormRotulo] = useState<string>('');
  const [formDiaVencimento, setFormDiaVencimento] = useState<string>('');
  const [formObservacoes, setFormObservacoes] = useState<string>('');
  const [formAtivo, setFormAtivo] = useState<boolean>(true);
  const [savingForm, setSavingForm] = useState<boolean>(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Modal Excluir
  const [deleteTarget, setDeleteTarget] = useState<InscricaoConsumoMergedItem | null>(null);
  const [deleting, setDeleting] = useState<boolean>(false);

  const condoMap = useMemo(() => {
    const m = new Map<string, CondominioItem>();
    validCondominios.forEach((c) => m.set(String(c.id), c));
    return m;
  }, [validCondominios]);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setTimeout(() => {
      setToastMsg((prev) => (prev === msg ? null : prev));
    }, 3000);
  }, []);

  const loadSupabaseData = useCallback(async () => {
    setLoadingSupabase(true);
    const res = await fetchInscricoesSupabase();
    if (res.missingTable) {
      setMissingTable(true);
      setSavedRecords([]);
    } else {
      setMissingTable(false);
      if (res.error) setErrorMsg(res.error);
      setSavedRecords(res.data || []);
    }
    setLoadingSupabase(false);
  }, []);

  const syncFromSuperlogica = useCallback(
    async (targetCondo?: string) => {
      if (!sessionToken || validCondominios.length === 0) return;
      const isAll = !targetCondo || targetCondo === 'todos';
      setSyncingSuperlogica(true);
      setSyncProgress({ done: 0, total: isAll ? validCondominios.length : 1 });
      try {
        const detected = await fetchInscricoesFromSuperlogica(
          sessionToken,
          validCondominios,
          contas,
          isAll ? undefined : targetCondo,
          (done, total) => setSyncProgress({ done, total })
        );
        if (!isAll && targetCondo) {
          syncedCondoIdsRef.current.add(String(targetCondo));
          setDetectedRecords((prev) => [
            ...prev.filter((d) => String(d.idCondominio) !== String(targetCondo)),
            ...detected,
          ]);
        } else {
          validCondominios.forEach((c) => syncedCondoIdsRef.current.add(String(c.id)));
          setDetectedRecords(detected);
        }
      } catch (err: any) {
        setErrorMsg(err?.message || 'Erro ao consultar inscrições na Superlógica.');
      } finally {
        setSyncingSuperlogica(false);
      }
    },
    [sessionToken, validCondominios, contas]
  );

  const handleFetchAllCondominios = async () => {
    setCondoFilterId('todos');
    await syncFromSuperlogica('todos');
  };

  // Carga inicial dos dados salvos no Supabase
  useEffect(() => {
    void loadSupabaseData();
  }, [loadSupabaseData]);

  // Sincronizar o filtro local apenas quando o condomínio global mudar ou na carga inicial
  const prevGlobalCondoRef = useRef<string>(selectedCondominioId);
  useEffect(() => {
    if (selectedCondominioId !== prevGlobalCondoRef.current) {
      prevGlobalCondoRef.current = selectedCondominioId;
      if (selectedCondominioId && selectedCondominioId !== '-1') {
        setCondoFilterId(String(selectedCondominioId));
      }
      return;
    }
    if (!condoFilterId && validCondominios.length > 0) {
      const initialId =
        selectedCondominioId && selectedCondominioId !== '-1'
          ? String(selectedCondominioId)
          : String(validCondominios[0].id);
      setCondoFilterId(initialId);
    }
  }, [selectedCondominioId, validCondominios, condoFilterId]);

  // Consulta automática na Superlógica APENAS para o condomínio específico selecionado
  useEffect(() => {
    if (
      !sessionToken ||
      !condoFilterId ||
      condoFilterId === 'todos' ||
      validCondominios.length === 0
    ) {
      return;
    }
    if (syncedCondoIdsRef.current.has(String(condoFilterId))) {
      return;
    }
    void syncFromSuperlogica(condoFilterId);
  }, [sessionToken, condoFilterId, validCondominios.length, syncFromSuperlogica]);

  useEffect(() => {
    if (!formCondoOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (condoPickerRef.current && !condoPickerRef.current.contains(e.target as Node)) {
        setFormCondoOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [formCondoOpen]);

  const mergedItems = useMemo(
    () => mergeInscricoes(detectedRecords, savedRecords, validCondominios),
    [detectedRecords, savedRecords, validCondominios]
  );

  const filteredItems = useMemo(() => {
    const q = normalizeSearchText(searchTerm).trim();
    return mergedItems.filter((item) => {
      if (!showInactive && !item.ativo) return false;
      if (concessionariaFilter !== 'todas' && item.concessionaria !== concessionariaFilter) {
        return false;
      }
      if (condoFilterId !== 'todos' && String(item.idCondominio) !== condoFilterId) {
        return false;
      }
      if (q) {
        const hay = normalizeSearchText(
          `${item.condominioCodigo || ''} ${item.condominioNome} ${item.concessionaria} ${item.inscricao} ${item.codigoInstalacao || ''} ${item.rotulo || ''} ${item.observacoes || ''} ${item.complementoDetectado || ''}`
        );
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [mergedItems, showInactive, concessionariaFilter, condoFilterId, searchTerm]);

  const groupedByCondo = useMemo(() => {
    const groups = new Map<
      string,
      {
        idCondominio: string;
        condominioCodigo?: string;
        condominioNome: string;
        items: InscricaoConsumoMergedItem[];
      }
    >();

    filteredItems.forEach((item) => {
      const existing = groups.get(item.idCondominio);
      if (existing) {
        existing.items.push(item);
      } else {
        groups.set(item.idCondominio, {
          idCondominio: item.idCondominio,
          condominioCodigo: item.condominioCodigo,
          condominioNome: item.condominioNome,
          items: [item],
        });
      }
    });

    return Array.from(groups.values()).sort((a, b) =>
      a.condominioNome.localeCompare(b.condominioNome, 'pt-BR')
    );
  }, [filteredItems]);

  const stats = useMemo(() => {
    const scopedActive = mergedItems.filter((i) => {
      if (!i.ativo) return false;
      if (condoFilterId && condoFilterId !== 'todos') {
        return String(i.idCondominio) === String(condoFilterId);
      }
      return true;
    });
    const neo = scopedActive.filter((i) => i.concessionaria === 'neoenergia').length;
    const caesb = scopedActive.filter((i) => i.concessionaria === 'caesb').length;
    const condosCount = new Set(scopedActive.map((i) => i.idCondominio)).size;
    return {
      total: scopedActive.length,
      neo,
      caesb,
      condosCount,
    };
  }, [mergedItems, condoFilterId]);

  const handleCopy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const openCreateModal = (prefillCondoId?: string) => {
    setEditingItem(null);
    const defaultCondo =
      prefillCondoId ||
      (condoFilterId !== 'todos'
        ? condoFilterId
        : selectedCondominioId && selectedCondominioId !== '-1'
        ? selectedCondominioId
        : '');
    setFormCondoId(defaultCondo);
    setFormCondoQuery('');
    setFormCondoOpen(false);
    setFormConcessionaria('neoenergia');
    setFormInscricao('');
    setFormCodigoInstalacao('');
    setFormRotulo('');
    setFormDiaVencimento('');
    setFormObservacoes('');
    setFormAtivo(true);
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (item: InscricaoConsumoMergedItem) => {
    setEditingItem(item);
    setFormCondoId(item.idCondominio);
    setFormCondoQuery('');
    setFormCondoOpen(false);
    setFormConcessionaria(item.concessionaria);
    setFormInscricao(item.inscricao);
    setFormCodigoInstalacao(item.codigoInstalacao || '');
    setFormRotulo(item.rotulo || '');
    setFormDiaVencimento(item.diaVencimento ? String(item.diaVencimento) : '');
    setFormObservacoes(item.observacoes || '');
    setFormAtivo(item.ativo);
    setFormError(null);
    setModalOpen(true);
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!formCondoId) {
      setFormError('Selecione o condomínio.');
      return;
    }
    if (!formInscricao.trim()) {
      setFormError('Informe o número da inscrição / matrícula.');
      return;
    }

    let diaNum: number | null = null;
    if (formDiaVencimento.trim()) {
      const parsed = parseInt(formDiaVencimento, 10);
      if (isNaN(parsed) || parsed < 1 || parsed > 31) {
        setFormError('Dia de vencimento deve estar entre 1 e 31.');
        return;
      }
      diaNum = parsed;
    }

    const condoObj = condoMap.get(formCondoId);
    const condoNome = condoObj?.nome || editingItem?.condominioNome || `Condomínio #${formCondoId}`;

    const origem: 'manual' | 'superlogica_enriquecida' =
      editingItem && editingItem.origem !== 'manual' ? 'superlogica_enriquecida' : 'manual';

    const payload = {
      idCondominio: formCondoId,
      condominioNome: condoNome,
      concessionaria: formConcessionaria,
      inscricao: formInscricao.trim(),
      codigoInstalacao: formCodigoInstalacao.trim() || null,
      rotulo: formRotulo.trim() || null,
      diaVencimento: diaNum,
      observacoes: formObservacoes.trim() || null,
      ativo: formAtivo,
      origem,
    };

    setSavingForm(true);
    try {
      const res = editingItem?.supabaseId
        ? await updateInscricaoByIdSupabase(editingItem.supabaseId, payload, userEmail)
        : await upsertInscricaoSupabase(payload, userEmail);

      if ('missingTable' in res && res.missingTable) {
        setMissingTable(true);
        setModalOpen(false);
        return;
      }
      if (res.error) {
        setFormError(res.error);
        return;
      }

      setModalOpen(false);
      await loadSupabaseData();
      showToast(
        editingItem
          ? 'Inscrição atualizada e salva no Supabase.'
          : 'Nova inscrição cadastrada com sucesso.'
      );
    } finally {
      setSavingForm(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget?.supabaseId) return;
    setDeleting(true);
    try {
      const res = await deleteInscricaoSupabase(deleteTarget.supabaseId);
      if (res.error) {
        setErrorMsg(res.error);
        return;
      }
      setDeleteTarget(null);
      await loadSupabaseData();
      showToast('Registro salvo removido do Supabase.');
    } finally {
      setDeleting(false);
    }
  };

  const filteredModalCondos = useMemo(
    () => filterAndSortCondominios(validCondominios, formCondoQuery),
    [validCondominios, formCondoQuery]
  );

  return (
    <div className="max-w-6xl mx-auto space-y-5 animate-in fade-in duration-150">
      {/* Cabeçalho */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs p-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
              <Zap className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-xl font-semibold text-slate-900 tracking-tight">
                Inscrições Neoenergia & CAESB
              </h1>
              <p className="text-xs text-slate-500 mt-0.5">
                Consulta organizada das matrículas de energia e água de cada condomínio, mesclando Superlógica e complementos do Supabase.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {condoFilterId && condoFilterId !== 'todos' && (
              <button
                type="button"
                onClick={() => void syncFromSuperlogica(condoFilterId)}
                disabled={syncingSuperlogica}
                className="px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-60"
                title="Atualizar inscrições do condomínio selecionado na Superlógica"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingSuperlogica ? 'animate-spin' : ''}`} />
                <span>Atualizar Condomínio</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleFetchAllCondominios()}
              disabled={syncingSuperlogica}
              className="px-3 py-2 rounded-xl border border-blue-200 bg-blue-50/70 hover:bg-blue-100/70 text-xs font-semibold text-blue-800 inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-60"
              title="Consultar as inscrições de todos os condomínios na Superlógica"
            >
              <Building2 className="w-3.5 h-3.5" />
              <span>Buscar Todos os Condomínios</span>
            </button>

            <button
              type="button"
              disabled={filteredItems.length === 0}
              onClick={() => exportInscricoesToExcel(filteredItems)}
              className="px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exportar Excel</span>
            </button>

            <button
              type="button"
              onClick={() => openCreateModal()}
              className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Nova Inscrição</span>
            </button>
          </div>
        </div>

        {/* Resumo Numérico Tabular */}
        <div className="mt-5 pt-4 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-4 gap-4">
          <div>
            <div className="text-xs text-slate-500">Total de inscrições ativas</div>
            <div className="text-xl font-bold font-mono tabular-nums text-slate-900 mt-0.5">
              {stats.total}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Neoenergia (Energia)</div>
            <div className="text-xl font-bold font-mono tabular-nums text-amber-700 mt-0.5">
              {stats.neo}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">CAESB (Água)</div>
            <div className="text-xl font-bold font-mono tabular-nums text-sky-700 mt-0.5">
              {stats.caesb}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Condomínios mapeados</div>
            <div className="text-xl font-bold font-mono tabular-nums text-slate-900 mt-0.5">
              {stats.condosCount}
            </div>
          </div>
        </div>
      </div>

      {/* Progresso da Sincronização com Superlógica */}
      {syncingSuperlogica && (
        <div className="bg-blue-50 border border-blue-200 rounded-xl p-3.5 space-y-2">
          <div className="flex items-center justify-between text-xs text-blue-900">
            <span className="inline-flex items-center gap-2 font-semibold">
              <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
              Consultando matrículas Neoenergia e CAESB na Superlógica ({syncProgress.done} de{' '}
              {syncProgress.total} condomínios)...
            </span>
            <span className="font-mono tabular-nums font-bold">
              {Math.round((syncProgress.done / Math.max(1, syncProgress.total)) * 100)}%
            </span>
          </div>
          <div className="h-1.5 bg-blue-100 rounded-full overflow-hidden">
            <div
              className="h-full bg-blue-600 transition-all duration-200"
              style={{
                width: `${Math.round((syncProgress.done / Math.max(1, syncProgress.total)) * 100)}%`,
              }}
            />
          </div>
        </div>
      )}

      {/* Aviso de tabela Supabase pendente */}
      {missingTable && (
        <div className="bg-amber-50 border border-amber-300 rounded-2xl p-4 flex items-start gap-3 text-xs text-amber-950">
          <Database className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-semibold">
              Tabela de edições extras no Supabase ainda não criada (consulta automática da Superlógica continua ativa).
            </p>
            <p>
              Execute <span className="font-mono font-semibold">docs/Supabase_Lembretes_e_Inscricoes.sql</span> no SQL Editor do Supabase para salvar rótulos, observações e inscrições manuais.
            </p>
          </div>
        </div>
      )}

      {errorMsg && (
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

      {/* Barra de Filtros */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs p-4 space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="inline-flex items-center p-1 bg-slate-100 rounded-xl w-fit">
            {(
              [
                { id: 'todas', label: `Todas (${stats.total})` },
                { id: 'neoenergia', label: `Neoenergia (${stats.neo})` },
                { id: 'caesb', label: `CAESB (${stats.caesb})` },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setConcessionariaFilter(opt.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  concessionariaFilter === opt.id
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={showInactive}
              onChange={(e) => setShowInactive(e.target.checked)}
              className="w-3.5 h-3.5 rounded text-blue-600 border-slate-300 focus:ring-blue-500 cursor-pointer"
            />
            <span>Mostrar inativas</span>
          </label>
        </div>

        <div className="flex flex-col md:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Buscar por condomínio, número de inscrição/matrícula, instalação, rótulo ou observação..."
              className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:bg-white focus:outline-none text-slate-800"
            />
          </div>

          <select
            value={condoFilterId}
            onChange={(e) => setCondoFilterId(e.target.value)}
            className="px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:bg-white focus:outline-none text-slate-700 md:max-w-[280px]"
          >
            <option value="todos">Todos os condomínios</option>
            {validCondominios.map((c) => (
              <option key={c.id} value={c.id}>
                {c.nome}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Diretório Agrupado por Condomínio */}
      {loadingSupabase && detectedRecords.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-2">
          <Loader2 className="w-6 h-6 text-blue-600 animate-spin mx-auto" />
          <p className="text-xs text-slate-500">Carregando inscrições de consumo...</p>
        </div>
      ) : groupedByCondo.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-3">
          <Building2 className="w-8 h-8 text-slate-300 mx-auto" />
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-slate-900">
              Nenhuma inscrição encontrada para os filtros aplicados
            </h3>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Selecione outro condomínio, clique em <strong>Buscar Todos os Condomínios</strong> ou cadastre uma nova inscrição manualmente.
            </p>
          </div>
          <button
            type="button"
            onClick={() => openCreateModal()}
            className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Cadastrar Inscrição</span>
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {groupedByCondo.map((group) => {
            const neoCount = group.items.filter((i) => i.concessionaria === 'neoenergia').length;
            const caesbCount = group.items.filter((i) => i.concessionaria === 'caesb').length;

            return (
              <div
                key={group.idCondominio}
                className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden"
              >
                {/* Cabeçalho do Condomínio */}
                <div className="px-4 py-3 bg-slate-50/70 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    {group.condominioCodigo &&
                      !group.condominioNome.trim().startsWith(group.condominioCodigo) && (
                        <span className="text-xs font-mono tabular-nums font-semibold text-slate-500 shrink-0">
                          {group.condominioCodigo}
                        </span>
                      )}
                    <h2 className="text-sm font-semibold text-slate-900 truncate">
                      {group.condominioNome}
                    </h2>
                  </div>

                  <div className="flex items-center gap-3 text-xs text-slate-600 shrink-0">
                    <span className="font-mono tabular-nums">
                      Neoenergia: <strong className="text-amber-700">{neoCount}</strong>
                    </span>
                    <span aria-hidden="true" className="text-slate-300">·</span>
                    <span className="font-mono tabular-nums">
                      CAESB: <strong className="text-sky-700">{caesbCount}</strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => openCreateModal(group.idCondominio)}
                      className="ml-1 text-blue-600 hover:text-blue-800 font-semibold inline-flex items-center gap-1 cursor-pointer"
                      title="Adicionar inscrição para este condomínio"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Adicionar</span>
                    </button>
                  </div>
                </div>

                {/* Tabela de Inscrições do Condomínio */}
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-100 text-[11px] font-semibold text-slate-500">
                        <th className="py-2.5 px-4">Concessionária</th>
                        <th className="py-2.5 px-4">Inscrição / Matrícula</th>
                        <th className="py-2.5 px-4">Rótulo / Observações</th>
                        <th className="py-2.5 px-4 text-right">Venc. Habitual</th>
                        <th className="py-2.5 px-4 text-right">Último Valor</th>
                        <th className="py-2.5 px-4 text-right">Ações</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {group.items.map((item) => {
                        const isNeo = item.concessionaria === 'neoenergia';
                        return (
                          <tr
                            key={item.key}
                            className={`transition-colors hover:bg-slate-50/70 ${
                              !item.ativo ? 'opacity-55' : ''
                            }`}
                          >
                            <td className="py-3 px-4 whitespace-nowrap">
                              <div className="flex items-center gap-2">
                                {isNeo ? (
                                  <Zap className="w-4 h-4 text-amber-600 shrink-0" />
                                ) : (
                                  <Droplets className="w-4 h-4 text-sky-600 shrink-0" />
                                )}
                                <div>
                                  <div
                                    className={`font-semibold ${
                                      isNeo ? 'text-amber-900' : 'text-sky-900'
                                    }`}
                                  >
                                    {isNeo ? 'Neoenergia' : 'CAESB'}
                                  </div>
                                  <div className="text-[11px] text-slate-400">
                                    {item.origem === 'manual'
                                      ? 'Manual'
                                      : item.origem === 'superlogica_enriquecida'
                                      ? 'Superlógica · Editado'
                                      : 'Superlógica'}
                                    {!item.ativo ? ' · Inativa' : ''}
                                  </div>
                                </div>
                              </div>
                            </td>

                            <td className="py-3 px-4 whitespace-nowrap">
                              <div className="flex items-center gap-1.5">
                                <span className="font-mono font-bold text-slate-900 tabular-nums text-[13px]">
                                  {item.inscricao}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => void handleCopy(`i-${item.key}`, item.inscricao)}
                                  className="p-1 rounded-md text-slate-400 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
                                  title="Copiar inscrição"
                                  aria-label="Copiar inscrição"
                                >
                                  {copiedKey === `i-${item.key}` ? (
                                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                                  ) : (
                                    <Copy className="w-3.5 h-3.5" />
                                  )}
                                </button>
                              </div>
                              {item.codigoInstalacao && item.codigoInstalacao !== item.inscricao && (
                                <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                                  Inst.: {item.codigoInstalacao}
                                </div>
                              )}
                            </td>

                            <td className="py-3 px-4 min-w-[200px]">
                              <div className="font-medium text-slate-800">
                                {item.rotulo || item.complementoDetectado || '—'}
                              </div>
                              {item.observacoes && (
                                <div className="text-[11px] text-slate-500 mt-0.5 whitespace-pre-line">
                                  {item.observacoes}
                                </div>
                              )}
                            </td>

                            <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                              {item.diaVencimento
                                ? `Dia ${String(item.diaVencimento).padStart(2, '0')}`
                                : '—'}
                            </td>

                            <td className="py-3 px-4 text-right font-mono tabular-nums font-medium text-slate-800 whitespace-nowrap">
                              {formatCurrency(item.ultimoValor)}
                            </td>

                            <td className="py-3 px-4 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => openEditModal(item)}
                                  className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
                                  title="Editar rótulo / observações"
                                  aria-label="Editar inscrição"
                                >
                                  <Edit2 className="w-3.5 h-3.5" />
                                </button>
                                {item.supabaseId && (
                                  <button
                                    type="button"
                                    onClick={() => setDeleteTarget(item)}
                                    className="p-1.5 rounded-lg text-slate-500 hover:text-rose-700 hover:bg-rose-50 transition-colors cursor-pointer"
                                    title="Remover registro salvo do Supabase"
                                    aria-label="Excluir inscrição"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Modal Criar / Editar Inscrição */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-2xs flex items-center justify-center p-4"
          onClick={() => !savingForm && setModalOpen(false)}
        >
          <div
            className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-lg max-h-[90vh] flex flex-col overflow-clip"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  {editingItem ? 'Editar Inscrição' : 'Nova Inscrição'}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Salve apelidos, observações ou adicione inscrições extras no Supabase.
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
              {/* Condomínio */}
              <div className="space-y-1.5" ref={condoPickerRef}>
                <label className="block text-xs font-semibold text-slate-700">Condomínio *</label>
                <div className="relative">
                  <button
                    type="button"
                    disabled={Boolean(editingItem && editingItem.origem !== 'manual')}
                    onClick={() => setFormCondoOpen((v) => !v)}
                    className="w-full px-3 py-2.5 text-left text-xs rounded-xl border border-slate-200 bg-white hover:border-slate-300 flex items-center justify-between gap-2 cursor-pointer disabled:bg-slate-50 disabled:cursor-not-allowed"
                  >
                    <span className="truncate text-slate-800 font-medium">
                      {formCondoId
                        ? condoMap.get(formCondoId)?.nome || `Condomínio #${formCondoId}`
                        : 'Selecione o condomínio...'}
                    </span>
                    <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                  </button>

                  {formCondoOpen && (
                    <div className="absolute z-30 left-0 right-0 mt-1 bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden">
                      <div className="p-2 border-b border-slate-100">
                        <div className="relative">
                          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2 pointer-events-none" />
                          <input
                            type="text"
                            value={formCondoQuery}
                            onChange={(e) => setFormCondoQuery(e.target.value)}
                            placeholder="Filtrar condomínio..."
                            autoFocus
                            className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                          />
                        </div>
                      </div>
                      <div className="max-h-48 overflow-y-auto divide-y divide-slate-50">
                        {filteredModalCondos.map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() => {
                              setFormCondoId(c.id);
                              setFormCondoOpen(false);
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

              {/* Concessionária */}
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700">Concessionária *</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={Boolean(editingItem && editingItem.origem !== 'manual')}
                    onClick={() => setFormConcessionaria('neoenergia')}
                    className={`py-2 px-3 rounded-xl border text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-70 ${
                      formConcessionaria === 'neoenergia'
                        ? 'bg-amber-50 border-amber-400 text-amber-900'
                        : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <Zap className="w-3.5 h-3.5" />
                    <span>Neoenergia</span>
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(editingItem && editingItem.origem !== 'manual')}
                    onClick={() => setFormConcessionaria('caesb')}
                    className={`py-2 px-3 rounded-xl border text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-70 ${
                      formConcessionaria === 'caesb'
                        ? 'bg-sky-50 border-sky-400 text-sky-900'
                        : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <Droplets className="w-3.5 h-3.5" />
                    <span>CAESB</span>
                  </button>
                </div>
              </div>

              {/* Inscrição e Código de Instalação */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-slate-700">
                    Inscrição / Matrícula *
                  </label>
                  <input
                    type="text"
                    value={formInscricao}
                    onChange={(e) => setFormInscricao(e.target.value)}
                    placeholder="Ex: 123456-7"
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-slate-700">
                    Código de Instalação (opcional)
                  </label>
                  <input
                    type="text"
                    value={formCodigoInstalacao}
                    onChange={(e) => setFormCodigoInstalacao(e.target.value)}
                    placeholder="Ex: 3001234567"
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800"
                  />
                </div>
              </div>

              {/* Rótulo e Dia de Vencimento */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2 space-y-1.5">
                  <label className="block text-xs font-semibold text-slate-700">
                    Rótulo / Localização
                  </label>
                  <input
                    type="text"
                    value={formRotulo}
                    onChange={(e) => setFormRotulo(e.target.value)}
                    placeholder="Ex: Área Comum, Bloco A, Bomba, Portaria..."
                    className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-slate-700">
                    Dia vencimento
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={31}
                    value={formDiaVencimento}
                    onChange={(e) => setFormDiaVencimento(e.target.value)}
                    placeholder="Ex: 18"
                    className="w-full px-3 py-2 text-xs font-mono tabular-nums border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800"
                  />
                </div>
              </div>

              {/* Observações */}
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700">Observações</label>
                <textarea
                  rows={2}
                  value={formObservacoes}
                  onChange={(e) => setFormObservacoes(e.target.value)}
                  placeholder="Informações úteis sobre a fatura, portal ou titularidade..."
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800 resize-y"
                />
              </div>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={formAtivo}
                  onChange={(e) => setFormAtivo(e.target.checked)}
                  className="w-4 h-4 rounded text-blue-600 border-slate-300 focus:ring-blue-500 cursor-pointer"
                />
                <span>Inscrição ativa</span>
              </label>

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
                  <span>Salvar Inscrição</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Confirmar Exclusão */}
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
              <h3 className="text-sm font-semibold text-slate-900">Remover registro salvo</h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Deseja remover a inscrição{' '}
                <strong className="font-mono text-slate-900">{deleteTarget.inscricao}</strong> (
                {deleteTarget.concessionaria === 'neoenergia' ? 'Neoenergia' : 'CAESB'}) do Supabase?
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
                <span>Remover</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast */}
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
