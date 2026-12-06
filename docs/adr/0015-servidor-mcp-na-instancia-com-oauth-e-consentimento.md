# O app é servidor MCP, e o OAuth pede o consentimento do dono atrás da senha do site

O dono quer usar o banco de questões pelo claude.ai e pelo Claude Code: buscar, montar provas,
corrigir e percorrer as filas de revisão conversando. O app roda em casa; chega à internet por
https://lbr.chicofigueiredo.com.br (Caddy na VPS, túnel até a máquina). **Decidimos que o próprio
app é o servidor MCP**, em `/api/mcp` (Streamable HTTP sem sessão, uma instância do servidor por
pedido, respostas em JSON simples), no processo que já tem o banco, o storage e o compilador. Não
há segundo serviço, segundo banco nem cópia dos dados.

## A autenticação: OAuth 2.1, com o consentimento atrás da senha do Caddy

O LBR não tem usuários nem login: quem protege o site é o basic auth do Caddy. O claude.ai só fala
OAuth (registro dinâmico de cliente, ou documento de metadados), então o app é também servidor de
autorização. **A diferença para os outros servidores MCP do dono (Amigo Oculto, Trellock) é onde
mora o "login": aqui não existe um. O consentimento é uma página do app atrás da senha do Caddy**,
onde o dono vê o nome do aplicativo e o que ele poderá fazer, e clica em Permitir ou Negar.

Três grupos de caminho, e é o que o Caddy precisa saber:

- **atrás da senha** (tudo o que já era): o site, `/oauth/autorizar` (a tela), `/oauth/autorizar/decidir`
  (o clique), `/conexoes-ia` (a tela de gestão) e `/api/ai-connections`;
- **fora da senha, protegidos pelos próprios tokens**: `/api/mcp` (e `/api/mcp/*`), `/api/oauth/*`
  (`token`, `register`, `revoke`) e `/.well-known/*`;
- **nenhum caminho aberto emite credencial.** O código de autorização nasce **apenas** no POST de
  `/oauth/autorizar/decidir` (`decideAuthorization`). `/api/oauth/token` só **troca** um código que
  já existe. O teste `mcp-routes` fixa que `app/api/oauth` tem só `register`, `revoke` e `token`.

O clique é protegido por mais do que a senha:

- um **bilhete HMAC** (cliente, `redirect_uri`, `code_challenge`, `state`, `resource`, 15 min)
  amarra o clique à tela que o app abriu — trocar o PKCE ou o endereço de volta invalida o bilhete;
- `Sec-Fetch-Site` diferente de `same-origin` é recusado, e o `proxy.ts` já barra `Origin` estranho;
- a tela sai com `frame-ancestors 'none'`, `X-Frame-Options: DENY` e `no-store` (clickjacking);
- PKCE **S256 obrigatório**, `redirect_uri` comparado de forma exata ao registrado (só a porta de
  loopback varia, RFC 8252), `state` devolvido, `iss` em toda resposta (RFC 9207), `resource`
  (RFC 8707) precisa ser `/api/mcp`;
- código de uso único e curto (5 min): é queimado **antes** das conferências, e reusá-lo derruba a
  conexão que ele abriu.

Tokens: acesso de 1 h; refresh de 90 dias, **rotativo**, com detecção de reuso (apresentar um
refresh já trocado revoga a conexão inteira). Guardam-se só os **hashes** (SHA-256), e **todo token é
conferido no banco a cada pedido**: não há token que valha por conta própria, então revogar vale na
hora. O 401 do MCP é sempre `WWW-Authenticate: Bearer resource_metadata=…`, nunca `Basic` — o
fail2ban da VPS bane por 401 com `Basic realm`. Chave na URL (`?token=`, `?key=`…) é recusada.
`/api/oauth/token` responde 400, e não 401, a cliente desconhecido, pela mesma razão.

Registro: dinâmico (RFC 7591, só clientes públicos, `https` ou loopback, teto de 100 por hora, e os
que nunca conectaram vencem em 7 dias) e por documento de metadados (CIMD). O documento só é lido na
**tela de consentimento**, nunca no `/token`, com `https` na 443, sem IP literal, resolvendo o nome
**no momento de conectar** e recusando qualquer endereço que não seja público — a máquina está numa
rede doméstica, e esse fetch não pode alcançá-la.

## `PUBLIC_BASE_URL`

O Caddy reescreve `Host` e `Origin` para o endereço local, então o app não pode deduzir o próprio
endereço público do pedido. **`PUBLIC_BASE_URL`** (só a origem, sem caminho nem barra final) alimenta
os metadados OAuth, o `resource`, o `WWW-Authenticate`, os redirects e os links devolvidos pelas
ferramentas. Sem ela, o app usa `http://127.0.0.1:28080` (o local) e a tela de Conexões de IA avisa;
o claude.ai precisa de `https://lbr.chicofigueiredo.com.br`. Os metadados respondem em todas as URLs
que os clientes sondam: `/.well-known/{oauth-protected-resource,oauth-authorization-server,openid-configuration}`,
cada uma com e sem o sufixo `/api/mcp`, e `/api/mcp/.well-known/*`.

## Os poderes (e o que ficou de fora)

Ferramentas em português, enxutas, **sempre por casos de uso dos módulos** — nunca Prisma cru:

1. **Consultar** — `listar_bibliotecas`, `listar_livros`, `ver_arvore_do_livro`, `buscar_questoes`
   (texto, biblioteca, livro, capítulo, tipo, etiquetas), `ver_questao` (com subquestões e origem).
2. **Montar listas e provas** — `listar_provas`, `criar_prova`, `ver_prova`,
   `adicionar_questao_na_prova`, `remover_questao_da_prova`, `mover_questao_na_prova`; devolvem o link
   da prova no site.
3. **Editar questões** — `editar_questao` (enunciado, alternativas por id, resposta, resolução,
   complemento, etiquetas, metadados) e `apagar_questao` (só lixeira).
4. **Filas de revisão** — `listar_fila_de_revisao`, `ver_questao_para_revisar` (texto **e a imagem do
   trecho do livro**), `marcar_como_revisada` (tira a etiqueta).

A edição entra pelo mesmo `applyQuestionPatch` do agente interno: a revisão do estado anterior é
gravada na mesma transação (o histórico vale), as regras de gabarito por tipo valem, a questão é
revalidada depois. **O LaTeX novo é compilado antes de gravar**, e texto que não compila não grava
nada (a resposta traz os erros do compilador). Apagar manda o nó e a descendência para a lixeira, de
onde se restaura no app.

**Ficou de fora, de propósito:** varredura (scan) e OCR; importar; exclusão definitiva e esvaziar a
lixeira; apagar livro ou biblioteca; apagar prova (as variantes sorteadas são o gabarito de uma prova
talvez já impressa); compilar o PDF de uma prova (não há serviço de aplicação para isso — o link leva
à tela que gera as versões). O que a IA faz de errado tem de ser desfazível pelo app.

## Considered options

**Chave de API na URL ou em cabeçalho fixo, como o Amigo Oculto começou.** Rejeitada: o claude.ai
conecta por OAuth, e uma chave longa no corpo de uma URL de conector vai para log e histórico.

**Pôr o consentimento atrás de um login próprio do app.** Rejeitada: o app não tem usuários, e
inventar um login só para isto seria uma segunda senha ao lado da do Caddy. A senha do Caddy já
distingue o dono; o consentimento só precisa **provar que foi ele quem clicou**.

**Abrir `/oauth/autorizar` fora da senha.** Rejeitada: qualquer um que alcançasse a tela poderia
emitir um código. O que fica aberto é só o que se protege sozinho por token.

**Um servidor MCP à parte, falando com o app por HTTP.** Rejeitada: duplicaria o acesso ao banco e ao
storage, e a edição precisaria reimplementar as regras que os casos de uso já têm.

**Tokens JWT autocontidos.** Rejeitada: revogar não valeria na hora. Cada pedido custa uma consulta
a um SQLite local, o que é irrelevante aqui.

## Consequences

Migração `20261205120000_mcp_oauth` (três tabelas, só criações): `oauth_clients`,
`oauth_authorization_codes`, `oauth_grants`. Aplica-se com o `prisma migrate deploy` de sempre.

O dono precisa pôr no Caddy, **fora** do basic auth, exatamente: `/api/mcp`, `/api/mcp/*`,
`/api/oauth/*` e `/.well-known/*`. Esquecer `/.well-known/*` faz o claude.ai não achar o servidor de
autorização; esquecer `/api/oauth/*` faz a troca do código falhar depois do clique.

Reiniciar o app **não derruba** as conexões (os tokens estão no banco), mas invalida a tela de
consentimento aberta (o segredo do bilhete nasce com o processo): o app cliente só pede de novo.

O `proxy.ts` não mudou: pedidos de servidor (sem `Origin`) passam, o POST do consentimento passa com
o `Origin` que o Caddy reescreve, e `Host`/`Origin` de fora seguem barrados. Cliente MCP que roda no
**navegador** (com `Origin` próprio) não é atendido — nem o claude.ai nem o Claude Code são assim.

O `/token` e o `/register` abertos podem ser martelados por quem souber a URL; o `register` tem teto
por hora e limpeza, e nenhum dos dois emite nada que dê acesso sem o clique do dono. O consentimento
mostra o nome que o app escolheu — por isso o aviso, na tela, de que um app registrado sozinho precisa
ser conferido.

A IA edita o acervo de verdade. A rede de proteção é o histórico de revisões (desfazer no app), a
lixeira, a validação do LaTeX antes de gravar e a revogação imediata da conexão.
