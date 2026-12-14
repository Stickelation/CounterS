// Run with the local server on port 3000. Public inventory and quotes stay in memory.
import {readFile} from 'node:fs/promises';
import {analyze, marketName, validateInventory} from '../lib/tradeup.js';

const [id,source='steam',mode]=process.argv.slice(2);
if(!/^\d{17}$/.test(id)||!['steam','csroi'].includes(source)||(mode!==undefined&&mode!=='--deep')){
 throw Error('Usage: node scripts/benchmark-search.js <public SteamID64> [steam|csroi] [--deep]');
}
const catalog=JSON.parse(await readFile(new URL('../data/catalog.json',import.meta.url)));
const byId=new Map(catalog.map(s=>[s.id,s]));
const origin='http://127.0.0.1:3000';
async function request(path,data){
 const response=await fetch(origin+path,{redirect:'error',...(data?{
  method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(data)
 }:{})});
 if(!response.ok)throw Error('Local API returned HTTP '+response.status);
 return response.json();
}
const inventory=validateInventory((await request('/api/inventory?steamId='+id)).items,catalog);
const groups=new Map(),names=new Set();
const tiers=[0,.07,.15,.38,.45];
for(const item of inventory){
 const skin=byId.get(item.skinId);
 if(item.souvenir||skin.rarity>=5)continue;
 const pool=catalog.filter(s=>s.collection===skin.collection&&s.rarity===skin.rarity+1&&(!item.stattrak||s.stattrak));
 if(!pool.length)continue;
 const key=skin.rarity+'-'+item.stattrak;
 if(!groups.has(key))groups.set(key,[]);
 const input=marketName(skin,item.float,item.stattrak);
 names.add(input);
 const outputs=pool.map(s=>{
  const listings=tiers.map(t=>marketName(s,t,item.stattrak));
  listings.forEach(name=>names.add(name));
  return {min:s.min,range:s.max-s.min,listings};
 });
 groups.get(key).push({item,input,outputs,adjusted:(item.float-skin.min)/(skin.max-skin.min)});
}
const payload={names:[...names]};
const prices=source==='steam'?await request('/api/prices/cached',payload):(await request('/api/prices/csroi',payload)).quotes;
console.log({source,skins:inventory.length,quotes:Object.keys(prices).length});
for(const disableStatTrak of [false,true]){
 for(const limit of mode==='--deep'?[undefined,30_000_000,60_000_000]:[undefined]){
  const start=performance.now();
  const r=analyze(inventory,catalog,prices,{disableStatTrak,limit});
  const ms=Math.round(performance.now()-start);
  const roiPercent=r.missing.length?null:r.best.map(c=>Number((100*c.grossRoi).toFixed(4)));
  console.log({disableStatTrak,limit:r.limit,ms,checked:r.checked,pruned:r.pruned,
   combinations:r.totalCombinations,missing:r.missing.length,truncated:r.truncated,roiPercent});
  if(!r.truncated||r.missing.length)break;
 }
}

// Independent exhaustive oracle. Each input contributes 1/10 of its collection's output value.
// Compare ROI slots so equally profitable physical contracts are interchangeable.
function exhaustive(rows){
 const best=[],picked=[];
 let checked=0,missing=0;
 function walk(start,sum,cost){
  if(picked.length===10){
   checked++;
   const avg=sum/10;
   let expected=0;
   for(const row of picked){
    for(const out of row.outputs){
     const f=out.min+avg*out.range;
     const price=out.values[f<.07?0:f<.15?1:f<.38?2:f<.45?3:4];
     if(!price){missing++;return;}
     expected+=price/(10*row.outputs.length);
    }
   }
   const roi=(expected-cost)/cost;
   if(best.length<10||roi>best[9]){
    best.push(roi);
    best.sort((a,b)=>b-a);
    if(best.length>10)best.pop();
   }
   return;
  }
  for(let i=start;i<=rows.length-(10-picked.length);i++){
   const row=rows[i];
   picked.push(row);
   walk(i+1,sum+row.adjusted,cost+prices[row.input].price);
   picked.pop();
  }
 }
 walk(0,0,0);
 return {best,checked,missing};
}
let slots=0,hits=0,perfect=0;
for(const [group,rows] of groups){
 const priced=rows.filter(row=>prices[row.input]);
 if(priced.length<26)continue;
 for(const row of priced)for(const out of row.outputs)out.values=out.listings.map(n=>prices[n]?.price);
 const offsets=new Set([0,Math.floor((priced.length-26)/2),priced.length-26]);
 for(const offset of offsets){
  const subset=priced.slice(offset,offset+26);
  const reference=exhaustive(subset);
  if(reference.missing){
   console.log({group,offset,skippedForMissingQuotes:reference.missing});
   continue;
  }
  const result=analyze(subset.map(row=>row.item),catalog,prices);
  const remaining=reference.best.slice();
  for(const c of result.best){
   const index=remaining.findIndex(x=>Math.abs(x-c.grossRoi)<1e-9);
   if(index!==-1)remaining.splice(index,1);
  }
  const matched=10-remaining.length;
  console.log({group,offset,matched,checked:result.checked,exhaustive:reference.checked,truncated:result.truncated});
  slots+=10;hits+=matched;if(matched===10)perfect++;
  if(!result.truncated&&matched!==10)throw Error('Exact result differs from exhaustive reference.');
 }
}
console.log({hits,slots,perfect,subsets:slots/10});
if(!slots)process.exitCode=1;
