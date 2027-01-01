import { CondominioItem } from '../types';
import {
  NotaDuplicata,
  NotaEndereco,
  NotaFiscalEstruturada,
  NotaItemServicoProduto,
  NotaParticipante,
  ParsedXmlCancellationEvent,
  ParsedXmlNotaCandidate,
} from './repositorioNotasTypes';

const MAX_XML_FILE_BYTES = 10 * 1024 * 1024; // 10 MB por arquivo

// ============================================================================
// UTILITÁRIOS DE NORMALIZAÇÃO & FORMATAÇÃO
// ============================================================================

export function onlyDigits(value?: string | null): string {
  return String(value ?? '').replace(/\D+/g, '');
}

export function formatCnpjCpf(raw?: string | null): string {
  const digits = onlyDigits(raw);
  if (digits.length === 14) {
    return digits.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
  }
  if (digits.length === 11) {
    return digits.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
  }
  return raw ? String(raw).trim() : '';
}

export function formatCep(raw?: string | null): string {
  const digits = onlyDigits(raw);
  if (digits.length === 8) {
    return `${digits.slice(0, 5)}-${digits.slice(5)}`;
  }
  return raw ? String(raw).trim() : '';
}

export function formatChaveAcessoGrupos(chave?: string | null): string {
  const digits = onlyDigits(chave);
  if (!digits) return '';
  return digits.replace(/(.{4})/g, '$1 ').trim();
}

export function parseDecimal(raw?: string | null): number {
  if (!raw) return 0;
  const cleaned = String(raw).trim();
  if (!cleaned) return 0;
  // Trata casos "1.234,56" e "1234.56"
  const normalized =
    cleaned.includes(',') && !cleaned.includes('.')
      ? cleaned.replace(',', '.')
      : cleaned.includes(',') && cleaned.includes('.')
        ? cleaned.replace(/\./g, '').replace(',', '.')
        : cleaned;
  const num = Number(normalized);
  return Number.isFinite(num) ? num : 0;
}

function normalizeIsoDate(raw?: string | null): string {
  const str = String(raw ?? '').trim();
  if (!str) return '';
  // YYYY-MM-DD ou YYYY-MM-DDThh:mm:ss...
  const isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  }
  // DD/MM/YYYY
  const brMatch = str.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (brMatch) {
    return `${brMatch[3]}-${brMatch[2]}-${brMatch[1]}`;
  }
  // YYYYMMDD
  const compactMatch = str.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compactMatch) {
    return `${compactMatch[1]}-${compactMatch[2]}-${compactMatch[3]}`;
  }
  return '';
}

function normalizeCompetencia(raw?: string | null, fallbackDate?: string): string {
  const str = String(raw ?? '').trim();
  const ym = str.match(/^(\d{4})-(\d{2})/);
  if (ym) return `${ym[1]}-${ym[2]}`;
  const mmyyyy = str.match(/^(\d{2})\/(\d{4})/);
  if (mmyyyy) return `${mmyyyy[2]}-${mmyyyy[1]}`;
  if (fallbackDate && /^\d{4}-\d{2}/.test(fallbackDate)) {
    return fallbackDate.slice(0, 7);
  }
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function normalizeAliquotaPercent(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  // ABRASF 1.0 frequentemente informa alíquota em decimal (ex: 0.05 = 5%, 0.02 = 2%)
  if (raw > 0 && raw <= 0.15) {
    return Math.round(raw * 10000) / 100;
  }
  return Math.round(raw * 100) / 100;
}

// ============================================================================
// AUXILIARES XML NAMESPACE-AGNOSTIC (SEGURANÇA: SOMENTE DOMParser application/xml)
// ============================================================================

function localNameLower(el: Element): string {
  return (el.localName || el.tagName.split(':').pop() || '').toLowerCase();
}

function getDirectChildren(parent: Element | Document | null | undefined, names?: string[]): Element[] {
  if (!parent) return [];
  const targets = names ? new Set(names.map((n) => n.toLowerCase())) : null;
  const out: Element[] = [];
  for (let i = 0; i < parent.children.length; i++) {
    const child = parent.children[i];
    if (!targets || targets.has(localNameLower(child))) {
      out.push(child);
    }
  }
  return out;
}

function findDirectChild(parent: Element | Document | null | undefined, names: string[]): Element | null {
  if (!parent) return null;
  const targets = new Set(names.map((n) => n.toLowerCase()));
  for (let i = 0; i < parent.children.length; i++) {
    const child = parent.children[i];
    if (targets.has(localNameLower(child))) {
      return child;
    }
  }
  return null;
}

function findAllByLocalName(parent: Element | Document | null | undefined, names: string[]): Element[] {
  if (!parent) return [];
  const targets = new Set(names.map((n) => n.toLowerCase()));
  const out: Element[] = [];
  const all = parent.getElementsByTagName('*');
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    if (targets.has(localNameLower(el))) {
      out.push(el);
    }
  }
  return out;
}

function findFirstByLocalName(parent: Element | Document | null | undefined, names: string[]): Element | null {
  if (!parent) return null;
  const targets = new Set(names.map((n) => n.toLowerCase()));
  const all = parent.getElementsByTagName('*');
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    if (targets.has(localNameLower(el))) {
      return el;
    }
  }
  return null;
}

function getText(parent: Element | Document | null | undefined, names: string[], directOnly = false): string {
  const el = directOnly ? findDirectChild(parent, names) : findFirstByLocalName(parent, names);
  return el?.textContent?.trim() || '';
}

function getAttr(el: Element | null | undefined, name: string): string {
  if (!el) return '';
  return (
    el.getAttribute(name) ||
    el.getAttribute(name.toLowerCase()) ||
    el.getAttribute(name.toUpperCase()) ||
    ''
  ).trim();
}

function serializeElementToXml(el: Element): string {
  const serializer = new XMLSerializer();
  const body = serializer.serializeToString(el);
  if (body.startsWith('<?xml')) return body;
  return `<?xml version="1.0" encoding="UTF-8"?>\n${body}`;
}

function extractAddress(container: Element | null | undefined): NotaEndereco {
  if (!container) return {};
  const endNac = findFirstByLocalName(container, ['endNac', 'enderNac']);
  return {
    logradouro: getText(container, ['xLgr', 'Endereco', 'Logradouro']),
    numero: getText(container, ['nro', 'Numero']),
    complemento: getText(container, ['xCpl', 'Complemento']),
    bairro: getText(container, ['xBairro', 'Bairro']),
    municipio: getText(container, ['xMun', 'Municipio', 'NomeMunicipio']),
    codigoMunicipio: getText(endNac || container, ['cMun', 'CodigoMunicipio']),
    uf: getText(container, ['UF', 'Uf', 'Estado']).toUpperCase(),
    cep: onlyDigits(getText(endNac || container, ['CEP', 'Cep'])),
  };
}

// ============================================================================
// PARSER 1: NFS-e PADRÃO NACIONAL (SNNFSe / ADN — DANFSe v2.0 + IBS/CBS)
// ============================================================================

function mapAmbGer(code: string): string {
  if (code === '1') return 'Prefeitura';
  if (code === '2') return 'Sefin Nacional';
  return code || 'Prefeitura';
}

function mapTpAmb(code: string): string {
  if (code === '1') return 'Produção';
  if (code === '2') return 'Homologação';
  return code || 'Produção';
}

function mapTpEmit(code: string): string {
  if (code === '1') return 'Prestador';
  if (code === '2') return 'Tomador';
  if (code === '3') return 'Intermediário';
  return code || 'Prestador';
}

function mapCStatNfse(code: string): string {
  if (code === '100') return 'NFS-e Gerada';
  if (code === '101') return 'NFS-e de Substituição Gerada';
  if (code === '102') return 'NFS-e de Decisão Judicial';
  if (code === '103') return 'NFS-e Avulsa';
  return code ? `Status ${code}` : 'NFS-e Gerada';
}

function mapFinNfse(code: string): string {
  if (!code || code === '0') return 'NFS-e regular';
  if (code === '1') return 'NFS-e complementar';
  if (code === '2') return 'NFS-e de ajuste';
  return code;
}

function mapTribIssqn(code: string): string {
  if (code === '1') return 'Operação Tributável';
  if (code === '2') return 'Imunidade';
  if (code === '3') return 'Exportação de serviço';
  if (code === '4') return 'Não Incidência';
  return code || 'Operação Tributável';
}

function mapRegEspTrib(code: string): string {
  if (!code || code === '0') return 'Nenhum';
  if (code === '1') return 'Ato Cooperado';
  if (code === '2') return 'Estimativa';
  if (code === '3') return 'Microempresa Municipal';
  if (code === '4') return 'Notário ou Registrador';
  if (code === '5') return 'Profissional Autônomo';
  if (code === '6') return 'Sociedade de Profissionais';
  return code;
}

function mapTpImunidade(code: string): string | undefined {
  if (!code || code === '0') return undefined;
  if (code === '1') return 'Patrimônio, renda ou serviços, uns dos outros';
  if (code === '2') return 'Templos de qualquer culto';
  if (code === '3') return 'Patrimônio, renda ou serviços dos partidos políticos';
  if (code === '4') return 'Livros, jornais, periódicos e o papel destinado a sua impressão';
  if (code === '5') return 'Fonogramas e videofonogramas musicais';
  return code;
}

function mapTpSusp(code: string): string | undefined {
  if (!code || code === '0') return undefined;
  if (code === '1') return 'Exigibilidade suspensa por decisão judicial';
  if (code === '2') return 'Exigibilidade suspensa por processo administrativo';
  return code;
}

function mapTpRetPisCofins(code: string, hasCsll: boolean, hasPisCofins: boolean): string | undefined {
  switch (code) {
    case '0':
      return 'PIS/COFINS/CSLL Não Retidos';
    case '1':
      return 'PIS/COFINS Retidos';
    case '2':
      return hasCsll ? 'PIS/COFINS/CSLL Retidos' : 'PIS/COFINS Não Retidos';
    case '3':
      return 'PIS/COFINS/CSLL Retidos';
    case '4':
      return 'PIS/COFINS Retidos';
    case '5':
      return 'PIS/CSLL Retidos';
    case '6':
      return 'COFINS/CSLL Retidos';
    case '7':
      return 'PIS Retido';
    case '8':
      return 'COFINS Retido';
    case '9':
      return 'CSLL Retida';
    default:
      if (hasCsll && hasPisCofins) return 'PIS/COFINS/CSLL Retidos';
      if (hasCsll) return 'CSLL Retida';
      return undefined;
  }
}

function parseNfseNacional(rootEl: Element): NotaFiscalEstruturada {
  const infNFSe =
    localNameLower(rootEl) === 'infnfse'
      ? rootEl
      : findFirstByLocalName(rootEl, ['infNFSe']);
  const infDPS =
    localNameLower(rootEl) === 'infdps'
      ? rootEl
      : findFirstByLocalName(rootEl, ['infDPS']);

  const rawInfId = getAttr(infNFSe, 'Id');
  const chaveAcesso =
    onlyDigits(rawInfId.replace(/^NFS/i, '')) ||
    onlyDigits(getText(infNFSe, ['chNFSe', 'chavAcesso', 'chaveAcesso']));

  const numero =
    getText(infNFSe, ['nNFSe'], true) ||
    getText(infNFSe, ['nNFSe']) ||
    getText(infDPS, ['nDPS'], true) ||
    'S/N';

  const serieDps = getText(infDPS, ['serie'], true);
  const numeroDps = getText(infDPS, ['nDPS'], true);

  const dhEmi = getText(infDPS, ['dhEmi']);
  const dhProc = getText(infNFSe, ['dhProc']);
  const dCompet = getText(infDPS, ['dCompet']);
  const dataCompetenciaCompleta = normalizeIsoDate(dCompet) || normalizeIsoDate(dhEmi) || normalizeIsoDate(dhProc);
  const dataEmissao = normalizeIsoDate(dhProc) || normalizeIsoDate(dhEmi) || dataCompetenciaCompleta || new Date().toISOString().slice(0, 10);
  const competencia = normalizeCompetencia(dCompet, dataEmissao);

  const ambGer = mapAmbGer(getText(infNFSe, ['ambGer'], true));
  const tpAmb = mapTpAmb(getText(infDPS, ['tpAmb'], true) || getText(infNFSe, ['tpAmb'], true));
  const emitenteTipo = mapTpEmit(getText(infDPS, ['tpEmit'], true));
  const situacaoNfse = mapCStatNfse(getText(infNFSe, ['cStat'], true));
  const finalidadeNfse = mapFinNfse(getText(infDPS, ['finNFSe']));

  // Emitente / Prestador (infNFSe/emit + infDPS/prest)
  const emitEl = findDirectChild(infNFSe, ['emit']);
  const prestEl = findDirectChild(infDPS, ['prest']);
  const emitEnd = findFirstByLocalName(emitEl, ['enderNac', 'end']);
  const prestEnd = findFirstByLocalName(prestEl, ['end', 'enderNac']);
  const regTrib = findFirstByLocalName(prestEl, ['regTrib']);
  const opSimpNac = getText(regTrib, ['opSimpNac']);
  const simpNacLabel =
    opSimpNac === '1'
      ? 'Não Optante'
      : opSimpNac === '2'
        ? 'Optante - MEI'
        : opSimpNac === '3'
          ? 'Optante - ME/EPP'
          : opSimpNac || undefined;

  const regApTribSnCode = getText(regTrib, ['regApTribSN']);
  const regApTribSnLabel =
    regApTribSnCode === '1'
      ? 'Regime de apuração dos tributos federais e municipal pelo SN'
      : regApTribSnCode === '2'
        ? 'Regime de apuração dos tributos federais pelo SN e ISSQN fora do SN'
        : regApTribSnCode === '3'
          ? 'Regime de apuração dos tributos federais e municipal fora do SN'
          : regApTribSnCode || undefined;

  const regEspTribCode = getText(regTrib, ['regEspTrib']);
  const regEspTribLabel = mapRegEspTrib(regEspTribCode);

  const prestadorAddr = {
    ...extractAddress(prestEnd),
    ...Object.fromEntries(
      Object.entries(extractAddress(emitEnd)).filter(([, v]) => Boolean(v))
    ),
  };

  const prestador: NotaParticipante = {
    cnpjCpf: onlyDigits(getText(emitEl, ['CNPJ', 'CPF']) || getText(prestEl, ['CNPJ', 'CPF'])),
    razaoSocial: getText(emitEl, ['xNome']) || getText(prestEl, ['xNome']) || 'Prestador não informado',
    nomeFantasia: getText(emitEl, ['xFant']) || getText(prestEl, ['xFant']) || undefined,
    inscricaoMunicipal: getText(prestEl, ['IM']) || getText(emitEl, ['IM']) || undefined,
    telefone: getText(emitEl, ['fone']) || getText(prestEl, ['fone']) || undefined,
    email: getText(emitEl, ['email']) || getText(prestEl, ['email']) || undefined,
    endereco: prestadorAddr,
    optanteSimplesNacional: simpNacLabel,
    regimeApuracaoSn: regApTribSnLabel,
    regimeEspecialTributacao: regEspTribLabel,
  };

  // Tomador (infDPS/toma)
  const tomaEl = findDirectChild(infDPS, ['toma']);
  const tomaEnd = findFirstByLocalName(tomaEl, ['end', 'enderNac']);
  const tomadorAddr = extractAddress(tomaEnd);
  if (!tomadorAddr.uf && tomadorAddr.codigoMunicipio?.startsWith('53')) {
    tomadorAddr.uf = 'DF';
  } else if (!tomadorAddr.uf && prestadorAddr.uf && tomadorAddr.codigoMunicipio === prestadorAddr.codigoMunicipio) {
    tomadorAddr.uf = prestadorAddr.uf;
  }

  const tomador: NotaParticipante = {
    cnpjCpf: onlyDigits(getText(tomaEl, ['CNPJ', 'CPF'])),
    razaoSocial: getText(tomaEl, ['xNome']) || 'Tomador não informado',
    inscricaoMunicipal: getText(tomaEl, ['IM']) || undefined,
    telefone: getText(tomaEl, ['fone']) || undefined,
    email: getText(tomaEl, ['email']) || undefined,
    endereco: tomadorAddr,
  };

  // Intermediário (infDPS/interm) e Destinatário (infDPS/IBSCBS/dest)
  const intermEl = findDirectChild(infDPS, ['interm']);
  const intermediario: NotaParticipante | null = intermEl
    ? {
        cnpjCpf: onlyDigits(getText(intermEl, ['CNPJ', 'CPF'])),
        razaoSocial: getText(intermEl, ['xNome']) || '',
        inscricaoMunicipal: getText(intermEl, ['IM']) || undefined,
        telefone: getText(intermEl, ['fone']) || undefined,
        email: getText(intermEl, ['email']) || undefined,
        endereco: extractAddress(findFirstByLocalName(intermEl, ['end'])),
      }
    : null;

  const dpsIbsCbsEl = findDirectChild(infDPS, ['IBSCBS']);
  const destEl = findDirectChild(dpsIbsCbsEl, ['dest']);
  const destinatario: NotaParticipante | null = destEl
    ? {
        cnpjCpf: onlyDigits(getText(destEl, ['CNPJ', 'CPF'])),
        razaoSocial: getText(destEl, ['xNome']) || '',
        telefone: getText(destEl, ['fone']) || undefined,
        email: getText(destEl, ['email']) || undefined,
        endereco: extractAddress(findFirstByLocalName(destEl, ['end'])),
      }
    : null;

  // Serviço
  const servEl = findDirectChild(infDPS, ['serv']);
  const cServEl = findFirstByLocalName(servEl, ['cServ']);
  const infCompEl = findFirstByLocalName(servEl, ['infoCompl']);

  const discriminacao =
    getText(cServEl, ['xDescServ']) ||
    getText(servEl, ['xDescServ', 'xDesc']) ||
    getText(infNFSe, ['xTribNac']) ||
    '';

  const xOutInf = getText(infNFSe, ['xOutInf']);
  const xInfComp = getText(infCompEl, ['xInfComp']) || getText(infDPS, ['xInfComp']);
  const outrasInformacoes = [xOutInf, xInfComp].filter(Boolean).join(' | ') || undefined;

  // Valores (infNFSe/valores + infDPS/valores)
  const valNfseEl = findDirectChild(infNFSe, ['valores']);
  const valDpsEl = findDirectChild(infDPS, ['valores']);
  const vServPrestEl = findFirstByLocalName(valDpsEl, ['vServPrest']);
  const vDescEl = findFirstByLocalName(valDpsEl, ['vDescCondIncond']);
  const vDedRedEl = findFirstByLocalName(valDpsEl, ['vDedRed']);
  const tribMunEl = findFirstByLocalName(valDpsEl, ['tribMun']);
  const tribFedEl = findFirstByLocalName(valDpsEl, ['tribFed']);
  const pisCofinsEl = findFirstByLocalName(tribFedEl, ['piscofins']);
  const totTribEl = findFirstByLocalName(valDpsEl, ['totTrib']);
  const pTotTribEl = findFirstByLocalName(totTribEl, ['pTotTrib']);
  const bmEl = findFirstByLocalName(tribMunEl, ['BM']);
  const exSuspEl = findFirstByLocalName(tribMunEl, ['exigSusp']);

  const valorServicos =
    parseDecimal(getText(vServPrestEl, ['vServ'])) ||
    parseDecimal(getText(valNfseEl, ['vCalcBC'])) ||
    parseDecimal(getText(valNfseEl, ['vLiq']));

  const valorDescontoIncondicionado = parseDecimal(getText(vDescEl, ['vDescIncond']));
  const valorDescontoCondicionado = parseDecimal(getText(vDescEl, ['vDescCond']));
  const valorDeducoes =
    parseDecimal(getText(valNfseEl, ['vCalcDR'])) ||
    parseDecimal(getText(vDedRedEl, ['vDR']));

  const baseCalculoIss =
    parseDecimal(getText(valNfseEl, ['vCalcBC'])) ||
    Math.max(0, valorServicos - valorDeducoes - valorDescontoIncondicionado);

  const aliquotaIss = normalizeAliquotaPercent(
    parseDecimal(getText(valNfseEl, ['pAliqAplic'])) ||
      parseDecimal(getText(tribMunEl, ['pAliq']))
  );

  const valorIss = parseDecimal(getText(valNfseEl, ['vISSQN']));
  const tpRetIss = getText(tribMunEl, ['tpRetISSQN']);
  const issRetido = tpRetIss === '2' || tpRetIss === '3';
  const retencaoIssLabel =
    tpRetIss === '2'
      ? 'Retido pelo Tomador'
      : tpRetIss === '3'
        ? 'Retido pelo Intermediário'
        : 'Não Retido';

  const valorPis = parseDecimal(getText(pisCofinsEl, ['vPis']));
  const valorCofins = parseDecimal(getText(pisCofinsEl, ['vCofins']));
  const tpRetPisCofins = getText(pisCofinsEl, ['tpRetPisCofins']);

  const valorInss = parseDecimal(getText(tribFedEl, ['vRetCP']));
  const valorIr = parseDecimal(getText(tribFedEl, ['vRetIRRF']));
  const valorCsll = parseDecimal(getText(tribFedEl, ['vRetCSLL']));

  const vTotalRetXml = parseDecimal(getText(valNfseEl, ['vTotalRet']));
  const issRetidoVal = issRetido ? valorIss : 0;

  // Identifica se PIS/COFINS são débito de apuração própria ou retidos na fonte
  const retencaoRestanteXml =
    vTotalRetXml > 0
      ? Math.max(0, Math.round((vTotalRetXml - issRetidoVal - valorInss - valorIr) * 100) / 100)
      : 0;

  let valorContribSociaisRetidas = 0;
  let pisDebitoProprio = 0;
  let cofinsDebitoProprio = 0;

  if (vTotalRetXml > 0) {
    // Se a retenção federal restante bate com vRetCSLL (caso padrão PCC 4,65% enquanto vPis/vCofins são apuração própria 1,65%+7,60%)
    if (valorCsll > 0 && Math.abs(retencaoRestanteXml - valorCsll) <= 0.05) {
      valorContribSociaisRetidas = valorCsll;
      pisDebitoProprio = valorPis;
      cofinsDebitoProprio = valorCofins;
    } else if (retencaoRestanteXml > 0) {
      valorContribSociaisRetidas = retencaoRestanteXml;
      if (Math.abs(retencaoRestanteXml - (valorPis + valorCofins + valorCsll)) > 0.05) {
        pisDebitoProprio = valorPis;
        cofinsDebitoProprio = valorCofins;
      }
    } else {
      pisDebitoProprio = valorPis;
      cofinsDebitoProprio = valorCofins;
    }
  } else {
    const isPisCofinsRetido =
      tpRetPisCofins === '1' || tpRetPisCofins === '3' || tpRetPisCofins === '4' || tpRetPisCofins === '5' || tpRetPisCofins === '6' || tpRetPisCofins === '7' || tpRetPisCofins === '8';
    valorContribSociaisRetidas = (isPisCofinsRetido ? valorPis + valorCofins : 0) + valorCsll;
    if (!isPisCofinsRetido) {
      pisDebitoProprio = valorPis;
      cofinsDebitoProprio = valorCofins;
    }
  }

  const valorTotalRetencoes =
    vTotalRetXml > 0
      ? vTotalRetXml
      : Math.round((issRetidoVal + valorInss + valorIr + valorContribSociaisRetidas) * 100) / 100;

  const vLiqXml = parseDecimal(getText(valNfseEl, ['vLiq']));
  const valorLiquido =
    vLiqXml > 0
      ? vLiqXml
      : Math.max(
          0,
          Math.round(
            (valorServicos - valorDescontoIncondicionado - valorDescontoCondicionado - valorTotalRetencoes) * 100
          ) / 100
        );

  // Totais aproximados de tributos (Lei 12.741/2012)
  const pFed = parseDecimal(getText(pTotTribEl, ['pTotTribFed']));
  const pEst = parseDecimal(getText(pTotTribEl, ['pTotTribEst']));
  const pMun = parseDecimal(getText(pTotTribEl, ['pTotTribMun']));
  const totaisAproximadosTributos =
    pTotTribEl
      ? { pFed, pEst, pMun }
      : undefined;

  // Bloco completo IBS / CBS (infNFSe/IBSCBS + infDPS/IBSCBS)
  const nfseIbsCbsEl = findDirectChild(infNFSe, ['IBSCBS']);
  let ibscbs: NotaFiscalEstruturada['ibscbs'];

  if (nfseIbsCbsEl || dpsIbsCbsEl) {
    const gIbsCbsTribEl = findFirstByLocalName(dpsIbsCbsEl, ['gIBSCBS']);
    const valoresIbsEl = findDirectChild(nfseIbsCbsEl, ['valores']);
    const ufEl = findFirstByLocalName(valoresIbsEl, ['uf']);
    const munEl = findFirstByLocalName(valoresIbsEl, ['mun']);
    const fedEl = findFirstByLocalName(valoresIbsEl, ['fed']);
    const totCibsEl = findDirectChild(nfseIbsCbsEl, ['totCIBS']);
    const gIbsTotEl = findFirstByLocalName(totCibsEl, ['gIBS']);
    const gIbsUfTotEl = findFirstByLocalName(gIbsTotEl, ['gIBSUFTot']);
    const gIbsMunTotEl = findFirstByLocalName(gIbsTotEl, ['gIBSMunTot']);
    const gCbsTotEl = findFirstByLocalName(totCibsEl, ['gCBS']);

    const vBC = parseDecimal(getText(valoresIbsEl, ['vBC']));
    const exclusoesReducoesBc =
      vBC > 0 && valorServicos > vBC
        ? Math.round((valorServicos - vBC) * 100) / 100
        : 0;

    const pIBSUF = parseDecimal(getText(ufEl, ['pIBSUF']));
    const pRedAliqUF = parseDecimal(getText(ufEl, ['pRedAliqUF']));
    const pAliqEfetUF = parseDecimal(getText(ufEl, ['pAliqEfetUF'])) || pIBSUF;

    const pIBSMun = parseDecimal(getText(munEl, ['pIBSMun']));
    const pRedAliqMun = parseDecimal(getText(munEl, ['pRedAliqMun']));
    const pAliqEfetMun = parseDecimal(getText(munEl, ['pAliqEfetMun'])) || pIBSMun;

    const pCBS = parseDecimal(getText(fedEl, ['pCBS']));
    const pRedAliqCBS = parseDecimal(getText(fedEl, ['pRedAliqCBS']));
    const pAliqEfetCBS = parseDecimal(getText(fedEl, ['pAliqEfetCBS'])) || pCBS;

    const vIBSUF = parseDecimal(getText(gIbsUfTotEl || totCibsEl, ['vIBSUF']));
    const vIBSMun = parseDecimal(getText(gIbsMunTotEl || totCibsEl, ['vIBSMun']));
    const vIBSTot =
      parseDecimal(getText(gIbsTotEl || totCibsEl, ['vIBSTot'])) ||
      Math.round((vIBSUF + vIBSMun) * 100) / 100;
    const vCBS = parseDecimal(getText(gCbsTotEl || totCibsEl, ['vCBS']));
    const vTotalIbsCbs = Math.round((vIBSTot + vCBS) * 100) / 100;
    const vTotNFXml = parseDecimal(getText(totCibsEl, ['vTotNF']));
    const vLiquidoComIbsCbs = vTotNFXml > 0 ? Math.min(vTotNFXml, valorLiquido) : valorLiquido;

    const cLocalidadeIncid = getText(nfseIbsCbsEl, ['cLocalidadeIncid']);
    const xLocalidadeIncid = getText(nfseIbsCbsEl, ['xLocalidadeIncid']);

    ibscbs = {
      cst: getText(gIbsCbsTribEl, ['CST']) || undefined,
      cClassTrib: getText(gIbsCbsTribEl, ['cClassTrib']) || undefined,
      cIndOp: getText(dpsIbsCbsEl, ['cIndOp']) || undefined,
      cLocalidadeIncid: cLocalidadeIncid || undefined,
      xLocalidadeIncid: xLocalidadeIncid || undefined,
      ufIncid: prestadorAddr.uf || undefined,
      exclusoesReducoesBc,
      baseCalculo: vBC,
      pRedAliqUF,
      pRedAliqMun,
      pRedAliqCBS,
      pIBSUF,
      pIBSMun,
      pAliqEfetMun,
      vIBSMun,
      pAliqEfetUF,
      vIBSUF,
      vIBSTot,
      pCBS,
      pAliqEfetCBS,
      vCBS,
      vTotalIbsCbs,
      vLiquidoComIbsCbs,
    };
  }

  const xLocEmi = getText(infNFSe, ['xLocEmi']);
  const xLocPrestacao = getText(infNFSe, ['xLocPrestacao']);
  const xLocIncid = getText(infNFSe, ['xLocIncid']);
  const cLocEmi = getText(infDPS, ['cLocEmi']) || prestadorAddr.codigoMunicipio;

  if (!prestador.endereco.municipio && xLocEmi) {
    prestador.endereco.municipio = xLocEmi;
  }

  return {
    tipoPadrao: 'nfse_nacional',
    modeloDocumento: 'NFSE',
    numero,
    serie: serieDps || '',
    numeroDpsRps: numeroDps || undefined,
    serieDpsRps: serieDps || undefined,
    dataEmissao,
    dataHoraEmissao: dhProc || dhEmi || undefined,
    dataHoraEmissaoNfse: dhProc || undefined,
    dataHoraEmissaoDps: dhEmi || undefined,
    dataCompetenciaCompleta,
    competencia,
    chaveAcesso: chaveAcesso || undefined,
    codigoVerificacao: getText(infNFSe, ['cSeg', 'CodigoVerificacao']) || undefined,
    dataAutorizacao: dhProc || undefined,
    ambienteGerador: ambGer,
    ambiente: tpAmb,
    emitenteTipo,
    situacaoNfse,
    finalidadeNfse,
    municipioGerador: xLocEmi || prestador.endereco.municipio || undefined,
    codigoMunicipioGerador: cLocEmi || undefined,
    ufGerador: prestador.endereco.uf || undefined,
    municipioPrestacao: xLocPrestacao || xLocEmi || undefined,
    ufPrestacao: prestador.endereco.uf || undefined,
    urlVerificacao: chaveAcesso
      ? `https://www.nfse.gov.br/ConsultaPublica/?tpc=1&chave=${chaveAcesso}`
      : undefined,
    prestador,
    tomador,
    destinatario,
    intermediario,
    codigoTributacaoNacional: getText(cServEl, ['cTribNac']) || undefined,
    descricaoTributacaoNacional: getText(infNFSe, ['xTribNac']) || undefined,
    codigoTributacaoMunicipio: getText(cServEl, ['cTribMun']) || undefined,
    codigoNbs: getText(cServEl, ['cNBS']) || undefined,
    discriminacao,
    outrasInformacoes,
    totaisAproximadosTributos,
    tipoTributacaoIss: mapTribIssqn(getText(tribMunEl, ['tribISSQN'])),
    municipioIncidenciaIss: xLocIncid || xLocPrestacao || xLocEmi || undefined,
    ufIncidenciaIss: prestador.endereco.uf || undefined,
    regimeEspecialTributacao: regEspTribLabel,
    tipoImunidadeIss: mapTpImunidade(getText(tribMunEl, ['tpImunidade'])),
    suspensaoExigibilidadeIss: mapTpSusp(getText(exSuspEl, ['tpSusp'])),
    numeroProcessoSuspensao: getText(exSuspEl, ['nProcesso']) || undefined,
    beneficioMunicipal: getText(bmEl, ['nBM']) || undefined,
    calculoBeneficioMunicipal: getText(bmEl, ['vRedBCBM', 'pRedBCBM']) || undefined,
    retencaoIssLabel,
    valorContribSociaisRetidas: valorContribSociaisRetidas > 0 ? valorContribSociaisRetidas : undefined,
    descricaoContribSociaisRetidas:
      valorContribSociaisRetidas > 0
        ? mapTpRetPisCofins(tpRetPisCofins, valorCsll > 0, valorPis > 0 || valorCofins > 0)
        : undefined,
    pisDebitoProprio: pisDebitoProprio > 0 ? pisDebitoProprio : undefined,
    cofinsDebitoProprio: cofinsDebitoProprio > 0 ? cofinsDebitoProprio : undefined,
    ibscbs,
    valores: {
      valorServicos,
      valorDeducoes,
      valorDescontoIncondicionado,
      valorDescontoCondicionado,
      baseCalculoIss,
      aliquotaIss,
      valorIss,
      issRetido,
      valorPis,
      valorCofins,
      valorInss,
      valorIr,
      valorCsll,
      outrasRetencoes: 0,
      valorTotalRetencoes,
      valorLiquido,
      valorTotalNota: valorServicos,
      valorIbs: ibscbs?.vIBSTot,
      valorCbs: ibscbs?.vCBS,
    },
  };
}

// ============================================================================
// PARSER 2: NFS-e MUNICIPAL ABRASF (1.0 / 2.01 / 2.02 / 2.03 / 2.04)
// ============================================================================

function parseNfseAbrasf(nodeEl: Element): NotaFiscalEstruturada {
  const infNfse =
    localNameLower(nodeEl) === 'infnfse'
      ? nodeEl
      : findFirstByLocalName(nodeEl, ['InfNfse', 'InfNFe', 'NFe']) || nodeEl;

  const declEl = findFirstByLocalName(infNfse, ['InfDeclaracaoPrestacaoServico', 'DeclaracaoPrestacaoServico']);
  const rpsEl = findFirstByLocalName(declEl || infNfse, ['IdentificacaoRps', 'Rps']);
  const servicoEl = findFirstByLocalName(declEl || infNfse, ['Servico']);
  const valoresServEl = findFirstByLocalName(servicoEl, ['Valores']);
  const valoresNfseEl = findDirectChild(infNfse, ['ValoresNfse']);

  const numero =
    getText(infNfse, ['Numero', 'NumeroNFe'], true) ||
    getText(infNfse, ['Numero']) ||
    'S/N';

  const codigoVerificacao = getText(infNfse, ['CodigoVerificacao'], true) || getText(infNfse, ['CodigoVerificacao']);
  const dataEmissaoRaw = getText(infNfse, ['DataEmissao', 'DataEmissaoNFe']);
  const competenciaRaw = getText(declEl || infNfse, ['Competencia']);
  const dataEmissao = normalizeIsoDate(dataEmissaoRaw) || normalizeIsoDate(competenciaRaw) || new Date().toISOString().slice(0, 10);
  const competencia = normalizeCompetencia(competenciaRaw, dataEmissao);

  const serieRps = getText(rpsEl, ['Serie']);
  const numeroRps = getText(rpsEl, ['Numero']);

  // Prestador
  const prestEl = findFirstByLocalName(infNfse, ['PrestadorServico', 'Prestador']);
  const prestIdent = findFirstByLocalName(prestEl, ['IdentificacaoPrestador', 'CpfCnpj']) || prestEl;
  const prestContato = findFirstByLocalName(prestEl, ['Contato']);
  const prestEnd = findFirstByLocalName(prestEl, ['Endereco']);
  const optSimplesRaw = getText(declEl || infNfse, ['OptanteSimplesNacional']);
  const optSimplesLabel =
    optSimplesRaw === '1' || optSimplesRaw.toLowerCase() === 'true'
      ? 'Sim (Optante)'
      : optSimplesRaw === '2' || optSimplesRaw.toLowerCase() === 'false'
        ? 'Não Optante'
        : optSimplesRaw || undefined;

  const prestador: NotaParticipante = {
    cnpjCpf: onlyDigits(getText(prestIdent, ['Cnpj', 'Cpf']) || getText(prestEl, ['Cnpj', 'Cpf'])),
    razaoSocial: getText(prestEl, ['RazaoSocial', 'Nome']) || 'Prestador não informado',
    nomeFantasia: getText(prestEl, ['NomeFantasia']) || undefined,
    inscricaoMunicipal: getText(prestIdent, ['InscricaoMunicipal']) || getText(prestEl, ['InscricaoMunicipal']) || undefined,
    telefone: getText(prestContato || prestEl, ['Telefone']) || undefined,
    email: getText(prestContato || prestEl, ['Email']) || undefined,
    endereco: extractAddress(prestEnd),
    optanteSimplesNacional: optSimplesLabel,
    regimeEspecialTributacao: getText(declEl || infNfse, ['RegimeEspecialTributacao']) || undefined,
  };

  // Tomador
  const tomaEl = findFirstByLocalName(declEl || infNfse, ['TomadorServico', 'Tomador']);
  const tomaIdent = findFirstByLocalName(tomaEl, ['IdentificacaoTomador', 'CpfCnpj']) || tomaEl;
  const tomaContato = findFirstByLocalName(tomaEl, ['Contato']);
  const tomaEnd = findFirstByLocalName(tomaEl, ['Endereco']);
  const tomador: NotaParticipante = {
    cnpjCpf: onlyDigits(getText(tomaIdent, ['Cnpj', 'Cpf']) || getText(tomaEl, ['Cnpj', 'Cpf'])),
    razaoSocial: getText(tomaEl, ['RazaoSocial', 'Nome']) || 'Tomador não informado',
    inscricaoMunicipal: getText(tomaIdent, ['InscricaoMunicipal']) || getText(tomaEl, ['InscricaoMunicipal']) || undefined,
    telefone: getText(tomaContato || tomaEl, ['Telefone']) || undefined,
    email: getText(tomaContato || tomaEl, ['Email']) || undefined,
    endereco: extractAddress(tomaEnd),
  };

  // Valores
  const valorServicos = parseDecimal(getText(valoresServEl || servicoEl || infNfse, ['ValorServicos']));
  const valorDeducoes = parseDecimal(getText(valoresServEl, ['ValorDeducoes']));
  const valorDescontoIncondicionado = parseDecimal(getText(valoresServEl, ['DescontoIncondicionado']));
  const valorDescontoCondicionado = parseDecimal(getText(valoresServEl, ['DescontoCondicionado']));

  const baseCalculoIss =
    parseDecimal(getText(valoresNfseEl, ['BaseCalculo'])) ||
    parseDecimal(getText(valoresServEl, ['BaseCalculo'])) ||
    Math.max(0, valorServicos - valorDeducoes - valorDescontoIncondicionado);

  const aliquotaIss = normalizeAliquotaPercent(
    parseDecimal(getText(valoresNfseEl, ['Aliquota'])) ||
      parseDecimal(getText(valoresServEl, ['Aliquota']))
  );

  const valorIssRetidoTag = parseDecimal(getText(valoresServEl, ['ValorIssRetido']));
  const issRetidoRaw = getText(servicoEl || valoresServEl, ['IssRetido']).toLowerCase();
  const issRetido =
    issRetidoRaw === '1' ||
    issRetidoRaw === 'true' ||
    issRetidoRaw === 's' ||
    issRetidoRaw === 'sim' ||
    valorIssRetidoTag > 0;

  const valorIss =
    parseDecimal(getText(valoresNfseEl, ['ValorIss'])) ||
    parseDecimal(getText(valoresServEl, ['ValorIss'])) ||
    valorIssRetidoTag;

  const valorPis = parseDecimal(getText(valoresServEl, ['ValorPis']));
  const valorCofins = parseDecimal(getText(valoresServEl, ['ValorCofins']));
  const valorInss = parseDecimal(getText(valoresServEl, ['ValorInss']));
  const valorIr = parseDecimal(getText(valoresServEl, ['ValorIr']));
  const valorCsll = parseDecimal(getText(valoresServEl, ['ValorCsll']));
  const outrasRetencoes = parseDecimal(getText(valoresServEl, ['OutrasRetencoes']));

  const valorTotalRetencoes =
    Math.round(
      ((issRetido ? valorIss : 0) + valorPis + valorCofins + valorInss + valorIr + valorCsll + outrasRetencoes) * 100
    ) / 100;

  const valorLiquidoXml =
    parseDecimal(getText(valoresNfseEl, ['ValorLiquidoNfse'])) ||
    parseDecimal(getText(valoresServEl, ['ValorLiquidoNfse']));

  const valorLiquido =
    valorLiquidoXml > 0
      ? valorLiquidoXml
      : Math.max(
          0,
          Math.round(
            (valorServicos - valorDescontoIncondicionado - valorDescontoCondicionado - valorTotalRetencoes) * 100
          ) / 100
        );

  const orgaoGeradorEl = findFirstByLocalName(infNfse, ['OrgaoGerador']);
  const ufGerador = getText(orgaoGeradorEl, ['Uf']) || prestador.endereco.uf || '';
  const munGerador = prestador.endereco.municipio || getText(orgaoGeradorEl, ['CodigoMunicipio']) || '';
  const cancelamentoEl = findFirstByLocalName(nodeEl, ['NfseCancelamento']);
  const isCanceladaAbrasf = Boolean(cancelamentoEl);
  const canceladaEmAbrasf = getText(cancelamentoEl, ['DataHora', 'DataHoraCancelamento']) || undefined;
  const motivoCancelAbrasf = getText(cancelamentoEl, ['CodigoCancelamento', 'MotivoCancelamento']) || undefined;

  return {
    tipoPadrao: 'nfse_abrasf',
    modeloDocumento: 'NFSE',
    numero,
    serie: serieRps || '',
    numeroDpsRps: numeroRps || undefined,
    serieDpsRps: serieRps || undefined,
    dataEmissao,
    dataHoraEmissao: dataEmissaoRaw || undefined,
    competencia,
    codigoVerificacao: codigoVerificacao || undefined,
    municipioGerador: munGerador || undefined,
    ufGerador: ufGerador ? ufGerador.toUpperCase() : undefined,
    municipioPrestacao: getText(servicoEl, ['MunicipioIncidencia', 'CodigoMunicipio']) || munGerador || undefined,
    situacaoNfse: isCanceladaAbrasf ? 'NFS-e Cancelada' : 'NFS-e Gerada',
    cancelada: isCanceladaAbrasf || undefined,
    canceladaEm: canceladaEmAbrasf,
    motivoCancelamento: motivoCancelAbrasf,
    prestador,
    tomador,
    itemListaServico: getText(servicoEl, ['ItemListaServico']) || undefined,
    codigoTributacaoMunicipio: getText(servicoEl, ['CodigoTributacaoMunicipio']) || undefined,
    codigoNbs: getText(servicoEl, ['CodigoCnae']) || undefined,
    discriminacao: getText(servicoEl, ['Discriminacao']) || '',
    outrasInformacoes: getText(infNfse, ['OutrasInformacoes']) || undefined,
    valores: {
      valorServicos,
      valorDeducoes,
      valorDescontoIncondicionado,
      valorDescontoCondicionado,
      baseCalculoIss,
      aliquotaIss,
      valorIss,
      issRetido,
      valorPis,
      valorCofins,
      valorInss,
      valorIr,
      valorCsll,
      outrasRetencoes,
      valorTotalRetencoes,
      valorLiquido,
      valorTotalNota: valorServicos,
    },
  };
}

// ============================================================================
// PARSER 3: NF-e MODELO 55 (SEFAZ / PADRÃO DF COM SERVIÇOS E CONJUGADAS)
// ============================================================================

function parseNfeModelo55(rootEl: Element): NotaFiscalEstruturada {
  const infNFe =
    localNameLower(rootEl) === 'infnfe'
      ? rootEl
      : findFirstByLocalName(rootEl, ['infNFe']);
  const infProt = findFirstByLocalName(rootEl, ['infProt']);

  const ide = findDirectChild(infNFe, ['ide']);
  const emit = findDirectChild(infNFe, ['emit']);
  const dest = findDirectChild(infNFe, ['dest']);
  const total = findDirectChild(infNFe, ['total']);
  const icmsTot = findFirstByLocalName(total, ['ICMSTot']);
  const issqnTot = findFirstByLocalName(total, ['ISSQNtot']);
  const retTrib = findFirstByLocalName(total, ['retTrib']);
  const cobr = findDirectChild(infNFe, ['cobr']);
  const infAdic = findDirectChild(infNFe, ['infAdic']);

  const rawId = getAttr(infNFe, 'Id');
  const chaveAcesso =
    onlyDigits(getText(infProt, ['chNFe'])) ||
    onlyDigits(rawId.replace(/^NFe/i, ''));

  const numero = getText(ide, ['nNF']) || 'S/N';
  const serie = getText(ide, ['serie']) || '1';
  const dhEmi = getText(ide, ['dhEmi', 'dEmi']);
  const dataEmissao = normalizeIsoDate(dhEmi) || new Date().toISOString().slice(0, 10);
  const competencia = normalizeCompetencia('', dataEmissao);

  const emitEnd = findFirstByLocalName(emit, ['enderEmit']);
  const crt = getText(emit, ['CRT']);
  const crtLabel =
    crt === '1'
      ? 'Simples Nacional'
      : crt === '2'
        ? 'Simples Nacional (Excesso)'
        : crt === '3'
          ? 'Regime Normal'
          : undefined;

  const prestador: NotaParticipante = {
    cnpjCpf: onlyDigits(getText(emit, ['CNPJ', 'CPF'])),
    razaoSocial: getText(emit, ['xNome']) || 'Emitente não informado',
    nomeFantasia: getText(emit, ['xFant']) || undefined,
    inscricaoEstadual: getText(emit, ['IE']) || undefined,
    inscricaoMunicipal: getText(emit, ['IM']) || undefined,
    telefone: getText(emitEnd, ['fone']) || undefined,
    endereco: extractAddress(emitEnd),
    optanteSimplesNacional: crtLabel,
  };

  const destEnd = findFirstByLocalName(dest, ['enderDest']);
  const tomador: NotaParticipante = {
    cnpjCpf: onlyDigits(getText(dest, ['CNPJ', 'CPF'])),
    razaoSocial: getText(dest, ['xNome']) || 'Destinatário não informado',
    inscricaoEstadual: getText(dest, ['IE']) || undefined,
    inscricaoMunicipal: getText(dest, ['IM']) || undefined,
    telefone: getText(destEnd, ['fone']) || undefined,
    email: getText(dest, ['email']) || undefined,
    endereco: extractAddress(destEnd),
  };

  // Itens (<det>)
  const detNodes = getDirectChildren(infNFe, ['det']);
  const itens: NotaItemServicoProduto[] = detNodes.map((det) => {
    const prod = findDirectChild(det, ['prod']);
    const imposto = findDirectChild(det, ['imposto']);
    const issqn = findFirstByLocalName(imposto, ['ISSQN']);
    const icms = findFirstByLocalName(imposto, ['ICMS']);
    const cstVal =
      getText(icms, ['CSOSN', 'CST']) ||
      (issqn ? 'ISS' : '');
    const bc = parseDecimal(getText(issqn, ['vBC'])) || parseDecimal(getText(icms, ['vBC']));
    const vImp = parseDecimal(getText(issqn, ['vISSQN'])) || parseDecimal(getText(icms, ['vICMS']));
    const aliq = parseDecimal(getText(issqn, ['vAliq'])) || parseDecimal(getText(icms, ['pICMS']));

    return {
      codigo: getText(prod, ['cProd']),
      descricao: getText(prod, ['xProd']),
      ncm: getText(prod, ['NCM']),
      cst: cstVal,
      cfop: getText(prod, ['CFOP']),
      unidade: getText(prod, ['uCom']),
      quantidade: parseDecimal(getText(prod, ['qCom'])),
      valorUnitario: parseDecimal(getText(prod, ['vUnCom'])),
      valorTotal: parseDecimal(getText(prod, ['vProd'])),
      baseCalculo: bc,
      valorImposto: vImp,
      aliquota: aliq,
    };
  });

  // Duplicatas (<cobr><dup>)
  const dupNodes = findAllByLocalName(cobr, ['dup']);
  const duplicatas: NotaDuplicata[] = dupNodes.map((dup) => ({
    numero: getText(dup, ['nDup']),
    vencimento: normalizeIsoDate(getText(dup, ['dVenc'])),
    valor: parseDecimal(getText(dup, ['vDup'])),
  }));

  const vServIss = parseDecimal(getText(issqnTot, ['vServ']));
  const vProd = parseDecimal(getText(icmsTot, ['vProd']));
  const vNF = parseDecimal(getText(icmsTot, ['vNF']));
  const vDesc = parseDecimal(getText(icmsTot, ['vDesc'])) + parseDecimal(getText(issqnTot, ['vDescIncond']));
  const vDescCond = parseDecimal(getText(issqnTot, ['vDescCond']));
  const vDeducao = parseDecimal(getText(issqnTot, ['vDeducao']));

  const valorServicos = vServIss > 0 ? vServIss : vNF > 0 ? vNF : vProd;
  const baseCalculoIss = parseDecimal(getText(issqnTot, ['vBC']));
  const valorIss = parseDecimal(getText(issqnTot, ['vISS']));
  const valorIssRet = parseDecimal(getText(issqnTot, ['vISSRet']));
  const issRetido = valorIssRet > 0;
  const aliquotaIss =
    baseCalculoIss > 0 && valorIss > 0
      ? Math.round((valorIss / baseCalculoIss) * 10000) / 100
      : itens.find((i) => (i.aliquota || 0) > 0)?.aliquota || 0;

  const valorPis = parseDecimal(getText(retTrib, ['vRetPIS']));
  const valorCofins = parseDecimal(getText(retTrib, ['vRetCOFINS']));
  const valorCsll = parseDecimal(getText(retTrib, ['vRetCSLL']));
  const valorIr = parseDecimal(getText(retTrib, ['vIRRF']));
  const valorInss = parseDecimal(getText(retTrib, ['vRetPrev']));

  const valorTotalRetencoes =
    Math.round((valorIssRet + valorPis + valorCofins + valorCsll + valorIr + valorInss) * 100) / 100;

  const valorTotalNota = vNF > 0 ? vNF : valorServicos;
  const valorLiquido = Math.max(0, Math.round((valorTotalNota - valorTotalRetencoes) * 100) / 100);

  const infCpl = getText(infAdic, ['infCpl']);
  const infAdFisco = getText(infAdic, ['infAdFisco']);
  const discriminacao = itens.map((i) => i.descricao).filter(Boolean).join(' | ') || getText(ide, ['natOp']);

  const nfeCStat = getText(infProt, ['cStat']);
  const nfeCancelada = ['101', '151'].includes(nfeCStat);

  return {
    tipoPadrao: 'nfe_servico',
    modeloDocumento: getText(ide, ['mod']) || '55',
    numero,
    serie,
    dataEmissao,
    dataHoraEmissao: dhEmi || undefined,
    competencia,
    chaveAcesso: chaveAcesso || undefined,
    protocoloAutorizacao: getText(infProt, ['nProt']) || undefined,
    dataAutorizacao: getText(infProt, ['dhRecbto']) || undefined,
    cancelada: nfeCancelada || undefined,
    canceladaEm: nfeCancelada ? getText(infProt, ['dhRecbto']) || undefined : undefined,
    protocoloCancelamento: nfeCancelada ? getText(infProt, ['nProt']) || undefined : undefined,
    codigoEventoCancelamento: nfeCancelada ? nfeCStat || undefined : undefined,
    motivoCancelamento: nfeCancelada
      ? getText(infProt, ['xMotivo']) || 'NF-e Cancelada na SEFAZ'
      : undefined,
    naturezaOperacao: getText(ide, ['natOp']) || 'PRESTAÇÃO DE SERVIÇOS',
    tipoOperacaoNfe: getText(ide, ['tpNF']) || '1',
    municipioGerador: prestador.endereco.municipio || undefined,
    ufGerador: prestador.endereco.uf || undefined,
    prestador,
    tomador,
    discriminacao,
    outrasInformacoes: [infCpl, infAdFisco].filter(Boolean).join('\n') || undefined,
    itens,
    duplicatas: duplicatas.length > 0 ? duplicatas : undefined,
    valores: {
      valorServicos,
      valorProdutos: vProd,
      valorDeducoes: vDeducao,
      valorDescontoIncondicionado: vDesc,
      valorDescontoCondicionado: vDescCond,
      baseCalculoIss,
      aliquotaIss,
      valorIss: issRetido && valorIss === 0 ? valorIssRet : valorIss,
      issRetido,
      valorPis,
      valorCofins,
      valorInss,
      valorIr,
      valorCsll,
      outrasRetencoes: 0,
      valorTotalRetencoes,
      valorLiquido,
      valorTotalNota,
      baseCalculoIcms: parseDecimal(getText(icmsTot, ['vBC'])),
      valorIcms: parseDecimal(getText(icmsTot, ['vICMS'])),
      baseCalculoIcmsSt: parseDecimal(getText(icmsTot, ['vBCST'])),
      valorIcmsSt: parseDecimal(getText(icmsTot, ['vST'])),
      valorFrete: parseDecimal(getText(icmsTot, ['vFrete'])),
      valorSeguro: parseDecimal(getText(icmsTot, ['vSeg'])),
      valorOutrasDespesas: parseDecimal(getText(icmsTot, ['vOutro'])),
      valorIpi: parseDecimal(getText(icmsTot, ['vIPI'])),
    },
  };
}

// ============================================================================
// DETECÇÃO MULTI-PADRÃO & DESDOBRAMENTO DE LOTES XML
// ============================================================================

export function buildDeduplicationKey(nota: NotaFiscalEstruturada): string {
  const chave = onlyDigits(nota.chaveAcesso);
  if (chave && chave.length >= 40) {
    return `${nota.tipoPadrao}:chave:${chave}`;
  }
  const prestDoc = onlyDigits(nota.prestador.cnpjCpf) || 'sem_prest';
  const tomaDoc = onlyDigits(nota.tomador.cnpjCpf) || 'sem_toma';
  const num = String(nota.numero || '').replace(/^0+/, '') || '0';
  const serie = String(nota.serie || '').trim() || '0';
  const verif = String(nota.codigoVerificacao || '').trim().toUpperCase();
  const data = nota.dataEmissao || 'sem_data';
  return `${nota.tipoPadrao}:${prestDoc}:${num}:${serie}:${verif || data}:${tomaDoc}`;
}

export function buildDiscriminacaoResumo(nota: NotaFiscalEstruturada): string {
  const clean = String(nota.discriminacao || nota.descricaoTributacaoNacional || nota.naturezaOperacao || '')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.slice(0, 180);
}

export function parseXmlFileToCandidates(fileName: string, xmlText: string): ParsedXmlNotaCandidate[] {
  const cleanXml = xmlText.replace(/^\uFEFF/, '').trim();
  if (!cleanXml) {
    throw new Error('Arquivo XML vazio.');
  }
  if (new Blob([cleanXml]).size > MAX_XML_FILE_BYTES) {
    throw new Error('Arquivo excede o limite de 10 MB.');
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString(cleanXml, 'application/xml');
  const parserError = doc.getElementsByTagName('parsererror')[0];
  if (parserError) {
    throw new Error('Sintaxe XML inválida ou arquivo corrompido.');
  }

  const root = doc.documentElement;
  if (!root) {
    throw new Error('Estrutura raiz do XML não encontrada.');
  }

  const rootName = localNameLower(root);
  const candidates: ParsedXmlNotaCandidate[] = [];

  const pushCandidate = (nota: NotaFiscalEstruturada, rawXmlSnippet: string, suffixIndex?: number) => {
    // Classifica no mês de Competência (ex.: nota emitida em dez/2026 com competência nov/2026 vai para 2026-11),
    // usando o mês da data de emissão como fallback (ex.: NF-e Modelo 55 sem tag de competência).
    const mesCompetencia = /^\d{4}-\d{2}$/.test(nota.competencia) ? nota.competencia : '';
    const mesEmissao =
      mesCompetencia ||
      (/^\d{4}-\d{2}/.test(nota.dataEmissao)
        ? nota.dataEmissao.slice(0, 7)
        : normalizeCompetencia(nota.competencia));
    const displayFileName =
      suffixIndex && suffixIndex > 1
        ? fileName.replace(/\.xml$/i, `_nota_${nota.numero || suffixIndex}.xml`)
        : fileName;
    candidates.push({
      fileName: displayFileName,
      rawXml: rawXmlSnippet,
      nota,
      chaveDeduplicacao: buildDeduplicationKey(nota),
      mesEmissao,
      discriminacaoResumo: buildDiscriminacaoResumo(nota),
    });
  };

  // Caso 1: NF-e Modelo 55 (<nfeProc> ou <NFe>)
  const infNFeNodes = findAllByLocalName(doc, ['infNFe']);
  if (infNFeNodes.length > 0 && (rootName === 'nfeproc' || rootName === 'nfe' || findFirstByLocalName(doc, ['NFe']))) {
    const nfeProcs = findAllByLocalName(doc, ['nfeProc']);
    if (nfeProcs.length > 1) {
      nfeProcs.forEach((procEl, idx) => {
        pushCandidate(parseNfeModelo55(procEl), serializeElementToXml(procEl), idx + 1);
      });
      return candidates;
    }
    pushCandidate(parseNfeModelo55(root), cleanXml);
    return candidates;
  }

  // Caso 2: NFS-e Padrão Nacional (SNNFSe / ADN — <NFSe><infNFSe> ou <DPS><infDPS>)
  const infNFSeNacionalNodes = findAllByLocalName(doc, ['infNFSe']).filter(
    (el) => Boolean(findFirstByLocalName(el, ['infDPS', 'nNFSe', 'xLocEmi']))
  );
  if (infNFSeNacionalNodes.length > 0) {
    const nfseNodes = findAllByLocalName(doc, ['NFSe']).filter((el) =>
      Boolean(findFirstByLocalName(el, ['infNFSe']))
    );
    if (nfseNodes.length > 1) {
      nfseNodes.forEach((el, idx) => {
        pushCandidate(parseNfseNacional(el), serializeElementToXml(el), idx + 1);
      });
      return candidates;
    }
    pushCandidate(parseNfseNacional(nfseNodes[0] || root), cleanXml);
    return candidates;
  }

  // Standalone DPS (Padrão Nacional)
  if (rootName === 'dps' || findFirstByLocalName(doc, ['infDPS'])) {
    pushCandidate(parseNfseNacional(root), cleanXml);
    return candidates;
  }

  // Caso 3: NFS-e Municipal ABRASF (suporta 1 nota ou lote com múltiplas <CompNfse> / <Nfse>)
  const compNfseNodes = findAllByLocalName(doc, ['CompNfse']);
  if (compNfseNodes.length > 1) {
    compNfseNodes.forEach((el, idx) => {
      pushCandidate(parseNfseAbrasf(el), serializeElementToXml(el), idx + 1);
    });
    return candidates;
  }
  if (compNfseNodes.length === 1) {
    pushCandidate(parseNfseAbrasf(compNfseNodes[0]), cleanXml);
    return candidates;
  }

  const abrasfNfseNodes = findAllByLocalName(doc, ['Nfse']).filter((el) =>
    Boolean(findFirstByLocalName(el, ['InfNfse', 'Numero', 'PrestadorServico', 'Servico']))
  );
  if (abrasfNfseNodes.length > 1) {
    abrasfNfseNodes.forEach((el, idx) => {
      pushCandidate(parseNfseAbrasf(el), serializeElementToXml(el), idx + 1);
    });
    return candidates;
  }
  if (abrasfNfseNodes.length === 1) {
    pushCandidate(parseNfseAbrasf(abrasfNfseNodes[0]), cleanXml);
    return candidates;
  }

  if (findFirstByLocalName(doc, ['InfNfse', 'PrestadorServico', 'TomadorServico', 'Discriminacao'])) {
    pushCandidate(parseNfseAbrasf(root), cleanXml);
    return candidates;
  }

  throw new Error('Formato de XML fiscal não reconhecido (esperado NFS-e Nacional, ABRASF ou NF-e).');
}

const CONFIRMED_ADN_CANCEL_EVENT_TAGS = ['e101101', 'e105102', 'e105104', 'e305101'] as const;

export function parseXmlCancellationEvents(fileName: string, xmlText: string): ParsedXmlCancellationEvent[] {
  const cleanXml = xmlText.replace(/^\uFEFF/, '').trim();
  if (!cleanXml || new Blob([cleanXml]).size > MAX_XML_FILE_BYTES) {
    return [];
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString(cleanXml, 'application/xml');
  if (doc.getElementsByTagName('parsererror')[0]) {
    return [];
  }

  const root = doc.documentElement;
  if (!root) return [];

  // Ignora XMLs que contêm a nota completa (esses são tratados por parseXmlFileToCandidates)
  if (findFirstByLocalName(doc, ['infNFSe', 'infNFe', 'InfNfse', 'CompNfse'])) {
    return [];
  }

  const events: ParsedXmlCancellationEvent[] = [];

  // 1) Evento oficial ADN NFS-e Nacional (<evento><infEvento>...<e101101|e105102|e105104|e305101>)
  const infEventoNodes = findAllByLocalName(doc, ['infEvento']);
  for (const infEvento of infEventoNodes) {
    // 1a) ADN NFS-e Nacional
    const matchedTagName = CONFIRMED_ADN_CANCEL_EVENT_TAGS.find((tag) =>
      Boolean(findFirstByLocalName(infEvento, [tag]))
    );
    if (matchedTagName) {
      const eventTagEl = findFirstByLocalName(infEvento, [matchedTagName]);
      const infPedReg = findFirstByLocalName(infEvento, ['infPedReg']) || infEvento;
      const dhProc = getText(infEvento, ['dhProc']);
      const nProt = getText(infEvento, ['nProt']);
      const rawEvtId = getAttr(infEvento, 'Id');
      const isProtocolled = Boolean(dhProc || nProt || /^EVT/i.test(rawEvtId));
      const chaveAcesso = onlyDigits(getText(infPedReg, ['chNFSe']) || getText(infEvento, ['chNFSe']));

      if (isProtocolled && chaveAcesso.length >= 40) {
        const canceladaEm = dhProc || getText(infPedReg, ['dhEvento']) || undefined;
        const motivo =
          getText(eventTagEl, ['xMotivo']) ||
          getText(eventTagEl, ['xDesc']) ||
          getText(infEvento, ['xMotivo']) ||
          undefined;
        const protocolo = nProt || rawEvtId.replace(/^EVT/i, '') || undefined;
        events.push({
          fileName,
          chaveAcesso,
          codigoEvento: matchedTagName,
          canceladaEm,
          motivoCancelamento: motivo,
          protocoloCancelamento: protocolo,
        });
      }
      continue;
    }

    // 1b) Evento SEFAZ NF-e (<procEventoNFe> com tpEvento 110111 ou 110112 e retorno homologado 135/136/155)
    const tpEvento = getText(infEvento, ['tpEvento']);
    if (tpEvento === '110111' || tpEvento === '110112') {
      const procContainer = infEvento.closest('procEventoNFe') || root;
      const retEvento = findFirstByLocalName(procContainer, ['retEvento']);
      const retInfEvento = findFirstByLocalName(retEvento, ['infEvento']) || retEvento;
      const retCStat = getText(retInfEvento, ['cStat']);
      const isHomologado = ['135', '136', '155'].includes(retCStat);
      const chaveAcesso = onlyDigits(getText(infEvento, ['chNFe']) || getText(retInfEvento, ['chNFe']));

      if (isHomologado && chaveAcesso.length >= 40) {
        const canceladaEm =
          getText(retInfEvento, ['dhRegEvento']) ||
          getText(infEvento, ['dhEvento']) ||
          undefined;
        const motivo =
          getText(infEvento, ['xJust']) ||
          getText(retInfEvento, ['xMotivo']) ||
          'Cancelamento homologado na SEFAZ';
        const protocolo = getText(retInfEvento, ['nProt']) || undefined;
        events.push({
          fileName,
          chaveAcesso,
          codigoEvento: tpEvento,
          canceladaEm,
          motivoCancelamento: motivo,
          protocoloCancelamento: protocolo,
        });
      }
    }
  }

  return events;
}

// ============================================================================
// VINCULAÇÃO AUTOMÁTICA POR CNPJ DO CONDOMÍNIO
// ============================================================================

export function isValidCnpj(raw: string): boolean {
  const digits = onlyDigits(raw);
  if (digits.length !== 14 || /^(\d)\1{13}$/.test(digits)) return false;

  const calcDigit = (slice: string, weights: number[]): number => {
    let sum = 0;
    for (let i = 0; i < weights.length; i++) {
      sum += Number(slice[i]) * weights[i];
    }
    const rem = sum % 11;
    return rem < 2 ? 0 : 11 - rem;
  };

  const d1 = calcDigit(digits.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const d2 = calcDigit(digits.slice(0, 13), [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return Number(digits[12]) === d1 && Number(digits[13]) === d2;
}

export function extractCondominioCnpj(cond: CondominioItem): string {
  const candidates = [
    cond.cnpj,
    cond.raw?.st_cpf_cond,
    cond.raw?.ST_CPF_COND,
    cond.raw?.st_cnpj_cond,
    cond.raw?.ST_CNPJ_COND,
    cond.raw?.cnpj,
  ];
  for (const c of candidates) {
    const digits = onlyDigits(String(c ?? ''));
    if (digits.length === 14) return digits;
  }
  return '';
}

export function buildCondominioCnpjMap(condominios: CondominioItem[]): Map<string, CondominioItem> {
  const map = new Map<string, CondominioItem>();
  for (const cond of condominios || []) {
    if (!cond || String(cond.id) === '-1') continue;
    const cnpj = extractCondominioCnpj(cond);
    if (cnpj.length === 14) {
      map.set(cnpj, cond);
    }
  }
  return map;
}

// ============================================================================
// COMPRESSÃO & DESCOMPRESSÃO GZIP (WEB STREAMS NATIVO COM FALLBACK SEGURO)
// ============================================================================

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function compressXmlString(xml: string): Promise<{
  compressao: 'gzip' | 'plain';
  base64: string;
  originalBytes: number;
  compressedBytes: number;
}> {
  const rawBytes = new TextEncoder().encode(xml);
  const originalBytes = rawBytes.byteLength;

  if (typeof CompressionStream !== 'undefined' && typeof Blob !== 'undefined') {
    try {
      const compressedStream = new Blob([rawBytes])
        .stream()
        .pipeThrough(new CompressionStream('gzip'));
      const compressedBuf = await new Response(compressedStream).arrayBuffer();
      const compressedArr = new Uint8Array(compressedBuf);
      return {
        compressao: 'gzip',
        base64: uint8ArrayToBase64(compressedArr),
        originalBytes,
        compressedBytes: compressedArr.byteLength,
      };
    } catch {
      // Fallback para plain UTF-8 base64
    }
  }

  return {
    compressao: 'plain',
    base64: uint8ArrayToBase64(rawBytes),
    originalBytes,
    compressedBytes: originalBytes,
  };
}

export async function decompressXmlString(
  base64: string,
  compressao: 'gzip' | 'plain'
): Promise<string> {
  const bytes = base64ToUint8Array(base64);
  if (compressao === 'gzip' && typeof DecompressionStream !== 'undefined' && typeof Blob !== 'undefined') {
    const decompressedStream = new Blob([bytes])
      .stream()
      .pipeThrough(new DecompressionStream('gzip'));
    const decompressedBuf = await new Response(decompressedStream).arrayBuffer();
    return new TextDecoder('utf-8').decode(decompressedBuf);
  }
  return new TextDecoder('utf-8').decode(bytes);
}
