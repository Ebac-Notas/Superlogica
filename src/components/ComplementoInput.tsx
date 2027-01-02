import React, { useState, useRef, useEffect, useMemo, useDeferredValue, useCallback } from 'react';
import { Loader2 } from 'lucide-react';
import { ComplementoSuggestionItem } from '../lib/complementoHistoryService';
import { normalizeSearchText } from '../lib/stringUtils';

interface ComplementoInputProps {
  value: string;
  onChange: (val: string) => void;
  suggestions?: Array<string | ComplementoSuggestionItem>;
  loading?: boolean;
  placeholder?: string;
  className?: string;
  onNextFocus?: () => void;
}

interface NormalizedOption {
  text: string;
  scope: 'condominio' | 'outros';
  count: number;
  lastUsedAt: string;
  normalized: string;
}

const EMPTY_OPTIONS: NormalizedOption[] = [];
const MAX_VISIBLE_SUGGESTIONS = 15;
const PARENT_SYNC_DEBOUNCE_MS = 120;

const ComplementoInputImpl: React.FC<ComplementoInputProps> = ({
  value,
  onChange,
  suggestions = [],
  loading = false,
  placeholder = '',
  className = '',
  onNextFocus,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const [localValue, setLocalValue] = useState(value);

  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const localValueRef = useRef(localValue);
  localValueRef.current = localValue;

  const lastEmittedRef = useRef(value);
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Sincroniza quando o valor externo muda (ex.: reset do formulário ou preenchimento automático)
  useEffect(() => {
    if (value !== lastEmittedRef.current) {
      if (syncTimerRef.current) {
        clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
      lastEmittedRef.current = value;
      localValueRef.current = value;
      setLocalValue(value);
    }
  }, [value]);

  const flushToParent = useCallback((forcedValue?: string) => {
    if (syncTimerRef.current) {
      clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }
    const nextVal = forcedValue !== undefined ? forcedValue : localValueRef.current;
    if (nextVal !== lastEmittedRef.current) {
      lastEmittedRef.current = nextVal;
      onChangeRef.current(nextVal);
    }
  }, []);

  const scheduleParentSync = useCallback((nextVal: string) => {
    if (syncTimerRef.current) {
      clearTimeout(syncTimerRef.current);
    }
    syncTimerRef.current = setTimeout(() => {
      syncTimerRef.current = null;
      if (nextVal !== lastEmittedRef.current) {
        lastEmittedRef.current = nextVal;
        onChangeRef.current(nextVal);
      }
    }, PARENT_SYNC_DEBOUNCE_MS);
  }, []);

  // Garante limpeza de timer ao desmontar
  useEffect(() => {
    return () => {
      if (syncTimerRef.current) {
        clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
    };
  }, []);

  // Pré-normaliza e ordena as sugestões apenas quando a lista `suggestions` mudar (não a cada tecla)
  const preparedOptions = useMemo<{
    condo: NormalizedOption[];
    others: NormalizedOption[];
    total: number;
  }>(() => {
    const rawList = suggestions || [];
    if (rawList.length === 0) {
      return { condo: EMPTY_OPTIONS, others: EMPTY_OPTIONS, total: 0 };
    }

    const seen = new Set<string>();
    const condoOptions: NormalizedOption[] = [];
    const otherOptions: NormalizedOption[] = [];

    for (const entry of rawList) {
      const isObj = typeof entry !== 'string';
      const clean = (isObj ? entry.text : entry || '').trim();
      if (!clean) continue;
      const norm = normalizeSearchText(clean).replace(/\s+/g, ' ').trim();
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);

      const option: NormalizedOption = {
        text: clean,
        scope: isObj ? entry.scope : 'condominio',
        count: isObj ? entry.count : 1,
        lastUsedAt: isObj ? entry.lastUsedAt : '',
        normalized: norm,
      };

      if (option.scope === 'outros') {
        otherOptions.push(option);
      } else {
        condoOptions.push(option);
      }
    }

    const sortByRelevance = (a: NormalizedOption, b: NormalizedOption) => {
      if (b.count !== a.count) return b.count - a.count;
      if (b.lastUsedAt !== a.lastUsedAt) return b.lastUsedAt.localeCompare(a.lastUsedAt);
      return a.text.localeCompare(b.text);
    };

    condoOptions.sort(sortByRelevance);
    otherOptions.sort(sortByRelevance);

    return {
      condo: condoOptions,
      others: otherOptions,
      total: condoOptions.length + otherOptions.length,
    };
  }, [suggestions]);

  const deferredQuery = useDeferredValue(localValue);

  // Filtra em O(N) apenas quando o menu está aberto, preservando a ordem já classificada
  // (condomínio atual antes de outros condomínios; prefixos antes de ocorrências internas).
  const filteredOptions = useMemo<NormalizedOption[]>(() => {
    if (!isOpen || preparedOptions.total === 0) return EMPTY_OPTIONS;

    const queryNorm = normalizeSearchText(deferredQuery || '').replace(/\s+/g, ' ').trim();
    if (!queryNorm) {
      const combined =
        preparedOptions.others.length === 0
          ? preparedOptions.condo
          : [...preparedOptions.condo, ...preparedOptions.others];
      return combined.length > MAX_VISIBLE_SUGGESTIONS
        ? combined.slice(0, MAX_VISIBLE_SUGGESTIONS)
        : combined;
    }

    const filterGroup = (list: NormalizedOption[]): NormalizedOption[] => {
      const starts: NormalizedOption[] = [];
      const contains: NormalizedOption[] = [];
      for (let i = 0; i < list.length; i++) {
        const opt = list[i];
        if (opt.normalized.startsWith(queryNorm)) {
          starts.push(opt);
        } else if (opt.normalized.includes(queryNorm)) {
          contains.push(opt);
        }
      }
      return starts.length === 0 ? contains : contains.length === 0 ? starts : [...starts, ...contains];
    };

    const filteredCondo = filterGroup(preparedOptions.condo);
    if (filteredCondo.length >= MAX_VISIBLE_SUGGESTIONS) {
      return filteredCondo.slice(0, MAX_VISIBLE_SUGGESTIONS);
    }

    const filteredOthers = filterGroup(preparedOptions.others);
    return [...filteredCondo, ...filteredOthers].slice(0, MAX_VISIBLE_SUGGESTIONS);
  }, [isOpen, preparedOptions, deferredQuery]);

  const { hasCondoItems, hasOtherItems, firstOtherIndex } = useMemo(() => {
    let hasCondo = false;
    let firstOther = -1;
    for (let i = 0; i < filteredOptions.length; i++) {
      if (filteredOptions[i].scope === 'outros') {
        if (firstOther === -1) firstOther = i;
      } else {
        hasCondo = true;
      }
    }
    return {
      hasCondoItems: hasCondo,
      hasOtherItems: firstOther !== -1,
      firstOtherIndex: firstOther,
    };
  }, [filteredOptions]);

  const normalizedLocalValue = useMemo(
    () => (isOpen ? normalizeSearchText(localValue || '').replace(/\s+/g, ' ').trim() : ''),
    [isOpen, localValue]
  );

  // Garante que o índice destacado nunca ultrapasse a lista filtrada atual
  useEffect(() => {
    if (highlightedIndex >= filteredOptions.length) {
      setHighlightedIndex(filteredOptions.length > 0 ? filteredOptions.length - 1 : -1);
    }
  }, [filteredOptions.length, highlightedIndex]);

  // Mantém a opção destacada visível dentro da área rolável ao navegar com setas do teclado
  useEffect(() => {
    if (!isOpen || highlightedIndex < 0) return;
    const container = listRef.current;
    const item = itemRefs.current[highlightedIndex];
    if (!container || !item) return;

    if (highlightedIndex === 0) {
      container.scrollTop = 0;
      return;
    }

    const itemTop = item.offsetTop;
    const itemBottom = itemTop + item.offsetHeight;
    const viewTop = container.scrollTop;
    const viewBottom = viewTop + container.clientHeight;

    if (itemTop < viewTop) {
      container.scrollTop = itemTop;
    } else if (itemBottom > viewBottom) {
      container.scrollTop = itemBottom - container.clientHeight;
    }
  }, [highlightedIndex, isOpen]);

  // Registra listeners globais apenas enquanto o menu estiver aberto
  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
        flushToParent();
      }
    };
    const handleFocusIn = (e: FocusEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
        flushToParent();
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('focusin', handleFocusIn);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('focusin', handleFocusIn);
    };
  }, [isOpen, flushToParent]);

  const handleSelect = (text: string) => {
    localValueRef.current = text;
    setLocalValue(text);
    flushToParent(text);
    setIsOpen(false);
    setHighlightedIndex(-1);
    if (onNextFocus) {
      setTimeout(onNextFocus, 10);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      if (preparedOptions.total > 0) {
        e.preventDefault();
        setIsOpen(true);
        setHighlightedIndex(0);
      }
      return;
    }

    if (e.key === 'Enter') {
      // Só aplica sugestão se o usuário destacou explicitamente uma opção com as setas
      if (isOpen && highlightedIndex >= 0 && filteredOptions[highlightedIndex]) {
        const chosen = filteredOptions[highlightedIndex].text;
        localValueRef.current = chosen;
        setLocalValue(chosen);
        flushToParent(chosen);
      } else {
        flushToParent();
      }
      setIsOpen(false);
      setHighlightedIndex(-1);
      // Deixa o Enter propagar para o formulário avançar para o próximo campo (como TAB)
      return;
    }

    if (e.key === 'Tab') {
      flushToParent();
      if (isOpen) {
        setIsOpen(false);
        setHighlightedIndex(-1);
      }
      return;
    }

    if (isOpen && filteredOptions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        setHighlightedIndex((prev) => (prev < 0 ? 0 : (prev + 1) % filteredOptions.length));
        return;
      }

      if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        setHighlightedIndex((prev) =>
          prev <= 0 ? filteredOptions.length - 1 : prev - 1
        );
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        flushToParent();
        setIsOpen(false);
        setHighlightedIndex(-1);
        return;
      }
    }
  };

  const shouldRenderDropdown = isOpen && (filteredOptions.length > 0 || loading);
  itemRefs.current.length = filteredOptions.length;

  return (
    <div ref={containerRef} className="relative w-full">
      <input
        ref={inputRef}
        type="text"
        value={localValue}
        onChange={(e) => {
          const nextVal = e.target.value;
          localValueRef.current = nextVal;
          setLocalValue(nextVal);
          scheduleParentSync(nextVal);
          setHighlightedIndex(-1);
          if (!isOpen && (preparedOptions.total > 0 || loading)) {
            setIsOpen(true);
          }
        }}
        onFocus={() => {
          if (preparedOptions.total > 0 || loading) {
            setIsOpen(true);
            setHighlightedIndex(-1);
          }
        }}
        onBlur={() => {
          flushToParent();
        }}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        className={
          className ||
          'w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500'
        }
      />

      {shouldRenderDropdown && (
        <div className="absolute z-50 left-0 mt-1 min-w-[210px] w-full max-w-sm bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden py-1">
          <div ref={listRef} className="relative max-h-60 overflow-y-auto">
            {hasCondoItems && hasOtherItems && (
              <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400 bg-slate-50/80 border-b border-slate-100">
                Este condomínio
              </div>
            )}

            {filteredOptions.map((item, index) => {
              const isSelected =
                normalizedLocalValue.length > 0 && item.normalized === normalizedLocalValue;
              const isHighlighted = index === highlightedIndex;
              const showOthersHeader = hasOtherItems && index === firstOtherIndex;

              return (
                <React.Fragment key={`${item.scope}-${item.normalized}`}>
                  {showOthersHeader && (
                    <div
                      className={`px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400 bg-slate-50/80 ${
                        hasCondoItems ? 'border-y border-slate-100 mt-0.5' : 'border-b border-slate-100'
                      }`}
                    >
                      Outros condomínios
                    </div>
                  )}
                  <button
                    ref={(el) => {
                      itemRefs.current[index] = el;
                    }}
                    type="button"
                    tabIndex={-1}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => handleSelect(item.text)}
                    title={item.text}
                    className={`w-full text-left px-3.5 py-2 text-xs transition-colors cursor-pointer block truncate ${
                      isSelected
                        ? 'bg-blue-50 font-semibold text-blue-900'
                        : isHighlighted
                        ? 'bg-slate-100 text-slate-900 font-medium'
                        : 'text-slate-800 hover:bg-slate-50'
                    }`}
                  >
                    {item.text}
                  </button>
                </React.Fragment>
              );
            })}

            {loading && (
              <div
                className={`px-3 py-1.5 text-[11px] text-slate-400 flex items-center gap-1.5 ${
                  filteredOptions.length > 0 ? 'border-t border-slate-100 bg-slate-50/60' : ''
                }`}
              >
                <Loader2 className="w-3 h-3 animate-spin text-blue-500 shrink-0" />
                <span>Sincronizando histórico...</span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export const ComplementoInput = React.memo(ComplementoInputImpl);
