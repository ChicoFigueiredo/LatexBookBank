import type { Expected } from "./cell";

/**
 * A porta do motor de cálculo (Math Derive) **e do veredito dele**. O LBB não compara a Saída com a
 * resposta do livro: pergunta à Conferência do próprio Math Derive (`math_notebook::rodada::conferir`,
 * issue #93 do Math Derive), que roda Unicode, LaTeX e o esperado em sessões separadas, decide o
 * veredito e confere a paridade. Hoje o transporte é o programa `rodada_livro --conferir`; quando o
 * pacote `@chicofigueiredo/math-derive-wasm` exportar `conferirCelulas` (#96), troca-se só o adaptador.
 */

export type Verdict = "ok" | "falhou" | "sem_gabarito" | "gabarito_suspeito" | "figura";

/**
 * O Perfil de Notação com que o motor lê os números do livro (#94 do Math Derive):
 * `pt-BR-escolar` (vírgula decimal, ponto de milhar) e `en-US-highschool` (ponto decimal, como o
 * Larson), que recusa `1,000` e `0,5` com erro, nunca os lê errado.
 */
export type EngineProfile = "pt-BR-escolar" | "en-US-highschool";

/** Uma célula de cálculo para a Conferência: as duas escritas e a resposta do livro. */
export interface ConferCalcCell {
  readonly tipo: "calculo";
  readonly chave: string;
  readonly item: string;
  readonly fonte: string;
  readonly latex: string;
  readonly esperado: Expected | null;
  readonly livro_suspeito: boolean;
  readonly suspeita: string | null;
}

/** Gráfico, Venn ou flechas: o motor desenha, e o veredito é `figura`. */
export interface ConferFigureCell {
  readonly tipo: "figura";
  readonly chave: string;
  readonly papel: string;
  readonly [campo: string]: unknown;
}

export type ConferCell = ConferCalcCell | ConferFigureCell;

/** A linha de resultado (formato 4.3 do Math Derive), uma por célula de cálculo ou figura. */
export interface EngineResult {
  readonly chave: string;
  readonly item: string;
  readonly unicode: string | null;
  readonly latex: string | null;
  readonly esperado: Expected | null;
  readonly gabarito_motor: string | null;
  readonly selo_unicode: "V" | "F" | null;
  readonly selo_latex: "V" | "F" | null;
  readonly saida_unicode: string | null;
  readonly saida_latex: string | null;
  readonly notas: readonly string[];
  readonly veredito: Verdict;
  readonly paridade: boolean | null;
  readonly suspeita: string | null;
  /** A igualdade que o motor decidiu quando a forma da Saída diferia da do esperado. */
  readonly igualdade_motor?: string | null;
  readonly livro_suspeito?: boolean;
}

export interface MathEngine {
  /** Identifica o motor, para saber se um veredito foi dado por um motor velho. */
  version(): Promise<string>;
  /**
   * Confere as células, em ordem e numa **mesma sessão**: uma definição (`f(x) := …`) vale para as
   * células seguintes. Cada chamada é uma sessão nova.
   */
  confer(
    title: string,
    profile: EngineProfile,
    cells: readonly ConferCell[],
  ): Promise<ReadonlyMap<string, EngineResult>>;
}
