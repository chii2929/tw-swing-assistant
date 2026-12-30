from slib import *
from sklearn.ensemble import HistGradientBoostingRegressor as G
Hn=np.load('data/h.npz'); K=Hn['keep']; Q={k:Hn[k].astype(float) for k in 'ohlcv'}; Tk=T[K]
do,dc,pk,nk=o[K],c[K],pc[K],no[K]; e=Q['o'][:,:,1]; b=base[K]&np.isfinite(e)&np.isfinite(Q['h'][:,:,0])&(np.abs(e/pk-1)<.09)&(tick(e)/e<=.002)
mn=np.nanmin(Q['l'],2); mx=np.nanmax(Q['h'],2); good=(np.abs(Q['o'][:,:,0]/do-1)<.003)&(mx<=h[K]*1.003)&(mn>=l[K]*.997)
print('dropped',(b&~good).sum(),'of',b.sum()); b&=good
rk=lambda A:pd.DataFrame(np.where(b,A,np.nan)).rank(axis=1,pct=True).to_numpy()
f1=e/do-1; f0=e/pk-1; pos=(e-Q['l'][:,:,0])/np.maximum(Q['h'][:,:,0]-Q['l'][:,:,0],1e-9); tv=pd.DataFrame(v:=D['X']['rv']*0+1).to_numpy()[K]
vol=Q['v'][:,:,0]; vr=vol/np.vstack([np.full((20,vol.shape[1]),np.nan),pd.DataFrame(vol).rolling(20,min_periods=8).mean().to_numpy()[:-20]]) if 0 else vol/pd.DataFrame(vol).shift(1).rolling(20,min_periods=8).mean().to_numpy()
rep_=lambda A:np.repeat(np.nanmean(np.where(b,A,np.nan),1)[:,None],e.shape[1],1)
F=np.stack([X[k][K] for k in X]+[R[k][K] for k in R]+[f1,f0,pos,vr,rk(f1),rk(f0),rk(vr),rep_(f1),rep_(f0),tick(e)/e],-1)
up,dn=dc>=pk*1.095,dc<=pk*.905; sx=np.where(up,np.fmax(nk,dc),dc); lx=np.where(dn,np.fmin(nk,dc),dc)
Y={'short':(e-sx)/e-cost(e,sx),'long':(lx-e)/e-cost(e,lx)}
A=((Tk>='2024-01-20')&(Tk<'2025-07-01'))[:,None]; folds=pd.to_datetime(['2024-01-20','2024-07-01','2025-01-01','2025-07-01'])
def srep(nm,r,m): s=day_stats(r,m); print(nm,s,'win',round(100*float((r[m]>0).mean()),1) if m.any() else '')
for sd,y in Y.items():
    P=np.full(b.shape,-np.inf); ok=b&np.isfinite(y)
    for i in range(3):
        te=ok&((Tk>=folds[i])&(Tk<folds[i+1]))[:,None]; trn=ok&A&~((Tk>=folds[i])&(Tk<folds[i+1]))[:,None]
        P[te]=np.mean([G(max_iter=150,max_depth=4,learning_rate=.04,min_samples_leaf=600,l2_regularization=10,max_features=.5,random_state=s).fit(F[trn],np.clip(y[trn],-.1,.1)).predict(F[te]) for s in range(3)],0)
    for th in (-9,.002,.004): srep(f'10:00 {sd} top5 cv pred>{th}',y,pick(P,ok&A&(P>th),5))
    for nm,m in {'f1 top5%':rk(f1)>.95,'f1 bottom5%':rk(f1)<.05,'f1 top5% & vr>2':(rk(f1)>.95)&(vr>2),'strong yest & below open':(R['intr'][K]>.8)&(R['loc'][K]>.8)&(f1<-.005),'gap up>1 & below open':(X['gap'][K]>.01)&(f1<-.01),'weak all':(f1<-.02)&(pos<.2)}.items(): srep(f'  {sd} {nm}',y,ok&A&m)
