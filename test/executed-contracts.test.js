import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {createStandaloneApi} from '../lib/standalone-api.js';
import {marketName} from '../lib/tradeup.js';

const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
const a={id:'a',name:'P250 | Fixture A',collection:'a',collectionName:'Fixture A',rarity:2,min:0,max:1,stattrak:true};
const b={...a,id:'b',name:'P250 | Fixture B',collection:'b',collectionName:'Fixture B'};
const upgradedA={...a,id:'upgraded-a',name:'Glock-18 | Fixture A',rarity:3};
const upgradedB={...b,id:'upgraded-b',name:'Glock-18 | Fixture B',rarity:3};
const catalog=[a,b,upgradedA,upgradedB];
const inventory=Array.from({length:30},(_,index)=>({
 assetId:'fixture-'+index,skinId:index>=11&&index<20?'b':'a',float:.03,stattrak:index>=20,
}));
const timestamp=new Date().toISOString();
const prices=Object.fromEntries([
 [a,1], [b,1], [upgradedA,40], [upgradedB,15], [a,2,true], [upgradedA,50,true],
].map(([skin,price,tracked])=>[
 marketName(skin,.03,tracked),{price,currency:'USD',source:'steam-lowest-listing',timestamp},
]));
const csroiPrices=Object.fromEntries(Object.entries(prices).map(([name,quote])=>
 [name,{...quote,source:'csroi-estimate'}]));
const initialWorkspace={inventory,prices,csroiPrices,priceSource:'steam'};
const workspaceKey='counters-workspace';
const assetIds=items=>items.map(item=>item.assetId).sort();
const storageFixture=()=>new Map([[workspaceKey,JSON.stringify(initialWorkspace)]]);

async function openApp(storage,{standalone=false,storageSnapshots=[]}={}){
 const elements=new Map(),requests=[],dialogs=[];
 let exportedBlob,roll=0;
 const api=createStandaloneApi(catalog);
 function element(selector){
  if(!elements.has(selector)){
   let html='';
   const attributes=new Map();
   const node={
    value:selector==='#float-rule'?'normalized':'',checked:false,open:false,
    hidden:selector==='#execution-0',
    dataset:{index:'0'},classList:{toggle(){}},querySelectorAll:()=>[],scrollIntoView(){},
    focus(){this.focused=true;},
    setAttribute(key,value){attributes.set(key,value);},
    removeAttribute(key){attributes.delete(key);},
    getAttribute(key){return attributes.get(key);},
    querySelector:child=>element(selector+' '+child),
    get innerHTML(){return html;},
    set innerHTML(value){
     html=String(value);
     if(selector==='#results'){
      for(const child of ['.inspect','.execute-contract','.simulate-contract','#execution-0','#execution-0 .cancel-execution'])elements.delete(child);
     }
    },
    get textContent(){return this.innerHTML;},
    set textContent(value){this.innerHTML=value;},
   };
   elements.set(selector,node);
  }
  return elements.get(selector);
 }
 const document={
  querySelector:element,
  querySelectorAll:selector=>['.inspect','.execute-contract','.simulate-contract'].includes(selector)&&
   element('#results').innerHTML.includes(selector.slice(1))?[element(selector)]:[],
  body:{append(dialog){dialogs.push(dialog);}},
  createElement(tag){
   if(tag!=='dialog')return {click(){}};
   const handlers=new Map();
   return {
    setAttribute(){},querySelectorAll:()=>[],
    addEventListener(event,handler){handlers.set(event,handler);},
    showModal(){this.open=true;},
    close(){this.open=false;handlers.get('close')?.();},
    remove(){dialogs.splice(dialogs.indexOf(this),1);},
   };
  },
 };
 class BrowserURL extends URL {
  static createObjectURL(blob){exportedBlob=blob;return 'blob:fixture';}
  static revokeObjectURL(){}
 }
 async function handle(path,options){
  const body=options?.body?JSON.parse(options.body):undefined;
  requests.push({path,body});
  if(path==='/api/inventory?steamId=76561198000000000'){
   assert.ok(storageSnapshots.length);
   return {items:storageSnapshots.shift()};
  }
  if(path==='/api/prices/csroi')return {
   downloadedAt:timestamp,quotes:Object.fromEntries(body.names.filter(name=>csroiPrices[name]).map(name=>[name,csroiPrices[name]])),
  };
  return api(path,options);
 }
 await runInNewContext('(async()=>{\n'+app+'\n})()',{
  document,location:new URL(standalone?'file:///CounterS.html':'http://127.0.0.1:3000/'),
  URL:BrowserURL,URLSearchParams,AbortController,Blob,CounterSOfflineApi:standalone?handle:undefined,
  crypto:{randomUUID:()=> 'fixture-added'},
  Math:Object.assign(Object.create(Math),{random:()=>roll}),
  localStorage:{
   getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key),
  },
  async fetch(path,options){return Response.json(await handle(path,options));},
 });
 return {
  element,requests,dialogs,
  simulate(value){roll=value;element('.simulate-contract').onclick();return dialogs.at(-1);},
  view(){element('.inspect').onclick();},
  clickExecute(){return element('.execute-contract').onclick();},
  execute(){
   this.clickExecute();
   return this.clickExecute();
  },
  displayedInputIds(){return [...element('#details').innerHTML.matchAll(/data-asset-price="([^"]+)"/g)].map(match=>match[1]);},
  async exportedWorkspace(){element('#export').onclick();return JSON.parse(await exportedBlob.text());},
  get savedWorkspace(){return JSON.parse(storage.get(workspaceKey));},
 };
}

test('canceling a standalone contract execution leaves its details, inputs and ranks intact',async()=>{
 const ui=await openApp(storageFixture(),{standalone:true});
 ui.view();
 const before=ui.element('#details').innerHTML;
 assert.match(ui.element('#results').innerHTML,/Mark executed/);
 assert.equal(ui.displayedInputIds().length,10);
 const requests=ui.requests.length;
 const note=ui.element('#execution-0');
 const execute=ui.element('.execute-contract');
 assert.equal(note.hidden,true);
 assert.match(ui.element('#results').innerHTML,/session and recalculate/);
 ui.clickExecute();
 assert.equal(note.hidden,false);
 assert.equal(execute.textContent,'Confirm removal');
 assert.equal(execute.getAttribute('aria-describedby'),'execution-description-0');
 assert.equal(ui.requests.length,requests);
 ui.element('#execution-0 .cancel-execution').onclick();
 assert.equal(note.hidden,true);
 assert.equal(execute.textContent,'Mark executed');
 assert.equal(execute.getAttribute('aria-describedby'),undefined);
 assert.equal(execute.focused,true);
 assert.equal(ui.element('#details').innerHTML,before);
 assert.equal(ui.element('#roi').textContent,'+300.00%');
 assert.equal(ui.requests.length,requests);
 assert.deepEqual(ui.savedWorkspace,initialWorkspace);
});

test('executing a contract hides only its ten asset IDs and immediately reranks both StatTrak modes',async()=>{
 const ui=await openApp(storageFixture());
 ui.element('#inventory-items').open=true;
 ui.element('#inventory-items').ontoggle();
 ui.view();
 const ids=new Set(ui.displayedInputIds());
 assert.equal(ids.size,10);
 assert.ok(inventory.filter(item=>ids.has(item.assetId)).every(item=>item.skinId==='a'&&!item.stattrak));
 const omittedSibling=inventory.find(item=>item.skinId==='a'&&!item.stattrak&&!ids.has(item.assetId));
 assert.ok(omittedSibling);
 const requests=ui.requests.length;

 await ui.execute();
 const after=ui.requests.slice(requests);
 assert.deepEqual(after.map(request=>request.path),['/api/analyze','/api/analyze']);
 assert.deepEqual(after.map(request=>request.body.disableStatTrak),[false,true]);
 const remaining=inventory.filter(item=>!ids.has(item.assetId));
 for(const {body} of after)assert.deepEqual(assetIds(body.inventory),assetIds(remaining));
 assert.equal(ui.element('#details').innerHTML,'');
 assert.equal(ui.element('#count').textContent,'20');
 assert.equal(ui.element('#roi').textContent,'+150.00%');
 assert.match(ui.element('#notice').textContent,/10 skins.*session/i);
 const shown=[...ui.element('#inventory-grid').innerHTML.matchAll(/data-asset-price="([^"]+)"/g)].map(match=>match[1]);
 assert.deepEqual(shown.sort(),assetIds(remaining));

 const statTrak=ui.element('#disable-stattrak');
 statTrak.checked=true;
 const afterExecution=ui.requests.length;
 statTrak.onchange();
 assert.equal(ui.requests.length,afterExecution);
 assert.equal(ui.element('#roi').textContent,'+75.00%');
 ui.view();
 assert.ok(ui.displayedInputIds().includes(omittedSibling.assetId));
 assert.ok(ui.displayedInputIds().every(id=>!ids.has(id)));
 assert.deepEqual(ui.savedWorkspace,initialWorkspace);
});

test('used assets remain excluded across appends, edits, price refreshes and explicit exports, while reloads restore them',async()=>{
 const storage=storageFixture();
 const ui=await openApp(storage);
 ui.view();
 const ids=new Set(ui.displayedInputIds());
 const kept=inventory.find(item=>item.skinId==='a'&&!item.stattrak&&!ids.has(item.assetId));
 await ui.execute();

 ui.element('#manual-name').value=b.name;
 ui.element('#manual-float').value='.03';
 await ui.element('#manual-form').onsubmit({preventDefault(){}});
 assert.equal(ui.element('#count').textContent,'21');
 const field={dataset:{assetPrice:kept.assetId},value:'3.75'};
 await ui.element('#inventory-grid').onchange({target:field});
 const priceSource=ui.element('#price-source');
 priceSource.value='csroi';
 await priceSource.onchange();
 await ui.element('#refresh-prices').onclick();
 assert.equal(ui.element('#count').textContent,'21');
 assert.ok(ui.requests.some(request=>request.path==='/api/prices/csroi'));
 assert.ok(ui.requests.filter(request=>request.path==='/api/analyze').slice(-2)
  .every(request=>request.body.inventory.every(item=>!ids.has(item.assetId))));
 const saved=ui.savedWorkspace;
 assert.deepEqual(saved.inventory.filter(item=>ids.has(item.assetId)),inventory.filter(item=>ids.has(item.assetId)));
 assert.equal(saved.inventory.find(item=>item.assetId===kept.assetId).overridePrice,3.75);
 assert.ok(saved.inventory.some(item=>item.assetId==='manual-fixture-added'));
 const exported=await ui.exportedWorkspace();
 assert.deepEqual(exported.inventory,saved.inventory.filter(item=>!ids.has(item.assetId)));

 const reloaded=await openApp(storage);
 assert.equal(reloaded.element('#count').textContent,'31');
 for(const request of reloaded.requests.filter(call=>call.path==='/api/analyze')){
  assert.deepEqual(assetIds(request.body.inventory),assetIds(saved.inventory));
 }
});

test('simulation selects weighted outcomes at the probability boundary and never changes inventory or ranks',async()=>{
 const mixedInventory=[...inventory.slice(0,2),...inventory.slice(11,19)];
 const storage=new Map([[workspaceKey,JSON.stringify({...initialWorkspace,inventory:mixedInventory})]]);
 const ui=await openApp(storage);
 ui.view();
 await ui.element('#details').onchange({target:{dataset:{outputPrice:'0'},value:'42.00'}});
 const details=ui.element('#details').innerHTML;
 const results=ui.element('#results').innerHTML;
 const requestCount=ui.requests.length;
 const before=new Map(storage);
 assert.match(results,/Simulate execution/);
 assert.match(results,/Edited outputs/);
 for(const [roll,name,chance,price] of [
  [0,upgradedA.name,'20.00%','$42.00'],
  [.2-Number.EPSILON,upgradedA.name,'20.00%','$42.00'],
  [.2,upgradedB.name,'80.00%','$15.00'],
  [1-Number.EPSILON,upgradedB.name,'80.00%','$15.00'],
 ]){
  const dialog=ui.simulate(roll);
  assert.equal(ui.dialogs.length,1);
  assert.equal(dialog.open,true);
  assert.match(dialog.innerHTML,/Simulated outcome/);
  assert.ok(dialog.innerHTML.includes(name),String(roll));
  assert.ok(dialog.innerHTML.includes('<dd>'+chance+'</dd>'));
  assert.ok(dialog.innerHTML.includes('<dd>'+price+'</dd>'));
  assert.match(dialog.innerHTML,/<dd>0\.030000<\/dd>/);
  dialog.close();
  assert.equal(ui.dialogs.length,0);
 }
 assert.equal(ui.element('#details').innerHTML,details);
 assert.equal(ui.element('#results').innerHTML,results);
 assert.equal(ui.element('#count').textContent,'10');
 assert.equal(ui.requests.length,requestCount);
 assert.deepEqual(storage,before);
});

test('manual and storage appends count executed assets toward the 2,000 saved-item limit',async()=>{
 const fullInventory=[
  ...inventory.slice(0,10),
  ...Array.from({length:1_990},(_,index)=>({
   assetId:'souvenir-'+index,skinId:a.id,float:.03,souvenir:true,
  })),
 ];
 const souvenirName='Souvenir '+marketName(a,.03);
 const workspace={...initialWorkspace,inventory:fullInventory,
  prices:{...prices,[souvenirName]:prices[marketName(a,.03)]},
 };
 const storedText=JSON.stringify(workspace);
 const storage=new Map([[workspaceKey,storedText]]);
 const ui=await openApp(storage,{
  storageSnapshots:[[],[{assetId:'100000',skinId:b.id,float:.03}]],
 });
 assert.equal(ui.element('#count').textContent,'2000');
 assert.equal(ui.element('#roi').textContent,'+300.00%');
 await ui.execute();
 assert.equal(ui.element('#count').textContent,'1990');
 const analysisCount=ui.requests.filter(request=>request.path==='/api/analyze').length;

 const submit={preventDefault(){}};
 ui.element('#manual-name').value=b.name;
 ui.element('#manual-float').value='.03';
 await ui.element('#manual-form').onsubmit(submit);
 assert.match(ui.element('#notice').textContent,/Saved inventory cannot exceed 2,000 items/);
 assert.equal(ui.element('#count').textContent,'1990');
 assert.equal(storage.get(workspaceKey),storedText);

 ui.element('#storage-steam-id').value='76561198000000000';
 await ui.element('#storage-scan-form').onsubmit(submit);
 await ui.element('#storage-scan').onclick();
 ui.element('#storage-candidates').onchange({target:{name:'storage-skin',value:'100000',checked:true}});
 assert.equal(ui.element('#storage-add').disabled,false);
 await ui.element('#storage-add').onclick();
 assert.match(ui.element('#storage-status').textContent,/Saved inventory cannot exceed 2,000 items/);
 assert.equal(ui.requests.filter(request=>request.path==='/api/analyze').length,analysisCount);
 assert.equal(ui.element('#count').textContent,'1990');
 assert.equal(storage.get(workspaceKey),storedText);

 const reloaded=await openApp(storage);
 assert.equal(reloaded.element('#count').textContent,'2000');
 assert.equal(reloaded.element('#roi').textContent,'+300.00%');
 assert.deepEqual(reloaded.savedWorkspace,workspace);
});
