# O *Cálculo* de Stewart: símbolos pelo nome do glifo e a chave capítulo.seção + número

O *Cálculo* de James Stewart (7ª ed., Cengage; vol. 1 com 661 páginas e vol. 2 com 664) é um PDF digital, gerado
pelo Acrobat Distiller, com ~2.000 caracteres por página. A matemática vem em fontes Adobe `MathematicalPi-*`,
e o Distiller grava **uma codificação nova a cada objeto de fonte**: o código 3 é "=" num objeto e "+" noutro.
O pdf.js não acha Unicode para os nomes `H11005`, `HS33527`… e devolve o próprio código, que sozinho não diz nada.
Sem tratar isso, ~80% das questões não compilam.

**Decidimos que o leitor troca o código pelo nome do glifo** (o `/Differences` do objeto de fonte, escrito como
um caractere do plano 15 da área privada), e que o decodificador do perfil (`stewart-symbols.ts`) traduz o nome
para o símbolo. Os 100 nomes dos dois volumes foram desenhados a partir do programa da fonte (o CFF embutido) e
vistos um a um. Símbolo sem tabela vira o marcador de ilegível (U+F8FF): o item ganha `needsMath` e a visão cuida
só dele. Desconhecido nunca vira um caractere comum.

O pdf.js ainda **descarta** os glifos de código 9 a 13 (o "+" do livro é um deles). O leitor os recupera pela
lista de operadores do desenho da página (`pdfjs-lost-glyphs.ts`) e os devolve na posição certa.

## A chave

A chave estável da questão é **capítulo.seção + número + letra da subquestão**: `QUESTION:1.2:27`, e a
subquestão `(b)` do item 27 fica `…:27:b` quando o divisor de subquestões (ADR 0012) a cria. O grupo de
exercícios usa o código do bloco: `1.2` (seção), `1.RE` (Revisão do capítulo), `1.VF` (Teste Verdadeiro-Falso),
`1.VC` (Verificação de conceitos), `1.PS` (Princípios da Resolução de Problemas) e `1.PQ` (Problemas Quentes).
A numeração de cada bloco reinicia em 1, e por isso a chave "1.2" não pode colidir com a do capítulo "1": o
`groupKeyOf` do `answer-approval-plan.ts` entende os dois formatos.

## As respostas

As respostas dos exercícios ímpares (Apêndice I, pp. A58–A91) são uma varredura própria da publicação, como a da
*Álgebra* ([ADR 0017](0017-as-respostas-do-fim-do-livro-sao-uma-varredura-propria.md)), com o perfil
`book-stewart-calculo-respostas-v1`: cada resposta é um item `ANSWER` com `answerGroup` igual ao código do bloco
e o número do item, e a aprovação a grava na questão do mesmo bloco. A resposta que é só gráfico não vira item.

## Considered options

**Pedir tudo à visão.** Rejeitada: ~5 mil itens por volume seriam horas de placa para ler o que a camada de texto
já tem, certo.

**Uma tabela por nome de fonte (como o *Fundamentos*).** Rejeitada: o nome da fonte não diz o código, que muda
por objeto.

## Consequences

A visão fica para o que a geometria não explica (~35% das questões, em fração alta, limite com subscrito em duas
linhas, sistema com chave, expoente solto), sempre com a trava do livro digital (`digitalGuard`): a leitura da
visão só entra se concordar com a camada de texto.
