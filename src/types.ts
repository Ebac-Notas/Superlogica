export interface PlanoMacro {
  id: string;
  nome: string;
  codigo?: string;
  raw?: Record<string, any>;
}

export interface CondominioItem {
  id: string;
  nome: string;
  fantasia?: string;
  cnpj?: string;
  cidade?: string;
  fechamento?: string;
  idPlanoConta?: string;
  ativo?: boolean;
  raw?: Record<string, any>;
}

export interface ContaAnalitica {
  id: string;
  codigo: string;
  nome: string;
  idPlano?: string;
  tipo?: 'sintetica' | 'analitica';
  categoria?: 'agua' | 'energia' | 'telefone' | 'salario' | 'manutencao' | 'admin' | 'outros';
  raw?: Record<string, any>;
}

export interface ContaBancariaItem {
  id: string;
  idBanco?: string;
  nomeBanco?: string;
  agencia?: string;
  conta?: string;
  descricao?: string;
  saldo?: number;
  principal?: boolean;
  raw?: Record<string, any>;
}

export type TipoRecorrencia = 'avulsa' | 'recorrente_fixa' | 'recorrente_variavel' | 'sindico' | 'extraordinaria';

export interface DespesaApropriacaoItem {
  id?: string;
  contaContabil: string;
  descricaoConta: string;
  complemento?: string;
  valor: number; // valor monetário em R$
  proporcao?: number; // proporção (0..1) quando fl_especial_apro !== '1'
  especial?: boolean; // true quando fl_especial_apro === '1' (juros, multa, desconto)
  grupoSaldo?: string;
  idGrupoSaldo?: string;
  referencia?: string;
}

export interface DespesaRetencaoItem {
  id?: string;
  imposto: string; // ID_RV2_IMPOSTO_DES (ex: 1=INSS, 2=ISS, 3=PIS/COFINS/CSLL, 5=IRRF)
  nomeImposto?: string;
  aliquota?: number;
  valor: number;
  vencimento?: string; // YYYY-MM-DD
  reter: boolean;
  complemento?: string;
  codigoBarras?: string;
  idDespesaRetencao?: string; // ID da despesa filha gerada na Superlógica
  liquidada?: boolean;
  fornecedor?: string;
}

export interface DespesaParcelaResumo {
  idParcela?: string;
  numParcela?: string; // Ex: "1 de 12", "2 de 2"
  parcelaAtual?: number;
  totalParcelas?: number;
  vencimento: string; // YYYY-MM-DD
  valor: number; // Valor líquido / final da parcela
  valorOriginal?: number; // Valor principal da parcela (sem juros/multas de atraso)
  valorDesconto?: number;
  valorJuros?: number;
  valorMulta?: number;
  formaPagamento?: string;
  formaPagamentoNome?: string;
  liquidada: boolean;
  dataLiquidacao?: string;
  idCheque?: string;
  codigoBarras?: string;
  nomeRecebedor?: string;
  idContaBancaria?: string;
}

export interface DespesaItem {
  id: string;
  idDespesa?: string;
  idParcela?: string;
  idCondominio: string;
  fornecedor: string;
  idContato?: string;
  cpfCnpjFornecedor?: string;
  nomeRecebedor?: string;
  contaContabil: string;
  descricaoConta: string;
  complemento: string;
  valor: number; // Valor líquido / final da parcela
  valorOriginal?: number; // Valor principal antes de desconto/juros/multa
  valorTotalDespesa?: number; // Valor total somando todas as parcelas (quando parcelada)
  valorDesconto?: number;
  valorJuros?: number;
  valorMulta?: number;
  valorTotalEspeciais?: number;
  valorTributo?: number;
  valorTributoMulta?: number;
  valorTributoEncargos?: number;
  valorOutrasEntidades?: number;
  codigoReceita?: string;
  periodoTributo?: string;
  numeroRefTributo?: string;
  vencimento: string; // YYYY-MM-DD
  dataDespesa?: string; // YYYY-MM-DD
  dataGeracao?: string; // YYYY-MM-DD
  dataAlteracao?: string;
  dataPrevisaoCredito?: string; // YYYY-MM-DD
  numParcela?: string; // Ex: "1 de 12", "2 de 2" (apenas quando parcelada)
  parcelaAtual?: number;
  totalParcelas?: number;
  parcelas?: DespesaParcelaResumo[]; // Todas as parcelas vinculadas à mesma despesa
  formaPagamento: string;
  formaPagamentoNome?: string;
  liquidada: boolean;
  dataLiquidacao?: string;
  recorrente: TipoRecorrencia;
  flRecorrente: string | number; // -1, 0, 1, 2, 3
  tipoDocumento?: string;
  tipoDocumentoNome?: string;
  numeroDocumento?: string;
  serieNota?: string;
  grupoSaldo?: string;
  idGrupoSaldo?: string;
  idContaBancaria?: string;
  nomeBanco?: string;
  agencia?: string;
  contaBancaria?: string;
  descricaoContaBancaria?: string;
  codigoBarras?: string;
  chavePix?: string;
  idCheque?: string;
  idBordero?: string;
  codigoAutenticacao?: string;
  remessaStatus?: string;
  mensagemRetorno?: string;
  observacoes?: string;
  observacoesInternas?: string;
  anotacao?: string;
  // Tributação (EFD-Reinf)
  idClassificacaoTributaria?: string;
  classificacaoTributaria?: string;
  idServicoPrestado?: string;
  servicoPrestado?: string;
  idNaturezaRendimento?: string;
  naturezaRendimento?: string;
  competenciaReinf?: string;
  // Retenções de Impostos (RV2)
  reterImposto?: boolean;
  idOrigemRetencao?: string;
  idImpostoRetencao?: string;
  valorTotalNf?: number;
  valorRetido?: number;
  valorMaoDeObra?: number;
  valorMaterial?: number;
  valorSubempreitada?: number;
  retencoes?: DespesaRetencaoItem[];
  // Consumo (Água, Energia, Gás)
  consumoMatricula?: string;
  unidadeConsumo?: string;
  diasConsumo?: string;
  totalConsumo?: string;
  codigoInstalacao?: string;
  apropriacoes?: DespesaApropriacaoItem[];
  documentosPendentes?: { descricao: string; idEtiqueta?: string }[];
  arquivos?: any[];
  raw?: Record<string, any>;
}

export interface DespesaRecorrentePendente {
  id: string; // chave única
  idCondominio: string;
  condominioNome: string;
  fornecedor: string;
  idContato?: string;
  cpfCnpjFornecedor?: string;
  contaContabil: string;
  descricaoConta: string;
  complemento: string;
  tipoRecorrencia: 'recorrente_fixa' | 'recorrente_variavel' | 'sindico';
  diaVencimentoPrevisto: number; // Ex: 10
  dataVencimentoSugerida: string; // YYYY-MM-DD
  competenciaMesAno: string; // YYYY-MM
  ultimoValor: number;
  ultimoVencimento?: string;
  ultimaDataDespesa?: string;
  ultimaFormaPagamento?: string;
  ultimaContaBancaria?: string;
  ultimoTipoDocumento?: string;
  consumoMatricula?: string;
  unidadeConsumo?: string;
  totalConsumo?: string;
  diasConsumo?: string;
  codigoInstalacao?: string;
  status: 'nao_lancada' | 'ja_lancada';
  despesaLancadaNoPeriodo?: DespesaItem;
  ultimaDespesaRaw?: DespesaItem | Record<string, any>;
}

export type RecorrenciaControleTipo = 'recorrente_fixa' | 'recorrente_variavel';
export type RecorrenciaControleAcao = 'recorrente_fixa' | 'recorrente_variavel' | 'extraordinaria';

export interface RecorrenciaLinkedDespesa {
  idDespesa: string;
  idParcela?: string;
  vencimento?: string; // YYYY-MM-DD
  tipoRecorrencia: RecorrenciaControleTipo;
  valor: number;
  origem: 'pendente' | 'lancada' | 'projecao_futura';
  raw?: Record<string, any>;
}

export interface RecorrenciaControleItem {
  uid: string;
  idDespesa: string;
  idParcela?: string;
  idCondominio: string;
  condominioNome: string;
  fornecedor: string;
  fornecedorKey: string;
  cpfCnpj?: string;
  contaContabil: string;
  descricaoConta: string;
  complemento: string;
  tipoRecorrencia: RecorrenciaControleTipo;
  diaVencimento: number;
  valor: number;
  origemNoMes: 'pendente' | 'lancada';
  canMutate: boolean;
  blockedReason?: string;
  linkedDespesas: RecorrenciaLinkedDespesa[];
  raw?: Record<string, any>;
}

export interface LiquidacaoDiariaItem {
  uid: string;
  idCondominio: string;
  condominioNome: string;
  idDespesa: string;
  idParcela?: string;
  fornecedor: string;
  descricao: string;
  contaContabil: string;
  descricaoConta?: string;
  numeroDocumento?: string;
  vencimento: string; // YYYY-MM-DD
  valor: number;
  valorOriginal?: number;
  valorDesconto?: number;
  valorJuros?: number;
  valorMulta?: number;
  formaPagamento?: string;
  idContaBancaria?: string;
  descricaoContaBancaria?: string;
  numeroCheque?: string;
  isAtrasada: boolean;
  diasAtraso: number;
  isRolloverNaoUtil?: boolean;
  rolloverLabel?: string;
  canLiquidate: boolean;
  blockedReason?: string;
  despesa: DespesaItem;
}

export interface LiquidacaoDiariaOverride {
  valorDesconto?: number;
  valorJuros?: number;
  valorMulta?: number;
  formaPagamento?: string;
  idContaBancaria?: string;
  numeroCheque?: string;
}

export interface PrefillRecurrentData {
  idCondominio: string;
  condominioNome?: string;
  fornecedor: string;
  idContato?: string;
  cpfCnpjFornecedor?: string;
  contaContabil: string;
  descricaoConta?: string;
  complemento: string;
  tipoRecorrencia: TipoRecorrencia;
  valorSugerido: number;
  vencimentoSugerido: string; // YYYY-MM-DD
  dataDocumentoSugerida?: string; // YYYY-MM-DD
  formaPagamentoId?: string;
  idContaBancaria?: string;
  consumoMatricula?: string;
  unidadeConsumo?: string;
  diasConsumo?: string;
  totalConsumo?: string;
  codigoInstalacao?: string;
  tipoDocumentoId?: string;
  numeroDocumento?: string;
  observacao?: string;
  idGrupoSaldo?: string;
  grupoSaldo?: string;
  prefillMode?: 'recurrent' | 'duplicate';
  apropriacoes?: Array<{
    contaContabil: string;
    descricaoConta?: string;
    complemento?: string;
    valor: number;
    idGrupoSaldo?: string;
    grupoSaldo?: string;
  }>;
  retencoes?: Array<{
    imposto: string;
    valor: number;
    reter: boolean;
    complemento?: string;
    vencimento?: string;
  }>;
  classificacaoTributaria?: string;
  servicoPrestado?: string;
  naturezaRendimento?: string;
  // Rastreamento cirúrgico da ocorrência recorrente de origem (para dar baixa apenas neste item após salvar)
  sourceRecurrentId?: string;
  sourceRecurrentKey?: string;
  sourceCompetencia?: string;
}

export interface ExpenseCreatedCallbackOptions {
  keepOpen?: boolean;
  launchedRecurrentKey?: string;
  launchedRecurrentId?: string;
  launchedCondominioId?: string;
  launchedFornecedor?: string;
  launchedCompetencia?: string;
  createdDespesaId?: string;
}

export interface ExpenseFormData {
  idCondominio: string;
  idPlanoMacro: string;
  idPlanoContas: string;
  fornecedor: string;
  descricao: string;
  valor: number;
  vencimento: string; // YYYY-MM-DD
  dataDespesa: string; // YYYY-MM-DD
  formaPagamento: string;
  tipoDocumentoId?: string; // ID_TIPO_DOC
  tipoRecorrencia: TipoRecorrencia;
  numeroDocumento?: string;
}

export const FORMAS_PAGAMENTO: { id: string; nome: string; badge?: string }[] = [
  { id: '0', nome: 'Boleto', badge: 'Boleto' },
  { id: '1', nome: 'Cheque', badge: 'Cheque' },
  { id: '2', nome: 'Dinheiro', badge: 'Dinheiro' },
  { id: '3', nome: 'Cartão de crédito', badge: 'Crédito' },
  { id: '4', nome: 'Cartão de débito', badge: 'Débito' },
  { id: '7', nome: 'Débito automático', badge: 'Débito Aut.' },
  { id: '8', nome: 'Trans. bancária', badge: 'Transf.' },
  { id: '9', nome: 'Doc/Ted', badge: 'DOC/TED' },
  { id: '10', nome: 'Outros', badge: 'Outros' },
  { id: '11', nome: 'Tributo sem código de barras', badge: 'Tributo s/ Cód.' },
  { id: '12', nome: 'Pix', badge: 'Pix' },
  { id: '13', nome: 'DCTFWeb', badge: 'DCTFWeb' },
  { id: '14', nome: 'Pix Copia e Cola', badge: 'Pix Copia e Cola' },
];

export function getFormaPagamentoNome(id: string): string {
  if (!id) return 'Boleto';
  const item = (FORMAS_PAGAMENTO || []).find((f) => f.id === String(id));
  return item ? item.nome : `Forma ${id}`;
}

// Tipos de Documento segundo a API oficial da Superlógica (ID_TIPO_DOC)
export const TIPOS_DOCUMENTO: { id: string; nome: string; badge?: string }[] = [
  { id: '1', nome: 'Nota Fiscal', badge: 'NF' },
  { id: '2', nome: 'Imposto', badge: 'Imposto' },
  { id: '3', nome: 'Fatura', badge: 'Fatura' },
  { id: '4', nome: 'Recibo', badge: 'Recibo' },
  { id: '5', nome: 'Cupom Fiscal', badge: 'Cupom' },
  { id: '7', nome: 'Folha de pagamento', badge: 'Folha' },
  { id: '8', nome: 'Apólice', badge: 'Apólice' },
  { id: '9', nome: 'DANFE', badge: 'DANFE' },
  { id: '6', nome: 'Outros', badge: 'Outros' },
];

export function getTipoDocumentoNome(id: string): string {
  if (!id) return 'Nota Fiscal';
  const item = (TIPOS_DOCUMENTO || []).find((t) => t.id === String(id));
  return item ? item.nome : `Tipo ${id}`;
}

export function resolveTipoDocumentoId(
  idOuNome?: string | number | null
): string | undefined {
  const raw = String(idOuNome ?? '').trim();
  if (!raw || raw === '0') return undefined;

  const byId = (TIPOS_DOCUMENTO || []).find((t) => t.id === raw);
  if (byId) return byId.id;

  const norm = raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  const byExactName = (TIPOS_DOCUMENTO || []).find(
    (t) =>
      t.nome
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '') === norm
  );
  if (byExactName) return byExactName.id;

  if (norm.includes('danfe')) return '9';
  if (norm.includes('apolice')) return '8';
  if (norm.includes('folha')) return '7';
  if (norm.includes('cupom')) return '5';
  if (norm.includes('recibo')) return '4';
  if (norm.includes('fatura')) return '3';
  if (norm.includes('imposto') || norm.includes('guia') || norm.includes('darf') || norm.includes('gps')) return '2';
  if (norm.includes('nota') || norm === 'nf' || norm === 'nfe' || norm === 'nfse') return '1';
  if (norm.includes('outro')) return '6';

  return undefined;
}

// Grupos de Saldo oficiais da Superlógica Condor (ID_GRUPOSALDO_GS / ST_NOMEGRUPOSALDO_GS)
export const GRUPOS_SALDO: { id: string; nome: string; label: string }[] = [
  { id: '1', nome: 'Ordinário', label: 'Ordinário' },
  { id: '2', nome: 'Extraordinário', label: 'Extraordinário' },
  { id: '3', nome: 'Fundo de Reserva', label: 'Fundo de Reserva' },
];

export function resolveGrupoSaldo(
  idOuNome?: string | number | null
): { id: string; nome: string; label: string } {
  const raw = String(idOuNome ?? '').trim();
  if (!raw || raw === '1') return GRUPOS_SALDO[0];
  if (raw === '2') return GRUPOS_SALDO[1];
  if (raw === '3') return GRUPOS_SALDO[2];

  const norm = raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  if (norm.includes('reserva') || norm.includes('fundo')) {
    return GRUPOS_SALDO[2];
  }
  if (norm.includes('extra') || norm.includes('taxa')) {
    return GRUPOS_SALDO[1];
  }
  return GRUPOS_SALDO[0];
}

export interface FavorecidoItem {
  id: string; // ID_CONTATO_CON
  idCondominio?: string; // ID_CONDOMINIO_COND
  nome: string; // ST_NOME_CON
  fantasia?: string; // ST_FANTASIA_CON
  cpfCnpj?: string; // ST_CPF_CON
  rg?: string; // ST_RG_CON
  orgaoEmissor?: string; // ST_ORGAOEMISSOR_CON
  inscricaoMunicipal?: string; // ST_INSCRICAOMUNICIPAL_CON
  inss?: string; // ST_INSS_CON
  telefone?: string; // ST_TELEFONE_CON
  celular?: string; // ST_FAX_CON
  email?: string; // ST_EMAIL_CON
  cep?: string; // ST_CEP_CON
  endereco?: string; // ST_ENDERECO_CON
  numero?: string; // ST_NUMEROENDERECO_CON
  complemento?: string; // ST_COMPLEMENTO_CON
  bairro?: string; // ST_BAIRRO_CON
  cidade?: string; // ST_CIDADE_CON
  estado?: string; // ST_ESTADO_CON
  tipoContato?: string; // ID_TIPOCONTATO_TCON: 0 = Fornecedor | 1 = Condômino | 2 = Outros
  formaPagamentoId?: string; // ID_FORMA_PAG
  banco?: string; // ST_BANCO_CON
  agencia?: string; // ST_AGENCIA_CON
  conta?: string; // ST_CONTABANCARIA_CON
  tipoConta?: string; // FL_TIPOCONTA_CON: 0 = Corrente | 1 = Poupança
  operacao?: string; // ST_OPERACAO_CON
  chavePix?: string; // FAVORECIDO_PIX[0][ST_CHAVE_PIX]
  tipoChavePix?: string; // FAVORECIDO_PIX[0][FL_TIPOCHAVE_PIX]: 0=Nenhuma|1=CPF|2=CNPJ|3=Celular|4=Email|5=Aleatória
  raw?: Record<string, any>;
}

export interface FavorecidoFormData {
  idCondominio: string;
  idContato?: string;
  nome: string;
  fantasia?: string;
  cpfCnpj?: string;
  rg?: string;
  orgaoEmissor?: string;
  inscricaoMunicipal?: string;
  inss?: string;
  telefone?: string;
  celular?: string;
  email?: string;
  cep?: string;
  endereco?: string;
  numero?: string;
  complemento?: string;
  bairro?: string;
  cidade?: string;
  estado?: string;
  tipoContato?: string;
  formaPagamentoId?: string;
  banco?: string;
  agencia?: string;
  conta?: string;
  tipoConta?: string;
  operacao?: string;
  chavePix?: string;
  tipoChavePix?: string;
}

export interface ImpostoItem {
  id: string; // ID_RV2_COD_IMP / id_imposto
  nome: string; // ST_RV2_NOME_IMP
  aliquota?: number;
  tipo?: string;
  raw?: Record<string, any>;
}

export type GrupoSaldoRelatorio = 'fundo_reserva' | 'extraordinario';

export interface RelatorioFundoReservaItem {
  idCondominio: string;
  condominioNome: string;
  cnpj?: string;
  mesSelecionado: string; // YYYY-MM ou MM/YYYY
  grupoSaldo: GrupoSaldoRelatorio;
  grupoSaldoNome: string;
  valorTotalArrecadado: number;
  itensDetalhados?: any[];
}

