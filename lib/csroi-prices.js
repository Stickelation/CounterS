const feedUrl = 'https://csroi.com/pricing.json';
const maxSnapshotBytes = 32 * 1024 * 1024;
const snapshotTtl = 15 * 60_000;

export function createCsroiPriceProvider({fetchImpl = fetch, now = Date.now, supportsName = () => true} = {}) {
  let snapshot;
  let pending;

  async function download() {
    try {
      const response = await fetchImpl(feedUrl, {
        method: 'GET', credentials: 'omit', redirect: 'error',
        headers: {Accept: 'application/json'}, signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok || !response.body || Number(response.headers.get('Content-Length')) > maxSnapshotBytes) {
        await response.body?.cancel();
        throw Error('Snapshot response unavailable or too large.');
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.byteLength;
        if (size > maxSnapshotBytes) throw Error('Snapshot too large.');
        chunks.push(chunk);
      }
      const data = JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('Expected a market-name map.');

      const prices = new Map();
      for (const [name, row] of Object.entries(data)) {
        const price = row?.steam?.last_24h;
        if (Number.isFinite(price) && price > 0 && supportsName(name)) prices.set(name, price);
      }
      if (!prices.size) throw Error('No usable CSROI prices.');
      return {prices, downloadedAt: now()};
    } catch {
      throw Object.assign(Error('Could not download a usable CSROI snapshot. Try again later.'), {status: 502});
    }
  }

  return async function csroiPrices(names) {
    if (!names.length) return {downloadedAt: null, quotes: {}};
    if (!snapshot || now() - snapshot.downloadedAt >= snapshotTtl) {
      pending ??= download().then(loaded => { snapshot = loaded; return loaded; }).finally(() => { pending = undefined; });
      await pending;
    }

    const downloadedAt = new Date(snapshot.downloadedAt).toISOString();
    const quotes = [];
    for (const name of names) {
      const price = snapshot.prices.get(name);
      if (price !== undefined) quotes.push([name, {price, currency: 'USD', source: 'csroi-estimate', timestamp: downloadedAt}]);
    }
    return {downloadedAt, quotes: Object.fromEntries(quotes)};
  };
}
