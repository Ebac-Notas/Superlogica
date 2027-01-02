import React, { useState, useEffect, useRef, useImperativeHandle, forwardRef, useMemo } from 'react';
import { Calendar, ChevronLeft, ChevronRight } from 'lucide-react';

export interface MaskedDateInputProps {
  value: string; // ISO 'YYYY-MM-DD' or 'DD/MM/YYYY'
  onChange: (isoValue: string) => void;
  id?: string;
  name?: string;
  required?: boolean;
  disabled?: boolean;
  className?: string;
  placeholder?: string;
  tabIndex?: number;
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  onBlur?: () => void;
}

export interface MaskedDateInputHandle {
  focus: () => void;
  select: () => void;
  inputElement: HTMLInputElement | null;
}

const MONTH_NAMES_PT = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro',
];

const WEEKDAY_LABELS_PT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

/**
 * Converte ISO (YYYY-MM-DD) para exibição brasileira (DD/MM/AAAA)
 */
function isoToBr(iso: string): string {
  if (!iso) return '';
  const clean = iso.trim();
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(clean)) return clean;
  if (/^\d{4}-\d{2}-\d{2}/.test(clean)) {
    const [y, m, d] = clean.split('T')[0].split('-');
    return `${d}/${m}/${y}`;
  }
  return clean;
}

/**
 * Converte exibição brasileira (DD/MM/AAAA) para ISO (YYYY-MM-DD)
 */
function brToIso(br: string): string {
  if (!br) return '';
  const clean = br.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) return clean;
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(clean)) {
    const [d, m, y] = clean.split('/');
    return `${y}-${m}-${d}`;
  }
  return '';
}

function parseIsoParts(iso: string): { year: number; month: number; day: number } | null {
  const normalized = brToIso(iso);
  if (!normalized || !/^\d{4}-\d{2}-\d{2}$/.test(normalized)) return null;
  const [y, m, d] = normalized.split('-').map(Number);
  if (!y || !m || !d || m < 1 || m > 12 || d < 1 || d > 31) return null;
  return { year: y, month: m - 1, day: d };
}

function buildIso(year: number, monthZeroIndexed: number, day: number): string {
  return `${year}-${String(monthZeroIndexed + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export const MaskedDateInput = forwardRef<MaskedDateInputHandle, MaskedDateInputProps>(
  (
    {
      value,
      onChange,
      id,
      name,
      required = false,
      disabled = false,
      className = '',
      placeholder = 'dd/mm/aaaa',
      tabIndex,
      onKeyDown,
      onBlur,
    },
    ref
  ) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const [displayVal, setDisplayVal] = useState<string>(() => isoToBr(value));
    const [isCalendarOpen, setIsCalendarOpen] = useState<boolean>(false);

    const today = useMemo(() => {
      const now = new Date();
      return { year: now.getFullYear(), month: now.getMonth(), day: now.getDate() };
    }, []);

    const parsedSelected = useMemo(() => parseIsoParts(displayVal || value), [displayVal, value]);

    const [viewYear, setViewYear] = useState<number>(() => parsedSelected?.year ?? today.year);
    const [viewMonth, setViewMonth] = useState<number>(() => parsedSelected?.month ?? today.month);

    useImperativeHandle(ref, () => ({
      focus: () => {
        inputRef.current?.focus();
      },
      select: () => {
        inputRef.current?.select();
      },
      inputElement: inputRef.current,
    }));

    useEffect(() => {
      const br = isoToBr(value);
      setDisplayVal(br);
      const parts = parseIsoParts(br);
      if (parts) {
        setViewYear(parts.year);
        setViewMonth(parts.month);
      }
    }, [value]);

    // Fecha o calendário ao clicar fora ou mover o foco para outro elemento
    useEffect(() => {
      if (!isCalendarOpen) return;
      const handleOutsideMouseDown = (event: MouseEvent) => {
        if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
          setIsCalendarOpen(false);
        }
      };
      const handleFocusIn = (event: FocusEvent) => {
        if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
          setIsCalendarOpen(false);
        }
      };
      document.addEventListener('mousedown', handleOutsideMouseDown);
      document.addEventListener('focusin', handleFocusIn);
      return () => {
        document.removeEventListener('mousedown', handleOutsideMouseDown);
        document.removeEventListener('focusin', handleFocusIn);
      };
    }, [isCalendarOpen]);

    const syncCalendarViewToCurrentValue = () => {
      const parts = parseIsoParts(displayVal || value);
      if (parts) {
        setViewYear(parts.year);
        setViewMonth(parts.month);
      } else {
        setViewYear(today.year);
        setViewMonth(today.month);
      }
    };

    const handleFocus = (e: React.FocusEvent<HTMLInputElement>) => {
      // Ao receber foco via TAB ou clique, seleciona todo o conteúdo
      e.currentTarget.select();
    };

    const handleInputClick = (e: React.MouseEvent<HTMLInputElement>) => {
      if (disabled) return;
      e.currentTarget.select();
      syncCalendarViewToCurrentValue();
      setIsCalendarOpen(true);
    };

    const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
      const raw = e.target.value;
      const digits = raw.replace(/\D/g, '').slice(0, 8);

      let formatted = '';
      if (digits.length <= 2) {
        formatted = digits;
      } else if (digits.length <= 4) {
        formatted = `${digits.slice(0, 2)}/${digits.slice(2)}`;
      } else {
        formatted = `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
      }

      setDisplayVal(formatted);

      if (digits.length === 8) {
        const d = parseInt(digits.slice(0, 2), 10);
        const m = parseInt(digits.slice(2, 4), 10);
        const y = parseInt(digits.slice(4, 8), 10);

        if (d >= 1 && d <= 31 && m >= 1 && m <= 12 && y >= 1900 && y <= 2100) {
          const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
          setViewYear(y);
          setViewMonth(m - 1);
          onChange(iso);
        }
      } else if (digits.length === 0) {
        onChange('');
      }
    };

    const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Escape' && isCalendarOpen) {
        e.preventDefault();
        e.stopPropagation();
        setIsCalendarOpen(false);
        return;
      }
      if (e.key === 'Tab' || e.key === 'Enter') {
        if (isCalendarOpen) {
          setIsCalendarOpen(false);
        }
      }
      onKeyDown?.(e);
    };

    const handleSelectDay = (day: number) => {
      const iso = buildIso(viewYear, viewMonth, day);
      setDisplayVal(isoToBr(iso));
      onChange(iso);
      setIsCalendarOpen(false);
      inputRef.current?.focus();
    };

    const handleSelectToday = () => {
      const iso = buildIso(today.year, today.month, today.day);
      setViewYear(today.year);
      setViewMonth(today.month);
      setDisplayVal(isoToBr(iso));
      onChange(iso);
      setIsCalendarOpen(false);
      inputRef.current?.focus();
    };

    const handlePrevMonth = () => {
      if (viewMonth === 0) {
        setViewMonth(11);
        setViewYear((y) => y - 1);
      } else {
        setViewMonth((m) => m - 1);
      }
    };

    const handleNextMonth = () => {
      if (viewMonth === 11) {
        setViewMonth(0);
        setViewYear((y) => y + 1);
      } else {
        setViewMonth((m) => m + 1);
      }
    };

    const firstWeekdayOfMonth = new Date(viewYear, viewMonth, 1).getDay();
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const leadingEmptySlots = Array.from({ length: firstWeekdayOfMonth }, (_, i) => i);
    const monthDays = Array.from({ length: daysInMonth }, (_, i) => i + 1);

    return (
      <div ref={containerRef} className="relative flex items-center w-full">
        <input
          ref={inputRef}
          id={id}
          name={name}
          type="text"
          inputMode="numeric"
          value={displayVal}
          onChange={handleInputChange}
          onFocus={handleFocus}
          onClick={handleInputClick}
          onBlur={onBlur}
          onKeyDown={handleInputKeyDown}
          placeholder={placeholder}
          required={required}
          disabled={disabled}
          tabIndex={tabIndex}
          maxLength={10}
          autoComplete="off"
          className={`w-full px-3 py-2 pr-9 text-xs sm:text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 transition-colors text-slate-800 ${className}`}
        />

        {/* Botão do Calendário */}
        <div className="absolute right-2 flex items-center justify-center">
          <button
            type="button"
            tabIndex={-1}
            disabled={disabled}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (disabled) return;
              if (!isCalendarOpen) {
                syncCalendarViewToCurrentValue();
                inputRef.current?.focus();
                inputRef.current?.select();
              }
              setIsCalendarOpen((prev) => !prev);
            }}
            className={`p-1 rounded-md transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
              isCalendarOpen
                ? 'text-blue-600 bg-blue-50'
                : 'text-slate-400 hover:text-blue-600 hover:bg-slate-100'
            }`}
            title="Abrir calendário"
            aria-label="Abrir calendário"
          >
            <Calendar className="w-4 h-4 pointer-events-none" />
          </button>
        </div>

        {/* Popover de Calendário Otimizado (somente dias do mês atual + setas esquerda/direita) */}
        {isCalendarOpen && !disabled && (
          <div
            onMouseDown={(e) => e.preventDefault()}
            className="absolute z-50 top-full left-0 mt-1.5 w-[276px] bg-white border border-slate-200 rounded-xl shadow-xl p-3 select-none animate-in fade-in zoom-in-95 duration-100"
          >
            {/* Cabeçalho do Mês com setas esquerda / direita */}
            <div className="flex items-center justify-between mb-2.5">
              <button
                type="button"
                tabIndex={-1}
                onClick={handlePrevMonth}
                className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
                title="Mês anterior"
                aria-label="Mês anterior"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>

              <span className="text-sm font-semibold text-slate-800">
                {MONTH_NAMES_PT[viewMonth]} {viewYear}
              </span>

              <button
                type="button"
                tabIndex={-1}
                onClick={handleNextMonth}
                className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
                title="Próximo mês"
                aria-label="Próximo mês"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            {/* Dias da semana */}
            <div className="grid grid-cols-7 gap-1 mb-1">
              {WEEKDAY_LABELS_PT.map((wd) => (
                <div
                  key={wd}
                  className="text-center text-[11px] font-semibold text-slate-400 py-1"
                >
                  {wd}
                </div>
              ))}
            </div>

            {/* Grade de dias — exclusivamente o mês atual */}
            <div className="grid grid-cols-7 gap-1">
              {leadingEmptySlots.map((slot) => (
                <div key={`empty-${slot}`} className="h-9" />
              ))}

              {monthDays.map((day) => {
                const isSelected =
                  parsedSelected !== null &&
                  parsedSelected.year === viewYear &&
                  parsedSelected.month === viewMonth &&
                  parsedSelected.day === day;
                const isToday =
                  today.year === viewYear &&
                  today.month === viewMonth &&
                  today.day === day;

                return (
                  <button
                    key={day}
                    type="button"
                    tabIndex={-1}
                    onClick={() => handleSelectDay(day)}
                    className={`h-9 w-full flex items-center justify-center rounded-lg text-[14px] tabular-nums transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-blue-600 text-white font-semibold shadow-xs'
                        : isToday
                        ? 'bg-blue-50 text-blue-700 font-semibold ring-1 ring-blue-300 hover:bg-blue-100'
                        : 'text-slate-700 font-medium hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    {day}
                  </button>
                );
              })}
            </div>

            {/* Rodapé compacto */}
            <div className="mt-2.5 pt-2 border-t border-slate-100 flex items-center justify-between">
              <button
                type="button"
                tabIndex={-1}
                onClick={handleSelectToday}
                className="text-xs font-semibold text-blue-600 hover:text-blue-700 hover:underline cursor-pointer"
              >
                Hoje
              </button>
              <button
                type="button"
                tabIndex={-1}
                onClick={() => setIsCalendarOpen(false)}
                className="text-xs font-medium text-slate-500 hover:text-slate-700 cursor-pointer"
              >
                Fechar
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }
);

MaskedDateInput.displayName = 'MaskedDateInput';
