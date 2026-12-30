import sys; from slib import *
from sklearn.ensemble import HistGradientBoostingRegressor as G
va=((T>='2022-01-01')&(T<'2025-07-01'))[:,None]
names=list(X)+['R_'+k for k in R]+['TR','r1avg','gapavg']
F=np.stack([X[k] for k in X]+[R[k] for k in R]+[TR,np.repeat(np.nanmean(np.where(D['ok'],X['r1'],np.nan),1)[:,None],o.shape[1],1),np.repeat(np.nanmean(np.where(D['ok'],X['gap'],np.nan),1)[:,None],o.shape[1],1)],-1)
y=net_short(); y2=net_short(s=2); ynp=net_short(pen=False); b=base&np.isfinite(y); i=b&tr; w=b&va; P=[]
for sd in range(3):
    m=G(max_iter=200,max_depth=5,learning_rate=.04,min_samples_leaf=800,l2_regularization=10,random_state=sd,max_features=.5).fit(F[i],np.clip(y[i],-.1,.1)); p=np.full(b.shape,-np.inf); p[w]=m.predict(F[w]); P.append(p)
    rep(f'seed{sd} top3>.4%',y,pick(p,w&(p>.004),3)); rep(f'seed{sd} top5>.4%',y,pick(p,w&(p>.004),5))
p=np.mean(P,0); p[~w]=-np.inf; np.save('data/pval.npy',p)
for th in (.002,.004,.006): rep(f'avg top5>{th}',y,pick(p,w&(p>th),5))
m=pick(p,w&(p>.004),5); rep('avg slip x2',y2,m); rep('avg no lock penalty',ynp,m); print(years(y,m))
rep('avg <=95',y,pick(p,w&(p>.004)&(o<=95),5))
for s in (.03,.05): rep(f'stop {s}',net_short(s),m)
print('picks median vs universe'); 
for k,n in enumerate(names): print(f'{n}: {np.nanmedian(F[...,k][m]):.3f} / {np.nanmedian(F[...,k][w]):.3f}',end=' | ')
d=np.where(m,y,0).sum(1)/np.maximum(m.sum(1),1); k=m.any(1)&va[:,0]; dd=np.sort(d[k])[::-1]; print('\nday mean',dd.mean(),'without best 10 days',dd[10:].mean(),'median',np.median(dd))
from sklearn.inspection import permutation_importance as PI
rr=np.random.default_rng(0).choice(np.where(w.ravel())[0],30000,False); Fi=F.reshape(-1,F.shape[-1])[rr]; b0=m_=None
mod=G(max_iter=200,max_depth=5,learning_rate=.04,min_samples_leaf=800,l2_regularization=10,random_state=0).fit(F[i],np.clip(y[i],-.1,.1)); p0=mod.predict(Fi)
im=[]
for k in range(F.shape[-1]):
    Z=Fi.copy(); Z[:,k]=np.random.default_rng(1).permutation(Z[:,k]); im.append((float(np.std(mod.predict(Z)-p0)*100),names[k]))
print(sorted(im,reverse=True)[:10])
