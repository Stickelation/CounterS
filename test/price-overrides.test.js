import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {createStandaloneApi} from '../lib/standalone-api.js';
import {analyze,marketName,validateInventory} from '../lib/tradeup.js';

const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
const a={id:'a',name:'P250 | Fixture A',collection:'a',collectionName:'Collection A',rarity:2,min:0,max:1,stattrak:true};
const b={...a,id:'b',name:'P250 | Fixture B',collection:'b',collectionName:'Collection B'};
const aOutput={...a,id:'a-output',name:'Glock-18 | Fixture A',rarity:3};
const bOutput={...b,id:'b-output',name:'Glock-18 | Fixture B',rarity:3};
const catalog=[a,b,aOutput,bOutput];
const steamNames=catalog.map(skin=>marketName(skin,.008));
const trackedNames=catalog.map(skin=>marketName(skin,.008,true));
const inventory=Array.from({length:20},(_,i)=>({
 assetId:`fixture-${i}`,skinId:i%10<8?a.id:b.id,float:Number(`0.00876543210${String(i).padStart(2,'0')}`),stattrak:i>=10,
}));
const timestamp=new Date().toISOString();
const quote=(price,source='steam-lowest-listing')=>({price,currency:'USD',source,timestamp});
const quoteSet=(source,regular,tracked)=>Object.fromEntries([...steamNames,...trackedNames].map((name,i)=>
 [name,quote([...regular,...tracked][i],source)]));
const prices=quoteSet('steam-lowest-listing',[1,1,22,12],[1.5,1.5,25,10]);
const csroiPrices=quoteSet('csroi-estimate',[2,2,35,10],[2.4,2.4,20,20]);
const original={inventory,prices,csroiPrices,priceSource:'steam'};

async function openApp(storage,{refreshedInventory}={}){
 const elements=new Map();
 const requests=[];
 const editors=[];
 const api=createStandaloneApi(catalog);
 function element(selector){
  if(!elements.has(selector))elements.set(selector,{
   value:selector==='#float-rule'?'normalized':'',checked:false,open:false,innerHTML:'',
   classList:{toggle(){}},querySelectorAll:()=>[],scrollIntoView(){},
  });
  return elements.get(selector);
 }
 async function editField(region,dataset,value,enter=false){
  const field={dataset,value,disabled:false,matches:selector=>selector==='.price-field input'};
  editors.push(field);
  const commit=()=>element(region).onchange({target:field});
  if(enter){
   let response,prevented=false;
   field.blur=()=>{response=commit();};
   element(region).onkeydown({target:field,key:'Enter',preventDefault(){prevented=true;}});
   assert.equal(prevented,true);
   await response;
  }else await commit();
  return field;
 }
 const buttons=[element('.inspect-first'),element('.inspect-second')];
 buttons.forEach((button,index)=>{button.dataset={index};button.focus=()=>{button.focused=true;};});
 await runInNewContext(`(async()=>{\n${app}\n})()`,{
  document:{querySelector:element,querySelectorAll:selector=>selector==='.inspect'?buttons:selector==='.price-field input'?editors:[]},
  location:new URL('http://127.0.0.1:3000/'),URL,URLSearchParams,AbortController,
  localStorage:{
   getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key),
  },
  async fetch(path,options){
   const body=options?.body?JSON.parse(options.body):undefined;
   requests.push({path,body,editorsLocked:editors.some(field=>field.disabled)});
   if(path==='/api/prices/cached')return Response.json(Object.fromEntries(body.names.filter(name=>prices[name]).map(name=>[name,prices[name]])));
   if(path==='/api/prices/csroi'){
    const downloadedAt=new Date(Date.parse(timestamp)+1_000).toISOString();
    return Response.json({downloadedAt,quotes:Object.fromEntries(body.names.filter(name=>csroiPrices[name]).map(name=>[name,{...csroiPrices[name],timestamp:downloadedAt}]))});
   }
   if(path.startsWith('/api/inventory?')){
    assert.ok(refreshedInventory);
    return Response.json({inventory:refreshedInventory,prices:{},report:{imported:refreshedInventory.length,unsupported:0,missingFloat:0,invalidFloat:0}});
   }
   return Response.json(await api(path,options));
  },
 });
 return {
  element,requests,
  editAsset(assetPrice,value,enter){return editField('#inventory-grid',{assetPrice},value,enter);},
  editInput(assetPrice,value){return editField('#details',{assetPrice},value);},
  editOutput(outputPrice,value){return editField('#details',{outputPrice:String(outputPrice)},value);},
  view(index){buttons[index].onclick();},
  get workspace(){return JSON.parse(storage.get('counters-workspace'));},
 };
}

function createStorage(workspace=original){
 return new Map([['counters-workspace',JSON.stringify(workspace)]]);
}

test('asset-specific inventory prices recalculate both StatTrak views and persist without replacing market quotes',async()=>{
 const storage=createStorage();
 const ui=await openApp(storage);
 assert.equal(ui.element('#roi').textContent,'+100.00%');
 ui.element('#inventory-items').open=true;
 ui.element('#inventory-items').ontoggle();
 assert.match(ui.element('#inventory-grid').innerHTML,/data-asset-price="fixture-0"/);

 const beforeEdit=ui.requests.length;
 const unedited=await ui.editAsset('fixture-0','');
 assert.equal(Number(unedited.value),1);
 assert.equal(ui.requests.length,beforeEdit);
 await ui.editAsset('fixture-0','-5.00');
 assert.equal(ui.requests.length,beforeEdit);
 assert.equal(ui.workspace.inventory[0].overridePrice,undefined);
 await ui.editAsset('fixture-0','5.00',true);
 const newCalls=ui.requests.slice(beforeEdit);
 assert.deepEqual(newCalls.map(request=>request.path),['/api/analyze','/api/analyze']);
 assert.deepEqual(new Set(newCalls.map(request=>request.body.disableStatTrak===true)),new Set([false,true]));
 assert.ok(newCalls.every(request=>request.body.inventory[0].overridePrice===5&&request.editorsLocked));
 assert.equal(ui.workspace.inventory[0].overridePrice,5);
 assert.equal(ui.workspace.inventory[1].overridePrice,undefined);
 assert.deepEqual(ui.workspace.prices,prices);
 assert.deepEqual(ui.workspace.csroiPrices,csroiPrices);
 assert.equal(ui.element('#roi').textContent,'+46.67%');

 const beforeToggle=ui.requests.length;
 ui.element('#disable-stattrak').checked=true;
 ui.element('#disable-stattrak').onchange();
 assert.equal(ui.element('#roi').textContent,'+42.86%');
 assert.equal(ui.requests.length,beforeToggle);
 ui.view(0);
 assert.match(ui.element('#details').innerHTML,/\$5\.00/);
 assert.match(ui.element('#details').innerHTML,/\$1\.00/);

 ui.element('#price-source').value='csroi';
 await ui.element('#price-source').onchange();
 assert.equal(ui.element('#roi').textContent,'+30.43%');
 assert.equal(ui.workspace.inventory[0].overridePrice,5);
 const reloaded=await openApp(storage);
 assert.equal(reloaded.element('#roi').textContent,'+30.43%');
 assert.equal(reloaded.workspace.inventory[0].overridePrice,5);
 reloaded.view(0);
 const beforeReset=reloaded.requests.length;
 await reloaded.editInput('fixture-0','');
 assert.deepEqual(reloaded.requests.slice(beforeReset).map(request=>request.path),['/api/analyze','/api/analyze']);
 assert.equal(reloaded.workspace.inventory[0].overridePrice,undefined);
 assert.equal(reloaded.element('#roi').textContent,'+50.00%');
 assert.deepEqual(reloaded.workspace.prices,prices);
 assert.deepEqual(reloaded.workspace.csroiPrices,csroiPrices);
});

test('contract details toggle, switch and return focus without losing output edits',async()=>{
 const ui=await openApp(createStorage());
 const first=ui.element('.inspect-first'),second=ui.element('.inspect-second');
 const panel=ui.element('#details');
 const requests=ui.requests.length;
 assert.match(ui.element('#results').innerHTML,/aria-controls="details" aria-expanded="false"/);
 ui.view(0);
 assert.equal(first.ariaExpanded,'true');
 assert.equal(first.textContent,'Hide contract');
 await ui.editOutput(0,'6.00');
 ui.view(1);
 assert.equal(first.ariaExpanded,'false');
 assert.equal(second.ariaExpanded,'true');
 assert.doesNotMatch(panel.innerHTML,/Edited outputs/);
 ui.view(1);
 assert.equal(panel.innerHTML,'');
 assert.equal(second.ariaExpanded,'false');
 ui.view(0);
 assert.match(panel.innerHTML,/Edited outputs/);
 assert.match(panel.innerHTML,/Collapse contract/);
 panel.onclick({target:{closest:selector=>selector==='.collapse-contract'}});
 assert.equal(first.focused,true);
 assert.equal(first.ariaExpanded,'false');
 assert.equal(first.textContent,'View contract');
 assert.equal(panel.innerHTML,'');
 assert.equal(ui.requests.length,requests);
});

test('contract output edits use outcome probabilities and leave ranking order and saved prices untouched',async()=>{
 const ui=await openApp(createStorage());
 ui.view(0);
 const originalRequests=ui.requests.length;
 const originalWorkspace=ui.workspace;
 assert.match(ui.element('#details').innerHTML,/data-output-price="0"/);
 assert.match(ui.element('#details').innerHTML,/100\.0%/);
 await ui.editOutput(0,'6.00');
 const current=ui.element('#details').innerHTML;
 assert.match(current,/\$6\.00/);
 assert.match(current,/\$7\.20/);
 assert.match(current,/\$10\.00/);
 assert.match(current,/-28\.00%/);
 assert.match(current,/20\.0%/);
 assert.match(ui.element('#results').innerHTML,/-28\.00%/);
 assert.equal(ui.element('#roi').textContent,'+100.00%');
 assert.deepEqual(ui.workspace,originalWorkspace);
 assert.equal(ui.requests.length,originalRequests);
 assert.equal(Number((await ui.editOutput(0,'-1')).value),6);
 assert.equal(ui.requests.length,originalRequests);

 await ui.editOutput(0,'');
 assert.match(ui.element('#details').innerHTML,/\$22\.00/);
 assert.match(ui.element('#details').innerHTML,/100\.0%/);
 assert.doesNotMatch(ui.element('#results').innerHTML,/-28\.00%/);
 assert.equal(ui.requests.length,originalRequests);
 ui.view(1);
 assert.doesNotMatch(ui.element('#details').innerHTML,/\$6\.00/);
});

test('manually pricing every physical sibling fills a missing input quote without supplying a market price',async()=>{
 const localPrices={...prices};
 delete localPrices[steamNames[1]];
 const ui=await openApp(createStorage({...original,prices:localPrices}));
 assert.equal(ui.element('#roi').textContent,'—');
 await ui.editAsset('fixture-8','1.00');
 assert.equal(ui.element('#roi').textContent,'—');
 await ui.editAsset('fixture-9','1.00');
 assert.equal(ui.element('#roi').textContent,'+100.00%');
 assert.ok(!Object.hasOwn(ui.workspace.prices,steamNames[1]));
});

test('bounded search keeps otherwise identical assets with expensive manual overrides distinct',()=>{
 const rows=Array.from({length:25},(_,i)=>({
  assetId:String(i+1),skinId:a.id,float:.008,stattrak:false,...(i<15?{overridePrice:5}:{}),
 }));
 const quotes={[steamNames[0]]:quote(1),[steamNames[2]]:quote(30)};
 const result=analyze(rows,catalog,quotes,{limit:3_268_760,fee:0});
 assert.equal(result.truncated,false);
 assert.equal(result.totalCombinations,'3268760');
 assert.equal(result.best[0].grossRoi,2);
 assert.ok(result.best[0].inputs.every(row=>row.overridePrice===undefined));
 assert.ok(result.requiredPriceNames.includes(steamNames[0]));

 const manual=rows.map(row=>({...row,overridePrice:2}));
 const overrideOnly=analyze(manual,catalog,{[steamNames[2]]:quote(30)},{limit:100,fee:0});
 assert.equal(overrideOnly.incomplete,0);
 assert.equal(overrideOnly.best[0].grossRoi,.5);
 assert.ok(overrideOnly.best[0].inputs.every(row=>row.quote.source==='manual'&&row.quote.price===2));
 assert.ok(!overrideOnly.requiredPriceNames.includes(steamNames[0]));
 assert.throws(()=>validateInventory([{...rows[0],overridePrice:-1}],catalog),/price/i);
 assert.throws(()=>validateInventory([{...rows[0],overridePrice:'2.00'}],catalog),/price/i);
});

test('resetting an asset override after refresh restores the underlying Steam and CSROI quote',async()=>{
 const overridden=inventory.map(row=>['fixture-8','fixture-9'].includes(row.assetId)?{...row,overridePrice:3}:row);
 for(const priceSource of ['steam','csroi']){
  const ui=await openApp(createStorage({...original,inventory:overridden,priceSource}));
  await ui.element('#refresh-prices').onclick();
  await ui.editAsset('fixture-8','');
  assert.equal(ui.workspace.inventory[8].overridePrice,undefined);
  assert.equal(ui.workspace.inventory[9].overridePrice,3);
  assert.notEqual(ui.element('#roi').textContent,'—');
  const sourcePrices=priceSource==='steam'?ui.workspace.prices:ui.workspace.csroiPrices;
  assert.equal(sourcePrices[steamNames[1]].price,priceSource==='steam'?1:2);
 }
});

test('reloading the same assets in a different public inventory order clears the old output scenario',async()=>{
 const ui=await openApp(createStorage(),{refreshedInventory:[...inventory].reverse()});
 ui.view(0);
 await ui.editOutput(0,'6.00');
 assert.match(ui.element('#details').innerHTML,/-28\.00%/);
 ui.element('#steam-id').value='76561198000000000';
 await ui.element('#steam-id-form').onsubmit({preventDefault(){}});
 ui.view(0);
 const details=ui.element('#details').innerHTML;
 assert.match(details,/\$22\.00/);
 assert.match(details,/\$12\.00/);
 assert.doesNotMatch(details,/This contract only|Edited outputs/);
 assert.equal(ui.element('#roi').textContent,'+100.00%');
});
