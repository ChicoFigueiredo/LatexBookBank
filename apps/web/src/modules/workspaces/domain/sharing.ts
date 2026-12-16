/**
 * Os erros de compartilhar livros e incluir bibliotecas (ADR 0024).
 *
 * Todos são pedidos certos que o **estado** recusa — 409 na borda —, salvo o "não existe".
 */

/** O livro pedido não existe. Mesmo código de "livro não existe" das outras rotas (404). */
export class SharedBookNotFoundError extends Error {
  constructor(readonly id: string) {
    super(`Livro ${id} não existe.`);
    this.name = "SharedBookNotFoundError";
  }
}

/** Compartilhar um livro com a própria biblioteca de origem: ele já está lá. */
export class ShareWithOriginError extends Error {
  constructor(readonly publicationTitle: string) {
    super(`“${publicationTitle}” já é desta biblioteca: ela é a de origem do livro.`);
    this.name = "ShareWithOriginError";
  }
}

/** Trocar a origem para uma biblioteca com que o livro não é compartilhado. */
export class NotSharedWithError extends Error {
  constructor(readonly publicationTitle: string) {
    super(
      `“${publicationTitle}” só pode passar a ter como origem uma biblioteca com que já é compartilhado.`,
    );
    this.name = "NotSharedWithError";
  }
}

/** Incluir uma biblioteca que já alcança a que inclui — ou a si mesma. */
export class InclusionLoopError extends Error {
  constructor(
    readonly parentName: string,
    readonly childName: string,
  ) {
    super(
      parentName === childName
        ? `Uma biblioteca não pode incluir a si mesma.`
        : `“${childName}” já mostra “${parentName}”; incluí-la faria um laço.`,
    );
    this.name = "InclusionLoopError";
  }
}

/** O livro que se quer trazer como origem colide, pelo id do legado, com um da biblioteca nova. */
export class OriginLegacyCollisionError extends Error {
  constructor(readonly publicationTitle: string) {
    super(
      `A biblioteca de destino já tem um livro com o mesmo identificador do legado que “${publicationTitle}”.`,
    );
    this.name = "OriginLegacyCollisionError";
  }
}

/**
 * Apagar uma biblioteca que é a origem de livros compartilhados: eles sumiriam de onde aparecem.
 * A lista vai junto para a tela oferecer a troca de origem livro a livro.
 */
export class LibraryHasSharedBooksError extends Error {
  constructor(
    readonly libraryName: string,
    readonly books: readonly { readonly id: string; readonly title: string }[],
  ) {
    super(
      `“${libraryName}” é a origem de ${books.length === 1 ? "um livro compartilhado" : `${books.length} livros compartilhados`} com outras bibliotecas. ` +
        `Troque a origem deles ou deixe de compartilhá-los antes de excluir.`,
    );
    this.name = "LibraryHasSharedBooksError";
  }
}

/**
 * Apagar uma biblioteca cujas questões estão em provas de **outras** bibliotecas: a prova trava a
 * exclusão da questão (`AssessmentItem` é `RESTRICT`), e quem apaga não vê essa prova daqui.
 */
export class LibraryInForeignAssessmentsError extends Error {
  constructor(
    readonly libraryName: string,
    readonly assessments: readonly { readonly id: string; readonly title: string }[],
  ) {
    super(
      `Questões de “${libraryName}” estão em ${assessments.length === 1 ? "uma prova" : `${assessments.length} provas`} de outras bibliotecas. ` +
        `Tire-as dessas provas antes de excluir.`,
    );
    this.name = "LibraryInForeignAssessmentsError";
  }
}
