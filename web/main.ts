import type { Answer } from '../src/engine.ts';
import { connect } from './client.ts';
import type { Client } from './client.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
let client: Client;

type Child = Node | string | null | false | undefined;
function h(tag: string, attrs: Record<string, unknown> = {}, ...children: (Child | Child[] | Child[][])[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === false || value == null) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value as EventListener);
    else if (key === 'class') el.className = String(value);
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  el.append(...((children.flat(2) as Child[]).filter((c) => c != null && c !== false) as (Node | string)[]));
  return el;
}

const SVG = 'http://www.w3.org/2000/svg';
function s(tag: string, attrs: Record<string, unknown> = {}, ...children: (Node | string)[]): SVGElement {
  const el = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) if (value != null) el.setAttribute(key, String(value));
  el.append(...children);
  return el;
}

function ago(minutes: number): string {
  if (minutes < 90) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} days ago`;
}

// ---------------------------------------------------------------- the map

const MAP_QUERY = `query Map {
  cities { id name latitude longitude weather { temperatureC summary } }
  quakes(first: 100, sinceHours: 168) {
    totalCount
    edges { node { id magnitude place minutesAgo latitude longitude depthKm nearest { km city { name } } } }
  }
  nextHoliday { name localName date weekday daysAway }
}`;

// Mainland Chile as 39 hand-placed corners (latitude, longitude). Good enough to recognise, not a survey.
const OUTLINE: [number, number][] = [
  [-17.5, -69.5], [-18.35, -70.4], [-20.2, -70.2], [-23.6, -70.45], [-26.3, -70.7], [-29.9, -71.4], [-33.0, -71.7], [-35.3, -72.5],
  [-36.8, -73.2], [-39.8, -73.5], [-41.6, -73.9], [-43.4, -74.4], [-46.5, -75.6], [-50.0, -75.4], [-52.5, -74.7], [-54.3, -72.0],
  [-55.9, -67.3], [-55.0, -66.6], [-54.9, -68.6], [-52.6, -68.6], [-52.2, -69.6], [-52.0, -71.9], [-50.7, -72.3], [-49.0, -73.1],
  [-46.0, -71.7], [-43.0, -71.8], [-40.0, -71.7], [-37.0, -71.1], [-34.0, -69.9], [-32.0, -70.3], [-30.0, -69.9], [-28.0, -69.4],
  [-26.0, -68.5], [-24.5, -68.4], [-23.0, -67.2], [-22.0, -68.0], [-21.0, -68.4], [-19.5, -68.6], [-18.0, -69.3],
];
const SCALE = 15;
const x = (lon: number) => (lon + 77.5) * SCALE * 0.81;
const y = (lat: number) => (-16.5 - lat) * SCALE + 6;
const radius = (magnitude: number) => 2.5 + Math.max(0, magnitude - 2.5) * 2.6;

function drawMap(data: any) {
  const quakes = data.quakes?.edges.map((e: any) => e.node) ?? [];
  const svg = s('svg', { viewBox: '0 0 330 606', role: 'img', 'aria-labelledby': 'map-name map-desc' },
    s('title', { id: 'map-name' }, 'Map of Chile with recent earthquakes and the weather in fifteen cities'),
    s('desc', { id: 'map-desc' }, `${quakes.length} earthquakes of the last 7 days as circles, larger for a higher magnitude. The same data is in the table below the map.`),
    s('polygon', { class: 'land', points: OUTLINE.map(([lat, lon]) => `${x(lon).toFixed(1)},${y(lat).toFixed(1)}`).join(' ') }));
  for (const q of [...quakes].sort((a: any, b: any) => b.magnitude - a.magnitude)) {
    const mark = s('circle', { class: q.minutesAgo <= 1440 ? 'quake new' : 'quake', cx: x(q.longitude).toFixed(1), cy: y(q.latitude).toFixed(1), r: radius(q.magnitude).toFixed(1), 'data-id': q.id },
      s('title', {}, `Magnitude ${q.magnitude.toFixed(1)}, ${q.place}, ${ago(q.minutesAgo)}. ${q.nearest.km} km from ${q.nearest.city.name}.`));
    mark.addEventListener('click', () => askAbout(q.id));
    svg.append(mark);
  }
  let labelY = 0;
  for (const city of data.cities) {
    const cx = x(city.longitude);
    const cy = y(city.latitude);
    labelY = Math.max(labelY + 15, cy + 4);
    const weather = city.weather ? `${Math.round(city.weather.temperatureC)}°` : 'no reading';
    svg.append(
      s('line', { class: 'lead-line', x1: cx + 3, y1: cy, x2: 196, y2: labelY - 4 }),
      s('circle', { class: 'city', cx, cy, r: 2.6 }, s('title', {}, `${city.name}: ${city.weather ? `${city.weather.temperatureC} °C, ${city.weather.summary}` : 'weather feed did not answer'}`)),
      s('text', { class: 'city-name', x: 200, y: labelY }, city.name),
      s('text', { class: 'city-temp', x: 326, y: labelY, 'text-anchor': 'end' }, weather));
  }
  $('map').replaceChildren(svg);
  const strongest = quakes.reduce((best: any, q: any) => (!best || q.magnitude > best.magnitude ? q : best), null);
  $('map-line').textContent = data.quakes
    ? `${data.quakes.totalCount} quakes in the last 7 days, as listed by the USGS (for this region mostly magnitude 4 and up)${strongest ? `; the strongest was ${strongest.magnitude.toFixed(1)}, ${strongest.nearest.km} km from ${strongest.nearest.city.name}` : ''}.`
    : 'The earthquake feed did not answer.';
  $('legend').replaceChildren(
    ...[4, 5, 6].map((m) => h('span', { class: 'key' }, (() => { const k = s('svg', { viewBox: '0 0 26 26', width: 26, height: 26, 'aria-hidden': 'true' }, s('circle', { class: 'quake', cx: 13, cy: 13, r: radius(m) })); return k; })(), `M ${m}`)),
    h('span', { class: 'key' }, (() => s('svg', { viewBox: '0 0 26 26', width: 26, height: 26, 'aria-hidden': 'true' }, s('circle', { class: 'quake new', cx: 13, cy: 13, r: 6 })))(), 'last 24 hours'));
  const day = data.nextHoliday;
  $('holiday').textContent = day
    ? `Next holiday: ${day.localName} (${day.name}), ${day.weekday} ${day.date}, ${day.daysAway === 0 ? 'today' : `in ${day.daysAway} days`}.`
    : 'The holiday feed did not answer.';
  $('table').querySelector('tbody')!.replaceChildren(...quakes.map((q: any) => h('tr', {},
    h('td', {}, q.magnitude.toFixed(1)), h('td', {}, q.place), h('td', {}, ago(q.minutesAgo)), h('td', {}, `${q.nearest.city.name}, ${q.nearest.km} km`),
    h('td', {}, h('button', { type: 'button', class: 'link', onclick: () => askAbout(q.id) }, 'Ask about it')))));
}

function askAbout(id: string) {
  setRequest(`query OneQuake($id: ID!) {
  quake(id: $id) {
    magnitude place time minutesAgo depthKm tsunami url
    cities(withinKm: 400) { km city { name weather { temperatureC summary } } }
    holiday { localName }
  }
}`, { id });
  void run();
  $('ex-title').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ---------------------------------------------------------------- the live feed (a subscription)

let live: AbortController | null = null;

function toggleLive() {
  const button = $<HTMLButtonElement>('live');
  if (live) {
    live.abort();
    live = null;
    button.textContent = 'Start the live feed';
    $('live-state').textContent = 'Stopped.';
    return;
  }
  live = new AbortController();
  button.textContent = 'Stop the live feed';
  $('events').replaceChildren();
  let count = 0;
  $('live-state').textContent = 'Subscribed. Replaying the last 48 hours';
  const request = { query: 'subscription Live { quakes(replayHours: 48) { replayed quake { id magnitude place minutesAgo nearest { km city { name } } } } }' };
  client.subscribe(request, (answer: Answer) => {
    const event = (answer.data as any)?.quakes;
    if (!event) {
      $('live-state').textContent = `The stream ended: ${answer.errors?.[0]?.message ?? 'no data'}`;
      return;
    }
    count += 1;
    const q = event.quake;
    $('events').prepend(h('li', { class: event.replayed ? 'replayed' : 'fresh' },
      h('strong', {}, `M ${q.magnitude.toFixed(1)}`), ` ${q.place}, ${ago(q.minutesAgo)}, ${q.nearest.km} km from ${q.nearest.city.name} `,
      h('span', { class: 'tag' }, event.replayed ? 'replayed' : 'new')));
    document.querySelector(`#map circle[data-id="${CSS.escape(q.id)}"]`)?.classList.add('pulse');
    $('live-state').textContent = `Subscribed. ${count} ${count === 1 ? 'quake' : 'quakes'} so far; the feed is asked again every minute.`;
  }, live.signal).catch((error) => { $('live-state').textContent = `The stream broke: ${error}`; });
}

// ---------------------------------------------------------------- the explorer

const EXAMPLES: { name: string; query: string; variables?: Record<string, unknown> }[] = [
  { name: 'Latest quakes', query: `{
  quakes(first: 5) {
    totalCount
    edges { node { magnitude place time nearest { km city { name } } } }
  }
}` },
  { name: 'Three feeds, one request', query: `query City($city: ID!) {
  city(id: $city) {
    name region
    weather { temperatureC windKmh summary }
    quakes(first: 3, withinKm: 400) { km quake { magnitude place minutesAgo } }
  }
  nextHoliday { localName date daysAway }
}`, variables: { city: 'iquique' } },
  { name: '15 cities, 1 weather request', query: `{
  cities {
    name
    weather { temperatureC summary }
  }
}` },
  { name: 'Was it a holiday?', query: `{
  quakes(first: 100, minMagnitude: 4) {
    edges { node { magnitude place time holiday { localName } } }
  }
}` },
  { name: 'Page with a cursor', query: `query Page($after: String) {
  quakes(first: 3, after: $after) {
    edges { cursor node { magnitude place } }
    pageInfo { hasNextPage endCursor }
  }
}`, variables: { after: null } },
  { name: 'Too expensive', query: `{
  quakes(first: 100) {
    edges { node { cities { city {
      quakes(first: 50) { quake { nearest { city { name } } } }
    } } } }
  }
}` },
  { name: 'Subscription', query: `subscription {
  quakes(replayHours: 72, minMagnitude: 4) {
    replayed
    quake { magnitude place time }
  }
}` },
];

function setRequest(query: string, variables?: Record<string, unknown>) {
  $<HTMLTextAreaElement>('query').value = query;
  $<HTMLTextAreaElement>('variables').value = variables ? JSON.stringify(variables) : '';
}

function showCost(answer: Answer) {
  const extra = answer.extensions;
  if (!extra) { $('cost').textContent = 'The request did not get as far as being measured.'; return; }
  const upstream = extra.upstream ?? [];
  $('cost').replaceChildren(
    h('p', {}, [
      extra.cost != null && `Cost ${extra.cost} of 3000`, extra.depth != null && `depth ${extra.depth} of 9`,
      extra.resolvers != null && `${extra.resolvers} resolvers ran`, extra.ms != null && `${extra.ms.toFixed(0)} ms`,
    ].filter(Boolean).join(' · ')),
    upstream.length
      ? h('ul', { class: 'upstream' }, upstream.map((call) => h('li', { class: call.status >= 200 && call.status < 300 ? '' : 'failed' },
        h('strong', {}, call.source), ` ${call.note}, ${call.status === 0 ? 'no answer' : `HTTP ${call.status}`}, ${call.ms.toFixed(0)} ms`)))
      : h('p', { class: 'soft' }, extra.resolvers != null ? 'No request to any feed: everything came from memory or needed none.' : 'No feed was asked.'));
}

let stream: AbortController | null = null;

async function run() {
  stream?.abort();
  stream = null;
  $('stop').hidden = true;
  const query = $<HTMLTextAreaElement>('query').value;
  const answerBox = $('answer');
  let variables: Record<string, unknown> | null = null;
  const text = $<HTMLTextAreaElement>('variables').value.trim();
  if (text) {
    try { variables = JSON.parse(text); } catch (error) { answerBox.textContent = `The variables are not JSON, so nothing was sent: ${(error as Error).message}`; return; }
  }
  const show = (answer: Answer) => JSON.stringify({ data: answer.data, errors: answer.errors }, null, 2);
  if (/^\s*subscription\b/.test(query.replace(/#.*$/gm, ''))) {
    stream = new AbortController();
    const mine = stream;
    $('stop').hidden = false;
    answerBox.textContent = 'Subscribed. Waiting for the first event.';
    $('cost').textContent = 'A stream: each event is listed below as it arrives.';
    let n = 0;
    await client.subscribe({ query, variables }, (answer) => {
      n += 1;
      answerBox.textContent = `${n === 1 ? '' : `${answerBox.textContent}\n`}# event ${n}\n${show(answer)}`;
      answerBox.dataset.events = String(n);
      answerBox.scrollTop = answerBox.scrollHeight;
    }, mine.signal).catch((error) => { answerBox.textContent += `\nThe stream broke: ${error}`; });
    if (stream === mine) { $('stop').hidden = true; answerBox.textContent += '\n# the stream ended'; }
    return;
  }
  answerBox.textContent = 'Asking';
  delete answerBox.dataset.events;
  const answer = await client.query({ query, variables });
  answerBox.textContent = show(answer);
  showCost(answer);
}

// ---------------------------------------------------------------- the schema, from introspection

const INTROSPECTION = `{ __schema { types { kind name description fields { name description args { name type { ...T } defaultValue } type { ...T } } } } }
fragment T on __Type { kind name ofType { kind name ofType { kind name ofType { kind name } } } }`;

function typeName(type: any): string {
  if (type.kind === 'NON_NULL') return `${typeName(type.ofType)}!`;
  if (type.kind === 'LIST') return `[${typeName(type.ofType)}]`;
  return type.name;
}

async function drawSchema() {
  const answer = await client.query({ query: INTROSPECTION });
  const types = ((answer.data as any).__schema.types as any[]).filter((t) => !t.name.startsWith('__') && (t.kind === 'OBJECT' || (t.kind === 'SCALAR' && t.description && !['Int', 'Float', 'String', 'Boolean', 'ID'].includes(t.name))));
  const order = ['Query', 'Subscription'];
  types.sort((a, b) => (order.indexOf(a.name) + 1 || 99) - (order.indexOf(b.name) + 1 || 99) || a.name.localeCompare(b.name));
  $('schema').replaceChildren(...types.map((type) => h('details', { open: type.name === 'Query' },
    h('summary', {}, h('code', {}, type.kind === 'SCALAR' ? `scalar ${type.name}` : `type ${type.name}`), type.fields ? ` ${type.fields.length} fields` : ''),
    type.description && h('p', { class: 'soft' }, type.description),
    type.fields && h('dl', {}, type.fields.map((field: any) => [
      h('dt', {}, h('code', {}, `${field.name}${field.args.length ? `(${field.args.map((a: any) => `${a.name}: ${typeName(a.type)}${a.defaultValue != null ? ` = ${a.defaultValue}` : ''}`).join(', ')})` : ''}: ${typeName(field.type)}`)),
      h('dd', {}, field.description ?? ''),
    ])))));
}

// ---------------------------------------------------------------- start

async function start() {
  client = await connect();
  $('where').textContent = `The GraphQL engine runs in ${client.where}.`;
  document.body.dataset.transport = client.kind;
  $('examples').replaceChildren(...EXAMPLES.map((example) => h('button', { type: 'button', class: 'quiet', onclick: () => { setRequest(example.query, example.variables); void run(); } }, example.name)));
  setRequest(EXAMPLES[1].query, EXAMPLES[1].variables);
  $('run').addEventListener('click', () => void run());
  $('stop').addEventListener('click', () => { stream?.abort(); });
  $('query').addEventListener('keydown', (event) => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') void run(); });
  $('live').addEventListener('click', toggleLive);
  if (client.setBroken) {
    const box = $('breakers');
    box.hidden = false;
    for (const [id, name] of [['usgs', 'Earthquakes (USGS)'], ['open-meteo', 'Weather (Open-Meteo)'], ['nager', 'Holidays (Nager.Date)']] as const) {
      box.append(h('label', { class: 'check' }, h('input', { type: 'checkbox', 'data-source': id, onchange: (event: Event) => client.setBroken!(id, (event.target as HTMLInputElement).checked) }), `${name} off`));
    }
  }
  const map = await client.query({ query: MAP_QUERY });
  if (map.data) drawMap(map.data);
  else $('map-line').textContent = `The map request failed: ${map.errors?.[0]?.message}`;
  const feeds = map.extensions?.upstream ?? [];
  $('map-cost').textContent = `All of this is one GraphQL request (cost ${map.extensions?.cost}). It needed ${feeds.length} feed ${feeds.length === 1 ? 'request' : 'requests'}` +
    `${feeds.length ? `: ${feeds.map((call) => `${call.source} (${call.note})`).join(', ')}` : ''}.`;
  await drawSchema();
  document.body.dataset.ready = 'yes';
}

start().catch((error) => { $('where').textContent = `Could not start: ${error}`; });
