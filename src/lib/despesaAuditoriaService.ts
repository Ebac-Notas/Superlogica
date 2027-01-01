import { supabase } from './supabase';

export interface DespesaCriadorInfo {
  userId: string | null;
  nome: string | null;
  email: string | null;
  displayName: string;
  origem: 'app' | string;
  createdAt?: string;
}

const cleanId = (val?: string | number | null): string =>
  String(val ?? '')
    .replace(/^[pd]_/, '')
    .split('_')[0]
    .trim();

// Cache em memória da sessão para evitar chamadas repetidas ao Supabase
let nomesUsuariosCache: Map<string, string> | null = null;
let nomesUsuariosLoaded = false;
let currentUserDisplayNameCache: { userId: string; nome: string | null } | null = null;
let tabelaCriadoresIndisponivel = false;

function isMissingRelationError(error: any): boolean {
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
 * Carrega o mapa (user_id -> nome) da equipe via RPC segura `public.listar_nomes_usuarios`.
 * Mantém a coluna `role` de `perfis_usuario` estritamente privada.
 */
async function loadTeamDisplayNamesMap(): Promise<Map<string, string>> {
  if (nomesUsuariosLoaded && nomesUsuariosCache) {
    return nomesUsuariosCache;
  }
  const map = new Map<string, string>();
  try {
    const { data, error } = await supabase.rpc('listar_nomes_usuarios');
    if (!error && Array.isArray(data)) {
      for (const row of data as Array<{ user_id?: string; nome?: string | null }>) {
        const uid = String(row?.user_id || '').trim();
        const nome = String(row?.nome || '').trim();
        if (uid && nome) {
          map.set(uid, nome);
        }
      }
    }
  } catch {
    // Fallback silencioso caso a RPC ainda não tenha sido criada no Supabase
  }
  nomesUsuariosCache = map;
  nomesUsuariosLoaded = true;
  return map;
}

/**
 * Obtém o nome amigável configurado para o usuário atualmente autenticado.
 */
async function resolveCurrentUserDisplayName(user: {
  id: string;
  email?: string;
  user_metadata?: Record<string, any>;
}): Promise<string | null> {
  if (currentUserDisplayNameCache && currentUserDisplayNameCache.userId === user.id) {
    return currentUserDisplayNameCache.nome;
  }

  let nome: string | null = null;
  try {
    const { data, error } = await supabase
      .from('perfis_usuario')
      .select('nome')
      .eq('user_id', user.id)
      .maybeSingle();

    if (!error && data && typeof (data as { nome?: string | null }).nome === 'string') {
      const trimmed = (data as { nome?: string | null }).nome!.trim();
      if (trimmed) nome = trimmed;
    }
  } catch {
    // Fallback silencioso se a coluna `nome` ainda não existir
  }

  if (!nome) {
    const metaNome =
      user.user_metadata?.full_name ||
      user.user_metadata?.name ||
      user.user_metadata?.nome ||
      '';
    if (typeof metaNome === 'string' && metaNome.trim()) {
      nome = metaNome.trim();
    }
  }

  currentUserDisplayNameCache = { userId: user.id, nome };
  return nome;
}

/**
 * Registra em segundo plano quem lançou a despesa através do sistema.
 * Não bloqueia e nunca lança exceção caso a tabela ainda não tenha sido criada no Supabase.
 */
export async function registrarCriadorDespesa(params: {
  idCondominio: string | number;
  idDespesa: string | number;
  origem?: string;
}): Promise<void> {
  if (tabelaCriadoresIndisponivel) return;

  const idCond = String(params.idCondominio ?? '').trim();
  const idDesp = cleanId(params.idDespesa);
  if (!idCond || !idDesp) return;

  try {
    const { data: userData, error: userErr } = await supabase.auth.getUser();
    if (userErr || !userData?.user) return;

    const user = userData.user;
    const email = user.email ? String(user.email).trim().toLowerCase() : null;
    const nome = await resolveCurrentUserDisplayName(user);

    const { error } = await supabase.from('despesas_criadores').upsert(
      {
        id_condominio: idCond,
        id_despesa: idDesp,
        criado_por_user_id: user.id,
        criado_por_email: email,
        criado_por_nome: nome,
        origem: params.origem || 'app',
      },
      { onConflict: 'id_condominio,id_despesa' }
    );

    if (error && isMissingRelationError(error)) {
      tabelaCriadoresIndisponivel = true;
    }
  } catch {
    // Falha silenciosa — auditoria nunca deve impedir o lançamento na Superlógica
  }
}

/**
 * Consulta no Supabase quem cadastrou a despesa via sistema.
 * Resolve sempre o nome mais recente cadastrado em `perfis_usuario.nome`, com fallback para o nome salvo ou e-mail.
 */
export async function fetchCriadorDespesa(
  idCondominio: string | number,
  idDespesa: string | number
): Promise<DespesaCriadorInfo | null> {
  if (tabelaCriadoresIndisponivel) return null;

  const idCond = String(idCondominio ?? '').trim();
  const idDesp = cleanId(idDespesa);
  if (!idCond || !idDesp) return null;

  try {
    const { data, error } = await supabase
      .from('despesas_criadores')
      .select('criado_por_user_id, criado_por_email, criado_por_nome, origem, created_at')
      .eq('id_condominio', idCond)
      .eq('id_despesa', idDesp)
      .maybeSingle();

    if (error) {
      if (isMissingRelationError(error)) {
        tabelaCriadoresIndisponivel = true;
      }
      return null;
    }

    if (!data) return null;

    const row = data as {
      criado_por_user_id?: string | null;
      criado_por_email?: string | null;
      criado_por_nome?: string | null;
      origem?: string | null;
      created_at?: string | null;
    };

    const userId = row.criado_por_user_id ? String(row.criado_por_user_id).trim() : null;
    const email = row.criado_por_email ? String(row.criado_por_email).trim() : null;
    const savedNome = row.criado_por_nome ? String(row.criado_por_nome).trim() : null;

    let resolvedNome: string | null = savedNome;
    if (userId) {
      const teamMap = await loadTeamDisplayNamesMap();
      const latestNome = teamMap.get(userId);
      if (latestNome) {
        resolvedNome = latestNome;
      } else if (!resolvedNome) {
        // Se for o próprio usuário logado e a RPC ainda não existir, aproveita a leitura do próprio perfil
        const { data: meData } = await supabase.auth.getUser();
        if (meData?.user && meData.user.id === userId) {
          resolvedNome = await resolveCurrentUserDisplayName(meData.user);
        }
      }
    }

    const displayName = resolvedNome || email || '';
    if (!displayName) return null;

    return {
      userId,
      nome: resolvedNome,
      email,
      displayName,
      origem: row.origem || 'app',
      createdAt: row.created_at || undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Permite invalidar caches em memória (ex.: após trocar de sessão).
 */
export function clearDespesaAuditoriaCache(): void {
  nomesUsuariosCache = null;
  nomesUsuariosLoaded = false;
  currentUserDisplayNameCache = null;
  tabelaCriadoresIndisponivel = false;
}
