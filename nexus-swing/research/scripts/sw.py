import sys,json,warnings; warnings.filterwarnings('ignore'); sys.path.insert(0,__import__('os').environ.get('NEXUS','../..'))
import numpy as np,pandas as pd,yaml,dataclasses
from nexus import strategy as S,backtest as B,universe as U
from nexus.market import ceil_tick,floor_tick,tick,fee,tax
cfg=yaml.safe_load(open(__import__('os').environ.get('NEXUS','../..')+'/config.yaml')); which=sys.argv[1]; r=cfg['risk']
lst=json.load(open('data/listing.json')); codes=U.CODES if which=='main' else list(lst); CL=U.CLUSTER_OF if which=='main' else {c:x['industry'] for c,x in lst.items()}
rd=lambda c:pd.read_pickle(f'data/d/{c}.pkl')[['open','high','low','close','volume']].astype(float)
P=S.make_panel({c:rd(c) for c in [*codes,U.INDEX,*U.ANCHORS]},codes); prm=cfg['strategy']['params'] if which=='main' else cfg['scan']['params']
class X: pass
def prep(p):
    d=X(); a=lambda q:q.reindex(columns=codes2).to_numpy(float); codes2=list(p.close.columns); d.codes=codes2; d.dates=p.close.index
    if which=='main': f=S.factors(p,cfg['strategy']['weights']); f['setup']=S.setups(p,f,cfg['strategy'])
    else: f=S.scan_factors(p,cfg['scan'])
    d.o,d.h,d.l,d.c,d.last=a(p.open),a(p.high),a(p.low),a(p.close),a(p.close.ffill()); d.atr,d.score,d.ma60=a(f['atr']),a(f['score']),a(f['ma60']); d.setup=f['setup'].to_numpy(bool); d.regime=S.regime(p.index).to_numpy()
    k=(lambda x:x.isocalendar()[:2]) if which=='main' else (lambda x:(x.year,x.month)); d.reb=[False]+[k(y)!=k(x) for x,y in zip(d.dates,d.dates[1:])]; return d
D0=prep(P); lag=dataclasses.replace(P,anchors=P.anchors.shift(1)) ; DE=prep(lag) if which=='main' else D0
def sim(mode,start,end):
    d=D0; cash=eq=100000.; pos={}; E=[]; TR=[]; fuse={'peak':cash,'halt':0}; expo=[]
    def sell(j,px,t):
        nonlocal cash
        x=pos.pop(j); px=floor_tick(px-tick(px)); amt=px*x['n']; net=amt-fee(amt,cfg)-tax(amt,cfg); cash+=net; TR.append(net/x['cost']-1)
    def why(j,t):
        return pos[j]['exit'] or S.exit_reason(d.last[t-1,j],d.ma60[t-1,j],d.score[t-1,j],d.regime[t-1],d.reb[t],prm)
    def buy(sd,s,t,price,prevrow,free=()):
        nonlocal cash
        slots=round(r['positions']*r['exposure'][d.regime[s]]) if not fuse['halt'] else 0
        for j in sorted(np.where(sd.setup[s]&~np.isnan(sd.score[s]))[0],key=lambda j:-sd.score[s,j])[:r['positions']*2]:
            act=[k for k in pos if k not in free]
            if len(act)>=slots: break
            o=price[t,j]; prev=d.last[prevrow,j]; atr=d.atr[s,j]
            if j in pos or np.isnan(o) or o>=prev*1.095 or sum(CL[d.codes[k]]==CL[d.codes[j]] for k in act)>=r['max_per_cluster']: continue
            px=ceil_tick(o+tick(o))
            if s<t and px>d.c[s,j]+r['gap_atr_multiple']*atr: continue
            n=S.size(eq,cash,px,cfg)
            if not n: continue
            co=n*px+fee(n*px,cfg); cash-=co; st=S.initial_stop(px,atr,prm)
            pos[j]=dict(n=n,cost=co,stop=st,exit='停損' if mode=='open' and d.l[t,j]<=st else None)
    for t in range(start,end):
        for j in list(pos):
            if np.isnan(d.o[t,j]) or (d.h[t,j]==d.l[t,j] and d.c[t,j]<d.last[t-1,j]*.91): continue
            if why(j,t): sell(j,d.o[t,j],t)
            elif d.l[t,j]<=pos[j]['stop']: sell(j,min(d.o[t,j],pos[j]['stop']),t)
        if mode=='open' and d.reb[t]: buy(d,t-1,t,d.o,t-1)
        if mode=='late' and d.reb[t]: buy(d,t-1,t,d.c,t-1)
        eq=cash+sum(x['n']*d.last[t,j] for j,x in pos.items())
        if mode=='early' and t+1<end and d.reb[t+1]: buy(DE,t,t,d.c,t-1,{j for j in pos if why(j,t+1)}); eq=cash+sum(x['n']*d.last[t,j] for j,x in pos.items())
        S.update_fuse(fuse,eq,r); E.append(eq); expo.append(1-cash/eq)
    return pd.Series(E,d.dates[start:end]),TR,np.mean(expo)
per=[('2017-07-01','2022-01-01'),('2022-01-01','2025-07-01'),('2025-07-01','2027-01-01')]; d=D0
def tt(x): return f'{100*x.mean():+.3f}% t={x.mean()/x.std(ddof=1)*len(x)**.5:+.2f} (days {len(x)})'
rows=[]
for t in range(130,len(d.dates)):
    if not d.reb[t] or d.regime[t-1]=='bear': continue
    c=sorted(np.where(d.setup[t-1]&~np.isnan(d.score[t-1]))[0],key=lambda j:-d.score[t-1,j])[:8]; c=[j for j in c if d.o[t,j]>0 and d.o[t,j]<d.c[t-1,j]*1.095 and d.o[t,j]<=d.c[t-1,j]+d.atr[t-1,j]]
    if c: rows.append((d.dates[t],np.mean(d.c[t,c]/d.o[t,c]-1),np.mean(d.c[t-1,c]/d.o[t,c]-1),len(c)))
q=pd.DataFrame(rows,columns=['d','late','early','n']).set_index('d')
print('==',which,'buy-price change vs open (negative = cheaper)')
for a,b in per+[('2017-07-01','2027-01-01')]: z=q[(q.index>=a)&(q.index<b)]; print(a,b,'late',tt(z.late),'| early',tt(z.early),'n',z.n.sum())
for a,b in per+[('2017-07-01','2027-01-01')]:
    s,e=np.searchsorted(d.dates,pd.Timestamp(a)),np.searchsorted(d.dates,pd.Timestamp(b))
    for m in ('open','late','early'): E,TR,x=sim(m,s,e); k=B.metrics(E,TR); print(a[:7],m,'cagr',k['cagr'],'sharpe',k['sharpe'],'dd',k['max_drawdown'],'n',k['trades'],'avg/trade %.2f%%'%(100*np.mean(TR)),'expo %.2f'%x)
b0=pd.read_pickle('data/d/0050.pkl').close.astype(float)
for a,b in per: print('0050',a[:7],{k:v for k,v in B.metrics(b0[(b0.index>=a)&(b0.index<b)],[]).items() if k in('cagr','sharpe','max_drawdown')})
