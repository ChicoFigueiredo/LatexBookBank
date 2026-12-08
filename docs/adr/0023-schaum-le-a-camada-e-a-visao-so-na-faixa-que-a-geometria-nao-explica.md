# Os Schaum's Outline leem a camada de texto, e a visão só lê a faixa que a geometria não explica

A biblioteca Estatística começa com dois livros em inglês, em PDF digital: Lipschutz e Lipson, *Probability*
(3ª ed., 318 páginas), e Spiegel, Schiller e Srinivasan, *Probability and Statistics* (3ª ed., 433 páginas). Os
dois são *Schaum's Outline* e têm a mesma forma em cada capítulo: teoria, **Solved Problems** (enunciado em corpo
grande e solução em corpo menor), **Supplementary Problems** (só enunciado) e as **Answers to Supplementary
Problems** no fim do capítulo. Os números são ingleses (ponto decimal, vírgula de milhar).

**Decidimos que um perfil só, `book-schaum-v1`, captura os dois livros, que a camada de texto e a geometria dos
glifos dão o texto e a conta, e que a visão (IA local) lê apenas a *faixa* que a geometria não explica.**

**Critério de visão.** Cada linha do PDF vira uma faixa (`bandsOf`/`mergeSystems`, o mesmo motor do Stewart e do
Guidorizzi). A faixa vai à visão em três casos: a geometria não fecha (binômio com parêntese alto, integral com
limites, somatório, matriz, chave de várias linhas, raiz sem sinal), a camada traz um símbolo que a tabela não
conhece (marcado como ilegível, U+F8FF), ou a conta sai ambígua. Faixas vizinhas nessa situação viram **um**
recorte (a união delas, com margem de 2 pt) e a visão devolve o LaTeX só desse recorte. O texto, os números, o
rótulo do problema e o resto vêm da camada, exatos. A aprovação põe a leitura de cada faixa no lugar dela se
passar nas travas (`guardDigital`); a faixa que não passa fica com o texto escapado da camada. No Lipschutz
~24% dos itens têm ao menos uma faixa de visão (412 de 1.690 itens, 715 faixas); no Spiegel, que usa as fontes
WWPI (conjuntos de símbolos com o ASCII como código), ~35% (1.162 itens, 2.051 faixas).

**Chave estável.** `QUESTION:<capítulo>.<S|P>:<número impresso>` e, depois da aprovação, a letra da subquestão:
`QUESTION:3.S:3.14` é o problema **resolvido** 3.14, `QUESTION:3.P:3.38` é o **suplementar** 3.38, e a parte
(b) do 3.38 é a subquestão "3.38-b". Os resolvidos e os suplementares têm série própria de numeração só dentro do
capítulo, e o número impresso é único no livro, por isso a **resposta** casa com a questão pelo número impresso
("3.38"; `metadata.answersTo = "QUESTION"`). O grupo é `GROUP:<capítulo>.<S|P>`. Duas questões com o mesmo número
no mesmo grupo (o Spiegel imprime 11.17 e 11.60 duas vezes) ganham a chave com `#2`, e o `number` fica como o livro
imprimiu.

**Onde cada coisa vai.** A solução do problema resolvido vai para a Resolução: o LaTeX do item é o enunciado, a
linha "Solution" e a solução, e a aprovação corta nessa linha. A resposta do suplementar vai para `answerLatex`
(ADR 0017), com o LaTeX do perfil (`metadata.profileAnswer = 1`). O rótulo "(a)", "(b)" de subitem sai da matemática e abre a
linha, porque o divisor de subquestões (ADR 0012) só reconhece o rótulo solto no começo da linha; o jogo de letras
tem de estar completo (a, b, c… sem faltar nem repetir). Teoria vira `CONTENT`; o bloco que o livro rotula
("Theorem 1.9", "Definition", "Remark") vira item de teoria (`SUBSECTION` com `leadLabel`); "EXAMPLE n.m" vira
`EXAMPLE`; as figuras viram `FIGURE` (ADR 0005). O número do problema fica em `number`, e **não** no texto: a
aprovação tira o número do começo com um regex que, em "1.64.", leva só o "1." e deixa "64.".

**Símbolos.** `MathematicalPi-*` (Lipschutz) usa nomes de glifo `H<n>`, e `schaum-symbols.ts` acrescenta à tabela do
Stewart os que estes livros usam (⊆, ⊇, ∖, ⊕, Γ, Π…). As fontes do Spiegel (`WWPI01`–`15`, `PBB`, `Rads`, `Mtx`, `Grk`) usam
o ASCII como código, e cada código foi **visto num recorte** antes de entrar na tabela (o `>` da WWPI14 é a barra de
fração, o `<` da WWPI04 é a união). O que não foi visto fica ilegível e vai à visão: um símbolo errado calado é pior
do que uma faixa a mais na visão.

## Considered options

**Visão no item inteiro (como o Fundamentos).** Rejeitada: é lenta (a placa é a mesma do Ollama dos outros
consumidores) e a visão inventa em recorte grande; a camada de texto é exata.

**Um perfil por livro.** Rejeitada: a estrutura é a mesma, e o que difere (a tabela de símbolos) mora em
`schaum-symbols.ts`.

**Número do problema no texto do item.** Rejeitada pelo motivo do regex acima; o número vive em `number` e no
rótulo do nó.

**Deixar "(a) … (b) …" no meio do parágrafo.** Rejeitada: o divisor de subquestões não divide, e o dono exige a
subquestão por letra.
