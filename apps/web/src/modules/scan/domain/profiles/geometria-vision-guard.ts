import { fold, type Vocabulary } from "./aritmetica-teoria";

/**
 * A trava da leitura por visão num trecho da *Geometría* de Baldor (`book-baldor-geometria-v1`).
 *
 * O `gemma3:12b` do Ollama **inventa texto** quando o recorte é pequeno ou é de prosa: na Aritmética, 12% dos
 * trechos de teoria lidos pela visão traziam palavras que não estão na página, e às vezes "A imagem está vazia".
 * Aqui a tentação é maior, porque o OCR é fraco (lê ~100–200 palavras por página, com buracos onde a marca
 * d'água passa) e a visão tem muito a acrescentar de verdade. A regra: a visão só vale se **não traz palavra
 * nova demais**; senão fica o OCR, marcado para revisão.
 *
 * "Palavra nova" é a de 4 letras ou mais (sem acento, em minúscula, fora de `$…$` e de comandos de LaTeX) que
 * **não** está em nenhum destes três conjuntos:
 *
 * 1. as palavras do OCR do trecho;
 * 2. as palavras do OCR da(s) página(s) do recorte — a visão lê a frase que o OCR perdeu, mas a frase tem as
 *    palavras vizinhas;
 * 3. o vocabulário do livro (as palavras que aparecem ao menos duas vezes na prosa inteira): é o que deixa a
 *    visão trazer a palavra legítima ("homólogos", "transversales") que o OCR perdeu **neste** parágrafo e leu
 *    em outro. A palavra que o livro inteiro nunca leu, ou leu uma vez só, é a candidata a invenção.
 *
 * A visão é descartada, com o motivo, quando:
 * - traz **3 palavras novas ou mais**;
 * - é uma **frase de meta** ("a imagem…", "não há texto", "I'm sorry"…);
 * - tem **o dobro das palavras** do que o recorte comporta (`2 × max(OCR, esperado) + 5`);
 * - está **vazia**;
 * - com OCR de 8 palavras ou mais, **não confirma** nem um quarto das palavras longas dele (leu outro recorte).
 */

export interface VisionGuardInput {
  /** O texto do OCR do trecho. */
  readonly ocr: string;
  /** O que a visão devolveu (LaTeX). */
  readonly vision: string;
  /** O texto do OCR da página (ou das páginas) do recorte, inteiro. */
  readonly pageText: string;
  /** O vocabulário do livro (`buildVocabulary`). */
  readonly vocabulary: Vocabulary;
  /** Quantas palavras o recorte comporta, pela área (linhas × palavras por linha): evita descartar a leitura boa de um OCR quebrado. */
  readonly expectedWords?: number;
  /** O item da ficha do guia não tem resposta impressa (só a linha "Respuesta: ____"): um "R." na leitura é invenção. */
  readonly answerless?: boolean;
}

export interface VisionVerdict {
  /** `vision`: usar a leitura da visão. `ocr`: ficar com o texto do OCR e marcar para revisão. */
  readonly use: "vision" | "ocr";
  readonly reasons: readonly string[];
  /** As palavras novas, para a revisão ver o que a visão trouxe. */
  readonly added: readonly string[];
}

/** O que a visão diz quando não leu: do prompt para o usuário, em português, inglês ou espanhol. */
const META = /\b(?:a imagem|esta imagem|na imagem|imagem (?:est[aá]|n[aã]o)|transcri(?:[cç][aã]o|ba|ção)|n[aã]o h[aá]|vazia|em branco|the image|this image|no text|i(?:'m| am) sorry|i cannot|i can't|la imagen|no hay texto|no hay respuesta|sin respuesta|respuesta impresa)\b/i;

/** As palavras de 4 letras ou mais de um texto, sem a matemática e sem os comandos do LaTeX. */
export function plainWords(text: string): string[] {
  const prose = text
    .normalize("NFC")
    .replace(/\$\$[\s\S]*?\$\$/g, " ")
    .replace(/\$[^$]*\$/g, " ")
    .replace(/\\[a-zA-Z]+\*?/g, " ");
  return (fold(prose).toLowerCase().match(/[a-zñü]{4,}/g) ?? []) as string[];
}

export function guardVision(input: VisionGuardInput): VisionVerdict {
  const vision = input.vision.trim();
  if (vision === "") return { use: "ocr", reasons: ["a visão não devolveu nada"], added: [] };

  const reasons: string[] = [];
  const ocrWords = plainWords(input.ocr);
  const visionWords = plainWords(vision);

  if (META.test(vision)) reasons.push("a visão respondeu com uma frase de meta (sobre a imagem), não com o texto");

  // Só o número do item e a linha "Respuesta:": o recorte não tinha texto (a ficha só de figuras), e a visão leu o que sobrou.
  const content = vision.replace(/respuesta\s*:?/gi, "").replace(/^\s*\d+[.)]\s*/gm, "").trim();
  if (content === "") reasons.push("a visão só trouxe o número do item ou a linha Respuesta: não há texto no recorte");
  if (input.answerless && /(?:^|\n)\s*R\.\s*\S/.test(vision)) reasons.push("o item não tem resposta impressa e a visão trouxe um R.");

  const known = new Set<string>([...ocrWords, ...plainWords(input.pageText)]);
  const added = visionWords.filter((word) => !known.has(word) && (input.vocabulary.get(word) ?? 0) < 2);
  const distinct = [...new Set(added)];
  if (distinct.length >= 3) reasons.push(`a visão trouxe ${distinct.length} palavras que não estão no OCR, na página nem no livro (${distinct.slice(0, 5).join(", ")})`);

  const room = Math.max(ocrWords.length, input.expectedWords ?? 0);
  if (visionWords.length > 2 * room + 5) reasons.push(`a visão tem ${visionWords.length} palavras, e o recorte comporta ~${room}`);

  const long = ocrWords.filter((word) => word.length >= 5);
  if (long.length >= 8) {
    const bag = new Set(visionWords);
    const confirmed = long.filter((word) => bag.has(word)).length;
    if (confirmed / long.length < 0.25) reasons.push(`a visão confirma só ${confirmed} das ${long.length} palavras longas do OCR: leu outro trecho`);
  }

  return { use: reasons.length === 0 ? "vision" : "ocr", reasons, added: distinct };
}
