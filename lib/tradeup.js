export const rarities = ['Consumer Grade','Industrial Grade','Mil-Spec Grade','Restricted','Classified','Covert'];
export const inventoryLimit=2000;
const wearTiers=['Factory New','Minimal Wear','Field-Tested','Well-Worn','Battle-Scarred'];
const indexes=new WeakMap();
function index(catalog){
 if(indexes.has(catalog))return indexes.get(catalog);
 const byId=new Map(catalog.map(s=>[s.id,s])),pools=new Map();
 for(const s of catalog){const key=`${s.collection}:${s.rarity}`;if(!pools.has(key))pools.set(key,[]);pools.get(key).push(s);}
 const result={byId,pools};indexes.set(catalog,result);return result;
}
function wearIndex(f) { return f < .07 ? 0 : f < .15 ? 1 : f < .38 ? 2 : f < .45 ? 3 : 4; }
export function wear(f) { return wearTiers[wearIndex(f)]; }
function listingName(s, tier, stattrak) { return `${stattrak ? 'StatTrak™ ' : ''}${s.name} (${tier})`; }
export function marketName(s, f, stattrak = false) { return listingName(s,wear(f),stattrak); }
function inputFloat(i,s,rule) { return rule==='normalized'?(i.float-s.min)/(s.max-s.min):i.float; }
function outputFloat(s,avg) { return Math.min(s.max,Math.max(s.min,s.min+avg*(s.max-s.min))); }
export function validateInventory(items, catalog) {
  if (!Array.isArray(items) || items.length > inventoryLimit) throw Error(`Import an array of at most ${inventoryLimit} inventory items.`);
  const {byId}=index(catalog);
  const ids = new Set();
  return items.map((i, n) => {
    const skin = byId.get(i?.skinId);
    if (!skin) throw Error(`Item ${n+1}: unknown skinId.`);
    if (typeof i.float !== 'number' || !Number.isFinite(i.float) || i.float < skin.min || i.float > skin.max) throw Error(`Item ${n+1}: float must be between ${skin.min} and ${skin.max}.`);
    const assetId = String(i.assetId || `import-${n}`);
    if (ids.has(assetId)) throw Error('Duplicate asset ID: '+assetId);
    ids.add(assetId);
    if (i.stattrak && !skin.stattrak) throw Error(`Item ${n+1}: skin does not support StatTrak.`);
    const item={assetId, skinId:skin.id, float:i.float, stattrak:!!i.stattrak, souvenir:!!i.souvenir, floatSource:['csfloat-extension','steam-asset-property'].includes(i.floatSource)?i.floatSource:'imported'};
    if(typeof i.storageUnit==='string'&&i.storageUnit.trim())item.storageUnit=i.storageUnit.trim().slice(0,120);
    return item;
  });
}
export function validateQuotes(quotes, priceSource) {
  if (!quotes || typeof quotes !== 'object' || Array.isArray(quotes)) throw Error('Prices must be an object keyed by Steam market name.');
  for (const [name,q] of Object.entries(quotes)) {
    if (!q || !Number.isFinite(q.price) || q.price <= 0 || q.currency !== 'USD' || !['steam-lowest-listing','steam-last-sale','steam-history','csroi-estimate'].includes(q.source) || !Number.isFinite(Date.parse(q.timestamp))) throw Error(`Invalid USD price, source, or timestamp for ${name}.`);
    if (priceSource && (q.source === 'csroi-estimate') !== (priceSource === 'csroi')) throw Error(`Price source does not match the selected pricing mode for ${name}.`);
  }
  return quotes;
}
export function validateAnalysisQuotes({prices,priceSource='steam',alternatePrices}) {
  if (!['steam','csroi'].includes(priceSource)) throw Error('Choose a supported price source.');
  if (alternatePrices !== undefined) {
    validateQuotes(alternatePrices,priceSource === 'csroi' ? 'steam' : 'csroi');
  }
  return validateQuotes(prices,priceSource);
}
export function contract(items, catalog, quotes, {fee=.15, floatRule='normalized'}={}) {
  if (items.length !== 10) throw Error('A standard contract requires 10 items.');
  const {byId,pools} = index(catalog);
  const skins = items.map(i=>byId.get(i.skinId));
  const rank = skins[0].rarity, st = items[0].stattrak;
  if (rank >= 5 || items.some((i,n)=>i.souvenir || i.stattrak !== st || skins[n].rarity !== rank)) throw Error('Incompatible contract inputs.');
  const avg = items.reduce((sum,i,n)=>sum+inputFloat(i,skins[n],floatRule),0)/10;
  const counts = new Map(); skins.forEach(s=>counts.set(s.collection,(counts.get(s.collection)||0)+1));
  const outcomes = [];
  for (const [collection,count] of counts) {
    const pool = (pools.get(`${collection}:${rank+1}`)||[]).filter(s=>!st || s.stattrak);
    if (!pool.length) throw Error('Collection has no eligible next-tier outputs.');
    for (const s of pool) {
      const float = outputFloat(s,avg);
      const name = marketName(s,float,st);
      outcomes.push({skinId:s.id,name,float,probability:count/10/pool.length,quote:quotes[name]||null});
    }
  }
  const inputs = items.map((i,n)=>({...i,name:marketName(skins[n],i.float,st),quote:quotes[marketName(skins[n],i.float,st)]||null}));
  const missing = [...new Set([...inputs,...outcomes].filter(x=>!x.quote).map(x=>x.name))];
  if (missing.length) return {inputs,outcomes,missing,complete:false};
  const cost=inputs.reduce((s,i)=>s+i.quote.price,0);
  const expected=outcomes.reduce((s,o)=>s+o.probability*o.quote.price,0);
  return {inputs,outcomes,missing,complete:true,cost,expected,netExpected:expected*(1-fee),grossRoi:(expected-cost)/cost,netRoi:(expected*(1-fee)-cost)/cost,profit:expected*(1-fee)-cost,winChance:outcomes.reduce((s,o)=>s+(o.quote.price*(1-fee)>cost?o.probability:0),0)};
}
export function analyze(items,catalog,quotes,options={}) {
  const limit=Number.isSafeInteger(options.limit)&&options.limit>0?options.limit:3_000_000;
  const groups=new Map();
  const {byId,pools}=index(catalog);
  const requiredPriceNames=[],missing=[],listings=new Map(),collectionPools=new Map();
  const {floatRule='normalized'}=options;
  function listing(name){
    if(!listings.has(name))listings.set(name,{name,quote:quotes[name],seen:false});
    return listings.get(name);
  }
  function markRequired(entry,planOnly=false){
    if(!entry.seen){
      entry.seen=true;
      requiredPriceNames.push(entry.name);
    }
    if(!planOnly&&!entry.quote&&!entry.reported){
      entry.reported=true;
      missing.push(entry.name);
    }
  }
  for (const i of items) {
    const s=byId.get(i.skinId);
    if(i.souvenir||s.rarity>=5||(options.disableStatTrak===true&&i.stattrak))continue;
    const collectionKey=`${s.collection}:${s.rarity}:${i.stattrak}`;
    if(!collectionPools.has(collectionKey)){
      const outputs=(pools.get(`${s.collection}:${s.rarity+1}`)??[])
        .filter(output=>!i.stattrak||output.stattrak)
        .map(skin=>({skin,tiers:wearTiers.map(tier=>listing(listingName(skin,tier,i.stattrak)))}));
      collectionPools.set(collectionKey,{outputs,count:0});
    }
    const collection=collectionPools.get(collectionKey);
    if(!collection.outputs.length)continue;
    const key=`${s.rarity}-${i.stattrak}`;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push({item:i,collection,listing:listing(marketName(s,i.float,i.stattrak)),adjustedFloat:inputFloat(i,s,floatRule)});
  }
  const eligible=[...groups.values()].reduce((n,g)=>n+g.length,0);
  const searchGroups=[...groups.values()].filter(pool=>pool.length>=10).map(pool=>({pool}));
  const choose=combinationCounts(Math.max(0,...searchGroups.map(({pool})=>pool.length)));
  let budget=limit;
  const smallestFirst=[...searchGroups].sort((a,b)=>a.pool.length-b.pool.length);
  for(const [index,group] of smallestFirst.entries()){
    const share=Math.floor(budget/(searchGroups.length-index));
    group.total=choose[group.pool.length][10];
    group.check=group.total>BigInt(share)?share:Number(group.total);
    budget-=group.check;
  }

  let checked=0, incomplete=0, totalCombinations=0n, pruned=0n;
  const winners=[],best=[],usedCollections=[];
  function evaluate(picked){
    checked++;
    // Score with precomputed input data. Build full contract details only for contenders.
    let sum=0,cost=0,expected=0,complete=true;
    for(const row of picked){
      markRequired(row.listing);
      if(row.listing.quote)cost+=row.listing.quote.price;else complete=false;
      sum+=row.adjustedFloat;
      if(row.collection.count++===0)usedCollections.push(row.collection);
    }
    const average=sum/10;
    for(const collection of usedCollections){
      const probability=collection.count/10/collection.outputs.length;
      collection.count=0;
      for(const output of collection.outputs){
        const entry=output.tiers[wearIndex(outputFloat(output.skin,average))];
        markRequired(entry);
        if(entry.quote)expected+=entry.quote.price*probability;else complete=false;
      }
    }
    usedCollections.length=0;
    if(!complete){incomplete++;return;}
    if(best.length===10&&(expected-cost)/cost<=best[9].grossRoi)return;
    const c=contract(picked.map(row=>row.item),catalog,quotes,options);
    best.push(c);best.sort((a,b)=>b.grossRoi-a.grossRoi);if(best.length>10)best.pop();
  }

  // Each group has its own top ten and cutoff. Increasing its budget only extends
  // the same traversal, independent of how well another rarity or variant scored.
  for(const {pool,total,check} of searchGroups){
    totalCombinations+=total;
    const end=checked+check;
    const picked=[];
    if(pool.length<=24&&BigInt(check)===total){
      function visit(start){
        if(picked.length===10){evaluate(picked);return;}
        for(let j=start;j<=pool.length-(10-picked.length)&&checked<end;j++){
          picked.push(pool[j]);visit(j+1);picked.pop();
        }
      }
      visit(0);
    }else{
      const bounded=prepareSearch(pool,markRequired);
      const bounds=bounded?prefixBounds(pool):null;
      // A separate work guard prevents an enormous number of internal nodes
      // when almost every leaf is pruned. Do not cut off an exhaustive run.
      let nodes=BigInt(check)===total?Infinity:Math.max(1000,check*3);
      function visit(size,k,cost,value,sum){
        if(checked>=end||--nodes<0)return;
        if(bounds&&best.length===10){
          const minCost=cost+bounds.cost[size][k];
          // The remaining rows also constrain the possible output wear.
          // Round outwards across bins to allow for sum reordering.
          const lo=Math.max(0,Math.floor((sum+bounds.low[size][k]-1e-12)*WEAR_BINS/10));
          const hi=Math.min(WEAR_BINS-1,Math.floor((sum+bounds.high[size][k]+1e-12)*WEAR_BINS/10));
          // Fixed inputs contribute exactly one tenth of their own collection.
          // Give unfilled slots the most valuable collection in this wear range.
          let mixed=k*bounds.peak[lo][hi];
          for(const row of picked)mixed+=row.collection.peak[lo][hi];
          const maxValue=Math.min(value+bounds.value[size][k],mixed/10);
          // All positive sums. Allow for different summation orders and
          // collection probabilities at ties, and skip unstable ratios.
          const ratio=maxValue/minCost;
          if(minCost>1e-200&&Number.isFinite(minCost)&&Number.isFinite(ratio)&&ratio+1e-10*Math.max(1,ratio)<1+best[9].grossRoi){
            pruned+=choose[size][k];
            return;
          }
        }
        // Choose the worst-ranked row first. Explore each prefix of the
        // promising rows completely before introducing another row.
        for(let j=k-1;j<size&&checked<end&&nodes>=0;j++){
          const row=pool[j];
          // Keep original summation order even on wear boundaries.
          let pos=picked.length;
          while(pos&&picked[pos-1].order>row.order){picked[pos]=picked[pos-1];pos--;}
          picked[pos]=row;
          if(k===1)evaluate(picked);
          else visit(j,k-1,cost+row.cost,value+row.ceiling,sum+row.adjustedFloat);
          for(let p=pos;p<picked.length-1;p++)picked[p]=picked[p+1];
          picked.pop();
        }
      }
      // Partition by the two lowest-priority rows. Varying the last row
      // inside each partition brings every asset into play early, even if
      // it scores poorly on its own but improves a mixed collection.
      for(let j=8;j<pool.length-1&&checked<end&&nodes>=0;j++){
        const a=pool[j];
        for(let i=j+1;i<pool.length&&checked<end&&nodes>=0;i++){
          const b=pool[i];
          picked[0]=a.order<b.order?a:b;
          picked[1]=a.order<b.order?b:a;
          visit(j,8,a.cost+b.cost,a.ceiling+b.ceiling,a.adjustedFloat+b.adjustedFloat);
        }
      }
    }
    winners.push(...best);
    best.length=0;
  }
  winners.sort((a,b)=>b.grossRoi-a.grossRoi);
  const truncated=BigInt(checked)+pruned<totalCombinations;
  return {best:winners.slice(0,10),checked,incomplete,truncated,missing,eligible,requiredPriceNames,
    limit,totalCombinations:String(totalCombinations),pruned:String(pruned)};
}

// Plan quotes before sorting by economic value. A collection can only appear
// with its own lightest (heaviest) row and the nine lightest (heaviest)
// remaining rows at the extremes. Include intermediate tiers in the plan,
// but only a tier encountered by a scored contract can block rankings.
function prepareSearch(pool,markRequired){
  function extreme(collection,minimize){
    // Rolling subset sums in the same order as contract() avoid rounding
    // across a wear boundary. Track any subset and one containing the pool.
    const opt=minimize?Math.min:Math.max;
    const empty=minimize?Infinity:-Infinity;
    const any=new Float64Array(11).fill(empty),withPool=any.slice();
    any[0]=0;
    for(const row of pool){
      const prior=row.collection===collection?any:withPool;
      for(let k=10;k>0;k--){
        withPool[k]=opt(withPool[k],prior[k-1]+row.adjustedFloat);
        any[k]=opt(any[k],any[k-1]+row.adjustedFloat);
      }
    }
    return withPool[10]/10;
  }
  let bounded=true;
  for(const [i,row] of pool.entries()){
    row.order=i;
    row.cost=row.listing.quote?.price??0;
    if(!row.cost)bounded=false;
    markRequired(row.listing);
  }
  for(const collection of new Set(pool.map(row=>row.collection))){
    const low=extreme(collection,true),high=extreme(collection,false);
    let ceiling=0;
    for(const {skin,tiers} of collection.outputs){
      const start=wearIndex(outputFloat(skin,low));
      const end=wearIndex(outputFloat(skin,high));
      let peak=0;
      for(let t=start;t<=end;t++){
        const entry=tiers[t];
        markRequired(entry,true);
        if(!entry.quote)bounded=false;
        else peak=Math.max(peak,entry.quote.price);
      }
      ceiling+=peak;
    }
    collection.ceiling=ceiling/collection.outputs.length/10;
  }
  for(const row of pool){
    const outputs=row.collection.outputs;
    row.ceiling=row.collection.ceiling;
    let local=0;
    for(const {skin,tiers} of outputs){
      local+=tiers[wearIndex(outputFloat(skin,row.adjustedFloat))].quote?.price??0;
    }
    // Local float and upside guide order only. No monotonicity assumption
    // about actual market prices is used to eliminate candidates.
    row.priority=(row.ceiling+local/outputs.length/10)/(row.cost||1);
  }
  pool.sort((a,b)=>b.priority-a.priority||a.adjustedFloat-b.adjustedFloat||a.order-b.order);
  return bounded;
}

// For every prefix and remaining slot count, separately minimize purchase
// cost and maximize optimistic proceeds. The extremes need not belong to
// the same contract, which can only make this bound more generous.
const WEAR_BINS=64;
function prefixBounds(pool){
  const low=[new Float64Array(11)],high=[new Float64Array(11)];
  low[0].fill(Infinity,1);
  const cost=[new Float64Array(11)],value=[new Float64Array(11)];
  cost[0].fill(Infinity,1);
  for(const [i,row] of pool.entries()){
    const c=cost[i+1]=new Float64Array(11),v=value[i+1]=new Float64Array(11);
    const l=low[i+1]=new Float64Array(11),h=high[i+1]=new Float64Array(11);
    for(let k=1;k<=10;k++){
      l[k]=Math.min(low[i][k],low[i][k-1]+row.adjustedFloat);
      h[k]=Math.max(high[i][k],high[i][k-1]+row.adjustedFloat);
      c[k]=Math.min(cost[i][k],cost[i][k-1]+row.cost);
      v[k]=Math.max(value[i][k],value[i][k-1]+row.ceiling);
    }
  }
  // A weighted mixture of collections cannot exceed its most valuable
  // collection. For each average bin, give every output its highest quote
  // anywhere in that bin. Only reachable tiers can contribute (prepareSearch
  // disables bounds entirely if any such quote is absent).
  const peak=Array.from({length:WEAR_BINS},()=>new Float64Array(WEAR_BINS));
  const collections=new Set(pool.map(row=>row.collection));
  for(const collection of collections){
    const {outputs}=collection;
    const local=collection.peak=Array.from({length:WEAR_BINS},()=>new Float64Array(WEAR_BINS));
    for(let b=0;b<WEAR_BINS;b++){
      let total=0;
      for(const {skin,tiers} of outputs){
        const first=wearIndex(outputFloat(skin,b/WEAR_BINS));
        const last=wearIndex(outputFloat(skin,(b+1)/WEAR_BINS));
        let price=0;
        for(let t=first;t<=last;t++)price=Math.max(price,tiers[t].quote?.price??0);
        total+=price;
      }
      local[b][b]=total/outputs.length;
      for(let a=0;a<b;a++)local[a][b]=Math.max(local[a][b-1],local[b][b]);
      for(let a=0;a<=b;a++)peak[a][b]=Math.max(peak[a][b],local[a][b]);
    }
  }
  return {cost,value,low,high,peak};
}

function combinationCounts(size){
  const counts=Array.from({length:size+1},()=>[1n,...Array(10).fill(0n)]);
  for(let n=1;n<=size;n++)for(let k=1;k<=Math.min(n,10);k++)counts[n][k]=counts[n-1][k-1]+counts[n-1][k];
  return counts;
}
