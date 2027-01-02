import { getEdgeFunctionUrl } from '../supabase';
import { queuedSuperlogicaFetch as fetch } from '../superlogicaQueue';
import { PlanoMacro, ContaAnalitica, ContaBancariaItem, CondominioItem } from '../../types';
import { detectCategoria } from '../defaultAccounts';
import { useDebugStore } from '../debugStore';
import { getSuperlogicaHeaders, getCached, setCached } from './core';

export async function fetchPlanos(
  accessToken: string,
  idCondominio: string = '-1',
  forceRefresh: boolean = false
): Promise<{ planos: PlanoMacro[]; raw: any; fromCache?: boolean; error?: string }> {
  const cacheKey = `planos_${idCondominio}`;

  if (!forceRefresh) {
    const cached = getCached<PlanoMacro[]>(cacheKey);
    if (cached && cached.length > 0) {
      return { planos: cached, raw: { cached: true }, fromCache: true };
    }
  }

  const baseUrl = getEdgeFunctionUrl();
  const url = `${baseUrl}?acao=planos&idCondominio=${encodeURIComponent(idCondominio)}`;

  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: getSuperlogicaHeaders(accessToken),
    });

    const text = await response.text();
    let data: any;
    try {
      data = JSON.parse(text);
    } catch {
      return {
        planos: [],
        raw: text,
        error: `Resposta da API não é um JSON válido (HTTP ${response.status}): ${text.slice(0, 150)}`,
      };
    }

    if (!response.ok) {
      const errorMsg =
        data?.error ||
        data?.message ||
        data?.msg ||
        (typeof data === 'string' ? data : `Erro HTTP ${response.status}`);
      return { planos: [], raw: data, error: errorMsg };
    }

    // Inspect list structure
    let lista: any[] = [];
    if (Array.isArray(data)) {
      lista = data;
    } else if (Array.isArray(data?.data)) {
      lista = data.data;
    } else if (Array.isArray(data?.planos)) {
      lista = data.planos;
    } else if (Array.isArray(data?.retorno)) {
      lista = data.retorno;
    } else if (typeof data === 'object' && data !== null) {
      if (data.status && data.description && !Array.isArray(data)) {
        return {
          planos: [],
          raw: data,
          error: `Superlógica retornou status ${data.status}: ${data.description}`,
        };
      }
      const values = Object.values(data);
      if (values.length > 0 && typeof values[0] === 'object') {
        lista = values as any[];
      }
    }

    // If list is empty and user requested -1, attempt automatic fallback without idCondominio or with acao=planocontas
    if (lista.length === 0 && idCondominio === '-1') {
      try {
        const fallbackUrl = `${baseUrl}?acao=planocontas`;
        const fallbackResp = await fetch(fallbackUrl, {
          method: 'GET',
          headers: getSuperlogicaHeaders(accessToken),
        });
        if (fallbackResp.ok) {
          const fallbackData = await fallbackResp.json();
          const fallbackList = Array.isArray(fallbackData) ? fallbackData : fallbackData?.data || [];
          if (fallbackList.length > 0) {
            lista = fallbackList;
            data = fallbackData;
          }
        }
      } catch {
        // ignore fallback failure
      }
    }

    const planos: PlanoMacro[] = lista.map((item: any, idx: number) => {
      const id = String(
        item.ID_PLANODECONTAS_PLC ??
          item.id ??
          item.ID_PLANO_PLC ??
          item.id_planodecontas_plc ??
          item.id_plano ??
          item.ST_CODIGO_PLC ??
          idx
      );

      const nome =
        item.ST_NOME_PLC ||
        item.st_nome_plc ||
        item.ST_DESCRICAO_PLC ||
        item.st_descricao_plc ||
        item.ST_DESCRICAO_PLAN ||
        item.st_descricao_plan ||
        item.nome ||
        item.name ||
        `Plano ID ${id}`;

      return {
        id,
        nome,
        codigo: item.ST_CODIGO_PLC || item.ST_CONTA_PLC,
        raw: item,
      };
    });

    if (planos.length > 0) {
      setCached(cacheKey, planos);
    }

    return { planos, raw: data };
  } catch (err: any) {
    return {
      planos: [],
      raw: null,
      error: `Falha de conexão com a Edge Function: ${err.message}`,
    };
  }
}

// Helper to verify if a string has real descriptive words (contains letters, not just numeric masks or codes)
export function containsWords(val: any): boolean {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (trimmed.length < 2) return false;
  // If it's purely digits, dots, dashes, slashes, colons, underscores:
  if (/^[\d\.\-\/\:_\s]+$/.test(trimmed)) return false;
  // Must have at least one alphabetic character (including Portuguese accents):
  if (!/[a-zA-ZáéíóúÁÉÍÓÚãõÃÕâêôÂÊÔçÇàèìòùÀÈÌÒÙäëïöüÄËÏÖÜ]/.test(trimmed)) return false;
  // Exclude raw technical tokens or generic labels:
  if (/^Conta\s+\d+$/i.test(trimmed)) return false;
  if (/^Plano\s+Mestre/i.test(trimmed)) return false;
  if (trimmed.toLowerCase().includes('atualize a edge function')) return false;
  return true;
}

export function parseContasBancariasResponse(data: any): ContaBancariaItem[] {
  if (!data) return [];
  
  const candidates: any[] = [];

  const extractItems = (obj: any, depth = 0) => {
    if (!obj || depth > 5) return;
    if (Array.isArray(obj)) {
      for (const item of obj) {
        if (item && typeof item === 'object') {
          if (Array.isArray(item.CONTASBANCARIAS)) extractItems(item.CONTASBANCARIAS, depth + 1);
          if (Array.isArray(item.contasbancarias)) extractItems(item.contasbancarias, depth + 1);
          if (Array.isArray(item.contas)) extractItems(item.contas, depth + 1);
          if (Array.isArray(item.data)) extractItems(item.data, depth + 1);

          if (
            item.ID_CONTABANCO_CB ||
            item.id_contabanco_cb ||
            item.ID_CONTA_CB ||
            item.id_conta_cb ||
            item.ST_CONTA_CB ||
            item.st_conta_cb ||
            item.ST_DESCRICAO_CB ||
            item.st_descricao_cb ||
            item.ID_CB ||
            item.id_cb ||
            item.ST_BANCO_BANC ||
            item.st_banco_banc ||
            (item.id && (item.agencia || item.conta || item.banco || item.nome_banco))
          ) {
            candidates.push(item);
          }
        }
      }
    } else if (typeof obj === 'object') {
      if (Array.isArray(obj.data)) extractItems(obj.data, depth + 1);
      if (Array.isArray(obj.CONTASBANCARIAS)) extractItems(obj.CONTASBANCARIAS, depth + 1);
      if (Array.isArray(obj.contasbancarias)) extractItems(obj.contasbancarias, depth + 1);
      if (Array.isArray(obj.contas)) extractItems(obj.contas, depth + 1);
      if (Array.isArray(obj.retorno)) extractItems(obj.retorno, depth + 1);
      if (Array.isArray(obj.itens)) extractItems(obj.itens, depth + 1);
      if (Array.isArray(obj.resultado)) extractItems(obj.resultado, depth + 1);

      if (
        obj.ID_CONTABANCO_CB ||
        obj.id_contabanco_cb ||
        obj.ID_CONTA_CB ||
        obj.id_conta_cb ||
        obj.ST_CONTA_CB ||
        obj.st_conta_cb ||
        obj.ST_DESCRICAO_CB ||
        obj.st_descricao_cb ||
        obj.ID_CB ||
        obj.id_cb
      ) {
        candidates.push(obj);
      }

      // Handle associative objects with numeric keys { "0": {...}, "1": {...} }
      const keys = Object.keys(obj);
      if (keys.length > 0 && keys.every((k) => !isNaN(Number(k)))) {
        extractItems(Object.values(obj), depth + 1);
      }
    }
  };

  extractItems(data);

  // Fallback: If no candidate identified by specific fields, but data is an array of objects
  let rawList = candidates;
  if (rawList.length === 0 && Array.isArray(data) && data.length > 0 && typeof data[0] === 'object') {
    rawList = data;
  }

  const result: ContaBancariaItem[] = [];
  const seenIds = new Set<string>();

  rawList.forEach((item, index) => {
    if (!item || typeof item !== 'object') return;
    const id = String(
      item.ID_CONTABANCO_CB ??
      item.id_contabanco_cb ??
      item.ID_CONTA_CB ??
      item.id_conta_cb ??
      item.ID_CB ??
      item.id_cb ??
      item.id ??
      item.ID ??
      index + 1
    ).trim();

    if (seenIds.has(id)) return;
    seenIds.add(id);

    const idBanco = String(
      item.ID_BANCO_BANC ??
      item.id_banco_banc ??
      item.ID_BANCO ??
      item.id_banco ??
      ''
    ).trim();

    const nomeBanco = (
      item.ST_NOME_BANC ??
      item.st_nome_banc ??
      item.ST_BANCO_BANC ??
      item.st_banco_banc ??
      item.ST_BANCO ??
      item.st_banco ??
      item.banco ??
      item.nome_banco ??
      ''
    ).trim();

    const agencia = (
      item.ST_NUMERO_AGB ??
      item.st_numero_agb ??
      item.ST_AGENCIA_AGB ??
      item.st_agencia_agb ??
      item.agencia ??
      ''
    ).trim();

    const conta = (
      item.ST_CONTA_CB ??
      item.st_conta_cb ??
      item.ST_NUMERO_CB ??
      item.st_numero_cb ??
      item.conta ??
      ''
    ).trim();

    const descricao = (
      item.ST_DESCRICAO_CB ??
      item.st_descricao_cb ??
      item.ST_NOME_CB ??
      item.st_nome_cb ??
      item.descricao ??
      item.nome ??
      ''
    ).trim();

    const isPrincipal =
      String(
        item.FL_PRINCIPAL_CB ??
        item.fl_principal_cb ??
        item.FL_PADRAO_CB ??
        item.fl_padrao_cb ??
        item.principal ??
        '0'
      ) === '1' ||
      item.FL_PRINCIPAL_CB === 1 ||
      item.principal === true;

    const saldo = parseFloat(String(item.VL_SALDO_CB ?? item.vl_saldo_cb ?? item.saldo ?? 0).replace(',', '.')) || 0;

    let fullDesc = descricao;
    if (!fullDesc) {
      if (nomeBanco) {
        fullDesc = conta ? `${nomeBanco} (Ag: ${agencia || '-'} CC: ${conta})` : nomeBanco;
      } else if (conta) {
        fullDesc = `Conta CC: ${conta} ${agencia ? `(Ag: ${agencia})` : ''}`;
      } else {
        fullDesc = `Conta Bancária #${id}`;
      }
    }

    result.push({
      id,
      idBanco: idBanco || undefined,
      nomeBanco: nomeBanco || undefined,
      agencia: agencia || undefined,
      conta: conta || undefined,
      descricao: fullDesc,
      principal: isPrincipal,
      saldo,
      raw: item,
    });
  });

  return result;
}

export async function fetchContasBancarias(
  accessToken: string,
  idCondominio: string,
  forceRefresh: boolean = false
): Promise<{ contasBancarias: ContaBancariaItem[]; error?: string }> {
  if (!idCondominio || idCondominio === '-1') {
    return { contasBancarias: [] };
  }

  const cacheKey = `contas_bancarias_${idCondominio}`;
  if (!forceRefresh) {
    const cached = getCached<ContaBancariaItem[]>(cacheKey);
    if (cached && cached.length > 0) {
      return { contasBancarias: cached };
    }
  }

  const baseUrl = getEdgeFunctionUrl();

  const attempts = [
    {
      label: 'contabancos/index (Oficial)',
      url: `${baseUrl}?acao=contabancos/index&exibirDadosAgencia=1&exibirContasFechadas=1&exibirDadosBanco=1&exibirContasAtivas=1&idCondominio=${encodeURIComponent(idCondominio)}`,
    },
    {
      label: 'contabancos',
      url: `${baseUrl}?acao=contabancos&exibirDadosAgencia=1&exibirContasFechadas=1&exibirDadosBanco=1&exibirContasAtivas=1&idCondominio=${encodeURIComponent(idCondominio)}`,
    },
    {
      label: 'contasbancarias/index',
      url: `${baseUrl}?acao=contasbancarias/index&idCondominio=${encodeURIComponent(idCondominio)}&ID_CONDOMINIO_COND=${encodeURIComponent(idCondominio)}&apenasContasAtivas=1`,
    },
    {
      label: 'condominios/get (comDadosDasContasEReceitas)',
      url: `${baseUrl}?acao=condominios/get&id=${encodeURIComponent(idCondominio)}&comDadosDasContasEReceitas=1&apenasColunasPrincipais=0`,
    },
  ];

  let lastErrorMsg = '';

  for (const attempt of attempts) {
    try {
      const response = await fetch(attempt.url, {
        method: 'GET',
        headers: getSuperlogicaHeaders(accessToken),
      });

      const text = await response.text();
      let data: any;
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }

      // Log directly to debug store so errors/responses appear in Debug Panel
      useDebugStore.getState().addLog({
        url: attempt.url,
        method: 'GET',
        requestBody: null,
        responseStatus: response.status,
        responseBody: data,
        error: !response.ok ? (typeof data === 'object' ? data?.error || data?.message || data?.msg || `HTTP ${response.status}` : text) : undefined,
      });

      if (response.ok && data) {
        const parsed = parseContasBancariasResponse(data);
        if (parsed.length > 0) {
          setCached(cacheKey, parsed);
          return { contasBancarias: parsed };
        }
      } else if (!response.ok) {
        lastErrorMsg = typeof data === 'object' && (data?.error || data?.message || data?.msg)
          ? (data.error || data.message || data.msg)
          : `HTTP ${response.status}: ${String(text).slice(0, 100)}`;
      }
    } catch (err: any) {
      lastErrorMsg = err?.message || 'Erro de conexão';
      useDebugStore.getState().addLog({
        url: attempt.url,
        method: 'GET',
        requestBody: null,
        responseStatus: null,
        responseBody: null,
        error: `Exceção na requisição de Contas Bancárias (${attempt.label}): ${err.message}`,
      });
      console.warn(`[Superlógica] Falha na tentativa (${attempt.label}):`, err);
    }
  }

  // Fallback: check if the cached/loaded condominium list has raw data with contas
  const cachedCondos = getCached<CondominioItem[]>('condominios_list') || [];
  const activeCondo = cachedCondos.find((c) => String(c.id) === String(idCondominio));
  if (activeCondo?.raw) {
    const parsedFromCondo = parseContasBancariasResponse(activeCondo.raw);
    if (parsedFromCondo.length > 0) {
      setCached(cacheKey, parsedFromCondo);
      return { contasBancarias: parsedFromCondo };
    }
  }

  return { contasBancarias: [], error: lastErrorMsg || 'Nenhuma conta bancária retornada pela API' };
}

// Helper to strip redundant mask prefixes if the description has them (e.g. "1.1.7 - Telefone" -> "Telefone")
export function cleanAccountName(text: string, code?: string): string {
  let cleaned = text.trim();
  if (code && cleaned.startsWith(code)) {
    cleaned = cleaned.substring(code.length).replace(/^[\s\-–—\:\.]+/g, '').trim();
  }
  // Also strip any leading structural numbering like "1.1.7 - " or "1.1.07 "
  cleaned = cleaned.replace(/^\d+(\.\d+)+[\s\-–—\:\.]+/g, '').trim();
  return cleaned || text.trim();
}

export async function fetchContasAnaliticas(
  accessToken: string,
  idPlano: string,
  idCondominio: string = '-1',
  forceRefresh: boolean = false
): Promise<{ contas: ContaAnalitica[]; raw: any; fromCache?: boolean; error?: string }> {
  const cacheKey = `contas_${idPlano}_${idCondominio}`;

  if (!forceRefresh) {
    const cached = getCached<ContaAnalitica[]>(cacheKey);
    if (cached && cached.length > 0) {
      // Invalidate cache if it contains generic "Conta 1", "Plano Mestre", OR if names lack real descriptive words (like raw "1.1.7")
      const isStaleOrGeneric = cached.some(
        (c) =>
          !containsWords(c.nome) ||
          c.nome.includes('Plano Mestre') ||
          c.nome.includes('Atualize a Edge Function') ||
          /^Conta\s+\d+$/i.test(c.nome.trim()) ||
          /^[\d\.\-\/\:_\s]+$/.test(c.nome.trim())
      );
      if (!isStaleOrGeneric) {
        return { contas: cached, raw: { cached: true }, fromCache: true };
      }
    }
  }

  const baseUrl = getEdgeFunctionUrl();

  // Helper to extract the database ID (e.g. "8")
  const resolveAccountId = (item: any, idx: number): string => {
    if (!item || typeof item !== 'object') return String(idx);
    return String(
      item.ID_CONTA_CONT ??
        item.id_conta_cont ??
        item.ID_PLANODECONTAS_PLC ??
        item.id_planodecontas_plc ??
        item.ID_PLANOCONTA_PLC ??
        item.id_planoconta_plc ??
        item.ID_CONTA_PLC ??
        item.id_conta_plc ??
        item.ID_CONTA ??
        item.id_conta ??
        item.id ??
        item.ID ??
        idx
    );
  };

  // Helper to extract the accounting code/mask (e.g. "1.1.7")
  const resolveAccountCode = (item: any, fallbackId: string): string => {
    if (!item || typeof item !== 'object') return fallbackId;

    const candidates = [
      item.ST_CONTA_CONT,
      item.st_conta_cont,
      item.ST_CONTA_PLC,
      item.st_conta_plc,
      item.ST_CONTA_CON,
      item.st_conta_con,
      item.ST_CONTA,
      item.st_conta,
      item.CD_CONTA_CONT,
      item.cd_conta_cont,
      item.CD_CONTA_PLC,
      item.cd_conta_plc,
      item.CD_CONTA,
      item.cd_conta,
      item.ST_MASCARA_CONT,
      item.st_mascara_cont,
      item.ST_MASCARA_PLC,
      item.st_mascara_plc,
      item.ST_MASCARA,
      item.st_mascara,
      item.ST_ESTRUTURAL_CONT,
      item.st_estrutural_cont,
      item.ST_ESTRUTURAL_PLC,
      item.st_estrutural_plc,
      item.ST_ESTRUTURAL,
      item.st_estrutural,
      item.ST_CODIGO_CONT,
      item.st_codigo_cont,
      item.ST_CODIGO_PLC,
      item.st_codigo_plc,
      item.ST_CODIGO,
      item.st_codigo,
      item.CODIGO,
      item.codigo,
    ];

    for (const c of candidates) {
      if (typeof c === 'string' && c.trim().length > 0) {
        return c.trim();
      }
    }

    // Scan for any string formatted like an accounting mask e.g. "1.1.7" or "1.01.002"
    for (const [, v] of Object.entries(item)) {
      if (typeof v === 'string' && /^\d+(\.\d+)+$/.test(v.trim())) {
        return v.trim();
      }
    }

    return fallbackId;
  };

  // Resolve real descriptive name from Superlógica account attributes (Água, Energia, Salários, etc.)
  const resolveAccountName = (item: any, codigo?: string): string => {
    if (!item || typeof item !== 'object') return '';

    // Primary candidates: Superlógica fields for description and name
    const candidates = [
      item.ST_DESCRICAO_CONT,
      item.st_descricao_cont,
      item.ST_DESCRICAO_PLC,
      item.st_descricao_plc,
      item.ST_DESCRICAO_CON,
      item.st_descricao_con,
      item.ST_DESCRICAO_CTA,
      item.st_descricao_cta,
      item.ST_DESCRICAO,
      item.st_descricao,
      item.DESCRICAO,
      item.descricao,
      item.ST_NOME_CONT,
      item.st_nome_cont,
      item.ST_NOME_PLC,
      item.st_nome_plc,
      item.ST_NOME_CON,
      item.st_nome_con,
      item.ST_NOME,
      item.st_nome,
      item.NOME,
      item.nome,
      item.NAME,
      item.name,
      item.DS_CONTA_CONT,
      item.ds_conta_cont,
      item.DS_CONTA_PLC,
      item.ds_conta_plc,
      item.DS_CONTA,
      item.ds_conta,
      item.NM_CONTA_CONT,
      item.nm_conta_cont,
      item.NM_CONTA_PLC,
      item.nm_conta_plc,
      item.NM_CONTA,
      item.nm_conta,
      item.ST_TITULO_CONT,
      item.st_titulo_cont,
      item.ST_TITULO_PLC,
      item.st_titulo_plc,
      item.ST_TITULO,
      item.st_titulo,
      item.TITULO,
      item.titulo,
      item.ST_APELIDO_CONT,
      item.st_apelido_cont,
      item.ST_APELIDO_PLC,
      item.st_apelido_plc,
      item.ST_APELIDO,
      item.st_apelido,
      item.ST_HISTORICO_CONT,
      item.st_historico_cont,
      item.ST_HISTORICO,
      item.st_historico,
      item.HISTORICO,
      item.historico,
      item.ST_COMPLEMENTO,
      item.st_complemento,
      item.label,
      item.LABEL,
      item.title,
      item.TITLE,
      item.description,
      item.DESCRIPTION,
      item.text,
      item.TEXT,
    ];

    for (const val of candidates) {
      if (containsWords(val)) {
        return cleanAccountName(val, codigo);
      }
    }

    // Secondary scan: inspect properties whose key names indicate description or title
    for (const [k, v] of Object.entries(item)) {
      if (typeof v === 'string' && containsWords(v)) {
        const kLower = k.toLowerCase();
        if (
          kLower.includes('desc') ||
          kLower.includes('nom') ||
          kLower.includes('name') ||
          kLower.includes('tit') ||
          kLower.includes('label') ||
          kLower.includes('hist') ||
          kLower.includes('apel') ||
          kLower.includes('compl')
        ) {
          return cleanAccountName(v, codigo);
        }
      }
    }

    // Tertiary scan: any string property containing letters (excluding technical metadata)
    for (const [, v] of Object.entries(item)) {
      if (typeof v === 'string' && containsWords(v)) {
        const trimmed = v.trim();
        if (
          !trimmed.startsWith('http') &&
          !trimmed.startsWith('ey') &&
          !/^[0-9a-f-]{36}$/i.test(trimmed) &&
          trimmed.length > 2 &&
          trimmed.length < 120
        ) {
          return cleanAccountName(trimmed, codigo);
        }
      }
    }

    // Check nested objects if present
    for (const [, sub] of Object.entries(item)) {
      if (sub && typeof sub === 'object' && !Array.isArray(sub)) {
        const subName = resolveAccountName(sub, codigo);
        if (subName) return subName;
      }
    }

    return '';
  };

  // Recursive helper to flatten tree structures if Superlógica returns accounts with children
  const extractAccountsList = (input: any): any[] => {
    if (!input) return [];
    if (Array.isArray(input)) {
      let acc: any[] = [];
      for (const item of input) {
        const hasChildren =
          (Array.isArray(item.contas) && item.contas.length > 0) ||
          (Array.isArray(item.itens) && item.itens.length > 0) ||
          (Array.isArray(item.subcontas) && item.subcontas.length > 0) ||
          (Array.isArray(item.filhos) && item.filhos.length > 0);

        if (hasChildren) {
          if (Array.isArray(item.contas)) acc = acc.concat(extractAccountsList(item.contas));
          if (Array.isArray(item.itens)) acc = acc.concat(extractAccountsList(item.itens));
          if (Array.isArray(item.subcontas)) acc = acc.concat(extractAccountsList(item.subcontas));
          if (Array.isArray(item.filhos)) acc = acc.concat(extractAccountsList(item.filhos));
          // Keep container as synthetic only if it has a real name
          if (resolveAccountName(item)) {
            acc.push({ ...item, FL_SINTETICA_PLC: '1' });
          }
        } else {
          acc.push(item);
        }
      }
      return acc;
    }
    if (typeof input === 'object') {
      if (Array.isArray(input.contas)) return extractAccountsList(input.contas);
      if (Array.isArray(input.itens)) return extractAccountsList(input.itens);
      if (Array.isArray(input.data)) return extractAccountsList(input.data);
      if (Array.isArray(input.subcontas)) return extractAccountsList(input.subcontas);
      if (Array.isArray(input.retorno)) return extractAccountsList(input.retorno);
      const vals = Object.values(input);
      if (vals.length > 0 && typeof vals[0] === 'object') {
        return extractAccountsList(vals);
      }
    }
    return [];
  };

  // Check if a list of accounts has real, meaningful descriptions (Água, Energia, Salários, etc.)
  const hasRealDescriptions = (list: any[]): boolean => {
    if (!list || list.length === 0) return false;
    return list.some((it) => {
      const name = resolveAccountName(it);
      return (
        name.length > 0 &&
        !/^Conta\s+\d+$/i.test(name.trim()) &&
        !name.toLowerCase().includes('plano mestre')
      );
    });
  };

  // URL priority list:
  // We prioritize fetching with the specific idPlano first (defaulting to '0')!
  try {
    const planoTarget = (idPlano !== undefined && idPlano !== '') ? idPlano : '0';
    const baseCandidateQueries = [
      `acao=planocontas&idCondominio=${encodeURIComponent(idCondominio)}&comEstrutura=1&itensPorPagina=500`,
      `acao=planocontas/index&idCondominio=${encodeURIComponent(idCondominio)}&comEstrutura=1&itensPorPagina=500`,
      `acao=planocontas&idPlano=${encodeURIComponent(planoTarget)}&idCondominio=${encodeURIComponent(idCondominio)}&itensPorPagina=500`,
      `acao=contas&idPlano=${encodeURIComponent(planoTarget)}&idCondominio=${encodeURIComponent(idCondominio)}&itensPorPagina=500`,
      `acao=planocontas&itensPorPagina=500`,
    ];

    let bestList: any[] = [];
    let bestRawData: any = null;
    let lastError: string | undefined = undefined;

    for (const baseQuery of baseCandidateQueries) {
      let page = 1;
      let hasMore = true;
      let accumulatedForQuery: any[] = [];
      const seenPageKeys = new Set<string>();
      let lastDataForQuery: any = null;

      while (hasMore && page <= 10) {
        const url = `${baseUrl}?${baseQuery}${baseQuery.includes('?') ? '&' : (baseQuery ? '&' : '')}pagina=${page}`;
        const reqLog = {
          url,
          method: 'GET',
          requestBody: { idPlano, idCondominio, baseQuery, pagina: page },
          responseStatus: null as number | null,
          responseBody: null as any,
        };
        try {
          const response = await fetch(url, {
            method: 'GET',
            headers: getSuperlogicaHeaders(accessToken),
          });

          reqLog.responseStatus = response.status;
          const text = await response.text();
          reqLog.responseBody = text;

          useDebugStore.getState().addLog(reqLog);

          if (!response.ok) {
            lastError = `HTTP ${response.status}: ${text.slice(0, 150)}`;
            break;
          }

          let data: any;
          try {
            data = JSON.parse(text);
          } catch {
            break;
          }

          const extracted = extractAccountsList(data);
          if (extracted.length > 0) {
            let addedOnThisPage = 0;
            for (let i = 0; i < extracted.length; i++) {
              const entry = extracted[i];
              const entryKey = `${resolveAccountId(entry, i)}|${resolveAccountCode(entry, String(i))}|${resolveAccountName(entry)}`;
              if (!seenPageKeys.has(entryKey)) {
                seenPageKeys.add(entryKey);
                accumulatedForQuery.push(entry);
                addedOnThisPage++;
              }
            }
            lastDataForQuery = data;
            if (addedOnThisPage === 0 || extracted.length < 25) {
              hasMore = false;
            } else {
              page++;
            }
          } else {
            hasMore = false;
          }
        } catch (err: any) {
          lastError = err.message;
          useDebugStore.getState().addLog({
            ...reqLog,
            error: err.message,
          });
          break;
        }
      }

      if (accumulatedForQuery.length > 0) {
        // If this URL returned real accounts with descriptions, save and break IMMEDIATELY!
        if (hasRealDescriptions(accumulatedForQuery)) {
          bestList = accumulatedForQuery;
          bestRawData = lastDataForQuery;
          break;
        }
        // If we haven't found any real descriptions yet, keep the best candidate found so far
        if (bestList.length === 0 || (!hasRealDescriptions(bestList) && accumulatedForQuery.length > bestList.length)) {
          bestList = accumulatedForQuery;
          bestRawData = lastDataForQuery;
        }
      }
    }

    let lista = bestList;

    if (lista.length === 0) {
      return {
        contas: [],
        raw: bestRawData,
        error: lastError || 'Nenhuma conta contábil retornada pela API do Superlógica.',
      };
    }

    // If we have items with real names, filter out any nameless container wrappers
    const countWithRealNames = lista.filter((it) => resolveAccountName(it).length > 0).length;
    if (countWithRealNames > 0) {
      lista = lista.filter((it) => resolveAccountName(it).length > 0);
    }

    const contas: ContaAnalitica[] = lista.map((item: any, idx: number) => {
      const id = resolveAccountId(item, idx);
      const codigo = resolveAccountCode(item, id);

      // Prioritize resolved real name with descriptive words
      let nome = resolveAccountName(item, codigo);

      if (!nome) {
        nome = `Conta ${codigo}`;
      }

      // In Superlogica Condomínios: FL_SINTETICA_PLC === '1' means group/synthetic account (cannot receive expense)
      const isSintetica =
        item.FL_SINTETICA_PLC === '1' ||
        item.FL_SINTETICA_PLC === 1 ||
        item.FL_SINTETICA_PLC === true ||
        item.TIPO === 'S' ||
        item.tipo === 'sintetica';

      const categoria = detectCategoria(nome, codigo);

      return {
        id,
        codigo,
        nome,
        idPlano,
        tipo: isSintetica ? 'sintetica' : 'analitica',
        categoria,
        raw: item,
      };
    });

    if (contas.length > 0) {
      setCached(cacheKey, contas);
    }

    return { contas, raw: bestRawData };
  } catch (err: any) {
    return {
      contas: [],
      raw: null,
      error: `Falha de conexão com a Edge Function: ${err.message}`,
    };
  }
}

