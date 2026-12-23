import json,re,sys,pickle
from seg import *
zs=json.load(open('zones.json'))
extra=[{'from':[305,322],'to':[305,442]},{'from':[310,547],'to':[311,63]},{'from':[311,545],'to':[312,51]}]
zs=sorted(zs+extra,key=lambda z:tuple(z['from']))
INSTR=re.compile(r'Exerc[ií]cios?\s+\d|nos problemas seguintes|Construa os gr|Calcule as|Calcule os',re.I)
MARK=re.compile(r'^\W{0,2}(\d{1,3})\s?[.,:;]?')
MARK_STRICT=re.compile(r'^\W{0,2}(\d{1,3})\s?(?:[.:]|,(?!\d))')
MARK_DOT=re.compile(r'^\W{0,2}(\d{1,3})\s?[.:]\s')
SUBITEM=re.compile(r'^\(?[a-h]\)')
TOP=44
# pdftoppm pages missing: render on demand
import os,subprocess
def ensure(p):
    out=D+f'png/p-{p:03d}.png'
    if not os.path.exists(out):
        subprocess.run(['pdftoppm','-r','100','-f',str(p),'-l',str(p),'-png','/mnt/bak/LatexBookBank/ensaios/avila1-cache/avila1-ocr.pdf',D+'png/p'],check=True)
def fine(p,yf,yt): return blobs(p,yf,yt,gap_row=0.7,gap_col=6)
def instr_lines(p,y0lim,y1lim):
    """OCR lines that are instruction paragraphs: a matching line plus following non-marker flush lines"""
    ls=sorted([l for l in pages[p]['lines'] if y0lim<=l['y']<=y1lim],key=lambda l:(l['y'],l['x0']))
    out=[]
    i=0
    while i<len(ls):
        l=ls[i]; t=l['t'].strip()
        if INSTR.search(t) and not MARK_STRICT.match(t) and l['x1']-l['x0']>120:
            out.append(l)
            # continuation lines: next lines flush-left (same x0±4) within 14pt not marker and long-ish and ending previous w/o period? take while previous line wide (x1>500 or ends with comma)
            j=i+1; prev=l
            while j<len(ls):
                m=ls[j]; mt=m['t'].strip()
                if 0<m['y']-prev['y']<=15 and abs(m['x0']-l['x0'])<=4 and not MARK_DOT.match(mt) and not prev['t'].strip().endswith(('.','?','!',')')) :
                    out.append(m); prev=m; j+=1
                else: break
            i=j
        else: i+=1
    return out
def run(z):
    (p0,y0),(p1,y1)=z['from'],z['to']
    allb=[]
    for p in range(p0,p1+1):
        ensure(p)
        yf=(y0+14) if p==p0 else TOP
        yt=y1-2 if p==p1 else pages[p]['h']*0.995
        il=instr_lines(p,yf-1,yt+1)
        bs=fine(p,yf,yt)
        for b in bs:
            b['page']=p
            cy=(b['y0']+b['y1'])/2
            b['instr']=any((l['y']-5<=cy<=l['y']+9 or b['y0']-1<=l['y']<=b['y1']+1) and b['x0']<l['x1']+5 and b['x1']>l['x0']-5 for l in il)
            ls=ocr_in(p,b); b['ocr']=ls
            f=ls[0]['t'].strip() if ls else ''
            b['first']=f
            m=MARK_STRICT.match(f); b['mark']=int(m.group(1)) if m else None
            allb.append(b)
    return allb
if __name__=='__main__':
    res=[]
    for zi,z in enumerate(zs):
        res.append(run(z))
        print(zi,z['from'],len(res[-1]),sum(1 for b in res[-1] if b['instr']))
    pickle.dump(res,open('res2.pkl','wb'))
