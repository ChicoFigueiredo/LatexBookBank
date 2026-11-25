import { describe, expect, it } from "vitest";
import { withoutNodePreload } from "@/shared/config/env";

/**
 * O Console Ninja (extensão do editor) põe um módulo do Node no `LD_PRELOAD` do dev server; o
 * python do `ocrmypdf` herdava e morria ("undefined symbol: napi_get_global").
 */
describe("withoutNodePreload: o filho não herda módulo do Node pré-carregado", () => {
  const ninja = "/home/x/.vscode/extensions/wallabyjs.console-ninja-1.0.549/out/console-ninja-fs-hooks.linux-x64-gnu.node";

  it("tira o .node e, sem mais nada, apaga a variável", () => {
    const env = withoutNodePreload({ PATH: "/usr/bin", LD_PRELOAD: ninja });
    expect(env).toEqual({ PATH: "/usr/bin" });
  });

  it("mantém as outras pré-cargas", () => {
    const env = withoutNodePreload({ LD_PRELOAD: `/usr/lib/libfoo.so:${ninja} /usr/lib/libbar.so` });
    expect(env["LD_PRELOAD"]).toBe("/usr/lib/libfoo.so:/usr/lib/libbar.so");
  });

  it("sem LD_PRELOAD, devolve igual", () => {
    expect(withoutNodePreload({ PATH: "/bin" })).toEqual({ PATH: "/bin" });
  });
});
