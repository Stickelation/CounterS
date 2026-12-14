import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {createStandaloneApi} from '../lib/standalone-api.js';

test('manual appraisal compares weighted outcomes without replacing market quotes',async()=>{
 const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
 const a={id:'a',name:'P250 | Fixture A',collection:'a',collectionName:'Collection A',rarity:2,min:0,max:1};
 const b={...a,id:'b',name:'P250 | Fixture B',collection:'b',collectionName:'Collection B'};
 const aOutput={...a,id:'a-output',name:'Glock-18 | Fixture A',rarity:3};
 const bOutput={...b,id:'b-output',name:'Glock-18 | Fixture B',rarity:3};
 const catalog=[a,b,aOutput,bOutput];
 const inventory=Array.from({length:10},(_,i)=>({
  assetId:String(i+1),skinId:i<8?a.id:b.id,float:Number(`0.00876543210${i}`),
 }));
 const quote=price=>({price,currency:'USD',source:'steam-lowest-listing',timestamp:new Date().toISOString()});
 const prices=Object.fromEntries(catalog.map(skin=>[skin.name+' (Factory New)',quote(skin.rarity===2?1:50)]));
 const original=JSON.stringify({inventory,prices});
 const storage=new Map([['counters-workspace',original]]);
 const elements=new Map();
 const requests=[];
 const api=createStandaloneApi(catalog);
 function element(selector){
  if(!elements.has(selector))elements.set(selector,{
   value:selector==='#float-rule'?'normalized':'',checked:false,open:false,innerHTML:'',textContent:'',
   classList:{toggle(){}},querySelectorAll:()=>[],scrollIntoView(){},
  });
  return elements.get(selector);
 }
 await runInNewContext(`(async()=>{\n${app}\n})()`,{
  document:{querySelector:element,querySelectorAll:selector=>selector==='.inspect'?[element('.inspect')]:[]},
  location:new URL('http://127.0.0.1:3000/'),URL,URLSearchParams,AbortController,
  localStorage:{
   getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key),
  },
  async fetch(path,options){
   requests.push(path);
   return Response.json(await api(path,options));
  },
 });

 assert.equal(element('#roi').textContent,'+400.00%');
 element('.inspect').dataset={index:0};
 element('.inspect').onclick();
 const details=element('#details');
 const summary=element('#appraisal-summary');
 for(const row of inventory)assert.ok(details.innerHTML.includes(String(row.float)));
 for(let i=0;i<12;i++)assert.ok(details.innerHTML.includes(`data-appraisal="${i}"`));
 const fields=Array.from({length:12},(_,index)=>({dataset:{appraisal:String(index)},value:''}));
 details.querySelectorAll=selector=>selector==='[data-appraisal]'?fields:[];
 function enter(index,value){
  fields[index].value=value;
  details.oninput({target:fields[index]});
 }
 const hasRoi=/[+-]?\d+(?:\.\d+)?%/;
 assert.doesNotMatch(summary.textContent,hasRoi);
 for(let i=0;i<9;i++)enter(i,'2.00');
 enter(9,'-2.00');
 enter(10,'32.00');
 enter(11,'22.00');
 assert.doesNotMatch(summary.textContent,hasRoi);

 enter(9,'2.00');
 assert.match(summary.textContent,/\$20\.00/);
 assert.match(summary.textContent,/\$30\.00/);
 assert.match(summary.textContent,/\+50\.00%/);
 assert.equal(element('#roi').textContent,'+400.00%');
 assert.deepEqual(JSON.parse(storage.get('counters-workspace')),JSON.parse(original));

 enter(11,'');
 assert.doesNotMatch(summary.textContent,hasRoi);
 enter(11,'22.00');
 assert.match(summary.textContent,/\+50\.00%/);
 element('.inspect').onclick();
 assert.match(summary.textContent,/\+50\.00%/);
 assert.match(details.innerHTML,/data-appraisal="11" value="22\.00"/);
 element('#clear-appraisals').onclick();
 assert.ok(fields.every(field=>field.value===''));
 assert.doesNotMatch(summary.textContent,hasRoi);
 assert.equal(element('#roi').textContent,'+400.00%');
 assert.deepEqual(requests,['/api/catalog','/api/analyze']);
});
