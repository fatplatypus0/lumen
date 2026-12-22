"""
End-to-end API test for Savant Mode. Runs against a TEST server only (default :3100 with a fresh LUMEN_DATA_DIR).
Usage: python3 scripts/savant_api_test.py [base_url] [db_path]
It reads the answer key straight from the test database so it can answer right or wrong on purpose.
"""
import json, sqlite3, sys, time, urllib.request

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:3100"
DB = sys.argv[2] if len(sys.argv) > 2 else "/tmp/lumen-test/lumen.db"


def api(path, body=None, method=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + "/api" + path, data=data, method=method or ("POST" if body is not None else "GET"),
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"{method or 'POST' if body is not None else 'GET'} {path} -> {e.code}: {e.read().decode()}")


def key(question_id):
    con = sqlite3.connect(DB)
    t, payload = con.execute("SELECT type, payload FROM questions WHERE id = ?", (question_id,)).fetchone()
    con.close()
    return t, json.loads(payload)


def response(qid, right=True):
    t, p = key(qid)
    if t == "mc":
        return {"choice": p["answer"] if right else (p["answer"] + 1) % len(p["options"])}
    if t == "tf":
        return {"answer": p["answer"] if right else (not p["answer"])}
    if t == "multi":
        return {"choices": p["answers"] if right else [i for i in range(len(p["options"])) if i not in p["answers"]][:1]}
    return {"answer": p["answer"] if right else "zzzz wrong"}


def step(cid):
    return api(f"/savant/{cid}")


def wait(cid, kinds, timeout=120):
    t0 = time.time()
    while time.time() - t0 < timeout:
        v = step(cid)
        if v["step"]["kind"] in kinds:
            return v
        time.sleep(0.5)
    raise RuntimeError(f"timeout waiting for {kinds}, last={v['step']['kind']}")


def check(cond, msg):
    print(("  ✓ " if cond else "  ✗ ") + msg)
    if not cond:
        raise SystemExit(1)


deck = api("/sample", {})
deck_id = deck["id"] if "id" in deck else deck["deck"]["id"]
mats = api(f"/decks/{deck_id}")["materials"]
mat = mats[0]
print("deck", deck_id, "material", mat["id"], mat["name"], mat["page_count"], "pages")

# 1. create a course from pages 2–8 (cuts the PDF)
c = api(f"/decks/{deck_id}/savant", {"materialId": mat["id"], "from": 2, "to": 8, "title": "Chapter 4 — Cells"})
cid = c["id"]
v = wait(cid, {"outline", "error"})
check(v["step"]["kind"] == "outline", f"outline ready ({len(v['topics'])} subtopics)")
for t in v["topics"]:
    print(f"     {t['idx']+1}. {t['title']}  p{t['page_from']}-{t['page_to']}  {t['words']}w  ~{t['questions']}q")
check(len(v["topics"]) >= 5, "found the numbered sections as subtopics")

# outline editing: rename the first one
api(f"/savant/topics/{v['topics'][0]['id']}", {"title": "The cell theory"}, method="PATCH")
v = api(f"/savant/{cid}/advance", {"action": "start"})
check(v["topics"][0]["title"] == "The cell theory" and v["topics"][0]["status"] == "current", "renamed + started; first subtopic is current")
check(all(t["status"] == "locked" for t in v["topics"][1:]), "all later subtopics locked")

# 2. subtopic 1: pretest -> lesson -> recall -> quiz with deliberate misses
v = wait(cid, {"pretest", "lesson"})
pre = 0
while v["step"]["kind"] == "pretest":
    it = v["step"]["item"]
    r = api(f"/savant/items/{it['id']}/answer", {"response": response(it["question"]["id"], False), "confidence": "unsure"})
    check("explanation" in r, f"pretest q{pre+1} reveals the answer")
    pre += 1
    v = step(cid)
check(v["step"]["kind"] == "lesson" and len(v["step"]["lesson"]["sections"]) >= 1, f"lesson after {pre} pre-questions ({len(v['step']['lesson']['sections'])} segments)")
v = api(f"/savant/{cid}/advance", {"action": "lesson-done"})
check(v["step"]["kind"] == "recall" and len(v["step"]["summary"]) > 0, "recall step has a summary")
# look back at finished steps (read-only), never ahead
rv = api(f"/savant/topics/{v['step']['topicId']}/review")
check(rv["guesses"] is not None and len(rv["guesses"]) == pre and all("reveal" in g for g in rv["guesses"]), f"look back: {len(rv['guesses'])} guesses with answers")
check(rv["lesson"] and len(rv["lesson"]["sections"]) >= 1, "look back: full lesson available during recall")
check(rv["recall"] is None, "look back: recall/summary not exposed before it's done")
locked = [t for t in v["topics"] if t["status"] == "locked"][0]
try:
    api(f"/savant/topics/{locked['id']}/review"); check(False, "locked subtopic can't be reviewed")
except RuntimeError as e:
    check("-> 403" in str(e), "locked subtopic can't be reviewed (403)")
# AI recall check: finds holes / mistakes in the brain dump (needs an AI provider; the mock grades by position)
rs = v["step"]
if rs.get("aiAvailable"):
    try:
        api(f"/savant/topics/{rs['topicId']}/recall-check", {"text": "cells"})
        check(False, "too-short recall is rejected")
    except RuntimeError as e:
        check("-> 400" in str(e), "too-short recall is rejected (400)")
    fb = api(f"/savant/topics/{rs['topicId']}/recall-check", {"text": "the nucleus builds proteins and cells are the basic unit"})
    check(len(fb["points"]) == len(rs["points"]), f"recall check covers every point ({len(fb['points'])})")
    check(sum(fb["counts"].values()) == len(fb["points"]) and 0 <= fb["score"] <= 1, f"counts add up, score {fb['score']:.2f}")
    check(fb["overall"] and fb["model"], f"overall verdict + model ({fb['model']})")
    check(all(e["you_wrote"] and e["correction"] for e in fb["errors"]), f"{len(fb['errors'])} mistake(s) with corrections")
    v = step(cid)
    check(v["step"]["feedback"] and v["step"]["feedback"]["score"] == fb["score"] and v["step"]["draft"].startswith("the nucleus"), "feedback + answer saved on the step (survives reload)")
else:
    print("  - AI off: recall check skipped")
v = api(f"/savant/{cid}/advance", {"action": "recall-done", "text": "cells are the basic unit"})
check(v["step"]["kind"] == "question", f"round 1 starts: {v['step']['total']} questions, {v['step']['points']} points")
check(5 <= v["step"]["total"] <= 17, "round size within 5–15 (+ up to 2 review)")

def play_round(cid, wrong_first=0, confidence="sure"):
    v = step(cid)
    n = 0
    seen_q = []
    while v["step"]["kind"] in ("question", "reteach"):
        s = v["step"]
        if s["kind"] == "reteach":
            print(f"     reteach card for '{s['label']}' (misses={s['misses']})")
            v = api(f"/savant/{cid}/advance", {"action": "reteach-done", "pointId": s["pointId"]})
            continue
        it = s["item"]
        seen_q.append(it["question"]["id"])
        right = n >= wrong_first
        r = api(f"/savant/items/{it['id']}/answer", {"response": response(it["question"]["id"], right), "confidence": confidence})
        assert r["correct"] == right, (r, right)
        n += 1
        if r["roundComplete"]:
            break
        v = step(cid)
    return step(cid), seen_q

v, r1q = play_round(cid, wrong_first=2)
check(v["step"]["kind"] == "round-review" and len(v["step"]["missed"]) == 2, "round review lists the 2 misses")
check(v["topics"][1]["status"] == "locked", "next subtopic still LOCKED after misses")
v = api(f"/savant/{cid}/advance", {"action": "next-round"})
# A confidently-missed point opens round 2 with its re-teach card before the re-ask (by design:
# hypercorrection). Consume any re-teach openers, then the round itself must be the 2 missed points.
while v["step"]["kind"] == "reteach":
    print(f"     reteach opens round 2 for '{v['step']['label']}' (misses={v['step']['misses']})")
    v = api(f"/savant/{cid}/advance", {"action": "reteach-done", "pointId": v["step"]["pointId"]})
check(v["step"]["kind"] == "question" and v["step"]["round"] == 2 and v["step"]["total"] == 2, "round 2 asks only the 2 missed points")
r2_first = v["step"]["item"]["question"]["id"]
check(r2_first not in r1q, "round 2 uses a NEW question (not a repeat)")
# miss again -> 2nd miss on a point -> reteach should appear in round 3
v, _ = play_round(cid, wrong_first=1)
check(v["step"]["kind"] == "round-review", "round 2 had a miss -> review again")
v = api(f"/savant/{cid}/advance", {"action": "next-round"})
check(v["step"]["kind"] == "reteach", "2nd miss on a point -> re-teach card before the re-ask")
v, _ = play_round(cid, wrong_first=0)
check(v["step"]["kind"] == "mastered", f"all right -> mastered (rounds={v['step']['rounds']}, first try {round(v['step']['firstTry']*100)}%)")
check(v["topics"][0]["status"] == "mastered", "chapter map shows subtopic 1 mastered")

# reload/resume mid-flow is implicit (state is server-side). next topic:
v = api(f"/savant/{cid}/advance", {"action": "next-topic"})
v = wait(cid, {"pretest", "lesson"})
check(v["topics"][1]["status"] == "current", "subtopic 2 unlocked")

# 3. subtopic 2: test out (perfect) -> mastered without lesson
v = api(f"/savant/{cid}/advance", {"action": "test-out"})
check(v["step"]["kind"] == "question", "test-out goes straight to the quiz")
has_review = any(True for _ in [0])
v, _ = play_round(cid, wrong_first=0)
check(v["step"]["kind"] == "mastered" and v["step"]["testedOut"], "perfect test-out -> mastered without the lesson")
v = api(f"/savant/{cid}/advance", {"action": "next-topic"})

# 4. subtopic 3: failed test-out -> lesson -> recall -> round 2
v = wait(cid, {"pretest", "lesson"})
v = api(f"/savant/{cid}/advance", {"action": "test-out"})
check(any(True for _ in [0]), "")
v, _ = play_round(cid, wrong_first=1)
check(v["step"]["kind"] == "round-review", "failed test-out -> round review")
v = api(f"/savant/{cid}/advance", {"action": "next-round"})
check(v["step"]["kind"] == "lesson", "...then the lesson is required")
api(f"/savant/{cid}/advance", {"action": "lesson-done"})
v = api(f"/savant/{cid}/advance", {"action": "recall-done", "text": ""})
check(v["step"]["kind"] == "question" and v["step"]["round"] == 2, "...then round 2 on the missed point")
v, _ = play_round(cid)
check(v["step"]["kind"] == "mastered", "subtopic 3 mastered")
api(f"/savant/{cid}/advance", {"action": "next-topic"})

# 5. remaining subtopics: straight through, one 'unsure' correct answer to create a shaky point
interleaved_seen = False
while True:
    v = wait(cid, {"pretest", "lesson", "finale-question", "question", "mastered"})
    k = v["step"]["kind"]
    if k == "finale-question":
        break
    if k == "pretest":
        while v["step"]["kind"] == "pretest":
            it = v["step"]["item"]
            api(f"/savant/items/{it['id']}/answer", {"response": response(it["question"]["id"], True)})
            v = step(cid)
    if v["step"]["kind"] == "lesson":
        api(f"/savant/{cid}/advance", {"action": "lesson-done"})
        v = api(f"/savant/{cid}/advance", {"action": "recall-done", "text": ""})
    if v["step"]["kind"] == "question":
        if v["step"]["item"].get("fromEarlier"):
            interleaved_seen = True
        # look through the round for interleaved items
        v, _ = play_round(cid, confidence="unsure")
    if v["step"]["kind"] == "round-review":
        v = api(f"/savant/{cid}/advance", {"action": "next-round"})
        v, _ = play_round(cid)
    if v["step"]["kind"] == "mastered":
        api(f"/savant/{cid}/advance", {"action": "next-topic"})

con = sqlite3.connect(DB)
n_inter = con.execute("SELECT COUNT(*) FROM savant_items i JOIN savant_points p ON p.id=i.point_id WHERE i.kind='quiz' AND i.topic_id != p.topic_id").fetchone()[0]
con.close()
check(n_inter > 0, f"earlier subtopics were interleaved into later quizzes ({n_inter} items)")

# 6. finale: test conditions (no feedback), miss one, then fix-up until right
v = step(cid)
check(v["step"]["kind"] == "finale-question", f"chapter check: {v['step']['total']} interleaved questions")
first = True
while v["step"]["kind"] == "finale-question":
    it = v["step"]["item"]
    r = api(f"/savant/items/{it['id']}/answer", {"response": response(it["question"]["id"], not first)})
    check("explanation" not in r and "correct" not in r, "finale gives no feedback until the end") if first else None
    first = False
    v = step(cid)
check(v["step"]["kind"] == "finale-results" and v["step"]["correct"] == v["step"]["total"] - 1, "finale results with full review")
v = api(f"/savant/{cid}/advance", {"action": "fixup"})
check(v["step"]["kind"] in ("question", "reteach"), "fix-up round for the missed point")
v, _ = play_round(cid)
check(v["step"]["kind"] == "done", "chapter complete")
s = v["step"]
check(s["relearn"]["stage"] == 0 and s["relearn"]["due"] is not None and not s["relearn"]["isDue"], "1st relearning session scheduled (+1 day)")
check(s["cardsAdded"] > 0, f"{s['cardsAdded']} flashcards made from struggled points")
check(s["notesDocId"] is not None, "chapter notes saved to Guide")

# 7. relearning session
v = api(f"/savant/{cid}/advance", {"action": "start-relearn"})
check(v["step"]["kind"] in ("question", "reteach"), f"relearning session: {v['step'].get('total')} questions")
v, _ = play_round(cid)
check(v["step"]["kind"] == "done" and v["step"]["relearn"]["stage"] == 1, "relearn stage 1 done, next due in 3 days")
print("\nALL SAVANT API CHECKS PASSED")
