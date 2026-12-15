import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createSteamSkinImageProvider} from '../lib/steam-skin-images.js';

const url = 'https://community.akamai.steamstatic.com/economy/image/test-skin';
const catalog = [
  {id: 'valid', image: url},
  {id: 'spoofed', image: 'https://community.akamai.steamstatic.com.example.invalid/economy/image/test-skin'},
  {id: 'redirect', image: url + '?redirect=example.invalid'},
];
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

test('only catalog images can be fetched, and concurrent requests share a credentialless download', async () => {
  let calls = 0;
  const getImage = createSteamSkinImageProvider(catalog, {fetchImpl: async (target, options) => {
    calls++;
    assert.equal(target, url);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(options.headers, {Accept: 'image/png'});
    return new Response(png, {headers: {'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=450000'}});
  }});

  for (const id of ['missing', 'spoofed', 'redirect', url]) {
    await assert.rejects(getImage(id), {status: 404});
  }
  assert.equal(calls, 0);
  const [first, second] = await Promise.all([getImage('valid'), getImage('valid')]);
  assert.equal(calls, 1);
  assert.equal(first, second);
  assert.deepEqual(first.body, png);
  assert.equal(first.cacheControl, 'public, max-age=432000');
});

test('unsafe or oversized images fail cleanly, and upstream no-store is respected', async () => {
  const responses = [
    new Response('<svg/>', {headers: {'Content-Type': 'image/svg+xml'}}),
    new Response('invalid pixels', {headers: {'Content-Type': 'image/png'}}),
    new Response(Buffer.alloc(512 * 1024 + 1), {headers: {'Content-Type': 'image/png'}}),
    new Response(png, {headers: {'Content-Type': 'image/png', 'Cache-Control': 'no-store, max-age=900'}}),
  ];
  const getImage = createSteamSkinImageProvider(catalog, {fetchImpl: async () => responses.shift()});
  for (let n = 0; n < 3; n++) await assert.rejects(getImage('valid'), {status: 502});
  assert.equal((await getImage('valid')).cacheControl, 'no-store');
});

function publicImage(age = 0, policy = 'public, max-age=180') {
  return new Response(png, {headers: {'Content-Type': 'image/png', 'Cache-Control': policy, Age: String(age)}});
}

test('cached images share a URL, deduct upstream Age and expire without sliding on hits', async () => {
  let time = 0, calls = 0;
  const getImage = createSteamSkinImageProvider([...catalog, {id: 'alias', image: url}], {
    now: () => time, fetchImpl: async () => publicImage(++calls === 1 ? 150 : 0),
  });
  assert.equal((await getImage('valid')).cacheControl, 'public, max-age=30');
  time = 12_100;
  assert.equal((await getImage('alias')).cacheControl, 'public, max-age=17');
  assert.equal(calls, 1);
  time = 30_000;
  assert.equal((await getImage('valid')).cacheControl, 'public, max-age=180');
  assert.equal(calls, 2);
});

test('private, no-store, unapproved and stale image responses are never reused', async () => {
  for (const [policy, age] of [
    ['public, max-age=90, Private', 0], ['public, no-store, max-age=90', 0],
    ['public, no-cache, max-age=90', 0], ['max-age=90', 0],
    ['public, max-age=90', 90], ['public, max-age=90', -1],
  ]) {
    let calls = 0;
    const getImage = createSteamSkinImageProvider(catalog, {
      fetchImpl: async () => { calls++; return publicImage(age, policy); },
    });
    for (let i = 0; i < 2; i++) assert.equal((await getImage('valid')).cacheControl, 'no-store', policy);
    assert.equal(calls, 2, policy);
  }
});

test('image cooldown blocks distinct uncached downloads while serving fresh cached images', async () => {
  let time = 0, calls = 0;
  const getImage = createSteamSkinImageProvider([...catalog,
    {id: 'limited', image: url + '-limited'}, {id: 'other', image: url + '-other'},
  ], {
    now: () => time,
    fetchImpl: async () => ++calls === 2
      ? new Response(null, {status: 429, headers: {'Retry-After': '90'}}) : publicImage(),
  });
  await getImage('valid');
  await assert.rejects(getImage('limited'), {status: 429, retryAfter: 90});
  time = 89_500;
  await assert.rejects(getImage('other'), {status: 429, retryAfter: 1});
  assert.deepEqual((await getImage('valid')).body, png);
  assert.equal(calls, 2);
  time = 90_000;
  assert.deepEqual((await getImage('other')).body, png);
  assert.equal(calls, 3);
});

test('upstream 404 stays a missing image and does not block a later download', async () => {
  let calls = 0;
  const getImage = createSteamSkinImageProvider(catalog, {
    fetchImpl: async () => ++calls === 1 ? new Response(null, {status: 404}) : publicImage(),
  });
  await assert.rejects(getImage('valid'), {status: 404, invalidImage: false});
  assert.deepEqual((await getImage('valid')).body, png);
  assert.equal(calls, 2);
});
