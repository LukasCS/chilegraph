// Two ways to reach the same GraphQL engine.
//   server: the page came from `npm start`, so requests are POSTed to /graphql and subscriptions arrive as server-sent events.
//   tab:    the page is a static file (GitHub Pages). The engine runs here and asks the public feeds straight from the browser.
import { createEngine } from '../src/engine.ts';
import type { Answer, Request } from '../src/engine.ts';
import { RECORDED_AT, recordedFor } from '../src/recorded.ts';
import type { SourceId } from '../src/sources.ts';

export interface Client {
  kind: 'tab' | 'server';
  where: string;
  query(request: Request): Promise<Answer>;
  /** Calls onEvent for every answer of the stream. Ends when the stream ends or `signal` aborts. */
  subscribe(request: Request, onEvent: (answer: Answer) => void, signal: AbortSignal): Promise<void>;
  /** Tab only: make a feed fail on purpose. */
  setBroken?: (source: SourceId, broken: boolean) => void;
}

async function viaServer(): Promise<Client | null> {
  const post = (request: Request, extra: RequestInit = {}) => fetch('graphql', {
    method: 'POST', body: JSON.stringify(request), ...extra,
    headers: { 'content-type': 'application/json', ...(extra.headers ?? {}) },
  });
  try {
    const hello = await post({ query: '{ __typename }' });
    if (!hello.ok || (await hello.json()).data?.__typename !== 'Query') return null;
  } catch {
    return null;
  }
  return {
    kind: 'server',
    where: `a Node server at ${location.host}`,
    query: async (request) => (await post(request)).json(),
    async subscribe(request, onEvent, signal) {
      const answer = await post(request, { signal, headers: { accept: 'text/event-stream' } });
      const reader = answer.body!.pipeThrough(new TextDecoderStream()).getReader();
      let text = '';
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          text += value;
          let end;
          while ((end = text.indexOf('\n\n')) !== -1) {
            const block = text.slice(0, end);
            text = text.slice(end + 2);
            const data = /^data: (.+)$/m.exec(block);
            if (block.startsWith('event: next') && data) onEvent(JSON.parse(data[1]));
          }
        }
      } catch (error) {
        if (!signal.aborted) throw error;
      }
    },
  };
}

function inTab(recorded: boolean): Client {
  const engine = recorded
    ? createEngine({
      now: () => RECORDED_AT,
      fetch: async (url) => {
        const { name, pick } = recordedFor(url);
        const answer = await fetch(`recorded/${name}`);
        return { ok: answer.ok, status: answer.status, json: async () => pick(await answer.json()) };
      },
    })
    : createEngine({ fetch: (url) => fetch(url) });
  return {
    kind: 'tab',
    where: recorded ? 'this browser tab, on data recorded 2026-12-10' : 'this browser tab, asking the live feeds',
    query: async (request) => (await engine.run(request)) as Answer,
    async subscribe(request, onEvent, signal) {
      const stream = await engine.run(request, signal);
      if (!(Symbol.asyncIterator in stream)) return onEvent(stream);
      for await (const event of stream) onEvent(event);
    },
    setBroken: (source, broken) => { if (broken) engine.sources.broken.add(source); else engine.sources.broken.delete(source); },
  };
}

export async function connect(): Promise<Client> {
  return (await viaServer()) ?? inTab(new URLSearchParams(location.search).has('recorded'));
}
