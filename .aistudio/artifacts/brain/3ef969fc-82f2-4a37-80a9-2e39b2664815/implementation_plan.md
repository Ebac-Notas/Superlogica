# Sistema de Gestão Orgânica de Parcelas de Despesas

Implantação de um módulo completo para **editar, incluir, excluir e unificar/antecipar parcelas em aberto** de despesas parceladas diretamente integradas à API Superlógica, com blindagem em três camadas (interface, lógica de negócio e Edge Function) para garantir que nenhuma prestação de contas já fechada nem parcela já liquidada seja alterada ou corrompida.

> [!IMPORTANT]
> **Decisões confirmadas para revisão antes da implementação:**
> - **Ponto de acesso**: Seção dedicada de gestão de parcelas dentro do modal de edição da despesa + botão de atalho rápido diretamente na linha da lista de despesas.
> - **Comportamento dos valores**: Fluxo dedicado de **"Unificar / Antecipar parcelas em aberto"** (soma automática das parcelas escolhidas em uma única parcela, ideal para quitação via Pix, com possibilidade de ajuste de desconto/acréscimo) somado à edição manual livre de valores nas parcelas em aberto.
> - **Despesas com emissão em mês fechado e parcelas futuras em aberto**: Permitido gerenciar normalmente as parcelas em aberto com vencimento posterior ao fechamento, mantendo parcelas liquidadas e de meses fechados estritamente bloqueadas (somente leitura).
> - **Numeração / reordenação das parcelas**: Por ora, apenas as **parcelas em aberto** serão reordenadas cronologicamente (sem tocar nas liquidadas/fechadas). Essa regra ficará isolada e parametrizável para ajuste rápido assim que você validar o comportamento exato na plataforma Superlógica.

---

## 1. Visão Geral e Conceito Central

No dia a dia financeiro de condomínios, é comum que um parcelamento previamente programado (ex.: 5 parcelas mensais) precise ser renegociado ao longo do tempo — por exemplo, quando faltam duas parcelas em aberto e o síndico decide antecipar ambas em um único pagamento via Pix, ou quando há necessidade de estender ou remover uma parcela futura.

O objetivo desta entrega é permitir o manuseio orgânico e ordenado da grade de parcelas diretamente no sistema, preservando **três invariantes absolutas**:
1. **Integridade do Fechamento Contábil**: Nenhuma parcela com liquidação ou vencimento igual ou anterior ao último mês fechado do condomínio pode ser editada, excluída, unificada ou ter nova parcela criada dentro do período fechado.
2. **Imutabilidade de Parcelas Liquidadas**: Qualquer parcela já paga/baixada permanece estritamente travada (somente leitura), independentemente de o mês estar aberto ou fechado.
3. **Segurança Transacional contra Perda de Dados**: Operações compostas (como unificar duas parcelas em uma) nunca excluem parcelas antes de confirmar na API que a parcela consolidada foi gravada com sucesso.

---

## 2. Experiência do Usuário e Design Visual

Seguindo uma linguagem limpa de painel financeiro SaaS de alta legibilidade, o módulo privilegia clareza imediata entre **o que é histórico imutável** e **o que pode ser manipulado**, evitando excesso visual, cartões aninhados e etiquetas decorativas:

### Pontos de Entrada
- **Atalho na Lista de Despesas**: Em despesas parceladas (ou com parcelas em aberto), um botão discreto na coluna de ações abre diretamente o gerenciador de parcelas daquela despesa.
- **Seção "Parcelas da Despesa" no Modal de Edição**: Sempre que uma despesa possuir parcelamento (ou quando o usuário expandir a grade de parcelas), a lista completa de todas as parcelas irmãs do mesmo lançamento é carregada em tempo real da API Superlógica, ordenada cronologicamente.

### Hierarquia Visual da Grade de Parcelas
- **Faixa de Resumo Financeiro (Topo da Seção)**: Três indicadores alinhados em grade limpa com algarismos tabulares (`tabular-nums`) para evitar trepidação de colunas:
  - *Total Original da Série* (soma consolidada das parcelas)
  - *Já Liquidado / Fechado* (valor imutável em cinza/verde discreto)
  - *Em Aberto (Editável)* (valor disponível para remanejamento + indicador do limite de fechamento do condomínio)
- **Tabela Compacta de Parcelas** (alinhamento à esquerda para datas/textos e à direita para valores monetários):
  - **Linhas Travadas (Liquidadas ou em Mês Fechado)**: Fundo neutro suave com ícone de cadeado e motivo explícito em tooltip/legenda curta (*"Liquidada em DD/MM/AAAA"* ou *"Período fechado até Mês/AAAA"*). Todos os campos ficam desabilitados e sem controles de exclusão ou seleção para unificação.
  - **Linhas em Remessa Bancária Ativa**: Aviso claro e trava preventiva para evitar divergência com arquivo CNAB já enviado ao banco.
  - **Linhas em Aberto (Livres)**: Exibem caixa de seleção (para unificação), vencimento editável (com data mínima automática no 1º dia após o fechamento), valor editável com formatação monetária tabular, forma de pagamento (Boleto, Pix, Transferência, etc.), conta bancária e botão de exclusão pontual.

### Fluxo Guiado: "Unificar / Antecipar Parcelas" (Caso Pix)
1. O operador marca 2 ou mais parcelas em aberto (ex.: Parcelas 4/5 e 5/5).
2. Uma barra contextual discreta surge acima da grade exibindo a quantidade selecionada, a soma automática dos valores e o botão **"Unificar selecionadas"**.
3. Ao clicar, abre-se um painel de confirmação **Antes × Depois** dentro do fluxo:
   - **Antes**: Lista das parcelas que serão absorvidas, com vencimentos e valores individuais.
   - **Depois**: A parcela única resultante, permitindo definir:
     - *Novo vencimento* (validado obrigatoriamente para data posterior ao fechamento);
     - *Valor final* (pré-preenchido com a soma exata das selecionadas, permitindo ajuste livre para desconto por antecipação);
     - *Forma de pagamento* (com seleção rápida para Pix, Boleto, etc.) e *conta bancária*;
     - *Complemento/histórico* sugerido automaticamente (ex.: `Antecipação parcelas 4 e 5`).
4. Somente após confirmação explícita do operador o sistema executa a sequência segura na API e recarrega o extrato real da despesa.

### Fluxos de Inclusão e Exclusão Pontual
- **Incluir Parcela**: Botão **"+ Adicionar parcela em aberto"** abaixo da tabela. Sugere automaticamente o mês seguinte ao último vencimento (garantindo data superior ao fechamento), forma de pagamento e conta bancária padrão da despesa, com campo livre de valor.
- **Excluir Parcela**: Ícone de remoção disponível exclusivamente nas parcelas em aberto, com confirmação inline clara indicando o novo saldo total em aberto. O sistema impede excluir a última parcela restante de uma despesa (orientando a exclusão da despesa completa quando todas estiverem livres).

---

## 3. Decisões-Chave de Produto e Trade-Offs

### 1. Estratégia "Atualizar Antes de Excluir" (Update-Before-Delete) na Unificação
- **Decisão**: Ao unificar as parcelas A e B em uma única parcela A', o sistema **primeiro** atualiza a parcela A com o valor consolidado, nova data e forma de pagamento (ex.: Pix), **confirma** via leitura da API que a atualização foi persistida com sucesso e **somente então** dispara a exclusão da parcela B.
- **Motivo / Trade-off**: A API da Superlógica não oferece transação SQL multi-requisição. Se excluíssemos a parcela B antes de atualizar a parcela A e ocorresse falha de rede ou erro de validação, haveria perda silenciosa de uma parcela. Com *Update-Before-Delete*, qualquer falha intermediária preserva 100% do compromisso financeiro e exibe estado exato para retentativa segura.

### 2. Roteamento Inteligente de Operações na API (Modo Parcela vs. Modo Série)
- **Decisão**: Separar rigorosamente o tipo de chamada conforme o contexto contábil da despesa:
  - **Edição pontual e Unificação de parcelas em aberto**: Executadas estritamente em **Modo Parcela** (atuando apenas nos identificadores `ID_PARCELA_PDES` abertos + exclusão cirúrgica das parcelas absorvidas via `despesas/delete`). Isso evita tocar no cabeçalho `DT_DESPESA_DES` (que pode estar em mês fechado) e nunca reescreve parcelas liquidadas.
  - **Inclusão de nova parcela**:
    - *Cenário A (Série totalmente aberta, sem parcelas liquidadas e sem emissão em mês fechado)*: Atualização nativa da série no mesmo lançamento, preservando os identificadores das parcelas existentes e recalculando a apropriação contábil proporcional para manter a soma das apropriações exatamente igual à soma das parcelas.
    - *Cenário B (Série com parcela já liquidada ou emissão em mês fechado)*: Validação segura contra alteração retroativa. Caso a Superlógica recuse adicionar parcela ao título original por conta do fechamento ou liquidação parcial, o sistema oferece de forma transparente ao operador lançar a nova parcela como **lançamento complementar vinculado** (mesmo fornecedor, conta contábil, documento e referência da série, com data de emissão e vencimento em mês aberto), sem nunca quebrar a prestação de contas anterior.

### 3. Regra Refinada de Fechamento Contábil para Despesas Parceladas
- **Decisão**: Evoluir a trava de período fechado (tanto no cliente quanto na Edge Function) para distinguir **data de emissão da nota/contrato (`DT_DESPESA_DES`)** de **data individual da parcela (`DT_VENCIMENTO_PDES` / `DT_LIQUIDACAO_PDES`)**.
- **Motivo**: Hoje a trava bloqueia a edição inteira caso a data de emissão da nota esteja em um mês já fechado — o que impediria justamente o cenário real de antecipar em Pix as parcelas futuras de uma compra feita meses atrás. Com a regra refinada:
  - Operações sobre **parcelas em aberto com vencimento posterior ao fechamento** ficam liberadas, **desde que** não alterem `DT_DESPESA_DES`, não alterem nenhuma parcela liquidada e não movam nenhum vencimento para dentro do período fechado.
  - Despesas de parcela única ou alterações no cabeçalho contábil em período fechado continuam **100% bloqueadas** como hoje.

### 4. Proteção de Despesas com Retenções Tributárias
- **Decisão**: Em despesas parceladas que possuam retenções vinculadas (ISS, INSS, PCC, IRRF), as edições de parcelas nunca reenviam o bloco de retenções para a API, mantendo todas as guias de impostos intactas e exibindo um aviso discreto quando o valor total das parcelas diverge do valor líquido esperado após retenções.

### 5. Reordenação Restrita às Parcelas em Aberto (Configurável)
- **Decisão**: Após incluir, excluir ou unificar parcelas, apenas os identificadores/descrições das parcelas em aberto são reordenados cronologicamente, sem alterar o texto de parcelas já liquidadas. Essa lógica será isolada em uma função pura para que possamos ajustá-la em minutos assim que você confirmar como a Superlógica trata a numeração no painel oficial.

---

## 4. Arquitetura Técnica e Estratégia de Dados

A solução é estruturada em **quatro camadas desacopladas**, mantendo toda a lógica de parcelamento e segurança independente do restante do aplicativo (garantindo zero impacto nas telas existentes de lançamento, liquidação diária, extrator de PDF e recorrência):

```
┌────────────────────────────────────────────────────────────────────────────┐
│  1. CAMADA DE INTERFACE (Modal de Edição + Atalho na Lista de Despesas)    │
│  • Grade cronológica de parcelas (travadas vs. abertas)                    │
│  • Fluxo guiado "Unificar / Antecipar" com preview Antes × Depois          │
│  • Inclusão / exclusão / edição livre em aberto com validação instantânea  │
└───────────────────────────────────┬────────────────────────────────────────┘
                                    │ Intenção validada
                                    ▼
┌────────────────────────────────────────────────────────────────────────────┐
│  2. MOTOR DE REGRAS E CLASSIFICAÇÃO DE PARCELAS (Lógica Pura)              │
│  • Classifica cada parcela: LIQUIDADA | MES_FECHADO | REMESSA | ABERTA     │
│  • Calcula plano de execução (diffs, totais, reordenação só das abertas)   │
│  • Valida invariantes: data > fechamento, valor > 0, mínimo 1 parcela      │
└───────────────────────────────────┬────────────────────────────────────────┘
                                    │ Plano de operações seguras
                                    ▼
┌────────────────────────────────────────────────────────────────────────────┐
│  3. ORQUESTRADOR DE PARCELAS NA API SUPERLÓGICA                            │
│  • Consulta estado fresco da série antes de gravar (evita dados obsoletos) │
│  • Execução segura: Update-Before-Delete + verificação pós-gravação        │
│  • Roteamento automático: Modo Parcela vs. Modo Série / Complementar       │
│  • Invalidação de cache e recarga real das parcelas após conclusão         │
└───────────────────────────────────┬────────────────────────────────────────┘
                                    │ Requisições autenticadas
                                    ▼
┌────────────────────────────────────────────────────────────────────────────┐
│  4. EDGE FUNCTION PROXY (Defesa em Profundidade no Servidor)               │
│  • Valida fechamento contábil real do condomínio na API Superlógica        │
│  • Modo Parcela (ID_PARCELA_PDES): valida vencimento/liquidação da parcela │
│    e bloqueia qualquer mutação em período fechado ou emissão retroativa    │
│  • Exclusão (despesas/delete): bloqueia exclusão de parcela fechada/paga   │
└────────────────────────────────────────────────────────────────────────────┘
```

### Fluxo de Dados e Consistência (Zero Dados Mockados)
1. **Leitura Real Pré-Operação**: Ao abrir o gerenciador de parcelas (e novamente imediatamente antes de confirmar qualquer gravação destrutiva), o sistema busca a série completa em tempo real via consulta detalhada da despesa na API Superlógica, prevenindo conflito caso uma parcela tenha sido liquidada em outra aba ou diretamente no portal da Superlógica.
2. **Matriz de Estados por Parcela**: Cada parcela recebe um estado computado único:
   - `LIQUIDADA` → Bloqueio total (somente leitura).
   - `PERIODO_FECHADO` → Bloqueio total (vencimento ou liquidação ≤ fechamento do condomínio).
   - `EM_REMESSA` → Bloqueio preventivo (título já vinculado a remessa bancária ativa).
   - `ABERTA_EDITAVEL` → Liberada para edição, exclusão ou participação em unificação/antecipação.
3. **Resiliência e Feedback de Erro**: Se a API da Superlógica rejeitar qualquer etapa intermediária (por exemplo, bloqueio de permissão ou validação bancária), a execução é interrompida imediatamente, o estado real atual é recarregado da API e o operador recebe uma mensagem objetiva indicando exatamente o que foi gravado e o que não foi alterado.
4. **Sincronização da Edge Function**: A atualização correspondente das regras de proteção de período fechado na Edge Function será mantida sincronizada com o arquivo oficial de upload do proxy Supabase, permitindo deploy imediato no painel do Supabase.
