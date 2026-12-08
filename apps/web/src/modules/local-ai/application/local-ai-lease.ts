import type { LocalAiConsumer } from "../domain/consumers";

/**
 * O aluguel da IA local (ADR 0018): enquanto `work` roda, os outros consumidores da placa de vídeo
 * ficam pausados. Só pausa quem **estava rodando**, e só esse é devolvido; quem já estava parado
 * continua parado. Reentrante: o aluguel de dentro não pausa nem devolve nada, quem manda é o de
 * fora. Pensado também para a captura (visão) usar, no mesmo `run`.
 */

export interface CommandResult {
  readonly code: number;
  readonly output: string;
}

/** Executa um comando (argumentos, sem shell) e devolve o código e a saída (stdout + stderr). */
export interface CommandRunner {
  run(command: readonly string[], timeoutMs: number): Promise<CommandResult>;
}

export interface LeaseOptions {
  readonly consumers: readonly LocalAiConsumer[];
  readonly runner: CommandRunner;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly log?: (message: string) => void;
  /** Tentativas e espera entre elas quando o banco do consumidor está trancado. */
  readonly attempts?: number;
  readonly retryMs?: number;
}

const COMMAND_TIMEOUT_MS = 30_000;
const LOCKED = /database is locked/i;

export class LocalAiLease {
  private depth = 0;
  private paused: LocalAiConsumer[] = [];
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly log: (message: string) => void;
  private readonly attempts: number;
  private readonly retryMs: number;

  constructor(private readonly options: LeaseOptions) {
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.log = options.log ?? (() => undefined);
    this.attempts = options.attempts ?? 20;
    this.retryMs = options.retryMs ?? 3_000;
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.depth > 0) {
      this.depth += 1;
      try {
        return await work();
      } finally {
        this.depth -= 1;
      }
    }
    this.depth = 1;
    try {
      await this.pauseRunning();
      return await work();
    } finally {
      try {
        await this.resumePaused();
      } finally {
        this.depth = 0;
      }
    }
  }

  private async pauseRunning(): Promise<void> {
    for (const consumer of this.options.consumers) {
      if (!(await this.isRunning(consumer))) continue;
      // Pausar falhando de vez é erro: seguir com a placa dividida é o que se quer evitar.
      const result = await this.retrying(consumer.pause, (r) => LOCKED.test(r.output));
      if (result.code !== 0) {
        await this.resumePaused();
        throw new Error(`Não consegui pausar ${consumer.name}: ${result.output.trim().slice(0, 200)}`);
      }
      this.paused.push(consumer);
      this.log(`IA local: ${consumer.name} pausado`);
    }
  }

  private async resumePaused(): Promise<void> {
    const toResume = this.paused;
    this.paused = [];
    for (const consumer of toResume) {
      // Devolver tenta de novo diante de qualquer falha: deixar o consumidor parado é pior.
      const result = await this.retrying(consumer.resume, () => true);
      if (result.code === 0) this.log(`IA local: ${consumer.name} devolvido`);
      else this.log(`IA local: NÃO consegui devolver ${consumer.name}: ${result.output.trim().slice(0, 200)}`);
    }
  }

  private async isRunning(consumer: LocalAiConsumer): Promise<boolean> {
    const result = await this.retrying(consumer.status, (r) => LOCKED.test(r.output));
    return result.code === 0 && new RegExp(consumer.runningPattern, "m").test(result.output);
  }

  private async retrying(
    command: readonly string[],
    shouldRetry: (result: CommandResult) => boolean,
  ): Promise<CommandResult> {
    let result = await this.options.runner.run(command, COMMAND_TIMEOUT_MS);
    for (let attempt = 1; attempt < this.attempts && result.code !== 0 && shouldRetry(result); attempt += 1) {
      await this.sleep(this.retryMs);
      result = await this.options.runner.run(command, COMMAND_TIMEOUT_MS);
    }
    return result;
  }
}
