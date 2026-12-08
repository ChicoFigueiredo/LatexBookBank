/**
 * A porta do motor de cálculo (Math Derive). Hoje o programa `rodada_livro` da `main` do Math Derive;
 * quando o pacote `@chicofigueiredo/math-derive-wasm` exportar `conferirCelulas` (issue #93 do Math
 * Derive), outro adaptador entra no lugar e o veredito passa a ser o mesmo do Math Derive.
 */

/** Uma célula de cálculo para o motor: a fonte (Unicode ou LaTeX) e a chave que volta no resultado. */
export interface EngineCell {
  readonly chave: string;
  readonly fonte: string;
}

/** A linha que o motor devolve por célula de cálculo (formato 4.2 do Math Derive). */
export interface EngineLine {
  readonly chave: string;
  readonly fonte: string;
  /** `atualizada`, ou `inválida (…)` quando a fonte não é lida. */
  readonly estado: string;
  /** A Saída como texto, com a nota de selo (`   [V]`) no fim quando a fórmula é uma proposição. */
  readonly natural: string;
  readonly latex: string;
  /** O selo V/F de uma proposição fechada; `null` quando a célula não é uma proposição. */
  readonly selo: "V" | "F" | null;
  readonly erro: boolean;
  readonly notas: readonly string[];
}

export interface MathEngine {
  /** Identifica o binário do motor, para saber se um veredito foi dado por um motor velho. */
  version(): Promise<string>;
  /**
   * Roda as células, em ordem e numa **mesma sessão**: uma definição (`f(x) := …`) vale para as
   * células seguintes. Cada chamada é uma sessão nova.
   */
  run(title: string, cells: readonly EngineCell[]): Promise<ReadonlyMap<string, EngineLine>>;
}
