import * as xlsx from 'xlsx';
import type { PaystubRow, PaystubTotals, BatchExtractionResult } from './types';
import { calculateTotals, normalizeText, parseCurrency, adjustPaystubValues } from './calculations';

export const buildExcel = (rows: PaystubRow[], totals: PaystubTotals): Blob => {
  const wb = xlsx.utils.book_new();
  const ws_data: any[] = [];

  ws_data.push(['Salário Líquido Total:', totals['Salário Líquido Total'] || '']);
  ws_data.push([]);

  if (rows.length > 0) {
    ws_data.push(Object.keys(rows[0]));
    rows.forEach(row => ws_data.push(Object.values(row)));
  } else {
    ws_data.push(['Rubrica', 'Descrição', 'Rendimentos', 'Descontos']);
  }

  const {
    alimentacaoValues,
    transporteValues,
    decimoTerceiroValues,
    alimentacaoSum,
    transporteSum,
    decimoTerceiroSum,
  } = calculateTotals(rows);

  ws_data.push([]);
  ws_data.push([]);

  const summaryStartRow = ws_data.length;
  ws_data.push(['', 'Alimentação/Cesta:', 'Transporte:', '13º Salário:']);

  const maxLen = Math.max(alimentacaoValues.length, transporteValues.length, decimoTerceiroValues.length);
  for (let i = 0; i < maxLen; i++) {
    ws_data.push([
      '',
      alimentacaoValues[i] !== undefined ? { v: alimentacaoValues[i], t: 'n', z: '#,##0.00' } : '',
      transporteValues[i] !== undefined ? { v: transporteValues[i], t: 'n', z: '#,##0.00' } : '',
      decimoTerceiroValues[i] !== undefined ? { v: decimoTerceiroValues[i], t: 'n', z: '#,##0.00' } : '',
    ]);
  }
  ws_data.push([
    '',
    { v: alimentacaoSum, t: 'n', z: '#,##0.00' },
    { v: transporteSum, t: 'n', z: '#,##0.00' },
    { v: decimoTerceiroSum, t: 'n', z: '#,##0.00' },
  ]);
  const summaryEndRow = ws_data.length - 1;

  const ws = xlsx.utils.aoa_to_sheet(ws_data);
  ws['!cols'] = [{ wch: 15 }, { wch: 50 }, { wch: 15 }, { wch: 15 }];

  const boldStyle = { font: { bold: true } };
  const alimentacaoFill = { fill: { fgColor: { rgb: 'FFDDE1' } } };
  const transporteFill = { fill: { fgColor: { rgb: 'E2F0D5' } } };
  const decimoTerceiroFill = { fill: { fgColor: { rgb: 'DDEBF7' } } };

  const sltLabelRef = xlsx.utils.encode_cell({ c: 0, r: 0 });
  const sltValueRef = xlsx.utils.encode_cell({ c: 1, r: 0 });
  if (ws[sltLabelRef]) ws[sltLabelRef].s = boldStyle;
  if (ws[sltValueRef]) ws[sltValueRef].s = boldStyle;

  for (let R = summaryStartRow; R <= summaryEndRow; ++R) {
    for (let C = 1; C <= 3; ++C) {
      const cell_ref = xlsx.utils.encode_cell({ c: C, r: R });
      if (!ws[cell_ref]) continue;
      if (!ws[cell_ref].s) ws[cell_ref].s = {};
      if (R === summaryStartRow || R === summaryEndRow) {
        ws[cell_ref].s.font = { ...ws[cell_ref].s.font, bold: true };
      }
      if (C === 1) ws[cell_ref].s.fill = alimentacaoFill.fill;
      else if (C === 2) ws[cell_ref].s.fill = transporteFill.fill;
      else if (C === 3) ws[cell_ref].s.fill = decimoTerceiroFill.fill;
    }
  }

  const dataStartRow = 3;
  const dataEndRow = summaryStartRow - 3;
  for (let R = dataStartRow; R <= dataEndRow; R++) {
    const descCellRef = xlsx.utils.encode_cell({ c: 1, r: R });
    const descCell = ws[descCellRef];
    if (!descCell || !descCell.v) continue;

    const originalDesc = descCell.v.toString();
    const descValue = normalizeText(originalDesc);
    let rowFontColor = null;

    const isTarget13th = descValue.includes('adiantamento de 13o') || descValue.includes('13o salario');
    const isIgnored13thDiscount =
      descValue.includes('inss') ||
      descValue.replace(/\./g, '').includes('irrf') ||
      descValue.includes('pensao alimenticia');
    const isExcludedAdiantamento = descValue.includes('desconto de adiantamento de');

    if (isTarget13th && !isIgnored13thDiscount && !isExcludedAdiantamento) {
      rowFontColor = { rgb: '0070C0' };
    } else if (descValue.includes('cesta')) {
      rowFontColor = { rgb: '7030A0' };
    } else if (descValue.includes('alimentacao')) {
      rowFontColor = { rgb: 'C00000' };
    } else if (descValue.includes('transporte') && !originalDesc.includes('%')) {
      rowFontColor = { rgb: '00B050' };
    }

    if (rowFontColor) {
      for (let C = 0; C < 4; C++) {
        const cell_ref = xlsx.utils.encode_cell({ c: C, r: R });
        if (!ws[cell_ref]) ws[cell_ref] = { t: 's', v: '' };
        if (!ws[cell_ref].s) ws[cell_ref].s = {};
        ws[cell_ref].s.font = { ...ws[cell_ref].s.font, color: rowFontColor };
      }
    }
  }

  xlsx.utils.book_append_sheet(wb, ws, 'Resumo_Rubricas');
  const wbout = xlsx.write(wb, { bookType: 'xlsx', type: 'array' });
  return new Blob([wbout], { type: 'application/octet-stream' });
};

export const buildBatchExcel = (results: BatchExtractionResult[]): Blob => {
  const wb = xlsx.utils.book_new();
  const ws_data: any[] = [];

  ws_data.push(['Cond', 'Salário', 'Alimentação', 'Transporte', '13º Salário']);

  results.forEach(item => {
    if (!item.result) return;

    const { rows, totals } = item.result;
    const { alimentacaoSum, transporteSum, decimoTerceiroSum } = calculateTotals(rows);
    const salarioLiquidoStr = totals['Salário Líquido Total'];
    const rawSalario = salarioLiquidoStr ? parseCurrency(salarioLiquidoStr) : 0;

    // Excel consolidado usa adjustPaystubValues (sem abater alimentação/transporte positivos do salário)
    const { salario, alimentacao, transporte } = adjustPaystubValues(rawSalario, alimentacaoSum, transporteSum);

    ws_data.push([
      item.fileName,
      salario !== 0 ? { v: salario, t: 'n', z: '#,##0.00' } : '',
      alimentacao > 0 ? { v: alimentacao, t: 'n', z: '#,##0.00' } : '',
      transporte > 0 ? { v: transporte, t: 'n', z: '#,##0.00' } : '',
      decimoTerceiroSum !== 0 ? { v: decimoTerceiroSum, t: 'n', z: '#,##0.00' } : '',
    ]);
  });

  const ws = xlsx.utils.aoa_to_sheet(ws_data);
  ws['!cols'] = [{ wch: 40 }, { wch: 15 }, { wch: 15 }, { wch: 15 }, { wch: 15 }];

  const headerRange = xlsx.utils.decode_range(ws['!ref'] || 'A1:E1');
  for (let C = headerRange.s.c; C <= headerRange.e.c; ++C) {
    const address = xlsx.utils.encode_col(C) + '1';
    if (!ws[address]) continue;
    if (!ws[address].s) ws[address].s = {};
    ws[address].s.font = { bold: true };
  }

  xlsx.utils.book_append_sheet(wb, ws, 'Batch_Export');
  const wbout = xlsx.write(wb, { bookType: 'xlsx', type: 'array' });
  return new Blob([wbout], { type: 'application/octet-stream' });
};
