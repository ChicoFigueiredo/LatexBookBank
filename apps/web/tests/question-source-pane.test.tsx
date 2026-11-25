// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * O *Ver fonte* com uma âncora de resolução: abre o PDF da âncora (o do livro de resoluções), e
 * não o do livro aberto, e diz de que livro ela é (ADR 0013).
 */

let viewer: { fileUrl: string; pageNumber: number } | null = null;

vi.mock("@modules/scan/ui/SourcePdfViewer", () => ({
  SourcePdfViewer: (props: { fileUrl: string; pageNumber: number }) => {
    viewer = props;
    return <div data-testid="viewer" />;
  },
}));

const { QuestionSourcePane } = await import("@modules/scan/ui/QuestionSourcePane");

afterEach(() => {
  cleanup();
  viewer = null;
  vi.unstubAllGlobals();
});

const box = { x: 0.1, y: 0.1, width: 0.5, height: 0.5 };

describe("QuestionSourcePane com âncora de outro livro", () => {
  it("abre o PDF da âncora ativa e rotula a resolução com o livro de origem", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          sourceAssetId: "pdf-livro",
          publicationId: "livro",
          anchors: [
            { sourceAnchorId: "a1", role: "PRIMARY", sourceAssetId: "pdf-livro", sourcePublicationId: "livro", sourcePublicationTitle: "Vol.01", pageNumber: 10, box },
            { sourceAnchorId: "a2", role: "SOLUTION", sourceAssetId: "pdf-resolucao", sourcePublicationId: "resol", sourcePublicationTitle: "Vol.01 - Resolução", pageNumber: 42, box },
          ],
        }),
      })),
    );

    render(<QuestionSourcePane questionId="q" />);

    await waitFor(() => expect(screen.getByText(/Âncora 1 de 2 · principal/)).toBeTruthy());
    expect(viewer?.fileUrl).toBe("/api/assets/pdf-livro/content");

    fireEvent.click(screen.getByText("▶"));

    await waitFor(() =>
      expect(screen.getByText(/Âncora 2 de 2 · resolução · Vol\.01 - Resolução/)).toBeTruthy(),
    );
    expect(viewer?.fileUrl).toBe("/api/assets/pdf-resolucao/content");
    expect(viewer?.pageNumber).toBe(42);
  });
});
