# Plano Revisado — Integração Autônoma Superlógica × Gestão Fiscal

## 1. Diretrizes Principais (Revisadas)

- **Operação 100% silenciosa e autônoma no Superlógica Despesas:** Nenhum login adicional, nenhum banner, toast ou aviso fiscal será exibido aos usuários do Superlógica Despesas. Todas as ações de criação, edição e exclusão no Superlógica continuam funcionando normalmente sem bloqueios.
- **Comunicação autônoma e segura (sem login/senha extra):** A integração ocorre via **Supabase Edge Function server-side** (`fiscal-sync`), usando apenas credenciais seguras nos *Secrets* do Supabase (nunca expostas no navegador).
- **Resiliência com fila de fallback:** Em caso de indisponibilidade momentânea da rede/servidor, o evento é enfileirado localmente em ordem cronológica (FIFO) e reenviado automaticamente em segundo plano assim que a conexão restabelecer.
- **Centralização de alertas no Gestão Fiscal:** Qualquer bloqueio por nota já conferida, duplicidade, CNPJ do próprio condomínio ou inconsistência **não gera aviso no Superlógica** — gera automaticamente um registro na nova seção **Pendências e Verificações** dentro do **Sistema de Gestão Fiscal** para análise posterior.

---

## 2. Arquitetura Autônoma e Silenciosa

```
┌────────────────────────────────────────────────────────────────────────────┐
│                    SUPERLÓGICA DESPESAS (Frontend)                         │
│                                                                            │
│  • Zero telas de login extra / Zero avisos ou bloqueios fiscais            │
│  • Único campo condicional: "Código de Serviço" (obrigatório SOMENTE se    │
│    houver retenção E UF do emitente !== "DF")                              │
│                                                                            │
│  [Criar] / [Editar] / [Excluir] / [Excluir Imposto Filho]                  │
│          │                                                                 │
│          ├──► 1. Executa operação normal na API Superlógica (inalterada)   │
│          └──► 2. Dispara evento silencioso em segundo plano                │
│                     │                                                      │
│                     ├── Online ──► Edge Function `fiscal-sync` (JWT atual) │
│                     └── Offline / Erro 5xx ──► Fila Local FIFO (Retry)     │
└─────────────────────────────────────────┬──────────────────────────────────┘
                                          │ HTTPS (Server-to-Server com Secret)
                                          ▼
┌────────────────────────────────────────────────────────────────────────────┐
│           EDGE FUNCTION `fiscal-sync` (Supabase do Superlógica)            │
│                                                                            │
│  • Valida JWT do usuário já autenticado no Superlógica                     │
│  • Conecta no Supabase do Gestão Fiscal com `GESTAO_FISCAL_SERVICE_ROLE_KEY│
│    (armazenada exclusivamente em Supabase Secrets — nunca no frontend)     │
│  • Aplica regras fiscais, trava de conferência e grava auditoria/pendência │
└─────────────────────────────────────────┬──────────────────────────────────┘
                                          │
                                          ▼
┌────────────────────────────────────────────────────────────────────────────┐
│                  SUPABASE DO GESTÃO FISCAL (Planilha)                      │
│                                                                            │
│  • `condominios`          (lookup código 3 dígitos e validação CNPJ)       │
│  • `empresas`             (lookup UF e auto-cadastro via BrasilAPI)        │
│  • `notas_fiscais`        (INSERT / UPDATE / DELETE se não conferida)      │
│  • `logs_auditoria`       (CREATE_INVOICE / UPDATE_NOTA / DELETE_NOTA)     │
│  • `pendencias_integracao` (NOVA TABELA — alimenta Pendências e Verif.)    │
└────────────────────────────────────────────────────────────────────────────┘
```

### Configuração de Segurança (Secrets Server-Side)
No painel do Supabase do Superlógica (`Edge Functions > Secrets`), serão configuradas apenas duas variáveis de ambiente server-side:
- `GESTAO_FISCAL_SUPABASE_URL` = `https://iryhhkggymluqldjfghq.supabase.co`
- `GESTAO_FISCAL_SERVICE_ROLE_KEY` = chave `service_role` do projeto Gestão Fiscal

O código completo da Edge Function `fiscal-sync` será mantido versionado em `docs/` seguindo o mesmo padrão já adotado em `docs/Upload Edge Functions.txt`, pronto para deploy via Dashboard ou CLI.

---

## 3. Fila de Fallback (Indisponibilidade Momentânea)

- **Armazenamento:** Fila persistente em `localStorage` (`sl_fiscal_sync_queue_v1`), gravando `{ id, createdAt, eventType, payload, retryCount, lastError }`.
- **Ordem garantida (FIFO):** Eventos são processados estritamente na ordem de criação (evitando que uma edição/exclusão seja processada antes da criação da mesma NF).
- **Gatilhos automáticos de reenvio (silenciosos):**
  1. Ao iniciar/carregar o sistema;
  2. Quando o navegador recuperar conectividade (evento `online`);
  3. Timer periódico com *backoff* exponencial (30s → 2min → 5min → 15min) enquanto houver itens pendentes na fila.
- **Deduplicação segura:** Cada evento carrega um `event_id` único; em caso de retentativa após timeout de rede, evita criação duplicada.

---

## 4. Identificação Automática da UF e Campo "Código de Serviço"

### Como a UF do emitente será identificada (cascata em 3 níveis + cache em memória)
Assim que um fornecedor (CNPJ) é selecionado em uma despesa que possua retenção (`> 0`), o sistema identifica a UF nesta ordem de prioridade:
1. **Nível 1 — Cadastro do Favorecido no Superlógica (0 ms):** Lê diretamente o estado/UF do objeto `FavorecidoItem.raw` caso a API do Superlógica já retorne (`st_estado_con` / `st_uf_con` / `uf`).
2. **Nível 2 — Base `empresas` do Gestão Fiscal (via Edge Function `lookup_uf`):** Consulta silenciosa pelo CNPJ (14 dígitos) na tabela `empresas` do Gestão Fiscal. Se já existir `uf` cadastrada, retorna imediatamente sem depender de API externa.
3. **Nível 3 — APIs Públicas da Receita Federal (fallback em cadeia):** Reaproveita o mecanismo resiliente já existente no projeto (`BrasilAPI` → `MinhaReceita` → `CNPJ.ws`), extraindo `uf` / `estabelecimento.estado.sigla` e armazenando em cache na sessão para não repetir consultas do mesmo CNPJ.

### Comportamento do Campo na Interface (`ExpenseForm` e `EditExpenseModal`)
- O campo **Código de Serviço** fica **totalmente oculto** em despesas sem retenção ou de fornecedores do `"DF"`.
- Ele **só é exibido** (e passa a ser **obrigatório** antes de salvar) quando:
  1. Houver ao menos uma retenção com valor `> 0`; **E**
  2. A UF identificada do fornecedor for confirmadamente diferente de `"DF"` (`uf && uf !== 'DF'`).
- Se a UF não puder ser obtida no momento (todas as fontes indisponíveis/offline), o usuário **não é travado** no Superlógica — o envio segue normalmente e, caso a Edge Function confirme `UF !== "DF"` sem código de serviço, grava a nota com `status_servico = "Pendente"` e cria uma pendência em `pendencias_integracao` solicitando o código no Gestão Fiscal.

---

## 5. Mapeamento de Dados e Regras de Negócio

Sincronização disparada apenas para despesas com **ao menos uma retenção > 0** (ou que possuíam retenção antes da edição/exclusão).

| Superlógica Despesas | Gestão Fiscal (`notas_fiscais`) | Regra Aplicada |
|---|---|---|
| Condomínio | `condominio_codigo` | Extrai código de 3 dígitos (ex.: `"003"`) ou busca por CNPJ em `condominios`. |
| Emitente com CNPJ = CNPJ do Condomínio | `pendencias_integracao` | **Não trava o Superlógica.** Envia os dados completos como pendência `EMITENTE_PROPRIO_CONDOMINIO` com a descrição: *"Nota lançada com o CNPJ do próprio condomínio — o emitente precisa ser identificado corretamente."* |
| Fornecedor (CNPJ 14 dígitos) | `empresa_cnpj` + tabela `empresas` | Normaliza 14 dígitos (`padStart(14, "0")`). Se não existir em `empresas`, cadastra automaticamente (`cnpj`, `razao_social` Title Case, `uf`) e grava log `ADD_EMPRESA`. |
| Nº Documento / NF | `numero_nota` | Remove zeros à esquerda (`replace(/^0+/, "") \|\| "0"`). |
| Data da Despesa (Emissão) | `dia_emissao`, `data_consolidada`, `referencia` | Dia (`1..31`), `DD/MM/AAAA` e `YYYY-MM` (fallback: vencimento). |
| Valor Bruto da NF | `valor_bruto` | Criação: soma das apropriações. Edição: `valorTotalNf` (ou valor original + retidas). |
| ISS (`id: 2`) / INSS (`id: 1`) / IRRF (`id: 5`) | `iss`, `inss`, `ir` | Mapeamento direto dos valores retidos (valida teto de ISS ≤ 10%; se exceder, registra pendência). |
| PCC (`id: 3`) | `is_pcc`, `pis_digitado`, `val_pis`, `val_cofins`, `val_csll` | `is_pcc = valor > 0`. Desdobra proporcionalmente (`0,65%` / `3,00%` / `1,00%`) com ajuste de arredondamento na parcela CSLL para soma exata. |
| UF `!== "DF"` | `outro_municipio`, `cod_servico`, `status_servico` | `outro_municipio = true`, `cod_servico` informado no formulário, `status_servico = "Pendente"`. |
| Usuário logado no Superlógica | `criado_por` / `operador` | Nome ou e-mail do operador autenticado no Superlógica (ex.: `Vinicius (Superlógica)`). |

---

## 6. Matriz de Edição, Exclusão e Proteção de Notas Conferidas

Uma nota na planilha é considerada **conferida** se `conferida === true || conferida_iss === true || conferida_federais === true`.
Em **todos** os cenários abaixo, **nenhum alerta é exibido no Superlógica Despesas**.

| Ação no Superlógica | Estado na Planilha (`notas_fiscais`) | Ação na Planilha (`notas_fiscais`) | Registro em `pendencias_integracao` (Gestão Fiscal) |
|---|---|---|---|
| **Criar despesa com retenção** | Não existe | Insere nota + log `CREATE_INVOICE`. | Nenhum (sucesso limpo). |
| **Criar despesa com retenção** | Já existe `(cnpj, numero_nota)` (erro `23505`) | Preserva a nota existente (sem duplicar). | Cria pendência `DUPLICIDADE_NF` com os dados lançados no Superlógica para conferência. |
| **Criar/Editar com CNPJ do próprio condomínio** | Qualquer | Não insere/sobrescreve nota inválida. | Cria pendência `EMITENTE_PROPRIO_CONDOMINIO` informando que o emitente precisa ser identificado corretamente. |
| **Editar despesa** (altera valores, datas, NF, fornecedor ou impostos) | Existe e **não conferida** | Localiza pelo snapshot original `(cnpjAntigo, nfAntiga)`, atualiza `notas_fiscais` + log `UPDATE_NOTA`. | Nenhum. |
| **Editar despesa** (adiciona retenção onde antes não havia) | Não existe | Insere nota + log `CREATE_INVOICE`. | Nenhum. |
| **Editar despesa** (zera/remove todas as retenções) | Existe e **não conferida** | Exclui automaticamente de `notas_fiscais` + log `DELETE_NOTA`. | Nenhum. |
| **Editar despesa** (qualquer mudança ou zerar retenções) | Existe e **já conferida** (total, ISS ou Federais) | **Bloqueia alteração** — mantém `notas_fiscais` intacta. | Cria pendência `EDICAO_BLOQUEADA_CONFERIDA` detalhando qual parcela já foi conferida e comparando valores atuais (planilha) × novos valores (Superlógica). |
| **Excluir despesa principal** | Existe e **não conferida** | Exclui automaticamente de `notas_fiscais` + log `DELETE_NOTA`. | Nenhum. |
| **Excluir despesa principal** | Existe e **já conferida** | **Bloqueia exclusão** — mantém `notas_fiscais` intacta. | Cria pendência `EXCLUSAO_BLOQUEADA_CONFERIDA` com os dados da nota e status de conferência (ISS/Federais). |
| **Excluir despesa filha de imposto** | Nota pai existe e **não conferida** | Zera apenas o tributo excluído (ou exclui a nota se era o único imposto) + log `UPDATE_NOTA` / `DELETE_NOTA`. | Nenhum. |
| **Excluir despesa filha de imposto** | Nota pai existe e **já conferida** | **Bloqueia alteração** — mantém `notas_fiscais` intacta. | Cria pendência `EXCLUSAO_BLOQUEADA_CONFERIDA` indicando qual imposto foi excluído no Superlógica. |

---

## 7. Especificação Técnica para o Projeto Gestão Fiscal (Outro Projeto)

Esta seção define exatamente o contrato que será implementado no projeto **Sistema de Gestão Fiscal** para receber, exibir e resolver as pendências vindas do Superlógica.

### 7.1 Nova Tabela SQL no Supabase do Gestão Fiscal (`pendencias_integracao`)

```sql
CREATE TABLE IF NOT EXISTS public.pendencias_integracao (
  id BIGSERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  origem TEXT NOT NULL DEFAULT 'superlogica',
  event_id TEXT UNIQUE,                          -- Idempotência contra reenvios da fila
  tipo TEXT NOT NULL,                            -- Ver enum abaixo
  status TEXT NOT NULL DEFAULT 'pendente',       -- 'pendente' | 'resolvida' | 'ignorada'
  referencia TEXT,                               -- YYYY-MM (facilita filtro por competência)
  condominio_codigo TEXT,                        -- Código 3 dígitos (ex: '003')
  empresa_cnpj TEXT,                             -- 14 dígitos (quando disponível)
  empresa_razao_social TEXT,                     -- Nome/Razão Social informada no Superlógica
  numero_nota TEXT,                              -- Nº NF normalizado (sem zeros à esquerda)
  nota_fiscal_id BIGINT REFERENCES public.notas_fiscais(id) ON DELETE SET NULL,
  superlogica_despesa_id TEXT,                   -- ID da despesa no Superlógica
  operador_origem TEXT,                          -- Usuário que executou a ação no Superlógica
  titulo TEXT NOT NULL,                          -- Resumo curto para listagem
  descricao TEXT NOT NULL,                       -- Explicação detalhada (ex.: qual parcela conferida)
  dados_anteriores JSONB,                        -- Snapshot atual em `notas_fiscais` (quando existir)
  dados_superlogica JSONB NOT NULL,              -- Payload completo normalizado vindo do Superlógica
  resolvido_por TEXT,                            -- Operador do Gestão Fiscal que tratou
  resolvido_em TIMESTAMPTZ,
  observacao_resolucao TEXT
);

CREATE INDEX IF NOT EXISTS idx_pendencias_status_ref
  ON public.pendencias_integracao (status, referencia, created_at DESC);

ALTER TABLE public.pendencias_integracao ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Usuarios autenticados gerenciam pendencias"
  ON public.pendencias_integracao
  FOR ALL
  TO authenticated
  USING (true)
  WITH CHECK (true);
```

> Habilitar também a tabela `public.pendencias_integracao` na publicação **Supabase Realtime** (`supabase_realtime`) para atualizar o contador de pendências ao vivo no Gestão Fiscal.

### 7.2 Valores Padronizados de `tipo` (Contrato entre os 2 Projetos)
1. `EDICAO_BLOQUEADA_CONFERIDA` — Despesa editada no Superlógica, mas nota já conferida (total, ISS ou Federais).
2. `EXCLUSAO_BLOQUEADA_CONFERIDA` — Despesa (ou imposto filho) excluída no Superlógica, mas nota já conferida.
3. `DUPLICIDADE_NF` — Lançamento com `(empresa_cnpj, numero_nota)` já existente na planilha.
4. `EMITENTE_PROPRIO_CONDOMINIO` — Lançamento feito com o CNPJ do próprio condomínio (emitente precisa ser identificado corretamente).
5. `DADOS_INCOMPLETOS` — Retenção sem nº de NF, CNPJ inválido/ausente, condomínio não localizado, ISS > 10% ou nota de outro município sem `cod_servico`.

### 7.3 Estrutura Padronizada do `dados_superlogica` (JSONB)
```json
{
  "acao": "create | update | delete | delete_retencao",
  "superlogica_despesa_id": "11245",
  "condominio_codigo": "003",
  "condominio_nome": "003 Condomínio Exemplo",
  "empresa_cnpj": "12345678000199",
  "empresa_razao_social": "Empresa Prestadora Ltda",
  "empresa_uf": "SP",
  "numero_nota": "1045",
  "dia_emissao": 15,
  "data_consolidada": "15/10/2026",
  "referencia": "2026-10",
  "valor_bruto": 5000.00,
  "iss": 250.00,
  "inss": 550.00,
  "ir": 75.00,
  "is_pcc": true,
  "pis_digitado": 232.50,
  "val_pis": 32.50,
  "val_cofins": 150.00,
  "val_csll": 50.00,
  "outro_municipio": true,
  "cod_servico": "07.02",
  "imposto_removido": null,
  "status_conferencia_bloqueio": {
    "conferida": false,
    "conferida_iss": true,
    "conferida_federais": false
  }
}
```

### 7.4 Nova Seção "Pendências e Verificações" no Gestão Fiscal (para implementação no outro projeto)
- **Nova aba no painel** com badge numérico em tempo real exibindo o total de itens com `status = 'pendente'`.
- **Filtros:** Status (`Pendentes`, `Resolvidas`, `Ignoradas`), Tipo de Pendência e Competência (`referencia`).
- **Cartão/Linha de Análise Comparativa:**
  - Para `EDICAO_BLOQUEADA_CONFERIDA`: exibe lado a lado **Planilha Atual** vs **Alterado no Superlógica** (destacando diferenças em valores, datas, NF e indicando se ISS e/ou Federais já estavam conferidos), com ações: *Aplicar alteração na planilha (e desconferir parcela afetada)* ou *Manter planilha e marcar como resolvida*.
  - Para `EXCLUSAO_BLOQUEADA_CONFERIDA`: mostra a nota conferida com ações: *Excluir mesmo assim (registrar auditoria)* ou *Manter nota na planilha e marcar como resolvida*.
  - Para `EMITENTE_PROPRIO_CONDOMINIO` e `DADOS_INCOMPLETOS`: botão *Corrigir e Lançar na Planilha* que pré-preenche o formulário de lançamento com os dados de `dados_superlogica` destacando o campo a corrigir (ex.: CNPJ do emitente ou Código de Serviço), marcando a pendência como `resolvida` ao concluir.
  - Para `DUPLICIDADE_NF`: compara a nota já lançada com o novo envio do Superlógica, permitindo *Ignorar duplicidade* ou *Atualizar nota existente* (se não conferida).

---

## 8. Entregas neste Projeto (Superlógica Despesas) e Verificação

### O que será implementado aqui após sua aprovação
1. **Serviço silencioso de sincronização fiscal + fila FIFO de fallback:** Envio assíncrono em segundo plano para a Edge Function `fiscal-sync`, sem bloquear nem exibir alertas na interface do Superlógica, com reenvio automático em caso de indisponibilidade.
2. **Detecção de UF em 3 níveis + campo condicional "Código de Serviço":** Integrado ao `ExpenseForm` e `EditExpenseModal`, exibido e exigido **somente** quando houver retenção `> 0` e `UF !== "DF"`.
3. **Hooks nos pontos de ciclo de vida da despesa:**
   - Criação (`ExpenseForm`)
   - Edição com captura de snapshot original antes de salvar (`EditExpenseModal`)
   - Exclusão de despesa principal ou de imposto filho (`ExpenseListView`)
4. **Edge Function `fiscal-sync` pronta para deploy** (salva em `docs/` seguindo o padrão de `docs/Upload Edge Functions.txt`) + script SQL pronto para rodar no Supabase do Gestão Fiscal (`pendencias_integracao`).

### Verificação
- Validar compilação e tipagem (`compile_applet` + `lint_applet`).
- Confirmar ausência total de alertas/modais extras no fluxo normal do Superlógica Despesas.
- Testar exibição obrigatória do campo **Código de Serviço** apenas para emitentes com `UF !== "DF"` e retenção `> 0` (e ocultação total para `DF` ou sem retenção).
- Testar simulação offline confirmando enfileiramento local e reenvio automático silencioso quando online.
