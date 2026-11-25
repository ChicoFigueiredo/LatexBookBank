"use client";

import { useEffect, useState } from "react";

import { Banner, Button, Modal } from "@/design-system";

import { undoSplitApi } from "./undo-split-client";

/**
 * "Desfazer divisão", na aba Metadados da questão-pai dividida automaticamente (`subquestoes-auto`).
 *
 * Consulta a rota ao abrir: se uma filha foi editada por pessoa, o botão fica desligado e diz por
 * quê, em vez de deixar clicar para ouvir a recusa. A confirmação é um diálogo do app — o gesto
 * move as subquestões para a lixeira e devolve o texto de antes ao pai.
 */
export interface UndoSplitControlProps {
  readonly publicationId: string;
  readonly questionId: string;
  readonly disabled?: boolean;
  /** Depois de desfeito. O editor semeia o texto no mount, então quem usa recarrega a tela. */
  readonly onDone: () => void;
}

export function UndoSplitControl({ publicationId, questionId, disabled = false, onDone }: UndoSplitControlProps) {
  const [reason, setReason] = useState<string | null | undefined>(undefined); // undefined: consultando
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    undoSplitApi
      .check(publicationId, questionId)
      .then((check) => live && setReason(check.canUndo ? null : check.reason))
      .catch(() => live && setReason("Não foi possível verificar a divisão agora."));
    return () => {
      live = false;
    };
  }, [publicationId, questionId]);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      const outcome = await undoSplitApi.undo(publicationId, questionId);
      if (outcome.ok) {
        setOpen(false);
        onDone();
        return;
      }
      setError(outcome.message);
    } catch {
      setError("Não foi possível falar com o servidor.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: "grid", gap: "var(--space-2)" }}>
      <Banner tone="info" title="Dividida automaticamente">
        Esta questão foi dividida em subquestões pelo sistema.
      </Banner>
      {typeof reason === "string" && (
        <Banner tone="warn" title="Não dá para desfazer a divisão">
          {reason}
        </Banner>
      )}
      <div>
        <Button
          variant="secondary"
          size="sm"
          disabled={disabled || reason !== null}
          onClick={() => {
            setError(null);
            setOpen(true);
          }}
        >
          Desfazer divisão
        </Button>
      </div>

      <Modal
        open={open}
        onClose={() => !busy && setOpen(false)}
        closeOnScrim={false}
        eyebrow="Subquestões"
        title="Desfazer a divisão?"
        footer={
          <>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => setOpen(false)}>
              Cancelar
            </Button>
            <Button variant="danger" size="sm" disabled={busy} onClick={() => void confirm()}>
              {busy ? "Desfazendo…" : "Desfazer divisão"}
            </Button>
          </>
        }
      >
        <p style={{ margin: 0 }}>
          A questão volta ao texto de antes da divisão e as subquestões vão para a lixeira do livro, de onde
          podem ser restauradas. O estado atual fica no Histórico.
        </p>
        {error !== null && (
          <div style={{ marginTop: "var(--space-3)" }}>
            <Banner tone="danger" title="Não foi desfeito">
              {error}
            </Banner>
          </div>
        )}
      </Modal>
    </div>
  );
}
