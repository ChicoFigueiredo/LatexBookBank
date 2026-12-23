/**
 * O formato `.lbb` — **próprio e versionado**, não o schema do Prisma.
 *
 * É a decisão central da fase, e o motivo é simples de enunciar: se o portable fosse o schema de
 * runtime, toda migration viraria uma mudança de formato de arquivo, e um `.lbb` de três meses
 * atrás deixaria de abrir sem ninguém ter decidido isso. Um formato de intercâmbio que acompanha
 * o banco não é um formato de intercâmbio — é um dump.
 *
 * Aqui o schema muda quando **o formato** muda, e aí ganha versão nova. As duas projeções —
 * runtime → portable no export, portable → runtime no import — são o lugar onde a diferença entre
 * os dois mundos mora, e é de propósito que ela seja explícita e testável.
 *
 * Ver spec §7 · D18 · D37 · issue #115.
 */

/**
 * A versão do formato.
 *
 * **A v3 (#268, #269)** é a primeira que restaura de verdade. A v2 levava o corpo dos nós, as
 * âncoras e o PDF fonte, e perdia o resto no caminho: as figuras voltavam sem o nome que o LaTeX
 * cita (e toda questão com figura dava `File not found`), as figuras do scan e os recortes nem
 * viajavam, a capa sumia, e avaliações, variantes, revisões e templates ficavam de fora.
 *
 * **Só a v3 abre.** O projeto está no MVP e o backup vale daqui para frente (decisão do Chico,
 * 2026-10): um `.lbb` v1 ou v2 é recusado com mensagem, sem migrador. Um migrador teria de
 * inventar o que o arquivo antigo nunca teve — o nome das figuras, por exemplo —, e uma
 * restauração plausível e errada é pior que uma recusa clara.
 *
 * **A v4 (ADR 0024)** acrescenta o escopo — o arquivo é de uma biblioteca inteira ou de um livro
 * só — e as referências: os livros compartilhados com a biblioteca, as bibliotecas que ela inclui
 * e, em cada livro, com quem ele é compartilhado. Sobe de versão porque um app que só conhece a v3
 * abriria o `.lbb` de um livro como se fosse uma biblioteca nova, e isso é a restauração plausível e
 * errada que a regra acima recusa. **A v3 continua abrindo**: é o backup de antes, e lida como v4
 * sem referências e com escopo de biblioteca.
 */
export const PORTABLE_FORMAT_VERSION = 4;
export const KNOWN_FORMAT_VERSIONS = [3, 4] as const;

/**
 * O que o arquivo carrega: uma biblioteca inteira, que se importa como biblioteca nova, ou um
 * livro só (com o resolucionário, se pedido), que se importa **dentro** de uma biblioteca escolhida.
 */
export type PortableScope = "workspace" | "book";
/** Versões que existiram e deixaram de abrir — a recusa delas diz o que fazer, não só "não sei". */
export const RETIRED_FORMAT_VERSIONS = [1, 2] as const;

export interface PortableManifest {
  readonly formatVersion: number;
  /** Ausente na v3, que é sempre de biblioteca. */
  readonly scope?: PortableScope;
  /** Versão do app que exportou. Informativa: o formato é quem manda. */
  readonly appVersion: string;
  readonly exportedAt: string;
  readonly workspace: { readonly name: string; readonly slug: string };
  readonly counts: {
    readonly publications: number;
    readonly nodes: number;
    readonly questions: number;
    readonly options: number;
    readonly assets: number;
  };
  /** `sha256` do `data.json`, para detectar arquivo corrompido antes de lê-lo. */
  readonly dataChecksum: string;
  /** Todos os `sha256` de asset presentes no zip. */
  readonly assetChecksums: readonly string[];
}

/* ───────────────────────────── o dado portável ───────────────────────────── */

/**
 * A biblioteca inteira (v3, #269): o conteúdo **e** o que se fez com ele.
 *
 * Avaliações, variantes, revisões e templates entraram porque o `.lbb` é o backup declarado do
 * produto, e um backup que devolve os livros e perde as provas não restaura. O mapa de letras da
 * variante é o gabarito de uma prova que pode já ter ido para a sala — ele não se reconstrói pela
 * `seed` se o acervo mudou desde a impressão.
 */
export interface PortableWorkspace {
  readonly name: string;
  readonly slug: string;
  readonly description: string | null;
  /**
   * `IdBiblio` do legado. Atravessa porque é o que o import legado usa para saber que a biblioteca
   * já foi importada: sem ele, restaurar o backup e rodar o import do legado de novo duplicaria
   * a biblioteca inteira.
   */
  readonly legacyId: number | null;
  readonly legacySourcePath: string | null;
  readonly publications: readonly PortablePublication[];
  readonly tags: readonly PortableTag[];
  readonly assessments: readonly PortableAssessment[];
  readonly templates: readonly PortableTemplate[];
  readonly revisions: readonly PortableRevision[];
  /**
   * Os livros de outras bibliotecas compartilhados com esta (v4). Vão como referência, nunca como
   * cópia: o livro está no backup da biblioteca de origem. No destino, o compartilhamento é refeito
   * se o livro existir lá; se não, o relatório diz.
   */
  readonly sharedIn?: readonly PortableBookRef[];
  /** As bibliotecas que esta inclui (v4), por referência. */
  readonly includes?: readonly PortableLibraryRef[];
}

/** Uma biblioteca citada pelo arquivo, que pode existir ou não no destino. */
export interface PortableLibraryRef {
  readonly slug: string;
  readonly name: string;
}

/**
 * Um livro citado pelo arquivo, de outra biblioteca. O `id` é o do banco de origem — casa quando o
 * destino é o mesmo banco (restaurar o próprio backup) —; `legacyUuid`, ISBN e título são o que
 * casa em outro banco.
 */
export interface PortableBookRef {
  readonly id: string;
  readonly title: string;
  readonly isbn: string | null;
  readonly legacyUuid: string | null;
  readonly origin: PortableLibraryRef;
}

/**
 * Uma avaliação. As questões e as alternativas entram pela `ref` do arquivo: a avaliação
 * referencia o acervo, nunca o copia (schema §20), e o arquivo preserva isso.
 */
export interface PortableAssessment {
  readonly title: string;
  readonly subtitle: string | null;
  readonly notes: string | null;
  readonly sections: readonly PortableAssessmentSection[];
  readonly variants: readonly PortableVariant[];
}

export interface PortableAssessmentSection {
  readonly title: string | null;
  readonly sortKey: string;
  readonly items: readonly {
    /** A `ref` da questão. */
    readonly question: string;
    readonly sortKey: string;
    readonly points: number | null;
    /** As `ref` das alternativas que não se movem no sorteio. */
    readonly pinnedLastOptions: readonly string[];
    /**
     * O que o item diz das subquestões da questão (ADR 0012), só por exceção: a que fica de fora
     * da prova ou a que tem pontos próprios. Entrou na v3 sem subir a versão: o `.lbb` de antes
     * não o tem, e a leitura o completa com `[]` (todas entram, com a parte igual dos pontos).
     */
    readonly subquestions: readonly {
      /** A `ref` da subquestão. */
      readonly question: string;
      readonly included: boolean;
      readonly points: number | null;
    }[];
  }[];
}

/** Uma impressão sorteada, com o mapa de letras — **o gabarito**. */
export interface PortableVariant {
  readonly label: string;
  readonly seed: number;
  readonly shuffleQuestions: boolean;
  readonly shuffleOptions: boolean;
  /** Embaralha as subquestões livres (ADR 0012). Completado com `false` num `.lbb` de antes. */
  readonly shuffleSubquestions: boolean;
  /** ISO 8601: quando a prova foi sorteada — quem corrige quer saber qual impressão é qual. */
  readonly createdAt: string;
  readonly questions: readonly {
    readonly question: string;
    readonly position: number;
    readonly options: readonly {
      readonly option: string;
      readonly displayedLabel: string;
      readonly position: number;
    }[];
    /**
     * A ordem impressa das subquestões, por pai (ADR 0012): o análogo do mapa de alternativas.
     * Completado com `[]` num `.lbb` de antes.
     */
    readonly subquestions: readonly {
      /** A `ref` da questão-pai cuja ordem esta linha descreve. */
      readonly parent: string;
      /** A `ref` da subquestão. */
      readonly subquestion: string;
      readonly displayedLabel: string;
      readonly position: number;
    }[];
  }[];
}

export interface PortableTemplate {
  readonly name: string;
  readonly audience: string;
  readonly preambleLatex: string | null;
  readonly optionsJson: string;
}

/**
 * O antes de uma mudança. `entity` é a `ref` da publicação, do nó, da questão ou da alternativa;
 * os ids de alternativa dentro do `snapshotJson` também viajam como `ref` e voltam como os ids do
 * banco de destino — é o que deixa "desfazer" funcionar depois do restore.
 */
export interface PortableRevision {
  readonly entityType: string;
  readonly entity: string;
  readonly revisionNumber: number;
  readonly origin: string;
  readonly summary: string;
  readonly snapshotJson: string;
  /** ISO 8601. */
  readonly createdAt: string;
}

export interface PortableTag {
  readonly name: string;
  readonly kind: string;
}

/**
 * Um arquivo do acervo, descrito pelo que o banco sabe dele — e endereçado pelo `sha256`.
 *
 * **O nome original e o MIME atravessam** (v3). O LaTeX cita a figura por
 * `assetLatexName(originalFilename, sha256, mimeType)`: um asset que voltasse sem nome viraria
 * `figura-<hash>.png`, e o `\includegraphics{fig3-<hash>.png}` que o enunciado grava deixaria de
 * casar. O MIME, pelo mesmo motivo, decide a extensão do nome — e não pode ser adivinhado pela
 * extensão do arquivo no zip, que é só cosmética.
 */
export interface PortableAsset {
  readonly sha256: string;
  /** `AssetKind` — `QUESTION_IMAGE`, `CROP`, `COVER`… Nunca um derivado de render. */
  readonly kind: string;
  readonly mimeType: string;
  readonly originalFilename: string | null;
  readonly width: number | null;
  readonly height: number | null;
  readonly metadataJson: string | null;
}

export interface PortablePublication {
  /**
   * Identidade **dentro do arquivo**, não do banco.
   *
   * Os uuids de runtime não atravessam: importar num workspace que já tem um deles seria colisão
   * artificial, e mantê-los amarraria o arquivo ao banco que o gerou. O que atravessa é `legacyId`
   * e `legacyUuid`, que são identidade de origem e a base da idempotência do import.
   */
  readonly ref: string;
  readonly title: string;
  readonly subtitle: string | null;
  readonly publisher: string | null;
  readonly legacyId: number | null;
  readonly legacyUuid: string | null;
  /** ISO 8601. */
  readonly legacyUpdatedAt: string | null;
  readonly metadataJson: string | null;

  /** A ficha catalográfica — o trabalho de quem cataloga, que o backup não pode perder. */
  readonly nickname: string | null;
  readonly isbn: string | null;
  readonly otherIdentifier: string | null;
  readonly edition: string | null;
  readonly editionYear: number | null;
  /**
   * A Convenção numérica do livro (ADR 0018): o separador decimal e o de milhar. Não é derivável do
   * texto, e a Conferência do Math Derive traduz os números do livro por ela.
   */
  readonly decimalSeparator?: string;
  readonly thousandsSeparator?: string;
  /** ISO 8601. */
  readonly publicationDate: string | null;
  readonly language: string | null;
  readonly series: string | null;
  readonly volume: string | null;
  readonly notes: string | null;
  /** Nomes, na ordem em que assinam. O `Author` é compartilhado e renasce por nome no destino. */
  readonly authors: readonly string[];
  /** O perfil de captura que o livro usa (D41). */
  readonly captureProfileId: string | null;
  /**
   * A `ref` do livro que este resolve (ADR 0013), quando é um livro de resoluções. Sem o campo no
   * arquivo, `null`: a versão do formato não sobe, porque ler sem ele continua certo.
   */
  readonly resolvesRef?: string | null;

  /**
   * Os arquivos do livro (v3): a capa, os PDFs fonte, as figuras do scan, os recortes das âncoras.
   *
   * Os ponteiros abaixo — e os das âncoras — citam um `sha256` desta lista ou dos assets das
   * questões deste livro. Um hash citado e não descrito em nenhum dos dois é arquivo corrompido.
   */
  readonly assets: readonly PortableAsset[];
  /** O `sha256` da capa. */
  readonly coverAsset: string | null;
  /** O `sha256` do PDF fonte (D44). */
  readonly sourcePdfAsset: string | null;

  readonly nodes: readonly PortableNode[];
  /** As bibliotecas com que este livro é compartilhado (v4), por referência. */
  readonly sharedWith?: readonly PortableLibraryRef[];
}

export interface PortableNode {
  readonly ref: string;
  readonly parentRef: string | null;
  readonly kind: string;
  readonly title: string | null;
  readonly slug: string | null;
  readonly sortKey: string;
  readonly numberingStyle: string;
  readonly originalLabel: string | null;
  readonly legacyId: number | null;
  /**
   * ISO 8601, ou `null` para o nó vivo. **A lixeira atravessa** (v3): excluir tira das telas, não
   * do acervo, e uma avaliação ou uma revisão podem citar a questão excluída.
   */
  readonly deletedAt: string | null;
  readonly question: PortableQuestion | null;
  /** O corpo do nó estrutural (ADR 0001). Vazio é "sem corpo". */
  readonly bodyLatex: string;
  /** As âncoras do nó, em ordem e com papel (D50). */
  readonly anchors: readonly PortableAnchor[];
}

/** Uma âncora de origem, com o PDF endereçado pelo hash — nunca por caminho. */
export interface PortableAnchor {
  readonly asset: string;
  /** O `sha256` do recorte guardado (a figura do scan, por exemplo), quando há um. */
  readonly cropAsset: string | null;
  readonly pageNumber: number;
  readonly box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly rotation: number | null;
  readonly role: string;
  readonly sourceText: string | null;
  readonly extractionMethod: string | null;
  readonly extractionModel: string | null;
  readonly metadataJson: string | null;
}

export interface PortableQuestion {
  readonly ref: string;
  readonly type: string;
  readonly nickname: string | null;
  readonly statementLatex: string;
  readonly solutionLatex: string;
  /**
   * A resposta final (CONTEXT.md, *Resposta*). Entrou na v3 **sem subir a versão**: um `.lbb` v3
   * de antes dela não tem o campo, e a leitura o completa com `""` — a questão daquele backup não
   * tinha resposta. É o único campo que a leitura completa (ver `portable-validation`).
   */
  readonly answerLatex: string;
  readonly complementLatex: string;
  readonly originalLatex: string | null;
  /**
   * Da questão-pai (ADR 0012): as instruções para a avaliação e o sinal de embaralhável. E da
   * subquestão: se é presa. A relação pai-filha em si é a do nó (`parentRef`). Entraram na v3 sem
   * subir a versão, como a resposta: o `.lbb` de antes não os tem, e a leitura os completa com
   * `null`, `false` e `false` — a questão daquele backup não tinha subquestões.
   */
  readonly instructionsLatex: string | null;
  readonly shuffleSubquestions: boolean;
  readonly boundToParent: boolean;
  readonly difficulty: number;
  readonly year: number | null;
  readonly board: string | null;
  readonly institution: string | null;
  readonly role: string | null;
  readonly roleLevel: string | null;
  readonly publisher: string | null;
  readonly videoUrl: string | null;
  readonly status: string;
  readonly validationStatus: string;
  readonly legacyId: number | null;
  readonly tags: readonly string[];
  readonly options: readonly PortableOption[];
  /** Os arquivos da questão, descritos — o `sha256` é o endereço, **nunca** caminho. */
  readonly assets: readonly PortableAsset[];
  /**
   * As Notas de errata (ADR 0027). Opcional, sem subir a versão: o app de antes ignora o campo, e o
   * arquivo sem ele é de uma questão sem nota.
   */
  readonly errataNotes?: readonly PortableErrata[] | undefined;
}

export interface PortableErrata {
  /** A célula que mostrou a errata. */
  readonly chave: string;
  readonly bookAnswer: string;
  readonly correctAnswer: string;
  readonly note: string;
  readonly createdBy: string;
}

export interface PortableOption {
  readonly ref: string;
  readonly sortKey: string;
  readonly statementLatex: string;
  readonly solutionLatex: string;
  readonly originalLatex: string | null;
  readonly isCorrect: boolean;
  readonly weight: number | null;
  readonly legacyId: number | null;
  /** A letra `a`–`e` do legado, só para auditoria do import (issue #111). */
  readonly legacyMarcacao: string | null;
}

/* ─────────────────────────────── versionamento ─────────────────────────────── */

export class UnknownFormatVersionError extends Error {
  constructor(readonly found: unknown) {
    super(
      `Este arquivo declara \`formatVersion\` ${JSON.stringify(found)}, que esta versão do ` +
        `LatexBookBank não conhece (conhecidas: ${KNOWN_FORMAT_VERSIONS.join(", ")}). ` +
        "Atualize o aplicativo — o arquivo não é aberto por tentativa.",
    );
    this.name = "UnknownFormatVersionError";
  }
}

/**
 * Um `.lbb` de uma versão que existiu e não abre mais.
 *
 * Separado do "não conheço" porque o conselho é o oposto: lá, atualizar o app; aqui, exportar de
 * novo com o app de hoje. Uma mensagem que mandasse atualizar um app que já está atualizado
 * deixaria a pessoa sem saída.
 */
export class RetiredFormatVersionError extends Error {
  constructor(readonly found: number) {
    super(
      `Este arquivo é um .lbb v${found}, de antes de o backup levar figuras, capas, avaliações e ` +
        `revisões. Esta versão do LatexBookBank só abre .lbb v${PORTABLE_FORMAT_VERSION}: exporte ` +
        "a biblioteca de novo pelo app atualizado e importe o arquivo novo.",
    );
    this.name = "RetiredFormatVersionError";
  }
}

/**
 * O arquivo não é o que diz ser. Com `expected` e `actual`, é um checksum ou um nome que não
 * confere; só com `what`, é a frase inteira do que está errado (schema, JSON, entrada estranha).
 */
export class CorruptArchiveError extends Error {
  constructor(what: string, expected?: string, actual?: string) {
    super(
      expected === undefined || actual === undefined
        ? `O arquivo está corrompido: ${what}.`
        : `O arquivo está corrompido: ${what} não confere. ` +
            `Esperado \`${expected.slice(0, 12)}…\`, encontrado \`${actual.slice(0, 12)}…\`.`,
    );
    this.name = "CorruptArchiveError";
  }
}

/**
 * O arquivo passa de um teto: tamanho de uma entrada, total descompactado ou quantidade de
 * entradas. Separado do "corrompido" porque a resposta HTTP é outra (413), e porque um zip bomb
 * pode ser um zip perfeitamente válido.
 */
export class ArchiveTooLargeError extends Error {
  constructor(what: string) {
    super(`O arquivo é grande demais para importar: ${what}.`);
    this.name = "ArchiveTooLargeError";
  }
}

/**
 * A biblioteca não cabe num `.lbb` que o próprio app aceitaria de volta (SEC-03).
 *
 * A exportação confere os tetos da leitura antes de entregar o arquivo: gerar um backup que o
 * import recusa é pior que recusar na hora, porque a pessoa só descobre no dia de restaurar.
 */
export class ExportTooLargeError extends Error {
  constructor(what: string) {
    super(
      `A biblioteca é grande demais para um .lbb que o app consiga importar de volta: ${what}. ` +
        `Divida o acervo em bibliotecas menores, ou tire da biblioteca os PDFs que não precisam viajar.`,
    );
    this.name = "ExportTooLargeError";
  }
}

/**
 * Aceita a versão, ou recusa.
 *
 * **Nunca adivinha.** Um arquivo de versão futura pode ter campo que este código leria errado, e
 * ler errado é pior que não ler: o usuário ficaria com um workspace parcialmente importado,
 * plausível o bastante para ninguém desconfiar.
 */
export function assertKnownVersion(version: unknown): asserts version is number {
  if ((RETIRED_FORMAT_VERSIONS as readonly unknown[]).includes(version)) {
    throw new RetiredFormatVersionError(version as number);
  }
  if (
    typeof version !== "number" ||
    !(KNOWN_FORMAT_VERSIONS as readonly number[]).includes(version)
  ) {
    throw new UnknownFormatVersionError(version);
  }
}

/**
 * A extensão do arquivo dentro do zip, pelo MIME.
 *
 * Cosmética — o endereço é o hash e o MIME viaja no dado —, mas é ela que deixa o zip navegável à
 * mão. MIME fora da tabela vira `.bin`: a extensão é uma lista fechada, e o import recusa nome de
 * arquivo que não esteja nela.
 */
const ARCHIVE_EXTENSION_BY_MIME: Readonly<Record<string, string>> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/svg+xml": ".svg",
  "application/pdf": ".pdf",
  "application/postscript": ".eps",
  "application/x-tex": ".tex",
  "application/json": ".json",
  "text/plain": ".txt",
};

export const archiveExtensionFor = (mimeType: string): string =>
  ARCHIVE_EXTENSION_BY_MIME[mimeType] ?? ".bin";

/** As extensões que um `.lbb` pode ter em `assets/` — todas as que `archiveExtensionFor` produz. */
export const ARCHIVE_EXTENSIONS: ReadonlySet<string> = new Set([
  ...Object.values(ARCHIVE_EXTENSION_BY_MIME),
  ".bin",
]);

/**
 * Onde um asset mora dentro do zip.
 *
 * Os dois primeiros caracteres do hash viram diretório: um workspace com dez mil assets num só
 * diretório é lento de listar em qualquer sistema de arquivos, e o zip é extraído em algum.
 */
export function assetPath(sha256: string, extension: string): string {
  const clean = extension.startsWith(".") ? extension : extension ? `.${extension}` : "";
  return `assets/${sha256.slice(0, 2)}/${sha256}${clean}`;
}

/** O `.lbb` de um livro entra numa biblioteca que já existe, e o pedido não disse qual (ADR 0024). */
export class BookArchiveNeedsLibraryError extends Error {
  constructor() {
    super("Este arquivo é de um livro só: escolha em qual biblioteca ele entra.");
    this.name = "BookArchiveNeedsLibraryError";
  }
}

/** O `.lbb` de uma biblioteca inteira vira biblioteca nova; não entra dentro de outra. */
export class LibraryArchiveIntoLibraryError extends Error {
  constructor() {
    super(
      "Este arquivo é de uma biblioteca inteira: ele vira uma biblioteca nova, e não entra dentro de outra.",
    );
    this.name = "LibraryArchiveIntoLibraryError";
  }
}
