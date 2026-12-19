import * as XLSX from 'xlsx';
import { supabase } from './supabase';
import {
  CondominioItem,
  ContaAnalitica,
  DespesaItem,
  DespesaRecorrentePendente,
} from '../types';
import { extractCondominioCode3, normalizeSearchText } from './stringUtils';
import {
  fetchDespesas,
  fetchDespesasRecorrentesNaoLancadas,
} from './superlogica';
import { isSupabaseMissingTableError } from './lembretesService';

export type ConcessionariaTipo = 'neoenergia' | 'caesb';

export interface InscricaoConsumoSupabaseRecord {
  id: string;
  id_condominio: string;
  condominio_nome: string;
  concessionaria: ConcessionariaTipo;
  inscricao: string;
  codigo_instalacao: string | null;
  rotulo: string | null;
  dia_vencimento: number | null;
  observacoes: string | null;
  ativo: boolean;
  origem: 'manual' | 'superlogica_enriquecida';
  atualizado_por_email: string | null;
  created_at: string;
  updated_at: string;
}

export interface InscricaoConsumoMergedItem {
  key: string;
  supabaseId?: string;
  idCondominio: string;
  condominioCodigo?: string;
  condominioNome: string;
  concessionaria: ConcessionariaTipo;
  inscricao: string;
  codigoInstalacao?: string;
  rotulo?: string;
  diaVencimento?: number;
  observacoes?: string;
  ativo: boolean;
  origem: 'superlogica' | 'superlogica_enriquecida' | 'manual';
  fornecedorDetectado?: string;
  complementoDetectado?: string;
  ultimoValor?: number;
  ultimoVencimento?: string;
  atualizadoPorEmail?: string | null;
  updatedAt?: string;
}

export interface InscricaoConsumoUpsertInput {
  idCondominio: string;
  condominioNome: string;
  concessionaria: ConcessionariaTipo;
  inscricao: string;
  codigoInstalacao?: string | null;
  rotulo?: string | null;
  diaVencimento?: number | null;
  observacoes?: string | null;
  ativo?: boolean;
  origem?: 'manual' | 'superlogica_enriquecida';
}

function norm(val?: string | null): string {
  return normalizeSearchText(val || '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeInscricaoCode(raw?: string | null): string {
  return String(raw || '')
    .trim()
    .replace(/\s+/g, ' ');
}

function makeMergeKey(idCondominio: string, concessionaria: ConcessionariaTipo, inscricao: string): string {
  const cleanCode = String(inscricao || '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toLowerCase();
  return `${String(idCondominio).trim()}|${concessionaria}|${cleanCode}`;
}

export function detectConcessionaria(
  fornecedor?: string | null,
  descricaoConta?: string | null,
  complemento?: string | null
): ConcessionariaTipo | null {
  const hay = norm(`${fornecedor || ''} ${descricaoConta || ''} ${complemento || ''}`);
  if (!hay) return null;

  if (hay.includes('caesb') || hay.includes('saneamento ambiental do distrito federal')) {
    return 'caesb';
  }

  if (
    hay.includes('neoenergia') ||
    hay.includes('neo energia') ||
    /\bceb\b/.test(hay) ||
    hay.includes('ceb distribuicao') ||
    hay.includes('coelba') ||
    hay.includes('celpe') ||
    hay.includes('cosern') ||
    hay.includes('elektro')
  ) {
    return 'neoenergia';
  }

  return null;
}

function extractInscricaoFromText(text?: string | null): string | null {
  if (!text) return null;
  const patterns = [
    /(?:inscri[cç][aã]o|insc\.?|matr[ií]cula|mat\.?|u\.?c\.?|conta\s*contrato|c[oó]d\.?\s*cliente)\s*[:#\-]?\s*([0-9][0-9.\-\/]{3,20})/i,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m && m[1]) {
      const cleaned = m[1].replace(/[.,;:\-]+$/, '').trim();
      if (cleaned.replace(/\D/g, '').length >= 4) {
        return cleaned;
      }
    }
  }
  return null;
}

function extractDayFromIso(dateStr?: string | null): number | undefined {
  if (!dateStr) return undefined;
  const m = String(dateStr).match(/^\d{4}-\d{2}-(\d{2})/);
  if (!m) return undefined;
  const d = parseInt(m[1], 10);
  return d >= 1 && d <= 31 ? d : undefined;
}

// ============================================================================
// CRUD SUPABASE — condominio_inscricoes_consumo
// ============================================================================

export async function fetchInscricoesSupabase(): Promise<{
  data: InscricaoConsumoSupabaseRecord[];
  missingTable?: boolean;
  error?: string;
}> {
  const { data, error } = await supabase
    .from('condominio_inscricoes_consumo')
    .select('*')
    .order('condominio_nome', { ascending: true })
    .order('concessionaria', { ascending: true })
    .order('inscricao', { ascending: true });

  if (error) {
    if (isSupabaseMissingTableError(error)) {
      return { data: [], missingTable: true, error: error.message };
    }
    return { data: [], error: error.message };
  }

  return { data: (data || []) as InscricaoConsumoSupabaseRecord[] };
}

export async function upsertInscricaoSupabase(
  input: InscricaoConsumoUpsertInput,
  userEmail: string
): Promise<{ data?: InscricaoConsumoSupabaseRecord; missingTable?: boolean; error?: string }> {
  const cleanInscricao = normalizeInscricaoCode(input.inscricao);
  if (!cleanInscricao) {
    return { error: 'Informe o número da inscrição / matrícula.' };
  }

  const payload = {
    id_condominio: String(input.idCondominio).trim(),
    condominio_nome: input.condominioNome.trim(),
    concessionaria: input.concessionaria,
    inscricao: cleanInscricao,
    codigo_instalacao: input.codigoInstalacao?.trim() || null,
    rotulo: input.rotulo?.trim() || null,
    dia_vencimento:
      input.diaVencimento && input.diaVencimento >= 1 && input.diaVencimento <= 31
        ? input.diaVencimento
        : null,
    observacoes: input.observacoes?.trim() || null,
    ativo: input.ativo !== undefined ? Boolean(input.ativo) : true,
    origem: input.origem || 'manual',
    atualizado_por_email: userEmail || null,
  };

  const { data, error } = await supabase
    .from('condominio_inscricoes_consumo')
    .upsert(payload, { onConflict: 'id_condominio,concessionaria,inscricao' })
    .select('*')
    .single();

  if (error) {
    if (isSupabaseMissingTableError(error)) {
      return { missingTable: true, error: error.message };
    }
    return { error: error.message };
  }

  return { data: data as InscricaoConsumoSupabaseRecord };
}

export async function updateInscricaoByIdSupabase(
  id: string,
  input: InscricaoConsumoUpsertInput,
  userEmail: string
): Promise<{ data?: InscricaoConsumoSupabaseRecord; error?: string }> {
  const cleanInscricao = normalizeInscricaoCode(input.inscricao);
  if (!cleanInscricao) {
    return { error: 'Informe o número da inscrição / matrícula.' };
  }

  const { data, error } = await supabase
    .from('condominio_inscricoes_consumo')
    .update({
      id_condominio: String(input.idCondominio).trim(),
      condominio_nome: input.condominioNome.trim(),
      concessionaria: input.concessionaria,
      inscricao: cleanInscricao,
      codigo_instalacao: input.codigoInstalacao?.trim() || null,
      rotulo: input.rotulo?.trim() || null,
      dia_vencimento:
        input.diaVencimento && input.diaVencimento >= 1 && input.diaVencimento <= 31
          ? input.diaVencimento
          : null,
      observacoes: input.observacoes?.trim() || null,
      ativo: input.ativo !== undefined ? Boolean(input.ativo) : true,
      origem: input.origem || 'manual',
      atualizado_por_email: userEmail || null,
    })
    .eq('id', id)
    .select('*')
    .single();

  if (error) return { error: error.message };
  return { data: data as InscricaoConsumoSupabaseRecord };
}

export async function deleteInscricaoSupabase(id: string): Promise<{ error?: string }> {
  const { error } = await supabase
    .from('condominio_inscricoes_consumo')
    .delete()
    .eq('id', id);
  if (error) return { error: error.message };
  return {};
}

// ============================================================================
// EXTRAÇÃO AUTOMÁTICA DA SUPERLÓGICA (NEOENERGIA & CAESB) + MERGE
// ============================================================================

export interface SuperlogicaInscricaoDetected {
  idCondominio: string;
  condominioCodigo?: string;
  condominioNome: string;
  concessionaria: ConcessionariaTipo;
  inscricao: string;
  codigoInstalacao?: string;
  diaVencimento?: number;
  fornecedorDetectado?: string;
  complementoDetectado?: string;
  ultimoValor?: number;
  ultimoVencimento?: string;
}

export async function fetchInscricoesFromSuperlogica(
  accessToken: string,
  condominios: CondominioItem[],
  contas: ContaAnalitica[],
  targetCondominioId?: string,
  onProgress?: (done: number, total: number) => void
): Promise<SuperlogicaInscricaoDetected[]> {
  if (!accessToken) return [];

  const validCondos = (condominios || []).filter(
    (c) => c && c.id && String(c.id).trim() !== '-1'
  );
  const targetList =
    targetCondominioId && targetCondominioId !== '-1'
      ? validCondos.filter((c) => String(c.id) === String(targetCondominioId))
      : validCondos;

  if (targetList.length === 0) return [];

  const contasMap = new Map<string, ContaAnalitica>();
  (contas || []).forEach((c) => contasMap.set(String(c.codigo), c));

  const now = new Date();
  const past60 = new Date(now.getFullYear(), now.getMonth() - 2, 1);
  const future45 = new Date(now.getFullYear(), now.getMonth() + 2, 0);
  const fmt = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  const dtPastInicio = fmt(past60);
  const dtNowFim = fmt(future45);

  const detectedMap = new Map<string, SuperlogicaInscricaoDetected>();

  const registerCandidate = (cand: {
    condo: CondominioItem;
    fornecedor?: string;
    descricaoConta?: string;
    complemento?: string;
    consumoMatricula?: string;
    codigoInstalacao?: string;
    diaVencimento?: number;
    valor?: number;
    vencimento?: string;
  }) => {
    const concessionaria = detectConcessionaria(
      cand.fornecedor,
      cand.descricaoConta,
      cand.complemento
    );
    if (!concessionaria) return;

    const rawInsc =
      normalizeInscricaoCode(cand.consumoMatricula) ||
      normalizeInscricaoCode(cand.codigoInstalacao) ||
      extractInscricaoFromText(cand.complemento) ||
      '';
    if (!rawInsc) return;

    const key = makeMergeKey(cand.condo.id, concessionaria, rawInsc);
    const existing = detectedMap.get(key);

    if (!existing) {
      detectedMap.set(key, {
        idCondominio: String(cand.condo.id),
        condominioCodigo: extractCondominioCode3(cand.condo) || undefined,
        condominioNome: cand.condo.nome,
        concessionaria,
        inscricao: rawInsc,
        codigoInstalacao: normalizeInscricaoCode(cand.codigoInstalacao) || undefined,
        diaVencimento: cand.diaVencimento,
        fornecedorDetectado: cand.fornecedor,
        complementoDetectado: cand.complemento,
        ultimoValor: cand.valor && cand.valor > 0 ? cand.valor : undefined,
        ultimoVencimento: cand.vencimento || undefined,
      });
      return;
    }

    // Atualiza com dados mais recentes/completos
    const isNewer =
      cand.vencimento && (!existing.ultimoVencimento || cand.vencimento > existing.ultimoVencimento);
    if (isNewer) {
      existing.ultimoVencimento = cand.vencimento;
      if (cand.valor && cand.valor > 0) existing.ultimoValor = cand.valor;
      if (cand.diaVencimento) existing.diaVencimento = cand.diaVencimento;
    } else if (!existing.ultimoValor && cand.valor && cand.valor > 0) {
      existing.ultimoValor = cand.valor;
    }
    if (!existing.codigoInstalacao && cand.codigoInstalacao) {
      existing.codigoInstalacao = normalizeInscricaoCode(cand.codigoInstalacao);
    }
    if (!existing.complementoDetectado && cand.complemento) {
      existing.complementoDetectado = cand.complemento;
    }
  };

  let completed = 0;
  onProgress?.(0, targetList.length);

  const CONCURRENCY = 5;
  for (let i = 0; i < targetList.length; i += CONCURRENCY) {
    const chunk = targetList.slice(i, i + CONCURRENCY);
    await Promise.all(
      chunk.map(async (condo) => {
        const [recRes, despRes] = await Promise.all([
          fetchDespesasRecorrentesNaoLancadas(accessToken, {
            idCondominio: condo.id,
            dtInicio: fmt(new Date(now.getFullYear(), now.getMonth(), 1)),
            dtFim: dtNowFim,
            condominiosList: [condo],
            contasMap,
          }).catch(() => ({ items: [] as DespesaRecorrentePendente[], total: 0 })),
          fetchDespesas(accessToken, condo.id, {
            dtInicio: dtPastInicio,
            dtFim: dtNowFim,
          }).catch(() => ({ despesas: [] as DespesaItem[] })),
        ]);

        (recRes.items || []).forEach((r) => {
          registerCandidate({
            condo,
            fornecedor: r.fornecedor,
            descricaoConta: r.descricaoConta,
            complemento: r.complemento,
            consumoMatricula: r.consumoMatricula,
            codigoInstalacao: r.codigoInstalacao,
            diaVencimento: r.diaVencimentoPrevisto,
            valor: r.ultimoValor,
            vencimento: r.ultimoVencimento || r.dataVencimentoSugerida,
          });
        });

        (despRes.despesas || []).forEach((d) => {
          registerCandidate({
            condo,
            fornecedor: d.fornecedor,
            descricaoConta: d.descricaoConta,
            complemento: d.complemento,
            consumoMatricula: d.consumoMatricula,
            codigoInstalacao: d.codigoInstalacao,
            diaVencimento: extractDayFromIso(d.vencimento),
            valor: d.valor,
            vencimento: d.vencimento,
          });
        });

        completed += 1;
        onProgress?.(completed, targetList.length);
      })
    );
  }

  return Array.from(detectedMap.values());
}

export function mergeInscricoes(
  detected: SuperlogicaInscricaoDetected[],
  saved: InscricaoConsumoSupabaseRecord[],
  condominios: CondominioItem[]
): InscricaoConsumoMergedItem[] {
  const condoLookup = new Map<string, CondominioItem>();
  (condominios || []).forEach((c) => condoLookup.set(String(c.id), c));

  const map = new Map<string, InscricaoConsumoMergedItem>();

  for (const d of detected) {
    const key = makeMergeKey(d.idCondominio, d.concessionaria, d.inscricao);
    const condo = condoLookup.get(String(d.idCondominio));
    const nomeFinal = condo?.nome || d.condominioNome;
    map.set(key, {
      key,
      idCondominio: String(d.idCondominio),
      condominioCodigo:
        d.condominioCodigo ||
        extractCondominioCode3(condo || { id: d.idCondominio, nome: nomeFinal }) ||
        undefined,
      condominioNome: nomeFinal,
      concessionaria: d.concessionaria,
      inscricao: d.inscricao,
      codigoInstalacao: d.codigoInstalacao,
      diaVencimento: d.diaVencimento,
      ativo: true,
      origem: 'superlogica',
      fornecedorDetectado: d.fornecedorDetectado,
      complementoDetectado: d.complementoDetectado,
      ultimoValor: d.ultimoValor,
      ultimoVencimento: d.ultimoVencimento,
    });
  }

  for (const s of saved) {
    const key = makeMergeKey(s.id_condominio, s.concessionaria, s.inscricao);
    const existing = map.get(key);
    const condo = condoLookup.get(String(s.id_condominio));

    if (existing) {
      map.set(key, {
        ...existing,
        supabaseId: s.id,
        inscricao: s.inscricao || existing.inscricao,
        codigoInstalacao: s.codigo_instalacao || existing.codigoInstalacao,
        rotulo: s.rotulo || undefined,
        diaVencimento: s.dia_vencimento ?? existing.diaVencimento,
        observacoes: s.observacoes || undefined,
        ativo: s.ativo,
        origem: 'superlogica_enriquecida',
        atualizadoPorEmail: s.atualizado_por_email,
        updatedAt: s.updated_at,
      });
    } else {
      const nomeFinal = condo?.nome || s.condominio_nome;
      map.set(key, {
        key,
        supabaseId: s.id,
        idCondominio: String(s.id_condominio),
        condominioCodigo:
          extractCondominioCode3(condo || { id: s.id_condominio, nome: nomeFinal }) || undefined,
        condominioNome: nomeFinal,
        concessionaria: s.concessionaria,
        inscricao: s.inscricao,
        codigoInstalacao: s.codigo_instalacao || undefined,
        rotulo: s.rotulo || undefined,
        diaVencimento: s.dia_vencimento ?? undefined,
        observacoes: s.observacoes || undefined,
        ativo: s.ativo,
        origem: s.origem === 'superlogica_enriquecida' ? 'superlogica_enriquecida' : 'manual',
        atualizadoPorEmail: s.atualizado_por_email,
        updatedAt: s.updated_at,
      });
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    const cCmp = a.condominioNome.localeCompare(b.condominioNome, 'pt-BR');
    if (cCmp !== 0) return cCmp;
    if (a.concessionaria !== b.concessionaria) {
      return a.concessionaria === 'neoenergia' ? -1 : 1;
    }
    return a.inscricao.localeCompare(b.inscricao, 'pt-BR');
  });
}

export function exportInscricoesToExcel(items: InscricaoConsumoMergedItem[]): void {
  const rows = items.map((item) => ({
    'Cód. Condomínio': item.condominioCodigo || item.idCondominio,
    Condomínio: item.condominioNome,
    Concessionária: item.concessionaria === 'neoenergia' ? 'Neoenergia' : 'CAESB',
    'Inscrição / Matrícula': item.inscricao,
    'Código de Instalação': item.codigoInstalacao || '',
    'Rótulo / Localização': item.rotulo || '',
    'Dia Vencimento': item.diaVencimento ? String(item.diaVencimento).padStart(2, '0') : '',
    'Último Valor (R$)': item.ultimoValor ?? '',
    Observações: item.observacoes || '',
    Status: item.ativo ? 'Ativa' : 'Inativa',
    Origem:
      item.origem === 'manual'
        ? 'Manual (Supabase)'
        : item.origem === 'superlogica_enriquecida'
        ? 'Superlógica + Supabase'
        : 'Superlógica',
  }));

  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = [
    { wch: 16 },
    { wch: 36 },
    { wch: 15 },
    { wch: 22 },
    { wch: 22 },
    { wch: 24 },
    { wch: 14 },
    { wch: 16 },
    { wch: 36 },
    { wch: 10 },
    { wch: 22 },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Inscricoes');
  const today = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `Inscricoes_Neoenergia_CAESB_${today}.xlsx`);
}
