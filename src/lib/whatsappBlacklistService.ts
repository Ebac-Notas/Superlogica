import { supabase } from './supabase';
import { normalizeSearchText } from './stringUtils';
import { isSupabaseMissingTableError } from './lembretesService';

const TABLE_NAME = 'whatsapp_fornecedores_bloqueados';

export interface WhatsappBlacklistRecord {
  id: string;
  fornecedor_nome: string;
  fornecedor_chave: string;
  cpf_cnpj: string | null;
  motivo: string;
  criado_por_email: string | null;
  created_at: string;
  updated_at: string;
}

export interface WhatsappBlacklistInput {
  fornecedorNome: string;
  cpfCnpj?: string | null;
  motivo?: string | null;
  userEmail?: string | null;
}

export interface WhatsappBlacklistLookup {
  nameKeys: Set<string>;
  docDigits: Set<string>;
}

export function normalizeBlacklistSupplierKey(name?: string | null): string {
  return normalizeSearchText(name || '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeBlacklistDoc(doc?: string | null): string {
  const digits = String(doc || '').replace(/\D/g, '');
  if (digits.length === 11 || digits.length === 14) {
    return digits;
  }
  return '';
}

export function formatBlacklistDoc(digits?: string | null): string {
  const clean = String(digits || '').replace(/\D/g, '');
  if (clean.length === 14) {
    return `${clean.slice(0, 2)}.${clean.slice(2, 5)}.${clean.slice(5, 8)}/${clean.slice(8, 12)}-${clean.slice(12)}`;
  }
  if (clean.length === 11) {
    return `${clean.slice(0, 3)}.${clean.slice(3, 6)}.${clean.slice(6, 9)}-${clean.slice(9)}`;
  }
  return clean;
}

export function buildBlacklistLookup(records: WhatsappBlacklistRecord[]): WhatsappBlacklistLookup {
  const nameKeys = new Set<string>();
  const docDigits = new Set<string>();

  for (const rec of records) {
    const key = normalizeBlacklistSupplierKey(rec.fornecedor_chave || rec.fornecedor_nome);
    if (key) nameKeys.add(key);
    const doc = normalizeBlacklistDoc(rec.cpf_cnpj);
    if (doc) docDigits.add(doc);
  }

  return { nameKeys, docDigits };
}

export function isSupplierBlacklisted(
  fornecedorNome: string | undefined | null,
  cpfCnpj: string | undefined | null,
  lookup: WhatsappBlacklistLookup
): boolean {
  if (lookup.nameKeys.size === 0 && lookup.docDigits.size === 0) return false;
  const doc = normalizeBlacklistDoc(cpfCnpj);
  if (doc && lookup.docDigits.has(doc)) {
    return true;
  }
  const key = normalizeBlacklistSupplierKey(fornecedorNome);
  if (key && lookup.nameKeys.has(key)) {
    return true;
  }
  return false;
}

export async function fetchWhatsappBlacklist(): Promise<{
  items: WhatsappBlacklistRecord[];
  missingTable?: boolean;
  error?: string;
}> {
  const { data, error } = await supabase
    .from(TABLE_NAME)
    .select('*')
    .order('fornecedor_nome', { ascending: true });

  if (error) {
    if (isSupabaseMissingTableError(error)) {
      return { items: [], missingTable: true };
    }
    return { items: [], error: error.message || 'Falha ao carregar Lista Negra no Supabase.' };
  }

  return { items: (data || []) as WhatsappBlacklistRecord[] };
}

export async function addWhatsappBlacklistEntry(input: WhatsappBlacklistInput): Promise<{
  item?: WhatsappBlacklistRecord;
  missingTable?: boolean;
  error?: string;
}> {
  const cleanName = String(input.fornecedorNome || '').replace(/\s+/g, ' ').trim();
  const key = normalizeBlacklistSupplierKey(cleanName);
  if (!cleanName || !key) {
    return { error: 'Informe o nome do fornecedor para incluir na Lista Negra.' };
  }

  const cleanDoc = normalizeBlacklistDoc(input.cpfCnpj);
  const cleanMotivo = String(input.motivo || '').trim();
  const cleanEmail = String(input.userEmail || '').trim().toLowerCase() || null;

  const payload = {
    fornecedor_nome: cleanName,
    fornecedor_chave: key,
    cpf_cnpj: cleanDoc || null,
    motivo: cleanMotivo,
    criado_por_email: cleanEmail,
  };

  const { data, error } = await supabase
    .from(TABLE_NAME)
    .upsert(payload, { onConflict: 'fornecedor_chave' })
    .select('*')
    .single();

  if (error) {
    if (isSupabaseMissingTableError(error)) {
      return {
        missingTable: true,
        error: 'Tabela whatsapp_fornecedores_bloqueados ainda não foi criada no Supabase.',
      };
    }
    return { error: error.message || 'Não foi possível salvar na Lista Negra.' };
  }

  return { item: data as WhatsappBlacklistRecord };
}

export async function removeWhatsappBlacklistEntry(id: string): Promise<{
  success: boolean;
  missingTable?: boolean;
  error?: string;
}> {
  const cleanId = String(id || '').trim();
  if (!cleanId) {
    return { success: false, error: 'Identificador inválido.' };
  }

  const { error } = await supabase.from(TABLE_NAME).delete().eq('id', cleanId);

  if (error) {
    if (isSupabaseMissingTableError(error)) {
      return {
        success: false,
        missingTable: true,
        error: 'Tabela whatsapp_fornecedores_bloqueados ainda não foi criada no Supabase.',
      };
    }
    return { success: false, error: error.message || 'Não foi possível remover da Lista Negra.' };
  }

  return { success: true };
}

export function subscribeWhatsappBlacklistChanges(onChange: () => void): () => void {
  const channel = supabase
    .channel(`whatsapp-blacklist-sync-${Date.now()}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: TABLE_NAME },
      () => {
        onChange();
      }
    )
    .subscribe();

  return () => {
    supabase.removeChannel(channel);
  };
}
