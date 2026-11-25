import "server-only";

import { prisma } from "@infrastructure/database/sqlite/client";
import type { StorageProvider } from "@/shared/ports";
import { asStorageKey, type AiImage, type AiProvider } from "@/shared/ports";
import { ARBITRATION_SCHEMA, parseArbitration, type Arbitration } from "@modules/questions/domain/subquestion-arbitration";
import { findMarkers, letterOf, prepare } from "@modules/questions/domain/subquestion-markers";
import type { StructureClassifier } from "@modules/recognition/application/arbitrate-structure";
import type { OpenedPdf } from "@modules/scan/application/pdf-document";

import { PdfjsDocumentReader } from "./pdfjs-document-reader";

/**
 * Mora no scan, e não no reconhecimento, porque recorta o PDF com o leitor do scan (e o scan já
 * depende do reconhecimento: o contrário fecharia um ciclo entre módulos).
 *
 * O classificador de estrutura por modelo de visão: o mesmo endpoint e o mesmo cliente do
 * reconhecimento matemático (`VisionMathRecognizer`), outro prompt — e uma resposta em JSON estrito.
 *
 * O recorte é o da questão no PDF, pelas âncoras do nó (ADR 0003): cada região vira uma imagem, em
 * ordem de leitura, com o mesmo `renderRegion` do scan. O prompt diz o que se quer (classificar) e o
 * que não se quer (transcrever); o texto extraído não vai junto, para a IA não repetir o texto que
 * o PDF já tem — só os rótulos que o texto achou, para a conferência.
 */

const DPI = 130;
/** Mais que isto num recorte é um capítulo inteiro, não uma questão. */
const MAX_REGIONS = 4;

const PROMPT =
  "Esta imagem é o recorte de uma questão de um livro de matemática, com uma lista de itens " +
  "marcados por letra: a), b), c)… Classifique a ESTRUTURA da lista. NÃO transcreva nem copie " +
  "nenhum texto da imagem.\n\n" +
  "- \"subquestoes\": os itens são partes que se resolvem cada uma por si (\"calcule\", \"determine\", " +
  "\"classifique em V ou F\", \"prove\"), e a questão se responde item a item.\n" +
  "- \"alternativas\": os itens são opções de uma questão de múltipla escolha, das quais só uma é " +
  "a resposta (a pergunta termina em \"é:\", \"assinale\", \"vale\"; os itens são números, " +
  "expressões ou frases curtas que respondem à mesma pergunta).\n" +
  "- \"nenhuma\": não há lista de itens com letra, ou a lista é outra coisa.\n\n" +
  "Responda só com JSON: {\"natureza\": \"subquestoes\" | \"alternativas\" | \"nenhuma\", " +
  "\"rotulos\": as letras da lista, na ordem em que aparecem na imagem (por exemplo [\"a\",\"b\",\"c\"]), " +
  "\"confianca\": de 0 a 1}.";

/**
 * Pergunta ao modelo de visão pela estrutura da lista, dados os recortes da questão. O prompt é um
 * só, para o script de correção (recorte pelo nó do acervo) e para a captura (recorte pelas regiões
 * do item do scan): o que muda é de onde vêm as imagens.
 */
export async function askStructure(
  provider: AiProvider,
  model: string,
  images: readonly AiImage[],
  statementLatex: string,
  signal?: AbortSignal,
): Promise<Arbitration | null> {
  const found = [...new Set(findMarkers(prepare(statementLatex)).filter((marker) => marker.kind === "letter").map(letterOf))];
  const hint = found.length > 0 ? `\n\n(O texto extraído do PDF achou os marcadores: ${found.join(", ")}.)` : "";

  const result = await provider.run({
    model,
    messages: [{ role: "user", content: PROMPT + hint, images: [...images] }],
    temperature: 0,
    maxTokens: 300,
    jsonSchema: { name: "estrutura_da_questao", schema: ARBITRATION_SCHEMA as unknown as Record<string, unknown> },
    ...(signal ? { signal } : {}),
  });
  return parseArbitration(result.text);
}

export class VisionStructureClassifier implements StructureClassifier {
  private readonly pdfs = new Map<string, Promise<OpenedPdf>>();

  constructor(
    private readonly provider: AiProvider,
    private readonly model: string,
    private readonly storage: StorageProvider,
    private readonly signal?: AbortSignal,
  ) {}

  async classify(question: { readonly nodeId: string; readonly statementLatex: string }): Promise<Arbitration | null> {
    const images = await this.cropsOf(question.nodeId);
    if (images.length === 0) throw new Error("o nó não tem âncora de questão para recortar");

    return askStructure(this.provider, this.model, images, question.statementLatex, this.signal);
  }

  /** As imagens do recorte: uma por região da questão, em ordem de leitura. */
  private async cropsOf(nodeId: string): Promise<AiImage[]> {
    const anchors = await prisma.documentNodeAnchor.findMany({
      where: { documentNodeId: nodeId, role: { in: ["PRIMARY", "CONTINUATION"] } },
      orderBy: { sortOrder: "asc" },
      select: {
        sourceAnchor: {
          select: {
            sourceAssetId: true,
            pageNumber: true,
            xNormalized: true,
            yNormalized: true,
            widthNormalized: true,
            heightNormalized: true,
          },
        },
      },
    });

    const images: AiImage[] = [];
    for (const { sourceAnchor } of anchors.slice(0, MAX_REGIONS)) {
      const pdf = await this.open(sourceAnchor.sourceAssetId);
      const data = await pdf.renderRegion(
        sourceAnchor.pageNumber,
        {
          x: sourceAnchor.xNormalized,
          y: sourceAnchor.yNormalized,
          width: sourceAnchor.widthNormalized,
          height: sourceAnchor.heightNormalized,
        },
        DPI,
      );
      images.push({ mimeType: "image/png", data });
    }
    return images;
  }

  private open(assetId: string): Promise<OpenedPdf> {
    let opened = this.pdfs.get(assetId);
    if (opened === undefined) {
      opened = (async () => {
        const asset = await prisma.asset.findUniqueOrThrow({ where: { id: assetId }, select: { storageKey: true } });
        const { content } = await this.storage.get(asStorageKey(asset.storageKey));
        return new PdfjsDocumentReader().open(content);
      })();
      this.pdfs.set(assetId, opened);
    }
    return opened;
  }

  async close(): Promise<void> {
    for (const opened of this.pdfs.values()) await (await opened).close();
    this.pdfs.clear();
  }
}
