"use client";

import { useState } from "react";

import { Badge, Callout, Checkbox, Input, injectCss } from "@/design-system";
import type { ItemDescription, SubquestionRow } from "../application/describe-assessment";

/**
 * As subquestões de um item da prova (ADR 0012): a caixa de inclusão, os pontos de cada uma e as
 * instruções do pai.
 *
 * A **presa** aparece marcada e travada, com o motivo à vista: sumir com a caixa deixaria quem
 * monta sem saber por que aquela afirmação não sai. O que a tela mostra de pontos é o que a
 * impressão usa — a conta vem do servidor, e aqui ninguém soma por conta própria.
 */

const CSS = `
.lbb-sub{display:grid;gap:6px;margin:4px 0 0 var(--space-4);padding:8px;border-left:2px solid var(--border-subtle)}
.lbb-sub-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.lbb-sub-label{font-family:var(--font-mono);font-size:var(--text-micro);min-width:2.5rem}
.lbb-sub-ex{flex:1;min-width:8rem;font-family:var(--font-mono);font-size:var(--text-micro);color:var(--text-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lbb-sub-pts{width:5.5rem}
.lbb-sub-ins{white-space:pre-wrap;font-family:var(--font-mono);font-size:var(--text-micro)}
.lbb-sub-total{display:flex;flex-wrap:wrap;gap:8px;align-items:center;font-size:var(--text-body-sm)}
`;

/** `2,5` e `2.5` valem o mesmo; vazio é "sem pontos próprios". `undefined`: texto que não é número. */
export function parsePoints(text: string): number | null | undefined {
  const trimmed = text.trim().replace(",", ".");
  if (trimmed === "") return null;
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return undefined;
  return Number(trimmed);
}

export const formatPoints = (points: number | null): string =>
  points === null ? "" : String(Math.round(points * 100) / 100).replace(".", ",");

function PointsInput({
  value,
  placeholder,
  label,
  disabled,
  onCommit,
}: {
  readonly value: number | null;
  readonly placeholder?: string;
  readonly label: string;
  readonly disabled: boolean;
  readonly onCommit: (points: number | null) => void;
}) {
  const [text, setText] = useState(formatPoints(value));

  const commit = () => {
    const parsed = parsePoints(text);
    if (parsed === undefined) {
      setText(formatPoints(value));
      return;
    }
    if (parsed !== value) onCommit(parsed);
  };

  return (
    <span className="lbb-sub-pts">
      <Input
        size="sm"
        inputMode="decimal"
        aria-label={label}
        placeholder={placeholder}
        disabled={disabled}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
        }}
      />
    </span>
  );
}

export interface SubquestionExceptionInput {
  readonly subquestionId: string;
  readonly included: boolean;
  readonly points: number | null;
}

export function SubquestionPanel({
  item,
  busy,
  onChange,
  onItemPoints,
}: {
  readonly item: ItemDescription;
  readonly busy: boolean;
  /** A lista inteira de exceções, já com a mudança aplicada. */
  readonly onChange: (exceptions: readonly SubquestionExceptionInput[]) => void;
  readonly onItemPoints: (points: number | null) => void;
}) {
  injectCss("lbb-sub-css", CSS);

  const rows = item.subquestions;
  if (rows.length === 0) return null;

  const change = (target: SubquestionRow, patch: Partial<SubquestionExceptionInput>) =>
    onChange(
      rows.map((row) => ({
        subquestionId: row.id,
        included: row.id === target.id ? (patch.included ?? row.included) : row.included,
        points: row.id === target.id && "points" in patch ? (patch.points ?? null) : row.ownPoints,
      })),
    );

  return (
    <div className="lbb-sub" data-testid="subquestoes-do-item">
      {item.instructionsLatex.trim() !== "" && (
        // Para quem monta: o PDF não leva as instruções.
        <Callout tone="info" title="Instruções da questão (não vão para o PDF)">
          <span className="lbb-sub-ins">{item.instructionsLatex}</span>
        </Callout>
      )}

      <div className="lbb-sub-total">
        <PointsInput
          // Remonta quando o valor guardado muda: o campo mostra o que o servidor tem.
          key={String(item.points)}
          label="Pontos da questão"
          value={item.points}
          placeholder="pontos"
          disabled={busy}
          onCommit={onItemPoints}
        />
        <span>pt no item</span>
        {item.totalPoints !== null && (
          <Badge tone="accent">Soma das subquestões: {formatPoints(item.totalPoints)} pt</Badge>
        )}
        {item.shuffleSubquestions && <Badge tone="neutral">pode embaralhar</Badge>}
      </div>

      {item.pointsOverridden && item.totalPoints !== null && (
        <Callout tone="warn" title={`O item passa a valer ${formatPoints(item.totalPoints)} pt`}>
          {item.points === null
            ? "O item não tinha pontos: vale a soma dos pontos próprios das subquestões."
            : `Os pontos próprios das subquestões não cabem nos ${formatPoints(item.points)} pt do item, então ele vale a soma.`}
        </Callout>
      )}

      {rows
        // Quem sai leva as filhas junto: elas não aparecem para desmarcar uma a uma.
        .filter((row) => !row.underExcluded)
        .map((row) => (
          <div
            key={row.id}
            className="lbb-sub-row"
            style={{ marginLeft: `calc(${row.depth} * var(--space-4))` }}
          >
            <Checkbox
              checked={row.included}
              // A presa fica marcada e travada: entra sempre, porque as alternativas a citam.
              disabled={busy || row.bound}
              aria-label={`Incluir ${row.label}`}
              onChange={(event) => change(row, { included: event.target.checked })}
            />
            <span className="lbb-sub-label">{row.label}</span>
            <span className="lbb-sub-ex">{row.excerpt || "(sem texto)"}</span>
            {row.bound && (
              <Badge tone="warn" title="As alternativas da questão citam esta subquestão">
                presa: entra sempre
              </Badge>
            )}
            <PointsInput
              key={`${row.id}-${String(row.ownPoints)}-${String(row.points)}`}
              label={`Pontos de ${row.label}`}
              value={row.ownPoints}
              placeholder={row.points === null ? "pontos" : formatPoints(row.points)}
              disabled={busy || !row.included}
              onCommit={(points) => change(row, { points })}
            />
          </div>
        ))}
    </div>
  );
}
