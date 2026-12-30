import sys,os,pickle; v,part=sys.argv[1],int(sys.argv[2]); sys.path.insert(0,v); sys.path.insert(1,'.')
import yaml,numpy as np,pandas as pd
from nexus import backtest as BT
from slib import D,T
cfg=yaml.safe_load(open(f'{v}/config.yaml')); codes=D['codes']; ok=D['ok']; r=T>='2026-10-05'
use=[j for j in np.where(ok[r].sum(0)>0)[0]][part::2]; I,DD={},{}
for j in use:
    cd=codes[j]
    try: m=pd.read_pickle(f'data/m/{cd}.pkl')
    except FileNotFoundError: continue
    dd=pd.read_pickle(f'data/d/{cd}.pkl').iloc[-130:].astype(float); days=set(T[r&ok[:,j]]); bs=[]
    for day,g in m.groupby(m.index.normalize()):
        if day not in days or g.index[0].strftime('%H:%M')!='09:00': continue
        vv=g.volume.to_numpy(float).copy(); 
        if not vv[0] and day in dd.index: vv[0]=max(0,dd.at[day,'volume']-vv.sum())
        ds=str(day.date()); bs+=[dict(d=ds,t=t.strftime('%H:%M'),o=round(float(a),2),h=round(float(b),2),l=round(float(c),2),c=round(float(e),2),v=x) for t,a,b,c,e,x in zip(g.index,g.open,g.high,g.low,g.close,vv)]
    I[cd],DD[cd]=bs,dd
pickle.dump(BT.day_trade_test(I,DD,cfg)['log'],open(f'data/base_{v}_{part}.pkl','wb'))
