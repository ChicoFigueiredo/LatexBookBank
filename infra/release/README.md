# Release de produção do LatexBookBank

O site (https://lbr.chicofigueiredo.com.br) serve uma **release de produção** — `next build`
+ `next start`, otimizada — e não o dev server. Ela roda como serviço de usuário do systemd
(`lbr-app`), sempre de prontidão, e usa **os mesmos dados do dev server**: o mesmo banco
SQLite e o mesmo storage, por caminho absoluto.

```
~/.local/share/latexbookbank/releases/
  20261205-2210-ab12cd3/     uma release: código exportado do git + node_modules + .next
  20261206-0930-ef45a67/     outra, mais nova
  current -> 20261206-0930-ef45a67      o que o lbr-app roda (troca atômica)

/mnt/d/Chico/LatexBookBank/apps/web/        (os DADOS — nunca copiados)
  .env.local                                 segredos e endereços (a release os lê daqui)
  data/latexbookbank.db, data/storage/       o banco e os arquivos
```

| Arquivo        | O quê                                                                       |
| -------------- | --------------------------------------------------------------------------- |
| `config.sh`    | repositório, pasta das releases, portas (28090 prod, 28091 ensaio), dados   |
| `publicar.sh`  | exporta, instala, builda, testa, vira a `current`, reinicia o `lbr-app`     |
| `voltar.sh`    | aponta a `current` para a release anterior e reinicia o `lbr-app`           |
| `gerar-env.mjs`| gera o `.env.production.local` da release (usado pelo `publicar.sh`)        |

## Publicar

```bash
cd infra/release
./publicar.sh                  # HEAD do repositório principal
./publicar.sh minha-branch     # branch, tag ou sha
./publicar.sh --sem-reiniciar  # constrói e vira a current, sem tocar no serviço
REPO=/caminho/de/um/worktree ./publicar.sh HEAD
```

O que faz, nesta ordem (e para na primeira falha, sem tocar na `current`):

1. `git archive` do commit para `releases/<AAAAmmdd-HHMM>-<sha7>` (só o que está **commitado**:
   alteração não commitada não entra na release).
2. `bun install --frozen-lockfile` (Node e bun do `mise.toml`). O `@chicofigueiredo/math-derive-wasm`
   é privado, no GitHub Packages: precisa de um token com `read:packages` em `NODE_AUTH_TOKEN`; sem a
   variável, o script usa o `gh auth token`.
3. Gera `apps/web/.env.production.local` (modo 600) a partir do `.env.local` (e `.env`) de
   `DADOS`, trocando `DATABASE_URL`, `STORAGE_ROOT` e **qualquer** outro valor que seja caminho
   relativo (`./…`, `file:./…`, ou chave terminada em `_ROOT/_DIR/_PATH/_FILE/_DESTINATION/CORPUS`)
   por caminho absoluto dentro de `DADOS`. Confere que o banco e o storage existem. Não imprime
   valores.
4. `prisma generate` (o cliente do Prisma não vai no git) e `next build`.
5. **Teste de fumaça**: sobe `next start` na 28091, faz só `GET /` e `GET /api/libraries`,
   derruba e confere que a porta ficou livre.
6. Grava `RELEASE` (sha, ref, data), vira `current` por link temporário + `mv -T` (atômico) e,
   se o serviço existir, estiver ativo **e for o da release** (porta 28090), reinicia e espera
   HTTP 200. Se a unidade instalada ainda for a do dev server, avisa e **não** reinicia. Apaga
   as releases além das 3 últimas — nunca a `current` nem a anterior a ela.

Quando uma construção falha, a pasta fica em `<nome>.falhou` para inspeção e some na próxima
publicação.

## Quando publicar de novo

- **Depois de cada mudança de código que se queira no site.** A release é uma fotografia do
  commit: nada do que se edita no repositório aparece no site até o próximo `publicar.sh`. O dev
  server (28080) continua refletindo o código ao vivo, para desenvolver.
- **Depois de uma migração de banco.** O cliente do Prisma da release é o do commit dela. Migre
  o banco (`prisma migrate`, no fluxo de sempre) e publique de novo; enquanto isso, uma release
  antiga contra um schema novo pode falhar. Ordem segura: publicar a release que entende o schema
  novo e migrar logo em seguida, ou aplicar só migrações aditivas.
- **Depois de mudar o `.env.local`** (um endereço, um modelo de IA). O `.env.production.local`
  da release é uma cópia feita na publicação; só reiniciar o `lbr-app` não a atualiza.

## Voltar

```bash
./voltar.sh                  # anterior à current; rodar de novo volta mais uma
./voltar.sh --sem-reiniciar
```

Só troca o link e reinicia o serviço; não apaga nada. Voltar o **código** não desfaz uma
migração de banco já aplicada.

## Dois processos no mesmo SQLite

O dev server (28080) e a release (28090) abrem o **mesmo arquivo** `latexbookbank.db`, em modo de
rollback journal (não WAL). Na prática:

- **Leituras curtas convivem.** Abrir telas nos dois ao mesmo tempo é seguro.
- **Escritas se serializam**: quem escreve segura o arquivo por instantes e o outro espera ou
  recebe `database is locked` (o Prisma reporta como P1008/P2028), que a tela mostra como erro
  passageiro.
- **Varreduras longas devem rodar numa instância só por vez.** Elas escrevem o tempo todo e
  trancariam o outro processo por minutos. O executor de varredura vive na memória de cada
  processo: o outro não o enxerga. Por isso o **"Retomar" recusa** (HTTP 409, "esta varredura está
  rodando em outro processo do app…") uma execução em andamento com batimento recente que não
  roda no processo atual. Retomar só funciona se o último batimento tiver mais de 90 s, ou for
  anterior ao início do processo — ou se a execução falhou ou foi cancelada.
- Ferramentas de linha de comando abertas no banco (`sqlite3`) travam o app; evite com os dois
  processos de pé.

Regra prática: **varra no dev server ou no site, nunca nos dois ao mesmo tempo**.

## Diagnóstico

```bash
systemctl --user status lbr-app
journalctl --user -u lbr-app -n 50
readlink -f ~/.local/share/latexbookbank/releases/current
cat ~/.local/share/latexbookbank/releases/current/RELEASE
../remote/verificar.sh          # a corrente inteira, elo por elo
```

Cada release tem `build.log` (a saída do build) e `fumaca.log` (a do teste de fumaça).
