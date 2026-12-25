#!/usr/bin/env python3
"""web/scripts/verify-schedule-undo.py

Evidence that undo, redo and Copy a day change the schedule the way they say:
by button and by key, after a save, never in the middle of a drag, and without
losing an edit made while a save is on its way.

Usage: python3 web/scripts/verify-schedule-undo.py [screenshot-dir]

STACK. A web dev server only (default http://localhost:7793, set
SUBWAVE_VERIFY_WEB). Every controller request (SUBWAVE_VERIFY_API, default
http://localhost:7791) is answered from a fixture in the browser, saves
included, so no station state is read or written.
"""
import base64, json, os, sys
from datetime import datetime, timezone
from playwright.sync_api import sync_playwright

WEB = os.environ.get("SUBWAVE_VERIFY_WEB", "http://localhost:7793")
API = os.environ.get("SUBWAVE_VERIFY_API", "http://localhost:7791")
AUTH = base64.b64encode(os.environ.get("SUBWAVE_VERIFY_AUTH", "test:test").encode()).decode()
SHOTS = sys.argv[1] if len(sys.argv) > 1 else None

week = {str(d): [None] * 24 for d in range(7)}
week["1"][2:4] = ["alpha"] * 2
week["1"][6:9] = ["bravo"] * 3
week["2"][10] = "alpha"
settings = {"values": {
    "shows": [{"id": i, "name": i.title(), "personaId": "p", "moods": [], "energies": []} for i in ("alpha", "bravo")],
    "schedule": week, "personas": [{"id": "p", "name": "Verify DJ"}], "timezone": "UTC", "locale": "en-GB"},
    "serverTimezone": "UTC"}
fails, saves, held = [], [], []
hold = False


def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + ((" — " + str(detail)) if detail != "" else ""), flush=True)
    if not ok:
        fails.append(name)


def fixture(route):
    path, req = route.request.url.removeprefix(API).split("?")[0], route.request
    if path == "/schedule" and req.method == "PUT":
        sent = json.loads(req.post_data)["schedule"]
        saves.append(sent)
        if hold:
            held.append((route, sent))
            return
        body = {"schedule": sent, "dropped": 0}
    else:
        body = {"/settings": settings, "/schedule": {"schedule": week, "override": None},
                "/themes": {"themes": [], "active": None, "activeSource": None,
                            "stationDefault": None, "activeShow": None}}.get(path)
    route.fulfill(status=200 if body else 404, content_type="application/json",
                  body=json.dumps(body or {"error": "not in this fixture"}))


def open_page(browser, width, height):
    pg = browser.new_page(viewport={"width": width, "height": height}, timezone_id="UTC")
    pg.clock.set_fixed_time(datetime(2026, 10, 14, 0, 30, tzinfo=timezone.utc))
    pg.add_init_script(f"localStorage.setItem('subwave_admin_auth','{AUTH}')")
    pg.route(API + "/**", fixture)
    pg.goto(f"{WEB}/admin/shows/schedule", wait_until="domcontentloaded", timeout=60_000)
    pg.locator("[data-schedule-run]").first.wait_for(timeout=60_000)
    return pg


def runs(pg):
    pg.wait_for_timeout(120)
    return sorted(pg.locator("[data-schedule-run]").evaluate_all(
        "els => els.map(e => e.dataset.scheduleRun + ' ' + e.title.split(' — ')[0])"))


with sync_playwright() as p:
    browser = p.chromium.launch()
    pg = open_page(browser, 1440, 1000)
    errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    undo, redo = (pg.get_by_role("button", name=n, exact=True) for n in ("Undo", "Redo"))
    start = runs(pg)
    check("nothing to undo or redo on arrival", undo.is_disabled() and redo.is_disabled())

    # Remove, by button.
    pg.locator('[data-schedule-run="1:2"]').hover()
    pg.get_by_role("button", name="Take “Alpha” off the air").first.click()
    removed = runs(pg)
    check("undo names the edit", "“Alpha” off Monday 02:00 – 04:00" in (undo.get_attribute("title") or ""), undo.get_attribute("title"))
    undo.click()
    check("undo puts a removed show back", removed != start and runs(pg) == start)
    # The bar slides away, so give it a moment to go.
    pg.wait_for_timeout(700)
    check("undone to the saved week, there is nothing to save",
          pg.get_by_text("unsaved edit").count() == 0 and pg.get_by_role("button", name="Save the week").first.is_disabled())
    redo.click()
    check("redo removes it again", runs(pg) == removed)
    pg.keyboard.press("Control+z")
    check("Ctrl+Z undoes", runs(pg) == start)
    pg.keyboard.press("Control+Shift+z")
    check("Ctrl+Shift+Z redoes", runs(pg) == removed)
    pg.keyboard.press("Meta+z")
    check("⌘Z undoes", runs(pg) == start)
    pg.keyboard.press("Control+y")
    check("Ctrl+Y redoes", runs(pg) == removed)
    pg.keyboard.press("Control+z")

    # Mid-drag, undo waits.
    pg.locator('[data-schedule-run="1:6"]').focus()
    pg.keyboard.press("ArrowDown")
    nudged = runs(pg)
    card = pg.locator('[data-schedule-run="1:7"]')
    card.hover()
    box = card.locator("xpath=..").locator("[data-schedule-drag-handle]").bounding_box()
    x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    pg.mouse.move(x, y)
    pg.mouse.down()
    for i in range(1, 9):
        pg.mouse.move(x, y + i * 13)
        pg.wait_for_timeout(15)
    pg.keyboard.press("Control+z")
    pg.mouse.up()
    dragged = runs(pg)
    check("Ctrl+Z during a drag is ignored and the drag lands", dragged not in (start, nudged), dragged)
    pg.keyboard.press("Control+z")
    check("the drag is one step", runs(pg) == nudged)
    pg.keyboard.press("Control+z")
    check("and the nudge before it another", runs(pg) == start)

    # In a text field the keys are the browser's.
    pg.keyboard.press("Control+Shift+z")
    pg.keyboard.press("Control+k")
    field = pg.locator("input:focus")
    if field.count():
        field.type("abc")
        pg.keyboard.press("Control+z")
        check("Ctrl+Z in a text field leaves the week alone", runs(pg) == nudged)
        pg.keyboard.press("Escape")
        pg.wait_for_timeout(300)
    else:
        check("a text field to test in", False)
    pg.keyboard.press("Control+z")

    # Copy a day.
    pg.get_by_role("button", name="Copy a day").click()
    form = pg.locator("div", has=pg.get_by_role("button", name="Day to copy")).last
    form.get_by_role("button", name="Day to copy").click()
    pg.get_by_role("menuitem", name="Monday").click()
    pg.get_by_role("menu").wait_for(state="detached")
    check("the copied day can't be its own target", form.get_by_role("button", name="Monday", exact=True).last.is_disabled())
    check("nothing chosen, nothing to copy", form.get_by_role("button", name="Copy day").is_disabled())
    form.get_by_role("button", name="Weekdays").click()
    # Tuesday changes 6 hours (5 gained, its own one silenced), Wed to Fri 5 each.
    check("it says what it will change first", form.get_by_text("Changes 21 hours").count() == 1, form.inner_text().replace("\n", " "))
    if SHOTS:
        pg.screenshot(path=f"{SHOTS}/copy-day-1440.png")
    form.get_by_role("button", name="Copy day").click()
    copied = runs(pg)
    want = {f"{d}:{s}" for d in range(1, 6) for s in (2, 6)}
    check("Tuesday to Friday match Monday, silence included", {r.split()[0] for r in copied} == want, copied)
    check("the form closes", pg.get_by_role("button", name="Day to copy").count() == 0)

    # Save, then undo past it and save again.
    pg.keyboard.press("Control+s")
    pg.get_by_text("Week saved").first.wait_for()
    check("the save carries the copied days", all(saves[-1][str(d)] == week["1"] for d in range(1, 6)))
    undo.click()
    check("a saved copy can still be undone in one step", runs(pg) == start)
    pg.keyboard.press("Control+s")
    pg.wait_for_timeout(400)
    check("and saving again sends the week from before", saves[-1] == week, len(saves))

    # An edit while a save is on its way.
    pg.locator('[data-schedule-run="2:10"]').focus()
    pg.keyboard.press("ArrowDown")
    hold = True
    pg.keyboard.press("Control+s")
    pg.wait_for_timeout(200)
    pg.keyboard.press("ArrowDown")
    late = runs(pg)
    for route, sent in held:
        route.fulfill(status=200, content_type="application/json", body=json.dumps({"schedule": sent, "dropped": 0}))
    hold = False
    pg.wait_for_timeout(400)
    check("an edit made while a save is in flight stays, unsaved",
          runs(pg) == late and pg.get_by_text("unsaved edit").count() > 0, late)

    # Discarding is an edit like any other, and says the week is as saved.
    pg.get_by_role("button", name="Discard").first.click()
    pg.wait_for_timeout(700)
    check("discard says the week is as saved", pg.get_by_text("Edits discarded — the week is as saved.").count() == 1)
    pg.keyboard.press("Control+z")
    check("and can be undone", runs(pg) == late)
    check("no page errors", not errors, errors[:2] or "")
    pg.close()

    for width, height in ((390, 844), (820, 1180), (975, 1040)):
        pg = open_page(browser, width, height)
        pg.get_by_role("button", name="Copy a day").click()
        pg.wait_for_timeout(300)
        out = pg.evaluate("""() => ['Undo','Redo'].map(n => document.querySelector(`button[aria-label="${n}"]`))
          .concat([...document.querySelectorAll('button')].filter(b => /^(Now|Help|Copy a day|Copy day|Cancel)$/.test(b.textContent.trim())))
          .filter(b => { const r = b.getBoundingClientRect(); return !r.width || r.left < 0 || r.right > innerWidth - 10; })
          .map(b => b.textContent || b.ariaLabel)""")
        check(f"{width}px: the toolbar and the copy form stay on the page", not out, out or "")
        if SHOTS:
            pg.screenshot(path=f"{SHOTS}/copy-day-{width}.png")
        pg.close()
    browser.close()
sys.exit(1 if fails else 0)
