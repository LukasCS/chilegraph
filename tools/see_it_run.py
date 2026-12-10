"""Uses the page in Chrome the way a visitor would.

    python tools/see_it_run.py             builds nothing; needs `npm run build` first. Checks
                                           1. the static page on recorded data (the engine inside the tab)
                                           2. the Node server on recorded data (HTTP and server-sent events)
                                           3. the static page on the live feeds
    python tools/see_it_run.py --offline   skips 3, for places where the public feeds must not decide the result
    python tools/see_it_run.py https://lukascs.github.io/chilegraph/    the published page: 1 and 3

Needs Playwright and an installed Chrome. Takes the pictures in docs/. Exit code 1 when a check fails.
Everything it starts, it stops.
"""
import functools
import http.server
import json
import pathlib
import socket
import subprocess
import sys
import threading
import time
import urllib.request

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
PORT = 4015
RECORDED = 1796904300000  # 2026-12-10T12:05:00Z, the moment the fixtures were recorded
results = []


def check(name, good, detail=""):
    results.append(bool(good))
    print(("ok   " if good else "FAIL ") + name, detail)


def port_free(port):
    with socket.socket() as s:
        return s.connect_ex(("127.0.0.1", port)) != 0


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def recorded_counts():
    quakes = json.loads((ROOT / "test" / "fixtures" / "quakes.json").read_text(encoding="utf-8"))["features"]
    inside = lambda hours, low=2.5: sum(1 for f in quakes if f["properties"]["time"] >= RECORDED - hours * 3600000 and f["properties"]["mag"] >= low)
    return {"week": inside(168), "two_days": inside(48), "strong_three_days": inside(72, 4)}


def run_example(page, name):
    page.click(f"#examples button:text-is('{name}')")


def answer_of(page, needle, timeout=15000):
    page.wait_for_function("n => document.querySelector('#answer').textContent.includes(n)", arg=needle, timeout=timeout)
    return page.inner_text("#answer")


def walk(browser, url, mode, pictures):
    """The same visit on recorded data. mode is 'tab' or 'server'."""
    say = lambda text: f"[{mode}] {text}"
    expect = recorded_counts()
    page = browser.new_page(viewport={"width": 1280, "height": 1000})
    problems = []
    page.on("pageerror", lambda e: problems.append(str(e)))
    page.goto(url)
    page.wait_for_selector("body[data-ready=yes]", timeout=30000)
    where = page.inner_text("#where")
    check(say("the page says where the engine runs"), page.get_attribute("body", "data-transport") == mode
          and ("this browser tab, on data recorded" if mode == "tab" else "a Node server at") in where, where)

    circles = page.locator("#map circle.quake").count()
    check(say("the map shows every quake of the last 7 days and fifteen cities"), circles == expect["week"] and page.locator("#map .city").count() == 15
          and f"{expect['week']} quakes" in page.inner_text("#map-line"), f"{circles} circles, {page.inner_text('#map-line')}")
    check(say("the next holiday comes from the third feed"), "Navidad" in page.inner_text("#holiday") and "in 15 days" in page.inner_text("#holiday"), page.inner_text("#holiday"))
    cost = page.inner_text("#map-cost")
    check(say("the whole map was one request and fifteen cities one weather call"), "It needed 3 feed requests" in cost and "15 cities in one request" in cost, cost)
    check(say("the same quakes are in a table"), page.locator("#table tbody tr").count() == circles)
    tip = page.locator("#map circle.quake title").first.text_content()
    check(say("a circle tells its quake on hover"), tip.startswith("Magnitude ") and " km from " in tip, tip)
    if pictures:
        page.screenshot(path=ROOT / "docs" / "page.png")
        page.locator("section.map").screenshot(path=ROOT / "docs" / "map.png")

    page.click("#run")
    out = json.loads(answer_of(page, '"nextHoliday"'))
    check(say("one request crosses three feeds"), out["data"]["city"]["name"] == "Iquique" and isinstance(out["data"]["city"]["weather"]["temperatureC"], (int, float))
          and out["data"]["nextHoliday"]["date"] == "2026-12-25" and len(out["data"]["city"]["quakes"]) >= 1)
    spent = page.inner_text("#cost")
    check(say("an answer already in memory asks no feed"), "resolvers ran" in spent and "No request to any feed" in spent, spent.replace("\n", " | "))

    run_example(page, "Page with a cursor")
    first = json.loads(answer_of(page, '"endCursor"'))["data"]["quakes"]
    page.fill("#variables", json.dumps({"after": first["pageInfo"]["endCursor"]}))
    page.click("#run")
    page.wait_for_function("c => { const t = document.querySelector('#answer').textContent; return t.includes('endCursor') && !t.includes(c); }", arg=first["edges"][0]["cursor"])
    second = json.loads(page.inner_text("#answer"))["data"]["quakes"]
    check(say("the cursor leads to the next page"), len(first["edges"]) == 3 == len(second["edges"])
          and not {e["cursor"] for e in first["edges"]} & {e["cursor"] for e in second["edges"]})

    run_example(page, "Too expensive")
    refused = answer_of(page, "TOO_EXPENSIVE")
    check(say("a greedy request is refused before it runs"), "Request refused before it ran" in refused and "No feed was asked" in page.inner_text("#cost"), page.inner_text("#cost").replace("\n", " | "))

    if mode == "tab":
        page.check("input[data-source='open-meteo']")
        run_example(page, "15 cities, 1 weather request")
        broken = json.loads(answer_of(page, "UPSTREAM_FAILED"))
        check(say("with the weather feed off, cities still answer and each weather field says why not"), len(broken["data"]["cities"]) == 15
              and all(c["weather"] is None for c in broken["data"]["cities"]) and len(broken["errors"]) == 15 and "no answer" in page.inner_text("#cost"))
        if pictures:
            page.locator("section.explorer").screenshot(path=ROOT / "docs" / "partial.png")
        page.uncheck("input[data-source='open-meteo']")
        page.click("#run")
        page.wait_for_function("(() => { const t = document.querySelector('#answer').textContent; return t.includes('temperatureC') && !t.includes('UPSTREAM_FAILED'); })()")
        healed = json.loads(page.inner_text("#answer"))
        check(say("switched back on, the weather is there again"), all(c["weather"] for c in healed["data"]["cities"]) and "errors" not in healed)

    run_example(page, "Subscription")
    page.wait_for_function("n => Number(document.querySelector('#answer').dataset.events) >= n", arg=expect["strong_three_days"], timeout=20000)
    text = page.inner_text("#answer")
    check(say("a subscription in the explorer streams events"), text.count("# event") == expect["strong_three_days"] and '"replayed": true' in text, f"{expect['strong_three_days']} events")
    page.click("#stop")
    answer_of(page, "# the stream ended")

    page.click("#live")
    page.wait_for_function("n => document.querySelectorAll('#events li').length >= n", arg=expect["two_days"], timeout=30000)
    check(say("the live feed replays the last 48 hours onto the map"), page.locator("#events li").count() == expect["two_days"]
          and page.locator("#map circle.pulse").count() == expect["two_days"] and "so far" in page.inner_text("#live-state"), page.inner_text("#live-state"))
    if pictures:
        page.locator("section.map").screenshot(path=ROOT / "docs" / "live.png")
    page.click("#live")
    check(say("and it can be stopped"), page.inner_text("#live-state") == "Stopped.")

    page.click("#table-box summary")
    page.locator("#table button").first.click()
    one = json.loads(answer_of(page, '"tsunami"'))
    check(say("asking about one quake from the table fills in and runs a request"), isinstance(one["data"]["quake"]["magnitude"], (int, float))
          and "OneQuake" in page.input_value("#query"))

    check(say("the schema is read from the API"), page.locator("#schema details").count() >= 12 and "quakes(first: Int = 20" in page.inner_text("#schema details[open]"))
    if pictures:
        page.locator("section.schema").screenshot(path=ROOT / "docs" / "schema.png")
    page.set_viewport_size({"width": 390, "height": 800})
    check(say("the page fits a phone"), page.evaluate("document.documentElement.scrollWidth <= innerWidth"))
    check(say("no script errors"), not problems, "; ".join(problems))
    page.close()

    dark = browser.new_page(viewport={"width": 1280, "height": 1000}, color_scheme="dark")
    dark.goto(url)
    dark.wait_for_selector("body[data-ready=yes]", timeout=30000)
    check(say("dark mode has its own colours"), dark.evaluate("getComputedStyle(document.body).backgroundColor") == "rgb(15, 18, 22)"
          and dark.evaluate("getComputedStyle(document.querySelector('.quake')).fill") == "rgb(51, 140, 237)")
    if pictures:
        dark.locator("section.map").screenshot(path=ROOT / "docs" / "map-dark.png")
    dark.close()


def live_feeds(browser, url):
    """The page with no recorded data: the tab asks the three public feeds itself."""
    page = browser.new_page(viewport={"width": 1280, "height": 1000})
    page.goto(url)
    page.wait_for_selector("body[data-ready=yes]", timeout=60000)
    cost = page.inner_text("#map-cost")
    check("[live feeds] the tab reaches all three public feeds", "asking the live feeds" in page.inner_text("#where") and "It needed 3 feed requests" in cost
          and page.locator("#map .city").count() == 15 and "Next holiday" in page.inner_text("#holiday")
          and "did not answer" not in page.inner_text("#map-line"), page.inner_text("#map-line"))
    temps = page.locator("#map .city-temp").all_text_contents()
    check("[live feeds] fifteen cities have a temperature", len(temps) == 15 and all(t.endswith("°") for t in temps), " ".join(temps))
    page.close()


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    offline = "--offline" in sys.argv
    live = args[0] if args else None
    static = server = None
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome", headless=True)
            if live:
                walk(browser, live + "?recorded", "tab", pictures=False)
                live_feeds(browser, live)
            else:
                static = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(ROOT / "site")))
                threading.Thread(target=static.serve_forever, daemon=True).start()
                base = f"http://127.0.0.1:{static.server_address[1]}/"
                walk(browser, base + "?recorded", "tab", pictures=True)

                if not port_free(PORT):
                    raise SystemExit(f"port {PORT} is in use; find and stop its owner first")
                server = subprocess.Popen(["node", "src/server.ts", str(PORT), "--recorded"], cwd=ROOT)
                for _ in range(100):
                    try:
                        urllib.request.urlopen(f"http://127.0.0.1:{PORT}/", timeout=1).close()
                        break
                    except OSError:
                        time.sleep(0.1)
                walk(browser, f"http://127.0.0.1:{PORT}/", "server", pictures=False)
                if not offline:
                    live_feeds(browser, base)
            browser.close()
    finally:
        if static:
            static.shutdown()
        if server:
            server.terminate()
            server.wait(timeout=10)
            for _ in range(50):
                if port_free(PORT):
                    break
                time.sleep(0.1)
            check(f"the server this script started is gone (port {PORT} free)", port_free(PORT))
    print(sum(results), "of", len(results))
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
