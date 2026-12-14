import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {test} from 'node:test';
import {analyze,contract,marketName,validateQuotes} from '../lib/tradeup.js';
import {createStandaloneApi} from '../lib/standalone-api.js';

const input={id:'input',name:'P250 | Fixture',collection:'fixture',rarity:2,min:0,max:.1,stattrak:true};
const output={id:'output',name:'Glock-18 | Fixture',collection:'fixture',rarity:3,min:0,max:1,stattrak:true};
const tiers=[.02,.10,.25,.40,.60];
const largeTotal=3_268_760;
const quote=price=>({price,currency:'USD',source:'steam-lowest-listing',timestamp:'2026-12-13T12:00:00.000Z'});

function choices(total,count){
 if(count<0||count>total)return 0;
 let n=1;
 for(let i=1;i<=count;i++)n=n*(total-i+1)/i;
 return n;
}

function copies(count,skin,tag,float,stattrak=false){
 return Array.from({length:count},(_,i)=>({assetId:`${tag}-${i}`,skinId:skin.id,float,stattrak}));
}

function pricesFor(listings){
 return Object.fromEntries(listings.flatMap(([skin,stattrak,prices])=>
  tiers.map((float,i)=>[marketName(skin,float,stattrak),quote(prices[i])])));
}

function topRoisOfTwoPools(first,second,catalog,prices,options){
 const scores=[];
 for(let n=0;n<=10;n++){
  const multiplicity=choices(first.length,n)*choices(second.length,10-n);
  if(!multiplicity)continue;
  // Each pool is one block in inventory order with identical prices and floats.
  // Every selection with the same counts therefore has exactly the same score.
  const selected=[...first.slice(0,n),...second.slice(0,10-n)];
  const ranked=contract(selected,catalog,prices,options);
  assert.equal(ranked.complete,true);
  scores.push(...Array(Math.min(10,multiplicity)).fill(ranked.grossRoi));
 }
 return scores.sort((a,b)=>b-a).slice(0,10);
}

function assertExact(result,expected,total){
 assert.equal(result.incomplete,0);
 assert.equal(result.truncated,false);
 assert.equal(result.totalCombinations,String(total));
 assert.equal(BigInt(result.checked)+BigInt(result.pruned),BigInt(total));
 assert.equal(result.best.length,expected.length);
 assert.equal(new Set(result.best.map(row=>row.inputs.map(item=>item.assetId).sort().join(','))).size,expected.length);
 result.best.forEach((row,i)=>{
  assert.equal(new Set(row.inputs.map(item=>item.assetId)).size,10);
  assert.ok(Math.abs(row.grossRoi-expected[i])<1e-10);
 });
}

test('equal-priced physical copies can all be necessary and a higher float can be the unique best',()=>{
 for(const higherIsBetter of [false,true]){
  const favorable=copies(10,input,'optimal',higherIsBetter?.046:.005);
  const others=copies(15,input,'other',higherIsBetter?.005:.046);
  const inventory=[...others,...favorable];
  assert.equal(new Set(inventory.map(row=>marketName(input,row.float))).size,1);
  const prices=pricesFor([
   [input,false,[1,1,1,1,1]],
   [output,false,higherIsBetter?[10,60,2,35,195]:[180,1,20,6,4]],
  ]);
  const catalog=[input,output];
  const options={limit:largeTotal,fee:0,floatRule:'normalized'};
  const expected=topRoisOfTwoPools(others,favorable,catalog,prices,options);
  const ranked=analyze(inventory,catalog,prices,options);
  assertExact(ranked,expected,largeTotal);
  assert.ok(expected[0]>expected[1], 'The fixture must have a unique best contract.');
  assert.deepEqual(new Set(ranked.best[0].inputs.map(row=>row.assetId)),new Set(favorable.map(row=>row.assetId)));
  assert.match(ranked.best[0].outcomes[0].name,higherIsBetter?/Battle-Scarred/:/Factory New/);
 }
});

test('large searches preserve exact top-ten scores within floating-point distance of each wear boundary',()=>{
 const finish={...input,max:1};
 const catalog=[finish,output];
 const prices=pricesFor([[finish,false,[1,1,1,1,1]],[output,false,[90,2,40,5,150]]]);
 for(const boundary of [.07,.15,.38,.45]){
  const distance=4*boundary*Number.EPSILON;
  const lower=copies(12,finish,'lower',boundary-distance);
  const higher=copies(13,finish,'higher',boundary+distance);
  const options={limit:largeTotal,fee:0,floatRule:'legacy'};
  const expected=topRoisOfTwoPools(lower,higher,catalog,prices,options);
  assertExact(analyze([...lower,...higher],catalog,prices,options),expected,largeTotal);
 }
});

test('separate rarity and StatTrak groups preserve shared-budget compatibility and exact rankings',()=>{
 const higherInput={...input,id:'higher-input',name:'UMP-45 | Fixture',rarity:3,collection:'other'};
 const higherOutput={...output,id:'higher-output',name:'M4A4 | Fixture',rarity:4,collection:'other'};
 const covert={...higherOutput,id:'covert',name:'AK-47 | Fixture',rarity:5};
 const catalog=[input,output,higherInput,higherOutput,covert];
 const groups=[
  copies(10,input,'standard',.005),
  copies(10,input,'tracked',.005,true),
  copies(11,higherInput,'standard-higher',.005),
  copies(10,higherInput,'tracked-higher',.005,true),
 ];
 const prices=pricesFor([
  [input,false,[1,1,1,1,1]],[output,false,[20,20,20,20,20]],
  [input,true,[2,2,2,2,2]],[output,true,[70,70,70,70,70]],
  [higherInput,false,[4,4,4,4,4]],[higherOutput,false,[30,30,30,30,30]],
  [higherInput,true,[1.5,1.5,1.5,1.5,1.5]],[higherOutput,true,[24,24,24,24,24]],
 ]);
 const items=[...groups.flat(),{...groups[0][0],assetId:'souvenir',souvenir:true},...copies(1,covert,'covert',.005)];
 const options={fee:0,floatRule:'normalized'};
 function score(pool){
  const candidates=pool.length===10?[pool]:pool.map((_,i)=>pool.filter((_,j)=>j!==i));
  return candidates.map(candidate=>contract(candidate,catalog,prices,options).grossRoi);
 }
 function check(disableStatTrak,activeGroups){
  const scores=activeGroups.flatMap(score).sort((a,b)=>b-a);
  const result=analyze(items,catalog,prices,{...options,disableStatTrak});
  assertExact(result,scores.slice(0,10),scores.length);
  assert.equal(result.eligible,activeGroups.flat().length);
  for(const ranked of result.best){
   assert.equal(new Set(ranked.inputs.map(row=>row.stattrak)).size,1);
   assert.equal(new Set(ranked.inputs.map(row=>catalog.find(skin=>skin.id===row.skinId).rarity)).size,1);
   assert.ok(ranked.inputs.every(row=>!row.souvenir));
   if(disableStatTrak)assert.ok(ranked.inputs.every(row=>!row.stattrak));
  }
 }
 check(false,groups);
 check(true,[groups[0],groups[2]]);
});

test('the low-float badge uses unrounded values without altering quoted prices or contract ROI',async()=>{
 const source=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
 const finish={...input,max:1,collectionName:'Fixture Collection'};
 const resultSkin={...output,collectionName:'Fixture Collection'};
 const catalog=[finish,resultSkin];
 const below=.009999999999;
 const inventory=[...copies(1,finish,'badge',below),...copies(9,finish,'threshold',.01)];
 const prices=pricesFor([[finish,false,[2,2,2,2,2]],[resultSkin,false,[30,30,30,30,30]]]);
 const api=createStandaloneApi(catalog);
 const storage=new Map([['counters-workspace',JSON.stringify({inventory,prices})]]);
 const requests=[];
 const elements=new Map();
 function element(selector){
  if(!elements.has(selector))elements.set(selector,{
   value:selector==='#float-rule'?'normalized':'',checked:false,open:false,innerHTML:'',
   classList:{toggle(){}},querySelectorAll:()=>[],scrollIntoView(){},
  });
  return elements.get(selector);
 }
 await runInNewContext(`(async()=>{\n${source}\n})()`,{
  document:{querySelector:element,querySelectorAll:selector=>selector==='.inspect'?[element('.inspect')]:[]},
  location:new URL('http://127.0.0.1:3000/'),URL,URLSearchParams,AbortController,
  localStorage:{
   getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key),
  },
  async fetch(path,options){
   requests.push(path);
   return Response.json(await api(path,options));
  },
 });

 function row(html,marker){
  return [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].find(match=>match[1].includes(marker))?.[1];
 }
 function verifyInputs(markup){
  const tagged=row(markup,'badge-0');
  const exact=row(markup,'threshold-0');
  assert.ok(tagged.includes(`${below}<small class="low-float"`));
  assert.match(tagged,/\$2\.00/);
  assert.match(exact,/0\.010000/);
  assert.match(exact,/\$2\.00/);
  assert.doesNotMatch(exact,/Low float/);
 }

 element('#inventory-items').open=true;
 element('#inventory-items').ontoggle();
 verifyInputs(element('#inventory-grid').innerHTML);

 element('.inspect').dataset={index:0};
 element('.inspect').onclick();
 const details=element('#details').innerHTML;
 verifyInputs(details);
 const outcome=row(details,'Glock-18 | Fixture');
 assert.match(outcome,/Low float/);
 assert.match(outcome,/\$30\.00/);
 assert.doesNotMatch(outcome,/0\.010000<small class="low-float"/);
 assert.match(details,/Prices use wear tiers/);
 assert.equal(element('#value').textContent,'$20.00');
 assert.equal(element('#roi').textContent,'+50.00%');
 assert.deepEqual(requests,['/api/catalog','/api/analyze']);
});

test('identical wears at a tier boundary still seed valid ranked contracts within the budget',()=>{
 const finish={...input,max:1};
 const catalog=[finish,output];
 const prices=pricesFor([[finish,false,[1,1,1,1,1]],[output,false,[10,10,10,10,10]]]);
 for(const boundary of [.07,.45]){
  const result=analyze(copies(30,finish,'boundary',boundary),catalog,prices,{limit:1_000,fee:0});
  assert.ok(result.checked>0&&result.checked<=1_000);
  assert.equal(result.incomplete,0);
  assert.equal(result.best.length,10);
  assert.ok(result.best.every(row=>row.grossRoi===0));
  assert.equal(result.totalCombinations,'30045015');
  const accounted=BigInt(result.checked)+BigInt(result.pruned);
  assert.ok(accounted<=30_045_015n);
  assert.equal(result.truncated,accounted<30_045_015n);
 }
});

test('analysis rejects a finite quote that could overflow contract totals',()=>{
 const name=marketName(input,.02);
 assert.throws(()=>validateQuotes({[name]:quote(Number.MAX_VALUE)}),/Invalid USD price/);
 assert.doesNotThrow(()=>validateQuotes({[name]:quote(2)}));
});
