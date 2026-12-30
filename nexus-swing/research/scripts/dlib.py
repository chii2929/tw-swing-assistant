import numpy as np,pandas as pd,warnings; warnings.filterwarnings('ignore')
FEE=0.001425*.28; TAX=.0015
def tick(p):
    return np.select([p<10,p<50,p<100,p<500,p<1000],[.01,.05,.1,.5,1.],5.)
def cost(e,x,s=1,side=1):
    return FEE*2+TAX+s*(tick(e)+tick(x))/e
def load():
    z=np.load('data/panel.npz',allow_pickle=True); d={k:z[k] for k in z.files}
    o,h,l,c,ac,v=(d[k].astype(float) for k in('raw_open','raw_high','raw_low','raw_close','close','volume'))
    T=pd.to_datetime(d['dates']); sh=lambda a,n=1: np.vstack([np.full((n,a.shape[1]),np.nan),a[:-n]])
    adj=ac/c; pc=sh(ac)/adj          # reference price today: previous adjusted close in today's raw units
    to=pd.DataFrame(c*v).rolling(20,min_periods=15).mean().to_numpy()
    tr=np.maximum(h,pc)-np.minimum(l,pc); atr=pd.DataFrame(tr/c).rolling(14,min_periods=10).mean().to_numpy()
    r1=ac/sh(ac)-1; r5=ac/sh(ac,5)-1; r20=ac/sh(ac,20)-1
    rv=v/sh(pd.DataFrame(v).rolling(20,min_periods=15).mean().to_numpy())
    loc=np.where(h>l,(c-l)/(h-l),.5); intr=c/o-1
    ma20=pd.DataFrame(ac).rolling(20).mean().to_numpy()
    X=dict(gap=o/pc-1,r1=sh(r1),r5=sh(r5),r20=sh(r20),rv=sh(rv),loc=sh(loc),intr=sh(intr),atr=sh(atr),dist=sh(ac/ma20-1))
    ok=(sh(to)>=1e8)&(o>0)&(v>0)&(np.abs(X['gap'])<.105)&np.isfinite(X['r20'])&(pc>=10)
    bg=d['bo']/ (np.r_[np.nan,d['bac'][:-1]]/(d['bac']/d['bc']))-1
    X['mgap']=np.repeat(bg[:,None],o.shape[1],1)
    lu=np.vectorize(lambda x:x)(pc*1.1); lim=dict(up=o>=pc*1.095,dn=o<=pc*.905,cup=c>=pc*1.095,cdn=c<=pc*.905)
    return dict(T=T,codes=d['codes'],o=o,h=h,l=l,c=c,pc=pc,X=X,ok=ok,lim=lim,no=sh(o[::-1])[::-1]*0+np.vstack([o[1:],o[-1:]])*1)
def day_stats(r,m):
    """r,m matrices -> per-trade mean, day-level mean & t"""
    n=m.sum(1); g=np.where(m,r,0).sum(1); k=n>0; dm=g[k]/n[k]
    return dict(n=int(n.sum()),days=int(k.sum()),trade=round(100*g.sum()/max(n.sum(),1),3),day=round(100*dm.mean(),3),t=round(dm.mean()/dm.std(ddof=1)*np.sqrt(len(dm)),2)) if k.sum()>5 else dict(n=int(n.sum()))
