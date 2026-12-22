import { afterEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const get = (path) => worker.fetch(new Request(`https://x.test${path}`));
const upstream = (body, status = 200) =>
  mock.method(globalThis, "fetch", async () => Response.json(body, { status }));

afterEach(() => mock.restoreAll());

test("bad input is rejected without calling upstream", async () => {
  const f = upstream({});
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
    const res = await get("/api/search?q=brisbane");
    assert.equal(res.status, to);
    assert.equal(res.headers.get("cache-control"), "no-store");
  }
});
