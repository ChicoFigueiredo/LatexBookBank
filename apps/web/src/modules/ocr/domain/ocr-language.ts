/**
 * O idioma que o tesseract lê, a partir do idioma do livro.
 *
 * `Publication.language` é texto curto no padrão BCP 47 (`pt-BR`, `en`), mas o acervo importado do
 * Calibre traz também o código de três letras (`spa`, `por`). Os dois entram. O que o tesseract
 * conhece são os pacotes de três letras, e um livro sem idioma — ou num que não está mapeado — é
 * lido como português com inglês: é o acervo, e a matemática vem com palavras em inglês demais
 * para dispensá-lo.
 */

export const DEFAULT_OCR_LANGUAGES = "por+eng";

/** Código de dois ou três letras → pacote do tesseract. Só o que o acervo tem. */
const PACKS: Readonly<Record<string, string>> = {
  es: "spa",
  spa: "spa",
  pt: "por",
  por: "por",
  en: "eng",
  eng: "eng",
};

export function ocrLanguagesFor(language: string | null): string {
  const primary = language?.trim().toLowerCase().split(/[-_]/)[0] ?? "";
  return PACKS[primary] ?? DEFAULT_OCR_LANGUAGES;
}

/** `spa`, `por+eng`: o que o ocrmypdf aceita em `-l`. Qualquer outra coisa é pedido mal formado. */
export const isOcrLanguages = (value: string): boolean => /^[a-z]{3}(_[a-z]+)?(\+[a-z]{3}(_[a-z]+)?)*$/.test(value);
