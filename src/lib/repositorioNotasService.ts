import { supabase } from './supabase';
import { CondominioItem } from '../types';
import {
  ImportBatchResult,
  ImportItemDetail,
  RepositorioNotaPayload,
  RepositorioNotaResumo,
} from './repositorioNotasTypes';
import {
  buildCondominioCnpjMap,
  compressXmlString,
  decompressXmlString,
  onlyDigits,
  parseXmlFileToCandidates,
} from './xmlNotaParser';

const TABLE_NOTAS = 'repositorio_notas';
const TABLE_XML = 'repositorio_notas_xml';

const LIGHTWEIGHT_SELECT_COLUMNS = [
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

export function isMissingRepositorioTableError(err: any): boolean {
  const code = String(err?.code || '').toUpperCase();
  const msg = String(err?.message || '').toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('repositorio_notas') && (msg.includes('does not exist') || msg.includes('could not find the table'))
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

async function reconcileNotasCompetenciaOnce(): Promise<void> {
  if (reconcileCompetenciaPromise) {
    return reconcileCompetenciaPromise;
  }

  reconcileCompetenciaPromise = (async () => {
    try {
      const [notasRes, xmlRes] = await Promise.all([
        supabase.from(TABLE_NOTAS).select('id, mes_emissao'),
        supabase.from(TABLE_XML).select('nota_id, comp:dados_fiscais->>competencia'),
      ]);

      if (notasRes.error || xmlRes.error || !notasRes.data || !xmlRes.data) {
        return;
      }

      const currentMonthById = new Map<string, string>();
      for (const row of notasRes.data as Array<{ id: string; mes_emissao: string }>) {
        if (row?.id && row?.mes_emissao) {
          currentMonthById.set(String(row.id), String(row.mes_emissao));
        }
      }

      const updates: Array<{ id: string; targetMonth: string }> = [];
      for (const row of xmlRes.data as Array<{ nota_id: string; comp: string | null }>) {
        const comp = typeof row?.comp === 'string' ? row.comp.trim() : '';
        if (!/^\d{4}-\d{2}$/.test(comp)) continue;
        const currentMonth = currentMonthById.get(String(row.nota_id));
        if (currentMonth && currentMonth !== comp) {
          updates.push({ id: String(row.nota_id), targetMonth: comp });
        }
      }

      if (updates.length === 0) return;

      // Agrupa atualizações por mês de destino para minimizar chamadas ao Supabase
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

export async function fetchRepositorioNotas(
  params: FetchRepositorioNotasParams
): Promise<{
  items: RepositorioNotaResumo[];
  missingTable?: boolean;
  error?: string;
}> {
  try {
    await reconcileNotasCompetenciaOnce();

    let query = supabase
      .from(TABLE_NOTAS)
      .select(LIGHTWEIGHT_SELECT_COLUMNS)
      .eq('mes_emissao', params.mesEmissao)
      .order('data_emissao', { ascending: false })
      .order('numero_nota', { ascending: false });

    if (params.scope === 'nao_vinculadas') {
      query = query.is('id_condominio', null);
    } else if (
      params.scope === 'condominio' &&
      params.condominioId &&
      params.condominioId !== '-1'
    ) {
      query = query.eq('id_condominio', String(params.condominioId));
    }

    const { data, error } = await query;
    if (error) {
      if (isMissingRepositorioTableError(error)) {
        return { items: [], missingTable: true };
      }
      return { items: [], error: error.message || 'Erro ao carregar notas do repositório.' };
    }

    const items = ((data || []) as unknown as RepositorioNotaResumo[]).map((row) => ({
      ...row,
      valor_servicos: Number(row.valor_servicos || 0),
      valor_retencoes: Number(row.valor_retencoes || 0),
      valor_liquido: Number(row.valor_liquido || 0),
    }));

    return { items };
  } catch (err: any) {
    if (isMissingRepositorioTableError(err)) {
      return { items: [], missingTable: true };
    }
    return { items: [], error: err?.message || 'Erro inesperado ao consultar o repositório.' };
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
    // layout oficial (ex.: DANFSe v2.0 + bloco IBS/CBS) funcionem imediatamente
    // inclusive para notas já arquivadas anteriormente no banco.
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

    cachePayload(notaId, payload);
    return { payload };
  } catch (err: any) {
    return { error: err?.message || 'Erro ao carregar dados completos da nota.' };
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
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Falha ao descomprimir o arquivo XML.' };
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
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Erro ao vincular condomínio.' };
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
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Erro ao excluir nota.' };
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
      const parsedList = parseXmlFileToCandidates(file.name, text);
      totalNotesFound += parsedList.length;

      for (const cand of parsedList) {
        if (uniqueInBatch.has(cand.chaveDeduplicacao)) {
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
    } catch (err: any) {
      items.push({
        fileName: file.name,
        status: 'error',
        reason: err?.message || 'Não foi possível ler este arquivo XML.',
      });
    }
  }

  // Etapa 2: Verificação em lote contra o banco de dados para detectar duplicidades já existentes
  const allCandidates = Array.from(uniqueInBatch.values());
  const existingKeys = new Set<string>();
  const CHECK_CHUNK = 100;

  for (let i = 0; i < allCandidates.length; i += CHECK_CHUNK) {
    const slice = allCandidates.slice(i, i + CHECK_CHUNK);
    onProgress?.({
      phase: 'checking',
      done: Math.min(i + CHECK_CHUNK, allCandidates.length),
      total: allCandidates.length,
    });
    const keys = slice.map((c) => c.chaveDeduplicacao);
    const { data, error } = await supabase
      .from(TABLE_NOTAS)
      .select('chave_deduplicacao')
      .in('chave_deduplicacao', keys);

    if (error) {
      if (isMissingRepositorioTableError(error)) {
        throw new Error(
          'Tabelas do Repositório de Notas ainda não foram criadas no Supabase. Execute o script SQL de configuração.'
        );
      }
      throw new Error(error.message || 'Erro ao verificar duplicidades no banco.');
    }

    for (const row of data || []) {
      if (row?.chave_deduplicacao) {
        existingKeys.add(String(row.chave_deduplicacao));
      }
    }
  }

  const toInsert: PreparedCandidate[] = [];
  for (const cand of allCandidates) {
    if (existingKeys.has(cand.chaveDeduplicacao)) {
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
        reason: 'Nota já cadastrada anteriormente no repositório.',
      });
    } else {
      toInsert.push(cand);
    }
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

    const metadataRows = compressedList.map(({ cand, compressed }) => ({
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

    const { data: insertedRows, error: insertErr } = await supabase
      .from(TABLE_NOTAS)
      .upsert(metadataRows, { onConflict: 'chave_deduplicacao', ignoreDuplicates: true })
      .select('id, chave_deduplicacao');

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

  const importedCount = items.filter((i) => i.status === 'imported').length;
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
    duplicateCount,
    unlinkedCount,
    errorCount,
    byCondominio,
    items,
  };
}
