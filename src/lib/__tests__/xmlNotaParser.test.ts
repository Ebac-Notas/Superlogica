// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import {
  parseXmlFileToCandidates,
  parseXmlCancellationEvents,
  buildCondominioCnpjMap,
  buildDeduplicationKey,
  onlyDigits,
  isValidCnpj,
} from '../xmlNotaParser';
import type { CondominioItem } from '../../types';

const CHAVE_NFSE_NACIONAL = '35503082211222333000181000000000012326031234567890';
const CHAVE_NFE_55 = '35260311222333000181550010000045671000045678';

const XML_NFSE_NACIONAL = `<?xml version="1.0" encoding="UTF-8"?>
<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.00">
  <infNFSe Id="NFS${CHAVE_NFSE_NACIONAL}">
    <xLocEmi>Sao Paulo</xLocEmi>
    <nNFSe>123</nNFSe>
    <dhProc>2026-04-02T10:30:00-03:00</dhProc>
    <emit>
      <CNPJ>11222333000181</CNPJ>
      <xNome>ALPHA SERVICOS PREDIAIS LTDA</xNome>
      <enderNac>
        <xLgr>Av Paulista</xLgr>
        <nro>1000</nro>
        <xBairro>Bela Vista</xBairro>
        <UF>SP</UF>
        <CEP>01310100</CEP>
      </enderNac>
    </emit>
    <valores>
      <vBC>5000.00</vBC>
      <pAliqAplic>5.00</pAliqAplic>
      <vISSQN>250.00</vISSQN>
      <vLiq>4285.00</vLiq>
    </valores>
    <DPS versao="1.00">
      <infDPS Id="DPS3550308221122233300018100001000000000000123">
        <dhEmi>2026-04-02T10:25:00-03:00</dhEmi>
        <dCompet>2026-03-01</dCompet>
        <serie>1</serie>
        <nDPS>123</nDPS>
        <toma>
          <CNPJ>11444777000161</CNPJ>
          <xNome>CONDOMINIO EDIFICIO HORIZONTE</xNome>
        </toma>
        <serv>
          <cServ>
            <cTribNac>070201</cTribNac>
            <xDescServ>Manutencao preventiva de elevadores referente a 03/2026</xDescServ>
          </cServ>
        </serv>
        <valores>
          <vServPrest>
            <vServ>5000.00</vServ>
          </vServPrest>
          <trib>
            <tribMun>
              <tpRetISSQN>2</tpRetISSQN>
              <vISSQN>250.00</vISSQN>
            </tribMun>
            <tribFed>
              <piscofins>
                <vPis>32.50</vPis>
                <vCofins>150.00</vCofins>
                <tpRetPisCofins>1</tpRetPisCofins>
              </piscofins>
              <vRetCP>550.00</vRetCP>
              <vRetIRRF>75.00</vRetIRRF>
              <vRetCSLL>50.00</vRetCSLL>
            </tribFed>
          </trib>
        </valores>
      </infDPS>
    </DPS>
  </infNFSe>
</NFSe>`;

const XML_NFSE_ABRASF_CANCELADA = `<?xml version="1.0" encoding="UTF-8"?>
<CompNfse xmlns="http://www.abrasf.org.br/nfse.xsd">
  <Nfse>
    <InfNfse>
      <Numero>8841</Numero>
      <CodigoVerificacao>ABCD1234</CodigoVerificacao>
      <DataEmissao>2026-03-18T14:20:00</DataEmissao>
      <Competencia>2026-03-01</Competencia>
      <ValoresNfse>
        <BaseCalculo>1200.00</BaseCalculo>
        <Aliquota>2.00</Aliquota>
        <ValorIss>24.00</ValorIss>
        <ValorLiquidoNfse>1176.00</ValorLiquidoNfse>
      </ValoresNfse>
      <PrestadorServico>
        <IdentificacaoPrestador>
          <CpfCnpj><Cnpj>11222333000181</Cnpj></CpfCnpj>
        </IdentificacaoPrestador>
        <RazaoSocial>BETA CONSERVADORA LTDA</RazaoSocial>
      </PrestadorServico>
      <DeclaracaoPrestacaoServico>
        <InfDeclaracaoPrestacaoServico>
          <Competencia>2026-03-01</Competencia>
          <Servico>
            <Valores>
              <ValorServicos>1200.00</ValorServicos>
              <ValorIss>24.00</ValorIss>
              <IssRetido>1</IssRetido>
              <ValorLiquidoNfse>1176.00</ValorLiquidoNfse>
            </Valores>
            <Discriminacao>Limpeza tecnica de reservatorio superior</Discriminacao>
          </Servico>
          <Tomador>
            <IdentificacaoTomador>
              <CpfCnpj><Cnpj>11444777000161</Cnpj></CpfCnpj>
            </IdentificacaoTomador>
            <RazaoSocial>CONDOMINIO EDIFICIO HORIZONTE</RazaoSocial>
          </Tomador>
        </InfDeclaracaoPrestacaoServico>
      </DeclaracaoPrestacaoServico>
    </InfNfse>
  </Nfse>
  <NfseCancelamento>
    <Confirmacao>
      <DataHora>2026-03-20T09:15:00</DataHora>
    </Confirmacao>
  </NfseCancelamento>
</CompNfse>`;

const XML_NFE_55 = `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">
  <NFe>
    <infNFe Id="NFe${CHAVE_NFE_55}" versao="4.00">
      <ide>
        <mod>55</mod>
        <serie>1</serie>
        <nNF>4567</nNF>
        <dhEmi>2026-03-22T11:00:00-03:00</dhEmi>
      </ide>
      <emit>
        <CNPJ>11222333000181</CNPJ>
        <xNome>GAMMA MATERIAIS ELETRICOS LTDA</xNome>
      </emit>
      <dest>
        <CNPJ>11444777000161</CNPJ>
        <xNome>CONDOMINIO EDIFICIO HORIZONTE</xNome>
      </dest>
      <det nItem="1">
        <prod>
          <cProd>LAMP-LED-18W</cProd>
          <xProd>Lampada Tubular LED 18W 6500K</xProd>
          <qCom>50.0000</qCom>
          <uCom>UN</uCom>
          <vUnCom>19.90</vUnCom>
          <vProd>995.00</vProd>
        </prod>
      </det>
      <total>
        <ICMSTot>
          <vProd>995.00</vProd>
          <vNF>995.00</vNF>
        </ICMSTot>
      </total>
    </infNFe>
  </NFe>
  <protNFe versao="4.00">
    <infProt>
      <chNFe>${CHAVE_NFE_55}</chNFe>
      <cStat>100</cStat>
    </infProt>
  </protNFe>
</nfeProc>`;

const XML_EVENTO_CANCELAMENTO_ADN = `<?xml version="1.0" encoding="UTF-8"?>
<evento xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.00">
  <infEvento Id="EVT${CHAVE_NFSE_NACIONAL}101101001">
    <dhProc>2026-04-03T16:40:00-03:00</dhProc>
    <nProt>987654321000</nProt>
    <pedRegEvento versao="1.00">
      <infPedReg>
        <chNFSe>${CHAVE_NFSE_NACIONAL}</chNFSe>
        <dhEvento>2026-04-03T16:39:00-03:00</dhEvento>
        <e101101>
          <xDesc>Cancelamento de NFS-e</xDesc>
          <xMotivo>Erro na emissao da competencia</xMotivo>
        </e101101>
      </infPedReg>
    </pedRegEvento>
  </infEvento>
</evento>`;

const XML_EVENTO_CANCELAMENTO_NFE = `<?xml version="1.0" encoding="UTF-8"?>
<procEventoNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00">
  <evento versao="1.00">
    <infEvento Id="ID110111${CHAVE_NFE_55}01">
      <chNFe>${CHAVE_NFE_55}</chNFe>
      <dhEvento>2026-03-23T08:00:00-03:00</dhEvento>
      <tpEvento>110111</tpEvento>
      <detEvento versao="1.00">
        <xJust>Devolucao integral das mercadorias por avaria</xJust>
      </detEvento>
    </infEvento>
  </evento>
  <retEvento versao="1.00">
    <infEvento>
      <cStat>135</cStat>
      <xMotivo>Evento registrado e vinculado a NF-e</xMotivo>
      <chNFe>${CHAVE_NFE_55}</chNFe>
      <dhRegEvento>2026-03-23T08:00:05-03:00</dhRegEvento>
      <nProt>135260000123456</nProt>
    </infEvento>
  </retEvento>
</procEventoNFe>`;

describe('xmlNotaParser — parsing real de XMLs fiscais (NFS-e Nacional, ABRASF, NF-e 55)', () => {
  it('interpreta NFS-e Nacional com competência retroativa e retenções completas', () => {
    const candidates = parseXmlFileToCandidates('nfse_123.xml', XML_NFSE_NACIONAL);
    expect(candidates).toHaveLength(1);

    const cand = candidates[0];
    expect(cand.nota.tipoPadrao).toBe('nfse_nacional');
    expect(cand.nota.numero).toBe('123');
    // Competência 2026-03 prevalece sobre emissão 2026-04 para agrupamento mensal
    expect(cand.mesEmissao).toBe('2026-03');
    expect(onlyDigits(cand.nota.prestador.cnpjCpf)).toBe('11222333000181');
    expect(onlyDigits(cand.nota.tomador.cnpjCpf)).toBe('11444777000161');
    expect(cand.nota.valores.valorServicos).toBe(5000);
    expect(cand.nota.valores.valorIss).toBe(250);
    expect(cand.nota.valores.valorInss).toBe(550);
    expect(cand.nota.valores.valorIr).toBe(75);
    expect(cand.nota.valores.valorCsll).toBe(50);
    expect(cand.nota.valores.valorPis).toBe(32.5);
    expect(cand.nota.valores.valorCofins).toBe(150);
    expect(cand.chaveDeduplicacao).toBe(buildDeduplicationKey(cand.nota));
    expect(cand.nota.cancelada).toBeFalsy();
  });

  it('interpreta NFS-e ABRASF e detecta bloco NfseCancelamento', () => {
    const candidates = parseXmlFileToCandidates('abrasf_8841.xml', XML_NFSE_ABRASF_CANCELADA);
    expect(candidates).toHaveLength(1);

    const cand = candidates[0];
    expect(cand.nota.tipoPadrao).toBe('nfse_abrasf');
    expect(cand.nota.numero).toBe('8841');
    expect(cand.nota.valores.valorServicos).toBe(1200);
    expect(cand.nota.valores.valorIss).toBe(24);
    expect(cand.nota.cancelada).toBe(true);
    expect(cand.nota.canceladaEm).toContain('2026-03-20');
  });

  it('interpreta NF-e modelo 55 com itens e chave de acesso de 44 dígitos', () => {
    const candidates = parseXmlFileToCandidates('nfe_4567.xml', XML_NFE_55);
    expect(candidates).toHaveLength(1);

    const cand = candidates[0];
    expect(cand.nota.tipoPadrao).toBe('nfe_servico');
    expect(cand.nota.numero).toBe('4567');
    expect(onlyDigits(cand.nota.chaveAcesso)).toBe(CHAVE_NFE_55);
    expect(cand.nota.valores.valorServicos).toBe(995);
    expect(cand.nota.valores.valorLiquido).toBe(995);
    expect(onlyDigits(cand.nota.tomador.cnpjCpf)).toBe('11444777000161');
    expect(cand.discriminacaoResumo).toContain('Lampada Tubular LED');
  });

  it('rejeita XML malformado ou fora dos padrões fiscais com mensagem clara', () => {
    expect(() => parseXmlFileToCandidates('invalido.xml', '<root><nao_fiscal /></root>')).toThrow(
      /não reconhecido/i
    );
    expect(() => parseXmlFileToCandidates('vazio.xml', '   ')).toThrow();
  });
});

describe('xmlNotaParser — eventos de cancelamento e vinculação por CNPJ', () => {
  it('detecta evento oficial de cancelamento ADN NFS-e Nacional (e101101)', () => {
    const events = parseXmlCancellationEvents('cancel_adn.xml', XML_EVENTO_CANCELAMENTO_ADN);
    expect(events).toHaveLength(1);
    expect(events[0].chaveAcesso).toBe(CHAVE_NFSE_NACIONAL);
    expect(events[0].codigoEvento).toBe('e101101');
    expect(events[0].protocoloCancelamento).toBe('987654321000');
    expect(events[0].motivoCancelamento).toContain('Erro na emissao');
  });

  it('detecta evento homologado de cancelamento SEFAZ NF-e (110111 + cStat 135) e ignora rejeitados', () => {
    const events = parseXmlCancellationEvents('cancel_nfe.xml', XML_EVENTO_CANCELAMENTO_NFE);
    expect(events).toHaveLength(1);
    expect(events[0].chaveAcesso).toBe(CHAVE_NFE_55);
    expect(events[0].codigoEvento).toBe('110111');
    expect(events[0].protocoloCancelamento).toBe('135260000123456');

    const rejectedXml = XML_EVENTO_CANCELAMENTO_NFE.replace('<cStat>135</cStat>', '<cStat>573</cStat>');
    expect(parseXmlCancellationEvents('cancel_rejeitado.xml', rejectedXml)).toHaveLength(0);
  });

  it('vincula corretamente condomínios por CNPJ, ignora filtro -1/incompletos e valida dígito verificador', () => {
    const conds: CondominioItem[] = [
      { id: '-1', nome: 'TODOS', cnpj: '11.444.777/0001-61' },
      { id: '10', nome: 'EDIFICIO HORIZONTE', cnpj: '11.444.777/0001-61' },
      { id: '99', nome: 'CONDOMINIO SEM CNPJ COMPLETO', cnpj: '12345' },
    ];
    const map = buildCondominioCnpjMap(conds);
    expect(map.get('11444777000161')?.id).toBe('10');
    expect(map.size).toBe(1);
    expect(isValidCnpj('11.444.777/0001-61')).toBe(true);
    expect(isValidCnpj('00.000.000/0000-00')).toBe(false);
  });
});
