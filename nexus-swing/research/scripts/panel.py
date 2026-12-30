import pandas as pd,numpy as np,glob,os,json
fs=[f for f in glob.glob('data/d/*.pkl')]; F={os.path.basename(f)[:-4]:pd.read_pickle(f) for f in fs}
idx=F['0050'].index
codes=sorted(c for c in F if len(c)==4 and c not in('0050','0056'))
P={}
for k in ('raw_open','raw_high','raw_low','raw_close','close','volume'):
    P[k]=np.column_stack([F[c][k].reindex(idx).to_numpy('float32') for c in codes])
b=F['0050'].reindex(idx)
np.savez('data/panel.npz',codes=np.array(codes),dates=idx.values,bo=b.raw_open,bc=b.raw_close,bac=b.close,**P)
print(P['close'].shape, len(codes), idx[0], idx[-1])
