import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadRoads, reach } from "../public/reach.js";

const g = await loadRoads(new Response(readFileSync(new URL("../public/roads.bin", import.meta.url))));
const from = (lat, lon, minutes) => reach(g, { lat, lon, minutes });
const BRISBANE = [-27.4698, 153.0251];

test("an hour from Brisbane goes a believable distance", () => {
  const { furthestKm, rings } = from(...BRISBANE, 60);
  assert.ok(furthestKm > 55 && furthestKm < 110, `${furthestKm} km`);
  assert.ok(rings.length > 0 && rings.every((r) => r.length > 3));
});

test("more time always reaches further, well past an hour", () => {
  const km = [5, 30, 60, 120, 600].map((m) => from(...BRISBANE, m).furthestKm);
  assert.deepEqual(km, km.toSorted((a, b) => a - b));
  assert.ok(km.at(-1) > 600);
});

test("the quickest time never beats any single road (Dijkstra's guarantee)", () => {
  const { time } = from(...BRISBANE, 120);
  for (let e = 0; e < g.a.length; e++) {
    const [a, b] = [time[g.a[e]], time[g.b[e]]];
    if (a + g.forward[e] <= 7200) assert.ok(b <= a + g.forward[e] + 1e-6);
    if (b + g.back[e] <= 7200) assert.ok(a <= b + g.back[e] + 1e-6);
  }
});

test("you can't drive to Tasmania, and the ocean has no roads", () => {
  const { rings } = from(-37.8136, 144.9631, 1440);
  assert.ok(rings.flat().every(([lat]) => lat > -39.5));
  assert.equal(from(-30, 165, 60), null);
});
