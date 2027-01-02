import * as pdfjsLib from 'pdfjs-dist';
import pako from 'pako';
import { CondominioItem } from '../types';
import { parseMoedaBr, formatMoedaBr, normalizarPeriodoApuracao } from './darfParser';
import { roundMoney2, addMoney, subMoney, absDiffMoney } from './money';

interface FgtsPdfTextItem {
  str?: string;
  transform: number[];
  width?: number;
  fontName?: string;
}

interface FgtsPdfTextContentWithStyles {
  items: FgtsPdfTextItem[];
  styles?: Record<string, { fontFamily?: string }>;
}

// Configure PDF.js worker
if (typeof window !== 'undefined') {
  try {
    pdfjsLib.GlobalWorkerOptions.workerSrc = `${import.meta.env.BASE_URL}pdf.worker.min.mjs`;
  } catch (e) {
    console.warn('[PDF.js FGTS] Worker setup notice:', e);
  }
}

export interface FgtsItemDetalhamento {
  id: string;
  descricao: string;
  tipo: 'fgts' | 'consignado' | 'outro';
  valor: number;
  detalhe?: string;
}

export interface FgtsDocumento {
  id: string;
  nomeArquivo: string;
  tamanhoBytes: number;
  numPaginas: number;

  // Cabeçalho da Guia FGTS Digital (GFD)
  cnpj: string;               // ex: '03.653.342/0001-07' ou '03.653.342'
  cnpjLimpo: string;          // ex: '03653342000107' ou '03653342'
  razaoSocial: string;        // ex: 'CONDOMINIO DO EDIFICIO RESIDENCIAL PARK...'
  periodoApuracao: string;    // ex: '09/2026' ou '08/2026'
  dataVencimento: string;     // ex: '20/10/2026'
  dataEmissao: string;        // ex: '08/10/2026'
  numeroGuia: string;         // Identificador da Guia / Número
  codigoBarras?: string;
  linhaDigitavel?: string;
  pixCopiaECola?: string;

  // Valores Extraídos
  valorTotal: number;         // ex: 2415.63 ou 1852.76
  valorFgts: number;          // Conta 2.1.6 FGTS
  valorConsignado: number;    // Conta 2.1.8 Empréstimos Consignados
  temConsignado: boolean;

  // Detalhamento dos itens lidos
  itens: FgtsItemDetalhamento[];

  // Status de Integridade
  status: 'valido' | 'divergente' | 'erro';
  mensagemStatus: string;

  // Vínculo com Condomínio do Sistema Superlógica
  condominioSugeridoId?: string;
  condominioSugeridoNome?: string;
  cadastradoNoSuperlogica?: boolean;
  condominioAtivo?: boolean;

  // Metadados
  criadoEm: string;
  rawText?: string;
}

export interface ApropriacaoFgtsCalculada {
  codigoConta: string;
  nomeConta: string;
  valor: number;
  origem: string;
  complemento?: string;
}

/**
 * Verifica se um condomínio está ativo no cadastro do Superlógica
 */
export function isCondominioAtivo(cond?: CondominioItem | null): boolean {
  if (!cond) return false;
  if (cond.ativo === false) return false;
  const raw = cond.raw;
  if (raw) {
    if (raw.FL_ATIVO_COND !== undefined && (raw.FL_ATIVO_COND === '0' || raw.FL_ATIVO_COND === 0 || raw.FL_ATIVO_COND === false)) return false;
    if (raw.fl_ativo_cond !== undefined && (raw.fl_ativo_cond === '0' || raw.fl_ativo_cond === 0 || raw.fl_ativo_cond === false)) return false;
    if (raw.ST_STATUS_COND && String(raw.ST_STATUS_COND).toLowerCase().includes('inativ')) return false;
    if (raw.st_status_cond && String(raw.st_status_cond).toLowerCase().includes('inativ')) return false;
  }
  return true;
}

/**
 * Retorna as apropriações contábeis conforme a regra oficial do usuário:
 * - "2.1.6  FGTS" para o valor do FGTS normal
 * - "2.1.8  Empréstimos Consignados" para o valor do Consignado (quando houver)
 * Regra do complemento: Somente a referência e nada mais (ex: "09/2026")
 */
export function calcularApropriacoesFgts(doc: FgtsDocumento): ApropriacaoFgtsCalculada[] {
  const apropriacoes: ApropriacaoFgtsCalculada[] = [];

  const valFgts = roundMoney2(doc.valorFgts || 0);
  const valConsignado = roundMoney2(doc.valorConsignado || 0);
  // Complemento será somente a referência e nada mais (ex: "09/2026")
  const complementoReferencia = doc.periodoApuracao || '';

  if (valConsignado > 0) {
    if (valFgts > 0) {
      apropriacoes.push({
        codigoConta: '2.1.6',
        nomeConta: 'FGTS',
        valor: valFgts,
        origem: 'Guia FGTS Digital (FGTS Mensal)',
        complemento: complementoReferencia,
      });
    }

    apropriacoes.push({
      codigoConta: '2.1.8',
      nomeConta: 'Empréstimos Consignados',
      valor: valConsignado,
      origem: 'Guia FGTS Digital (Empréstimos Consignados)',
      complemento: complementoReferencia,
    });
  } else {
    // 100% da guia vai para FGTS 2.1.6
    apropriacoes.push({
      codigoConta: '2.1.6',
      nomeConta: 'FGTS',
      valor: doc.valorTotal,
      origem: 'Guia FGTS Digital (Integral)',
      complemento: complementoReferencia,
    });
  }

  return apropriacoes;
}

/**
 * Calcula a data de vencimento padrão do FGTS Digital (dia 20 do mês seguinte à competência)
 * Conforme Lei nº 14.438/2022 (FGTS Digital)
 */
export function calcularVencimentoPadraoFgts(competencia?: string): string {
  if (!competencia) return '';
  const m = competencia.trim().match(/^(\d{2})[º°]?\/(\d{4})$/);
  if (!m) return '';
  let mes = parseInt(m[1], 10);
  let ano = parseInt(m[2], 10);
  if (isNaN(mes) || isNaN(ano) || mes < 1 || mes > 13) return '';
  if (mes === 13) {
    mes = 1;
    ano += 1;
  } else {
    mes += 1;
    if (mes > 12) {
      mes = 1;
      ano += 1;
    }
  }
  const mesStr = String(mes).padStart(2, '0');
  return `20/${mesStr}/${ano}`;
}

export function shiftGfdChar(code: number): number {
  if (code === 0xa4) return 0xc0;      // À
  if (code >= 0x80) return code + 60;  // acentuadas
  return code + 27;                    // ASCII
}

export function decodeGfdString(raw: string): string {
  if (!raw) return '';
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    out += String.fromCharCode(shiftGfdChar(raw.charCodeAt(i)));
  }
  return out.replace(/\\/g, '');
}

// Detecta se a página usa a fonte "deslocada" (qualquer char de controle 0x05–0x1f)
export function pageUsaFonteDeslocada(items: ReadonlyArray<{ str?: string }>): boolean {
  return items.some((it) => /[\x05\x11-\x1f]/.test(it.str || ''));
}

/**
 * Colapsa espaçamentos residuais entre dígitos e pontuações
 * Mantido apenas para o fallback binário, usando [ \t] para não juntar quebras de linha
 */
export function collapseSpacedTokens(text: string): string {
  if (!text) return '';
  let s = text;
  for (let iter = 0; iter < 4; iter++) {
    s = s.replace(/(\d)[ \t]+([.,\/-])[ \t]*(\d)/g, '$1$2$3');
    s = s.replace(/(\d)[ \t]*([.,\/-])[ \t]+(\d)/g, '$1$2$3');
    s = s.replace(/(\d)[ \t]+(\d)/g, '$1$2');
  }
  return s;
}

/**
 * Extrator nativo direto dos streams binários do PDF usando pako
 * Usado como fallback caso o PDF.js encontre arquivos com estrutura atípica
 */
export function extractGfdTokensFromBinary(arrayBuffer: ArrayBuffer): string[] {
  const uint8 = new Uint8Array(arrayBuffer);
  let content = '';
  const chunkSize = 65536;
  for (let i = 0; i < uint8.length; i += chunkSize) {
    content += String.fromCharCode(...Array.from(uint8.subarray(i, i + chunkSize)));
  }

  const allObjMatches = content.matchAll(/(\d+)\s+0\s+obj[\s\S]*?stream[\r\n]+([\s\S]*?)[\r\n]+endstream/g);
  const decodedTokens: string[] = [];

  for (const om of allObjMatches) {
    const rawStreamStr = om[2];
    const rawBytes = new Uint8Array(rawStreamStr.length);
    for (let i = 0; i < rawStreamStr.length; i++) {
      rawBytes[i] = rawStreamStr.charCodeAt(i);
    }

    try {
      const decompressed = pako.inflate(rawBytes);
      let streamStr = '';
      for (let i = 0; i < decompressed.length; i += chunkSize) {
        streamStr += String.fromCharCode(...Array.from(decompressed.subarray(i, i + chunkSize)));
      }

      if (streamStr.includes('Tj') || streamStr.includes('TJ')) {
        const tokenRegex = /\((.*?)\)\s*Tj/g;
        let tm;
        while ((tm = tokenRegex.exec(streamStr)) !== null) {
          const raw = tm[1];
          const dec = collapseSpacedTokens(decodeGfdString(raw)).trim();
          if (dec) {
            decodedTokens.push(dec);
          }
        }
      }
    } catch {}
  }

  return decodedTokens;
}

/**
 * Faz a correspondência inteligente entre uma guia FGTS (CNPJ / Razão Social) e a lista de condomínios do Superlógica
 */
export function matchCondominioParaFgts(
  cnpjLimpo: string,
  razaoSocial: string,
  condominiosDisponiveis: CondominioItem[] = []
): {
  condominioSugeridoId?: string;
  condominioSugeridoNome?: string;
  condominioAtivo: boolean;
} {
  let condominioSugeridoId: string | undefined = undefined;
  let condominioSugeridoNome: string | undefined = undefined;
  let condominioAtivo: boolean = false;

  if (condominiosDisponiveis && condominiosDisponiveis.length > 0) {
    // Prioriza condomínios ativos na ordem de busca
    const condsOrdenados = condominiosDisponiveis.slice().sort((a, b) => {
      const aAtivo = isCondominioAtivo(a) ? 1 : 0;
      const bAtivo = isCondominioAtivo(b) ? 1 : 0;
      return bAtivo - aAtivo;
    });

    // A) Busca por CNPJ (14 dígitos ou 8 dígitos raiz)
    if (cnpjLimpo && cnpjLimpo.length >= 8) {
      const raiz8 = cnpjLimpo.slice(0, 8);
      const byCnpj = condsOrdenados.find((c) => {
        const cLimpo = String(c.cnpj || '').replace(/\D/g, '');
        return (
          cLimpo &&
          (cLimpo === cnpjLimpo ||
            cLimpo.startsWith(raiz8) ||
            raiz8.startsWith(cLimpo.slice(0, 8)))
        );
      });
      if (byCnpj) {
        condominioSugeridoId = byCnpj.id;
        condominioSugeridoNome = byCnpj.nome;
        condominioAtivo = isCondominioAtivo(byCnpj);
      }
    }

    // B) Busca por Razão Social / Nome do Condomínio APENAS se:
    // - Não encontrou por CNPJ
    // - E o condomínio não tiver CNPJ conflitante cadastrado no Superlógica
    if (!condominioSugeridoId && razaoSocial) {
      const cleanNorm = (str: string) =>
        str
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(
            /\b(condominio|edificio|residencial|bloco|conjunto|assoc|associacao|do|da|de|dos|das|e|ltda|me|epp)\b/g,
            ' '
          )
          .replace(/[^a-z0-9]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();

      const docClean = cleanNorm(razaoSocial);

      const candidatosSemConflito = condsOrdenados.filter((c) => {
        const cLimpo = String(c.cnpj || '').replace(/\D/g, '');
        if (cnpjLimpo && cLimpo && cLimpo !== cnpjLimpo && cLimpo.padStart(14, '0') !== cnpjLimpo.padStart(14, '0')) {
          return false;
        }
        return true;
      });

      const byExactName = candidatosSemConflito.find((c) => {
        const cClean = cleanNorm(c.nome);
        const cFantasiaClean = cleanNorm(c.fantasia || '');
        return docClean.length >= 4 && (cClean === docClean || (cFantasiaClean && cFantasiaClean === docClean));
      });

      if (byExactName) {
        condominioSugeridoId = byExactName.id;
        condominioSugeridoNome = byExactName.nome;
        condominioAtivo = isCondominioAtivo(byExactName);
      }
    }
  }

  return { condominioSugeridoId, condominioSugeridoNome, condominioAtivo };
}

/**
 * Faz o parsing robusto do texto e tokens da guia FGTS Digital (GFD)
 */
export function parseFgtsText(
  fullText: string,
  allLines: string[],
  nomeArquivo: string = 'guia_fgts.pdf',
  tamanhoBytes: number = 0,
  numPaginas: number = 1,
  condominiosDisponiveis: CondominioItem[] = []
): FgtsDocumento {
  const normalizedText = fullText;
  const normalizedLines = allLines;

  let cnpj = '';
  let cnpjLimpo = '';
  let razaoSocial = '';
  let periodoApuracao = '';
  let dataVencimento = '';
  let dataEmissao = '';
  let numeroGuia = '';
  let linhaDigitavel = '';
  let codigoBarras = '';
  let pixCopiaECola = '';

  // 1. Extração do CNPJ / CPF
  // Suporta formato completo (03.653.342/0001-07), raiz de 8 dígitos (03.653.342), 14 dígitos diretos ou Tag de 8 dígitos

  const cnpjCompletoMatch = normalizedText.match(/\b(\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})\b/);
  const cnpjRaizMatch = normalizedText.match(/\b(\d{2}\.\d{3}\.\d{3})\b(?!\/\d{4})/);
  const cnpj14Match = normalizedText.match(/\b(\d{14})\b/);
  const tagCnpjMatch =
    normalizedText.match(/\bTag[\s\S]{0,35}?(\d{8})\b/i) ||
    normalizedText.match(/\b(\d{8})\s+\d{2}\/\d{4}\b/);
  const cpfMatch = normalizedText.match(/\b(\d{3}\.\d{3}\.\d{3}-\d{2})\b/);

  if (cnpjCompletoMatch) {
    cnpj = cnpjCompletoMatch[1];
    cnpjLimpo = cnpj.replace(/\D/g, '');
  } else if (cnpjRaizMatch) {
    cnpj = cnpjRaizMatch[1];
    cnpjLimpo = cnpj.replace(/\D/g, '');
  } else if (cnpj14Match) {
    const raw = cnpj14Match[1];
    cnpj = `${raw.slice(0, 2)}.${raw.slice(2, 5)}.${raw.slice(5, 8)}/${raw.slice(8, 12)}-${raw.slice(12)}`;
    cnpjLimpo = raw;
  } else if (tagCnpjMatch) {
    cnpj = tagCnpjMatch[1];
    cnpjLimpo = cnpj;
  } else if (cpfMatch) {
    cnpj = cpfMatch[1];
    cnpjLimpo = cnpj.replace(/\D/g, '');
  }

  // 2. Extração da Razão Social / Nome do Empregador
  for (let i = 0; i < normalizedLines.length; i++) {
    const line = normalizedLines[i];
    const norm = line.toLowerCase();

    // Padrão GFD: linha com CNPJ e Nome, ex: "03.653.342 CONDOMINIO DO EDIFICIO..." ou "72.791.445 KIMENZ EQUIPAMENTOS LTDA"
    const cnpjAndNameMatch = line.match(
      /^\s*(?:\d{2}\.\d{3}\.\d{3}(?:\/\d{4}-\d{2})?|\d{3}\.\d{3}\.\d{3}-\d{2})\s+([^\n\r]{3,})/i
    );
    if (cnpjAndNameMatch) {
      let cand = cnpjAndNameMatch[1].trim();
      const trailingDateMatch = cand.match(/\s+(\d{2}\/\d{2}\/\d{4})\s*$/);
      if (trailingDateMatch) {
        cand = cand.replace(/\s+\d{2}\/\d{2}\/\d{4}\s*$/, '').trim();
      }
      if (!/^(pagar|valor|núm|gfd|às|composição|competência)/i.test(cand)) {
        razaoSocial = cand;
        break;
      }
    }

    if (
      norm.includes('nome/razao social') ||
      norm.includes('nome/razão social') ||
      norm.includes('razao social do empregador') ||
      norm.includes('razão social do empregador') ||
      norm.includes('nome do empregador')
    ) {
      for (let j = i + 1; j <= Math.min(i + 4, normalizedLines.length - 1); j++) {
        const nextL = normalizedLines[j].trim();
        const cleaned = nextL
          .replace(/^\d{2}\.\d{3}\.\d{3}(?:\/\d{4}-\d{2})?\s*/, '')
          .replace(/^\d{3}\.\d{3}\.\d{3}-\d{2}\s*/, '')
          .replace(/\s+\d{2}\/\d{2}\/\d{4}\s*$/, '')
          .trim();
        if (
          cleaned.length >= 4 &&
          !/^(pagar|valor|núm|gfd|às|composição|competência|\d{2}\/|cpf|cnpj)/i.test(cleaned)
        ) {
          razaoSocial = cleaned;
          break;
        }
      }
      if (razaoSocial) break;
    }
  }

  // Se não achou, procura por CONDOMINIO, EDIFICIO, RESIDENCIAL, etc.
  if (!razaoSocial) {
    const condMatch = normalizedText.match(
      /\b((?:CONDOM[IÍ]NIO|EDIF[IÍ]CIO|RESIDENCIAL|ASSOCIA[ÇC][ÃA]O)[^\n\r]{3,70})/i
    );
    if (condMatch) {
      razaoSocial = condMatch[1].replace(/\s+\d{2}\/\d{2}\/\d{4}\s*$/, '').trim();
    }
  }

  // 3. Competência / Período de Apuração (ex: '09/2026', '08/2026', '13º/2026')
  const explicit13Comp = normalizedText.match(/(?<![\d\/])(13[º°]\/20\d{2})\b/);
  const tagComp =
    normalizedText.match(/\b(?:\d{8}|\d{2}\.\d{3}\.\d{3})\s+(\d{2}[º°]?\/\d{4})\s+MENSAL/i) ||
    normalizedText.match(/\b\d{8}\s+(\d{2}[º°]?\/\d{4})\s+MENSAL/i) ||
    normalizedText.match(/\b\d{8}\s+(\d{2}[º°]?\/\d{4})\b/);
  const compMatch = normalizedText.match(
    /(?:Compet[êe]ncia|M[êe]s\s+de\s+Apura[çc][ãa]o|PA)[\s\S]{0,160}?((?:0[1-9]|1[0-3])[º°]?\/20\d{2})/i
  );
  const anyComp = normalizedText.match(/(?<![\d\/])((?:0[1-9]|1[0-3])[º°]?\/20\d{2})\b/);

  if (explicit13Comp) {
    periodoApuracao = normalizarPeriodoApuracao(explicit13Comp[1]);
  } else if (tagComp) {
    periodoApuracao = normalizarPeriodoApuracao(tagComp[1]);
  } else if (compMatch) {
    periodoApuracao = normalizarPeriodoApuracao(compMatch[1]);
  } else if (anyComp) {
    periodoApuracao = normalizarPeriodoApuracao(anyComp[1]);
  }

  // 4. Data de Emissão da Guia (Data de geração / emissão)
  const emissaoComHora =
    normalizedText.match(/(?:Data\s+de\s+gera[çc][ãa]o\s+da\s+Guia|Data\s+da\s+gera[çc][ãa]o|Emitido\s+em|Data\s+de\s+Emiss[ãa]o|Gerado\s+em)?[\s\S]{0,35}?\b(\d{2}\/\d{2}\/\d{4})\s+[àa]s\s+\d{2}:\d{2}(?::\d{2})?\b/i) ||
    normalizedText.match(/\b(\d{2}\/\d{2}\/\d{4})\s+[àa]s\s+\d{2}:\d{2}/i);

  const emissaoSemHora = normalizedText.match(
    /(?:Data\s+de\s+gera[çc][ãa]o\s+da\s+Guia|Data\s+da\s+gera[çc][ãa]o|Data\s+de\s+Emiss[ãa]o|Data\s+da\s+Emiss[ãa]o|Emitido\s+em|Emiss[ãa]o|Gerado\s+em)[\s\S]{0,40}?(\d{2}\/\d{2}\/\d{4})/i
  );

  if (emissaoComHora) {
    dataEmissao = emissaoComHora[1];
  } else if (emissaoSemHora) {
    dataEmissao = emissaoSemHora[1];
  }

  // 5. Data de Vencimento
  // Estratégia A: Rótulo de vencimento seguido de data (tolerante a acentos e variações)
  const vencRotuloAntes = normalizedText.match(
    /(?:Pagar\s+este\s+documento[^\n\r]{0,25}|Pagar\s+at[ée]?[^\n\r]{0,15}|Data\s+de\s+Vencimento|Data\s+do\s+Vencimento|Vencimento\s+da\s+Guia|Vencimento|Data\s+Limite[^\n\r]{0,25})[\s\S]{0,80}?\b(\d{2}\/\d{2}\/\d{4})\b/i
  );

  // Estratégia B: Data seguida do rótulo de vencimento (quando ordem vertical/horizontal do PDF coloca valor antes)
  const vencRotuloDepois = normalizedText.match(
    /\b(\d{2}\/\d{2}\/\d{4})\b[\s\S]{0,80}?(?:Pagar\s+este\s+documento|Pagar\s+at[ée]?|Data\s+de\s+Vencimento|Vencimento|Data\s+Limite)/i
  );

  if (vencRotuloAntes) {
    dataVencimento = vencRotuloAntes[1];
  } else if (vencRotuloDepois) {
    dataVencimento = vencRotuloDepois[1];
  }

  // Estratégia C: Busca por linhas que contêm termos de vencimento
  if (!dataVencimento) {
    for (let i = 0; i < normalizedLines.length; i++) {
      const line = normalizedLines[i];
      if (/pagar|vencimento|venc\b|limite/i.test(line)) {
        const dMatch = line.match(/\b(\d{2}\/\d{2}\/\d{4})\b/);
        if (dMatch && (!dataEmissao || dMatch[1] !== dataEmissao)) {
          dataVencimento = dMatch[1];
          break;
        }
        if (i + 1 < normalizedLines.length) {
          const nextDMatch = normalizedLines[i + 1].match(/\b(\d{2}\/\d{2}\/\d{4})\b/);
          if (nextDMatch && (!dataEmissao || nextDMatch[1] !== dataEmissao)) {
            dataVencimento = nextDMatch[1];
            break;
          }
        }
      }
    }
  }

  // Estratégia D: Inspeção de todas as datas no documento
  // Na GFD existem tipicamente 2 datas completas: Emissão (ex: 08/10/2026) e Vencimento (ex: 20/10/2026)
  if (!dataVencimento) {
    const allDocDates = Array.from(normalizedText.matchAll(/\b(\d{2}\/\d{2}\/\d{4})\b/g)).map((m) => m[1]);
    const distinctDates = Array.from(new Set(allDocDates));
    const otherDates = distinctDates.filter((d) => d !== dataEmissao);
    // Prioriza data com dia 20 (regra oficial FGTS Digital) ou faixa 15-25
    const vencTipico =
      otherDates.find((d) => /^20\//.test(d)) ||
      otherDates.find((d) => /^(?:1[89]|2[0-5])\//.test(d)) ||
      otherDates[0];
    if (vencTipico) {
      dataVencimento = vencTipico;
    }
  }

  // Estratégia E: Fallback padrão FGTS Digital (dia 20 do mês seguinte à competência)
  if (!dataVencimento && periodoApuracao) {
    dataVencimento = calcularVencimentoPadraoFgts(periodoApuracao);
  }

  // Fallback para emissão caso não tenha sido encontrada
  if (!dataEmissao) {
    dataEmissao = dataVencimento || '';
  }

  // 6. Identificador da Guia / Número
  const idGuiaMatch =
    normalizedText.match(
      /(?:Identificador|ID\s+da\s+Guia|N[úu]mero\s+da\s+Guia|N[úu]mero\s+do\s+Documento|N[ºo]\s+da\s+Guia)[\s\S]{0,35}?([0-9]{6,20}(?:-[0-9])?)/i
    ) || normalizedText.match(/\bTag[\s\S]{0,30}?(\d{8})\b/i);
  if (idGuiaMatch) {
    numeroGuia = idGuiaMatch[1].trim();
  }

  // 7. Código de barras / Linha Digitável
  const linhaDigMatch =
    normalizedText.match(/\b(8\d{10}\s+\d\s+\d{11}\s+\d\s+\d{11}\s+\d\s+\d{11}\s+\d)\b/) ||
    normalizedText.match(/\b(\d{11}\s+\d\s+\d{11}\s+\d\s+\d{11}\s+\d\s+\d{11}\s+\d)\b/);
  if (linhaDigMatch) {
    linhaDigitavel = linhaDigMatch[1];
    codigoBarras = linhaDigitavel.replace(/\s+/g, '');
  }

  // PIX Copia e Cola
  const pixMatch = normalizedText.match(/\b(000201[0-9A-Za-z$.%*+-\/:]+6304[0-9A-Fa-f]{4})\b/);
  if (pixMatch) {
    pixCopiaECola = pixMatch[1];
  }

  // 8. EXTRAÇÃO E SEPARAÇÃO DE VALORES: Total da Guia, FGTS (2.1.6) e Consignado (2.1.8)
  let valorTotal = 0;
  let valorConsignado = 0;
  let valorFgts = 0;
  let temConsignado = false;
  const itens: FgtsItemDetalhamento[] = [];

  // A) Total da Guia
  const mTotalGuia = normalizedText.match(
    /Total\s+da\s+Guia:?[\s\S]{0,35}?(?:R\$\s*)?([0-9]{1,3}(?:\.[0-9]{3})*,[0-9]{2})/i
  );
  const mValorTotalDoc = normalizedText.match(
    /(?:Valor\s+Total\s+do\s+Documento|Valor\s+Total\s+a\s+Recolher|Valor\s+Total\s+da\s+Guia|Total\s+a\s+Recolher|Total\s+Geral|Total\s+do\s+Documento)[\s\S]{0,45}?(?:R\$\s*)?([0-9]{1,3}(?:\.[0-9]{3})*,[0-9]{2})/i
  );
  const mValorRecolher = normalizedText.match(
    /Valor\s+a\s+recolher:?[\s\S]{0,45}?(?:R\$\s*)?([0-9]{1,3}(?:\.[0-9]{3})*,[0-9]{2})/i
  );

  if (mTotalGuia) {
    valorTotal = parseMoedaBr(mTotalGuia[1]);
  } else if (mValorTotalDoc) {
    valorTotal = parseMoedaBr(mValorTotalDoc[1]);
  } else if (mValorRecolher) {
    valorTotal = parseMoedaBr(mValorRecolher[1]);
  }

  // Se ainda estiver zerado, busca linha por linha
  if (valorTotal === 0) {
    for (const line of normalizedLines) {
      const normL = line.toLowerCase();
      if (
        normL.includes('total da guia') ||
        normL.includes('valor a recolher') ||
        normL.includes('total do documento') ||
        normL.includes('total geral')
      ) {
        const mm = line.match(/(?:R\$\s*)?([0-9]{1,3}(?:\.[0-9]{3})*,[0-9]{2})/);
        if (mm) {
          const v = parseMoedaBr(mm[1]);
          if (v > 0) {
            valorTotal = v;
            break;
          }
        }
      }
    }
  }

  // B) Total Consignado (Conta 2.1.8)
  const mTotalConsignado = normalizedText.match(
    /Total\s+Consignado:?[\s\S]{0,30}?(?:R\$\s*)?([0-9]{1,3}(?:\.[0-9]{3})*,[0-9]{2})/i
  );
  if (mTotalConsignado) {
    const valC = parseMoedaBr(mTotalConsignado[1]);
    if (valC > 0) {
      valorConsignado = valC;
      temConsignado = true;
    }
  }

  // Seção "Informações de recolhimentos do Consignado"
  if (valorConsignado === 0 && normalizedText.includes('Informações de recolhimentos do Consignado')) {
    const secConsignado = normalizedText.split('Informações de recolhimentos do Consignado')[1] || '';
    const pedacoAteObservacoes = secConsignado.split(/Observa[çc][õo]es|Total\s+da\s+Guia|PIX/i)[0] || '';
    const normSec = pedacoAteObservacoes.toLowerCase();
    if (!normSec.includes('não há') && !normSec.includes('nao ha')) {
      const moneyInConsignado = Array.from(
        pedacoAteObservacoes.matchAll(/([0-9]{1,3}(?:\.[0-9]{3})*,[0-9]{2})/g)
      )
        .map((m) => parseMoedaBr(m[1]))
        .filter((v) => v > 0);
      if (moneyInConsignado.length > 0) {
        valorConsignado = moneyInConsignado[0];
        temConsignado = true;
      }
    }
  }

  // C) Total FGTS (Conta 2.1.6)
  const mTotalFgts = normalizedText.match(
    /Total\s+FGTS:?[\s\S]{0,30}?(?:R\$\s*)?([0-9]{1,3}(?:\.[0-9]{3})*,[0-9]{2})/i
  );
  let valorFgtsEncontrado = 0;
  if (mTotalFgts) {
    valorFgtsEncontrado = parseMoedaBr(mTotalFgts[1]);
  }

  // D) Resolução Aritmética Precisa em centavos inteiros (FGTS vs Consignado vs Total)
  if (valorTotal > 0 && valorConsignado > 0) {
    if (
      valorFgtsEncontrado > 0 &&
      absDiffMoney(valorTotal, addMoney(valorFgtsEncontrado, valorConsignado)) < 0.05
    ) {
      valorFgts = valorFgtsEncontrado;
    } else {
      valorFgts = Math.max(0, subMoney(valorTotal, valorConsignado));
    }
  } else if (valorTotal > 0 && valorConsignado === 0) {
    if (valorFgtsEncontrado > 0 && valorFgtsEncontrado < valorTotal) {
      const diff = subMoney(valorTotal, valorFgtsEncontrado);
      valorFgts = valorFgtsEncontrado;
      valorConsignado = diff;
      temConsignado = true;
    } else {
      valorFgts = valorTotal;
      temConsignado = false;
    }
  } else if (valorTotal === 0 && (valorFgtsEncontrado > 0 || valorConsignado > 0)) {
    valorFgts = valorFgtsEncontrado;
    valorTotal = addMoney(valorFgts, valorConsignado);
  } else if (valorTotal === 0) {
    // Fallback inteligente: busca valores monetários no texto
    const allMoney = Array.from(normalizedText.matchAll(/([0-9]{1,3}(?:\.[0-9]{3})*,[0-9]{2})/g))
      .map((m) => parseMoedaBr(m[1]))
      .filter((v) => v > 0);
    if (allMoney.length > 0) {
      valorTotal = Math.max(...allMoney);
      valorFgts = valorTotal;
    }
  }

  if (valorFgts > 0) {
    itens.push({
      id: 'item_fgts_1',
      descricao: 'FGTS Mensal (Conta 2.1.6 FGTS)',
      tipo: 'fgts',
      valor: valorFgts,
    });
  }
  if (valorConsignado > 0) {
    itens.push({
      id: 'item_consignado_1',
      descricao: 'Empréstimos Consignados (Conta 2.1.8 Empréstimos Consignados)',
      tipo: 'consignado',
      valor: valorConsignado,
    });
  }

  // 9. Status de Integridade
  const somaCalculada = addMoney(valorFgts, valorConsignado);
  const diferenca = absDiffMoney(valorTotal, somaCalculada);
  const isValido = valorTotal > 0 && diferenca < 0.05;

  let status: 'valido' | 'divergente' | 'erro' = isValido ? 'valido' : 'divergente';
  let mensagemStatus = isValido
    ? temConsignado
      ? `Guia com Consignado: Total ${formatMoedaBr(valorTotal)} = FGTS (2.1.6: ${formatMoedaBr(valorFgts)}) + Consignado (2.1.8: ${formatMoedaBr(valorConsignado)}).`
      : `Guia íntegra: Total ${formatMoedaBr(valorTotal)} destinado integralmente ao FGTS (Conta 2.1.6).`
    : `Divergência de valores: Total documento (${formatMoedaBr(valorTotal)}) != Soma calculada (${formatMoedaBr(somaCalculada)}).`;

  if (valorTotal === 0) {
    status = 'erro';
    mensagemStatus = 'Não foi possível extrair o valor total desta guia FGTS.';
  }

  // 10. Sugestão Inteligente de Condomínio no Sistema Superlógica
  const match = matchCondominioParaFgts(cnpjLimpo, razaoSocial, condominiosDisponiveis);
  const condominioSugeridoId = match.condominioSugeridoId;
  const condominioAtivo = match.condominioAtivo;
  if (match.condominioSugeridoId && (!razaoSocial || razaoSocial.length < 3)) {
    razaoSocial = match.condominioSugeridoNome || razaoSocial;
  }
  const condominioSugeridoNome = match.condominioSugeridoNome || razaoSocial || 'Condomínio Não Cadastrado';

  return {
    id: `fgts_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
    nomeArquivo,
    tamanhoBytes,
    numPaginas,
    cnpj,
    cnpjLimpo,
    razaoSocial,
    periodoApuracao,
    dataVencimento,
    dataEmissao,
    numeroGuia,
    codigoBarras,
    linhaDigitavel,
    pixCopiaECola,
    valorTotal,
    valorFgts,
    valorConsignado,
    temConsignado,
    itens,
    status,
    mensagemStatus,
    condominioSugeridoId,
    condominioSugeridoNome,
    cadastradoNoSuperlogica: !!condominioSugeridoId,
    condominioAtivo,
    criadoEm: new Date().toISOString(),
    rawText: normalizedText,
  };
}

/**
 * Extrai o texto estruturado por linhas de cada página agrupando por coordenadas Y e X
 */
async function extrairLinhasTextoPdfFgts(
  pdfDoc: pdfjsLib.PDFDocumentProxy
): Promise<{ pagina: number; linhas: string[] }[]> {
  const paginasResultado: { pagina: number; linhas: string[] }[] = [];

  for (let numPag = 1; numPag <= pdfDoc.numPages; numPag++) {
    const page = await pdfDoc.getPage(numPag);
    const textContent = (await page.getTextContent()) as unknown as FgtsPdfTextContentWithStyles;
    const items = textContent.items || [];
    const deslocada = pageUsaFonteDeslocada(items);
    const styles = textContent.styles || {};

    // Agrupa itens em linhas com base na coordenada Y (transform[5])
    const lineBuckets: { y: number; items: { x: number; text: string; width: number }[] }[] = [];
    const Y_TOLERANCE = 3.5;

    for (const item of items) {
      const rawText = item.str || '';
      if (!rawText.trim() && !/[\x05]/.test(rawText)) continue;
      const mono = /mono|courier/i.test((item.fontName ? styles[item.fontName]?.fontFamily : '') || '');
      const text = deslocada && !mono ? decodeGfdString(rawText) : rawText;
      const x = item.transform[4];
      const y = Math.round(item.transform[5] * 10) / 10;
      const width = item.width || 0;

      let bucket = lineBuckets.find((b) => Math.abs(b.y - y) <= Y_TOLERANCE);
      if (!bucket) {
        bucket = { y, items: [] };
        lineBuckets.push(bucket);
      }
      bucket.items.push({ x, text, width });
    }

    // Ordena de cima para baixo (Y decrescente)
    lineBuckets.sort((a, b) => b.y - a.y);

    const linhas = lineBuckets
      .map((bucket) => {
        bucket.items.sort((a, b) => a.x - b.x);
        let lineText = '';
        for (let k = 0; k < bucket.items.length; k++) {
          const cur = bucket.items[k];
          if (k === 0) {
            lineText = cur.text;
          } else {
            const prev = bucket.items[k - 1];
            const dist = cur.x - (prev.x + prev.width);
            if (dist > 1.5 && !lineText.endsWith(' ') && !cur.text.startsWith(' ')) {
              lineText += ' ' + cur.text;
            } else {
              lineText += cur.text;
            }
          }
        }
        return lineText.trim();
      })
      .filter((l) => l.length > 0);

    paginasResultado.push({ pagina: numPag, linhas });
  }

  return paginasResultado;
}

/**
 * Parser de Guias FGTS Digital (GFD) a partir de arquivo PDF
 * Usa extração com coordenadas espaciais via PDF.js com fallback binário
 */
export async function parseFgtsPdf(
  file: File,
  condominiosDisponiveis: CondominioItem[] = []
): Promise<FgtsDocumento> {
  const arrayBuffer = await file.arrayBuffer();

  // 1. Tenta extrair com PDF.js (layout espacial por coordenadas Y/X + CMaps completos)
  try {
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(arrayBuffer),
      cMapUrl: `${import.meta.env.BASE_URL}cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${import.meta.env.BASE_URL}standard_fonts/`,
    });
    const pdfDoc = await loadingTask.promise;

    const paginasTexto = await extrairLinhasTextoPdfFgts(pdfDoc);
    const allLines = paginasTexto.flatMap((p) => p.linhas);
    const fullText = allLines.join('\n');

    const doc = parseFgtsText(
      fullText,
      allLines,
      file.name,
      file.size,
      pdfDoc.numPages,
      condominiosDisponiveis
    );

    if (doc.valorTotal > 0 || doc.razaoSocial || doc.cnpj) {
      return doc;
    }
  } catch (err) {
    console.warn('[parseFgtsPdf] Leitura com PDF.js encontrou aviso, tentando fallback:', err);
  }

  // 2. Fallback: extração direta dos streams binários do PDF
  try {
    const tokens = extractGfdTokensFromBinary(arrayBuffer);
    if (tokens.length >= 3) {
      const fullText = tokens.join('\n');
      const doc = parseFgtsText(
        fullText,
        tokens,
        file.name,
        file.size,
        1,
        condominiosDisponiveis
      );
      if (doc.valorTotal > 0 || doc.razaoSocial || doc.cnpj) {
        return doc;
      }
    }
  } catch (e) {
    console.warn('[parseFgtsPdf] Fallback binário:', e);
  }

  return parseFgtsText(
    '',
    [],
    file.name,
    file.size,
    1,
    condominiosDisponiveis
  );
}

/**
 * Processamento em lote de múltiplos arquivos PDF de FGTS Digital
 */
export async function parseLoteFgtsPdfs(
  files: File[],
  condominiosDisponiveis: CondominioItem[] = [],
  onProgress?: (processados: number, total: number, atualNome: string) => void
): Promise<FgtsDocumento[]> {
  const resultados: FgtsDocumento[] = [];

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    if (onProgress) onProgress(i, files.length, file.name);

    try {
      const doc = await parseFgtsPdf(file, condominiosDisponiveis);
      resultados.push(doc);
    } catch (err: unknown) {
      console.error(`Erro ao processar ${file.name}:`, err);
      const errMessage = err instanceof Error ? err.message : String(err || '');
      resultados.push({
        id: `fgts_err_${Date.now()}_${i}`,
        nomeArquivo: file.name,
        tamanhoBytes: file.size,
        numPaginas: 1,
        cnpj: '',
        cnpjLimpo: '',
        razaoSocial: 'Não foi possível ler o PDF',
        periodoApuracao: '',
        dataVencimento: '',
        dataEmissao: '',
        numeroGuia: '',
        codigoBarras: '',
        linhaDigitavel: '',
        pixCopiaECola: '',
        valorTotal: 0,
        valorFgts: 0,
        valorConsignado: 0,
        temConsignado: false,
        itens: [],
        status: 'erro',
        mensagemStatus: `Falha na leitura do PDF: ${errMessage || 'Arquivo corrompido ou formato não suportado'}`,
        cadastradoNoSuperlogica: false,
        criadoEm: new Date().toISOString(),
      });
    }
  }

  if (onProgress) onProgress(files.length, files.length, 'Concluído');
  return resultados;
}

/**
 * Cria uma guia de exemplo com os dados exatos informados pelo usuário:
 * Guia total de R$ 1.852,76 com consignado e FGTS
 */
export function criarGuiaExemploAnexo(condominiosDisponiveis: CondominioItem[] = []): FgtsDocumento {
  const condDefault = condominiosDisponiveis[0] || {
    id: '107',
    nome: 'Condomínio Residencial Park',
    cnpj: '03.653.342/0001-07',
  };

  const valorTotal = 1852.76;
  // Exemplo oficial do anexo: Guia total de R$ 1.852,76
  // com separação entre 2.1.6 FGTS e 2.1.8 Empréstimos Consignados
  const valorConsignado = 342.50;
  const valorFgts = subMoney(valorTotal, valorConsignado);

  return {
    id: `fgts_sample_${Date.now()}`,
    nomeArquivo: 'Guia_FGTS_Digital_Exemplo_Anexo.pdf',
    tamanhoBytes: 124500,
    numPaginas: 1,
    cnpj: condDefault.cnpj || '03.653.342/0001-07',
    cnpjLimpo: (condDefault.cnpj || '03653342000107').replace(/\D/g, ''),
    razaoSocial: condDefault.nome,
    periodoApuracao: '08/2026',
    dataVencimento: '20/09/2026',
    dataEmissao: '04/09/2026',
    numeroGuia: '01225895',
    linhaDigitavel: '85870000018 5 52760385262 6 61071626247 4 43714578307 8',
    codigoBarras: '858700000185527603852626610716262474437145783078',
    valorTotal,
    valorFgts,
    valorConsignado,
    temConsignado: true,
    itens: [
      {
        id: 'item_sample_1',
        descricao: 'FGTS Mensal (Conta 2.1.6 FGTS)',
        tipo: 'fgts',
        valor: valorFgts,
        detalhe: 'FGTS Mensal competência 08/2026',
      },
      {
        id: 'item_sample_2',
        descricao: 'Empréstimos Consignados (Conta 2.1.8 Empréstimos Consignados)',
        tipo: 'consignado',
        valor: valorConsignado,
        detalhe: 'Parcelas de Empréstimo Consignado descontado em folha',
      },
    ],
    status: 'valido',
    mensagemStatus: `Guia com Consignado: Total ${formatMoedaBr(valorTotal)} = FGTS (2.1.6: ${formatMoedaBr(valorFgts)}) + Consignado (2.1.8: ${formatMoedaBr(valorConsignado)}).`,
    condominioSugeridoId: String(condDefault.id),
    condominioSugeridoNome: condDefault.nome,
    cadastradoNoSuperlogica: true,
    criadoEm: new Date().toISOString(),
  };
}
