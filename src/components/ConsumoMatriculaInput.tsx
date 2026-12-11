import React, { useState, useRef, useEffect } from 'react';

interface ConsumoMatriculaInputProps {
  value: string;
  onChange: (val: string) => void;
  suggestions?: string[];
  placeholder?: string;
  className?: string;
}

export const ConsumoMatriculaInput: React.FC<ConsumoMatriculaInputProps> = ({
  value,
  onChange,
  suggestions = [],
  placeholder = '',
  className = '',
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const safeSuggestions = React.useMemo(() => {
    const list = (suggestions || []).filter((s) => s && s.trim().length > 0);
    const seen = new Set<string>();
    const unique: string[] = [];
    for (const item of list) {
      const clean = item.trim();
      if (!seen.has(clean)) {
        seen.add(clean);
        unique.push(clean);
      }
    }
    return unique.slice(0, 10);
  }, [suggestions]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleSelect = (text: string) => {
    onChange(text);
    setIsOpen(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      if (safeSuggestions.length > 0) {
        e.preventDefault();
        setIsOpen(true);
        setHighlightedIndex(0);
      }
      return;
    }

    if (isOpen && safeSuggestions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setHighlightedIndex((prev) => (prev + 1) % safeSuggestions.length);
        return;
      }

      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setHighlightedIndex((prev) => (prev - 1 + safeSuggestions.length) % safeSuggestions.length);
        return;
      }

      if (e.key === 'Enter') {
        e.preventDefault();
        const selected = safeSuggestions[highlightedIndex];
        if (selected) {
          handleSelect(selected);
        } else {
          setIsOpen(false);
        }
        return;
      }

      if (e.key === 'Tab') {
        if (isOpen) {
          setIsOpen(false);
        }
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        setIsOpen(false);
        return;
      }
    }
  };

  return (
    <div ref={containerRef} className="relative w-full">
      <input
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          if (!isOpen && safeSuggestions.length > 0) {
            setIsOpen(true);
          }
        }}
        onMouseDown={(e) => {
          const el = e.currentTarget;
          if (document.activeElement !== el) {
            el.dataset.selectOnMouseUp = '1';
          }
        }}
        onMouseUp={(e) => {
          const el = e.currentTarget;
          if (el.dataset.selectOnMouseUp === '1') {
            e.preventDefault();
            el.select();
            delete el.dataset.selectOnMouseUp;
          }
        }}
        onFocus={(e) => {
          e.currentTarget.select();
          if (safeSuggestions.length > 0) {
            setIsOpen(true);
            setHighlightedIndex(0);
          }
        }}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        className={className || 'w-full px-3 py-2 text-xs sm:text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800'}
      />

      {isOpen && safeSuggestions.length > 0 && (
        <div className="absolute z-50 left-0 mt-1 w-full bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden py-1.5 animate-in fade-in zoom-in-95 duration-100">
          <div className="px-3 py-1 text-[11px] font-semibold text-slate-400 uppercase tracking-wider border-b border-slate-100">
            Matrículas recentes deste condomínio
          </div>
          <div className="max-h-56 overflow-y-auto">
            {safeSuggestions.map((item, index) => {
              const isSelected = item.trim() === value.trim();
              const isHighlighted = index === highlightedIndex;
              return (
                <button
                  key={index}
                  type="button"
                  tabIndex={-1}
                  onClick={() => handleSelect(item)}
                  onMouseEnter={() => setHighlightedIndex(index)}
                  className={`w-full text-left px-3.5 py-2 text-xs transition-colors cursor-pointer block truncate ${
                    isSelected
                      ? 'bg-blue-50 font-bold text-blue-900'
                      : isHighlighted
                      ? 'bg-slate-100 text-slate-900 font-medium'
                      : 'text-slate-800 hover:bg-slate-50'
                  }`}
                >
                  {item}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
