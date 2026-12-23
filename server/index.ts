/** Local server (sandbox / your own computer). On Vercel, api/index.ts serves the same app instead. */
import app, { purgeOldTrash } from './app.ts';
import { authRequired } from './auth.ts';

// Crash safety net: nothing in production should die silently. An uncaught exception is
// logged and the process exits so the platform restarts it instead of limping on in an
// unknown state. Unhandled rejections are logged and served around — but if they pile up
// past the guard's threshold, the process exits for the same clean restart.
import { createRejectionGuard } from './fatal.ts';
const rejectionGuard = createRejectionGuard();
process.on('unhandledRejection', (reason) => {
  console.error('[fatal] unhandled rejection:', reason instanceof Error ? (reason.stack ?? reason.message) : reason);
  rejectionGuard(reason);
});
process.on('uncaughtException', (err) => {
  console.error('[fatal] uncaught exception:', err.stack ?? err.message);
  process.exit(1);
});
import { db } from './db.ts';
import { aiEnabled, probeOllama, providerChain, startOllamaDiscovery } from './llm.ts';
import { resumePending } from './ingest.ts';
import { resumeSavant } from './savant.ts';
import { runReminderSweep } from './push.ts';
import { seedDemoDeckIfEmpty } from './seedDemo.ts';
import { repairAllAttribution } from './store.ts';
import { autoBackupEnabled, runAutoBackup } from './backup.ts';
import { CLOUD_DB, VERSION } from './env.ts';

// keep the main database file current, so a copy of the data folder is always complete
if (!CLOUD_DB) {
  setInterval(() => {
    try {
      db.pragma('wal_checkpoint(PASSIVE)');
    } catch {
      /* busy — next time */
    }
  }, 30_000).unref();
}

const port = Number(process.env.PORT || 3000);
app.listen(port, '0.0.0.0', () => {
  // Probe local Ollama before the banner so "AI: …" is accurate. Deployed instances
  // (Vercel / cloud DB) skip the probe's fetch entirely — their chain never changes (llm.ts).
  void probeOllama(true).then(() => {
    startOllamaDiscovery();
    const ai = aiEnabled() ? (providerChain().every((p) => p.source === 'ollama') ? 'Ollama (local)' : 'on') : 'offline generator';
    console.log(`Lumen v${VERSION} running on http://0.0.0.0:${port}  (data: ${process.env.LUMEN_DATA_DIR ?? 'data'}, AI: ${ai}${CLOUD_DB ? ', cloud database' : ''})`);
    if (!authRequired) console.warn('[auth] NO PASSWORD SET — anyone who can reach this URL has full access. Set LUMEN_PASSWORD to lock it.');
    seedDemoDeckIfEmpty(); // first run on an empty database: drop in the demo deck so there's something to practice with
    purgeOldTrash(); // deleted-deck snapshots (and their parked files) age out after30 days
    try {
      repairAllAttribution(); // heal question/card/concept page attribution from their quotes/evidence
    } catch {
      /* best-effort; Walkthrough loading re-runs the per-material repair */
    }
    resumePending();
    resumeSavant();

    // Daily auto-backup (LUMEN_AUTO_BACKUP_DIR): one file per day, newest N kept. The
    // 20h skip inside runAutoBackup makes the 6h tick behave like a daily sweep that
    // also catches hosts which restart often.
    if (autoBackupEnabled()) {
      const tick = () =>
        runAutoBackup()
          .then((f) => f && console.log(`[backup] auto → ${f}`))
          .catch((e) => console.warn('[backup] auto failed', e instanceof Error ? e.message : e));
      tick();
      setInterval(tick, 6 * 3600_000).unref();
    }
  });
});

// Browser push reminders: one pass a minute, each pass only nudges browsers whose
// local reminder time just arrived (and at most once per browser per local day).
setInterval(() => {
  runReminderSweep().catch((e) => console.warn('[push] sweep failed', e instanceof Error ? e.message : e));
}, 60_000).unref();
