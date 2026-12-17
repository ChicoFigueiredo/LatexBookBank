import re,json
exec(open('zones.py').read().split("zones=[]")[0])
zs=json.load(open('zones.json'))
extra=[{'from':[305,322],'to':None},{'from':[310,547],'to':None},{'from':[311,545],'to':None}]
# lists without answers: 3 extra zones have 'to' = next section start; their answers don't exist
zs2=sorted(zs,key=lambda z:tuple(z['from']))
def is_head(x0,s,t,y):
    t=t.strip()
    if y<44 or x0>=70: return False
    if re.match(r'^(\d{1,2})\.(\d{1,2})\s+[A-ZÁÉÍÓÚÂÊÔÃÕÇ][^\d]{3,}',t) and 9.5<=s<=13: return True
    if re.match(r'^Cap[ií]tulo\s+\d',t) and s>=12: return True
    if re.match(r'^Exerc[ií]cios\.?$',t) and s>=9.5: return True
    return False
out=[]
for z in zs2:
    p,y=z['to']
    end=None
    for q in range(p,p+8):
        for (x0,x1,yy,s,t) in sorted(pages[q]['lines'],key=lambda a:(a[2],a[0])):
            if (q,yy)>(p,y+4) and is_head(x0,s,t,yy):
                end=(q,yy,t[:30]); break
        if end: break
    out.append({'from':[p,y],'end':list(end[:2]),'endtext':end[2]})
json.dump(out,open('azones.json','w'))
for o in out: print(o['from'],o['end'],o['endtext'])
