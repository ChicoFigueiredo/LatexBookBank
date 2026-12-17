import { escapeLatexText } from "@modules/latex/domain/latex-escape";
import type { AnchorMatch, CaptureProfile, DocumentZone, DraftItem, WalkContext } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import type { ScanKind } from "../proposal";
import { inkFigureGraphics } from "../ink-figures";
import { answerBlockItem, stretchRegions, withVisionAlways } from "./alglin-kit";
import { rekey } from "./estat-kit-morgado-ross";
import { semanticPrompt } from "./semantic-prompt";
import { canon as foldedText } from "./toledo-ocr";

/**
 * `book-toledo-estatistica-v1` e `book-toledo-estatistica-respostas-v1` — *Estatística Básica*, de Geraldo Luciano Toledo e
 * Ivo Izidoro Ovalle (2ª ed., Atlas), PDF **escaneado** de 459 páginas (401 x 558 pt, 150 dpi; a página impressa é a do PDF)
 * com uma camada de OCR antiga: sem nenhum acento e com ~15% de palavras erradas (`toledo-ocr.ts`). A camada serve à
 * estrutura e à geometria; **todo o texto e toda a conta vêm da visão**, no recorte de cada item (como o Boldrini).
 *
 * O livro tem 8 capítulos. O título do capítulo é uma imagem (itálico grande, sem texto na camada): o capítulo abre na
 * seção "N.1" da página (`CHAPTER_TITLES`). Seções "N.M TÍTULO" em maiúsculas (os títulos vêm da tabela `SECTION_TITLES`,
 * porque a camada não tem acento), subseções "N.M.K Título", "Exemplo N:" com a "Solução:" dentro, e no fim do capítulo as
 * listas de exercícios:
 *
 * - capítulos 1 a 6: "EXERCÍCIOS RESOLVIDOS/PROPOSTOS", numerados "N.M." (N é o capítulo), com partes "N.M.K." numeradas
 *   (e o caso "2.10. Assinale a alternativa correta:" com os testes "2.10.1." — vira o grupo `2.10`, um teste por questão);
 * - capítulo 6: "OUTROS EXERCÍCIOS COM SOLUÇÕES" (`6.P`, numeração simples, com a "RESOLUÇÃO DOS EXERCÍCIOS" depois) e
 *   "TESTES PROPOSTOS" (`6.T`);
 * - capítulo 7: "7.11 EXERCÍCIOS PROPOSTOS" (`7.P`) e "TESTES" (`7.T`), numeração simples;
 * - capítulo 8: listas "Exercícios Propostos/Complementares" (`8.P`, `8.Q`…), com a resposta ("RESP.:", "Respostas:") no
 *   próprio exercício (`answerMark: "R."`).
 *
 * As respostas e resoluções do fim do capítulo ("RESPOSTAS DOS EXERCÍCIOS PROPOSTOS", "RESOLUÇÃO DOS EXERCÍCIOS", "SOLUÇÃO DOS
 * TESTES") são do perfil de respostas; aqui elas só fecham a lista e ficam de fora.
 *
 * Chave: `QUESTION:<grupo>:<M>` (rótulo "M.": a aprovação liga a resposta pelo grupo e pelo inteiro do rótulo), `GROUP:<grupo>`,
 * `EXAMPLE:<capítulo>:<n>`, `SECTION:<N.M>`, `SUBSECTION:<N.M.K>`, `CHAPTER:<N>`. O código impresso ("2.5") fica em `metadata.printed`.
 */

export const CHAPTER_TITLES: Readonly<Record<number, string>> = {
  1: "Introdução Geral à Compreensão da Estatística",
  2: "Distribuição de Freqüências",
  3: "Apresentação Gráfica",
  4: "Medidas de Posição",
  5: "Medidas de Dispersão",
  6: "Medidas de Assimetria e Curtose",
  7: "Números-Índices",
  8: "Correlação e Regressão",
};

/** Os títulos das seções, do sumário do livro (a camada não tem acento). */
export const SECTION_TITLES: Readonly<Record<string, string>> = {
  "1.1": "Considerações Gerais",
  "1.2": "Estatística Descritiva e Estatística Indutiva",
  "1.3": "O Estatístico",
  "1.4": "População e Amostra",
  "1.5": "Fenômenos Estatísticos",
  "1.6": "Atributo e Variável",
  "1.7": "Variável Descontínua ou Discreta e Variável Contínua",
  "1.8": "Fases do Método Estatístico (Estatística Descritiva)",
  "1.9": "As Séries Estatísticas",
  "1.10": "Proporção, Razão e Porcentagem",
  "1.11": "Arredondamento de Números",
  "1.12": "Somatório",
  "2.1": "Dados Brutos",
  "2.2": "Rol",
  "2.3": "Tabela de Freqüências",
  "2.4": "Elementos de uma Distribuição de Freqüências",
  "2.5": "Tipos de Freqüências",
  "2.6": "Roteiro para a Elaboração de uma Tabela de Freqüências com Dados Agrupados em Classes",
  "3.1": "Classificação dos Gráficos segundo a Forma",
  "3.2": "Classificação dos Gráficos segundo o Objetivo (Uso)",
  "4.1": "Introdução",
  "4.2": "Média",
  "4.3": "Moda",
  "4.4": "Mediana",
  "4.5": "Considerações Adicionais sobre a Média Aritmética, a Moda e a Mediana",
  "4.6": "Quartis – Decis – Percentis (ou Centis)",
  "5.1": "Introdução",
  "5.2": "Medidas de Dispersão Absoluta",
  "5.3": "Medidas de Dispersão Relativa",
  "6.1": "Introdução",
  "6.2": "Momentos",
  "6.3": "Medidas de Assimetria ou de Enviesamento",
  "6.4": "Medidas de Curtose",
  "7.1": "Introdução",
  "7.2": "Conceito de Relativo",
  "7.3": "Critérios (Testes) de Avaliação de Adequação da Fórmula de um Índice",
  "7.4": "Elos de Relativo e Relativo em Cadeia",
  "7.5": "Empregos de Médias Simples e Índice Agregativo Simples",
  "7.6": "Emprego de Índices Agregativos Ponderados",
  "7.7": "Construção de Séries de Números-Índices – Mudança de Base",
  "7.8": "Conceito de Deflator e de Poder Aquisitivo",
  "7.9": "Taxa Real ou Taxa Deflacionada",
  "7.10": "Alguns Índices Especiais",
  "8.1": "Relação entre Variáveis",
  "8.2": "Correlação Linear Simples",
  "8.3": "Análise de Regressão",
};

const bigrams = (text: string): string[] => {
  const letters = text.replace(/[^A-Z]/g, "");
  return Array.from({ length: Math.max(0, letters.length - 1) }, (_, at) => letters.slice(at, at + 2));
};

/** A semelhança (Dice, sobre pares de letras) entre o que o OCR leu e o título do sumário: 0 a 1. */
export function titleSimilarity(read: string, title: string): number {
  const a = bigrams(foldedText(read).toUpperCase());
  const b = bigrams(foldedText(title).toUpperCase());
  if (a.length === 0 || b.length === 0) return 0;
  const left = new Map<string, number>();
  for (const pair of b) left.set(pair, (left.get(pair) ?? 0) + 1);
  let common = 0;
  for (const pair of a) {
    const count = left.get(pair) ?? 0;
    if (count > 0) {
      common += 1;
      left.set(pair, count - 1);
    }
  }
  return (2 * common) / (a.length + b.length);
}

/**
 * O título de uma seção "N.M" que o OCR estragou ("4.1. INTRODU<;:Ao", "5.2. MEDIDAS DE DISPERSAO ABSOLUT A") volta a ser o do
 * sumário quando o código está no sumário e o texto lido se parece bastante com o título dele (e tem o tamanho dele): o título
 * sai em maiúsculas, que é como o livro o imprime. O que não se parece fica como está.
 */
const rescueTitle = (text: string): string => {
  const found = /^(\d)\s?\.\s?(\d{1,2})\s?\.?\s+(\S.{2,100})$/.exec(text);
  if (!found) return text;
  const code = `${found[1]}.${Number.parseInt(found[2]!, 10)}`;
  const title = SECTION_TITLES[code];
  if (title === undefined) return text;
  const body = found[3]!;
  const letters = body.replace(/[^\p{L}]/gu, "");
  if (letters.length > title.length + 12 || titleSimilarity(body, title) < 0.6) return text;
  // O livro imprime a seção em maiúsculas e as tabelas ("2.5. Considere ...") em texto corrido.
  const upper = letters.replace(/[^\p{Lu}]/gu, "").length / Math.max(1, letters.length);
  return upper >= 0.5 ? `${found[1]}.${Number.parseInt(found[2]!, 10)}. ${foldedText(title).toUpperCase()}` : text;
};

/** O texto de uma linha na forma em que a camada reconhece a estrutura (sem acento, com os títulos consertados). */
const canon = (text: string): string => rescueTitle(foldedText(text));

/** A leitura da camada com os títulos de seção conferidos com o sumário (para o teste). */
export const sectionCanon = canon;

/** Os grupos de testes de múltipla escolha que a lista numerada abre ("2.10. Assinale a alternativa correta:" e os "2.10.1."). */
export const MULTIPLE_CHOICE_GROUPS: readonly string[] = ["2.10"];

const TEXT_LABEL = "Texto";
const FRONT_LABEL = "Capa, apresentação e sumário";
const BACK_LABEL = "Referências bibliográficas";

// ---------------------------------------------------------------------------------------------
// O que cada linha é (sobre o texto `canon`: sem acento, com os títulos consertados)
// ---------------------------------------------------------------------------------------------

const SECTION = /^(\d)\s?\.\s?(\d{1,2})\s?\.?\s+(\p{Lu}[\p{L}\d ,.\-–()/:;'"]{3,90})$/u;
const SUBSECTION = /^(\d)\s?\.\s?(\d{1,2})\s?\.\s?(\d{1,2})\s?\.?\s+(\p{L}.{2,110})$/u;
const EXAMPLE = /^Exemplos?\s*(\d{1,3})?\s*[:.]?$/;
const EXERCISES_HEAD = /^(?:(\d)\s?\.\s?(\d{1,2})(?:\s?\.\s?(\d{1,2}))?\.?\s+)?EXERCICIOS(?:\s+(?:RESOLVIDOS|PROPOSTOS|COMPLEMENTARES))?\s*$/i;
const OTHER_HEAD = /^OUTROS EXERCICIOS COM SOLU\S{1,3}ES\s*$/i;
const TESTS_HEAD = /^(?:\d\s?\.\s?\d{1,2}\.?\s+)?TESTES(?:\s+PROPOSTOS)?\s*$/i;
const ANSWERS_HEAD = /^(?:RESPOSTAS?\s+DOS\s+(?:EXERCICIOS|TESTES)(?:\s+PROPOSTOS)?|SOLUCAO\s+DOS\s+(?:EXERCICIOS|TESTES)|RESPOSTAS)\s*$/i;
/** "2.6." sozinho na margem (o rótulo é uma linha à parte, na altura da primeira linha do texto) ou seguido do texto. */
const NUMBERED = /^(\d{1,2})\s?\.\s?(\d{1,3})\s?\.?-?(?:\s+(?=[\p{L}(])|$)/u;
const PART = /^(\d{1,2})\s?\.\s?(\d{1,3})\s?\.\s?(\d{1,2})\s?\.?\s+(\S.*)$/u;
const PLAIN = /^(\d{1,3})\s?[.)]\s+(?=\S)/u;
/** O OCR perde o ponto do número ("2 A tabela abaixo"): vale só se for exatamente o seguinte da lista. */
const PLAIN_NO_DOT = /^(\d{1,3})\s+(?=\p{Lu}(?:\p{Ll}|\s))/u;
const ALTERNATIVE = /^[a-e][.)}]\s/;

const UPPER = (text: string): boolean => {
  const letters = text.replace(/[^\p{L}]/gu, "");
  return letters.length >= 4 && letters.replace(/[^\p{Lu}]/gu, "").length / letters.length >= 0.8;
};

const openOf = (context: WalkContext, kind: ScanKind) => [...context.open].reverse().find((element) => element.kind === kind);
const chapterOf = (context: WalkContext): number => Number.parseInt(openOf(context, "CHAPTER")?.number ?? "0", 10);

const match = (kind: ScanKind, label: string | null, number: string | null, title: string | null, extent: AnchorMatch["extent"], evidence: string, metadata?: AnchorMatch["metadata"], closes?: readonly ScanKind[]): AnchorMatch => ({
  kind,
  label,
  number,
  title,
  extent,
  lines: 1,
  confidence: { pattern: 0.92, typography: 0.85 },
  evidence: [evidence],
  ...(metadata ? { metadata } : {}),
  ...(closes ? { closes } : {}),
});

/** O código do grupo de uma lista de exercícios: "N" (rótulos "N.M"), "N.P", "N.T", "8.Q"… */
/** As quatro listas do capítulo 8, pelo código impresso do título: a numeração recomeça em 1 em cada uma. */
const CHAPTER_8_GROUPS: Readonly<Record<string, string>> = { "8.2.9": "8.P", "8.2.11": "8.Q", "8.3.4": "8.R", "8.3.6": "8.S" };

function groupCode(context: WalkContext, kind: "exercises" | "tests" | "others", printed?: string): { readonly code: string; readonly repeated: boolean } {
  const chapter = chapterOf(context);
  const last = context.lastSibling("EXERCISE_GROUP")?.number ?? null;
  if (kind === "tests") return { code: `${chapter}.T`, repeated: last === `${chapter}.T` };
  if (kind === "others") return { code: `${chapter}.P`, repeated: last === `${chapter}.P` };
  if (chapter <= 6) return { code: String(chapter), repeated: last === String(chapter) };
  if (chapter === 7) return { code: "7.P", repeated: last === "7.P" };
  // Capítulo 8: uma lista por título (a numeração recomeça em 1 em cada uma).
  const known = printed === undefined ? undefined : CHAPTER_8_GROUPS[printed];
  if (known !== undefined) return { code: known, repeated: false };
  const letters = ["P", "Q", "R", "S", "U", "V"];
  const previous = last === null ? -1 : letters.indexOf(last.slice(2));
  return { code: `${chapter}.${letters[previous + 1] ?? "V"}`, repeated: false };
}

/**
 * O rótulo "12." de um exercício da lista de numeração simples, com os defeitos do OCR que se podem desfazer: "I." e "l." do
 * primeiro, "3 8." (o espaço no meio do número), "22 Dados:" (o ponto perdido, só no número que continua a lista) e, nas listas
 * dos capítulos 7 e 8, o número lido errado ("51." no lugar do 57): a ordem da lista diz qual é, e o item vai à revisão.
 * A linha de uma tabela numerada ("10. Sergipe 471.163,3") não é exercício: o enunciado é frase (12 letras ou mais).
 */
export function plainLabel(text: string, before: number, first: boolean, margin: boolean): { readonly n: number; readonly blind: boolean } | null {
  let line = text;
  if (first) line = line.replace(/^[Il|](?=\s?[.)]\s)/, "1");
  line = line.replace(/^(\d)\s(\d)(?=[.)]\s)/, "$1$2");
  const dot = PLAIN.exec(line);
  const dotless = dot === null ? PLAIN_NO_DOT.exec(line) : null;
  const hit = dot ?? dotless;
  if (hit === null || line.slice(hit[0].length).replace(/[^\p{L}]/gu, "").length < 12) return null;
  const n = Number.parseInt(hit[1]!, 10);
  if (dotless !== null) return !first && n > before && n <= before + 3 ? { n, blind: false } : null;
  if (first) return n <= 100 ? { n, blind: false } : null;
  if (n === before + 1 || (n > before && n <= before + 3)) return { n, blind: false };
  return margin ? { n: before + 1, blind: true } : null;
}

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const text = canon(line.text);
  if (text === "") return null;
  const chapter = chapterOf(context);

  // A página que abre o capítulo seguinte com texto antes da seção "N.1" (a introdução do capítulo 3): o texto não é mais das respostas.
  const above = context.peek(-1);
  if ((above === undefined || above.pageNumber !== line.pageNumber) && chapter > 0 && chapter < 8 && context.open.some((element) => element.kind === "NOTE")) {
    const opener = context.doc.lines.some((other) => {
      const found = other.pageNumber === line.pageNumber && other !== line ? SECTION.exec(canon(other.text)) : null;
      return found !== null && UPPER(found[3]!) && Number.parseInt(found[1]!, 10) === chapter + 1 && found[2] === "1";
    });
    if (opener && !ANSWERS_HEAD.test(text)) return match("CONTENT", null, null, null, "paragraph", "texto do alto da página que abre o capítulo seguinte", { preludeOf: String(chapter + 1) });
  }

  // O fim do capítulo: as respostas e as resoluções saem de cena (perfil de respostas).
  if (ANSWERS_HEAD.test(text) && line.x0 > 20) {
    return match("NOTE", null, null, "Respostas", "until-boundary", "título das respostas do fim do capítulo", { role: "respostas" });
  }

  const section = SECTION.exec(text);
  if (section && UPPER(section[3]!)) {
    const n = Number.parseInt(section[1]!, 10);
    const m = Number.parseInt(section[2]!, 10);
    const code = `${n}.${m}`;
    const body = section[3]!.trim();
    if (n >= 1 && n <= 8 && /^EXERCICIOS\b/.test(body)) {
      const { code: group, repeated } = groupCode(context, "exercises", code);
      if (repeated) return match("NOTE", null, null, "Exercícios", "heading", "título repetido da lista de exercícios", { role: "ignorar" });
      return match("EXERCISE_GROUP", group, group, "Exercícios Propostos", "until-boundary", "seção de exercícios", { printed: code });
    }
    if (n >= 1 && n <= 8 && (n === chapter || m === 1)) {
      if (m === 1 && chapter !== n) {
        return match("CHAPTER", `Capítulo ${n}`, String(n), CHAPTER_TITLES[n] ?? null, "heading", `abertura do capítulo ${n}: a seção ${code} (o título do capítulo é imagem)`, { firstSection: code });
      }
      return match("SECTION", code, code, SECTION_TITLES[code] ?? body, "heading", "seção N.M em maiúsculas");
    }
  }

  const exercises = EXERCISES_HEAD.exec(text);
  if (exercises && chapter > 0) {
    const printed = exercises[1] ? `${exercises[1]}.${exercises[2]}${exercises[3] ? `.${exercises[3]}` : ""}` : null;
    const { code, repeated } = groupCode(context, "exercises", printed ?? undefined);
    if (repeated) return match("NOTE", null, null, "Exercícios", "heading", "título repetido da lista de exercícios", { role: "ignorar" });
    return match("EXERCISE_GROUP", code, code, "Exercícios", "until-boundary", "título da lista de exercícios", printed ? { printed } : undefined, ["EXERCISE_GROUP"]);
  }
  if (OTHER_HEAD.test(text) && chapter > 0) {
    const { code } = groupCode(context, "others");
    return match("EXERCISE_GROUP", code, code, "Outros Exercícios com Soluções", "until-boundary", "lista \"Outros exercícios com soluções\"", undefined, ["EXERCISE_GROUP"]);
  }
  if (TESTS_HEAD.test(text) && chapter > 0 && line.size >= 7.2) {
    const { code, repeated } = groupCode(context, "tests");
    if (repeated) return match("NOTE", null, null, "Testes", "heading", "título repetido da lista de testes", { role: "ignorar" });
    return match("EXERCISE_GROUP", code, code, "Testes Propostos", "until-boundary", "lista de testes", undefined, ["EXERCISE_GROUP"]);
  }

  const group = openOf(context, "EXERCISE_GROUP");
  const inAnswers = context.open.some((element) => element.kind === "NOTE" && element.metadata["role"] === "respostas");

  if (group && !inAnswers) {
    const code = group.number ?? "";
    const mc = /^\d+\.\d+$/.test(code);
    const last = context.lastSibling("QUESTION");
    const before = last?.number ? Number.parseInt(last.number, 10) : 0;
    const columnLeft = context.columnLeft;

    // A parte "N.M.K." de um exercício, ou o teste do grupo de múltipla escolha.
    const part = PART.exec(text);
    if (part && Number.parseInt(part[1]!, 10) === chapter) {
      const parent = `${part[1]}.${part[2]}`;
      const k = Number.parseInt(part[3]!, 10);
      if (mc && parent === code) {
        const lastK = last === null ? 0 : before;
        if (k === lastK + 1 || (k > lastK && k <= lastK + 3)) {
          return {
            ...match("QUESTION", `${k}.`, String(k), null, "until-boundary", `teste ${parent}.${k} do grupo de múltipla escolha`, { printed: `${parent}.${k}`, questionType: "DISCURSIVE" }),
            confidence: { pattern: 0.9, continuity: k === lastK + 1 ? 0.97 : 0.7, layout: 0.85 },
          };
        }
      }
      const lastPart = context.lastSibling("ITEM");
      const lastK = lastPart?.number ? Number.parseInt(lastPart.number, 10) : 0;
      // A solução do exercício repete os rótulos "N.M.1.", "N.M.2.": só a primeira volta da lista é parte do enunciado.
      if (!mc && last !== null && last.metadata["printed"] === parent && k > lastK && k <= lastK + 3) {
        return match("ITEM", `${parent}.${k}.`, String(k), null, "until-boundary", `parte ${parent}.${k} do exercício ${parent}`, { printed: `${parent}.${k}` });
      }
    }

    // O exercício "N.M.": o mesmo capítulo, o número que continua a sequência da lista.
    const numbered = mc ? null : NUMBERED.exec(text);
    if (numbered && Number.parseInt(numbered[1]!, 10) === chapter && !PART.test(text)) {
      const m = Number.parseInt(numbered[2]!, 10);
      const printedBefore = last?.metadata["printed"];
      const lastM = typeof printedBefore === "string" ? Number.parseInt(printedBefore.split(".")[1] ?? "0", 10) : 0;
      if (line.x0 <= columnLeft + 40 && (m === lastM + 1 || (m > lastM && m <= lastM + 4) || (last === null && m <= 12))) {
        const printed = `${chapter}.${m}`;
        // "2.10. Assinale a alternativa correta:" seguido dos testes "2.10.1.": a lista de testes é um grupo próprio.
        const next = [context.peek(1), context.peek(2)].map((peeked) => (peeked ? canon(peeked.text) : ""));
        const testsFollow = next.some((candidate) => new RegExp(`^${chapter}\\s?\\.\\s?${m}\\s?\\.\\s?1\\s?\\.?\\s`).test(candidate));
        if (testsFollow) {
          const alternatives = [3, 4, 5, 6].some((offset) => {
            const peeked = context.peek(offset);
            return peeked !== undefined && ALTERNATIVE.test(canon(peeked.text));
          });
          if (alternatives) return match("EXERCISE_GROUP", printed, printed, canon(text).replace(NUMBERED, "").trim() || "Testes", "until-boundary", `exercício ${printed} com testes ${printed}.1…`, { printed }, ["EXERCISE_GROUP"]);
        }
        return {
          ...match("QUESTION", `${m}.`, String(m), null, "until-boundary", `exercício ${printed} da lista ${code}`, { printed, questionType: "DISCURSIVE", ...(chapter === 8 ? { answerMark: "R." } : {}) }),
          confidence: { pattern: 0.9, continuity: m === lastM + 1 ? 0.97 : 0.7, layout: 0.85 },
        };
      }
    }

    // O exercício de numeração simples ("12."): as listas dos capítulos 6 (outros exercícios, testes), 7 e 8.
    const lettered = code.includes(".") && !mc;
    const found = lettered ? plainLabel(text, before, last === null, line.x0 <= columnLeft + 6 && /^(7|8)\./.test(code)) : null;
    if (found && line.x0 <= columnLeft + 30) {
      const { n, blind } = found;
      const first = last === null;
      return {
        ...match("QUESTION", `${n}.`, String(n), null, "until-boundary", first ? `primeiro exercício da lista ${code}` : `exercício ${n} da lista ${code}`, {
          printed: `${code}:${n}`,
          questionType: "DISCURSIVE",
          ...(blind ? { labelMisread: "sim" } : {}),
          ...(chapter === 8 ? { answerMark: "R." } : {}),
        }),
        confidence: { pattern: blind ? 0.6 : 0.85, continuity: blind ? 0.4 : n === before + 1 ? 0.97 : 0.7, layout: 0.85 },
      };
    }
  }

  if (!group || inAnswers) {
    const sub = SUBSECTION.exec(text);
    if (sub && Number.parseInt(sub[1]!, 10) === chapter && !inAnswers && !UPPER(sub[4]!)) {
      const code = `${sub[1]}.${Number.parseInt(sub[2]!, 10)}.${Number.parseInt(sub[3]!, 10)}`;
      // "8.2.9 Exercícios Propostos": a lista do capítulo 8 é um grupo, não uma subseção.
      if (/^EXERCICIOS\b/i.test(sub[4]!.trim())) {
        const { code: groupId } = groupCode(context, "exercises", code);
        return match("EXERCISE_GROUP", groupId, groupId, "Exercícios", "until-boundary", `lista de exercícios ${code}`, { printed: code }, ["EXERCISE_GROUP"]);
      }
      return match("SUBSECTION", code, code, null, "paragraph", "subseção N.M.K");
    }
  } else {
    // Dentro de uma lista, a subseção do capítulo 8 ("8.2.10. Correlação Ordinal") fecha a lista.
    const sub = SUBSECTION.exec(text);
    if (sub && chapter === 8 && !UPPER(sub[4]!)) {
      const code = `${sub[1]}.${Number.parseInt(sub[2]!, 10)}.${Number.parseInt(sub[3]!, 10)}`;
      if (/^EXERCICIOS\b/i.test(sub[4]!.trim())) {
        const { code: groupId } = groupCode(context, "exercises", code);
        return match("EXERCISE_GROUP", groupId, groupId, "Exercícios", "until-boundary", `lista de exercícios ${code}`, { printed: code }, ["EXERCISE_GROUP"]);
      }
      return match("SUBSECTION", code, code, null, "paragraph", "subseção N.M.K", undefined, ["EXERCISE_GROUP"]);
    }
  }

  const example = EXAMPLE.exec(text);
  if (example && !group && chapter > 0 && line.text.trim().length <= 30) {
    const previous = context.lastSibling("EXAMPLE");
    const before = previous?.number ? Number.parseInt(previous.number, 10) : 0;
    const printed = example[1] === undefined ? null : Number.parseInt(example[1], 10);
    const number = printed !== null && Number.isFinite(printed) ? printed : before + 1;
    return match("EXAMPLE", `Exemplo ${number}`, String(number), null, "until-boundary", "Exemplo N:");
  }
  return null;
}

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER", "FIGURE"],
  CHAPTER: ["SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE", "NOTE"],
  SECTION: ["SUBSECTION", "CONTENT", "EXAMPLE", "FIGURE", "EXERCISE_GROUP", "NOTE"],
  SUBSECTION: ["CONTENT", "EXAMPLE", "FIGURE"],
  EXAMPLE: ["FIGURE"],
  EXERCISE_GROUP: ["QUESTION", "FIGURE", "CONTENT", "NOTE"],
  QUESTION: ["ITEM", "FIGURE"],
  ITEM: ["FIGURE"],
  NOTE: ["FIGURE"],
};

// ---------------------------------------------------------------------------------------------
// Zonas
// ---------------------------------------------------------------------------------------------

/** A primeira seção do capítulo 1 em maiúsculas (o sumário lista "1.1. Considerações Gerais, 13" em caixa mista) e o fim do livro. */
export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const zones: DocumentZone[] = [];
  const first = pages[0]?.pageNumber ?? 1;
  const opening = pages.find((page) =>
    page.lines.some((line) => {
      const found = SECTION.exec(canon(line.text));
      return found !== null && found[1] === "1" && found[2] === "1" && UPPER(found[3]!);
    }),
  );
  if (opening && opening.pageNumber > first) zones.push({ label: FRONT_LABEL, from: first, skip: true });
  zones.push({ label: TEXT_LABEL, from: opening?.pageNumber ?? first });
  const back = pages.find((page) => opening !== undefined && page.pageNumber > opening.pageNumber + 300 && page.lines.slice(0, 5).some((line) => /^REFERENCIAS/i.test(canon(line.text))));
  if (back) zones.push({ label: BACK_LABEL, from: back.pageNumber, skip: true });
  return zones;
}

/** O número da página impresso na margem (sozinho, junto à borda) não é texto: sai antes de tudo. */
export function withoutPageNumbers(pages: readonly PageModel[]): readonly PageModel[] {
  return pages.map((page) => {
    const kept = page.lines.filter((line) => !(/^\d{1,3}$/.test(line.text.trim()) && (line.x1 < 48 || line.x0 > page.width - 48)));
    return kept.length === page.lines.length ? page : { ...page, lines: kept };
  });
}

// ---------------------------------------------------------------------------------------------
// Depois do percurso
// ---------------------------------------------------------------------------------------------

const QUESTIONS = new Set<ScanKind>(["QUESTION", "ITEM"]);

/**
 * A caixa de tinta que é TABELA, e não gráfico: o texto de uma tabela se alinha em colunas (três fileiras ou mais com dois ou mais
 * trechos na mesma altura), o de um gráfico (rótulos dos eixos) corre numa coluna e numa fileira só. A tabela é lida pela visão
 * em LaTeX (`tabular`) dentro do item; só o gráfico vira figura recortada.
 */
export function inkIsTable(draft: DraftItem, pages: readonly PageModel[]): boolean {
  const region = draft.regions[0];
  const page = region ? pages.find((candidate) => candidate.pageNumber === region.pageNumber) : undefined;
  if (!region || !page) return false;
  const { x, y, width, height } = region.box;
  const inside = page.lines
    .filter((line) => {
      const cx = ((line.x0 + line.x1) / 2) / page.width;
      const cy = ((line.y0 + line.y1) / 2) / page.height;
      return cx >= x && cx <= x + width && cy >= y && cy <= y + height && line.text.trim() !== "";
    })
    .sort((a, b) => a.y0 - b.y0);
  const rows: number[] = [];
  let band: TextLine[] = [];
  const close = () => {
    if (band.length >= 2 && new Set(band.map((line) => Math.round(line.x0 / 6))).size >= 2) rows.push(band.length);
    band = [];
  };
  for (const line of inside) {
    if (band.length > 0 && Math.abs(line.y0 - band[0]!.y0) > 3) close();
    band.push(line);
  }
  close();
  return rows.length >= 3;
}

/**
 * O texto que vem antes da seção "N.1" na página que abre o capítulo N é a introdução do capítulo: passa a ser dele (e vem logo
 * depois da âncora do capítulo, que é a seção N.1).
 */
function withPreludes(drafts: readonly DraftItem[]): readonly DraftItem[] {
  const out = [...drafts];
  for (const chapter of drafts.filter((draft) => draft.kind === "CHAPTER")) {
    const top = chapter.regions[0]?.box.y ?? 0;
    const moved = out.filter((draft) => draft.pageNumber === chapter.pageNumber && draft.kind === "CONTENT" && draft.parentKey !== chapter.key && (draft.regions[0]?.box.y ?? 1) < top && out.indexOf(draft) < out.indexOf(chapter));
    if (moved.length === 0) continue;
    for (const draft of moved) out.splice(out.indexOf(draft), 1);
    const at = out.indexOf(chapter) + 1;
    out.splice(at, 0, ...moved.map((draft) => ({ ...draft, parentKey: chapter.key })));
  }
  return out;
}

/** O menor gráfico do livro, em fração da página: abaixo disso a tinta é fórmula, sinal ou borrão que a detecção separou do texto. */
const MIN_FIGURE_HEIGHT = 0.08;
const MIN_FIGURE_WIDTH = 0.1;

/**
 * A caixa de tinta que não é gráfico: pequena demais (fórmula, fração, sinal), a imagem do título do capítulo (no alto da página
 * que o abre, acima da seção N.1) ou uma caixa que está dentro de outra figura (os eixos dentro do gráfico).
 */
export function isNoiseFigure(draft: DraftItem, all: readonly DraftItem[]): boolean {
  if (draft.kind !== "FIGURE") return false;
  const box = draft.regions[0]?.box;
  if (!box) return true;
  if (box.height < MIN_FIGURE_HEIGHT || box.width < MIN_FIGURE_WIDTH) return true;
  const opener = all.find((other) => other.kind === "CHAPTER" && other.pageNumber === draft.pageNumber);
  const openerTop = opener?.regions[0]?.box.y;
  if (openerTop !== undefined && box.y + box.height <= openerTop + 0.01) return true;
  return all.some((other) => {
    if (other === draft || other.kind !== "FIGURE" || other.pageNumber !== draft.pageNumber) return false;
    const outer = other.regions[0]?.box;
    if (!outer || outer.width * outer.height <= box.width * box.height) return false;
    const w = Math.min(box.x + box.width, outer.x + outer.width) - Math.max(box.x, outer.x);
    const h = Math.min(box.y + box.height, outer.y + outer.height) - Math.max(box.y, outer.y);
    return w > 0 && h > 0 && (w * h) / (box.width * box.height) >= 0.85;
  });
}

function refine(drafts: readonly DraftItem[], context: { readonly pages: readonly PageModel[] }): readonly DraftItem[] {
  const byKey = new Map(drafts.map((draft) => [draft.key, draft]));
  const dropped = (draft: DraftItem): boolean => {
    let at: DraftItem | undefined = draft;
    while (at) {
      if (at.kind === "NOTE" && (at.metadata["role"] === "respostas" || at.metadata["role"] === "ignorar")) return true;
      at = at.parentKey === null ? undefined : byKey.get(at.parentKey);
    }
    return false;
  };
  const kept = withPreludes(drafts.filter((draft) => !dropped(draft) && !(draft.kind === "FIGURE" && (inkIsTable(draft, context.pages) || isNoiseFigure(draft, drafts)))));
  const keyed = rekey(kept, (draft, parent) => {
    const parentNumber = parent?.number ?? null;
    if (draft.kind === "CHAPTER") return draft.number === null ? null : `CHAPTER:${draft.number}`;
    if (draft.kind === "SECTION") return draft.number === null ? null : `SECTION:${draft.number}`;
    if (draft.kind === "SUBSECTION") return draft.number === null ? null : `SUBSECTION:${draft.number}`;
    if (draft.kind === "EXAMPLE") {
      const chapter = (() => {
        let at: DraftItem | null | undefined = parent;
        while (at && at.kind !== "CHAPTER") at = at.parentKey === null ? null : byKey.get(at.parentKey);
        return at?.number ?? "0";
      })();
      return draft.number === null ? null : `EXAMPLE:${chapter}:${draft.number}`;
    }
    if (draft.kind === "EXERCISE_GROUP") return draft.number === null ? null : `GROUP:${draft.number}`;
    if (draft.kind === "QUESTION") return parentNumber !== null && draft.number !== null ? `QUESTION:${parentNumber}:${draft.number}` : null;
    if (draft.kind === "ITEM") return parent !== null && draft.number !== null ? `${parent.key}.${draft.number}` : null;
    return null;
  });
  const stretched = stretchRegions(keyed, context.pages, new Set(["QUESTION", "ITEM", "EXAMPLE", "CONTENT"]));
  return stretched.map((draft) => {
    // Os títulos e as figuras não vão à visão (a lista inteira de exercícios é só o contêiner das questões, que são lidas uma a uma).
    if (draft.kind === "EXERCISE_GROUP" || draft.kind === "CHAPTER" || draft.kind === "SECTION" || draft.kind === "NOTE" || draft.kind === "FIGURE") return draft.needsMath ? { ...draft, needsMath: false, latex: escapeLatexText(draft.text) } : draft;
    const printed = typeof draft.metadata["printed"] === "string" ? draft.metadata["printed"] : null;
    const number = QUESTIONS.has(draft.kind) && printed !== null && draft.metadata["labelMisread"] !== "sim" ? printed.replace(/^[^:]+:/, "") : null;
    // O prompt leva o código impresso ("2.5", "2.5.1"), que é o que está na imagem; a lista simples leva o número.
    const argument = number === null ? "" : `:${draft.kind === "QUESTION" && /^\d+\.\d+$/.test(printed ?? "") ? printed : number}`;
    const prompt = QUESTIONS.has(draft.kind) ? `toledo-item${argument}` : "toledo-teoria";
    return withVisionAlways(draft, prompt);
  });
}

export const bookToledoEstatisticaV1: CaptureProfile = {
  id: "book-toledo-estatistica-v1",
  version: 1,
  label: "Toledo e Ovalle — Estatística Básica",
  documentKind: "BOOK",
  description:
    'A Estatística Básica de Toledo e Ovalle (2ª ed.), escaneada com uma camada de OCR sem acentos: a camada acha a estrutura (capítulo, seção N.M, subseção, exemplo, listas de exercícios com os rótulos "N.M.", "N.M.K." ou "12.") e a geometria; o texto, as tabelas (LaTeX) e as contas vêm da visão, e os gráficos viram figura recortada. As respostas do fim do capítulo têm perfil próprio.',
  kinds: ["CHAPTER", "SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "QUESTION", "ITEM", "NOTE", "FIGURE"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },

  // A página é uma imagem só: o gráfico (histograma, polígono, setores) está nos pixels.
  pixelGraphics: { dpi: 100, analyze: inkFigureGraphics },

  zones: zonesOf,
  prepare: withoutPageNumbers,

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let secoes = 0;
    let exemplos = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = canon(line.text);
        const found = SECTION.exec(text);
        if (found && UPPER(found[3]!)) secoes++;
        else if (EXAMPLE.test(text)) exemplos++;
      }
    }
    return { score: Math.min(1, (secoes * 2 + exemplos) / (paginas * 1.5)), evidence: `${secoes} seções "N.M TÍTULO" e ${exemplos} exemplos em ${paginas} páginas` };
  },

  classifyLine: classify,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),
  isProtected: (line) => {
    const text = canon(line.text);
    return (SECTION.test(text) && UPPER(SECTION.exec(text)![3]!)) || EXAMPLE.test(text) || ANSWERS_HEAD.test(text);
  },
  refineDrafts: refine,

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, 'O documento é a Estatística Básica de Toledo e Ovalle: capítulo (CHAPTER), seção "N.M" (SECTION), exemplo resolvido (EXAMPLE), lista de exercícios (EXERCISE_GROUP) e exercício numerado "N.M." (QUESTION).'),
};

// ---------------------------------------------------------------------------------------------
// As respostas do fim do capítulo
// ---------------------------------------------------------------------------------------------

export interface AnswerSegment {
  readonly group: string;
  readonly solution: boolean;
  /** A faixa da página que é resposta, em pontos: do título (ou do alto) até o título que vem depois (ou o pé). */
  readonly from: number;
  readonly to: number;
}

/**
 * As faixas de resposta de cada página, cada uma com o grupo a que responde ("auto": rótulos "N.M."; "7.P": numeração simples).
 * Uma página pode ter mais de uma ("RESPOSTAS DOS EXERCÍCIOS" termina e "RESPOSTAS DOS TESTES" começa na mesma página).
 */
export function answerPagesOf(pages: readonly PageModel[]): ReadonlyMap<number, readonly AnswerSegment[]> {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const start = zonesOf(pages).find((zone) => zone.skip !== true)?.from ?? 0;
  const out = new Map<number, AnswerSegment[]>();
  let chapter = 0;
  let state: { readonly group: string; readonly solution: boolean } | null = null;
  for (const page of sorted) {
    if (page.pageNumber < start) continue;
    const segments: AnswerSegment[] = [];
    let from = 0;
    const end = (to: number) => {
      if (state !== null && to - from > 8) segments.push({ ...state, from, to });
    };
    const lines = [...page.lines].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
    // A página que abre o capítulo seguinte (a seção "N+1.1" em maiúsculas) não continua as respostas: o que vem antes do título
    // é a introdução do capítulo, e não resposta.
    if (state !== null) {
      const opens = lines.some((line) => {
        const found = SECTION.exec(canon(line.text));
        return found !== null && UPPER(found[3]!) && found[2] === "1" && Number.parseInt(found[1]!, 10) === chapter + 1;
      });
      if (opens) state = null;
    }
    for (const line of lines) {
      const text = canon(line.text);
      const found = SECTION.exec(text);
      const sectionHead = found !== null && UPPER(found[3]!);
      if (sectionHead && found![2] === "1") chapter = Number.parseInt(found![1]!, 10);
      const closes = sectionHead || EXERCISES_HEAD.test(text) || OTHER_HEAD.test(text) || (TESTS_HEAD.test(text) && line.size >= 7.2);
      if (closes) {
        end(line.y0 - 1);
        state = null;
        continue;
      }
      if (ANSWERS_HEAD.test(text) && line.x0 > 20) {
        end(line.y0 - 1);
        const tests = /TESTES/.test(text);
        const solution = /^SOLUCAO\s+DOS\s+EXERCICIOS/.test(text);
        state = { group: tests ? `${chapter}.T` : solution ? `${chapter}.P` : chapter >= 7 ? `${chapter}.P` : "auto", solution };
        from = line.y1 + 1;
      }
    }
    end(page.height);
    if (segments.length > 0) out.set(page.pageNumber, segments);
  }
  return out;
}

function buildAnswerItems(pages: readonly PageModel[]): DraftItem[] {
  const answerPages = answerPagesOf(pages);
  const items: DraftItem[] = [];
  for (const page of [...pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
    (answerPages.get(page.pageNumber) ?? []).forEach((info, index, all) => {
      // Só a faixa que é resposta: o que vem antes do título e o que vem depois da lista seguinte ficam de fora do recorte.
      const band: PageModel = { ...page, lines: page.lines.filter((line) => line.y0 >= info.from - 1 && line.y1 <= info.to + 1) };
      const item = answerBlockItem(band, `toledo-resposta:${info.group}`);
      if (!item) return;
      items.push({
        ...item,
        key: all.length > 1 ? `${item.key}.${index + 1}` : item.key,
        metadata: { ...item.metadata, answerSource: info.group, ...(info.solution ? { answerField: "solution" } : {}) },
      });
    });
  }
  return items;
}

export const bookToledoEstatisticaRespostasV1: CaptureProfile = {
  id: "book-toledo-estatistica-respostas-v1",
  version: 1,
  label: "Toledo e Ovalle — Respostas do fim do capítulo",
  documentKind: "BOOK",
  description:
    'As respostas ("Respostas dos exercícios propostos", "Respostas dos testes") e as resoluções ("Resolução dos exercícios", capítulo 6) do fim de cada capítulo da Estatística Básica de Toledo e Ovalle: cada página é lida inteira pela visão e a aprovação a reparte por grupo e exercício. Rode sobre o livro todo, na publicação do próprio livro.',
  kinds: ["ANSWER"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },
  prepare: withoutPageNumbers,

  score(sample) {
    const paginas = Math.max(1, sample.length);
    const titulos = sample.reduce((sum, page) => sum + page.lines.filter((line) => ANSWERS_HEAD.test(canon(line.text))).length, 0);
    return { score: Math.min(0.5, titulos / paginas), evidence: `${titulos} títulos de respostas em ${paginas} páginas` };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "ANSWER",
  buildItems: buildAnswerItems,

  buildSemanticPrompt: (input) => semanticPrompt(input, 'O documento são as respostas do fim de cada capítulo da "Estatística Básica" de Toledo e Ovalle: cada bloco (ANSWER) é uma página, repartida depois por grupo e exercício.'),
};

