import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A visão copia o exemplo da instrução para a página: o `\tag{2.3}` de exemplo virou o número de mais de cem equações
 * do Young, e o mesmo aconteceu com o Halliday e o Chiang. A instrução diz onde pôr o número, nunca mostra um.
 */
describe("instruções de leitura das páginas", () => {
  const domain = path.join(__dirname, "../src/modules/scan/domain");
  const files = readdirSync(domain, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts") && file.includes("prompt"));

  it("não mostram número de equação de exemplo em \\tag", () => {
    expect(files.length).toBeGreaterThan(5);
    const withNumber = files.filter((file) => /\\\\tag\{\d/.test(readFileSync(path.join(domain, file), "utf8")));
    expect(withNumber).toEqual([]);
  });
});
