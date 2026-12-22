import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../', import.meta.url));
const verification='googleeefa820c20f90312.html';

export async function buildHomepage(origin,outputDir){
  if(typeof origin!=='string'||!/^https:\/\/counters-tradeups(?:-[a-z0-9]+)?\.onrender\.com\/?$/.test(origin)){
    throw Error('Unexpected public homepage origin');
  }
  const home=new URL(origin).href;
  await mkdir(outputDir,{recursive:true});
  if((await readdir(outputDir)).length)throw Error('Use a fresh empty output directory');
  const emit=(name,data)=>writeFile(join(outputDir,name),data,{flag:'wx'});
  const source=name=>readFile(join(root,'search-homepage',name),'utf8');
  await emit('index.html',(await source('index.html')).replaceAll('{{home}}',home));
  for(const name of ['style.css','calculator.js','favicon.svg'])await emit(name,await source(name));
  await emit('robots.txt','User-agent: *\nAllow: /\nSitemap: '+home+'sitemap.xml\n');
  await emit('sitemap.xml','<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>'+home+'</loc></url></urlset>\n');
  await emit(verification,'google-site-verification: '+verification);
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  await buildHomepage(process.env.RENDER_EXTERNAL_URL??(process.env.RENDER==='true'?undefined:'https://counters-tradeups.onrender.com'),join(root,'.search-site'));
}
