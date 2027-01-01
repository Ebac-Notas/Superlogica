import React, { useState, useEffect, useCallback, lazy, Suspense } from 'react';
import {
  supabase,
  clearAllSupabaseSessionStorage,
  PENDING_PASSWORD_SETUP_KEY,
} from './lib/supabase';
import { AuthScreen } from './components/AuthScreen';

// Todo o sistema interno fica fora do pacote inicial e só é baixado após autenticação confirmada.
const AuthenticatedApp = lazy(() => import('./AuthenticatedApp'));

async function unlockProtectedAppBundle(accessToken: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch('/api/auth/gate', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'X-Requested-With': 'XMLHttpRequest',
      },
    });
    if (res.ok) {
      return { ok: true };
    }
    // Em hospedagem estática (ex.: GitHub Pages), /api/auth/gate não existe (404/405): prossegue normalmente.
    if (res.status === 404 || res.status === 405) {
      return { ok: true };
    }
    const payload = await res.json().catch(() => null);
    return {
      ok: false,
      error: payload?.error || 'Sessão não autorizada pelo servidor. Faça login novamente.',
    };
  } catch {
    // Ambiente sem backend /api local (hospedagem estática)
    return { ok: true };
  }
}

async function clearProtectedAppBundleCookie(): Promise<void> {
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'X-Requested-With': 'XMLHttpRequest',
      },
    });
  } catch {
    // ignora em hospedagem estática
  }
}

export default function App() {
  const [session, setSession] = useState<any>(null);
  const [authLoading, setAuthLoading] = useState<boolean>(true);
  const [bundleUnlocked, setBundleUnlocked] = useState<boolean>(false);
  const [passwordSetupMode, setPasswordSetupMode] = useState<'invite' | 'recovery' | null>(null);
  const [authUrlError, setAuthUrlError] = useState<string | null>(null);
  const [postLoginToast, setPostLoginToast] = useState<string | null>(null);

  // Supabase Auth listener: carrega exclusivamente a camada de autenticação no bundle público
  useEffect(() => {
    let isMounted = true;

    const scrubAuthUrl = () => {
      try {
        if (typeof window !== 'undefined' && (window.location.hash || window.location.search)) {
          window.history.replaceState(null, '', window.location.pathname);
        }
      } catch {
        // ignore history errors
      }
    };

    const readPendingSetupFlag = (): 'invite' | 'recovery' | null => {
      try {
        const flag = window.sessionStorage.getItem(PENDING_PASSWORD_SETUP_KEY);
        return flag === 'invite' || flag === 'recovery' ? flag : null;
      } catch {
        return null;
      }
    };

    const writePendingSetupFlag = (mode: 'invite' | 'recovery' | null) => {
      try {
        if (mode) window.sessionStorage.setItem(PENDING_PASSWORD_SETUP_KEY, mode);
        else window.sessionStorage.removeItem(PENDING_PASSWORD_SETUP_KEY);
      } catch {
        // ignore storage errors
      }
    };

    const mapSafeUrlError = (errorCode: string | null): string => {
      if (errorCode === 'otp_expired') {
        return 'O link de convite ou redefinição expirou ou já foi utilizado. Solicite um novo link ao administrador.';
      }
      return 'Não foi possível validar o link de acesso. Solicite um novo convite ao administrador.';
    };

    const initAuth = async () => {
      try {
        const rawHash = typeof window !== 'undefined' ? window.location.hash.replace(/^#/, '') : '';
        const rawSearch =
          typeof window !== 'undefined' ? window.location.search.replace(/^\?/, '') : '';
        const hashParams = new URLSearchParams(rawHash);
        const searchParams = new URLSearchParams(rawSearch);

        const urlError = hashParams.get('error') || searchParams.get('error');
        const urlErrorCode = hashParams.get('error_code') || searchParams.get('error_code');

        if (urlError || urlErrorCode) {
          scrubAuthUrl();
          writePendingSetupFlag(null);
          if (isMounted) {
            setAuthUrlError(mapSafeUrlError(urlErrorCode || urlError));
            setPasswordSetupMode(null);
            setSession(null);
          }
          return;
        }

        const hashType = hashParams.get('type');
        const hashAccessToken = hashParams.get('access_token');
        const hashRefreshToken = hashParams.get('refresh_token');

        if (
          hashAccessToken &&
          hashRefreshToken &&
          (hashType === 'invite' || hashType === 'recovery')
        ) {
          scrubAuthUrl();
          writePendingSetupFlag(hashType);
          const { data, error } = await supabase.auth.setSession({
            access_token: hashAccessToken,
            refresh_token: hashRefreshToken,
          });
          if (!isMounted) return;
          if (error || !data.session) {
            writePendingSetupFlag(null);
            setAuthUrlError(mapSafeUrlError('otp_expired'));
            setPasswordSetupMode(null);
            setSession(null);
          } else {
            setAuthUrlError(null);
            setPasswordSetupMode(hashType);
            setSession(data.session);
          }
          return;
        }

        const queryType = searchParams.get('type');
        const queryTokenHash = searchParams.get('token_hash');

        if (queryTokenHash && (queryType === 'invite' || queryType === 'recovery')) {
          scrubAuthUrl();
          writePendingSetupFlag(queryType);
          const { data, error } = await supabase.auth.verifyOtp({
            token_hash: queryTokenHash,
            type: queryType,
          });
          if (!isMounted) return;
          if (error || !data.session) {
            writePendingSetupFlag(null);
            setAuthUrlError(mapSafeUrlError('otp_expired'));
            setPasswordSetupMode(null);
            setSession(null);
          } else {
            setAuthUrlError(null);
            setPasswordSetupMode(queryType);
            setSession(data.session);
          }
          return;
        }

        const timeoutPromise = new Promise<{ data: { session: any } }>((_, reject) =>
          setTimeout(() => reject(new Error('timeout')), 3000)
        );
        const sessionPromise = supabase.auth.getSession();
        const res = await Promise.race([sessionPromise, timeoutPromise]);
        if (isMounted) {
          const activeSession = res?.data?.session ?? null;
          setSession(activeSession);
          if (activeSession) {
            setPasswordSetupMode(readPendingSetupFlag());
          } else {
            writePendingSetupFlag(null);
            setPasswordSetupMode(null);
          }
        }
      } catch {
        if (isMounted) {
          setSession(null);
          setPasswordSetupMode(null);
        }
      } finally {
        if (isMounted) {
          setAuthLoading(false);
        }
      }
    };

    initAuth();

    const { data: authListener } = supabase.auth.onAuthStateChange((event, userSession) => {
      if (!isMounted) return;
      if (event === 'PASSWORD_RECOVERY') {
        writePendingSetupFlag('recovery');
        setPasswordSetupMode('recovery');
      } else if (!userSession) {
        writePendingSetupFlag(null);
        setPasswordSetupMode(null);
        setBundleUnlocked(false);
      }
      setSession((prev: any) => {
        if (!userSession) return null;
        if (
          prev?.access_token === userSession?.access_token &&
          prev?.user?.id === userSession?.user?.id
        ) {
          return prev;
        }
        return userSession;
      });
      setAuthLoading(false);
    });

    return () => {
      isMounted = false;
      authListener?.subscription?.unsubscribe();
    };
  }, []);

  const handleLogout = useCallback(async () => {
    const currentEmail = session?.user?.email;
    if (currentEmail) {
      try {
        localStorage.setItem('superlogica_saved_email', currentEmail);
      } catch {
        // ignore storage errors
      }
    }

    setBundleUnlocked(false);
    setPasswordSetupMode(null);
    setAuthUrlError(null);
    setPostLoginToast(null);
    try {
      sessionStorage.removeItem('sl_active_condominio_id');
      sessionStorage.removeItem(PENDING_PASSWORD_SETUP_KEY);
    } catch {
      // ignore storage errors
    }
    setSession(null);

    await clearProtectedAppBundleCookie();

    try {
      await supabase.auth.signOut();
    } catch {
      try {
        await supabase.auth.signOut({ scope: 'local' });
      } catch {
        // ignore
      }
    } finally {
      clearAllSupabaseSessionStorage();
    }
  }, [session?.user?.email]);

  // Libera o cookie de acesso aos chunks protegidos no servidor antes de baixar o módulo autenticado
  const activeAccessToken = !passwordSetupMode ? session?.access_token || '' : '';
  useEffect(() => {
    if (!activeAccessToken) {
      setBundleUnlocked(false);
      return;
    }

    let cancelled = false;
    unlockProtectedAppBundle(activeAccessToken).then((result) => {
      if (cancelled) return;
      if (result.ok) {
        setBundleUnlocked(true);
      } else {
        setBundleUnlocked(false);
        setAuthUrlError(result.error || 'Sessão inválida ou não autorizada.');
        void handleLogout();
      }
    });

    return () => {
      cancelled = true;
    };
  }, [activeAccessToken, handleLogout]);

  if (authLoading) {
    return (
      <div className="min-h-screen bg-slate-900 flex items-center justify-center">
        <div className="text-center space-y-3">
          <div className="w-8 h-8 border-2 border-blue-500/30 border-t-blue-500 rounded-full animate-spin mx-auto" />
          <p className="text-xs text-slate-400 font-medium">Carregando aplicação...</p>
        </div>
      </div>
    );
  }

  // Não autenticado ou aguardando criação de senha:
  // mantém todo o sistema interno fora do navegador até autenticação confirmada.
  if (!session || passwordSetupMode) {
    return (
      <AuthScreen
        initialError={authUrlError}
        passwordSetupMode={passwordSetupMode}
        invitedUserEmail={session?.user?.email || ''}
        onPasswordSetupComplete={(updatedSession) => {
          try {
            window.sessionStorage.removeItem(PENDING_PASSWORD_SETUP_KEY);
          } catch {
            // ignore storage errors
          }
          setPostLoginToast(
            passwordSetupMode === 'recovery'
              ? 'Nova senha salva com sucesso!'
              : 'Senha criada com sucesso! Bem-vindo(a) ao sistema.'
          );
          setPasswordSetupMode(null);
          setAuthUrlError(null);
          if (updatedSession) {
            setSession(updatedSession);
          }
        }}
        onCancelPasswordSetup={handleLogout}
        onLoginSuccess={(userSession) => {
          try {
            window.sessionStorage.removeItem(PENDING_PASSWORD_SETUP_KEY);
          } catch {
            // ignore storage errors
          }
          setPasswordSetupMode(null);
          setAuthUrlError(null);
          if (userSession) {
            setSession(userSession);
          }
        }}
      />
    );
  }

  if (!bundleUnlocked) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center">
        <div className="text-center space-y-3">
          <div className="w-8 h-8 border-2 border-blue-600/25 border-t-blue-600 rounded-full animate-spin mx-auto" />
          <p className="text-xs text-slate-500 font-medium">Validando sessão...</p>
        </div>
      </div>
    );
  }

  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center">
          <div className="text-center space-y-3">
            <div className="w-8 h-8 border-2 border-blue-600/25 border-t-blue-600 rounded-full animate-spin mx-auto" />
            <p className="text-xs text-slate-500 font-medium">Carregando sistema...</p>
          </div>
        </div>
      }
    >
      <AuthenticatedApp
        session={session}
        initialToast={postLoginToast}
        onClearInitialToast={() => setPostLoginToast(null)}
        onLogout={handleLogout}
      />
    </Suspense>
  );
}
