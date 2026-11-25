"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Banner, Button, Select } from "@/design-system";

/**
 * O livro de resoluções na página do livro (ADR 0013): "Este livro resolve: …" e, no livro
 * resolvido, "Livros de resoluções: …".
 *
 * A sugestão aparece para a pessoa confirmar e nunca grava sozinha — o botão é que grava.
 */

interface BookRef {
  readonly id: string;
  readonly title: string;
}

export interface ResolutionBlockData {
  readonly resolves: BookRef | null;
  readonly suggestions: readonly BookRef[];
  readonly resolutionBooks: readonly BookRef[];
  /** Os livros que dá para escolher à mão (os que não formariam ciclo). */
  readonly candidates: readonly BookRef[];
}

const STYLE = { marginTop: "var(--space-4)", display: "grid", gap: "var(--space-2)" } as const;
const ROW = { display: "flex", alignItems: "center", gap: "var(--space-2)", flexWrap: "wrap" } as const;

export function ResolutionBlock({
  bookId,
  data,
}: {
  readonly bookId: string;
  readonly data: ResolutionBlockData;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [trocando, setTrocando] = useState(false);
  const [escolhido, setEscolhido] = useState("");

  const chamar = async (method: "PUT" | "DELETE", resolvedId?: string) => {
    setBusy(true);
    setErro(null);
    try {
      const response = await fetch(`/api/publications/${bookId}/resolves`, {
        method,
        headers: { "content-type": "application/json" },
        ...(resolvedId ? { body: JSON.stringify({ resolvedId }) } : {}),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { message?: string };
        setErro(payload.message ?? "Não deu para salvar a ligação.");
        return;
      }
      setTrocando(false);
      setEscolhido("");
      router.refresh();
    } catch {
      setErro("Não deu para falar com o servidor.");
    } finally {
      setBusy(false);
    }
  };

  const { resolves, suggestions, resolutionBooks, candidates } = data;
  const sugestao = suggestions[0] ?? null;
  const outros = candidates.filter((c) => c.id !== resolves?.id);

  return (
    <section style={STYLE} aria-label="Livro de resoluções" data-testid="resolution-block">
      {resolves && !trocando && (
        <div style={ROW}>
          <span>
            Este livro resolve: <Link href={`/publications/${resolves.id}`}>{resolves.title}</Link>
          </span>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setTrocando(true)}>
            Trocar
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void chamar("DELETE")}>
            Desfazer
          </Button>
        </div>
      )}

      {!resolves && sugestao && !trocando && (
        <div style={ROW}>
          <span>
            Este livro resolve: <Link href={`/publications/${sugestao.id}`}>{sugestao.title}</Link>{" "}
            <em>(sugestão)</em>
          </span>
          <Button size="sm" variant="primary" loading={busy} onClick={() => void chamar("PUT", sugestao.id)}>
            Confirmar
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setTrocando(true)}>
            Trocar
          </Button>
        </div>
      )}

      {!resolves && !sugestao && !trocando && outros.length > 0 && (
        <div style={ROW}>
          <span>Este livro não está ligado a nenhum livro que resolva.</span>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => setTrocando(true)}>
            Escolher o livro
          </Button>
        </div>
      )}

      {trocando && (
        <div style={ROW}>
          <span>Este livro resolve:</span>
          <div style={{ minWidth: "18rem", flex: 1 }}>
            <Select
              size="sm"
              aria-label="Livro que este resolve"
              value={escolhido}
              onChange={(event) => setEscolhido(event.target.value)}
            >
              <option value="">Escolha um livro…</option>
              {outros.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </Select>
          </div>
          <Button
            size="sm"
            variant="primary"
            loading={busy}
            disabled={escolhido === ""}
            onClick={() => void chamar("PUT", escolhido)}
          >
            Confirmar
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setTrocando(false)}>
            Cancelar
          </Button>
        </div>
      )}

      {resolutionBooks.length > 0 && (
        <div style={ROW}>
          <span>Livros de resoluções:</span>
          {resolutionBooks.map((b, index) => (
            <span key={b.id}>
              <Link href={`/publications/${b.id}`}>{b.title}</Link>
              {index < resolutionBooks.length - 1 ? "," : ""}
            </span>
          ))}
        </div>
      )}

      {erro && (
        <Banner tone="danger" title="Não deu" onDismiss={() => setErro(null)}>
          {erro}
        </Banner>
      )}
    </section>
  );
}
