// F10: Offline queues (SQLite): expenses (Purchaser) and task submissions
// (Site Manager).
//
// Stores what was captured while the device is offline. Each row carries a
// client-generated UUID for idempotency (the server deduplicates on it).
//
// ONE rule decides whether a new entry may be queued, for both queues together:
// canEnqueue(). At 100 pending entries, or when the oldest pending entry is
// older than 72 hours, no NEW entry is accepted, the user must sync first.
// Pending entries are never deleted for being old: they still sync.
//
// Status lifecycle: pending → synced  (purged after sync)
//                          → rejected (kept so the user sees the reason)
//
// Task submissions (offline_task_updates) follow the same life cycle, with
// upper-case status values. A task has at most ONE pending update: a newer one
// replaces it (the server allows one pending-review row per task anyway).
// The photo is a file in the app's documents folder; only its path is stored,
// never the image bytes (a 10 MB Base64 row would slow every query).

import * as SQLite from "expo-sqlite";

const DB_NAME = "offline_queue.db";
const DEFAULT_MAX_PENDING = 100;
const MAX_AGE_MS = 72 * 60 * 60 * 1000; // 72 hours

// Dev-only: EXPO_PUBLIC_QUEUE_LIMIT=3 lowers the limit so the "queue full" path
// can be tested by hand without queueing 100 entries. Ignored in release builds.
function resolveMaxPending() {
  const override = Number(process.env.EXPO_PUBLIC_QUEUE_LIMIT);
  const isDev = typeof __DEV__ !== "undefined" && __DEV__;
  return isDev && Number.isInteger(override) && override > 0 ? override : DEFAULT_MAX_PENDING;
}
const MAX_PENDING = resolveMaxPending();

// N1: where lib/sync/server-clock.js keeps { serverTimeMs, deviceTimeMs } in app_kv.
export const SERVER_CLOCK_KEY = "server_clock";

let db = null;

// one connection, kept for the life of the app
// expo-sqlite shares ONE native connection per database file. Opening the file
// again hands back that same connection, and when an older JavaScript handle
// to it is garbage-collected it CLOSES the shared connection. Every later query
// then fails with "NativeDatabase.prepareSync ... NullPointerException" (seen
// on a phone when tapping "Save offline"). So the file is opened once and the
// handle is never replaced. If the connection is closed anyway, reopen a
// fresh, private one and retry the query once.
function isClosedConnectionError(error) {
  return /NativeDatabase|NullPointerException|closed database|database is closed/i.test(String(error?.message ?? error));
}

function guarded(call) {
  try {
    return call(db);
  } catch (error) {
    if (!isClosedConnectionError(error)) throw error;
    console.log("[F10] offline storage connection was closed; reopening it");
    db = SQLite.openDatabaseSync(DB_NAME, { useNewConnection: true });
    return call(db);
  }
}

const run = (sql, params = []) => guarded((d) => d.runSync(sql, params));
const first = (sql, params = []) => guarded((d) => d.getFirstSync(sql, params));
const all = (sql, params = []) => guarded((d) => d.getAllSync(sql, params));
const exec = (sql) => guarded((d) => d.execSync(sql));

export function initDb() {
  if (!db) db = SQLite.openDatabaseSync(DB_NAME); // never re-opened: see above
  exec(`
    CREATE TABLE IF NOT EXISTS offline_expenses (
      uuid          TEXT PRIMARY KEY NOT NULL,
      payload       TEXT NOT NULL,
      status        TEXT NOT NULL DEFAULT 'pending',
      created_at    TEXT NOT NULL,
      synced_at     TEXT,
      reject_code   TEXT,
      reject_message TEXT,
      last_server_seen_at TEXT
    );
  `);
  exec(`
    CREATE TABLE IF NOT EXISTS offline_task_updates (
      update_id        TEXT PRIMARY KEY NOT NULL,
      task_id          TEXT NOT NULL,
      user_id          TEXT NOT NULL,
      photo_path       TEXT NOT NULL,
      server_photo_url TEXT,
      note             TEXT,
      created_at       TEXT NOT NULL,
      sync_status      TEXT NOT NULL DEFAULT 'PENDING',
      error_code       TEXT,
      error_message    TEXT,
      last_server_seen_at TEXT
    );
  `);
  // Daily check-ins (Site Manager). Photos are files in the documents folder
  // (paths in photo_paths); server_photo_urls fills in as each one uploads.
  exec(`
    CREATE TABLE IF NOT EXISTS offline_checkins (
      client_id         TEXT PRIMARY KEY NOT NULL,
      user_id           TEXT NOT NULL,
      project_id        TEXT NOT NULL,
      checkin_date      TEXT NOT NULL,
      slot              TEXT NOT NULL,
      captured_at       TEXT NOT NULL,
      site_status       TEXT NOT NULL,
      summary           TEXT NOT NULL,
      issues            TEXT,
      needs_pm_action   INTEGER NOT NULL DEFAULT 0,
      task_ids          TEXT NOT NULL DEFAULT '[]',
      photo_paths       TEXT NOT NULL DEFAULT '[]',
      server_photo_urls TEXT NOT NULL DEFAULT '[]',
      created_at        TEXT NOT NULL,
      sync_status       TEXT NOT NULL DEFAULT 'PENDING',
      error_code        TEXT,
      error_message     TEXT,
      last_server_seen_at TEXT
    );
  `);
  // Site visits (Site Manager, A3): the check-in and the crew sheet together. The photos are files in the documents
  // folder (photo_paths); server_photo_keys fills in as each one uploads. `payload` is the visit as the person filled it
  // in (check-in, lines with photo numbers); sync swaps the photo numbers for the server's keys.
  exec(`
    CREATE TABLE IF NOT EXISTS offline_visits (
      client_id         TEXT PRIMARY KEY NOT NULL,
      user_id           TEXT NOT NULL,
      project_id        TEXT NOT NULL,
      visit             TEXT NOT NULL,
      work_date         TEXT NOT NULL,
      captured_at       TEXT NOT NULL,
      payload           TEXT NOT NULL,
      photo_paths       TEXT NOT NULL DEFAULT '[]',
      server_photo_keys TEXT NOT NULL DEFAULT '[]',
      created_at        TEXT NOT NULL,
      sync_status       TEXT NOT NULL DEFAULT 'PENDING',
      error_code        TEXT,
      error_message     TEXT,
      last_server_seen_at TEXT
    );
  `);
  // Disputes (Site Manager, D2): a claim saved on the phone. At most one photo file; its server key fills in when it uploads.
  exec(`
    CREATE TABLE IF NOT EXISTS offline_disputes (
      client_id        TEXT PRIMARY KEY NOT NULL,
      user_id          TEXT NOT NULL,
      worker_id        TEXT NOT NULL,
      type             TEXT NOT NULL,
      work_date        TEXT,
      payload          TEXT NOT NULL,
      photo_path       TEXT,
      server_photo_key TEXT,
      created_at       TEXT NOT NULL,
      sync_status      TEXT NOT NULL DEFAULT 'PENDING',
      error_code       TEXT,
      error_message    TEXT
    );
  `);
  // Offline-first (app opens and shows your work with no connection):
  //   app_kv        small settings, e.g. the saved sign-in
  //   api_cache     the last answer the server gave for each screen, per user
  //   offline_scans receipt photos waiting to be uploaded for reading (OCR)
  exec(`
    CREATE TABLE IF NOT EXISTS app_kv (
      key   TEXT PRIMARY KEY NOT NULL,
      value TEXT NOT NULL
    );
  `);
  exec(`
    CREATE TABLE IF NOT EXISTS api_cache (
      key      TEXT NOT NULL,
      user_id  TEXT NOT NULL,
      body     TEXT NOT NULL,
      saved_at TEXT NOT NULL,
      PRIMARY KEY (key, user_id)
    );
  `);
  exec(`
    CREATE TABLE IF NOT EXISTS offline_scans (
      scan_id       TEXT PRIMARY KEY NOT NULL,
      user_id       TEXT NOT NULL,
      file_path     TEXT NOT NULL,
      file_name     TEXT NOT NULL,
      file_type     TEXT NOT NULL,
      mime_type     TEXT NOT NULL,
      context       TEXT NOT NULL,
      created_at    TEXT NOT NULL,
      sync_status   TEXT NOT NULL DEFAULT 'PENDING',
      error_message TEXT
    );
  `);
  // A readable line for each queued item (vendor, task name, project, amount),
  // written when it is saved and stamped synced_at when the server accepts it.
  // The queue rows themselves are deleted right after a sync and do not all
  // carry a name (a task update only has its task id), so this is what the
  // "Sync complete" pop-up and the "Recently synced" list read. Display only:
  // nothing is sent from here.
  exec(`
    CREATE TABLE IF NOT EXISTS sync_labels (
      item_id    TEXT PRIMARY KEY NOT NULL,
      user_id    TEXT NOT NULL,
      kind       TEXT NOT NULL,
      title      TEXT NOT NULL,
      project    TEXT,
      amount     REAL,
      created_at TEXT NOT NULL,
      synced_at  TEXT
    );
  `);
  // N1: phones that already have these tables get the new column. Safe on every start.
  for (const table of ["offline_expenses", "offline_task_updates", "offline_checkins"]) {
    addColumnIfMissing(table, "last_server_seen_at", "TEXT");
  }
  purgeExpired();
}

// ALTER TABLE ... ADD COLUMN fails if the column exists, so look first.
function addColumnIfMissing(table, column, type) {
  const columns = all(`PRAGMA table_info(${table});`);
  if (!columns.some((c) => c.name === column)) exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type};`);
}

// N1: the newest server time this phone has heard (ISO text), or null if it never
// reached the server. Saved on each queued row so the server can spot a clock
// turned back. Never throws: a queue write must not fail because of this.
function lastServerSeenNow() {
  try {
    const saved = JSON.parse(kvGet(SERVER_CLOCK_KEY) || "null");
    return Number.isFinite(saved?.serverTimeMs) ? new Date(saved.serverTimeMs).toISOString() : null;
  } catch {
    return null;
  }
}

// Tidy up finished business older than 72 hours (rejected and synced rows).
// PENDING rows are never deleted here: dropping someone's unsent work because
// it is old would lose data, and the server decides what to do with it.
export function purgeExpired() {
  if (!db) return;
  const cutoff = new Date(Date.now() - MAX_AGE_MS).toISOString();
  run("DELETE FROM offline_expenses WHERE created_at < ? AND status != 'pending';", [cutoff]);
  run("DELETE FROM offline_task_updates WHERE created_at < ? AND sync_status != 'PENDING';", [cutoff]);
  run("DELETE FROM offline_scans WHERE created_at < ? AND sync_status != 'PENDING';", [cutoff]);
  run("DELETE FROM offline_checkins WHERE created_at < ? AND sync_status != 'PENDING';", [cutoff]);
  run("DELETE FROM offline_visits WHERE created_at < ? AND sync_status != 'PENDING';", [cutoff]);
  run("DELETE FROM offline_disputes WHERE created_at < ? AND sync_status != 'PENDING';", [cutoff]);
  // Labels: synced ones leave the "Recently synced" list after 72 hours; a label
  // whose item is no longer queued and never synced (replaced, dismissed) goes now.
  run("DELETE FROM sync_labels WHERE synced_at IS NOT NULL AND synced_at < ?;", [cutoff]);
  run(
    `DELETE FROM sync_labels WHERE synced_at IS NULL AND item_id NOT IN (
       SELECT uuid FROM offline_expenses UNION SELECT update_id FROM offline_task_updates
       UNION SELECT client_id FROM offline_checkins UNION SELECT client_id FROM offline_visits
       UNION SELECT client_id FROM offline_disputes
       UNION SELECT scan_id FROM offline_scans);`
  );
}

// sync labels (display only)

// Remember how to name a queued item. Never throws: a missing label only means
// the pop-up and the list show a generic line, the item itself still syncs.
// kind: "expense" | "task_update" | "daily_checkin" | "scan"
/**
 * @param {{ itemId: string, userId?: string | null, kind: string, title: string,
 *           project?: string | null, amount?: number | null, now?: Date }} label
 */
export function labelSyncItem({ itemId, userId, kind, title, project = null, amount = null, now = new Date() }) {
  if (!db || !itemId || !userId || !title) return;
  try {
    const value = amount === null || amount === undefined || !Number.isFinite(Number(amount)) ? null : Number(amount);
    run(
      `INSERT OR REPLACE INTO sync_labels (item_id, user_id, kind, title, project, amount, created_at, synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL);`,
      [itemId, userId, kind, String(title), project ? String(project) : null, value, now.toISOString()]
    );
  } catch {
    // cosmetic only
  }
}

// Stamp a label synced and return it ({ kind, title, project, amount, syncedAt })
// for the pop-up, or null when the item was queued before labels existed.
export function markLabelSynced(itemId, now = new Date()) {
  if (!db) return null;
  try {
    run("UPDATE sync_labels SET synced_at = ? WHERE item_id = ?;", [now.toISOString(), itemId]);
    const row = first("SELECT kind, title, project, amount, synced_at FROM sync_labels WHERE item_id = ?;", [itemId]);
    return row ? { kind: row.kind, title: row.title, project: row.project, amount: row.amount, syncedAt: row.synced_at } : null;
  } catch {
    return null;
  }
}

// What this person's phone sent in the last 72 hours, newest first.
export function getRecentSynced(userId, now = Date.now(), limit = 50) {
  if (!db || !userId) return [];
  const cutoff = new Date(now - MAX_AGE_MS).toISOString();
  return all(
    `SELECT item_id, kind, title, project, amount, created_at, synced_at FROM sync_labels
      WHERE user_id = ? AND synced_at IS NOT NULL AND synced_at >= ?
      ORDER BY synced_at DESC LIMIT ?;`,
    [userId, cutoff, limit]
  ).map((row) => ({
    id: row.item_id,
    kind: row.kind,
    title: row.title,
    project: row.project,
    amount: row.amount,
    savedAt: row.created_at,
    syncedAt: row.synced_at,
  }));
}

// the one queue rule

// Pure: decide from three numbers, so it can be tested without a database.
//   pendingCount    entries already waiting (both queues, minus any entry the
//                   new one will replace)
//   oldestCreatedAt ISO time of the oldest of those, or null
// Returns { allowed, reason: null | "LIMIT" | "STALE", message }.
export function evaluateEnqueue({
  pendingCount,
  oldestCreatedAt,
  now = Date.now(),
  maxPending = MAX_PENDING,
  maxAgeMs = MAX_AGE_MS,
}) {
  if (pendingCount >= maxPending) {
    return {
      allowed: false,
      reason: "LIMIT",
      message: `The offline queue is full (${maxPending} entries). Reconnect to sync before saving more.`,
    };
  }
  if (oldestCreatedAt && now - new Date(oldestCreatedAt).getTime() > maxAgeMs) {
    return {
      allowed: false,
      reason: "STALE",
      message: "Some saved entries are more than 72 hours old and have not synced. Reconnect to sync them before saving more.",
    };
  }
  return { allowed: true, reason: null, message: "" };
}

// May one more entry be queued right now? Counts ALL queues, so the 100-entry
// and 72-hour rules cannot drift apart. Pass replacingTaskId when a new task
// submission will replace that task's pending one (so it does not count twice).
export function canEnqueue({ replacingTaskId = null, replacingCheckinId = null, replacingVisitId = null, now = Date.now() } = {}) {
  if (!db) return { allowed: false, reason: "NO_DB", message: "Offline storage is not ready yet." };
  const skip = replacingTaskId ?? "";
  const skipCheckin = replacingCheckinId ?? "";
  const skipVisit = replacingVisitId ?? "";
  const row = first(
    `SELECT COUNT(*) AS c, MIN(created_at) AS oldest FROM (
       SELECT created_at FROM offline_expenses WHERE status = 'pending'
       UNION ALL
       SELECT created_at FROM offline_task_updates
        WHERE sync_status = 'PENDING' AND task_id != ?
       UNION ALL
       SELECT created_at FROM offline_scans WHERE sync_status = 'PENDING'
       UNION ALL
       SELECT created_at FROM offline_checkins
        WHERE sync_status = 'PENDING' AND client_id != ?
       UNION ALL
       SELECT created_at FROM offline_visits
        WHERE sync_status = 'PENDING' AND client_id != ?
       UNION ALL
       SELECT created_at FROM offline_disputes WHERE sync_status = 'PENDING'
     );`,
    [skip, skipCheckin, skipVisit]
  );
  return evaluateEnqueue({ pendingCount: row?.c ?? 0, oldestCreatedAt: row?.oldest ?? null, now });
}

// Queue one expense for later sync. Returns true if queued, false if at limit.
export function queueExpense(uuid, payload) {
  if (!db) return false;
  purgeExpired();
  if (!canEnqueue().allowed) return false;

  run(
    `INSERT OR IGNORE INTO offline_expenses (uuid, payload, status, created_at, last_server_seen_at)
     VALUES (?, ?, 'pending', ?, ?);`,
    [uuid, JSON.stringify(payload), new Date().toISOString(), lastServerSeenNow()]
  );
  return true;
}

// All pending (not yet synced, not rejected) expenses, oldest first.
export function getPendingExpenses() {
  if (!db) return [];
  return all(
    "SELECT * FROM offline_expenses WHERE status = 'pending' ORDER BY created_at ASC;"
  );
}

export function getPendingExpenseCount() {
  if (!db) return 0;
  const row = first("SELECT COUNT(*) as c FROM offline_expenses WHERE status = 'pending';");
  return row ? row.c : 0;
}

// Everything waiting to sync, all queues (for the offline banner).
export function getPendingCount() {
  return getPendingExpenseCount() + getPendingTaskUpdateCount() + getPendingScanCount() + getPendingCheckinCount();
}

// Mark a row as synced and record the timestamp.
export function markSynced(uuid) {
  if (!db) return;
  run(
    "UPDATE offline_expenses SET status = 'synced', synced_at = ? WHERE uuid = ?;",
    [new Date().toISOString(), uuid]
  );
}

// Mark a row as rejected (server said don't retry).
export function markRejected(uuid, code, message) {
  if (!db) return;
  run(
    "UPDATE offline_expenses SET status = 'rejected', reject_code = ?, reject_message = ? WHERE uuid = ?;",
    [code || "UNKNOWN", message || "Rejected by server", uuid]
  );
}

// Purge all synced rows (called after a successful sync batch).
export function purgeSynced() {
  if (!db) return;
  run("DELETE FROM offline_expenses WHERE status = 'synced';");
}

// Get rejected rows so the user can see what failed.
export function getRejectedExpenses() {
  if (!db) return [];
  return all(
    "SELECT * FROM offline_expenses WHERE status = 'rejected' ORDER BY created_at DESC;"
  );
}

// Clear a specific rejected row (user acknowledged it).
export function dismissRejected(uuid) {
  if (!db) return;
  run("DELETE FROM offline_expenses WHERE uuid = ? AND status = 'rejected';", [uuid]);
}

// task submissions (Site Manager)

// Queue one task submission. Returns
//   { queued: true,  replacedPhotoPath }  replacedPhotoPath is the file of the
//                                         older pending update for this task,
//                                         or null; the caller deletes that file.
//   { queued: false, reason, message }    the queue rule said no.
// photoPath is a file already copied into the app's documents folder.
export function queueTaskUpdate({ updateId, taskId, userId, photoPath, note }) {
  if (!db) return { queued: false, reason: "NO_DB", message: "Offline storage is not ready yet." };
  purgeExpired();

  const gate = canEnqueue({ replacingTaskId: taskId });
  if (!gate.allowed) return { queued: false, reason: gate.reason, message: gate.message };

  const older = first(
    "SELECT photo_path FROM offline_task_updates WHERE task_id = ? AND sync_status = 'PENDING';",
    [taskId]
  );

  // One transaction: if the app is killed half way, the old entry survives.
  // guarded() reruns the whole transaction if the connection had been closed.
  guarded((d) => {
    d.execSync("BEGIN;");
    try {
      d.runSync("DELETE FROM offline_task_updates WHERE task_id = ? AND sync_status = 'PENDING';", [taskId]);
      d.runSync(
        `INSERT INTO offline_task_updates
           (update_id, task_id, user_id, photo_path, note, created_at, sync_status, last_server_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?);`,
        [updateId, taskId, userId, photoPath, note ?? null, new Date().toISOString(), lastServerSeenNow()]
      );
      d.execSync("COMMIT;");
    } catch (error) {
      try {
        d.execSync("ROLLBACK;");
      } catch {
        // the connection itself is gone; nothing to roll back
      }
      throw error;
    }
  });
  return { queued: true, replacedPhotoPath: older ? older.photo_path : null };
}

export function getPendingTaskUpdateCount() {
  if (!db) return 0;
  const row = first("SELECT COUNT(*) as c FROM offline_task_updates WHERE sync_status = 'PENDING';");
  return row ? row.c : 0;
}

// Pending task submissions, oldest first. Pass userId so a phone shared by two
// people only ever sends each person's own entries.
/** @param {string | null} [userId] */
export function getPendingTaskUpdates(userId = null) {
  if (!db) return [];
  return all(
    `SELECT * FROM offline_task_updates
      WHERE sync_status = 'PENDING' AND (? IS NULL OR user_id = ?)
      ORDER BY created_at ASC;`,
    [userId, userId]
  );
}

// The pending submission for one task, if any (the task screen shows "queued").
export function getPendingTaskUpdateForTask(taskId) {
  if (!db) return null;
  return (
    first(
      "SELECT * FROM offline_task_updates WHERE task_id = ? AND sync_status = 'PENDING';",
      [taskId]
    ) ?? null
  );
}

// Remember the URL the photo upload returned, so a failed batch never uploads
// the same photo twice.
export function setTaskUpdatePhotoUrl(updateId, url) {
  if (!db) return;
  run("UPDATE offline_task_updates SET server_photo_url = ? WHERE update_id = ?;", [url, updateId]);
}

export function markTaskUpdateSynced(updateId) {
  if (!db) return;
  run("UPDATE offline_task_updates SET sync_status = 'SYNCED' WHERE update_id = ?;", [updateId]);
}

export function markTaskUpdateRejected(updateId, code, message) {
  if (!db) return;
  run(
    "UPDATE offline_task_updates SET sync_status = 'REJECTED', error_code = ?, error_message = ? WHERE update_id = ?;",
    [code || "UNKNOWN", message || "Rejected by server", updateId]
  );
}

// Delete synced rows; returns their photo paths so the caller can delete the files.
export function purgeSyncedTaskUpdates() {
  if (!db) return [];
  const paths = db
    .getAllSync("SELECT photo_path FROM offline_task_updates WHERE sync_status = 'SYNCED';")
    .map((row) => row.photo_path);
  run("DELETE FROM offline_task_updates WHERE sync_status = 'SYNCED';");
  return paths;
}

export function getRejectedTaskUpdates() {
  if (!db) return [];
  return all("SELECT * FROM offline_task_updates WHERE sync_status = 'REJECTED' ORDER BY created_at DESC;");
}

// The user has seen the rejection. Returns the photo path to delete, or null.
export function dismissRejectedTaskUpdate(updateId) {
  if (!db) return null;
  const row = first(
    "SELECT photo_path FROM offline_task_updates WHERE update_id = ? AND sync_status = 'REJECTED';",
    [updateId]
  );
  run("DELETE FROM offline_task_updates WHERE update_id = ? AND sync_status = 'REJECTED';", [updateId]);
  return row ? row.photo_path : null;
}


// daily check-ins (Site Manager)
// One pending check-in per person, project, day and slot: saving it again
// replaces the waiting one (the server allows only one per slot anyway).

const parseCheckin = (row) => ({
  ...row,
  needs_pm_action: !!row.needs_pm_action,
  task_ids: JSON.parse(row.task_ids || "[]"),
  photo_paths: JSON.parse(row.photo_paths || "[]"),
  server_photo_urls: JSON.parse(row.server_photo_urls || "[]"),
});

// Returns { queued: true, replacedPhotoPaths } (files the caller deletes) or
// { queued: false, reason, message }.
/**
 * @param {{
 *   clientId: string, userId: string, projectId: string, checkinDate: string,
 *   slot: string, capturedAt: string, siteStatus: string, summary: string,
 *   issues?: string | null, needsPmAction?: boolean, taskIds?: string[], photoPaths?: string[],
 * }} checkin
 * @returns {{ queued: boolean, reason?: string, message?: string, replacedPhotoPaths?: string[] }}
 */
export function queueCheckin({
  clientId, userId, projectId, checkinDate, slot, capturedAt, siteStatus,
  summary, issues = null, needsPmAction = false, taskIds = [], photoPaths = [],
}) {
  if (!db) return { queued: false, reason: "NO_DB", message: "Offline storage is not ready yet." };
  purgeExpired();

  const older = first(
    `SELECT client_id, photo_paths FROM offline_checkins
      WHERE user_id = ? AND project_id = ? AND checkin_date = ? AND slot = ? AND sync_status = 'PENDING';`,
    [userId, projectId, checkinDate, slot]
  );
  const gate = canEnqueue({ replacingCheckinId: older ? older.client_id : null });
  if (!gate.allowed) return { queued: false, reason: gate.reason, message: gate.message };

  guarded((d) => {
    d.execSync("BEGIN;");
    try {
      if (older) d.runSync("DELETE FROM offline_checkins WHERE client_id = ?;", [older.client_id]);
      d.runSync(
        `INSERT INTO offline_checkins
           (client_id, user_id, project_id, checkin_date, slot, captured_at, site_status, summary, issues,
            needs_pm_action, task_ids, photo_paths, created_at, sync_status, last_server_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?);`,
        [
          clientId, userId, projectId, checkinDate, slot, capturedAt, siteStatus, summary, issues,
          needsPmAction ? 1 : 0, JSON.stringify(taskIds), JSON.stringify(photoPaths), new Date().toISOString(),
          lastServerSeenNow(),
        ]
      );
      d.execSync("COMMIT;");
    } catch (error) {
      try {
        d.execSync("ROLLBACK;");
      } catch {
        // the connection itself is gone; nothing to roll back
      }
      throw error;
    }
  });
  return { queued: true, replacedPhotoPaths: older ? JSON.parse(older.photo_paths || "[]") : [] };
}

export function getPendingCheckinCount() {
  if (!db) return 0;
  const row = first("SELECT COUNT(*) as c FROM offline_checkins WHERE sync_status = 'PENDING';");
  return row ? row.c : 0;
}

/** @param {string | null} [userId] */
export function getPendingCheckins(userId = null) {
  if (!db) return [];
  return all(
    `SELECT * FROM offline_checkins
      WHERE sync_status = 'PENDING' AND (? IS NULL OR user_id = ?)
      ORDER BY created_at ASC;`,
    [userId, userId]
  ).map(parseCheckin);
}

// Slots already waiting on this phone for one day, so the screen can show
// "saved on this phone" for them.
export function getPendingCheckinSlots(userId, checkinDate) {
  if (!db) return [];
  return all(
    "SELECT client_id, project_id, slot FROM offline_checkins WHERE sync_status = 'PENDING' AND user_id = ? AND checkin_date = ?;",
    [userId, checkinDate]
  );
}

// One waiting check-in by its phone-side id, or null (already sent, or not this user's).
/** @param {string} clientId @param {string} userId */
export function getPendingCheckinById(clientId, userId) {
  if (!db) return null;
  const row = first("SELECT * FROM offline_checkins WHERE client_id = ? AND user_id = ? AND sync_status = 'PENDING';", [clientId, userId]);
  return row ? parseCheckin(row) : null;
}

export function setCheckinPhotoUrls(clientId, urls) {
  if (!db) return;
  run("UPDATE offline_checkins SET server_photo_urls = ? WHERE client_id = ?;", [JSON.stringify(urls), clientId]);
}

export function markCheckinSynced(clientId) {
  if (!db) return;
  run("UPDATE offline_checkins SET sync_status = 'SYNCED' WHERE client_id = ?;", [clientId]);
}

export function markCheckinRejected(clientId, code, message) {
  if (!db) return;
  run(
    "UPDATE offline_checkins SET sync_status = 'REJECTED', error_code = ?, error_message = ? WHERE client_id = ?;",
    [code || "UNKNOWN", message || "Rejected by server", clientId]
  );
}

// Delete synced rows; returns their photo paths so the caller can delete the files.
export function purgeSyncedCheckins() {
  if (!db) return [];
  const paths = all("SELECT photo_paths FROM offline_checkins WHERE sync_status = 'SYNCED';").flatMap((row) =>
    JSON.parse(row.photo_paths || "[]")
  );
  run("DELETE FROM offline_checkins WHERE sync_status = 'SYNCED';");
  return paths;
}

/** @param {string | null} [userId] */
export function getRejectedCheckins(userId = null) {
  if (!db) return [];
  return all(
    `SELECT * FROM offline_checkins
      WHERE sync_status = 'REJECTED' AND (? IS NULL OR user_id = ?)
      ORDER BY created_at DESC;`,
    [userId, userId]
  ).map(parseCheckin);
}

// The user has seen the rejection. Returns the photo paths to delete.
export function dismissRejectedCheckin(clientId) {
  if (!db) return [];
  const row = first("SELECT photo_paths FROM offline_checkins WHERE client_id = ? AND sync_status = 'REJECTED';", [clientId]);
  run("DELETE FROM offline_checkins WHERE client_id = ? AND sync_status = 'REJECTED';", [clientId]);
  return row ? JSON.parse(row.photo_paths || "[]") : [];
}

// site visits (Site Manager, A3)
// One pending visit per person, project, day and kind of visit: saving it again replaces the waiting one. OT visits
// may repeat, so each of them is its own entry.

const parseVisitRow = (row) => ({
  ...row,
  payload: JSON.parse(row.payload || "{}"),
  photo_paths: JSON.parse(row.photo_paths || "[]"),
  server_photo_keys: JSON.parse(row.server_photo_keys || "[]"),
});

/**
 * @param {{ clientId: string, userId: string, projectId: string, visit: string, workDate: string,
 *           capturedAt: string, payload: object, photoPaths?: string[] }} v
 * @returns {{ queued: boolean, reason?: string, message?: string, replacedPhotoPaths?: string[] }}
 */
export function queueVisit({ clientId, userId, projectId, visit, workDate, capturedAt, payload, photoPaths = [] }) {
  if (!db) return { queued: false, reason: "NO_DB", message: "Offline storage is not ready yet." };
  purgeExpired();
  const older = visit === "OT" ? null : first(
    `SELECT client_id, photo_paths FROM offline_visits
      WHERE user_id = ? AND project_id = ? AND work_date = ? AND visit = ? AND sync_status = 'PENDING';`,
    [userId, projectId, workDate, visit]
  );
  const gate = canEnqueue({ replacingVisitId: older ? older.client_id : null });
  if (!gate.allowed) return { queued: false, reason: gate.reason, message: gate.message };

  guarded((d) => {
    d.execSync("BEGIN;");
    try {
      if (older) d.runSync("DELETE FROM offline_visits WHERE client_id = ?;", [older.client_id]);
      d.runSync(
        `INSERT INTO offline_visits
           (client_id, user_id, project_id, visit, work_date, captured_at, payload, photo_paths, created_at, sync_status, last_server_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?);`,
        [clientId, userId, projectId, visit, workDate, capturedAt, JSON.stringify(payload), JSON.stringify(photoPaths),
          new Date().toISOString(), lastServerSeenNow()]
      );
      d.execSync("COMMIT;");
    } catch (error) {
      try {
        d.execSync("ROLLBACK;");
      } catch {
        // the connection itself is gone; nothing to roll back
      }
      throw error;
    }
  });
  return { queued: true, replacedPhotoPaths: older ? JSON.parse(older.photo_paths || "[]") : [] };
}

export function getPendingVisitCount() {
  if (!db) return 0;
  const row = first("SELECT COUNT(*) as c FROM offline_visits WHERE sync_status = 'PENDING';");
  return row ? row.c : 0;
}

/** @param {string | null} [userId] */
export function getPendingVisits(userId = null) {
  if (!db) return [];
  return all(
    `SELECT * FROM offline_visits WHERE sync_status = 'PENDING' AND (? IS NULL OR user_id = ?) ORDER BY created_at ASC;`,
    [userId, userId]
  ).map(parseVisitRow);
}

export function setVisitPhotoKeys(clientId, keys) {
  if (!db) return;
  run("UPDATE offline_visits SET server_photo_keys = ? WHERE client_id = ?;", [JSON.stringify(keys), clientId]);
}

export function markVisitSynced(clientId) {
  if (!db) return;
  run("UPDATE offline_visits SET sync_status = 'SYNCED' WHERE client_id = ?;", [clientId]);
}

export function markVisitRejected(clientId, code, message) {
  if (!db) return;
  run(
    "UPDATE offline_visits SET sync_status = 'REJECTED', error_code = ?, error_message = ? WHERE client_id = ?;",
    [code || "UNKNOWN", message || "Rejected by server", clientId]
  );
}

// Delete synced rows; returns their photo paths so the caller can delete the files.
export function purgeSyncedVisits() {
  if (!db) return [];
  const paths = all("SELECT photo_paths FROM offline_visits WHERE sync_status = 'SYNCED';").flatMap((row) => JSON.parse(row.photo_paths || "[]"));
  run("DELETE FROM offline_visits WHERE sync_status = 'SYNCED';");
  return paths;
}

/** @param {string | null} [userId] */
export function getRejectedVisits(userId = null) {
  if (!db) return [];
  return all(
    `SELECT * FROM offline_visits WHERE sync_status = 'REJECTED' AND (? IS NULL OR user_id = ?) ORDER BY created_at DESC;`,
    [userId, userId]
  ).map(parseVisitRow);
}

// The user has seen the rejection. Returns the photo paths to delete.
export function dismissRejectedVisit(clientId) {
  if (!db) return [];
  const row = first("SELECT photo_paths FROM offline_visits WHERE client_id = ? AND sync_status = 'REJECTED';", [clientId]);
  run("DELETE FROM offline_visits WHERE client_id = ? AND sync_status = 'REJECTED';", [clientId]);
  return row ? JSON.parse(row.photo_paths || "[]") : [];
}

// disputes (Site Manager, D2)
// The same dispute (worker, type, day) waiting twice is replaced, so a double tap files one.

const parseDisputeRow = (row) => ({ ...row, payload: JSON.parse(row.payload || "{}") });

/**
 * @param {{ clientId: string, userId: string, workerId: string, type: string, workDate?: string|null, payload: object, photoPath?: string|null }} d
 * @returns {{ queued: boolean, reason?: string, message?: string, replacedPhotoPath?: string|null }}
 */
export function queueDispute({ clientId, userId, workerId, type, workDate = null, payload, photoPath = null }) {
  if (!db) return { queued: false, reason: "NO_DB", message: "Offline storage is not ready yet." };
  purgeExpired();
  const older = first(
    `SELECT client_id, photo_path FROM offline_disputes
      WHERE user_id = ? AND worker_id = ? AND type = ? AND IFNULL(work_date, '') = ? AND sync_status = 'PENDING';`,
    [userId, workerId, type, workDate ?? ""]
  );
  if (!older) {
    const gate = canEnqueue();
    if (!gate.allowed) return { queued: false, reason: gate.reason, message: gate.message };
  }
  guarded((d) => {
    d.execSync("BEGIN;");
    try {
      if (older) d.runSync("DELETE FROM offline_disputes WHERE client_id = ?;", [older.client_id]);
      d.runSync(
        `INSERT INTO offline_disputes (client_id, user_id, worker_id, type, work_date, payload, photo_path, created_at, sync_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING');`,
        [clientId, userId, workerId, type, workDate, JSON.stringify(payload), photoPath, new Date().toISOString()]
      );
      d.execSync("COMMIT;");
    } catch (error) {
      try {
        d.execSync("ROLLBACK;");
      } catch {
        // the connection itself is gone; nothing to roll back
      }
      throw error;
    }
  });
  return { queued: true, replacedPhotoPath: older ? older.photo_path : null };
}

export function getPendingDisputeCount() {
  if (!db) return 0;
  const row = first("SELECT COUNT(*) as c FROM offline_disputes WHERE sync_status = 'PENDING';");
  return row ? row.c : 0;
}

/** @param {string | null} [userId] */
export function getPendingDisputes(userId = null) {
  if (!db) return [];
  return all(
    `SELECT * FROM offline_disputes WHERE sync_status = 'PENDING' AND (? IS NULL OR user_id = ?) ORDER BY created_at ASC;`,
    [userId, userId]
  ).map(parseDisputeRow);
}

export function setDisputePhotoKey(clientId, key) {
  if (!db) return;
  run("UPDATE offline_disputes SET server_photo_key = ? WHERE client_id = ?;", [key, clientId]);
}

export function markDisputeSynced(clientId) {
  if (!db) return;
  run("UPDATE offline_disputes SET sync_status = 'SYNCED' WHERE client_id = ?;", [clientId]);
}

export function markDisputeRejected(clientId, code, message) {
  if (!db) return;
  run(
    "UPDATE offline_disputes SET sync_status = 'REJECTED', error_code = ?, error_message = ? WHERE client_id = ?;",
    [code || "UNKNOWN", message || "Rejected by server", clientId]
  );
}

// Delete synced rows; returns their photo paths so the caller can delete the files.
export function purgeSyncedDisputes() {
  if (!db) return [];
  const paths = all("SELECT photo_path FROM offline_disputes WHERE sync_status = 'SYNCED' AND photo_path IS NOT NULL;").map((r) => r.photo_path);
  run("DELETE FROM offline_disputes WHERE sync_status = 'SYNCED';");
  return paths;
}

/** @param {string | null} [userId] */
export function getRejectedDisputes(userId = null) {
  if (!db) return [];
  return all(
    `SELECT * FROM offline_disputes WHERE sync_status = 'REJECTED' AND (? IS NULL OR user_id = ?) ORDER BY created_at DESC;`,
    [userId, userId]
  ).map(parseDisputeRow);
}

// The user has seen the rejection. Returns the photo path to delete.
export function dismissRejectedDispute(clientId) {
  if (!db) return null;
  const row = first("SELECT photo_path FROM offline_disputes WHERE client_id = ? AND sync_status = 'REJECTED';", [clientId]);
  run("DELETE FROM offline_disputes WHERE client_id = ? AND sync_status = 'REJECTED';", [clientId]);
  return row ? row.photo_path : null;
}

// small settings (the saved sign-in)

export function kvGet(key) {
  if (!db) return null;
  const row = first("SELECT value FROM app_kv WHERE key = ?;", [key]);
  return row ? row.value : null;
}

export function kvSet(key, value) {
  if (!db) return;
  run("INSERT OR REPLACE INTO app_kv (key, value) VALUES (?, ?);", [key, value]);
}

export function kvDelete(key) {
  if (!db) return;
  run("DELETE FROM app_kv WHERE key = ?;", [key]);
}

// last-known server answers (read offline)
// One row per screen query per user, so a second person on the same phone
// never sees the first person's data.

export function cacheWrite(key, userId, data, savedAt = new Date().toISOString()) {
  if (!db) return;
  run(
    "INSERT OR REPLACE INTO api_cache (key, user_id, body, saved_at) VALUES (?, ?, ?, ?);",
    [key, userId, JSON.stringify(data), savedAt]
  );
}

// { data, savedAt } or null.
export function cacheRead(key, userId) {
  if (!db) return null;
  const row = first("SELECT body, saved_at FROM api_cache WHERE key = ? AND user_id = ?;", [key, userId]);
  return row ? { data: JSON.parse(row.body), savedAt: row.saved_at } : null;
}

// receipt photos waiting to be uploaded for reading
// Reading a receipt (OCR) happens on the server, so offline the photo is saved
// here and uploaded on reconnect. The server then reads it in the background
// and it appears under "Scanned receipts" like any other scan.

// Returns { queued: true } or { queued: false, reason, message }.
export function queueScan({ scanId, userId, filePath, fileName, fileType, mimeType, context }) {
  if (!db) return { queued: false, reason: "NO_DB", message: "Offline storage is not ready yet." };
  purgeExpired();
  const gate = canEnqueue();
  if (!gate.allowed) return { queued: false, reason: gate.reason, message: gate.message };
  run(
    `INSERT INTO offline_scans
       (scan_id, user_id, file_path, file_name, file_type, mime_type, context, created_at, sync_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING');`,
    [scanId, userId, filePath, fileName, fileType, mimeType, JSON.stringify(context), new Date().toISOString()]
  );
  return { queued: true };
}

export function getPendingScanCount() {
  if (!db) return 0;
  const row = first("SELECT COUNT(*) as c FROM offline_scans WHERE sync_status = 'PENDING';");
  return row ? row.c : 0;
}

// Pending scans for one user, oldest first; context is parsed back to an object.
/** @param {string | null} [userId] */
export function getPendingScans(userId = null) {
  if (!db) return [];
  return all(
    `SELECT * FROM offline_scans
      WHERE sync_status = 'PENDING' AND (? IS NULL OR user_id = ?)
      ORDER BY created_at ASC;`,
    [userId, userId]
  ).map((row) => ({ ...row, context: JSON.parse(row.context) }));
}

// Uploaded: the server has it now. Returns the local file path to delete.
export function markScanUploaded(scanId) {
  if (!db) return null;
  const row = first("SELECT file_path FROM offline_scans WHERE scan_id = ?;", [scanId]);
  run("DELETE FROM offline_scans WHERE scan_id = ?;", [scanId]);
  return row ? row.file_path : null;
}

export function markScanRejected(scanId, message) {
  if (!db) return;
  run(
    "UPDATE offline_scans SET sync_status = 'REJECTED', error_message = ? WHERE scan_id = ?;",
    [message || "The server could not accept this file.", scanId]
  );
}

/** @param {string | null} [userId] */
export function getRejectedScans(userId = null) {
  if (!db) return [];
  return all(
    `SELECT * FROM offline_scans
      WHERE sync_status = 'REJECTED' AND (? IS NULL OR user_id = ?)
      ORDER BY created_at DESC;`,
    [userId, userId]
  ).map((row) => ({ ...row, context: JSON.parse(row.context) }));
}

// The user removed a waiting or rejected scan. Returns the file path to delete.
export function removeQueuedScan(scanId) {
  if (!db) return null;
  const row = first("SELECT file_path FROM offline_scans WHERE scan_id = ?;", [scanId]);
  run("DELETE FROM offline_scans WHERE scan_id = ?;", [scanId]);
  return row ? row.file_path : null;
}