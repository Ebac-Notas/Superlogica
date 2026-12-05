import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import type { CondominioItem } from '../../types';
import type { PaystubRow, PaystubTotals, ExtractionResult, FolhaCondoHints } from './types';

if (typeof window !== 'undefined') {
  try {
    GlobalWorkerOptions.workerSrc = `${import.meta.env.BASE_URL}pdf.worker.min.mjs`;
  } catch (e) {
    console.warn('[PDF.js Folha] Worker setup notice:', e);
  }
}

interface TextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
  [key: string]: any;
}

type PDFDocumentProxy = any;
type PDFPageProxy = any;

const MONETARY_REGEX = /^\d{1,3}(?:\.\d{3})*,\d{2}$/;
const MONETARY_REGEX_GLOBAL = /\d{1,3}(?:\.\d{3})*,\d{2}/g;

interface Word extends TextItem {
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
}

const transformToWord = (item: TextItem): Word => {
  return {
    ...item,
    x: item.transform[4],
    y: item.transform[5],
    width: item.width,
    height: item.height,
    text: item.str,
  };
};

const getWordsFromPage = async (page: PDFPageProxy): Promise<Word[]> => {
  const content = await page.getTextContent();
  return content.items
    .filter((item: any) => 'str' in item && item.str.trim() !== '')
    .map((item: any) => transformToWord(item as TextItem));
};

const groupWordsIntoLines = (words: Word[], yTolerance = 5): Word[][] => {
  if (!words.length) return [];

  words.sort((a, b) => (a.y === b.y ? a.x - b.x : b.y - a.y));

  const lines: Word[][] = [];
  let currentLine: Word[] = [words[0]];

  for (let i = 1; i < words.length; i++) {
    const word = words[i];
    const prevWord = currentLine[currentLine.length - 1];

    if (Math.abs(word.y - prevWord.y) <= yTolerance) {
      currentLine.push(word);
    } else {
      lines.push(currentLine.sort((a, b) => a.x - b.x));
      currentLine = [word];
    }
  }
  lines.push(currentLine.sort((a, b) => a.x - b.x));

  return lines;
};

async function parseResumoTable(pdf: PDFDocumentProxy, startPageIdx: number): Promise<PaystubRow[]> {
  const rows: PaystubRow[] = [];
  let lastRow: PaystubRow | null = null;
  const endPageIdx = Math.min(startPageIdx + 4, pdf.numPages);

  const seen = new Set<string>();

  for (let i = startPageIdx; i < endPageIdx; i++) {
    const page = await pdf.getPage(i + 1);
    let words = await getWordsFromPage(page);

    const headerWord = words.find(w => /resumo geral da folha/i.test(w.text) || /rubrica/i.test(w.text));
    const totalsAnchorWord = words.find(w => /(funcionarios|total\s+geral)/i.test(w.text));
    const startY = headerWord ? headerWord.y : Infinity;
    const endY = totalsAnchorWord ? totalsAnchorWord.y : -Infinity;

    words = words.filter(w => w.y < startY && w.y > endY);
    words = words.filter(w => !/(página|cnpj|empresa|analítica|nasajon|condomínio|ebac)/i.test(w.text));

    const lines = groupWordsIntoLines(words);

    const headerLine = lines.find(
      line => /Rendimentos/i.test(line.map(w => w.text).join(' ')) && /Descontos/i.test(line.map(w => w.text).join(' '))
    );
    if (!headerLine) continue;

    const rendimentosHeader = headerLine.find(w => /rendimentos/i.test(w.text));
    const descontosHeader = headerLine.find(w => /descontos/i.test(w.text));
    if (!rendimentosHeader || !descontosHeader) continue;

    const columnMidPoint = (rendimentosHeader.x + rendimentosHeader.width + descontosHeader.x) / 2;

    for (const line of lines) {
      const lineText = line.map(w => w.text).join(' ').trim();
      if (!lineText || /Rubrica\s+Descrição\s+Rendimentos\s+Descontos/i.test(lineText)) {
        continue;
      }

      const match = lineText.match(/^([A-Z0-9]{2,10})\s*(.*)/);
      if (!match) {
        if (lastRow) {
          lastRow.Descrição += ' ' + lineText.replace(MONETARY_REGEX_GLOBAL, ' ').trim();
          lastRow.Descrição = lastRow.Descrição.trim();
        }
        continue;
      }

      const code = match[1].trim();
      const monetaryWords = line.filter(w => MONETARY_REGEX.test(w.text));
      const descriptionWords = line.filter(w => w.text !== code && !monetaryWords.some(mw => mw === w));
      const descClean = descriptionWords.map(w => w.text).join(' ').trim();

      let rendimento = '';
      let desconto = '';

      if (monetaryWords.length > 0) {
        const valueWord = monetaryWords[0];
        if (valueWord.x < columnMidPoint) {
          rendimento = valueWord.text;
        } else {
          desconto = valueWord.text;
        }
      }

      lastRow = {
        Rubrica: code,
        Descrição: descClean,
        Rendimentos: rendimento,
        Descontos: desconto,
      };

      const key = Object.values(lastRow).join('|');
      if (!seen.has(key)) {
        rows.push(lastRow);
        seen.add(key);
      }
    }
  }

  return rows;
}

async function extractTotaisBlock(pdf: PDFDocumentProxy, startPageIdx: number): Promise<{ totals: PaystubTotals }> {
  const totals: PaystubTotals = { 'Salário Líquido Total': null };
  const endPageIdx = Math.min(startPageIdx + 5, pdf.numPages);

  for (let i = startPageIdx; i < endPageIdx; i++) {
    const page = await pdf.getPage(i + 1);
    const words = await getWordsFromPage(page);
    if (!words.length) continue;

    const totalsAnchorWord = words.find(w => /funcionarios/i.test(w.text));
    if (!totalsAnchorWord) continue;

    const searchableWords = words.filter(w => w.y <= totalsAnchorWord.y + 5);
    const salarioWord = searchableWords.find(w => /sal[aá]rio/i.test(w.text));
    const liquidoWord = searchableWords.find(w => /l[ií]quido/i.test(w.text));
    if (!salarioWord || !liquidoWord) continue;

    const labelX0 = salarioWord.x;
    const labelX1 = liquidoWord.x + liquidoWord.width;
    const labelBaselineY = Math.min(salarioWord.y, liquidoWord.y);

    const searchZone = {
      x0: labelX0 - 20,
      x1: labelX1 + 50,
      y0: labelBaselineY - 40,
      y1: labelBaselineY - 2,
    };

    const candidates = words.filter(
      w =>
        w.x >= searchZone.x0 &&
        w.x <= searchZone.x1 &&
        w.y >= searchZone.y0 &&
        w.y <= searchZone.y1 &&
        MONETARY_REGEX.test(w.text)
    );

    if (candidates.length > 0) {
      const labelCenterX = (labelX0 + labelX1) / 2;
      candidates.sort((a, b) => {
        const centerA = a.x + a.width / 2;
        const centerB = b.x + b.width / 2;
        return Math.abs(centerA - labelCenterX) - Math.abs(centerB - labelCenterX);
      });
      totals['Salário Líquido Total'] = candidates[0].text;
    }

    if (totals['Salário Líquido Total']) break;
  }

  return { totals };
}

export const processPdf = async (file: File): Promise<ExtractionResult> => {
  const arrayBuffer = await file.arrayBuffer();
  const pdf = await getDocument({ data: new Uint8Array(arrayBuffer) }).promise;

  let startPageIdx = -1;
  for (let i = 0; i < pdf.numPages; i++) {
    const page = await pdf.getPage(i + 1);
    const textContent = await page.getTextContent();
    const pageText = textContent.items.map((item: any) => ('str' in item ? item.str : '')).join('');
    if (pageText.includes('Resumo Geral da Folha de Pagamento por Rubrica')) {
      startPageIdx = i;
      break;
    }
  }

  if (startPageIdx === -1) {
    throw new Error("Não foi possível localizar a seção 'Resumo Geral da Folha de Pagamento por Rubrica'. Verifique o PDF.");
  }

  const rows = await parseResumoTable(pdf, startPageIdx);
  const { totals } = await extractTotaisBlock(pdf, startPageIdx);

  return { rows, totals };
};

/**
 * Extrai dicas leves do cabeçalho da página 1 e nome do arquivo para sugerir o condomínio correspondente
 * sem interferir na extração oficial de rubricas e totais.
 */
export const extractFolhaCondoHints = async (file: File): Promise<FolhaCondoHints> => {
  const hints: FolhaCondoHints = {};

  const baseName = file.name.replace(/\.pdf$/i, '').trim();
  const codeMatch = baseName.match(/^0*(\d{1,5})(?:\D|$)/);
  if (codeMatch) {
    hints.codigoArquivo = codeMatch[1];
  }

  try {
    const arrayBuffer = await file.arrayBuffer();
    const pdf = await getDocument({ data: new Uint8Array(arrayBuffer) }).promise;
    const pagesToCheck = Math.min(2, pdf.numPages);
    let combinedText = '';
    for (let p = 1; p <= pagesToCheck; p++) {
      const page = await pdf.getPage(p);
      const textContent = await page.getTextContent();
      combinedText += ' ' + textContent.items.map((item: any) => ('str' in item ? item.str : '')).join(' ');
    }

    const cnpjMatch = combinedText.match(/\b(\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})\b/);
    if (cnpjMatch) {
      hints.cnpj = cnpjMatch[1];
      hints.cnpjLimpo = cnpjMatch[1].replace(/\D/g, '');
    }

    const empresaMatch = combinedText.match(
      /(?:Empresa|Estabelecimento)\s*:?\s*(?:\d+\s*[-–]\s*)?([A-ZÀ-Ú0-9][A-ZÀ-Úa-zà-ú0-9\s.&/-]{4,80})/i
    );
    if (empresaMatch) {
      hints.empresaNome = empresaMatch[1].replace(/\s{2,}/g, ' ').trim();
    }
  } catch {
    // Non-blocking hint extraction
  }

  return hints;
};

const normCondoStr = (val?: string) =>
  (val || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export const matchCondominioParaFolha = (
  fileName: string,
  hints: FolhaCondoHints | undefined,
  condominios: CondominioItem[]
): { condominioId: string; condominioNome: string; confidence: 'cnpj' | 'codigo' | 'nome' | 'none' } => {
  if (!condominios || condominios.length === 0) {
    return { condominioId: '', condominioNome: '', confidence: 'none' };
  }

  // 1. Exact CNPJ match
  if (hints?.cnpjLimpo && hints.cnpjLimpo.length === 14) {
    const byCnpj = condominios.find(
      (c) => (c.cnpj || '').replace(/\D/g, '') === hints.cnpjLimpo
    );
    if (byCnpj) {
      return { condominioId: byCnpj.id, condominioNome: byCnpj.nome, confidence: 'cnpj' };
    }
  }

  // 2. Leading code in filename (ex: "003.pdf" or "003 - Residencial Park.pdf" -> "003 Condomínio...")
  const baseName = fileName.replace(/\.pdf$/i, '').trim();
  const rawCodeMatch = baseName.match(/^(\d{1,5})(?:\D|$)/);
  const codeNoZero = rawCodeMatch ? String(parseInt(rawCodeMatch[1], 10)) : hints?.codigoArquivo;
  const codePadded3 = codeNoZero ? codeNoZero.padStart(3, '0') : '';

  if (codeNoZero) {
    // Prefer matching prefix of cond.nome (e.g. "003 Condomínio..." or "3 Condomínio...")
    const byNomePrefix = condominios.find((c) => {
      const m = (c.nome || '').trim().match(/^0*(\d{1,5})(?:\s|[-–]|$)/);
      if (m && String(parseInt(m[1], 10)) === codeNoZero) return true;
      const mFantasia = (c.fantasia || '').trim().match(/^0*(\d{1,5})(?:\s|[-–]|$)/);
      if (mFantasia && String(parseInt(mFantasia[1], 10)) === codeNoZero) return true;
      if (codePadded3 && (c.nome || '').trim().startsWith(codePadded3)) return true;
      return false;
    });
    if (byNomePrefix) {
      return { condominioId: byNomePrefix.id, condominioNome: byNomePrefix.nome, confidence: 'codigo' };
    }

    // Fallback: match Superlógica numeric ID
    const byId = condominios.find((c) => String(c.id).trim() === codeNoZero);
    if (byId) {
      return { condominioId: byId.id, condominioNome: byId.nome, confidence: 'codigo' };
    }
  }

  // 3. Normalized name similarity (from PDF company header or filename)
  const candidates = [hints?.empresaNome, baseName].map(normCondoStr).filter((s) => s.length >= 4);
  for (const cand of candidates) {
    const byName = condominios.find((c) => {
      const nNome = normCondoStr(c.nome);
      const nFant = normCondoStr(c.fantasia);
      return (
        (nNome && (nNome.includes(cand) || cand.includes(nNome))) ||
        (nFant && (nFant.includes(cand) || cand.includes(nFant)))
      );
    });
    if (byName) {
      return { condominioId: byName.id, condominioNome: byName.nome, confidence: 'nome' };
    }
  }

  return { condominioId: '', condominioNome: '', confidence: 'none' };
};
