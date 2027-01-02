import type {
  AnotacaoCategoria,
  LembretePrioridade,
} from '../../lib/lembretesService';

export const PRIORIDADE_META: Record<
  LembretePrioridade,
  { label: string; borderClass: string; textClass: string; dotLabel: string }
> = {
  baixa: {
    label: 'Baixa',
    borderClass: 'border-slate-200 bg-white',
    textClass: 'text-slate-500',
    dotLabel: 'Borda neutra',
  },
  media: {
    label: 'Média',
    borderClass: 'border-amber-400 ring-1 ring-amber-200/80 bg-white',
    textClass: 'text-amber-700 font-semibold',
    dotLabel: 'Borda amarela',
  },
  alta: {
    label: 'Alta',
    borderClass: 'border-rose-500 ring-1 ring-rose-200/80 bg-white',
    textClass: 'text-rose-700 font-semibold',
    dotLabel: 'Borda vermelha',
  },
};

export const CATEGORIA_LABELS: Record<AnotacaoCategoria, string> = {
  acesso: 'Acesso / Senha',
  inscricao: 'Inscrição / Conta',
  rotina: 'Instrução de Rotina',
  contato: 'Contato / Contrato',
  outro: 'Outro',
};

export const formatCurrency = (val?: number): string => {
  if (val === undefined || val === null || isNaN(val)) return '—';
  return val.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
};

export const formatDateBr = (iso?: string | null): string => {
  if (!iso) return '—';
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return iso;
  return `${m[3]}/${m[2]}/${m[1]}`;
};

export const toCompetencia = (ref: { year: number; month: number }): string =>
  `${ref.year}-${String(ref.month + 1).padStart(2, '0')}`;
