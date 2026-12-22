import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { CLOUD_DB, ON_VERCEL } from './env.ts';
import { openRemoteDb } from './remote-db.ts';

// On Vercel only /tmp is writable (and temporary); the real data lives in Turso + Vercel Blob there.
export const DATA_DIR = path.resolve(process.env.LUMEN_DATA_DIR || (ON_VERCEL ? '/tmp/lumen' : 'data'));
export const FILE_DIR = path.join(DATA_DIR, 'files');
/** Deleted decks wait here (snapshot + parked files) until their undo window or the30-day purge. */
export const TRASH_DIR = path.join(DATA_DIR, '.trash');
fs.mkdirSync(FILE_DIR, { recursive: true });

function openDb(): Database.Database {
  if (CLOUD_DB) return openRemoteDb(process.env.TURSO_DATABASE_URL!, process.env.TURSO_AUTH_TOKEN || undefined);
  const local = new Database(path.join(DATA_DIR, 'lumen.db'));
  local.pragma('journal_mode = WAL');
  local.pragma('foreign_keys = ON');
  // WAL already protects the file itself; NORMAL only skips the per-commit fsync (a power
  // cut can drop the very last commits, never corrupt the database — and auto-backup
  // exists). It is SQLite's own recommendation for WAL and roughly halves write loops.
  // Bigger page cache and hot temp tables in memory round it out.
  local.pragma('synchronous = NORMAL');
  local.pragma('cache_size = -8000'); // 8MB
  local.pragma('temp_store = MEMORY');
  return local;
}
export const db = openDb();

db.exec(`
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS decks (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  emoji TEXT NOT NULL DEFAULT '📘',
  exam_date TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS materials (
  id INTEGER PRIMARY KEY,
  deck_id INTEGER NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,              -- pdf | text
  name TEXT NOT NULL,
  file_name TEXT,                  -- stored file inside FILE_DIR
  page_count INTEGER,
  parent_id INTEGER,               -- material this was cut from
  page_from INTEGER,               -- original page range (1-based, inclusive)
  page_to INTEGER,
  study INTEGER NOT NULL DEFAULT 1,-- 0 = view only (no questions)
  status TEXT NOT NULL DEFAULT 'pending', -- pending|extracting|generating|ready|stored|error
  progress REAL NOT NULL DEFAULT 0,
  generator TEXT,                  -- ai | offline
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS pages (
  material_id INTEGER NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
  page_no INTEGER NOT NULL,
  text TEXT NOT NULL,
  PRIMARY KEY (material_id, page_no)
);
CREATE TABLE IF NOT EXISTS figures (
  id INTEGER PRIMARY KEY,
  material_id INTEGER NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
  page_no INTEGER NOT NULL,
  caption TEXT NOT NULL,
  file_key TEXT NOT NULL,           -- PNG crop of the figure (FILE_DIR / Blob)
  ocr_text TEXT,                    -- labels read off the crop; grounds AI questions
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_figures_material ON figures(material_id, page_no);

-- Cross-material prerequisite graph: A must be mastered before B unlocks.
-- Cross-material only by design; concept delete cascades (blockers vanish with their source).
CREATE TABLE IF NOT EXISTS concept_edges (
  id INTEGER PRIMARY KEY,
  from_concept INTEGER NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
  to_concept INTEGER NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'prereq',
  source TEXT NOT NULL,                   -- lexical | ai
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(from_concept, to_concept)
);
CREATE INDEX IF NOT EXISTS idx_edges_to ON concept_edges(to_concept);

CREATE TABLE IF NOT EXISTS concepts (
  id INTEGER PRIMARY KEY,
  deck_id INTEGER NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
  material_id INTEGER REFERENCES materials(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  summary TEXT,
  importance INTEGER NOT NULL DEFAULT 3,
  source_page INTEGER,
  attribution TEXT,            -- claimed|fuzzy|unresolved (concepts have no verbatim quote to verify)
  attribution_confidence REAL,
  theta REAL NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  correct INTEGER NOT NULL DEFAULT 0,
  last_seen TEXT,
  stability REAL NOT NULL DEFAULT 0,  -- memory stability in days (see server/memory.ts)
  last_correct TEXT                   -- last successful retrieval (drives the forgetting curve)
);

CREATE TABLE IF NOT EXISTS cards (
  id INTEGER PRIMARY KEY,
  deck_id INTEGER NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
  material_id INTEGER REFERENCES materials(id) ON DELETE CASCADE,
  concept_id INTEGER REFERENCES concepts(id) ON DELETE SET NULL,
  front TEXT NOT NULL,
  back TEXT NOT NULL,
  source_page INTEGER,
  attribution TEXT,            -- claimed|fuzzy|unresolved (cards have no verbatim quote to verify)
  attribution_confidence REAL,
  fsrs TEXT,
  due TEXT,
  state INTEGER NOT NULL DEFAULT 0,
  stability REAL NOT NULL DEFAULT 0,
  reps INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY,
  deck_id INTEGER NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
  material_id INTEGER REFERENCES materials(id) ON DELETE CASCADE,
  concept_id INTEGER REFERENCES concepts(id) ON DELETE SET NULL,
  type TEXT NOT NULL,              -- mc | tf | multi | short
  level INTEGER NOT NULL DEFAULT 2,-- 1 (recall) .. 5 (analysis)
  payload TEXT NOT NULL,
  source_page INTEGER,
  source_quote TEXT,
  report_reason TEXT,     -- why the user took this question out (status='retired')
  attribution TEXT,            -- exact|exact_loose|fuzzy|claimed|concept|unresolved (how source_page was decided)
  attribution_confidence REAL,
  evidence_offset INTEGER,     -- char offset of the quote in the matching normalized page text
  difficulty REAL NOT NULL DEFAULT 0,
  times_seen INTEGER NOT NULL DEFAULT 0,
  times_correct INTEGER NOT NULL DEFAULT 0,
  last_seen TEXT,
  last_result INTEGER,             -- 1 correct, 0 wrong, NULL never/skip
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS attempts (
  id INTEGER PRIMARY KEY,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  deck_id INTEGER NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
  context TEXT NOT NULL DEFAULT 'drill',
  action TEXT NOT NULL,            -- answer | skip | giveup
  correct INTEGER,
  score REAL,
  response TEXT,
  time_ms INTEGER,
  delta REAL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS docs (
  id INTEGER PRIMARY KEY,
  deck_id INTEGER NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
  material_id INTEGER REFERENCES materials(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,              -- guide | summary
  instructions TEXT,
  content TEXT NOT NULL,
  generator TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS tests (
  id INTEGER PRIMARY KEY,
  deck_id INTEGER NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
  config TEXT NOT NULL,
  question_ids TEXT NOT NULL,
  results TEXT,
  score REAL,
  time_limit_sec INTEGER,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  submitted_at TEXT
);

CREATE TABLE IF NOT EXISTS card_reviews (
  id INTEGER PRIMARY KEY,
  card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  deck_id INTEGER NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
  rating INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- AI generation results keyed by content hash: retries, re-uploads and sample decks reuse
-- earlier output instead of spending LLM quota again (see gen-cache.ts).
-- Walkthrough (page-by-page guided reading) completion, one row per page.
CREATE TABLE IF NOT EXISTS walk_progress (
  material_id INTEGER NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
  page_no INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'visited', -- visited (read, unproven) | verified | shaky | in_progress (partial run only)
  correct INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  explained INTEGER NOT NULL DEFAULT 0,
  proved_at TEXT,       -- last time this page reached verified
  last_attempt_at TEXT, -- last scored question attempt in a walk run
  gen_tries INTEGER NOT NULL DEFAULT 0, -- backfill attempts for this page (hard-page tracking)
  gen_last_at TEXT,
  gen_last_note TEXT,  -- plain note about the last backfill outcome
  next_recheck_at TEXT, -- when this page's proof expires and a fresh closed-book run is due
  proof_passes INTEGER NOT NULL DEFAULT 0, -- honest verified finishes; drives the recheck interval ladder
  run_id TEXT,          -- active partial run (cleared when the run finishes)
  run_state TEXT,       -- JSON snapshot of the active partial run
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (material_id, page_no)
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  tz TEXT NOT NULL DEFAULT 'UTC',
  remind_time TEXT NOT NULL DEFAULT '19:00',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_sent TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS gen_cache (
  key TEXT PRIMARY KEY,
  result TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_questions_deck ON questions(deck_id, status);
CREATE INDEX IF NOT EXISTS idx_cards_deck ON cards(deck_id, enabled, due);
CREATE INDEX IF NOT EXISTS idx_attempts_deck ON attempts(deck_id, created_at);
-- Repair: the demo seeder once wrote status=1 instead of 'ready' for its materials.
UPDATE materials SET status = 'ready' WHERE status = '1';
`);

// ------------------------------------------------------------------ Savant Mode
db.exec(`
CREATE TABLE IF NOT EXISTS savant_courses (
  id INTEGER PRIMARY KEY,
  deck_id INTEGER NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
  material_id INTEGER NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'outlining', -- outlining|review|active|finale|done|error
  mode TEXT,                               -- finale|finale-results|fixup|fixup-review|relearn|relearn-review
  session_round INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  generator TEXT,
  relearn_stage INTEGER NOT NULL DEFAULT 0,
  relearn_due TEXT,
  notes_doc_id INTEGER,
  cards_added INTEGER NOT NULL DEFAULT 0,
  teachback TEXT,                          -- JSON: AI feedback on the "teach it back" write-up
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  started_at TEXT,
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS savant_topics (
  id INTEGER PRIMARY KEY,
  course_id INTEGER NOT NULL REFERENCES savant_courses(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  title TEXT NOT NULL,
  page_from INTEGER,
  page_to INTEGER,
  words INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL,                    -- JSON PageText[] for just this subtopic
  status TEXT NOT NULL DEFAULT 'locked',   -- locked|current|mastered
  phase TEXT NOT NULL DEFAULT 'pretest',   -- pretest|lesson|recall|quiz|review|done
  prep TEXT NOT NULL DEFAULT 'none',       -- none|preparing|ready|error
  prep_error TEXT,
  generator TEXT,
  lesson TEXT,
  summary TEXT,
  tested_out INTEGER NOT NULL DEFAULT 0,
  lesson_seen INTEGER NOT NULL DEFAULT 0,
  round INTEGER NOT NULL DEFAULT 0,
  recall_text TEXT,
  started_at TEXT,
  mastered_at TEXT,
  verified_at TEXT                     -- every point recalled correctly on a later day
);

CREATE TABLE IF NOT EXISTS savant_points (
  id INTEGER PRIMARY KEY,
  topic_id INTEGER NOT NULL REFERENCES savant_topics(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  label TEXT NOT NULL,
  text TEXT NOT NULL,
  importance INTEGER NOT NULL DEFAULT 2,
  page INTEGER,
  card_front TEXT,
  card_back TEXT,
  state TEXT NOT NULL DEFAULT 'new',       -- new|missed|ok
  misses INTEGER NOT NULL DEFAULT 0,
  corrects INTEGER NOT NULL DEFAULT 0,
  shaky INTEGER NOT NULL DEFAULT 0,
  reteach_level INTEGER NOT NULL DEFAULT 0,
  reteach TEXT,
  generating INTEGER NOT NULL DEFAULT 0,
  verified INTEGER NOT NULL DEFAULT 0, -- correct recall in a later-day session (real mastery)
  hyper INTEGER NOT NULL DEFAULT 0     -- missed while sure: hypercorrection target, re-tested next session
);

CREATE TABLE IF NOT EXISTS savant_items (
  id INTEGER PRIMARY KEY,
  course_id INTEGER NOT NULL REFERENCES savant_courses(id) ON DELETE CASCADE,
  topic_id INTEGER REFERENCES savant_topics(id) ON DELETE CASCADE, -- NULL for finale/fixup/relearn
  point_id INTEGER NOT NULL REFERENCES savant_points(id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                      -- pre|quiz|finale|fixup|relearn
  round INTEGER NOT NULL DEFAULT 0,
  seq INTEGER NOT NULL DEFAULT 0,
  session INTEGER NOT NULL DEFAULT 0,      -- relearn stage the item belongs to
  response TEXT,
  correct INTEGER,
  score REAL,
  feedback TEXT,
  confidence TEXT,                         -- sure|unsure
  time_ms INTEGER,
  answered_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_savant_items ON savant_items(course_id, kind, topic_id, round);
CREATE INDEX IF NOT EXISTS idx_savant_points ON savant_points(topic_id);
`);
// ------------------------------------------------------------------ migrations
// The CREATE TABLE IF NOT EXISTS blocks above describe a *fresh* database. Changes to an existing
// database go here as numbered migrations; the number already applied is stored in the settings
// table (works identically on local SQLite and remote Turso). Each step must be idempotent, because
// databases created before versioning existed start at 0 and re-run everything.
function addColumn(table: string, column: string, def: string) {
  if (!(db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
}

const MIGRATIONS: Array<{ id: number; name: string; up: () => void }> = [
  {
    id: 1,
    name: 'savant columns + background-job bookkeeping',
    up: () => {
      addColumn('questions', 'savant_point_id', 'INTEGER REFERENCES savant_points(id) ON DELETE CASCADE');
      db.exec('CREATE INDEX IF NOT EXISTS idx_questions_savant ON questions(savant_point_id)');
      addColumn('savant_topics', 'model', 'TEXT'); // which provider/model wrote the lesson
      // background-job bookkeeping, so work cut off by a serverless time limit resumes instead of restarting
      addColumn('materials', 'beat', 'INTEGER'); // ms timestamp of the last sign of life from the job working on it
      addColumn('materials', 'chunks_done', 'TEXT'); // JSON array of chunk indexes already turned into questions
      addColumn('savant_topics', 'prep_started', 'INTEGER');
      addColumn('savant_topics', 'recall_feedback', 'TEXT'); // JSON: AI check of the recall brain dump
      addColumn('savant_courses', 'outline_started', 'INTEGER');
    },
  },
  {
    id: 2,
    name: 'persistent sign-in rate limiting',
    up: () => {
      db.exec('CREATE TABLE IF NOT EXISTS login_attempts (ip TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0, since INTEGER NOT NULL)');
    },
  },
  {
    id: 3,
    name: 'memory model (forgetting curve), verified mastery, hypercorrection, teach-back',
    up: () => {
      addColumn('concepts', 'stability', 'REAL NOT NULL DEFAULT 0'); // memory stability in days (server/memory.ts)
      addColumn('concepts', 'last_correct', 'TEXT'); // last successful retrieval
      addColumn('savant_points', 'verified', 'INTEGER NOT NULL DEFAULT 0'); // recalled correctly on a later day
      addColumn('savant_points', 'hyper', 'INTEGER NOT NULL DEFAULT 0'); // missed while sure (hypercorrection target)
      addColumn('savant_topics', 'verified_at', 'TEXT');
      addColumn('savant_courses', 'teachback', 'TEXT'); // JSON: AI feedback on the teach-it-back write-up
      // Backfill: concepts practiced before the model existed get a conservative stability so
      // their retention estimate starts sensible instead of at zero.
      db.exec('UPDATE concepts SET stability = MIN(10, attempts), last_correct = last_seen WHERE attempts > 0 AND stability = 0 AND last_seen IS NOT NULL');
    },
  },
  {
    id: 4,
    name: 'flashcard review undo',
    up: () => {
      // JSON snapshot of the scheduling state before the most recent review, so a
      // mis-tapped rating can be undone (one level, like Anki). Cleared on undo.
      addColumn('cards', 'undo', 'TEXT');
    },
  },
  {
    id: 5,
    name: 'full-text search (FTS5) across pages, cards, questions, concepts and guides',
    up: () => {
      // Standalone FTS5 table kept in sync by triggers, so every write path (ingest, card
      // edits, question generation, Savant) is indexed without touching application code.
      // Works identically on local SQLite and Turso/libSQL — both ship FTS5.
      db.exec(`
CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(
  title, body, kind UNINDEXED, ref UNINDEXED, deck_id UNINDEXED,
  tokenize = 'unicode61 remove_diacritics 2'
);

DROP TRIGGER IF EXISTS fts_pages_ai;
CREATE TRIGGER fts_pages_ai AFTER INSERT ON pages BEGIN
  INSERT INTO search(title, body, kind, ref, deck_id)
  SELECT m.name || ' — page ' || new.page_no, new.text, 'page', new.material_id || ':' || new.page_no, m.deck_id
  FROM materials m WHERE m.id = new.material_id;
END;
DROP TRIGGER IF EXISTS fts_pages_ad;
CREATE TRIGGER fts_pages_ad AFTER DELETE ON pages BEGIN
  DELETE FROM search WHERE kind = 'page' AND ref = old.material_id || ':' || old.page_no;
END;

DROP TRIGGER IF EXISTS fts_cards_ai;
CREATE TRIGGER fts_cards_ai AFTER INSERT ON cards BEGIN
  INSERT INTO search(title, body, kind, ref, deck_id) VALUES (new.front, new.back, 'card', CAST(new.id AS TEXT), new.deck_id);
END;
DROP TRIGGER IF EXISTS fts_cards_au;
CREATE TRIGGER fts_cards_au AFTER UPDATE OF front, back ON cards BEGIN
  DELETE FROM search WHERE kind = 'card' AND ref = CAST(old.id AS TEXT);
  INSERT INTO search(title, body, kind, ref, deck_id) VALUES (new.front, new.back, 'card', CAST(new.id AS TEXT), new.deck_id);
END;
DROP TRIGGER IF EXISTS fts_cards_ad;
CREATE TRIGGER fts_cards_ad AFTER DELETE ON cards BEGIN
  DELETE FROM search WHERE kind = 'card' AND ref = CAST(old.id AS TEXT);
END;

DROP TRIGGER IF EXISTS fts_questions_ai;
CREATE TRIGGER fts_questions_ai AFTER INSERT ON questions BEGIN
  INSERT INTO search(title, body, kind, ref, deck_id)
  VALUES (COALESCE(json_extract(new.payload, '$.stem'), ''), COALESCE(json_extract(new.payload, '$.explanation'), ''), 'question', CAST(new.id AS TEXT), new.deck_id);
END;
DROP TRIGGER IF EXISTS fts_questions_au;
CREATE TRIGGER fts_questions_au AFTER UPDATE OF payload ON questions BEGIN
  DELETE FROM search WHERE kind = 'question' AND ref = CAST(old.id AS TEXT);
  INSERT INTO search(title, body, kind, ref, deck_id)
  VALUES (COALESCE(json_extract(new.payload, '$.stem'), ''), COALESCE(json_extract(new.payload, '$.explanation'), ''), 'question', CAST(new.id AS TEXT), new.deck_id);
END;
DROP TRIGGER IF EXISTS fts_questions_ad;
CREATE TRIGGER fts_questions_ad AFTER DELETE ON questions BEGIN
  DELETE FROM search WHERE kind = 'question' AND ref = CAST(old.id AS TEXT);
END;

DROP TRIGGER IF EXISTS fts_concepts_ai;
CREATE TRIGGER fts_concepts_ai AFTER INSERT ON concepts BEGIN
  INSERT INTO search(title, body, kind, ref, deck_id) VALUES (new.name, COALESCE(new.summary, ''), 'concept', CAST(new.id AS TEXT), new.deck_id);
END;
DROP TRIGGER IF EXISTS fts_concepts_au;
CREATE TRIGGER fts_concepts_au AFTER UPDATE OF name, summary ON concepts BEGIN
  DELETE FROM search WHERE kind = 'concept' AND ref = CAST(old.id AS TEXT);
  INSERT INTO search(title, body, kind, ref, deck_id) VALUES (new.name, COALESCE(new.summary, ''), 'concept', CAST(new.id AS TEXT), new.deck_id);
END;
DROP TRIGGER IF EXISTS fts_concepts_ad;
CREATE TRIGGER fts_concepts_ad AFTER DELETE ON concepts BEGIN
  DELETE FROM search WHERE kind = 'concept' AND ref = CAST(old.id AS TEXT);
END;

DROP TRIGGER IF EXISTS fts_docs_ai;
CREATE TRIGGER fts_docs_ai AFTER INSERT ON docs BEGIN
  INSERT INTO search(title, body, kind, ref, deck_id)
  VALUES (CASE new.kind WHEN 'guide' THEN 'Study guide' ELSE 'Summary' END, new.content, 'guide', CAST(new.id AS TEXT), new.deck_id);
END;
DROP TRIGGER IF EXISTS fts_docs_au;
CREATE TRIGGER fts_docs_au AFTER UPDATE OF content ON docs BEGIN
  DELETE FROM search WHERE kind = 'guide' AND ref = CAST(old.id AS TEXT);
  INSERT INTO search(title, body, kind, ref, deck_id)
  VALUES (CASE new.kind WHEN 'guide' THEN 'Study guide' ELSE 'Summary' END, new.content, 'guide', CAST(new.id AS TEXT), new.deck_id);
END;
DROP TRIGGER IF EXISTS fts_docs_ad;
CREATE TRIGGER fts_docs_ad AFTER DELETE ON docs BEGIN
  DELETE FROM search WHERE kind = 'guide' AND ref = CAST(old.id AS TEXT);
END;

`);
      rebuildSearchIndex();
    },
  },
  {
    id: 6,
    name: 'search index follows material renames',
    up: () => {
      // Page rows embed the material name in their title at insert time, so a rename must
      // reindex that material's pages — otherwise search keeps showing the old name forever.
      db.exec(`
DROP TRIGGER IF EXISTS fts_materials_au;
CREATE TRIGGER fts_materials_au AFTER UPDATE OF name ON materials WHEN old.name <> new.name BEGIN
  DELETE FROM search WHERE kind = 'page' AND ref IN (SELECT new.id || ':' || page_no FROM pages WHERE material_id = new.id);
  INSERT INTO search(title, body, kind, ref, deck_id)
  SELECT new.name || ' — page ' || p.page_no, p.text, 'page', new.id || ':' || p.page_no, new.deck_id FROM pages p WHERE p.material_id = new.id;
END;
`);
    },
  },
  {
    id: 7,
    name: 'walkthrough progress timestamps + resumable partial runs',
    up: () => {
      addColumn('walk_progress', 'proved_at', 'TEXT');
      addColumn('walk_progress', 'last_attempt_at', 'TEXT');
      addColumn('walk_progress', 'run_id', 'TEXT');
      addColumn('walk_progress', 'run_state', 'TEXT');
      // Best-known backfill for pre-existing rows: updated_at is the last progress write.
      db.exec(`UPDATE walk_progress SET proved_at = updated_at WHERE state = 'verified' AND proved_at IS NULL`);
      db.exec(`UPDATE walk_progress SET last_attempt_at = updated_at WHERE total > 0 AND last_attempt_at IS NULL`);
      // Walk finish scoring looks attempts up by run context.
      db.exec('CREATE INDEX IF NOT EXISTS idx_attempts_context ON attempts(deck_id, context, question_id, id)');
    },
  },
  {
    id: 8,
    name: 'attribution method/confidence/evidence offset for questions, cards, concepts',
    up: () => {
      addColumn('questions', 'attribution', 'TEXT');
      addColumn('questions', 'attribution_confidence', 'REAL');
      addColumn('questions', 'evidence_offset', 'INTEGER');
      addColumn('cards', 'attribution', 'TEXT');
      addColumn('cards', 'attribution_confidence', 'REAL');
      addColumn('concepts', 'attribution', 'TEXT');
      addColumn('concepts', 'attribution_confidence', 'REAL');
    },
  },
  {
    id: 9,
    name: 'walkthrough spaced rechecks: next_recheck_at + proof_passes',
    up: () => {
      addColumn('walk_progress', 'next_recheck_at', 'TEXT');
      addColumn('walk_progress', 'proof_passes', 'INTEGER NOT NULL DEFAULT 0');
    },
  },
  {
    id: 10,
    name: 'question quality + hard pages: report_reason, walk generation tries',
    up: () => {
      addColumn('questions', 'report_reason', 'TEXT');
      addColumn('walk_progress', 'gen_tries', 'INTEGER NOT NULL DEFAULT 0');
      addColumn('walk_progress', 'gen_last_at', 'TEXT');
      addColumn('walk_progress', 'gen_last_note', 'TEXT');
    },
  },
  {
    id: 11,
    name: 'server-side sessions: logout revokes the issued cookie, password change kills them all',
    up: () => {
      db.exec(`
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,          -- cookie carries <id>.<token>
  token_hash TEXT NOT NULL,     -- sha256 of the bearer token (never the token itself)
  epoch TEXT NOT NULL,          -- fingerprint of the password that issued it
  expires_at INTEGER NOT NULL   -- mirrors the cookie's Max-Age
);
`);
    },
  },
  {
    id: 12,
    name: 'figures: extracted diagram crops linked from questions and cards',
    up: () => {
      addColumn('questions', 'figure_id', 'INTEGER REFERENCES figures(id) ON DELETE SET NULL');
      addColumn('cards', 'figure_id', 'INTEGER REFERENCES figures(id) ON DELETE SET NULL');
      db.exec('CREATE INDEX IF NOT EXISTS idx_questions_figure ON questions(figure_id)');
    },
  },
];

/** Drop and rebuild the whole FTS index from the source tables. Used by migration 5 and
 *  after a backup restore (the restore can't copy FTS shadow tables — SQLite forbids it). */
export function rebuildSearchIndex() {
  db.exec(`
DELETE FROM search;
INSERT INTO search(title, body, kind, ref, deck_id)
  SELECT m.name || ' — page ' || p.page_no, p.text, 'page', p.material_id || ':' || p.page_no, m.deck_id FROM pages p JOIN materials m ON m.id = p.material_id;
INSERT INTO search(title, body, kind, ref, deck_id)
  SELECT front, back, 'card', CAST(id AS TEXT), deck_id FROM cards;
INSERT INTO search(title, body, kind, ref, deck_id)
  SELECT COALESCE(json_extract(payload, '$.stem'), ''), COALESCE(json_extract(payload, '$.explanation'), ''), 'question', CAST(id AS TEXT), deck_id FROM questions;
INSERT INTO search(title, body, kind, ref, deck_id)
  SELECT name, COALESCE(summary, ''), 'concept', CAST(id AS TEXT), deck_id FROM concepts;
INSERT INTO search(title, body, kind, ref, deck_id)
  SELECT CASE kind WHEN 'guide' THEN 'Study guide' ELSE 'Summary' END, content, 'guide', CAST(id AS TEXT), deck_id FROM docs;
`);
}

export function runMigrations() {
  const current = Number(getSetting('schema_version') ?? '0');
  for (const m of MIGRATIONS) {
    if (m.id <= current) continue;
    try {
      m.up();
    } catch (e) {
      throw new Error(`Database migration ${m.id} (${m.name}) failed: ${e instanceof Error ? e.message : e}`, { cause: e });
    }
    setSetting('schema_version', String(m.id));
  }
}
runMigrations();

export function getSetting(key: string): string | undefined {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? undefined;
}

export function setSetting(key: string, value: string | null) {
  if (value === null || value === '') db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  else db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

// ---------------------------------------------------------------- daily goals
/** User overrides for the daily study plan. null = follow the automatic exam-driven ramp. */
export interface DailyGoals {
  newPerDay: number | null;
  practicePerDay: number | null;
}
export const DEFAULT_GOALS: DailyGoals = { newPerDay: null, practicePerDay: null };
/** Whole numbers 0..500; anything else (or absent) means "auto". 0 = deliberately none. */
function clampGoal(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  const n = Math.round(v);
  if (n < 0 || n > 500) return null;
  return n;
}
export function dailyGoals(): DailyGoals {
  try {
    const raw = getSetting('goals');
    if (!raw) return { ...DEFAULT_GOALS };
    const g = JSON.parse(raw) as Record<string, unknown>;
    return { newPerDay: clampGoal(g.newPerDay), practicePerDay: clampGoal(g.practicePerDay) };
  } catch {
    return { ...DEFAULT_GOALS };
  }
}
export function setDailyGoals(g: { newPerDay?: unknown; practicePerDay?: unknown }): DailyGoals {
  const next: DailyGoals = { newPerDay: clampGoal(g.newPerDay), practicePerDay: clampGoal(g.practicePerDay) };
  setSetting('goals', JSON.stringify(next));
  return next;
}

export const nowIso = () => new Date().toISOString();
