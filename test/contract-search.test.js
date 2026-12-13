import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {analyze,contract,marketName} from '../lib/tradeup.js';
import {createStandaloneApi} from '../lib/standalone-api.js';

const origin='http://127.0.0.1:3000/';
const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
const budget={id:'a',name:'P250 | Budget',collection:'a',collectionName:'Budget Collection',rarity:2,min:0,max:.8,stattrak:true};
const premium={id:'b',name:'P250 | Premium',collection:'b',collectionName:'Premium Collection',rarity:2,min:.04,max:.70,stattrak:true};
const outputA={...budget,id:'aa',name:'Glock-18 | Budget Output',rarity:3};
const outputB={...premium,id:'bb',name:'Glock-18 | Premium Output',rarity:3,min:.05,max:.80};
const catalog=[budget,premium,outputA,outputB];
const price=amount=>({price:amount,currency:'USD',source:'steam-lowest-listing',timestamp:'2026-12-13T12:00:00.000Z'});
const tiers=[.02,.10,.25,.40,.65];
const prices=Object.fromEntries([
 [budget,[1,2,4,3,5]], [premium,[40,37,41,52,35]],
 [outputA,[20,10,2,22,5]], [outputB,[6,45,12,1,90]],
].flatMap(([skin,amounts])=>tiers.map((float,index)=>[marketName(skin,float),price(amounts[index])])));
const item=(skin,index,adjusted)=>({assetId:String(index+1),skinId:skin.id,float:skin.min+adjusted*(skin.max-skin.min),stattrak:false});
const limit=2_000;
const large=Array.from({length:26},(_,index)=>index%2?item(premium,index,.28):item(budget,index,.02));

function assertAccounting(result){
 const verified=BigInt(result.checked)+BigInt(result.pruned);
 const total=BigInt(result.totalCombinations);
 assert.ok(result.checked<=result.limit);
 assert.ok(verified<=total);
 assert.equal(result.truncated,verified<total);
}

function exhaustiveRois(items,floatRule){
 const rois=[],picked=[];
 function visit(start){
  if(picked.length===10){
   rois.push(contract(picked,catalog,prices,{fee:0,floatRule}).grossRoi);
   return;
  }
  for(let i=start;i<=items.length-(10-picked.length);i++){
   picked.push(items[i]);
   visit(i+1);
   picked.pop();
  }
 }
 visit(0);
 return rois.sort((a,b)=>b-a);
}

test('small mixed collections match an exhaustive scoring oracle for both float rules',()=>{
 const adjusted=[.018,.041,.067,.11,.14,.19,.22,.31,.40,.52,.62,.78,.88];
 const small=adjusted.map((v,i)=>item(i%3===0?premium:budget,i,v));
 for(const floatRule of ['normalized','legacy']){
  const result=analyze(small,catalog,prices,{floatRule,fee:0});
  assert.deepEqual(result.best.map(row=>row.grossRoi),exhaustiveRois(small,floatRule).slice(0,10));
  assert.equal(result.checked,286);
  assert.equal(result.pruned,'0');
  assert.equal(result.totalCombinations,'286');
  assert.equal(result.limit,3_000_000);
  assert.equal(result.incomplete,0);
  assertAccounting(result);
 }
});

test('bounds prove an exact large result against every possible input mix with fewer scored leaves',()=>{
 const cheap=large.filter(row=>row.skinId===budget.id);
 const expensive=large.filter(row=>row.skinId===premium.id);
 // Identical floats and prices within each pool mean the eleven mixes cover all scores.
 const exact=Math.max(...Array.from({length:11},(_,count)=>
  contract([...cheap.slice(0,count),...expensive.slice(0,10-count)],catalog,prices,{fee:0}).grossRoi));
 const early=analyze(large,catalog,prices,{limit:1,fee:0});
 assert.equal(early.truncated,true);
 assert.ok(Math.abs(early.best[0].grossRoi-exact)<1e-12);
 const result=analyze(large,catalog,prices,{limit,fee:0});
 assert.equal(result.totalCombinations,'5311735');
 assert.equal(result.incomplete,0);
 assert.ok(BigInt(result.pruned)>0n);
 assert.equal(result.truncated,false);
 assert.equal(result.best.length,10);
 assert.ok(result.best.every(row=>Math.abs(row.grossRoi-exact)<1e-12));
 assertAccounting(result);
});

test('progressive budgets keep or improve top results without assuming unavailable quotes',()=>{
 const working={...prices};
 const unpriced=marketName(outputB,.25);
 delete working[unpriced];
 let previousBest=-Infinity;
 for(const checks of [1,8,40,200,500]){
  const result=analyze(large,catalog,working,{limit:checks,fee:0});
  assert.equal(result.limit,checks);
  assert.equal(result.pruned,'0');
  assert.equal(result.truncated,true);
  assert.ok(result.requiredPriceNames.includes(unpriced));
  const best=result.best[0]?.grossRoi??-Infinity;
  assert.ok(best>=previousBest);
  previousBest=best;
  assertAccounting(result);
 }
});

test('standalone analysis uses the default search budget and the UI distinguishes four search states',async()=>{
 const inventory=large.filter(row=>row.skinId===budget.id).slice(0,10);
 const api=createStandaloneApi(catalog);
 const analyzed=await api('/api/analyze',{method:'POST',body:JSON.stringify({
  inventory,prices,floatRule:'normalized',limit:1,
 })});
 assert.equal(analyzed.limit,3_000_000);
 assert.equal(analyzed.checked,1);
 assert.equal(analyzed.pruned,'0');

 let result=analyzed;
 const storage=new Map([['counters-workspace',JSON.stringify({inventory,prices})]]);
 const elements=new Map();
 function element(selector){
  if(!elements.has(selector))elements.set(selector,{
   value:selector==='#float-rule'?'normalized':'',checked:false,open:false,innerHTML:'',classList:{toggle(){}},
  });
  return elements.get(selector);
 }
 await runInNewContext(`(async()=>{\n${app}\n})()`,{
  document:{querySelector:element,querySelectorAll:()=>[]},
  location:new URL(origin),URL,URLSearchParams,AbortController,
  localStorage:{
   getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key),
  },
  async fetch(path,options){
   if(path==='/api/analyze')return Response.json(result);
   return Response.json(await api(path,options));
  },
 });
 const label=element('#search-label');
 assert.equal(label.textContent,'Exact rankings · exhaustive search');
 result={...analyzed,truncated:true,totalCombinations:'5311735'};
 await element('#analyze').onclick();
 assert.equal(label.textContent,'Sampled rankings');
 result={...analyzed,pruned:'5311734',totalCombinations:'5311735'};
 await element('#analyze').onclick();
 assert.equal(label.textContent,'Exact rankings · bounded search');
 result={...result,best:[],missing:[marketName(outputA,.02)],incomplete:1};
 element('#price-source').value='csroi';
 await element('#price-source').onchange();
 assert.equal(label.textContent,'Awaiting prices');
 assert.doesNotMatch(element('#results').innerHTML,/View contract/);
});
