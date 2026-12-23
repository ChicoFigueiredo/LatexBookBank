# Revisão de fórmulas: o LBB gera o Notebook de Capítulo, com a IA pelo Hub e o motor no navegador

Revisa o ADR 0018. Em 23/12/2026 o acervo tinha 25 bibliotecas e 188 mil questões. Só o FME e o Baldor
(Aritmética e Álgebra) tinham Notebook de Capítulo no repositório do Math Derive, feitos pelo fluxo antigo,
em lote, do lado dele. Os livros de 08 e 09/12 (Cálculo, Álgebra Linear, Estatística, EDO, Física)
passaram pela Conferência em lote só até o Acervo de Células: 21.761 células conferidas, nenhuma
confirmada, nenhuma causa marcada por pessoa e nenhum notebook. Os de 16 e 17/12 (toda a ANPEC) nunca
passaram. O painel no editor previsto no ADR 0018 não chegou a ser feito. A IA da Conferência saía direto
para o OpenRouter, e havia um caminho direto pelo SDK da Anthropic, o que fere a decisão de 20/12 de que o
IA Hub concentra as chamadas externas de IA.

**Decidimos fazer a Revisão de fórmulas livro a livro, do mais recente ao mais antigo, com o LBB gerando
o Notebook de Capítulo no padrão do FME: a teoria com as fórmulas testadas e uma célula por conta das
questões. O LBB envia o notebook ao math-derive por PR. Quem monta as células é a IA do Hub, e os
ajudantes baratos da assinatura refazem as que divergem. O motor é o pacote
`@chicofigueiredo/math-derive-wasm`, o mesmo no lote e no navegador. Um ajudante propõe a causa de cada
divergência olhando a página do livro, mas quem a marca é o dono. Cada causa tem destino:**

| Causa | Destino |
|---|---|
| captura | corrige a questão no LBB |
| errata | vira Nota de errata |
| transcrição | refaz a célula |
| motor | vira Caso de Prova numa issue do math-derive |

Assim a revisão corrige os dois produtos de uma vez.

## Como roda

- **Ordem:**
  1. FME vol. 1, cap. I, como calibração: o Hub tem de acertar pelo menos 115 das 128 células com gabarito.
  2. Os livros de 17/12 e de 16/12.
  3. Os de 09/12 e de 08/12. As células que já bateram ficam, e o Hub refaz as que falharam, as sem
     veredito e as questões sem célula.
  4. O FME e o Baldor, comparando o notebook novo com o antigo. Onde os dois diferem, um dos produtos
     tem um defeito.
- **Escopo:** entram as questões com conta e as fórmulas da teoria. A questão sem conta fica marcada
  *sem fórmula*. Um livro só com questões assim não ganha notebook.
- **Confirmação:** o dono confirma todas as divergências e uma amostra de 5% das conferidas de cada
  capítulo. O resto fica como Célula Conferida.
- **Mescla:** o PR do capítulo é mesclado sem esperar o dono, desde que toda divergência tenha causa
  confirmada. O dono revisa depois.
- **Telas:**
  - O Painel do Math Derive, na questão do editor, mostra as células, a Saída, a confirmação e a causa.
  - O Pop-up do Math Derive abre em qualquer fórmula, no editor e na leitura, inclusive no site remoto.
    Nele a pessoa roda, edita, roda de novo e guarda.
- **Pesquisa na biblioteca (ADR 0026):** vira ferramenta da revisão. O painel mostra a mesma fórmula em
  outros livros, com citação, e o Agente pode chamar o Math Derive como ferramenta.
- **Chamadas para fora:** o Hub concentra a IA e os serviços de terceiros. O envio ao Acervo de Células,
  na VPS do dono, e o PR no GitHub continuam saindo direto do LBB.
- **Backup:** antes de começar, o LBB ganha backup diário na nuvem no padrão da VPS:
  - restic cifrado e com deduplicação, cobrindo o banco e o storage;
  - um repositório local, copiado para os dois Google Drives do dono;
  - retenção de 7 cópias diárias, 4 semanais e 12 mensais;
  - também roda antes de cada gravação no banco real.

## Considered options

- **O Math Derive continua gerando os notebooks em lote, do lado dele.** Recusada. É o fluxo que deixou
  os erros de captura longe da fonte (ADR 0024 do Math Derive).
- **Só o Acervo de Células, sem notebook.** Recusada. Foi o que se fez em 08–09/12, e nada ficou para
  homologar nem para o Math Derive rodar de novo quando o motor muda.
- **IA direta (OpenRouter ou SDK da Anthropic).** Recusada pela regra do Hub. A assinatura entra como
  segunda leitura, pelos ajudantes, e não como provedor do app.
- **O ajudante marca sozinho a causa óbvia.** Recusada. A causa decide o destino, e uma captura marcada
  por engano reescreveria a questão no acervo.
- **Refazer do zero as células de 08–09/12.** Recusada. As conferidas já bateram com o livro, e
  refazê-las só gasta o Hub.

## Consequences

- O `rodada_livro` sai do lote quando o wasm entrar. O veredito passa a ser o `conferirCelulas` do
  próprio Math Derive.
- Saem os caminhos `--ia openrouter` e `--ia anthropic` da Conferência, e com eles o
  `@anthropic-ai/sdk` do LBB.
- Os livros novos entram no `publicacoes.json` do Math Derive por PR, antes do primeiro notebook.
- A Causa da divergência ganha a *proposta do ajudante*, ao lado da sugestão do app. A marca continua
  sendo de uma pessoa.
