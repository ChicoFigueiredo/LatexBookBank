// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { PREVIEW_DISCLAIMER } from "@modules/preview/domain/preview-model";
import { PreviewPane } from "@modules/preview/ui/PreviewPane";

/**
 * O preview inteiro, do LaTeX ao que aparece na tela.
 *
 * Sem `globals: true` no Vitest, a limpeza automática do Testing Library não se registra — dois
 * `render` seguidos deixariam dois previews no documento e toda consulta viraria ambígua.
 */
afterEach(cleanup);

const source = {
  statementLatex: "",
  solutionLatex: "",
  complementLatex: "",
  options: [] as { statementLatex: string; isCorrect: boolean }[],
};

describe("PreviewPane", () => {
  it("mostra o aviso da §11, e mostra sempre", () => {
    render(<PreviewPane source={source} />);
    expect(screen.getByText(PREVIEW_DISCLAIMER)).toBeTruthy();
  });

  it("explica o que fazer quando não há nada escrito", () => {
    // Empty state que diz a próxima ação, não um painel em branco (checklist visual §34).
    render(<PreviewPane source={source} />);
    expect(screen.getByText(/aparece aqui conforme você escreve/i)).toBeTruthy();
  });

  it("renderiza parágrafo e matemática inline", () => {
    render(<PreviewPane source={{ ...source, statementLatex: "Seja $x^2$ o valor." }} />);

    // A fórmula é uma máscara, não texto — o rótulo acessível é o que a nomeia.
    const math = screen.getByRole("math");
    expect(math.getAttribute("aria-label")).toBe("x^2");
    expect(screen.getByText(/Seja/)).toBeTruthy();
  });

  it("a fórmula entra como máscara CSS, nunca como HTML injetado", () => {
    // É a propriedade que substitui o sanitizer: uma máscara é imagem, e imagem não executa
    // script. Se algum dia isto virar `dangerouslySetInnerHTML`, este teste cai.
    const { container } = render(<PreviewPane source={{ ...source, statementLatex: "$a+b$" }} />);

    expect(container.querySelector("svg")).toBeNull();
    expect(screen.getByRole("math").getAttribute("style")).toContain(
      '--lbb-math-src: url("data:image/svg+xml,',
    );
  });

  it("a regra que consome a variável está no documento", () => {
    render(<PreviewPane source={{ ...source, statementLatex: "$a+b$" }} />);
    const css = document.getElementById("lbb-math-css")?.textContent ?? "";

    expect(css).toContain("mask-image:var(--lbb-math-src)");
    expect(css).toContain("background-color:currentColor");
  });

  it("dá tamanho e linha de base à fórmula, em `ex`", () => {
    // Sem isto a fração flutuaria acima da linha e o parágrafo pareceria ter alturas diferentes.
    render(<PreviewPane source={{ ...source, statementLatex: "$\\frac{1}{2}$" }} />);
    const style = screen.getByRole("math").getAttribute("style") ?? "";

    expect(style).toMatch(/width:\s*[\d.]+ex/);
    expect(style).toMatch(/vertical-align:\s*-[\d.]+ex/);
  });

  it("numera as alternativas e marca o gabarito", () => {
    render(
      <PreviewPane
        source={{
          ...source,
          statementLatex: "Assinale:",
          options: [
            { statementLatex: "primeira", isCorrect: false },
            { statementLatex: "segunda", isCorrect: true },
          ],
        }}
      />,
    );

    const items = screen.getAllByRole("listitem");
    expect(within(items[0]!).getByText("a)")).toBeTruthy();
    expect(within(items[1]!).getByText("b)")).toBeTruthy();
  });

  it("mostra resposta e complemento em seções próprias", () => {
    render(
      <PreviewPane
        source={{ ...source, solutionLatex: "porque sim", complementLatex: "veja também" }}
      />,
    );

    expect(screen.getByRole("heading", { name: "Resolução" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Complemento" })).toBeTruthy();
  });

  it("mostra a resposta numa seção própria, depois da resolução", () => {
    render(
      <PreviewPane
        source={{ ...source, solutionLatex: "porque sim", answerLatex: "$\\{9, 6, 3, 0\\}$" }}
      />,
    );

    const titulos = screen.getAllByRole("heading").map((heading) => heading.textContent);
    expect(titulos).toEqual(["Resolução", "Resposta"]);
  });

  it("só a resposta já tira o preview do vazio", () => {
    render(<PreviewPane source={{ ...source, answerLatex: "F, V, V, V e F" }} />);

    expect(screen.queryByText(/aparece aqui conforme você escreve/i)).toBeNull();
    expect(screen.getByRole("heading", { name: "Resposta" })).toBeTruthy();
  });

  it("omite a seção vazia em vez de deixar um título órfão", () => {
    render(<PreviewPane source={{ ...source, statementLatex: "só o enunciado" }} />);
    expect(screen.queryByRole("heading", { name: "Resolução" })).toBeNull();
  });

  it("fórmula quebrada não derruba o preview — mostra o LaTeX cru", () => {
    // O MathJax não lança: produz um `merror` com fundo preenchido. Desenhado como máscara CSS,
    // esse fundo vira um retângulo preto sem texto (a "barra preta" da Questão 2 do vol. 1), o
    // que não informa nada. O texto cru diz o que está errado.
    render(<PreviewPane source={{ ...source, statementLatex: "$\\frac{$" }} />);

    expect(screen.queryByRole("math")).toBeNull();
    expect(screen.getByText(/\\frac\{/)).toBeTruthy();
  });

  it("renderiza lista de marcadores como lista de verdade", () => {
    const { container } = render(
      <PreviewPane
        source={{
          ...source,
          statementLatex: "\\begin{itemize}\\item um\\item dois\\end{itemize}",
        }}
      />,
    );

    const list = container.querySelector("ul");
    expect(list?.querySelectorAll("li")).toHaveLength(2);
  });

  it("mostra a moldura da figura com o nome do arquivo", () => {
    // Os arquivos do acervo só viram Asset na Fase 11. Sumir com a figura em silêncio faria o
    // preview parecer completo quando não está.
    render(<PreviewPane source={{ ...source, statementLatex: "\\includegraphics{g.png}" }} />);
    expect(screen.getByText(/figura: g\.png/)).toBeTruthy();
  });

  it("com o endereço da figura, mostra a imagem — o recorte do PDF em PNG (questão 352)", () => {
    const latex =
      "\\begin{figure}[H]\n\\includegraphics[width=0.44\\textwidth]{figura-p410-4cba19e1.pdf}\n\\end{figure}";
    render(
      <PreviewPane
        source={{ ...source, statementLatex: latex }}
        figureSrc={(path) => `/fig/${path}`}
      />,
    );
    const imagem = screen.getByRole("img", {
      name: /figura-p410-4cba19e1\.pdf/,
    }) as HTMLImageElement;
    expect(imagem.getAttribute("src")).toBe("/fig/figura-p410-4cba19e1.pdf");
    // O "[H]" do posicionamento não é texto do enunciado.
    expect(screen.queryByText(/\[H\]/)).toBeNull();
  });
});

/**
 * O cursor e o clique (D55): as duas metades da tela apontando uma para a outra.
 *
 * O que se afirma é o que a pessoa vê — qual bloco está aceso — e o que ela consegue fazer —
 * clicar num bloco e receber de volta a posição no LaTeX. A classe entra nas consultas porque é
 * ela que o destaque usa; o texto do bloco diz qual é.
 */
describe("PreviewPane: cursor e clique", () => {
  const texto = "Primeiro parágrafo.\n\nSegundo parágrafo.";
  const aceso = (): string | null =>
    document.querySelector('.lbb-pv-src[data-active="true"]')?.textContent ?? null;

  it("acende o bloco onde o cursor está", () => {
    const { rerender } = render(
      <PreviewPane
        source={{ ...source, statementLatex: texto }}
        cursor={{ field: "statement", offset: 3 }}
      />,
    );
    expect(aceso()).toBe("Primeiro parágrafo.");

    rerender(
      <PreviewPane
        source={{ ...source, statementLatex: texto }}
        cursor={{ field: "statement", offset: 25 }}
      />,
    );
    expect(aceso()).toBe("Segundo parágrafo.");
  });

  it("no vão entre parágrafos, mantém o bloco anterior — não pisca", () => {
    // Deslocamento 20: a linha em branco, que não pertence a parágrafo nenhum.
    render(
      <PreviewPane
        source={{ ...source, statementLatex: texto }}
        cursor={{ field: "statement", offset: 20 }}
      />,
    );
    expect(aceso()).toBe("Primeiro parágrafo.");
  });

  it("não acende nada quando o cursor está noutro campo", () => {
    render(
      <PreviewPane
        source={{ ...source, statementLatex: texto, solutionLatex: "A resposta." }}
        cursor={{ field: "solution", offset: 0 }}
      />,
    );
    expect(aceso()).toBe("A resposta.");
  });

  it("o cursor na resposta acende o bloco dela, e o clique devolve o campo da resposta", () => {
    const picks: [string, number][] = [];
    render(
      <PreviewPane
        source={{ ...source, statementLatex: texto, answerLatex: "A final." }}
        cursor={{ field: "answer", offset: 2 }}
        onPick={(field, offset) => picks.push([field, offset])}
      />,
    );
    expect(aceso()).toBe("A final.");

    const bloco = [...document.querySelectorAll(".lbb-pv-src")].find(
      (element) => element.textContent === "A final.",
    );
    fireEvent.click(bloco!);
    expect(picks).toEqual([["answer", 0]]);
  });

  it("clicar num bloco devolve o campo e onde ele começa", () => {
    const picks: [string, number][] = [];
    render(
      <PreviewPane
        source={{ ...source, statementLatex: texto }}
        onPick={(field, offset) => picks.push([field, offset])}
      />,
    );

    const segundo = [...document.querySelectorAll(".lbb-pv-src")].find(
      (element) => element.textContent === "Segundo parágrafo.",
    );
    fireEvent.click(segundo!);
    expect(picks).toEqual([["statement", 21]]);
  });
});
