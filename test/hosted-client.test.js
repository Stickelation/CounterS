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

function boot(fetch,now=Date.now){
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
 const context={fetch,Worker:FixtureWorker,crypto:webcrypto,TextEncoder,DOMException,setTimeout,Date:class extends Date{static now(){return now();}}};
 runInNewContext(browserSource,context);
 return {api:context.CounterSHostedApi,instances};
}

test('hosted browser analyzes real contracts in its worker and cancels without sending inventory to the server',async()=>{
 const requests=[];
 const {api,instances}=boot(async(path,options)=>{
  requests.push(path);
  assert.equal(path,'/api/catalog');
  assert.equal(options.credentials,'omit');
  assert.equal(options.mode,'same-origin');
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
  assert.equal(options.redirect,'error');
  assert.equal(options.headers['X-CounterS'],'1');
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
