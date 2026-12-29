import jsPDF from 'jspdf';
import { CondominioItem } from '../types';
import { DEFAULT_SUPABASE_ANON_KEY, getEdgeFunctionUrl } from './supabase';
import { queuedSuperlogicaFetch } from './superlogicaQueue';
import {
  extractCondominioCode3,
  isTestCondominio888,
  sortCondominiosByClientCode,
} from './stringUtils';

export interface AgenciaContasGrupo {
  agencia: string;
  contas: string[];
}

export interface CondominioContasBancariasReportItem {
  idCondominio: string;
  codigo: string;
  nome: string;
  agencias: AgenciaContasGrupo[];
  totalContasAtivas: number;
  error?: string;
}

export interface FetchContasBancariasAtivasOptions {
  signal?: AbortSignal;
  concurrency?: number;
  onProgress?: (done: number, total: number, currentCondoName?: string) => void;
  onPartialData?: (items: CondominioContasBancariasReportItem[]) => void;
}

export interface ExportContasBancariasPdfOptions {
  includeEmptyCondominios?: boolean;
  generatedAt?: Date;
}

function getProxyHeaders(accessToken: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    apikey: DEFAULT_SUPABASE_ANON_KEY,
  };
  if (accessToken && accessToken.trim()) {
    headers['Authorization'] = `Bearer ${accessToken.trim()}`;
  }
  return headers;
}

function extractRawContaObjects(data: any): Record<string, any>[] {
  const candidates: Record<string, any>[] = [];
  const visited = new Set<any>();

  const walk = (obj: any, depth = 0) => {
    if (!obj || typeof obj !== 'object' || depth > 6 || visited.has(obj)) return;
    visited.add(obj);

    if (Array.isArray(obj)) {
      for (const item of obj) walk(item, depth + 1);
      return;
    }

    if (
      obj.ID_CONTABANCO_CB !== undefined ||
      obj.id_contabanco_cb !== undefined ||
      obj.ID_CONTA_CB !== undefined ||
      obj.id_conta_cb !== undefined ||
      obj.ST_CONTA_CB !== undefined ||
      obj.st_conta_cb !== undefined ||
      obj.ST_DESCRICAO_CB !== undefined ||
      obj.st_descricao_cb !== undefined ||
      obj.ID_CB !== undefined ||
      obj.id_cb !== undefined
    ) {
      candidates.push(obj);
      return;
    }

    const wrapperKeys = ['data', 'contas', 'contasbancarias', 'CONTASBANCARIAS', 'rows', 'items', 'result'];
    for (const k of wrapperKeys) {
      if (obj[k] && typeof obj[k] === 'object') {
        walk(obj[k], depth + 1);
      }
    }

    const keys = Object.keys(obj);
    if (keys.length > 0 && keys.every((k) => !Number.isNaN(Number(k)))) {
      for (const val of Object.values(obj)) {
        walk(val, depth + 1);
      }
    }
  };

  walk(data);
  return candidates;
}

function isTruthyFlag(val: any): boolean {
  if (val === true || val === 1) return true;
  const s = String(val ?? '').trim().toLowerCase();
  return s === '1' || s === 'true' || s === 's' || s === 'sim';
}

function isExplicitlyFalseFlag(val: any): boolean {
  if (val === false || val === 0) return true;
  const s = String(val ?? '').trim().toLowerCase();
  return s === '0' || s === 'false' || s === 'n' || s === 'nao' || s === 'não';
}

function hasValidClosingDate(val: any): boolean {
  const s = String(val ?? '').trim();
  if (!s) return false;
  if (
    s === '00/00/0000' ||
    s === '0000-00-00' ||
    s === '0000-00-00 00:00:00' ||
    s.toLowerCase() === 'null' ||
    s === '-'
  ) {
    return false;
  }
  return /\d{2,4}[-/]\d{2}[-/]\d{2,4}/.test(s);
}

/**
 * Garante que apenas contas bancárias realmente ATIVAS entrem no relatório,
 * mesmo caso a API retorne registros encerrados/inativos apesar do filtro exibirContasFechadas=0.
 */
function isContaBancariaAtiva(raw: Record<string, any>): boolean {
  // Flags de conta fechada / encerrada / inativa
  const closedFlags = [
    raw.fl_fechada_cb,
    raw.FL_FECHADA_CB,
    raw.fl_encerrada_cb,
    raw.FL_ENCERRADA_CB,
    raw.fl_inativo_cb,
    raw.FL_INATIVO_CB,
    raw.fl_inativa_cb,
    raw.FL_INATIVA_CB,
    raw.fl_desativada_cb,
    raw.FL_DESATIVADA_CB,
    raw.fechada,
    raw.inativa,
  ];
  if (closedFlags.some((f) => isTruthyFlag(f))) {
    return false;
  }

  // Flags explícitas de status ativo = 0
  const activeFlags = [
    raw.fl_ativo_cb,
    raw.FL_ATIVO_CB,
    raw.fl_ativa_cb,
    raw.FL_ATIVA_CB,
    raw.fl_status_cb,
    raw.FL_STATUS_CB,
    raw.ativo,
    raw.ativa,
  ];
  if (activeFlags.some((f) => isExplicitlyFalseFlag(f))) {
    return false;
  }

  // Datas de fechamento / encerramento / desativação preenchidas
  const closingDates = [
    raw.dt_fechamento_cb,
    raw.DT_FECHAMENTO_CB,
    raw.dt_encerramento_cb,
    raw.DT_ENCERRAMENTO_CB,
    raw.dt_desativacao_cb,
    raw.DT_DESATIVACAO_CB,
    raw.dt_inativacao_cb,
    raw.DT_INATIVACAO_CB,
    raw.dt_baixa_cb,
    raw.DT_BAIXA_CB,
  ];
  if (closingDates.some((d) => hasValidClosingDate(d))) {
    return false;
  }

  // Texto de status indicando encerramento
  const statusText = String(raw.st_status_cb ?? raw.ST_STATUS_CB ?? raw.status ?? '')
    .trim()
    .toLowerCase();
  if (
    statusText &&
    (statusText.includes('fechad') ||
      statusText.includes('inativ') ||
      statusText.includes('encerrad') ||
      statusText.includes('cancelad'))
  ) {
    return false;
  }

  return true;
}

function cleanNumberPiece(val: any, prefixPattern: RegExp): string {
  const cleaned = String(val ?? '')
    .replace(prefixPattern, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned === '-' || cleaned === '--' || /^0+$/.test(cleaned)) {
    return '';
  }
  return cleaned;
}

function appendCheckDigitIfMissing(base: string, rawDigit: any): string {
  if (!base) return '';
  const digit = String(rawDigit ?? '').trim();
  if (!digit || digit === '-' || digit.toLowerCase() === 'null') return base;
  if (base.includes('-')) return base;
  if (base.toUpperCase().endsWith(digit.toUpperCase()) && base.length > digit.length + 3) {
    // Evita duplicar caso o dígito já esteja embutido no campo principal
    return base;
  }
  return `${base}-${digit}`;
}

function extractAgenciaAndConta(raw: Record<string, any>): { agencia: string; conta: string } | null {
  const rawAgencia =
    raw.ST_NUMERO_AGB ??
    raw.st_numero_agb ??
    raw.ST_AGENCIA_AGB ??
    raw.st_agencia_agb ??
    raw.ST_AGENCIA_CB ??
    raw.st_agencia_cb ??
    raw.agencia ??
    '';

  const rawAgenciaDv =
    raw.ST_DIGITO_AGB ??
    raw.st_digito_agb ??
    raw.ST_DV_AGB ??
    raw.st_dv_agb ??
    raw.ST_DIGITOAGENCIA_AGB ??
    raw.st_digitoagencia_agb ??
    '';

  const rawConta =
    raw.ST_CONTA_CB ??
    raw.st_conta_cb ??
    raw.ST_NUMERO_CB ??
    raw.st_numero_cb ??
    raw.ST_CONTACORRENTE_CB ??
    raw.st_contacorrente_cb ??
    raw.conta ??
    '';

  const rawContaDv =
    raw.ST_DIGITO_CB ??
    raw.st_digito_cb ??
    raw.ST_DV_CB ??
    raw.st_dv_cb ??
    raw.ST_DIGITOCONTA_CB ??
    raw.st_digitoconta_cb ??
    '';

  const baseAgencia = cleanNumberPiece(rawAgencia, /^(ag[eê]ncia|ag\.?)\s*:?\s*/i);
  const baseConta = cleanNumberPiece(rawConta, /^(conta(\s*corrente)?|c\/c|cc\.?)\s*:?\s*/i);

  const agencia = appendCheckDigitIfMissing(baseAgencia, rawAgenciaDv);
  const conta = appendCheckDigitIfMissing(baseConta, rawContaDv);

  // Ignora caixas internos / registros sem numeração bancária real (sem conta e sem agência)
  if (!conta && !agencia) {
    return null;
  }

  return {
    agencia: agencia || 'Sem agência',
    conta: conta || 'Sem número de conta',
  };
}

function groupActiveContasByAgencia(rawList: Record<string, any>[]): {
  agencias: AgenciaContasGrupo[];
  totalContasAtivas: number;
} {
  const seenAccountIds = new Set<string>();
  const agenciaMap = new Map<string, { displayAgencia: string; contasMap: Map<string, string> }>();

  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue;

    const rawId = String(
      raw.ID_CONTABANCO_CB ??
        raw.id_contabanco_cb ??
        raw.ID_CONTA_CB ??
        raw.id_conta_cb ??
        raw.ID_CB ??
        raw.id_cb ??
        ''
    ).trim();
    if (rawId) {
      if (seenAccountIds.has(rawId)) continue;
      seenAccountIds.add(rawId);
    }

    if (!isContaBancariaAtiva(raw)) continue;

    const extracted = extractAgenciaAndConta(raw);
    if (!extracted) continue;

    const agKey =
      extracted.agencia === 'Sem agência'
        ? '__SEM_AGENCIA__'
        : extracted.agencia.toUpperCase().replace(/\s+/g, '');
    const contaKey = extracted.conta.toUpperCase().replace(/\s+/g, '');

    let group = agenciaMap.get(agKey);
    if (!group) {
      group = {
        displayAgencia: extracted.agencia,
        contasMap: new Map<string, string>(),
      };
      agenciaMap.set(agKey, group);
    }

    if (!group.contasMap.has(contaKey)) {
      group.contasMap.set(contaKey, extracted.conta);
    }
  }

  const agencias: AgenciaContasGrupo[] = Array.from(agenciaMap.entries())
    .sort(([keyA, valA], [keyB, valB]) => {
      if (keyA === '__SEM_AGENCIA__') return 1;
      if (keyB === '__SEM_AGENCIA__') return -1;
      return valA.displayAgencia.localeCompare(valB.displayAgencia, 'pt-BR', { numeric: true });
    })
    .map(([, val]) => ({
      agencia: val.displayAgencia,
      contas: Array.from(val.contasMap.values()).sort((a, b) =>
        a.localeCompare(b, 'pt-BR', { numeric: true })
      ),
    }));

  const totalContasAtivas = agencias.reduce((acc, g) => acc + g.contas.length, 0);
  return { agencias, totalContasAtivas };
}

async function fetchActiveContasForCondominio(
  accessToken: string,
  condo: CondominioItem,
  signal?: AbortSignal
): Promise<CondominioContasBancariasReportItem> {
  const baseUrl = getEdgeFunctionUrl();
  const url = `${baseUrl}?acao=contabancos/index&exibirDadosAgencia=1&exibirContasFechadas=0&exibirDadosBanco=1&exibirContasAtivas=1&idCondominio=${encodeURIComponent(
    condo.id
  )}`;

  const codigo = extractCondominioCode3(condo) || '';
  const nome = String(condo.nome || condo.fantasia || `Condomínio #${condo.id}`).trim();

  try {
    const response = await queuedSuperlogicaFetch(url, {
      method: 'GET',
      headers: getProxyHeaders(accessToken),
      signal,
    });

    const text = await response.text();
    let data: any = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }

    if (!response.ok) {
      const msg =
        (data && (data.error || data.message || data.msg)) || `Erro HTTP ${response.status}`;
      return {
        idCondominio: condo.id,
        codigo,
        nome,
        agencias: [],
        totalContasAtivas: 0,
        error: String(msg),
      };
    }

    const rawObjects = extractRawContaObjects(data);
    const { agencias, totalContasAtivas } = groupActiveContasByAgencia(rawObjects);

    return {
      idCondominio: condo.id,
      codigo,
      nome,
      agencias,
      totalContasAtivas,
    };
  } catch (err: any) {
    if (err?.name === 'AbortError' || signal?.aborted) {
      throw err;
    }
    return {
      idCondominio: condo.id,
      codigo,
      nome,
      agencias: [],
      totalContasAtivas: 0,
      error: err?.message || 'Falha de conexão ao consultar contas bancárias.',
    };
  }
}

/**
 * Consulta as contas bancárias ATIVAS (somente agência e conta, sem saldos)
 * de todos os condomínios oficiais em paralelo controlado via fila global da Superlógica.
 */
export async function fetchContasBancariasAtivasPorCondominio(
  accessToken: string,
  condominios: CondominioItem[],
  options: FetchContasBancariasAtivasOptions = {}
): Promise<CondominioContasBancariasReportItem[]> {
  const { signal, concurrency = 3, onProgress, onPartialData } = options;

  const targetCondos = sortCondominiosByClientCode(
    (condominios || []).filter((c) => c && c.id && c.id !== '-1' && !isTestCondominio888(c))
  );

  const total = targetCondos.length;
  if (total === 0) {
    onProgress?.(0, 0);
    return [];
  }

  const results: Array<CondominioContasBancariasReportItem | undefined> = new Array(total);
  let nextIndex = 0;
  let completed = 0;
  let lastPartialEmitAt = 0;

  const emitPartial = (force = false) => {
    if (!onPartialData) return;
    const now = Date.now();
    if (!force && now - lastPartialEmitAt < 180) return;
    lastPartialEmitAt = now;
    const snapshot = results.filter(Boolean) as CondominioContasBancariasReportItem[];
    onPartialData(snapshot);
  };

  const workerCount = Math.max(1, Math.min(concurrency, total));

  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      if (signal?.aborted) return;
      const idx = nextIndex++;
      if (idx >= total) return;

      const condo = targetCondos[idx];
      const item = await fetchActiveContasForCondominio(accessToken, condo, signal);
      if (signal?.aborted) return;

      results[idx] = item;
      completed += 1;
      onProgress?.(completed, total, item.nome);
      emitPartial(completed === total);
    }
  });

  await Promise.all(workers);

  if (signal?.aborted) {
    const abortErr = new Error('Consulta cancelada.');
    abortErr.name = 'AbortError';
    throw abortErr;
  }

  return results.filter(Boolean) as CondominioContasBancariasReportItem[];
}

function formatDateTimeBR(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} às ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

function formatFileDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Gera o PDF organizado por condomínio contendo apenas contas bancárias ativas
 * (Agência e Conta, sem saldos e sem repetir a agência para múltiplas contas na mesma agência).
 */
export function exportContasBancariasAtivasPdf(
  items: CondominioContasBancariasReportItem[],
  options: ExportContasBancariasPdfOptions = {}
): void {
  const { includeEmptyCondominios = false, generatedAt = new Date() } = options;

  const filtered = (items || []).filter((it) =>
    includeEmptyCondominios ? true : it.totalContasAtivas > 0
  );

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = doc.internal.pageSize.getWidth(); // 210mm
  const pageHeight = doc.internal.pageSize.getHeight(); // 297mm
  const marginX = 14;
  const contentWidth = pageWidth - marginX * 2; // 182mm
  const bottomLimitY = pageHeight - 16;

  // Definição das colunas (soma = 182mm)
  const colCondoX = marginX + 2.5;
  const colCondoW = 97;
  const colAgenciaX = marginX + 102;
  const colAgenciaW = 30;
  const colContaX = marginX + 134;
  const colContaW = 46;

  const totalCondominios = filtered.length;
  const totalContas = filtered.reduce((sum, it) => sum + it.totalContasAtivas, 0);

  const drawReportHeader = (isFirstPage: boolean): number => {
    let y = 14;

    if (isFirstPage) {
      // Faixa superior clean em azul-marinho escuro
      doc.setFillColor(15, 23, 42);
      doc.roundedRect(marginX, y, contentWidth, 21, 2, 2, 'F');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(13);
      doc.setTextColor(255, 255, 255);
      doc.text('Relatório de Contas Bancárias Ativas', marginX + 5, y + 8.5);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(203, 213, 225);
      doc.text(
        `Numeração por Condomínio (Agência e Conta)  •  Gerado em ${formatDateTimeBR(generatedAt)}`,
        marginX + 5,
        y + 15.2
      );

      // Resumo discreto alinhado à direita
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(226, 232, 240);
      const summaryText = `${totalCondominios} condomínio${
        totalCondominios === 1 ? '' : 's'
      }  •  ${totalContas} conta${totalContas === 1 ? '' : 's'} ativa${
        totalContas === 1 ? '' : 's'
      }`;
      doc.text(summaryText, pageWidth - marginX - 5, y + 8.5, { align: 'right' });

      y += 26;
    } else {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.setTextColor(30, 41, 59);
      doc.text('Relatório de Contas Bancárias Ativas (continuação)', marginX, y + 3);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      doc.text(formatDateTimeBR(generatedAt), pageWidth - marginX, y + 3, { align: 'right' });

      y += 8;
    }

    // Cabeçalho da tabela
    doc.setFillColor(241, 245, 249);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.25);
    doc.rect(marginX, y, contentWidth, 7.5, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.8);
    doc.setTextColor(51, 65, 85);
    doc.text('CONDOMÍNIO', colCondoX, y + 5);
    doc.text('AGÊNCIA', colAgenciaX, y + 5);
    doc.text('CONTA(S)', colContaX, y + 5);

    return y + 7.5;
  };

  let cursorY = drawReportHeader(true);

  if (filtered.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(9.5);
    doc.setTextColor(100, 116, 139);
    doc.text('Nenhuma conta bancária ativa encontrada para os critérios selecionados.', marginX + 3, cursorY + 10);
  } else {
    const lineHeight = 4.5;
    const groupGap = 2.0;
    const padTop = 3.2;
    const padBottom = 3.2;

    filtered.forEach((condo, condoIdx) => {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.8);
      const condoLines = doc.splitTextToSize(condo.nome, colCondoW - 2) as string[];
      const condoTextHeight = condoLines.length * lineHeight;

      // Calcula altura da coluna direita (agências agrupadas sem repetir agência)
      let rightHeight = 0;
      const preparedGroups: Array<{ agenciaLines: string[]; contaLines: string[]; height: number }> = [];

      if (condo.agencias.length === 0) {
        rightHeight = lineHeight;
      } else {
        condo.agencias.forEach((grupo, gIdx) => {
          doc.setFont('courier', 'bold');
          doc.setFontSize(8.6);
          const agLines = doc.splitTextToSize(grupo.agencia, colAgenciaW - 2) as string[];

          doc.setFont('courier', 'normal');
          doc.setFontSize(8.6);
          const contaLines: string[] = [];
          for (const conta of grupo.contas) {
            const wrapped = doc.splitTextToSize(conta, colContaW - 2) as string[];
            contaLines.push(...wrapped);
          }

          const gHeight = Math.max(agLines.length, contaLines.length) * lineHeight;
          preparedGroups.push({ agenciaLines: agLines, contaLines, height: gHeight });
          rightHeight += gHeight + (gIdx > 0 ? groupGap : 0);
        });
      }

      const blockHeight = padTop + Math.max(condoTextHeight, rightHeight) + padBottom;

      // Quebra de página antes do bloco para não partir o condomínio no meio
      if (cursorY + blockHeight > bottomLimitY && cursorY > 45) {
        doc.addPage();
        cursorY = drawReportHeader(false);
      }

      // Fundo alternado discreto por condomínio
      if (condoIdx % 2 === 1) {
        doc.setFillColor(248, 250, 252);
        doc.rect(marginX, cursorY, contentWidth, blockHeight, 'F');
      }

      // Nome do condomínio (Coluna 1)
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.8);
      doc.setTextColor(15, 23, 42);
      condoLines.forEach((line, lIdx) => {
        doc.text(line, colCondoX, cursorY + padTop + 3.1 + lIdx * lineHeight);
      });

      // Agências e Contas (Colunas 2 e 3)
      if (preparedGroups.length === 0) {
        doc.setFont('helvetica', 'italic');
        doc.setFontSize(8.2);
        doc.setTextColor(148, 163, 184);
        doc.text(
          condo.error ? 'Erro ao consultar contas' : 'Sem contas bancárias ativas',
          colAgenciaX,
          cursorY + padTop + 3.1
        );
      } else {
        let groupY = cursorY + padTop;
        preparedGroups.forEach((grp, gIdx) => {
          if (gIdx > 0) {
            // Linha divisória suave entre agências diferentes do mesmo condomínio
            doc.setDrawColor(226, 232, 240);
            doc.setLineWidth(0.18);
            doc.line(colAgenciaX, groupY - groupGap / 2, marginX + contentWidth - 2, groupY - groupGap / 2);
          }

          // Agência exibida APENAS UMA VEZ para todas as contas do mesmo grupo
          doc.setFont('courier', 'bold');
          doc.setFontSize(8.6);
          doc.setTextColor(30, 41, 59);
          grp.agenciaLines.forEach((agLine, lIdx) => {
            doc.text(agLine, colAgenciaX, groupY + 3.1 + lIdx * lineHeight);
          });

          // Contas listadas abaixo/ao lado sem repetir a agência
          doc.setFont('courier', 'normal');
          doc.setFontSize(8.6);
          doc.setTextColor(15, 23, 42);
          grp.contaLines.forEach((cLine, lIdx) => {
            doc.text(cLine, colContaX, groupY + 3.1 + lIdx * lineHeight);
          });

          groupY += grp.height + groupGap;
        });
      }

      // Borda inferior do bloco do condomínio
      cursorY += blockHeight;
      doc.setDrawColor(226, 232, 240);
      doc.setLineWidth(0.25);
      doc.line(marginX, cursorY, marginX + contentWidth, cursorY);
    });
  }

  // Rodapé com paginação em todas as páginas
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.2);
    doc.line(marginX, pageHeight - 12, pageWidth - marginX, pageHeight - 12);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text('Relatório de Contas Bancárias Ativas • Agência e Conta', marginX, pageHeight - 8);
    doc.text(`Página ${p} de ${totalPages}`, pageWidth - marginX, pageHeight - 8, {
      align: 'right',
    });
  }

  doc.save(`Contas_Bancarias_Ativas_${formatFileDate(generatedAt)}.pdf`);
}
