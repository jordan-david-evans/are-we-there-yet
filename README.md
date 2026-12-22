# Are we there yet?

Pick a start point in Australia and a time, and see how far you could drive. The calculation runs in the browser, so there's no routing service and no time cap. It's a small Cloudflare Worker with no build step, API keys or database.

## Deploy from GitHub

1. In the [Cloudflare dashboard](https://dash.cloudflare.com/?to=/:account/workers-and-pages), choose **Create application**, then **GitHub**, and select this repository.
2. Keep the Worker name as `are-we-there-yet`. It must match `name` in `wrangler.jsonc`.
3. Leave the build command blank and the deploy command as `npx wrangler deploy`.
4. Select **Save and Deploy**.

Every push to `main` then deploys automatically.

## Run locally

```bash
npm install
npm run dev
```

Run the tests with `npm test`.

## How it works

| File | Job |
| --- | --- |
| `public/index.html`, `app.js`, `style.css` | The page: a Leaflet map, search box and time slider |
| `public/reach.js` | The calculation: unpack the roads, find the quickest times (Dijkstra's algorithm), draw the outline |
| `public/reach-worker.js` | Runs `reach.js` on a background thread so the map stays smooth |
| `public/roads.bin` | Every public road in Australia as a 6.5 MB drive-time graph |
| `src/index.js` | `/api/search`: address lookup, with caching |
| `tools/build_roads.py` | Rebuilds `roads.bin` from the latest map data |

The shaded area is an *isochrone*: everywhere reachable within the same time.

## Rest breaks

On by default: 15 minutes after every 2 hours of driving. Change or switch them off in the panel, and the browser remembers. Breaks are taken out of the trip time before the calculation (`planBreaks()` in `public/reach.js`), so an 8 hour trip becomes 7 hr 15 min of driving.

## Chance of making it

The shading runs from very likely (dark) to unlikely (pale). A place's chance is the odds that the real drive fits in the time you have after breaks. It assumes real drives typically take 5% longer than the estimate and vary by about 16% (one standard deviation). Of that variation, 12% was measured against the Valhalla routing engine and the rest is an assumed allowance for daily delays, so **treat it as a rough guide, not a forecast**. It doesn't know the time of day. Adjust `TYPICAL` and `VARIATION` in `public/reach.js`.

## Updating the roads

```bash
pip install pyarrow numpy scipy
```

```bash
python tools/build_roads.py
```

Then run `npm test` and commit the new `roads.bin`. To cover another country, change the box of coordinates near the top of the script, and `countrycodes` in `src/index.js`. Cloudflare's limit is 25 MiB per file.

## Limits

- **Estimates only.** Times come from speed limits and road types, without traffic or turn restrictions. Against the Valhalla routing engine, in five towns not used for tuning, they were out by 11% on average.
- **No ferries**, so islands without a bridge aren't reachable.
- **The longest slider option is 24 hours.** Add more to `TIMES` in `public/app.js`.
- **Search and map images still use free OpenStreetMap servers**, which are for light use only: see the [search](https://operations.osmfoundation.org/policies/nominatim/) and [tile](https://operations.osmfoundation.org/policies/tiles/) policies.

Road data © OpenStreetMap contributors, via [Overture Maps](https://overturemaps.org/), under the [ODbL](https://opendatacommons.org/licenses/odbl/). `roads.bin` is derived from it and carries the same licence.
