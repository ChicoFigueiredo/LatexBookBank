"use client";

import { useState } from "react";

import { Button, Input, Select } from "@/design-system";

import { CAUSES, type Cause } from "../domain/cause";
import { CAUSE_LABELS } from "../domain/panel";
import type { MarkRequest } from "./panel-client";

/**
 * Marcar a causa: a proposta de cada célula, ou outra escolhida pela pessoa. A errata precisa dizer
 * o que o certo seria quando não há proposta dela.
 */
export function CauseForm({
  keys,
  hasProposal,
  disabled,
  onMark,
}: {
  readonly keys: readonly string[];
  readonly hasProposal: boolean;
  readonly disabled: boolean;
  readonly onMark: (request: MarkRequest) => void;
}) {
  const [cause, setCause] = useState<Cause | "">("");
  const [note, setNote] = useState("");
  const [correct, setCorrect] = useState("");
  const proposal = cause === "" && hasProposal;

  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-2)", alignItems: "center" }}>
      <Select
        aria-label="Causa da divergência"
        value={cause}
        onChange={(e) => setCause(e.target.value as Cause | "")}
      >
        <option value="">{hasProposal ? "a causa proposta" : "escolha a causa"}</option>
        {CAUSES.map((id) => (
          <option key={id} value={id}>
            {CAUSE_LABELS[id]}
          </option>
        ))}
      </Select>
      {cause !== "" && (
        <Input
          aria-label="Nota da causa"
          placeholder="nota (opcional)"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      )}
      {cause === "ERRATA" && (
        <Input
          aria-label="O que o certo seria"
          placeholder="o que o certo seria"
          value={correct}
          onChange={(e) => setCorrect(e.target.value)}
        />
      )}
      <Button
        size="sm"
        variant="secondary"
        disabled={disabled || keys.length === 0 || (cause === "" && !proposal)}
        onClick={() =>
          onMark({
            keys,
            ...(cause ? { cause } : {}),
            ...(cause && note.trim() ? { note: note.trim() } : {}),
            ...(cause === "ERRATA" && correct.trim() ? { correctAnswer: correct.trim() } : {}),
          })
        }
      >
        {proposal ? "Aceitar causa proposta" : "Marcar causa"}
      </Button>
    </div>
  );
}
