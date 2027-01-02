import { DespesaItem, TipoRecorrencia, resolveGrupoSaldo } from '../../types';

export type DateFilterMode = 'mes' | 'ano' | 'personalizado';
export type ModalDateType = 'vencimento' | 'liquidacao' | 'competencia';

export interface RecorrenciaModalState {
  isOpen: boolean;
  despesa: DespesaItem | null;
  novoTipo: TipoRecorrencia;
  loading: boolean;
  error: string | null;
  successMessage: string | null;
}

export interface OrigemModalState {
  isOpen: boolean;
  despesa: DespesaItem | null;
  origemAtualId: string;
  novaOrigemId: string;
  loading: boolean;
  error: string | null;
  successMessage: string | null;
}

export interface BulkEligibilitySummary {
  liquidatable: DespesaItem[];
  liquidatableTotal: number;
  deletable: DespesaItem[];
  deletableTotal: number;
  alreadyLiquidatedCount: number;
  closedPeriodDeleteBlockedCount: number;
  singleCondoIdForLiquidate: string;
}

export const MONTH_FULL_NAMES = [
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

export const formatIsoDateObj = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export const getMonthIsoRange = (year: number, month: number) => {
  const firstDay = new Date(year, month, 1);
  const lastDay = new Date(year, month + 1, 0);
  return {
    start: formatIsoDateObj(firstDay),
    end: formatIsoDateObj(lastDay),
    year: firstDay.getFullYear(),
    month: firstDay.getMonth(),
  };
};

export const getYearIsoRange = (year: number) => ({
  start: `${year}-01-01`,
  end: `${year}-12-31`,
});

export function getDespesaOrigemGrupo(desp: DespesaItem) {
  const normalAproWithGrupo = desp.apropriacoes?.find(
    (ap) => !ap.especial && (ap.idGrupoSaldo || ap.grupoSaldo)
  );
  const rawGrupoOrigem =
    desp.idGrupoSaldo ||
    desp.grupoSaldo ||
    normalAproWithGrupo?.idGrupoSaldo ||
    normalAproWithGrupo?.grupoSaldo ||
    desp.apropriacoes?.[0]?.idGrupoSaldo ||
    desp.apropriacoes?.[0]?.grupoSaldo ||
    desp.raw?.id_gruposaldo_gs ||
    desp.raw?.ID_GRUPOSALDO_GS ||
    desp.raw?.st_nomegruposaldo_gs ||
    desp.raw?.ST_NOMEGRUPOSALDO_GS;
  return resolveGrupoSaldo(rawGrupoOrigem);
}

export function getOrigemDisplayMeta(grupoId: string) {
  if (grupoId === '2') {
    return {
      label: 'Taxa Extra',
      variant: 'danger' as const,
    };
  }
  if (grupoId === '3') {
    return {
      label: 'Fundo de Reserva',
      variant: 'purple' as const,
    };
  }
  return {
    label: 'Ordinário',
    variant: 'neutral' as const,
  };
}
