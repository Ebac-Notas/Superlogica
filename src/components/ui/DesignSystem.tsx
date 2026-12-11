import React from 'react';
import { Loader2, ChevronRight } from 'lucide-react';

// ============================================================================
// Semantic Status Types & Color Tokens
// ============================================================================

export type SemanticStatus = 'liquidada' | 'pendente' | 'atrasada' | 'a_vencer';

export type SoftBadgeVariant =
  | 'success'
  | 'warning'
  | 'danger'
  | 'neutral'
  | 'info'
  | 'purple';

const STATUS_BAR_COLOR_MAP: Record<SemanticStatus, string> = {
  liquidada: 'bg-[#10B981]',
  pendente: 'bg-[#F59E0B]',
  atrasada: 'bg-[#EF4444]',
  a_vencer: 'bg-[#64748B]',
};

const SOFT_BADGE_CLASSES: Record<SoftBadgeVariant, string> = {
  success: 'bg-[#ECFDF5] text-[#047857] border-emerald-200/80',
  warning: 'bg-[#FFFBEB] text-[#B45309] border-amber-200/80',
  danger: 'bg-[#FEF2F2] text-[#B91C1C] border-rose-200/80',
  neutral: 'bg-[#F1F5F9] text-[#334155] border-slate-200/90',
  info: 'bg-blue-50 text-blue-700 border-blue-200/80',
  purple: 'bg-purple-50 text-purple-700 border-purple-200/80',
};

const SOFT_BADGE_DOT_CLASSES: Record<SoftBadgeVariant, string> = {
  success: 'bg-[#10B981]',
  warning: 'bg-[#F59E0B]',
  danger: 'bg-[#EF4444]',
  neutral: 'bg-[#64748B]',
  info: 'bg-blue-500',
  purple: 'bg-purple-500',
};

// ============================================================================
// StatusSidebar — 4px Left Vertical Status Indicator Bar
// ============================================================================

interface StatusSidebarProps {
  status: SemanticStatus;
  className?: string;
}

export const StatusSidebar: React.FC<StatusSidebarProps> = ({
  status,
  className = '',
}) => (
  <span
    aria-hidden="true"
    className={`absolute inset-y-0 left-0 w-1 ${STATUS_BAR_COLOR_MAP[status]} ${className}`}
  />
);

// ============================================================================
// SoftBadge — Consistent Semantic Status & Category Pill/Badge
// ============================================================================

interface SoftBadgeProps {
  variant?: SoftBadgeVariant;
  icon?: React.ReactNode;
  dot?: boolean;
  shape?: 'pill' | 'rounded';
  children: React.ReactNode;
  className?: string;
  title?: string;
}

export const SoftBadge: React.FC<SoftBadgeProps> = ({
  variant = 'neutral',
  icon,
  dot = false,
  shape = 'pill',
  children,
  className = '',
  title,
}) => (
  <span
    title={title}
    className={`inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-0.5 border whitespace-nowrap ${
      shape === 'pill' ? 'rounded-full' : 'rounded-md'
    } ${SOFT_BADGE_CLASSES[variant]} ${className}`}
  >
    {icon ? (
      <span className="shrink-0 flex items-center">{icon}</span>
    ) : dot ? (
      <span
        aria-hidden="true"
        className={`w-1.5 h-1.5 rounded-full shrink-0 ${SOFT_BADGE_DOT_CLASSES[variant]}`}
      />
    ) : null}
    <span>{children}</span>
  </span>
);

// ============================================================================
// ActionIconButton — Compact Circular Icon Action Button (View / Edit / Delete)
// ============================================================================

type ActionTone = 'default' | 'view' | 'edit' | 'danger';

interface ActionIconButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  tone?: ActionTone;
  size?: 'sm' | 'md';
  label: string;
}

const ACTION_TONE_CLASSES: Record<ActionTone, string> = {
  default:
    'text-slate-500 hover:text-slate-800 hover:bg-slate-100 hover:border-slate-300',
  view: 'text-slate-500 hover:text-blue-600 hover:bg-blue-50 hover:border-blue-200',
  edit: 'text-slate-500 hover:text-blue-600 hover:bg-blue-50 hover:border-blue-200',
  danger:
    'text-slate-400 hover:text-rose-600 hover:bg-rose-50 hover:border-rose-200',
};

export const ActionIconButton: React.FC<ActionIconButtonProps> = ({
  tone = 'default',
  size = 'md',
  label,
  className = '',
  disabled,
  children,
  ...rest
}) => (
  <button
    type="button"
    title={label}
    aria-label={label}
    disabled={disabled}
    className={`${
      size === 'sm' ? 'w-7 h-7' : 'w-8 h-8'
    } rounded-full border border-slate-200 bg-white inline-flex items-center justify-center transition-colors shrink-0 ${
      disabled
        ? 'text-slate-300 bg-slate-50 border-slate-200/80 cursor-not-allowed opacity-60'
        : `cursor-pointer ${ACTION_TONE_CLASSES[tone]}`
    } ${className}`}
    {...rest}
  >
    {children}
  </button>
);

// ============================================================================
// PageHeader — Standardized Page Header Across All Views
// ============================================================================

interface PageHeaderProps {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  icon?: React.ReactNode;
  badge?: React.ReactNode;
  breadcrumbs?: string[];
  actions?: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
}

export const PageHeader: React.FC<PageHeaderProps> = ({
  title,
  subtitle,
  icon,
  badge,
  breadcrumbs,
  actions,
  footer,
  className = '',
}) => (
  <section
    className={`bg-white border border-slate-200 rounded-xl p-4 sm:p-5 shadow-2xs ${className}`}
  >
    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
      <div className="min-w-0 space-y-1">
        {breadcrumbs && breadcrumbs.length > 0 && (
          <nav
            aria-label="Navegação"
            className="flex items-center gap-1 text-[11px] font-medium text-slate-400 mb-1"
          >
            {breadcrumbs.map((crumb, idx) => (
              <React.Fragment key={`${crumb}-${idx}`}>
                {idx > 0 && <ChevronRight className="w-3 h-3 text-slate-300 shrink-0" />}
                <span
                  className={
                    idx === breadcrumbs.length - 1 ? 'text-slate-600' : 'text-slate-400'
                  }
                >
                  {crumb}
                </span>
              </React.Fragment>
            ))}
          </nav>
        )}

        <div className="flex items-start sm:items-center gap-3">
          {icon && (
            <div className="w-9 h-9 rounded-lg bg-slate-100 border border-slate-200/80 text-slate-700 flex items-center justify-center shrink-0">
              {icon}
            </div>
          )}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg sm:text-xl font-semibold text-slate-900 tracking-tight leading-tight">
                {title}
              </h1>
              {badge}
            </div>
            {subtitle && (
              <div className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                {subtitle}
              </div>
            )}
          </div>
        </div>
      </div>

      {actions && (
        <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>
      )}
    </div>

    {footer && (
      <div className="mt-4 pt-3.5 border-t border-slate-100">{footer}</div>
    )}
  </section>
);

// ============================================================================
// EmptyState — Unified Loading / Empty / Error Presentation
// ============================================================================

interface EmptyStateProps {
  loading?: boolean;
  icon?: React.ReactNode;
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  tone?: 'default' | 'success' | 'danger';
  className?: string;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  loading = false,
  icon,
  title,
  description,
  actions,
  tone = 'default',
  className = '',
}) => {
  const iconBoxClasses =
    tone === 'success'
      ? 'bg-[#ECFDF5] text-[#059669] border-emerald-200/80'
      : tone === 'danger'
        ? 'bg-[#FEF2F2] text-[#EF4444] border-rose-200/80'
        : 'bg-slate-100 text-slate-400 border-slate-200/80';

  return (
    <div className={`px-6 py-12 text-center ${className}`}>
      <div
        className={`w-12 h-12 rounded-xl border flex items-center justify-center mx-auto mb-3.5 ${
          loading
            ? 'bg-blue-50 text-blue-600 border-blue-100'
            : iconBoxClasses
        }`}
      >
        {loading ? (
          <Loader2 className="w-5 h-5 animate-spin" />
        ) : (
          icon
        )}
      </div>

      <h3 className="text-sm font-semibold text-slate-900">{title}</h3>

      {description && (
        <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto leading-relaxed">
          {description}
        </p>
      )}

      {actions && (
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          {actions}
        </div>
      )}
    </div>
  );
};
