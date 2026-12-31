import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  Search,
  MapPin,
  Building2,
  RefreshCw,
  X,
  Copy,
  Check,
  ArrowUpRight,
  AlertCircle,
  Loader2,
} from 'lucide-react';
import { CondominioItem } from '../types';
import { fetchCondominios } from '../lib/superlogica';
import {
  normalizeSearchText,
  extractCondominioCode3,
  sortCondominiosByClientCode,
} from '../lib/stringUtils';

interface LocalizarCondominioViewProps {
  sessionToken: string;
  initialCondominios?: CondominioItem[];
  selectedCondominioId?: string;
  onSelectCondominio: (condominioId: string) => void;
}

type SearchField = 'cnpj' | 'endereco' | 'bairro' | 'cep' | 'cidade' | 'nome';

const SEARCH_FIELD_OPTIONS: Array<{
  value: SearchField;
  label: string;
  placeholder: string;
  hint: string;
}> = [
  {
    value: 'cnpj',
    label: 'CNPJ',
    placeholder: 'Digite parte do CNPJ (ex: 00.130 ou 00130456)...',
    hint: 'Busca restrita ao CNPJ (com ou sem pontuação).',
  },
  {
    value: 'endereco',
    label: 'Endereço',
    placeholder: 'Digite parte do endereço (ex: SQN 308, Rua 12, Bloco A)...',
    hint: 'Busca restrita ao logradouro, número e complemento.',
  },
  {
    value: 'bairro',
    label: 'Bairro',
    placeholder: 'Digite parte do bairro (ex: Asa Norte, Águas Claras)...',
    hint: 'Busca restrita ao campo bairro.',
  },
  {
    value: 'cep',
    label: 'CEP',
    placeholder: 'Digite parte do CEP (ex: 70750 ou 70750-510)...',
    hint: 'Busca restrita ao CEP (com ou sem hífen).',
  },
  {
    value: 'cidade',
    label: 'Cidade / UF',
    placeholder: 'Digite a cidade ou UF (ex: Brasília, DF)...',
    hint: 'Busca restrita à cidade e UF.',
  },
  {
    value: 'nome',
    label: 'Nome / Código',
    placeholder: 'Digite parte do nome, fantasia ou código...',
    hint: 'Busca restrita ao nome, nome fantasia e código do condomínio.',
  },
];

function formatCnpjDisplay(raw?: string): string {
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 14) {
    return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12)}`;
  }
  if (digits.length === 11) {
    return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`;
  }
  return raw.trim();
}

function formatCepDisplay(raw?: string): string {
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 8) {
    return `${digits.slice(0, 5)}-${digits.slice(5)}`;
  }
  return raw.trim();
}

function buildPrimaryAddressLine(c: CondominioItem): string {
  const parts: string[] = [];
  if (c.endereco) {
    parts.push(c.numero ? `${c.endereco}, ${c.numero}` : c.endereco);
  } else if (c.numero) {
    parts.push(c.numero);
  }
  if (c.complemento) {
    parts.push(c.complemento);
  }
  return parts.join(' - ');
}

function buildSecondaryAddressLine(c: CondominioItem): string {
  const parts: string[] = [];
  if (c.bairro) parts.push(c.bairro);
  const cityUf = [c.cidade, c.estado].filter(Boolean).join('/');
  if (cityUf) parts.push(cityUf);
  if (c.cep) parts.push(`CEP ${formatCepDisplay(c.cep)}`);
  return parts.join(' • ');
}

export const LocalizarCondominioView: React.FC<LocalizarCondominioViewProps> = ({
  sessionToken,
  initialCondominios = [],
  selectedCondominioId,
  onSelectCondominio,
}) => {
  const [condominios, setCondominios] = useState<CondominioItem[]>(() =>
    sortCondominiosByClientCode(initialCondominios)
  );
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [searchField, setSearchField] = useState<SearchField>('cnpj');
  const [query, setQuery] = useState<string>('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const activeFieldOption = useMemo(
    () => SEARCH_FIELD_OPTIONS.find((opt) => opt.value === searchField) || SEARCH_FIELD_OPTIONS[0],
    [searchField]
  );

  const loadFullCondominios = useCallback(
    async (forceRefresh = false) => {
      if (!sessionToken) return;
      setLoading(true);
      setError(null);
      try {
        const result = await fetchCondominios(sessionToken, {
          forceRefresh,
          includeFullDetails: true,
        });
        if (result.condominios.length > 0) {
          setCondominios(sortCondominiosByClientCode(result.condominios));
        } else if (result.error) {
          setError(result.error);
        }
      } catch (err: any) {
        setError(err?.message || 'Não foi possível carregar os dados completos dos condomínios.');
      } finally {
        setLoading(false);
      }
    },
    [sessionToken]
  );

  useEffect(() => {
    loadFullCondominios(false);
  }, [loadFullCondominios]);

  useEffect(() => {
    const timer = setTimeout(() => {
      inputRef.current?.focus();
    }, 60);
    return () => clearTimeout(timer);
  }, []);

  const handleCopy = (key: string, text: string) => {
    if (!text) return;
    navigator.clipboard?.writeText(text).then(() => {
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current));
      }, 1500);
    });
  };

  const trimmedQuery = query.trim();

  const results = useMemo(() => {
    if (!trimmedQuery) return [];

    const qNorm = normalizeSearchText(trimmedQuery);
    const qDigits = trimmedQuery.replace(/\D/g, '');
    const tokens = trimmedQuery
      .split(/\s+/)
      .map((t) => normalizeSearchText(t))
      .filter(Boolean);

    return condominios.filter((c) => {
      if (searchField === 'cnpj') {
        const cnpjDigits = (c.cnpj || '').replace(/\D/g, '');
        if (!cnpjDigits) return false;
        if (qDigits.length > 0) {
          return cnpjDigits.includes(qDigits);
        }
        return normalizeSearchText(formatCnpjDisplay(c.cnpj)).includes(qNorm);
      }

      if (searchField === 'cep') {
        const cepDigits = (c.cep || '').replace(/\D/g, '');
        if (!cepDigits) return false;
        if (qDigits.length > 0) {
          return cepDigits.includes(qDigits);
        }
        return normalizeSearchText(formatCepDisplay(c.cep)).includes(qNorm);
      }

      if (searchField === 'endereco') {
        const target = normalizeSearchText(
          [c.endereco, c.numero, c.complemento].filter(Boolean).join(' ')
        );
        if (!target) return false;
        return tokens.every((t) => target.includes(t));
      }

      if (searchField === 'bairro') {
        const target = normalizeSearchText(c.bairro);
        if (!target) return false;
        return tokens.every((t) => target.includes(t));
      }

      if (searchField === 'cidade') {
        const target = normalizeSearchText([c.cidade, c.estado].filter(Boolean).join(' '));
        if (!target) return false;
        return tokens.every((t) => target.includes(t));
      }

      // nome / código
      const target = normalizeSearchText(
        [extractCondominioCode3(c), c.id, c.nome, c.fantasia].filter(Boolean).join(' ')
      );
      if (!target) return false;
      return tokens.every((t) => target.includes(t));
    });
  }, [condominios, searchField, trimmedQuery]);

  return (
    <div className="space-y-5">
      {/* Cabeçalho */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight">Localizar Condomínio</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Selecione o campo de busca e informe parte do dado para localizar o condomínio.
          </p>
        </div>

        <button
          type="button"
          onClick={() => loadFullCondominios(true)}
          disabled={loading}
          className="inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 hover:border-slate-300 transition-colors cursor-pointer disabled:opacity-50 self-start sm:self-auto"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Atualizar lista</span>
        </button>
      </div>

      {/* Seletor de campo + Campo de pesquisa */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs p-4 sm:p-5">
        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="sm:w-48 shrink-0">
            <label htmlFor="localizar-campo-busca" className="sr-only">
              Buscar por
            </label>
            <select
              id="localizar-campo-busca"
              value={searchField}
              onChange={(e) => {
                setSearchField(e.target.value as SearchField);
                inputRef.current?.focus();
              }}
              className="w-full px-3 py-2.5 text-sm font-medium rounded-lg border border-slate-200 bg-slate-50/70 text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-colors cursor-pointer"
            >
              {SEARCH_FIELD_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={activeFieldOption.placeholder}
              className="w-full pl-10 pr-10 py-2.5 text-sm rounded-lg border border-slate-200 bg-slate-50/50 text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-colors"
            />
            {query && (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  inputRef.current?.focus();
                }}
                aria-label="Limpar busca"
                className="absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <span>{activeFieldOption.hint}</span>
          {!loading && (
            <span className="font-medium text-slate-600 tabular-nums">
              {trimmedQuery
                ? `${results.length} ${results.length === 1 ? 'opção encontrada' : 'opções encontradas'}`
                : `${condominios.length} ${condominios.length === 1 ? 'condomínio carregado' : 'condomínios carregados'}`}
            </span>
          )}
        </div>
      </div>

      {/* Erro */}
      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 flex items-start gap-3 text-sm text-rose-800">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <div className="flex-1">
            <p className="font-medium">Erro ao consultar os dados dos condomínios</p>
            <p className="text-xs text-rose-700 mt-0.5">{error}</p>
          </div>
        </div>
      )}

      {/* Resultados */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        {loading && condominios.length === 0 ? (
          <div className="py-16 px-6 flex flex-col items-center justify-center text-center gap-2.5">
            <Loader2 className="w-6 h-6 text-blue-600 animate-spin" />
            <p className="text-sm font-medium text-slate-700">
              Carregando CNPJ e endereços dos condomínios...
            </p>
          </div>
        ) : !trimmedQuery ? (
          <div className="py-14 px-6 flex flex-col items-center justify-center text-center">
            <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-500 flex items-center justify-center mb-3">
              <MapPin className="w-5 h-5" />
            </div>
            <p className="text-sm font-semibold text-slate-800">
              Informe o termo para buscar por {activeFieldOption.label}
            </p>
            <p className="text-xs text-slate-500 mt-1 max-w-md">
              A busca será aplicada somente no campo selecionado, listando os condomínios correspondentes abaixo.
            </p>
            {loading && (
              <span className="mt-3 inline-flex items-center gap-1.5 text-xs text-slate-500">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                Atualizando endereços completos...
              </span>
            )}
          </div>
        ) : results.length === 0 ? (
          <div className="py-14 px-6 flex flex-col items-center justify-center text-center">
            <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-400 flex items-center justify-center mb-3">
              <Building2 className="w-5 h-5" />
            </div>
            <p className="text-sm font-semibold text-slate-800">
              Nenhum condomínio encontrado
            </p>
            <p className="text-xs text-slate-500 mt-1">
              Nenhum cadastro corresponde a &ldquo;{trimmedQuery}&rdquo; no campo{' '}
              <span className="font-medium text-slate-700">{activeFieldOption.label}</span>.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="py-3 px-4">Condomínio</th>
                  <th className="py-3 px-4 whitespace-nowrap">CNPJ</th>
                  <th className="py-3 px-4">Endereço</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {results.map((cond) => {
                  const code3 = extractCondominioCode3(cond);
                  const cnpjFormatted = formatCnpjDisplay(cond.cnpj);
                  const primaryAddr = buildPrimaryAddressLine(cond);
                  const secondaryAddr = buildSecondaryAddressLine(cond);
                  const fullAddressCopy =
                    cond.enderecoCompleto ||
                    [primaryAddr, secondaryAddr].filter(Boolean).join(' - ');
                  const isActive = String(cond.id) === String(selectedCondominioId);

                  return (
                    <tr
                      key={cond.id}
                      className="hover:bg-slate-50/80 transition-colors align-top"
                    >
                      <td className="py-3.5 px-4 min-w-[240px]">
                        <div className="flex items-start gap-2.5">
                          <span className="mt-0.5 inline-flex items-center justify-center px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-mono text-[11px] font-semibold tabular-nums shrink-0">
                            {code3 || cond.id}
                          </span>
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-900 leading-snug">
                              {cond.nome}
                            </div>
                            {cond.fantasia &&
                              normalizeSearchText(cond.fantasia) !==
                                normalizeSearchText(cond.nome) && (
                                <div className="text-xs text-slate-500 mt-0.5">
                                  {cond.fantasia}
                                </div>
                              )}
                          </div>
                        </div>
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap">
                        {cnpjFormatted ? (
                          <div className="inline-flex items-center gap-1.5">
                            <span className="font-mono text-xs text-slate-800 tabular-nums">
                              {cnpjFormatted}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleCopy(`cnpj-${cond.id}`, cnpjFormatted)}
                              title="Copiar CNPJ"
                              className="p-1 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                            >
                              {copiedKey === `cnpj-${cond.id}` ? (
                                <Check className="w-3.5 h-3.5 text-emerald-600" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">Não informado</span>
                        )}
                      </td>

                      <td className="py-3.5 px-4 min-w-[280px]">
                        {primaryAddr || secondaryAddr ? (
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              {primaryAddr && (
                                <div className="text-xs font-medium text-slate-800 leading-snug">
                                  {primaryAddr}
                                </div>
                              )}
                              {secondaryAddr && (
                                <div className="text-xs text-slate-500 mt-0.5">
                                  {secondaryAddr}
                                </div>
                              )}
                            </div>
                            {fullAddressCopy && (
                              <button
                                type="button"
                                onClick={() => handleCopy(`addr-${cond.id}`, fullAddressCopy)}
                                title="Copiar endereço"
                                className="p-1 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer shrink-0"
                              >
                                {copiedKey === `addr-${cond.id}` ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                              </button>
                            )}
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">Não informado</span>
                        )}
                      </td>

                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onSelectCondominio(cond.id)}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                            isActive
                              ? 'bg-blue-50 text-blue-700 border border-blue-200 hover:bg-blue-100'
                              : 'bg-slate-900 text-white hover:bg-slate-800'
                          }`}
                        >
                          <span>{isActive ? 'Selecionado' : 'Abrir'}</span>
                          <ArrowUpRight className="w-3.5 h-3.5" />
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
    </div>
  );
};
