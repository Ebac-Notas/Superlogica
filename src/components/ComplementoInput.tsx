import React, { useState, useRef, useEffect, useMemo } from 'react';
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

export const ComplementoInput: React.FC<ComplementoInputProps> = ({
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
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Normaliza, filtra em tempo real conforme digitação (sem acento/caixa) e mantém
  // condomínio atual sempre antes de outros condomínios, com prefixos priorizados.
  const filteredOptions = useMemo<NormalizedOption[]>(() => {
    const rawList = suggestions || [];
    if (rawList.length === 0) return [];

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

    const queryNorm = normalizeSearchText(value || '').replace(/\s+/g, ' ').trim();

    const applyFilter = (list: NormalizedOption[]): NormalizedOption[] => {
      if (!queryNorm) return list;
      const matched = list.filter((opt) => opt.normalized.includes(queryNorm));
      matched.sort((a, b) => {
        const aStarts = a.normalized.startsWith(queryNorm) ? 0 : 1;
        const bStarts = b.normalized.startsWith(queryNorm) ? 0 : 1;
        if (aStarts !== bStarts) return aStarts - bStarts;
        if (b.count !== a.count) return b.count - a.count;
        if (b.lastUsedAt !== a.lastUsedAt) return b.lastUsedAt.localeCompare(a.lastUsedAt);
        return a.text.localeCompare(b.text);
      });
      return matched;
    };

    const filteredCondo = applyFilter(condoOptions);
    const filteredOthers = applyFilter(otherOptions);

    return [...filteredCondo, ...filteredOthers].slice(0, 15);
  }, [suggestions, value]);

  const hasCondoItems = useMemo(
    () => filteredOptions.some((o) => o.scope === 'condominio'),
    [filteredOptions]
  );
  const hasOtherItems = useMemo(
    () => filteredOptions.some((o) => o.scope === 'outros'),
    [filteredOptions]
  );
  const firstOtherIndex = useMemo(
    () => filteredOptions.findIndex((o) => o.scope === 'outros'),
    [filteredOptions]
  );

  // Reset highlight when filtered list changes
  useEffect(() => {
    setHighlightedIndex(-1);
  }, [filteredOptions.length, value]);

  // Handle outside click & focus leaving container
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleFocusIn = (e: FocusEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('focusin', handleFocusIn);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('focusin', handleFocusIn);
    };
  }, []);

  const handleSelect = (text: string) => {
    onChange(text);
    setIsOpen(false);
    setHighlightedIndex(-1);
    if (onNextFocus) {
      setTimeout(onNextFocus, 10);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      if (filteredOptions.length > 0) {
        e.preventDefault();
        setIsOpen(true);
        setHighlightedIndex(0);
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

      if (e.key === 'Enter') {
        // Só aplica sugestão se o usuário destacou explicitamente uma opção com as setas
        if (highlightedIndex >= 0 && filteredOptions[highlightedIndex]) {
          onChange(filteredOptions[highlightedIndex].text);
        }
        setIsOpen(false);
        setHighlightedIndex(-1);
        // Deixa o Enter propagar para o formulário avançar para o próximo campo (como TAB)
        return;
      }

      if (e.key === 'Tab') {
        if (isOpen) {
          setIsOpen(false);
          setHighlightedIndex(-1);
        }
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setIsOpen(false);
        setHighlightedIndex(-1);
        return;
      }
    }
  };

  const shouldRenderDropdown = isOpen && (filteredOptions.length > 0 || loading);

  return (
    <div ref={containerRef} className="relative w-full">
      <input
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setHighlightedIndex(-1);
          if (!isOpen) {
            setIsOpen(true);
          }
        }}
        onFocus={() => {
          if (filteredOptions.length > 0 || loading) {
            setIsOpen(true);
            setHighlightedIndex(-1);
          }
        }}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        className={
          className ||
          'w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500'
        }
      />

      {shouldRenderDropdown && (
        <div className="absolute z-50 left-0 mt-1 min-w-[210px] w-full max-w-sm bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden py-1 animate-in fade-in zoom-in-95 duration-100">
          <div className="max-h-60 overflow-y-auto">
            {hasCondoItems && hasOtherItems && (
              <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400 bg-slate-50/80 border-b border-slate-100">
                Este condomínio
              </div>
            )}

            {filteredOptions.map((item, index) => {
              const isSelected =
                normalizeSearchText(item.text).trim() === normalizeSearchText(value).trim() &&
                value.trim().length > 0;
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
                    type="button"
                    tabIndex={-1}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => handleSelect(item.text)}
                    onMouseEnter={() => setHighlightedIndex(index)}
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
