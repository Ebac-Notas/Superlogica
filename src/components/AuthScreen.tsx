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

let turnstileLoadPromise: Promise<TurnstileApi | null> | null = null;

function loadTurnstileApi(): Promise<TurnstileApi | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (turnstileLoadPromise) return turnstileLoadPromise;

  turnstileLoadPromise = new Promise((resolve) => {
    const existing = document.getElementById(TURNSTILE_SCRIPT_ID) as HTMLScriptElement | null;
    if (existing) {
      existing.addEventListener('load', () => resolve(window.turnstile || null), { once: true });
      existing.addEventListener('error', () => resolve(null), { once: true });
      return;
    }

    const script = document.createElement('script');
    script.id = TURNSTILE_SCRIPT_ID;
    script.src = TURNSTILE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve(window.turnstile || null);
    script.onerror = () => resolve(null);
    document.head.appendChild(script);
  });

  return turnstileLoadPromise;
}

interface AuthScreenProps {
  onLoginSuccess: (session: any) => void;
}

const SUN_RAY_ANGLES = [
  -84, -72, -60, -48, -36, -24, -12, 0, 12, 24, 36, 48, 60, 72, 84,
];

const EbacWatermarkSvg: React.FC<{ className?: string }> = ({ className }) => {
  const cx = 320;
  const cy = 292;
  const rInner = 178;
  const rOuter = 266;

  return (
    <svg
      viewBox="0 0 640 460"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={className}
    >
      {/* Raios radiais do sol estilizados em preto e branco */}
      <g stroke="#0F172A" strokeWidth="5.5" strokeLinecap="round">
        {SUN_RAY_ANGLES.map((deg) => {
          const rad = ((deg - 90) * Math.PI) / 180;
          const x1 = cx + Math.cos(rad) * rInner;
          const y1 = cy + Math.sin(rad) * rInner;
          const x2 = cx + Math.cos(rad) * rOuter;
          const y2 = cy + Math.sin(rad) * rOuter;
          return (
            <line
              key={deg}
              x1={x1.toFixed(1)}
              y1={y1.toFixed(1)}
              x2={x2.toFixed(1)}
              y2={y2.toFixed(1)}
            />
          );
        })}
      </g>

      {/* Semicírculo do sol em cinza monocromático */}
      <path
        d="M 156 300 A 164 164 0 0 1 484 300 Z"
        fill="#475569"
        fillOpacity="0.34"
        stroke="#0F172A"
        strokeWidth="3.5"
      />

      {/* Traços faciais do sol à direita */}
      <circle cx="388" cy="222" r="6" fill="#0F172A" />
      <circle cx="430" cy="222" r="6" fill="#0F172A" />
      <path
        d="M 380 248 Q 410 278 442 248"
        stroke="#0F172A"
        strokeWidth="5.5"
        strokeLinecap="round"
        fill="none"
      />

      {/* Marca registrada ® */}
      <g stroke="#0F172A" strokeWidth="2.8">
        <circle cx="578" cy="264" r="18" fill="none" />
      </g>
      <text
        x="578"
        y="272"
        textAnchor="middle"
        fill="#0F172A"
        fontSize="22"
        fontWeight="700"
        fontFamily="'Plus Jakarta Sans', sans-serif"
      >
        R
      </text>

      {/* Faixa inferior arredondada com tipografia EBAC */}
      <rect
        x="42"
        y="296"
        width="556"
        height="128"
        rx="30"
        fill="#0F172A"
        fillOpacity="0.88"
      />
      <text
        x="320"
        y="386"
        textAnchor="middle"
        fill="#F8FAFC"
        fontSize="94"
        fontWeight="800"
        letterSpacing="26"
        fontFamily="'Plus Jakarta Sans', sans-serif"
      >
        EBAC
      </text>
    </svg>
  );
};

export const AuthScreen: React.FC<AuthScreenProps> = ({ onLoginSuccess }) => {
  const turnstileSiteKey = (import.meta.env.VITE_TURNSTILE_SITE_KEY || '').trim();
  const isTurnstileEnabled = turnstileSiteKey.length > 0;

  const [email, setEmail] = useState(() => {
    try {
      return localStorage.getItem('superlogica_saved_email') || '';
    } catch {
      return '';
    }
  });
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);

  const emailInputRef = useRef<HTMLInputElement>(null);
  const passwordInputRef = useRef<HTMLInputElement>(null);
  const turnstileContainerRef = useRef<HTMLDivElement>(null);
  const turnstileWidgetIdRef = useRef<string | null>(null);
  const captchaTokenRef = useRef<string | null>(null);
  const tokenWaitersRef = useRef<Array<(token: string | null) => void>>([]);

  const resolveTokenWaiters = useCallback((token: string | null) => {
    const waiters = tokenWaitersRef.current.splice(0, tokenWaitersRef.current.length);
    waiters.forEach((fn) => fn(token));
  }, []);

  const resetTurnstileWidget = useCallback(() => {
    captchaTokenRef.current = null;
    setCaptchaToken(null);
    if (window.turnstile && turnstileWidgetIdRef.current) {
      try {
        window.turnstile.reset(turnstileWidgetIdRef.current);
      } catch {
        // ignore widget reset errors
      }
    }
  }, []);

  useEffect(() => {
    if (email.trim()) {
      passwordInputRef.current?.focus();
    } else {
      emailInputRef.current?.focus();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!isTurnstileEnabled) return;
    let cancelled = false;

    loadTurnstileApi().then((api) => {
      if (cancelled || !api || !turnstileContainerRef.current) return;
      if (turnstileWidgetIdRef.current) return;

      turnstileWidgetIdRef.current = api.render(turnstileContainerRef.current, {
        sitekey: turnstileSiteKey,
        appearance: 'interaction-only',
        execution: 'render',
        theme: 'light',
        language: 'pt-br',
        callback: (token: string) => {
          if (cancelled) return;
          captchaTokenRef.current = token;
          setCaptchaToken(token);
          resolveTokenWaiters(token);
        },
        'expired-callback': () => {
          if (cancelled) return;
          captchaTokenRef.current = null;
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
          if (cancelled) return;
          captchaTokenRef.current = null;
          setCaptchaToken(null);
          resolveTokenWaiters(null);
        },
      });
    });

    return () => {
      cancelled = true;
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
  }, [isTurnstileEnabled, turnstileSiteKey, resolveTokenWaiters]);

  const waitForTurnstileToken = useCallback(async (): Promise<string | null> => {
    if (captchaTokenRef.current) return captchaTokenRef.current;

    if (window.turnstile && turnstileWidgetIdRef.current) {
      try {
        window.turnstile.reset(turnstileWidgetIdRef.current);
      } catch {
        // ignore
      }
    }

    return new Promise((resolve) => {
      const timeoutId = window.setTimeout(() => {
        tokenWaitersRef.current = tokenWaitersRef.current.filter((fn) => fn !== listener);
        resolve(captchaTokenRef.current);
      }, 6000);

      const listener = (token: string | null) => {
        window.clearTimeout(timeoutId);
        resolve(token);
      };
      tokenWaitersRef.current.push(listener);
    });
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !password) {
      setErrorMsg('Informe seu login e senha.');
      return;
    }

    setLoading(true);
    setErrorMsg(null);

    try {
      let activeCaptchaToken: string | undefined;
      if (isTurnstileEnabled) {
        const token = captchaToken || (await waitForTurnstileToken());
        if (!token) {
          setErrorMsg(
            'Não foi possível concluir a verificação de segurança automática. Aguarde um instante e tente novamente.'
          );
          setLoading(false);
          return;
        }
        activeCaptchaToken = token;
      }

      const { data, error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
        options: activeCaptchaToken ? { captchaToken: activeCaptchaToken } : undefined,
      });

      if (isTurnstileEnabled) {
        resetTurnstileWidget();
      }

      if (error) {
        setErrorMsg(error.message || 'Credenciais inválidas. Verifique seu login e senha.');
        setLoading(false);
        return;
      }

      if (data.session) {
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

  return (
    <div className="relative min-h-screen bg-slate-50 text-slate-900 flex items-center justify-center px-4 py-12 overflow-hidden">
      {/* Marca d'água estilizada em preto e branco com a logo da EBAC */}
      <div
        aria-hidden="true"
        className="pointer-events-none select-none fixed inset-0 flex items-center justify-center overflow-hidden"
      >
        <EbacWatermarkSvg className="w-[1080px] sm:w-[1380px] max-w-none opacity-[0.085] -rotate-6 translate-y-6 grayscale" />
      </div>

      {/* Card clean semi-translúcido de login */}
      <div className="relative z-10 w-full max-w-sm">
        <div className="bg-white/55 backdrop-blur-md border border-slate-200/80 rounded-2xl shadow-lg shadow-slate-900/5 p-8">
          <h1 className="text-xl font-bold tracking-tight text-slate-900 text-center mb-7">
            EBAC - Superlógica
          </h1>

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
        </div>
      </div>
    </div>
  );
};
