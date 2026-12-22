// One small JSON endpoint. Everything else is a static file from public/,
// including the drive-time calculation, which runs in the browser (public/reach.js).
//   GET /api/search?q=  -> [{ name, lat, lon }]

const NOMINATIM = "https://nominatim.openstreetmap.org/search";
const DAY = 86400;

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname !== "/api/search") return fail(404, "Not found");
    if (request.method !== "GET") return fail(405, "Use GET");

    try {
      return await search(url.searchParams);
    } catch (err) {
      console.error(err);
      return fail(502, "The search service isn't responding. Try again shortly.");
    }
  },
};

async function search(params) {
  const q = (params.get("q") ?? "").trim();
  if (q.length < 3 || q.length > 200) return fail(400, "Type at least 3 characters.");

  const query = new URLSearchParams({ q, format: "jsonv2", limit: "5", countrycodes: "au" }); // the road data only covers Australia
  const res = await cachedFetch(`${NOMINATIM}?${query}`, 7 * DAY);
  if (!res.ok) return upstreamError(res);

  const places = await res.json();
  return json(
    places.map((p) => ({ name: p.display_name, lat: Number(p.lat), lon: Number(p.lon) })),
    DAY,
  );
}

// Cache successes at Cloudflare's edge so we go easy on the free community server.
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
    : fail(502, "The search service returned an error. Try again shortly.");
}

const json = (data, maxAge) =>
  Response.json(data, { headers: { "Cache-Control": `public, max-age=${maxAge}` } });

const fail = (status, error) =>
  Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
