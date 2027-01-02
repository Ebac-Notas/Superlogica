import { roundMoney2 } from '../../lib/money';

export const FORNECEDOR_PADRAO_FGTS =
  'Fgts - Fundo de Investimento do Fundo de Garantia do Tempo de Serviço (09234078000145)';

export const normalizeDateToIso = (raw?: string): string => {
  const s = String(raw || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const br = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (br) {
    return `${br[3]}-${br[2].padStart(2, '0')}-${br[1].padStart(2, '0')}`;
  }
  return new Date().toISOString().split('T')[0];
};

export const round2 = (v: number): number => roundMoney2(v);
