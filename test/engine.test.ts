// The engine against answers recorded from the three real feeds on 2026-12-10 (test/fixtures).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { CITIES, km } from '../src/cities.ts';
import { createEngine } from '../src/engine.ts';
import type { Answer } from '../src/engine.ts';
import { chileDate } from '../src/sources.ts';

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
const RECORDED = Date.parse('2026-12-10T12:05:00Z');
const plain = (value: unknown) => JSON.parse(JSON.stringify(value)); // graphql-js builds objects without a prototype

function world(startAt = RECORDED) {
  const quakes = fixture('quakes.json');
  const weather = fixture('weather.json');
  const state = { now: startAt, asked: [] as string[], quakes };
  const fetch = async (url: string) => {
    state.asked.push(url);
    let body: unknown;
    if (url.includes('usgs.gov')) body = state.quakes;
    else if (url.includes('open-meteo')) {
      const count = new URL(url).searchParams.get('latitude')!.split(',').length;
      body = count === 1 ? weather[0] : weather.slice(0, count);
    } else body = fixture(`holidays-${url.match(/(\d{4})\/CL/)![1]}.json`);
    return { ok: true, status: 200, json: async () => body };
  };
  const engine = createEngine({ fetch, now: () => state.now, pollMs: 5, paceMs: 0 });
  const ask = async (query: string, variables?: Record<string, unknown>) => (await engine.run({ query, variables })) as Answer & { data: any; extensions: any };
  return { engine, ask, state };
}

test('quakes come newest first, with the totals of the recorded feed', async () => {
  const { ask, state } = world();
  const out = await ask('{ quakes(first: 5) { totalCount edges { node { id magnitude time minutesAgo } } pageInfo { hasNextPage } } }');
  assert.equal(out.errors, undefined);
  const recorded = state.quakes.features.length;
  assert.equal(out.data.quakes.totalCount, recorded);
  assert.equal(out.data.quakes.edges.length, 5);
  assert.equal(out.data.quakes.pageInfo.hasNextPage, true);
  const times = out.data.quakes.edges.map((e: any) => Date.parse(e.node.time));
  assert.deepEqual(times, [...times].sort((a, b) => b - a));
  assert.equal(out.data.quakes.edges[0].node.id, state.quakes.features[0].id);
});

test('paging with cursors visits every quake exactly once', async () => {
  const { ask, state } = world();
  const seen: string[] = [];
  let after: string | null = null;
  for (let page = 0; page < 20; page += 1) {
    const out = await ask('query ($after: String) { quakes(first: 10, after: $after) { edges { node { id } } pageInfo { hasNextPage endCursor } } }', { after });
    seen.push(...out.data.quakes.edges.map((e: any) => e.node.id));
    if (!out.data.quakes.pageInfo.hasNextPage) break;
    after = out.data.quakes.pageInfo.endCursor;
  }
  assert.equal(seen.length, state.quakes.features.length);
  assert.equal(new Set(seen).size, seen.length);
  const bad = await ask('{ quakes(after: "not-a-cursor") { totalCount } }');
  assert.equal(bad.data.quakes, null);
  assert.equal(bad.errors![0].extensions.code, 'BAD_CURSOR');
});

test('filters: magnitude, hours and distance to a city', async () => {
  const { ask } = world();
  const strong = await ask('{ quakes(first: 100, minMagnitude: 4.5) { edges { node { magnitude } } } }');
  assert.ok(strong.data.quakes.edges.length > 0 && strong.data.quakes.edges.every((e: any) => e.node.magnitude >= 4.5));
  const day = await ask('{ all: quakes { totalCount } recent: quakes(sinceHours: 72) { totalCount edges { node { minutesAgo } } } }');
  assert.ok(day.data.recent.totalCount < day.data.all.totalCount);
  assert.ok(day.data.recent.edges.every((e: any) => e.node.minutesAgo <= 72 * 60));
  const near = await ask('{ quakes(first: 100, near: "iquique", withinKm: 400) { edges { node { latitude longitude nearest { km } } } } }');
  const iquique = CITIES.find((c) => c.id === 'iquique')!;
  assert.ok(near.data.quakes.edges.length > 0);
  for (const { node } of near.data.quakes.edges) assert.ok(km(node.latitude, node.longitude, iquique.latitude, iquique.longitude) <= 400);
  const nowhere = await ask('{ quakes(near: "atlantis") { totalCount } }');
  assert.equal(nowhere.errors![0].extensions.code, 'NOT_FOUND');
  const tooMany = await ask('{ quakes(first: 500) { totalCount } }');
  assert.match(tooMany.errors![0].message, /first must be between 1 and 100/);
});

test('one graph over three feeds: a quake knows its nearest city, that city its weather, the day its holiday', async () => {
  const { ask, state } = world();
  const out = await ask('{ quakes(first: 100) { edges { node { id time latitude longitude nearest { km city { id name weather { temperatureC summary } } } holiday { date name } } } } }');
  assert.equal(out.errors, undefined);
  for (const { node } of out.data.quakes.edges) {
    const best = Math.min(...CITIES.map((c) => km(node.latitude, node.longitude, c.latitude, c.longitude)));
    assert.equal(node.nearest.km, Math.round(best));
    assert.equal(typeof node.nearest.city.weather.temperatureC, 'number');
    if (node.holiday) assert.equal(node.holiday.date, chileDate(Date.parse(node.time)));
  }
  const onHoliday = out.data.quakes.edges.filter((e: any) => e.node.holiday);
  const dec8 = state.quakes.features.filter((f: any) => chileDate(f.properties.time) === '2026-12-08').length;
  assert.equal(onHoliday.filter((e: any) => e.node.holiday.date === '2026-12-08').length, dec8);
  assert.deepEqual(out.extensions.upstream.map((c: any) => c.source).sort(), ['nager', 'open-meteo', 'usgs']);
});

test('fifteen cities cost one weather request, and the next query none', async () => {
  const { ask, state } = world();
  const first = await ask('{ cities { name weather { temperatureC windKmh summary isDay observedAt } } }');
  assert.equal(first.data.cities.length, 15);
  assert.equal(first.data.cities[1].weather.observedAt, '2026-12-10T12:00:00.000Z');
  assert.equal(first.extensions.upstream.length, 1);
  assert.equal(first.extensions.upstream[0].note, '15 cities in one request');
  const again = await ask('{ cities { weather { temperatureC } } }');
  assert.equal(again.extensions.upstream.length, 0);
  assert.equal(state.asked.length, 1);
  state.now += 11 * 60 * 1000; // past the ten minutes a reading is kept
  const later = await ask('{ city(id: "iquique") { weather { temperatureC } } }');
  assert.equal(later.extensions.upstream[0].note, '1 city in one request');
});

test('many resolvers that need the quake feed share one request', async () => {
  const { ask, state } = world();
  const out = await ask('{ cities { name quakes(first: 3) { km quake { magnitude nearest { city { name } } } } } quakes { totalCount } }');
  assert.equal(out.errors, undefined);
  assert.equal(state.asked.filter((u) => u.includes('usgs')).length, 1);
  assert.ok(out.extensions.resolvers > 15);
  const arica = out.data.cities[0].quakes;
  assert.deepEqual(arica.map((n: any) => n.quake.magnitude), [...arica.map((n: any) => n.quake.magnitude)].sort((a: number, b: number) => b - a));
});

test('a feed that fails costs only the fields that needed it', async () => {
  const { ask, engine } = world();
  engine.sources.broken.add('open-meteo');
  const out = await ask('{ cities(ids: ["arica", "iquique"]) { name weather { temperatureC } } quakes(first: 2) { edges { node { id } } } sources { id ok error } }');
  assert.deepEqual(plain(out.data.cities), [{ name: 'Arica', weather: null }, { name: 'Iquique', weather: null }]);
  assert.equal(out.data.quakes.edges.length, 2);
  assert.equal(out.errors!.length, 2);
  assert.deepEqual(plain(out.errors![0].path), ['cities', 0, 'weather']);
  assert.deepEqual(plain(out.errors![0].extensions), { code: 'UPSTREAM_FAILED', source: 'open-meteo' });
  engine.sources.broken.clear();
  const healed = await ask('{ city(id: "arica") { weather { temperatureC } } sources { id ok } }');
  assert.equal(typeof healed.data.city.weather.temperatureC, 'number');
});

test('a request that could cost too much is refused before any feed is asked', async () => {
  const { ask, state } = world();
  const greedy = '{ quakes(first: 100) { edges { node { cities { city { quakes(first: 50) { quake { nearest { city { name } } } } } } } } } }';
  const out = await ask(greedy);
  assert.equal(out.data, undefined);
  assert.equal(out.errors![0].extensions.code, 'TOO_EXPENSIVE');
  assert.ok(out.extensions.cost > 3000);
  assert.equal(state.asked.length, 0);
  const small = await ask('query ($n: Int) { quakes(first: $n) { edges { node { id } } } }', { n: 3 });
  const large = await ask('query ($n: Int) { quakes(first: $n) { edges { node { id } } } }', { n: 30 });
  assert.ok(small.extensions.cost < large.extensions.cost);
  const deep = await ask('{ city(id:"arica") { quakes { quake { nearest { city { quakes { quake { nearest { city { quakes { quake { id } } } } } } } } } } } }');
  assert.match(deep.errors![0].message, /levels deep/);
});

test('mistakes in the request are named, not guessed around', async () => {
  const { ask, state } = world();
  assert.match((await ask('{ quakes { total } }')).errors![0].message, /Cannot query field "total"/);
  assert.match((await ask('{ quakes( }')).errors![0].message, /Syntax Error/);
  assert.match((await ask('query A { nextHoliday { name } } query B { sources { id } }')).errors![0].message, /operationName/);
  assert.equal(state.asked.length, 0);
});

test('holidays: the next one, how far it is, and the turn of the year', async () => {
  const { ask } = world();
  const out = await ask('{ nextHoliday { date name localName weekday daysAway } holidays(upcomingOnly: true) { date } all: holidays { date } }');
  assert.deepEqual(plain(out.data.nextHoliday), { date: '2026-12-25', name: 'Christmas Day', localName: 'Navidad / Natividad del Señor', weekday: 'Friday', daysAway: 15 });
  assert.equal(out.data.holidays[0].date, '2026-12-25');
  assert.ok(out.data.all.length > 10);
  const afterChristmas = world(Date.parse('2026-12-27T15:00:00Z'));
  assert.equal((await afterChristmas.ask('{ nextHoliday { date daysAway } }')).data.nextHoliday.date, '2027-01-01');
});

test('subscription: replays the last hours oldest first, then sends a new quake once', async () => {
  const { engine, state } = world();
  const stop = new AbortController();
  const stream = (await engine.run({ query: 'subscription { quakes(replayHours: 96) { replayed quake { id time magnitude nearest { city { name } } } } }' }, stop.signal)) as AsyncGenerator<Answer & { data: any }>;
  const expected = state.quakes.features.filter((f: any) => f.properties.time >= RECORDED - 96 * 3600000).length;
  assert.ok(expected >= 2, 'the recorded feed has quakes in its last 96 hours');
  const replayed: any[] = [];
  for (let i = 0; i < expected; i += 1) replayed.push((await stream.next()).value.data.quakes);
  assert.ok(replayed.every((e) => e.replayed === true));
  const times = replayed.map((e) => Date.parse(e.quake.time));
  assert.deepEqual(times, [...times].sort((a, b) => a - b));

  const fresh = structuredClone(state.quakes.features[0]);
  fresh.id = 'test-new-quake';
  fresh.properties.time = state.now + 30000;
  fresh.properties.mag = 5.1;
  state.quakes = { ...state.quakes, features: [fresh, ...state.quakes.features] };
  state.now += 61000; // the feed's answer is kept for a minute
  const live = (await stream.next()).value.data.quakes;
  assert.equal(live.replayed, false);
  assert.equal(live.quake.id, 'test-new-quake');
  stop.abort();
  assert.equal((await stream.next()).done, true);
});

test('subscription: the weather of a city arrives at once, and an unknown city is an error', async () => {
  const { engine } = world();
  const stop = new AbortController();
  const stream = (await engine.run({ query: 'subscription { weather(city: "santiago") { temperatureC summary } }' }, stop.signal)) as AsyncGenerator<Answer & { data: any }>;
  const first = (await stream.next()).value;
  assert.equal(typeof first.data.weather.temperatureC, 'number');
  stop.abort();
  assert.equal((await stream.next()).done, true);
  const wrong = (await engine.run({ query: 'subscription { weather(city: "atlantis") { temperatureC } }' })) as AsyncGenerator<Answer>;
  const failed = Symbol.asyncIterator in wrong ? (await wrong.next()).value : wrong;
  assert.equal((failed as Answer).errors![0].extensions.code, 'NOT_FOUND');
});
