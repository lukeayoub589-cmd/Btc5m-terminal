// window-open evaluations with full engine output: grade/conf buckets and per-gate effect
const vm=require('vm'),fs=require('fs');const ctx={console,Date,Math,JSON,Map,setInterval,clearInterval,setTimeout,clearTimeout};ctx.globalThis=ctx;vm.createContext(ctx);
for(const f of ['indicators','engine'])vm.runInContext(fs.readFileSync(require('path').join(__dirname,'..','js',f+'.js'),'utf8'),ctx);
const all=JSON.parse(fs.readFileSync(process.argv[4]||'real.json'));const mode=process.argv[2]||'standard';const off=+(process.argv[3]||0);
function agg(src,ms,n){const out=new Map();for(const x of src){const t=Math.floor(x.t/ms)*ms;const a=out.get(t);if(!a)out.set(t,{t,o:x.o,h:x.h,l:x.l,c:x.c,v:x.v,bv:x.bv,closed:t+ms<=n});else{a.h=Math.max(a.h,x.h);a.l=Math.min(a.l,x.l);a.c=x.c;a.v+=x.v;a.bv+=x.bv;}}return [...out.values()];}
const rows=[];
for(let i=6000;i<all.length-5;i++){const n=all[i].t;if(n%300000!==off*60000)continue;const ws=n-off*60000;const wi=i-off;
 const pc=all[i-1].c;const hist=[...all.slice(Math.max(0,i-7200),i),{t:n,o:pc,h:pc,l:pc,c:pc,v:.01,bv:.005,closed:false}];
 const d={m1:hist.slice(-200),m5:agg(hist,3e5,n).slice(-300),m15:agg(hist,9e5,n).slice(-200),h1:agg(hist,36e5,n).slice(-120),price:pc,priceTime:n};
 const r=ctx.ENGINE.evaluate(d,mode,n);if(!r.window.open)continue;const up=all[wi+4].c>=all[wi].o?1:-1;
 const pd=ctx.IND.normCdf(Math.log(r.price/r.window.open)/(r.sigSec*Math.sqrt(r.window.remaining)));
 rows.push({dir:r.dir,conf:r.conf,grade:r.grade,blocked:r.blocked.map(g=>g.id),act:r.actionable,up,pd:r.dir>0?pd:1-pd,half:i<(all.length+6000)/2?0:1});}
const hr=R=>R.length?`${(R.filter(r=>r.dir===r.up).length/R.length).toFixed(3)} n=${R.length}`:'-';
console.log(mode,'minute',off,'all',hr(rows.filter(r=>r.dir)));
for(const g of ['A+','A','B','C','D','F'])console.log(' grade',g,'h0',hr(rows.filter(r=>r.grade===g&&r.half==0)),' h1',hr(rows.filter(r=>r.grade===g&&r.half==1)));
const hg=rows.filter(r=>['A+','A','B'].includes(r.grade));
console.log(' B+ no gates fail',hr(hg.filter(r=>!r.blocked.length)),' implied',(hg.filter(r=>!r.blocked.length).reduce((a,r)=>a+r.pd,0)/Math.max(1,hg.filter(r=>!r.blocked.length).length)).toFixed(3));
for(const id of ['vol_floor','shock','htf_conflict','basis','blocker','chop','exhaustion'])console.log('  B+ blocked by',id.padEnd(12),hr(hg.filter(r=>r.blocked.includes(id))),' | B+ passing it',hr(hg.filter(r=>!r.blocked.includes(id))));
