import {
  DespesaItem,
  DespesaApropriacaoItem,
  DespesaParcelaResumo,
  TipoRecorrencia,
  getFormaPagamentoNome,
  getTipoDocumentoNome,
  resolveTipoDocumentoId,
  resolveGrupoSaldo,
} from "../../types";
import {
  recordParcelasInCache,
  getCachedParcelaLabel,
} from "./core";
import {
  pickValidAnalyticalAccountCode,
  normalizeSuperlogicaDateToIso,
  parseSafeNumber,
  roundMoney,
  cleanStr,
  formatConsumoNumber,
  normalizeUnidadeConsumo,
  formatParcelaLabel,
} from "./despesasHelpers";

export function extractDespesaExtraFields(source: any, parentRaw: any, valorFinal: number) {
  const getField = (...keys: string[]) => {
    for (const k of keys) {
      if (source && source[k] !== undefined && source[k] !== null && String(source[k]).trim() !== '') {
        return source[k];
      }
      if (parentRaw && parentRaw[k] !== undefined && parentRaw[k] !== null && String(parentRaw[k]).trim() !== '') {
        return parentRaw[k];
      }
    }
    return undefined;
  };

  const valorDesconto = Math.abs(parseSafeNumber(getField('vl_desconto_pdes', 'vl_desconto_des')));
  const valorJuros = Math.abs(parseSafeNumber(getField('vl_juros_pdes', 'vl_juros_des')));
  const valorMulta = Math.abs(parseSafeNumber(getField('vl_multa_pdes', 'vl_multa_des')));
  const rawTotalEspeciais = getField('vl_totalespeciais_pdes');
  const valorTotalEspeciais = rawTotalEspeciais !== undefined
    ? parseSafeNumber(rawTotalEspeciais)
    : roundMoney(valorDesconto - valorJuros - valorMulta);

  // Na API Superlógica: vl_valor_pdes é o valor líquido/final; vl_totalespeciais_pdes = desconto - juros - multa
  let valorOriginal = valorFinal;
  if (rawTotalEspeciais !== undefined && Math.abs(valorTotalEspeciais) > 0.0001) {
    valorOriginal = roundMoney(valorFinal + valorTotalEspeciais);
  } else if (valorDesconto > 0 || valorJuros > 0 || valorMulta > 0) {
    valorOriginal = roundMoney(valorFinal + valorDesconto - valorJuros - valorMulta);
  }
  if (valorOriginal < 0) valorOriginal = valorFinal;

  // Tributos & encargos fiscais
  const valorTributo = parseSafeNumber(getField('vl_tributo_pdes'));
  const valorTributoMulta = parseSafeNumber(getField('vl_tributomulta_pdes'));
  const valorTributoEncargos = parseSafeNumber(getField('vl_tributoencargos_pdes'));
  const valorOutrasEntidades = parseSafeNumber(getField('vl_outrasentidades_pdes'));

  // Retenções de Impostos (RV2) e Valor do Documento
  const valorTotalNf = parseSafeNumber(getField('vl_valordocumento_des', 'vl_rv2_totalnf_des', 'vl_documento_des'));
  const valorRetido = parseSafeNumber(getField('vl_rv2_valorretido_des'));
  const valorMaoDeObra = parseSafeNumber(getField('vl_rv2_maodeobra_des'));
  const valorMaterial = parseSafeNumber(getField('vl_rv2_material_des'));
  const valorSubempreitada = parseSafeNumber(getField('vl_rv2_subempreitada_des'));
  const flReterImposto = cleanStr(getField('fl_reterimposto_des'));
  const reterImposto = flReterImposto === '1' ? true : flReterImposto === '0' ? false : undefined;
  const idOrigemRetencaoRaw = cleanStr(getField('id_rv2_origem_des', 'id_origemretencao_des'));
  const idOrigemRetencao = idOrigemRetencaoRaw && idOrigemRetencaoRaw !== '0' ? idOrigemRetencaoRaw : undefined;
  const idImpostoRetencaoRaw = cleanStr(getField('id_rv2_imposto_des'));
  const idImpostoRetencao = idImpostoRetencaoRaw && idImpostoRetencaoRaw !== '0' ? idImpostoRetencaoRaw : undefined;

  // Consumo (Água, Energia, Gás / Medição)
  const consumoMatricula = cleanStr(getField(
    'st_consumomatricula_des',
    'ST_CONSUMOMATRICULA_DES',
    'st_matricula_des',
    'st_matricula_con',
    'consumomatricula'
  ));
  const diasConsumoRaw = cleanStr(getField(
    'nm_consumodias_des',
    'nm_diasconsumo_des',
    'nu_diasconsumo_des',
    'st_diasconsumo_des',
    'st_consumodias_des'
  ));
  const diasConsumo = diasConsumoRaw && diasConsumoRaw !== '0' ? diasConsumoRaw : undefined;
  const totalConsumo = formatConsumoNumber(getField(
    'nm_consumototal_des',
    'vl_totalconsumo_des',
    'vl_consumototal_des',
    'vl_consumo_des',
    'nm_totalconsumo_des',
    'st_totalconsumo_des'
  ));
  const codigoInstalacao = cleanStr(getField(
    'st_consumocodigoinstalacao_des',
    'st_codigoinstalacao_des',
    'st_instalacao_des',
    'st_consumoinstalacao_des'
  ));
  const hasOtherConsumoData = !!(consumoMatricula || diasConsumo || totalConsumo || codigoInstalacao);
  const unidadeConsumo = normalizeUnidadeConsumo(
    getField(
      'st_unidadeconsumo_des',
      'fl_consumounidade_des',
      'id_unidadeconsumo_des',
      'st_unidade_des'
    ),
    hasOtherConsumoData
  );

  // Parse apropriações
  const rawAproSource = source?.apropriacao ?? parentRaw?.apropriacao;
  const rawAproList: any[] = Array.isArray(rawAproSource)
    ? rawAproSource
    : rawAproSource && typeof rawAproSource === 'object'
      ? Object.values(rawAproSource).filter((a) => a && typeof a === 'object')
      : [];

  const apropriacoes: DespesaApropriacaoItem[] = rawAproList
    .filter((ap) => ap && typeof ap === 'object')
    .map((ap) => {
      const especial = String(ap.fl_especial_apro ?? '0') === '1';
      const rawVal = parseSafeNumber(ap.vl_valor_apro ?? ap.vl_valor_pdes);
      let valorMonetario = rawVal;
      let proporcao: number | undefined = undefined;

      if (!especial && Math.abs(rawVal) <= 1.0001 && valorOriginal > 0) {
        proporcao = rawVal;
        valorMonetario = roundMoney(rawVal * valorOriginal);
      } else {
        valorMonetario = roundMoney(rawVal);
      }

      return {
        id: cleanStr(ap.id_apropriacao_apro),
        contaContabil: cleanStr(ap.st_conta_cont) || '',
        descricaoConta: cleanStr(ap.st_descricao_cont) || cleanStr(ap.st_conta_cont) || '',
        complemento: cleanStr(ap.st_complemento_apro),
        valor: valorMonetario,
        proporcao,
        especial,
        grupoSaldo: cleanStr(ap.st_nomegruposaldo_gs),
        idGrupoSaldo: cleanStr(ap.id_gruposaldo_gs),
        referencia: cleanStr(ap.st_referencia_apro),
      };
    });

  const primaryApro = apropriacoes.find((a) => !a.especial && a.contaContabil) || apropriacoes.find((a) => a.contaContabil) || apropriacoes[0];

  const tipoDocumento =
    resolveTipoDocumentoId(
      getField('id_tipo_doc', 'id_tipodocumento_doc', 'st_tipo_doc', 'st_descricao_doc', 'st_tipodocumento_doc')
    ) || cleanStr(getField('id_tipo_doc'));
  const tipoDocumentoNome = tipoDocumento ? getTipoDocumentoNome(tipoDocumento) : undefined;

  const rawDocsPendentes = source?.documentos_pendentes ?? parentRaw?.documentos_pendentes;
  const documentosPendentes = Array.isArray(rawDocsPendentes)
    ? rawDocsPendentes
        .filter((d: any) => d && (d.descricao || d.st_descricao_eti))
        .map((d: any) => ({
          descricao: String(d.descricao || d.st_descricao_eti),
          idEtiqueta: cleanStr(d.id_etiqueta_eti),
        }))
    : undefined;

  const rawArquivos = source?.arquivos ?? parentRaw?.arquivos;
  const arquivos = Array.isArray(rawArquivos) && rawArquivos.length > 0 ? rawArquivos : undefined;

  const idChequeRaw = cleanStr(getField('id_cheque_pdes', 'st_cheque_pdes'));
  const idBorderoRaw = cleanStr(getField('id_bordero_bor'));
  const idContaBancariaRaw = cleanStr(getField('id_contabanco_cb'));
  const nomeBanco = cleanStr(getField('st_nome_banc'));
  const agencia = cleanStr(getField('st_numero_agb', 'st_agencia_cb'));
  const contaBancaria = cleanStr(getField('st_conta_cb'));
  let descricaoContaBancaria = cleanStr(getField('st_descricao_cb'));
  if (!descricaoContaBancaria && (nomeBanco || contaBancaria)) {
    descricaoContaBancaria = nomeBanco
      ? (contaBancaria ? `${nomeBanco} (Ag: ${agencia || '-'} CC: ${contaBancaria})` : nomeBanco)
      : `CC: ${contaBancaria}${agencia ? ` (Ag: ${agencia})` : ''}`;
  }

  let criadoPorSuperlogica = cleanStr(
    getField(
      'st_nome_usu',
      'st_apelido_usu',
      'st_login_usu',
      'st_usuario_des',
      'st_usuariogeracao_des',
      'st_nomeusuario_des',
      'st_usuario_geracao',
      'st_usuario_criacao',
      'st_criadopor_des',
      'st_operador_des',
      'st_email_usu',
      'st_usuario_pdes',
      'nm_usuario_des',
      'st_nome_operador',
      'st_login_operador'
    )
  );
  if (!criadoPorSuperlogica) {
    // Fallback dinâmico para chaves de usuário/operador retornadas pela Superlógica em diferentes versões do payload
    for (const obj of [source, parentRaw]) {
      if (!obj || typeof obj !== 'object') continue;
      for (const [k, v] of Object.entries(obj)) {
        if (typeof v !== 'string') continue;
        const val = v.trim();
        if (!val || /^\d+$/.test(val) || val === '0') continue;
        if (/(?:^|_)(?:usu|usuario|usuariogeracao|operador|criadopor|autor)(?:$|_)/i.test(k) && !/^id_/i.test(k) && !/^dt_/i.test(k) && !/^fl_/i.test(k)) {
          criadoPorSuperlogica = val;
          break;
        }
      }
      if (criadoPorSuperlogica) break;
    }
  }

  return {
    primaryApro,
    apropriacoes: apropriacoes.length > 0 ? apropriacoes : undefined,
    valorOriginal,
    valorDesconto: valorDesconto > 0 ? valorDesconto : undefined,
    valorJuros: valorJuros > 0 ? valorJuros : undefined,
    valorMulta: valorMulta > 0 ? valorMulta : undefined,
    valorTotalEspeciais: Math.abs(valorTotalEspeciais) > 0.0001 ? valorTotalEspeciais : undefined,
    valorTributo: valorTributo > 0 ? valorTributo : undefined,
    valorTributoMulta: valorTributoMulta > 0 ? valorTributoMulta : undefined,
    valorTributoEncargos: valorTributoEncargos > 0 ? valorTributoEncargos : undefined,
    valorOutrasEntidades: valorOutrasEntidades > 0 ? valorOutrasEntidades : undefined,
    codigoReceita: cleanStr(getField('st_codigoreceita_pdes')),
    periodoTributo: normalizeSuperlogicaDateToIso(getField('dt_tributoperiodo_pdes')) || undefined,
    numeroRefTributo: cleanStr(getField('st_tributonumeroref_pdes')),
    tipoDocumento,
    tipoDocumentoNome,
    serieNota: cleanStr(getField('st_serienota_des')),
    dataGeracao: normalizeSuperlogicaDateToIso(getField('dt_geracao_des')) || undefined,
    criadoPorSuperlogica: criadoPorSuperlogica || undefined,
    dataAlteracao: cleanStr(getField('dt_alteracao_des')),
    dataPrevisaoCredito: normalizeSuperlogicaDateToIso(getField('dt_previsaocredito_pdes')) || undefined,
    idContato: cleanStr(getField('id_contato_con', 'id_favorecido_con', 'id_fornecedor_con')),
    cpfCnpjFornecedor: cleanStr(
      getField('st_cpf_con', 'st_cpfcnpjrecebedor_con', 'st_cnpj_con', 'st_cpfcnpj_con', 'st_cnpj_fav', 'st_cpf_fav')
    ),
    nomeRecebedor: cleanStr(getField('st_nomerecebedor_fav')),
    idContaBancaria: idContaBancariaRaw && idContaBancariaRaw !== '0' ? idContaBancariaRaw : undefined,
    nomeBanco,
    agencia,
    contaBancaria,
    descricaoContaBancaria,
    codigoBarras: cleanStr(getField('st_codigobarras_pdes', 'st_linhadigitavel_pdes')),
    chavePix: cleanStr(getField('st_pixchave_pdes', 'st_pixqrcode_pdes')),
    idCheque: idChequeRaw && idChequeRaw !== '0' ? idChequeRaw : undefined,
    idBordero: idBorderoRaw && idBorderoRaw !== '0' ? idBorderoRaw : undefined,
    codigoAutenticacao: cleanStr(getField('st_codautenticacaopag_pdes')),
    remessaStatus: cleanStr(getField('fl_remessastatus_pdes')),
    mensagemRetorno: cleanStr(getField('st_msgretorno_pdes')),
    observacoes: cleanStr(getField('st_observacao_des', 'st_observacoes_des')),
    observacoesInternas: cleanStr(getField('st_observacaointerna_des')),
    anotacao: cleanStr(getField('tx_anotacao_des')),
    // Tributação (EFD-Reinf)
    idClassificacaoTributaria: cleanStr(getField('id_classificacaotributaria_des')),
    classificacaoTributaria: cleanStr(getField('st_classificacao_tributaria')),
    idServicoPrestado: cleanStr(getField('id_classservicoprestado_des', 'id_servicoprestado_des')),
    servicoPrestado: cleanStr(getField('st_classificacao_servico_prestado')),
    idNaturezaRendimento: cleanStr(getField('id_natrend_des', 'id_naturezarendimento_des')),
    naturezaRendimento: cleanStr(getField('st_natureza_rendimento')),
    competenciaReinf: normalizeSuperlogicaDateToIso(getField('dt_competenciareinf_des')) || undefined,
    // Retenções de Impostos (RV2)
    reterImposto,
    idOrigemRetencao,
    idImpostoRetencao,
    valorTotalNf: valorTotalNf > 0 ? valorTotalNf : undefined,
    valorRetido: valorRetido > 0 ? valorRetido : undefined,
    valorMaoDeObra: valorMaoDeObra > 0 ? valorMaoDeObra : undefined,
    valorMaterial: valorMaterial > 0 ? valorMaterial : undefined,
    valorSubempreitada: valorSubempreitada > 0 ? valorSubempreitada : undefined,
    // Consumo
    consumoMatricula,
    unidadeConsumo,
    diasConsumo,
    totalConsumo,
    codigoInstalacao,
    documentosPendentes: documentosPendentes && documentosPendentes.length > 0 ? documentosPendentes : undefined,
    arquivos,
  };
}

export function extractParcelaInfo(
  source: any,
  parentRaw: any,
  fallbackIdx?: number,
  fallbackTotal?: number
): { numParcela?: string; parcelaAtual?: number; totalParcelas?: number } {
  const getVal = (...keys: string[]): string | undefined => {
    for (const k of keys) {
      if (source && source[k] !== undefined && source[k] !== null && String(source[k]).trim() !== '') {
        return String(source[k]).trim();
      }
      if (parentRaw && parentRaw[k] !== undefined && parentRaw[k] !== null && String(parentRaw[k]).trim() !== '') {
        return String(parentRaw[k]).trim();
      }
    }
    return undefined;
  };

  let current: number | undefined;
  let total: number | undefined;

  const combinedStr = getVal(
    'st_parcela_pdes',
    'ST_PARCELA_PDES',
    'st_parcela_des',
    'st_parcela',
    'num_parcela_pdes',
    'st_numparcela_pdes',
    'st_parcela_formatada',
    'st_parcelamento_pdes',
    'st_parcelamento_des',
    'parcela_formatada',
    'st_label_pdes'
  );

  if (combinedStr) {
    // Ex: "1/12", "01 / 12", "1 de 12", "2 DE 2", "1 de 12 parcelas"
    const matchRatio = combinedStr.match(/(\d+)\s*(?:\/|\bde\b)\s*(\d+)/i);
    if (matchRatio) {
      const c = parseInt(matchRatio[1], 10);
      const t = parseInt(matchRatio[2], 10);
      if (Number.isFinite(c) && c > 0) current = c;
      if (Number.isFinite(t) && t > 0) total = t;
    } else {
      const matchSingle = combinedStr.match(/^(\d+)$/);
      if (matchSingle) {
        const c = parseInt(matchSingle[1], 10);
        if (Number.isFinite(c) && c > 0) current = c;
      }
    }
  }

  if (current === undefined) {
    const rawCurrent = getVal(
      'nm_parcela_pdes',
      'NM_PARCELA_PDES',
      'nm_parcela',
      'nu_parcela_pdes',
      'nr_parcela_pdes',
      'parcela_atual',
      'nm_parcelaatual_pdes'
    );
    if (rawCurrent) {
      const c = parseInt(rawCurrent, 10);
      if (Number.isFinite(c) && c > 0) current = c;
    }
  }

  if (total === undefined) {
    const rawTotal = getVal(
      'nm_parcelas_des',
      'NM_PARCELAS_DES',
      'nm_parcelas',
      'NM_PARCELAS',
      'nm_parcelas_pdes',
      'qtd_parcelas_des',
      'qtd_parcelas',
      'nm_qtdparcelas_des',
      'nm_qtdparcelas_pdes',
      'nm_totalparcelas_des',
      'nm_totalparcelas_pdes',
      'total_parcelas',
      'st_totalparcelas_des',
      'st_qtdparcelas_des',
      'qtdparcelas'
    );
    if (rawTotal) {
      const t = parseInt(rawTotal, 10);
      if (Number.isFinite(t) && t > 0) total = t;
    }
  }

  if (fallbackTotal && fallbackTotal > 1) {
    const rawInicial = getVal('nm_parcelainicial_des', 'NM_PARCELAINICIAL', 'nm_parcelainicial', 'nm_parcela_inicial');
    const inicial = rawInicial ? Math.max(1, parseInt(rawInicial, 10) || 1) : 1;
    if (current === undefined && fallbackIdx !== undefined) {
      current = inicial + fallbackIdx;
    }
    if (total === undefined || total < fallbackTotal) {
      total = inicial > 1 ? inicial + fallbackTotal - 1 : fallbackTotal;
    }
  }

  // Não exibe "1 de 1" para despesas à vista (parcela única)
  if (total !== undefined && total <= 1 && (!current || current <= 1)) {
    return { numParcela: undefined, parcelaAtual: 1, totalParcelas: 1 };
  }

  const numParcela = formatParcelaLabel(current, total);
  return {
    numParcela,
    parcelaAtual: current,
    totalParcelas: total,
  };
}

export function buildParcelasResumoList(items: DespesaItem[]): DespesaParcelaResumo[] {
  const totalCount = items.length;
  const maxTotalFromItems = items.reduce((acc, it) => Math.max(acc, it.totalParcelas || 0), 0);
  const effectiveTotal = Math.max(totalCount, maxTotalFromItems);

  return items.map((it, idx) => {
    const atual = it.parcelaAtual && it.parcelaAtual > 0 ? it.parcelaAtual : idx + 1;
    const total = effectiveTotal > 1 ? effectiveTotal : it.totalParcelas;
    const label = formatParcelaLabel(atual, total) || it.numParcela;
    return {
      idParcela: it.idParcela,
      numParcela: label,
      parcelaAtual: atual,
      totalParcelas: total,
      vencimento: it.vencimento,
      valor: it.valor,
      valorOriginal: it.valorOriginal ?? it.valor,
      valorDesconto: it.valorDesconto,
      valorJuros: it.valorJuros,
      valorMulta: it.valorMulta,
      formaPagamento: it.formaPagamento,
      formaPagamentoNome: it.formaPagamentoNome || getFormaPagamentoNome(it.formaPagamento),
      liquidada: it.liquidada,
      dataLiquidacao: it.dataLiquidacao,
      idCheque: it.idCheque,
      codigoBarras: it.codigoBarras,
      nomeRecebedor: it.nomeRecebedor,
      idContaBancaria: it.idContaBancaria,
    };
  });
}

export function enrichSiblingParcelas(items: DespesaItem[]): DespesaItem[] {
  if (items.length === 0) return items;

  if (items.length >= 2) {
    const groups = new Map<string, DespesaItem[]>();
    for (const item of items) {
      const rawId = String(item.idDespesa || '').trim();
      if (!rawId || !/^\d+$/.test(rawId) || rawId === '0') continue;
      const normalizedId = String(Number(rawId));
      const condoKey = String(item.idCondominio || '').trim();
      const key = `${condoKey}::${normalizedId}`;
      const arr = groups.get(key);
      if (arr) {
        arr.push(item);
      } else {
        groups.set(key, [item]);
      }
    }

    for (const group of groups.values()) {
      if (group.length < 2) continue;

      const distinctKeys = new Set(
        group.map((g) => String(g.idParcela || g.vencimento || g.id).trim())
      );
      if (distinctKeys.size < 2) continue;

      const sorted = [...group].sort((a, b) => {
        if (a.parcelaAtual && b.parcelaAtual && a.parcelaAtual !== b.parcelaAtual) {
          return a.parcelaAtual - b.parcelaAtual;
        }
        const ta = new Date(a.vencimento || 0).getTime();
        const tb = new Date(b.vencimento || 0).getTime();
        if (!isNaN(ta) && !isNaN(tb) && ta !== tb) return ta - tb;
        return String(a.idParcela || '').localeCompare(String(b.idParcela || ''), undefined, {
          numeric: true,
        });
      });

      const maxTotal = sorted.reduce(
        (acc, it) => Math.max(acc, it.totalParcelas || 0),
        sorted.length
      );

      sorted.forEach((it, idx) => {
        const atual = it.parcelaAtual && it.parcelaAtual > 0 ? it.parcelaAtual : idx + 1;
        const total = Math.max(maxTotal, atual);
        const label = formatParcelaLabel(atual, total);
        if (label && (!it.numParcela || !it.totalParcelas || it.totalParcelas < total)) {
          it.parcelaAtual = atual;
          it.totalParcelas = total;
          it.numParcela = label;
        }
      });

      if (sorted[0]) {
        recordParcelasInCache(sorted[0].idCondominio, sorted[0].idDespesa, sorted);
      }
    }
  }

  // Aplica rótulos de parcelas já conhecidos em cache (ex.: quando o usuário alterna de mês)
  for (const item of items) {
    if (!item.numParcela || !item.totalParcelas || item.totalParcelas <= 1) {
      const cached = getCachedParcelaLabel(item.idCondominio, item.idDespesa, item.idParcela);
      if (cached && cached.numParcela) {
        item.numParcela = cached.numParcela;
        item.parcelaAtual = cached.parcelaAtual ?? item.parcelaAtual;
        item.totalParcelas = cached.totalParcelas ?? item.totalParcelas;
      }
    }
  }

  return items;
}

export function parseApiDespesaRaw(raw: any, idCondominio: string, indexOffset: number): DespesaItem[] {
  if (!raw || typeof raw !== 'object') return [];

  // 1. Look for nested parcelas/installments (including lowercase despesa_parcela returned by idDespesa detail query)
  let rawParcelas: any[] = [];
  if (Array.isArray(raw.parcelas) && raw.parcelas.length > 0) {
    rawParcelas = raw.parcelas;
  } else if (Array.isArray(raw.com_parcelas) && raw.com_parcelas.length > 0) {
    rawParcelas = raw.com_parcelas;
  } else if (Array.isArray(raw.despesa_parcela) && raw.despesa_parcela.length > 0) {
    rawParcelas = raw.despesa_parcela;
  } else if (Array.isArray(raw.DESPESA_PARCELA) && raw.DESPESA_PARCELA.length > 0) {
    rawParcelas = raw.DESPESA_PARCELA;
  } else if (Array.isArray(raw.parcela) && raw.parcela.length > 0) {
    rawParcelas = raw.parcela;
  } else if (raw.parcelas && typeof raw.parcelas === 'object') {
    rawParcelas = Object.values(raw.parcelas).filter((p) => p && typeof p === 'object');
  } else if (raw.despesa_parcela && typeof raw.despesa_parcela === 'object') {
    rawParcelas = Object.values(raw.despesa_parcela).filter((p) => p && typeof p === 'object');
  } else if (raw.DESPESA_PARCELA && typeof raw.DESPESA_PARCELA === 'object') {
    rawParcelas = Object.values(raw.DESPESA_PARCELA).filter((p) => p && typeof p === 'object');
  }

  const masterDespesaId = raw.id_despesa_des ? String(raw.id_despesa_des) : undefined;
  const flRec = String(
    raw.fl_recorrente_des ??
    raw.FL_RECORRENTE_DES ??
    raw.fl_recorrente ??
    raw.FL_RECORRENTE ??
    '-1'
  ).trim();
  let tipoRec: TipoRecorrencia = 'avulsa';
  if (flRec === '1') tipoRec = 'recorrente_fixa';
  else if (flRec === '2') tipoRec = 'recorrente_variavel';
  else if (flRec === '0') tipoRec = 'extraordinaria';
  else if (flRec === '3') tipoRec = 'sindico';

  // Extrai apropriação principal do registro pai caso st_conta_cont não esteja no nível raiz
  const masterAproArr: any[] = Array.isArray(raw.apropriacao)
    ? raw.apropriacao
    : raw.apropriacao && typeof raw.apropriacao === 'object'
      ? Object.values(raw.apropriacao)
      : [];
  const masterPrimaryApro = masterAproArr.find((a) => a && String(a.fl_especial_apro ?? '0') !== '1' && a.st_conta_cont) || masterAproArr[0];

  const masterConta =
    pickValidAnalyticalAccountCode(
      raw.st_conta_cont,
      raw.ST_CONTA_CONT,
      masterPrimaryApro?.st_conta_cont,
      masterPrimaryApro?.ST_CONTA_CONT,
      raw.st_conta_plc,
      raw.ST_CONTA_PLC,
      raw.st_codigoconta_plc,
      raw.ST_CODIGOCONTA_PLC,
      raw.st_mascara_cont,
      raw.ST_MASCARA_CONT
    ) || '';
  const masterDescConta = cleanStr(raw.st_descricao_cont) || cleanStr(masterPrimaryApro?.st_descricao_cont) || masterConta;
  const masterFornecedor = cleanStr(raw.st_nome_con) || cleanStr(raw.st_nomerecebedor_fav) || cleanStr(raw.st_favorecido_fav) || cleanStr(raw.st_nome_fav) || 'Fornecedor';
  const masterFormaPag = String(raw.id_forma_pag ?? raw.id_formapagamento_fpg ?? '0');
  const masterDoc = cleanStr(raw.st_documento_des) || cleanStr(raw.st_notafiscal_des) || '';
  const masterGrupo = cleanStr(raw.st_nomegruposaldo_gs) || cleanStr(masterPrimaryApro?.st_nomegruposaldo_gs) || 'Ordinário';
  const masterIdGrupo = cleanStr(raw.id_gruposaldo_gs) || cleanStr(masterPrimaryApro?.id_gruposaldo_gs) || resolveGrupoSaldo(masterGrupo).id;
  const masterCompl =
    cleanStr(masterPrimaryApro?.st_complemento_apro) ||
    cleanStr(raw.st_complemento_apro) ||
    cleanStr(raw.st_complemento_pdes) ||
    cleanStr(raw.st_descricao_des) ||
    '';

  if (rawParcelas.length > 0) {
    const mappedItems: DespesaItem[] = rawParcelas.map((parc: any, pIdx: number) => {
      const parcelId = parc.id_parcela_pdes ? String(parc.id_parcela_pdes) : undefined;
      const parcInfo = extractParcelaInfo(parc, raw, pIdx, rawParcelas.length);
      const id = parcelId ? `p_${parcelId}` : `d_${masterDespesaId || indexOffset}_p_${pIdx}`;

      const valor = parseSafeNumber(parc.vl_valor_pdes || parc.vl_liquido_pdes || parc.vl_total_pdes || raw.vl_valor_pdes || raw.vl_total_des || raw.valor);
      const extra = extractDespesaExtraFields(parc, raw, valor);

      const conta =
        pickValidAnalyticalAccountCode(
          parc.st_conta_cont,
          parc.ST_CONTA_CONT,
          extra.primaryApro?.contaContabil,
          parc.st_conta_plc,
          parc.ST_CONTA_PLC,
          parc.st_codigoconta_plc,
          parc.ST_CODIGOCONTA_PLC,
          masterConta
        ) || '';
      const descConta = cleanStr(parc.st_descricao_cont) || extra.primaryApro?.descricaoConta || masterDescConta;
      const fornecedor = cleanStr(parc.st_nome_con) || cleanStr(parc.st_nome_fav) || cleanStr(parc.st_nomerecebedor_fav) || cleanStr(parc.st_favorecido_fav) || masterFornecedor;
      const formaPag = String(parc.id_forma_pag ?? parc.id_formapagamento_fpg ?? masterFormaPag);

      const venc = normalizeSuperlogicaDateToIso(parc.dt_vencimento_pdes || parc.dt_vencimento || raw.dt_vencimento_pdes || raw.dt_vencimento_des) || new Date().toISOString().split('T')[0];
      const dataDesp = normalizeSuperlogicaDateToIso(parc.dt_despesa_des || parc.dt_emissao_pdes || raw.dt_despesa_des || raw.dt_vencimento_pdes);
      const dataLiq = normalizeSuperlogicaDateToIso(parc.dt_liquidacao_pdes || parc.dt_liquidacao_des || parc.dt_pagamento_pdes || parc.dt_baixa_pdes || raw.dt_liquidacao_pdes || raw.dt_liquidacao_des || raw.dt_pagamento_des);

      const statusText = String(parc.st_status_pdes || parc.st_status || raw.st_status_des || raw.st_status || '').toLowerCase();
      const isStatusLiquidado = statusText.includes('liquid') || statusText.includes('pag') || statusText.includes('quit') || statusText.includes('baix') || statusText === '1' || statusText === 'paga' || statusText === 'liquidada';

      const isLiquidada = parc.fl_liquidado_pdes === '1' || parc.fl_liquidado_pdes === 1 ||
                          parc.fl_liquidado === '1' || parc.fl_liquidado === 1 ||
                          parc.fl_pago_pdes === '1' || parc.fl_pago_pdes === 1 ||
                          parc.fl_liquidada_pdes === '1' || parc.fl_liquidada === '1' ||
                          raw.fl_liquidado_pdes === '1' || raw.fl_liquidado_pdes === 1 ||
                          raw.fl_liquidado_des === '1' || raw.fl_liquidado_des === 1 ||
                          raw.fl_liquidado === '1' || raw.fl_liquidado === 1 ||
                          raw.fl_pago_des === '1' || raw.fl_pago_des === 1 ||
                          isStatusLiquidado ||
                          (!!dataLiq && dataLiq !== '0000-00-00' && dataLiq !== '');

      // Preserva o complemento exatamente como registrado na apropriação (não injeta "1 de 2" no complemento)
      const compl =
        extra.primaryApro?.complemento ||
        cleanStr(parc.st_complemento_apro) ||
        cleanStr(parc.st_complemento_pdes) ||
        cleanStr(parc.st_descricao_des) ||
        masterCompl;

      return {
        id,
        idDespesa: masterDespesaId || parcelId || id,
        idParcela: parcelId || id,
        idCondominio: String(raw.id_condominio_cond || idCondominio),
        fornecedor,
        idContato: extra.idContato,
        cpfCnpjFornecedor: extra.cpfCnpjFornecedor,
        nomeRecebedor: extra.nomeRecebedor,
        contaContabil: conta,
        descricaoConta: descConta,
        complemento: compl,
        valor,
        valorOriginal: extra.valorOriginal,
        valorDesconto: extra.valorDesconto,
        valorJuros: extra.valorJuros,
        valorMulta: extra.valorMulta,
        valorTotalEspeciais: extra.valorTotalEspeciais,
        valorTributo: extra.valorTributo,
        valorTributoMulta: extra.valorTributoMulta,
        valorTributoEncargos: extra.valorTributoEncargos,
        valorOutrasEntidades: extra.valorOutrasEntidades,
        codigoReceita: extra.codigoReceita,
        periodoTributo: extra.periodoTributo,
        numeroRefTributo: extra.numeroRefTributo,
        vencimento: venc,
        dataDespesa: dataDesp,
        dataGeracao: extra.dataGeracao,
        criadoPorSuperlogica: extra.criadoPorSuperlogica,
        dataAlteracao: extra.dataAlteracao,
        dataPrevisaoCredito: extra.dataPrevisaoCredito,
        numParcela: parcInfo.numParcela,
        parcelaAtual: parcInfo.parcelaAtual,
        totalParcelas: parcInfo.totalParcelas,
        formaPagamento: formaPag,
        formaPagamentoNome: getFormaPagamentoNome(formaPag),
        liquidada: isLiquidada,
        dataLiquidacao: dataLiq,
        recorrente: tipoRec,
        flRecorrente: flRec,
        tipoDocumento: extra.tipoDocumento,
        tipoDocumentoNome: extra.tipoDocumentoNome,
        numeroDocumento: cleanStr(parc.st_documento_des) || cleanStr(parc.st_notafiscal_des) || cleanStr(parc.st_numdocumento_pdes) || masterDoc,
        serieNota: extra.serieNota,
        grupoSaldo: cleanStr(parc.st_nomegruposaldo_gs) || extra.primaryApro?.grupoSaldo || masterGrupo,
        idGrupoSaldo: cleanStr(parc.id_gruposaldo_gs) || extra.primaryApro?.idGrupoSaldo || masterIdGrupo,
        idContaBancaria: extra.idContaBancaria,
        nomeBanco: extra.nomeBanco,
        agencia: extra.agencia,
        contaBancaria: extra.contaBancaria,
        descricaoContaBancaria: extra.descricaoContaBancaria,
        codigoBarras: extra.codigoBarras,
        chavePix: extra.chavePix,
        idCheque: extra.idCheque,
        idBordero: extra.idBordero,
        codigoAutenticacao: extra.codigoAutenticacao,
        remessaStatus: extra.remessaStatus,
        mensagemRetorno: extra.mensagemRetorno,
        observacoes: extra.observacoes,
        observacoesInternas: extra.observacoesInternas,
        anotacao: extra.anotacao,
        idClassificacaoTributaria: extra.idClassificacaoTributaria,
        classificacaoTributaria: extra.classificacaoTributaria,
        idServicoPrestado: extra.idServicoPrestado,
        servicoPrestado: extra.servicoPrestado,
        idNaturezaRendimento: extra.idNaturezaRendimento,
        naturezaRendimento: extra.naturezaRendimento,
        competenciaReinf: extra.competenciaReinf,
        reterImposto: extra.reterImposto,
        idOrigemRetencao: extra.idOrigemRetencao,
        idImpostoRetencao: extra.idImpostoRetencao,
        valorTotalNf: extra.valorTotalNf,
        valorRetido: extra.valorRetido,
        valorMaoDeObra: extra.valorMaoDeObra,
        valorMaterial: extra.valorMaterial,
        valorSubempreitada: extra.valorSubempreitada,
        consumoMatricula: extra.consumoMatricula,
        unidadeConsumo: extra.unidadeConsumo,
        diasConsumo: extra.diasConsumo,
        totalConsumo: extra.totalConsumo,
        codigoInstalacao: extra.codigoInstalacao,
        apropriacoes: extra.apropriacoes,
        documentosPendentes: extra.documentosPendentes,
        arquivos: extra.arquivos,
        raw: { ...raw, ...parc },
      };
    });

    if (mappedItems.length > 1) {
      const parcelasResumo = buildParcelasResumoList(mappedItems);
      const totalDespesa = roundMoney(
        parcelasResumo.reduce((acc, p) => acc + (p.valorOriginal ?? p.valor), 0)
      );
      return mappedItems.map((it) => ({
        ...it,
        valorTotalDespesa: totalDespesa,
        parcelas: parcelasResumo,
      }));
    }

    return mappedItems;
  }

  // Single expense item (flat row returned by GET /despesas/index)
  const parcelId = raw.id_parcela_pdes ? String(raw.id_parcela_pdes) : undefined;
  const parcInfo = extractParcelaInfo(raw, raw);
  const id = parcelId ? `p_${parcelId}` : (masterDespesaId ? `d_${masterDespesaId}_${parcInfo.numParcela || indexOffset}` : `item_${indexOffset}`);

  const venc = normalizeSuperlogicaDateToIso(raw.dt_vencimento_pdes || raw.dt_vencimento_des) || new Date().toISOString().split('T')[0];
  const dataDesp = normalizeSuperlogicaDateToIso(raw.dt_despesa_des || raw.dt_vencimento_pdes || raw.dt_vencimento_des);
  const dataLiq = normalizeSuperlogicaDateToIso(raw.dt_liquidacao_pdes || raw.dt_liquidacao_des || raw.dt_pagamento_pdes || raw.dt_baixa_pdes || raw.dt_pagamento_des);

  const statusText = String(raw.st_status_pdes || raw.st_status_des || raw.st_status || '').toLowerCase();
  const isStatusLiquidado = statusText.includes('liquid') || statusText.includes('pag') || statusText.includes('quit') || statusText.includes('baix') || statusText === '1' || statusText === 'paga' || statusText === 'liquidada';

  const isLiquidada = raw.fl_liquidado_pdes === '1' || raw.fl_liquidado_pdes === 1 ||
                      raw.fl_liquidado_des === '1' || raw.fl_liquidado_des === 1 ||
                      raw.fl_liquidado === '1' || raw.fl_liquidado === 1 ||
                      raw.fl_pago_pdes === '1' || raw.fl_pago_pdes === 1 ||
                      raw.fl_pago_des === '1' || raw.fl_pago_des === 1 ||
                      isStatusLiquidado ||
                      (!!dataLiq && dataLiq !== '0000-00-00' && dataLiq !== '');

  const valor = parseSafeNumber(raw.vl_valor_pdes || raw.vl_total_des || raw.valor || raw.vl_valor_des);
  const rawTotalDespesa = parseSafeNumber(raw.vl_total_des || raw.vl_despesa_des);
  const extra = extractDespesaExtraFields(raw, raw, valor);

  return [{
    id,
    idDespesa: masterDespesaId || parcelId || id,
    idParcela: parcelId || id,
    idCondominio: String(raw.id_condominio_cond || idCondominio),
    fornecedor: masterFornecedor,
    idContato: extra.idContato,
    cpfCnpjFornecedor: extra.cpfCnpjFornecedor,
    nomeRecebedor: extra.nomeRecebedor,
    contaContabil: pickValidAnalyticalAccountCode(extra.primaryApro?.contaContabil, masterConta) || '',
    descricaoConta: extra.primaryApro?.descricaoConta || masterDescConta,
    complemento: extra.primaryApro?.complemento || masterCompl,
    valor,
    valorOriginal: extra.valorOriginal,
    valorTotalDespesa: rawTotalDespesa > valor + 0.01 ? rawTotalDespesa : undefined,
    valorDesconto: extra.valorDesconto,
    valorJuros: extra.valorJuros,
    valorMulta: extra.valorMulta,
    valorTotalEspeciais: extra.valorTotalEspeciais,
    valorTributo: extra.valorTributo,
    valorTributoMulta: extra.valorTributoMulta,
    valorTributoEncargos: extra.valorTributoEncargos,
    valorOutrasEntidades: extra.valorOutrasEntidades,
    codigoReceita: extra.codigoReceita,
    periodoTributo: extra.periodoTributo,
    numeroRefTributo: extra.numeroRefTributo,
    vencimento: venc,
    dataDespesa: dataDesp,
    dataGeracao: extra.dataGeracao,
    criadoPorSuperlogica: extra.criadoPorSuperlogica,
    dataAlteracao: extra.dataAlteracao,
    dataPrevisaoCredito: extra.dataPrevisaoCredito,
    numParcela: parcInfo.numParcela,
    parcelaAtual: parcInfo.parcelaAtual,
    totalParcelas: parcInfo.totalParcelas,
    formaPagamento: masterFormaPag,
    formaPagamentoNome: getFormaPagamentoNome(masterFormaPag),
    liquidada: isLiquidada,
    dataLiquidacao: dataLiq,
    recorrente: tipoRec,
    flRecorrente: flRec,
    tipoDocumento: extra.tipoDocumento,
    tipoDocumentoNome: extra.tipoDocumentoNome,
    numeroDocumento: masterDoc,
    serieNota: extra.serieNota,
    grupoSaldo: extra.primaryApro?.grupoSaldo || masterGrupo,
    idGrupoSaldo: extra.primaryApro?.idGrupoSaldo || masterIdGrupo,
    idContaBancaria: extra.idContaBancaria,
    nomeBanco: extra.nomeBanco,
    agencia: extra.agencia,
    contaBancaria: extra.contaBancaria,
    descricaoContaBancaria: extra.descricaoContaBancaria,
    codigoBarras: extra.codigoBarras,
    chavePix: extra.chavePix,
    idCheque: extra.idCheque,
    idBordero: extra.idBordero,
    codigoAutenticacao: extra.codigoAutenticacao,
    remessaStatus: extra.remessaStatus,
    mensagemRetorno: extra.mensagemRetorno,
    observacoes: extra.observacoes,
    observacoesInternas: extra.observacoesInternas,
    anotacao: extra.anotacao,
    idClassificacaoTributaria: extra.idClassificacaoTributaria,
    classificacaoTributaria: extra.classificacaoTributaria,
    idServicoPrestado: extra.idServicoPrestado,
    servicoPrestado: extra.servicoPrestado,
    idNaturezaRendimento: extra.idNaturezaRendimento,
    naturezaRendimento: extra.naturezaRendimento,
    competenciaReinf: extra.competenciaReinf,
    reterImposto: extra.reterImposto,
    idOrigemRetencao: extra.idOrigemRetencao,
    idImpostoRetencao: extra.idImpostoRetencao,
    valorTotalNf: extra.valorTotalNf,
    valorRetido: extra.valorRetido,
    valorMaoDeObra: extra.valorMaoDeObra,
    valorMaterial: extra.valorMaterial,
    valorSubempreitada: extra.valorSubempreitada,
    consumoMatricula: extra.consumoMatricula,
    unidadeConsumo: extra.unidadeConsumo,
    diasConsumo: extra.diasConsumo,
    totalConsumo: extra.totalConsumo,
    codigoInstalacao: extra.codigoInstalacao,
    apropriacoes: extra.apropriacoes,
    documentosPendentes: extra.documentosPendentes,
    arquivos: extra.arquivos,
    raw,
  }];
}

