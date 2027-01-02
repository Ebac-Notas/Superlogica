import React, { useState, useEffect, useRef, useMemo, useCallback, useDeferredValue } from 'react';
import { ContaAnalitica } from '../types';
import { normalizeSearchText } from '../lib/stringUtils';
import {
  ChevronDown,
  ChevronRight,
  Search,
  X,
  Check,
  Folder,
  FolderOpen,
  ChevronsUpDown,
  Loader2,
} from 'lucide-react';
import { AccountSuggestionItem } from '../lib/complementoHistoryService';

interface AccountComboboxProps {
  accounts?: ContaAnalitica[];
  contas?: ContaAnalitica[];
  value: string;
  onChange: (codigo: string) => void;
  placeholder?: string;
  suggestedAccountCodes?: string[];
  suggestedAccountItems?: AccountSuggestionItem[];
  suggestionsLoading?: boolean;
}

// Known standard descriptions for 2-digit root groups in condominium chart of accounts
const DEFAULT_GROUP_NAMES: Record<string, string> = {
  '2.1': 'Pessoal - Administração Direta',
  '2.01': 'Pessoal - Administração Direta',
  '02.01': 'Pessoal - Administração Direta',
  '2.2': 'Pessoal - Terceirização / Prestadores',
  '2.02': 'Pessoal - Terceirização / Prestadores',
  '02.02': 'Pessoal - Terceirização / Prestadores',
  '2.3': 'Consumo e Manutenção Predial',
  '2.03': 'Consumo e Manutenção Predial',
  '02.03': 'Consumo e Manutenção Predial',
  '2.4': 'Administrativas e Operacionais',
  '2.04': 'Administrativas e Operacionais',
  '02.04': 'Administrativas e Operacionais',
  '2.5': 'Tributos, Impostos e Encargos',
  '2.05': 'Tributos, Impostos e Encargos',
  '02.05': 'Tributos, Impostos e Encargos',
  '2.6': 'Despesas Financeiras e Bancárias',
  '2.06': 'Despesas Financeiras e Bancárias',
  '02.06': 'Despesas Financeiras e Bancárias',
  '2.7': 'Obras, Reformas e Benfeitorias',
  '2.07': 'Obras, Reformas e Benfeitorias',
  '02.07': 'Obras, Reformas e Benfeitorias',
  '2.8': 'Fundo de Reserva e Investimentos',
  '2.08': 'Fundo de Reserva e Investimentos',
  '02.08': 'Fundo de Reserva e Investimentos',
  '2.9': 'Despesas Extraordinárias / Eventuais',
  '2.09': 'Despesas Extraordinárias / Eventuais',
  '02.09': 'Despesas Extraordinárias / Eventuais',
  '1.1': 'Receitas Ordinárias / Condominiais',
  '1.01': 'Receitas Ordinárias / Condominiais',
  '1.2': 'Receitas Extraordinárias',
  '1.02': 'Receitas Extraordinárias',
};

// Helper to extract 2-part / 2-digit group key from an account code
function extractGroupKey(codigo: string): string {
  if (!codigo) return '';
  const clean = codigo.trim();
  const parts = clean.split('.');
  if (parts.length >= 2) {
    return `${parts[0]}.${parts[1]}`;
  }
  return parts[0] || clean;
}

interface AccountGroup {
  key: string;
  codigo: string;
  nome: string;
  isSynthetic: boolean;
  rootAccount?: ContaAnalitica;
  subAccounts: ContaAnalitica[];
  allAccounts: ContaAnalitica[];
}

const MAX_FLAT_SEARCH_RENDER = 80;

export const AccountCombobox: React.FC<AccountComboboxProps> = React.memo(({
  accounts,
  contas,
  value,
  onChange,
  placeholder = 'Selecionar Conta Contábil',
  suggestedAccountCodes = [],
  suggestedAccountItems,
  suggestionsLoading = false,
}) => {
  const rawAccounts = accounts || contas || [];
  // Filter only expenses: show from nº 2 onwards (exclude revenue group 1)
  const safeAccounts = useMemo(() => {
    return rawAccounts.filter((acc) => {
      const code = (acc.codigo || '').trim();
      if (code.startsWith('1.') || code === '1' || code.startsWith('01.') || code === '01') {
        return false;
      }
      return true;
    });
  }, [rawAccounts]);

  const parentCodeSet = useMemo(() => {
    const parents = new Set<string>();
    safeAccounts.forEach((acc) => {
      const parts = (acc.codigo || '').trim().split('.').filter(Boolean);
      for (let i = 1; i < parts.length; i++) {
        parents.add(parts.slice(0, i).join('.'));
      }
    });
    return parents;
  }, [safeAccounts]);

  const isSelectableAccount = useCallback(
    (acc: ContaAnalitica | undefined): boolean => {
      if (!acc) return false;
      if (acc.tipo === 'sintetica') return false;
      const clean = (acc.codigo || '').trim();
      if (!clean) return false;
      const parts = clean.split('.').filter(Boolean);
      // Contas de 1 ou 2 segmentos (ex.: "2", "2.1", "2.01") são cabeçalhos de grupo e não podem ser lançadas na Superlógica
      if (parts.length <= 2) return false;
      // Qualquer conta que possua subcontas filhas é agrupadora (sintética)
      if (parentCodeSet.has(clean)) return false;
      return true;
    },
    [parentCodeSet]
  );

  const [isOpen, setIsOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const deferredSearchTerm = useDeferredValue(searchTerm);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const dropdownRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listContainerRef = useRef<HTMLDivElement>(null);

  const selectedAccount = useMemo(
    () => safeAccounts.find((a) => a.codigo === value),
    [safeAccounts, value]
  );

  const suggestedAccounts = useMemo<Array<{ account: ContaAnalitica; scope: 'condominio' | 'outros' }>>(() => {
    const result: Array<{ account: ContaAnalitica; scope: 'condominio' | 'outros' }> = [];
    const seenCodes = new Set<string>();

    const resolveAccount = (rawCode: string, allowNameFallback: boolean): ContaAnalitica | undefined => {
      const clean = (rawCode || '').trim();
      if (!clean) return undefined;
      const cleanNoDots = clean.replace(/\./g, '');
      const exactMatch = safeAccounts.find(
        (a) =>
          isSelectableAccount(a) &&
          (a.codigo === clean || String(a.id) === clean || a.codigo.replace(/\./g, '') === cleanNoDots)
      );
      if (exactMatch) return exactMatch;
      if (!allowNameFallback) return undefined;
      const normClean = normalizeSearchText(clean);
      return safeAccounts.find(
        (a) =>
          isSelectableAccount(a) &&
          (normalizeSearchText(a.nome) === normClean || normalizeSearchText(a.nome).includes(normClean))
      );
    };

    if (suggestedAccountItems !== undefined) {
      for (const item of suggestedAccountItems) {
        const match = resolveAccount(item.contaContabil, false);
        if (match && !seenCodes.has(match.codigo)) {
          seenCodes.add(match.codigo);
          result.push({ account: match, scope: item.scope });
        }
      }
      return result.slice(0, 8);
    }

    if (!suggestedAccountCodes || suggestedAccountCodes.length === 0) return [];
    for (const code of suggestedAccountCodes) {
      const match = resolveAccount(code, true);
      if (match && !seenCodes.has(match.codigo)) {
        seenCodes.add(match.codigo);
        result.push({ account: match, scope: 'condominio' });
      }
    }
    return result.slice(0, 6);
  }, [safeAccounts, suggestedAccountItems, suggestedAccountCodes, isSelectableAccount]);

  const hasCondoSuggestions = useMemo(
    () => suggestedAccounts.some((s) => s.scope === 'condominio'),
    [suggestedAccounts]
  );
  const hasOtherSuggestions = useMemo(
    () => suggestedAccounts.some((s) => s.scope === 'outros'),
    [suggestedAccounts]
  );
  const firstOtherSuggestionIdx = useMemo(
    () => suggestedAccounts.findIndex((s) => s.scope === 'outros'),
    [suggestedAccounts]
  );

  // Auto-expand group of selected value when opening
  useEffect(() => {
    if (isOpen && value) {
      const gKey = extractGroupKey(value);
      if (gKey) {
        setExpandedGroups((prev) => ({ ...prev, [gKey]: true }));
      }
    }
  }, [isOpen, value]);

  // Handle outside click & focus leaving container
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false);
        setSearchTerm('');
      }
    };
    const handleFocusIn = (event: FocusEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false);
        setSearchTerm('');
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('focusin', handleFocusIn);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('focusin', handleFocusIn);
    };
  }, []);

  // Organize accounts into 2-digit main groups for hierarchical display (computed lazily when open)
  const groups = useMemo<AccountGroup[]>(() => {
    if (!isOpen) return [];
    const map = new Map<string, { root?: ContaAnalitica; subs: ContaAnalitica[]; all: ContaAnalitica[] }>();

    safeAccounts.forEach((acc) => {
      const gKey = extractGroupKey(acc.codigo);
      if (!map.has(gKey)) {
        map.set(gKey, { subs: [], all: [] });
      }
      const entry = map.get(gKey)!;
      entry.all.push(acc);

      if (acc.codigo.trim() === gKey) {
        entry.root = acc;
      } else if (isSelectableAccount(acc)) {
        entry.subs.push(acc);
      }
    });

    const result: AccountGroup[] = [];
    map.forEach((entry, key) => {
      // Oculta cabeçalhos sintéticos sem nenhuma conta analítica selecionável (ex.: raiz "2")
      if (entry.subs.length === 0) return;

      let groupName = entry.root?.nome || DEFAULT_GROUP_NAMES[key];
      if (!groupName) {
        groupName = `Grupo ${key}`;
      }

      const sortedSubs = [...entry.subs].sort((a, b) =>
        a.codigo.localeCompare(b.codigo, undefined, { numeric: true, sensitivity: 'base' })
      );

      result.push({
        key,
        codigo: key,
        nome: groupName,
        isSynthetic: true,
        rootAccount: entry.root,
        subAccounts: sortedSubs,
        allAccounts: entry.all,
      });
    });

    return result.sort((a, b) =>
      a.key.localeCompare(b.key, undefined, { numeric: true, sensitivity: 'base' })
    );
  }, [isOpen, safeAccounts, isSelectableAccount]);

  // Pré-índice ordenado das contas analíticas selecionáveis (calculado 1x por plano de contas)
  const indexedSelectableAccounts = useMemo(() => {
    if (!isOpen) return [];
    return safeAccounts
      .filter((acc) => isSelectableAccount(acc))
      .sort((a, b) =>
        a.codigo.localeCompare(b.codigo, undefined, { numeric: true, sensitivity: 'base' })
      )
      .map((acc) => ({
        account: acc,
        normCode: normalizeSearchText(acc.codigo),
        normName: normalizeSearchText(acc.nome),
      }));
  }, [isOpen, safeAccounts, isSelectableAccount]);

  // Flat search results: when searching, disable hierarchy and return only selectable analytical accounts
  const isSearching = deferredSearchTerm.trim().length > 0;

  const flatSearchResults = useMemo<ContaAnalitica[]>(() => {
    if (!isOpen || !isSearching) return [];
    const term = normalizeSearchText(deferredSearchTerm);
    const out: ContaAnalitica[] = [];
    for (let i = 0; i < indexedSelectableAccounts.length; i++) {
      const entry = indexedSelectableAccounts[i];
      if (entry.normCode.includes(term) || entry.normName.includes(term)) {
        out.push(entry.account);
      }
    }
    return out;
  }, [isOpen, isSearching, deferredSearchTerm, indexedSelectableAccounts]);

  const visibleFlatSearchResults = useMemo(
    () =>
      flatSearchResults.length > MAX_FLAT_SEARCH_RENDER
        ? flatSearchResults.slice(0, MAX_FLAT_SEARCH_RENDER)
        : flatSearchResults,
    [flatSearchResults]
  );

  type NavigableEntry =
    | { type: 'account'; navKey: string; account: ContaAnalitica }
    | { type: 'group'; navKey: string; group: AccountGroup };

  // Lista unificada de todos os itens atualmente visíveis no dropdown (busca ou hierarquia)
  const navigableItems = useMemo<NavigableEntry[]>(() => {
    if (!isOpen) return [];
    if (isSearching) {
      return visibleFlatSearchResults.map((acc) => ({
        type: 'account',
        navKey: `search-${acc.codigo}`,
        account: acc,
      }));
    }

    const items: NavigableEntry[] = [];
    suggestedAccounts.forEach(({ account }) => {
      items.push({ type: 'account', navKey: `sugg-${account.codigo}`, account });
    });

    groups.forEach((group) => {
      items.push({ type: 'group', navKey: `group-${group.key}`, group });
      if (expandedGroups[group.key] && group.subAccounts.length > 0) {
        group.subAccounts.forEach((sub) => {
          items.push({ type: 'account', navKey: `sub-${sub.codigo}`, account: sub });
        });
      }
    });

    return items;
  }, [isOpen, isSearching, visibleFlatSearchResults, suggestedAccounts, groups, expandedGroups]);

  const navIndexByKey = useMemo(() => {
    const map = new Map<string, number>();
    navigableItems.forEach((item, idx) => map.set(item.navKey, idx));
    return map;
  }, [navigableItems]);

  const [highlightedIndex, setHighlightedIndex] = useState<number>(0);

  useEffect(() => {
    if (!isOpen) return;
    if (isSearching) {
      setHighlightedIndex(0);
    } else if (value) {
      const idx = navigableItems.findIndex(
        (item) =>
          (item.type === 'account' && item.account.codigo === value) ||
          (item.type === 'group' && item.group.codigo === value)
      );
      setHighlightedIndex(idx >= 0 ? idx : 0);
    } else {
      setHighlightedIndex(0);
    }
  }, [searchTerm, isOpen, isSearching, value]);

  // Mantém o índice dentro dos limites quando grupos são expandidos/recolhidos
  useEffect(() => {
    if (navigableItems.length === 0) {
      setHighlightedIndex(0);
    } else if (highlightedIndex >= navigableItems.length) {
      setHighlightedIndex(navigableItems.length - 1);
    }
  }, [navigableItems.length, highlightedIndex]);

  // Rola suavemente para manter o item destacado sempre visível durante navegação por setas
  useEffect(() => {
    if (!isOpen || !listContainerRef.current) return;
    const el = listContainerRef.current.querySelector(`[data-nav-idx="${highlightedIndex}"]`);
    if (el) {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [highlightedIndex, isOpen]);

  const toggleGroup = (groupKey: string, e?: React.MouseEvent) => {
    if (e) {
      e.stopPropagation();
    }
    setExpandedGroups((prev) => ({
      ...prev,
      [groupKey]: !prev[groupKey],
    }));
  };

  const expandAll = (e: React.MouseEvent) => {
    e.stopPropagation();
    const next: Record<string, boolean> = {};
    groups.forEach((g) => {
      next[g.key] = true;
    });
    setExpandedGroups(next);
  };

  const collapseAll = (e: React.MouseEvent) => {
    e.stopPropagation();
    setExpandedGroups({});
  };

  const handleSelect = (codigo: string) => {
    const targetAcc = safeAccounts.find((a) => a.codigo === codigo);
    if (!isSelectableAccount(targetAcc)) return;
    onChange(codigo);
    setIsOpen(false);
    setSearchTerm('');
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        setIsOpen(true);
      }
      // Se estiver fechado e o usuário apertar Enter, deixa o formulário avançar para o próximo campo
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      if (navigableItems.length > 0) {
        setHighlightedIndex((prev) => (prev + 1) % navigableItems.length);
      }
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      if (navigableItems.length > 0) {
        setHighlightedIndex((prev) => (prev - 1 + navigableItems.length) % navigableItems.length);
      }
      return;
    }

    if (e.key === 'ArrowRight' && !isSearching) {
      const current = navigableItems[highlightedIndex];
      if (current?.type === 'group' && current.group.subAccounts.length > 0 && !expandedGroups[current.group.key]) {
        e.preventDefault();
        e.stopPropagation();
        setExpandedGroups((prev) => ({ ...prev, [current.group.key]: true }));
        return;
      }
    }

    if (e.key === 'ArrowLeft' && !isSearching) {
      const current = navigableItems[highlightedIndex];
      if (current?.type === 'group' && expandedGroups[current.group.key]) {
        e.preventDefault();
        e.stopPropagation();
        setExpandedGroups((prev) => ({ ...prev, [current.group.key]: false }));
        return;
      }
    }

    if (e.key === 'Enter') {
      const item = navigableItems[highlightedIndex] || navigableItems[0];
      if (!item) {
        setIsOpen(false);
        setSearchTerm('');
        return;
      }

      if (item.type === 'group') {
        // Cabeçalhos de grupo (2 dígitos) nunca são selecionáveis — apenas expandem/recolhem
        e.preventDefault();
        e.stopPropagation();
        if (item.group.subAccounts.length > 0) {
          const willExpand = !expandedGroups[item.group.key];
          setExpandedGroups((prev) => ({ ...prev, [item.group.key]: willExpand }));
          if (willExpand) {
            setHighlightedIndex(highlightedIndex + 1);
          }
        } else {
          toggleGroup(item.group.key);
        }
        return;
      }

      // Seleciona a conta analítica e deixa o Enter propagar para o formulário avançar como TAB
      handleSelect(item.account.codigo);
      return;
    }

    if (e.key === 'Tab') {
      // Ao dar TAB: se estava buscando, confirma o item filtrado. Se não estava buscando e já tem seleção, preserva-a!
      if (isOpen) {
        if (isSearching && flatSearchResults.length > 0) {
          const item = navigableItems[highlightedIndex];
          if (item?.type === 'account') {
            onChange(item.account.codigo);
          } else if (flatSearchResults[0]) {
            onChange(flatSearchResults[0].codigo);
          }
        }
        setIsOpen(false);
        setSearchTerm('');
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setIsOpen(false);
      setSearchTerm('');
    }
  };

  const displayLabel = selectedAccount
    ? `${selectedAccount.codigo} - ${selectedAccount.nome}`
    : placeholder;

  return (
    <div ref={dropdownRef} className="relative w-full">
      {/* Trigger & Search Input Box */}
      <div className="relative">
        <div
          onClick={() => {
            setIsOpen(true);
            inputRef.current?.focus();
          }}
          className={`flex items-center w-full px-3 py-2 text-sm border rounded-xl bg-white cursor-pointer transition-colors ${
            isOpen
              ? 'border-blue-600 ring-2 ring-blue-600/20'
              : 'border-slate-200 hover:border-slate-300'
          }`}
        >
          <Search className="w-4 h-4 text-slate-400 mr-2 shrink-0" />

          <input
            ref={inputRef}
            type="text"
            value={isOpen ? searchTerm : ''}
            onChange={(e) => {
              setSearchTerm(e.target.value);
              if (!isOpen) setIsOpen(true);
            }}
            onFocus={() => setIsOpen(true)}
            onKeyDown={handleKeyDown}
            placeholder={isOpen ? 'Pesquise por código ou nome (ex: 2.1, Salários, Água)...' : displayLabel}
            className="w-full bg-transparent text-sm text-slate-900 placeholder-slate-600 focus:outline-none"
          />

          <div className="flex items-center gap-1.5 ml-2 shrink-0">
            {searchTerm && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setSearchTerm('');
                  inputRef.current?.focus();
                }}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-md hover:bg-slate-100"
                title="Limpar busca"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
            <ChevronDown
              className={`w-4 h-4 text-slate-400 ${
                isOpen ? 'rotate-180 text-blue-600' : ''
              }`}
            />
          </div>
        </div>
      </div>

      {/* Dropdown Modal */}
      {isOpen && (
        <div className="absolute z-50 left-0 w-full min-w-[320px] sm:min-w-[480px] lg:min-w-[580px] max-w-2xl mt-1.5 bg-white border border-slate-200 rounded-2xl shadow-lg overflow-hidden">
          {/* Header Bar */}
          <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-100 flex items-center justify-between text-xs text-slate-500">
            <span className="font-medium text-slate-700 flex items-center gap-1.5">
              <ChevronsUpDown className="w-3.5 h-3.5 text-slate-400" />
              {isSearching ? (
                <span>
                  Resultados para: <strong className="text-slate-900">"{searchTerm}"</strong> ({flatSearchResults.length})
                </span>
              ) : (
                <span>Plano de Contas (Selecione a categoria)</span>
              )}
            </span>

            {!isSearching && groups.length > 0 && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={expandAll}
                  className="text-[11px] text-blue-600 hover:text-blue-700 font-semibold hover:underline cursor-pointer"
                >
                  Expandir todas
                </button>
                <span className="text-slate-300">|</span>
                <button
                  type="button"
                  onClick={collapseAll}
                  className="text-[11px] text-slate-500 hover:text-slate-700 hover:underline cursor-pointer"
                >
                  Recolher
                </button>
              </div>
            )}
          </div>

          {/* List Content */}
          <div ref={listContainerRef} className="max-h-84 overflow-y-auto divide-y divide-slate-100">
            {/* Sugestões para esse fornecedor (Bloco superior: condomínio atual primeiro, depois demais condomínios) */}
            {!isSearching && (suggestedAccounts.length > 0 || suggestionsLoading) && (
              <div className="bg-slate-50/80 p-2 space-y-1 border-b border-slate-200">
                <div className="px-2.5 py-1 flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold italic text-slate-500">
                    Sugestões para esse fornecedor
                  </span>
                  {suggestionsLoading && (
                    <span className="inline-flex items-center gap-1 text-[10px] text-slate-400">
                      <Loader2 className="w-3 h-3 animate-spin text-blue-500 shrink-0" />
                      <span>Sincronizando histórico...</span>
                    </span>
                  )}
                </div>

                {hasCondoSuggestions && hasOtherSuggestions && (
                  <div className="px-2.5 pt-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Este condomínio
                  </div>
                )}

                {suggestedAccounts.map(({ account: acc, scope }, idx) => {
                  const isSelected = value === acc.codigo;
                  const navIdx = navIndexByKey.get(`sugg-${acc.codigo}`) ?? -1;
                  const isHighlighted = navIdx === highlightedIndex;
                  const showOthersHeader = hasOtherSuggestions && idx === firstOtherSuggestionIdx;

                  return (
                    <React.Fragment key={`sugg-${scope}-${acc.codigo}`}>
                      {showOthersHeader && (
                        <div
                          className={`px-2.5 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400 ${
                            hasCondoSuggestions ? 'pt-2 mt-1 border-t border-slate-200/80' : 'pt-1'
                          }`}
                        >
                          Outros condomínios
                        </div>
                      )}
                      <button
                        data-nav-idx={navIdx}
                        type="button"
                        tabIndex={-1}
                        onClick={() => handleSelect(acc.codigo)}
                        className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-left cursor-pointer ${
                          isSelected
                            ? 'bg-blue-600 text-white font-medium'
                            : isHighlighted
                            ? 'bg-blue-50 text-blue-900 ring-1 ring-blue-300 font-medium'
                            : 'hover:bg-blue-50/70 text-slate-700 hover:text-slate-900 bg-white'
                        }`}
                      >
                        <div className="flex items-start gap-2.5 min-w-0 pr-2">
                          <span
                            className={`font-mono text-[11px] px-1.5 py-0.5 rounded font-semibold shrink-0 mt-0.5 ${
                              isSelected
                                ? 'bg-blue-700 text-blue-100'
                                : isHighlighted
                                ? 'bg-blue-200 text-blue-800'
                                : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {acc.codigo}
                          </span>
                          <span className="text-xs break-words leading-relaxed font-medium">
                            {acc.nome}
                          </span>
                        </div>

                        {isSelected && (
                          <div className="flex items-center shrink-0 ml-2">
                            <Check className="w-4 h-4 text-white" />
                          </div>
                        )}
                      </button>
                    </React.Fragment>
                  );
                })}
              </div>
            )}

            {isSearching ? (
              /* Flat Search Mode */
              flatSearchResults.length === 0 ? (
                <div className="p-6 text-center">
                  <p className="text-xs font-semibold text-slate-700">Nenhuma conta encontrada</p>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Nenhuma conta corresponde ao termo "{searchTerm}".
                  </p>
                </div>
              ) : (
                <div className="p-2 space-y-1">
                  {visibleFlatSearchResults.map((acc, index) => {
                    const isSelected = value === acc.codigo;
                    const isHighlighted = index === highlightedIndex;
                    return (
                      <button
                        key={acc.codigo}
                        data-nav-idx={index}
                        type="button"
                        tabIndex={-1}
                        onClick={() => handleSelect(acc.codigo)}
                        className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-left cursor-pointer ${
                          isSelected
                            ? 'bg-blue-600 text-white font-medium'
                            : isHighlighted
                            ? 'bg-blue-50 text-blue-900 ring-1 ring-blue-300'
                            : 'hover:bg-slate-100 text-slate-700 hover:text-slate-900'
                        }`}
                      >
                        <div className="flex items-start gap-2.5 min-w-0 pr-2">
                          <span
                            className={`font-mono text-[11px] px-1.5 py-0.5 rounded font-semibold shrink-0 mt-0.5 ${
                              isSelected
                                ? 'bg-blue-700 text-blue-100'
                                : isHighlighted
                                ? 'bg-blue-200 text-blue-800'
                                : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {acc.codigo}
                          </span>
                          <span className="text-xs break-words leading-relaxed">
                            {acc.nome}
                          </span>
                        </div>

                        {isSelected && (
                          <div className="flex items-center shrink-0 ml-2">
                            <Check className="w-4 h-4 text-white" />
                          </div>
                        )}
                      </button>
                    );
                  })}
                  {flatSearchResults.length > MAX_FLAT_SEARCH_RENDER && (
                    <div className="px-3 py-2 text-center text-[11px] text-slate-500 border-t border-slate-100">
                      Mostrando {MAX_FLAT_SEARCH_RENDER} de {flatSearchResults.length} contas — digite mais caracteres para refinar.
                    </div>
                  )}
                </div>
              )
            ) : (
              /* Hierarchical Mode */
              groups.length === 0 ? (
                <div className="p-6 text-center">
                  <p className="text-xs font-semibold text-slate-700">Nenhuma conta carregada</p>
                </div>
              ) : (
                groups.map((group) => {
                  const isExpanded = !!expandedGroups[group.key];
                  const hasSelectedInside =
                    value && (value === group.codigo || value.startsWith(`${group.key}.`));
                  const isGroupSelected = value === group.codigo;
                  const groupNavIdx = navIndexByKey.get(`group-${group.key}`) ?? -1;
                  const isGroupHighlighted = groupNavIdx === highlightedIndex;

                  return (
                    <div key={group.key} className="bg-white">
                      {/* Main 2-Digit Group Header */}
                      <div
                        data-nav-idx={groupNavIdx}
                        onClick={(e) => {
                          toggleGroup(group.key, e);
                        }}
                        className={`w-full flex items-center justify-between px-3.5 py-2.5 cursor-pointer select-none ${
                          isGroupHighlighted
                            ? 'bg-blue-50 text-blue-900 ring-1 ring-inset ring-blue-300 font-medium'
                            : hasSelectedInside
                            ? 'bg-blue-50/70 text-blue-900 font-medium'
                            : 'hover:bg-slate-50 text-slate-800'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1 pr-2">
                          <button
                            type="button"
                            tabIndex={-1}
                            className="p-0.5 text-slate-400 hover:text-slate-600 rounded shrink-0"
                            onClick={(e) => toggleGroup(group.key, e)}
                          >
                            {isExpanded ? (
                              <ChevronDown className="w-4 h-4 text-blue-600 shrink-0" />
                            ) : (
                              <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                            )}
                          </button>

                          <div className="flex items-center gap-2 min-w-0 flex-1">
                            {isExpanded ? (
                              <FolderOpen className="w-4 h-4 text-blue-600 shrink-0" />
                            ) : (
                              <Folder className="w-4 h-4 text-amber-500 shrink-0" />
                            )}

                            <span className="font-mono text-xs font-bold text-slate-900 bg-slate-100 px-1.5 py-0.5 rounded shrink-0">
                              {group.codigo}
                            </span>

                            <span className="text-xs font-semibold text-slate-800 break-words flex-1">
                              {group.nome}
                            </span>
                          </div>
                        </div>

                        {isGroupSelected && (
                          <div className="flex items-center shrink-0 ml-2">
                            <Check className="w-4 h-4 text-blue-600" />
                          </div>
                        )}
                      </div>

                      {/* Expandable Sub-accounts List */}
                      {isExpanded && group.subAccounts.length > 0 && (
                        <div className="bg-slate-50/50 border-t border-slate-100 px-2 py-1.5 space-y-1">
                          {group.subAccounts.map((sub) => {
                            const isSelected = value === sub.codigo;
                            const subNavIdx = navIndexByKey.get(`sub-${sub.codigo}`) ?? -1;
                            const isSubHighlighted = subNavIdx === highlightedIndex;
                            return (
                              <button
                                key={sub.codigo}
                                data-nav-idx={subNavIdx}
                                type="button"
                                tabIndex={-1}
                                onClick={() => handleSelect(sub.codigo)}
                                className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-left cursor-pointer ${
                                  isSelected
                                    ? 'bg-blue-600 text-white font-medium'
                                    : isSubHighlighted
                                    ? 'bg-blue-50 text-blue-900 ring-1 ring-blue-300 font-medium'
                                    : 'hover:bg-white text-slate-700 hover:text-slate-900'
                                }`}
                              >
                                <div className="flex items-start gap-2.5 min-w-0 flex-1 pr-2 pl-3 border-l-2 border-slate-200">
                                  <span
                                    className={`font-mono text-[11px] px-1.5 py-0.5 rounded shrink-0 mt-0.5 ${
                                      isSelected
                                        ? 'bg-blue-700 text-blue-100'
                                        : isSubHighlighted
                                        ? 'bg-blue-200 text-blue-800'
                                        : 'bg-slate-100 text-slate-600'
                                    }`}
                                  >
                                    {sub.codigo}
                                  </span>
                                  <span className="text-xs break-words leading-relaxed flex-1">
                                    {sub.nome}
                                  </span>
                                </div>

                                {isSelected && (
                                  <div className="flex items-center shrink-0 ml-2">
                                    <Check className="w-3.5 h-3.5 text-white" />
                                  </div>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })
              )
            )}
          </div>
        </div>
      )}
    </div>
  );
});

AccountCombobox.displayName = 'AccountCombobox';
