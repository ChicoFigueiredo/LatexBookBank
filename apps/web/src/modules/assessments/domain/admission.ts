/**
 * Quando uma questão pode entrar numa prova.
 *
 * Duas recusas, e elas significam coisas diferentes para quem monta a prova:
 *
 * - **de outra biblioteca** (#177) é engano, e caro: `AssessmentItem → Question` é
 *   `onDelete: Restrict`, então a prova da biblioteca A passaria a travar a exclusão de uma questão
 *   da B — e quem tenta apagar não tem como descobrir por quê, porque a prova que segura não
 *   aparece em lugar nenhum do acervo dele;
 * - **na lixeira** (#263) é estado: a aba aberta antes da exclusão ainda oferece o botão, e a prova
 *   sairia impressa com a questão que a pessoa excluiu.
 *
 * A regra morava no adaptador Prisma e só podia ser testada contra o banco (STM-04). O adaptador
 * continua respondendo os fatos — numa consulta só, para não ler dois estados diferentes —; quem
 * decide é esta função.
 */

/** O que o acervo sabe da questão, visto de uma prova. */
export type QuestionStanding =
  | { readonly kind: "foreign" }
  | {
      readonly kind: "own";
      readonly inTrash: boolean;
      /** O nó é filho de outra questão: é subquestão (ADR 0012), e a prova leva o pai. */
      readonly isSubquestion?: boolean;
    };

export type AdmissionRefusal = "foreign" | "in_trash" | "subquestion";

export function admissionRefusal(standing: QuestionStanding): AdmissionRefusal | null {
  if (standing.kind === "foreign") return "foreign";
  if (standing.inTrash) return "in_trash";
  // A subquestão avulsa não entra: escolhe-se a questão-pai, que leva as filhas (ADR 0012).
  return standing.isSubquestion === true ? "subquestion" : null;
}
