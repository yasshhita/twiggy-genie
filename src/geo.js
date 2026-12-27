// Delivery areas, distances and travel time. Coordinates are approximate.
export const AREAS = {
  Bengaluru: { 'City centre': [12.9716, 77.5946], Indiranagar: [12.9784, 77.6408], Koramangala: [12.9352, 77.6245], Hebbal: [13.0358, 77.597] },
  Mumbai: { 'City centre': [19.076, 72.8777], 'Bandra West': [19.0596, 72.8295], Andheri: [19.1197, 72.8464], Chembur: [19.0522, 72.9005] },
  Delhi: { 'City centre': [28.6139, 77.209], 'Connaught Place': [28.6315, 77.2167], 'Karol Bagh': [28.6519, 77.1909], 'Lajpat Nagar': [28.5677, 77.2433] },
  Hyderabad: { 'City centre': [17.385, 78.4867], 'Banjara Hills': [17.4138, 78.4398], Secunderabad: [17.4399, 78.4983], Charminar: [17.3616, 78.4747] },
  Pune: { 'City centre': [18.5204, 73.8567], 'Koregaon Park': [18.5362, 73.8939], Kothrud: [18.5074, 73.8077], Hadapsar: [18.5089, 73.926] },
  Chennai: { 'City centre': [13.0827, 80.2707], 'T Nagar': [13.0418, 80.2341], 'Anna Nagar': [13.085, 80.2101], Mylapore: [13.0368, 80.2676] },
};

const ALIASES = { bangalore: 'Bengaluru', bombay: 'Mumbai', 'new delhi': 'Delhi', madras: 'Chennai' };

export function normaliseCity(city) {
  const key = String(city ?? '').trim().toLowerCase();
  return ALIASES[key] ?? Object.keys(AREAS).find((c) => c.toLowerCase() === key) ?? null;
}

const ROAD_FACTOR = 1.3; // roads are longer than a straight line
const SPEED_KMPH = 25; // a scooter in city traffic

export function distanceKm(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

export const travelMinutes = (from, to) => Math.ceil((distanceKm(from, to) * ROAD_FACTOR * 60) / SPEED_KMPH);
export const etaMinutes = (prepMinutes, from, to) => prepMinutes + travelMinutes(from, to);
