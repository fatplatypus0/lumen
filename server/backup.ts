/**
 * Backup & restore: everything Lumen knows (database + uploaded files) in one ".lumen" file on the user's computer.
 *
 * Why: this app can run in a disposable sandbox that is reset to an older snapshot (and gets a new address) at
 * any time. Data created after that snapshot is lost and browser storage doesn't survive the address change, so
 * the only place that reliably keeps a student's decks is a file they download.
 *
 * Format (gzipped): "LUMEN-BACKUP 1\n" then entries, each = one JSON header line {"name","size"} + `size` raw bytes.
 * The first entry is manifest.json, the second lumen.db (a consistent snapshot), then files/<name> for each upload.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { PassThrough } from 'node:stream';
import type { Request, Response, NextFunction } from 'express';
import { db, FILE_DIR, getSetting, rebuildSearchIndex, setSetting } from './db.ts';

const MAGIC = 'LUMEN-BACKUP 1\n';

export class BackupError extends Error {}

// ---------------------------------------------------------------- "unsaved changes" tracking
/** Any change through the API marks the data as not backed up (cheap: only writes when the flag isn't set yet). */
export function trackChanges(req: Request, _res: Response, next: NextFunction) {
  if (req.method !== 'GET' && req.path.startsWith('/api/') && !req.path.startsWith('/api/backup') && req.path !== '/api/appearance') {
    if (!getSetting('backup_dirty_since')) setSetting('backup_dirty_since', new Date().toISOString());
  }
  next();
}

export function backupStatus() {
  const decks = (db.prepare('SELECT COUNT(*) AS n FROM decks').get() as { n: number }).n;
  return { dirtySince: getSetting('backup_dirty_since') ?? null, lastBackupAt: getSetting('backup_last_at') ?? null, decks };
}

// ---------------------------------------------------------------- create
export async function sendBackup(res: Response) {
  const snapshot = db.serialize(); // consistent copy of the whole database, including WAL contents
  const files = fs.existsSync(FILE_DIR) ? fs.readdirSync(FILE_DIR).filter((f) => fs.statSync(path.join(FILE_DIR, f)).isFile()) : [];
  const decks = db.prepare('SELECT title FROM decks ORDER BY id').all() as { title: string }[];
  const manifest = Buffer.from(JSON.stringify({ app: 'lumen', version: 1, created_at: new Date().toISOString(), decks: decks.map((d) => d.title), files: files.length }));
  const stamp = new Date().toISOString().slice(0, 16).replace('T', '_').replace(':', '-');
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="lumen-backup-${stamp}.lumen"`);
  res.setHeader('Cache-Control', 'no-store');

  const out = new PassThrough();
  const done = pipeline(out, zlib.createGzip({ level: 6 }), res);
  const write = (b: Buffer | string) => (out.write(b) ? Promise.resolve() : new Promise<void>((r) => out.once('drain', () => r())));
  const header = (name: string, size: number) => write(JSON.stringify({ name, size }) + '\n');

  await write(MAGIC);
  await header('manifest.json', manifest.length);
  await write(manifest);
  await header('lumen.db', snapshot.length);
  await write(snapshot);
  for (const f of files) {
    const p = path.join(FILE_DIR, f);
    await header(`files/${f}`, fs.statSync(p).size);
    for await (const chunk of fs.createReadStream(p)) await write(chunk as Buffer);
  }
  out.end();
  await done;
  setSetting('backup_last_at', new Date().toISOString());
  setSetting('backup_dirty_since', null);
}

// ---------------------------------------------------------------- restore
/** Read a sequential archive from a (decompressed) file on disk. */
function* entries(file: string): Generator<{ name: string; size: number; offset: number }> {
  const fd = fs.openSync(file, 'r');
  try {
    const total = fs.fstatSync(fd).size;
    const readLine = (pos: number): [string, number] => {
      const buf = Buffer.alloc(4096);
      const n = fs.readSync(fd, buf, 0, buf.length, pos);
      const nl = buf.subarray(0, n).indexOf(10);
      if (nl < 0) throw new BackupError('This backup file is damaged.');
      return [buf.subarray(0, nl).toString('utf8'), pos + nl + 1];
    };
    const [magic, start] = readLine(0);
    if (magic + '\n' !== MAGIC) throw new BackupError('That isn’t a Lumen backup file.');
    let pos = start;
    while (pos < total) {
      const [line, after] = readLine(pos);
      let h: { name?: unknown; size?: unknown };
      try {
        h = JSON.parse(line);
      } catch {
        throw new BackupError('This backup file is damaged.');
      }
      if (typeof h.name !== 'string' || typeof h.size !== 'number' || h.size < 0 || after + h.size > total) throw new BackupError('This backup file is damaged or incomplete.');
      yield { name: h.name, size: h.size, offset: after };
      pos = after + h.size;
    }
  } finally {
    fs.closeSync(fd);
  }
}

function copyOut(src: string, offset: number, size: number, dest: string) {
  const fd = fs.openSync(src, 'r');
  const out = fs.openSync(dest, 'w');
  try {
    const buf = Buffer.alloc(1 << 20);
    let left = size;
    let pos = offset;
    while (left > 0) {
      const n = fs.readSync(fd, buf, 0, Math.min(buf.length, left), pos);
      if (n <= 0) throw new BackupError('This backup file is incomplete.');
      fs.writeSync(out, buf, 0, n);
      left -= n;
      pos += n;
    }
  } finally {
    fs.closeSync(fd);
    fs.closeSync(out);
  }
}

/** Replace everything in Lumen with the contents of a backup file. Returns what was restored. */
export async function restoreBackup(uploaded: string) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-restore-'));
  try {
    const raw = path.join(work, 'raw');
    try {
      await pipeline(fs.createReadStream(uploaded), zlib.createGunzip(), fs.createWriteStream(raw));
    } catch {
      throw new BackupError('That isn’t a Lumen backup file (or it is damaged).');
    }
    const staged = path.join(work, 'files');
    fs.mkdirSync(staged);
    let dbFile: string | null = null;
    let manifest: { decks?: string[] } = {};
    const fileNames: string[] = [];
    for (const e of entries(raw)) {
      if (e.name === 'manifest.json') {
        const t = path.join(work, 'manifest.json');
        copyOut(raw, e.offset, e.size, t);
        manifest = JSON.parse(fs.readFileSync(t, 'utf8'));
      } else if (e.name === 'lumen.db') {
        dbFile = path.join(work, 'lumen.db');
        copyOut(raw, e.offset, e.size, dbFile);
      } else if (e.name.startsWith('files/')) {
        const base = path.basename(e.name);
        if (!/^[\w.-]+$/.test(base)) continue; // never write outside the files folder
        copyOut(raw, e.offset, e.size, path.join(staged, base));
        fileNames.push(base);
      }
    }
    if (!dbFile) throw new BackupError('This backup file has no data in it.');

    db.exec(`ATTACH DATABASE '${dbFile.replace(/'/g, "''")}' AS bk`);
    try {
      const has = (schema: string, t: string) => !!db.prepare(`SELECT 1 FROM ${schema}.sqlite_master WHERE type = 'table' AND name = ?`).get(t);
      if (!has('bk', 'decks')) throw new BackupError('That backup doesn’t contain any Lumen decks.');
      // The FTS virtual table and its shadow tables (search_data, search_idx, …) must be skipped:
      // SQLite forbids writing shadow tables directly ("table search_data may not be modified"),
      // which would abort the whole restore. The index is rebuilt from source tables afterwards.
      const tables = (db.prepare("SELECT name FROM main.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[])
        .map((r) => r.name)
        .filter((t) => t !== 'search' && !t.startsWith('search_'));
      const cols = (schema: string, t: string) => (db.prepare(`PRAGMA ${schema}.table_info("${t}")`).all() as { name: string }[]).map((c) => c.name);
      db.pragma('foreign_keys = OFF');
      try {
        db.transaction(() => {
          for (const t of tables) {
            db.prepare(`DELETE FROM main."${t}"`).run();
            if (!has('bk', t)) continue; // older backup without this table (e.g. before Savant Mode)
            const theirs = new Set(cols('bk', t));
            const common = cols('main', t).filter((c) => theirs.has(c));
            const list = common.map((c) => `"${c}"`).join(', ');
            db.prepare(`INSERT INTO main."${t}" (${list}) SELECT ${list} FROM bk."${t}"`).run();
          }
        })();
      } finally {
        db.pragma('foreign_keys = ON');
      }
    } finally {
      db.exec('DETACH DATABASE bk');
    }
    rebuildSearchIndex(); // the copy loop skips FTS tables; rebuild so search matches the restored data
    fs.mkdirSync(FILE_DIR, { recursive: true });
    for (const f of fileNames) fs.copyFileSync(path.join(staged, f), path.join(FILE_DIR, f));
    db.pragma('wal_checkpoint(TRUNCATE)');
    setSetting('backup_dirty_since', null);
    setSetting('backup_last_at', new Date().toISOString());
    const decks = (db.prepare('SELECT COUNT(*) AS n FROM decks').get() as { n: number }).n;
    return { decks, files: fileNames.length, titles: manifest.decks ?? [] };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
    fs.rmSync(uploaded, { force: true });
  }
}
