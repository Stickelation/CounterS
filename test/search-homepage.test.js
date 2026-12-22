import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,readdir,realpath,rm,writeFile} from 'node:fs/promises';
import {basename,dirname,join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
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
  'analysis-worker.js','app.js','catalog.json','favicon.svg','hosted.js',ownership,'index.html',
  'robots.txt','sitemap.xml','style.css','tradeup.js',
 ].sort());

 const page=await checkDiscovery(outputDir,origin);
 assert.match(page,/<title>[^<]*CS2[^<]*trade.?up[^<]*<\/title>/i);
 const description=page.match(/<meta\b(?=[^>]*\bname="description")(?=[^>]*\bcontent="([^"]+)")[^>]*>/i)?.[1];
 assert.ok(description?.length>=20);
 assert.match(description,/trade.?up/i);
 assert.match(page,/src="\/hosted\.js"/);
 assert.match(page,/href="\/style\.css"/);
 assert.match(page,/href="\/favicon\.svg"/);
 for(const id of ['inventory','steam-id-form','storage-scan-form','manual-form','price-source','refresh-prices','disable-stattrak','results']){
  assert.ok(page.includes('id="'+id+'"'),id);
 }
 assert.doesNotMatch(page,/Quick ROI|\/calculator\.js/i);
 assert.equal((await readFile(join(outputDir,ownership),'utf8')).trim(),'google-site-verification: '+ownership);

 const trailingSlashDir=join(directory,'trailing-slash');
 await buildHomepage(origin+'/',trailingSlashDir);
 await checkDiscovery(trailingSlashDir,origin);
});

test('the static homepage rejects unsafe site origins and refuses a nonempty publishing directory',async t=>{
 const directory=await tempBuild(t);
 const unsafe=[
  'http://counters-tradeups.onrender.com',
  'https://another.onrender.com',
  'https://counters-tradeups-abc123.onrender.com',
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

test('the unified website bundles the current calculator source, local analysis worker and catalog',async t=>{
 const directory=await tempBuild(t);
 const outputDir=join(directory,'site');
 await buildHomepage(origin,outputDir);
 const moduleFiles={
  'app.js':'public/app.js',
  'hosted.js':'public/hosted.js',
  'analysis-worker.js':'public/analysis-worker.js',
  'tradeup.js':'lib/tradeup.js',
  'catalog.json':'data/catalog.json',
 };
 for(const [output,source] of Object.entries(moduleFiles)){
  assert.equal(await readFile(join(outputDir,output),'utf8'),
   await readFile(join(projectRoot,source),'utf8'),output);
 }
 const catalog=JSON.parse(await readFile(join(outputDir,'catalog.json'),'utf8'));
 assert.ok(catalog.some(skin=>skin.name==='AK-47 | Uncharted'));
});
