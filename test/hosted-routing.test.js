import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import http from 'node:http';
import {test} from 'node:test';
import {createHostedServer} from '../hosted-server.js';

const origin='https://counters.example';
const userAgent='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const fixtureSteamId='76561198000000000';
const inventoryPath='/api/inventory?steamId='+fixtureSteamId+'&format=workspace';
const shinobu='/api/skin-image?id=skin-a7838b4ba71f';
const pageOne='a'.repeat(32);
const pageTwo='b'.repeat(32);
const [firstHop,secondHop,sharedHop]=['192.0.2.10','198.51.100.10','203.0.113.10'];
const png=Buffer.from([137,80,78,71,13,10,26,10,1,2,3]);

function fixtureProof(challenge){
 for(let nonce=0;nonce<100_000;nonce++){
  const hash=createHash('sha256').update(challenge+':'+nonce).digest();
  if(hash.readUInt16BE(0)<16)return {challenge,nonce};
 }
 assert.fail('No valid proof for local fixture.');
}

test('hosted proof survives ingress address changes while inventory limits still share the ingress IP',async t=>{
 let time=Date.parse('2026-12-14T12:00:00Z');
 let thumbnailRequests=0,inventoryRequests=0;
 const server=createHostedServer({origin,render:true,now:()=>time,async fetchImpl(url,options){
  const target=new URL(url);
  assert.equal(options.credentials,'omit');
  assert.equal(options.redirect,'error');
  if(target.host==='community.akamai.steamstatic.com'){
   thumbnailRequests++;
   assert.match(target.pathname,/^\/economy\/image\/[A-Za-z0-9_-]+$/);
   return new Response(png,{headers:{'Content-Type':'image/png'}});
  }
  inventoryRequests++;
  assert.equal(target.origin,'https://steamcommunity.com');
  assert.equal(target.pathname,'/inventory/'+fixtureSteamId+'/730/2');
  return Response.json({
   success:1,
   assets:[{appid:730,contextid:'2',assetid:'250',classid:'81',instanceid:'5'}],
   descriptions:[{classid:'81',instanceid:'5',market_hash_name:'AK-47 | Uncharted (Factory New)'}],
   asset_properties:[{assetid:'250',asset_properties:[{propertyid:2,float_value:'0.032511178404092789'}]}],
  });
 }});
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 const {port}=server.address();
 t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});

 function request(path,page,hop,body){
  return new Promise((resolve,reject)=>{
   const req=http.request({
    hostname:'127.0.0.1',port,path,method:body?'POST':'GET',
    headers:{Host:new URL(origin).host,'User-Agent':userAgent,'Sec-Fetch-Site':'same-origin',
     'X-CounterS':'1','X-CounterS-Page':page,'X-Forwarded-For':hop,
     ...(body?{Origin:origin,'Content-Type':'application/json'}:{})},
   },async response=>{
    try{
     const chunks=[];
     for await(const chunk of response)chunks.push(chunk);
     const bytes=Buffer.concat(chunks);
     resolve({status:response.statusCode,headers:response.headers,bytes,json:()=>JSON.parse(bytes.toString('utf8'))});
    }catch(error){reject(error);}
   });
   req.on('error',reject);
   req.setTimeout(5_000,()=>req.destroy(Error('Loopback fixture timed out.')));
   req.end(body?JSON.stringify(body):undefined);
  });
 }

 async function verify(page,startHop,finishHop){
  const begin=await request('/api/challenge',page,startHop);
  assert.equal(begin.status,200);
  const {challenge}=begin.json();
  assert.equal(typeof challenge,'string');
  const accepted=await request('/api/challenge',page,finishHop,fixtureProof(challenge));
  assert.equal(accepted.status,200);
  assert.equal(accepted.json().ready,true);
 }

 await verify(pageOne,firstHop,secondHop);
 const image=await request(shinobu,pageOne,sharedHop);
 assert.equal(image.status,200);
 assert.equal(image.headers['content-type'],'image/png');
 assert.deepEqual(image.bytes,png);
 assert.equal(thumbnailRequests,1);
 const otherPage=await request(shinobu,pageTwo,sharedHop);
 assert.equal(otherPage.status,428);
 assert.equal(thumbnailRequests,1);

 await verify(pageTwo,sharedHop,sharedHop);
 for(let i=0;i<4;i++){
  const response=await request(inventoryPath,i%2?pageTwo:pageOne,sharedHop);
  assert.equal(response.status,200);
  assert.equal(response.json().inventory[0].float,.032511178404092789);
  time+=2_001;
 }
 const fifth=await request(inventoryPath,pageTwo,sharedHop);
 assert.equal(fifth.status,429);
 assert.ok(Number(fifth.headers['retry-after'])>0);
 assert.equal(inventoryRequests,4);
});
