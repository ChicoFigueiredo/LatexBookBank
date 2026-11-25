# O livro de resoluções é fonte, e a aprovação dele escreve no livro que ele resolve

Cada volume do *Fundamentos* tem um livro irmão, o *Complemento para o Professor*, que resolve
parte dos exercícios (no vol. 1, uns 219 dos 568, nenhum de vestibular) com a mesma numeração do
original. **Decidimos que o livro de resoluções é fonte, não árvore.** A publicação guarda
explicitamente qual livro ela **resolve**. A captura dela lê cada resolução pelo número do
exercício e, na aprovação, escreve o texto na Resolução da questão do livro resolvido, e na de cada
subquestão pela letra. Cada texto leva uma âncora de papel `SOLUTION` para a página de onde veio.
A Resposta não é tocada: ela vem das páginas de respostas do próprio livro.

É a primeira captura cuja aprovação escreve em outra publicação. Até aqui toda aprovação criava
nós no próprio livro, e o `answerStep` recusava de propósito escrever em nó de outra importação.

## Considered options

**Árvore própria no livro de resoluções, com um link para cada questão.** Rejeitada. Duplicaria a
estrutura do original, número por número, para um conteúdo que só tem sentido junto da questão. E
a Resolução da questão, que é onde a pessoa a procura e o que a versão do professor imprime,
ficaria vazia.

**Copiar o texto e manter também a árvore.** Rejeitada. Seriam duas cópias a manter em sincronia
sem ganho de uso.

**Descobrir o livro resolvido pelo título ou pela série na hora de capturar.** Rejeitada como
regra. Serve como sugestão: o título do acervo vem do Calibre e um volume tem `volume` nulo. A
ligação é confirmada uma vez e fica guardada.

## Consequences

- **Junção, não substituição.** Onde a questão já tinha resolução, a do livro entra depois da
  existente, sob uma linha-marca de comentário. A marca deixa a aprovação idempotente e permite
  achar e remover o trecho depois.
- **Apagar a importação desfaz o que ela escreveu.** O [ADR 0006](0006-a-importacao-e-apagavel.md)
  continua valendo para esta captura. A aprovação grava a revisão de antes em cada questão que
  toca; apagar a importação tira o trecho marcado, as âncoras `SOLUTION` e a tag
  `resolucao-do-livro`. Se a pessoa editou a resolução depois, a remoção do trecho é recusada.
- **O que não casa não se perde.** Uma resolução sem questão de mesmo número, ou uma letra sem
  subquestão, vai para a revisão da captura e para o relatório. Na questão que tem casamento
  parcial, a parte que sobra fica no pai e a questão vai para "Com problema".
- **A âncora atravessa publicações.** O schema já permitia uma âncora com o PDF de outra
  publicação. O visualizador de origem passa a abrir o PDF da âncora, e não o do livro aberto.
