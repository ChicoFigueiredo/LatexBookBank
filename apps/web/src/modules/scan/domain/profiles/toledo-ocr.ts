import { stripAccents } from "../text";

/**
 * A camada de OCR da *Estatística Básica* de Toledo e Ovalle (2ª ed., Atlas): o escaneamento é de 150 dpi e o OCR antigo
 * (a camada traz fontes "Fd1844…", sem negrito nem itálico) **perdeu todos os acentos** e erra por volta de 15% das
 * palavras (medido contra o reconhecimento novo do tesseract: ver o relatório do ensaio). Por isso a camada serve só à
 * **estrutura** (onde começa o capítulo, a seção, o exemplo, o exercício) e à **geometria** (o recorte de cada item); o
 * texto e a conta de cada item vêm da leitura da imagem.
 *
 * Os títulos, porém, ainda têm de ser reconhecidos pela camada, e o OCR os estraga sempre do mesmo jeito. Esta é a lista
 * **explícita** dessas correções, feita só para reconhecer o título (o que ela devolve nunca vira texto do livro), e
 * cada uma tem teste (`tests/scan-estatistica-toledo.test.ts`). O que não está na lista não se corrige: não se adivinha
 * o que o OCR errou.
 */

interface OcrFix {
  /** O padrão sobre o texto **sem acentos** (o OCR não os tem, e a leitura certa também não os usa para reconhecer). */
  readonly pattern: RegExp;
  readonly replace: string;
  /** O que o OCR faz e por que a correção é segura. */
  readonly why: string;
}

export const TOLEDO_OCR_FIXES: readonly OcrFix[] = [
  { pattern: /\bEXERC\S{2,4}OS\b/gi, replace: "EXERCICIOS", why: 'o "ÍCI" de EXERCÍCIOS sai trocado: EXERCiCIOS, EXERCfCIOS, EXERC[CIOS, EXERClCIOS, EXERCFOIOS (começa por EXERC e acaba em OS: a palavra não tem outra leitura)' },
  { pattern: /^RESPOST\s?AS\b/i, replace: "RESPOSTAS", why: 'o título em letras espaçadas sai "RESPOST AS"' },
  { pattern: /^(RE)?SOLU\S{1,3}(AO|OES)\b/i, replace: "SOLUCAO", why: 'o "Ç" e o "Ã" de SOLUÇÃO/RESOLUÇÃO/SOLUÇÕES saem "0", "<;", "¢": SOLUC0ES, RESOLU<;AO' },
  { pattern: /^Solu[^\s:]{2,6}(?=:|\s|$)/, replace: "Solucao", why: 'a palavra "Solução" em itálico sai Solufiio, Soluriio, Solurao, Soluffio, Solu(iio, Solu¢o (e o "ç" vira lixo)' },
  { pattern: /^Exemplos?(?=\d)/, replace: "Exemplo ", why: 'o número cola na palavra: "Exemplo5:"' },
];

/**
 * O texto de uma linha como o OCR a entregou, sem acento e com os títulos consertados pela lista acima, para a camada
 * reconhecer a estrutura. Devolve o texto com os espaços normalizados.
 */
export function canon(text: string): string {
  let folded = stripAccents(text.normalize("NFC").replace(/\s+/g, " ").trim());
  for (const fix of TOLEDO_OCR_FIXES) folded = folded.replace(fix.pattern, fix.replace);
  return folded;
}
