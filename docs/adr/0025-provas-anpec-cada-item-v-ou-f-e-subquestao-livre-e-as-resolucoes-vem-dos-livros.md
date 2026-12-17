# Provas ANPEC: cada item V ou F é subquestão livre, a Resposta vem do gabarito oficial e as resoluções vêm dos livros

A biblioteca **ANPEC Provas** tem uma publicação por exame (1990–2027): as provas na ordem oficial e o
gabarito no fim. Quase toda questão da ANPEC traz um enunciado comum e os itens **(0) a (4)**, e cada
item se julga **verdadeiro ou falso sozinho**: a ANPEC pontua item por item (acerto soma, erro desconta,
branco vale zero). A outra forma é a **questão numérica**, cuja resposta é um inteiro de 00 a 99.

**Decidimos que, nas provas ANPEC, cada item (0)–(4) é uma subquestão livre (ADR 0012), com a sua
Resposta ("V" ou "F") e a sua Resolução; que a Resposta vem só do gabarito oficial do exame; e que as
resoluções vêm dos livros de questões ANPEC, copiadas item por item com a origem marcada, e depois das
nossas, escritas no lbr, que se juntam às copiadas e nunca as substituem.**

## Como capturar a prova

- **Cada prova é um capítulo.** Na publicação do ano, a prova de cada matéria (Macroeconomia,
  Estatística, Economia Brasileira, Matemática, Microeconomia) é um capítulo, na ordem oficial. As questões
  ficam dentro dele, com a numeração da prova. A discursiva de Economia Brasileira e a prova B de
  Estatística (2022) são seções do capítulo da matéria. O gabarito não é capítulo: é a varredura de
  respostas.
- **Questão-pai e itens.** O pai guarda o enunciado comum. O item (0) é a subquestão "a", o (1) é a "b",
  e assim até o (4) = "e". O rótulo original "(0)" fica guardado. Não é uma lista de "quantas são
  verdadeiras": cada item se responde à parte, pode sair numa avaliação, e não se embaralha (a ordem é a
  da prova).
- **Questão numérica.** Não tem subquestões. A Resposta é o número, com os dois algarismos ("07").
- **Economia Brasileira discursiva.** As letras, quando houver, são subquestões livres. A Resposta fica
  vazia, porque o gabarito não traz a discursiva.
- **Resposta.** Vem do gabarito **definitivo** do ano (o "após recurso", quando houver dois). Item
  anulado leva a Resposta "Anulado" e a tag `anulada`. A Resposta nunca vem de um livro.
- **Inglês** fica fora da captura (a prova não existe mais).
- **Metadados.** banca = ANPEC; ano = **ano do exame**, como a ANPEC o nomeia (o Exame 2027 foi
  aplicado em 2026); prova = Macroeconomia, Estatística (ou Estatística, prova B, em 2022), Economia
  Brasileira (objetiva ou discursiva), Matemática ou Microeconomia; número da questão.

## A chave que casa a prova com os livros

`ANPEC:<ano do exame>:<prova>:<questão>` no pai e `…:<item 0–4>` na subquestão. Exemplo:
`ANPEC:2010:estatistica:5:3` é o item (3) da questão 5 da prova de Estatística do Exame 2010.

Antes de casar um livro, é preciso conferir a convenção de ano dele: "PROVA DE 2003" pode ser o ano do
exame ou o da aplicação. Para isso, compare o enunciado de algumas questões com a prova original. O
casamento só vale com a chave igual **e** o enunciado parecido. Se a chave casar e o texto não, o item
não recebe a cópia e leva a tag `resolucao-revisar`.

## Como copiar as resoluções dos livros

Fontes: a série *Questões ANPEC* (Calibre 2682 Macro, 2683 Micro, 2684 e 3383 Estatística, 2685 Matemática,
3387 Economia Brasileira), o Bittencourt (2688, Macro 1997–2006) e os *Exercícios resolvidos da ANPEC* de
Micro (2689).

- **Item por item.** O livro escreve "(0) Falso. …", "(1) Verdadeiro. …". Cada trecho vai para a
  Resolução da subquestão do mesmo item. Se o livro resolve a questão inteira de uma vez, sem separar por
  item, o texto vai para a Resolução do pai.
- **O texto da Resolução é copiado do livro aprovado como está**, em LaTeX, sem reescrever. O "Falso." ou
  "Verdadeiro." do começo fica no texto, mas não vira Resposta.
- **Origem marcada.** Cada trecho copiado leva uma âncora de papel `SOLUTION` para a página do livro de
  onde veio, como no livro de resoluções (ADR 0013), e uma linha de crédito com o livro e a edição.
- **Junção, não substituição.** Dois livros que resolvem o mesmo item (a 2ª e a 5ª edição da
  Estatística repetem 2006–2012) entram os dois, um depois do outro. O mesmo texto copiado duas vezes
  entra uma vez só.
- **Divergência.** Se o "Falso." ou "Verdadeiro." do livro contradiz o gabarito oficial, a cópia entra
  assim mesmo, e o item leva a tag `resolucao-revisar`. O gabarito continua sendo a Resposta.
- **Os livros ficam como estão.** As questões continuam nas árvores dos livros, que seguem sendo
  publicações próprias. A cópia acrescenta a resolução à questão da prova e não apaga nada do livro.

## As nossas resoluções

Escritas no lbr, à mão ou com a IA, conferidas por gente, vão para a mesma Resolução, **depois** das
copiadas e com o crédito "lbr". Uma resolução nossa nunca apaga nem reescreve o texto de um livro, e o
texto de um livro nunca apaga o nosso. Item sem nenhum livro que o resolva é a fila natural do que
escrever.

## Atualização de 16/12/2026: a Resposta pode vir do livro quando o gabarito não a traz

O dono decidiu que as questões que claramente têm correspondente nos livros já publicados também podem copiar a resposta.
Isto corrige, só neste ponto, a frase "A Resposta nunca vem de um livro": **o gabarito oficial continua sendo a Resposta
de todo item que o tem** (e o "Anulado" também), e o que muda é o item que **não tem Resposta no gabarito** (os exames de
1990 a 1992, que a ANPEC não divulgou, e qualquer item que o gabarito não cobre).

- Nesse item, e só nele, a Resposta passa a ser o veredito ("Verdadeiro."/"Falso.") do trecho que o livro dedica ao item,
  quando o item casa **claramente** com a questão do livro (chave igual, enunciado da questão e do item parecidos, mesma
  quantidade de itens). A Resposta leva a tag `resposta-do-livro`, e o crédito do livro e a página ficam na Resolução e na
  âncora `SOLUTION`. Dois livros que discordam entre si não dão Resposta: o item vai para `resolucao-revisar`.
- Onde há gabarito e o livro discorda, nada muda na Resposta; a cópia entra como diz a regra acima, o item leva
  `resolucao-revisar` e a divergência entra numa lista de divergências livro × gabarito, para a revisão.
- Questão numérica e discursiva não têm veredito: nunca recebem Resposta de livro.
- Conferência nos exames sem gabarito (17/12/2026, Andrade, Calibre 2689): o gerador confronta o veredito do texto com o anexo
  de respostas dos autores. Se divergem, ou se o anexo não traz resposta para o item, o veredito é anulado (`veredito` null,
  `vereditoTexto` guarda o que o texto diz): a Resolução entra e a Resposta fica vazia. O caso vai para uma lista à parte.
- Dúvida (não casa com clareza) não copia nada: o caso vai para a lista de ambíguos do gerador
  (`lbb-ensaios/anpec/resolucoes/gera_resolucoes.py`, que grava `provas/<ano>/resolucoes.json` com a origem de cada trecho).
  A carga da prova (`apply-anpec-prova.ts`, também no `--substituir`) lê esse arquivo, e `apply-anpec-resolucoes.ts` o aplica
  a um ano que já está no banco, por livro e sem duplicar.

## Considered options

**Tratar o item V/F como subquestão presa, como numa lista de "quantas são verdadeiras".** Rejeitada. Na
ANPEC cada item vale ponto sozinho e tem resposta própria no gabarito. Preso, ele não sairia numa
avaliação nem teria Resposta própria.

**Usar as questões dos livros como banco, sem capturar as provas.** Rejeitada. Os livros cobrem só parte
dos anos (2002–2015, conforme a matéria), dividem uma questão por assunto entre capítulos e às vezes
reescrevem o enunciado. A prova original é a fonte do enunciado e do gabarito.

**Tirar a Resposta da resolução do livro.** Rejeitada. O gabarito oficial é a autoridade, e foi revisado
depois dos recursos.

## Consequences

- O perfil das provas (um por fase do formato: .doc convertido em 1990–2006, 2011 e 2014; PDF nativo nos
  demais) lê as faixas de página de `lbb-ensaios/anpec/provas/<ano>/secoes.json` e lê o gabarito numa
  varredura própria (ADR 0017).
- A cópia das resoluções é um passo de aprovação cruzada, como o do livro de resoluções (ADR 0013), com a
  chave acima. Vem depois de a prova e o livro estarem aprovados.
- **A carga do Exame 2027 (nota de implementação).** Sem a visão (Hub em manutenção), o texto e o LaTeX do exame foram lidos da
  camada do PDF e das imagens das páginas, revistos por gente e gravados em `lbb-ensaios/anpec/provas/2027/transcricao.json`. Em
  vez de um perfil de captura, a árvore entra por `scripts/apply-anpec-prova.ts`, sobre o plano puro de
  `modules/scan/domain/anpec-prova-plan.ts`: a aprovação genérica decide as subquestões pelo texto, reparte a Resposta por letra e
  casa a resposta por número, e as cinco provas do ano repetem 1–10. A chave `ANPEC:<ano>:<prova>:<questão>[:<item>]` fica em
  `Question.nickname`; banca e ano, nas colunas `board` e `year`; a matéria, a tag `ANPEC <ano>` e `anulada`, em tags.
