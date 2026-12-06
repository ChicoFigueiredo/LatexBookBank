# Acesso remoto ao LatexBookBank

Como **https://lbr.chicofigueiredo.com.br** existe, e como refazer isso do zero.

O app continua rodando só na máquina de casa — agora como **release de produção**
(`next build` + `next start`, porta 28090, em `../release`) —, e o acervo, o banco e os
PDFs ficam aqui. O dev server da 28080 é só para desenvolver localmente e **não** fica
atrás do túnel; os dois usam o mesmo banco e o mesmo storage. Nada é copiado para servidor
nenhum. O que existe lá fora é um cano com TLS e senha na ponta, igual ao do
focus-scrap e do calibre.

```
navegador ──HTTPS──▶ Caddy na VPS ──▶ 127.0.0.1:17792 (ponta do túnel)
                     (TLS + senha                    ▲
                      + 403 nas rotas                │ túnel SSH reverso
                      destrutivas)      casa ── ssh -R ┘   (lbr-tunel.service)
                                          │
                                          └─ release (next start) em 127.0.0.1:28090 (lbr-app.service)
```

Quem disca é o PC de casa, saindo pela porta 22: não há porta aberta no
roteador nem IP fixo. **PC desligado ou suspenso, ou app parado = 502**, e o
Caddy mostra uma página "fora do ar" em vez do erro cru.

## As portas

| Onde           | Porta     | Quem                                                     |
| -------------- | --------- | -------------------------------------------------------- |
| VPS, loopback  | **17792** | ponta do túnel (`tunel-lbr`); o Caddy faz proxy para ela |
| casa, loopback | **28090** | a release de produção (`next start`, `lbr-app.service`) |
| casa, loopback | 28080     | o dev server (`bun run dev`), só para desenvolver; fora do túnel |
| casa, loopback | 28091     | porta de ensaio do teste de fumaça do `publicar.sh` (efêmera)   |

A 17792 é a primeira livre depois das ocupadas na VPS: 17788 (focus), 17789
(ensinantes), 17790 (calibre), 17791 (mídia do Hub) e 21985 (ia-monitor). O
passo 2 recusa seguir se algum site do Caddy já aponta para ela. Mudar a porta:
`PORTA_VPS` em `config.sh` **e** o `reverse_proxy` em
`../caddy/lbr.chicofigueiredo.com.br.caddy`, depois passos 2, 3 e 4 de novo.

## Refazer do zero

Pré-requisitos — na VPS: Caddy no host (instalado pelo repo da VPS, com o
Caddyfile base e seus snippets `log`, `senha` e `fora_do_ar`), `apache2-utils`
(só para o hash bcrypt) e OpenSSH 7.9+. No DNS: a zona não tem curinga — o nome
precisa do registro `CNAME("lbr", "@")` no `dns/dnsconfig.js` do repositório da
VPS, aplicado com `bun run dns:push` (o passo 3 confere e para se o nome não
resolver para a VPS). Aqui: systemd de usuário e `mise`.

```bash
cd infra/remote
./1-chave-local.sh      # par de chaves exclusivo do túnel          (só local)
./2-vps-usuario.sh      # usuário 'tunel-lbr' na VPS, sem shell      (VPS)
./3-vps-caddy.sh        # site, senha e página fora-do-ar; valida e recarrega (VPS)
../release/publicar.sh  # constrói a release de produção em ~/.local/share/latexbookbank/releases (casa)
./4-servico-local.sh    # lbr-tunel e lbr-app (a release) no systemd de usuário  (casa)
SENHA='...' ./verificar.sh   # confere a corrente inteira
```

Todos são idempotentes. O passo 3 imprime a senha **uma única vez**.

| Arquivo                                     | O quê                                                                                                                                 |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `config.sh`                                 | domínio, servidor, portas, usuário — a única coisa a editar                                                                           |
| `1-chave-local.sh`                          | gera `~/.ssh/lbr_tunel`                                                                                                               |
| `2-vps-usuario.sh`                          | cria `tunel-lbr` com `restrict,port-forwarding,permitlisten="127.0.0.1:17792"`                                                        |
| `3-vps-caddy.sh`                            | copia o site, grava `/etc/caddy/segredos/lbr.auth`, instala `/var/www/latexbookbank/_fora-do-ar.html`, **valida antes de recarregar** |
| `4-servico-local.sh`                        | escreve e liga `lbr-tunel.service` e `lbr-app.service` (a release, `next start` na 28090)                                             |
| `verificar.sh`                              | diagnóstico elo por elo, só leitura                                                                                                   |
| `../caddy/lbr.chicofigueiredo.com.br.caddy` | o site do Caddy (sem segredo)                                                                                                         |
| `../caddy/_fora-do-ar.html`                 | a página do 502/503/504                                                                                                               |

## O que é barrado de fora

O site responde **403 antes da senha** (como o calibre) só ao destrutivo em lote:

| Método   | Caminho                                           | O que faria                    |
| -------- | ------------------------------------------------- | ------------------------------ |
| `DELETE` | `/api/libraries/{id}`                             | apagar biblioteca              |
| `DELETE` | `/api/publications/{id}`                          | apagar livro                   |
| `DELETE` | `/api/scans/{id}/import`                          | apagar a importação de um scan |
| `DELETE` | `/api/trash`                                      | esvaziar a lixeira             |
| `POST`   | `/api/workspaces/import`                          | importar/restaurar `.lbb`      |
| `POST`   | `/api/catalog/import`, `/import-batch`, `/attach` | importar do Calibre            |

Continua liberado: ler, editar, mandar PDF, compilar, varrer, e as exclusões que
vão para a lixeira e se desfazem (nó da árvore, questão, alternativa, etiqueta,
prova). Por decisão, também ficam abertos `GET /api/workspaces/export` (só lê) e
`POST /api/catalog` (só lista o catálogo, que o servidor cerca em
`CALIBRE_LIBRARY_ROOT`). Também há um 403 para caminhos com `/./` e `/../`: o
Next os normaliza, e sem isso `DELETE /api/x/../trash` passaria pela regra.

Ao mexer na lista, os ids são `[^/]+` e a regra é método + caminho exato; **não**
bloqueie `/api/publications/{id}/nodes/...` (é edição normal).

## O `proxy.ts` e por que o Caddy reescreve Host e Origin

O `apps/web/proxy.ts` (SEC-01) recusa todo `Host` que não seja `localhost` e toda
escrita cujo `Origin` não seja o do próprio `Host`. Pelo túnel o navegador fala
com `lbr.chicofigueiredo.com.br`, e as duas travas barrariam o app inteiro. O
Caddy, **depois da senha**, entrega ao app `Host: 127.0.0.1:28090` e troca o
`Origin` só quando é exatamente `https://lbr.chicofigueiredo.com.br`. Origin de
outro site passa como veio e o `proxy.ts` continua recusando: o CSRF segue
barrado, e o código do app não foi afrouxado. O `verificar.sh` prova os dois
lados (Origin do site passa; `evil.example` leva 403).

O `allowedDevOrigins` do `next.config.ts` só vale em `next dev` (recursos `/_next/*`
e HMR do dev server); na release de produção não entra em jogo.

## Sem rate limit

O site **não** importa o snippet `limite` do Caddyfile base. O Next em dev carrega
dezenas de arquivos por página; 20 req/s com rajada de 60 estoura ao abrir uma
tela, e o 429 alimenta o fail2ban (`caddy-limit`), que bane o IP por 1 h. Força
bruta já é coberta pela senha em bcrypt e pelo `caddy-auth` (que conta 401).

## Serviços locais

`lbr-app.service` roda a **release** (`next start -H 127.0.0.1 -p 28090`, `NODE_ENV=production`)
de `~/.local/share/latexbookbank/releases/current/apps/web`, com o Node do `mise.toml` do
repositório. O banco e o storage moram em `/mnt/d`, que monta depois do systemd: o serviço
espera até 3 min pelo banco e pela `current` em vez de falhar na base do `Restart`. Para
subirem no boot, sem login, o linger tem de estar ligado (o passo 4 confere e avisa):

```bash
sudo loginctl enable-linger $USER
```

**Atualizar o site depois de mudar código**: `../release/publicar.sh` (ver
`../release/README.md`). Ele constrói uma release nova ao lado, testa, vira o link
`current` e reinicia o `lbr-app`; `../release/voltar.sh` desfaz.

**Se o `lbr-app` ainda for o do dev server** (unidade antiga, `bun run dev` na 28080), o
passo 4 o **reinicia** para passar à release — o que derruba esse dev server e qualquer
varredura que ele esteja tocando. Rode-o só com as varreduras terminadas. Um dev server
avulso (terminal seu) não é tocado: ele vive na 28080 e a release na 28090.

**Os dois processos no mesmo banco**: ver "Dois processos" em `../release/README.md`.
Resumindo: leituras curtas convivem; varreduras longas, uma instância por vez (e o
"Retomar" já recusa uma varredura que o outro processo está tocando).

## Diagnóstico

```bash
./verificar.sh                  # elo por elo, com a dica de conserto em cada um
SENHA='...' ./verificar.sh      # inclui as conferências autenticadas

systemctl --user status lbr-tunel lbr-app
journalctl --user -u lbr-tunel -n 50
journalctl --user -u lbr-app -n 50
```

| Sintoma                                        | Quase sempre é                                                                                  |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| **502 com a página "fora do ar"**              | PC suspenso, túnel caído, `lbr-app` parado/reiniciando ou sem release (`current`)               |
| **`remote port forwarding failed` no journal** | sessão antiga do túnel ainda segura a 17792 na VPS; some em ~90 s                               |
| **403 em tudo, com a senha certa**             | o `proxy.ts` recusou o Host: o `header_up Host` do site não está valendo                        |
| **401 que não passa**                          | senha errada — veja abaixo. 10 erros em 10 min dão ban de 1 h (`caddy-auth`)                    |
| **site velho depois de mudar o código**        | a release não foi republicada: `../release/publicar.sh`                                         |

## Trocar a senha

```bash
./3-vps-caddy.sh 'a-senha-nova'   # ou sem argumento, para sortear
MANTER_SENHA=1 ./3-vps-caddy.sh   # atualiza só o site (mudou uma regra), mantendo a senha
```

Regrava `/etc/caddy/segredos/lbr.auth` (`usuario hash-bcrypt`) e recarrega o Caddy.
Se a validação falhar, devolve a senha e o site de antes e não recarrega.

## Certificado

O Caddy emite e renova sozinho (HTTP-01), sem agendamento nosso:

```bash
ssh root@ssh.chico-figueiredo.com.br 'journalctl -u caddy --no-pager | grep -i lbr | tail'
```
