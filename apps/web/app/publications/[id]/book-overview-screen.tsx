"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";

import { Banner, Button, Icon, type IconName } from "@/design-system";
import type { HumanReviewWait } from "@modules/publications/domain/human-review";

import { useAcervoStyles } from "../../acervo-styles";
import { AppShell } from "../../app-shell";
import { useHumanReviewMarks } from "../../human-review/use-human-review-marks";
import { OcrBlock } from "./ocr-block";
import { LibrariesBlock, type LibrariesBlockData } from "./libraries-block";
import { ResolutionBlock, type ResolutionBlockData } from "./resolution-block";
import type { OcrStatusView } from "@modules/ocr/ui/ocr-client";

/**
 * O overview de um livro — a parada entre escolher e editar (protótipo, 492–599).
 *
 * Até aqui `/publications/[id]` abria o workbench direto, e era um salto: quem clica num livro na
 * estante ainda não decidiu *o que fazer com ele*, e a árvore de 148 nós não responde "o que falta
 * aqui". Esta tela responde, com quatro blocos e nada mais — identidade, o que está errado, a
 * estrutura e a fonte —, e o editor passou a morar em `/publications/[id]/editor`.
 *
 * É também o motivo pelo qual o rail do protótipo lista `Publicações` **e** `Editor do livro`:
 * são dois lugares diferentes, e agora o app tem os dois.
 */

/**
 * O DTO da tela, declarado aqui e não importado do read model.
 *
 * O read model é `server-only`, e um `import type` que atravessa essa fronteira volta a puxar o
 * módulo no bundle do cliente na primeira vez que alguém trocar o `type` por um valor. A estante
 * declara o dela pelo mesmo motivo; o `page.tsx` liga os dois, e o `tsc` reclama se divergirem.
 */
export interface ScreenChapter {
  readonly id: string;
  readonly label: string;
  readonly title: string;
  readonly questionCount: number;
  readonly invalidCount: number;
  readonly reviewedCount: number;
  readonly pct: number;
}

export interface ScreenIssue {
  readonly kind: string;
  readonly label: string;
  readonly where: string;
  readonly cta: string;
  readonly href: string;
  readonly icon: IconName;
}

export interface BookOverviewScreenProps {
  /** O livro de resoluções (ADR 0013); `null` quando não há o que mostrar. */
  readonly resolution?: ResolutionBlockData | null;
  /** O estado do "Reconhecer texto (OCR)"; `null` quando o livro não tem PDF fonte. */
  readonly ocr?: OcrStatusView | null;
  /** Em quais bibliotecas o livro aparece (ADR 0024). */
  readonly libraries?: LibrariesBlockData | null;
  /**
   * A biblioteca de onde o livro foi aberto, quando não é a de origem (`?biblioteca=`): o caminho
   * de volta aponta para ela, e o editor abre com as tags dela.
   */
  readonly context?: { readonly id: string; readonly name: string; readonly slug: string } | null;
  readonly book: {
    readonly id: string;
    readonly title: string;
    readonly subtitle: string | null;
    readonly nickname: string | null;
    readonly authors: string | null;
    readonly libraryName: string;
    readonly librarySlug: string;
    readonly mark: string;
    readonly meta: readonly { readonly k: string; readonly v: string }[];
    readonly chapters: readonly ScreenChapter[];
    readonly questionCount: number;
    readonly invalidCount: number;
    readonly issues: readonly ScreenIssue[];
    readonly source: {
      readonly filename: string;
      readonly size: string;
      readonly origin: string;
    } | null;
    /** As fontes que o livro já teve — trocar não apaga (D44.5). */
    readonly previousSources: readonly {
      readonly id: string;
      readonly filename: string;
      readonly size: string;
    }[];
    readonly capture: {
      readonly queued: number;
      readonly lastPage: number | null;
      readonly pct: number;
      readonly label: string;
    } | null;
    readonly reviewedRange: string | null;
    readonly isEmpty: boolean;
    /** "Livro criado agora" — só enquanto for verdade. Resolvido no servidor. */
    readonly justCreated: boolean;
    /** A marca "Pronto Revisão Humana" e a espera, já ditas pelo servidor; `null` sem a marca. */
    readonly humanReviewWait: HumanReviewWait | null;
  };
}

export function BookOverviewScreen({
  book,
  resolution = null,
  ocr = null,
  libraries = null,
  context = null,
}: BookOverviewScreenProps) {
  useAcervoStyles();
  const router = useRouter();

  const [criando, setCriando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  // É aqui, e não só na estante, que o dono dá o parecer — então é aqui que a marca sai.
  const marks = useHumanReviewMarks(
    useMemo(() => new Map([[book.id, book.humanReviewWait]]), [book.id, book.humanReviewWait]),
  );
  const espera = marks.waitOf(book.id);

  // De outra biblioteca, o editor abre no contexto dela (as tags são as dela, ADR 0024).
  const daqui = context ? `biblioteca=${encodeURIComponent(context.slug)}` : "";
  const editorBase = `/publications/${book.id}/editor`;
  const editor = daqui ? `${editorBase}?${daqui}` : editorBase;
  const editorCom = (query: string) => `${editorBase}?${query}${daqui ? `&${daqui}` : ""}`;
  const captura = `/publications/${book.id}/ingestao`;
  const scan = `/publications/${book.id}/scan`;
  /**
   * O catálogo do Calibre aberto **para este livro** (D44.1).
   *
   * A mesma tela de sempre, com o destino na query string: quem chega por aqui escolhe um livro do
   * catálogo e o PDF dele vira a fonte deste. Um diálogo novo de busca teria que reaprender a
   * listar, filtrar por formato, filtrar por série e avisar de duplicata — tudo o que aquela tela
   * já faz.
   */
  const catalogo = `/bibliotecas/${book.librarySlug}/livros/calibre?para=${book.id}`;

  /**
   * "Criar primeiro capítulo" **cria** o capítulo.
   *
   * O caminho fácil seria mandar para o editor e deixar a pessoa achar o menu de adicionar. Mas o
   * botão promete um capítulo, e quem clica nele está no primeiro minuto do livro — é exatamente
   * quem ainda não sabe onde fica o menu. O capítulo nasce aqui e o editor abre nele.
   */
  const criarPrimeiroCapitulo = async () => {
    setCriando(true);
    setErro(null);

    try {
      const response = await fetch(`/api/publications/${book.id}/nodes`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "CHAPTER",
          title: "Capítulo 1",
          placement: { kind: "lastChild", parentId: null },
        }),
      });

      const payload = (await response.json()) as { id?: string; message?: string };
      if (!response.ok || !payload.id) {
        setErro(payload.message ?? "Não deu para criar o capítulo.");
        return;
      }

      router.push(editorCom(`node=${payload.id}`));
    } catch {
      setErro("Não deu para falar com o servidor.");
    } finally {
      setCriando(false);
    }
  };

  return (
    <AppShell
      activeModule="publicacoes"
      publicationId={book.id}
      breadcrumb={[
        { label: "Bibliotecas", href: "/bibliotecas" },
        context
          ? { label: context.name, href: `/bibliotecas/${context.slug}` }
          : { label: book.libraryName, href: `/bibliotecas/${book.librarySlug}` },
        { label: book.title },
      ]}
    >
      <div className="lbb-acervo">
        {/*
          A faixa rosa é a primeira coisa da página: quem chega por "Revisão humana" ou pela estante
          veio dar o parecer, e o botão que o encerra tem de estar onde o olho já está. Aparece e
          some no clique (otimista) — o "Desfazer" fica no aviso.
        */}
        {espera && (
          <section className="lbb-ready-band" aria-label="Pronto Revisão Humana">
            <span className="lbb-ready-band-icon" aria-hidden>
              <Icon name="user-check" size={16} />
            </span>
            <div className="lbb-ready-band-body">
              <div className="lbb-ready-band-title">{espera.phrase}</div>
              <div className="lbb-ready-band-sub">
                Captura, aprovação, Conferência, revisão e conserto estão feitos — falta o seu
                parecer.
              </div>
            </div>
            <Button
              variant="secondary"
              size="sm"
              icon="check"
              onClick={() => marks.unmark(book.id, book.title)}
            >
              Parecer dado — tirar a marca
            </Button>
          </section>
        )}

        <div className="lbb-book-head">
          {/* A lombada desenhada, não a capa real: o acervo importado quase nunca traz imagem, e
              um retângulo cinza escrito "sem capa" identifica menos que o título na lombada. */}
          <div className="lbb-book-cover" aria-hidden>
            <div className="lbb-book-cover-title">{book.title}</div>
            <div>
              <div className="lbb-book-cover-mark">{book.mark}</div>
              {book.authors && <div className="lbb-book-cover-author">{book.authors}</div>}
            </div>
          </div>

          <div style={{ flex: 1, minWidth: 0 }}>
            {/* "Livro criado agora" em tom ok, e só enquanto for verdade (protótipo, 609). É o
                reconhecimento do gesto que acabou de acontecer — passados alguns minutos vira
                ruído, e volta a ser o endereço do livro. */}
            <div className="lbb-greet" data-tone={book.justCreated ? "ok" : undefined}>
              {book.justCreated ? "Livro criado agora" : `Livro · ${book.libraryName}`}
            </div>
            <h1 className="lbb-book-title">
              {book.title}
              {/*
                O apelido ao lado do título, e não na grade de metadados: metadado é o que se
                consulta, e o apelido é como o livro se chama — pertence à identidade, junto do
                título, e não à lista de fichas catalográficas embaixo.
              */}
              {book.nickname && <span className="lbb-shelf-nick">{book.nickname}</span>}
            </h1>
            <div className="lbb-book-sub">
              {[book.subtitle, book.authors].filter(Boolean).join(" · ") || "Sem subtítulo"}
            </div>

            {book.meta.length > 0 && (
              <dl className="lbb-book-meta">
                {book.meta.map((par) => (
                  <div key={par.k}>
                    <dt>{par.k}</dt>
                    <dd>{par.v}</dd>
                  </div>
                ))}
              </dl>
            )}

            {/* No livro vazio a linha de ações some: as escolhas dele são outras, e ficam no
                centro da tela em vez de repartidas entre dois lugares. */}
            {!book.isEmpty && (
              <div className="lbb-acervo-actions">
                <Button variant="primary" icon="pencil" href={editor}>
                  Abrir no editor
                </Button>
                <Button variant="secondary" icon="scan-text" href={captura}>
                  Capturar questões
                </Button>
                {book.source && (
                  <Button variant="secondary" icon="file-text" href={captura}>
                    Abrir fonte (PDF)
                  </Button>
                )}
                {book.source && (
                  <Button variant="secondary" icon="sparkles" href={scan}>
                    Escanear o livro
                  </Button>
                )}
                <Button variant="ghost" icon="list-checks" href={`/publications/${book.id}/revisao-de-formulas`}>
                  Revisão de fórmulas
                </Button>
                <Button variant="ghost" icon="settings-2" href={editorCom("metadados=1")}>
                  Metadados
                </Button>
                {/* Sem a marca, a ação de marcar mora aqui; com ela, a faixa de cima é a ação. */}
                {!espera && (
                  <Button
                    variant="ghost"
                    icon="user-check"
                    onClick={() => marks.mark(book.id, book.title)}
                  >
                    Marcar pronto para revisão humana
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>

        {resolution && <ResolutionBlock bookId={book.id} data={resolution} />}
        {libraries && <LibrariesBlock bookId={book.id} data={libraries} />}

        {/*
          No livro vazio a faixa some. Ela diria "o livro ainda não tem questão nenhuma" e "sem
          fonte anexada" logo acima de uma tela inteira dedicada a dizer as duas coisas — repetir
          o aviso a dois centímetros de si mesmo é como uma tela ensina a não ler avisos. O
          protótipo também não a tem neste estado.
        */}
        {!book.isEmpty && book.issues.length > 0 && (
          <section className="lbb-attention" aria-labelledby="lbb-atencao">
            <div className="lbb-attention-head">
              <Icon name="triangle-alert" size={14} />
              <span id="lbb-atencao">Precisa da sua atenção</span>
              <span className="lbb-attention-count">
                {book.issues.length} {book.issues.length === 1 ? "item" : "itens"}
              </span>
            </div>
            {book.issues.map((issue) => (
              <Link key={issue.kind} className="lbb-attention-row" href={issue.href}>
                <Icon name={issue.icon} size={14} />
                <span className="lbb-attention-label">{issue.label}</span>
                <span className="lbb-attention-where">{issue.where}</span>
                <span className="lbb-attention-cta">{issue.cta}</span>
              </Link>
            ))}
          </section>
        )}

        {erro && (
          <div style={{ marginTop: "var(--space-4)" }}>
            <Banner tone="danger" title="Não deu" onDismiss={() => setErro(null)}>
              {erro}
            </Banner>
          </div>
        )}

        {/*
          `LIVRO · vazio` (protótipo, 601–642) — uma tela diferente, e não a mesma com menos coisa.
          Um livro cheio responde "o que falta aqui?"; um livro vazio responde "por onde começo?",
          e uma grade de estrutura vazia ao lado da caixa de fonte responde à primeira com silêncio.
        */}
        {book.isEmpty ? (
          <div className="lbb-book-empty">
            <div className="lbb-book-empty-icon" aria-hidden>
              <Icon name="list-tree" size={20} />
            </div>
            <h2>Este livro ainda não tem capítulos nem questões</h2>
            <p>
              Você pode montar a estrutura primeiro ou já começar recortando questões do PDF — nesse
              caso o recorte cria o capítulo que recebe a primeira.
            </p>

            <div className="lbb-book-empty-actions">
              <Button variant="primary" icon="scan-text" href={captura}>
                Capturar primeira questão
              </Button>
              {/*
                Este cria o capítulo de verdade. Mandar para o editor e deixar a pessoa achar o
                menu seria oferecer um botão que promete um capítulo e entrega uma tela.
              */}
              <Button
                variant="secondary"
                icon="plus"
                loading={criando}
                onClick={() => void criarPrimeiroCapitulo()}
              >
                Criar primeiro capítulo
              </Button>
              {book.source && (
                <Button variant="secondary" icon="file-text" href={captura}>
                  Abrir PDF fonte
                </Button>
              )}
              {/*
                A quarta ação do protótipo — `Importar estrutura` — existe agora como scan (D45):
                o livro inteiro vira uma proposta de capítulos, seções e exercícios, que só entra
                no acervo depois de revisada. Sem PDF fonte não há o que varrer, e o botão some.
              */}
              {book.source && (
                <Button variant="secondary" icon="sparkles" href={scan}>
                  Escanear o livro
                </Button>
              )}
            </div>

            <span className="lbb-book-empty-foot">
              {book.source
                ? "a captura por recorte já tem de onde partir — a fonte está anexada"
                : "sem fonte anexada ainda: dá para montar a estrutura à mão e anexar depois"}
            </span>
            {ocr && <OcrBlock bookId={book.id} initial={ocr} />}
          </div>
        ) : (
        <div className="lbb-book-split">
          <section>
            <div className="lbb-section-head">
              <h2 className="lbb-greet-title" style={{ fontSize: "var(--text-section)" }}>
                Estrutura
              </h2>
              <span className="lbb-section-count">
                {book.chapters.length} {book.chapters.length === 1 ? "capítulo" : "capítulos"} ·{" "}
                {book.questionCount} {book.questionCount === 1 ? "questão" : "questões"}
              </span>
            </div>

            {book.chapters.length === 0 ? (
              <div className="lbb-chapters">
                <div className="lbb-chapter" style={{ color: "var(--text-secondary)" }}>
                  Nenhum capítulo ainda — a estrutura nasce no editor ou vem da importação.
                </div>
              </div>
            ) : (
              <div className="lbb-chapters">
                {book.chapters.map((capitulo) => (
                  <Link
                    key={capitulo.id}
                    className="lbb-chapter"
                    href={editorCom(`node=${capitulo.id}`)}
                  >
                    <span className="lbb-chapter-n">{capitulo.label}</span>
                    <span className="lbb-chapter-title">{capitulo.title}</span>
                    {/*
                      A barra tem três tons e nenhum é decorativo: verde é capítulo revisado
                      inteiro, âmbar é capítulo com questão reprovada, cinza é capítulo vazio.
                      A largura sozinha não distingue "quase pronto" de "quase todo errado".
                    */}
                    <span
                      className="lbb-bar"
                      data-tone={toneDoCapitulo(capitulo)}
                      role="img"
                      aria-label={`${capitulo.reviewedCount} de ${capitulo.questionCount} revisadas`}
                    >
                      <span style={{ width: `${capitulo.pct}%` }} />
                    </span>
                    <span className="lbb-chapter-count">
                      {capitulo.questionCount === 0
                        ? "—"
                        : `${capitulo.reviewedCount}/${capitulo.questionCount}`}
                    </span>
                  </Link>
                ))}
              </div>
            )}
          </section>

          <section className="lbb-source">
            <div className="lbb-acervo-eyebrow" style={{ marginBottom: 0 }}>
              PDF fonte
            </div>

            {book.source ? (
              <>
                <div className="lbb-source-file">
                  <Icon name="file-text" size={18} />
                  <div style={{ minWidth: 0 }}>
                    <div className="lbb-source-name">{book.source.filename}</div>
                    <div className="lbb-source-size">{book.source.size}</div>
                  </div>
                </div>
                <div className="lbb-source-origin">{book.source.origin}</div>
                <div style={{ marginTop: "var(--space-3)" }}>
                  <Button
                    variant="secondary"
                    size="sm"
                    icon="scan-text"
                    href={captura}
                    style={{ width: "100%" }}
                  >
                    Abrir e recortar
                  </Button>
                </div>
              </>
            ) : (
              <div className="lbb-source-origin" style={{ borderTop: 0, paddingTop: 10 }}>
                Nenhum arquivo anexado. Sem fonte não há o que recortar — capturar questões começa
                por aqui.
              </div>
            )}

            {/*
              **Anexar é do livro, e tem duas origens** (D44.1).

              Era aqui que a tela dizia a falta e não oferecia saída: a pendência "Sem PDF fonte
              anexado" levava à ingestão, que sobe arquivo do computador, e do Calibre não havia
              caminho nenhum — a pergunta "como vinculo o livro do Calibre a este?" não tinha
              resposta porque não havia botão. Agora tem os dois, lado a lado, e o rótulo diz de
              onde o arquivo vem.
            */}
            <div style={{ marginTop: "var(--space-3)", display: "grid", gap: "var(--space-2)" }}>
              {book.source && (
                <div className="lbb-acervo-eyebrow" style={{ marginBottom: 0 }}>
                  Trocar o PDF fonte
                </div>
              )}
              <Button
                variant={book.source ? "ghost" : "primary"}
                size="sm"
                icon="download-cloud"
                href={captura}
                style={{ width: "100%" }}
              >
                Anexar do computador
              </Button>
              <Button
                variant={book.source ? "ghost" : "secondary"}
                size="sm"
                icon="library"
                href={catalogo}
                style={{ width: "100%" }}
              >
                Anexar do catálogo do Calibre
              </Button>
              {book.source && (
                <span style={{ color: "var(--text-muted)", fontSize: "var(--text-body-sm)" }}>
                  O arquivo de agora continua no acervo: os recortes já feitos apontam para ele.
                </span>
              )}
            </div>

            {/* O PDF digitalizado vira pesquisável; o de antes fica guardado como "PDF digitalizado". */}
            {ocr && <OcrBlock bookId={book.id} initial={ocr} />}

            {/* Trocar não apaga: as fontes anteriores continuam listadas (D44.5). */}
            {book.previousSources.length > 0 && (
              <div className="lbb-source-progress">
                <div className="lbb-acervo-eyebrow" style={{ marginBottom: 0 }}>
                  {book.previousSources.length === 1
                    ? "Fonte anterior"
                    : "Fontes anteriores"}
                </div>
                {book.previousSources.map((fonte) => (
                  <div key={fonte.id} className="lbb-source-file" style={{ opacity: 0.75 }}>
                    <Icon name="file-text" size={16} />
                    <div style={{ minWidth: 0 }}>
                      <div className="lbb-source-name">{fonte.filename}</div>
                      <div className="lbb-source-size">{fonte.size} · guardada no acervo</div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {book.capture && (
              <div className="lbb-source-progress">
                <div className="lbb-acervo-eyebrow" style={{ marginBottom: 0 }}>
                  Progresso de captura
                </div>
                <div className="lbb-source-bar">
                  <span className="lbb-bar" data-tone={book.capture.queued > 0 ? "warn" : undefined}>
                    <span style={{ width: `${book.capture.pct}%` }} />
                  </span>
                  <span className="lbb-source-size">{book.capture.label}</span>
                </div>
                {/*
                  O protótipo escreve "148 / ~410", com a estimativa por página do PDF. Não temos a
                  contagem de páginas guardada, e inventá-la seria ficção num lugar de decisão —
                  então o denominador é o número real de recortes feitos, e a linha abaixo diz até
                  onde o trabalho chegou de verdade.
                */}
                <span style={{ color: "var(--text-muted)", fontSize: "var(--text-body-sm)" }}>
                  {[book.reviewedRange, book.capture.lastPage ? `até a página ${book.capture.lastPage}` : null]
                    .filter(Boolean)
                    .join(" · ") || "nenhum capítulo revisado ainda"}
                </span>
              </div>
            )}
          </section>
        </div>
        )}
      </div>
      {marks.viewport}
    </AppShell>
  );
}

/** Verde só quando o capítulo está inteiro e certo; cinza quando está vazio; âmbar no resto. */
function toneDoCapitulo(capitulo: {
  questionCount: number;
  invalidCount: number;
}): "warn" | "neutral" | undefined {
  if (capitulo.questionCount === 0) return "neutral";
  if (capitulo.invalidCount > 0) return "warn";

  return undefined;
}
