import { beforeAll, describe, expect, it, vi } from "vitest";

import { segmentPage } from "@modules/recognition/domain/segment-page";
import { assembleDocument } from "@modules/scan/domain/document";
import { buildLines, toTextPage } from "@modules/scan/domain/page";
import { captureProfile, registeredCaptureProfiles } from "@modules/scan/domain/profiles";
import type { Proposal, ProposedItem, ScanKind } from "@modules/scan/domain/proposal";
import { buildProposal } from "@modules/scan/domain/structure";
import type { TextPage } from "@/shared/pdf-text/text-layer";

import ena from "./fixtures/profmat-ena-2023-p1-p2.json";
import { fixturePages } from "./support/scan-fixtures";

// Lê PDF de verdade e, em alguns casos, monta um SQLite com as migrações: sozinho leva um ou dois
// segundos, e com a suíte inteira em paralelo passa dos 5 s padrão. Limite explícito, não sorte.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/**
 * O motor e os perfis contra as fixtures sintéticas (§52–§55 do prompt 03). Cada `describe` é um
 * dos casos obrigatórios do prompt; o nome do teste diz o que o caso exige.
 */

async function propose(file: string, profileId: string): Promise<Proposal> {
  const profile = captureProfile(profileId);
  if (!profile) throw new Error(`perfil ${profileId} não registrado`);
  return buildProposal(await fixturePages(file), profile);
}

const ofKind = (proposal: Proposal, kind: ScanKind) => proposal.items.filter((i) => i.kind === kind);

function parentOf(proposal: Proposal, item: ProposedItem): ProposedItem | undefined {
  return proposal.items.find((candidate) => candidate.key === item.parentKey);
}

function outline(proposal: Proposal): string[] {
  const depth = new Map<string, number>();
  return proposal.items
    .filter((item) => item.kind !== "CONTENT")
    .map((item) => {
      const d = item.parentKey ? (depth.get(item.parentKey) ?? 0) + 1 : 0;
      depth.set(item.key, d);
      return `${"  ".repeat(d)}${item.kind} ${item.number ?? ""}`.trimEnd();
    });
}

describe("registro de perfis", () => {
  it("os perfis estão registrados, com id e versão", () => {
    expect(registeredCaptureProfiles().map((p) => `${p.id}@${p.version}`).sort()).toEqual([
      "book-alglin-axler-v1@1",
      "book-alglin-friedberg-respostas-v1@1",
      "book-alglin-friedberg-v1@1",
      "book-alglin-meyer-v1@1",
      "book-anpec-bittencourt-respostas-v1@1",
      "book-anpec-bittencourt-v1@1",
      "book-anpec-economia-brasileira-respostas-v1@1",
      "book-anpec-economia-brasileira-v1@1",
      "book-anpec-estatistica-5ed-respostas-v1@1",
      "book-anpec-estatistica-5ed-v1@1",
      "book-anpec-estatistica-respostas-v1@1",
      "book-anpec-estatistica-v1@1",
      "book-anpec-macro-respostas-v1@1",
      "book-anpec-macro-v1@1",
      "book-anpec-matematica-5ed-respostas-v1@1",
      "book-anpec-matematica-5ed-v1@1",
      "book-anpec-micro-respostas-v1@1",
      "book-anpec-micro-v1@1",
      "book-anton-alglin-respostas-v1@1",
      "book-anton-alglin-v1@1",
      "book-avila-calculo-respostas-v1@1",
      "book-avila-calculo-v1@1",
      "book-avila-calculo3-respostas-v1@1",
      "book-avila-calculo3-v1@1",
      "book-baldor-algebra-respuestas-v1@1",
      "book-baldor-algebra-v1@1",
      "book-baldor-aritmetica-v1@3",
      "book-baldor-geometria-v1@2",
      "book-baldor-solucionario-v1@1",
      "book-boldrini-respostas-v1@3",
      "book-boldrini-v1@2",
      "book-boyce-edo-respostas-v1@1",
      "book-boyce-edo-v1@1",
      "book-bronson-edo-v1@1",
      "book-chiang-respostas-v1@1",
      "book-chiang-v1@1",
      "book-devore-estatistica-respostas-v1@1",
      "book-devore-estatistica-v1@1",
      "book-djairo-edo-v1@1",
      "book-edo-kroton-v1@1",
      "book-edo-medeiros-v1@1",
      "book-edo-motta-respostas-v1@1",
      "book-edo-motta-v1@1",
      "book-edo-nagle-respostas-v1@1",
      "book-edo-nagle-v1@1",
      "book-edo-patricia-respostas-v1@1",
      "book-edo-patricia-v1@1",
      "book-edo-reginaldo-respostas-v1@1",
      "book-edo-reginaldo-v1@1",
      "book-edo-yartey-v1@1",
      "book-elon-algebra-linear-v1@1",
      "book-elon-analise-respostas-v1@1",
      "book-elon-analise-v1@1",
      "book-elon-curso-analise-2-v1@1",
      "book-elon-curso-analise-v1@1",
      "book-elon-geometria-analitica-v1@1",
      "book-elon-solucoes-uff-v1@1",
      "book-feynman-dicas-respostas-v1@1",
      "book-feynman-dicas-v1@1",
      "book-feynman-licoes-v1@1",
      "book-fiani-respostas-v1@1",
      "book-fiani-teoria-jogos-v1@1",
      "book-fme-resolucoes-v1@2",
      "book-fme-v1@4",
      "book-guidorizzi-respostas-v1@1",
      "book-guidorizzi-v1@1",
      "book-gujarati-econometria-v1@1",
      "book-hadley-linear-algebra-v1@2",
      "book-halliday-fundamentos-en-respostas-v1@1",
      "book-halliday-fundamentos-en-v1@1",
      "book-halliday-fundamentos-respostas-v1@1",
      "book-halliday-fundamentos-v1@1",
      "book-halliday-resolucao-v1@1",
      "book-hill-econometrics-v1@5",
      "book-hill-respostas-v1@1",
      "book-lang-linear-algebra-v1@2",
      "book-larson-alglin-respuestas-v1@2",
      "book-larson-alglin-v1@2",
      "book-larson-calculo-respuestas-v1@1",
      "book-larson-calculo-v1@1",
      "book-larson-estatistica-respostas-v1@1",
      "book-larson-estatistica-v1@1",
      "book-larson-solucionario-v1@1",
      "book-lay-alglin-respostas-v1@1",
      "book-lay-alglin-v1@1",
      "book-maddala-econometrics-v1@5",
      "book-morettin-estatistica-respostas-v1@1",
      "book-morettin-estatistica-v1@1",
      "book-morgado-respostas-v1@4",
      "book-morgado-solucoes-v1@2",
      "book-morgado-v1@3",
      "book-pindyck-forecasts-v1@2",
      "book-pinheiro-estatistica-v1@1",
      "book-poole-alglin-respostas-v1@1",
      "book-poole-alglin-v1@1",
      "book-ramalho-fisica-respostas-v1@1",
      "book-ramalho-fisica-v1@1",
      "book-ross-respostas-v1@5",
      "book-ross-solucoes-v1@2",
      "book-ross-v1@4",
      "book-salsa-estatistica-v1@1",
      "book-schaum-alglin-v1@1",
      "book-schaum-v1@1",
      "book-simon-blume-respostas-v1@2",
      "book-simon-blume-v1@1",
      "book-steinbruch-respostas-v1@4",
      "book-steinbruch-v1@3",
      "book-stewart-calculo-respostas-v1@1",
      "book-stewart-calculo-v1@1",
      "book-stock-watson-v1@1",
      "book-strang-linear-algebra-v1@3",
      "book-strang-respostas-v1@2",
      "book-toledo-estatistica-respostas-v1@1",
      "book-toledo-estatistica-v1@1",
      "book-v1@1",
      "book-young-fisica-respostas-v1@1",
      "book-young-fisica-v1@1",
      "book-young-solutions-v1@1",
      "book-zill-edo-respostas-v1@1",
      "book-zill-edo-v1@1",
      "exam-enem-v1@1",
      "exam-v1@1",
    ]);
  });
});

describe("Livro A — capítulo, seção, texto, exemplo e exercício", () => {
  let proposal: Proposal;
  beforeAll(async () => {
    proposal = await propose("book-a.pdf", "book-v1");
  });

  it("a hierarquia sai inteira, sem IA", () => {
    expect(outline(proposal)).toEqual([
      "CHAPTER 1",
      "  SECTION 1.1",
      "    EXAMPLE 1",
      "    FIGURE",
      "    SUBSECTION 1.1.1",
      "      EXAMPLE 2",
      "      EXERCISE_GROUP",
      "        EXERCISE 1",
      "        EXERCISE 2",
      "          ITEM a",
      "          ITEM b",
      "        EXERCISE 3",
      "  SECTION 1.2",
      "    EXERCISE_GROUP",
      "      EXERCISE 1",
      "      EXERCISE 2",
    ]);
  });

  it("o capítulo tem título, e o texto depois do exemplo volta a ser teoria", () => {
    expect(ofKind(proposal, "CHAPTER")[0]?.title).toBe("Funções");
    const texts = ofKind(proposal, "CONTENT").map((item) => item.text.split("\n")[0]);
    expect(texts).toContain("Toda função linear satisfaz f(x+y) = f(x) +f(y), o que se verifica diretamente da definição.");
    const example = ofKind(proposal, "EXAMPLE")[0];
    // O exemplo leva a resolução junto (D56): o segundo parágrafo é dele, e o parágrafo de teoria
    // que vem depois — separado pelo espaço que o ambiente abre — não é.
    expect(example?.text).toContain("A função f(x) = 3x é linear, e f(2) = 6.");
    expect(example?.text).toContain("Este segundo parágrafo é a resolução do exemplo");
    expect(example?.text).not.toContain("Toda função linear satisfaz");
  });

  it("todo elemento tem confiança e pelo menos uma âncora", () => {
    for (const item of proposal.items) {
      expect(item.confidence, item.key).toBeGreaterThan(0);
      expect(item.regions.length, item.key).toBeGreaterThan(0);
    }
  });
});

describe("Livro B — parte, capítulo, subseção e lista de exercícios", () => {
  it("a parte contém o capítulo, e a lista pertence à subseção em que aparece", async () => {
    const proposal = await propose("book-b.pdf", "book-v1");
    expect(outline(proposal)).toEqual([
      "PART 1",
      "  CHAPTER 1",
      "    SECTION 1.1",
      "      SUBSECTION 1.1.1",
      "      SUBSECTION 1.1.2",
      "        EXERCISE_GROUP",
      "          EXERCISE 1",
      "          EXERCISE 2",
      "          EXERCISE 3",
      "PART 2",
      "  CHAPTER 2",
      "    SECTION 2.1",
      "      EXERCISE_GROUP",
      "        EXERCISE 1",
      "        EXERCISE 2",
    ]);
    expect(ofKind(proposal, "PART").map((p) => p.title)).toEqual(["Álgebra", "Geometria"]);
    expect(ofKind(proposal, "EXERCISE_GROUP").map((g) => g.title)).toEqual([
      "Lista de exercícios",
      "Exercícios propostos",
    ]);
  });
});

describe("Livro C — o exercício que vira a página", () => {
  it("é UM exercício com DUAS âncoras, não dois exercícios", async () => {
    const proposal = await propose("book-c.pdf", "book-v1");
    const exercises = ofKind(proposal, "EXERCISE");
    expect(exercises.map((e) => e.number)).toEqual(["1", "2", "3"]);

    const second = exercises[1];
    expect(second?.regions.map((r) => [r.pageNumber, r.role])).toEqual([
      [2, "PRIMARY"],
      [3, "CONTINUATION"],
    ]);
    // Os itens da página seguinte continuam sendo dele.
    const items = ofKind(proposal, "ITEM").filter((item) => item.parentKey === second?.key);
    expect(items.map((item) => `${item.number}@${item.pageNumber}`)).toEqual([
      "a@2",
      "b@2",
      "c@3",
      "d@3",
      "e@3",
      "f@3",
    ]);
    // A mobília (cabeçalho corrido, número de página) não vaza para o texto.
    expect(second?.text).not.toMatch(/CAPÍTULO/);
    expect(proposal.metrics.multiPage).toBe(1);
  });
});

describe("colunas — duas, uma, duas", () => {
  it("cada página decide o próprio layout, e a ordem de leitura é a dos parágrafos", async () => {
    const pages = await fixturePages("colunas.pdf");
    const doc = assembleDocument(pages);

    const columnsPerPage = [1, 2, 3].map((page) => doc.slots.filter((s) => s.pageNumber === page).length);
    expect(columnsPerPage).toEqual([2, 1, 2]);

    const order = doc.lines
      .map((line) => /^Parágrafo (\d+)\./.exec(line.text)?.[1])
      .filter((n): n is string => n !== undefined)
      .map(Number);
    expect(order).toEqual(Array.from({ length: 29 }, (_, i) => i + 1));
  });
});

describe("fórmulas", () => {
  it("o que tem matemática pede reconhecimento; o texto puro sai em LaTeX direto", async () => {
    const proposal = await propose("formulas.pdf", "book-v1");
    const content = ofKind(proposal, "CONTENT")[0];
    const exercise = ofKind(proposal, "EXERCISE")[0];
    expect(content?.needsMath).toBe(true);
    expect(content?.latex).toBeNull();
    expect(exercise?.needsMath).toBe(true);

    const book = await propose("book-b.pdf", "book-v1");
    const prose = ofKind(book, "CONTENT").find((item) => item.text.startsWith("Dois triângulos"));
    expect(prose?.needsMath).toBe(false);
    expect(prose?.latex).toContain("Dois triângulos são semelhantes");
  });

  it("símbolo da área privada também pede reconhecimento — a camada de texto não o lê", async () => {
    // O Fundamentos escreve =, ∈, ∪ e ⇔ numa fonte própria, e a camada de texto entrega códigos
    // da área privada (U+E000–U+F8FF). Pela fonte, a linha não parece matemática; na importação de
    // 2026-09-30, 169 itens assim escaparam do reconhecimento, e o LaTeX deles não compilava.
    const profile = captureProfile("book-v1")!;
    const pages = (await fixturePages("book-b.pdf")).map((page) => ({
      ...page,
      lines: page.lines.map((line) =>
        line.text.startsWith("Dois triângulos") ? { ...line, text: line.text.replace(" são ", " \ue032 ") } : line,
      ),
    }));

    const prose = ofKind(buildProposal(pages, profile), "CONTENT").find((item) => item.text.startsWith("Dois triângulos"));
    expect(prose?.needsMath).toBe(true);
    expect(prose?.latex).toBeNull();
  });
});

describe("livro sintético — sumário, páginas iniciais e mobília", () => {
  let proposal: Proposal;
  beforeAll(async () => {
    proposal = await propose("livro-sintetico.pdf", "book-v1");
  });

  it("o sumário não vira estrutura, e confere a que o scan achou", () => {
    const chapters = ofKind(proposal, "CHAPTER");
    expect(chapters.map((c) => `${c.number} ${c.title}`)).toEqual(["1 Números reais", "2 Derivadas"]);
    expect(chapters.every((c) => c.evidence.some((e) => e.startsWith("o sumário cita")))).toBe(true);
    expect(proposal.items.some((item) => item.pageNumber === 2)).toBe(false);
    expect(proposal.warnings).toEqual([]);
  });

  it("a página impressa é a do livro, não a do PDF", () => {
    expect(proposal.pageOffset).toBe(2);
    const chapter = ofKind(proposal, "CHAPTER")[0];
    expect([chapter?.pageNumber, chapter?.printedPage]).toEqual([4, "2"]);
  });

  it("o exercício longo atravessa a página e continua um só", () => {
    const long = ofKind(proposal, "EXERCISE").find((item) => item.text.startsWith("2. Este parágrafo"));
    expect(long?.regions.map((r) => r.pageNumber)).toEqual([5, 6]);
  });

  it("as partes contêm os capítulos", () => {
    for (const chapter of ofKind(proposal, "CHAPTER")) {
      expect(parentOf(proposal, chapter)?.kind).toBe("PART");
    }
  });
});

describe("ENEM sintético", () => {
  let proposal: Proposal;
  const question = (identity: string) =>
    ofKind(proposal, "QUESTION").find((q) => q.metadata["identity"] === identity);

  beforeAll(async () => {
    proposal = await propose("enem-sintetico.pdf", "exam-enem-v1");
  });

  it("acha as onze questões, e inglês e espanhol não se confundem", () => {
    expect(ofKind(proposal, "QUESTION").map((q) => q.metadata["identity"])).toEqual([
      "inglês#1",
      "inglês#2",
      "espanhol#1",
      "espanhol#2",
      "6",
      "136",
      "137",
      "138",
      "139",
      "140",
      "141",
    ]);
  });

  it("a capa não entra, e a 06 sai do bloco de língua mas fica na área", () => {
    expect(proposal.items.some((item) => item.pageNumber === 1)).toBe(false);
    const q6 = question("6");
    expect(parentOf(proposal, q6!)?.title).toBe("LINGUAGENS, CÓDIGOS E SUAS TECNOLOGIAS");
  });

  it("a última questão da área não engole o marco da próxima", () => {
    const q6 = question("6");
    expect(q6?.regions).toHaveLength(1);
    expect(q6?.diagnostic?.status).toBe("complete");
  });

  it("gráfico, coluna e página aparecem no diagnóstico", () => {
    expect(question("137")?.diagnostic?.facts["hasGraphic"]).toBe(true);
    expect(question("138")?.diagnostic?.facts["crossesPage"]).toBe(true);
    expect(question("138")?.regions.map((r) => r.pageNumber)).toEqual([2, 3]);
    expect(question("139")?.diagnostic?.facts["crossesColumn"]).toBe(true);
    expect(question("139")?.diagnostic?.facts["crossesPage"]).toBe(false);
  });

  it("todas completas: alternativas A–E, cabeçalho dentro, nenhuma invasão", () => {
    for (const q of ofKind(proposal, "QUESTION")) {
      expect(q.diagnostic?.status, `${q.metadata["identity"]}: ${q.diagnostic?.reasons.join("; ")}`).toBe("complete");
    }
    expect(question("140")?.diagnostic?.facts["alternativesFound"]).toEqual(["A", "B", "C", "D", "E"]);
  });

  it("a última questão não desce até o pé da página vazia", () => {
    const last = question("141");
    expect(last?.regions[0]?.box.height).toBeLessThan(0.2);
  });
});

describe("exam-v1 — a segmentação da captura, sem mudança", () => {
  it("dá as mesmas caixas que `segmentPage` nas páginas reais do ENA", () => {
    for (const [index, original] of (ena as TextPage[]).entries()) {
      const page = buildLines({
        pageNumber: index + 1,
        width: original.width,
        height: original.height,
        spans: original.words.map((word) => ({
          text: word.text,
          x0: word.x,
          x1: word.x + word.width,
          baseline: word.y + word.height,
          size: word.height,
          fontName: "Regular",
          endsLine: false,
        })),
        graphics: [],
      });

      const expected = segmentPage(original);
      const actual = segmentPage(toTextPage(page));
      expect(actual.map((q) => q.number)).toEqual(expected.map((q) => q.number));
      actual.forEach((q, i) => {
        const e = expected[i]!;
        expect(q.box.x).toBeCloseTo(e.box.x, 4);
        expect(q.box.y).toBeCloseTo(e.box.y, 4);
        expect(q.box.height).toBeCloseTo(e.box.height, 4);
      });
    }
  });

  it("o glifo pendurado da fonte de extensão fica na linha dele, e não 2,4 corpos abaixo (ARQ-06)", () => {
    // Um ∑ de display em cmex10: o motor desenha a caixa dele pendurada abaixo da linha de base
    // (`EXTENSION_DESCENT`), e a camada de texto da segmentação lê a base, não a caixa.
    const page = buildLines({
      pageNumber: 1,
      width: 600,
      height: 800,
      spans: [
        { text: "1.", x0: 50, x1: 60, baseline: 300, size: 10, fontName: "CMR10", endsLine: false },
        { text: "∑", x0: 70, x1: 80, baseline: 300, size: 10, fontName: "CMEX10", endsLine: false },
      ],
      graphics: [],
    });

    const palavras = toTextPage(page).words;
    expect(palavras.map((p) => [p.text, p.y, p.height])).toEqual([
      ["1.", 290, 10],
      ["∑", 290, 10],
    ]);
  });
});

/**
 * As figuras do livro (D58, ADR 0005): o desenho vira item, o rótulo de dentro sai do fluxo e a
 * legenda do livro é reconhecida. A fixture tem um gráfico com o ponto `P` marcado e a linha
 * "Figura 1.1 — O gráfico de uma função linear." logo abaixo.
 */
describe("Livro A — figuras", () => {
  let proposal: Proposal;
  beforeAll(async () => {
    proposal = await propose("book-a.pdf", "book-v1");
  });

  it("o desenho vira um item de figura, com legenda e rótulo", () => {
    const figuras = ofKind(proposal, "FIGURE");
    expect(figuras).toHaveLength(1);
    expect(figuras[0]?.originalLabel).toBe("Figura 1.1");
    expect(figuras[0]?.title).toBe("O gráfico de uma função linear.");
  });

  it("a figura fica sob a seção em que aparece, e não na raiz", () => {
    const secao = proposal.items.find((item) => item.kind === "SECTION" && item.number === "1.1");
    expect(ofKind(proposal, "FIGURE")[0]?.parentKey).toBe(secao?.key);
  });

  it("o rótulo de dentro do desenho e a legenda saem do texto corrido", () => {
    const corpo = ofKind(proposal, "CONTENT").map((item) => item.text).join("\n");
    expect(corpo).not.toContain("Figura 1.1");
    // O `P` do gráfico não vira um parágrafo de uma letra no corpo do capítulo.
    expect(corpo.split("\n").some((linha) => linha.trim() === "P")).toBe(false);
  });

  it("a figura tem região e largura proporcional à coluna", () => {
    const figura = ofKind(proposal, "FIGURE")[0];
    expect(figura?.regions).toHaveLength(1);
    expect(figura?.regions[0]?.role).toBe("ILLUSTRATION");
    const fraction = Number(figura?.metadata["widthFraction"]);
    expect(fraction).toBeGreaterThan(0.15);
    expect(fraction).toBeLessThanOrEqual(1);
  });
});
