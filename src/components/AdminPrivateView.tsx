import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import {
  Landmark,
  FileDown,
  RefreshCw,
  Search,
  Loader2,
  X,
  AlertCircle,
  Building2,
  ArrowLeft,
  ChevronRight,
  LayoutGrid,
  List,
} from 'lucide-react';
import { CondominioItem } from '../types';
import {
  CondominioContasBancariasReportItem,
  fetchContasBancariasAtivasPorCondominio,
  exportContasBancariasAtivasPdf,
} from '../lib/contasBancariasReportService';
import { isTestCondominio888, normalizeSearchText } from '../lib/stringUtils';

interface AdminPrivateViewProps {
  sessionToken: string;
  condominios: CondominioItem[];
}

type AdminToolId = 'contas_bancarias';
type HubLayoutMode = 'grid' | 'list';

interface AdminToolItem {
  id: AdminToolId;
  title: string;
  category: string;
  description: string;
  outputLabel: string;
  icon: React.ReactNode;
}

const HUB_LAYOUT_STORAGE_KEY = 'admin_hub_layout_v1';

export const AdminPrivateView: React.FC<AdminPrivateViewProps> = ({
  sessionToken,
  condominios,
}) => {
  const [activeTool, setActiveTool] = useState<AdminToolId | null>(null);
  const [hubLayout, setHubLayout] = useState<HubLayoutMode>(() => {
    try {
      const saved = localStorage.getItem(HUB_LAYOUT_STORAGE_KEY);
      return saved === 'list' ? 'list' : 'grid';
    } catch {
      return 'grid';
    }
  });

  // Estado preservado da ferramenta Contas Bancárias Ativas ao alternar entre Hub e ferramenta
  const [items, setItems] = useState<CondominioContasBancariasReportItem[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [progress, setProgress] = useState<{ done: number; total: number; current?: string } | null>(
    null
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [includeEmpty, setIncludeEmpty] = useState<boolean>(false);

  const abortRef = useRef<AbortController | null>(null);

  const officialCondosCount = useMemo(
    () =>
      (condominios || []).filter((c) => c && c.id && c.id !== '-1' && !isTestCondominio888(c))
        .length,
    [condominios]
  );

  const handleChangeHubLayout = (mode: HubLayoutMode) => {
    setHubLayout(mode);
    try {
      localStorage.setItem(HUB_LAYOUT_STORAGE_KEY, mode);
    } catch {
      // ignora erro de armazenamento local
    }
  };

  // Cancelar consultas pendentes ao desmontar a view
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const handleLoadReport = useCallback(async () => {
    if (!sessionToken) return;
    abortRef.current?.abort();

    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setErrorMsg(null);
    setProgress({ done: 0, total: officialCondosCount });

    try {
      const result = await fetchContasBancariasAtivasPorCondominio(sessionToken, condominios, {
        signal: controller.signal,
        concurrency: 3,
        onProgress: (done, total, current) => {
          setProgress({ done, total, current });
        },
        onPartialData: (partial) => {
          setItems(partial);
        },
      });

      if (!controller.signal.aborted) {
        setItems(result);
        setLastUpdatedAt(new Date());
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        setErrorMsg(err?.message || 'Não foi possível consultar as contas bancárias.');
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setLoading(false);
    }
  }, [sessionToken, condominios, officialCondosCount]);

  const handleCancelLoad = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(false);
  }, []);

  const filteredItems = useMemo(() => {
    const base = items.filter((item) => (includeEmpty ? true : item.totalContasAtivas > 0));
    const q = normalizeSearchText(searchTerm);
    if (!q) return base;

    return base.filter((item) => {
      if (normalizeSearchText(item.nome).includes(q)) return true;
      if (item.codigo && normalizeSearchText(item.codigo).includes(q)) return true;
      return item.agencias.some(
        (ag) =>
          normalizeSearchText(ag.agencia).includes(q) ||
          ag.contas.some((c) => normalizeSearchText(c).includes(q))
      );
    });
  }, [items, includeEmpty, searchTerm]);

  const stats = useMemo(() => {
    const withAccounts = items.filter((i) => i.totalContasAtivas > 0);
    const totalContas = items.reduce((sum, i) => sum + i.totalContasAtivas, 0);
    const errorCount = items.filter((i) => Boolean(i.error)).length;
    return {
      condosComConta: withAccounts.length,
      totalCondosConsultados: items.length,
      totalContas,
      errorCount,
    };
  }, [items]);

  const handleExportPdf = () => {
    exportContasBancariasAtivasPdf(filteredItems, {
      includeEmptyCondominios: includeEmpty,
      generatedAt: lastUpdatedAt || new Date(),
    });
  };

  const tools: AdminToolItem[] = useMemo(
    () => [
      {
        id: 'contas_bancarias',
        title: 'Contas Bancárias Ativas',
        category: 'Relatórios',
        description:
          'Lista agência e conta ativa por condomínio (sem saldos), agrupando múltiplas contas da mesma agência e gerando PDF.',
        outputLabel:
          items.length > 0
            ? `${stats.totalContas} contas em ${stats.condosComConta} condomínios`
            : 'Consulta ao vivo + PDF',
        icon: <Landmark className="w-5 h-5" />,
      },
    ],
    [items.length, stats.totalContas, stats.condosComConta]
  );

  const progressPercent =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.done / progress.total) * 100))
      : 0;

  // =========================================================================
  // HUB PRINCIPAL DA ÁREA RESTRITA
  // =========================================================================
  if (activeTool === null) {
    return (
      <div className="space-y-6">
        {/* Cabeçalho limpo do Hub */}
        <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 pb-4 border-b border-slate-200">
          <div>
            <h1 className="text-xl font-bold text-slate-900 tracking-tight">Área Restrita</h1>
            <p className="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span>Hub exclusivo</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {tools.length} {tools.length === 1 ? 'ferramenta' : 'ferramentas'}
              </span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{officialCondosCount} condomínios na base</span>
            </p>
          </div>

          {/* Seletor de visualização: Ícones ou Lista */}
          <div
            className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start sm:self-auto"
            role="group"
            aria-label="Modo de visualização do hub"
          >
            <button
              type="button"
              onClick={() => handleChangeHubLayout('grid')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                hubLayout === 'grid'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              <span>Ícones</span>
            </button>
            <button
              type="button"
              onClick={() => handleChangeHubLayout('list')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                hubLayout === 'list'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <List className="w-3.5 h-3.5" />
              <span>Lista</span>
            </button>
          </div>
        </div>

        {/* Grade de ícones ou Lista organizada */}
        {hubLayout === 'grid' ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {tools.map((tool) => (
              <button
                key={tool.id}
                type="button"
                onClick={() => setActiveTool(tool.id)}
                className="group text-left bg-white border border-slate-200 hover:border-slate-300 rounded-xl p-5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="w-11 h-11 rounded-xl bg-slate-900 text-white flex items-center justify-center shrink-0 group-hover:bg-blue-600 transition-colors">
                    {tool.icon}
                  </div>
                  <ChevronRight className="w-4 h-4 text-slate-400 group-hover:text-slate-700 group-hover:translate-x-0.5 transition-all mt-1 shrink-0" />
                </div>

                <div className="mt-4">
                  <h2 className="text-sm font-semibold text-slate-900 group-hover:text-blue-700 transition-colors">
                    {tool.title}
                  </h2>
                  <p className="text-xs text-slate-500 mt-1.5 leading-relaxed">
                    {tool.description}
                  </p>
                </div>

                <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
                  <span>{tool.category}</span>
                  <span className="tabular-nums font-medium text-slate-600">
                    {tool.outputLabel}
                  </span>
                </div>
              </button>
            ))}
          </div>
        ) : (
          <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-200 overflow-hidden">
            {tools.map((tool) => (
              <button
                key={tool.id}
                type="button"
                onClick={() => setActiveTool(tool.id)}
                className="group w-full text-left px-5 py-4 flex items-center justify-between gap-4 hover:bg-slate-50 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600"
              >
                <div className="flex items-center gap-4 min-w-0">
                  <div className="w-10 h-10 rounded-lg bg-slate-900 text-white flex items-center justify-center shrink-0 group-hover:bg-blue-600 transition-colors">
                    {tool.icon}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 group-hover:text-blue-700 transition-colors">
                      <span className="truncate">{tool.title}</span>
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5 truncate">{tool.description}</p>
                  </div>
                </div>

                <div className="flex items-center gap-4 shrink-0">
                  <div className="hidden md:flex items-center gap-2 text-xs text-slate-500">
                    <span>{tool.category}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums text-slate-600 font-medium">
                      {tool.outputLabel}
                    </span>
                  </div>
                  <ChevronRight className="w-4 h-4 text-slate-400 group-hover:text-slate-700 group-hover:translate-x-0.5 transition-all" />
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // FERRAMENTA: CONTAS BANCÁRIAS ATIVAS POR CONDOMÍNIO
  // =========================================================================
  return (
    <div className="space-y-5">
      {/* Barra superior com breadcrumb de retorno ao Hub + ações principais */}
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="space-y-1.5 min-w-0">
            <nav
              aria-label="Navegação da área restrita"
              className="flex items-center gap-2 text-xs text-slate-500"
            >
              <button
                type="button"
                onClick={() => setActiveTool(null)}
                className="inline-flex items-center gap-1.5 font-medium text-slate-600 hover:text-slate-900 transition-colors cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Área Restrita</span>
              </button>
              <span aria-hidden="true">/</span>
              <span className="text-slate-900 font-medium truncate">Contas Bancárias Ativas</span>
            </nav>

            <h1 className="text-lg font-bold text-slate-900 tracking-tight">
              Contas Bancárias Ativas por Condomínio
            </h1>
            <p className="text-xs text-slate-500">
              Numeração das contas bancárias ativas (agência e conta, sem saldos). Múltiplas contas na mesma agência são agrupadas automaticamente.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {loading ? (
              <button
                type="button"
                onClick={handleCancelLoad}
                className="px-4 py-2 rounded-lg text-xs font-semibold border border-slate-300 text-slate-700 hover:bg-slate-50 flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              >
                <X className="w-3.5 h-3.5" />
                <span>Cancelar</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleLoadReport}
                disabled={officialCondosCount === 0}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{items.length > 0 ? 'Atualizar Consulta' : 'Consultar Contas Ativas'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleExportPdf}
              disabled={loading || filteredItems.length === 0}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 disabled:opacity-45 disabled:cursor-not-allowed text-white flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <FileDown className="w-3.5 h-3.5" />
              <span>Gerar PDF</span>
            </button>
          </div>
        </div>

        {/* Barra de progresso durante a consulta */}
        {loading && progress && (
          <div className="mt-4 pt-4 border-t border-slate-100 space-y-2">
            <div className="flex items-center justify-between text-xs text-slate-600">
              <span className="flex items-center gap-2 truncate">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600 shrink-0" />
                <span className="truncate">
                  Consultando contas ativas na Superlógica
                  {progress.current ? ` — ${progress.current}` : '...'}
                </span>
              </span>
              <span className="font-mono tabular-nums font-semibold text-slate-700 shrink-0 ml-3">
                {progress.done}/{progress.total} ({progressPercent}%)
              </span>
            </div>
            <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
              <div
                className="h-full bg-blue-600 transition-all duration-200"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
          </div>
        )}

        {/* Resumo compacto após carregar */}
        {items.length > 0 && !loading && (
          <div className="mt-4 pt-3.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>
                <strong className="text-slate-900 font-semibold tabular-nums">
                  {stats.condosComConta}
                </strong>{' '}
                condomínios com contas ativas
              </span>
              <span aria-hidden="true">·</span>
              <span>
                <strong className="text-slate-900 font-semibold tabular-nums">
                  {stats.totalContas}
                </strong>{' '}
                contas bancárias ativas
              </span>
              {stats.errorCount > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-amber-700 font-medium">
                    {stats.errorCount} condomínio{stats.errorCount === 1 ? '' : 's'} com falha na leitura
                  </span>
                </>
              )}
            </div>
            {lastUpdatedAt && (
              <span className="text-[11px] text-slate-400 tabular-nums">
                Atualizado às{' '}
                {lastUpdatedAt.toLocaleTimeString('pt-BR', {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
            )}
          </div>
        )}
      </div>

      {errorMsg && (
        <div className="bg-rose-50 border border-rose-200 rounded-xl px-4 py-3 text-xs text-rose-700 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Filtros e Tabela */}
      {items.length > 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Buscar por condomínio, agência ou conta..."
                className="w-full pl-9 pr-8 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 text-slate-800 placeholder:text-slate-400"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => setSearchTerm('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                  aria-label="Limpar busca"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-slate-600 select-none cursor-pointer">
              <input
                type="checkbox"
                checked={includeEmpty}
                onChange={(e) => setIncludeEmpty(e.target.checked)}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              <span>Exibir condomínios sem contas ativas</span>
            </label>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="py-2.5 px-4 w-[52%]">Condomínio</th>
                  <th className="py-2.5 px-4 w-[20%]">Agência</th>
                  <th className="py-2.5 px-4 w-[28%]">Conta(s)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {filteredItems.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="py-10 text-center text-slate-400">
                      Nenhum condomínio corresponde ao filtro informado.
                    </td>
                  </tr>
                ) : (
                  filteredItems.map((condo) => {
                    if (condo.agencias.length === 0) {
                      return (
                        <tr key={condo.idCondominio} className="hover:bg-slate-50/60">
                          <td className="py-3 px-4 font-semibold text-slate-900 align-top">
                            {condo.nome}
                          </td>
                          <td colSpan={2} className="py-3 px-4 text-slate-400 italic align-top">
                            {condo.error
                              ? `Erro ao consultar: ${condo.error}`
                              : 'Sem contas bancárias ativas'}
                          </td>
                        </tr>
                      );
                    }

                    return condo.agencias.map((grupo, groupIdx) => (
                      <tr
                        key={`${condo.idCondominio}-${grupo.agencia}-${groupIdx}`}
                        className={`hover:bg-slate-50/70 ${
                          groupIdx > 0 ? 'border-t border-slate-100' : ''
                        }`}
                      >
                        {groupIdx === 0 && (
                          <td
                            rowSpan={condo.agencias.length}
                            className="py-3 px-4 font-semibold text-slate-900 align-top"
                          >
                            {condo.nome}
                          </td>
                        )}
                        <td className="py-3 px-4 font-mono font-semibold text-slate-700 tabular-nums align-top whitespace-nowrap">
                          {grupo.agencia}
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-900 tabular-nums align-top">
                          <div className="flex flex-col gap-1">
                            {grupo.contas.map((conta) => (
                              <span key={conta} className="leading-snug">
                                {conta}
                              </span>
                            ))}
                          </div>
                        </td>
                      </tr>
                    ));
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        !loading && (
          <div className="bg-white border border-slate-200 rounded-xl py-14 px-6 text-center">
            <div className="w-11 h-11 rounded-xl bg-slate-100 text-slate-500 flex items-center justify-center mx-auto mb-3">
              <Building2 className="w-5 h-5" />
            </div>
            <h2 className="text-sm font-semibold text-slate-900">
              Pronto para consultar as contas bancárias ativas
            </h2>
            <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
              Clique em <strong>Consultar Contas Ativas</strong> para buscar a numeração de agência e conta dos{' '}
              <span className="font-semibold text-slate-700 tabular-nums">{officialCondosCount}</span>{' '}
              condomínios cadastrados na Superlógica e gerar o PDF.
            </p>
          </div>
        )
      )}
    </div>
  );
};
