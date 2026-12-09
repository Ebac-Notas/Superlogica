/**
 * Calendário de dias não úteis bancários no Brasil (Fins de semana + Feriados Nacionais,
 * feriados bancários FEBRABAN móveis baseados na Páscoa e Dia do Evangélico no DF).
 *
 * Usado pela rotina de Liquidação Diária para estender automaticamente o vencimento
 * de despesas de fins de semana e feriados para o próximo dia útil.
 */

export interface RolledOverDayInfo {
  date: string; // YYYY-MM-DD
  weekdayShort: string; // 'Sáb', 'Dom', 'Seg', etc.
  isWeekend: boolean;
  isHoliday: boolean;
  holidayName?: string;
}

export interface BusinessDayRolloverWindow {
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD (targetDate)
  hasRollover: boolean;
  targetIsNonBusiness: boolean;
  targetHolidayName?: string;
  rolledOverDays: RolledOverDayInfo[];
}

const WEEKDAYS_PT_SHORT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

const holidayCacheByYear = new Map<number, Map<string, string>>();

function toIsoDate(year: number, month1Based: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month1Based).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function shiftIsoDateByDays(isoDate: string, deltaDays: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || '').trim());
  if (!m) return isoDate;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  d.setDate(d.getDate() + deltaDays);
  return toIsoDate(d.getFullYear(), d.getMonth() + 1, d.getDate());
}

/**
 * Calcula a data do Domingo de Páscoa no calendário gregoriano (algoritmo de Meeus/Jones/Butcher).
 */
export function computeEasterDateIso(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31); // 3 = Março, 4 = Abril
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return toIsoDate(year, month, day);
}

/**
 * Retorna mapa YYYY-MM-DD -> Nome do Feriado para o ano informado.
 * Inclui feriados nacionais fixos, móveis bancários (FEBRABAN) e Dia do Evangélico (DF).
 */
export function getBrazilianHolidaysMap(year: number): Map<string, string> {
  const cached = holidayCacheByYear.get(year);
  if (cached) return cached;

  const map = new Map<string, string>();

  // Feriados nacionais fixos
  map.set(toIsoDate(year, 1, 1), 'Confraternização Universal');
  map.set(toIsoDate(year, 4, 21), 'Tiradentes');
  map.set(toIsoDate(year, 5, 1), 'Dia do Trabalho');
  map.set(toIsoDate(year, 9, 7), 'Independência do Brasil');
  map.set(toIsoDate(year, 10, 12), 'Nossa Senhora Aparecida');
  map.set(toIsoDate(year, 11, 2), 'Finados');
  map.set(toIsoDate(year, 11, 15), 'Proclamação da República');
  // Lei 14.759/2023 tornou nacional a partir de 2024
  if (year >= 2024) {
    map.set(toIsoDate(year, 11, 20), 'Consciência Negra');
  }
  // Feriado Distrital (DF - Lei 963/1995)
  map.set(toIsoDate(year, 11, 30), 'Dia do Evangélico (DF)');
  map.set(toIsoDate(year, 12, 25), 'Natal');

  // Feriados móveis bancários (FEBRABAN) baseados na Páscoa
  const easterIso = computeEasterDateIso(year);
  map.set(shiftIsoDateByDays(easterIso, -48), 'Carnaval (Segunda-feira)');
  map.set(shiftIsoDateByDays(easterIso, -47), 'Carnaval (Terça-feira)');
  map.set(shiftIsoDateByDays(easterIso, -2), 'Sexta-feira Santa');
  map.set(shiftIsoDateByDays(easterIso, 60), 'Corpus Christi');

  holidayCacheByYear.set(year, map);
  return map;
}

export function getBrazilianHolidayName(isoDate: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || '').trim());
  if (!m) return null;
  const year = Number(m[1]);
  return getBrazilianHolidaysMap(year).get(isoDate) || null;
}

export function getIsoWeekdayIndex(isoDate: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || '').trim());
  if (!m) return -1;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getDay();
}

export function isWeekendIso(isoDate: string): boolean {
  const dow = getIsoWeekdayIndex(isoDate);
  return dow === 0 || dow === 6;
}

export function inspectNonBusinessDay(isoDate: string): {
  isNonBusiness: boolean;
  isWeekend: boolean;
  isHoliday: boolean;
  holidayName?: string;
  weekdayShort: string;
} {
  const dow = getIsoWeekdayIndex(isoDate);
  const weekdayShort = dow >= 0 ? WEEKDAYS_PT_SHORT[dow] : '';
  const isWeekend = dow === 0 || dow === 6;
  const holidayName = getBrazilianHolidayName(isoDate) || undefined;
  const isHoliday = Boolean(holidayName);
  return {
    isNonBusiness: isWeekend || isHoliday,
    isWeekend,
    isHoliday,
    holidayName,
    weekdayShort,
  };
}

/**
 * Rótulo curto para exibição na coluna de vencimento quando uma despesa de dia não útil
 * foi trazida automaticamente para o próximo dia útil.
 */
export function getNonBusinessDayShortLabel(isoDate: string): string {
  const info = inspectNonBusinessDay(isoDate);
  if (info.isHoliday && info.holidayName) {
    return `Feriado · ${info.holidayName}`;
  }
  if (info.isWeekend) {
    return `${info.weekdayShort} · próx. dia útil`;
  }
  return 'Dia não útil';
}

/**
 * Calcula a janela de vencimentos abrangida por um dia útil na Liquidação Diária:
 * - Se `targetDateIso` for dia útil: retrocede continuamente por fins de semana e feriados
 *   imediatamente anteriores (ex.: Segunda -> Sáb..Seg; Terça após feriado na Segunda -> Sáb..Ter;
 *   Segunda após feriado na Sexta -> Sex..Seg; Quinta após feriado na Quarta -> Qua..Qui).
 * - Se `targetDateIso` for ele próprio fim de semana ou feriado: mantém apenas `targetDateIso`.
 */
export function computeBusinessDayRolloverWindow(
  targetDateIso: string
): BusinessDayRolloverWindow {
  const cleanTarget = String(targetDateIso || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanTarget)) {
    return {
      startDate: cleanTarget,
      endDate: cleanTarget,
      hasRollover: false,
      targetIsNonBusiness: false,
      rolledOverDays: [],
    };
  }

  const targetInfo = inspectNonBusinessDay(cleanTarget);
  if (targetInfo.isNonBusiness) {
    return {
      startDate: cleanTarget,
      endDate: cleanTarget,
      hasRollover: false,
      targetIsNonBusiness: true,
      targetHolidayName: targetInfo.holidayName,
      rolledOverDays: [],
    };
  }

  const rolledOverDays: RolledOverDayInfo[] = [];
  let startDate = cleanTarget;
  let cursor = shiftIsoDateByDays(cleanTarget, -1);

  for (let step = 0; step < 14; step++) {
    const info = inspectNonBusinessDay(cursor);
    if (!info.isNonBusiness) break;
    rolledOverDays.unshift({
      date: cursor,
      weekdayShort: info.weekdayShort,
      isWeekend: info.isWeekend,
      isHoliday: info.isHoliday,
      holidayName: info.holidayName,
    });
    startDate = cursor;
    cursor = shiftIsoDateByDays(cursor, -1);
  }

  return {
    startDate,
    endDate: cleanTarget,
    hasRollover: rolledOverDays.length > 0,
    targetIsNonBusiness: false,
    rolledOverDays,
  };
}

/**
 * Gera resumo curto e legível dos dias não úteis incluídos na janela (ex: "fim de semana e feriado (Sexta-feira Santa)").
 */
export function describeRolloverWindow(window: BusinessDayRolloverWindow): string {
  if (!window.hasRollover || window.rolledOverDays.length === 0) return '';
  const hasWeekend = window.rolledOverDays.some((d) => d.isWeekend);
  const holidayNames = Array.from(
    new Set(
      window.rolledOverDays
        .filter((d) => d.isHoliday && d.holidayName)
        .map((d) => d.holidayName!)
    )
  );

  const fmtShort = (iso: string) => {
    const [, m, d] = iso.split('-');
    return `${d}/${m}`;
  };

  const rangeStr = `${fmtShort(window.startDate)} a ${fmtShort(window.endDate)}`;
  if (hasWeekend && holidayNames.length > 0) {
    return `Inclui fim de semana e feriado (${holidayNames.join(', ')}): ${rangeStr}`;
  }
  if (holidayNames.length > 0) {
    return `Inclui feriado (${holidayNames.join(', ')}): ${rangeStr}`;
  }
  return `Inclui fim de semana: ${rangeStr}`;
}
