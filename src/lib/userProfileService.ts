import { supabase } from './supabase';
import { clearDespesaAuditoriaCache } from './despesaAuditoriaService';

export type UserRole = 'operador' | 'admin';

export interface UserProfileRecord {
  user_id: string;
  role: UserRole;
  nome?: string | null;
}

export interface AdminUserItem {
  user_id: string;
  email: string;
  nome: string | null;
  role: UserRole;
  created_at: string | null;
  last_sign_in_at: string | null;
}

/**
 * Consulta o perfil do usuário autenticado na tabela `public.perfis_usuario`.
 * Protegida por RLS no Supabase (cada usuário só pode ler a própria linha e não pode alterar a própria role).
 * Retorna `false` com segurança caso a tabela ainda não exista ou o usuário não seja administrador.
 */
export async function fetchIsCurrentUserAdmin(userId: string): Promise<boolean> {
  const cleanUserId = String(userId || '').trim();
  if (!cleanUserId) return false;

  try {
    const { data, error } = await supabase
      .from('perfis_usuario')
      .select('role')
      .eq('user_id', cleanUserId)
      .maybeSingle();

    if (error || !data) {
      return false;
    }

    return String((data as { role?: string }).role || '').trim().toLowerCase() === 'admin';
  } catch {
    return false;
  }
}

interface SupabaseErrorLike {
  code?: unknown;
  message?: unknown;
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const msg = String((err as { message?: unknown }).message || '').trim();
    if (msg) return msg;
  }
  return fallback;
}

function isMissingAdminRpc(error: unknown): boolean {
  const errObj = (typeof error === 'object' && error !== null ? error : {}) as SupabaseErrorLike;
  const code = String(errObj.code || '');
  const msg = String(errObj.message || '').toLowerCase();
  return (
    code === '42883' ||
    code === 'PGRST202' ||
    msg.includes('could not find the function') ||
    msg.includes('does not exist')
  );
}

/**
 * Lista todos os usuários do Auth com nome e perfil (exclusivo para administradores, validado no servidor via RPC).
 */
export async function fetchAdminUsersList(): Promise<{
  users: AdminUserItem[];
  currentUserId?: string;
  error?: string;
  missingRpc?: boolean;
}> {
  try {
    const [{ data: meData }, { data, error }] = await Promise.all([
      supabase.auth.getUser(),
      supabase.rpc('admin_listar_usuarios'),
    ]);

    const currentUserId = meData?.user?.id;

    if (error) {
      if (isMissingAdminRpc(error)) {
        return {
          users: [],
          currentUserId,
          missingRpc: true,
          error:
            'As funções administrativas de usuários ainda não foram criadas no Supabase. Execute a Seção 8 do arquivo docs/Supabase_Lembretes_e_Inscricoes.sql.',
        };
      }
      return {
        users: [],
        currentUserId,
        error: error.message || 'Não foi possível carregar a lista de usuários.',
      };
    }

    const users: AdminUserItem[] = (Array.isArray(data) ? data : []).map((rawRow: unknown) => {
      const row = (typeof rawRow === 'object' && rawRow !== null ? rawRow : {}) as Record<string, unknown>;
      return {
        user_id: String(row.user_id || ''),
        email: String(row.email || ''),
        nome: typeof row.nome === 'string' && row.nome.trim() ? row.nome.trim() : null,
        role: String(row.role || '').toLowerCase() === 'admin' ? 'admin' : 'operador',
        created_at: typeof row.created_at === 'string' ? row.created_at : null,
        last_sign_in_at: typeof row.last_sign_in_at === 'string' ? row.last_sign_in_at : null,
      };
    });

    return { users, currentUserId };
  } catch (err: unknown) {
    return {
      users: [],
      error: getErrorMessage(err, 'Erro inesperado ao consultar usuários.'),
    };
  }
}

/**
 * Atualiza o nome de exibição (e opcionalmente o perfil) de um usuário (exclusivo para administradores via RPC).
 */
export async function updateAdminUserProfile(params: {
  userId: string;
  nome: string;
  role?: UserRole;
}): Promise<{ ok: boolean; error?: string }> {
  try {
    const { error } = await supabase.rpc('admin_atualizar_usuario', {
      p_user_id: params.userId,
      p_nome: params.nome.trim(),
      p_role: params.role ?? null,
    });

    if (error) {
      return {
        ok: false,
        error: error.message || 'Não foi possível salvar as alterações do usuário.',
      };
    }

    clearDespesaAuditoriaCache();
    return { ok: true };
  } catch (err: unknown) {
    return {
      ok: false,
      error: getErrorMessage(err, 'Erro inesperado ao salvar alterações do usuário.'),
    };
  }
}

