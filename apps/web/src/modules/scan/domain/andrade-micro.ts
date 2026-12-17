/**
 * *Microeconomia: Exercícios resolvidos da ANPEC (1991-2003)* (Mônica Viegas Andrade e Luiz Fernando Alves, Editora UFMG, 2004;
 * Calibre 2689; biblioteca ANPEC Microeconomia). O PDF é só imagem (Paper Capture): a camada de texto é lixo (acha 20 das ~190
 * "Questão N"), então a leitura do livro inteiro vem da **visão**, página a página, e este módulo (puro, sem banco nem rede)
 * monta a árvore a partir dessas transcrições. É o "perfil" do livro: o motor de varredura não serve sem camada de texto.
 *
 * O livro é organizado por assunto (capítulo: "Teoria do Consumidor", …), dentro dele por prova ("ANPEC/1998") e por questão. A
 * página só traz "Questão N"; o ano e o capítulo vêm do sumário (as páginas 7 a 13 do PDF; página impressa = página do PDF + 3).
 *
 * Cada questão: enunciado comum + itens "(0)" a "(4)" (subquestão livre, ADR 0025), "Solução:" e, por item, "(0) Falso." /
 * "(1) Verdadeiro." com o texto. O texto da solução do livro vai para a Resolução (`solutionLatex`) do item (ou da questão, quando
 * o livro resolve a questão de uma vez); a Resposta fica vazia (o gabarito oficial é a única fonte, ADR 0025; 1991 e 1992 não
 * tiveram gabarito divulgado). O ano do livro é o ano do exame (conferido contra o Exame ANPEC 1991, 1998 etc.).
 *
 * Convenção do Markdown de cada página (o prompt da visão em `lbb-ensaios/anpec/andrade/p-pag.txt`): `# ANPEC/AAAA`,
 * `## Questão N`, `### Solução`, itens "(k)" no começo da linha, `$…$` / `$$…$$`, `[[FIGURA x0 y0 x1 y1]]` (milésimos da página),
 * `[^N]` + `[^N]: nota`, `[[PAGINA N]]`.
 */

import { escapeLatexText } from "@modules/latex/domain/latex-escape";

export interface PaginaLida {
  /** Página do PDF (1-based). */
  readonly pagina: number;
  readonly md: string;
}

export interface EntradaSumario {
  readonly capitulo: string;
  readonly ano: number;
  readonly questao: number;
  /** Página impressa (o PDF tem 3 a menos: impressa = PDF + 3). */
  readonly paginaImpressa: number;
}

export interface FiguraLida {
  readonly pagina: number;
  /** [x0, y0, x1, y1] em milésimos da página, origem no canto superior esquerdo. */
  readonly caixa: readonly [number, number, number, number];
}

export interface ItemLido {
  readonly indice: number;
  /** Markdown do enunciado do item; as figuras vêm como `[[figura:K]]`. */
  readonly texto: string;
  readonly figuras: readonly FiguraLida[];
  readonly solucao: string;
  readonly solucaoFiguras: readonly FiguraLida[];
  readonly paginasSolucao: readonly number[];
}

export interface QuestaoLida {
  readonly capitulo: string;
  readonly ano: number;
  readonly numero: number;
  /** `#2` quando a mesma questão do mesmo ano reaparece em outro capítulo (o livro a divide por assunto). */
  readonly sufixo: string;
  readonly chave: string;
  readonly paginas: readonly number[];
  readonly enunciado: string;
  readonly figuras: readonly FiguraLida[];
  readonly itens: readonly ItemLido[];
  /** A solução do que não é de um item (a questão sem itens, ou o texto antes de "(0) Falso."). */
  readonly solucao: string;
  readonly solucaoFiguras: readonly FiguraLida[];
  readonly paginasSolucao: readonly number[];
  /** O que a leitura não resolveu com segurança: vira tag de revisão. */
  readonly avisos: readonly string[];
}

export interface CapituloLido {
  readonly titulo: string;
  readonly pagina: number;
  readonly questoes: readonly QuestaoLida[];
}

// ─── Sumário ────────────────────────────────────────────────────────────────

/**
 * O sumário lido pela visão, no formato do prompt do sumário: `CAP: Teoria do Consumidor`, `ANO: 1991`, `Q: 1 21`.
 * Linhas fora desse formato são ignoradas.
 */
export function parseSumario(text: string): EntradaSumario[] {
  const out: EntradaSumario[] = [];
  let capitulo = "";
  let ano = 0;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/[*_`]/g, "").trim();
    let m = /^CAP\s*:\s*(.+)$/i.exec(line);
    if (m) {
      capitulo = m[1]!.trim();
      ano = 0;
      continue;
    }
    m = /^ANO\s*:\s*(?:ANPEC\/)?(\d{4})/i.exec(line);
    if (m) {
      ano = Number(m[1]);
      continue;
    }
    m = /^Q\s*:\s*(\d{1,2})\s+(\d{1,3})\b/i.exec(line);
    if (m && capitulo !== "" && ano > 0) out.push({ capitulo, ano, questao: Number(m[1]), paginaImpressa: Number(m[2]) });
  }
  return out;
}

// ─── Página → linhas ────────────────────────────────────────────────────────

interface Linha {
  readonly pagina: number;
  readonly texto: string;
  readonly figura?: FiguraLida;
  /** Marca de lacuna: faltam páginas impressas entre a página anterior e esta (o scan do livro as perdeu). */
  readonly lacuna?: boolean;
  /** Páginas impressas que faltam (de, até), quando `lacuna`. */
  readonly faltam?: readonly [number, number];
}

const clean = (s: string): string => s.replace(/[*_`]/g, "").replace(/\s+/g, " ").trim();

const FIGURA = /^\[\[\s*FIGURA\s+(\d{1,4})[ ,]+(\d{1,4})[ ,]+(\d{1,4})[ ,]+(\d{1,4})\s*\]\]$/i;
const PAGINA = /^\[\[\s*PAGINA\s+\S+\s*\]\]$/i;
const MARCA_DAGUA = /^Digitalizado\s+por|^VDNM/i;

/** As linhas de uma página, sem a marca d'água e o número da página; as notas de rodapé já dentro do texto que as chama. */
export function linhasDaPagina(page: PaginaLida): Linha[] {
  const notes = new Map<string, string>();
  const body: string[] = [];
  for (const raw of page.md.replace(/\r/g, "").split("\n")) {
    const line = raw.trim();
    const def = /^\[\^(\w+)\]:\s*(.*)$/.exec(line);
    if (def) {
      notes.set(def[1]!, def[2]!.trim());
      continue;
    }
    if (PAGINA.test(line) || MARCA_DAGUA.test(line)) continue;
    body.push(raw);
  }
  const out: Linha[] = [];
  for (const raw of body) {
    const line = raw.replace(/\[\^(\w+)\]/g, (whole, key: string) => (notes.has(key) ? `{{nota:${notes.get(key)}}}` : whole));
    const t = line.trim();
    const fig = FIGURA.exec(t);
    if (fig) {
      const [x0, y0, x1, y1] = [Number(fig[1]), Number(fig[2]), Number(fig[3]), Number(fig[4])];
      out.push({ pagina: page.pagina, texto: "", figura: { pagina: page.pagina, caixa: [x0, y0, x1, y1] } });
    } else out.push({ pagina: page.pagina, texto: line });
  }
  // A nota sem chamada no texto (a visão a lê no pé da página) fica no fim da página, para não se perder.
  const used = new Set(tirarNotas(out.map((l) => l.texto).join("\n"), () => "").notas);
  for (const text of notes.values()) if (!used.has(text) && text !== "") out.push({ pagina: page.pagina, texto: `{{nota:${text}}}` });
  return out;
}

// ─── Montagem ───────────────────────────────────────────────────────────────

const HEAD_Q = /^#{1,4}\s*Quest[ãa]o\s+(\d{1,2})\b/i;
const HEAD_SOL = /^(?:#{1,4}\s*)?(?:\*\*)?Solu[çc][ãa]o\s*:?(?:\*\*)?\s*:?\s*$/i;
const HEAD_ANO = /^#{1,4}\s*ANPEC\s*\/\s*\d{4}/i;
const HEAD_CAP = /^#{1,4}\s*CAPITULO\s*:/i;
/** O fim do texto das questões: as Referências e o Anexo (as tabelas de respostas dos autores) não são parte de questão alguma. */
const HEAD_END = /^#{1,4}\s*(?:Refer[êe]ncias|Anexo)\b/i;
const ITEM = /^\(([0-4])\)\s*(.*)$/;
/** Veredito de vários itens de uma vez: "(0)-(3) Falso.". */
const VEREDITO_FAIXA = /^\(([0-4])\)\s*[-–—]\s*\(([0-4])\)\s*(?:[*_]*)\s*(Verdadeir[oa]s?|Fals[oa]s?|Anulad[oa]s?|Certo|Errado)\b/i;
const VEREDITO = /^\(([0-4])\)\s*(?:[*_]*)\s*(Verdadeir[oa]|Fals[oa]|Anulad[oa]|Certo|Errado|N[aã]o\s+foi\s+respondida)\b/i;

const LETTERS = ["a", "b", "c", "d", "e"] as const;

interface Acc {
  text: string[];
  figs: FiguraLida[];
  pages: Set<number>;
}
const acc = (): Acc => ({ text: [], figs: [], pages: new Set() });
function push(a: Acc, line: Linha): void {
  if (line.figura) {
    a.figs.push(line.figura);
    a.text.push(`[[figura:${a.figs.length}]]`);
  } else a.text.push(line.texto);
  a.pages.add(line.pagina);
}
const join = (a: Acc): string => a.text.join("\n").replace(/\n{3,}/g, "\n\n").trim();

interface Building {
  entry: EntradaSumario | null;
  numero: number;
  paginaInicio: number;
  paginas: Set<number>;
  stmt: Acc;
  items: Acc[]; // índice no vetor = índice na lista aberta; guarda `indice` em `itemIndices`
  itemIndices: number[];
  sols: Map<number, Acc>;
  solPreamble: Acc;
  part: "stmt" | "sol";
  currentSol: number | null; // índice do item cuja solução está aberta; null = preâmbulo
  avisos: string[];
}

export interface AssembleResult {
  readonly capitulos: readonly CapituloLido[];
  readonly avisos: readonly string[];
}

const printedNumber = (md: string): number | null => {
  const m = /\[\[\s*PAGINA\s+(\d+)\s*\]\]/i.exec(md);
  return m ? Number(m[1]) : null;
};

const lineSet = (md: string): Set<string> => new Set(md.split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter((l) => l !== ""));

/**
 * O scan do livro repete e perde páginas (as páginas 251 e 252 do PDF são a mesma imagem; a impressa 255 não existe): a página
 * de mesmo número impresso e texto quase igual ao da anterior é descartada, e o salto de número impresso vira lacuna.
 */
function ordenarPaginas(paginas: readonly PaginaLida[], warnings: string[]): (PaginaLida & { lacuna?: readonly [number, number] })[] {
  const sorted = [...paginas].sort((a, b) => a.pagina - b.pagina);
  const out: (PaginaLida & { lacuna?: readonly [number, number] })[] = [];
  let previous: { printed: number | null; md: string; pagina: number } | null = null;
  let lastPrinted: { printed: number; pagina: number } | null = null;
  for (const page of sorted) {
    const printed = printedNumber(page.md);
    if (previous && printed !== null && previous.printed === printed) {
      const a = lineSet(previous.md);
      const b = lineSet(page.md);
      const common = [...a].filter((l) => b.has(l)).length;
      if (common / Math.max(1, Math.min(a.size, b.size)) >= 0.7) {
        warnings.push(`Página ${page.pagina} do PDF repete a ${previous.pagina} (impressa ${printed}); descartada.`);
        // A página repetida gastou uma página do PDF sem avançar o número impresso: o salto que vier depois é lacuna.
        lastPrinted = { printed, pagina: page.pagina };
        continue;
      }
    }
    const gap = lastPrinted !== null && printed !== null && printed - lastPrinted.printed > page.pagina - lastPrinted.pagina;
    if (gap) warnings.push(`Faltam as páginas impressas ${lastPrinted!.printed + 1} a ${printed! - 1} entre as páginas ${lastPrinted!.pagina} e ${page.pagina} do PDF.`);
    out.push(gap ? { ...page, lacuna: [lastPrinted!.printed + 1, printed! - 1] as const } : page);
    previous = { printed, md: page.md, pagina: page.pagina };
    if (printed !== null) lastPrinted = { printed, pagina: page.pagina };
  }
  return out;
}

/** Monta as questões a partir das páginas lidas (na ordem do PDF) e do sumário. */
export function montarLivro(paginas: readonly PaginaLida[], sumario: readonly EntradaSumario[]): AssembleResult {
  const warnings: string[] = [];
  const lines = ordenarPaginas(paginas, warnings).flatMap((page) => [...(page.lacuna ? [{ pagina: page.pagina, texto: "", lacuna: true, faltam: page.lacuna } as Linha] : []), ...linhasDaPagina(page)]);

  const done: { entry: EntradaSumario | null; b: Building }[] = [];
  let pointer = 0;
  let cur: Building | null = null;
  let lastEntry: EntradaSumario | null = null;
  let ended = false;
  let orphan = false;

  const close = () => {
    if (cur) done.push({ entry: cur.entry, b: cur });
    cur = null;
  };

  const open = (numero: number, pagina: number): Building => {
    // O sumário é a ordem do livro: a próxima entrada com este número, perto da página.
    let found = -1;
    for (let k = pointer; k < Math.min(sumario.length, pointer + 8); k++) {
      const e = sumario[k]!;
      if (e.questao === numero && Math.abs(e.paginaImpressa - 3 - pagina) <= 2) {
        found = k;
        break;
      }
    }
    if (found < 0) {
      for (let k = pointer; k < Math.min(sumario.length, pointer + 8); k++) {
        if (sumario[k]!.questao === numero) {
          found = k;
          break;
        }
      }
    }
    const avisos: string[] = [];
    let entry: EntradaSumario | null = null;
    if (found >= 0) {
      entry = sumario[found]!;
      pointer = found + 1;
      lastEntry = entry;
    } else {
      avisos.push("sem-sumario");
      warnings.push(`Questão ${numero} (p. ${pagina}) não casa com o sumário.`);
    }
    return {
      entry,
      numero,
      paginaInicio: pagina,
      paginas: new Set([pagina]),
      stmt: acc(),
      items: [],
      itemIndices: [],
      sols: new Map(),
      solPreamble: acc(),
      part: "stmt",
      currentSol: null,
      avisos,
    };
  };

  for (const line of lines) {
    const t = clean(line.texto);
    const head = line.texto.trim();
    if (line.lacuna) {
      if (cur && !cur.avisos.includes("pagina-ausente-no-livro")) cur.avisos.push("pagina-ausente-no-livro");
      // A questão que abre numa página perdida não existe no scan: o que vem até a próxima "Questão N" é só a cauda dela.
      const next = sumario[pointer];
      if (next && line.faltam && next.paginaImpressa >= line.faltam[0] && next.paginaImpressa <= line.faltam[1]) {
        warnings.push(`A Questão ${next.questao} de ${next.ano} (capítulo "${next.capitulo}", impressa ${next.paginaImpressa}) abre numa página que o scan do livro perdeu; a cauda dela não é importada.`);
        pointer++;
        orphan = true;
      }
      continue;
    }
    if (orphan && !(HEAD_Q.test(head) && !line.figura)) continue;
    orphan = false;
    if (ended) continue;
    if (!line.figura && HEAD_END.test(head)) {
      close();
      ended = true;
      continue;
    }
    if (!line.figura) {
      if (HEAD_ANO.test(head) || HEAD_CAP.test(head)) continue;
      const hq = HEAD_Q.exec(head);
      if (hq) {
        close();
        cur = open(Number(hq[1]), line.pagina);
        continue;
      }
    }
    const b: Building | null = cur;
    if (!b) continue;
    b.paginas.add(line.pagina);
    if (!line.figura && HEAD_SOL.test(head)) {
      b.part = "sol";
      b.currentSol = null;
      continue;
    }
    if (b.part === "stmt" && !line.figura && b.itemIndices.length > 0) {
      // O "(0) Falso." que volta a um número já usado é o começo da solução, mesmo sem o cabeçalho "Solução:" (a visão o perdeu).
      const back = VEREDITO.exec(t);
      if (back && Number(back[1]) <= b.itemIndices[b.itemIndices.length - 1]!) {
        b.part = "sol";
        b.currentSol = null;
        b.avisos.push("solucao-sem-cabecalho");
      }
    }
    if (b.part === "stmt") {
      const m = !line.figura ? ITEM.exec(head) : null;
      const last = b.itemIndices.length > 0 ? b.itemIndices[b.itemIndices.length - 1]! : -1;
      if (m && Number(m[1]) > last) {
        const k = Number(m[1]);
        const a = acc();
        push(a, { pagina: line.pagina, texto: head.replace(ITEM, "$2") });
        b.items.push(a);
        b.itemIndices.push(k);
      } else if (b.items.length > 0) push(b.items[b.items.length - 1]!, line);
      else push(b.stmt, line);
    } else {
      const faixa = !line.figura ? VEREDITO_FAIXA.exec(t) : null;
      const m = !line.figura ? VEREDITO.exec(t) : null;
      const lastSol = b.currentSol ?? -1;
      if (faixa && Number(faixa[1]) <= Number(faixa[2]) && Number(faixa[1]) > lastSol) {
        // Um veredito só para vários itens: o mesmo texto de resolução vale para cada um deles.
        const a = acc();
        push(a, line);
        for (let k = Number(faixa[1]); k <= Number(faixa[2]); k++) b.sols.set(k, a);
        b.currentSol = Number(faixa[2]);
      } else if (m && Number(m[1]) > lastSol) {
        const k = Number(m[1]);
        const a = acc();
        // O "Falso." / "Verdadeiro." fica no texto da Resolução (não vira Resposta).
        push(a, line);
        b.sols.set(k, a);
        b.currentSol = k;
      } else if (b.currentSol !== null) push(b.sols.get(b.currentSol)!, line);
      else push(b.solPreamble, line);
    }
  }
  close();

  // Fecha: monta as questões, o sufixo das repetidas e os capítulos na ordem do sumário.
  const seen = new Map<string, number>();
  const chapters = new Map<string, { titulo: string; pagina: number; questoes: QuestaoLida[] }>();
  for (const { entry, b } of done) {
    const ano = entry?.ano ?? 0;
    const capTitulo = entry?.capitulo ?? "Sem capítulo";
    const baseKey = `ANPEC:${ano}:microeconomia:${b.numero}`;
    const n = (seen.get(baseKey) ?? 0) + 1;
    seen.set(baseKey, n);
    const sufixo = n > 1 ? `#${n}` : "";
    const avisos = [...b.avisos];

    const itemIndices = new Set(b.itemIndices);
    const itens: ItemLido[] = b.itemIndices.map((k, at) => {
      const a = b.items[at]!;
      const s = b.sols.get(k);
      return {
        indice: k,
        texto: join(a),
        figuras: a.figs,
        solucao: s ? join(s) : "",
        solucaoFiguras: s ? s.figs : [],
        paginasSolucao: s ? [...s.pages].sort((x, y) => x - y) : [],
      };
    });
    if (itens.length > 0) {
      for (const k of b.sols.keys()) if (!itemIndices.has(k)) avisos.push(`solucao-sem-item-${k}`);
      // O livro às vezes resolve a questão inteira de uma vez, sem "(0) Falso.": a solução fica na questão e nenhum item reclama.
      const wholeOnly = b.sols.size === 0 && join(b.solPreamble) !== "";
      if (!wholeOnly) for (const it of itens) if (it.solucao === "") avisos.push(`item-${it.indice}-sem-solucao`);
    }
    // Sem itens no enunciado: toda a solução vai para a questão (as soluções por item, se houver, entram no texto dela).
    let solText = join(b.solPreamble);
    let solFigs = [...b.solPreamble.figs];
    const solPages = new Set(b.solPreamble.pages);
    if (itens.length === 0 && b.sols.size > 0) {
      for (const [, s] of [...b.sols.entries()].sort((x, y) => x[0] - y[0])) {
        solText = `${solText}\n\n${join(s)}`.trim();
        solFigs = solFigs.concat(s.figs);
        for (const p of s.pages) solPages.add(p);
      }
    }
    // A figura numerada por nó: a da solução da questão sem itens segue a ordem do texto concatenado.
    const q: QuestaoLida = {
      capitulo: capTitulo,
      ano,
      numero: b.numero,
      sufixo,
      chave: `${baseKey}${sufixo}`,
      paginas: [...b.paginas].sort((x, y) => x - y),
      enunciado: join(b.stmt),
      figuras: b.stmt.figs,
      itens,
      solucao: solText,
      solucaoFiguras: solFigs,
      paginasSolucao: [...solPages].sort((x, y) => x - y),
      avisos,
    };
    let chapter = chapters.get(capTitulo);
    if (!chapter) {
      chapter = { titulo: capTitulo, pagina: b.paginaInicio, questoes: [] };
      chapters.set(capTitulo, chapter);
    }
    chapter.questoes.push(q);
  }
  // Capítulo = grupo de entradas seguidas do sumário; a ordem de aparição já é a do livro.
  void lastEntry;
  return { capitulos: [...chapters.values()], avisos: warnings };
}

// ─── Markdown da visão → LaTeX ──────────────────────────────────────────────

/** Tira de uma linha as notas `{{nota:…}}` (com chaves balanceadas dentro) e devolve o texto com um marcador no lugar de cada uma. */
function tirarNotas(s: string, marcador: (indice: number) => string): { texto: string; notas: string[] } {
  const notas: string[] = [];
  let texto = "";
  let i = 0;
  while (i < s.length) {
    const at = s.indexOf("{{nota:", i);
    if (at < 0) break;
    let depth = 0;
    let end = -1;
    for (let j = at + 2; j < s.length; j++) {
      if (s[j] === "{") depth++;
      else if (s[j] === "}") {
        if (depth === 0 && s[j + 1] === "}") {
          end = j;
          break;
        }
        depth--;
      }
    }
    if (end < 0) break;
    texto += s.slice(i, at) + marcador(notas.length);
    notas.push(s.slice(at + "{{nota:".length, end));
    i = end + 2;
  }
  return { texto: texto + s.slice(i), notas };
}

/** O trecho entre `$…$` que é prosa (duas palavras ou mais fora dos comandos) não é matemática: o `$` de abertura era dinheiro. */
const pareceProsa = (inner: string): boolean => (inner.replace(/\\[A-Za-z]+/g, " ").match(/[A-Za-zÀ-ÿ]{3,}/g) ?? []).length >= 2;

const MATH_SEGMENT = /\$\$([\s\S]+?)\$\$|(?<!\\)\$((?:\\.|[^$\\\n])+?)\$/g;

/** O texto fora da matemática: escapado, com ênfase simples. */
function proseToLatex(text: string): string {
  const escaped = escapeLatexText(text);
  return escaped
    .replace(/\*\*([^*]+)\*\*/g, "\\textbf{$1}")
    .replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s).,;:!?]|$)/g, "$1\\emph{$2}")
    .replace(/(^|[\s(])_([^_\s][^_]*?)_(?=[\s).,;:!?]|$)/g, "$1\\emph{$2}");
}

/**
 * O Markdown de uma página lida → LaTeX do texto. `$…$` ficam como estão; `$$…$$` vira `\[ … \]`; "- item" vira `itemize`;
 * `{{nota:…}}` vira ` \emph{(nota: …)}` (a trava da visão não aceita `\footnote`). As figuras (`[[figura:K]]`) são trocadas depois, pelo chamador.
 */
export function mdToLatex(md: string): string {
  const out: string[] = [];
  let list = false;
  const closeList = () => {
    if (list) out.push("\\end{itemize}");
    list = false;
  };
  const inline = (s: string): string => {
    let pos = 0;
    let res = "";
    const { texto: withoutNotes, notas: notes } = tirarNotas(s, (n) => `NOTAPH${n}XX`);
    const prose = (t: string): string => proseToLatex(t.replace(/\\\$/g, "$"));
    const re = new RegExp(MATH_SEGMENT.source, "g");
    for (let m = re.exec(withoutNotes); m !== null; m = re.exec(withoutNotes)) {
      if (m[2] !== undefined && pareceProsa(m[2])) {
        res += `${prose(withoutNotes.slice(pos, m.index))}\\$`;
        pos = m.index + 1;
        re.lastIndex = pos;
        continue;
      }
      res += prose(withoutNotes.slice(pos, m.index));
      const body = (m[1] ?? m[2]!).trim();
      const inMath: string[] = [];
      const cleaned = body.replace(/NOTAPH\d+XX/g, (w) => {
        inMath.push(w);
        return "";
      });
      res += m[1] !== undefined ? `\\[${cleaned.trim()}\\]` : `$${cleaned.trim()}$`;
      res += inMath.join("");
      pos = m.index + m[0].length;
    }
    res += prose(withoutNotes.slice(pos));
    return res.replace(/NOTAPH(\d+)XX/g, (_w, i: string) => ` \\emph{(nota: ${mdToLatex(notes[Number(i)]!).replace(/\n+/g, " ")})}`);
  };
  // `$$ … $$` em várias linhas vira uma linha só antes de separar por linha.
  const joined = md.replace(/\$\$([\s\S]+?)\$\$/g, (_w, body: string) => `$$${body.replace(/\s*\n\s*/g, " ")}$$`);
  const rows = joined.split("\n");
  for (let at = 0; at < rows.length; at++) {
    const line = rows[at]!.trim();
    if (/^\|.*\|$/.test(line)) {
      // Tabela em Markdown: as linhas seguidas que começam e terminam com "|" viram um `tabular`.
      closeList();
      const table: string[][] = [];
      while (at < rows.length && /^\|.*\|$/.test(rows[at]!.trim())) {
        const cells = rows[at]!.trim().slice(1, -1).split("|").map((c) => c.trim());
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) table.push(cells);
        at++;
      }
      at--;
      const cols = Math.max(...table.map((r) => r.length));
      out.push("\\begin{center}", `\\begin{tabular}{|${"c|".repeat(cols)}}`, "\\hline");
      for (const r of table) out.push(`${Array.from({ length: cols }, (_v, k) => inline(r[k] ?? "")).join(" & ")} \\\\ \\hline`);
      out.push("\\end{tabular}", "\\end{center}");
      continue;
    }
    if (line === "") {
      closeList();
      out.push("");
      continue;
    }
    if (/^\[\[figura:\d+\]\]$/.test(line)) {
      closeList();
      out.push(line);
      continue;
    }
    const li = /^[-•]\s+(.*)$/.exec(line);
    if (li) {
      if (!list) out.push("\\begin{itemize}");
      list = true;
      out.push(`  \\item ${inline(li[1]!)}`);
      continue;
    }
    closeList();
    out.push(inline(line));
  }
  closeList();
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** O rótulo de letra do item (0 = a). */
export const letraDoItem = (indice: number): string => LETTERS[indice] ?? "a";
