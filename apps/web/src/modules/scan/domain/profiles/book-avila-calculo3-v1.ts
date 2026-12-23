import type { CaptureProfile } from "../capture-profile";
import type { AvilaLayout } from "./avila-calculo-layout";
import layoutJson from "./avila-calculo3-layout.json";
import { avilaAbertura, avilaItems, CONTAINS } from "./book-avila-calculo-v1";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-avila-calculo3-v1` — *Cálculo das funções de múltiplas variáveis*, vol. 3 (Geraldo Ávila), PDF só imagem reconhecido pelo OCR.
 *
 * Mesma estrutura, chaves e leitura do vol. 1 (`book-avila-calculo-v1`): só muda a planta de página (`avila-calculo3-layout.json`), que aqui sai das palavras da
 * camada de OCR (`scripts/avila-layout/gen3.py`: o livro é composto limpo, com os números em negrito) e das correções conferidas na imagem (`marcas3.py`).
 * As respostas ("Respostas e sugestões") são o perfil `book-avila-calculo3-respostas-v1`.
 */
export const AVILA3_LAYOUT = layoutJson as unknown as AvilaLayout;

export const bookAvilaCalculo3V1: CaptureProfile = {
  id: "book-avila-calculo3-v1",
  version: 1,
  label: "Ávila — Cálculo das funções de múltiplas variáveis, vol. 3",
  documentKind: "BOOK",
  description:
    'Cálculo (Geraldo Ávila, vol. 3), só imagem, reconhecido pelo OCR: capítulos, a lista "Exercícios" de cada seção e os exercícios numerados dentro dela, com a instrução do intervalo e a figura; cada exercício vai à visão. As respostas são o perfil `book-avila-calculo3-respostas-v1`.',
  kinds: ["CHAPTER", "EXERCISE_GROUP", "EXERCISE", "FIGURE"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.8 },

  score(sample) {
    const found = sample.filter((page) => AVILA3_LAYOUT.lists.some((list) => avilaAbertura(page, list))).length;
    const title = sample.some((page) => page.pageNumber <= 3 && page.lines.some((line) => /m[úu]ltiplas\s+vari[áa]veis/i.test(line.text)));
    const score = found > 0 ? Math.min(1, 0.5 + 0.25 * found) : title ? 0.4 : 0;
    return { score, evidence: `${found} aberturas de lista "Exercícios" na planta do vol. 3 em ${Math.max(1, sample.length)} páginas` };
  },

  classifyLine: () => null,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),
  buildItems: (pages) => avilaItems(AVILA3_LAYOUT, pages),

  buildSemanticPrompt: (input) => semanticPrompt(input, 'O documento é o Cálculo vol. 3 de Geraldo Ávila: capítulos, listas "Exercícios" por seção ("4.2") com os exercícios numerados dentro da seção.'),
};
