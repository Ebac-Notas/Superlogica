import * as pdfjsLib from 'pdfjs-dist';
import { CondominioItem } from '../types';
import {
  parseMoneyBr,
  formatMoneyBr,
  addMoney,
  absDiffMoney,
  toCents,
  fromCents,
} from './money';

interface PdfTextItemLike {
  str?: string;
  transform: number[];
}

if (typeof window !== 'undefined') {
  try {
    pdfjsLib.GlobalWorkerOptions.workerSrc = `${import.meta.env.BASE_URL}pdf.worker.min.mjs`;
  } catch (e) {
    console.warn('[PDF.js] Worker setup notice:', e);
  }
}

export interface DarfCodigoItem {
  id: string;
  codigo: string;          // ex: '1082', '1138', '5952'
  denominacao: string;     // ex: 'CONTR PREV DESCONTA SEGURADO-EMPREGADO/AVULSO'
  detalhe?: string;        // ex: '01 CP SEGURADOS - EMPREGADOS/AVULSO'
  periodoApuracao?: string;// ex: '08/2026'
  vencimento?: string;     // ex: '18/09/2026'
  principal: number;       // ex: 1718.31
  multa: number;           // ex: 0
  juros: number;           // ex: 0
  total: number;           // ex: 1718.31
  pagina: number;
}

export interface DarfCodigoTotal {
  codigo: string;          // ex: '1138'
  denominacao: string;     // ex: 'CONTRIB PREVIDENCIÁRIA EMPRESA/EMPREGADOR'
  quantidadeItens: number; // ex: 2
  valorTotal: number;      // soma de todos os itens deste código
  itens: DarfCodigoItem[];
}

export interface DarfDocumento {
  id: string;
  nomeArquivo: string;
  tamanhoBytes: number;
  numPaginas: number;
  
  // Cabeçalho da Guia DARF
  cnpj: string;               // ex: '03.653.342/0001-07'
  cnpjLimpo: string;          // ex: '03653342000107'
  razaoSocial: string;        // ex: 'CONDOMINIO DO EDIFICIO RESIDENCIAL PARK QI 25 LT 1'
  periodoApuracao: string;    // ex: '08/2026' ou 'agosto/2026'
  dataVencimento: string;     // ex: '18/09/2026'
  dataEmissao: string;        // ex: '04/09/2026'
  numeroDocumento: string;    // ex: '07.16.26247.4371457-8'
  numeroRecibo?: string;      // ex: '50000523968842'
  codigoBarras?: string;      // ex: '858500000827758103852626610716262474437145783078'
  linhaDigitavel?: string;    // ex: '85850000082 7 75810385262 6 61071626247 4 43714578307 8'
  valorTotal: number;         // ex: 8275.81
  
  // Composição dos Códigos e Valores
  itens: DarfCodigoItem[];
  totaisPorCodigo: DarfCodigoTotal[];
  somaItens: number;          // soma de todos os códigos extraídos
  diferenca: number;          // valorTotal - somaItens
  
  // Status de Integridade
  status: 'valido' | 'divergente' | 'erro';
  mensagemStatus: string;
  
  // Vínculo inteligente com Condomínio do Sistema
  condominioSugeridoId?: string;
  condominioSugeridoNome?: string;
  cadastradoNoSuperlogica?: boolean;
  
  // Dados cruzados com relatório Persona SQL (se disponível)
  dadosPersonaSql?: PersonaSqlCondominioData;
  
  // Metadados
  criadoEm: string;
  rawText?: string;
}

export interface PersonaSqlCondominioData {
  pagina: number;
  cnpj: string;
  cnpjLimpo: string;
  nomeCondominio: string;
  estabelecimento: string;
  empresaId: string;
  competencia: string; // ex: '08/2026'
  dataEmissaoRelatorio: string; // ex: '03/09/2026'
  
  // INSS
  inssContribuicaoFuncionarios: number;
  inssContribuicaoIndividuais: number;   // (+) Contribuição Sobre Contribuintes Individuais
  inssSeguradosFuncionarios: number;
  inssSeguradosIndividuais: number;      // (+) Segurados (Contribuintes Individuais)
  inssTotalIndividuais: number;          // soma das duas acima (vai para 2.8.1)
  inssTotalLiquido: number;              // (=) Total Líquido
  
  // IR
  irFuncionariosFolha: number;
  irFuncionariosFerias: number;
  irContribuintesIndividuais: number;    // IR sobre Contribuintes Individuais (vai para 2.8.7)
  irTotalRecolher: number;               // (=) Total a Recolher
}

export interface PersonaSqlRelatorio {
  nomeArquivo: string;
  tamanhoBytes: number;
  totalPaginas: number;
  competenciaGlobal: string;
  condominios: PersonaSqlCondominioData[];
  dataUpload: string;
}

/**
 * Converte valor formatado brasileiro (ex: '8.275,81', '250,47') em reais com precisão de centavos
 */
export function parseMoedaBr(val: string | undefined | null): number {
  return parseMoneyBr(val);
}

/**
 * Formata número em moeda brasileira R$ 1.234,56
 */
export function formatMoedaBr(val: number | undefined | null): string {
  return formatMoneyBr(val);
}

/**
 * Normaliza Período de Apuração (ex: 'agosto/2026' -> '08/2026')
 */
export function normalizarPeriodoApuracao(pa: string): string {
  if (!pa) return '';
  const mesesMap: Record<string, string> = {
    janeiro: '01',
    fevereiro: '02',
    marco: '03',
    março: '03',
    abril: '04',
    maio: '05',
    junho: '06',
    julho: '07',
    agosto: '08',
    setembro: '09',
    outubro: '10',
    novembro: '11',
    dezembro: '12',
  };

  const str = pa.trim().toLowerCase();
  const decimoTerceiroMatch = str.match(/\b13\s*[º°o]?\s*(?:sal[áa]rio)?\s*(?:\/|\s+)\s*(\d{4})\b/i);
  if (decimoTerceiroMatch) {
    return `13º/${decimoTerceiroMatch[1]}`;
  }
  const match = str.match(/([a-zç]+|\d{1,2})\/(\d{4})/i);
  if (match) {
    const mesRaw = match[1];
    const ano = match[2];
    const mesNum = mesesMap[mesRaw] || mesRaw.padStart(2, '0');
    return `${mesNum}/${ano}`;
  }
  return pa.trim();
}

/**
 * Verifica se o Período de Apuração refere-se ao 13º Salário (ex: '13º/2026', '13/2026')
 */
export function isReferenciaDecimoTerceiro(pa?: string): boolean {
  if (!pa) return false;
  const norm = normalizarPeriodoApuracao(pa).trim().toLowerCase();
  return /^13\s*[º°o]?\s*\/\s*\d{4}$/.test(norm) || /\b13\s*[º°o]?\s*sal[áa]rio\b/i.test(pa);
}

/**
 * Extrai o texto estruturado por linhas de cada página usando as coordenadas Y/X do PDF
 */
async function extrairLinhasTextoPdf(pdfDoc: pdfjsLib.PDFDocumentProxy): Promise<{ pagina: number; linhas: string[] }[]> {
  const paginasResultado: { pagina: number; linhas: string[] }[] = [];

  for (let numPag = 1; numPag <= pdfDoc.numPages; numPag++) {
    const page = await pdfDoc.getPage(numPag);
    const textContent = await page.getTextContent();
    const items = textContent.items as PdfTextItemLike[];

    // Agrupa itens em linhas com base na coordenada Y (transform[5])
    const lineBuckets: { y: number; items: { x: number; text: string }[] }[] = [];
    const Y_TOLERANCE = 3.5;

    for (const item of items) {
      if (!item.str || item.str.trim() === '') continue;
      const x = item.transform[4];
      const y = Math.round(item.transform[5] * 10) / 10;

      let bucket = lineBuckets.find((b) => Math.abs(b.y - y) <= Y_TOLERANCE);
      if (!bucket) {
        bucket = { y, items: [] };
        lineBuckets.push(bucket);
      }
      bucket.items.push({ x, text: item.str });
    }

    // Ordena de cima para baixo (Y decrescente no PDF) e da esquerda para a direita (X crescente)
    lineBuckets.sort((a, b) => b.y - a.y);

    const linhas = lineBuckets.map((bucket) => {
      bucket.items.sort((a, b) => a.x - b.x);
      return bucket.items.map((i) => i.text.trim()).filter(Boolean).join(' ');
    }).filter((l) => l.length > 0);

    paginasResultado.push({ pagina: numPag, linhas });
  }

  return paginasResultado;
}

/**
 * Algoritmo Determinístico de Extração de Dados da Guia DARF / DCTFWeb
 */
export async function parseDarfPdf(
  file: File,
  condominiosDisponiveis: CondominioItem[] = []
): Promise<DarfDocumento> {
  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(arrayBuffer),
    cMapUrl: `${import.meta.env.BASE_URL}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${import.meta.env.BASE_URL}standard_fonts/`,
  });
  const pdfDoc = await loadingTask.promise;

  const paginasTexto = await extrairLinhasTextoPdf(pdfDoc);
  const allLines = paginasTexto.flatMap((p) => p.linhas);
  const fullText = allLines.join('\n');

  // 1. Extração do CNPJ
  let cnpj = '';
  let cnpjLimpo = '';
  const cnpjMatch = fullText.match(/\b(\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})\b/);
  if (cnpjMatch) {
    cnpj = cnpjMatch[1];
    cnpjLimpo = cnpj.replace(/\D/g, '');
  }

  // 2. Extração da Razão Social (busca na linha após ou junto ao CNPJ)
  let razaoSocial = '';
  for (let i = 0; i < allLines.length; i++) {
    const line = allLines[i];
    if (cnpj && line.includes(cnpj)) {
      const semCnpj = line.replace(cnpj, '').replace(/CNPJ/gi, '').replace(/Raz[ãa]o\s+Social/gi, '').trim();
      if (semCnpj.length >= 3) {
        razaoSocial = semCnpj;
        break;
      } else if (i + 1 < allLines.length) {
        const prox = allLines[i + 1];
        if (!prox.includes('Período') && !prox.includes('Vencimento') && !prox.includes('Receitas')) {
          razaoSocial = prox.trim();
          break;
        }
      }
    }
  }

  // Se não achou na linha do CNPJ, procura padrões com "CONDOMINIO" ou razão social em caixa alta
  if (!razaoSocial) {
    const condMatch = fullText.match(/\b(CONDOM[IÍ]NIO[^\n\r]+)/i);
    if (condMatch) {
      razaoSocial = condMatch[1].trim();
    }
  }

  // 3. Período de Apuração (mensal MM/AAAA, por extenso ou anual de 13º salário ex: PA:2026 + "13º salário" -> "13º/2026")
  let periodoApuracao = '';
  const isDecimoTerceiroDoc =
    /\b13\s*[º°o]?\s*sal[áa]rio\b/i.test(fullText) ||
    /\b13\s*sal\b/i.test(fullText) ||
    /-\s*13\s*[º°o]?(?:\s|$)/i.test(fullText) ||
    /\b13\s*[º°o]?\s*\/\s*20\d{2}\b/i.test(fullText);

  const paMensalMatch = fullText.match(
    /(?:Per[íi]odo\s+de\s+Apura[çc][ãa]o[\s\S]{0,120}?|\bPA:\s*)(?<![\d/])((?:0[1-9]|1[0-3])[º°o]?\/20\d{2}|(?:janeiro|fevereiro|mar[çc]o|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\/20\d{2})\b/i
  );
  if (paMensalMatch) {
    periodoApuracao = normalizarPeriodoApuracao(paMensalMatch[1]);
  }

  if (!periodoApuracao) {
    let anoPa = '';

    // 1) PA anual explícito na composição (ex: "PA:2026")
    const paAnualCompMatch = fullText.match(/\bPA:\s*(20\d{2})\b/i);
    if (paAnualCompMatch) {
      anoPa = paAnualCompMatch[1];
    }

    // 2) Ano isolado logo na linha de/após "Período de Apuração" (ex: "2026 18/12/2026 07.16...")
    if (!anoPa) {
      for (let i = 0; i < allLines.length; i++) {
        if (/Per[íi]odo\s+de\s+Apura[çc][ãa]o/i.test(allLines[i])) {
          const sameLineYear = allLines[i].match(/Per[íi]odo\s+de\s+Apura[çc][ãa]o[^\n\r]*?(?<![\d/])(20\d{2})(?![\d/])/i);
          if (sameLineYear) {
            anoPa = sameLineYear[1];
            break;
          }
          if (i + 1 < allLines.length) {
            const nextLineYear = allLines[i + 1].match(/^\s*(20\d{2})(?:\s|$)/);
            if (nextLineYear) {
              anoPa = nextLineYear[1];
              break;
            }
          }
        }
      }
    }

    // 3) Fallback pelo ano do vencimento quando confirmado como DARF de 13º salário
    if (!anoPa && isDecimoTerceiroDoc) {
      const vencYearMatch = fullText.match(
        /(?:Data\s+de\s+Vencimento|Pagar\s+este\s+documento\s+at[ée]|Vencimento:\s*)[\s\S]{0,60}?\d{2}\/\d{2}\/(20\d{2})/i
      );
      if (vencYearMatch) {
        anoPa = vencYearMatch[1];
      }
    }

    if (anoPa) {
      periodoApuracao = isDecimoTerceiroDoc ? `13º/${anoPa}` : anoPa;
    }
  }

  // 4. Data de Vencimento
  let dataVencimento = '';
  const vencMatches = Array.from(fullText.matchAll(/(?:Data\s+de\s+Vencimento|Pagar\s+este\s+documento\s+at[ée]|Pagar\s+at[ée]:?|Vencimento:\s*)[\s\S]{0,40}?(\d{2}\/\d{2}\/\d{4})/gi));
  if (vencMatches.length > 0) {
    dataVencimento = vencMatches[0][1];
  } else {
    // Fallback: busca datas no formato dd/mm/aaaa
    const anyDate = fullText.match(/\b(\d{2}\/\d{2}\/\d{4})\b/);
    if (anyDate) dataVencimento = anyDate[1];
  }

  // 4.1 Data de Emissão da Guia (ex: "04/09/2026 14:01:48" ou "Emitido em 04/09/2026")
  let dataEmissao = '';
  const emissaoMatch = fullText.match(/\b(\d{2}\/\d{2}\/\d{4})\s+\d{2}:\d{2}(?::\d{2})?\b/) ||
                       fullText.match(/(?:Data\s+de\s+Emiss[ãa]o|Emitido\s+em:?|Emiss[ãa]o:?)\s*(\d{2}\/\d{2}\/\d{4})/i);
  if (emissaoMatch) {
    dataEmissao = emissaoMatch[1];
  } else {
    dataEmissao = dataVencimento || '';
  }

  // 5. Número do Documento
  let numeroDocumento = '';
  const numDocMatch = fullText.match(/\b(\d{2}\.\d{2}\.\d{5}\.\d{7}-\d)\b/) ||
                      fullText.match(/(?:N[úu]mero\s+do\s+Documento|N[úu]mero:?)\s*([0-9.\-]+)/i);
  if (numDocMatch) {
    numeroDocumento = numDocMatch[1].trim();
  }

  // 6. Número do Recibo da Declaração
  let numeroRecibo = '';
  const reciboMatch = fullText.match(/N[ºo]?\s*Recibo\s*Declara[çc][ãa]o:\s*(\d+)/i);
  if (reciboMatch) {
    numeroRecibo = reciboMatch[1].trim();
  }

  // 7. Código de Barras / Linha Digitável
  let linhaDigitavel = '';
  let codigoBarras = '';
  const linhaDigMatch = fullText.match(/\b(8\d{10}\s+\d\s+\d{11}\s+\d\s+\d{11}\s+\d\s+\d{11}\s+\d)\b/);
  if (linhaDigMatch) {
    linhaDigitavel = linhaDigMatch[1];
    codigoBarras = linhaDigitavel.replace(/\s+/g, '');
  }

  // 8. Valor Total do Documento
  let valorTotal = 0;
  const valorTotalMatch = fullText.match(/(?:Valor\s+Total\s+do\s+Documento|Totais)\s*([0-9]{1,3}(?:\.[0-9]{3})*,[0-9]{2})/i) ||
                          fullText.match(/Valor:\s*([0-9]{1,3}(?:\.[0-9]{3})*,[0-9]{2})/i);
  if (valorTotalMatch) {
    valorTotal = parseMoedaBr(valorTotalMatch[1]);
  }

  // 9. Extração da Composição (Códigos de Receita e Valores)
  const itens: DarfCodigoItem[] = [];

  // Padrão de linha de código da DCTFWeb / DARF:
  // Começa com código de 4 dígitos (ex: 1082, 1099, 1138, 1646, 1170, 1176, 1196, 1200, 8301, 5952)
  // Seguido da denominação em maiúsculas e valores monetários ao final
  for (const pageObj of paginasTexto) {
    const lines = pageObj.linhas;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      // Ignora cabeçalhos e rodapés
      if (
        line.includes('SENDA') ||
        line.includes('AUTENTICAÇÃO') ||
        line.includes('Código Denominação') ||
        line.includes('Composição do Documento') ||
        line.startsWith('Totais')
      ) {
        continue;
      }

      // Procura linha que começa com código de receita de 4 dígitos
      const codeLineMatch = line.match(/^(\d{4})\s+([A-ZÀ-Ú0-9\s\/\-\.\,\(\)]+?)\s+([0-9]{1,3}(?:\.[0-9]{3})*,[0-9]{2})(?:\s+([0-9]{1,3}(?:\.[0-9]{3})*,[0-9]{2}))*(?:\s+([0-9]{1,3}(?:\.[0-9]{3})*,[0-9]{2}))?$/);

      if (codeLineMatch) {
        const codigo = codeLineMatch[1];
        const denomRaw = codeLineMatch[2].trim();

        // Extrai todos os valores numéricos presentes no final da linha
        const moneyMatches = Array.from(line.matchAll(/([0-9]{1,3}(?:\.[0-9]{3})*,[0-9]{2})/g)).map((m) => m[1]);

        let principal = 0;
        let multa = 0;
        let juros = 0;
        let total = 0;

        if (moneyMatches.length === 1) {
          principal = parseMoedaBr(moneyMatches[0]);
          total = principal;
        } else if (moneyMatches.length === 2) {
          principal = parseMoedaBr(moneyMatches[0]);
          total = parseMoedaBr(moneyMatches[1]);
        } else if (moneyMatches.length === 3) {
          principal = parseMoedaBr(moneyMatches[0]);
          multa = parseMoedaBr(moneyMatches[1]);
          total = parseMoedaBr(moneyMatches[2]);
        } else if (moneyMatches.length >= 4) {
          principal = parseMoedaBr(moneyMatches[0]);
          multa = parseMoedaBr(moneyMatches[1]);
          juros = parseMoedaBr(moneyMatches[2]);
          total = parseMoedaBr(moneyMatches[moneyMatches.length - 1]);
        }

        // Busca detalhe nas próximas 1 ou 2 linhas (ex: "01 CP SEGURADOS... PA:08/2026 Vencimento:18/09/2026")
        let detalhe = '';
        let itemPA = periodoApuracao;
        let itemVenc = dataVencimento;

        if (i + 1 < lines.length) {
          const nextL1 = lines[i + 1];
          if (!nextL1.match(/^(\d{4})\s+/) && !nextL1.startsWith('Totais') && !nextL1.includes('SENDA')) {
            detalhe = nextL1.trim();

            const itemPaMatch = nextL1.match(/PA:\s*(\d{2}[º°o]?\/\d{4}|20\d{2})\b/i);
            if (itemPaMatch) {
              const rawItemPa = itemPaMatch[1];
              itemPA = /^\d{4}$/.test(rawItemPa)
                ? isDecimoTerceiroDoc
                  ? `13º/${rawItemPa}`
                  : rawItemPa
                : normalizarPeriodoApuracao(rawItemPa);
            }

            const itemVencMatch = nextL1.match(/Vencimento:(\d{2}\/\d{2}\/\d{4})/i);
            if (itemVencMatch) itemVenc = itemVencMatch[1];

            if (i + 2 < lines.length) {
              const nextL2 = lines[i + 2];
              if (!nextL2.match(/^(\d{4})\s+/) && !nextL2.startsWith('Totais') && !nextL2.includes('SENDA') && nextL2.includes('PA:')) {
                detalhe += ' ' + nextL2.trim();
                const itemPaMatch2 = nextL2.match(/PA:\s*(\d{2}[º°o]?\/\d{4}|20\d{2})\b/i);
                if (itemPaMatch2) {
                  const rawItemPa2 = itemPaMatch2[1];
                  itemPA = /^\d{4}$/.test(rawItemPa2)
                    ? isDecimoTerceiroDoc
                      ? `13º/${rawItemPa2}`
                      : rawItemPa2
                    : normalizarPeriodoApuracao(rawItemPa2);
                }
                const itemVencMatch2 = nextL2.match(/Vencimento:(\d{2}\/\d{2}\/\d{4})/i);
                if (itemVencMatch2) itemVenc = itemVencMatch2[1];
              }
            }
          }
        }

        itens.push({
          id: `item_${codigo}_${itens.length + 1}`,
          codigo,
          denominacao: denomRaw,
          detalhe,
          periodoApuracao: itemPA,
          vencimento: itemVenc,
          principal,
          multa,
          juros,
          total,
          pagina: pageObj.pagina,
        });
      }
    }
  }

  // 10. Agrupamento e Totais por Código (acumulação em centavos inteiros)
  const mapaTotais = new Map<string, DarfCodigoTotal>();
  let somaItensCents = 0;

  for (const item of itens) {
    somaItensCents += toCents(item.total);
    const existente = mapaTotais.get(item.codigo);
    if (existente) {
      existente.quantidadeItens += 1;
      existente.valorTotal = addMoney(existente.valorTotal, item.total);
      existente.itens.push(item);
    } else {
      mapaTotais.set(item.codigo, {
        codigo: item.codigo,
        denominacao: item.denominacao,
        quantidadeItens: 1,
        valorTotal: item.total,
        itens: [item],
      });
    }
  }

  const somaItens = fromCents(somaItensCents);

  // Se o valor total do documento não foi pego no header, usa a soma ou a linha de totais
  if (valorTotal === 0 && somaItens > 0) {
    valorTotal = somaItens;
  }

  const diferenca = absDiffMoney(valorTotal, somaItens);
  const isValido = diferenca < 0.05 && itens.length > 0;

  let status: 'valido' | 'divergente' | 'erro' = isValido ? 'valido' : 'divergente';
  let mensagemStatus = isValido
    ? `Documento íntegro: ${itens.length} código(s) lido(s) com soma exata de ${formatMoedaBr(somaItens)}.`
    : `Divergência de valores: Total documento (${formatMoedaBr(valorTotal)}) != Soma dos códigos (${formatMoedaBr(somaItens)}).`;

  if (itens.length === 0) {
    status = 'erro';
    mensagemStatus = 'Não foi possível extrair a tabela de códigos e valores desta guia.';
  }

  // 11. Sugestão Inteligente de Condomínio no Sistema
  let condominioSugeridoId: string | undefined = undefined;
  let condominioSugeridoNome: string | undefined = undefined;

  if (condominiosDisponiveis && condominiosDisponiveis.length > 0) {
    // 1. Busca por CNPJ (identificador oficial primário e unívoco)
    if (cnpjLimpo && cnpjLimpo.length >= 8) {
      const byCnpj = condominiosDisponiveis.find((c) => {
        const cLimpo = String(c.cnpj || '').replace(/\D/g, '');
        return cLimpo && (cLimpo === cnpjLimpo || cLimpo.padStart(14, '0') === cnpjLimpo.padStart(14, '0'));
      });
      if (byCnpj) {
        condominioSugeridoId = byCnpj.id;
        condominioSugeridoNome = byCnpj.nome;
      }
    }

    // 2. Busca por Nome / Razão Social APENAS se:
    // - Não achou por CNPJ
    // - E o condomínio do Superlógica NÃO tem CNPJ conflitante (ou seja, não possui CNPJ cadastrado ou a guia não tem CNPJ)
    // - E a correspondência de nome for estrita, evitando falsos positivos entre condomínios diferentes (ex: Maison Renoir vs Residencial Renoir)
    if (!condominioSugeridoId && razaoSocial) {
      const cleanNorm = (str: string) =>
        str
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/\b(condominio|edificio|residencial|bloco|conjunto|assoc|associacao|do|da|de|dos|das|e)\b/g, ' ')
          .replace(/[^a-z0-9]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();

      const docClean = cleanNorm(razaoSocial);

      // Candidatos que NÃO possuem CNPJ conflitante com o CNPJ do documento
      const candidatosSemConflito = condominiosDisponiveis.filter((c) => {
        const cLimpo = String(c.cnpj || '').replace(/\D/g, '');
        // Se a guia tem CNPJ e o condomínio da Superlógica tem CNPJ diferente, eles são entidades distintas!
        if (cnpjLimpo && cLimpo && cLimpo !== cnpjLimpo && cLimpo.padStart(14, '0') !== cnpjLimpo.padStart(14, '0')) {
          return false;
        }
        return true;
      });

      // Correspondência Exata de Nome Normalizado
      const byExactName = candidatosSemConflito.find((c) => {
        const cClean = cleanNorm(c.nome);
        const cFantasiaClean = cleanNorm(c.fantasia || '');
        return docClean.length >= 4 && (cClean === docClean || (cFantasiaClean && cFantasiaClean === docClean));
      });

      if (byExactName) {
        condominioSugeridoId = byExactName.id;
        condominioSugeridoNome = byExactName.nome;
      }
    }
  }

  // Se não foi encontrado no cadastro do sistema (ou se não pertence a nenhum condomínio ativo):
  // O nome sugerido DEVE SER a Razão Social da própria Guia (ex: 'CONDOMINIO DO EDIFICIO RESIDENCIAL RENOIR')
  // e NUNCA o nome de outro condomínio cadastrado com CNPJ diferente!
  if (!condominioSugeridoId) {
    condominioSugeridoNome = razaoSocial || 'Condomínio Não Cadastrado';
  }

  return {
    id: `darf_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
    nomeArquivo: file.name,
    tamanhoBytes: file.size,
    numPaginas: pdfDoc.numPages,
    cnpj,
    cnpjLimpo,
    razaoSocial,
    periodoApuracao,
    dataVencimento,
    dataEmissao,
    numeroDocumento,
    numeroRecibo,
    codigoBarras,
    linhaDigitavel,
    valorTotal,
    itens,
    totaisPorCodigo: Array.from(mapaTotais.values()),
    somaItens,
    diferenca,
    status,
    mensagemStatus,
    condominioSugeridoId,
    condominioSugeridoNome,
    cadastradoNoSuperlogica: !!condominioSugeridoId,
    criadoEm: new Date().toISOString(),
    rawText: fullText,
  };
}

/**
 * Leitor Algorítmico do Relatório "Resumo de Impostos" (Nasajon Persona SQL - PDF de ~90 páginas)
 */
export async function parsePersonaSqlReport(file: File): Promise<PersonaSqlRelatorio> {
  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer) });
  const pdfDoc = await loadingTask.promise;

  const paginasTexto = await extrairLinhasTextoPdf(pdfDoc);
  const condominiosExtraidos: PersonaSqlCondominioData[] = [];
  let competenciaGlobal = '';

  for (const p of paginasTexto) {
    const pageText = p.linhas.join('\n');

    // 1. Competência (ex: "Resumo de Impostos de Agosto/2026" ou "Resumo de Impostos de 13º Salário/2026")
    let comp = '';
    const compMatch = pageText.match(
      /Resumo\s+de\s+Impostos\s+de\s+(13\s*[º°o]?\s*(?:sal[áa]rio)?|[a-zç]+)\s*(?:\/|\s+)\s*(\d{4})/i
    );
    if (compMatch) {
      const rawPrefix = compMatch[1].trim();
      comp = /^13\b/i.test(rawPrefix)
        ? `13º/${compMatch[2]}`
        : normalizarPeriodoApuracao(`${rawPrefix}/${compMatch[2]}`);
      if (!competenciaGlobal) competenciaGlobal = comp;
    }

    // 2. CNPJ
    let cnpj = '';
    let cnpjLimpo = '';
    const cnpjMatch = pageText.match(/CNPJ\s*:\s*(\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})/i) ||
                      pageText.match(/\b(\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})\b/);
    if (cnpjMatch) {
      cnpj = cnpjMatch[1];
      cnpjLimpo = cnpj.replace(/\D/g, '');
    }

    // 3. Empresa
    let empresaId = '';
    const empMatch = pageText.match(/Empresa\s*:\s*(\d+)/i);
    if (empMatch) empresaId = empMatch[1];

    // 4. Estabelecimento / Nome do Condomínio
    let estabelecimento = '';
    let nomeCondominio = '';
    const estabMatch = pageText.match(/Estabelecimento\s*:\s*(?:(\d+)\s*-\s*)?([^\n\r]+)/i);
    if (estabMatch) {
      estabelecimento = estabMatch[0].trim();
      nomeCondominio = estabMatch[2]?.trim() || '';
    }
    if (!nomeCondominio) {
      const condLine = p.linhas.find((l) => l.toLowerCase().includes('condominio') || l.toLowerCase().includes('condomínio'));
      if (condLine) {
        nomeCondominio = condLine.trim();
        estabelecimento = condLine.trim();
      }
    }

    // 5. Data Emissão do Relatório
    let dataEmissaoRelatorio = '';
    const emMatch = pageText.match(/\b(\d{2}\/\d{2}\/\d{4})\s+\d{2}:\d{2}:\d{2}\b/);
    if (emMatch) dataEmissaoRelatorio = emMatch[1];

    // 6. INSS: (+) Contribuição Sobre Contribuintes Individuais
    let inssContribuicaoIndividuais = 0;
    const inssContribMatch = pageText.match(/(?:Contribui[^\n\r]+Sobre\s+Contribuintes\s+Individuais)[\s\S]*?([0-9]{1,3}(?:\.[0-9]{3})*,[0-9]{2})/i);
    if (inssContribMatch) {
      inssContribuicaoIndividuais = parseMoedaBr(inssContribMatch[1]);
    }

    // 7. INSS: (+) Segurados (Contribuintes Individuais)
    let inssSeguradosIndividuais = 0;
    const inssSegMatch = pageText.match(/(?:Segurados\s*\(\s*Contribuintes\s+Individuais\s*\))[\s\S]*?([0-9]{1,3}(?:\.[0-9]{3})*,[0-9]{2})/i);
    if (inssSegMatch) {
      inssSeguradosIndividuais = parseMoedaBr(inssSegMatch[1]);
    }

    const inssTotalIndividuais = addMoney(inssContribuicaoIndividuais, inssSeguradosIndividuais);

    // 8. INSS: (+) Contribuição Sobre Funcionários
    let inssContribuicaoFuncionarios = 0;
    const inssFuncMatch = pageText.match(/(?:Contribui[^\n\r]+Sobre\s+Funcion[^\n\r]+)[\s\S]*?([0-9]{1,3}(?:\.[0-9]{3})*,[0-9]{2})/i);
    if (inssFuncMatch) inssContribuicaoFuncionarios = parseMoedaBr(inssFuncMatch[1]);

    // 9. INSS: (+) Segurados (Funcionários)
    let inssSeguradosFuncionarios = 0;
    const inssSegFuncMatch = pageText.match(/(?:Segurados\s*\(\s*Funcion[^\n\r]+\))[\s\S]*?([0-9]{1,3}(?:\.[0-9]{3})*,[0-9]{2})/i);
    if (inssSegFuncMatch) inssSeguradosFuncionarios = parseMoedaBr(inssSegFuncMatch[1]);

    // 10. INSS: Total Líquido
    let inssTotalLiquido = 0;
    const inssTotLiqMatch = pageText.match(/(?:Total\s+L[íi]quido)[\s\S]*?([0-9]{1,3}(?:\.[0-9]{3})*,[0-9]{2})/i);
    if (inssTotLiqMatch) inssTotalLiquido = parseMoedaBr(inssTotLiqMatch[1]);

    // 11. IR: IR sobre Contribuintes Individuais
    let irContribuintesIndividuais = 0;
    const irIndivMatch = pageText.match(/(?:IR\s+sobre\s+Contribuintes\s+Individuais)[\s\S]*?([0-9]{1,3}(?:\.[0-9]{3})*,[0-9]{2})/i);
    if (irIndivMatch) {
      irContribuintesIndividuais = parseMoedaBr(irIndivMatch[1]);
    }

    // 12. IR: IR sobre Funcionários(Folha)
    let irFuncionariosFolha = 0;
    const irFolhaMatch = pageText.match(/(?:IR\s+sobre\s+Funcion[^\n\r]*\(\s*Folha\s*\))[\s\S]*?([0-9]{1,3}(?:\.[0-9]{3})*,[0-9]{2})/i);
    if (irFolhaMatch) irFuncionariosFolha = parseMoedaBr(irFolhaMatch[1]);

    // 13. IR: Total a Recolher
    let irTotalRecolher = 0;
    const irTotMatch = pageText.match(/(?:Total\s+a\s+Recolher)[\s\S]*?([0-9]{1,3}(?:\.[0-9]{3})*,[0-9]{2})/i);
    if (irTotMatch) irTotalRecolher = parseMoedaBr(irTotMatch[1]);

    if (cnpjLimpo || nomeCondominio) {
      condominiosExtraidos.push({
        pagina: p.pagina,
        cnpj,
        cnpjLimpo,
        nomeCondominio,
        estabelecimento,
        empresaId,
        competencia: comp || competenciaGlobal,
        dataEmissaoRelatorio,
        inssContribuicaoFuncionarios,
        inssContribuicaoIndividuais,
        inssSeguradosFuncionarios,
        inssSeguradosIndividuais,
        inssTotalIndividuais,
        inssTotalLiquido,
        irFuncionariosFolha,
        irFuncionariosFerias: 0,
        irContribuintesIndividuais,
        irTotalRecolher,
      });
    }
  }

  return {
    nomeArquivo: file.name,
    tamanhoBytes: file.size,
    totalPaginas: pdfDoc.numPages,
    competenciaGlobal,
    condominios: condominiosExtraidos,
    dataUpload: new Date().toISOString(),
  };
}

/**
 * Vincula e cruza os dados dos DARFs com o relatório Persona SQL
 */
export function vincularDarfComPersonaSql(
  darfs: DarfDocumento[],
  relatorio?: PersonaSqlRelatorio | null
): DarfDocumento[] {
  if (!relatorio || !relatorio.condominios || relatorio.condominios.length === 0) {
    return darfs.map((d) => ({ ...d, dadosPersonaSql: undefined }));
  }

  return darfs.map((darf) => {
    const darfCnpjLimpo = darf.cnpjLimpo;
    const darfPa = darf.periodoApuracao;

    // Busca por CNPJ + Competência
    let dadosEncontrados = relatorio.condominios.find((c) => {
      const matchCnpj = darfCnpjLimpo && c.cnpjLimpo && (
        c.cnpjLimpo === darfCnpjLimpo ||
        c.cnpjLimpo.padStart(14, '0') === darfCnpjLimpo.padStart(14, '0')
      );
      if (!matchCnpj) return false;
      if (darfPa && c.competencia) {
        return c.competencia === darfPa;
      }
      return true;
    });

    // Se não achou por CNPJ, tenta por nome
    if (!dadosEncontrados && darf.razaoSocial) {
      const normDarf = darf.razaoSocial.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      dadosEncontrados = relatorio.condominios.find((c) => {
        const normRel = c.nomeCondominio.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        return normDarf.includes(normRel) || normRel.includes(normDarf);
      });
    }

    return {
      ...darf,
      dadosPersonaSql: dadosEncontrados,
    };
  });
}

/**
 * Processador em Lote de Múltiplos Arquivos PDF com controle de concorrência e progresso
 */
export async function parseLoteDarfPdfs(
  files: File[],
  condominios: CondominioItem[],
  onProgress?: (processados: number, total: number, atual?: DarfDocumento) => void
): Promise<DarfDocumento[]> {
  const resultados: DarfDocumento[] = [];
  const total = files.length;
  let processados = 0;

  // Processa em lotes concorrentes de 4 para máxima velocidade sem travar a thread
  const CONCURRENCY = 4;
  for (let i = 0; i < files.length; i += CONCURRENCY) {
    const chunk = files.slice(i, i + CONCURRENCY);
    const promises = chunk.map(async (file) => {
      try {
        const doc = await parseDarfPdf(file, condominios);
        processados++;
        if (onProgress) onProgress(processados, total, doc);
        return doc;
      } catch (err: unknown) {
        processados++;
        const errMessage = err instanceof Error ? err.message : String(err || '');
        const erroDoc: DarfDocumento = {
          id: `darf_err_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
          nomeArquivo: file.name,
          tamanhoBytes: file.size,
          numPaginas: 0,
          cnpj: '',
          cnpjLimpo: '',
          razaoSocial: '',
          periodoApuracao: '',
          dataVencimento: '',
          dataEmissao: '',
          numeroDocumento: '',
          valorTotal: 0,
          itens: [],
          totaisPorCodigo: [],
          somaItens: 0,
          diferenca: 0,
          status: 'erro',
          mensagemStatus: `Erro ao processar PDF: ${errMessage || 'Arquivo corrompido ou formato não suportado'}`,
          criadoEm: new Date().toISOString(),
        };
        if (onProgress) onProgress(processados, total, erroDoc);
        return erroDoc;
      }
    });

    const chunkResults = await Promise.all(promises);
    resultados.push(...chunkResults);
  }

  return resultados;
}

export interface DocumentoParaDuplicidade {
  id: string;
  nomeArquivo: string;
  cnpj?: string;
  cnpjLimpo?: string;
  razaoSocial?: string;
  condominioSugeridoId?: string;
  condominioSugeridoNome?: string;
  cadastradoNoSuperlogica?: boolean;
  periodoApuracao?: string;
  dataVencimento?: string;
  valorTotal: number;
  codigoBarras?: string;
  linhaDigitavel?: string;
  numeroDocumento?: string;
  numeroGuia?: string;
  status?: 'valido' | 'divergente' | 'erro';
}

export interface GrupoDuplicidade<T extends DocumentoParaDuplicidade> {
  key: string;
  condominioNome: string;
  condominioId?: string;
  cnpj?: string;
  cadastrado: boolean;
  documentos: T[];
  documentoIdenticoProvavel: boolean;
}

export interface AnaliseDuplicidades<T extends DocumentoParaDuplicidade> {
  grupos: GrupoDuplicidade<T>[];
  docIdParaGrupo: Map<string, GrupoDuplicidade<T>>;
  totalCondominiosDuplicados: number;
  totalDocumentosEmDuplicidade: number;
}

/**
 * Analisa uma lista de guias (DARF ou FGTS) e detecta se o mesmo condomínio
 * possui mais de um lançamento carregado (inclusive arquivos PDF com nomes diferentes).
 */
export function detectarDuplicidadesCondominio<T extends DocumentoParaDuplicidade>(
  docs: T[]
): AnaliseDuplicidades<T> {
  const gruposMap = new Map<
    string,
    {
      key: string;
      condominioNome: string;
      condominioId?: string;
      cnpj?: string;
      cadastrado: boolean;
      documentos: T[];
    }
  >();

  for (const doc of docs) {
    if (!doc) continue;

    let key = '';
    let condominioNome = '';

    if (doc.condominioSugeridoId) {
      key = `id:${String(doc.condominioSugeridoId).trim()}`;
      condominioNome =
        doc.condominioSugeridoNome ||
        doc.razaoSocial ||
        `Condomínio #${doc.condominioSugeridoId}`;
    } else if (doc.cnpjLimpo && doc.cnpjLimpo.replace(/\D/g, '').length >= 8) {
      const cnpjNorm = doc.cnpjLimpo.replace(/\D/g, '').padStart(14, '0');
      key = `cnpj:${cnpjNorm}`;
      condominioNome =
        doc.razaoSocial ||
        doc.condominioSugeridoNome ||
        `CNPJ ${doc.cnpj || doc.cnpjLimpo}`;
    } else if (doc.razaoSocial && doc.razaoSocial.trim().length >= 3) {
      const nomeNorm = doc.razaoSocial
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      key = `nome:${nomeNorm}`;
      condominioNome = doc.razaoSocial.trim();
    } else {
      continue;
    }

    const existente = gruposMap.get(key);
    if (existente) {
      existente.documentos.push(doc);
      if (!existente.cnpj && doc.cnpj) existente.cnpj = doc.cnpj;
      if (!existente.cadastrado && doc.cadastradoNoSuperlogica) {
        existente.cadastrado = true;
      }
      if (!existente.condominioId && doc.condominioSugeridoId) {
        existente.condominioId = doc.condominioSugeridoId;
      }
    } else {
      gruposMap.set(key, {
        key,
        condominioNome,
        condominioId: doc.condominioSugeridoId,
        cnpj: doc.cnpj,
        cadastrado: Boolean(doc.cadastradoNoSuperlogica),
        documentos: [doc],
      });
    }
  }

  const grupos: GrupoDuplicidade<T>[] = [];
  const docIdParaGrupo = new Map<string, GrupoDuplicidade<T>>();

  for (const grupo of gruposMap.values()) {
    if (grupo.documentos.length <= 1) continue;

    // Verifica se há indício forte de ser o mesmo documento importado com outro nome
    let documentoIdenticoProvavel = false;
    for (let i = 0; i < grupo.documentos.length && !documentoIdenticoProvavel; i++) {
      for (let j = i + 1; j < grupo.documentos.length; j++) {
        const a = grupo.documentos[i];
        const b = grupo.documentos[j];

        const barrasA = (a.codigoBarras || a.linhaDigitavel || '').replace(/\s+/g, '');
        const barrasB = (b.codigoBarras || b.linhaDigitavel || '').replace(/\s+/g, '');
        if (barrasA && barrasB && barrasA === barrasB) {
          documentoIdenticoProvavel = true;
          break;
        }

        const numA = (a.numeroDocumento || a.numeroGuia || '').trim();
        const numB = (b.numeroDocumento || b.numeroGuia || '').trim();
        if (numA && numB && numA === numB) {
          documentoIdenticoProvavel = true;
          break;
        }

        const valA = Math.round((a.valorTotal || 0) * 100);
        const valB = Math.round((b.valorTotal || 0) * 100);
        const paA = (a.periodoApuracao || '').trim();
        const paB = (b.periodoApuracao || '').trim();
        if (valA > 0 && valA === valB && (!paA || !paB || paA === paB)) {
          documentoIdenticoProvavel = true;
          break;
        }
      }
    }

    const grupoFinal: GrupoDuplicidade<T> = {
      ...grupo,
      documentoIdenticoProvavel,
    };

    grupos.push(grupoFinal);
    for (const d of grupoFinal.documentos) {
      docIdParaGrupo.set(d.id, grupoFinal);
    }
  }

  // Prioriza cadastrados e prováveis cópias idênticas no topo do aviso
  grupos.sort((a, b) => {
    if (a.cadastrado !== b.cadastrado) return a.cadastrado ? -1 : 1;
    if (a.documentoIdenticoProvavel !== b.documentoIdenticoProvavel) {
      return a.documentoIdenticoProvavel ? -1 : 1;
    }
    return b.documentos.length - a.documentos.length;
  });

  const totalDocumentosEmDuplicidade = grupos.reduce(
    (acc, g) => acc + g.documentos.length,
    0
  );

  return {
    grupos,
    docIdParaGrupo,
    totalCondominiosDuplicados: grupos.length,
    totalDocumentosEmDuplicidade,
  };
}

