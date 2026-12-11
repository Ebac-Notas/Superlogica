export interface CnpjLookupResult {
  cnpj: string;
  cnpjDigits: string;
  razaoSocial: string;
  nomeFantasia: string;
}

const PT_BR_LOWERCASE_CONNECTORS = new Set([
  'da', 'de', 'do', 'das', 'dos',
  'e', 'em', 'com', 'para', 'por',
  'a', 'o', 'as', 'os',
  'na', 'no', 'nas', 'nos',
  'ao', 'aos', 'à', 'às',
]);

const UPPERCASE_CORPORATE_AND_ACRONYMS = new Set([
  // Siglas societárias
  'LTDA', 'ME', 'EPP', 'MEI', 'EIRELI', 'S/A', 'S.A.', 'S/S', 'S.S.', 'SPE', 'SS', 'SLU',
  // Todas as 27 UFs brasileiras
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG',
  'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
  // Siglas técnicas frequentes em condomínios
  'TI', 'CFTV', 'GLP', 'LED', 'HVAC', 'PABX', 'RH',
  // Numerais romanos
  'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII',
]);

function normalizeTokenPreserveUppercase(rawUpper: string): string | null {
  if (rawUpper === 'LTDA.') return 'LTDA';
  if (rawUpper === 'S.A') return 'S.A.';
  if (UPPERCASE_CORPORATE_AND_ACRONYMS.has(rawUpper)) {
    return rawUpper;
  }
  const strippedDot = rawUpper.replace(/\.+$/, '');
  if (strippedDot && UPPERCASE_CORPORATE_AND_ACRONYMS.has(strippedDot) && strippedDot !== 'S.A') {
    return strippedDot;
  }
  return null;
}

function formatSingleSegmentPtBr(segment: string, isFirstWord: boolean): string {
  if (!segment) return '';

  // Separa pontuação periférica simples (ex: "(LTDA)", "LTDA,") preservando S.A., S/A, apóstrofos e hífens
  const leadMatch = segment.match(/^([(\["“']+)/);
  const trailMatch = segment.match(/([)\]"”',;:]+)$/);
  const lead = leadMatch ? leadMatch[1] : '';
  const trail = trailMatch ? trailMatch[1] : '';
  const core = segment.slice(lead.length, segment.length - trail.length);
  if (!core) return segment;

  const upperCore = core.toLocaleUpperCase('pt-BR');
  const preservedUpper = normalizeTokenPreserveUppercase(upperCore);
  if (preservedUpper) {
    return `${lead}${preservedUpper}${trail}`;
  }

  const lowerCore = core.toLocaleLowerCase('pt-BR');
  if (!isFirstWord && PT_BR_LOWERCASE_CONNECTORS.has(lowerCore)) {
    return `${lead}${lowerCore}${trail}`;
  }

  // Trata palavras com hífen ou apóstrofo (ex: D'Ávila, Sant'Ana, Ar-Condicionado, Brasília-DF)
  if (core.includes('-') || core.includes("'") || core.includes('’')) {
    const parts = core.split(/([-'\u2019])/);
    const formatted = parts
      .map((part, idx) => {
        if (part === '-' || part === "'" || part === '’') return part;
        if (!part) return '';
        const partUpper = part.toLocaleUpperCase('pt-BR');
        const partPreserved = normalizeTokenPreserveUppercase(partUpper);
        if (partPreserved) return partPreserved;
        const partLower = part.toLocaleLowerCase('pt-BR');
        // Sempre capitaliza letra logo após hífen ou apóstrofo, bem como o início do composto
        if (idx === 0 || parts[idx - 1] === '-' || parts[idx - 1] === "'" || parts[idx - 1] === '’') {
          return partLower.charAt(0).toLocaleUpperCase('pt-BR') + partLower.slice(1);
        }
        return partLower;
      })
      .join('');
    return `${lead}${formatted}${trail}`;
  }

  return `${lead}${lowerCore.charAt(0).toLocaleUpperCase('pt-BR') + lowerCore.slice(1)}${trail}`;
}

// Padrões de documento colados no início ou fim de razão social (MEI novo: raiz CNPJ 8 dígitos XX.XXX.XXX / XXXXXXXX;
// MEI antigo: CPF 11 dígitos; ou CNPJ completo 14 dígitos)
const MEI_DOC_TOKEN =
  '(?:\\d{2}\\.?\\d{3}\\.?\\d{3}\\/?\\d{4}-?\\d{2}|\\d{3}\\.?\\d{3}\\.?\\d{3}-?\\d{2}|\\d{2}\\.\\d{3}\\.\\d{3}|\\d{8})';
const LEADING_MEI_DOC_RE = new RegExp(`^${MEI_DOC_TOKEN}(?:[\\s\\-–—:/|]+|$)`);
const TRAILING_MEI_DOC_RE = new RegExp(`(?:^|[\\s\\-–—:/|]+)${MEI_DOC_TOKEN}$`);

/**
 * Formata razão social / nome de fornecedor em Title Case inteligente pt-BR:
 * - Elimina espaços múltiplos e ruídos de OCR;
 * - Remove raiz de CNPJ de MEI (XX.XXX.XXX ou 8 dígitos), CPF de MEI (11 dígitos) ou CNPJ completo (14 dígitos) colados no início ou no fim;
 * - Mantém conectivos em minúsculas (exceto a primeira palavra);
 * - Preserva siglas societárias (LTDA, ME, EPP, MEI, EIRELI, S/A, S.A., SPE, SS), UFs e numerais romanos em MAIÚSCULAS;
 * - Capitaliza corretamente letras após hífen e apóstrofo (D'Ávila, Sant'Ana, Ar-Condicionado).
 */
export function formatTitleCasePtBr(value: string): string {
  if (!value) return '';

  // 1. Limpeza de espaços e ruídos de OCR
  let cleaned = String(value)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // 2. Limpeza de raiz de CNPJ MEI (ex: "68.450.720 FULANO"), CPF MEI ou CNPJ completo colados no início ou fim
  cleaned = cleaned
    .replace(LEADING_MEI_DOC_RE, '')
    .replace(TRAILING_MEI_DOC_RE, '')
    .replace(/^[\s\-–—:/|,;]+/, '')
    .replace(/[\s\-–—:/|,;]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return '';

  const words = cleaned.split(' ').filter(Boolean);
  return words
    .map((word, idx) => formatSingleSegmentPtBr(word, idx === 0))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export const formatSupplierNamePtBr = formatTitleCasePtBr;

export function formatCnpjDigits(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 14);
  if (digits.length !== 14) return raw;
  return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12, 14)}`;
}

export function isValidCnpj(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
  if (digits.length !== 14) return false;
  if (/^(\d)\1{13}$/.test(digits)) return false;

  const calcCheckDigit = (base: string, weights: number[]): number => {
    let sum = 0;
    for (let i = 0; i < weights.length; i++) {
      sum += Number(base[i]) * weights[i];
    }
    const remainder = sum % 11;
    return remainder < 2 ? 0 : 11 - remainder;
  };

  const d1 = calcCheckDigit(digits.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const d2 = calcCheckDigit(digits.slice(0, 13), [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);

  return d1 === Number(digits[12]) && d2 === Number(digits[13]);
}

export function formatCpfDigits(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 11);
  if (digits.length !== 11) return raw;
  return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9, 11)}`;
}

export function isValidCpf(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
  if (digits.length !== 11) return false;
  if (/^(\d)\1{10}$/.test(digits)) return false;

  const calcDigit = (length: number): number => {
    let sum = 0;
    for (let i = 0; i < length; i++) {
      sum += Number(digits[i]) * (length + 1 - i);
    }
    const remainder = (sum * 10) % 11;
    return remainder === 10 ? 0 : remainder;
  };

  return calcDigit(9) === Number(digits[9]) && calcDigit(10) === Number(digits[10]);
}

export function formatCpfCnpjDigits(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 14) return formatCnpjDigits(digits);
  if (digits.length === 11) return formatCpfDigits(digits);
  return raw.trim();
}

export interface DetectedCpfCnpj {
  type: 'cpf' | 'cnpj';
  digits: string;
  formatted: string;
}

/**
 * Identifica se o texto digitado representa um CPF (11 dígitos) ou CNPJ (14 dígitos)
 * completo e válido (sem letras misturadas).
 */
export function extractCompleteCpfCnpj(raw: string): DetectedCpfCnpj | null {
  const trimmed = raw.trim();
  if (!trimmed || !/^[\d.\-\/\s]+$/.test(trimmed)) {
    return null;
  }
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length === 14 && isValidCnpj(digits)) {
    return {
      type: 'cnpj',
      digits,
      formatted: formatCnpjDigits(digits),
    };
  }
  if (digits.length === 11 && !trimmed.includes('/') && isValidCpf(digits)) {
    return {
      type: 'cpf',
      digits,
      formatted: formatCpfDigits(digits),
    };
  }
  return null;
}

async function fetchJsonWithTimeout(url: string, signal?: AbortSignal, timeoutMs = 8000): Promise<{ ok: boolean; status: number; data: any }> {
  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), timeoutMs);

  const onExternalAbort = () => timeoutController.abort();
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timer);
      throw new DOMException('Aborted', 'AbortError');
    }
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: timeoutController.signal,
    });
    const data = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, data };
  } finally {
    clearTimeout(timer);
    if (signal) {
      signal.removeEventListener('abort', onExternalAbort);
    }
  }
}

/**
 * Consulta um CNPJ nas APIs públicas da Receita Federal (com fallback automático)
 * e retorna apenas CNPJ formatado, Razão Social e Nome Fantasia em Title Case.
 */
export async function lookupCnpj(rawCnpj: string, signal?: AbortSignal): Promise<CnpjLookupResult> {
  const digits = rawCnpj.replace(/\D/g, '');
  if (digits.length !== 14 || !isValidCnpj(digits)) {
    throw new Error('CNPJ inválido. Verifique os 14 dígitos informados.');
  }

  const providers: Array<{
    url: string;
    parse: (data: any) => { razao: string; fantasia: string } | null;
  }> = [
    {
      url: `https://brasilapi.com.br/api/cnpj/v1/${digits}`,
      parse: (d) =>
        d && (d.razao_social || d.nome_fantasia)
          ? { razao: String(d.razao_social || ''), fantasia: String(d.nome_fantasia || '') }
          : null,
    },
    {
      url: `https://minhareceita.org/${digits}`,
      parse: (d) =>
        d && (d.razao_social || d.nome_fantasia)
          ? { razao: String(d.razao_social || ''), fantasia: String(d.nome_fantasia || '') }
          : null,
    },
    {
      url: `https://publica.cnpj.ws/cnpj/${digits}`,
      parse: (d) =>
        d && (d.razao_social || d.estabelecimento?.nome_fantasia)
          ? {
              razao: String(d.razao_social || ''),
              fantasia: String(d.estabelecimento?.nome_fantasia || ''),
            }
          : null,
    },
  ];

  let sawNotFound = false;

  for (const provider of providers) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    try {
      const { ok, status, data } = await fetchJsonWithTimeout(provider.url, signal);
      if (ok && data) {
        const parsed = provider.parse(data);
        if (parsed && (parsed.razao.trim() || parsed.fantasia.trim())) {
          const razaoSocial = formatTitleCasePtBr(parsed.razao || parsed.fantasia);
          const nomeFantasia = formatTitleCasePtBr(parsed.fantasia);
          return {
            cnpj: formatCnpjDigits(digits),
            cnpjDigits: digits,
            razaoSocial,
            nomeFantasia,
          };
        }
      } else if (status === 404) {
        sawNotFound = true;
      }
    } catch (err: any) {
      if (err?.name === 'AbortError' && signal?.aborted) {
        throw err;
      }
      // Fall through to next provider on network/timeout/CORS/rate-limit error
    }
  }

  if (sawNotFound) {
    throw new Error('CNPJ não encontrado na base da Receita Federal.');
  }

  throw new Error('Não foi possível consultar o CNPJ no momento. Preencha o nome manualmente.');
}
