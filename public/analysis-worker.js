import {analyze,validateInventory,validateAnalysisQuotes} from '/tradeup.js';

// Only the first message needs the catalog. Reuse its indexes for both views.
let catalog;
self.onmessage=({data})=>{
 try{
  catalog??=data.catalog;
  if(!Array.isArray(catalog))throw Error('Missing skin catalog.');
  if(typeof data.body!=='string'||data.body.length>2_000_000)throw Error('Request must be JSON, at most 2 MB.');
  const input=JSON.parse(data.body);
  const items=validateInventory(input.inventory,catalog);
  const quotes=validateAnalysisQuotes(input);
  const {floatRule,disableStatTrak}=input;
  if(!['normalized','legacy'].includes(floatRule))throw Error('Choose a supported float rule.');
  const result=analyze(items,catalog,quotes,{floatRule,disableStatTrak,fee:0});
  self.postMessage({result});
 }catch(error){
  self.postMessage({error:error.message||'Could not analyze these items.'});
 }
};
