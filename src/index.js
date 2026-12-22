// Two small JSON endpoints. Everything else is a static file from public/.
//   GET /api/reach?lat=&lon=&minutes=  -> GeoJSON area you can drive to
//   GET /api/search?q=                 -> [{ name, lat, lon }]

const VALHALLA = "https://valhalla1.openstreetmap.de/isochrone";
const NOMINATIM = "https://nominatim.openstreetmap.org/search";
const MAX_MINUTES = 60; // enforced by the public Valhalla server; keep the slider in index.html in step
const DAY = 86400;

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const handler = { "/api/reach": reach, "/api/search": search }[url.pathname];
    if (!handler) return fail(404, "Not found");
    if (request.method !== "GET") return fail(405, "Use GET");

    try {
      return await handler(url.searchParams);
    } catch (err) {
      console.error(err);
      return fail(502, "The map service isn't responding. Try again shortly.");
    }
  },
};

async function reach(params) {
  const lat = number(params.get("lat"), -90, 90);
  const lon = number(params.get("lon"), -180, 180);
  const minutes = number(params.get("minutes"), 1, MAX_MINUTES);
  if (lat === null || lon === null || minutes === null) {
    return fail(400, `Need lat, lon and minutes (1 to ${MAX_MINUTES}).`);
  }

  const query = {
    // 4 decimals is about 11 m: plenty for driving, and nearby clicks share a cache entry.
    locations: [{ lat: Number(lat.toFixed(4)), lon: Number(lon.toFixed(4)) }],
    costing: "auto",
    contours: [{ time: Math.round(minutes) }],
    polygons: true,
  };
  const res = await cachedFetch(`${VALHALLA}?json=${encodeURIComponent(JSON.stringify(query))}`, DAY);

  if (!res.ok) return upstreamError(res);
  return json(await res.json(), DAY);
}

async function search(params) {
  const q = (params.get("q") ?? "").trim();
  if (q.length < 3 || q.length > 200) return fail(400, "Type at least 3 characters.");

  const query = new URLSearchParams({ q, format: "jsonv2", limit: "5" });
  const res = await cachedFetch(`${NOMINATIM}?${query}`, 7 * DAY);
  if (!res.ok) return upstreamError(res);

  const places = await res.json();
  return json(
    places.map((p) => ({ name: p.display_name, lat: Number(p.lat), lon: Number(p.lon) })),
    DAY,
  );
}

// Cache successes at Cloudflare's edge so we go easy on the free community servers.
function cachedFetch(url, ttl) {
  return fetch(url, {
    headers: { "User-Agent": "are-we-there-yet/1.0 (Cloudflare Worker)" },
    signal: AbortSignal.timeout(20000),
    cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": ttl, "300-599": -1 } },
  });
}

async function upstreamError(res) {
  console.error("Upstream error", res.status, (await res.text()).slice(0, 200));
  return res.status === 429
    ? fail(429, "Too many requests right now. Wait a moment and try again.")
    : fail(502, "The map service returned an error. Try again shortly.");
}

// Number(null) and Number("") are both 0, which would silently mean "off the coast of Africa".
function number(raw, min, max) {
  if (raw === null || raw.trim() === "") return null;
  const n = Number(raw);
  return n >= min && n <= max ? n : null;
}

const json = (data, maxAge) =>
  Response.json(data, { headers: { "Cache-Control": `public, max-age=${maxAge}` } });

const fail = (status, error) =>
  Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
