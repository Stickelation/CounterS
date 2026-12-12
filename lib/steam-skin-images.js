const steamImageUrl = /^https:\/\/community\.akamai\.steamstatic\.com\/economy\/image\/[A-Za-z0-9_-]+$/;
const signInBadge = 'https://shared.akamai.steamstatic.com/community_assets/images/steamworks_docs/english/sits_large_noborder.png';
const maxImageBytes = 512 * 1024;
const maxCacheAge = 5 * 24 * 60 * 60;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function createSteamSkinImageProvider(catalog, {fetchImpl = fetch} = {}) {
  const urls = new Map(catalog.filter(skin => steamImageUrl.test(skin.image)).map(skin => [skin.id, skin.image]));
  urls.set('sign-in-badge', signInBadge);
  const pending = new Map();

  async function download(url) {
    try {
      const response = await fetchImpl(url, {
        headers: {Accept: 'image/png'}, credentials: 'omit', redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      const type = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
      if (!response.ok || !response.body || type !== 'image/png' ||
          Number(response.headers.get('Content-Length')) > maxImageBytes) {
        await response.body?.cancel();
        throw Error('Invalid image response.');
      }

      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.byteLength;
        if (size > maxImageBytes) throw Error('Image too large.');
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks, size);
      if (!body.subarray(0, pngSignature.length).equals(pngSignature)) throw Error('Invalid PNG signature.');

      const directives = (response.headers.get('Cache-Control') || '').split(',').map(value => value.trim().toLowerCase());
      const maxAge = Number(directives.find(value => /^max-age=\d+$/.test(value))?.slice(8) || 0);
      const cacheable = maxAge > 0 && !directives.some(value => /^(private|no-store|no-cache)(?:=|$)/.test(value));
      return {body, cacheControl: cacheable ? `public, max-age=${Math.min(maxAge, maxCacheAge)}` : 'no-store'};
    } catch {
      throw Object.assign(Error('Steam skin image unavailable.'), {status: 502});
    }
  }

  return async function getSkinImage(skinId) {
    const url = urls.get(skinId);
    if (!url) throw Object.assign(Error('Skin image not found.'), {status: 404});

    if (!pending.has(url)) pending.set(url, download(url).finally(() => pending.delete(url)));
    return pending.get(url);
  };
}
