# Pesquisa na biblioteca: um índice próprio e refazível, filtrado pelo alcance, e toda a IA pelo IA Hub

O dono quer, em cada biblioteca, um pesquisador do nível do NotebookLM. Ele deve responder perguntas
só com o que a biblioteca contém, citando o trecho de cada afirmação, e gerar **material de estudo**:
guia de estudo, perguntas frequentes, mapa mental e resumo em áudio. Hoje a busca do app é por palavra,
um `contains` no enunciado e no título, sem índice de texto completo e sem nada semântico. O acervo tem
25 bibliotecas, 163 livros, 188 mil questões e 225 mil nós, num banco de 8,6 GB.

**Decidimos que a pesquisa na biblioteca é uma habilidade do agente e uma ferramenta do servidor MCP.
Ela consulta um único Índice da biblioteca para o acervo inteiro, guardado num arquivo próprio,
derivado e refazível. Esse índice é filtrado na hora da pergunta pelo alcance da biblioteca. Toda
habilidade de IA e toda chamada a serviço externo passam pelo IA Hub.**

## O que fica decidido

- **Não é um personagem novo.** A pesquisa é o modo *Pesquisar* do agente, no painel, e a ferramenta
  MCP `pesquisar_biblioteca`. Pelo MCP, quem redige é o Claude da assinatura do dono: o app só
  recupera e cita. No painel, quem redige é o modelo forte do Hub.
- **Um índice, filtrado pelo alcance.** Não existe um índice por biblioteca. O índice cobre o acervo, e
  a pergunta é filtrada pelo mesmo alcance da estante: livros de origem, livros compartilhados com a
  biblioteca e livros das bibliotecas que ela inclui (`library-reach-where.ts`). Compartilhar, deixar
  de compartilhar ou incluir uma biblioteca não exige reindexar nada.
- **A especialização vem das Instruções da biblioteca.** Cada biblioteca tem um texto editável com a
  forma de tratar as questões dela, a notação e os sinônimos do assunto. O índice e os modelos são os
  mesmos para todas as bibliotecas.
- **Trecho pela natureza do conteúdo.** Uma questão, com as subquestões, é um trecho. A resolução e a
  resposta são trechos próprios, ligados à questão. A teoria se divide em um trecho por item de teoria
  ou por parágrafo, de cerca de 300 a 500 palavras. Todo trecho leva o tipo e o caminho
  "Livro › Capítulo › Seção". A citação leva ao nó e à imagem do pedaço da página, pelas âncoras que a
  captura já grava.
- **Recuperação híbrida.** A busca por significado (vetores) se soma à busca por palavra (FTS5). Os
  resultados são fundidos e reordenados por um modelo antes da citação. Só vetores erraria fórmulas,
  números e referências exatas, como "ANPEC 2015, questão 7". O LaTeX vira palavras antes do embedding.
- **Atualização logo, em segundo plano.** Revisão, aprovação de varredura e troca de livro enfileiram
  só os trechos afetados. Refazer o índice inteiro é um comando manual.
- **Idioma.** A resposta é sempre em português. O trecho citado vem no idioma do livro, com tradução
  curta ao lado quando não for português. O embedding é multilíngue.
- **Material de estudo fica guardado.** Vale para o guia, as perguntas frequentes, o mapa mental e o
  áudio (conversa de dois apresentadores). Cada um fica na biblioteca, com a data e as citações, e vai
  no `.lbb`. Quando um trecho citado muda, ele ganha o selo **fontes mudaram** e pode ser gerado de novo.
- **Régua: perguntas-ouro.** Cerca de 30 por biblioteca, a começar pela ANPEC, rascunhadas pelo agente
  e aprovadas pelo dono. Cada uma traz os trechos que a resposta deve citar, ou "não achei". Toda troca
  de modelo ou de índice passa por elas.
- **Ordem de entrega.** Índice (com a capacidade de embedding no Hub e as perguntas-ouro da ANPEC), depois a
  ferramenta MCP, depois o modo Pesquisar no painel, depois guia, perguntas frequentes e mapa mental, e
  por fim o resumo em áudio.

## Por que o índice fica num arquivo próprio

O índice soma por volta de 2 GB: cerca de 400 mil trechos com vetores de 1.024 dimensões, mais o texto
completo. Ele é **derivado** do acervo, e tudo o que está nele se refaz a partir das questões e dos
nós. Num arquivo libSQL separado (`data/indice.db`), ele:

- não aumenta o backup do acervo, que já leva cerca de 40 s para 8,6 GB;
- não entra no `.lbb`, porque o destino refaz o próprio índice;
- pode ser apagado e refeito sem risco.

O libSQL do app já tem vetores e FTS5 nativos, então não entra outro banco. O custo é perder a
transação única entre o acervo e o índice. A fila de reindexação resolve isso: uma mudança no acervo
grava o pedido, e o índice o cumpre depois.

## Por que toda a IA pelo IA Hub

Isso continua a decisão do dono de 14/12, "vamos usar o IA Hub daqui para frente": o Hub concentra as
**chamadas externas** e as **habilidades de IA** do LBB. A pesquisa precisa de embedding, reordenação,
conversa e fala. Tudo isso entra como Capacidade do Hub, e o app não chama nenhum provedor direto. Se
um dia o app precisar de um modelo na nuvem, ele vem como Capacidade `nuvem-*` do Hub. O servidor MCP
não fere a regra: nele é o Claude de fora que chama o app, e não o app que chama fora.

Para isso, o Hub precisa de:

- uma Capacidade de **embedding** multilíngue local, como Qwen3-Embedding ou bge-m3, de que a primeira
  fase depende;
- uma de **reordenação**, desejável;
- uma **segunda voz** em português, para o áudio em conversa. Sem ela, o áudio sai narrado por uma voz só.

Na placa, a indexação tem prioridade abaixo da captura e respeita a autopausa térmica (ADR 0016). A
primeira carga do acervo inteiro roda num fim de semana. As perguntas da pesquisa passam na frente das
duas.

## Alternativas descartadas

- **Um índice por biblioteca.** Duplicaria os livros compartilhados e incluídos, e cada compartilhamento
  exigiria reindexar.
- **Índice no banco principal.** O backup e a cópia ficariam cerca de 25% maiores e mais lentos, por um
  dado que se refaz sozinho.
- **Embeddings por API paga.** O conteúdo dos livros sairia da máquina, e o app chamaria um provedor
  fora do Hub.
- **Só vetores.** Erra fórmulas, números e nomes próprios.
- **Pesquisador como personagem próprio.** Exigiria tela, histórico e configuração em dobro, ao lado do
  agente.
