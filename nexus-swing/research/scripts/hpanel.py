import numpy as np,pandas as pd,os
z=np.load('data/panel.npz',allow_pickle=True); codes=z['codes']; T=pd.to_datetime(z['dates']); keep=T>='2023-12-01'; Tk=T[keep]
A={k:np.full((len(Tk),len(codes),5),np.nan,'float32') for k in 'ohlcv'}
pos=pd.Series(range(len(Tk)),Tk)
for j,cd in enumerate(codes):
    f=f'data/h/{cd}.pkl'
    if not os.path.exists(f): continue
    d=pd.read_pickle(f); s=d.index.hour-9; ok=(s>=0)&(s<5)&(d.index.minute==0); d=d[ok]; s=s[ok]; i=pos.reindex(d.index.normalize()).to_numpy()
    g=~np.isnan(i); i=i[g].astype(int)
    for k,n in zip('ohlcv',('open','high','low','close','volume')): A[k][i,j,s[g]]=d[n].to_numpy()[g]
np.savez('data/h.npz',keep=np.where(keep)[0],**A)
print(A['o'].shape,[round(float(np.isfinite(A['o'][20:,:,b]).mean()),2) for b in range(5)])
