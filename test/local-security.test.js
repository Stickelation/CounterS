import assert from 'node:assert/strict';
import {test} from 'node:test';
import {limitedFetch} from '../lib/limited-fetch.js';
import {localApiStatus} from '../lib/local-security.js';

const origin='http://127.0.0.1:3000';
const json={'content-type':'application/json'};
const sameOrigin={'sec-fetch-site':'same-origin',origin,referer:origin+'/'};
const otherOrigin='https://other.example';
const priceUrl='https://steamcommunity.com/market/priceoverview/';

test('local API allows same-origin and command-line GETs while rejecting conflicting browser metadata',()=>{
 const allowed=[
  {},
  {'sec-fetch-site':'same-origin'},
  {'sec-fetch-site':'none'},
  {origin},
  {referer:origin+'/'},
  sameOrigin,
 ];
 for(const headers of allowed)assert.equal(localApiStatus(headers,'GET',origin),200);

 const refused=[
  {'sec-fetch-site':'cross-site'},
  {...sameOrigin,'sec-fetch-site':'cross-site'},
  {...sameOrigin,origin:otherOrigin},
  {...sameOrigin,referer:otherOrigin+'/'},
  {origin:'http://localhost:3000'},
  {referer:'http://127.0.0.1:3001/'},
  {referer:'unparseable fixture referrer'},
 ];
 for(const headers of refused)assert.equal(localApiStatus(headers,'GET',origin),403);
});

test('local API POST requires JSON and accepts a suppressed Origin only with same-origin evidence',()=>{
 const allowed=[
  json,
  {...json,...sameOrigin},
  {...json,origin},
  {...json,'sec-fetch-site':'same-origin',origin:'null'},
  {...json,'content-type':'application/json; charset=utf-8'},
 ];
 for(const headers of allowed)assert.equal(localApiStatus(headers,'POST',origin),200);

 const refused=[
  {...json,'sec-fetch-site':'cross-site',origin},
  {...json,origin:otherOrigin},
  {...json,...sameOrigin,origin:otherOrigin},
  {...json,...sameOrigin,referer:otherOrigin+'/'},
  {...json,origin:'null'},
  {...json,'sec-fetch-site':'none'},
 ];
 for(const headers of refused)assert.equal(localApiStatus(headers,'POST',origin),403);

 for(const headers of [{},{'content-type':'text/plain'},{'content-type':'application/x-www-form-urlencoded'},{...json,'content-encoding':'gzip'}]){
  assert.equal(localApiStatus(headers,'POST',origin),415);
 }
});

test('Steam price responses are bounded by the decoded body across multiple chunks',async()=>{
 let downloads=0;
 let chunkSizes=[32_768,32_768];
 const fetchPrice=limitedFetch(async(address,options)=>{
  downloads++;
  assert.equal(String(address),priceUrl);
  assert.equal(options.credentials,'omit');
  assert.equal(options.redirect,'error');
  const body=new ReadableStream({
   start(controller){
    for(const size of chunkSizes)controller.enqueue(new Uint8Array(size).fill(32));
    controller.close();
   },
  });
  // Fetch supplies already decoded bytes even if the upstream headers
  // describe a shorter compressed response.
  return new Response(body,{headers:{'Content-Encoding':'gzip','Content-Length':'200'}});
 });

 const accepted=await fetchPrice(priceUrl,{method:'GET'});
 assert.equal((await accepted.arrayBuffer()).byteLength,65_536);

 chunkSizes=[32_768,32_768,1];
 const oversized=await fetchPrice(priceUrl,{method:'GET'});
 await assert.rejects(oversized.arrayBuffer(),/upstream response too large/i);
 assert.equal(downloads,2);
});
