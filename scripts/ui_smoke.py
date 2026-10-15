"""End-to-end browser check for Lumen.
Requires: pip install playwright && playwright install chromium. Server must be running.
Usage: python3 scripts/ui_smoke.py [base_url] [screenshot_dir]
"""
import sys, re
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:3000"
OUT = sys.argv[2] if len(sys.argv) > 2 else "/tmp/shots"
SAMPLE = "samples/sample-cell-biology.pdf"
errors, broken = [], []

# only links a user can actually click (not covered by another element, e.g. the back of a flashcard)
HITTABLE = """els => els.filter(e => { const r = e.getBoundingClientRect(); if (!r.width) return false;
  e.scrollIntoView({block:'center'}); const q = e.getBoundingClientRect();
  const t = document.elementFromPoint(q.x + q.width/2, q.y + q.height/2); return t && (t === e || e.contains(t)); })
  .map(e => e.getAttribute('href'))"""

def not_found(pg):
    return pg.locator("text=This page doesn’t exist").count() > 0 or pg.locator("text=Deck not found").count() > 0

with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={"width": 1400, "height": 900})
    pg.on("console", lambda m: m.type == "error" and errors.append(m.text))
    pg.on("pageerror", lambda e: errors.append(str(e)))

    # 1. sample deck from the welcome screen (or reuse an existing deck)
    pg.goto(BASE + "/"); pg.wait_for_timeout(800)
    if pg.locator("text=Try it with a sample chapter").count():
        pg.screenshot(path=f"{OUT}/00-welcome.png")
        pg.locator("text=Try it with a sample chapter").click()
        pg.wait_for_url(re.compile(r".*/deck/\d+$"))
    else:
        pg.locator("a[href^='/deck/']").first.click(); pg.wait_for_url(re.compile(r".*/deck/\d+$"))
    deck = int(re.search(r"/deck/(\d+)", pg.url).group(1))
    D = f"{BASE}/deck/{deck}"
    pg.wait_for_selector("text=Concepts"); pg.wait_for_function("!document.body.innerText.includes('Preparing your deck')", timeout=60000)
    pg.reload(); pg.wait_for_selector("text=Concepts"); pg.wait_for_timeout(500)
    pg.screenshot(path=f"{OUT}/01-overview.png", full_page=True)

    # 2. crawl: click every internal link on each main page, assert no 404
    for start in ["/", f"/deck/{deck}", f"/deck/{deck}/cards", f"/deck/{deck}/tests", f"/deck/{deck}/sources", f"/deck/{deck}/guide", "/cutter", "/settings"]:
        pg.goto(BASE + start); pg.wait_for_timeout(700)
        hrefs = sorted(set(pg.eval_on_selector_all("a[href^='/']", HITTABLE)))
        for h in hrefs:
            if "download" in h or h.startswith("/api/"): continue
            pg.goto(BASE + start); pg.wait_for_timeout(250)
            loc = pg.locator(f"a[href='{h}']").first
            if not loc.is_visible(): continue
            loc.click(timeout=5000); pg.wait_for_timeout(450)
            if not_found(pg): broken.append(f"{start} -> {h}")
    print("links checked; broken:", broken)

    # 3. practice
    pg.goto(D + "/practice"); pg.wait_for_selector("text=Check answer")
    for i in range(3):
        if pg.locator("textarea[data-autofocus]").count(): pg.locator("textarea[data-autofocus]").fill("mitochondria")
        else: pg.keyboard.press("1")
        pg.keyboard.press("Enter"); pg.wait_for_selector("text=Next question"); pg.wait_for_timeout(600)
        assert pg.locator("text=Next question").count() == 1, "feedback vanished"
        if i == 0: pg.screenshot(path=f"{OUT}/02-practice.png", full_page=True)
        pg.keyboard.press("Enter"); pg.wait_for_selector("text=Check answer")
    pg.screenshot(path=f"{OUT}/02b-question.png")
    print("practice ok")

    # 4. flashcards
    pg.goto(D + "/cards"); pg.wait_for_selector("text=Show answer"); pg.screenshot(path=f"{OUT}/03-card-front.png")
    pg.keyboard.press("Space"); pg.wait_for_timeout(700); pg.screenshot(path=f"{OUT}/03b-card-back.png")
    pg.keyboard.press("3"); pg.wait_for_timeout(400)
    pg.get_by_role("button", name="All cards").click(); pg.wait_for_timeout(500); pg.screenshot(path=f"{OUT}/04-browse.png")
    pg.get_by_role("button", name="Match").click(); pg.wait_for_timeout(900); pg.screenshot(path=f"{OUT}/05-match.png")
    print("cards ok")

    # 5. cut inside the deck -> only the cut file is shown
    pg.goto(D + "/sources"); pg.wait_for_selector("text=Add sources"); pg.wait_for_timeout(400); pg.screenshot(path=f"{OUT}/06-sources.png")
    pg.locator("a:text-is('Open')").first.click(); pg.wait_for_selector("canvas"); pg.wait_for_timeout(1200); pg.screenshot(path=f"{OUT}/07-reader.png")
    pg.get_by_role("button", name="Cut pages").click(); pg.wait_for_selector("text=From page"); pg.wait_for_timeout(1200)
    pg.get_by_label("From page").fill("3"); pg.get_by_label("To page").fill("5"); pg.wait_for_timeout(500)
    pg.screenshot(path=f"{OUT}/08-cutter.png")
    pg.locator("button:has-text('Cut and open')").click()
    pg.wait_for_url(re.compile(r".*/sources/\d+\?fresh=1")); pg.wait_for_selector("text=Cut complete."); pg.wait_for_timeout(1500)
    n = pg.locator("[data-page]").count(); print("pages after cut:", n); assert n == 3, n
    pg.screenshot(path=f"{OUT}/09-cut-result.png")
    pg.get_by_role("button", name="Cut pages").click(); pg.wait_for_selector("text=From page"); pg.wait_for_timeout(400)
    pg.get_by_label("To page").fill("9"); assert pg.locator("text=This PDF has 3 pages").count() == 1
    print("deck cut ok")

    # 6. standalone cutter
    pg.goto(BASE + "/cutter"); pg.wait_for_selector("text=Drop a PDF here")
    pg.screenshot(path=f"{OUT}/10-cutter-empty.png")
    pg.set_input_files("input[type=file]", SAMPLE); pg.wait_for_selector("text=From page"); pg.wait_for_timeout(1500)
    pg.locator("button[aria-pressed]").nth(1).click(); pg.locator("button[aria-pressed]").nth(4).click(); pg.wait_for_timeout(300)
    print("click-select:", pg.locator("text=Keeping").inner_text())
    # drag the end handle to the far right
    h = pg.locator("[aria-label='End page']").bounding_box(); tr = pg.locator("[aria-label='Start page']").locator("xpath=..").bounding_box()
    pg.mouse.move(h["x"] + h["width"]/2, h["y"] + h["height"]/2); pg.mouse.down(); pg.mouse.move(tr["x"] + tr["width"] + 20, h["y"]); pg.mouse.up(); pg.wait_for_timeout(200)
    print("after drag:", pg.get_by_label("From page").input_value(), "-", pg.get_by_label("To page").input_value())
    pg.screenshot(path=f"{OUT}/11-cutter-standalone.png")
    pg.locator("button:has-text('Cut and open')").click(); pg.wait_for_selector("text=Cut complete."); pg.wait_for_timeout(1200)
    n = pg.locator("[data-page]").count(); print("standalone pages:", n); assert n == 7, n
    pg.screenshot(path=f"{OUT}/12-cutter-result.png")

    # 7. test
    pg.goto(D + "/tests"); pg.wait_for_selector("text=Start test"); pg.screenshot(path=f"{OUT}/13-tests.png")
    pg.get_by_role("button", name="Start test").click(); pg.wait_for_url(re.compile(r".*/tests/\d+")); pg.wait_for_selector("text=answered")
    pg.locator("button:has-text('True')").first.click()
    pg.locator("button:has-text('Submit test')").click()
    # unanswered questions -> in-app "Submit anyway?" dialog (native confirm() is blocked in embedded previews)
    pg.get_by_role("dialog").get_by_role("button", name="Submit", exact=True).click()
    pg.wait_for_selector("text=Score"); pg.wait_for_timeout(500)
    pg.screenshot(path=f"{OUT}/14-test-results.png")
    print("test ok")

    # 8. guide
    pg.goto(D + "/guide"); pg.wait_for_selector("text=Generate guide")
    pg.get_by_role("button", name="Generate guide").click(); pg.wait_for_selector("article h1", timeout=60000); pg.wait_for_timeout(400)
    pg.screenshot(path=f"{OUT}/15-guide.png")
    print("guide ok")

    pg.goto(BASE + "/"); pg.wait_for_timeout(600); pg.screenshot(path=f"{OUT}/16-library.png")
    pg.goto(BASE + "/new"); pg.wait_for_selector("text=Sources"); pg.set_input_files("input[type=file]", SAMPLE); pg.wait_for_selector("text=8 pages"); pg.screenshot(path=f"{OUT}/17-new.png")
    pg.goto(BASE + "/settings"); pg.wait_for_selector("text=AI providers"); pg.screenshot(path=f"{OUT}/18-settings.png")
    pg.goto(BASE + "/deck/1/drill"); pg.wait_for_timeout(500); assert "/practice" in pg.url, pg.url  # legacy URL redirect

    # 9. themes: header menu switches theme, persists across reload, every theme renders without errors
    pg.goto(D); pg.wait_for_selector("text=Concepts")
    pg.get_by_role("button", name="Theme").click(); pg.get_by_role("button", name="Graphite").click(); pg.wait_for_timeout(300)
    assert pg.evaluate("document.documentElement.dataset.theme") == "graphite"
    pg.reload(); pg.wait_for_selector("text=Concepts")
    assert pg.evaluate("[document.documentElement.dataset.mode, document.documentElement.dataset.theme]") == ["dark", "graphite"]
    for t in ["gray", "midnight", "espresso", "forest", "snow", "sepia", "paper"]:
        pg.goto(BASE + "/settings"); pg.get_by_role("button", name=f"{t.capitalize()} theme").click(); pg.wait_for_timeout(150)
        assert pg.evaluate("document.documentElement.dataset.theme") == t, t
        pg.goto(D + "/practice"); pg.wait_for_selector("text=Check answer"); pg.screenshot(path=f"{OUT}/21-theme-{t}.png")
    pg.goto(BASE + "/settings"); pg.get_by_role("button", name="Paper theme").click()
    print("themes ok")

    m = b.new_page(viewport={"width": 390, "height": 844})
    m.goto(D + "/practice"); m.wait_for_timeout(1500); m.screenshot(path=f"{OUT}/19-mobile.png")
    m.goto(D); m.wait_for_timeout(1000); m.screenshot(path=f"{OUT}/20-mobile-overview.png")
    b.close()

print("console errors:", errors[:10])
assert not broken, broken
print("ALL OK")
