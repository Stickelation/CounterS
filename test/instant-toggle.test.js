import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {createStandaloneApi} from '../lib/standalone-api.js';

const origin = 'http://127.0.0.1:3000/';
const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const catalog = [
  {id: 'input', name: 'P250 | Fixture', rarity: 2},
  {id: 'output', name: 'P250 | Upgrade', rarity: 3},
].map(skin => ({...skin, collection: 'fixture', collectionName: 'Fixture Collection', min: 0, max: 1, stattrak: true}));
const inventory = Array.from({length: 20}, (_, index) => ({
  assetId: String(index + 1), skinId: 'input', float: .03, stattrak: index >= 10,
}));
const standardInput = 'P250 | Fixture (Factory New)';
const standardOutput = 'P250 | Upgrade (Factory New)';
const trackedInput = 'StatTrak™ ' + standardInput;
const trackedOutput = 'StatTrak™ ' + standardOutput;
const timestamp = new Date().toISOString();
const steamQuote = price => ({price, currency: 'USD', source: 'steam-lowest-listing', timestamp});
const steamPrices = {
  [standardInput]: steamQuote(1),
  [standardOutput]: steamQuote(20),
  [trackedInput]: steamQuote(2),
  [trackedOutput]: steamQuote(90),
};
const snapshotPrices = Object.fromEntries([
  [standardInput, .5], [standardOutput, 25], [trackedInput, 2], [trackedOutput, 110],
].map(([name, price]) => [name, {...steamQuote(price), source: 'csroi-estimate'}]));
const offlineApi = createStandaloneApi(catalog);

async function openApp(prices) {
  const storage = new Map([['counters-workspace', JSON.stringify({inventory, prices})]]);
  const requests = [];
  const elements = new Map();
  function element(selector) {
    if (!elements.has(selector)) {
      const node = {
        value: selector === '#float-rule' ? 'normalized' : '',
        checked: false, open: false, innerHTML: '', classList: {toggle() {}},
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
      getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
    async fetch(path, options) {
      const body = options?.body ? JSON.parse(options.body) : undefined;
      requests.push({path, body});
      if (path === '/api/prices/csroi') return Response.json({
        downloadedAt: timestamp,
        quotes: Object.fromEntries(body.names.filter(name => name in snapshotPrices).map(name => [name, snapshotPrices[name]])),
      });
      return Response.json(await offlineApi(path, options));
    },
  });
  return {
    element, requests,
    showStandardOnly(checked) {
      const control = element('#disable-stattrak');
      control.checked = checked;
      return control.onchange();
    },
  };
}

test('StatTrak toggles between prepared rankings immediately without another analysis request', async () => {
  const ui = await openApp(steamPrices);
  const analyzed = ui.requests.filter(request => request.path === '/api/analyze');
  assert.deepEqual(new Set(analyzed.map(request => request.body.disableStatTrak === true)), new Set([false, true]));
  assert.equal(ui.element('#roi').textContent, '+350.00%');
  assert.equal(ui.element('#checked').textContent, '2');
  const requestCount = ui.requests.length;

  ui.showStandardOnly(true);
  assert.equal(ui.element('#roi').textContent, '+100.00%');
  assert.equal(ui.element('#checked').textContent, '1');
  assert.equal(ui.element('#count').textContent, '20');
  ui.showStandardOnly(false);
  assert.equal(ui.element('#roi').textContent, '+350.00%');
  assert.equal(ui.element('#checked').textContent, '2');
  assert.equal(ui.requests.length, requestCount);
});

test('each prepared StatTrak mode gates ranks on its own quotes and a bulk refresh prices both modes', async () => {
  const ui = await openApp({
    [standardInput]: steamPrices[standardInput],
    [standardOutput]: steamPrices[standardOutput],
    [trackedInput]: steamPrices[trackedInput],
  });
  assert.equal(ui.element('#roi').textContent, '—');
  assert.doesNotMatch(ui.element('#results').innerHTML, /View contract/);
  ui.showStandardOnly(true);
  assert.equal(ui.element('#roi').textContent, '+100.00%');

  ui.element('#price-source').value = 'csroi';
  await ui.element('#price-source').onchange();
  assert.equal(ui.element('#roi').textContent, '—');
  await ui.element('#refresh-prices').onclick();
  const [bulk, ...extra] = ui.requests.filter(request => request.path === '/api/prices/csroi');
  assert.equal(extra.length, 0);
  assert.deepEqual([...bulk.body.names].sort(), [standardInput, standardOutput, trackedInput, trackedOutput].sort());
  assert.equal(ui.element('#roi').textContent, '+400.00%');
  const requestCount = ui.requests.length;
  ui.showStandardOnly(false);
  assert.equal(ui.element('#roi').textContent, '+450.00%');
  assert.equal(ui.requests.length, requestCount);
});
