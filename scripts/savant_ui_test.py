"""
Browser test for Savant Mode (TEST server only: default :3100 with a fresh LUMEN_DATA_DIR).
  python3 scripts/savant_ui_test.py [base] [db] [shots_dir]
Drives the real UI with the keyboard/mouse; reads the answer key from the test DB so it can answer right/wrong on purpose.
"""
import json, os, sqlite3, sys, time, urllib.request
from playwright.sync_api import sync_playwright, expect

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:3100"
DB = sys.argv[2] if len(sys.argv) > 2 else "/tmp/lumen-test/lumen.db"
SHOTS = sys.argv[3] if len(sys.argv) > 3 else "/tmp/savant-shots"
os.makedirs(SHOTS, exist_ok=True)


def api(path, body=None, method=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + "/api" + path, data=data, method=method or ("POST" if body is not None else "GET"), headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.loads(r.read() or b"null")


def key(qid):
    con = sqlite3.connect(DB)
    t, payload = con.execute("SELECT type, payload FROM questions WHERE id = ?", (qid,)).fetchone()
    con.close()
    return t, json.loads(payload)


def ok(cond, msg):
    print(("  ✓ " if cond else "  ✗ ") + msg)
    if not cond:
        raise SystemExit(1)


def answer_in_ui(page, qid, right=True):
    t, p = key(qid)
    L = "abcdefgh"
    if t == "mc":
        i = p["answer"] if right else (p["answer"] + 1) % len(p["options"])
        page.keyboard.press(L[i])
    elif t == "tf":
        v = p["answer"] if right else not p["answer"]
        page.keyboard.press("t" if v else "f")
    elif t == "multi":
        idx = p["answers"] if right else [i for i in range(len(p["options"])) if i not in p["answers"]][:1]
        for i in idx:
            page.keyboard.press(L[i])
    else:
        page.locator("textarea[data-autofocus]").fill(p["answer"] if right else "zzzz")
        page.locator("main h2").first.click()  # blur the textarea so Enter isn't swallowed


deck = api("/sample", {})
deck_id = deck.get("id") or deck["deck"]["id"]
errors = []
with sync_playwright() as pw:
    b = pw.chromium.launch(args=["--disable-gpu", "--no-sandbox", "--disable-dev-shm-usage"])
    page = b.new_page(viewport={"width": 1360, "height": 900}, device_scale_factor=1)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: m.type == "error" and errors.append(m.text))

    page.goto(f"{BASE}/deck/{deck_id}/savant")
    expect(page.get_by_text("One subtopic at a time.")).to_be_visible()
    ok(page.get_by_role("link", name="Savant").first.is_visible(), "Savant tab in the deck nav")
    page.locator('input[aria-label="From page"]').fill("2")
    page.locator('input[aria-label="To page"]').fill("8")
    page.screenshot(path=f"{SHOTS}/01-home.png")
    page.get_by_role("button", name="Find the subtopics").click()
    expect(page.get_by_text("Step 1 · Check the plan")).to_be_visible(timeout=60000)
    cid = int(page.url.rstrip("/").split("/")[-1])
    ok(page.locator("ol li input").count() >= 5, f"outline shows {page.locator('ol li input').count()} subtopics")
    page.screenshot(path=f"{SHOTS}/02-outline.png", full_page=True)

    page.get_by_role("button", name="Start subtopic 1").click()
    expect(page.get_by_text("Guess first.")).to_be_visible(timeout=60000)
    ok(page.get_by_text("Subtopic 1 of").is_visible(), "subtopic header + phase stepper")
    page.screenshot(path=f"{SHOTS}/03-pretest.png")

    # pretest: guess (wrong), see answer, next
    while True:
        st = api(f"/savant/{cid}")["step"]
        if st["kind"] != "pretest":
            break
        answer_in_ui(page, st["item"]["question"]["id"], right=False)
        page.keyboard.press("Enter")
        expect(page.locator("span.font-serif", has_text="Not quite.").or_(page.locator("span.font-serif", has_text="Correct.")).first).to_be_visible()
        if st["index"] == 0:
            page.screenshot(path=f"{SHOTS}/04-pretest-feedback.png")
        page.keyboard.press("Enter")
        time.sleep(0.4)

    expect(page.get_by_role("button", name="Continue").or_(page.get_by_role("button", name="Done reading, now recall it"))).to_be_visible(timeout=10000)
    page.screenshot(path=f"{SHOTS}/05-lesson.png")
    segs = 1
    while page.get_by_role("button", name="Continue").count():
        page.keyboard.press("Enter")
        segs += 1
        time.sleep(0.15)
    ok(segs >= 2, f"lesson is segmented ({segs} segments, Enter to continue)")
    if page.get_by_role("button", name="Write it").count():
        page.get_by_role("button", name="Write it").first.click()
    page.screenshot(path=f"{SHOTS}/06-lesson-full.png", full_page=True)
    page.get_by_role("button", name="Done reading, now recall it").click()

    expect(page.get_by_text("Without looking back")).to_be_visible()
    page.locator("textarea").fill("Cells are the basic unit of life. Prokaryotes have no nucleus.")
    # look back at Guess / Learn from Recall, then return with the typed text intact
    page.get_by_role("navigation", name="Subtopic steps").get_by_role("button", name="Guess", exact=True).click()
    expect(page.get_by_text("Your guesses before the lesson")).to_be_visible(timeout=10000)
    ok(page.get_by_role("navigation", name="Subtopic steps").get_by_role("button", name="Master", exact=True).is_disabled(), "steps ahead stay locked while looking back")
    page.screenshot(path=f"{SHOTS}/07a-lookback-guess.png", full_page=True)
    page.get_by_role("navigation", name="Subtopic steps").get_by_role("button", name="Learn", exact=True).click()
    expect(page.get_by_text("Looking back at Learn.")).to_be_visible()
    page.keyboard.press("Enter")  # live-step shortcuts must be off while looking back
    page.wait_for_timeout(300)
    ok(page.get_by_text("Looking back at Learn.").is_visible(), "Enter doesn't trigger the hidden live step")
    page.screenshot(path=f"{SHOTS}/07b-lookback-learn.png", full_page=True)
    page.get_by_role("button", name="Back to Recall").first.click()
    expect(page.get_by_text("Without looking back")).to_be_visible()
    ok(page.locator("textarea").input_value().startswith("Cells are the basic unit"), "typed recall kept after looking back")
    if page.get_by_role("button", name="Check my recall").count():
        # AI checks the brain dump: score, mistakes, point-by-point holes, focus tip
        page.get_by_role("button", name="Check my recall").click()
        expect(page.get_by_text("You recalled").or_(page.get_by_text("You remembered everything."))).to_be_visible(timeout=30000)
        ok(page.get_by_text("Point by point").is_visible(), "recall check shows the point-by-point holes")
        ok(page.locator(".katex").count() > 0, "recall feedback renders math")
        page.screenshot(path=f"{SHOTS}/07-recall-check.png", full_page=True)
        page.reload()
        expect(page.get_by_text("Point by point")).to_be_visible(timeout=10000)
        ok(True, "recall feedback survives a reload")
    else:
        page.get_by_role("button", name="Compare with the summary").click()
        expect(page.get_by_text("Summary · what you must remember")).to_be_visible()
        page.screenshot(path=f"{SHOTS}/07-recall.png", full_page=True)
    page.get_by_role("button", name="Start the quiz").click()

    # round 1: first answer wrong + sure (confident miss), one right + not sure, rest right
    expect(page.get_by_text("Round 1", exact=True)).to_be_visible(timeout=10000)
    n = 0
    while True:
        st = api(f"/savant/{cid}")["step"]
        if st["kind"] != "question":
            break
        qid = st["item"]["question"]["id"]
        answer_in_ui(page, qid, right=(n != 0))
        if n == 1:
            page.get_by_role("button", name="Check, not sure").click()
            expect(page.get_by_text("Right, but you weren’t sure.")).to_be_visible()
            page.screenshot(path=f"{SHOTS}/09-lucky-guess.png")
        else:
            page.keyboard.press("Enter")
        if n == 0:
            expect(page.get_by_text("Confident miss.")).to_be_visible()
            page.screenshot(path=f"{SHOTS}/08-confident-miss.png", full_page=True)
        n += 1
        time.sleep(0.2)
        page.keyboard.press("Enter")
        time.sleep(0.5)
        if api(f"/savant/{cid}")["step"]["kind"] != "question":
            break

    expect(page.locator("h2", has_text="Round 1:")).to_be_visible(timeout=10000)
    ok(page.get_by_text("Not yet.").is_visible(), "round review after a miss")
    v = api(f"/savant/{cid}")
    ok(v["topics"][1]["status"] == "locked", "subtopic 2 still locked")
    page.screenshot(path=f"{SHOTS}/10-round-review.png", full_page=True)

    # reload mid-flow → resumes on the same screen
    page.reload()
    expect(page.locator("h2", has_text="Round 1:")).to_be_visible(timeout=10000)
    ok(True, "reload resumes on the round review")
    page.get_by_role("button", name="Start round 2").click()
    expect(page.get_by_text("Round 2", exact=True)).to_be_visible()
    while True:
        st = api(f"/savant/{cid}")["step"]
        if st["kind"] == "reteach":
            page.get_by_role("button", name="Got it, try a new question").click()
            time.sleep(0.4)
            continue
        if st["kind"] != "question":
            break
        answer_in_ui(page, st["item"]["question"]["id"], True)
        page.keyboard.press("Enter")
        time.sleep(0.3)
        page.keyboard.press("Enter")
        time.sleep(0.5)

    expect(page.get_by_text("Mastered.")).to_be_visible(timeout=10000)
    ok(True, "subtopic mastered screen")
    page.screenshot(path=f"{SHOTS}/11-mastered.png")
    page.get_by_role("button", name="Next subtopic").click()
    time.sleep(1)
    v = api(f"/savant/{cid}")
    ok(v["topics"][1]["status"] == "current", "subtopic 2 unlocked after mastery")

    # fast-forward the rest through the API (covered in detail by savant_api_test.py)
    def resp(qid, right=True):
        t, p = key(qid)
        if t == "mc": return {"choice": p["answer"] if right else (p["answer"] + 1) % len(p["options"])}
        if t == "tf": return {"answer": p["answer"] if right else (not p["answer"])}
        if t == "multi": return {"choices": p["answers"]}
        return {"answer": p["answer"]}
    shot_q = False
    for _ in range(400):
        v = api(f"/savant/{cid}")
        s = v["step"]
        k = s["kind"]
        if k == "preparing": time.sleep(0.5); continue
        if k in ("pretest",): api(f"/savant/items/{s['item']['id']}/answer", {"response": resp(s["item"]["question"]["id"])}); continue
        if k == "lesson": api(f"/savant/{cid}/advance", {"action": "lesson-done"}); continue
        if k == "recall": api(f"/savant/{cid}/advance", {"action": "recall-done"}); continue
        if k == "question":
            if s["item"].get("fromEarlier") and not shot_q:
                page.goto(f"{BASE}/deck/{deck_id}/savant/{cid}")
                expect(page.get_by_text("From earlier")).to_be_visible()
                page.screenshot(path=f"{SHOTS}/12-interleaved.png")
                shot_q = True
            api(f"/savant/items/{s['item']['id']}/answer", {"response": resp(s["item"]["question"]["id"])}); continue
        if k == "mastered": api(f"/savant/{cid}/advance", {"action": "next-topic"}); continue
        if k == "finale-question":
            if s["index"] == 0:
                page.goto(f"{BASE}/deck/{deck_id}/savant/{cid}")
                expect(page.get_by_text("Everything, mixed together")).to_be_visible()
                page.screenshot(path=f"{SHOTS}/13-finale.png")
            api(f"/savant/items/{s['item']['id']}/answer", {"response": resp(s["item"]["question"]["id"], s["index"] != 1)}); continue
        break
    ok(api(f"/savant/{cid}")["step"]["kind"] == "finale-results", "reached chapter-check results")
    page.goto(f"{BASE}/deck/{deck_id}/savant/{cid}")
    expect(page.get_by_text("Chapter check · results")).to_be_visible()
    page.screenshot(path=f"{SHOTS}/14-finale-results.png")
    page.get_by_role("button", name="Fix the 1 I missed").click()
    # a point already missed twice gets a re-teach card first (depends on which point the shuffle made us miss)
    expect(page.get_by_text("Fix what you missed").or_(page.get_by_text("Let’s look at this differently"))).to_be_visible(timeout=10000)
    if page.get_by_text("Let’s look at this differently").count():
        page.get_by_role("button", name="Got it, try a new question").click()
        expect(page.get_by_text("Fix what you missed")).to_be_visible(timeout=10000)
    st = api(f"/savant/{cid}")["step"]
    if st["kind"] == "question":
        answer_in_ui(page, st["item"]["question"]["id"], True)
        page.keyboard.press("Enter"); time.sleep(0.3); page.keyboard.press("Enter")
    expect(page.get_by_text("Chapter complete.")).to_be_visible(timeout=10000)
    ok(True, "chapter complete screen")
    page.screenshot(path=f"{SHOTS}/15-done.png", full_page=True)

    page.goto(f"{BASE}/deck/{deck_id}/savant")
    expect(page.get_by_text("next review")).to_be_visible()
    page.screenshot(path=f"{SHOTS}/16-home-after.png")

    # dark theme + mobile check of a question screen via a 2nd course
    mat1 = api(f"/decks/{deck_id}")["materials"][0]["id"]
    c2 = api(f"/decks/{deck_id}/savant", {"materialId": mat1, "title": "Dark check"})
    for _ in range(60):
        if api(f"/savant/{c2['id']}")["step"]["kind"] == "outline": break
        time.sleep(0.5)
    api(f"/savant/{c2['id']}/advance", {"action": "start"})
    for _ in range(60):
        if api(f"/savant/{c2['id']}")["step"]["kind"] != "preparing": break
        time.sleep(0.5)
    api(f"/savant/{c2['id']}/advance", {"action": "test-out"})
    page.evaluate("localStorage.setItem('lumen-theme', JSON.stringify({mode:'dark', dark:'graphite', light:'paper'}))")
    page.evaluate("document.documentElement.dataset.theme='graphite'; document.documentElement.classList.add('dark')")
    page.goto(f"{BASE}/deck/{deck_id}/savant/{c2['id']}")
    expect(page.get_by_text("Round 1", exact=True)).to_be_visible()
    page.evaluate("document.documentElement.dataset.theme='graphite'; document.documentElement.classList.add('dark')")
    page.screenshot(path=f"{SHOTS}/17-dark-question.png")
    m = b.new_page(viewport={"width": 390, "height": 844}, device_scale_factor=2)
    m.goto(f"{BASE}/deck/{deck_id}/savant/{c2['id']}")
    expect(m.get_by_text("Round 1", exact=True)).to_be_visible()
    m.screenshot(path=f"{SHOTS}/18-mobile.png")
    b.close()

real_errors = [e for e in errors if "favicon" not in e]
ok(not real_errors, f"no console/page errors {real_errors[:3]}")
print("\nALL SAVANT UI CHECKS PASSED")
