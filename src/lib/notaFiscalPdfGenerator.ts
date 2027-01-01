import { jsPDF } from 'jspdf';
import QRCode from 'qrcode';
import { NotaEndereco, NotaFiscalEstruturada } from './repositorioNotasTypes';
import { formatCep, formatChaveAcessoGrupos, formatCnpjCpf, onlyDigits } from './xmlNotaParser';
import { NFSE_OFFICIAL_LOGO_DATA_URI } from './nfseLogoAsset';

// ============================================================================
// FORMATAÇÃO AUXILIAR PARA DOCUMENTOS FISCAIS
// ============================================================================

function fmtMoney(val?: number | null): string {
  const n = Number(val || 0);
  return new Intl.NumberFormat('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(n) ? n : 0);
}

function fmtMoneyBRL(val?: number | null): string {
  return `R$ ${fmtMoney(val)}`;
}

function fmtPercent(val?: number | null): string {
  const n = Number(val || 0);
  return `${new Intl.NumberFormat('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(n) ? n : 0)}%`;
}

function fmtQty(val?: number | null): string {
  const n = Number(val || 0);
  return new Intl.NumberFormat('pt-BR', {
    minimumFractionDigits: n % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 4,
  }).format(Number.isFinite(n) ? n : 0);
}

function fmtDateBR(iso?: string | null): string {
  if (!iso) return '—';
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return String(iso);
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function fmtDateTimeBR(raw?: string | null, fallbackDate?: string, includeSeconds = true): string {
  if (!raw) return fmtDateBR(fallbackDate);
  const trimmed = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return fmtDateBR(trimmed);
  }
  const hasExplicitTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
  if (hasExplicitTz) {
    const dt = new Date(trimmed);
    if (!Number.isNaN(dt.getTime())) {
      const parts = new Intl.DateTimeFormat('pt-BR', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        ...(includeSeconds ? { second: '2-digit' } : {}),
        hour12: false,
      }).formatToParts(dt);
      const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
      const time = includeSeconds
        ? `${get('hour')}:${get('minute')}:${get('second')}`
        : `${get('hour')}:${get('minute')}`;
      return `${get('day')}/${get('month')}/${get('year')} ${time}`;
    }
  }
  const m = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}:\d{2})(:\d{2})?/);
  if (m) {
    const time = includeSeconds && m[5] ? `${m[4]}${m[5]}` : m[4];
    return `${m[3]}/${m[2]}/${m[1]} ${time}`;
  }
  return fmtDateBR(trimmed);
}

function fmtCompetenciaBR(comp?: string | null, fallbackDate?: string): string {
  const ref = comp || (fallbackDate ? fallbackDate.slice(0, 7) : '');
  const m = ref.match(/^(\d{4})-(\d{2})/);
  if (m) return `${m[2]}/${m[1]}`;
  return ref || '—';
}

function fmtNumeroNfe(num?: string | null): string {
  const digits = onlyDigits(num);
  if (!digits) return String(num || '0');
  const padded = digits.padStart(9, '0');
  return padded.replace(/(\d{3})(?=\d)/g, '$1.');
}

function fmtEnderecoLinha(end: NotaEndereco): string {
  const parts: string[] = [];
  if (end.logradouro) {
    parts.push(end.numero ? `${end.logradouro}, ${end.numero}` : end.logradouro);
  }
  if (end.complemento) parts.push(end.complemento);
  if (end.bairro) parts.push(end.bairro);
  return parts.join(' - ') || '—';
}

function fmtMunicipioUf(mun?: string, uf?: string): string {
  if (mun && uf) return `${mun} / ${uf}`;
  return mun || uf || '—';
}

function sanitizeFilenamePart(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36);
}

// ============================================================================
// MOTOR VETORIAL DE CÓDIGO DE BARRAS CODE-128C / CODE-128B (ISO/IEC 15417)
// ============================================================================

const CODE128_PATTERNS: string[] = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

function encodeCode128(value: string): string {
  const clean = value.trim();
  if (!clean) return '';

  const codes: number[] = [];
  const allDigitsEven = /^\d+$/.test(clean) && clean.length % 2 === 0;

  if (allDigitsEven) {
    // Code 128C: máxima densidade (padrão oficial da chave de 44 dígitos do DANFE)
    codes.push(105);
    for (let i = 0; i < clean.length; i += 2) {
      codes.push(Number(clean.slice(i, i + 2)));
    }
  } else {
    // Code 128B: alfanumérico ASCII
    codes.push(104);
    for (let i = 0; i < clean.length; i++) {
      const code = clean.charCodeAt(i) - 32;
      if (code >= 0 && code <= 95) {
        codes.push(code);
      }
    }
  }

  let checksum = codes[0];
  for (let i = 1; i < codes.length; i++) {
    checksum += codes[i] * i;
  }
  codes.push(checksum % 103);
  codes.push(106); // Stop pattern

  return codes.map((c) => CODE128_PATTERNS[c] || '').join('');
}

function drawCode128Vector(
  doc: jsPDF,
  value: string,
  x: number,
  y: number,
  width: number,
  height: number
): void {
  const pattern = encodeCode128(value);
  if (!pattern) return;

  let totalModules = 0;
  for (let i = 0; i < pattern.length; i++) {
    totalModules += Number(pattern[i]);
  }
  if (totalModules <= 0) return;

  const quietModules = 10;
  const moduleWidth = width / (totalModules + quietModules * 2);
  let cursorX = x + quietModules * moduleWidth;

  doc.setFillColor(0, 0, 0);
  for (let i = 0; i < pattern.length; i++) {
    const units = Number(pattern[i]);
    const barW = units * moduleWidth;
    if (i % 2 === 0) {
      doc.rect(cursorX, y, barW, height, 'F');
    }
    cursorX += barW;
  }
}

// ============================================================================
// MOTOR VETORIAL DE QR CODE (ISO/IEC 18004)
// ============================================================================

function drawQrCodeVector(
  doc: jsPDF,
  payload: string,
  x: number,
  y: number,
  sizeMm: number
): void {
  if (!payload) return;
  try {
    const qr = QRCode.create(payload, { errorCorrectionLevel: 'M' });
    const count = qr.modules.size;
    const quiet = 1;
    const cell = sizeMm / (count + quiet * 2);

    doc.setFillColor(255, 255, 255);
    doc.rect(x, y, sizeMm, sizeMm, 'F');

    doc.setFillColor(15, 23, 42);
    for (let row = 0; row < count; row++) {
      for (let col = 0; col < count; col++) {
        if (qr.modules.get(row, col)) {
          doc.rect(
            x + (col + quiet) * cell,
            y + (row + quiet) * cell,
            cell + 0.02,
            cell + 0.02,
            'F'
          );
        }
      }
    }
  } catch {
    // Fallback limpo caso payload exceda limites extremos
    doc.setDrawColor(148, 163, 184);
    doc.setLineWidth(0.2);
    doc.rect(x, y, sizeMm, sizeMm);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(5.5);
    doc.setTextColor(100, 116, 139);
    doc.text('QR indisponível', x + sizeMm / 2, y + sizeMm / 2, { align: 'center' });
  }
}

// ============================================================================
// PRIMITIVAS MILIMÉTRICAS DE GRADE FISCAL (CAIXAS, RÓTULOS E QUEBRA SEGURA)
// ============================================================================

interface CellOptions {
  align?: 'left' | 'right' | 'center';
  bold?: boolean;
  valueSize?: number;
  labelSize?: number;
  fill?: [number, number, number];
  rounded?: number;
  mono?: boolean;
  valueColor?: [number, number, number];
}

function fitSingleLineText(doc: jsPDF, text: string, maxWidth: number): string {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (doc.getTextWidth(clean) <= maxWidth) return clean;
  let lo = 0;
  let hi = clean.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = `${clean.slice(0, mid)}…`;
    if (doc.getTextWidth(candidate) <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo > 0 ? `${clean.slice(0, lo)}…` : clean.slice(0, 1);
}

function drawBox(
  doc: jsPDF,
  x: number,
  y: number,
  w: number,
  h: number,
  opts?: { fill?: [number, number, number]; rounded?: number; lineWidth?: number; strokeColor?: [number, number, number] }
): void {
  const lw = opts?.lineWidth ?? 0.2;
  const sc = opts?.strokeColor ?? [30, 41, 59];
  doc.setLineWidth(lw);
  doc.setDrawColor(sc[0], sc[1], sc[2]);

  if (opts?.fill) {
    doc.setFillColor(opts.fill[0], opts.fill[1], opts.fill[2]);
    if (opts.rounded && opts.rounded > 0) {
      doc.roundedRect(x, y, w, h, opts.rounded, opts.rounded, 'FD');
    } else {
      doc.rect(x, y, w, h, 'FD');
    }
  } else {
    if (opts?.rounded && opts.rounded > 0) {
      doc.roundedRect(x, y, w, h, opts.rounded, opts.rounded, 'S');
    } else {
      doc.rect(x, y, w, h, 'S');
    }
  }
}

function drawFieldCell(
  doc: jsPDF,
  x: number,
  y: number,
  w: number,
  h: number,
  label: string,
  value: string,
  opts: CellOptions = {}
): void {
  drawBox(doc, x, y, w, h, {
    fill: opts.fill,
    rounded: opts.rounded,
    lineWidth: 0.2,
  });

  const padX = 1.3;
  const labelSize = opts.labelSize ?? 5.1;
  const valueSize = opts.valueSize ?? 7.6;

  // Rótulo no canto superior esquerdo
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(labelSize);
  doc.setTextColor(71, 85, 105);
  doc.text(fitSingleLineText(doc, label.toUpperCase(), w - padX * 2), x + padX, y + 2.55);

  // Valor na parte inferior da célula
  const fontFamily = opts.mono ? 'courier' : 'helvetica';
  doc.setFont(fontFamily, opts.bold ? 'bold' : 'normal');
  doc.setFontSize(valueSize);
  const vc = opts.valueColor ?? [15, 23, 42];
  doc.setTextColor(vc[0], vc[1], vc[2]);

  const safeVal = fitSingleLineText(doc, value || '—', w - padX * 2);
  const align = opts.align ?? 'left';
  const textY = y + h - 1.45;

  if (align === 'right') {
    doc.text(safeVal, x + w - padX, textY, { align: 'right' });
  } else if (align === 'center') {
    doc.text(safeVal, x + w / 2, textY, { align: 'center' });
  } else {
    doc.text(safeVal, x + padX, textY);
  }
}

function drawSectionBand(
  doc: jsPDF,
  x: number,
  y: number,
  w: number,
  title: string,
  style: 'danfse' | 'danfe' = 'danfse'
): number {
  if (style === 'danfe') {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.2);
    doc.setTextColor(15, 23, 42);
    doc.text(title.toUpperCase(), x + 0.5, y + 2.7);
    return y + 3.4;
  }

  const h = 4.6;
  drawBox(doc, x, y, w, h, {
    fill: [241, 245, 249],
    lineWidth: 0.22,
    strokeColor: [30, 41, 59],
  });
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6.4);
  doc.setTextColor(15, 23, 42);
  doc.text(title.toUpperCase(), x + 1.6, y + 3.15);
  return y + h;
}

// ============================================================================
// FORMATAÇÃO ESPECÍFICA DO PADRÃO OFICIAL DANFSe v2.0
// ============================================================================

function fmtCepPontuado(raw?: string | null): string {
  const d = onlyDigits(raw);
  if (d.length === 8) {
    return `${d.slice(0, 2)}.${d.slice(2, 5)}-${d.slice(5)}`;
  }
  return formatCep(raw) || '-';
}

function fmtNbsPontuado(raw?: string | null): string {
  const d = onlyDigits(raw);
  if (d.length === 9) {
    return `${d.slice(0, 1)}.${d.slice(1, 5)}.${d.slice(5, 7)}.${d.slice(7, 9)}`;
  }
  return raw ? String(raw).trim() : '-';
}

function fmtItemTribPrefix(cod?: string | null): string {
  const d = onlyDigits(cod);
  if (d.length >= 4) {
    return `${d.slice(0, 2)}.${d.slice(2, 4)}`;
  }
  return cod || '';
}

function fmtMoneyDash(val?: number | null): string {
  const n = Number(val || 0);
  if (!Number.isFinite(n) || n === 0) return '-';
  return fmtMoneyBRL(n);
}

function fmtEnderecoDanfse(end: NotaEndereco): string {
  const parts: string[] = [];
  if (end.logradouro) parts.push(end.logradouro);
  if (end.numero) parts.push(end.numero);
  if (end.complemento) parts.push(end.complemento);
  if (end.bairro) parts.push(end.bairro);
  return parts.join(', ') || '-';
}

// ============================================================================
// MOLDE 1: DANFSe v2.0 OFICIAL (NFS-e PADRÃO NACIONAL & ABRASF)
// ============================================================================

function renderDanfsePdf(nota: NotaFiscalEstruturada): jsPDF {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = 210;
  const pageH = 297;
  const m = 5;
  const frameW = pageW - m * 2; // 200mm
  const frameH = pageH - m * 2; // 287mm
  const padX = 2.4;
  const x0 = m + padX; // 7.4mm
  const innerW = frameW - padX * 2; // 195.2mm
  const colW = innerW / 4; // 48.8mm
  const c1 = x0;
  const c2 = x0 + colW;
  const c3 = x0 + colW * 2;
  const c4 = x0 + colW * 3;
  const footerTopY = m + frameH - 10; // 282mm

  const isNacional = nota.tipoPadrao === 'nfse_nacional';

  // Auxiliares limpos do padrão DANFSe v2.0 (sem caixas fechadas por campo!)
  const drawFrame = () => {
    doc.setDrawColor(15, 23, 42);
    doc.setLineWidth(0.32);
    doc.rect(m, m, frameW, frameH, 'S');
  };

  const drawStrongRule = (yPos: number) => {
    doc.setDrawColor(30, 41, 59);
    doc.setLineWidth(0.28);
    doc.line(m, yPos, m + frameW, yPos);
  };

  const drawSubtleRule = (yPos: number) => {
    doc.setDrawColor(148, 163, 184);
    doc.setLineWidth(0.18);
    doc.line(m, yPos, m + frameW, yPos);
  };

  // Renderiza rótulo negrito + valor regular logo abaixo (exatamente como Padrao.pdf)
  const drawKV = (
    x: number,
    yTop: number,
    maxW: number,
    label: string,
    value: string,
    opts?: { valueBold?: boolean; valueSize?: number; labelSize?: number }
  ) => {
    const lSize = opts?.labelSize ?? 5.8;
    const vSize = opts?.valueSize ?? 6.7;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(lSize);
    doc.setTextColor(15, 23, 42);
    doc.text(fitSingleLineText(doc, label, maxW - 1.5), x, yTop);

    doc.setFont('helvetica', opts?.valueBold ? 'bold' : 'normal');
    doc.setFontSize(vSize);
    doc.setTextColor(15, 23, 42);
    doc.text(fitSingleLineText(doc, value || '-', maxW - 1.5), x, yTop + 3.05);
  };

  const drawSectionTitle = (x: number, yPos: number, title: string, maxW = colW - 1.5) => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.6);
    doc.setTextColor(15, 23, 42);
    doc.text(fitSingleLineText(doc, title, maxW), x, yPos);
  };

  drawFrame();
  let y = m;

  // --------------------------------------------------------------------------
  // 1. CABEÇALHO SUPERIOR (NFSe | DANFSe v2.0 | Município & Ambiente)
  // --------------------------------------------------------------------------
  const topBarH = 13.5;

  // Logotipo oficial NFSe (Nota Fiscal de Serviço Eletrônica) — proporção oficial 40.5 x 8.23 mm
  try {
    doc.addImage(NFSE_OFFICIAL_LOGO_DATA_URI, 'PNG', x0, y + 2.6, 40.5, 8.23, 'nfse-official-logo', 'FAST');
  } catch {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(20);
    doc.setTextColor(26, 117, 68);
    doc.text('NF', x0, y + 9.8);
    const nfWidth = doc.getTextWidth('NF');
    doc.setTextColor(58, 166, 98);
    doc.text('Se', x0 + nfWidth - 0.3, y + 9.8);
    const seWidth = doc.getTextWidth('Se');

    const tagX = x0 + nfWidth + seWidth + 1.4;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.2);
    doc.setTextColor(100, 116, 139);
    doc.text('Nota Fiscal de', tagX, y + 6.4);
    doc.text('Serviço Eletrônica', tagX, y + 9.3);
  }

  // Centro: Título Oficial
  const centerX = m + frameW / 2;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(15, 23, 42);
  doc.text(isNacional ? 'DANFSe v2.0' : 'NFS-e', centerX, y + 5.7, { align: 'center' });
  doc.setFontSize(9.2);
  doc.text('Documento Auxiliar da NFS-e', centerX, y + 10.1, { align: 'center' });

  // Direita: Município, Ambiente gerador, Ambiente
  const rightX = m + frameW - padX;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.2);
  doc.setTextColor(15, 23, 42);
  doc.text(
    `Município: ${fmtMunicipioUf(nota.municipioGerador, nota.ufGerador)}`,
    rightX,
    y + 4.4,
    { align: 'right' }
  );
  doc.setFontSize(6.1);
  doc.setTextColor(30, 41, 59);
  doc.text(
    `Ambiente gerador: ${nota.ambienteGerador || (isNacional ? 'Prefeitura' : 'Município')}`,
    rightX,
    y + 8.6,
    { align: 'right' }
  );
  doc.text(
    `Ambiente: ${nota.ambiente || 'Produção'}`,
    rightX,
    y + 11.6,
    { align: 'right' }
  );

  y += topBarH;
  drawStrongRule(y);

  // --------------------------------------------------------------------------
  // 2. BLOCO DE IDENTIFICAÇÃO DA NFS-e + QR CODE
  // --------------------------------------------------------------------------
  const idBlockH = 32.5;
  const qrZoneW = 54;
  const leftIdW = innerW - qrZoneW; // ~141mm
  const ic1 = x0;
  const ic2 = x0 + leftIdW / 3;
  const ic3 = x0 + (leftIdW / 3) * 2;
  const iColW = leftIdW / 3;

  // Linha 0: Chave de Acesso ou Código de Verificação
  drawKV(
    ic1,
    y + 3.4,
    leftIdW,
    nota.chaveAcesso ? 'CHAVE DE ACESSO DA NFS-E' : 'CÓDIGO DE VERIFICAÇÃO DA NFS-E',
    nota.chaveAcesso || nota.codigoVerificacao || '-',
    { valueSize: 6.8 }
  );

  // Linha 1: Número | Competência | Data e Hora Emissão NFS-e
  drawKV(ic1, y + 10.6, iColW, 'NÚMERO DA NFS-e', nota.numero, { valueSize: 6.8 });
  drawKV(
    ic2,
    y + 10.6,
    iColW,
    'COMPETÊNCIA DA NFS-e',
    nota.dataCompetenciaCompleta
      ? fmtDateBR(nota.dataCompetenciaCompleta)
      : fmtCompetenciaBR(nota.competencia, nota.dataEmissao),
    { valueSize: 6.8 }
  );
  drawKV(
    ic3,
    y + 10.6,
    iColW,
    'DATA E HORA DA EMISSÃO DA NFS-E',
    fmtDateTimeBR(nota.dataHoraEmissaoNfse || nota.dataHoraEmissao, nota.dataEmissao),
    { valueSize: 6.8 }
  );

  // Linha 2: Número DPS/RPS | Série | Data e Hora DPS
  drawKV(
    ic1,
    y + 18.0,
    iColW,
    isNacional ? 'NÚMERO DA DPS' : 'NÚMERO DO RPS',
    nota.numeroDpsRps || '-',
    { valueSize: 6.8 }
  );
  drawKV(
    ic2,
    y + 18.0,
    iColW,
    isNacional ? 'SÉRIE DA DPS' : 'SÉRIE DO RPS',
    nota.serieDpsRps || nota.serie || '-',
    { valueSize: 6.8 }
  );
  drawKV(
    ic3,
    y + 18.0,
    iColW,
    isNacional ? 'DATA E HORA DA EMISSÃO DA DPS' : 'DATA DE EMISSÃO',
    fmtDateTimeBR(nota.dataHoraEmissaoDps || nota.dataHoraEmissao, nota.dataEmissao),
    { valueSize: 6.8 }
  );

  // Linha 3: Emitente | Situação | Finalidade
  drawKV(ic1, y + 25.4, iColW, 'EMITENTE DA NFS-E', nota.emitenteTipo || 'Prestador', {
    valueSize: 6.8,
  });
  drawKV(
    ic2,
    y + 25.4,
    iColW,
    'SITUAÇÃO DA NFS-E',
    nota.cancelada ? 'NFS-e Cancelada' : nota.situacaoNfse || 'NFS-e Gerada',
    {
      valueSize: 6.8,
      valueBold: Boolean(nota.cancelada),
    }
  );
  drawKV(ic3, y + 25.4, iColW, 'FINALIDADE', nota.finalidadeNfse || 'NFS-e regular', {
    valueSize: 6.8,
  });

  // QR Code à direita + legenda oficial em 3 linhas
  const qrCenterX = x0 + leftIdW + qrZoneW / 2;
  const qrSize = 18.2;
  const qrPayload =
    nota.urlVerificacao ||
    (nota.chaveAcesso
      ? `https://www.nfse.gov.br/ConsultaPublica/?tpc=1&chave=${nota.chaveAcesso}`
      : `NFSE:${nota.numero}|CNPJ:${nota.prestador.cnpjCpf}|COD:${nota.codigoVerificacao || ''}|VAL:${fmtMoney(nota.valores.valorServicos)}`);
  drawQrCodeVector(doc, qrPayload, qrCenterX - qrSize / 2, y + 1.8, qrSize);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(5.5);
  doc.setTextColor(30, 41, 59);
  doc.text('A autenticidade desta NFS-e pode ser verificada', qrCenterX, y + 22.8, { align: 'center' });
  doc.text('pela leitura deste código QR ou pela consulta da', qrCenterX, y + 25.3, { align: 'center' });
  doc.text('chave de acesso no portal nacional da NFS-e', qrCenterX, y + 27.8, { align: 'center' });

  y += idBlockH;
  drawStrongRule(y);

  // --------------------------------------------------------------------------
  // 3. PRESTADOR / FORNECEDOR
  // --------------------------------------------------------------------------
  drawSectionTitle(c1, y + 4.8, 'PRESTADOR / FORNECEDOR');
  drawKV(c2, y + 3.2, colW, 'CNPJ / CPF / NIF', formatCnpjCpf(nota.prestador.cnpjCpf) || '-');
  drawKV(c3, y + 3.2, colW, 'Indicador Municipal (Inscrição)', nota.prestador.inscricaoMunicipal || '-');
  drawKV(c4, y + 3.2, colW, 'Telefone', nota.prestador.telefone || '-');
  y += 7.5;
  drawSubtleRule(y);

  const prestMunUf = nota.prestador.endereco.codigoMunicipio
    ? `${nota.prestador.endereco.codigoMunicipio} / ${nota.prestador.endereco.uf || nota.ufGerador || '-'}`
    : fmtMunicipioUf(nota.prestador.endereco.municipio, nota.prestador.endereco.uf);
  const prestIbgeCep = `${nota.prestador.endereco.codigoMunicipio || nota.codigoMunicipioGerador || '-'} / ${fmtCepPontuado(nota.prestador.endereco.cep)}`;

  drawKV(c1, y + 3.2, colW * 2, 'Nome / Nome Empresarial', nota.prestador.razaoSocial);
  drawKV(c3, y + 3.2, colW, 'Município / Sigla UF', prestMunUf);
  drawKV(c4, y + 3.2, colW, 'Código IBGE / CEP', prestIbgeCep);
  y += 7.1;

  drawKV(c1, y + 2.8, colW * 2, 'Endereço', fmtEnderecoDanfse(nota.prestador.endereco));
  drawKV(c3, y + 2.8, colW * 2, 'E-mail', nota.prestador.email || '-');
  y += 7.1;

  drawKV(
    c1,
    y + 2.8,
    colW * 2,
    'Simples Nacional na Data de Competência',
    nota.prestador.optanteSimplesNacional || '-'
  );
  drawKV(
    c3,
    y + 2.8,
    colW * 2,
    'Regime de Apuração Tributária pelo SN',
    nota.prestador.regimeApuracaoSn || '-'
  );
  y += 7.4;
  drawStrongRule(y);

  // --------------------------------------------------------------------------
  // 4. TOMADOR / ADQUIRENTE
  // --------------------------------------------------------------------------
  drawSectionTitle(c1, y + 4.8, 'TOMADOR / ADQUIRENTE');
  drawKV(c2, y + 3.2, colW, 'CNPJ / CPF / NIF', formatCnpjCpf(nota.tomador.cnpjCpf) || '-');
  drawKV(c3, y + 3.2, colW, 'Indicador Municipal (Inscrição)', nota.tomador.inscricaoMunicipal || '-');
  drawKV(c4, y + 3.2, colW, 'Telefone', nota.tomador.telefone || '-');
  y += 7.5;
  drawSubtleRule(y);

  const tomaMunUf = nota.tomador.endereco.codigoMunicipio
    ? `${nota.tomador.endereco.codigoMunicipio} / ${nota.tomador.endereco.uf || nota.ufGerador || '-'}`
    : fmtMunicipioUf(nota.tomador.endereco.municipio, nota.tomador.endereco.uf);
  const tomaIbgeCep = `${nota.tomador.endereco.codigoMunicipio || '-'} / ${fmtCepPontuado(nota.tomador.endereco.cep)}`;

  drawKV(c1, y + 3.2, colW * 2, 'Nome / Nome Empresarial', nota.tomador.razaoSocial);
  drawKV(c3, y + 3.2, colW, 'Município / Sigla UF', tomaMunUf);
  drawKV(c4, y + 3.2, colW, 'Código IBGE / CEP', tomaIbgeCep);
  y += 7.1;

  drawKV(c1, y + 2.8, colW * 2, 'Endereço', fmtEnderecoDanfse(nota.tomador.endereco));
  drawKV(c3, y + 2.8, colW * 2, 'E-mail', nota.tomador.email || '-');
  y += 7.4;
  drawStrongRule(y);

  // --------------------------------------------------------------------------
  // 5. DESTINATÁRIO & INTERMEDIÁRIO DA OPERAÇÃO
  // --------------------------------------------------------------------------
  if (nota.destinatario?.razaoSocial) {
    drawSectionTitle(c1, y + 4.4, 'DESTINATÁRIO DA OPERAÇÃO');
    drawKV(c2, y + 2.9, colW, 'CNPJ / CPF / NIF', formatCnpjCpf(nota.destinatario.cnpjCpf) || '-');
    drawKV(c3, y + 2.9, colW * 2, 'Nome / Nome Empresarial', nota.destinatario.razaoSocial);
    y += 7.2;
  } else {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.6);
    doc.setTextColor(15, 23, 42);
    doc.text('DESTINATÁRIO DA OPERAÇÃO NÃO IDENTIFICADO NA NFS-e', centerX, y + 4.1, { align: 'center' });
    y += 6.2;
  }
  drawSubtleRule(y);

  if (nota.intermediario?.razaoSocial) {
    drawSectionTitle(c1, y + 4.4, 'INTERMEDIÁRIO DA OPERAÇÃO');
    drawKV(c2, y + 2.9, colW, 'CNPJ / CPF / NIF', formatCnpjCpf(nota.intermediario.cnpjCpf) || '-');
    drawKV(c3, y + 2.9, colW * 2, 'Nome / Nome Empresarial', nota.intermediario.razaoSocial);
    y += 7.2;
  } else {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.6);
    doc.setTextColor(15, 23, 42);
    doc.text('INTERMEDIÁRIO DA OPERAÇÃO NÃO IDENTIFICADO NA NFS-e', centerX, y + 4.1, { align: 'center' });
    y += 6.2;
  }
  drawStrongRule(y);

  // --------------------------------------------------------------------------
  // 6. SERVIÇO PRESTADO
  // --------------------------------------------------------------------------
  const codNacMun = [
    nota.codigoTributacaoNacional || nota.itemListaServico,
    nota.codigoTributacaoMunicipio,
  ]
    .filter(Boolean)
    .join(' / ') || '-';

  drawSectionTitle(c1, y + 4.8, 'SERVIÇO PRESTADO');
  drawKV(c2, y + 3.2, colW, 'Código de Tributação Nacional / Municipal', codNacMun);
  drawKV(c3, y + 3.2, colW, 'Código da NBS', fmtNbsPontuado(nota.codigoNbs));
  drawKV(
    c4,
    y + 3.2,
    colW,
    'Local da Prestação / Sigla UF / País',
    fmtMunicipioUf(nota.municipioPrestacao || nota.municipioGerador, nota.ufPrestacao || nota.ufGerador)
  );
  y += 7.5;
  drawSubtleRule(y);

  // Linha com descrição do código de tributação (ex.: "14.01 Lubrificação, limpeza...")
  if (nota.descricaoTributacaoNacional) {
    const itemPrefix = fmtItemTribPrefix(nota.codigoTributacaoNacional);
    const fullTribDesc = itemPrefix
      ? `${itemPrefix} ${nota.descricaoTributacaoNacional}`
      : nota.descricaoTributacaoNacional;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.6);
    doc.setTextColor(15, 23, 42);
    doc.text(fitSingleLineText(doc, fullTribDesc, innerW), x0, y + 3.6);
    y += 5.2;
    drawSubtleRule(y);
  }

  // Descrição do Serviço
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(5.8);
  doc.setTextColor(15, 23, 42);
  doc.text('Descrição do Serviço', x0, y + 3.1);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.6);
  const descClean = (nota.discriminacao || 'Descrição do serviço não informada no XML.').trim();
  const descLines: string[] = doc.splitTextToSize(descClean, innerW);
  const descMaxLines = Math.min(descLines.length, 10);
  doc.text(descLines.slice(0, descMaxLines), x0, y + 6.1, { lineHeightFactor: 1.25 });
  const descBlockH = Math.max(12.5, descMaxLines * 3.0 + 5.8);
  y += descBlockH;
  drawStrongRule(y);

  // --------------------------------------------------------------------------
  // 7. TRIBUTAÇÃO MUNICIPAL (ISSQN)
  // --------------------------------------------------------------------------
  const v = nota.valores;
  drawSectionTitle(c1, y + 4.8, 'TRIBUTAÇÃO MUNICIPAL (ISSQN)');
  drawKV(c2, y + 3.2, colW, 'Tipo de Tributação do ISSQN', nota.tipoTributacaoIss || 'Operação Tributável');
  drawKV(
    c3,
    y + 3.2,
    colW * 2,
    'Município / Sigla UF / País da Incidência do ISSQN',
    fmtMunicipioUf(nota.municipioIncidenciaIss || nota.municipioGerador, nota.ufIncidenciaIss || nota.ufGerador)
  );
  y += 7.5;
  drawSubtleRule(y);

  drawKV(c1, y + 3.1, colW, 'Regime Especial de Tributação do ISSQN', nota.regimeEspecialTributacao || 'Nenhum');
  drawKV(c2, y + 3.1, colW, 'Tipo de Imunidade do ISSQN', nota.tipoImunidadeIss || '-');
  drawKV(c3, y + 3.1, colW, 'Suspensão da Exigibilidade do ISSQN', nota.suspensaoExigibilidadeIss || '-');
  drawKV(c4, y + 3.1, colW, 'Número Processo Suspensão', nota.numeroProcessoSuspensao || '-');
  y += 7.0;

  drawKV(c1, y + 2.8, colW, 'Benefício Municipal', nota.beneficioMunicipal || '-');
  drawKV(c2, y + 2.8, colW, 'Cálculo do BM', nota.calculoBeneficioMunicipal || '-');
  drawKV(c3, y + 2.8, colW, 'Total Deduções/Reduções', fmtMoneyDash(v.valorDeducoes));
  drawKV(c4, y + 2.8, colW, 'Desconto Incondicionado', fmtMoneyDash(v.valorDescontoIncondicionado));
  y += 7.0;

  drawKV(c1, y + 2.8, colW, 'BC ISSQN', fmtMoneyBRL(v.baseCalculoIss));
  drawKV(c2, y + 2.8, colW, 'Alíquota Aplicada', fmtPercent(v.aliquotaIss));
  drawKV(
    c3,
    y + 2.8,
    colW,
    'Retenção do ISSQN',
    nota.retencaoIssLabel || (v.issRetido ? 'Retido pelo Tomador' : 'Não Retido')
  );
  drawKV(c4, y + 2.8, colW, 'ISSQN Apurado', fmtMoneyBRL(v.valorIss));
  y += 7.4;
  drawStrongRule(y);

  // --------------------------------------------------------------------------
  // 8. TRIBUTAÇÃO FEDERAL (EXCETO CBS)
  // --------------------------------------------------------------------------
  const contribSociaisRet = nota.valorContribSociaisRetidas ?? (v.valorCsll || 0);
  const pisDebito = nota.pisDebitoProprio ?? (contribSociaisRet > 0 && v.valorPis > 0 ? v.valorPis : 0);
  const cofinsDebito = nota.cofinsDebitoProprio ?? (contribSociaisRet > 0 && v.valorCofins > 0 ? v.valorCofins : 0);

  drawSectionTitle(c1, y + 4.8, 'TRIBUTAÇÃO FEDERAL (EXCETO CBS)');
  drawKV(c2, y + 3.2, colW, 'IRRF', fmtMoneyDash(v.valorIr));
  drawKV(c3, y + 3.2, colW, 'Contribuição Previdenciária - Retida', fmtMoneyDash(v.valorInss));
  drawKV(c4, y + 3.2, colW, 'Contribuições Sociais - Retidas', fmtMoneyDash(contribSociaisRet));
  y += 7.5;
  drawSubtleRule(y);

  drawKV(c1, y + 3.1, colW, 'PIS - Débito Apuração Própria', fmtMoneyDash(pisDebito || (!contribSociaisRet ? v.valorPis : 0)));
  drawKV(c2, y + 3.1, colW, 'COFINS - Débito Apuração Própria', fmtMoneyDash(cofinsDebito || (!contribSociaisRet ? v.valorCofins : 0)));
  drawKV(
    c3,
    y + 3.1,
    colW * 2,
    'Descrição Contrib. Sociais - Retidas',
    nota.descricaoContribSociaisRetidas || (contribSociaisRet > 0 ? 'PIS/COFINS/CSLL Retidos' : '-')
  );
  y += 7.4;
  drawStrongRule(y);

  // --------------------------------------------------------------------------
  // 9. TRIBUTAÇÃO IBS / CBS (Reforma Tributária — quando presente no XML)
  // --------------------------------------------------------------------------
  const ibs = nota.ibscbs;
  if (ibs || isNacional) {
    const cstClass = ibs?.cst || ibs?.cClassTrib ? `${ibs.cst || '-'} / ${ibs.cClassTrib || '-'}` : '-';
    const indIncid = ibs
      ? [ibs.cIndOp, ibs.cLocalidadeIncid, ibs.xLocalidadeIncid, ibs.ufIncid]
          .filter(Boolean)
          .join(' / ') || '-'
      : '-';

    drawSectionTitle(c1, y + 4.8, 'TRIBUTAÇÃO IBS / CBS');
    drawKV(c2, y + 3.2, colW, 'CST / cClassTrib', cstClass);
    drawKV(
      c3,
      y + 3.2,
      colW * 2,
      'Indicador de Operação / Código IBGE Incidência / Município Incidência / Sigla UF',
      indIncid
    );
    y += 7.5;
    drawSubtleRule(y);

    drawKV(
      c1,
      y + 3.1,
      colW,
      'Exclusões e Reduções da Base de Cálculo',
      ibs ? fmtMoneyBRL(ibs.exclusoesReducoesBc) : '-'
    );
    drawKV(
      c2,
      y + 3.1,
      colW,
      'Base de Cálculo Após Exclusões e Reduções',
      ibs ? fmtMoneyBRL(ibs.baseCalculo) : '-'
    );
    drawKV(
      c3,
      y + 3.1,
      colW,
      'Red. Alíquota IBS / Red. Alíquota CBS',
      ibs ? `${fmtPercent(ibs.pRedAliqUF)} / ${fmtPercent(ibs.pRedAliqMun)} / ${fmtPercent(ibs.pRedAliqCBS)}` : '-'
    );
    drawKV(
      c4,
      y + 3.1,
      colW,
      'Alíquota - IBS UF / IBS Mun',
      ibs ? `${fmtPercent(ibs.pIBSUF)} / ${fmtPercent(ibs.pIBSMun)}` : '-'
    );
    y += 7.0;

    drawKV(c1, y + 2.8, colW, 'Alíq. Efetiva Municipal - IBS', ibs ? fmtPercent(ibs.pAliqEfetMun) : '-');
    drawKV(c2, y + 2.8, colW, 'Valor Apurado Municipal - IBS', ibs ? fmtMoneyBRL(ibs.vIBSMun) : '-');
    drawKV(c3, y + 2.8, colW, 'Alíq. Efetiva Estadual - IBS', ibs ? fmtPercent(ibs.pAliqEfetUF) : '-');
    drawKV(c4, y + 2.8, colW, 'Valor Apurado Estadual - IBS', ibs ? fmtMoneyBRL(ibs.vIBSUF) : '-');
    y += 7.0;

    drawKV(c1, y + 2.8, colW, 'Valor Total Apurado - IBS', ibs ? fmtMoneyBRL(ibs.vIBSTot) : '-');
    drawKV(c2, y + 2.8, colW, 'Alíquota - CBS', ibs ? fmtPercent(ibs.pCBS) : '-');
    drawKV(c3, y + 2.8, colW, 'Alíquota Efetiva - CBS', ibs ? fmtPercent(ibs.pAliqEfetCBS) : '-');
    drawKV(c4, y + 2.8, colW, 'Valor Total Apurado - CBS', ibs ? fmtMoneyBRL(ibs.vCBS) : '-');
    y += 7.4;
    drawStrongRule(y);
  }

  // --------------------------------------------------------------------------
  // 10. VALOR TOTAL DA NFS-E
  // --------------------------------------------------------------------------
  drawSectionTitle(c1, y + 4.8, 'VALOR TOTAL DA NFS-E');
  drawKV(c2, y + 3.2, colW, 'Valor da Operação / Serviço', fmtMoneyBRL(v.valorServicos));
  drawKV(c3, y + 3.2, colW, 'Desconto Incondicionado', fmtMoneyDash(v.valorDescontoIncondicionado));
  drawKV(c4, y + 3.2, colW, 'Desconto Condicionado', fmtMoneyDash(v.valorDescontoCondicionado));
  y += 7.5;
  drawSubtleRule(y);

  drawKV(c1, y + 3.1, colW, 'Total das Retenções (ISSQN / Federais)', fmtMoneyBRL(v.valorTotalRetencoes));
  drawKV(c2, y + 3.1, colW, 'Valor Líquido da NFS-e', fmtMoneyBRL(v.valorLiquido));
  drawKV(c3, y + 3.1, colW, 'Total do IBS/CBS', ibs ? fmtMoneyBRL(ibs.vTotalIbsCbs) : '-');
  drawKV(
    c4,
    y + 3.1,
    colW,
    'Valor Líquido da NFS-e + IBS/CBS',
    fmtMoneyBRL(ibs ? ibs.vLiquidoComIbsCbs : v.valorLiquido)
  );
  y += 7.4;
  drawStrongRule(y);

  // --------------------------------------------------------------------------
  // 11. INFORMAÇÕES COMPLEMENTARES
  // --------------------------------------------------------------------------
  drawSectionTitle(c1, y + 4.0, 'INFORMAÇÕES COMPLEMENTARES', innerW);
  y += 5.4;
  drawSubtleRule(y);

  const infoParts: string[] = [];
  if (nota.outrasInformacoes) {
    infoParts.push(
      nota.outrasInformacoes.startsWith('Inf.')
        ? nota.outrasInformacoes
        : `Inf. A. T. Mun.: ${nota.outrasInformacoes}`
    );
  }
  if (nota.totaisAproximadosTributos) {
    const t = nota.totaisAproximadosTributos;
    infoParts.push(
      `Totais Aproximados dos Tributos cfe. Lei nº 12.741/2012: Federais: ${fmtPercent(t.pFed)} ; Estaduais: ${fmtPercent(t.pEst)} ; Municipais: ${fmtPercent(t.pMun)}`
    );
  }
  const fullInfoText = infoParts.join(' | ');
  if (fullInfoText) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.setTextColor(15, 23, 42);
    const infoLines: string[] = doc.splitTextToSize(fullInfoText, innerW);
    const maxInfoLines = Math.max(2, Math.floor((footerTopY - y - 4) / 3.0));
    doc.text(infoLines.slice(0, maxInfoLines), x0, y + 3.6, { lineHeightFactor: 1.25 });
  }

  // --------------------------------------------------------------------------
  // 12. RODAPÉ OFICIAL DE CIENTIFICAÇÃO / ASSINATURA (ANCORADO NA BASE)
  // --------------------------------------------------------------------------
  const sigTop = footerTopY;
  const sigBottom = m + frameH; // 292mm (alinhado diretamente à base da moldura)
  const colSig1W = 48;
  const colSig2W = 50;

  drawStrongRule(sigTop);
  doc.setDrawColor(30, 41, 59);
  doc.setLineWidth(0.24);
  doc.line(m + colSig1W, sigTop, m + colSig1W, sigBottom);
  doc.line(m + colSig1W + colSig2W, sigTop, m + colSig1W + colSig2W, sigBottom);

  drawKV(x0, sigTop + 3.4, colSig1W - 3, 'Data Cientificação', '-');
  drawKV(m + colSig1W + padX, sigTop + 3.4, colSig2W - 3, 'Identificação e Assinatura', '-');
  drawKV(
    m + colSig1W + colSig2W + padX,
    sigTop + 3.4,
    frameW - colSig1W - colSig2W - padX * 2,
    'Nº NFS-e / Chave NFS-e',
    `${nota.numero} / ${nota.chaveAcesso || nota.codigoVerificacao || '-'}`
  );

  return doc;
}

// ============================================================================
// MOLDE 2: DANFE OFICIAL RETRATO A4 (MOC NF-e 4.00 — MODELO 55 COM ISSQN)
// ============================================================================

function renderDanfePdf(nota: NotaFiscalEstruturada): jsPDF {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = 210;
  const pageH = 297;
  const m = 6;
  const contentW = pageW - m * 2; // 198mm
  const r = 0.7;

  const drawDanfeHeader = (pageNum: number, isFirstPage: boolean): number => {
    let y = m;

    // 1. Canhoto Destacável (apenas folha 1)
    if (isFirstPage) {
      const canhotoH = 14.5;
      const rightBoxW = 36;
      const leftBoxW = contentW - rightBoxW;

      drawBox(doc, m, y, leftBoxW, canhotoH, { rounded: r, lineWidth: 0.25 });
      drawBox(doc, m + leftBoxW, y, rightBoxW, canhotoH, { rounded: r, lineWidth: 0.25 });

      // Texto de recebimento no topo do canhoto
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(5.4);
      doc.setTextColor(15, 23, 42);
      const reciboTxt = `RECEBEMOS DE ${nota.prestador.razaoSocial.toUpperCase()} OS PRODUTOS E/OU SERVIÇOS CONSTANTES DA NOTA FISCAL ELETRÔNICA INDICADA AO LADO. EMISSÃO: ${fmtDateBR(nota.dataEmissao)} · VALOR TOTAL: ${fmtMoneyBRL(nota.valores.valorTotalNota)} · DESTINATÁRIO: ${nota.tomador.razaoSocial.toUpperCase()}`;
      const reciboLines = doc.splitTextToSize(reciboTxt, leftBoxW - 3);
      doc.text(reciboLines.slice(0, 2), m + 1.4, y + 2.8, { lineHeightFactor: 1.15 });

      // Divisão inferior do canhoto
      doc.setLineWidth(0.2);
      doc.line(m, y + 7.2, m + leftBoxW, y + 7.2);
      doc.line(m + 34, y + 7.2, m + 34, y + canhotoH);

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(4.9);
      doc.setTextColor(71, 85, 105);
      doc.text('DATA DE RECEBIMENTO', m + 1.3, y + 9.4);
      doc.text('IDENTIFICAÇÃO E ASSINATURA DO RECEBEDOR', m + 35.3, y + 9.4);

      // Quadro NF-e no canhoto
      const rx = m + leftBoxW + rightBoxW / 2;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(15, 23, 42);
      doc.text('NF-e', rx, y + 4.3, { align: 'center' });
      doc.setFontSize(7.6);
      doc.text(`Nº ${fmtNumeroNfe(nota.numero)}`, rx, y + 8.8, { align: 'center' });
      doc.text(`Série ${nota.serie || '1'}`, rx, y + 12.6, { align: 'center' });

      y += canhotoH + 1.5;
      // Linha tracejada de corte
      doc.setDrawColor(100, 116, 139);
      doc.setLineWidth(0.2);
      (doc as any).setLineDashPattern?.([1.5, 1.5], 0);
      doc.line(m, y, pageW - m, y);
      (doc as any).setLineDashPattern?.([], 0);
      y += 1.8;
    }

    // 2. Cabeçalho Tripartido Oficial (33mm)
    const hdrH = 33;
    const emitW = 79;
    const danfeW = 35;
    const barW = contentW - emitW - danfeW; // 84mm

    // Esquerda: Emitente
    drawBox(doc, m, y, emitW, hdrH, { rounded: r, lineWidth: 0.25 });
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(5);
    doc.setTextColor(100, 116, 139);
    doc.text('IDENTIFICAÇÃO DO EMITENTE', m + 1.5, y + 2.6);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.2);
    doc.setTextColor(15, 23, 42);
    const emitNameLines = doc.splitTextToSize(nota.prestador.razaoSocial.toUpperCase(), emitW - 4);
    doc.text(emitNameLines.slice(0, 2), m + emitW / 2, y + 8.4, { align: 'center' });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.8);
    doc.setTextColor(30, 41, 59);
    const emitAddrLines = doc.splitTextToSize(
      [
        fmtEnderecoLinha(nota.prestador.endereco),
        `${fmtMunicipioUf(nota.prestador.endereco.municipio, nota.prestador.endereco.uf)} - CEP: ${formatCep(nota.prestador.endereco.cep) || '—'}`,
        nota.prestador.telefone ? `Fone: ${nota.prestador.telefone}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
      emitW - 4
    );
    doc.text(emitAddrLines.slice(0, 4), m + emitW / 2, y + 17.5, { align: 'center', lineHeightFactor: 1.2 });

    // Centro: DANFE
    const danfeX = m + emitW;
    drawBox(doc, danfeX, y, danfeW, hdrH, { rounded: r, lineWidth: 0.25 });
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11.5);
    doc.setTextColor(15, 23, 42);
    doc.text('DANFE', danfeX + danfeW / 2, y + 5.6, { align: 'center' });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(5.5);
    doc.text('Documento Auxiliar da', danfeX + danfeW / 2, y + 8.8, { align: 'center' });
    doc.text('Nota Fiscal Eletrônica', danfeX + danfeW / 2, y + 11.4, { align: 'center' });

    doc.setFontSize(5.6);
    doc.text('0 - ENTRADA', danfeX + 2.2, y + 15.8);
    doc.text('1 - SAÍDA', danfeX + 2.2, y + 18.7);
    drawBox(doc, danfeX + danfeW - 8.5, y + 13.4, 6.2, 6.2, { lineWidth: 0.25 });
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.text(nota.tipoOperacaoNfe || '1', danfeX + danfeW - 5.4, y + 17.8, { align: 'center' });

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.2);
    doc.text(`Nº ${fmtNumeroNfe(nota.numero)}`, danfeX + danfeW / 2, y + 24, { align: 'center' });
    doc.setFontSize(7.4);
    doc.text(`SÉRIE ${nota.serie || '1'}`, danfeX + danfeW / 2, y + 27.6, { align: 'center' });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.6);
    doc.text(`Folha ${pageNum}/__TOTAL__`, danfeX + danfeW / 2, y + 31.2, { align: 'center' });

    // Direita: Código de Barras CODE-128C + Chave de Acesso
    const barX = danfeX + danfeW;
    drawBox(doc, barX, y, barW, hdrH, { rounded: r, lineWidth: 0.25 });

    const chaveDigits = onlyDigits(nota.chaveAcesso);
    if (chaveDigits) {
      drawCode128Vector(doc, chaveDigits, barX + 2, y + 2, barW - 4, 11.5);
    }

    doc.setLineWidth(0.2);
    doc.line(barX, y + 15.2, barX + barW, y + 15.2);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(5);
    doc.setTextColor(71, 85, 105);
    doc.text('CHAVE DE ACESSO', barX + 1.4, y + 17.6);
    doc.setFont('courier', 'bold');
    doc.setFontSize(6.5);
    doc.setTextColor(15, 23, 42);
    doc.text(
      fitSingleLineText(doc, formatChaveAcessoGrupos(chaveDigits) || '—', barW - 2.8),
      barX + barW / 2,
      y + 21.4,
      { align: 'center' }
    );

    doc.line(barX, y + 23.2, barX + barW, y + 23.2);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(5.4);
    doc.setTextColor(51, 65, 85);
    doc.text(
      'Consulta de autenticidade no portal nacional da NF-e',
      barX + barW / 2,
      y + 26.8,
      { align: 'center' }
    );
    doc.text(
      'www.nfe.fazenda.gov.br/portal ou no site da SEFAZ Autorizadora',
      barX + barW / 2,
      y + 30.2,
      { align: 'center' }
    );

    y += hdrH;

    // 3. Natureza da Operação + Protocolo + IE / CNPJ
    const rowH = 7.6;
    drawFieldCell(doc, m, y, 114, rowH, 'Natureza da Operação', nota.naturezaOperacao || 'PRESTAÇÃO DE SERVIÇOS', {
      rounded: r,
    });
    const protText = nota.protocoloAutorizacao
      ? `${nota.protocoloAutorizacao} - ${fmtDateTimeBR(nota.dataAutorizacao)}`
      : 'Sem protocolo no XML';
    drawFieldCell(doc, m + 114, y, contentW - 114, rowH, 'Protocolo de Autorização de Uso', protText, {
      rounded: r,
      align: 'center',
      valueSize: 7.2,
    });
    y += rowH;

    drawFieldCell(doc, m, y, 66, rowH, 'Inscrição Estadual', nota.prestador.inscricaoEstadual || 'ISENTO', {
      rounded: r,
    });
    drawFieldCell(doc, m + 66, y, 66, rowH, 'Inscrição Municipal', nota.prestador.inscricaoMunicipal || '—', {
      rounded: r,
    });
    drawFieldCell(doc, m + 132, y, contentW - 132, rowH, 'CNPJ / CPF', formatCnpjCpf(nota.prestador.cnpjCpf) || '—', {
      rounded: r,
      bold: true,
      mono: true,
    });
    y += rowH + 1.5;

    return y;
  };

  let y = drawDanfeHeader(1, true);
  const rowH = 7.6;

  // --- DESTINATÁRIO / REMETENTE ---
  y = drawSectionBand(doc, m, y, contentW, 'Destinatário / Remetente', 'danfe');
  drawFieldCell(doc, m, y, 118, rowH, 'Nome / Razão Social', nota.tomador.razaoSocial, {
    rounded: r,
    bold: true,
  });
  drawFieldCell(doc, m + 118, y, 48, rowH, 'CNPJ / CPF', formatCnpjCpf(nota.tomador.cnpjCpf) || '—', {
    rounded: r,
    bold: true,
    mono: true,
  });
  drawFieldCell(doc, m + 166, y, contentW - 166, rowH, 'Data da Emissão', fmtDateBR(nota.dataEmissao), {
    rounded: r,
    align: 'center',
    bold: true,
  });
  y += rowH;

  drawFieldCell(doc, m, y, 100, rowH, 'Endereço', fmtEnderecoLinha(nota.tomador.endereco), { rounded: r });
  drawFieldCell(doc, m + 100, y, 42, rowH, 'Bairro / Distrito', nota.tomador.endereco.bairro || '—', { rounded: r });
  drawFieldCell(doc, m + 142, y, 24, rowH, 'CEP', formatCep(nota.tomador.endereco.cep) || '—', {
    rounded: r,
    align: 'center',
  });
  drawFieldCell(doc, m + 166, y, contentW - 166, rowH, 'Data da Saída/Entrada', fmtDateBR(nota.dataEmissao), {
    rounded: r,
    align: 'center',
  });
  y += rowH;

  drawFieldCell(doc, m, y, 82, rowH, 'Município', nota.tomador.endereco.municipio || '—', { rounded: r });
  drawFieldCell(doc, m + 82, y, 36, rowH, 'Fone / Fax', nota.tomador.telefone || '—', { rounded: r });
  drawFieldCell(doc, m + 118, y, 14, rowH, 'UF', nota.tomador.endereco.uf || '—', {
    rounded: r,
    align: 'center',
  });
  drawFieldCell(
    doc,
    m + 132,
    y,
    34,
    rowH,
    'Inscrição Estadual',
    nota.tomador.inscricaoEstadual || 'ISENTO',
    { rounded: r }
  );
  drawFieldCell(
    doc,
    m + 166,
    y,
    contentW - 166,
    rowH,
    'Hora de Emissão',
    nota.dataHoraEmissao?.match(/T(\d{2}:\d{2})/)?.[1] || '—',
    { rounded: r, align: 'center' }
  );
  y += rowH + 1.5;

  // --- FATURA / DUPLICATAS (quando existir no XML) ---
  if (nota.duplicatas && nota.duplicatas.length > 0) {
    y = drawSectionBand(doc, m, y, contentW, 'Fatura / Duplicatas', 'danfe');
    const maxCols = Math.min(nota.duplicatas.length, 4);
    const dupW = contentW / maxCols;
    const dupSlice = nota.duplicatas.slice(0, 4);
    dupSlice.forEach((dup, idx) => {
      drawFieldCell(
        doc,
        m + idx * dupW,
        y,
        dupW,
        rowH,
        `Dup. ${dup.numero || idx + 1} · Venc. ${fmtDateBR(dup.vencimento)}`,
        fmtMoneyBRL(dup.valor),
        { rounded: r, align: 'right', bold: true }
      );
    });
    y += rowH + 1.5;
  }

  // --- CÁLCULO DO IMPOSTO ---
  const v = nota.valores;
  y = drawSectionBand(doc, m, y, contentW, 'Cálculo do Imposto', 'danfe');
  const w5 = contentW / 5;
  drawFieldCell(doc, m, y, w5, rowH, 'Base de Cálc. ICMS', fmtMoney(v.baseCalculoIcms), { rounded: r, align: 'right' });
  drawFieldCell(doc, m + w5, y, w5, rowH, 'Valor do ICMS', fmtMoney(v.valorIcms), { rounded: r, align: 'right' });
  drawFieldCell(doc, m + w5 * 2, y, w5, rowH, 'Base Cálc. ICMS ST', fmtMoney(v.baseCalculoIcmsSt), {
    rounded: r,
    align: 'right',
  });
  drawFieldCell(doc, m + w5 * 3, y, w5, rowH, 'Valor ICMS ST', fmtMoney(v.valorIcmsSt), {
    rounded: r,
    align: 'right',
  });
  drawFieldCell(doc, m + w5 * 4, y, w5, rowH, 'V. Total dos Produtos', fmtMoney(v.valorProdutos), {
    rounded: r,
    align: 'right',
    bold: true,
  });
  y += rowH;

  const w6 = contentW / 6;
  drawFieldCell(doc, m, y, w6, rowH, 'Valor do Frete', fmtMoney(v.valorFrete), { rounded: r, align: 'right' });
  drawFieldCell(doc, m + w6, y, w6, rowH, 'Valor do Seguro', fmtMoney(v.valorSeguro), { rounded: r, align: 'right' });
  drawFieldCell(doc, m + w6 * 2, y, w6, rowH, 'Desconto', fmtMoney(v.valorDescontoIncondicionado), {
    rounded: r,
    align: 'right',
  });
  drawFieldCell(doc, m + w6 * 3, y, w6, rowH, 'Outras Despesas', fmtMoney(v.valorOutrasDespesas), {
    rounded: r,
    align: 'right',
  });
  drawFieldCell(doc, m + w6 * 4, y, w6, rowH, 'Valor do IPI', fmtMoney(v.valorIpi), { rounded: r, align: 'right' });
  drawFieldCell(doc, m + w6 * 5, y, w6, rowH, 'V. Total da Nota', fmtMoneyBRL(v.valorTotalNota), {
    rounded: r,
    align: 'right',
    bold: true,
    fill: [241, 245, 249],
    valueSize: 8.4,
  });
  y += rowH + 1.5;

  // --- CÁLCULO DO ISSQN (essencial para NF-e de serviços DF / conjugadas) ---
  if (v.valorServicos > 0 || v.valorIss > 0 || v.baseCalculoIss > 0) {
    y = drawSectionBand(doc, m, y, contentW, 'Cálculo do ISSQN', 'danfe');
    const wIss = contentW / 5;
    drawFieldCell(doc, m, y, wIss, rowH, 'Inscrição Municipal', nota.prestador.inscricaoMunicipal || '—', {
      rounded: r,
    });
    drawFieldCell(doc, m + wIss, y, wIss, rowH, 'V. Total dos Serviços', fmtMoneyBRL(v.valorServicos), {
      rounded: r,
      align: 'right',
      bold: true,
    });
    drawFieldCell(doc, m + wIss * 2, y, wIss, rowH, 'Base de Cálculo ISSQN', fmtMoneyBRL(v.baseCalculoIss), {
      rounded: r,
      align: 'right',
    });
    drawFieldCell(doc, m + wIss * 3, y, wIss, rowH, 'Valor Total do ISSQN', fmtMoneyBRL(v.valorIss), {
      rounded: r,
      align: 'right',
      bold: v.valorIss > 0,
    });
    drawFieldCell(
      doc,
      m + wIss * 4,
      y,
      wIss,
      rowH,
      'ISS Retido / Líquido',
      v.issRetido ? `SIM · ${fmtMoneyBRL(v.valorLiquido)}` : `NÃO · ${fmtMoneyBRL(v.valorLiquido)}`,
      { rounded: r, align: 'right', bold: v.issRetido }
    );
    y += rowH + 1.5;
  }

  // Retenções Federais se houver
  if (v.valorPis + v.valorCofins + v.valorCsll + v.valorIr + v.valorInss > 0) {
    y = drawSectionBand(doc, m, y, contentW, 'Retenções de Tributos Federais', 'danfe');
    const wr = contentW / 6;
    drawFieldCell(doc, m, y, wr, rowH, 'Ret. PIS', fmtMoney(v.valorPis), { rounded: r, align: 'right' });
    drawFieldCell(doc, m + wr, y, wr, rowH, 'Ret. COFINS', fmtMoney(v.valorCofins), { rounded: r, align: 'right' });
    drawFieldCell(doc, m + wr * 2, y, wr, rowH, 'Ret. CSLL', fmtMoney(v.valorCsll), { rounded: r, align: 'right' });
    drawFieldCell(doc, m + wr * 3, y, wr, rowH, 'Ret. IRRF', fmtMoney(v.valorIr), { rounded: r, align: 'right' });
    drawFieldCell(doc, m + wr * 4, y, wr, rowH, 'Ret. Prev. (INSS)', fmtMoney(v.valorInss), {
      rounded: r,
      align: 'right',
    });
    drawFieldCell(doc, m + wr * 5, y, wr, rowH, 'Valor Líquido', fmtMoneyBRL(v.valorLiquido), {
      rounded: r,
      align: 'right',
      bold: true,
      fill: [241, 245, 249],
    });
    y += rowH + 1.5;
  }

  // --- DADOS DOS PRODUTOS / SERVIÇOS ---
  const cols = [
    { key: 'codigo', label: 'CÓD.', w: 16, align: 'left' as const },
    { key: 'descricao', label: 'DESCRIÇÃO DO PRODUTO / SERVIÇO', w: 72, align: 'left' as const },
    { key: 'ncm', label: 'NCM/SH', w: 14, align: 'center' as const },
    { key: 'cst', label: 'CST', w: 9, align: 'center' as const },
    { key: 'cfop', label: 'CFOP', w: 10, align: 'center' as const },
    { key: 'unidade', label: 'UN', w: 8, align: 'center' as const },
    { key: 'qtd', label: 'QTD.', w: 11, align: 'right' as const },
    { key: 'vunit', label: 'V. UNIT.', w: 15, align: 'right' as const },
    { key: 'vtot', label: 'V. TOTAL', w: 16, align: 'right' as const },
    { key: 'bc', label: 'BC IMP.', w: 11, align: 'right' as const },
    { key: 'vimp', label: 'V. IMP.', w: 9, align: 'right' as const },
    { key: 'aliq', label: 'ALÍQ%', w: 7, align: 'right' as const },
  ];

  const drawItemsHeader = (startY: number): number => {
    let ny = drawSectionBand(doc, m, startY, contentW, 'Dados dos Produtos / Serviços', 'danfe');
    const thH = 5.2;
    drawBox(doc, m, ny, contentW, thH, { fill: [241, 245, 249], lineWidth: 0.22 });
    let cx = m;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(5);
    doc.setTextColor(15, 23, 42);
    cols.forEach((col, i) => {
      if (i > 0) {
        doc.line(cx, ny, cx, ny + thH);
      }
      const tx = col.align === 'right' ? cx + col.w - 0.8 : col.align === 'center' ? cx + col.w / 2 : cx + 0.8;
      doc.text(col.label, tx, ny + 3.4, { align: col.align });
      cx += col.w;
    });
    return ny + thH;
  };

  y = drawItemsHeader(y);

  const itemsList =
    nota.itens && nota.itens.length > 0
      ? nota.itens
      : [
          {
            codigo: 'SERV',
            descricao: nota.discriminacao || 'Prestação de serviços conforme XML fiscal',
            ncm: '',
            cst: 'ISS',
            cfop: '',
            unidade: 'UN',
            quantidade: 1,
            valorUnitario: nota.valores.valorServicos,
            valorTotal: nota.valores.valorServicos,
            baseCalculo: nota.valores.baseCalculoIss,
            valorImposto: nota.valores.valorIss,
            aliquota: nota.valores.aliquotaIss,
          },
        ];

  const footerReservedH = 34;
  let currentPage = 1;

  for (const item of itemsList) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.3);
    const descWrapped: string[] = doc.splitTextToSize(item.descricao || '—', cols[1].w - 1.8);
    const itemH = Math.max(5.2, descWrapped.length * 2.8 + 2.2);

    if (y + itemH > pageH - footerReservedH) {
      currentPage += 1;
      doc.addPage();
      y = drawDanfeHeader(currentPage, false);
      y = drawItemsHeader(y);
    }

    drawBox(doc, m, y, contentW, itemH, { lineWidth: 0.16, strokeColor: [148, 163, 184] });
    let cx = m;
    const valuesByCol = [
      item.codigo || '—',
      '', // desenhado multi-linha
      item.ncm || '',
      item.cst || '',
      item.cfop || '',
      item.unidade || '',
      fmtQty(item.quantidade),
      fmtMoney(item.valorUnitario),
      fmtMoney(item.valorTotal),
      item.baseCalculo ? fmtMoney(item.baseCalculo) : '',
      item.valorImposto ? fmtMoney(item.valorImposto) : '',
      item.aliquota ? fmtMoney(item.aliquota) : '',
    ];

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.2);
    doc.setTextColor(15, 23, 42);

    cols.forEach((col, idx) => {
      if (idx > 0) {
        doc.setDrawColor(203, 213, 225);
        doc.setLineWidth(0.15);
        doc.line(cx, y, cx, y + itemH);
      }
      if (idx === 1) {
        doc.text(descWrapped, cx + 0.9, y + 3.2, { lineHeightFactor: 1.15 });
      } else {
        const txt = fitSingleLineText(doc, valuesByCol[idx], col.w - 1.4);
        const tx = col.align === 'right' ? cx + col.w - 0.8 : col.align === 'center' ? cx + col.w / 2 : cx + 0.8;
        doc.text(txt, tx, y + 3.4, { align: col.align });
      }
      cx += col.w;
    });

    y += itemH;
  }

  // --- DADOS ADICIONAIS (ancorado abaixo dos itens ou no rodapé da última folha) ---
  const dadosAdicY = Math.max(y + 2, pageH - 33);
  if (dadosAdicY + 26 > pageH - 5) {
    currentPage += 1;
    doc.addPage();
    y = drawDanfeHeader(currentPage, false);
  } else {
    y = dadosAdicY;
  }

  y = drawSectionBand(doc, m, y, contentW, 'Dados Adicionais', 'danfe');
  const adicH = Math.max(18, pageH - 8 - y);
  const infoW = contentW * 0.66;
  const fiscoW = contentW - infoW;

  drawBox(doc, m, y, infoW, adicH, { rounded: r, lineWidth: 0.22 });
  drawBox(doc, m + infoW, y, fiscoW, adicH, { rounded: r, lineWidth: 0.22 });

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(5);
  doc.setTextColor(71, 85, 105);
  doc.text('INFORMAÇÕES COMPLEMENTARES', m + 1.3, y + 2.6);
  doc.text('RESERVADO AO FISCO', m + infoW + 1.3, y + 2.6);

  if (nota.outrasInformacoes) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.setTextColor(15, 23, 42);
    const maxLines = Math.max(2, Math.floor((adicH - 4.5) / 2.9));
    const lines = doc.splitTextToSize(nota.outrasInformacoes, infoW - 2.6);
    doc.text(lines.slice(0, maxLines), m + 1.3, y + 5.6, { lineHeightFactor: 1.18 });
  }

  // Atualiza "Folha X/__TOTAL__" em todas as páginas
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    // Sobrescreve o marcador __TOTAL__ com fundo branco limpo na caixa DANFE
    const danfeX = m + 79;
    const headerTop = p === 1 ? m + 14.5 + 1.5 + 1.8 : m;
    doc.setFillColor(255, 255, 255);
    doc.rect(danfeX + 2, headerTop + 28.4, 31, 3.6, 'F');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.6);
    doc.setTextColor(15, 23, 42);
    doc.text(`Folha ${p}/${totalPages}`, danfeX + 17.5, headerTop + 31.2, { align: 'center' });
  }

  return doc;
}

// ============================================================================
// MARCA D'ÁGUA OFICIAL DE CANCELAMENTO (VERMELHO TRANSLÚCIDO EM TODAS AS PÁGINAS)
// ============================================================================

function drawCanceladaWatermarkOnAllPages(doc: jsPDF, nota: NotaFiscalEstruturada): void {
  if (!nota.cancelada) return;
  const totalPages = doc.getNumberOfPages();
  const GStateCtor = (doc as any).GState;
  const formattedCancelDate = nota.canceladaEm ? fmtDateTimeBR(nota.canceladaEm, '', false) : '';
  const cancelDateText = formattedCancelDate
    ? `CANCELAMENTO CONFIRMADO EM ${formattedCancelDate.replace(' ', ' ÀS ')}`
    : 'DOCUMENTO FISCAL SEM VALOR — NOTA CANCELADA';

  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    try {
      if (typeof GStateCtor === 'function') {
        doc.saveGraphicsState();
        doc.setGState(new GStateCtor({ opacity: 0.22 }));
      }
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(64);
      doc.setTextColor(220, 38, 38);
      doc.text('CANCELADA', 105, 162, { align: 'center', angle: 35 });

      doc.setFontSize(11);
      doc.text(cancelDateText, 105, 174, { align: 'center', angle: 35 });

      if (typeof GStateCtor === 'function') {
        doc.restoreGraphicsState();
      }
    } catch {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(54);
      doc.setTextColor(239, 154, 154);
      doc.text('CANCELADA', 105, 162, { align: 'center', angle: 35 });
    }
  }
}

// ============================================================================
// API PÚBLICA DO GERADOR DE PDF OFICIAL
// ============================================================================

export interface GeneratedNotaPdfResult {
  blob: Blob;
  filename: string;
  objectUrl: string;
}

export function generateNotaFiscalPdf(nota: NotaFiscalEstruturada): GeneratedNotaPdfResult {
  const doc = nota.tipoPadrao === 'nfe_servico' ? renderDanfePdf(nota) : renderDanfsePdf(nota);
  if (nota.cancelada) {
    drawCanceladaWatermarkOnAllPages(doc, nota);
  }
  const blob = doc.output('blob');
  const objectUrl = URL.createObjectURL(blob);
  const prefix = nota.tipoPadrao === 'nfe_servico' ? 'DANFE' : 'DANFSE';
  const statusSuffix = nota.cancelada ? '_CANCELADA' : '';
  const prestSlug = sanitizeFilenamePart(nota.prestador.razaoSocial || 'Fornecedor');
  const numSlug = sanitizeFilenamePart(nota.numero || 'SN');
  const filename = `${prefix}_${numSlug}_${prestSlug}${statusSuffix}.pdf`;
  return { blob, filename, objectUrl };
}

export function downloadNotaFiscalPdf(nota: NotaFiscalEstruturada): void {
  const { objectUrl, filename } = generateNotaFiscalPdf(nota);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
}
