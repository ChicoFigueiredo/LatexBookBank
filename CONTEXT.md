# LatexBookBank

Banco de questões de matemática em LaTeX, local-first, que substitui o aplicativo WPF legado e
preserva o seu acervo de vinte anos. Este arquivo é o glossário: o que cada palavra significa
neste projeto, e qual usar quando há mais de uma. Não é especificação nem plano.

O nome entre parênteses é o **identificador** do conceito no código, em inglês. As linhas
_Avoid_ valem para o texto de tela e para a documentação; no código vale o identificador. A regra
de idioma inteira está na D74 do planejamento.

## Acervo

**Biblioteca** (`Workspace`):
Uma coleção de livros com as suas tags e avaliações. Tem os livros de que é a origem, os livros
compartilhados com ela e o que mostram as bibliotecas que inclui. O legado tem treze; cada uma
virou uma biblioteca.
_Avoid_: workspace (em texto de tela), espaço de trabalho, acervo (quando se refere a uma só)

**Biblioteca de origem**:
A única biblioteca dona de um livro: guarda as imagens dele e é a que, apagada, leva o livro
junto. Pode ser trocada por uma das bibliotecas com que o livro é compartilhado; não pode ser
apagada enquanto tiver livro compartilhado.
_Avoid_: dona (sozinho), biblioteca principal, biblioteca mãe

**Compartilhar** (um livro):
Fazer um livro aparecer em outra biblioteca sem copiá-lo. Lá ele é um **livro compartilhado** e
vale como livro dela na estante, na busca e nas avaliações; uma correção numa questão vale em
todo lugar, porque a questão é a mesma. Deixar de compartilhar tira o livro só daquela biblioteca.
Livro e resolucionário têm sempre a mesma biblioteca de origem e, compartilhados ou trocados de
origem, andam juntos.
_Avoid_: atalho, link, espelho, copiar (copiar faz outro livro)

**Incluir** (uma biblioteca):
Fazer uma biblioteca aparecer dentro de outra sem copiá-la: a **biblioteca que inclui** mostra
tudo o que a **biblioteca incluída** mostra, inclusive o que esta compartilha e inclui. Uma
biblioteca pode ser incluída por várias, e nenhuma pode acabar incluindo a si mesma.
_Avoid_: sub-biblioteca, pasta, filha (sugerem um pai só)

**Acervo**:
O conjunto de todas as bibliotecas, e o que o legado acumulou em vinte anos.
_Avoid_: banco (ambíguo com o banco de dados)

**Livro** (`Publication`):
A fonte de onde as questões vêm: livro, apostila ou prova. Tem título, apelido, ISBN, capa e,
quando existe, o PDF fonte. Uma biblioteca é uma coleção de livros, não um livro.
_Avoid_: publicação (fora de identificadores), obra, coleção

**Estante**:
A tela que lista os livros de uma biblioteca, com o que cada um tem e o que lhe falta. Mostra
também os livros compartilhados com ela e os das bibliotecas que inclui, cada um com o selo de por
onde chega (↗ a origem, ⊂ a incluída).
_Avoid_: catálogo (é o do Calibre), lista de publicações

**Pronto Revisão Humana**:
Marca manual num livro: o agente terminou tudo nele — captura, aprovação, Conferência, revisão e
conserto — e só falta o parecer do dono. Quem marca é o agente; quem a tira, depois do parecer, é o
dono. Aparece na estante, na página do livro e na **Fila de revisão humana**, e não substitui o
estado do livro.
_Avoid_: aprovado, concluído, pronto (sozinho, que já nomeia o estado de um livro sem pendência)

**Fila de revisão humana**:
Os livros com a marca "Pronto Revisão Humana" de todas as bibliotecas, do que espera há mais tempo
ao mais recente (a ordem é a data da marca). O dono a percorre livro a livro; "Parecer dado" tira a
marca, e o "Desfazer" devolve o livro ao mesmo lugar da fila.
_Avoid_: caixa de entrada, pendências (que são questões a revisar dentro de um livro)

**Apelido** (`nickname`):
Nome curto pelo qual a pessoa se refere a um livro ou a uma questão no dia a dia.
_Avoid_: alias, nick

**Autor**:
Quem assina um livro. Um livro pode ter vários; a ordem é editorial.

## Conteúdo

**Nó** (`DocumentNode`):
Um elemento da árvore de conteúdo de um livro: capítulo, seção, grupo ou questão, em
profundidade arbitrária. A árvore é dos nós; o conteúdo da questão não é.
_Avoid_: item, pasta, capítulo (quando o tipo não importa)

**Corpo do nó**:
A teoria e as definições que uma seção do livro carrega, vindas do PDF. É leitura, não exercício:
não tem tipo, alternativas nem gabarito. Todo nó que não é questão pode ter corpo, com histórico
de revisões. Os **exemplos** saíram dele: viraram nós próprios.
_Avoid_: texto (ambíguo com o texto da questão), conteúdo do capítulo, prosa

**Exemplo**:
O exemplo resolvido de um livro — "Exemplo 3", com o enunciado e a resolução juntos. É um nó da
árvore, dentro da seção a que pertence, com corpo próprio e sem filhos. Vai **até a próxima
fronteira**: o próximo exemplo, o próximo título ou o bloco de exercícios. Não é questão: não tem
alternativas, não se responde e não entra numa avaliação.
_Avoid_: exercício (é o que se responde), questão, problema resolvido

**Item de teoria**:
O parágrafo de teoria que o livro numera para poder citar — "1. Chama-se proposição…", "ver item
68". É uma subseção da árvore, com o número por rótulo e a primeira frase por título; o corpo
traz o parágrafo inteiro, a primeira frase inclusive. Não é questão nem exemplo: não se responde e
não tem resolução.
_Avoid_: questão, proposição (é o assunto de um item, não o que ele é), parágrafo numerado

**Questão** (`Question`):
O conteúdo que um nó de tipo questão carrega: enunciado, resolução, complemento, metadados e,
quando é objetiva, as alternativas. Tem tipo: escolha simples, múltipla escolha ou discursiva.
_Avoid_: exercício, problema, pergunta

**Alternativa** (`QuestionOption`):
Uma opção de resposta de uma questão objetiva. A letra (A, B, C) é projeção da ordem, nunca
identidade: reordenar muda a letra, não a alternativa.
_Avoid_: item, opção, letra

**Subquestão**:
Uma parte de uma questão que se comenta à parte — o "a) 3 > 1 e 4 > 2" de um "classifique em V ou
F", ou a afirmação "I." que as alternativas citam. A questão que tem subquestões é a
**questão-pai**: guarda o enunciado comum; cada subquestão tem o seu texto, a sua resposta e a
sua resolução, que pode ser tão longa quanto a de qualquer questão, e pode ter subquestões suas.
A ordem é a da letra ou do numeral do livro (a, b, c; I, II, III), não a da leitura da página; a
letra é projeção da ordem, como na alternativa, e a do livro fica como rótulo original.

- **Subquestão livre**: a que se responde sozinha (as letras de uma discursiva; o item (0)–(4)
  da ANPEC, julgado V ou F e pontuado um a um, com Resposta e Resolução próprias). Numa avaliação
  pode ficar de fora, e se embaralha quando a questão-pai diz que pode.
- **Subquestão presa**: a afirmação que só se responde junto com as outras: a que as
  alternativas citam ("só I", "I e II"), a que se julga V ou F numa lista ("quantas são
  verdadeiras?") e a proposição de somatório ("(01)", "(02)", "(04)", com a soma no pai). Entra
  sempre, na ordem do livro.

Quando o livro põe as partes só nas figuras ("determine x nos casos: a) b)" e duas figuras), cada
figura é o texto da subquestão da sua letra. Lista de dados sem pergunta ("Considere: I. A =
{1, 2}; II. B = …"), lista para associar e gráficos numerados de uma figura não são subquestão:
são enunciado. Diferente da alternativa: na múltipla escolha a resposta é uma alternativa só, e
uma lista a)–e) cuja resposta é uma letra é de alternativas, mesmo dentro do texto.
_Avoid_: item, subitem, alternativa (quando a parte se comenta à parte)

**Gabarito**:
O conjunto das alternativas corretas de uma questão, ou, numa avaliação, a versão do documento
que traz só as respostas.
_Avoid_: resposta certa, answer key (em texto de tela)

**Resolução** (`solutionLatex`):
O texto que explica como chegar à resposta. Diferente do gabarito, que só diz qual é. É o nome
da aba no editor e da seção no preview rápido.
_Avoid_: solução, resposta

**PDF pesquisável**:
A versão de um livro digitalizado que tem, por baixo da imagem de cada página, o texto
reconhecido por OCR: igual na tela, com texto selecionável, e com a camada de texto que a captura
lê. Quando o app gera essa versão, ela passa a ser o PDF fonte do livro, e o arquivo de antes
fica guardado como **PDF digitalizado**, para onde dá para voltar.
_Avoid_: PDF OCR, PDF convertido, PDF original

**Livro de resoluções**:
O livro que traz a resolução dos exercícios de outro livro — no Fundamentos, o "Complemento para
o Professor" de cada volume. Ele **resolve** um livro, e essa ligação é explícita. É fonte, não
árvore: a resolução de cada exercício entra na Resolução da questão do livro resolvido (e na de
cada subquestão, pela letra), com uma âncora para a página de onde veio. Pode cobrir só parte dos
exercícios. Onde a questão já tinha resolução, a do livro se junta a ela. A Resposta não vem dele.
_Avoid_: manual, complemento (quando se fala do papel do livro), gabarito, solucionário

**Resposta** (`answerLatex`):
O resultado final de uma questão, sem o caminho — "{9, 6, 3, 0}", "círculo de centro 0 e raio
2r", "F, V, V, V e F". É o que o livro imprime nas páginas de respostas, e o que o gabarito de uma
avaliação mostra para a questão que não tem alternativas. Na questão objetiva, quem diz a resposta
é o gabarito.
_Avoid_: gabarito (é das alternativas), resolução (é o caminho), solução

**Tag**:
Rótulo livre que classifica uma questão dentro de uma biblioteca, para filtrar na árvore e na
busca. Cada biblioteca vê e põe só as próprias, também nas questões de um livro compartilhado.
_Avoid_: etiqueta, categoria, tema

**Metadados da questão**:
Banca, instituição, cargo, ano, editora, dificuldade e link de vídeo. A dificuldade usa a
escala legada de cinco degraus, não uma nota livre.

**Lixeira**:
Onde ficam nós e questões excluídos. Nada some do banco ao ser excluído; some das telas. A
lixeira é do acervo inteiro, e restaurar devolve o item ao lugar de origem.
_Avoid_: soft delete (em texto de tela), arquivo morto

## Origem e captura

**Asset**:
Um arquivo do acervo, identificado pelo seu `sha256`: PDF fonte, capa, figura, recorte, fonte
de figura ou saída de render. O banco guarda os metadados; o conteúdo vive no storage.
_Avoid_: arquivo, anexo, blob, mídia

**Asset fonte**:
Patrimônio: PDF de origem, imagem de origem, figura, fonte de figura e recorte. Imutável. Um
arquivo alterado é um asset novo, nunca uma sobrescrita.

**PDF fonte**:
O PDF que um livro tem por origem, e de onde a captura tira as questões. O livro aponta para um
de cada vez; trocar não apaga o anterior, porque os recortes já feitos continuam apontando para
ele. Um livro pode não ter nenhum.
_Avoid_: fonte editorial, fonte do livro, PDF original, source PDF

**Anexar**:
Dar um PDF fonte a um livro que já existe, vindo do computador ou do catálogo do Calibre. O
arquivo é sempre copiado para o storage: o acervo nunca depende de um caminho de disco.
_Avoid_: vincular, associar, ligar, importar (que é criar livro novo)

**Asset derivado**:
Saída reconstruível: PDF, PNG ou SVG de render. Descartável; apagar e recompilar dá o mesmo
resultado.
_Avoid_: cache (é o mecanismo, não o asset)

**Figura**:
Uma ilustração do livro extraída do PDF fonte: o diagrama, o gráfico, o esquema. Sai com a
melhor qualidade que o arquivo tem — **vetorial** quando é traço, no formato do próprio PDF, e o
**bitmap original** quando é foto —, e leva junto o que estiver dentro da sua caixa, inclusive as
letras desenhadas sobre o diagrama. Entra no LaTeX na posição em que aparece no livro, com a
legenda do livro, e guarda a âncora de onde veio.
_Avoid_: imagem (é o arquivo, não o papel), ilustração, gráfico, recorte (que é de uma âncora
qualquer, não da figura)

**Fonte de figura**:
O arquivo editável de onde uma figura sai: gnuplot, pgf, Asymptote, GeoGebra, tpx, tex, tabela
de dados, svg ou eps. Guardada para que a figura possa ser reeditada na origem.

**Âncora de origem** (`SourceAnchor`):
Um retângulo de uma página de um asset fonte, em coordenadas normalizadas de 0 a 1,
independentes de resolução. O recorte é derivado dela. Um nó ou uma questão pode ter **várias**
âncoras, em ordem e cada uma com um papel: um exercício que vira a página, ou uma questão que
passa da coluna esquerda para a direita, continua sendo um só, com duas ou três âncoras.
Na proposta de scan a âncora ainda não existe — nenhuma nasce antes da aprovação (D51) —, e o
item guarda as **regiões** que vão virar âncoras (`ProposedRegion`, `regions`). Na tela, as duas
se chamam âncora.
_Avoid_: bounding box, região (em texto de tela), coordenadas

**Papel da âncora**:
O que uma âncora é para o nó a que pertence: principal, continuação, ilustração, resposta,
resolução ou nota de rodapé. A ordem das âncoras é a ordem de leitura.

**Recorte** (`crop`):
A imagem extraída de uma âncora de origem. É o que se reconhece, insere como figura ou abre para
conferir.
_Avoid_: clip, snippet, corte

**Captura**:
O fluxo de tirar questões de um PDF: enquadrar a página, marcar ou estimar onde estão as
questões, recortar e reconhecer. A **fila de captura** é o que ainda não virou questão.
_Avoid_: ingestão (é o upload do arquivo, não o fluxo), digitalização, OCR (é uma etapa)

**Ingestão**:
Subir um asset fonte (PDF ou imagem) para um livro. Termina quando o arquivo está no storage;
a captura começa depois.
_Avoid_: upload (em texto de tela), importação

**Estimativa de questões**:
A segmentação automática de uma página: caixas onde o app acha que há questões, a partir do
texto do PDF. Sugestão, nunca questão criada sem confirmação.
_Avoid_: segmentação (em texto de tela), detecção

**Scan**:
Varrer um trecho do livro de uma vez, com um perfil de captura, e devolver uma proposta de scan:
a estrutura que o app entendeu, com as âncoras de cada elemento. Nada entra no acervo até a
proposta ser aprovada. Uma **execução do scan** é uma varredura registrada: perfil e versão,
modelos usados, início, fim e o que achou.
_Avoid_: captura automática, importação do PDF, OCR do livro, digitalização

**Proposta de scan**:
O que um scan entendeu de um livro, antes de virar acervo: partes, capítulos, seções, exemplos,
exercícios e questões, cada um com tipo, rótulo, âncoras, confiança e diagnóstico. Fica separada
do acervo; revisá-la não mexe em livro nenhum, e aprová-la cria os nós e as questões *a revisar*.
Guarda o que o scan propôs ao lado do que a pessoa corrigiu.
_Avoid_: sugestão, rascunho, importação, resultado do OCR

**Diagnóstico do item** (`Diagnostic`):
O veredito do scan sobre um elemento da proposta, com o motivo junto: **completo**, **suspeito**,
**incompleto** ou **sem evidência** — no código, `complete`, `suspicious`, `incomplete` e
`insufficient_evidence`, que a tela diz em português. Diz o estado *e* por quê — "falta a alternativa D", "tem a
questão 07 dentro" —, e é por ele que a revisão se ordena. Diferente da **confiança**, que é um
número para ordenar; o diagnóstico é uma frase para decidir.
_Avoid_: diagnóstico (sem qualificar; confunde com a tela), erro, validação (é da questão)

**Confiança**:
De 0 a 1, quanto o scan acredita no que propôs, em partes: padrão, tipografia, layout,
continuidade e semântica. Serve para **ordenar** a revisão e para o portão do aceite automático,
não para fingir precisão. Baixa confiança nunca é escondida.
_Avoid_: certeza, probabilidade, score

**Perfil de captura**:
As regras que dizem ao scan como um livro é organizado: como uma questão começa, como se
reconhece um capítulo, onde a teoria acaba e os exercícios começam. Uma prova de concurso, uma
prova do ENEM e um livro-texto têm perfis diferentes. Os perfis vivem no **código**, com nome e
versão — são comportamento, não configuração ([ADR 0007](docs/adr/0007-o-perfil-de-captura-e-codigo.md))
—, e o livro lembra qual usa. Cada perfil sabe se **pontuar** num documento, e é dessa nota que
saem a sugestão de qual usar e o aviso de que se usou o errado.
_Avoid_: perfil (sem qualificar; confunde com Perfil LaTeX), template de scan, preset, plugin
(é o mecanismo, não o conceito)

**Zona** (de um documento):
Um trecho de páginas com regra própria dentro do mesmo livro. Um volume do *Fundamentos* tem
quatro: o corpo, o gabarito dos exercícios, as questões de vestibulares e o gabarito delas. A
zona diz duas coisas ao scan — **o que ignorar** (gabarito não tem estrutura, tem respostas) e
**que tipo de questão nasce ali** ([ADR 0009](docs/adr/0009-a-zona-do-documento.md)). Quem não
declara zona vê o livro como uma zona só.
_Avoid_: região (é a âncora de um item), seção (é um tipo de nó), parte (idem)

**Retrato do perfil** (`CaptureProfileSnapshot`):
O punhado de dados que a execução guarda do perfil no dia da varredura: rótulo, tipos e tipo
padrão de questão. É o que mantém a proposta legível e **aprovável** depois que o perfil sai do
código ([ADR 0008](docs/adr/0008-perfil-que-sai-do-registro.md)). Não guarda comportamento, e por
isso **editar** a proposta continua exigindo o perfil registrado.
_Avoid_: snapshot (em texto de tela), cópia do perfil, cache

**Mobília**:
O que se repete nas páginas sem ser conteúdo: cabeçalho corrido, número de página, nome do
livro, código de barras, marca d'água. O scan a reconhece pela repetição e a deixa de fora.
_Avoid_: cabeçalho e rodapé (é só parte dela), ruído

**Aceitar** (um item da proposta):
Dizer que um elemento da proposta de scan pode entrar no acervo. Não muda livro nenhum; quem
muda é a aprovação. O scan pode **sugerir** itens de confiança alta, que a pessoa aceita em lote.
_Avoid_: aprovar (é o passo seguinte), confirmar

**Aprovar** (a proposta):
Levar para o acervo os itens aceitos da proposta de scan — e, em lote, os sugeridos —, sob um nó
de destino. É o único caminho da proposta para o acervo, e não cria nada duas vezes.
_Avoid_: importar, publicar, aplicar

**Importação**:
Tudo que uma execução do scan criou no acervo: os nós, as questões, os corpos, as figuras e as
âncoras. É o que se pode apagar de uma vez para começar de novo. O que a execução apenas
**reaproveitou** — um capítulo que já existia e só recebeu corpo — não faz parte dela.
_Avoid_: ingestão (é o upload), aprovação (é o gesto que a cria), scan (é a varredura)

**Reimportar**:
Apagar uma importação e varrer o livro de novo. O que foi criado vai para a lixeira, o que você
editou à mão depois é preservado, e a execução antiga sai com ela. É o gesto de quem está
afinando o perfil de captura e quer o livro inteiro outra vez.
_Avoid_: reprocessar (é de um item só), novo scan (que só refaz a proposta), sincronizar

**A revisar**:
Uma questão que uma máquina escreveu — o scan ou o reconhecimento — e ninguém leu ainda. Carrega
as âncoras, e o LaTeX é o que a máquina leu até alguém corrigir. **Conferir** é ler contra o PDF e
dizer que está certa; aí ela deixa de estar a revisar. Diferente de rascunho, que é trabalho da
pessoa.
_Avoid_: pendente, não validada (é outro eixo), rascunho

**Reconhecimento**:
Transformar um recorte em LaTeX por um modelo de visão. Sempre passa por revisão humana; o
resultado é candidato, não conteúdo. Há reconhecimento matemático e reconhecimento de texto.
_Avoid_: OCR, transcrição (o modelo transcreve, mas o fluxo é reconhecimento)

**Questão completa**:
Reconhecimento que devolve, além do enunciado, o tipo da questão e as alternativas.

**Origem** (aba):
A tela que mostra de onde uma questão veio: asset fonte, página, âncora e recorte.
_Avoid_: proveniência (que é outra coisa — ver abaixo), fonte (é o arquivo)

**Proveniência**:
De que execução do scan um nó do acervo nasceu. É dado, não tela: a coluna que responde "o que
neste livro veio de máquina?" e que permite apagar uma importação inteira sem tocar no que já
existia antes dela ([ADR 0006](docs/adr/0006-a-importacao-e-apagavel.md)). Nó sem proveniência é
nó que nenhum scan criou.
_Avoid_: origem (é a aba), histórico (é o das revisões)

## Edição e render

**Editor**:
O editor de LaTeX da questão, com autocomplete, paleta de símbolos e autosave. Salvar usa
concorrência otimista: quem salva sobre uma versão velha vê o conflito, não perde o texto.

**Preview rápido**:
A visualização imediata do LaTeX na tela, por fórmula, sem compilar. Aproximação, não prova.
_Avoid_: preview (sem qualificar), render

**Render**:
A compilação autoritativa da questão em PDF pelo worker. O que o render mostra é o que sai
impresso. Um **render job** é uma compilação registrada, com cache por hash do conteúdo. Os
**diagnósticos do render** são os erros e avisos que o log da compilação aponta, com a linha.
_Avoid_: compilação (fora de documentação técnica), preview

**Perfil LaTeX**:
Um preâmbulo e opções de compilação nomeados. O perfil de compatibilidade com o legado é o que
compila o acervo antigo sem alteração.
_Avoid_: template (é outra coisa), preâmbulo (é uma parte do perfil)

**Tipo de questão**:
Escolha simples, múltipla escolha ou discursiva. Cada tipo sabe montar o seu próprio LaTeX e
validar o seu próprio gabarito. O tipo pode mudar sem perder conteúdo.
_Avoid_: formato, categoria, modalidade

**Saída de professor**:
O render de uma questão com gabarito e resolução, em contraste com a saída de aluno.

## Agente e histórico

**Agente**:
O assistente de IA do painel lateral. Age sobre o contexto que a pessoa colocou lá e, quando
pesquisa, sobre o que a biblioteca alcança; e só propõe: nada muda sem aprovação.
_Avoid_: assistente, copiloto, IA (genérico), pesquisador (a pesquisa é uma habilidade dele, não
outro personagem)

**Pesquisa na biblioteca**:
Perguntar ao agente sobre o conteúdo de uma biblioteca e receber uma resposta escrita só com o
que ela contém, cada afirmação citando o trecho de onde veio, ou "não achei" quando ela não
cobre. Vê o mesmo que a estante: os livros de origem, os compartilhados com ela e os das
bibliotecas que inclui. Também chega pelo servidor MCP.
_Avoid_: busca (é a procura por palavra na árvore e na lista de questões), RAG, chat

**Índice da biblioteca**:
O que a pesquisa na biblioteca consulta: todo o conteúdo que a biblioteca alcança, partido em
trechos, cada um com o tipo (teoria, exemplo, item de teoria, enunciado, resolução, resposta) e o
lugar de onde veio (livro, nó, página). Acompanha as revisões: o trecho de uma questão corrigida é
o texto corrigido. É derivado do acervo: pode ser apagado e refeito, não entra no backup do acervo
nem no `.lbb` (o destino refaz o seu).
_Avoid_: base vetorial, embeddings (são como ele é feito, não o que ele é)

**Citação**:
A marca, numa resposta da pesquisa, que leva ao trecho que a sustenta: o nó no app e a imagem
daquele pedaço da página do livro.
_Avoid_: fonte, referência, nota

**Material de estudo**:
O que o agente gera de um assunto, de um capítulo ou de uma biblioteca inteira, só com o que a
biblioteca contém e com citações: **guia de estudo** (conceitos, fórmulas-chave e questões do
acervo para praticar), **perguntas frequentes**, **mapa mental** (os conceitos e como se ligam,
levando aos nós) e **resumo em áudio** (narração em português para ouvir). Fica guardado na
biblioteca, com a data e as citações; quando um trecho citado é revisado, ganha o selo **fontes
mudaram** e pode ser gerado de novo.
_Avoid_: resumo (sozinho), notebook, relatório

**Instruções da biblioteca**:
O texto que o dono escreve para orientar a pesquisa numa biblioteca — como tratar as questões
dela, que notação usar, que sinônimos do assunto valem ("restrição orçamentária" = "reta de
orçamento"). É o que faz a pesquisa na ANPEC diferente da pesquisa no Cálculo.
_Avoid_: prompt, persona, configuração do pesquisador

**Pergunta-ouro**:
Uma pergunta real sobre uma biblioteca, aprovada pelo dono, com os trechos que a resposta deve
citar (ou com "não achei", quando a biblioteca não cobre). O conjunto delas é a régua da
pesquisa: toda troca de modelo ou de índice passa por ela.
_Avoid_: teste, benchmark, exemplo

**Modo do agente**:
O que o agente está fazendo: perguntar (ASK), revisar (REVIEW), corrigir LaTeX (FIX_LATEX),
enriquecer metadados (ENRICH) ou estruturar (STRUCTURE).

**Patch**:
Uma proposta de mudança do agente sobre campos permitidos de uma questão, mostrada como diff e
aprovada linha a linha. Aplicar um patch grava uma revisão na mesma transação.
_Avoid_: sugestão, edição automática

**Execução do agente** (`AgentRun`):
O registro de um turno do agente, guardado para auditoria: o que foi pedido, o que ele
respondeu, o que foi aplicado.

**Revisão** (`Revision`):
O estado de uma questão, ou do corpo de um nó, antes de uma mudança, numerado por entidade. O
**Histórico** é a linha do tempo das revisões, com diff e restauração. Quem numera e guarda é o
módulo `revisions`; o formato do estado é do dono da entidade.
_Avoid_: versão, snapshot, backup

## Conexões de IA

**Servidor MCP**:
A porta do app (`/api/mcp`) por onde um assistente de fora — o claude.ai, o Claude Code — consulta
o acervo, monta provas, edita questões e percorre as filas de revisão. Diferente do **agente**, que
vive no painel lateral e só propõe: quem chega pelo servidor MCP **grava**, e o que ele grava tem de
poder ser desfeito pelo app (histórico, lixeira). Nunca varre, importa nem apaga de vez.
_Avoid_: API da IA, integração, plugin

**Conexão de IA** (`Grant`):
A autorização que o dono deu a um aplicativo para usar o servidor MCP. Nasce do clique em Permitir,
aparece na tela *Conexões de IA* com o app, a data e o último uso, e acaba quando é revogada. Os
tokens dela são guardados só como hash e conferidos no banco a cada pedido.
_Avoid_: sessão, login, chave de API, integração

**Consentimento**:
A tela do app (`/oauth/autorizar`) em que o dono vê qual aplicativo pede acesso e o que ele poderá
fazer, e clica em Permitir ou Negar. Fica atrás da senha do site; é o **único** lugar onde um código
de autorização nasce.
_Avoid_: login, autorização (sozinha, ambígua com o protocolo)

**Aplicativo cliente** (`OAuthClient`):
O programa que pede acesso — o claude.ai, o Claude Code. Registra-se sozinho (registro dinâmico) ou
por um documento de metadados no endereço dele; nunca tem segredo, e o que o protege é o PKCE e o
consentimento. O nome que ele escolhe é o que a tela mostra, por isso se confere.
_Avoid_: usuário, conta

**Endereço público** (`PUBLIC_BASE_URL`):
A origem pela qual o mundo alcança o app (https://lbr.chicofigueiredo.com.br). O proxy reescreve o
`Host`, então o app não a deduz do pedido: ela vem da configuração e alimenta os metadados do
OAuth, os redirects e os links que as ferramentas devolvem.

**Fila de revisão**:
Uma etiqueta que uma máquina (a varredura, a correção de subquestões) pôs numa questão que deixou em
dúvida: `resolucao-revisar`, `captura-revisar`, `subquestoes-revisar`. Revisar é conferir o texto
com a **imagem do trecho do livro** e tirar a etiqueta (*marcar como revisada*).
_Avoid_: pendência, inbox

## Avaliações

**Avaliação** (`Assessment`):
Uma prova montada a partir das questões de uma biblioteca, organizada em seções.
_Avoid_: prova (em identificadores), exame, lista

**Variante**:
Uma versão embaralhada de uma avaliação, gerada por uma semente. A mesma semente reproduz a
mesma variante, byte a byte.
_Avoid_: versão, tipo de prova

**Mapa de letras**:
A correspondência, por variante, entre cada alternativa e a letra com que ela apareceu. É o que
permite corrigir uma variante sabendo o gabarito original.

**Modelo de documento** (`DocumentTemplate`):
A aparência de uma avaliação exportada, para um público: aluno, professor ou gabarito.
_Avoid_: template (em texto de tela), layout

## Legado e portabilidade

**Legado**:
O aplicativo WPF anterior e o seu acervo em arquivos `.knowchico`. É especificação executável e
patrimônio a preservar, não dependência.
_Avoid_: sistema antigo, KnowChico (nome do produto, não do conceito)

**Importação do legado**:
Ler uma biblioteca `.knowchico` e escrevê-la como biblioteca do novo produto, guardando os
identificadores originais para auditoria e idempotência. Roda quantas vezes for preciso sem
duplicar.
_Avoid_: migração, conversão

**Arquivo portátil** (`.lbb`):
Um zip autocontido e versionado com uma biblioteca inteira ou com um livro só, com dados e
assets. Serve à exportação manual e ao backup, pelo mesmo caminho. O de uma biblioteca leva só os
livros de que ela é a origem; os livros compartilhados com ela e as bibliotecas que ela inclui vão
como referência, refeita no destino quando o livro ou a biblioteca existe lá. O de um livro pode
levar junto o resolucionário vinculado.
_Avoid_: export, dump, backup (quando se refere ao formato)

**Catálogo do Calibre**:
A biblioteca de livros do Calibre na máquina da pessoa, lida como fonte de livros para o acervo.
Dali se **importa**, criando um livro novo com capa e PDF, ou se **anexa**, dando o PDF a um
livro que já existe. Nunca escreve de volta no Calibre, e o livro importado não fica preso a ele:
o Calibre é uma origem, não um dono.

**Diagnóstico do app**:
A tela que diz se o app está inteiro: banco, storage, worker de render, modelo de IA, TeX do
host, último backup. Qualificar é obrigatório: sem "do app" ou "do item", **diagnóstico** é
ambíguo, e as duas acepções aparecem no mesmo dia de trabalho.
_Avoid_: health check (em texto de tela), status, diagnóstico (sem qualificar)

## Math Derive

**Math Derive**:
O motor de cálculo do dono, projeto à parte, que avalia expressões, proposições e funções e devolve
a Saída de cada uma. O LatexBookBank o usa para conferir as respostas das questões; o formato das
células é dele.
_Avoid_: CAS, calculadora

**Conferência do Math Derive**:
O recurso do LatexBookBank que monta as células de cada questão, roda no Math Derive e compara a
Saída com a **resposta** da questão (ou com o **gabarito**, na questão de alternativas). Roda em lote
depois da aprovação de uma captura e também no editor, ao abrir a questão.
_Avoid_: plugin, verificação, correção automática

**Causa da divergência**:
O motivo, marcado por uma pessoa, de uma célula não bater com a resposta: **captura** (o texto do
acervo está errado), **errata** (o livro está errado), **transcrição** (a célula foi mal montada) ou
**motor** (o Math Derive não entende ou erra a conta). Um capítulo só segue para o Math Derive quando
toda divergência tem causa. O app pode **sugerir** a causa de uma divergência já conhecida, e um
ajudante pode **propor** uma causa olhando a página do livro, com a justificativa; mas quem a marca é
sempre uma pessoa, uma a uma ou em lote. Cada causa marcada tem um destino: a **captura** corrige o
texto da questão, a **errata** vira Nota de errata, a **transcrição** refaz a célula e o **motor** vira
Caso de Prova no Math Derive.
_Avoid_: erro, falha (sem dizer de quem)

**Nota de errata**:
A marca, numa questão, de que o próprio livro erra a resposta, com o que o certo seria. A resposta do
livro continua como o livro a imprime; a nota fica ao lado dela.
_Avoid_: correção, erro do livro (sem a nota)

**Convenção numérica**:
Como um livro escreve os números: qual sinal separa os decimais e qual separa os milhares. O Larson em
espanhol escreve 2.5 e 10,000; os livros brasileiros, 2,5 e 10.000. É do livro, não da questão, e é
o app quem traduz os números para o Math Derive, nunca a IA.
_Avoid_: formato, locale

**Célula**:
Um passo de cálculo montado a partir de uma questão, na forma que o Math Derive lê: a fórmula como o
livro a escreve e a resposta que o livro dá para ela. Uma questão pode render várias células, uma por
subquestão ou por conta.
_Avoid_: expressão, item

**Célula Conferida**:
A célula cuja Saída do Math Derive bateu com a **resposta** do livro sem ninguém olhar. É evidência
forte, mas não é aceite humano.
_Avoid_: confirmada, validada, aprovada

**Célula Confirmada**:
A célula que uma pessoa aceitou no editor, com o livro aberto, tenha ou não batido com a resposta.
Vale mais que a conferida.
_Avoid_: conferida, revisada

**Acervo de Células**:
O registro central das células do Math Derive, na VPS do dono (`acervo.chicofigueiredo.com.br`). O LBB
envia a ele cada Célula Conferida e cada Célula Confirmada, por uma **fila de saída** no banco: sem rede,
a célula fica pendente e vai depois, e o pedido é idempotente. O acervo registra; quem manda é o
notebook no repositório do Math Derive. O livro só é enviado se estiver no `publicacoes.json` do Math
Derive.
_Avoid_: banco do Math Derive, nuvem

**Notebook de Capítulo**:
O notebook de um capítulo de livro, no formato do Math Derive e no repositório dele: a teoria do capítulo,
com as fórmulas dela testadas, e uma célula para cada conta das questões, com a Saída e a resposta do
livro. O padrão é o do FME. O LBB o gera e o envia ao Math Derive, e o capítulo só é enviado quando toda
divergência tem causa.
_Avoid_: caderno, ipynb, relatório

**Revisão de fórmulas**:
O trabalho de passar cada livro do acervo, do mais recente ao mais antigo, para Notebooks de Capítulo e
pela Conferência do Math Derive, até toda divergência ter causa. Revisa os dois produtos ao mesmo tempo:
a divergência de captura aponta erro do LBB, e a de motor aponta lacuna do Math Derive. Questão sem conta
fica marcada **sem fórmula** e não vira célula; um livro só com elas não ganha notebook.
_Avoid_: auditoria, validação, verificação

**Painel do Math Derive**:
A área, na questão aberta no editor, que mostra as células da questão e a Saída de cada uma, e onde uma
pessoa confirma a célula ou marca a causa da divergência.
_Avoid_: plugin, aba do Math Derive

**Pop-up do Math Derive**:
O que abre ao clicar numa fórmula, no editor ou na leitura: a célula daquela fórmula e a Saída, para
rodar, editar e rodar de novo e, se a pessoa quiser, guardar como Célula Confirmada ou marcar a causa. O
motor roda no navegador.
_Avoid_: plugin, calculadora
