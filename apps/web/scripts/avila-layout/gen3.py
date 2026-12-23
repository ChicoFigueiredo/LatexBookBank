"""Gera src/modules/scan/domain/profiles/avila-calculo3-layout.json (a planta de página do Cálculo, vol. 3, de Ávila).

O vol. 3 é composto limpo (números em negrito, "Exercícios" e "Respostas e sugestões" em toda seção), e a planta sai das PALAVRAS da camada de OCR:
o marcador "N." na sequência da lista abre o exercício; a célula vai até o próximo marcador da linha (grades de 2 e 3 colunas) e até a próxima linha de
marcadores, instrução ou fim da lista; a caixa é apertada na tinta da página renderizada a 100 dpi. MARCAS são os números que o OCR perdeu ou leu
errado, conferidos na imagem.

uso: python3 gen3.py <pages.json> <pasta-png: p-NNN.png a 100 dpi> <saida.json>
"""
import json, re, sys
from collections import defaultdict
from PIL import Image
import numpy as np
from marcas3 import MARCAS, FIGURAS, INSTRUCOES

pages_file, PNG, OUT = sys.argv[1:4]
SC = 100 / 72
RIGHT, LEFT = 548, 26
pages = {p['pageNumber']: p for p in json.load(open(pages_file))}

def words(n):
    return [dict(t=s['text'].strip(), x0=s['x0'], x1=s['x1'], y=s['baseline'], s=s['size']) for s in pages[n]['spans'] if s['text'].strip()]

def lines(n):
    """linhas: palavras de mesma linha de base (±4 pt)"""
    out = []
    for w in sorted(words(n), key=lambda w: (w['y'], w['x0'])):
        if out and abs(w['y'] - out[-1]['y']) <= 4: out[-1]['w'].append(w)
        else: out.append({'y': w['y'], 'w': [w]})
    for l in out:
        l['w'].sort(key=lambda w: w['x0'])
        l['t'] = ' '.join(w['t'] for w in l['w']); l['x0'] = l['w'][0]['x0']; l['x1'] = max(w['x1'] for w in l['w'])
        l['s'] = sorted(w['s'] for w in l['w'])[len(l['w']) // 2]; l['top'] = l['y'] - l['s']; l['page'] = n
    return out

ALL = {n: lines(n) for n in sorted(pages)}
FIRST, LAST = 12, max(pages)

def head(l):
    t = l['t']
    if l['x0'] > 70: return None
    if re.match(r'^Exerc[ií]cios\.?$', t) and l['s'] >= 9.3: return 'ex'
    if re.match(r'^Respostas(,? sugest\w+( e solu\w+)?| e sugest\w+)?\.?$', t) and l['s'] >= 9.3: return 'resp'
    if re.match(r'^Sugest[õo]es( e solu\w+)?\.?$', t) and l['s'] >= 9.3: return 'resp'
    if re.match(r'^\d\.\d{1,2}\s+\D{3,}', t) and 9.3 <= l['s'] <= 14.5 and l['top'] > 45: return 'sec'
    if re.match(r'^Cap[ií]tulo\s+\d+$', t) and l['s'] >= 12: return 'cap'
    return None

flow = [l for n in range(FIRST, LAST + 1) for l in ALL.get(n, []) if l['top'] > 40]
# os números das seções e dos capítulos
chapters, zones, section, chapter = [], [], None, 0
for i, l in enumerate(flow):
    h = head(l)
    if h == 'cap':
        m = re.match(r'^Cap[ií]tulo\s+(\d+)', l['t']); chapter = int(m.group(1))
        title = ' '.join(x['t'] for x in flow[i + 1:i + 4] if x['page'] == l['page'] and x['s'] >= 15)
        chapters.append({'n': chapter, 'page': l['page'], 'box': [round(l['x0'], 1), round(l['top'] - 2, 1), round(l['x1'], 1), round(l['y'] + 3, 1)], 'title': title})
    elif h == 'sec':
        read = re.match(r'^(\d)\.(\d{1,2})', l['t'])
        c, n = int(read.group(1)), int(read.group(2))
        if section is not None:  # o OCR troca o algarismo ("5.9" por "5.5"): a seção anda de uma em uma no capítulo
            pc, pn = map(int, section.split('.'))
            if c == pc and not pn < n <= pn + 2: n = pn + 1
            if c == pc and any(z['section'] == f'{c}.{n}' for z in zones): n = pn + 1
        section = f'{c}.{n}'
    elif h == 'ex':
        if zones and zones[-1]['section'] == section:  # o título da seção não saiu na camada: a lista é da seguinte
            c, n = map(int, section.split('.')); section = f'{c}.{n + 1}'
        zones.append({'section': section, 'start': i, 'resp': None, 'end': None})
    elif h == 'resp' and zones and zones[-1]['resp'] is None:
        zones[-1]['resp'] = i
for z in zones:
    stop = next((j for j in range(z['start'] + 1, len(flow)) if head(flow[j]) in ('sec', 'cap', 'ex')), len(flow))
    z['end'] = stop
    if z['resp'] is not None and z['resp'] > stop: z['resp'] = None

INSTR = re.compile(r'^(Nos|Em cada|Para|Calcule (as|os)|Determine (as|os|o|a)\b.*Exerc|Resolva|Ache|Mostre que (as|os)|Verifique|Identifique|Usando|Nas)\b.*')
EXTRA = re.compile(r'^(Calcule|Esboce|Use o desenvolvimento|Demonstre as propriedades|Estabele[çc]a as)\b')
TROCAS = str.maketrans('TIlSO', '71150')
RANGE = re.compile(r'Exerc[ií]cios\s+(\d+)\s*(?:a|e|à)\s*(\d+)')
NUM = re.compile(r'^(\d{1,2})[.,]$')

images = {}
def ink(n):
    if n not in images: images[n] = np.array(Image.open(f'{PNG}/p-{n:03d}.png').convert('L')) < 170
    return images[n]

def tight(n, x0, y0, x1, y1):
    a = ink(n)[max(0, int(y0 * SC)):int(y1 * SC), max(0, int(x0 * SC)):int(x1 * SC)]
    ys, xs = np.nonzero(a)
    if len(ys) == 0: return None
    return [round(x0 + xs.min() / SC - 2, 1), round(y0 + ys.min() / SC - 2, 1), round(x0 + (xs.max() + 1) / SC + 2, 1), round(y0 + (ys.max() + 1) / SC + 2, 1)]

def cut(n, above, baseline):
    """o meio do último vão sem tinta antes da linha de base (o maior pode estar DENTRO do exercício de cima, antes de uma fórmula em destaque);
    sem vão de 6 px ou mais, o maior"""
    a, b = above + 2, baseline - 6
    if b <= a: return None
    blank = ~ink(n)[int(a * SC):int(b * SC), int(LEFT * SC):int(RIGHT * SC)].any(axis=1)
    runs, start = [], None
    for i, v in enumerate(list(blank) + [False]):
        if v and start is None: start = i
        elif not v and start is not None: runs.append((i - start, (start + i) / 2)); start = None
    if not runs: return None
    wide = [r for r in runs if r[0] >= 6]
    return a + (wide[-1] if wide else max(runs))[1] / SC

lists, answers, faults = [], [], []
for z in zones:
    body = flow[z['start'] + 1: z['resp'] if z['resp'] is not None else z['end']]
    end_line = flow[z['resp']] if z['resp'] is not None else (flow[z['end']] if z['end'] < len(flow) else None)
    sec, head_line = z['section'], flow[z['start']]
    # instruções
    instr, used, k = [], set(), 0
    while k < len(body):
        l = body[k]
        forced = any(p == l['page'] and abs(l['top'] - y) <= 5 for p, y in INSTRUCOES)
        marked = any(s == sec and p == l['page'] and abs(y - l['y']) <= 6 for p, x, y, n, s in MARCAS)
        if not marked and not NUM.match(l['w'][0]['t'].split()[0]) and (forced or (EXTRA.match(l['t']) and l['x0'] < 42) or (INSTR.match(l['t']) and l['x0'] < 70 and l['x1'] - l['x0'] > 130)):
            group = [l]; j = k + 1
            while j < len(body):
                m = body[j]
                if m['page'] == group[-1]['page'] and abs(m['y'] - group[-1]['y']) <= 10 and m['x0'] >= 100 and len(m['t']) <= 3: j += 1; continue  # índice de integral na instrução
                if m['page'] == group[-1]['page'] and 0 < m['y'] - group[-1]['y'] <= 18 and m['x0'] < 42 and not NUM.match(m['w'][0]['t'].split()[0]) and not re.search(r'[.:]$', group[-1]['t']): group.append(m); j += 1
                else: break
            text = ' '.join(g['t'] for g in group)
            rg = RANGE.search(text.replace('&', '8'))
            instr.append({'at': k, 'n': len(group), 'page': l['page'], 'top': l['top'], 'bottom': group[-1]['y'] + 4, 'range': [int(rg.group(1)), int(rg.group(2))] if rg else None, 'layer': text[:160]})
            used.update(range(k, j)); k = j
        else: k += 1
    # marcadores
    marks, expect = [], 1
    cands = []
    for k, l in enumerate(body):
        if k in used: continue
        for wi, w in enumerate(l['w']):
            # a camada traz trechos ("1. z = …"), não só palavras: o número abre o trecho ou vem no meio dele ("… 3. A = …")
            found = [(m.start(1), int(m.group(1).translate(TROCAS))) for m in re.finditer(r'(?:^|(?<=\s))(\d[\dTIlSO]?|[TIlS])[.,](?!\d\d)', w['t'])]
            forced = next((n for p, x, y, n, s in MARCAS if s == sec and p == l['page'] and abs(w['x0'] - x) <= 6 and abs(l['y'] - y) <= 6), None)
            if forced is not None: found = [(0, forced)] + [f for f in found if f[0] > 0 and f[1] != forced]
            for at_char, n in found:
                gap = w['x0'] - l['w'][wi - 1]['x1'] if wi else 99
                if at_char == 0 and wi and gap <= 6 and forced is None: continue
                x = w['x0'] + (w['x1'] - w['x0']) * at_char / max(1, len(w['t']))
                if n < 1: continue
                cands.append({'n': n, 'page': l['page'], 'x': x, 'y': l['y'], 'top': l['top'], 'k': k, 'forced': forced is not None and at_char == 0})
    for p, x, y, n, s in MARCAS:  # número sem palavra nenhuma na camada
        if s == sec and not any(c['n'] == n and c['page'] == p and abs(c['y'] - y) <= 6 for c in cands):
            cands.append({'n': n, 'page': p, 'x': x, 'y': y, 'top': y - 8, 'k': None, 'forced': True})
    cands.sort(key=lambda c: (c['page'], c['y']))
    row, last = 0, None
    for c in cands:  # a linha é o grupo de linhas de base vizinhas (a grade de 3 colunas não se alinha ao ponto)
        if last is None or c['page'] != last[0] or c['y'] - last[1] > 7: row += 1
        c['row'] = row; last = (c['page'], c['y'])
    cands.sort(key=lambda c: (c['row'], c['x']))
    # a maior sequência crescente de números, na ordem de leitura (saltos curtos custam pouco: são números que o OCR perdeu)
    best = []
    for i, c in enumerate(cands):
        score, back = (1.0 - 0.1 * (c['n'] - 1), None) if c['n'] <= 4 else (-99, None)
        for j in range(i):
            step = c['n'] - cands[j]['n']
            if 1 <= step <= 6 and best[j][0] + 1 - 0.1 * (step - 1) > score: score, back = best[j][0] + 1 - 0.1 * (step - 1), j
        best.append((score, back))
    at = max(range(len(cands)), key=lambda i: best[i][0], default=None)
    while at is not None and best[at][0] > -50:
        marks.append(cands[at]); at = best[at][1]
    marks.reverse()
    got = {c['n'] for c in marks}
    if marks:
        lost = [n for n in range(1, max(got) + 1) if n not in got]
        if lost: faults.append((sec, 'FALTAM', lost, 'max', max(got), [(n, next(((m['page'], round(m['y'])) for m in marks if m['n'] > n), None)) for n in lost]))
        tail = [c for c in cands if c['page'] >= marks[-1]['page'] and c['n'] > marks[-1]['n'] and c['x'] < 60]
        if tail: faults.append((sec, 'sobra depois do fim', [(c['page'], c['n'], round(c['x']), round(c['y'])) for c in tail[:4]]))
    else: faults.append((sec, 'sem marcadores', [(c['page'], c['n'], round(c['x']), round(c['y'])) for c in cands[:6]]))
    rows = []
    for c in marks:
        if rows and rows[-1][0]['row'] == c['row']: rows[-1].append(c)
        else: rows.append([c])
    exs = []
    stops = [(i['page'], i['top']) for i in instr] + ([(end_line['page'], end_line['top'])] if end_line else [])
    def row_top(ri):
        row = rows[ri]; page = row[0]['page']; base = min(d['y'] for d in row)
        above = [max(d['y'] for d in rows[ri - 1])] if ri and rows[ri - 1][0]['page'] == page else []
        above += [i['bottom'] - 2 for i in instr if i['page'] == page and i['bottom'] < base]
        y = cut(page, max(above), base) if above else None
        return y if y is not None else min(d['top'] for d in row) - 3
    for ri, row in enumerate(rows):
        for ci, c in enumerate(row):
            x0 = c['x'] - (9 if c['forced'] and ci == 0 else 3)
            x1 = row[ci + 1]['x'] - 4 if ci + 1 < len(row) else RIGHT
            top = row_top(ri)
            nxt = rows[ri + 1][0] if ri + 1 < len(rows) else None
            limits = [y for p, y in stops if p == c['page'] and y > c['y']]
            if nxt and nxt['page'] == c['page']: limits.append(row_top(ri + 1))
            limits += [b[1] for p, b, n, s in FIGURAS if p == c['page'] and b[1] > c['y']]
            bottom = min(limits) if limits else 740
            box = tight(c['page'], x0, top, x1, bottom)
            if box is None: faults.append((sec, c['n'], 'caixa vazia', c['page'])); continue
            regions = [{'page': c['page'], 'box': box}]
            if ci == len(row) - 1 and nxt and nxt['page'] > c['page']:
                p2 = nxt['page']
                lim = min([row_top(ri + 1)] + [y for p, y in stops if p == p2])
                if any(l['page'] == p2 and l['top'] < lim - 2 for l in body):
                    more = tight(p2, LEFT, 45, RIGHT, lim)
                    if more: regions.append({'page': p2, 'box': more})
            mine = [k for k, ins in enumerate(instr) if (ins['page'], ins['top']) <= (c['page'], c['y']) and (ins['range'] is None or ins['range'][0] <= c['n'] <= ins['range'][1])]
            exs.append({'n': c['n'], 'regions': regions, 'instr': mine[-1] if mine else None, 'mark': None if c['forced'] else c['n']})
    ins_out = []
    for i in instr:
        box = tight(i['page'], LEFT, i['top'] - 2, RIGHT, i['bottom'])
        ins_out.append({'page': i['page'], 'box': box, 'range': i['range'], 'layer': i['layer']})
    figures = [{'page': p, 'box': b, 'exercise': n} for p, b, n, s in FIGURAS if s == sec]
    lists.append({'section': sec, 'chapter': int(sec.split('.')[0]), 'heading': {'page': head_line['page'], 'y': round(head_line['top'], 1)}, 'instructions': ins_out, 'exercises': exs, 'figures': figures})
    # respostas
    if z['resp'] is None: continue
    start, stop = flow[z['resp']], (flow[z['end']] if z['end'] < len(flow) else None)
    p0, p1 = start['page'], stop['page'] if stop else start['page']
    regs = []
    for p in range(p0, p1 + 1):
        yf = start['y'] + 4 if p == p0 else 42
        yt = stop['top'] - 2 if stop and p == p1 else 742
        if yt - yf < 8: continue
        a = ink(p)[int(yf * SC):int(yt * SC), int(LEFT * SC):int(RIGHT * SC)]
        rowsink = a.any(axis=1)
        bands, y = [], 0
        while y < len(rowsink):
            if rowsink[y]:
                y2 = y
                while y2 < len(rowsink) and rowsink[y2]: y2 += 1
                if y2 - y >= 4:
                    if bands and y - bands[-1][1] < 3: bands[-1][1] = y2
                    else: bands.append([y, y2])
                y = y2
            else: y += 1
        chunk = []
        def flush():
            if chunk:
                box = tight(p, LEFT, yf + chunk[0][0] / SC - 1, RIGHT, yf + chunk[-1][1] / SC + 1)
                if box: regs.append({'page': p, 'box': box})
        for b in bands:
            if chunk and (b[1] - chunk[0][0]) / SC > 210: flush(); chunk = []
            chunk.append(b)
        flush()
    answers.append({'section': sec, 'heading': {'page': p0, 'y': round(start['top'], 1)}, 'end': {'page': p1, 'y': round(stop['top'], 1) if stop else 742}, 'regions': regs})

json.dump({'version': 1, 'book': 'avila-calculo3-v1', 'chapters': chapters, 'lists': lists, 'answers': answers}, open(OUT, 'w'), ensure_ascii=False)
print('capitulos', [(c['n'], c['page'], c['title'][:30]) for c in chapters])
print(len(lists), 'listas', sum(len(l['exercises']) for l in lists), 'exercicios', sum(len(l['instructions']) for l in lists), 'instrucoes', len(answers), 'blocos', sum(len(a['regions']) for a in answers), 'faixas')
for l in lists: print(l['section'], len(l['exercises']), l['heading']['page'], end='; ')
print()
for f in faults: print(*f)
