from dlib import *
D=load(); X=D['X']; o,c=D['o'],D['c']; tr=(D['T']>='2017-03-01')&(D['T']<'2022-01-01')
g=c/o-1; C=cost(o,c); base=D['ok']&~D['lim']['up']&~D['lim']['dn']&tr[:,None]
print('ALL gross',day_stats(g,base),'cost',round(100*C[base].mean(),3), 'cost<=95',round(100*C[base&(o<=95)].mean(),3))
mk=np.where(base,g,np.nan); ex=g-np.nanmean(mk,1,keepdims=True)
for f in X:
    v=np.where(base,X[f],np.nan); q=np.nanquantile(v[base],np.linspace(0,1,11)); q=np.unique(q)
    row=[]
    for a,b in zip(q[:-1],q[1:]):
        s=day_stats(g,base&(v>=a)&(v<=b)); row.append(f"{s.get('day','-')}({s.get('t','-')})")
    print(f'{f:5s}',' '.join(row))
print('tails gap')
for a,b in [(-.11,-.07),(-.07,-.05),(-.05,-.03),(-.03,-.02),(-.02,-.01),(.01,.02),(.02,.03),(.03,.05),(.05,.07),(.07,.095)]:
    print(a,b,day_stats(g,base&(X['gap']>=a)&(X['gap']<b)))
