import { createHash } from "node:crypto";

import type { Cause } from "./cause";
import type { Verdict } from "./engine";

/**
 * O pedido ao Acervo de Células do Math Derive (o registro central na VPS do dono; ADR 0025 do Math
 * Derive e seção 4.6 da proposta de integração). Aqui só a forma pura: como uma Célula do LBB vira a
 * célula do acervo, que `cell_id` ela leva, em que notebook ela cai e como o lote se divide. Nada de
 * rede, banco ou chave.
 */

/** O teto do pedido que o acervo aceita é 2 MB; o app divide antes, com folga. */
export const MAX_REQUEST_BYTES = 1_900_000;
/** Células por pedido do lote. */
export const BLOCK_SIZE = 200;

/** O que o banco guarda de uma célula de cálculo elegível ao envio (nível Conferida ou Confirmada). */
export interface AcervoCellSource {
  readonly publicationId: string;
  readonly nodeId: string;
  readonly chave: string;
  readonly position: number;
  readonly entrada: string;
  readonly latex: string | null;
  readonly expectedJson: string | null;
  readonly verdict: Verdict | null;
  readonly unicodeOutput: string | null;
  readonly latexOutput: string | null;
  readonly unicodeSeal: string | null;
  readonly latexSeal: string | null;
  readonly parity: boolean | null;
  readonly cause: Cause | null;
  readonly confirmedBy: string | null;
  readonly confirmedAt: Date | null;
  readonly conferredAt: Date | null;
  readonly engineVersion: string | null;
}

export interface AcervoCell {
  readonly cell_id: string;
  readonly origem: "latexbookbank";
  readonly posicao: number;
  readonly tipo: "calc";
  readonly entrada: string;
  readonly origem_ref: {
    readonly chave: string;
    readonly item: string;
    readonly publicacao: string;
    readonly no: string;
    /** `null` na Conferida (ninguém olhou); nunca string vazia. */
    readonly confirmado_por: string | null;
  };
  readonly metadados: Readonly<Record<string, unknown>>;
  readonly execucao: {
    readonly motor_versao: string;
    readonly estado: "ok" | "erro" | "sem_resposta";
    readonly confere: "bateu" | "falhou" | "sem_gabarito";
    readonly causa: string | null;
    readonly saida: Readonly<Record<string, unknown>>;
    readonly em?: string;
  };
  readonly em?: string;
}

export interface BuiltCell {
  readonly cellId: string;
  readonly chapter: number;
  readonly nodeId: string;
  readonly chave: string;
  readonly cell: AcervoCell;
  /** O hash do pedido da célula sem as datas: o que decide se há o que reenviar. */
  readonly hash: string;
}

export interface InvalidCell {
  readonly invalid: string;
  readonly chave: string;
  readonly nodeId: string;
}

const CELL_ID = /^[A-Za-z0-9._-]+$/;

/**
 * `lbb-` + a chave com `#` trocado por `-`; só letras, dígitos, `.`, `-` e `_`. A chave com outro sinal (a subquestão
 * `e13(a`, o espaço de `tCorollary 1`, o acento) perde o acento, troca cada trecho proibido por `_` e ganha `_` + 8 hex
 * do sha256 da chave: duas chaves nunca dão o mesmo id, e as chaves que já cabiam guardam o id de antes.
 */
export function cellIdOf(chave: string): string {
  const id = `lbb-${chave.replace(/#/g, "-")}`;
  if (CELL_ID.test(id)) return id;
  const safe = id.normalize("NFD").replace(/\p{M}+/gu, "").replace(/[^A-Za-z0-9._-]+/g, "_");
  const tag = createHash("sha256").update(chave, "utf8").digest("hex").slice(0, 8);
  return `${safe}_${tag}`;
}

/** O número do capítulo na chave (`cap01-s02.e3#1` é o 1); sem ele a célula não tem notebook. */
export function chapterOfChave(chave: string): number | null {
  const match = /^cap(\d+)-/.exec(chave);
  return match ? Number(match[1]) : null;
}

export const notebookSlug = (chapter: number): string => `cap${String(chapter).padStart(2, "0")}`;

const CAUSE_NAMES: Readonly<Record<Cause, string>> = {
  CAPTURA: "captura",
  ERRATA: "errata",
  TRANSCRICAO: "transcricao",
  MOTOR: "motor",
};

function parseJson(text: string | null): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** O item da chave: tudo antes do `#`. */
const itemOf = (chave: string): string => chave.split("#")[0] as string;

/** A célula do LBB no formato do acervo; `InvalidCell` quando ela não cabe (chave sem capítulo). */
export function buildAcervoCell(source: AcervoCellSource): BuiltCell | InvalidCell {
  const where = { chave: source.chave, nodeId: source.nodeId };
  const cellId = cellIdOf(source.chave);
  const chapter = chapterOfChave(source.chave);
  if (chapter === null) return { ...where, invalid: `chave ${JSON.stringify(source.chave)} sem capítulo (capNN-)` };

  const confirmedBy = source.confirmedBy?.trim() ? source.confirmedBy.trim() : null;
  const expected = parseJson(source.expectedJson);
  const output = source.unicodeOutput;
  const estado = output === null ? "sem_resposta" : /^(Erro|inválida)/.test(output) ? "erro" : "ok";
  const confere = source.verdict === "ok" ? "bateu" : source.verdict === "falhou" ? "falhou" : "sem_gabarito";
  const causa =
    source.cause !== null
      ? CAUSE_NAMES[source.cause]
      : source.verdict === "gabarito_suspeito" || source.verdict === "figura"
        ? source.verdict
        : null;

  // A data da conferência (Conferida) ou do aceite (Confirmada). Sem ela o acervo põe "agora".
  const when = confirmedBy !== null ? (source.confirmedAt ?? source.conferredAt) : source.conferredAt;
  const em = when ? { em: when.toISOString() } : {};

  const bare: AcervoCell = {
    cell_id: cellId,
    origem: "latexbookbank",
    posicao: source.position,
    tipo: "calc",
    entrada: source.entrada,
    origem_ref: {
      chave: source.chave,
      item: itemOf(source.chave),
      publicacao: source.publicationId,
      no: source.nodeId,
      confirmado_por: confirmedBy,
    },
    metadados: {
      ...(source.latex !== null ? { latex: source.latex } : {}),
      ...(expected !== null ? { gabarito: expected } : {}),
    },
    execucao: {
      motor_versao: source.engineVersion ?? "desconhecido",
      estado,
      confere,
      causa,
      saida: {
        saida_unicode: source.unicodeOutput,
        saida_latex: source.latexOutput,
        selo_unicode: source.unicodeSeal,
        selo_latex: source.latexSeal,
        paridade: source.parity,
      },
    },
  };
  const hash = createHash("sha256").update(JSON.stringify(bare), "utf8").digest("hex").slice(0, 32);
  const cell: AcervoCell = {
    ...bare,
    ...em,
    execucao: { ...bare.execucao, ...em },
  };
  return { cellId, chapter, nodeId: source.nodeId, chave: source.chave, cell, hash };
}

export const isInvalid = (value: BuiltCell | InvalidCell): value is InvalidCell => "invalid" in value;

// ─── Onde cada livro mora no acervo ─────────────────────────────────────────

/** A entrada de `livros/publicacoes.json` do Math Derive: `"fme/v01"` ou `{ pasta, perfil? }`. */
export interface PublicationMapping {
  readonly colecao: string;
  readonly grupo: string;
}

export type PublicationMap = ReadonlyMap<string, PublicationMapping>;

/** Lê o `publicacoes.json`; entrada que não tem `colecao/grupo` fica de fora (livro sem mapeamento). */
export function parsePublicationMap(text: string): PublicationMap {
  const json: unknown = JSON.parse(text);
  const table =
    typeof json === "object" && json !== null && "publicacoes" in json
      ? (json as { publicacoes: unknown }).publicacoes
      : null;
  const map = new Map<string, PublicationMapping>();
  if (typeof table !== "object" || table === null) return map;
  for (const [id, value] of Object.entries(table)) {
    const folder =
      typeof value === "string"
        ? value
        : typeof value === "object" && value !== null && typeof (value as { pasta?: unknown }).pasta === "string"
          ? (value as { pasta: string }).pasta
          : null;
    const parts = folder?.split("/").filter(Boolean) ?? [];
    if (parts.length === 2) map.set(id, { colecao: parts[0] as string, grupo: parts[1] as string });
  }
  return map;
}

/** Física: coleção de um livro só (pasta `v01`) ou de vários volumes (`VOLUME_NAMES`); os nomes são os de `FISICA` no `migrar.py`. */
const PHYSICS_SINGLE: Readonly<Record<string, readonly [string, string]>> = {
  "halliday-fundamentals": ["Fundamentals of Physics — Halliday, Resnick and Walker", "Halliday (en)"],
  "young-freedman": ["University Physics (13th ed.) — Young e Freedman", "Young e Freedman"],
  "feynman-dicas": ["Dicas de Física — Feynman", "Feynman Dicas de Física"],
};
/** Física em vários volumes (`v01`…): o nome da coleção; o do livro vem de `VOLUME_NAMES`. */
const PHYSICS_VOLUMES: Readonly<Record<string, string>> = {
  "halliday-fundamentos": "Fundamentos de Física — Halliday, Resnick e Walker",
  ramalho: "Os Fundamentos da Física — Ramalho, Nicolau e Toledo",
};
/**
 * Os nomes que o `migrar.py` do Math Derive usa (e a área de cada coleção): o acervo cria a coleção, o
 * livro e a área com eles quando faltam. Coleção fora daqui vai pelo slug e sem área.
 */
const COLLECTION_NAMES: Readonly<Record<string, string>> = {
  fme: "Fundamentos da Matemática Elementar",
  baldor: "Baldor",
  stewart: "Cálculo — James Stewart (7ª ed.)",
  larson: "Cálculo — Larson e Edwards",
  guidorizzi: "Um Curso de Cálculo — Guidorizzi (6ª ed.)",
  "elon-analise-real": "Análise Real — Elon Lages Lima",
  "elon-curso-analise": "Curso de Análise — Elon Lages Lima",
  "apostila-kroton-cdi": "Cálculo Diferencial e Integral — Kroton",
  ...PHYSICS_VOLUMES,
};
/** Estatística: um livro por coleção (pasta `v01`): nome da coleção e nome curto do livro. */
const STATISTICS: Readonly<Record<string, readonly [string, string]>> = {
  "larson-farber": ["Estatística Aplicada — Larson e Farber (6ª ed.)", "Larson e Farber"],
  "morettin-bussab": ["Estatística Básica — Morettin e Bussab", "Morettin e Bussab"],
  devore: ["Probabilidade e Estatística para Engenharia e Ciências — Devore", "Devore"],
  salsa: ["Probabilidade e Estatística — Salsa", "Salsa"],
  anpec: ["Questões ANPEC: Estatística", "ANPEC"],
  gujarati: ["Econometria Básica — Gujarati", "Gujarati"],
  pinheiro: ["Probabilidade e Estatística: Quantificando a Incerteza — Pinheiro", "Pinheiro"],
  morgado: ["Análise Combinatória e Probabilidade — Morgado", "Morgado"],
  ross: ["Probabilidade: Um Curso Moderno com Aplicações — Ross", "Ross"],
  "schaum-probabilidade-estatistica": ["Schaum's Outline of Probability and Statistics — Spiegel (3/E)", "Schaum Spiegel"],
  "schaum-probabilidade": ["Schaum's Outline of Probability — Lipschutz (3rd ed.)", "Schaum Lipschutz"],
};
/** Álgebra Linear: um livro por coleção (pasta `v01`), como a Estatística; os nomes são os de `ALGEBRA_LINEAR` no `migrar.py`. */
const LINEAR_ALGEBRA: Readonly<Record<string, readonly [string, string]>> = {
  "elon-algebra-linear": ["Álgebra Linear — Elon Lages Lima", "Elon Álgebra Linear"],
  "elon-geometria-analitica-algebra-linear": ["Geometria Analítica e Álgebra Linear — Elon Lages Lima", "Elon Geometria Analítica e Álgebra Linear"],
  "steinbruch-winterle": ["Introdução à Álgebra Linear — Steinbruch e Winterle", "Steinbruch e Winterle"],
  boldrini: ["Álgebra Linear — Boldrini", "Boldrini"],
  "schaum-algebra-linear": ["Álgebra Linear (Coleção Schaum, 4ª ed.) — Lipschutz e Lipson", "Schaum Lipschutz e Lipson"],
  "anton-rorres": ["Álgebra Linear com Aplicações — Anton e Rorres", "Anton e Rorres"],
  poole: ["Álgebra Linear — Poole", "Poole"],
  "larson-algebra-lineal": ["Fundamentos de Álgebra Lineal — Larson", "Larson Álgebra Lineal"],
  lang: ["Linear Algebra (3rd ed.) — Lang", "Lang"],
  strang: ["Linear Algebra and Its Applications — Strang", "Strang"],
  axler: ["Linear Algebra Done Right — Axler", "Axler"],
  "friedberg-insel-spence": ["Linear Algebra (4th ed.) — Friedberg, Insel e Spence", "Friedberg, Insel e Spence"],
  meyer: ["Matrix Analysis and Applied Linear Algebra — Meyer", "Meyer"],
  lay: ["Linear Algebra and Its Applications — Lay", "Lay"],
};
/** Equações Diferenciais: um livro por coleção (pasta `v01`); os nomes são os de `EQUACOES_DIFERENCIAIS` no `migrar.py`. */
const DIFFERENTIAL_EQUATIONS: Readonly<Record<string, readonly [string, string]>> = {
  "boyce-diprima": ["Equações Diferenciais Elementares e PVC — Boyce e DiPrima (11ª ed.)", "Boyce e DiPrima"],
  "schaum-equacoes-diferenciais": ["Schaum's Outline of Differential Equations — Bronson e Costa (5/E)", "Schaum Bronson e Costa"],
  "nagle-saff-snider": ["Equações Diferenciais — Nagle, Saff e Snider", "Nagle, Saff e Snider"],
  "reginaldo-santos-edo": ["Introdução às EDO — Reginaldo Santos", "Reginaldo Santos"],
  "zill-cullen": ["Equações Diferenciais — Zill e Cullen (3ª ed.)", "Zill e Cullen"],
  "djairo-neves": ["Equações Diferenciais Aplicadas — Djairo e Neves", "Djairo e Neves"],
  "apostila-patricia-edo": ["EDO — Patrícia Nunes", "Patrícia Nunes"],
  "apostila-medeiros-edo": ["EDO — Medeiros", "Medeiros"],
  "apostila-yartey-edo": ["Equações Diferenciais — Yartey", "Yartey"],
  "apostila-motta-edo": ["Equações Diferenciais: Introdução — Motta", "Motta"],
};
/** As coleções de um livro só (Estatística, Álgebra Linear, Equações Diferenciais e parte da Física): nome da coleção e nome curto do livro. */
const SINGLE_BOOK: Readonly<Record<string, readonly [string, string]>> = {
  ...STATISTICS,
  ...LINEAR_ALGEBRA,
  ...DIFFERENTIAL_EQUATIONS,
  ...PHYSICS_SINGLE,
};
const BOOK_NAMES: Readonly<Record<string, string>> = { algebra: "Álgebra", aritmetica: "Aritmética" };
/** Livro numerado (pasta `vNN`) → nome mostrado. */
const VOLUME_NAMES: Readonly<Record<string, string>> = {
  fme: "FME vol. {}",
  stewart: "Stewart vol. {}",
  larson: "Larson tomo {}",
  guidorizzi: "Guidorizzi vol. {}",
  "elon-analise-real": "Análise Real vol. {}",
  "elon-curso-analise": "Curso de Análise vol. {}",
  "apostila-kroton-cdi": "Kroton CDI vol. {}",
  "halliday-fundamentos": "Halliday vol. {}",
  ramalho: "Ramalho vol. {}",
};
/** A área de cada coleção na lateral do acervo; só uma sugestão para coleção que ainda não tem área. */
const AREAS: Readonly<Record<string, string>> = {
  fme: "ensino-medio",
  baldor: "ensino-basico",
  stewart: "calculo",
  larson: "calculo",
  guidorizzi: "calculo",
  "elon-analise-real": "analise",
  "elon-curso-analise": "analise",
  ...Object.fromEntries(Object.keys(STATISTICS).map((slug) => [slug, "estatistica"])),
  ...Object.fromEntries(Object.keys(LINEAR_ALGEBRA).map((slug) => [slug, "algebra-linear"])),
  // Equações Diferenciais: `calculo` até o Math Derive ter a área própria (#208).
  ...Object.fromEntries(Object.keys(DIFFERENTIAL_EQUATIONS).map((slug) => [slug, "calculo"])),
  "apostila-kroton-cdi": "calculo",
  ...Object.fromEntries([...Object.keys(PHYSICS_SINGLE), ...Object.keys(PHYSICS_VOLUMES)].map((slug) => [slug, "fisica"])),
};
/** Livro com área própria dentro da coleção: só para a Conferência (a lateral do acervo segue a área da coleção). */
const BOOK_AREAS: Readonly<Record<string, string>> = {
  // Matemática comercial e financeira: o gabarito `455%` vale pela última casa (Math Derive #198).
  "fme/v11": "financeira",
};
/**
 * A área de uma coleção (`calculo`, `analise`…), ou `undefined` se a coleção não tem. Vale para o acervo
 * e para a Conferência: o motor escolhe pela área a política de função automática (`g(2)` sem declaração).
 */
export const areaOf = (colecao: string): string | undefined => AREAS[colecao];
/** A área de um livro para a Conferência: a própria (`fme/v11` é `financeira`) ou a da coleção. */
export const areaOfBook = (colecao: string, grupo: string): string | undefined =>
  BOOK_AREAS[`${colecao}/${grupo}`] ?? areaOf(colecao);
/**
 * O que a IA das células precisa saber além das regras de sempre: a Física (números com unidade) e as
 * Equações Diferenciais (a variável independente é a do livro). Sai da área e da coleção, nunca do texto
 * da questão: o cache das células é chaveado pelo prompt, e quem não é destes assuntos tem de manter o
 * prompt de antes, byte a byte.
 */
export type TranscriptionTopic = "fisica" | "edo";

/** Os assuntos de um livro para o prompt das células; vazio para quase todos. */
export function topicsOfBook(colecao: string, grupo: string): readonly TranscriptionTopic[] {
  const topics: TranscriptionTopic[] = [];
  if (areaOfBook(colecao, grupo) === "fisica") topics.push("fisica");
  if (Object.hasOwn(DIFFERENTIAL_EQUATIONS, colecao)) topics.push("edo");
  return topics;
}

/** Os assuntos da publicação pelo `publicacoes.json`; vazio quando ela não está no mapa (o prompt comum). */
export function topicsOfPublication(map: PublicationMap | undefined, publicationId: string): readonly TranscriptionTopic[] {
  const mapping = map?.get(publicationId);
  return mapping === undefined ? [] : topicsOfBook(mapping.colecao, mapping.grupo);
}

const AREA_NAMES: Readonly<Record<string, string>> = {
  "ensino-basico": "Ensino Básico",
  "ensino-medio": "Ensino Médio",
  calculo: "Cálculo",
  analise: "Análise",
  estatistica: "Estatística",
  "algebra-linear": "Álgebra Linear",
  financeira: "Matemática Financeira",
  fisica: "Física",
};

export const collectionName = (colecao: string): string => COLLECTION_NAMES[colecao] ?? SINGLE_BOOK[colecao]?.[0] ?? colecao;

/** Os nomes que o `migrar.py` do Math Derive usa: o acervo cria a coleção e o livro com eles. */
export function bookName(mapping: PublicationMapping): string {
  const single = SINGLE_BOOK[mapping.colecao];
  if (single !== undefined && /^v\d+$/.test(mapping.grupo)) return single[1];
  const volume = VOLUME_NAMES[mapping.colecao];
  if (volume !== undefined && /^v\d+$/.test(mapping.grupo)) return volume.replace("{}", String(Number(mapping.grupo.slice(1))));
  return BOOK_NAMES[mapping.grupo] ?? mapping.grupo;
}

export interface AcervoNotebook {
  readonly colecao: string;
  readonly colecao_nome: string;
  readonly grupo: string;
  readonly grupo_tipo: "livro";
  readonly grupo_nome: string;
  readonly slug: string;
  readonly titulo: string;
  /** Sugestão de área para coleção ainda sem área (o acervo mantém a que já tem). */
  readonly area?: string;
  readonly area_nome?: string;
}

/** O notebook do capítulo: coleção e livro do `publicacoes.json`, slug `capNN`. */
export function notebookOf(mapping: PublicationMapping, chapter: number, chapterTitle: string | null): AcervoNotebook {
  const book = bookName(mapping);
  const area = areaOf(mapping.colecao);
  return {
    colecao: mapping.colecao,
    colecao_nome: collectionName(mapping.colecao),
    grupo: mapping.grupo,
    grupo_tipo: "livro",
    grupo_nome: book,
    slug: notebookSlug(chapter),
    titulo: `${book} — ${chapterTitle ?? `Cap. ${chapter}`}`,
    ...(area !== undefined ? { area, area_nome: AREA_NAMES[area] ?? area } : {}),
  };
}

// ─── O pedido e a resposta ──────────────────────────────────────────────────

export interface AcervoRequest {
  readonly notebook: AcervoNotebook;
  readonly celulas: readonly AcervoCell[];
}

export interface AcervoCellResult {
  readonly cell_id: string;
  readonly versao: number;
  readonly versao_nova: boolean;
  readonly execucao: string | null;
}

export interface AcervoResponse {
  readonly notebook_id: string;
  readonly celulas: readonly AcervoCellResult[];
}

export const requestBytes = (request: AcervoRequest): number => new TextEncoder().encode(JSON.stringify(request)).length;

export function chunk<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}
