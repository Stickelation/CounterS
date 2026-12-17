const $=s=>document.querySelector(s);
const money=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format;
const pct=n=>`${n>=0?'+':''}${(n*100).toFixed(2)}%`;
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const standalone=typeof globalThis.CounterSOfflineApi==='function';
const reusablePriceAge=60*60_000;
const resumablePriceAge=24*reusablePriceAge;
const priceRetryKey='counters-price-retry-at';
const marketCacheKey='counters-market-quotes';
const priceSourceSelect=$('#price-source');
const scopeKey='counters-search-scope';
const statTrakSettingKey='counters-disable-stattrak';
const statTrakControl=$('#disable-stattrak');
const inventoryDisplayKey='counters-inventory-display';
const inventoryCollator=new Intl.Collator('en',{numeric:true,sensitivity:'base'});
const rarityNames=['Consumer Grade','Industrial Grade','Mil-Spec','Restricted','Classified','Covert'];
const rarityScope=$('#scope-rarity'),locationScope=$('#scope-location');
const inventoryGroup=$('#inventory-group'),inventorySort=$('#inventory-sort'),inventoryDirection=$('#inventory-direction');
let skinsById=new Map(),state={inventory:[],prices:{},csroiPrices:{}},result=null,priceRefresh=null;
let priceSource='steam';
let inventoryBusy=true,analyzing=false;
let priceRetryAt=0,priceRetryTimer;
let storageScan=null;
$('#storage-unit-setup').hidden=standalone;
try{statTrakControl.checked=localStorage.getItem(statTrakSettingKey)==='true';}catch{}
if(standalone){
 $('#refresh-prices').textContent='Prices (server required)';
 $('#refresh-prices').title='Open the running CounterS app to fetch prices. Import price quotes to calculate ROI in this preview.';
 $('#steam-id-form').hidden=true;
}else{
 try{
  const retryAt=Number(localStorage.getItem(priceRetryKey));
  if(Number.isFinite(retryAt)&&retryAt>0)priceRetryAt=retryAt;
 }catch{}
}
function updateControls(){
 const busy=inventoryBusy||analyzing||Boolean(priceRefresh);
 for(const button of document.querySelectorAll('.simulate-contract'))button.disabled=busy;
 for(const button of document.querySelectorAll('.execute-contract'))button.disabled=busy;
 for(const field of document.querySelectorAll('.price-field input'))field.disabled=busy;
 for(const selector of ['#analyze','#manual-add','#manual-name','#manual-float','#manual-stattrak','#float-rule','#clear'])$(selector).disabled=busy;
 for(const control of [rarityScope,locationScope])control.disabled=busy;
 if(standalone)$('#import').disabled=busy;
 statTrakControl.disabled=busy;
 priceSourceSelect.value=priceSource;
 priceSourceSelect.disabled=busy;
 for(const selector of ['#steam-id','#connect'])$(selector).disabled=standalone||busy;
 if(!standalone)updateStorageControls(busy);
 updatePriceControl();
}
function updatePriceControl(){
 const button=$('#refresh-prices');
 const csroi=priceSource==='csroi';
 const seconds=Math.ceil((priceRetryAt-Date.now())/1000);
 const cooling=!csroi&&!priceRefresh&&seconds>0;
 $('#csroi-disclosure').hidden=!csroi;
 button.disabled=standalone||inventoryBusy||analyzing||cooling;
 if(standalone)return;
 if(priceRetryTimer!==undefined){clearTimeout(priceRetryTimer);priceRetryTimer=undefined;}
 if(cooling){
  button.textContent=`Resume pricing in ${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`;
  priceRetryTimer=setTimeout(updatePriceControl,1000);
 }else button.textContent=priceRefresh?'Stop price refresh':csroi?'Refresh CSROI estimates':priceRetryAt?'Resume Steam prices':'Refresh Steam prices';
}
updateControls();
function notice(message,error=false){$('#notice').textContent=message;$('#notice').hidden=!message;$('#notice').classList.toggle('error',error);}
async function api(path,options){
 if(standalone)return globalThis.CounterSOfflineApi(path,options);
 if(typeof globalThis.CounterSHostedApi==='function')return globalThis.CounterSHostedApi(path,options);
 const r=await fetch(path,options);
 const d=await r.json();
 if(!r.ok)throw Object.assign(Error(d.error||'Request failed.'),{status:r.status,retryAfter:Number(r.headers.get('Retry-After'))});
 return d;
}
function post(path,data,signal){return api(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal});}
function activePrices(workspace=state,source=priceSource){
 return source==='csroi'?workspace.csroiPrices??{}:workspace.prices??{};
}
// Keep consumed assets in their saved positions across later edits and appends.
const executedAssets=new Map();
function savedInventory(){
 if(!executedAssets.size)return state.inventory;
 let next=0;
 return Array.from({length:state.inventory.length+executedAssets.size},(_,i)=>executedAssets.get(i)??state.inventory[next++]);
}
function workspaceData(){
 const {inventory,prices,csroiPrices}=state;
 return priceSource==='csroi'||Object.keys(csroiPrices).length?{inventory,prices,csroiPrices,priceSource}:{inventory,prices};
}
function persist(){try{localStorage.setItem('counters-workspace',JSON.stringify({...workspaceData(),inventory:savedInventory()}));}catch{notice('Session only. Export inventory to save.');}}
function removeLegacyDemo(workspace){
 if(!Array.isArray(workspace?.inventory))throw Error('Import needs an inventory array.');
 const inventory=workspace.inventory.filter(item=>!/^demo-(?:[0-9]|1[01])$/.test(item?.assetId??''));
 const removedItems=inventory.length!==workspace.inventory.length;
 const entries=Object.entries(workspace.prices??{});
 const quotes=entries.filter(([,quote])=>quote?.source!=='demo');
 if(!removedItems&&quotes.length===entries.length)return workspace;
 return {...workspace,inventory,prices:removedItems&&!inventory.length?{}:Object.fromEntries(quotes)};
}
function skin(i){return skinsById.get(i.skinId);}
function itemLocation(item){return item.storageUnit?`unit:${item.storageUnit}`:'main';}
function scopedInventory(){
 const rarity=rarityScope.value,location=locationScope.value;
 if(!rarity&&!location)return state.inventory;
 return state.inventory.filter(item=>{
  const finish=skin(item);
  return (!rarity||String(finish?.rarity)===rarity)&&(!location||itemLocation(item)===location);
 });
}
function updateScopeOptions(saved={}){
 const rarities=new Set(),locations=new Map();
 for(const item of state.inventory){
  const finish=skin(item);
  if(!finish)continue;
  rarities.add(finish.rarity);
  locations.set(itemLocation(item),item.storageUnit||'Main inventory');
 }
 const options=[
  [rarityScope,'All rarities',rarityNames.flatMap((label,id)=>rarities.has(id)?[[String(id),label]]:[]),saved.rarity],
  [locationScope,'All locations',[...locations].sort((a,b)=>a[1].localeCompare(b[1])),saved.location],
 ];
 for(const [control,label,entries,selected] of options){
  control.innerHTML=`<option value="">${label}</option>${entries.map(([id,name])=>{
   const rarity=control===rarityScope?` data-rarity="${esc(id)}"`:'';
   return `<option value="${esc(id)}"${rarity}>${esc(name)}</option>`;
  }).join('')}`;
  control.value=entries.some(([id])=>id===selected)?selected:'';
 }
}
function saveScope(){
 try{localStorage.setItem(scopeKey,JSON.stringify({rarity:rarityScope.value,location:locationScope.value}));}catch{}
}
function wear(f){return f<.07?'Factory New':f<.15?'Minimal Wear':f<.38?'Field-Tested':f<.45?'Well-Worn':'Battle-Scarred';}
function name(i){const s=skin(i);return s?`${i.souvenir?'Souvenir ':i.stattrak?'StatTrak™ ':''}${s.name} (${wear(i.float)})`:i.name||'Unknown skin';}
function isRecentSteamQuote(quote,time){
 const age=time-Date.parse(quote?.timestamp);
 return quote?.source==='steam-lowest-listing'&&quote.currency==='USD'&&Number.isFinite(quote.price)&&quote.price>0&&age>=0&&age<resumablePriceAge;
}
function saveMarketCache(cache){
 try{
  const latest=[...cache].sort(([,a],[,b])=>Date.parse(b.timestamp)-Date.parse(a.timestamp)).slice(0,4000);
  localStorage.setItem(marketCacheKey,JSON.stringify(latest));
 }catch{}
}
function rememberMarketQuotes(){
 const cache=new Map();
 if(standalone)return cache;
 const now=Date.now();
 let saved=[];
 try{const parsed=JSON.parse(localStorage.getItem(marketCacheKey));if(Array.isArray(parsed))saved=parsed;}catch{}
 for(const entry of [...saved,...Object.entries(state.prices)]){
  if(!Array.isArray(entry))continue;
  const [name,quote]=entry;
  if(typeof name!=='string'||name.length>200||!isRecentSteamQuote(quote,now))continue;
  if(cache.has(name)&&Date.parse(cache.get(name).timestamp)>Date.parse(quote.timestamp))continue;
  const {price,currency,source,timestamp}=quote;
  cache.set(name,{price,currency,source,timestamp});
 }
 saveMarketCache(cache);
 return cache;
}
function priceableInventory(inventory=scopedInventory()){
 return statTrakControl.checked?inventory.filter(item=>!item.stattrak):inventory;
}
function missingPriceNames(inventory=scopedInventory()){
 const prices=activePrices();
 return [...new Set([...priceableInventory(inventory).filter(i=>i.overridePrice===undefined).map(name),...(result?.missing??[])])].filter(marketName=>!Object.hasOwn(prices,marketName));
}
function inventoryCategory(item,finish,group){
 switch(group){
  case 'rarity':
   return {key:rarityNames[finish?.rarity]?finish.rarity:rarityNames.length,label:rarityNames[finish?.rarity]??'Unknown rarity'};
  case 'collection':
   return {key:finish?.collection??'',label:finish?.collectionName??finish?.collection??'Unknown collection'};
  case 'weapon': {
   const [weapon,finishName]=(finish?.name??'').split(' | ',2);
   const label=finishName?weapon:'Unknown weapon';
   return {key:label,label};
  }
  case 'storage': {
   const unit=item.storageUnit?String(item.storageUnit):'';
   const label=unit.toLowerCase()==='main inventory'?`${unit} (storage unit)`:unit||'Main inventory';
   return {key:itemLocation(item),label};
  }
  default:
   return {key:'',label:''};
 }
}
function compareInventoryValues(a,b,direction){
 if(a===undefined||b===undefined)return Number(a===undefined)-Number(b===undefined);
 return direction*(typeof a==='number'?a-b:inventoryCollator.compare(a,b));
}
function displayedFloat(value){
 const rounded=value.toFixed(6);
 return value<0.01&&(Number(rounded)===0.01||(value>0&&Number(rounded)===0))?String(value):rounded;
}
function lowFloatLabel(value){
 return Number.isFinite(value)&&value<0.01?'<small class="low-float" title="Market quotes use wear tiers. Check for an exact-float premium.">Low float</small>':'';
}
function inventoryRow({item,name,float,price}){
 const variant=item.souvenir?'<small>Souvenir</small>':'';
 const storage=item.storageUnit?`<small>Stored · ${esc(item.storageUnit)}</small>`:'';
 const floatSource=item.floatSource?`<small>${esc(item.floatSource)}</small>`:'';
 return `<tr><td>${esc(name)}${variant}${storage}</td><td title="${float??''}">${float===undefined?'Missing':displayedFloat(float)}${lowFloatLabel(float)}${floatSource}</td><td>${assetField(item,price)}</td><td>${esc(item.assetId)}</td></tr>`;
}
function drawInventory(inventory){
 if(!$('#inventory-items').open)return;
 const q=$('#filter').value.trim().toLowerCase();
 const prices=activePrices();
 const group=inventoryGroup.value,sort=inventorySort.value;
 const direction=inventoryDirection.value==='desc'?-1:1;
 const groups=new Map();
 let matches=0;
 for(const item of inventory??scopedInventory()){
  const finish=skin(item);
  const marketName=name(item);
  if(q&&!`${marketName} ${finish?.collectionName??''} ${rarityNames[finish?.rarity]??''} ${item.storageUnit||'Main inventory'}`.toLowerCase().includes(q))continue;
  const category=inventoryCategory(item,finish,group);
  if(!groups.has(category.key))groups.set(category.key,{...category,rows:[]});
  const float=Number.isFinite(item.float)?item.float:undefined;
  const quote=prices[marketName];
  const price=item.overridePrice??(Number.isFinite(quote?.price)?quote.price:undefined);
  groups.get(category.key).rows.push({item,name:marketName,float,price});
  matches++;
 }
 const matchCount=$('#inventory-match-count');
 matchCount.hidden=!q;
 const summary=q?`${matches.toLocaleString()} matching ${matches===1?'skin':'skins'}`:'';
 if(matchCount.textContent!==summary)matchCount.textContent=summary;
 const categories=[...groups.values()].sort((a,b)=>{
  if(group==='rarity')return a.key-b.key;
  if(group==='storage'&&(a.key==='main'||b.key==='main'))return a.key==='main'?-1:1;
  return inventoryCollator.compare(a.label,b.label);
 });
 const bodies=categories.map(({key,label,rows})=>{
  if(sort!=='inventory')rows.sort((a,b)=>compareInventoryValues(a[sort],b[sort],direction));
  else if(direction<0)rows.reverse();
  const rarity=group==='rarity'&&key<rarityNames.length?` data-rarity="${key}"`:'';
  const heading=label?`<tr class="inventory-group-heading"${rarity}><th scope="rowgroup" colspan="4">${esc(label)} <small>${rows.length}</small></th></tr>`:'';
  return `<tbody>${heading}${rows.map(inventoryRow).join('')}</tbody>`;
 }).join('');
 $('#inventory-grid').innerHTML=bodies?`<table><thead><tr><th scope="col">Skin</th><th scope="col">Float</th><th scope="col">Price</th><th scope="col">Asset ID</th></tr></thead>${bodies}</table>`:`<p class="empty">${state.inventory.length?'No matching items.':'No inventory loaded.'}</p>`;
}
function refresh(){
 const selected=scopedInventory();
 const prices=activePrices();
 const quotes=Object.values(prices);
 const sources=new Set(quotes.map(q=>q.source));
 $('#price-label').textContent=priceSource==='csroi'?'USD · CSROI estimates':sources.size===1&&sources.has('steam-lowest-listing')?'USD · Steam lowest listings':sources.size?'USD · Imported / mixed quotes':'USD';
 const downloadTimes=priceSource==='csroi'?[...new Set(quotes.map(q=>q.timestamp))]:[];
 $('#csroi-download').textContent=downloadTimes.length===1?`Snapshot downloaded ${new Date(downloadTimes[0]).toLocaleString()}.`:downloadTimes.length?'Estimates come from multiple downloads.':'';
 $('#scope-count').hidden=selected===state.inventory;
 $('#scope-count').textContent=`${selected.length} of ${state.inventory.length} skins in scope`;
 $('#count').textContent=selected.length;
 const valid=selected.filter(i=>skin(i)&&Number.isFinite(i.float));let value=0,priced=0;
 valid.forEach(i=>{const amount=i.overridePrice??prices[name(i)]?.price;if(amount!==undefined){value+=amount;priced++;}});
 if(valid.some(i=>i.overridePrice!==undefined))$('#price-label').textContent+=' · Edited inputs';
 $('#value').textContent=priced?money(value):'—';$('#eligible').textContent=`${valid.length} floats · ${priced} priced`;
 const missing=missingPriceNames(selected);
 $('#roi').textContent=!priceRefresh&&!missing.length&&result?.best.length?pct(result.best[0].grossRoi):'—';
 $('#checked').textContent=result?result.checked.toLocaleString():'—';
 const label=$('#search-label');
 label.textContent=!result?.checked?'10 items per contract':priceRefresh||missing.length?'Awaiting prices':
  result.truncated?'Sampled rankings':BigInt(result.pruned??0)>0n?'Exact rankings · bounded search':'Exact rankings · exhaustive search';
 drawInventory(selected);drawResults(missing);
}
let expandedContract=null;
function syncInspectButtons(){
 let opener;
 document.querySelectorAll('.inspect').forEach(button=>{
  const expanded=expandedContract!==null&&result.best[Number(button.dataset.index)]===expandedContract;
  button.ariaExpanded=String(expanded);
  button.textContent=expanded?'Hide contract':'View contract';
  if(expanded)opener=button;
 });
 return opener;
}
function closeDetails(){
 expandedContract=null;
 $('#details').innerHTML='';
 $('#details').onchange=null;
 $('#details').onclick=null;
}
function drawResults(missing){
 closeDetails();
 if(priceRefresh){$('#results').innerHTML='<p class="empty">Rankings appear once pricing is complete.</p>';return;}
 if(state.inventory.length&&!scopedInventory().length){$('#results').innerHTML='<p class="empty">No skins match this scope.</p>';return;}
 if(state.inventory.length&&statTrakControl.checked&&!priceableInventory().length){$('#results').innerHTML='<p class="empty">No standard skins match this scope.</p>';return;}
 if(!result){$('#results').innerHTML=`<p class="empty">${analyzing?'Calculating ROI…':'Load an inventory to calculate ROI.'}</p>`;return;}
 if(result.checked&&missing.length){
  const source=priceSource==='csroi'?'CSROI estimates':'Steam prices';
  $('#results').innerHTML=`<p class="warning">Waiting for ${missing.length} ${missing.length===1?'price':'prices'} before ranking contracts. Refresh ${source} or export the missing price names.</p>`;
  return;
 }
 const pruned=BigInt(result.pruned??0);
 const total=BigInt(result.totalCombinations??result.checked);
 const skipped=pruned>0n?` Ruled out ${pruned.toLocaleString()} that could not improve the rankings.`:'';
 const warning=result.truncated
  ?`<p class="warning">Scored ${result.checked.toLocaleString()} of ${total.toLocaleString()} combinations.${skipped} Unchecked combinations may rank higher.</p>`
  :skipped?`<p>${skipped}</p>`:'';
 $('#results').innerHTML=warning+(result.best.length?result.best.map((base,n)=>{const c=scenario(base);const names=[...new Set(c.inputs.map(i=>skin(i).collectionName.replace(/^The /,'')))];return `<article class="contract-card"><span class="rank">${String(n+1).padStart(2,'0')}</span><button type="button" class="simulate-contract" data-index="${n}" aria-label="Simulate execution of contract ${n+1}">Simulate execution</button><div class="contract-info"><strong>${esc(names.join(' + '))}</strong><p>${esc(['Consumer Grade','Industrial Grade','Mil-Spec','Restricted','Classified'][skin(c.inputs[0]).rarity])} → next tier · ${c.inputs[0].stattrak?'StatTrak':'Standard'} · ${c.outcomes.length} possible outputs${c.edited?' · Edited outputs · original rank':''}</p></div><div class="contract-metrics"><div class="contract-metric"><small>INPUT VALUE</small><strong>${money(c.cost)}</strong></div><div class="contract-metric"><small>EXPECTED OUTPUT</small><strong>${money(c.expected)}</strong></div><div class="contract-metric roi"><small>GROSS ROI</small><strong class="${c.grossRoi<0?'negative':''}">${pct(c.grossRoi)}</strong></div></div><div class="contract-actions"><button class="secondary inspect" aria-controls="details" aria-expanded="false" data-index="${n}">View contract</button><button type="button" class="secondary execute-contract" data-index="${n}" aria-label="Mark contract ${n+1} executed">Mark executed</button></div><div class="execution-note" id="execution-${n}" hidden><span id="execution-description-${n}">Remove these 10 skins for this session and recalculate? No Steam trade is made and no output is added. Reload to restore.</span> <button type="button" class="secondary cancel-execution">Cancel</button></div></article>`;}).join(''):`<div class="empty"><p>${result.checked?'Missing prices. Refresh Steam prices to calculate ROI.':'Requires 10 skins of the same rarity and StatTrak status, with floats.'}</p></div>`);
 document.querySelectorAll('.simulate-contract').forEach(button=>{
  const index=Number(button.dataset.index);
  const base=result.best[index];
  button.onclick=()=>simulateContract(base,index+1);
 });
 document.querySelectorAll('.execute-contract').forEach(button=>{
  const contract=result.best[Number(button.dataset.index)];
  const n=Number(button.dataset.index);
  const note=$('#execution-'+n);
  const cancel=note.querySelector('.cancel-execution');
  const toggle=confirming=>{
   note.hidden=!confirming;
   button.textContent=confirming?'Confirm removal':'Mark executed';
   button.setAttribute('aria-label',confirming?'Confirm removal for contract '+(n+1):'Mark contract '+(n+1)+' executed');
   if(confirming)button.setAttribute('aria-describedby','execution-description-'+n);
   else button.removeAttribute('aria-describedby');
  };
  cancel.onclick=()=>{toggle(false);button.focus();};
  button.onclick=()=>{
   if(inventoryBusy||analyzing||priceRefresh||!result?.best.includes(contract))return;
   if(!note.hidden)return markExecuted(contract);
   toggle(true);
  };
 });
 document.querySelectorAll('.inspect').forEach(button=>button.onclick=()=>{
  const contract=result.best[Number(button.dataset.index)];
  if(contract!==expandedContract)return details(contract);
  closeDetails();
  syncInspectButtons();
 });
}
function drawOutcome(outcomes,roll=Math.random()){
 let cumulative=0;
 for(const outcome of outcomes){
  cumulative+=outcome.probability;
  if(roll<cumulative)return outcome;
 }
 // Decimal probabilities can sum to slightly less than one.
 return outcomes.at(-1);
}
function simulateContract(base,rank){
 if(inventoryBusy||analyzing||priceRefresh||!result?.best.includes(base))return;
 const contract=scenario(base);
 const outcome=drawOutcome(contract.outcomes);
 const dialog=document.createElement('dialog');
 dialog.className='simulation';
 dialog.setAttribute('aria-labelledby','simulation-heading');
 dialog.innerHTML=`<small>CONTRACT ${rank} · SIMULATION</small>
  <h2 id="simulation-heading">Simulated outcome</h2>
  ${contractSkin(outcome)}
  <dl><div><dt>Float</dt><dd>${displayedFloat(outcome.float)}</dd></div>
  <div><dt>Chance</dt><dd>${(outcome.probability*100).toFixed(2)}%</dd></div>
  <div><dt>Price (USD)</dt><dd>${money(outcome.quote.price)}</dd></div></dl>
  <small>${provenance(outcome.quote)}</small>
  <p>Preview only. Your inventory is unchanged.</p>
  <form method="dialog"><button autofocus>Close</button></form>`;
 dialog.addEventListener('close',()=>dialog.remove(),{once:true});
 dialog.addEventListener('click',event=>{
  if(event.target!==dialog)return;
  const r=dialog.getBoundingClientRect();
  if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)dialog.close();
 });
 document.body.append(dialog);
 dialog.showModal();
 dialog.querySelectorAll('.contract-skin-image').forEach(img=>img.addEventListener('error',()=>img.remove(),{once:true}));
 if(typeof globalThis.CounterSHostedImages==='function')globalThis.CounterSHostedImages(dialog);
}
function markExecuted(contract){
 if(inventoryBusy||analyzing||priceRefresh||!result?.best.includes(contract))return;
 const ids=new Set(contract.inputs.map(item=>String(item.assetId)));
 const used=item=>ids.has(String(item.assetId));
 const selected=scopedInventory();
 if(ids.size!==10||selected.filter(used).length!==10||state.inventory.filter(used).length!==10){
  return notice('Could not match all 10 assets. Reload your inventory and try again.',true);
 }
 return changeInventory(async()=>{
  const remaining=selected.filter(item=>!used(item));
  const analysis=remaining.length?await analyzeWorkspace({...state,inventory:remaining}):null;
  savedInventory().forEach((item,index)=>{
   if(used(item))executedAssets.set(index,item);
  });
  state.inventory=state.inventory.filter(item=>!used(item));
  scenarios.clear();
  result=analysis;
  refresh();
  notice('Marked contract executed. Removed 10 skins for this session only. Reload to restore.');
 });
}
function provenance(q){
 if(!q)return 'Missing quote';
 if(q.source==='manual')return 'Inventory override';
 if(q.source==='scenario')return 'This contract only';
 const time=esc(new Date(q.timestamp).toLocaleString());
 if(q.source==='csroi-estimate')return `CSROI estimate · snapshot downloaded ${time} · quote time unknown`;
 return `${esc(q.source)} · ${time}${Date.now()-Date.parse(q.timestamp)>86400000?' · STALE (>24h)':''}`;
}
function contractSkin(item,metadata=''){
 const image=skin(item)?.image;
 const thumbnail=!standalone&&typeof image==='string'&&/^https:\/\/community\.akamai\.steamstatic\.com\/economy\/image\/[A-Za-z0-9_-]+$/.test(image)
  ?`<img class="contract-skin-image" ${typeof globalThis.CounterSHostedImages==='function'?'data-src':'src'}="/api/skin-image?id=${encodeURIComponent(item.skinId)}" alt="" width="80" height="52" loading="lazy" decoding="async" referrerpolicy="no-referrer">`:'';
 return `<div class="contract-skin">${thumbnail}<span>${esc(item.name)}${metadata}</span></div>`;
}
// Inventory edits belong to a physical asset. Output scenarios are deliberately
// separate from provider quotes and never enter the ranking engine.
const scenarios=new Map();
function contractKey(c){
 return JSON.stringify([priceSource,$('#float-rule').value,c.inputs.map(i=>String(i.assetId)).sort()]);
}
function priceField(kind,id,label,amount,manual,base){
 const formatted=amount===undefined?'Missing':money(amount);
 const original=base===undefined?'no quote':money(base);
 const note=manual?'<small class="price-custom">Edited · '+(base===undefined?'no market quote':original+' base')+'</small>':'';
 return `<label class="price-field"><span>$</span><input type="text" inputmode="decimal" aria-label="${esc(label)} USD" data-${kind}-price="${esc(id)}" value="${esc(amount??'')}" placeholder="Missing" title="${formatted} · Clear to restore the market price"></label>${note}`;
}
function assetField(item,amount){
 return priceField('asset',item.assetId,name(item)+' · '+item.assetId,amount,item.overridePrice!==undefined,activePrices()[name(item)]?.price);
}
function scenario(c){
 const edits=scenarios.get(contractKey(c));
 if(!edits)return c;
 const outcomes=c.outcomes.map(o=>edits.has(o.skinId)?{...o,quote:{price:edits.get(o.skinId),source:'scenario'}}:o);
 const expected=outcomes.reduce((total,o)=>total+o.probability*o.quote.price,0);
 const winChance=outcomes.reduce((total,o)=>total+(o.quote.price>c.cost?o.probability:0),0);
 return {...c,outcomes,expected,winChance,grossRoi:(expected-c.cost)/c.cost,edited:true};
}
function readPrice(field){
 const value=field.value.trim();
 if(!value)return undefined;
 if(!/^(?:\d{1,10}(?:\.\d{1,2})?|\.\d{1,2})$/.test(value)||Number(value)<=0)
  throw Error('Enter a positive USD price with up to two decimal places, or clear the field to reset it.');
 return Number(value);
}
async function changeAssetPrice(field){
 if(inventoryBusy||analyzing||priceRefresh)return;
 const item=state.inventory.find(row=>String(row.assetId)===field.dataset.assetPrice);
 if(!item)return;
 const previous=item.overridePrice??activePrices()[name(item)]?.price;
 try{
  const value=readPrice(field);
  if(value===item.overridePrice){
   field.value=previous??'';
   return;
  }
  const updated={...item};
  if(value===undefined)delete updated.overridePrice;
  else updated.overridePrice=value;
  analyzing=true;
  updateControls();
  const replace=row=>row===item?updated:row;
  const analysis=await analyzeWorkspace({...state,inventory:scopedInventory().map(replace)});
  state.inventory=state.inventory.map(replace);
  result=analysis;
  const openContract=expandedContract;
  refresh();
  announceResults();
  persist();
  if(openContract&&!missingPriceNames().length){
   const same=result.best.find(c=>contractKey(c)===contractKey(openContract));
   if(same)details(same,false);
   else notice('Input price updated. This contract is no longer in the top ten.');
  }
 }catch(error){
  field.value=previous??'';
  notice(error.message,true);
 }finally{analyzing=false;updateControls();}
}
$('#inventory-grid').onchange=({target})=>changeAssetPrice(target);
function commitOnEnter(event){
 if(event.key==='Enter'&&event.target.matches('.price-field input')){
  event.preventDefault();
  event.target.blur();
 }
}
$('#inventory-grid').onkeydown=commitOnEnter;
$('#details').onkeydown=commitOnEnter;
function editContractPrice(base,target){
 if(target.dataset.assetPrice!==undefined)return changeAssetPrice(target);
 const index=Number(target.dataset.outputPrice);
 if(!Number.isInteger(index)||!base.outcomes[index]||inventoryBusy||analyzing||priceRefresh)return;
 const outcome=base.outcomes[index].skinId;
 const key=contractKey(base);
 const edits=scenarios.get(key)??new Map();
 try{
  const value=readPrice(target);
  if(value===undefined)edits.delete(outcome);
  else edits.set(outcome,value);
  if(edits.size)scenarios.set(key,edits);
  else scenarios.delete(key);
  drawResults(missingPriceNames());
  details(base,false);
 }catch(error){
  target.value=edits.get(outcome)??base.outcomes[index].quote.price;
  notice(error.message,true);
 }
}
function details(base,scroll=true){
 expandedContract=base;
 const opener=syncInspectButtons();
 const c=scenario(base);
 const panel=$('#details');
 const inputs=c.inputs.map(i=>{
  const asset=`<small>${esc(i.assetId)}</small>${i.storageUnit?`<small>Stored · ${esc(i.storageUnit)}</small>`:''}`;
  return `<tr><td>${contractSkin(i,asset)}</td><td>${displayedFloat(i.float)}${lowFloatLabel(i.float)}</td><td>${assetField(i,i.quote.price)}<small>${provenance(i.quote)}</small></td></tr>`;
 }).join('');
 const outputs=c.outcomes.map((o,index)=>`<tr><td>${contractSkin(o)}</td><td>${displayedFloat(o.float)}${lowFloatLabel(o.float)}</td><td class="prob">${(o.probability*100).toFixed(2)}%</td><td>${priceField('output',index,o.name,o.quote.price,o.quote.source==='scenario',base.outcomes[index].quote.price)}<small>${provenance(o.quote)}</small></td><td>${money(o.quote.price*o.probability)}</td></tr>`).join('');
 panel.innerHTML=`<div class="detail-panel">
  ${[...c.inputs,...c.outcomes].some(s=>s.float<0.01)?'<p class="warning">Low float below 0.01. Prices use wear tiers unless edited. A premium on inputs could lower ROI, and a premium on outputs could raise it.</p>':''}
  <p>Inputs <strong>${money(c.cost)}</strong> · Expected output <strong>${money(c.expected)}</strong> · Gross ROI <strong>${pct(c.grossRoi)}</strong>${c.edited?' · Edited outputs · original rank':''}</p>
  <p>Gross expected profit: <span class="${c.expected<c.cost?'negative':'green'}">${money(c.expected-c.cost)}</span> · Profit probability: ${(c.winChance*100).toFixed(1)}%.</p>
  <p>Input prices update inventory and rerank contracts. Output prices change only this contract. Clear a price to reset it.</p>
  <div class="table-label">Inputs</div>
  <div class="table-wrap"><table><thead><tr><th>Skin / asset</th><th>Float</th><th>Price / source</th></tr></thead><tbody>${inputs}</tbody></table></div>
  <div class="table-label">Outputs</div>
  <div class="table-wrap"><table><thead><tr><th>Output skin</th><th>Float</th><th>Probability</th><th>Price / source</th><th>EV contribution</th></tr></thead><tbody>${outputs}</tbody></table></div>
  <button type="button" class="secondary collapse-contract" aria-controls="details"><span aria-hidden="true">↑</span> Collapse contract</button>
 </div>`;
 panel.onclick=({target})=>{
  if(!target.closest('.collapse-contract'))return;
  closeDetails();
  syncInspectButtons();
  opener.focus({preventScroll:true});
  opener.scrollIntoView({block:'center'});
 };
 panel.onchange=({target})=>editContractPrice(base,target);
 panel.querySelectorAll('.contract-skin-image').forEach(img=>img.addEventListener('error',()=>img.remove(),{once:true}));
 if(typeof globalThis.CounterSHostedImages==='function')globalThis.CounterSHostedImages(panel);
 if(scroll)panel.scrollIntoView({behavior:'smooth',block:'start'});
}
async function analyzeWorkspace(workspace,signal,{source=priceSource,validateAlternate=false}={}){
 const {inventory}=workspace;
 const data={inventory,prices:activePrices(workspace,source),priceSource:source,floatRule:$('#float-rule').value,disableStatTrak:false};
 if(validateAlternate)data.alternatePrices=activePrices(workspace,source==='csroi'?'steam':'csroi');
 const all=await post('/api/analyze',data,signal);
 if(!inventory.some(item=>item.stattrak))return all;
 const standard=await post('/api/analyze',{...data,disableStatTrak:true},signal);
 const requiredPriceNames=[...new Set([...all.requiredPriceNames,...standard.requiredPriceNames])];
 return selectedView({all,standard,requiredPriceNames});
}
function selectedView(views){
 const active=statTrakControl.checked?views.standard:views.all;
 return {...active,views,requiredPriceNames:views.requiredPriceNames};
}
function announceResults(){
 const sources=new Set(Object.values(activePrices()).map(q=>q.source));
 const missing=missingPriceNames().length;
 const status=result.checked&&missing?`${missing} missing ${missing===1?'price':'prices'}`:`${result.best.length} ranked`;
 const pricing=priceSource==='csroi'?'CSROI estimates · gross ROI.':`${sources.has('steam-lowest-listing')?'Steam lowest listings · gross ROI. ':''}${sources.has('steam-history')?'Aggregated Steam history. ':''}${[...sources].some(s=>s!=='steam-lowest-listing')?'Imported prices unverified.':''}`;
 notice(`${result.checked.toLocaleString()} contracts checked · ${status}. ${pricing}`);
}
async function run({announce=true}={}){
 const b=$('#analyze');analyzing=true;b.textContent='Calculating…';updateControls();
 try{
  result=await analyzeWorkspace({...state,inventory:scopedInventory()});
  if(announce){refresh();announceResults();}
 }catch(e){notice(e.message,true);}finally{analyzing=false;b.textContent='Calculate ROI';updateControls();}
}
async function refreshCsroiPrices(selected,controller){
 const {signal}=controller;
 try{
  notice('Downloading CSROI estimates…');
  const plan=result?.requiredPriceNames?result:await analyzeWorkspace({inventory:selected},signal);
  // Include overridden names in the same bulk download for a current reset price.
  const inventoryNames=new Set(selected.map(name));
  const names=[...new Set([...(plan.requiredPriceNames??plan.missing),...inventoryNames])];
  const {downloadedAt,quotes}=await post('/api/prices/csroi',{names},signal);
  const requested=new Set(names);
  const retained=Object.entries(state.csroiPrices).filter(([name,quote])=>!requested.has(name)&&quote.timestamp===downloadedAt);
  const csroiPrices=Object.fromEntries([...retained,...Object.entries(quotes)]);
  const analysis=await analyzeWorkspace({inventory:selected,csroiPrices},signal);
  if(signal.aborted)throw signal.reason;
  state.csroiPrices=csroiPrices;
  result=analysis;
  persist();

  const missing=names.filter(name=>!Object.hasOwn(csroiPrices,name));
  const missingInputs=missing.filter(name=>inventoryNames.has(name)).length;
  const missingOutputs=missing.length-missingInputs;
  notice(`CSROI estimates · ${names.length-missing.length} of ${names.length} quotes available.${missing.length?` Missing ${missingInputs} inventory and ${missingOutputs} output quotes.`:''}${analysis.truncated?' Partial contract search.':''}`,!!missing.length);
 }catch(error){notice(signal.aborted?'Price refresh stopped.':error.message,true);}
 finally{priceRefresh=null;updateControls();refresh();}
}
$('#refresh-prices').onclick=async()=>{
 if(priceRefresh){priceRefresh.abort();return;}
 if(standalone||inventoryBusy||analyzing||(priceSource==='steam'&&priceRetryAt>Date.now()))return;
 const selected=scopedInventory();
 if(!selected.length){
  notice(state.inventory.length?'No skins match this scope.':'Import inventory with floats first.',true);
  return;
 }
 const controller=new AbortController();priceRefresh=controller;
 updateControls();refresh();
 if(priceSource==='csroi')return refreshCsroiPrices(selected,controller);
 priceRetryAt=0;
 try{localStorage.removeItem(priceRetryKey);}catch{}
 const previousPrices=state.prices;
 let marketCache;
 let fetched=0,missing=0,reused=0,retained=0,inventoryRemaining=0,outputRemaining=0,problem='',applied=false;
 const remainingText=()=>{
  const inventory=inventoryRemaining===1?'inventory skin quote':'inventory skin quotes';
  const outputs=outputRemaining===1?'trade-up output quote':'trade-up output quotes';
  return `${inventoryRemaining} ${inventory} left · ${outputRemaining} ${outputs} left`;
 };
 try{
  notice('Finding input and output prices…');
  // The last analysis already knows every quote required for this inventory and float rule.
  const plan=result?.requiredPriceNames?result:await analyzeWorkspace({inventory:selected,prices:{}},controller.signal);
  // Price the names needed for the first evaluated contracts before other holdings.
  const inventoryNames=new Set(selected.filter(i=>i.overridePrice===undefined).map(name));
  const names=[...new Set([...(plan.requiredPriceNames??plan.missing),...inventoryNames])];
  marketCache=rememberMarketQuotes();
  const lookupTime=Date.now();
  const lookup=names.filter(name=>!marketCache.has(name)||lookupTime-Date.parse(marketCache.get(name).timestamp)>=reusablePriceAge);
  if(lookup.length){
   try{
    const shared=await post('/api/prices/cached',{names:lookup},controller.signal);
    const checkedAt=Date.now();
    for(const name of lookup){
     const quote=shared[name],cached=marketCache.get(name);
     if(isRecentSteamQuote(quote,checkedAt)&&(!cached||Date.parse(quote.timestamp)>Date.parse(cached.timestamp)))marketCache.set(name,quote);
    }
   }catch(error){if(controller.signal.aborted)throw error;}
  }
  const time=Date.now();
  const available=new Map();
  let fillingGaps=false;
  for(const marketName of names){
   const saved=state.prices[marketName],cached=marketCache.get(marketName);
   const recent=isRecentSteamQuote(saved,time);
   if(!recent)fillingGaps=true;
   if(recent&&(!cached||Date.parse(saved.timestamp)>=Date.parse(cached.timestamp)))available.set(marketName,saved);
   else if(cached)available.set(marketName,cached);
  }
  // Finish filling gaps before refreshing older quotes from an interrupted run.
  const reusable=new Set();
  for(const [marketName,quote] of available){
   if(fillingGaps||time-Date.parse(quote.timestamp)<reusablePriceAge)reusable.add(marketName);
  }
  // Keep usable quotes visible until a replacement quote or an unavailable listing arrives.
  if(selected===state.inventory){
   state.prices=Object.fromEntries(available);
   const requested=new Set(names);
   for(const item of selected){
    if(item.overridePrice===undefined)continue;
    const key=name(item);
    if(!requested.has(key)&&isRecentSteamQuote(previousPrices[key],time))state.prices[key]=previousPrices[key];
   }
  }
  else{
   state.prices={...previousPrices};
   for(const name of names){
    if(available.has(name))state.prices[name]=available.get(name);
    else delete state.prices[name];
   }
  }
  const pending=names.filter(marketName=>!reusable.has(marketName));
  reused=reusable.size;
  retained=available.size-reused;
  inventoryRemaining=pending.filter(marketName=>inventoryNames.has(marketName)).length;
  outputRemaining=pending.length-inventoryRemaining;
  applied=true;persist();refresh();
  for(const marketName of pending){
   notice(`Steam prices · ${fetched} new · ${reused} reused · ${remainingText()}.`);
   const query=new URLSearchParams({name:marketName});
   const hadQuote=Object.hasOwn(state.prices,marketName);
   try{state.prices[marketName]=await api('/api/price?'+query,{signal:controller.signal});fetched++;}
   catch(e){
    if(controller.signal.aborted||e.status!==404)throw e;
    delete state.prices[marketName];
    if(marketCache.delete(marketName))saveMarketCache(marketCache);
    missing++;
   }
   if(hadQuote)retained--;
   persist();
   if(inventoryNames.has(marketName))inventoryRemaining--;else outputRemaining--;
  }
 }catch(e){
  if(!controller.signal.aborted&&e.status===429){
   const delay=Number.isFinite(e.retryAfter)&&e.retryAfter>0?e.retryAfter:120;
   priceRetryAt=Date.now()+delay*1000;
   try{localStorage.setItem(priceRetryKey,String(priceRetryAt));}catch{}
   problem=fetched?'Steam Market pricing paused after a rate limit.':'Steam Market pricing paused after a rate limit before the first new quote.';
  }else problem=controller.signal.aborted?'Price refresh stopped.':e.message;
 }
 finally{
  if(applied){
   const entries=Object.entries(state.prices);
   const changed=entries.length!==Object.keys(previousPrices).length||entries.some(([name,quote])=>previousPrices[name]!==quote);
   if(!result||changed)await run({announce:false});
  }
  const remaining=inventoryRemaining||outputRemaining;
  const summary=applied?`${fetched} new · ${reused} reused${retained?` · ${retained} previous quotes kept`:''}${missing?` · ${missing} unavailable`:''}${remaining?` · ${remainingText()}`:''}.`:'Previous prices retained.';
  notice([summary,problem,result?.truncated?'Partial contract search.':''].filter(Boolean).join(' '),!!problem);
  priceRefresh=null;updateControls();refresh();
 }
};
async function changeInventory(work){
 inventoryBusy=true;updateControls();
 try{await work();}catch(e){notice(e.message,true);}finally{inventoryBusy=false;updateControls();}
}
async function applyWorkspace(next,{useMarketCache=false,append=false}={}){
 // The saved workspace also restores session-only removals on reload.
 if(append&&next.inventory.length+executedAssets.size>2000)throw Error('Saved inventory cannot exceed 2,000 items, including skins marked executed this session.');
 next=removeLegacyDemo(next);
 const cache=rememberMarketQuotes();
 const prices=next.prices??{};
 const csroiPrices=next.csroiPrices??(useMarketCache?state.csroiPrices:{});
 const source=next.priceSource??priceSource;
 const workspace={inventory:next.inventory,prices:useMarketCache?{...Object.fromEntries(cache),...prices}:prices,csroiPrices};
 const analysis=await analyzeWorkspace(workspace,undefined,{source,validateAlternate:true});
 if(useMarketCache){
  const names=new Set([...workspace.inventory.map(name),...(analysis.requiredPriceNames??[]),...Object.keys(prices)]);
  workspace.prices=Object.fromEntries(Object.entries(workspace.prices).filter(([marketName])=>names.has(marketName)));
  if(!next.csroiPrices)workspace.csroiPrices=Object.fromEntries(Object.entries(csroiPrices).filter(([name])=>names.has(name)));
 }
 if(!append)executedAssets.clear();
 scenarios.clear();priceSource=source;state=workspace;result=analysis;updateScopeOptions();saveScope();$('#filter').value='';persist();refresh();updateControls();
 if(next.report){
  const {imported,unsupported,missingFloat,invalidFloat}=next.report;
  const skipped=[unsupported&&`${unsupported} outside the weapon catalog`,missingFloat&&`${missingFloat} without floats`,invalidFloat&&`${invalidFloat} with invalid floats`].filter(Boolean);
  const retained=next.inventory.slice(imported);
  const stored=retained.filter(item=>item.storageUnit).length;
  const manual=retained.length-stored;
  const pricing=priceSource==='csroi'?'CSROI estimates':'Steam prices';
  notice(`Imported ${imported} weapon ${imported===1?'skin':'skins'}.${stored>0?` Kept ${stored} stored ${stored===1?'skin':'skins'}.`:''}${manual>0?` Kept ${manual} manual ${manual===1?'skin':'skins'}.`:''}${skipped.length?` Skipped ${skipped.join(', ')}.`:''} Refresh ${pricing} next.`);
 }else announceResults();
}
$('#analyze').onclick=run;
statTrakControl.onchange=()=>{
 try{localStorage.setItem(statTrakSettingKey,String(statTrakControl.checked));}catch{}
 if(result?.views)result=selectedView(result.views);
 refresh();
 if(result)announceResults();
};
priceSourceSelect.onchange=()=>{
 const source=priceSourceSelect.value==='csroi'?'csroi':'steam';
 if(source===priceSource)return;
 priceSource=source;result=null;notice('');persist();updateControls();refresh();
 if(state.inventory.length)return run();
};
$('#filter').oninput=()=>drawInventory();
let savedInventoryDisplay={};
try{savedInventoryDisplay=JSON.parse(localStorage.getItem(inventoryDisplayKey))??{};}catch{}
inventoryGroup.value=['none','rarity','collection','weapon','storage'].includes(savedInventoryDisplay.group)?savedInventoryDisplay.group:'rarity';
inventorySort.value=['inventory','name','float','price'].includes(savedInventoryDisplay.sort)?savedInventoryDisplay.sort:'inventory';
inventoryDirection.value=savedInventoryDisplay.direction==='desc'?'desc':'asc';
for(const control of [inventoryGroup,inventorySort,inventoryDirection])control.onchange=()=>{
 try{
  localStorage.setItem(inventoryDisplayKey,JSON.stringify({group:inventoryGroup.value,sort:inventorySort.value,direction:inventoryDirection.value}));
 }catch{}
 drawInventory();
};
$('#inventory-items').ontoggle=()=>{
 if($('#inventory-items').open)drawInventory();
 else $('#inventory-grid').textContent='';
};
for(const control of [rarityScope,locationScope])control.onchange=()=>{
 saveScope();result=null;refresh();
 if(state.inventory.length)return run();
};
$('#float-rule').onchange=()=>{result=null;refresh();notice('Float rule changed. Calculate ROI again.');};
if(standalone)$('#import').onchange=e=>{
 const file=e.target.files[0];
 e.target.value='';
 if(!file)return;
 return changeInventory(async()=>{
  if(file.size>2_000_000)throw Error('Import is limited to 2 MB.');
  await applyWorkspace(JSON.parse(await file.text()));
 });
};
$('#manual-form').onsubmit=e=>{
 e.preventDefault();
 return changeInventory(async()=>{
  const text=$('#manual-name').value.trim().toLowerCase();
  const finish=[...skinsById.values()].find(s=>s.name.toLowerCase()===text);
  if(!finish)throw Error('Choose a skin from the catalog.');
  const raw=$('#manual-float').value.trim();
  const float=Number(raw);
  if(!raw||!Number.isFinite(float)||float<finish.min||float>finish.max)
   throw Error('Float must be between '+finish.min+' and '+finish.max+'.');
  const stattrak=$('#manual-stattrak').checked;
  if(stattrak&&!finish.stattrak)throw Error('This skin does not support StatTrak.');
  const item={assetId:'manual-'+crypto.randomUUID(),skinId:finish.id,float,stattrak, floatSource:'manual'};
  await applyWorkspace({...state,inventory:[...state.inventory,item]},{append:true});
  $('#manual-float').value='';
  notice('Added '+name(item)+'.');
 });
};
$('#export').onclick=()=>{const data={...workspaceData(),requiredPriceNames:missingPriceNames()};const url=URL.createObjectURL(new Blob([JSON.stringify(data)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='counters-workspace.json';a.click();URL.revokeObjectURL(url);};
function updateStorageControls(busy){
 const started=storageScan!==null;
 const candidates=storageScan?.candidates.size??0;
 const selected=storageScan?.selected.size??0;
 for(const id of ['#storage-steam-id','#storage-unit-label','#storage-start'])$(id).disabled=busy||started;
 $('#storage-start').hidden=started;
 for(const id of ['#storage-scan','#storage-cancel']){
  $(id).hidden=!started;
  $(id).disabled=busy||!started;
 }
 $('#storage-review').hidden=!candidates;
 $('#storage-add').disabled=busy||!selected;
 const selectAll=$('#storage-select-all');
 selectAll.checked=candidates>0&&selected===candidates;
 selectAll.indeterminate=selected>0&&selected<candidates;
}
function storageNotice(message,error=false){
 const status=$('#storage-status');
 status.textContent=message;status.hidden=!message;status.classList.toggle('error',error);
}
function storageOperation(work){
 if(standalone||inventoryBusy||analyzing||priceRefresh)return;
 return changeInventory(async()=>{
  try{await work();}catch(error){storageNotice(error.message,true);}
 });
}
async function storageSnapshot(steamId){
 const {items}=await api('/api/inventory?'+new URLSearchParams({steamId}));
 if(!Array.isArray(items))throw Error('Steam inventory snapshot is unavailable. Try again.');
 return items;
}
function resetStorageScan(){
 storageScan=null;
 $('#storage-candidates').innerHTML='';
 updateControls();
}
if(!standalone){
 $('#storage-unit-setup').ontoggle=()=>{
  const steamId=$('#storage-steam-id');
  if(!steamId.value)steamId.value=$('#steam-id').value??'';
 };
 $('#storage-scan-form').onsubmit=event=>{
  event.preventDefault();
  if(storageScan)return;
  return storageOperation(async()=>{
   const steamId=$('#storage-steam-id').value.trim();
   if(!/^\d{17}$/.test(steamId))throw Error('Enter a 17-digit SteamID64.');
   const label=$('#storage-unit-label').value.trim().slice(0,120)||'Storage unit';
   storageNotice('Saving a snapshot of the public inventory…');
   const items=await storageSnapshot(steamId);
   storageScan={steamId,label,baseline:new Set(items.map(item=>item.assetId)),candidates:new Map(),selected:new Set()};
   storageNotice('Baseline saved. Use Retrieve Items in CS2, then scan the retrieved skins here.');
  });
 };
 $('#storage-scan').onclick=()=>storageOperation(async()=>{
  if(!storageScan)return;
  const {steamId,label,baseline,candidates,selected}=storageScan;
  candidates.clear();selected.clear();
  $('#storage-candidates').innerHTML='';
  updateControls();
  storageNotice('Scanning the same public inventory…');
  const items=await storageSnapshot(steamId);
  const existing=new Set(savedInventory().map(item=>String(item.assetId)));
  let missingFloats=0;
  for(const row of items){
   if(typeof row.assetId!=='string'||!/^\d{1,30}$/.test(row.assetId)||baseline.has(row.assetId)||existing.has(row.assetId)||candidates.has(row.assetId))continue;
   const finish=skin(row);
   if(!finish)continue;
   if(!Number.isFinite(row.float)||row.float<finish.min||row.float>finish.max){
    missingFloats++;
    continue;
   }
   const item={assetId:row.assetId,skinId:row.skinId,float:row.float,stattrak:row.stattrak===true,souvenir:row.souvenir===true,
    floatSource:'steam-asset-property',storageUnit:label};
   candidates.set(item.assetId,item);
  }
  $('#storage-candidates').innerHTML=[...candidates.values()].map(item=>
   `<label class="storage-candidate"><input type="checkbox" name="storage-skin" value="${esc(item.assetId)}"><span>${esc(name(item))}<small>Float ${esc(item.float)}</small></span></label>`
  ).join('');
  const found=candidates.size;
  const message=found?`Found ${found} new ${found===1?'skin':'skins'}. Select the skins retrieved from the storage unit.`:
   'No new skins with exact floats found. Check that the retrieved items are visible in Steam, then scan again.';
  storageNotice(message+(missingFloats?` Skipped ${missingFloats} without valid floats.`:''));
 });
 $('#storage-candidates').onchange=({target})=>{
  if(target.name!=='storage-skin'||!storageScan?.candidates.has(target.value))return;
  if(target.checked)storageScan.selected.add(target.value);else storageScan.selected.delete(target.value);
  updateControls();
 };
 $('#storage-select-all').onchange=event=>{
  if(!storageScan)return;
  const checked=event.target.checked;
  storageScan.selected=new Set(checked?storageScan.candidates.keys():[]);
  for(const input of $('#storage-candidates').querySelectorAll('input[name="storage-skin"]'))input.checked=checked;
  updateControls();
 };
 $('#storage-cancel').onclick=()=>{
  resetStorageScan();
  storageNotice('');
 };
 $('#storage-add').onclick=()=>storageOperation(async()=>{
  if(!storageScan)return;
  const {candidates,selected}=storageScan;
  if(!selected.size)return;
  const existing=new Set(savedInventory().map(item=>String(item.assetId)));
  const added=[...selected].filter(id=>!existing.has(id)).map(id=>candidates.get(id));
  if(added.length)await applyWorkspace({...state,inventory:[...state.inventory,...added]},{append:true});
  resetStorageScan();
  $('#storage-unit-label').value='';
  storageNotice(`Added ${added.length} storage ${added.length===1?'skin':'skins'}.`);
 });
}
async function loadPublicInventory(steamId){
 notice('Loading weapon skins from your public Steam inventory…');
 const next=await api('/api/inventory?'+new URLSearchParams({steamId,format:'workspace'}));
 const previousById=new Map(savedInventory().map(item=>[String(item.assetId),item]));
 const loaded=next.inventory.map(item=>{
  const previous=previousById.get(item.assetId);
  const storageUnit=previous?.storageUnit;
  if(previous?.overridePrice!==undefined&&previous.skinId===item.skinId&&previous.float===item.float&&!!previous.stattrak===!!item.stattrak)item.overridePrice=previous.overridePrice;
  return storageUnit?{...item,storageUnit}:item;
 });
 const loadedIds=new Set(loaded.map(item=>item.assetId));
 const saved=savedInventory().filter(item=>(item.storageUnit||String(item.assetId).startsWith('manual-'))&&!loadedIds.has(String(item.assetId)));
 await applyWorkspace({...next,inventory:[...loaded,...saved]},{useMarketCache:true});
}
$('#steam-id-form').onsubmit=e=>{
 e.preventDefault();return changeInventory(()=>loadPublicInventory($('#steam-id').value.trim()));
};
$('#clear').onclick=()=>{executedAssets.clear();scenarios.clear();rememberMarketQuotes();state={inventory:[],prices:{},csroiPrices:{}};result=null;updateScopeOptions();saveScope();$('#filter').value='';persist();refresh();notice('Inventory cleared.');};
try{
 skinsById=new Map((await api('/api/catalog')).map(s=>[s.id,s]));
 $('#manual-options').innerHTML=[...skinsById.values()].map(s=>'<option value="'+esc(s.name)+'"></option>').join('');
 let saved=null;
 try{saved=localStorage.getItem('counters-workspace');}catch{notice('Session only. Export inventory to save.');}
 if(saved){
  try{
   const parsed=JSON.parse(saved);
   const cleaned=removeLegacyDemo(parsed);
   const workspace={inventory:cleaned.inventory,prices:cleaned.prices??{},csroiPrices:cleaned.csroiPrices??{}};
   const source=cleaned.priceSource??priceSource;
   const analysis=await analyzeWorkspace(workspace,undefined,{source,validateAlternate:true});
   priceSource=source;state=workspace;
   let savedScope={};
   try{savedScope=JSON.parse(localStorage.getItem(scopeKey))??{};}catch{}
   updateScopeOptions(savedScope);
   const selected=scopedInventory();
   result=state.inventory.length?(selected===state.inventory?analysis:await analyzeWorkspace({...state,inventory:selected})):null;
   if(cleaned!==parsed)persist();
  }
  catch{notice('Saved inventory could not be restored.',true);}
 }
 refresh();if(result)announceResults();
}catch(e){notice('Could not load skin catalog: '+e.message,true);}
finally{inventoryBusy=false;updateControls();}
