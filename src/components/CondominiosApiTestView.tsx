import React, { useState, useEffect, useMemo } from 'react';
import {
  Building2,
  RefreshCw,
  Search,
  CheckCircle2,
  AlertCircle,
  Copy,
  Check,
  Code,
  Sliders,
  ChevronDown,
  ChevronUp,
  ArrowRight,
  Database,
  Terminal,
  KeyRound,
  Sparkles,
  Info,
  Layers,
  MapPin,
  Calendar,
  CreditCard,
  FileText,
  ShieldCheck
} from 'lucide-react';
import { getEdgeFunctionUrl, DEFAULT_SUPABASE_ANON_KEY, DEFAULT_SUPABASE_URL, getSuperlogicaTokens, setSuperlogicaTokens } from '../lib/supabase';
import { CondominioItem } from '../types';

interface CondominiosApiTestViewProps {
  onSelectCondominioForApp: (condominio: CondominioItem) => void;
  onBackToApp: () => void;
}

export interface SuperlogicaCondominioRaw {
  id_condominio_cond?: string | number;
  ID_CONDOMINIO_COND?: string | number;
  st_nome_cond?: string;
  ST_NOME_COND?: string;
  st_fantasia_cond?: string;
  ST_FANTASIA_COND?: string;
  st_cnpj_cond?: string;
  ST_CNPJ_COND?: string;
  st_cpf_cond?: string;
  ST_CPF_COND?: string;
  st_cidade_cond?: string;
  ST_CIDADE_COND?: string;
  st_estado_cond?: string;
  ST_ESTADO_COND?: string;
  st_endereco_cond?: string;
  ST_ENDERECO_COND?: string;
  st_numeroendereco_cond?: string;
  st_bairro_cond?: string;
  st_cep_cond?: string;
  dt_fechamento_cond?: string;
  dt_diavencimento_cond?: string;
  id_planoconta_plc?: string | number;
  fl_ativo_cond?: string | number;
  [key: string]: any;
}

// Example response extracted directly from the user's Superlógica documentation snippet
const SAMPLE_DOC_RESPONSE: SuperlogicaCondominioRaw = {
  st_cep_cond: "13178-380",
  st_url_cond: "",
  st_inscrestadual_cond: "",
  fl_tipocond_cond: "",
  id_condominio_cond: "9",
  id_planoconta_plc: "8",
  dt_diadebito_cond: "0",
  dt_diavencimento_cond: "10",
  id_tipocobranca_tco: "1",
  st_cnpj_cond: "",
  st_email_cond: "",
  st_cpf_cond: "389.013.228-62",
  st_estado_cond: "25",
  st_telefone_cond: "",
  st_observacao_cond: "",
  st_fax_cond: "",
  st_nome_cond: "Adriely Marques Da Silva Pereira Virgulino",
  st_endereco_cond: "Rua Regina Consulin Esclhão",
  st_complemento_cond: "",
  st_bairro_cond: "Jardim Maria Antonia (Nova Veneza)",
  st_cidade_cond: "Sumaré",
  st_fantasia_cond: "Driih Marquez",
  fl_ativo_cond: "1",
  nm_txfundocx_cond: "10.00",
  nm_txjuros_cond: "1.00",
  nm_txmulta_cond: "2.00",
  st_inadimplente_cond: "0.00",
  id_tipocondominio_tcon: "1",
  id_tipojuros_cond: "1",
  fl_jurosatualizar_vl_base_cond: "1",
  fl_multaatualizar_vl_base_cond: "1",
  nm_diasparaatualizar_cond: "30",
  fl_juroscompostos_cond: "1",
  fl_multaprorata_cond: "0",
  nm_multamaxima_cond: "",
  st_label_cond: "",
  nm_txhonorario_cond: "0.00",
  id_contato_vazia_con: "4088",
  nm_txdesconto_cond: "11.7647",
  nm_descontoatedia_cond: "0",
  fl_descontovalorfixo_cond: "0",
  fl_multasobrejuros_cond: "0",
  nm_txdesconto2_cond: "0.0000",
  nm_txdesconto3_cond: "0.0000",
  nm_descontoatedia2_cond: "0",
  nm_descontoatedia3_cond: "0",
  fl_descontovalorfixo2_cond: "0",
  fl_descontovalorfixo3_cond: "0",
  fl_descontoapenascontas_cond: "1",
  dt_fechamento_cond: "01/01/2017",
  id_licitamais_cond: "66680",
  st_token_emp: "1125ba77cd5bd5fdac9ade7ceab5d72f",
  st_numeroendereco_cond: "",
  st_credencialpj_cond: "",
  st_chavepj_cond: ""
};

export const CondominiosApiTestView: React.FC<CondominiosApiTestViewProps> = ({
  onSelectCondominioForApp,
  onBackToApp,
}) => {
  // Query parameters for the backend proxy
  const [paramAcao, setParamAcao] = useState('condominios');
  const [paramId, setParamId] = useState('-1');
  const [somenteAtivos, setSomenteAtivos] = useState('1');
  const [ignorarModelo, setIgnorarModelo] = useState('1');
  const [apenasColunasPrincipais, setApenasColunasPrincipais] = useState('1');
  const [apenasDadosPlano, setApenasDadosPlano] = useState('0');
  const [comDataFechamento, setComDataFechamento] = useState('1');
  const [itensPorPagina, setItensPorPagina] = useState('50');
  const [pagina, setPagina] = useState('1');

  // Superlógica API Custom Tokens
  const [appToken, setAppToken] = useState(() => getSuperlogicaTokens().appToken);
  const [accessTokenInput, setAccessTokenInput] = useState(() => getSuperlogicaTokens().accessToken);

  const handleSaveTokens = () => {
    setSuperlogicaTokens(appToken, accessTokenInput);
    addLog(`Chaves Superlógica (app_token e access_token) atualizadas com sucesso.`);
  };
  const [showConfig, setShowConfig] = useState(false);
  const [showRawJson, setShowRawJson] = useState(true);
  const [showLogs, setShowLogs] = useState(true);
  const [showSnippet, setShowSnippet] = useState(false);
  const [copied, setCopied] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');

  // Execution States
  const [loading, setLoading] = useState(false);
  const [responseStatus, setResponseStatus] = useState<number | null>(null);
  const [responseTimeMs, setResponseTimeMs] = useState<number | null>(null);
  const [rawResponse, setRawResponse] = useState<any>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [condominiosList, setCondominiosList] = useState<SuperlogicaCondominioRaw[]>([]);
  const [fetchMethodUsed, setFetchMethodUsed] = useState<string>('');
  const [consoleLogs, setConsoleLogs] = useState<string[]>([]);

  const addLog = (msg: string) => {
    const time = new Date().toLocaleTimeString('pt-BR');
    setConsoleLogs((prev) => [`[${time}] ${msg}`, ...prev.slice(0, 49)]);
  };

  const edgeBaseUrl = getEdgeFunctionUrl();

  // Build target query string
  const queryParams = new URLSearchParams({
    acao: paramAcao,
    id: paramId,
    somenteCondominiosAtivos: somenteAtivos,
    ignorarCondominioModelo: ignorarModelo,
    apenasColunasPrincipais: apenasColunasPrincipais,
    apenasDadosDoPlanoDeContas: apenasDadosPlano,
    comDataFechamento: comDataFechamento,
    itensPorPagina: itensPorPagina,
    pagina: pagina,
  });

  const fullBackendUrl = `${edgeBaseUrl}?${queryParams.toString()}`;

  const executeApiRequest = async () => {
    setLoading(true);
    setErrorMessage(null);
    setResponseStatus(null);
    setResponseTimeMs(null);

    const startTime = performance.now();
    addLog(`Iniciando requisição via Supabase Backend (${edgeBaseUrl})...`);
    addLog(`Parâmetros: acao=${paramAcao}, id=${paramId}, itensPorPagina=${itensPorPagina}`);
    addLog(`Headers: apikey="sb_publishable_... (Supabase)", Authorization="Bearer sb_publishable_..."`);

    try {
      let resultData: any = null;
      let statusCode = 200;

      // Call Supabase Edge Function with standard credentials
      const response = await fetch(fullBackendUrl, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          apikey: DEFAULT_SUPABASE_ANON_KEY,
          Authorization: `Bearer ${DEFAULT_SUPABASE_ANON_KEY}`,
        },
      });

      statusCode = response.status;
      setResponseStatus(statusCode);
      setFetchMethodUsed(`Supabase Edge Function (HTTP ${statusCode})`);
      addLog(`Backend Supabase respondeu com status HTTP ${statusCode}`);

      const text = await response.text();
      try {
        resultData = JSON.parse(text);
        addLog(`Corpo da resposta recebido como JSON (${JSON.stringify(resultData).length} bytes)`);
      } catch {
        resultData = text;
        addLog(`Corpo da resposta recebido como Texto: "${text.slice(0, 120)}"`);
      }

      const endTime = performance.now();
      const elapsed = Math.round(endTime - startTime);
      setResponseTimeMs(elapsed);
      setRawResponse(resultData);

      // Extract condominium list
      let extracted: SuperlogicaCondominioRaw[] = [];

      if (statusCode === 403 || statusCode === 401) {
        addLog(`Aviso HTTP ${statusCode}: Verifique se a ação ou permissão está configurada no backend.`);
        if (typeof resultData === 'object' && (resultData?.error || resultData?.message)) {
          setErrorMessage(`Supabase Proxy: ${resultData.error || resultData.message}`);
        } else {
          setErrorMessage(`HTTP ${statusCode}: Acesso recusado pela Edge Function para a ação "${paramAcao}".`);
        }
      } else if (Array.isArray(resultData)) {
        extracted = resultData;
        addLog(`✅ Sucesso! Array de ${extracted.length} condomínios extraído.`);
      } else if (resultData && typeof resultData === 'object') {
        if (Array.isArray(resultData.data)) {
          extracted = resultData.data;
        } else if (Array.isArray(resultData.condominios)) {
          extracted = resultData.condominios;
        } else if (Array.isArray(resultData.retorno)) {
          extracted = resultData.retorno;
        } else if (resultData.id_condominio_cond || resultData.st_nome_cond) {
          extracted = [resultData];
        }

        if (extracted.length > 0) {
          addLog(`✅ Sucesso! ${extracted.length} condomínio(s) extraído(s) do objeto de resposta.`);
        } else {
          addLog(`Objeto recebido não contém lista direta de condomínios.`);
          if (resultData.status && resultData.description) {
            setErrorMessage(`Superlógica [${resultData.status}]: ${resultData.description}`);
          } else if (resultData.error || resultData.message) {
            setErrorMessage(String(resultData.error || resultData.message));
          }
        }
      }

      setCondominiosList(extracted);
    } catch (err: any) {
      const endTime = performance.now();
      setResponseTimeMs(Math.round(endTime - startTime));
      addLog(`❌ Exceção na requisição: ${err.message}`);
      setErrorMessage(`Erro ao conectar ao Supabase Backend: ${err.message}`);
    } finally {
      setLoading(false);
    }
  };

  // Run on mount
  useEffect(() => {
    executeApiRequest();
  }, []);

  const handleCopyJson = () => {
    if (!rawResponse) return;
    const textToCopy = typeof rawResponse === 'string' ? rawResponse : JSON.stringify(rawResponse, null, 2);
    navigator.clipboard.writeText(textToCopy);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleLoadSampleFromDoc = () => {
    setRawResponse(SAMPLE_DOC_RESPONSE);
    setCondominiosList([SAMPLE_DOC_RESPONSE]);
    setResponseStatus(200);
    setResponseTimeMs(65);
    setErrorMessage(null);
    setFetchMethodUsed('Exemplo Oficial da Documentação Superlógica');
    addLog(`Carregado condomínio de teste da documentação: "${SAMPLE_DOC_RESPONSE.st_nome_cond}" (ID ${SAMPLE_DOC_RESPONSE.id_condominio_cond})`);
  };

  // Filter condominiums by search term
  const filteredCondominios = useMemo(() => {
    if (!searchTerm.trim()) return condominiosList;
    const q = searchTerm.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();

    return condominiosList.filter((c) => {
      const id = String(c.id_condominio_cond || c.ID_CONDOMINIO_COND || '');
      const nome = String(c.st_nome_cond || c.ST_NOME_COND || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const fantasia = String(c.st_fantasia_cond || c.ST_FANTASIA_COND || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const cidade = String(c.st_cidade_cond || c.ST_CIDADE_COND || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const cnpj = String(c.st_cnpj_cond || c.ST_CNPJ_COND || c.st_cpf_cond || '').replace(/\D/g, '');

      return nome.includes(q) || fantasia.includes(q) || id === q || id.includes(q) || cidade.includes(q) || cnpj.includes(q);
    });
  }, [condominiosList, searchTerm]);

  const handleActivateCondominio = (raw: SuperlogicaCondominioRaw) => {
    const id = String(raw.id_condominio_cond || raw.ID_CONDOMINIO_COND || '');
    const nome = String(raw.st_nome_cond || raw.ST_NOME_COND || `Condomínio #${id}`);
    const fantasia = String(raw.st_fantasia_cond || raw.ST_FANTASIA_COND || nome);
    const cidade = raw.st_cidade_cond ? `${raw.st_cidade_cond}${raw.st_estado_cond ? ` - ${raw.st_estado_cond}` : ''}` : undefined;
    const cnpj = raw.st_cnpj_cond || raw.st_cpf_cond;
    const fechamento = raw.dt_diavencimento_cond || (raw.dt_fechamento_cond ? raw.dt_fechamento_cond.slice(0, 2) : '10');

    const item: CondominioItem = {
      id,
      nome,
      fantasia,
      cidade,
      cnpj,
      fechamento,
      ativo: String(raw.fl_ativo_cond) === '1',
      raw,
    };

    onSelectCondominioForApp(item);
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-slate-900 text-white rounded-2xl p-6 border border-slate-800 shadow-xl">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1.5">
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/20 text-emerald-300 border border-emerald-400/30 flex items-center gap-1">
                <ShieldCheck className="w-3 h-3" />
                Backend Supabase Ativo
              </span>
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-mono text-blue-400 bg-blue-500/10 border border-blue-500/20">
                /functions/v1/superlogica-proxy
              </span>
            </div>
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-100">
              Listagem de Condomínios Extraídos da API Superlógica
            </h1>
            <p className="text-xs sm:text-sm text-slate-400 mt-1 max-w-2xl">
              Consulta integrada diretamente ao backend Supabase onde as chaves da Superlógica ficam armazenadas em segurança no servidor.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              id="btn-load-doc-sample"
              onClick={handleLoadSampleFromDoc}
              className="px-3 py-2 bg-amber-600 hover:bg-amber-500 text-white rounded-xl font-semibold text-xs transition-all shadow-md flex items-center gap-1.5 cursor-pointer"
              title="Carregar exemplo oficial da documentação para testes"
            >
              <Sparkles className="w-4 h-4" />
              <span>Carregar Exemplo da Doc</span>
            </button>

            <button
              type="button"
              id="btn-execute-api-test"
              onClick={executeApiRequest}
              disabled={loading}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-xl font-semibold text-xs transition-all shadow-md flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              <span>{loading ? 'Consultando Backend...' : 'Executar Consulta'}</span>
            </button>

            <button
              type="button"
              onClick={onBackToApp}
              className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-xl font-semibold text-xs transition-all flex items-center gap-2 cursor-pointer"
            >
              <span>Voltar ao App</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Backend Configuration Summary Bar */}
        <div className="mt-5 p-3.5 bg-slate-800/80 rounded-xl border border-slate-700 text-xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-2">
            <div className="flex items-center gap-2">
              <Database className="w-4 h-4 text-emerald-400" />
              <span className="font-semibold text-slate-200">Configuração do Backend Supabase:</span>
            </div>
            <span className="text-[11px] text-emerald-400 font-mono">
              Chaves da Superlógica gerenciadas no servidor
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-slate-300 font-mono text-[11px]">
            <div className="bg-slate-900/80 p-2.5 rounded-lg border border-slate-700/60">
              <span className="text-slate-400 block text-[10px] uppercase">Supabase API URL</span>
              <span className="text-blue-300 truncate block mt-0.5">{DEFAULT_SUPABASE_URL}</span>
            </div>
            <div className="bg-slate-900/80 p-2.5 rounded-lg border border-slate-700/60">
              <span className="text-slate-400 block text-[10px] uppercase">Chave Pública (Anon Key)</span>
              <span className="text-emerald-300 truncate block mt-0.5">{DEFAULT_SUPABASE_ANON_KEY.slice(0, 16)}...</span>
            </div>
          </div>
        </div>

        {/* Status Metrics Bar */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-4 pt-4 border-t border-slate-800 text-xs">
          <div className="bg-slate-800/60 p-3 rounded-xl border border-slate-700/50">
            <span className="text-[10px] text-slate-400 uppercase tracking-wider font-semibold block">
              Condomínios Retornados
            </span>
            <span className="text-lg font-bold text-white mt-0.5 block">
              {condominiosList.length} itens
            </span>
          </div>

          <div className="bg-slate-800/60 p-3 rounded-xl border border-slate-700/50">
            <span className="text-[10px] text-slate-400 uppercase tracking-wider font-semibold block">
              Status HTTP
            </span>
            <span
              className={`text-lg font-bold mt-0.5 block ${
                responseStatus === 200 ? 'text-emerald-400' : responseStatus === 401 || responseStatus === 403 ? 'text-amber-400' : responseStatus ? 'text-blue-400' : 'text-slate-400'
              }`}
            >
              {responseStatus ? `HTTP ${responseStatus}` : 'Aguardando'}
            </span>
          </div>

          <div className="bg-slate-800/60 p-3 rounded-xl border border-slate-700/50">
            <span className="text-[10px] text-slate-400 uppercase tracking-wider font-semibold block">
              Tempo de Resposta
            </span>
            <span className="text-lg font-bold text-slate-200 mt-0.5 block font-mono">
              {responseTimeMs !== null ? `${responseTimeMs} ms` : '-'}
            </span>
          </div>

          <div className="bg-slate-800/60 p-3 rounded-xl border border-slate-700/50">
            <span className="text-[10px] text-slate-400 uppercase tracking-wider font-semibold block">
              Origem da Consulta
            </span>
            <span className="text-xs font-semibold text-blue-400 mt-1 block truncate">
              {fetchMethodUsed || 'Edge Function'}
            </span>
          </div>
        </div>
      </div>

      {/* Diagnostics Alert */}
      {errorMessage && (
        <div className="p-4 bg-amber-50 border border-amber-200 rounded-2xl text-amber-900 text-xs shadow-xs space-y-2">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div className="flex-1">
              <p className="font-bold text-amber-800">Status do Backend:</p>
              <p className="mt-1 leading-relaxed text-amber-700">{errorMessage}</p>
            </div>
          </div>

          <div className="mt-2 p-3 bg-white/80 rounded-xl border border-amber-200 text-slate-700 space-y-1.5">
            <p className="font-semibold text-slate-900 flex items-center gap-1.5">
              <Info className="w-4 h-4 text-blue-600" />
              <span>Opções de Teste:</span>
            </p>
            <p className="text-[11px] leading-relaxed">
              Você pode carregar o condomínio de teste da documentação ou alterar os parâmetros da requisição para verificar outros endpoints suportados pela Edge Function (ex: planos de contas).
            </p>
            <div className="pt-1 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleLoadSampleFromDoc}
                className="px-2.5 py-1 bg-amber-600 text-white rounded-lg text-[11px] font-semibold transition-colors cursor-pointer hover:bg-amber-700"
              >
                ✨ Carregar Condomínio da Documentação
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Live Console Logs Drawer */}
      <div className="bg-slate-950 text-slate-200 rounded-2xl border border-slate-800 shadow-md overflow-hidden">
        <div className="p-3.5 bg-slate-900 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Terminal className="w-4 h-4 text-emerald-400" />
            <span className="text-xs font-bold text-slate-100">
              Log de Execução no Console &amp; Rede
            </span>
            <span className="px-2 py-0.5 rounded-full text-[10px] bg-slate-800 text-slate-300 font-mono">
              {consoleLogs.length} eventos
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setConsoleLogs([])}
              className="text-[11px] text-slate-400 hover:text-slate-200 px-2 py-0.5 rounded hover:bg-slate-800"
            >
              Limpar Logs
            </button>
            <button
              type="button"
              onClick={() => setShowLogs(!showLogs)}
              className="text-xs text-blue-400 hover:text-blue-300 flex items-center gap-1"
            >
              <span>{showLogs ? 'Ocultar' : 'Exibir'}</span>
              {showLogs ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>

        {showLogs && (
          <div className="p-3 font-mono text-[11px] max-h-48 overflow-y-auto space-y-1 text-slate-300 bg-slate-950">
            {consoleLogs.length === 0 ? (
              <p className="text-slate-500 italic">// Nenhum log registrado ainda</p>
            ) : (
              consoleLogs.map((log, idx) => (
                <div
                  key={idx}
                  className={`leading-relaxed ${
                    log.includes('❌') || log.includes('ERRO')
                      ? 'text-red-400'
                      : log.includes('✅')
                      ? 'text-emerald-400'
                      : log.includes('⚠️')
                      ? 'text-amber-400'
                      : 'text-slate-300'
                  }`}
                >
                  {log}
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Endpoint & Parameters Configuration Accordion */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="p-4 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Database className="w-4 h-4 text-blue-600" />
            <span className="text-xs font-bold text-slate-800">
              Parâmetros da Requisição ao Backend
            </span>
            <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-blue-100 text-blue-800">
              acao={paramAcao} | id={paramId}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowSnippet(!showSnippet)}
              className="px-2.5 py-1 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-200/60 rounded-lg transition-colors flex items-center gap-1.5"
            >
              <Code className="w-3.5 h-3.5" />
              <span>{showSnippet ? 'Ocultar Código' : 'Ver Snippet Fetch'}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowConfig(!showConfig)}
              className="px-2.5 py-1 text-xs font-semibold text-blue-600 hover:bg-blue-50 rounded-lg transition-colors flex items-center gap-1.5"
            >
              <Sliders className="w-3.5 h-3.5" />
              <span>{showConfig ? 'Fechar Parâmetros' : 'Editar Parâmetros'}</span>
              {showConfig ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>

        {/* Fetch snippet drawer */}
        {showSnippet && (
          <div className="p-4 bg-slate-900 text-slate-200 border-b border-slate-800 font-mono text-[11px] overflow-x-auto">
            <div className="flex items-center justify-between mb-2 text-slate-400">
              <span>Chamada Fetch realizada pelo frontend:</span>
              <button
                type="button"
                onClick={() => {
                  const snippet = `fetch("${fullBackendUrl}", {\n  method: 'GET',\n  headers: {\n    'Content-Type': 'application/json',\n    'apikey': '${DEFAULT_SUPABASE_ANON_KEY}',\n    'Authorization': 'Bearer ${DEFAULT_SUPABASE_ANON_KEY}'\n  }\n})\n.then(r => r.json())\n.then(data => console.log(data));`;
                  navigator.clipboard.writeText(snippet);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                }}
                className="text-xs text-blue-400 hover:text-blue-300 flex items-center gap-1 cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? 'Copiado!' : 'Copiar Snippet'}
              </button>
            </div>
            <pre className="text-emerald-400 whitespace-pre leading-relaxed">
{`fetch("${fullBackendUrl}", {
  method: 'GET',
  headers: {
    'Content-Type': 'application/json',
    'apikey': '${DEFAULT_SUPABASE_ANON_KEY}',
    'Authorization': 'Bearer ${DEFAULT_SUPABASE_ANON_KEY}'
  }
})
.then(r => r.json())
.then(data => console.log(data));`}
            </pre>
          </div>
        )}

        {/* Editable API parameters */}
        {showConfig && (
          <div className="p-4 bg-white border-b border-slate-200 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  acao (Ação do Proxy)
                </label>
                <input
                  type="text"
                  value={paramAcao}
                  onChange={(e) => setParamAcao(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono text-xs focus:ring-2 focus:ring-blue-600 focus:outline-none"
                  placeholder="Ex: condominios ou planos"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  id (-1 para todos)
                </label>
                <input
                  type="text"
                  value={paramId}
                  onChange={(e) => setParamId(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono text-xs focus:ring-2 focus:ring-blue-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  itensPorPagina (max 50)
                </label>
                <input
                  type="text"
                  value={itensPorPagina}
                  onChange={(e) => setItensPorPagina(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono text-xs focus:ring-2 focus:ring-blue-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  somenteCondominiosAtivos
                </label>
                <select
                  value={somenteAtivos}
                  onChange={(e) => setSomenteAtivos(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs focus:ring-2 focus:ring-blue-600 focus:outline-none"
                >
                  <option value="1">1 (Somente Ativos)</option>
                  <option value="0">0 (Todos)</option>
                </select>
              </div>
            </div>

            <div className="mt-3 flex justify-end">
              <button
                type="button"
                onClick={executeApiRequest}
                className="px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-semibold text-xs transition-colors cursor-pointer"
              >
                Aplicar e Consultar
              </button>
            </div>

            <div className="mt-4 pt-4 border-t border-slate-200">
              <h3 className="font-bold text-slate-800 mb-2 flex items-center gap-1.5">
                <KeyRound className="w-4 h-4 text-blue-600" />
                Configurar Chaves Personalizadas da API Superlógica (Evita Erros de Permissão)
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">app_token do Superlógica</label>
                  <input
                    type="text"
                    value={appToken}
                    onChange={(e) => setAppToken(e.target.value)}
                    placeholder="Ex: AWUFqSZuXSBc"
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono text-xs focus:ring-2 focus:ring-blue-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">access_token do Superlógica</label>
                  <input
                    type="text"
                    value={accessTokenInput}
                    onChange={(e) => setAccessTokenInput(e.target.value)}
                    placeholder="Ex: rZXk9Vz9wcMN"
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono text-xs focus:ring-2 focus:ring-blue-600 focus:outline-none"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={handleSaveTokens}
                  className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-semibold text-xs transition-colors cursor-pointer"
                >
                  Salvar Chaves Superlógica
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Current Backend URL preview */}
        <div className="p-3 bg-slate-100/70 border-b border-slate-200 text-slate-600 text-xs font-mono break-all flex items-center gap-2">
          <span className="font-bold text-slate-700 shrink-0">Backend URL:</span>
          <span className="text-slate-800">{fullBackendUrl}</span>
        </div>
      </div>

      {/* Condominiums List Section */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        {/* Table Header & Search Filter */}
        <div className="p-4 border-b border-slate-200 bg-slate-50/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Building2 className="w-4 h-4 text-blue-600" />
            <h2 className="text-sm font-bold text-slate-900">
              Nomes dos Condomínios Extraídos ({filteredCondominios.length} de {condominiosList.length})
            </h2>
          </div>

          <div className="relative w-full sm:w-80">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Filtrar por nome, ID, cidade, CNPJ..."
              className="w-full pl-9 pr-4 py-2 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-600 focus:outline-none"
            />
          </div>
        </div>

        {/* List Content */}
        {loading ? (
          <div className="p-12 text-center text-slate-500">
            <RefreshCw className="w-8 h-8 text-blue-600 animate-spin mx-auto mb-3" />
            <p className="text-sm font-semibold text-slate-700">Carregando dados via Supabase Backend...</p>
            <p className="text-xs text-slate-400 mt-1">Acessando Edge Function superlogica-proxy.</p>
          </div>
        ) : condominiosList.length === 0 ? (
          <div className="p-12 text-center text-slate-500 space-y-3">
            <Building2 className="w-10 h-10 text-slate-300 mx-auto" />
            <div>
              <p className="text-sm font-semibold text-slate-700">Nenhum condomínio retornado no momento.</p>
              <p className="text-xs text-slate-400 mt-1 max-w-md mx-auto">
                Você pode carregar o condomínio de teste da documentação ou re-executar a requisição com outros parâmetros.
              </p>
            </div>
            <div className="flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={handleLoadSampleFromDoc}
                className="px-4 py-2 bg-amber-600 text-white rounded-xl text-xs font-semibold hover:bg-amber-700 transition-colors inline-flex items-center gap-1.5 cursor-pointer shadow-xs"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Carregar Exemplo da Documentação
              </button>
              <button
                type="button"
                onClick={executeApiRequest}
                className="px-4 py-2 bg-blue-600 text-white rounded-xl text-xs font-semibold hover:bg-blue-700 transition-colors inline-flex items-center gap-2 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Consultar Novamente
              </button>
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-100/70 border-b border-slate-200 text-slate-600 font-semibold uppercase tracking-wider text-[10px]">
                  <th className="py-3 px-4">ID</th>
                  <th className="py-3 px-4">Nome do Condomínio / Razão Social</th>
                  <th className="py-3 px-4">Nome Fantasia</th>
                  <th className="py-3 px-4">Localização / Cidade</th>
                  <th className="py-3 px-4">Documento (CNPJ / CPF)</th>
                  <th className="py-3 px-4">Fechamento / Venc.</th>
                  <th className="py-3 px-4 text-center">Status</th>
                  <th className="py-3 px-4 text-right">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredCondominios.map((item, index) => {
                  const id = String(item.id_condominio_cond || item.ID_CONDOMINIO_COND || index + 1);
                  const nome = item.st_nome_cond || item.ST_NOME_COND || `Condomínio #${id}`;
                  const fantasia = item.st_fantasia_cond || item.ST_FANTASIA_COND || '-';
                  const doc = item.st_cnpj_cond || item.st_cpf_cond || item.ST_CNPJ_COND || item.ST_CPF_COND || '-';
                  const cidade = item.st_cidade_cond ? `${item.st_cidade_cond}${item.st_estado_cond ? ` (${item.st_estado_cond})` : ''}` : '-';
                  const fechamento = item.dt_fechamento_cond || item.dt_diavencimento_cond ? `Dia ${item.dt_diavencimento_cond || item.dt_fechamento_cond}` : '-';
                  const isAtivo = String(item.fl_ativo_cond) === '1';

                  return (
                    <tr
                      key={`${id}-${index}`}
                      className="hover:bg-blue-50/50 transition-colors group"
                    >
                      <td className="py-3 px-4 font-mono font-bold text-blue-700">
                        #{id}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                          <Building2 className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-600 transition-colors shrink-0" />
                          <span>{nome}</span>
                        </div>
                        {item.st_endereco_cond && (
                          <p className="text-[11px] text-slate-400 mt-0.5 truncate max-w-xs">
                            {item.st_endereco_cond} {item.st_numeroendereco_cond ? `, nº ${item.st_numeroendereco_cond}` : ''} {item.st_bairro_cond ? `- ${item.st_bairro_cond}` : ''}
                          </p>
                        )}
                      </td>
                      <td className="py-3 px-4 text-slate-700 font-medium">
                        {fantasia}
                      </td>
                      <td className="py-3 px-4 text-slate-600">
                        {cidade}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-600">
                        {doc}
                      </td>
                      <td className="py-3 px-4 text-slate-600 font-mono">
                        {fechamento}
                      </td>
                      <td className="py-3 px-4 text-center">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-semibold ${
                            isAtivo
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {isAtivo ? 'Ativo' : 'Inativo'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => handleActivateCondominio(item)}
                          className="px-2.5 py-1.5 bg-blue-50 text-blue-700 hover:bg-blue-600 hover:text-white rounded-lg text-xs font-semibold transition-all inline-flex items-center gap-1 cursor-pointer border border-blue-200/80"
                        >
                          <span>Usar no App</span>
                          <ArrowRight className="w-3 h-3" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Raw JSON Payload Viewer */}
      <div className="bg-slate-900 text-slate-200 rounded-2xl border border-slate-800 shadow-lg overflow-hidden">
        <div className="p-4 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FileText className="w-4 h-4 text-blue-400" />
            <span className="text-xs font-bold text-slate-100">
              Resposta Bruta do Backend Supabase (Raw JSON)
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCopyJson}
              disabled={!rawResponse}
              className="px-2.5 py-1 text-xs bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg transition-colors flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Copiado!' : 'Copiar Resposta'}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowRawJson(!showRawJson)}
              className="px-2.5 py-1 text-xs bg-blue-600/20 text-blue-300 hover:bg-blue-600/30 rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
            >
              <span>{showRawJson ? 'Recolher' : 'Expandir'}</span>
              {showRawJson ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>

        {showRawJson && (
          <div className="p-4 font-mono text-[11px] max-h-96 overflow-y-auto bg-slate-950 text-emerald-300">
            <pre className="whitespace-pre-wrap break-all">
              {rawResponse
                ? typeof rawResponse === 'string'
                  ? rawResponse
                  : JSON.stringify(rawResponse, null, 2)
                : '// Nenhuma resposta carregada'}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
};
