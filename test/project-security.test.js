import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {join,relative} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const agentEntry=/^(?:\.agents|\.codex|\.codex-plugin|skill\.md|agents\.override\.md)$/i;
const excluded=new Set(['.git','node_modules','coverage']);

// Check names before descending. Never load a skill, follow a link or print file contents.
function* projectFiles(directory){
 let entries;
 try{entries=readdirSync(directory,{withFileTypes:true});}
 catch(error){
  // Other test workers may have just removed a temporary directory.
  if(error.code==='ENOENT'&&directory!==root) return;
  throw error;
 }
 for(const entry of entries){
  const path=join(directory,entry.name);
  const name=relative(root,path).replaceAll('\\','/');
  if(agentEntry.test(entry.name)||(/^agents\.md$/i.test(entry.name)&&name!=='AGENTS.md')){
   assert.fail('Review unexpected agent configuration at '+name);
  }
  if(entry.isSymbolicLink()) continue;
  if(entry.isDirectory()){
   if(!excluded.has(entry.name)) yield* projectFiles(path);
  }else if(entry.isFile()) yield name;
 }
}

test('CounterS has no repository skills or overrides and uses no obsolete Render private hostname',()=>{
 const applicationFile=/^(?:render\.yaml|(?:server|hosted-server|start-hosted)\.js|(?:lib|scripts|public|dist|search-homepage)\/.+\.(?:[cm]?js|html|css))$/i;
 for(const name of projectFiles(root)){
  if(!applicationFile.test(name)) continue;
  const source=readFileSync(join(root,name),'utf8');
  assert.ok(!/render-internal\.com/i.test(source),'Review unexpected Render hostname in '+name);
 }
});
