import { supabase } from './supabase';
import { CondominioItem } from '../types';
import {
  ImportBatchResult,
  ImportItemDetail,
  NotaFiscalEstruturada,
  ParsedXmlCancellationEvent,
  RepositorioNotaPayload,
  RepositorioNotaResumo,
} from './repositorioNotasTypes';
import {
  buildCondominioCnpjMap,
  compressXmlString,
  decompressXmlString,
  isValidCnpj,
  onlyDigits,
  parseXmlCancellationEvents,
  parseXmlFileToCandidates,
} from './xmlNotaParser';
import { isTestCondominio888 } from './stringUtils';

const TABLE_NOTAS = 'repositorio_notas';
const TABLE_XML = 'repositorio_notas_xml';
const TABLE_CONDOMINIOS_CNPJ = 'repositorio_condominios_cnpj';

const LEGACY_LIGHTWEIGHT_SELECT_COLUMNS = [
  'id',
  'id_condominio',
  'condominio_nome',
  'cnpj_tomador',
  'tomador_nome',
  'mes_emissao',
  'data_emissao',
  'numero_nota',
  'serie',
  'tipo_padrao',
  'chave_acesso',
  'codigo_verificacao',
  'prestador_cnpj_cpf',
  'prestador_nome',
  'valor_servicos',
  'valor_retencoes',
  'valor_liquido',
  'discriminacao_resumo',
  'chave_deduplicacao',
  'nome_arquivo_original',
  'tamanho_xml_bytes',
  'tamanho_comprimido_bytes',
  'criado_por_email',
  'created_at',
  'updated_at',
].join(',');

const LIGHTWEIGHT_SELECT_COLUMNS = [
  LEGACY_LIGHTWEIGHT_SELECT_COLUMNS,
  'status_nota',
  'cancelada_em',
  'motivo_cancelamento',
  'codigo_evento_cancelamento',
  'protocolo_cancelamento',
].join(',');

function extractErrorInfo(err: unknown): { code: string; message: string } {
  if (!err || typeof err !== 'object') {
    return { code: '', message: typeof err === 'string' ? err : '' };
  }
  const obj = err as { code?: unknown; message?: unknown };
  return {
    code: typeof obj.code === 'string' || typeof obj.code === 'number' ? String(obj.code) : '',
    message: typeof obj.message === 'string' ? obj.message : '',
  };
}

function isMissingColumnError(err: unknown): boolean {
  const { code: rawCode, message } = extractErrorInfo(err);
  const code = rawCode.toUpperCase();
  const msg = message.toLowerCase();
  return code === '42703' || (msg.includes('status_nota') && msg.includes('does not exist'));
}

export function mergeCancellationIntoNota(
  structured: NotaFiscalEstruturada,
  resumo: RepositorioNotaResumo
): NotaFiscalEstruturada {
  const isCancelada = resumo.status_nota === 'cancelada' || Boolean(structured.cancelada);
  if (!isCancelada) return structured;
  return {
    ...structured,
    cancelada: true,
    situacaoNfse: 'NFS-e Cancelada',
    canceladaEm: resumo.cancelada_em || structured.canceladaEm,
    motivoCancelamento: resumo.motivo_cancelamento || structured.motivoCancelamento,
    codigoEventoCancelamento:
      resumo.codigo_evento_cancelamento || structured.codigoEventoCancelamento,
    protocoloCancelamento: resumo.protocolo_cancelamento || structured.protocoloCancelamento,
  };
}

// Cache em memória (LRU simples de até 40 notas) para evitar nova leitura no banco
// quando o operador visualiza a nota e em seguida exporta PDF ou baixa o XML.
const payloadCache = new Map<string, RepositorioNotaPayload>();
const MAX_PAYLOAD_CACHE = 40;

function cachePayload(notaId: string, payload: RepositorioNotaPayload): void {
  if (payloadCache.size >= MAX_PAYLOAD_CACHE) {
    const oldestKey = payloadCache.keys().next().value;
    if (oldestKey) payloadCache.delete(oldestKey);
  }
  payloadCache.set(notaId, payload);
}

export function isMissingRepositorioTableError(err: unknown): boolean {
  const { code: rawCode, message } = extractErrorInfo(err);
  const code = rawCode.toUpperCase();
  const msg = message.toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    (msg.includes('repositorio_notas') && (msg.includes('does not exist') || msg.includes('could not find the table')))
  );
}

export type RepositorioScope = 'condominio' | 'todos' | 'nao_vinculadas';

export interface FetchRepositorioNotasParams {
  mesEmissao: string; // YYYY-MM
  scope: RepositorioScope;
  condominioId?: string;
}

// Reconcilia uma única vez por sessão notas já arquivadas cujo mês de competência
// difere do mês de emissão (ex.: emissão retroativa no mês seguinte), sem baixar XMLs.
let reconcileCompetenciaPromise: Promise<void> | null = null;

async function fetchAllPaginatedRows<T>(
  table: string,
  columns: string,
  orderColumn: string,
  pageSize = 1000
): Promise<T[] | null> {
  const all: T[] = [];
  for (let from = 0; from < 50000; from += pageSize) {
    const { data, error } = await supabase
      .from(table)
      .select(columns)
      .order(orderColumn, { ascending: true })
      .range(from, from + pageSize - 1);

    if (error || !Array.isArray(data)) {
      return null;
    }
    all.push(...(data as T[]));
    if (data.length < pageSize) {
      break;
    }
  }
  return all;
}

async function reconcileNotasCompetenciaOnce(): Promise<void> {
  if (reconcileCompetenciaPromise) {
    return reconcileCompetenciaPromise;
  }

  reconcileCompetenciaPromise = (async () => {
    try {
      // Caminho principal (escala ilimitada no PostgreSQL, sem limite de 1.000 linhas do PostgREST)
      const rpcRes = await supabase.rpc('reconciliar_competencia_repositorio_notas');
      if (!rpcRes.error) {
        return;
      }

      const code = String(rpcRes.error.code || '').toUpperCase();
      const msg = String(rpcRes.error.message || '').toLowerCase();
      const rpcMissing =
        code === '42883' ||
        code === 'PGRST202' ||
        msg.includes('reconciliar_competencia_repositorio_notas');
      if (!rpcMissing) {
        return;
      }

      // Fallback paginado seguro caso a RPC SQL ainda não tenha sido aplicada no Supabase
      const [notasRows, xmlRows] = await Promise.all([
        fetchAllPaginatedRows<{ id: string; mes_emissao: string }>(
          TABLE_NOTAS,
          'id, mes_emissao',
          'id'
        ),
        fetchAllPaginatedRows<{ nota_id: string; comp: string | null }>(
          TABLE_XML,
          'nota_id, comp:dados_fiscais->>competencia',
          'nota_id'
        ),
      ]);

      if (!notasRows || !xmlRows) {
        return;
      }

      const currentMonthById = new Map<string, string>();
      for (const row of notasRows) {
        if (row?.id && row?.mes_emissao) {
          currentMonthById.set(String(row.id), String(row.mes_emissao));
        }
      }

      const updates: Array<{ id: string; targetMonth: string }> = [];
      for (const row of xmlRows) {
        const comp = typeof row?.comp === 'string' ? row.comp.trim() : '';
        if (!/^\d{4}-\d{2}$/.test(comp)) continue;
        const currentMonth = currentMonthById.get(String(row.nota_id));
        if (currentMonth && currentMonth !== comp) {
          updates.push({ id: String(row.nota_id), targetMonth: comp });
        }
      }

      if (updates.length === 0) return;

      const idsByTargetMonth = new Map<string, string[]>();
      for (const u of updates) {
        const list = idsByTargetMonth.get(u.targetMonth) || [];
        list.push(u.id);
        idsByTargetMonth.set(u.targetMonth, list);
      }

      await Promise.all(
        Array.from(idsByTargetMonth.entries()).map(([targetMonth, ids]) =>
          supabase.from(TABLE_NOTAS).update({ mes_emissao: targetMonth }).in('id', ids)
        )
      );
    } catch {
      // Falha silenciosa: não bloqueia a listagem principal
    }
  })();

  return reconcileCompetenciaPromise;
}

// Espelha a carteira ativa de condomínios (CNPJ -> id_condominio, nome) em
// public.repositorio_condominios_cnpj e vincula automaticamente notas ainda sem
// condomínio (ex.: ingeridas pelo workflow diário ADN do GitHub Actions).
let lastSyncedCondoFingerprint = '';
let activeCondoSyncPromise: Promise<void> | null = null;

export async function syncCondominioDirectoryAndAutoLinkOnce(
  condominios: CondominioItem[]
): Promise<void> {
  const cnpjMap = buildCondominioCnpjMap(condominios);
  if (cnpjMap.size === 0) return;

  const entries = Array.from(cnpjMap.entries())
    .filter(([cnpj, cond]) => !isTestCondominio888(cond) && isValidCnpj(cnpj))
    .map(([cnpj, cond]) => ({
      cnpj,
      id_condominio: String(cond.id),
      condominio_nome: cond.nome,
    }))
    .sort((a, b) => a.cnpj.localeCompare(b.cnpj));

  if (entries.length === 0) return;

  const fingerprint = entries.map((e) => `${e.cnpj}:${e.id_condominio}`).join('|');
  if (fingerprint === lastSyncedCondoFingerprint) {
    return activeCondoSyncPromise || undefined;
  }

  activeCondoSyncPromise = (async () => {
    try {
      // 1. Mantém o diretório de CNPJs atualizado para o RPC de ingestão automática (ADN)
      const { error: upsertErr } = await supabase
        .from(TABLE_CONDOMINIOS_CNPJ)
        .upsert(entries, { onConflict: 'cnpj' });

      if (!upsertErr) {
        lastSyncedCondoFingerprint = fingerprint;
      }
    } catch {
      // Ignora silenciosamente se a tabela auxiliar ainda não tiver sido criada no Supabase
    }

    try {
      // 2. Auto-vincula notas já salvas que estejam sem condomínio mas cujo CNPJ tomador existe na carteira
      const { data: unlinkedRows, error } = await supabase
        .from(TABLE_NOTAS)
        .select('id, cnpj_tomador')
        .is('id_condominio', null);

      if (error || !unlinkedRows || unlinkedRows.length === 0) return;

      const byCondo = new Map<string, { cond: CondominioItem; ids: string[] }>();
      for (const row of unlinkedRows as Array<{ id: string; cnpj_tomador: string }>) {
        const cnpj = onlyDigits(row?.cnpj_tomador || '');
        if (cnpj.length !== 14) continue;
        const match = cnpjMap.get(cnpj);
        if (!match) continue;
        const key = String(match.id);
        const bucket = byCondo.get(key) || { cond: match, ids: [] };
        bucket.ids.push(String(row.id));
        byCondo.set(key, bucket);
      }

      if (byCondo.size === 0) return;

      await Promise.all(
        Array.from(byCondo.values()).map(({ cond, ids }) =>
          supabase
            .from(TABLE_NOTAS)
            .update({
              id_condominio: String(cond.id),
              condominio_nome: cond.nome,
            })
            .in('id', ids)
        )
      );
    } catch {
      // Falha silenciosa: não bloqueia a listagem
    }
  })();

  return activeCondoSyncPromise;
}

export async function fetchRepositorioNotas(
  params: FetchRepositorioNotasParams
): Promise<{
  items: RepositorioNotaResumo[];
  missingTable?: boolean;
  error?: string;
}> {
  try {
    await reconcileNotasCompetenciaOnce();

    const buildQuery = (columns: string) => {
      let q = supabase
        .from(TABLE_NOTAS)
        .select(columns)
        .eq('mes_emissao', params.mesEmissao)
        .order('data_emissao', { ascending: false })
        .order('numero_nota', { ascending: false });

      if (params.scope === 'nao_vinculadas') {
        q = q.is('id_condominio', null);
      } else if (
        params.scope === 'condominio' &&
        params.condominioId &&
        params.condominioId !== '-1'
      ) {
        q = q.eq('id_condominio', String(params.condominioId));
      }
      return q;
    };

    let { data, error } = await buildQuery(LIGHTWEIGHT_SELECT_COLUMNS);
    if (error && isMissingColumnError(error)) {
      const legacyRes = await buildQuery(LEGACY_LIGHTWEIGHT_SELECT_COLUMNS);
      data = legacyRes.data;
      error = legacyRes.error;
    }

    if (error) {
      if (isMissingRepositorioTableError(error)) {
        return { items: [], missingTable: true };
      }
      return { items: [], error: error.message || 'Erro ao carregar notas do repositório.' };
    }

    const items = ((data || []) as unknown as RepositorioNotaResumo[]).map((row) => ({
      ...row,
      status_nota: row.status_nota === 'cancelada' ? ('cancelada' as const) : ('ativa' as const),
      valor_servicos: Number(row.valor_servicos || 0),
      valor_retencoes: Number(row.valor_retencoes || 0),
      valor_liquido: Number(row.valor_liquido || 0),
    }));

    return { items };
  } catch (err: unknown) {
    if (isMissingRepositorioTableError(err)) {
      return { items: [], missingTable: true };
    }
    return {
      items: [],
      error: extractErrorInfo(err).message || 'Erro inesperado ao consultar o repositório.',
    };
  }
}

export async function fetchUnlinkedCountForMonth(mesEmissao: string): Promise<number> {
  try {
    const { count, error } = await supabase
      .from(TABLE_NOTAS)
      .select('id', { count: 'exact', head: true })
      .eq('mes_emissao', mesEmissao)
      .is('id_condominio', null);

    if (error) return 0;
    return count || 0;
  } catch {
    return 0;
  }
}

export async function fetchRepositorioNotaPayload(
  notaId: string
): Promise<{ payload?: RepositorioNotaPayload; error?: string }> {
  const cached = payloadCache.get(notaId);
  if (cached) {
    return { payload: cached };
  }

  try {
    const { data, error } = await supabase
      .from(TABLE_XML)
      .select('nota_id, compressao, xml_payload_base64, dados_fiscais')
      .eq('nota_id', notaId)
      .single();

    if (error || !data) {
      return { error: error?.message || 'Conteúdo XML desta nota não encontrado.' };
    }

    const payload = data as RepositorioNotaPayload;

    // Re-parseia o XML original sob demanda (<2ms) para garantir que evoluções do
    // layout oficial (ex.: DANFSe v2.0 + bloco IBS/CBS) e notas ingeridas via
    // integração externa (ADN/GitHub Actions com dados_fiscais mínimos) renderizem
    // 100% dos campos fiscais imediatamente.
    if (payload.xml_payload_base64) {
      try {
        const xmlText = await decompressXmlString(payload.xml_payload_base64, payload.compressao);
        const reparsed = parseXmlFileToCandidates('nota.xml', xmlText);
        if (reparsed[0]?.nota) {
          payload.dados_fiscais = reparsed[0].nota;
        }
      } catch {
        // Mantém payload.dados_fiscais salvo no banco como fallback seguro
      }
    }

    if (!payload.dados_fiscais || !payload.dados_fiscais.prestador || !payload.dados_fiscais.valores) {
      return { error: 'Não foi possível interpretar o XML desta nota para montagem do PDF.' };
    }

    cachePayload(notaId, payload);
    return { payload };
  } catch (err: unknown) {
    return {
      error: extractErrorInfo(err).message || 'Erro ao carregar dados completos da nota.',
    };
  }
}

export async function downloadOriginalXml(nota: RepositorioNotaResumo): Promise<{ ok: boolean; error?: string }> {
  const res = await fetchRepositorioNotaPayload(nota.id);
  if (res.error || !res.payload) {
    return { ok: false, error: res.error || 'XML não encontrado.' };
  }

  try {
    const xmlText = await decompressXmlString(
      res.payload.xml_payload_base64,
      res.payload.compressao
    );
    const blob = new Blob([xmlText], { type: 'application/xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeBase =
      nota.nome_arquivo_original && /\.xml$/i.test(nota.nome_arquivo_original)
        ? nota.nome_arquivo_original
        : `NF_${nota.numero_nota}_${onlyDigits(nota.prestador_cnpj_cpf) || 'nota'}.xml`;
    a.href = url;
    a.download = safeBase;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return { ok: true };
  } catch (err: unknown) {
    return {
      ok: false,
      error: extractErrorInfo(err).message || 'Falha ao descomprimir o arquivo XML.',
    };
  }
}

export async function vincularNotaCondominio(
  notaId: string,
  condominio: CondominioItem
): Promise<{ ok: boolean; error?: string }> {
  try {
    const { error } = await supabase
      .from(TABLE_NOTAS)
      .update({
        id_condominio: String(condominio.id),
        condominio_nome: condominio.nome,
      })
      .eq('id', notaId);

    if (error) {
      return { ok: false, error: error.message };
    }
    return { ok: true };
  } catch (err: unknown) {
    return { ok: false, error: extractErrorInfo(err).message || 'Erro ao vincular condomínio.' };
  }
}

export async function excluirNotaRepositorio(notaId: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const { error } = await supabase.from(TABLE_NOTAS).delete().eq('id', notaId);
    if (error) {
      return { ok: false, error: error.message };
    }
    payloadCache.delete(notaId);
    return { ok: true };
  } catch (err: unknown) {
    return { ok: false, error: extractErrorInfo(err).message || 'Erro ao excluir nota.' };
  }
}

export interface ImportProgress {
  phase: 'reading' | 'checking' | 'saving';
  done: number;
  total: number;
}

export async function importXmlBatchToRepositorio(
  files: File[],
  condominios: CondominioItem[],
  userEmail: string,
  onProgress?: (progress: ImportProgress) => void
): Promise<ImportBatchResult> {
  const cnpjMap = buildCondominioCnpjMap(condominios);
  const items: ImportItemDetail[] = [];

  type PreparedCandidate = {
    fileName: string;
    rawXml: string;
    chaveDeduplicacao: string;
    mesEmissao: string;
    discriminacaoResumo: string;
    condominio: CondominioItem | null;
    nota: ReturnType<typeof parseXmlFileToCandidates>[number]['nota'];
  };

  const uniqueInBatch = new Map<string, PreparedCandidate>();
  let totalNotesFound = 0;
  const cancellationEvents: ParsedXmlCancellationEvent[] = [];

  // Etapa 1: Leitura e parsing de todos os arquivos no navegador
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    onProgress?.({ phase: 'reading', done: i + 1, total: files.length });

    if (!/\.xml$/i.test(file.name)) {
      items.push({
        fileName: file.name,
        status: 'error',
        reason: 'Arquivo ignorado: apenas arquivos com extensão .xml são aceitos.',
      });
      continue;
    }

    try {
      const text = await file.text();
      const cancelEvents = parseXmlCancellationEvents(file.name, text);
      if (cancelEvents.length > 0) {
        totalNotesFound += cancelEvents.length;
        cancellationEvents.push(...cancelEvents);
        continue;
      }

      const parsedList = parseXmlFileToCandidates(file.name, text);
      totalNotesFound += parsedList.length;

      for (const cand of parsedList) {
        const prevInBatch = uniqueInBatch.get(cand.chaveDeduplicacao);
        if (prevInBatch) {
          // Se a nova versão no mesmo lote estiver cancelada e a anterior ativa, prevalece a cancelada
          if (cand.nota.cancelada && !prevInBatch.nota.cancelada) {
            items.push({
              fileName: prevInBatch.fileName,
              status: 'duplicate',
              numeroNota: prevInBatch.nota.numero,
              prestadorNome: prevInBatch.nota.prestador.razaoSocial,
              cnpjTomador: prevInBatch.nota.tomador.cnpjCpf,
              mesEmissao: prevInBatch.mesEmissao,
              valorServicos: prevInBatch.nota.valores.valorServicos,
              tipoPadrao: prevInBatch.nota.tipoPadrao,
              reason: 'Substituída pela versão cancelada presente no mesmo lote.',
            });
          } else {
            items.push({
              fileName: cand.fileName,
              status: 'duplicate',
              numeroNota: cand.nota.numero,
              prestadorNome: cand.nota.prestador.razaoSocial,
              cnpjTomador: cand.nota.tomador.cnpjCpf,
              mesEmissao: cand.mesEmissao,
              valorServicos: cand.nota.valores.valorServicos,
              tipoPadrao: cand.nota.tipoPadrao,
              reason: 'Duplicada dentro do mesmo lote enviado.',
            });
            continue;
          }
        }

        const cnpjTomador = onlyDigits(cand.nota.tomador.cnpjCpf);
        const condominio = cnpjTomador.length === 14 ? cnpjMap.get(cnpjTomador) || null : null;

        uniqueInBatch.set(cand.chaveDeduplicacao, {
          fileName: cand.fileName,
          rawXml: cand.rawXml,
          chaveDeduplicacao: cand.chaveDeduplicacao,
          mesEmissao: cand.mesEmissao,
          discriminacaoResumo: cand.discriminacaoResumo,
          condominio,
          nota: cand.nota,
        });
      }
    } catch (err: unknown) {
      items.push({
        fileName: file.name,
        status: 'error',
        reason: extractErrorInfo(err).message || 'Não foi possível ler este arquivo XML.',
      });
    }
  }

  // Etapa 2: Verificação em lote contra o banco de dados para detectar duplicidades e atualizações de cancelamento
  type ExistingNotaRow = {
    id: string;
    chave_deduplicacao: string;
    status_nota?: string | null;
    cancelada_em?: string | null;
    motivo_cancelamento?: string | null;
    codigo_evento_cancelamento?: string | null;
    protocolo_cancelamento?: string | null;
    id_condominio?: string | null;
    condominio_nome?: string | null;
  };

  const allCandidates = Array.from(uniqueInBatch.values());
  const existingByKey = new Map<string, ExistingNotaRow>();
  const CHECK_CHUNK = 100;

  for (let i = 0; i < allCandidates.length; i += CHECK_CHUNK) {
    const slice = allCandidates.slice(i, i + CHECK_CHUNK);
    onProgress?.({
      phase: 'checking',
      done: Math.min(i + CHECK_CHUNK, allCandidates.length),
      total: allCandidates.length,
    });
    const keys = slice.map((c) => c.chaveDeduplicacao);
    const initialRes = await supabase
      .from(TABLE_NOTAS)
      .select(
        'id, chave_deduplicacao, status_nota, cancelada_em, motivo_cancelamento, codigo_evento_cancelamento, protocolo_cancelamento, id_condominio, condominio_nome'
      )
      .in('chave_deduplicacao', keys);

    let rows = (initialRes.data || []) as unknown as ExistingNotaRow[];
    let error = initialRes.error;

    if (error && isMissingColumnError(error)) {
      const legacyRes = await supabase
        .from(TABLE_NOTAS)
        .select('id, chave_deduplicacao, id_condominio, condominio_nome')
        .in('chave_deduplicacao', keys);
      rows = (legacyRes.data || []) as unknown as ExistingNotaRow[];
      error = legacyRes.error;
    }

    if (error) {
      if (isMissingRepositorioTableError(error)) {
        throw new Error(
          'Tabelas do Repositório de Notas ainda não foram criadas no Supabase. Execute o script SQL de configuração.'
        );
      }
      throw new Error(error.message || 'Erro ao verificar duplicidades no banco.');
    }

    for (const row of rows) {
      if (row?.chave_deduplicacao) {
        existingByKey.set(String(row.chave_deduplicacao), row);
      }
    }
  }

  const toInsert: PreparedCandidate[] = [];
  const toUpdateCancelled: Array<{ cand: PreparedCandidate; existing: ExistingNotaRow }> = [];

  for (const cand of allCandidates) {
    const existing = existingByKey.get(cand.chaveDeduplicacao);
    if (existing) {
      const shouldUpgradeToCancelled =
        Boolean(cand.nota.cancelada) &&
        (existing.status_nota !== 'cancelada' ||
          (!existing.cancelada_em && Boolean(cand.nota.canceladaEm)));

      if (shouldUpgradeToCancelled) {
        toUpdateCancelled.push({ cand, existing });
      } else {
        items.push({
          fileName: cand.fileName,
          status: 'duplicate',
          notaId: existing.id,
          numeroNota: cand.nota.numero,
          prestadorNome: cand.nota.prestador.razaoSocial,
          condominioId: cand.condominio?.id ?? existing.id_condominio ?? null,
          condominioNome: cand.condominio?.nome ?? existing.condominio_nome ?? null,
          cnpjTomador: cand.nota.tomador.cnpjCpf,
          mesEmissao: cand.mesEmissao,
          valorServicos: cand.nota.valores.valorServicos,
          tipoPadrao: cand.nota.tipoPadrao,
          reason:
            existing.status_nota === 'cancelada'
              ? 'Nota já cadastrada como cancelada no repositório.'
              : 'Nota já cadastrada anteriormente no repositório.',
        });
      }
    } else {
      toInsert.push(cand);
    }
  }

  // Etapa 2B: Atualiza notas existentes válidas que chegaram posteriormente como CANCELADAS (XML completo)
  for (let i = 0; i < toUpdateCancelled.length; i++) {
    const { cand, existing } = toUpdateCancelled[i];
    onProgress?.({
      phase: 'saving',
      done: i + 1,
      total: toUpdateCancelled.length + toInsert.length,
    });

    const compressed = await compressXmlString(cand.rawXml);
    const updatePayload = {
      status_nota: 'cancelada' as const,
      cancelada_em: cand.nota.canceladaEm || existing.cancelada_em || null,
      motivo_cancelamento: cand.nota.motivoCancelamento || existing.motivo_cancelamento || null,
      codigo_evento_cancelamento:
        cand.nota.codigoEventoCancelamento || existing.codigo_evento_cancelamento || null,
      protocolo_cancelamento:
        cand.nota.protocoloCancelamento || existing.protocolo_cancelamento || null,
      nome_arquivo_original: cand.fileName,
      tamanho_xml_bytes: compressed.originalBytes,
      tamanho_comprimido_bytes: compressed.compressedBytes,
      updated_at: new Date().toISOString(),
    };

    const { error: updErr } = await supabase
      .from(TABLE_NOTAS)
      .update(updatePayload)
      .eq('id', existing.id);

    if (updErr) {
      items.push({
        fileName: cand.fileName,
        status: 'error',
        notaId: existing.id,
        numeroNota: cand.nota.numero,
        prestadorNome: cand.nota.prestador.razaoSocial,
        reason: isMissingColumnError(updErr)
          ? 'Atualize o script SQL do Supabase para habilitar o status de cancelamento.'
          : updErr.message || 'Erro ao atualizar nota existente para cancelada.',
      });
      continue;
    }

    await supabase
      .from(TABLE_XML)
      .upsert(
        {
          nota_id: existing.id,
          compressao: compressed.compressao,
          xml_payload_base64: compressed.base64,
          dados_fiscais: cand.nota,
        },
        { onConflict: 'nota_id' }
      );

    payloadCache.delete(existing.id);

    items.push({
      fileName: cand.fileName,
      status: 'updated_cancelled',
      notaId: existing.id,
      numeroNota: cand.nota.numero,
      prestadorNome: cand.nota.prestador.razaoSocial,
      condominioId: existing.id_condominio ?? cand.condominio?.id ?? null,
      condominioNome: existing.condominio_nome ?? cand.condominio?.nome ?? null,
      cnpjTomador: cand.nota.tomador.cnpjCpf,
      mesEmissao: cand.mesEmissao,
      valorServicos: cand.nota.valores.valorServicos,
      tipoPadrao: cand.nota.tipoPadrao,
      reason: 'Nota válida existente identificada e substituída para CANCELADA.',
    });
  }

  // Etapa 3: Compressão GZIP e inserção em blocos pequenos (para máxima fluidez e integridade)
  const INSERT_CHUNK = 15;
  const byCondoMap = new Map<
    string,
    { condominioId: string | null; condominioNome: string; count: number; totalValor: number }
  >();

  for (let i = 0; i < toInsert.length; i += INSERT_CHUNK) {
    const chunk = toInsert.slice(i, i + INSERT_CHUNK);
    onProgress?.({
      phase: 'saving',
      done: Math.min(i + chunk.length, toInsert.length),
      total: toInsert.length,
    });

    const compressedList = await Promise.all(
      chunk.map(async (cand) => ({
        cand,
        compressed: await compressXmlString(cand.rawXml),
      }))
    );

    const baseMetadataRows = compressedList.map(({ cand, compressed }) => ({
      id_condominio: cand.condominio ? String(cand.condominio.id) : null,
      condominio_nome: cand.condominio ? cand.condominio.nome : null,
      cnpj_tomador: onlyDigits(cand.nota.tomador.cnpjCpf),
      tomador_nome: cand.nota.tomador.razaoSocial || '',
      mes_emissao: cand.mesEmissao,
      data_emissao: cand.nota.dataEmissao,
      numero_nota: cand.nota.numero,
      serie: cand.nota.serie || '',
      tipo_padrao: cand.nota.tipoPadrao,
      chave_acesso: cand.nota.chaveAcesso || null,
      codigo_verificacao: cand.nota.codigoVerificacao || null,
      prestador_cnpj_cpf: onlyDigits(cand.nota.prestador.cnpjCpf),
      prestador_nome: cand.nota.prestador.razaoSocial || 'Prestador não informado',
      valor_servicos: cand.nota.valores.valorServicos,
      valor_retencoes: cand.nota.valores.valorTotalRetencoes,
      valor_liquido: cand.nota.valores.valorLiquido,
      discriminacao_resumo: cand.discriminacaoResumo,
      chave_deduplicacao: cand.chaveDeduplicacao,
      nome_arquivo_original: cand.fileName,
      tamanho_xml_bytes: compressed.originalBytes,
      tamanho_comprimido_bytes: compressed.compressedBytes,
      criado_por_email: userEmail || null,
    }));

    const hasCancelledInChunk = compressedList.some(({ cand }) => Boolean(cand.nota.cancelada));
    const metadataRows = hasCancelledInChunk
      ? baseMetadataRows.map((row, idx) => {
          const n = compressedList[idx].cand.nota;
          return {
            ...row,
            status_nota: n.cancelada ? 'cancelada' : 'ativa',
            cancelada_em: n.canceladaEm || null,
            motivo_cancelamento: n.motivoCancelamento || null,
            codigo_evento_cancelamento: n.codigoEventoCancelamento || null,
            protocolo_cancelamento: n.protocoloCancelamento || null,
          };
        })
      : baseMetadataRows;

    let { data: insertedRows, error: insertErr } = await supabase
      .from(TABLE_NOTAS)
      .upsert(metadataRows, { onConflict: 'chave_deduplicacao', ignoreDuplicates: true })
      .select('id, chave_deduplicacao');

    if (insertErr && hasCancelledInChunk && isMissingColumnError(insertErr)) {
      const retryRes = await supabase
        .from(TABLE_NOTAS)
        .upsert(baseMetadataRows, { onConflict: 'chave_deduplicacao', ignoreDuplicates: true })
        .select('id, chave_deduplicacao');
      insertedRows = retryRes.data;
      insertErr = retryRes.error;
    }

    if (insertErr) {
      for (const { cand } of compressedList) {
        items.push({
          fileName: cand.fileName,
          status: 'error',
          numeroNota: cand.nota.numero,
          prestadorNome: cand.nota.prestador.razaoSocial,
          reason: insertErr.message || 'Erro ao gravar metadados da nota.',
        });
      }
      continue;
    }

    const insertedByKey = new Map<string, string>();
    for (const row of insertedRows || []) {
      if (row?.chave_deduplicacao && row?.id) {
        insertedByKey.set(String(row.chave_deduplicacao), String(row.id));
      }
    }

    const xmlRows: Array<{
      nota_id: string;
      compressao: 'gzip' | 'plain';
      xml_payload_base64: string;
      dados_fiscais: PreparedCandidate['nota'];
    }> = [];

    for (const { cand, compressed } of compressedList) {
      const insertedId = insertedByKey.get(cand.chaveDeduplicacao);
      if (!insertedId) {
        // Ocorreu conflito simultâneo (outra sessão gravou no mesmo instante)
        items.push({
          fileName: cand.fileName,
          status: 'duplicate',
          numeroNota: cand.nota.numero,
          prestadorNome: cand.nota.prestador.razaoSocial,
          condominioId: cand.condominio?.id ?? null,
          condominioNome: cand.condominio?.nome ?? null,
          cnpjTomador: cand.nota.tomador.cnpjCpf,
          mesEmissao: cand.mesEmissao,
          valorServicos: cand.nota.valores.valorServicos,
          tipoPadrao: cand.nota.tipoPadrao,
          reason: 'Nota já gravada no repositório (concorrência).',
        });
        continue;
      }

      xmlRows.push({
        nota_id: insertedId,
        compressao: compressed.compressao,
        xml_payload_base64: compressed.base64,
        dados_fiscais: cand.nota,
      });

      const isUnlinked = !cand.condominio;
      items.push({
        fileName: cand.fileName,
        status: isUnlinked ? 'unlinked' : 'imported',
        notaId: insertedId,
        numeroNota: cand.nota.numero,
        prestadorNome: cand.nota.prestador.razaoSocial,
        condominioId: cand.condominio?.id ?? null,
        condominioNome: cand.condominio?.nome ?? null,
        cnpjTomador: cand.nota.tomador.cnpjCpf,
        mesEmissao: cand.mesEmissao,
        valorServicos: cand.nota.valores.valorServicos,
        tipoPadrao: cand.nota.tipoPadrao,
        reason: isUnlinked
          ? 'Importada sem vínculo: CNPJ do tomador não encontrado nos condomínios.'
          : undefined,
      });

      const mapKey = cand.condominio ? String(cand.condominio.id) : '__unlinked__';
      const existing = byCondoMap.get(mapKey);
      if (existing) {
        existing.count += 1;
        existing.totalValor += cand.nota.valores.valorServicos;
      } else {
        byCondoMap.set(mapKey, {
          condominioId: cand.condominio ? String(cand.condominio.id) : null,
          condominioNome: cand.condominio ? cand.condominio.nome : 'Condomínio não identificado',
          count: 1,
          totalValor: cand.nota.valores.valorServicos,
        });
      }
    }

    if (xmlRows.length > 0) {
      const { error: xmlErr } = await supabase
        .from(TABLE_XML)
        .upsert(xmlRows, { onConflict: 'nota_id', ignoreDuplicates: true });

      if (xmlErr) {
        // Se falhar gravar o payload XML, remove os cabeçalhos correspondentes para não deixar nota sem XML
        const idsToRollback = xmlRows.map((r) => r.nota_id);
        await supabase.from(TABLE_NOTAS).delete().in('id', idsToRollback);
        throw new Error(`Falha ao salvar XML comprimido: ${xmlErr.message}`);
      }
    }
  }

  // Etapa 4: Aplicação de XMLs avulsos de Evento de Cancelamento (ADN NFS-e Nacional / SEFAZ NF-e)
  if (cancellationEvents.length > 0) {
    const uniqueEventKeys = Array.from(new Set(cancellationEvents.map((ev) => ev.chaveAcesso)));
    type MatchedNoteForEvent = {
      id: string;
      chave_acesso: string;
      numero_nota: string;
      prestador_nome: string;
      id_condominio: string | null;
      condominio_nome: string | null;
      status_nota?: string | null;
      cancelada_em?: string | null;
      motivo_cancelamento?: string | null;
      codigo_evento_cancelamento?: string | null;
      protocolo_cancelamento?: string | null;
    };

    const matchedByChave = new Map<string, MatchedNoteForEvent>();
    for (let i = 0; i < uniqueEventKeys.length; i += CHECK_CHUNK) {
      const slice = uniqueEventKeys.slice(i, i + CHECK_CHUNK);
      const initialRes = await supabase
        .from(TABLE_NOTAS)
        .select(
          'id, chave_acesso, numero_nota, prestador_nome, id_condominio, condominio_nome, status_nota, cancelada_em, motivo_cancelamento, codigo_evento_cancelamento, protocolo_cancelamento'
        )
        .in('chave_acesso', slice);

      let matchedRows = (initialRes.data || []) as unknown as MatchedNoteForEvent[];
      let error = initialRes.error;

      if (error && isMissingColumnError(error)) {
        const legacyRes = await supabase
          .from(TABLE_NOTAS)
          .select('id, chave_acesso, numero_nota, prestador_nome, id_condominio, condominio_nome')
          .in('chave_acesso', slice);
        matchedRows = (legacyRes.data || []) as unknown as MatchedNoteForEvent[];
        error = legacyRes.error;
      }

      if (!error && matchedRows.length > 0) {
        for (const row of matchedRows) {
          if (row?.chave_acesso) {
            matchedByChave.set(onlyDigits(row.chave_acesso), row);
          }
        }
      }
    }

    for (const ev of cancellationEvents) {
      const match = matchedByChave.get(ev.chaveAcesso);
      if (!match) {
        items.push({
          fileName: ev.fileName,
          status: 'error',
          reason: `Evento de cancelamento (${ev.codigoEvento}): nota correspondente não encontrada no repositório.`,
        });
        continue;
      }

      const needsUpdate =
        match.status_nota !== 'cancelada' || (!match.cancelada_em && Boolean(ev.canceladaEm));

      if (!needsUpdate) {
        items.push({
          fileName: ev.fileName,
          status: 'duplicate',
          notaId: match.id,
          numeroNota: match.numero_nota,
          prestadorNome: match.prestador_nome,
          condominioId: match.id_condominio,
          condominioNome: match.condominio_nome,
          reason: 'Cancelamento já registrado anteriormente nesta nota.',
        });
        continue;
      }

      const { error: evErr } = await supabase
        .from(TABLE_NOTAS)
        .update({
          status_nota: 'cancelada',
          cancelada_em: ev.canceladaEm || match.cancelada_em || null,
          motivo_cancelamento: ev.motivoCancelamento || match.motivo_cancelamento || null,
          codigo_evento_cancelamento: ev.codigoEvento || match.codigo_evento_cancelamento || null,
          protocolo_cancelamento: ev.protocoloCancelamento || match.protocolo_cancelamento || null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', match.id);

      if (evErr) {
        items.push({
          fileName: ev.fileName,
          status: 'error',
          notaId: match.id,
          numeroNota: match.numero_nota,
          prestadorNome: match.prestador_nome,
          reason: evErr.message || 'Erro ao aplicar evento de cancelamento na nota.',
        });
        continue;
      }

      match.status_nota = 'cancelada';
      match.cancelada_em = ev.canceladaEm || match.cancelada_em || null;
      payloadCache.delete(match.id);

      items.push({
        fileName: ev.fileName,
        status: 'updated_cancelled',
        notaId: match.id,
        numeroNota: match.numero_nota,
        prestadorNome: match.prestador_nome,
        condominioId: match.id_condominio,
        condominioNome: match.condominio_nome,
        reason: `Evento ${ev.codigoEvento}: nota atualizada para CANCELADA.`,
      });
    }
  }

  const importedCount = items.filter((i) => i.status === 'imported').length;
  const updatedCancelledCount = items.filter((i) => i.status === 'updated_cancelled').length;
  const unlinkedCount = items.filter((i) => i.status === 'unlinked').length;
  const duplicateCount = items.filter((i) => i.status === 'duplicate').length;
  const errorCount = items.filter((i) => i.status === 'error').length;

  const byCondominio = Array.from(byCondoMap.values()).sort((a, b) => {
    if (a.condominioId === null) return 1;
    if (b.condominioId === null) return -1;
    return a.condominioNome.localeCompare(b.condominioNome, 'pt-BR');
  });

  return {
    totalFiles: files.length,
    totalNotesFound,
    importedCount,
    updatedCancelledCount,
    duplicateCount,
    unlinkedCount,
    errorCount,
    byCondominio,
    items,
  };
}
