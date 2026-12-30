from dlib import *
D=load(); X=D['X']; o,h,l,c,pc,no,lim=(D[k] for k in('o','h','l','c','pc','no','lim')); T=D['T']
R={k:pd.DataFrame(np.where(D['ok'],X[k],np.nan)).rank(axis=1,pct=True).to_numpy() for k in('r1','loc','intr','dist','r20','r5','atr','rv','gap')}
TR=tick(o)/o
def net_short(stop=None,s=1,pen=True):
    x=np.where(np.isfinite(c),c,o).copy()
    if stop is not None:
        st=o*(1+stop); hit=h>=st; x=np.where(hit,np.minimum(st,pc*1.1),x)
    locked=(c>=pc*1.095)&((stop is None)|(o*(1+(stop or 9))>=pc*1.095))
    if pen: x=np.where(locked,np.fmax(no,c),x)      # could not buy back at the close: covered at the next open
    return (o-x)/o-cost(o,x,s)
def pick(score,mask,n):
    v=np.where(mask&np.isfinite(score),score,-np.inf); idx=np.argsort(-v,1,kind='stable')[:,:n]; m=np.zeros_like(mask); 
    np.put_along_axis(m,idx,True,1); return m&np.isfinite(v)
def rep(name,r,m):
    s=day_stats(r,m); k=m.any(1); w=100*(r[m]>0).mean() if m.any() else 0
    print(f"{name:46s} n={s['n']:6d} days={s.get('days',0):5d} trade={s.get('trade',0):7.3f} day={s.get('day',0):7.3f} t={s.get('t',0):6.2f} win={w:4.1f} worst5%={100*np.percentile(r[m],5):.1f}")
def years(r,m):
    return ' '.join(f"{y}:{100*np.where(m,r,0)[T.year==y].sum()/max(m[T.year==y].sum(),1):+.2f}({m[T.year==y].sum()})" for y in sorted(set(T.year)) if m[T.year==y].any())
tr=((T>='2017-03-01')&(T<'2022-01-01'))[:,None]
base=D['ok']&~lim['up']&~lim['dn']
