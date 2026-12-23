"""Aplica à planta as correções da revisão página a página (`revisao.jsonl`, coordenadas em px da página a 144 dpi). Rodar uma vez, depois de gen_layout.py."""
import json
from pathlib import Path

here = Path(__file__).parent
target = here / "../../src/modules/scan/domain/profiles/avila-calculo-layout.json"
L = json.loads(target.read_text())
pt = lambda box: [round(v / 2, 1) for v in box]
hit = lambda a, b: min(a[2], b[2]) > max(a[0], b[0]) and min(a[3], b[3]) > max(a[1], b[1])

for fix in (json.loads(line) for line in (here / "revisao.jsonl").read_text().splitlines() if line.strip()):
    page = fix["pagina"]
    lst = next(l for l in L["lists"] if any(r["page"] == page for e in l["exercises"] for r in e["regions"]))
    by_n = {e["n"]: e for e in lst["exercises"]}
    for n in fix["apagar"]:
        by_n.pop(int(n), None)
    for n, box in fix["exercicios"].items():
        n = int(n)
        old = by_n.get(n)
        region = {"page": page, "box": pt(box)}
        if old is None:
            near = by_n.get(n - 1) or by_n.get(n + 1)
            by_n[n] = {"n": n, "regions": [region], "instr": near["instr"] if near else None, "mark": n}
        else:
            others = [r for r in old["regions"] if r["page"] != page]
            old["regions"] = sorted(others + [region], key=lambda r: r["page"])
    lst["exercises"] = [by_n[n] for n in sorted(by_n)]
    for ins in fix["instrucoes"]:
        box = pt(ins["box"])
        stale = [i for i, x in enumerate(lst["instructions"]) if x["page"] == page and hit(x["box"], box)]
        rng = [ins["de"], ins["ate"]] if ins["de"] is not None else None
        new = {"page": page, "box": box, "range": rng, "layer": " ".join(lst["instructions"][i]["layer"] for i in stale)[:200]}
        at = stale[0] if stale else len(lst["instructions"])
        if stale:
            lst["instructions"][at] = new
        else:
            lst["instructions"].append(new)
        for e in lst["exercises"]:
            if e["instr"] in stale or (rng and rng[0] <= e["n"] <= rng[1]):
                e["instr"] = at
        # Os outros pedaços do mesmo parágrafo saem (senão o pedaço com intervalo volta a valer no fim).
        for i in stale[1:]:
            lst["instructions"][i] = {**new, "range": None, "dropped": True}
    if fix["figuras"]:
        lst["figures"] = [f for f in lst["figures"] if f["page"] != page] + [{"page": page, "box": pt(f["box"]), "exercise": f["exercicio"]} for f in fix["figuras"]]

# Intervalos que o OCR não leu (ou leu do trecho errado: "Como nos Exercícios 11 e 12, ... 13 a 16").
RANGES = {("3.2", "Faça os gráficos"): [3, 26], ("5.4", "Como nos"): [13, 16], ("10.2", "Calcule as integrais dos Exercícios 20"): [20, 27]}

for lst in L["lists"]:
    for (section, start), rng in RANGES.items():
        for x in lst["instructions"]:
            if not x.get("dropped") and lst["section"] == section and (x["layer"].lstrip().startswith(start) or (section == "3.2" and x["range"] is None and x["box"][1] > 300)):
                x["range"] = rng
    # A instrução com intervalo vale para os exercícios dele, e só para eles.
    for i, x in enumerate(lst["instructions"]):
        for e in lst["exercises"]:
            if x["range"] and x["range"][0] <= e["n"] <= x["range"][1]:
                e["instr"] = i
            elif x["range"] and e["instr"] == i:
                e["instr"] = None
    used = sorted({e["instr"] for e in lst["exercises"] if e["instr"] is not None})
    for e in lst["exercises"]:
        if e["instr"] is not None:
            e["instr"] = used.index(e["instr"])
    lst["instructions"] = [lst["instructions"][i] for i in used]

# Figuras citadas pelo enunciado ("Fig. 3.16") que estão fora da faixa da lista: (seção, exercício, página, caixa em pontos).
FIGURES = [
    ("3.2", 43, 63, [354, 106, 501, 252]),
    ("3.2", 44, 63, [99, 50, 267, 252]),
    ("3.2", 45, 63, [354, 106, 501, 252]),
    ("3.3", 25, 63, [354, 106, 501, 252]),
    ("8.3", 10, 222, [325, 148, 498, 332]),
    ("8.3", 24, 223, [87, 372, 507, 545]),
]
for section, n, page, box in FIGURES:
    lst = next(l for l in L["lists"] if l["section"] == section)
    lst["figures"].append({"page": page, "box": box, "exercise": n})

target.write_text(json.dumps(L, ensure_ascii=False))
