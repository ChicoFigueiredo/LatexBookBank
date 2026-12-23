"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Badge, Banner, Button, Checkbox, Select, Tabs, useStoredState } from "@/design-system";

import type { ChapterReviewData } from "../domain/chapter-review";
import { CAUSES, type Cause } from "../domain/cause";
import type { MathEngine } from "../domain/engine";
import { CAUSE_LABELS, type PanelCell } from "../domain/panel";
import { CauseForm } from "./CauseForm";
import { CellFacts, mono, muted, WhoField } from "./CellFacts";
import type { ChapterApi, MarkRequest } from "./panel-client";
import { reconferMessage, rewriteQuestion, runCells, textRewrites } from "./run-reconfer";

/**
 * A Revisão de fórmulas de um capítulo (ADR 0027): o dono confirma em lote, com o livro ao lado. As
 * divergências sem causa, a amostra de 5% das que bateram e as questões que mudaram depois da
 * Conferência.
 */

const PAGE = 20;

type Tab = "divergencias" | "amostra" | "reconferir";

const KINDS: readonly { readonly id: string; readonly label: string; test(cell: PanelCell): boolean }[] = [
  { id: "falhou", label: "diverge", test: (c) => c.storedVerdict === "falhou" },
  { id: "suspeito", label: "gabarito suspeito", test: (c) => c.storedVerdict === "gabarito_suspeito" },
  { id: "paridade", label: "paridade falsa", test: (c) => c.parity === false },
  { id: "recusada", label: "recusada", test: (c) => c.level === "RECUSADA" },
  { id: "sem_gabarito", label: "sem gabarito", test: (c) => c.storedVerdict === "sem_gabarito" },
];

const matches = (cell: PanelCell, filter: string): boolean => {
  if (filter === "") return true;
  if (filter === "sem-proposta") return cell.proposal === null;
  const [group, value] = filter.split(":");
  if (group === "causa") return cell.proposal?.cause === (value as Cause);
  return KINDS.find((kind) => kind.id === value)?.test(cell) ?? true;
};

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const row = { display: "flex", flexWrap: "wrap", gap: "var(--space-2)", alignItems: "center" } as const;
const card = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--space-2)",
  padding: "var(--space-3)",
  border: "1px solid var(--border-default)",
  borderRadius: "var(--radius-md)",
} as const;

const editorHref = (publicationId: string, nodeId: string): string =>
  `/publications/${publicationId}/editor?node=${encodeURIComponent(nodeId)}`;

/** O recorte da página, pedido só quando o cartão chega perto da tela. */
function PageCrop({ api, nodeId }: { readonly api: ChapterApi; readonly nodeId: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(typeof IntersectionObserver === "undefined");
  const [images, setImages] = useState<readonly string[] | string | null>(null);

  useEffect(() => {
    if (near || box.current === null) return;
    const observer = new IntersectionObserver(
      (entries) => entries.some((entry) => entry.isIntersecting) && setNear(true),
      { rootMargin: "400px" },
    );
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [near]);

  useEffect(() => {
    if (!near) return;
    let cancelled = false;
    api.crops(nodeId).then(
      (found) => !cancelled && setImages(found),
      (error: unknown) => !cancelled && setImages(messageOf(error)),
    );
    return () => {
      cancelled = true;
    };
  }, [near, api, nodeId]);

  return (
    <div ref={box} style={{ minHeight: 24, display: "flex", flexDirection: "column", alignItems: "flex-start", gap: "var(--space-2)" }}>
      {images === null ? (
        <span style={muted}>recortando a página…</span>
      ) : typeof images === "string" ? (
        <span style={muted}>Sem recorte: {images}</span>
      ) : images.length === 0 ? (
        <span style={muted}>Sem recorte: a questão não tem âncora na fonte.</span>
      ) : (
        images.map((src, index) => (
          // eslint-disable-next-line @next/next/no-img-element -- `data:` URL gerada na hora
          <img
            key={index}
            src={src}
            alt={`Página do livro, recorte ${index + 1}`}
            style={{ display: "block", maxWidth: "100%", border: "1px solid var(--border-default)" }}
          />
        ))
      )}
    </div>
  );
}

function Board({ data }: { readonly data: ChapterReviewData }) {
  const { board } = data;
  const total = board.caused + board.uncaused + board.sampleSize;
  const done = board.caused + board.sampleConfirmed;
  const facts: readonly (readonly [string, number])[] = [
    ["células", board.cells],
    ["conferidas", board.checked],
    ["confirmadas", board.confirmed],
    ["a decidir, sem causa", board.uncaused],
    ["com proposta", board.proposed],
    ["sem fórmula", board.withoutFormula],
    ["itens sem célula", board.withoutCells],
  ];
  return (
    <section aria-label="Placar do capítulo" style={card}>
      {board.noAnswers && (
        <Banner tone="warn" title="Capítulo sem gabarito: nada aqui está conferido">
          Sem gabarito: o motor calculou, mas não há resposta do livro para comparar.
        </Banner>
      )}
      <div style={row}>
        {board.ready ? (
          <Badge tone="ok">capítulo pronto para enviar</Badge>
        ) : (
          <>
            <Badge tone="warn">ainda não está pronto</Badge>
            <span style={muted}>falta: {board.missing.join(" · ")}</span>
          </>
        )}
      </div>
      <dl style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-4)", margin: 0 }}>
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt style={muted}>{label}</dt>
            <dd style={{ ...mono, margin: 0, fontSize: "var(--text-section)" }}>{value}</dd>
          </div>
        ))}
      </dl>
      <div style={row}>
        <progress
          aria-label="Causas marcadas e amostra confirmada"
          max={Math.max(total, 1)}
          value={done}
          style={{ flex: 1, minWidth: "12rem", accentColor: "var(--accent)" }}
        />
        <span style={muted}>
          {done} de {total}: causas {board.caused}/{board.caused + board.uncaused}, amostra{" "}
          {board.sampleConfirmed}/{board.sampleSize}
        </span>
      </div>
    </section>
  );
}

export function ChapterReview({
  publicationId,
  initialChapter,
  engine,
  api,
  onChapter,
}: {
  readonly publicationId: string;
  readonly initialChapter: number | null;
  readonly engine: MathEngine;
  readonly api: ChapterApi;
  readonly onChapter?: (chapter: number) => void;
}) {
  const [chapter, setChapter] = useState(initialChapter);
  const [data, setData] = useState<ChapterReviewData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("divergencias");
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [by, setBy] = useStoredState("lbb:math-derive:quem", "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const reload = useCallback(
    () =>
      api.load(chapter).then(
        (found) => {
          setData(found);
          setLoadError(null);
        },
        (error: unknown) => setLoadError(messageOf(error)),
      ),
    [api, chapter],
  );
  useEffect(() => {
    void reload();
  }, [reload]);

  const byKey = useMemo(() => new Map((data?.cells ?? []).map((c) => [c.chave, c])), [data]);
  const lists = useMemo(() => {
    const pick = (keys: readonly string[]) => keys.flatMap((key) => byKey.get(key) ?? []);
    return {
      divergencias: pick(data?.divergent ?? []),
      amostra: pick(data?.sample ?? []),
      reconferir: (data?.cells ?? []).filter((c) => c.role === "calculo" && (c.stale || c.redo)),
    };
  }, [data, byKey]);

  /** Trocar de lista esquece a seleção: nada se confirma sem estar à vista. */
  const restart = () => {
    setPage(0);
    setSelected(new Set());
    setMessage(null);
  };

  const act = async (work: () => Promise<string>, needsName = true) => {
    if (needsName && !by.trim()) {
      setMessage("Diga quem está confirmando ou marcando (o seu nome ou e-mail).");
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      setMessage(await work());
      setSelected(new Set());
    } catch (error) {
      setMessage(messageOf(error));
    }
    await reload();
    setBusy(false);
  };

  if (loadError !== null && data === null) {
    return (
      <Banner tone="danger" title="A Revisão de fórmulas não carregou" actions={<Button size="sm" onClick={() => void reload()}>Tentar de novo</Button>}>
        {loadError}
      </Banner>
    );
  }
  if (data === null) return <p>lendo o capítulo…</p>;
  if (data.chapter === null) return <p style={muted}>Este livro não tem capítulo numerado com seções.</p>;
  const current = data.chapter;

  const filtered = tab === "divergencias" ? lists.divergencias.filter((c) => matches(c, filter)) : lists[tab];
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const at = Math.min(page, pages - 1);
  const shown = filtered.slice(at * PAGE, (at + 1) * PAGE);
  const chosen = [...selected].flatMap((key) => byKey.get(key) ?? []);
  const markable = chosen.filter((c) => c.cause === null);

  const toggle = (chave: string) =>
    setSelected((now) => {
      const next = new Set(now);
      if (!next.delete(chave)) next.add(chave);
      return next;
    });

  const confirm = (keys: readonly string[]) =>
    act(async () => {
      const done = await api.confirm(current, by.trim(), keys);
      return [
        `${done.confirmed} Célula(s) Confirmada(s).`,
        ...(done.notSent > 0 ? [`${done.notSent} na fila do Acervo de Células.`] : []),
        ...done.errors,
      ].join(" ");
    });

  const mark = (request: MarkRequest) =>
    act(async () => {
      const rewrites = textRewrites(data.cells, request);
      if (rewrites > 0 && !rewriteQuestion(rewrites)) return "Nada foi marcado.";
      const { outcomes } = await api.mark(current, by.trim(), { ...request, confirmTextChanges: rewrites > 0 });
      const refused = outcomes.filter((o) => !o.marked);
      return [
        `${outcomes.length - refused.length} de ${outcomes.length} marcada(s).`,
        ...refused.map((o) => `${o.chave}: ${o.message}.`),
        ...(rewrites > 0 ? ["Reconfira as questões corrigidas na aba Reconferir."] : []),
      ].join(" ");
    });

  const reconfer = (nodeId: string) =>
    act(async () => reconferMessage(await api.reconfer(nodeId, await runCells(engine, await api.node(nodeId)))), false);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
      <div style={row}>
        <Select
          aria-label="Capítulo"
          style={{ maxWidth: "28rem" }}
          value={current}
          onChange={(e) => {
            const next = Number(e.target.value);
            restart();
            setFilter("");
            setData(null);
            setChapter(next);
            onChapter?.(next);
          }}
        >
          {data.chapters.map((c) => (
            <option key={c.number} value={c.number}>
              Capítulo {c.title}
            </option>
          ))}
        </Select>
        <WhoField by={by} setBy={setBy} />
      </div>

      <Board data={data} />

      <Tabs
        aria-label="Listas do capítulo"
        value={tab}
        onChange={(id) => {
          restart();
          setTab(id as Tab);
        }}
        tabs={[
          { id: "divergencias", label: "A decidir", count: lists.divergencias.length },
          { id: "amostra", label: "Amostra de 5%", count: lists.amostra.length },
          { id: "reconferir", label: "Reconferir", count: lists.reconferir.length },
        ]}
      />

      <div style={row}>
        {tab === "divergencias" && (
          <Select
            aria-label="Filtro"
            style={{ maxWidth: "20rem" }}
            value={filter}
            onChange={(e) => {
              restart();
              setFilter(e.target.value);
            }}
          >
            <option value="">todas</option>
            {KINDS.map((kind) => (
              <option key={kind.id} value={`tipo:${kind.id}`}>
                tipo: {kind.label}
              </option>
            ))}
            {CAUSES.map((id) => (
              <option key={id} value={`causa:${id}`}>
                proposta: {CAUSE_LABELS[id]}
              </option>
            ))}
            <option value="sem-proposta">sem proposta</option>
          </Select>
        )}
        {tab !== "reconferir" && (
          <>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set(shown.map((c) => c.chave)))}>
              Selecionar esta página
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
              Limpar
            </Button>
            <Button size="sm" variant="primary" disabled={busy || chosen.length === 0} onClick={() => void confirm(chosen.map((c) => c.chave))}>
              Confirmar selecionadas ({chosen.length})
            </Button>
          </>
        )}
        {tab === "divergencias" && (
          <CauseForm
            keys={markable.map((c) => c.chave)}
            hasProposal={markable.some((c) => c.proposal !== null)}
            disabled={busy}
            onMark={(request) => void mark(request)}
          />
        )}
      </div>
      <div aria-live="polite" style={muted}>
        {message}
      </div>

      {shown.length === 0 && <p style={muted}>Nada nesta lista.</p>}
      {shown.map((cell) => (
        <article key={cell.chave} aria-label={`Célula ${cell.chave}`} style={card}>
          <div style={{ ...row, justifyContent: "space-between" }}>
            {tab !== "reconferir" ? (
              <Checkbox label="Selecionar" checked={selected.has(cell.chave)} onChange={() => toggle(cell.chave)} />
            ) : cell.stale ? (
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => void reconfer(cell.nodeId)}>
                Reconferir a questão
              </Button>
            ) : (
              <span style={muted}>Espera a transcrição ser refeita.</span>
            )}
            <a href={editorHref(publicationId, cell.nodeId)} target="_blank" rel="noreferrer">
              Abrir no editor
            </a>
          </div>
          <CellFacts cell={cell} errata={data.errata} />
          <div style={mono}>
            <span style={muted}>Saída: </span>
            {cell.storedOutput ?? "(sem Saída)"}
          </div>
          <PageCrop api={api} nodeId={cell.nodeId} />
        </article>
      ))}

      {pages > 1 && (
        <div style={row}>
          <Button size="sm" variant="secondary" disabled={at === 0} onClick={() => setPage(at - 1)}>
            Anteriores
          </Button>
          <span style={muted}>
            página {at + 1} de {pages}
          </span>
          <Button size="sm" variant="secondary" disabled={at >= pages - 1} onClick={() => setPage(at + 1)}>
            Próximas
          </Button>
        </div>
      )}
    </div>
  );
}
