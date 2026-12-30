from slib import *
import itertools
va=((T>='2022-01-01')&(T<'2025-07-01'))[:,None]
n0=net_short(); res=[]
for q,gl,mg,trm,lu in itertools.product((.7,.8,.9),((-.2,.2),(0,.03),(.003,.02)),(-1,-.004,0),(.0015,.002),(.09,)):
    m=base&(R['intr']>q)&(R['loc']>q)&(X['r1']<lu)&(X['gap']>gl[0])&(X['gap']<gl[1])&(X['mgap']>mg)&(TR<=trm)
    a,v=day_stats(n0,m&tr),day_stats(n0,m&va); res.append((a['t'],q,gl,mg,trm,a['n'],a['day'],a['trade'],v['n'],v['day'],v['trade'],v['t']))
res.sort(key=lambda r:-r[0]); print('train_t q gap mgap tick n day trade | val n day trade t')
for r in res[:12]+res[-3:]: print(*[float(x) if isinstance(x,np.floating) else x for x in r])
import numpy as _n; print('grid',len(res),'corr train/val',_n.corrcoef([r[0] for r in res],[r[-1] for r in res])[0,1],'val>0:',sum(r[9]>0 for r in res))
