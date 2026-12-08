# Biblioteca Estatística: critério de visão e chave estável

Três livros em PDF digital: *Estatística Básica* (Morettin e Bussab), *Probabilidade e Estatística* (Salsa e Moreira) e
*Questões ANPEC: Estatística* (Moura e Souza). Os perfis estão em `apps/web/src/modules/scan/domain/profiles/`
(`book-morettin-estatistica-v1`, `-respostas-v1`, `book-salsa-estatistica-v1`, `book-anpec-estatistica-v1`, `-respostas-v1`),
a leitura compartilhada em `estatistica-kit.ts` e o driver em `apps/web/scripts/apply-estat-morettin-salsa-anpec.ts`.

## O critério

O texto da camada do PDF é exato, mas a fórmula perde marcas (a barra de x̄, o limite do somatório, a fração sem traço,
o índice solto). A visão local lê **só o recorte** do item, e só quando a camada não basta. O critério saiu da medição
dos três livros (primeira coluna da tabela abaixo é o que o motor de geometria, o mesmo do Stewart e do Baldor,
explicou sozinho):

1. **Vai à visão** o item cuja faixa a geometria não explica: fração sem barra desenhada, expoente ou índice sem base,
   parêntese que não fecha, `\overline` solto (`collapse#N`, `pieces-null`, `build#N`, `parentese`, `overline`).
2. **Vai à visão** o item com símbolo que a camada não lê (área privada U+F8FF): somatório, integral e raiz de fonte de
   símbolos, o traço sobre a letra (x̄, p̂) quando a camada o grava como "⎯".
3. **Fica na camada** o item de prosa (texto exato, sem `$`), número, índice e expoente com base, fração com barra
   desenhada e letra grega em Unicode. A trava do livro digital (`guardDigital`) confere a leitura da visão contra a camada.
4. **A tabela cuja grade a camada lê inteira vira `tabular` sem visão** (`tableFromLayer`): as células são exatas, e a
   visão trocava célula. É o caso das dez tabelas estatísticas e dos conjuntos de dados do Morettin.
5. O item que a geometria só explica em parte é **partido em trechos** (`splitRuns`): vai à visão o trecho que falhou,
   com recorte apertado, e o resto fica na camada.

Tudo o que vai à visão leva `metadata.digitalGuard = 1`, `captureNeedsVision = 1` e `visionCause` (a primeira causa).

### Medição (captura sem visão; o item de visão é o que a geometria não explicou)

| Livro | Itens | Visão | Questões | Subquestões | Respostas | Teoria | Figuras |
|---|---|---|---|---|---|---|---|
| Morettin e Bussab (pp. 1–557) | 4.701 | 1.357 | 654 (185) | 778 (98) | 316 (121) | 242 exemplos + 2.306 texto + 147 títulos | 477 (36) |
| Salsa e Moreira (pp. 1–292) | 1.472 | 453 | 93 (29) | 130 (12) | não tem | 58 exemplos + 872 texto + 94 títulos | 201 (8) |
| ANPEC (pp. 1–358) | 1.463 | 523 | 186 (115) | 750 (226) | 184 resoluções (154) | 360 texto + 7 revisões | 62 (5) |

Causas dominantes: no Morettin, somatório, x̄ e fração sem traço; no Salsa, prosa Helvetica com matemática Computer
Modern embutida (`pieces-null`, `build#9`, `parentese`); na ANPEC, quase toda questão (SymbolMT sem Unicode, brace
pieces, integrais). A ANPEC vai à visão em 62% das questões, 84% das resoluções e 30% dos itens.

## Fontes de símbolos que o PDF esconde

- **Morettin**: `MathematicalPi` com código privado (U+F2D6B = ⊢, U+F2B0D = <, U+F2B50 = ≤, U+F2B53 = ≥, U+F2B0E = >,
  U+F2B03 = ∼). Tabela em `estatistica-symbols.ts`. O negrito falso desenha o texto várias vezes: as linhas repetidas
  saem (`withoutCopies`).
- **ANPEC**: a SymbolMT sem tabela Unicode entrega o **número do glifo** (o "+" é U+000E, o "−" U+0010, o somatório
  U+00A6). Glifo até 0x61: código Symbol = glifo + 29; acima, glifo + 63. Tabela e prova em `estatistica-anpec-symbols.ts`.

## A chave estável (capítulo.seção + número, e ano.questão na ANPEC)

A chave não depende da página: é o endereço do livro, e é a mesma em qualquer recaptura. É o que liga a resposta ao
exercício e o que a re-aprovação usa para não duplicar.

| Livro | Questão | Subquestão | Outros |
|---|---|---|---|
| Morettin | `QUESTION:<N.M>:<n>` (o problema `n` do bloco da seção `N.M`) | `QUESTION:<N.M>:<n>.<letra>` | `CHAPTER:<N>`, `SECTION:<N.M>`, `SUBSECTION:<N.M.K>`, `GROUP:<N.M>`, `EXAMPLE:<N.M>`; resposta `ANSWER:<N>:<n>` |
| Salsa | `QUESTION:<aula>.AT:<n>` (Atividade) e `QUESTION:<aula>.AV:<n>` (Autoavaliação) | `….<letra>` | `CHAPTER:<aula>`, `SECTION:<aula>.<título>`, `EXAMPLE:<aula>.<n>` e `EXAMPLE:<aula>.ER<n>` |
| ANPEC | `QUESTION:<ano>.<questão>` (a mesma questão em dois capítulos ganha `#2`) | `QUESTION:<ano>.<questão>.<letra>`; ⓪ = a, ① = b, ② = c, ③ = d, ④ = e | `CHAPTER:<n>` (`CHAPTER:C<n>` no Material Complementar), `GROUP:<ano>.<capítulo>`; resposta `ANSWER:<ano>.<capítulo>:<questão>` |

O que não tem rótulo (`CONTENT`, `FIGURE`) é numerado dentro do pai: `CONTENT:<chave do pai>:<k>`.

**Numeração do livro que erra.** O Morettin imprime "17.", "18.", "19." onde é 7, 8, 9 (Capítulo 3); o perfil devolve o
número à sequência do capítulo (`fixPrintedNumbers`). Os problemas de seções diferentes do mesmo capítulo se numeram em
sequência, então `capítulo + número` é único; o rótulo de todos os grupos é `Problemas <capítulo>` (é por ele que a
resposta do fim do livro acha o problema, ADR 0017).

**ANPEC.** O gabarito V/F de cada item é o começo da resolução ("(0) Falso."); a varredura de respostas troca o "(0)" pelo
"a)" para a aprovação repartir pelas letras. O texto que a visão devolve mantém o "(0)": a resolução que vai à visão cai
inteira na Resposta da questão (a aprovação avisa "não se reparte pelas letras"). O quadro "Gabarito" (pp. 315–317) fica de
fora, porque repete a resolução; o Material Complementar (prova de 2002, pp. 325–357) reabre os capítulos.

## Como rodar

Sempre numa **cópia** do banco (o nome do arquivo tem de conter "copia"), com a visão pela IA local só por
`gpu-turno.sh` e `systemd-run --user`:

```
cd apps/web
DATABASE_URL=file:<copia>.db STORAGE_ROOT=<storage> \
  bun --conditions=react-server run scripts/apply-estat-morettin-salsa-anpec.ts --livro morettin|salsa|anpec [--respostas] \
  --etapa capturar|aprovar|tudo [--sem-visao | --ia | --contar] [--cache <pasta>]
```

No banco real, o mesmo comando com `--aplicar --cache <pasta>` lê **só o cache** de visão (nenhuma chamada à IA); para
os livros com respostas rode também com `--respostas`, depois das questões aprovadas.

## Execução na nuvem (2026-12-08)

Os três livros foram lidos pela visão na nuvem (OpenRouter, Gemma 4 31B, 8 chamadas juntas), uma cópia do banco por
livro (`copia-estat-morettin.db`, `copia-estat-salsa.db`, `copia-estat-anpec.db`, em `~/lbb-ensaios/estat-copia`),
com o cache de leituras em `/mnt/bak/LatexBookBank/ensaios/estatistica-cache` (4.721 arquivos, 20 MB). Custo: cerca de
US$ 0,36 em 4.716 chamadas.

Duas formas que a leitura da nuvem ganha na saída (o cache guarda a leitura crua), no `apply-estat-morettin-salsa-anpec.ts`:

- ANPEC, enunciado: a marca de item do livro (⓪ a ④, que a visão escreve `$\odot$`, `$\textcircled{1}$`…) vira a letra
  `a)` a `e)`, que o divisor de subquestões reconhece;
- ANPEC, resolução: o gabarito de cada item ("(0) Falso.") abre parágrafo pela letra ("a) Falso."), e a aprovação grava a
  resposta de cada subquestão, e não a resolução inteira na questão-mãe.
