import React from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import {
  PdfLaunchItem,
  formatConfidencePercent,
  formatNumberPtBr,
  getAllBoletosForItem,
  parseMoneyPtBr,
} from '../../lib/pdfInvoiceService';
import {
  QueueFilterTab,
  formatExtractionOriginShort,
} from './pdfInvoiceLaunchHelpers';

export interface PdfInvoiceQueueSidebarProps {
  counts: {
    total: number;
    pendentes: number;
    pendencia: number;
    lancados: number;
  };
  filterTab: QueueFilterTab;
  filteredQueue: PdfLaunchItem[];
  selectedItemId: string | null;
  onChangeFilterTab: (tab: QueueFilterTab) => void;
  onSelectItem: (id: string) => void;
  onReprocessItem: (id: string) => void;
  onRemoveItem: (id: string) => void;
}

export const PdfInvoiceQueueSidebar: React.FC<PdfInvoiceQueueSidebarProps> = React.memo(({
  counts,
  filterTab,
  filteredQueue,
  selectedItemId,
  onChangeFilterTab,
  onSelectItem,
  onReprocessItem,
  onRemoveItem,
}) => {
  return (
    <aside className="w-full lg:w-[250px] xl:w-[265px] shrink-0 border-b lg:border-b-0 lg:border-r border-slate-200 flex flex-col bg-slate-50/50 max-h-[320px] lg:max-h-none">
      {/* Filtros segmentados */}
      <div className="p-2.5 border-b border-slate-200 bg-white">
        <div className="grid grid-cols-4 gap-1 bg-slate-100 p-0.5 rounded-lg text-[11px]">
          {(
            [
              { id: 'todos', label: 'Todos', count: counts.total },
              { id: 'pendentes', label: 'Pend.', count: counts.pendentes },
              { id: 'pendencia', label: 'Alertas', count: counts.pendencia },
              { id: 'lancados', label: 'OK', count: counts.lancados },
            ] as Array<{ id: QueueFilterTab; label: string; count: number }>
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => onChangeFilterTab(tab.id)}
              className={`py-1 px-1 rounded-md font-medium transition-colors cursor-pointer truncate ${
                filterTab === tab.id
                  ? 'bg-white text-slate-900 font-semibold shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label} ({tab.count})
            </button>
          ))}
        </div>
      </div>

      {/* Lista ordenada */}
      <div className="flex-1 overflow-y-auto divide-y divide-slate-200/80">
        {filteredQueue.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-400">
            Nenhum item neste filtro.
          </div>
        ) : (
          filteredQueue.map((item) => {
            const isSelected = selectedItemId === item.id;
            const allBols = getAllBoletosForItem(item);
            const bruto = parseMoneyPtBr(item.draft.valorBruto);
            const isExtracting = item.status === 'extraindo';
            const isWaiting = item.status === 'aguardando';
            const isLaunched = item.status === 'lancado';
            const isError = item.status === 'erro';
            const hasAlert = item.status === 'pendencia';

            const docTag =
              item.extraction?.tipoArquivo === 'boleto'
                ? 'Boleto avulso'
                : allBols.length >= 2
                  ? `NF + ${allBols.length} boletos · Parcelada`
                  : allBols.length === 1
                    ? 'NF + 1 boleto'
                    : item.extraction
                      ? 'NF isolada · Pix'
                      : '';

            return (
              <div
                key={item.id}
                onClick={() => onSelectItem(item.id)}
                className={`px-3 py-2.5 transition-colors cursor-pointer border-l-2 ${
                  isSelected
                    ? 'bg-blue-50/70 border-l-blue-600'
                    : 'bg-white hover:bg-slate-50 border-l-transparent'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-xs">
                      <span
                        className={`font-mono tabular-nums font-bold shrink-0 ${
                          item.codigoCondominio3
                            ? 'text-slate-900'
                            : 'text-amber-700'
                        }`}
                      >
                        {item.codigoCondominio3 || '---'}
                      </span>
                      <span className="text-slate-300">·</span>
                      <span className="font-medium text-slate-800 truncate">
                        {item.draft.fornecedorNome || item.fileName}
                      </span>
                    </div>

                    <div className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-500 flex-wrap">
                      {bruto > 0 && (
                        <span className="font-mono tabular-nums font-semibold text-slate-700">
                          R$ {formatNumberPtBr(bruto)}
                        </span>
                      )}
                      {bruto > 0 && docTag && <span className="text-slate-300">·</span>}
                      {docTag && <span className="truncate">{docTag}</span>}
                    </div>

                    <div className="mt-1 flex items-center gap-1.5 text-[11px]">
                      {isWaiting && (
                        <span className="text-slate-500">Na fila...</span>
                      )}
                      {isExtracting && (
                        <span className="inline-flex items-center gap-1 text-blue-700 font-medium truncate">
                          <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                          <span className="truncate">
                            {item.extractionStageLabel || 'Lendo PDF...'}
                          </span>
                        </span>
                      )}
                      {isLaunched && (
                        <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                          <CheckCircle2 className="w-3 h-3" />
                          Lançado
                        </span>
                      )}
                      {isError && (
                        <span className="inline-flex items-center gap-1 text-rose-700 font-medium truncate">
                          <AlertCircle className="w-3 h-3 shrink-0" />
                          Erro na leitura
                        </span>
                      )}
                      {hasAlert && (
                        <span className="inline-flex items-center gap-1 text-amber-700 font-medium truncate">
                          <AlertTriangle className="w-3 h-3 shrink-0" />
                          {item.pendingReasons[0] || 'Revisar pendência'}
                        </span>
                      )}
                      {item.status === 'pronto' && (
                        <span className="text-slate-600 font-medium">
                          Pronto para revisar
                        </span>
                      )}
                    </div>

                    {item.extraction && !isExtracting && !isWaiting && (
                      <div className="mt-1 flex items-center gap-1.5 text-[10px] text-slate-500">
                        <span>{formatExtractionOriginShort(item.extractionOrigin)}</span>
                        <span className="text-slate-300">·</span>
                        <span className="font-mono tabular-nums">
                          {formatConfidencePercent(item.extraction.confianca)}%
                        </span>
                      </div>
                    )}
                  </div>

                  <div
                    className="flex items-center gap-0.5 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {!isLaunched && !isExtracting && (
                      <button
                        type="button"
                        onClick={() => onReprocessItem(item.id)}
                        className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
                        title="Reprocessar leitura"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onRemoveItem(item.id)}
                      className="p-1 text-slate-400 hover:text-rose-600 rounded cursor-pointer"
                      title="Remover da fila"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
});
