from slib import *
z=np.load('data/final.npz')
def cap(sl,fe):
    lv=pc*1.085; hit=(h>=lv)&(o<lv); x=np.where(hit,lv+tick(lv)*(sl>0),np.where(np.isfinite(c),c,o)); return (o-x)/o-fe*(FEE*2+TAX)-sl*(tick(o)+tick(x))/o
for nm in 'AB': 
    m=z[nm]; print(nm,'gross',day_stats(cap(0,0),m)['trade'],'fees only',day_stats(cap(0,1),m)['trade'],'full',day_stats(cap(1,1),m)['trade'])
for a,b_,n in (('2017-03','2022-01','train'),('2022-01','2025-07','val'),('2025-07','2027-01','hold')):
    w=((T>=a+'-01')&(T<b_+'-01'))[:,None]&base; print(n,'all long gross',day_stats(c/o-1,w)['day'],day_stats(c/o-1,w)['t'],'strong long gross',(s:=day_stats(c/o-1,w&(R['intr']>.8)&(R['loc']>.8)))['day'],s['t'])
