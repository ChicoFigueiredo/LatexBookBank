"use client";

import { useEffect, useState } from "react";

import { Banner, Button, Checkbox } from "@/design-system";

import type { PanelCell } from "../domain/panel";
import { CauseForm } from "./CauseForm";
import { CellFacts, CellOutput, muted, WhoField } from "./CellFacts";
import { useMathDerive } from "./MathDeriveScope";
import { useOutputs } from "./use-outputs";

const card = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--space-2)",
  padding: "var(--space-3)",
  border: "1px solid var(--border-default)",
  borderRadius: "var(--radius-md)",
} as const;

const calc = (cell: PanelCell) => cell.role === "calculo";

/** O Painel do Math Derive: as células da questão, a Saída de cada uma, confirmar e marcar a causa. */
export function MathDerivePanel() {
  const { data, loadError, engine, by, setBy, busy, message, load, confirm, mark, open } =
    useMathDerive();
  const { reconfer } = useMathDerive();
  const outputs = useOutputs(engine, data);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  useEffect(load, [load]);

  if (loadError !== null) {
    return (
      <Banner
        tone="danger"
        title="O Painel do Math Derive não carregou"
        actions={
          <Button size="sm" onClick={load}>
            Tentar de novo
          </Button>
        }
      >
        {loadError}
      </Banner>
    );
  }
  if (data === null) return <p style={{ padding: "var(--space-4)" }}>lendo as células…</p>;

  const cells = data.cells;
  if (cells.length === 0) {
    return (
      <p style={{ ...muted, padding: "var(--space-4)" }}>
        Esta questão não tem células: ela ainda não passou pela Conferência do Math Derive, ou não
        tem conta.
      </p>
    );
  }
  const chosen = cells.filter((cell) => selected.has(cell.chave));
  const markable = chosen.filter((cell) => cell.cause === null);
  const toggle = (chave: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(chave)) next.add(chave);
      return next;
    });

  return (
    <section
      aria-label="Painel do Math Derive"
      style={{
        height: "100%",
        overflowY: "auto",
        padding: "var(--space-3)",
        display: "flex",
        flexDirection: "column",
        gap: "var(--space-3)",
      }}
    >
      <WhoField by={by} setBy={setBy} />
      {cells.some((cell) => cell.stale) && (
        <Banner
          tone="warn"
          title="A questão mudou depois da Conferência"
          actions={
            <Button size="sm" disabled={busy} onClick={() => void reconfer()}>
              Reconferir a questão
            </Button>
          }
        >
          Roda as células de novo, sem IA. A que já não estiver no texto vai para a fila de refazer.
        </Banner>
      )}
      <div
        style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-2)", alignItems: "center" }}
      >
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setSelected(new Set(cells.filter(calc).map((c) => c.chave)))}
        >
          Selecionar todas
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
          Limpar
        </Button>
        <Button
          size="sm"
          variant="primary"
          disabled={busy || chosen.length === 0}
          onClick={() => void confirm(chosen.map((c) => c.chave))}
        >
          Confirmar selecionadas ({chosen.length})
        </Button>
        <CauseForm
          keys={markable.map((c) => c.chave)}
          hasProposal={markable.some((c) => c.proposal !== null)}
          disabled={busy}
          onMark={(request) => void mark(request)}
        />
      </div>
      <div aria-live="polite" style={muted}>
        {message}
      </div>

      {cells.map((cell) => (
        <article key={cell.chave} aria-label={`Célula ${cell.chave}`} style={card}>
          {calc(cell) && (
            <Checkbox
              label="Selecionar"
              checked={selected.has(cell.chave)}
              onChange={() => toggle(cell.chave)}
            />
          )}
          <CellFacts cell={cell} errata={data.errata} />
          {calc(cell) ? (
            <>
              <CellOutput cell={cell} live={outputs.get(cell.chave)} />
              <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-2)" }}>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy || cell.level === "CONFIRMADA"}
                  onClick={() => void confirm([cell.chave])}
                >
                  Confirmar célula
                </Button>
                <Button size="sm" variant="ghost" onClick={() => open({ chave: cell.chave })}>
                  Abrir
                </Button>
                {cell.cause === null && (
                  <CauseForm
                    keys={[cell.chave]}
                    hasProposal={cell.proposal !== null}
                    disabled={busy}
                    onMark={(request) => void mark(request)}
                  />
                )}
              </div>
            </>
          ) : (
            <div style={muted}>figura ({cell.role}): confira no notebook</div>
          )}
        </article>
      ))}
    </section>
  );
}
