// Offline tests: MPPM math + config sanity. Run: node tests/run.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert';
const mppm=(rs,P=365,g=10)=>P/(1-g)*Math.log(rs.reduce((a,r)=>a+Math.pow(1+r,1-g),0)/rs.length);
assert(Math.abs(mppm([0.001,0.001])-0.365)<0.01);
assert(mppm([0.005,-0.005])<0);
assert(Math.abs(mppm([0,0.001])-0.182)<0.01);
assert(mppm([0,0])===0);
const cfg=JSON.parse(readFileSync(new URL('../race.json',import.meta.url),'utf8'));
assert(cfg.target_gross>0&&cfg.target_gross<=0.45);
assert(Math.abs(cfg.legs.reduce((a,l)=>a+l.weight,0)-1)<1e-9);
assert(cfg.sl_bp<0&&cfg.tp_bp>cfg.tp_soft_bp);
for(const s of cfg.splits) assert(Date.parse(s.trade_from)<Date.parse(s.flat_by));
console.log('tests ok');
