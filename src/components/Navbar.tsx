import React from 'react';
import { Building2, LogOut, PlusCircle, ListOrdered, Repeat, TestTube2, LayoutGrid } from 'lucide-react';

export type AppView = 'form' | 'expenses_overview' | 'pending_recurrent' | 'daily_liquidation' | 'recurrence_control' | 'lembretes' | 'repositorio_notas' | 'inscricoes_consumo' | 'whatsapp_reminders' | 'batch_import' | 'pdf_launch' | 'folha_pagamento' | 'relatorio_taxa_extra' | 'relatorio_fundo_reserva' | 'relatorio_saldos_atuais' | 'relatorio_demonstrativo_acumulado' | 'relatorios' | 'despesas_mes_atual' | 'localizar_condominio' | 'list_all' | 'list_avulsas' | 'list_recorrentes' | 'test_condominios' | 'debug_proxy' | 'admin_privado';

interface NavbarProps {
  userEmail: string;
  activeView: AppView;
  onSelectView: (view: AppView) => void;
  onLogout: () => void;
  countTotal?: number;
  countAvulsas?: number;
  countRecorrentes?: number;
  countPendingRecurrent?: number;
}

export const Navbar: React.FC<NavbarProps> = ({
  userEmail,
  activeView,
  onSelectView,
  onLogout,
  countTotal = 0,
  countAvulsas = 0,
  countRecorrentes = 0,
  countPendingRecurrent = 0,
}) => {
  return (
    <header className="bg-white border-b border-slate-200 sticky top-0 z-30 shadow-xs">
      <div className="max-w-6xl mx-auto px-4 sm:px-6">
        <div className="flex items-center justify-between h-14">
          {/* Logo and Brand */}
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-blue-600 flex items-center justify-center text-white shadow-xs">
              <Building2 className="w-4 h-4" />
            </div>
            <div>
              <span className="font-bold text-slate-900 tracking-tight text-sm">Superlógica</span>
              <span className="text-slate-400 mx-1.5 font-light">/</span>
              <span className="text-xs text-slate-600 font-medium">Gestão de Despesas</span>
            </div>
          </div>

          {/* Navigation View Switcher */}
          <nav className="hidden sm:flex items-center gap-1 bg-slate-100 p-1 rounded-xl">
            <button
              type="button"
              id="nav-btn-form"
              onClick={() => onSelectView('form')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center gap-1.5 cursor-pointer ${
                activeView === 'form'
                  ? 'bg-white text-blue-600 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <PlusCircle className="w-3.5 h-3.5" />
              <span>Lançar Despesa</span>
            </button>

            <button
              type="button"
              id="nav-btn-list-all"
              onClick={() => onSelectView('list_all')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center gap-1.5 cursor-pointer ${
                activeView === 'list_all'
                  ? 'bg-white text-blue-600 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              <span>Todas as Despesas</span>
              {countTotal > 0 && (
                <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-blue-100 text-blue-700 font-semibold">
                  {countTotal}
                </span>
              )}
            </button>

            <button
              type="button"
              id="nav-btn-list-avulsas"
              onClick={() => onSelectView('list_avulsas')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center gap-1.5 cursor-pointer ${
                activeView === 'list_avulsas'
                  ? 'bg-white text-blue-600 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <ListOrdered className="w-3.5 h-3.5" />
              <span>Avulsas</span>
              {countAvulsas > 0 && (
                <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-slate-200 text-slate-700">
                  {countAvulsas}
                </span>
              )}
            </button>

            <button
              type="button"
              id="nav-btn-pending-recurrent"
              onClick={() => onSelectView('pending_recurrent')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center gap-1.5 cursor-pointer ${
                activeView === 'pending_recurrent'
                  ? 'bg-purple-600 text-white shadow-xs'
                  : 'text-purple-700 hover:text-purple-900 hover:bg-purple-50'
              }`}
            >
              <Repeat className="w-3.5 h-3.5" />
              <span>Pendências Recorrentes</span>
              {countPendingRecurrent !== undefined && countPendingRecurrent > 0 && (
                <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
                  activeView === 'pending_recurrent' ? 'bg-white text-purple-800' : 'bg-amber-100 text-amber-800'
                }`}>
                  {countPendingRecurrent}
                </span>
              )}
            </button>

            <button
              type="button"
              id="nav-btn-whatsapp-reminders"
              onClick={() => onSelectView('whatsapp_reminders')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center gap-1.5 cursor-pointer ${
                activeView === 'whatsapp_reminders'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-emerald-700 hover:text-emerald-900 hover:bg-emerald-50'
              }`}
            >
              <span className="text-xs">💬</span>
              <span>Lembretes WhatsApp</span>
            </button>

            <button
              type="button"
              id="nav-btn-list-recorrentes"
              onClick={() => onSelectView('list_recorrentes')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center gap-1.5 cursor-pointer ${
                activeView === 'list_recorrentes'
                  ? 'bg-white text-blue-600 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Repeat className="w-3.5 h-3.5" />
              <span>Recorrentes</span>
              {countRecorrentes > 0 && (
                <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-purple-100 text-purple-700 font-semibold">
                  {countRecorrentes}
                </span>
              )}
            </button>

            <button
              type="button"
              id="nav-btn-test-condominios"
              onClick={() => onSelectView('test_condominios')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center gap-1.5 cursor-pointer ${
                activeView === 'test_condominios'
                  ? 'bg-blue-600 text-white shadow-xs'
                  : 'text-blue-700 hover:text-blue-900 hover:bg-blue-50/80 font-medium'
              }`}
            >
              <TestTube2 className="w-3.5 h-3.5 text-amber-500" />
              <span>Teste API Condomínios</span>
            </button>
            
            <button
              type="button"
              id="nav-btn-debug-proxy"
              onClick={() => onSelectView('debug_proxy')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center gap-1.5 cursor-pointer ${
                activeView === 'debug_proxy'
                  ? 'bg-red-600 text-white shadow-xs'
                  : 'text-red-600 hover:bg-red-50'
              }`}
            >
              <TestTube2 className="w-3.5 h-3.5" />
              <span>Debug API (Logs)</span>
            </button>
          </nav>

          {/* User Email & Logout */}
          <div className="flex items-center gap-3">
            <span className="text-xs text-slate-500 font-mono hidden md:inline">
              {userEmail}
            </span>
            <button
              type="button"
              onClick={onLogout}
              className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
              title="Sair da conta"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Mobile Navigation Tabs */}
        <div className="sm:hidden flex items-center justify-around py-2 border-t border-slate-100 bg-slate-50/70 -mx-4 px-4 text-xs font-medium">
          <button
            type="button"
            onClick={() => onSelectView('form')}
            className={`py-1 px-2 rounded-lg ${
              activeView === 'form' ? 'bg-white text-blue-600 shadow-xs font-semibold' : 'text-slate-600'
            }`}
          >
            Lançar
          </button>
          <button
            type="button"
            onClick={() => onSelectView('list_all')}
            className={`py-1 px-2 rounded-lg ${
              activeView === 'list_all' ? 'bg-white text-blue-600 shadow-xs font-semibold' : 'text-slate-600'
            }`}
          >
            Todas ({countTotal})
          </button>
          <button
            type="button"
            onClick={() => onSelectView('list_avulsas')}
            className={`py-1 px-2 rounded-lg ${
              activeView === 'list_avulsas' ? 'bg-white text-blue-600 shadow-xs font-semibold' : 'text-slate-600'
            }`}
          >
            Avulsas ({countAvulsas})
          </button>
          <button
            type="button"
            onClick={() => onSelectView('list_recorrentes')}
            className={`py-1 px-2 rounded-lg ${
              activeView === 'list_recorrentes' ? 'bg-white text-blue-600 shadow-xs font-semibold' : 'text-slate-600'
            }`}
          >
            Recorrentes ({countRecorrentes})
          </button>
          <button
            type="button"
            onClick={() => onSelectView('test_condominios')}
            className={`py-1 px-2 rounded-lg ${
              activeView === 'test_condominios' ? 'bg-blue-600 text-white shadow-xs font-semibold' : 'text-blue-700'
            }`}
          >
            🧪 API
          </button>
        </div>
      </div>
    </header>
  );
};
