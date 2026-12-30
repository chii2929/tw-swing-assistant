from slib import *
va=((T>='2022-01-01')&(T<'2025-07-01'))[:,None]
def ns_cap(cap,s=1):      # cover when price reaches prev close*(1+cap); gap through impossible intraday except jumps -> 1 extra tick paid
    lv=pc*(1+cap); hit=(h>=lv)&(o<lv); x=np.where(hit,lv+tick(lv),np.where(np.isfinite(c),c,o)); return (o-x)/o-cost(o,x,s)
strong=(R['intr']>.8)&(R['loc']>.8)&(X['r1']<.09)&(X['gap']>.003)&(X['gap']<.02)&(X['mgap']>-.004)&(TR<=.0015)
for cap in (.05,.07,.085):
    for nm,w in (('train',tr),('val',va)): rep(f'{nm} strong cap{cap}',ns_cap(cap),base&w&strong)
print('--- panic long: buy open, sell close (locked limit-down sold next open)')
lg=np.where(c<=pc*.905,(np.fmin(no,c)-o)/o-cost(o,c),(c-o)/o-cost(o,c)); rel=X['gap']-np.nanmean(np.where(D['ok'],X['gap'],np.nan),1)[:,None]
for nm,m in {'gap<-7':X['gap']<-.07,'gap -7..-5':(X['gap']<-.05)&(X['gap']>=-.07),'gap<-3 & mgap<-1.5%':(X['gap']<-.03)&(X['mgap']<-.015),'any & mgap<-2%':X['mgap']<-.02,'rel gap<-4%':rel<-.04,'rel gap<-4% & r1>0':(rel<-.04)&(X['r1']>0),'rel<-4% & mgap>-.5%':(rel<-.04)&(X['mgap']>-.005)}.items():
    for q,w in (('train',tr),('val',va)): rep(f'{q} long {nm}',lg,base&w&m)
