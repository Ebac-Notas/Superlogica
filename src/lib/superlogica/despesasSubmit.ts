import { getEdgeFunctionUrl, DEFAULT_SUPABASE_ANON_KEY } from "../supabase";
import { queuedSuperlogicaFetch as fetch } from "../superlogicaQueue";
import {
  DespesaItem,
  DespesaParcelaResumo,
  resolveTipoDocumentoId,
  resolveGrupoSaldo,
} from "../../types";
import { useDebugStore } from "../debugStore";
import {
  getCondominioClosingDateIso,
  checkDateAgainstClosingPeriod,
} from "../closingDateGuard";
import {
  getSuperlogicaHeaders,
  clearSuperlogicaCache,
} from "./core";
import { resolveCondominioClosingDateIso } from "./condominios";
import {
  isTempLocalFavorecidoId,
  extractSuperlogicaStatusError,
  resolveOrCreateFavorecidoId,
} from "./favorecidos";
import {
  SubmitDespesaInput,
  isValidAnalyticalAccountCode,
  pickValidAnalyticalAccountCode,
  formatDataSuperlogica,
  normalizeSuperlogicaDateToIso,
  parseSafeNumber,
  roundMoney,
  cleanStr,
  unidadeConsumoToFlag,
} from "./despesasHelpers";
import { parseApiDespesaRaw } from "./despesasParsers";
import { fetchDespesaDetalhe } from "./despesasReads";
import { resolveDominantGrupoSaldo, syncLinkedRetencoesGrupoSaldo } from "./despesasMutations";
import { liquidarDespesa } from "./despesasLiquidacao";

export async function submitDespesa(
  accessToken: string,
  payload: SubmitDespesaInput
): Promise<{ success: boolean; data?: any; error?: string }> {
  const baseUrl = getEdgeFunctionUrl();

  if (!payload.ID_CONDOMINIO_COND || payload.ID_CONDOMINIO_COND === '-1' || payload.ID_CONDOMINIO_COND === '0') {
    return {
      success: false,
      error: 'ID do condomínio não especificado ou inválido.',
    };
  }

  // Trava de segurança contábil: permite lançamento com vencimento ou data do documento em mês fechado,
  // mas bloqueia estritamente qualquer liquidação imediata em data igual ou anterior ao fechamento.
  const hasImmediateLiq = Boolean(
    payload.IS_LIQUIDADA_IMEDIATA ||
      payload.cadastrarComLiquidacao ||
      payload.FL_LIQUIDAR_DES === '1' ||
      payload.FL_PAGA_DES === '1' ||
      payload.DT_LIQUIDACAO_PDES ||
      payload.DT_LIQUIDACAO_DES ||
      payload.DT_PAGAMENTO_PDES ||
      payload.dataLiquidacao
  );
  if (hasImmediateLiq) {
    const closingDateIso = await resolveCondominioClosingDateIso(
      accessToken,
      String(payload.ID_CONDOMINIO_COND).trim()
    );
    if (closingDateIso) {
      const liqDateCandidate =
        payload.DT_LIQUIDACAO_PDES ||
        payload.DT_LIQUIDACAO_DES ||
        payload.DT_PAGAMENTO_PDES ||
        payload.dataLiquidacao ||
        payload.DT_DESPESA_DES ||
        payload.DT_VENCIMENTO_DES;
      const blockedMsg = checkDateAgainstClosingPeriod(
        liqDateCandidate,
        closingDateIso,
        'a data de liquidação'
      );
      if (blockedMsg) {
        return { success: false, error: blockedMsg };
      }
    }
  }

  const formaPag = String(payload.ID_FORMA_PAG ?? payload.ID_FORMAPAGAMENTO_FPG ?? '0');
  const rawPrimaryConta = String(payload.ST_CONTA_CONT || payload.ID_PLANODECONTAS_PLC || '').trim();

  // Validar códigos de conta analítica antes de enviar à Superlógica
  // Evita erro 500 "Conta categoria inválida : '15'" quando um ID numérico de plano de contas vaza para ST_CONTA_CONT
  if (payload.apropriacoes && payload.apropriacoes.length > 0) {
    for (const ap of payload.apropriacoes) {
      const candidate = String(ap.conta || rawPrimaryConta || '').trim();
      if (!isValidAnalyticalAccountCode(candidate)) {
        return {
          success: false,
          error: `Conta contábil inválida ("${candidate || 'não informada'}"). Selecione uma conta analítica válida no plano de contas (ex: 2.1.1) antes de lançar.`,
        };
      }
    }
  } else if (!isValidAnalyticalAccountCode(rawPrimaryConta)) {
    return {
      success: false,
      error: `Conta contábil inválida ("${rawPrimaryConta || 'não informada'}"). Selecione uma conta analítica válida no plano de contas (ex: 2.1.1) antes de lançar.`,
    };
  }

  const contaContabil = isValidAnalyticalAccountCode(rawPrimaryConta)
    ? rawPrimaryConta
    : String(payload.apropriacoes?.[0]?.conta || '').trim();
  const descricaoConta = String(payload.ST_DESCRICAO_CONT || contaContabil).trim();
  const fornecedor = String(payload.ST_NOME_CON || 'Fornecedor Diversos').trim();
  const parseMonetaryValue = (val: unknown): number => {
    if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
    if (val === null || val === undefined) return 0;
    const sanitized = String(val).trim().replace(/[^0-9.,-]/g, '');
    if (!sanitized || sanitized === '-') return 0;
    let parsed: number;
    if (sanitized.includes(',') && sanitized.includes('.')) {
      parsed =
        sanitized.lastIndexOf(',') > sanitized.lastIndexOf('.')
          ? parseFloat(sanitized.replace(/\./g, '').replace(',', '.'))
          : parseFloat(sanitized.replace(/,/g, ''));
    } else if (sanitized.includes(',')) {
      parsed = parseFloat(sanitized.replace(',', '.'));
    } else if (sanitized.includes('.')) {
      const parts = sanitized.split('.');
      parsed =
        parts.length === 2 && parts[1].length >= 1 && parts[1].length <= 2
          ? parseFloat(sanitized)
          : parseFloat(sanitized.replace(/\./g, ''));
    } else {
      parsed = parseFloat(sanitized);
    }
    return isNaN(parsed) ? 0 : parsed;
  };

  const valorNum = parseMonetaryValue(payload.VL_VALOR_DES);
  const flRec = payload.FL_RECORRENTE_DES !== undefined ? String(payload.FL_RECORRENTE_DES) : '-1';
  const flRecManual = flRec === '1' || flRec === '2' ? '1' : '0';

  let idContato = String(payload.ID_CONTATO_CON || '').trim();
  let idFavorecido = String(payload.ID_FAVORECIDO_CON || '').trim();
  const cpfCnpjFornecedor = String(payload.ST_CPF_CON || payload.ST_CNPJ_CON || '').trim();
  const nomeRecebedor = String(payload.ST_NOMERECEBEDOR_FAV || fornecedor).trim();
  const isDistinctRecebedor =
    Boolean(nomeRecebedor) &&
    nomeRecebedor.trim().toLowerCase() !== fornecedor.trim().toLowerCase();
  const parcelasList = Array.isArray(payload.parcelas) && payload.parcelas.length > 0 ? payload.parcelas : null;
  const numParcelas = parcelasList
    ? String(parcelasList.length)
    : payload.NM_PARCELAS
      ? String(payload.NM_PARCELAS)
      : '1';
  const parcelaInicialNum = payload.NM_PARCELAINICIAL !== undefined ? Math.max(1, parseInt(String(payload.NM_PARCELAINICIAL), 10) || 1) : 1;

  // If no valid numeric Superlógica contact ID was provided (or a temporary timestamp ID was passed),
  // automatically resolve or register the supplier (prioritizing exact CNPJ match when provided)
  if (!idContato || isTempLocalFavorecidoId(idContato)) {
    try {
      const resolvedId = await resolveOrCreateFavorecidoId(
        accessToken,
        String(payload.ID_CONDOMINIO_COND).trim(),
        fornecedor,
        formaPag,
        undefined,
        cpfCnpjFornecedor || undefined
      );
      if (resolvedId && !isTempLocalFavorecidoId(resolvedId)) {
        idContato = resolvedId;
      }
    } catch (favErr) {
      console.warn('[submitDespesa] Auto-resolução do fornecedor:', favErr);
    }
  }

  // Se for reembolso (favorecido diferente do fornecedor) sem ID_FAVORECIDO_CON explícito, tenta resolver o ID do recebedor
  if ((!idFavorecido || isTempLocalFavorecidoId(idFavorecido)) && isDistinctRecebedor) {
    try {
      const resolvedFavId = await resolveOrCreateFavorecidoId(
        accessToken,
        String(payload.ID_CONDOMINIO_COND).trim(),
        nomeRecebedor,
        formaPag
      );
      if (resolvedFavId && !isTempLocalFavorecidoId(resolvedFavId)) {
        idFavorecido = resolvedFavId;
      }
    } catch (favErr) {
      console.warn('[submitDespesa] Auto-resolução do favorecido (reembolso):', favErr);
    }
  }

  if (!idFavorecido || isTempLocalFavorecidoId(idFavorecido)) {
    idFavorecido = idContato;
  }

  const firstParcelaVencSource = parcelasList?.[0]?.vencimento || payload.DT_VENCIMENTO_DES;
  const dtVenc = formatDataSuperlogica(firstParcelaVencSource);
  const dtDesp = formatDataSuperlogica(payload.DT_DESPESA_DES || firstParcelaVencSource);

  // Body structure according to official Superlógica API specification:
  // https://api.superlogica.net/v2/condor/despesas/
  const body: Record<string, any> = {
    acao: 'cadastrar_despesa',
    ID_CONDOMINIO_COND: String(payload.ID_CONDOMINIO_COND).trim(),
    ST_NOME_CON: fornecedor,
    ST_NOMERECEBEDOR_FAV: nomeRecebedor,
    DT_VENCIMENTOPRIMEIRAPARCELA: dtVenc,
    ID_FORMA_PAG: formaPag,
    NM_PARCELAS: numParcelas,
    DT_DESPESA_DES: dtDesp,
    FL_RECORRENTE_DES: flRec,
    FL_RECORRENTEMANUAL_DES: flRecManual,
    ST_DOCUMENTO_DES: payload.ST_DOCUMENTO_DES || '',
    ST_SERIENOTA_DES: payload.ST_SERIENOTA_DES || '',
    ID_TIPO_DOC: payload.ID_TIPO_DOC || '1',
    ST_OBSERVACOES_DES: payload.ST_OBSERVACOES_DES || '',
  };

  if (parcelaInicialNum > 1) {
    body.NM_PARCELAINICIAL = String(parcelaInicialNum);
  }

  // Handle Retenções de Impostos primeiro para conhecer o total retido antes de montar DESPESA_PARCELA
  const targetCreateGs = resolveDominantGrupoSaldo(
    payload.apropriacoes,
    payload.ID_GRUPOSALDO_GS || payload.ST_NOMEGRUPOSALDO_GS
  );
  let totalRetido = 0;
  let validRetsCount = 0;
  const retencaoDatesIso: string[] = [];
  if (payload.retencoes && payload.retencoes.length > 0) {
    const validRets = payload.retencoes.filter((ret) => {
      const vRet = parseMonetaryValue(ret.valor);
      return !!ret.imposto && vRet > 0;
    });

    if (validRets.length > 0) {
      validRetsCount = validRets.length;
      const parsedTotalDoc =
        payload.VL_VALORDOCUMENTO_DES !== undefined ? parseMonetaryValue(payload.VL_VALORDOCUMENTO_DES) : 0;
      const totalNf = parsedTotalDoc > 0 ? parsedTotalDoc : valorNum;
      body.VL_RV2_TOTALNF_DES = totalNf.toFixed(2);

      validRets.forEach((ret, idx) => {
        const vRet = parseMonetaryValue(ret.valor);
        if (ret.reter) {
          totalRetido = Math.round((totalRetido + vRet) * 100) / 100;
        }
        const vAliq = ret.aliquota ? parseFloat(String(ret.aliquota).replace(',', '.')) : undefined;
        const retVencSource = ret.vencimento || payload.DT_VENCIMENTO_DES;
        const retVencIso = normalizeSuperlogicaDateToIso(retVencSource);
        if (retVencIso) retencaoDatesIso.push(retVencIso);

        body[`RETENCOES[${idx}][ID_RV2_IMPOSTO_DES]`] = String(ret.imposto || '2');
        body[`RETENCOES[${idx}][DT_VENCIMENTO_PDES]`] = formatDataSuperlogica(retVencSource);
        body[`RETENCOES[${idx}][FL_RETERIMPOSTO_DES]`] = ret.reter ? '1' : '0';
        // Campo oficial exigido pela Superlógica para reconhecer e gerar a retenção
        body[`RETENCOES[${idx}][VL_RV2_VALORRETIDO_DES]`] = vRet.toFixed(2);
        body[`RETENCOES[${idx}][VL_VALOR_PDES]`] = vRet.toFixed(2);
        if (targetCreateGs.id !== '1') {
          body[`RETENCOES[${idx}][ID_GRUPOSALDO_GS]`] = targetCreateGs.id;
          body[`RETENCOES[${idx}][ST_NOMEGRUPOSALDO_GS]`] = targetCreateGs.nome;
        }
        if (ret.complemento) {
          body[`RETENCOES[${idx}][ST_COMPLEMENTO_PDES]`] = ret.complemento;
        }
        if (ret.codigoBarras) {
          body[`RETENCOES[${idx}][ST_CODIGOBARRAS_PDES]`] = ret.codigoBarras;
        }
        if (vAliq !== undefined && !isNaN(vAliq)) {
          body[`RETENCOES[${idx}][NM_ALIQUOTA_PDES]`] = vAliq.toString();
        }
      });
    }
  }

  let parcelasSum = 0;
  let firstParcelaValor = valorNum;
  const targetNetParcelas: number[] = [];
  if (parcelasList && parcelasList.length > 0) {
    parcelasList.forEach((parc, idx) => {
      const pVenc = formatDataSuperlogica(parc.vencimento || firstParcelaVencSource);
      const pVal = Math.round(parseMonetaryValue(parc.valor) * 100) / 100;
      const pForma = String(parc.formaPagamento ?? formaPag);
      targetNetParcelas.push(pVal);
      parcelasSum = Math.round((parcelasSum + pVal) * 100) / 100;
      if (idx === 0) firstParcelaValor = pVal;

      body[`DESPESA_PARCELA[${idx}][DT_VENCIMENTO_PDES]`] = pVenc;
      body[`DESPESA_PARCELA[${idx}][VL_VALOR_PDES]`] = pVal.toFixed(2);
      body[`DESPESA_PARCELA[${idx}][ID_FORMA_PAG]`] = pForma;
      body[`DESPESA_PARCELA[${idx}][ST_NOMERECEBEDOR_FAV]`] = nomeRecebedor;
      if (parc.numeroParcela !== undefined && parc.totalParcelas !== undefined) {
        body[`DESPESA_PARCELA[${idx}][ST_PARCELA_PDES]`] = `${parc.numeroParcela}/${parc.totalParcelas}`;
      }
      if (parc.codigoBarras && parc.codigoBarras.trim()) {
        body[`DESPESA_PARCELA[${idx}][ST_CODIGOBARRAS_PDES]`] = parc.codigoBarras.replace(/\D/g, '') || parc.codigoBarras.trim();
      }
      if (idContato && !isNaN(Number(idContato))) {
        body[`DESPESA_PARCELA[${idx}][ID_FAVORECIDO_CON]`] = idFavorecido || idContato;
      }
    });
    const firstParcBarcode = parcelasList[0]?.codigoBarras?.trim() || payload.ST_CODIGOBARRAS_PDES?.trim();
    if (firstParcBarcode) {
      body.ST_CODIGOBARRAS_PDES = firstParcBarcode.replace(/\D/g, '') || firstParcBarcode;
    }
  } else {
    body['DESPESA_PARCELA[0][DT_VENCIMENTO_PDES]'] = dtVenc;
    body['DESPESA_PARCELA[0][VL_VALOR_PDES]'] = valorNum.toFixed(2);
    body['DESPESA_PARCELA[0][ST_NOMERECEBEDOR_FAV]'] = nomeRecebedor;
    if (payload.ST_CODIGOBARRAS_PDES && payload.ST_CODIGOBARRAS_PDES.trim()) {
      const cleanBar = payload.ST_CODIGOBARRAS_PDES.replace(/\D/g, '') || payload.ST_CODIGOBARRAS_PDES.trim();
      body.ST_CODIGOBARRAS_PDES = cleanBar;
      body['DESPESA_PARCELA[0][ST_CODIGOBARRAS_PDES]'] = cleanBar;
    }
  }

  // Handle Consumo (Metragem / Energia / Água)
  if (payload.consumoMatricula) {
    const mat = payload.consumoMatricula.trim();
    body.ST_CONSUMOMATRICULA_DES = mat;
    body.ST_MATRICULA_DES = mat;
    body.ST_MATRICULA_CON = mat;
    body.CONSUMOMATRICULA = mat;
  }
  if (payload.unidadeConsumo) {
    const un = payload.unidadeConsumo.trim();
    const idUnidade = unidadeConsumoToFlag(un);
    body.FL_CONSUMOUNIDADE_DES = idUnidade;
    body.ID_UNIDADECONSUMO_DES = idUnidade;
    body.FL_UNIDADECONSUMO_DES = idUnidade;
    body.NM_UNIDADECONSUMO_DES = idUnidade;
    body.ID_UNIDADE_DES = idUnidade;
    body.ST_UNIDADECONSUMO_DES = un;
    body.ST_UNIDADE_DES = un;
    body.ST_UNIDADEMEDIDA_DES = un;
    body.ST_TIPOUNIDADE_DES = un;
    body.UNIDADECONSUMO = un;
  }
  if (payload.diasConsumo) {
    const dias = payload.diasConsumo.trim();
    body.NM_CONSUMODIAS_DES = dias;
    body.NM_DIASCONSUMO_DES = dias;
    body.ST_DIASCONSUMO_DES = dias;
    body.ST_CONSUMODIAS_DES = dias;
  }
  if (payload.totalConsumo) {
    const totalRaw = payload.totalConsumo.trim();
    const totalClean = totalRaw.replace(/\./g, '').replace(',', '.');
    body.NM_CONSUMOTOTAL_DES = totalClean;
    body.VL_TOTALCONSUMO_DES = totalClean;
    body.NM_TOTALCONSUMO_DES = totalClean;
    body.ST_TOTALCONSUMO_DES = totalRaw;
    body.VL_CONSUMOTOTAL_DES = totalClean;
    body.ST_CONSUMOTOTAL_DES = totalRaw;
    body.VL_CONSUMO_DES = totalClean;
    body.NM_CONSUMO_DES = totalClean;
    body.ST_CONSUMO_DES = totalRaw;
  }
  if (payload.codigoInstalacao) {
    const inst = payload.codigoInstalacao.trim();
    body.ST_CONSUMOCODIGOINSTALACAO_DES = inst;
    body.ST_CODIGOINSTALACAO_DES = inst;
    body.ST_INSTALACAO_DES = inst;
    body.ST_CODIGOINSTALACAO_CON = inst;
    body.ST_INSTALACAO_CON = inst;
    body.ST_CONSUMOINSTALACAO_DES = inst;
  }

  // Handle Tributação (EFD-Reinf / eSocial)
  if (payload.classificacaoTributaria) {
    body.ID_CLASSIFICACAOTRIBUTARIA_DES = payload.classificacaoTributaria.trim();
  }
  if (payload.servicoPrestado) {
    const serv = payload.servicoPrestado.trim();
    body.ID_CLASSSERVICOPRESTADO_DES = serv;
    body.ID_SERVICOPRESTADO_DES = serv;
  }
  if (payload.naturezaRendimento) {
    const nat = payload.naturezaRendimento.trim();
    body.ID_NATREND_DES = nat;
    body.ID_NATUREZARENDIMENTO_DES = nat;
  }

  // Handle Descontos, Juros e Multas
  if (payload.valorDesconto) {
    body.VL_DESCONTO_PDES = String(payload.valorDesconto).trim();
  }
  if (payload.valorJuros) {
    body.VL_JUROS_PDES = String(payload.valorJuros).trim();
  }
  if (payload.valorMulta) {
    body.VL_MULTA_PDES = String(payload.valorMulta).trim();
  }

  if (payload.VL_VALORDOCUMENTO_DES !== undefined && String(payload.VL_VALORDOCUMENTO_DES).trim() !== '') {
    body.VL_VALORDOCUMENTO_DES = String(payload.VL_VALORDOCUMENTO_DES);
  }

  // Suporte a cadastro com Liquidação / Pagamento imediato
  if (payload.FL_LIQUIDAR_DES === '1' || payload.FL_PAGA_DES === '1' || payload.DT_LIQUIDACAO_DES || payload.cadastrarComLiquidacao) {
    const dtLiq = formatDataSuperlogica(payload.DT_LIQUIDACAO_DES || payload.DT_PAGAMENTO_PDES || payload.dataLiquidacao || dtVenc);
    body.FL_LIQUIDAR_DES = '1';
    body.FL_PAGA_DES = '1';
    body.DT_LIQUIDACAO_DES = dtLiq;
    body.DT_PAGAMENTO_PDES = dtLiq;
    body.ST_LIQUIDAR_DES = '1';
    body.ST_SITUACAO_DES = '1';
    body['DESPESA_PARCELA[0][DT_LIQUIDACAO_PDES]'] = dtLiq;
    body['DESPESA_PARCELA[0][DT_PAGAMENTO_PDES]'] = dtLiq;
    body['DESPESA_PARCELA[0][FL_LIQUIDADA_PDES]'] = '1';
    body['DESPESA_PARCELA[0][FL_PAGA_PDES]'] = '1';
  }

  if (payload.ID_CONTABANCO_CB && payload.ID_CONTABANCO_CB !== 'principal' && payload.ID_CONTABANCO_CB !== 'fundo_reserva') {
    body.ID_CONTABANCO_CB = String(payload.ID_CONTABANCO_CB).trim();
  }

  if (payload.DADOS_PAGAMENTOS) {
    body.DADOS_PAGAMENTOS = payload.DADOS_PAGAMENTOS;
  }

  // Handle Appropriations
  let effectiveTotalValor = valorNum;
  if (payload.apropriacoes && payload.apropriacoes.length > 0) {
    let apropriacoesSum = 0;
    payload.apropriacoes.forEach((ap, idx) => {
      const cCont = String(ap.conta || contaContabil).trim();
      const dCont = String(ap.descricao || cCont).trim();
      const vAp = Math.round(parseMonetaryValue(ap.valor) * 100) / 100;
      apropriacoesSum = Math.round((apropriacoesSum + vAp) * 100) / 100;
      const gs = resolveGrupoSaldo(
        ap.idGrupoSaldo || ap.grupoSaldo || payload.ID_GRUPOSALDO_GS || payload.ST_NOMEGRUPOSALDO_GS
      );
      body[`APROPRIACAO[${idx}][ST_CONTA_CONT]`] = cCont;
      body[`APROPRIACAO[${idx}][ST_DESCRICAO_CONT]`] = dCont.startsWith(cCont) ? dCont : `${cCont} ${dCont}`.trim();
      body[`APROPRIACAO[${idx}][ST_COMPLEMENTO_APRO]`] =
        ap.complemento !== undefined ? ap.complemento : payload.ST_DESCRICAO_DES || '';
      body[`APROPRIACAO[${idx}][VL_VALOR_PDES]`] = vAp.toFixed(2);
      body[`APROPRIACAO[${idx}][ST_NOMEGRUPOSALDO_GS]`] = gs.nome;
      body[`APROPRIACAO[${idx}][ID_GRUPOSALDO_GS]`] = gs.id;
    });
    if (apropriacoesSum > 0) {
      effectiveTotalValor = apropriacoesSum;
      const expectedParcelasSum = Math.max(0, Math.round((apropriacoesSum - totalRetido) * 100) / 100);
      // Garante que a soma das parcelas informadas pelo usuário bata com o líquido esperado (apropriações - retenções)
      if (!parcelasList && numParcelas === '1') {
        body['DESPESA_PARCELA[0][VL_VALOR_PDES]'] = apropriacoesSum.toFixed(2);
      } else if (parcelasList && parcelasList.length > 0 && Math.abs(parcelasSum - expectedParcelasSum) >= 0.005) {
        return {
          success: false,
          error:
            totalRetido > 0
              ? `A soma das parcelas (R$ ${parcelasSum.toFixed(2).replace('.', ',')}) precisa ser igual ao valor líquido após retenções (R$ ${expectedParcelasSum.toFixed(2).replace('.', ',')}).`
              : `A soma das parcelas (R$ ${parcelasSum.toFixed(2).replace('.', ',')}) precisa ser igual ao valor total das apropriações (R$ ${apropriacoesSum.toFixed(2).replace('.', ',')}).`,
        };
      }
      if (body.VL_RV2_TOTALNF_DES && (!payload.VL_VALORDOCUMENTO_DES || parseMonetaryValue(payload.VL_VALORDOCUMENTO_DES) <= 0)) {
        body.VL_RV2_TOTALNF_DES = apropriacoesSum.toFixed(2);
      }
    }
  } else {
    const cCont = contaContabil;
    const dCont = String(descricaoConta).trim();
    const gs = resolveGrupoSaldo(payload.ID_GRUPOSALDO_GS || payload.ST_NOMEGRUPOSALDO_GS);
    const fallbackGross =
      parcelasList && parcelasSum > 0 ? Math.round((parcelasSum + totalRetido) * 100) / 100 : valorNum;
    effectiveTotalValor = fallbackGross;
    body['APROPRIACAO[0][ST_CONTA_CONT]'] = cCont;
    body['APROPRIACAO[0][ST_DESCRICAO_CONT]'] = dCont.startsWith(cCont) ? dCont : `${cCont} ${dCont}`.trim();
    body['APROPRIACAO[0][ST_COMPLEMENTO_APRO]'] = payload.ST_DESCRICAO_DES || '';
    body['APROPRIACAO[0][VL_VALOR_PDES]'] = fallbackGross.toFixed(2);
    body['APROPRIACAO[0][ST_NOMEGRUPOSALDO_GS]'] = gs.nome;
    body['APROPRIACAO[0][ID_GRUPOSALDO_GS]'] = gs.id;
  }

  // Regra da API POST /v2/condor/despesas da Superlógica:
  // A soma de DESPESA_PARCELA[*][VL_VALOR_PDES] precisa ser exatamente igual à soma de APROPRIACAO[*][VL_VALOR_PDES] (valor bruto)
  // antes de a Superlógica aplicar o abatimento das RETENCOES (FL_RETERIMPOSTO_DES = 1).
  // Por isso, quando há retenções em despesa parcelada, enviamos no POST o valor bruto proporcional por parcela
  // e, logo após a criação, verificamos/sincronizamos os valores líquidos exatos definidos na etapa 2.
  if (parcelasList && parcelasList.length > 0 && totalRetido > 0 && parcelasSum > 0) {
    const grossTarget = effectiveTotalValor;
    let grossAccum = 0;
    targetNetParcelas.forEach((netVal, idx) => {
      const grossShare =
        idx === targetNetParcelas.length - 1
          ? Math.max(0, Math.round((grossTarget - grossAccum) * 100) / 100)
          : Math.round((netVal + totalRetido * (netVal / parcelasSum)) * 100) / 100;
      grossAccum = Math.round((grossAccum + grossShare) * 100) / 100;
      body[`DESPESA_PARCELA[${idx}][VL_VALOR_PDES]`] = grossShare.toFixed(2);
    });
  }

  if (idContato && !isNaN(Number(idContato))) {
    body.ID_CONTATO_CON = idContato;
    body.ID_FAVORECIDO_CON = idFavorecido || idContato;
    if (!parcelasList) {
      body['DESPESA_PARCELA[0][ID_FAVORECIDO_CON]'] = idFavorecido || idContato;
    }
  }

  const reqLog = { url: baseUrl, method: 'POST', requestBody: body };
  console.log('%c[Superlógica API -> submitDespesa]', 'background: #2563eb; color: #fff; font-weight: bold; padding: 2px 6px; border-radius: 4px;', {
    condominio: payload.ID_CONDOMINIO_COND,
    fornecedor: payload.ST_NOME_CON,
    valor: payload.VL_VALOR_DES,
    vencimento: payload.DT_VENCIMENTO_DES,
    body,
  });

  try {
    const response = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: DEFAULT_SUPABASE_ANON_KEY,
        Authorization: `Bearer ${accessToken || DEFAULT_SUPABASE_ANON_KEY}`,
      },
      body: JSON.stringify(body),
    });

    const text = await response.text();
    
    useDebugStore.getState().addLog({
      ...reqLog,
      responseStatus: response.status,
      responseBody: text,
    });

    let data: any;
    try {
      data = JSON.parse(text);
    } catch {
      data = { rawText: text };
    }

    console.log('%c[Superlógica API <- Resposta submitDespesa]', 'background: #059669; color: #fff; font-weight: bold; padding: 2px 6px; border-radius: 4px;', {
      status: response.status,
      ok: response.ok,
      data,
    });

    const itemData = Array.isArray(data) ? data[0] : data;

    if (!response.ok) {
      const errMsg =
        itemData?.error ||
        itemData?.message ||
        itemData?.msg ||
        itemData?.description ||
        `Erro HTTP ${response.status}: ${text.slice(0, 200)}`;
      console.error('[Superlógica API Erro HTTP]', errMsg, { responseStatus: response.status, body, data });
      return {
        success: false,
        data,
        error: errMsg,
      };
    }

    const arrayErrorItem = Array.isArray(data)
      ? data.find((d: any) => d?.status && (String(d.status).startsWith('4') || String(d.status).startsWith('5')))
      : undefined;
    const errorTarget = arrayErrorItem || (itemData?.status && (String(itemData.status).startsWith('4') || String(itemData.status).startsWith('5')) ? itemData : undefined);

    if (errorTarget) {
      const errMsg = `Superlógica (Status ${errorTarget.status}): ${errorTarget.description || errorTarget.msg || errorTarget.message || 'Erro no processamento da despesa'}`;
      console.error('[Superlógica API Erro de Negócio]', errMsg, { errorTarget, body });
      return {
        success: false,
        data,
        error: errMsg,
      };
    }

    const createdDespesaId = itemData?.id_despesa_des || itemData?.data?.id_despesa_des || itemData?.ID_DESPESA_DES;
    const isMultiParcel = !!(parcelasList && parcelasList.length > 1);
    const expectedFirstDueIso = parcelasList?.[0]?.vencimento || payload.DT_VENCIMENTO_DES;
    const expectedFirstParcelaNum = parcelasList?.[0]?.numeroParcela ?? parcelaInicialNum;

    // IMPORTANTE: Em despesas parceladas (NM_PARCELAS > 1), o campo escalar `id_parcela_pdes` retornado
    // pelo POST /v2/condor/despesas/ corresponde frequentemente à ÚLTIMA parcela inserida (LAST_INSERT_ID).
    // Portanto, para despesas parceladas NUNCA confiamos no escalar `id_parcela_pdes`; só usamos o escalar em parcela única.
    let resolvedFirstParcelaId: string | undefined = !isMultiParcel
      ? cleanStr(
          itemData?.data?.despesa_parcela?.[0]?.id_parcela_pdes ||
          itemData?.despesa_parcela?.[0]?.id_parcela_pdes ||
          itemData?.id_parcela_pdes ||
          itemData?.data?.id_parcela_pdes ||
          itemData?.ID_PARCELA_PDES
        ) || undefined
      : undefined;

    const parseCleanParcelaId = (rawId: any): string =>
      String(rawId || '').replace(/^[pd]_/, '').split('_')[0].trim();

    const compareParcelasChronologically = (
      a: { parcelaAtual?: number; vencimento?: string; idParcela?: string },
      b: { parcelaAtual?: number; vencimento?: string; idParcela?: string }
    ): number => {
      if (a.parcelaAtual && b.parcelaAtual && a.parcelaAtual !== b.parcelaAtual) {
        return a.parcelaAtual - b.parcelaAtual;
      }
      const dateCmp = String(a.vencimento || '').localeCompare(String(b.vencimento || ''));
      if (dateCmp !== 0) return dateCmp;
      const numA = parseInt(parseCleanParcelaId(a.idParcela), 10);
      const numB = parseInt(parseCleanParcelaId(b.idParcela), 10);
      if (Number.isFinite(numA) && Number.isFinite(numB) && numA !== numB) {
        return numA - numB;
      }
      return String(a.idParcela || '').localeCompare(String(b.idParcela || ''));
    };

    const pickExactFirstParcela = (
      candidates: Array<{ idParcela?: string; vencimento?: string; parcelaAtual?: number; valor?: number; valorOriginal?: number }>
    ) => {
      const valid = candidates.filter((p) => {
        const cid = parseCleanParcelaId(p?.idParcela);
        return /^\d+$/.test(cid) && Number(cid) > 0;
      });
      if (valid.length === 0) return undefined;

      const sorted = [...valid].sort(compareParcelasChronologically);

      // 1. Correspondência exata de vencimento + número da 1ª parcela
      const exactBoth = sorted.find(
        (p) =>
          expectedFirstDueIso &&
          p.vencimento === expectedFirstDueIso &&
          p.parcelaAtual === expectedFirstParcelaNum
      );
      if (exactBoth) return exactBoth;

      // 2. Correspondência exata do vencimento da 1ª parcela (menor número / menor ID em empate)
      if (expectedFirstDueIso) {
        const exactDue = sorted.find((p) => p.vencimento === expectedFirstDueIso);
        if (exactDue) return exactDue;
      }

      // 3. Correspondência exata do número da 1ª parcela
      const exactNum = sorted.find((p) => p.parcelaAtual === expectedFirstParcelaNum);
      if (exactNum) return exactNum;

      // 4. Trava de segurança: se só encontramos 1 parcela de uma despesa multiparcela e ela tem
      // vencimento da última parcela (diferente da 1ª), nunca liquidar a parcela errada
      if (isMultiParcel && sorted.length === 1 && expectedFirstDueIso) {
        const onlyDue = String(sorted[0].vencimento || '').trim();
        if (onlyDue && onlyDue !== expectedFirstDueIso) {
          return undefined;
        }
      }

      return sorted[0];
    };

    // Busca todas as parcelas criadas para uma despesa parcelada cobrindo toda a janela de vencimentos
    const createdDetalheState: { value: { despesa?: DespesaItem; parcelas?: DespesaParcelaResumo[] } | null } = {
      value: null,
    };
    const fetchAllCreatedParcelas = async (): Promise<DespesaParcelaResumo[]> => {
      if (!createdDespesaId) return [];
      const condoIdStr = String(payload.ID_CONDOMINIO_COND).trim();
      const despIdStr = String(createdDespesaId).replace(/^[pd]_/, '').split('_')[0].trim();

      const det = await fetchDespesaDetalhe(accessToken, condoIdStr, despIdStr);
      createdDetalheState.value = det;

      const byId = new Map<string, DespesaParcelaResumo>();
      const addCandidate = (p: DespesaParcelaResumo | undefined) => {
        if (!p) return;
        const cid = parseCleanParcelaId(p.idParcela);
        if (!cid || byId.has(cid)) return;
        byId.set(cid, { ...p, idParcela: cid });
      };

      (det.parcelas || []).forEach(addCandidate);
      if (byId.size === 0 && det.despesa?.idParcela) {
        addCandidate({
          idParcela: parseCleanParcelaId(det.despesa.idParcela),
          vencimento: det.despesa.vencimento,
          valor: det.despesa.valor,
          valorOriginal: det.despesa.valorOriginal ?? det.despesa.valor,
          liquidada: det.despesa.liquidada,
          dataLiquidacao: det.despesa.dataLiquidacao,
          formaPagamento: det.despesa.formaPagamento,
          numParcela: det.despesa.numParcela,
          parcelaAtual: det.despesa.parcelaAtual,
          totalParcelas: det.despesa.totalParcelas,
        });
      }

      // Se ainda faltam parcelas (ex.: filtro de mês padrão da API omitiu a 1ª ou outras parcelas),
      // consulta explicitamente toda a janela de vencimentos da despesa parcelada
      const expectedCount = parcelasList?.length || 1;
      const hasFirstDue =
        !expectedFirstDueIso ||
        Array.from(byId.values()).some((p) => p.vencimento === expectedFirstDueIso);

      if (isMultiParcel && (byId.size < expectedCount || !hasFirstDue)) {
        const dueDates = (parcelasList || [])
          .map((p) => p.vencimento)
          .filter((d): d is string => Boolean(d && /^\d{4}-\d{2}-\d{2}$/.test(d)))
          .sort();

        const shiftIsoDays = (iso: string, days: number): string => {
          const [y, m, d] = iso.split('-').map(Number);
          const dt = new Date(Date.UTC(y, m - 1, d + days));
          return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
        };

        const rangeStartIso = dueDates[0] ? shiftIsoDays(dueDates[0], -10) : undefined;
        const rangeEndIso = dueDates[dueDates.length - 1]
          ? shiftIsoDays(dueDates[dueDates.length - 1], 10)
          : undefined;

        const wideQuery = new URLSearchParams({
          acao: 'despesas',
          idDespesa: despIdStr,
          idCondominio: condoIdStr,
          comStatus: 'todas',
          comParcelas: '1',
          itensPorPagina: '150',
        });
        if (rangeStartIso) wideQuery.set('dtInicio', formatDataSuperlogica(rangeStartIso));
        if (rangeEndIso) wideQuery.set('dtFim', formatDataSuperlogica(rangeEndIso));

        try {
          const wRes = await fetch(`${baseUrl}?${wideQuery.toString()}`, {
            method: 'GET',
            headers: getSuperlogicaHeaders(accessToken),
          });
          if (wRes.ok) {
            const wData = await wRes.json();
            const wRawList: any[] = Array.isArray(wData)
              ? wData
              : Array.isArray(wData?.data)
                ? wData.data
                : [];
            wRawList.forEach((row, idx) => {
              const rowDespId = cleanStr(row?.id_despesa_des);
              if (rowDespId && rowDespId !== despIdStr) return;
              const parsedItems = parseApiDespesaRaw(row, condoIdStr, idx);
              parsedItems.forEach((it) => {
                const cid = parseCleanParcelaId(it.idParcela || it.id);
                if (!cid || byId.has(cid)) return;
                byId.set(cid, {
                  idParcela: cid,
                  vencimento: it.vencimento,
                  valor: it.valor,
                  valorOriginal: it.valorOriginal ?? it.valor,
                  liquidada: it.liquidada,
                  dataLiquidacao: it.dataLiquidacao,
                  formaPagamento: it.formaPagamento,
                  numParcela: it.numParcela,
                  parcelaAtual: it.parcelaAtual,
                  totalParcelas: it.totalParcelas,
                });
              });
            });
          }
        } catch {
          // non-blocking
        }
      }

      return Array.from(byId.values()).sort(compareParcelasChronologically);
    };

    let fetchedCreatedParcelas: DespesaParcelaResumo[] | null = null;

    // Pós-criação para despesa parcelada com retenções:
    // Verifica os valores efetivamente gravados pela Superlógica nas parcelas e, se divergirem
    // dos valores líquidos exatos definidos pelo usuário na etapa 2 (ex.: abatimento concentrado na 1ª parcela
    // ou diferença de centavos), ajusta as parcelas via PUT preservando as retenções criadas.
    if (isMultiParcel && totalRetido > 0 && createdDespesaId) {
      try {
        const savedParcelas = await fetchAllCreatedParcelas();
        fetchedCreatedParcelas = savedParcelas;
        const detDespesa = createdDetalheState.value?.despesa;
        const firstMatched = pickExactFirstParcela(savedParcelas);
        if (firstMatched?.idParcela) {
          resolvedFirstParcelaId = firstMatched.idParcela;
        }
        if (savedParcelas.length === targetNetParcelas.length) {
          const needsParcelaSync = savedParcelas.some((sp, idx) => {
            const savedVal = sp.valorOriginal ?? sp.valor ?? 0;
            return Math.abs(savedVal - targetNetParcelas[idx]) >= 0.005;
          });

          if (needsParcelaSync) {
            const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
            const syncParcelas = savedParcelas.map((sp, idx) => {
              const cleanParcId = String(sp.idParcela || '').replace(/^[pd]_/, '').trim();
              const pObj: Record<string, string> = {
                DT_VENCIMENTO_PDES: formatDataSuperlogica(parcelasList![idx].vencimento || sp.vencimento),
                VL_VALOR_PDES: targetNetParcelas[idx].toFixed(2),
                ID_FORMA_PAG: String(parcelasList![idx].formaPagamento ?? formaPag),
              };
              if (cleanParcId) pObj.ID_PARCELA_PDES = cleanParcId;
              return pObj;
            });

            // Monta APROPRIACAO com soma idêntica ao total líquido das parcelas (parcelasSum),
            // preservando ID_APROPRIACAO_APRO quando disponível e sem enviar RETENCOES para manter os tributos intactos.
            const existingNormalApro = (detDespesa?.apropriacoes || []).filter(
              (a) => !a.especial && a.contaContabil
            );
            let syncApro: Record<string, string>[] = [];
            if (existingNormalApro.length > 0) {
              const rawSum = existingNormalApro.reduce((acc, a) => acc + Math.max(0, Number(a.valor || 0)), 0);
              let accNet = 0;
              syncApro = existingNormalApro.map((ap, idx) => {
                let apVal: number;
                if (idx === existingNormalApro.length - 1) {
                  apVal = round2(Math.max(0, parcelasSum - accNet));
                } else if (rawSum > 0) {
                  apVal = round2((Math.max(0, Number(ap.valor || 0)) / rawSum) * parcelasSum);
                } else {
                  apVal = round2(parcelasSum / existingNormalApro.length);
                }
                accNet = round2(accNet + apVal);
                const gs = resolveGrupoSaldo(ap.idGrupoSaldo || ap.grupoSaldo || payload.ID_GRUPOSALDO_GS || payload.ST_NOMEGRUPOSALDO_GS);
                const item: Record<string, string> = {
                  ST_CONTA_CONT: ap.contaContabil,
                  ST_DESCRICAO_CONT: `${ap.contaContabil} ${ap.descricaoConta || ''}`.trim(),
                  ST_COMPLEMENTO_APRO: ap.complemento || payload.ST_DESCRICAO_DES || '',
                  VL_VALOR_PDES: apVal.toFixed(2),
                  ID_GRUPOSALDO_GS: gs.id,
                  ST_NOMEGRUPOSALDO_GS: gs.nome,
                };
                if (ap.id) item.ID_APROPRIACAO_APRO = String(ap.id);
                return item;
              });
            } else if (payload.apropriacoes && payload.apropriacoes.length > 0) {
              const rawSum = payload.apropriacoes.reduce((acc, a) => acc + Math.max(0, parseMonetaryValue(a.valor)), 0);
              let accNet = 0;
              syncApro = payload.apropriacoes.map((ap, idx) => {
                const cCont = String(ap.conta || contaContabil).trim();
                const dCont = String(ap.descricao || cCont).trim();
                let apVal: number;
                if (idx === payload.apropriacoes!.length - 1) {
                  apVal = round2(Math.max(0, parcelasSum - accNet));
                } else if (rawSum > 0) {
                  apVal = round2((Math.max(0, parseMonetaryValue(ap.valor)) / rawSum) * parcelasSum);
                } else {
                  apVal = round2(parcelasSum / payload.apropriacoes!.length);
                }
                accNet = round2(accNet + apVal);
                const gs = resolveGrupoSaldo(ap.idGrupoSaldo || ap.grupoSaldo || payload.ID_GRUPOSALDO_GS || payload.ST_NOMEGRUPOSALDO_GS);
                return {
                  ST_CONTA_CONT: cCont,
                  ST_DESCRICAO_CONT: dCont.startsWith(cCont) ? dCont : `${cCont} ${dCont}`.trim(),
                  ST_COMPLEMENTO_APRO:
                    ap.complemento !== undefined ? ap.complemento : payload.ST_DESCRICAO_DES || '',
                  VL_VALOR_PDES: apVal.toFixed(2),
                  ID_GRUPOSALDO_GS: gs.id,
                  ST_NOMEGRUPOSALDO_GS: gs.nome,
                };
              });
            } else {
              const gs = resolveGrupoSaldo(payload.ID_GRUPOSALDO_GS || payload.ST_NOMEGRUPOSALDO_GS);
              syncApro = [
                {
                  ST_CONTA_CONT: contaContabil,
                  ST_DESCRICAO_CONT: String(descricaoConta).trim().startsWith(contaContabil)
                    ? String(descricaoConta).trim()
                    : `${contaContabil} ${String(descricaoConta).trim()}`.trim(),
                  ST_COMPLEMENTO_APRO: payload.ST_DESCRICAO_DES || '',
                  VL_VALOR_PDES: parcelasSum.toFixed(2),
                  ID_GRUPOSALDO_GS: gs.id,
                  ST_NOMEGRUPOSALDO_GS: gs.nome,
                },
              ];
            }

            const syncPayload: Record<string, any> = {
              acao: 'despesas/index',
              ID_CONDOMINIO_COND: String(payload.ID_CONDOMINIO_COND).trim(),
              ID_DESPESA_DES: String(createdDespesaId),
              ID_PLANOCONTA_PLC: contaContabil,
              ST_NOME_CON: fornecedor,
              ST_NOMERECEBEDOR_FAV: nomeRecebedor,
              DT_DESPESA_DES: dtDesp,
              ID_FORMA_PAG: formaPag,
              FL_RECORRENTE_DES: flRec,
              FL_RECORRENTEMANUAL_DES: flRecManual,
              ID_TIPO_DOC: payload.ID_TIPO_DOC || '1',
              ST_DOCUMENTO_DES: payload.ST_DOCUMENTO_DES || '',
              VL_RV2_TOTALNF_DES: effectiveTotalValor.toFixed(2),
              DESPESA_PARCELA: syncParcelas,
              APROPRIACAO: syncApro,
            };
            if (payload.ST_SERIENOTA_DES) syncPayload.ST_SERIENOTA_DES = payload.ST_SERIENOTA_DES;
            if (idContato && !isNaN(Number(idContato))) {
              syncPayload.ID_CONTATO_CON = idContato;
            }
            if (payload.ID_CONTABANCO_CB && payload.ID_CONTABANCO_CB !== 'principal' && payload.ID_CONTABANCO_CB !== 'fundo_reserva') {
              syncPayload.ID_CONTABANCO_CB = String(payload.ID_CONTABANCO_CB).trim();
            }

            const syncRes = await fetch(baseUrl, {
              method: 'PUT',
              headers: getSuperlogicaHeaders(accessToken),
              body: JSON.stringify(syncPayload),
            });
            const syncText = await syncRes.text();
            useDebugStore.getState().addLog({
              url: baseUrl,
              method: 'PUT',
              requestBody: syncPayload,
              responseStatus: syncRes.status,
              responseBody: syncText,
            });
            clearSuperlogicaCache();
          }
        }
      } catch (syncErr) {
        console.warn('[submitDespesa] Sincronização pós-criação de parcelas líquidas:', syncErr);
      }
    }

    // Pós-criação: a Superlógica cria as despesas filhas de retenção sempre no saldo Ordinário (id=1).
    // Quando a despesa principal é apropriada em Fundo de Reserva (3) ou Extraordinário / Taxa Extra (2),
    // sincroniza automaticamente o Grupo de Saldo de todas as retenções vinculadas.
    if (validRetsCount > 0 && targetCreateGs.id !== '1' && createdDespesaId) {
      try {
        await syncLinkedRetencoesGrupoSaldo(accessToken, {
          idCondominio: String(payload.ID_CONDOMINIO_COND).trim(),
          idDespesaOrigem: String(createdDespesaId),
          targetGrupoSaldo: targetCreateGs,
          dataEmissaoIso: normalizeSuperlogicaDateToIso(payload.DT_DESPESA_DES) || undefined,
          dataVencimentoIso: normalizeSuperlogicaDateToIso(payload.DT_VENCIMENTO_DES) || undefined,
          extraDatesIso: retencaoDatesIso,
          retryIfEmpty: true,
        });
      } catch (gsSyncErr) {
        console.warn('[submitDespesa] Sincronização pós-criação do Grupo de Saldo nas retenções:', gsSyncErr);
      }
    }

    // If marked as already paid (immediate liquidation / "Liquidar primeira parcela"), trigger liquidation strictly on the 1st parcel
    if (payload.IS_LIQUIDADA_IMEDIATA) {
      let createdParcelaId = resolvedFirstParcelaId;

      // Para despesa parcelada, SEMPRE localizamos a 1ª parcela real (por vencimento, nº da parcela e menor ID numérico)
      // evitando liquidar a última parcela cujo ID costuma vir no campo escalar `id_parcela_pdes` do POST.
      if (isMultiParcel && createdDespesaId) {
        try {
          const allCreatedParcelas =
            fetchedCreatedParcelas && fetchedCreatedParcelas.length > 0
              ? fetchedCreatedParcelas
              : await fetchAllCreatedParcelas();

          // Fallback extra: se o próprio POST retornou a lista completa `despesa_parcela` com todas as parcelas
          const postParcelasRaw: any[] = Array.isArray(itemData?.data?.despesa_parcela)
            ? itemData.data.despesa_parcela
            : Array.isArray(itemData?.despesa_parcela)
              ? itemData.despesa_parcela
              : Array.isArray(data) && data.length >= (parcelasList?.length || 2)
                ? data
                : [];

          const parsedPostParcelas = postParcelasRaw.map((rp: any) => {
            const rawNumStr = cleanStr(rp?.st_parcela_pdes || rp?.ST_PARCELA_PDES || rp?.num_parcela) || '';
            const numMatch = rawNumStr.match(/^(\d+)/);
            return {
              idParcela: parseCleanParcelaId(rp?.id_parcela_pdes || rp?.ID_PARCELA_PDES || rp?.data?.id_parcela_pdes),
              vencimento: normalizeSuperlogicaDateToIso(rp?.dt_vencimento_pdes || rp?.DT_VENCIMENTO_PDES) || undefined,
              parcelaAtual: numMatch ? parseInt(numMatch[1], 10) : undefined,
            };
          });

          const bestFirst =
            pickExactFirstParcela(allCreatedParcelas) ||
            pickExactFirstParcela(parsedPostParcelas);

          createdParcelaId = bestFirst?.idParcela || undefined;
        } catch {
          createdParcelaId = undefined;
        }
      }

      if (createdParcelaId || (!isMultiParcel && createdDespesaId)) {
        const parsedValorLiquido = parseMonetaryValue(payload.valorLiquido);
        const descVal = parseMonetaryValue(payload.valorDesconto);
        const jurVal = parseMonetaryValue(payload.valorJuros);
        const mulVal = parseMonetaryValue(payload.valorMulta);
        const valorLiquidoParaBaixa = isMultiParcel
          ? Math.max(0, Math.round((firstParcelaValor - descVal + jurVal + mulVal) * 100) / 100)
          : parsedValorLiquido > 0
            ? parsedValorLiquido
            : Math.max(0, Math.round((effectiveTotalValor - totalRetido) * 100) / 100);
        try {
          await liquidarDespesa(accessToken, {
            idCondominio: payload.ID_CONDOMINIO_COND,
            idDespesa: createdDespesaId ? String(createdDespesaId) : undefined,
            idParcela: createdParcelaId ? String(createdParcelaId) : undefined,
            valor: valorLiquidoParaBaixa,
            dataLiquidacao: payload.DT_LIQUIDACAO_PDES || payload.DT_DESPESA_DES,
            formaPagamento: parcelasList?.[0]?.formaPagamento || formaPag,
            idContaBancaria:
              payload.ID_CONTABANCO_CB &&
              payload.ID_CONTABANCO_CB !== 'principal' &&
              payload.ID_CONTABANCO_CB !== 'fundo_reserva'
                ? String(payload.ID_CONTABANCO_CB).trim()
                : undefined,
            valorDesconto: descVal > 0 ? descVal : undefined,
            valorJuros: jurVal > 0 ? jurVal : undefined,
            valorMulta: mulVal > 0 ? mulVal : undefined,
          });
        } catch {
          // non-blocking
        }
      }
    }

    // Registro não-bloqueante de auditoria no Supabase (identifica qual operador do app lançou esta despesa)
    if (createdDespesaId) {
      void import('../despesaAuditoriaService')
        .then((mod) =>
          mod.registrarCriadorDespesa({
            idCondominio: String(payload.ID_CONDOMINIO_COND).trim(),
            idDespesa: String(createdDespesaId),
            origem: payload.origemAuditoria || 'app',
          })
        )
        .catch(() => {});
    }

    // Reconciliação automática (em segundo plano e agrupada) dos lembretes deste condomínio no Supabase
    const vencIsoForReminder =
      normalizeSuperlogicaDateToIso(payload.DT_VENCIMENTO_DES) ||
      normalizeSuperlogicaDateToIso(payload.DT_DESPESA_DES);
    const compForReminder = vencIsoForReminder ? vencIsoForReminder.slice(0, 7) : undefined;
    void import('../lembretesService')
      .then((mod) =>
        mod.scheduleCondominioLembretesReconcile(
          accessToken,
          String(payload.ID_CONDOMINIO_COND).trim(),
          compForReminder
        )
      )
      .catch(() => {});

    return { success: true, data };
  } catch (err: any) {
    console.error('[Superlógica API Exception]', err);
    useDebugStore.getState().addLog({
      ...reqLog,
      responseStatus: null,
      responseBody: null,
      error: err.message,
    });
    return {
      success: false,
      error: `Erro ao enviar despesa: ${err.message}.`,
    };
  }
}
