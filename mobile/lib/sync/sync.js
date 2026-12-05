// F10: Push queued offline work to POST /api/sync.
//
// Two queues feed one batch: expenses (Purchaser) and task submissions
// (Site Manager). Order on reconnect:
//   1. for every pending task update with no server photo URL yet, upload its
//      photo (POST /api/tasks/:id/photo) and save the URL on the row, so a
//      failed batch never uploads the same photo twice;
//      (daily check-ins do the same for each of their photos, up to 3);
//   2. send ONE batch: { items: [{ uuid, type: "expense" | "task_update" | "daily_checkin" | "site_visit", data,
//        capturedAt, lastServerSeenAt? }] }
//      capturedAt is the phone's clock when the item was saved; lastServerSeenAt is the
//      newest server time the phone had heard then (N1, lib/sync/server-clock.js). It is
//      left out when the phone had never reached the server. The server compares them.
//
// Response: { syncedIds: [...], rejected: [{ id, code, message }] }
//   - syncedIds  -> marked synced, then purged from SQLite (10.9)
//   - rejected   -> marked rejected, NOT retried (server wins, 10.7)
//   - an id in neither list (the server could not check something, e.g. photo
//     storage timed out) stays pending and goes again on the next sync
//   - network / 5xx on the batch -> throws, rows stay pending
//   - 401 (the sign-in token was refused) -> syncAllPending refreshes the sign-in
//     and runs again once; if it cannot, it signs out (queue kept) or, when the
//     refresh could not be tried (no connection), just stops and tries later

import { API_URL, authHeaders } from "@/constants/api";
import { ensureFreshToken, getSession, handleUnauthorized, refreshSession } from "@/lib/auth";
import {
  getPendingExpenses,
  markSynced,
  markRejected,
  purgeSynced,
  getPendingTaskUpdates,
  setTaskUpdatePhotoUrl,
  markTaskUpdateSynced,
  markTaskUpdateRejected,
  purgeSyncedTaskUpdates,
  getPendingScans,
  markScanUploaded,
  markScanRejected,
  getPendingCheckins,
  setCheckinPhotoUrls,
  markCheckinSynced,
  markCheckinRejected,
  markLabelSynced,
  purgeSyncedCheckins,
  getPendingVisits,
  setVisitPhotoKeys,
  markVisitSynced,
  markVisitRejected,
  purgeSyncedVisits,
  getPendingDisputes,
  setDisputePhotoKey,
  markDisputeSynced,
  markDisputeRejected,
  purgeSyncedDisputes,
} from "@/lib/sync/db";
import { buildVisitData, visitTooOld } from "@/lib/sync/site-visit";
import { buildDisputeData, disputeTooOld } from "@/lib/sync/dispute";
import {
  uploadDisputePhoto,
  PhotoUploadRejected,
  uploadTaskPhoto,
  uploadCheckinPhoto,
  uploadVisitPhoto,
  uploadQueuedScan,
  deleteQueuedPhoto,
} from "@/lib/sync/task-photo";
import { devLog } from "@/lib/sync/log";
import { recordServerTime } from "@/lib/sync/server-clock";

// Step 1 for the task updates: make sure each has a server photo URL.
// Returns the rows that are ready to be sent. A permanent refusal marks the row
// rejected; a temporary failure leaves it pending and out of this batch, and is
// reported in postponedItems so the screens can say "not sent yet".
async function uploadPendingPhotos(rows, upload) {
  const ready = [];
  const rejectedItems = [];
  const postponedItems = [];
  for (const row of rows) {
    if (row.server_photo_url) {
      ready.push(row);
      continue;
    }
    try {
      const url = await upload(row.task_id, row.photo_path);
      setTaskUpdatePhotoUrl(row.update_id, url);
      ready.push({ ...row, server_photo_url: url });
    } catch (error) {
      if (error?.unauthorized) throw error; // stop: syncAllPending decides what a refused sign-in means
      if (error instanceof PhotoUploadRejected) {
        markTaskUpdateRejected(row.update_id, error.code, error.message);
        rejectedItems.push({ kind: "task_update", id: row.update_id, code: error.code, message: error.message });
      } else {
        devLog("[F10 sync] photo upload postponed:", error?.message ?? error);
        postponedItems.push({ kind: "task_update", id: row.update_id, message: error?.message ?? String(error) });
      }
    }
  }
  return { ready, rejectedItems, postponedItems };
}

// Step 1 for the check-ins: upload every photo that has no server URL yet.
// URLs are saved after EACH photo, so a failed batch never uploads one twice.
async function uploadCheckinPhotos(rows, upload) {
  const ready = [];
  const rejectedItems = [];
  const postponedItems = [];
  for (const row of rows) {
    const urls = [...row.server_photo_urls];
    try {
      for (let i = urls.length; i < row.photo_paths.length; i += 1) {
        urls.push(await upload(row.project_id, row.photo_paths[i]));
        setCheckinPhotoUrls(row.client_id, urls);
      }
      ready.push({ ...row, server_photo_urls: urls });
    } catch (error) {
      if (error?.unauthorized) throw error;
      if (error instanceof PhotoUploadRejected) {
        markCheckinRejected(row.client_id, error.code, error.message);
        rejectedItems.push({ kind: "daily_checkin", id: row.client_id, code: error.code, message: error.message });
      } else {
        devLog("[sync] check-in photo upload postponed:", error?.message ?? error);
        postponedItems.push({ kind: "daily_checkin", id: row.client_id, message: error?.message ?? String(error) });
      }
    }
  }
  return { ready, rejectedItems, postponedItems };
}

// Step 1 for the site visits: a visit older than 72 hours is reported, never sent; every other one uploads each
// photo that has no server key yet. Keys are saved after EACH photo, so a failed batch never uploads one twice.
async function uploadVisitPhotos(rows, upload, now = Date.now()) {
  const ready = [];
  const rejectedItems = [];
  const postponedItems = [];
  for (const row of rows) {
    if (visitTooOld(row.captured_at, now)) {
      const message = "This visit was saved more than 3 days ago and can no longer be sent.";
      markVisitRejected(row.client_id, "TOO_OLD", message);
      rejectedItems.push({ kind: "site_visit", id: row.client_id, code: "TOO_OLD", message });
      continue;
    }
    const keys = [...row.server_photo_keys];
    try {
      for (let i = keys.length; i < row.photo_paths.length; i += 1) {
        keys.push(await upload(row.project_id, row.photo_paths[i]));
        setVisitPhotoKeys(row.client_id, keys);
      }
      ready.push({ ...row, server_photo_keys: keys });
    } catch (error) {
      if (error?.unauthorized) throw error;
      if (error instanceof PhotoUploadRejected) {
        markVisitRejected(row.client_id, error.code, error.message);
        rejectedItems.push({ kind: "site_visit", id: row.client_id, code: error.code, message: error.message });
      } else {
        devLog("[sync] visit photo upload postponed:", error?.message ?? error);
        postponedItems.push({ kind: "site_visit", id: row.client_id, message: error?.message ?? String(error) });
      }
    }
  }
  return { ready, rejectedItems, postponedItems };
}

// Step 1 for the disputes: older than 72 hours is reported, never sent; the one photo (if any) uploads once and its key is saved.
async function uploadDisputePhotos(rows, upload, now = Date.now()) {
  const ready = [];
  const rejectedItems = [];
  const postponedItems = [];
  for (const row of rows) {
    if (disputeTooOld(row.created_at, now)) {
      const message = "This dispute was saved more than 3 days ago and can no longer be sent.";
      markDisputeRejected(row.client_id, "TOO_OLD", message);
      rejectedItems.push({ kind: "dispute", id: row.client_id, code: "TOO_OLD", message });
      continue;
    }
    try {
      let key = row.server_photo_key;
      if (row.photo_path && !key) {
        key = await upload(row.photo_path);
        setDisputePhotoKey(row.client_id, key);
      }
      ready.push({ ...row, server_photo_key: key });
    } catch (error) {
      if (error?.unauthorized) throw error;
      if (error instanceof PhotoUploadRejected) {
        markDisputeRejected(row.client_id, error.code, error.message);
        rejectedItems.push({ kind: "dispute", id: row.client_id, code: error.code, message: error.message });
      } else {
        devLog("[sync] dispute photo upload postponed:", error?.message ?? error);
        postponedItems.push({ kind: "dispute", id: row.client_id, message: error?.message ?? String(error) });
      }
    }
  }
  return { ready, rejectedItems, postponedItems };
}

// Step 0 for receipts saved offline: upload each one for reading. The server
// reads it in the background and it shows up under "Scanned receipts".
async function uploadQueuedScans(rows, upload, removeFile, result) {
  for (const row of rows) {
    try {
      await upload(row);
      const path = markScanUploaded(row.scan_id);
      await removeFile(path);
      result.scans.uploaded += 1;
      result.syncedItems.push(markLabelSynced(row.scan_id) ?? { kind: "scan", title: null });
    } catch (error) {
      if (error?.unauthorized) throw error; // stop: syncAllPending decides what a refused sign-in means
      if (error instanceof PhotoUploadRejected) {
        markScanRejected(row.scan_id, error.message);
        result.scans.rejected += 1;
        result.rejectedItems.push({ kind: "scan", id: row.scan_id, code: error.code, message: error.message });
      } else {
        devLog("[F10 sync] receipt upload postponed:", error?.message ?? error);
        result.postponedItems.push({ kind: "scan", id: row.scan_id, message: error?.message ?? String(error) });
      }
    }
  }
}

// N1: the two clock stamps one item carries. lastServerSeenAt is left out (not
// null) when the phone had never reached the server.
function clockStamps(capturedAt, lastServerSeenAt) {
  return { capturedAt, ...(lastServerSeenAt ? { lastServerSeenAt } : {}) };
}

function unauthorizedError() {
  const error = new Error("Sign-in expired");
  // @ts-ignore: a flag the callers look for, same as in task-photo.js
  error.unauthorized = true;
  return error;
}

// One pass over everything queued. Throws an error with unauthorized = true as
// soon as the server refuses the sign-in token (the rows stay pending).
async function syncOnce(deps) {
  const upload = deps.uploadTaskPhoto || uploadTaskPhoto;
  const uploadScan = deps.uploadQueuedScan || uploadQueuedScan;
  const uploadCheckin = deps.uploadCheckinPhoto || uploadCheckinPhoto;
  const removeFile = deps.deleteQueuedPhoto || deleteQueuedPhoto;
  const session = (deps.getSession || getSession)();

  const result = {
    synced: 0,
    rejected: 0,
    expenses: { synced: 0, rejected: 0 },
    tasks: { synced: 0, rejected: 0 },
    scans: { uploaded: 0, rejected: 0 },
    checkins: { synced: 0, rejected: 0 },
    visits: { synced: 0, rejected: 0 },
    disputes: { synced: 0, rejected: 0 },
    rejectedItems: [],
    postponedItems: [],
    syncedItems: [], // [{ kind, title, project, amount }] what was sent, for the pop-up
  };
  if (!session) return result; // signed out: nothing may be sent under another identity

  // Receipts saved offline go first (any mobile role may scan receipts).
  await uploadQueuedScans(getPendingScans(session.user.id), uploadScan, removeFile, result);

  // One phone, possibly two people over time: each role sends only its own kind.
  const role = session.user.role;
  const expenseRows = role === "Purchaser" ? getPendingExpenses() : [];
  const taskRows = role === "Site Manager" ? getPendingTaskUpdates(session.user.id) : [];

  const checkinRows = role === "Site Manager" ? getPendingCheckins(session.user.id) : [];

  const photos = await uploadPendingPhotos(taskRows, upload);
  result.tasks.rejected += photos.rejectedItems.length;
  result.rejectedItems.push(...photos.rejectedItems);
  result.postponedItems.push(...photos.postponedItems);

  const checkinPhotos = await uploadCheckinPhotos(checkinRows, uploadCheckin);
  result.checkins.rejected += checkinPhotos.rejectedItems.length;
  result.rejectedItems.push(...checkinPhotos.rejectedItems);
  result.postponedItems.push(...checkinPhotos.postponedItems);

  const visitRows = role === "Site Manager" ? getPendingVisits(session.user.id) : [];
  const visitPhotos = await uploadVisitPhotos(visitRows, deps.uploadVisitPhoto || uploadVisitPhoto, deps.now);
  result.visits.rejected += visitPhotos.rejectedItems.length;
  result.rejectedItems.push(...visitPhotos.rejectedItems);
  result.postponedItems.push(...visitPhotos.postponedItems);

  const disputeRows = role === "Site Manager" ? getPendingDisputes(session.user.id) : [];
  const disputePhotos = await uploadDisputePhotos(disputeRows, deps.uploadDisputePhoto || uploadDisputePhoto, deps.now);
  result.disputes.rejected += disputePhotos.rejectedItems.length;
  result.rejectedItems.push(...disputePhotos.rejectedItems);
  result.postponedItems.push(...disputePhotos.postponedItems);

  const items = [
    ...disputePhotos.ready.map((row) => ({ uuid: row.client_id, type: "dispute", data: buildDisputeData(row) })),
    ...expenseRows.map((row) => ({
      uuid: row.uuid,
      type: "expense",
      data: JSON.parse(row.payload),
      ...clockStamps(row.created_at, row.last_server_seen_at),
    })),
    ...photos.ready.map((row) => ({
      uuid: row.update_id,
      type: "task_update",
      data: { taskId: row.task_id, photoUrl: row.server_photo_url, ...(row.note ? { note: row.note } : {}) },
      ...clockStamps(row.created_at, row.last_server_seen_at),
    })),
    ...checkinPhotos.ready.map((row) => ({
      uuid: row.client_id,
      type: "daily_checkin",
      data: {
        projectId: row.project_id,
        slot: row.slot,
        capturedAt: row.captured_at,
        siteStatus: row.site_status,
        summary: row.summary,
        ...(row.issues ? { issues: row.issues } : {}),
        needsPmAction: row.needs_pm_action,
        taskIds: row.task_ids,
        photoUrls: row.server_photo_urls,
      },
      ...clockStamps(row.captured_at, row.last_server_seen_at),
    })),
    ...visitPhotos.ready.map((row) => ({
      uuid: row.client_id,
      type: "site_visit",
      data: buildVisitData(row),
      ...clockStamps(row.captured_at, row.last_server_seen_at),
    })),
  ];

  if (items.length > 0) {
    const res = await fetch(`${API_URL}/api/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders() },
      body: JSON.stringify({ items }),
    });
    if (res.status === 401) throw unauthorizedError(); // the sign-in token was refused; queue is kept
    if (!res.ok) throw new Error(`Sync failed: ${res.status}`);
    recordServerTime(res); // N1: remember the server's time for the next saved item

    const body = await res.json();
    const syncedIds = body.syncedIds ?? [];
    const rejected = body.rejected ?? [];
    const expenseIds = new Set(expenseRows.map((row) => row.uuid));
    const taskIds = new Set(photos.ready.map((row) => row.update_id));
    const checkinIds = new Set(checkinPhotos.ready.map((row) => row.client_id));
    const visitIds = new Set(visitPhotos.ready.map((row) => row.client_id));
    const disputeIds = new Set(disputePhotos.ready.map((row) => row.client_id));

    for (const id of syncedIds) {
      if (disputeIds.has(id)) {
        markDisputeSynced(id);
        result.disputes.synced += 1;
        result.syncedItems.push(markLabelSynced(id) ?? { kind: "dispute", title: null });
      } else if (expenseIds.has(id)) {
        markSynced(id);
        result.expenses.synced += 1;
        result.syncedItems.push(markLabelSynced(id) ?? { kind: "expense", title: null });
      } else if (taskIds.has(id)) {
        markTaskUpdateSynced(id);
        result.tasks.synced += 1;
        result.syncedItems.push(markLabelSynced(id) ?? { kind: "task_update", title: null });
      } else if (visitIds.has(id)) {
        markVisitSynced(id);
        result.visits.synced += 1;
        result.syncedItems.push(markLabelSynced(id) ?? { kind: "site_visit", title: null });
      } else if (checkinIds.has(id)) {
        markCheckinSynced(id);
        result.checkins.synced += 1;
        result.syncedItems.push(markLabelSynced(id) ?? { kind: "daily_checkin", title: null });
      }
    }
    const answered = new Set([...syncedIds, ...rejected.map((r) => r.id)]);
    for (const row of photos.ready) {
      if (!answered.has(row.update_id)) {
        result.postponedItems.push({ kind: "task_update", id: row.update_id, message: "The server could not check this update yet." });
      }
    }
    for (const row of checkinPhotos.ready) {
      if (!answered.has(row.client_id)) {
        result.postponedItems.push({ kind: "daily_checkin", id: row.client_id, message: "The server could not check this check-in yet." });
      }
    }
    for (const row of visitPhotos.ready) {
      if (!answered.has(row.client_id)) {
        result.postponedItems.push({ kind: "site_visit", id: row.client_id, message: "The server could not check this visit yet." });
      }
    }
    for (const row of disputePhotos.ready) {
      if (!answered.has(row.client_id)) {
        result.postponedItems.push({ kind: "dispute", id: row.client_id, message: "The server could not check this dispute yet." });
      }
    }
    for (const r of rejected) {
      if (disputeIds.has(r.id)) {
        markDisputeRejected(r.id, r.code, r.message);
        result.disputes.rejected += 1;
        result.rejectedItems.push({ kind: "dispute", id: r.id, code: r.code, message: r.message });
      } else if (visitIds.has(r.id)) {
        markVisitRejected(r.id, r.code, r.message);
        result.visits.rejected += 1;
        result.rejectedItems.push({ kind: "site_visit", id: r.id, code: r.code, message: r.message });
      } else if (checkinIds.has(r.id)) {
        markCheckinRejected(r.id, r.code, r.message);
        result.checkins.rejected += 1;
        result.rejectedItems.push({ kind: "daily_checkin", id: r.id, code: r.code, message: r.message });
      } else if (expenseIds.has(r.id)) {
        markRejected(r.id, r.code, r.message);
        result.expenses.rejected += 1;
        result.rejectedItems.push({ kind: "expense", id: r.id, code: r.code, message: r.message });
      } else if (taskIds.has(r.id)) {
        markTaskUpdateRejected(r.id, r.code, r.message);
        result.tasks.rejected += 1;
        result.rejectedItems.push({ kind: "task_update", id: r.id, code: r.code, message: r.message });
      }
    }
  }

  purgeSynced();
  for (const path of purgeSyncedTaskUpdates()) await removeFile(path);
  for (const path of purgeSyncedCheckins()) await removeFile(path);
  for (const path of purgeSyncedVisits()) await removeFile(path);
  for (const path of purgeSyncedDisputes()) await removeFile(path);

  result.synced = result.expenses.synced + result.tasks.synced + result.scans.uploaded + result.checkins.synced + result.visits.synced + result.disputes.synced;
  result.rejected = result.expenses.rejected + result.tasks.rejected + result.scans.rejected + result.checkins.rejected + result.visits.rejected + result.disputes.rejected;
  return result;
}

// Returns { synced, rejected, expenses: {synced, rejected}, tasks: {synced, rejected},
//           syncedItems: [{ kind, title, project, amount }] (named lines for the pop-up),
//           scans: {uploaded, rejected}, checkins: {synced, rejected},
//           rejectedItems: [{ kind, id, code, message }],
//           postponedItems: [{ kind, id, message }] }  (not sent yet, will retry)
// Throws if the batch request itself fails. `deps` is for tests.
//
// A refused sign-in token (401) is not the end: the phone holds a refresh token,
// so it gets a new sign-in token and runs the pass once more. Only when the
// server says the sign-in is really over does the person go back to the sign-in
// screen (their queue stays). If the refresh could not be tried (no connection),
// nobody is signed out: the rows stay queued and the next run tries again.
export async function syncAllPending(deps = {}) {
  const ensureFresh = deps.ensureFreshToken || ensureFreshToken;
  const refresh = deps.refreshSession || refreshSession;
  const signOut = deps.handleUnauthorized || handleUnauthorized;

  await ensureFresh();
  try {
    return await syncOnce(deps);
  } catch (error) {
    if (!error?.unauthorized) throw error;
    const outcome = await refresh();
    if (outcome === "refreshed") {
      try {
        return await syncOnce(deps);
      } catch (again) {
        if (again?.unauthorized) signOut(); // refreshed and still refused: over
        throw again;
      }
    }
    if (outcome !== "later") signOut(); // "rejected" or "unavailable": sign in again
    throw error;
  }
}