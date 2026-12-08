// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Tree, type TreeNode } from "@/design-system";

/**
 * O painel "Árvore" do editor tem ~230 px. Capítulo, seção, subseção e questão precisam mostrar
 * quem é filho de quem sem comer a largura: recuo moderado, linhas-guia como num explorador de
 * arquivos e título truncado com o texto inteiro no tooltip.
 */

afterEach(cleanup);
beforeEach(() => window.localStorage.clear());

const TITULO_LONGO = "Seção com um título bem comprido que não cabe em duzentos e trinta pixels";

const DEEP: readonly TreeNode[] = [
  {
    id: "cap",
    label: "Capítulo",
    children: [
      {
        id: "sec",
        label: TITULO_LONGO,
        children: [
          { id: "q1", label: "Questão 1" },
          { id: "q2", label: "Questão 2" },
        ],
      },
      { id: "sec-2", label: "Outra seção" },
    ],
  },
];

const itemOf = (id: string) =>
  document.querySelector(`[data-node-id="${id}"]`)?.closest("[role=treeitem]") as HTMLElement;

const renderDeep = () =>
  render(<Tree nodes={DEEP} defaultExpanded={["cap", "sec"]} aria-label="Livro" />);

const cssDaArvore = () => document.getElementById("lbb-tree-css")?.textContent ?? "";

describe("Tree — hierarquia legível num painel estreito", () => {
  it("cada nível declara a profundidade: aria-level (base 1) e data-depth (base 0)", () => {
    renderDeep();

    expect(itemOf("cap").getAttribute("aria-level")).toBe("1");
    expect(itemOf("sec").getAttribute("aria-level")).toBe("2");
    expect(itemOf("q1").getAttribute("aria-level")).toBe("3");
    expect(itemOf("cap").getAttribute("data-depth")).toBe("0");
    expect(itemOf("q1").getAttribute("data-depth")).toBe("2");
  });

  it("os filhos ficam num grupo dentro do pai, e cada grupo é um nível mais fundo", () => {
    renderDeep();

    const grupoDoCapitulo = itemOf("cap").querySelector(":scope > ul[role=group]");
    expect(grupoDoCapitulo?.contains(itemOf("sec"))).toBe(true);

    const grupoDaSecao = itemOf("sec").querySelector(":scope > ul[role=group]");
    expect(grupoDaSecao?.contains(itemOf("q1"))).toBe(true);
    expect(grupoDaSecao?.contains(itemOf("q2"))).toBe(true);

    // A raiz não está dentro de grupo nenhum.
    expect(itemOf("cap").closest("ul[role=group]")).toBeNull();
  });

  it("mantém a semântica do treeview: aria-expanded só em quem tem filhos", () => {
    renderDeep();

    expect(itemOf("cap").getAttribute("aria-expanded")).toBe("true");
    expect(itemOf("sec").getAttribute("aria-expanded")).toBe("true");
    expect(itemOf("q1").hasAttribute("aria-expanded")).toBe(false);
    expect(screen.getByRole("tree", { name: "Livro" })).toBeTruthy();
  });

  it("o recuo é moderado: 12 a 14 px por nível", () => {
    renderDeep();

    const recuo = /--lbb-tree-indent:\s*(\d+)px/.exec(cssDaArvore());
    expect(recuo).not.toBeNull();
    expect(Number(recuo?.[1])).toBeGreaterThanOrEqual(12);
    expect(Number(recuo?.[1])).toBeLessThanOrEqual(14);

    // O bug de origem: `.lbb-tree ul{padding:0}` vencia `.lbb-tree-group{padding-left}` por
    // especificidade e os filhos ficavam sem recuo. A regra do grupo precisa ser mais específica.
    expect(cssDaArvore()).toMatch(
      /\.lbb-tree\s+\.lbb-tree-group\{[^}]*padding-left:var\(--lbb-tree-indent\)/,
    );
  });

  it("as linhas-guia saem do CSS dos filhos, na cor de borda do tema", () => {
    renderDeep();
    const css = cssDaArvore();

    // Traço vertical (altura dos filhos) e traço horizontal até cada filho.
    expect(css).toMatch(/\.lbb-tree-group\s*>\s*\.lbb-tree-item::before\{/);
    expect(css).toMatch(/\.lbb-tree-group\s*>\s*\.lbb-tree-item::after\{/);
    expect(css).toMatch(/\.lbb-tree-group\s*>\s*\.lbb-tree-item:last-child::before\{/);

    // Discretas e seguindo o tema claro/escuro: token, nunca cor fixa.
    const regras = css.match(/\.lbb-tree-group\s*>\s*\.lbb-tree-item::(?:before|after)\{[^}]*\}/g) ?? [];
    expect(regras.length).toBeGreaterThanOrEqual(2);
    for (const regra of regras) {
      if (!regra.includes("background")) continue;
      expect(regra).toContain("var(--border-default)");
      expect(regra).not.toMatch(/#[0-9a-f]{3,6}/i);
    }

    // Só os itens de um grupo recebem a guia: a raiz não.
    expect(itemOf("cap").classList.contains("lbb-tree-item")).toBe(true);
    expect(itemOf("sec").parentElement?.classList.contains("lbb-tree-group")).toBe(true);
  });

  it("o título longo é truncado por CSS e aparece inteiro no tooltip", () => {
    renderDeep();

    const rotulo = screen.getByText(TITULO_LONGO);
    expect(rotulo.classList.contains("lbb-tree-label")).toBe(true);
    expect(rotulo.getAttribute("title")).toBe(TITULO_LONGO);
    expect(cssDaArvore()).toMatch(/\.lbb-tree-label\{[^}]*text-overflow:ellipsis/);
  });
});
