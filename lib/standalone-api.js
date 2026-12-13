import {analyze,validateInventory,validateAnalysisQuotes} from './tradeup.js';
import {importSteamFloats,importStorageUnits} from './inventory-import.js';

// Uses the same validation and calculations as the server, without network calls.
export function createStandaloneApi(catalog) {
 return async function standaloneApi(path,options={}) {
  const url=new URL(path,'https://counters.invalid');
  const method=options.method||'GET';
  if(options.signal?.aborted)throw new DOMException('Request aborted.','AbortError');
  if(method==='GET'&&url.pathname==='/api/catalog')return catalog;
  if(method==='GET'&&url.pathname==='/api/health')return {ok:true,catalog:catalog.length,mode:'standalone'};
  if(['/api/price','/api/inventory','/api/steam/sign-in','/api/steam/result','/api/steam/callback'].includes(url.pathname))throw Object.assign(new Error('Live Steam requests require the running CounterS app server. This preview supports imported inventory and prices.'),{status:503});
  if(url.pathname==='/api/prices/csroi')throw Object.assign(new Error('Downloading CSROI estimates requires the running CounterS app server. This preview supports imported prices.'),{status:503});
  if(method==='POST') {
   if(typeof options.body!=='string'||options.body.length>2_000_000)throw Error('Request must be JSON, at most 2 MB.');
   const data=JSON.parse(options.body);
   if(url.pathname==='/api/import-steam-floats')return importSteamFloats(data,catalog);
   if(url.pathname==='/api/import-storage-units')return importStorageUnits(data,catalog);
   if(url.pathname==='/api/analyze') {
    const items=validateInventory(data.inventory,catalog),quotes=validateAnalysisQuotes(data);
    if(!['normalized','legacy'].includes(data.floatRule))throw Error('Choose a supported float rule.');
    return analyze(items,catalog,quotes,{floatRule:data.floatRule,disableStatTrak:data.disableStatTrak,fee:0});
   }
  }
  throw Object.assign(new Error('Unsupported preview operation.'),{status:404});
 };
}
