# A Conferência do Math Derive roda em lote com a IA local, e só envia capítulo com toda divergência explicada

O Math Derive (motor de cálculo do dono, projeto à parte) passou 07/12/2026 lendo o acervo do
LatexBookBank direto do SQLite. Ele montava células com agentes Haiku e conferia a Saída do motor com a
resposta do livro. A equipe do Math Derive propôs trazer esse caminho para dentro do LBB como um painel no
editor ("Plugin Math Derive no LatexBookBank"). Nessa proposta, uma pessoa aceita cada célula, a IA é a do
LBB, o motor roda em WebAssembly e um botão por capítulo abre o PR no repositório `math-derive`. Os livros
que vêm agora são de cálculo: Larson com o Solucionario, Stewart e Guidorizzi, com dezenas de milhares de
questões.

**Decidimos que a Conferência do Math Derive roda em lote, depois da aprovação de uma captura e também no
ensaio da captura numa cópia do banco, além do painel no editor. A IA que monta as células é a local
(Ollama). Ela fica se acertar pelo menos 115 das 128 células com gabarito do FME vol. 1, cap. I; antes de usá-la, o LBB pausa os
outros consumidores da IA local e os devolve depois. Há dois níveis de célula: Célula Conferida, quando a
Saída bate com a resposta do livro sem ninguém olhar, e Célula Confirmada, quando uma pessoa a aceitou. Um
capítulo só segue para o Math Derive quando toda divergência tem uma causa marcada por uma pessoa. O app
pode sugerir "motor" para as lacunas já conhecidas, e a pessoa confirma em lote. Os números passam pela
Convenção numérica do livro, convertidos por código e nunca pela IA.**

Enquanto o pacote `@chicofigueiredo/math-derive-wasm` não sai (épico #101 do math-derive), o lote chama o
programa `rodada_livro` da `main` do Math Derive (`/mnt/d/Chico/math-derive-main`). Para dizer se bateu,
pergunta ao próprio motor (`equivalentes`), sem copiar a comparação do `rodada.py`. Quando o pacote exportar
`conferirCelulas`, o LBB troca e o veredito passa a ser o mesmo do Math Derive. O livro que não é
pt-BR-escolar passa a mandar o perfil da Rodada quando a issue #94 entrar.

## Considered options

**Só o painel no editor, como na proposta.** Rejeitada como único caminho: confirmar dezenas de milhares de
questões uma a uma não acaba. O painel continua para revisar as marcadas. O lote também serve de nota de
qualidade da captura: divergência em massa num capítulo costuma ser erro de captura.

**Bater com a resposta já confirma a célula.** Rejeitada: a resposta do livro também erra (errata), e a
proposta reserva "confirmada" ao aceite humano. Com dois nomes, o Math Derive conta as duas separadas.

**Haiku pela API dentro do LBB.** Adiada, não rejeitada. A IA local é grátis e não manda o texto dos livros
para fora. Se ficar abaixo de 115/128, volta a pergunta ao dono.

**A IA converte os números ao montar a célula.** Rejeitada: o Larson em espanhol escreve 2.5 e 10,000, e o
perfil pt-BR do motor lê 2.125 como 2125 e 10,000 como 10 sem dar erro. Um erro da IA aqui passaria calado.

## Consequences

- Cada livro ganha uma Convenção numérica. O número ambíguo vira divergência de transcrição, não Saída
  errada.
- A placa de vídeo é uma só: a captura com visão e a montagem de células entram na mesma fila, e o LBB
  pausa o dag (acervo digital) durante esse trabalho.
- O botão "Enviar ao Math Derive" nasce desligado e só liga com o token fine-grained do dono, no fim da
  onda 1. Até lá nada sai da máquina.
- Os livros já capturados (FME, Baldor) não passam pelo lote: o Math Derive já fez os notebooks deles. O
  painel do editor funciona em qualquer questão.

## Revisão de 07/12/2026: a IA passa a ser o Haiku pela API

A IA local não passou no corte. O qwen3:14b fez 74 de 137 no FME vol. 1, cap. I (o gemma3:12b, 69 de 168).
Os erros eram de transcrição: tabela-verdade, frase e notação lógica viravam conta, e a negação saía
trocada. Com isso, o dono escolheu o Haiku pela API (`claude-haiku-5-5`), aceitando o custo por uso e o envio
do texto dos livros à Anthropic. O Ollama continua como opção.

- A chamada é pelo SDK oficial, com as instruções de transcrição do Math Derive em cache de prompt. O lote
  grande vai pela Batches API, que custa metade.
- A Conferência deixa de usar a placa de vídeo e não pausa o dag. A fila da placa fica só para a captura.
- O corte continua 115, contado célula a célula contra as 128 células com gabarito do notebook do Math Derive,
  casadas pela chave. As células a mais e as que faltam saem à parte, para o placar valer igual nos dois
  lados.
- A chave da API fica fora do git e de qualquer log.

## Revisão de 08/12/2026: as células vão ao Acervo de Células

O dono decidiu que cada Célula Conferida e cada Célula Confirmada vai ao Acervo de Células do Math Derive
(`POST /v1/registros`, ADR 0025 do Math Derive), além do PR por capítulo. Isso substitui, para o acervo, o
"botão nasce desligado" acima: o envio liga com a chave do cliente `latexbookbank`, que fica no servidor.

- A configuração é `MATH_ACERVO_URL` e `MATH_ACERVO_KEY` ou `MATH_ACERVO_KEY_FILE`. A chave não entra em log,
  erro, relatório nem teste, e o módulo é `server-only` (`tests/acervo-key-boundary.test.ts`).
- Há uma **fila de saída** no banco (`math_derive_acervo_envios`), por célula: pendente, enviada ou erro, com
  a data e a versão que o acervo devolveu. Ela é amarrada ao `cell_id` do acervo (`lbb-` + a chave), não à
  linha da célula, porque reconferir um item recria as células. Só se reenvia quando o hash do pedido (sem a
  data) muda.
- O lote (`--enviar-acervo`) manda por capítulo, em blocos de até 200, sem `apagar_ausentes`. Rede, 5xx e 429
  repetem com espera exponencial; 413 divide o bloco; 400, 403, 404 e 422 não repetem e ficam no erro da
  célula. `--reenviar-acervo` refaz só as pendentes e as sem mapeamento (`--incluir-recusadas` inclui as
  recusadas).
- `confirmarCelulas` marca a Confirmada e envia a questão na hora. Se o envio falha, a confirmação vale e a
  célula fica pendente.
- Coleção, livro e capítulo vêm do `livros/publicacoes.json` do Math Derive. Livro fora dele não é enviado:
  as células ficam com o erro "livro sem mapeamento".

## Revisão de 08/12/2026: a IA é o GLM-5.3 Flash pelo OpenRouter, abaixo do corte

O dono achou a API da Anthropic cara e trocou para o OpenRouter. Nenhum modelo barato chegou a 115 das 128
células com gabarito do FME vol. 1, cap. I:

| Modelo | Placar | Custo estimado para 20 mil itens |
|---|---|---|
| `z-ai/glm-5.3-flash` | 110 | US$ 23 |
| `google/gemma-4-31b-it` | 103 | US$ 7 |
| `qwen/qwen4-35b-a3b` | 102 | US$ 8 |
| `qwen/qwen3.8-flash` | 77 | US$ 39 |

O Kimi K3.1 Pro ficaria perto de US$ 650. O Haiku não foi medido. **O dono escolheu o GLM mesmo assim.** A
falta é de células não geradas, quase todas numa só questão de teoria com quantificadores, e não de Saída
errada. Uma Célula Conferida só existe quando o motor bate com a Resposta do livro. Por isso, o que vai ao
acervo continua certo; o que muda é que sobram mais divergências para uma pessoa olhar.

- O GLM pensa muito: 8 itens do capítulo foram cortados pelo limite de saída e refeitos um a um. O cache de
  prompt dele quase não pega.
- O custo de um livro inteiro pode passar do limite de US$ 10 da chave; quem sobe o limite é o dono.
- **Atualização do mesmo dia: o GLM passou do corte.** Com o schema fechado por papel (célula de cálculo sempre
  com `esperado` e `origem`) e as instruções 0.1.1308 do Math Derive, ele fez **123/128**. As instruções novas
  trazem o V/F calculado pelo transcritor na teoria e as constantes `v`/`f`. O custo fica em ~US$ 0,001 por item,
  o que dá ~US$ 20 para 20 mil itens.

## Revisão de 23/12/2026: ver ADR 0027

A IA das células passa a ser a do IA Hub, o motor passa a ser o pacote wasm, o LBB gera o Notebook de
Capítulo e um ajudante propõe a causa da divergência. Detalhes no ADR 0027.
