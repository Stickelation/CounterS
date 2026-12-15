// Public deployments query fixed routes only. Inventory analysis stays in the tab.
const routes=new Map([
 ['/api/inventory','GET'],['/api/price','GET'],
 ['/api/prices/cached','POST'],['/api/prices/csroi','POST'],
]);
let catalog,worker,calculating=false,verifiedUntil=0,verification;

async function request(path,{method='GET',body,signal}={}){
 const headers=path==='/api/catalog'?{}:{'X-CounterS':'1'};
 if(method==='POST')headers['Content-Type']='application/json';
 const response=await fetch(path,{method,body,headers,signal,credentials:'omit',redirect:'error',mode:'same-origin'});
 if(!response.ok){
  const data=await response.json().catch(()=>null);
  throw Object.assign(Error(data?.error||'Request failed.'),{
   status:response.status,retryAfter:Number(response.headers.get('Retry-After')),
  });
 }
 return response.json();
}

async function proveBrowser(){
 const prompt=await request('/api/challenge');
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

// Saved workspaces need no proof until a user requests live data or images.
globalThis.CounterSHostedImages=async panel=>{
 const images=panel.querySelectorAll('.contract-skin-image[data-src]');
 if(!images.length)return;
 try{
  await verify();
  for(const image of images)if(image.isConnected)image.src=image.dataset.src;
 }catch{
  for(const image of images)image.remove();
 }
};

await import('/app.js');
