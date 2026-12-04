// F10 mobile sync loop (lib/sync/sync.js + task-photo.js): photo first, one
// batch, mark synced / rejected / keep pending. The real code runs; the network,
// the file system and the session are stand-ins.
// Run from mobile/:  npm test
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./hooks.mjs", import.meta.url);
const shim = await import("./expo-sqlite-shim.mjs");
const { fs } = await import("./file-system-shim.mjs");
const { setSession, unauthorized, refresh } = await import("./auth-shim.mjs");
const q = await import("../db.js");
const { syncAllPending } = await import("../sync.js");
const { buildSyncSummary } = await import("../messages.js");

const SM = { token: "t", user: { id: "sm-1", role: "Site Manager" } };
const PURCHASER = { token: "t", user: { id: "p-1", role: "Purchaser" } };
let n = 0;
const uid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;

const calls = { fetches: [], order: [] };
let serverReply; // (items) => { status?, body } | throws
function fakeFetch() {
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.fetches.push({ url, init, body });
    calls.order.push("batch");
    const reply = await serverReply(body.items);
    return { ok: (reply.status ?? 200) < 300, status: reply.status ?? 200, json: async () => reply.body };
  };
}
const syncAll = (items) => ({ body: { syncedIds: items.map((i) => i.uuid), rejected: [] } });

function setup(session = SM) {
  shim.resetShim();
  q.initDb();
  fs.reset();
  calls.fetches.length = 0;
  calls.order.length = 0;
  serverReply = async (items) => syncAll(items);
  fakeFetch();
  setSession(session);
  refresh.outcome = "unavailable";
  refresh.calls = 0;
  refresh.ensureCalls = 0;
  const origUpload = fs.uploadHandler;
  fs.uploadHandler = async (...args) => (calls.order.push("upload"), origUpload(...args));
}

// Queue a task update whose photo file "exists" on the phone.
function queueTask(taskId, { userId = "sm-1", note = "done" } = {}) {
  const updateId = uid();
  const photoPath = `/docs/${taskId}.jpg`;
  fs.existing.add(photoPath);
  assert.equal(q.queueTaskUpdate({ updateId, taskId, userId, photoPath, note }).queued, true);
  return { updateId, photoPath };
}

test("photo is uploaded FIRST, then one batch carries only the URL; synced row is purged and its file deleted", async () => {
  setup();
  const { updateId, photoPath } = queueTask("t1");
  fs.uploadHandler = async (...a) => (calls.order.push("upload"), { status: 201, body: JSON.stringify({ photoUrl: "https://r2/tasks/t1/a.jpg" }) });

  const result = await syncAllPending();
  assert.deepEqual(calls.order, ["upload", "batch"]);
  assert.equal(fs.uploads.length, 1);
  assert.equal(fs.uploads[0].url, "http://api.test/api/tasks/t1/photo");
  assert.equal(fs.uploads[0].options.fieldName, "photo");
  assert.equal(fs.uploads[0].options.mimeType, "image/jpeg");
  assert.deepEqual(fs.uploads[0].options.headers, { Authorization: "Bearer test-token" });

  assert.equal(calls.fetches.length, 1);
  assert.equal(calls.fetches[0].url, "http://api.test/api/sync");
  assert.equal(calls.fetches[0].init.headers.Authorization, "Bearer test-token");
  // N1: every item also carries the phone's capturedAt (no lastServerSeenAt: this phone never reached the server).
  const [sent] = calls.fetches[0].body.items;
  assert.equal(calls.fetches[0].body.items.length, 1);
  assert.equal(typeof sent.capturedAt, "string");
  assert.deepEqual(
    { uuid: sent.uuid, type: sent.type, data: sent.data },
    { uuid: updateId, type: "task_update", data: { taskId: "t1", photoUrl: "https://r2/tasks/t1/a.jpg", note: "done" } }
  );
  assert.ok(!("lastServerSeenAt" in sent));

  assert.equal(result.synced, 1);
  assert.equal(result.tasks.synced, 1);
  assert.equal(q.getPendingCount(), 0);
  assert.deepEqual(fs.deleted, [photoPath]);
});

test("a .png photo is uploaded as image/png; an empty note is left out of the batch", async () => {
  setup();
  fs.existing.add("/docs/x.png");
  q.queueTaskUpdate({ updateId: uid(), taskId: "t1", userId: "sm-1", photoPath: "/docs/x.png", note: "" });
  await syncAllPending();
  assert.equal(fs.uploads[0].options.mimeType, "image/png");
  assert.equal("note" in calls.fetches[0].body.items[0].data, false);
});

test("batch fails after the photo uploaded: row stays pending, and the retry does NOT upload again", async () => {
  setup();
  const { updateId } = queueTask("t1");
  serverReply = async () => { throw new Error("Network request failed"); };
  await assert.rejects(() => syncAllPending(), /Network request failed/);
  assert.equal(fs.uploads.length, 1);
  assert.equal(q.getPendingTaskUpdateForTask("t1").server_photo_url, "https://r2/tasks/x/p.jpg"); // remembered

  serverReply = async (items) => syncAll(items);
  const result = await syncAllPending();
  assert.equal(fs.uploads.length, 1); // still one upload in total
  assert.equal(calls.fetches.at(-1).body.items[0].data.photoUrl, "https://r2/tasks/x/p.jpg");
  assert.equal(result.tasks.synced, 1);
  assert.equal(q.getPendingCount(), 0);
  assert.ok(updateId);
});

test("a server error status on the batch throws and keeps everything pending", async () => {
  setup();
  queueTask("t1");
  serverReply = async () => ({ status: 503, body: {} });
  await assert.rejects(() => syncAllPending(), /Sync failed: 503/);
  assert.equal(q.getPendingCount(), 1);
});

test("rejected items are kept with their code and message, photo file kept; synced ones go", async () => {
  setup();
  const a = queueTask("t1");
  const b = queueTask("t2");
  serverReply = async () => ({
    body: {
      syncedIds: [a.updateId],
      rejected: [{ id: b.updateId, code: "TASK_NOT_YOURS", message: "reassigned" }],
    },
  });
  const result = await syncAllPending();
  assert.deepEqual([result.tasks.synced, result.tasks.rejected], [1, 1]);
  const [row] = q.getRejectedTaskUpdates();
  assert.equal(row.update_id, b.updateId);
  assert.equal(row.error_code, "TASK_NOT_YOURS");
  assert.equal(row.error_message, "reassigned");
  assert.deepEqual(fs.deleted, [a.photoPath]); // only the synced one's file is deleted
  assert.equal(q.getPendingCount(), 0);
});

test("an item the server left out of both lists (could not check) stays pending", async () => {
  setup();
  const a = queueTask("t1");
  serverReply = async () => ({ body: { syncedIds: [], rejected: [] } });
  const result = await syncAllPending();
  assert.equal(result.synced + result.rejected, 0);
  assert.equal(q.getPendingTaskUpdateForTask("t1").update_id, a.updateId);
  assert.deepEqual(fs.deleted, []);
});

// photo upload outcomes

test("photo refused for good (403/404/409/400): rejected without a batch call; error code is the plain one", async () => {
  const cases = [[403, "TASK_NOT_YOURS"], [404, "TASK_NOT_FOUND"], [409, "TASK_CLOSED"], [400, "MISSING_PHOTO"]];
  for (const [status, code] of cases) {
    setup();
    queueTask("t1");
    fs.uploadHandler = async () => ({ status, body: JSON.stringify({ error: "nope" }) });
    const result = await syncAllPending();
    assert.equal(result.tasks.rejected, 1, String(status));
    assert.equal(q.getRejectedTaskUpdates()[0].error_code, code);
    assert.equal(calls.fetches.length, 0); // nothing left to send
  }
});

test("the photo file is gone from the phone: rejected MISSING_PHOTO, no upload attempted", async () => {
  setup();
  const { photoPath } = queueTask("t1");
  fs.existing.delete(photoPath);
  const result = await syncAllPending();
  assert.equal(fs.uploads.length, 0);
  assert.equal(result.tasks.rejected, 1);
  assert.equal(q.getRejectedTaskUpdates()[0].error_code, "MISSING_PHOTO");
});

test("temporary upload failures (5xx, no network) keep the entry pending and do not block other items", async () => {
  for (const handler of [
    async () => ({ status: 500, body: "{}" }),
    async () => { throw new Error("Network request failed"); },
  ]) {
    setup();
    queueTask("t1");
    const second = queueTask("t2");
    let first = true;
    fs.uploadHandler = async (...a) => (first ? ((first = false), handler()) : { status: 201, body: JSON.stringify({ photoUrl: "https://r2/tasks/t2/b.jpg" }) });
    const result = await syncAllPending();
    assert.equal(result.tasks.synced, 1);
    assert.deepEqual(calls.fetches[0].body.items.map((i) => i.uuid), [second.updateId]);
    assert.equal(q.getPendingTaskUpdateForTask("t1").server_photo_url, null); // will try again
    assert.equal(q.getRejectedTaskUpdates().length, 0);
  }
});

test("an expired sign-in (401) on a task photo stops the sync and signs out; the update stays queued", async () => {
  setup();
  const first = queueTask("t1");
  queueTask("t2");
  const before = unauthorized.calls;
  let uploads = 0;
  fs.uploadHandler = async () => (uploads++, { status: 401, body: "{}" });
  await assert.rejects(syncAllPending(), (error) => error.unauthorized === true);
  assert.equal(unauthorized.calls, before + 1); // sent to the sign-in screen once
  assert.equal(uploads, 1); // nothing else is tried with a dead sign-in
  assert.equal(calls.fetches.length, 0);
  assert.equal(q.getPendingTaskUpdateCount(), 2); // both still queued
  assert.equal(q.getPendingTaskUpdateForTask("t1").update_id, first.updateId);
  assert.equal(q.getRejectedTaskUpdates().length, 0);
});

// the sign-in refreshes itself

test("a sync first makes sure the sign-in token is fresh", async () => {
  setup();
  queueTask("t1");
  await syncAllPending();
  assert.equal(refresh.ensureCalls, 1);
});

test("401 on a task photo, but the sign-in refreshes: the whole sync is tried again and the update is sent; nobody is signed out", async () => {
  setup();
  const { updateId } = queueTask("t1");
  refresh.outcome = "refreshed";
  const before = unauthorized.calls;
  let attempt = 0;
  fs.uploadHandler = async () => (++attempt === 1 ? { status: 401, body: "{}" } : { status: 201, body: JSON.stringify({ photoUrl: "https://r2/tasks/t1/a.jpg" }) });
  const result = await syncAllPending();
  assert.equal(refresh.calls, 1);
  assert.equal(unauthorized.calls, before); // not signed out
  assert.equal(result.tasks.synced, 1);
  assert.deepEqual(calls.fetches[0].body.items.map((i) => i.uuid), [updateId]);
  assert.equal(q.getPendingTaskUpdateCount(), 0);
});

test("401 on the batch itself, but the sign-in refreshes: the batch is sent again and goes through", async () => {
  setup();
  const { updateId } = queueTask("t1");
  refresh.outcome = "refreshed";
  let attempt = 0;
  serverReply = async (items) => (++attempt === 1 ? { status: 401, body: {} } : syncAll(items));
  const result = await syncAllPending();
  assert.equal(calls.fetches.length, 2);
  assert.equal(result.tasks.synced, 1);
  assert.deepEqual(calls.fetches[1].body.items.map((i) => i.uuid), [updateId]);
});

test("401 again right after a successful refresh: signed out once, nothing lost", async () => {
  setup();
  queueTask("t1");
  refresh.outcome = "refreshed";
  const before = unauthorized.calls;
  fs.uploadHandler = async () => ({ status: 401, body: "{}" });
  await assert.rejects(syncAllPending(), (error) => error.unauthorized === true);
  assert.equal(refresh.calls, 1); // refreshed once, not in a loop
  assert.equal(unauthorized.calls, before + 1);
  assert.equal(q.getPendingTaskUpdateCount(), 1);
});

test("401 and the server says the sign-in is over ('rejected'): signed out, queue kept", async () => {
  setup();
  queueTask("t1");
  refresh.outcome = "rejected";
  const before = unauthorized.calls;
  fs.uploadHandler = async () => ({ status: 401, body: "{}" });
  await assert.rejects(syncAllPending(), (error) => error.unauthorized === true);
  assert.equal(unauthorized.calls, before + 1);
  assert.equal(q.getPendingTaskUpdateCount(), 1);
});

test("401 but the refresh could not be tried ('later'): NOT signed out, queue kept, tried again on the next run", async () => {
  setup();
  queueTask("t1");
  refresh.outcome = "later";
  const before = unauthorized.calls;
  fs.uploadHandler = async () => ({ status: 401, body: "{}" });
  await assert.rejects(syncAllPending(), (error) => error.unauthorized === true);
  assert.equal(unauthorized.calls, before); // still signed in
  assert.equal(q.getPendingTaskUpdateCount(), 1);
});

// who sends what

test("Purchaser and Site Manager items go in ONE batch only when both are allowed; each role sends its own kind", async () => {
  setup(PURCHASER);
  const expenseId = uid();
  q.queueExpense(expenseId, { vendorName: "V", amount: 5 });
  queueTask("t1");
  const asPurchaser = await syncAllPending();
  assert.deepEqual(calls.fetches[0].body.items.map((i) => i.type), ["expense"]);
  assert.equal(asPurchaser.expenses.synced, 1);
  assert.equal(q.getPendingTaskUpdateCount(), 1); // the Site Manager's entry is untouched

  setSession(SM);
  const asSm = await syncAllPending();
  assert.deepEqual(calls.fetches[1].body.items.map((i) => i.type), ["task_update"]);
  assert.equal(asSm.tasks.synced, 1);
});

test("a task update queued by another user on this phone is not sent", async () => {
  setup();
  queueTask("t1", { userId: "someone-else" });
  const result = await syncAllPending();
  assert.equal(calls.fetches.length, 0);
  assert.equal(result.synced, 0);
  assert.equal(q.getPendingTaskUpdateCount(), 1);
});

test("signed out: nothing is sent and nothing is lost", async () => {
  setup(null);
  queueTask("t1");
  const result = await syncAllPending();
  assert.equal(calls.fetches.length, 0);
  assert.equal(fs.uploads.length, 0);
  assert.equal(result.synced, 0);
  assert.equal(q.getPendingTaskUpdateCount(), 1);
});

test("nothing pending: no network call at all", async () => {
  setup();
  const result = await syncAllPending();
  assert.equal(calls.fetches.length, 0);
  assert.deepEqual(result, { synced: 0, rejected: 0, expenses: { synced: 0, rejected: 0 }, tasks: { synced: 0, rejected: 0 }, scans: { uploaded: 0, rejected: 0 }, checkins: { synced: 0, rejected: 0 }, visits: { synced: 0, rejected: 0 }, disputes: { synced: 0, rejected: 0 }, rejectedItems: [], postponedItems: [], syncedItems: [] });
});

test("expenses still sync exactly as before (response shape unchanged)", async () => {
  setup(PURCHASER);
  const a = uid();
  const b = uid();
  q.queueExpense(a, { vendorName: "A", amount: 1 });
  q.queueExpense(b, { vendorName: "B", amount: 2 });
  serverReply = async () => ({ body: { syncedIds: [a], rejected: [{ id: b, code: "INVALID_AMOUNT", message: "bad" }] } });
  const result = await syncAllPending();
  assert.deepEqual([result.synced, result.rejected], [1, 1]);
  assert.equal(q.getRejectedExpenses()[0].reject_code, "INVALID_AMOUNT");
  assert.equal(q.getPendingCount(), 0);
});

test("role rule on its own: a Purchaser never sends task updates, even ones stored under their own id", async () => {
  setup(PURCHASER);
  queueTask("t1", { userId: "p-1" }); // same id as the signed-in Purchaser
  const result = await syncAllPending();
  assert.equal(calls.fetches.length, 0);
  assert.equal(fs.uploads.length, 0);
  assert.equal(result.synced, 0);
});

test("rejectedItems lists every rejection with its kind, code and message (server and photo upload)", async () => {
  setup();
  const a = queueTask("t1");
  queueTask("t2");
  let first = true;
  fs.uploadHandler = async () => (first ? ((first = false), { status: 201, body: JSON.stringify({ photoUrl: "https://r2/tasks/t1/a.jpg" }) }) : { status: 409, body: JSON.stringify({ error: "closed" }) });
  serverReply = async () => ({ body: { syncedIds: [], rejected: [{ id: a.updateId, code: "SUPERSEDED", message: "waiting" }] } });
  const result = await syncAllPending();
  assert.deepEqual(
    result.rejectedItems.map((i) => [i.kind, i.code]).sort(),
    [["task_update", "SUPERSEDED"], ["task_update", "TASK_CLOSED"]]
  );
});

test("postponedItems: a photo that could not upload yet, and an item the server left unanswered, are reported (so the screen can say 'not sent yet')", async () => {
  setup();
  const a = queueTask("t1");
  const b = queueTask("t2");
  fs.uploadHandler = async (url) =>
    url.includes("/t1/") ? { status: 503, body: "{}" } : { status: 201, body: JSON.stringify({ photoUrl: "https://r2/tasks/t2/b.jpg" }) };
  serverReply = async () => ({ body: { syncedIds: [], rejected: [] } }); // server could not check t2 yet
  const result = await syncAllPending();
  assert.deepEqual(result.postponedItems.map((p) => p.id).sort(), [a.updateId, b.updateId].sort());
  assert.equal(result.synced + result.rejected, 0);
  assert.equal(q.getPendingTaskUpdateCount(), 2); // both still queued, will retry
});

test("a fully sent batch has no postponedItems", async () => {
  setup();
  queueTask("t1");
  const result = await syncAllPending();
  assert.deepEqual(result.postponedItems, []);
  assert.equal(result.tasks.synced, 1);
});

// receipts saved offline

function queueReceipt(userId = "sm-1", name = "r.jpg") {
  const scanId = uid();
  const filePath = `/docs/queued-receipts/${scanId}.jpg`;
  fs.existing.add(filePath);
  const ok = q.queueScan({ scanId, userId, filePath, fileName: name, fileType: "image", mimeType: "image/jpeg", context: { mode: "single", ticket: { ticketId: "t-9", subject: "Cement" }, fileName: name, fileType: "image" } });
  assert.equal(ok.queued, true);
  return { scanId, filePath };
}

test("a receipt saved offline is uploaded to /api/receipts/scans with its context, then removed from the phone", async () => {
  setup();
  const { filePath } = queueReceipt();
  fs.uploadHandler = async () => ({ status: 201, body: JSON.stringify({ scanID: "server-1", status: "Scanning" }) });
  const result = await syncAllPending();
  assert.equal(fs.uploads.length, 1);
  assert.equal(fs.uploads[0].url, "http://api.test/api/receipts/scans");
  assert.equal(fs.uploads[0].options.fieldName, "file");
  assert.equal(JSON.parse(fs.uploads[0].options.parameters.context).ticket.ticketId, "t-9");
  assert.equal(result.scans.uploaded, 1);
  assert.equal(result.synced, 1);
  assert.equal(q.getPendingScanCount(), 0);
  assert.deepEqual(fs.deleted, [filePath]);
  assert.equal(calls.fetches.length, 0); // nothing else to send
});

test("receipt upload: server down keeps it queued (postponed); a bad file is rejected with the reason", async () => {
  setup();
  const a = queueReceipt();
  fs.uploadHandler = async () => ({ status: 503, body: "{}" });
  let result = await syncAllPending();
  assert.equal(q.getPendingScanCount(), 1);
  assert.deepEqual(result.postponedItems.map((p) => [p.kind, p.id]), [["scan", a.scanId]]);

  fs.uploadHandler = async () => ({ status: 400, body: JSON.stringify({ error: "File is not an image or PDF" }) });
  result = await syncAllPending();
  assert.equal(result.scans.rejected, 1);
  assert.equal(q.getPendingScanCount(), 0);
  assert.equal(q.getRejectedScans()[0].error_message, "File is not an image or PDF");
});

test("receipt upload: the file is gone from the phone -> rejected, nothing uploaded", async () => {
  setup();
  const { filePath } = queueReceipt();
  fs.existing.delete(filePath);
  const result = await syncAllPending();
  assert.equal(fs.uploads.length, 0);
  assert.equal(result.scans.rejected, 1);
});

test("an expired sign-in (401) stops the sync and signs out; the receipt stays queued", async () => {
  setup();
  queueReceipt();
  const before = unauthorized.calls;
  fs.uploadHandler = async () => ({ status: 401, body: "{}" });
  await assert.rejects(() => syncAllPending(), /Sign-in expired/);
  assert.equal(unauthorized.calls, before + 1);
  assert.equal(q.getPendingScanCount(), 1);
});

test("only the signed-in user's saved receipts are uploaded", async () => {
  setup();
  queueReceipt("someone-else");
  const result = await syncAllPending();
  assert.equal(fs.uploads.length, 0);
  assert.equal(result.scans.uploaded, 0);
  assert.equal(q.getPendingScanCount(), 1);
});

test("photo upload refused because a submission is already waiting for review -> SUPERSEDED (plain reason), not TASK_CLOSED", async () => {
  setup();
  queueTask("t1");
  fs.uploadHandler = async () => ({
    status: 409,
    body: JSON.stringify({ error: "This task already has a submission waiting for your Project Manager's review.", details: { code: "AWAITING_REVIEW" } }),
  });
  const result = await syncAllPending();
  assert.equal(result.tasks.rejected, 1);
  assert.equal(q.getRejectedTaskUpdates()[0].error_code, "SUPERSEDED");
});

// F10: what synced is named, in the pop-up and the "Recently synced" list.

test("synced items are named in the result and kept in Recently synced for 72 hours", async () => {
  setup(PURCHASER);
  const a = uid();
  q.queueExpense(a, { vendorName: "Padeena Enterprises", amount: 6125 });
  q.labelSyncItem({ itemId: a, userId: "p-1", kind: "expense", title: "Padeena Enterprises", project: "Santos Residence", amount: 6125 });
  const result = await syncAllPending();
  assert.deepEqual(result.syncedItems.map((i) => [i.kind, i.title, i.project, i.amount]), [["expense", "Padeena Enterprises", "Santos Residence", 6125]]);
  const message = buildSyncSummary(result).message;
  assert.match(message, /1 expense synced/);
  assert.match(message, /• Padeena Enterprises · Santos Residence · ₱6,125\.00/);
  const recent = q.getRecentSynced("p-1");
  assert.equal(recent.length, 1);
  assert.equal(recent[0].title, "Padeena Enterprises");
  assert.equal(q.getRecentSynced("someone-else").length, 0); // per person
  // 73 hours later it has left the list, and the tidy-up removes it
  assert.equal(q.getRecentSynced("p-1", Date.now() + 73 * 60 * 60 * 1000).length, 0);
});

test("a task update is named by task and project; a rejected item is NOT listed as synced", async () => {
  setup();
  const ok = queueTask("t1");
  const bad = queueTask("t2");
  q.labelSyncItem({ itemId: ok.updateId, userId: "sm-1", kind: "task_update", title: "Pour slab", project: "Santos Residence" });
  q.labelSyncItem({ itemId: bad.updateId, userId: "sm-1", kind: "task_update", title: "Install rebar", project: "Santos Residence" });
  serverReply = async () => ({ body: { syncedIds: [ok.updateId], rejected: [{ id: bad.updateId, code: "TASK_CLOSED", message: "closed" }] } });
  const result = await syncAllPending();
  assert.deepEqual(result.syncedItems.map((i) => i.title), ["Pour slab"]);
  assert.deepEqual(q.getRecentSynced("sm-1").map((r) => r.title), ["Pour slab"]);
  assert.match(buildSyncSummary(result).message, /• Pour slab · Santos Residence/);
});

test("an item queued before names were kept still syncs and shows a plain kind word", async () => {
  setup(PURCHASER);
  const a = uid();
  q.queueExpense(a, { vendorName: "Old", amount: 1 }); // no label
  const result = await syncAllPending();
  assert.equal(result.synced, 1);
  assert.match(buildSyncSummary(result).message, /• Expense$/m);
  assert.equal(q.getRecentSynced("p-1").length, 0); // nothing to list without a name
});

test("the pop-up names at most 5 items, then 'and N more'", async () => {
  setup(PURCHASER);
  for (let i = 0; i < 7; i += 1) {
    const id = uid();
    q.queueExpense(id, { vendorName: `V${i}`, amount: 1 });
    q.labelSyncItem({ itemId: id, userId: "p-1", kind: "expense", title: `Vendor ${i}`, amount: 1 });
  }
  const message = buildSyncSummary(await syncAllPending()).message;
  assert.equal((message.match(/^• Vendor/gm) || []).length, 5);
  assert.match(message, /• and 2 more$/);
});

test("a label for an item that was replaced or dismissed is tidied away", () => {
  setup();
  q.labelSyncItem({ itemId: "not-queued", userId: "sm-1", kind: "task_update", title: "Gone" });
  q.purgeExpired();
  assert.equal(q.getRecentSynced("sm-1").length, 0);
  assert.equal(shim.rawDb().prepare("SELECT COUNT(*) AS c FROM sync_labels").get().c, 0);
});
