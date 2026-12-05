# Módulo "Lançamento via PDF" (Rotina) e Formatação Inteligente de Fornecedores

Este plano define a criação do módulo **Lançamento via PDF** dentro da área **Rotina**, permitindo ao operador enviar múltiplos PDFs misturados (Notas Fiscais de uma ou várias páginas, PDFs combinados de NF + Boleto e Boletos avulsos), realizando extração multimodal via **Gemini Flash Lite (`gemini-3.1-flash-lite` com `ThinkingLevel.HIGH`)** como padrão para alta disponibilidade diária no plano Free (50+ notas/dia) — com opção de reprocessar PDFs complexos usando **`gemini-4-hydrogen`** — e com a chave **`GEMINI_API_KEY` guardada diretamente nos Secrets do Supabase** (ao lado de `SUPERLOGICA_APP_TOKEN` e `SUPERLOGICA_ACCESS_TOKEN`), **pareamento automático NF × Boleto(s)** em uma fila ordenada pelo código do condomínio, roteamento automático para **Despesa Parcelada** quando houver múltiplos boletos, identificação completa de impostos retidos (**ISS, PIS/COFINS/CSLL, INSS e IR**), revisão lado a lado com soberania total do operador e melhoria global na formatação de nomes de fornecedores.

---

## Revisão e Decisões Confirmadas

> [!IMPORTANT]
> A estratégia de modelos foi ajustada para garantir disponibilidade confortável para **50+ notas/dia no plano Free** (mesmo quando NFs e boletos chegam em PDFs separados): **`gemini-3.1-flash-lite` (`ThinkingLevel.HIGH`)** como padrão de alta cota diária + reprocessamento sob demanda com **`gemini-4-hydrogen`** para layouts difíceis/escaneados. Revise o plano atualizado antes de autorizar a implementação.

- **Chave Google (`GEMINI_API_KEY`) centralizada no Supabase**: A extração de PDFs será integrada diretamente na Edge Function `superlogica-proxy` (nova ação `extrair_nf_pdf` atualizada no arquivo de upload da Edge Function), lendo `GEMINI_API_KEY` (e opcionalmente `GEMINI_MODEL`, caso deseje trocar o padrão sem mexer em código) via Supabase Secrets — exatamente no mesmo painel onde já ficam `SUPERLOGICA_APP_TOKEN` e `SUPERLOGICA_ACCESS_TOKEN`. Caso a Edge Function ainda não tenha sido republicada no Supabase, o sistema usa automaticamente a rota de servidor local (`/api/nf/extract`) como fallback transparente.
- **Estratégia Híbrida de Modelos no Plano Free (Cota Diária + Precisão)**:
  - **Modelo padrão na fila**: **`gemini-3.1-flash-lite`** com **`ThinkingLevel.HIGH`** + `responseSchema` JSON estrito. Na API atual do Gemini não existe um modelo `gemini-3.5-flash` para documentos (a linha 3.5 atual é específica para transcrição de áudio); o modelo equivalente voltado para **alta disponibilidade no plano gratuito** é o **`gemini-3.1-flash-lite`**, que oferece cota diária substancialmente maior (tipicamente 500 a 1.000 requisições/dia no plano Free), comportando com folga 50 notas/dia (ou ~100 PDFs/dia somando NFs e boletos separados).
  - **Alta precisão sob demanda (`gemini-4-hydrogen`)**: Como o **`gemini-4-hydrogen`** (Gemini Flash padrão) pode ter cota diária mais restrita no plano Free (em algumas contas chega a ~20 requisições/dia), ele fica reservado para o botão discreto **Reprocessar com maior precisão** em itens pontuais (ex.: notas escaneadas de baixa qualidade ou tabelas fiscais atípicas), sem correr o risco de travar o lote diário.
- **Gestão de Cotas no Plano Free**: Fila limitada a no máximo **2 chamadas simultâneas** e retry automático com backoff exponencial em caso de erro `429` (com aviso claro caso a cota diária do projeto no Google AI Studio seja atingida).
- **Relacionamento Inteligente (Matching NF × Boleto)**: O operador pode arrastar NFs e Boletos separados na mesma carga; o sistema classifica cada PDF (`nota_fiscal`, `boleto`, `nf_com_boleto`) e cruza automaticamente cada boleto com sua respectiva NF, unificando-os em um único item na fila (com opção manual de vincular/desvincular).
- **1 PDF = 1 Documento (suporte a múltiplas páginas)**: Cada arquivo PDF corresponde a um único lançamento (suportando notas fiscais com múltiplas páginas e PDFs combinados de NF + boleto), sem dividir um PDF em múltiplas notas distintas.
- **Despesa Parcelada Automática**: Quando uma NF estiver associada a múltiplos boletos (via pareamento de vários PDFs de boletos ou múltiplas duplicatas/boletos no mesmo arquivo), o item entra automaticamente no **modo de Despesa Parcelada** com todas as parcelas, vencimentos e valores líquidos preenchidos.
- **Regra de Forma de Pagamento e Vencimento**:
  - **Com boleto** (no mesmo PDF ou pareado via matching): pré-seleciona **Boleto**, preenchendo linha digitável, valor do boleto e data de vencimento (com alerta de divergência se o valor do boleto diferir do líquido da nota).
  - **NF isolada (sem boleto)**: pré-seleciona **Pix**, extraindo o vencimento caso conste explicitamente no corpo da nota ou deixando em aberto para preenchimento humano.
- **Impostos a Recolher**: Identificação e preenchimento automático dos 4 tributos — **ISS**, **PIS/COFINS/CSLL (PCC)**, **INSS** e **IR (IRRF)** — já com vencimentos calculados pelas regras fiscais do sistema.
- **Formatação Inteligente de Fornecedores**: Conectivos em minúsculas, limpeza via Regex de CPF colado em razão social de MEI, siglas societárias em **MAIÚSCULAS** (`LTDA`, `ME`, `EPP`, `MEI`, `EIRELI`, `S/A`, `S.A.`, `SPE`, `SS`), UFs e numerais romanos em maiúsculas, capitalização após hífen/apóstrofo e limpeza de espaços extras.
- **Cadastro Semi-Automático de Fornecedor**: Quando o CNPJ/CPF não existir no Superlógica, exibe revisão rápida com nome já formatado para criação em 1 clique antes do lançamento.
- **Sem Anexo Automático do PDF & Sugestões em 1 Clique**: O PDF não é anexado automaticamente à despesa; conta contábil e complemento do histórico real do fornecedor no Superlógica aparecem apenas como sugestões clicáveis em 1 clique.
- **Soberania do Operador**: Nenhum lançamento é enviado automaticamente; toda extração, pareamento e pré-preenchimento funciona como sugestão estruturada sujeita à revisão visual obrigatória e confirmação explícita do operador.

---

## 1. Visão Geral e Conceito Central

- **O que faz**: Centraliza em **Rotina → Lançamento via PDF** uma estação de trabalho para recebimento em lote de PDFs de notas fiscais e boletos (juntos ou separados), classificação e extração multimodal via Gemini Flash através do Supabase, agrupamento inteligente NF + Boleto(s), ordenação crescente pelo código de 3 dígitos do condomínio (`003`, `014`, `074`, `238`...) e conferência individual lado a lado antes de gravar no Superlógica.
- **Público e contexto**: Equipe financeira da administradora de condomínios que recebe grande diversidade de layouts de NFS-e, NF-e, faturas e boletos bancários.
- **Principal ganho**: Elimina digitação repetitiva e a triagem manual entre pastas de notas e boletos, mantendo todas as chaves de API centralizadas no Supabase e preservando 100% do controle humano na revisão contábil, fiscal e de pagamentos.

---

## 2. Experiência do Usuário e Design Visual

### Fluxos Principais do Operador

1. **Upload em Lote (Misturado ou Individual)**
   - Novo item **Lançamento via PDF** no menu lateral sob **Rotina**.
   - Área limpa de arrastar/soltar aceita múltiplos PDFs simultaneamente (NFs isoladas, boletos isolados e PDFs combinados NF + boleto na mesma seleção), com botão `+ Adicionar PDFs` sempre disponível para acrescentar novos arquivos à fila ativa.
   - Botão **Pausar / Retomar leitura** para controle total do operador sobre o processamento.

2. **Extração Controlada e Pareamento Automático (Matching)**
   - A fila processa no máximo **2 PDFs em paralelo**, com retentativa automática (backoff exponencial) em caso de `429`.
   - Para cada arquivo extraído:
     - **Condomínio**: identifica automaticamente via CNPJ/razão social do tomador/pagador cruzando com a lista real de condomínios do Superlógica e extrai o código de 3 dígitos.
     - **Matching NF × Boleto(s)**: assim que boletos e NFs vão sendo lidos, o motor de pareamento cruza:
       1. Mesmo Condomínio (CNPJ pagador/tomador) + mesmo Fornecedor (CNPJ beneficiário/emissor);
       2. Referência de número da nota / documento no boleto e/ou compatibilidade matemática de valor (1 boleto igual ao líquido da NF, ou soma de N boletos fechando o valor líquido da NF).
     - Quando há correspondência, o boleto é agrupado dentro do item da respectiva Nota Fiscal na fila (em vez de aparecer como despesa duplicada).
     - **Boleto sem NF correspondente**: fica sinalizado em **Com pendência** como *Boleto sem NF vinculada*, com controle manual simples para **Vincular a uma NF da fila** ou abrir para lançamento avulso.
     - **Múltiplos boletos na mesma NF**: ativa automaticamente o **modo Parcelado** naquele item, listando cada parcela com vencimento, valor líquido, forma `Boleto` e linha digitável correspondente.
   - A fila é reordenada automaticamente em **ordem crescente do código de 3 dígitos do condomínio** (itens sem condomínio identificado vão para o final com aviso claro).

3. **Estação de Conferência Lado a Lado (Split-Screen)**
   - Layout desktop (1440px) em 3 zonas com elevação única e divisórias finas (`1px`):
     - **Coluna esquerda recolhível (Fila)**: filtros segmentados (**Todos**, **Pendentes**, **Com pendência**, **Lançados**), resumo numérico de progresso e lista ordenada exibindo em texto limpo com separadores `·`: código do condomínio, fornecedor formatado, valor em dígitos tabulares (`tabular-nums`), indicador discreto quando houver `NF + 1 boleto` ou `NF + N boletos (Parcelada)` e ações de reprocessar (padrão ou alta precisão) e remover.
     - **Painel central (Visualizador PDF)**: exibe o PDF original com zoom e navegação de páginas. Quando o item tiver NF e Boleto(s) em arquivos separados, mostra abas simples no topo do visualizador (`Nota Fiscal` | `Boleto 1` | `Boleto 2` ...) e um link discreto **Desvincular boleto** caso o operador queira corrigir um pareamento.
     - **Painel direito (Formulário de Conferência e Lançamento)**:
       - **Tipo de lançamento**: alternância clara entre **Despesa Única** e **Despesa Parcelada** (pré-selecionada automaticamente quando houver 2+ boletos/duplicatas).
       - **Condomínio**: pré-selecionado pelo CNPJ (editável a qualquer momento, recarregando automaticamente o plano de contas analíticas daquele condomínio).
       - **Fornecedor**: pré-selecionado se o CNPJ/CPF já existir no catálogo real do Superlógica; caso não exista, exibe faixa discreta com botão **Cadastrar fornecedor**, abrindo modal compacto de revisão rápida com nome já formatado pela nova regra pt-BR e enriquecido pela Receita Federal para criação em 1 clique na API oficial (vinculando automaticamente todos os itens da fila com o mesmo CNPJ).
       - **Documento e Pagamento**: tipo de documento, número, série, data de emissão, forma de pagamento (**Boleto** com linha digitável e vencimento quando houver boleto; **Pix** quando NF isolada) e campo de vencimento (preenchido pelo boleto/nota ou destacado em aberto para conferência humana). Caso haja divergência entre o valor do boleto e o líquido da NF, exibe aviso explícito em âmbar.
       - **Sugestões do Histórico Real (1 clique)**: acima das Apropriações, exibe até 3 opções reais de `Conta Contábil · Complemento` mais usadas por aquele fornecedor no Superlógica (priorizando o mesmo condomínio). Nada é aplicado sem o clique do operador.
       - **Apropriações**: valor bruto da nota pré-preenchido; conta contábil e complemento aguardando escolha ou clique na sugestão.
       - **Impostos a Recolher (Retenções)**: linhas pré-montadas para **ISS**, **PIS/COFINS/CSLL (PCC)**, **INSS** e **IR (IRRF)** identificados na nota, com alíquota, valor, marcação `Reter` e vencimento calculado pelas regras fiscais do sistema (além dos alertas EFD-Reinf já existentes no app), tudo 100% editável pelo operador.
       - **Parcelas (quando parcelada)**: grade com vencimento, valor líquido (já descontadas as retenções), forma de pagamento e linha digitável de cada parcela, com botões `Atualizar` e `Dividir igualmente`.
       - **Verificação real de duplicidade**: alerta antes do envio se o condomínio já possuir despesa com mesmo fornecedor/documento/valor na competência.
       - **Ações finais**: botão primário **Salvar e ir para a próxima** e ação secundária **Salvar e permanecer**.

### Identidade Visual e Disciplina de Interface

- **Paleta 60-30-10**: Fundo neutro (`bg-slate-50` / `bg-white`), superfícies estruturais planas com bordas `1px` (`border-slate-200`, sem aninhamento de cartões), destaque reservado ao CTA principal e item selecionado na fila. Estados semânticos sempre acompanhados de rótulo textual claro: verde (`#16A34A`) para lançado, âmbar (`#D97706`) para pendência/divergência, vermelho (`#DC2626`) para erro/duplicidade.
- **Zero-pill em metadados**: Informações estáticas (nº NF, emissão, tipo de arquivo, quantidade de boletos) em texto limpo com separador `·`; controles segmentados e sugestões clicáveis estilizados como botões funcionais discretos.
- **Alinhamento numérico**: `font-mono tabular-nums` obrigatório em códigos de condomínio, CNPJs, datas, linhas digitáveis, alíquotas e valores monetários.

---

## 3. Decisões de Produto e Trade-Offs

### 1. Estratégia Híbrida no Plano Free (`gemini-3.1-flash-lite` Padrão + `gemini-4-hydrogen` Sob Demanda)
- **Abordagem escolhida**: Utilizar **`gemini-3.1-flash-lite`** configurado com **`ThinkingLevel.HIGH`** (raciocínio aprofundado máximo da família Gemini 3) e `responseSchema` rígido para todo o processamento automático em lote, oferecendo ainda um botão por item **Reprocessar com maior precisão** que aciona **`gemini-4-hydrogen`** (`ThinkingLevel.MEDIUM`) apenas quando algum PDF escaneado ou layout atípico exigir leitura reforçada.
- **Por quê**: No plano gratuito do Google AI Studio, modelos Flash completos podem ter limite diário (RPD) bem reduzido (às vezes em torno de 20 requisições/dia), o que travaria um lote de 50 notas/dia (especialmente com NFs e boletos em arquivos separados, somando ~80 a 100 PDFs/dia). Já o **`gemini-3.1-flash-lite`** costuma disponibilizar **500 a 1.000 requisições/dia** no plano Free, garantindo fluidez operacional sem custo mensal — enquanto o `gemini-4-hydrogen` fica preservado para os poucos documentos realmente difíceis. Além disso, um secret opcional `GEMINI_MODEL` no Supabase permite alterar o padrão sem necessidade de novo código.
- **Alternativa descartada**: Usar `gemini-4-hydrogen` em 100% dos PDFs no plano Free (alto risco de esgotar a cota diária antes de concluir 50 notas em um único dia) ou depender de um nome inexistente como `gemini-3.5-flash` (que geraria erro `404 NOT_FOUND` na API).

### 2. Chave `GEMINI_API_KEY` Centralizada nos Secrets do Supabase (com Fallback Transparente)
- **Abordagem escolhida**: Adicionar a ação `extrair_nf_pdf` diretamente na Edge Function `superlogica-proxy` no Supabase, lendo `Deno.env.get("GEMINI_API_KEY")` ao lado de `SUPERLOGICA_APP_TOKEN` e `SUPERLOGICA_ACCESS_TOKEN`. No frontend, a extração chama primeiro a Edge Function do Supabase autenticada com a sessão real do usuário; se a Edge Function ainda não estiver atualizada ou sem a chave configurada, faz fallback automático para o endpoint de servidor local (`/api/nf/extract`).
- **Por quê**: Mantém todas as credenciais privadas da operação em um único cofre no painel do Supabase (facilitando deploy e manutenção), sem exigir servidor Node externo em produção e sem expor nenhuma chave ao navegador.
- **Configuração única no Supabase após a implementação**:
  1. Em **Supabase Dashboard → Edge Functions → Secrets**, adicionar `GEMINI_API_KEY` com sua chave do Google AI Studio (ao lado de `SUPERLOGICA_APP_TOKEN` e `SUPERLOGICA_ACCESS_TOKEN`).
  2. Republicar o código atualizado da Edge Function `superlogica-proxy`.

### 3. Motor de Pareamento NF × Boleto(s) com Override Manual
- **Abordagem escolhida**: Cruzamento determinístico no cliente a partir dos dados estruturados extraídos pelo Gemini (CNPJ tomador/pagador + CNPJ emissor/beneficiário + nº do documento + compatibilidade de valor único ou soma fracionada para parcelamento), mantendo botões explícitos de **Vincular** / **Desvincular** para o operador.
- **Por quê**: Não consome chamadas extras da API Gemini para agrupar arquivos e preserva a soberania do operador em casos de boletos emitidos via factoring ou intermediário.

### 4. Padronização Global da Formatação de Nomes de Fornecedores
- **Abordagem escolhida**: Atualizar a rotina compartilhada de formatação pt-BR (aplicada na extração de PDFs **e** na consulta de CNPJ do cadastro de favorecidos) com as regras exatas:
  1. **Espaçamento e ruídos de OCR**: `.replace(/\s+/g, ' ').trim()` e limpeza de pontuação residual nas extremidades.
  2. **Limpeza de CPF em MEI (Regex)**: remove sequências de CPF (11 dígitos com ou sem máscara) coladas no início ou no final da razão social (`12345678900 FULANO DA SILVA` → `Fulano da Silva`).
  3. **Title Case com conectivos em minúsculas**: mantém em minúsculas `da`, `de`, `do`, `das`, `dos`, `e`, `em`, `com`, `para`, `por`, `a`, `o`, `as`, `os`, `na`, `no`, `nas`, `nos`, `ao`, `aos`, `à`, `às` (exceto quando for a primeira palavra).
  4. **Hífens e Apóstrofos**: capitaliza corretamente a letra imediatamente após `-` e `'` (`D'Ávila`, `Sant'Ana`, `Ar-Condicionado`).
  5. **Siglas Societárias, UFs e Numerais Romanos em MAIÚSCULAS**: preserva em caixa alta `LTDA` (normalizando `LTDA.` → `LTDA`), `ME`, `EPP`, `MEI`, `EIRELI`, `S/A`, `S.A.`, `SPE`, `SS`, todas as 27 siglas de UFs (`DF`, `SP`, `RJ`, etc.), siglas técnicas comuns (`TI`, `CFTV`, `GLP`, `LED`) e numerais romanos (`I`, `II`, `III`, `IV`, `V`, `VI`, `VII`, `VIII`, `IX`, `X`).

---

## 4. Arquitetura Técnica e Estratégia de Dados *(Referência Técnica)*

### Diagrama de Arquitetura e Fluxo

```
┌────────────────────────────────────────────────────────────────────────────┐
│ Navegador (React SPA — Módulo "Lançamento via PDF" em Rotina)              │
│                                                                            │
│  ┌──────────────────────┐    ┌────────────────────────┐                    │
│  │ Upload Múltiplo      │───▶│ Fila Controlada        │                    │
│  │ (NFs, Boletos e      │    │ • Máx. 2 simultâneas   │                    │
│  │  NF+Boleto juntos)   │    │ • Retry/backoff 429    │                    │
│  └──────────────────────┘    └───────────┬────────────┘                    │
│                                          │                                 │
│        ┌─────────────────────────────────┴───────────────────────────┐     │
│        ▼ (Principal: Sessão Supabase)          (Fallback local dev)  ▼     │
│  ┌────────────────────────────────────┐   ┌──────────────────────────────┐ │
│  │ Supabase Edge Function             │   │ Servidor Express (porta 3000)│ │
│  │ superlogica-proxy                  │   │ POST /api/nf/extract         │ │
│  │ • acao: "extrair_nf_pdf"           │   │ • @google/genai server-side  │ │
│  │ • Secret: GEMINI_API_KEY           │   │ • process.env.GEMINI_API_KEY │ │
│  │ • Valida PDF (%PDF-) + limite 15MB │   └──────────────┬───────────────┘ │
│  └──────────────────┬─────────────────┘                  │                 │
│                     └──────────────────┬─────────────────┘                 │
│                                        ▼                                   │
│                     ┌────────────────────────────────────────┐               │
│                     │ Google Gemini API (Plano Free)         │               │
│                     │ Padrão: gemini-3.1-flash-lite (HIGH)   │               │
│                     │ Sob demanda: gemini-4-hydrogen (MED)   │               │
│                     │ responseSchema JSON estrito            │               │
│                     └──────────────────┬─────────────────────┘               │
│                                        ▼                                   │
│  ┌──────────────────────────────────────────────────────────────────────┐  │
│  │ Motor de Pareamento & Ordenação (Cliente)                            │  │
│  │ • Classifica: NF | Boleto | NF+Boleto                                │  │
│  │ • Cruza CNPJ Condomínio + CNPJ Fornecedor + Nº Doc + Valor           │  │
│  │ • 1 NF + 1 Boleto  ──▶ Despesa Única (Forma: Boleto)                 │  │
│  │ • 1 NF + N Boletos ──▶ Despesa Parcelada (Parcelas automáticas)      │  │
│  │ • 1 NF sem Boleto  ──▶ Despesa Única (Forma: Pix, venc. aberto/NF)   │  │
│  │ • Ordena fila por código de 3 dígitos do condomínio                  │  │
│  └───────────────────────────────┬──────────────────────────────────────┘  │
│                                  ▼                                         │
│  ┌─────────────────────┐   ┌──────────────────────────────────────────┐    │
│  │ Visualizador PDF    │   │ Formulário de Revisão (Soberania Humana) │    │
│  │ • Abas NF / Boletos │   │ • Fornecedor formatado + cadastro rápido │    │
│  │ • Zoom / páginas    │   │ • Sugestões 1 clique (histórico real)    │    │
│  │ • Vincular/Desvinc. │   │ • Impostos: ISS, PCC, INSS, IR           │    │
│  └─────────────────────┘   │ • Checagem duplicidade + Salvar e Próxima│    │
│                            └────────────────────┬─────────────────────┘    │
└─────────────────────────────────────────────────┼──────────────────────────┘
                                                  ▼
                                  ┌──────────────────────────┐
                                  │ API Real Superlógica     │
                                  │ • Condomínios            │
                                  │ • Plano de Contas        │
                                  │ • Favorecidos (GET/POST) │
                                  │ • Despesas & Retenções   │
                                  └──────────────────────────┘
```

### Estrutura de Dados da Extração e da Fila

- **Retorno Estruturado do Gemini (`extrair_nf_pdf` / `/api/nf/extract`)**:
  - `tipoArquivo`: `'nota_fiscal' | 'boleto' | 'nf_com_boleto' | 'outro'`
  - `tomador`: `{ cnpj, razaoSocial }` (cruzamento com os condomínios reais do Superlógica)
  - `emissor`: `{ cpfCnpj, razaoSocial, nomeFantasia, uf }` (normalizado pela rotina pt-BR)
  - `documento`: `{ tipoDocumento, numero, serie, dataEmissao, dataVencimentoNota, descricaoServicos, valorBruto, valorLiquido }`
  - `impostos`: `{ iss: { valor, aliquota, retido }, pcc: { valor, aliquota, retido }, inss: { valor, aliquota, retido }, ir: { valor, aliquota, retido } }`
  - `boletos[]`: lista de boletos encontrados no arquivo (`{ vencimento, valor, linhaDigitavel, nossoNumero, numeroDocumentoRef }`) — suporta 0, 1 ou N boletos no mesmo PDF.
- **Unidade de Lançamento na Fila (`PdfLaunchItem`)**:
  - Agrupa `arquivoPrincipal` (PDF da NF ou NF+Boleto) + `boletosVinculados[]` (PDFs de boletos pareados automaticamente ou vinculados manualmente), mantendo `objectUrl` individual para visualização em abas.
  - Armazena `condominioId`, `codigoCondominio3` (chave de ordenação crescente), `modoLancamento` (`'unica' | 'parcelada'`), `rascunhoEditavel` (preserva alterações ao alternar itens) e `status` (`'aguardando' | 'extraindo' | 'pronto' | 'pendencia' | 'erro' | 'lancado'`).

### Salvaguardas de Segurança e Integração

- **Segredos estritamente no servidor/Supabase**: `GEMINI_API_KEY` fica protegida nos Secrets da Edge Function no Supabase (`Deno.env.get("GEMINI_API_KEY")`) e, no fallback local, em `process.env.GEMINI_API_KEY` no Express — nunca exposta ao navegador e sem qualquer campo de chave na interface.
- **Validação estrita de upload**: Tanto a Edge Function quanto a rota local validam assinatura binária `%PDF-`, tipo `application/pdf` e limite máximo de 15 MB por arquivo, além de propagar erros HTTP/`429` de forma transparente para a fila aplicar backoff ou orientar o operador.
- **Autenticação real na Edge Function**: As requisições para `extrair_nf_pdf` no Supabase utilizam o token Bearer da sessão autenticada do operador, mantendo o mesmo padrão de proteção das rotas já existentes no proxy do Superlógica.
- **Sincronização de catálogo e histórico**: Cadastrar um fornecedor no modal rápido atualiza imediatamente o catálogo local e vincula todos os demais itens pendentes da fila com o mesmo CNPJ; cada despesa lançada atualiza o índice real de sugestões para as notas seguintes.
