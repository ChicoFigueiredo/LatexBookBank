import { UNICODE_MATH } from "@modules/latex/domain/latex-escape";

/**
 * As travas da saída da visão: o que **nunca** vai para a Resolução de uma questão.
 *
 * O modelo de visão escreve LaTeX que não compila (um "①", um `\implies` no texto, um `$[` sem
 * fechar), repete o mesmo `\quad` cinco mil vezes e inventa cos e integral numa reta numérica. Nada
 * disso é erro de rede: o texto chega, parece LaTeX, e o `pdflatex` cai na compilação do livro
 * inteiro. As travas valem na hora de **usar** o reconhecimento — também o que já está guardado, sem
 * chamar a IA de novo — e dizem o motivo em palavras, para a questão ir a "A revisar".
 *
 * É uma conferência de forma, e não um compilador: o app não compila fragmento em processo (o
 * `pdflatex` é do worker de renderização). O que ela barra é o que quebra a compilação **por forma**;
 * o resto fica com a revisão. Em dúvida, barra: o texto decodificado da página é o que entra.
 */

/** A saída tem de ficar abaixo disto: o resto da lista de caracteres que o `pdflatex` conhece. */
const EXTRA_CHARACTERS = new Set([..."–—‘’“”…•′″°ºª·«»"]);

const words = (list: string): ReadonlySet<string> => new Set(list.split(/\s+/).filter((word) => word !== ""));

/** Comandos que só existem em matemática: fora de `$…$`, o LaTeX para com "Missing $ inserted". */
const MATH_ONLY = words(`
  frac dfrac tfrac sqrt sum prod int oint lim limsup liminf cdot cdots ddots vdots times div pm mp ast star circ bullet
  leq geq neq le ge ne leqslant geqslant approx equiv cong sim simeq propto doteq prec succ preceq succeq precsim succsim ll gg backslash
  in notin ni subset supset subseteq supseteq subsetneq supsetneq nsubseteq cup cap bigcup bigcap setminus varnothing emptyset
  forall exists nexists neg lnot land lor wedge vee oplus otimes therefore because
  rightarrow leftarrow leftrightarrow Rightarrow Leftarrow Leftrightarrow longrightarrow Longrightarrow Longleftrightarrow
  longleftrightarrow mapsto to implies impliedby iff uparrow downarrow nearrow searrow
  infty partial nabla ell hbar wp Re Im aleph mid nmid vert Vert lvert rvert lfloor rfloor lceil rceil langle rangle
  angle measuredangle triangle blacktriangle lozenge square parallel nparallel perp
  alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa lambda mu nu xi pi varpi rho varrho sigma
  varsigma tau upsilon phi varphi chi psi omega Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega
  mathbb mathcal mathrm mathbf mathit mathsf mathscr operatorname overline overrightarrow overleftarrow overleftrightarrow widehat widetilde hat bar vec tilde dot ddot imath jmath
  left right middle big Big bigg Bigg binom stackrel overset underset displaystyle textstyle scriptstyle limits nolimits substack
  sin cos tan cot sec csc log ln exp max min sup inf det gcd deg arg lg Pr mod bmod pmod sinh cosh tanh coth iint iiint dim ker hom
  sen tg cotg cossec cosec arcsen arctg arccotg arcsin arccos arctan senh tgh cotgh mdc mmc
  sinh cosh tanh coth iint iiint iiiint idotsint
  cancel xcancel bcancel colorcancel boxed phantom prime surd
  iint iiint iiiint idotsint underbrace overbrace mathring bigoplus bigotimes bigwedge bigvee biguplus bigsqcup bigodot
  sqcup sqcap uplus ominus odot oslash dagger ddagger triangleq hookrightarrow hookleftarrow rightleftharpoons leftrightharpoons
  rightharpoonup rightharpoondown leftharpoonup leftharpoondown nrightarrow nleftarrow nleq ngeq nless ngtr lneq gneq lneqq gneqq
  leqq geqq lesssim gtrsim lessgtr gtrless mathfrak boldsymbol bm acute grave breve check dotsc dotsb dotsi dotso
  tag nonumber notag intertext mathop sideset smallint xrightarrow xleftarrow cfrac tbinom dbinom bigl bigr Bigl Bigr biggl biggr
  Biggl Biggr mathbin mathrel mathord colon lVert rVert Uparrow Downarrow updownarrow Updownarrow nwarrow swarrow asymp
  models vdash dashv top bot sqsubset sqsupset sqsubseteq sqsupseteq diamond bigtriangleup bigtriangledown triangleleft
  triangleright centerdot lbrace rbrace lbrack rbrack mathstrut smash vphantom hphantom not Box blacksquare vartriangle
`);

/** Comandos que valem em qualquer lugar: texto, lista, figura, espaço. */
const ANYWHERE = words(`
  begin end item text textbf textit textrm textsf texttt emph textcircled textbackslash textasciitilde textasciicircum
  textbullet textendash textemdash textquoteleft textquoteright textquotedblleft textquotedblright
  quad qquad ldots dots hline noindent par newline hspace vspace centering includegraphics caption label
  fbox mbox underline small scriptsize footnotesize large tiny normalsize textwidth linewidth columnwidth hfill
  multicolumn cline shortstack medskip smallskip bigskip dotfill raisebox
`);

const MATH_ENVIRONMENTS = words("cases array aligned align gather gathered matrix pmatrix bmatrix vmatrix Vmatrix split equation multline");
const TEXT_ENVIRONMENTS = words("itemize enumerate figure center tabular tabularx table flushleft flushright");

/** Os símbolos de conjuntos e lógica que a camada decodificada lê certo e a visão troca por letra. */
const SYMBOLS_THE_PAGE_MUST_KEEP: Readonly<Record<string, readonly string[]>> = {
  "∪": ["∪", "\\cup"],
  "∩": ["∩", "\\cap"],
  "∈": ["∈", "\\in"],
  "∉": ["∉", "\\notin"],
  "⊂": ["⊂", "\\subset"],
  "∅": ["∅", "\\emptyset", "\\varnothing"],
  "∀": ["∀", "\\forall"],
  "∃": ["∃", "\\exists", "\\nexists"],
  "△": ["△", "\\triangle", "\\Delta", "\\bigtriangleup"],
};

const DEGENERATE_COMMAND_RUN = 5;
const DEGENERATE_SYMBOL_RUN = 12;
const DEGENERATE_LINE_REPEAT = 4;
const DEGENERATE_PATTERN_REPEAT = 8;

/** Onde cada caractere do texto está em matemática: `$…$`, `\(…\)`, `\[…\]` e os ambientes de conta. */
function mathMask(latex: string): boolean[] {
  const mask = new Array<boolean>(latex.length).fill(false);
  let dollar = false;
  let bracket = 0;
  let envDepth = 0;
  for (let i = 0; i < latex.length; i++) {
    const char = latex[i]!;
    if (char === "\\") {
      const next = latex[i + 1] ?? "";
      if (next === "[" || next === "(") bracket++;
      else if ((next === "]" || next === ")") && bracket > 0) bracket--;
      else if (/[A-Za-z]/.test(next)) {
        const name = /^\\(begin|end)\{([A-Za-z*]+)\}/.exec(latex.slice(i));
        if (name && MATH_ENVIRONMENTS.has(name[2]!.replace(/\*$/, ""))) {
          if (name[1] === "begin") envDepth++;
          else if (envDepth > 0) envDepth--;
        }
      }
      mask[i] = dollar || bracket > 0 || envDepth > 0;
      if (i + 1 < latex.length) mask[i + 1] = dollar || bracket > 0 || envDepth > 0;
      i++;
      continue;
    }
    if (char === "$") {
      dollar = !dollar;
      mask[i] = true;
      continue;
    }
    mask[i] = dollar || bracket > 0 || envDepth > 0;
  }
  return mask;
}

/**
 * Matemática dentro de matemática: um `$0$` dentro do `\\begin{cases}`, um `$x$` dentro de `\\(…\\)`, um `\\(` dentro de
 * `$…$`. O `$` de dentro fecha a matemática de fora, e o pdflatex para com "Missing $ inserted" — a visão faz isso ao
 * pôr cada ramo da função por partes entre cifrões.
 */
function nestedMath(latex: string): string | null {
  let mode: "none" | "dollar" | "paren" | "bracket" = "none";
  let envDepth = 0;
  for (let i = 0; i < latex.length; i++) {
    const char = latex[i]!;
    if (char === "\\") {
      const rest = latex.slice(i);
      const next = latex[i + 1] ?? "";
      if (next === "(" || next === "[") {
        if (mode !== "none" || envDepth > 0) return "matemática dentro de matemática";
        mode = next === "(" ? "paren" : "bracket";
      } else if (next === ")" && mode === "paren") mode = "none";
      else if (next === "]" && mode === "bracket") mode = "none";
      else {
        const env = /^\\(begin|end)\{([A-Za-z*]+)\}/.exec(rest);
        if (env && MATH_ENVIRONMENTS.has(env[2]!.replace(/\*$/, ""))) {
          if (env[1] === "begin") envDepth++;
          else if (envDepth > 0) envDepth--;
        }
      }
      i++;
      continue;
    }
    if (char !== "$") continue;
    if (mode === "paren" || mode === "bracket" || envDepth > 0) return "matemática dentro de matemática";
    mode = mode === "dollar" ? "none" : "dollar";
  }
  return null;
}

/** A repetição que não é conta: um `\quad` cinco mil vezes, a mesma linha de novo e de novo. */
function degenerate(latex: string): string | null {
  const tokens = latex.match(/\\[A-Za-z]+|\\.|\S/g) ?? [];
  let run = 1;
  for (let i = 1; i < tokens.length; i++) {
    run = tokens[i] === tokens[i - 1] ? run + 1 : 1;
    const token = tokens[i]!;
    if (token.startsWith("\\") && token.length > 2 && run >= DEGENERATE_COMMAND_RUN && token !== "\\\\") {
      return `repetição degenerada: ${token} ${run} vezes seguidas`;
    }
    if (token === "\\\\" && run >= 3) return "repetição degenerada: \\\\ repetido";
    if (!/[A-Za-z0-9\\]/.test(token) && !"=-+.|".includes(token) && run >= DEGENERATE_SYMBOL_RUN) {
      return `repetição degenerada: "${token}" ${run} vezes seguidas`;
    }
  }
  // Um trecho curto que se repete: "a b a b a b …".
  for (let period = 2; period <= 6; period++) {
    let matches = 0;
    for (let i = period; i < tokens.length; i++) {
      matches = tokens[i] === tokens[i - period] ? matches + 1 : 0;
      // "0000…" tem período 2 e não é padrão: o trecho tem de ter símbolos diferentes.
      const distinct = new Set(tokens.slice(i - period + 1, i + 1)).size > 1;
      if (matches >= DEGENERATE_PATTERN_REPEAT * period && distinct) return `repetição degenerada: um trecho de ${period} símbolos se repete`;
    }
  }
  // A mesma linha de novo e de novo, uma depois da outra.
  const lines = latex.split(/\n+/).map((line) => line.trim()).filter((line) => line !== "");
  let same = 1;
  for (let i = 1; i < lines.length; i++) {
    same = lines[i] === lines[i - 1] && lines[i]!.length >= 4 ? same + 1 : 1;
    if (same >= DEGENERATE_LINE_REPEAT) return `repetição degenerada: a mesma linha ${same} vezes seguidas`;
  }
  return null;
}

/**
 * Por que este LaTeX não vai para a Resolução, ou `null` quando passa. A mensagem é para a pessoa:
 * "caractere fora do repertório: ① (U+2460)", "$ sem fechar", "\implies fora de matemática".
 */
export function latexProblem(latex: string): string | null {
  // O símbolo que a camada de texto não leu e a visão devolveu como está.
  const hidden = /[\u0000-\u0008\u000B\u000C\u000E-\u001F-]/u.exec(latex);
  if (hidden) return `símbolo ilegível (U+${hidden[0].codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}) no texto`;

  for (const char of latex) {
    const code = char.codePointAt(0)!;
    if (code <= 0xff || EXTRA_CHARACTERS.has(char) || UNICODE_MATH[char] !== undefined) continue;
    return `caractere fora do repertório: ${char} (U+${code.toString(16).toUpperCase().padStart(4, "0")})`;
  }

  const loop = degenerate(latex);
  if (loop) return loop;

  // `$` e chaves, sem os escapados.
  const bare = latex.replace(/\\[\\$%&#_{}\[\]() ,;:!]/g, "  ");
  const dollars = (bare.match(/\$/g) ?? []).length;
  if (dollars % 2 !== 0) return "$ sem fechar";
  let depth = 0;
  for (const char of bare) {
    if (char === "{") depth++;
    else if (char === "}") depth--;
    if (depth < 0) return "chave } sem abrir";
  }
  if (depth !== 0) return "chave { sem fechar";
  // `\\` é quebra de linha: o `\\[1ex]` e o `\\(` (quebra e abre-parêntese) não abrem matemática, e o `\\pessoas` não é o comando \pessoas.
  // Trocar o par por dois espaços mantém os índices (a máscara de matemática lê o texto original).
  const flat = latex.replace(/\\\\/g, "  ");
  const opened = (flat.match(/\\\[/g) ?? []).length + (flat.match(/\\\(/g) ?? []).length;
  const closed = (flat.match(/\\\]/g) ?? []).length + (flat.match(/\\\)/g) ?? []).length;
  if (opened !== closed) return "\\[ ou \\( sem fechar";

  // Ambientes abrindo e fechando na ordem.
  const stack: string[] = [];
  for (const found of latex.matchAll(/\\(begin|end)\{([A-Za-z*]+)\}/g)) {
    const name = found[2]!;
    if (!MATH_ENVIRONMENTS.has(name.replace(/\*$/, "")) && !TEXT_ENVIRONMENTS.has(name.replace(/\*$/, ""))) {
      return `ambiente desconhecido: ${name}`;
    }
    if (found[1] === "begin") stack.push(name);
    else if (stack.pop() !== name) return `\\end{${name}} sem o \\begin certo`;
  }
  if (stack.length > 0) return `\\begin{${stack.at(-1)}} sem fechar`;

  const nested = nestedMath(latex);
  if (nested) return nested;

  const mask = mathMask(latex);
  for (const found of flat.matchAll(/\\([A-Za-z]+)/g)) {
    const name = found[1]!;
    const at = found.index!;
    if (MATH_ONLY.has(name)) {
      if (!mask[at]) return `\\${name} fora de matemática`;
    } else if (!ANYWHERE.has(name)) return `comando desconhecido: \\${name}`;
  }
  for (const found of latex.matchAll(/(?<!\\)[\^_]/g)) {
    if (!mask[found.index!]) return `"${found[0]}" fora de matemática`;
  }
  return null;
}

/**
 * Por que este trecho lido pela visão não vale, dado o texto que a camada do PDF tem para ele.
 * Além da forma (`latexProblem`), compara o tamanho: a visão que inventa passos (a 73 trocou
 * r por (r1+r2)/2) devolve bem mais do que a página tem.
 */
export function segmentProblem(latex: string, expectedPlain: string | null): string | null {
  const form = latexProblem(latex);
  if (form) return form;
  if (expectedPlain !== null) {
    // O símbolo que a camada decodificada leu e a visão não escreveu: o "∪" que virou "U" em n(AUB).
    for (const [symbol, alternatives] of Object.entries(SYMBOLS_THE_PAGE_MUST_KEEP)) {
      if (expectedPlain.includes(symbol) && !alternatives.some((form) => latex.includes(form))) {
        return `o símbolo ${symbol} da página não está no reconhecimento`;
      }
    }
    // A letra acentuada que a página tem e o reconhecimento perdeu: o "é" do "p é V" que virou "∨". O "×" e o "÷" (U+00D7, U+00F7) não são letras: a visão os escreve \times e \div.
    const accents = (value: string) => (value.match(/[\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u00FF]/g) ?? []).length;
    if (accents(latex) < accents(expectedPlain)) return "o reconhecimento perdeu letras acentuadas que a página tem";
    const strip = (value: string) => value.replace(/\\[A-Za-z]+|[\s{}$\\^_]/g, "");
    const got = strip(latex).length;
    const want = strip(expectedPlain).length;
    if (want >= 4 && got > 3 * want + 40) return `o reconhecimento tem ${got} caracteres e a página, ${want}: texto inventado`;
    if (want >= 8 && got === 0) return "o reconhecimento veio vazio";
  }
  return null;
}
