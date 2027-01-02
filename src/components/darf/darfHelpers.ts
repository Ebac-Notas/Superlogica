import {
  DarfCodigoItem,
  DarfDocumento,
  isReferenciaDecimoTerceiro,
} from '../../lib/darfParser';
import { addMoney, roundMoney2, subMoney, sumMoney } from '../../lib/money';

export const normalizeDateToIso = (raw?: string): string => {
  const s = String(raw || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const br = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (br) {
    return `${br[3]}-${br[2].padStart(2, '0')}-${br[1].padStart(2, '0')}`;
  }
  return new Date().toISOString().split('T')[0];
};

export const round2 = (v: number): number => roundMoney2(v);

export const getComplementoDarf = (periodoApuracao?: string): string =>
  isReferenciaDecimoTerceiro(periodoApuracao) ? '13º Salário' : '';

export interface ApropriacaoCalculada {
  codigoConta: string;
  nomeConta: string;
  valor: number;
  origem: string;
}

/**
 * Verifica se um item da guia DARF refere-se especificamente a Contribuintes Individuais
 * através da análise da Denominação e Detalhe da linha (e não pelo código de arrecadação).
 */
export function isItemContribuinteIndividual(item: DarfCodigoItem): boolean {
  const textoParaAnalise = `${item.denominacao} ${item.detalhe || ''}`
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  return (
    textoParaAnalise.includes('contribuinte individual') ||
    textoParaAnalise.includes('contribuintes individuais') ||
    textoParaAnalise.includes('contrib individual') ||
    textoParaAnalise.includes('contrib. indiv') ||
    textoParaAnalise.includes('contrib indiv') ||
    textoParaAnalise.includes('contrib.individual') ||
    textoParaAnalise.includes('autonomo') ||
    textoParaAnalise.includes('autonoma')
  );
}

/**
 * Calcula a separação de contas contábeis conforme as regras tributárias (precisão em centavos inteiros):
 * - 2.8.2 para INSS de nota (Cód 1162 - Guia DARF)
 * - 2.8.3 para PIS/COFINS/CSLL (Cód 5952 - Guia DARF)
 * - 2.8.4 para Imposto de Renda de nota (Cód 1708 - Guia DARF)
 * - 2.8.1 para INSS de contribuintes individuais
 * - 2.8.7 para IR de contribuintes individuais (Relatório Persona SQL)
 * - 2.1.5 para Encargos Sociais (sobra exata da guia)
 */
export function calcularApropriacoesDarf(doc: DarfDocumento): ApropriacaoCalculada[] {
  const apropriacoes: ApropriacaoCalculada[] = [];

  const item1162 = doc.totaisPorCodigo.find((t) => t.codigo === '1162');
  if (item1162 && item1162.valorTotal > 0) {
    apropriacoes.push({
      codigoConta: '2.8.2',
      nomeConta: 'INSS Retenção de NF (Cód. 1162)',
      valor: roundMoney2(item1162.valorTotal),
      origem: 'Guia DARF (Cód. 1162)',
    });
  }

  const item5952 = doc.totaisPorCodigo.find((t) => t.codigo === '5952');
  if (item5952 && item5952.valorTotal > 0) {
    apropriacoes.push({
      codigoConta: '2.8.3',
      nomeConta: 'PIS/COFINS/CSLL Retido (Cód. 5952)',
      valor: roundMoney2(item5952.valorTotal),
      origem: 'Guia DARF (Cód. 5952)',
    });
  }

  const item1708 = doc.totaisPorCodigo.find((t) => t.codigo === '1708');
  if (item1708 && item1708.valorTotal > 0) {
    apropriacoes.push({
      codigoConta: '2.8.4',
      nomeConta: 'IR Retido na Fonte (Cód. 1708)',
      valor: roundMoney2(item1708.valorTotal),
      origem: 'Guia DARF (Cód. 1708)',
    });
  }

  let valorInssIndividuaisGuia = 0;
  const fontesIndividuais: string[] = [];

  doc.itens.forEach((item) => {
    if (item.codigo === '1162' || item.codigo === '5952' || item.codigo === '1708') {
      return;
    }
    if (isItemContribuinteIndividual(item)) {
      valorInssIndividuaisGuia = addMoney(valorInssIndividuaisGuia, item.total);
      fontesIndividuais.push(`Cód. ${item.codigo} (${item.denominacao})`);
    }
  });

  if (valorInssIndividuaisGuia > 0) {
    apropriacoes.push({
      codigoConta: '2.8.1',
      nomeConta: 'INSS - Contribuintes Individuais',
      valor: valorInssIndividuaisGuia,
      origem: `Guia DARF (Descrição: ${Array.from(new Set(fontesIndividuais)).join(', ')})`,
    });
  } else if (doc.dadosPersonaSql && doc.dadosPersonaSql.inssTotalIndividuais > 0) {
    apropriacoes.push({
      codigoConta: '2.8.1',
      nomeConta: 'INSS - Contribuintes Individuais',
      valor: roundMoney2(doc.dadosPersonaSql.inssTotalIndividuais),
      origem: 'Relatório Folha (Contribuição + Segurados)',
    });
  }

  if (doc.dadosPersonaSql && doc.dadosPersonaSql.irContribuintesIndividuais > 0) {
    apropriacoes.push({
      codigoConta: '2.8.7',
      nomeConta: 'IR - Contribuintes Individuais',
      valor: roundMoney2(doc.dadosPersonaSql.irContribuintesIndividuais),
      origem: 'Relatório Folha (IR Contrib. Indiv.)',
    });
  }

  const somaOutras = sumMoney(apropriacoes.map((a) => a.valor));
  const valorEncargos = subMoney(doc.valorTotal, somaOutras);

  if (valorEncargos > 0) {
    apropriacoes.push({
      codigoConta: '2.1.5',
      nomeConta: 'Encargos Sociais',
      valor: valorEncargos,
      origem: 'Restante da Guia (Previdência & Folha)',
    });
  } else if (apropriacoes.length === 0 && doc.valorTotal > 0) {
    apropriacoes.push({
      codigoConta: '2.1.5',
      nomeConta: 'Encargos Sociais',
      valor: roundMoney2(doc.valorTotal),
      origem: 'Total da Guia DARF',
    });
  }

  return apropriacoes;
}
