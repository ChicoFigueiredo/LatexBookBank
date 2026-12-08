/**
 * Quem mais usa a IA local (ADR 0018). A placa de vídeo é uma só: a captura com visão, a montagem de
 * células da Conferência do Math Derive e o acervo digital (o `dag`) entram na mesma fila. Antes do
 * trabalho pesado de IA local, o app pausa os outros consumidores e os devolve depois.
 *
 * Cada consumidor é descrito por comandos, e não por código: trocar o `dag` por outro serviço é
 * configuração (`LOCAL_AI_CONSUMERS`), não commit.
 */

export interface LocalAiConsumer {
  readonly name: string;
  /** O comando que diz como o consumidor está; a saída é testada contra `runningPattern`. */
  readonly status: readonly string[];
  /** Expressão regular (multilinha) que casa quando o consumidor **está rodando**. */
  readonly runningPattern: string;
  readonly pause: readonly string[];
  readonly resume: readonly string[];
}

/** `dag controle` imprime uma linha por serviço; a da IA termina em `rodando` ou `pausada`. */
export const DEFAULT_CONSUMERS: readonly LocalAiConsumer[] = [
  {
    name: "dag",
    status: ["dag", "controle"],
    runningPattern: "^ia\\s.*rodando\\s*$",
    pause: ["dag", "controle", "ia", "pausar"],
    resume: ["dag", "controle", "ia", "ligar"],
  },
];

export interface ParsedConsumers {
  readonly consumers: readonly LocalAiConsumer[];
  /** Erros de configuração: o consumidor mal descrito é ignorado, e o resto vale. */
  readonly problems: readonly string[];
}

const isCommand = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length > 0 && value.every((part) => typeof part === "string" && part !== "");

/** `null` é o padrão; `off`/`none`/`[]`, ninguém; senão o JSON da lista. */
export function parseConsumers(raw: string | null): ParsedConsumers {
  if (raw === null) return { consumers: DEFAULT_CONSUMERS, problems: [] };
  const text = raw.trim();
  if (["off", "none", "false", "0", ""].includes(text.toLowerCase())) return { consumers: [], problems: [] };

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { consumers: DEFAULT_CONSUMERS, problems: ["LOCAL_AI_CONSUMERS não é JSON: valem os padrões"] };
  }
  if (!Array.isArray(json)) {
    return { consumers: DEFAULT_CONSUMERS, problems: ["LOCAL_AI_CONSUMERS precisa ser uma lista: valem os padrões"] };
  }

  const consumers: LocalAiConsumer[] = [];
  const problems: string[] = [];
  json.forEach((entry: unknown, index) => {
    const e = (typeof entry === "object" && entry !== null ? entry : {}) as Record<string, unknown>;
    const name = typeof e["name"] === "string" && e["name"] ? e["name"] : `#${index + 1}`;
    if (!isCommand(e["status"]) || !isCommand(e["pause"]) || !isCommand(e["resume"])) {
      problems.push(`${name}: status, pause e resume precisam ser listas de argumentos`);
      return;
    }
    const pattern = typeof e["runningPattern"] === "string" ? e["runningPattern"] : "rodando";
    try {
      new RegExp(pattern, "m");
    } catch {
      problems.push(`${name}: runningPattern não é uma expressão regular`);
      return;
    }
    consumers.push({ name, status: e["status"], runningPattern: pattern, pause: e["pause"], resume: e["resume"] });
  });
  return { consumers, problems };
}
