import { CondominioItem, DespesaItem } from '../types';

const MONTHS_PT_SHORT = [
  'Jan',
  'Fev',
  'Mar',
  'Abr',
  'Mai',
  'Jun',
  'Jul',
  'Ago',
  'Set',
  'Out',
  'Nov',
  'Dez',
];

const MONTHS_PT_FULL = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro',
];

// Cache em memória: idCondominio -> data de fechamento ISO (YYYY-MM-DD) ou '' quando confirmado sem fechamento
const closingDateRegistry = new Map<string, string>();

export type DateFormatHint = 'AUTO_API' | 'MDY' | 'DMY' | 'ISO';

function buildValidatedIsoDate(year: number, month: number, day: number): string {
  if (year < 1990 || month < 1 || month > 12 || day < 1 || day > 31) return '';
  const dt = new Date(year, month - 1, day);
  if (
    dt.getFullYear() !== year ||
    dt.getMonth() !== month - 1 ||
    dt.getDate() !== day
  ) {
    return '';
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Converte uma data para formato ISO estrito YYYY-MM-DD com validação real de calendário.
 * Aceita `formatHint` explícito ('MDY' para API Superlógica Condor, 'DMY' para padrão brasileiro,
 * 'ISO' para YYYY-MM-DD, ou 'AUTO_API' para manter compatibilidade com payloads da API).
 */
export function parseClosingOrApiDateToIso(
  raw?: string | null,
  formatHint: DateFormatHint = 'AUTO_API'
): string {
  if (!raw) return '';
  const trimmed = String(raw).trim();
  if (
    !trimmed ||
    trimmed === '0000-00-00' ||
    trimmed === '00/00/0000' ||
    trimmed.startsWith('0000-00-00') ||
    trimmed.startsWith('00/00/0000')
  ) {
    return '';
  }

  // ISO YYYY-MM-DD (com ou sem hora)
  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    const year = parseInt(isoMatch[1], 10);
    const month = parseInt(isoMatch[2], 10);
    const day = parseInt(isoMatch[3], 10);
    return buildValidatedIsoDate(year, month, day);
  }

  if (formatHint === 'ISO') {
    return '';
  }

  // Formato com barra ou hífen: MM/DD/AAAA (API Superlógica) ou DD/MM/AAAA (BR)
  const slashMatch = trimmed.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (slashMatch) {
    const p1 = parseInt(slashMatch[1], 10);
    const p2 = parseInt(slashMatch[2], 10);
    const year = parseInt(slashMatch[3], 10);
    if (year < 1990) return '';

    if (formatHint === 'DMY') {
      return buildValidatedIsoDate(year, p2, p1);
    }
    if (formatHint === 'MDY') {
      return buildValidatedIsoDate(year, p1, p2);
    }

    let month: number;
    let day: number;
    if (p1 > 12) {
      // Claramente DD/MM/AAAA
      day = p1;
      month = p2;
    } else if (p2 > 12) {
      // Claramente MM/DD/AAAA (padrão API Superlógica Condor, ex: 03/31/2026)
      month = p1;
      day = p2;
    } else {
      // Ambíguo (ambos <= 12): Superlógica Condor retorna MM/DD/AAAA por padrão
      month = p1;
      day = p2;
    }

    return buildValidatedIsoDate(year, month, day);
  }

  return '';
}

/**
 * Converte explicitamente uma data no padrão da API Superlógica Condor (MM/DD/AAAA ou ISO).
 */
export function parseSuperlogicaApiDateToIso(raw?: string | null): string {
  return parseClosingOrApiDateToIso(raw, 'MDY');
}

/**
 * Converte explicitamente uma data no padrão brasileiro (DD/MM/AAAA ou ISO),
 * sem jamais inverter dia e mês quando ambos são <= 12.
 */
export function parseBrazilianDateToIso(raw?: string | null): string {
  return parseClosingOrApiDateToIso(raw, 'DMY');
}

/**
 * Converte uma data válida para o padrão MM/DD/AAAA exigido pela API Superlógica Condor.
 * Usa validação estrita de calendário para impedir datas impossíveis (ex.: 31/02) ou inversões silenciosas.
 */
export function formatIsoToSuperlogicaMdy(
  raw?: string | null,
  formatHint: DateFormatHint = 'AUTO_API'
): string {
  const iso = parseClosingOrApiDateToIso(raw, formatHint);
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${m}/${d}/${y}`;
}

function asStringField(obj: Record<string, unknown>, key: string): string | undefined {
  const v = obj[key];
  return typeof v === 'string' ? v : undefined;
}

/**
 * Extrai a data de fechamento contábil/financeiro (ISO YYYY-MM-DD) de um CondominioItem ou payload bruto.
 */
export function extractCondominioClosingDateIso(
  condominio?: CondominioItem | Record<string, unknown> | null
): string {
  if (!condominio || typeof condominio !== 'object') return '';
  const c = condominio as unknown as Record<string, unknown>;
  const raw =
    c.raw && typeof c.raw === 'object' ? (c.raw as Record<string, unknown>) : c;

  const candidates: Array<string | undefined> = [
    asStringField(c, 'fechamento'),
    asStringField(raw, 'dt_fechamento_cond'),
    asStringField(raw, 'DT_FECHAMENTO_COND'),
    asStringField(raw, 'dt_ultimofechamento_cond'),
    asStringField(raw, 'DT_ULTIMOFECHAMENTO_COND'),
    asStringField(raw, 'dt_fechamentomes_cond'),
    asStringField(raw, 'DT_FECHAMENTOMES_COND'),
    asStringField(raw, 'fechamento'),
  ];

  for (const cand of candidates) {
    const iso = parseClosingOrApiDateToIso(cand);
    if (iso) return iso;
  }
  return '';
}

/**
 * Registra as datas de fechamento dos condomínios carregados pela API.
 */
export function registerCondominiosClosingDates(condominios: CondominioItem[]): void {
  if (!Array.isArray(condominios)) return;
  for (const cond of condominios) {
    const id = String(cond?.id || '').trim();
    if (!id || id === '-1' || id === '0') continue;
    const iso = extractCondominioClosingDateIso(cond);
    closingDateRegistry.set(id, iso);
  }
}

export function setCondominioClosingDateIso(idCondominio: string, closingIso: string): void {
  const id = String(idCondominio || '').trim();
  if (!id || id === '-1' || id === '0') return;
  closingDateRegistry.set(id, parseClosingOrApiDateToIso(closingIso));
}

export function hasCondominioClosingDateCached(idCondominio: string): boolean {
  const id = String(idCondominio || '').trim();
  if (!id) return false;
  return closingDateRegistry.has(id);
}

export function getCondominioClosingDateIso(
  idCondominio?: string | null,
  condominiosList?: CondominioItem[]
): string {
  const id = String(idCondominio || '').trim();
  if (!id || id === '-1' || id === '0') return '';

  if (Array.isArray(condominiosList) && condominiosList.length > 0) {
    const match = condominiosList.find((c) => String(c.id).trim() === id);
    if (match) {
      const iso = extractCondominioClosingDateIso(match);
      closingDateRegistry.set(id, iso);
      return iso;
    }
  }

  return closingDateRegistry.get(id) || '';
}

export function clearClosingDateRegistry(): void {
  closingDateRegistry.clear();
}

/**
 * Formata YYYY-MM-DD para DD/MM/AAAA.
 */
export function formatIsoDateBR(isoDate?: string | null): string {
  const iso = parseClosingOrApiDateToIso(isoDate);
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

/**
 * Formata YYYY-MM-DD para "Mar/2026".
 */
export function formatClosingMonthShort(isoDate?: string | null): string {
  const iso = parseClosingOrApiDateToIso(isoDate);
  if (!iso) return '';
  const [y, m] = iso.split('-');
  const monthIdx = parseInt(m, 10) - 1;
  const label = MONTHS_PT_SHORT[monthIdx] || m;
  return `${label}/${y}`;
}

/**
 * Formata YYYY-MM-DD para "Março/2026".
 */
export function formatClosingMonthFull(isoDate?: string | null): string {
  const iso = parseClosingOrApiDateToIso(isoDate);
  if (!iso) return '';
  const [y, m] = iso.split('-');
  const monthIdx = parseInt(m, 10) - 1;
  const label = MONTHS_PT_FULL[monthIdx] || m;
  return `${label}/${y}`;
}

/**
 * Retorna o primeiro dia aberto após a data de fechamento (YYYY-MM-DD).
 */
export function getNextOpenDateIso(closingDateIso?: string | null): string {
  const iso = parseClosingOrApiDateToIso(closingDateIso);
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

/**
 * Retorna true se `dateStr` for igual ou anterior à data de fechamento do condomínio.
 */
export function isDateInClosedPeriod(
  dateStr?: string | null,
  closingDateIso?: string | null,
  targetFormatHint: DateFormatHint = 'AUTO_API'
): boolean {
  const closingIso = parseClosingOrApiDateToIso(closingDateIso);
  if (!closingIso) return false;
  const targetIso = parseClosingOrApiDateToIso(dateStr, targetFormatHint);
  if (!targetIso) return false;
  return targetIso <= closingIso;
}

export type ClosingGuardOperation =
  | 'criar'
  | 'editar'
  | 'excluir'
  | 'liquidar'
  | 'estornar'
  | 'recorrencia';

export interface ClosedPeriodGuardOptions {
  /**
   * 'parcela': avalia a trava especificamente no nível da parcela (vencimento/liquidação próprios),
   * permitindo gerenciar parcelas em aberto de meses futuros mesmo que a emissão original (DT_DESPESA_DES)
   * pertença a um mês anterior já fechado.
   * 'despesa': avalia incluindo a data de emissão da despesa (padrão para lançamentos avulsos).
   */
  scope?: 'despesa' | 'parcela';
}

/**
 * Detecta se a despesa pertence a um lançamento parcelado (> 1 parcela).
 */
export function isInstallmentExpense(
  despesa?: Pick<
    DespesaItem,
    'totalParcelas' | 'parcelaAtual' | 'numParcela' | 'parcelas' | 'raw'
  > | null
): boolean {
  if (!despesa) return false;
  if ((despesa.totalParcelas ?? 0) > 1) return true;
  if ((despesa.parcelas?.length ?? 0) > 1) return true;
  if ((despesa.parcelaAtual ?? 0) > 1) return true;
  const numStr = String(despesa.numParcela || '').trim();
  if (numStr && /\d+\s*(?:\/|de)\s*[2-9]|\d+\s*(?:\/|de)\s*\d{2,}/i.test(numStr)) {
    return true;
  }
  const raw = (despesa.raw || {}) as Record<string, unknown>;
  const rawTotal = Number(raw.nm_totalparcelas_des ?? raw.nm_parcelas_des ?? 0);
  if (Number.isFinite(rawTotal) && rawTotal > 1) return true;
  return false;
}

/**
 * Avalia se uma despesa existente está bloqueada por período contábil fechado
 * para determinada operação. Retorna mensagem explicativa ou null se liberada.
 */
export function getDespesaClosedPeriodBlockReason(
  despesa:
    | Pick<
        DespesaItem,
        | 'liquidada'
        | 'dataLiquidacao'
        | 'vencimento'
        | 'dataDespesa'
        | 'raw'
        | 'totalParcelas'
        | 'parcelaAtual'
        | 'numParcela'
        | 'parcelas'
      >
    | null
    | undefined,
  closingDateIso: string | null | undefined,
  operation: Exclude<ClosingGuardOperation, 'criar'>,
  options?: ClosedPeriodGuardOptions
): string | null {
  const closingIso = parseClosingOrApiDateToIso(closingDateIso);
  if (!closingIso || !despesa) return null;

  const closingBR = formatIsoDateBR(closingIso);
  const closingMonth = formatClosingMonthShort(closingIso);
  const raw = (despesa.raw || {}) as Record<string, unknown>;

  const dtLiq = parseClosingOrApiDateToIso(
    despesa.dataLiquidacao ||
      asStringField(raw, 'dt_liquidacao_pdes') ||
      asStringField(raw, 'DT_LIQUIDACAO_PDES') ||
      asStringField(raw, 'dt_liquidacao_des') ||
      asStringField(raw, 'dt_pagamento_pdes')
  );
  const dtVenc = parseClosingOrApiDateToIso(
    despesa.vencimento ||
      asStringField(raw, 'dt_vencimento_pdes') ||
      asStringField(raw, 'DT_VENCIMENTO_PDES') ||
      asStringField(raw, 'dt_vencimento_des')
  );
  const isLiq = Boolean(despesa.liquidada || dtLiq);

  if (operation === 'estornar') {
    if (dtLiq && dtLiq <= closingIso) {
      return `Estorno bloqueado: a liquidação em ${formatIsoDateBR(dtLiq)} pertence a período contábil já fechado (${closingMonth} · até ${closingBR}).`;
    }
    if (isLiq && !dtLiq && dtVenc && dtVenc <= closingIso) {
      return `Estorno bloqueado: despesa liquidada em período contábil fechado (${closingMonth} · até ${closingBR}).`;
    }
    return null;
  }

  if (operation === 'liquidar') {
    // Para liquidar, verificamos a data escolhida de liquidação separadamente via checkDateAgainstClosingPeriod.
    // Aqui apenas bloqueia se já estiver liquidada em mês fechado.
    if (dtLiq && dtLiq <= closingIso) {
      return `Liquidação bloqueada: despesa já liquidada em período fechado (${formatIsoDateBR(dtLiq)} · fechamento até ${closingBR}).`;
    }
    return null;
  }

  if (operation === 'editar') {
    if (isLiq && dtLiq && dtLiq <= closingIso) {
      return `Edição bloqueada: despesa liquidada em ${formatIsoDateBR(dtLiq)}, anterior ou igual ao fechamento contábil (${closingMonth} · até ${closingBR}).`;
    }
    if (isLiq && !dtLiq && dtVenc && dtVenc <= closingIso) {
      return `Edição bloqueada: despesa liquidada em período contábil fechado (${closingMonth} · até ${closingBR}).`;
    }
    return null;
  }

  if (operation === 'excluir') {
    if (isLiq && dtLiq && dtLiq <= closingIso) {
      return `Exclusão bloqueada: despesa liquidada em período contábil fechado (${closingMonth} · até ${closingBR}).`;
    }
    if (isLiq && !dtLiq && dtVenc && dtVenc <= closingIso) {
      return `Exclusão bloqueada: despesa liquidada em período contábil fechado (${closingMonth} · até ${closingBR}).`;
    }
    if (isLiq && options?.scope === 'parcela') {
      return 'Exclusão bloqueada: parcelas já liquidadas não podem ser excluídas.';
    }
    return null;
  }

  if (operation === 'recorrencia') {
    return null;
  }

  return null;
}

/**
 * Avalia se uma parcela individual (DespesaParcelaResumo) está bloqueada por liquidação.
 * Parcelas em aberto podem ter vencimento em mês fechado (apenas a liquidação dentro de mês fechado é bloqueada).
 */
export function getParcelaClosedPeriodBlockReason(
  parcela: {
    liquidada?: boolean;
    dataLiquidacao?: string;
    vencimento?: string;
  } | null | undefined,
  _closingDateIso: string | null | undefined,
  operation: 'editar' | 'excluir'
): string | null {
  if (!parcela) return 'Parcela inválida.';
  const dtLiq = parseClosingOrApiDateToIso(parcela.dataLiquidacao);
  const isLiq = Boolean(parcela.liquidada || dtLiq);

  if (isLiq) {
    const liqNote = dtLiq ? ` em ${formatIsoDateBR(dtLiq)}` : '';
    return operation === 'excluir'
      ? `Exclusão bloqueada: parcela já liquidada${liqNote}.`
      : `Edição bloqueada: parcela já liquidada${liqNote}.`;
  }

  return null;
}

/**
 * Valida se uma data específica (ex: data de liquidação, vencimento ou emissão) viola o fechamento do condomínio.
 */
export function checkDateAgainstClosingPeriod(
  dateStr: string | null | undefined,
  closingDateIso: string | null | undefined,
  fieldLabel: string,
  targetFormatHint: DateFormatHint = 'AUTO_API'
): string | null {
  const closingIso = parseClosingOrApiDateToIso(closingDateIso);
  if (!closingIso) return null;

  const targetIso = parseClosingOrApiDateToIso(dateStr, targetFormatHint);
  if (!targetIso) return null;

  if (targetIso <= closingIso) {
    const closingBR = formatIsoDateBR(closingIso);
    const closingMonth = formatClosingMonthShort(closingIso);
    const nextOpenBR = formatIsoDateBR(getNextOpenDateIso(closingIso));
    return `Operação bloqueada: ${fieldLabel} (${formatIsoDateBR(targetIso)}) é anterior ou igual ao fechamento contábil do condomínio (${closingMonth} · até ${closingBR}). Utilize uma data a partir de ${nextOpenBR}.`;
  }
  return null;
}
