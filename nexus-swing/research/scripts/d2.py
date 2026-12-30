from slib import *
b=base&tr; n0=net_short()
rep('short everything',n0,b); 
sc={'loc':R['loc'],'r1':R['r1'],'intr':R['intr'],'intr+loc':R['intr']+R['loc'],'r1+loc+intr':R['r1']+R['loc']+R['intr'],'r1+loc+intr+dist':R['r1']+R['loc']+R['intr']+R['dist'],'r1+dist+atr':R['r1']+R['dist']+R['atr'],'intr+loc+gap':R['intr']+R['loc']+R['gap'],'intr+loc-gap':R['intr']+R['loc']-R['gap']}
for flt,fm in {'any':b,'tick<=.2%':b&(TR<=.002),'tick<=.2% & <=95':b&(TR<=.002)&(o<=95),'tick<=.2%&notlimitup':b&(TR<=.002)&(X['r1']<.09)}.items():
    print('--',flt)
    for k,s in sc.items(): rep(k+' top5',n0,pick(s,fm,5))
print('-- stops, r1+loc+intr top5 tick<=.2%'); m=pick(sc['r1+loc+intr'],b&(TR<=.002),5)
for st in (None,.02,.03,.04,.06): rep(f'stop {st}',net_short(st),m)
print('-- by gap'); 
strong=b&(TR<=.002)&(R['intr']>.8)&(R['loc']>.8)
for a,z in [(-.1,-.02),(-.02,-.01),(-.01,0),(0,.005),(.005,.01),(.01,.02),(.02,.03),(.03,.05),(.05,.095)]: rep(f'strong gap {a}..{z}',n0,strong&(X['gap']>=a)&(X['gap']<z))
print('-- by market gap')
for a,z in [(-.1,-.01),(-.01,-.004),(-.004,0),(0,.003),(.003,.006),(.006,.01),(.01,.1)]: rep(f'strong mgap {a}..{z}',n0,strong&(X['mgap']>=a)&(X['mgap']<z))
print(years(n0,strong))
