import React, { useMemo, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  AlertCircle,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  FieldRuleSelector,
  LayoutRuleSpec,
  PdfLayoutRuleRecord,
} from '../lib/pdfDeterministicExtractor';
import type {
  CloudInstructorRunResult,
  PdfLearningQueueRecord,
} from '../lib/pdfLayoutMemoryService';

interface PdfLayoutLearningDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  rules: PdfLayoutRuleRecord[];
  learningQueue: PdfLearningQueueRecord[];
  loading: boolean;
  processingQueue: boolean;
  openLocalItemsCount: number;
  lastRunFeedback: { type: 'success' | 'info' | 'error'; message: string } | null;
  onRefresh: () => void;
  onRunInstructorNow: (queueId?: string) => Promise<CloudInstructorRunResult | void>;
  onToggleRuleActive: (ruleId: string, nextActive: boolean) => Promise<void>;
  onDeleteRule: (ruleId: string) => Promise<void>;
  onDeleteQueueItem: (queueId: string) => Promise<void>;
  onReapplyRulesToBatch: () => void;
}

type DrawerTab = 'queue' | 'rules';

function formatDocTypeLabel(type: string): string {
  switch (type) {
    case 'nota_fiscal':
      return 'Nota Fiscal';
    case 'boleto':
      return 'Boleto';
    case 'nf_com_boleto':
      return 'NF + Boleto';
    default:
      return 'Outro';
  }
}

function formatOriginLabel(origin: PdfLayoutRuleRecord['origin']): string {
  switch (origin) {
    case 'ia_instrutora':
      return 'IA Instrutora';
    case 'hibrido':
      return 'Híbrido (IA + Operador)';
    default:
      return 'Operador';
  }
}

function formatDateTimeShort(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

type RuleFieldKey = keyof NonNullable<LayoutRuleSpec['fields']>;

const RULE_FIELD_LABELS: Record<RuleFieldKey, string> = {
  numeroDocumento: 'Nº Documento',
  dataEmissao: 'Emissão',
  dataVencimentoNota: 'Vencimento',
  valorBruto: 'Valor Bruto',
  valorLiquido: 'Valor Líquido',
  tomadorCnpj: 'CNPJ Tomador',
  emissorCnpj: 'CNPJ Emissor',
  emissorNome: 'Nome Emissor',
  issValor: 'Retenção ISS',
  pccValor: 'Retenção PCC',
  inssValor: 'Retenção INSS',
  irValor: 'Retenção IR',
};

function formatRuleDirection(direction?: FieldRuleSelector['direction']): string {
  if (direction === 'below') return 'abaixo do rótulo';
  if (direction === 'same_line') return 'mesma linha';
  if (direction === 'right') return 'à direita';
  return 'automático';
}

export const PdfLayoutLearningDrawer: React.FC<PdfLayoutLearningDrawerProps> = ({
  isOpen,
  onClose,
  rules,
  learningQueue,
  loading,
  processingQueue,
  openLocalItemsCount,
  lastRunFeedback,
  onRefresh,
  onRunInstructorNow,
  onToggleRuleActive,
  onDeleteRule,
  onDeleteQueueItem,
  onReapplyRulesToBatch,
}) => {
  const [activeTab, setActiveTab] = useState<DrawerTab>('queue');
  const [ruleSearch, setRuleSearch] = useState<string>('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expandedRuleId, setExpandedRuleId] = useState<string | null>(null);

  const pendingQueueCount = useMemo(
    () => learningQueue.filter((q) => q.status === 'pendente' || q.status === 'processando').length,
    [learningQueue]
  );

  const filteredRules = useMemo(() => {
    const q = ruleSearch.trim().toLowerCase();
    if (!q) return rules;
    return rules.filter(
      (r) =>
        r.layout_name.toLowerCase().includes(q) ||
        r.layout_fingerprint.toLowerCase().includes(q) ||
        formatDocTypeLabel(r.document_type).toLowerCase().includes(q)
    );
  }, [rules, ruleSearch]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-900/35"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl h-full bg-white border-l border-slate-200 flex flex-col shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Cabeçalho */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <BookOpen className="w-4 h-4 text-[#2563EB] shrink-0" />
              <h2 className="text-sm font-semibold text-slate-900">
                Layouts & Aprendizado
              </h2>
            </div>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              Regras compartilhadas no Supabase (independentes de fornecedor) e fila automática da IA Instrutora.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer transition-colors"
            title="Fechar painel"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Barra de Abas e Ações */}
        <div className="px-5 py-3 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex bg-slate-200/70 p-0.5 rounded-lg text-xs">
            <button
              type="button"
              onClick={() => setActiveTab('queue')}
              className={`px-3 py-1.5 rounded-md transition-colors cursor-pointer ${
                activeTab === 'queue'
                  ? 'bg-white text-slate-900 font-semibold shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Fila na Nuvem ({learningQueue.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('rules')}
              className={`px-3 py-1.5 rounded-md transition-colors cursor-pointer ${
                activeTab === 'rules'
                  ? 'bg-white text-slate-900 font-semibold shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Layouts Aprendidos ({rules.length})
            </button>
          </div>

          <div className="flex items-center gap-2">
            {openLocalItemsCount > 0 && (
              <button
                type="button"
                onClick={onReapplyRulesToBatch}
                className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                title="Reaplica instantaneamente as regras ativas do Supabase sobre os PDFs abertos na fila atual"
              >
                <RefreshCw className="w-3.5 h-3.5 text-[#2563EB]" />
                <span>Reaplicar ao lote ({openLocalItemsCount})</span>
              </button>
            )}
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              className="p-1.5 text-slate-600 hover:text-slate-900 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg cursor-pointer disabled:opacity-50"
              title="Atualizar dados do Supabase"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Feedback da última execução */}
        {lastRunFeedback && (
          <div
            className={`mx-5 mt-3 px-3 py-2 rounded-lg border text-xs flex items-center gap-2 ${
              lastRunFeedback.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : lastRunFeedback.type === 'error'
                  ? 'bg-rose-50 border-rose-200 text-rose-900'
                  : 'bg-slate-50 border-slate-200 text-slate-700'
            }`}
          >
            {lastRunFeedback.type === 'success' ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            ) : lastRunFeedback.type === 'error' ? (
              <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
            ) : (
              <Clock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            )}
            <span>{lastRunFeedback.message}</span>
          </div>
        )}

        {/* Conteúdo da Aba */}
        <div className="flex-1 overflow-y-auto p-5">
          {activeTab === 'queue' ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200">
                <div className="text-xs text-slate-600">
                  {pendingQueueCount > 0 ? (
                    <span>
                      <strong className="text-slate-900 font-semibold tabular-nums">
                        {pendingQueueCount}
                      </strong>{' '}
                      {pendingQueueCount === 1
                        ? 'layout aguardando aprendizado na nuvem.'
                        : 'layouts aguardando aprendizado na nuvem.'}
                    </span>
                  ) : (
                    <span>Nenhum layout pendente na fila no momento.</span>
                  )}
                </div>

                <button
                  type="button"
                  disabled={processingQueue || learningQueue.length === 0}
                  onClick={() => void onRunInstructorNow()}
                  className="px-3 py-1.5 text-xs font-semibold text-white bg-[#2563EB] hover:bg-blue-700 rounded-lg inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45 transition-colors"
                >
                  {processingQueue ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  <span>Processar fila agora</span>
                </button>
              </div>

              {learningQueue.length === 0 ? (
                <div className="py-12 text-center space-y-1.5">
                  <p className="text-xs font-medium text-slate-700">
                    A fila de aprendizado está vazia
                  </p>
                  <p className="text-[11px] text-slate-500 max-w-sm mx-auto">
                    Sempre que um PDF inédito ou com confiança abaixo de 85% for lido, sua assinatura estrutural entra automaticamente aqui para aprendizado sem bloquear seu lançamento.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg overflow-hidden bg-white">
                  {learningQueue.map((item) => {
                    const isRowBusy = busyId === item.id;
                    const canRetry = item.status === 'pendente' || item.status === 'erro';

                    return (
                      <div key={item.id} className="p-3.5 hover:bg-slate-50/70 transition-colors">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-xs font-semibold text-slate-900">
                                {item.layout_hint || 'Layout inédito'}
                              </span>
                              <span className="text-[11px] font-mono text-slate-400">
                                #{item.layout_fingerprint.slice(0, 8)}
                              </span>
                            </div>

                            <div className="flex items-center gap-1.5 text-[11px] text-slate-500 flex-wrap">
                              <span>{formatDocTypeLabel(item.document_type)}</span>
                              <span aria-hidden="true">·</span>
                              <span className="truncate max-w-[260px]" title={item.sample_file_name}>
                                {item.sample_file_name}
                              </span>
                              {item.operator_ground_truth && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="text-emerald-700 font-medium">
                                    Gabarito confirmado
                                  </span>
                                </>
                              )}
                            </div>

                            <div className="flex items-center gap-2 text-[11px] flex-wrap pt-0.5">
                              {item.status === 'aprendido' && (
                                <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                                  <CheckCircle2 className="w-3 h-3" />
                                  Aprendido
                                </span>
                              )}
                              {item.status === 'pendente' && (
                                <span className="inline-flex items-center gap-1 text-amber-700 font-medium">
                                  <Clock className="w-3 h-3" />
                                  Aguardando
                                </span>
                              )}
                              {item.status === 'processando' && (
                                <span className="inline-flex items-center gap-1 text-blue-700 font-medium">
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                  Processando
                                </span>
                              )}
                              {item.status === 'erro' && (
                                <span className="inline-flex items-center gap-1 text-rose-700 font-medium">
                                  <AlertCircle className="w-3 h-3" />
                                  Limite atingido
                                </span>
                              )}

                              <span className="text-slate-300">·</span>
                              <span className="font-mono tabular-nums text-slate-500">
                                Tentativas {item.attempts}/{item.max_attempts}
                              </span>

                              {item.status === 'pendente' && item.next_retry_at && (
                                <>
                                  <span className="text-slate-300">·</span>
                                  <span className="text-slate-500 tabular-nums">
                                    Próx. tentativa: {formatDateTimeShort(item.next_retry_at)}
                                  </span>
                                </>
                              )}
                            </div>

                            {item.last_error && item.status !== 'aprendido' && (
                              <p className="text-[11px] text-rose-700 truncate pt-0.5" title={item.last_error}>
                                Último retorno: {item.last_error}
                              </p>
                            )}
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            {canRetry && (
                              <button
                                type="button"
                                disabled={processingQueue || isRowBusy}
                                onClick={async () => {
                                  setBusyId(item.id);
                                  try {
                                    await onRunInstructorNow(item.id);
                                  } finally {
                                    setBusyId(null);
                                  }
                                }}
                                className="p-1.5 text-slate-500 hover:text-[#2563EB] hover:bg-blue-50 rounded-md cursor-pointer disabled:opacity-40"
                                title="Ensinar este layout agora"
                              >
                                {isRowBusy ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Play className="w-3.5 h-3.5" />
                                )}
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={isRowBusy}
                              onClick={async () => {
                                setBusyId(item.id);
                                try {
                                  await onDeleteQueueItem(item.id);
                                } finally {
                                  setBusyId(null);
                                }
                              }}
                              className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md cursor-pointer disabled:opacity-40"
                              title="Remover da fila"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={ruleSearch}
                  onChange={(e) => setRuleSearch(e.target.value)}
                  placeholder="Filtrar por nome do layout, tipo ou assinatura..."
                  className="w-full pl-8 pr-3 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              {filteredRules.length === 0 ? (
                <div className="py-12 text-center space-y-1.5">
                  <p className="text-xs font-medium text-slate-700">
                    {rules.length === 0
                      ? 'Nenhum layout aprendido ainda'
                      : 'Nenhum layout encontrado com esse filtro'}
                  </p>
                  <p className="text-[11px] text-slate-500 max-w-sm mx-auto">
                    Ao confirmar lançamentos ou processar a fila da IA Instrutora, as regras estruturais passam a aparecer aqui para toda a equipe.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg overflow-hidden bg-white">
                  {filteredRules.map((rule) => {
                    const isRowBusy = busyId === rule.id;
                    const mappedEntries = Object.entries(rule.rule_spec?.fields || {}) as Array<
                      [RuleFieldKey, FieldRuleSelector]
                    >;
                    const mappedFieldsCount = mappedEntries.length;
                    const isExpanded = expandedRuleId === rule.id;
                    return (
                      <div
                        key={rule.id}
                        className={`p-3.5 transition-colors ${
                          rule.is_active ? 'hover:bg-slate-50/70' : 'bg-slate-50/80 opacity-75'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-xs font-semibold text-slate-900">
                                {rule.layout_name}
                              </span>
                              <span className="text-[11px] font-mono text-slate-500">
                                v{rule.version || 1}
                              </span>
                              <span className="text-[11px] font-mono text-slate-400">
                                #{rule.layout_fingerprint.slice(0, 8)}
                              </span>
                            </div>

                            <div className="flex items-center gap-1.5 text-[11px] text-slate-500 flex-wrap">
                              <span>{formatDocTypeLabel(rule.document_type)}</span>
                              <span aria-hidden="true">·</span>
                              <span>{formatOriginLabel(rule.origin)}</span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">
                                {mappedFieldsCount} {mappedFieldsCount === 1 ? 'campo' : 'campos'}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">
                                {rule.usage_count || 0} {rule.usage_count === 1 ? 'uso' : 'usos'}
                              </span>
                              {Number(rule.avg_confidence) > 0 && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="font-mono tabular-nums text-slate-700">
                                    {Math.round(Number(rule.avg_confidence))}% média
                                  </span>
                                </>
                              )}
                              {rule.updated_at && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="tabular-nums">
                                    Atualizado {formatDateTimeShort(rule.updated_at)}
                                  </span>
                                </>
                              )}
                            </div>

                            {mappedFieldsCount > 0 && (
                              <div className="pt-0.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedRuleId((curr) => (curr === rule.id ? null : rule.id))
                                  }
                                  className="inline-flex items-center gap-1 text-[11px] font-medium text-[#2563EB] hover:text-blue-700 cursor-pointer"
                                >
                                  {isExpanded ? (
                                    <ChevronUp className="w-3 h-3" />
                                  ) : (
                                    <ChevronDown className="w-3 h-3" />
                                  )}
                                  <span>
                                    {isExpanded
                                      ? 'Ocultar campos aprendidos'
                                      : `Ver campos aprendidos (${mappedFieldsCount})`}
                                  </span>
                                </button>
                              </div>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={isRowBusy}
                              onClick={async () => {
                                setBusyId(rule.id);
                                try {
                                  await onToggleRuleActive(rule.id, !rule.is_active);
                                } finally {
                                  setBusyId(null);
                                }
                              }}
                              className={`px-2 py-1 text-[11px] font-medium rounded-md border cursor-pointer transition-colors ${
                                rule.is_active
                                  ? 'bg-white border-slate-200 text-emerald-700 hover:bg-emerald-50'
                                  : 'bg-slate-100 border-slate-200 text-slate-500 hover:text-slate-700'
                              }`}
                            >
                              {rule.is_active ? 'Ativa' : 'Inativa'}
                            </button>
                            <button
                              type="button"
                              disabled={isRowBusy}
                              onClick={async () => {
                                setBusyId(rule.id);
                                try {
                                  await onDeleteRule(rule.id);
                                } finally {
                                  setBusyId(null);
                                }
                              }}
                              className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md cursor-pointer disabled:opacity-40"
                              title="Excluir regra de layout"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        {isExpanded && mappedEntries.length > 0 && (
                          <div className="mt-2.5 pt-2.5 border-t border-slate-100 space-y-1.5">
                            <div className="grid grid-cols-1 gap-1">
                              {mappedEntries.map(([fieldKey, selector]) => {
                                const anchorLabel =
                                  selector?.anchors && selector.anchors.length > 0
                                    ? selector.anchors.join(' / ')
                                    : '';
                                return (
                                  <div
                                    key={fieldKey}
                                    className="flex items-baseline justify-between gap-3 text-[11px] px-2.5 py-1.5 rounded-md bg-slate-50 border border-slate-100"
                                  >
                                    <span className="font-medium text-slate-700 shrink-0">
                                      {RULE_FIELD_LABELS[fieldKey] || fieldKey}
                                    </span>
                                    <div className="flex items-center gap-1.5 min-w-0 text-right">
                                      <span
                                        className="font-mono text-slate-600 truncate"
                                        title={anchorLabel || 'Regra posicional'}
                                      >
                                        {anchorLabel ? `"${anchorLabel}"` : 'Regra posicional'}
                                      </span>
                                      <span className="text-slate-300 shrink-0">·</span>
                                      <span className="text-slate-500 shrink-0">
                                        {formatRuleDirection(selector?.direction)}
                                      </span>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
