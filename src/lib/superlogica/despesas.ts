/**
 * Fachada unificada do domínio de despesas Superlógica.
 * Mantém compatibilidade total com todos os importadores enquanto delega
 * cada responsabilidade para módulos coesos e independentes.
 */

export * from "./despesasHelpers";
export * from "./despesasReads";
export * from "./despesasMutations";
export * from "./despesasLiquidacao";
export * from "./despesasSubmit";
