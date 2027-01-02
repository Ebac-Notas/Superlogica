import { describe, it, expect } from 'vitest';
import type { AppView } from '../../types';
import {
  VIEW_TO_ROUTE_PATH,
  DEFAULT_APP_VIEW,
  isAdminOnlyView,
  formatMonthRefParam,
  parseMonthRefParam,
  parseAppHash,
  buildAppHash,
} from '../appRouter';

describe('appRouter — roteamento hash compatível com GitHub Pages', () => {
  it('faz round-trip determinístico para todas as 25 views cadastradas', () => {
    const allViews = Object.keys(VIEW_TO_ROUTE_PATH) as AppView[];
    expect(allViews.length).toBe(25);

    for (const view of allViews) {
      const hash = buildAppHash({
        view,
        condominioId: '12',
        monthRef: { year: 2026, month: 3 }, // Abril/2026
      });
      const parsed = parseAppHash(hash);
      expect(parsed.view).toBe(view);
      expect(parsed.condominioId).toBe('12');
      expect(parsed.monthRef).toEqual({ year: 2026, month: 3 });
    }
  });

  it('preserva modo carteira completa (-1) e formata/lê meses 0-indexed corretamente', () => {
    expect(formatMonthRefParam({ year: 2026, month: 0 })).toBe('2026-01');
    expect(formatMonthRefParam({ year: 2026, month: 11 })).toBe('2026-12');
    expect(parseMonthRefParam('2026-04')).toEqual({ year: 2026, month: 3 });
    expect(parseMonthRefParam('2026-13')).toBeUndefined();
    expect(parseMonthRefParam('invalid')).toBeUndefined();

    const hash = buildAppHash({
      view: 'pending_recurrent',
      condominioId: '-1',
      monthRef: { year: 2026, month: 8 },
    });
    expect(hash).toBe('#/recorrentes?condo=-1&mes=2026-09');
    expect(parseAppHash(hash)).toEqual({
      view: 'pending_recurrent',
      condominioId: '-1',
      monthRef: { year: 2026, month: 8 },
    });
  });

  it('aplica fallback seguro para hashes vazios, desconhecidos ou parâmetros inválidos', () => {
    expect(parseAppHash('')).toEqual({ view: DEFAULT_APP_VIEW });
    expect(parseAppHash('#/')).toEqual({ view: DEFAULT_APP_VIEW });
    expect(parseAppHash('#/rota-inexistente')).toEqual({ view: DEFAULT_APP_VIEW });
    expect(parseAppHash('#/despesas?condo=<script>&mes=9999-99')).toEqual({
      view: 'list_all',
    });
  });

  it('identifica corretamente rotas restritas a administradores', () => {
    expect(isAdminOnlyView('admin_privado')).toBe(true);
    expect(isAdminOnlyView('test_condominios')).toBe(true);
    expect(isAdminOnlyView('debug_proxy')).toBe(true);
    expect(isAdminOnlyView('list_all')).toBe(false);
    expect(isAdminOnlyView('repositorio_notas')).toBe(false);
  });
});
