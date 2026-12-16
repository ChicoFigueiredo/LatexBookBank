# O livro tem uma biblioteca de origem e aparece em várias; a biblioteca inclui outras

Até aqui a biblioteca era unidade de isolamento: cada livro pertencia a uma só, e as tags, as
imagens e as provas não saíam dela. O dono quer ver o mesmo livro em mais de uma biblioteca (o
Halliday em Física e em Cálculo) e agrupar bibliotecas (Matemática Superior com Cálculo, Álgebra
Linear e EDO), sem cópia: uma correção numa questão vale em todo lugar.

**Decidimos que o livro continua tendo uma única biblioteca de origem, e aparece em outras por
compartilhamento.** A origem é `Publication.workspaceId`, como antes. Ela guarda as imagens (a chave
de storage leva o id dela), os scans, os renders, e só ela, apagada, levaria o livro junto. Cada
compartilhamento é uma linha em `publication_shares`. **E uma biblioteca pode incluir outras**, por
linhas em `workspace_inclusions`. A que inclui mostra tudo o que a incluída mostra, inclusive o que
esta compartilha e inclui. Uma biblioteca pode ser incluída por várias, e o laço é recusado.

O alcance de uma biblioteca é ela mais todas as que se alcançam descendo pelas inclusões. Um livro
aparece nela quando a origem dele **ou** um compartilhamento dele cai no alcance. Esse critério é
um só (`publicationsInReachWhere`), e a estante, a busca, a montagem de prova e as tags o usam.

## Considered options

**Muitos-para-muitos sem dono**, com o livro igual em todas as bibliotecas e apagado só ao sair da
última. Rejeitada. Exigiria tirar das bibliotecas as tags, as imagens, os scans e os renders, que
hoje têm `workspaceId`. O prefixo de storage, que é a garantia de isolamento em disco, deixaria de
ter dono. A migração seria grande por um caso que a origem resolve.

**Copiar o livro para a outra biblioteca.** Rejeitada como compartilhamento: são duas cópias que
divergem na primeira correção. Copiar continua sendo outra operação (o `.lbb` de um livro).

**Sub-biblioteca como pasta, com um pai só.** Rejeitada. A EDO não poderia estar ao mesmo tempo em
Matemática Superior e em Física-Matemática. A inclusão com vários pais é o mesmo mecanismo do
compartilhamento, aplicado à biblioteca inteira.

**Resolver o alcance com uma CTE recursiva no banco.** Rejeitada por ora. A tabela de inclusões tem
dezenas de linhas, carregá-la e resolver em memória (`reachOf`) é simples, e a função pura é
testável sem banco.

## Consequences

- **Tags por biblioteca, também no livro compartilhado.** Cada biblioteca vê e põe só as próprias
  tags. O livro aberto de outra biblioteca leva `?biblioteca=<slug>` na URL, e a rota de tags
  aceita `?workspaceId=` só depois de conferir que a questão aparece ali.
- **O par anda junto.** Livro e resolucionário ([ADR 0013](0013-o-livro-de-resolucoes-e-fonte.md))
  continuam exigindo a mesma origem. Compartilhar e deixar de compartilhar oferecem levar o par,
  marcado por padrão. Trocar a origem o leva sempre.
- **Trocar a origem copia os arquivos.** Os arquivos do livro e do par vão para a pasta da nova
  origem antes de o banco mudar: fontes, recortes, figuras, renders e o PDF de cada scan. As chaves
  antigas que ninguém mais referencia saem depois, num passo best-effort. A antiga origem passa a
  ver o livro como compartilhado. Um livro do legado cujo `legacyId` já exista na nova origem é
  recusado.
- **Apagar a origem é bloqueado** enquanto ela tiver livro compartilhado ou questão numa prova de
  outra biblioteca (`AssessmentItem` é `RESTRICT`). O diálogo lista os livros e as provas, com link.
- **Na estante de quem não é a origem não aparece "Excluir livro":** dali a exclusão apagaria o
  livro de todas as bibliotecas. No livro compartilhado aparece "Deixar de compartilhar aqui"; no
  que veio por uma incluída, nada.
- **O `.lbb` da biblioteca continua levando só os livros de que ela é a origem.** Os
  compartilhamentos e as inclusões vão como referência (formato v4): os livros compartilhados com
  ela (id, título, ISBN, `legacyUuid` e a biblioteca de origem), as bibliotecas que ela inclui e, em
  cada livro dela, as bibliotecas com que ele é compartilhado. Ao restaurar, cada referência é
  refeita se o destino tiver o livro (pelo id, depois `legacyUuid`, ISBN e título na origem de mesmo
  nome) ou a biblioteca (pelo slug, depois pelo nome). O que não existe lá entra no relatório da
  importação, e nada é inventado. A inclusão que fecharia laço também fica de fora.
- **O `.lbb` de um livro entra numa biblioteca escolhida.** Ele leva o livro e, por padrão, o par;
  as tags que as questões dele usam; o histórico; os arquivos. Não leva provas, modelos nem
  referências, que são da biblioteca. Importado, não cria biblioteca: os livros nascem na escolhida,
  e as tags se juntam às dela pelo nome. As colisões seguem a regra de sempre: o conflito aparece, e
  sem o aceite nada é gravado; aceito, o livro entra como cópia. O manifesto diz o escopo
  (`workspace` ou `book`). O `.lbb` de biblioteca não entra dentro de outra, e o de livro não vira
  biblioteca.
- **O formato sobe para a v4, e a v3 continua abrindo.** Um app que só conhecesse a v3 leria o
  `.lbb` de livro como biblioteca nova, e isso é a restauração plausível e errada que a regra do
  formato recusa. A v3 lê como biblioteca sem referências: é o backup de antes.
- **A contagem de livros dos cards em `/bibliotecas` é a dos livros de origem;** a estante mostra
  todos, com selo. O card de quem inclui diz "inclui Cálculo, EDO".
