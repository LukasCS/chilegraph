// Turns a GraphQL request into an answer. The same engine runs in a browser tab and behind an HTTP server.
import {
  buildSchema, execute, getNamedType, getOperationAST, GraphQLError, isListType, isNonNullType, isObjectType, Kind, parse, subscribe, validate,
  valueFromASTUntyped,
} from 'graphql';
import type { DocumentNode, ExecutionResult, GraphQLObjectType, GraphQLSchema, GraphQLType, SelectionSetNode } from 'graphql';
import { CITIES, CITY, km } from './cities.ts';
import type { City } from './cities.ts';
import { Loader } from './loader.ts';
import { SDL } from './schema.ts';
import { chileDate, SOURCE_INFO, Sources, weatherWords } from './sources.ts';
import type { Call, Fetch, Holiday, Quake, SourceId, Weather } from './sources.ts';

export interface EngineOptions {
  fetch: Fetch;
  now?: () => number;
  /** Milliseconds between two looks at a feed inside a subscription. */
  pollMs?: number;
  /** Milliseconds between two replayed quakes. */
  paceMs?: number;
  maxCost?: number;
  maxDepth?: number;
}

export interface Request {
  query: string;
  variables?: Record<string, unknown> | null;
  operationName?: string | null;
}

export interface Extras {
  cost: number;
  depth: number;
  /** Resolvers written for this schema that ran. Plain field reads are not counted. */
  resolvers: number;
  /** Real requests to the public feeds that this operation caused. An answer served from memory causes none. */
  upstream: Call[];
  ms: number;
}

export type Answer = ExecutionResult & { extensions?: Partial<Extras> };

interface Context {
  sources: Sources;
  log: Call[];
  weather: Loader<string, Weather>;
  now: () => number;
  count: { resolvers: number };
  signal: AbortSignal | undefined;
  pollMs: number;
  paceMs: number;
}

const bad = (message: string, code = 'BAD_INPUT') => new GraphQLError(message, { extensions: { code } });
const iso = (ms: number) => new Date(ms).toISOString();
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86400000;

function between(value: number, low: number, high: number, name: string): number {
  if (!(value >= low && value <= high)) throw bad(`${name} must be between ${low} and ${high}, got ${value}.`);
  return value;
}

function cityOf(id: string): City {
  const city = CITY.get(id);
  if (!city) throw bad(`No city has the id "${id}". Ask { cities { id } } for the list.`, 'NOT_FOUND');
  return city;
}

const cursorOf = (q: Quake) => btoa(`${q.time}:${q.id}`);

function distances(q: Quake) {
  return CITIES.map((city) => ({ city, km: Math.round(km(q.latitude, q.longitude, city.latitude, city.longitude)) })).sort((a, b) => a.km - b.km);
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}

async function holidayOn(ctx: Context, date: string): Promise<Holiday | null> {
  return (await ctx.sources.holidays(Number(date.slice(0, 4)), ctx.log)).find((h) => h.date === date) ?? null;
}

const resolvers: Record<string, Record<string, (parent: any, args: any, ctx: Context) => unknown>> = {
  Query: {
    async quakes(_, args, ctx) {
      const first = between(args.first, 1, 100, 'first');
      const since = ctx.now() - between(args.sinceHours, 1, 720, 'sinceHours') * 3600000;
      const near = args.near == null ? null : cityOf(args.near);
      let list = (await ctx.sources.quakes(ctx.log)).filter((q) => q.magnitude >= args.minMagnitude && q.time >= since);
      if (near) list = list.filter((q) => km(q.latitude, q.longitude, near.latitude, near.longitude) <= args.withinKm);
      let start = 0;
      if (args.after != null) {
        let time: number;
        let id: string;
        try {
          const text = atob(args.after);
          time = Number(text.slice(0, text.indexOf(':')));
          id = text.slice(text.indexOf(':') + 1);
          if (!Number.isFinite(time) || !id) throw new Error('shape');
        } catch {
          throw bad('after is not a cursor this API gave out.', 'BAD_CURSOR');
        }
        // The list is newest first; the next page starts after the cursor's place even if that quake has left the list.
        start = list.findIndex((q) => q.time < time || (q.time === time && q.id > id));
        if (start === -1) start = list.length;
      }
      const page = list.slice(start, start + first);
      return {
        edges: page.map((node) => ({ cursor: cursorOf(node), node })),
        pageInfo: { hasNextPage: start + first < list.length, endCursor: page.length ? cursorOf(page[page.length - 1]) : null },
        totalCount: list.length,
      };
    },
    quake: async (_, { id }, ctx) => (await ctx.sources.quakes(ctx.log)).find((q) => q.id === id) ?? null,
    cities: (_, { ids }) => (ids ? ids.map(cityOf) : CITIES),
    city: (_, { id }) => CITY.get(id) ?? null,
    async holidays(_, args, ctx) {
      const today = chileDate(ctx.now());
      const year = args.year ?? Number(today.slice(0, 4));
      const list = await ctx.sources.holidays(between(year, 1990, 2100, 'year'), ctx.log);
      return args.upcomingOnly ? list.filter((h) => h.date >= today) : list;
    },
    async nextHoliday(_, __, ctx) {
      const today = chileDate(ctx.now());
      const year = Number(today.slice(0, 4));
      return (await ctx.sources.holidays(year, ctx.log)).find((h) => h.date >= today) ?? (await ctx.sources.holidays(year + 1, ctx.log))[0] ?? null;
    },
    sources: (_, __, ctx) => (Object.keys(SOURCE_INFO) as SourceId[]).map((id) => {
      const state = ctx.sources.status(id);
      return { id, ...SOURCE_INFO[id], ok: state?.ok ?? null, lastAsked: state ? iso(state.at) : null, error: state?.error ?? null };
    }),
  },
  Quake: {
    time: (q: Quake) => iso(q.time),
    minutesAgo: (q: Quake, _, ctx) => Math.max(0, Math.round((ctx.now() - q.time) / 60000)),
    nearest: (q: Quake) => distances(q)[0],
    cities: (q: Quake, { withinKm }) => distances(q).filter((d) => d.km <= withinKm),
    holiday: (q: Quake, _, ctx) => holidayOn(ctx, chileDate(q.time)),
  },
  City: {
    weather: (city: City, _, ctx) => ctx.weather.load(city.id),
    async quakes(city: City, args, ctx) {
      const first = between(args.first, 1, 50, 'first');
      const since = ctx.now() - between(args.sinceHours, 1, 720, 'sinceHours') * 3600000;
      return (await ctx.sources.quakes(ctx.log))
        .filter((q) => q.magnitude >= args.minMagnitude && q.time >= since)
        .map((quake) => ({ quake, km: Math.round(km(quake.latitude, quake.longitude, city.latitude, city.longitude)) }))
        .filter((near) => near.km <= args.withinKm)
        .sort((a, b) => b.quake.magnitude - a.quake.magnitude || b.quake.time - a.quake.time)
        .slice(0, first);
    },
  },
  Weather: {
    summary: (w: Weather) => weatherWords(w.code),
    observedAt: (w: Weather) => iso(w.observedAt),
  },
  Holiday: {
    weekday: (h: Holiday) => WEEKDAYS[new Date(`${h.date}T12:00:00Z`).getUTCDay()],
    daysAway: (h: Holiday, _, ctx) => dayNumber(h.date) - dayNumber(chileDate(ctx.now())),
  },
};

// Each feed checks its arguments at once, so a wrong one is an ordinary error answer, and only then starts to stream.
const feeds: Record<string, (args: any, ctx: Context) => AsyncGenerator<unknown>> = {
  quakes(args, ctx) {
    const replayHours = between(args.replayHours, 0, 720, 'replayHours');
    return (async function* quakeFeed() {
    const seen = new Set<string>();
    let firstLook = true;
    while (!ctx.signal?.aborted) {
      const all = (await ctx.sources.quakes(ctx.log)).filter((q) => q.magnitude >= args.minMagnitude);
      const cutoff = ctx.now() - replayHours * 3600000;
      const send = all.filter((q) => !seen.has(q.id) && (!firstLook || q.time >= cutoff)).sort((a, b) => a.time - b.time);
      for (const q of all) seen.add(q.id);
      for (const quake of send) {
        if (ctx.signal?.aborted) return;
        yield { quake, replayed: firstLook };
        if (firstLook) await sleep(ctx.paceMs, ctx.signal);
      }
      firstLook = false;
      await sleep(ctx.pollMs, ctx.signal);
    }
    })();
  },
  weather(args, ctx) {
    const city = cityOf(args.city);
    return (async function* weatherFeed() {
    let last = '';
    while (!ctx.signal?.aborted) {
      const now = (await ctx.sources.weather([city.id], ctx.log)).get(city.id)!;
      const key = JSON.stringify(now);
      if (key !== last) yield now;
      last = key;
      await sleep(ctx.pollMs, ctx.signal);
    }
    })();
  },
};

/** How deep a request goes and what it may cost: every field is 1, and a list multiplies what is under it. */
export function measure(schema: GraphQLSchema, document: DocumentNode, variables: Record<string, unknown>, operationName?: string | null) {
  const operation = getOperationAST(document, operationName);
  const fragments = new Map(document.definitions.filter((d) => d.kind === Kind.FRAGMENT_DEFINITION).map((d) => [d.name.value, d]));
  const root = operation?.operation === 'subscription' ? schema.getSubscriptionType() : schema.getQueryType();
  let deepest = 0;

  const listOf = (type: GraphQLType): boolean => (isNonNullType(type) ? listOf(type.ofType) : isListType(type));

  function walk(set: SelectionSetNode, parent: GraphQLObjectType, depth: number, open: Set<string>): number {
    let cost = 0;
    for (const selection of set.selections) {
      if (selection.kind === Kind.FIELD) {
        const field = parent.getFields()[selection.name.value];
        if (!field) continue; // __typename and friends; unknown fields were refused by validation
        deepest = Math.max(deepest, depth);
        let times = 1;
        const firstArg = field.args.find((a) => a.name === 'first');
        if (firstArg) {
          const given = selection.arguments?.find((a) => a.name.value === 'first');
          const preset = (firstArg as any).default;
          const fallback = preset?.value ?? (preset?.literal ? valueFromASTUntyped(preset.literal) : (firstArg as any).defaultValue);
          const value = given ? valueFromASTUntyped(given.value, variables) : fallback;
          times = typeof value === 'number' && value > 0 ? Math.min(value, 100) : 1;
        } else if (listOf(field.type) && selection.name.value !== 'edges') {
          times = selection.name.value === 'cities' && parent.name === 'Query' ? CITIES.length : selection.name.value === 'holidays' ? 20 : 3;
        }
        const inner = getNamedType(field.type);
        const below = selection.selectionSet && isObjectType(inner) ? walk(selection.selectionSet, inner, depth + 1, open) : 0;
        cost += 1 + times * below;
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        cost += walk(selection.selectionSet, parent, depth, open);
      } else {
        const name = selection.name.value;
        const fragment = fragments.get(name);
        if (!fragment || open.has(name)) continue; // a fragment inside itself was refused by validation
        cost += walk(fragment.selectionSet, parent, depth, new Set(open).add(name));
      }
    }
    return cost;
  }

  const cost = operation && root ? walk(operation.selectionSet, root, 1, new Set()) : 0;
  return { cost, depth: deepest };
}

export function createEngine(options: EngineOptions) {
  const now = options.now ?? Date.now;
  const sources = new Sources(options.fetch, now);
  const maxCost = options.maxCost ?? 3000;
  const maxDepth = options.maxDepth ?? 9;
  const schema = buildSchema(SDL);

  for (const [typeName, fields] of Object.entries(resolvers)) {
    const type = schema.getType(typeName) as GraphQLObjectType;
    for (const [fieldName, resolve] of Object.entries(fields)) {
      type.getFields()[fieldName].resolve = (parent, args, ctx: Context) => {
        ctx.count.resolvers += 1;
        return resolve(parent, args, ctx);
      };
    }
  }
  for (const [fieldName, feed] of Object.entries(feeds)) {
    const field = schema.getSubscriptionType()!.getFields()[fieldName];
    field.subscribe = (_, args, ctx: Context) => feed(args, ctx);
    field.resolve = (event) => event;
  }

  /** A query gives one answer. A subscription gives a stream of answers that ends when `signal` aborts. */
  async function run(request: Request, signal?: AbortSignal): Promise<Answer | AsyncGenerator<Answer>> {
    const started = performance.now();
    let document: DocumentNode;
    try {
      document = parse(request.query);
    } catch (error) {
      return { errors: [error as GraphQLError] };
    }
    const problems = validate(schema, document);
    if (problems.length) return { errors: problems };
    const operation = getOperationAST(document, request.operationName);
    if (!operation) return { errors: [bad('The request holds several operations; say which with operationName.')] };
    const variables = request.variables ?? {};
    const { cost, depth } = measure(schema, document, variables, request.operationName);
    if (cost > maxCost || depth > maxDepth) {
      const why = cost > maxCost ? `it could cost ${cost} field reads and the limit is ${maxCost}` : `it is ${depth} levels deep and the limit is ${maxDepth}`;
      return { errors: [bad(`Request refused before it ran: ${why}. Ask for fewer items with first, or for fewer levels.`, 'TOO_EXPENSIVE')], extensions: { cost, depth } };
    }
    const log: Call[] = [];
    const ctx: Context = {
      sources, log, now, signal, count: { resolvers: 0 },
      weather: new Loader((ids: string[]) => sources.weather(ids, log)),
      pollMs: options.pollMs ?? 60000, paceMs: options.paceMs ?? 350,
    };
    const args = { schema, document, variableValues: variables, contextValue: ctx, operationName: request.operationName };
    if (operation.operation === 'subscription') {
      const stream = await subscribe(args);
      if (!(Symbol.asyncIterator in stream)) return stream as ExecutionResult;
      return (async function* events() {
        try {
          for await (const event of stream as AsyncGenerator<ExecutionResult>) {
            yield { ...event, extensions: { upstream: log.splice(0) } };
          }
        } catch (error) {
          // A feed that fails in the middle ends the stream with one last answer that says why.
          yield { errors: [error instanceof GraphQLError ? error : new GraphQLError(String(error))], extensions: { upstream: log.splice(0) } };
        } finally {
          await (stream as AsyncGenerator<ExecutionResult>).return?.(undefined);
        }
      })();
    }
    const result = (await execute(args)) as ExecutionResult;
    return { ...result, extensions: { cost, depth, resolvers: ctx.count.resolvers, upstream: log, ms: performance.now() - started } };
  }

  return { schema, sources, run };
}

export type Engine = ReturnType<typeof createEngine>;
