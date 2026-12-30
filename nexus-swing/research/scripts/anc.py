import sys; sys.path.insert(0,__import__('os').environ.get('NEXUS','../..'))
from nexus import feeds as F, universe as U
h=F.history(list(U.ANCHORS)+[U.INDEX,U.BENCHMARK],'10y')
for k,v in h.items(): v.to_pickle(f'data/d/{k}.pkl')
print({k:(len(v),str(v.index[0].date())) for k,v in h.items()})
