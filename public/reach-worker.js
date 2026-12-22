// Runs the calculation on a background thread, so the map never freezes.
import { loadRoads, planBreaks, reach } from "./reach.js";

const roads = fetch("/roads.bin").then((res) => {
  if (!res.ok) throw new Error(`roads.bin: ${res.status}`);
  return loadRoads(res);
});

onmessage = async ({ data }) => {
  try {
    const plan = planBreaks(data.minutes, data.breaks);
    const result = reach(await roads, { ...data, minutes: plan.driving });
    postMessage({ id: data.id, rings: result?.rings, furthestKm: result?.furthestKm, ...plan });
  } catch (err) {
    console.error(err);
    postMessage({ id: data.id, error: "Couldn't load the road data. Check your connection and reload the page." });
  }
};
