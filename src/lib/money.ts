/**
 * Motor central de precisão monetária em centavos inteiros.
 * Elimina desvios clássicos de ponto flutuante (ex.: 0.1 + 0.2 !== 0.3)
 * mantendo compatibilidade total com valores em reais (number) na interface e nas APIs.
 */

const normalizeZero = (value: number): number => (Object.is(value, -0) || value === 0 ? 0 : value);

/**
 * Converte um valor em reais (número ou texto monetário) para centavos inteiros.
 * Retorna 0 para valores inválidos, vazios ou não finitos.
 */
export function toCents(value: number | string | null | undefined): number {
  if (value === null || value === undefined || value === '') return 0;

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 0;
    const sign = value < 0 ? -1 : 1;
    const absCents = Math.round((Math.abs(value) + Number.EPSILON) * 100);
    return normalizeZero(sign * absCents);
  }

  const parsed = parseMoneyStringToCents(String(value));
  return parsed;
}

/**
 * Converte uma string monetária brasileira ("1.234,56", "R$ -250,47") ou decimal ("1234.56")
 * diretamente para centavos inteiros sem passar por erros de soma decimal.
 */
function parseMoneyStringToCents(raw: string): number {
  const cleaned = raw.trim().replace(/[R$\s]/g, '');
  if (!cleaned) return 0;

  const isNegative = cleaned.startsWith('-') || (cleaned.startsWith('(') && cleaned.endsWith(')'));
  const unsigned = cleaned.replace(/^[-+(]+|[)]+$/g, '');
  if (!unsigned) return 0;

  let normalizedDecimal: string;
  const hasComma = unsigned.includes(',');
  const hasDot = unsigned.includes('.');

  if (hasComma && hasDot) {
    // Decide o separador decimal pelo último símbolo presente
    if (unsigned.lastIndexOf(',') > unsigned.lastIndexOf('.')) {
      normalizedDecimal = unsigned.replace(/\./g, '').replace(',', '.');
    } else {
      normalizedDecimal = unsigned.replace(/,/g, '');
    }
  } else if (hasComma) {
    normalizedDecimal = unsigned.replace(',', '.');
  } else {
    normalizedDecimal = unsigned;
  }

  // Parsing exato por string quando possível (evita imprecisão até em valores grandes)
  const exactMatch = normalizedDecimal.match(/^(\d+)(?:\.(\d+))?$/);
  if (exactMatch) {
    const whole = Number(exactMatch[1]);
    if (!Number.isSafeInteger(whole)) {
      const fallback = Number(normalizedDecimal);
      return Number.isFinite(fallback)
        ? normalizeZero((isNegative ? -1 : 1) * Math.round((fallback + Number.EPSILON) * 100))
        : 0;
    }
    const fracRaw = exactMatch[2] || '';
    const fracTwo = fracRaw.slice(0, 2).padEnd(2, '0');
    let cents = whole * 100 + Number(fracTwo);
    // Arredondamento padrão (half-up) a partir da 3ª casa decimal
    if (fracRaw.length > 2 && Number(fracRaw[2]) >= 5) {
      cents += 1;
    }
    return normalizeZero(isNegative ? -cents : cents);
  }

  const num = Number(normalizedDecimal);
  if (!Number.isFinite(num)) return 0;
  const cents = Math.round((Math.abs(num) + Number.EPSILON) * 100);
  return normalizeZero(isNegative ? -cents : cents);
}

/**
 * Converte centavos inteiros de volta para reais com 2 casas decimais exatas.
 */
export function fromCents(cents: number): number {
  if (!Number.isFinite(cents)) return 0;
  const intCents = Math.round(cents);
  return normalizeZero(intCents / 100);
}

/**
 * Arredonda um valor em reais para 2 casas decimais passando por centavos inteiros.
 */
export function roundMoney2(value: number): number {
  return fromCents(toCents(value));
}

/**
 * Soma dois valores monetários em centavos inteiros.
 */
export function addMoney(a: number, b: number): number {
  return fromCents(toCents(a) + toCents(b));
}

/**
 * Subtrai dois valores monetários em centavos inteiros (a - b).
 */
export function subMoney(a: number, b: number): number {
  return fromCents(toCents(a) - toCents(b));
}

/**
 * Soma uma coleção de valores monetários acumulando estritamente em centavos inteiros.
 */
export function sumMoney(values: Iterable<number>): number {
  let totalCents = 0;
  for (const v of values) {
    totalCents += toCents(v);
  }
  return fromCents(totalCents);
}

/**
 * Diferença absoluta entre dois valores monetários em centavos inteiros.
 */
export function absDiffMoney(a: number, b: number): number {
  return fromCents(Math.abs(toCents(a) - toCents(b)));
}

/**
 * Compara dois valores monetários com tolerância opcional em centavos (padrão: 0 = igualdade exata).
 */
export function isMoneyEqual(a: number, b: number, toleranceCents = 0): boolean {
  return Math.abs(toCents(a) - toCents(b)) <= Math.max(0, Math.round(toleranceCents));
}

/**
 * Distribui um montante em N parcelas iguais em centavos inteiros,
 * concentrando eventual resto de centavos na última parcela (preservando a soma exata).
 */
export function distributeMoney(totalAmount: number, count: number): number[] {
  if (!Number.isFinite(count) || count <= 0) return [];
  const n = Math.floor(count);
  const totalCents = Math.max(0, toCents(totalAmount));
  if (n === 1) return [fromCents(totalCents)];

  const baseCents = Math.floor(totalCents / n);
  const remainderCents = totalCents - baseCents * n;
  const result: number[] = [];

  for (let i = 0; i < n; i++) {
    const parcelaCents = i === n - 1 ? baseCents + remainderCents : baseCents;
    result.push(fromCents(parcelaCents));
  }
  return result;
}

/**
 * Distribui um montante proporcionalmente a pesos mantendo a soma exata em centavos inteiros
 * (método dos maiores restos / Hamilton).
 */
export function distributeMoneyByWeights(totalAmount: number, weights: number[]): number[] {
  if (!Array.isArray(weights) || weights.length === 0) return [];
  const totalCents = Math.max(0, toCents(totalAmount));
  const safeWeights = weights.map((w) => (Number.isFinite(w) && w > 0 ? w : 0));
  const weightSum = safeWeights.reduce((acc, w) => acc + w, 0);

  if (weightSum <= 0) {
    return distributeMoney(fromCents(totalCents), weights.length);
  }

  const shares = safeWeights.map((w, idx) => {
    const exact = (totalCents * w) / weightSum;
    const floored = Math.floor(exact);
    return { idx, floored, frac: exact - floored };
  });

  let allocated = shares.reduce((acc, s) => acc + s.floored, 0);
  let remaining = totalCents - allocated;

  const byRemainder = [...shares].sort((a, b) => b.frac - a.frac || a.idx - b.idx);
  for (let i = 0; i < byRemainder.length && remaining > 0; i++) {
    byRemainder[i].floored += 1;
    remaining -= 1;
  }

  const result = new Array<number>(weights.length);
  for (const s of shares) {
    result[s.idx] = fromCents(s.floored);
  }
  return result;
}

/**
 * Converte texto monetário brasileiro (ex: "8.275,81", "R$ 250,47") em reais com precisão de centavos.
 */
export function parseMoneyBr(val: string | number | undefined | null): number {
  if (val === undefined || val === null || val === '') return 0;
  return fromCents(toCents(val));
}

/**
 * Formata um valor em reais no padrão brasileiro ("R$ 1.234,56").
 */
export function formatMoneyBr(val: number | undefined | null): string {
  if (val === undefined || val === null || !Number.isFinite(val)) return 'R$ 0,00';
  return roundMoney2(val).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}
