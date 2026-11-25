# A subquestão é nó, filho da questão

O [ADR 0002](0002-tipos-do-scan-no-acervo.md) fez dos itens de uma questão (`a)`, `b)`; `I.`,
`II.`) um `enumerate` dentro do enunciado. Na prática isso deixou mais de mil questões do
*Fundamentos* com as partes num campo só: a resposta de cada parte junto com as das outras, sem
lugar para comentar uma parte à parte. Além disso, a grade de itens em duas colunas saiu fora de
ordem (a, e, b, f…). **Decidimos que a subquestão é um nó `QUESTION` filho da questão-pai**, em
qualquer profundidade, com `Question` própria. O pai guarda o enunciado comum. Cada filha tem
texto, resposta e resolução. A ordem é a da letra do livro, e a letra é projeção da ordem. A
subquestão citada pelas alternativas ("só I", "I e II") é **presa**: entra sempre, na ordem do
livro.

O espírito do acervo é que qualquer parte possa virar um comentário do tamanho de um tratado. Para
isso a parte precisa de endereço próprio, que é o critério do [ADR 0004](0004-o-exemplo-vira-no.md)
para virar nó.

## Considered options

**Manter o `enumerate` e só ordenar pela letra.** Rejeitada. Conserta a ordem, mas cada parte
continua sem resposta, resolução, âncora e conferência próprias.

**Um tipo de nó novo, `SUBQUESTION`.** Rejeitada. A subquestão se comporta como questão em tudo:
editor, abas, âncoras, tags, histórico e compilação. Um tipo novo duplicaria tudo isso. O que
distingue a subquestão é ter uma questão por pai.

**Lista ordenada dentro da questão, como as alternativas.** Rejeitada. Daria ordem, mas não
endereço: sem âncora, sem "Conferido" e sem subquestões dentro da subquestão.

## Consequences

O motivo que o 0002 deu para recusar esta opção, "é assim que ele compila e que ele se embaralha
numa avaliação", passa para o pai:

- **Compilação.** A questão-pai compila com as filhas como lista, na ordem dos nós e com a letra
  projetada.
- **Avaliação.** A questão-pai entra inteira, a subquestão livre pode ficar de fora e a presa não.
  A pontuação é do pai e se distribui pelas filhas.
- **Embaralhamento.** As subquestões só se embaralham quando a variante pede e a questão-pai é
  embaralhável. O padrão é não.

Uma questão-pai não tem alternativas próprias quando é discursiva. Na múltipla escolha, as
alternativas continuam no pai e citam as filhas presas pelo numeral.
