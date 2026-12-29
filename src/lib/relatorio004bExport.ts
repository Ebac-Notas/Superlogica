import jsPDF from 'jspdf';
import * as XLSX from 'xlsx';
import {
  RelatorioFundoReservaItem,
  RelatorioArrecadacoesCompletasResultado,
  GrupoSaldoRelatorio,
  RelatorioTaxaExtraTesteCondominio,
  TaxaExtraTipoResumo,
  FundoReservaCondominioResultado,
  SaldosAtuaisResultado,
  DemonstrativoAcumuladoResultado,
  DemonstrativoAcumuladoLinha,
} from '../types';
import { isTestCondominio888 } from './stringUtils';

export interface TaxaExtraTipoGroup {
  key: string;
  label: string;
  items: TaxaExtraTipoResumo[];
  totalValor: number;
  totalQuantidade: number;
  hasMultipleMonths: boolean;
}

export function canonicalTaxaTipoKey(label: string): string {
  return String(label || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[-–—:/.,]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function groupTaxaExtraTipos(tipos: TaxaExtraTipoResumo[]): TaxaExtraTipoGroup[] {
  const active = (tipos || []).filter((t) => Math.abs(t.valor) >= 0.004);
  const groupMap = new Map<string, TaxaExtraTipoGroup>();
  const order: string[] = [];

  for (const t of active) {
    const key = `${t.conta || ''}::${canonicalTaxaTipoKey(t.tipo)}`;
    let g = groupMap.get(key);
    if (!g) {
      g = {
        key,
        label: t.tipo,
        items: [],
        totalValor: 0,
        totalQuantidade: 0,
        hasMultipleMonths: false,
      };
      groupMap.set(key, g);
      order.push(key);
    }
    g.items.push(t);
    g.totalValor = Number((g.totalValor + t.valor).toFixed(2));
    g.totalQuantidade += t.quantidade;
  }

  return order.map((k) => {
    const g = groupMap.get(k)!;
    const distinctMonths = new Set(g.items.map((it) => it.mesVencimento || '').filter(Boolean));
    g.hasMultipleMonths = g.items.length > 1 && distinctMonths.size !== 1;
    return g;
  });
}

export interface ExportRelatorio015AOptions {
  periodoFormatado: string; // Ex: "16/11/2026 a 15/12/2026"
  grupoSaldo: GrupoSaldoRelatorio;
  grupoSaldoNome: string;
}

export interface ExportTaxaExtraOptions {
  periodoFormatado: string; // Ex: "16/11/2026 a 15/12/2026"
}

function formatBRL(val: number): string {
  return (Number.isFinite(val) ? val : 0).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
}

function sanitizeFilePeriodo(periodoFormatado: string): string {
  return periodoFormatado
    .replace(/\//g, '-')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_|_$/g, '');
}

/**
 * Filtra apenas os condomínios que tiveram arrecadação de Taxa Extra no período (> 0),
 * ocultando o condomínio teste (888), e ordena por nome/código do condomínio.
 */
export function filterCondominiosComTaxaExtra(
  items: RelatorioFundoReservaItem[]
): Array<{ idCondominio: string; nome: string; valor: number }> {
  return (items || [])
    .filter((item) => !isTestCondominio888(null, item.condominioNome))
    .map((item) => ({
      idCondominio: item.idCondominio,
      nome: item.condominioNome,
      valor: Number(((item.totalReceitas ?? item.valorTotalArrecadado ?? 0)).toFixed(2)),
    }))
    .filter((it) => it.valor > 0.004)
    .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR', { numeric: true }));
}

/**
 * Gera o PDF de Arrecadações de Taxa Extra em 1 folha A4,
 * dividindo automaticamente em colunas (1, 2, 3 ou 4) conforme a quantidade de condomínios.
 */
export function exportTaxaExtraPdf(
  items: RelatorioFundoReservaItem[],
  options: ExportTaxaExtraOptions
): string {
  const { periodoFormatado } = options;
  const ativos = filterCondominiosComTaxaExtra(items);
  const totalGeral = ativos.reduce((acc, it) => acc + it.valor, 0);
  const count = ativos.length;

  // Definir orientação e quantidade de colunas para caber em 1 única folha A4 com boa leitura
  let orientation: 'portrait' | 'landscape' = 'portrait';
  let numCols = 1;
  let fontSize = 8.5;
  let rowH = 5.6;

  if (count <= 40) {
    orientation = 'portrait';
    numCols = 1;
    fontSize = 8.5;
    rowH = Math.min(6.0, Math.max(5.2, 236 / Math.max(count, 1)));
  } else if (count <= 92) {
    orientation = 'portrait';
    numCols = 2;
    const rowsPerCol = Math.ceil(count / numCols);
    fontSize = 7.6;
    rowH = Math.min(5.2, 236 / rowsPerCol);
  } else if (count <= 144) {
    orientation = 'landscape';
    numCols = 3;
    const rowsPerCol = Math.ceil(count / numCols);
    fontSize = 7.0;
    rowH = Math.min(4.2, 158 / rowsPerCol);
  } else {
    orientation = 'landscape';
    numCols = 4;
    const rowsPerCol = Math.ceil(count / numCols);
    fontSize = 6.2;
    rowH = Math.min(3.5, 158 / rowsPerCol);
  }

  const doc = new jsPDF({ orientation, unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 10;
  const contentWidth = pageWidth - marginX * 2;
  const colGap = numCols > 1 ? 4 : 0;
  const colWidth = (contentWidth - colGap * (numCols - 1)) / numCols;
  const valueColW = numCols >= 3 ? 21 : 25;
  const nameColW = colWidth - valueColW;

  const titulo = `Arrecadações de Taxa Extra de ${periodoFormatado}`;
  const emitidoEm = new Date().toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  // Cabeçalho limpo
  doc.setFillColor(15, 23, 42); // slate-900
  doc.rect(0, 0, pageWidth, 18, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text(titulo, marginX, 8.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(203, 213, 225); // slate-300
  doc.text(
    `${count} ${count === 1 ? 'condomínio com arrecadação' : 'condomínios com arrecadação'}  •  Total Geral: ${formatBRL(totalGeral)}`,
    marginX,
    14.2
  );
  doc.setFontSize(7.2);
  doc.setTextColor(148, 163, 184);
  doc.text(`Emitido em ${emitidoEm}`, pageWidth - marginX, 14.2, { align: 'right' });

  const tableTopY = 22;
  const headerH = 6.2;

  const truncateText = (text: string, maxW: number): string => {
    if (doc.getTextWidth(text) <= maxW) return text;
    const ellipsis = '…';
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (doc.getTextWidth(text.slice(0, mid) + ellipsis) <= maxW) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    return text.slice(0, lo).trimEnd() + ellipsis;
  };

  if (count === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(100, 116, 139);
    doc.text(
      'Nenhum condomínio teve arrecadação de Taxa Extra no período informado.',
      marginX,
      tableTopY + 10
    );
  } else {
    const rowsPerCol = Math.ceil(count / numCols);
    const actualCols = Math.min(numCols, Math.ceil(count / rowsPerCol));

    for (let colIdx = 0; colIdx < actualCols; colIdx++) {
      const sliceStart = colIdx * rowsPerCol;
      const colItems = ativos.slice(sliceStart, sliceStart + rowsPerCol);
      if (colItems.length === 0) continue;

      const x = marginX + colIdx * (colWidth + colGap);

      // Cabeçalho da coluna
      doc.setFillColor(241, 245, 249); // slate-100
      doc.setDrawColor(203, 213, 225); // slate-300
      doc.setLineWidth(0.2);
      doc.rect(x, tableTopY, colWidth, headerH, 'FD');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(Math.min(fontSize, 7.6));
      doc.setTextColor(51, 65, 85); // slate-700
      doc.text('Condomínio', x + 2, tableTopY + 4.2);
      doc.text('Valor Arrecadado', x + colWidth - 2, tableTopY + 4.2, { align: 'right' });

      // Linhas
      colItems.forEach((item, rIdx) => {
        const y = tableTopY + headerH + rIdx * rowH;

        if (rIdx % 2 === 1) {
          doc.setFillColor(248, 250, 252); // slate-50
          doc.rect(x, y, colWidth, rowH, 'F');
        }

        // Borda inferior discreta
        doc.setDrawColor(226, 232, 240); // slate-200
        doc.setLineWidth(0.15);
        doc.line(x, y + rowH, x + colWidth, y + rowH);

        const textBaselineY = y + rowH * 0.68;

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(fontSize);
        doc.setTextColor(30, 41, 59); // slate-800
        const nomeTrunc = truncateText(item.nome, nameColW - 3.5);
        doc.text(nomeTrunc, x + 2, textBaselineY);

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(fontSize);
        doc.setTextColor(6, 95, 70); // emerald-800
        doc.text(formatBRL(item.valor), x + colWidth - 2, textBaselineY, { align: 'right' });
      });

      // Contorno externo limpo do bloco da coluna
      const blockH = headerH + colItems.length * rowH;
      doc.setDrawColor(203, 213, 225);
      doc.setLineWidth(0.22);
      doc.rect(x, tableTopY, colWidth, blockH, 'S');
    }

    // Faixa de Total Geral no rodapé da mesma folha
    const tableBottomY = tableTopY + headerH + rowsPerCol * rowH;
    const footerY = Math.min(pageHeight - 13, tableBottomY + 4);

    doc.setFillColor(236, 253, 245); // emerald-50
    doc.setDrawColor(167, 243, 208); // emerald-200
    doc.setLineWidth(0.25);
    doc.roundedRect(marginX, footerY, contentWidth, 8.5, 1.2, 1.2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(6, 95, 70);
    doc.text('Total Geral', marginX + 3, footerY + 5.5);
    doc.setFontSize(9.2);
    doc.text(formatBRL(totalGeral), pageWidth - marginX - 3, footerY + 5.5, { align: 'right' });
  }

  const filename = `arrecadacoes_taxa_extra_${sanitizeFilePeriodo(periodoFormatado)}.pdf`;
  doc.save(filename);
  return filename;
}

/**
 * Gera o Excel (.xlsx) de Arrecadações de Taxa Extra com layout multi-coluna
 * configurado para caber em 1 página, contendo apenas condomínios com arrecadação > 0.
 */
export function exportTaxaExtraExcel(
  items: RelatorioFundoReservaItem[],
  options: ExportTaxaExtraOptions
): string {
  const { periodoFormatado } = options;
  const ativos = filterCondominiosComTaxaExtra(items);
  const totalGeral = ativos.reduce((acc, it) => acc + it.valor, 0);
  const count = ativos.length;

  const numCols = count > 92 ? 3 : count > 40 ? 2 : 1;
  const rowsPerCol = Math.max(1, Math.ceil(count / numCols));
  const totalSheetCols = numCols * 2 + (numCols - 1); // cada bloco: [Condomínio, Valor], separados por 1 coluna vazia

  const sheetRows: Array<Array<string | number>> = [];
  const currencyCells: Array<{ r: number; c: number }> = [];

  // Cabeçalho
  const titleRow = new Array(totalSheetCols).fill('');
  titleRow[0] = `Arrecadações de Taxa Extra de ${periodoFormatado}`;
  sheetRows.push(titleRow);

  const subRow = new Array(totalSheetCols).fill('');
  subRow[0] = `${count} ${count === 1 ? 'condomínio com arrecadação' : 'condomínios com arrecadação'}`;
  subRow[totalSheetCols - 2] = 'TOTAL GERAL:';
  subRow[totalSheetCols - 1] = Number(totalGeral.toFixed(2));
  currencyCells.push({ r: 1, c: totalSheetCols - 1 });
  sheetRows.push(subRow);
  sheetRows.push([]);

  // Cabeçalho das colunas
  const headerRow: string[] = [];
  for (let c = 0; c < numCols; c++) {
    if (c > 0) headerRow.push('');
    headerRow.push('Condomínio', 'Valor Arrecadado (R$)');
  }
  sheetRows.push(headerRow);

  // Corpo dividido em colunas (preenchimento top-to-bottom por coluna)
  for (let r = 0; r < rowsPerCol; r++) {
    const rowArr: Array<string | number> = [];
    const excelRowIdx = sheetRows.length;
    for (let c = 0; c < numCols; c++) {
      if (c > 0) rowArr.push('');
      const idx = c * rowsPerCol + r;
      const it = ativos[idx];
      if (it) {
        rowArr.push(it.nome, it.valor);
        currencyCells.push({ r: excelRowIdx, c: c * 3 + 1 });
      } else {
        rowArr.push('', '');
      }
    }
    sheetRows.push(rowArr);
  }

  const ws = XLSX.utils.aoa_to_sheet(sheetRows);

  currencyCells.forEach(({ r, c }) => {
    const addr = XLSX.utils.encode_cell({ r, c });
    if (ws[addr] && typeof ws[addr].v === 'number') {
      ws[addr].z = '"R$ "#,##0.00';
    }
  });

  ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: totalSheetCols - 1 } }];

  const colsConfig: Array<{ wch: number }> = [];
  for (let c = 0; c < numCols; c++) {
    if (c > 0) colsConfig.push({ wch: 3 });
    colsConfig.push({ wch: numCols >= 3 ? 34 : 40 }, { wch: 18 });
  }
  ws['!cols'] = colsConfig;
  (ws as any)['!pageSetup'] = {
    paperSize: 9, // A4
    orientation: numCols >= 3 ? 'landscape' : 'portrait',
    fitToWidth: 1,
    fitToHeight: 1,
  };

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Taxa Extra');

  const filename = `arrecadacoes_taxa_extra_${sanitizeFilePeriodo(periodoFormatado)}.xlsx`;
  XLSX.writeFile(wb, filename);
  return filename;
}

/**
 * Gera e baixa a planilha Excel (.xlsx) do Relatório Arrecadações Completas (015A - Receitas e Despesas)
 * por condomínio no período selecionado e grupo de saldo escolhido.
 */
export function exportRelatorio015AExcel(
  items: RelatorioFundoReservaItem[],
  options: ExportRelatorio015AOptions
): string {
  const { periodoFormatado, grupoSaldoNome } = options;

  const rows = (items || []).map((item) => {
    const receitas = item.totalReceitas ?? item.valorTotalArrecadado ?? 0;
    const despesas = item.totalDespesas ?? 0;
    const saldo = item.saldoPeriodo ?? (receitas - despesas);

    return {
      'Condomínio': item.condominioNome,
      'Código': item.idCondominio,
      'CNPJ': item.cnpj || '-',
      'Período': item.periodoLabel || item.mesSelecionado || periodoFormatado,
      'Grupo de Saldo': item.grupoSaldoNome || grupoSaldoNome,
      'Receitas (R$)': Number(receitas.toFixed(2)),
      'Despesas (R$)': Number(despesas.toFixed(2)),
      'Saldo do Período (R$)': Number(saldo.toFixed(2)),
    };
  });

  const totalReceitasGeral = (items || []).reduce(
    (acc, curr) => acc + (curr.totalReceitas ?? curr.valorTotalArrecadado ?? 0),
    0
  );
  const totalDespesasGeral = (items || []).reduce(
    (acc, curr) => acc + (curr.totalDespesas ?? 0),
    0
  );
  const totalSaldoGeral = totalReceitasGeral - totalDespesasGeral;

  rows.push({
    'Condomínio': 'TOTAL GERAL',
    'Código': '',
    'CNPJ': '',
    'Período': periodoFormatado,
    'Grupo de Saldo': grupoSaldoNome,
    'Receitas (R$)': Number(totalReceitasGeral.toFixed(2)),
    'Despesas (R$)': Number(totalDespesasGeral.toFixed(2)),
    'Saldo do Período (R$)': Number(totalSaldoGeral.toFixed(2)),
  });

  const worksheet = XLSX.utils.json_to_sheet(rows);

  worksheet['!cols'] = [
    { wch: 42 },
    { wch: 10 },
    { wch: 20 },
    { wch: 26 },
    { wch: 24 },
    { wch: 18 },
    { wch: 18 },
    { wch: 22 },
  ];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Arrecadações Completas');

  const safeGrupo = grupoSaldoNome
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
  const filename = `arrecadacoes_completas_${safeGrupo}_${sanitizeFilePeriodo(periodoFormatado)}.xlsx`;

  XLSX.writeFile(workbook, filename);
  return filename;
}

export const exportRelatorio004BExcel = exportRelatorio015AExcel;

/**
 * Gera e baixa a planilha Excel (.xlsx) do Relatório Arrecadações Completas para 1 condomínio,
 * apresentando a arrecadação, despesas e saldo de cada saldo contábil selecionado separadamente no mesmo relatório.
 */
export function exportRelatorio015ACompletoPorSaldosExcel(
  resultado: RelatorioArrecadacoesCompletasResultado
): string {
  const {
    condominioNome,
    idCondominio,
    cnpj,
    periodoLabel,
    tipoBuscaLabel,
    secoesPorSaldo,
    totalReceitasGeral,
    totalDespesasGeral,
    totalSaldoGeral,
  } = resultado;

  const round2 = (n: number) => Number((Number.isFinite(n) ? n : 0).toFixed(2));
  const sheetRows: Array<Array<string | number>> = [];
  const currencyCells: Array<{ r: number; c: number }> = [];

  // Cabeçalho do relatório
  sheetRows.push([`Relatório de Arrecadações Completas — ${condominioNome}`]);
  sheetRows.push([
    `Código: ${idCondominio}`,
    `CNPJ: ${cnpj || '-'}`,
    `Período: ${periodoLabel}`,
    `Critério: ${tipoBuscaLabel}`,
    `Saldos: ${secoesPorSaldo.map((s) => s.grupoSaldoNome).join(', ')}`,
  ]);
  sheetRows.push([]);

  // Resumo por Saldo Contábil
  sheetRows.push(['RESUMO POR SALDO CONTÁBIL']);
  sheetRows.push(['Saldo Contábil', 'Lançamentos', 'Receitas (R$)', 'Despesas (R$)', 'Saldo do Período (R$)']);

  let totalLancGeral = 0;
  for (const secao of secoesPorSaldo) {
    const rec = round2(secao.totalReceitas ?? secao.valorTotalArrecadado ?? 0);
    const desp = round2(secao.totalDespesas ?? 0);
    const saldo = round2(secao.saldoPeriodo ?? rec - desp);
    const qtd = (secao.itensDetalhados || []).length;
    totalLancGeral += qtd;
    const rowIdx = sheetRows.length;
    sheetRows.push([secao.grupoSaldoNome, qtd, rec, desp, saldo]);
    currencyCells.push({ r: rowIdx, c: 2 }, { r: rowIdx, c: 3 }, { r: rowIdx, c: 4 });
  }

  if (secoesPorSaldo.length > 1) {
    const totalRowIdx = sheetRows.length;
    sheetRows.push([
      'TOTAL CONSOLIDADO',
      totalLancGeral,
      round2(totalReceitasGeral),
      round2(totalDespesasGeral),
      round2(totalSaldoGeral),
    ]);
    currencyCells.push(
      { r: totalRowIdx, c: 2 },
      { r: totalRowIdx, c: 3 },
      { r: totalRowIdx, c: 4 }
    );
  }

  // Demonstrativo por Conta separado para cada saldo contábil
  for (const secao of secoesPorSaldo) {
    sheetRows.push([]);
    sheetRows.push([`DEMONSTRATIVO POR CONTA — ${secao.grupoSaldoNome.toUpperCase()}`]);
    sheetRows.push(['Conta', 'Descrição', 'Lançamentos', 'Receitas (R$)', 'Despesas (R$)', 'Saldo (R$)']);

    const contas = secao.contasEncontradas || [];
    if (contas.length === 0) {
      sheetRows.push(['-', `Nenhuma movimentação liquidada encontrada para ${secao.grupoSaldoNome} neste período.`, 0, 0, 0, 0]);
      const emptyIdx = sheetRows.length - 1;
      currencyCells.push({ r: emptyIdx, c: 3 }, { r: emptyIdx, c: 4 }, { r: emptyIdx, c: 5 });
    } else {
      for (const c of contas) {
        const rIdx = sheetRows.length;
        sheetRows.push([
          c.conta,
          c.descricao,
          c.quantidade,
          round2(c.receitas),
          round2(c.despesas),
          round2(c.saldo),
        ]);
        currencyCells.push({ r: rIdx, c: 3 }, { r: rIdx, c: 4 }, { r: rIdx, c: 5 });
      }
      const subIdx = sheetRows.length;
      const rec = round2(secao.totalReceitas ?? secao.valorTotalArrecadado ?? 0);
      const desp = round2(secao.totalDespesas ?? 0);
      const saldo = round2(secao.saldoPeriodo ?? rec - desp);
      const totalQtd = contas.reduce((acc, c) => acc + c.quantidade, 0);
      sheetRows.push([`SUBTOTAL — ${secao.grupoSaldoNome}`, '', totalQtd, rec, desp, saldo]);
      currencyCells.push({ r: subIdx, c: 3 }, { r: subIdx, c: 4 }, { r: subIdx, c: 5 });
    }
  }

  const wsResumo = XLSX.utils.aoa_to_sheet(sheetRows);
  currencyCells.forEach(({ r, c }) => {
    const addr = XLSX.utils.encode_cell({ r, c });
    if (wsResumo[addr] && typeof wsResumo[addr].v === 'number') {
      wsResumo[addr].z = '"R$ "#,##0.00';
    }
  });
  wsResumo['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 5 } }];
  wsResumo['!cols'] = [
    { wch: 28 },
    { wch: 44 },
    { wch: 22 },
    { wch: 24 },
    { wch: 24 },
    { wch: 18 },
  ];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, wsResumo, 'Arrecadações por Saldo');

  // Aba 2: Lançamentos Detalhados separados por saldo
  const detailRows: Array<Array<string | number>> = [
    ['Saldo Contábil', 'Tipo', 'Unidade / Favorecido', 'Documento', 'Referência', 'Liquidação', 'Conta / Descrição', 'Valor (R$)'],
  ];
  const detailCurrencyCells: Array<{ r: number; c: number }> = [];

  for (const secao of secoesPorSaldo) {
    for (const item of secao.itensDetalhados || []) {
      const rIdx = detailRows.length;
      detailRows.push([
        secao.grupoSaldoNome,
        item.tipoOrigem || '-',
        item.unidade || '-',
        item.documento || '-',
        item.dataReferencia || '-',
        item.dataLiquidacao || '-',
        item.descricao || '-',
        round2(Number(item.valor || 0)),
      ]);
      detailCurrencyCells.push({ r: rIdx, c: 7 });
    }
  }

  if (detailRows.length > 1) {
    const wsDetalhes = XLSX.utils.aoa_to_sheet(detailRows);
    detailCurrencyCells.forEach(({ r, c }) => {
      const addr = XLSX.utils.encode_cell({ r, c });
      if (wsDetalhes[addr] && typeof wsDetalhes[addr].v === 'number') {
        wsDetalhes[addr].z = '"R$ "#,##0.00';
      }
    });
    wsDetalhes['!cols'] = [
      { wch: 26 },
      { wch: 12 },
      { wch: 28 },
      { wch: 16 },
      { wch: 12 },
      { wch: 14 },
      { wch: 46 },
      { wch: 18 },
    ];
    XLSX.utils.book_append_sheet(workbook, wsDetalhes, 'Lançamentos Detalhados');
  }

  const safeCond = condominioNome
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 32);
  const filename = `arrecadacoes_completas_${safeCond || idCondominio}_${sanitizeFilePeriodo(periodoLabel)}.xlsx`;

  XLSX.writeFile(workbook, filename);
  return filename;
}

/**
 * Gera o PDF de Arrecadações de Taxa Extra separado por Tipo (semelhante à aba do Excel),
 * sem as colunas Conta e Origem Filtro, agrupando visualmente múltiplos tipos do mesmo condomínio.
 */
export function exportTaxaExtraPorTipoPdf(
  items: RelatorioTaxaExtraTesteCondominio[],
  options: ExportTaxaExtraOptions
): string {
  const { periodoFormatado } = options;
  const baseItems = (items || [])
    .filter((it) => !it.isCondominioTeste888 && !isTestCondominio888(null, it.condominioNome))
    .filter((it) => it.totalTaxaExtra > 0.004)
    .sort((a, b) => a.condominioNome.localeCompare(b.condominioNome, 'pt-BR', { numeric: true }));

  type PdfTipoRow = {
    kind: 'single' | 'multi_item' | 'taxa_subtotal';
    condominio: string;
    isContinuation: boolean;
    isFirstOfTaxa: boolean;
    isLastOfCondo: boolean;
    tipo: string;
    mesVencimento: string;
    monthsCount?: number;
    quantidade: number;
    valor: number;
  };

  const rows: PdfTipoRow[] = [];
  let realLinesCount = 0;

  for (const cond of baseItems) {
    const groups = groupTaxaExtraTipos(cond.tiposTaxaExtra || []);
    const startIdx = rows.length;

    if (groups.length === 0) {
      rows.push({
        kind: 'single',
        condominio: cond.condominioNome,
        isContinuation: false,
        isFirstOfTaxa: true,
        isLastOfCondo: true,
        tipo: 'Taxa Extra',
        mesVencimento: '-',
        quantidade: 0,
        valor: Number(cond.totalTaxaExtra.toFixed(2)),
      });
      realLinesCount++;
    } else {
      let rowInCondo = 0;
      for (const g of groups) {
        if (!g.hasMultipleMonths) {
          for (const t of g.items) {
            rows.push({
              kind: 'single',
              condominio: cond.condominioNome,
              isContinuation: rowInCondo > 0,
              isFirstOfTaxa: true,
              isLastOfCondo: false,
              tipo: t.tipo,
              mesVencimento: t.mesVencimento || '-',
              quantidade: t.quantidade,
              valor: Number(t.valor.toFixed(2)),
            });
            rowInCondo++;
            realLinesCount++;
          }
        } else {
          g.items.forEach((t, idx) => {
            rows.push({
              kind: 'multi_item',
              condominio: cond.condominioNome,
              isContinuation: rowInCondo > 0,
              isFirstOfTaxa: idx === 0,
              isLastOfCondo: false,
              tipo: t.tipo,
              mesVencimento: t.mesVencimento || '-',
              quantidade: t.quantidade,
              valor: Number(t.valor.toFixed(2)),
            });
            rowInCondo++;
            realLinesCount++;
          });
          rows.push({
            kind: 'taxa_subtotal',
            condominio: cond.condominioNome,
            isContinuation: true,
            isFirstOfTaxa: false,
            isLastOfCondo: false,
            tipo: g.label,
            mesVencimento: '',
            monthsCount: g.items.length,
            quantidade: g.totalQuantidade,
            valor: g.totalValor,
          });
          rowInCondo++;
        }
      }
      if (rows.length > startIdx) {
        rows[rows.length - 1].isLastOfCondo = true;
      }
    }
  }

  const totalGeral = rows
    .filter((r) => r.kind !== 'taxa_subtotal')
    .reduce((acc, r) => acc + r.valor, 0);
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 10;
  const contentWidth = pageWidth - marginX * 2;

  const titulo = `Arrecadações de Taxa Extra por Tipo — ${periodoFormatado}`;
  const emitidoEm = new Date().toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  const colCondW = 68;
  const colVencW = 18;
  const colQtdW = 12;
  const colValW = 28;
  const colTipoW = contentWidth - colCondW - colVencW - colQtdW - colValW;

  const xCond = marginX;
  const xTipo = xCond + colCondW;
  const xVenc = xTipo + colTipoW;
  const xQtd = xVenc + colVencW;
  const xVal = xQtd + colQtdW;

  const drawPageHeader = () => {
    doc.setFillColor(15, 23, 42);
    doc.rect(0, 0, pageWidth, 18, 'F');

    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11.5);
    doc.text(titulo, marginX, 8.2);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(203, 213, 225);
    doc.text(
      `${baseItems.length} ${baseItems.length === 1 ? 'condomínio' : 'condomínios'}  •  ${realLinesCount} ${realLinesCount === 1 ? 'linha' : 'linhas'}  •  Total Geral: ${formatBRL(totalGeral)}`,
      marginX,
      14.2
    );
    doc.setFontSize(7.2);
    doc.setTextColor(148, 163, 184);
    doc.text(`Emitido em ${emitidoEm}`, pageWidth - marginX, 14.2, { align: 'right' });

    const headerY = 22;
    const headerH = 6.5;
    doc.setFillColor(241, 245, 249);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.2);
    doc.rect(marginX, headerY, contentWidth, headerH, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.8);
    doc.setTextColor(51, 65, 85);
    doc.text('Condomínio', xCond + 2, headerY + 4.4);
    doc.text('Tipo de Taxa Extra', xTipo + 2, headerY + 4.4);
    doc.text('Venc.', xVenc + colVencW / 2, headerY + 4.4, { align: 'center' });
    doc.text('Lanç.', xQtd + colQtdW / 2, headerY + 4.4, { align: 'center' });
    doc.text('Valor (R$)', xVal + colValW - 2, headerY + 4.4, { align: 'right' });

    return headerY + headerH;
  };

  let curY = drawPageHeader();
  const rowH = 5.8;
  const maxBodyY = pageHeight - 20;

  if (rows.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(100, 116, 139);
    doc.text(
      'Nenhum condomínio teve arrecadação de Taxa Extra no período informado.',
      marginX,
      curY + 10
    );
  } else {
    let condoGroupIdx = -1;
    rows.forEach((row) => {
      if (!row.isContinuation) condoGroupIdx++;

      if (row.kind === 'taxa_subtotal') {
        const subH = 6.4;
        if (curY + subH > maxBodyY) {
          doc.addPage();
          curY = drawPageHeader();
        }

        if (condoGroupIdx % 2 === 1) {
          doc.setFillColor(248, 250, 252);
          doc.rect(marginX, curY, colCondW, subH, 'F');
        }

        // Destaque visual bem separado para o total da taxa (apenas nas colunas da taxa)
        const subBoxW = contentWidth - colCondW;
        doc.setFillColor(236, 253, 245);
        doc.rect(xTipo, curY, subBoxW, subH, 'F');

        // Barra lateral esmeralda para identificar claramente o subtotal da taxa
        doc.setFillColor(16, 185, 129);
        doc.rect(xTipo, curY, 1.2, subH, 'F');

        doc.setDrawColor(167, 243, 208);
        doc.setLineWidth(0.22);
        doc.line(xTipo, curY, marginX + contentWidth, curY);
        doc.line(xTipo, curY + subH, marginX + contentWidth, curY + subH);

        const textY = curY + 4.3;
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.5);
        doc.setTextColor(6, 78, 59);
        doc.text(
          `Total da taxa (${row.monthsCount || 2} meses)`,
          xTipo + 3.2,
          textY
        );

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.5);
        doc.setTextColor(6, 78, 59);
        doc.text(String(row.quantidade || '-'), xQtd + colQtdW / 2, textY, { align: 'center' });

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8);
        doc.setTextColor(6, 95, 70);
        doc.text(formatBRL(row.valor), xVal + colValW - 2, textY, { align: 'right' });

        if (row.isLastOfCondo) {
          doc.setDrawColor(148, 163, 184);
          doc.setLineWidth(0.35);
          doc.line(marginX, curY + subH, marginX + contentWidth, curY + subH);
        }

        curY += subH;
        return;
      }

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.8);
      const tipoTextIndent = row.kind === 'multi_item' ? 3.2 : 2;
      const tipoLines: string[] = doc.splitTextToSize(row.tipo || '-', colTipoW - tipoTextIndent - 2);

      let condLines: string[] = [];
      if (!row.isContinuation) {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.8);
        condLines = doc.splitTextToSize(row.condominio || '-', colCondW - 5);
      }

      const lineCount = Math.max(1, tipoLines.length, condLines.length);
      const dynamicRowH = Math.max(rowH, lineCount * 3.8 + 2.4);

      if (curY + dynamicRowH > maxBodyY) {
        doc.addPage();
        curY = drawPageHeader();
      }

      if (condoGroupIdx % 2 === 1) {
        doc.setFillColor(248, 250, 252);
        doc.rect(marginX, curY, contentWidth, dynamicRowH, 'F');
      }

      // Guia lateral discreta ligando os meses da mesma taxa ao seu subtotal
      if (row.kind === 'multi_item') {
        doc.setFillColor(167, 243, 208);
        doc.rect(xTipo, curY, 0.8, dynamicRowH, 'F');
      }

      if (row.isLastOfCondo) {
        doc.setDrawColor(148, 163, 184);
        doc.setLineWidth(0.35);
        doc.line(marginX, curY + dynamicRowH, marginX + contentWidth, curY + dynamicRowH);
      } else {
        doc.setDrawColor(226, 232, 240);
        doc.setLineWidth(0.15);
        doc.line(xTipo, curY + dynamicRowH, marginX + contentWidth, curY + dynamicRowH);
      }

      const firstLineY = curY + 4.1;

      if (!row.isContinuation) {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.8);
        doc.setTextColor(30, 41, 59);
        condLines.forEach((ln, idx) => {
          doc.text(ln, xCond + 2, firstLineY + idx * 3.8);
        });
      }

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.8);
      if (row.kind === 'multi_item' && !row.isFirstOfTaxa) {
        doc.setTextColor(100, 116, 139);
      } else {
        doc.setTextColor(51, 65, 85);
      }
      tipoLines.forEach((ln, idx) => {
        doc.text(ln, xTipo + tipoTextIndent, firstLineY + idx * 3.8);
      });

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.6);
      doc.setTextColor(71, 85, 105);
      doc.text(row.mesVencimento || '-', xVenc + colVencW / 2, firstLineY, { align: 'center' });

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.6);
      doc.setTextColor(100, 116, 139);
      doc.text(String(row.quantidade || '-'), xQtd + colQtdW / 2, firstLineY, { align: 'center' });

      if (row.kind === 'multi_item') {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.7);
        doc.setTextColor(71, 85, 105);
      } else {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.8);
        doc.setTextColor(6, 95, 70);
      }
      doc.text(formatBRL(row.valor), xVal + colValW - 2, firstLineY, { align: 'right' });

      curY += dynamicRowH;
    });

    if (curY + 12 > pageHeight - 10) {
      doc.addPage();
      curY = drawPageHeader();
    }

    const footerY = curY + 3.5;
    doc.setFillColor(236, 253, 245);
    doc.setDrawColor(167, 243, 208);
    doc.setLineWidth(0.25);
    doc.roundedRect(marginX, footerY, contentWidth, 8.5, 1.2, 1.2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(6, 95, 70);
    doc.text('Total Geral', marginX + 3, footerY + 5.5);
    doc.setFontSize(9.2);
    doc.text(formatBRL(totalGeral), pageWidth - marginX - 3, footerY + 5.5, { align: 'right' });
  }

  // Numeração de páginas discreta
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(148, 163, 184);
    doc.text(`Página ${p} de ${totalPages}`, pageWidth - marginX, pageHeight - 5, { align: 'right' });
  }

  const filename = `arrecadacoes_taxa_extra_por_tipo_${sanitizeFilePeriodo(periodoFormatado)}.pdf`;
  doc.save(filename);
  return filename;
}

/**
 * Gera Excel (.xlsx) completo de Taxa Extra com 3 abas (sem as colunas Conta e Origem Filtro):
 * 1) Taxa Extra (1 Folha multi-coluna)
 * 2) Taxa Extra por Tipo (separando múltiplos tipos por condomínio)
 * 3) Salão, Aluguéis e Outras
 */
export function exportTaxaExtraTesteExcel(
  items: RelatorioTaxaExtraTesteCondominio[],
  options: ExportTaxaExtraOptions & { ocultarCondominioTeste?: boolean }
): string {
  const { periodoFormatado, ocultarCondominioTeste = true } = options;
  const baseItems = (items || []).filter((it) =>
    ocultarCondominioTeste ? !it.isCondominioTeste888 && !isTestCondominio888(null, it.condominioNome) : true
  );

  // Aba 1: Taxa Extra Consolidado (1 Folha)
  const ativos = baseItems
    .filter((it) => it.totalTaxaExtra > 0.004)
    .map((it) => ({
      idCondominio: it.idCondominio,
      nome: it.condominioNome,
      valor: Number(it.totalTaxaExtra.toFixed(2)),
    }))
    .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR', { numeric: true }));

  const totalGeral = ativos.reduce((acc, it) => acc + it.valor, 0);
  const count = ativos.length;
  const numCols = count > 92 ? 3 : count > 40 ? 2 : 1;
  const rowsPerCol = Math.max(1, Math.ceil(count / numCols));
  const totalSheetCols = numCols * 2 + (numCols - 1);

  const sheetRows: Array<Array<string | number>> = [];
  const currencyCells: Array<{ r: number; c: number }> = [];

  const titleRow = new Array(totalSheetCols).fill('');
  titleRow[0] = `Arrecadações de Taxa Extra de ${periodoFormatado}`;
  sheetRows.push(titleRow);

  const subRow = new Array(totalSheetCols).fill('');
  subRow[0] = `${count} ${count === 1 ? 'condomínio com arrecadação' : 'condomínios com arrecadação'}`;
  subRow[totalSheetCols - 2] = 'TOTAL GERAL:';
  subRow[totalSheetCols - 1] = Number(totalGeral.toFixed(2));
  currencyCells.push({ r: 1, c: totalSheetCols - 1 });
  sheetRows.push(subRow);
  sheetRows.push([]);

  const headerRow: string[] = [];
  for (let c = 0; c < numCols; c++) {
    if (c > 0) headerRow.push('');
    headerRow.push('Condomínio', 'Valor Arrecadado (R$)');
  }
  sheetRows.push(headerRow);

  for (let r = 0; r < rowsPerCol; r++) {
    const rowArr: Array<string | number> = [];
    const excelRowIdx = sheetRows.length;
    for (let c = 0; c < numCols; c++) {
      if (c > 0) rowArr.push('');
      const idx = c * rowsPerCol + r;
      const it = ativos[idx];
      if (it) {
        rowArr.push(it.nome, it.valor);
        currencyCells.push({ r: excelRowIdx, c: c * 3 + 1 });
      } else {
        rowArr.push('', '');
      }
    }
    sheetRows.push(rowArr);
  }

  const ws1 = XLSX.utils.aoa_to_sheet(sheetRows);
  currencyCells.forEach(({ r, c }) => {
    const addr = XLSX.utils.encode_cell({ r, c });
    if (ws1[addr] && typeof ws1[addr].v === 'number') {
      ws1[addr].z = '"R$ "#,##0.00';
    }
  });
  ws1['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: totalSheetCols - 1 } }];
  const colsConfig: Array<{ wch: number }> = [];
  for (let c = 0; c < numCols; c++) {
    if (c > 0) colsConfig.push({ wch: 3 });
    colsConfig.push({ wch: numCols >= 3 ? 34 : 40 }, { wch: 18 });
  }
  ws1['!cols'] = colsConfig;
  (ws1 as any)['!pageSetup'] = {
    paperSize: 9,
    orientation: numCols >= 3 ? 'landscape' : 'portrait',
    fitToWidth: 1,
    fitToHeight: 1,
  };

  // Aba 2: Taxa Extra por Tipo (com subtotal automático quando a mesma taxa tiver mais de um mês)
  const tiposRows: Array<Record<string, string | number>> = [];
  for (const cond of baseItems) {
    const groups = groupTaxaExtraTipos(cond.tiposTaxaExtra || []);
    if (groups.length === 0) continue;
    for (const g of groups) {
      for (const t of g.items) {
        tiposRows.push({
          'Condomínio': cond.condominioNome,
          'Tipo de Taxa Extra': t.tipo,
          'Vencimento': t.mesVencimento || '-',
          'Grupo de Saldo': t.grupoSaldoNome || (t.idGrupoSaldo ? `Grupo ${t.idGrupoSaldo}` : '-'),
          'Qtd. Lançamentos': t.quantidade,
          'Valor (R$)': Number(t.valor.toFixed(2)),
        });
      }
      if (g.hasMultipleMonths) {
        tiposRows.push({
          'Condomínio': '',
          'Tipo de Taxa Extra': `TOTAL DA TAXA — ${g.label} (${g.items.length} meses)`,
          'Vencimento': 'TOTAL TAXA',
          'Grupo de Saldo': '',
          'Qtd. Lançamentos': g.totalQuantidade,
          'Valor (R$)': g.totalValor,
        });
      }
    }
  }
  const ws2 = XLSX.utils.json_to_sheet(
    tiposRows.length > 0
      ? tiposRows
      : [{ 'Condomínio': 'Nenhum registro encontrado', 'Valor (R$)': 0 }]
  );
  ws2['!cols'] = [
    { wch: 42 },
    { wch: 46 },
    { wch: 13 },
    { wch: 18 },
    { wch: 16 },
    { wch: 16 },
  ];

  // Aba 3: Salão, Aluguéis e Outras (sem Conta)
  const especiaisRows: Array<Record<string, string | number>> = [];
  for (const cond of baseItems) {
    if (!cond.outrasReceitasEspeciais || cond.outrasReceitasEspeciais.length === 0) continue;
    for (const esp of cond.outrasReceitasEspeciais) {
      if (Math.abs(esp.valor) < 0.004) continue;
      especiaisRows.push({
        'Condomínio': cond.condominioNome,
        'Categoria': esp.categoriaLabel,
        'Descrição / Tipo': esp.tipo,
        'Grupo de Saldo': esp.grupoSaldoNome || (esp.idGrupoSaldo ? `Grupo ${esp.idGrupoSaldo}` : '-'),
        'Qtd. Lançamentos': esp.quantidade,
        'Valor (R$)': Number(esp.valor.toFixed(2)),
      });
    }
  }
  const ws3 = XLSX.utils.json_to_sheet(
    especiaisRows.length > 0
      ? especiaisRows
      : [{ 'Condomínio': 'Nenhum registro encontrado', 'Valor (R$)': 0 }]
  );
  ws3['!cols'] = [
    { wch: 42 },
    { wch: 22 },
    { wch: 42 },
    { wch: 18 },
    { wch: 16 },
    { wch: 16 },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws1, 'Taxa Extra');
  XLSX.utils.book_append_sheet(wb, ws2, 'Taxa Extra por Tipo');
  XLSX.utils.book_append_sheet(wb, ws3, 'Salao e Alugueis');

  // Aba 4 (somente quando houver alertas de divergência Grupo 2 × Conta/Descrição)
  const alertasRows: Array<Record<string, string | number>> = [];
  for (const cond of baseItems) {
    if (!cond.alertasDivergencia || cond.alertasDivergencia.length === 0) continue;
    for (const al of cond.alertasDivergencia) {
      alertasRows.push({
        'Condomínio': cond.condominioNome,
        'Tipo de Alerta':
          al.tipoAlerta === 'fora_grupo_extraordinario'
            ? 'Fora do Grupo Extraordinário'
            : 'Não Extraordinário no Grupo 2',
        'Unidade': al.unidade || '-',
        'Conta': al.conta || '-',
        'Descrição': al.descricao || '-',
        'Vencimento': al.vencimento || '-',
        'Liquidação': al.dataLiquidacao || '-',
        'Grupo Atual': al.grupoSaldoAtualNome,
        'Grupo Esperado': al.grupoSaldoEsperadoNome,
        'Qtd.': al.quantidade,
        'Valor (R$)': Number(al.valor.toFixed(2)),
        'Motivo': al.motivoDetalhado,
      });
    }
  }
  if (alertasRows.length > 0) {
    const ws4 = XLSX.utils.json_to_sheet(alertasRows);
    ws4['!cols'] = [
      { wch: 40 },
      { wch: 28 },
      { wch: 14 },
      { wch: 10 },
      { wch: 36 },
      { wch: 12 },
      { wch: 12 },
      { wch: 16 },
      { wch: 16 },
      { wch: 8 },
      { wch: 14 },
      { wch: 48 },
    ];
    XLSX.utils.book_append_sheet(wb, ws4, 'Alertas');
  }

  const filename = `arrecadacoes_taxa_extra_${sanitizeFilePeriodo(periodoFormatado)}.xlsx`;
  XLSX.writeFile(wb, filename);
  return filename;
}

// ============================================================================
// FUNDO DE RESERVA (PRODUÇÃO — GRUPO DE SALDO 3) — PDF (1 FOLHA) E EXCEL
// ============================================================================

export function filterCondominiosComFundoReserva(
  items: FundoReservaCondominioResultado[]
): Array<{ idCondominio: string; nome: string; valor: number }> {
  return (items || [])
    .filter((item) => !item.isCondominioTeste888 && !isTestCondominio888(null, item.condominioNome))
    .map((item) => ({
      idCondominio: item.idCondominio,
      nome: item.condominioNome,
      valor: Number((item.totalGrupoSaldo3 || 0).toFixed(2)),
    }))
    .filter((it) => it.valor > 0.004)
    .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR', { numeric: true }));
}

export function exportFundoReservaPdf(
  items: FundoReservaCondominioResultado[],
  options: ExportTaxaExtraOptions
): string {
  const { periodoFormatado } = options;
  const ativos = filterCondominiosComFundoReserva(items);
  const totalGeral = ativos.reduce((acc, it) => acc + it.valor, 0);
  const count = ativos.length;

  let orientation: 'portrait' | 'landscape' = 'portrait';
  let numCols = 1;
  let fontSize = 8.5;
  let rowH = 5.6;

  if (count <= 40) {
    orientation = 'portrait';
    numCols = 1;
    fontSize = 8.5;
    rowH = Math.min(6.0, Math.max(5.2, 236 / Math.max(count, 1)));
  } else if (count <= 92) {
    orientation = 'portrait';
    numCols = 2;
    const rowsPerCol = Math.ceil(count / numCols);
    fontSize = 7.6;
    rowH = Math.min(5.2, 236 / rowsPerCol);
  } else if (count <= 144) {
    orientation = 'landscape';
    numCols = 3;
    const rowsPerCol = Math.ceil(count / numCols);
    fontSize = 7.0;
    rowH = Math.min(4.2, 158 / rowsPerCol);
  } else {
    orientation = 'landscape';
    numCols = 4;
    const rowsPerCol = Math.ceil(count / numCols);
    fontSize = 6.2;
    rowH = Math.min(3.5, 158 / rowsPerCol);
  }

  const doc = new jsPDF({ orientation, unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 10;
  const contentWidth = pageWidth - marginX * 2;
  const colGap = numCols > 1 ? 4 : 0;
  const colWidth = (contentWidth - colGap * (numCols - 1)) / numCols;
  const valueColW = numCols >= 3 ? 21 : 25;
  const nameColW = colWidth - valueColW;

  const titulo = `Arrecadações de Fundo de Reserva de ${periodoFormatado}`;
  const emitidoEm = new Date().toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  doc.setFillColor(15, 23, 42);
  doc.rect(0, 0, pageWidth, 18, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text(titulo, marginX, 8.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(203, 213, 225);
  doc.text(
    `${count} ${count === 1 ? 'condomínio com arrecadação' : 'condomínios com arrecadação'}  •  Total Geral: ${formatBRL(totalGeral)}`,
    marginX,
    14.2
  );
  doc.setFontSize(7.2);
  doc.setTextColor(148, 163, 184);
  doc.text(`Emitido em ${emitidoEm}`, pageWidth - marginX, 14.2, { align: 'right' });

  const tableTopY = 22;
  const headerH = 6.2;

  const truncateText = (text: string, maxW: number): string => {
    if (doc.getTextWidth(text) <= maxW) return text;
    const ellipsis = '…';
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (doc.getTextWidth(text.slice(0, mid) + ellipsis) <= maxW) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    return text.slice(0, lo).trimEnd() + ellipsis;
  };

  if (count === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(100, 116, 139);
    doc.text(
      'Nenhum condomínio teve arrecadação de Fundo de Reserva no período informado.',
      marginX,
      tableTopY + 10
    );
  } else {
    const rowsPerCol = Math.ceil(count / numCols);
    const actualCols = Math.min(numCols, Math.ceil(count / rowsPerCol));

    for (let colIdx = 0; colIdx < actualCols; colIdx++) {
      const sliceStart = colIdx * rowsPerCol;
      const colItems = ativos.slice(sliceStart, sliceStart + rowsPerCol);
      if (colItems.length === 0) continue;

      const x = marginX + colIdx * (colWidth + colGap);

      doc.setFillColor(241, 245, 249);
      doc.setDrawColor(203, 213, 225);
      doc.setLineWidth(0.2);
      doc.rect(x, tableTopY, colWidth, headerH, 'FD');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(Math.min(fontSize, 7.6));
      doc.setTextColor(51, 65, 85);
      doc.text('Condomínio', x + 2, tableTopY + 4.2);
      doc.text('Valor Arrecadado', x + colWidth - 2, tableTopY + 4.2, { align: 'right' });

      colItems.forEach((item, rIdx) => {
        const y = tableTopY + headerH + rIdx * rowH;

        if (rIdx % 2 === 1) {
          doc.setFillColor(248, 250, 252);
          doc.rect(x, y, colWidth, rowH, 'F');
        }

        doc.setDrawColor(226, 232, 240);
        doc.setLineWidth(0.15);
        doc.line(x, y + rowH, x + colWidth, y + rowH);

        const textBaselineY = y + rowH * 0.68;

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(fontSize);
        doc.setTextColor(30, 41, 59);
        const nomeTrunc = truncateText(item.nome, nameColW - 3.5);
        doc.text(nomeTrunc, x + 2, textBaselineY);

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(fontSize);
        doc.setTextColor(6, 95, 70);
        doc.text(formatBRL(item.valor), x + colWidth - 2, textBaselineY, { align: 'right' });
      });

      const blockH = headerH + colItems.length * rowH;
      doc.setDrawColor(203, 213, 225);
      doc.setLineWidth(0.22);
      doc.rect(x, tableTopY, colWidth, blockH, 'S');
    }

    const tableBottomY = tableTopY + headerH + rowsPerCol * rowH;
    const footerY = Math.min(pageHeight - 13, tableBottomY + 4);

    doc.setFillColor(236, 253, 245);
    doc.setDrawColor(167, 243, 208);
    doc.setLineWidth(0.25);
    doc.roundedRect(marginX, footerY, contentWidth, 8.5, 1.2, 1.2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(6, 95, 70);
    doc.text('Total Geral', marginX + 3, footerY + 5.5);
    doc.setFontSize(9.2);
    doc.text(formatBRL(totalGeral), pageWidth - marginX - 3, footerY + 5.5, { align: 'right' });
  }

  const filename = `arrecadacoes_fundo_reserva_${sanitizeFilePeriodo(periodoFormatado)}.pdf`;
  doc.save(filename);
  return filename;
}

export function exportFundoReservaExcel(
  items: FundoReservaCondominioResultado[],
  options: ExportTaxaExtraOptions
): string {
  const { periodoFormatado } = options;
  const baseItems = (items || [])
    .filter((it) => !it.isCondominioTeste888 && !isTestCondominio888(null, it.condominioNome))
    .filter((it) => (it.totalGrupoSaldo3 || 0) > 0.004)
    .sort((a, b) => a.condominioNome.localeCompare(b.condominioNome, 'pt-BR', { numeric: true }));

  const ativos = baseItems.map((it) => ({
    idCondominio: it.idCondominio,
    nome: it.condominioNome,
    valor: Number((it.totalGrupoSaldo3 || 0).toFixed(2)),
  }));

  const totalGeral = ativos.reduce((acc, it) => acc + it.valor, 0);
  const count = ativos.length;
  const numCols = count > 92 ? 3 : count > 40 ? 2 : 1;
  const rowsPerCol = Math.max(1, Math.ceil(count / numCols));
  const totalSheetCols = numCols * 2 + (numCols - 1);

  const sheetRows: Array<Array<string | number>> = [];
  const currencyCells: Array<{ r: number; c: number }> = [];

  const titleRow = new Array(totalSheetCols).fill('');
  titleRow[0] = `Arrecadações de Fundo de Reserva de ${periodoFormatado}`;
  sheetRows.push(titleRow);

  const subRow = new Array(totalSheetCols).fill('');
  subRow[0] = `${count} ${count === 1 ? 'condomínio com arrecadação' : 'condomínios com arrecadação'}`;
  subRow[totalSheetCols - 2] = 'TOTAL GERAL:';
  subRow[totalSheetCols - 1] = Number(totalGeral.toFixed(2));
  currencyCells.push({ r: 1, c: totalSheetCols - 1 });
  sheetRows.push(subRow);
  sheetRows.push([]);

  const headerRow: string[] = [];
  for (let c = 0; c < numCols; c++) {
    if (c > 0) headerRow.push('');
    headerRow.push('Condomínio', 'Valor Arrecadado (R$)');
  }
  sheetRows.push(headerRow);

  for (let r = 0; r < rowsPerCol; r++) {
    const rowArr: Array<string | number> = [];
    const excelRowIdx = sheetRows.length;
    for (let c = 0; c < numCols; c++) {
      if (c > 0) rowArr.push('');
      const idx = c * rowsPerCol + r;
      const it = ativos[idx];
      if (it) {
        rowArr.push(it.nome, it.valor);
        currencyCells.push({ r: excelRowIdx, c: c * 3 + 1 });
      } else {
        rowArr.push('', '');
      }
    }
    sheetRows.push(rowArr);
  }

  const ws1 = XLSX.utils.aoa_to_sheet(sheetRows);
  currencyCells.forEach(({ r, c }) => {
    const addr = XLSX.utils.encode_cell({ r, c });
    if (ws1[addr] && typeof ws1[addr].v === 'number') {
      ws1[addr].z = '"R$ "#,##0.00';
    }
  });
  ws1['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: totalSheetCols - 1 } }];
  const colsConfig: Array<{ wch: number }> = [];
  for (let c = 0; c < numCols; c++) {
    if (c > 0) colsConfig.push({ wch: 3 });
    colsConfig.push({ wch: numCols >= 3 ? 34 : 40 }, { wch: 18 });
  }
  ws1['!cols'] = colsConfig;
  (ws1 as any)['!pageSetup'] = {
    paperSize: 9,
    orientation: numCols >= 3 ? 'landscape' : 'portrait',
    fitToWidth: 1,
    fitToHeight: 1,
  };

  // Aba 2: Detalhamento por Mês de Vencimento
  const detailRows: Array<Record<string, string | number>> = [];
  for (const cond of baseItems) {
    const tipos = (cond.tiposFundoReserva || []).filter((t) => Math.abs(t.valor) >= 0.004);
    if (tipos.length === 0) {
      detailRows.push({
        'Condomínio': cond.condominioNome,
        'Descrição': 'Fundo de Reserva',
        'Vencimento': '-',
        'Qtd. Lançamentos': cond.cobrancasNoPeriodo || 0,
        'Valor (R$)': Number((cond.totalGrupoSaldo3 || 0).toFixed(2)),
      });
    } else {
      for (const t of tipos) {
        detailRows.push({
          'Condomínio': cond.condominioNome,
          'Descrição': t.tipo || 'Fundo de Reserva',
          'Vencimento': t.mesVencimento || '-',
          'Qtd. Lançamentos': t.quantidade,
          'Valor (R$)': Number(t.valor.toFixed(2)),
        });
      }
    }
  }

  const ws2 = XLSX.utils.json_to_sheet(
    detailRows.length > 0
      ? detailRows
      : [{ 'Condomínio': 'Nenhum registro encontrado', 'Valor (R$)': 0 }]
  );
  ws2['!cols'] = [
    { wch: 42 },
    { wch: 36 },
    { wch: 14 },
    { wch: 16 },
    { wch: 16 },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws1, 'Fundo de Reserva');
  XLSX.utils.book_append_sheet(wb, ws2, 'Por Mes de Vencimento');

  const filename = `arrecadacoes_fundo_reserva_${sanitizeFilePeriodo(periodoFormatado)}.xlsx`;
  XLSX.writeFile(wb, filename);
  return filename;
}

// ============================================================================
// SALDOS ATUAIS — RESUMO FINANCEIRO (PADRÃO W016B) — PDF
// ============================================================================

function formatAccountingNumber(val: number, forceParentheses = false): { text: string; isRed: boolean } {
  const safe = Number.isFinite(val) ? val : 0;
  const absFormatted = Math.abs(safe).toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (safe < -0.004) {
    return { text: `(${absFormatted})`, isRed: true };
  }
  if (forceParentheses && Math.abs(safe) >= 0.004) {
    return { text: `(${absFormatted})`, isRed: true };
  }
  return { text: absFormatted, isRed: false };
}

export function exportSaldosAtuaisPdf(resultado: SaldosAtuaisResultado): string {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const marginX = 14;
  const contentWidth = pageWidth - marginX * 2;

  const emitidoEm = new Date().toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  // Timestamp centralizado no topo (igual ao modelo W016B)
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(148, 163, 184);
  doc.text(`Emitido em ${emitidoEm}`, pageWidth / 2, 12, { align: 'center' });

  // Identificação do condomínio
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(51, 65, 85);
  const headerCondLine = resultado.modo === 'previsao_atual'
    ? `Previsão • ${resultado.condominioNome}`
    : `W016B ${resultado.condominioNome}`;
  doc.text(headerCondLine, marginX, 21);

  // Título principal
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(15, 23, 42);
  doc.text(
    resultado.modo === 'previsao_atual' ? 'Resumo Financeiro (Previsão Atual)' : 'Resumo Financeiro',
    marginX,
    29
  );

  // Período
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(51, 65, 85);
  doc.text(`De ${resultado.periodoExibidoLabel}`, marginX, 35);

  let curY = 43;
  if (resultado.modo === 'previsao_atual' && resultado.dataFechamentoLabel) {
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `Último demonstrativo fechado em ${resultado.dataFechamentoLabel} • Movimentações reais consolidadas até ${resultado.periodoExibidoLabel.split(' até ')[1] || resultado.periodoExibidoLabel}`,
      marginX,
      40
    );
    curY = 48;
  }

  const colValW = 28;
  const colNameW = contentWidth - colValW * 4;
  const xName = marginX;
  const xAnt = xName + colNameW;
  const xCred = xAnt + colValW;
  const xDeb = xCred + colValW;
  const xFinal = xDeb + colValW;

  const drawFinancialTable = (params: {
    firstColLabel: string;
    rows: Array<{
      label: string;
      saldoAnterior: number;
      creditos: number;
      debitos: number;
      saldoFinal: number;
    }>;
    totals: {
      saldoAnterior: number;
      creditos: number;
      debitos: number;
      saldoFinal: number;
    };
    footnote: string;
    startY: number;
  }): number => {
    let y = params.startY;
    const rowH = 6.6;

    // Cabeçalho da tabela
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.8);
    doc.setTextColor(100, 116, 139);
    doc.text(params.firstColLabel, xName + 1.5, y);
    doc.text('Saldo ant.', xAnt + colValW - 1.5, y, { align: 'right' });
    doc.text('Créditos*', xCred + colValW - 1.5, y, { align: 'right' });
    doc.text('Débitos*', xDeb + colValW - 1.5, y, { align: 'right' });
    doc.text('Saldo final', xFinal + colValW - 1.5, y, { align: 'right' });

    y += 2;
    doc.setDrawColor(148, 163, 184);
    doc.setLineWidth(0.35);
    doc.line(marginX, y, marginX + contentWidth, y);

    // Linhas
    params.rows.forEach((row, idx) => {
      if (idx % 2 === 0) {
        doc.setFillColor(241, 245, 249);
        doc.rect(marginX, y, contentWidth, rowH, 'F');
      }

      const textY = y + 4.5;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(30, 41, 59);
      const maxLabelW = colNameW - 3;
      let labelText = row.label || '-';
      if (doc.getTextWidth(labelText) > maxLabelW) {
        while (labelText.length > 3 && doc.getTextWidth(labelText + '…') > maxLabelW) {
          labelText = labelText.slice(0, -1);
        }
        labelText = labelText.trimEnd() + '…';
      }
      doc.text(labelText, xName + 1.5, textY);

      const cells = [
        { x: xAnt + colValW - 1.5, fmt: formatAccountingNumber(row.saldoAnterior) },
        { x: xCred + colValW - 1.5, fmt: formatAccountingNumber(row.creditos) },
        { x: xDeb + colValW - 1.5, fmt: formatAccountingNumber(row.debitos) },
        { x: xFinal + colValW - 1.5, fmt: formatAccountingNumber(row.saldoFinal) },
      ];

      cells.forEach(({ x, fmt }) => {
        if (fmt.isRed) doc.setTextColor(185, 28, 28);
        else doc.setTextColor(30, 41, 59);
        doc.text(fmt.text, x, textY, { align: 'right' });
      });

      doc.setDrawColor(203, 213, 225);
      doc.setLineWidth(0.15);
      doc.line(marginX, y + rowH, marginX + contentWidth, y + rowH);
      y += rowH;
    });

    // Linha Saldo final (negrito)
    doc.setFillColor(241, 245, 249);
    doc.rect(marginX, y, contentWidth, rowH + 0.6, 'F');
    doc.setDrawColor(148, 163, 184);
    doc.setLineWidth(0.35);
    doc.line(marginX, y, marginX + contentWidth, y);

    const totalTextY = y + 4.8;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.7);
    doc.setTextColor(15, 23, 42);
    doc.text('Saldo final', xName + 1.5, totalTextY);

    const totCells = [
      { x: xAnt + colValW - 1.5, fmt: formatAccountingNumber(params.totals.saldoAnterior) },
      { x: xCred + colValW - 1.5, fmt: formatAccountingNumber(params.totals.creditos) },
      { x: xDeb + colValW - 1.5, fmt: formatAccountingNumber(params.totals.debitos, true) },
      { x: xFinal + colValW - 1.5, fmt: formatAccountingNumber(params.totals.saldoFinal) },
    ];
    totCells.forEach(({ x, fmt }) => {
      if (fmt.isRed) doc.setTextColor(185, 28, 28);
      else doc.setTextColor(15, 23, 42);
      doc.text(fmt.text, x, totalTextY, { align: 'right' });
    });

    y += rowH + 0.6;
    doc.setDrawColor(148, 163, 184);
    doc.setLineWidth(0.35);
    doc.line(marginX, y, marginX + contentWidth, y);

    // Nota de rodapé
    y += 7;
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8.2);
    doc.setTextColor(51, 65, 85);
    doc.text(params.footnote, marginX, y);

    return y + 10;
  };

  const resumo = resultado.resumoPrincipal;

  // Tabela 1: Contas Bancárias
  if (resumo.contas.length > 0) {
    curY = drawFinancialTable({
      firstColLabel: 'Conta',
      rows: resumo.contas.map((c) => ({
        label: c.nome,
        saldoAnterior: c.saldoAnterior,
        creditos: c.creditos,
        debitos: c.debitos,
        saldoFinal: c.saldoFinal,
      })),
      totals: resumo.totalContas,
      footnote: '(*) Inclui transferência entre contas.',
      startY: curY,
    });
  }

  // Tabela 2: Grupos de Saldo
  curY = drawFinancialTable({
    firstColLabel: 'Grupos de saldo',
    rows: resumo.gruposSaldo.map((g) => ({
      label: g.nome,
      saldoAnterior: g.saldoAnterior,
      creditos: g.creditos,
      debitos: g.debitos,
      saldoFinal: g.saldoFinal,
    })),
    totals: resumo.totalGrupos,
    footnote: '(*) Inclui transferência entre grupos de saldo.',
    startY: curY,
  });

  const safeCond = (resultado.codigoCondominio || resultado.idCondominio || 'condominio')
    .replace(/[^a-zA-Z0-9_-]+/g, '_');
  const filename = `resumo_financeiro_${safeCond}_${sanitizeFilePeriodo(resultado.periodoExibidoLabel)}.pdf`;
  doc.save(filename);
  return filename;
}

// ============================================================================
// DEMONSTRATIVO ACUMULADO MÊS A MÊS (RECEITAS E DESPESAS) — PDF COMPACTO & EXCEL
// ============================================================================

function formatCompactBrNumber(val: number): string {
  const safe = Number.isFinite(val) ? val : 0;
  const normalized = Math.abs(safe) < 0.005 ? 0 : safe;
  return normalized.toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function sanitizeCondSlug(nome: string, fallback: string): string {
  return (nome || fallback)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 32) || fallback;
}

/**
 * Gera o PDF compacto em A4 paisagem do Demonstrativo Condominial Acumulado mês a mês,
 * inspirado no demonstrativo de receitas/despesas com colunas mensais, ACUMULADO e MÉDIA.
 * Repete automaticamente o cabeçalho nas páginas seguintes quando houver muitas contas contábeis.
 */
export function exportDemonstrativoAcumuladoPdf(
  resultado: DemonstrativoAcumuladoResultado
): string {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth(); // 297mm
  const pageHeight = doc.internal.pageSize.getHeight(); // 210mm
  const marginX = 6.5;
  const contentWidth = pageWidth - marginX * 2; // 284mm
  const meses = resultado.meses || [];
  const monthCount = Math.max(1, meses.length);

  // Larguras compactas calculadas dinamicamente para caber até 12 meses + Acumulado + Média
  let monthColW: number;
  let acumColW: number;
  let mediaColW: number;
  if (monthCount >= 11) {
    acumColW = 17.8;
    mediaColW = 15.8;
    monthColW = monthCount === 12 ? 15.6 : 16.8;
  } else if (monthCount >= 8) {
    acumColW = 19.5;
    mediaColW = 17.5;
    monthColW = 18.2;
  } else {
    acumColW = 22.0;
    mediaColW = 20.0;
    monthColW = Math.min(22.0, (contentWidth - 88 - acumColW - mediaColW) / monthCount);
  }
  const totalNumWidth = monthCount * monthColW + acumColW + mediaColW;
  const descColW = Math.max(52, contentWidth - totalNumWidth);

  const fontSize = monthCount >= 11 ? 6.1 : monthCount >= 8 ? 6.6 : 7.1;
  const headerFontSize = monthCount >= 11 ? 5.9 : 6.4;
  const rowH = 3.85;
  const totalRowH = 4.55;
  const tableHeaderH = 5.1;
  const maxBodyY = pageHeight - 8.5;

  const now = new Date();
  const dataStr = now.toLocaleDateString('pt-BR');
  const horaStr = now.toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  const saldoNamesMap: Record<GrupoSaldoRelatorio, string> = {
    ordinario: 'Ordinário',
    extraordinario: 'Extraordinário',
    fundo_reserva: 'Fundo de Reserva',
  };
  const saldosSel = resultado.gruposSaldoSelecionados;
  const isFilteredSaldos = Boolean(saldosSel && saldosSel.length > 0 && saldosSel.length < 3);
  const saldosLabel = isFilteredSaldos
    ? saldosSel!.map((g) => saldoNamesMap[g]).join(', ')
    : 'Todos (Ordinário, Extraordinário e Fundo de Reserva)';
  const saldosSlug = isFilteredSaldos ? `_${saldosSel!.join('_')}` : '';

  const condHeaderText = `${resultado.condominioNome}${resultado.cnpj ? `  -  CNPJ: ${resultado.cnpj}` : ''}`;
  const subHeaderText = isFilteredSaldos
    ? `DEMONSTRATIVO CONDOMINIAL DO PERÍODO ${resultado.periodoLabel.toUpperCase()}  •  SALDO: ${saldosLabel.toUpperCase()}`
    : `DEMONSTRATIVO CONDOMINIAL DO PERÍODO ${resultado.periodoLabel.toUpperCase()}`;

  const xDesc = marginX;
  const getMonthRightX = (idx: number) => xDesc + descColW + (idx + 1) * monthColW - 0.9;
  const xAcumRight = xDesc + descColW + monthCount * monthColW + acumColW - 0.9;
  const xMediaRight = xDesc + descColW + monthCount * monthColW + acumColW + mediaColW - 0.9;

  const truncateText = (text: string, maxW: number): string => {
    if (doc.getTextWidth(text) <= maxW) return text;
    const ellipsis = '…';
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (doc.getTextWidth(text.slice(0, mid) + ellipsis) <= maxW) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    return text.slice(0, lo).trimEnd() + ellipsis;
  };

  const drawPageHeader = (): number => {
    // Linha 1: Data/Hora à esquerda, Condomínio centralizado
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.setTextColor(71, 85, 105);
    doc.text(`Data: ${dataStr}  •  Hora: ${horaStr}`, marginX, 7.2);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.6);
    doc.setTextColor(15, 23, 42);
    doc.text(truncateText(condHeaderText, contentWidth - 78), pageWidth / 2, 7.2, {
      align: 'center',
    });

    // Linha 2: Título do período centralizado
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.6);
    doc.setTextColor(51, 65, 85);
    doc.text(subHeaderText, pageWidth / 2, 11.4, { align: 'center' });

    // Cabeçalho da tabela
    const headerY = 13.8;
    doc.setFillColor(241, 245, 249);
    doc.rect(marginX, headerY, contentWidth, tableHeaderH, 'F');

    doc.setDrawColor(100, 116, 139);
    doc.setLineWidth(0.32);
    doc.line(marginX, headerY, marginX + contentWidth, headerY);
    doc.line(marginX, headerY + tableHeaderH, marginX + contentWidth, headerY + tableHeaderH);

    const textY = headerY + 3.55;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(headerFontSize);
    doc.setTextColor(30, 41, 59);
    doc.text('Conta Contábil', xDesc + 1.2, textY);

    meses.forEach((m, idx) => {
      doc.text(m.label, getMonthRightX(idx), textY, { align: 'right' });
    });
    doc.text('ACUMULADO', xAcumRight, textY, { align: 'right' });
    doc.text('MÉDIA', xMediaRight, textY, { align: 'right' });

    return headerY + tableHeaderH;
  };

  let curY = drawPageHeader();

  const ensureSpace = (neededH: number) => {
    if (curY + neededH > maxBodyY) {
      doc.addPage();
      curY = drawPageHeader();
    }
  };

  const drawDataRow = (linha: DemonstrativoAcumuladoLinha, rowIdx: number) => {
    ensureSpace(rowH);

    if (rowIdx % 2 === 1) {
      doc.setFillColor(248, 250, 252);
      doc.rect(marginX, curY, contentWidth, rowH, 'F');
    }

    // Separador horizontal ultra-discreto
    doc.setDrawColor(232, 238, 244);
    doc.setLineWidth(0.1);
    doc.line(marginX, curY + rowH, marginX + contentWidth, curY + rowH);

    const textY = curY + rowH * 0.72;
    const labelText =
      linha.conta && linha.conta !== '-'
        ? `${linha.conta} - ${linha.descricao}`
        : linha.descricao;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(fontSize);
    doc.setTextColor(30, 41, 59);
    doc.text(truncateText(labelText, descColW - 2.2), xDesc + 1.2, textY);

    meses.forEach((m, idx) => {
      const val = linha.valoresPorMes[m.key] || 0;
      if (val < -0.004) {
        doc.setTextColor(185, 28, 28);
      } else if (Math.abs(val) < 0.005) {
        doc.setTextColor(160, 174, 192);
      } else {
        doc.setTextColor(30, 41, 59);
      }
      doc.text(formatCompactBrNumber(val), getMonthRightX(idx), textY, { align: 'right' });
    });

    // Coluna ACUMULADO (levemente destacada em negrito)
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(linha.acumulado < -0.004 ? 185 : 15, linha.acumulado < -0.004 ? 28 : 23, linha.acumulado < -0.004 ? 28 : 42);
    doc.text(formatCompactBrNumber(linha.acumulado), xAcumRight, textY, { align: 'right' });

    // Coluna MÉDIA
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(linha.media < -0.004 ? 185 : 51, linha.media < -0.004 ? 28 : 65, linha.media < -0.004 ? 28 : 85);
    doc.text(formatCompactBrNumber(linha.media), xMediaRight, textY, { align: 'right' });

    curY += rowH;
  };

  const drawTotalRow = (params: {
    label: string;
    valoresPorMes: Record<string, number>;
    acumulado: number;
    media: number;
    fillRgb: [number, number, number];
    borderRgb: [number, number, number];
    textRgb: [number, number, number];
    colorizeSign?: boolean;
  }) => {
    ensureSpace(totalRowH);

    doc.setFillColor(params.fillRgb[0], params.fillRgb[1], params.fillRgb[2]);
    doc.rect(marginX, curY, contentWidth, totalRowH, 'F');

    doc.setDrawColor(params.borderRgb[0], params.borderRgb[1], params.borderRgb[2]);
    doc.setLineWidth(0.28);
    doc.line(marginX, curY, marginX + contentWidth, curY);
    doc.line(marginX, curY + totalRowH, marginX + contentWidth, curY + totalRowH);

    const textY = curY + totalRowH * 0.69;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(fontSize + 0.15);
    doc.setTextColor(params.textRgb[0], params.textRgb[1], params.textRgb[2]);
    doc.text(params.label, xDesc + 1.2, textY);

    const applyColor = (val: number) => {
      if (params.colorizeSign) {
        if (val < -0.004) doc.setTextColor(185, 28, 28);
        else if (val > 0.004) doc.setTextColor(6, 95, 70);
        else doc.setTextColor(51, 65, 85);
      } else if (val < -0.004) {
        doc.setTextColor(185, 28, 28);
      } else {
        doc.setTextColor(params.textRgb[0], params.textRgb[1], params.textRgb[2]);
      }
    };

    meses.forEach((m, idx) => {
      const val = params.valoresPorMes[m.key] || 0;
      applyColor(val);
      doc.text(formatCompactBrNumber(val), getMonthRightX(idx), textY, { align: 'right' });
    });

    applyColor(params.acumulado);
    doc.text(formatCompactBrNumber(params.acumulado), xAcumRight, textY, { align: 'right' });

    applyColor(params.media);
    doc.text(formatCompactBrNumber(params.media), xMediaRight, textY, { align: 'right' });

    curY += totalRowH;
  };

  // Bloco 1: RECEITAS
  if (resultado.receitas.length === 0) {
    ensureSpace(rowH);
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(fontSize);
    doc.setTextColor(100, 116, 139);
    doc.text('Nenhuma receita liquidada no período selecionado.', xDesc + 1.2, curY + rowH * 0.72);
    curY += rowH;
  } else {
    resultado.receitas.forEach((linha, idx) => drawDataRow(linha, idx));
  }

  drawTotalRow({
    label: 'TOTAL DE RECEITAS',
    valoresPorMes: resultado.totaisReceitasPorMes,
    acumulado: resultado.totalReceitasAcumulado,
    media: resultado.totalReceitasMedia,
    fillRgb: [236, 253, 245],
    borderRgb: [110, 231, 183],
    textRgb: [6, 95, 70],
  });

  curY += 2.2;

  // Bloco 2: DESPESAS
  if (resultado.despesas.length === 0) {
    ensureSpace(rowH);
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(fontSize);
    doc.setTextColor(100, 116, 139);
    doc.text('Nenhuma despesa liquidada no período selecionado.', xDesc + 1.2, curY + rowH * 0.72);
    curY += rowH;
  } else {
    resultado.despesas.forEach((linha, idx) => drawDataRow(linha, idx));
  }

  drawTotalRow({
    label: 'TOTAL DE DESPESAS',
    valoresPorMes: resultado.totaisDespesasPorMes,
    acumulado: resultado.totalDespesasAcumulado,
    media: resultado.totalDespesasMedia,
    fillRgb: [254, 242, 242],
    borderRgb: [252, 165, 165],
    textRgb: [153, 27, 27],
  });

  curY += 1.6;

  // Linha final: RESULTADO (RECEITAS - DESPESAS)
  drawTotalRow({
    label: 'RESULTADO (REC. - DESP.)',
    valoresPorMes: resultado.resultadoPorMes,
    acumulado: resultado.resultadoAcumulado,
    media: resultado.resultadoMedia,
    fillRgb: [241, 245, 249],
    borderRgb: [100, 116, 139],
    textRgb: [15, 23, 42],
    colorizeSign: true,
  });

  // Numeração de páginas no canto superior direito e legenda discreta no rodapé
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.setTextColor(71, 85, 105);
    doc.text(`Página ${p} de ${totalPages}`, pageWidth - marginX, 7.2, { align: 'right' });

    doc.setFontSize(6.0);
    doc.setTextColor(148, 163, 184);
    doc.text(
      `Valores em R$ (liquidações reais Superlógica)  •  Saldos: ${saldosLabel}  •  ${resultado.receitas.length} contas de receita e ${resultado.despesas.length} contas de despesa`,
      marginX,
      pageHeight - 3.6
    );
  }

  const safeCond = sanitizeCondSlug(
    resultado.codigoCondominio || resultado.condominioNome,
    resultado.idCondominio
  );
  const filename = `demonstrativo_acumulado_${safeCond}_${sanitizeFilePeriodo(resultado.periodoLabel)}${saldosSlug}.pdf`;
  doc.save(filename);
  return filename;
}

/**
 * Gera a planilha Excel (.xlsx) do Demonstrativo Acumulado mês a mês,
 * configurada em paisagem ajustada a 1 página de largura.
 */
export function exportDemonstrativoAcumuladoExcel(
  resultado: DemonstrativoAcumuladoResultado
): string {
  const meses = resultado.meses || [];
  const round2 = (n: number) => Number((Number.isFinite(n) ? n : 0).toFixed(2));
  const totalCols = 2 + meses.length + 2; // Conta, Descrição, meses..., ACUMULADO, MÉDIA

  const sheetRows: Array<Array<string | number>> = [];
  const numCells: Array<{ r: number; c: number }> = [];

  const saldoNamesMap: Record<GrupoSaldoRelatorio, string> = {
    ordinario: 'Ordinário',
    extraordinario: 'Extraordinário',
    fundo_reserva: 'Fundo de Reserva',
  };
  const saldosSel = resultado.gruposSaldoSelecionados;
  const isFilteredSaldos = Boolean(saldosSel && saldosSel.length > 0 && saldosSel.length < 3);
  const saldosLabel = isFilteredSaldos
    ? saldosSel!.map((g) => saldoNamesMap[g]).join(', ')
    : 'Todos (Ordinário, Extraordinário e Fundo de Reserva)';
  const saldosSlug = isFilteredSaldos ? `_${saldosSel!.join('_')}` : '';

  sheetRows.push([
    isFilteredSaldos
      ? `DEMONSTRATIVO CONDOMINIAL DO PERÍODO ${resultado.periodoLabel.toUpperCase()} — SALDO: ${saldosLabel.toUpperCase()}`
      : `DEMONSTRATIVO CONDOMINIAL DO PERÍODO ${resultado.periodoLabel.toUpperCase()}`,
  ]);
  sheetRows.push([
    `${resultado.condominioNome}${resultado.cnpj ? `  •  CNPJ: ${resultado.cnpj}` : ''}  •  Saldos: ${saldosLabel}`,
  ]);
  sheetRows.push([]);

  // Cabeçalho da tabela
  sheetRows.push([
    'Conta',
    'Descrição',
    ...meses.map((m) => m.label),
    'ACUMULADO',
    'MÉDIA',
  ]);

  const pushNumericRow = (
    conta: string,
    descricao: string,
    valoresPorMes: Record<string, number>,
    acumulado: number,
    media: number
  ) => {
    const rowIdx = sheetRows.length;
    const row: Array<string | number> = [conta, descricao];
    meses.forEach((m, idx) => {
      row.push(round2(valoresPorMes[m.key] || 0));
      numCells.push({ r: rowIdx, c: 2 + idx });
    });
    row.push(round2(acumulado), round2(media));
    numCells.push({ r: rowIdx, c: 2 + meses.length }, { r: rowIdx, c: 3 + meses.length });
    sheetRows.push(row);
  };

  // Receitas
  for (const r of resultado.receitas) {
    pushNumericRow(r.conta, r.descricao, r.valoresPorMes, r.acumulado, r.media);
  }
  pushNumericRow(
    '',
    'TOTAL DE RECEITAS',
    resultado.totaisReceitasPorMes,
    resultado.totalReceitasAcumulado,
    resultado.totalReceitasMedia
  );

  sheetRows.push([]);

  // Despesas
  for (const d of resultado.despesas) {
    pushNumericRow(d.conta, d.descricao, d.valoresPorMes, d.acumulado, d.media);
  }
  pushNumericRow(
    '',
    'TOTAL DE DESPESAS',
    resultado.totaisDespesasPorMes,
    resultado.totalDespesasAcumulado,
    resultado.totalDespesasMedia
  );

  sheetRows.push([]);

  // Resultado
  pushNumericRow(
    '',
    'RESULTADO (REC. - DESP.)',
    resultado.resultadoPorMes,
    resultado.resultadoAcumulado,
    resultado.resultadoMedia
  );

  const ws = XLSX.utils.aoa_to_sheet(sheetRows);

  numCells.forEach(({ r, c }) => {
    const addr = XLSX.utils.encode_cell({ r, c });
    if (ws[addr] && typeof ws[addr].v === 'number') {
      ws[addr].z = '#,##0.00';
    }
  });

  ws['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: totalCols - 1 } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: totalCols - 1 } },
  ];

  ws['!cols'] = [
    { wch: 11 },
    { wch: 42 },
    ...meses.map(() => ({ wch: 13 })),
    { wch: 15 },
    { wch: 13 },
  ];

  (ws as any)['!pageSetup'] = {
    paperSize: 9, // A4
    orientation: 'landscape',
    fitToWidth: 1,
    fitToHeight: 0,
  };

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Demonstrativo Acumulado');

  const safeCond = sanitizeCondSlug(
    resultado.codigoCondominio || resultado.condominioNome,
    resultado.idCondominio
  );
  const filename = `demonstrativo_acumulado_${safeCond}_${sanitizeFilePeriodo(resultado.periodoLabel)}${saldosSlug}.xlsx`;
  XLSX.writeFile(wb, filename);
  return filename;
}


