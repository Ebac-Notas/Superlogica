import 'dotenv/config';
import express from 'express';
import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const MAX_PDF_BYTES = 15 * 1024 * 1024; // 15 MB por arquivo

const ALLOWED_MODELS = new Set(['gemini-3.1-flash-lite', 'gemini-4-hydrogen']);

const PDF_EXTRACTION_SYSTEM_INSTRUCTION = `Você é um especialista contábil e fiscal em administradoras de condomínios no Brasil.
Analise cuidadosamente TODAS as páginas do PDF enviado (pode ser uma Nota Fiscal de Serviços NFS-e, NF-e/DANFE, Fatura, Recibo, Boleto bancário isolado, ou um único PDF contendo Nota Fiscal + 1 ou mais Boletos).

REGRAS CRÍTICAS DE EXTRAÇÃO:
1. Classifique "tipoArquivo":
   - "nf_com_boleto": quando o PDF contiver tanto a Nota Fiscal/Fatura/Recibo quanto 1 ou mais boletos bancários/fichas de compensação.
   - "nota_fiscal": quando o PDF contiver apenas Nota Fiscal, DANFE, Fatura ou Recibo (sem ficha de compensação de boleto).
   - "boleto": quando o PDF contiver apenas 1 ou mais boletos bancários / guias de cobrança sem o corpo fiscal da nota.
   - "outro": se o documento não for nota fiscal nem boleto.
2. Tomador vs. Emissor (NÃO CONFUNDA):
   - "tomador": é o CONDOMÍNIO (Tomador do Serviço / Destinatário / Pagador / Sacado). Extraia o CNPJ com 14 dígitos e a razão social.
   - "emissor": é o FORNECEDOR (Prestador de Serviços / Emitente / Beneficiário / Cedente). Extraia CPF ou CNPJ (11 ou 14 dígitos), razão social, nome fantasia e UF.
3. Datas: sempre no formato ISO YYYY-MM-DD. Se não constar explicitamente no documento, retorne string vazia "". NUNCA invente data de vencimento se a nota fiscal não informar.
4. Valores numéricos: sempre números decimais com ponto (ex: 1234.56). Use 0 quando ausente.
   - "valorBruto": valor total bruto dos serviços/produtos ANTES de descontar retenções de impostos.
   - "valorLiquido": valor líquido efetivamente a pagar ao fornecedor (se não vier explícito, calcule valorBruto menos os impostos efetivamente retidos).
5. Impostos Retidos (4 tributos):
   - "iss": ISS / ISSQN. Só marque retido=true se o ISS for RETIDO PELO TOMADOR (deduzido do valor líquido). Se o imposto for devido pelo prestador ("ISS Retido: Não"), marque retido=false e valor=0.
   - "pcc": PIS + COFINS + CSLL (CSRF 4,65%). Se PIS, COFINS e CSLL aparecerem em campos separados na nota, SOME os valores deles em "pcc.valor" e as alíquotas em "pcc.aliquota", marcando retido=true se retidos/deduzidos.
   - "inss": INSS / Retenção Previdenciária (ex: 11%).
   - "ir": IR / IRRF / Imposto de Renda Retido na Fonte (ex: 1,5% ou 1%).
   Leia também o campo "Discriminação dos Serviços" / "Outras Informações" / "Observações", pois muitas prefeituras destacam retenções apenas no texto livre.
6. Boletos: extraia TODOS os boletos/duplicatas presentes no PDF em "boletos[]".
   - "linhaDigitavel": extraia somente os dígitos (47 dígitos para boleto bancário ou 48 dígitos para guia/convênio). Confira cada bloco com máxima atenção.
   - "numeroDocumentoRef": número do documento / nº da NF / duplicata impresso no boleto (ajuda a vincular boleto avulso à sua NF).
   - "parcelaLabel": ex: "1/2", "2/3" se constar no boleto, ou "".`;

const PDF_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    tipoArquivo: {
      type: Type.STRING,
      enum: ['nota_fiscal', 'boleto', 'nf_com_boleto', 'outro'],
    },
    confianca: { type: Type.NUMBER },
    resumoAlerta: { type: Type.STRING },
    tomador: {
      type: Type.OBJECT,
      properties: {
        cnpj: { type: Type.STRING },
        razaoSocial: { type: Type.STRING },
      },
      required: ['cnpj', 'razaoSocial'],
    },
    emissor: {
      type: Type.OBJECT,
      properties: {
        cpfCnpj: { type: Type.STRING },
        razaoSocial: { type: Type.STRING },
        nomeFantasia: { type: Type.STRING },
        uf: { type: Type.STRING },
      },
      required: ['cpfCnpj', 'razaoSocial', 'nomeFantasia', 'uf'],
    },
    documento: {
      type: Type.OBJECT,
      properties: {
        tipoDocumento: { type: Type.STRING },
        numero: { type: Type.STRING },
        dataEmissao: { type: Type.STRING },
        dataVencimentoNota: { type: Type.STRING },
        descricaoServicos: { type: Type.STRING },
        valorBruto: { type: Type.NUMBER },
        valorLiquido: { type: Type.NUMBER },
      },
      required: [
        'tipoDocumento',
        'numero',
        'dataEmissao',
        'dataVencimentoNota',
        'descricaoServicos',
        'valorBruto',
        'valorLiquido',
      ],
    },
    impostos: {
      type: Type.OBJECT,
      properties: {
        iss: {
          type: Type.OBJECT,
          properties: {
            valor: { type: Type.NUMBER },
            aliquota: { type: Type.NUMBER },
            retido: { type: Type.BOOLEAN },
          },
          required: ['valor', 'aliquota', 'retido'],
        },
        pcc: {
          type: Type.OBJECT,
          properties: {
            valor: { type: Type.NUMBER },
            aliquota: { type: Type.NUMBER },
            retido: { type: Type.BOOLEAN },
          },
          required: ['valor', 'aliquota', 'retido'],
        },
        inss: {
          type: Type.OBJECT,
          properties: {
            valor: { type: Type.NUMBER },
            aliquota: { type: Type.NUMBER },
            retido: { type: Type.BOOLEAN },
          },
          required: ['valor', 'aliquota', 'retido'],
        },
        ir: {
          type: Type.OBJECT,
          properties: {
            valor: { type: Type.NUMBER },
            aliquota: { type: Type.NUMBER },
            retido: { type: Type.BOOLEAN },
          },
          required: ['valor', 'aliquota', 'retido'],
        },
      },
      required: ['iss', 'pcc', 'inss', 'ir'],
    },
    boletos: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          vencimento: { type: Type.STRING },
          valor: { type: Type.NUMBER },
          linhaDigitavel: { type: Type.STRING },
          nossoNumero: { type: Type.STRING },
          numeroDocumentoRef: { type: Type.STRING },
          parcelaLabel: { type: Type.STRING },
        },
        required: [
          'vencimento',
          'valor',
          'linhaDigitavel',
          'nossoNumero',
          'numeroDocumentoRef',
          'parcelaLabel',
        ],
      },
    },
  },
  required: [
    'tipoArquivo',
    'confianca',
    'resumoAlerta',
    'tomador',
    'emissor',
    'documento',
    'impostos',
    'boletos',
  ],
};

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function validatePdfBase64(raw: unknown): { ok: true; cleanBase64: string; decodedBytes: number } | { ok: false; error: string } {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { ok: false, error: 'Arquivo PDF em base64 não informado.' };
  }
  const cleanBase64 = raw.replace(/^data:application\/pdf;base64,/i, '').replace(/\s+/g, '');
  if (!cleanBase64 || !/^[A-Za-z0-9+/=]+$/.test(cleanBase64)) {
    return { ok: false, error: 'Conteúdo base64 do PDF inválido.' };
  }
  const decodedBytes = Buffer.byteLength(cleanBase64, 'base64');
  if (decodedBytes > MAX_PDF_BYTES) {
    return { ok: false, error: 'Arquivo PDF excede o limite máximo de 15 MB.' };
  }
  const head = Buffer.from(cleanBase64.slice(0, 16), 'base64').toString('ascii');
  if (!head.startsWith('%PDF-')) {
    return { ok: false, error: 'Arquivo inválido: assinatura binária %PDF- não encontrada.' };
  }
  return { ok: true, cleanBase64, decodedBytes };
}

const SUPABASE_AUTH_URL = (
  process.env.SUPABASE_URL || 'https://foqoiwfvnkevygrrikoh.supabase.co'
).replace(/\/+$/, '');
const SUPABASE_PUBLIC_KEY = (
  process.env.SUPABASE_ANON_KEY || 'sb_publishable_s3mgOdmDwUNhFczd8f7sug_jq5Ly99W'
).trim();
const ALLOWED_USER_EMAILS = (process.env.ALLOWED_USER_EMAILS || '')
  .split(',')
  .map((e) => e.trim().toLowerCase())
  .filter(Boolean);
const ALLOWED_DOMAINS = (process.env.ALLOWED_DOMAINS || '')
  .split(',')
  .map((d) => d.trim().toLowerCase().replace(/^@+/, ''))
  .filter(Boolean);

function isEmailAuthorized(email: string): boolean {
  if (ALLOWED_USER_EMAILS.length === 0 && ALLOWED_DOMAINS.length === 0) {
    return true;
  }
  const normalized = email.trim().toLowerCase();
  if (!normalized) return false;
  if (ALLOWED_USER_EMAILS.includes(normalized)) {
    return true;
  }
  const parts = normalized.split('@');
  if (parts.length === 2 && parts[0] && parts[1]) {
    return ALLOWED_DOMAINS.includes(parts[1]);
  }
  return false;
}

async function verifySupabaseBearerToken(
  authHeader: string | undefined
): Promise<{ ok: true; userId: string; email: string } | { ok: false; status: number; error: string }> {
  const match = String(authHeader || '').match(/^Bearer\s+(.+)$/i);
  const token = match ? match[1].trim() : '';
  if (!token || token === SUPABASE_PUBLIC_KEY || token.startsWith('sb_publishable_')) {
    return { ok: false, status: 401, error: 'Autenticação obrigatória para processar documentos PDF.' };
  }
  try {
    const res = await fetch(`${SUPABASE_AUTH_URL}/auth/v1/user`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        apikey: SUPABASE_PUBLIC_KEY,
      },
    });
    if (!res.ok) {
      return { ok: false, status: 401, error: 'Sessão inválida ou expirada. Faça login novamente.' };
    }
    const data: any = await res.json();
    const userId = String(data?.id || '').trim();
    const email = String(data?.email || '').trim().toLowerCase();
    if (!userId) {
      return { ok: false, status: 401, error: 'Usuário não autenticado.' };
    }
    if (!isEmailAuthorized(email)) {
      return { ok: false, status: 403, error: 'Usuário não autorizado para utilizar este recurso.' };
    }
    return { ok: true, userId, email };
  } catch {
    return { ok: false, status: 502, error: 'Não foi possível validar sua sessão no serviço de autenticação.' };
  }
}

const APP_GATE_COOKIE_NAME = 'sl_app_gate';
const APP_GATE_TTL_SECONDS = 12 * 60 * 60; // 12 horas
const APP_GATE_SIGNING_SECRET =
  (process.env.SESSION_SIGNING_SECRET || '').trim() || crypto.randomBytes(32).toString('hex');

function signAppGateToken(userId: string): string {
  const exp = Math.floor(Date.now() / 1000) + APP_GATE_TTL_SECONDS;
  const payload = Buffer.from(JSON.stringify({ uid: userId, exp }), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', APP_GATE_SIGNING_SECRET)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

function verifyAppGateToken(token: string | undefined): boolean {
  if (!token || typeof token !== 'string') return false;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx !== token.lastIndexOf('.')) return false;
  const payload = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!payload || !sig) return false;

  const expectedSig = crypto
    .createHmac('sha256', APP_GATE_SIGNING_SECRET)
    .update(payload)
    .digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return false;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    const exp = Number(parsed?.exp || 0);
    const uid = String(parsed?.uid || '').trim();
    return Boolean(uid) && exp > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

function isSameOriginOrXhr(req: express.Request): boolean {
  const xrw = String(req.headers['x-requested-with'] || '').trim();
  if (xrw.toLowerCase() === 'xmlhttprequest') return true;
  const origin = String(req.headers.origin || '').trim();
  if (!origin) return false;
  try {
    const parsedOrigin = new URL(origin);
    const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    return Boolean(expectedHost) && parsedOrigin.host.toLowerCase() === expectedHost;
  } catch {
    return false;
  }
}

function isSecureRequest(req: express.Request): boolean {
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return proto === 'https';
}

function buildGateCookieHeader(req: express.Request, value: string, maxAgeSeconds: number): string {
  const base = `${APP_GATE_COOKIE_NAME}=${value}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly`;
  if (isSecureRequest(req)) {
    return `${base}; Secure; SameSite=None; Partitioned`;
  }
  return `${base}; SameSite=Lax`;
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);

  app.use(express.json({ limit: '30mb' }));

  app.post('/api/auth/gate', async (req, res) => {
    if (!isSameOriginOrXhr(req)) {
      return res.status(403).json({ error: 'Origem da requisição inválida.', code: 'FORBIDDEN' });
    }
    const auth = await verifySupabaseBearerToken(req.headers.authorization);
    if ('error' in auth) {
      res.setHeader('Set-Cookie', buildGateCookieHeader(req, '', 0));
      return res.status(auth.status).json({
        error: auth.error,
        code: auth.status === 403 ? 'FORBIDDEN' : 'UNAUTHORIZED',
      });
    }
    const gateToken = signAppGateToken(auth.userId);
    res.setHeader('Set-Cookie', buildGateCookieHeader(req, gateToken, APP_GATE_TTL_SECONDS));
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ ok: true });
  });

  app.post('/api/auth/logout', (req, res) => {
    if (!isSameOriginOrXhr(req)) {
      return res.status(403).json({ error: 'Origem da requisição inválida.', code: 'FORBIDDEN' });
    }
    res.setHeader('Set-Cookie', buildGateCookieHeader(req, '', 0));
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ ok: true });
  });

  app.post('/api/nf/extract', async (req, res) => {
    try {
      const auth = await verifySupabaseBearerToken(req.headers.authorization);
      if ('error' in auth) {
        return res.status(auth.status).json({
          error: auth.error,
          code: auth.status === 403 ? 'FORBIDDEN' : 'UNAUTHORIZED',
        });
      }

      const ai = getGeminiClient();
      if (!ai) {
        return res.status(503).json({
          error:
            'GEMINI_API_KEY não configurada no servidor nem na Edge Function do Supabase. Configure o secret GEMINI_API_KEY nos Secrets do Supabase ou no painel Secrets.',
          code: 'GEMINI_KEY_MISSING',
        });
      }

      const { pdfBase64, mimeType, fileName, mode } = req.body || {};

      const envDefaultModel = (process.env.GEMINI_MODEL || 'gemini-3.1-flash-lite').trim();
      const resolvedModel =
        mode === 'high_precision'
          ? 'gemini-4-hydrogen'
          : ALLOWED_MODELS.has(envDefaultModel)
            ? envDefaultModel
            : 'gemini-3.1-flash-lite';

      const thinkingLevel =
        resolvedModel === 'gemini-4-hydrogen' ? ThinkingLevel.MEDIUM : ThinkingLevel.HIGH;

      const normalizedMime = String(mimeType || 'application/pdf').trim().toLowerCase();
      if (normalizedMime !== 'application/pdf') {
        return res.status(400).json({ error: 'Apenas arquivos application/pdf são aceitos.' });
      }

      const validation = validatePdfBase64(pdfBase64);
      if ('error' in validation) {
        return res.status(400).json({ error: validation.error });
      }

      const safeFileName = String(fileName || 'documento.pdf')
        .replace(/[\r\n\t]+/g, ' ')
        .slice(0, 180);

      const response = await ai.models.generateContent({
        model: resolvedModel,
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: 'application/pdf',
                data: validation.cleanBase64,
              },
            },
            {
              text: `Extraia todos os dados fiscais, retenções de impostos (ISS, PCC/PIS-COFINS-CSLL, INSS e IR) e boletos deste arquivo PDF ("${safeFileName}") seguindo rigorosamente o schema JSON.`,
            },
          ],
        },
        config: {
          systemInstruction: PDF_EXTRACTION_SYSTEM_INSTRUCTION,
          responseMimeType: 'application/json',
          responseSchema: PDF_RESPONSE_SCHEMA,
          thinkingConfig: {
            thinkingLevel,
          },
        },
      });

      const rawText = (response.text || '').trim();
      if (!rawText) {
        return res.status(502).json({
          error: 'A API Gemini não retornou conteúdo estruturado para este PDF.',
          code: 'EMPTY_GEMINI_RESPONSE',
          model: resolvedModel,
        });
      }

      let extracted: unknown;
      try {
        extracted = JSON.parse(rawText);
      } catch {
        return res.status(502).json({
          error: 'Resposta JSON inválida retornada pela API Gemini.',
          code: 'INVALID_GEMINI_JSON',
          model: resolvedModel,
        });
      }

      return res.json({
        success: true,
        source: 'local_server',
        model: resolvedModel,
        data: extracted,
      });
    } catch (err: any) {
      const status = Number(err?.status || err?.statusCode || 500);
      const message = String(err?.message || 'Erro ao processar PDF na API Gemini.');
      const isRateLimit = status === 429 || /RESOURCE_EXHAUSTED|429|quota/i.test(message);
      const isAuthErr = status === 401 || status === 403 || /API_KEY_INVALID|PERMISSION_DENIED/i.test(message);

      return res.status(isRateLimit ? 429 : isAuthErr ? 403 : status >= 400 && status < 600 ? status : 500).json({
        error: message,
        code: isRateLimit ? 'RATE_LIMIT' : isAuthErr ? 'API_KEY_INVALID' : 'GEMINI_ERROR',
      });
    }
  });

  app.post('/api/nf/teach-layout', async (req, res) => {
    try {
      const auth = await verifySupabaseBearerToken(req.headers.authorization);
      if ('error' in auth) {
        return res.status(auth.status).json({
          error: auth.error,
          code: auth.status === 403 ? 'FORBIDDEN' : 'UNAUTHORIZED',
        });
      }

      const ai = getGeminiClient();
      if (!ai) {
        return res.status(503).json({
          error: 'GEMINI_API_KEY não configurada no servidor.',
          code: 'GEMINI_KEY_MISSING',
        });
      }

      const { layoutFingerprint, layoutHint, documentType, positionalSample, operatorGroundTruth } =
        req.body || {};

      if (!layoutFingerprint || !positionalSample) {
        return res.status(400).json({ error: 'Amostra posicional e assinatura do layout são obrigatórias.' });
      }

      const envDefaultModel = (process.env.GEMINI_MODEL || 'gemini-3.1-flash-lite').trim();
      const primaryModel = ALLOWED_MODELS.has(envDefaultModel)
        ? envDefaultModel
        : 'gemini-3.1-flash-lite';
      const modelChain =
        primaryModel === 'gemini-4-hydrogen'
          ? ['gemini-4-hydrogen']
          : [primaryModel, 'gemini-4-hydrogen'];

      const fieldSelectorSchema = {
        type: Type.OBJECT,
        properties: {
          anchors: { type: Type.ARRAY, items: { type: Type.STRING } },
          direction: { type: Type.STRING, enum: ['same_line', 'right', 'below', 'any'] },
          regex: { type: Type.STRING },
          region: {
            type: Type.OBJECT,
            properties: {
              xMin: { type: Type.NUMBER },
              xMax: { type: Type.NUMBER },
              yMin: { type: Type.NUMBER },
              yMax: { type: Type.NUMBER },
            },
          },
        },
        required: ['anchors', 'direction'],
      };

      const instructorSchema = {
        type: Type.OBJECT,
        properties: {
          layoutName: { type: Type.STRING },
          documentType: { type: Type.STRING, enum: ['nota_fiscal', 'boleto', 'nf_com_boleto', 'outro'] },
          fields: {
            type: Type.OBJECT,
            properties: {
              numeroDocumento: fieldSelectorSchema,
              dataEmissao: fieldSelectorSchema,
              dataVencimentoNota: fieldSelectorSchema,
              valorBruto: fieldSelectorSchema,
              valorLiquido: fieldSelectorSchema,
              tomadorCnpj: fieldSelectorSchema,
              emissorCnpj: fieldSelectorSchema,
              emissorNome: fieldSelectorSchema,
              issValor: fieldSelectorSchema,
              pccValor: fieldSelectorSchema,
              inssValor: fieldSelectorSchema,
              irValor: fieldSelectorSchema,
            },
          },
        },
        required: ['layoutName', 'documentType', 'fields'],
      };

      const promptPayload = JSON.stringify({
        layoutFingerprint: String(layoutFingerprint).slice(0, 120),
        layoutHint: String(layoutHint || '').slice(0, 120),
        documentType: String(documentType || 'nota_fiscal'),
        positionalSample,
        operatorGroundTruth: operatorGroundTruth || null,
      });

      let lastErr: any = null;

      for (const model of modelChain) {
        try {
          const thinkingLevel =
            model === 'gemini-4-hydrogen' ? ThinkingLevel.MEDIUM : ThinkingLevel.HIGH;

          const response = await ai.models.generateContent({
            model,
            contents: promptPayload,
            config: {
              systemInstruction:
                'Você é um engenheiro especialista em extração determinística de documentos fiscais e bancários brasileiros. Crie uma regra declarativa JSON reutilizável para qualquer fornecedor com este mesmo layout, usando apenas rótulos fixos (anchors), direção espacial e região normalizada (0..1). Nunca inclua nome de fornecedor no layoutName.',
              responseMimeType: 'application/json',
              responseSchema: instructorSchema,
              thinkingConfig: { thinkingLevel },
            },
          });

          const rawText = (response.text || '').trim();
          if (!rawText) continue;
          const parsed = JSON.parse(rawText);

          return res.json({
            success: true,
            model,
            layoutName: String(parsed.layoutName || layoutHint || 'Layout Aprendido').slice(0, 90),
            ruleSpec: {
              version: 1,
              documentType: parsed.documentType || documentType || 'nota_fiscal',
              fields: parsed.fields || {},
            },
          });
        } catch (err: any) {
          lastErr = err;
        }
      }

      const status = Number(lastErr?.status || lastErr?.statusCode || 502);
      return res.status(status >= 400 && status < 600 ? status : 502).json({
        error: String(lastErr?.message || 'IA indisponível no momento. Tentaremos novamente automaticamente.'),
        code: status === 429 ? 'RATE_LIMIT' : 'GEMINI_ERROR',
      });
    } catch (err: any) {
      return res.status(500).json({
        error: String(err?.message || 'Erro interno ao processar aprendizado de layout.'),
        code: 'INTERNAL_ERROR',
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    const protectedAssetsDir = path.resolve(distDir, 'assets', 'p');
    if (fs.existsSync(distDir)) {
      // Bloqueia o download de módulos internos (/assets/p/*) até autenticação confirmada
      app.use((req, res, next) => {
        try {
          const rawPath = (req.path || '/').replace(/^\/+/, '');
          const decodedPath = decodeURIComponent(rawPath);
          const resolvedTarget = path.resolve(distDir, decodedPath);
          const isProtectedChunk =
            resolvedTarget === protectedAssetsDir ||
            resolvedTarget.startsWith(protectedAssetsDir + path.sep);

          if (isProtectedChunk) {
            const cookies = parseCookies(req.headers.cookie);
            if (!verifyAppGateToken(cookies[APP_GATE_COOKIE_NAME])) {
              res.setHeader('Cache-Control', 'no-store');
              return res.status(401).type('text/plain').send('Unauthorized');
            }
            res.setHeader('Cache-Control', 'private, no-store');
          }
        } catch {
          res.setHeader('Cache-Control', 'no-store');
          return res.status(400).type('text/plain').send('Bad Request');
        }
        next();
      });

      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[server] Running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('[server] Failed to start:', err);
  process.exit(1);
});
