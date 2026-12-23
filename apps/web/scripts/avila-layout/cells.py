import pickle,re,json,sys
from collections import defaultdict
res=pickle.load(open('res2.pkl','rb'))
res=[[b for b in z if (b['x1']-b['x0'])>=3 and (b['y1']-b['y0'])>=4] for z in res]
MS=re.compile(r'^\W{0,2}(\d{1,3})\s?(?:[.:]|,(?!\d))')
LOST=re.compile(r'^\W{0,2}[.,]\s')
for z in res:
    for b in z:
        b['mark']=None; b['lost']=False
        for l in sorted(b['ocr'],key=lambda l:l['y']):
            if l['x0']<=b['x0']+10:
                m=MS.match(l['t'].strip())
                if m and 1<=int(m.group(1))<=150: b['mark']=int(m.group(1)); break
        if b['mark'] is None and b['ocr']:
            b['lost']=any(l['x0']<=b['x0']+10 and LOST.match(l['t'].strip()) for l in b['ocr'])
MATHW={'senh','cosh','tanh','arcsen','arctg','tang','limite','sech','cosec','cotg','csch','coth','arccos','arcsec','sinh','arctan','secx','cscx'}
SUBITEM=re.compile(r'^\(?[a-h]\)')
def cluster(xs,tol=7):
    xs=sorted(xs); out=[]
    for x in xs:
        if out and x-out[-1][-1]<=tol: out[-1].append(x)
        else: out.append([x])
    return out
def overlap(a,b):
    w=min(a['x1'],b['x1'])-max(a['x0'],b['x0'])
    return w>0 and w>=0.2*min(a['x1']-a['x0'],b['x1']-b['x0'])
def above_prose(cell):
    txt=' '.join(l['t'] for b in cell['blobs'] for l in b['ocr'])
    return len([w for w in re.findall(r'[A-Za-zÀ-ú]{4,}',txt) if w.lower() not in MATHW])>=3
import json as _j
PH={p['pageNumber']:p['height'] for p in _j.load(open('/home/chico/lbb-ensaios/anpec/avila1/pages.json'))}
RMAX={}
def cells_of(zone):
    INS=defaultdict(list)
    for b in zone:
        if b['instr']: INS[b['page']].append(b)
    byp=defaultdict(list)
    for b in zone:
        if not b['instr']: byp[b['page']].append(b)
    cells=[]; 
    for p in sorted(byp):
        cand=sorted(byp[p],key=lambda b:(round(b['y0']/3),b['x0']))
        # rows
        rows=[]
        for b in sorted(cand,key=lambda b:b['y0']):
            if rows and b['y0']<=max(r['y1'] for r in rows[-1])-1: rows[-1].append(b)
            else: rows.append([b])
        def union(g):
            bs=sorted(g,key=lambda b:b['x0'])
            seen=set(); ls=[]
            for x in bs:
                for l in x['ocr']:
                    k=(l['y'],l['x0'],l['t'])
                    if k not in seen: seen.add(k); ls.append(l)
            ls.sort(key=lambda l:(l['y']//4,l['x0']))
            u={'x0':min(x['x0'] for x in bs),'x1':max(x['x1'] for x in bs),'y0':min(x['y0'] for x in bs),'y1':max(x['y1'] for x in bs),'page':p,'instr':False,'ocr':ls,
               'first':ls[0]['t'].strip() if ls else ''}
            u['frags']=[f for x in bs for f in x.get('frags',[x])]
            u['mark']=None; u['lost']=False
            for l in sorted(ls,key=lambda l:l['y']):
                if l['x0']<=u['x0']+10:
                    m=MS.match(l['t'].strip())
                    if m and 1<=int(m.group(1))<=150: u['mark']=int(m.group(1)); break
            if u['mark'] is None:
                u['lost']=any(l['x0']<=u['x0']+10 and LOST.match(l['t'].strip()) for l in ls)
            return u
        def coarse(r):
            gs=[]
            for x in sorted(r,key=lambda b:b['x0']):
                if gs and x['x0']-max(y['x1'] for y in gs[-1])<12: gs[-1].append(x)
                else: gs.append([x])
            return gs
        marks=[b['x0'] for b in cand if b['mark'] is not None]
        crows=[[union(g) for g in coarse(r)] for r in rows]
        L=min(b['x0'] for b in cand) if not marks else min(min(marks),min(b['x0'] for b in cand))
        org=[sum(c)/len(c) for c in cluster(marks)]
        multi=[b['x0'] for r in crows if len(r)>=2 for b in r]
        for c in cluster(multi):
            if len(c)>=2: org.append(sum(c)/len(c))
        org.append(L)
        org2=[sum(c)/len(c) for c in cluster(multi) if len(c)>=3]+[sum(c)/len(c) for c in cluster(marks) if len(c)>=3]
        org2=[sum(c)/len(c) for c in cluster(multi) if len(c)>=3]+[sum(c)/len(c) for c in cluster(marks) if len(c)>=3]
        def flush(b): return any(abs(b['x0']-o)<=7 for o in org)
        newrows=[]
        for r in rows:
            gs=[]
            rowprose=above_prose({'blobs':[union(r)]})
            for x in sorted(r,key=lambda b:b['x0']):
                gap=x['x0']-max(y['x1'] for y in gs[-1]) if gs else 0
                pw=(max(y['x1'] for y in gs[-1])-min(y['x0'] for y in gs[-1])) if gs else 0
                pf=union(gs[-1])['first'] if gs else ''
                narrow=gs and ((pw<40 and gap<20 and not pf) or (pw<45 and gap<20 and re.fullmatch(r'\W{0,2}\d{1,3}\W{0,2}',pf.strip() or 'x') is not None))
                orgsplit=gs and not narrow and not rowprose and gap>=2 and any(min(y['x0'] for y in gs[-1])<o-10 and o-5<=x['x0']<=o+8 for o in org2)
                if gs and (narrow or (not orgsplit and not (gap>=9 and (flush(x) or x['mark'] is not None or x['lost'])))): gs[-1].append(x)
                else: gs.append([x])
            newrows.append([u for u in (union(g) for g in gs) if (u['x1']-u['x0'])>=12 and (u['y1']-u['y0'])>=5])
        rows=newrows
        placed=[]  # (blob,cell) on this page
        RMAX[p]=sorted(b['x1'] for b in cand)[int(len(cand)*0.9)]
        for r in rows:
            for b in sorted(r,key=lambda b:b['x0']):
                above=None
                for pb,pc in reversed(placed):
                    if pb['y1']<=b['y0']+1 and overlap(pb,b):
                        above=(pb,pc); break
                gap=(b['y0']-above[0]['y1']) if above else None
                first=b['first']
                txt=' '.join(l['t'] for l in b['ocr'] if b['y0']+1<=l['y']<=b['y1']+2)
                words=[w for w in re.findall(r'[A-Za-zÀ-ú]{4,}',txt) if w.lower() not in MATHW]
                prose=len(words)>=3
                lower=bool(re.match(r'^[a-zà-ú]{3,}',first)) and not re.match(r'^(lim|sen|cos|tg|tan|ln|log|sec|cot|csc|exp|arc)',first)
                multi=len(r)>=2
                start=False
                contpage=bool(not any(i['y1']<=b['y0']+1 for i in INS[p]) and cells and cells[-1]['page']<p and not multi and b['y0']<100 and cells[-1]['blobs'][-1]['y1']>PH.get(cells[-1]['page'],842)-75 and (b['mark'] is None or b['mark']<len(cells)-2) and not b['lost'])
                if contpage and above is None: start=False
                elif (b['mark'] is not None or b['lost']) and not SUBITEM.match(first): start=True
                elif SUBITEM.match(first) and above: start=False
                elif above is None and not flush(b) and cells and cells[-1]['page']==p: start=False
                elif above is None:
                    start = multi or not (lower and cells)
                    if cells and cells[-1]['page']<p and not multi and not b['lost'] and b['mark'] is None and cells[-1]['blobs'][-1]['x1']>=RMAX.get(cells[-1]['page'],0)-8: start=False
                elif not flush(b): start=False
                elif multi: start=True
                elif prose or lower or above[0]['x1']>=RMAX[p]-8: start=False
                else: start=True
                if start:
                    c={'page':p,'blobs':[b],'mark':b['mark']}
                    cells.append(c); placed.append((b,c))
                else:
                    c=above[1] if above else cells[-1]
                    c['blobs'].append(b); placed.append((b,c))
    return cells
if __name__=='__main__':
    tot=0
    for zi,zone in enumerate(res):
        cs=cells_of(zone)
        bad=[]; n=0
        for i,c in enumerate(cs):
            n=i+1
            if c['mark'] is not None and c['mark']!=n: bad.append((c['page'],n,c['mark']))
        mx=max([c['mark'] for c in cs if c['mark']] or [0])
        marks_ok=sum(1 for i,c in enumerate(cs) if c['mark']==i+1)
        print(zi,'cells',len(cs),'maxmark',mx,'ok',marks_ok,'bad',bad[:5])

import copy
def region_of(blobs):
    out={}
    for b in blobs:
        r=out.setdefault(b['page'],[1e9,1e9,-1e9,-1e9])
        r[0]=min(r[0],b['x0']);r[1]=min(r[1],b['y0']);r[2]=max(r[2],b['x1']);r[3]=max(r[3],b['y1'])
    return [dict(page=p,x0=r[0],y0=r[1],x1=r[2],y1=r[3]) for p,r in sorted(out.items())]
def apply_patch(cs,ops):
    cs=list(cs)
    for op in ops:
        k=op[0]
        if k=='merge':   # merge cell n into n-1 (1-based)
            n=op[1]; cs[n-2]['blobs']+=cs[n-1]['blobs']; del cs[n-1]
        elif k=='mergeinto':
            n,m=op[1],op[2]; cs[m-1]['blobs']+=cs[n-1]['blobs']; del cs[n-1]
        elif k=='drop': del cs[op[1]-1]
        elif k=='cut': # ('cut', n, 'y'|'x', pos): drop frags with coord>=pos
            n,ax,pos=op[1],op[2],op[3]; c=cs[n-1]
            for b in c['blobs']:
                fr=b.get('frags',[b]); keep=[f for f in fr if (f['y0'] if ax=='y' else f['x0'])<pos]
                b['frags']=keep
            c['blobs']=[dict(b,x0=min(f['x0'] for f in b['frags']),x1=max(f['x1'] for f in b['frags']),y0=min(f['y0'] for f in b['frags']),y1=max(f['y1'] for f in b['frags'])) for b in c['blobs'] if b['frags']]
        elif k=='box': # ('box', n, [[x0,y0,x1,y1],...]) replace cell n by explicit boxes on its first page
            n=op[1]; pg=cs[n-1]['blobs'][0]['page']
            new=[{'page':pg,'mark':None,'blobs':[dict(x0=x0,y0=y0,x1=x1,y1=y1,page=pg,frags=[dict(x0=x0,y0=y0,x1=x1,y1=y1,page=pg,ocr=[])],first='',ocr=[])]} for x0,y0,x1,y1 in op[2]]
            cs[n-1:n]=new
        elif k=='split': # ('split', n, 'x'|'y', pos)  -> frags with coord>=pos go to new cell
            n,ax,pos=op[1],op[2],op[3]; c=cs[n-1]
            fr=[f for b in c['blobs'] for f in b.get('frags',[b])]
            key=(lambda f:f['x0']) if ax=='x' else (lambda f:f['y0'])
            a=[f for f in fr if key(f)<pos]; b2=[f for f in fr if key(f)>=pos]
            def cell(fs):
                return {'page':fs[0]['page'],'blobs':[dict(x0=min(f['x0'] for f in fs),x1=max(f['x1'] for f in fs),y0=min(f['y0'] for f in fs),y1=max(f['y1'] for f in fs),page=fs[0]['page'],frags=fs,first=fs[0].get('first',''),ocr=[])],'mark':None}
            cs[n-1:n]=[cell(x) for x in (a,b2) if x]
    return cs

PATCH={}
try:
    from patches import PATCH
except Exception as e: print('no patches',e)
def final_cells(zi):
    return apply_patch(cells_of(res[zi]),PATCH.get(zi,[]))
