export type TipoPadraoXml = 'nfse_nacional' | 'nfse_abrasf' | 'nfe_servico';

export interface NotaEndereco {
  logradouro?: string;
  numero?: string;
  complemento?: string;
  bairro?: string;
  municipio?: string;
  codigoMunicipio?: string;
  uf?: string;
  cep?: string;
}

export interface NotaParticipante {
  cnpjCpf: string;
  razaoSocial: string;
  nomeFantasia?: string;
  inscricaoMunicipal?: string;
  inscricaoEstadual?: string;
  telefone?: string;
  email?: string;
  endereco: NotaEndereco;
  optanteSimplesNacional?: string;
  regimeApuracaoSn?: string;
  regimeEspecialTributacao?: string;
}

export interface NotaItemServicoProduto {
  codigo: string;
  descricao: string;
  ncm?: string;
  cst?: string;
  cfop?: string;
  unidade?: string;
  quantidade: number;
  valorUnitario: number;
  valorTotal: number;
  baseCalculo?: number;
  valorImposto?: number;
  aliquota?: number;
}

export interface NotaDuplicata {
  numero: string;
  vencimento: string;
  valor: number;
}

export interface NotaIbsCbsDetalhes {
  cst?: string;
  cClassTrib?: string;
  cIndOp?: string;
  cLocalidadeIncid?: string;
  xLocalidadeIncid?: string;
  ufIncid?: string;
  exclusoesReducoesBc: number;
  baseCalculo: number;
  pRedAliqUF: number;
  pRedAliqMun: number;
  pRedAliqCBS: number;
  pIBSUF: number;
  pIBSMun: number;
  pAliqEfetMun: number;
  vIBSMun: number;
  pAliqEfetUF: number;
  vIBSUF: number;
  vIBSTot: number;
  pCBS: number;
  pAliqEfetCBS: number;
  vCBS: number;
  vTotalIbsCbs: number;
  vLiquidoComIbsCbs: number;
}

export interface NotaFiscalEstruturada {
  tipoPadrao: TipoPadraoXml;
  modeloDocumento?: string; // '55' para NF-e, 'NFSE' para NFS-e
  numero: string;
  serie: string;
  numeroDpsRps?: string;
  serieDpsRps?: string;
  dataEmissao: string; // YYYY-MM-DD
  dataHoraEmissao?: string; // ISO ou formatado
  dataHoraEmissaoNfse?: string; // dhProc (emissão definitiva da NFS-e)
  dataHoraEmissaoDps?: string; // dhEmi (emissão da DPS)
  dataCompetenciaCompleta?: string; // YYYY-MM-DD (dCompet)
  competencia?: string; // YYYY-MM ou MM/AAAA
  chaveAcesso?: string; // 50 dígitos (NFS-e Nacional) ou 44 dígitos (NF-e)
  codigoVerificacao?: string;
  protocoloAutorizacao?: string;
  dataAutorizacao?: string;
  ambienteGerador?: string; // Prefeitura | Sefin Nacional
  ambiente?: string; // Produção | Homologação
  emitenteTipo?: string; // Prestador | Tomador | Intermediário
  situacaoNfse?: string; // NFS-e Gerada | Substituída | Cancelada
  finalidadeNfse?: string; // NFS-e regular
  naturezaOperacao?: string;
  tipoOperacaoNfe?: string; // '0' Entrada, '1' Saída
  municipioGerador?: string;
  codigoMunicipioGerador?: string;
  ufGerador?: string;
  municipioPrestacao?: string;
  ufPrestacao?: string;
  urlVerificacao?: string;

  prestador: NotaParticipante;
  tomador: NotaParticipante;
  destinatario?: NotaParticipante | null;
  intermediario?: NotaParticipante | null;

  // Serviço (NFS-e)
  codigoTributacaoNacional?: string;
  descricaoTributacaoNacional?: string;
  itemListaServico?: string;
  codigoTributacaoMunicipio?: string;
  codigoNbs?: string;
  discriminacao: string;
  outrasInformacoes?: string;
  infAdicTribMun?: string;
  totaisAproximadosTributos?: {
    pFed?: number;
    pEst?: number;
    pMun?: number;
  };

  // Tributação Municipal detalhada (DANFSe v2.0)
  tipoTributacaoIss?: string;
  municipioIncidenciaIss?: string;
  ufIncidenciaIss?: string;
  regimeEspecialTributacao?: string;
  tipoImunidadeIss?: string;
  suspensaoExigibilidadeIss?: string;
  numeroProcessoSuspensao?: string;
  beneficioMunicipal?: string;
  calculoBeneficioMunicipal?: string;
  retencaoIssLabel?: string;

  // Tributação Federal detalhada (DANFSe v2.0)
  valorContribSociaisRetidas?: number;
  descricaoContribSociaisRetidas?: string;
  pisDebitoProprio?: number;
  cofinsDebitoProprio?: number;

  // Bloco completo IBS / CBS (Reforma Tributária — DANFSe v2.0)
  ibscbs?: NotaIbsCbsDetalhes;

  // Cancelamento oficial (ADN / ABRASF / SEFAZ)
  cancelada?: boolean;
  canceladaEm?: string;
  motivoCancelamento?: string;
  codigoEventoCancelamento?: string;
  protocoloCancelamento?: string;

  // Itens detalhados (NF-e 55)
  itens?: NotaItemServicoProduto[];
  duplicatas?: NotaDuplicata[];

  // Valores e Tributos
  valores: {
    valorServicos: number;
    valorProdutos?: number;
    valorDeducoes: number;
    valorDescontoIncondicionado: number;
    valorDescontoCondicionado: number;
    baseCalculoIss: number;
    aliquotaIss: number;
    valorIss: number;
    issRetido: boolean;
    valorPis: number;
    valorCofins: number;
    valorInss: number;
    valorIr: number;
    valorCsll: number;
    outrasRetencoes: number;
    valorTotalRetencoes: number;
    valorLiquido: number;
    valorTotalNota: number;
    // ICMS / IPI / Frete (para NF-e conjugada)
    baseCalculoIcms?: number;
    valorIcms?: number;
    baseCalculoIcmsSt?: number;
    valorIcmsSt?: number;
    valorFrete?: number;
    valorSeguro?: number;
    valorOutrasDespesas?: number;
    valorIpi?: number;
    // Reforma tributária (resumo)
    valorIbs?: number;
    valorCbs?: number;
  };
}

export type StatusNotaFiscal = 'ativa' | 'cancelada';

export interface RepositorioNotaResumo {
  id: string;
  id_condominio: string | null;
  condominio_nome: string | null;
  cnpj_tomador: string;
  tomador_nome: string;
  mes_emissao: string; // YYYY-MM
  data_emissao: string; // YYYY-MM-DD
  numero_nota: string;
  serie: string;
  tipo_padrao: TipoPadraoXml;
  chave_acesso: string | null;
  codigo_verificacao: string | null;
  prestador_cnpj_cpf: string;
  prestador_nome: string;
  valor_servicos: number;
  valor_retencoes: number;
  valor_liquido: number;
  discriminacao_resumo: string;
  chave_deduplicacao: string;
  nome_arquivo_original: string;
  tamanho_xml_bytes: number;
  tamanho_comprimido_bytes: number;
  status_nota: StatusNotaFiscal;
  cancelada_em?: string | null;
  motivo_cancelamento?: string | null;
  codigo_evento_cancelamento?: string | null;
  protocolo_cancelamento?: string | null;
  criado_por_email: string | null;
  created_at: string;
  updated_at: string;
}

export function getCodigoEventoCancelamentoLabel(code?: string | null): string {
  switch ((code || '').toLowerCase()) {
    case 'e101101':
      return 'Cancelamento de NFS-e (e101101)';
    case 'e105102':
      return 'Cancelamento por Substituição (e105102)';
    case 'e105104':
      return 'Cancelamento Deferido por Análise Fiscal (e105104)';
    case 'e305101':
      return 'Cancelamento por Ofício (e305101)';
    case '101':
    case '110111':
      return 'Cancelamento de NF-e homologado na SEFAZ';
    case '151':
    case '110112':
      return 'Cancelamento de NF-e fora de prazo / por substituição';
    default:
      return code ? `Evento ${code}` : 'Cancelamento confirmado';
  }
}

export interface RepositorioNotaPayload {
  nota_id: string;
  compressao: 'gzip' | 'plain';
  xml_payload_base64: string;
  dados_fiscais: NotaFiscalEstruturada;
}

export interface ParsedXmlNotaCandidate {
  fileName: string;
  rawXml: string;
  nota: NotaFiscalEstruturada;
  chaveDeduplicacao: string;
  mesEmissao: string;
  discriminacaoResumo: string;
}

export interface ParsedXmlCancellationEvent {
  fileName: string;
  chaveAcesso: string;
  codigoEvento: string;
  canceladaEm?: string;
  motivoCancelamento?: string;
  protocoloCancelamento?: string;
}

export type ImportItemStatus = 'imported' | 'updated_cancelled' | 'duplicate' | 'unlinked' | 'error';

export interface ImportItemDetail {
  fileName: string;
  status: ImportItemStatus;
  notaId?: string;
  numeroNota?: string;
  prestadorNome?: string;
  condominioId?: string | null;
  condominioNome?: string | null;
  cnpjTomador?: string;
  mesEmissao?: string;
  valorServicos?: number;
  tipoPadrao?: TipoPadraoXml;
  reason?: string;
}

export interface ImportBatchResult {
  totalFiles: number;
  totalNotesFound: number;
  importedCount: number;
  updatedCancelledCount: number;
  duplicateCount: number;
  unlinkedCount: number;
  errorCount: number;
  byCondominio: Array<{
    condominioId: string | null;
    condominioNome: string;
    count: number;
    totalValor: number;
  }>;
  items: ImportItemDetail[];
}

export function getTipoPadraoLabel(tipo: TipoPadraoXml): string {
  switch (tipo) {
    case 'nfse_nacional':
      return 'NFS-e Nacional';
    case 'nfse_abrasf':
      return 'NFS-e ABRASF';
    case 'nfe_servico':
      return 'NF-e (Mod. 55)';
    default:
      return 'NFS-e';
  }
}
