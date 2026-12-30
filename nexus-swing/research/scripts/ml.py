from slib import *
from sklearn.ensemble import HistGradientBoostingRegressor as G
from sklearn.linear_model import Ridge
va=((T>='2022-01-01')&(T<'2025-07-01'))[:,None]
ac=D['c']; b=base&np.isfinite(net_short())
feats=[X[k] for k in X]+[R[k] for k in R]+[TR,np.repeat(np.nanmean(np.where(D['ok'],X['r1'],np.nan),1)[:,None],o.shape[1],1),np.repeat(np.nanmean(np.where(D['ok'],X['gap'],np.nan),1)[:,None],o.shape[1],1)]
F=np.stack(feats,-1); short=net_short(); long=(c-o)/o-cost(o,c); long=np.where(c<=pc*.905,(np.fmin(no,c)-o)/o-cost(o,c),long)
i=b&tr; Y=np.clip(short,-.1,.1)
m1=G(max_iter=200,max_depth=5,learning_rate=.04,min_samples_leaf=800,l2_regularization=10,random_state=0).fit(F[i],Y[i])
m2=G(max_iter=200,max_depth=5,learning_rate=.04,min_samples_leaf=800,l2_regularization=10,random_state=0).fit(F[i],np.clip(long,-.1,.1)[i])
z=lambda A:np.nan_to_num((A-mu)/sd).clip(-4,4); mu,sd=np.nanmean(F[i],0),np.nanstd(F[i],0); m3=Ridge(100).fit(z(F[i]),Y[i])
for nm,mdl,y,f in (('gbm short',m1,short,None),('gbm long',m2,long,None),('ridge short',m3,short,z)):
    p=np.full(b.shape,-np.inf); w=b&va; p[w]=mdl.predict(F[w] if f is None else f(F[w]))
    print(nm)
    for n in (3,5,10):
        for th in (-9,.002,.004): rep(f' val top{n} pred>{th}',y,pick(p,w&(p>th),n))
    rep(' val top5 <=95',y,pick(p,w&(o<=95),5)); print(years(y,pick(p,w,5)))
