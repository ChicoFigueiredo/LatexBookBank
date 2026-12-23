"use client";

import { useMemo } from "react";

import { browserMathEngine } from "@modules/math-derive/infrastructure/browser-engine";
import { ChapterReview } from "@modules/math-derive/ui/ChapterReview";
import { chapterApi } from "@modules/math-derive/ui/panel-client";

import { useAcervoStyles } from "../../../acervo-styles";
import { AppShell } from "../../../app-shell";

export function ReviewScreen({
  publicationId,
  title,
  chapter,
}: {
  readonly publicationId: string;
  readonly title: string;
  readonly chapter: number | null;
}) {
  useAcervoStyles();
  const api = useMemo(() => chapterApi(publicationId), [publicationId]);

  return (
    <AppShell
      activeModule="publicacoes"
      publicationId={publicationId}
      breadcrumb={[
        { label: "Publicações", href: "/publicacoes" },
        { label: title, href: `/publications/${publicationId}` },
        { label: "Revisão de fórmulas" },
      ]}
    >
      <div className="lbb-acervo">
        <h1 className="lbb-greet-title">Revisão de fórmulas</h1>
        <ChapterReview
          publicationId={publicationId}
          initialChapter={chapter}
          engine={browserMathEngine()}
          api={api}
          onChapter={(next) => window.history.replaceState(null, "", `?capitulo=${next}`)}
        />
      </div>
    </AppShell>
  );
}
