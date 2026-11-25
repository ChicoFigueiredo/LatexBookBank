import { buildTree, type TreeNode } from "@modules/document-tree/domain/build-tree";
import type {
  DocumentTreeRepository,
  TreeNodeRecord,
} from "@modules/document-tree/domain/document-tree-repository";
import { isQuestionType, optionLabelAt, type QuestionType } from "@modules/questions/domain/question-type";
import { nodeKindLabel, type NodeKind } from "@modules/document-tree/domain/node-kind";
import {
  inferLabelStyle,
  projectLabel,
} from "@modules/questions/domain/subquestion-label";
import { isToReview } from "@modules/questions/domain/to-review";
import { isBodyToReview } from "@modules/document-tree/domain/node-body";
import {
  hasProblem,
  statusFor,
  type NodeStatusId,
} from "@modules/document-tree/domain/node-status";

/**
 * Use case: montar a árvore de uma publicação para exibição.
 *
 * Devolve **DTOs**, nunca entidades do Prisma (auditoria §40). A diferença não é cerimônia:
 * a linha do Prisma carrega `createdAt`, `legacyId`, `publicationId` e o formato de coluna do
 * motor em uso. Entregar isso ao React vazaria o schema para a camada de apresentação e faria
 * a troca de motor da Fase 6.5 aparecer na UI.
 */

export interface OptionDto {
  readonly id: string;
  /** Letra **calculada da ordem**, nunca lida do banco (spec §8.5). */
  readonly label: string;
  readonly statementLatex: string;
  readonly isCorrect: boolean;
}

export interface QuestionDto {
  readonly id: string;
  /**
   * O vocabulário fechado, não `string`.
   *
   * O adaptador já valida (`isQuestionType` na leitura de validação), e a tela precisa do tipo
   * para decidir se o gabarito é exclusivo e se há aba de alternativas. Declarar `string` obrigava
   * a tela a fazer o cast — e um cast é onde um tipo novo passa sem ninguém notar.
   */
  readonly type: QuestionType;
  /**
   * Token de concorrência otimista, não um timestamp de auditoria.
   *
   * O DTO não expõe `createdAt`/`updatedAt` de propósito (auditoria §40) — são colunas, e vazá-las
   * amarraria a apresentação ao schema. Este campo é diferente: o cliente **precisa** devolvê-lo
   * ao salvar, ou não há como recusar uma sobrescrita (spec §42). O nome diz para que serve.
   */
  readonly version: string;
  readonly statementLatex: string;
  readonly solutionLatex: string;
  /** A resposta final, sem o caminho (CONTEXT.md, *Resposta*). */
  readonly answerLatex: string;
  readonly complementLatex: string;
  readonly difficultyLabel: string;
  readonly source: string | null;
  readonly options: readonly OptionDto[];
  /**
   * Tags aplicadas, só os nomes.
   *
   * Nome e não id: o DTO é o que a árvore desenha e filtra, e um id seria uma segunda consulta
   * para descobrir o que mostrar. A identidade importa na hora de aplicar ou remover — e aí a
   * tela pede a lista de tags do workspace, que já vem com id.
   */
  readonly tags: readonly string[];
}

export interface TreeNodeDto {
  readonly id: string;
  /**
   * O vocabulário fechado, não `string`.
   *
   * Era `string` porque a coluna é `String` no banco — mas a validação já acontece no adaptador
   * (`isNodeKind`), então o que chega aqui **é** um `NodeKind`. Declarar `string` obrigava a tela
   * a fazer o cast que a validação já tinha dispensado, e um cast é onde um tipo novo passa sem
   * ninguém notar.
   */
  readonly kind: NodeKind;
  readonly title: string;
  readonly originalLabel: string | null;
  readonly depth: number;
  readonly question: QuestionDto | null;
  /**
   * O estado a mostrar no nó, já decidido (§4.1).
   *
   * Decidido aqui e não na tela: a `Tree` tem **um** slot de status, e escolher qual dos estados
   * verdadeiros aparece é decisão de produto. `null` quando não há nada que valha um indicador —
   * uma árvore em que todo nó tem selo é uma árvore em que nenhum selo chama atenção.
   */
  readonly status: NodeStatusId | null;
  /** `true` quando o nó entra num filtro de "com problema", **independente** do selo escolhido. */
  readonly hasProblem: boolean;
  /** Questão, ou corpo de nó, que uma máquina escreveu e ninguém conferiu (D40, #252). */
  readonly toReview: boolean;
  /**
   * O rótulo da subquestão — `a)`, `II.`, `1.` —, **projeção da ordem** entre as irmãs (ADR 0012).
   * `null` quando o nó não é filho de uma questão. Não é o `originalLabel`: esse é o que o livro
   * imprimiu, e só serve para descobrir o estilo.
   */
  readonly subquestionLabel: string | null;
  /** Quantas subquestões diretas o nó tem. Zero na maioria; é o que faz a questão virar pai. */
  readonly subquestionCount: number;
}

const DIFFICULTY_LABELS: Readonly<Record<number, string>> = {
  0: "Muito Fácil",
  2: "Fácil",
  5: "Médio",
  7: "Difícil",
  10: "Muito Difícil",
};

export async function getPublicationTree(
  repository: DocumentTreeRepository,
  publicationId: string,
): Promise<readonly TreeNodeDto[]> {
  const records = await repository.listByPublication(publicationId);
  return flatten(buildTree(records));
}

/** Achata de novo para exibição, agora com `depth` — a UI indenta sem recursão própria. */
function flatten(nodes: readonly TreeNode<TreeNodeRecord>[]): readonly TreeNodeDto[] {
  const out: TreeNodeDto[] = [];
  const subquestionLabels = labelSubquestions(nodes);

  const visit = (entries: readonly TreeNode<TreeNodeRecord>[]): void => {
    for (const entry of entries) {
      out.push(toDto(entry, subquestionLabels.get(entry.node.id) ?? null));
      visit(entry.children);
    }
  };

  visit(nodes);
  return out;
}

/**
 * O rótulo de cada subquestão: o filho de uma questão que também é questão.
 *
 * O estilo vem do **conjunto** das irmãs (`inferLabelStyle` sobre os `originalLabel`), e a posição
 * é a ordem em que a árvore as entrega. Quem reordena as filhas não renomeia nenhuma.
 */
function labelSubquestions(
  roots: readonly TreeNode<TreeNodeRecord>[],
): ReadonlyMap<string, string> {
  const labels = new Map<string, string>();

  const visit = (entry: TreeNode<TreeNodeRecord>): void => {
    if (entry.node.kind === "QUESTION") {
      const children = entry.children.filter((child) => child.node.kind === "QUESTION");
      const style = inferLabelStyle(children.map((child) => child.node.originalLabel));
      children.forEach((child, index) => labels.set(child.node.id, projectLabel(index, style)));
    }
    entry.children.forEach(visit);
  };

  roots.forEach(visit);
  return labels;
}

/** O começo do enunciado sem o LaTeX que atrapalha a leitura de uma linha curta. */
export function statementExcerpt(statement: string): string {
  const plain = statement
    // A figura vira "[figura]": a subquestão que é só figura saía "[H] [width=0.26 ]fi…".
    .replace(/\\includegraphics\s*(?:\[[^\]]*\])?\s*\{[^}]*\}/g, " \u0002 ")
    .replace(/\\begin\s*\{figure\*?\}\s*(?:\[[^\]]*\])?/g, " ")
    .replace(/\\(?:centering|caption\s*\{[^}]*\}|label\s*\{[^}]*\})/g, " ")
    // Antes de apagar os comandos, os que mudam o sentido viram texto: sem isso "\frac{1}{2} <
    // \frac{3}{4}" saía "12 < 34" e "2 \mid 4" saía "2 4" na linha da árvore.
    .replace(/\\begin\s*\{cases\*?\}/g, "\u0001 ")
    .replace(/\\(?:begin|end)\s*\{[^}]*\}(?:\{[^}]*\})?/g, "")
    .replace(/\\text\s*\{([^{}]*)\}/g, "$1")
    .replace(/\s*\\\\\s*/g, "; ")
    .replace(/&/g, " ")
    .replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "$1/$2")
    .replace(/\\sqrt\s*\{([^{}]*)\}/g, "√$1")
    .replace(/\\(mid|vert)\b/g, "|")
    .replace(/\\nmid\b/g, "∤")
    .replace(/\\cdot\b/g, "·")
    .replace(/\\times\b/g, "×")
    .replace(/\\(leq|le)\b/g, "≤")
    .replace(/\\(geq|ge)\b/g, "≥")
    .replace(/\\(neq|ne)\b/g, "≠")
    .replace(/\\in\b/g, "∈")
    .replace(/\\notin\b/g, "∉")
    .replace(/\\[a-zA-Z]+\s*/g, " ")
    .replace(/[{}$\\]/g, "")
    .replace(/\u0001/g, "{")
    .replace(/\u0002/g, "[figura]")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > 60 ? `${plain.slice(0, 57)}…` : plain;
}

/**
 * Como o nó se chama na árvore.
 *
 * A ordem é a do que identifica melhor: título dado, rótulo original do livro, **e então o começo
 * do enunciado**. O trecho do enunciado entrou porque uma questão recém-criada não tem nenhum dos
 * dois primeiros, e uma linha "Sem título" ao lado de outras cinco iguais não identifica nada —
 * era o resultado de criar cinco questões seguidas, que é justamente o uso normal.
 *
 * "Questão nova" só quando nem enunciado existe: é o estado que dura os segundos entre criar e
 * escrever, e ali "sem título" seria uma constatação inútil.
 */
function titleFor(node: TreeNodeRecord): string {
  // O exemplo mostra as duas coisas (D56): o rótulo do livro, que é como se fala dele ("o
  // Exemplo 12"), e o começo do texto, que é o que distingue um dos 107 dos outros 106.
  if (node.kind === "EXAMPLE") {
    const label = node.originalLabel ? `Exemplo ${node.originalLabel}` : "Exemplo";
    return node.title ? `${label} — ${node.title}` : label;
  }

  if (node.title) return node.title;
  // Pelo tipo: o item de teoria "1." do Fundamentos aparecia como "Questão 1" (D76).
  if (node.originalLabel) return `${nodeKindLabel(node.kind)} ${node.originalLabel}`;

  // O LaTeX cru viraria "\\textbf{Calcule" na árvore. Isto não é renderização — é uma limpeza
  // do que atrapalha a leitura de uma linha de 30 caracteres.
  const excerpt = statementExcerpt(node.question?.statementLatex ?? "");
  if (excerpt !== "") return excerpt;

  return node.question ? "Questão nova" : "Sem título";
}

const toDto = (entry: TreeNode<TreeNodeRecord>, subquestionLabel: string | null): TreeNodeDto => {
  const { node, depth } = entry;

  // Nó estrutural não tem estado a mostrar: um capítulo com selo de validação seria ruído.
  const facts = node.question
    ? {
        validationStatus: node.question.validationStatus,
        lastRenderState: node.question.renderJobs[0]?.state ?? null,
      }
    : {};

  return {
    id: node.id,
    kind: node.kind,
    // A subquestão se chama pela letra que a ordem lhe dá, e não "Questão 3": é uma parte da
    // questão-pai, e "Questão" na linha da filha a faria parecer outra questão do livro.
    title:
      subquestionLabel === null
        ? titleFor(node)
        : `${subquestionLabel} ${
            node.title || statementExcerpt(node.question?.statementLatex ?? "") || "Subquestão nova"
          }`,
    originalLabel: node.originalLabel,
    depth,
    question: node.question
      ? {
          id: node.question.id,
          // Tipo fora do vocabulário vira discursiva **na apresentação**: a questão continua no
          // acervo com o tipo que tem, e a tela mostra a forma mais simples em vez de quebrar a
          // árvore inteira. Quem trata o caso de verdade é a validação, que responde
          // "não sei avaliar" em vez de "está errado".
          type: isQuestionType(node.question.type) ? node.question.type : "DISCURSIVE",
          version: node.question.updatedAt.toISOString(),
          statementLatex: node.question.statementLatex,
          solutionLatex: node.question.solutionLatex,
          answerLatex: node.question.answerLatex,
          complementLatex: node.question.complementLatex,
          difficultyLabel: DIFFICULTY_LABELS[node.question.difficulty] ?? "—",
          source: [node.question.board, node.question.year].filter(Boolean).join(" · ") || null,
          tags: node.question.tags.map((link) => link.tag.name),
          options: node.question.options.map((option, index) => ({
            id: option.id,
            label: optionLabelAt(index),
            statementLatex: option.statementLatex,
            isCorrect: option.isCorrect,
          })),
        }
      : null,
    subquestionLabel,
    // Só a questão tem subquestões: as questões de um capítulo são filhas dele, não partes dele.
    subquestionCount:
      node.kind === "QUESTION"
        ? entry.children.filter((child) => child.node.kind === "QUESTION").length
        : 0,
    status: node.question ? statusFor(facts) : null,
    hasProblem: node.question ? hasProblem(facts) : false,
    // O nó sem questão também: o exemplo e a teoria que a aprovação do scan escreveu (#252).
    toReview: node.question
      ? isToReview({
          status: node.question.status ?? "READY",
          anchorMethod: node.question.sourceAnchor?.extractionMethod ?? null,
        })
      : node.body
        ? isBodyToReview(node.body)
        : false,
  };
};
