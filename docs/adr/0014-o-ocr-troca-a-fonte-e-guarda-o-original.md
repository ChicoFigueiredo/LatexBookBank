# O OCR gera uma versão pesquisável do PDF, que passa a ser a fonte; o de antes fica guardado

A captura lê a camada de texto do PDF. O livro digitalizado — páginas só imagem, ou com uma camada
de OCR ruim — não tem o que ler: a varredura marca a página como `scanned` e pede reconhecimento.
**Decidimos que o app reconhece o texto por conta própria**, com o `ocrmypdf` (tesseract): uma ação
"Reconhecer texto (OCR)" na página do livro gera uma versão **pesquisável** do PDF — a mesma
imagem em cada página, com o texto invisível por baixo e uma caixa por palavra — e essa versão
passa a ser o **PDF fonte** do livro. O arquivo de antes continua no acervo como **PDF digitalizado**,
com um tipo de asset próprio (`SOURCE_PDF_ORIGINAL`), e dá para voltar a ele.

A troca de `sourcePdfAssetId` é a **última** coisa do trabalho, e só com sucesso, numa transação:
grava o asset novo, reclassifica o original e aponta a fonte. O trabalho roda fora da requisição,
como o scan (D49), com progresso por página e cancelamento; a porta `OcrEngine` isola o motor.

## O que garante que âncoras e recortes continuam valendo

A página tem a mesma geometria e a imagem é a mesma. O motor não recebe o que decide isso — um
script confere, no fim, **página a página, o tamanho, a rotação e os bytes da imagem** contra o
original, e o trabalho falha, sem trocar nada, se um deles diferir. As âncoras e os recortes feitos
antes apontam para o PDF digitalizado (que continua no acervo), e o visualizador de origem abre o PDF
da âncora (ADR 0013); as coordenadas são normalizadas, então valem nos dois.

## Considered options

**`--redo-ocr`, que preserva o texto real.** Rejeitada, por medida (3 e 24 páginas do *Aritmética*
do Baldor, 640 páginas de 1262 x 1789 pt com um carimbo de texto real): o `ocrmypdf` vê o texto e
rasteriza a página a **400 dpi** — 7000 x 9900 pixels, uns 50 s de CPU por página — e apaga da
leitura a faixa do carimbo, que é a largura do rodapé: a última linha do corpo ficava sem texto.

**`--force-ocr`.** Rejeitada: rasteriza a página inteira e recomprime a imagem, que é a fonte.

**`--skip-text` direto.** Rejeitada: pula a página com qualquer texto real, e o carimbo bastava
para a página não ser reconhecida.

**Escolhida:** uma cópia de trabalho em que as páginas **que são uma imagem** (uma imagem cobre
metade ou mais da página) perdem os operadores de texto que já tinham, e então `--skip-text
--oversample 150 --optimize 0 --output-type pdf`. As páginas com texto de verdade e sem imagem
grande ficam como estão. Trocar uma camada de OCR ruim por uma nova é o mesmo gesto.

`tessdata_best` (`OCR_TESSDATA_DIR`) acerta um pouco mais que o `tessdata_fast` por uns 10% mais de
CPU; `--oversample 150` lê o corpo sobre fundo colorido que a 72 dpi se perdia, e 200 ou 300 não
melhoram a prosa e custam o dobro.

## Consequences

Sem migração: `Asset.kind` é texto, e o elo entre a versão pesquisável e o original é o
`metadataJson` dela.

O andamento do trabalho mora na memória do processo. Se o servidor reinicia no meio, o livro
continua com a fonte que tinha; a tela volta a oferecer o botão.

Reconhecer de novo parte do PDF digitalizado, nunca da versão pesquisável. A fonte anterior (a
versão pesquisável trocada) continua no acervo, listada como fonte anterior.

O texto real que o PDF já tinha numa página-imagem — um carimbo, uma camada ruim — **não é
preservado** na versão pesquisável; o original o guarda.

## Adendo (2026-12-06): o piso da ampliação sai da página

O `--oversample 150` é piso de dpi sobre o tamanho da página **em pontos**, comparado ao dpi que o
PDF declara. A *Geometría y Trigonometría* do Baldor declara 600 dpi numa página de 109 x 161 pt
(com `UserUnit`) e tem só 908 x 1339 pixels: o 150 não ampliava nada, e o tesseract lia umas 70
palavras por página. Ampliada, a mesma página dá umas 200. O `prep` agora calcula o piso para a
leitura ter uns 3600 pixels no lado maior (entre 150 e 2400): 1619 no miolo da *Geometría*, 150 na
*Aritmética* — onde nada muda. Medido numa página da *Geometría*: 71 palavras sem ampliar, 148 a
2678 px, 202 a 3598 px, 191 a 5356 px.

O piso não é um só para o livro. A capa da *Geometría* tem 900 x 1334 pt, e a 1619 dpi viraria
600 milhões de pixels — o Pillow do `ocrmypdf` recusa ("decompression bomb") e o trabalho inteiro
falha. As páginas-imagem vão em grupos de ampliação parecida (mesma potência de 2), e o `ocrmypdf`
roda uma vez por grupo, com `--pages`, passando o PDF de uma passada para a seguinte. Com um grupo
só, o caso comum, é a mesma passada única de antes, sem `--pages`. Na *Geometría*: 627 páginas a
1619 dpi e as 3 capas a 194.
