export interface PaystubRow {
  Rubrica: string;
  Descrição: string;
  Rendimentos: string;
  Descontos: string;
}

export interface PaystubTotals {
  'Salário Líquido Total': string | null;
}

export interface ExtractionResult {
  rows: PaystubRow[];
  totals: PaystubTotals;
}

export interface BatchExtractionResult {
  fileName: string;
  result: ExtractionResult | null; // null if processing failed
  error?: string;
}

export interface FolhaCondoHints {
  cnpj?: string;
  cnpjLimpo?: string;
  empresaNome?: string;
  codigoArquivo?: string;
}

export interface FolhaDocumentItem {
  id: string;
  fileName: string;
  result: ExtractionResult | null;
  error?: string;
  hints?: FolhaCondoHints;
  condominioId: string;
  condominioNome: string;
  matchConfidence: 'cnpj' | 'codigo' | 'nome' | 'manual' | 'none';
  // Overrides opcionais caso o usuário precise ajustar manualmente antes do lançamento
  salarioOverride?: number;
  alimentacaoOverride?: number;
  transporteOverride?: number;
  decimoTerceiroOverride?: number;
  vencimentoOverride?: string;
  // Status de envio direto para a Superlógica
  selected: boolean;
  statusEnvio: 'pendente' | 'enviando' | 'sucesso' | 'erro';
  idGerado?: string;
  respostaApi?: string;
}
