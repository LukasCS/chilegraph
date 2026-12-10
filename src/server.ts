// GraphQL over HTTP with Node's own http module.
//   POST /graphql  {"query": "...", "variables": {...}}      one JSON answer
//   POST /graphql  with "Accept: text/event-stream"          a stream of answers (subscriptions), as server-sent events
//
//   node src/server.ts [port] [--recorded]     --recorded answers from test/fixtures instead of the live feeds
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEngine } from './engine.ts';
import type { Engine } from './engine.ts';
import { RECORDED_AT, recordedFor } from './recorded.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8',
};
const ROOT = fileURLToPath(new URL('..', import.meta.url));

async function body(request: IncomingMessage, limit = 100_000): Promise<string> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request) {
    size += part.length;
    if (size > limit) throw new Error('too large');
    parts.push(part);
  }
  return Buffer.concat(parts).toString('utf8');
}

function json(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(JSON.stringify(value));
}

async function graphql(engine: Engine, request: IncomingMessage, response: ServerResponse) {
  let asked: { query?: unknown; variables?: unknown; operationName?: unknown };
  try {
    asked = JSON.parse(await body(request));
  } catch {
    return json(response, 400, { errors: [{ message: 'The body must be JSON of at most 100 kB.' }] });
  }
  if (typeof asked?.query !== 'string') return json(response, 400, { errors: [{ message: 'The body needs a "query" string.' }] });
  const stop = new AbortController();
  response.on('close', () => stop.abort());
  const answer = await engine.run({
    query: asked.query,
    variables: asked.variables && typeof asked.variables === 'object' ? (asked.variables as Record<string, unknown>) : null,
    operationName: typeof asked.operationName === 'string' ? asked.operationName : null,
  }, stop.signal);
  const wantsStream = (request.headers.accept ?? '').includes('text/event-stream');
  if (!(Symbol.asyncIterator in answer)) {
    if (!wantsStream) return json(response, 200, answer);
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    return response.end(`event: next\ndata: ${JSON.stringify(answer)}\n\nevent: complete\ndata:\n\n`);
  }
  if (!wantsStream) {
    stop.abort();
    return json(response, 406, { errors: [{ message: 'A subscription is a stream: send "Accept: text/event-stream".' }] });
  }
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
  for await (const event of answer) {
    if (stop.signal.aborted) break;
    response.write(`event: next\ndata: ${JSON.stringify(event)}\n\n`);
  }
  response.end('event: complete\ndata:\n\n');
}

async function file(site: string, path: string, response: ServerResponse) {
  const wanted = normalize(join(site, path === '/' ? 'index.html' : decodeURIComponent(path)));
  if (!wanted.startsWith(site + sep) && wanted !== site) return json(response, 403, { errors: [{ message: 'No.' }] });
  try {
    const data = await readFile(wanted);
    response.writeHead(200, { 'content-type': TYPES[extname(wanted)] ?? 'application/octet-stream' });
    response.end(data);
  } catch {
    json(response, 404, { errors: [{ message: 'Not found.' }] });
  }
}

export function serve(engine: Engine, site = join(ROOT, 'site')): Server {
  return createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://x').pathname;
    const work = path === '/graphql'
      ? request.method === 'POST' ? graphql(engine, request, response) : Promise.resolve(json(response, 405, { errors: [{ message: 'POST a JSON body to /graphql.' }] }))
      : file(normalize(site), path, response);
    work.catch((error) => {
      if (!response.headersSent) json(response, 500, { errors: [{ message: String(error) }] });
      else response.end();
    });
  });
}

/** A fetch that answers from the recorded files in test/fixtures. */
export { RECORDED_AT };
export async function recordedFetch(url: string) {
  const { name, pick } = recordedFor(url);
  const value = pick(JSON.parse(await readFile(join(ROOT, 'test', 'fixtures', name), 'utf8')));
  return { ok: true, status: 200, json: async () => value };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  const port = Number(process.argv[2]) || 4015;
  const recorded = process.argv.includes('--recorded');
  const engine = recorded ? createEngine({ fetch: recordedFetch, now: () => RECORDED_AT }) : createEngine({ fetch: (url) => fetch(url) });
  serve(engine).listen(port, '127.0.0.1', () => console.log(`ChileGraph on http://127.0.0.1:${port} (${recorded ? 'recorded data' : 'live feeds'})`));
}
