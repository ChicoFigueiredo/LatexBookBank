import { describe, expect, it } from "vitest";

import { EnvError, loadEnv, type EnvSource } from "@/shared/config/env";

const base = { DATABASE_URL: "file:../data/test.db" } satisfies EnvSource;

describe("configuração de ambiente", () => {
  it("aceita o mínimo e aplica defaults", () => {
    const env = loadEnv(base);

    expect(env.databaseUrl).toBe("file:../data/test.db");
    expect(env.storageRoot).toBe("./data/storage");
    // O que ainda não chegou fica nulo em vez de string vazia — o consumidor checa presença.
    expect(env.rendererBaseUrl).toBeNull();
    expect(env.aiApiKey).toBeNull();
    expect(env.calibreLibraryRoot).toBeNull();
  });

  it("os ajustes da IA remota valem o comportamento de sempre quando não há nada configurado", () => {
    expect(loadEnv(base).aiTuning).toEqual({ concurrency: 1, saveBatch: 1, retryMax: 6, extraBody: null, costLog: null, itemLog: null, hubQueue: null });
  });

  it("a fila do IA Hub só é consultada com a chave do miolo; o endereço tem padrão", () => {
    expect(loadEnv({ ...base, AI_HUB_QUEUE_KEY: "miolo" }).aiTuning.hubQueue).toEqual({ url: "http://100.82.105.82:8010/v1/fila", key: "miolo" });
    expect(loadEnv({ ...base, AI_HUB_QUEUE_KEY: "miolo", AI_HUB_QUEUE_URL: "http://outro/v1/fila" }).aiTuning.hubQueue?.url).toBe("http://outro/v1/fila");
  });

  it("lê os ajustes da IA remota, limita o pool a 64 e recusa corpo extra que não é objeto JSON", () => {
    const tuning = loadEnv({
      ...base,
      AI_CONCURRENCY: "200",
      AI_SAVE_BATCH: "25",
      AI_RETRY_MAX: "0",
      AI_EXTRA_BODY: '{"provider":{"data_collection":"deny"}}',
      AI_COST_LOG: "/tmp/custo.jsonl",
    }).aiTuning;

    expect(tuning).toMatchObject({ concurrency: 64, saveBatch: 25, retryMax: 0, costLog: "/tmp/custo.jsonl" });
    expect(tuning.extraBody).toEqual({ provider: { data_collection: "deny" } });
    expect(() => loadEnv({ ...base, AI_EXTRA_BODY: "[1]" })).toThrow(/AI_EXTRA_BODY/);
    expect(() => loadEnv({ ...base, AI_EXTRA_BODY: "{" })).toThrow(/AI_EXTRA_BODY/);
  });

  it("lê a pasta da biblioteca Calibre", () => {
    // Endereço de máquina, e a máquina muda: o acervo já saiu de `/mnt/t` para `/mnt/bak`, e o
    // Calibre para `/mnt/e/Livros`. Consertar isso é uma linha de configuração, não um commit.
    const env = loadEnv({ ...base, CALIBRE_LIBRARY_ROOT: "/mnt/e/Livros" });

    expect(env.calibreLibraryRoot).toBe("/mnt/e/Livros");
  });

  it("o teto de saída da Conferência (MATH_DERIVE_MAX_TOKENS) é um inteiro positivo, ou nulo", () => {
    expect(loadEnv(base).mathDeriveMaxTokens).toBeNull();
    expect(loadEnv({ ...base, MATH_DERIVE_MAX_TOKENS: "12000" }).mathDeriveMaxTokens).toBe(12000);
    expect(loadEnv({ ...base, MATH_DERIVE_MAX_TOKENS: "abc" }).mathDeriveMaxTokens).toBeNull();
    expect(loadEnv({ ...base, MATH_DERIVE_MAX_TOKENS: "-5" }).mathDeriveMaxTokens).toBeNull();
  });

  it("a instância é local por padrão, e e2e só no servidor do E2E (#241)", () => {
    expect(loadEnv(base).instance).toBe("local");
    expect(loadEnv({ ...base, LBB_INSTANCE: "e2e" }).instance).toBe("e2e");
    // Um erro de digitação não pode passar calado como uma terceira instância.
    expect(() => loadEnv({ ...base, LBB_INSTANCE: "e2 e" })).toThrow(/LBB_INSTANCE/);
  });

  it("o endereço público é o local quando PUBLIC_BASE_URL não existe (ADR 0015)", () => {
    const sem = loadEnv(base);
    expect(sem.publicBaseUrl).toBe("http://127.0.0.1:28080");
    expect(sem.publicBaseUrlConfigured).toBe(false);

    const com = loadEnv({ ...base, PUBLIC_BASE_URL: "https://lbr.chicofigueiredo.com.br" });
    expect(com.publicBaseUrl).toBe("https://lbr.chicofigueiredo.com.br");
    expect(com.publicBaseUrlConfigured).toBe(true);
  });

  it("PUBLIC_BASE_URL é só a origem: caminho, barra no fim e lixo são recusados", () => {
    for (const ruim of [
      "https://lbr.chicofigueiredo.com.br/",
      "https://lbr.chicofigueiredo.com.br/app",
      "lbr.chicofigueiredo.com.br",
      "ftp://lbr.chicofigueiredo.com.br",
      "https://user:senha@lbr.chicofigueiredo.com.br",
    ]) {
      expect(() => loadEnv({ ...base, PUBLIC_BASE_URL: ruim }), ruim).toThrow(/PUBLIC_BASE_URL/);
    }
  });

  it("recusa DATABASE_URL ausente, e a mensagem diz o que fazer", () => {
    try {
      loadEnv({});
      expect.unreachable("deveria ter lançado");
    } catch (error) {
      expect(error).toBeInstanceOf(EnvError);
      expect((error as Error).message).toContain("DATABASE_URL ausente");
      expect((error as Error).message).toContain("bun run setup");
    }
  });

  it("trata string vazia como ausente", () => {
    // `DATABASE_URL=` num .env é engano comum, e passar adiante daria erro obscuro no Prisma.
    expect(() => loadEnv({ DATABASE_URL: "   " })).toThrow(EnvError);
  });

  it("acumula todos os problemas numa mensagem só", () => {
    try {
      loadEnv({ RENDERER_BASE_URL: "nao-e-url", AI_BASE_URL: "tambem-nao" });
      expect.unreachable("deveria ter lançado");
    } catch (error) {
      const message = (error as Error).message;
      // Corrigir um por vez, subindo o app entre cada, é trabalho desnecessário.
      expect(message).toContain("DATABASE_URL");
      expect(message).toContain("RENDERER_BASE_URL");
      expect(message).toContain("AI_BASE_URL");
    }
  });

  it("recusa worker configurado sem segredo", () => {
    // Sem segredo, o worker aceitaria requisição de qualquer origem.
    expect(() => loadEnv({ ...base, RENDERER_BASE_URL: "http://localhost:28900" })).toThrow(
      /sem RENDERER_SECRET/,
    );
  });

  it("aceita worker com segredo", () => {
    const env = loadEnv({
      ...base,
      RENDERER_BASE_URL: "http://localhost:28900",
      RENDERER_SECRET: "s3gr3d0",
    });

    expect(env.rendererBaseUrl).toBe("http://localhost:28900");
    expect(env.rendererSecret).toBe("s3gr3d0");
  });

  it("recusa URL que não seja http(s)", () => {
    expect(() => loadEnv({ ...base, AI_BASE_URL: "file:///etc/passwd" })).toThrow(EnvError);
  });

  it("aceita endpoint OpenAI-compatible local", () => {
    const env = loadEnv({
      ...base,
      AI_BASE_URL: "http://127.0.0.1:11434/v1",
      AI_MODEL: "qwen3-coder:30b",
    });

    // Ollama não exige chave; o provider trata ausência como configuração válida (D3).
    expect(env.aiBaseUrl).toBe("http://127.0.0.1:11434/v1");
    expect(env.aiApiKey).toBeNull();
    expect(env.aiModel).toBe("qwen3-coder:30b");
  });
});
