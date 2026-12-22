// Works out how far you can drive, entirely on this device.
//
//   1. loadRoads()  unpack roads.bin into a graph: junctions (nodes) joined by stretches of road (edges)
//   2. drive()      Dijkstra's algorithm: the quickest time from the start to every junction
//   3. outlines()   turn "every road reached in time" into shapes to draw, one per likelihood
//
// No browser-only APIs here except in loadRoads, so it can be tested in Node.

const UNITS_PER_DEGREE = 1e4; // roads.bin stores coordinates as whole 1/10,000ths of a degree (about 11 m)
const KM_PER_DEGREE = 111.32;
const MAX_SNAP_KM = 5;

const kmPerLon = (lat) => KM_PER_DEGREE * Math.cos((lat * Math.PI) / 180);

export async function loadRoads(response) {
  const stream = response.body.pipeThrough(new DecompressionStream("gzip"));
  return unpack(new Uint8Array(await new Response(stream).arrayBuffer()));
}

// Numbers are "varints": 7 bits per byte, top bit set while more bytes follow, so small numbers
// take one byte. Most values are stored as the difference from the previous one to keep them small.
export function unpack(bytes) {
  const header = new DataView(bytes.buffer, bytes.byteOffset);
  const nodeCount = header.getUint32(0, true);
  const edgeCount = header.getUint32(4, true);
  let pos = 8;
  const next = () => {
    let value = 0, shift = 0, byte;
    do {
      byte = bytes[pos++];
      value |= (byte & 127) << shift;
      shift += 7;
    } while (byte & 128);
    return value >>> 0;
  };
  const signed = (n) => (n & 1 ? -((n + 1) / 2) : n / 2);
  const coords = () => {
    const out = new Float64Array(nodeCount);
    for (let i = 0, sum = 0; i < nodeCount; i++) out[i] = (sum += signed(next())) / UNITS_PER_DEGREE;
    return out;
  };

  const lon = coords();
  const lat = coords();
  const a = new Int32Array(edgeCount);
  const b = new Int32Array(edgeCount);
  const forward = new Float32Array(edgeCount); // seconds from a to b (Infinity if not allowed)
  const back = new Float32Array(edgeCount);
  for (let i = 0, sum = 0; i < edgeCount; i++) a[i] = sum += next();
  for (let i = 0; i < edgeCount; i++) b[i] = a[i] + next();
  for (let i = 0; i < edgeCount; i++) {
    const n = next();
    const seconds = Math.floor(n / 3);
    const oneWay = n % 3; // 0 both ways, 1 only a to b, 2 only b to a
    forward[i] = oneWay === 2 ? Infinity : seconds;
    back[i] = oneWay === 1 ? Infinity : seconds;
  }

  // For each node, list the edges touching it: edges of node n are touching[first[n] .. first[n + 1]].
  const first = new Int32Array(nodeCount + 1);
  for (let i = 0; i < edgeCount; i++) { first[a[i] + 1]++; first[b[i] + 1]++; }
  for (let n = 0; n < nodeCount; n++) first[n + 1] += first[n];
  const fill = first.slice(0, nodeCount);
  const touching = new Int32Array(edgeCount * 2);
  for (let i = 0; i < edgeCount; i++) { touching[fill[a[i]]++] = i; touching[fill[b[i]]++] = i; }

  return { lon, lat, a, b, forward, back, first, touching };
}

// The closest point on any road, not just the closest junction: outback junctions can be 50 km apart.
function snap(g, lon, lat) {
  const kx = kmPerLon(lat);
  let best = { km: Infinity };
  for (let i = 0; i < g.a.length; i++) {
    const ax = (g.lon[g.a[i]] - lon) * kx, ay = (g.lat[g.a[i]] - lat) * KM_PER_DEGREE;
    const dx = (g.lon[g.b[i]] - lon) * kx - ax, dy = (g.lat[g.b[i]] - lat) * KM_PER_DEGREE - ay;
    const lengthSq = dx * dx + dy * dy;
    const along = lengthSq ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / lengthSq)) : 0;
    const km = Math.hypot(ax + along * dx, ay + along * dy);
    if (km < best.km) best = { km, edge: i, along };
  }
  return best;
}

// Dijkstra: repeatedly take the closest unfinished junction and see if going through it improves
// its neighbours. The heap makes "take the closest" fast.
function drive(g, start, limit) {
  // Float64, not Float32: rounding would make a time look later than itself in the check below.
  const time = new Float64Array(g.lon.length).fill(Infinity);
  const heap = new Heap();
  const improve = (node, t) => {
    if (t < time[node] && t <= limit) { time[node] = t; heap.push(t, node); }
  };

  improve(g.b[start.edge], g.forward[start.edge] * (1 - start.along));
  improve(g.a[start.edge], g.back[start.edge] * start.along);
  while (heap.size) {
    const t = heap.topKey();
    const node = heap.pop();
    if (t > time[node]) continue; // a quicker way here was already handled
    for (let k = g.first[node]; k < g.first[node + 1]; k++) {
      const e = g.touching[k];
      if (g.a[e] === node) improve(g.b[e], t + g.forward[e]);
      else improve(g.a[e], t + g.back[e]);
    }
  }
  return time;
}

class Heap {
  keys = [];
  values = [];
  get size() { return this.keys.length; }
  topKey() { return this.keys[0]; }
  push(key, value) {
    const { keys, values } = this;
    let i = keys.length;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (keys[parent] <= key) break;
      keys[i] = keys[parent]; values[i] = values[parent];
      i = parent;
    }
    keys[i] = key; values[i] = value;
  }
  pop() {
    const { keys, values } = this;
    const top = values[0];
    const key = keys.pop(), value = values.pop();
    const n = keys.length;
    if (n) {
      let i = 0;
      for (let child; (child = 2 * i + 1) < n; i = child) {
        if (child + 1 < n && keys[child + 1] < keys[child]) child++;
        if (keys[child] >= key) break;
        keys[i] = keys[child]; values[i] = values[child];
      }
      keys[i] = key; values[i] = value;
    }
    return top;
  }
}

// Every piece of road covered, as [lon1, lat1, secondsLeft1, lon2, lat2, secondsLeft2].
function coveredRoads(g, start, time, limit) {
  const out = [];
  const at = (e, f) => [
    g.lon[g.a[e]] + f * (g.lon[g.b[e]] - g.lon[g.a[e]]),
    g.lat[g.a[e]] + f * (g.lat[g.b[e]] - g.lat[g.a[e]]),
  ];
  const cover = (e, from, to, leaveAt, cost) => {
    if (!(leaveAt <= limit) || cost === Infinity) return;
    const part = cost > 0 ? Math.min(1, (limit - leaveAt) / cost) : 1; // may run out of time part-way
    const end = from + (to - from) * part;
    out.push(...at(e, from), limit - leaveAt, ...at(e, end), limit - leaveAt - cost * part);
  };
  for (let e = 0; e < g.a.length; e++) {
    cover(e, 0, 1, time[g.a[e]], g.forward[e]);
    cover(e, 1, 0, time[g.b[e]], g.back[e]);
  }
  const { edge, along } = start;
  cover(edge, along, 1, 0, g.forward[edge] * (1 - along));
  cover(edge, along, 0, 0, g.back[edge] * along);
  return out;
}

const GRID = 240; // cells along the longer side
const MIN_CELL_KM = 0.15;
const MIN_ISLAND = 6; // drop separate specks smaller than this many cells
const MIN_HOLE = 80; // and fill in roadless gaps smaller than this, or the map gets too busy
const SPREAD_KMH = 30; // how fast the shape "spreads" sideways off a road into the next cell

// Paint the covered roads onto a grid of "seconds left", then trace the line where that hits zero.
// Each of `offsets` asks for the same shape with that many fewer seconds to spend.
function outlines(roads, offsets) {
  let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
  for (let i = 0; i < roads.length; i += 3) {
    west = Math.min(west, roads[i]); east = Math.max(east, roads[i]);
    south = Math.min(south, roads[i + 1]); north = Math.max(north, roads[i + 1]);
  }
  const kx = kmPerLon((south + north) / 2);
  const cell = Math.max(MIN_CELL_KM, Math.max((east - west) * kx, (north - south) * KM_PER_DEGREE) / GRID);
  const dLon = cell / kx, dLat = cell / KM_PER_DEGREE;
  const x0 = west - 3 * dLon, y0 = south - 3 * dLat; // empty margin, so every outline closes
  const w = Math.ceil((east - west) / dLon) + 7, h = Math.ceil((north - south) / dLat) + 7;

  const spread = (cell / SPREAD_KMH) * 3600;
  const road = new Float32Array(w * h).fill(-spread);
  for (let i = 0; i < roads.length; i += 6) {
    const x1 = (roads[i] - x0) / dLon, y1 = (roads[i + 1] - y0) / dLat;
    const x2 = (roads[i + 3] - x0) / dLon, y2 = (roads[i + 4] - y0) / dLat;
    const steps = Math.ceil(Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1)) * 1.5) || 1;
    for (let s = 0; s <= steps; s++) {
      const f = s / steps;
      const c = Math.round(y1 + f * (y2 - y1)) * w + Math.round(x1 + f * (x2 - x1));
      const left = roads[i + 2] + f * (roads[i + 5] - roads[i + 2]);
      if (left > road[c]) road[c] = left;
    }
  }

  const near = road.slice();
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const c = y * w + x;
      for (const n of [c - 1, c + 1, c - w, c + w]) near[c] = Math.max(near[c], road[n] - spread);
    }
  }

  return offsets.map((offset) => {
    // Clamp it so the traced line sits evenly between cells instead of hugging one of them.
    const field = near.map((left) => Math.max(-spread, Math.min(spread, left - offset)));
    // Outer edges and holes are traced in opposite directions, so their areas have opposite signs.
    const rings = trace(field, w, h).map((ring) => ({ ring, area: ringArea(ring) }));
    const biggest = rings.reduce((max, r) => (Math.abs(r.area) > Math.abs(max) ? r.area : max), 0);
    return rings
      .filter(({ area }) => Math.abs(area) > (area * biggest > 0 ? MIN_ISLAND : MIN_HOLE))
      .map(({ ring }) => ring.map(([x, y]) => [y0 + y * dLat, x0 + x * dLon])); // [lat, lon] for Leaflet
  });
}

// "Marching squares": look at each 2x2 block of cells and draw the bit of boundary that crosses it.
// Each crossing sits on a grid edge, which has a unique id, so the bits join up into closed rings.
function trace(field, w, h) {
  const points = new Map();
  const links = new Map();
  const crossing = (c, d) => {
    const id = c * 2 + (d === c + 1 ? 0 : 1);
    if (!points.has(id)) {
      const f = field[c] / (field[c] - field[d]);
      points.set(id, [(c % w) + (d === c + 1 ? f : 0), Math.floor(c / w) + (d === c + 1 ? 0 : f)]);
    }
    return id;
  };
  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      const c = y * w + x;
      // Corners in order around the block, and the grid edge between each corner and the next.
      const corners = [c, c + 1, c + w + 1, c + w];
      const edges = [[c, c + 1], [c + 1, c + w + 1], [c + w, c + w + 1], [c, c + w]];
      const inside = corners.map((k) => field[k] > 0);
      for (let k = 0; k < 4; k++) {
        if (inside[k] || !inside[(k + 1) % 4]) continue; // walking in here...
        let out = (k + 1) % 4;
        while (inside[(out + 1) % 4]) out = (out + 1) % 4; // ...and back out there
        links.set(crossing(...edges[out]), crossing(...edges[k]));
      }
    }
  }
  const rings = [];
  for (const [begin] of links) {
    if (!links.has(begin)) continue;
    const ring = [];
    for (let id = begin; links.has(id); ) {
      ring.push(points.get(id));
      const following = links.get(id);
      links.delete(id);
      id = following;
    }
    rings.push(ring);
  }
  return rings;
}

function ringArea(ring) {
  let sum = 0;
  ring.forEach(([x, y], i) => {
    const [nx, ny] = ring[(i + 1) % ring.length];
    sum += x * ny - nx * y;
  });
  return sum / 2;
}

// How much of a trip is spent driving, if you stop for `length` minutes after every `every` minutes
// at the wheel. Stops don't change which road is quickest, so this can be settled before the search.
export function planBreaks(tripMinutes, breaks) {
  if (!breaks) return { driving: tripMinutes, stops: 0 };
  const { length, every } = breaks;
  const cycle = every + length;
  const fullCycles = Math.floor(tripMinutes / cycle);
  // The leftover may run into the next break, which adds no distance: hence the min().
  const driving = fullCycles * every + Math.min(tripMinutes % cycle, every);
  // A stop only counts if you drive on afterwards.
  return { driving, stops: Math.max(0, Math.ceil(driving / every) - 1) };
}

// Real drives don't match an estimate exactly. We treat "real time / estimated time" as a bell curve
// (on a log scale, so half as fast is as odd as twice as fast) with these two settings:
const TYPICAL = 1.05; // a judgement call: allow 5% for queues, lights and parking
const VARIATION = 0.16; // 0.12 measured against Valhalla, combined with 0.10 assumed for day-to-day delays

// Chances to draw, with how many standard deviations of bad luck each one can absorb.
const CHANCES = [
  [95, 1.645], [90, 1.282], [80, 0.842], [70, 0.524], [60, 0.253], [50, 0],
  [40, -0.253], [30, -0.524], [20, -0.842], [10, -1.282], [5, -1.645],
];

// To be 90% sure of arriving within 60 minutes, only count places we estimate at about 47.
export const estimateFor = (minutes, z) => minutes / (TYPICAL * Math.exp(VARIATION * z));

// Returns one band per chance, likeliest first: { chance, furthestKm, rings }.
// `minutes` is time at the wheel, so take breaks out first with planBreaks().
export function reach(g, { lat, lon, minutes }) {
  const start = snap(g, lon, lat);
  if (start.km > MAX_SNAP_KM) return null;

  // One search, out to the least likely band. The others are the same roads with less time.
  const limits = CHANCES.map(([, z]) => estimateFor(minutes, z) * 60);
  const limit = limits.at(-1);
  const time = drive(g, start, limit);
  const roads = coveredRoads(g, start, time, limit);
  const offsets = limits.map((l) => limit - l);
  const rings = outlines(roads, offsets);

  const bands = CHANCES.map(([chance], i) => ({
    chance,
    furthestKm: furthest(roads, offsets[i], lat, lon),
    rings: rings[i],
  }));
  return { bands, time, limit };
}

function furthest(roads, offset, lat, lon) {
  let max = 0;
  for (let i = 0; i < roads.length; i += 6) {
    // Read by index: copying each piece out first made day-long trips three times slower.
    const left1 = roads[i + 2], left2 = roads[i + 5];
    if (left1 < offset) continue;
    const lon1 = roads[i], lat1 = roads[i + 1], lon2 = roads[i + 3], lat2 = roads[i + 4];
    const f = left2 >= offset ? 1 : (left1 - offset) / (left1 - left2); // time may run out part-way
    max = Math.max(max, distanceKm(lat, lon, lat1 + f * (lat2 - lat1), lon1 + f * (lon2 - lon1)));
  }
  return max;
}

function distanceKm(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const h =
    Math.sin(((lat2 - lat1) * r) / 2) ** 2 +
    Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
