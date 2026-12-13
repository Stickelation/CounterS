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
