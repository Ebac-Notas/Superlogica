import { supabase } from './supabase';
import { AdminUserItem, fetchAdminUsersList } from './userProfileService';

export interface DespesaLaunchRecord {
  id: number;
  id_condominio: string;
  id_despesa: string;
  criado_por_user_id: string | null;
  criado_por_email: string | null;
  criado_por_nome: string | null;
  origem: string;
  created_at: string;
}

export interface RepositorioNotaStatRecord {
  id: string;
  id_condominio: string | null;
  condominio_nome: string | null;
  mes_emissao: string;
  data_emissao: string;
  tipo_padrao: string;
  valor_servicos: number;
  valor_retencoes: number;
  valor_liquido: number;
  status_nota: string;
  criado_por_email: string | null;
  created_at: string;
}

export interface LembreteStatRecord {
  id: string;
  tipo: string;
  prioridade: string;
  id_condominio: string | null;
  ativo: boolean;
  criado_por_email: string | null;
  atualizado_por_email: string | null;
  created_at: string;
}

export interface LembreteBaixaStatRecord {
  id: string;
  competencia: string;
  baixado_manual: boolean;
  auto_concluido: boolean;
  baixado_por_email: string | null;
  created_at: string;
}

export interface InscricaoConsumoStatRecord {
  id: string;
  id_condominio: string;
  concessionaria: string;
  ativo: boolean;
  origem: string;
  atualizado_por_email: string | null;
  created_at: string;
}

export interface WhatsappBlacklistStatRecord {
  id: string;
  fornecedor_nome: string;
  criado_por_email: string | null;
  created_at: string;
}

export interface PdfLayoutRuleStatRecord {
  id: string;
  layout_name: string;
  document_type: string;
  is_active: boolean;
  usage_count: number;
  created_at: string;
  updated_at: string;
}

export interface PdfLearningQueueStatRecord {
  id: string;
  status: string;
  document_type: string;
  created_at: string;
  updated_at: string;
}

export interface ModuleQueryStatus {
  available: boolean;
  error?: string;
}

export interface AdminStatisticsDataset {
  fetchedAt: Date;
  launches: DespesaLaunchRecord[];
  users: AdminUserItem[];
  teamNamesById: Record<string, string>;
  notas: RepositorioNotaStatRecord[];
  lembretes: LembreteStatRecord[];
  lembreteBaixas: LembreteBaixaStatRecord[];
  inscricoes: InscricaoConsumoStatRecord[];
  whatsappBlacklist: WhatsappBlacklistStatRecord[];
  pdfRules: PdfLayoutRuleStatRecord[];
  pdfQueue: PdfLearningQueueStatRecord[];
  moduleStatus: {
    launches: ModuleQueryStatus;
    users: ModuleQueryStatus;
    notas: ModuleQueryStatus;
    lembretes: ModuleQueryStatus;
    lembreteBaixas: ModuleQueryStatus;
    inscricoes: ModuleQueryStatus;
    whatsappBlacklist: ModuleQueryStatus;
    pdfRules: ModuleQueryStatus;
    pdfQueue: ModuleQueryStatus;
  };
}

export type StatsPeriodKey = '7d' | '30d' | 'this_month' | '90d' | '12m' | 'all';

export const OPERATOR_CHART_PALETTE = [
  '#2563EB', // Azul principal
  '#0D9488', // Verde-azulado
  '#D97706', // Âmbar
  '#4F46E5', // Índigo
  '#0284C7', // Azul céu
  '#E11D48', // Carmesim
  '#059669', // Esmeralda
  '#7C3AED', // Violeta
  '#475569', // Ardósia
];

const ORIGEM_LABELS: Record<string, string> = {
  app: 'Aplicativo (Geral)',
  manual: 'Lançamento Manual',
  recorrente: 'Recorrente Individual',
  recorrente_lote: 'Recorrentes em Lote',
  lote: 'Importação em Lote',
  pdf: 'Leitura de PDF',
  folha: 'Folha de Pagamento',
  darf: 'Importação DARF',
  fgts: 'Importação FGTS',
};

export function getOrigemLabel(origem: string | null | undefined): string {
  const key = String(origem || 'app').trim().toLowerCase();
  return ORIGEM_LABELS[key] || (key ? key.replace(/_/g, ' ') : 'Aplicativo (Geral)');
}

function isMissingRelation(error: any): boolean {
  const code = String(error?.code || '');
  const msg = String(error?.message || '').toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    code === '42883' ||
    code === 'PGRST202' ||
    msg.includes('could not find the table') ||
    msg.includes('does not exist') ||
    msg.includes('schema cache')
  );
}

/**
 * Busca todas as linhas de uma tabela leve do Supabase em blocos de 1.000 registros
 * para evitar truncamento silencioso nas estatísticas.
 */
async function fetchAllPaginated<T>(
  table: string,
  columns: string,
  orderColumn: string,
  maxRows = 20000
): Promise<{ rows: T[]; status: ModuleQueryStatus }> {
  const pageSize = 1000;
  const rows: T[] = [];

  try {
    let from = 0;
    while (from < maxRows) {
      const to = Math.min(from + pageSize - 1, maxRows - 1);
      const { data, error } = await supabase
        .from(table)
        .select(columns)
        .order(orderColumn, { ascending: false })
        .range(from, to);

      if (error) {
        if (isMissingRelation(error)) {
          return {
            rows: [],
            status: { available: false, error: `Tabela ${table} ainda não criada no Supabase.` },
          };
        }
        return {
          rows,
          status: { available: rows.length > 0, error: error.message || `Erro ao consultar ${table}.` },
        };
      }

      const batch = (Array.isArray(data) ? data : []) as T[];
      rows.push(...batch);
      if (batch.length < pageSize) {
        break;
      }
      from += pageSize;
    }

    return { rows, status: { available: true } };
  } catch (err: any) {
    return {
      rows,
      status: { available: false, error: err?.message || `Falha ao ler ${table}.` },
    };
  }
}

async function fetchTeamNamesFallback(): Promise<Record<string, string>> {
  const map: Record<string, string> = {};
  try {
    const { data, error } = await supabase.rpc('listar_nomes_usuarios');
    if (!error && Array.isArray(data)) {
      for (const row of data as Array<{ user_id?: string; nome?: string | null }>) {
        const uid = String(row?.user_id || '').trim();
        const nome = String(row?.nome || '').trim();
        if (uid && nome) map[uid] = nome;
      }
    }
  } catch {
    // fallback silencioso
  }
  return map;
}

export async function fetchAdminStatisticsDataset(): Promise<AdminStatisticsDataset> {
  const [
    launchesRes,
    usersRes,
    teamNamesRes,
    notasRes,
    lembretesRes,
    lembreteBaixasRes,
    inscricoesRes,
    blacklistRes,
    pdfRulesRes,
    pdfQueueRes,
  ] = await Promise.all([
    fetchAllPaginated<DespesaLaunchRecord>(
      'despesas_criadores',
      'id, id_condominio, id_despesa, criado_por_user_id, criado_por_email, criado_por_nome, origem, created_at',
      'created_at',
      25000
    ),
    fetchAdminUsersList(),
    fetchTeamNamesFallback(),
    fetchAllPaginated<RepositorioNotaStatRecord>(
      'repositorio_notas',
      'id, id_condominio, condominio_nome, mes_emissao, data_emissao, tipo_padrao, valor_servicos, valor_retencoes, valor_liquido, status_nota, criado_por_email, created_at',
      'created_at',
      25000
    ),
    fetchAllPaginated<LembreteStatRecord>(
      'lembretes',
      'id, tipo, prioridade, id_condominio, ativo, criado_por_email, atualizado_por_email, created_at',
      'created_at',
      10000
    ),
    fetchAllPaginated<LembreteBaixaStatRecord>(
      'lembrete_baixas',
      'id, competencia, baixado_manual, auto_concluido, baixado_por_email, created_at',
      'created_at',
      10000
    ),
    fetchAllPaginated<InscricaoConsumoStatRecord>(
      'condominio_inscricoes_consumo',
      'id, id_condominio, concessionaria, ativo, origem, atualizado_por_email, created_at',
      'created_at',
      10000
    ),
    fetchAllPaginated<WhatsappBlacklistStatRecord>(
      'whatsapp_fornecedores_bloqueados',
      'id, fornecedor_nome, criado_por_email, created_at',
      'created_at',
      5000
    ),
    fetchAllPaginated<PdfLayoutRuleStatRecord>(
      'pdf_layout_rules',
      'id, layout_name, document_type, is_active, usage_count, created_at, updated_at',
      'usage_count',
      2000
    ),
    fetchAllPaginated<PdfLearningQueueStatRecord>(
      'pdf_layout_learning_queue',
      'id, status, document_type, created_at, updated_at',
      'updated_at',
      2000
    ),
  ]);

  const teamNamesById: Record<string, string> = { ...teamNamesRes };
  for (const u of usersRes.users) {
    if (u.user_id && u.nome) {
      teamNamesById[u.user_id] = u.nome;
    }
  }

  return {
    fetchedAt: new Date(),
    launches: launchesRes.rows.map((r) => ({
      ...r,
      id_condominio: String(r.id_condominio || '').trim(),
      id_despesa: String(r.id_despesa || '').trim(),
      origem: String(r.origem || 'app').trim() || 'app',
    })),
    users: usersRes.users,
    teamNamesById,
    notas: notasRes.rows.map((n) => ({
      ...n,
      valor_servicos: Number(n.valor_servicos) || 0,
      valor_retencoes: Number(n.valor_retencoes) || 0,
      valor_liquido: Number(n.valor_liquido) || 0,
      status_nota: String(n.status_nota || 'ativa').toLowerCase(),
    })),
    lembretes: lembretesRes.rows,
    lembreteBaixas: lembreteBaixasRes.rows,
    inscricoes: inscricoesRes.rows,
    whatsappBlacklist: blacklistRes.rows,
    pdfRules: pdfRulesRes.rows.map((r) => ({
      ...r,
      usage_count: Number(r.usage_count) || 0,
    })),
    pdfQueue: pdfQueueRes.rows,
    moduleStatus: {
      launches: launchesRes.status,
      users: { available: !usersRes.error, error: usersRes.error },
      notas: notasRes.status,
      lembretes: lembretesRes.status,
      lembreteBaixas: lembreteBaixasRes.status,
      inscricoes: inscricoesRes.status,
      whatsappBlacklist: blacklistRes.status,
      pdfRules: pdfRulesRes.status,
      pdfQueue: pdfQueueRes.status,
    },
  };
}

export function getPeriodBounds(period: StatsPeriodKey, now = new Date()): {
  start: Date | null;
  end: Date;
  prevStart: Date | null;
  prevEnd: Date | null;
  label: string;
} {
  const end = new Date(now);
  end.setHours(23, 59, 59, 999);

  if (period === 'all') {
    return { start: null, end, prevStart: null, prevEnd: null, label: 'Todo o período' };
  }

  if (period === 'this_month') {
    const start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    const prevStart = new Date(now.getFullYear(), now.getMonth() - 1, 1, 0, 0, 0, 0);
    // Mesmo ponto relativo do mês anterior (até o mesmo dia do mês)
    const prevDay = Math.min(
      now.getDate(),
      new Date(now.getFullYear(), now.getMonth(), 0).getDate()
    );
    const prevEnd = new Date(now.getFullYear(), now.getMonth() - 1, prevDay, 23, 59, 59, 999);
    return { start, end, prevStart, prevEnd, label: 'Mês atual' };
  }

  const daysMap: Record<'7d' | '30d' | '90d' | '12m', number> = {
    '7d': 7,
    '30d': 30,
    '90d': 90,
    '12m': 365,
  };
  const labelMap: Record<'7d' | '30d' | '90d' | '12m', string> = {
    '7d': 'Últimos 7 dias',
    '30d': 'Últimos 30 dias',
    '90d': 'Últimos 90 dias',
    '12m': 'Últimos 12 meses',
  };

  const days = daysMap[period];
  const start = new Date(now);
  start.setDate(start.getDate() - (days - 1));
  start.setHours(0, 0, 0, 0);

  const prevEnd = new Date(start.getTime() - 1);
  const prevStart = new Date(prevEnd);
  prevStart.setDate(prevStart.getDate() - (days - 1));
  prevStart.setHours(0, 0, 0, 0);

  return { start, end, prevStart, prevEnd, label: labelMap[period] };
}

export function resolveOperatorIdentity(
  rec: {
    userId?: string | null;
    email?: string | null;
    nome?: string | null;
  },
  usersById: Map<string, AdminUserItem>,
  usersByEmail: Map<string, AdminUserItem>,
  teamNamesById: Record<string, string>
): { key: string; name: string; email: string | null; userId: string | null } {
  const uid = rec.userId ? String(rec.userId).trim() : null;
  const emailNorm = rec.email ? String(rec.email).trim().toLowerCase() : null;

  const matchedUser = (uid ? usersById.get(uid) : undefined) || (emailNorm ? usersByEmail.get(emailNorm) : undefined);
  const resolvedUid = matchedUser?.user_id || uid;
  const resolvedEmail = matchedUser?.email?.toLowerCase() || emailNorm;
  const resolvedName =
    (resolvedUid ? teamNamesById[resolvedUid] : undefined) ||
    matchedUser?.nome ||
    (rec.nome ? String(rec.nome).trim() : '') ||
    resolvedEmail ||
    'Usuário não identificado';

  const key = resolvedUid || resolvedEmail || `name:${resolvedName.toLowerCase()}`;
  return {
    key,
    name: resolvedName,
    email: resolvedEmail,
    userId: resolvedUid,
  };
}

export function exportLaunchesCsv(
  rows: Array<{
    dataHora: string;
    operador: string;
    email: string;
    condominio: string;
    idDespesa: string;
    origem: string;
  }>,
  fileSuffix: string
): void {
  const escape = (val: string) => `"${String(val ?? '').replace(/"/g, '""')}"`;
  const headers = ['Data/Hora', 'Operador', 'E-mail', 'Condomínio', 'ID Despesa', 'Canal / Origem'];
  const lines = [
    headers.map(escape).join(';'),
    ...rows.map((r) =>
      [r.dataHora, r.operador, r.email, r.condominio, r.idDespesa, r.origem].map(escape).join(';')
    ),
  ];

  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], {
    type: 'text/csv;charset=utf-8;',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `estatisticas_lancamentos_${fileSuffix}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
