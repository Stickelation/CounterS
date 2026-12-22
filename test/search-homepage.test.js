import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,readdir,realpath,rm,writeFile} from 'node:fs/promises';
import {basename,dirname,join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {runInNewContext} from 'node:vm';
import {buildHomepage} from '../scripts/build-search-homepage.js';

const origin='https://counters-tradeups.onrender.com';
const ownership='googleeefa820c20f90312.html';
const projectRoot=await realpath(fileURLToPath(new URL('../',import.meta.url)));
const tempPrefix='.search-homepage-test-';
async function tempBuild(t){
 const directory=await mkdtemp(join(projectRoot,tempPrefix));
 t.after(async()=>{
  const resolved=await realpath(directory);
  assert.equal(dirname(resolved),projectRoot);
  assert.ok(basename(resolved).startsWith(tempPrefix));
  await rm(resolved,{recursive:true,force:true});
 });
 return directory;
}

async function checkDiscovery(outputDir,siteOrigin){
 const page=await readFile(join(outputDir,'index.html'),'utf8');
 const canonical=page.match(/<link\b(?=[^>]*\brel="canonical")(?=[^>]*\bhref="([^"]+)")[^>]*>/i)?.[1];
 assert.equal(canonical,siteOrigin+'/');
 const robots=await readFile(join(outputDir,'robots.txt'),'utf8');
 assert.match(robots,/^User-agent:[ \t]*\*[ \t]*$/im);
 assert.doesNotMatch(robots,/^Disallow:[ \t]*\/[ \t]*$/im);
 assert.ok(robots.split(/\r?\n/).includes('Sitemap: '+siteOrigin+'/sitemap.xml'));
 const sitemap=await readFile(join(outputDir,'sitemap.xml'),'utf8');
 assert.match(sitemap,/<urlset\b/i);
 assert.deepEqual([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match=>match[1]),[siteOrigin+'/']);
 return page;
}

test('the static search homepage builds only public assets and points crawlers to its own canonical URL',async t=>{
 const directory=await tempBuild(t);
 const outputDir=join(directory,'site');
 await mkdir(outputDir);
 await buildHomepage(origin,outputDir);
 const entries=await readdir(outputDir,{withFileTypes:true});
 assert.ok(entries.every(entry=>entry.isFile()));
 assert.deepEqual(entries.map(entry=>entry.name).sort(),[
  'calculator.js','favicon.svg',ownership,'index.html','robots.txt','sitemap.xml','style.css',
 ].sort());

 const page=await checkDiscovery(outputDir,origin);
 assert.match(page,/<title>[^<]*CS2[^<]*trade.?up[^<]*<\/title>/i);
 const description=page.match(/<meta\b(?=[^>]*\bname="description")(?=[^>]*\bcontent="([^"]+)")[^>]*>/i)?.[1];
 assert.ok(description?.length>=20);
 assert.match(description,/trade.?up/i);
 assert.match(page,/href="https:\/\/counters-cs2\.onrender\.com\/?"/i);
 assert.equal((await readFile(join(outputDir,ownership),'utf8')).trim(),'google-site-verification: '+ownership);

 const alternative='https://counters-tradeups-abc123.onrender.com';
 const alternativeDir=join(directory,'alternative');
 await buildHomepage(alternative+'/',alternativeDir);
 await checkDiscovery(alternativeDir,alternative);
});

test('the static homepage rejects unsafe site origins and refuses a nonempty publishing directory',async t=>{
 const directory=await tempBuild(t);
 const unsafe=[
  'http://counters-tradeups.onrender.com',
  'https://another.onrender.com',
  'https://counters-tradeups.onrender.com.evil.example',
  origin+'/nested',
  origin+'/?query=value',
  origin+'/#fragment',
  'https://name@counters-tradeups.onrender.com',
  origin+'/"<x>',
  '//counters-tradeups.onrender.com',
 ];
 for(const [index,input] of unsafe.entries()){
  const outputDir=join(directory,'invalid-'+index);
  await assert.rejects(()=>buildHomepage(input,outputDir));
  const entries=await readdir(outputDir).catch(error=>{
   if(error.code==='ENOENT')return [];
   throw error;
  });
  assert.deepEqual(entries,[]);
 }

 const outputDir=join(directory,'nonempty');
 await mkdir(outputDir);
 const fixture='Existing local fixture';
 await writeFile(join(outputDir,'marker.txt'),fixture);
 await assert.rejects(()=>buildHomepage(origin,outputDir));
 assert.deepEqual(await readdir(outputDir),['marker.txt']);
 assert.equal(await readFile(join(outputDir,'marker.txt'),'utf8'),fixture);
});

test('the static example calculator responds to edits and validates the probability and price fields',async t=>{
 const directory=await tempBuild(t);
 const outputDir=join(directory,'site');
 await buildHomepage(origin,outputDir);
 const script=await readFile(join(outputDir,'calculator.js'),'utf8');
 const elements=new Map(Object.entries({cost:'14',high:'60',low:'5',chance:'20'}).map(([id,value])=>[id,{value}]));
 for(const id of ['value','profit','roi'])elements.set(id,{textContent:''});
 const events=new Map();
 runInNewContext(script,{document:{
  getElementById:id=>elements.get(id),
  addEventListener:(name,handler)=>events.set(name,handler),
 }});
 function displayed(){return ['value','profit','roi'].map(id=>elements.get(id).textContent);}
 function edit(fields){
  for(const [id,value] of Object.entries(fields))elements.get(id).value=String(value);
  events.get('input')();
 }
 assert.deepEqual(displayed(),['$16.00','$2.00','+14.29%']);
 edit({cost:12,high:40,low:10,chance:25});
 assert.deepEqual(displayed(),['$17.50','$5.50','+45.83%']);
 edit({chance:100});
 assert.deepEqual(displayed(),['$40.00','$28.00','+233.33%']);
 edit({chance:0});
 assert.deepEqual(displayed(),['$10.00','-$2.00','-16.67%']);

 for(const invalid of [{cost:0},{cost:''},{high:-1},{low:-1},{chance:101},{chance:-1},{chance:''}]){
  edit({cost:14,high:60,low:5,chance:20,...invalid});
  assert.deepEqual(displayed(),['—','—','—']);
 }
 edit({cost:14,high:60,low:5,chance:20});
 assert.deepEqual(displayed(),['$16.00','$2.00','+14.29%']);
});
