// The three public feeds behind the graph. Each answer is kept for a while (TTL), every real
// request is written to a log, and a feed that fails gives a typed error the graph can report
// for just the fields that needed it.
import { GraphQLError } from 'graphql';
import { CITY } from './cities.ts';

export type Fetch = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface Quake {
  id: string;
  magnitude: number;
  place: string;
  depthKm: number | null;
  time: number; // milliseconds since 1970, UTC
  latitude: number;
  longitude: number;
  url: string;
  tsunami: boolean;
}

export interface Weather {
  temperatureC: number;
  windKmh: number;
  code: number;
  isDay: boolean;
  observedAt: number;
}

export interface Holiday {
  date: string; // YYYY-MM-DD
  name: string;
  localName: string;
}

export interface Call {
  source: SourceId;
  url: string;
  ms: number;
  status: number;
  note: string;
}

export type SourceId = 'usgs' | 'open-meteo' | 'nager';

export const SOURCE_INFO: Record<SourceId, { name: string; home: string; license: string; keepSeconds: number }> = {
  usgs: { name: 'USGS Earthquake Catalog', home: 'https://earthquake.usgs.gov/fdsnws/event/1/', license: 'Public domain (U.S. Geological Survey)', keepSeconds: 60 },
  'open-meteo': { name: 'Open-Meteo', home: 'https://open-meteo.com/', license: 'CC BY 4.0, free for non-commercial use', keepSeconds: 600 },
  nager: { name: 'Nager.Date', home: 'https://date.nager.at/', license: 'MIT', keepSeconds: 86400 },
};

// The box holds mainland Chile and a strip of its neighbours, because a quake across the border is felt too.
const BOX = 'minlatitude=-56&maxlatitude=-17&minlongitude=-76&maxlongitude=-66';
export const QUAKE_DAYS = 30;
export const MIN_MAGNITUDE = 2.5;

interface Kept<T> {
  at: number;
  value: T;
}

export class Sources {
  /** Feeds switched off on purpose, to show what a partial answer looks like. */
  broken = new Set<SourceId>();
  private state = new Map<SourceId, { ok: boolean; at: number; error: string | null }>();
  private quakeCache: Kept<Quake[]> | null = null;
  private quakeFlight: Promise<Quake[]> | null = null;
  private weatherCache = new Map<string, Kept<Weather>>();
  private holidayCache = new Map<number, Kept<Holiday[]>>();
  private holidayFlight = new Map<number, Promise<Holiday[]>>();

  private readonly fetch: Fetch;
  readonly now: () => number;

  constructor(fetch: Fetch, now: () => number = Date.now) {
    this.fetch = fetch;
    this.now = now;
  }

  status(id: SourceId) {
    return this.state.get(id) ?? null;
  }

  private fresh<T>(kept: Kept<T> | null | undefined, source: SourceId): kept is Kept<T> {
    return !!kept && this.now() - kept.at < SOURCE_INFO[source].keepSeconds * 1000;
  }

  /** One real request. It is written to `log`, the list of the operation that caused it. */
  private async get(source: SourceId, url: string, note: string, log: Call[]): Promise<unknown> {
    const started = performance.now();
    const fail = (status: number, why: string): never => {
      log.push({ source, url, ms: performance.now() - started, status, note: why });
      this.state.set(source, { ok: false, at: this.now(), error: why });
      throw new GraphQLError(`${SOURCE_INFO[source].name} did not answer: ${why}`, { extensions: { code: 'UPSTREAM_FAILED', source } });
    };
    if (this.broken.has(source)) fail(0, 'switched off on this page');
    let answer;
    try {
      answer = await this.fetch(url);
    } catch (error) {
      return fail(0, error instanceof Error ? error.message : String(error));
    }
    if (!answer.ok) fail(answer.status, `HTTP ${answer.status}`);
    const body = await answer.json();
    log.push({ source, url, ms: performance.now() - started, status: answer.status, note });
    this.state.set(source, { ok: true, at: this.now(), error: null });
    return body;
  }

  /** Quakes of the last 30 days, magnitude 2.5 and up, newest first. One request serves every query for a minute. */
  quakes(log: Call[] = []): Promise<Quake[]> {
    if (this.fresh(this.quakeCache, 'usgs') && !this.broken.has('usgs')) return Promise.resolve(this.quakeCache.value);
    this.quakeFlight ??= (async () => {
      try {
        const start = new Date(this.now() - QUAKE_DAYS * 86400000).toISOString().slice(0, 19);
        const url = `https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&${BOX}&minmagnitude=${MIN_MAGNITUDE}&orderby=time&starttime=${start}`;
        const body = (await this.get('usgs', url, `${QUAKE_DAYS} days of quakes`, log)) as { features: any[] };
        const value = body.features
          .filter((f) => typeof f.properties.mag === 'number')
          .map((f): Quake => ({
            id: String(f.id), magnitude: f.properties.mag, place: f.properties.place ?? 'place not given',
            depthKm: typeof f.geometry.coordinates[2] === 'number' ? f.geometry.coordinates[2] : null,
            time: f.properties.time, latitude: f.geometry.coordinates[1], longitude: f.geometry.coordinates[0],
            url: f.properties.url, tsunami: f.properties.tsunami === 1,
          }))
          .sort((a, b) => b.time - a.time || (a.id < b.id ? -1 : 1));
        this.quakeCache = { at: this.now(), value };
        return value;
      } finally {
        this.quakeFlight = null;
      }
    })();
    return this.quakeFlight;
  }

  /** Current weather for many cities with one request (Open-Meteo takes lists of coordinates). */
  async weather(ids: string[], log: Call[] = []): Promise<Map<string, Weather>> {
    const out = new Map<string, Weather>();
    const missing: string[] = [];
    for (const id of ids) {
      const kept = this.weatherCache.get(id);
      if (this.fresh(kept, 'open-meteo') && !this.broken.has('open-meteo')) out.set(id, kept.value);
      else missing.push(id);
    }
    if (missing.length) {
      const cities = missing.map((id) => CITY.get(id)!);
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${cities.map((c) => c.latitude).join(',')}&longitude=${cities.map((c) => c.longitude).join(',')}` +
        '&current=temperature_2m,wind_speed_10m,weather_code,is_day&timezone=UTC';
      const body = await this.get('open-meteo', url, `${missing.length} ${missing.length === 1 ? 'city' : 'cities'} in one request`, log);
      const list = Array.isArray(body) ? body : [body]; // one place comes back as an object, several as a list
      list.forEach((item: any, i: number) => {
        const value: Weather = {
          temperatureC: item.current.temperature_2m, windKmh: item.current.wind_speed_10m, code: item.current.weather_code,
          isDay: item.current.is_day === 1, observedAt: Date.parse(`${item.current.time}:00Z`),
        };
        this.weatherCache.set(missing[i], { at: this.now(), value });
        out.set(missing[i], value);
      });
    }
    return out;
  }

  /** Public holidays of one year, in date order. */
  holidays(year: number, log: Call[] = []): Promise<Holiday[]> {
    const kept = this.holidayCache.get(year);
    if (this.fresh(kept, 'nager') && !this.broken.has('nager')) return Promise.resolve(kept.value);
    let flight = this.holidayFlight.get(year);
    if (!flight) {
      flight = (async () => {
        try {
          const body = (await this.get('nager', `https://date.nager.at/api/v3/PublicHolidays/${year}/CL`, `holidays of ${year}`, log)) as any[];
          const value = body.filter((h) => h.global !== false).map((h): Holiday => ({ date: h.date, name: h.name, localName: h.localName }))
            .sort((a, b) => (a.date < b.date ? -1 : 1));
          this.holidayCache.set(year, { at: this.now(), value });
          return value;
        } finally {
          this.holidayFlight.delete(year);
        }
      })();
      this.holidayFlight.set(year, flight);
    }
    return flight;
  }
}

// WMO weather interpretation codes, as Open-Meteo documents them.
export function weatherWords(code: number): string {
  if (code === 0) return 'Clear sky';
  if (code <= 2) return 'Partly cloudy';
  if (code === 3) return 'Overcast';
  if (code === 45 || code === 48) return 'Fog';
  if (code >= 51 && code <= 57) return 'Drizzle';
  if (code >= 61 && code <= 67) return 'Rain';
  if (code >= 71 && code <= 77) return 'Snow';
  if (code >= 80 && code <= 82) return 'Rain showers';
  if (code === 85 || code === 86) return 'Snow showers';
  if (code >= 95) return 'Thunderstorm';
  return `Weather code ${code}`;
}

const SANTIAGO_DATE = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit' });

/** The calendar date in Chile (YYYY-MM-DD) of a moment given in UTC milliseconds. */
export function chileDate(ms: number): string {
  return SANTIAGO_DATE.format(new Date(ms));
}
