# Livros escaneados de Estatística: texto da camada de OCR, e a visão só no item com sinal de matemática

*Análise Combinatória e Probabilidade* (Morgado, Pitombeira, Carvalho e Fernandez) e *Probabilidade: Um Curso
Moderno com Aplicações* (Ross, 8ª ed.) são PDFs escaneados, com uma camada de OCR embutida (ABBYY). A camada
acerta as palavras do português, a numeração e a ordem das linhas, mas erra a matemática: expoente e índice viram
caracteres soltos ("9"-'" no lugar de $9^{n-1}$), a fração "1/13" vira "1.113", o número binomial vira "(:)",
`P{X = 1}` troca chave por colchete, e o símbolo de conjunto some. Duas outras falhas são do OCR e não da
matemática: o título de capítulo em corpo grande às vezes não está na camada (capítulo 10 do Ross), e linhas das
duas colunas vêm juntas ("4.1 Duas bolas… 4.9 Repita…") ou na ordem trocada.

**Decidimos que o texto de cada item vem da camada quando ela basta, e a visão lê o item inteiro quando a camada
tem sinal de matemática.** O critério é `mathSignals` (`profiles/estat-kit-morgado-ross.ts`), aplicado ao texto achatado do item:

| sinal | exemplo |
|---|---|
| símbolo matemático ou da área privada | `∪`, `≤`, glifos de fonte de símbolos |
| relação | `=  <  >  ^  _  ~  \|  {  }  \  [  ]` |
| conta | `3 + 4`, `5 · 3`, o travessão como menos |
| função ou fatorial | `n!`, `f(x)`, `P(A)` sem espaço |
| variável solta | letra isolada fora de "a", "e", "o"; A, E, O, Y no meio da frase |
| letra e dígito colados | `x2`, `A1` |
| lacuna | `é .`, `de ,`: a camada perdeu a fração ou a fórmula |

Não contam: ordinais (`2o`), intervalo de anos (`1687-1768`) e as palavras "a", "e", "o". Sem sinal, o item é só
prosa: o `latex` é o texto da camada, dehifenizado e com os caracteres do LaTeX escapados, e o item não vai à visão
(`needsMath` falso). Com sinal, `needsMath` é verdadeiro e o item leva `metadata.visionPrompt` (`estat-mr-item` para
exercício, `estat-mr-teoria` para teoria, exemplo e conteúdo, `estat-mr-resposta` e `estat-mr-resposta-ross` para a página
de respostas, `estat-mr-resolucao` para a solução) e `metadata.visionReasons` (os sinais achados, para medir o critério).

Medido em 40 itens com sinal e 40 sem sinal por livro (2026-12-08): com sinal, a visão trouxe matemática em 38 de 40; sem sinal, só 1 de 40 (Ross) perdeu uma fórmula inteira; a camada do Morgado parte palavras por espaço em 6 de 40. A leitura pela nuvem (Gemma 4 31B) às vezes escreve conversa sobre o recorte; ela sai na aprovação (`withoutModelChatter`).

A alternativa, usada no FME, é mandar tudo à visão; ela reescreve o que a camada já tem exato e custa horas de
placa a mais. A alternativa de montar o item por faixas de texto e imagem de fórmula (Guidorizzi, ADR 0020) não
existe aqui: a fórmula não é imagem separada, ela está na mesma imagem de página que o texto. O ensaio com a IA
local mede o quanto o critério acerta; a medida e a amostra ficam no relatório do ensaio.

## A chave estável

Capítulo, bloco, número e letra, e não a página nem a ordem de leitura; é igual numa recaptura.

| livro | exercício | subquestão | grupo | outras |
|---|---|---|---|---|
| Morgado | `QUESTION:<seção>:<número>` ("2.1", "12") | `…:<letra>` | `GROUP:<seção>` | `CHAPTER:<n>`, `SECTION:<n.m>`, `EXAMPLE:<n.m>`, `RESOLUTION:<seção>:<n>`, `ANSWERS:<página>` |
| Ross | `QUESTION:<capítulo>.<bloco>:<número>` | `…:<letra>` | `GROUP:<capítulo>.<bloco>` | `CHAPTER:<n>`, `EXAMPLE:<capítulo>.<seção><letra>`, `RESOLUTION:<capítulo>.3:<n>`, `ANSWERS:<página>` |

No Ross, cada capítulo tem três blocos que numeram de 1 em diante, então "1.7" existe três vezes: o **bloco** é 1
para os Problemas, 2 para os Exercícios Teóricos e 3 para os Problemas de Autoteste (nos capítulos 9 e 10, que só
têm Problemas e Autoteste, 1 e 3). O `originalLabel` do grupo ("3.1") é o que o plano de respostas (ADR 0017) e o de
resoluções (ADR 0013) ligam à questão; o rótulo da questão é o número dentro do bloco ("12."), e o número impresso
("3.12") fica em `metadata.printed`. As respostas do fim do Ross cobrem só os Problemas (bloco 1); as soluções
completas do fim cobrem só o Autoteste (bloco 3) e vão para a Resolução (o livro resolve a si mesmo, ADR 0013).

Para o Ross o motor não decide sozinho a que bloco um "N.M" no começo de linha pertence: o perfil
(`withBlocks`) usa a numeração. O número vai ao bloco do capítulo que espera exatamente ele (o anterior mais um),
depois ao que ele pula de até 12, e o `1` depois de um bloco com exercícios abre o seguinte. O que nenhum bloco
espera ("5.5 para deduzir…", um número em referência) é texto e não exercício. Isso conserta as duas falhas do
OCR acima, ao custo de perder o exercício cujo número ficou dentro de outra linha.

## Consequências

- A aprovação cruzada liga a Resposta e a Resolução pelo `originalLabel` do grupo e pelo número da questão; por
  isso a chave não pode mudar sem refazer essas ligações.
- O "H" que fecha o exemplo no Ross, e a "Solução" depois dele, ficam como itens vizinhos (EXAMPLE e CONTENT),
  na ordem da página, em vez de um item só.
- Os exercícios cujo número está dentro de uma linha das duas colunas (1.2 e 1.3 do Ross; 4.9 a 4.11) se perdem e
  contam como falha de captura no relatório do ensaio; o dono vê a lista por "faltam" no relatório.
