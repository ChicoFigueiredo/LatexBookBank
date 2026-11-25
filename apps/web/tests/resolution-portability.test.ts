import { describe, expect, it } from "vitest";

import { toPortable, type RuntimeWorkspace } from "@modules/portability/application/export-workspace";
import { toRuntime } from "@modules/portability/application/import-workspace";
import { parsePortableWorkspace } from "@modules/portability/domain/portable-validation";

/** O livro de resoluções atravessa o `.lbb` (ADR 0013), sem subir a versão do formato. */

const pub = (id: string, title: string, resolvesPublicationId: string | null) => ({
  id,
  title,
  subtitle: null,
  publisher: null,
  nickname: null,
  isbn: null,
  otherIdentifier: null,
  edition: null,
  editionYear: null,
  publicationDate: null,
  language: null,
  series: null,
  volume: null,
  notes: null,
  authors: [],
  captureProfileId: null,
  resolvesPublicationId,
  legacyId: null,
  legacyUuid: null,
  legacyUpdatedAt: null,
  metadataJson: null,
  assets: [],
  coverAssetSha256: null,
  sourcePdfAssetSha256: null,
  nodes: [],
});

const workspace = (): RuntimeWorkspace => ({
  name: "W",
  slug: "w",
  description: null,
  legacyId: null,
  legacySourcePath: null,
  assessments: [],
  templates: [],
  revisions: [],
  tags: [],
  // O livro de resoluções vem antes do livro que resolve: a ref do alvo só existe no fim.
  publications: [pub("uuid-r", "Vol.1 - Resolução", "uuid-l"), pub("uuid-l", "Vol.1", null)],
});

describe("resolvesRef no arquivo", () => {
  it("sai como a ref do livro resolvido e volta como ligação", () => {
    const portable = toPortable(workspace());
    expect(portable.publications.map((p) => [p.ref, p.resolvesRef])).toEqual([
      ["pub-1", "pub-2"],
      ["pub-2", null],
    ]);

    const back = toRuntime(portable).workspace;
    expect(back.publications[0]?.resolvesPublicationId).toBe(back.publications[1]?.id);
    expect(toPortable(back)).toEqual(portable);
  });

  it("arquivo sem o campo lê como não resolve nenhum", () => {
    const portable = JSON.parse(JSON.stringify(toPortable(workspace()))) as {
      publications: Record<string, unknown>[];
    };
    for (const p of portable.publications) delete p["resolvesRef"];

    const parsed = parsePortableWorkspace(new TextEncoder().encode(JSON.stringify(portable)));
    expect(parsed.publications.map((p) => p.resolvesRef)).toEqual([null, null]);
  });
});
