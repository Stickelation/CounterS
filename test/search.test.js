import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import http from 'node:http';
import {test} from 'node:test';
import {createHostedServer} from '../hosted-server.js';

const origin='https://counters-cs2.onrender.com';
const host=new URL(origin).host;
const browser='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const crawler='Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const ordinaryAddress='192.0.2.20';
const blocks=JSON.parse(await readFile(new URL('../data/google-crawlers.json',import.meta.url),'utf8'));
const ipv4Block=blocks.find(block=>/^(?:\d{1,3}\.){3}\d{1,3}\/\d+$/.test(block));
assert.ok(ipv4Block,'The crawler fixture needs an IPv4 CIDR.');
const crawlerAddress=ipv4Block.split('/')[0];

async function listen(t){
 let vendorCalls=0;
 const server=createHostedServer({origin,render:true,fetchImpl:async()=>{
  vendorCalls++;
  assert.fail('Search fixture triggered a vendor request.');
 }});
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 const {port}=server.address();
 t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
 function request(path,{method='GET',userAgent=browser,forwardedFor=ordinaryAddress,hostname=host,headers={},body}={}){
  return new Promise((resolve,reject)=>{
   const req=http.request({hostname:'127.0.0.1',port,path,method,headers:{
    Host:hostname,...(userAgent?{'User-Agent':userAgent}:{}),
    ...(forwardedFor?{'X-Forwarded-For':forwardedFor}:{}),...headers,
   }},async response=>{
    try{
     const chunks=[];
     for await(const chunk of response)chunks.push(chunk);
     resolve({status:response.statusCode,headers:response.headers,text:Buffer.concat(chunks).toString('utf8')});
    }catch(error){reject(error);}
   });
   req.on('error',reject);
   req.setTimeout(5_000,()=>req.destroy(Error('Loopback fixture timed out.')));
   req.end(body);
  });
 }
 return {request,vendorCalls:()=>vendorCalls};
}

test('hosted homepage exposes searchable metadata, robots instructions and its canonical sitemap',async t=>{
 const client=await listen(t);
 const page=await client.request('/');
 assert.equal(page.status,200);
 assert.match(page.text,/<title>CS2 Trade Up Calculator \| CounterS<\/title>/i);
 const description=page.text.match(/<meta\b(?=[^>]*\bname="description")(?=[^>]*\bcontent="([^"]+)")[^>]*>/i)?.[1];
 assert.ok(description?.length>=20);
 assert.match(description,/CS2 trade.?up/i);
 const canonical=page.text.match(/<link\b(?=[^>]*\brel="canonical")(?=[^>]*\bhref="([^"]+)")[^>]*>/i)?.[1];
 assert.equal(canonical,'https://counters-tradeups.onrender.com/');

 const robots=await client.request('/robots.txt',{userAgent:''});
 assert.equal(robots.status,200);
 assert.match(robots.headers['content-type'],/text\/plain/i);
 assert.match(robots.text,/^User-agent:\s*\S+/im);
 assert.ok(robots.text.includes('Allow: /api/catalog$'));
 assert.match(robots.text,/^Disallow:\s*\/api\/\s*$/im);
 assert.deepEqual(robots.text.split(/\r?\n/).filter(line=>/^Sitemap:/i.test(line)),['Sitemap: '+canonical+'sitemap.xml']);

 const sitemap=await client.request('/sitemap.xml',{userAgent:''});
 assert.equal(sitemap.status,200);
 assert.match(sitemap.headers['content-type'],/\bxml\b/i);
 assert.deepEqual([...sitemap.text.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match=>match[1]),[canonical]);
 assert.equal(client.vendorCalls(),0);
});

test('verified Googlebot can index and render hosted files while provider routes stay closed',async t=>{
 const client=await listen(t);
 const verified={userAgent:crawler,forwardedFor:ordinaryAddress+', '+crawlerAddress};
 for(const path of ['/','/hosted.js','/app.js','/analysis-worker.js','/tradeup.js','/style.css','/api/catalog']){
  assert.equal((await client.request(path,verified)).status,200,path);
 }
 const protectedHeaders={
  'Sec-Fetch-Site':'same-origin','X-CounterS':'1','X-CounterS-Page':'a'.repeat(32),
 };
 for(const path of [
  '/api/challenge','/api/inventory?steamId=76561198000000000',
  '/api/price?name=AK-47%20%7C%20Uncharted%20%28Factory%20New%29',
  '/api/skin-image?id=skin-a7838b4ba71f',
 ]){
  assert.equal((await client.request(path,{...verified,headers:protectedHeaders})).status,403,path);
 }
 for(const path of ['/api/prices/cached','/api/prices/csroi']){
  assert.equal((await client.request(path,{...verified,method:'POST',body:JSON.stringify({names:[]}),
   headers:{...protectedHeaders,Origin:origin,'Content-Type':'application/json'},
  })).status,403,path);
 }

 const fake={userAgent:crawler,forwardedFor:crawlerAddress+', '+ordinaryAddress};
 assert.equal((await client.request('/',fake)).status,403);
 assert.equal((await client.request('/api/catalog',fake)).status,403);
 assert.equal((await client.request('/',{...verified,hostname:'other.example'})).status,403);
 assert.equal(client.vendorCalls(),0);
});

test('hosted Google ownership verification serves only its exact public file',async t=>{
 const client=await listen(t);
 const filename='googleeefa820c20f90312.html';
 const path='/'+filename;

 const ownership=await client.request(path,{userAgent:''});
 assert.equal(ownership.status,200);
 assert.match(ownership.headers['content-type'],/text\/html/i);
 assert.equal(ownership.text,'google-site-verification: '+filename);
 assert.equal(ownership.headers['x-robots-tag'],'noindex');

 const head=await client.request(path,{method:'HEAD',userAgent:''});
 assert.equal(head.status,200);
 assert.equal(head.text,'');
 assert.equal(head.headers['x-robots-tag'],'noindex');

 assert.equal((await client.request(path,{method:'POST'})).status,405);
 assert.equal((await client.request('/google0000000000000000.html')).status,404);
 assert.equal(client.vendorCalls(),0);
});

test('Google Inspection Tool can render through the Render ingress using its crawler address',async t=>{
 const client=await listen(t);
 const verified={
  userAgent:'Mozilla/5.0 (compatible; Google-InspectionTool/1.0;)',
  forwardedFor:ordinaryAddress,
  headers:{'CF-Connecting-IP':crawlerAddress},
 };
 assert.equal((await client.request('/',verified)).status,200);
 assert.equal((await client.request('/api/catalog',verified)).status,200);
 const protectedRequest={
  ...verified,
  headers:{...verified.headers,'Sec-Fetch-Site':'same-origin','X-CounterS':'1','X-CounterS-Page':'a'.repeat(32)},
 };
 assert.equal((await client.request('/api/inventory?steamId=76561198000000000',protectedRequest)).status,403);

 const spoofedForwardedAddress={
  ...verified,forwardedFor:crawlerAddress+', '+ordinaryAddress,
  headers:{'CF-Connecting-IP':'198.51.100.10'},
 };
 assert.equal((await client.request('/',spoofedForwardedAddress)).status,403);
 const malformedAddress={
  ...verified,headers:{'CF-Connecting-IP':crawlerAddress+', '+ordinaryAddress},
 };
 assert.equal((await client.request('/',malformedAddress)).status,403);
 assert.equal(client.vendorCalls(),0);
});
