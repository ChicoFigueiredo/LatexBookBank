import numpy as np, re, json, sys
from PIL import Image, ImageDraw
SC=100/72
D='/home/chico/lbb-ensaios/anpec/avila1/'
# OCR lines
pages={};cur=None
for l in open(D+'lines.txt',encoding='utf8'):
    m=re.match(r'=== p\.(\d+) ([\d.]+)x([\d.]+)',l)
    if m: cur=int(m.group(1)); pages[cur]={'w':float(m.group(2)),'h':float(m.group(3)),'lines':[]}; continue
    m=re.match(r'\s*(\d+)-\s*(\d+) y\s*(\d+) s([\d.]+) \| (.*)',l)
    if m: pages[cur]['lines'].append(dict(x0=int(m.group(1)),x1=int(m.group(2)),y=int(m.group(3)),s=float(m.group(4)),t=m.group(5)))

def blobs(page,yf,yt,gap_row=6.5,gap_col=12):
    im=Image.open(D+f'png/p-{page:03d}.png').convert('L')
    a=np.array(im)<195
    H,W=a.shape
    ys,xs=np.nonzero(a)
    seen=np.zeros(a.shape,bool)
    comps=[]
    for y,x in zip(ys.tolist(),xs.tolist()):
        if seen[y,x]: continue
        st=[(y,x)]; seen[y,x]=True
        x0=x1=x; y0=y1=y; area=0
        while st:
            cy,cx=st.pop(); area+=1
            if cx<x0:x0=cx
            if cx>x1:x1=cx
            if cy<y0:y0=cy
            if cy>y1:y1=cy
            for dy in (-1,0,1):
                ny=cy+dy
                if ny<0 or ny>=H: continue
                for dx in (-1,0,1):
                    nx=cx+dx
                    if 0<=nx<W and a[ny,nx] and not seen[ny,nx]:
                        seen[ny,nx]=True; st.append((ny,nx))
        if y1/SC<yf or y0/SC>yt: continue
        comps.append([x0,y0,x1+1,y1+1,area])
    # despeckle: drop isolated tiny comps
    big=[c for c in comps if max(c[2]-c[0],c[3]-c[1])>=5 or c[4]>=14]
    keep=[]
    for c in comps:
        if c in big: keep.append(c); continue
        cx=(c[0]+c[2])/2;cy=(c[1]+c[3])/2
        if any(abs(cx-(b[0]+b[2])/2)<(b[2]-b[0])/2+10 and abs(cy-(b[1]+b[3])/2)<(b[3]-b[1])/2+10 for b in big): keep.append(c)
    keep=[c for c in keep if c[1]/SC>=yf and c[3]/SC<=yt+2]
    if not keep: return []
    keep.sort(key=lambda c:c[1])
    rows=[]
    for c in keep:
        if rows and (c[1]-rows[-1][1])/SC<gap_row: rows[-1][1]=max(rows[-1][1],c[3]); rows[-1][2].append(c)
        else: rows.append([c[1],c[3],[c]])
    out=[]
    for r in rows:
        cs=sorted(r[2],key=lambda c:c[0])
        segs=[]
        for c in cs:
            if segs and (c[0]-segs[-1][1])/SC<gap_col: segs[-1][1]=max(segs[-1][1],c[2]); segs[-1][3].append(c)
            else: segs.append([c[0],c[2],0,[c]])
        for s in segs:
            y0=min(c[1] for c in s[3]);y1=max(c[3] for c in s[3])
            out.append(dict(x0=s[0]/SC,x1=s[1]/SC,y0=y0/SC,y1=y1/SC))
    return out

def ocr_in(page,b):
    ls=[l for l in pages[page]['lines'] if b['x0']-3<=(l['x0']+l['x1'])/2<=b['x1']+3 and b['y0']-6<=l['y']<=b['y1']+3]
    ls.sort(key=lambda l:(l['y']//4,l['x0']))
    return ls
