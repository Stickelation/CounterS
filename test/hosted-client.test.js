import assert from 'node:assert/strict';
import {createHash,webcrypto} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {analyze,validateInventory,validateAnalysisQuotes} from '../lib/tradeup.js';

const [client,workerScript]=await Promise.all(['hosted.js','analysis-worker.js'].map(file=>
 readFile(new URL('../public/'+file,import.meta.url),'utf8')));
const browserSource=client.replace(/await import\('\/app\.js'\);\s*$/,'');
const workerSource=workerScript.replace(/^import .* from '\/tradeup\.js';\s*/,'');
assert.notEqual(browserSource,client);
assert.notEqual(workerSource,workerScript);
const catalog=[
 {id:'a',name:'Fixture input',collection:'fixture',rarity:2,min:0,max:1,stattrak:true},
 {id:'b',name:'Fixture output',collection:'fixture',rarity:3,min:0,max:1,stattrak:true},
];
const inventory=Array.from({length:10},(_,i)=>({assetId:String(i+1),skinId:'a',float:.02,stattrak:false}));
const stamp='2026-12-14T12:00:00Z';
const quote=price=>({price,currency:'USD',source:'steam-lowest-listing',timestamp:stamp});
const prices={'Fixture input (Factory New)':quote(1),'Fixture output (Factory New)':quote(30)};
const analysisBody=JSON.stringify({inventory,prices,floatRule:'normalized'});

function boot(fetch,now=Date.now,URLClass=URL,origin,delay=setTimeout){
 const instances=[];
 class FixtureWorker{
  constructor(path,options){
   assert.equal(path,'/analysis-worker.js');
   assert.equal(options.type,'module');
   assert.equal(options.credentials,'omit');
   instances.push(this);
   this.messages=[];
   this.terminated=false;
   this.worker={
    postMessage:data=>queueMicrotask(()=>{
     if(!this.terminated)this.onmessage?.({data:structuredClone(data)});
    }),
   };
   runInNewContext(workerSource,{
    self:this.worker,analyze,validateInventory,validateAnalysisQuotes,
   });
  }
  postMessage(data){
   const message=structuredClone(data);
   this.messages.push(message);
   queueMicrotask(()=>{if(!this.terminated)this.worker.onmessage({data:message});});
  }
  terminate(){this.terminated=true;}
 }
 const context={fetch,location:{origin},Worker:FixtureWorker,crypto:webcrypto,TextEncoder,DOMException,TypeError,setTimeout:delay,URL:URLClass,Date:class extends Date{static now(){return now();}}};
 runInNewContext(browserSource,context);
 return {api:context.CounterSHostedApi,hostedImages:context.CounterSHostedImages,instances};
}

test('hosted browser analyzes real contracts in its worker and cancels without sending inventory to the server',async()=>{
 const requests=[];
 const {api,instances}=boot(async(path,options)=>{
  requests.push(path);
  assert.equal(path,'/api/catalog');
  assert.equal(options.credentials,'omit');
  assert.equal(options.mode,'same-origin');
  assert.equal(options.referrerPolicy,'same-origin');
  assert.deepEqual(Object.keys(options.headers),[]);
  return Response.json(catalog);
 });
 await assert.rejects(api('/api/analyze',{method:'POST',body:analysisBody}),/Load the catalog/);
 await api('/api/catalog');
 await api('/api/catalog');
 const result=await api('/api/analyze',{method:'POST',body:analysisBody});
 assert.equal(result.best[0].grossRoi,2);
 assert.equal(result.checked,1);
 assert.equal(instances.length,1);
 assert.equal(instances[0].messages[0].catalog.length,2);
 assert.equal(instances[0].messages[0].body,analysisBody);

 const options={method:'POST',body:analysisBody};
 await api('/api/analyze',options);
 assert.equal(instances.length,1);
 assert.equal(instances[0].messages[1].catalog,undefined);
 const controller=new AbortController();
 const pending=api('/api/analyze',{...options,signal:controller.signal});
 controller.abort();
 await assert.rejects(pending,{name:'AbortError'});
 assert.equal(instances[0].terminated,true);
 const next=await api('/api/analyze',options);
 assert.equal(next.best[0].grossRoi,2);
 assert.equal(instances.length,2);
 assert.equal(instances[1].messages[0].catalog.length,2);
 await assert.rejects(api('/api/analyze',{method:'POST',body:JSON.stringify({inventory,prices,floatRule:'invalid'})}),/supported float rule/);
 await assert.rejects(api('/api/other'),/Unsupported hosted operation/);
 assert.deepEqual(requests,['/api/catalog']);
});

test('hosted transport proves through its own origin, retries one expired proof and forwards rate-limit feedback',async()=>{
 let ready=false,forceExpire=false;
 const calls=[];
 const challenge='counter-test-fixture';
 const {api}=boot(async(path,options)=>{
  calls.push([options.method,path.split('?')[0]]);
  assert.equal(options.credentials,'omit');
  assert.equal(options.mode,'same-origin');
  assert.equal(options.referrerPolicy,'same-origin');
  assert.equal(options.redirect,'error');
  assert.equal(options.headers['X-CounterS'],'1');
  assert.match(options.headers['X-CounterS-Page'],/^[a-f0-9]{32}$/);
  if(path==='/api/challenge'){
   if(options.method==='GET')return Response.json(ready?{ready:true}:{challenge});
   assert.equal(options.headers['Content-Type'],'application/json');
   const body=JSON.parse(options.body);
   assert.equal(body.challenge,challenge);
   const digest=createHash('sha256').update(challenge+':'+body.nonce).digest();
   assert.equal(digest[0],0);
   assert.ok(digest[1]<16);
   ready=true;
   return Response.json({ready:true});
  }
  if(path.startsWith('/api/price?')){
   if(forceExpire){
    forceExpire=false;
    ready=false;
    return Response.json({error:'Verify again.'},{status:428});
   }
   assert.equal(ready,true);
   return Response.json(quote(1));
  }
  if(path.startsWith('/api/inventory?')){
   assert.equal(ready,true);
   return Response.json({error:'Try again later.'},{status:429,headers:{'Retry-After':'31'}});
  }
  assert.fail('Unexpected hosted request '+path);
 });
 const price='/api/price?name=Fixture';
 assert.equal((await api(price)).price,1);
 forceExpire=true;
 assert.equal((await api(price)).price,1);
 await assert.rejects(api('/api/inventory?steamId=76561198000000000'),error=>error.status===429&&error.retryAfter===31);
 assert.deepEqual(calls,[
  ['GET','/api/challenge'],['POST','/api/challenge'],['GET','/api/price'],
  ['GET','/api/price'],['GET','/api/challenge'],['POST','/api/challenge'],['GET','/api/price'],
  ['GET','/api/inventory'],
 ]);
});

test('hosted browser proof cache honors short remaining time and keeps a fourteen-minute ceiling',async()=>{
 let time=1_000;
 let remainingMs=17_000;
 const calls=[];
 const {api}=boot(async(path)=>{
  calls.push(path);
  if(path==='/api/challenge')return Response.json({ready:true,remainingMs});
  return Response.json(quote(1));
 },()=>time);
 const price='/api/price?name=Fixture';

 assert.equal((await api(price)).price,1);
 time+=11_999;
 await api(price);
 assert.deepEqual(calls,['/api/challenge',price,price]);
 time+=1;
 remainingMs=900_000;
 await api(price);
 assert.deepEqual(calls.slice(-2),['/api/challenge',price]);

 time+=839_999;
 await api(price);
 assert.deepEqual(calls.slice(-2),[price,price]);
 time+=1;
 await api(price);
 assert.deepEqual(calls.slice(-2),['/api/challenge',price]);
 assert.equal(calls.filter(path=>path==='/api/challenge').length,3);
});

test('hosted thumbnails share one verified fetch per skin, recover once from 428 and leave rate limits alone',async()=>{
 const missing='/api/skin-image?id=skin-a7838b4ba71f';
 const limited='/api/skin-image?id=skin-9a7c16468868';
 const urls=[];
 const revoked=[];
 class FixtureURL extends URL{
  static createObjectURL(blob){
   assert.ok(blob instanceof Blob);
   assert.equal(blob.type,'image/png');
   assert.equal(blob.size,8);
   const url='blob:https://counters.example/'+(urls.length+1);
   urls.push({blob,url});
   return url;
  }
  static revokeObjectURL(url){revoked.push(url);}
 }
 function thumbnail(src){
  const handlers=new Map();
  return {
   dataset:{src},isConnected:true,src:'',
   addEventListener(event,handler,options){
    assert.equal(options.once,true);
    handlers.set(event,handler);
   },
   dispatch(event){handlers.get(event)?.();},
   remove(){this.isConnected=false;},
  };
 }
 function panel(...images){
  return {querySelectorAll(selector){
   assert.equal(selector,'.contract-skin-image[data-src]');
   return images;
  }};
 }
 const first=thumbnail(missing),second=thumbnail(missing),detached=thumbnail(missing);
 const calls=[];
 let imageAttempts=0;
 const {hostedImages}=boot(async(path,options)=>{
  calls.push(path);
  assert.equal(options.mode,'same-origin');
  assert.equal(options.referrerPolicy,'same-origin');
  assert.equal(options.credentials,'omit');
  assert.equal(options.redirect,'error');
  if(path==='/api/challenge')return Response.json({ready:true,remainingMs:900_000});
  assert.match(options.headers['X-CounterS-Page'],/^[a-f0-9]{32}$/);
  if(path===missing){
   if(++imageAttempts===1){
    detached.isConnected=false;
    return Response.json({error:'Verify again.'},{status:428});
   }
   return new Response(new Blob([Uint8Array.of(137,80,78,71,13,10,26,10)],{type:'image/png'}));
  }
  assert.equal(path,limited);
  return Response.json({error:'Rate limited.'},{status:429,headers:{'Retry-After':'30'}});
 },()=>1_000,FixtureURL);
 await hostedImages(panel(first,second,detached));
 assert.deepEqual(calls,['/api/challenge',missing,'/api/challenge',missing]);
 assert.equal(urls.length,2);
 assert.equal(urls[0].blob,urls[1].blob);
 assert.equal(first.src,urls[0].url);
 assert.equal(second.src,urls[1].url);
 assert.equal(detached.src,'');
 first.dispatch('load');
 second.dispatch('error');
 assert.deepEqual(revoked,urls.map(item=>item.url));

 const throttled=thumbnail(limited);
 await hostedImages(panel(throttled));
 assert.deepEqual(calls,['/api/challenge',missing,'/api/challenge',missing,limited]);
 assert.equal(throttled.isConnected,false);
 assert.equal(throttled.src,'');
 assert.equal(urls.length,2);
});

test('static calculator stays local until live data is requested and uses only the fixed API host',async()=>{
 const calls=[],waits=[];
 const origin='https://counters-tradeups.onrender.com';
 const server='https://counters-cs2.onrender.com';
 const {api}=boot(async(url,options)=>{
  calls.push(url);
  assert.equal(options.credentials,'omit');
  assert.equal(options.redirect,'error');
  if(url==='/catalog.json'){
   assert.equal(options.mode,'same-origin');
   return Response.json(catalog);
  }
  assert.equal(options.mode,'cors');
  assert.equal(options.headers['X-CounterS'],'1');
  if(calls.length===2)throw new TypeError('cold start');
  if(url===server+'/api/challenge')return Response.json({ready:true});
  return Response.json({error:'slow down'},{status:429,headers:{'Retry-After':'90'}});
 },Date.now,URL,origin,(cb,ms)=>{waits.push(ms);cb();});
 await api('/api/catalog');
 assert.equal((await api('/api/analyze',{method:'POST',body:analysisBody})).checked,1);
 assert.deepEqual(calls,['/catalog.json']);
 await assert.rejects(api('https://example.invalid/api/inventory'),/Unsupported/);
 await assert.rejects(api('/api/prices/csroi',{method:'POST',body:'[]'}),e=>e.retryAfter===90&&e.status===429);
 assert.deepEqual(waits,[4000]);
 assert.deepEqual(calls,['/catalog.json',server+'/api/challenge',server+'/api/challenge',server+'/api/prices/csroi']);
});
