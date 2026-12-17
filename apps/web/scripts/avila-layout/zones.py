import re,json
pages={};cur=None
for l in open('/home/chico/lbb-ensaios/anpec/avila1/lines.txt',encoding='utf8'):
    m=re.match(r'=== p\.(\d+) ([\d.]+)x([\d.]+)',l)
    if m: cur=int(m.group(1)); pages[cur]={'h':float(m.group(3)),'lines':[]}; continue
    m=re.match(r'\s*(\d+)-\s*(\d+) y\s*(\d+) s([\d.]+) \| (.*)',l)
    if m: pages[cur]['lines'].append((int(m.group(1)),int(m.group(2)),int(m.group(3)),float(m.group(4)),m.group(5)))
zones=[]; open_=None
for p in sorted(pages):
    if p<16: continue
    for (x0,x1,y,s,t) in sorted(pages[p]['lines'],key=lambda a:(a[2],a[0])):
        if re.match(r'^Exerc[ií]cios\.?$',t.strip()) and s>=9.5 and x0<70:
            open_={'from':(p,y),'sec':None}
        elif re.search(r'sugest',t.strip(),re.I) and s>=9.5 and x0<70 and open_:
            open_['to']=(p,y); zones.append(open_); open_=None
json.dump(zones,open('zones.json','w'))
print(len(zones))
for z in zones: print(z['from'],z['to'])
