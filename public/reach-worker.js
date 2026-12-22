// Runs the calculation on a background thread, so the map never freezes.
import { loadRoads, reach } from "./reach.js";

const roads = fetch("/roads.bin").then((res) => {
  if (!res.ok) throw new Error(`roads.bin: ${res.status}`);
  return loadRoads(res);
});

onmessage = async ({ data }) => {
  try {
    const result = reach(await roads, data);
    postMessage({ id: data.id, rings: result?.rings, furthestKm: result?.furthestKm });
  } catch (err) {
    console.error(err);
    postMessage({ id: data.id, error: "Couldn't load the road data. Check your connection and reload the page." });
  }
};
