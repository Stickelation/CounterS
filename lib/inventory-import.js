import {inventoryLimit,validateInventory} from './tradeup.js';

export function createWeaponSkinLookup(catalog) {
  const byName=new Map(catalog.map(s=>[s.name,s]));
  return name=>typeof name==='string'?byName.get(name.replace(/^(?:StatTrak™ |Souvenir )/,'').replace(/ \((?:Factory New|Minimal Wear|Field-Tested|Well-Worn|Battle-Scarred)\)$/,'')):undefined;
}

export function importSteamFloats(data,catalog,{publicInventory=false}={}) {
  if(data?.format!=='counters-steam-floats-v1'||!Array.isArray(data.inventory)||data.inventory.length>10000)throw Error('Invalid CounterS Steam float export.');
  return importSkinRows(data.inventory,catalog,publicInventory?'public-primary-inventory':'loaded-primary-inventory-only');
}

function importSkinRows(rows,catalog,scope){
  const inventory=[],seen=new Set();
  const report={loaded:rows.length,imported:0,unsupported:0,missingFloat:0,invalidFloat:0,scope};
  const skinForName=createWeaponSkinLookup(catalog);
  for(const item of rows) {
    const name=item?.market_hash_name;
    if(typeof name!=='string')throw Error('Export contains an invalid market name.');
    const s=skinForName(name);
    if(!s){report.unsupported++;continue;}
    if(typeof item.assetId!=='string'||!/^\d{1,30}$/.test(item.assetId))throw Error('Export contains an invalid Steam asset ID.');
    if(seen.has(item.assetId))throw Error('Export contains duplicate asset IDs.');seen.add(item.assetId);
    if(item.float===null||item.float===undefined){report.missingFloat++;continue;}
    if(typeof item.float!=='number'||!Number.isFinite(item.float)||item.float<s.min||item.float>s.max){report.invalidFloat++;continue;}
    inventory.push({assetId:item.assetId,skinId:s.id,float:item.float,stattrak:name.startsWith('StatTrak™ '),souvenir:name.startsWith('Souvenir '),floatSource:item.floatSource,storageUnit:item.storageUnit});
  }
  if(inventory.length>inventoryLimit)throw Error(`More than ${inventoryLimit} supported skins were found. Import a smaller selection.`);
  if(!inventory.length){
    const hint=scope==='storage-units'?'Export individual storage skins with exact floats.':scope==='public-primary-inventory'?'Open your Steam inventory and use Send to CounterS.':'Capture more CS2 inventory pages with exact floats, then try again.';
    throw Error(`No supported skins with valid floats found (${report.unsupported} unsupported, ${report.missingFloat} missing floats, ${report.invalidFloat} invalid floats). ${hint}`);
  }
  report.imported=inventory.length;
  return {inventory:validateInventory(inventory,catalog),prices:{},report};
}

function parseStorageCsv(csv){
  const input=csv.replace(/^\uFEFF/,'');
  const field=/"((?:[^"]|"")*)"|([^",\r\n]*)/y;
  const rows=[];
  let row=[],offset=0;
  while(offset<input.length){
    field.lastIndex=offset;
    const match=field.exec(input);
    if(!match)throw Error('Invalid CSV field in the storage export.');
    row.push(match[1]?.replaceAll('""','"')??match[2]);
    offset=field.lastIndex;
    const delimiter=input[offset++];
    if(delimiter===','){
      if(offset===input.length){row.push('');rows.push(row);}
      continue;
    }
    if(delimiter==='\r'&&input[offset]==='\n')offset++;
    if(delimiter!==undefined&&delimiter!=='\r'&&delimiter!=='\n')throw Error('Invalid CSV delimiter in the storage export.');
    if(row.some(cell=>cell.trim()))rows.push(row);
    row=[];
    if(rows.length>10001)throw Error('Storage exports can contain at most 10,000 rows.');
  }
  const headers=rows.shift()?.map(column=>column.trim().toLowerCase().replace(/[\s-]+/g,'_'))??[];
  if(!['asset_id','assetid','item_id'].some(name=>headers.includes(name)))throw Error('Use a per-item storage CSV with an Asset ID column.');
  if(new Set(headers).size!==headers.length||rows.some(row=>row.length!==headers.length))throw Error('The storage CSV has duplicate columns or uneven rows.');
  return rows.map(row=>Object.fromEntries(headers.map((name,i)=>[name,row[i]])));
}

export function importStorageUnits(data,catalog){
  const rows=Array.isArray(data)?data:typeof data?.csv==='string'?parseStorageCsv(data.csv):data?.items??data?.inventory??data?.data;
  if(!Array.isArray(rows)||rows.length>10000)throw Error('Use a storage CSV or a JSON list of up to 10,000 item rows.');
  const storageRows=[];
  for(const row of rows){
    const location=String(row?.location??'').trim().toLowerCase();
    if(location&&!['storage','storage unit','storage units','in storage units'].includes(location))continue;
    const id=row?.assetId??row?.asset_id??row?.assetid??row?.item_id;
    const wear=row?.float??row?.float_value??row?.paint_wear??row?.item_paint_wear;
    const floatText=typeof wear==='string'?wear.trim():null;
    const unit=row?.storageUnit??row?.storage_unit??row?.storage_name??row?.casket_id;
    let name=row?.market_hash_name??row?.name??row?.item_name??row?.item?.market_hash_name;
    if(typeof name==='string'){
      name=name.trim().replace(/^StatTrak /,'StatTrak™ ');
      if(!name.startsWith('StatTrak™ ')&&['yes','true','1'].includes(String(row.stattrak).toLowerCase()))name=`StatTrak™ ${name}`;
    }
    storageRows.push({
      assetId:typeof id==='string'?id.trim():Number.isSafeInteger(id)?String(id):null,
      market_hash_name:name,
      float:floatText===null?wear:floatText===''?null:/^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(floatText)?Number(floatText):NaN,
      storageUnit:typeof unit==='string'&&unit.trim()?unit:Number.isSafeInteger(unit)?`Storage unit ${unit}`:'Storage unit',
    });
  }
  return importSkinRows(storageRows,catalog,'storage-units');
}
