// Site visits on the phone (A3): the pure rules, the offline queue, and the sync (photos first, one batch,
// the same clientSubmissionId on every retry, an old visit reported and not sent). Run from mobile/:  npm test
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./hooks.mjs", import.meta.url);
const shim = await import("./expo-sqlite-shim.mjs");
const { fs } = await import("./file-system-shim.mjs");
const { setSession, refresh } = await import("./auth-shim.mjs");
const q = await import("../db.js");
const { syncAllPending } = await import("../sync.js");
const rules = await import("../site-visit.js");
const cache = await import("../offline-cache.js");
const { buildSyncSummary } = await import("../messages.js");

const SM = { token: "t", user: { id: "sm-1", role: "Site Manager" } };
let n = 0;
const uid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const PROJECT = uid();
const W1 = uid();
const W2 = uid();

let batches;
let uploads;
let serverReply;
function setup(session = SM) {
  shim.resetShim();
  q.initDb();
  fs.reset();
  batches = [];
  uploads = 0;
  serverReply = async (items) => ({ body: { syncedIds: items.map((i) => i.uuid), rejected: [] } });
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    batches.push(body);
    const reply = await serverReply(body.items);
    return { ok: (reply.status ?? 200) < 300, status: reply.status ?? 200, json: async () => reply.body };
  };
  setSession(session);
  refresh.outcome = "unavailable";
  fs.uploadHandler = async (url) => {
    assert.match(url, /\/api\/visits\/photo$/);
    uploads += 1;
    return { status: 201, body: JSON.stringify({ photoKey: `attendance/${PROJECT}/2026-12-01/k${uploads}.jpg` }) };
  };
}

const payload = () => ({
  checkin: { siteStatus: "On Track", summary: "Slab poured" },
  photoCapturedAt: ["2026-12-01T03:00:00.000Z", "2026-12-01T03:01:00.000Z"],
  lines: [
    { workerId: W1, present: true, regularHours: 8, lateMinutes: 0, photoIdx: [0, 1] },
    { workerId: W2, present: true, regularHours: 4, photoIdx: [1] },
  ],
});
function queue(extra = {}) {
  const photoPaths = extra.photoPaths ?? ["file:///v/1.jpg", "file:///v/2.jpg"];
  photoPaths.forEach((p) => fs.existing.add(p));
  const clientId = extra.clientId ?? uid();
  const res = q.queueVisit({
    clientId, userId: "sm-1", projectId: PROJECT, visit: "EndOfDay", workDate: "2026-12-01",
    capturedAt: extra.capturedAt ?? new Date(Date.now() - 3600000).toISOString(), payload: payload(), ...extra, photoPaths,
  });
  return { clientId, res };
}

// rules

test("visitProblems lists what is missing, in plain words", () => {
  const ok = { projectId: PROJECT, visit: "EndOfDay", checkin: { siteStatus: "On Track", summary: "x" }, photoCount: 1, lines: [{ workerId: W1, present: true, regularHours: 8, photoIdx: [0] }] };
  assert.deepEqual(rules.visitProblems(ok), []);
  assert.ok(rules.visitProblems({ ...ok, lines: [{ ...ok.lines[0], regularHours: undefined }] }).some((p) => /hours/.test(p)));
  assert.ok(rules.visitProblems({ ...ok, lines: [{ ...ok.lines[0], photoIdx: [] }] }).some((p) => /photo/.test(p)));
  assert.deepEqual(rules.visitProblems({ ...ok, visit: "OT", checkin: null, lines: [{ workerId: W1, present: true, otHours: 2, photoIdx: [] }], previousDay: true }), []);
  assert.ok(rules.visitProblems({ ...ok, visit: "OT", checkin: null, lines: [{ workerId: W1, present: true, otHours: 0, photoIdx: [0] }] }).some((p) => /overtime/.test(p)));
  assert.ok(rules.visitProblems({ ...ok, photoCount: 11 }).some((p) => /at most 10/.test(p)));
  assert.ok(rules.visitProblems({ ...ok, checkin: { siteStatus: "On Track", summary: " " } }).some((p) => /summary/.test(p)));
});

// queue

test("a queued visit with photos survives a restart (the database is reopened)", () => {
  setup();
  const { clientId, res } = queue();
  assert.equal(res.queued, true);
  q.initDb(); // the app starts again
  const rows = q.getPendingVisits("sm-1");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].client_id, clientId);
  assert.deepEqual(rows[0].photo_paths, ["file:///v/1.jpg", "file:///v/2.jpg"]);
  assert.equal(rows[0].payload.lines.length, 2);
  assert.ok(rows[0].captured_at);
  assert.equal(q.getPendingVisitCount(), 1);
});

test("the queue limit counts visits; saving the same Morning/Midday/End of day visit again replaces the waiting one, OT adds", () => {
  setup();
  const first = queue({ visit: "Midday" });
  const second = queue({ visit: "Midday" });
  assert.deepEqual(second.res.replacedPhotoPaths, ["file:///v/1.jpg", "file:///v/2.jpg"]);
  assert.equal(q.getPendingVisits("sm-1").length, 1);
  assert.notEqual(first.clientId, second.clientId);
  queue({ visit: "OT" });
  queue({ visit: "OT" });
  assert.equal(q.getPendingVisits("sm-1").length, 3);
  assert.equal(q.canEnqueue({ now: Date.now() + 73 * 3600000 }).allowed, false, "oldest pending entry older than 72 hours blocks new entries");
});

// sync

test("sync: photos upload first, then ONE item carries the server keys, the phone times and the visit id", async () => {
  setup();
  const { clientId } = queue();
  const r = await syncAllPending();
  assert.equal(uploads, 2);
  assert.equal(batches.length, 1);
  const item = batches[0].items[0];
  assert.equal(item.uuid, clientId);
  assert.equal(item.type, "site_visit");
  assert.ok(item.capturedAt);
  assert.equal(item.data.visit, "EndOfDay");
  assert.deepEqual(item.data.photos.map((p) => p.photoKey), [`attendance/${PROJECT}/2026-12-01/k1.jpg`, `attendance/${PROJECT}/2026-12-01/k2.jpg`]);
  assert.deepEqual(item.data.lines[0].photoKeys, item.data.photos.map((p) => p.photoKey));
  assert.deepEqual(item.data.lines[1].photoKeys, [item.data.photos[1].photoKey]);
  assert.equal(item.data.lines[1].regularHours, 4);
  assert.equal(r.visits.synced, 1);
  assert.equal(r.synced, 1);
  assert.equal(q.getPendingVisits("sm-1").length, 0);
  assert.equal(buildSyncSummary(r).message.includes("1 site visit sent"), true);
  assert.ok(fs.deleted.includes("file:///v/1.jpg"), "photo files are removed after a successful send");
});

test("an OT visit sends no check-in", async () => {
  setup();
  q.queueVisit({
    clientId: uid(), userId: "sm-1", projectId: PROJECT, visit: "OT", workDate: "2026-11-30", capturedAt: new Date().toISOString(),
    payload: { lines: [{ workerId: W1, present: true, otHours: 2, photoIdx: [] }] }, photoPaths: [],
  });
  await syncAllPending();
  const data = batches[0].items[0].data;
  assert.equal("checkin" in data, false);
  assert.equal(data.workDate, "2026-11-30");
  assert.deepEqual(data.lines[0], { workerId: W1, present: true, otHours: 2, photoKeys: [] });
});

test("a failed batch keeps the visit and its photo keys; the retry sends the SAME clientSubmissionId without uploading again", async () => {
  setup();
  const { clientId } = queue();
  serverReply = async () => ({ status: 503, body: {} });
  await assert.rejects(() => syncAllPending());
  assert.equal(uploads, 2);
  assert.equal(q.getPendingVisits("sm-1").length, 1);
  assert.equal(q.getPendingVisits("sm-1")[0].server_photo_keys.length, 2);
  serverReply = async (items) => ({ body: { syncedIds: items.map((i) => i.uuid), rejected: [] } });
  await syncAllPending();
  assert.equal(uploads, 2, "no photo is uploaded twice");
  assert.equal(batches.length, 2);
  assert.equal(batches[1].items[0].uuid, clientId);
  assert.deepEqual(batches[1].items[0].data.photos, batches[0].items[0].data.photos);
  assert.equal(q.getPendingVisits("sm-1").length, 0);
});

test("a photo upload that fails for a weak signal keeps the item queued and reports it as not sent yet", async () => {
  setup();
  queue();
  fs.uploadHandler = async () => { throw new Error("Network request failed"); };
  const r = await syncAllPending();
  assert.equal(batches.length, 0);
  assert.equal(r.postponedItems[0].kind, "site_visit");
  assert.equal(q.getPendingVisits("sm-1").length, 1);
});

test("a visit older than 72 hours is reported, not sent, and nothing is uploaded for it", async () => {
  setup();
  const { clientId } = queue({ capturedAt: new Date(Date.now() - 73 * 3600000).toISOString() });
  const fresh = queue({ visit: "Midday" });
  const r = await syncAllPending();
  assert.equal(batches[0].items.length, 1);
  assert.equal(batches[0].items[0].uuid, fresh.clientId);
  assert.equal(uploads, 2, "only the fresh visit's photos went up");
  assert.deepEqual(r.rejectedItems.map((i) => [i.kind, i.id, i.code]), [["site_visit", clientId, "TOO_OLD"]]);
  assert.equal(q.getRejectedVisits("sm-1").length, 1);
  assert.match(buildSyncSummary(r).message, /not synced/);
  const paths = q.dismissRejectedVisit(clientId);
  assert.equal(paths.length, 2);
  assert.equal(q.getRejectedVisits("sm-1").length, 0);
});

test("a server refusal is kept for the person to read; an unanswered item stays pending", async () => {
  setup();
  const a = queue({ visit: "Morning" });
  const b = queue({ visit: "Midday" });
  serverReply = async () => ({ body: { syncedIds: [], rejected: [{ id: a.clientId, code: "WORKER_NOT_EMPLOYED", message: "Not employed on 2026-12-01: Worker A" }] } });
  const r = await syncAllPending();
  assert.equal(r.visits.rejected, 1);
  assert.match(q.getRejectedVisits("sm-1")[0].error_message, /Worker A/);
  assert.equal(q.getPendingVisits("sm-1").map((x) => x.client_id).join(), b.clientId);
  assert.ok(r.postponedItems.some((i) => i.id === b.clientId));
});

test("only a Site Manager sends visits, and only their own", async () => {
  setup();
  queue();
  setSession({ token: "t", user: { id: "p-1", role: "Purchaser" } });
  await syncAllPending();
  assert.equal(batches.length, 0);
  setSession({ token: "t", user: { id: "sm-2", role: "Site Manager" } });
  await syncAllPending();
  assert.equal(batches.length, 0);
});

// crew cache

test("the crew list is cached per project and shown offline", async () => {
  setup();
  const load = async () => ({ crew: [{ workerId: W1, fullName: "Worker A", workerCode: "W-0001", nickname: null, source: "assigned" }] });
  const live = await cache.loadCrew(PROJECT, "sm-1", load, { isOnline: true });
  assert.equal(live.fromCache, false);
  const off = await cache.loadCrew(PROJECT, "sm-1", async () => { throw new Error("must not be called"); }, { isOnline: false });
  assert.equal(off.fromCache, true);
  assert.equal(off.data.crew[0].fullName, "Worker A");
  await assert.rejects(() => cache.loadCrew(uid(), "sm-1", load, { isOnline: false }), /nothing saved/);
});
