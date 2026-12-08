import "server-only";

import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";

import { aiProvider, visionRecognizer } from "@infrastructure/composition";
import { JsonArbitrationCache } from "@modules/recognition/infrastructure/json-arbitration-cache";
import type { MathPass, SemanticPass, StructurePass } from "@modules/scan/application/run-scan";
import { createStructurePass } from "@modules/scan/application/structure-arbitration";
import { createMathPass } from "@modules/scan/application/math-recognition";
import { createSemanticPass } from "@modules/scan/application/semantic-review";

import { askStructure } from "./vision-structure-classifier";
import { env as appEnv } from "@/shared/config/env";

/**
 * A IA do scan vem do mesmo ambiente do agente e da captura (D3): qualquer endpoint
 * OpenAI-compatible — Ollama, vLLM, LM Studio, OpenRouter. Sem configuração, as passadas não
 * existem e o scan é só determinístico; nada aqui depende de internet.
 *
 * As peças vêm da raiz de composição: o critério de "visão configurada" é o mesmo da tela que
 * oferece "Reconhecer matemática", e não uma quarta cópia dele.
 */

export function semanticPassFromEnv(): SemanticPass | null {
  const model = appEnv().aiModel;
  if (model === null) return null;
  try {
    const provider = aiProvider();
    return provider === null ? null : createSemanticPass(provider, model);
  } catch {
    // Configuração incompleta (endpoint que exige chave, sem chave): sem desempate, sem falha.
    return null;
  }
}

/** Uma linha por item lido (`AI_ITEM_LOG`): o relatório de custo da nuvem conta estas linhas. O registro nunca derruba a leitura. */
function logItem(file: string, page: number): void {
  try {
    appendFileSync(file, `${Date.now()} ${page}\n`);
  } catch {
    // o registro não é motivo para parar a leitura
  }
}

export function mathPassFromEnv(): MathPass | null {
  try {
    // O mesmo provider da passada semântica e do agente (ARQ-07): a visão é outro modelo no
    // mesmo endpoint, não outro cliente.
    const vision = visionRecognizer();
    if (vision === null) return null;
    const { concurrency, saveBatch, itemLog } = appEnv().aiTuning;
    return createMathPass(vision.recognizer, vision.model, {
      concurrency,
      saveBatch,
      ...(itemLog === null ? {} : { onItemRead: (page: number) => logItem(itemLog, page) }),
    });
  } catch {
    // Endpoint que exige chave, sem chave: sem matemática, como a passada semântica — e não um
    // 401 em cada item da fila.
    return null;
  }
}

/**
 * O cache das respostas da IA sobre a estrutura das questões da captura. Arquivo próprio, e não o
 * do script de correção: os dois gravam o arquivo inteiro, e dois processos no mesmo arquivo
 * perderiam respostas um do outro.
 */
const STRUCTURE_CACHE_FILE = path.join("data", "scan-structure-cache.json");

/** O modelo de visão, a mesma configuração do reconhecimento matemático, perguntando pela estrutura. */
export function structurePassFromEnv(): StructurePass | null {
  const vision = appEnv().aiVisionModel;
  if (vision === null) return null;
  try {
    // A IA de visão local demora num recorte grande: o mesmo prazo do script de correção.
    const provider = aiProvider({ timeoutMs: 180_000 });
    if (provider === null) return null;
    return createStructurePass({
      providerId: provider.id,
      model: vision,
      asker: { ask: ({ crops, statementLatex }) => askStructure(provider, vision, crops, statementLatex) },
      cache: () => {
        mkdirSync(path.dirname(path.resolve(STRUCTURE_CACHE_FILE)), { recursive: true });
        return new JsonArbitrationCache(STRUCTURE_CACHE_FILE);
      },
    });
  } catch {
    // Endpoint que exige chave, sem chave: sem estrutura pela IA, como as outras passadas.
    return null;
  }
}
