// Answers recorded from the three real feeds on 2026-12-10 live in test/fixtures.
// Tests, the --recorded server and the page's ?recorded mode all read them through this.
export const RECORDED_AT = Date.parse('2026-12-10T12:05:00Z');

/** Which recorded file answers a feed URL, and how to cut it to what the URL asked for. */
export function recordedFor(url: string): { name: string; pick: (value: any) => unknown } {
  if (url.includes('usgs.gov')) return { name: 'quakes.json', pick: (value) => value };
  if (url.includes('open-meteo')) {
    const count = new URL(url).searchParams.get('latitude')!.split(',').length;
    return { name: 'weather.json', pick: (value) => (count === 1 ? value[0] : value.slice(0, count)) };
  }
  return { name: `holidays-${/(\d{4})\/CL/.exec(url)?.[1]}.json`, pick: (value) => value };
}
