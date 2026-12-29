import React, { useState, useEffect, useRef, useCallback } from 'react';
import { supabase } from '../lib/supabase';
import { Eye, EyeOff, AlertCircle } from 'lucide-react';

interface TurnstileRenderOptions {
  sitekey: string;
  appearance?: 'always' | 'execute' | 'interaction-only';
  execution?: 'render' | 'execute';
  theme?: 'light' | 'dark' | 'auto';
  language?: string;
  callback?: (token: string) => void;
  'expired-callback'?: () => void;
  'error-callback'?: () => void;
}

interface TurnstileApi {
  render: (container: HTMLElement, options: TurnstileRenderOptions) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const TURNSTILE_SCRIPT_ID = 'cf-turnstile-api-script';
const TURNSTILE_SCRIPT_SRC =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
// Tokens do Cloudflare Turnstile expiram em 300s; renovamos proativamente após 210s
const TURNSTILE_TOKEN_MAX_AGE_MS = 210_000;

let turnstileLoadPromise: Promise<TurnstileApi | null> | null = null;

function loadTurnstileApi(): Promise<TurnstileApi | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (turnstileLoadPromise) return turnstileLoadPromise;

  turnstileLoadPromise = new Promise((resolve) => {
    const existing = document.getElementById(TURNSTILE_SCRIPT_ID) as HTMLScriptElement | null;
    if (existing) {
      if (window.turnstile) {
        resolve(window.turnstile);
        return;
      }
      // Remove script antigo travado/falho para permitir novo carregamento sem F5
      existing.remove();
    }

    const script = document.createElement('script');
    script.id = TURNSTILE_SCRIPT_ID;
    script.src = TURNSTILE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;

    const fail = () => {
      turnstileLoadPromise = null;
      script.remove();
      resolve(null);
    };

    const loadTimeout = window.setTimeout(() => {
      if (!window.turnstile) fail();
    }, 10000);

    script.onload = () => {
      window.clearTimeout(loadTimeout);
      if (window.turnstile) {
        resolve(window.turnstile);
      } else {
        fail();
      }
    };
    script.onerror = () => {
      window.clearTimeout(loadTimeout);
      fail();
    };
    document.head.appendChild(script);
  });

  return turnstileLoadPromise;
}

function isCaptchaAuthError(message?: string): boolean {
  const m = String(message || '').toLowerCase();
  return (
    m.includes('captcha') ||
    m.includes('turnstile') ||
    m.includes('timeout-or-duplicate') ||
    m.includes('verification process failed')
  );
}

interface AuthScreenProps {
  onLoginSuccess: (session: any) => void;
  initialError?: string | null;
  passwordSetupMode?: 'invite' | 'recovery' | null;
  invitedUserEmail?: string;
  onPasswordSetupComplete?: (session: any) => void;
  onCancelPasswordSetup?: () => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({
  onLoginSuccess,
  initialError = null,
  passwordSetupMode = null,
  invitedUserEmail = '',
  onPasswordSetupComplete,
  onCancelPasswordSetup,
}) => {
  const turnstileSiteKey = (import.meta.env.VITE_TURNSTILE_SITE_KEY || '').trim();
  const isTurnstileEnabled = turnstileSiteKey.length > 0 && !passwordSetupMode;

  const [email, setEmail] = useState(() => {
    try {
      return localStorage.getItem('superlogica_saved_email') || '';
    } catch {
      return '';
    }
  });
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Estado exclusivo do modo de criação/redefinição de senha (convite por e-mail)
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(initialError);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);

  const emailInputRef = useRef<HTMLInputElement>(null);
  const passwordInputRef = useRef<HTMLInputElement>(null);
  const newPasswordInputRef = useRef<HTMLInputElement>(null);
  const turnstileContainerRef = useRef<HTMLDivElement>(null);
  const turnstileWidgetIdRef = useRef<string | null>(null);
  const captchaTokenRef = useRef<string | null>(null);
  const tokenIssuedAtRef = useRef<number>(0);
  const tokenWaitersRef = useRef<Array<(token: string | null) => void>>([]);
  const isMountedRef = useRef<boolean>(true);

  useEffect(() => {
    setErrorMsg(initialError);
  }, [initialError]);

  const resolveTokenWaiters = useCallback((token: string | null) => {
    const waiters = tokenWaitersRef.current.splice(0, tokenWaitersRef.current.length);
    waiters.forEach((fn) => fn(token));
  }, []);

  const hasFreshToken = useCallback((): boolean => {
    if (!captchaTokenRef.current || !tokenIssuedAtRef.current) return false;
    return Date.now() - tokenIssuedAtRef.current < TURNSTILE_TOKEN_MAX_AGE_MS;
  }, []);

  const resetTurnstileWidget = useCallback(() => {
    captchaTokenRef.current = null;
    tokenIssuedAtRef.current = 0;
    setCaptchaToken(null);
    if (window.turnstile && turnstileWidgetIdRef.current) {
      try {
        window.turnstile.reset(turnstileWidgetIdRef.current);
      } catch {
        // ignore widget reset errors
      }
    }
  }, []);

  const ensureTurnstileRendered = useCallback(async (): Promise<boolean> => {
    if (!isTurnstileEnabled) return false;
    const api = await loadTurnstileApi();
    if (!isMountedRef.current || !api || !turnstileContainerRef.current) return false;
    if (turnstileWidgetIdRef.current) return true;

    turnstileWidgetIdRef.current = api.render(turnstileContainerRef.current, {
      sitekey: turnstileSiteKey,
      appearance: 'interaction-only',
      execution: 'render',
      theme: 'light',
      language: 'pt-br',
      callback: (token: string) => {
        if (!isMountedRef.current) return;
        captchaTokenRef.current = token;
        tokenIssuedAtRef.current = Date.now();
        setCaptchaToken(token);
        resolveTokenWaiters(token);
      },
      'expired-callback': () => {
        if (!isMountedRef.current) return;
        captchaTokenRef.current = null;
        tokenIssuedAtRef.current = 0;
        setCaptchaToken(null);
        if (window.turnstile && turnstileWidgetIdRef.current) {
          try {
            window.turnstile.reset(turnstileWidgetIdRef.current);
          } catch {
            // ignore
          }
        }
      },
      'error-callback': () => {
        if (!isMountedRef.current) return;
        captchaTokenRef.current = null;
        tokenIssuedAtRef.current = 0;
        setCaptchaToken(null);
        resolveTokenWaiters(null);
        // Reagenda reset silencioso para se recuperar de falhas transitórias do navegador
        window.setTimeout(() => {
          if (isMountedRef.current && window.turnstile && turnstileWidgetIdRef.current) {
            try {
              window.turnstile.reset(turnstileWidgetIdRef.current);
            } catch {
              // ignore
            }
          }
        }, 1200);
      },
    });
    return Boolean(turnstileWidgetIdRef.current);
  }, [isTurnstileEnabled, turnstileSiteKey, resolveTokenWaiters]);

  useEffect(() => {
    if (passwordSetupMode) {
      newPasswordInputRef.current?.focus();
    } else if (email.trim()) {
      passwordInputRef.current?.focus();
    } else {
      emailInputRef.current?.focus();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [passwordSetupMode]);

  useEffect(() => {
    isMountedRef.current = true;
    if (!isTurnstileEnabled) return;

    void ensureTurnstileRendered();

    // Ao retornar para uma aba que ficou aberta/suspensa, renova proativamente tokens vencidos
    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'hidden') return;
      if (!hasFreshToken()) {
        if (turnstileWidgetIdRef.current && window.turnstile) {
          resetTurnstileWidget();
        } else {
          void ensureTurnstileRendered();
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);

    return () => {
      isMountedRef.current = false;
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      resolveTokenWaiters(null);
      if (window.turnstile && turnstileWidgetIdRef.current) {
        try {
          window.turnstile.remove(turnstileWidgetIdRef.current);
        } catch {
          // ignore
        }
        turnstileWidgetIdRef.current = null;
      }
    };
  }, [isTurnstileEnabled, ensureTurnstileRendered, hasFreshToken, resetTurnstileWidget, resolveTokenWaiters]);

  const waitForTurnstileToken = useCallback(
    async (forceRefresh: boolean = false): Promise<string | null> => {
      if (!forceRefresh && hasFreshToken() && captchaTokenRef.current) {
        return captchaTokenRef.current;
      }

      const ready = await ensureTurnstileRendered();
      if (!ready) return null;

      // Se o token já chegou durante o ensureTurnstileRendered e não é refresh forçado, usa-o
      if (!forceRefresh && hasFreshToken() && captchaTokenRef.current) {
        return captchaTokenRef.current;
      }

      resetTurnstileWidget();

      return new Promise((resolve) => {
        const timeoutId = window.setTimeout(() => {
          tokenWaitersRef.current = tokenWaitersRef.current.filter((fn) => fn !== listener);
          resolve(hasFreshToken() ? captchaTokenRef.current : null);
        }, 12000);

        const listener = (token: string | null) => {
          window.clearTimeout(timeoutId);
          resolve(token);
        };
        tokenWaitersRef.current.push(listener);
      });
    },
    [ensureTurnstileRendered, hasFreshToken, resetTurnstileWidget]
  );

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !password) {
      setErrorMsg('Informe seu login e senha.');
      return;
    }

    setLoading(true);
    setErrorMsg(null);

    try {
      const attemptSignIn = async (forceFreshCaptcha: boolean) => {
        let activeCaptchaToken: string | undefined;
        if (isTurnstileEnabled) {
          const token =
            !forceFreshCaptcha && captchaToken && hasFreshToken()
              ? captchaToken
              : await waitForTurnstileToken(forceFreshCaptcha);
          if (!token) {
            return {
              data: null,
              error: {
                message:
                  'Não foi possível concluir a verificação de segurança automática. Tente clicar em Entrar novamente.',
                isLocalCaptchaTimeout: true,
              },
            };
          }
          activeCaptchaToken = token;
        }

        const result = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
          options: activeCaptchaToken ? { captchaToken: activeCaptchaToken } : undefined,
        });

        if (isTurnstileEnabled) {
          resetTurnstileWidget();
        }

        return result;
      };

      let { data, error } = await attemptSignIn(false);

      // Se o primeiro acesso falhou por token Turnstile expirado/recusado pelo navegador,
      // renova o desafio e tenta automaticamente 1 vez sem exigir F5.
      if (isTurnstileEnabled && error && isCaptchaAuthError(error.message)) {
        const retryResult = await attemptSignIn(true);
        data = retryResult.data;
        error = retryResult.error;
      }

      if (error) {
        setErrorMsg(error.message || 'Credenciais inválidas. Verifique seu login e senha.');
        setLoading(false);
        return;
      }

      if (data?.session) {
        try {
          localStorage.setItem('superlogica_saved_email', email.trim());
        } catch {
          // ignore storage errors
        }
        onLoginSuccess(data.session);
      }
    } catch (err: any) {
      if (isTurnstileEnabled) {
        resetTurnstileWidget();
      }
      setErrorMsg(`Erro de conexão: ${err.message}`);
    } finally {
      setLoading(false);
    }
  };

  const handleSetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (newPassword.length < 8) {
      setErrorMsg('A senha deve ter no mínimo 8 caracteres.');
      return;
    }
    if (!/[A-Za-z]/.test(newPassword) || !/\d/.test(newPassword)) {
      setErrorMsg('A senha deve conter pelo menos uma letra e um número.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMsg('As senhas digitadas não coincidem.');
      return;
    }

    setLoading(true);
    try {
      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) {
        setErrorMsg(
          error.message || 'Não foi possível salvar a senha. O link pode ter expirado.'
        );
        setLoading(false);
        return;
      }

      const { data: refreshed } = await supabase.auth.getSession();
      const confirmedEmail = refreshed.session?.user?.email || invitedUserEmail;
      if (confirmedEmail) {
        try {
          localStorage.setItem('superlogica_saved_email', confirmedEmail);
        } catch {
          // ignore storage errors
        }
      }

      setNewPassword('');
      setConfirmPassword('');
      onPasswordSetupComplete?.(refreshed.session);
    } catch (err: any) {
      setErrorMsg(`Erro de conexão: ${err?.message || 'tente novamente.'}`);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="relative min-h-screen bg-gradient-to-br from-white via-slate-50 to-slate-200/80 text-slate-900 flex items-center justify-center px-4 py-12 overflow-hidden">
      {/* Fundo nativo leve: gradiente suave branco-cinza com luz ambiente e traços arquitetônicos discretos */}
      <div
        aria-hidden="true"
        className="pointer-events-none select-none fixed inset-0 overflow-hidden"
      >
        <div className="absolute -top-32 -left-24 w-[34rem] h-[34rem] rounded-full bg-white/90 blur-3xl" />
        <div className="absolute top-1/3 -right-28 w-[36rem] h-[36rem] rounded-full bg-slate-200/60 blur-3xl" />
        <div className="absolute -bottom-36 left-1/4 w-[30rem] h-[30rem] rounded-full bg-slate-300/35 blur-3xl" />

        <svg
          className="absolute inset-0 w-full h-full opacity-70"
          xmlns="http://www.w3.org/2000/svg"
          preserveAspectRatio="none"
          viewBox="0 0 1440 900"
        >
          <defs>
            <pattern
              id="auth-subtle-grid"
              width="72"
              height="72"
              patternUnits="userSpaceOnUse"
            >
              <path
                d="M 72 0 L 0 0 0 72"
                fill="none"
                stroke="#cbd5e1"
                strokeOpacity="0.38"
                strokeWidth="0.75"
              />
            </pattern>
            <radialGradient id="auth-grid-fade" cx="50%" cy="45%" r="60%">
              <stop offset="0%" stopColor="white" stopOpacity="1" />
              <stop offset="75%" stopColor="white" stopOpacity="0.35" />
              <stop offset="100%" stopColor="white" stopOpacity="0" />
            </radialGradient>
            <mask id="auth-grid-mask">
              <rect width="1440" height="900" fill="url(#auth-grid-fade)" />
            </mask>
            <linearGradient id="auth-arc-stroke" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#ffffff" stopOpacity="0.9" />
              <stop offset="50%" stopColor="#cbd5e1" stopOpacity="0.45" />
              <stop offset="100%" stopColor="#94a3b8" stopOpacity="0.18" />
            </linearGradient>
          </defs>

          <rect width="1440" height="900" fill="url(#auth-subtle-grid)" mask="url(#auth-grid-mask)" />

          <path
            d="M -120 760 Q 420 520 860 660 T 1560 320"
            fill="none"
            stroke="url(#auth-arc-stroke)"
            strokeWidth="1.5"
          />
          <path
            d="M -80 830 Q 480 590 920 720 T 1580 410"
            fill="none"
            stroke="url(#auth-arc-stroke)"
            strokeWidth="1"
          />
          <circle
            cx="1180"
            cy="210"
            r="220"
            fill="none"
            stroke="#cbd5e1"
            strokeOpacity="0.32"
            strokeWidth="1"
          />
          <circle
            cx="1180"
            cy="210"
            r="310"
            fill="none"
            stroke="#cbd5e1"
            strokeOpacity="0.2"
            strokeWidth="1"
          />
        </svg>
      </div>

      {/* Card clean de autenticação */}
      <div className="relative z-10 w-full max-w-sm">
        <div className="bg-white/90 backdrop-blur-md border border-slate-200/80 rounded-2xl shadow-[0_24px_48px_-24px_rgba(15,23,42,0.16)] p-8">
          <div className="w-10 h-1 rounded-full bg-slate-900 mx-auto mb-5" />
          <h1 className="text-xl font-bold tracking-tight text-slate-900 text-center">
            EBAC - Superlógica
          </h1>

          {passwordSetupMode ? (
            <>
              <p className="text-xs text-slate-600 text-center mt-1.5 mb-6">
                {passwordSetupMode === 'recovery'
                  ? 'Defina sua nova senha para recuperar o acesso.'
                  : 'Crie sua senha pessoal para concluir o cadastro.'}
              </p>

              {errorMsg && (
                <div
                  role="alert"
                  className="mb-5 p-3 bg-rose-50/90 border border-rose-200 text-rose-800 rounded-lg text-xs flex items-start gap-2"
                >
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{errorMsg}</span>
                </div>
              )}

              <form onSubmit={handleSetPassword} className="space-y-4">
                {invitedUserEmail && (
                  <div>
                    <label className="block text-sm font-medium text-slate-800 mb-1.5">
                      E-mail
                    </label>
                    <input
                      type="email"
                      value={invitedUserEmail}
                      readOnly
                      disabled
                      className="block w-full px-3.5 py-2.5 bg-slate-100/85 border border-slate-200 rounded-lg text-sm text-slate-600 cursor-not-allowed"
                    />
                  </div>
                )}

                <div>
                  <label
                    htmlFor="auth-new-password"
                    className="block text-sm font-medium text-slate-800 mb-1.5"
                  >
                    Nova senha
                  </label>
                  <div className="relative">
                    <input
                      ref={newPasswordInputRef}
                      id="auth-new-password"
                      type={showNewPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      required
                      minLength={8}
                      placeholder="Mínimo 8 caracteres (letras e números)"
                      className="block w-full pl-3.5 pr-10 py-2.5 bg-white/75 border border-slate-300/90 rounded-lg text-sm text-slate-900 focus:outline-none focus:bg-white/95 focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900 transition-colors"
                    />
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={() => setShowNewPassword((prev) => !prev)}
                      aria-label={showNewPassword ? 'Ocultar senha' : 'Mostrar senha'}
                      className="absolute inset-y-0 right-0 pr-3 flex items-center text-slate-400 hover:text-slate-700 transition-colors cursor-pointer"
                    >
                      {showNewPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="auth-confirm-password"
                    className="block text-sm font-medium text-slate-800 mb-1.5"
                  >
                    Confirmar senha
                  </label>
                  <div className="relative">
                    <input
                      id="auth-confirm-password"
                      type={showConfirmPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      required
                      minLength={8}
                      placeholder="Repita a nova senha"
                      className="block w-full pl-3.5 pr-10 py-2.5 bg-white/75 border border-slate-300/90 rounded-lg text-sm text-slate-900 focus:outline-none focus:bg-white/95 focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900 transition-colors"
                    />
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={() => setShowConfirmPassword((prev) => !prev)}
                      aria-label={showConfirmPassword ? 'Ocultar confirmação' : 'Mostrar confirmação'}
                      className="absolute inset-y-0 right-0 pr-3 flex items-center text-slate-400 hover:text-slate-700 transition-colors cursor-pointer"
                    >
                      {showConfirmPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full mt-2 py-2.5 px-4 rounded-lg text-sm font-semibold text-white bg-slate-900 hover:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-slate-900 disabled:opacity-60 transition-colors cursor-pointer flex items-center justify-center gap-2"
                >
                  {loading ? (
                    <>
                      <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                      <span>Salvando senha...</span>
                    </>
                  ) : (
                    <span>Salvar senha e acessar</span>
                  )}
                </button>

                {onCancelPasswordSetup && (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={onCancelPasswordSetup}
                    className="w-full py-2 text-xs font-medium text-slate-600 hover:text-slate-900 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    Cancelar e voltar ao login
                  </button>
                )}
              </form>
            </>
          ) : (
            <>
              <div className="mb-7" />

              {errorMsg && (
                <div
                  role="alert"
                  className="mb-5 p-3 bg-rose-50/90 border border-rose-200 text-rose-800 rounded-lg text-xs flex items-start gap-2"
                >
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{errorMsg}</span>
                </div>
              )}

              <form onSubmit={handleLogin} className="space-y-4">
                <div>
                  <label
                    htmlFor="auth-email"
                    className="block text-sm font-medium text-slate-800 mb-1.5"
                  >
                    Login
                  </label>
                  <input
                    ref={emailInputRef}
                    id="auth-email"
                    type="email"
                    autoComplete="username"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                    className="block w-full px-3.5 py-2.5 bg-white/75 border border-slate-300/90 rounded-lg text-sm text-slate-900 focus:outline-none focus:bg-white/95 focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900 transition-colors"
                  />
                </div>

                <div>
                  <label
                    htmlFor="auth-password"
                    className="block text-sm font-medium text-slate-800 mb-1.5"
                  >
                    Senha
                  </label>
                  <div className="relative">
                    <input
                      ref={passwordInputRef}
                      id="auth-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      required
                      className="block w-full pl-3.5 pr-10 py-2.5 bg-white/75 border border-slate-300/90 rounded-lg text-sm text-slate-900 focus:outline-none focus:bg-white/95 focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900 transition-colors"
                    />
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                      className="absolute inset-y-0 right-0 pr-3 flex items-center text-slate-400 hover:text-slate-700 transition-colors cursor-pointer"
                    >
                      {showPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                {isTurnstileEnabled && (
                  <div
                    ref={turnstileContainerRef}
                    className="flex justify-center empty:hidden"
                  />
                )}

                <button
                  type="submit"
                  disabled={loading}
                  id="btn-submit-login"
                  className="w-full mt-2 py-2.5 px-4 rounded-lg text-sm font-semibold text-white bg-slate-900 hover:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-slate-900 disabled:opacity-60 transition-colors cursor-pointer flex items-center justify-center gap-2"
                >
                  {loading ? (
                    <>
                      <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                      <span>Entrando...</span>
                    </>
                  ) : (
                    <span>Entrar</span>
                  )}
                </button>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
