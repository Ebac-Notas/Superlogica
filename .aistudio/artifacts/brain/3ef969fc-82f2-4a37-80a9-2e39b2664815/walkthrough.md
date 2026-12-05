# Security Summary

**Reviewed Files**: 14
**Issues Resolved**: 6

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Missing Sign-In Check on Edge Function | `docs/Upload Edge Functions.txt` | 215 | The Supabase Edge Function forwarded Superlógica and Gemini requests without validating a logged-in Supabase user session inside the handler. | High | Fixed (Redeploy Edge Function) | Added mandatory `verifyAuthenticatedUser()` checking `Authorization: Bearer <jwt>` against `/auth/v1/user`, explicitly rejecting anon/publishable keys and supporting an optional `ALLOWED_USER_EMAILS` allowlist. |
| Hardcoded Fallback Credentials | `docs/Upload Edge Functions.txt` | 25 | `SUPERLOGICA_APP_TOKEN` and `SUPERLOGICA_ACCESS_TOKEN` fell back to literal documentation tokens instead of failing closed when secrets were unset. | High | Fixed (Redeploy Edge Function) | Removed hardcoded fallback strings; the Edge Function now strictly reads Supabase Secrets and returns HTTP `503` if tokens are missing. |
| Wildcard Cross-Origin & Open Action Fallback | `docs/Upload Edge Functions.txt` | 13, 475, 938 | Allowed `*` cross-origin access on an authenticated financial proxy and interpolated unvalidated `acao` paths into upstream Superlógica URLs. | High | Fixed (Redeploy Edge Function) | Replaced `*` with `buildCorsHeaders(req)` enforcing `ALLOWED_ORIGINS` (or `localhost`, `*.github.io`, `*.run.app`) with `Vary: Origin`, and added `isSafeSuperlogicaActionPath()` controller allowlisting blocking `..`, `://`, and unapproved routes. |
| Unauthenticated Local PDF Extraction Route | `server.ts` | 207 | `POST /api/nf/extract` called Gemini without verifying a signed-in user session, allowing unauthenticated callers on the Node server to consume API quota. | High | Fixed | Added `verifySupabaseBearerToken()` checking `Authorization: Bearer <jwt>` against Supabase Auth before calling Gemini, and updated `src/lib/pdfInvoiceService.ts` to forward the session token. |
| Unvalidated Custom Proxy URL & Client Token Headers | `src/lib/supabase.ts`, `src/lib/superlogica.ts` | 7, 3 | Allowed arbitrary custom proxy URLs from browser storage (risking session token redirection) and fell back to sending the public anon key as a Bearer token plus client-side Superlógica token headers. | Medium | Fixed | Restricted custom proxy URLs to `https://*.supabase.co/functions/v1/...`, removed anon-key Bearer fallback, and stopped sending Superlógica token headers from the browser. |
| Dependency Audit Findings | `package.json`, `bun.lock` | 20, 21 | Transitive lockfile dependencies flagged advisories (`express` sub-deps, `vite` dev server, `jspdf > dompurify`, `@google/genai > ws`, `xlsx`). | Medium | Needs Follow-Up | Updated `express` and `jspdf` direct ranges; note that `express`, `vite` dev server, and `@google/genai` do not run on GitHub Pages static hosting, while `xlsx@0.18.5` is the final npm release (used only client-side for user-initiated Excel exports/imports). |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| API Keys & Secrets | `docs/Upload Edge Functions.txt`, `server.ts`, `src/lib/supabase.ts` | Only the public Supabase URL and publishable/anon key exist in the frontend bundle. `SUPERLOGICA_APP_TOKEN`, `SUPERLOGICA_ACCESS_TOKEN`, and `GEMINI_API_KEY` remain strictly server-side in Supabase Secrets / server `process.env`. |
| Session Handling | `src/lib/supabase.ts`, `src/App.tsx` | Supabase user sessions are stored in `sessionStorage` (cleared when the tab closes and on logout) and never persisted in `localStorage`. |
| Safe Rendering | `src/components/*` | React text bindings are used throughout; no raw HTML injection sinks (`dangerouslySetInnerHTML`, `innerHTML`, `eval`) were found in application source files. |
| File Upload Validation | `src/lib/pdfInvoiceService.ts`, `server.ts`, `docs/Upload Edge Functions.txt` | All PDF uploads validate MIME type `application/pdf`, 15 MB max payload size, and binary `%PDF-` magic header both client-side and server-side. |
| GitHub Pages Deployment Hygiene | `.github/workflows/deploy-pages.yml`, `public/assets/aistudio/.gitignore` | Local preview screenshots in `public/assets/aistudio/` are git-ignored and stripped from `dist/` before publishing; workflow uses least-privilege permissions (`contents: read`, `pages: write`, `id-token: write`). |

### Required Operational Follow-Up Before Publishing to GitHub Pages
1. **Redeploy `superlogica-proxy` on Supabase** using the updated `docs/Upload Edge Functions.txt` so JWT validation, origin filtering, and strict secret checks take effect live.
2. **Disable public account sign-ups in Supabase Auth** (*Authentication → Providers → Email → Confirm/Disable "Allow new users to sign up"*), so strangers cannot register their own account against your public Supabase URL.
3. **Configure Supabase Edge Function Secrets**: ensure `SUPERLOGICA_APP_TOKEN`, `SUPERLOGICA_ACCESS_TOKEN`, and `GEMINI_API_KEY` are set, and optionally set `ALLOWED_USER_EMAILS` (your team's emails) and `ALLOWED_ORIGINS` (your `https://<user>.github.io` URL).
4. **Keep the GitHub repository Private if possible** (or avoid placing internal files/real tokens in `docs/`): static GitHub Pages sites serve compiled frontend code publicly, which is safe once all secrets stay in Supabase Secrets and Auth sign-ups are closed.

---

## PoC Verification

### 1. Unauthenticated Request to Edge Function (`superlogica-proxy`)

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Sign-In Verification on Financial Proxy |
| Impact | High |
| Affected File | `docs/Upload Edge Functions.txt:215` |
| Test Scenario | `GET /functions/v1/superlogica-proxy?acao=despesas` with no `Authorization` header or with `Authorization: Bearer sb_publishable_...` |

#### How It Was Fixed
Every non-`OPTIONS` request now passes through `verifyAuthenticatedUser(req)`, which rejects missing tokens and publishable/anon keys immediately, then validates the JWT against `${SUPABASE_URL}/auth/v1/user` and checks `ALLOWED_USER_EMAILS` when configured.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Unauthenticated `GET` request arrives at `serve(async (req) => ...)` (`docs/Upload Edge Functions.txt:266`) | Request enters handler |
| 2 | `verifyAuthenticatedUser(req)` inspects `Authorization` header (`docs/Upload Edge Functions.txt:96-114`) | Missing token or `sb_publishable_` key detected |
| 3 | Handler immediately returns `401 Unauthorized` before building any Superlógica or Gemini request (`docs/Upload Edge Functions.txt:275-286`) | **Blocked Safely** |

#### Conclusion
**Fix Verified** - Unauthenticated callers and raw publishable keys can no longer invoke Superlógica actions or Gemini extraction through `superlogica-proxy`.

---

### 2. Path Traversal / Arbitrary Endpoint via `acao` Parameter

#### Summary
| Field | Value |
|---|---|
| Issue Type | Open Proxy Action Interpolation |
| Impact | High |
| Affected File | `docs/Upload Edge Functions.txt:475, 938` |
| Test Scenario | `GET /functions/v1/superlogica-proxy?acao=../../usuarios/admin` or `POST` with `{"acao": "http://internal/endpoint"}` |

#### How It Was Fixed
Added `isSafeSuperlogicaActionPath()` in both `GET` and `POST`/`PUT`/`DELETE` default fallback branches, rejecting `..`, `://`, `@`, leading `/`, unexpected characters, and any controller outside `ALLOWED_SUPERLOGICA_CONTROLLERS`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Authenticated request arrives with `acao=../../usuarios/admin` | Falls into `default:` branch |
| 2 | `isSafeSuperlogicaActionPath(acao)` checks for `..`, regex match, and `ALLOWED_SUPERLOGICA_CONTROLLERS` (`docs/Upload Edge Functions.txt:81-93`) | Returns `false` |
| 3 | Handler returns `400 Bad Request` (`INVALID_ACTION`) without calling `fetch()` | **Blocked Safely** |

#### Conclusion
**Fix Verified** - Crafted `acao` values cannot traverse paths or reach unintended endpoints on the upstream API.

---

### 3. Unauthenticated Call to Local `/api/nf/extract`

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Sign-In Check on Server AI Route |
| Impact | High |
| Affected File | `server.ts:249` |
| Test Scenario | `POST /api/nf/extract` with valid PDF base64 payload and no `Authorization` header |

#### How It Was Fixed
Added `verifySupabaseBearerToken(req.headers.authorization)` at the start of `POST /api/nf/extract`, validating the Bearer JWT against Supabase Auth before initializing or calling Gemini.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Unauthenticated `POST /api/nf/extract` hits Express route (`server.ts:249`) | Request enters route |
| 2 | `verifySupabaseBearerToken(req.headers.authorization)` runs (`server.ts:213-220`) | Detects missing/invalid Bearer token |
| 3 | Route returns `401 Unauthorized` before `getGeminiClient()` or `generateContent()` is called (`server.ts:251-257`) | **Blocked Safely** |

#### Conclusion
**Fix Verified** - Unauthenticated users cannot trigger server-side Gemini PDF extraction calls.

---

### 4. Malicious Custom Proxy URL in Browser Storage

#### Summary
| Field | Value |
|---|---|
| Issue Type | Session Token Redirection via Unvalidated URL |
| Impact | Medium |
| Affected File | `src/lib/supabase.ts:7` |
| Test Scenario | `localStorage.setItem('superlogica_proxy_url', 'https://attacker.example/steal')` followed by calling `getEdgeFunctionUrl()` |

#### How It Was Fixed
`getEdgeFunctionUrl()` now parses any custom URL and accepts it only when `protocol === 'https:'`, `hostname.endsWith('.supabase.co')`, and `pathname.startsWith('/functions/v1/')`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `getEdgeFunctionUrl()` reads tampered `superlogica_proxy_url` (`src/lib/supabase.ts:9`) | Parses URL via `new URL(...)` |
| 2 | Hostname check `parsed.hostname.endsWith('.supabase.co')` fails (`src/lib/supabase.ts:14`) | Untrusted host rejected |
| 3 | Returns `DEFAULT_EDGE_FUNCTION_URL` (`src/lib/supabase.ts:23`) | **Handled Safely** |

#### Conclusion
**Fix Verified** - Session Bearer tokens can only be sent to verified HTTPS Supabase Edge Function URLs.
