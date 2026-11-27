// Leaflet wrapper with an offline-friendly fallback (dark grid when tiles fail).
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

export function createMap(container, { zoom = 16, center = [40.88123, -119.12145] } = {}) {
  const map = L.map(container, { zoomControl: true, attributionControl: true, preferCanvas: true }).setView(center, zoom);
  const tiles = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap contributors',
    className: 'map-tiles',
  }).addTo(map);
  let tileErrors = 0;
  tiles.on('tileerror', () => {
    if (++tileErrors === 4) container.classList.add('map-offline');
  });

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
