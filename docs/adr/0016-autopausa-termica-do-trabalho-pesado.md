# O trabalho pesado do app para sozinho quando a máquina esquenta, e volta sozinho quando esfria

A leitura por visão de um livro grande (o Ollama na GPU) e o OCR (o `ocrmypdf` e o tesseract na CPU)
duram horas, e os próximos — a Álgebra e a Geometría do Baldor — são as maiores leituras do app. A
máquina do dono (Ryzen 7 3700X, Tjmax 95 °C; RTX 4080 SUPER) fica em 57–65 °C parada e em 72–78 °C só
com o desktop aberto: sobra pouca folga para a carga cheia por horas. **Decidimos que o app para o
trabalho pesado quando a máquina esquenta e o retoma quando ela esfria, sem ninguém por perto.**

As regras e os números **vêm da autopausa térmica do dag** (ADR 0013 do `acervo-digital`), que o dono
já validou em produção, e são os mesmos:

- **Sensores, lidos no máximo a cada 20 s.** CPU pelo hwmon do Linux — `k10temp` (Tctl), senão
  `coretemp` (Package id 0), senão o maior `thermal_zone` `x86_pkg_temp`/`acpitz`; GPU por
  `nvidia-smi --query-gpu=temperature.gpu`. Ficam atrás da porta `ThermalSensors`, e a regra é pura
  (`thermal-policy.ts`), então os testes usam leituras falsas e relógio virtual.
- **Pausa** quando a **média** das leituras dos últimos 2 min da CPU **ou** da GPU, cada uma por si,
  passa de 85 °C (estritamente). A janela precisa estar cheia — a leitura mais velha com a idade da
  janela menos um intervalo de leitura —, então uma partida a frio não pausa com uma leitura só, e um
  pico isolado não pausa: a média o dilui.
- **Retomada** só com as duas em 75 °C ou menos por 120 s seguidos, pela leitura de agora (não a
  média). A folga entre 85 e 75 é a histerese.
- **Sensor ausente nunca pausa** e não impede a retomada; o aviso sai uma vez por sensor.
- **Descanso** de 2 s entre duas chamadas à IA; 0 desliga.
- Configuráveis por ambiente (`THERMAL_PAUSE_ABOVE_C`, `THERMAL_RESUME_AT_C`, `THERMAL_WINDOW_S`,
  `THERMAL_STABILITY_S`, `THERMAL_REST_MS`), e `THERMAL_PAUSE=off` desliga tudo. Valor fora da faixa
  do dag (janela de 20 a 1800 s, retomada abaixo da pausa) volta aos padrões, com erro no log: um erro
  de digitação não derruba o app.

## Quem espera, e como

Não há vigia em segundo plano: **quem vai fazer trabalho pesado pergunta antes**
(`ThermalGate.waitUntilCool`), e a pergunta lê os sensores quando passaram 20 s. Sem trabalho, nada é
lido. A espera é em fatias de 1 s, e sai na hora se o pedido foi cancelado.

**Captura.** O laço de passadas do scan (`run-scan.ts`) entrega às passadas que chamam a IA um
`PassThermal`. A passada de matemática embrulha o reconhecedor (`thermallyGated`): antes de **cada
chamada** à visão espera a máquina esfriar, e depois descansa. A pausa não é falha — não passa por
`MathRecognitionError`, não vira aviso, não marca item "sem visão" e não perde o que já foi gravado
(cada item é salvo ao terminar, como sempre foi); cancelar durante ela sai do laço sem estrago, e a
execução termina `CANCELLED`. As passadas de estrutura e de desempate esperam entre um item (ou lote) e
outro. O batimento da execução continua durante a pausa, a cada 20 s: sem ele a execução pareceria
interrompida (90 s, `HEARTBEAT_TIMEOUT_MS`) e o outro processo do app poderia retomá-la, rodando-a duas
vezes. O "reprocessar" de um item, pedido à mão e síncrono, não espera nada.

**OCR.** Ver a opção escolhida abaixo.

**Tela.** A execução do scan mostra "pausado pela temperatura (CPU média 2 min 87 °C)" no andamento e
num aviso, e a lista de execuções a marca; o bloco de OCR do livro faz o mesmo. A mensagem é do que
está esperando agora (o `Map` de quem espera mora no `globalThis`, como os trabalhos de OCR), não da
última leitura: sem trabalho esperando não há pausa para mostrar. O **Diagnóstico** ganha a seção
"Temperatura (autopausa)", com as leituras de agora, as médias da janela, os limites e há quanto tempo
está frio.

## Considered options

**`SIGSTOP`/`SIGCONT` no grupo de processos do `ocrmypdf`.** Rejeitada, por causa do relógio. O
`--tesseract-timeout 90` é medido em relógio de parede (`subprocess.run(timeout=…)` em
`ocrmypdf/_exec/tesseract.py`), e a página que estoura vira página sem texto (`page_timedout`), em
silêncio. Um grupo congelado por minutos faria cada tesseract em andamento — até `jobs` páginas —
voltar como "timeout". Tirar o `--tesseract-timeout` perderia a defesa contra a página que trava de
verdade.

**Pausar entre as passadas do `ocrmypdf` (escolhida).** Com a autopausa ligada, a leitura é partida em
passadas de `jobs × 12` páginas (uns 2 min de CPU cheia), pelo mesmo encadeamento que o motor já usa
para os grupos de ampliação: cada passada lê as suas páginas (`--pages`) e passa adiante o PDF da
anterior, e as de fora ficam como estão. A autopausa é consultada antes de cada processo que o motor
abre — o `prep`, cada passada e o `verify` — e **nunca com um vivo**: o relógio dos 90 s não corre
com nada congelado. Um teste com o `ocrmypdf` de verdade confere que nenhum processo do OCR está vivo
quando a pausa cai e que nenhuma página sai sem texto. O custo é uma reescrita do PDF por passada, e o
pior atraso de reação é o tempo de uma passada; sem a autopausa (`THERMAL_PAUSE=off`), a leitura volta a
ser uma passada só, como antes.

**Um vigia em segundo plano que muda o estado das execuções** (como no dag, onde as Chaves são
pausadas). Rejeitada: aqui as execuções moram no banco e o laço de cada uma já tem os pontos em que
pode esperar; um vigia teria de escrever um estado novo na execução (e o outro processo do app o veria
como "interrompida"). Perguntar antes de cada chamada é mais simples e não toca o schema.

## Consequências

- Uma varredura com a máquina quente demora mais — é o que se pediu. Os 2 s de descanso entre chamadas
  somam tempo a cada chamada de visão; `THERMAL_REST_MS=0` os tira.
- A pausa é por processo do app: dois processos (produção e `next dev`) leem os sensores cada um e
  decidem sozinhos, o que dá o mesmo resultado, porque a máquina é a mesma.
- A GPU só aparece pelo `nvidia-smi`; sem ele, a regra olha só a CPU, e o Diagnóstico diz "sem sensor".
