// Leaflet wrapper: OpenStreetMap tiles in their real colours, a layer picker
// (OSM, Humanitarian, topographic, dark), and an offline fallback grid when
// tiles can't load (no internet at the field: tiles you viewed before may
// still come from the browser cache).
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

const OSM_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';
const LAYERS = {
  OpenStreetMap: { url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', maxZoom: 19, attribution: OSM_ATTR },
  'OSM Humanitarian': {
    url: 'https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png', subdomains: 'abc', maxZoom: 19,
    attribution: `${OSM_ATTR} · style <a href="https://www.hotosm.org/" target="_blank" rel="noopener">HOT</a>, hosted by OSM France`,
  },
  'Topographic (OpenTopoMap)': {
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', subdomains: 'abc', maxZoom: 17,
    attribution: `${OSM_ATTR}, SRTM · style &copy; <a href="https://opentopomap.org" target="_blank" rel="noopener">OpenTopoMap</a> (CC-BY-SA)`,
  },
  'OpenStreetMap (dark)': { url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', maxZoom: 19, attribution: OSM_ATTR, className: 'map-tiles-dark' },
};
const LAYER_KEY = 'prs.mapLayer';

export function createMap(container, { zoom = 16, center = [40.88123, -119.12145] } = {}) {
  const map = L.map(container, { zoomControl: true, attributionControl: true, preferCanvas: true }).setView(center, zoom);
  let tileErrors = 0;
  const layers = Object.fromEntries(Object.entries(LAYERS).map(([name, o]) => {
    // crossOrigin: tiles arrive as CORS responses, which the offline cache can store compactly.
    const t = L.tileLayer(o.url, { maxZoom: o.maxZoom, subdomains: o.subdomains || 'abc', attribution: o.attribution, className: o.className || 'map-tiles', crossOrigin: true });
    t.on('tileerror', () => { if (++tileErrors === 4) container.classList.add('map-offline'); });
    t.on('tileload', () => { tileErrors = 0; container.classList.remove('map-offline'); });
    return [name, t];
  }));
  let chosen = 'OpenStreetMap';
  try { if (LAYERS[localStorage.getItem(LAYER_KEY)]) chosen = localStorage.getItem(LAYER_KEY); } catch {}
  layers[chosen].addTo(map);
  L.control.layers(layers, null, { position: 'topright' }).addTo(map);
  map.on('baselayerchange', (e) => { try { localStorage.setItem(LAYER_KEY, e.name); } catch {} });

  const dotIcon = (cls) => L.divIcon({ className: `map-marker ${cls}`, iconSize: [14, 14], iconAnchor: [7, 7] });
  const home = L.marker(center, { icon: dotIcon('map-marker-home'), keyboard: false }).bindTooltip('Pad');
  const craft = L.marker(center, { icon: dotIcon('map-marker-craft'), keyboard: false }).bindTooltip('Rocket');
  const track = L.polyline([], { color: '#ff7a1a', weight: 2, opacity: 0.9 }).addTo(map);
  craft.addTo(map);
  let follow = true;
  let hasHome = false;
  map.on('dragstart', () => (follow = false));

  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(container);

  return {
    map,
    setCraft(lat, lon) {
      if (!lat && !lon) return;
      craft.setLatLng([lat, lon]);
      if (follow) map.panTo([lat, lon], { animate: false });
    },
    setHome(lat, lon) {
      if (!lat && !lon) return;
      home.setLatLng([lat, lon]);
      if (!hasHome) home.addTo(map);
      hasHome = true;
    },
    addTrack(lat, lon) {
      if (!lat && !lon) return;
      const pts = track.getLatLngs();
      const last = pts[pts.length - 1];
      if (last && Math.abs(last.lat - lat) < 2e-6 && Math.abs(last.lng - lon) < 2e-6) return;
      track.addLatLng([lat, lon]);
      if (pts.length > 5000) track.setLatLngs(pts.slice(-4000));
    },
    setTrack(points) {
      track.setLatLngs(points);
      if (points.length > 1) map.fitBounds(track.getBounds(), { padding: [30, 30], maxZoom: 17 });
    },
    clearTrack() {
      track.setLatLngs([]);
    },
    follow(on = true) {
      follow = on;
    },
    destroy() {
      ro.disconnect();
      map.remove();
    },
  };
}
