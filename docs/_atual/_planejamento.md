# LatexBookBank Web — Planejamento de Execução

> **Documento vivo.** Companheiro obrigatório de [`_checklist.md`](./_checklist.md).
> Origem: [`../prompts/260806-01.LatexBookBank_Web_Especificacao_Mestra.md`](../prompts/260806-01.LatexBookBank_Web_Especificacao_Mestra.md).
>
> **Levantamento:** 2026-08-07
> **Revisão 1:** 2026-08-07 — decisões de plataforma do CEO (§3.4).
> **Revisão 2:** 2026-08-07 — incorporada a
> [primeira auditoria](../prompts/260807-01.Auditoria-Planejamento.e.Checklist.md) (§3.5).
> **Revisão 3:** 2026-08-07 — incorporada a
> [segunda auditoria](../prompts/260807-02.Segunda.Auditoria.md): ajustes de fronteira (§3.6).
> **Parecer:** aprovado com ajustes · 9/10 · **autorizado iniciar a Fase 0** após esta revisão.
> **Escopo aprovado:** Waves A–F. M8/SaaS entra apenas como preparação arquitetural.
> **Modo de execução:** Claude executa fase a fase, com checkpoint humano ao fim de cada fase.
>
> **Direção arquitetural vigente:** **LOCAL-FIRST, CLOUD-READY**.

---

## 1. Sumário executivo

O LatexBookBank Web reconstrói, como aplicação web em TypeScript/Next.js, o produto hoje existente
como aplicativo WPF. O legado não é portado componente a componente: é tratado como especificação
executável e como acervo a ser preservado.

Quatro levantamentos e decisões mudaram materialmente o plano em relação ao que a especificação
mestra assumia:

1. **O acervo legado já é SQLite.** A spec §16 assume um banco SQLite genérico; o repositório
   legado ainda contém arquivos SQL Server. Na prática, a migração para SQLite já aconteceu no
   legado (branch `010-Migrando-SQLLite`), e os dados vivos estão em 13 bancos `.knowchico`
   organizados como bibliotecas estilo Calibre. O SQL Server é legado morto.
2. **O pipeline de render foi validado na máquina alvo, antes de escrever código.** O preâmbulo
   legado completo compila limpo.
3. **Existe um design system pronto e maduro** (Edulingo DS Admin v1), que já implementa a maior
   parte do chrome do workbench que a spec descreve — incluindo as superfícies de IA governável.
   Isso substitui a stack de UI proposta na spec §5.2.
4. **A direção arquitetural é local-first, cloud-ready.** O modo local é produto de primeira
   classe, não ambiente temporário: Next.js + SQLite + `LocalFileStorage` + renderer em Docker +
   IA local, capaz de operar com a internet desligada. O modo cloud futuro troca as
   implementações — PostgreSQL, object storage, mesma imagem do renderer hospedada — sem que as
   regras de negócio saibam qual dos dois está em uso. Isso é provado empiricamente numa fase
   curta (6.5), não presumido.
5. **O acervo real cabe em 109 MB.** O inventário em bytes (§2.10) mostrou que as 13 bibliotecas
   somam 109 MB em 409 arquivos, com menos de 1% recuperável por deduplicação. Isso remove a
   questão de custo de storage da lista de riscos.

O plano resultante tem **26 fases**, cada uma dimensionada para caber em uma sessão de trabalho,
com critérios de aceite verificáveis por comando. *(Eram 19; a Wave G — captura em volume —
acrescentou as Fases 18 e 19 em 2026-09-10, as 20 e 21 em 2026-09-16, e as 22, 23 e 24 em
2026-09-19, ver §3.7.)*

---

## 2. O que foi apurado

Esta seção registra evidências, não suposições. Cada item foi verificado na máquina.

### 2.1 Ambiente de execução

| Item | Estado | Consequência |
|---|---|---|
| Node.js | v24.16.0 | OK |
| pnpm | 10.34.1 | OK |
| TeX Live | 2023/Debian, `pdfTeX 3.141592653-2.6-1.40.25` | **Fallback opcional** — o caminho principal é o renderer em Docker (D27, §19 da 2ª auditoria) |
| `pdftocairo` | 24.02.0 | OK |
| Docker | disponível, ambiente muito povoado | **Dependência principal**: o renderer roda nele. Ver §2.9 (portas) |
| Ollama | rodando, 13 modelos | Desenvolvimento agêntico offline possível |
| Sistema de arquivos | `/mnt/d` é **ext4**, não DrvFs | Sem penalidade de I/O do WSL |

Pacotes LaTeX exigidos pelo legado, todos presentes: `tikz`, `pgfplots`, `siunitx`, `xlop`,
`cancel`, `amsmath`, `standalone`.

### 2.2 Validação empírica do pipeline de render

Compilação real do preâmbulo legado (`LatexRender5/latex-includes.tex`, 37 packages, incluindo
`abntex2cite`, `iwona`, `microtype`), com um documento exercitando `siunitx`, `xlop`, `cancel` e
`tikz`:

```
pdflatex   → exit 0, PDF de 63 KB   ·  2,1 s
pdftocairo → PNG de 21 KB a 150 DPI ·  0,26 s
```

**Interpretação.** O mockup da spec §4 exibe "Render 184 ms". O número real é ~2,4 s ponta a
ponta. Isso não invalida nada — ao contrário, confirma que fast preview, render assíncrono, cache
por content hash e coalescing são requisitos de usabilidade, não otimizações opcionais.

Abre também uma otimização que a spec não previu: **pré-compilar o preâmbulo** com
`mylatexformat`, gerando um `.fmt`. Preâmbulos pesados como este tipicamente caem para ~0,4 s.
Planejado na Fase 6 como tarefa medida, com número antes/depois registrado.

### 2.3 O acervo legado real

Localização: `/mnt/t/KnowChico/`. Organização estilo Calibre — cada pasta é uma **biblioteca**
com um banco SQLite próprio e pastas de assets por publicação.

```
<Biblioteca>/
├─ <nome>.knowchico              ← SQLite (WAL); nome varia por biblioteca
├─ pub0000000001/
│  ├─ cover.jpg
│  ├─ <Título>.detail.json
│  └─ idQuestion<N>/preview.png  ← CACHE de render, não conteúdo
└─ pub0000000002/…
```

O registro das bibliotecas fica em `padrao.knowchicoconfig` (tabela `BibliotecasKnowChicos`:
`IdBiblio`, `Name`, `PathFolder`, `MetadataFile`, `UltimoAcesso`).

> Esta estrutura — um banco por biblioteca mais uma pasta de assets — é conceitualmente a mesma
> coisa que o formato de intercâmbio `.lbb` definido em §7. O legado já resolveu portabilidade
> desse jeito; o produto novo formaliza a ideia num único arquivo zip.

**Volume total: 13 bibliotecas, 64 publicações, 297 nós, 1.247 alternativas.**

| Biblioteca | Pubs | Nós | Alternativas |
|---|---:|---:|---:|
| Cesgranrio CAIXA | 2 | 230 | 1.060 |
| Português | 1 | 20 | 48 |
| Fundamentos de Matemática Elementar | 3 | 13 | 7 |
| Matemática Financeira | 28 | 9 | 40 |
| ProfMat | 7 | 9 | 45 |
| Cálculo | 5 | 5 | 7 |
| Provas ENEM (antigo) | 2 | 5 | 20 |
| Livros Matemática (antigo) | 2 | 4 | 15 |
| Análise Elon | 13 | 2 | 5 |
| Pré-Cálculo | 1 | 0 | 0 |
| Inglês, Livros/Matemática, Provas/ENEM | 0 | 0 | 0 |

**Ativos de figura** encontrados na árvore, muito além do que a spec previu: 503 PDF, 350 PNG,
318 `gnuplot`, 316 `.table` (séries de dados gnuplot), 227 `.tex`, 211 EPS, 169 PGF, 127 SVG,
81 MD, 48 GeoGebra (`.ggb`), 46 JPG, 32 Asymptote (`.asy`), 30 `.fig`, 25 TpX (`.tpx`),
12 `.knd` (fragmentos de configuração LaTeX).

Estes são **fontes de figura**, não imagens finais. O modelo de `Asset` precisa de tipos que a
spec §8.7 não listou.

### 2.4 Semântica do schema legado — achados que mudam o mapeamento

Sete descobertas concretas, cada uma com consequência direta no importador:

1. **Nós estruturais e questões compartilham a mesma tabela**, distinguidos por sinal do
   `TipoQuestao`: negativos são estrutura, positivos são questão.

   | `TipoQuestao` | Nome | Ocorrências | → `NodeKind` |
   |---:|---|---:|---|
   | -10 | Capítulo | 21 | `CHAPTER` |
   | -9 | Seção | 23 | `SECTION` |
   | -8 | SubSeção | 1 | `SUBSECTION` |
   | -7 | SubSubSeção | 0 | `SUBSECTION` (profundidade pela árvore) |
   | -1 | Grupo de Questões | 17 | `QUESTION_GROUP` |
   | 1 | Discursiva | 5 | `QUESTION` |
   | 2 | 5 Alternativas | 230 | `QUESTION` |
   | 3–7 | V/F, Resolva, CESPE, Múltipla, Somatório | 0 | `QUESTION` (tipos previstos, sem dados) |

   Ou seja: **62 nós estruturais e 235 questões reais**. Os tipos 3–7 existem no vocabulário mas
   nunca foram usados — confirmam a lista da spec §9 sem exigir implementação imediata.

2. **`Ordem` é inutilizável.** Vale `0` em praticamente todas as linhas — há um pai com 59 filhos
   todos em `Ordem = 0`. A ordem real da árvore é a ordem de `IdQuestao` (inserção).
   *Um importador que confiasse em `Ordem` embaralharia o acervo inteiro em silêncio.*
   → O mapper ordena por `IdQuestao` dentro de cada pai e gera `sortKey` fracionário a partir daí.

3. **`Questao_Itens.Marcacao` guarda a letra** (`a`–`e`), exatamente o antipadrão que a spec §8.5
   quer eliminar. → Descartada como identidade; a letra passa a ser projeção de `sortKey`.
   O valor original é preservado em `legacyMarcacao` apenas para auditoria do import.

4. **`Questao.Correta` é vestigial** — vale `0` nas 297 linhas. A fonte de verdade do gabarito é
   `Questao_Itens.Correta`. → O mapper ignora o campo do nível da questão.

5. **A qualidade do gabarito é perfeita.** 230 alternativas marcadas como corretas para
   exatamente 230 questões de múltipla escolha: nenhuma questão sem gabarito, nenhuma com duas
   corretas. → O validador de import deve *afirmar* essa invariante e falhar ruidosamente se ela
   quebrar, em vez de assumi-la silenciosamente.

6. **Escalas divergem da intuição.** `Dificuldade` usa `0, 2, 5, 7, 10`
   (Muito Fácil → Muito Difícil), não 1–5. `Questoes_Numeracao` usa `0` (indo-arábica),
   `13` (romana), `27` (letras). → Ambas viram enums explícitos; a numeração é um campo de
   `DocumentNode` que a spec §8.3 não previu.

7. **`Numeracao_Original` (TEXT) guarda o rótulo original do livro** — valores como `I`, `1`,
   `II`, `6`. É informação editorial insubstituível. → Preservado como
   `DocumentNode.originalLabel`.

**Deriva de schema entre bibliotecas.** As bibliotecas não estão todas na mesma versão:

| Migration | Bibliotecas |
|---|---|
| `20240317152417_add_LatexComplemento` | 10 |
| `20221124021733_Questao_Imagens_Completa` | 2 (sem `TagConhecimento`) |
| sem tabela `__EFMigrationsHistory` | 2 |

→ O `LegacyReader` detecta a geração do schema por biblioteca e degrada campos ausentes, em vez
de assumir uma forma única.

**Campos sem uso, que não serão migrados:** `IdQuestao_Original` (0 linhas em todas as
bibliotecas), `IsExpanded` e `IsSelected` (estado de UI dentro do banco — no produto novo isso
vive em `localStorage`, conforme as diretrizes de navegação do design system),
`imgOriginal`/`imgGerada` (0 BLOBs em todas as bibliotecas; as imagens estão no sistema de
arquivos).

### 2.5 Banco de metadados LaTeX

`_databases/SQLite/LatexMetadata.db` — SQLite, independente das bibliotecas, com dados ricos:

| Tabela | Linhas |
|---|---:|
| `LatexSimbols` | 2.741 |
| `LatexAutoCompletes` | 653 |
| `LatexIconMenus` | 29 |
| `LatexSimbolGroups` | 13 |
| `LatexIconMenu_SubGroups` | 5 |
| `LatexIconMenu_Groups` | 2 |

Este banco é **independente do acervo de questões** e pode ser importado muito cedo. É a razão
de a Fase 4 ter sido antecipada para dentro da Wave A.

### 2.6 História do legado (branches)

As branches do repositório `ChicoFigueiredo/e-matematica-Banco-Questoes` narram a evolução e
confirmam decisões deste plano:

```
001-Fazendo-API                        ← só no GitLab
002-Experimento-outras-interfaces      ← só no GitLab
003-Matando-Aplicação-Anterior         ← só no GitLab
004-publicacoes                        ← só no GitLab
005-atualizando-CSharp-Net      → modernização da plataforma
006-expandindo-quadro-questoes
007-refatorando-texteditex      → editor LaTeX
008-usando-treeview             → árvore hierárquica
009-Adicionando-Capacidade-Captura
010-Migrando-SQLLite            ← SQL Server → SQLite JÁ ACONTECEU
011-Refatoracao-KnowChico       → formato de biblioteca .knowchico
012-Adicionando-OCR             → Tesseract, Ctrl+V, figura, tags
013-MVP-Livro                   ← mesclada na main; latexComplemento, símbolos no ribbon
```

Dois pontos relevantes:

- O OCR legado é **Tesseract** — OCR de *texto*, nunca de matemática. O reconhecimento matemático
  (Fase 15) é território genuinamente novo, não um port.
- O render legado (`LatexRender5`) usa exatamente `pdflatex` + `pdftocairo`, com uma fila
  (`Queue/LatexJob.cs`, `MonitorLoop.cs`) — a "coalescência embrionária" que a spec §2 menciona.

> **Correção de 2026-08-31**: a premissa abaixo estava errada. O repositório GitLab
> `bqcf/bqcf.windows` **não** exige autenticação — há um clone local funcional em
> `/mnt/p/e-Matematica/banco-questoes.windows`, com `remote gitlab` apontando exatamente para
> `git@gitlab.com:bqcf/bqcf.windows.git` e todo o histórico já baixado (`refs/remotes/gitlab/*`).
> As quatro branches `001`–`004` acima só existem lá, não no GitHub. Inspeção linha a linha do
> conteúdo (o app WPF precursor, `BancoQuestoes.sln`) fica fora de escopo por decisão do Chico —
> é a origem documentada do desejo do produto, não trabalho pendente. Não bloqueia nenhuma fase.

### 2.7 Design system

Projeto **Edulingo DS Admin v1 — "Secretaria Acadêmica"**
(`https://claude.ai/design/p/6e402d80-f405-46c8-a79a-3efccf6d2297`), tipo *design system*.

Está muito mais completo do que "uma referência visual". Já implementa, testado e documentado:

| Peça | O que resolve na spec do LatexBookBank |
|---|---|
| `AdminShell` | Workbench multizona + topbar + rodapé de status + Ctrl+K (§4, §22) |
| `Divider` | Divisórias móveis WAI-ARIA com largura persistida (§4, Epic 02.1) |
| `CommandPalette` | Paleta de comandos com busca sem acentos e teclado completo (§22) |
| `Tree` | Treeview WAI-ARIA com roving tabindex, select ≠ activate, persistência (§4.1) |
| `ToolCallCard` | Timeline de tool calls com custo/tokens/duração e "nada se aplica sem confirmação" (§14.6, Epic 07.1) |
| `AIContextBar` | Contexto explícito e removível enviado ao modelo (§14.2) |
| `ChatMessage`, `ModelBadge`, `PromptChip` | Painel agêntico (§4.4) |
| `ArtifactStatus` | Ontologia de estados incl. `job_queued/processing/done/failed` → `RenderJob` (§8.10) |
| `DataTable` | Busca/ordenação/paginação com densidade persistida (§21) |
| forms, feedback | `Button`, `Input`, `Select`, `Combobox`, `Modal`, `Toast`, `EmptyState`, `Banner`… |
| `tokens.css` | 3 temas: claro/papel (default), dark, alto contraste AAA |
| `_adherence.oxlintrc.json` | Lint de aderência — proíbe hex cru fora dos tokens |

**Características técnicas.** React puro com CSS custom properties e injeção de CSS em runtime
(`injectCss`, com guarda `typeof document === "undefined"`, portanto seguro para SSR).
**Nenhuma dependência de Tailwind, shadcn, Radix ou CSS-in-JS.** Os arquivos são `.jsx`, mas cada
componente já tem seu `.d.ts` escrito — a conversão para `.tsx` é quase mecânica.

Densidade: controles 26/32/38 px, corpo 13 px, base 4 px. É exatamente a "densidade de IDE" que a
spec §34 exige.

### 2.8 Restrição de plataforma — `pdflatex` não roda em função serverless

Verificação necessária porque a nuvem é alvo declarado, ainda que futuro.

**O fato.** Funções serverless da Vercel não permitem instalar pacotes de sistema. O TeX Live que
o acervo exige — `abntex2cite`, `iwona`, `pgfplots`, `siunitx`, `xlop`, `tikz` — tem footprint de
ordens de grandeza acima do limite de bundle de função. O filesystem gravável é apenas `/tmp`,
efêmero por invocação.

**Consequência.** Isso *não* afeta o MVP nem a produção, porque o render **não roda em função
serverless em nenhum dos dois**: roda num worker containerizado (D27). A restrição apenas descarta
a hipótese de compilar dentro da app.

| Opção para o render | Veredito |
|---|---|
| Worker/API em Docker — WSL local, droplet em produção | **Adotada** (D27); mesma imagem nos dois |
| Executor de processo direto na máquina (`execFile`) | Fallback opcional; TeX Live já está instalado |
| Função serverless comum | Impossível — ver acima |
| LaTeX em WASM no browser (SwiftLaTeX, texlive.js) | Rejeitada: não cobre o conjunto de pacotes do acervo |

O que o MVP precisa garantir é só isto: que a compilação esteja atrás de `RenderExecutor` (D27),
para que trocar o endereço do worker — `localhost` ou droplet — não toque no domínio.

### 2.9 Portas de desenvolvimento local

O ambiente Docker está muito povoado — 3 stacks Supabase, a stack local do EduLingo, workers do
ImobTotal, ComfyUI, Redis, Caddy nas portas 80/443.

Portas já publicadas por containers (incluindo parados, que podem voltar):
`80 · 443 · 5433 · 6379 · 8080 · 8091 · 8188 · 9003 · 9200 · 15482 · 54321–54327 ·
54421–54424 · 54521–54527 · 55321–55329`

**Achado relevante.** A faixa efêmera do kernel é `32768–60999`. Boa parte das portas ocupadas
que encontrei (54321+, 63144, 32967) está *dentro* dela — o que significa que serviços fixados
ali podem colidir com conexões de saída aleatórias. Para o LatexBookBank, escolhemos um bloco
**abaixo** de 32768, o que evita as duas classes de colisão de uma vez.

**Bloco reservado: `28xxx`** — verificado livre em containers e no host.

| Porta | Serviço | Mnemônico |
|---:|---|---|
| `28080` | Next.js (dev) | ecoa 8080 |
| `28900` | Worker/API de render LaTeX (Docker) | — |
| `28432` | PostgreSQL em Docker — **apenas Fase 6.5** | ecoa 5432 |
| `28001` | Prisma Studio | — |
| `28379` | Redis, se vier a ser necessário (reservado) | ecoa 6379 |
| `28025` | Mailpit, se vier a ser necessário (reservado) | ecoa 1025/8025 |

Todas verificadas livres em 2026-08-07, em containers e no host. As portas `28090`/`28091`, que
haviam sido reservadas para MinIO em D34, ficam liberadas com a suspensão daquela decisão.

### 2.10 Inventário de volume do acervo *(executado — auditoria §33–35)*

A auditoria exigiu medir bytes antes de qualquer conversa sobre custo de nuvem. Executado em
2026-08-07 sobre `/mnt/t/KnowChico`.

**Procedimento.** `du` por pasta de biblioteca; `find -printf "%s"` agregado por extensão;
`sha256sum` de cada arquivo das 13 bibliotecas; agrupamento por hash para achar duplicados.

**Resultado — separação entre acervo e material externo:**

| Conjunto | Tamanho | Arquivos |
|---|---:|---:|
| **13 bibliotecas KnowChico** (o acervo) | **109 MB** | **409** |
| `ITA/Material` (compactados, sem `.knowchico`) | 3,2 GB | — |
| `Listas/` (repos git de material de curso) | 327 MB | — |
| Total da árvore | 3,6 GB | — |

**Por extensão, dentro do acervo e no entorno:** 478 PDF (1.118 MB, majoritariamente em
`ITA/Material`), 350 PNG (88 MB), 211 EPS (14 MB), 127 SVG (6,6 MB), 227 `.tex` (3,9 MB),
169 PGF (0,74 MB), 48 GeoGebra (0,57 MB), 316 `.table` (0,31 MB).

**Deduplicação:**

| Métrica | Valor |
|---|---:|
| Arquivos com hash | 409 |
| Conteúdos distintos | 326 |
| Grupos duplicados | 9 |
| Bytes recuperáveis | 0,77 MB (< 1%) |

**Conclusões que mudam decisões:**

1. **Custo de storage em nuvem deixa de ser risco.** 109 MB cabem folgadamente em qualquer tier
   gratuito. A auditoria §35 pedia para não estimar custo antes deste número — o número tornou a
   estimativa desnecessária.
2. **Deduplicação não se justifica como economia.** O `sha256` permanece central (D29), mas por
   integridade, identidade e auditoria — não por espaço.
3. **`ITA/Material` e `Listas/` estão fora do escopo do importador.** Não têm `.knowchico`, são
   material de terceiros, e respondem por 97% dos bytes. O scanner deve ignorá-los explicitamente
   e dizer que ignorou.

---

## 3. Decisões

### 3.1 Travadas com o autor

| # | Decisão | Razão |
|---|---|---|
| D1 | Escopo = Waves A–F | M8/SaaS permanece como preparação arquitetural, não como fase executável |
| D2 | Legado importado como base viva | O acervo vira "memória" inicial a ser corrigida e enriquecida dentro do app, não uma fonte permanentemente acoplada. *Confirmada por D24: SQLite é o banco primário local, e o importador roda localmente (auditoria §43)* |
| D3 | Um `OpenAiCompatibleProvider` com `baseURL` configurável | OpenRouter como padrão, mais OpenAI, Ollama local, LM Studio e qualquer endpoint compatível. Um provider, não dois |
| D4 | Execução fase a fase com checkpoint humano | Fases de uma sessão, com aceite verificável por comando |
| D5 | Design system Edulingo DS Admin v1 como base | Ver §3.3 |

### 3.2 Tomadas no planejamento

| # | Decisão | Razão |
|---|---|---|
| D6 | pnpm workspace com `apps/web`; `packages/*` extraídos só quando houver necessidade real | Spec §6 permite explicitamente; evita cerimônia sem uso. *Confirmada: com D27 o renderer é um executor dentro da app, não um serviço à parte* |
| D7 | Documentação em pt-BR; código, identificadores e commits em inglês | A própria spec nomeia campos em inglês (`statementLatex`, `sortKey`) |
| D8 | Vitest (unit/integration) + Playwright (E2E) | Integração melhor com Next/TS do que Jest |
| D9 | Fractional indexing implementado e testado no projeto, não como dependência | ~60 linhas, é regra de domínio crítica (§8.3) e merece testes de propriedade próprios |
| D10 | Preâmbulo pré-compilado (`mylatexformat`) como otimização medida na Fase 6 | 2,1 s medidos; ganho esperado grande e verificável. Auditoria §21: medir antes × depois, nunca assumir ganho |
| D11 | **Biblioteca legada → `Workspace`** | O legado já organiza o acervo em 13 bibliotecas independentes. Mapear cada uma para um `Workspace` dá sentido real ao conceito que a spec §8.1 pedia para criar "mesmo localmente" |
| D12 | Ordem da árvore importada derivada de `IdQuestao`, nunca de `Ordem` | Ver §2.4, achado 2 |

### 3.3 Decisões que substituem a especificação mestra

#### D13 — Adotar o Edulingo DS em vez de Tailwind + shadcn/ui

*Substitui a spec §5.2.*

A spec propõe Tailwind CSS + shadcn/ui + Radix. O design system aprovado usa CSS custom
properties e componentes React sem framework de estilo.

**Razão.** Somar Tailwind e shadcn ao DS criaria dois sistemas de estilo competindo, e os
componentes shadcn precisariam ser reestilizados para o contrato de tokens de qualquer forma —
trabalho que produz apenas divergência. O DS já entrega, testado, cerca de 90% do chrome do
workbench, incluindo peças que a spec descreve mas ninguém escreveu ainda (`ToolCallCard`,
`ArtifactStatus`, `Divider` com persistência).

**O que fica.** `tokens.css` como fonte única da verdade visual; componentes portados de `.jsx`
para `.tsx` usando os `.d.ts` já existentes; `_adherence.oxlintrc.json` incorporado ao lint do
projeto para proibir hex cru.

**A lacuna, e como fechá-la.** O DS não tem *context menu*, *tooltip* nem *popover*, e a árvore
do LatexBookBank precisa dos três (spec §4.1: "menu de contexto"). → Usar **primitivas Radix
headless apenas para esses comportamentos**, estilizadas com os tokens do DS. Sem Tailwind, sem
shadcn.

#### D14 — Mapeamento das quatro zonas para o `AdminShell`

*Refina a spec §4.*

```
rail        → módulos (Biblioteca · Publicações · Avaliações · Importação · Diagnóstico)
sidebar     → árvore do documento          [§4.1]
main        → editor Monaco | preview      [§4.2, §4.3]  ← divisão interna
aside       → painel agêntico, FAB ✦       [§4.4]
footer      → statusbar                    [§4]
```

**Razão.** Zero modificação no design system. O `asideFabIcon` já aceita `"sparkles"`, que é
literalmente o `✦` que a spec §4.4 pede. A divisão editor|preview dentro do main é o que produz a
sensação de IDE, e o rail adiciona a navegação de módulos que o mockup da spec não tem mas que o
produto claramente precisa.

#### D15 — Identidade visual re-tokenizada

*Refina a spec §1.*

Manter o **contrato semântico** dos tokens (mesmos nomes de variável, portanto componentes
reaproveitáveis) e re-tokenizar os **valores** para a identidade do LatexBookBank; remover
`pedagogy.*`; manter o namespace `--ai` (lilás) para as superfícies do agente; substituir
`BrandMark`. O tema claro/papel permanece o default.

### 3.4 Decisões de plataforma do CEO

Decididas em 2026-08-07. **Revistas pela auditoria arquitetural (§3.5) no mesmo dia** — o que
sobreviveu, o que foi reinterpretado e o que mudou está marcado item a item.

#### D16 — PostgreSQL como banco de runtime · **REVISTA por D24/D25**

A leitura inicial da decisão do CEO ("PostgreSQL local via docker para o MVP") colocava Postgres
como banco de runtime desde a Fase 0. A auditoria §5 é explícita em sentido contrário: *"SQLite
continua sendo o banco principal nesta etapa"* e *"não migrar agora o ambiente principal para
Vercel/PostgreSQL"*.

**Reconciliação adotada.** O CEO nomeou os **alvos** de infraestrutura; a auditoria define o
**sequenciamento**. "Postgres local via Docker" é exatamente o que a Fase 6.5 precisa para rodar
a suíte de integração contra os dois motores. Prevalece: SQLite como banco primário local (D24),
PostgreSQL/Neon como candidato cloud provado no spike (D25).

#### D17 — Deploy na Vercel; storage da Vercel · **REVISTA por D21/D26**

Vercel permanece como alvo de deploy, validado na Fase 6.5 — não como runtime do MVP. O
`StorageProvider` continua nascendo na Fase 0 (essa parte da D17 se confirma), com
`LocalFileStorageProvider` como implementação inicial e `VercelBlobStorageProvider` como
candidato cloud, conforme D26.

#### D18 — Portabilidade por arquivo `.lbb` (zip com SQLite + assets) · **MANTIDA**

Não há conflito com a auditoria. Com SQLite de volta como banco primário local, o formato fica
ainda mais natural: o `.lbb` passa a ser essencialmente um snapshot do que já roda. Ver §7.

#### D19 — Portas não usuais, fora da faixa efêmera · **MANTIDA**

Bloco `28xxx`, conforme §2.9. Continua necessário para o Postgres em Docker da Fase 6.5 e para o
servidor de desenvolvimento.

#### D20 — Renderer como serviço containerizado · **REVISTA por D27**

A suposição original era um container hospedado fora da Vercel, porque Vercel era tratada como
runtime do MVP. A decisão final do CEO mantém o container — mas como **worker/API em Docker
rodando nos dois ambientes**, WSL localmente e droplet em produção. Isso é melhor do que ambas as
versões anteriores: preserva local-first (Docker no WSL funciona offline) e elimina a divisão
entre executor local e executor de nuvem. Ver **D27**.

---

### 3.5 Decisões arquiteturais pós-planejamento

Origem: [auditoria arquitetural](../prompts/260807-01.Auditoria-Planejamento.e.Checklist.md).
Estas são a direção vigente e prevalecem sobre leituras anteriores em caso de conflito.

#### D21 — Arquitetura LOCAL-FIRST, CLOUD-READY

*Direção principal. Revisa D16 e D17.*

O ambiente principal de desenvolvimento e autoria continua local: Next.js, TypeScript, SQLite,
filesystem, TeX Live, `pdflatex`, `pdftocairo`, Ollama quando desejado.

Simultaneamente, **nenhuma regra de domínio pode depender** de SQLite, filesystem local, TeX
instalado, Ollama, Vercel, Neon ou Vercel Blob. Todos são providers de infraestrutura, não partes
intrínsecas do produto.

Critério de sucesso (auditoria §47): este código conceitual não pode saber onde executa.

```ts
const publication = await publicationRepository.get(id);
const asset       = await storageProvider.get(assetId);
const result      = await renderExecutor.render(request);
```

Pergunta de controle a cada decisão arquitetural (auditoria §55):

> *"Se amanhã esse código rodar no Vercel usando PostgreSQL e object storage, eu precisaria
> reescrever o domínio?"* Se sim, rever a fronteira.

#### D22 — PostGIS explicitamente excluído

*Decisão definitiva.*

PostGIS não entra no projeto — nem no schema, nem como dependência, nem como possibilidade
futura. Não deve ser usado para bounding boxes, crops, posições em página ou layout de documento.

**Razão.** Os dados espaciais do LatexBookBank são coordenadas de documento, não dados
geográficos. Um recorte se representa com campos comuns e coordenadas normalizadas (D28).

#### D23 — Quatro fronteiras primárias de infraestrutura

*Redação revista pela segunda auditoria (§14–§16).*

São as quatro grandes fronteiras externas do runtime — os pontos onde o produto toca o mundo:

```text
Persistence / Repository
StorageProvider
RenderExecutor
AiProvider
```

O domínio não conhece implementação concreta de nenhuma delas.

**"Primárias" não significa "as únicas".** Outros contratos continuam legítimos quando
representam comportamento real, não cerimônia:

`QuestionTypePlugin` · `MathRecognitionProvider` · `QuestionSearchService` · `PortableArchive` ·
`QuestionPatch`

**Pergunta de controle antes de criar qualquer interface:**

> Existe mais de uma implementação real, uma fronteira arquitetural importante, ou um caso de uso
> que precisa rodar em teste sem I/O real (um dublê em memória)?

Se a resposta for não, provavelmente não precisa de interface.

*A terceira condição foi escrita na execução da revisão de 2026-09-23 (STM-18, D72): é o critério
que o repositório já praticava. `ScanStore`, `LegacyFsProbe`, `FigureCropper` e as portas que os
casos de uso declaram no próprio arquivo existem para o teste trocar o banco, o disco ou o pdf.js
por um dublê — e por isso têm dublê na suíte. Interface sem segunda implementação **e** sem dublê
continua sendo a proibida abaixo.*

**Continua proibido:** interface para classe que nunca terá outra implementação · factory sem
necessidade · abstração de uma linha · DI framework pesado · service locator · microserviço por
módulo.

#### D24 — SQLite é o banco primário local · **VIGENTE** (reconfirmada pela segunda auditoria §2.1)

```text
Prisma → SQLite
```

Razões: o acervo já é local; a importação é local; desenvolvimento mais simples; operação
offline; desempenho suficiente para 109 MB e ~1.250 alternativas; backup trivial; nenhuma
dependência de infraestrutura externa.

PostgreSQL permanece alvo futuro, validado na Fase 6.5 (D25). SQLite tem ainda dois papéis
auxiliares: ler os `.knowchico` legados (Fase 11) e ser o container de dados do `.lbb`
(Fase 13, D18/D32/D37).

> *Esta decisão foi brevemente substituída por D33 e restaurada pela segunda auditoria. Ver D33.*

#### D25 — PostgreSQL/Neon é o candidato cloud, provado no spike

Neon é o primeiro PostgreSQL cloud a testar, **nunca como dependência de domínio**: a aplicação
não pode usar funcionalidade exclusiva do Neon, e qualquer PostgreSQL deve poder substituí-lo. Migrations SQLite e PostgreSQL não precisam ser literalmente iguais;
estratégias específicas por motor são aceitáveis. O requisito real é que **domínio e use cases
não precisem ser reescritos**.

#### D26 — Storage sempre atrás de `StorageProvider`

*Revisa D17. Reconfirmada pela segunda auditoria §2.4.*

| Papel | Implementação |
|---|---|
| Inicial e principal | `LocalFileStorageProvider` |
| Candidato cloud | `VercelBlobStorageProvider` |
| Possibilidade futura | `S3StorageProvider` |

Nenhum SDK concreto de storage pode vazar para o domínio ou para os use cases. É proibido `import { put } from '@vercel/blob'`
espalhado por domínio ou use cases — só a infraestrutura correspondente pode depender do SDK
concreto. `S3StorageProvider` deve ser implementável depois sem tocar em regra de negócio.

**Upload de arquivos grandes na futura versão cloud** (auditoria §14): evitar
`Browser → Function → Storage` para PDFs. Preferir upload direto autorizado
`Browser → Object Storage`, com o servidor apenas autenticando, autorizando, emitindo o token e
registrando os metadados depois.

#### D27 — `RenderExecutor` obrigatório; render é um worker em Docker

*Revisa D20. Ajustada em 2026-08-07 por decisão do CEO.*

```ts
interface RenderExecutor {
  render(request: RenderRequest): Promise<RenderResult>;
}
```

O render autoritativo é um **worker/API containerizado**, com a **mesma imagem** nos dois
ambientes:

| Ambiente | Host | Endereço |
|---|---|---|
| Desenvolvimento | Docker no WSL | `localhost:28900` |
| Produção | Docker num droplet | endpoint configurado |

```text
services/renderer/          # Node + TeX Live + Poppler
├─ Dockerfile
├─ src/                     # HTTP: POST /render · GET /render/:id · GET /health
└─ tex/                     # profiles + preâmbulos pré-compilados (.fmt)
```

**Consequência boa: a divisão local × cloud desaparece.** Não há mais
`LocalLatexRenderExecutor` versus `CloudLatexRenderExecutor` — há um `RenderWorkerExecutor` cujo
`baseURL` muda. O que se testa em desenvolvimento é literalmente o que roda em produção, e a
Fase 6.5 não precisa mais estudar viabilidade de render em nuvem: já está respondida.

**Local-first preservado.** Docker no WSL é local e funciona com a internet desligada — a
premissa de D21 continua valendo. Um `LocalProcessRenderExecutor` que chama `pdflatex`
diretamente permanece possível como fallback de conveniência, já que o TeX Live está instalado na
máquina (§2.1), mas não é o caminho principal.

**Segurança** (spec §12.4): autenticação por segredo compartilhado; container sem rede de saída;
limites de CPU, memória e timeout; diretório temporário por job; sem `shell-escape`.

Módulos editoriais **nunca** chamam a compilação diretamente.

#### D28 — `SourceAnchor` com coordenadas normalizadas

*Consequência de D22.*

```ts
interface SourceAnchor {
  id: string;
  sourceAssetId: string;
  pageNumber: number;
  xNormalized: number;       // 0..1
  yNormalized: number;       // 0..1
  widthNormalized: number;   // 0..1
  heightNormalized: number;  // 0..1
  rotation?: number;
  cropAssetId?: string;
}
```

**Razão.** Coordenadas normalizadas entre 0 e 1 permitem reconstruir o recorte independentemente
de DPI, resolução, tamanho da imagem e tamanho do preview. Isso **substitui** os campos
`bboxX`/`bboxY`/`bboxWidth`/`bboxHeight` em unidades absolutas que a spec §8.8 propunha.

#### D29 — Asset fonte é preservado e imutável; `sha256` é central

- Fontes e originais são tratados como **imutáveis**. Arquivo mudou? Não sobrescrever o Asset —
  criar outro.
- `SOURCE_PDF` existe permanentemente e **nunca** é substituído por OCR, PNG, crops ou texto
  extraído. Esses são derivados.
- Guardar `SourceAnchor` **e** o `CROP`: o anchor é a fonte lógica, o crop é derivado útil
  (evidência visual, input exato do OCR, cache, comparação antes/depois). O sistema deve poder
  reconstruir o crop a partir de PDF + página + bbox.
- **Cadeia de proveniência** que o produto precisa saber responder:

```text
Question → SourceAnchor → SOURCE_PDF/SOURCE_IMAGE → page + bbox
        → CROP → recognition run → LaTeX candidato
```

- **Políticas de retenção distintas.** Fontes (`SOURCE_*`, `FIGURE_SOURCE_*`, `CROP`) são
  patrimônio. Derivados (`RENDER_PDF`, `RENDER_PNG`, `RENDER_SVG`) são reconstruíveis e podem ser
  descartados.
- **Nada de binário no banco.** PDFs, imagens, EPS, SVG, GeoGebra, PGF, gnuplot, Asymptote,
  `.tex` de figura, `.table`, crops e artefatos vão para o `StorageProvider`. O banco guarda
  metadados e relações.
- **Filesystem efêmero de function nunca é storage.** Serve para compilar, descompactar e
  transformar; depois persiste no `StorageProvider` ou descarta.

#### D30 — Fase 6.5 — Cloud Compatibility Spike

Prova arquitetural curta, executada logo após a Fase 6, antes de o projeto crescer. Não é
migração, não muda o ambiente principal. Detalhamento em §8.

**Guarda-corpo** (auditoria §46): se o time começar a gastar semanas fazendo infraestrutura cloud
na 6.5, o escopo está errado. Implementar o mínimo para provar ou reprovar a portabilidade.

#### D31 — Inventário de volume em bytes · **EXECUTADO**

Realizado em 2026-08-07. Resultado e conclusões em §2.10.

#### D32 — Backup recorrente do worker no formato de exportação

*Decisão do CEO, 2026-08-07.*

O host do worker executa **backup recorrente** dos workspaces, produzindo arquivos no **mesmo
formato `.lbb`** da exportação manual (D18) — não um dump paralelo, não um formato próprio.

**Por que isso importa mais do que parece.** Backup e exportação passam a compartilhar um único
caminho de código, o que traz três consequências:

1. **O teste de round-trip da Fase 13 passa a validar os backups.** Um backup que não restaura é
   a falha clássica de sistemas de backup; aqui ela é detectada pela suíte, não por um desastre.
2. **Um backup é imediatamente utilizável** — abre no app como qualquer `.lbb`, sem ferramenta de
   restauração dedicada.
3. **Nenhum formato novo para versionar.** O `formatVersion` do manifesto já cobre os dois usos.

Parâmetros (retenção, frequência, destino) são configuração de operação, não de domínio.

#### D33 — Paridade dev/prod (PostgreSQL + S3 locais) · **SUSPENSA**

*Proposta em 2026-08-07 após D32. Suspensa na mesma data pela segunda auditoria.*

A proposta era rodar a stack de produção inteira localmente — `vercel dev`, PostgreSQL em Docker,
storage S3-compatible (MinIO) e o worker — de modo que subir para a nuvem fosse trocar variáveis
de ambiente em vez de trocar tecnologia.

**Por que está suspensa.** A segunda auditoria aprovou explicitamente SQLite como banco principal
local (§2.1) e `LocalFileStorageProvider` como implementação inicial (§2.4), e estruturou a Fase
6.5 sobre os pares `SQLite ↕ PostgreSQL` e `LocalFileStorage ↕ Vercel Blob` (§31) — pares que
D33 esvaziaria, por não haver troca a provar.

**Observação para uma eventual retomada.** O parecer não menciona D33 nem D34 em nenhum ponto, o
que sugere que avaliou o estado anterior a elas. O mérito da proposta — eliminar a troca em vez
de prová-la — permanece em aberto e exigiria parecer específico. O custo que pesava contra era
tornar Docker pré-requisito para desenvolver.

#### D34 — Storage S3-compatible como adapter primário · **SUSPENSA**

Suspensa junto com D33, pelo mesmo motivo. `S3StorageProvider` volta ao papel que a auditoria
§2.4 lhe dá: **possibilidade futura**, atrás da mesma interface.

A observação sobre **DO Spaces** continua válida para quando o destino cloud dos assets for
decidido: sendo S3-compatible e ficando no mesmo datacenter do droplet, evita tráfego entre
nuvens a cada render. Comparar com Vercel Blob na ocasião.

---

### 3.6 Ajustes de fronteira — segunda auditoria

Origem: [segunda auditoria](../prompts/260807-02.Segunda.Auditoria.md). Parecer: aprovado com
ajustes, 9/10, com autorização para iniciar a Fase 0 depois de incorporados.

#### D35 — O renderer é storage-agnostic

*Ajuste obrigatório 1 (§3–§7). Resolve uma contradição real do plano anterior.*

**A contradição.** O plano exigia, ao mesmo tempo, que o container do renderer não tivesse rede
de saída **e** que ele gravasse artefatos via `StorageProvider` remoto. As duas coisas não podem
ser verdadeiras: sem egress, o renderer não alcança Vercel Blob nem qualquer object storage.

**A decisão.** O renderer não conhece storage, banco, workspace nem Prisma. Ele compila e
devolve bytes; **quem persiste é a aplicação**.

```text
Next.js  ──RenderBundle──▶  Renderer Docker  ──RenderResult──▶  Next.js  ──▶  StorageProvider
```

```ts
interface RenderBundle {
  jobId: string;
  sourceLatex: string;
  profile: string;
  assets: RenderAsset[];        // enviados junto: multipart, tar/zip ou stream
  options: RenderOptions;
}

interface RenderResult {
  success: boolean;
  pdf?: Uint8Array;
  png?: Uint8Array;
  diagnostics: RenderDiagnostic[];
  stdout?: string;
  stderr?: string;
  durationMs: number;
}
```

O mecanismo concreto de transporte dos assets (multipart, tar, zip, stream) fica para a Fase 6.

**Consequências, todas boas:** o container pode ficar sem rede de saída de verdade; funciona
igual com `LocalFileStorage` ou com Blob, sem alterar o renderer; a imagem Docker permanece
idêntica entre local e produção; e o worker não precisa de credencial de storage nem de banco —
portanto não pode vazá-las.

#### D36 — Backup é um processo separado do renderer

*Ajuste obrigatório 2 (§8–§10, §30). Corrige D32.*

D32 dizia "backup recorrente do worker". Isso empurrava responsabilidade demais para dentro de um
serviço cuja função é uma só: **compilar LaTeX**.

Rodar no mesmo host não significa pertencer ao mesmo serviço:

```text
Droplet
├── latex-renderer          (compila; sem estado, sem credenciais)
└── latexbookbank-backup    (usa PortableArchiveWriter, gera .lbb)
```

O backup reutiliza o **mesmo `PortableArchiveWriter`** da exportação manual:

```text
PortableArchiveWriter
       ├── Export manual
       └── Backup recorrente
```

Isso preserva o ganho central de D32 — um formato só, um caminho de código, coberto pelo mesmo
teste de round-trip — e remove o acoplamento indevido.

#### D37 — `.lbb` usa um schema portátil versionado, não o schema de runtime

*Ajuste obrigatório 3 (§11–§13).*

O plano anterior descrevia `data.sqlite` como "espelho do schema de runtime". Isso amarraria o
formato de arquivo à evolução interna da aplicação: qualquer migration do Prisma quebraria
compatibilidade dos arquivos antigos.

**A decisão.** Existe um **Portable Schema** próprio e versionado, e a exportação é uma
**projeção**:

```text
Runtime Domain          Runtime Domain v8
      ↓                       ↓
Export Projection       Export Projection
      ↓                       ↓
Portable Schema v1      Portable Schema v2
      ↓                       ↓
  data.sqlite             data.sqlite
```

Assim o Prisma pode mudar, as migrations podem mudar, SQLite pode virar PostgreSQL e nomes
internos podem mudar — **sem destruir a compatibilidade dos `.lbb` já gerados**.

O `manifest.json` declara `formatVersion`. O importador tem **migradores de formato**
(`LBB v1 → v2 → runtime atual`) quando fizer sentido, e **nunca adivinha** versão desconhecida:
recusa com mensagem clara.

*Revista pela D68 (autor): na fase de MVP o backup vale daqui para frente, e o import aceita só
a v3 — v1 e v2 são recusadas com mensagem, sem migrador.*

**Consequência para a Fase 13:** o round-trip deixa de ser "exportei e reimportei o mesmo schema"
e passa a exercitar duas projeções — runtime → portable e portable → runtime. É mais trabalho, e
é o que faz o formato sobreviver ao produto.

---

#### D38 — `sortKey` exige `COLLATE "C"` no PostgreSQL

*Descoberta na Fase 2, ao implementar o fractional indexing.*

A chave de ordenação é base-62 e mistura maiúsculas e minúsculas por construção: `A`–`Z` codificam
a parte negativa, `a`–`z` a positiva. A ordem lógica é a **ordem de bytes**.

O SQLite compara `TEXT` em binário por padrão, então serve direto. **O PostgreSQL não.** Com a
colação usual (`en_US.UTF-8`), a comparação ignora caixa: `a0` viria antes de `Z0`, e todo item
inserido antes do primeiro apareceria depois dele — a lista inverteria em silêncio, sem erro
nenhum.

**A decisão.** Na migração do schema para PostgreSQL (Fase 6.5), a coluna `sortKey` é declarada
`COLLATE "C"`, e o índice que a usa também. Vale para `DocumentNode.sortKey` e para
`QuestionOption.sortKey`.

Registrado agora, e não quando a Fase 6.5 chegar, porque é o tipo de diferença que passa por
todos os testes de unidade e só aparece com dados reais no motor novo. O teste de portabilidade
da ordenação demonstra o cenário exato.

---

### 3.7 Captura em volume — decisões de 2026-09-10

*Rodada de grilling sobre a distância entre o que o autor imaginava e o que a Fase 14/15
entregou. As três expectativas eram: um botão de scan que varre o livro; circular um trecho e o
LLM converter em LaTeX; e o livro aberto ao lado da questão. A segunda existe inteira desde a
Fase 15. A primeira existe pela metade — estimar, recortar em lote e transcrever, parando antes
de criar questão. A terceira quase não existe: é a aba Origem, entre outras quatro, que não
acompanha a troca de questão.*

#### D39 — O scan **cria** questões a revisar; não devolve sugestões

O lote de 02/09 para em "recorte salvo e transcrição guardada", e cada questão ainda nasce de um
gesto: escolher destino, escolher tipo, clicar em criar. Para uma página, é honesto. Para um
livro de trezentas questões, é o mesmo trabalho manual com um passo a menos.

A alternativa oposta — criar questões prontas — está descartada pelo
[benchmark de reconhecimento](./recognition-benchmark.md): 2 de 6 casos limpos, com erro de
dígito e de sinal que o modelo local **não** corrige por ajuste de prompt, porque é falha de
percepção. Aceitar isso em silêncio é envenenar o acervo.

**A decisão é o meio-termo:** o scan cria a questão no destino, com o recorte e a âncora ligados
e o LaTeX **como o modelo devolveu**, marcada como *a revisar*. A revisão deixa de ser um
pedágio na captura e vira trabalho de editor, no ritmo de quem edita, com o livro do lado (D43).

#### D40 — *A revisar* é derivado, não é coluna nova

`Question.status` já tem `DRAFT · READY · ARCHIVED`, e o import legado grava `READY` enquanto a
criação manual grava `DRAFT`. Uma questão em `DRAFT` **cuja âncora tem LaTeX cru ainda não
conferido** é exatamente "ninguém leu isto". É o que a fila de captura já faz com
`SourceAnchor`, pela mesma razão registrada em `capture-queue.ts`: o dado durável já existe, o
estado é uma pergunta sobre ele.

Nada de `TO_REVIEW` no enum, nada de tag automática. O filtro *a revisar* na árvore e na busca
deriva do par. Conferir e aceitar promove para `READY`, como já acontece hoje.

#### D41 — Perfil de captura é preset no código, e o livro lembra o seu

A segmentação atual conhece **um** padrão: prova de concurso, marcador `1.` ou `Questão 12` na
margem esquerda, sequência crescente. Provada com 30 de 30 na prova do ENA. Livro-texto é outro
mundo — teoria antes, bloco de exercícios depois, respostas no fim do volume.

Um perfil declara oito coisas: marcadores de início de questão · marcador de fim ou de solução ·
títulos de capítulo e de seção · marcador do bloco de exercícios · onde ficam as respostas (fim
do livro, fim do capítulo, logo abaixo, nenhuma) · número de colunas · tipo padrão da questão
criada · modelo de visão.

> **Revisto pelo uso — [ADR 0007](../adr/0007-o-perfil-de-captura-e-codigo.md).** Destas oito,
> **sete nunca foram lidas por ninguém**: os três perfis as preenchiam e consumidor nenhum
> existia. Só "tipo padrão da questão criada" é lido, na aprovação. O perfil de captura é
> **código com ganchos** — `classifyLine`, `canContain`, `score` e os opcionais —, e o contrato
> declara só o que alguém lê. Um campo volta quando tiver consumidor, não antes.

**Presets no código, não tela de edição.** Cada perfil nasce com um livro real na mão e um teste
com o PDF dele, como a segmentação nasceu com o ENA. Tela para editar expressão regular é
cerimônia antes de existirem cinco perfis — e regex editável por formulário é a classe de
recurso que parece poder e entrega frustração. A publicação guarda qual perfil usa.

#### D42 — A seção do livro ganha corpo, em LaTeX — [ADR 0001](../adr/0001-corpo-do-no.md)

Capítulo e seção passam a ter conteúdo próprio, editado no mesmo Monaco e compilado pelo mesmo
worker. É o que dá lugar à teoria que o scan de livro-texto lê junto com os exercícios.

**Consequência que importa:** o `.lbb` chega à `formatVersion` 2, e nasce o primeiro migrador
`v1 → v2` — o que a D37 previa "quando fizer sentido". Detalhes, alternativas rejeitadas e o
efeito sobre as 5 figuras órfãs de Fundamentos estão no ADR.

#### D43 — "Ver fonte" **troca** o painel direito; não é aba nem terceira coluna

O PDF ao lado do editor é o que torna a revisão em lote suportável: ler o recorte original e
corrigir o LaTeX sem trocar de tela.

Terceira coluna está fora por medida, não por gosto: em 1366×768 o editor já cai para ~240 px
com o painel do agente aberto (#197). Sexta aba também está fora — a aba Origem, que já faz
quase isto, é precisamente o que o autor não encontrou em um mês de uso.

**A decisão:** um botão *Ver fonte* ao lado de "Preview rápido" troca o painel inteiro pelo PDF,
aberto na página da âncora com a caixa marcada, acompanhando a troca de questão. A escolha fica
lembrada por livro. Em questão sem âncora — o acervo legado inteiro — o botão não aparece.

*Revista pela **D73** (§3.9): desde 2026-09-16 o PDF abre como terceira coluna, e quem cede
espaço são as colunas da direita.*

---

#### D44 — A fonte do livro se anexa, e o Calibre é uma origem, não um dono

*Decidida em 2026-09-10, ao perguntar como associar uma publicação existente a um livro do
Calibre. A resposta era: não dá — e o caminho que promete fazer isso mente.*

`Publication.sourcePdfAssetId` tem dois escritores no repositório inteiro: `attachOrigin`, da
importação do Calibre, que **só sabe criar publicação nova**; e o script
`backfill-legacy-assets.ts`. **Nenhuma tela escreve.** Enquanto isso, o resumo do livro sem fonte
mostra a pendência `sem-fonte` com um botão **Anexar** que leva à ingestão — onde o upload cria
um `Asset` com `publicationId` nulo e vai embora. A pessoa anexa, a tela responde, e nada fica.

Está no banco de dev como evidência: um `SOURCE_PDF` chamado "Curso de Analise Vol. 1 - Elon
Lages Lima.pdf" com `publicationId` nulo, ao lado da publicação de mesmo nome com
`sourcePdfAssetId` nulo. A tentativa aconteceu e o app a perdeu em silêncio.

**A decisão, em cinco partes.**

1. **Anexar existe, e é do livro.** O gesto mora no resumo do livro, que é onde a falta já é
   dita. Duas origens: do computador e do catálogo do Calibre — e o catálogo é a tela que já
   existe, aberta em modo "escolher para este livro", não um diálogo novo.
2. **Anexar traz arquivo e capa, e nada mais obrigatoriamente.** Os metadados que o Calibre tem e
   o livro não — editora, ano, ISBN — são **oferecidos** para preencher só os campos vazios, com
   a lista à vista antes de confirmar. Sobrescrever, nunca: o que a pessoa digitou vale mais que
   o que o Calibre adivinhou.
3. **O vínculo não persiste.** Anexado o arquivo, o Calibre não importa mais — sem sincronia, sem
   releitura, sem campo de ligação viva. É a D2 aplicada ao catálogo: origem é registro, não
   acoplamento. *Consequência aceita: a deteção de duplicata do catálogo deixa de reconhecer esses
   livros por identificador e cai para ISBN ou título parecido. Como nenhuma das 12 publicações
   tem esse registro hoje, nada piora na prática.*
4. **Sempre cópia para o `StorageProvider`.** Apontar para o arquivo onde ele está é o que o
   legado fazia com caminho absoluto, e é o que quebrou duas vezes num mês quando os discos
   mudaram de letra (D26).
5. **Trocar não apaga.** O livro aponta para um PDF fonte de cada vez, mas os anteriores
   continuam listados: os recortes já feitos apontam para eles, e sumir da tela faria a aba
   Origem de uma questão antiga referenciar algo que a interface nega.

**Vocabulário.** O mesmo objeto se chamava "Fonte editorial" no resumo do livro, "fonte do livro"
na ingestão e caía no guarda-chuva "Asset fonte" do glossário, que inclui figura e recorte. É
**PDF fonte**, e está no [`CONTEXT.md`](../../CONTEXT.md).

---

#### D45 — O scan devolve uma **proposta**; a aprovação é em lote — *revisa a D39*

*Decidida em 2026-09-16, ao avaliar o [prompt 03](../prompts/) do módulo de scan estrutural.*

A D39 foi pensada para questões num nó que já existe. O scan estrutural propõe também a
**árvore** — partes, capítulos, seções, exemplos — e criar essa árvore direto no acervo é caro de
desfazer: um perfil mal calibrado espalha centenas de nós pela biblioteca.

**A decisão:** o scan grava uma *proposta de scan*, separada do acervo. Na revisão da proposta a
pessoa corrige a **estrutura** (tipo, pai, âncoras) e aprova em lote o que tem confiança alta;
nada de baixa confiança fica escondido. Aprovar materializa nós e questões em `DRAFT`, com o
LaTeX como o modelo ou a camada de texto devolveram — e a partir daí vale a D40: o LaTeX se
revisa no editor, com o *Ver fonte* da D43. O que a D39 queria evitar — o pedágio por item —
continua evitado; o que ela não previa — errar a árvore — deixa de contaminar o acervo.

A proposta guarda o que o scan propôs **e** o que a pessoa corrigiu, lado a lado, para que um
dia se possa medir perfil contra revisão. Um novo scan gera uma nova proposta; nunca sobrescreve
nem apaga conteúdo aprovado.

#### D46 — Perfil de captura é código com ganchos opcionais — *estende a D41*

Os oito campos da D41 continuam, como configuração. O que dado não expressa — validar a sequência
A–E do ENEM, dizer que hierarquia é válida, reconhecer um marco de área — vira **gancho
opcional** do perfil. Registro explícito, sem descoberta automática; perfil tem `id` e versão,
e a execução do scan grava ambos. Continua sem tela de edição.

Três perfis de saída: **`exam-v1`** (a segmentação de hoje extraída sem mudar resultado — os 30 de
30 do ENA são o teste de regressão), **`exam-enem-v1`** (o conhecimento do segmentador do TRI:
linha como âncora, divisor de colunas pelos cabeçalhos, sequência A–E na mesma margem, marcos de
área e de língua) e **`book-v1`**.

O motor genérico não é fronteira nova: vive dentro do módulo, fora de `shared/ports`, e usa
`AiProvider`, `MathRecognitionProvider` e `StorageProvider` como já existem.

#### D47 — A revisão da proposta tem tela própria, em três áreas — *a D43 vale no editor*

A D43 recusou a terceira coluna **no editor**, por medida. A revisão de uma proposta é outra
tela, de largura inteira: estrutura à esquerda, PDF com as âncoras marcadas ao centro,
propriedades à direita. Não disputa espaço com o editor nem com o painel do agente.

Selecionar um elemento abre a página e marca **todas** as suas âncoras, navegáveis; clicar numa
marca seleciona o elemento. Depois de aprovada, a questão continua ligada às marcas no PDF — o
*Ver fonte* do editor mostra todas as âncoras dela e permite acrescentar ou retirar uma.

#### D48 — Fixtures sintéticas no repositório, corpus real fora dele

Como no segmentador do TRI: os testes usam PDFs gerados (livro com capítulos, seções, exemplos e
exercícios; exercício que vira a página; páginas de 2, 1 e 2 colunas; fórmulas; prova no formato
ENEM), versionados. O corpus real — *Curso de Análise*, cadernos do ENEM, ENA — é de consumo
pessoal e fica fora do git, com caminho em `.env.local`; o teste que depende dele é pulado quando
ele não existe, e os números do corpus vão para `source-scanning-validation.md`.

#### D49 — O scan roda no servidor, página a página, e retoma de onde parou

O texto do PDF só era lido no navegador, e o lote era um laço de React: fechar a aba perdia o
que faltava. O scan lê o PDF **no servidor**, com o pdf.js para Node, num laço dentro do próprio
processo que grava um ponto de parada a cada página. Fechar a aba não interrompe; reiniciar o
servidor deixa a execução *interrompida*, e *Retomar* continua da última página gravada.
Cancelar é um estado, não uma exceção: o que já foi lido fica. Um worker separado, como o
renderer, fica para quando houver motivo — o domínio não muda com isso.

#### D50 — As âncoras são do nó, em ordem e com papel — [ADR 0003](../adr/0003-ancoras-do-no.md)

Uma tabela de ligação nó ↔ âncora, com ordem e papel. A questão acha as suas pelo nó.
`sourceAnchorId` continua como âncora principal, escrito na mesma transação, até a aba Origem e a
fila de captura migrarem.

#### D51 — A proposta vive em três tabelas, e as âncoras nascem na aprovação

`ScanRun` (a execução: perfil e versão, motor, modelos, configuração e sua chave, estado,
ponto de parada, métricas), `ScanPage` (o cache da página dentro da execução) e `ScanItem` (cada
elemento proposto, com o que o scan propôs congelado ao lado do que a pessoa corrigiu). Nenhuma
`SourceAnchor` nasce antes da aprovação: proposta descartada não deixa âncora órfã.

#### D52 — Determinismo primeiro; a IA só desempata, e a transcrição é sob medida

Sem modelo configurado, o scan faz tudo o que é determinístico. Com modelo, a IA recebe só os
itens ambíguos ou de baixa confiança, em lote, e a resposta passa por Zod antes de tocar a
proposta. O texto vem da camada do PDF; o reconhecimento matemático entra só quando a região tem
matemática que o texto nativo não representa, ou quando a pessoa pede *reprocessar*.
Parear respostas do fim do livro continua fora (Wave G).

#### D53 — Aprovar escreve sob um destino, e nada é criado duas vezes

A aprovação escreve sob um nó de destino (a raiz do livro, por padrão) e reaproveita o capítulo
que já existe com mesmo rótulo e título. A mesma combinação de PDF, perfil, versão e
configuração abre a execução existente; *novo scan* cria outra. Um item cujas âncoras coincidem
com as de um nó já aprovado (mesma página, sobreposição ≥ 80%) aparece como *já no acervo* e não
é recriado. Aprovação parcial pode; o filho só é aprovado com o pai aprovado ou já no acervo.
O mapeamento de tipos está no [ADR 0002](../adr/0002-tipos-do-scan-no-acervo.md).

#### D54 — O módulo `scan`, em inglês, e a Wave G com épico próprio

O código mora em `modules/scan/`, com as quatro camadas; a leitura de página (linhas, colunas,
mobília) é do motor, e a segmentação de hoje vira o perfil `exam-v1`, chamado pelo
`recognition`. Identificadores em **inglês**, como o schema e a maior parte do código — por
decisão do autor, ainda que a segmentação recente esteja em português. A Wave G ganha épico no
GitHub; a Fase 18 é reescrita pela D45, a 19 continua, e nascem a **20** (revisão e aprovação da
proposta) e a **21** (IA, matemática e validação), cada uma com as suas issues de trabalho.

*Corrigida na execução da revisão de 2026-09-23 (STM-15):* a segmentação **ficou** em
`recognition/domain/segment-page.ts`, e é o perfil `exam-v1` do scan que a chama, página por
página — a dependência vai de `scan` para `recognition`, e não o contrário. Mudá-la de lugar não
desfaz ciclo nenhum (não há: ver D71) e trocaria um caminho que funciona por outro. A regra de
idioma que esta decisão pedia, e que a segmentação não seguia, está na D74.

#### D55 — O preview sabe de onde cada bloco veio, e as duas metades se apontam

Cada bloco do `PreviewModel` carrega a **origem** — o intervalo, em caracteres do LaTeX
original, que o gerou. Com ela, o cursor no editor acende o bloco correspondente no preview
rápido, e clicar num bloco leva o cursor de volta ao trecho. Vale nos dois editores, o da questão
e o do corpo do nó.

Três limites, escolhidos:

- **Granularidade de bloco** — parágrafo, fórmula, item, caixa. Para acender palavra a palavra o
  modelo teria de carregar posição em cada trecho inline, o que é muito mais invasivo do que o
  ganho justifica.
- **Só o preview rápido.** No PDF compilado o mapa fonte→página é outro problema (SyncTeX), que o
  projeto não tem.
- **Quem não sabe, não afirma.** Tirar comentários encurta o texto, então o analisador guarda o
  mapa de volta ao original; e um `\item[rótulo]` costura o rótulo ao texto do item, caso em que o
  item sai **sem** origem e quem responde pelo clique é a lista inteira. Apontar para o lugar
  errado seria pior que não apontar.

#### D56 — O exemplo é um nó, não um negrito no corpo

`NodeKind` ganha o décimo primeiro valor, `EXAMPLE`: nó com corpo próprio, dentro do capítulo, da
seção ou da subseção, sem filhos. O scan passa a capturá-lo **até a próxima fronteira** — próximo
exemplo, próximo título ou bloco de exercícios —, com a resolução junto; antes levava um parágrafo
só. Na árvore aparece o rótulo do livro e o começo do texto ("Exemplo 3 — Sejam A e B conjuntos
finitos…"). Nada é migrado: no acervo não há exemplo aprovado, e o que houver se resolve
reimportando (D57). O porquê, e o que isto revisa do ADR 0002, está no
[ADR 0004](../adr/0004-o-exemplo-vira-no.md).

#### D57 — Reimportar: a importação é apagável, e o nó lembra de onde veio

`DocumentNode` ganha a coluna com o id da execução que o criou, indexada — é ela que distingue o
nó **criado** pelo scan do nó apenas **reaproveitado**, distinção que o `metadataJson` da âncora
não faz. O gesto oferece duas coisas: apagar só a proposta, ou a proposta e o que ela criou. O que
foi criado vai para a **lixeira**; o que foi editado à mão depois da aprovação é **preservado**, e
a confirmação diz os números antes. A execução antiga sai junto. Detalhes e alternativas
rejeitadas no [ADR 0006](../adr/0006-a-importacao-e-apagavel.md).

#### D58 — A figura sai no formato que o PDF tem

Medido: o FME vol. 1 tem figura em 55% das páginas, o Curso de Análise em 4%, e nos dois ~90% são
vetoriais. Então traço vira **recorte em PDF** (`pdf-lib`, dependência nova, JS puro), foto vira o
**bitmap embutido**, e sempre sai um PNG para a tela. A figura vira asset e âncora de ilustração, e
entra no LaTeX na posição como `figure` com `\includegraphics[width=…]` e `\caption` — a legenda
do livro reconhecida e tirada do corpo. Tudo que está dentro da caixa é absorvido, inclusive as
letras desenhadas sobre o diagrama. Vale para todos os perfis: no `book-v1` a figura vai ao corpo,
nos perfis de prova vai ao enunciado. Na revisão dá para **redesenhar a caixa arrastando**, que é
o único conserto possível quando o agrupamento erra. Ver
[ADR 0005](../adr/0005-figura-vetorial-quando-o-pdf-a-tem.md).

### 3.8 Revisão de código — decisões de 2026-09-29

A revisão do código inteiro ([relatório](code-review-2026-09-23.md), épico #232) achou duas
portas que davam no acervo sem ninguém passar pela tela. As duas pediam uma decisão antes do
conserto.

#### D59 — O app é de uma máquina só, e o perímetro é o loopback

A API não tem autenticação — é local-first, de uma pessoa (D11) —, e o `next dev` escutava em todas
as interfaces: outra máquina da rede listava, exportava e apagava o acervo. O autor não abre o app
de outro aparelho. Então `dev` e `start` escutam só em `127.0.0.1`, e o `apps/web/proxy.ts` recusa
com 403 o `Host` que não é `localhost`/`127.0.0.1`/`[::1]` (DNS rebinding) e a escrita cujo
`Origin` ou `Sec-Fetch-Site` diz outra origem (CSRF). A lista é **fixa**, e não configuração: o
modo cloud (§4.2) precisa de autenticação de verdade antes de qualquer coisa, e nesse dia a lista
vira configuração junto com ela (#242).

#### D60 — O E2E roda num servidor próprio, com banco e storage descartáveis

O Playwright reaproveitava o servidor da `28080`, que é o do acervo: um spec esvaziava a lixeira
real, outro apagava o complemento de uma questão, outro editava questões aprovadas pelo scan.
Travar só (abortar se o banco for o do acervo) deixava para a pessoa subir outro banco à mão. O
E2E passa a subir o **próprio** `next dev` na `28081` (`apps/web/e2e/server.ts`), com banco e
storage em `data/e2e/` recriados a cada execução pelas migrações e pelo seed, e nunca reaproveita
servidor; um `globalSetup` recusa rodar se a instância não for `e2e`. O custo: só roda um
`next dev` por pasta, então o dev server de todo dia precisa estar parado para o E2E subir (#241).

### 3.9 Execução da revisão de código — decisões tomadas pelas frentes A a I

As frentes da [revisão](code-review-2026-09-23.md) decidiram, no caminho, o que o relatório deixava
em aberto ou não tinha previsto. Ficam aqui por área, uma decisão por assunto. As do autor estão
marcadas; as outras foram tomadas pela frente e valem até alguém revê-las.

#### D61 — Aprovar em rodadas, o corpo a revisar e apagar a importação

Complementa a D40, a D53 e o [ADR 0006](../adr/0006-a-importacao-e-apagavel.md) (frente B).

- **Rodadas.** Nó e trecho de corpo aprovados depois entram na posição do livro, e não no fim.
  Quando não há trecho seguinte no corpo para ancorar a posição, o trecho vai para o fim, sem
  aviso.
- **Corpo a revisar** é regra derivada, sem coluna, como a D40 manda: a última revisão do corpo é
  a `SYSTEM` com o resumo `BODY_FROM_SCAN` ("corpo recebido do scan"). *Conferir* grava uma
  revisão `USER` "corpo conferido"; corpo conferido conta como trabalho à mão e fica de pé quando a
  importação é apagada.
- **Apagar a importação** mede a edição à mão a partir da última escrita da aprovação no nó, e não
  da primeira: uma rodada posterior não conta como edição. O nó reaproveitado fica, mas perde o
  trecho e as âncoras que a importação acrescentou — só o trecho ainda idêntico ao que entrou. A
  confirmação conta também as figuras.

#### D62 — A revisão da proposta não perde nem inventa trabalho

Frente B.

- **Herança de revisão ao trocar de perfil (CAP-06).** Um item novo herda a revisão do antigo
  quando as áreas guardam razão mínima de 0,5, escolhendo a maior IoU; o texto revisado só passa
  entre tipos da mesma família (`SCAN_KIND_TRAITS.family`), e nada se herda de item já levado ao
  acervo.
- **O reconhecimento rebaixa.** Item cujo LaTeX veio do modelo na varredura deixa de ser
  *sugerido* e passa a *a revisar*: máquina que transcreveu não aceita em lote.
- **Perfil de uma coluna.** O perfil ganha a opção `singleColumn`, e o *Fundamentos* a usa.
- **B7 fica de fora, por decisão do autor.** O `book-fme-v1` mudou de comportamento com o
  `singleColumn` sem subir de versão, e a aprovação continua preferindo o perfil vivo ao retrato
  (STM-07, SPG-10). Fica aberto, e a versão sobe quando a B7 for feita.

#### D63 — Asset: a linha é do dono, o arquivo é do storage

Frente C.

- A linha de `Asset` é identificada por chave, dono, nome e tipo; a deduplicação é do **arquivo**,
  e quem a faz é o storage. Duas questões com a mesma figura têm duas linhas e um arquivo.
- O bundle de render da questão leva os recortes das âncoras dela.
- Sem `CALIBRE_LIBRARY_ROOT` o catálogo não abre, nem no modo local; uma subpasta da raiz é
  permitida. Biblioteca e livro que não combinam no upload dão 404, como na #175.
- Só PNG, JPEG, WebP e PDF são servidos sem sandbox; o resto sai com CSP `sandbox` e `nosniff`.

#### D64 — A lixeira e a exclusão quando há prova no meio

Frente D. O item do restaurar é decisão do autor.

- **Esvaziar a lixeira** deixa a questão que está numa avaliação — e os ancestrais dela — e a
  reporta (200, `held`), em vez de um 409 que trava a lixeira inteira.
- **Excluir um livro** com questão em avaliação é recusado com 409 nomeando as provas. Não tira a
  questão da prova.
- O asset fonte da questão apagada fica, com `questionId` nulo (D29); o arquivo de render sai do
  disco quando nenhuma linha cita mais a chave.
- **Restaurar um capítulo não traz de volta a subseção excluída antes dele** (autor). "Junto" é ter
  o mesmo `deletedAt`; a subseção excluída antes é restaurada à parte, depois que o pai voltar.
- Na colisão de `sortKey` ao restaurar, o nó entra logo depois do irmão que tomou a chave.

#### D65 — O token de concorrência é do texto, e revalidar é da aplicação

Frente D.

- Âncora, validação, renomear e mover nunca movem o `updatedAt`: o 409 é para quem disputou o
  texto, não para uma escrita derivada.
- O corpo do nó usa `DocumentNode.updatedAt` como versão, com a condição no `where`. O conflito
  oferece *Manter o meu texto* e *Usar o texto salvo*, e nenhuma saída descarta o rascunho calada.
- Revalidar a questão é da aplicação (`afterQuestionChanged`), em silêncio; a validação entra como
  último parâmetro opcional dos casos de uso. `isCorrect` que não é booleano dá 400.

#### D66 — A avaliação é de uma biblioteca, e o tipo de questão manda no gabarito

Frente E.

- `/avaliacoes` lê a biblioteca de `?biblioteca=slug`; sem ele abre a primeira em ordem pt-BR;
  slug desconhecido é 404.
- Questão na lixeira não entra em prova (409), e sortear com questão na lixeira é recusado com a
  lista. A semente vai de 0 a 2³¹−1.
- Alternativas e corretas vêm do plugin do tipo; tipo sem plugin não é sorteado (409). O gabarito
  é uma lista de letras por questão (`answers: Record<id, string[]>`). O escape de texto LaTeX é
  um só, em `latex/domain`.
- O contrato do plugin declara `hint` e `options` (quantas nascem e se só uma é correta); criar só
  aceita tipo com plugin; tipo sem plugin ou sem alternativas não é exclusivo.

#### D67 — O agente e o render

Frente F.

- O retrato da revisão vai à versão 2 (`snapshotVersion`, `type`, `sortKey`): reverter sincroniza
  as alternativas e restaura o tipo; o retrato v1 restaura sem tipo.
- O id da linha do diff carrega a impressão FNV-1a (8 hex) do valor anterior: aprovar vale sobre
  o estado que a tela mostrou, e não sobre o que mudou depois.
- "Uma correta só" depende do tipo e vem do banco (`checkAnswerKeyForType`); a exclusividade mora
  em `questions/domain/option-mutations.ts` e lê o plugin.
- `RenderResult.failureKind`: só a falha `document` entra no cache, e a ausência conta como
  `document`; falha passageira não grava `RenderJob`.
- A versão no hash do cache é a que o worker reporta (`RENDERER_VERSION` mais o carimbo da imagem);
  a app não lê mais `RENDERER_VERSION`.
- O worker recusa com 409 um `jobId` em andamento, e as rotas de render aceitam `force: true`.

#### D68 — O `.lbb` v3 é o backup inteiro, e o import só aceita ele

Frente G. A fase e a recusa das versões antigas são decisão do autor.

- **Fase de MVP: o backup vale daqui para frente** (autor). O `.lbb` v3 leva tudo, e o import
  aceita **só a v3**: v1 e v2 são recusadas com mensagem, sem migrador. Revê a D37 e a D42 no que
  diziam do migrador `v1 → v2`.
- O v3 leva a biblioteca inteira, **inclusive a lixeira** — uma questão excluída que uma prova ou
  uma revisão cita não pode sumir na restauração. Ficam de fora os artefatos de render, as
  varreduras do scan e os turnos do agente. Se o `legacyId` já existe no destino, a cópia entra
  sem ele.
- A colisão é procurada no escopo certo: a biblioteca pelo `legacyId`; o livro só dentro da
  biblioteca de mesma origem; a questão só dentro do livro que colidiu; `legacyUuid` e ISBN são
  globais. Gravar com colisão exige `acceptCollisions=1`.
- A coluna `Deleted` do legado é **descartada por decisão**: 0 linhas marcadas em todas as
  bibliotecas legíveis (ACV-13). Se uma biblioteca nova a trouxer marcada, ela vira capacidade
  lida como o `hasBanca`, e o nó vai para a lixeira (§6).

#### D69 — O CI e os testes barram de verdade

Frente H.

- O CI tem dois jobs: `verify`, sem TeX — os testes de compilação pulam de forma visível —, e
  `renderer-tex`, que exige o TeX.
- A fixture do Calibre mora num lugar só. Endereço de máquina dos testes vem do `.env.local`, e o
  teste que depende dele pula dizendo qual variável falta.
- `app/**` é raiz de composição e fica fora da regra de infraestrutura de módulo; domínio e agente
  não usam `import()` nem `require`, que escapariam do lint.
- A árvore roda o mesmo contrato (`tests/support/tree-contract.ts`) contra o dublê em memória e
  contra o Prisma.

#### D70 — A borda HTTP: o contrato é um tipo, e o erro tem tradutor — [ADR 0010](../adr/0010-o-contrato-da-rota-e-um-tipo.md) · [ADR 0011](../adr/0011-a-borda-traduz-o-erro.md)

Frente I (I4, I8) e o achado STE-02/STM-06.

- **Contrato.** O tipo de resposta de cada rota que uma tela lê mora em
  `modules/<m>/application/*-contract.ts` (ou no DTO do módulo, como no scan). A rota anota a
  resposta com `satisfies`; o cliente da tela, em `modules/<m>/ui/*-client.ts`, importa o mesmo
  tipo e fala por `src/shared/http/api-client.ts` (`requestJson`, `sendJson`, `readReply`). O teste
  de contrato entrega a requisição do cliente à rota de verdade por `tests/support/route-fetch.ts`.
  Os hooks da tela moram na `ui/` do módulo.
- **Erro.** Uma tabela só, em `app/api/http.ts`, traduz erro de domínio em status e código
  (`withErrors`, `toErrorResponse`): 400 é pedido mal formado, 409 é o estado que recusa, 404 não
  distingue "não existe" de "não é seu", 422 é o arquivo que não serve, 503 é o serviço de fora. O
  que a tabela não conhece é 500 com JSON e o detalhe no log, nunca no corpo.
- **Validação.** Escrita à mão na rota, e no domínio quando é ele quem sabe se o dado serve. Zod
  onde o schema é rico — o `QuestionPatch`, o `.lbb`, a resposta da IA no scan, o JSON gravado da
  proposta e as operações de revisão do scan. A saída não é validada em tempo de execução: é
  tipada pelo contrato. Isso substitui o "Zod na entrada e na saída" da §4.4.

#### D71 — Uma raiz de composição, a regra no caso de uso e um dono por escrita

Frente I (I2, I3, I5, I6, I7, I9).

- **Composição.** `src/infrastructure/composition.ts` decide qual implementação atende cada porta
  — `storage()`, `aiProvider()`, `visionRecognizer()` —, lendo `env()`, que valida o ambiente uma
  vez por processo. São funções, e não container nem service locator. O render tem a sua em
  `rendering/infrastructure/render-wiring.ts`, e o scan em `scan/infrastructure/scan-deps.ts`.
  `tests/composition-root.test.ts` recusa `new` de adaptador concreto fora do dono, e leitura solta
  do ambiente.
- **Casos de uso.** A regra que estava na rota ou no adaptador (avaliação, captura, lixeira, turno
  do agente, importação) passou para `application/`, com a porta declarada no próprio arquivo do
  caso de uso; a infraestrutura fica com as consultas.
- **Um dono por escrita.** O escritor de nó (`document-tree/infrastructure/prisma-node-writer.ts`)
  grava nó, questão e âncoras; o de questão (`questions/infrastructure/prisma-question-writer.ts`)
  é o único que cria questão. `appendRevision` (`revisions/infrastructure`) é o único lugar que
  numera revisão. Papel de âncora desconhecido no `.lbb` vira `CONTINUATION`.
- **Ciclos.** `document-tree ↔ questions` é o único ciclo entre módulos, nomeado: o nó carrega a
  questão, e separar os dois é decisão de agregado. `tests/module-cycles.test.ts` quebra a suíte no
  quinto. O índice fracionário foi para `shared/ordering`.
- **Primitivas neutras.** Uma camada de texto do PDF (`shared/pdf-text`), lida pela linha de base
  nos dois leitores, o do navegador e o do scan; um cliente do endpoint OpenAI-compatible
  (`src/infrastructure/ai/openai-compatible`), que o agente e a visão usam, com imagens.
- **Scan.** Os traços de cada `ScanKind` moram numa tabela (`SCAN_KIND_TRAITS`), e os conjuntos
  derivam dela; as passadas depois da proposta têm contrato (`ScanPass`), e o cancelamento é
  conferido depois de toda passada.

#### D72 — O fluxo que o repositório pratica

Frente I (I1), achados STE-18, STM-05, STM-18, STE-19 e STM-15.

- **Server Component lê direto.** Página e layout leem o read model da infraestrutura do módulo
  (`read*`, `list*`, `server-only`) sem passar por rota: ler não tem regra que um caso de uso
  guarde, e uma rota no meio seria um `fetch` do servidor para ele mesmo. Escrita nunca: toda
  escrita passa por Route Handler e caso de uso. O read model devolve projeção — fatos e DTO —, e
  não objeto Prisma.
- **A pergunta de controle da D23** ganha a terceira condição: um caso de uso que precisa rodar em
  teste sem I/O real justifica a interface, desde que o dublê exista.
- **Onde mora o adaptador.** No `infrastructure/` do módulo dono. `src/infrastructure` guarda só
  o que é de todos: a raiz de composição, o cliente do banco, o storage local, o cliente de IA e o
  caminho de escrita do agente (`src/infrastructure/agent`, fora do módulo porque o lint proíbe o
  módulo do agente de alcançar o banco). As pastas que só tinham `.gitkeep` — `postgres/`,
  `vercel-blob/`, `rendering/worker/` e o módulo `ingestion` — saíram, e `revisions` ganhou código
  (D71); a §4.6 tem a árvore real.

#### D73 — "Ver fonte" é a terceira coluna, que cede espaço — *revisa a D43*

Registrada pela revisão (SPG-09): o código mudou em 2026-09-16 (`4c1e64b`, e o corpo do nó em
`51b0fec`) sem decisão escrita.

A D43 recusou a terceira coluna por medida: com o painel do agente aberto, o editor caía a
~240 px em 1366×768. O editor resolveu isso de outro jeito: o PDF entra como terceira coluna, só
com *Ver fonte* ligado, e quando o espaço acaba **as colunas da direita cedem juntas**, até 160 px
cada, antes de o editor ceder; o editor tem piso de 420 px, conferido pelo `e2e/layout.spec.ts`, e
só abaixo disso desce até 200. As larguras são preferência da pessoa, e encolher não grava nada.
O botão subiu para a barra, ao lado de *Preview*.

O resto da D43 continua: abre na página da âncora, acompanha a troca de questão, a escolha é
lembrada por livro e some em questão sem âncora. **Pede confirmação do autor**: a medida que a
D43 usou para recusar não foi refeita com o painel do agente aberto.

#### D74 — A regra de idioma que vale

Frente I (I10). Substitui a linha "Idioma" do README e completa a D54.

- **Identificadores em inglês**: tipos, funções, campos, constantes, nomes de arquivo de código e
  de script, rotas de API, códigos de erro e schema. O termo do glossário entra pelo identificador
  que o `CONTEXT.md` dá entre parênteses (`Workspace`, `Publication`, `DocumentNode`).
- **Em pt-BR**: documentação, comentários, texto de tela e mensagem que chega à pessoa — e o texto
  de tela segue o glossário, com os _Avoid_ valendo para ele. Também em pt-BR: **mensagens de
  commit**, como o histórico inteiro, e **o nome e a descrição dos testes**, que são frases sobre
  comportamento (`asset-escopo-no-servidor.test.ts`, `it("…")`). O teste que leva o nome de um
  módulo segue o nome do módulo.
- **Dado não é identificador.** Valores gravados ou trocados com outro lado ficam como são: os
  campos do legado (`latexResposta`), os públicos do render (`"aluno"`, `"professor"`), a
  localidade da IA (`"remota"`, `"sem-ia"`).
- **Caminho de página é endereço.** `/publicacoes`, `/publications/[id]/ingestao` e os demais
  ficam como estão: renomear custa redirecionamento e link guardado. O que a pessoa **lê** — rail,
  título, breadcrumb — segue o glossário.
- **O português que sobrou** é renomeado quando o arquivo for mexido, começando pelo que sai dele
  (exportado e campo de tipo exportado). Não há passada global. A revisão apontou e a frente I
  renomeou a segmentação (`segmentPage`), a camada de texto (`TextPage`), a separação de
  alternativas (`splitAlternatives`), o público do render (`RenderAudience`), a herança de
  metadados (`InheritedMetadata`), o resumo do livro (`BookIssue`, `SourcePdfSummary`), os
  conflitos de importação (`ImportConflict`), a localidade da IA (`aiLocality`), `ScanWorkspace`
  (`ScanReview`) e os scripts `relink-legacy-library.ts` e `close-merged-issues.sh`.

#### D75 — O que a revisão do conjunto corrigiu, e o que fica declarado

Revisão de código em dois eixos sobre `6dc8662..41b4766` (frentes B a I), em 2026-10-29.

- **Apagar a importação mexe no enunciado com histórico.** Quando o trecho retirado está no
  enunciado de uma questão que a importação não criou, a escrita grava uma revisão `SYSTEM` com o
  estado inteiro da questão e revalida (complemento da D61 e da D65).
- **Restaurar escolhe a `sortKey` dentro da transação.** A regra (`restoredSortKey`) é do
  domínio; a porta `restoreMany` lê os irmãos vivos na mesma transação em que restaura.
- **Um teto só para o `.lbb`: 1 GB** (`MAX_ARCHIVE_BYTES`), no corpo da rota, no total que o
  leitor descompacta e na exportação, que recusa com `export_too_large` em vez de gerar um arquivo
  que não volta. O `next.config.ts` leva `experimental.proxyClientMaxBodySize` ao mesmo valor: com
  o `proxy.ts` ativo, o Next cortava em 10 MB, calado, o corpo de toda requisição (completa a D68).
- **Id vindo do corpo passa por guarda de escopo.** `agentRunId` precisa ser de um turno sobre a
  mesma questão (404 `agent_run_not_found`); a transcrição e a proveniência só vão para a âncora
  do recorte informado. `tests/body-id-scope.test.ts` varre `app/api/**/route.ts` e exige, para
  cada id lido do corpo, um guarda alcançável com linha na tabela de erros, ou o motivo escrito de
  ser o próprio escopo.
- **A regra da lixeira é do domínio** (`planTrashPurge`): o adaptador responde fatos e apaga o
  que mandarem (D71).
- **A raiz de composição devolve porta**: `aiProvider()` é um `ConfiguredAiProvider` (a porta mais
  as capacidades do endpoint). A geometria normalizada mora em `src/shared/geometry`. O modo do
  reconhecimento é vocabulário do domínio (`RECOGNITION_MODES`).
- **A tela fala pelo cliente** (ADR 0010): conferir o corpo (`POST …/body/confirm`, antes
  `…/body/conferido`), a lixeira e o import ganharam contrato e cliente; os clientes da questão,
  do agente, da captura e do scan passam pelo `api-client` (`readLenientReply` para quem tolera
  corpo que não é JSON).

**Declarado, e não corrigido:**
- **Tipo sem plugin** (STM-02) não ganhou um estado explícito de "tipo não suportado": na
  aprovação do scan ele cede ao padrão do perfil, e um teste prende isso. Um estado novo mexeria nos
  DTOs da árvore e da busca, e nenhum perfil gera tipo sem plugin hoje.
- **Dois `waitForTimeout(2_000)`** continuam nos E2E (`questao.spec.ts` e `hidratacao.spec.ts`),
  depois de um estado positivo: esperam erros tardios do Monaco, que não têm estado observável
  (TST-15).
- **O aplicador de patch recusa alternativa de outra questão** (400
  `option_from_another_question`) e o `book-fme-v1` ganhou `singleColumn`: os dois foram além do
  que os achados pediam, e ficam — o primeiro fecha um caminho que deixava a questão sem correta,
  e o segundo é o que a B7 adiada vai versionar.
- Ainda há `fetch` direto em telas menores (`/api/search` da bancada, `DiagnosticsView`,
  `trash-dialog`, `use-render.ts`) e respostas do scan sem `satisfies` (get, review, reprocess,
  start, switch-profile), que passam a seguir a ADR 0010 quando o arquivo for mexido.

#### D76 — O item de teoria guarda o parágrafo inteiro, e a primeira frase vira o título

Decidido com o autor em 2026-11-10, na homologação do *Fundamentos* vol. 1. O "1. Chama-se
**proposição** ou **sentença**…" aparecia na árvore como "Questão 1", e a primeira frase tinha
sumido: o motor tratava a linha do número como título, e título sem nome não leva o texto a lugar
nenhum. A metade seguinte, "sificada em verdadeira…", caía no corpo, e o modelo de visão a
descartava como pedaço de palavra. Foram 73 das 159 subseções do volume.

- **É no motor, para todos os perfis.** Título sem nome cujo parágrafo emenda no número passa o
  texto ao corpo: o texto começa na linha do número, e o rótulo sai dele e do LaTeX reconhecido.
- **O título é a primeira frase**, até o primeiro ponto ou dois-pontos ("Há expressões como:"),
  tirado do **texto reconhecido** e convertido em texto simples — a camada de texto entrega
  "Quando A  B", sem o ⊂.
- **Título com nome e símbolo ilegível** ("Conectivo " seguido de um caractere da área privada, ou
  de controle): a camada de texto continua mandando, e do reconhecimento sai **só o símbolo** de
  cada buraco, encaixado entre os vizinhos que os dois leem igual. O modelo de visão, diante de um
  recorte de uma linha, inventa — no ensaio, um parágrafo inteiro depois de "Operações em ℤ" e um
  "P → Q" depois de "Condicional →". Sem encaixe exato, o título fica como estava; até o
  reconhecimento rodar, o item é *suspeito*. Título legível ("Condicional →") não muda.
- **Caractere de controle é símbolo ilegível**, como o da área privada: a fonte do *Fundamentos*
  entrega U+0001 no lugar do ≥ em 16 trechos do vol. 1, e o `pdflatex` também o recusa.
- **O corpo traz o parágrafo inteiro**, a primeira frase inclusive, sem o número, que é o rótulo.
  O título é rótulo de árvore; o negrito e as fórmulas moram no corpo.
- **O negrito vem da camada de texto**: as palavras que o PDF diz estar em negrito ganham
  `\textbf` no LaTeX reconhecido. O modelo não é perguntado.
- **Nó sem título se chama pelo tipo**, em português: "Subseção 1", "Seção IV". Só questão é
  "Questão N". O cabeçalho do editor deixa de mostrar o tipo em inglês.
- **A versão do motor sobe** (`ENGINE_VERSION`), porque a proposta muda: um novo scan não reabre
  a execução velha. O teste que obriga a subir continua com a B7 (#251), adiada.
- **O vol. 1 se conserta no lugar** (`scripts/repair-theory-items.ts`): os nós afetados ganham
  título e corpo a partir das páginas que a execução guardou, lidas pelo motor de hoje, e de um
  novo reconhecimento só do trecho de cada nó. O trecho antigo é achado onde estiver no corpo —
  depois da figura que o livro põe ao lado, e na forma que a aprovação da época gravou —, e o nó
  editado depois da aprovação é pulado com o motivo. A revisão é `SYSTEM` com o resumo da
  aprovação, para o corpo continuar *a revisar*. Idempotente. Ensaiado numa cópia do acervo; no
  acervo, quem roda é o autor.

#### D77 — A Resposta da questão, e os gabaritos do livro que a preenchem

Decidido com o autor em 2026-11-11, ao pedir o livro inteiro em LaTeX. O *Fundamentos* imprime
dois gabaritos — o dos exercícios (p. 278–320 no vol. 1) e o dos vestibulares (p. 412–420) — que
o scan pulava desde a ADR 0009.

- **A questão ganha a Resposta** (`answerLatex`): o resultado final, sem o caminho ("círculo de
  centro 0 e raio 2r", "F, V, V, V e F"). Não é o gabarito, que é das alternativas, nem a
  resolução, que é o caminho (CONTEXT.md). Aba própria no editor, seção no preview, e o gabarito
  da avaliação a mostra na questão sem alternativas. Coluna nova com `ALTER TABLE ADD COLUMN`.
- **A zona de gabarito diz de quem são as respostas** (`answersTo`: exercícios ou questões), e o
  perfil diz onde uma resposta começa e o que a fecha. Cada "135." vira um item `ANSWER`, com
  texto, regiões, matemática e figuras como qualquer outro.
- **A aprovação leva a resposta à questão do mesmo número desta execução.** A letra sozinha
  ("36. d") marca a alternativa; o resto — soma, V/F, aberta, discursiva — vai à Resposta, com as
  figuras. Questão de outra importação não recebe: apagar esta importação não desfaria.
- **As colunas da página de respostas vêm das respostas.** A detecção genérica pede linhas dos dois
  lados, e a coluna de gráficos tem quatro ou cinco: a calha é o começo de resposta que nenhuma
  linha atravessa. Várias respostas na mesma linha ("90. a  91. a  92. b") viram uma linha cada.
- `scan-engine@4`. No vol. 1: 450 respostas de exercícios e 360 de vestibulares, todas com alvo;
  o que falta o livro não imprime.
- **No PDF da questão**, a Resposta sai em todo tipo, só na saída de professor, depois da
  Resolução. A Resolução da discursiva saía com o rótulo "Resposta." e passa a sair "Resolução.":
  com os dois campos, eram dois blocos "Resposta".
- **No gabarito da avaliação**, a Resposta só aparece na questão sem alternativas; havendo alguma,
  a tabela ganha coluna de parágrafo. A versão do professor da avaliação ainda não a mostra.
- O `.lbb` v3 sem o campo abre com `""` — a versão do formato não sobe. O snapshot de revisão da
  questão passa à v3, e o snapshot antigo restaura a Resposta vazia.

#### D78 — A recaptura do Fundamentos vol. 1, e o perfil que serve de base para outros

Decidido com o autor em 2026-11-11: apagar a importação do vol. 1 e capturá-lo do zero, em lotes
de páginas, conferindo cada lote contra o PDF — e deixar o `book-fme-v1` pronto para ser clonado
para outros livros. O que a conferência mostrou virou regra:

- **Cobertura, linha a linha.** A medida que importa é a linha do PDF que não cai em item nenhum.
  Ela pegou o que as contagens não mostravam: a Apresentação (capítulo sem número), os dois
  APÊNDICES (capítulo com o rótulo do livro e sem número), o apêndice do cap. III e as seis
  LEITURAS (seção sem número — a LEITURA entrava no enunciado do último exercício), o título de
  seção em duas linhas, e a lista de siglas (zona em colunas, uma nota por sigla). A contracapa
  fica de fora. No vol. 1, sobram fora só folha de rosto, créditos e títulos de grupo das respostas.
- **A letra desenhada não é figura.** O livro desenha ∧ e ∨ como traço; o motor os agrupava em
  "figuras" com pedaços do enunciado dentro. Traço do tamanho de uma letra — e chave, colchete
  ou barra de até 2,5 corpos —, sobre uma linha de texto, sai antes de agrupar.
- **O desenho vale só dentro do recorte.** O Venn da p. 44 desenha os círculos maiores que a
  figura e os corta com um *clip*; a caixa sem o recorte subia três exercícios, que iam no
  arquivo da figura e sumiam do reconhecimento. O leitor acompanha o recorte em vigor, e o
  caminho que não se pinta (`endPath`) não é desenho.
- **A tabela na moldura é `tabular`.** Quando o que a figura engole — ou o que está dentro de uma
  moldura de dois traços — forma uma grade, a figura é tabela: o reconhecimento dá a forma e o
  cabeçalho que a camada de texto não lê, e a camada de texto dá as células, que o modelo troca
  (um V por F na p. 17). Se as grades não batem, fica a imagem. No vol. 1: 42 tabelas.
- **O recorte do texto não leva as figuras.** Elas saem em branco do recorte que vai ao
  reconhecimento; senão, a tabela saía duas vezes e o gráfico deixava os rótulos como texto.
- **O reconhecimento vai em pedaços de poucas linhas** (até ~100 pt, cortados só no espaço de
  sobra entre linhas). O `gemma3:12b` errava "3/2 = 6/4" e "4 ≤ 3" num recorte de página, a 200,
  300 e 400 dpi, e acertava num de três linhas. Era o único modelo de visão do Ollama local: o
  `gemma4` devolveu vazio, o `qwen3.5` não aceita imagem.
- **Cada pedaço é conferido contra a camada de texto**, por número, V/F e palavras: o modelo
  inventou uma tabela-verdade que o livro não tem (p. 18), escreveu uma página sobre "Aplicações
  da Integral Definida" no lugar de uma LEITURA (p. 46), trocou a pergunta do exercício 51. O
  pedaço que diverge vai de novo em metades; se ainda diverge, fica o texto da camada do PDF —
  sem o símbolo que ela não lê, mas sem inventar. Na página escaneada, o modelo é a única leitura.
- **O item cujo reconhecimento difere do PDF em números ou V/F fica *suspeito*** com o porquê
  ("falta 4; sobra —"). O expoente perdido ("3⁴" virou "34") não é pego: os dígitos são os mesmos.
- **A máscara devolve a linha que só encosta na figura**: a linha cujo meio está fora dela é do
  texto, e não rótulo.
- **Compilar nó sem corpo é 422**, e não erro interno.
- **A figura é de quem começou antes dela, ou de quem começa ao lado** (`scan-engine@5`). Ia
  para quem começava logo abaixo: o diagrama da resposta 21 caía na 22, os gráficos do exercício
  144 na seção seguinte. Fica com o de baixo só a figura ao lado da primeira linha dele (o gráfico
  à direita do "80.") e a arte acima do título do capítulo. 81 das 696 figuras mudaram de dono,
  conferidas página a página.
- **O fundo atrás do texto não é figura.** O retângulo com quatro parágrafos dentro, que não é
  grade, sai antes de agrupar: o rosa da LEITURA da p. 211 e o cinza da solução da p. 111
  viravam figura de meia página, e a máscara apagava o texto — sem a conferência perceber,
  porque a camada de texto ficava atrás da mesma máscara.
- **O negrito em Markdown do modelo** (`**função constante**`) vira `\textbf` na aprovação, e o
  título do item de teoria guarda fração, letra grega e grau ("x = -b/a", e não "x = -ba").
- **O NUL da fonte** (o "<" do vol. 1) vira um caractere da área privada (`scan-engine@6`): o
  banco cortava o texto do item nele — 39 linhas em 12 páginas paravam no meio.
- **A conferência afinada.** O nome do ambiente não é palavra (seis `\begin{cases}` eram seis
  "cases" a mais, e o sistema do exercício 174 virava a camada embaralhada); onde a camada só tem
  rótulos, o modelo pode trazer no máximo seis palavras a mais (a área do trapézio inventada no
  exercício 142); e o pedaço que segue discordando fica com o modelo quando a camada tem buraco
  no lugar do símbolo e as palavras batem — a divergência é de número, e o item fica suspeito.
- **Compilar o livro inteiro, documento a documento**, é a última conferência: 83 de 1.120
  falhavam. 71 eram a conta que o modelo escreve sem delimitador e o "R$" sem escape — na
  aprovação, o parágrafo só de conta vai para `\[ \]` e o "R$" vira "R\$" —, e 9 eram √, ⋅, ⊥ e
  letras gregas soltos no texto, que agora vão à matemática.
- **Cada varredura recorta as figuras de novo**: o vol. 1 acumulou 16 mil assets. Sem índice em
  `source_anchors.cropAssetId` e `assets.questionId`, a busca das figuras de uma questão varria
  todas as âncoras para cada asset, e compilar uma questão levava 3,7 min — o worker, 155 ms. Com
  os índices, 91 ms. A coleta dos recortes de execuções apagadas fica como dívida.
- **Na recaptura, a correção do dono da figura refez a aprovação sem refazer o reconhecimento**
  (horas de modelo local): a importação foi apagada e varrida de novo, e um script de trabalho,
  fora do produto, devolveu a cada item o reconhecimento da execução anterior pela mesma chave e
  o mesmo texto. Só os itens cujo recorte mudou foram de novo ao modelo.
- **O perfil de referência**: `scan:clone-profile` deriva um perfil novo do `book-fme-v1` (id,
  rótulo, versão 1, registro), e `scan:measure` mede um perfil contra um PDF sem banco nem modelo
  — zonas, itens, respostas, tabelas e as linhas fora de qualquer item. O guia é
  `docs/_atual/perfil-de-captura.md`.

#### D79 — O preview rápido mostra a figura, em PNG

Pedido do autor em 2026-11-11: no preview rápido, a figura do `\includegraphics` era só a moldura
com o nome ("figura: figura-p410-4cba19e1.pdf"). Agora ela aparece:

- **Pelo nome citado.** O nome que `assetLatexName` escreve carrega o começo do sha256; a rota
  `GET /api/publications/:id/figures/:name` acha o asset no workspace da publicação, confere o
  nome inteiro (a mesma regra de `citedAssets` na compilação) e devolve a imagem.
- **Em PNG.** O recorte do scan é PDF — vetorial, para o LaTeX —, e `<img>` não abre PDF: a
  primeira página vira PNG a 200 dpi, pelo mesmo leitor pdf.js do scan. PNG e JPEG vão como
  estão; SVG não, porque aberto como documento executaria script (#257).
- **Com cache imutável.** O nome muda quando o conteúdo muda, então o navegador guarda a imagem
  para sempre (`private, immutable`), e o servidor guarda as últimas 256.
- **Sem HTML injetado.** É `<img>` com endereço do próprio app, num fundo de papel
  (`--surface-paper`) — o recorte é transparente e sumiria no tema escuro. Sem endereço, ou se a
  imagem não vem, fica a moldura com o nome.
- O posicionamento do ambiente (`\begin{figure}[H]`) deixou de aparecer como texto.

#### D80 — Os outros dez volumes do Fundamentos, e o que eles ensinaram ao motor

Em 2026-11-11 os vols. 2 a 11 passaram pelo perfil do vol. 1 (`book-fme-v1`, agora versão 2), um
volume por vez no modelo local, com inspeção por amostragem a cada entrega. O que a inspeção e a
compilação acharam virou regra do motor ou da compilação, e não conserto de volume:

- **O perfil, versão 2.** A resposta com o número colado ("145.a) 3") também abre; a zona de
  respostas começa na página do título grande, sem o cabeçalho corrente (vol. 11); e o título
  "Significado das siglas de vestibulares" é casado inteiro — com `startsWith`, a linha do
  sumário abria a zona, e o livro inteiro virava siglas (a aceitação do corpus pegou).
- **`scan-engine@7`**: o ASCII que a fonte MathematicalPi entrega no lugar do símbolo ("5" no
  lugar de "=") vira símbolo ilegível, e o item vai ao modelo. Nos vols. 3 a 8 e 10, milhares de
  contas saíam trocadas, e o vol. 7 aprovado foi apagado e refeito.
- **`scan-engine@8`**: o expoente e a fração em fonte de texto — corpo até 85% do da linha, fora
  da linha de base — contam como matemática. No gabarito do vol. 5, "5¹⁰" saía "510".
- **`scan-engine@9`**: o recorte do item fecha antes do vizinho na mesma altura. Na grade de
  exercícios (vol. 8, p. 137) e na linha com duas respostas (vol. 6, p. 214), o recorte da coluna
  inteira levava os dois itens ao modelo: 68 itens do vol. 6 e 58 do vol. 8.
- **`scan-engine@10`**: a fração no corpo do texto com a barra desenhada — "L/2" na fonte e no
  corpo do texto, um acima e outro abaixo de um traço — manda o item ao modelo. A camada lia
  "L 2" (vol. 4, questão 73); no vol. 9, 175 itens a mais vão ao modelo.
- **A conferência: o nome do operador não é palavra.** A camada lê "lim" — e "xlim", com a
  variável de baixo colada —, "sen", "cos", "log"; o `\lim` e o `\sen` do modelo não viram texto.
  A leitura certa era recusada e ficava a camada embaralhada: 64 itens do vol. 3 (trigonometria),
  85 do vol. 8 (limites), 54 do vol. 2 (logaritmos).
- **O preâmbulo declara o que o acervo traz cru**: os operadores da notação brasileira (`\sen`,
  `\tg`, `\cotg`…, que o modelo escreve como o livro imprime) e os caracteres Unicode que o
  pdflatex não conhece (a seta ➞ dos limites, ∆, ∫, ∑, ⩾…). Vale para o que já foi aprovado:
  o vol. 8 passou de 604 para 669 de 682 documentos compilando sem aprovar de novo.
- **A aprovação conserta mais LaTeX do modelo**: a palavra acentuada e o º dentro da conta, o
  circunflexo combinado do ângulo, `\choose`, o `#` solto, a matriz solta e a linha de conta solta
  num parágrafo misto. O texto da camada leva índice e expoente em Unicode ("log₃") à matemática.
- **Refazer sem pagar o modelo de novo.** Um volume refeito devolve a cada item o reconhecimento
  da execução anterior — mesma chave, mesmo texto e **mesmo recorte**: o que o motor novo recorta
  diferente é o que o modelo leu diferente, e vai de novo a ele.
- **A conferência corta a resolução que o modelo inventa**: "Obtenha a equação da reta…" saía com
  a resolução embaixo (vol. 1, 181–184), ou com alternativas a) a e) num exercício aberto. A cauda
  sem palavra, com número que a camada não tem, sai — no reconhecimento e na aprovação.
- **Perfil `book-fme-v1@3`**: a zona de vestibulares é lida em colunas quando a maioria das
  páginas dela não tem linha larga. Só o vol. 9 é assim (73 de 75 páginas); lida como uma coluna,
  misturava as duas, e 58% das questões dele saíam graves. Refeito, ganhou 18 questões.
- **A aprovação**: o ângulo com circunflexo da geometria ("$\widehat{BÂM}$", "\hat{B}" solto) e o
  número que o modelo escreve dentro da conta da resposta ("$423.\frac{45}{4}$").
- **A árvore de um livro com mais de 999 questões** abria com 500 (limite de parâmetros do
  libSQL): as questões vêm em pedaços.

**A revisão por agentes (12/11).** Cada questão dos 11 volumes — cerca de 9.500 — foi comparada
com o recorte do PDF: o Haiku lê e o Sonnet confere o que foi marcado grave (cerca de 100 M de
tokens). A amostra de 15 por volume escondia o tamanho do problema: 16% a 49% das questões tinham
defeito que muda o sentido (fração e expoente achatados, sinal e relação trocados, rótulos de figura
no enunciado, resolução inventada, vizinho junto). As correções verificadas foram aplicadas pela
API — backup do banco antes, cada questão compilada e desfeita se não compilasse, antes e depois
num diário —: cerca de 2.900 questões. Numa nova revisão de amostras das corrigidas, 75% a 80%
saíram fiéis e 10% a 20% ainda graves (alternativa que faltava, correção parcial). As correções que
os agentes escreveram como instrução ("enunciado: …", "trocar … por …") foram achadas e desfeitas.

- **Limites conhecidos**, sem regra ainda: o intervalo "]a; b[" às vezes volta do modelo como
  "[a; b]"; os rótulos das figuras de geometria entram no enunciado; o modelo perde o sinal de
  menos da fração do gabarito e o radical ("5 3 cm"); em algumas páginas o recorte do app falha no
  canvas nativo ("Value is none of these types String, Path") e o item fica com a camada.

#### D81 — A subquestão é nó, filho da questão ([ADR 0012](../adr/0012-a-subquestao-e-no.md))

Em 2026-11-25 as partes de uma questão (`a)`, `b)`; `I.`, `II.`) deixaram de ser um `enumerate`
dentro do enunciado e passaram a ser nós `QUESTION` filhos da questão-pai. A decisão revisa a linha
ITEM/SUBITEM do [ADR 0002](../adr/0002-tipos-do-scan-no-acervo.md), e o glossário ganhou
"Subquestão", livre e presa (`CONTEXT.md`).

- **A causa do defeito.** Dois problemas, um em cima do outro. O perfil `book-fme-v1` lia os
  exercícios em coluna única, linha a linha, e a grade `a)`/`e)` lado a lado saía a, e, b, f… (o
  commit `a429479` tratou só a zona de vestibulares do vol. 9). E os itens viravam um `enumerate`
  num campo só, com a resposta de todas as partes num bloco: sem lugar para comentar uma parte à
  parte, sem como sortear ou pontuar uma parte.
- **O modelo.** A subquestão é filha da questão-pai, com `Question` própria: texto, resposta e
  resolução. O pai guarda o enunciado comum e, agora, instruções e a marca "embaralhável" (padrão:
  não). A **ordem** é a da letra do livro, e a letra é uma projeção da ordem — apagar ou mover uma
  filha renumera, e ninguém digita "c)". **Livre** é a que pode ser tirada de uma prova; **presa**
  é a que as alternativas citam ("só I", "I e II") e entra sempre. O texto que o livro imprime
  depois da lista volta para depois dela por uma linha-marca, `% [subquestoes]`.
- **A captura.** O `book-fme-v1@4` usa o mesmo divisor, e uma passada nova (`CLASSIFYING_STRUCTURE`)
  consulta a IA local antes da aprovação. O modelo só classifica a estrutura, e só decide quando os
  rótulos dele casam com os marcadores do texto: o `gemma3:12b` responde confiança 1,0 em quase
  tudo, e por isso o limiar não discrimina — o que vale é a conferência contra o texto. Dos 54
  duvidosos, 14 foram resolvidos e 40 negados.
- **A correção no lugar** (`scripts/split-subquestions.ts`) refez os livros já aprovados, sem
  recapturar. O ensaio numa cópia deu os mesmos números da aplicação: 1.679 questões
  reestruturadas (1.570 viraram pai; 109 listas `a)`–`e)` com resposta de uma letra viraram
  múltipla escolha), 6.096 subquestões (376 presas) e 199 em "Com problema", com a tag
  `subquestoes-revisar`. No vol. 1: 281 reestruturadas, 1.284 subquestões, 51 a revisar. Backups em
  `/mnt/bak/LatexBookBank/2026-11-25/`: banco e storage antes de tudo, mais
  `antes-subquestoes-vol1.db` e `antes-subquestoes-demais.db`.
- **As respostas de julgamento** ("b, d: falsas; a, c: verdadeiras", "V, F, F, V") são repartidas
  pelas filhas (`scripts/resplit-answers.ts`): só quando toda letra recebe exatamente um valor.
  No acervo, resolveu 9 dos 107 pais a revisar; os outros são listas sem valor ("a, b, c, f"),
  sim/não ou resposta com figura, e ficam para a mão de propósito.
- **A avaliação.** A prova leva o pai inteiro: a livre pode sair, a presa não. Os pontos são
  distribuíveis pelas filhas. A variante ganha "Embaralhar subquestões", numa segunda passada do
  PRNG — as variantes antigas não mudam. A subquestão de múltipla escolha tem alternativas, e a
  ordem gravada fica visível.
- **O editor.** Árvore com `a)`, "Adicionar → Subquestão", e instruções, embaralhável e presa no
  pai. "Desfazer divisão" recusa quando uma filha foi editada por pessoa ou quando a questão já
  nasceu dividida na captura: nos dois casos não há como saber o que juntar sem perder trabalho.
- **O preview tinha dois defeitos que a mudança expôs.** O MathJax listava os pacotes (`ams`,
  `mathtools`…) sem importar a configuração deles: `cases` e `pmatrix` saíam "Unknown environment"
  num `merror`, que a máscara CSS pinta como barra preta — era a barra preta da Questão 2 do vol.
  1. E o tokenizador do preview desembrulhava `\begin{…}` dentro de `$…$`.
- **Achados fora do escopo**, sem decisão ainda: cerca de 1.680 múltiplas escolhas do acervo sem
  alternativa correta marcada — o gabarito dos vestibulares nunca foi ligado às questões, e elas
  aparecem como `INVALID` quando revalidadas; e 4 nós `QUESTION_GROUP` pendurados numa questão do
  livro de Português, anteriores à mudança, que violam a regra nova da árvore.
- **Operação.** `AI_MODEL` do `.env.local` passou de `qwen3-coder:30b` (não instalado) para
  `qwen3:14b`, o mesmo do projeto DAG/Acervo Digital. No E2E, 2 specs novos (`subquestoes.spec.ts`)
  e o `scan.spec.ts` ajustado; 4 timeouts de cold start do `next dev` passaram ao repetir.
- **Figura e letra por visão** (`scripts/match-subquestion-figures.ts`). Quando as figuras não
  vinham na ordem das letras, a página vai ao gemma3 com uma caixa numerada em cada figura, e ele
  devolve os pares. Só vale emparelhamento completo; o texto é reescrito com cada figura junto da
  sua letra e o divisor faz o resto. No acervo: 70 das questões a revisar eram de figura; 29
  resolvidas (25 de enunciado, 4 de resposta), conferidas a olho em 10 recortes; 41 ficaram porque
  o número de figuras não bate com o de letras (figura do enunciado misturada às das letras).
- **Depois das duas correções**, 161 questões seguem com `subquestoes-revisar`.

---

## 4. Arquitetura

### 4.1 Topologia — modo local (o MVP)

```
┌── Máquina do autor ─────────────────────────────────────────────────┐
│                                                                     │
│   Next.js  ·  localhost:28080                                       │
│   Route Handlers · Use Cases · Domain                               │
│        │              │               │              │             │
│        ▼              ▼               ▼              ▼             │
│   Repository     StorageProvider  RenderExecutor  AiProvider        │
│        │              │               │              │             │
│        ▼              ▼               │              ▼             │
│    SQLite      LocalFileStorage       │           Ollama            │
│                 (filesystem)          │           :11434            │
│                       ▲               ▼ RenderBundle                │
│                       │      ┌──────────────────────┐               │
│                       └──────│ Renderer Docker      │               │
│                RenderResult  │ :28900 · sem egress  │               │
│                              │ pdflatex + pdftocairo│               │
│                              └──────────────────────┘               │
└─────────────────────────────────────────────────────────────────────┘
        Sem internet, tudo continua funcionando.
```

**Note a direção das setas do renderer (D35).** Ele recebe um `RenderBundle` e devolve um
`RenderResult`. Não toca no storage, no banco nem no workspace — quem persiste é a aplicação. É
isso que permite ao container ficar realmente sem rede de saída.

### 4.2 Topologia — modo cloud (futuro, provado na Fase 6.5)

```
    ┌─────────────┐                    ┌──────────────────────┐
    │   Vercel    │  ──RenderBundle──▶ │  Droplet · Docker    │
    │  Next.js    │  ◀─RenderResult─── │  ├─ latex-renderer   │
    └──────┬──────┘                    │  └─ backup job (D36) │
           │                           └──────────────────────┘
   ┌───────┼────────┐
   ▼       ▼        ▼
PostgreSQL Object  AI Provider
  (Neon)  Storage  OpenAI-compat
```

**Mesma imagem do renderer nos dois modos** (D27), e a aplicação continua sendo quem grava os
artefatos (D35). Renderer e backup são serviços distintos, ainda que no mesmo host (D36).

Topologia **candidata**. Marcas específicas não viram requisito de domínio.

### 4.3 Terceiro modo, apenas registrado (auditoria §27)

Um futuro *LatexBookBank Local Companion* — processo local com acesso autorizado ao filesystem,
scan de diretórios, hash, render local e Ollama — servindo uma interface hospedada na web.
**Não implementar.** A única obrigação hoje é não tomar decisão que torne isso impossível.

### 4.4 Fluxo obrigatório

*Reescrito na execução da revisão de 2026-09-23 (D70, D71, D72): o que segue é o que o repositório
pratica, e não mais o que o planejamento previa. A versão anterior pedia "validação Zod na entrada
e na saída" do Route Handler e não dizia nada do Server Component.*

**Escrita** — nada pula etapa:

```
UI (Client) · cliente tipado, modules/<m>/ui/*-client.ts  ─┐
  ↓                                                         │ o mesmo tipo
Route Handler · lê e recusa a entrada; anota a saída        │ application/*-contract.ts
                com `satisfies`  ───────────────────────────┘
  ↓            erro de qualquer camada → app/api/http.ts (uma tabela)
Application Use Case · a regra que cruza entidades; a porta no próprio arquivo
  ↓
Domain · regra pura; aceita `unknown` quando é ele quem sabe se o dado serve
  ↓
Repository / StorageProvider / RenderExecutor / AiProvider   ← interfaces
  ↓
Infraestrutura concreta · montada por src/infrastructure/composition.ts
  ↓
SQLite | PostgreSQL   ·   filesystem | Blob   ·   local | sandbox
```

**Leitura de tela** — o Server Component lê direto:

```
page.tsx / layout.tsx (Server Component)
  ↓
read model da infraestrutura do módulo (read*, list*, server-only) → projeção, não objeto Prisma
```

- **Validação de entrada.** Escrita à mão na rota (`readJson` e `BadRequestError` de
  `app/api/http.ts`, os leitores de `app/api/tree-parsers.ts`), e no domínio quando é ele quem
  decide se o dado serve (`publication-draft`, `library`, `node-body` e `question-blueprint`
  aceitam `unknown`). **Zod onde o schema é rico**: o `QuestionPatch` do agente, o `.lbb`, a
  resposta da IA no scan, o JSON gravado da proposta e as operações de revisão do scan. A saída
  não é validada em tempo de execução; é tipada pelo contrato
  ([ADR 0010](../adr/0010-o-contrato-da-rota-e-um-tipo.md),
  [ADR 0011](../adr/0011-a-borda-traduz-o-erro.md)).
- **Contrato.** O tipo de resposta da rota que uma tela lê mora em
  `modules/<m>/application/*-contract.ts`, ou no DTO do módulo. A rota anota com `satisfies`; o
  cliente fala por `src/shared/http/api-client.ts` (`requestJson`, `sendJson`, `readReply`) e
  importa o mesmo tipo. `tests/support/route-fetch.ts` entrega a requisição do cliente à rota de
  verdade, sem servidor, e é a costura dos testes `*-client-contract`. Hook de tela mora na `ui/`
  do módulo.
- **Erro.** A rota não traduz erro um a um: `withErrors` ou `toErrorResponse`, numa tabela só. 400
  é pedido mal formado, 409 é o estado que recusa, 404 não distingue "não existe" de "não é seu",
  422 é o arquivo ou candidato que não serve, 503 é o serviço de fora. O desconhecido é 500 com
  JSON, e o detalhe vai para o log.
- **Composição.** `app/**` é raiz de composição: página e rota montam os adaptadores. As portas
  transversais saem de `src/infrastructure/composition.ts` (`storage()`, `aiProvider()`,
  `visionRecognizer()`), que lê `env()` — o ambiente validado uma vez por processo. Funções, e não
  container.
- **Leitura de Server Component.** Ler não tem regra que um caso de uso guarde, e uma rota no meio
  seria um `fetch` do servidor para ele mesmo. A página nunca escreve. O read model devolve fatos
  e projeção; o rótulo, a rota e o ícone de uma linha são da tela.

**Prisma não é o domínio** (auditoria §40). As entidades do Prisma não determinam a modelagem, e
objetos Prisma não são o contrato público até o React — criar DTOs e projeções onde necessário.

### 4.5 Fronteiras protegidas por lint, não por disciplina

Testes/regras de boundary que falham o CI quando violadas (auditoria §37):

```text
domain/**  NÃO pode importar  prisma
domain/**  NÃO pode importar  next
domain/**  NÃO pode importar  @vercel/blob
domain/**  NÃO pode importar  node:fs
domain/**  NÃO pode importar  openai  (nem SDK de IA)
domain/**  NÃO pode executar  pdflatex
```

Mais as regras de camada: infraestrutura pode; application depende de interfaces; UI depende de
use cases e API. Nenhum componente React importa Prisma. O agente não tem caminho de escrita.

*Como estão hoje (`apps/web/eslint.boundaries.mjs` e os guardas da suíte):*

- Domínio, componente de módulo e agente não importam a infraestrutura de **nenhum** módulo, por
  alias ou por caminho relativo. `app/**` fica de fora: é a raiz de composição (D69).
- Domínio e agente não carregam módulo em tempo de execução (`import()`, `require`), que escaparia
  do lint.
- SQL cru só em `infrastructure/database/`.
- Radix só em `src/design-system/overlays/` (D13).
- `tests/architecture-boundaries.test.ts` prova que cada regra recusa o import errado;
  `tests/composition-root.test.ts` recusa adaptador concreto instanciado fora do dono e leitura
  solta do ambiente; `tests/module-cycles.test.ts` recusa ciclo entre módulos fora do único nomeado,
  `document-tree ↔ questions` (D71). Um teste, e não `import/no-cycle`: a regra do ESLint olha
  arquivo a arquivo e não vê o ciclo entre módulos.

### 4.6 Estrutura

*A árvore real, depois da execução da revisão de 2026-09-23 (D72). A do planejamento previa
`ingestion/` e `settings/` como módulos, o render em `src/infrastructure/rendering/worker/` e
pastas de `postgres/` e `vercel-blob/` à espera; nenhuma delas existe.*

```
/
├─ apps/web/
│  ├─ app/                          # App Router — raiz de composição: páginas e rotas
│  │  └─ api/http.ts                # ler o corpo, recusar o pedido e traduzir erro (D70)
│  ├─ src/
│  │  ├─ modules/<módulo>/          # domain/ · application/ · infrastructure/ · ui/
│  │  │     agents  assessments  assets  diagnostics  document-tree  latex  latex-knowledge
│  │  │     legacy-import  portability  preview  publications  questions  recognition
│  │  │     rendering  revisions  scan  workspaces
│  │  │     application/*-contract.ts  # o tipo da resposta que a tela lê (D70)
│  │  │     ui/*-client.ts             # o cliente tipado da tela, e os hooks dela
│  │  │     infrastructure/            # o adaptador mora no módulo dono, e não em src/infrastructure
│  │  ├─ design-system/             # tokens.css + componentes portados (.tsx); Radix em overlays/
│  │  ├─ shared/                    # o que não é de módulo nenhum
│  │  │     ports/                     # as fronteiras: Storage, Render, AI, MathRecognition, catálogo
│  │  │     config/env.ts              # o ambiente, validado uma vez
│  │  │     http/api-client.ts         # requestJson · sendJson · readReply
│  │  │     pdf-text/  ordering/  format/  authorization/  observability/
│  │  └─ infrastructure/            # só o transversal
│  │     ├─ composition.ts          # storage() · aiProvider() · visionRecognizer()
│  │     ├─ database/sqlite/        # o cliente Prisma
│  │     ├─ storage/local/          # LocalFileStorageProvider
│  │     ├─ ai/openai-compatible/   # o cliente do endpoint, do agente e da visão
│  │     └─ agent/                  # a única escrita do fluxo agêntico, fora do módulo do agente
│  ├─ prisma/
│  ├─ data/                         # SQLite + assets locais (fora do git)
│  ├─ e2e/                          # Playwright, num servidor próprio (D60)
│  └─ tests/                        # Vitest; tests/support tem os dublês e as costuras
├─ packages/render-contract/        # o RenderBundle e o RenderResult, dos dois lados
├─ services/renderer/  services/backup/
├─ docs/
└─ _antigo/                         # symlink read-only para o legado
```

O render tem o executor em `modules/rendering/infrastructure/render-worker-executor.ts` e a
montagem em `render-wiring.ts`; o scan monta o dele em `scan/infrastructure/scan-deps.ts`. A
segmentação da captura mora em `recognition/domain/segment-page.ts`, e o perfil `exam-v1` do scan
a chama (D54, corrigida).

### 4.7 As quatro fronteiras primárias (D23)

```ts
// 1 — Persistência
interface QuestionRepository { get(id): Promise<QuestionAggregate | null>; /* … */ }
// idem PublicationRepository, DocumentNodeRepository, AssetRepository, RevisionRepository

// 2 — Storage
interface StorageProvider {
  put(input: PutAssetInput): Promise<StoredAsset>;   // devolve storageKey + sha256 + sizeBytes
  get(key: string): Promise<AssetStream>;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
}

// 3 — Render  (D35: recebe bundle, devolve bytes; NÃO persiste)
interface RenderExecutor {
  render(bundle: RenderBundle): Promise<RenderResult>;
}

// 4 — IA
interface AiProvider {
  id: string;
  listModels(): Promise<AiModel[]>;
  run(request: AgentRequest): Promise<AgentResult>;
  stream?(request: AgentRequest): AsyncIterable<AgentEvent>;
}
```

| Fronteira | Implementação de hoje | Onde mora | Candidato cloud |
|---|---|---|---|
| Persistence | um adaptador Prisma por agregado (`PrismaQuestionRepository`, `PrismaDocumentTreeRepository`, `PrismaScanStore`…) | `modules/<m>/infrastructure/` | o mesmo Prisma contra PostgreSQL (Neon) |
| Storage | `LocalFileStorageProvider` | `src/infrastructure/storage/local/`, montado por `storage()` | `VercelBlobStorageProvider` · futuro `S3StorageProvider` |
| Render | `RenderWorkerExecutor` → Docker `28900` | `modules/rendering/infrastructure/` | mesma imagem, outro `baseURL` |
| IA | `OpenAiCompatibleProvider` | `src/infrastructure/ai/openai-compatible/`, montado por `aiProvider()` | mesmo provider, outro `baseURL` |

*Coluna "Onde mora" acrescentada na execução da revisão de 2026-09-23 (D71, D72). O
`PrismaSqliteRepository` único que o planejamento previa nunca existiu: cada módulo tem o seu
adaptador, atrás da interface que o domínio ou o caso de uso declara.*

### 4.8 Outros contratos de domínio

Legítimos por representarem comportamento real, não por cerimônia (D23):

`QuestionTypePlugin` (§9) · `MathRecognitionProvider` (§13.3) · `QuestionPatch` (§14.4) ·
`QuestionSearchService` (§21) · `PortableArchive` / `PortableArchiveWriter` (§7).

E, pela terceira condição da pergunta de controle (D23, D72), as portas que um caso de uso declara
no próprio arquivo para rodar em teste com um dublê: `ScanStore`, `FigureCropper`,
`LegacyFsProbe`, o `PatchApplier` do agente, o `ScanPass` das passadas do scan e afins. Cada uma
tem o seu dublê na suíte; a que perder o dublê e não ganhar segunda implementação deixa de se
justificar.

---

## 5. Ajustes no modelo de domínio

A spec §8 permanece válida. O estudo do acervo real e as decisões de plataforma exigem estas
adições:

### `DocumentNode`

| Campo novo | Tipo | Razão |
|---|---|---|
| `numberingStyle` | `ARABIC \| ROMAN \| LETTER` | `Questoes_Numeracao` legado (0/13/27). A spec não previu |
| `originalLabel` | `string?` | `Numeracao_Original` — rótulo editorial do livro ("I", "6") |

> `collapsed` sai do banco e vai para `localStorage`, por coerência com as diretrizes de
> navegação do design system e porque estado de UI no banco foi um antipadrão do legado
> (`IsExpanded`/`IsSelected`).

### `Question`

`difficulty` é enum de escala legada — `0 · 2 · 5 · 7 · 10` — e não um inteiro livre de 1 a 5.

### `QuestionOption`

`legacyMarcacao: string?` — preserva a letra original apenas para auditoria do import.
**Nunca** usada como identidade nem para renderizar.

### `Asset` — tipos além da spec §8.7

Aos tipos previstos (`SOURCE_PDF`, `COVER`, `SOURCE_IMAGE`, `QUESTION_IMAGE`, `CROP`,
`RENDER_PDF`, `RENDER_PNG`, `RENDER_SVG`, `ATTACHMENT`) somam-se as **fontes de figura** achadas
no acervo:

`FIGURE_SOURCE_GNUPLOT` · `FIGURE_SOURCE_PGF` · `FIGURE_SOURCE_ASYMPTOTE` ·
`FIGURE_SOURCE_GEOGEBRA` · `FIGURE_SOURCE_TPX` · `FIGURE_SOURCE_TEX` · `FIGURE_DATA_TABLE` ·
`FIGURE_SOURCE_SVG` · `FIGURE_SOURCE_EPS`

Sem isso, 1.000+ arquivos do acervo entrariam como blobs anônimos e a capacidade de reeditar uma
figura na origem se perderia.

`storageKey` nunca contém path local — é chave opaca resolvida pelo `StorageProvider`. O domínio
conhece `storageKey`, jamais `D:\KnowChico\...`, `/mnt/t/KnowChico/...` ou
`https://algum-storage/...` (D26).

**Fonte × derivado — políticas de retenção distintas (D29):**

| Categoria | Tipos | Política |
|---|---|---|
| **Fonte** (patrimônio) | `SOURCE_PDF` · `SOURCE_IMAGE` · `FIGURE_SOURCE_*` · `FIGURE_DATA_TABLE` · `CROP` | Imutável, preservado permanentemente |
| **Derivado** (reconstruível) | `RENDER_PDF` · `RENDER_PNG` · `RENDER_SVG` | Descartável e regenerável |

Arquivo de origem alterado gera **novo** Asset, nunca sobrescrita do anterior. `sha256` é o eixo
de deduplicação, auditoria, cache, identidade, integridade e histórico.

### `SourceAnchor` — coordenadas normalizadas (D28)

Substitui os campos absolutos que a spec §8.8 propunha.

```ts
interface SourceAnchor {
  id: string;
  publicationId: string;
  sourceAssetId: string;

  pageNumber: number;

  xNormalized: number;       // 0..1
  yNormalized: number;       // 0..1
  widthNormalized: number;   // 0..1
  heightNormalized: number;  // 0..1

  rotation?: number;

  cropAssetId?: string;      // derivado; o anchor é a fonte lógica

  sourceText?: string;
  extractionMethod?: string;
  extractionModel?: string;
  metadataJson?: Record<string, unknown>;
}
```

Exemplo de valores: `x = 0.18342 · y = 0.31527 · width = 0.51431 · height = 0.08791`.

**Por que normalizadas.** Permitem reconstruir o recorte independentemente de DPI, resolução,
tamanho da imagem e tamanho do preview. E tornam desnecessário qualquer tipo espacial de banco —
ver D22: **PostGIS não entra no projeto**.

---

## 6. Mapeamento legado → novo

Referência do importador (Fase 11). Origem: `*.knowchico`.

### Biblioteca → `Workspace`

| Legado (`padrao.knowchicoconfig` › `BibliotecasKnowChicos`) | Novo |
|---|---|
| `Name` | `Workspace.name` |
| `PathFolder` + `MetadataFile` | `Workspace.legacySourcePath` (auditoria) |
| `IdBiblio` | `Workspace.legacyId` |

### `Publication` → `Publication`

| Legado | Novo | Nota |
|---|---|---|
| `idPublication` | `legacyId` | chave de idempotência |
| `UUID` | `legacyUuid` | o legado já tem UUID — reforça o upsert |
| `PublicationName` | `title` | |
| `PublicationNick` | `nickname` | |
| `ISBN`, `ICCN` | `isbn`, `otherIdentifier` | |
| `PublicationDate`, `IncludeDate`, `LastModified` | `publicationDate`, `importedAt`, `legacyUpdatedAt` | |
| `Notes` | `notes` | |
| `CoverPath` + `HasCover` | `coverAssetId` | arquivo `pub<N>/cover.jpg` |
| `Path` | resolve a pasta `pub<N>/` | base dos assets |
| `AuthorSort`, `SortPublicationName` | descartados | derivados, recalculáveis |
| `PublicationSeries`, `Flags` | `metadataJson` | semântica desconhecida; preservados |

### `Questao` → `DocumentNode` (+ `Question` quando `TipoQuestao > 0`)

| Legado | Novo | Nota |
|---|---|---|
| `IdQuestao` | `legacyId` | e **fonte da ordenação** |
| `IdQuestao_Pai` | `parentId` | |
| `TipoQuestao` | `NodeKind` + `QuestionType` | ver tabela de sinais em §2.4 |
| `Apelido` | `DocumentNode.title` / `Question.nickname` | título dos nós estruturais |
| `Ordem` | **ignorado** | sempre 0; ver achado 2 |
| — | `sortKey` | fracionário, derivado da ordem de `IdQuestao` |
| `Numeracao` | `numberingStyle` | 0/13/27 |
| `Numeracao_Original` | `originalLabel` | |
| `Nivel` | validação apenas | a profundidade real vem da árvore |
| `latexQuestao` | `statementLatex` | |
| `latexResposta` | `solutionLatex` | |
| `latexComplemento` | `complementLatex` | ausente nas 3 bibliotecas antigas |
| `latexOrigin` | `originalLatex` | |
| `Dificuldade` | `difficulty` | enum 0/2/5/7/10 |
| `Banca`, `Instituição`, `Cargo`, `Nivel_Cargo`, `Ano`, `Editora` | idem | |
| `VideoLink` | `videoUrl` | |
| `Deleted` | **descartado** | por decisão (D68, ACV-13): 0 linhas marcadas em todas as bibliotecas legíveis. Se uma vier marcada, vira capacidade lida como o `hasBanca` e o nó vai para a lixeira (`deletedAt`) |
| `Correta` | **ignorado** | vestigial, sempre 0 |
| `IsExpanded`, `IsSelected` | **ignorados** | estado de UI |
| `IdQuestao_Original` | **ignorado** | 0 linhas em todas as bibliotecas |
| `imgOriginal`, `imgGerada` | **ignorados** | 0 BLOBs; imagens no filesystem |

### `Questao_Itens` → `QuestionOption`

| Legado | Novo | Nota |
|---|---|---|
| `IdQuestao_Itens` | `legacyId` | |
| `Ordem` | `sortKey` | **aqui `Ordem` é confiável** (1..5, alinhado à `Marcacao`) |
| `Marcacao` | `legacyMarcacao` | auditoria apenas; a letra vira projeção |
| `Correta` | `isCorrect` | fonte de verdade do gabarito |
| `latexItem` | `statementLatex` | |
| `latexResposta` | `solutionLatex` | |
| `latexOrigin` | `originalLatex` | |

### Assets do filesystem

| Origem | Destino |
|---|---|
| `pub<N>/cover.jpg` | `Asset(COVER)` |
| `pub<N>/<Título>.detail.json` | `metadataJson` da publicação |
| `pub<N>/idQuestion<M>/preview.png` | **não importado** — é cache de render (spec §1.1) |
| `.gnuplot`, `.pgf`, `.asy`, `.ggb`, `.tpx`, `.table`, `.svg`, `.eps`, `.tex` | `Asset(FIGURE_SOURCE_*)` |
| `.pdf` | `Asset(SOURCE_PDF)` |

### Invariantes que o import deve afirmar e falhar se violadas

1. Todo nó com `TipoQuestao = 2` tem **exatamente uma** alternativa correta.
2. Todo `IdQuestao_Pai` não nulo aponta para um nó existente na mesma biblioteca.
3. Nenhum ciclo na árvore.
4. Rodar o import duas vezes não cria nada novo (idempotência por `legacyId` + `workspaceId`).

---

## 7. Formato de intercâmbio `.lbb` (D18)

Arquivo único, zip, que carrega um workspace inteiro — dados e assets — de forma autocontida.

```
biblioteca.lbb                      # zip
├─ manifest.json                    # versão do formato, workspace, contagens, criado em, checksums
├─ data.sqlite                      # Portable Schema versionado — NÃO é o schema de runtime
└─ assets/
   └─ <sha256[0:2]>/<sha256>.<ext>  # conteúdo endereçado por hash
```

**Regras.**

- `manifest.json` declara `formatVersion`. O importador recusa versão que não conhece, com
  mensagem clara — nunca tenta adivinhar.
- Assets endereçados por `sha256` do conteúdo: deduplicação natural e verificação de integridade
  na importação.
- `data.sqlite` referencia assets pelo `sha256`, nunca por path — é o que permite ao importador
  religá-los ao `StorageProvider` de destino, seja local ou Blob.
- Exportação e importação são **simétricas e testadas por round-trip**: exportar, importar num
  workspace vazio e comparar deve dar identidade.
- Importar não sobrescreve em silêncio: colisão de `legacyId`/`uuid` gera relatório e exige
  decisão, como o import legado.

**Por que SQLite dentro do zip, e não JSON.** O consumidor natural desse arquivo é um banco de
questões; SQLite dá consulta, integridade referencial e compacidade sem parser próprio. É também
continuidade direta do `.knowchico` legado, que o autor já usa há anos.

**Portable Schema versionado (D37).** `data.sqlite` **não** é cópia do schema Prisma: é um schema
próprio, versionado, alimentado por projeção. O importador possui migradores de formato
(`LBB v1 → v2 → runtime atual`) e recusa versão desconhecida em vez de adivinhar. *Desde a D68,
só a v3 é aceita; v1 e v2 são recusadas com mensagem.*

**Duplo papel: exportação e backup (D32, corrigida por D36).** O mesmo `PortableArchiveWriter`
serve à exportação manual e ao backup recorrente — que roda como **processo próprio**, nunca
dentro do renderer. Um caminho de código, um `formatVersion`, e o teste de round-trip da Fase 13
cobrindo os dois usos.

**Por que a projeção é indispensável.** Mesmo com SQLite dos dois lados, `data.sqlite` é gerado
por projeção, não por cópia de arquivo — é o que desacopla o formato da migration atual. O teste
de round-trip exercita as duas direções e está ligado a qualquer mudança de schema (Fase 13).

---

## 8. As 26 fases

Cada fase termina em estado verificável e em checkpoint humano. Os itens marcáveis estão em
[`_checklist.md`](./_checklist.md).

### Wave A — fundação e IDE editorial

#### Fase 0 — Fundação e providers
Workspace pnpm · Next.js App Router em `28080` · TypeScript strict · ESLint/Prettier + **as
regras de boundary da §4.5** · estrutura modular da §4.6 · **Prisma + SQLite** com o schema
núcleo (`Workspace`, `Publication`, `DocumentNode`, `Question`, `QuestionOption`, `Tag`,
`QuestionTag`, `Asset`, `SourceAnchor`) · repositories + implementação Prisma · DTOs de saída,
sem vazar objeto Prisma para o React · **as quatro fronteiras da §4.7 definidas** ·
`LocalFileStorageProvider` implementado · toda configuração de infraestrutura por variável de
ambiente · seed de demonstração · `pnpm setup` · CI.

**`pnpm setup` verifica, nesta ordem de importância** (2ª auditoria §19, §21):

| Verificação | Natureza |
|---|---|
| Docker disponível | **obrigatória** |
| Imagem do renderer buildável | **obrigatória** |
| Renderer inicia e `GET /health` responde | **obrigatória** |
| Provider de IA alcançável | informativa |
| `pdflatex`/`pdftocairo` no host | **fallback opcional**, nunca bloqueia |

**Aceite:** `pnpm setup && pnpm dev` sobe em `28080` sem colidir com nenhum container existente;
seed cria publicação demo navegável; upload e leitura funcionam pelo `LocalFileStorageProvider`
com `sha256` calculado; ausência de TeX no host **não** impede o setup; CI verde; as regras de
boundary falham o lint quando violadas propositalmente.

#### Fase 1 — Design system e shell
Portar `tokens.css` re-tokenizado · portar componentes `.jsx` → `.tsx` · incorporar
`_adherence.oxlintrc.json` ao lint · 3 temas · zonas conforme D14 · statusbar · Ctrl+K ·
Radix headless para context menu/tooltip/popover.
**Aceite:** checklist visual §34; utilizável em 1366×768 e excelente em 1920×1080; larguras das
divisórias persistem entre sessões; lint de aderência rejeita hex cru.

#### Fase 2 — Árvore de documento
`GET /api/publications/:id/tree` · estender o `Tree` do DS com virtualização, ícones por
`NodeKind` e indicadores de estado · CRUD de nós · rename inline (F2) · exclusão lógica e
restauração · fractional indexing com testes de propriedade · mover e reordenar via `dnd-kit`
com validação de ciclo · busca e filtro · breadcrumb · menu de contexto · atalhos.
**Aceite:** §33 "Árvore" completo; testes de ordenação e de movimento passam, incluindo
rebalanceamento de rank.

#### Fase 3 — Monaco e autosave
Monaco como client component isolado com dynamic import · language configuration LaTeX ·
model por campo · abas internas · autosave com debounce · dirty state · `Ctrl+S` ·
concorrência otimista por `updatedAt` com detecção de conflito.
**Aceite:** edita e persiste; conflito é detectado e apresentado, nunca sobrescrito em silêncio;
sem erro de hidratação.

#### Fase 4 — Conhecimento LaTeX do legado *(antecipada da Wave D)*
Importador idempotente de `LatexMetadata.db` (653 autocompletes, 2.741 símbolos, 13 grupos,
29 menus) · conversão do delimitador legado `§` para placeholders nativos do Monaco ·
completion provider · snippets com navegação por tab · palette de símbolos.
**Aceite:** autocomplete e snippets funcionam com o acervo legado real; relatório de import
mostra contagens conferindo com as da §2.5.

**Por que antecipada:** é SQLite de leitura, independente do acervo de questões. Entrega o maior
salto de qualidade do editor pelo menor custo, e não depende de nenhuma decisão pendente.

#### Fase 5 — Fast Preview
`PreviewModel` · renderização React + MathJax · aviso permanente de divergência · debounce.
**Aceite:** latência percebida como imediata; o aviso da §11 está visível.

#### Fase 6 — Worker de render autoritativo *(D27, D35)*
`services/renderer` com Dockerfile (Node + TeX Live + Poppler) · **contratos `RenderBundle` e
`RenderResult`** · decisão do transporte dos assets (multipart, tar/zip ou stream) · contrato
HTTP `POST /render`, `GET /render/:id`, `GET /health` · autenticação por segredo compartilhado ·
container **sem rede de saída**, sem credencial de storage, sem credencial de banco, com limites
de CPU, memória e timeout · `pdflatex` via `execFile` com argumentos, diretório temporário por
job, sem `shell-escape` · `pdftocairo` → PNG · **o renderer devolve bytes; a aplicação é quem
chama `StorageProvider.put`** · `docker compose` expondo `28900` · `RenderWorkerExecutor` no lado
da app · `LatexProfile` + profile "Legacy Compatibility" · `LatexBuilder` alimentado pelo
`QuestionTypePlugin` · `RenderJob` persistido · cache por content hash · coalescing · abas
PDF/PNG/Log/Source · `Ctrl+Enter` · diagnósticos mapeados para linha · **preâmbulo pré-compilado
(`mylatexformat`) com ganho medido antes/depois**.

`GET /health` responde algo como:

```json
{ "status": "ok", "rendererVersion": "1.0.0",
  "pdfLatexVersion": "...", "pdfToCairoVersion": "...", "profileCount": 3 }
```

**Aceite:** `docker compose up` sobe o worker em `28900` e a app conversa com ele; compila
`tikz`, `pgfplots`, `siunitx`, `xlop` e `cancel`; **o worker roda sem nenhuma credencial e sem
rede de saída**; cache hit medido; erro de TeX aparece como diagnóstico, não como stack trace;
worker indisponível degrada com mensagem clara, sem perder edição; ganho do preâmbulo registrado
com número; a imagem é a mesma que irá para o droplet.

#### Fase 6.5 — Cloud Compatibility Spike *(D30)*

**Objetivo único:**

> provar que **banco e storage** podem trocar de implementação sem reescrever domínio e use cases.

Não é migração. Não é produção. Não muda o ambiente principal. Terminada a fase, **volta-se ao
desenvolvimento local**.

**Os dois pares a testar:**

```text
SQLite            LocalFileStorage
   ↕ teste            ↕ teste
PostgreSQL        Vercel Blob
```

**Render está fora do escopo** (2ª auditoria §32). Ele já foi provado na Fase 6, e a mesma imagem
Docker roda nos dois ambientes. Os arquivos `render.pdf` e `render.png` que aparecem na amostra
são **artefatos pré-gerados na Fase 6**, usados apenas como carga de teste do `StorageProvider` —
provar upload, leitura, persistência e referência de `Asset`. Nenhuma compilação acontece aqui.

**Amostra mínima:** 1 workspace · 1 publication · 1 chapter · 1 section · 10 questions ·
alternatives · tags · 1 PDF original · 3–5 assets · 1 crop · 1 SourceAnchor · 1 `render.pdf` e
1 `render.png` pré-gerados.

**Verificar que continuam funcionando sem mudança de domínio:** `Question` · `Publication` ·
`DocumentNode` · `QuestionOption` · `Asset` · `SourceAnchor` · `Revision` — mais save, optimistic
concurrency, upload, download, hashes, relations, timestamps e UUIDs.

A suíte de integração pertinente precisa rodar contra **SQLite** e contra **PostgreSQL**.

**Entregável: `Cloud Compatibility Report`** — diferenças SQLite/PostgreSQL, problemas de
migrations, problemas do Prisma, diferenças de constraints e índices, problemas de storage, de
paths, de uploads, de assets, mudanças necessárias. Ou "nenhum problema encontrado".

**Aceite:** relatório escrito; suíte verde nos dois motores, ou lista explícita do que falhou e
por quê; **nenhuma reescrita de domínio foi necessária** — ou a fronteira violada está
identificada; desenvolvimento voltou ao modo local.

**Guarda-corpo.** Semanas gastas em infraestrutura cloud aqui significam escopo errado. O spike
implementa o mínimo para provar ou reprovar a portabilidade.

### Wave B — banco de questões

#### Fase 7 — Tipos, alternativas e metadados
Registry `QuestionTypePlugin` · plugins Discursiva e Múltipla Escolha com N alternativas ·
`QuestionOption` por UUID com letra calculada na projeção · editor de alternativas com
reordenação por drag, marcação de correta e "embaralhar visualização" · metadados editoriais ·
tags com autocomplete · `validate_question`.
**Aceite:** §33 "Questão" completo; existe um teste que prova que o gabarito sobrevive à
reordenação das alternativas.

### Wave C — agente

#### Fase 8 — Provider e painel (somente leitura)
`AiProvider` + `OpenAiCompatibleProvider` · perfis (OpenRouter, OpenAI, Ollama, custom) ·
matriz de capacidades · settings com "testar conexão" · chave apenas no servidor · painel no
`aside` com FAB `✦` · `AgentContext` via `AIContextBar` · tools somente leitura · timeline com
`ToolCallCard` · modo `ASK` · `AgentRun` persistido.
**Aceite:** o modelo sabe exatamente qual questão está aberta; nenhuma tool de escrita está
exposta; Ollama offline não impede o uso normal do app; ausência de chave mostra instrução clara.

#### Fase 9 — Patch, diff e aprovação
`QuestionPatch` em Zod com whitelist · tools `propose_*` · diff por campo e diff Monaco ·
`render_candidate_latex` isolado e sem escrita · aplicação transacional criando revisão anterior ·
aplicar tudo / aplicar seleção / rejeitar / pedir revisão / reverter · modos `REVIEW`,
`FIX_LATEX` (iterativo, máximo 3, com timeout global), `ENRICH`, `STRUCTURE` · critérios da §36.
**Aceite:** §35 inteiro; E2E da §27 passa ponta a ponta; toda tentativa fica auditada.

#### Fase 10 — Revisões e histórico
`Revision` com origem `USER`/`IMPORT`/`AGENT`/`SYSTEM` · aba Histórico com timeline, diff e
restauração.
**Aceite:** restaurar uma revisão devolve o estado exato e fica auditado.

### Wave D — acervo legado e portabilidade

#### Fase 11 — Importação do legado *(roda localmente — auditoria §43)*
`LegacyReader` read-only com **detecção das 3 gerações de schema** · scanner e relatório de
integridade · mappers da §6 · biblioteca → `Workspace` · assets do filesystem gravados via
`LocalFileStorageProvider`, com classificação por tipo de fonte de figura · **`ITA/Material` e
`Listas/` explicitamente ignorados, e o relatório diz que ignorou** (§2.10) · dry-run · import
idempotente · `ImportReport` · **afirmação das 4 invariantes da §6**.

O importador precisa de acesso direto às bibliotecas e aos arquivos. Não obrigar o autor a subir
109 MB de patrimônio para simplesmente começar. Sincronizar workspace com a nuvem depois é um
problema **distinto** de importar o legado na nuvem — e não entra no MVP (auditoria §44).

```text
Legacy filesystem → scanner local → LegacyReader → mapper → SQLite novo → LocalFileStorage
```

**Aceite:** §33 "Legado" completo; as 13 bibliotecas importam; rodar duas vezes não duplica nada;
as contagens batem com as da §2.3 ou o relatório explica cada divergência.

#### Fase 12 — Busca
`QuestionSearchService` abstrato · busca por texto, tags, banca, instituição, ano, tipo e
dificuldade · integração com `Ctrl+K` · avaliação do **FTS5 do SQLite** com benchmark sobre o
acervo importado, e decisão documentada.
**Aceite:** encontra questão importada por qualquer um dos critérios; decisão sobre FTS5
registrada com números; a interface permanece agnóstica, de modo que o full-text do PostgreSQL
possa substituí-la sem tocar em use case.

#### Fase 13 — Portabilidade `.lbb` *(D18, D32, D36, D37)*
Módulo `portability` · **`PortableSchema` versionado**, independente da migration atual do Prisma ·
`PortableArchiveWriter` e `PortableArchiveReader` · **projeção runtime → portable** na exportação
e **portable → runtime** na importação · escrita do zip com `manifest.json`, `data.sqlite` e
assets endereçados por `sha256` · verificação de `formatVersion` e checksums · **migradores de
formato** (`LBB v1 → v2 → runtime atual`) quando fizer sentido · recusa explícita de versão
desconhecida, sem adivinhar · religação dos assets ao `StorageProvider` de destino · relatório de
colisões, sem sobrescrever em silêncio · UI de exportar e importar workspace · **job de backup
recorrente como processo próprio** (`services/backup`), reutilizando o mesmo
`PortableArchiveWriter` — nunca dentro do renderer.

**Aceite:** round-trip completo exercitando **as duas projeções** — exportar um workspace,
importar num vazio e comparar dá identidade; arquivo corrompido ou de versão futura é recusado
com mensagem clara; assets duplicados aparecem uma vez só no zip; **um arquivo produzido pelo
backup automático abre e restaura como um export manual**, provado pelo mesmo teste; o teste está
ligado a qualquer mudança de schema.

### Wave E — ingestão visual

#### Fase 14 — Assets, PDF e crop
Ingestão via `StorageProvider` (sha256, validação de MIME, limite de upload) · upload,
drag-and-drop e `Ctrl+V` · inserção assistida de figura · visualizador de PDF com zoom e
navegação · ferramenta de crop com bounding box → `SourceAnchor` + `Asset(CROP)`.
**Aceite:** §33 "Assets" completo; a origem é sempre preservada; nenhuma chave de storage escapa
do prefixo do workspace.

#### Fase 15 — Reconhecimento matemático
`MathRecognitionProvider` · implementação via modelo multimodal por endpoint OpenAI-compatible,
mais opção local · fluxo crop → LaTeX candidato → fast preview → editar → render → aceitar.
**Aceite:** um crop vira LaTeX editável; o crop original nunca é descartado; falha do provider não
perde trabalho do usuário.

### Wave F — diferencial de produto

#### Fase 16 — Avaliações e variantes
PRNG determinístico com testes · entidades de `Assessment` · embaralhamento preservando
`optionId` · persistência de seed, ordens e mapa `optionId → displayedLabel` ·
`DocumentTemplate` · exportação aluno, professor e gabarito.
**Aceite:** a mesma seed reproduz a mesma prova byte a byte, em execuções e processos diferentes.

#### Fase 17 — Endurecimento
Página de diagnósticos (§25) **consultando `GET /health` do worker**: versão do app, path do
SQLite, storage ativo e sanidade, saúde do renderer com `rendererVersion`, `pdfLatexVersion`,
`pdfToCairoVersion` e `profileCount`, TeX do host (informativo, marcado como fallback opcional),
último backup `.lbb` com data e resultado, provider de IA e modelo, Ollama disponível, tamanho do
cache, jobs, último erro · logs estruturados de render, import, agente e persistência, sem prompts completos
por padrão · guard central de `workspaceId` · secrets apenas em `.env.local` · E2E completo do
fluxo crítico da §27 · revisão final das regras de boundary da §4.5.
**Aceite:** Definition of Done global da §28 auditado item a item; o app roda ponta a ponta com a
internet desligada; a página de diagnóstico reflete o estado real do worker; nenhuma secret no
repositório; nenhuma configuração de infraestrutura hard-coded.

> O deploy em produção **não** faz parte deste plano. A prova de que ele é viável é a Fase 6.5;
> a execução dele é decisão posterior de negócio.

### Wave G — captura em volume

*Decidida em 2026-09-10 (§3.7). A Wave E entregou o gesto unitário: circular um trecho e receber
LaTeX. Esta wave é o que falta para digitalizar um livro inteiro sem repetir esse gesto trezentas
vezes.*

#### Fase 18 — Scan estrutural: motor, perfis e proposta *(revista em 2026-09-16 pela D45)*
**Anexar a fonte do livro** (D44): o gesto no resumo do livro, com as duas origens — computador e
catálogo do Calibre em modo "escolher para este livro" —, cópia sempre para o `StorageProvider`,
oferta de preencher só os metadados vazios, PDF anterior listado ao trocar, e o conserto do
`Anexar` que não anexava · **várias âncoras por nó**, em ordem e com papel (D50, ADR 0003) · o
PDF lido **no servidor**, por linha, com fonte, imagem e desenho (D49) · mobília, colunas por
evidência e ordem de leitura · perfil de captura como código, com os oito campos da D41 e ganchos
(D46), registrado explicitamente, e `Publication.captureProfileId` · `exam-v1` (a segmentação de
hoje, sem mudança — ENA 30 de 30), `exam-enem-v1` (o conhecimento do segmentador do TRI) e
`book-v1` (com o *Curso de Análise* como livro real) · a **execução** persistida, retomável,
cancelável e idempotente, que devolve uma **proposta de scan** separada do acervo (D45, D51) ·
*a revisar* derivado de `DRAFT` + âncora de máquina (D40), com filtro na árvore e na busca, e o
gesto de conferir · **Ver fonte** no editor, com todas as âncoras da questão (D43, D47).
**Aceite:** um intervalo de páginas do ProfMat vira questões *a revisar* no nó escolhido, cada
uma com recorte e âncora; o filtro *a revisar* mostra exatamente essas; abrir uma delas mostra o
PDF ao lado, na página certa; conferir promove para `READY` e some do filtro; o mesmo scan rodado
duas vezes não duplica questão; o exercício que vira a página é um item com duas âncoras.

#### Fase 19 — Corpo do nó
`DocumentNode.bodyLatex` · edição no mesmo Monaco, com preview rápido, render autoritativo e
revisão em histórico · gesto manual "mandar para o corpo da seção" a partir de um recorte
reconhecido · **Portable Schema v2** e o migrador `v1 → v2` (D37, D42) · o perfil de captura
passa a saber onde a teoria acaba e os exercícios começam, mandando o que vem antes para o corpo
do nó, também a revisar.
**Aceite:** uma seção com teoria compila junto com as questões que ela contém; um `.lbb` v1
gerado antes desta fase importa sem perda; o round-trip de um `.lbb` v2 com corpo de nó dá
identidade; o *Curso de Análise* tem uma seção com teoria e exercícios, ambos vindos do PDF.

#### Fase 20 — Revisão e aprovação da proposta *(D45, D47, D53)*
Tela própria em três áreas — estrutura, PDF com todas as âncoras, propriedades — com árvore e
PDF sincronizados · as operações de revisão da §36 do prompt 03 · aprovação em lote sem esconder
baixa confiança · aprovação transacional sob um destino, com o mapeamento do ADR 0002, capítulo
existente reaproveitado e *já no acervo* por sobreposição de âncora.
**Aceite:** um scan do livro sintético é revisado e aprovado; os nós aparecem na árvore; o
exercício de duas páginas abre com as duas âncoras; aprovar de novo não duplica. E2E do caminho.

#### Fase 21 — IA, matemática e validação *(D52)*
Desempate pelo `AiProvider` só nos itens duvidosos, com resposta validada · reconhecimento pelo
`MathRecognitionProvider` só onde o texto do PDF não basta, uma imagem por âncora · o scan
funciona sem modelo · `source-scanning-validation.md` medido no corpus real (D48).
**Aceite:** nenhuma saída de modelo chega ao acervo sem aprovação; o relatório traz os números
medidos e diz o que não mediu.

#### Fase 22 — O exemplo como galho *(D56, ADR 0004)*
`EXAMPLE` no `NodeKind` e nas telas que conhecem tipo — validador, ícones da árvore, menu de
criar, lixeira, lista de tipos com corpo · o `book-v1` captura o exemplo até a próxima fronteira ·
a aprovação cria o nó em vez de anexar ao corpo · a árvore mostra rótulo e começo do texto.
**Aceite:** varrer o *Curso de Análise* propõe os 107 exemplos como nós; aprovar cria 107 galhos
com a resolução dentro, e nenhum texto de exemplo sobra no corpo da seção.

#### Fase 23 — Reimportar *(D57, ADR 0006)*
Coluna de proveniência no nó, com índice · apagar a importação: nós, questões, corpos e âncoras
que a execução criou vão para a lixeira · o editado à mão é preservado e contado · a execução
antiga sai junto · confirmação com os números · as duas opções na tela (só a proposta, ou
proposta e acervo).
**Aceite:** importar o FME, apagar a importação e importar de novo devolve o livro ao estado de
antes, sem resíduo e sem perder o que foi editado à mão no meio.

#### Fase 24 — Figuras *(D58, ADR 0005)*
Agrupar traços e imagens em figura, absorvendo o texto de dentro da caixa · recorte vetorial em
PDF (`pdf-lib`) e bitmap embutido para foto, com PNG de tela · asset, âncora de ilustração e
`figure` com `\caption` na posição · legenda do livro reconhecida e tirada do corpo · destino por
perfil (corpo no `book-v1`, enunciado nos de prova) · redesenhar a caixa arrastando na revisão.
**Aceite:** nas páginas medidas do FME as figuras saem vetoriais e na posição, com a legenda
junto; nenhuma letra de diagrama sobra solta no corpo; o relatório do corpus traz a contagem de
figuras por livro.

> **Fora desta wave, por decisão:** parear resposta com questão automaticamente (a resposta é um
> segundo gesto — recortar e apontar); tela para editar perfis; a tela de diff entre dois scans
> (o retrato congelado de cada item já guarda o necessário). *Criar capítulos e seções a partir
> dos títulos*, que estava aqui, entrou pela D45: a aprovação protege o acervo do erro estrutural.

---

## 9. Riscos

| Risco | Probabilidade | Mitigação |
|---|---|---|
| **Fase 6.5 vira projeto de infraestrutura e consome semanas** | Alta | Escopo fechado e amostra mínima definidos em §8; guarda-corpo explícito de D30; entregável é um relatório, não um ambiente de produção |
| Tool calling varia muito entre modelos e provedores | Alta | Matriz de capacidades por perfil, com fallback para JSON estruturado; testes de contrato com respostas gravadas |
| Deriva de schema entre as 13 bibliotecas quebra o import | Alta | Detecção de geração por biblioteca; campos ausentes degradam; dry-run obrigatório antes de qualquer escrita |
| **As fronteiras de provider viram cerimônia** | Média | D23 limita a exatamente quatro interfaces; regra explícita contra factories e DI framework; revisão a cada fase |
| **Uma dependência de SQLite vazar para o domínio sem ninguém notar** | Média | Regras de boundary no CI (§4.5); testes de domínio independentes de provider; a Fase 6.5 existe para detectar o que escapar |
| **`PortableSchema` divergir do domínio sem ninguém notar** | Média | Round-trip nas duas projeções, ligado a qualquer mudança de schema (D37, Fase 13) |
| **Divergência entre o schema de runtime e o `data.sqlite` do `.lbb`** | Média | Schema do pacote gerado a partir do Prisma, não escrito à mão; teste de round-trip ligado a qualquer mudança de schema |
| Monaco quebra sob SSR do App Router | Média | Client component isolado com dynamic import desde a Fase 3 |
| Fractional indexing sutilmente errado corrompe a ordenação | Média | Testes de propriedade na Fase 2, incluindo rebalanceamento |
| Portar o DS de `.jsx` para `.tsx` revela acoplamentos ao EduLingo | Média | Os `.d.ts` já existem; portar na Fase 1, cedo, quando corrigir é barato |
| Classificação errada dos 1.000+ arquivos de figura | Média | Classificação por extensão com relatório do que caiu em `ATTACHMENT`; nada é descartado |
| **Docker de pé vira pré-requisito para renderizar** | Média | `pnpm setup` valida Docker, build e `/health` antes de tudo; TeX do host permanece como fallback opcional; o app degrada com mensagem clara quando o worker não responde |
| **Operar o droplet vira custo e trabalho recorrente** | Média | Mesma imagem em WSL e em produção, então o modo local nunca depende do droplet; `RenderExecutor` permite trocar de host sem tocar na app |
| **Backup recorrente falhar em silêncio** | Média | D32: backup usa o mesmo escritor da exportação e é coberto pelo teste de round-trip; falha de backup aparece na página de diagnóstico |
| Árvore grande trava a UI | Baixa | Virtualização na Fase 2, antes de existir volume |
| ~~Custo de storage em nuvem~~ | **Eliminado** | §2.10: o acervo tem 109 MB |
| ~~GitLab inacessível esconde trabalho relevante~~ | **Eliminado** | §2.6: era premissa errada — clone local acessível desde sempre, sem token |

---

## 10. Explicitamente fora de escopo

Da spec §38 e da auditoria §53:

**PostGIS** (D22 — decisão definitiva) · migração definitiva para PostgreSQL · produção no Vercel ·
render em função serverless · LaTeX em WASM ·
multiusuário · auth complexa · billing · sincronização distribuída · Local Companion ·
microserviços · Kubernetes · Redis · vector database · event sourcing · CQRS · multi-tenancy
complexo · pagamentos · marketplace · colaboração em tempo real · CRDT · TexLab/LSP obrigatório
(spike apenas, sem bloquear) · agente em lote antes
do agente unitário ser confiável · tipos de questão 3–7 (V/F, Resolva, CESPE, Múltipla,
Somatório), que existem no vocabulário legado mas têm **zero linhas** no acervo.

**Eliminados por descoberta ou decisão:**

- **Migração do SQL Server** — o legado já migrou para SQLite; os `.mdf` são legado morto.
- **`ITA/Material` e `Listas/`** — 97% dos bytes da árvore, sem `.knowchico`, material de
  terceiros. O scanner ignora e reporta que ignorou.
- **Estimativa de custo de storage em nuvem** — respondida pelo inventário: 109 MB.

- **Deduplicação como estratégia de economia** — 0,77 MB recuperáveis.
- **"OCR de livro inteiro antes do crop unitário"** — a condição foi satisfeita, não violada. O
  crop unitário existe e funciona desde a Fase 15, com revisão obrigatória; o scan da Fase 18 é o
  passo que a exclusão contemplava para depois dele. Continua fora: OCR de livro inteiro **sem**
  destino escolhido, sem perfil e sem revisão.

Também fora, por decisão da segunda auditoria §35: Redis obrigatório · filas distribuídas
complexas · autenticação SaaS completa.

**Preparar a interface, não construir a infraestrutura futura inteira** (auditoria §53).

---

## 11. Rastreabilidade

| Fase | Epic da spec | Seções da spec | Decisões que a alteram |
|---|---|---|---|
| 0 | EPIC 01 | §5.1, §6, §7, §26, §27, §39 | D21, D23, D24, D26, D29 |
| 1 | EPIC 02 | §4, §5.2, §22, §34 | D13, D14, D15 |
| 2 | EPIC 02 | §4.1, §8.3 | — |
| 3 | EPIC 03 | §5.3, §10.1, §20 | — |
| 4 | EPIC 03 | §10.2 | — |
| 5 | EPIC 04 | §5.5, §11 | — |
| 6 | EPIC 04 | §12, §40 | D27, **D35** |
| **6.5** | — | §39, §40 | **D30** |
| 7 | EPIC 05 | §8.4, §8.5, §8.6, §9 | — |
| 8 | EPIC 07 | §5.6, §14.1–14.3, §14.7, §14.8 | D3 |
| 9 | EPIC 07 | §14.4–14.6, §36, §24 | — |
| 10 | EPIC 10 | §8.9 | — |
| 11 | EPIC 08 | §16, §8.2, §8.8 | D11, D12, D29, D31 |
| 12 | EPIC 10 | §21 | D24 |
| 13 | — | — | D18, D32, **D36**, **D37** |
| 14 | EPIC 06 | §13.1, §13.2, §8.7, §24 | D22, D28, D29 |
| 15 | EPIC 06 | §13.3, §13.4 | D29 |
| 16 | EPIC 09 | §17, §18 | — |
| 17 | EPIC 10 | §25, §28 | D21 |
| **18** | — | §13.1–13.4 (estende), §16 | **D39, D40, D41, D43, D44** |
| **19** | — | §8.3 (estende) | **D42** ([ADR 0001](../adr/0001-corpo-do-no.md)), D37 |
