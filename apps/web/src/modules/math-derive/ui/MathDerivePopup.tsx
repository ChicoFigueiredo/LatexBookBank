"use client";

import { useState } from "react";

import { Button, Field, Input, Modal, Select } from "@/design-system";
import { PreviewBlocks } from "@modules/preview/ui/PreviewBlocks";

import type { EngineResult } from "../domain/engine";
import {
  applyOperation,
  cellsForFormula,
  editedSource,
  enginePlan,
  OPERATIONS,
  type Operation,
  type PanelCell,
  type PanelData,
} from "../domain/panel";
import { CauseForm } from "./CauseForm";
import { CellFacts, CellOutput, mono, muted, VerdictBadge, WhoField } from "./CellFacts";
import { useMathDerive } from "./MathDeriveScope";
import { useOutputs } from "./use-outputs";

/** A fórmula clicada, uma célula do painel, ou a lista das fórmulas da questão. */
export type PopupTarget =
  | { readonly formula: string }
  | { readonly chave: string }
  | { readonly formulas: readonly string[] };

export function MathDerivePopup({
  target,
  onClose,
}: {
  readonly target: PopupTarget;
  readonly onClose: () => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const { data, loadError } = useMathDerive();
  const listed = "formulas" in target;
  const formula = listed ? picked : "formula" in target ? target.formula : null;

  return (
    <Modal
      open
      onClose={onClose}
      eyebrow="Math Derive"
      title="Pop-up do Math Derive"
      width={720}
      closeOnScrim={false}
    >
      {listed && picked === null ? (
        <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {target.formulas.map((latex) => (
            <li
              key={latex}
              style={{ display: "flex", gap: "var(--space-3)", alignItems: "center" }}
            >
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Abrir ${latex}`}
                onClick={() => setPicked(latex)}
              >
                Abrir
              </Button>
              <code style={mono}>{latex}</code>
            </li>
          ))}
        </ul>
      ) : (
        <>
          {listed && (
            <Button size="sm" variant="ghost" onClick={() => setPicked(null)}>
              ← fórmulas
            </Button>
          )}
          {loadError !== null && <p role="alert">{loadError}</p>}
          {data === null ? (
            loadError === null && <p>lendo as células…</p>
          ) : (
            <FormulaCell
              key={formula ?? ("chave" in target ? target.chave : "")}
              data={data}
              formula={formula}
              chave={"chave" in target ? target.chave : null}
            />
          )}
        </>
      )}
    </Modal>
  );
}

function FormulaCell({
  data,
  formula,
  chave,
}: {
  readonly data: PanelData;
  readonly formula: string | null;
  readonly chave: string | null;
}) {
  const matches =
    formula === null
      ? data.cells.filter((c) => c.chave === chave)
      : cellsForFormula(formula, data.cells);
  // As outras células da questão ficam à mão: o casamento pelo texto da fórmula não é certeza.
  const others = data.cells.filter((c) => c.role === "calculo" && !matches.includes(c));
  const [choice, setChoice] = useState(matches[0]?.chave ?? "");
  const cell = data.cells.find((c) => c.chave === choice) ?? null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
      {formula !== null && (
        <>
          <PreviewBlocks blocks={[{ kind: "displayMath", latex: formula }]} />
          <Field label="Célula desta fórmula">
            <Select value={choice} onChange={(e) => setChoice(e.target.value)}>
              <option value="">nenhuma (só rodar a fórmula)</option>
              {[...matches, ...others].map((c) => (
                <option key={c.chave} value={c.chave}>
                  {c.chave} · {c.unicode}
                </option>
              ))}
            </Select>
          </Field>
        </>
      )}
      <Editor key={choice} data={data} cell={cell} formula={formula ?? ""} />
    </div>
  );
}

interface Run {
  readonly result: EngineResult | null;
  readonly text: string;
  /** A fonte que deu este resultado: editar depois invalida. */
  readonly unicode: string;
  readonly latex: string;
}

function Editor({
  data,
  cell,
  formula,
}: {
  readonly data: PanelData;
  readonly cell: PanelCell | null;
  readonly formula: string;
}) {
  const { engine, by, setBy, busy, message, confirm, mark, save } = useMathDerive();
  const [unicode, setUnicode] = useState(cell?.unicode ?? formula);
  const [latex, setLatex] = useState(cell?.latex ?? formula);
  const [run, setRun] = useState<Run | null>(null);
  const [running, setRunning] = useState(false);
  const stored = useOutputs(engine, data);
  const edited = cell !== null && (unicode !== cell.unicode || latex !== cell.latex);
  const fresh = run !== null && run.unicode === unicode && run.latex === latex;
  const session = data.area ? { area: data.area } : {};

  async function execute(operation: Operation | null, compare: boolean) {
    setRunning(true);
    const done = (result: EngineResult | null, text: string) =>
      setRun({ result, text, unicode, latex });
    try {
      const source = editedSource({ unicode, latex: cell ? latex : unicode }, data.convention);
      if (source.ambiguous.length > 0) {
        done(null, `Número que a convenção do livro não explica: ${source.ambiguous.join(", ")}`);
      } else if (compare && cell) {
        const plan = enginePlan(data, cell.itemKey, { chave: cell.chave, unicode, latex });
        const result =
          (await engine.confer(data.title, data.profile, plan.cells, session)).get(cell.chave) ??
          null;
        done(result, result?.saida_unicode ?? "o motor não respondeu");
      } else {
        // As definições das células anteriores do item valem para esta.
        const before = cell
          ? enginePlan(data, cell.itemKey).cells.slice(
              0,
              enginePlan(data, cell.itemKey).cells.findIndex((c) => c.chave === cell.chave),
            )
          : [];
        const outcome = await engine.run(
          data.title,
          data.profile,
          [
            ...before.map((c) => ({ tipo: "calculo" as const, chave: c.chave, fonte: c.fonte })),
            {
              tipo: "calculo" as const,
              chave: "popup",
              fonte: applyOperation(operation, source.unicode),
            },
          ],
          session,
        );
        const line = outcome.linhas.find((l) => l.chave === "popup");
        done(null, line?.natural ?? line?.erro ?? "(sem Saída)");
      }
    } catch (error) {
      done(null, error instanceof Error ? error.message : String(error));
    }
    setRunning(false);
  }

  return (
    <>
      {cell !== null && <CellFacts cell={cell} errata={data.errata} />}
      {cell !== null && <CellOutput cell={cell} live={stored.get(cell.chave)} />}
      <Field label={cell === null ? "Fórmula" : "Fonte (Unicode)"}>
        <Input value={unicode} onChange={(e) => setUnicode(e.target.value)} />
      </Field>
      {cell !== null && (
        <Field label="Fonte (LaTeX)">
          <Input value={latex} onChange={(e) => setLatex(e.target.value)} />
        </Field>
      )}
      <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-2)" }}>
        <Button
          size="sm"
          variant="primary"
          disabled={running}
          onClick={() => void execute(null, false)}
        >
          Rodar
        </Button>
        {OPERATIONS.map((operation) => (
          <Button
            key={operation.id}
            size="sm"
            disabled={running}
            onClick={() => void execute(operation.id, false)}
          >
            {operation.label}
          </Button>
        ))}
        {cell !== null && (
          <Button size="sm" disabled={running} onClick={() => void execute(null, true)}>
            Comparar com a resposta
          </Button>
        )}
      </div>
      {run !== null && (
        <div role="status" style={mono}>
          {run.result !== null && <VerdictBadge verdict={run.result.veredito} />} {run.text}
        </div>
      )}
      {cell === null ? (
        <p style={muted}>
          Sem célula para esta fórmula: dá para rodar, mas não há onde guardar nem marcar causa.
        </p>
      ) : (
        <>
          <WhoField by={by} setBy={setBy} />
          <Button
            size="sm"
            variant="primary"
            disabled={
              busy ||
              (edited && !(fresh && run.result !== null)) ||
              (!edited && cell.level === "CONFIRMADA")
            }
            onClick={() =>
              void (edited && run?.result
                ? save({ chave: cell.chave, unicode, latex, result: run.result })
                : confirm([cell.chave]))
            }
          >
            Guardar como Célula Confirmada
          </Button>
          {edited && !(fresh && run?.result) && (
            <div style={muted}>Fonte editada: use “Comparar com a resposta” antes de guardar.</div>
          )}
          {cell.cause === null && (
            <CauseForm
              keys={[cell.chave]}
              hasProposal={cell.proposal !== null}
              disabled={busy}
              onMark={(request) => void mark(request)}
            />
          )}
          <div aria-live="polite" style={muted}>
            {message}
          </div>
        </>
      )}
    </>
  );
}
