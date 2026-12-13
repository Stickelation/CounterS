import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {createStandaloneApi} from '../lib/standalone-api.js';

const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const steamId = '76561198000000000';
const catalog = [{
  id: 'skin', name: 'P250 | Fixture', rarity: 2, collection: 'sample', collectionName: 'Fixture Collection',
  min: 0, max: .65, stattrak: true,
}];
const offlineApi = createStandaloneApi(catalog);
const item = (assetId, float, fields) => ({assetId, skinId: 'skin', float, stattrak: false, ...fields});

test('storage scan compares public snapshots and adds only reviewed new assets with exact floats', async () => {
  const marketName = 'P250 | Fixture (Factory New)';
  const steamQuote = {price: 1, currency: 'USD', source: 'steam-lowest-listing', timestamp: '2026-12-12T12:00:00.000Z'};
  const manual = item('manual-00000000-0000-4000-8000-000000000101', .055, {floatSource: 'manual'});
  const initial = {
    inventory: [item('101', .01), item('102', .02, {storageUnit: 'Existing unit'}), manual],
    prices: {[marketName]: steamQuote},
    csroiPrices: {[marketName]: {...steamQuote, source: 'csroi-estimate'}},
    priceSource: 'csroi',
  };
  const storage = new Map([['counters-workspace', JSON.stringify(initial)]]);
  const workspace = () => JSON.parse(storage.get('counters-workspace'));
  const publicRequests = [];
  const exactFloat = Number('0.1234567890123456');
  const responses = [
    Response.json({items: [item('101', .01), item('103', null)]}),
    Response.json({error: 'Steam inventory is rate limited.'}, {status: 429, headers: {'Retry-After': '61'}}),
    Response.json({items: [
      item('101', .01), item('102', .02), item('103', .03),
      item('104', exactFloat), item('104', exactFloat), item('105', .21, {stattrak: true}),
      item('106', null), item('107', .80), item('108', .12, {skinId: 'unknown'}),
    ]}),
  ];
  const publicRows = [item('101', .01), item('102', .02), item('104', exactFloat)];
  const publicReloads = [publicRows, publicRows.slice(0, 2)];
  let now = Date.parse('2026-12-12T12:00:30Z');
  const elements = new Map();
  function element(selector) {
    if (!elements.has(selector)) {
      elements.set(selector, {
        value: selector === '#float-rule' ? 'normalized' : '',
        checked: false, open: false, innerHTML: '', classList: {toggle() {}},
        querySelectorAll() {return [];},
      });
    }
    return elements.get(selector);
  }
  await runInNewContext(`(async()=>{\n${app}\n})()`, {
    document: {querySelector: element, querySelectorAll: () => []},
    location: new URL('http://127.0.0.1:3000/'), URL, URLSearchParams, AbortController,
    Date: class extends Date {static now() {return now;}},
    setTimeout: () => 1, clearTimeout() {},
    localStorage: {
      getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
    async fetch(path, options) {
      const url = new URL(path, 'http://127.0.0.1:3000');
      if (url.pathname === '/api/inventory') {
        assert.equal(url.searchParams.get('steamId'), steamId);
        if (url.searchParams.get('format') === 'workspace') {
          const inventory = publicReloads.shift();
          assert.ok(inventory);
          return Response.json({inventory, prices: {}, report: {imported: inventory.length, unsupported: 0, missingFloat: 0, invalidFloat: 0}});
        }
        assert.equal(url.searchParams.has('format'), false);
        publicRequests.push(url.pathname);
        assert.ok(responses.length);
        return responses.shift();
      }
      return Response.json(await offlineApi(path, options));
    },
  });

  const before = workspace();
  element('#storage-steam-id').value = steamId;
  element('#storage-unit-label').value = 'Workshop unit';
  await element('#storage-scan-form').onsubmit({preventDefault() {}});
  assert.equal(publicRequests.length, 1);
  assert.deepEqual(workspace(), before);

  await element('#storage-scan').onclick();
  assert.equal(publicRequests.length, 2);
  assert.match(element('#storage-status').textContent, /rate limit/i);
  assert.deepEqual(workspace(), before);
  now += 61_000;
  await element('#storage-scan').onclick();
  assert.equal(publicRequests.length, 3);

  const candidates = element('#storage-candidates');
  assert.deepEqual([...candidates.innerHTML.matchAll(/<input\b[^>]*value="(\d+)"/g)].map(match => match[1]), ['104', '105']);
  assert.equal(element('#storage-add').disabled, true);
  assert.deepEqual(workspace(), before);
  candidates.onchange({target: {name: 'storage-skin', value: '104', checked: true}});
  assert.equal(element('#storage-add').disabled, false);
  await element('#storage-add').onclick();

  const imported = workspace();
  assert.deepEqual(imported.inventory.map(row => row.assetId), ['101', '102', manual.assetId, '104']);
  assert.equal(imported.inventory[1].storageUnit, 'Existing unit');
  assert.equal(imported.inventory[3].storageUnit, 'Workshop unit');
  assert.equal(imported.inventory[3].float, exactFloat);
  assert.deepEqual(imported.prices, before.prices);
  assert.deepEqual(imported.csroiPrices, before.csroiPrices);
  assert.equal(imported.priceSource, 'csroi');

  element('#steam-id').value = steamId;
  const submit = {preventDefault() {}};
  await element('#steam-id-form').onsubmit(submit);
  assert.match(element('#notice').textContent, /Kept 1 manual skin\b/);
  assert.doesNotMatch(element('#notice').textContent, /stored skin/);
  assert.deepEqual(workspace().inventory.map(row => row.assetId), ['101', '102', '104', manual.assetId]);

  await element('#steam-id-form').onsubmit(submit);
  assert.match(element('#notice').textContent, /Kept 1 stored skin\b/);
  assert.match(element('#notice').textContent, /Kept 1 manual skin\b/);
  assert.deepEqual(workspace().inventory.map(row => row.assetId), ['101', '102', '104', manual.assetId]);
  assert.equal(workspace().inventory.find(row => row.assetId === '104').storageUnit, 'Workshop unit');
});
