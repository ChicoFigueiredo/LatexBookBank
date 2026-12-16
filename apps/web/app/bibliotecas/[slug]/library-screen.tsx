"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";

import {
  Button,
  EmptyState,
  Icon,
  IconButton,
  MenuButton,
  Modal,
  Segmented,
  type IconName,
} from "@/design-system";

import {
  byHumanReviewAge,
  type HumanReviewWait,
} from "@modules/publications/domain/human-review";

import { DeleteBookDialog } from "../../delete-book-dialog";
import {
  HUMAN_REVIEW_CHIP,
  useHumanReviewMarks,
  type HumanReviewMarks,
} from "../../human-review/use-human-review-marks";
import { useAcervoStyles } from "../../acervo-styles";
import { AppShell } from "../../app-shell";

/**
 * Uma biblioteca aberta: os livros dentro dela e o caminho para acrescentar o próximo.
 *
 * Os livros vêm em **tabela**, não em cards (protótipo, 457–482). A pergunta que se faz aqui é
 * comparativa — qual tem questão pendente, qual está parado, qual foi mexido hoje —, e comparar
 * exige coluna alinhada. Card empilha os mesmos dados sem alinhar nenhum.
 *
 * "Adicionar livro" abre as origens do design (§5 dos ajustes finais), cada uma com o que faz.
 */

export type ShelfState = "sem-questoes" | "a-revisar" | "em-captura" | "pronto";

export interface ShelfBook {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string | null;
  /** Como o usuário chama o livro — "FME 3". Procura-se por ele antes que pelo título da capa. */
  readonly nickname: string | null;
  readonly mark: string;
  readonly authors: string | null;
  readonly edition: string | null;
  readonly questionCount: number;
  readonly invalidCount: number;
  readonly state: ShelfState;
  /**
   * A marca manual "Pronto Revisão Humana": o agente terminou tudo e só falta o parecer do dono.
   * Convive com `state` — o livro marcado segue "a revisar", que é o que o dono vai revisar.
   * `null` sem a marca. O texto da espera já vem montado do servidor.
   */
  readonly humanReviewWait: HumanReviewWait | null;
  /** Já formatado no servidor: formatar no cliente quebra a hidratação na virada do minuto. */
  readonly updatedLabel: string;
  /**
   * Como o livro chega aqui quando não é desta biblioteca (ADR 0024): compartilhado com ela — e o
   * nome é o da origem — ou por uma biblioteca incluída. `null` quando esta é a origem.
   */
  readonly via: {
    readonly kind: "compartilhado" | "incluida";
    readonly libraryName: string;
  } | null;
}

/** Uma biblioteca que esta inclui, ou que poderia incluir. */
export interface LibraryRef {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
}

export interface LibraryScreenProps {
  readonly library: {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
    readonly description: string | null;
  };
  readonly books: readonly ShelfBook[];
  readonly questionTotal: number;
  readonly lastActivityLabel: string | null;
  /** As bibliotecas que esta inclui diretamente (ADR 0024). */
  readonly included: readonly LibraryRef[];
  /** As outras bibliotecas do acervo — as que se pode incluir. */
  readonly otherLibraries: readonly LibraryRef[];
  /** Vem de `?adicionar=1` — o diálogo de criação manda a biblioteca abrir já perguntando. */
  readonly addOnMount?: boolean;
}

/** Rótulo, tom e ícone de cada estado. Semântica vem do read model; aparência é decisão daqui. */
const STATE_LOOK: Readonly<
  Record<ShelfState, { label: string; tone: "ok" | "warn" | "neutral"; icon: IconName }>
> = {
  pronto: { label: "pronto", tone: "ok", icon: "circle-check" },
  "a-revisar": { label: "a revisar", tone: "warn", icon: "triangle-alert" },
  "em-captura": { label: "em captura", tone: "warn", icon: "scan-text" },
  "sem-questoes": { label: "sem questões", tone: "neutral", icon: "circle-help" },
};

/** Os recortes que cabem na URL. Valor desconhecido (link velho, erro de digitação) vira "todos". */
const RECORTES_NA_URL: ReadonlySet<string> = new Set(["pendencias", "sem-estrutura", "prontos"]);
const recorteDaUrl = (valor: string | null): string =>
  valor !== null && RECORTES_NA_URL.has(valor) ? valor : "todos";

export function LibraryScreen({
  library,
  books,
  questionTotal,
  lastActivityLabel,
  included,
  otherLibraries,
  addOnMount = false,
}: LibraryScreenProps) {
  useAcervoStyles();
  const router = useRouter();
  /**
   * "Só desta biblioteca": esconde os livros compartilhados com ela e os das incluídas. Um botão
   * à parte, e não mais um segmento do recorte, porque compõe com ele — "os desta, com
   * pendências" é uma pergunta só.
   */
  const [soDesta, setSoDesta] = useState(false);
  const temDeFora = books.some((book) => book.via !== null);
  const [incluindo, setIncluindo] = useState(false);
  const [erroInclusao, setErroInclusao] = useState<string | null>(null);

  const mudarInclusao = async (childId: string, incluir: boolean) => {
    setErroInclusao(null);
    const response = await fetch(`/api/libraries/${library.id}/inclusions`, {
      method: incluir ? "POST" : "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ childId }),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { message?: string };
      setErroInclusao(body.message ?? "Não deu para mudar a inclusão.");
      return;
    }
    setIncluindo(false);
    router.refresh();
  };

  const deixarDeCompartilhar = async (book: ShelfBook) => {
    const response = await fetch(`/api/publications/${book.id}/shares`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspaceId: library.id, withPair: true }),
    });
    if (response.ok) router.refresh();
  };
  const [adding, setAdding] = useState(addOnMount);
  const [filtro, setFiltro] = useState("");
  /**
   * O recorte da estante — `Todos · Com pendências · Sem estrutura` (protótipo, 457–482).
   *
   * A busca por texto responde "onde está o livro X". Esta responde a outra pergunta, que é a
   * razão de a estante existir: **quais precisam de mim**. Numa biblioteca de 24 livros, a pílula
   * de estado responde isso por linha, e varrer 24 linhas para montar a lista mentalmente é o
   * trabalho que o filtro faz de uma vez.
   *
   * Do lado do cliente, sobre o `state` que o read model já calcula: nada disto é consulta nova.
   */
  const recorte = recorteDaUrl(useSearchParams().get("filtro"));
  /**
   * O recorte mora na URL (`?filtro=prontos`), e não só no estado: dá para voltar com o botão do
   * navegador e para mandar o link da fila a outra aba. `pushState` é o caminho que o Next
   * integra a `useSearchParams` sem refazer a página no servidor — o recorte é do cliente.
   */
  const setRecorte = (id: string) => {
    const next = new URLSearchParams(window.location.search);
    if (id === "todos") next.delete("filtro");
    else next.set("filtro", id);

    const query = next.toString();
    window.history.pushState(null, "", query ? `?${query}` : window.location.pathname);
  };
  /**
   * O livro cuja exclusão está sendo confirmada.
   *
   * Antes desta rodada **não havia como excluir um livro** — dava para apagar a biblioteca inteira
   * e dava para mandar nó e questão para a lixeira, e um livro importado por engano ficava no
   * acervo para sempre.
   */
  const [excluindo, setExcluindo] = useState<ShelfBook | null>(null);
  /** Marcar e tirar a marca "Pronto Revisão Humana": otimista, com "Desfazer" (ver o hook). */
  const marks = useHumanReviewMarks(
    useMemo(() => new Map(books.map((book) => [book.id, book.humanReviewWait])), [books]),
  );
  const prontos = books.filter((book) => marks.waitOf(book.id) !== null).length;

  const alvo = filtro.trim().toLowerCase();

  // O recorte "Prontos para revisão" só existe enquanto algum livro tem a marca. Quem tira a última
  // com o recorte aberto cairia num segmento que sumiu — sem botão pressionado e lista vazia —,
  // então a lista volta a "Todos" sozinha.
  const recorteAtivo = recorte === "prontos" && prontos === 0 ? "todos" : recorte;

  const noRecorte = (book: ShelfBook) => {
    if (recorteAtivo === "prontos") return marks.waitOf(book.id) !== null;
    if (recorte === "pendencias") return book.state === "a-revisar" || book.state === "em-captura";
    if (recorte === "sem-estrutura") return book.state === "sem-questoes";

    return true;
  };
  // Os dois filtros se compõem: recortar por estado e depois procurar dentro do recorte é como a
  // pessoa pensa — "entre os que precisam de mim, onde está o de Iezzi?".
  const filtrados = books.filter(
    (book) =>
      noRecorte(book) &&
      (!soDesta || book.via === null) &&
      (alvo === "" ||
        [book.title, book.nickname, book.subtitle, book.authors, book.edition]
          .filter((campo): campo is string => campo !== null)
          .some((campo) => campo.toLowerCase().includes(alvo))),
  );
  // Dentro de "Prontos para revisão" a estante vira fila: quem espera há mais tempo vem primeiro.
  // Nos outros recortes a ordem é a do servidor (última edição).
  const visiveis =
    recorteAtivo === "prontos"
      ? [...filtrados].sort((a, b) =>
          byHumanReviewAge(
            { readyAt: marks.waitOf(a.id)?.readyAt ?? "" },
            { readyAt: marks.waitOf(b.id)?.readyAt ?? "" },
          ),
        )
      : filtrados;
  const fila = recorteAtivo === "prontos";

  return (
    <AppShell
      activeModule="bibliotecas"
      breadcrumb={[{ label: "Bibliotecas", href: "/bibliotecas" }, { label: library.name }]}
      actions={
        <>
          <Button size="sm" variant="primary" icon="plus" onClick={() => setAdding(true)}>
            Adicionar livro
          </Button>
          {/* Exportar é ação de biblioteca inteira, e o protótipo a põe aqui, ao lado do que a
              preenche — não escondida em "Importar / exportar". */}
          <IconButton
            icon="download-cloud"
            aria-label={`Exportar “${library.name}” como .lbb`}
            variant="outline"
            size="sm"
            onClick={() => {
              // Download de arquivo, não navegação de página: a rota devolve `Content-Disposition`
              // e o roteador do Next não tem o que fazer com isso. A regra de lint não distingue
              // uma coisa da outra pelo caminho.
              // eslint-disable-next-line @next/next/no-location-assign-relative-destination
              window.location.href = `/api/workspaces/export?workspaceId=${library.id}`;
            }}
          />
        </>
      }
    >
      <div className="lbb-acervo lbb-acervo-wide">
        <div>
          <div className="lbb-greet">Biblioteca</div>
          <h1 className="lbb-greet-title">{library.name}</h1>
          <div className="lbb-card-meta" style={{ marginTop: 4 }}>
            {[
              `${books.length} ${books.length === 1 ? "livro" : "livros"}`,
              `${questionTotal} ${questionTotal === 1 ? "questão" : "questões"}`,
              lastActivityLabel ? `última atividade ${lastActivityLabel}` : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </div>
        </div>

        {library.description && (
          <p style={{ margin: "var(--space-3) 0 0", maxWidth: "56ch", color: "var(--text-secondary)" }}>
            {library.description}
          </p>
        )}

        {/*
          As bibliotecas incluídas (ADR 0024): os livros delas aparecem aqui, sem cópia, cada um
          com o selo de por onde vem. A linha só ocupa espaço quando há o que dizer ou o que fazer.
        */}
        <div className="lbb-card-meta" style={{ marginTop: "var(--space-3)", display: "flex", flexWrap: "wrap", gap: "var(--space-2)", alignItems: "center" }}>
          {included.length > 0 && <span>Inclui:</span>}
          {included.map((child) => (
            <span key={child.id} className="lbb-acervo-pill lbb-acervo-pill-icon" data-tone="neutral">
              <Link href={`/bibliotecas/${child.slug}`}>⊂ {child.name}</Link>
              <button
                type="button"
                aria-label={`Deixar de incluir ${child.name}`}
                title={`Deixar de incluir ${child.name}`}
                onClick={() => void mudarInclusao(child.id, false)}
                style={{ border: 0, background: "none", cursor: "pointer", padding: 0, color: "inherit" }}
              >
                ×
              </button>
            </span>
          ))}
          {otherLibraries.length > 0 && (
            <Button size="sm" variant="ghost" icon="plus" onClick={() => setIncluindo(true)}>
              Incluir biblioteca
            </Button>
          )}
          {erroInclusao && !incluindo && <span role="alert">{erroInclusao}</span>}
        </div>

        {books.length === 0 ? (
          <div style={{ marginTop: "var(--space-6)" }}>
            <EmptyState
              icon="book-open"
              title="Biblioteca criada — falta o primeiro livro"
              description="Cadastre um livro à mão, importe do Calibre ou traga um arquivo. Dá para começar só com o título."
              action={
                <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>
                  Adicionar primeiro livro
                </Button>
              }
            />
          </div>
        ) : (
          <>
            <div className="lbb-filterbar">
              <div className="lbb-search">
                <Icon name="search" size={14} />
                <input
                  type="text"
                  value={filtro}
                  placeholder="Filtrar por título, autor, edição…"
                  aria-label="Filtrar os livros"
                  onChange={(event) => setFiltro(event.target.value)}
                />
              </div>
              {/*
                Os recortes do protótipo. Cada um só aparece quando há livro nele: um "Sem
                estrutura" desabilitado numa biblioteca sem livros vazios é um controle ensinando
                a pessoa a ignorar controles — a mesma regra dos filtros do catálogo do Calibre.
              */}
              <Segmented
                aria-label="Recorte da estante"
                value={recorteAtivo}
                onChange={setRecorte}
                options={[
                  { id: "todos", label: "Todos" },
                  ...(books.some((b) => b.state === "a-revisar" || b.state === "em-captura")
                    ? [{ id: "pendencias", label: "Com pendências" }]
                    : []),
                  ...(books.some((b) => b.state === "sem-questoes")
                    ? [{ id: "sem-estrutura", label: "Sem estrutura" }]
                    : []),
                  ...(prontos > 0
                    ? [{ id: "prontos", label: `Prontos para revisão · ${prontos}` }]
                    : []),
                ]}
              />

              {temDeFora && (
                <Button
                  size="sm"
                  variant={soDesta ? "primary" : "secondary"}
                  aria-pressed={soDesta}
                  onClick={() => setSoDesta((atual) => !atual)}
                >
                  Só desta biblioteca
                </Button>
              )}

              <span className="lbb-section-spacer" />
              <span className="lbb-section-count">
                {visiveis.length === books.length
                  ? `${books.length} ${books.length === 1 ? "livro" : "livros"}`
                  : `${visiveis.length} de ${books.length}`}
              </span>
            </div>

            {fila && (
              <p className="lbb-queue-note">
                <Icon name="user-check" size={13} />
                <span>
                  Do que espera há mais tempo ao mais recente — a ordem em que vale dar o parecer.{" "}
                  <Link href="/revisao-humana">Ver a fila de todas as bibliotecas</Link>
                </span>
              </p>
            )}

            {visiveis.length === 0 ? (
              <div style={{ marginTop: "var(--space-5)" }}>
                {/*
                  O vazio precisa dizer **qual** filtro esvaziou.
                  
                  Com dois filtros compostos, "o filtro olha título, apelido…" manda procurar erro
                  na busca quando quem recortou foi o segmento — e a pessoa reescreve o termo três
                  vezes antes de olhar para cima.
                */}
                <EmptyState
                  icon="search"
                  title={
                    alvo === ""
                      ? "Nenhum livro neste recorte"
                      : `Nenhum livro casa com “${filtro.trim()}”`
                  }
                  description={
                    recorteAtivo !== "todos" && alvo !== ""
                      ? "Nenhum livro do recorte casa com a busca — o filtro olha título, apelido, subtítulo, autor e edição."
                      : recorteAtivo !== "todos"
                        ? "O recorte olha o estado editorial de cada livro."
                        : "O filtro olha título, apelido, subtítulo, autor e edição."
                  }
                  action={
                    <Button
                      variant="secondary"
                      onClick={() => {
                        setFiltro("");
                        setRecorte("todos");
                      }}
                    >
                      Limpar filtros
                    </Button>
                  }
                />
              </div>
            ) : (
              <>
                <div className="lbb-shelf" role="table" aria-label={`Livros de ${library.name}`}>
                  <div className="lbb-shelf-row lbb-shelf-head" role="row">
                    <span />
                    <span role="columnheader">Título</span>
                    <span role="columnheader" data-col="autor">
                      Autor
                    </span>
                    <span role="columnheader" data-col="edicao">
                      Edição
                    </span>
                    <span role="columnheader" style={{ textAlign: "right" }}>
                      Questões
                    </span>
                    <span role="columnheader">Estado</span>
                    <span role="columnheader">{fila ? "Aguardando" : "Última edição"}</span>
                    <span />
                  </div>

                  {visiveis.map((book) => (
                    <ShelfRow
                      key={book.id}
                      book={book}
                      marks={marks}
                      fila={fila}
                      librarySlug={library.slug}
                      onDelete={setExcluindo}
                      onUnshare={(alvoLivro) => void deixarDeCompartilhar(alvoLivro)}
                    />
                  ))}
                </div>

                <div className="lbb-shelf-hint">
                  <Icon name="circle-help" size={13} />
                  <span>
                    Clique num livro para abrir o resumo — de lá se vai para o editor ou para a
                    captura.
                  </span>
                </div>
              </>
            )}
          </>
        )}
      </div>

      <Modal
        open={adding}
        onClose={() => setAdding(false)}
        eyebrow="ADICIONAR LIVRO"
        title="De onde vem este livro?"
      >
        {/*
          Cada origem diz o que faz. Sem a frase, "Importar do Calibre" e "Importar arquivo .lbb"
          parecem a mesma operação com arquivos diferentes — e são coisas distintas: uma cria um
          livro, a outra despeja um acervo inteiro.
        */}
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
          <Origem
            href={`/bibliotecas/${library.slug}/livros/calibre`}
            icon="library"
            title="Importar do Calibre"
            desc="Absorve metadados, capa e o arquivo-fonte de um livro já catalogado."
          />
          <Origem
            href={`/bibliotecas/${library.slug}/livros/novo`}
            icon="pencil"
            title="Cadastrar manualmente"
            desc="Título, autor e editora agora; ISBN, série e capa quando você quiser."
          />
          {/*
            A quarta origem do protótipo (2431–2481). Ela e "Importar acervo .lbb" pareciam a
            mesma coisa enquanto nenhuma das duas dizia o que fazia: uma cria **um** livro a partir
            de um arquivo, a outra despeja um acervo inteiro e não cria livro nenhum.
          */}
          <Origem
            href={`/bibliotecas/${library.slug}/livros/novo?fonte=arquivo`}
            icon="file-text"
            title="A partir de um arquivo"
            desc="PDF, imagem ou EPUB como PDF fonte de um livro novo."
          />
          <Origem
            href={`/importar?destino=${library.id}`}
            icon="download-cloud"
            title="Importar livro .lbb"
            desc="Um livro já digitalizado, com questões, figuras e histórico, exportado de outra biblioteca ou de outro acervo."
          />
        </div>
      </Modal>

      <Modal
        open={incluindo}
        onClose={() => {
          setIncluindo(false);
          setErroInclusao(null);
        }}
        eyebrow="INCLUIR BIBLIOTECA"
        title={`Mostrar outra biblioteca dentro de “${library.name}”`}
      >
        <p style={{ marginTop: 0, color: "var(--text-secondary)" }}>
          Os livros dela passam a aparecer aqui, sem cópia — e o que ela inclui também. Nada muda
          nela.
        </p>
        {erroInclusao && (
          <p role="alert" style={{ color: "var(--danger-text)" }}>
            {erroInclusao}
          </p>
        )}
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
          {otherLibraries
            .filter((other) => !included.some((child) => child.id === other.id))
            .map((other) => (
              <button
                key={other.id}
                type="button"
                className="lbb-pick"
                onClick={() => void mudarInclusao(other.id, true)}
              >
                <span className="lbb-pick-icon">
                  <Icon name="library" size={14} />
                </span>
                <span className="lbb-pick-body">
                  <span className="lbb-pick-title">{other.name}</span>
                </span>
              </button>
            ))}
        </div>
      </Modal>

      {marks.viewport}

      <DeleteBookDialog
        target={excluindo ? { id: excluindo.id, title: excluindo.title } : null}
        onClose={() => setExcluindo(null)}
        // A estante é Server Component acima: sem o refresh, a linha excluída continuaria na tela
        // até alguém recarregar — e o `router.refresh` do próprio diálogo já cuida disso.
        onDeleted={() => setExcluindo(null)}
      />
    </AppShell>
  );
}

function ShelfRow({
  book,
  marks,
  fila,
  librarySlug,
  onDelete,
  onUnshare,
}: {
  readonly book: ShelfBook;
  readonly marks: HumanReviewMarks;
  /** No recorte "Prontos para revisão" a última coluna diz há quanto tempo o livro espera. */
  readonly fila: boolean;
  /** A biblioteca de onde o livro é aberto: as tags que se põem lá são as dela (ADR 0024). */
  readonly librarySlug: string;
  readonly onDelete: (book: ShelfBook) => void;
  readonly onUnshare: (book: ShelfBook) => void;
}) {
  const router = useRouter();
  const look = STATE_LOOK[book.state];
  const wait = marks.waitOf(book.id);
  // O livro que não é daqui abre com a biblioteca na URL: é ela que decide quais tags se veem.
  const contexto = book.via ? `?biblioteca=${encodeURIComponent(librarySlug)}` : "";

  return (
    <Link className="lbb-shelf-row" href={`/publications/${book.id}${contexto}`} role="row">
      <span className="lbb-shelf-mark" aria-hidden>
        {book.mark}
      </span>

      <span style={{ minWidth: 0 }} role="cell">
        <span className="lbb-shelf-title">
          {book.title}
          {/*
            O apelido em mono ao lado do título, e não no lugar dele: quem procura "FME 3" precisa
            achá-lo, e quem não conhece o apelido precisa continuar reconhecendo a capa.
          */}
          {book.nickname && <span className="lbb-shelf-nick">{book.nickname}</span>}
          {/*
            O selo de por onde o livro chega (ADR 0024): ↗ compartilhado, com a origem; ⊂ por uma
            biblioteca incluída. Sem selo, o livro é desta biblioteca.
          */}
          {book.via && (
            <span
              className="lbb-acervo-pill"
              data-tone="neutral"
              title={
                book.via.kind === "compartilhado"
                  ? `Compartilhado de ${book.via.libraryName}`
                  : `Vem da biblioteca incluída ${book.via.libraryName}`
              }
              style={{ marginLeft: "var(--space-2)" }}
            >
              {book.via.kind === "compartilhado" ? "↗" : "⊂"} {book.via.libraryName}
            </span>
          )}
        </span>
        {book.subtitle && <span className="lbb-shelf-sub">{book.subtitle}</span>}
      </span>

      <span className="lbb-shelf-cell" data-col="autor" role="cell">
        {book.authors ?? "—"}
      </span>
      <span className="lbb-shelf-cell" data-col="edicao" role="cell">
        {book.edition ?? "—"}
      </span>
      <span className="lbb-shelf-num" role="cell">
        {book.questionCount}
      </span>

      <span className="lbb-shelf-states" role="cell">
        {/*
          Antes do chip de estado, e os dois aparecem: "N a revisar" é o que o dono vai revisar. A
          frase completa (desde quando, há quantos dias) vai no `title` e no `aria-label`: o chip
          cabe em uma linha só porque diz pouco, e o resto se lê ao apontar.
        */}
        {wait && (
          <span
            className="lbb-acervo-pill lbb-acervo-pill-icon"
            data-tone="pink"
            role="img"
            title={wait.phrase}
            aria-label={wait.phrase}
          >
            <Icon name="user-check" size={11} />
            {HUMAN_REVIEW_CHIP}
          </span>
        )}
        <span className="lbb-acervo-pill lbb-acervo-pill-icon" data-tone={look.tone}>
          <Icon name={look.icon} size={11} />
          {/* A contagem entra no rótulo: "a revisar" sem número não diz se é uma ou quarenta. */}
          {book.state === "a-revisar" ? `${book.invalidCount} a revisar` : look.label}
        </span>
      </span>

      <span className="lbb-shelf-cell" role="cell">
        {fila && wait ? wait.relative : book.updatedLabel}
      </span>

      {/*
        O menu fica fora do fluxo do link, no fim da linha. Botão dentro de âncora é HTML inválido
        e o clique navega antes de o menu abrir — foi o mesmo cuidado do card de biblioteca.
      */}
      <span onClick={(event) => event.preventDefault()} role="cell">
        <MenuButton
          aria-label={`Ações do livro ${book.title}`}
          groups={[
            [
              {
                id: "editor",
                label: "Abrir no editor",
                icon: "pencil",
                onSelect: () => router.push(`/publications/${book.id}/editor${contexto}`),
              },
              {
                id: "captura",
                label: "Capturar questões",
                icon: "scan-text",
                onSelect: () => router.push(`/publications/${book.id}/ingestao`),
              },
            ],
            [
              {
                id: "pronto-revisao",
                label: wait ? "Tirar a marca de pronto" : "Marcar pronto para revisão humana",
                icon: "user-check",
                onSelect: () =>
                  wait ? marks.unmark(book.id, book.title) : marks.mark(book.id, book.title),
              },
            ],
            // Excluir só na origem: daqui, apagaria o livro de todas as bibliotecas. O compartilhado
            // sai só daqui; o que vem por uma incluída não tem o que fazer nesta estante.
            ...(book.via === null
              ? [
                  [
                    {
                      id: "excluir",
                      label: "Excluir livro",
                      icon: "x" as const,
                      tone: "danger" as const,
                      // Em grupo separado, e por último: o menu do protótipo termina em `Excluir`,
                      // e separar é o que impede o clique de inércia depois de "Capturar questões".
                      onSelect: () => onDelete(book),
                    },
                  ],
                ]
              : book.via.kind === "compartilhado"
                ? [
                    [
                      {
                        id: "deixar-de-compartilhar",
                        label: "Deixar de compartilhar aqui",
                        icon: "x" as const,
                        onSelect: () => onUnshare(book),
                      },
                    ],
                  ]
                : []),
          ]}
        />
      </span>
    </Link>
  );
}

function Origem({
  href,
  icon,
  title,
  desc,
}: {
  readonly href: string;
  readonly icon: IconName;
  readonly title: string;
  readonly desc: string;
}) {
  return (
    <Link className="lbb-pick" href={href}>
      <span className="lbb-pick-icon">
        <Icon name={icon} size={14} />
      </span>
      <span className="lbb-pick-body">
        <span className="lbb-pick-title">{title}</span>
        <span className="lbb-pick-desc">{desc}</span>
      </span>
    </Link>
  );
}
