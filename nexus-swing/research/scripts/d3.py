from slib import *
b=base&tr&(TR<=.002)
print('limit short above the open, exit close; locked limit-up covered next open')
sc=R['r1']+R['loc']+R['intr']
def lim_short(x,ref='o'):
    e=(o if ref=='o' else pc)*(1+x); e=np.maximum(e,o); t=tick(e); e=np.ceil(e/t-1e-6)*t; fill=(h>=e+t)|(e<=o)
    fill&=e<pc*1.09
    x1=np.where(c>=pc*1.095,np.fmax(no,c),c)
    return np.where(fill,(e-x1)/e-(FEE*2+TAX+tick(x1)/e),0),fill
groups={'liq all':b,'strong':b&(R['intr']>.8)&(R['loc']>.8),'strong,notLU,mgap>-.4%':b&(R['intr']>.8)&(R['loc']>.8)&(X['r1']<.09)&(X['mgap']>-.004)}
for nm,m in groups.items():
    for x in (0,.01,.02,.03,.04,.06): r,f=lim_short(x); rep(f'{nm} open+{x}',r,m&f)
    for x in (.01,.02,.03,.05,.07): r,f=lim_short(x,'pc'); rep(f'{nm} prev+{x}',r,m&f)
