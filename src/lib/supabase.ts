import { createClient } from '@supabase/supabase-js';

const CONFIGURED_SUPABASE_URL = (
  import.meta.env.VITE_SUPABASE_URL || 'https://foqoiwfvnkevygrrikoh.supabase.co'
)
  .trim()
  .replace(/\/+$/, '');

const CONFIGURED_SUPABASE_ANON_KEY = (
  import.meta.env.VITE_SUPABASE_ANON_KEY || 'sb_publishable_s3mgOdmDwUNhFczd8f7sug_jq5Ly99W'
).trim();

export const DEFAULT_SUPABASE_URL = CONFIGURED_SUPABASE_URL;
export const DEFAULT_SUPABASE_ANON_KEY = CONFIGURED_SUPABASE_ANON_KEY;
export const DEFAULT_EDGE_FUNCTION_URL = `${DEFAULT_SUPABASE_URL}/functions/v1/superlogica-proxy`;

const LEGACY_INSECURE_STORAGE_KEYS = [
  'superlogica_proxy_url',
  'superlogica_app_token',
  'superlogica_access_token',
];

export function getEdgeFunctionUrl(): string {
  // Produção: URL do proxy é estritamente travada ao projeto Supabase configurado
  // (bloqueia redirecionamento malicioso do Bearer JWT via localStorage).
  if (import.meta.env.DEV) {
    try {
      const custom = sessionStorage.getItem('dev_superlogica_proxy_url');
      if (custom && custom.trim().length > 5) {
        const parsed = new URL(custom.trim());
        const expectedHost = new URL(DEFAULT_SUPABASE_URL).hostname;
        if (
          parsed.protocol === 'https:' &&
          parsed.hostname === expectedHost &&
          parsed.pathname.startsWith('/functions/v1/')
        ) {
          return parsed.toString();
        }
      }
    } catch {
      // ignore invalid custom URL
    }
  }
  return DEFAULT_EDGE_FUNCTION_URL;
}

export const SUPABASE_AUTH_STORAGE_KEY = 'sb-superlogica-session-auth';
export const PENDING_PASSWORD_SETUP_KEY = 'sb-superlogica-pending-password-setup';

function clearLegacyLocalSupabaseTokens(): void {
  try {
    if (typeof window === 'undefined') return;
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (
        k &&
        ((k.startsWith('sb-') && k.includes('auth-token')) ||
          k === SUPABASE_AUTH_STORAGE_KEY ||
          LEGACY_INSECURE_STORAGE_KEYS.includes(k))
      ) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach((k) => window.localStorage.removeItem(k));
  } catch {
    // ignore storage access issues
  }
}

export function clearAllSupabaseSessionStorage(): void {
  try {
    if (typeof window === 'undefined') return;
    for (const store of [window.localStorage, window.sessionStorage]) {
      const keysToRemove: string[] = [];
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        if (
          k &&
          ((k.startsWith('sb-') && k.includes('auth-token')) ||
            k === SUPABASE_AUTH_STORAGE_KEY ||
            k === PENDING_PASSWORD_SETUP_KEY)
        ) {
          keysToRemove.push(k);
        }
      }
      keysToRemove.forEach((k) => store.removeItem(k));
    }
  } catch {
    // ignore storage access issues
  }
}

clearLegacyLocalSupabaseTokens();

const browserSessionStorage = typeof window !== 'undefined' ? window.sessionStorage : undefined;

export const supabase = createClient(DEFAULT_SUPABASE_URL, DEFAULT_SUPABASE_ANON_KEY, {
  auth: {
    storage: browserSessionStorage,
    storageKey: SUPABASE_AUTH_STORAGE_KEY,
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
  },
});
