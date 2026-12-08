# As respostas do fim do livro são uma varredura própria, e a aprovação escreve na questão já aprovada

A *Álgebra* de Baldor imprime todas as respostas juntas, nas pp. 540–577 ("Respuestas a los ejercicios
del texto"): "Ejercicio 14. 1. a + b + m. 2. …", e cada exercício reinicia a numeração em 1. O perfil do
livro (`book-baldor-algebra-v1`) pula essas páginas de propósito, porque a aprovação das respostas do
*Fundamentos* casa a resposta pelo **número da questão** — e "1." existe em centenas de exercícios.

**Decidimos que as respostas são uma varredura própria da mesma publicação, com o perfil
`book-baldor-algebra-respuestas-v1`, sobre as páginas 540–577, e que a aprovação não cria nós: ela grava a
Resposta da questão já aprovada.** A chave é "Ejercicio N, item k": cada resposta é um item `ANSWER` com
`metadata.answerGroup = N` e o número do item. Um plano novo (`answer-approval-plan.ts`) procura, no livro,
o grupo (`QUESTION_GROUP`) cujo rótulo é N e, dentro dele, a questão de rótulo k — o mesmo desenho da
aprovação cruzada do livro de resoluções ([ADR 0013](0013-o-livro-de-resolucoes-e-fonte.md)), que o
Solucionario da *Aritmética* já usa com a chave de dois níveis. A diferença é o destino (a Resposta, e não
a Resolução) e o livro (o próprio, e não outro).

A leitura é a da teoria: o PDF é digital, o texto vem exato da camada, e a conta é refeita pelas posições
dos glifos (`algebra-answers.ts` sobre `renderBand` e `spatial-math.ts`). As respostas são coladas — 12 pt de
entrelinha, com número misto e fração alta —, e a faixa genérica funde duas linhas; por isso o perfil define
as linhas pelo marcador e pelo texto de corpo cheio, e põe cada numerador, denominador e expoente na linha
que a barra de fração ou a linha de base explica. A resposta que quebra a linha (ou a página) volta a ser
uma linha só antes de ser lida, e o ponto final do livro sai. Só o que a geometria não explica (expoente
fracionário, ponto sobre o algarismo; ~3% das respostas) leva `needsMath` e o prompt `algebra-respuesta`.

## Considered options

**Um perfil só, com as respostas como uma zona `answersTo` do perfil do livro.** Rejeitada. A zona
(ADR 0009) liga a resposta ao item do mesmo tipo pelo número, dentro da **mesma** varredura, e a Álgebra
precisaria de uma chave de dois níveis dentro da varredura inteira — que ainda está rodando e vai ser
aprovada antes. Uma varredura própria deixa o livro ser aprovado como está e as respostas depois, sem
refazer as 5,7 mil questões, e faz da leitura das respostas uma coisa que se refaz sozinha.

**Copiar as respostas para o enunciado ou para a Resolução.** Rejeitada: a Resposta é o campo certo, e o
Solucionario (resoluções) é outra coisa.

**Casar pelo número do item e desempatar pelo capítulo.** Rejeitada: o item 1 do Ejercicio 13 e o do 14
estão no mesmo capítulo.

## Consequences

- **Nunca sobrescreve.** A aprovação só escreve onde a Resposta está vazia; a Resposta que alguém escreveu,
  ou que o "R." de outro livro trouxe, fica, e a resposta do livro vai para a revisão da captura com o
  motivo. Isso também a torna idempotente.
- **O que não casa não se perde.** Resposta sem exercício, sem o item, ou duas vezes na mesma varredura vai
  para a revisão e para o relatório; a questão sem resposta impressa (o livro salta itens, e 14 exercícios
  não têm resposta alguma) segue sem Resposta, sem aviso falso.
- **A resposta que a visão ainda não leu não entra.** O item com `needsMath` e sem reconhecimento é
  recusado com o motivo, em vez de gravar o texto cru da camada ("a21 + a41") como se fosse a resposta.
  Depois do reconhecimento (ou de uma correção na revisão), basta aprovar de novo.
- **Subquestões.** A questão que o divisor repartiu por letras recebe cada parte na sua letra (como a
  resolução); sem letras na resposta, ela fica inteira no pai, com a observação.
- **Apagar a importação desfaz o que ela escreveu.** A aprovação grava a revisão de antes em cada questão
  que toca, a âncora `ANSWER` (`crossAnswer`) e a tag `resposta-do-livro`; apagar a importação esvazia a
  Resposta, tira a âncora e a tag — e recusa, por questão, a que foi editada à mão depois. Como na
  resolução, só a proposta de uma varredura que já escreveu não pode ser apagada sozinha.
- **O item de resposta carrega o PDF do mesmo livro**, então a âncora `ANSWER` abre a página 540–577 no
  visualizador de origem, ao lado do enunciado.

## Quando o livro numera por seção (Cálculo de Larson e Edwards)

No *Cálculo* a numeração recomeça em 1 em cada conjunto de exercícios (uma seção, uma revisão de capítulo), e o
"conjunto" não é um inteiro: é o rótulo "1.1", "P.3", "1.R" (Ejercicios de repaso), "1.S" (Solución de problemas). O
`answerGroup` do item de resposta é esse rótulo e o plano o compara **inteiro** (`groupKeyOf`): "1.1" não é "1.4", e um
rótulo sem ponto continua sendo o inteiro de sempre ("Ejercicio 14"). A chave da questão é a mesma dos dois lados —
`QUESTION:<conjunto>:<número>` na proposta e "conjunto-número" ("1.4-13", "1.4-13 a)") no acervo; a da resposta é
`ANSWER:<conjunto>:<número>`. O Solucionario do mesmo livro pode casar pela mesma chave.
