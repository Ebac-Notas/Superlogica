export const MONTH_NAMES_PT = [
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

export function formatBRL(value: number): string {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(Number.isFinite(value) ? value : 0);
}

export function formatDateBR(iso?: string | null): string {
  if (!iso) return '—';
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return String(iso);
  return `${m[3]}/${m[2]}/${m[1]}`;
}

export function formatDateTimeBR(iso?: string | null, compact = false): string {
  if (!iso) return '—';
  const trimmed = String(iso).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return formatDateBR(trimmed);
  }
  const sep = compact ? ' ' : ' às ';
  const hasExplicitTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
  if (hasExplicitTz) {
    const dt = new Date(trimmed);
    if (!Number.isNaN(dt.getTime())) {
      const parts = new Intl.DateTimeFormat('pt-BR', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(dt);
      const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
      return `${get('day')}/${get('month')}/${get('year')}${sep}${get('hour')}:${get('minute')}`;
    }
  }
  const m = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}:\d{2})/);
  if (m) {
    return `${m[3]}/${m[2]}/${m[1]}${sep}${m[4]}`;
  }
  return formatDateBR(trimmed);
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const SETUP_SQL_SNIPPET = `-- Execute no SQL Editor do Supabase (ver arquivo docs/Supabase_Repositorio_Notas.sql)
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.repositorio_notas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  id_condominio TEXT NULL,
  condominio_nome TEXT NULL,
  cnpj_tomador TEXT NOT NULL DEFAULT '',
  tomador_nome TEXT NOT NULL DEFAULT '',
  mes_emissao TEXT NOT NULL CHECK (mes_emissao ~ '^\\d{4}-\\d{2}$'),
  data_emissao DATE NOT NULL,
  numero_nota TEXT NOT NULL,
  serie TEXT NOT NULL DEFAULT '',
  tipo_padrao TEXT NOT NULL CHECK (tipo_padrao IN ('nfse_nacional', 'nfse_abrasf', 'nfe_servico')),
  chave_acesso TEXT NULL,
  codigo_verificacao TEXT NULL,
  prestador_cnpj_cpf TEXT NOT NULL DEFAULT '',
  prestador_nome TEXT NOT NULL,
  valor_servicos NUMERIC(14, 2) NOT NULL DEFAULT 0,
  valor_retencoes NUMERIC(14, 2) NOT NULL DEFAULT 0,
  valor_liquido NUMERIC(14, 2) NOT NULL DEFAULT 0,
  discriminacao_resumo TEXT NOT NULL DEFAULT '',
  chave_deduplicacao TEXT NOT NULL,
  nome_arquivo_original TEXT NOT NULL DEFAULT '',
  tamanho_xml_bytes INTEGER NOT NULL DEFAULT 0,
  tamanho_comprimido_bytes INTEGER NOT NULL DEFAULT 0,
  criado_por_email TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_repositorio_notas_deduplicacao UNIQUE (chave_deduplicacao)
);

CREATE INDEX IF NOT EXISTS idx_repositorio_notas_condo_mes ON public.repositorio_notas (id_condominio, mes_emissao, data_emissao DESC);
CREATE INDEX IF NOT EXISTS idx_repositorio_notas_mes_emissao ON public.repositorio_notas (mes_emissao, data_emissao DESC);
CREATE INDEX IF NOT EXISTS idx_repositorio_notas_nao_vinculadas ON public.repositorio_notas (mes_emissao, data_emissao DESC) WHERE id_condominio IS NULL;

CREATE TABLE IF NOT EXISTS public.repositorio_notas_xml (
  nota_id UUID PRIMARY KEY REFERENCES public.repositorio_notas(id) ON DELETE CASCADE,
  compressao TEXT NOT NULL DEFAULT 'gzip' CHECK (compressao IN ('gzip', 'plain')),
  xml_payload_base64 TEXT NOT NULL,
  dados_fiscais JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.repositorio_notas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.repositorio_notas_xml ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Equipe autenticada pode ler repositorio_notas" ON public.repositorio_notas;
CREATE POLICY "Equipe autenticada pode ler repositorio_notas" ON public.repositorio_notas FOR SELECT TO authenticated USING (auth.role() = 'authenticated');
DROP POLICY IF EXISTS "Equipe autenticada pode inserir repositorio_notas" ON public.repositorio_notas;
CREATE POLICY "Equipe autenticada pode inserir repositorio_notas" ON public.repositorio_notas FOR INSERT TO authenticated WITH CHECK (auth.role() = 'authenticated');
DROP POLICY IF EXISTS "Equipe autenticada pode atualizar repositorio_notas" ON public.repositorio_notas;
CREATE POLICY "Equipe autenticada pode atualizar repositorio_notas" ON public.repositorio_notas FOR UPDATE TO authenticated USING (auth.role() = 'authenticated') WITH CHECK (auth.role() = 'authenticated');
DROP POLICY IF EXISTS "Equipe autenticada pode excluir repositorio_notas" ON public.repositorio_notas;
CREATE POLICY "Equipe autenticada pode excluir repositorio_notas" ON public.repositorio_notas FOR DELETE TO authenticated USING (auth.role() = 'authenticated');

DROP POLICY IF EXISTS "Equipe autenticada pode ler repositorio_notas_xml" ON public.repositorio_notas_xml;
CREATE POLICY "Equipe autenticada pode ler repositorio_notas_xml" ON public.repositorio_notas_xml FOR SELECT TO authenticated USING (auth.role() = 'authenticated');
DROP POLICY IF EXISTS "Equipe autenticada pode inserir repositorio_notas_xml" ON public.repositorio_notas_xml;
CREATE POLICY "Equipe autenticada pode inserir repositorio_notas_xml" ON public.repositorio_notas_xml FOR INSERT TO authenticated WITH CHECK (auth.role() = 'authenticated');
DROP POLICY IF EXISTS "Equipe autenticada pode excluir repositorio_notas_xml" ON public.repositorio_notas_xml;
CREATE POLICY "Equipe autenticada pode excluir repositorio_notas_xml" ON public.repositorio_notas_xml FOR DELETE TO authenticated USING (auth.role() = 'authenticated');`;
