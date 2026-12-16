import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import http from 'node:http';
import {Readable} from 'node:stream';
import {runInNewContext} from 'node:vm';

const origin = 'http://127.0.0.1:3000';
const steamId = '76561198000000000';
const fixtureAsset = {appid: 730, contextid: '2', assetid: '250', classid: '81', instanceid: '5'};
const skinName = 'AK-47 | Uncharted';
const fixtureName = skinName + ' (Factory New)';
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');

function storage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
}

test('the running app loads public weapon skins and can append catalog skins by exact float', async t => {
  let handle;
  let privateInventory = false;
  let inventoryRequests = 0;
  t.mock.method(http, 'createServer', listener => {
    handle = listener;
    return {listen: (port, host) => assert.equal(host, '127.0.0.1')};
  });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const target = new URL(url);
    if (target.hostname === 'community.akamai.steamstatic.com') {
      assert.match(target.pathname, /^\/economy\/image\/[A-Za-z0-9_-]+$/);
      assert.equal(options.credentials, 'omit');
      assert.equal(options.redirect, 'error');
      return new Response(png, {headers: {'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=900'}});
    }
    assert.equal(target.origin, 'https://steamcommunity.com');
    assert.equal(target.pathname, `/inventory/${steamId}/730/2`);
    inventoryRequests++;
    if (privateInventory) return new Response(null, {status: 403});
    return Response.json({
      success: 1,
      assets: [fixtureAsset, {...fixtureAsset, assetid: '251', classid: '82'}],
      descriptions: [
        {classid: '81', instanceid: '5', market_hash_name: fixtureName},
        {classid: '82', instanceid: '5', market_hash_name: 'Kilowatt Case'},
      ],
      asset_properties: [{assetid: '250', asset_properties: [{propertyid: 2, float_value: '0.032511178404092789'}]}],
    });
  });
  await import('../server.js');

  async function request(path, options = {}, headers = {}) {
    const url = new URL(path, origin);
    const method = options.method ?? 'GET';
    const req = Object.assign(Readable.from(options.body ? [options.body] : []), {
      method, url: url.pathname + url.search, socket: {localPort: 3000},
      headers: {...Object.fromEntries(new Headers(options.headers)), host: url.host, ...(method === 'POST' ? {origin} : {}), ...headers},
    });
    let status;
    const outputHeaders = new Headers();
    const res = {
      setHeader(name, value) {outputHeaders.set(name, value);},
      writeHead(code, values) {status = code;Object.entries(values).forEach(([name, value]) => outputHeaders.set(name, value));},
      end(body) {this.response = new Response(body, {status, headers: outputHeaders});},
    };
    await handle(req, res);
    return res.response;
  }

  assert.equal((await request('/api/health', {}, {host: 'example.invalid:3000'})).status, 403);
  assert.equal((await request('/api/demo')).status, 404);
  assert.equal((await request('/api/price?name=Kilowatt%20Case')).status, 400);
  for (const path of ['/api/steam/callback', '/steam-export.js']) {
    assert.equal((await request(path)).status, 404);
  }
  for (const path of ['/api/steam/sign-in', '/api/steam/result', '/api/import-steam-floats']) {
    const response = await request(path, {method: 'POST'});
    assert.ok([404, 405].includes(response.status), `Removed route ${path} returned ${response.status}.`);
  }

  const page = await request('/');
  assert.equal(page.headers.get('cache-control'), 'no-cache');
  assert.equal((await request('/app.js')).headers.get('cache-control'), 'no-cache');
  assert.match(page.headers.get('content-security-policy'), /(?:^|; )img-src 'self'(?:;|$)/);
  const markup = await page.text();
  for (const id of ['steam-id-form', 'manual-form', 'manual-name', 'manual-float', 'manual-stattrak']) {
    assert.ok(markup.includes(`id="${id}"`));
  }
  assert.ok(!/id="(?:steam-sign-in|csfloat-bookmark|import-storage)"|type="file"/.test(markup));
  assert.match(markup, /<details id="inventory-items" class="setup">\s*<summary>Inventory items<\/summary>/);

  const catalog = await (await request('/api/catalog')).json();
  const [firstSkin] = catalog;
  const skinUrl = `/api/skin-image?id=${encodeURIComponent(firstSkin.id)}`;
  assert.equal((await request(skinUrl, {}, {'sec-fetch-site': 'cross-site'})).status, 403);
  assert.equal((await request('/api/skin-image?id=unknown')).status, 404);
  const image = await request(skinUrl, {}, {'sec-fetch-site': 'same-origin'});
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.equal(image.headers.get('cache-control'), 'public, max-age=900');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);

  const localStorage = storage();
  const workspace = () => JSON.parse(localStorage.getItem('counters-workspace'));
  const generatedIds = [];
  const crypto = {
    randomUUID() {
      const id = '00000000-0000-4000-8000-' + String(generatedIds.length + 1).padStart(12, '0');
      generatedIds.push(id);
      return id;
    },
  };
  async function openApp() {
    const elements = new Map();
    function element(selector) {
      if (!elements.has(selector)) {
        elements.set(selector, {
          value: selector === '#float-rule' ? 'normalized' : '',
          checked: false, open: false, classList: {toggle() {}},
        });
      }
      return elements.get(selector);
    }
    await runInNewContext(`(async()=>{\n${app}\n})()`, {
      document: {querySelector: element, querySelectorAll: () => []},
      location: new URL(origin), URL, URLSearchParams, crypto, localStorage, fetch: request,
    });
    return element;
  }

  const skinId = catalog.find(skin => skin.name === skinName).id;
  const realAsset = {assetId: '249', skinId, float: .04};
  const demoAsset = {...realAsset, assetId: 'demo-0'};
  const realPrice = {price: 1, source: 'steam-lowest-listing', currency: 'USD', timestamp: new Date().toISOString()};
  const prices = {[fixtureName]: realPrice, 'Old sample': {...realPrice, source: 'demo'}};
  localStorage.setItem('counters-workspace', JSON.stringify({inventory: [demoAsset, realAsset], prices}));
  await openApp();
  assert.deepEqual(workspace(), {inventory: [realAsset], prices: {[fixtureName]: realPrice}});

  const event = {preventDefault() {}};
  let ui = await openApp();
  ui('#steam-id').value = steamId;
  await ui('#steam-id-form').onsubmit(event);
  assert.match(ui('#notice').textContent, /Imported 1 weapon skin/);
  assert.deepEqual(workspace().inventory.map(item => item.assetId), ['250']);
  assert.equal(workspace().inventory[0].float, Number('0.032511178404092789'));
  assert.equal(workspace().inventory[0].floatSource, 'steam-asset-property');
  assert.equal(workspace().prices[fixtureName]?.timestamp, realPrice.timestamp);
  assert.equal(inventoryRequests, 1);
  assert.equal(ui('#inventory-grid').innerHTML, undefined);
  ui('#inventory-items').open = true;
  ui('#inventory-items').ontoggle();
  assert.match(ui('#inventory-grid').innerHTML, /AK-47 \| Uncharted/);

  const savedPrices = {...workspace().prices, 'Imported price': {...realPrice, source: 'steam-history'}};
  localStorage.setItem('counters-workspace', JSON.stringify({...workspace(), prices: savedPrices}));
  ui = await openApp();
  assert.match(ui('#manual-options').innerHTML, /AK-47 \| Uncharted/);
  const addManual = async (name, float, stattrak = false) => {
    ui('#manual-name').value = name;
    ui('#manual-float').value = float;
    ui('#manual-stattrak').checked = stattrak;
    await ui('#manual-form').onsubmit(event);
  };
  const beforeManual = workspace();
  await addManual('Kilowatt Case', '0.03');
  assert.match(ui('#notice').textContent, /Choose a skin from the catalog/);
  assert.deepEqual(workspace(), beforeManual);
  for (const float of ['', '0.80']) {
    await addManual(skinName, float);
    assert.match(ui('#notice').textContent, /Float must be between/);
    assert.deepEqual(workspace(), beforeManual);
  }

  const manualFloat = '0.031234567891234';
  await addManual(skinName.toLowerCase(), manualFloat, true);
  await addManual(skinName, manualFloat);
  const [publicItem, stattrakItem, standardItem] = workspace().inventory;
  assert.equal(publicItem.assetId, '250');
  assert.equal(stattrakItem.skinId, skinId);
  assert.equal(stattrakItem.float, Number(manualFloat));
  assert.equal(stattrakItem.stattrak, true);
  assert.equal(standardItem.skinId, skinId);
  assert.equal(standardItem.float, Number(manualFloat));
  assert.equal(Boolean(standardItem.stattrak), false);
  assert.ok(generatedIds.some(id => stattrakItem.assetId.endsWith(id)));
  assert.ok(generatedIds.some(id => standardItem.assetId.endsWith(id)));
  assert.notEqual(stattrakItem.assetId, standardItem.assetId);
  assert.deepEqual(workspace().prices, savedPrices);
  assert.equal(inventoryRequests, 1);

  privateInventory = true;
  ui('#steam-id').value = steamId;
  await ui('#steam-id-form').onsubmit(event);
  assert.match(ui('#notice').textContent, /private or unavailable/);
  assert.deepEqual(workspace().inventory.map(item => item.assetId), [publicItem.assetId, stattrakItem.assetId, standardItem.assetId]);
});
