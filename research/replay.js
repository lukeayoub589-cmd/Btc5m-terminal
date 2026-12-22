// Walk-forward replay on 1m candles: evaluates every 15s-equivalent (here each minute at 0/60/120/180/240s),
// runs the signal manager, and scores signals against the real window outcome.
const vm=require('vm');const fs=require('fs');
const ctx={console,Date,Math,setInterval,clearInterval,setTimeout,clearTimeout,JSON,Map};ctx.globalThis=ctx;vm.createContext(ctx);
for(const f of ['indicators','engine','data'])vm.runInContext(fs.readFileSync(require('path').join(__dirname,'..','js',f+'.js'),'utf8'),ctx);
const {ENGINE,DATA}=ctx;
let all;
if(process.argv[2]){all=JSON.parse(fs.readFileSync(process.argv[2]));}
else{const sim=DATA.createSim(Date.now());sim.stop();all=sim.snapshot(Date.now());all=null;}
function agg(src,ms,n){const out=new Map();for(const x of src){const t=Math.floor(x.t/ms)*ms;const a=out.get(t);if(!a)out.set(t,{t,o:x.o,h:x.h,l:x.l,c:x.c,v:x.v,bv:x.bv,closed:t+ms<=n});else{a.h=Math.max(a.h,x.h);a.l=Math.min(a.l,x.l);a.c=x.c;a.v+=x.v;a.bv+=x.bv;}}return [...out.values()];}
module.exports={agg};
const mode=process.argv[3]||'standard';
const m1all=all;
const res={};let issued=[];
const mgr=ENGINE.createManager({cap:1e7});const _push=[];
let gateFail={};let evals=0,act=0;
const startIdx=6000;
for(let i=startIdx;i<Math.min(m1all.length-6,startIdx+(+process.env.N||1e9));i++){
  const n=m1all[i].t; // evaluate at minute boundary (closed candles before n)
  const pc=m1all[i-1].c;const hist=[...m1all.slice(Math.max(0,i-7200),i),{t:n,o:pc,h:pc,l:pc,c:pc,v:0.01,bv:0.005,closed:false}];
  const d={m1:hist.slice(-200),m5:agg(hist,3e5,n).slice(-300),m15:agg(hist,9e5,n).slice(-200),h1:agg(hist,36e5,n).slice(-120),price:hist[hist.length-1].c,priceTime:n,book:null};
  // window open: we need the 5m candle starting at window start; at elapsed 0 it doesn't exist yet -> use last close
  if(i%5===0){const m5f=agg(m1all.slice(Math.max(0,i-30),i+1),3e5,m1all[i].t);mgr.resolve(m5f,n+1);}
  const r=ENGINE.evaluate(d,mode,n);
  if(r.window.open==null) continue;
  evals++; if(r.actionable)act++;
  r.blocked.forEach(g=>gateFail[g.id]=(gateFail[g.id]||0)+1);
  // simulate intrabar invalidation on following minute candles
  const ev=mgr.step(r,n);
  if(ev.includes('issued')){const a=mgr.state.active;const T=Math.max(r.window.remaining,1);const z=Math.log(r.price/r.window.open)/(r.sigSec*Math.sqrt(T));let pd=ctx.IND.normCdf(z);a._pd=a.dir>0?pd:1-pd;a._el=r.window.elapsed;}
  const a=mgr.state.active; if(a&&a.status==='live'){const nx=m1all[i]; if(a.dir>0?nx.l<=a.inv:nx.h>=a.inv){a.status='invalidated';a.endT=n+60000;}}
  // resolve with full m5
}
const s=mgr.stats();
{const H=mgr.state.history.filter(h=>h.result==='win'||h.result==='loss');const mp=H.reduce((x,h)=>x+h._pd,0)/H.length;
console.log('mean distance-only implied prob for chosen side',mp.toFixed(3),' -> edge vs that',(s.rate-mp).toFixed(3));
const early=H.filter(h=>h._el<=60);console.log('signals in first 60s',early.length,'win',(early.filter(h=>h.result==='win').length/Math.max(1,early.length)).toFixed(3),'implied',(early.reduce((x,h)=>x+h._pd,0)/Math.max(1,early.length)).toFixed(3));}
console.log('mode',mode,'evals',evals,'actionable',act,'signals',mgr.state.history.length,'resolved',s.n,'win',s.rate&&s.rate.toFixed(3));
console.log('by grade',JSON.stringify(s.by));
console.log('gate fails',JSON.stringify(gateFail));
const inv=mgr.state.history.filter(h=>h.status==='invalidated');console.log('invalidated',inv.length,'inv winrate',inv.filter(h=>h.result==='win').length/Math.max(1,inv.length));
const days=(m1all[m1all.length-1].t-m1all[startIdx].t)/864e5;console.log('days',days.toFixed(1),'signals/day',(mgr.state.history.length/days).toFixed(1));
