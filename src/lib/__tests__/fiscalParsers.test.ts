import { describe, it, expect } from 'vitest';
import {
  parseMoedaBr,
  normalizarPeriodoApuracao,
  isReferenciaDecimoTerceiro,
  detectarDuplicidadesCondominio,
} from '../darfParser';
import {
  calcularApropriacoesFgts,
  calcularVencimentoPadraoFgts,
  isCondominioAtivo,
  type FgtsDocumento,
} from '../fgtsParser';
import {
  onlyDigits,
  formatCnpjCpf,
  parseDecimal,
  isValidCnpj,
  extractCondominioCnpj,
  buildCondominioCnpjMap,
  compressXmlString,
  decompressXmlString,
} from '../xmlNotaParser';

describe('darfParser — normalização, 13º e detecção de duplicidades', () => {
  it('converte moeda brasileira e normaliza período de apuração', () => {
    expect(parseMoedaBr('R$ 8.275,81')).toBe(8275.81);
    expect(parseMoedaBr('250,47')).toBe(250.47);
    expect(parseMoedaBr('')).toBe(0);

    expect(normalizarPeriodoApuracao('agosto/2026')).toBe('08/2026');
    expect(normalizarPeriodoApuracao('março/2026')).toBe('03/2026');
    expect(normalizarPeriodoApuracao('13º Salário/2026')).toBe('13º/2026');
    expect(isReferenciaDecimoTerceiro('13/2026')).toBe(true);
    expect(isReferenciaDecimoTerceiro('12/2026')).toBe(false);
  });

  it('detecta documentos duplicados para o mesmo condomínio mesmo com nomes de arquivo distintos', () => {
    const analise = detectarDuplicidadesCondominio([
      {
        id: 'doc-1',
        nomeArquivo: 'guia_a.pdf',
        condominioSugeridoId: '10',
        condominioSugeridoNome: 'Condomínio Exemplo A',
        cadastradoNoSuperlogica: true,
        periodoApuracao: '08/2026',
        valorTotal: 1250.4,
        codigoBarras: '85850000001250400000000000000000000000000000',
      },
      {
        id: 'doc-2',
        nomeArquivo: 'guia_a_copia.pdf',
        condominioSugeridoId: '10',
        condominioSugeridoNome: 'Condomínio Exemplo A',
        cadastradoNoSuperlogica: true,
        periodoApuracao: '08/2026',
        valorTotal: 1250.4,
        codigoBarras: '85850000001250400000000000000000000000000000',
      },
      {
        id: 'doc-3',
        nomeArquivo: 'guia_b.pdf',
        condominioSugeridoId: '20',
        condominioSugeridoNome: 'Condomínio Exemplo B',
        cadastradoNoSuperlogica: true,
        periodoApuracao: '08/2026',
        valorTotal: 500,
      },
    ]);

    expect(analise.totalCondominiosDuplicados).toBe(1);
    expect(analise.totalDocumentosEmDuplicidade).toBe(2);
    expect(analise.grupos[0].documentoIdenticoProvavel).toBe(true);
    expect(analise.docIdParaGrupo.has('doc-1')).toBe(true);
    expect(analise.docIdParaGrupo.has('doc-3')).toBe(false);
  });
});

describe('fgtsParser — apropriações contábeis, vencimento e status de condomínio', () => {
  const baseDoc: FgtsDocumento = {
    id: 'fgts-1',
    nomeArquivo: 'gfd_exemplo.pdf',
    tamanhoBytes: 1024,
    numPaginas: 1,
    cnpj: '11.222.333/0001-81',
    cnpjLimpo: '11222333000181',
    razaoSocial: 'CONDOMINIO EXEMPLO',
    periodoApuracao: '09/2026',
    dataVencimento: '20/10/2026',
    dataEmissao: '08/10/2026',
    numeroGuia: '123456',
    valorTotal: 2500,
    valorFgts: 2000,
    valorConsignado: 500,
    temConsignado: true,
    itens: [],
    status: 'valido',
    mensagemStatus: 'OK',
    criadoEm: '2026-10-08T12:00:00Z',
  };

  it('divide apropriação entre 2.1.6 FGTS e 2.1.8 Empréstimos Consignados quando houver consignado', () => {
    const apropriacoes = calcularApropriacoesFgts(baseDoc);
    expect(apropriacoes).toHaveLength(2);
    expect(apropriacoes[0]).toMatchObject({ codigoConta: '2.1.6', valor: 2000, complemento: '09/2026' });
    expect(apropriacoes[1]).toMatchObject({ codigoConta: '2.1.8', valor: 500, complemento: '09/2026' });
  });

  it('lança integralmente em 2.1.6 FGTS quando não houver consignado', () => {
    const apropriacoes = calcularApropriacoesFgts({
      ...baseDoc,
      valorTotal: 1800,
      valorFgts: 1800,
      valorConsignado: 0,
      temConsignado: false,
    });
    expect(apropriacoes).toHaveLength(1);
    expect(apropriacoes[0]).toMatchObject({ codigoConta: '2.1.6', valor: 1800 });
  });

  it('calcula vencimento padrão do FGTS Digital (inclusive 12º e 13º)', () => {
    expect(calcularVencimentoPadraoFgts('09/2026')).toBe('20/10/2026');
    expect(calcularVencimentoPadraoFgts('12/2026')).toBe('20/01/2027');
    expect(calcularVencimentoPadraoFgts('13º/2026')).toBe('20/01/2027');
  });

  it('identifica condomínios inativos corretamente', () => {
    expect(isCondominioAtivo({ id: '1', nome: 'Ativo', ativo: true })).toBe(true);
    expect(isCondominioAtivo({ id: '2', nome: 'Inativo', ativo: false })).toBe(false);
    expect(isCondominioAtivo({ id: '3', nome: 'Raw Inativo', raw: { FL_ATIVO_COND: '0' } })).toBe(false);
  });
});

describe('xmlNotaParser — utilitários fiscais, CNPJ e compressão', () => {
  it('valida dígitos verificadores de CNPJ e formata CNPJ/CPF', () => {
    expect(isValidCnpj('11.222.333/0001-81')).toBe(true);
    expect(isValidCnpj('11.222.333/0001-80')).toBe(false);
    expect(isValidCnpj('00.000.000/0000-00')).toBe(false);

    expect(onlyDigits('11.222.333/0001-81')).toBe('11222333000181');
    expect(formatCnpjCpf('11222333000181')).toBe('11.222.333/0001-81');
    expect(formatCnpjCpf('12345678901')).toBe('123.456.789-01');
  });

  it('converte valores decimais tanto em formato XML (ponto) quanto BR (vírgula)', () => {
    expect(parseDecimal('1234.56')).toBe(1234.56);
    expect(parseDecimal('1.234,56')).toBe(1234.56);
    expect(parseDecimal('450,90')).toBe(450.9);
    expect(parseDecimal('')).toBe(0);
  });

  it('mapeia condomínios ativos por CNPJ ignorando item sintético -1', () => {
    const conds = [
      { id: '-1', nome: 'Todos', cnpj: '11.222.333/0001-81' },
      { id: '15', nome: 'Residencial Alpha', raw: { st_cpf_cond: '11.222.333/0001-81' } },
    ];
    expect(extractCondominioCnpj(conds[1])).toBe('11222333000181');
    const map = buildCondominioCnpjMap(conds);
    expect(map.size).toBe(1);
    expect(map.get('11222333000181')?.id).toBe('15');
  });

  it('comprime e descomprime XML sem perda de conteúdo', async () => {
    const sampleXml = '<NFSe><infNFSe><nNFSe>12345</nNFSe><xDescServ>Manutenção predial</xDescServ></infNFSe></NFSe>';
    const compressed = await compressXmlString(sampleXml);
    const restored = await decompressXmlString(compressed.base64, compressed.compressao);
    expect(restored).toBe(sampleXml);
  });
});
