import { expect, test, type Page } from "@playwright/test";

/**
 * **Subquestões** (ADR 0012): a filha é um nó `QUESTION` sob a questão-pai.
 *
 * Dois caminhos que só quebram com clique: o gesto "Adicionar → Subquestão" no editor (árvore e
 * cabeçalho mostram a letra projetada da ordem) e a tela da avaliação (a livre se desmarca, a
 * presa vem marcada e travada, e a variante tem a chave de embaralhar subquestões).
 */

interface Criada {
  readonly nodeId: string;
  readonly questionId: string;
}

async function livro(page: Page, marca: string) {
  const biblioteca = await page.request.post("/api/libraries", {
    data: { name: `Acervo subquestões ${marca}` },
  });
  expect(biblioteca.ok()).toBeTruthy();
  const { library } = (await biblioteca.json()) as { library: { id: string } };

  const criado = await page.request.post(`/api/libraries/${library.id}/publications`, {
    data: { title: `Livro subquestões ${marca}` },
  });
  expect(criado.ok()).toBeTruthy();
  const { publication } = (await criado.json()) as { publication: { id: string } };

  return { libraryId: library.id, publicationId: publication.id };
}

async function criarQuestao(
  page: Page,
  publicationId: string,
  type: "DISCURSIVE" | "MULTIPLE_CHOICE",
  parentId: string | null,
): Promise<Criada> {
  const resposta = await page.request.post(`/api/publications/${publicationId}/questions`, {
    data: { type, placement: { kind: "lastChild", parentId } },
  });
  expect(resposta.ok(), "não deu para criar a questão").toBeTruthy();
  return (await resposta.json()) as Criada;
}

test("Adicionar → Subquestão cria a filha, e a árvore e o cabeçalho mostram a letra", async ({
  page,
}) => {
  const { publicationId } = await livro(page, `${Date.now()}`);
  const pai = await criarQuestao(page, publicationId, "DISCURSIVE", null);

  await page.goto(`/publications/${publicationId}/editor?node=${pai.nodeId}`);
  await expect(page.getByRole("group", { name: /Editor LaTeX/ })).toBeVisible();

  await test.step("sem subquestão ainda, o cabeçalho é o da questão", async () => {
    await expect(page.getByRole("tree").getByRole("treeitem")).toHaveCount(1);
  });

  await test.step("o item do menu cria a filha da questão selecionada", async () => {
    await page.getByRole("button", { name: "Adicionar", exact: true }).click();
    const menu = page.getByRole("menu", { name: "Adicionar ao livro" });
    await menu.getByRole("menuitem", { name: /Subquestão/ }).click();

    // Duas linhas: a questão e a filha, que a árvore abre sozinha para mostrar a selecionada.
    await expect(page.getByRole("tree").getByRole("treeitem")).toHaveCount(2);
    await expect(page.getByRole("tree").getByRole("treeitem").last()).toContainText("a)");
  });

  await test.step("o cabeçalho diz de quem é a parte: Questão › a)", async () => {
    const titulo = page.getByRole("heading", { level: 1 });
    await expect(titulo).toContainText("›");
    await expect(titulo).toContainText("a)");
    await expect(page.getByText("Subquestão", { exact: true }).first()).toBeVisible();
  });

  await test.step("e a filha está no banco, sob o pai", async () => {
    const arvore = await page.request.get(`/api/publications/${publicationId}/tree`);
    const { nodes } = (await arvore.json()) as {
      nodes: readonly { id: string; depth: number; question: { id: string } | null }[];
    };
    const filha = nodes.at(-1);
    expect(filha?.question).not.toBeNull();
    expect(filha?.id).not.toBe(pai.nodeId);
    expect(filha?.depth).toBe((nodes.find((n) => n.id === pai.nodeId)?.depth ?? 0) + 1);
  });
});

test("na avaliação a livre se desmarca, a presa vem travada, e a variante embaralha subquestões", async ({
  page,
}) => {
  const { libraryId, publicationId } = await livro(page, `${Date.now()}`);

  const pai = await criarQuestao(page, publicationId, "DISCURSIVE", null);
  const presa = await criarQuestao(page, publicationId, "DISCURSIVE", pai.nodeId);
  await criarQuestao(page, publicationId, "DISCURSIVE", pai.nodeId);

  await test.step("a segunda filha vira presa (as alternativas a citariam)", async () => {
    const arvore = await page.request.get(`/api/publications/${publicationId}/tree`);
    const { nodes } = (await arvore.json()) as {
      nodes: readonly { question: { id: string; version: string } | null }[];
    };
    const versao = nodes.find((n) => n.question?.id === presa.questionId)?.question?.version;
    expect(versao).toBeTruthy();

    const marcada = await page.request.patch(
      `/api/publications/${publicationId}/questions/${presa.questionId}`,
      { data: { boundToParent: true, expectedVersion: versao } },
    );
    expect(marcada.ok(), await marcada.text()).toBeTruthy();
  });

  const criada = await page.request.post("/api/assessments", {
    data: { workspaceId: libraryId, title: "Prova com subquestões" },
  });
  expect(criada.ok()).toBeTruthy();
  const { id: assessmentId } = (await criada.json()) as { id: string };

  const entrou = await page.request.post(`/api/assessments/${assessmentId}/questions`, {
    data: { questionId: pai.questionId },
  });
  expect(entrou.ok(), await entrou.text()).toBeTruthy();

  await page.goto(`/avaliacoes/${assessmentId}`);

  const painel = page.getByTestId("subquestoes-do-item");
  await expect(painel).toBeVisible();

  // Duas filhas, duas caixas de inclusão.
  await expect(painel.getByRole("checkbox", { name: /^Incluir / })).toHaveCount(2);

  const incluirPresa = painel.getByRole("checkbox", { name: "Incluir a)" });
  const incluirLivre = painel.getByRole("checkbox", { name: "Incluir b)" });

  await test.step("a presa vem marcada e travada, com o motivo à vista", async () => {
    await expect(incluirPresa).toBeChecked();
    await expect(incluirPresa).toBeDisabled();
    await expect(painel.getByText("presa: entra sempre")).toBeVisible();
  });

  await test.step("a livre vem marcada, e desmarcá-la tira só ela", async () => {
    await expect(incluirLivre).toBeChecked();
    await expect(incluirLivre).toBeEnabled();

    // `click` e não `uncheck`: a caixa é controlada e só muda depois que o servidor responde.
    await incluirLivre.click();
    await expect(incluirLivre).not.toBeChecked();
    await expect(incluirPresa).toBeChecked();
  });

  await test.step("a chave de embaralhar subquestões existe e a variante sai", async () => {
    const chave = page.getByRole("checkbox", { name: "Embaralhar subquestões" });
    await expect(chave).toBeVisible();
    // O padrão é não: a letra do livro é a ordem do livro.
    await expect(chave).not.toBeChecked();
    await chave.click();
    await expect(chave).toBeChecked();

    await page.getByRole("button", { name: /Sortear e gerar/ }).click();
    await expect(page.getByRole("heading", { name: /Variante A/ })).toBeVisible();
  });
});
