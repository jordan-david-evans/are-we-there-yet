import { afterEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const get = (path) => worker.fetch(new Request(`https://x.test${path}`));
const upstream = (body, status = 200) =>
  mock.method(globalThis, "fetch", async () => Response.json(body, { status }));

afterEach(() => mock.restoreAll());

test("reach sends a rounded driving query and returns the GeoJSON", async () => {
  const geojson = { type: "FeatureCollection", features: [] };
  const f = upstream(geojson);
  const res = await get("/api/reach?lat=-27.469812&lon=153.025124&minutes=45");
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), geojson);
  const sent = JSON.parse(new URL(f.mock.calls[0].arguments[0]).searchParams.get("json"));
  assert.deepEqual(sent.locations, [{ lat: -27.4698, lon: 153.0251 }]);
  assert.deepEqual(sent.contours, [{ time: 45 }]);
  assert.equal(sent.costing, "auto");
});

test("bad input is rejected without calling upstream", async () => {
  const f = upstream({});
  for (const q of ["", "?lat=&lon=1&minutes=5", "?lat=91&lon=1&minutes=5", "?lat=x&lon=1&minutes=5", "?lat=1&lon=1&minutes=61"]) {
    assert.equal((await get(`/api/reach${q}`)).status, 400, q);
  }
  assert.equal((await get("/api/search?q=ab")).status, 400);
  assert.equal(f.mock.callCount(), 0);
});

test("search returns only name, lat and lon", async () => {
  upstream([{ display_name: "Brisbane", lat: "-27.4", lon: "153.0", extra: 1 }]);
  assert.deepEqual(await (await get("/api/search?q=brisbane")).json(), [{ name: "Brisbane", lat: -27.4, lon: 153 }]);
});

test("upstream failures become friendly, uncached errors", async () => {
  mock.method(console, "error", () => {});
  for (const [from, to] of [[400, 502], [429, 429], [500, 502]]) {
    mock.method(globalThis, "fetch", async () => Response.json({}, { status: from }));
    const res = await get("/api/reach?lat=1&lon=1&minutes=5");
    assert.equal(res.status, to);
    assert.equal(res.headers.get("cache-control"), "no-store");
  }
});
