import {test} from 'node:test';
import assert from 'node:assert/strict';
import {contract,analyze,validateInventory,validateQuotes,wear} from '../lib/tradeup.js';
const skin=(id,collection,rarity,min=0,max=1)=>({id,name:id,collection,rarity,min,max,stattrak:true});
const catalog=[skin('a','A',2),skin('b','B',2),skin('a1','A',3),skin('a2','A',3),skin('b1','B',3)];
const items=Array.from({length:10},(_,n)=>({assetId:String(n),skinId:n<6?'a':'b',float:.1,stattrak:false}));
const quote=price=>({price,currency:'USD',source:'steam-last-sale',timestamp:'2026-10-21T12:00:00Z'});
const quotes={'a (Minimal Wear)':quote(1),'b (Minimal Wear)':quote(2),'a1 (Minimal Wear)':quote(10),'a2 (Minimal Wear)':quote(20),'b1 (Minimal Wear)':quote(30)};
test('collection-weighted probabilities, expected value, and gross ROI',()=>{
 const c=contract(items,catalog,quotes,{fee:0});assert.deepEqual(c.outcomes.map(o=>o.probability),[.3,.3,.4]);assert.equal(c.cost,14);assert.equal(c.expected,21);assert.equal(c.grossRoi,.5);assert.equal(c.winChance,.7);
});
test('normalized floats map individual input ranges to output ranges',()=>{
 const skins=[skin('a','A',2,.1,.5),skin('o','A',3,.2,.6)];
 const ins=items.map(i=>({...i,skinId:'a',float:.3}));
 assert.ok(Math.abs(contract(ins,skins,{}).outcomes[0].float-.4)<1e-12);
 assert.ok(Math.abs(contract(ins,skins,{}, {floatRule:'legacy'}).outcomes[0].float-.32)<1e-12);
});
test('missing one possible output quote excludes the entire contract',()=>{
 const q={...quotes};delete q['b1 (Minimal Wear)'];const r=analyze(items,catalog,q);assert.equal(r.best.length,0);assert.equal(r.incomplete,1);assert.deepEqual(r.missing,['b1 (Minimal Wear)']);
});
test('exhaustive search enumerates each physical combination once',()=>{
 const r=analyze([...items,{...items[0],assetId:'extra'}],catalog,quotes);assert.equal(r.checked,11);assert.equal(r.truncated,false);assert.equal(r.best.length,10);assert.ok(r.best.every((c,n,a)=>!n||a[n-1].grossRoi>=c.grossRoi));
});
test('optimized scoring and quote planning match individual contracts across wear bands',()=>{
 const skins=[skin('a','A',2,.03,.8),skin('b','B',2,.08,.5),skin('a1','A',3,.02,.7),skin('b1','B',3,.06,.7)];
 const pool=Array.from({length:12},(_,n)=>({assetId:String(n),skinId:n%2?'a':'b',float:.08+n/40,stattrak:true}));
 const combinations=[];
 for(let first=10;first>=0;first--)for(let second=11;second>first;second--)combinations.push(pool.filter((_,n)=>n!==first&&n!==second));
 for(const floatRule of ['normalized','legacy']){
  const options={floatRule,fee:0};
  const draft=analyze(pool,skins,{},options);
  assert.deepEqual(new Set(draft.requiredPriceNames),new Set(combinations.flatMap(items=>contract(items,skins,{},options).missing)));
  const fullQuotes=Object.fromEntries(draft.requiredPriceNames.map((name,n)=>[name,quote(n+1)]));
  const ranked=combinations.map(items=>contract(items,skins,fullQuotes,options)).sort((a,b)=>b.grossRoi-a.grossRoi);
  const result=analyze(pool,skins,fullQuotes,options);
  assert.deepEqual(result.best,ranked.slice(0,10));
  assert.deepEqual(result.requiredPriceNames,draft.requiredPriceNames);
  assert.deepEqual(result.missing,[]);
 }
});
test('StatTrak, rarity, and Souvenir cannot be mixed',()=>{
 assert.throws(()=>contract(items.map((i,n)=>({...i,stattrak:n===0})),catalog,quotes));
 assert.equal(analyze(items.map(i=>({...i,souvenir:true})),catalog,quotes).checked,0);
});
test('imports reject duplicate assets, invalid floats, and malformed quotes',()=>{
 assert.throws(()=>validateInventory([...items,items[0]],catalog),/Duplicate/);
 assert.throws(()=>validateInventory([{...items[0],float:NaN}],catalog),/float/);
 assert.throws(()=>validateInventory([{...items[0],float:'0.1'}],catalog),/float/);
 assert.throws(()=>validateQuotes({a:quote(-1)}));assert.throws(()=>validateQuotes({a:{...quote(1),currency:'EUR'}}));
});
test('wear boundaries use the correct market name bands',()=>{
 assert.deepEqual([0,.07,.15,.38,.45,1].map(wear),['Factory New','Minimal Wear','Field-Tested','Well-Worn','Battle-Scarred','Battle-Scarred']);
});
test('a group over the previous limit can be searched exhaustively',()=>{
 const pool=Array.from({length:21},(_,n)=>({...items[0],assetId:String(n)}));
 const r=analyze(pool,catalog,quotes);
 assert.equal(r.checked,352716);
 assert.equal(r.truncated,false);
 assert.equal(r.best.length,10);
});
test('a bounded search covers late assets and can reserve its budget for standard items',()=>{
 const large=Array.from({length:200},(_,n)=>({...items[0],assetId:String(n),float:n===199?.2:.1}));
 const small=items.map((item,n)=>({...item,skinId:'a',assetId:`stat-${n}`,stattrak:true}));
 const allQuotes={...quotes,'a (Field-Tested)':quote(.25),'StatTrak™ a (Minimal Wear)':quote(1),
  'StatTrak™ a1 (Minimal Wear)':quote(100),'StatTrak™ a2 (Minimal Wear)':quote(100)};
 const limit=10_000;
 const standardTotal=22_451_004_309_013_280n;
 const r=analyze([...large,...small],catalog,allQuotes,{limit});
 assert.equal(r.limit,limit);
 assert.equal(r.totalCombinations,(standardTotal+1n).toString());
 assert.ok(r.checked<=limit);
 assert.equal(r.incomplete,0);
 assert.equal(r.best.length,10);
 assert.equal(r.eligible,large.length+small.length);
 assert.ok(r.best[0].inputs.every(item=>item.stattrak));
 assert.ok(r.best.slice(1).some(contract=>contract.inputs.some(item=>item.assetId==='199')));
 assert.equal(new Set(r.best.map(c=>c.inputs.map(i=>i.assetId).join(','))).size,10);

 const standard=analyze([...large,...small],catalog,allQuotes,{limit,disableStatTrak:true});
 assert.equal(standard.limit,limit);
 assert.equal(standard.totalCombinations,standardTotal.toString());
 assert.ok(standard.checked<=limit);
 assert.equal(standard.incomplete,0);
 assert.equal(standard.eligible,large.length);
 assert.equal(standard.best.length,10);
 assert.ok(standard.best.every(contract=>contract.inputs.every(item=>!item.stattrak)));
 assert.ok(standard.best[0].inputs.some(item=>item.assetId==='199'));
 assert.deepEqual(new Set(standard.requiredPriceNames),new Set([
  'a (Minimal Wear)','a (Field-Tested)','a1 (Minimal Wear)','a2 (Minimal Wear)',
 ]));
});
