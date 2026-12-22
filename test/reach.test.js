import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadRoads, planBreaks, reach } from "../public/reach.js";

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

test("breaks come out of driving time", () => {
  const plan = (trip, length = 15, every = 120) => Object.values(planBreaks(trip, { length, every }));
  assert.deepEqual(plan(60), [60, 0]); // too short to need one
  assert.deepEqual(plan(120), [120, 0]); // arrive just as one falls due
  assert.deepEqual(plan(130), [120, 0]); // time runs out during the break: no extra distance
  assert.deepEqual(plan(150), [135, 1]);
  assert.deepEqual(plan(270), [240, 1]); // the second break would be at the very end
  assert.deepEqual(plan(480), [435, 3]);
  assert.deepEqual(plan(480, 30, 60), [330, 5]);
  assert.deepEqual(Object.values(planBreaks(480, null)), [480, 0]);
});
