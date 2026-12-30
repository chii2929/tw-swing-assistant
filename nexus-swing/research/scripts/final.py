from slib import *; import pickle,os
from sklearn.ensemble import HistGradientBoostingRegressor as G
import json; suf=json.load(open('data/listing.json'))
codes=D['codes']; ho=(T>='2025-07-01')[:,None]; fit=((T>='2017-03-01')&(T<'2025-07-01'))[:,None]
def ns_cap(cap,s=1):
    lv=pc*(1+cap); hit=(h>=lv)&(o<lv); x=np.where(hit,lv+tick(lv),np.where(np.isfinite(c),c,o)); return (o-x)/o-cost(o,x,s)
A=base&ho&(R['intr']>.8)&(R['loc']>.8)&(X['r1']<.09)&(X['gap']>.003)&(X['gap']<.02)&(X['mgap']>-.004)&(TR<=.0015)
av=lambda a:np.repeat(np.nanmean(np.where(D['ok'],a,np.nan),1)[:,None],o.shape[1],1)
F=np.stack([X[k] for k in X]+[R[k] for k in R]+[TR,av(X['r1']),av(X['gap'])],-1); y=net_short(); b=base&np.isfinite(y); i=b&fit; w=b&ho
p=np.full(b.shape,-np.inf); p[w]=np.mean([G(max_iter=200,max_depth=5,learning_rate=.04,min_samples_leaf=800,l2_regularization=10,random_state=s,max_features=.5).fit(F[i],np.clip(y[i],-.1,.1)).predict(F[w]) for s in range(5)],0)
B=pick(p,w&(p>.004),5); np.savez('data/final.npz',A=A,B=B)
C1,C2=ns_cap(.085),ns_cap(.085,2); P2=net_short(s=2)
print('universe short',day_stats(y,b&ho)); print('universe long gross',day_stats(c/o-1,b&ho))
for nm,m,r1,r2 in (('A',A,C1,C2),('B cap',B,C1,C2),('B close/lock',B,y,P2)):
    rep(nm,r1,m); rep(nm+' slip x2',r2,m); rep(nm+' <=95',r1,m&(o<=95)); print('   ',years(r1,m))
L=(T>='2026-10-05')[:,None]
for nm,m in (('A',A),('B',B)):
    rep(nm+' last 59d (same as baseline)',C1,m&L)
    n5=[]
    for t,j in zip(*np.where(m&L)):
        f=f'data/m/{codes[j]}.pkl'
        if not os.path.exists(f): continue
        g=pd.read_pickle(f); g=g[g.index.normalize()==T[t]]
        z=g[g.index.strftime('%H:%M')=='09:05']
        if len(z): e=float(z.open.iloc[0]); hi=float(g[g.index.strftime('%H:%M')>='09:05'].high.max()); lv=pc[t,j]*1.085; x=lv+float(tick(np.array(lv))) if hi>=lv else c[t,j]; n5.append((e-x)/e-float(cost(np.array(e),np.array(x))))
    print('   entry 09:05: n',len(n5),'net %.3f'%(100*np.mean(n5)) if n5 else '')
