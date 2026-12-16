"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Banner, Button, Select } from "@/design-system";

/**
 * Em quais bibliotecas o livro aparece (ADR 0024): a de origem, as com que é compartilhado, e os
 * gestos — compartilhar com mais uma, deixar de compartilhar, trocar a origem.
 *
 * O par (livro e resolucionário, ADR 0013) anda junto: com par, a caixa "levar junto" vem marcada
 * ao compartilhar e ao deixar de compartilhar; a troca de origem o leva sempre, porque o vínculo só
 * vale com a mesma origem.
 */

interface LibraryRef {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
}

export interface LibrariesBlockData {
  readonly origin: LibraryRef;
  readonly sharedWith: readonly LibraryRef[];
  /** As bibliotecas com que ainda dá para compartilhar. */
  readonly candidates: readonly LibraryRef[];
  /** O título do par, quando há: o resolucionário vinculado, ou o livro que este resolve. */
  readonly pairTitle: string | null;
}

const STYLE = { marginTop: "var(--space-4)", display: "grid", gap: "var(--space-2)" } as const;
const ROW = { display: "flex", alignItems: "center", gap: "var(--space-2)", flexWrap: "wrap" } as const;

export function LibrariesBlock({
  bookId,
  data,
}: {
  readonly bookId: string;
  readonly data: LibrariesBlockData;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [escolhida, setEscolhida] = useState("");
  const [comPar, setComPar] = useState(true);

  const chamar = async (path: "shares" | "origin", method: "POST" | "DELETE" | "PUT", workspaceId: string) => {
    setBusy(true);
    setErro(null);
    try {
      const response = await fetch(`/api/publications/${bookId}/${path}`, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceId, withPair: comPar }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { message?: string };
        setErro(payload.message ?? "Não deu para salvar.");
        return;
      }
      setEscolhida("");
      router.refresh();
    } catch {
      setErro("Não deu para falar com o servidor.");
    } finally {
      setBusy(false);
    }
  };

  const { origin, sharedWith, candidates, pairTitle } = data;

  return (
    <section style={STYLE} aria-label="Bibliotecas do livro" data-testid="libraries-block">
      <div style={ROW}>
        <span>
          Origem: <Link href={`/bibliotecas/${origin.slug}`}>{origin.name}</Link>
        </span>
      </div>

      {sharedWith.length > 0 && (
        <div style={{ display: "grid", gap: "var(--space-1)" }}>
          <span>Compartilhado com:</span>
          {sharedWith.map((library) => (
            <div key={library.id} style={ROW}>
              <span>
                ↗ <Link href={`/bibliotecas/${library.slug}`}>{library.name}</Link>
              </span>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                title={`${library.name} passa a guardar o livro${pairTitle ? " e o par" : ""}; ${origin.name} continua vendo-o, como compartilhado.`}
                onClick={() => void chamar("origin", "PUT", library.id)}
              >
                Tornar origem
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => void chamar("shares", "DELETE", library.id)}
              >
                Deixar de compartilhar
              </Button>
            </div>
          ))}
        </div>
      )}

      {candidates.length > 0 && (
        <div style={ROW}>
          <span>Compartilhar com:</span>
          <div style={{ minWidth: "14rem", flex: 1 }}>
            <Select
              size="sm"
              aria-label="Biblioteca com que compartilhar"
              value={escolhida}
              onChange={(event) => setEscolhida(event.target.value)}
            >
              <option value="">Escolha uma biblioteca…</option>
              {candidates.map((library) => (
                <option key={library.id} value={library.id}>
                  {library.name}
                </option>
              ))}
            </Select>
          </div>
          <Button
            size="sm"
            variant="secondary"
            loading={busy}
            disabled={escolhida === ""}
            onClick={() => void chamar("shares", "POST", escolhida)}
          >
            Compartilhar
          </Button>
        </div>
      )}

      {/*
        O `.lbb` de um livro só (ADR 0024): as questões, as figuras e o histórico dele, para entrar
        em outra biblioteca ou outro acervo. O par vai junto se a caixa abaixo estiver marcada.
      */}
      <div style={ROW}>
        <Button
          size="sm"
          variant="secondary"
          icon="download-cloud"
          // Download de arquivo, não navegação: a rota devolve `Content-Disposition`.
          href={`/api/workspaces/export?publicationId=${bookId}${pairTitle && !comPar ? "&withPair=0" : ""}`}
        >
          Exportar livro (.lbb)
        </Button>
      </div>

      {pairTitle && (
        <label style={ROW}>
          <input type="checkbox" checked={comPar} onChange={(event) => setComPar(event.target.checked)} />
          <span>Levar junto “{pairTitle}”, o par deste livro — ao compartilhar e ao exportar</span>
        </label>
      )}

      {erro && (
        <Banner tone="danger" title="Não deu certo">
          {erro}
        </Banner>
      )}
    </section>
  );
}
