// The same engine behind real HTTP: JSON answers and a server-sent-event stream for subscriptions.
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { createEngine } from '../src/engine.ts';
import { RECORDED_AT, recordedFetch, serve } from '../src/server.ts';

const server = serve(createEngine({ fetch: recordedFetch, now: () => RECORDED_AT, paceMs: 0, pollMs: 20 }));
let url = '';
before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/graphql`;
});
after(() => new Promise((done) => { server.closeAllConnections(); server.close(done); }));

const post = (body: string, headers: Record<string, string> = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });

test('a query over HTTP gives data and what it cost', async () => {
  const answer = await post(JSON.stringify({ query: 'query ($id: ID!) { city(id: $id) { name weather { summary } } }', variables: { id: 'iquique' } }));
  assert.equal(answer.status, 200);
  const out = await answer.json() as any;
  assert.equal(out.data.city.name, 'Iquique');
  assert.equal(out.extensions.upstream[0].source, 'open-meteo');
  assert.ok(out.extensions.cost >= 3);
});

test('errors of the request stay 200 with errors; a broken body is 400; GET is 405', async () => {
  const wrong = await post(JSON.stringify({ query: '{ nope }' }));
  assert.equal(wrong.status, 200);
  assert.match(((await wrong.json()) as any).errors[0].message, /Cannot query field "nope"/);
  assert.equal((await post('{not json')).status, 400);
  assert.equal((await post(JSON.stringify({ variables: {} }))).status, 400);
  assert.equal((await fetch(url)).status, 405);
  assert.equal((await post(JSON.stringify({ query: 'subscription { quakes { replayed } }' }))).status, 406);
});

test('a subscription streams server-sent events until the client hangs up', async () => {
  const stop = new AbortController();
  const answer = await fetch(url, {
    method: 'POST', signal: stop.signal, headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({ query: 'subscription { quakes(replayHours: 96) { replayed quake { id magnitude } } }' }),
  });
  assert.equal(answer.headers.get('content-type'), 'text/event-stream');
  const reader = answer.body!.pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  while ((text.match(/event: next/g) ?? []).length < 2) text += (await reader.read()).value ?? '';
  const first = JSON.parse(/data: (.*)/.exec(text)![1]);
  assert.equal(first.data.quakes.replayed, true);
  assert.equal(typeof first.data.quakes.quake.magnitude, 'number');
  stop.abort();
});
