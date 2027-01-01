import React, { useState, useMemo } from 'react';

export interface TimelineBucketSegment {
  key: string;
  label: string;
  color: string;
  value: number;
}

export interface TimelineBucket {
  key: string;
  label: string;
  fullLabel: string;
  total: number;
  segments: TimelineBucketSegment[];
}

interface TimelineBarChartProps {
  buckets: TimelineBucket[];
  stacked: boolean;
  height?: number;
  emptyMessage?: string;
  unitLabel?: string;
}

export const TimelineBarChart: React.FC<TimelineBarChartProps> = ({
  buckets,
  stacked,
  height = 248,
  emptyMessage = 'Nenhum lançamento registrado no período selecionado.',
  unitLabel = 'lançamentos',
}) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const maxValue = useMemo(() => {
    const m = buckets.reduce((acc, b) => Math.max(acc, b.total), 0);
    if (m <= 4) return Math.max(4, m);
    const mag = Math.pow(10, Math.floor(Math.log10(m)));
    const step = mag / 2;
    return Math.ceil(m / step) * step;
  }, [buckets]);

  const yTicks = useMemo(() => {
    return [0, 0.25, 0.5, 0.75, 1].map((ratio) => Math.round(maxValue * ratio));
  }, [maxValue]);

  const hoveredBucket = hoveredIdx !== null ? buckets[hoveredIdx] ?? null : null;

  if (buckets.length === 0) {
    return (
      <div className="py-12 text-center text-xs text-slate-400">
        {emptyMessage}
      </div>
    );
  }

  const chartWidth = 920;
  const padLeft = 40;
  const padRight = 14;
  const padTop = 14;
  const padBottom = 34;
  const plotW = chartWidth - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const slotW = plotW / Math.max(1, buckets.length);
  const barW = Math.max(4, Math.min(34, slotW * 0.64));

  // Evita sobreposição de rótulos no eixo X
  const maxLabels = 12;
  const labelStride = Math.max(1, Math.ceil(buckets.length / maxLabels));

  const tooltipLeftPct =
    hoveredIdx !== null
      ? Math.min(82, Math.max(12, ((padLeft + hoveredIdx * slotW + slotW / 2) / chartWidth) * 100))
      : 50;

  return (
    <div className="relative select-none" onMouseLeave={() => setHoveredIdx(null)}>
      <svg
        viewBox={`0 0 ${chartWidth} ${height}`}
        className="w-full h-auto block overflow-visible"
        role="img"
        aria-label="Gráfico temporal de lançamentos"
      >
        {/* Linhas de grade horizontais */}
        {yTicks.map((tick, idx) => {
          const y = padTop + plotH - (tick / Math.max(1, maxValue)) * plotH;
          return (
            <g key={`${tick}-${idx}`}>
              <line
                x1={padLeft}
                x2={chartWidth - padRight}
                y1={y}
                y2={y}
                stroke={idx === 0 ? '#CBD5E1' : '#E2E8F0'}
                strokeDasharray={idx === 0 ? undefined : '3 3'}
                strokeWidth={1}
              />
              <text
                x={padLeft - 8}
                y={y + 3.5}
                textAnchor="end"
                className="fill-slate-400 text-[10px] font-mono tabular-nums"
              >
                {tick}
              </text>
            </g>
          );
        })}

        {/* Barras */}
        {buckets.map((bucket, idx) => {
          const centerX = padLeft + idx * slotW + slotW / 2;
          const x = centerX - barW / 2;
          const isHovered = hoveredIdx === idx;
          const totalBarH = (bucket.total / Math.max(1, maxValue)) * plotH;
          const topY = padTop + plotH - totalBarH;

          // Calcula segmentos empilhados de baixo para cima
          let accY = padTop + plotH;

          return (
            <g
              key={bucket.key}
              onMouseEnter={() => setHoveredIdx(idx)}
              className="cursor-pointer"
            >
              {/* Área invisível de hit-target para facilitar hover em séries densas */}
              <rect
                x={padLeft + idx * slotW}
                y={padTop}
                width={slotW}
                height={plotH + padBottom}
                fill={isHovered ? 'rgba(15, 23, 42, 0.035)' : 'transparent'}
              />

              {bucket.total > 0 &&
                (stacked && bucket.segments.length > 0 ? (
                  bucket.segments.map((seg, sIdx) => {
                    const segH = (seg.value / Math.max(1, maxValue)) * plotH;
                    const segY = accY - segH;
                    accY = segY;
                    const isTopSegment = sIdx === bucket.segments.length - 1;
                    return (
                      <rect
                        key={seg.key}
                        x={x}
                        y={segY}
                        width={barW}
                        height={Math.max(1, segH)}
                        rx={isTopSegment ? Math.min(3, barW / 3) : 0}
                        fill={seg.color}
                        opacity={hoveredIdx === null || isHovered ? 0.94 : 0.45}
                        className="transition-opacity duration-150"
                      />
                    );
                  })
                ) : (
                  <rect
                    x={x}
                    y={topY}
                    width={barW}
                    height={Math.max(2, totalBarH)}
                    rx={Math.min(4, barW / 3)}
                    fill={isHovered ? '#1D4ED8' : '#2563EB'}
                    opacity={hoveredIdx === null || isHovered ? 0.92 : 0.55}
                    className="transition-opacity duration-150"
                  />
                ))}

              {/* Rótulo do eixo X */}
              {(idx % labelStride === 0 || idx === buckets.length - 1) && (
                <text
                  x={centerX}
                  y={height - 10}
                  textAnchor="middle"
                  className={`text-[10px] font-mono tabular-nums ${
                    isHovered ? 'fill-slate-900 font-semibold' : 'fill-slate-500'
                  }`}
                >
                  {bucket.label}
                </text>
              )}
            </g>
          );
        })}
      </svg>

      {/* Tooltip contextual ao passar o mouse */}
      {hoveredBucket && (
        <div
          className="pointer-events-none absolute top-2 z-20 -translate-x-1/2 bg-slate-900 text-white rounded-lg shadow-lg px-3 py-2 text-[11px] min-w-[168px] max-w-[260px]"
          style={{ left: `${tooltipLeftPct}%` }}
        >
          <div className="font-semibold text-slate-100">{hoveredBucket.fullLabel}</div>
          <div className="mt-0.5 text-slate-300 tabular-nums">
            <span className="font-mono font-bold text-white">{hoveredBucket.total}</span>{' '}
            {hoveredBucket.total === 1 ? unitLabel.replace(/s$/, '') : unitLabel}
          </div>
          {hoveredBucket.segments.length > 0 && hoveredBucket.total > 0 && (
            <div className="mt-1.5 pt-1.5 border-t border-slate-700/80 space-y-1">
              {hoveredBucket.segments
                .slice()
                .sort((a, b) => b.value - a.value)
                .slice(0, 5)
                .map((seg) => (
                  <div key={seg.key} className="flex items-center justify-between gap-3">
                    <span className="flex items-center gap-1.5 truncate text-slate-200">
                      <span
                        className="w-2 h-2 rounded-xs shrink-0"
                        style={{ backgroundColor: seg.color }}
                      />
                      <span className="truncate">{seg.label}</span>
                    </span>
                    <span className="font-mono tabular-nums font-semibold text-white shrink-0">
                      {seg.value}
                    </span>
                  </div>
                ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export interface DonutSlice {
  key: string;
  label: string;
  value: number;
  color: string;
}

interface OperatorDonutChartProps {
  slices: DonutSlice[];
  selectedKey?: string | null;
  onSelectSlice?: (key: string) => void;
  centerLabel?: string;
}

export const OperatorDonutChart: React.FC<OperatorDonutChartProps> = ({
  slices,
  selectedKey = null,
  onSelectSlice,
  centerLabel = 'total',
}) => {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const total = useMemo(() => slices.reduce((sum, s) => sum + s.value, 0), [slices]);

  const size = 188;
  const strokeWidth = 24;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;

  const activeKey = hoveredKey || selectedKey;
  const activeSlice = activeKey ? slices.find((s) => s.key === activeKey) || null : null;

  if (total === 0) {
    return (
      <div className="flex items-center justify-center py-8 text-xs text-slate-400">
        Sem dados no período
      </div>
    );
  }

  let cumulativeOffset = 0;

  return (
    <div className="flex flex-col sm:flex-row items-center gap-6">
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          className="-rotate-90"
          role="img"
          aria-label="Distribuição percentual por operador"
        >
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="#F1F5F9"
            strokeWidth={strokeWidth}
          />
          {slices.map((slice) => {
            const fraction = slice.value / total;
            const dashLength = Math.max(0, fraction * circumference - (slices.length > 1 ? 1.5 : 0));
            const dashOffset = -cumulativeOffset;
            cumulativeOffset += fraction * circumference;
            const isDimmed = Boolean(activeKey && activeKey !== slice.key);

            return (
              <circle
                key={slice.key}
                cx={size / 2}
                cy={size / 2}
                r={radius}
                fill="none"
                stroke={slice.color}
                strokeWidth={activeKey === slice.key ? strokeWidth + 3 : strokeWidth}
                strokeDasharray={`${dashLength} ${circumference}`}
                strokeDashoffset={dashOffset}
                opacity={isDimmed ? 0.35 : 1}
                className="transition-opacity duration-150 cursor-pointer"
                onMouseEnter={() => setHoveredKey(slice.key)}
                onMouseLeave={() => setHoveredKey(null)}
                onClick={() => onSelectSlice?.(slice.key)}
              />
            );
          })}
        </svg>

        {/* Valor central */}
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center px-5">
          {activeSlice ? (
            <>
              <span className="text-xl font-bold text-slate-900 font-mono tabular-nums leading-none">
                {Math.round((activeSlice.value / total) * 100)}%
              </span>
              <span className="text-[11px] font-medium text-slate-700 mt-1 truncate max-w-[110px]">
                {activeSlice.label}
              </span>
              <span className="text-[10px] text-slate-400 font-mono tabular-nums">
                {activeSlice.value} lanç.
              </span>
            </>
          ) : (
            <>
              <span className="text-2xl font-bold text-slate-900 font-mono tabular-nums leading-none">
                {total}
              </span>
              <span className="text-[11px] text-slate-500 mt-1">{centerLabel}</span>
            </>
          )}
        </div>
      </div>

      {/* Legenda clicável */}
      <div className="flex-1 w-full space-y-1.5 min-w-0">
        {slices.slice(0, 8).map((slice) => {
          const pct = (slice.value / total) * 100;
          const isSelected = selectedKey === slice.key;
          return (
            <button
              key={slice.key}
              type="button"
              onMouseEnter={() => setHoveredKey(slice.key)}
              onMouseLeave={() => setHoveredKey(null)}
              onClick={() => onSelectSlice?.(slice.key)}
              className={`w-full flex items-center justify-between gap-3 px-2.5 py-1.5 rounded-lg text-left text-xs transition-colors cursor-pointer ${
                isSelected
                  ? 'bg-blue-50 text-blue-900 font-semibold'
                  : 'hover:bg-slate-50 text-slate-700'
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                <span
                  className="w-2.5 h-2.5 rounded-xs shrink-0"
                  style={{ backgroundColor: slice.color }}
                />
                <span className="truncate">{slice.label}</span>
              </span>
              <span className="font-mono tabular-nums text-[11px] text-slate-600 shrink-0">
                <strong className="text-slate-900">{slice.value}</strong> ({pct.toFixed(1)}%)
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
};

interface HourlyActivityChartProps {
  countsByHour: number[]; // length 24
}

export const HourlyActivityChart: React.FC<HourlyActivityChartProps> = ({ countsByHour }) => {
  const [hoveredHour, setHoveredHour] = useState<number | null>(null);
  const maxVal = Math.max(1, ...countsByHour);
  const total = countsByHour.reduce((a, b) => a + b, 0);

  if (total === 0) {
    return (
      <div className="py-10 text-center text-xs text-slate-400">
        Nenhum registro horário no período.
      </div>
    );
  }

  return (
    <div className="space-y-3" onMouseLeave={() => setHoveredHour(null)}>
      <div className="flex items-center justify-between text-xs text-slate-500 min-h-[20px]">
        {hoveredHour !== null ? (
          <span className="text-slate-800 font-medium tabular-nums">
            {String(hoveredHour).padStart(2, '0')}h00 – {String(hoveredHour).padStart(2, '0')}h59:{' '}
            <strong className="font-mono text-slate-900">{countsByHour[hoveredHour]}</strong>{' '}
            ({((countsByHour[hoveredHour] / total) * 100).toFixed(1)}%)
          </span>
        ) : (
          <span>Passe o cursor sobre cada hora para inspecionar o volume</span>
        )}
        <span className="text-[11px] text-slate-400">Fuso local</span>
      </div>

      <div className="grid grid-cols-24 gap-1 items-end h-32 pt-2">
        {countsByHour.map((count, hour) => {
          const pctH = count > 0 ? Math.max(8, (count / maxVal) * 100) : 3;
          const isBusiness = hour >= 8 && hour <= 18;
          const isHovered = hoveredHour === hour;
          return (
            <div
              key={hour}
              onMouseEnter={() => setHoveredHour(hour)}
              className="h-full flex flex-col justify-end items-center cursor-pointer group"
            >
              <div
                className={`w-full rounded-t-xs transition-opacity duration-150 ${
                  count === 0
                    ? 'bg-slate-100'
                    : isHovered
                      ? 'bg-blue-700'
                      : isBusiness
                        ? 'bg-blue-600'
                        : 'bg-slate-500'
                }`}
                style={{
                  height: `${pctH}%`,
                  opacity: hoveredHour === null || isHovered ? 1 : 0.45,
                }}
              />
            </div>
          );
        })}
      </div>

      <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-slate-400 pt-1 border-t border-slate-100">
        <span>00h</span>
        <span>06h</span>
        <span>12h</span>
        <span>18h</span>
        <span>23h</span>
      </div>
    </div>
  );
};

interface WeekdayDistributionChartProps {
  countsByWeekday: number[]; // 0=Dom .. 6=Sab
}

const WEEKDAY_LABELS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

export const WeekdayDistributionChart: React.FC<WeekdayDistributionChartProps> = ({
  countsByWeekday,
}) => {
  const maxVal = Math.max(1, ...countsByWeekday);
  const total = countsByWeekday.reduce((a, b) => a + b, 0);

  if (total === 0) {
    return (
      <div className="py-10 text-center text-xs text-slate-400">
        Nenhum registro por dia da semana no período.
      </div>
    );
  }

  return (
    <div className="space-y-2.5">
      {WEEKDAY_LABELS.map((label, idx) => {
        const val = countsByWeekday[idx] || 0;
        const pct = (val / total) * 100;
        const barPct = (val / maxVal) * 100;
        const isWeekend = idx === 0 || idx === 6;

        return (
          <div key={label} className="flex items-center gap-3 text-xs">
            <span
              className={`w-8 font-medium shrink-0 ${
                isWeekend ? 'text-slate-400' : 'text-slate-700'
              }`}
            >
              {label}
            </span>
            <div className="flex-1 h-5 bg-slate-100 rounded-md overflow-hidden">
              <div
                className={`h-full rounded-md ${
                  isWeekend ? 'bg-slate-400' : 'bg-blue-600'
                }`}
                style={{ width: `${val > 0 ? Math.max(2, barPct) : 0}%` }}
              />
            </div>
            <span className="w-20 text-right font-mono tabular-nums text-[11px] text-slate-600 shrink-0">
              <strong className="text-slate-900">{val}</strong> ({pct.toFixed(0)}%)
            </span>
          </div>
        );
      })}
    </div>
  );
};
