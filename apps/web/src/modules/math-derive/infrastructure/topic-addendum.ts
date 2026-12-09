import type { TranscriptionTopic } from "../domain/acervo";

/**
 * As regras que só valem para a Física e para as Equações Diferenciais, acrescentadas ao `system` depois
 * do adendo da convenção numérica. Para quem não tem assunto (cálculo, estatística, álgebra linear,
 * análise…) devolve a string vazia: o prompt, e portanto a chave do cache das células, fica byte a byte
 * o de antes.
 */
const PHYSICS = [
  "### Física (números com unidade)",
  "",
  "- Grandeza é número com unidade: `F = 2,0 kg · 9,8 m/s²` na entrada, com o gabarito `20 N`.",
  "- Conversão de unidade vai com `converter(60 km/h; m/s)`.",
  "- Divisão de grandezas sempre com parênteses nos dois lados: `(150 km)/(2,5 h)`. Nunca `150 km / 2,5 h`",
  "  nem `150 km / (2,5 h)`.",
  "- Constantes entram como símbolo: `c`, `G`, `g`, `k_B`, `ħ`; não troque por valor numérico.",
  "- O gabarito do livro já vem no formato `12\\,\\mathrm{m/s}`: copie-o como está no `esperado`.",
];

const ODE = [
  "### Equações diferenciais (a variável do livro)",
  "",
  "- A variável independente é a que o livro usa. Se o livro usa `t`, escreva `y(t)`, `y'(t)` ou `(dy)/(dt)`;",
  "  nunca `dy/dt` sem parênteses e nunca `x` no lugar de `t`.",
  "- Quando o livro dá a condição inicial de forma simbólica, passe `y(0) = y_0`.",
];

export function topicAddendum(topics: readonly TranscriptionTopic[] | undefined): string {
  if (topics === undefined || topics.length === 0) return "";
  const sections: string[][] = [];
  if (topics.includes("fisica")) sections.push(PHYSICS);
  if (topics.includes("edo")) sections.push(ODE);
  if (sections.length === 0) return "";
  return ["", "", "## Adendo do assunto (LatexBookBank)", ...sections.flatMap((section) => ["", ...section])].join("\n");
}

/** Entra na chave do cache só quando há assunto; sem ele a chave é a de antes. */
export function topicKeyPart(topics: readonly TranscriptionTopic[] | undefined): readonly string[] {
  return topics === undefined || topics.length === 0 ? [] : [`assunto:${[...topics].sort().join("+")}`];
}
