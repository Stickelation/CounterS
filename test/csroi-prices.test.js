import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createCsroiPriceProvider} from '../lib/csroi-prices.js';
import {validateAnalysisQuotes} from '../lib/tradeup.js';

const steamName = 'AK-47 | Uncharted (Factory New)';
const otherName = 'StatTrak™ Glock-18 | Moonrise (Field-Tested)';

test('CSROI uses one fixed credential-free download and caches positive exact-name USD estimates', async () => {
  let time = Date.parse('2026-12-12T12:00:00Z');
  let requests = 0;
  const get = createCsroiPriceProvider({
    now: () => time,
    supportsName: name => name !== 'unsupported',
    async fetchImpl(url, options) {
      requests++;
      assert.equal(url, 'https://csroi.com/pricing.json');
      assert.equal(options.method, 'GET');
      assert.equal(options.credentials, 'omit');
      assert.equal(options.redirect, 'error');
      assert.equal(options.body, undefined);
      assert.ok(options.signal instanceof AbortSignal);
      return Response.json({
        [steamName]: {steam: {last_24h: 2.5 * requests, num_listings: 0}},
        [otherName]: {steam: {last_24h: 0}, csfloat: {last_24h: 2}},
        unsupported: {steam: {last_24h: 2}},
        malformed: {steam: {last_24h: '2.50'}},
      });
    },
  });

  assert.deepEqual(await get([]), {quotes: {}, downloadedAt: null});
  const [first, second] = await Promise.all([get([steamName]), get([steamName, otherName, 'unsupported', 'malformed'])]);
  const quote = {price: 2.5, currency: 'USD', source: 'csroi-estimate', timestamp: '2026-12-12T12:00:00.000Z'};
  assert.deepEqual(first, {downloadedAt: quote.timestamp, quotes: {[steamName]: quote}});
  assert.deepEqual(second, first);
  time += 14 * 60_000;
  assert.deepEqual(await get([steamName]), first);
  assert.equal(requests, 1);
  time += 60_000;
  const updated = await get([steamName]);
  assert.equal(requests, 2);
  assert.equal(updated.quotes[steamName].price, 5);
  assert.equal(updated.downloadedAt, '2026-12-12T12:15:00.000Z');
});

test('CSROI rejects oversized, malformed, and redirected responses and can retry', async () => {
  const responses = [
    new Response('oversized', {headers: {'Content-Length': '40000000'}}),
    new Response('invalid'),
    Response.redirect('https://example.invalid/prices'),
    Response.json({[steamName]: {steam: {last_24h: 1}}}),
  ];
  const get = createCsroiPriceProvider({fetchImpl: async () => responses.shift()});
  for (let attempt = 0; attempt < 3; attempt++) {
    await assert.rejects(get([steamName]), error => error.status === 502 && /usable CSROI snapshot/.test(error.message));
  }
  assert.equal((await get([steamName])).quotes[steamName].price, 1);
});

test('analysis requires a single pricing source and defaults to Steam for legacy requests', () => {
  const steamQuote = {price: 2.16, currency: 'USD', source: 'steam-lowest-listing', timestamp: '2026-12-12T12:00:00.000Z'};
  const steamPrices = {[steamName]: steamQuote};
  const csroiPrices = {[steamName]: {...steamQuote, source: 'csroi-estimate'}};
  assert.equal(validateAnalysisQuotes({prices: steamPrices}), steamPrices);
  assert.equal(validateAnalysisQuotes({prices: csroiPrices, alternatePrices: steamPrices, priceSource: 'csroi'}), csroiPrices);
  assert.throws(() => validateAnalysisQuotes({prices: {...csroiPrices,[otherName]: steamQuote}}), /does not match/);
  assert.throws(() => validateAnalysisQuotes({prices: steamPrices, priceSource: 'csroi'}), /does not match/);
  assert.throws(() => validateAnalysisQuotes({prices: steamPrices, alternatePrices: steamPrices, priceSource: 'steam'}), /does not match/);
});
