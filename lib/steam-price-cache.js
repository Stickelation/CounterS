import {randomUUID} from 'node:crypto';
import {lstat,open,readFile,rename,unlink} from 'node:fs/promises';

const retention=24*60*60_000;
const maxEntries=5000;
const maxBytes=2_000_000;

export async function openSteamPriceCache(file,{now=Date.now}={}){
  const entries=new Map();
  let writable=false;
  function fresh(entry,maxAge=retention){
    const age=now()-entry.cachedAt;
    return age>=0&&age<Math.min(maxAge,retention);
  }
  function normalize(name,quote){
    if(typeof name!=='string'||!name.trim()||name.length>200||quote?.source!=='steam-lowest-listing'||
      quote.currency!=='USD'||!Number.isFinite(quote.price)||quote.price<=0)return null;
    const cachedAt=Date.parse(quote.timestamp);
    const entry={price:quote.price,currency:'USD',source:'steam-lowest-listing',timestamp:quote.timestamp,cachedAt};
    return fresh(entry)?entry:null;
  }
  try{
    writable=(await lstat(new URL('.',file))).isDirectory();
    if(writable){
      const info=await lstat(file).catch(error=>{
        if(error.code!=='ENOENT')writable=false;
        return null;
      });
      if(info){
        writable=info.isFile();
        if(writable&&info.size<=maxBytes){
          const saved=JSON.parse(await readFile(file,'utf8'));
          if(Array.isArray(saved))for(const row of saved.slice(0,maxEntries)){
            if(!Array.isArray(row))continue;
            const [name,quote]=row;
            const entry=normalize(name,quote);
            if(entry)entries.set(name,entry);
          }
        }
      }
    }
  }catch{}

  return {
    get(name,maxAge){
      const entry=entries.get(name);
      return entry&&fresh(entry,maxAge)?entry:undefined;
    },
    async record(name,quote){
      if(quote){
        const entry=normalize(name,quote);
        if(!entry)return;
        entries.delete(name);
        entries.set(name,entry);
        if(entries.size>maxEntries)entries.delete(entries.keys().next().value);
      }else if(!entries.delete(name))return;
      if(!writable)return;
      const temporary=new URL(`${file.pathname.split('/').at(-1)}.${randomUUID()}.tmp`,file);
      let created=false;
      try{
        const handle=await open(temporary,'wx',0o600);
        created=true;
        try{await handle.writeFile(JSON.stringify([...entries].filter(([,entry])=>fresh(entry))));}
        finally{await handle.close();}
        await rename(temporary,file);
      }catch{
        if(created)await unlink(temporary).catch(()=>{});
      }
    },
  };
}
