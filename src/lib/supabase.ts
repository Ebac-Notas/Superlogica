import { createClient } from '@supabase/supabase-js';

export const DEFAULT_SUPABASE_URL = 'https://foqoiwfvnkevygrrikoh.supabase.co';
export const DEFAULT_SUPABASE_ANON_KEY = 'sb_publishable_s3mgOdmDwUNhFczd8f7sug_jq5Ly99W';
export const DEFAULT_EDGE_FUNCTION_URL = `${DEFAULT_SUPABASE_URL}/functions/v1/superlogica-proxy`;

export function getEdgeFunctionUrl(): string {
  try {
    const custom = localStorage.getItem('superlogica_proxy_url');
    if (custom && custom.trim().length > 5) {
      const parsed = new URL(custom.trim());
      if (
        parsed.protocol === 'https:' &&
        parsed.hostname.endsWith('.supabase.co') &&
        parsed.pathname.startsWith('/functions/v1/')
      ) {
        return parsed.toString();
      }
    }
  } catch {
    // ignore invalid custom URL
  }
  return DEFAULT_EDGE_FUNCTION_URL;
}

export function getSuperlogicaTokens(): { appToken: string; accessToken: string } {
  try {
    return {
      appToken: localStorage.getItem('superlogica_app_token') || '',
      accessToken: localStorage.getItem('superlogica_access_token') || '',
    };
  } catch {
    return { appToken: '', accessToken: '' };
  }
}

export function setSuperlogicaTokens(appToken: string, accessToken: string): void {
  try {
    if (appToken) localStorage.setItem('superlogica_app_token', appToken.trim());
    else localStorage.removeItem('superlogica_app_token');

    if (accessToken) localStorage.setItem('superlogica_access_token', accessToken.trim());
    else localStorage.removeItem('superlogica_access_token');
  } catch {}
}

export const SUPABASE_AUTH_STORAGE_KEY = 'sb-superlogica-session-auth';
export const PENDING_PASSWORD_SETUP_KEY = 'sb-superlogica-pending-password-setup';

function clearLegacyLocalSupabaseTokens(): void {
  try {
    if (typeof window === 'undefined') return;
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && ((k.startsWith('sb-') && k.includes('auth-token')) || k === SUPABASE_AUTH_STORAGE_KEY)) {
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
