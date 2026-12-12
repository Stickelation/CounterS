import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {createStandaloneApi} from '../lib/standalone-api.js';
import {marketName} from '../lib/tradeup.js';

const origin = 'http://127.0.0.1:3000/';
const [app, template, style] = await Promise.all(['app.js', 'index.template.html', 'style.css'].map(file =>
  readFile(new URL(`../public/${file}`, import.meta.url), 'utf8')));
const additionalTiers = [0, 1, 4, 5].map(rarity => ({
  id: `tier-${rarity}`, name: `Glock-18 | Tier ${rarity}`, rarity, collection: 'east', collectionName: 'The East Collection',
}));
const catalog = [
  {id: 'zulu', name: 'USP-S | Zulu', rarity: 3, collection: 'west', collectionName: 'The West Collection'},
  {id: 'amber', name: 'AK-47 | Amber', rarity: 2, collection: 'east', collectionName: 'The East Collection'},
  {id: 'moss', name: 'AK-47 | Moss', rarity: 3, collection: 'west', collectionName: 'The West Collection'},
  {id: 'birch', name: 'M4A4 | Birch', rarity: 2, collection: 'east', collectionName: 'The East Collection'},
  {id: 'unpriced', name: 'USP-S | Birch', rarity: 2, collection: 'east', collectionName: 'The East Collection'},
  ...additionalTiers,
].map(skin => ({...skin, min: 0, max: 1}));
const inventory = [
  {assetId: 'asset-zulu', skinId: 'zulu', float: .10, storageUnit: 'West & <Shelf>'},
  {assetId: 'asset-amber', skinId: 'amber', float: .05},
  {assetId: 'asset-moss', skinId: 'moss', float: .08, storageUnit: 'West & <Shelf>'},
  {assetId: 'asset-birch-first', skinId: 'birch', float: .02, storageUnit: 'East Locker'},
  {assetId: 'asset-unpriced', skinId: 'unpriced', float: .22},
  {assetId: 'asset-birch-tie', skinId: 'birch', float: .02},
];
const [zulu, amber, moss, birch, unpriced, tie] = inventory.map(item => item.assetId);
const [zuluName, amberName, , birchName] = inventory.map(item =>
  marketName(catalog.find(skin => skin.id === item.skinId), item.float));
const prices = Object.fromEntries([[zuluName, 10], [amberName, 2], [birchName, 5]].map(([name, price]) =>
  [name, {price, currency: 'USD', source: 'steam-lowest-listing', timestamp: '2026-12-12T12:00:00.000Z'}]));
const offlineApi = createStandaloneApi(catalog);

function workspaceStorage(workspace = {inventory, prices}) {
  return new Map([['counters-workspace', JSON.stringify(workspace)]]);
}

async function openApp(storage = workspaceStorage()) {
  const elements = new Map();
  const analyzed = [];
  const requests = [];
  function element(selector) {
    if (!elements.has(selector)) {
      const node = {
        value: selector === '#float-rule' ? 'normalized' : '',
        open: false,
        innerHTML: '',
        classList: {toggle() {}},
      };
      Object.defineProperty(node, 'textContent', {
        get() {return this.innerHTML;},
        set(text) {this.innerHTML = String(text);},
      });
      elements.set(selector, node);
    }
    return elements.get(selector);
  }
  await runInNewContext(`(async()=>{\n${app}\n})()`, {
    document: {querySelector: element, querySelectorAll: () => []},
    location: new URL(origin), URL, URLSearchParams, AbortController,
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
    sessionStorage: {getItem: () => null},
    CounterSExporterSource: '',
    async fetch(path, options) {
      requests.push(path);
      if (path === '/api/analyze') analyzed.push(JSON.parse(options.body).inventory.map(item => item.assetId));
      return Response.json(await offlineApi(path, options));
    },
  });
  return {
    element, analyzed, requests,
    toggle(open) {
      const details = element('#inventory-items');
      details.open = open;
      details.ontoggle();
    },
    change(selector, value) {
      const control = element(selector);
      control.value = value;
      return control.onchange();
    },
    search(value) {
      const field = element('#filter');
      field.value = value;
      field.oninput();
    },
    get markup() {return element('#inventory-grid').innerHTML;},
  };
}

function assets(markup) {
  return [...markup.matchAll(/<td\b[^>]*>(asset-[\w-]+)<\/td>/g)].map(match => match[1]);
}

function groupedAssets(markup, label) {
  const groups = markup.split(/<tr\b[^>]*class="[^"]*\binventory-group-heading\b[^"]*"[^>]*>/);
  const group = groups.slice(1).find(html => html.split('</tr>', 1)[0].includes(label));
  assert.ok(group, `Expected inventory heading containing "${label}".`);
  return assets(group);
}

test('inventory is rendered on demand and groups only the rows that match the search and analysis scope', async () => {
  assert.match(template, /<details id="inventory-items" class="setup">/);
  assert.ok(!template.includes('id="scope-collection"'), 'Collection grouping should have no separate analysis scope control.');
  const storage = workspaceStorage();
  storage.set('counters-search-scope', JSON.stringify({collection: 'west'}));
  const ui = await openApp(storage);
  assert.equal(ui.markup, '');
  assert.equal(ui.element('#inventory-group').value, 'rarity');
  assert.equal(ui.element('#inventory-sort').value, 'inventory');
  ui.toggle(true);
  assert.deepEqual(groupedAssets(ui.markup, 'Mil-Spec'), [amber, birch, unpriced, tie]);
  assert.deepEqual(groupedAssets(ui.markup, 'Restricted'), [zulu, moss]);

  ui.change('#inventory-group', 'none');
  assert.deepEqual(assets(ui.markup), [zulu, amber, moss, birch, unpriced, tie]);
  assert.doesNotMatch(ui.markup, /inventory-group-heading/);
  ui.change('#inventory-direction', 'desc');
  assert.deepEqual(assets(ui.markup), [tie, unpriced, birch, moss, amber, zulu]);
  ui.change('#inventory-direction', 'asc');
  ui.change('#inventory-group', 'weapon');
  assert.deepEqual(groupedAssets(ui.markup, 'AK-47'), [amber, moss]);
  assert.deepEqual(groupedAssets(ui.markup, 'M4A4'), [birch, tie]);
  assert.deepEqual(groupedAssets(ui.markup, 'USP-S'), [zulu, unpriced]);
  ui.change('#inventory-group', 'storage');
  assert.deepEqual(groupedAssets(ui.markup, 'Main inventory'), [amber, unpriced, tie]);
  assert.deepEqual(groupedAssets(ui.markup, 'West &amp; &lt;Shelf&gt;'), [zulu, moss]);
  assert.doesNotMatch(ui.markup, /<Shelf>/);
  ui.search('main inventory');
  assert.deepEqual(assets(ui.markup), [amber, unpriced, tie]);
  ui.change('#inventory-group', 'rarity');
  assert.deepEqual(assets(ui.markup), [amber, unpriced, tie]);

  ui.change('#inventory-group', 'collection');
  ui.search('');
  assert.deepEqual(groupedAssets(ui.markup, 'West Collection'), [zulu, moss]);
  ui.search('bIrCh');
  assert.deepEqual(groupedAssets(ui.markup, 'East Collection'), [birch, unpriced, tie]);
  assert.doesNotMatch(ui.markup, /West Collection/);
  assert.deepEqual(ui.requests, ['/api/catalog', '/api/analyze']);
  assert.equal(ui.element('#count').textContent, '6');

  ui.change('#inventory-sort', 'float');
  await ui.change('#scope-rarity', '2');
  assert.deepEqual(groupedAssets(ui.markup, 'East Collection'), [birch, tie, unpriced]);
  assert.deepEqual(ui.analyzed.at(-1), [amber, birch, unpriced, tie]);
  assert.equal(ui.element('#count').textContent, '4');
  ui.toggle(false);
  assert.equal(ui.markup, '');
  ui.search('West');
  assert.equal(ui.markup, '');
  ui.toggle(true);
  assert.match(ui.markup, /No matching items/);
});

test('float and price use numeric sorting, preserve equal rows and keep missing prices at the end', async () => {
  const csroiPrices = Object.fromEntries([[zuluName, 1], [amberName, 25], [birchName, 4]].map(([name, price]) =>
    [name, {...prices[name], price, source: 'csroi-estimate'}]));
  const storage = workspaceStorage({inventory, prices, csroiPrices, priceSource: 'steam'});
  const ui = await openApp(storage);
  const results = ui.element('#results').innerHTML;
  ui.toggle(true);
  ui.change('#inventory-group', 'none');
  ui.change('#inventory-sort', 'float');
  assert.deepEqual(assets(ui.markup), [birch, tie, amber, moss, zulu, unpriced]);
  ui.change('#inventory-direction', 'desc');
  assert.deepEqual(assets(ui.markup), [unpriced, zulu, moss, amber, birch, tie]);
  ui.change('#inventory-sort', 'price');
  assert.deepEqual(assets(ui.markup), [zulu, birch, tie, amber, moss, unpriced]);
  ui.change('#inventory-direction', 'asc');
  assert.deepEqual(assets(ui.markup), [amber, birch, tie, zulu, moss, unpriced]);
  ui.change('#inventory-sort', 'name');
  assert.deepEqual(assets(ui.markup), [amber, moss, birch, tie, unpriced, zulu]);
  assert.equal(ui.element('#results').innerHTML, results);
  assert.deepEqual(ui.analyzed, [[zulu, amber, moss, birch, unpriced, tie]]);

  ui.change('#inventory-sort', 'price');
  await ui.change('#price-source', 'csroi');
  assert.deepEqual(assets(ui.markup), [zulu, birch, tie, amber, moss, unpriced]);
  await ui.change('#price-source', 'steam');
  assert.deepEqual(assets(ui.markup), [amber, birch, tie, zulu, moss, unpriced]);
  ui.change('#inventory-group', 'collection');
  ui.change('#inventory-direction', 'desc');
  ui.search('moss');
  const restored = await openApp(storage);
  assert.equal(restored.markup, '');
  assert.equal(restored.element('#filter').value, '');
  assert.equal(restored.element('#inventory-group').value, 'collection');
  assert.equal(restored.element('#inventory-sort').value, 'price');
  assert.equal(restored.element('#inventory-direction').value, 'desc');
  restored.toggle(true);
  assert.deepEqual(groupedAssets(restored.markup, 'East Collection'), [birch, tie, amber, unpriced]);
  assert.deepEqual(groupedAssets(restored.markup, 'West Collection'), [zulu, moss]);
});

test('rarity scope uses numeric color hooks for each tier and leaves All rarities neutral', async () => {
  const additionalInventory = additionalTiers.map(skin => ({assetId: skin.id, skinId: skin.id, float: .01}));
  const ui = await openApp(workspaceStorage({inventory: [...inventory, ...additionalInventory], prices}));
  const options = [...ui.element('#scope-rarity').innerHTML.matchAll(/<option\b([^>]*)>([^<]+)<\/option>/g)];
  assert.equal(options.length, 7);
  assert.equal(options[0][2], 'All rarities');
  assert.doesNotMatch(options[0][1], /data-rarity/);
  assert.equal(options.at(-1)[2], 'Covert');
  for (const [rarity, option] of options.slice(1).entries()) {
    assert.ok(option[1].includes(`value="${rarity}"`));
    assert.ok(option[1].includes(`data-rarity="${rarity}"`));
    assert.ok(style.includes(`[data-rarity="${rarity}"]`));
  }
  assert.ok(/\[data-rarity="5"\][^{]*\{[^}]*#eb4b4b\b/i.test(style), 'Covert should use its red palette color.');
  await ui.change('#scope-rarity', '5');
  assert.deepEqual(ui.analyzed.at(-1), ['tier-5']);
});
