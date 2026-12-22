import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import http from 'node:http';
import {test} from 'node:test';
import {createHostedServer} from '../hosted-server.js';

const origin='https://counters.example';
const browser='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const browserHeaders={'Sec-Fetch-Site':'same-origin','X-CounterS':'1','X-CounterS-Page':'a'.repeat(32)};
const fixtureName='AK-47 | Uncharted (Factory New)';
const fixtureSteamId='76561198000000000';
const inventoryPath='/api/inventory?steamId='+fixtureSteamId+'&format=workspace';
const pricePath='/api/price?name='+encodeURIComponent(fixtureName);

async function listen(t,fetchImpl=async()=>{throw Error('Unexpected vendor request.');},{serverOrigin=origin}={}){
 let time=Date.parse('2026-12-14T12:00:00Z');
 const host=new URL(serverOrigin).host;
 const server=createHostedServer({origin:serverOrigin,now:()=>time,fetchImpl});
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 const {port,address}=server.address();
 assert.equal(address,'127.0.0.1');
 t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
 function request(path,{method='GET',body,headers={},userAgent=browser,hostname=host}={}){
  return new Promise((resolve,reject)=>{
   const req=http.request({hostname:'127.0.0.1',port,path,method,headers:{
    Host:hostname,...(userAgent?{'User-Agent':userAgent}:{}),...headers,
   }},async res=>{
    try{
     const chunks=[];
     for await(const chunk of res)chunks.push(chunk);
     const bytes=Buffer.concat(chunks);
     resolve({status:res.statusCode,headers:res.headers,bytes,text:bytes.toString('utf8'),json:()=>JSON.parse(bytes.toString('utf8'))});
    }catch(error){reject(error);}
   });
   req.on('error',reject);
   req.setTimeout(5_000,()=>req.destroy(Error('Loopback fixture timed out.')));
   req.end(body);
  });
 }
 const authenticated=path=>request(path,{headers:browserHeaders});
 function post(path,data,headers={}){
  return request(path,{method:'POST',body:JSON.stringify(data),headers:{
   ...browserHeaders,Origin:origin,'Content-Type':'application/json',...headers,
  }});
 }
 return {request,authenticated,post,advance:ms=>{time+=ms;}};
}

function fixtureProof(challenge){
 for(let nonce=0;nonce<100_000;nonce++){
  const sum=createHash('sha256').update(challenge+':'+nonce).digest();
  if(sum[0]===0&&sum[1]<16)return {challenge,nonce};
 }
 assert.fail('No valid proof was found for a local fixture challenge.');
}

async function verifyBrowser(client){
 const start=await client.authenticated('/api/challenge');
 assert.equal(start.status,200);
 const {challenge}=start.json();
 assert.equal(typeof challenge,'string');
 const proof=fixtureProof(challenge);
 assert.equal((await client.post('/api/challenge',{challenge,nonce:-1})).status,403);
 const response=await client.post('/api/challenge',proof);
 assert.equal(response.status,200);
 assert.deepEqual(response.json(),{ready:true,remainingMs:900_000});
 return proof;
}

test('hosted entrypoint allows browser assets, denies bots and never serves project files or server-side analysis',async t=>{
 const client=await listen(t);
 const health=await client.request('/api/health',{hostname:'unknown.example',userAgent:''});
 assert.equal(health.status,200);
 assert.equal(health.json().ok,true);
 assert.equal((await client.request('/',{hostname:'unknown.example'})).status,403);
 assert.equal((await client.request('/',{userAgent:''})).status,403);
 assert.equal((await client.request('/',{userAgent:'Googlebot'})).status,403);

 const page=await client.request('/');
 assert.equal(page.status,200);
 assert.match(page.headers['content-type'],/text\/html/);
 assert.match(page.text,/\/hosted\.js/);
 assert.match(page.headers['content-security-policy'],/default-src 'none'/);
 assert.match(page.headers['content-security-policy'],/worker-src 'self'/);
 assert.match(page.headers['content-security-policy'],/frame-ancestors 'none'/);
 assert.equal(page.headers['x-content-type-options'],'nosniff');
 const catalog=await client.request('/api/catalog');
 assert.equal(catalog.status,200);
 assert.ok(catalog.json().some(skin=>skin.name==='AK-47 | Uncharted'));
 for(const path of ['/hosted.js','/app.js','/analysis-worker.js','/tradeup.js','/style.css']){
  assert.equal((await client.request(path)).status,200,path);
 }
 for(const path of ['/README.md','/package.json','/server.js','/data/catalog.json','/dist/CounterS.html']){
  assert.equal((await client.request(path)).status,404,path);
 }
 assert.equal((await client.post('/api/analyze',{inventory:[],prices:{}})).status,404);
});

test('browser proof gates protected requests, rejects replay and expires',async t=>{
 let calls=0;
 const client=await listen(t,async(url,options)=>{
  calls++;
  const address=new URL(url);
  assert.equal(address.origin,'https://steamcommunity.com');
  assert.equal(address.pathname,'/market/priceoverview/');
  assert.equal(address.searchParams.get('market_hash_name'),fixtureName);
  assert.equal(options.redirect,'error');
  return Response.json({success:true,lowest_price:'$1.23'});
 });
 assert.equal((await client.authenticated(pricePath)).status,428);
 const missingBrowserMetadata=await client.request('/api/challenge');
 assert.notEqual(missingBrowserMetadata.status,200);
 const denied=await client.request(pricePath,{headers:{...browserHeaders,'Sec-Fetch-Site':'cross-site'}});
 assert.ok([403,428].includes(denied.status));
 assert.equal(calls,0);

 const proof=await verifyBrowser(client);
 assert.deepEqual((await client.authenticated('/api/challenge')).json(),{ready:true,remainingMs:900_000});
 assert.equal((await client.post('/api/challenge',proof)).status,403);
 assert.equal((await client.post('/api/prices/cached',{names:[fixtureName]},{Origin:'https://other.example'})).status,403);
 const quoted=await client.authenticated(pricePath);
 assert.equal(quoted.status,200);
 assert.equal(quoted.json().price,1.23);
 assert.equal(quoted.json().source,'steam-lowest-listing');
 assert.equal(calls,1);

 client.advance(13*60_000);
 assert.deepEqual((await client.authenticated('/api/challenge')).json(),{ready:true,remainingMs:120_000});
 client.advance(120_001);
 assert.equal((await client.authenticated(pricePath)).status,428);
 assert.equal(calls,1);
});

test('hosted inventory limit uses the local peer and resets after one minute',async t=>{
 let calls=0;
 const client=await listen(t,async(url,options)=>{
  calls++;
  const address=new URL(url);
  assert.equal(address.origin,'https://steamcommunity.com');
  assert.equal(address.pathname,'/inventory/'+fixtureSteamId+'/730/2');
  assert.equal(options.redirect,'error');
  return Response.json({
   success:1,
   assets:[{appid:730,contextid:'2',assetid:'250',classid:'81',instanceid:'5'}],
   descriptions:[{classid:'81',instanceid:'5',market_hash_name:fixtureName}],
   asset_properties:[{assetid:'250',asset_properties:[{propertyid:2,float_value:'0.032511178404092789'}]}],
  });
 });
 await verifyBrowser(client);
 for(let i=0;i<4;i++){
  const loaded=await client.authenticated(inventoryPath);
  assert.equal(loaded.status,200);
  assert.equal(loaded.json().inventory[0].float,.032511178404092789);
  client.advance(2_001);
 }
 const blocked=await client.request(inventoryPath,{headers:{...browserHeaders,'X-Forwarded-For':'192.0.2.23'}});
 assert.equal(blocked.status,429);
 assert.ok(Number(blocked.headers['retry-after'])>0);
 assert.equal(calls,4);
 client.advance(60_001);
 assert.equal((await client.authenticated(inventoryPath)).status,200);
 assert.equal(calls,5);
});

test('hosted quote and thumbnail routes keep vendor requests fixed and reject unsupported data',async t=>{
 const vendors=[];
 const png=Buffer.from([137,80,78,71,13,10,26,10,1,2,3]);
 const client=await listen(t,async(url,options)=>{
  const address=new URL(url);
  vendors.push(address.href);
  assert.equal(options.credentials,'omit');
  assert.equal(options.redirect,'error');
  assert.equal(options.body,undefined);
  if(address.href==='https://csroi.com/pricing.json')return Response.json({
   [fixtureName]:{steam:{last_24h:2.5}},
  });
  assert.equal(address.origin,'https://community.akamai.steamstatic.com');
  assert.match(address.pathname,/^\/economy\/image\/[A-Za-z0-9_-]+$/);
  return new Response(png,{headers:{'Content-Type':'image/png','Cache-Control':'public,max-age=3600'}});
 });
 const catalog=(await client.request('/api/catalog')).json();
 const skin=catalog.find(item=>item.name==='AK-47 | Uncharted');
 assert.ok(skin?.image);
 const imagePath='/api/skin-image?id='+encodeURIComponent(skin.id);
 const nativeImageHeaders=browserHeaders;
 assert.equal((await client.request(imagePath,{headers:nativeImageHeaders})).status,428);
 assert.deepEqual(vendors,[]);

 await verifyBrowser(client);
 assert.equal((await client.post('/api/prices/csroi',{names:[fixtureName]},{'Content-Type':'text/plain'})).status,415);
 assert.equal((await client.post('/api/prices/csroi',{names:['Unsupported fixture']})).status,400);
 const invalid=await client.request('/api/prices/csroi',{method:'POST',body:'{',headers:{
  ...browserHeaders,Origin:origin,'Content-Type':'application/json',
 }});
 assert.equal(invalid.status,400);
 const oversized=await client.request('/api/prices/csroi',{method:'POST',headers:{
  ...browserHeaders,Origin:origin,'Content-Type':'application/json','Content-Length':'1048577',
 }});
 assert.equal(oversized.status,413);
 assert.equal((await client.request('/api/skin-image?id=unsupported',{headers:nativeImageHeaders})).status,404);
 assert.deepEqual(vendors,[]);

 const bulk=await client.post('/api/prices/csroi',{names:[fixtureName,fixtureName]});
 assert.equal(bulk.status,200);
 assert.deepEqual(Object.keys(bulk.json().quotes),[fixtureName]);
 assert.equal(bulk.json().quotes[fixtureName].source,'csroi-estimate');
 assert.equal(bulk.json().quotes[fixtureName].price,2.5);
 const image=await client.request(imagePath,{headers:nativeImageHeaders});
 assert.equal(image.status,200);
 assert.equal(image.headers['content-type'],'image/png');
 assert.deepEqual(image.bytes,png);
 assert.deepEqual(vendors,['https://csroi.com/pricing.json',skin.image]);
});

test('a failed hosted CSROI download is backstopped for one minute before a retry',async t=>{
 let downloads=0;
 const client=await listen(t,async(url)=>{
  assert.equal(String(url),'https://csroi.com/pricing.json');
  downloads++;
  if(downloads===1)return new Response(null,{status:503});
  return Response.json({[fixtureName]:{steam:{last_24h:2.5}}});
 });
 await verifyBrowser(client);
 const query=()=>client.post('/api/prices/csroi',{names:[fixtureName]});
 assert.equal((await query()).status,502);
 assert.equal(downloads,1);
 client.advance(59_999);
 const waiting=await query();
 assert.equal(waiting.status,429);
 assert.ok(Number(waiting.headers['retry-after'])>0);
 assert.equal(downloads,1);

 client.advance(1);
 const recovered=await query();
 assert.equal(recovered.status,200);
 assert.equal(recovered.json().quotes[fixtureName].price,2.5);
 assert.equal((await query()).status,200);
 assert.equal(downloads,2);
});

test('hosted same-origin requests tolerate browser metadata variations without weakening guards',async t=>{
 const client=await listen(t);
 const userAgent='Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0';
 const markers={'X-CounterS':'1','X-CounterS-Page':'b'.repeat(32)};
 const sameOrigin={...markers,'Sec-Fetch-Site':'same-origin'};
 function get(path,headers){
  return client.request(path,{userAgent,headers});
 }
 function post(path,data,headers){
  return client.request(path,{userAgent,method:'POST',body:JSON.stringify(data),headers:{
   'Content-Type':'application/json',...headers,
  }});
 }

 const start=await get('/api/challenge',sameOrigin);
 assert.equal(start.status,200);
 const proof=fixtureProof(start.json().challenge);
 const confirmed=await post('/api/challenge',proof,{...sameOrigin,Origin:'null'});
 assert.equal(confirmed.status,200,'A null Origin carries same-origin fetch metadata.');
 assert.equal(confirmed.json().ready,true);

 for(const headers of [
  {...sameOrigin,Origin:origin},
  {...sameOrigin,Origin:'null'},
  {...markers,Origin:origin},
 ]){
  const result=await post('/api/prices/cached',{names:[fixtureName]},headers);
  assert.equal(result.status,200);
  assert.deepEqual(result.json(),{});
 }
 const legacySameOrigin=await get('/api/challenge',{...markers,Referer:origin+'/'});
 assert.equal(legacySameOrigin.status,200);
 assert.equal(legacySameOrigin.json().ready,true);

 for(const headers of [
  {...sameOrigin,Origin:origin,'Sec-Fetch-Site':'cross-site'},
  {...sameOrigin,Origin:'https://other.example'},
  {...sameOrigin,Origin:origin,Referer:'https://other.example/'},
  {...markers,Origin:'null',Referer:origin+'/'},
  {...markers,Referer:origin+'/'},
  {'X-CounterS-Page':markers['X-CounterS-Page'],'Sec-Fetch-Site':'same-origin',Origin:origin},
  {'X-CounterS':'1','Sec-Fetch-Site':'same-origin',Origin:origin},
 ]){
  assert.equal((await post('/api/prices/cached',{names:[fixtureName]},headers)).status,403);
 }
 assert.equal((await get('/api/challenge',{...markers,Referer:'https://other.example/'})).status,403);
 assert.equal((await get('/api/challenge',{...markers,Referer:'https://counters.example.other.example/'})).status,403);
});

const productionOrigin='https://counters-cs2.onrender.com';
const calculatorOrigin='https://counters-tradeups.onrender.com';
const calculatorMetadata={Origin:calculatorOrigin,'Sec-Fetch-Site':'cross-site','Sec-Fetch-Mode':'cors',Referer:calculatorOrigin+'/'};
const calculatorHeaders={...calculatorMetadata,'X-CounterS':'1','X-CounterS-Page':'c'.repeat(32)};

function assertCalculatorCors(response){
 assert.equal(response.headers['access-control-allow-origin'],calculatorOrigin);
 assert.equal(response.headers['access-control-allow-credentials'],undefined);
 const vary=response.headers.vary.toLowerCase().split(',').map(value=>value.trim());
 assert.ok(vary.includes('origin'));
}

function preflight(client,path,method,headers={}){
 return client.request(path,{method:'OPTIONS',headers:{
  ...calculatorMetadata,'Access-Control-Request-Method':method,
  'Access-Control-Request-Headers':'x-counters, x-counters-page'+(method==='POST'?', content-type':''),
  ...headers,
 }});
}

test('only the production calculator origin can preflight the exact supported live API methods',async t=>{
 let vendorCalls=0;
 const client=await listen(t,async()=>{vendorCalls++;assert.fail('A preflight contacted a vendor.');},{serverOrigin:productionOrigin});
 for(const [path,method] of [
  ['/api/challenge','GET'],['/api/challenge','POST'],[inventoryPath,'GET'],[pricePath,'GET'],
  ['/api/prices/cached','POST'],['/api/prices/csroi','POST'],['/api/skin-image?id=skin-a7838b4ba71f','GET'],
 ]){
  const response=await preflight(client,path,method);
  assert.equal(response.status,204,path);
  assert.equal(response.text,'');
  assertCalculatorCors(response);
  assert.equal(response.headers['access-control-allow-methods'],method);
  assert.deepEqual(response.headers['access-control-allow-headers'].toLowerCase().split(',').map(value=>value.trim()).sort(),
   ['content-type','x-counters','x-counters-page']);
  assert.equal(response.headers['access-control-max-age'],'600');
  const vary=response.headers.vary.toLowerCase();
  assert.ok(vary.includes('access-control-request-method'));
  assert.ok(vary.includes('access-control-request-headers'));
 }
 for(const [path,method,headers] of [
  [pricePath,'POST',{}],[pricePath,'DELETE',{}],
  ['/','GET',{}],['/api/catalog','GET',{}],['/api/health','GET',{}],['/api/analyze','POST',{}],
  [pricePath,'GET',{'Access-Control-Request-Headers':'x-counters, x-unapproved'}],
  [pricePath,'GET',{Origin:'https://counters-tradeups-other.onrender.com'}],
  [pricePath,'GET',{Origin:'https://counters-tradeups.onrender.com.example'}],
  [pricePath,'GET',{Origin:'http://counters-tradeups.onrender.com'}],
  [pricePath,'GET',{Origin:'null'}],
  [pricePath,'GET',{'Sec-Fetch-Mode':'navigate'}],
  [pricePath,'GET',{Referer:'https://other.example/'}],
 ]){
  const denied=await preflight(client,path,method,headers);
  assert.equal(denied.status,403,path+' '+JSON.stringify(headers));
  assert.equal(denied.headers['access-control-allow-origin'],undefined);
 }
 const otherBackend=await listen(t);
 assert.equal((await preflight(otherBackend,pricePath,'GET')).status,403);
 assert.equal(vendorCalls,0);
});

test('cross-origin calculator requests still require marker, page, browser proof and valid metadata',async t=>{
 const png=Buffer.from([137,80,78,71,13,10,26,10,1,2,3]);
 const vendorPaths=[];
 const client=await listen(t,async(url,options)=>{
  const address=new URL(url);
  vendorPaths.push(address.pathname);
  assert.equal(options.credentials,'omit');
  assert.equal(options.redirect,'error');
  if(address.origin==='https://steamcommunity.com'&&address.pathname==='/market/priceoverview/'){
   return Response.json({success:true,lowest_price:'$1.23'});
  }
  if(address.origin==='https://steamcommunity.com'&&address.pathname.startsWith('/inventory/')){
   return Response.json({}, {status:429,headers:{'Retry-After':'60'}});
  }
  if(address.origin==='https://community.akamai.steamstatic.com'&&address.pathname.startsWith('/economy/image/')){
   return new Response(png,{headers:{'Content-Type':'image/png'}});
  }
  assert.fail('Unexpected vendor request.');
 },{serverOrigin:productionOrigin});
 const get=(path,overrides={})=>client.request(path,{headers:{...calculatorHeaders,...overrides}});
 const post=(path,data)=>client.request(path,{method:'POST',body:JSON.stringify(data),headers:{
  ...calculatorHeaders,'Content-Type':'application/json',
 }});

 const missingMarker=await client.request(pricePath,{headers:calculatorMetadata});
 assert.equal(missingMarker.status,403);
 const missingPage=await client.request(pricePath,{headers:{...calculatorMetadata,'X-CounterS':'1'}});
 assert.equal(missingPage.status,403);
 const unverified=await get(pricePath);
 assert.equal(unverified.status,428);
 assertCalculatorCors(unverified);
 assert.equal(unverified.headers['access-control-expose-headers'],'Retry-After');
 for(const overrides of [
  {Origin:'https://other.example'}, {Origin:'null'}, {'Sec-Fetch-Site':'same-origin'},
  {'Sec-Fetch-Mode':'no-cors'}, {Referer:'https://other.example/'},
 ]){
  const denied=await get(pricePath,overrides);
  assert.equal(denied.status,403);
  assert.equal(denied.headers['access-control-allow-origin'],undefined);
 }
 assert.equal(vendorPaths.length,0);

 const challenge=await get('/api/challenge');
 assert.equal(challenge.status,200);
 assertCalculatorCors(challenge);
 const proof=fixtureProof(challenge.json().challenge);
 const verified=await post('/api/challenge',proof);
 assert.equal(verified.status,200);
 assert.deepEqual(verified.json(),{ready:true,remainingMs:900_000});
 assertCalculatorCors(verified);
 assert.equal((await post('/api/challenge',proof)).status,403);

 const quote=await get(pricePath,{'Sec-Fetch-Site':'same-site'});
 assert.equal(quote.status,200);
 assertCalculatorCors(quote);
 assert.equal(quote.json().price,1.23);
 const cached=await post('/api/prices/cached',{names:[fixtureName]});
 assert.equal(cached.status,200);
 assertCalculatorCors(cached);
 assert.equal(cached.json()[fixtureName].price,1.23);
 const image=await get('/api/skin-image?id=skin-a7838b4ba71f');
 assert.equal(image.status,200);
 assertCalculatorCors(image);
 assert.deepEqual(image.bytes,png);

 const throttled=await get(inventoryPath);
 assert.equal(throttled.status,429);
 assertCalculatorCors(throttled);
 assert.ok(Number(throttled.headers['retry-after'])>0);
 assert.equal(throttled.headers['access-control-expose-headers'],'Retry-After');
 assert.equal((await get(pricePath,{'X-CounterS-Page':'d'.repeat(32)})).status,428);
 assert.equal(vendorPaths.length,3);
});
