# Guidorizzi lê o texto da camada do PDF e usa a visão só na imagem de fórmula

*Um Curso de Cálculo* (Hamilton Guidorizzi, 6ª ed., vols. 1 a 4) é PDF digital, mas a matemática vem de
duas formas: o texto da camada (Times, com expoente e índice por glifos menores acima e abaixo da linha de
base) e imagens (fórmulas em destaque, fórmulas no meio da frase, e no vol. 4, do Acrobat, quase todo o
exercício, inclusive o número). O apóstrofo da derivada some da camada, e a ligadura fi/fl se perde nos
trechos em Myriad. As respostas do fim de cada volume são imagens (no vol. 1, páginas inteiras).

**Decidimos que o perfil `book-guidorizzi-v1` monta o item por faixas: o texto da camada entra exato, com
expoente e índice refeitos pela linha de base, e a visão lê só o recorte apertado de cada imagem de fórmula
(prompt `guidorizzi-formula`) e a linha que a camada lê mal. O perfil grava `latexTemplate` (com um
marcador por faixa), `visionBoxes`, `visionFallbacks`, `visionKinds` e `segmentPrompt`; a aprovação
(`composeSegments`, em `guardDigital`) põe a leitura de cada faixa no lugar do marcador se ela compila e
não é frase do modelo, e senão fica `\fbox{?}` com o motivo. Figuras altas (mais de 13% da página) são
FIGURE e não vão à visão. O exercício cujo número está só na imagem recebe o número deduzido pela
sequência. As respostas do fim do volume são uma varredura própria (`book-guidorizzi-respostas-v1`),
uma ANSWER por página, lida inteira pela visão e repartida na aprovação por (grupo, número).**

A chave estável do exercício é `QUESTION:<capítulo.seção>:<número>`, e a da lista é `GROUP:<capítulo.seção>`
(o `originalLabel` do grupo, "3.2", é o que o plano de respostas liga ao exercício). A chave não depende
da página nem da ordem de leitura; é igual numa recaptura.

## Considered options

**Item inteiro pela visão (como os livros escaneados).** Rejeitada depois de medir: a leitura de fórmula
em recorte apertado saiu limpa (cerca de 1,1 a 1,5 s por chamada), mas a do item inteiro era instável,
trocava letras, inventava `f'` e, na continuação de página, repetia o prompt do começo e inventava texto.
Item inteiro também reescreve o texto que a camada já tem exato.

**Só o texto da camada.** Rejeitada: sem a imagem de fórmula sobra um buraco no enunciado (cerca de 3
imagens por página).

## Consequências

- O custo de visão cai para umas 3,2 chamadas curtas por página, e cada chamada fica no cache da IA
  (sha256 de imagem, modo e prompt), de modo que aplicar no banco real lê só o cache.
- Vol. 4: o número e quase todo o enunciado são imagem; grupos com salto de numeração ficam marcados para
  revisão. As respostas dependem só da visão.
- O exemplo resolvido vai até o próximo título, porque a caixa creme não aparece na camada.
