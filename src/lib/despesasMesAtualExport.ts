import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import * as XLSX from 'xlsx';
import {
  buildEstimativaDisclaimerText,
  DespesaMesAtualPrevista,
  DespesasMesAtualReport,
} from './despesasMesAtualService';

function roundMoney(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function formatBRL(value: number): string {
  return (Number(value) || 0).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
}

function formatIsoDateBr(iso?: string): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return '-';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

function sanitizeFileSlug(text: string): string {
  return (text || 'condominio')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase()
    .slice(0, 48);
}

function buildDescriptionCell(item: {
  descricaoConta?: string;
  contaContabil?: string;
  complemento?: string;
  numParcela?: string;
  consumoMatricula?: string;
}): string {
  const parts: string[] = [];
  if (item.descricaoConta) {
    parts.push(item.descricaoConta);
  } else if (item.contaContabil) {
    parts.push(`Conta ${item.contaContabil}`);
  }
  if (item.complemento) {
    parts.push(item.complemento);
  }
  if (item.numParcela) {
    parts.push(`Parc. ${item.numParcela}`);
  }
  if (item.consumoMatricula) {
    parts.push(`Matr. ${item.consumoMatricula}`);
  }
  return parts.join(' • ') || '-';
}

function computeExportTotals(
  report: DespesasMesAtualReport,
  activePrevistas: DespesaMesAtualPrevista[]
) {
  const totalPagas = roundMoney(report.pagas.reduce((acc, i) => acc + i.valor, 0));
  const totalAPagarLancadas = roundMoney(
    report.aPagarLancadas.reduce((acc, i) => acc + i.valor, 0)
  );
  const totalPrevistas = roundMoney(
    activePrevistas.reduce((acc, i) => acc + i.valorEstimado, 0)
  );
  const totalRestanteAPagar = roundMoney(totalAPagarLancadas + totalPrevistas);
  const totalProjetadoMes = roundMoney(totalPagas + totalRestanteAPagar);

  return {
    totalPagas,
    totalAPagarLancadas,
    totalPrevistas,
    totalRestanteAPagar,
    totalProjetadoMes,
  };
}

/**
 * Exporta o relatório "Despesas Mês Atual" em PDF executivo pronto para envio ao síndico.
 */
export function exportDespesasMesAtualToPdf(
  report: DespesasMesAtualReport,
  activePrevistas: DespesaMesAtualPrevista[]
): string {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 14;
  const contentWidth = pageWidth - marginX * 2;

  const totals = computeExportTotals(report, activePrevistas);
  const generatedLabel = new Date(report.generatedAtIso || Date.now()).toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  // Cabeçalho limpo
  doc.setFillColor(15, 23, 42); // slate-900
  doc.rect(0, 0, pageWidth, 26, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13.5);
  doc.text('Despesas Mês Atual — Posição e Previsão até o Fim do Mês', marginX, 11);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(203, 213, 225); // slate-300
  doc.text(
    `${report.condominioNome}  |  Competência: ${report.competenciaLabel}`,
    marginX,
    17.5
  );

  doc.setFontSize(7.5);
  doc.setTextColor(148, 163, 184); // slate-400
  doc.text(`Emitido em ${generatedLabel}`, marginX, 22.5);

  // Faixa de KPIs resumidos (5 colunas)
  let currentY = 32;
  const kpiItems = [
    {
      label: 'PAGAS NO MÊS',
      value: formatBRL(totals.totalPagas),
      sub: `${report.pagas.length} ${report.pagas.length === 1 ? 'item' : 'itens'}`,
      accent: [5, 150, 105] as [number, number, number], // emerald-600
    },
    {
      label: 'A PAGAR (LANÇADAS)',
      value: formatBRL(totals.totalAPagarLancadas),
      sub: `${report.aPagarLancadas.length} ${report.aPagarLancadas.length === 1 ? 'item' : 'itens'}`,
      accent: [30, 41, 59] as [number, number, number], // slate-800
    },
    {
      label: 'PREVISTAS (ESTIM.)',
      value: formatBRL(totals.totalPrevistas),
      sub: `${activePrevistas.length} ${activePrevistas.length === 1 ? 'item' : 'itens'}`,
      accent: [180, 83, 9] as [number, number, number], // amber-700
    },
    {
      label: 'RESTANTE A PAGAR',
      value: formatBRL(totals.totalRestanteAPagar),
      sub: 'Lançadas + Previstas',
      accent: [15, 23, 42] as [number, number, number], // slate-900
    },
    {
      label: 'TOTAL PROJETADO',
      value: formatBRL(totals.totalProjetadoMes),
      sub: 'Compromisso do mês',
      accent: [15, 23, 42] as [number, number, number],
    },
  ];

  const gap = 2.5;
  const boxW = (contentWidth - gap * (kpiItems.length - 1)) / kpiItems.length;
  const boxH = 18;

  kpiItems.forEach((kpi, idx) => {
    const x = marginX + idx * (boxW + gap);
    doc.setFillColor(idx === 3 ? 241 : 248, idx === 3 ? 245 : 250, idx === 3 ? 249 : 252);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.25);
    doc.roundedRect(x, currentY, boxW, boxH, 1.5, 1.5, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.2);
    doc.setTextColor(100, 116, 139);
    doc.text(kpi.label, x + 2.5, currentY + 5);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.2);
    doc.setTextColor(kpi.accent[0], kpi.accent[1], kpi.accent[2]);
    doc.text(kpi.value, x + 2.5, currentY + 11.2);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.2);
    doc.setTextColor(100, 116, 139);
    doc.text(kpi.sub, x + 2.5, currentY + 15.6);
  });

  currentY += boxH + 7;

  const ensureSpace = (neededMm: number) => {
    if (currentY + neededMm > pageHeight - 16) {
      doc.addPage();
      currentY = 16;
    }
  };

  const drawSectionTitle = (title: string, subtitle: string) => {
    ensureSpace(16);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(15, 23, 42);
    doc.text(title, marginX, currentY);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(subtitle, pageWidth - marginX, currentY, { align: 'right' });

    currentY += 2.5;
  };

  // =========================================================================
  // Bloco 1 — Despesas Pagas no Mês
  // =========================================================================
  drawSectionTitle(
    `1. Despesas Pagas no Mês (${report.pagas.length})`,
    `Subtotal: ${formatBRL(totals.totalPagas)}`
  );

  const pagasRows =
    report.pagas.length > 0
      ? report.pagas.map((item) => [
          formatIsoDateBr(item.vencimento),
          formatIsoDateBr(item.dataLiquidacao),
          item.fornecedor,
          buildDescriptionCell(item),
          formatBRL(item.valor),
        ])
      : [['-', '-', 'Nenhuma despesa paga registrada nesta competência.', '', '']];

  autoTable(doc, {
    startY: currentY,
    margin: { left: marginX, right: marginX },
    head: [['Vencimento', 'Pagamento', 'Fornecedor', 'Categoria / Descrição', 'Valor']],
    body: pagasRows,
    foot:
      report.pagas.length > 0
        ? [['', '', '', 'Subtotal Pagas no Mês', formatBRL(totals.totalPagas)]]
        : undefined,
    theme: 'grid',
    styles: {
      font: 'helvetica',
      fontSize: 7.8,
      cellPadding: 2,
      textColor: [30, 41, 59],
      lineColor: [226, 232, 240],
      lineWidth: 0.2,
      overflow: 'linebreak',
    },
    headStyles: {
      fillColor: [241, 245, 249],
      textColor: [51, 65, 85],
      fontStyle: 'bold',
      fontSize: 7.4,
    },
    footStyles: {
      fillColor: [236, 253, 245],
      textColor: [6, 95, 70],
      fontStyle: 'bold',
      fontSize: 8,
    },
    columnStyles: {
      0: { cellWidth: 20 },
      1: { cellWidth: 20 },
      2: { cellWidth: 46 },
      3: { cellWidth: 'auto' },
      4: { cellWidth: 26, halign: 'right', fontStyle: 'bold' },
    },
  });

  currentY = ((doc as any).lastAutoTable?.finalY || currentY) + 8;

  // =========================================================================
  // Bloco 2 — Despesas A Pagar (Já Lançadas)
  // =========================================================================
  drawSectionTitle(
    `2. Despesas A Pagar — Já Lançadas (${report.aPagarLancadas.length})`,
    `Subtotal: ${formatBRL(totals.totalAPagarLancadas)}`
  );

  const aPagarRows =
    report.aPagarLancadas.length > 0
      ? report.aPagarLancadas.map((item) => [
          formatIsoDateBr(item.vencimento),
          item.fornecedor,
          buildDescriptionCell(item),
          item.vencida ? 'Vencida' : 'A vencer',
          formatBRL(item.valor),
        ])
      : [['-', 'Nenhuma despesa em aberto já lançada para esta competência.', '', '', '']];

  autoTable(doc, {
    startY: currentY,
    margin: { left: marginX, right: marginX },
    head: [['Vencimento', 'Fornecedor', 'Categoria / Descrição', 'Situação', 'Valor']],
    body: aPagarRows,
    foot:
      report.aPagarLancadas.length > 0
        ? [['', '', '', 'Subtotal A Pagar (Lançadas)', formatBRL(totals.totalAPagarLancadas)]]
        : undefined,
    theme: 'grid',
    styles: {
      font: 'helvetica',
      fontSize: 7.8,
      cellPadding: 2,
      textColor: [30, 41, 59],
      lineColor: [226, 232, 240],
      lineWidth: 0.2,
      overflow: 'linebreak',
    },
    headStyles: {
      fillColor: [241, 245, 249],
      textColor: [51, 65, 85],
      fontStyle: 'bold',
      fontSize: 7.4,
    },
    footStyles: {
      fillColor: [241, 245, 249],
      textColor: [15, 23, 42],
      fontStyle: 'bold',
      fontSize: 8,
    },
    columnStyles: {
      0: { cellWidth: 21 },
      1: { cellWidth: 48 },
      2: { cellWidth: 'auto' },
      3: { cellWidth: 20, halign: 'center' },
      4: { cellWidth: 26, halign: 'right', fontStyle: 'bold' },
    },
    didParseCell: (data) => {
      if (data.section === 'body' && data.column.index === 3 && data.cell.raw === 'Vencida') {
        data.cell.styles.textColor = [190, 18, 60]; // rose-700
        data.cell.styles.fontStyle = 'bold';
      }
    },
  });

  currentY = ((doc as any).lastAutoTable?.finalY || currentY) + 8;

  // =========================================================================
  // Bloco 3 — Despesas Previstas até o Fim do Mês (Estimativa)
  // =========================================================================
  drawSectionTitle(
    `3. Despesas Previstas até o Fim do Mês — Estimativa (${activePrevistas.length})`,
    `Subtotal Estimado: ${formatBRL(totals.totalPrevistas)}`
  );

  const previstasRows =
    activePrevistas.length > 0
      ? activePrevistas.map((item) => [
          formatIsoDateBr(item.dataPrevista),
          item.fornecedor,
          buildDescriptionCell(item),
          item.criterioLabel,
          formatBRL(item.valorEstimado),
        ])
      : [['-', 'Nenhuma despesa prevista adicional até o fim do mês.', '', '', '']];

  autoTable(doc, {
    startY: currentY,
    margin: { left: marginX, right: marginX },
    head: [['Prevista para', 'Fornecedor', 'Categoria / Descrição', 'Critério', 'Valor Estimado']],
    body: previstasRows,
    foot:
      activePrevistas.length > 0
        ? [['', '', '', 'Subtotal Previstas (Estimativa)', formatBRL(totals.totalPrevistas)]]
        : undefined,
    theme: 'grid',
    styles: {
      font: 'helvetica',
      fontSize: 7.8,
      cellPadding: 2,
      textColor: [30, 41, 59],
      lineColor: [226, 232, 240],
      lineWidth: 0.2,
      overflow: 'linebreak',
    },
    headStyles: {
      fillColor: [254, 243, 199], // amber-100
      textColor: [120, 53, 15], // amber-900
      fontStyle: 'bold',
      fontSize: 7.4,
    },
    footStyles: {
      fillColor: [255, 251, 235], // amber-50
      textColor: [146, 64, 14], // amber-800
      fontStyle: 'bold',
      fontSize: 8,
    },
    columnStyles: {
      0: { cellWidth: 21 },
      1: { cellWidth: 44 },
      2: { cellWidth: 'auto' },
      3: { cellWidth: 34 },
      4: { cellWidth: 26, halign: 'right', fontStyle: 'bold' },
    },
  });

  currentY = ((doc as any).lastAutoTable?.finalY || currentY) + 7;

  // =========================================================================
  // Quadro Compacto de Resumo Final + Aviso de Estimativa (Legível e Visível)
  // =========================================================================
  const disclaimerText = buildEstimativaDisclaimerText(report);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.4);
  const disclaimerLines = doc.splitTextToSize(disclaimerText, contentWidth - 8);
  const lineHeightMm = 3.3;
  const disclaimerBoxHeight = Math.max(14, disclaimerLines.length * lineHeightMm + 7);

  ensureSpace(disclaimerBoxHeight + 12);

  // Linha de fechamento financeiro
  doc.setFillColor(241, 245, 249);
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.25);
  doc.roundedRect(marginX, currentY, contentWidth, 9, 1.5, 1.5, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.2);
  doc.setTextColor(15, 23, 42);
  doc.text(
    `Restante a Pagar até o Fim do Mês: ${formatBRL(totals.totalRestanteAPagar)}`,
    marginX + 3.5,
    currentY + 5.8
  );
  doc.text(
    `Total Projetado do Mês: ${formatBRL(totals.totalProjetadoMes)}`,
    pageWidth - marginX - 3.5,
    currentY + 5.8,
    { align: 'right' }
  );

  currentY += 12;

  // Quadro do aviso de estimativa (letra compacta, mas legível e visível)
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.25);
  doc.roundedRect(marginX, currentY, contentWidth, disclaimerBoxHeight, 1.5, 1.5, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.4);
  doc.setTextColor(51, 65, 85);
  doc.text('NOTA SOBRE ESTIMATIVAS E CRITÉRIOS DE PREVISÃO', marginX + 4, currentY + 4.8);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.3);
  doc.setTextColor(71, 85, 105);
  doc.text(disclaimerLines, marginX + 4, currentY + 8.8, { lineHeightFactor: 1.32 });

  // Numeração de páginas
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(148, 163, 184);
    doc.text(
      `Despesas Mês Atual • ${report.condominioNome} • ${report.competenciaLabel}`,
      marginX,
      pageHeight - 7
    );
    doc.text(`Página ${p} de ${totalPages}`, pageWidth - marginX, pageHeight - 7, {
      align: 'right',
    });
  }

  const filename = `despesas_mes_atual_${sanitizeFileSlug(report.condominioNome)}_${report.competencia}.pdf`;
  doc.save(filename);
  return filename;
}

/**
 * Exporta o relatório "Despesas Mês Atual" em Excel (.xlsx) pronto para compartilhamento.
 */
export function exportDespesasMesAtualToExcel(
  report: DespesasMesAtualReport,
  activePrevistas: DespesaMesAtualPrevista[]
): string {
  const totals = computeExportTotals(report, activePrevistas);
  const disclaimerText = buildEstimativaDisclaimerText(report);
  const generatedLabel = new Date(report.generatedAtIso || Date.now()).toLocaleString('pt-BR');

  const rows: Array<Array<string | number>> = [];
  const currencyCellCoords: Array<{ r: number; c: number }> = [];

  const pushRow = (r: Array<string | number>, currencyCols: number[] = []) => {
    const rowIndex = rows.length;
    rows.push(r);
    currencyCols.forEach((c) => currencyCellCoords.push({ r: rowIndex, c }));
  };

  // Cabeçalho
  pushRow(['DESPESAS MÊS ATUAL — POSIÇÃO E PREVISÃO ATÉ O FIM DO MÊS']);
  pushRow(['Condomínio:', report.condominioNome, '', 'Competência:', report.competenciaLabel]);
  pushRow(['Emitido em:', generatedLabel, '', 'Base histórica:', `${report.historyMonthsAvailable} de 3 meses`]);
  pushRow([]);

  // Resumo
  pushRow(['RESUMO CONSOLIDADO', 'Quantidade', 'Valor (R$)']);
  pushRow(['Despesas Pagas no Mês', report.pagas.length, totals.totalPagas], [2]);
  pushRow(['Despesas A Pagar (Já Lançadas)', report.aPagarLancadas.length, totals.totalAPagarLancadas], [2]);
  pushRow(['Despesas Previstas até o Fim do Mês (Estimativa)', activePrevistas.length, totals.totalPrevistas], [2]);
  pushRow(['Restante a Pagar até o Fim do Mês (Lançadas + Previstas)', report.aPagarLancadas.length + activePrevistas.length, totals.totalRestanteAPagar], [2]);
  pushRow(['Total Projetado do Mês', report.pagas.length + report.aPagarLancadas.length + activePrevistas.length, totals.totalProjetadoMes], [2]);
  pushRow([]);

  // Bloco 1 — Pagas
  pushRow([`1. DESPESAS PAGAS NO MÊS (${report.pagas.length})`]);
  pushRow(['Vencimento', 'Pagamento', 'Fornecedor', 'Categoria / Descrição', 'Documento', 'Valor (R$)']);
  if (report.pagas.length > 0) {
    report.pagas.forEach((item) => {
      pushRow(
        [
          formatIsoDateBr(item.vencimento),
          formatIsoDateBr(item.dataLiquidacao),
          item.fornecedor,
          buildDescriptionCell(item),
          item.numeroDocumento || '-',
          item.valor,
        ],
        [5]
      );
    });
  } else {
    pushRow(['-', '-', 'Nenhuma despesa paga registrada nesta competência.', '', '', 0], [5]);
  }
  pushRow(['', '', '', '', 'Subtotal Pagas no Mês', totals.totalPagas], [5]);
  pushRow([]);

  // Bloco 2 — A Pagar Lançadas
  pushRow([`2. DESPESAS A PAGAR — JÁ LANÇADAS (${report.aPagarLancadas.length})`]);
  pushRow(['Vencimento', 'Situação', 'Fornecedor', 'Categoria / Descrição', 'Documento', 'Valor (R$)']);
  if (report.aPagarLancadas.length > 0) {
    report.aPagarLancadas.forEach((item) => {
      pushRow(
        [
          formatIsoDateBr(item.vencimento),
          item.vencida ? 'Vencida' : 'A vencer',
          item.fornecedor,
          buildDescriptionCell(item),
          item.numeroDocumento || '-',
          item.valor,
        ],
        [5]
      );
    });
  } else {
    pushRow(['-', '-', 'Nenhuma despesa em aberto já lançada para esta competência.', '', '', 0], [5]);
  }
  pushRow(['', '', '', '', 'Subtotal A Pagar (Lançadas)', totals.totalAPagarLancadas], [5]);
  pushRow([]);

  // Bloco 3 — Previstas até o Fim do Mês
  pushRow([`3. DESPESAS PREVISTAS ATÉ O FIM DO MÊS — ESTIMATIVA (${activePrevistas.length})`]);
  pushRow(['Data Prevista', 'Natureza', 'Fornecedor', 'Categoria / Descrição', 'Critério', 'Valor Estimado (R$)']);
  if (activePrevistas.length > 0) {
    activePrevistas.forEach((item) => {
      const naturezaLabel =
        item.tipoNatureza === 'fixa'
          ? 'Fixa'
          : item.tipoNatureza === 'variavel'
            ? 'Variável'
            : 'Manual';
      pushRow(
        [
          formatIsoDateBr(item.dataPrevista),
          naturezaLabel,
          item.fornecedor,
          buildDescriptionCell(item),
          item.criterioLabel,
          item.valorEstimado,
        ],
        [5]
      );
    });
  } else {
    pushRow(['-', '-', 'Nenhuma despesa prevista adicional até o fim do mês.', '', '', 0], [5]);
  }
  pushRow(['', '', '', '', 'Subtotal Previstas (Estimativa)', totals.totalPrevistas], [5]);
  pushRow([]);

  // Nota / Aviso de Estimativa no rodapé da planilha
  const disclaimerRowIdx = rows.length;
  pushRow(['NOTA SOBRE ESTIMATIVAS:']);
  pushRow([disclaimerText]);

  const ws = XLSX.utils.aoa_to_sheet(rows);

  // Formatação monetária BRL nas células numéricas
  currencyCellCoords.forEach(({ r, c }) => {
    const addr = XLSX.utils.encode_cell({ r, c });
    if (ws[addr] && typeof ws[addr].v === 'number') {
      ws[addr].z = '"R$ "#,##0.00';
    }
  });

  // Mesclar o texto de aviso da última linha ao longo das 6 colunas para leitura limpa
  ws['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: 5 } },
    { s: { r: disclaimerRowIdx, c: 0 }, e: { r: disclaimerRowIdx, c: 5 } },
    { s: { r: disclaimerRowIdx + 1, c: 0 }, e: { r: disclaimerRowIdx + 1, c: 5 } },
  ];

  ws['!cols'] = [
    { wch: 16 },
    { wch: 15 },
    { wch: 36 },
    { wch: 44 },
    { wch: 26 },
    { wch: 20 },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Despesas Mês Atual');

  const filename = `despesas_mes_atual_${sanitizeFileSlug(report.condominioNome)}_${report.competencia}.xlsx`;
  XLSX.writeFile(wb, filename);
  return filename;
}
