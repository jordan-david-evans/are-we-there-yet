# Are we there yet?

Pick a start point and a time, and see how far you could drive. A small Cloudflare Worker with no build step, API keys or database.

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
| `public/` | The page: a Leaflet map, search box and time slider |
| `src/index.js` | `/api/reach` and `/api/search`: checks input, calls the map services, caches results |
| `wrangler.jsonc` | Cloudflare settings |

The shaded area is an *isochrone*: everywhere reachable within the same time.

## Limits

- **60 minutes maximum**, set by the public routing server.
- **No live traffic.** Times come from typical road speeds.
- **Light use only.** It relies on free community servers: [Valhalla by FOSSGIS](https://github.com/valhalla/valhalla) for routing, plus OpenStreetMap's [Nominatim](https://operations.osmfoundation.org/policies/nominatim/) for search and its [map tiles](https://operations.osmfoundation.org/policies/tiles/). For a busy site, switch to a paid or self-hosted service by changing the URLs at the top of `src/index.js` and in `public/app.js`.
