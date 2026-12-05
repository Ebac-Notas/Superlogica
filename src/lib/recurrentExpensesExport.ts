import * as XLSX from 'xlsx';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { DespesaRecorrentePendente } from '../types';
import { formatCompetenciaLabel } from './recurrentExpensesService';

export interface ExportOptions {
  competencia?: string; // YYYY-MM
  periodoLabel?: string; // Ex: "01/09/2026 até 30/09/2026"
  isModoGeral?: boolean;
  condominioFiltroNome?: string;
  tipoFiltro?: 'todas' | 'fixas' | 'variaveis';
}

/**
 * Formata valor monetário no padrão brasileiro R$ 0,00
 */
function formatCurrency(val: number | undefined): string {
  if (val === undefined || isNaN(val)) return 'R$ 0,00';
  return val.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

/**
 * Formata data ISO (YYYY-MM-DD) para padrão brasileiro DD/MM/YYYY
 */
function formatBrDate(isoDate: string | undefined): string {
  if (!isoDate) return '-';
  const parts = isoDate.split('-');
  if (parts.length === 3) {
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }
  return isoDate;
}

function isEbacExpense(item: DespesaRecorrentePendente): boolean {
  if (!item) return false;
  const str = `${item.fornecedor || ''} ${item.complemento || ''} ${item.descricaoConta || ''} ${item.condominioNome || ''}`
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  return str.includes('ebac');
}

/**
 * Exporta a lista de despesas recorrentes pendentes para planilha Excel (.xlsx)
 */
export function exportRecurrentExpensesToExcel(
  items: DespesaRecorrentePendente[],
  options: ExportOptions
): void {
  // Filtrar silenciosamente Ebac e itens nulos
  const safeItems = (items || []).filter((item) => !isEbacExpense(item));
  const periodoTitulo = options.periodoLabel || (options.competencia ? formatCompetenciaLabel(options.competencia) : 'Período Atual');

  const rows = safeItems.map((item) => ({
    'Vencimento Previsto': formatBrDate(item.dataVencimentoSugerida),
    'Dia Previsto': item.diaVencimentoPrevisto,
    'Condomínio': item.condominioNome,
    'ID Condomínio': item.idCondominio,
    'Fornecedor / Favorecido': item.fornecedor,
    'Complemento / Matrícula': item.consumoMatricula ? `${item.complemento} (Matrícula: ${item.consumoMatricula})` : item.complemento,
    'Tipo de Recorrência': item.tipoRecorrencia === 'recorrente_fixa' ? 'Fixa' : item.tipoRecorrencia === 'sindico' ? 'Síndico' : 'Variável',
    'Último Valor Pago (R$)': item.ultimoValor || 0,
    'Matrícula Consumo': item.consumoMatricula || '-',
    'Competência': item.competenciaMesAno || '-',
    'Status na Competência': item.status === 'nao_lancada' ? 'Pendente de Lançamento' : 'Já Lançada',
    'Último Vencimento Registrado': formatBrDate(item.ultimoVencimento),
  }));

  // Linha de totalizadores
  const totalEstimado = safeItems.reduce((acc, curr) => acc + (curr.ultimoValor || 0), 0);
  rows.push({
    'Vencimento Previsto': `TOTAL (${safeItems.length} registros)`,
    'Dia Previsto': null as any,
    'Condomínio': '',
    'ID Condomínio': '',
    'Fornecedor / Favorecido': '',
    'Complemento / Matrícula': '',
    'Tipo de Recorrência': '',
    'Último Valor Pago (R$)': totalEstimado,
    'Matrícula Consumo': '',
    'Competência': '',
    'Status na Competência': '',
    'Último Vencimento Registrado': '',
  });

  const worksheet = XLSX.utils.json_to_sheet(rows);

  // Definir larguras de coluna
  worksheet['!cols'] = [
    { wch: 20 }, // Vencimento Previsto
    { wch: 12 }, // Dia Previsto
    { wch: 32 }, // Condomínio
    { wch: 14 }, // ID Condomínio
    { wch: 30 }, // Fornecedor
    { wch: 36 }, // Complemento / Matrícula
    { wch: 18 }, // Tipo Recorrência
    { wch: 22 }, // Último Valor
    { wch: 18 }, // Matrícula
    { wch: 14 }, // Competência
    { wch: 24 }, // Status
    { wch: 24 }, // Último Vencimento
  ];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Recorrentes Pendentes');

  const fileSlug = (options.periodoLabel || options.competencia || 'geral')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '_');
  XLSX.writeFile(workbook, `relatorio_recorrentes_pendentes_${fileSlug}.xlsx`);
}

/**
 * Exporta o Relatório Oficial de Despesas Recorrentes Pendentes para PDF
 * formatado profissionalmente para alertar síndicos e gestores.
 */
export function exportRecurrentExpensesToPdf(
  items: DespesaRecorrentePendente[],
  options: ExportOptions
): void {
  // Filtrar silenciosamente Ebac e itens nulos
  const safeItems = (items || []).filter((item) => !isEbacExpense(item));
  const isGeral = options.isModoGeral || !options.competencia || options.condominioFiltroNome === 'Todos os Condomínios';
  const periodoLabel = options.periodoLabel || (options.competencia ? formatCompetenciaLabel(options.competencia) : 'Período Atual');
  const totalEstimado = safeItems.reduce((acc, curr) => acc + (curr.ultimoValor || 0), 0);
  const totalFixas = safeItems.filter((i) => i.tipoRecorrencia === 'recorrente_fixa').length;
  const totalVariaveis = safeItems.filter((i) => i.tipoRecorrencia === 'recorrente_variavel').length;

  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();

  // 1. Top Header Banner
  doc.setFillColor(30, 41, 59); // Slate-800
  doc.rect(0, 0, pageWidth, 24, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(13);
  doc.setFont('helvetica', 'bold');
  doc.text('SUPERLÓGICA - GESTÃO DE DESPESAS', 14, 10.5);

  doc.setFontSize(8.5);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(203, 213, 225); // Slate-300
  const reportSubtitle = isGeral
    ? 'RELATÓRIO GERAL DE DESPESAS RECORRENTES NÃO LANÇADAS (TODOS OS CONDOMÍNIOS)'
    : 'RELATÓRIO DE DESPESAS RECORRENTES NÃO LANÇADAS (ALERTA DE PENDÊNCIAS)';
  doc.text(reportSubtitle, 14, 17.5);

  const dataEmissao = new Date().toLocaleString('pt-BR');
  doc.text(`Emissão: ${dataEmissao}`, pageWidth - 14, 17.5, { align: 'right' });

  // 2. Metadata / Summary Boxes
  // Alert message for Síndicos
  doc.setFillColor(254, 243, 199); // Amber-100
  doc.setDrawColor(245, 158, 11); // Amber-500
  doc.roundedRect(14, 28, pageWidth - 28, 14, 2, 2, 'FD');

  doc.setFontSize(8.5);
  doc.setTextColor(146, 64, 14); // Amber-800
  doc.setFont('helvetica', 'bold');
  doc.text('AVISO AOS SÍNDICOS E GESTORES:', 18, 33.5);
  doc.setFont('helvetica', 'normal');
  doc.text(
    'As despesas abaixo possuem periodicidade mensal (contratos fixos ou consumo) e ainda não foram lançadas no sistema. Favor providenciar o encaminhamento dos boletos/faturas para liquidação em tempo hábil.',
    18,
    38.5,
    { maxWidth: pageWidth - 36 }
  );

  // Summary Metrics Banner
  const metricY = 46;
  doc.setFillColor(248, 250, 252); // Slate-50
  doc.setDrawColor(226, 232, 240); // Slate-200
  doc.roundedRect(14, metricY, pageWidth - 28, 16, 2, 2, 'FD');

  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139); // Slate-500
  doc.text(isGeral ? 'Período Selecionado:' : 'Competência de Referência:', 18, metricY + 5.5);
  doc.text('Abrangência / Condomínio:', 80, metricY + 5.5);
  doc.text('Total de Pendências:', 150, metricY + 5.5);
  doc.text('Fixas / Variáveis:', 195, metricY + 5.5);
  doc.text('Total Estimado (Últimos Pagamentos):', pageWidth - 18, metricY + 5.5, { align: 'right' });

  doc.setFontSize(9.5);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(15, 23, 42); // Slate-900
  doc.text(periodoLabel, 18, metricY + 11.5);
  doc.text(options.condominioFiltroNome || 'Todos os Condomínios', 80, metricY + 11.5, { maxWidth: 65 });
  doc.text(`${safeItems.length} despesas`, 150, metricY + 11.5);
  doc.text(`${totalFixas} Fixas | ${totalVariaveis} Variáveis`, 195, metricY + 11.5);
  doc.setTextColor(30, 64, 175); // Blue-800
  doc.text(formatCurrency(totalEstimado), pageWidth - 18, metricY + 11.5, { align: 'right' });

  // 3. Table of Recurrent Expenses (sem coluna de conta categoria)
  const tableData = safeItems.map((item, idx) => [
    String(idx + 1),
    formatBrDate(item.dataVencimentoSugerida),
    item.condominioNome,
    item.fornecedor,
    item.consumoMatricula ? `${item.complemento}\n[Matrícula: ${item.consumoMatricula}]` : item.complemento,
    item.tipoRecorrencia === 'recorrente_fixa' ? 'Fixa' : item.tipoRecorrencia === 'sindico' ? 'Síndico' : 'Variável',
    formatCurrency(item.ultimoValor),
    formatBrDate(item.ultimoVencimento),
  ]);

  autoTable(doc, {
    startY: metricY + 20,
    head: [[
      '#',
      'Vencimento',
      'Condomínio',
      'Fornecedor / Favorecido',
      'Complemento / Matrícula',
      'Tipo',
      'Último Valor (R$)',
      'Último Lançamento',
    ]],
    body: tableData,
    theme: 'grid',
    styles: {
      fontSize: 8,
      cellPadding: 2.2,
      lineColor: [226, 232, 240],
      lineWidth: 0.2,
      textColor: [30, 41, 59],
    },
    headStyles: {
      fillColor: isGeral ? [88, 28, 135] : [37, 99, 235], // Purple-800 for Geral, Blue-600 for Individual
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      halign: 'left',
      valign: 'middle',
    },
    columnStyles: {
      0: { cellWidth: 8, halign: 'center' },
      1: { cellWidth: 26, halign: 'center', fontStyle: 'bold' },
      2: { cellWidth: 50 },
      3: { cellWidth: 50, fontStyle: 'bold' },
      4: { cellWidth: 64 },
      5: { cellWidth: 20, halign: 'center' },
      6: { cellWidth: 28, halign: 'right', fontStyle: 'bold' },
      7: { cellWidth: 24, halign: 'center' },
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252],
    },
    margin: { left: 14, right: 14, bottom: 18 },
    didDrawPage: (data) => {
      // Footer on every page
      const pageCount = (doc as any).internal.getNumberOfPages();
      doc.setFontSize(7.5);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(148, 163, 184); // Slate-400
      doc.text(
        'Superlógica Gestão de Despesas - Relatório de despesas recorrentes não lançadas.',
        14,
        pageHeight - 8
      );
      doc.text(`Página ${data.pageNumber} de ${pageCount}`, pageWidth - 14, pageHeight - 8, {
        align: 'right',
      });
    },
  });

  const fileSlug = (options.periodoLabel || options.competencia || 'geral')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '_');
  doc.save(`relatorio_recorrentes_pendentes_${fileSlug}.pdf`);
}

