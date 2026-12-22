// Public deployments query fixed routes only. Inventory analysis stays in the tab.
const routes=new Map([
 ['/api/inventory','GET'],['/api/price','GET'],
 ['/api/prices/cached','POST'],['/api/prices/csroi','POST'],
]);
// The CDN serves the calculator and catalog even when the API is asleep.
const staticSite=globalThis.location?.origin==='https://counters-tradeups.onrender.com';
const apiOrigin=staticSite?'https://counters-cs2.onrender.com':'';
const liveMode=staticSite?'cors':'same-origin';
const pageId=Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
const browserHeaders={'X-CounterS':'1','X-CounterS-Page':pageId};
let catalog,worker,calculating=false,verifiedUntil=0,verification;

async function request(path,{method='GET',body,signal}={}){
 const headers=path==='/api/catalog'?{}:{...browserHeaders};
 if(method==='POST')headers['Content-Type']='application/json';
 const isCatalog=path==='/api/catalog';
 const url=isCatalog?(staticSite?'/catalog.json':path):apiOrigin+path;
 const response=await fetch(url,{method,body,headers,signal,credentials:'omit',redirect:'error',mode:isCatalog?'same-origin':liveMode,referrerPolicy:'same-origin'});
 if(!response.ok){
  const data=await response.json().catch(()=>null);
  throw Object.assign(Error(data?.error||'Request failed.'),{
   status:response.status,retryAfter:Number(response.headers.get('Retry-After')),
  });
 }
 return response.json();
}

// A cold Render instance can fail the initial CORS preflight. Retry only
// the read-only verification request, never a provider call or an HTTP 429.
async function getChallenge(){
 for(const delay of [0,4000,12000,20000,24000]){
  if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
  try{return await request('/api/challenge');}
  catch(error){
   if(!staticSite||!(error instanceof TypeError))throw error;
  }
 }
 throw Error('Live data service unavailable. Try again shortly.');
}

async function proveBrowser(){
 const prompt=await getChallenge();
 if(prompt.ready===true)return prompt.remainingMs;
 const challenge=prompt.challenge;
 if(typeof challenge!=='string'||!challenge.length||challenge.length>256)throw Error('Invalid browser check.');
 const encoder=new TextEncoder();
 // Bound both outstanding digests and total work. Yield between batches.
 for(let start=0;start<1_000_000;start+=64){
  const hashes=await Promise.all(Array.from({length:64},(_,i)=>
   crypto.subtle.digest('SHA-256',encoder.encode(challenge+':'+(start+i)))));
  const index=hashes.findIndex(hash=>{
   const bytes=new Uint8Array(hash);
   return bytes[0]===0&&bytes[1]<16;
  });
  if(index!==-1){
   const result=await request('/api/challenge',{method:'POST',body:JSON.stringify({challenge,nonce:start+index})});
   if(result.ready===true)return result.remainingMs;
   break;
  }
  await new Promise(resolve=>setTimeout(resolve,0));
 }
 throw Error('Browser check failed. Try again.');
}

async function verify(){
 if(Date.now()<verifiedUntil)return;
 verification??=proveBrowser().then((remaining=900000)=>{verifiedUntil=Date.now()+Math.min(840000,remaining-5000);}).finally(()=>{verification=undefined;});
 await verification;
}

function calculate(body,signal){
 if(calculating)throw Error('A calculation is already in progress.');
 if(!catalog)throw Error('Load the catalog before calculating.');
 if(typeof Worker!=='function')throw Error('This browser does not support local contract calculations.');
 const first=!worker;
 worker??=new Worker('/analysis-worker.js',{type:'module',credentials:'omit'});
 calculating=true;
 return new Promise((resolve,reject)=>{
  function finish(error,result,discard=false){
   signal?.removeEventListener('abort',cancel);
   worker.onmessage=worker.onerror=worker.onmessageerror=null;
   if(discard){worker.terminate();worker=undefined;}
   calculating=false;
   if(error)reject(error);else resolve(result);
  }
  function cancel(){finish(signal.reason||new DOMException('Cancelled','AbortError'),undefined,true);}
  worker.onerror=worker.onmessageerror=()=>finish(Error('Local calculation failed. Try again.'),undefined,true);
  worker.onmessage=({data})=>finish(data.error?Error(data.error):null,data.result);
  signal?.addEventListener('abort',cancel,{once:true});
  try{worker.postMessage(first?{catalog,body}:{body});}catch(error){finish(error,undefined,true);}
 });
}

globalThis.CounterSHostedApi=async function hostedApi(path,options={}){
 const {method='GET',signal,body}=options;
 signal?.throwIfAborted();
 if(path==='/api/catalog'&&method==='GET'){
  catalog??=await request(path,{signal});
  return catalog;
 }
 if(path==='/api/analyze'&&method==='POST')return calculate(body,signal);
 if(routes.get(path.split('?')[0])!==method)throw Error('Unsupported hosted operation.');
 await verify();
 signal?.throwIfAborted();
 try{return await request(path,options);}
 catch(error){
  if(error.status!==428)throw error;
  verifiedUntil=0;
  await verify();
  signal?.throwIfAborted();
  return request(path,options);
 }
};

// Resolve each skin once per panel. Respect rate limits and permanent errors.
async function thumbnail(path){
 if(!/^\/api\/skin-image\?id=skin-[a-z0-9-]+$/.test(path))return;
 for(let attempt=0;attempt<2;attempt++){
  await verify();
  let response;
  try{
   response=await fetch(apiOrigin+path,{headers:browserHeaders,mode:liveMode,referrerPolicy:'same-origin',credentials:'omit',redirect:'error'});
   if(response.ok){
    if(response.headers.get('content-type')!=='image/png')return;
    const blob=await response.blob();
    return blob.size<=512*1024?blob:undefined;
   }
  }catch{
   if(attempt)return;
   await new Promise(resolve=>setTimeout(resolve,500));
   continue;
  }
  if(attempt||response.headers.has('Retry-After'))return;
  if(response.status===428)verifiedUntil=0;
  else if([502,503,504].includes(response.status))await new Promise(resolve=>setTimeout(resolve,500));
  else return;
 }
}

globalThis.CounterSHostedImages=async panel=>{
 const groups=new Map();
 for(const img of panel.querySelectorAll('.contract-skin-image[data-src]')){
  const path=img.dataset.src;
  if(!groups.has(path))groups.set(path,[]);
  groups.get(path).push(img);
 }
 const queue=groups.entries();
 async function load(){
  for(const [path,images] of queue){
   if(!images.some(img=>img.isConnected))continue;
   const blob=await thumbnail(path).catch(()=>null);
   for(const img of images){
    if(!img.isConnected)continue;
    if(!blob){img.remove();continue;}
    const url=URL.createObjectURL(blob);
    const release=()=>URL.revokeObjectURL(url);
    img.addEventListener('load',release,{once:true});
    img.addEventListener('error',release,{once:true});
    img.loading='eager';
    img.src=url;
   }
  }
 }
 await Promise.all(Array.from({length:Math.min(3,groups.size)},load));
};

await import('/app.js');
