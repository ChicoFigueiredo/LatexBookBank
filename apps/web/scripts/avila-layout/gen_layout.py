"""Gera src/modules/scan/domain/profiles/avila-calculo-layout.json (a planta de página do Cálculo vol. 1 de Ávila).

Ordem: zones.py (as listas "Exercícios" pela camada de OCR) -> azones.py (os blocos de respostas) -> run2.py (as manchas de tinta de cada lista, de páginas
renderizadas a 100 dpi: um `png/p-NNN.png` por página) -> cells.py (une as manchas em exercícios e confere com o número que o OCR leu; patches.py são as
correções feitas à mão olhando a página) -> gen_layout.py (a planta). Os caminhos são os da máquina do ensaio (ver `D` em seg.py); é um gerador de uso único.
"""
import json,re,sys
from collections import defaultdict
from cells import *
import seg
from seg import blobs
exec(open('zones.py').read().split("zones=[]")[0])  # pages (lines.txt)
zs=json.load(open('zones.json'))
extra=[{'from':[305,322],'to':[305,442]},{'from':[310,547],'to':[311,63]},{'from':[311,545],'to':[312,51]}]
zs=sorted(zs+extra,key=lambda z:tuple(z['from']))
az={tuple(a['from']):a for a in json.load(open('azones.json'))}
# section labels
heads=[]
for p in sorted(pages):
    if p<16: continue
    for (x0,x1,y,s,t) in sorted(pages[p]['lines'],key=lambda a:(a[2],a[0])):
        m=re.match(r'^(\d{1,2})\.(\d{1,2})\s+([A-ZÁÉÍÓÚÂÊÔÃÕÇ][^\d]{3,})',t.strip())
        if m and 9.5<=s<=13 and x0<70 and y>40: heads.append((p,y,int(m.group(1)),int(m.group(2)),m.group(3)))
labels=[]
for z in zs:
    p,y=z['from']
    prev=[h for h in heads if (h[0],h[1])<(p,y)]
    h=prev[-1]
    if re.search(r'Notas? hist',h[4]): lab=(h[2]+1,1)
    else: lab=(h[2],h[3])
    labels.append(lab)
assert len(set(labels))==len(labels),labels
# chapters
chapters=[]
for p in sorted(pages):
    if p<16: continue
    for (x0,x1,y,s,t) in pages[p]['lines']:
        m=re.match(r'^Cap[ií]tulo\s+(\d+)\s*$',t.strip())
        if m and s>=13 and x0<70:
            nxt=[l for l in pages[p]['lines'] if l[2]>y and l[2]<y+120 and l[3]>=16]
            title=' '.join(l[4] for l in sorted(nxt,key=lambda a:a[2])[:2])
            chapters.append({'n':int(m.group(1)),'page':p,'box':[x0,y-2,x1,y+s+2],'title':title})
print([ (c['n'],c['page'],c['title'][:40]) for c in chapters])
INS=re.compile(r'Exerc[ií]cios?\s+(\d+)\s*[A-Za-zÀ-ú]{1,2}\s*(\d+)')
def parse_range(t):
    m=INS.search(t)
    return [int(m.group(1)),int(m.group(2))] if m else None
FIGPARENT_KEY=None
def box(f): return [round(f['x0'],1),round(f['y0'],1),round(f['x1'],1),round(f['y1'],1)]
lists=[]
for zi,z in enumerate(zs):
    cs=final_cells(zi)
    zone=res[zi]
    # instructions: group instr blobs per page by vertical proximity
    ib=sorted([b for b in zone if b['instr']],key=lambda b:(b['page'],b['y0'],b['x0']))
    groups=[]
    for b in ib:
        if (b['x1']-b['x0'])<25: continue
        if groups and groups[-1][0]['page']==b['page'] and b['y0']-groups[-1][-1]['y1']<9 and abs(b['x0']-groups[-1][0]['x0'])<12: groups[-1].append(b)
        else: groups.append([b])
    instrs=[]
    for g in groups:
        txt=' '.join(l['t'] for b in g for l in b['ocr'] if b['y0']-1<=l['y']<=b['y1']+2)
        instrs.append({'page':g[0]['page'],'box':[round(min(b['x0'] for b in g)-2,1),round(min(b['y0'] for b in g)-2,1),round(max(b['x1'] for b in g)+2,1),round(max(b['y1'] for b in g)+2,1)],'range':parse_range(txt),'layer':txt[:160]})
    exs=[]
    for i,c in enumerate(cs):
        n=i+1
        allfr=[f for bl in c['blobs'] for f in bl.get('frags',[bl])]
        def isfig(f):
            h=f['y1']-f['y0']; w=f['x1']-f['x0']
            txt=''.join(l['t'] for l in f['ocr']) if f.get('ocr') else ''
            return zi!=17 and h>=38 and w>=40 and len(txt)<25
        figf=[f for f in allfr if isfig(f)]
        capf=[f for f in allfr if f not in figf and re.match(r'^Figura\s*\d',(f['ocr'][0]['t'] if f.get('ocr') else '').strip()) ]
        textf=[f for f in allfr if f not in figf and f not in capf]
        if not textf: textf=allfr; figf=[]; capf=[]
        regs=[]
        for r in region_of(textf): regs.append({'page':r['page'],'box':[round(r['x0']-2,1),round(r['y0']-2,1),round(r['x1']+2,1),round(r['y1']+2,1)]})
        figs=[]
        for f in figf:
            caps=[g for g in capf if g['page']==f['page'] and 0<=g['y0']-f['y1']<40]
            bx=[min([f['x0']]+[g['x0'] for g in caps])-2,f['y0']-2,max([f['x1']]+[g['x1'] for g in caps])+2,max([f['y1']]+[g['y1'] for g in caps])+2]
            figs.append({'page':f['page'],'box':[round(v,1) for v in bx]})
        merged=[]
        for fg in sorted(figs,key=lambda g:(g['page'],g['box'][1],g['box'][0])):
            for m in merged:
                if m['page']==fg['page'] and not (fg['box'][0]>m['box'][2]+10 or fg['box'][2]<m['box'][0]-10 or fg['box'][1]>m['box'][3]+10 or fg['box'][3]<m['box'][1]-10):
                    m['box']=[min(m['box'][0],fg['box'][0]),min(m['box'][1],fg['box'][1]),max(m['box'][2],fg['box'][2]),max(m['box'][3],fg['box'][3])]; break
            else: merged.append({'page':fg['page'],'box':list(fg['box'])})
        figs=merged
        pos=(regs[0]['page'],regs[0]['box'][1])
        cand=[k for k,ins in enumerate(instrs) if (ins['page'],ins['box'][1])<=pos and (ins['range'] is None or ins['range'][0]<=n<=ins['range'][1])]
        exs.append({'n':n,'regions':regs,'instr':cand[-1] if cand else None,'mark':c['mark'],'figures':figs})
    lfigs=[]
    for e in exs:
        for fg in e['figures']:
            nn=e['n']
            if (zi,fg['page'],round(fg['box'][1]))==FIGPARENT_KEY: pass
            lfigs.append({'page':fg['page'],'box':fg['box'],'exercise':24 if (labels[zi]==(8,3) and fg['page']==223 and fg['box'][1]>360) else nn})
        e.pop('figures')
    lists.append({'figures':lfigs,'section':f'{labels[zi][0]}.{labels[zi][1]}','chapter':labels[zi][0],'heading':{'page':z['from'][0],'y':z['from'][1]},'instructions':instrs,'exercises':exs})
# answers
def chunk_bands(bands,limit=210):
    out=[]; cur=[]
    for b in bands:
        if cur and b['y1']-cur[0]['y0']>limit:
            out.append(cur); cur=[]
        cur.append(b)
    if cur: out.append(cur)
    return out
answers=[]
for zi,z in enumerate(zs):
    key=tuple(z['to']) if tuple(z['from']) in [tuple(k) for k in az] and False else None
for zi,z in enumerate(zs):
    a=az.get(tuple(z['to'])) if tuple(z['to']) in az else None
    # azones.json keyed by the 'sugest' heading position (the zone 'to'); lists w/o answers have no entry there
    if a is None or zi in (43,44,45) and False: continue
    (p0,y0),(p1,y1)=a['from'],a['end']
    regs=[]
    for p in range(p0,p1+1):
        yf=(y0+14) if p==p0 else 44
        yt=(y1-2) if p==p1 else PH[p]*0.995
        if yt-yf<8: continue
        seg.ensure=None
        import os
        png=f'/home/chico/lbb-ensaios/anpec/avila1/png/p-{p:03d}.png'
        if not os.path.exists(png): raise SystemExit('falta '+png)
        bands=blobs(p,yf,yt,gap_row=1.2,gap_col=9999)
        bands=[b for b in bands if b['x1']-b['x0']>=6 and b['y1']-b['y0']>=3]
        for ch in chunk_bands(bands):
            regs.append({'page':p,'box':[round(min(b['x0'] for b in ch)-3,1),round(ch[0]['y0']-2,1),round(max(b['x1'] for b in ch)+3,1),round(ch[-1]['y1']+2,1)]})
    answers.append({'section':f'{labels[zi][0]}.{labels[zi][1]}','heading':{'page':p0,'y':y0},'end':{'page':p1,'y':y1},'regions':regs})
json.dump({'version':1,'book':'avila-calculo-v1','chapters':chapters,'lists':lists,'answers':answers},open('/home/chico/lbb-ensaios/anpec/avila1/layout.json','w'),ensure_ascii=False)
print(len(lists),sum(len(l['exercises']) for l in lists),sum(len(l['instructions']) for l in lists),len(answers),sum(len(a['regions']) for a in answers))
