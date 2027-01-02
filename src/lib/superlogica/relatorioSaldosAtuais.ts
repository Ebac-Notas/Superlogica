import { getEdgeFunctionUrl } from '../supabase';
import { queuedSuperlogicaFetch as fetch } from '../superlogicaQueue';
import {
  CondominioItem,
  SaldoContaBancariaLinha,
  SaldoGrupoLinha,
  SaldosAtuaisTabelaResumo,
  SaldosAtuaisTentativaDiagnostico,
  SaldosAtuaisResultado,
} from '../../types';
import { normalizeSearchText } from '../stringUtils';
import { getSuperlogicaHeaders } from './core';
import { resolveCondominioClosingDateIso } from './condominios';

// ============================================================================
// RELATÓRIO DE SALDOS ATUAIS (RESUMO FINANCEIRO — PADRÃO W016B)
// Consulta real na API Superlógica:
//  1) Último fechamento contábil do condomínio (condominios/get?comDataFechamento=1)
//  2) Relatório nativo W016B (relatorios/id/016B) + W015A Resumo Financeiro
//  3) Extrato bancário por conta (contabancos/index + caixa?semSaldoInicial=0)
//  4) Movimentações liquidadas por Grupo de Saldo (cobranca/index + despesas)
//     para apuração de previsão de saldos atuais (último fechamento -> hoje).
// ============================================================================
export interface FetchSaldosAtuaisOptions {
  condominio: CondominioItem;
  modo: 'periodo_fechado' | 'previsao_atual';
  dataInicioIso?: string;
  dataFimIso?: string;
  dataAlvoIso?: string; // usado em previsao_atual (padrão: hoje)
  signal?: AbortSignal;
  onProgress?: (msg: string) => void;
}

export async function fetchSaldosAtuaisCondominio(
  accessToken: string,
  options: FetchSaldosAtuaisOptions
): Promise<SaldosAtuaisResultado> {
  const { condominio, modo, signal, onProgress } = options;
  const idCond = String(condominio.id || '').trim();
  const baseUrl = getEdgeFunctionUrl();

  const pad2 = (n: number) => String(n).padStart(2, '0');
  const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
  const toIso = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const isoToBr = (iso: string) => {
    const [y, m, d] = String(iso || '').split('-');
    return y && m && d ? `${d}/${m}/${y}` : iso;
  };
  const isoToUs = (iso: string) => {
    const [y, m, d] = String(iso || '').split('-');
    return y && m && d ? `${m}/${d}/${y}` : iso;
  };
  const addDaysIso = (iso: string, days: number): string => {
    const [y, m, d] = iso.split('-').map(Number);
    const dt = new Date(y, (m || 1) - 1, (d || 1) + days);
    return toIso(dt);
  };
  const normTxt = (t: any) =>
    String(t || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();

  const parseNum = (v: any): number => {
    if (v === null || v === undefined || v === '') return 0;
    if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
    let s = String(v).replace(/R\$/gi, '').replace(/\u00a0/g, ' ').trim();
    if (!s) return 0;
    const isParenNeg = /^\(.*\)$/.test(s);
    if (isParenNeg) s = s.slice(1, -1).trim();
    const isTrailingNeg = s.endsWith('-');
    if (isTrailingNeg) s = s.slice(0, -1).trim();
    const clean = s.replace(/\s+/g, '');
    let num = 0;
    if (clean.includes(',') && clean.includes('.')) {
      num =
        clean.lastIndexOf(',') > clean.lastIndexOf('.')
          ? parseFloat(clean.replace(/\./g, '').replace(',', '.'))
          : parseFloat(clean.replace(/,/g, ''));
    } else if (clean.includes(',')) {
      num = parseFloat(clean.replace(',', '.'));
    } else {
      num = parseFloat(clean.replace(/[^0-9.-]/g, ''));
    }
    if (!Number.isFinite(num)) return 0;
    return isParenNeg || isTrailingNeg ? -Math.abs(num) : num;
  };

  const parseDateIso = (raw: any): string | null => {
    const s = String(raw || '').trim();
    if (!s) return null;
    const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
    const sl = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (sl) {
      const a = parseInt(sl[1], 10);
      const b = parseInt(sl[2], 10);
      const y = sl[3];
      if (a > 12) return `${y}-${pad2(b)}-${pad2(a)}`;
      if (b > 12) return `${y}-${pad2(a)}-${pad2(b)}`;
      return `${y}-${pad2(a)}-${pad2(b)}`;
    }
    return null;
  };

  const extractArr = (data: any): any[] => {
    if (!data) return [];
    if (Array.isArray(data)) return data;
    if (Array.isArray(data.data)) return data.data;
    if (Array.isArray(data.itens)) return data.itens;
    if (Array.isArray(data.cobrancas)) return data.cobrancas;
    if (Array.isArray(data.despesas)) return data.despesas;
    if (typeof data === 'object') {
      const vals = Object.values(data).filter((v) => v && typeof v === 'object' && !Array.isArray(v));
      if (vals.length > 0 && !data.status && !data.error) return vals;
    }
    return [];
  };

  const sumContas = (contas: SaldoContaBancariaLinha[]) => ({
    saldoAnterior: round2(contas.reduce((a, c) => a + c.saldoAnterior, 0)),
    creditos: round2(contas.reduce((a, c) => a + c.creditos, 0)),
    debitos: round2(contas.reduce((a, c) => a + Math.abs(c.debitos), 0)),
    saldoFinal: round2(contas.reduce((a, c) => a + c.saldoFinal, 0)),
  });

  const sumGrupos = (grupos: SaldoGrupoLinha[]) => ({
    saldoAnterior: round2(grupos.reduce((a, g) => a + g.saldoAnterior, 0)),
    creditos: round2(grupos.reduce((a, g) => a + g.creditos, 0)),
    debitos: round2(grupos.reduce((a, g) => a + Math.abs(g.debitos), 0)),
    saldoFinal: round2(grupos.reduce((a, g) => a + g.saldoFinal, 0)),
  });

  const normalizeGrupoMeta = (rawName: string, rawId?: string): { id: string; nome: string } | null => {
    const id = String(rawId || '').trim();
    const s = normTxt(rawName);
    if (id === '2' || s === 'extraordinario' || s.includes('extraordinari') || s.includes('taxa extra')) {
      return { id: '2', nome: 'Extraordinário' };
    }
    if (id === '3' || s.includes('fundo de reserva') || s.includes('fundo reserva')) {
      return { id: '3', nome: 'Fundo de Reserva' };
    }
    if (id === '1' || s === 'ordinario' || (!s.includes('extraordinari') && s.includes('ordinari'))) {
      return { id: '1', nome: 'Ordinário' };
    }
    return null;
  };

  const fetchRaw = async (
    url: string
  ): Promise<{ ok: boolean; status: number; contentType: string; text: string; json: any }> => {
    if (signal?.aborted) throw new DOMException('Consulta cancelada.', 'AbortError');
    const res = await fetch(url, {
      method: 'GET',
      headers: getSuperlogicaHeaders(accessToken),
      signal,
    });
    const contentType = res.headers.get('content-type') || '';
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { ok: res.ok, status: res.status, contentType, text, json };
  };

  const parseResumoFromHtml = (
    html: string
  ): { contas: SaldoContaBancariaLinha[]; grupos: SaldoGrupoLinha[] } => {
    const contas: SaldoContaBancariaLinha[] = [];
    const grupos: SaldoGrupoLinha[] = [];
    if (!html || typeof DOMParser === 'undefined') return { contas, grupos };
    try {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const tables = Array.from(doc.querySelectorAll('table'));
      for (const table of tables) {
        const trs = Array.from(table.querySelectorAll('tr'));
        let mode: 'none' | 'contas' | 'grupos' = 'none';
        for (const tr of trs) {
          const cells = Array.from(tr.querySelectorAll('th, td')).map((el) =>
            (el.textContent || '').replace(/\s+/g, ' ').trim()
          );
          if (cells.length < 4) continue;
          const c0 = normTxt(cells[0]);
          const rowJoined = normTxt(cells.join(' '));
          if (rowJoined.includes('saldo ant') && (rowJoined.includes('creditos') || rowJoined.includes('debitos'))) {
            if (c0.includes('grupo')) mode = 'grupos';
            else if (c0.includes('conta')) mode = 'contas';
            continue;
          }
          if (c0 === 'saldo final' || c0 === 'total' || c0.startsWith('total ')) {
            mode = 'none';
            continue;
          }
          if (mode === 'none') continue;
          const nums = cells.slice(1).map((c) => parseNum(c));
          if (nums.length >= 4) {
            const saldoAnterior = round2(nums[0]);
            const creditos = round2(Math.abs(nums[1]));
            const debitos = round2(Math.abs(nums[2]));
            const saldoFinal = round2(nums[3]);
            if (mode === 'contas') {
              contas.push({ nome: cells[0], saldoAnterior, creditos, debitos, saldoFinal });
            } else {
              const gm = normalizeGrupoMeta(cells[0]);
              grupos.push({
                idGrupo: gm?.id || String(grupos.length + 1),
                nome: gm?.nome || cells[0],
                saldoAnterior,
                creditos,
                debitos,
                saldoFinal,
              });
            }
          }
        }
      }
    } catch {
      // ignore HTML parse errors
    }
    return { contas, grupos };
  };

  const parseResumoFromJson = (
    payload: any
  ): { contas: SaldoContaBancariaLinha[]; grupos: SaldoGrupoLinha[] } => {
    const contas: SaldoContaBancariaLinha[] = [];
    const grupos: SaldoGrupoLinha[] = [];
    if (!payload || typeof payload !== 'object') return { contas, grupos };

    const seenContas = new Set<string>();
    const seenGrupos = new Set<string>();

    const extractRowNumbers = (obj: any) => {
      const saldoAnt = parseNum(
        obj.vl_saldoanterior ??
          obj.vl_saldo_anterior ??
          obj.saldo_anterior ??
          obj.saldoAnterior ??
          obj.saldo_ant ??
          obj.VL_SALDOANTERIOR ??
          obj.VL_SALDO_ANTERIOR ??
          obj.saldoInicial ??
          obj.saldo_inicial ??
          0
      );
      const creditos = Math.abs(
        parseNum(
          obj.vl_creditos ??
            obj.vl_credito ??
            obj.creditos ??
            obj.credito ??
            obj.VL_CREDITOS ??
            obj.VL_CREDITO ??
            obj.receitas ??
            obj.vl_receitas ??
            obj.entradas ??
            0
        )
      );
      const debitos = Math.abs(
        parseNum(
          obj.vl_debitos ??
            obj.vl_debito ??
            obj.debitos ??
            obj.debito ??
            obj.VL_DEBITOS ??
            obj.VL_DEBITO ??
            obj.despesas ??
            obj.vl_despesas ??
            obj.saidas ??
            0
        )
      );
      const rawFinal =
        obj.vl_saldofinal ??
        obj.vl_saldo_final ??
        obj.saldo_final ??
        obj.saldoFinal ??
        obj.VL_SALDOFINAL ??
        obj.VL_SALDO_FINAL ??
        obj.saldo ??
        obj.vl_saldo;
      const saldoFinal =
        rawFinal !== undefined && rawFinal !== null && String(rawFinal).trim() !== ''
          ? parseNum(rawFinal)
          : round2(saldoAnt + creditos - debitos);

      const hasNumericKey = [
        'vl_saldoanterior', 'vl_saldo_anterior', 'saldo_anterior', 'saldoAnterior', 'saldo_ant',
        'VL_SALDOANTERIOR', 'VL_SALDO_ANTERIOR', 'vl_saldofinal', 'vl_saldo_final', 'saldo_final',
        'saldoFinal', 'VL_SALDOFINAL', 'VL_SALDO_FINAL', 'vl_creditos', 'creditos', 'vl_debitos', 'debitos',
      ].some((k) => obj[k] !== undefined && obj[k] !== null && String(obj[k]).trim() !== '');

      return {
        hasNumericKey,
        saldoAnterior: round2(saldoAnt),
        creditos: round2(creditos),
        debitos: round2(debitos),
        saldoFinal: round2(saldoFinal),
      };
    };

    const visit = (node: any, parentKey = '', depth = 0) => {
      if (!node || depth > 7) return;
      if (typeof node === 'string') {
        if (node.includes('<table') || node.includes('<tr')) {
          const parsedHtml = parseResumoFromHtml(node);
          parsedHtml.contas.forEach((c) => {
            const k = normTxt(c.nome);
            if (!seenContas.has(k)) {
              seenContas.add(k);
              contas.push(c);
            }
          });
          parsedHtml.grupos.forEach((g) => {
            const k = normTxt(g.nome);
            if (!seenGrupos.has(k)) {
              seenGrupos.add(k);
              grupos.push(g);
            }
          });
        }
        return;
      }
      if (Array.isArray(node)) {
        for (const item of node) visit(item, parentKey, depth + 1);
        return;
      }
      if (typeof node !== 'object') return;

      const pKeyNorm = normTxt(parentKey);
      const label = String(
        node.st_nomegruposaldo_gs ??
          node.ST_NOMEGRUPOSALDO_GS ??
          node.st_grupo_saldo ??
          node.grupo_saldo ??
          node.st_descricao_cb ??
          node.ST_DESCRICAO_CB ??
          node.st_nome_cb ??
          node.st_conta_cb ??
          node.conta ??
          node.descricao ??
          node.nome ??
          node.st_descricao ??
          ''
      ).trim();

      const nums = extractRowNumbers(node);
      const isTotalRow = /^(saldo final|total|subtotal)$/i.test(normTxt(label));

      if (label && nums.hasNumericKey && !isTotalRow) {
        const gm = normalizeGrupoMeta(
          label,
          String(node.id_gruposaldo_gs ?? node.ID_GRUPOSALDO_GS ?? '')
        );
        const isGrupoContext =
          Boolean(node.id_gruposaldo_gs || node.ID_GRUPOSALDO_GS || node.st_nomegruposaldo_gs) ||
          pKeyNorm.includes('grupo') ||
          Boolean(gm && !pKeyNorm.includes('conta') && !node.id_contabanco_cb);

        if (isGrupoContext && gm) {
          if (!seenGrupos.has(gm.id)) {
            seenGrupos.add(gm.id);
            grupos.push({
              idGrupo: gm.id,
              nome: gm.nome,
              saldoAnterior: nums.saldoAnterior,
              creditos: nums.creditos,
              debitos: nums.debitos,
              saldoFinal: nums.saldoFinal,
            });
          }
        } else if (
          node.id_contabanco_cb ||
          node.ID_CONTABANCO_CB ||
          node.st_descricao_cb ||
          pKeyNorm.includes('conta') ||
          pKeyNorm.includes('banco')
        ) {
          const k = normTxt(label);
          if (!seenContas.has(k)) {
            seenContas.add(k);
            contas.push({
              idConta: String(node.id_contabanco_cb ?? node.ID_CONTABANCO_CB ?? '').trim() || undefined,
              nome: label,
              saldoAnterior: nums.saldoAnterior,
              creditos: nums.creditos,
              debitos: nums.debitos,
              saldoFinal: nums.saldoFinal,
            });
          }
        }
      }

      for (const [k, v] of Object.entries(node)) {
        if (v && (typeof v === 'object' || (typeof v === 'string' && v.includes('<table')))) {
          visit(v, k, depth + 1);
        }
      }
    };

    visit(payload, '', 0);
    grupos.sort((a, b) => Number(a.idGrupo || 99) - Number(b.idGrupo || 99));
    return { contas, grupos };
  };

  const fontesConsultadas: SaldosAtuaisTentativaDiagnostico[] = [];

  const parseResumoFromPdfBytes = async (
    pdfBytes: Uint8Array
  ): Promise<{ contas: SaldoContaBancariaLinha[]; grupos: SaldoGrupoLinha[]; sampleLines: string[] }> => {
    const contas: SaldoContaBancariaLinha[] = [];
    const grupos: SaldoGrupoLinha[] = [];
    const sampleLines: string[] = [];
    if (!pdfBytes || pdfBytes.length < 32) return { contas, grupos, sampleLines };

    try {
      const pdfjsLib = await import('pdfjs-dist');
      if (typeof window !== 'undefined' && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
        pdfjsLib.GlobalWorkerOptions.workerSrc = `${import.meta.env.BASE_URL}pdf.worker.min.mjs`;
      }

      const loadingTask = pdfjsLib.getDocument({ data: pdfBytes.slice() });
      const pdf = await loadingTask.promise;

      const allLines: string[] = [];
      for (let p = 1; p <= pdf.numPages; p++) {
        const page = await pdf.getPage(p);
        const textContent = await page.getTextContent();

        type Token = { x: number; y: number; text: string };
        const rowsByY: Array<{ y: number; tokens: Token[] }> = [];

        for (const item of textContent.items as any[]) {
          const str = String(item?.str || '').trim();
          if (!str) continue;
          const x = Number(item?.transform?.[4] ?? 0);
          const y = Number(item?.transform?.[5] ?? 0);

          let row = rowsByY.find((r) => Math.abs(r.y - y) <= 3.5);
          if (!row) {
            row = { y, tokens: [] };
            rowsByY.push(row);
          }
          row.tokens.push({ x, y, text: str });
        }

        rowsByY.sort((a, b) => b.y - a.y);
        for (const r of rowsByY) {
          r.tokens.sort((a, b) => a.x - b.x);
          const line = r.tokens.map((t) => t.text).join(' ').replace(/\s+/g, ' ').trim();
          if (line) allLines.push(line);
        }
      }

      for (const l of allLines.slice(0, 20)) sampleLines.push(l);
      if (allLines.length > 20) {
        for (const l of allLines.slice(-20)) sampleLines.push(l);
      }

      // Regex para capturar 4 colunas numéricas BR no final da linha:
      // ex: "Conta Principal 2.714,17 194.075,20 185.857,39 10.931,98"
      // ou  "Extraordinário (130.853,17) 38.347,32 60.716,29 (153.222,14)"
      const NUM_TOKEN = '\\(?-?\\d{1,3}(?:\\.\\d{3})*,\\d{2}\\)?';
      const FOUR_COL_RE = new RegExp(
        `^(.+?)\\s+(${NUM_TOKEN})\\s+(${NUM_TOKEN})\\s+(${NUM_TOKEN})\\s+(${NUM_TOKEN})$`
      );

      let mode: 'none' | 'contas' | 'grupos' = 'none';
      const seenContas = new Set<string>();
      const seenGrupos = new Set<string>();

      for (const line of allLines) {
        const nl = normTxt(line);
        if (nl.includes('saldo ant') && (nl.includes('creditos') || nl.includes('debitos'))) {
          if (
            nl.includes('grupos de saldo') ||
            nl.includes('grupo de saldo') ||
            nl.startsWith('grupos ') ||
            nl.startsWith('grupo ')
          ) {
            mode = 'grupos';
          } else if (nl.startsWith('conta') || nl.includes('conta saldo')) {
            mode = 'contas';
          }
          continue;
        }

        if (mode === 'none') continue;

        const m = line.match(FOUR_COL_RE);
        if (!m) {
          if (
            nl.startsWith('(*)') ||
            nl.includes('inclui transferencia') ||
            nl.startsWith('ebac -') ||
            nl.startsWith('www.') ||
            /^\d+\s+de\s+\d+$/.test(nl)
          ) {
            mode = 'none';
          } else if (
            !/\d{1,3},\d{2}/.test(line) &&
            line.length <= 60 &&
            !nl.startsWith('emitido em') &&
            !nl.startsWith('resumo financeiro') &&
            !nl.startsWith('de ')
          ) {
            if (mode === 'contas' && contas.length > 0) {
              contas[contas.length - 1].nome = `${contas[contas.length - 1].nome} ${line.trim()}`
                .replace(/\s+/g, ' ')
                .trim();
            } else if (mode === 'grupos' && grupos.length > 0) {
              grupos[grupos.length - 1].nome = `${grupos[grupos.length - 1].nome} ${line.trim()}`
                .replace(/\s+/g, ' ')
                .trim();
            }
          }
          continue;
        }

        const label = m[1].trim();
        const labelNorm = normTxt(label);
        if (labelNorm === 'saldo final' || labelNorm === 'total' || labelNorm.startsWith('total ')) {
          mode = 'none';
          continue;
        }

        const saldoAnterior = round2(parseNum(m[2]));
        const creditos = round2(Math.abs(parseNum(m[3])));
        const debitos = round2(Math.abs(parseNum(m[4])));
        const saldoFinal = round2(parseNum(m[5]));

        if (mode === 'contas') {
          if (!seenContas.has(labelNorm)) {
            seenContas.add(labelNorm);
            contas.push({ nome: label, saldoAnterior, creditos, debitos, saldoFinal });
          }
        } else if (mode === 'grupos') {
          const gm = normalizeGrupoMeta(label);
          const key = gm?.id || labelNorm;
          if (!seenGrupos.has(key)) {
            seenGrupos.add(key);
            grupos.push({
              idGrupo: gm?.id || String(grupos.length + 1),
              nome: gm?.nome || label,
              saldoAnterior,
              creditos,
              debitos,
              saldoFinal,
            });
          }
        }
      }

      grupos.sort((a, b) => Number(a.idGrupo || 99) - Number(b.idGrupo || 99));
      await loadingTask.destroy();
    } catch (err: any) {
      sampleLines.push(`PDF parse error: ${err?.message || String(err)}`);
    }

    return { contas, grupos, sampleLines };
  };

  const extractImpressaoInfo = (
    payload: any,
    rawText: string
  ): { idImpressao: string; linkExterno: string } => {
    let idImpressao = '';
    let linkExterno = '';

    const visit = (node: any, depth = 0) => {
      if (!node || depth > 6) return;
      if (typeof node === 'string') {
        const trimmed = node.trim();
        if (!linkExterno && /^https?:\/\//i.test(trimmed)) {
          linkExterno = trimmed;
        }
        return;
      }
      if (Array.isArray(node)) {
        for (const it of node) visit(it, depth + 1);
        return;
      }
      if (typeof node !== 'object') return;

      for (const [k, v] of Object.entries(node)) {
        const kl = k.toLowerCase();
        if (
          !idImpressao &&
          (kl === 'id_impressao' ||
            kl === 'id_impressao_fimp' ||
            kl === 'idimpressao' ||
            kl === 'idfimp') &&
          v !== null &&
          v !== undefined &&
          String(v).trim() !== ''
        ) {
          idImpressao = String(v).trim();
        }
        if (
          !linkExterno &&
          (kl === 'link_externo' ||
            kl === 'st_linkexterno_fimp' ||
            kl === 'link' ||
            kl === 'url' ||
            kl === 'url_pdf' ||
            kl === 'arquivo') &&
          typeof v === 'string' &&
          /^https?:\/\//i.test(v.trim())
        ) {
          linkExterno = v.trim();
        }
        if (v && typeof v === 'object') visit(v, depth + 1);
      }
    };

    if (payload) visit(payload, 0);

    if (!linkExterno && rawText) {
      const mUrl = rawText.match(/https?:\/\/[^\s"'<>\\]+/i);
      if (mUrl) linkExterno = mUrl[0].replace(/\\+/g, '');
    }
    if (!idImpressao && rawText && /^\s*"?\d{1,12}"?\s*$/.test(rawText)) {
      idImpressao = rawText.replace(/["\s]/g, '');
    }

    return { idImpressao, linkExterno };
  };

  const downloadPdfBytesFromUrl = async (
    pdfUrl: string
  ): Promise<{ bytes: Uint8Array | null; via: string; error?: string }> => {
    // 1) Tentativa direta no navegador (funciona quando o link S3/Superlógica permite CORS)
    try {
      const directRes = await fetch(pdfUrl, { method: 'GET', signal });
      if (directRes.ok) {
        const buf = new Uint8Array(await directRes.arrayBuffer());
        if (buf.length > 32 && buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46) {
          return { bytes: buf, via: 'direct' };
        }
      }
    } catch {
      // Provável restrição CORS -> cai para o proxy autenticado da Edge Function
    }

    // 2) Fallback via Edge Function (baixar_relatorio_pdf)
    try {
      const proxyRes = await fetch(`${baseUrl}?acao=baixar_relatorio_pdf`, {
        method: 'POST',
        headers: getSuperlogicaHeaders(accessToken),
        body: JSON.stringify({ acao: 'baixar_relatorio_pdf', url: pdfUrl }),
        signal,
      });
      const proxyJson = await proxyRes.json().catch(() => null);
      if (proxyRes.ok && proxyJson?.ok && typeof proxyJson?.base64 === 'string' && proxyJson.base64.length > 32) {
        const binStr = atob(proxyJson.base64);
        const bytes = new Uint8Array(binStr.length);
        for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
        return { bytes, via: 'edge_proxy' };
      }
      return {
        bytes: null,
        via: 'edge_proxy',
        error: proxyJson?.error || `HTTP ${proxyRes.status}`,
      };
    } catch (err: any) {
      return { bytes: null, via: 'edge_proxy', error: err?.message || 'Erro ao baixar PDF' };
    }
  };

  const parseDescricaoBrRange = (
    raw: string
  ): { startIso: string; endIso: string } | null => {
    const m = String(raw || '').match(
      /De\s+(\d{2})\/(\d{2})\/(\d{4})\s+at[eé]\s+(\d{2})\/(\d{2})\/(\d{4})/i
    );
    if (!m) return null;
    return {
      startIso: `${m[3]}-${m[2]}-${m[1]}`,
      endIso: `${m[6]}-${m[5]}-${m[4]}`,
    };
  };

  const extractDescricaoFimp = (payload: any): string => {
    let found = '';
    const visit = (node: any, depth = 0) => {
      if (!node || found || depth > 5) return;
      if (Array.isArray(node)) {
        for (const it of node) visit(it, depth + 1);
        return;
      }
      if (typeof node !== 'object') return;
      for (const [k, v] of Object.entries(node)) {
        const kl = k.toLowerCase();
        if (kl === 'st_descricao_fimp' && typeof v === 'string' && v.trim()) {
          found = v.trim();
          return;
        }
        if (v && typeof v === 'object') visit(v, depth + 1);
      }
    };
    visit(payload, 0);
    return found;
  };

  type NativeReportResult = SaldosAtuaisTabelaResumo & {
    pdfRange?: { startIso: string; endIso: string } | null;
  };

  const mergeNativeWithRange = (
    nativeRes: NativeReportResult | null,
    movRes: {
      contas: SaldoContaBancariaLinha[];
      grupos: SaldoGrupoLinha[];
    },
    reqStartIso: string,
    reqEndIso: string
  ): SaldosAtuaisTabelaResumo => {
    if (!nativeRes || (nativeRes.contas.length === 0 && nativeRes.gruposSaldo.length === 0)) {
      return {
        origem: 'Extrato Caixa + Cobranças/Despesas Liquidadas',
        contas: movRes.contas,
        totalContas: sumContas(movRes.contas),
        gruposSaldo: movRes.grupos,
        totalGrupos: sumGrupos(movRes.grupos),
      };
    }

    const r = nativeRes.pdfRange;
    const isExactRange = !r || (r.startIso === reqStartIso && r.endIso === reqEndIso);
    const hasNativeGrupos = nativeRes.gruposSaldo.length > 0;

    // Caso 1: W016B cobriu exatamente o período solicitado
    if (isExactRange) {
      const contasFinal =
        nativeRes.contas.length > 0
          ? nativeRes.contas.map((nc) => {
              const ncNorm = normTxt(nc.nome);
              const matched = movRes.contas.find((mc) => {
                const mcNorm = normTxt(mc.nome);
                return mcNorm === ncNorm || mcNorm.startsWith(ncNorm) || ncNorm.startsWith(mcNorm);
              });
              return matched ? { ...nc, idConta: matched.idConta, nome: matched.nome } : nc;
            })
          : movRes.contas;
      const gruposFinal = hasNativeGrupos ? nativeRes.gruposSaldo : movRes.grupos;
      return {
        origem: hasNativeGrupos
          ? nativeRes.origem
          : `${nativeRes.origem} (Contas) + Cobranças/Despesas (Grupos)`,
        contas: contasFinal,
        totalContas: sumContas(contasFinal),
        gruposSaldo: gruposFinal,
        totalGrupos: sumGrupos(gruposFinal),
      };
    }

    // Caso 2: W016B tem a mesma data inicial (ex.: 01/12 até 31/12) enquanto o usuário pediu até uma data específica (ex.: 01/12 até 01/12)
    // Aproveita o Saldo ant. oficial do W016B (100% conciliado) + movimentações estritamente filtradas até reqEndIso!
    if (r.startIso === reqStartIso) {
      const contasFinal = movRes.contas.length > 0 ? movRes.contas : nativeRes.contas;
      const movGruposById = new Map<string, SaldoGrupoLinha>();
      for (const g of movRes.grupos) movGruposById.set(g.idGrupo, g);

      const gruposFinal: SaldoGrupoLinha[] = hasNativeGrupos
        ? nativeRes.gruposSaldo.map((ng) => {
            const mg = movGruposById.get(ng.idGrupo);
            const saldoAnterior = round2(ng.saldoAnterior);
            const creditos = round2(mg?.creditos || 0);
            const debitos = round2(mg?.debitos || 0);
            return {
              idGrupo: ng.idGrupo,
              nome: ng.nome,
              saldoAnterior,
              creditos,
              debitos,
              saldoFinal: round2(saldoAnterior + creditos - debitos),
            };
          })
        : movRes.grupos;

      return {
        origem: hasNativeGrupos
          ? `${nativeRes.origem} (Saldo ant. Oficial + Movimentações até ${isoToBr(reqEndIso)})`
          : 'Extrato Caixa + Cobranças/Despesas Liquidadas',
        contas: contasFinal,
        totalContas: sumContas(contasFinal),
        gruposSaldo: gruposFinal,
        totalGrupos: sumGrupos(gruposFinal),
      };
    }

    // Caso 3: W016B retornou o mês imediatamente seguinte (ex.: 01/12 a 31/12) para consulta do mês fechado (01/11 a 30/11)
    // O Saldo ant. do dia seguinte (01/12) é exatamente o Saldo final de 30/11!
    // IMPORTANTE: só aplica a inversão quando o PDF oficial realmente trouxe a tabela "Grupos de saldo"!
    if (r.startIso === addDaysIso(reqEndIso, 1)) {
      const contasFinal = movRes.contas.length > 0 ? movRes.contas : nativeRes.contas;
      const movGruposById = new Map<string, SaldoGrupoLinha>();
      for (const g of movRes.grupos) movGruposById.set(g.idGrupo, g);

      const gruposFinal: SaldoGrupoLinha[] = hasNativeGrupos
        ? nativeRes.gruposSaldo.map((ng) => {
            const mg = movGruposById.get(ng.idGrupo);
            const saldoFinal = round2(ng.saldoAnterior);
            const creditos = round2(mg?.creditos || 0);
            const debitos = round2(mg?.debitos || 0);
            const saldoAnterior = round2(saldoFinal - creditos + debitos);
            return {
              idGrupo: ng.idGrupo,
              nome: ng.nome,
              saldoAnterior,
              creditos,
              debitos,
              saldoFinal,
            };
          })
        : movRes.grupos;

      return {
        origem: hasNativeGrupos
          ? `${nativeRes.origem} (Saldo Final Conciliado em ${isoToBr(reqEndIso)})`
          : 'Extrato Caixa + Cobranças/Despesas Liquidadas',
        contas: contasFinal,
        totalContas: sumContas(contasFinal),
        gruposSaldo: gruposFinal,
        totalGrupos: sumGrupos(gruposFinal),
      };
    }

    // Caso 4: Período diferente/incompatível — não mistura saldos de outro mês
    return {
      origem: 'Extrato Caixa + Cobranças/Despesas Liquidadas',
      contas: movRes.contas,
      totalContas: sumContas(movRes.contas),
      gruposSaldo: movRes.grupos,
      totalGrupos: sumGrupos(movRes.grupos),
    };
  };

  const querySingleReportPdf = async (
    reportId: string,
    reportLabel: string,
    extraParams: Record<string, string>,
    startIso: string,
    endIso: string,
    tagPrefix: string
  ): Promise<NativeReportResult | null> => {
    const dtIniBr = isoToBr(startIso);
    const dtFimBr = isoToBr(endIso);

    const qs = new URLSearchParams({
      acao: `relatorios/id/${reportId}`,
      ID_CONDOMINIO_COND: idCond,
      ...extraParams,
      render: 'pdf',
      getId: '1',
    });
    const reportPdfUrl = `${baseUrl}?${qs.toString()}`;

    try {
      const genRes = await fetchRaw(reportPdfUrl);
      let { idImpressao, linkExterno } = extractImpressaoInfo(genRes.json, genRes.text);
      let descricaoPeriodoFimp = extractDescricaoFimp(genRes.json);

      if (genRes.json && typeof genRes.json === 'object') {
        const directParsed = parseResumoFromJson(genRes.json);
        if (directParsed.contas.length > 0 || directParsed.grupos.length > 0) {
          fontesConsultadas.push({
            fonte: `${tagPrefix}${reportLabel} (JSON)`,
            url: reportPdfUrl.replace(baseUrl, ''),
            httpStatus: genRes.status,
            ok: genRes.ok,
            contentType: genRes.contentType,
            encontrouContas: directParsed.contas.length,
            encontrouGrupos: directParsed.grupos.length,
            totalSaldoFinalContas:
              directParsed.contas.length > 0 ? sumContas(directParsed.contas).saldoFinal : null,
            totalSaldoFinalGrupos:
              directParsed.grupos.length > 0 ? sumGrupos(directParsed.grupos).saldoFinal : null,
            resumo: `Período ${dtIniBr} a ${dtFimBr}`,
            amostraResposta: JSON.stringify(genRes.json).slice(0, 1400),
          });
          return {
            origem: `${tagPrefix}${reportLabel}`,
            contas: directParsed.contas,
            totalContas: sumContas(directParsed.contas),
            gruposSaldo: directParsed.grupos,
            totalGrupos: sumGrupos(directParsed.grupos),
            pdfRange: parseDescricaoBrRange(descricaoPeriodoFimp),
          };
        }
      }

      fontesConsultadas.push({
        fonte: `${tagPrefix}${reportLabel} (render=pdf&getId=1)`,
        url: reportPdfUrl.replace(baseUrl, ''),
        httpStatus: genRes.status,
        ok: genRes.ok,
        contentType: genRes.contentType,
        encontrouContas: 0,
        encontrouGrupos: 0,
        totalSaldoFinalContas: null,
        totalSaldoFinalGrupos: null,
        resumo: idImpressao
          ? `id_impressao=${idImpressao}${linkExterno ? ' (link direto)' : ''}`
          : `Período ${dtIniBr} a ${dtFimBr} (sem id_impressao)`,
        amostraResposta:
          genRes.json && typeof genRes.json === 'object'
            ? JSON.stringify(genRes.json).slice(0, 1400)
            : genRes.text.slice(0, 1400),
      });

      if (idImpressao && !linkExterno) {
        const impUrl = `${baseUrl}?acao=impressoes/post&FL_COMPARTILHAR=1&ID_IMPRESSAO_FIMP=${encodeURIComponent(idImpressao)}`;
        let lastImpRes: { ok: boolean; status: number; contentType: string; text: string; json: any } | null = null;
        for (let attempt = 1; attempt <= 3; attempt++) {
          if (attempt > 1) {
            await new Promise((r) => setTimeout(r, 750));
          }
          lastImpRes = await fetchRaw(impUrl);
          const info = extractImpressaoInfo(lastImpRes.json, lastImpRes.text);
          if (!descricaoPeriodoFimp) {
            descricaoPeriodoFimp = extractDescricaoFimp(lastImpRes.json);
          }
          if (info.linkExterno) {
            linkExterno = info.linkExterno;
            break;
          }
        }
        fontesConsultadas.push({
          fonte: `${tagPrefix}Fila de Impressão ${reportLabel} (impressoes/post)`,
          url: impUrl.replace(baseUrl, ''),
          httpStatus: lastImpRes?.status || 0,
          ok: Boolean(lastImpRes?.ok),
          contentType: lastImpRes?.contentType || '',
          encontrouContas: 0,
          encontrouGrupos: 0,
          totalSaldoFinalContas: null,
          totalSaldoFinalGrupos: null,
          resumo: linkExterno
            ? `PDF liberado${descricaoPeriodoFimp ? ` (${descricaoPeriodoFimp})` : ''}`
            : `Sem link_externo para id_impressao=${idImpressao}`,
          amostraResposta:
            lastImpRes?.json && typeof lastImpRes.json === 'object'
              ? JSON.stringify(lastImpRes.json).slice(0, 1400)
              : (lastImpRes?.text || '').slice(0, 1400),
        });
      }

      if (linkExterno) {
        const dl = await downloadPdfBytesFromUrl(linkExterno);
        if (dl.bytes) {
          const parsedPdf = await parseResumoFromPdfBytes(dl.bytes);
          let pdfRange = parseDescricaoBrRange(descricaoPeriodoFimp);
          if (!pdfRange) {
            for (const line of parsedPdf.sampleLines) {
              const found = parseDescricaoBrRange(line);
              if (found) {
                pdfRange = found;
                break;
              }
            }
          }
          const totC = parsedPdf.contas.length > 0 ? sumContas(parsedPdf.contas).saldoFinal : null;
          const totG = parsedPdf.grupos.length > 0 ? sumGrupos(parsedPdf.grupos).saldoFinal : null;
          fontesConsultadas.push({
            fonte: `${tagPrefix}Leitura PDF Oficial ${reportLabel} (${dl.via})`,
            url: linkExterno.slice(0, 140),
            httpStatus: 200,
            ok: true,
            contentType: 'application/pdf',
            encontrouContas: parsedPdf.contas.length,
            encontrouGrupos: parsedPdf.grupos.length,
            totalSaldoFinalContas: totC,
            totalSaldoFinalGrupos: totG,
            resumo: `${parsedPdf.contas.length} contas • ${parsedPdf.grupos.length} grupos${pdfRange ? ` • PDF: ${isoToBr(pdfRange.startIso)} a ${isoToBr(pdfRange.endIso)}` : ''}`,
            amostraResposta: parsedPdf.sampleLines.slice(0, 35),
          });
          if (parsedPdf.contas.length > 0 || parsedPdf.grupos.length > 0) {
            return {
              origem: `${tagPrefix}${reportLabel} Superlógica`,
              contas: parsedPdf.contas,
              totalContas: sumContas(parsedPdf.contas),
              gruposSaldo: parsedPdf.grupos,
              totalGrupos: sumGrupos(parsedPdf.grupos),
              pdfRange,
            };
          }
        } else {
          fontesConsultadas.push({
            fonte: `${tagPrefix}Download PDF Oficial ${reportLabel}`,
            url: linkExterno.slice(0, 140),
            httpStatus: 0,
            ok: false,
            contentType: '',
            encontrouContas: 0,
            encontrouGrupos: 0,
            totalSaldoFinalContas: null,
            totalSaldoFinalGrupos: null,
            resumo: `Não foi possível baixar o PDF (${dl.via}): ${dl.error || 'erro desconhecido'}`,
          });
        }
      }
    } catch (err: any) {
      fontesConsultadas.push({
        fonte: `${tagPrefix}${reportLabel} (render=pdf&getId=1)`,
        url: reportPdfUrl.replace(baseUrl, ''),
        httpStatus: 0,
        ok: false,
        contentType: '',
        encontrouContas: 0,
        encontrouGrupos: 0,
        totalSaldoFinalContas: null,
        totalSaldoFinalGrupos: null,
        resumo: err?.message || 'Erro de rede',
      });
    }

    return null;
  };

  const queryNativeReportsForRange = async (
    startIso: string,
    endIso: string,
    tagPrefix: string
  ): Promise<NativeReportResult | null> => {
    const dtIniUs = isoToUs(startIso);
    const dtFimUs = isoToUs(endIso);
    const official016bParams: Record<string, string> = {
      // Parâmetros oficiais capturados do relatório 016B (Resumo Financeiro) na Superlógica
      // MOSTRAR_SALDO_POR=1 habilita a tabela "Grupos de saldo" com Saldo ant. conciliado
      PERIODO: 'selecionar',
      PERIODO_INICIO: dtIniUs,
      PERIODO_FIM: dtFimUs,
      MOSTRAR_SALDO_POR: '1',
      DETALHAR_TRANSFERENCIAS: '0',
      LAYOUT_HORIZONTAL: '0',
      ORIENTACAO: '0',
    };

    // Consulta o relatório oficial W016B (Resumo Financeiro) para o período solicitado
    return await querySingleReportPdf(
      '016B',
      'W016B Oficial',
      official016bParams,
      startIso,
      endIso,
      tagPrefix
    );
  };

  const queryCaixaAndMovimentosForRange = async (
    startIso: string,
    endIso: string,
    tagPrefix: string
  ): Promise<{
    contas: SaldoContaBancariaLinha[];
    grupos: SaldoGrupoLinha[];
    cobrancasNoPeriodo: number;
    despesasNoPeriodo: number;
    caixaLancamentosNoPeriodo: number;
  }> => {
    const dtIniUs = isoToUs(startIso);
    const dtFimUs = isoToUs(endIso);
    const inRange = (raw: any) => {
      const iso = parseDateIso(raw);
      return Boolean(iso && iso >= startIso && iso <= endIso);
    };

    // 1) Contas bancárias + Cobranças liquidadas + Despesas liquidadas em paralelo
    const [bancosRes, cobResPages, despResPages] = await Promise.all([
      fetchRaw(
        `${baseUrl}?acao=contabancos/index&idCondominio=${encodeURIComponent(idCond)}&exibirContasAtivas=1&exibirContasFechadas=1`
      ).catch(() => null),
      (async () => {
        const map = new Map<string, any>();
        for (let page = 1; page <= 12; page++) {
          const q = new URLSearchParams({
            acao: 'cobranca/index',
            idCondominio: idCond,
            status: 'liquidadas',
            filtrarpor: 'liquidacao',
            dtInicio: dtIniUs,
            dtFim: dtFimUs,
            comDadosDasContasEReceitas: '1',
            comComposicoes: '1',
            itensPorPagina: '50',
            pagina: String(page),
          });
          const r = await fetchRaw(`${baseUrl}?${q.toString()}`).catch(() => null);
          if (!r || !r.ok) break;
          const list = extractArr(r.json);
          if (list.length === 0) break;
          let added = 0;
          for (const it of list) {
            const k = String(it.id_recebimento_recb ?? it.ID_RECEBIMENTO_RECB ?? `${page}_${added}`);
            if (!map.has(k)) {
              map.set(k, it);
              added++;
            }
          }
          if (list.length < 50 || added === 0) break;
        }
        return map;
      })(),
      (async () => {
        const listAll: any[] = [];
        const seen = new Set<string>();
        for (let page = 1; page <= 12; page++) {
          const q = new URLSearchParams({
            acao: 'despesas',
            idCondominio: idCond,
            comStatus: 'liquidadas',
            filtrarpor: 'liquidacao',
            dtInicio: dtIniUs,
            dtFim: dtFimUs,
            itensPorPagina: '50',
            pagina: String(page),
          });
          const r = await fetchRaw(`${baseUrl}?${q.toString()}`).catch(() => null);
          if (!r || !r.ok) break;
          const list = extractArr(r.json);
          if (list.length === 0) break;
          let added = 0;
          for (const d of list) {
            const k = String(d.id_despesa_des ?? d.id_parcela_pdes ?? `${page}_${added}`);
            if (!seen.has(k)) {
              seen.add(k);
              listAll.push(d);
              added++;
            }
          }
          if (list.length < 50 || added === 0) break;
        }
        return listAll;
      })(),
    ]);

    const rawBancos = bancosRes?.ok ? extractArr(bancosRes.json) : [];
    const contas: SaldoContaBancariaLinha[] = [];
    let caixaLancamentosNoPeriodo = 0;

    // 2) Consulta `caixa` por conta bancária (documentação oficial: semSaldoInicial=0)
    const caixaPerBank = await Promise.all(
      rawBancos.map(async (b: any) => {
        const idCb = String(b.id_contabanco_cb ?? b.ID_CONTABANCO_CB ?? b.id ?? '').trim();
        const nomeCb =
          String(b.st_descricao_cb ?? b.ST_DESCRICAO_CB ?? b.st_nome_cb ?? b.descricao ?? '').trim() ||
          `Conta ${idCb}`;
        if (!idCb) return null;
        const urlCaixa =
          `${baseUrl}?acao=caixa&idCondominio=${encodeURIComponent(idCond)}` +
          `&dtInicio=${encodeURIComponent(dtIniUs)}` +
          `&dtFim=${encodeURIComponent(dtFimUs)}` +
          `&tipoFiltroData=periodo&idContaBancaria=${encodeURIComponent(idCb)}&semSaldoInicial=0`;
        const r = await fetchRaw(urlCaixa).catch(() => null);
        return { idCb, nomeCb, urlCaixa, res: r };
      })
    );

    const sampleCaixaRows: any[] = [];
    for (const entry of caixaPerBank) {
      if (!entry || !entry.res || !entry.res.ok) continue;
      const rows = extractArr(entry.res.json);
      let saldoAnterior = 0;
      let hasSaldoAnt = false;
      let creditos = 0;
      let debitos = 0;
      let lastRunningBalance: number | null = null;

      for (const row of rows) {
        if (sampleCaixaRows.length < 6) sampleCaixaRows.push(row);
        const hist = normTxt(
          row.st_historico_mov ?? row.st_descricao_mov ?? row.historico ?? row.descricao ?? row.st_conta_cont ?? ''
        );
        const hasSaldoInicialField =
          (row.saldoinicialconta !== undefined &&
            row.saldoinicialconta !== null &&
            String(row.saldoinicialconta).trim() !== '') ||
          (row.SALDOINICIALCONTA !== undefined &&
            row.SALDOINICIALCONTA !== null &&
            String(row.SALDOINICIALCONTA).trim() !== '');
        const isSaldoAntRow =
          hasSaldoInicialField ||
          String(row.fl_origem_mov ?? row.FL_ORIGEM_MOV ?? '') === '5' ||
          hist.includes('saldo anterior') ||
          hist.includes('saldo inicial');

        if (isSaldoAntRow) {
          const sa = parseNum(
            row.saldoinicialconta ??
              row.SALDOINICIALCONTA ??
              row.vl_saldoinicial_cb ??
              row.vl_saldo_mov ??
              row.vl_saldo ??
              row.saldo ??
              row.vl_valor_mov ??
              row.vl_credito ??
              0
          );
          saldoAnterior = round2(sa);
          hasSaldoAnt = true;
          continue;
        }
        const dtMov = row.dt_movimento_mov ?? row.dt_data_mov ?? row.dt_liquidacao ?? row.data ?? '';
        if (dtMov && !inRange(dtMov)) continue;

        const rawCred = parseNum(row.vl_credito_mov ?? row.vl_credito ?? row.credito ?? 0);
        const rawDeb = parseNum(row.vl_debito_mov ?? row.vl_debito ?? row.debito ?? 0);
        if (Math.abs(rawCred) > 0.0001 || Math.abs(rawDeb) > 0.0001) {
          creditos = round2(creditos + Math.abs(rawCred));
          debitos = round2(debitos + Math.abs(rawDeb));
          caixaLancamentosNoPeriodo++;
        } else {
          const rawVal = parseNum(
            row.vl_valor_mov ?? row.vl_lancamento ?? row.vl_movimento ?? row.vl_valor ?? row.valor ?? 0
          );
          if (Math.abs(rawVal) > 0.0001) {
            const flTipo = String(
              row.fl_dc_mov ?? row.FL_DC_MOV ?? row.fl_tipo_mov ?? row.tipo ?? row.st_tipo ?? ''
            )
              .toUpperCase()
              .trim();
            const isDeb = rawVal < 0 || flTipo === 'D' || flTipo === 'DEBITO' || flTipo === '2' || flTipo === 'SAIDA';
            if (isDeb) debitos = round2(debitos + Math.abs(rawVal));
            else creditos = round2(creditos + Math.abs(rawVal));
            caixaLancamentosNoPeriodo++;
          }
        }
        if (row.vl_saldo_mov !== undefined || row.vl_saldo !== undefined || row.saldo !== undefined) {
          lastRunningBalance = round2(parseNum(row.vl_saldo_mov ?? row.vl_saldo ?? row.saldo));
        }
      }

      if (!hasSaldoAnt && lastRunningBalance !== null) {
        saldoAnterior = round2(lastRunningBalance - creditos + debitos);
      }
      const saldoFinal = round2(saldoAnterior + creditos - debitos);
      if (
        Math.abs(saldoAnterior) > 0.001 ||
        Math.abs(creditos) > 0.001 ||
        Math.abs(debitos) > 0.001 ||
        Math.abs(saldoFinal) > 0.001
      ) {
        contas.push({
          idConta: entry.idCb,
          nome: entry.nomeCb,
          saldoAnterior,
          creditos,
          debitos,
          saldoFinal,
        });
      }
    }

    fontesConsultadas.push({
      fonte: `${tagPrefix}Extrato Caixa por Conta (contabancos + caixa)`,
      url: `?acao=caixa&idCondominio=${idCond}&dtInicio=${dtIniUs}&dtFim=${dtFimUs}&semSaldoInicial=0`,
      httpStatus: bancosRes?.status || 0,
      ok: Boolean(bancosRes?.ok),
      contentType: 'application/json',
      encontrouContas: contas.length,
      encontrouGrupos: 0,
      totalSaldoFinalContas: contas.length > 0 ? sumContas(contas).saldoFinal : null,
      totalSaldoFinalGrupos: null,
      resumo: `${rawBancos.length} contas bancárias • ${caixaLancamentosNoPeriodo} movimentações`,
      amostraResposta: sampleCaixaRows.slice(0, 3),
    });

    // 3) Apuração de entradas e saídas por Grupo de Saldo (1=Ordinário, 2=Extraordinário, 3=Fundo de Reserva)
    const gruposMap = new Map<string, SaldoGrupoLinha>([
      ['1', { idGrupo: '1', nome: 'Ordinário', saldoAnterior: 0, creditos: 0, debitos: 0, saldoFinal: 0 }],
      ['2', { idGrupo: '2', nome: 'Extraordinário', saldoAnterior: 0, creditos: 0, debitos: 0, saldoFinal: 0 }],
      ['3', { idGrupo: '3', nome: 'Fundo de Reserva', saldoAnterior: 0, creditos: 0, debitos: 0, saldoFinal: 0 }],
    ]);

    let cobrancasNoPeriodo = 0;
    for (const item of cobResPages.values()) {
      if (item.dt_cancelamento_recb && String(item.dt_cancelamento_recb).trim() !== '') continue;
      const dtRef = item.dt_liquidacao_recb || item.dt_recebimento_recb || item.dt_baixa_recb || '';
      if (!dtRef || !inRange(dtRef)) continue;
      cobrancasNoPeriodo++;

      const aps = item.receita_apropriacao || item.RECEITA_APROPRIACAO || [];
      const comps = item.COMPOSICAO || item.composicao || item.COMPOSICOES || item.composicoes || [];
      if (Array.isArray(aps) && aps.length > 0) {
        for (const ap of aps) {
          const val = parseNum(ap.total_receita ?? ap.TOTAL_RECEITA ?? ap.vl_total ?? ap.vl_valor ?? ap.vl_valor_rec ?? 0);
          if (Math.abs(val) < 0.001) continue;
          const idGs = String(ap.id_gruposaldo_gs ?? ap.ID_GRUPOSALDO_GS ?? '1').trim() || '1';
          const bucket = gruposMap.get(idGs) || gruposMap.get('1')!;
          bucket.creditos = round2(bucket.creditos + val);
        }
      } else if (Array.isArray(comps) && comps.length > 0) {
        for (const comp of comps) {
          const val = parseNum(
            comp.VL_LIQUIDADO_COMP ?? comp.vl_liquidado_comp ?? comp.VL_VALOR_COMP ?? comp.vl_valor_comp ?? comp.VL_VALOR ?? 0
          );
          if (Math.abs(val) < 0.001) continue;
          const idGs = String(comp.id_gruposaldo_gs ?? comp.ID_GRUPOSALDO_GS ?? '1').trim() || '1';
          const bucket = gruposMap.get(idGs) || gruposMap.get('1')!;
          bucket.creditos = round2(bucket.creditos + val);
        }
      } else {
        const vl = parseNum(item.vl_liquidado_recb ?? item.vl_total_recb ?? 0);
        if (Math.abs(vl) > 0.001) {
          const idGs = String(item.id_gruposaldo_gs ?? '1').trim() || '1';
          const bucket = gruposMap.get(idGs) || gruposMap.get('1')!;
          bucket.creditos = round2(bucket.creditos + vl);
        }
      }
    }

    // Despesas liquidadas: na API Superlógica, vl_valor_apro <= 1 é PROPORÇÃO (ex: 1 = 100%)
    // que deve ser multiplicada por vl_valor_pdes (valor líquido efetivamente pago na parcela).
    let despesasNoPeriodo = 0;
    for (const d of despResPages) {
      const parcelas =
        Array.isArray(d.despesa_parcela) && d.despesa_parcela.length > 0
          ? d.despesa_parcela
          : [d];

      for (const p of parcelas) {
        const dtLiq =
          p.dt_liquidacao_pdes ||
          d.dt_liquidacao_pdes ||
          p.dt_pagamento_pdes ||
          d.dt_liquidacao_des ||
          d.dt_pagamento_des ||
          '';
        if (!dtLiq || !inRange(dtLiq)) continue;
        despesasNoPeriodo++;

        const valorFinal = Math.abs(
          parseNum(
            p.vl_valor_pdes ??
              d.vl_valor_pdes ??
              p.vl_liquidado_pdes ??
              d.vl_liquidado_pdes ??
              p.vl_pago_pdes ??
              d.vl_pago_pdes ??
              p.vl_total_des ??
              d.vl_total_des ??
              d.vl_valor_des ??
              0
          )
        );

        const rawAproSource =
          p.apropriacao ??
          d.apropriacao ??
          p.APROPRIACAO ??
          d.APROPRIACAO ??
          p.despesa_apropriacao ??
          d.despesa_apropriacao;
        const aprops: any[] = Array.isArray(rawAproSource)
          ? rawAproSource
          : rawAproSource && typeof rawAproSource === 'object'
            ? Object.values(rawAproSource).filter((a) => a && typeof a === 'object')
            : [];

        if (aprops.length > 0) {
          for (const ap of aprops) {
            const especial = String(ap.fl_especial_apro ?? ap.FL_ESPECIAL_APRO ?? '0') === '1';
            const rawVal = parseNum(ap.vl_valor_apro ?? ap.VL_VALOR_APRO ?? ap.vl_valor ?? 0);

            let valPago = 0;
            if (!especial && Math.abs(rawVal) <= 1.0001 && valorFinal > 0) {
              const prop = Math.abs(rawVal) > 0 ? Math.abs(rawVal) : 1 / aprops.length;
              valPago = round2(prop * valorFinal);
            } else if (especial) {
              valPago = 0;
            } else if (Math.abs(rawVal) > 0) {
              valPago = round2(Math.abs(rawVal));
            } else if (valorFinal > 0) {
              const prop = Math.abs(parseNum(ap.nm_proporcao_apro ?? ap.NM_PROPORCAO_APRO ?? 0));
              const fator = prop > 0 ? (prop > 1 ? prop / 100 : prop) : 1 / aprops.length;
              valPago = round2(valorFinal * fator);
            }

            if (valPago < 0.001) continue;
            const idGs =
              String(ap.id_gruposaldo_gs ?? ap.ID_GRUPOSALDO_GS ?? p.id_gruposaldo_gs ?? d.id_gruposaldo_gs ?? '1').trim() ||
              '1';
            const bucket = gruposMap.get(idGs) || gruposMap.get('1')!;
            bucket.debitos = round2(bucket.debitos + valPago);
          }
        } else if (valorFinal > 0.001) {
          const idGs = String(p.id_gruposaldo_gs ?? d.id_gruposaldo_gs ?? '1').trim() || '1';
          const bucket = gruposMap.get(idGs) || gruposMap.get('1')!;
          bucket.debitos = round2(bucket.debitos + valorFinal);
        }
      }
    }

    const grupos = Array.from(gruposMap.values()).map((g) => ({
      ...g,
      saldoFinal: round2(g.saldoAnterior + g.creditos - g.debitos),
    }));

    fontesConsultadas.push({
      fonte: `${tagPrefix}Cobranças + Despesas por Grupo de Saldo`,
      url: `?acao=cobranca/index + despesas (${dtIniUs} a ${dtFimUs})`,
      httpStatus: 200,
      ok: true,
      contentType: 'application/json',
      encontrouContas: 0,
      encontrouGrupos: grupos.length,
      totalSaldoFinalContas: null,
      totalSaldoFinalGrupos: sumGrupos(grupos).saldoFinal,
      resumo: `${cobrancasNoPeriodo} cobranças liquidadas • ${despesasNoPeriodo} despesas liquidadas`,
      amostraResposta: grupos,
    });

    return {
      contas,
      grupos,
      cobrancasNoPeriodo,
      despesasNoPeriodo,
      caixaLancamentosNoPeriodo,
    };
  };

  // 1) Sempre resolve a data real do último fechamento contábil do condomínio
  onProgress?.('Consultando último fechamento contábil do condomínio...');
  const dataFechamentoIso = await resolveCondominioClosingDateIso(accessToken, idCond);
  const dataFechamentoLabel = dataFechamentoIso ? isoToBr(dataFechamentoIso) : undefined;

  const todayIso = options.dataAlvoIso || toIso(new Date());

  // MODO A: Período específico / fechado (ex: 01/11/2026 a 30/11/2026 — conferência direta do W016B)
  if (modo === 'periodo_fechado') {
    const startIso =
      options.dataInicioIso ||
      (dataFechamentoIso
        ? `${dataFechamentoIso.slice(0, 7)}-01`
        : (() => {
            const now = new Date();
            const first = new Date(now.getFullYear(), now.getMonth() - 1, 1);
            return toIso(first);
          })());
    const endIso =
      options.dataFimIso ||
      dataFechamentoIso ||
      (() => {
        const now = new Date();
        const last = new Date(now.getFullYear(), now.getMonth(), 0);
        return toIso(last);
      })();

    onProgress?.(`Consultando Resumo Financeiro (W016B) de ${isoToBr(startIso)} até ${isoToBr(endIso)}...`);
    const [nativeRes, movRes] = await Promise.all([
      queryNativeReportsForRange(startIso, endIso, ''),
      queryCaixaAndMovimentosForRange(startIso, endIso, ''),
    ]);

    const resumoPrincipal = mergeNativeWithRange(nativeRes, movRes, startIso, endIso);

    return {
      idCondominio: idCond,
      condominioNome: condominio.nome,
      codigoCondominio:
        condominio.nome.match(/^(\d{2,4})\b/)?.[1] ||
        String(condominio.raw?.st_codigo_cond || condominio.id || ''),
      modo,
      dataFechamentoIso: dataFechamentoIso || undefined,
      dataFechamentoLabel,
      periodoExibidoInicioIso: startIso,
      periodoExibidoFimIso: endIso,
      periodoExibidoLabel: `${isoToBr(startIso)} até ${isoToBr(endIso)}`,
      resumoPrincipal,
      fontesConsultadas,
    };
  }

  // MODO B: Previsão de Saldos Atuais (Último Demonstrativo Fechado -> Data Alvo)
  const closedEndIso =
    dataFechamentoIso ||
    (() => {
      const now = new Date();
      return toIso(new Date(now.getFullYear(), now.getMonth(), 0));
    })();
  const closedStartIso = `${closedEndIso.slice(0, 7)}-01`;

  // Se o usuário escolheu uma data alvo ANTERIOR ou IGUAL ao último fechamento (ex.: 30/11/2026 ou 15/11/2026),
  // respeita estritamente a data escolhida (01/MM/AAAA até dataAlvo), sem avançar para o mês seguinte!
  if (todayIso <= closedEndIso) {
    const targetStartIso = `${todayIso.slice(0, 7)}-01`;
    const targetEndIso = todayIso;

    onProgress?.(
      `Consultando posição de saldos de ${isoToBr(targetStartIso)} até ${isoToBr(targetEndIso)}...`
    );

    const [nativeRes, movRes] = await Promise.all([
      queryNativeReportsForRange(targetStartIso, targetEndIso, '[Data Alvo] '),
      queryCaixaAndMovimentosForRange(targetStartIso, targetEndIso, '[Data Alvo] '),
    ]);

    const resumoPrincipal = mergeNativeWithRange(nativeRes, movRes, targetStartIso, targetEndIso);

    return {
      idCondominio: idCond,
      condominioNome: condominio.nome,
      codigoCondominio:
        condominio.nome.match(/^(\d{2,4})\b/)?.[1] ||
        String(condominio.raw?.st_codigo_cond || condominio.id || ''),
      modo,
      dataFechamentoIso: closedEndIso,
      dataFechamentoLabel: isoToBr(closedEndIso),
      periodoExibidoInicioIso: targetStartIso,
      periodoExibidoFimIso: targetEndIso,
      periodoExibidoLabel: `${isoToBr(targetStartIso)} até ${isoToBr(targetEndIso)}`,
      periodoBaseFechadoLabel: `${isoToBr(closedStartIso)} até ${isoToBr(closedEndIso)}`,
      resumoPrincipal,
      fontesConsultadas,
    };
  }

  const posStartIso = addDaysIso(closedEndIso, 1);
  const posEndIso = todayIso;

  onProgress?.(
    `Buscando saldos conciliados em ${isoToBr(closedEndIso)} e movimentações de ${isoToBr(posStartIso)} até ${isoToBr(posEndIso)}...`
  );

  const [posNative, posMov] = await Promise.all([
    queryNativeReportsForRange(posStartIso, posEndIso, '[Pós-Fechamento] '),
    queryCaixaAndMovimentosForRange(posStartIso, posEndIso, '[Pós-Fechamento] '),
  ]);

  let resumoPrincipal: SaldosAtuaisTabelaResumo;
  let closedBase: SaldosAtuaisTabelaResumo | undefined;

  // Se o W016B nativo já trouxe o período pós-fechamento (ou o mês iniciado em posStartIso com Saldo ant. conciliado),
  // mergeNativeWithRange já produz Contas + Grupos 100% reconciliados estritamente até posEndIso!
  if (
    posNative &&
    (posNative.contas.length > 0 || posNative.gruposSaldo.length > 0) &&
    (!posNative.pdfRange || posNative.pdfRange.startIso === posStartIso)
  ) {
    resumoPrincipal = mergeNativeWithRange(posNative, posMov, posStartIso, posEndIso);
  } else {
    // Fallback quando o PDF oficial W016B ainda não pôde ser baixado pelo proxy
    const [closedNative, closedMov] = await Promise.all([
      queryNativeReportsForRange(closedStartIso, closedEndIso, '[Fechamento] '),
      queryCaixaAndMovimentosForRange(closedStartIso, closedEndIso, '[Fechamento Fallback] '),
    ]);

    closedBase = mergeNativeWithRange(closedNative, closedMov, closedStartIso, closedEndIso);

    const contasProj: SaldoContaBancariaLinha[] = [];
    const posContasByKey = new Map<string, SaldoContaBancariaLinha>();
    for (const c of posMov.contas) {
      posContasByKey.set(normTxt(c.nome), c);
    }
    const usedContas = new Set<string>();

    for (const baseC of closedBase.contas) {
      const k = normTxt(baseC.nome);
      usedContas.add(k);
      const mov = posContasByKey.get(k);
      const saldoAnterior =
        mov && Math.abs(mov.saldoAnterior) > 0.001
          ? round2(mov.saldoAnterior)
          : round2(baseC.saldoFinal);
      const creditos = round2(mov?.creditos || 0);
      const debitos = round2(mov?.debitos || 0);
      contasProj.push({
        idConta: baseC.idConta || mov?.idConta,
        nome: baseC.nome,
        saldoAnterior,
        creditos,
        debitos,
        saldoFinal: round2(saldoAnterior + creditos - debitos),
      });
    }
    for (const [k, mov] of posContasByKey.entries()) {
      if (!usedContas.has(k)) {
        contasProj.push(mov);
      }
    }

    const posGruposById = new Map<string, SaldoGrupoLinha>();
    for (const g of posMov.grupos) {
      posGruposById.set(g.idGrupo, g);
    }

    const baseGruposList =
      closedBase.gruposSaldo.length > 0
        ? closedBase.gruposSaldo
        : [
            { idGrupo: '1', nome: 'Ordinário', saldoAnterior: 0, creditos: 0, debitos: 0, saldoFinal: 0 },
            { idGrupo: '2', nome: 'Extraordinário', saldoAnterior: 0, creditos: 0, debitos: 0, saldoFinal: 0 },
            { idGrupo: '3', nome: 'Fundo de Reserva', saldoAnterior: 0, creditos: 0, debitos: 0, saldoFinal: 0 },
          ];

    const gruposProj: SaldoGrupoLinha[] = baseGruposList.map((baseG) => {
      const mov = posGruposById.get(baseG.idGrupo);
      const saldoAnterior = round2(baseG.saldoFinal);
      const creditos = round2(mov?.creditos || 0);
      const debitos = round2(mov?.debitos || 0);
      return {
        idGrupo: baseG.idGrupo,
        nome: baseG.nome,
        saldoAnterior,
        creditos,
        debitos,
        saldoFinal: round2(saldoAnterior + creditos - debitos),
      };
    });

    resumoPrincipal = {
      origem: 'Último Fechamento + Apuração Real Pós-Fechamento',
      contas: contasProj,
      totalContas: sumContas(contasProj),
      gruposSaldo: gruposProj,
      totalGrupos: sumGrupos(gruposProj),
    };
  }

  return {
    idCondominio: idCond,
    condominioNome: condominio.nome,
    codigoCondominio:
      condominio.nome.match(/^(\d{2,4})\b/)?.[1] ||
      String(condominio.raw?.st_codigo_cond || condominio.id || ''),
    modo,
    dataFechamentoIso: closedEndIso,
    dataFechamentoLabel: isoToBr(closedEndIso),
    periodoExibidoInicioIso: posStartIso,
    periodoExibidoFimIso: posEndIso,
    periodoExibidoLabel: `${isoToBr(posStartIso)} até ${isoToBr(posEndIso)}`,
    periodoBaseFechadoLabel: `${isoToBr(closedStartIso)} até ${isoToBr(closedEndIso)}`,
    periodoPosFechamentoLabel: `${isoToBr(posStartIso)} até ${isoToBr(posEndIso)}`,
    resumoPrincipal,
    fechamentoBase: closedBase,
    movimentacaoPosFechamento: {
      periodoLabel: `${isoToBr(posStartIso)} até ${isoToBr(posEndIso)}`,
      cobrancasNoPeriodo: posMov.cobrancasNoPeriodo,
      despesasNoPeriodo: posMov.despesasNoPeriodo,
      caixaLancamentosNoPeriodo: posMov.caixaLancamentosNoPeriodo,
      grupos: posMov.grupos,
      contas: posMov.contas,
    },
    fontesConsultadas,
  };
}

