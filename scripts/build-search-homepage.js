import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../', import.meta.url));
const verification='googleeefa820c20f90312.html';

export async function buildHomepage(origin,outputDir){
  if(typeof origin!=='string'||!/^https:\/\/counters-tradeups\.onrender\.com\/?$/.test(origin)){
    throw Error('Unexpected public homepage origin');
  }
  const home=new URL(origin).href;
  await mkdir(outputDir,{recursive:true});
  if((await readdir(outputDir)).length)throw Error('Use a fresh empty output directory');
  const emit=(name,data)=>writeFile(join(outputDir,name),data,{flag:'wx'});
  const source=name=>readFile(join(root,name),'utf8');
  const page=(await source('public/index.template.html'))
    .replace('<title>CounterS</title>',`<title>CS2 Trade Up Calculator | CounterS</title>
  <meta name="description" content="Compare CS2 trade-up contracts using your Steam inventory. Check exact floats, outcome odds, expected profit and ROI with Steam prices or CSROI estimates.">
  <meta name="referrer" content="no-referrer">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; worker-src 'self'; connect-src 'self' https://counters-cs2.onrender.com; base-uri 'none'; form-action 'none'">
  <link rel="canonical" href="${home}">
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">`)
    .replace('<main>',`<main>
  <header class="brand">
    <img src="/favicon.svg" alt="" width="34" height="34">
    <strong>CounterS</strong>
    <h1>CS2 Trade Up Calculator</h1>
  </header>`)
    .replace('<h1 id="inputs-heading">Inputs</h1>','<h2 id="inputs-heading">Inputs</h2>')
    .replace('src="/app.js"','src="/hosted.js"');
  await emit('index.html',page);
  await emit('style.css',(await source('public/style.css'))+'\n'+await source('search-homepage/style.css'));
  await emit('favicon.svg',await source('search-homepage/favicon.svg'));
  for(const name of ['hosted.js','app.js','analysis-worker.js'])await emit(name,await source('public/'+name));
  await emit('tradeup.js',await source('lib/tradeup.js'));
  await emit('catalog.json',await source('data/catalog.json'));
  await emit('robots.txt','User-agent: *\nAllow: /\nSitemap: '+home+'sitemap.xml\n');
  await emit('sitemap.xml','<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>'+home+'</loc></url></urlset>\n');
  await emit(verification,'google-site-verification: '+verification);
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  await buildHomepage(process.env.RENDER_EXTERNAL_URL??(process.env.RENDER==='true'?undefined:'https://counters-tradeups.onrender.com'),join(root,'.search-site'));
}
