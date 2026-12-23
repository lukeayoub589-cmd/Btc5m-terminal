# per window, per grid time: UP mid, and price of the next real taker buy on each side >=12 s later. cached per day in grid/ASSET/
from lib import *; import sys,os
from multiprocessing import Pool
G=np.array([-280,-240,-180,-150,-120,-90,-75,-60,-45,-30,-20,-10,0,10,20,30,45,60,75,90,105,120,150,180,210,225,240,255,270,280])
LAG=12
def one(a):
    A,f=a; d=int(os.path.basename(f)[:-4]); g=f'grid/{A}/{d}.npy'
    if os.path.exists(g): return
    out=[]
    for M,t,o,s,p,z in days(A,d,d+1):
        up=np.where(o==0,p,1-p); ask=(o==0)==(s==0); ok=p*z>=.5
        ia=np.where(ask&ok)[0]; ib=np.where(~ask&ok)[0]; ta,tb=t[ia],t[ib]; 
        bu=np.where((o==0)&(s==0)&(p*z>=1))[0]; bd=np.where((o==1)&(s==0)&(p*z>=1))[0]
        for g_ in G:
            j=np.searchsorted(ta,g_)-1; k=np.searchsorted(tb,g_)-1
            a_=up[ia[j]] if j>=0 else np.nan; b_=up[ib[k]] if k>=0 else np.nan
            r=[M[0],g_,M[1],a_,b_,g_-ta[j] if j>=0 else np.nan,g_-tb[k] if k>=0 else np.nan]
            for b in (bu,bd):
                q=np.searchsorted(t[b],g_+LAG)
                if q<len(b): sec=t[b][q]; same=b[t[b]==sec]; r+=[p[b[q]],p[same].max(),sec-g_]
                else: r+=[np.nan]*3
            out.append(r)
    np.save(g,np.array(out,'f8'))
if __name__=='__main__':
    A=sys.argv[1]; a,b=ts(sys.argv[2]),ts(sys.argv[3]); os.makedirs(f'grid/{A}',exist_ok=True)
    L=[(A,f) for f in glob.glob(f'pm/{A}/*.npz') if 'tmp' not in f and a<=int(os.path.basename(f)[:-4])<b]
    with Pool(3) as P: P.map(one,L,chunksize=1)
    print('days',len(L))
