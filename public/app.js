const $ = (id) => document.getElementById(id);

const map = L.map("map", { zoomControl: false }).setView([-27.47, 153.02], 9); // Brisbane
L.control.zoom({ position: "topright" }).addTo(map);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  attribution:
    '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, <a href="https://overturemaps.org/">Overture Maps</a>',
}).addTo(map);

let marker; // where we start
let area; // the shaded polygon
let latest = 0; // id of the newest calculation asked for
let roadsReady = false;

const calculator = new Worker("/reach-worker.js", { type: "module" });

// Fine steps for short drives, coarse for long ones. Add more here if you like: nothing else caps it.
const TIMES = [5, 10, 15, 20, 25, 30, 40, 50, 60, 75, 90, 120, 150, 180, 240, 300, 360, 480, 600, 720, 960, 1200, 1440];
const slider = $("time");
slider.max = TIMES.length - 1;
slider.value = TIMES.indexOf(30);
const minutes = () => TIMES[slider.value];
const showTime = () => {
  $("minutes-label").textContent = format(minutes());
  slider.setAttribute("aria-valuetext", format(minutes()));
};

// null when breaks are switched off
function breaks() {
  const on = $("breaks-on").checked;
  $("break-length").disabled = $("break-every").disabled = !on;
  return on ? { length: Number($("break-length").value), every: Number($("break-every").value) } : null;
}

// Remember the break settings for next time. Storage can be blocked, so it's never relied on.
const BREAK_FIELDS = ["breaks-on", "break-length", "break-every"];
function saveBreaks() {
  try { localStorage.setItem("breaks", JSON.stringify({ on: $("breaks-on").checked, ...breaks() })); } catch {}
}
function restoreBreaks() {
  try {
    const saved = JSON.parse(localStorage.getItem("breaks"));
    if (!saved) return;
    $("breaks-on").checked = saved.on;
    if (saved.length) $("break-length").value = saved.length;
    if (saved.every) $("break-every").value = saved.every;
  } catch {}
}

function setStatus(text, isError = false) {
  $("status").textContent = text;
  $("status").classList.toggle("error", isError);
}

async function api(path, params) {
  const res = await fetch(`${path}?${new URLSearchParams(params)}`);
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

function draw() {
  if (!marker) return;
  const { lat, lng } = marker.getLatLng().wrap();
  area?.remove();
  setStatus(roadsReady ? "Working it out…" : "Loading Australia's roads (6.5 MB, first time only)…");
  calculator.postMessage({ id: ++latest, lat, lon: lng, minutes: minutes(), breaks: breaks() });
}

calculator.onmessage = ({ data }) => {
  if (!data.error) roadsReady = true;
  if (data.id !== latest) return; // an old answer: the start or time has changed since
  if (data.error) return setStatus(data.error, true);
  if (!data.rings?.length) return setStatus("No road near that point. Try somewhere else in Australia.", true);

  // One polygon from many rings: where a ring sits inside another, it's drawn as a hole.
  area = L.polygon(data.rings, {
    color: "#0b63c5", weight: 2, fillOpacity: 0.22,
    interactive: false, // let clicks inside the area reach the map
  }).addTo(map);
  fit(area.getBounds());
  const stops = data.stops
    ? ` That's ${format(data.driving)} of driving and ${data.stops} ${data.stops === 1 ? "break" : "breaks"}.`
    : "";
  setStatus(`In ${format(minutes())} you could get up to ${Math.round(data.furthestKm)} km away, in a straight line.${stops}`);
};
calculator.onerror = () => setStatus("Your browser can't run the calculator. Try updating it.", true);

// Zoom to the area without hiding it behind the panel.
function fit(bounds) {
  const panel = $("panel").getBoundingClientRect();
  const phone = panel.width >= innerWidth;
  map.fitBounds(bounds, {
    animate: false, // Leaflet drops a zoom that arrives while another is still animating
    paddingTopLeft: [phone ? 20 : panel.right + 20, 20],
    paddingBottomRight: [20, phone ? panel.height + 20 : 20],
  });
}

function format(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return [h && `${h} hr`, m && `${m} min`].filter(Boolean).join(" ");
}

map.on("click", (e) => setStart(e.latlng));

// "input" fires on every pixel of a drag, "change" once on release: only the latter recalculates.
slider.addEventListener("input", showTime);
slider.addEventListener("change", draw);
showTime();

restoreBreaks();
breaks(); // greys out the menus if breaks were left off
for (const id of BREAK_FIELDS) {
  $(id).addEventListener("change", () => {
    saveBreaks();
    draw();
  });
}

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
