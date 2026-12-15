import {steamCooldown,steamRateLimitError} from './steam-cooldown.js';
const steamImageUrl = /^https:\/\/community\.akamai\.steamstatic\.com\/economy\/image\/[A-Za-z0-9_-]+$/;
const signInBadge = 'https://shared.akamai.steamstatic.com/community_assets/images/steamworks_docs/english/sits_large_noborder.png';
const maxImageBytes = 512 * 1024;
const maxCacheAge = 5 * 24 * 60 * 60;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function createSteamSkinImageProvider(catalog, {fetchImpl = fetch, now = Date.now} = {}) {
  const urls = new Map(catalog.filter(skin => steamImageUrl.test(skin.image)).map(skin => [skin.id, skin.image]));
  urls.set('sign-in-badge', signInBadge);
  const pending = new Map();

  const cache = new Map();
  let bytes = 0, cooldown = 0;
  function evict(url) {
    bytes -= cache.get(url).result.body.length;
    cache.delete(url);
  }

  async function download(url) {
    let status = 502, invalid = false;
    try {
      const response = await fetchImpl(url, {
        headers: {Accept: 'image/png'}, credentials: 'omit', redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status === 429) {
        cooldown = Math.max(cooldown, steamCooldown(response.headers.get('Retry-After'), now()));
        status = 429;
      } else if (response.status === 404) status = 404;
      invalid = response.ok;
      const type = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
      if (!response.ok || !response.body || type !== 'image/png' ||
          Number(response.headers.get('Content-Length')) > maxImageBytes) {
        await response.body?.cancel();
        throw Error('Invalid image response.');
      }

      invalid = false;
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.byteLength;
        if (size > maxImageBytes) { invalid = true; throw Error('Image too large.'); }
        chunks.push(chunk);
      }
      invalid = true;
      const body = Buffer.concat(chunks, size);
      if (!body.subarray(0, pngSignature.length).equals(pngSignature)) throw Error('Invalid PNG signature.');

      const directives = (response.headers.get('Cache-Control') || '').split(',').map(value => value.trim().toLowerCase());
      const maxAge = Number(directives.find(value => /^max-age=\d+$/.test(value))?.slice(8) || 0);
      const age = Number(response.headers.get('Age') || 0);
      const ttl = Math.min(maxAge - age, maxCacheAge);
      const cacheable = Number.isSafeInteger(ttl) && ttl > 0 && age >= 0 &&
        directives.includes('public') && !directives.some(value => /^(private|no-store|no-cache)(?:=|$)/.test(value));
      const result = {body, cacheControl: cacheable ? 'public, max-age=' + ttl : 'no-store'};
      if (cacheable) {
        while (cache.size >= 256 || bytes + size > 16 * 1024 * 1024) evict(cache.keys().next().value);
        cache.set(url, {result, expires: now() + ttl * 1000});
        bytes += size;
      }
      return result;
    } catch {
      if (status === 429) throw steamRateLimitError('Steam images', cooldown, now());
      throw Object.assign(Error('Steam skin image unavailable.'), {status, invalidImage: invalid});
    }
  }

  return async function getSkinImage(skinId) {
    const url = urls.get(skinId);
    if (!url) throw Object.assign(Error('Skin image not found.'), {status: 404});

    const hit = cache.get(url);
    if (hit) {
      const remaining = Math.floor((hit.expires - now()) / 1000);
      if (remaining > 0) return {body: hit.result.body, cacheControl: 'public, max-age=' + remaining};
      evict(url);
    }
    if (now() < cooldown) throw steamRateLimitError('Steam images', cooldown, now());
    if (!pending.has(url)) pending.set(url, download(url).finally(() => pending.delete(url)));
    return pending.get(url);
  };
}
