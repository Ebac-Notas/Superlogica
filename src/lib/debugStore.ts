import { create } from 'zustand';

export interface DebugLog {
  id: string;
  timestamp: number;
  url: string;
  method: string;
  requestBody: any;
  responseStatus: number | null;
  responseBody: any;
  error?: string;
}

interface DebugState {
  logs: DebugLog[];
  addLog: (log: Omit<DebugLog, 'id' | 'timestamp'>) => void;
  clearLogs: () => void;
}

export const useDebugStore = create<DebugState>((set) => ({
  logs: [],
  addLog: (log) => set((state) => ({
    logs: [{ ...log, id: Math.random().toString(36).substring(7), timestamp: Date.now() }, ...state.logs].slice(0, 100)
  })),
  clearLogs: () => set({ logs: [] })
}));
