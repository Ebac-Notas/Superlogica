import * as XLSX from 'xlsx';
import { RelatorioFundoReservaItem, GrupoSaldoRelatorio } from '../types';

export interface ExportRelatorio004BOptions {
  mesAnoFormatado: string; // Ex: "10/2026"
  grupoSaldo: GrupoSaldoRelatorio;
  grupoSaldoNome: string;
}

/**
 * Gera e baixa a planilha Excel (.xlsx) contendo apenas o total arrecadado
 * por condomínio no mês selecionado referente ao grupo de saldo (Fundo de Reserva / Extraordinário)
 */
export function exportRelatorio004BExcel(
  items: RelatorioFundoReservaItem[],
  options: ExportRelatorio004BOptions
): void {
  const { mesAnoFormatado, grupoSaldoNome } = options;

  // Linhas formatadas contendo apenas as colunas essenciais requeridas
  const rows = (items || []).map((item) => ({
    'Condomínio': item.condominioNome,
    'Código': item.idCondominio,
    'CNPJ': item.cnpj || '-',
    'Mês / Competência': item.mesSelecionado || mesAnoFormatado,
    'Grupo de Saldo': item.grupoSaldoNome || grupoSaldoNome,
    'Total Arrecadado (R$)': item.valorTotalArrecadado,
  }));

  // Adicionar linha de totalizador ao final
  const totalGeral = (items || []).reduce((acc, curr) => acc + (curr.valorTotalArrecadado || 0), 0);
  rows.push({
    'Condomínio': 'TOTAL GERAL',
    'Código': '',
    'CNPJ': '',
    'Mês / Competência': mesAnoFormatado,
    'Grupo de Saldo': grupoSaldoNome,
    'Total Arrecadado (R$)': totalGeral,
  });

  const worksheet = XLSX.utils.json_to_sheet(rows);

  // Largura automática das colunas
  worksheet['!cols'] = [
    { wch: 42 }, // Condomínio
    { wch: 10 }, // Código
    { wch: 20 }, // CNPJ
    { wch: 20 }, // Mês / Competência
    { wch: 22 }, // Grupo de Saldo
    { wch: 24 }, // Total Arrecadado
  ];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Arrecadação');

  // Nome do arquivo limpo e intuitivo
  const safeGrupo = grupoSaldoNome.toLowerCase().replace(/\s+/g, '_');
  const safeMes = mesAnoFormatado.replace('/', '-');
  const filename = `relatorio_004b_${safeGrupo}_${safeMes}.xlsx`;

  XLSX.writeFile(workbook, filename);
}
