// The schema, written first and by hand. Descriptions here are what a client sees in the page's schema browser.
export const SDL = /* GraphQL */ `
"A moment in UTC, ISO 8601, for example 2026-12-10T12:00:00.000Z."
scalar DateTime

"A calendar date in Chile, YYYY-MM-DD."
scalar Date

type Query {
  """
  Earthquakes of the last 30 days in and around Chile, newest first. The feed is asked for
  magnitude 2.5 and up; for this region the USGS lists few below 4.
  Paged with a cursor: ask for first N, then pass pageInfo.endCursor as after.
  """
  quakes(
    first: Int = 20
    after: String
    minMagnitude: Float = 2.5
    "Only quakes of the last N hours (1 to 720)."
    sinceHours: Int = 720
    "A city id. With it, only quakes within withinKm of that city."
    near: ID
    withinKm: Float = 300
  ): QuakeConnection

  "One quake by its USGS id, if it is among the last 30 days."
  quake(id: ID!): Quake

  "Fifteen cities from north to south. With ids, only those, in the order asked."
  cities(ids: [ID!]): [City!]!

  city(id: ID!): City

  "Public holidays of one year (this year when left out)."
  holidays(year: Int, upcomingOnly: Boolean = false): [Holiday!]

  "The next public holiday, today included."
  nextHoliday: Holiday

  "The three feeds behind this API and whether each answered the last time it was asked."
  sources: [Source!]!
}

type Subscription {
  """
  Every quake once, as the feed reports it. The feed is asked again every minute.
  With replayHours, quakes of the last N hours are sent first, oldest first, marked replayed.
  """
  quakes(minMagnitude: Float = 2.5, replayHours: Int = 0): QuakeEvent!

  "The weather of one city: the current reading at once, then each new reading that differs."
  weather(city: ID!): Weather!
}

type QuakeEvent {
  quake: Quake!
  "True for a quake from the past sent by replayHours, false for one that just arrived."
  replayed: Boolean!
}

type QuakeConnection {
  edges: [QuakeEdge!]!
  pageInfo: PageInfo!
  "How many quakes fit the filters, over all pages."
  totalCount: Int!
}

type QuakeEdge {
  cursor: String!
  node: Quake!
}

type PageInfo {
  hasNextPage: Boolean!
  endCursor: String
}

type Quake {
  id: ID!
  magnitude: Float!
  "Where, in the words of the USGS."
  place: String!
  depthKm: Float
  time: DateTime!
  minutesAgo: Int!
  latitude: Float!
  longitude: Float!
  "The USGS page of this event."
  url: String!
  "True when the USGS flagged the event for a possible tsunami."
  tsunami: Boolean!
  "The closest of the fifteen cities."
  nearest: CityDistance!
  "Cities within withinKm, closest first."
  cities(withinKm: Float = 300): [CityDistance!]!
  "The public holiday on the Chilean date of the quake, if that day was one."
  holiday: Holiday
}

type CityDistance {
  city: City!
  km: Float!
}

type City {
  id: ID!
  name: String!
  region: String!
  latitude: Float!
  longitude: Float!
  "Current weather. All cities of one query are fetched with a single request to Open-Meteo."
  weather: Weather
  "Recent quakes near this city, strongest first."
  quakes(withinKm: Float = 300, sinceHours: Int = 168, minMagnitude: Float = 2.5, first: Int = 5): [NearbyQuake!]
}

type NearbyQuake {
  quake: Quake!
  km: Float!
}

type Weather {
  temperatureC: Float!
  windKmh: Float!
  "WMO weather code."
  code: Int!
  "The code in words, for example Fog."
  summary: String!
  isDay: Boolean!
  observedAt: DateTime!
}

type Holiday {
  date: Date!
  name: String!
  localName: String!
  weekday: String!
  "Days from today in Chile. 0 is today, negative is past."
  daysAway: Int!
}

type Source {
  id: ID!
  name: String!
  home: String!
  license: String!
  "How long an answer of this feed is reused before it is asked again."
  keepSeconds: Int!
  "Null when the feed has not been asked yet."
  ok: Boolean
  lastAsked: DateTime
  error: String
}
`;
