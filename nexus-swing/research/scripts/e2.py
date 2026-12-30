import pandas as pd,numpy as np
from dlib import FEE
# index ETFs, 60m, train 2024-01..2025-06
def tk(p): return np.where(p<50,.01,.05)
for cd in ('0050','00631L','00632R'):
    d=pd.read_pickle(f'data/h/{cd}.pkl'); d=d[(d.index>='2024-01-02')&(d.index<'2025-07-01')]; g=d.groupby([d.index.normalize(),d.index.hour]); O=g.open.first().unstack().astype(float); C=g.close.last().unstack().astype(float)
    dd=pd.read_pickle(f'data/d/{cd}.pkl'); pcl=(dd.close.shift(1)*dd.raw_close/dd.close).reindex(O.index).astype(float); cl=C.get(13)
    for nm,sig in {'gap':O[9]/pcl-1,'first hour':O[10]/O[9]-1,'to 10:00 vs prev':O[10]/pcl-1,'to 12:00 vs open':O[12]/O[9]-1}.items():
        en=O[9] if nm=='gap' else O[12] if '12' in nm else O[10]; r=cl/en-1; k=2*FEE+.001+2*tk(en)/en
        for th in (0,.005,.01):
            for sd in (1,-1):
                x=(np.sign(sig)*sd*r-k)[(sig.abs()>th)&r.notna()]
                if len(x)>15: print(f"{cd:7s}{nm:18s} |sig|>{th:<5} {'trend' if sd>0 else 'fade '} n={len(x):4d} net={100*x.mean():6.3f} t={x.mean()/x.std()*len(x)**.5:5.2f}")
