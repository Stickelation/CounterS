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
async function api(path,options){if(standalone)return globalThis.CounterSOfflineApi(path,options);const r=await fetch(path,options);const d=await r.json();if(!r.ok)throw Object.assign(Error(d.error||'Request failed.'),{status:r.status,retryAfter:Number(r.headers.get('Retry-After'))});return d;}
function post(path,data,signal){return api(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal});}
function activePrices(workspace=state,source=priceSource){
 return source==='csroi'?workspace.csroiPrices??{}:workspace.prices??{};
}
function workspaceData(){
 const {inventory,prices,csroiPrices}=state;
 return priceSource==='csroi'||Object.keys(csroiPrices).length?{inventory,prices,csroiPrices,priceSource}:{inventory,prices};
}
function persist(){try{localStorage.setItem('counters-workspace',JSON.stringify(workspaceData()));}catch{notice('Session only. Export inventory to save.');}}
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
 return [...new Set([...priceableInventory(inventory).map(name),...(result?.missing??[])])].filter(marketName=>!Object.hasOwn(prices,marketName));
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
 return Number.isFinite(value)&&value<0.01?'<small class="low-float" title="Wear-tier price only. Check for an exact-float premium.">Low float</small>':'';
}
function inventoryRow({item,name,float,price}){
 const variant=item.souvenir?'<small>Souvenir</small>':'';
 const storage=item.storageUnit?`<small>Stored · ${esc(item.storageUnit)}</small>`:'';
 const floatSource=item.floatSource?`<small>${esc(item.floatSource)}</small>`:'';
 return `<tr><td>${esc(name)}${variant}${storage}</td><td title="${float??''}">${float===undefined?'Missing':displayedFloat(float)}${lowFloatLabel(float)}${floatSource}</td><td>${price===undefined?'Missing':money(price)}</td><td>${esc(item.assetId)}</td></tr>`;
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
  const price=Number.isFinite(quote?.price)?quote.price:undefined;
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
 valid.forEach(i=>{const p=prices[name(i)];if(p){value+=p.price;priced++;}});
 $('#value').textContent=priced?money(value):'—';$('#eligible').textContent=`${valid.length} floats · ${priced} priced`;
 const missing=missingPriceNames(selected);
 $('#roi').textContent=!priceRefresh&&!missing.length&&result?.best.length?pct(result.best[0].grossRoi):'—';
 $('#checked').textContent=result?result.checked.toLocaleString():'—';
 const label=$('#search-label');
 label.textContent=!result?.checked?'10 items per contract':priceRefresh||missing.length?'Awaiting prices':
  result.truncated?'Sampled rankings':BigInt(result.pruned??0)>0n?'Exact rankings · bounded search':'Exact rankings · exhaustive search';
 drawInventory(selected);drawResults(missing);
}
function drawResults(missing){
 $('#details').innerHTML='';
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
 $('#results').innerHTML=warning+(result.best.length?result.best.map((c,n)=>{const names=[...new Set(c.inputs.map(i=>skin(i).collectionName.replace(/^The /,'')))];return `<article class="contract-card"><span class="rank">${String(n+1).padStart(2,'0')}</span><div class="contract-info"><strong>${esc(names.join(' + '))}</strong><p>${esc(['Consumer Grade','Industrial Grade','Mil-Spec','Restricted','Classified'][skin(c.inputs[0]).rarity])} → next tier · ${c.inputs[0].stattrak?'StatTrak':'Standard'} · ${c.outcomes.length} possible outputs</p></div><div class="contract-metrics"><div class="contract-metric"><small>INPUT VALUE</small><strong>${money(c.cost)}</strong></div><div class="contract-metric"><small>EXPECTED OUTPUT</small><strong>${money(c.expected)}</strong></div><div class="contract-metric roi"><small>GROSS ROI</small><strong class="${c.grossRoi<0?'negative':''}">${pct(c.grossRoi)}</strong></div></div><button class="secondary inspect" data-index="${n}">View contract</button></article>`;}).join(''):`<div class="empty"><p>${result.checked?'Missing prices. Refresh Steam prices to calculate ROI.':'Requires 10 skins of the same rarity and StatTrak status, with floats.'}</p></div>`);
 document.querySelectorAll('.inspect').forEach(b=>b.onclick=()=>details(result.best[Number(b.dataset.index)]));
}
function provenance(q){
 if(!q)return 'Missing quote';
 const time=esc(new Date(q.timestamp).toLocaleString());
 if(q.source==='csroi-estimate')return `CSROI estimate · snapshot downloaded ${time} · quote time unknown`;
 return `${esc(q.source)} · ${time}${Date.now()-Date.parse(q.timestamp)>86400000?' · STALE (>24h)':''}`;
}
function contractSkin(item,metadata=''){
 const image=skin(item)?.image;
 const thumbnail=!standalone&&typeof image==='string'&&/^https:\/\/community\.akamai\.steamstatic\.com\/economy\/image\/[A-Za-z0-9_-]+$/.test(image)
  ?`<img class="contract-skin-image" src="/api/skin-image?id=${encodeURIComponent(item.skinId)}" alt="" width="80" height="52" loading="lazy" decoding="async" referrerpolicy="no-referrer">`:'';
 return `<div class="contract-skin">${thumbnail}<span>${esc(item.name)}${metadata}</span></div>`;
}
// Manual CSFloat estimates stay in this tab. A quoted wear tier cannot identify
// a particular asset, and a calculated outcome has no Steam asset ID.
const appraisalValues=new Map();
function appraisalKey(item,i){
 return JSON.stringify([i<10?'input':'output',item.assetId,item.skinId,item.name,item.float]);
}
function appraisalPanel(c){
 const rows=[...c.inputs,...c.outcomes];
 const fields=rows.map((item,i)=>{
  const key=appraisalKey(item,i);
  const value=appraisalValues.get(key)??'';
  const label=i<10?'Input '+(i+1):'Output '+(i-9);
  return `<label class="appraisal-row"><span>${label} · ${esc(item.name)}<small>Float ${esc(String(item.float))}${i<10?' · '+esc(item.assetId):' · '+(100*item.probability).toFixed(2)+'%'}${item.float<0.01?' · Low float':''}</small></span><input type="number" min="0.01" step="0.01" inputmode="decimal" placeholder="USD" data-appraisal="${i}" value="${esc(value)}"></label>`;
 });
 return `<details class="setup appraisal"><summary>CSFloat Appraiser · manual comparison</summary>
 <p>Enter the USD reference values you see on <a href="https://csfloat.com/" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">CSFloat</a>. For possible outputs, use estimates from comparable listings. Check the full float, especially below 0.01. CounterS does not fetch appraisals.</p>
 <p>Values stay in this tab until reload. This comparison leaves rankings and saved prices unchanged.</p>
 ${fields.join('')}
 <div class="actions"><strong id="appraisal-summary" aria-live="polite"></strong><button type="button" class="secondary" id="clear-appraisals">Clear comparison</button></div>
 </details>`;
}
function bindAppraisals(c,panel){
 const rows=[...c.inputs,...c.outcomes];
 const keys=rows.map(appraisalKey);
 const summary=$('#appraisal-summary');
 function update(){
  const cents=keys.map(key=>Math.round(Number(appraisalValues.get(key))*100));
  const missing=cents.filter(n=>!Number.isSafeInteger(n)||n<=0).length;
  if(missing){
   summary.textContent=`Enter ${missing} more ${missing===1?'value':'values'} for CSFloat ROI.`;
   return;
  }
  const cost=cents.slice(0,10).reduce((s,n)=>s+n,0)/100;
  const expected=c.outcomes.reduce((s,o,i)=>s+o.probability*cents[10+i],0)/100;
  summary.textContent=`CSFloat comparison · Inputs ${money(cost)} · Expected output ${money(expected)} · Gross ROI ${pct((expected-cost)/cost)}`;
 }
 panel.oninput=({target})=>{
  const i=Number(target.dataset.appraisal);
  if(!Number.isInteger(i)||i<0||i>=keys.length)return;
  const amount=target.value.trim();
  if(/^(?:\d{1,10}(?:\.\d{1,2})?|\.\d{1,2})$/.test(amount)&&Number(amount)>0)appraisalValues.set(keys[i],amount);
  else appraisalValues.delete(keys[i]);
  if(amount&&!appraisalValues.has(keys[i]))summary.textContent="Enter a positive USD amount with up to two decimal places.";
  else update();
 };
 $('#clear-appraisals').onclick=()=>{
  for(const key of keys)appraisalValues.delete(key);
  for(const field of panel.querySelectorAll('[data-appraisal]'))field.value='';
  update();
 };
 update();
}
function details(c){
 const panel=$('#details');
 const inputs=c.inputs.map(i=>{
  const asset=`<small>${esc(i.assetId)}</small>${i.storageUnit?`<small>Stored · ${esc(i.storageUnit)}</small>`:''}`;
  return `<tr><td>${contractSkin(i,asset)}</td><td>${displayedFloat(i.float)}${lowFloatLabel(i.float)}</td><td>${money(i.quote.price)}<small>${provenance(i.quote)}</small></td></tr>`;
 }).join('');
 const outputs=c.outcomes.map(o=>`<tr><td>${contractSkin(o)}</td><td>${displayedFloat(o.float)}${lowFloatLabel(o.float)}</td><td class="prob">${(o.probability*100).toFixed(2)}%</td><td>${money(o.quote.price)}<small>${provenance(o.quote)}</small></td><td>${money(o.quote.price*o.probability)}</td></tr>`).join('');
 panel.innerHTML=`<div class="detail-panel">
  ${[...c.inputs,...c.outcomes].some(s=>s.float<0.01)?'<p class="warning">Low float below 0.01. Prices use wear tiers. A premium on inputs could lower ROI, and a premium on outputs could raise it.</p>':''}
  <p>Gross expected profit: <span class="green">${money(c.expected-c.cost)}</span> · Profit probability: ${(c.winChance*100).toFixed(1)}%.</p>
  ${appraisalPanel(c)}
  <div class="table-label">Inputs</div>
  <div class="table-wrap"><table><thead><tr><th>Skin / asset</th><th>Float</th><th>Price / source</th></tr></thead><tbody>${inputs}</tbody></table></div>
  <div class="table-label">Outputs</div>
  <div class="table-wrap"><table><thead><tr><th>Output skin</th><th>Float</th><th>Probability</th><th>Price / source</th><th>EV contribution</th></tr></thead><tbody>${outputs}</tbody></table></div>
 </div>`;
 bindAppraisals(c,panel);
 panel.querySelectorAll('.contract-skin-image').forEach(img=>img.addEventListener('error',()=>img.remove(),{once:true}));
 panel.scrollIntoView({behavior:'smooth',block:'start'});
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
  const inventoryNames=new Set(selected.map(name));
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
  if(selected===state.inventory)state.prices=Object.fromEntries(available);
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
async function applyWorkspace(next,{useMarketCache=false}={}){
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
 priceSource=source;state=workspace;result=analysis;updateScopeOptions();saveScope();$('#filter').value='';persist();refresh();updateControls();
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
  await applyWorkspace({...state,inventory:[...state.inventory,item]});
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
  const existing=new Set(state.inventory.map(item=>String(item.assetId)));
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
  const existing=new Set(state.inventory.map(item=>String(item.assetId)));
  const added=[...selected].filter(id=>!existing.has(id)).map(id=>candidates.get(id));
  if(added.length)await applyWorkspace({...state,inventory:[...state.inventory,...added]});
  resetStorageScan();
  $('#storage-unit-label').value='';
  storageNotice(`Added ${added.length} storage ${added.length===1?'skin':'skins'}.`);
 });
}
async function loadPublicInventory(steamId){
 notice('Loading weapon skins from your public Steam inventory…');
 const next=await api('/api/inventory?'+new URLSearchParams({steamId,format:'workspace'}));
 const previousById=new Map(state.inventory.map(item=>[String(item.assetId),item]));
 const loaded=next.inventory.map(item=>{
  const storageUnit=previousById.get(item.assetId)?.storageUnit;
  return storageUnit?{...item,storageUnit}:item;
 });
 const loadedIds=new Set(loaded.map(item=>item.assetId));
 const saved=state.inventory.filter(item=>(item.storageUnit||String(item.assetId).startsWith('manual-'))&&!loadedIds.has(String(item.assetId)));
 await applyWorkspace({...next,inventory:[...loaded,...saved]},{useMarketCache:true});
}
$('#steam-id-form').onsubmit=e=>{
 e.preventDefault();return changeInventory(()=>loadPublicInventory($('#steam-id').value.trim()));
};
$('#clear').onclick=()=>{appraisalValues.clear();rememberMarketQuotes();state={inventory:[],prices:{},csroiPrices:{}};result=null;updateScopeOptions();saveScope();$('#filter').value='';persist();refresh();notice('Inventory cleared.');};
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
