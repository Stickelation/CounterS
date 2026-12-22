import {limitedFetch} from './lib/limited-fetch.js';
import http from 'node:http';
import {BlockList,isIP} from 'node:net';
import {createHash,randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createLowestListingProvider} from './lib/steam-prices.js';
import {createCsroiPriceProvider} from './lib/csroi-prices.js';
import {createWeaponSkinLookup,importSteamFloats} from './lib/inventory-import.js';
import {createSteamInventoryProvider} from './lib/steam-inventory.js';
import {createSteamSkinImageProvider} from './lib/steam-skin-images.js';

const read=path=>readFile(new URL(path,import.meta.url),'utf8');
const catalog=JSON.parse(await read('./data/catalog.json'));
const skinForName=createWeaponSkinLookup(catalog);
const skinIds=new Set(catalog.map(s=>s.id));
const names=new Set();
for(const skin of catalog)for(const prefix of ['','StatTrak™ ','Souvenir ']){
 for(const wear of ['Factory New','Minimal Wear','Field-Tested','Well-Worn','Battle-Scarred']){
  names.add(prefix+skin.name+' ('+wear+')');
 }
}
const home='https://counters-cs2.onrender.com/';
const calculatorOrigin='https://counters-tradeups.onrender.com';
const googleNetworks=new BlockList();
for(const range of JSON.parse(await read('./data/google-crawlers.json'))){
 const [address,prefix]=range.split('/');
 googleNetworks.addSubnet(address,Number(prefix),isIP(address)===6?'ipv6':'ipv4');
}
// Public Search Console ownership file. Never reflect arbitrary filenames.
const verificationFile='googleeefa820c20f90312.html';
const files=new Map([
 ['/'+verificationFile,['text/html','google-site-verification: '+verificationFile]],
 ['/robots.txt',['text/plain','User-agent: *\nAllow: /\nAllow: /api/catalog$\nDisallow: /api/\nSitemap: '+calculatorOrigin+'/sitemap.xml\n']],
 ['/sitemap.xml',['application/xml','<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>'+calculatorOrigin+'/</loc></url></urlset>']],
 ['/',['text/html',(await read('./public/index.template.html')).replace('<title>CounterS</title>',
  '<title>CS2 Trade Up Calculator | CounterS</title>\n'+
  '  <meta name="description" content="Compare CS2 trade-up contracts using your Steam inventory. Check exact floats, outcome odds, expected profit and ROI with Steam prices or CSROI estimates.">\n'+
  '  <link rel="canonical" href="'+calculatorOrigin+'/">')
 .replace('src="/app.js"','src="/hosted.js"')]],
 ['/api/catalog',['application/json',JSON.stringify(catalog)]],
 ['/style.css',['text/css',await read('./public/style.css')]],
 ['/tradeup.js',['text/javascript',await read('./lib/tradeup.js')]],
]);
for(const file of ['app.js','hosted.js','analysis-worker.js']){
 files.set('/'+file,['text/javascript',await read('./public/'+file)]);
}
import {gzipSync} from 'node:zlib';
const compressed=new Map(Array.from(files,([path,[,data]])=>[path,gzipSync(data)]));
const security={
 'Content-Security-Policy':"default-src 'none'; script-src 'self'; worker-src 'self'; connect-src 'self'; img-src 'self' blob:; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
 'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer',
 'Cross-Origin-Resource-Policy':'same-origin','Cross-Origin-Opener-Policy':'same-origin',
 'Permissions-Policy':'camera=(), microphone=(), geolocation=(), payment=()',
 'Strict-Transport-Security':'max-age=31536000','Cache-Control':'no-store',
};
const routes=new Map([
 ['/api/challenge',['GET','POST']],['/api/skin-image',['GET']],['/api/inventory',['GET']],
 ['/api/price',['GET']],['/api/prices/cached',['POST']],['/api/prices/csroi',['POST']]
]);
// This exception applies only to the two production hosts and live routes.
// The static app serves its own catalog, assets and analysis worker.
const allowedHeaders=['Content-Type','X-CounterS','X-CounterS-Page'];
function allowCalculator(req,res,origin,path){
 const preflight=req.method==='OPTIONS';
 const methods=routes.get(path);
 if(methods)res.setHeader('Vary','Origin');
 if(!methods||origin+'/'!==home||req.headers.origin!==calculatorOrigin){
  if(preflight)reject(403,'Unsupported preflight.');
  return false;
 }
 const {'sec-fetch-site':site,'sec-fetch-mode':mode,referer}=req.headers;
 if(site!==undefined&&site!=='cross-site'&&site!=='same-site')reject(403,'Invalid site.');
 if(mode!==undefined&&mode!=='cors')reject(403,'Invalid request mode.');
 if(referer!==undefined){
  let source;
  try{source=new URL(referer).origin;}catch{reject(403,'Invalid referrer.');}
  if(source!==calculatorOrigin)reject(403,'Invalid referrer.');
 }
 if(preflight){
  const method=req.headers['access-control-request-method'];
  const requested=req.headers['access-control-request-headers'];
  if(!methods.includes(method)||requested!==undefined&&requested.split(',').some(
   name=>!allowedHeaders.some(header=>header.toLowerCase()===name.trim().toLowerCase())
  ))reject(403,'Unsupported preflight.');
  res.setHeader('Vary','Origin, Access-Control-Request-Method, Access-Control-Request-Headers');
  res.setHeader('Access-Control-Allow-Methods',method);
  res.setHeader('Access-Control-Allow-Headers',allowedHeaders.join(', '));
  res.setHeader('Access-Control-Max-Age','600');
 }else{
  if(!methods.includes(req.method))reject(405,'Method not allowed.');
  if(req.headers['x-counters']!=='1')reject(403,'Invalid request marker.');
  res.setHeader('Access-Control-Expose-Headers','Retry-After');
 }
 res.setHeader('Access-Control-Allow-Origin',calculatorOrigin);
 return true;
}

// Privacy settings can suppress Origin on same-origin POSTs. Require
// independent browser evidence and always reject contradictory headers.
function isSiteRequest(req,origin){
 const {origin:source,referer,'sec-fetch-site':site}=req.headers;
 if(req.headers['x-counters']!=='1')return false;
 if(site!==undefined&&site!=='same-origin')return false;
 if(source!==undefined&&source!=='null'&&source!==origin)return false;
 if(referer!==undefined){
  try{if(new URL(referer).origin!==origin)return false;}
  catch{return false;}
 }
 if(site==='same-origin'||source===origin)return true;
 return req.method==='GET'&&source===undefined&&referer!==undefined;
}

function reject(status,message){
 throw Object.assign(new Error(message),{publicStatus:status});
}
async function jsonBody(req,limit){
 if(req.headers['content-type']?.split(';')[0].trim()!=='application/json'||req.headers['content-encoding'])reject(415,'Expected JSON.');
 if(Number(req.headers['content-length'])>limit)reject(413,'Request too large.');
 const chunks=[];
 let n=0;
 for await(const chunk of req.iterator({destroyOnReturn:false})){
  n+=chunk.length;
  if(n>limit)reject(413,'Request too large.');
  chunks.push(chunk);
 }
 try{return JSON.parse(Buffer.concat(chunks).toString());}
 catch{reject(400,'Invalid JSON.');}
}
function take(bucket,key,limit,time){
 if(!bucket[key]||bucket[key].end<=time)bucket[key]={end:time+60000,count:0};
 if(++bucket[key].count>limit)reject(429,'Too many requests. Try again in a minute.');
}
function trim(map,max){
 if(map.size>=max)map.delete(map.keys().next().value);
}
export function createHostedServer({origin='https://counters.onrender.com',fetchImpl=fetch,now=Date.now,render=false}={}){
 const host=new URL(origin).host;
 const pages=new Map(),clients=new Map(),quotes=new Map(),globalLimits={};
 const active={};
 let sweep=0;
 const quoteCache={
  get(name,age=86400000){
   const q=quotes.get(name);
   if(q&&now()-q.cachedAt<age)return q;
  },
  record(name,q){trim(quotes,5000);quotes.set(name,q);}
 };
 const upstream=limitedFetch(fetchImpl);
 const inventory=createSteamInventoryProvider(catalog,{fetchImpl:upstream,now});
 const price=createLowestListingProvider({fetchImpl:upstream,now,quoteCache});
 let retrySnapshotAt=0;
 const snapshotProvider=createCsroiPriceProvider({fetchImpl,now,supportsName:n=>names.has(n)});
 async function bulk(list){
  const delay=retrySnapshotAt-now();
  if(delay>0)throw Object.assign(Error('Snapshot unavailable.'),{status:429,retryAfter:delay/1000});
  try{return await snapshotProvider(list);}
  catch(error){retrySnapshotAt=now()+60000;throw error;}
 }
 const image=createSteamSkinImageProvider(catalog,{fetchImpl,now});
 async function run(key,max,fn){
  if((active[key]??0)>=max)reject(429,'Service busy. Try again in a minute.');
  active[key]=(active[key]??0)+1;
  try{return await fn();}finally{active[key]--;}
 }
 const server=http.createServer({requestTimeout:15000,headersTimeout:10000,maxHeaderSize:8192},async(req,res)=>{
  for(const [key,value] of Object.entries(security))res.setHeader(key,value);
  const send=(status,data)=>{
   res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
   res.end(JSON.stringify(data));
  };
  try{
   if(req.url==='/api/health'&&req.method==='GET')return send(200,{ok:true,catalog:catalog.length});
   if(req.headers.host!==host||!req.url.startsWith('/')||req.url.startsWith('//')||req.url.includes('\\'))reject(403,'Invalid host.');
   if(req.url.length>1200)reject(414,'URL too long.');
   const url=new URL(req.url,origin),path=url.pathname,time=now();
   const ua=req.headers['user-agent']??'';
   // Only the managed deployment uses the last address added by its ingress.
   const ip=render?req.headers['x-forwarded-for']?.split(',').at(-1).trim():req.socket.remoteAddress;
   if(!isIP(ip))reject(403,'Missing client address.');
   const calculator=allowCalculator(req,res,origin,path);
   take(globalLimits,'all',6000,time);
   if(time>=sweep){
    sweep=time+60000;
    for(const [key,page] of pages)if(Math.max(page.until,page.expires)<=time)pages.delete(key);
    for(const [address,state] of clients)if(state.last+900000<=time)clients.delete(address);
   }
   if(!clients.has(ip)){
    trim(clients,4096);
    clients.set(ip,{limits:{},until:0});
   }
   const peer=clients.get(ip);
   peer.last=time;
   take(peer.limits,'all',600,time);
   const google=/\b(?:Googlebot|Google-InspectionTool)\b/i.test(ua);
   const discovery=path==='/'+verificationFile||path==='/robots.txt'||path==='/sitemap.xml';
   if(!discovery&&(!ua||google||/bot\b|crawler|spider|headlesschrome|wget|curl\/|python-requests|scrapy/i.test(ua))){
    // Only a hint for public assets. Keep quotas and live API checks on the original address.
    const crawlerIp=render?(req.headers['cf-connecting-ip']??ip):ip;
    const family=isIP(crawlerIp);
    if(!google||!files.has(path)||!family||!googleNetworks.check(crawlerIp,family===6?'ipv6':'ipv4')){
     reject(403,'Use a browser to open CounterS.');
    }
   }
   if(calculator&&req.method==='OPTIONS'){res.writeHead(204);return res.end();}
   if(path==='/'+verificationFile){
    if(origin+'/'!==home)reject(404,'Not found.');
    res.setHeader('X-Robots-Tag','noindex');
   }
   if(files.has(path)){
    if(req.method!=='GET'&&req.method!=='HEAD')reject(405,'Method not allowed.');
    const [type,data]=files.get(path);
    if(path==='/api/catalog')take(peer.limits,'catalog',15,time);
    const gzip=/\bgzip\b/.test(req.headers['accept-encoding']??'');
    if(gzip)res.setHeader('Content-Encoding','gzip');
    res.writeHead(200,{'Content-Type':type+'; charset=utf-8','Cache-Control':'private, no-cache','Vary':'Accept-Encoding'});
    return res.end(gzip?compressed.get(path):data);
   }
   if(!routes.has(path))reject(404,'Not found.');
   if(!routes.get(path).includes(req.method))reject(405,'Method not allowed.');
   if(!calculator&&!isSiteRequest(req,origin)){
    const step=path==='/api/challenge'?'Browser verification':path==='/api/inventory'?'Inventory request':'Live request';
    reject(403,step+' blocked by CounterS before contacting the provider. Reload the page and try again.');
   }
   // Render can forward parallel requests through different addresses.
   // Keep verification per document and enforce address quotas independently.
   const pageId=req.headers['x-counters-page'];
   if(!/^[a-f0-9]{32}$/.test(pageId??''))reject(403,'Reload CounterS to verify this page.');
   let client=pages.get(pageId);
   if(path==='/api/challenge'){
    take(peer.limits,'challenge',30,time);
    take(globalLimits,'challenge',600,time);
    if(!client){
     if(req.method!=='GET')reject(403,'Browser check failed.');
     if(pages.size>=4096)reject(429,'Service busy. Try again in a minute.');
     client={limits:{},until:0,expires:0};
     pages.set(pageId,client);
    }
    take(client.limits,'challenge',30,time);
    if(req.method==='GET'){
     if(client.until>time+10000)return send(200,{ready:true,remainingMs:client.until-time});
     if(!client.puzzle||client.expires<=time){
      client.puzzle=randomBytes(16).toString('hex');
      client.expires=time+90000;
     }
     return send(200,{challenge:client.puzzle});
    }
    const {challenge,nonce}=await jsonBody(req,512)??{};
    if(!client.puzzle||challenge!==client.puzzle||client.expires<=now()||
      !Number.isSafeInteger(nonce)||nonce<0||nonce>=1000000||
      createHash('sha256').update(challenge+':'+nonce).digest().readUInt16BE()>=16)reject(403,'Browser check failed.');
    client.puzzle=null;
    client.until=now()+900000;
    return send(200,{ready:true,remainingMs:900000});
   }
   if(!client||client.until<=time)reject(428,'Browser check required.');
   if(path==='/api/skin-image'){
    const id=url.searchParams.get('id');
    if(!skinIds.has(id))reject(404,'Unsupported image.');
    take(peer.limits,'image',180,time);
    take(client.limits,'image',180,time);
    take(globalLimits,'image',600,time);
    const result=await run('image',24,()=>image(id));
    res.writeHead(200,{'Content-Type':'image/png','Content-Length':result.body.length,'Cache-Control':result.cacheControl});
    return res.end(result.body);
   }
   if(path==='/api/inventory'){
    const id=url.searchParams.get('steamId');
    if(!/^\d{17}$/.test(id??''))reject(400,'Enter a 17-digit SteamID64.');
    take(peer.limits,'inventory',4,time);
    take(client.limits,'inventory',4,time);
    take(globalLimits,'inventory',20,time);
    const snapshot=await run('inventory',3,()=>inventory(id));
    if(url.searchParams.get('format')==='workspace'){
     try{return send(200,importSteamFloats(snapshot,catalog,{publicInventory:true}));}
     catch{reject(400,'No supported skins with valid floats or inventory too large.');}
    }
    return send(200,{items:snapshot.inventory.map(({assetId,market_hash_name:name,float})=>({
     assetId,skinId:skinForName(name).id,name,float,stattrak:name.startsWith('StatTrak™ '),souvenir:name.startsWith('Souvenir ')
    }))});
   }
   if(path==='/api/price'){
    const name=url.searchParams.get('name');
    if(!names.has(name))reject(400,'Unsupported listing.');
    take(peer.limits,'price',60,time);
    take(client.limits,'price',60,time);
    take(globalLimits,'price',240,time);
    return send(200,await run('price',5,()=>price(name)));
   }
   take(peer.limits,'batch',12,time);
   take(client.limits,'batch',12,time);
   take(globalLimits,'batch',120,time);
   return await run('batch',6,async()=>{
    const list=(await jsonBody(req,1024*1024))?.names;
    if(!Array.isArray(list)||list.length>15000||list.some(n=>typeof n!=='string'||!names.has(n)))reject(400,'Invalid listing names.');
    const unique=[...new Set(list)];
    if(path==='/api/prices/csroi')return send(200,await bulk(unique));
    return send(200,Object.fromEntries(unique.map(n=>[n,quoteCache.get(n)]).filter(([,q])=>q)));
   });
  }catch(error){
   if(res.headersSent||res.destroyed)return res.destroy();
   const status=error.invalidImage?422:error.publicStatus??([403,404,429,502].includes(error.status)?error.status:502);
   if(status===429)res.setHeader('Retry-After',String(Math.ceil(error.retryAfter||60)));
   if(!req.complete)res.setHeader('Connection','close');
   send(status,{error:error.publicStatus?error.message:status===429?'Rate limited. Please wait before retrying.':
    status===403?'Inventory unavailable or private.':status===404?'Listing unavailable.':'Market service unavailable.'});
  }
 });
 server.maxConnections=128;
 if(render)server.keepAliveTimeout=120000;
 server.maxRequestsPerSocket=100;
 server.setTimeout(45000);
 return server;
}
