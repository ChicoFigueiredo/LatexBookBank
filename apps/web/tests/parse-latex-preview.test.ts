import { describe, expect, it } from "vitest";

import {
  parseInlines,
  parseLatexPreview,
  stripComments,
} from "@modules/preview/domain/parse-latex-preview";
import type { PreviewBlock, PreviewInline } from "@modules/preview/domain/preview-model";

/** Texto corrido de um bloco, para asserções que não são sobre a estrutura. */
function textOf(node: PreviewBlock | PreviewInline): string {
  switch (node.kind) {
    case "text":
      return node.text;
    case "math":
      return `⟨${node.latex}⟩`;
    case "break":
      return "\n";
    case "styled":
      return node.inlines.map(textOf).join("");
    case "paragraph":
      return node.inlines.map(textOf).join("");
    case "displayMath":
      return `⟦${node.latex}⟧`;
    case "list":
      return node.items.map((item) => item.blocks.map(textOf).join("")).join(" | ");
    case "image":
      return `[${node.path}]`;
    case "box":
      return node.blocks.map(textOf).join("");
  }
}

const render = (source: string): string => parseLatexPreview(source).map(textOf).join("\n");

describe("stripComments", () => {
  it("tira o comentário mas preserva a quebra de linha", () => {
    // Comer a linha inteira colaria dois parágrafos que o autor separou de propósito.
    expect(stripComments("um % nota\n\ndois")).toBe("um \n\ndois");
  });

  it("não confunde `\\%` com comentário", () => {
    // O acervo é de matemática: metade das questões de porcentagem sumiria.
    expect(stripComments("taxa de 15\\% ao ano")).toBe("taxa de 15\\% ao ano");
  });
});

describe("parágrafos", () => {
  it("linha em branco separa; quebra simples não", () => {
    const blocks = parseLatexPreview("Primeiro\nainda o primeiro\n\nSegundo");

    expect(blocks).toHaveLength(2);
    expect(textOf(blocks[0]!)).toBe("Primeiro ainda o primeiro");
    expect(textOf(blocks[1]!)).toBe("Segundo");
  });

  it("`\\\\` é quebra de linha dentro do mesmo parágrafo", () => {
    const blocks = parseLatexPreview("uma\\\\outra");

    expect(blocks).toHaveLength(1);
    expect(textOf(blocks[0]!)).toBe("uma\noutra");
  });

  it("não devolve parágrafo vazio para espaço em branco", () => {
    expect(parseLatexPreview("   \n\n  \n\n ")).toEqual([]);
  });
});

describe("matemática", () => {
  it("`$…$` é inline", () => {
    expect(render("Seja $x^2$ o valor")).toBe("Seja ⟨x^2⟩ o valor");
  });

  it("`\\(…\\)` também", () => {
    expect(render("Seja \\(x^2\\) o valor")).toBe("Seja ⟨x^2⟩ o valor");
  });

  it("`$$…$$` é display, e vira bloco próprio", () => {
    const blocks = parseLatexPreview("Antes $$\\int_0^1 x\\,dx$$ depois");

    expect(blocks.map((b) => b.kind)).toEqual(["paragraph", "displayMath", "paragraph"]);
    expect(textOf(blocks[1]!)).toBe("⟦\\int_0^1 x\\,dx⟧");
  });

  it("`\\[…\\]` também", () => {
    expect(render("\\[a+b\\]")).toBe("⟦a+b⟧");
  });

  it("`equation` vira display", () => {
    expect(render("\\begin{equation}E=mc^2\\end{equation}")).toBe("⟦E=mc^2⟧");
  });

  it("`align*` também — o asterisco faz parte do nome", () => {
    expect(render("\\begin{align*}x&=1\\end{align*}")).toBe("⟦x&=1⟧");
  });

  it("`$` sem fechamento não engole o resto — quem digita ainda está no meio", () => {
    expect(render("preço $ 10 reais")).toContain("preço");
  });
});

describe("marcadores", () => {
  it("`itemize` vira lista não numerada", () => {
    const blocks = parseLatexPreview("\\begin{itemize}\\item um\\item dois\\end{itemize}");

    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ kind: "list", ordered: false });
    expect(textOf(blocks[0]!)).toBe("um | dois");
  });

  it("`enumerate` vira numerada", () => {
    expect(parseLatexPreview("\\begin{enumerate}\\item um\\end{enumerate}")[0]).toMatchObject({
      ordered: true,
    });
  });

  it("lista aninhada não vira item do pai", () => {
    // Sem contar `\\begin`/`\\end`, o `\\item` de dentro quebraria o item de fora em dois.
    const blocks = parseLatexPreview(
      "\\begin{itemize}\\item externo\\begin{itemize}\\item interno\\end{itemize}\\end{itemize}",
    );
    const list = blocks[0];

    expect(list?.kind).toBe("list");
    expect(list?.kind === "list" && list.items).toHaveLength(1);
  });

  it("`\\item[rótulo]` do `description` mantém o rótulo no texto", () => {
    expect(render("\\begin{description}\\item[Nota] importante\\end{description}")).toBe(
      "Nota importante",
    );
  });
});

describe("imagens", () => {
  it("`\\includegraphics` vira bloco com o caminho", () => {
    expect(parseLatexPreview("\\includegraphics{figura.png}")[0]).toEqual({
      kind: "image",
      path: "figura.png",
      widthFraction: null,
      range: { from: 0, to: 28 },
    });
  });

  it("largura relativa vira fração", () => {
    expect(parseLatexPreview("\\includegraphics[width=0.5\\textwidth]{f.png}")[0]).toMatchObject({
      widthFraction: 0.5,
    });
  });

  it("largura absoluta não vira fração — o preview não sabe a largura da página", () => {
    expect(parseLatexPreview("\\includegraphics[width=5cm]{f.png}")[0]).toMatchObject({
      widthFraction: null,
    });
  });
});

describe("figura", () => {
  it("o posicionamento `[H]` da figura não vira texto", () => {
    const blocks = parseLatexPreview(
      "\\begin{figure}[H]\n\\centering\n\\includegraphics{f.pdf}\n\\end{figure}",
    );
    expect(blocks.map((block) => block.kind)).toEqual(["image"]);
  });
});

describe("caixas", () => {
  it("`tcolorbox` vira caixa com os blocos de dentro", () => {
    const blocks = parseLatexPreview("\\begin{tcolorbox}Atenção\\end{tcolorbox}");

    expect(blocks[0]?.kind).toBe("box");
    expect(textOf(blocks[0]!)).toBe("Atenção");
  });

  it("descarta as opções do `tcolorbox`", () => {
    expect(render("\\begin{tcolorbox}[colback=red]Aviso\\end{tcolorbox}")).toBe("Aviso");
  });
});

describe("ênfase", () => {
  it("reconhece negrito, itálico e sublinhado", () => {
    const inlines = parseInlines("\\textbf{a}\\emph{b}\\underline{c}");

    expect(inlines.map((i) => (i.kind === "styled" ? i.style : i.kind))).toEqual([
      "bold",
      "italic",
      "underline",
    ]);
  });

  it("mantém matemática dentro da ênfase", () => {
    const [styled] = parseInlines("\\textbf{vale $x$}");

    expect(styled?.kind).toBe("styled");
    expect(styled?.kind === "styled" && styled.inlines.some((i) => i.kind === "math")).toBe(true);
  });
});

describe("degradação: comando desconhecido some, argumento fica", () => {
  it("mantém o argumento de um comando que o modelo não conhece", () => {
    // `\\xlop` é do acervo real e o preview não faz ideia do que seja. Travar aqui seria pior.
    expect(render("resultado \\xlop{1234}")).toBe("resultado 1234");
  });

  it("descarta o argumento opcional e mantém o obrigatório", () => {
    expect(render("\\colorbox[rgb]{texto}")).toBe("texto");
  });

  it("comando sem argumento vira espaço, não cola nas palavras vizinhas", () => {
    expect(render("antes \\LaTeX depois")).toBe("antes depois");
  });

  it("ambiente desconhecido desembrulha", () => {
    expect(render("\\begin{center}centrado\\end{center}")).toBe("centrado");
  });

  it("`\\begin` sem `\\end` mostra o que já foi escrito", () => {
    // Acontece o tempo todo enquanto se digita; esconder tudo faria o preview piscar em branco.
    expect(render("\\begin{itemize}\\item parcial")).toBe("parcial");
  });

  it("escapes viram o caractere literal", () => {
    expect(render("30\\% de \\$5 \\& mais")).toBe("30% de $5 & mais");
  });

  it("`~` vira espaço inquebrável, não espaço comum", () => {
    // É a única coisa que o autor pediu ao escrever o til: que o "1" não caia sozinho na
    // linha seguinte. Um espaço comum perderia exatamente isso.
    expect(render("Figura~1")).toBe("Figura 1");
  });
});

describe("um trecho parecido com o acervo", () => {
  it("junta enunciado, matemática, lista e figura", () => {
    const blocks = parseLatexPreview(`
Considere a função $f(x) = x^2 - 4$. % definida nos reais

\\[f'(x) = 2x\\]

Assinale:
\\begin{enumerate}
  \\item $f$ é crescente em $\\mathbb{R}$
  \\item $f$ tem raiz em $x = 2$
\\end{enumerate}

\\includegraphics[width=0.6\\textwidth]{grafico.png}
`);

    expect(blocks.map((b) => b.kind)).toEqual([
      "paragraph",
      "displayMath",
      "paragraph",
      "list",
      "image",
    ]);
    expect(textOf(blocks[0]!)).toBe("Considere a função ⟨f(x) = x^2 - 4⟩.");
  });
});

/**
 * A origem de cada bloco (D55): é ela que liga o cursor do editor ao bloco do preview, e o
 * clique no bloco de volta ao LaTeX. O que se afirma aqui é sempre a mesma coisa — recortar o
 * original pelo intervalo devolve o trecho que gerou o bloco —, porque é disso que as duas telas
 * dependem.
 */
describe("origem no LaTeX", () => {
  /** O recorte do original, do jeito que o editor o mostra. */
  const cut = (source: string, block: PreviewBlock): string =>
    block.range ? source.slice(block.range.from, block.range.to).trim() : "«sem origem»";

  it("cada parágrafo aponta para o seu trecho", () => {
    const source = "Primeiro parágrafo.\n\nSegundo parágrafo.";
    const blocks = parseLatexPreview(source);
    expect(blocks.map((block) => cut(source, block))).toEqual([
      "Primeiro parágrafo.",
      "Segundo parágrafo.",
    ]);
  });

  it("o comentário desloca o texto, e a origem continua certa", () => {
    // O caso que o mapa existe para resolver: sem ele o intervalo sairia adiantado em 21 caracteres.
    const source = "% um comentário aqui\nDepois do comentário.\n\n$$x = 1$$";
    const blocks = parseLatexPreview(source);
    expect(blocks.map((block) => cut(source, block))).toEqual([
      "Depois do comentário.",
      "$$x = 1$$",
    ]);
  });

  it("a fórmula em display aponta para os delimitadores junto", () => {
    const source = "Antes.\n\n\\[ y = 2x \\]\n\nDepois.";
    const [, math] = parseLatexPreview(source);
    expect(cut(source, math!)).toBe("\\[ y = 2x \\]");
  });

  it("cada item da lista aponta para o próprio item", () => {
    const source = "\\begin{enumerate}\n\\item primeiro\n\\item segundo\n\\end{enumerate}";
    const [list] = parseLatexPreview(source);
    expect(list?.kind).toBe("list");
    const items = list?.kind === "list" ? list.items : [];
    expect(items.map((item) => cut(source, item.blocks[0]!))).toEqual(["primeiro", "segundo"]);
  });

  it("o item com rótulo não afirma origem — o rótulo foi costurado ao texto", () => {
    const source = "\\begin{description}\n\\item[a)] costurado\n\\end{description}";
    const [list] = parseLatexPreview(source);
    const items = list?.kind === "list" ? list.items : [];
    expect(items[0]?.blocks[0]?.range).toBeUndefined();
    // Mas a lista inteira sabe onde está, que é o que sobra para acender e para clicar.
    expect(cut(source, list!)).toBe(source);
  });

  it("o conteúdo da caixa aponta para dentro da caixa", () => {
    const source = "\\begin{tcolorbox}[title=Nota]\nO texto da nota.\n\\end{tcolorbox}";
    const [box] = parseLatexPreview(source);
    const inner = box?.kind === "box" ? box.blocks[0] : undefined;
    expect(cut(source, inner!)).toBe("O texto da nota.");
  });
});

describe("ambientes dentro de matemática", () => {
  const cases = "$f(x) = \\begin{cases}\nx^{-1} & \\text{se } x \\geq 2 \\\\\n|x| & \\text{se } x < 0\n\\end{cases}$";

  it("math inline multilinha com cases é uma fórmula só", () => {
    const blocks = parseLatexPreview(`Esboce:\n\n${cases}`);
    expect(blocks).toHaveLength(2);
    const para = blocks[1];
    expect(para?.kind).toBe("paragraph");
    if (para?.kind !== "paragraph") return;
    expect(para.inlines).toHaveLength(1);
    expect(para.inlines[0]).toMatchObject({ kind: "math" });
    expect((para.inlines[0] as { latex: string }).latex).toContain("\\begin{cases}");
  });

  it("math inline numa linha, vmatrix e display com pmatrix", () => {
    const one = parseLatexPreview("$f(x) = \\begin{cases} x + 1 & \\text{se } x \\geq 0 \\\\ -x & x < 0 \\end{cases}$");
    expect(one.map((b) => b.kind)).toEqual(["paragraph"]);
    const v = parseLatexPreview("$\\begin{vmatrix} a & b \\\\ c & d \\end{vmatrix} = ad - bc$");
    expect(JSON.stringify(v)).toContain("vmatrix");
    expect(v[0]?.kind).toBe("paragraph");
    const d = parseLatexPreview("\\[ \\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix} \\]");
    expect(d).toEqual([expect.objectContaining({ kind: "displayMath" })]);
  });

  it("figure depois do texto continua virando bloco de imagem", () => {
    const blocks = parseLatexPreview(`Veja $x$:\n\\begin{figure}[H]\n\\includegraphics{a}\n\\end{figure}`);
    expect(blocks.map((b) => b.kind)).toEqual(["paragraph", "image"]);
  });
});
