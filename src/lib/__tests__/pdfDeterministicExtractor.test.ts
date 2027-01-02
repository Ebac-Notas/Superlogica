import { describe, it, expect } from 'vitest';
import {
  isValidCpf,
  isValidCnpj,
  decodeFebrabanFatorVencimento,
  validateAndDecodeBoleto47,
  validateAndDecodeConvenio48,
  parseDeterministicInvoice,
  synthesizeRuleFromOperatorConfirmation,
  type PositionalDocumentMap,
  type PositionalLine,
  type PositionalWord,
} from '../pdfDeterministicExtractor';
import type { CondominioItem } from '../../types';
import type { PdfLaunchDraft } from '../pdfInvoiceService';

// Helpers determinísticos para gerar boletos válidos (Módulo 10/11 FEBRABAN) apenas nos testes
function calcMod10(digits: string): number {
  let sum = 0;
  let weight = 2;
  for (let i = digits.length - 1; i >= 0; i--) {
    let prod = parseInt(digits[i], 10) * weight;
    if (prod > 9) prod = Math.floor(prod / 10) + (prod % 10);
    sum += prod;
    weight = weight === 2 ? 1 : 2;
  }
  const rem = sum % 10;
  return rem === 0 ? 0 : 10 - rem;
}

function calcMod11Boleto(barcode43: string): number {
  let sum = 0;
  let weight = 2;
  for (let i = barcode43.length - 1; i >= 0; i--) {
    sum += parseInt(barcode43[i], 10) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const rem = sum % 11;
  const dv = 11 - rem;
  if (dv === 0 || dv === 10 || dv === 11) return 1;
  return dv;
}

function buildValidBoleto47(params: {
  bankCode: string;
  fator: number;
  valorCents: number;
}): string {
  const bank = params.bankCode.padStart(3, '0').slice(0, 3);
  const moeda = '9';
  const fatorStr = String(params.fator).padStart(4, '0');
  const valorStr = String(params.valorCents).padStart(10, '0');
  const campoLivre = '1234567890123456789012345'; // 25 dígitos

  const barcode43 = bank + moeda + fatorStr + valorStr + campoLivre;
  const dvGeral = calcMod11Boleto(barcode43);

  const c1 = bank + moeda + campoLivre.slice(0, 5);
  const dv1 = calcMod10(c1);
  const c2 = campoLivre.slice(5, 15);
  const dv2 = calcMod10(c2);
  const c3 = campoLivre.slice(15, 25);
  const dv3 = calcMod10(c3);

  return `${c1}${dv1}${c2}${dv2}${c3}${dv3}${dvGeral}${fatorStr}${valorStr}`;
}

function buildValidConvenio48Mod10(valorCents: number): string {
  // Prefixo '8' (Arrecadação), segmento '2' (Saneamento), valorRef '6' (valor efetivo + Mod10), dvGeral placeholder '0'
  const valor11 = String(valorCents).padStart(11, '0');
  const bodyWithoutDv = `826${valor11}00012345678901234567890123456`; // 43 dígitos
  const dvGeral = calcMod10(bodyWithoutDv);
  const barcode44 = `826${dvGeral}${bodyWithoutDv.slice(3)}`;

  const blocks = [
    barcode44.slice(0, 11),
    barcode44.slice(11, 22),
    barcode44.slice(22, 33),
    barcode44.slice(33, 44),
  ];
  return blocks.map((b) => `${b}${calcMod10(b)}`).join('');
}

function buildSyntheticDocMap(
  linesText: string[],
  detectedType: PositionalDocumentMap['detectedType'] = 'nota_fiscal'
): PositionalDocumentMap {
  const lines: PositionalLine[] = [];

  linesText.forEach((rawLine, idx) => {
    const y = Number(((idx + 1) / (linesText.length + 2)).toFixed(4));
    const tokens = rawLine.split(/\s+/).filter(Boolean);
    const lineWords: PositionalWord[] = [];
    let cursorX = 0.05;
    for (const token of tokens) {
      const w = Math.min(0.4, Math.max(0.02, token.length * 0.011));
      const word: PositionalWord = {
        page: 1,
        text: token,
        x: Number(cursorX.toFixed(4)),
        y,
        w: Number(w.toFixed(4)),
        h: 0.015,
      };
      lineWords.push(word);
      cursorX = Math.min(0.95, cursorX + w + 0.012);
    }
    const xMin = lineWords.length > 0 ? lineWords[0].x : 0.05;
    const lastWord = lineWords[lineWords.length - 1];
    const xMax = lastWord ? Math.min(1, lastWord.x + lastWord.w) : 0.95;
    lines.push({
      page: 1,
      y,
      xMin,
      xMax,
      text: rawLine,
      normText: rawLine.toLowerCase(),
      words: lineWords,
    });
  });

  const fullText = linesText.join('\n');
  return {
    fileName: 'synthetic_invoice.pdf',
    pageCount: 1,
    ocrPages: [],
    ocrUsed: false,
    lines,
    fullText,
    normFullText: fullText.toLowerCase(),
    detectedType,
    bankCode: '',
    layoutFingerprint: 'synthetic-fp',
    layoutName: 'Synthetic Layout',
    headerKeywords: [],
  };
}

describe('pdfDeterministicExtractor — validadores fiscais e bancários FEBRABAN', () => {
  it('valida CPF e CNPJ por dígito verificador Módulo 11', () => {
    expect(isValidCpf('529.982.247-25')).toBe(true);
    expect(isValidCpf('529.982.247-26')).toBe(false);
    expect(isValidCpf('111.111.111-11')).toBe(false);

    expect(isValidCnpj('11.222.333/0001-81')).toBe(true);
    expect(isValidCnpj('11.444.777/0001-61')).toBe(true);
    expect(isValidCnpj('11.222.333/0001-82')).toBe(false);
    expect(isValidCnpj('00.000.000/0000-00')).toBe(false);
  });

  it('decodifica fator de vencimento FEBRABAN incluindo reinício de ciclo pós-22/02/2025', () => {
    // Ciclo novo (fator 1000 = 22/02/2025)
    expect(decodeFebrabanFatorVencimento(1000, 2025)).toBe('2025-02-22');
    expect(decodeFebrabanFatorVencimento(1010, 2025)).toBe('2025-03-04');
    // Ciclo anterior (fator 9999 = 21/02/2025)
    expect(decodeFebrabanFatorVencimento(9999, 2025)).toBe('2025-02-21');
    // Fatores fora da faixa válida
    expect(decodeFebrabanFatorVencimento(999, 2026)).toBe('');
    expect(decodeFebrabanFatorVencimento(10000, 2026)).toBe('');
  });

  it('valida e decodifica linha digitável de boleto bancário (47 dígitos) e rejeita adulteração', () => {
    const valid47 = buildValidBoleto47({
      bankCode: '341',
      fator: 1010, // 2025-03-04
      valorCents: 185075, // R$ 1.850,75
    });

    const decoded = validateAndDecodeBoleto47(valid47, 2025);
    expect(decoded).not.toBeNull();
    expect(decoded?.valid).toBe(true);
    expect(decoded?.bankCode).toBe('341');
    expect(decoded?.valor).toBe(1850.75);
    expect(decoded?.vencimento).toBe('2025-03-04');

    // Adultera o último dígito do valor -> DV geral deixa de bater
    const tampered = valid47.slice(0, -1) + (valid47.endsWith('5') ? '6' : '5');
    expect(validateAndDecodeBoleto47(tampered, 2025)).toBeNull();
  });

  it('valida e decodifica guia de convênio/concessionária (48 dígitos) e rejeita DV inválido', () => {
    const valid48 = buildValidConvenio48Mod10(43219); // R$ 432,19
    const decoded = validateAndDecodeConvenio48(valid48);
    expect(decoded).not.toBeNull();
    expect(decoded?.valid).toBe(true);
    expect(decoded?.valor).toBe(432.19);

    const tampered = valid48.slice(0, 11) + (valid48[11] === '0' ? '1' : '0') + valid48.slice(12);
    expect(validateAndDecodeConvenio48(tampered)).toBeNull();
  });
});

describe('pdfDeterministicExtractor — extração determinística de NFS-e e aprendizado de layout', () => {
  const condominiosMock: CondominioItem[] = [
    {
      id: '42',
      nome: 'CONDOMINIO EDIFICIO HORIZONTE',
      cnpj: '11.444.777/0001-61',
    },
  ];

  it('extrai prestador, tomador, número, datas, bruto, retenções e valida equação matemática', () => {
    const docMap = buildSyntheticDocMap([
      'NOTA FISCAL DE SERVICOS ELETRONICA - NFS-e',
      'Numero da Nota: 20260412',
      'Data de Emissao: 15/03/2026',
      'PRESTADOR DE SERVICOS',
      'Razao Social: SERVICOS PREDIAIS ALPHA LTDA',
      'CNPJ: 11.222.333/0001-81',
      'TOMADOR DE SERVICOS',
      'Razao Social: CONDOMINIO EDIFICIO HORIZONTE',
      'CNPJ: 11.444.777/0001-61',
      'DISCRIMINACAO DOS SERVICOS',
      'Manutencao preventiva de bombas e quadro eletrico referente a 03/2026',
      'Valor Total dos Servicos: R$ 10.000,00',
      'ISS Retido: R$ 500,00',
      'INSS Retido: R$ 1.100,00',
      'IRRF: R$ 150,00',
      'CSLL: R$ 100,00',
      'COFINS: R$ 300,00',
      'PIS: R$ 65,00',
      'Valor Liquido da NFS-e: R$ 7.785,00',
    ]);

    const out = parseDeterministicInvoice({
      docMap,
      matchedRule: null,
      condominios: condominiosMock,
    });

    expect(out.payload.emissor.cpfCnpj).toBe('11222333000181');
    expect(out.payload.tomador.cnpj).toBe('11444777000161');
    expect(out.payload.documento.numero).toBe('20260412');
    expect(out.payload.documento.dataEmissao).toBe('2026-03-15');
    expect(out.payload.documento.valorBruto).toBe(10000);
    expect(out.payload.impostos.iss.valor).toBe(500);
    expect(out.payload.impostos.inss.valor).toBe(1100);
    expect(out.payload.impostos.ir.valor).toBe(150);
    expect(out.payload.impostos.pcc.valor).toBe(465);
    expect(out.payload.documento.valorLiquido).toBe(7785);
    expect(out.mathValidation.checked).toBe(true);
    expect(out.mathValidation.valid).toBe(true);
    // NFS-e sem boleto não inventa vencimento igual à emissão
    expect(out.payload.documento.dataVencimentoNota).toBe('');
  });

  it('sintetiza regra de layout a partir da confirmação do operador sem aprender âncoras tóxicas ou vencimento sem boleto', () => {
    const docMap = buildSyntheticDocMap(
      [
        'NOTA FISCAL DE SERVICOS ELETRONICA',
        'Numero da Nota: 98765',
        'Data de Emissao: 10/03/2026',
        'Codigo de Verificacao: 999999',
        'Valor Total dos Servicos: R$ 2.500,00',
      ],
      'nota_fiscal'
    );

    const draft: PdfLaunchDraft = {
      modoLancamento: 'unica',
      condominioId: '42',
      fornecedorId: '101',
      fornecedorNome: 'SERVICOS PREDIAIS ALPHA LTDA',
      fornecedorCpfCnpj: '11222333000181',
      tipoDocumentoId: '1',
      numeroDocumento: '98765',
      dataEmissao: '2026-03-10',
      vencimento: '2026-03-25',
      formaPagamento: '0',
      codigoBarras: '',
      contaContabil: '2.1.1',
      complemento: 'Manutencao mensal',
      valorBruto: '2.500,00',
      idGrupoSaldo: '0',
      observacoes: '',
      retencoes: [],
      parcelas: [],
      classificacaoTributaria: '',
      servicoPrestado: '',
      naturezaRendimento: '',
    };

    const ruleSpec = synthesizeRuleFromOperatorConfirmation({
      docMap,
      draft,
      existingSpec: {
        fields: {
          // Simula regra antiga tóxica que deve ser higienizada
          numeroDocumento: { anchors: ['codigo de verificacao'], direction: 'right' },
          dataVencimentoNota: { anchors: ['data de emissao'], direction: 'right' },
        },
      },
    });

    expect(ruleSpec.fields?.numeroDocumento).toBeDefined();
    expect(ruleSpec.fields?.dataEmissao).toBeDefined();
    // Em documento tipo 'nfse' (sem boleto), nunca grava dataVencimentoNota
    expect(ruleSpec.fields?.dataVencimentoNota).toBeUndefined();
  });
});
