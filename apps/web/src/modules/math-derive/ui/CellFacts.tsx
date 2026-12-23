"use client";

import { Badge, Input } from "@/design-system";
import { buildPreviewModel } from "@modules/preview/domain/build-preview-model";
import { PreviewBlocks } from "@modules/preview/ui/PreviewBlocks";

import {
  CAUSE_LABELS,
  expectedText,
  levelLabel,
  VERDICT_LABELS,
  type PanelCell,
  type PanelErrata,
} from "../domain/panel";
import type { EngineResult, Verdict } from "../domain/engine";

export const muted = { color: "var(--text-secondary)", fontSize: "var(--text-body-sm)" } as const;
export const mono = {
  fontFamily: "var(--font-mono)",
  fontSize: "var(--text-body-sm)",
  whiteSpace: "pre-wrap",
  wordBreak: "break-word",
} as const;

const TONE: Readonly<Record<Verdict, "ok" | "danger" | "warn" | "info">> = {
  ok: "ok",
  falhou: "danger",
  gabarito_suspeito: "warn",
  sem_gabarito: "info",
  figura: "info",
};

export const VerdictBadge = ({ verdict }: { readonly verdict: Verdict | null }) =>
  verdict === null ? null : <Badge tone={TONE[verdict]}>{VERDICT_LABELS[verdict]}</Badge>;

/** A Saída rodada agora, no navegador, e a guardada quando ela diz outra coisa. */
export function CellOutput({
  cell,
  live,
}: {
  readonly cell: PanelCell;
  readonly live: EngineResult | string | undefined;
}) {
  const output = typeof live === "object" ? live.saida_unicode : null;
  return (
    <div style={mono}>
      <span style={muted}>Saída: </span>
      {live === undefined
        ? "rodando…"
        : typeof live === "string"
          ? live
          : (output ?? "(sem Saída)")}
      {typeof live === "object" && cell.storedOutput !== null && output !== cell.storedOutput && (
        <div style={muted}>na Conferência: {cell.storedOutput}</div>
      )}
    </div>
  );
}

/** A resposta como o livro a imprime; a longa (a resolução inteira) vem recolhida. */
function BookAnswer({ latex }: { readonly latex: string }) {
  if (!latex) return <div style={muted}>Resposta do livro: a questão não tem.</div>;
  const model = buildPreviewModel({
    statementLatex: latex,
    solutionLatex: "",
    complementLatex: "",
    options: [],
  });
  return (
    <details open={latex.length <= 200}>
      <summary style={muted}>Resposta do livro</summary>
      <PreviewBlocks blocks={model.statement} />
    </details>
  );
}

/** O que se sabe da célula além da Saída: resposta do livro, nível, causas e Nota de errata. */
export function CellFacts({
  cell,
  errata,
}: {
  readonly cell: PanelCell;
  readonly errata: readonly PanelErrata[];
}) {
  return (
    <>
      <div
        style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-2)", alignItems: "center" }}
      >
        <strong style={mono}>{cell.chave}</strong>
        <VerdictBadge verdict={cell.storedVerdict} />
        {cell.level !== null && (
          <Badge tone={cell.level === "RECUSADA" ? "warn" : "ok"}>{levelLabel(cell.level)}</Badge>
        )}
        {cell.cause !== null && <Badge tone="warn">causa: {CAUSE_LABELS[cell.cause]}</Badge>}
        {cell.stale && <Badge tone="warn">a questão mudou depois da Conferência</Badge>}
      </div>
      {cell.bookLatex !== "" && (
        <PreviewBlocks blocks={[{ kind: "displayMath", latex: cell.bookLatex }]} />
      )}
      {cell.role === "calculo" && (
        <div style={mono}>
          <span style={muted}>Fonte: </span>
          {cell.unicode}
        </div>
      )}
      {cell.expected !== null && (
        <div style={mono}>
          <span style={muted}>Esperado: </span>
          {expectedText(cell.expected)}
        </div>
      )}
      <BookAnswer latex={cell.bookAnswer} />
      {cell.suspicion !== null && <div style={muted}>Suspeita: {cell.suspicion}</div>}
      {cell.cause !== null && cell.causeNote !== null && (
        <div style={muted}>Nota da causa: {cell.causeNote}</div>
      )}
      {cell.cause === null && cell.proposal !== null && (
        <div style={muted}>
          Proposta do ajudante: <strong>{CAUSE_LABELS[cell.proposal.cause]}</strong>.{" "}
          {cell.proposal.reason}
          {cell.proposal.fix.textoCorrigido !== undefined && (
            <details>
              <summary>Texto corrigido proposto ({cell.proposal.fix.campo ?? "enunciado"})</summary>
              <div style={mono}>{cell.proposal.fix.textoCorrigido}</div>
            </details>
          )}
          {cell.proposal.fix.respostaCerta !== undefined && (
            <div>O certo seria: {cell.proposal.fix.respostaCerta}</div>
          )}
        </div>
      )}
      {cell.cause === null && cell.proposal === null && cell.suggestedCause !== null && (
        <div style={muted}>O app sugere: {CAUSE_LABELS[cell.suggestedCause]}</div>
      )}
      {errata
        .filter((note) => note.chave === cell.chave)
        .map((note) => (
          <div
            key={note.chave}
            role="note"
            style={{ borderLeft: "3px solid var(--border-strong)", paddingLeft: "var(--space-3)" }}
          >
            <strong>Nota de errata.</strong> O livro diz {note.bookAnswer || "(nada)"}; o certo
            seria {note.correctAnswer}.{note.note && <div style={muted}>{note.note}</div>}
          </div>
        ))}
    </>
  );
}

export const WhoField = ({
  by,
  setBy,
}: {
  readonly by: string;
  readonly setBy: (by: string) => void;
}) => (
  <Input
    aria-label="Quem confirma e marca"
    placeholder="quem confirma (nome ou e-mail)"
    value={by}
    onChange={(e) => setBy(e.target.value)}
  />
);
