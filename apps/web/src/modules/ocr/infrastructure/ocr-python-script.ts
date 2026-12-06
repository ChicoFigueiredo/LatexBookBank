import "server-only";

/**
 * O script Python do reconhecimento, como texto.
 *
 * Vai junto do código, e não num `.py` ao lado, porque o Next empacota o servidor e não leva
 * arquivo que ninguém importa. O adaptador o grava numa pasta temporária a cada trabalho. Usa só
 * `pikepdf`, que o `ocrmypdf` já exige — nenhuma dependência nova.
 *
 * Sem acento e sem barra invertida de propósito: o texto passa por um template literal do TS.
 */
export const OCR_PYTHON_SCRIPT = `"""Duas tarefas do reconhecimento de texto, ambas com pikepdf (que o ocrmypdf ja traz).

  prep   ENTRADA SAIDA              nas paginas que sao uma imagem, tira o texto que ja existia.
  verify ORIGINAL SAIDA PAGINAS     confere que a SAIDA e o ORIGINAL com texto: mesma pagina, mesma imagem.

Escrevem um JSON no stdout. A imagem da pagina nunca e tocada: no prep so saem do conteudo os
operadores que mostram texto.
"""
import hashlib
import json
import math
import sys

import pikepdf

# Uma pagina e "so imagem" quando uma imagem cobre pelo menos metade dela.
COVER = 0.5
SHOW = ("Tj", "TJ", "'", '"')

# A ampliacao (--oversample) e piso de dpi sobre o tamanho da pagina em pontos, e o ocrmypdf
# o compara com o dpi que o PDF declara. Um PDF pode declarar 600 dpi numa pagina minuscula em
# pontos e ter so 900 pixels de largura (a Geometria do Baldor): ai o 150 fixo nao amplia nada e
# o tesseract le um terco do texto. O piso sai do lado maior da pagina, para a leitura ter pelo
# menos TARGET_PX pixels; numa pagina de 1789 pt (a Aritmetica) isso da menos de 150, e vale 150.
TARGET_PX = 3600
MIN_DPI = 150
MAX_DPI = 2400


def oversample_for(long_side):
    if long_side <= 0:
        return MIN_DPI
    return int(max(MIN_DPI, min(MAX_DPI, round(TARGET_PX * 72 / long_side))))


def median(values):
    ordered = sorted(values)
    return ordered[len(ordered) // 2]


def groups_for(page_count, image_sides):
    """Paginas-imagem com ampliacao parecida (mesma potencia de 2) vao juntas, uma passada do
    ocrmypdf por grupo. Uma ampliacao so para o livro todo estoura nas paginas grandes: a capa da
    Geometria (900 x 1334 pt) a 1619 dpi vira 600 milhoes de pixels. As paginas que nao sao
    imagem vao no grupo maior, como sempre foram."""
    buckets = {}
    for number, side in image_sides.items():
        need = oversample_for(side)
        buckets.setdefault(round(math.log2(need)), []).append((number, need))
    groups = [
        {"pages": sorted(n for n, _ in items), "oversample": median([need for _, need in items])}
        for items in buckets.values()
    ]
    groups.sort(key=lambda group: -len(group["pages"]))
    if not groups:
        return [{"pages": list(range(1, page_count + 1)), "oversample": MIN_DPI}]
    others = [n for n in range(1, page_count + 1) if n not in image_sides]
    groups[0]["pages"] = sorted(groups[0]["pages"] + others)
    return groups


def mul(a, b):
    # CTM' = M x CTM, com matrizes [a b c d e f] do PDF.
    return (
        a[0] * b[0] + a[1] * b[2],
        a[0] * b[1] + a[1] * b[3],
        a[2] * b[0] + a[3] * b[2],
        a[2] * b[1] + a[3] * b[3],
        a[4] * b[0] + a[5] * b[2] + b[4],
        a[4] * b[1] + a[5] * b[3] + b[5],
    )


def area(m):
    return abs(m[0] * m[3] - m[1] * m[2])


def walk(owner, ctm, resources, seen, found):
    """Percorre o conteudo de owner; found junta a maior area de imagem e os operadores de texto."""
    key = owner.objgen if owner.is_indirect else None
    if key is not None:
        if key in seen:
            return
        seen = seen | {key}
    res = owner.get("/Resources", resources)
    stack = []
    for item in pikepdf.parse_content_stream(owner):
        if isinstance(item, pikepdf.ContentStreamInlineImage):
            found["image"] = max(found["image"], area(ctm))
            continue
        operands, op = item
        name = str(op)
        if name == "q":
            stack.append(ctm)
        elif name == "Q":
            if stack:
                ctm = stack.pop()
        elif name == "cm" and len(operands) == 6:
            ctm = mul([float(v) for v in operands], ctm)
        elif name in SHOW:
            found["text"] += 1
        elif name == "Do" and res is not None and "/XObject" in res:
            target = res.XObject.get(str(operands[0]))
            if target is None:
                continue
            subtype = target.get("/Subtype")
            if subtype == "/Image":
                found["image"] = max(found["image"], area(ctm))
            elif subtype == "/Form":
                matrix = [float(v) for v in target.get("/Matrix", [1, 0, 0, 1, 0, 0])]
                walk(target, mul(matrix, ctm), res, seen, found)


def strip(pdf, owner, seen):
    key = owner.objgen if owner.is_indirect else None
    if key is not None:
        if key in seen:
            return
        seen.add(key)
    ops = pikepdf.parse_content_stream(owner)
    kept = [
        item for item in ops
        if isinstance(item, pikepdf.ContentStreamInlineImage) or str(item[1]) not in SHOW
    ]
    if len(kept) != len(ops):
        data = pikepdf.unparse_content_stream(kept)
        if owner.get("/Subtype") == "/Form":
            owner.write(data)
        else:
            owner.Contents = pdf.make_stream(data)
    res = owner.get("/Resources")
    if res is not None and "/XObject" in res:
        for name in list(res.XObject.keys()):
            target = res.XObject[name]
            if target.get("/Subtype") == "/Form":
                strip(pdf, target, seen)


def inspect(page):
    box = [float(v) for v in page.mediabox]
    size = abs(box[2] - box[0]) * abs(box[3] - box[1])
    found = {"image": 0.0, "text": 0}
    walk(page.obj, (1, 0, 0, 1, 0, 0), page.obj.get("/Resources"), frozenset(), found)
    return size, found


def prep(source, target):
    pdf = pikepdf.open(source)
    image_pages = []
    with_text = []
    long_sides = {}
    seen = set()
    for number, page in enumerate(pdf.pages, start=1):
        try:
            size, found = inspect(page)
        except Exception:
            continue
        if size > 0 and found["image"] / size >= COVER:
            image_pages.append(number)
            box = [float(v) for v in page.mediabox]
            long_sides[number] = max(abs(box[2] - box[0]), abs(box[3] - box[1]))
            if found["text"] > 0:
                with_text.append(number)
            strip(pdf, page.obj, seen)
    pdf.save(target)
    groups = groups_for(len(pdf.pages), long_sides)
    print(json.dumps({
        "pages": len(pdf.pages),
        "imagePages": image_pages,
        "withText": with_text,
        "oversample": groups[0]["oversample"],
        "groups": groups,
    }))


def raw_hashes(page):
    return {hashlib.sha1(image.read_raw_bytes()).hexdigest() for image in page.images.values()}


def fail(message):
    sys.stderr.write("verify: " + message + chr(10))
    sys.exit(3)


def verify(original, result, pages_json):
    image_pages = set(json.loads(pages_json))
    before = pikepdf.open(original)
    after = pikepdf.open(result)
    if len(before.pages) != len(after.pages):
        fail("o PDF novo tem %d paginas e o original tem %d" % (len(after.pages), len(before.pages)))
    recognized = 0
    for number, (a, b) in enumerate(zip(before.pages, after.pages), start=1):
        box_a = [float(v) for v in a.mediabox]
        box_b = [float(v) for v in b.mediabox]
        if any(abs(x - y) > 0.01 for x, y in zip(box_a, box_b)):
            fail("a pagina %d mudou de tamanho" % number)
        if int(a.get("/Rotate", 0)) != int(b.get("/Rotate", 0)):
            fail("a pagina %d mudou de rotacao" % number)
        if not raw_hashes(a) <= raw_hashes(b):
            fail("a imagem da pagina %d nao e a mesma do original" % number)
        if number in image_pages:
            try:
                _, found = inspect(b)
            except Exception:
                continue
            if found["text"] > 0:
                recognized += 1
    print(json.dumps({"pages": len(after.pages), "recognized": recognized}))


def main():
    command = sys.argv[1]
    if command == "prep":
        prep(sys.argv[2], sys.argv[3])
    elif command == "verify":
        verify(sys.argv[2], sys.argv[3], sys.argv[4])
    else:
        fail("comando desconhecido")


main()
`;
