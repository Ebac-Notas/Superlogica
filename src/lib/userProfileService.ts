import { supabase } from './supabase';

export type UserRole = 'operador' | 'admin';

export interface UserProfileRecord {
  user_id: string;
  role: UserRole;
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
