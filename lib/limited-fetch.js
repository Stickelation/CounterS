// Upstream responses can be compressed. Bound the decoded payload before parsing.
export function limitedFetch(fetchImpl){
 return async (url,options)=>{
  const response=await fetchImpl(url,{...options,redirect:'error',credentials:'omit'});
  if(!response.ok){await response.body?.cancel();return response;}
  if(!response.body)throw Error('Empty upstream response.');
  const max=new URL(url).pathname.startsWith('/inventory/')?12*1024*1024:65536;
  let size=0;
  const body=response.body.pipeThrough(new TransformStream({
   transform(chunk,controller){
    size+=chunk.byteLength;
    if(size>max)throw Error('Upstream response too large.');
    controller.enqueue(chunk);
   }
  }));
  return new Response(body,{headers:response.headers,status:response.status});
 };
}
