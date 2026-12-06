import React, { useEffect, useRef, useState, useCallback } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import {
  ChevronLeft,
  ChevronRight,
  ZoomIn,
  ZoomOut,
  RotateCw,
  FileText,
  Unlink,
  Loader2,
  AlertCircle,
  Search,
} from 'lucide-react';

if (typeof window !== 'undefined' && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = `${import.meta.env.BASE_URL}pdf.worker.min.mjs`;
}

export interface PdfTabDocument {
  id: string;
  label: string;
  fileName: string;
  file: File;
  canUnlink?: boolean;
  linkedBoletoId?: string;
}

interface PdfPreviewPaneProps {
  documents: PdfTabDocument[];
  onUnlinkBoleto?: (linkedBoletoId: string) => void;
}

const LENS_SIZE = 220;
const LENS_MAGNIFICATION = 1.5; // 150% no local ao passar o mouse

export const PdfPreviewPane: React.FC<PdfPreviewPaneProps> = ({
  documents,
  onUnlinkBoleto,
}) => {
  const [activeDocId, setActiveDocId] = useState<string>(documents[0]?.id || '');
  const [numPages, setNumPages] = useState<number>(1);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [scale, setScale] = useState<number>(1.3);
  const [rotation, setRotation] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(false);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [magnifierEnabled, setMagnifierEnabled] = useState<boolean>(true);
  const [lensPos, setLensPos] = useState<{
    visible: boolean;
    x: number;
    y: number;
    canvasW: number;
    canvasH: number;
  }>({
    visible: false,
    x: 0,
    y: 0,
    canvasW: 0,
    canvasH: 0,
  });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const magnifierCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pdfDocRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);
  const loadingTaskRef = useRef<pdfjsLib.PDFDocumentLoadingTask | null>(null);
  const renderTaskRef = useRef<any>(null);

  const activeDoc =
    documents.find((d) => d.id === activeDocId) || documents[0] || null;

  // Sincroniza aba ativa quando o item da fila muda
  useEffect(() => {
    if (!documents.length) {
      setActiveDocId('');
      return;
    }
    if (!documents.some((d) => d.id === activeDocId)) {
      setActiveDocId(documents[0].id);
      setCurrentPage(1);
      setRotation(0);
    }
  }, [documents, activeDocId]);

  // Carrega o PDF via pdfjs-dist
  useEffect(() => {
    let cancelled = false;
    setRenderError(null);
    setCurrentPage(1);
    setNumPages(1);
    setLensPos((prev) => (prev.visible ? { ...prev, visible: false } : prev));

    if (!activeDoc?.file) {
      if (loadingTaskRef.current) {
        loadingTaskRef.current.destroy().catch(() => {});
        loadingTaskRef.current = null;
      }
      pdfDocRef.current = null;
      return;
    }

    const loadPdf = async () => {
      setLoading(true);
      try {
        const buffer = await activeDoc.file.arrayBuffer();
        if (cancelled) return;
        const loadingTask = pdfjsLib.getDocument({
          data: new Uint8Array(buffer),
        });
        const pdf = await loadingTask.promise;
        if (cancelled) {
          loadingTask.destroy().catch(() => {});
          return;
        }
        if (loadingTaskRef.current && loadingTaskRef.current !== loadingTask) {
          loadingTaskRef.current.destroy().catch(() => {});
        }
        loadingTaskRef.current = loadingTask;
        pdfDocRef.current = pdf;
        setNumPages(pdf.numPages || 1);
      } catch (err: any) {
        if (!cancelled) {
          setRenderError(err?.message || 'Não foi possível renderizar este arquivo PDF.');
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    loadPdf();

    return () => {
      cancelled = true;
    };
  }, [activeDoc?.id, activeDoc?.file]);

  useEffect(() => {
    return () => {
      if (loadingTaskRef.current) {
        loadingTaskRef.current.destroy().catch(() => {});
        loadingTaskRef.current = null;
      }
      pdfDocRef.current = null;
    };
  }, []);

  // Renderiza a página selecionada no canvas em alta resolução (>=2x) para manter a lupa 150% nítida
  useEffect(() => {
    const pdf = pdfDocRef.current;
    const canvas = canvasRef.current;
    if (!pdf || !canvas || loading || renderError) return;

    let cancelled = false;
    setLensPos((prev) => (prev.visible ? { ...prev, visible: false } : prev));

    const renderPage = async () => {
      try {
        if (renderTaskRef.current) {
          try {
            renderTaskRef.current.cancel();
          } catch {
            // ignore
          }
          renderTaskRef.current = null;
        }

        const safePageNum = Math.max(1, Math.min(currentPage, pdf.numPages));
        const page = await pdf.getPage(safePageNum);
        if (cancelled) return;

        const renderDpr = Math.min(Math.max(window.devicePixelRatio || 1, 2), 3);
        const viewport = page.getViewport({ scale, rotation });
        const outputViewport = page.getViewport({ scale: scale * renderDpr, rotation });

        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        canvas.width = Math.floor(outputViewport.width);
        canvas.height = Math.floor(outputViewport.height);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        const renderTask = page.render({
          canvasContext: ctx,
          viewport: outputViewport,
          canvas,
        });
        renderTaskRef.current = renderTask;
        await renderTask.promise;
      } catch (err: any) {
        if (err?.name !== 'RenderingCancelledException' && !cancelled) {
          setRenderError('Falha ao desenhar página do PDF.');
        }
      }
    };

    renderPage();

    return () => {
      cancelled = true;
      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel();
        } catch {
          // ignore
        }
      }
    };
  }, [activeDoc?.id, currentPage, scale, rotation, numPages, loading, renderError]);

  const drawMagnifierLens = useCallback((cx: number, cy: number, cssW: number, cssH: number) => {
    const srcCanvas = canvasRef.current;
    const magCanvas = magnifierCanvasRef.current;
    if (!srcCanvas || !magCanvas || cssW <= 0 || cssH <= 0 || srcCanvas.width === 0 || srcCanvas.height === 0) {
      return;
    }

    const lensDpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetPx = Math.floor(LENS_SIZE * lensDpr);
    if (magCanvas.width !== targetPx || magCanvas.height !== targetPx) {
      magCanvas.width = targetPx;
      magCanvas.height = targetPx;
    }

    const ctx = magCanvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetPx, targetPx);

    const scaleX = srcCanvas.width / cssW;
    const scaleY = srcCanvas.height / cssH;

    const viewCssSize = LENS_SIZE / LENS_MAGNIFICATION;
    const desiredSrcW = viewCssSize * scaleX;
    const desiredSrcH = viewCssSize * scaleY;
    const desiredSrcX = cx * scaleX - desiredSrcW / 2;
    const desiredSrcY = cy * scaleY - desiredSrcH / 2;

    // Clamping limpo nas bordas do PDF para evitar distorção nos cantos
    const clampedSrcX = Math.max(0, desiredSrcX);
    const clampedSrcY = Math.max(0, desiredSrcY);
    const clampedSrcRight = Math.min(srcCanvas.width, desiredSrcX + desiredSrcW);
    const clampedSrcBottom = Math.min(srcCanvas.height, desiredSrcY + desiredSrcH);

    const actualSrcW = clampedSrcRight - clampedSrcX;
    const actualSrcH = clampedSrcBottom - clampedSrcY;
    if (actualSrcW <= 0 || actualSrcH <= 0) return;

    const destX = ((clampedSrcX - desiredSrcX) / desiredSrcW) * targetPx;
    const destY = ((clampedSrcY - desiredSrcY) / desiredSrcH) * targetPx;
    const destW = (actualSrcW / desiredSrcW) * targetPx;
    const destH = (actualSrcH / desiredSrcH) * targetPx;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(
      srcCanvas,
      clampedSrcX,
      clampedSrcY,
      actualSrcW,
      actualSrcH,
      destX,
      destY,
      destW,
      destH
    );
  }, []);

  useEffect(() => {
    if (!magnifierEnabled || !lensPos.visible) return;
    drawMagnifierLens(lensPos.x, lensPos.y, lensPos.canvasW, lensPos.canvasH);
  }, [magnifierEnabled, lensPos, drawMagnifierLens]);

  const handleCanvasMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!magnifierEnabled || loading || renderError) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    if (x < 0 || y < 0 || x > rect.width || y > rect.height) {
      setLensPos((prev) => (prev.visible ? { ...prev, visible: false } : prev));
      return;
    }

    setLensPos({
      visible: true,
      x,
      y,
      canvasW: rect.width,
      canvasH: rect.height,
    });
  };

  const handleCanvasMouseLeave = () => {
    setLensPos((prev) => (prev.visible ? { ...prev, visible: false } : prev));
  };

  if (!activeDoc) {
    return (
      <div className="h-full flex flex-col items-center justify-center bg-slate-50 text-slate-400 p-6 text-center">
        <FileText className="w-8 h-8 mb-2 opacity-50" />
        <p className="text-xs font-medium">Selecione um documento na fila para visualizar o PDF.</p>
      </div>
    );
  }

  // Mantém a lupa quadrada centralizada sobre o cursor e visível dentro dos limites do canvas
  const lensLeft = Math.max(
    0,
    Math.min(lensPos.canvasW - LENS_SIZE, lensPos.x - LENS_SIZE / 2)
  );
  const lensTop = Math.max(
    0,
    Math.min(lensPos.canvasH - LENS_SIZE, lensPos.y - LENS_SIZE / 2)
  );

  return (
    <div className="h-full flex flex-col bg-slate-100/70 min-w-0">
      {/* Abas de documentos (NF | Boleto 1 | Boleto 2 ...) */}
      {documents.length > 1 && (
        <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-white border-b border-slate-200 overflow-x-auto">
          <div className="flex items-center gap-1 min-w-0">
            {documents.map((doc) => {
              const selected = doc.id === activeDoc.id;
              return (
                <button
                  key={doc.id}
                  type="button"
                  onClick={() => {
                    setActiveDocId(doc.id);
                    setCurrentPage(1);
                  }}
                  className={`px-2.5 py-1 text-xs rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    selected
                      ? 'bg-slate-900 text-white font-semibold'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 font-medium'
                  }`}
                >
                  {doc.label}
                </button>
              );
            })}
          </div>
          {activeDoc.canUnlink && activeDoc.linkedBoletoId && onUnlinkBoleto && (
            <button
              type="button"
              onClick={() => onUnlinkBoleto(activeDoc.linkedBoletoId!)}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 hover:text-amber-900 hover:bg-amber-50 px-2 py-1 rounded-md transition-colors whitespace-nowrap cursor-pointer shrink-0"
              title="Desvincular este boleto da nota fiscal e retorná-lo como item separado na fila"
            >
              <Unlink className="w-3 h-3" />
              <span>Desvincular boleto</span>
            </button>
          )}
        </div>
      )}

      {/* Barra de controles do visualizador */}
      <div className="flex items-center justify-between gap-2 px-3 py-2 bg-white border-b border-slate-200">
        <div className="min-w-0 flex items-center gap-2">
          <FileText className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <span
            className="text-xs font-medium text-slate-700 truncate"
            title={activeDoc.fileName}
          >
            {activeDoc.fileName}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {/* Lupa quadrada 150% */}
          <button
            type="button"
            onClick={() => {
              setMagnifierEnabled((v) => !v);
              setLensPos((prev) => ({ ...prev, visible: false }));
            }}
            className={`px-2 py-1 border rounded-md text-[11px] font-medium inline-flex items-center gap-1 transition-colors cursor-pointer ${
              magnifierEnabled
                ? 'bg-blue-50 border-blue-200 text-blue-700'
                : 'bg-slate-50/70 border-slate-200 text-slate-600 hover:text-slate-900'
            }`}
            title={
              magnifierEnabled
                ? 'Lupa quadrada 150% ativa ao passar o mouse (clique para desativar)'
                : 'Ativar lupa quadrada 150% ao passar o mouse'
            }
          >
            <Search className="w-3 h-3" />
            <span>Lupa 150%</span>
          </button>

          {/* Paginação */}
          <div className="flex items-center border border-slate-200 rounded-md bg-slate-50/70">
            <button
              type="button"
              disabled={currentPage <= 1}
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              className="p-1 text-slate-600 hover:text-slate-900 disabled:opacity-35 cursor-pointer"
              title="Página anterior"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <span className="px-1.5 text-[11px] font-mono tabular-nums text-slate-700">
              {currentPage}/{numPages}
            </span>
            <button
              type="button"
              disabled={currentPage >= numPages}
              onClick={() => setCurrentPage((p) => Math.min(numPages, p + 1))}
              className="p-1 text-slate-600 hover:text-slate-900 disabled:opacity-35 cursor-pointer"
              title="Próxima página"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Zoom */}
          <div className="flex items-center border border-slate-200 rounded-md bg-slate-50/70">
            <button
              type="button"
              onClick={() => setScale((s) => Math.max(0.6, Math.round((s - 0.15) * 100) / 100))}
              className="p-1 text-slate-600 hover:text-slate-900 cursor-pointer"
              title="Diminuir zoom"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="px-1.5 text-[11px] font-mono tabular-nums text-slate-700">
              {Math.round(scale * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setScale((s) => Math.min(2.4, Math.round((s + 0.15) * 100) / 100))}
              className="p-1 text-slate-600 hover:text-slate-900 cursor-pointer"
              title="Aumentar zoom"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setRotation((r) => (r + 90) % 360)}
            className="p-1.5 border border-slate-200 rounded-md bg-slate-50/70 text-slate-600 hover:text-slate-900 cursor-pointer"
            title="Girar 90°"
          >
            <RotateCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Área rolável do canvas PDF */}
      <div className="flex-1 overflow-auto p-3 flex justify-center items-start">
        {loading ? (
          <div className="my-12 flex flex-col items-center gap-2 text-slate-500">
            <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
            <span className="text-xs">Renderizando PDF...</span>
          </div>
        ) : renderError ? (
          <div className="my-8 max-w-sm bg-white border border-rose-200 rounded-lg p-4 text-center space-y-2">
            <AlertCircle className="w-5 h-5 text-rose-600 mx-auto" />
            <p className="text-xs font-medium text-rose-800">{renderError}</p>
          </div>
        ) : (
          <div
            className={`relative inline-block ${magnifierEnabled ? 'cursor-crosshair' : ''}`}
            onMouseMove={handleCanvasMouseMove}
            onMouseLeave={handleCanvasMouseLeave}
          >
            <canvas
              ref={canvasRef}
              className="bg-white border border-slate-200 shadow-xs block"
            />

            {/* Lupa quadrada 150% ao passar o mouse */}
            {magnifierEnabled && lensPos.visible && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute z-30 rounded-md border-2 border-[#2563EB]/85 shadow-2xl bg-white overflow-hidden"
                style={{
                  width: `${LENS_SIZE}px`,
                  height: `${LENS_SIZE}px`,
                  left: `${lensLeft}px`,
                  top: `${lensTop}px`,
                }}
              >
                <canvas
                  ref={magnifierCanvasRef}
                  className="block w-full h-full"
                />
                <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-slate-900/75 text-white text-[10px] font-mono font-semibold leading-none tabular-nums">
                  150%
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
