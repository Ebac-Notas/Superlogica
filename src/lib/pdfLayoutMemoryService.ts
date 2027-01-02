import {
  DEFAULT_SUPABASE_ANON_KEY,
  getEdgeFunctionUrl,
  supabase,
} from './supabase';
import {
  buildCompactPositionalSample,
  LayoutRuleSpec,
  PdfLayoutRuleRecord,
  PositionalDocumentMap,
  synthesizeRuleFromOperatorConfirmation,
} from './pdfDeterministicExtractor';
import type { PdfExtractionPayload, PdfLaunchDraft } from './pdfInvoiceService';

/**
 * Observação futura (não implementada nesta fase):
 * Permitir arrastar uma pasta de PDFs antigos apenas para alimentar a biblioteca
 * de layouts sem lançar despesas na Superlógica (e verificar eventualmente se anexos
 * históricos da Superlógica expõem URL direta de download).
 */

export interface PdfPositionalSamplePayload {
  headerKeywords?: string[];
  [key: string]: unknown;
}

export interface PdfOperatorGroundTruth {
  numeroDocumento?: string;
  dataEmissao?: string;
  vencimento?: string;
  valorBruto?: string;
  fornecedorCpfCnpj?: string;
  fornecedorNome?: string;
  retencoes?: Array<{
    imposto: string;
    valor: string;
    aliquota: string;
    reter: boolean;
  }>;
  [key: string]: unknown;
}

export interface PdfLearningQueueRecord {
  id: string;
  layout_fingerprint: string;
  layout_hint: string;
  document_type: 'nota_fiscal' | 'boleto' | 'nf_com_boleto' | 'outro';
  sample_file_name: string;
  emissor_cnpj_sample: string | null;
  positional_sample: PdfPositionalSamplePayload | null;
  operator_ground_truth: PdfOperatorGroundTruth | null;
  status: 'pendente' | 'processando' | 'aprendido' | 'erro';
  attempts: number;
  max_attempts: number;
  next_retry_at: string;
  last_error: string | null;
  learned_rule_id: string | null;
  created_at: string;
  updated_at: string;
}

function getUnknownErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    return String((err as { message?: unknown }).message || '');
  }
  return '';
}

export interface CloudInstructorRunResult {
  success: boolean;
  processed: number;
  learned: number;
  retrying: number;
  modelUsed?: string;
  source?: 'supabase_edge' | 'local_server';
  error?: string;
}

let inMemoryRules: PdfLayoutRuleRecord[] = [];
let rulesLoadedOnce = false;

export function getLoadedLayoutRules(): PdfLayoutRuleRecord[] {
  return inMemoryRules;
}

export async function fetchActiveLayoutRules(force = false): Promise<PdfLayoutRuleRecord[]> {
  if (rulesLoadedOnce && !force && inMemoryRules.length > 0) {
    return inMemoryRules;
  }
  const { data, error } = await supabase
    .from('pdf_layout_rules')
    .select('*')
    .order('usage_count', { ascending: false })
    .order('updated_at', { ascending: false })
    .limit(500);

  if (error) {
    console.warn('[PdfLayoutMemory] Erro ao consultar pdf_layout_rules:', error.message);
    return inMemoryRules;
  }

  inMemoryRules = (data || []) as PdfLayoutRuleRecord[];
  rulesLoadedOnce = true;
  return inMemoryRules;
}

export async function fetchLearningQueue(): Promise<PdfLearningQueueRecord[]> {
  const { data, error } = await supabase
    .from('pdf_layout_learning_queue')
    .select('*')
    .order('updated_at', { ascending: false })
    .limit(100);

  if (error) {
    console.warn('[PdfLayoutMemory] Erro ao consultar pdf_layout_learning_queue:', error.message);
    return [];
  }

  return (data || []) as PdfLearningQueueRecord[];
}

/**
 * Seleciona a melhor regra ativa para o documento:
 * 1) Match exato por `layout_fingerprint` (garante que dois layouts diferentes do mesmo banco
 *    coexistam com fingerprints distintos sem nunca sobrescrever um ao outro).
 * 2) Match estrutural de alta similaridade (>= 0.85 Jaccard) dentro do mesmo tipo e mesmo banco.
 */
export function findMatchingLayoutRule(
  docMap: PositionalDocumentMap,
  rules: PdfLayoutRuleRecord[] = inMemoryRules
): PdfLayoutRuleRecord | null {
  const activeRules = (rules || []).filter((r) => r && r.is_active);
  if (activeRules.length === 0) return null;

  // 1. Match exato pela assinatura estrutural do layout (independente de fornecedor)
  const exact = activeRules.find(
    (r) => r.layout_fingerprint === docMap.layoutFingerprint
  );
  if (exact) return exact;

  // 2. Match estrutural conservador (somente se keywords estruturais forem quase idênticas)
  const docKeys = new Set(docMap.headerKeywords || []);
  if (docKeys.size < 3) return null;

  const docBankTag = docMap.bankCode ? `bank_${docMap.bankCode}` : '';
  let bestRule: PdfLayoutRuleRecord | null = null;
  let bestScore = 0;

  for (const rule of activeRules) {
    if (rule.document_type !== docMap.detectedType) continue;
    const ruleKeys = new Set(rule.header_keywords || []);
    if (ruleKeys.size < 3) continue;

    // Nunca cruza bancos diferentes em boletos
    if (docBankTag && !ruleKeys.has(docBankTag)) continue;

    let intersection = 0;
    docKeys.forEach((k) => {
      if (ruleKeys.has(k)) intersection++;
    });
    const union = new Set([...docKeys, ...ruleKeys]).size;
    const jaccard = union > 0 ? intersection / union : 0;

    if (jaccard >= 0.85 && jaccard > bestScore) {
      bestScore = jaccard;
      bestRule = rule;
    }
  }

  return bestRule;
}

/**
 * Registra uso de uma regra já existente no Supabase (sem bloquear o fluxo).
 */
export async function recordRuleUsageStats(
  rule: PdfLayoutRuleRecord,
  confidence: number
): Promise<void> {
  try {
    const nextUsage = (Number(rule.usage_count) || 0) + 1;
    const nextSuccess = (Number(rule.success_count) || 0) + (confidence >= 0.8 ? 1 : 0);
    const prevAvg = Number(rule.avg_confidence) || 0;
    const nextAvg =
      Math.round((((prevAvg * (nextUsage - 1) + confidence * 100) / nextUsage) + Number.EPSILON) * 100) /
      100;

    await supabase
      .from('pdf_layout_rules')
      .update({
        usage_count: nextUsage,
        success_count: nextSuccess,
        avg_confidence: nextAvg,
      })
      .eq('id', rule.id);
  } catch {
    // Telemetria silenciosa — nunca interrompe lançamento
  }
}

/**
 * Enfileira AUTOMATICAMENTE um layout inédito ou de baixa confiança na nuvem (Supabase)
 * enviando apenas um pacote JSON leve com as linhas posicionais (sem trafegar o PDF inteiro).
 */
export async function autoEnqueueLayoutForLearning(params: {
  docMap: PositionalDocumentMap;
  extraction: PdfExtractionPayload;
  matchedRule: PdfLayoutRuleRecord | null;
}): Promise<{ queued: boolean; reason?: string }> {
  const { docMap, extraction, matchedRule } = params;

  if (!docMap.layoutFingerprint || docMap.lines.length < 3) {
    return { queued: false, reason: 'Documento sem linhas suficientes para aprendizado.' };
  }

  // Se já existe regra ativa aprendida pela IA com boa confiança nesta leitura, não precisa re-enfileirar
  if (matchedRule && matchedRule.origin !== 'operador' && extraction.confianca >= 0.85) {
    return { queued: false, reason: 'Layout já aprendido.' };
  }

  try {
    const { data: existing } = await supabase
      .from('pdf_layout_learning_queue')
      .select('id, status')
      .eq('layout_fingerprint', docMap.layoutFingerprint)
      .maybeSingle();

    if (existing && (existing.status === 'pendente' || existing.status === 'processando' || existing.status === 'aprendido')) {
      return { queued: false, reason: `Já registrado na fila (${existing.status}).` };
    }

    const { data: userData } = await supabase.auth.getUser();
    const userId = userData?.user?.id || null;

    const payload = {
      layout_fingerprint: docMap.layoutFingerprint,
      layout_hint: docMap.layoutName,
      document_type: docMap.detectedType,
      sample_file_name: docMap.fileName.slice(0, 180),
      emissor_cnpj_sample: extraction.emissor?.cpfCnpj || null,
      positional_sample: buildCompactPositionalSample(docMap),
      status: 'pendente' as const,
      attempts: 0,
      max_attempts: 8,
      next_retry_at: new Date().toISOString(),
      last_error: null,
      created_by: userId,
    };

    const { error } = await supabase
      .from('pdf_layout_learning_queue')
      .upsert(payload, { onConflict: 'layout_fingerprint' });

    if (error) {
      console.warn('[PdfLayoutMemory] Erro ao enfileirar layout:', error.message);
      return { queued: false, reason: error.message };
    }

    return { queued: true };
  } catch (err: unknown) {
    const msg = getUnknownErrorMessage(err);
    console.warn('[PdfLayoutMemory] Exceção ao enfileirar layout:', msg);
    return { queued: false, reason: msg || undefined };
  }
}

/**
 * Aprendizado incremental automático quando o operador confirma o lançamento na Superlógica.
 * Grava/atualiza a regra diretamente em `pdf_layout_rules` (keyed por layout_fingerprint)
 * e anexa os valores confirmados como gabarito em eventual item pendente na fila da IA.
 */
export async function saveOperatorLearnedRule(params: {
  docMap: PositionalDocumentMap;
  draft: PdfLaunchDraft;
  existingRule: PdfLayoutRuleRecord | null;
  impostosList?: import('../types').ImpostoItem[];
}): Promise<{ saved: boolean; ruleName?: string; version?: number; fieldCount?: number }> {
  const { docMap, draft, existingRule, impostosList } = params;
  if (!docMap.layoutFingerprint || docMap.lines.length < 3) {
    return { saved: false };
  }

  try {
    const synthesizedSpec: LayoutRuleSpec = synthesizeRuleFromOperatorConfirmation({
      docMap,
      draft,
      existingSpec: existingRule?.rule_spec,
      impostosList,
    });

    const learnedFieldCount = Object.keys(synthesizedSpec.fields || {}).length;
    const { data: userData } = await supabase.auth.getUser();
    const userId = userData?.user?.id || null;

    // 1. Anexa gabarito confirmado em eventual item pendente na fila da IA Instrutora
    const groundTruth = {
      numeroDocumento: draft.numeroDocumento.trim(),
      dataEmissao: draft.dataEmissao,
      vencimento: draft.vencimento || draft.parcelas?.[0]?.vencimento || '',
      valorBruto: draft.valorBruto,
      fornecedorCpfCnpj: draft.fornecedorCpfCnpj,
      fornecedorNome: draft.fornecedorNome,
      retencoes: draft.retencoes.map((r) => ({
        imposto: r.imposto,
        valor: r.valor,
        aliquota: r.aliquota,
        reter: r.reter,
      })),
    };

    await supabase
      .from('pdf_layout_learning_queue')
      .update({ operator_ground_truth: groundTruth })
      .eq('layout_fingerprint', docMap.layoutFingerprint)
      .in('status', ['pendente', 'erro']);

    if (learnedFieldCount === 0) {
      return { saved: false };
    }

    // 2. Faz upsert pela assinatura estrutural (`layout_fingerprint`) — sem apagar outros layouts do mesmo banco
    const nextOrigin: PdfLayoutRuleRecord['origin'] =
      existingRule?.origin === 'ia_instrutora' ? 'hibrido' : 'operador';

    const upsertRow = {
      layout_fingerprint: docMap.layoutFingerprint,
      layout_name: existingRule?.layout_name || docMap.layoutName,
      document_type: docMap.detectedType,
      scope_type: 'global' as const,
      emissor_cnpj_optional: null,
      header_keywords: docMap.headerKeywords,
      rule_spec: synthesizedSpec,
      origin: nextOrigin,
      version: (existingRule?.version || 0) + 1,
      usage_count: (existingRule?.usage_count || 0) + 1,
      success_count: (existingRule?.success_count || 0) + 1,
      avg_confidence: Math.max(88, Number(existingRule?.avg_confidence || 0)),
      is_active: true,
      updated_by: userId,
      ...(existingRule ? {} : { created_by: userId }),
    };

    const { data, error } = await supabase
      .from('pdf_layout_rules')
      .upsert(upsertRow, { onConflict: 'layout_fingerprint' })
      .select('*')
      .single();

    if (error) {
      console.warn('[PdfLayoutMemory] Erro ao salvar regra do operador:', error.message);
      return { saved: false };
    }

    if (data) {
      const savedRule = data as PdfLayoutRuleRecord;
      inMemoryRules = [
        savedRule,
        ...inMemoryRules.filter((r) => r.id !== savedRule.id && r.layout_fingerprint !== savedRule.layout_fingerprint),
      ];
      return {
        saved: true,
        ruleName: savedRule.layout_name,
        version: savedRule.version,
        fieldCount: learnedFieldCount,
      };
    }

    return { saved: false };
  } catch (err: unknown) {
    console.warn('[PdfLayoutMemory] Exceção ao salvar regra do operador:', getUnknownErrorMessage(err));
    return { saved: false };
  }
}

export async function toggleLayoutRuleActive(
  ruleId: string,
  isActive: boolean
): Promise<boolean> {
  const { error } = await supabase
    .from('pdf_layout_rules')
    .update({ is_active: isActive })
    .eq('id', ruleId);
  if (error) return false;
  inMemoryRules = inMemoryRules.map((r) =>
    r.id === ruleId ? { ...r, is_active: isActive } : r
  );
  return true;
}

export async function deleteLayoutRule(ruleId: string): Promise<boolean> {
  const { error } = await supabase
    .from('pdf_layout_rules')
    .delete()
    .eq('id', ruleId);
  if (error) return false;
  inMemoryRules = inMemoryRules.filter((r) => r.id !== ruleId);
  return true;
}

export async function deleteLearningQueueItem(queueId: string): Promise<boolean> {
  const { error } = await supabase
    .from('pdf_layout_learning_queue')
    .delete()
    .eq('id', queueId);
  return !error;
}

/**
 * Aciona a IA Instrutora na nuvem (Supabase Edge Function `ensinar_layout_pdf`,
 * usando Gemini Flash como padrão e Gemini Hydrogen como fallback).
 * Se a Edge Function ainda não tiver a ação publicada, tenta fallback via servidor local (`/api/nf/teach-layout`).
 */
export async function triggerCloudAiInstructorBatch(
  sessionToken: string,
  options?: { queueId?: string; maxItems?: number }
): Promise<CloudInstructorRunResult> {
  if (!sessionToken) {
    return {
      success: false,
      processed: 0,
      learned: 0,
      retrying: 0,
      error: 'Sessão expirada.',
    };
  }

  const edgeUrl = getEdgeFunctionUrl();
  let shouldFallbackLocal = false;
  let edgeError = '';

  if (edgeUrl) {
    try {
      const res = await fetch(edgeUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionToken}`,
          apikey: DEFAULT_SUPABASE_ANON_KEY,
        },
        body: JSON.stringify({
          acao: 'ensinar_layout_pdf',
          queueId: options?.queueId || undefined,
          maxItems: options?.maxItems ?? 3,
        }),
      });

      const payload = await res.json().catch(() => null);
      if (res.ok && payload?.success) {
        await fetchActiveLayoutRules(true);
        return {
          success: true,
          processed: Number(payload.processed || 0),
          learned: Number(payload.learned || 0),
          retrying: Number(payload.retrying || 0),
          modelUsed: payload.modelUsed,
          source: 'supabase_edge',
        };
      }

      const errCode = String(payload?.code || '');
      const errMsg = String(payload?.error || payload?.msg || '');
      edgeError = errMsg || `HTTP ${res.status}`;

      if (
        res.status === 404 ||
        errCode === 'INVALID_ACTION' ||
        errCode === 'GEMINI_KEY_NOT_CONFIGURED_IN_SUPABASE' ||
        /ensinar_layout_pdf|não permitida|não reconhecida|invalid action/i.test(errMsg)
      ) {
        shouldFallbackLocal = true;
      } else {
        return {
          success: false,
          processed: Number(payload?.processed || 0),
          learned: Number(payload?.learned || 0),
          retrying: Number(payload?.retrying || 0),
          source: 'supabase_edge',
          error: edgeError,
        };
      }
    } catch (err: unknown) {
      edgeError = getUnknownErrorMessage(err) || 'Erro de rede na Edge Function.';
      shouldFallbackLocal = true;
    }
  } else {
    shouldFallbackLocal = true;
  }

  if (!shouldFallbackLocal) {
    return {
      success: false,
      processed: 0,
      learned: 0,
      retrying: 0,
      error: edgeError,
    };
  }

  // Fallback local (preview/desenvolvimento antes do deploy da Edge Function)
  try {
    const queueItems = await fetchLearningQueue();
    const nowMs = Date.now();
    const due = queueItems
      .filter((q) => {
        if (options?.queueId) return q.id === options.queueId;
        if (q.status !== 'pendente' && q.status !== 'erro') return false;
        if (q.attempts >= q.max_attempts) return false;
        return new Date(q.next_retry_at).getTime() <= nowMs;
      })
      .slice(0, options?.maxItems ?? 3);

    if (due.length === 0) {
      return {
        success: true,
        processed: 0,
        learned: 0,
        retrying: 0,
        source: 'local_server',
      };
    }

    let learned = 0;
    let retrying = 0;
    let lastModel = '';

    for (const item of due) {
      const res = await fetch('/api/nf/teach-layout', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({
          layoutFingerprint: item.layout_fingerprint,
          layoutHint: item.layout_hint,
          documentType: item.document_type,
          positionalSample: item.positional_sample,
          operatorGroundTruth: item.operator_ground_truth,
        }),
      });

      const payload = await res.json().catch(() => null);

      if (res.ok && payload?.success && payload?.ruleSpec) {
        lastModel = payload.model || lastModel;
        const { data: userData } = await supabase.auth.getUser();
        const userId = userData?.user?.id || null;

        const { data: savedRule } = await supabase
          .from('pdf_layout_rules')
          .upsert(
            {
              layout_fingerprint: item.layout_fingerprint,
              layout_name: payload.layoutName || item.layout_hint || 'Layout Aprendido',
              document_type: item.document_type,
              scope_type: 'global',
              emissor_cnpj_optional: null,
              header_keywords: item.positional_sample?.headerKeywords || [],
              rule_spec: payload.ruleSpec,
              origin: item.operator_ground_truth ? 'hibrido' : 'ia_instrutora',
              is_active: true,
              updated_by: userId,
            },
            { onConflict: 'layout_fingerprint' }
          )
          .select('id')
          .single();

        await supabase
          .from('pdf_layout_learning_queue')
          .update({
            status: 'aprendido',
            attempts: item.attempts + 1,
            last_error: null,
            learned_rule_id: savedRule?.id || null,
          })
          .eq('id', item.id);
        learned++;
      } else {
        const nextAttempt = item.attempts + 1;
        const backoffMinutes = [5, 15, 45, 120, 360, 720][Math.min(nextAttempt - 1, 5)];
        const nextRetryIso = new Date(Date.now() + backoffMinutes * 60_000).toISOString();
        await supabase
          .from('pdf_layout_learning_queue')
          .update({
            status: nextAttempt >= item.max_attempts ? 'erro' : 'pendente',
            attempts: nextAttempt,
            next_retry_at: nextRetryIso,
            last_error: String(payload?.error || `HTTP ${res.status}`).slice(0, 300),
          })
          .eq('id', item.id);
        retrying++;
      }
    }

    await fetchActiveLayoutRules(true);
    return {
      success: true,
      processed: due.length,
      learned,
      retrying,
      modelUsed: lastModel || undefined,
      source: 'local_server',
    };
  } catch (err: unknown) {
    return {
      success: false,
      processed: 0,
      learned: 0,
      retrying: 0,
      error: getUnknownErrorMessage(err) || edgeError || 'Não foi possível processar a fila de aprendizado.',
    };
  }
}
