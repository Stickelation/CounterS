import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {validateAnalysisQuotes} from '../lib/tradeup.js';

const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');

test('price refresh retains the cooldown and quote progress across reloads',async()=>{
 const steamImage='https://community.akamai.steamstatic.com/economy/image/';
 const blockedImage='https://community.akamai.steamstatic.com.example.invalid/economy/image/blocked';
 const catalog=[
  {id:'a',name:'First skin',collection:'test',collectionName:'Test Collection',rarity:2,image:`${steamImage}input`},
  {id:'b',name:'Second skin',collection:'other',collectionName:'Other Collection',rarity:3,image:blockedImage},
  {id:'c',name:'Contract output',image:`${steamImage}output`},
 ];
 const a='First skin (Factory New)';
 const b='Second skin (Factory New)';
 const output='Contract output (Factory New)';
 let time=Date.parse('2026-10-21T12:00:00Z');
 const quote={price:2,source:'steam-lowest-listing',currency:'USD',timestamp:new Date(time).toISOString()};
 const olderQuote={...quote,timestamp:new Date(time-59*60_000).toISOString()};
 const inventory=[{assetId:'1',skinId:'a',float:.01,storageUnit:'Locker A'},
  {assetId:'2',skinId:'b',float:.01},{assetId:'3',skinId:'b',float:.02,storageUnit:'Locker A'}];
 const storage=new Map([['counters-workspace',JSON.stringify({
  inventory,
  prices:{[a]:olderQuote,[b]:{...quote,source:'steam-last-sale'}},
 })]]);
 const savedPrices=()=>JSON.parse(storage.get('counters-workspace')).prices;
 let limitedName=b;
 const requests=[];
 const progress=[];
 const analyzed=[];
 const analyzedInventory=[];
 const cacheLookups=[];
 const bulkLookups=[];
 let sharedQuotes={};
 let bulkQuotes={};
 async function open(){
  const elements=new Map();
  let timer;
  function element(selector){
   if(!elements.has(selector))elements.set(selector,{value:'',classList:{toggle(){}},scrollIntoView(){},querySelectorAll:()=>[]});
   return elements.get(selector);
  }
  await runInNewContext(`(async()=>{${app}})()`,{
   document:{querySelector:element,querySelectorAll:selector=>selector==='.inspect'?[element('.inspect')]:[]},
   location:new URL('http://127.0.0.1:3000/'),URL,URLSearchParams,AbortController,
   Date:class extends Date{static now(){return time;}},
   setTimeout(callback){timer=callback;return 1;},
   clearTimeout(){timer=undefined;},
   localStorage:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)},
   sessionStorage:{getItem:()=>null},
   async fetch(path,options){
    if(path==='/api/catalog')return Response.json(catalog);
    if(path==='/api/prices/cached'){
     const {names}=JSON.parse(options.body);
     cacheLookups.push(names);
     return Response.json(Object.fromEntries(names.filter(name=>name in sharedQuotes).map(name=>[name,sharedQuotes[name]])));
    }
    if(path==='/api/prices/csroi'){
     const {names}=JSON.parse(options.body);
     bulkLookups.push(names);
     return Response.json({downloadedAt:quote.timestamp,quotes:bulkQuotes});
    }
    if(path==='/api/analyze'){
     const data=JSON.parse(options.body);
     const {inventory:items}=data;
     const prices=validateAnalysisQuotes(data);
     analyzed.push(prices);
     analyzedInventory.push(items.map(item=>item.assetId));
     const requiredPriceNames=items.some(item=>item.skinId==='a')?[a,output]:[];
     const missing=requiredPriceNames.filter(name=>!(name in prices));
     const best=!requiredPriceNames.length||missing.length?[]:[{
      inputs:[{...inventory[0],name:a,quote:prices[a]}],
      outcomes:[{skinId:'c',name:output,float:.02,probability:.5,quote:prices[output]},
       {skinId:'b',name:b,float:.02,probability:.5,quote:prices[output]}],
      cost:2,expected:2.2,grossRoi:.1,winChance:.5,
     }];
     return Response.json({best,checked:requiredPriceNames.length?1:0,incomplete:missing.length?1:0,missing,truncated:false,requiredPriceNames});
    }
    const query=new URL(path,'http://127.0.0.1:3000').searchParams;
    const name=query.get('name');
    requests.push(name);
    assert.deepEqual([...query.keys()],['name']);
    progress.push(element('#notice').textContent);
    if(name===limitedName)return Response.json({error:'Steam rate limit reached.'},{status:429,headers:{'Retry-After':'137'}});
    return Response.json(quote);
   },
  });
  return {element,tick:()=>timer()};
 }
 const {element:first}=await open();
 await first('#refresh-prices').onclick();
 assert.deepEqual(requests,[output,b]);
 assert.equal(analyzed.length,2);
 assert.match(progress[0],/1 inventory skin quote left · 1 trade-up output quote left/);
 assert.match(progress[1],/1 inventory skin quote left · 0 trade-up output quotes left/);
 assert.deepEqual(savedPrices(),{[a]:olderQuote,[output]:quote});
 assert.deepEqual(analyzed.at(-1),{[a]:olderQuote,[output]:quote});
 assert.match(first('#notice').textContent,/1 new · 1 reused · 1 inventory skin quote left · 0 trade-up output quotes left.*rate limit/);
 assert.equal(first('#refresh-prices').textContent,'Resume pricing in 2:17');
 assert.equal(first('#refresh-prices').disabled,true);
 assert.equal(first('#roi').textContent,'—');
 assert.match(first('#results').innerHTML,/Waiting for 1 price/);
 assert.doesNotMatch(first('#results').innerHTML,/View contract/);

 time+=60_000;
 const {element:resumed,tick}=await open();
 const button=resumed('#refresh-prices');
 assert.equal(button.textContent,'Resume pricing in 1:17');
 const analysesBeforeResume=analyzed.length;
 await button.onclick();
 assert.equal(analyzed.length,analysesBeforeResume);
 assert.deepEqual(requests,[output,b]);
 time+=77_000;
 tick();
 assert.equal(button.textContent,'Resume Steam prices');
 assert.equal(button.disabled,false);
 assert.deepEqual(requests,[output,b]);

 limitedName=null;
 const refresh=button.onclick();
 assert.match(resumed('#results').innerHTML,/Rankings appear once pricing is complete/);
 await refresh;
 assert.deepEqual(requests,[output,b,b]);
 assert.deepEqual(savedPrices(),{[a]:olderQuote,[output]:quote,[b]:quote});
 assert.match(resumed('#notice').textContent,/1 new · 2 reused/);
 assert.equal(resumed('#roi').textContent,'+10.00%');
 assert.match(resumed('#results').innerHTML,/View contract/);
 const inspect=resumed('.inspect');
 inspect.dataset={index:0};
 inspect.onclick();
 const details=resumed('#details').innerHTML;
 assert.ok(details.includes('src="/api/skin-image?id=a"')&&details.includes('src="/api/skin-image?id=c"'));
 assert.equal(details.match(/loading="lazy" decoding="async"/g)?.length,2);
 assert.ok(details.includes(a)&&details.includes(b)&&details.includes(output));
 assert.ok(!details.includes('/api/skin-image?id=b'));
 assert.ok(!details.includes(steamImage));

 await button.onclick();
 assert.deepEqual(requests,[output,b,b,a]);
 assert.deepEqual(savedPrices(),{[a]:quote,[output]:quote,[b]:quote});

 time+=2*60*60_000;
 limitedName=a;
 await button.onclick();
 assert.deepEqual(requests,[output,b,b,a,a]);
 assert.deepEqual(savedPrices(),{[a]:quote,[output]:quote,[b]:quote});
 assert.match(resumed('#notice').textContent,/3 previous quotes kept.*rate limit before the first new quote/);

 resumed('#clear').onclick();
 time+=137_000;
 storage.set('counters-workspace',JSON.stringify({inventory,prices:{}}));
 const {element:next}=await open();
 await next('#refresh-prices').onclick();
 assert.deepEqual(requests,[output,b,b,a,a]);
 assert.deepEqual(savedPrices(),{[a]:quote,[output]:quote,[b]:quote});
 assert.match(next('#notice').textContent,/0 new · 3 reused/);

 // A different browser can fill the selected scope from the server cache.
 storage.delete('counters-market-quotes');
 storage.set('counters-workspace',JSON.stringify({inventory,prices:{[b]:quote}}));
 sharedQuotes={[a]:quote,[output]:quote};
 const {element:scoped}=await open();
 assert.match(scoped('#scope-location').innerHTML,/Locker A/);
 scoped('#scope-location').value='unit:Locker A';
 await scoped('#scope-location').onchange();
 assert.deepEqual(analyzedInventory.at(-1),['1','3']);
 scoped('#scope-rarity').value='2';
 await scoped('#scope-rarity').onchange();
 assert.equal(scoped('#scope-count').textContent,'1 of 3 skins in scope');
 assert.match(scoped('#results').innerHTML,/Waiting for 2 prices/);
 await scoped('#refresh-prices').onclick();
 assert.deepEqual(cacheLookups.at(-1),[a,output]);
 assert.deepEqual(requests,[output,b,b,a,a]);
 assert.deepEqual(savedPrices(),{[a]:quote,[output]:quote,[b]:quote});
 assert.equal(scoped('#roi').textContent,'+10.00%');

 const {element:reopened}=await open();
 assert.equal(reopened('#scope-rarity').value,'2');
 assert.deepEqual(analyzedInventory.at(-1),['1']);
 reopened('#scope-location').value='main';
 await reopened('#scope-location').onchange();
 assert.match(reopened('#results').innerHTML,/No skins match this scope/);
 await reopened('#refresh-prices').onclick();
 assert.deepEqual(requests,[output,b,b,a,a]);

 // CSROI works during a Steam cooldown and cannot borrow a missing Steam quote.
 storage.delete('counters-search-scope');
 storage.set('counters-price-retry-at',String(time+137_000));
 const {element:bulk}=await open();
 assert.equal(bulk('#refresh-prices').disabled,true);
 const source=bulk('#price-source');
 source.value='csroi';
 await source.onchange();
 assert.equal(bulk('#refresh-prices').textContent,'Refresh CSROI estimates');
 assert.equal(bulk('#refresh-prices').disabled,false);
 assert.equal(bulk('#csroi-disclosure').hidden,false);

 const estimate={...quote,price:7,source:'csroi-estimate'};
 bulkQuotes={[a]:estimate,[b]:estimate};
 await bulk('#refresh-prices').onclick();
 assert.deepEqual(bulkLookups,[[a,output,b]]);
 assert.deepEqual(analyzed.at(-1),bulkQuotes);
 assert.match(bulk('#results').innerHTML,/Waiting for 1 price.*CSROI estimates/);
 assert.equal(bulk('#roi').textContent,'—');

 bulkQuotes={...bulkQuotes,[output]:estimate};
 await bulk('#refresh-prices').onclick();
 assert.deepEqual(savedPrices(),{[a]:quote,[output]:quote,[b]:quote});
 const saved=JSON.parse(storage.get('counters-workspace'));
 assert.equal(saved.priceSource,'csroi');
 assert.deepEqual(saved.csroiPrices,bulkQuotes);
 assert.equal(bulk('#price-label').textContent,'USD · CSROI estimates');
 assert.match(bulk('#csroi-download').textContent,/Snapshot downloaded/);
 assert.match(bulk('#results').innerHTML,/View contract/);

 const {element:bulkReloaded}=await open();
 assert.equal(bulkReloaded('#price-source').value,'csroi');
 assert.deepEqual(analyzed.at(-1),bulkQuotes);
 bulkReloaded('#price-source').value='steam';
 await bulkReloaded('#price-source').onchange();
 assert.deepEqual(analyzed.at(-1),savedPrices());
 assert.equal(bulkReloaded('#price-label').textContent,'USD · Steam lowest listings');
 assert.equal(bulkReloaded('#refresh-prices').textContent,'Resume pricing in 2:17');
 assert.equal(bulkReloaded('#refresh-prices').disabled,true);
 assert.deepEqual(requests,[output,b,b,a,a]);
});

test('Steam refresh reports the final search status when pricing changes the bounds',async()=>{
 const catalog=[
  {id:'input',name:'Fixture input',collection:'test',collectionName:'Test Collection',rarity:2},
  {id:'output',name:'Fixture output',collection:'test',collectionName:'Test Collection',rarity:3},
 ];
 const inventory=Array.from({length:10},(_,index)=>({assetId:String(index+1),skinId:'input',float:.01}));
 const names=['Fixture input (Factory New)','Fixture output (Factory New)'];
 const quote={price:2,source:'steam-lowest-listing',currency:'USD',timestamp:new Date().toISOString()};
 const available=Object.fromEntries(names.map(name=>[name,quote]));

 for(const initiallyTruncated of [true,false]){
  const storage=new Map([['counters-workspace',JSON.stringify({inventory,prices:{}})]]);
  const elements=new Map();
  const analyzed=[];
  function element(selector){
   if(!elements.has(selector))elements.set(selector,{
    value:selector==='#float-rule'?'normalized':'',checked:false,innerHTML:'',classList:{toggle(){}},
   });
   return elements.get(selector);
  }
  await runInNewContext(`(async()=>{\n${app}\n})()`,{
   document:{querySelector:element,querySelectorAll:()=>[]},
   location:new URL('http://127.0.0.1:3000/'),URL,URLSearchParams,AbortController,
   localStorage:{
    getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key),
   },
   async fetch(path,options){
    if(path==='/api/catalog')return Response.json(catalog);
    if(path==='/api/prices/cached')return Response.json(available);
    assert.equal(path,'/api/analyze');
    const {prices}=JSON.parse(options.body);
    const missing=names.filter(name=>!Object.hasOwn(prices,name));
    const truncated=missing.length?initiallyTruncated:!initiallyTruncated;
    analyzed.push(truncated);
    return Response.json({
     best:[],checked:1,incomplete:Number(missing.length>0),missing,truncated,
     pruned:missing.length||truncated?'0':'10',requiredPriceNames:names,
    });
   },
  });
  assert.equal(element('#search-label').textContent,'Awaiting prices');
  await element('#refresh-prices').onclick();
  assert.deepEqual(analyzed,[initiallyTruncated,!initiallyTruncated]);
  const label=element('#search-label').textContent;
  const notice=element('#notice').textContent;
  assert.match(notice,/0 new · 2 reused/);
  if(initiallyTruncated){
   assert.equal(label,'Exact rankings · bounded search');
   assert.doesNotMatch(notice,/Partial contract search/);
  }else{
   assert.equal(label,'Sampled rankings');
   assert.match(notice,/Partial contract search/);
  }
 }
});
