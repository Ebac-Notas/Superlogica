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

/**
 * Converte uma data vinda da API Superlógica (MM/DD/AAAA, YYYY-MM-DD ou DD/MM/AAAA)
 * para formato ISO estrito YYYY-MM-DD. Retorna '' para datas vazias ou inválidas.
 */
export function parseClosingOrApiDateToIso(raw?: string | null): string {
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
    if (year < 1990 || month < 1 || month > 12 || day < 1 || day > 31) return '';
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  // Formato com barra ou hífen: MM/DD/AAAA (padrão oficial Superlógica) ou DD/MM/AAAA
  const slashMatch = trimmed.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (slashMatch) {
    const p1 = parseInt(slashMatch[1], 10);
    const p2 = parseInt(slashMatch[2], 10);
    const year = parseInt(slashMatch[3], 10);
    if (year < 1990) return '';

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

    if (month < 1 || month > 12 || day < 1 || day > 31) return '';
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  return '';
}

/**
 * Extrai a data de fechamento contábil/financeiro (ISO YYYY-MM-DD) de um CondominioItem ou payload bruto.
 */
export function extractCondominioClosingDateIso(
  condominio?: CondominioItem | Record<string, any> | null
): string {
  if (!condominio || typeof condominio !== 'object') return '';
  const c = condominio as any;
  const raw = c.raw && typeof c.raw === 'object' ? c.raw : c;

  const candidates = [
    c.fechamento,
    raw.dt_fechamento_cond,
    raw.DT_FECHAMENTO_COND,
    raw.dt_ultimofechamento_cond,
    raw.DT_ULTIMOFECHAMENTO_COND,
    raw.dt_fechamentomes_cond,
    raw.DT_FECHAMENTOMES_COND,
    raw.fechamento,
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
  closingDateIso?: string | null
): boolean {
  const closingIso = parseClosingOrApiDateToIso(closingDateIso);
  if (!closingIso) return false;
  const targetIso = parseClosingOrApiDateToIso(dateStr);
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
  const raw = (despesa.raw || {}) as Record<string, any>;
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
  const raw = (despesa.raw || {}) as Record<string, any>;

  const dtLiq = parseClosingOrApiDateToIso(
    despesa.dataLiquidacao ||
      raw.dt_liquidacao_pdes ||
      raw.DT_LIQUIDACAO_PDES ||
      raw.dt_liquidacao_des ||
      raw.dt_pagamento_pdes
  );
  const dtVenc = parseClosingOrApiDateToIso(
    despesa.vencimento || raw.dt_vencimento_pdes || raw.DT_VENCIMENTO_PDES || raw.dt_vencimento_des
  );
  const dtDesp = parseClosingOrApiDateToIso(
    despesa.dataDespesa || raw.dt_despesa_des || raw.DT_DESPESA_DES || raw.dt_emissao_pdes
  );
  const isLiq = Boolean(despesa.liquidada || dtLiq);
  const isParcelScoped = options?.scope === 'parcela' || isInstallmentExpense(despesa);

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
    if (dtVenc && dtVenc <= closingIso) {
      return `Edição bloqueada: vencimento em ${formatIsoDateBR(dtVenc)} está em período contábil fechado (${closingMonth} · até ${closingBR}).`;
    }
    // Em despesas parceladas, parcelas futuras em aberto (vencimento > fechamento e não liquidadas)
    // podem ser editadas/remanejadas em modo parcela mesmo quando a data de emissão original (DT_DESPESA_DES)
    // estiver em um mês anterior já fechado.
    if (dtDesp && dtDesp <= closingIso && !(isParcelScoped && !isLiq && dtVenc && dtVenc > closingIso)) {
      return `Edição bloqueada: data da despesa (${formatIsoDateBR(dtDesp)}) está em período contábil fechado (${closingMonth} · até ${closingBR}).`;
    }
    return null;
  }

  if (operation === 'excluir') {
    if (isLiq && dtLiq && dtLiq <= closingIso) {
      return `Exclusão bloqueada: despesa liquidada em período contábil fechado (${closingMonth} · até ${closingBR}).`;
    }
    if (isLiq && options?.scope === 'parcela') {
      return 'Exclusão bloqueada: parcelas já liquidadas não podem ser excluídas.';
    }
    if (dtVenc && dtVenc <= closingIso) {
      return `Exclusão bloqueada: vencimento em ${formatIsoDateBR(dtVenc)} pertence a período contábil fechado (${closingMonth} · até ${closingBR}).`;
    }
    if (dtDesp && dtDesp <= closingIso && !(isParcelScoped && !isLiq && dtVenc && dtVenc > closingIso)) {
      return `Exclusão bloqueada: data da despesa (${formatIsoDateBR(dtDesp)}) pertence a período contábil fechado (${closingMonth} · até ${closingBR}).`;
    }
    return null;
  }

  if (operation === 'recorrencia') {
    return null;
  }

  return null;
}

/**
 * Avalia se uma parcela individual (DespesaParcelaResumo) está bloqueada por liquidação ou período fechado.
 */
export function getParcelaClosedPeriodBlockReason(
  parcela: {
    liquidada?: boolean;
    dataLiquidacao?: string;
    vencimento?: string;
  } | null | undefined,
  closingDateIso: string | null | undefined,
  operation: 'editar' | 'excluir'
): string | null {
  if (!parcela) return 'Parcela inválida.';
  const dtLiq = parseClosingOrApiDateToIso(parcela.dataLiquidacao);
  const dtVenc = parseClosingOrApiDateToIso(parcela.vencimento);
  const isLiq = Boolean(parcela.liquidada || dtLiq);

  if (isLiq) {
    const liqNote = dtLiq ? ` em ${formatIsoDateBR(dtLiq)}` : '';
    return operation === 'excluir'
      ? `Exclusão bloqueada: parcela já liquidada${liqNote}.`
      : `Edição bloqueada: parcela já liquidada${liqNote}.`;
  }

  const closingIso = parseClosingOrApiDateToIso(closingDateIso);
  if (closingIso && dtVenc && dtVenc <= closingIso) {
    const closingBR = formatIsoDateBR(closingIso);
    const closingMonth = formatClosingMonthShort(closingIso);
    return operation === 'excluir'
      ? `Exclusão bloqueada: vencimento (${formatIsoDateBR(dtVenc)}) está em período contábil fechado (${closingMonth} · até ${closingBR}).`
      : `Edição bloqueada: vencimento (${formatIsoDateBR(dtVenc)}) está em período contábil fechado (${closingMonth} · até ${closingBR}).`;
  }

  return null;
}

/**
 * Valida se uma data específica (ex: data de liquidação, vencimento ou emissão) viola o fechamento do condomínio.
 */
export function checkDateAgainstClosingPeriod(
  dateStr: string | null | undefined,
  closingDateIso: string | null | undefined,
  fieldLabel: string
): string | null {
  const closingIso = parseClosingOrApiDateToIso(closingDateIso);
  if (!closingIso) return null;

  const targetIso = parseClosingOrApiDateToIso(dateStr);
  if (!targetIso) return null;

  if (targetIso <= closingIso) {
    const closingBR = formatIsoDateBR(closingIso);
    const closingMonth = formatClosingMonthShort(closingIso);
    const nextOpenBR = formatIsoDateBR(getNextOpenDateIso(closingIso));
    return `Operação bloqueada: ${fieldLabel} (${formatIsoDateBR(targetIso)}) é anterior ou igual ao fechamento contábil do condomínio (${closingMonth} · até ${closingBR}). Utilize uma data a partir de ${nextOpenBR}.`;
  }
  return null;
}
