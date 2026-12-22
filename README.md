# CounterS

A web app for exploring CS2 trade-up contracts using your inventory's exact floats. Pricing defaults to Steam's lowest advertised prices, with CSROI bulk estimates available as an option. It requires Node.js 24.5 or newer and uses no third-party runtime dependencies or API keys.

```sh
npm start
# Development auto-restart: npm run dev
# Calculation tests: npm test
```

Run from the repository root and open `http://127.0.0.1:3000/`. The startup message prints the checkout path. Use `npm run dev` to restart automatically when Node source files change, and refresh the page after front-end edits. `PORT` overrides the default. `/api/health` checks the server and loaded catalog. The server listens on loopback and is intended for a single local workspace.

## Reviewing contributions

CounterS requires no agent skills or plugins. Check unfamiliar changes in the GitHub file list before opening them in a coding agent. Review agent instructions, hidden configuration, symlinks, scripts and deployment destinations. Use a sandbox with approval for network access. See [AGENTS.md](AGENTS.md) for the review policy.

`npm test` checks the project for unexpected skill locations and guards against the incorrect private hostname previously suggested by a Render deployment skill. These checks run after checkout and cannot prevent discovery when an agent first opens a directory. They leave personal skills and settings untouched.

## Standalone visualization

Run `npm run build` to generate `public/index.html` and `dist/CounterS.html`. Open either self-contained HTML file in a browser or an HTML visualization panel. It includes the skin catalog and ROI calculator, supports manual skin entry, and can import and export CounterS workspace JSON. Calculate ROI offline with saved quotes from an imported workspace.

Start the local server to load a public Steam inventory or refresh prices. Visualization hosts may restrict downloads or browser storage.

Edit `public/index.template.html`, `public/style.css`, and `public/app.js`, then rebuild. The local server serves the template and its source assets.

## Load or add skins

### Public Steam inventory

In the running app, enter your 17-digit SteamID64 and click **Load public inventory by SteamID**. CounterS loads supported weapon skins with exact floats from your public CS2 inventory and reports skipped skins. Reloading preserves manual entries and previously added storage skins. The summary counts each type separately when it is retained outside the public inventory. CounterS can reuse Steam quotes fetched within the past 24 hours.

### Manual entry

Open **Add skin manually**, select a weapon finish from the catalog, and enter its exact float within the skin's supported range. Check **StatTrak** for a supported StatTrak variant and click **Add skin** to append it to the workspace. Manual entry works in the running app and standalone HTML. You can use it to include individual skins when an inventory is private or Steam omits the item's float.

### Add skins from a Storage Unit

In the running app, open **Add storage unit** and enter the SteamID64 for your public inventory. Enter an optional unit label and click **Save baseline** before retrieving items. Keep the tab open while you use **Retrieve Items** on that Storage Unit in CS2. Once those items appear in your public inventory, click **Scan retrieved skins**.

Review the newly visible weapon skins with exact floats. Select only the skins you retrieved, then click **Add selected**. You can scan again if Steam has yet to show the items. CounterS appends the selected skins with the unit label and keeps your current inventory and quotes. Public inventory refreshes retain saved manual entries and storage labels.

### Workspace backup

Use **Export inventory** to save the workspace and any quotes. In the standalone HTML, **Import workspace** opens a CounterS workspace JSON file and replaces the current workspace. CounterS supports up to 2,000 skins and limits standalone imports to 2 MB. Floats must be numbers within the skin's supported range, asset IDs must identify distinct physical skins, and `prices` is optional.

```json
{
  "inventory": [
    {"assetId": "unique-steam-asset-id", "skinId": "ID from /api/catalog", "float": 0.04, "stattrak": false, "souvenir": false}
  ],
  "prices": {
    "Weapon | Finish (Factory New)": {
      "price": 12.34,
      "currency": "USD",
      "source": "steam-last-sale",
      "timestamp": "2026-10-21T12:00:00Z"
    }
  }
}
```

`/api/catalog` lists supported skin IDs, collections, float limits, and rarities. A contract needs prices for every input market name and every possible output market name. Export after analysis to obtain `requiredPriceNames` for missing quotes.

## Browse inventory

Open **Inventory items** to browse weapon skins grouped by rarity. Use **Group by** to switch to collection, weapon, storage location, or a single list. Sort each group by import order, skin name, exact float, or price from the selected source. Missing prices stay at the bottom in both directions. Search narrows the displayed rows, and CounterS remembers your grouping and sorting choices. Use the separate pricing and ranking scope controls to change which skins enter the calculation.

## Pricing and ROI

Gross ROI = `(Σ(output probability × output price) − Σ(input price)) / Σ(input price)`. No selling fees are deducted. Inputs are valued at current quoted market value, including owned skins. Each collection gets probability equal to its fraction of inputs; its eligible next-tier finishes split that probability equally. StatTrak states and rarities cannot be mixed.

**Refresh Steam prices** uses Steam's public `market/priceoverview` endpoint's `lowest_price`, with app ID 730, currency 1 (USD), US country, and English language. Quotes have source `steam-lowest-listing` and the time they were fetched. No Steam login or API key is required. The displayed price is the lowest advertised buyer price including buyer fees, not the last sale or what a seller receives. Both inputs and outputs use this same gross pricing basis; no selling fees are deducted from ROI. These are market-name/wear-band prices, not exact-float listings.

Choose **CSROI estimates (bulk)** under **Price source** to opt in, then click **Refresh CSROI estimates**. CounterS downloads one public USD snapshot without a key and uses positive `steam.last_24h` estimates for the exact names in scope. CSROI credits Skinledger for its Steam data and publishes its snapshot on a roughly six-hour schedule. Estimates can reflect recent sales and can differ from Steam's current lowest listing. CounterS shows when it downloaded the snapshot because individual market quote times are unavailable. [CSROI FAQ and pricing attribution](https://csroi.com/faq/)

The local server shares a download across simultaneous refreshes and keeps it in memory for 15 minutes. The request to CSROI contains no inventory, SteamID, or market names. Missing estimates keep the affected scope from ranking. Switching to Steam restores the Steam quote set and any cooldown. Workspace exports retain Steam and imported prices in `prices` and CSROI estimates in `csroiPrices`, with `priceSource` recording the selected mode. An estimate uses the `csroi-estimate` source and its `timestamp` records the snapshot download. Both sets can be imported and used in standalone mode.

CounterS checks evaluated contract inputs and outputs first, then checks the other weapon skins. The server starts uncached Steam Market requests at least five seconds apart and increases the gap after rate limits. It deduplicates requests and caches quotes and unavailable listings for five minutes. If Steam rate-limits the refresh, CounterS honors Steam's `Retry-After` with a one-minute minimum. When Steam gives no usable retry time, the pause starts at two minutes and doubles after consecutive rate limits, up to 15 minutes. The countdown survives page reloads. Click **Resume Steam prices** when the countdown ends.

While required Steam quotes are missing, CounterS reuses saved Steam quotes for up to 24 hours so long refreshes can finish across pauses. The browser saves recent Steam quotes when you replace or clear a workspace. The running server also saves successful Steam quotes in `data/.steam-price-cache.json` for reuse across restarts, browsers, and both loopback addresses. The file records only public market names, USD prices, and quote timestamps. Refreshing a fully priced scope reuses quotes for one hour. Steam quotes between one and 24 hours old stay available until a replacement quote arrives or Steam confirms there is no listing. A live refresh preserves prices outside the selected scope. Quotes retain their original timestamps.

Pricing progress shows separate counts for inventory skin quotes and trade-up output quotes. A Steam listing is checked once for each unique market name, so duplicate skins in the same wear tier share a quote. A possible output already in the inventory also shares that quote.

The server exposes public weapon inventory retrieval (`/api/inventory?steamId=...`), a trade-up workspace response (`format=workspace`), and lowest listings for names in the weapon catalog (`/api/price?name=...`). Inventory page requests are spaced two seconds apart, simultaneous requests for the same inventory are deduplicated, and an inventory-specific cooldown applies after a `429`. Missing exact floats are skipped in the workspace response. Inventory and Market requests need outbound HTTPS access to `steamcommunity.com`.

Imported quotes support `steam-last-sale` for a user-supplied last-sale assertion and `steam-history` for aggregated sale history. Imported quotes are not independently verified. Quotes older than 24 hours are marked stale in details; staleness is not an automatic exclusion. All quotes are USD; no exchange conversion is performed. ROI ignores sticker premiums, float premiums, market depth, and execution slippage.

### Track completed trade-ups

Choose **Simulate execution** for a single random preview weighted by the contract’s outcome probabilities. The popup shows the result, float, odds and current price including any output override. Images require the running app and an available Steam thumbnail. Close the preview to return without changing inventory or rankings.

After completing a trade-up in CS2, choose **Mark executed** on its ranked card and confirm. CounterS removes those ten specific assets from the current page and ranks the remaining inventory using your active filters and quotes. Other copies of the same finish stay available. If fewer than ten compatible skins remain, there may be no further contracts.

An explicit inventory export contains only the remaining skins. This only tracks inputs. It sends no trade to Steam and adds no predicted reward. Reload the page to restore the saved inventory, or load your public Steam inventory again to see actual changes once Steam updates.

### Low floats and prices

CounterS marks inputs and potential outputs below 0.01 as **Low float**. The Steam price overview and the Steam estimates in CSROI's bulk snapshot share a single quote per market name and wear tier. Check individual listings before using a rare input. The calculator applies no automatic premium. For example, a 0.005 and a 0.060 input of the same finish can have the same quoted price but produce different output wear. Both physical skins can be useful, including together in one contract.

### Edit prices

**View contract** opens the inputs and outcomes below the rankings. Select **Hide contract** to close them, or use **↑ Collapse contract** at the bottom to return to that ranking. Switching contracts keeps your output edits for the current analysis.

In **Inventory items** or **View contract**, edit a USD price and press Enter or leave the field. Clear the field to restore the current quote. No separate appraisal form is required.

- **Input prices** apply to one physical skin, including a manual entry. CounterS recalculates inventory value and both ranking views. Overrides are saved in the workspace, apply across price sources and survive public reloads when the same asset and float return. The original market quotes stay separate.
- **Output prices** adjust the selected contract’s expected return, probability of profit and gross ROI. Its original ranking position and the overall best ROI stay unchanged. Adjustments are specific to the price source and float rule and last until the workspace is replaced or the page reloads. They are excluded from exports.

## Benchmark contract search

Start the local server on port 3000. From a second terminal in the repository root, run `node scripts/benchmark-search.js <SteamID64> steam` with a public 17-digit SteamID64 in place of the placeholder. The default `steam` mode reads the server's cached quotes, so refresh Steam prices in the app first. Use `csroi` as the final argument to benchmark the bulk estimates instead. Both modes request a fresh public inventory and exclude manual entries and stored items that are hidden on Steam.

Append `--deep` after the source to compare the default budget with 30 million and 60 million candidates on the same quotes. Each run reports gross ROI percentages in rank order. Deeper runs stop once the result is exact or quotes are missing. These caps apply only to the benchmark.

The script times the combined and standard-only searches in milliseconds, excluding inventory and price retrieval. It reports how many combinations were checked or pruned, any missing prices, and whether the search hit its limit. For each eligible rarity and StatTrak group with at least 26 priced skins, it compares up to three 26-item subsets against exhaustive rankings. Each subset has 5,311,735 possible contracts.

`hits` counts matching top-ten ROI values across `slots` comparisons, including ties. `perfect` counts subsets with all ten matches. Subsets missing output quotes are skipped. The script exits with an error if no subset qualifies or if an exact result disagrees with the exhaustive calculation. Subset agreement measures ranking quality on those samples only.

## Search scope and float rules

Use **Rarity** and **Location** above the pricing controls to limit both live pricing and contract search. Selections combine, and the app shows how many skins are in scope. Rankings appear after all selected skins and evaluated outputs have quotes. The filters are retained across page reloads.

Check **Disable StatTrak** in **Outputs** to switch instantly to standard-only rankings. Mixed inventories prepare both searches, each with a separate three-million-contract budget. Price refreshes cover both views. Switching uses the prepared results without requesting prices or running another search. CounterS remembers your choice.

The analyzer ranks physical 10-item combinations within eligible rarity/StatTrak groups by gross expected ROI and returns the top ten. Each view scores up to 3,000,000 combinations. A group is searched exhaustively when its combinations fit within its share of the budget. With inventory, settings and quotes held fixed, increasing the budget preserves or improves the best ROI values found. For larger fully priced groups, the search splits the possible average floats wherever an output changes wear tier. Within each interval, the price of each collection’s outputs is fixed. The solver uses the possible remaining floats and each skin’s contribution to expected return to rule out combinations that cannot reach the top ten. It checks contenders using their original floats and inventory order. This preserves separate physical inputs even when they have identical market names. With missing quotes it uses a limited search to discover prices instead.

 **Exact rankings** means all eligible combinations were scored or safely ruled out for the selected prices and float rule. **Sampled rankings** means a scoring or traversal limit was reached and better contracts may exist. The number scored is not a probability of finding the true top ten.

Price planning covers the range of possible output floats and may request extra wear tiers between the extremes. A missing output quote only blocks rankings when a scored contract reaches that tier.

Normalized mode averages `(input float − input skin min) / (input skin max − input skin min)` then calculates `output min + average × (output max − output min)`. Legacy mode uses the raw average input float instead. The UI exposes the choice; confirm current CS2 mechanics against the live game before trading. Standard contracts only: five-Covert knife/glove contracts are not implemented. This is an analysis tool and does not execute trades or contracts.

## Catalog attribution

The bundled 1,455-entry single-collection weapon-finish catalog derives from [ByMykel/CSGO-API](https://github.com/ByMykel/CSGO-API), retrieved October 21, 2026. Its MIT license is in `data/CATALOG-LICENSE`. The running server loads contract thumbnails from the Steam CDN using the bundled catalog. Standalone contract details show skin names and values. This app is not affiliated with Valve. Project license: GPL-3.0, see `LICENSE`.

## Public hosting on Render

The local server stays on loopback. Never tunnel it or deploy `server.js`. For the separate hosted build use the [Render Blueprint](https://render.com/docs/blueprint-spec) in `render.yaml` from the reviewed V1.10 branch. Deploy the Node API first and then the static calculator. Both services use manual deployments and their assigned HTTPS hostnames. No keys, payment information, database or persistent disk are needed. Run `npm test` locally before deployment. Check `/api/health`, then verify a public import, prices, contract details and images in a browser after each release.

Anyone with the URL can use the app. Contract analysis runs in a browser worker. Saved inventory and overrides stay in browser storage, so clear site data on shared devices. The host processes public Steam IDs, inventory responses, requested listing names and image IDs. URLs may appear in provider logs. Steam receives inventory and listing requests. The CSROI snapshot request sends no user data.

[Render DDoS protection](https://render.com/docs/ddos-protection) supplements application limits. Live endpoints require browser verification and accept only the original app or the exact production calculator origin. Obvious crawlers are rejected. Each page generates an in-memory identifier for its browser check. Parallel requests share verification even if Render forwards different addresses. Quotas apply by page, by address and across the service. Shared networks can hit limits together. Global quotas and concurrency limits also apply. Verification deters basic automation and cannot establish identity or stop all bots. The public health check returns only readiness and catalog size.

[Free services](https://render.com/docs/free) sleep after 15 idle minutes and can take about a minute to wake. Usage quotas apply. In-memory limits, verification and caches reset on restart. Steam may throttle or block shared hosting addresses. A healthy page alone does not establish live market access.

The image service caches up to 16 MiB of validated public PNGs in memory, honors cache expiry and pauses uncached fetches on Steam rate limits. Hosted contract details fetch each distinct thumbnail once per view, with up to three downloads at a time. A stale browser check or temporary gateway error can trigger one retry. Rate-limited responses are never retried automatically.

If a browser blocks an import before Steam is contacted, open the HTTPS site in a new tab to reload the hosted client. Live requests send referrer information only to the same origin. The server accepts a suppressed Origin when the browser confirms a same-origin request. Requests from the static calculator use credential-free CORS and must include its exact origin. No other cross-origin clients are enabled. The static client retries only network failures on the initial browser check during cold starts.

## Google Search

Use https://counters-tradeups.onrender.com/ for the full calculator and its sitemap. The older https://counters-cs2.onrender.com/ still opens existing saved workspaces and declares the same canonical calculator URL. Both hosts advertise the primary sitemap. The previous sitemap URL also lists only the primary calculator, so earlier submissions stay consistent. Browser storage is separate for each hostname. Reimport your SteamID on the new page, or keep the previous address for existing local edits. On the Node host, Googlebot and Google Inspection Tool may fetch the same public page, scripts, styles and bundled catalog as browsers when the ingress address matches Google’s common crawler ranges. On Render the public file check uses a single CF-Connecting-IP when present, otherwise the final forwarded address. This proxy hint does not authenticate callers or change quotas. Live endpoints retain their verification checks. Discovery files are public.

Refresh data/google-crawlers.json from https://developers.google.com/static/crawling/ipranges/common-crawlers.json when Google changes its ranges. Store only the IPv4 and IPv6 CIDR strings in a JSON array, review the diff and run npm test. The running app makes no Google requests. Use a URL-prefix property in Search Console for this host.

## Local API safeguards

Local API calls reject conflicting browser origin or fetch metadata. Send POST bodies as uncompressed application/json. Loopback command-line health and quote checks still work. Both servers cap decoded Steam inventory pages at 12 MiB and individual price responses at 64 KiB. These checks require no additional network calls.

Keep the public Google ownership HTML file in hosted-server.js available on the original Render host for Search Console rechecks. The server serves only the assigned filename, excludes it from indexing and does not expose files from disk.

### Static calculator deployment

Build with `node scripts/build-search-homepage.js` in a fresh checkout with an empty or absent `.search-site` directory. Publish only that output directory. The build uses the shared application template, catalog, worker and scripts. It checks the Render URL and emits the verification page, robots.txt and a single-page sitemap. The UI loads and ranks saved quotes without the Node service. New imports, prices and thumbnails can take longer when the free service wakes up.

Use the exact security headers in `render.yaml`, including the static site's worker and connect policies. For dashboard-managed sites update the response headers separately before deploying. Run `npm.cmd test` and verify that opening the static URL immediately shows Inputs and Outputs. Test a SteamID import, quote refresh, worker results and contract images in a browser. Inspect the live URL in the static site's Search Console property and check the canonical URL and sitemap. Never publish the repository root.
