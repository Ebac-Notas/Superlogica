import React, { useEffect } from 'react';
import { AppView } from './Navbar';
import { CondominioItem } from '../types';
import { SidebarOption3TwoTier } from './SidebarVariants';

interface SidebarDrawerProps {
  isOpen: boolean;
  onClose: () => void;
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
}

export const SidebarDrawer: React.FC<SidebarDrawerProps> = ({
  isOpen,
  onClose,
  activeView,
  onSelectView,
  userEmail,
  isAdmin = false,
  onLogout,
  condominios = [],
  selectedCondominioId,
  onSelectCondominio,
  onOpenFavorecidos,
  urgentLembretesCount = 0,
}) => {
  const safeCondominios = condominios || [];

  // Close on Escape
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  return (
    <>
      {/* Drawer Overlay Backdrop */}
      {isOpen && (
        <div
          className="fixed inset-0 bg-slate-950/50 backdrop-blur-2xs z-50 transition-opacity animate-in fade-in duration-150 cursor-pointer"
          onClick={onClose}
        />
      )}

      {/* Slide-out Sidebar Drawer (Permanent 2-Tier Menu) */}
      <aside
        id="app-sidebar-drawer"
        className={`fixed inset-y-0 left-0 z-50 shadow-2xl flex transform transition-transform duration-200 ease-out ${
          isOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
        aria-label="Menu principal"
      >
        <SidebarOption3TwoTier
          activeView={activeView}
          onSelectView={onSelectView}
          userEmail={userEmail}
          isAdmin={isAdmin}
          onLogout={onLogout}
          condominios={safeCondominios}
          selectedCondominioId={selectedCondominioId}
          onSelectCondominio={onSelectCondominio}
          onOpenFavorecidos={onOpenFavorecidos}
          urgentLembretesCount={urgentLembretesCount}
          onClose={onClose}
        />
      </aside>
    </>
  );
};
