/**
 * Cloud database: a Turso (libSQL) database reached over the network, behind the same
 * synchronous API the app already uses locally (better-sqlite3).
 *
 * Remote connections are "streams" that the server expires after a few idle seconds, so this
 * wrapper reopens the connection when it has been idle, re-applies per-connection settings,
 * and retries a statement once if the stream was dropped. It also strips the `_metadata`
 * field libSQL adds to every row, so rows look exactly like they do locally.
 */
import { createRequire } from 'node:module';
import type BetterSqlite3 from 'better-sqlite3';

const require = createRequire(import.meta.url);

type Conn = {
  prepare(sql: string): { run(...a: unknown[]): { changes: number; lastInsertRowid: number | bigint }; get(...a: unknown[]): unknown; all(...a: unknown[]): unknown[] };
  exec(sql: string): void;
  pragma(s: string, o?: unknown): unknown;
  transaction<F extends (...a: never[]) => unknown>(fn: F): F;
  close(): void;
};

const IDLE_MS = 3_000; // reopen before the server-side stream can expire
// only errors where the statement certainly did not run (safe to retry)
const CONN_ERR = /STREAM_EXPIRED|stream has expired|stream not found|invalid baton|ECONNRESET|ECONNREFUSED|socket hang up|connection (reset|closed|refused)|broken pipe/i;

export function openRemoteDb(url: string, authToken: string | undefined): BetterSqlite3.Database {
  const Libsql = require('libsql') as new (url: string, opts: { authToken?: string }) => Conn;
  let conn: Conn | null = null;
  let lastUse = 0;
  let depth = 0; // > 0 while inside a transaction: never swap connections mid-transaction
  let cache = new Map<string, ReturnType<Conn['prepare']>>();

  const open = () => {
    try {
      conn?.close();
    } catch {
      /* already gone */
    }
    conn = new Libsql(url, { authToken });
    cache = new Map();
    conn.exec('PRAGMA foreign_keys = ON');
    lastUse = Date.now();
  };
  const current = () => {
    if (!conn || (depth === 0 && Date.now() - lastUse > IDLE_MS)) open();
    return conn!;
  };
  const stmt = (sql: string) => {
    const c = current();
    let s = cache.get(sql);
    if (!s) {
      s = c.prepare(sql);
      cache.set(sql, s);
    }
    return s;
  };
  function withRetry<T>(fn: () => T): T {
    try {
      return fn();
    } catch (e) {
      if (depth > 0 || !CONN_ERR.test(String((e as Error)?.message ?? e))) throw e;
      open();
      return fn();
    } finally {
      lastUse = Date.now();
    }
  }
  const strip = <T>(row: T): T => {
    if (row && typeof row === 'object' && '_metadata' in row) delete (row as Record<string, unknown>)['_metadata'];
    return row;
  };

  const db = {
    prepare(sql: string) {
      return {
        run: (...a: unknown[]) => withRetry(() => stmt(sql).run(...a)),
        get: (...a: unknown[]) => withRetry(() => strip(stmt(sql).get(...a))),
        all: (...a: unknown[]) =>
          withRetry(() =>
            stmt(sql)
              .all(...a)
              .map(strip),
          ),
      };
    },
    exec(sql: string) {
      withRetry(() => current().exec(sql));
      return db;
    },
    pragma(s: string, o?: unknown) {
      return withRetry(() => current().pragma(s, o));
    },
    transaction<F extends (...a: never[]) => unknown>(fn: F): F {
      return ((...args: Parameters<F>) => {
        if (depth > 0) return fn(...args); // nested: run inside the outer transaction
        const c = current(); // fresh connection before BEGIN
        depth++;
        try {
          return c.transaction(fn)(...args);
        } finally {
          depth--;
          lastUse = Date.now();
        }
      }) as F;
    },
    serialize() {
      throw new Error('Backups are not available with the cloud database.');
    },
    close() {
      conn?.close();
      conn = null;
    },
  };
  return db as unknown as BetterSqlite3.Database;
}
