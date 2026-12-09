import { alglinAnswersProfile } from "./alglin-answers";
import { foldCompact } from "./edoesc-kit";

/**
 * `book-zill-edo-respostas-v1` — as respostas dos exercícios selecionados (os ímpares) do fim do volume 1 de *Equações Diferenciais*
 * (Zill e Cullen), pp. 439–466 do livro, 455–482 do PDF: varredura própria (ADR 0017), na publicação do próprio livro. As páginas são
 * de duas colunas, e cada bloco abre com o título "EXERCÍCIOS 2.2, p. 50-52" (as letras partidas pelo OCR); cada coluna de cada página
 * é cortada nos títulos e lida pela visão (`edo-resposta`), e a aprovação reparte a leitura pela lista, pelo número e pela letra,
 * gravando na Resposta da questão `QUESTION:<seção>:<número>` do próprio livro. Rode sobre as páginas 455 a 482.
 */
export const bookZillEdoRespostasV1 = alglinAnswersProfile({
  id: "book-zill-edo-respostas-v1",
  label: "Zill e Cullen — Respostas dos exercícios selecionados",
  description:
    "As respostas dos exercícios selecionados (pp. 439–466) de Equações Diferenciais, vol. 1: cada coluna de página é lida pela visão e repartida por lista (\"EXERCÍCIOS 2.2\"), número e letra.",
  visionPrompt: "edoesc-resposta",
  topMargin: 62,
  bottomMargin: 30,
  columns: 2,
  isHeading: (text) => {
    const fold = foldCompact(text);
    return (/^EXERC[IÍ]CIOS(?:[\dIl|]|AP[EÊ]NDICE)/.test(fold) || /^CAP[IÍ]TULO[\dIl|]{1,2}EXERC[IÍ]CIOSDEREVIS/.test(fold)) && fold.length <= 44;
  },
});
