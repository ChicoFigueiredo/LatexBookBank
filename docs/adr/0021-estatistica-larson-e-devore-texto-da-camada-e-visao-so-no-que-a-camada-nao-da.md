# 0021 — Estatística (Larson e Farber; Devore): o texto da camada, e a visão só no que a camada não dá

Data: 2026-12-08. Perfis: `book-larson-estatistica-v1`, `book-larson-estatistica-respostas-v1`, `book-devore-estatistica-v1`,
`book-devore-estatistica-respostas-v1`. Prompts: `estat-item`, `estat-teoria`, `estat-resposta`.

## Contexto

Os dois livros são PDFs digitais (Larson: Pearson/InDesign, 6ª ed., 674 p.; Devore: Cengage/QuarkXPress, 708 p.). O texto vem da camada,
mas a fonte de matemática é a doença de sempre: a variável em itálico, o índice e o expoente chegam como peças soltas, a letra grega
chega com o código da latina (Larson) ou com o nome de glifo `H<n>` do Distiller (Devore), e a fração, o somatório e a raiz são desenho.

## Decisão

1. **O motor genérico com um gancho novo.** Os perfis usam `classifyLine`/`refineDrafts` como os outros livros digitais e ganham
   `CaptureProfile.prepare`, que limpa as páginas (cabeçalho, rodapé, nota de margem, linha de fonte do blog) *depois* de as zonas serem
   calculadas sobre as páginas inteiras. O texto de cada item é refeito por `estat-render.ts`, pela linha de base.
2. **Critério de visão** (medido, `estat-render.ts`): a camada manda o item ao reconhecimento **só** quando não dá certeza:
   - símbolo da fonte que a tabela não decodifica (U+F8FF);
   - somatório, produto, raiz ou integral;
   - fração desenhada (traço horizontal com texto acima e abaixo) e barra que não é a do x̄;
   - expoente ou índice que a linha de base não explica, ou sem a letra a que se cola (a binomial, por exemplo).

   Ficam **no texto**: variável em itálico, índice e expoente explicados pela linha de base, letra grega decodificada, x̄ (barra da
   fonte ou desenhada sobre a letra), a vírgula decimal e o ponto de milhar. O resultado vira `$…$` num trecho só. Larson: ~9% dos textos
   (256 de 2.860) vão à visão; Devore, mais denso de fórmulas: ~35% (637 de 1.810).
3. **Chave estável por questão** (`estat-kit-larson-devore.ts`), independente da página e da ordem de leitura: `QUESTION:<lista>:<número>`, com
   `<lista>` = a seção ("2.1"), ou `R`/`T`/`UA`/`PR`/`ER`/`RA` (revisão, teste, usos e abusos, problemas, estatísticas reais, revisão
   acumulada; `S`, os suplementares, no Devore). A letra da subquestão não entra na chave: nasce na aprovação (ADR 0012) e o nó filho
   é "capítulo.seção-número letra". As respostas levam `ANSWER:<mesma lista>:<número>` e `metadata.answerGroup` = a lista; no Devore, em
   que a numeração é do capítulo, a lista do livro leva o rótulo "Capítulo N" e a chave da resposta é o capítulo mais o número.
4. **A letra da parte** ("a." em negrito) vira "(a)" no texto, que é o separador que o divisor de subquestões reconhece.
5. **Respostas** (ADR 0017): varreduras próprias, uma por livro, sobre as páginas dos ímpares (Larson 605–658, Devore 680–699). Fora de
   propósito: as respostas do "Tente você mesmo" do Larson (pp. 586–604, são dos exemplos), as das "Atividade N.M" e o Apêndice. A
   resposta com tabela ou rótulos de gráfico (várias linhas curtas empilhadas) vai à visão.
6. **Figuras** são itens FIGURE (ADR 0005), na mesma varredura do livro.

## Consequências e riscos

- O aviso de lacuna: a conferência numérica (faixa "(a–b)" da lista do Devore, exercícios contínuos nas listas do Larson) mostrou ~5% de
  números não achados no Devore (leitura em duas colunas com figura no meio); o relatório do ensaio lista os que faltam por lista.
- As **tabelas estatísticas do apêndice** (Larson, Apêndices A e B; Devore, tabelas finais) entram, nas duas varreduras, como itens
  FIGURE (ADR 0005): o recorte da página é o asset e, quando a camada de texto traz as linhas e colunas, `metadata.tableRows` leva a
  tabela lida do texto. Decisão: o motor manda a grade ao reconhecimento (`needsMath` no FIGURE com `tableRows`, D78), porque a camada não dá cabeçalho nem alinhamento
  confiáveis; as linhas lidas do texto ficam como régua. No ensaio: Larson 149 FIGURE com `tableRows`,
  Devore 31 (o contador `tabelas` do relatório conta esses itens).
- Glifos que ainda ficam ilegíveis no Devore (peças de chave grande, a barra de raiz `H33526` fora do x̄) vão à visão por desenho.
