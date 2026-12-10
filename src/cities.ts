// Fifteen cities, north to south. Coordinates are city centres, rounded to 0.01 degree.
export interface City {
  id: string;
  name: string;
  region: string;
  latitude: number;
  longitude: number;
}

export const CITIES: City[] = [
  { id: 'arica', name: 'Arica', region: 'Arica y Parinacota', latitude: -18.48, longitude: -70.33 },
  { id: 'iquique', name: 'Iquique', region: 'Tarapacá', latitude: -20.21, longitude: -70.15 },
  { id: 'antofagasta', name: 'Antofagasta', region: 'Antofagasta', latitude: -23.65, longitude: -70.4 },
  { id: 'copiapo', name: 'Copiapó', region: 'Atacama', latitude: -27.37, longitude: -70.33 },
  { id: 'la-serena', name: 'La Serena', region: 'Coquimbo', latitude: -29.9, longitude: -71.25 },
  { id: 'valparaiso', name: 'Valparaíso', region: 'Valparaíso', latitude: -33.05, longitude: -71.62 },
  { id: 'santiago', name: 'Santiago', region: 'Metropolitana', latitude: -33.45, longitude: -70.67 },
  { id: 'rancagua', name: 'Rancagua', region: "O'Higgins", latitude: -34.17, longitude: -70.74 },
  { id: 'talca', name: 'Talca', region: 'Maule', latitude: -35.43, longitude: -71.66 },
  { id: 'concepcion', name: 'Concepción', region: 'Biobío', latitude: -36.83, longitude: -73.05 },
  { id: 'temuco', name: 'Temuco', region: 'La Araucanía', latitude: -38.74, longitude: -72.59 },
  { id: 'valdivia', name: 'Valdivia', region: 'Los Ríos', latitude: -39.81, longitude: -73.25 },
  { id: 'puerto-montt', name: 'Puerto Montt', region: 'Los Lagos', latitude: -41.47, longitude: -72.94 },
  { id: 'coyhaique', name: 'Coyhaique', region: 'Aysén', latitude: -45.57, longitude: -72.07 },
  { id: 'punta-arenas', name: 'Punta Arenas', region: 'Magallanes', latitude: -53.16, longitude: -70.91 },
];

export const CITY = new Map(CITIES.map((city) => [city.id, city]));

/** Great-circle distance in kilometres (haversine, Earth radius 6371 km). */
export function km(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const rad = Math.PI / 180;
  const dLat = (bLat - aLat) * rad;
  const dLon = (bLon - aLon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}
