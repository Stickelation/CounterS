// Local CLI clients omit browser metadata. Reject conflicting browser evidence.
export function localApiStatus(headers,method,origin){
 const {origin:source,referer,'sec-fetch-site':site}=headers;
 if(site!==undefined&&site!=='same-origin'&&!(site==='none'&&method==='GET'))return 403;
 if(source!==undefined&&source!==origin&&!(source==='null'&&site==='same-origin'))return 403;
 if(referer!==undefined){
  try{if(new URL(referer).origin!==origin)return 403;}
  catch{return 403;}
 }
 if(method==='POST'&&(headers['content-type']?.split(';')[0].trim().toLowerCase()!=='application/json'||headers['content-encoding']))return 415;
 return 200;
}
