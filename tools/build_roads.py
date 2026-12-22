"""Rebuild public/roads.bin: every public road in Australia as a compact drive-time graph.

    pip install pyarrow numpy scipy
    python tools/build_roads.py

Takes a few minutes and several GB of memory, and downloads a few hundred MB from the latest
Overture Maps release (OpenStreetMap data, ODbL licence). Run it when you want newer roads.
"""
import gzip, math, os, re, struct, tempfile, urllib.request
from multiprocessing import Pool
import numpy as np, pyarrow.compute as pc, pyarrow.dataset as ds, pyarrow.fs as fs, pyarrow.parquet as pq
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import connected_components

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'roads.bin')
PARQUET = os.path.join(tempfile.gettempdir(), 'overture-au-roads.parquet')
W, S_, E_, N_ = 112.5, -44.0, 154.0, -10.5  # change this box for another country

CL = ['motorway','trunk','primary','secondary','tertiary','unclassified','residential','living_street']
D = np.array([100,90,70,65,60,60,45,15.])   # km/h per class when no speed limit is mapped
DU = np.array([90,80,75,75,70,60,40,15.])   # the same, unpaved

# You rarely average the speed limit. These were tuned so times match the Valhalla routing engine
# across six Australian towns: raise a factor to make that kind of road faster.
MAIN, RURAL, LOCAL, UNPAVED = 0.8693, 0.7847, 0.6617, 0.9752
JUNCTION = 2.9248   # seconds lost at each intersection
SHAPE_KM = 0.2      # how far a simplified road may stray from the real one

def download():
    host = 'https://overturemaps-us-west-2.s3.amazonaws.com/'
    listing = urllib.request.urlopen(host + '?list-type=2&prefix=release/&delimiter=/').read().decode()
    release = sorted(re.findall(r'<Prefix>release/(\d[^/]*)/', listing))[-1]
    print('Overture release', release, flush=True)
    s3 = fs.S3FileSystem(anonymous=True, region='us-west-2', proxy_options=os.environ.get('HTTPS_PROXY'))
    d = ds.dataset(f'overturemaps-us-west-2/release/{release}/theme=transportation/type=segment/', filesystem=s3, format='parquet')
    b = lambda f: pc.field('bbox', f)
    t = d.to_table(
        columns=['geometry','class','subclass','connectors','speed_limits','access_restrictions','road_surface'],
        filter=(b('xmin')<E_)&(b('xmax')>W)&(b('ymin')<N_)&(b('ymax')>S_)&pc.field('class').isin(CL))
    pq.write_table(t, PARQUET, row_group_size=60000)

def cov(b,m): return b is None or ((b[0] or 0)<=m<=(1 if b[1] is None else b[1]))
def acc(rules,m):
    f=b=True
    for r in rules or []:
        if r['access_type']!='denied' or not cov(r['between'],m): continue
        w=r['when'] or {}
        if w.get('during') or w.get('vehicle') or w.get('using') or w.get('recognized'): continue
        mode=w.get('mode')
        if mode and not set(mode)&{'vehicle','motor_vehicle','car'}: continue
        h=w.get('heading')
        if h!='backward': f=False
        if h!='forward': b=False
    return f,b
def spd(rules,m):
    for r in rules or []:
        if r['max_speed'] and cov(r['between'],m) and not r['when']:
            v=r['max_speed']; return v['value']*(1.609 if v['unit']=='mph' else 1)
    return 0
def wkb(g):
    e='<' if g[0] else '>'; n=struct.unpack_from(e+'I',g,5)[0]
    return np.frombuffer(g,e+'f8',2*n,9).reshape(-1,2)
def work(i):
    t=pq.ParquetFile(PARQUET).read_row_group(i); out=[]
    for r in t.to_pylist():
        if r['class'] not in CL: continue
        p=wkb(r['geometry']); c=math.cos(math.radians(p[0,1]))
        d=np.hypot(np.diff(p[:,0])*c,np.diff(p[:,1]))*111320; cum=np.concatenate([[0],np.cumsum(d)]); L=cum[-1]
        if L<=0: continue
        cn=sorted(r['connectors'] or [],key=lambda x:x['at'])
        unp=any((s['value'] or '') in('unpaved','gravel','dirt') for s in r['road_surface'] or [])
        link=(r['subclass']=='link')
        for a,b in zip(cn,cn[1:]):
            if b['at']<=a['at'] or a['connector_id']==b['connector_id']: continue
            m=(a['at']+b['at'])/2; f,bk=acc(r['access_restrictions'],m)
            if not(f or bk): continue
            s,e=a['at']*L,b['at']*L; k=(cum>s+.5)&(cum<e-.5)
            q=lambda x:(float(np.interp(x,cum,p[:,0])),float(np.interp(x,cum,p[:,1])))
            out.append((a['connector_id'],b['connector_id'],e-s,spd(r['speed_limits'],m),CL.index(r['class']),link,unp,f,bk,[q(s),*map(tuple,p[k].tolist()),q(e)]))
    return out

def parse():
    n=pq.ParquetFile(PARQUET).num_row_groups
    ids={}; A=[];B=[];X=[];S=[];xy=[]
    with Pool(4) as P:
        for o in P.imap(work,range(n)):
            for a,b,l,s,c,k,u,f,bk,sh in o:
                for z,pt in((a,sh[0]),(b,sh[-1])):
                    if z not in ids: ids[z]=len(ids); xy.append(pt)
                A.append(ids[a]);B.append(ids[b]);X.append((l,s,c,k,u,f,bk));S.append(np.array(sh,'f8'))
    return np.array(A),np.array(B),np.array(X,'f4'),S,np.array(xy)

def pack(A,B,X,S,xy):
    # --- travel time for each stretch
    L,lim,c,link,unp,f,b=X.T; c=c.astype(int)
    N=len(xy); INF=float('inf')
    base=np.where(lim>0,np.minimum(lim,110),np.where(unp>0,DU[c],D[c]))
    fac=np.where(c<=1,MAIN,np.where(c<=4,RURAL,LOCAL))*np.where(unp>0,UNPAVED,1)
    deg=np.bincount(np.r_[A,B],minlength=N); w=L/(base*fac/3.6)
    tf=np.where(f>0,w+JUNCTION*(deg[B]>=3),INF); tb=np.where(b>0,w+JUNCTION*(deg[A]>=3),INF)
    u=np.r_[A[f>0],B[b>0]];v=np.r_[B[f>0],A[b>0]]
    # --- drop fragments you could never drive out of
    _,lab=connected_components(csr_matrix((np.ones(len(u),'i1'),(u,v)),(N,N)),connection='strong')
    good=np.bincount(lab)[lab]>=100; ke=good[A]&good[B]&(lab[A]==lab[B])
    # --- merge chains: a node joining exactly two roads isn't a real junction
    E={}; adj=[[] for _ in range(N)]
    Al,Bl,Fl,Rl=A.tolist(),B.tolist(),tf.tolist(),tb.tolist()
    for i in np.flatnonzero(ke).tolist():
        E[i]=(Al[i],Bl[i],Fl[i],Rl[i],S[i]); adj[Al[i]].append(i); adj[Bl[i]].append(i)
    def orient(e,a): # edge as leaving a
        x,y,f,r,s=e; return e if x==a else (y,x,r,f,s[::-1])
    nx=len(A)
    for n in range(N):
        a=adj[n]
        if len(a)!=2 or a[0]==a[1]: continue
        e=orient(E[a[0]],n); g=orient(E[a[1]],n); x,y=e[1],g[1]
        if x==n or y==n or x==y: continue
        if e[3]+g[2]==INF and g[3]+e[2]==INF: continue
        E[nx]=(x,y,e[3]+g[2],g[3]+e[2],np.vstack([e[4][::-1],g[4][1:]]))
        for q,o in((x,a[0]),(y,a[1])): l=adj[q]; l[l.index(o)]=nx
        del E[a[0]],E[a[1]]; adj[n]=[]; nx+=1
    # --- put back just enough bends that long roads keep their shape
    TOL=SHAPE_KM/111.0
    def dp(P):
        keep={0,len(P)-1}; st=[(0,len(P)-1)]
        while st:
            i,j=st.pop()
            if j<=i+1: continue
            d=P[j]-P[i]; h=np.hypot(*d); q=P[i+1:j]-P[i]
            z=np.abs(d[0]*q[:,1]-d[1]*q[:,0])/h if h>0 else np.hypot(q[:,0],q[:,1])
            k=int(z.argmax())
            if z[k]>TOL: k+=i+1; keep.add(k); st+=[(i,k),(k,j)]
        return sorted(keep)
    pts=[tuple(z) for z in xy.tolist()]; out=[]
    for x,y,f_,r_,s in E.values():
        ext=np.ptp(s,axis=0).max()
        if len(s)==2 or ext<TOL: out.append((x,y,f_,r_)); continue
        k=dp(s)
        if len(k)==2: out.append((x,y,f_,r_)); continue
        cum=np.r_[0,np.cumsum(np.hypot(*np.diff(s,axis=0).T))]; pr=x
        for i,j in zip(k,k[1:]):
            if j==len(s)-1: nn=y
            else: nn=len(pts); pts.append(tuple(s[j].tolist()))
            h=(cum[j]-cum[i])/cum[-1]; out.append((pr,nn,f_*h,r_*h)); pr=nn
    # --- sort nodes along a Z-order curve so neighbours get similar numbers, which compress well
    P=np.array(pts); u=np.array([o[0] for o in out]);v=np.array([o[1] for o in out]); F=np.array([o[2] for o in out]);R=np.array([o[3] for o in out])
    k=u!=v; u,v,F,R=u[k],v[k],F[k],R[k]
    q=np.round(P*1e4).astype(np.int64); used=np.unique(np.r_[u,v])
    def sp(x):
        x=x.astype(np.uint64)
        for s,m in((16,0x0000FFFF0000FFFF),(8,0x00FF00FF00FF00FF),(4,0x0F0F0F0F0F0F0F0F),(2,0x3333333333333333),(1,0x5555555555555555)): x=(x|(x<<np.uint64(s)))&np.uint64(m)
        return x
    mo=sp(q[used,0]-1100000)|(sp(q[used,1]+450000)<<np.uint64(1)); used=used[np.argsort(mo,kind='stable')]
    new=np.full(len(P),-1); new[used]=np.arange(len(used)); u,v=new[u],new[v]; q=q[used]
    # orient so u<v
    s=u>v; u,v,F,R=np.where(s,v,u),np.where(s,u,v),np.where(s,R,F),np.where(s,F,R)
    o=np.lexsort((v,u)); u,v,F,R=u[o],v[o],F[o],R[o]
    Tm=np.where(np.isfinite(F),F,R); assert np.isfinite(Tm).all()
    way=np.where(np.isfinite(F)&np.isfinite(R),0,np.where(np.isfinite(F),1,2))
    # --- varints of differences (decoded by unpack() in public/reach.js)
    def var(a):
        a=np.asarray(a,np.uint64); o=[]; lens=np.ones(len(a),int)
        x=a.copy()
        while True:
            x=x>>np.uint64(7); m=x>0
            if not m.any(): break
            lens+=m
        pos=np.r_[0,np.cumsum(lens)]; buf=np.zeros(pos[-1],np.uint8)
        for i in range(lens.max()):
            m=lens>i; buf[pos[:-1][m]+i]=((a[m]>>np.uint64(7*i))&np.uint64(127)).astype(np.uint8)|np.where(lens[m]>i+1,128,0).astype(np.uint8)
        return buf.tobytes()
    zz=lambda d:np.where(d>=0,2*d,-2*d-1)
    raw=np.array([len(q),len(u)],'<u4').tobytes()+var(zz(np.diff(q[:,0],prepend=0)))+var(zz(np.diff(q[:,1],prepend=0)))+var(np.diff(u,prepend=0))+var(v-u)+var(np.maximum(1,np.round(Tm)).astype(int)*3+way)
    z=gzip.compress(raw,9,mtime=0); open(OUT,'wb').write(z)
    print(f'{OUT}: {len(q):,} nodes, {len(u):,} edges, {len(z)/1e6:.1f} MB')

if __name__ == '__main__':
    download()
    pack(*parse())
    os.remove(PARQUET)
