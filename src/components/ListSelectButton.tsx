import React, { useState, useEffect, useRef, useCallback } from 'react';
import { ChevronDown, Check } from 'lucide-react';

export interface ListSelectOption {
  id: string;
  nome: string;
  badge?: string;
  descricao?: string;
}

interface ListSelectButtonProps {
  id?: string;
  label?: string;
  options: ListSelectOption[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  className?: string;
  enterAdvancesFocus?: boolean;
}

// Remove accents for fuzzy text matching
function normalizeText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export const ListSelectButton: React.FC<ListSelectButtonProps> = ({
  id,
  label,
  options = [],
  value,
  onChange,
  placeholder = '',
  disabled = false,
  required = false,
  className = '',
  enterAdvancesFocus = false,
}) => {
  const safeOptions = options || [];
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Type-ahead string buffer and timing
  const searchBufferRef = useRef<string>('');
  const bufferTimerRef = useRef<NodeJS.Timeout | null>(null);
  const cycleMatchesRef = useRef<{ list: ListSelectOption[]; index: number }>({ list: [], index: 0 });

  const selectedOption = safeOptions.find((opt) => opt.id === value) || safeOptions[0];

  // Close on click outside or focus moving outside (e.g. programmatic focus jump after type-ahead)
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleFocusIn = (event: FocusEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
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

  // String buffer Type-Ahead handler (supports quick words like "nota", "pix", or single letter cycling like "c -> c")
  const handleTypeAheadChar = useCallback(
    (char: string) => {
      if (!char || char.length !== 1 || disabled) return;
      const pressed = normalizeText(char);
      if (!/^[a-z0-9]$/i.test(pressed)) return;

      // Clear previous timeout
      if (bufferTimerRef.current) {
        clearTimeout(bufferTimerRef.current);
      }

      const prevBuffer = searchBufferRef.current;
      const isSingleRepeat = prevBuffer.length === 1 && prevBuffer === pressed;

      if (isSingleRepeat) {
        // User pressed same letter again (e.g. 'c' then 'c'): Cycle to next item starting with 'c'
        const singleCharMatches = safeOptions.filter((opt) => {
          const norm = normalizeText(opt.nome);
          return norm.startsWith(pressed);
        });

        if (singleCharMatches.length > 0) {
          const nextIdx = (cycleMatchesRef.current.index + 1) % singleCharMatches.length;
          cycleMatchesRef.current = { list: singleCharMatches, index: nextIdx };
          const matched = singleCharMatches[nextIdx];
          if (matched) {
            onChange(matched.id);
            if (listRef.current) {
              const el = listRef.current.querySelector(`[data-opt-id="${matched.id}"]`);
              el?.scrollIntoView({ block: 'nearest' });
            }
          }
        }
      } else {
        // Append character to multi-letter search buffer (e.g. "not" -> "nota", "pix", "bol")
        const newBuffer = prevBuffer + pressed;
        searchBufferRef.current = newBuffer;

        // Find match that starts with the buffer
        let match = safeOptions.find((opt) => {
          const norm = normalizeText(opt.nome);
          return norm.startsWith(newBuffer);
        });

        // Fallback: match contains the buffer
        if (!match) {
          match = safeOptions.find((opt) => {
            const norm = normalizeText(opt.nome);
            return norm.includes(newBuffer);
          });
        }

        if (match) {
          onChange(match.id);
          const allPrefixMatches = safeOptions.filter((opt) => normalizeText(opt.nome).startsWith(newBuffer.slice(0, 1)));
          cycleMatchesRef.current = {
            list: allPrefixMatches,
            index: allPrefixMatches.findIndex((o) => o.id === match?.id) || 0,
          };

          if (listRef.current) {
            const el = listRef.current.querySelector(`[data-opt-id="${match.id}"]`);
            el?.scrollIntoView({ block: 'nearest' });
          }
        }
      }

      // Reset buffer after 800ms of inactivity
      bufferTimerRef.current = setTimeout(() => {
        searchBufferRef.current = '';
      }, 800);
    },
    [safeOptions, disabled, onChange]
  );

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;

    if (e.key === 'Escape') {
      e.preventDefault();
      setIsOpen(false);
      triggerRef.current?.focus();
      return;
    }

    if (e.key === 'Tab') {
      // Ao dar TAB, confirma a seleção atual, fecha a lista e permite a navegação natural para o próximo campo do formulário
      if (isOpen) {
        setIsOpen(false);
      }
      return;
    }

    if (e.key === 'Enter') {
      if (enterAdvancesFocus) {
        if (isOpen) {
          setIsOpen(false);
        }
        // Permite que o handler de Enter-como-TAB do formulário avance para o próximo campo
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      setIsOpen((prev) => !prev);
      return;
    }

    if (e.key === ' ') {
      // Se não for parte do type-ahead, abre/fecha
      if (!searchBufferRef.current) {
        e.preventDefault();
        setIsOpen((prev) => !prev);
        return;
      }
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const currentIndex = safeOptions.findIndex((opt) => opt.id === value);
      const nextIndex = currentIndex < safeOptions.length - 1 ? currentIndex + 1 : 0;
      const nextOpt = safeOptions[nextIndex];
      if (nextOpt) {
        onChange(nextOpt.id);
        if (!isOpen) {
          setIsOpen(true);
        }
        setTimeout(() => {
          if (listRef.current) {
            const el = listRef.current.querySelector(`[data-opt-id="${nextOpt.id}"]`);
            el?.scrollIntoView({ block: 'nearest' });
          }
        }, 10);
      }
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      const currentIndex = safeOptions.findIndex((opt) => opt.id === value);
      const prevIndex = currentIndex > 0 ? currentIndex - 1 : safeOptions.length - 1;
      const prevOpt = safeOptions[prevIndex];
      if (prevOpt) {
        onChange(prevOpt.id);
        if (!isOpen) {
          setIsOpen(true);
        }
        setTimeout(() => {
          if (listRef.current) {
            const el = listRef.current.querySelector(`[data-opt-id="${prevOpt.id}"]`);
            el?.scrollIntoView({ block: 'nearest' });
          }
        }, 10);
      }
      return;
    }

    // Direct text / word typing (Type-ahead)
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      handleTypeAheadChar(e.key);
    }
  };

  const handleSelect = (optId: string) => {
    onChange(optId);
    setIsOpen(false);
    triggerRef.current?.focus();
  };

  return (
    <div
      ref={containerRef}
      onBlur={(e) => {
        const nextTarget = e.relatedTarget as Node | null;
        if (!nextTarget || !containerRef.current?.contains(nextTarget)) {
          setIsOpen(false);
        }
      }}
      className={`relative w-full ${className}`}
    >
      {label && (
        <label htmlFor={id} className="block text-xs font-semibold text-slate-700 mb-1">
          {label} {required && <span className="text-rose-500">*</span>}
        </label>
      )}

      {/* Button Trigger (Clean, Non-searchable List Button matching Superlógica style) */}
      <button
        ref={triggerRef}
        id={id}
        type="button"
        disabled={disabled}
        onClick={() => setIsOpen((prev) => !prev)}
        onKeyDown={handleKeyDown}
        className={`w-full flex items-center justify-between px-3 py-2 text-xs sm:text-sm border rounded-lg bg-white text-left transition-colors cursor-pointer select-none ${
          disabled
            ? 'bg-slate-50 border-slate-200 text-slate-400 cursor-not-allowed'
            : isOpen
            ? 'border-blue-500 ring-2 ring-blue-500/20 shadow-xs'
            : 'border-slate-300 hover:border-slate-400'
        }`}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
      >
        <span className="truncate text-slate-800 font-medium">
          {selectedOption ? selectedOption.nome : placeholder}
        </span>

        <ChevronDown
          className={`w-4 h-4 text-slate-400 shrink-0 transition-transform duration-150 ml-1.5 ${
            isOpen ? 'rotate-180 text-blue-600' : ''
          }`}
        />
      </button>

      {/* Dropdown Options List */}
      {isOpen && (
        <div
          ref={listRef}
          tabIndex={-1}
          onKeyDown={handleKeyDown}
          className="absolute z-50 w-full mt-1 bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden animate-in fade-in-50 duration-100 max-h-60 overflow-y-auto py-1"
          role="listbox"
        >
          {safeOptions.map((opt) => {
            const isSelected = opt.id === value;
            return (
              <button
                key={opt.id}
                data-opt-id={opt.id}
                type="button"
                tabIndex={-1}
                onClick={() => handleSelect(opt.id)}
                className={`w-full flex items-center justify-between px-3 py-2 text-left transition-colors text-xs sm:text-sm cursor-pointer ${
                  isSelected
                    ? 'bg-blue-50 text-blue-700 font-semibold'
                    : 'hover:bg-slate-50 text-slate-700 hover:text-slate-900'
                }`}
                role="option"
                aria-selected={isSelected}
              >
                <span className="truncate">{opt.nome}</span>
                {isSelected && <Check className="w-4 h-4 text-blue-600 shrink-0 ml-2" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
