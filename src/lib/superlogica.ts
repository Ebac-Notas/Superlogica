/**
 * Fachada retrocompatível da camada de integração Superlógica Condor.
 * Os domínios foram modularizados em `src/lib/superlogica/*` preservando 100% dos contratos públicos.
 */

export {
  SUPERLOGICA_CACHE_TTL_MS,
  SUPERLOGICA_CACHE_MAX_ENTRIES,
  SUPERLOGICA_SESSION_STORAGE_MAX_BYTES,
  SuperlogicaLruCache,
  superlogicaCache,
  getCachedParcelaLabel,
  clearSuperlogicaCache,
  type SuperlogicaCacheEntry,
  type SuperlogicaLruCacheOptions,
  type ResolvedParcelaLabel,
} from './superlogica/core';

export {
  getCustomCondominios,
  saveCustomCondominio,
  parseCondominiosResponse,
  fetchCondominios,
  resolveCondominioClosingDateIso,
  type FetchCondominiosOptions,
} from './superlogica/condominios';

export {
  fetchPlanos,
  containsWords,
  parseContasBancariasResponse,
  fetchContasBancarias,
  cleanAccountName,
  fetchContasAnaliticas,
} from './superlogica/contas';

export {
  getLocalDespesas,
  saveLocalDespesa,
  removeLocalDespesa,
  isValidAnalyticalAccountCode,
  pickValidAnalyticalAccountCode,
  submitDespesa,
  formatDataSuperlogica,
  normalizeSuperlogicaDateToIso,
  formatToSuperlogicaApiDate,
  unidadeConsumoToFlag,
  normalizeUnidadeConsumo,
  formatParcelaLabel,
  fetchDespesaDetalhe,
  resolveMissingParcelasForExpenses,
  fetchRetencoesVinculadas,
  updateDespesaGrupoSaldo,
  fetchDespesas,
  fetchAllDespesasCondominio,
  updateDespesa,
  deleteDespesa,
  estornarDespesa,
  liquidarDespesa,
  fetchDespesasPendentesLiquidacaoDiaria,
  type ApropriacaoInputItem,
  type RetencaoInputItem,
  type DespesaParcelaInput,
  type SubmitDespesaInput,
  type FetchDespesasOptions,
} from './superlogica/despesas';

export {
  formatSuperlogicaDateParam,
  fetchDespesasRecorrentesNaoLancadas,
  updateDespesaRecorrenciaTipo,
  fetchRecorrenciasParaControle,
  syncRecorrenciaCompletaNaSuperlogica,
  type FetchDespesasRecorrentesOptions,
  type FetchRecorrenciasControleOptions,
} from './superlogica/recorrencias';

export {
  fetchRelatorio015AReceitasDespesas,
  fetchRelatorio015ACompletoPorSaldos,
  fetchRelatorio004BArrecadacao,
  type FetchRelatorio015AOptions,
  type FetchRelatorio004BOptions,
  type FetchRelatorio015APorSaldosOptions,
} from './superlogica/relatorio015A';

export {
  fetchDemonstrativoAcumuladoMensal,
  filterDemonstrativoAcumuladoPorSaldos,
  type FetchDemonstrativoAcumuladoOptions,
} from './superlogica/relatorioDemonstrativo';

export {
  fetchRelatorioTaxaExtraOtimizado,
  type FetchTaxaExtraOtimizadoOptions,
} from './superlogica/relatorioTaxaExtra';

export {
  fetchRelatorioFundoReservaInvestigacao,
  fetchRelatorioFundoReservaOficial,
  type FetchFundoReservaInvestigacaoOptions,
  type FetchRelatorioFundoReservaOficialOptions,
} from './superlogica/relatorioFundoReserva';

export {
  fetchSaldosAtuaisCondominio,
  type FetchSaldosAtuaisOptions,
} from './superlogica/relatorioSaldosAtuais';

export {
  isTempLocalFavorecidoId,
  removeLocalFavorecido,
  getLocalFavorecidos,
  saveLocalFavorecido,
  parseFavorecidosResponse,
  subscribeFavorecidosCatalog,
  getCachedFavorecidosCatalog,
  upsertGlobalFavorecidosCatalog,
  fetchAllFavorecidosCatalog,
  fetchFavorecidos,
  cadastrarFavorecido,
  resolveOrCreateFavorecidoId,
  editarFavorecido,
  type FetchFavorecidosOptions,
} from './superlogica/favorecidos';

export {
  parseImpostosResponse,
  fetchImpostos,
} from './superlogica/impostos';

export {
  updateParcelaIndividual,
  deleteParcelaIndividual,
  unificarParcelasEmAberto,
  adicionarParcelaDespesa,
  editarParcelaComRecalculo,
  recalcularParcelasEmAberto,
  type ParcelaMutationResult,
} from './superlogica/parcelas';
