import sys,json; sys.path.insert(0,__import__('os').environ.get('NEXUS','../..'))
from nexus import feeds as F
l=F.listing()
for k in l: l[k]['suf']=F._suffix[k]
json.dump(l,open(sys.argv[1],'w')); print(len(l))
