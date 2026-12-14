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
function validPrice(price){
  return Number.isFinite(price)&&price>=1e-100&&price<=1e100;
}
function manualQuote(item){
  if(item.overridePrice===undefined)return null;
  if(!validPrice(item.overridePrice))throw Error('Invalid USD price override.');
  return {price:item.overridePrice,currency:'USD',source:'manual'};
}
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
    if(i.overridePrice!==undefined){
      if(!validPrice(i.overridePrice))throw Error(`Item ${n+1}: invalid USD price override.`);
      item.overridePrice=i.overridePrice;
    }
    return item;
  });
}
export function validateQuotes(quotes, priceSource) {
  if (!quotes || typeof quotes !== 'object' || Array.isArray(quotes)) throw Error('Prices must be an object keyed by Steam market name.');
  for (const [name,q] of Object.entries(quotes)) {
    if (!q || !validPrice(q.price) || q.currency !== 'USD' || !['steam-lowest-listing','steam-last-sale','steam-history','csroi-estimate'].includes(q.source) || !Number.isFinite(Date.parse(q.timestamp))) throw Error(`Invalid USD price, source, or timestamp for ${name}.`);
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
  const inputs = items.map((i,n)=>{
    const name=marketName(skins[n],i.float,st);
    return {...i,name,quote:manualQuote(i)??quotes[name]??null};
  });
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
    if(entry.manual)return;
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
    // Keep the private asset price out of the shared market-name map.
    // Siblings and potential outcomes still require their own market quote.
    const quote=manualQuote(i);
    const input=quote?{quote,manual:true}:listing(marketName(s,i.float,i.stattrak));
    groups.get(key).push({item:i,collection,listing:input,adjustedFloat:inputFloat(i,s,floatRule)});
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
    }else if(prepareSearch(pool,markRequired)){
      const start=checked;
      const complete=searchWearIntervals(pool,best,evaluate,()=>checked>=end,
        BigInt(check)===total?Infinity:Math.max(1000,check*5));
      // A physical combination belongs to exactly one band. Pruned subtrees
      // may overlap between bands, so count the complement only after proof.
      if(complete)pruned+=total-BigInt(checked-start);
    }else{
      // Unknown quotes cannot support a price bound. Keep a deterministic
      // traversal that introduces every asset early for quote discovery.
      function visit(size,k){
        for(let j=k-1;j<size&&checked<end;j++){
          const row=pool[j];
          // Incremental insertion preserves contract() summation order
          // without allocating or re-sorting ten rows for every candidate.
          let pos=picked.length;
          while(pos&&picked[pos-1].order>row.order){picked[pos]=picked[pos-1];pos--;}
          picked[pos]=row;
          if(k===1)evaluate(picked);
          else visit(j,k-1);
          for(let p=pos;p<picked.length-1;p++)picked[p]=picked[p+1];
          picked.pop();
        }
      }
      for(let j=8;j<pool.length-1&&checked<end;j++){
        const a=pool[j];
        for(let i=j+1;i<pool.length&&checked<end;i++){
          const b=pool[i];
          picked[0]=a.order<b.order?a:b;
          picked[1]=a.order<b.order?b:a;
          visit(j,8);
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
    collection.low=low;
    collection.high=high;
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

// Locate wear transitions using the exact output arithmetic, not the inverse
// formula, which can be off by one representable double at a wear boundary.
function wearIntervals(pool){
  const cuts=new Set([0]);
  const collections=new Set(pool.map(row=>row.collection));
  for(const collection of collections){
    for(const {skin} of collection.outputs){
      const tier=x=>wearIndex(outputFloat(skin,x));
      for(let t=tier(0)+1;t<=tier(1);t++){
        let a=0,b=1;
        for(;;){
          const m=(a+b)/2;
          if(m===a||m===b)break;
          if(tier(m)<t)a=m;else b=m;
        }
        cuts.add(b);
      }
    }
  }
  const ordered=[...cuts].sort((a,b)=>a-b);
  // These extrema were computed in original inventory order. Re-sorting
  // before addition could move an entire tied group across a boundary.
  const min=Math.min(...Array.from(collections,c=>c.low));
  const max=Math.max(...Array.from(collections,c=>c.high));
  const bands=[];
  for(let i=0;i<ordered.length;i++){
    const low=ordered[i],high=ordered[i+1]??Infinity;
    if(max<low||min>=high)continue;
    const proceeds=new Map();
    for(const collection of collections){
      let value=0;
      for(const {skin,tiers} of collection.outputs){
        // prepareSearch ensured all attainable tiers are priced. Any absent
        // quote here is for a collection impossible in this interval.
        value+=tiers[wearIndex(outputFloat(skin,low))].quote?.price??0;
      }
      proceeds.set(collection,value/collection.outputs.length/10);
    }
    const rows=pool.map(row=>({row,value:proceeds.get(row.collection),score:0}));
    bands.push({low,high,rows,...relax(rows,low,Math.min(1,high))});
  }
  return bands.sort((a,b)=>b.priority-a.priority);
}

// Approximate the fractional optimum to order the bands and choose a useful
// float penalty. At a trial return ratio, pick ten rows by adjusted surplus.
// If they miss the interval, a scalar penalty drives their average towards
// its closest endpoint. Neither the convergence nor the ordering is a proof.
function relax(rows,low,high){
  let ratio=0,slope=0,target=0;
  function topTen(penalty){
    for(const entry of rows){
      entry.score=entry.value-ratio*entry.row.cost+penalty*(target-entry.row.adjustedFloat);
    }
    rows.sort((a,b)=>b.score-a.score||a.row.order-b.row.order);
    let sum=0,cost=0,surplus=0;
    for(let i=0;i<10;i++){
      sum+=rows[i].row.adjustedFloat;
      cost+=rows[i].row.cost;
      surplus+=rows[i].score;
    }
    return {average:sum/10,cost,surplus};
  }
  for(let iteration=0;iteration<5;iteration++){
    slope=0;
    let chosen=topTen(0);
    if(chosen.average<low||chosen.average>high){
      const direction=chosen.average>high?1:-1;
      target=direction>0?high:low;
      let left=0,right=1;
      while(right<1e8&&(topTen(direction*right).average-target)*direction>0)right*=4;
      for(let step=0;step<16;step++){
        const mid=(left+right)/2;
        if((topTen(direction*mid).average-target)*direction>0)left=mid;
        else right=mid;
      }
      // Mix the adjacent top-ten solutions at the requested endpoint.
      // Using just one side can wildly misestimate the cost when a rare,
      // expensive row must enter to reach that wear.
      const other=topTen(direction*left);
      slope=direction*right;
      chosen=topTen(slope);
      if(chosen.average!==other.average){
        const w=Math.min(1,Math.max(0,(target-chosen.average)/(other.average-chosen.average)));
        chosen.cost+=w*(other.cost-chosen.cost);
        chosen.surplus+=w*(other.surplus-chosen.surplus);
      }
    }
    if(Math.abs(chosen.surplus)<1e-9)break;
    ratio=Math.max(0,ratio+chosen.surplus/chosen.cost);
  }
  return {priority:ratio,slope,target};
}

function searchWearIntervals(pool,best,evaluate,atLimit,nodes){
  const n=pool.length;
  // Sparse float sets can leave an interior band entirely unreachable.
  // Establish ten real results before spending any effort proving that.
  // The 11 possible contracts among these 11 rows are skipped below.
  const seeds=new Set(pool.slice(0,11));
  for(let skip=10;skip>=0;skip--){
    if(atLimit())return false;
    const inputs=pool.slice(0,11);
    inputs.splice(skip,1);
    evaluate(inputs.sort((a,b)=>a.order-b.order));
  }
  for(const {low,high,rows,slope,target} of wearIntervals(pool)){
    // Suffix programs give min/max attainable float and max adjusted surplus
    // for choosing exactly k distinct assets. All use original, unrounded
    // floats. The outward margin covers the change of summation order.
    const min=new Float64Array((n+1)*11),max=min.slice(),upper=min.slice();
    min.fill(Infinity,n*11+1);
    max.fill(-Infinity,n*11+1);
    upper.fill(-Infinity,n*11+1);
    for(let i=n-1;i>=0;i--){
      const f=rows[i].row.adjustedFloat;
      for(let k=1;k<=10;k++){
        const j=11*i+k;
        min[j]=Math.min(min[j+11],min[j+10]+f);
        max[j]=Math.max(max[j+11],max[j+10]+f);
      }
    }

    // For a valid average, sum(slope * (target - float)) >= 0 by the
    // chosen sign of slope. A strictly negative maximum therefore proves
    // no completion can reach the current tenth gross return. An old,
    // lower cutoff stays valid when the leaders improve.
    let cutoff=-Infinity,tolerance=0;
    function updateBound(ratio){
      cutoff=ratio;
      let scale=1+Math.abs(slope);
      for(let i=n-1;i>=0;i--){
        const entry=rows[i];
        const cost=ratio*entry.row.cost;
        scale=Math.max(scale,cost,entry.value);
        entry.score=entry.value-cost+slope*(target-entry.row.adjustedFloat);
        for(let k=1;k<=10;k++){
          const j=11*i+k;
          upper[j]=Math.max(upper[j+11],upper[j+10]+entry.score);
        }
      }
      tolerance=scale*1e-10;
    }
    const picked=[];
    function visit(start,k,sum){
      if(atLimit()||--nodes<0)return false;
      for(let i=start;i<=n-k;i++){
        const j=i*11+k;
        if(sum+min[j]>10*high+1e-12||sum+max[j]<10*low-1e-12)break;
        if(best.length===10){
          const ratio=1+best[9].grossRoi;
          if(ratio>cutoff+Math.abs(ratio)*1e-4)updateBound(ratio);
          let bound=upper[j];
          for(const entry of picked)bound+=entry.score;
          if(bound < -tolerance)break;
        }
        picked.push(rows[i]);
        if(k>1){
          if(!visit(i+1,k-1,sum+rows[i].row.adjustedFloat))return false;
        }else{
          if(atLimit()||--nodes<0)return false;
          const inputs=picked.map(entry=>entry.row).sort((a,b)=>a.order-b.order);
          const average=inputs.reduce((s,row)=>s+row.adjustedFloat,0)/10;
          if(average>=low&&average<high&&!inputs.every(row=>seeds.has(row)))evaluate(inputs);
        }
        picked.pop();
      }
      return true;
    }
    if(!visit(0,10,0))return false;
  }
  return true;
}

function combinationCounts(size){
  const counts=Array.from({length:size+1},()=>[1n,...Array(10).fill(0n)]);
  for(let n=1;n<=size;n++)for(let k=1;k<=Math.min(n,10);k++)counts[n][k]=counts[n-1][k-1]+counts[n-1][k];
  return counts;
}
