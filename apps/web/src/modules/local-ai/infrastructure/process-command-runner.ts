import { spawn } from "node:child_process";

import type { CommandResult, CommandRunner } from "../application/local-ai-lease";

/** Roda o comando como processo filho, sem shell: os argumentos vão como estão. */
export class ProcessCommandRunner implements CommandRunner {
  run(command: readonly string[], timeoutMs: number): Promise<CommandResult> {
    const [program, ...args] = command;
    if (program === undefined) return Promise.resolve({ code: 1, output: "comando vazio" });
    return new Promise((resolve) => {
      let output = "";
      const child = spawn(program, args, { stdio: ["ignore", "pipe", "pipe"] });
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve({ code: 124, output: `${output}\ntempo esgotado (${timeoutMs / 1000} s)` });
      }, timeoutMs);
      const collect = (chunk: Buffer): void => {
        output += chunk.toString("utf8");
      };
      child.stdout.on("data", collect);
      child.stderr.on("data", collect);
      child.on("error", (error) => {
        clearTimeout(timer);
        resolve({ code: 127, output: error.message });
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ code: code ?? 1, output });
      });
    });
  }
}
