import { jsPDF } from 'jspdf';

export interface ClassificationPdfData {
  salarioRef: string;
  beneficioRef: string;
  salario: number;
  alimentacao: number;
  transporte: number;
  decimoTerceiro?: number;
  decimoTerceiroRef?: string;
}

export interface PdfBlockOffsets {
  leftMm: number;
  topMm: number;
  widthMm: number;
  heightMm: number;
}

export const DEFAULT_PDF_OFFSETS: PdfBlockOffsets = {
  leftMm: 125,
  topMm: 220,
  widthMm: 52,
  heightMm: 35,
};

const formatCurrency = (val: number): string => {
  if (val === undefined || val === null || val <= 0) return 'Ausente';
  return val.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

export const drawClassificationBlock = (
  doc: jsPDF,
  data: ClassificationPdfData,
  offsets: PdfBlockOffsets = DEFAULT_PDF_OFFSETS
) => {
  const { leftMm, topMm, widthMm, heightMm } = offsets;
  const hasDecimoTerceiro = (data.decimoTerceiro ?? 0) > 0;
  const rowHeight = heightMm / 7;
  const effectiveHeightMm = hasDecimoTerceiro ? rowHeight * 9 : heightMm;
  const effectiveTopMm = hasDecimoTerceiro ? Math.max(10, topMm - 2 * rowHeight) : topMm;
  const paddingX = 1.5;
  const fontSize = 10;

  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.25);
  doc.rect(leftMm, effectiveTopMm, widthMm, effectiveHeightMm, 'S');
  doc.setTextColor(0, 0, 0);

  const getRowBaseline = (rowIndex: number, customFontSize = fontSize) => {
    return effectiveTopMm + rowIndex * rowHeight + rowHeight / 2 + (customFontSize * 0.35) / 2;
  };

  // Row 1: Header fixo
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(fontSize);
  doc.text('EBAC - Classificação', leftMm + paddingX, getRowBaseline(0));

  doc.setDrawColor(180, 180, 180);
  doc.line(leftMm, effectiveTopMm + rowHeight, leftMm + widthMm, effectiveTopMm + rowHeight);

  // Row 2: Salários
  doc.setDrawColor(0, 0, 0);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(fontSize);
  doc.text('Salários', leftMm + paddingX, getRowBaseline(1));

  // Row 3: Ref + R$ + Valor Salário
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(fontSize);
  const refTextSal = `Ref.:  ${data.salarioRef || 'Ausente'}`;
  doc.text(refTextSal, leftMm + paddingX, getRowBaseline(2));
  const refWidthSal = doc.getTextWidth(refTextSal);
  doc.text('R$', leftMm + paddingX + refWidthSal + 2.5, getRowBaseline(2));
  doc.text(formatCurrency(data.salario), leftMm + widthMm - paddingX, getRowBaseline(2), { align: 'right' });

  doc.line(leftMm, effectiveTopMm + 3 * rowHeight, leftMm + widthMm, effectiveTopMm + 3 * rowHeight);

  // Row 4: Vale Alimentação
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(fontSize);
  doc.text('Vale Alimentação', leftMm + paddingX, getRowBaseline(3));

  // Row 5: Ref + R$ + Valor Alimentação
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(fontSize);
  const refTextAlim = `Ref.:  ${data.beneficioRef || 'Ausente'}`;
  doc.text(refTextAlim, leftMm + paddingX, getRowBaseline(4));
  const refWidthAlim = doc.getTextWidth(refTextAlim);
  doc.text('R$', leftMm + paddingX + refWidthAlim + 2.5, getRowBaseline(4));
  doc.text(formatCurrency(data.alimentacao), leftMm + widthMm - paddingX, getRowBaseline(4), { align: 'right' });

  doc.line(leftMm, effectiveTopMm + 5 * rowHeight, leftMm + widthMm, effectiveTopMm + 5 * rowHeight);

  // Row 6: Vale Transporte
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(fontSize);
  doc.text('Vale Transporte', leftMm + paddingX, getRowBaseline(5));

  // Row 7: Ref + R$ + Valor Transporte
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(fontSize);
  const refTextTrans = `Ref.:  ${data.beneficioRef || 'Ausente'}`;
  doc.text(refTextTrans, leftMm + paddingX, getRowBaseline(6));
  const refWidthTrans = doc.getTextWidth(refTextTrans);
  doc.text('R$', leftMm + paddingX + refWidthTrans + 2.5, getRowBaseline(6));
  doc.text(formatCurrency(data.transporte), leftMm + widthMm - paddingX, getRowBaseline(6), { align: 'right' });

  // Bloco condicional (4º bloco): 13º Salário — incluído apenas quando houver 13º na folha
  if (hasDecimoTerceiro) {
    doc.line(leftMm, effectiveTopMm + 7 * rowHeight, leftMm + widthMm, effectiveTopMm + 7 * rowHeight);

    // Row 8: 13º Salário
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(fontSize);
    doc.text('13º Salário', leftMm + paddingX, getRowBaseline(7));

    // Row 9: Ref (mesma referência da folha) + R$ + Valor 13º
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(fontSize);
    const refText13 = `Ref.:  ${data.decimoTerceiroRef || data.salarioRef || 'Ausente'}`;
    doc.text(refText13, leftMm + paddingX, getRowBaseline(8));
    const refWidth13 = doc.getTextWidth(refText13);
    doc.text('R$', leftMm + paddingX + refWidth13 + 2.5, getRowBaseline(8));
    doc.text(formatCurrency(data.decimoTerceiro ?? 0), leftMm + widthMm - paddingX, getRowBaseline(8), {
      align: 'right',
    });
  }
};

export const exportClassificationPdf = (
  fileName: string,
  data: ClassificationPdfData,
  offsets: PdfBlockOffsets = DEFAULT_PDF_OFFSETS
) => {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  drawClassificationBlock(doc, data, offsets);
  doc.save(`Classificacao_${fileName || 'Folha'}.pdf`);
};

export const exportBatchClassificationPdf = (
  items: Array<{ fileName: string; data: ClassificationPdfData }>,
  offsets: PdfBlockOffsets = DEFAULT_PDF_OFFSETS
) => {
  if (items.length === 0) return;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  items.forEach((item, index) => {
    if (index > 0) doc.addPage('a4', 'portrait');
    drawClassificationBlock(doc, item.data, offsets);
  });
  doc.save(`Classificacao_Lote_${new Date().toISOString().slice(0, 10)}.pdf`);
};
