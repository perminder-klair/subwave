#!/usr/bin/env python3
"""web/scripts/verify-schedule-layout.py

Evidence that the schedule page fits a full week: all seven days inside the
page, show names readable, the board opening on the hour on air with the page
left at the top, the day names staying put, and the shelf on one line.

Usage: python3 web/scripts/verify-schedule-layout.py [screenshot-dir]

STACK. A web dev server only (default http://localhost:7793, set
SUBWAVE_VERIFY_WEB). Every controller request (SUBWAVE_VERIFY_API, default
http://localhost:7791) is answered from a fixture in the browser, so no station
state is read or written.

The fixture is a fully booked week of seventeen shows, on a Friday at 18:45.
"""
import base64, json, os, sys
from datetime import datetime, timezone
from playwright.sync_api import sync_playwright

WEB = os.environ.get("SUBWAVE_VERIFY_WEB", "http://localhost:7793")
API = os.environ.get("SUBWAVE_VERIFY_API", "http://localhost:7791")
AUTH = base64.b64encode(os.environ.get("SUBWAVE_VERIFY_AUTH", "test:test").encode()).decode()
SHOTS = sys.argv[1] if len(sys.argv) > 1 else None
NOW = datetime(2026, 12, 25, 13, 15, 21, tzinfo=timezone.utc)  # Friday 18:45 in Kolkata

NAMES = ["Vera After Dark", "Wake Up Bell", "Slow Cuts at Low Tide", "The Wide Road",
         "Mira's Silver Hour", "Late Transmission", "Salt & Smoke", "Shelf Diggers",
         "Amber Hours", "Sunday Quiet Kettle", "Early Light", "The Late Lunch",
         "Corner Service", "Desk Work", "Grey Hour", "Night Ferry", "Drum & Brass"]
WEEKDAY = [0, 5, 10, 1, 11, 2, 12, 13, 3, 4, 14, 15]
DAYS = {d: list(WEEKDAY) for d in range(7)}
DAYS[5][11] = DAYS[6][11] = 16
DAYS[6][5], DAYS[6][6], DAYS[6][7] = 6, 7, 8
DAYS[0][6], DAYS[0][7] = 9, 7
week = {str(d): [f"s{DAYS[d][h // 2]}" for h in range(24)] for d in range(7)}
settings = {"values": {
    "shows": [{"id": f"s{i}", "name": n, "personaId": "p", "moods": ["evening"], "energies": []}
              for i, n in enumerate(NAMES)],
    "schedule": week, "personas": [{"id": "p", "name": "Verify DJ"}],
    "timezone": "Asia/Kolkata", "locale": "en-GB"}, "serverTimezone": "Asia/Kolkata"}
fails = []


def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + ((" — " + str(detail)) if detail != "" else ""), flush=True)
    if not ok:
        fails.append(name)


def fixture(route):
    path = route.request.url.removeprefix(API).split("?")[0]
    body = {"/settings": settings, "/schedule": {"schedule": week, "override": None},
            "/themes": {"themes": [], "active": None, "activeSource": None,
                        "stationDefault": None, "activeShow": None}}.get(path)
    route.fulfill(status=200 if body else 404, content_type="application/json",
                  body=json.dumps(body or {"error": "not in this fixture"}))


MEASURE = """() => {
  const view = document.querySelector('[data-schedule-run]').closest('[data-radix-scroll-area-viewport]');
  const v = view.getBoundingClientRect();
  const folds = [...document.querySelectorAll('button[aria-label$=" out of the way"]')];
  const cols = folds.map(b => b.parentElement.parentElement.getBoundingClientRect());
  const names = [...document.querySelectorAll('[data-schedule-run] > span:first-child')];
  const tag = document.querySelector('[data-schedule-now="tag"]').getBoundingClientRect();
  const line = document.querySelector('[data-schedule-now="line"]').getBoundingClientRect();
  const card = document.querySelector('[data-schedule-run]').getBoundingClientRect();
  const pills = [...document.querySelectorAll('[data-pill] > button')].filter(b => b.offsetWidth);
  return {
    days: cols.length, overflowX: view.scrollWidth - view.clientWidth,
    rightGap: innerWidth - Math.max(...cols.map(c => c.right)),
    gaps: cols.slice(1).map((c, i) => Math.round(c.left - cols[i].right)),
    cut: [...new Set(names.filter(n => n.scrollHeight > n.clientHeight + 1 || n.scrollWidth > n.clientWidth + 1)
      .map(n => n.textContent))],
    headClash: folds.filter(b => { const day = b.parentElement.querySelector('button > span:nth-child(2)').getBoundingClientRect();
      const f = b.getBoundingClientRect(); return f.width && day.right > f.left; }).length,
    headTop: folds[0].parentElement.getBoundingClientRect().top - v.top,
    boardTop: v.top, boardH: v.height, scrollTop: view.scrollTop, scrolls: view.scrollHeight - view.clientHeight,
    tagOff: Math.abs((tag.top + tag.bottom) / 2 - (line.top + line.bottom) / 2),
    tagLeftOfCards: tag.right <= card.left, lineInView: line.top > v.top && line.bottom < Math.min(v.bottom, innerHeight),
    pageY: scrollY, shelfRows: new Set(pills.map(p => Math.round(p.getBoundingClientRect().top))).size,
    shelfShown: pills.length,
  };
}"""

with sync_playwright() as p:
    browser = p.chromium.launch()
    # Every size loads at once in the one browser; each is then measured in turn.
    pages = []
    for width, height in ((975, 1040), (1440, 1000), (1920, 1080), (820, 1180), (390, 844)):
        pg = browser.new_page(viewport={"width": width, "height": height}, timezone_id="UTC")
        errors = []
        pg.on("pageerror", lambda e, errors=errors: errors.append(str(e)))
        pg.clock.set_fixed_time(NOW)
        pg.add_init_script(f"localStorage.setItem('subwave_admin_auth','{AUTH}')")
        pg.route(API + "/**", fixture)
        pg.goto(f"{WEB}/admin/shows/schedule", wait_until="commit", timeout=60_000)
        pages.append((width, pg, errors))
    for width, pg, errors in pages:
        pg.locator("[data-schedule-run]").first.wait_for(timeout=60_000)
        pg.evaluate("document.fonts.ready")
        pg.wait_for_timeout(500)
        m = pg.evaluate(MEASURE)
        at = f"{width}px: "
        check(at + "the clock tag is level with the now line and covers no card",
              m["tagOff"] <= 1.5 and m["tagLeftOfCards"], m["tagOff"])
        check(at + "the gap between days is the same all week", len(set(m["gaps"])) == 1, m["gaps"])
        check(at + "no show name is cut", not m["cut"], m["cut"])
        check(at + "no day name runs under its fold button", not m["headClash"], m["headClash"])
        check(at + "the page opens at the top", m["pageY"] == 0, m["pageY"])
        if width >= 640:
            check(at + "seven days fit inside the page",
                  m["days"] == 7 and m["overflowX"] <= 0 and m["rightGap"] >= 20,
                  f"overflow {m['overflowX']}, right gap {m['rightGap']:.0f}")
            check(at + "the hour on air is on screen", m["lineInView"],
                  f"board top {m['boardTop']:.0f} height {m['boardH']:.0f} scrolled {m['scrollTop']:.0f}/{m['scrolls']}")
            check(at + "the day names stay at the board's top", abs(m["headTop"]) <= 1 or not m["scrollTop"], m["headTop"])
            check(at + "the shelf is one line", m["shelfRows"] == 1, f"{m['shelfShown']} of 17 shown")
        check(at + "no page errors", not errors, errors[:2] or "")
        if SHOTS:
            pg.screenshot(path=f"{SHOTS}/schedule-{width}.png")
        if width == 1440:
            pg.locator('[data-schedule-run="3:16"]').hover()
            pg.wait_for_timeout(200)
            if SHOTS:
                pg.screenshot(path=f"{SHOTS}/schedule-hover.png", clip={"x": 580, "y": 560, "width": 520, "height": 300})
            pg.get_by_role("button", name="Help").click()
            check("the help opens", pg.get_by_text("Nothing changes on air until you save").is_visible())
            days = pg.locator('button[aria-label="Monday"], button[aria-label="Friday"]')
            days.nth(0).click()
            days.nth(1).click()
            check("an order moves from Friday to Monday with the day buttons",
                  pg.get_by_text("Monday 18:00 → 20:00").is_visible())
        if width == 390:
            pg.get_by_role("button", name="Now", exact=True).click()
            pg.wait_for_timeout(1500)
            seen = pg.evaluate("""() => { const b = document.querySelector('[data-schedule-now="line"]').getBoundingClientRect();
              return b.top > 0 && b.bottom < innerHeight && b.left >= 0 && b.right <= innerWidth + 1; }""")
            check("390px: Now brings today's line on screen", seen)
        pg.close()
    browser.close()
sys.exit(1 if fails else 0)
