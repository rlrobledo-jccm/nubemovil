import json,numpy as np,sys
g=json.load(open(sys.argv[1]+'/gt.json')); c=json.load(open('out_cams.json'))
idx=[i for i,x in enumerate(c) if x]; e=np.array([c[i]['C'] for i in idx]); t=np.array([g['cams'][i]['C'] for i in idx])
me,mt=e.mean(0),t.mean(0); E=e-me; T=t-mt; U,S,Vt=np.linalg.svd(T.T@E); D=np.eye(3); D[2,2]=np.sign(np.linalg.det(U@Vt)); R=U@D@Vt; s=(S*np.diag(D)).sum()/(E**2).sum()
res=np.linalg.norm((s*E@R.T)-T,axis=1); print('error posición cámaras tras similitud: medio %.3f m, max %.3f m (radio vuelta %.2f m)'%(res.mean(),res.max(),np.linalg.norm(T,axis=1).mean()))
print(' '.join('%d:%.2f'%(i+1,r) for i,r in zip(idx,res)))
