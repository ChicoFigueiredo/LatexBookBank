import "server-only";

/**
 * Configuração de infraestrutura, lida do ambiente e validada uma vez.
 *
 * É isto que torna a subida para a nuvem uma troca de variáveis em vez de uma troca de código:
 * nenhum endereço aparece literal, e **não existe `if (isProduction)` decidindo infraestrutura**.
 * Trocar `STORAGE_ROOT` por um bucket ou `RENDERER_BASE_URL` por um droplet não toca em domínio.
 *
 * Validação escrita à mão, e não com Zod, de propósito: a spec reserva Zod para entrada e saída
 * de API, onde o schema é rico e o erro vai para o usuário. Aqui são cinco chaves e o erro vai
 * para quem está subindo o app — o custo de uma dependência não se paga.
 *
 * Ver `docs/_atual/_planejamento.md` §4.4 · D21.
 */

export interface AppEnv {
  /** Conexão do Prisma. SQLite no modo local (D24). */
  readonly databaseUrl: string;
  /** Raiz do `LocalFileStorageProvider`. Vira endpoint de bucket no modo cloud. */
  readonly storageRoot: string;
  /** Worker de render (Fase 6). `localhost:28900` em Docker local, droplet em produção. */
  readonly rendererBaseUrl: string | null;
  /** Segredo compartilhado com o worker. Nunca vai para o browser. */
  readonly rendererSecret: string | null;
  /** Endpoint OpenAI-compatible: OpenRouter, OpenAI, Ollama, LM Studio (D3). */
  readonly aiBaseUrl: string | null;
  readonly aiApiKey: string | null;
  readonly aiModel: string | null;
  /**
   * Liga o tool calling nativo quando o perfil não o assume.
   *
   * Existe por causa do Ollama: o perfil dele declara `false`, porque a maioria dos modelos
   * abertos não faz tool calling — mas `qwen3-coder:30b` e `devstral` fazem. Sem esta chave, o
   * perfil que protege o caso comum bloquearia o caso bom, e o modo ASK ficaria inútil na
   * máquina que é o ambiente primário (D21).
   */
  readonly aiToolCalling: boolean;
  /**
   * O modelo que enxerga: reconhece a matemática de um recorte (captura e scan).
   *
   * Outro modelo, e não o `AI_MODEL`: o bom de código raramente lê imagem. Passava por fora daqui,
   * lido cru em quatro lugares e sem `trim` — `AI_VISION_MODEL=" "` contava como configurado
   * (STE-12). Quem pergunta "a visão está disponível?" usa `visionConfigured`.
   */
  readonly aiVisionModel: string | null;
  /**
   * Os ajustes da IA remota (nuvem): pedidos em paralelo, nova tentativa, corpo extra, registros de custo.
   * Os padrões são o comportamento de sempre — um pedido por vez, gravação item a item, sem corpo extra.
   */
  readonly aiTuning: {
    /** `AI_CONCURRENCY`: quantos itens a passada de visão lê ao mesmo tempo (1 a 64). */
    readonly concurrency: number;
    /** `AI_SAVE_BATCH`: quantos itens lidos viram uma gravação só (num disco lento, uma espera em vez de muitas). */
    readonly saveBatch: number;
    /** `AI_RETRY_MAX`: novas tentativas diante de 429/5xx num endpoint remoto (0 desliga). */
    readonly retryMax: number;
    /** `AI_EXTRA_BODY`: objeto JSON mesclado ao corpo do pedido (OpenRouter: `provider`, `reasoning`). */
    readonly extraBody: Readonly<Record<string, unknown>> | null;
    /** `AI_COST_LOG`: arquivo que recebe uma linha por chamada, com o `usage.cost` do OpenRouter. */
    readonly costLog: string | null;
    /** `AI_ITEM_LOG`: arquivo que recebe uma linha por item lido pela passada de visão. */
    readonly itemLog: string | null;
    /**
     * `AI_HUB_QUEUE_KEY` (a chave do **miolo** do projeto no IA Hub, não a do `:4000`) e
     * `AI_HUB_QUEUE_URL`: com a chave, a espera por um pedido consulta a fila do Hub. `null` sem chave.
     */
    readonly hubQueue: { readonly url: string; readonly key: string } | null;
  };
  /**
   * Raiz da biblioteca Calibre desta máquina — a pasta que contém `metadata.db`.
   *
   * É o valor que a tela de importação oferece quando não há nada guardado no navegador, e o que
   * ela propõe quando o caminho guardado deixou de existir. E é a cerca do servidor (#256): só se
   * abre catálogo nesta pasta ou dentro dela, e sem ela nenhum catálogo abre. Fica aqui, e não no código, porque é
   * endereço de máquina: o acervo já mudou de lugar duas vezes (`/mnt/t` → `/mnt/bak` na
   * reinstalação, e o Calibre para `/mnt/e/Livros`), e de cada vez o conserto tem que ser uma
   * linha de configuração, não um commit.
   */
  readonly calibreLibraryRoot: string | null;
  /**
   * A pasta com os `*.traineddata` do tesseract, para o "Reconhecer texto (OCR)".
   *
   * Vira `TESSDATA_PREFIX` do processo filho. Vazio, o tesseract usa a pasta do sistema, que no
   * Ubuntu traz o inglês e pouco mais: o espanhol da melhor qualidade (`tessdata_best`) mora numa
   * pasta do usuário, e é endereço de máquina — por isso aqui e não no código.
   */
  readonly ocrTessdataDir: string | null;
  /** Quantas páginas o ocrmypdf reconhece ao mesmo tempo. `null`: o adaptador escolhe pelas CPUs. */
  readonly ocrJobs: number | null;
  /**
   * A autopausa térmica (ADR 0016): o trabalho pesado do app (visão na GPU, OCR na CPU) para
   * sozinho quando a máquina esquenta e volta quando esfria. Os padrões são os do dag. Valor
   * não numérico volta ao padrão aqui; a faixa válida é conferida por quem usa (`thermal-deps`).
   */
  readonly thermal: {
    /** `THERMAL_PAUSE=off` desliga a regra inteira. */
    readonly enabled: boolean;
    readonly pauseAboveC: number;
    readonly resumeAtOrBelowC: number;
    readonly windowS: number;
    readonly stabilityS: number;
    readonly restMs: number;
  };
  /**
   * Quem mais usa a IA local (a GPU é uma só) e o app pausa antes do trabalho pesado de IA, e devolve
   * depois (ADR 0018). JSON: lista de `{ name, status, runningPattern, pause, resume }`, cada comando
   * um array de argumentos. `null`: o padrão (o `dag` do acervo digital); `off` ou `[]`: ninguém.
   * É quem interpreta (`local-ai/domain/consumers.ts`); aqui só o texto.
   */
  readonly localAiConsumers: string | null;
  /**
   * A Conferência do Math Derive (ADR 0018): a pasta do repositório do Math Derive (o programa
   * `rodada_livro` e as instruções de transcrição moram nela), onde guardar as respostas da IA, e o
   * modelo que monta as células. Endereço de máquina, por isso aqui e não no código.
   */
  readonly mathDeriveDir: string | null;
  readonly mathDeriveCacheDir: string | null;
  readonly mathDeriveModel: string | null;
  /** Qual IA monta as células: `anthropic` (padrão, Haiku pela API) ou `ollama` (local, com a pausa do `dag`). */
  readonly mathDeriveAi: string | null;
  /** A profundidade do pensamento do Haiku: `low` ou `medium` (padrão). */
  readonly mathDeriveEffort: string | null;
  /** O teto de tokens de saída por chamada (openrouter e openai); sem ele, o padrão do transcritor. */
  readonly mathDeriveMaxTokens: number | null;
  /**
   * O Acervo de Células do Math Derive (o registro central na VPS do dono): a origem do serviço e a
   * chave do cliente `latexbookbank`. A chave vem direto de `MATH_ACERVO_KEY` ou de um arquivo
   * (`MATH_ACERVO_KEY_FILE`, lido por `readAcervoKey`); só o servidor a vê, nunca o browser, e ela
   * não entra em log, erro nem relatório.
   */
  readonly mathAcervoUrl: string | null;
  readonly mathAcervoKey: string | null;
  readonly mathAcervoKeyFile: string | null;
  /**
   * Qual instância é esta: `local` no uso de todo dia, `e2e` no servidor que o Playwright sobe.
   *
   * Existe para o E2E conferir, antes do primeiro teste, que está falando com o servidor dele —
   * banco e storage descartáveis — e não com o acervo (#241). Sem isso, a única garantia seria a
   * porta, e porta é convenção.
   */
  readonly instance: AppInstance;
  /** Onde o serviço de backup grava, e onde o diagnóstico procura o `backup-status.json`. */
  readonly backupDestination: string | null;
  /** De quantas em quantas horas o backup roda: passou disso, o indicador deixa de ser verde. */
  readonly backupIntervalHours: number;
  /** A versão do app, como o gerenciador de pacotes a expõe ao processo. */
  readonly appVersion: string;
  /**
   * O endereço **público** do app — a origem de onde os clientes de IA o alcançam
   * (`https://lbr.chicofigueiredo.com.br`), sem barra no fim e sem caminho.
   *
   * Existe porque o Caddy reescreve o `Host` para `127.0.0.1:<porta>` (`proxy.ts`, SEC-01): o app
   * não consegue saber, pelo pedido, em que endereço o mundo o conhece. O servidor MCP e o OAuth
   * (ADR 0015) precisam dele para os metadados (`issuer`, `resource`), para o
   * `WWW-Authenticate: Bearer resource_metadata=…` e para os links que devolvem ao dono. Sem a
   * variável vale `http://127.0.0.1:28080`: serve ao Claude Code na mesma máquina e ao dev, e a
   * tela "Conexões de IA" avisa que um cliente de fora não alcança esse endereço.
   */
  readonly publicBaseUrl: string;
  /** `false` quando `PUBLIC_BASE_URL` não foi definida e `publicBaseUrl` é o padrão local. */
  readonly publicBaseUrlConfigured: boolean;
}

/** O endereço local do dev server: o padrão de `publicBaseUrl` quando nada foi configurado. */
export const LOCAL_BASE_URL = "http://127.0.0.1:28080";

/**
 * A visão está disponível? O mesmo critério para a tela que oferece "Reconhecer matemática" e
 * para a rota e o laço que a executam — eram quatro cópias da expressão.
 */
export const visionConfigured = (env: AppEnv): boolean =>
  env.aiBaseUrl !== null && env.aiVisionModel !== null;

/** As instâncias que existem. Um valor fora daqui é erro de digitação, e não uma terceira. */
const INSTANCES = ["local", "e2e"] as const;
export type AppInstance = (typeof INSTANCES)[number];

const isInstance = (value: string): value is AppInstance =>
  (INSTANCES as readonly string[]).includes(value);

class EnvError extends Error {
  constructor(problems: readonly string[]) {
    super(
      `Configuração de ambiente inválida:\n${problems.map((p) => `  · ${p}`).join("\n")}\n\n` +
        "Rode `bun run setup`, ou copie `apps/web/.env.example` para `apps/web/.env.local`.",
    );
    this.name = "EnvError";
  }
}

const read = (key: string): string | null => {
  const value = process.env[key]?.trim();
  return value ? value : null;
};

/** Fonte de variáveis. `Record` em vez de `NodeJS.ProcessEnv`: a função não precisa das chaves
 * conhecidas que aquele tipo exige, e o `Record` deixa os testes montarem ambientes parciais. */
export type EnvSource = Readonly<Record<string, string | undefined>>;

export function loadEnv(source: EnvSource = process.env): AppEnv {
  const problems: string[] = [];

  const get = (key: string): string | null => {
    const value = source[key]?.trim();
    return value ? value : null;
  };

  const databaseUrl = get("DATABASE_URL");
  if (!databaseUrl) problems.push("DATABASE_URL ausente");

  const rendererBaseUrl = get("RENDERER_BASE_URL");
  if (rendererBaseUrl && !isHttpUrl(rendererBaseUrl)) {
    problems.push(`RENDERER_BASE_URL não é uma URL http(s): ${rendererBaseUrl}`);
  }

  const aiBaseUrl = get("AI_BASE_URL");
  if (aiBaseUrl && !isHttpUrl(aiBaseUrl)) {
    problems.push(`AI_BASE_URL não é uma URL http(s): ${aiBaseUrl}`);
  }

  // Um worker configurado sem segredo aceitaria requisição de qualquer origem. Falhar aqui é
  // melhor do que descobrir isso em produção.
  const rendererSecret = get("RENDERER_SECRET");
  if (rendererBaseUrl && !rendererSecret) {
    problems.push("RENDERER_BASE_URL definido sem RENDERER_SECRET");
  }

  const mathAcervoUrl = get("MATH_ACERVO_URL")?.replace(/\/+$/, "") ?? null;
  if (mathAcervoUrl && !isHttpUrl(mathAcervoUrl)) {
    problems.push("MATH_ACERVO_URL não é uma URL http(s)");
  }

  const publicBaseUrl = get("PUBLIC_BASE_URL");
  if (publicBaseUrl && !isOrigin(publicBaseUrl)) {
    problems.push(
      `PUBLIC_BASE_URL precisa ser só a origem (https://dominio, sem caminho nem barra no fim): ${publicBaseUrl}`,
    );
  }

  const instance = get("LBB_INSTANCE") ?? "local";
  if (!isInstance(instance)) {
    problems.push(`LBB_INSTANCE precisa ser ${INSTANCES.join(" ou ")}: ${instance}`);
  }

  let aiExtraBody: Record<string, unknown> | null = null;
  const aiExtraBodyRaw = get("AI_EXTRA_BODY");
  if (aiExtraBodyRaw) {
    try {
      const parsed: unknown = JSON.parse(aiExtraBodyRaw);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) aiExtraBody = parsed as Record<string, unknown>;
      else problems.push("AI_EXTRA_BODY precisa ser um objeto JSON");
    } catch {
      problems.push("AI_EXTRA_BODY não é JSON");
    }
  }

  if (problems.length > 0) throw new EnvError(problems);

  return {
    databaseUrl: databaseUrl as string,
    storageRoot: get("STORAGE_ROOT") ?? "./data/storage",
    rendererBaseUrl,
    rendererSecret,
    aiBaseUrl,
    aiApiKey: get("AI_API_KEY"),
    aiModel: get("AI_MODEL"),
    aiToolCalling: get("AI_TOOL_CALLING") === "true",
    aiVisionModel: get("AI_VISION_MODEL"),
    aiTuning: {
      concurrency: Math.min(positiveInteger(get("AI_CONCURRENCY")) ?? 1, 64),
      saveBatch: positiveInteger(get("AI_SAVE_BATCH")) ?? 1,
      retryMax: Number.parseInt(get("AI_RETRY_MAX") ?? "", 10) >= 0 ? Number.parseInt(get("AI_RETRY_MAX")!, 10) : 6,
      extraBody: aiExtraBody,
      costLog: get("AI_COST_LOG"),
      itemLog: get("AI_ITEM_LOG"),
      hubQueue: get("AI_HUB_QUEUE_KEY")
        ? { url: get("AI_HUB_QUEUE_URL") ?? "http://100.82.105.82:8010/v1/fila", key: get("AI_HUB_QUEUE_KEY")! }
        : null,
    },
    calibreLibraryRoot: get("CALIBRE_LIBRARY_ROOT"),
    ocrTessdataDir: get("OCR_TESSDATA_DIR"),
    // Valor que não é inteiro positivo volta ao automático: é só quanto do computador usar.
    ocrJobs: positiveInteger(get("OCR_JOBS")),
    thermal: {
      enabled: !["off", "false", "0", "no"].includes((get("THERMAL_PAUSE") ?? "on").toLowerCase()),
      pauseAboveC: numberOr(get("THERMAL_PAUSE_ABOVE_C"), 85),
      resumeAtOrBelowC: numberOr(get("THERMAL_RESUME_AT_C"), 75),
      windowS: numberOr(get("THERMAL_WINDOW_S"), 120),
      stabilityS: numberOr(get("THERMAL_STABILITY_S"), 120),
      restMs: numberOr(get("THERMAL_REST_MS"), 2000),
    },
    localAiConsumers: get("LOCAL_AI_CONSUMERS"),
    mathDeriveDir: get("MATH_DERIVE_DIR"),
    mathDeriveCacheDir: get("MATH_DERIVE_CACHE_DIR"),
    mathDeriveModel: get("MATH_DERIVE_MODEL"),
    mathDeriveAi: get("MATH_DERIVE_AI"),
    mathDeriveEffort: get("MATH_DERIVE_EFFORT"),
    mathDeriveMaxTokens: positiveInteger(get("MATH_DERIVE_MAX_TOKENS")),
    mathAcervoUrl,
    mathAcervoKey: get("MATH_ACERVO_KEY"),
    mathAcervoKeyFile: get("MATH_ACERVO_KEY_FILE"),
    instance: instance as AppInstance,
    backupDestination: get("BACKUP_DESTINATION"),
    // Valor inválido volta ao padrão, como sempre voltou: o intervalo só pinta o indicador.
    backupIntervalHours: Number(get("BACKUP_INTERVAL_HOURS") ?? "24") || 24,
    appVersion: get("npm_package_version") ?? "0.0.0",
    publicBaseUrl: publicBaseUrl ?? LOCAL_BASE_URL,
    publicBaseUrlConfigured: publicBaseUrl !== null,
  };
}

/** Número finito não negativo, ou o padrão: um erro de digitação não derruba o app. */
const numberOr = (value: string | null, fallback: number): number => {
  if (value === null) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};

const positiveInteger = (value: string | null): number | null => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
};

/** `https://host` ou `http://host:porta`: a origem e nada mais (sem caminho, consulta ou barra). */
const isOrigin = (value: string): boolean => {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.origin === value &&
      url.username === "" &&
      url.password === ""
    );
  } catch {
    return false;
  }
};

const isHttpUrl = (value: string): boolean => {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
};

let cached: AppEnv | null = null;

/** Ambiente validado, resolvido uma vez por processo. */
export const env = (): AppEnv => (cached ??= loadEnv());

/**
 * O ambiente do processo para quem lança um processo filho (o `ocrmypdf`): ele precisa do `PATH`
 * e do resto, e quem o monta é este arquivo — o único que lê `process.env` (ver
 * `tests/composition-root.test.ts`).
 *
 * Menos o módulo do Node no `LD_PRELOAD`. Uma extensão do editor (Console Ninja) põe lá um `.node`
 * para espiar o servidor, e todo filho o herda: o python do `ocrmypdf` morria com "symbol lookup
 * error: … napi_get_global", e o app dizia que o ocrmypdf não estava instalado. Um módulo do Node
 * nunca é pré-carga válida de um programa que não é Node; o resto do `LD_PRELOAD` fica.
 */
export const inheritedEnv = (): NodeJS.ProcessEnv =>
  withoutNodePreload({ ...process.env }) as NodeJS.ProcessEnv;

type EnvMap = Readonly<Record<string, string | undefined>>;

export function withoutNodePreload(environment: EnvMap): EnvMap {
  const preload = environment["LD_PRELOAD"];
  if (preload === undefined) return environment;
  const kept = preload.split(/[\s:]+/).filter((entry) => entry !== "" && !entry.endsWith(".node"));
  const { LD_PRELOAD: _dropped, ...rest } = environment;
  return kept.length === 0 ? rest : { ...rest, LD_PRELOAD: kept.join(":") };
}

/** Só para testes: descarta o cache entre casos. */
export const resetEnvCache = (): void => {
  cached = null;
};

export { EnvError, read as readEnvVar };
