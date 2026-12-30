from slib import *
H=np.load('data/h.npz'); K=H['keep']; Ho,Hh,Hl,Hc,Hv=(H[k].astype(float) for k in 'ohlcv')
Tk=T[K]; tr2=((Tk>='2024-01-02')&(Tk<'2025-07-01'))[:,None]; b=base[K]&tr2&np.isfinite(Ho[:,:,0])
dc,do=c[K],o[K]
print('open mismatch daily vs 60m',np.nanmean(np.abs(Ho[:,:,0]/do-1)[b]>.002), 'close',np.nanmean(np.abs(Hc[:,:,4]/dc-1)[b]>.002))
P=[do]+[np.where(np.isfinite(Ho[:,:,i]),Ho[:,:,i],np.nan) for i in range(1,5)]+[dc]
st=(R['intr'][K]>.8)&(R['loc'][K]>.8)
lab=['09-10','10-11','11-12','12-13','13-close']
for nm,m in {'all':b,'strong':b&st,'weak':b&(R['intr'][K]<.2)&(R['loc'][K]<.2)}.items():
    print(nm,' '.join(f"{lab[i]}:{(s:=day_stats(P[i+1]/P[i]-1,b&m&np.isfinite(P[i+1]/P[i])))['day']}({s['t']})" for i in range(5)), 'total',day_stats(dc/do-1,b&m))
# first-hour return -> rest of day
f1=Ho[:,:,1]/do-1; f0=Ho[:,:,1]/pc[K]-1; rest=dc/Ho[:,:,1]-1; g=b&np.isfinite(rest)&(np.abs(f0)<.092)
mk=Hv[:,:,0]
for nm,v in {'ret since open':f1,'ret since prev close':f0,'pos in range':(Ho[:,:,1]-Hl[:,:,0])/(Hh[:,:,0]-Hl[:,:,0])}.items():
    r=pd.DataFrame(np.where(g,v,np.nan)).rank(axis=1,pct=True).to_numpy()
    print(nm,' '.join(f"{(s:=day_stats(rest,g&(r>q/10)&(r<=(q+1)/10)))['day']}({s['t']})" for q in range(10)))
