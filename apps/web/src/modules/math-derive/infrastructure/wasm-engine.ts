import type {
  ConferCell,
  EngineProfile,
  EngineResult,
  EngineSession,
  MathEngine,
  RunCell,
  RunOutcome,
} from "../domain/engine";

/** As funções do `@chicofigueiredo/math-derive-wasm` que o LBB usa; todas recebem e devolvem texto. */
export type EngineFunction = "conferirCelulas" | "rodarCelulas" | "versao";

/**
 * Como chegar ao wasm: no lote, um `worker_threads` (`wasm-node-engine.ts`); no navegador, um Web
 * Worker com o protocolo do `exemplo-worker.js` do pacote. Este adaptador não sabe de nenhum dos dois.
 */
export type EngineCall = (funcao: EngineFunction, entrada: string) => Promise<string>;

/**
 * O motor pelo pacote wasm do Math Derive (ADR 0027). O veredito é o do próprio `conferirCelulas`:
 * o LBB só monta a entrada (formatos 4.2 e 4.2.1) e lê a saída.
 */
export class WasmEngine implements MathEngine {
  constructor(private readonly call: EngineCall) {}

  version(): Promise<string> {
    return this.call("versao", "");
  }

  async confer(
    title: string,
    profile: EngineProfile,
    cells: readonly ConferCell[],
    session: EngineSession = {},
  ): Promise<ReadonlyMap<string, EngineResult>> {
    if (cells.length === 0) return new Map();
    const output = await this.call("conferirCelulas", inputOf(title, profile, cells, session));
    const { resultados } = JSON.parse(output) as { resultados: readonly EngineResult[] };
    return new Map(resultados.map((result) => [result.chave, result]));
  }

  async run(
    title: string,
    profile: EngineProfile,
    cells: readonly RunCell[],
    session: EngineSession = {},
  ): Promise<RunOutcome> {
    return JSON.parse(await this.call("rodarCelulas", inputOf(title, profile, cells, session))) as RunOutcome;
  }
}

const GREEK: Readonly<Record<string, string>> = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", varepsilon: "ε", zeta: "ζ", eta: "η", theta: "θ",
  kappa: "κ", lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", pi: "π", rho: "ρ", sigma: "σ", tau: "τ", phi: "φ",
  varphi: "φ", chi: "χ", psi: "ψ", omega: "ω", Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Sigma: "Σ",
  Phi: "Φ", Psi: "Ψ", Omega: "Ω",
};
const GREEK_WITH_INDEX = new RegExp(`\\\\(${Object.keys(GREEK).join("|")})(?=\\s*_)`, "g");

/**
 * Dois pontos cegos do leitor de LaTeX do motor, que davam paridade falsa:
 * - letra grega com índice (`\lambda_1`): o comando é recusado, a letra (`λ_1`) não; sem outro
 *   comando no texto, o índice também perde as chaves (`λ_{32}`), que o leitor natural recusa;
 * - decimal sem nenhum comando (`0{,}34`, `2^{6{,}931}`): só um comando (`\frac`, `\cdot`…) faz o motor
 *   ler LaTeX, e o leitor natural recusa o decimal entre chaves. As outras chaves (`f^{(4)}`,
 *   `q_{int}`) ele entende.
 */
export function readableLatex(latex: string): string {
  const text = latex.replace(GREEK_WITH_INDEX, (_, name: string) => ` ${GREEK[name]}`);
  if (text.includes("\\") || (text === latex && !text.includes("{,}"))) return text;
  return text
    .replaceAll("{,}", ",")
    .replace(/\^\{([^{}]*\d,\d[^{}]*)\}/g, "^($1)")
    .replace(/([α-ωΑ-Ω]\s*_)\{(\w+)\}/g, "$1$2");
}

type WithLatex = { readonly latex?: unknown; readonly esperado?: unknown };

/** A célula com a fonte e o esperado em LaTeX que o motor lê. */
export function readable(cell: unknown): unknown {
  const { latex, esperado } = cell as WithLatex;
  const expected = esperado as WithLatex | null | undefined;
  return {
    ...(cell as object),
    ...(typeof latex === "string" ? { latex: readableLatex(latex) } : {}),
    ...(typeof expected?.latex === "string" ? { esperado: { ...expected, latex: readableLatex(expected.latex) } } : {}),
  };
}

// `area` só entra quando a publicação a tem: sem ela o motor usa a política padrão dele.
const inputOf = (title: string, profile: EngineProfile, cells: readonly unknown[], session: EngineSession): string =>
  JSON.stringify({
    formato: 1,
    titulo: title,
    perfil: profile,
    ...(session.area !== undefined ? { area: session.area } : {}),
    celulas: cells.map(readable),
  });
