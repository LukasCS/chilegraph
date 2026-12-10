# ChileGraph

One GraphQL API over three public feeds about Chile: earthquakes (USGS), weather (Open-Meteo) and
public holidays (Nager.Date). Ask across all three in one request, or subscribe and get each new
quake as it is reported.

**Try it: https://lukascs.github.io/chilegraph/**

![The page: a map of Chile drawn from one GraphQL request, and the explorer](docs/page.png)

The published page has no server. The GraphQL engine runs in your browser tab and asks the three
feeds itself. The same engine, unchanged, also runs behind a Node HTTP server (`npm start`) with
subscriptions as server-sent events.

## What you can ask

```graphql
query City($city: ID!) {
  city(id: $city) {                       # a list of 15 cities in this API
    name
    weather { temperatureC summary }      # Open-Meteo
    quakes(first: 3, withinKm: 400) {     # USGS, joined by distance
      km
      quake { magnitude place minutesAgo holiday { localName } }   # Nager.Date, joined by Chilean date
    }
  }
  nextHoliday { localName date daysAway }
}
```

```graphql
subscription {
  quakes(replayHours: 48) { replayed quake { magnitude place nearest { km city { name } } } }
}
```

The page has seven ready requests, a box for your own, and three switches that turn a feed off so
you can see what a partial answer looks like.

## What is in it

- **A schema written first** (`src/schema.ts`): cursor paging (`edges`, `pageInfo`, `totalCount`),
  arguments with defaults, descriptions on every type. The schema browser on the page is drawn
  from an introspection query, not from the file.
- **Fields that cross feeds.** `Quake.nearest` and `City.quakes` join quakes to cities by
  great-circle distance. `Quake.holiday` joins a quake to the holiday calendar by its date in
  Chile, not in UTC.
- **Batching.** Fifteen `City.weather` resolvers become one request to Open-Meteo. The loader that
  does it is 40 lines (`src/loader.ts`), the idea behind DataLoader written out.
- **One request per feed, shared.** Every resolver that needs quakes in one operation, and every
  operation within a minute, uses the same answer. Each feed has its own keeping time: quakes
  60 seconds, weather 10 minutes, holidays a day.
- **Partial answers.** A feed that fails makes only its own fields `null`, each with an error that
  carries `extensions.code = "UPSTREAM_FAILED"` and the feed's name. Everything else is answered.
- **A cost limit checked before anything runs.** Every field costs 1 and a list multiplies what is
  under it by its `first`. Above 3000, or deeper than 9 levels, the request is refused and no feed
  is asked. The example "Too expensive" would cost 60,901.
- **Subscriptions.** `quakes` replays the last hours oldest first, then polls and sends each new
  quake once. `weather` sends a reading when it changes. In the tab they are async iterators; over
  HTTP they are server-sent events that stop the moment the client hangs up.
- **It shows its work.** Every answer carries `extensions`: cost, depth, how many resolvers ran,
  and each real request to a feed with its time. The page prints them under "What it cost".

![The live feed replaying two days of quakes onto the map](docs/live.png)

## How it is built

```
src/schema.ts    the schema as SDL
src/engine.ts    resolvers, the cost measure, the subscription feeds, run()
src/sources.ts   the three feeds: one place that fetches, keeps and logs
src/loader.ts    batching
src/cities.ts    fifteen cities and the distance formula
src/server.ts    GraphQL over HTTP and server-sent events, on Node's http module
src/recorded.ts  answers recorded from the real feeds on 2026-12-10, for tests
web/             the page: map, explorer, schema browser (TypeScript, no framework)
```

The only runtime dependency is `graphql` (graphql-js 17). The server has no framework.

## Decisions

- **The engine does not know where it runs.** It gets a `fetch` and a clock from outside. That is
  what lets the tab, the server and the tests use the same code, and what makes a subscription
  testable in 100 ms with a clock the test moves by hand.
- **Feeds are fetched whole and filtered in memory.** Thirty days of quakes around Chile are a few
  dozen events, so one request serves every filter and page. With a large feed I would push the
  filters upstream.
- **Cursors are a position, not a row.** A cursor holds a time and an id. If that quake leaves the
  feed, the next page still starts at the right place.
- **Fields from a feed are nullable on purpose**, so one feed that is down cannot blank the whole
  answer.
- **Relative times come from the API** (`minutesAgo`, `daysAway`), so the page and a recorded test
  agree on what "now" is.

## Run it

```
npm ci
npm test           # 15 tests against the recorded feeds
npm run build      # site/
npm start          # http://127.0.0.1:4015 with the live feeds; add -- --recorded for recorded data
```

```
curl -s http://127.0.0.1:4015/graphql -H "content-type: application/json" \
  -d '{"query":"{ nextHoliday { localName date daysAway } }"}'
curl -N http://127.0.0.1:4015/graphql -H "content-type: application/json" -H "accept: text/event-stream" \
  -d '{"query":"subscription { quakes(replayHours: 48) { replayed quake { magnitude place } } }"}'
```

## How it was checked

- `npm test`: 15 tests. Paging visits every quake exactly once; fifteen cities cost one weather
  request and the next query none; many resolvers share one quake request; a failed feed costs
  only its fields; a greedy request is refused with zero requests made; a subscription replays in
  order and then delivers a new quake once; the HTTP server streams events until the client
  leaves.
- `tools/see_it_run.py` uses the page in Chrome: 20 checks with the engine in the tab, 18 against
  the Node server, 2 with the tab on the live feeds, and one that the server it started is gone:
  41 of 41. The published page is checked with the same script.
- Tests and build also pass in a `node:24-slim` container, the version GitHub Actions uses.
- The page was scanned with my [a11y-sheriff](https://github.com/LukasCS/a11y-sheriff): it found
  three checkboxes of 18 pixels, now 24; 0 offenders after that.

## Limits

- The earthquake box is a rectangle around Chile, so quakes in western Argentina, Bolivia and
  southern Peru are included. `nearest.km` tells how far each one is.
- The feed is asked for magnitude 2.5 and up, but for this region the USGS lists few quakes below
  magnitude 4: in the 30 days recorded for the tests the smallest of 57 was 3.9. The Chilean
  seismological centre lists more and smaller ones; this project does not read it.
- A new quake reaches a subscriber within about two minutes of appearing in the feed: the feed is
  polled every minute and USGS lets its answers be cached for a minute.
- The outline of Chile on the map is 39 corners placed by hand. Islands are missing.
- In tab mode every visitor asks the feeds from their own browser. That is fine for a demo and
  wrong for a real service, where the server version would sit in front.
- Weather is the current reading for the city centre from a forecast model, not a station.

## Data

Earthquakes: [USGS Earthquake Catalog](https://earthquake.usgs.gov/fdsnws/event/1/), public
domain. Weather: [Open-Meteo](https://open-meteo.com/), CC BY 4.0. Holidays:
[Nager.Date](https://date.nager.at/), MIT.
