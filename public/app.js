const $ = (id) => document.getElementById(id);

const map = L.map("map", { zoomControl: false }).setView([-27.47, 153.02], 9); // Brisbane
L.control.zoom({ position: "topright" }).addTo(map);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  attribution:
    '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, routing by <a href="https://valhalla.github.io/valhalla/">Valhalla</a>',
}).addTo(map);

let marker; // where we start
let area; // the shaded polygon
let pending; // AbortController for the request in flight

function setStatus(text, isError = false) {
  $("status").textContent = text;
  $("status").classList.toggle("error", isError);
}

async function api(path, params, signal) {
  const res = await fetch(`${path}?${new URLSearchParams(params)}`, { signal });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

function setStart(latlng) {
  if (marker) {
    marker.setLatLng(latlng);
  } else {
    marker = L.marker(latlng, { draggable: true, title: "Start point" }).addTo(map);
    marker.on("dragend", draw);
  }
  $("results").hidden = true;
  draw();
}

async function draw() {
  if (!marker) return;
  // Cancel the older request, so a slow old answer can't overwrite a newer one.
  pending?.abort();
  const { signal } = (pending = new AbortController());

  area?.remove();
  setStatus("Working it out…");
  const { lat, lng } = marker.getLatLng().wrap();
  const minutes = $("minutes").value;

  try {
    const geojson = await api("/api/reach", { lat, lon: lng, minutes }, signal);
    const km = furthestKm(geojson, lat, lng);
    // Off-road points (the ocean, say) come back as a tiny square rather than an error.
    if (km < 0.5) throw new Error("No drivable road near that point. Try somewhere else.");

    area = L.geoJSON(geojson, {
      style: { color: "#0b63c5", weight: 2, fillOpacity: 0.22 },
      filter: (f) => f.geometry.type.endsWith("Polygon"),
      interactive: false, // let clicks inside the area reach the map
    }).addTo(map);
    fit(area.getBounds());
    setStatus(`In ${format(minutes)} you could get up to ${Math.round(km)} km away, in a straight line.`);
  } catch (err) {
    if (err.name !== "AbortError") setStatus(err.message, true);
  }
}

// Zoom to the area without hiding it behind the panel.
function fit(bounds) {
  const panel = $("panel").getBoundingClientRect();
  const phone = panel.width >= innerWidth;
  map.fitBounds(bounds, {
    paddingTopLeft: [phone ? 20 : panel.right + 20, 20],
    paddingBottomRight: [20, phone ? panel.height + 20 : 20],
  });
}

function furthestKm(geojson, lat, lng) {
  let max = 0;
  const walk = (c) => {
    if (typeof c[0] === "number") max = Math.max(max, map.distance([lat, lng], [c[1], c[0]]));
    else c.forEach(walk);
  };
  geojson.features.forEach((f) => walk(f.geometry.coordinates));
  return max / 1000;
}

function format(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return [h && `${h} hr`, m && `${m} min`].filter(Boolean).join(" ");
}

map.on("click", (e) => setStart(e.latlng));

// "input" fires on every pixel of a drag, "change" once on release: only the latter hits the API.
$("minutes").addEventListener("input", (e) => ($("minutes-label").textContent = format(e.target.value)));
$("minutes").addEventListener("change", draw);
$("minutes-label").textContent = format($("minutes").value); // browsers can restore the slider on reload

$("search").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("results").hidden = true;
  setStatus("Searching…");
  try {
    const places = await api("/api/search", { q: $("q").value });
    if (!places.length) return setStatus("Couldn't find that. Try adding a suburb or state.", true);
    if (places.length === 1) return setStart([places[0].lat, places[0].lon]);

    $("results").replaceChildren(
      ...places.map((p) => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = p.name; // textContent, not innerHTML: this text comes from outside
        button.onclick = () => {
          $("q").value = p.name;
          setStart([p.lat, p.lon]);
        };
        const li = document.createElement("li");
        li.append(button);
        return li;
      }),
    );
    $("results").hidden = false;
    setStatus("Pick the right one.");
  } catch (err) {
    setStatus(err.message, true);
  }
});

$("locate").addEventListener("click", () => {
  if (!navigator.geolocation) return setStatus("Your browser can't share a location.", true);
  setStatus("Finding you…");
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => setStart([coords.latitude, coords.longitude]),
    () => setStatus("Couldn't get your location. Search or click the map instead.", true),
    { timeout: 10000 },
  );
});
