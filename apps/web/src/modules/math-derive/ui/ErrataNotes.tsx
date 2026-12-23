"use client";

import { useEffect, useState } from "react";

import type { PanelErrata } from "../domain/panel";

/** A Nota de errata ao lado da resposta da questão: o livro continua dizendo o que diz. */
export function ErrataNotes({
  publicationId,
  nodeId,
}: {
  readonly publicationId: string;
  readonly nodeId: string;
}) {
  const [errata, setErrata] = useState<readonly PanelErrata[]>([]);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/publications/${publicationId}/math-derive?errata=1&node=${encodeURIComponent(nodeId)}`)
      .then((response) => (response.ok ? (response.json() as Promise<{ errata?: PanelErrata[] }>) : null))
      .then((body) => {
        if (!cancelled) setErrata(body?.errata ?? []);
      })
      // Sem a nota a questão continua editável; o Painel mostra o erro do Math Derive.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [publicationId, nodeId]);

  return <ErrataList errata={errata} />;
}

export function ErrataList({ errata }: { readonly errata: readonly PanelErrata[] }) {
  return errata.map((note) => (
    <div
      key={note.chave}
      role="note"
      style={{
        borderLeft: "3px solid var(--border-strong)",
        padding: "var(--space-1) var(--space-3)",
        fontSize: "var(--text-body-sm)",
      }}
    >
      <strong>Nota de errata.</strong> O livro diz {note.bookAnswer || "(nada)"}; o certo seria{" "}
      {note.correctAnswer}.{note.note && <div style={{ color: "var(--text-secondary)" }}>{note.note}</div>}
    </div>
  ));
}
