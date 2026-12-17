import { MULTIPLE_CHOICE_GROUPS } from "./book-toledo-estatistica-v1";

/**
 * A leitura (da visão) de uma página de respostas da *Estatística Básica* de Toledo e Ovalle, refeita no formato que a aprovação
 * das respostas reparte (`splitAnswerBlock`): uma linha `Exercícios <grupo>` e, abaixo, `<número>. <texto>` por exercício.
 *
 * A aprovação liga a resposta à questão pelo **grupo** e pelo **inteiro** do rótulo (`QUESTION:<grupo>:<M>`), e o livro numera
 * `N.M.` (capítulos 1 a 6: o grupo é o capítulo `N`, o número é `M`), `N.M.K.` (uma parte do exercício `N.M`, que fica na
 * resposta dele; ou um teste do grupo de múltipla escolha `N.M`, que tem número próprio `K`) ou só `12.` (listas `7.P`, `6.T`…).
 * A visão lê o rótulo como está impresso e esta função reparte.
 */

const LABEL = /^\s*\$?\s*(\d{1,2})\s?\.\s?(\d{1,3})(?:\s?\.\s?(\d{1,2}))?\s?\.?\$?\s+(.*)$/;
const REST_PART = /^(\d{1,2})\s?\.\s?(\d{1,3})\s?\.\s?(\d{1,2})\s?\.?\s+(.*)$/;
const PLAIN = /^\s*\$?\s*(\d{1,3})\s?\.\s?\$?\s*(.*)$/;

interface Entry {
  readonly group: string;
  readonly number: number;
  /** As linhas da resposta; as partes N.M.K de um exercício entram como "N.M.K: texto" na mesma resposta. */
  lines: string[];
}

/** O grupo "auto" (rótulos "N.M[.K]") ou um código de lista ("7.P"): devolve o texto no formato do bloco de respostas. */
export function toledoAnswers(reading: string, group: string, multipleChoice: readonly string[] = MULTIPLE_CHOICE_GROUPS): string {
  const entries: Entry[] = [];
  const parts = new Map<string, Entry>();
  let current: Entry | null = null;
  for (const raw of reading.split("\n")) {
    const line = raw.replace(/\s+$/, "");
    if (line.trim() === "") continue;
    if (group === "auto") {
      const found = LABEL.exec(line);
      if (found) {
        const [, n, m] = found;
        let k = found[3];
        let rest = found[4];
        // "4.4. 4.4.1. 1,705 m": o rótulo do exercício e o da primeira parte na mesma linha.
        const inner = k === undefined ? REST_PART.exec(rest ?? "") : null;
        if (inner && Number.parseInt(inner[1]!, 10) === Number.parseInt(n!, 10) && Number.parseInt(inner[2]!, 10) === Number.parseInt(m!, 10)) {
          k = inner[3];
          rest = inner[4];
        }
        const parent = `${Number.parseInt(n!, 10)}.${Number.parseInt(m!, 10)}`;
        if (k === undefined) {
          current = { group: String(Number.parseInt(n!, 10)), number: Number.parseInt(m!, 10), lines: [(rest ?? "").trim()] };
          entries.push(current);
        } else if (multipleChoice.includes(parent)) {
          current = { group: parent, number: Number.parseInt(k, 10), lines: [(rest ?? "").trim()] };
          entries.push(current);
        } else {
          const label = `${parent}.${Number.parseInt(k, 10)}`;
          // A parte entra na resposta do exercício (a mesma linha: uma linha que abre com dígito e ponto abriria outra resposta).
          let owner = parts.get(parent) ?? [...entries].reverse().find((entry) => entry.group === String(Number.parseInt(n!, 10)) && entry.number === Number.parseInt(m!, 10));
          if (owner !== undefined) parts.set(parent, owner);
          if (owner === undefined) {
            owner = { group: String(Number.parseInt(n!, 10)), number: Number.parseInt(m!, 10), lines: [] };
            parts.set(parent, owner);
            entries.push(owner);
          }
          owner.lines.push(`${label}: ${(rest ?? "").trim()}`);
          current = owner;
        }
        continue;
      }
    } else {
      const found = PLAIN.exec(line);
      if (found && (current === null || Number.parseInt(found[1]!, 10) > current.number)) {
        current = { group, number: Number.parseInt(found[1]!, 10), lines: [(found[2] ?? "").trim()] };
        entries.push(current);
        continue;
      }
    }
    // Continuação da resposta anterior.
    if (current !== null) current.lines.push(line.trim());
  }

  const out: string[] = [];
  let open = "";
  for (const entry of entries) {
    if (entry.group !== open) {
      out.push(`Exercícios ${entry.group}`);
      open = entry.group;
    }
    const joined = entry.lines.filter((text) => text !== "");
    // As partes "N.M.K: x" ficam todas na linha do número, separadas por "; ".
    const text = entry.lines.some((text) => /^\d+\.\d+\.\d+:/.test(text)) ? joined.join("; ") : joined.join("\n");
    out.push(`${entry.number}. ${text}`.trimEnd());
  }
  return out.join("\n");
}
