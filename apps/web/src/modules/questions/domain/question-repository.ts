import type { QuestionStatus, QuestionType } from "@modules/questions/domain/question-type";

/**
 * Porta do agregado `Question`.
 *
 * O agregado é a questão **com** suas alternativas: elas não existem sozinhas, e o gabarito só
 * faz sentido no conjunto. Salvar uma alternativa sem passar pela questão permitiria deixar duas
 * corretas sem que ninguém validasse — a inconsistência que a spec §8.5 mais teme.
 */

/** Campos que a edição pode tocar. Deliberadamente uma lista, não `Partial<Question>`. */
export interface QuestionEdit {
  readonly statementLatex?: string;
  readonly solutionLatex?: string;
  /** A resposta final, sem o caminho (CONTEXT.md, *Resposta*). */
  readonly answerLatex?: string;
  readonly complementLatex?: string;
  readonly nickname?: string | null;
  /**
   * O tipo, que pode mudar depois da criação.
   *
   * Trocar **não apaga nada**: a discursiva esconde a aba de alternativas em vez de excluí-las, e
   * voltar atrás devolve tudo. Uma incoerência que a troca cria — três corretas numa questão de
   * resposta única — vira erro de validação, e não recusa aqui: a pessoa vê o que ficou errado em
   * vez de levar um "não" sem explicação.
   */
  readonly type?: QuestionType;

  /**
   * Conferir: `READY` tira a questão de *a revisar* (D40). Pelo mesmo caminho e pela mesma versão
   * do texto — conferir uma versão velha seria aprovar o que a pessoa não viu.
   */
  readonly status?: QuestionStatus;

  /**
   * Os metadados entram **pelo mesmo caminho** que o texto.
   *
   * Não por comodidade: eles vivem na mesma linha, e um segundo caminho de escrita teria o
   * próprio `updatedAt` a comparar — quer dizer, duas versões da mesma questão brigando. A
   * concorrência otimista só protege quem passa por ela.
   *
   * O que chega aqui já foi normalizado por `normalizeMetadata`. Esta porta não valida; ela grava.
   */
  readonly difficulty?: number;
  readonly year?: number | null;
  readonly board?: string | null;
  readonly institution?: string | null;
  readonly role?: string | null;
  readonly roleLevel?: string | null;
  readonly publisher?: string | null;
  readonly videoUrl?: string | null;

  /** A estrutura de subquestões (ADR 0012), pelo mesmo caminho e pela mesma versão. */
  readonly instructionsLatex?: string;
  readonly shuffleSubquestions?: boolean;
  readonly boundToParent?: boolean;
}

export interface QuestionSnapshot {
  readonly id: string;
  /** No snapshot porque é contra ele que "mudou alguma coisa?" é respondido — a troca inclusive. */
  readonly type: QuestionType;
  readonly statementLatex: string;
  readonly solutionLatex: string;
  readonly answerLatex: string;
  readonly complementLatex: string;
  readonly nickname: string | null;
  readonly status?: QuestionStatus;

  // Os metadados vêm no snapshot porque é contra ele que "mudou alguma coisa?" é respondido. Sem
  // eles aqui, todo salvamento de metadado pareceria uma edição — inclusive o que não mudou nada.
  readonly difficulty: number;
  readonly year: number | null;
  readonly board: string | null;
  readonly institution: string | null;
  readonly role: string | null;
  readonly roleLevel: string | null;
  readonly publisher: string | null;
  readonly videoUrl: string | null;
  readonly instructionsLatex: string;
  readonly shuffleSubquestions: boolean;
  readonly boundToParent: boolean;
  /**
   * Carimbo de versão. É `Date` e não número de revisão porque o Prisma já mantém `@updatedAt`
   * em toda linha — inventar um contador seria uma segunda fonte de verdade para a mesma coisa.
   */
  readonly updatedAt: Date;
}

export interface QuestionRepository {
  findById(questionId: string): Promise<QuestionSnapshot | null>;

  /**
   * Grava **somente se** `updatedAt` no banco ainda for `expectedUpdatedAt`.
   *
   * Devolve o snapshot novo quando gravou, e `null` quando a linha mudou desde a leitura. O
   * `null` é deliberado: quem chama precisa decidir o que fazer com o conflito, e uma exceção
   * lançada daqui esconderia a decisão dentro da infraestrutura.
   *
   * A comparação acontece **na cláusula do UPDATE**, não em código: ler, comparar e gravar em
   * três passos deixa uma janela entre a leitura e a escrita, que é exatamente o que a
   * concorrência otimista existe para fechar.
   */
  updateIfUnchanged(
    questionId: string,
    expectedUpdatedAt: Date,
    edit: QuestionEdit,
  ): Promise<QuestionSnapshot | null>;
}
