"use client";

import { useState } from "react";

import { Badge, Button, injectCss } from "@/design-system";
import type { VariantDescription } from "../application/describe-assessment";

/**
 * A ordem impressa das subquestões de uma variante já gravada, só leitura: por questão, o rótulo
 * que saiu na prova e o que o livro dá a ela (`a) ← c) do livro`).
 *
 * Vem do mapa gravado e não de um novo sorteio: é o que a prova impressa mostrou, mesmo que a
 * questão tenha mudado depois.
 */

const CSS = `
.lbb-vo{display:grid;gap:6px}
.lbb-vo-tabs{display:flex;flex-wrap:wrap;gap:6px}
.lbb-vo-q{display:grid;gap:2px;padding:6px 8px;border-left:2px solid var(--border-subtle)}
.lbb-vo-row{display:flex;flex-wrap:wrap;gap:8px;align-items:baseline;font-size:var(--text-body-sm)}
.lbb-vo-label{font-family:var(--font-mono);min-width:2.5rem}
.lbb-vo-ex{flex:1;min-width:8rem;font-family:var(--font-mono);font-size:var(--text-micro);color:var(--text-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
`;

export function VariantOrderPanel({ variants }: { readonly variants: readonly VariantDescription[] }) {
  injectCss("lbb-vo-css", CSS);
  const [open, setOpen] = useState<string | null>(null);

  if (variants.length === 0) return null;
  const current = variants.find((variant) => variant.label === open);

  return (
    <section className="lbb-vo" data-testid="variantes-gravadas">
      <h3>Variantes gravadas ({variants.length})</h3>
      <div className="lbb-vo-tabs">
        {variants.map((variant) => (
          <Button
            key={variant.label}
            size="sm"
            variant={variant.label === open ? "primary" : "ghost"}
            aria-pressed={variant.label === open}
            onClick={() => setOpen(variant.label === open ? null : variant.label)}
          >
            {variant.label} · seed {variant.seed}
          </Button>
        ))}
      </div>

      {current !== undefined &&
        (current.questions.length === 0 ? (
          <span className="lbb-vo-ex">Esta variante não tem subquestões.</span>
        ) : (
          current.questions.map((question) => (
            <div key={question.questionId} className="lbb-vo-q">
              <strong>Questão {question.position}</strong>
              {question.subquestions.map((row) => (
                <div
                  key={row.subquestionId}
                  className="lbb-vo-row"
                  style={{ marginLeft: `calc(${row.depth} * var(--space-4))` }}
                >
                  <span className="lbb-vo-label">
                    {row.displayedLabel}
                    {row.bookLabel !== null && ` ← ${row.bookLabel} do livro`}
                  </span>
                  <span className="lbb-vo-ex">{row.excerpt || "(sem texto)"}</span>
                  {row.moved && <Badge tone="info">mudou de lugar</Badge>}
                </div>
              ))}
            </div>
          ))
        ))}
    </section>
  );
}
