import sys, os, json, time
sys.path.insert(0,__import__('os').environ.get('NEXUS','../..'))
import numpy as np, pandas as pd
from nexus import feeds as F
kind, out = sys.argv[1], sys.argv[2]
rng, iv = {'d':('10y','1d'),'h':('730d','60m'),'m':('60d','5m')}[kind]
L=f'{out}/listing.json'
lst=json.load(open(L)); F._suffix.update({k:v['suf'] for k,v in lst.items()})
os.makedirs(f'{out}/{kind}',exist_ok=True)
codes=[c for c in list(lst)+['0050','00631L','00632R','006208','0056','^TWII'] if not os.path.exists(f'{out}/{kind}/{c}.pkl')]
def one(c):
    r=F.yahoo_chart(c,rng,iv)
    if not r: return 0
    if kind=='d': df=F.daily_frame(r).astype('float32')
    else:
        q=r['indicators']['quote'][0]
        df=pd.DataFrame({k:q[k] for k in ('open','high','low','close','volume')},dtype='float32')
        df.index=pd.to_datetime(np.array(r['timestamp'])+28800,unit='s'); df=df.dropna(subset=['open','close'])
    df.to_pickle(f'{out}/{kind}/{c}.pkl'); return 1
t=time.time(); res=F._pool(codes,one,workers=5)
print(kind,'asked',len(codes),'ok',sum(1 for _,x in res if x),round(time.time()-t),'s')
