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
import { DATA_DIR, db, FILE_DIR, getSetting, rebuildSearchIndex, setSetting } from './db.ts';
import { LOCAL_STORAGE } from './env.ts';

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
  const dir = backupHome();
  return {
    dirtySince: getSetting('backup_dirty_since') ?? null,
    lastBackupAt: getSetting('backup_last_at') ?? null,
    decks,
    autoBackup: LOCAL_STORAGE && dir ? { dir, keep: autoBackupKeep(), lastAt: getSetting('auto_backup_last_at') ?? null } : undefined,
  };
}

// ---------------------------------------------------------------- create
/** Write the uncompressed archive into `out`; the caller owns the stream (end + compress). */
async function writeArchive(out: NodeJS.WritableStream) {
  const snapshot = db.serialize(); // consistent copy of the whole database, including WAL contents
  const files = fs.existsSync(FILE_DIR) ? fs.readdirSync(FILE_DIR).filter((f) => fs.statSync(path.join(FILE_DIR, f)).isFile()) : [];
  const decks = db.prepare('SELECT title FROM decks ORDER BY id').all() as { title: string }[];
  const manifest = Buffer.from(JSON.stringify({ app: 'lumen', version: 1, created_at: new Date().toISOString(), decks: decks.map((d) => d.title), files: files.length }));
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
}

export async function sendBackup(res: Response) {
  const stamp = new Date().toISOString().slice(0, 16).replace('T', '_').replace(':', '-');
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="lumen-backup-${stamp}.lumen"`);
  res.setHeader('Cache-Control', 'no-store');

  const out = new PassThrough();
  const done = pipeline(out, zlib.createGzip({ level: 6 }), res);
  await writeArchive(out);
  out.end();
  await done;
  setSetting('backup_last_at', new Date().toISOString());
  setSetting('backup_dirty_since', null);
}

// ---------------------------------------------------------------- daily auto-backup (rotation)
/** Where automatic backups go; unset = a "backups" folder beside the database. */
function autoBackupDir(): string | null {
  const dir = process.env.LUMEN_AUTO_BACKUP_DIR?.trim();
  return dir || null;
}

/**
 * The folder backup files live in: LUMEN_AUTO_BACKUP_DIR when set, otherwise
 * `<data dir>/backups` — so daily rotation and pre-restore snapshots work with zero config.
 */
function backupHome(): string {
  return autoBackupDir() ?? path.join(DATA_DIR, 'backups');
}

/** How many auto-backups to keep (default 7). */
function autoBackupKeep(): number {
  const n = Number(process.env.LUMEN_AUTO_BACKUP_KEEP);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 7;
}

export function autoBackupEnabled(): boolean {
  return LOCAL_STORAGE; // cloud databases keep themselves; local disks rotate into backupHome()
}

/**
 * Write one .lumen file into LUMEN_AUTO_BACKUP_DIR and prune to the newest
 * LUMEN_AUTO_BACKUP_KEEP (default 7). Skips when already run in the last 20 hours so a
 * frequently-restarting host still produces roughly one backup a day. Returns the file
 * path, or null when disabled or skipped.
 */
export async function runAutoBackup(): Promise<string | null> {
  if (!LOCAL_STORAGE) return null;
  const dir = backupHome();
  const last = getSetting('auto_backup_last_at');
  if (last && Date.now() - Date.parse(last) < 20 * 3600_000) return null;

  const stamp = new Date().toISOString().slice(0, 16).replace('T', '_').replace(':', '-');
  const final = path.join(dir, `lumen-backup-${stamp}.lumen`);
  await writeBackupFile(final);

  // Prune: newest N by mtime win; never touch the file we just wrote or the
  // pre-restore safety snapshots (those rotate on their own schedule).
  const keep = autoBackupKeep();
  const old = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.lumen') && !f.startsWith('.') && !f.startsWith('lumen-pre-restore-'))
    .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t)
    .slice(keep)
    .map((x) => path.join(dir, x.f));
  for (const f of old) fs.rmSync(f, { force: true });

  setSetting('auto_backup_last_at', new Date().toISOString());
  setSetting('backup_last_at', new Date().toISOString());
  setSetting('backup_dirty_since', null);
  return final;
}

/** Write a complete .lumen archive to `dest` atomically (temp file, fsync-free rename). */
export async function writeBackupFile(dest: string): Promise<void> {
  const dir = path.dirname(dest);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.partial-${process.pid}-${path.basename(dest)}`);
  const raw = new PassThrough();
  const done = pipeline(raw, zlib.createGzip({ level: 6 }), fs.createWriteStream(tmp));
  try {
    await writeArchive(raw);
    raw.end();
    await done;
    fs.renameSync(tmp, dest);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

// ---------------------------------------------------------------- pre-restore safety snapshot
/** How many `lumen-pre-restore-*` snapshots to keep (newest win). */
const SAFETY_KEEP = 3;

/**
 * Snapshot the data exactly as it is now, just before a restore replaces it. Restoring a
 * wrong or outdated file is the one operation that could otherwise destroy everything
 * newer with no undo, so restore always writes this first and refuses to proceed if it
 * can't. Lives in the same folder as the auto-backups (and rotates independently).
 */
export async function writeSafetyBackup(): Promise<string> {
  const dir = backupHome();
  const stamp = new Date().toISOString().slice(0, 23).replace(/[:T]/g, '-');
  let dest = path.join(dir, `lumen-pre-restore-${stamp}.lumen`);
  for (let n = 2; fs.existsSync(dest); n++) dest = path.join(dir, `lumen-pre-restore-${stamp}-${n}.lumen`); // same-millisecond collisions
  await writeBackupFile(dest);
  const old = fs
    .readdirSync(dir)
    .filter((f) => f.startsWith('lumen-pre-restore-') && f.endsWith('.lumen'))
    .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t)
    .slice(SAFETY_KEEP)
    .map((x) => path.join(dir, x.f));
  for (const f of old) fs.rmSync(f, { force: true });
  return dest;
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

    let safety = ''; // pre-restore snapshot path, reported back to the caller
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

      // Safety net: snapshot the data we are about to replace BEFORE touching anything.
      // If the snapshot can't be written the restore refuses to run (nothing changed yet).
      try {
        safety = await writeSafetyBackup();
      } catch (e) {
        throw new BackupError(`Could not snapshot the current data before restoring, so nothing was changed (${e instanceof Error ? e.message : String(e)}).`);
      }

      // Uploads first: the database switch below is the point of no return. Old files are
      // never deleted, so staged copies landing early are harmless orphans if the swap fails.
      fs.mkdirSync(FILE_DIR, { recursive: true });
      for (const f of fileNames) fs.copyFileSync(path.join(staged, f), path.join(FILE_DIR, f));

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
    db.pragma('wal_checkpoint(TRUNCATE)');
    setSetting('backup_dirty_since', null);
    setSetting('backup_last_at', new Date().toISOString());
    const decks = (db.prepare('SELECT COUNT(*) AS n FROM decks').get() as { n: number }).n;
    return { decks, files: fileNames.length, titles: manifest.decks ?? [], safetyBackup: path.basename(safety) };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
    fs.rmSync(uploaded, { force: true });
  }
}
