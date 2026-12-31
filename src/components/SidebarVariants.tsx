import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  Building2,
  Plus,
  Search,
  FileSpreadsheet,
  FileText,
  Clock,
  MessageSquare,
  BarChart3,
  Users,
  LogOut,
  X,
  ChevronDown,
  Check,
  LayoutGrid,
  FolderKanban,
  Repeat,
  CalendarCheck2,
  FileUp,
  Bell,
  Zap,
  Wrench,
  MapPin,
  Archive,
} from 'lucide-react';
import { AppView } from './Navbar';
import { CondominioItem } from '../types';
import { filterAndSortCondominios } from '../lib/stringUtils';

export interface SidebarVariantProps {
  activeView: AppView;
  onSelectView: (view: AppView) => void;
  userEmail: string;
  isAdmin?: boolean;
  onLogout: () => void;
  condominios: CondominioItem[];
  selectedCondominioId: string;
  onSelectCondominio: (id: string) => void;
  onOpenFavorecidos?: () => void;
  urgentLembretesCount?: number;
  onClose?: () => void;
}

const getUserInitials = (email: string) => {
  const clean = (email || 'US').split('@')[0].replace(/[^a-zA-Z0-9]/g, ' ').trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return clean.slice(0, 2).toUpperCase() || 'US';
};

interface CondominioInlinePickerProps {
  condominios: CondominioItem[];
  selectedCondominioId: string;
  onSelectCondominio: (id: string) => void;
  theme?: 'light' | 'dark';
  compact?: boolean;
}

const CondominioInlinePicker: React.FC<CondominioInlinePickerProps> = ({
  condominios,
  selectedCondominioId,
  onSelectCondominio,
  theme = 'light',
  compact = false,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const active = useMemo(
    () => condominios.find((c) => String(c.id) === String(selectedCondominioId)) || condominios[0] || null,
    [condominios, selectedCondominioId]
  );

  const filtered = useMemo(() => {
    return filterAndSortCondominios(condominios, query);
  }, [condominios, query]);

  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 30);
    } else {
      setQuery('');
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [open]);

  const isDark = theme === 'dark';

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`w-full text-left rounded-lg border transition-colors flex items-center justify-between gap-2 cursor-pointer ${
          compact ? 'px-2.5 py-2' : 'px-3 py-2.5'
        } ${
          isDark
            ? 'bg-slate-800/90 border-slate-700/80 hover:border-slate-600 text-slate-100'
            : 'bg-slate-50/70 border-slate-200 hover:border-slate-300 text-slate-900'
        }`}
      >
        <div className="min-w-0 flex-1">
          {!compact && (
            <span
              className={`block text-[11px] font-medium leading-none mb-1 ${
                isDark ? 'text-slate-400' : 'text-slate-500'
              }`}
            >
              Condomínio ativo
            </span>
          )}
          <div className="flex items-center gap-1.5 min-w-0">
            {active && (
              <span
                className={`text-[11px] font-mono tabular-nums shrink-0 ${
                  isDark ? 'text-slate-400' : 'text-slate-500'
                }`}
              >
                {active.codigo || active.id}
              </span>
            )}
            <span className={`text-xs font-semibold truncate ${isDark ? 'text-slate-100' : 'text-slate-800'}`}>
              {active ? active.nome : 'Selecionar condomínio'}
            </span>
          </div>
        </div>
        <ChevronDown
          className={`w-3.5 h-3.5 shrink-0 transition-transform ${open ? 'rotate-180' : ''} ${
            isDark ? 'text-slate-400' : 'text-slate-400'
          }`}
        />
      </button>

      {open && (
        <div
          className={`absolute left-0 right-0 top-full mt-1.5 rounded-lg border shadow-xl z-40 overflow-hidden ${
            isDark ? 'bg-slate-900 border-slate-700 text-slate-100' : 'bg-white border-slate-200 text-slate-900'
          }`}
        >
          <div className={`p-2 border-b ${isDark ? 'border-slate-800' : 'border-slate-100'}`}>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2 pointer-events-none" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filtrar condomínio..."
                className={`w-full pl-8 pr-2.5 py-1.5 text-xs rounded-md border focus:outline-none focus:ring-2 focus:ring-blue-500 ${
                  isDark
                    ? 'bg-slate-800 border-slate-700 text-slate-100 placeholder:text-slate-400'
                    : 'bg-slate-50 border-slate-200 text-slate-800 placeholder:text-slate-400'
                }`}
              />
            </div>
          </div>

          <div className="max-h-52 overflow-y-auto py-1">
            {filtered.length === 0 ? (
              <p className="px-3 py-4 text-center text-xs text-slate-400">Nenhum condomínio encontrado</p>
            ) : (
              filtered.map((cond) => {
                const selected = String(cond.id) === String(selectedCondominioId);
                return (
                  <button
                    key={cond.id}
                    type="button"
                    onClick={() => {
                      onSelectCondominio(cond.id);
                      setOpen(false);
                    }}
                    className={`w-full text-left px-3 py-2 text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                      selected
                        ? isDark
                          ? 'bg-blue-600/20 text-blue-300 font-semibold'
                          : 'bg-blue-50 text-blue-700 font-semibold'
                        : isDark
                        ? 'text-slate-300 hover:bg-slate-800'
                        : 'text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono tabular-nums text-[11px] opacity-60 shrink-0">
                        {cond.codigo || cond.id}
                      </span>
                      <span className="truncate">{cond.nome}</span>
                    </div>
                    {selected && <Check className="w-3.5 h-3.5 shrink-0" />}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};

// ============================================================================
// MENU LATERAL EM 2 NÍVEIS (TRILHO DE ÍCONES + SUBMENU)
// ============================================================================
type SubmenuPillarId = 'rotina' | 'arquivo' | 'relatorios' | 'cadastros' | 'ferramentas';

const getSubmenuPillarFromView = (view: AppView): SubmenuPillarId => {
  if (view === 'repositorio_notas') {
    return 'arquivo';
  }
  if (view === 'localizar_condominio') {
    return 'ferramentas';
  }
  if (view === 'inscricoes_consumo') {
    return 'cadastros';
  }
  if (
    view === 'relatorios' ||
    view === 'relatorio_taxa_extra' ||
    view === 'relatorio_fundo_reserva' ||
    view === 'relatorio_saldos_atuais' ||
    view === 'relatorio_demonstrativo_acumulado' ||
    view === 'despesas_mes_atual'
  ) {
    return 'relatorios';
  }
  return 'rotina';
};

export const SidebarOption3TwoTier: React.FC<SidebarVariantProps> = ({
  activeView,
  onSelectView,
  userEmail,
  isAdmin = false,
  onLogout,
  condominios,
  selectedCondominioId,
  onSelectCondominio,
  onOpenFavorecidos,
  urgentLembretesCount = 0,
  onClose,
}) => {
  const [activeSubmenu, setActiveSubmenu] = useState<SubmenuPillarId>(() =>
    getSubmenuPillarFromView(activeView)
  );

  useEffect(() => {
    setActiveSubmenu(getSubmenuPillarFromView(activeView));
  }, [activeView]);

  const navigate = (view: AppView) => {
    onSelectView(view);
    onClose?.();
  };

  const isExpensesView =
    activeView === 'expenses_overview' ||
    activeView === 'list_all' ||
    activeView === 'list_avulsas' ||
    activeView === 'list_recorrentes' ||
    activeView === 'pending_recurrent';

  const submenuPillars: Array<{
    id: SubmenuPillarId;
    label: string;
    icon: React.ReactNode;
  }> = [
    { id: 'rotina', label: 'Rotina', icon: <Clock className="w-4 h-4" /> },
    { id: 'relatorios', label: 'Relatórios', icon: <BarChart3 className="w-4 h-4" /> },
    { id: 'cadastros', label: 'Cadastros', icon: <FolderKanban className="w-4 h-4" /> },
    { id: 'ferramentas', label: 'Ferramentas', icon: <Wrench className="w-4 h-4" /> },
    { id: 'arquivo', label: 'Arquivo', icon: <Archive className="w-4 h-4" /> },
  ];

  const submenuTitle: Record<SubmenuPillarId, string> = {
    rotina: 'Rotina Mensal',
    arquivo: 'Arquivo',
    relatorios: 'Relatórios',
    cadastros: 'Cadastros',
    ferramentas: 'Ferramentas',
  };

  const subRowClass = (isActive: boolean) =>
    `w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-[13px] transition-colors cursor-pointer whitespace-nowrap ${
      isActive
        ? 'bg-slate-100 text-slate-900 font-semibold'
        : 'text-slate-600 font-medium hover:bg-slate-50 hover:text-slate-900'
    }`;

  return (
    <div className="w-[372px] max-w-[92vw] h-full flex select-none border-r border-slate-200 bg-white">
      {/* Tier 1: Slim Dark Navy Icon Rail */}
      <div className="w-[72px] bg-[#0F172A] text-slate-300 flex flex-col items-center py-3.5 justify-between shrink-0">
        <div className="flex flex-col items-center gap-2 w-full px-1">
          <div className="flex flex-col gap-1 w-full">
            {/* Botão direto para Todas as Despesas */}
            <button
              type="button"
              onClick={() => navigate('list_all')}
              className={`relative w-full py-2 px-0.5 rounded-lg flex flex-col items-center justify-center gap-1 transition-colors cursor-pointer ${
                isExpensesView
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/50'
              }`}
              title="Ir para Todas as Despesas"
            >
              <LayoutGrid className="w-4 h-4" />
              <span className="text-[10px] font-medium leading-none">Despesas</span>
            </button>

            {submenuPillars.map((p) => {
              const selected = activeSubmenu === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setActiveSubmenu(p.id)}
                  className={`relative w-full py-2 px-0.5 rounded-lg flex flex-col items-center justify-center gap-1 transition-colors cursor-pointer ${
                    selected
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/50'
                  }`}
                >
                  {p.icon}
                  <span className="text-[10px] font-medium leading-none tracking-tight">{p.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col items-center gap-2">
          {isAdmin ? (
            <button
              type="button"
              onClick={() => navigate('admin_privado')}
              className={`w-8 h-8 rounded-lg text-[11px] font-semibold flex items-center justify-center transition-colors cursor-pointer ${
                activeView === 'admin_privado'
                  ? 'bg-blue-600 text-white ring-2 ring-blue-400/50'
                  : 'bg-slate-800 text-slate-200 hover:bg-slate-700 hover:text-white'
              }`}
              title="Área Restrita"
              aria-label="Abrir Área Restrita"
            >
              {getUserInitials(userEmail)}
            </button>
          ) : (
            <div
              className="w-8 h-8 rounded-lg bg-slate-800 text-slate-200 text-[11px] font-semibold flex items-center justify-center"
              title={userEmail}
            >
              {getUserInitials(userEmail)}
            </div>
          )}
          <button
            type="button"
            onClick={onLogout}
            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-slate-800 transition-colors cursor-pointer"
            title="Sair"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Tier 2: Crisp White Contextual Submenu */}
      <div className="flex-1 min-w-0 flex flex-col bg-white">
        {/* Submenu Header */}
        <div className="px-4 py-3.5 border-b border-slate-100 flex items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-900 truncate">{submenuTitle[activeSubmenu]}</h3>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
              aria-label="Fechar menu"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Context Condominium Picker */}
        <div className="p-3 border-b border-slate-100 space-y-2">
          <CondominioInlinePicker
            condominios={condominios}
            selectedCondominioId={selectedCondominioId}
            onSelectCondominio={onSelectCondominio}
            theme="light"
            compact
          />
          <button
            type="button"
            onClick={() => navigate('form')}
            className="w-full py-2 px-3 rounded-lg text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-white flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Nova Despesa</span>
          </button>
        </div>

        {/* Active Pillar Items */}
        <div className="flex-1 overflow-y-auto p-3 space-y-1">
          {activeSubmenu === 'rotina' && (
            <>
              <button
                type="button"
                onClick={() => navigate('daily_liquidation')}
                className={subRowClass(activeView === 'daily_liquidation')}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <CalendarCheck2 className="w-4 h-4 shrink-0 text-slate-400" />
                  <span className="truncate">Liquidação Diária</span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => navigate('recurrence_control')}
                className={subRowClass(activeView === 'recurrence_control')}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <Repeat className="w-4 h-4 shrink-0 text-slate-400" />
                  <span className="truncate">Controle de Recorrências</span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => navigate('pdf_launch')}
                className={subRowClass(activeView === 'pdf_launch')}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <FileUp className="w-4 h-4 shrink-0 text-slate-400" />
                  <span className="truncate">Lançamento via PDF</span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => navigate('batch_import')}
                className={subRowClass(activeView === 'batch_import')}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <FileSpreadsheet className="w-4 h-4 shrink-0 text-slate-400" />
                  <span className="truncate">Importar em Lote</span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => navigate('folha_pagamento')}
                className={subRowClass(activeView === 'folha_pagamento')}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <FileText className="w-4 h-4 shrink-0 text-slate-400" />
                  <span className="truncate">Folha de Pagamento</span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => navigate('lembretes')}
                className={subRowClass(activeView === 'lembretes')}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <Bell
                    className={`w-4 h-4 shrink-0 ${
                      urgentLembretesCount > 0
                        ? 'text-rose-600 animate-bell-ring'
                        : 'text-slate-400'
                    }`}
                  />
                  <span
                    className={`truncate ${
                      urgentLembretesCount > 0 ? 'text-rose-700 font-semibold' : ''
                    }`}
                  >
                    Lembretes
                  </span>
                </span>
                {urgentLembretesCount > 0 && (
                  <span
                    className="min-w-[20px] h-5 px-1.5 rounded-md bg-rose-100 text-rose-700 text-[11px] font-mono font-bold tabular-nums inline-flex items-center justify-center shrink-0"
                    title={`${urgentLembretesCount} lembrete${urgentLembretesCount === 1 ? '' : 's'} vencendo hoje ou vencido${urgentLembretesCount === 1 ? '' : 's'}`}
                  >
                    {urgentLembretesCount}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => navigate('whatsapp_reminders')}
                className={subRowClass(activeView === 'whatsapp_reminders')}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <MessageSquare className="w-4 h-4 shrink-0 text-slate-400" />
                  <span className="truncate">Lembretes WhatsApp</span>
                </span>
              </button>
            </>
          )}

          {activeSubmenu === 'arquivo' && (
            <>
              <button
                type="button"
                onClick={() => navigate('repositorio_notas')}
                className={subRowClass(activeView === 'repositorio_notas')}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <Archive className="w-4 h-4 shrink-0 text-slate-400" />
                  <span className="truncate">Repositório de Notas</span>
                </span>
                <span className="text-[11px] text-slate-400">XML/PDF</span>
              </button>
            </>
          )}

          {activeSubmenu === 'relatorios' && (
            <>
              <button
                type="button"
                onClick={() => navigate('despesas_mes_atual')}
                className={subRowClass(activeView === 'despesas_mes_atual')}
              >
                <span className="truncate">Despesas Mês Atual</span>
                <span className="text-[11px] text-slate-400">PDF/Excel</span>
              </button>
              <button
                type="button"
                onClick={() => navigate('relatorio_taxa_extra')}
                className={subRowClass(activeView === 'relatorio_taxa_extra')}
              >
                <span className="truncate">Taxa Extra</span>
                <span className="text-[11px] text-slate-400">PDF/Excel</span>
              </button>
              <button
                type="button"
                onClick={() => navigate('relatorio_fundo_reserva')}
                className={subRowClass(activeView === 'relatorio_fundo_reserva')}
              >
                <span className="truncate">Fundo de Reserva</span>
                <span className="text-[11px] text-slate-400">PDF/Excel</span>
              </button>
              <button
                type="button"
                onClick={() => navigate('relatorio_saldos_atuais')}
                className={subRowClass(activeView === 'relatorio_saldos_atuais')}
              >
                <span className="truncate">Saldos Atuais</span>
                <span className="text-[11px] text-slate-400">PDF</span>
              </button>
              <button
                type="button"
                onClick={() => navigate('relatorio_demonstrativo_acumulado')}
                className={subRowClass(activeView === 'relatorio_demonstrativo_acumulado')}
              >
                <span className="truncate">Demonstrativo Acumulado</span>
                <span className="text-[11px] text-slate-400">PDF/Excel</span>
              </button>
              <button
                type="button"
                onClick={() => navigate('relatorios')}
                className={subRowClass(activeView === 'relatorios')}
              >
                <span className="truncate">Arrecadações Completas</span>
                <span className="text-[11px] text-slate-400">Excel</span>
              </button>
            </>
          )}

          {activeSubmenu === 'cadastros' && (
            <>
              {onOpenFavorecidos && (
                <button
                  type="button"
                  onClick={() => {
                    onOpenFavorecidos();
                    onClose?.();
                  }}
                  className={subRowClass(false)}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Users className="w-4 h-4 shrink-0 text-slate-400" />
                    <span className="truncate">Favorecidos & Fornecedores</span>
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={() => navigate('inscricoes_consumo')}
                className={subRowClass(activeView === 'inscricoes_consumo')}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <Zap className="w-4 h-4 shrink-0 text-slate-400" />
                  <span className="truncate">Inscrições Neoenergia & CAESB</span>
                </span>
              </button>
            </>
          )}

          {activeSubmenu === 'ferramentas' && (
            <>
              <button
                type="button"
                onClick={() => navigate('localizar_condominio')}
                className={subRowClass(activeView === 'localizar_condominio')}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <MapPin className="w-4 h-4 shrink-0 text-slate-400" />
                  <span className="truncate">Localizar Condomínio</span>
                </span>
              </button>
            </>
          )}
        </div>

        {/* Quick Shortcuts Footer */}
        <div className="p-3 border-t border-slate-100 space-y-1 bg-slate-50/50">
          <div className="px-2 pb-1 text-[11px] font-semibold text-slate-400">Acesso Rápido</div>
          <button
            type="button"
            onClick={() => navigate('despesas_mes_atual')}
            className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-xs text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
          >
            <FileText className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span className="truncate">Despesas Mês Atual</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('relatorio_taxa_extra')}
            className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-xs text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
          >
            <BarChart3 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span className="truncate">Taxa Extra</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('relatorios')}
            className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-xs text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span className="truncate">Arrecadações Completas</span>
          </button>

          {onOpenFavorecidos && (
            <button
              type="button"
              onClick={() => {
                onOpenFavorecidos();
                onClose?.();
              }}
              className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-xs text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
            >
              <Users className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span className="truncate">Favorecidos</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
