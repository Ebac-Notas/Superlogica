import type { AppView } from '../types';

export interface MonthRef {
  year: number;
  month: number; // 0-indexed (0 = Jan, 11 = Dez)
}

export interface AppRouteState {
  view: AppView;
  condominioId?: string;
  monthRef?: MonthRef;
}

export const DEFAULT_APP_VIEW: AppView = 'list_all';

export const ADMIN_ONLY_VIEWS: ReadonlySet<AppView> = new Set<AppView>([
  'admin_privado',
  'test_condominios',
  'debug_proxy',
]);

export const VIEW_TO_ROUTE_PATH: Record<AppView, string> = {
  list_all: '/despesas',
  expenses_overview: '/geral',
  list_avulsas: '/despesas/avulsas',
  list_recorrentes: '/despesas/recorrentes',
  pending_recurrent: '/recorrentes',
  daily_liquidation: '/liquidacao-diaria',
  recurrence_control: '/controle-recorrencias',
  lembretes: '/lembretes',
  repositorio_notas: '/repositorio-notas',
  inscricoes_consumo: '/inscricoes-consumo',
  whatsapp_reminders: '/lembretes-whatsapp',
  form: '/despesas/nova',
  batch_import: '/importacao-lote',
  pdf_launch: '/lancamento-pdf',
  folha_pagamento: '/folha-pagamento',
  relatorio_taxa_extra: '/relatorios/taxa-extra',
  relatorio_fundo_reserva: '/relatorios/fundo-reserva',
  relatorio_saldos_atuais: '/relatorios/saldos-atuais',
  relatorio_demonstrativo_acumulado: '/relatorios/demonstrativo-acumulado',
  relatorios: '/relatorios',
  despesas_mes_atual: '/despesas/mes-atual',
  localizar_condominio: '/condominios',
  test_condominios: '/admin/api-condominios',
  debug_proxy: '/admin/debug-proxy',
  admin_privado: '/admin',
};

const ROUTE_PATH_TO_VIEW: Record<string, AppView> = Object.entries(VIEW_TO_ROUTE_PATH).reduce(
  (acc, [view, path]) => {
    acc[path.toLowerCase()] = view as AppView;
    return acc;
  },
  {} as Record<string, AppView>
);

export function isAdminOnlyView(view: AppView): boolean {
  return ADMIN_ONLY_VIEWS.has(view);
}

export function formatMonthRefParam(monthRef: MonthRef): string {
  const year = Math.trunc(monthRef.year);
  const month = Math.trunc(monthRef.month) + 1;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

export function parseMonthRefParam(raw?: string | null): MonthRef | undefined {
  if (!raw) return undefined;
  const match = String(raw)
    .trim()
    .match(/^(\d{4})-(\d{2})$/);
  if (!match) return undefined;
  const year = parseInt(match[1], 10);
  const month1Based = parseInt(match[2], 10);
  if (year < 2000 || year > 2100 || month1Based < 1 || month1Based > 12) {
    return undefined;
  }
  return { year, month: month1Based - 1 };
}

function sanitizeCondominioParam(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const cleaned = String(raw).trim();
  if (!cleaned) return undefined;
  if (cleaned === '-1' || /^\d{1,12}$/.test(cleaned)) {
    return cleaned;
  }
  return undefined;
}

/**
 * Converte uma hash URL (ex.: "#/despesas?condo=12&mes=2026-04") para o estado tipado da aplicação.
 * Compatível com GitHub Pages (hospedagem estática) sem risco de 404 no F5.
 */
export function parseAppHash(hashValue?: string | null): AppRouteState {
  const raw = String(hashValue || '').trim();
  if (!raw || raw === '#' || raw === '#/') {
    return { view: DEFAULT_APP_VIEW };
  }

  const withoutHash = raw.startsWith('#') ? raw.slice(1) : raw;
  const [rawPathPart, rawQueryPart = ''] = withoutHash.split('?');
  const normalizedPath = `/${rawPathPart.replace(/^\/+/, '').replace(/\/+$/, '')}`.toLowerCase();

  const view: AppView = ROUTE_PATH_TO_VIEW[normalizedPath] || DEFAULT_APP_VIEW;

  let condominioId: string | undefined;
  let monthRef: MonthRef | undefined;

  if (rawQueryPart) {
    const params = new URLSearchParams(rawQueryPart);
    condominioId = sanitizeCondominioParam(params.get('condo'));
    monthRef = parseMonthRefParam(params.get('mes'));
  }

  return {
    view,
    ...(condominioId ? { condominioId } : {}),
    ...(monthRef ? { monthRef } : {}),
  };
}

/**
 * Serializa o estado atual (view, condomínio e mês) para uma hash URL limpa e determinística.
 */
export function buildAppHash(state: AppRouteState): string {
  const path = VIEW_TO_ROUTE_PATH[state.view] || VIEW_TO_ROUTE_PATH[DEFAULT_APP_VIEW];
  const params = new URLSearchParams();

  const condo = sanitizeCondominioParam(state.condominioId);
  if (condo) {
    params.set('condo', condo);
  }
  if (state.monthRef) {
    params.set('mes', formatMonthRefParam(state.monthRef));
  }

  const query = params.toString();
  return query ? `#${path}?${query}` : `#${path}`;
}

export function readCurrentAppRoute(): AppRouteState {
  if (typeof window === 'undefined') {
    return { view: DEFAULT_APP_VIEW };
  }
  return parseAppHash(window.location.hash);
}

/**
 * Atualiza window.location.hash sem poluir o histórico quando a URL já é idêntica.
 * - 'push': registra nova entrada no histórico (ex.: troca de tela -> botão Voltar funciona).
 * - 'replace': atualiza parâmetros na entrada atual (ex.: troca de condomínio ou mês).
 */
export function syncBrowserHash(
  state: AppRouteState,
  mode: 'push' | 'replace' = 'push'
): string {
  const nextHash = buildAppHash(state);
  if (typeof window === 'undefined') return nextHash;
  if (window.location.hash === nextHash) return nextHash;

  try {
    if (mode === 'replace' && typeof window.history?.replaceState === 'function') {
      const baseUrl = `${window.location.pathname}${window.location.search}`;
      window.history.replaceState(null, '', `${baseUrl}${nextHash}`);
    } else {
      window.location.hash = nextHash;
    }
  } catch {
    // Fallback seguro em ambientes restritos
    window.location.hash = nextHash;
  }

  return nextHash;
}
