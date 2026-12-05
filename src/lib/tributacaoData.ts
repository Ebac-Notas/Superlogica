/**
 * Tabelas Fiscais de Tributação (EFD-Reinf / eSocial / SPED)
 * 1. Classificação Tributária (Tabela 08)
 * 2. Classificação do Serviço Prestado (Tabela 06)
 * 3. Natureza de Rendimento (Tabela 01)
 */

export interface ItemTributacaoOption {
  codigo: string;
  descricao: string;
  labelCompleto: string;
}

// Tabela 08 - Classificação Tributária
export const CLASSIFICACOES_TRIBUTARIAS: ItemTributacaoOption[] = [
  {
    codigo: '01',
    descricao: 'Empresa enquadrada no regime de tributação Simples Nacional com tributação previdenciária substituída',
    labelCompleto: '01 Empresa enquadrada no regime de tributação Simples Nacional com tributação previdenciária substituída',
  },
  {
    codigo: '02',
    descricao: 'Empresa enquadrada no regime de tributação Simples Nacional com tributação previdenciária não substituída',
    labelCompleto: '02 Empresa enquadrada no regime de tributação Simples Nacional com tributação previdenciária não substituída',
  },
  {
    codigo: '03',
    descricao: 'Empresa enquadrada no regime de tributação Simples Nacional com tributação previdenciária substituída e não substituída',
    labelCompleto: '03 Empresa enquadrada no regime de tributação Simples Nacional com tributação previdenciária substituída e não substituída',
  },
  {
    codigo: '04',
    descricao: 'MEI - Micro Empreendedor Individual',
    labelCompleto: '04 MEI - Micro Empreendedor Individual',
  },
  {
    codigo: '06',
    descricao: 'Agroindústria',
    labelCompleto: '06 Agroindústria',
  },
  {
    codigo: '07',
    descricao: 'Produtor Rural Pessoa Jurídica',
    labelCompleto: '07 Produtor Rural Pessoa Jurídica',
  },
  {
    codigo: '08',
    descricao: 'Consórcio Simplificado de Produtores Rurais',
    labelCompleto: '08 Consórcio Simplificado de Produtores Rurais',
  },
  {
    codigo: '09',
    descricao: 'Órgão Gestor de Mão de Obra',
    labelCompleto: '09 Órgão Gestor de Mão de Obra',
  },
  {
    codigo: '10',
    descricao: 'Entidade Sindical a que se refere a Lei 12.023/2009',
    labelCompleto: '10 Entidade Sindical a que se refere a Lei 12.023/2009',
  },
  {
    codigo: '11',
    descricao: 'Associação Desportiva que mantém equipe de futebol profissional',
    labelCompleto: '11 Associação Desportiva que mantém equipe de futebol profissional',
  },
  {
    codigo: '12',
    descricao: 'Empresa enquadrada no regime de tributação Simples Nacional com tributação previdenciária concomitante',
    labelCompleto: '12 Empresa enquadrada no regime de tributação Simples Nacional com tributação previdenciária concomitante',
  },
  {
    codigo: '99',
    descricao: 'Pessoas Jurídicas em Geral',
    labelCompleto: '99 Pessoas Jurídicas em Geral',
  },
];

// Tabela 06 - Classificação do Serviço Prestado (Cessão de Mão de Obra / Empreitada)
export const SERVICOS_PRESTADOS: ItemTributacaoOption[] = [
  {
    codigo: '100000001',
    descricao: 'Limpeza, conservação ou zeladoria',
    labelCompleto: '100000001 Limpeza, conservação ou zeladoria',
  },
  {
    codigo: '100000002',
    descricao: 'Vigilância ou segurança',
    labelCompleto: '100000002 Vigilância ou segurança',
  },
  {
    codigo: '100000003',
    descricao: 'Construção civil',
    labelCompleto: '100000003 Construção civil',
  },
  {
    codigo: '100000004',
    descricao: 'Serviços de natureza rural',
    labelCompleto: '100000004 Serviços de natureza rural',
  },
  {
    codigo: '100000005',
    descricao: 'Digitação',
    labelCompleto: '100000005 Digitação',
  },
  {
    codigo: '100000006',
    descricao: 'Preparação de dados para processamento',
    labelCompleto: '100000006 Preparação de dados para processamento',
  },
  {
    codigo: '100000007',
    descricao: 'Acabamento',
    labelCompleto: '100000007 Acabamento',
  },
  {
    codigo: '100000008',
    descricao: 'Embalagem',
    labelCompleto: '100000008 Embalagem',
  },
  {
    codigo: '100000009',
    descricao: 'Acondicionamento',
    labelCompleto: '100000009 Acondicionamento',
  },
  {
    codigo: '100000010',
    descricao: 'Cobrança',
    labelCompleto: '100000010 Cobrança',
  },
  {
    codigo: '100000011',
    descricao: 'Coleta ou entrega de correspondência e de outros objetos',
    labelCompleto: '100000011 Coleta ou entrega de correspondência e de outros objetos',
  },
  {
    codigo: '100000012',
    descricao: 'Copa',
    labelCompleto: '100000012 Copa',
  },
  {
    codigo: '100000013',
    descricao: 'Hotelaria',
    labelCompleto: '100000013 Hotelaria',
  },
  {
    codigo: '100000014',
    descricao: 'Corte e dobra de armações de aço',
    labelCompleto: '100000014 Corte e dobra de armações de aço',
  },
  {
    codigo: '100000015',
    descricao: 'Motofrete',
    labelCompleto: '100000015 Motofrete',
  },
  {
    codigo: '100000016',
    descricao: 'Operação de transporte de passageiros',
    labelCompleto: '100000016 Operação de transporte de passageiros',
  },
  {
    codigo: '100000017',
    descricao: 'Portaria, recepção ou triagem',
    labelCompleto: '100000017 Portaria, recepção ou triagem',
  },
  {
    codigo: '100000018',
    descricao: 'Manutenção de instalações, de máquinas ou de equipamentos',
    labelCompleto: '100000018 Manutenção de instalações, de máquinas ou de equipamentos',
  },
  {
    codigo: '100000019',
    descricao: 'Transporte de cargas ou de valores',
    labelCompleto: '100000019 Transporte de cargas ou de valores',
  },
  {
    codigo: '100000020',
    descricao: 'Saúde',
    labelCompleto: '100000020 Saúde',
  },
  {
    codigo: '100000021',
    descricao: 'Ensino',
    labelCompleto: '100000021 Ensino',
  },
];

// Tabela 01 - Natureza de Rendimentos (EFD-Reinf / DIRF)
export const NATUREZAS_RENDIMENTO: ItemTributacaoOption[] = [
  {
    codigo: '15001',
    descricao: 'Importâncias pagas ou creditadas a cooperativas de trabalho relativas a Serviços pessoais prestados por associados',
    labelCompleto: '15001 - Importancias pagas ou creditadas a cooperativas de trabalho relativas a Servicos pessoais que lhes forem prestados por associados destas ou colocados a disposicao',
  },
  {
    codigo: '15002',
    descricao: 'Importâncias pagas ou creditadas a associações de profissionais ou assemelhadas',
    labelCompleto: '15002 - Importancias pagas ou creditadas a associacoes de profissionais ou assemelhadas, relativas a Servicos pessoais que lhes forem prestados por associados destas ou colocados a disposicao',
  },
  {
    codigo: '15003',
    descricao: 'Remuneração de Serviços de administração de bens ou negócios em geral',
    labelCompleto: '15003 - Remuneracao de Servicos de administracao de bens ou negocios em geral, exceto consorcios ou fundos mutuos para aquisicao de bens',
  },
  {
    codigo: '15004',
    descricao: 'Remuneração de Serviços de advocacia',
    labelCompleto: '15004 - Remuneracao de Servicos de advocacia',
  },
  {
    codigo: '15005',
    descricao: 'Remuneração de Serviços de análise clínica laboratorial',
    labelCompleto: '15005 - Remuneracao de Servicos de analise clinica laboratorial',
  },
  {
    codigo: '15006',
    descricao: 'Remuneração de Serviços de análises técnicas',
    labelCompleto: '15006 - Remuneracao de Servicos de analises tecnicas',
  },
  {
    codigo: '15007',
    descricao: 'Remuneração de Serviços de arquitetura',
    labelCompleto: '15007 - Remuneracao de Servicos de arquitetura',
  },
  {
    codigo: '15008',
    descricao: 'Remuneração de Serviços de assessoria e consultoria técnica',
    labelCompleto: '15008 - Remuneracao de Servicos de assessoria e consultoria tecnica, exceto servico de assistencia tecnica prestado a terceiros e concernente a ramo de industria ou comercio explorado pelo prestador de servico',
  },
  {
    codigo: '15009',
    descricao: 'Remuneração de Serviços de assistência social',
    labelCompleto: '15009 - Remuneracao de Servicos de assistencia social',
  },
  {
    codigo: '15010',
    descricao: 'Remuneração de Serviços de auditoria',
    labelCompleto: '15010 - Remuneracao de Servicos de auditoria',
  },
  {
    codigo: '15011',
    descricao: 'Remuneração de Serviços de avaliação e perícia',
    labelCompleto: '15011 - Remuneracao de Servicos de avaliacao e pericia',
  },
  {
    codigo: '15012',
    descricao: 'Remuneração de Serviços de biologia e biomedicina',
    labelCompleto: '15012 - Remuneracao de Servicos de biologia e biomedicina',
  },
  {
    codigo: '15013',
    descricao: 'Remuneração de Serviços de cálculo em geral',
    labelCompleto: '15013 - Remuneracao de Servicos de calculo em geral',
  },
  {
    codigo: '15014',
    descricao: 'Remuneração de Serviços de consultoria',
    labelCompleto: '15014 - Remuneracao de Servicos de consultoria',
  },
  {
    codigo: '15015',
    descricao: 'Remuneração de Serviços de contabilidade',
    labelCompleto: '15015 - Remuneracao de Servicos de contabilidade',
  },
  {
    codigo: '15016',
    descricao: 'Remuneração de Serviços de desenho técnico',
    labelCompleto: '15016 - Remuneracao de Servicos de desenho tecnico',
  },
  {
    codigo: '15017',
    descricao: 'Remuneração de Serviços de economia',
    labelCompleto: '15017 - Remuneracao de Servicos de economia',
  },
  {
    codigo: '15018',
    descricao: 'Remuneração de Serviços de elaboração de projetos',
    labelCompleto: '15018 - Remuneracao de Servicos de elaboracao de projetos',
  },
  {
    codigo: '15019',
    descricao: 'Remuneração de Serviços de engenharia (exceto construção civil)',
    labelCompleto: '15019 - Remuneracao de Servicos de engenharia (exceto construcao civil)',
  },
  {
    codigo: '15020',
    descricao: 'Remuneração de Serviços de ensino e treinamento',
    labelCompleto: '15020 - Remuneracao de Servicos de ensino e treinamento',
  },
  {
    codigo: '15021',
    descricao: 'Remuneração de Serviços de estatística',
    labelCompleto: '15021 - Remuneracao de Servicos de estatistica',
  },
  {
    codigo: '15022',
    descricao: 'Remuneração de Serviços de fisioterapia',
    labelCompleto: '15022 - Remuneracao de Servicos de fisioterapia',
  },
  {
    codigo: '15023',
    descricao: 'Remuneração de Serviços de fonoaudiologia',
    labelCompleto: '15023 - Remuneracao de Servicos de fonoaudiologia',
  },
  {
    codigo: '15024',
    descricao: 'Remuneração de Serviços de geologia',
    labelCompleto: '15024 - Remuneracao de Servicos de geologia',
  },
  {
    codigo: '15025',
    descricao: 'Remuneração de Serviços de leilão',
    labelCompleto: '15025 - Remuneracao de Servicos de leilao',
  },
  {
    codigo: '15026',
    descricao: 'Remuneração de Serviços de medicina',
    labelCompleto: '15026 - Remuneracao de Servicos de medicina',
  },
  {
    codigo: '15027',
    descricao: 'Remuneração de Serviços de nutricionismo e dietética',
    labelCompleto: '15027 - Remuneracao de Servicos de nutricionismo e dietetica',
  },
  {
    codigo: '15028',
    descricao: 'Remuneração de Serviços de odontologia',
    labelCompleto: '15028 - Remuneracao de Servicos de odontologia',
  },
  {
    codigo: '15029',
    descricao: 'Remuneração de Serviços de organização de feiras de amostras, congressos, seminários, simpósios e congêneres',
    labelCompleto: '15029 - Remuneracao de Servicos de organizacao de feiras de amostras, congressos, seminarios, simposios e congeneres',
  },
  {
    codigo: '15030',
    descricao: 'Remuneração de Serviços de pesquisa em geral',
    labelCompleto: '15030 - Remuneracao de Servicos de pesquisa em geral',
  },
  {
    codigo: '15031',
    descricao: 'Remuneração de Serviços de planejamento',
    labelCompleto: '15031 - Remuneracao de Servicos de planejamento',
  },
  {
    codigo: '15032',
    descricao: 'Remuneração de Serviços de programação',
    labelCompleto: '15032 - Remuneracao de Servicos de programacao',
  },
  {
    codigo: '15033',
    descricao: 'Remuneração de Serviços de prótese',
    labelCompleto: '15033 - Remuneracao de Servicos de protese',
  },
  {
    codigo: '15034',
    descricao: 'Remuneração de Serviços de psicologia e psicanálise',
    labelCompleto: '15034 - Remuneracao de Servicos de psicologia e psicanalise',
  },
  {
    codigo: '15035',
    descricao: 'Remuneração de Serviços de química',
    labelCompleto: '15035 - Remuneracao de Servicos de quimica',
  },
  {
    codigo: '15036',
    descricao: 'Remuneração de Serviços de radiologia e radioterapia',
    labelCompleto: '15036 - Remuneracao de Servicos de radiologia e radioterapia',
  },
  {
    codigo: '15037',
    descricao: 'Remuneração de Serviços de relações públicas',
    labelCompleto: '15037 - Remuneracao de Servicos de relacoes publicas',
  },
  {
    codigo: '15038',
    descricao: 'Remuneração de Serviços de despachante',
    labelCompleto: '15038 - Remuneracao de Servicos de despachante',
  },
  {
    codigo: '15039',
    descricao: 'Remuneração de Serviços de terapêutica ocupacional',
    labelCompleto: '15039 - Remuneracao de Servicos de terapeutica ocupacional',
  },
  {
    codigo: '15040',
    descricao: 'Remuneração de Serviços de tradução ou interpretação comercial',
    labelCompleto: '15040 - Remuneracao de Servicos de traducao ou interpretacao comercial',
  },
  {
    codigo: '15041',
    descricao: 'Remuneração de Serviços de urbanismo',
    labelCompleto: '15041 - Remuneracao de Servicos de urbanismo',
  },
  {
    codigo: '15042',
    descricao: 'Remuneração de Serviços de veterinária',
    labelCompleto: '15042 - Remuneracao de Servicos de veterinaria',
  },
  {
    codigo: '15043',
    descricao: 'Remuneração de Serviços de limpeza',
    labelCompleto: '15043 - Remuneracao de Servicos de limpeza',
  },
  {
    codigo: '15044',
    descricao: 'Remuneração de Serviços de conservação/manutenção (exceto reformas e obras assemelhadas)',
    labelCompleto: '15044 - Remuneracao de Servicos de conservacao/manutencao (exceto reformas e obras assemelhadas)',
  },
  {
    codigo: '15045',
    descricao: 'Remuneração de Serviços de segurança/vigilância/transporte de valores',
    labelCompleto: '15045 - Remuneracao de Servicos de seguranca/vigilancia/transporte de valores',
  },
  {
    codigo: '15046',
    descricao: 'Remuneração de Serviços de locação de mão de obra',
    labelCompleto: '15046 - Remuneracao de Servicos de locacao de mao de obra',
  },
  {
    codigo: '15047',
    descricao: 'Remuneração de Serviços de assessoria creditícia, mercadológica, gestão de crédito, seleção e riscos e administração de contas a pagar e a receber',
    labelCompleto: '15047 - Remuneracao de Servicos de assessoria crediticia, mercadologica, gestao de credito, selecao e riscos e administracao de contas a pagar e a receber',
  },
  {
    codigo: '15048',
    descricao: 'Pagamentos referentes à aquisição de autopeças',
    labelCompleto: '15048 - Pagamentos referentes a aquisicao de autopecas',
  },
  {
    codigo: '15050',
    descricao: 'Pagamento a título de transporte internacional de valores efetuado por empresas nacionais estaleiros navais brasileiros (REB)',
    labelCompleto: '15050 - Pagamento a titulo de transporte internacional de valores (REB)',
  },
  {
    codigo: '15051',
    descricao: 'Pagamento efetuado a empresas estrangeiras de transporte de valores',
    labelCompleto: '15051 - Pagamento efetuado a empresas estrangeiras de transporte de valores',
  },
  {
    codigo: '15052',
    descricao: 'Demais comissões, corretagens ou representação comercial e mediação de negócios civis e comerciais',
    labelCompleto: '15052 - Demais comissoes, corretagens ou representacao comercial e mediacao de negocios civis e comerciais',
  },
  {
    codigo: '15099',
    descricao: 'Demais Rendimentos de serviços técnicos, de assistência técnica, de assistência administrativa e semelhantes',
    labelCompleto: '15099 - Demais Rendimentos de servicos tecnicos, de assistencia tecnica, de assistencia administrativa e semelhantes',
  },
];

export const NATUREZA_RENDIMENTO_PCC_PADRAO = '15099';

/**
 * Identifica se o imposto selecionado corresponde a PCC / CSRF (PIS/COFINS/CSLL).
 */
export function isImpostoPcc(
  impostoIdOuNome: string,
  impostosList?: Array<{ id: string; nome: string }>
): boolean {
  const imp = impostosList?.find((i) => String(i.id) === String(impostoIdOuNome));
  const nome = ((imp?.nome || '') + ' ' + (impostoIdOuNome || '')).toLowerCase();
  return (
    nome.includes('pis') ||
    nome.includes('cofins') ||
    nome.includes('csll') ||
    /\bpcc\b/.test(nome) ||
    /\bcsrf\b/.test(nome) ||
    (!imp?.nome && String(impostoIdOuNome) === '3')
  );
}

/**
 * Identifica se o imposto selecionado corresponde a INSS (retenção previdenciária).
 */
export function isImpostoInss(
  impostoIdOuNome: string,
  impostosList?: Array<{ id: string; nome: string }>
): boolean {
  const imp = impostosList?.find((i) => String(i.id) === String(impostoIdOuNome));
  const nome = ((imp?.nome || '') + ' ' + (impostoIdOuNome || '')).toLowerCase();
  return (
    nome.includes('inss') ||
    nome.includes('previd') ||
    (!imp?.nome && String(impostoIdOuNome) === '1')
  );
}

/**
 * Calcula a data de vencimento sugerida para impostos retidos:
 * - ISS, INSS e IR/IRRF: dia 20 do mês posterior à data de emissão da nota (data do documento/despesa).
 * - PCC (PIS/COFINS/CSLL): dia 20 do mês posterior à data de vencimento da despesa.
 */
export function calcularVencimentoRetencao(
  impostoIdOuNome: string,
  dataEmissaoIso: string,
  dataVencimentoIso: string,
  impostosList?: Array<{ id: string; nome: string }>
): string {
  const isPcc = isImpostoPcc(impostoIdOuNome, impostosList);

  const todayIso = new Date().toISOString().split('T')[0];
  const baseDateStr = (
    isPcc
      ? dataVencimentoIso || dataEmissaoIso || todayIso
      : dataEmissaoIso || dataVencimentoIso || todayIso
  ).trim();

  let year = NaN;
  let month = NaN;

  const isoPart = baseDateStr.split('T')[0];
  if (isoPart.includes('-')) {
    const parts = isoPart.split('-');
    year = parseInt(parts[0], 10);
    month = parseInt(parts[1], 10);
  } else if (isoPart.includes('/')) {
    const parts = isoPart.split('/');
    if (parts.length === 3) {
      // Suporta DD/MM/YYYY
      month = parseInt(parts[1], 10);
      year = parseInt(parts[2], 10);
    }
  }

  if (isNaN(year) || isNaN(month) || month < 1 || month > 12) {
    const now = new Date();
    year = now.getFullYear();
    month = now.getMonth() + 1;
  }

  let targetMonth = month + 1;
  let targetYear = year;
  if (targetMonth > 12) {
    targetMonth = 1;
    targetYear += 1;
  }

  const mm = String(targetMonth).padStart(2, '0');
  return `${targetYear}-${mm}-20`;
}

