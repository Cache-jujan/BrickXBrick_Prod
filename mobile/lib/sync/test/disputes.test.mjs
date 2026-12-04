// Disputes on the phone (D2): the rules, the offline queue and the sync (photo first, one batch, the same client id
// on every retry, an old dispute reported and not sent). Run from mobile/:  npm test
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./hooks.mjs", import.meta.url);
const shim = await import("./expo-sqlite-shim.mjs");
const { fs } = await import("./file-system-shim.mjs");
const { setSession, refresh } = await import("./auth-shim.mjs");
const q = await import("../db.js");
const { syncAllPending } = await import("../sync.js");
const rules = await import("../dispute.js");
const { buildSyncSummary } = await import("../messages.js");

const SM = { token: "t", user: { id: "sm-1", role: "Site Manager" } };
let n = 0;
const uid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const W1 = uid();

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
    assert.match(url, /\/api\/disputes\/photo$/);
    uploads += 1;
    return { status: 201, body: JSON.stringify({ photoKey: `disputes/sm-1/k${uploads}.jpg` }) };
  };
}

const payload = (extra = {}) => ({ workerId: W1, type: "Attendance", workDate: "2026-12-01", value: "12", claim: "He stayed to finish", ...extra });
function queue(extra = {}) {
  const clientId = extra.clientId ?? uid();
  if (extra.photoPath) fs.existing.add(extra.photoPath);
  const res = q.queueDispute({ clientId, userId: "sm-1", workerId: W1, type: "Attendance", workDate: "2026-12-01", payload: payload(), photoPath: null, ...extra });
  return { clientId, res };
}

test("disputeProblems lists what is missing, in plain words", () => {
  const ok = { workerId: W1, type: "Attendance", workDate: "2026-12-01", value: "12", claim: "" };
  assert.deepEqual(rules.disputeProblems(ok), []);
  assert.ok(rules.disputeProblems({ ...ok, value: "" }).some((p) => /hours/.test(p)));
  assert.ok(rules.disputeProblems({ ...ok, value: "25" }).some((p) => /hours/.test(p)));
  assert.ok(rules.disputeProblems({ ...ok, workDate: null }).some((p) => /day/.test(p)));
  assert.ok(rules.disputeProblems({ ...ok, type: "Late", value: "700" }).some((p) => /minutes/.test(p)));
  assert.deepEqual(rules.disputeProblems({ ...ok, type: "Late", value: "0" }), []);
  assert.ok(rules.disputeProblems({ ...ok, type: "Pay", workDate: null, value: "" }).some((p) => /Write/.test(p)), "pay needs words");
  assert.deepEqual(rules.disputeProblems({ ...ok, type: "CashAdvance", workDate: null, claim: "Paid back 300" }), []);
  assert.ok(rules.disputeProblems({ workerId: null, type: null }).length >= 2);
});

test("buildDisputeData: the right claimed field for the type, no amount, waits for the photo key", () => {
  const row = { payload: payload(), photo_path: null, server_photo_key: null };
  assert.deepEqual(rules.buildDisputeData(row), { workerId: W1, type: "Attendance", workDate: "2026-12-01", claimedHours: "12", claim: "He stayed to finish" });
  assert.equal(rules.buildDisputeData({ ...row, payload: payload({ type: "Overtime", value: "2" }) }).claimedOtHours, "2");
  assert.equal(rules.buildDisputeData({ ...row, payload: payload({ type: "Late", value: "0" }) }).claimedLateMinutes, "0");
  const pay = rules.buildDisputeData({ ...row, payload: payload({ type: "Pay", workDate: null, claim: "Short two days", value: "" }) });
  assert.deepEqual(Object.keys(pay).sort(), ["claim", "type", "workerId"]);
  assert.equal(rules.buildDisputeData({ ...row, photo_path: "file:///d/1.jpg" }), null, "photo not uploaded yet");
  assert.equal(rules.buildDisputeData({ ...row, photo_path: "file:///d/1.jpg", server_photo_key: "disputes/sm-1/a.jpg" }).photoKey, "disputes/sm-1/a.jpg");
});

test("a queued dispute survives a restart; the same person, type and day replaces the waiting one", () => {
  setup();
  const first = queue({ photoPath: "file:///d/1.jpg" });
  assert.equal(first.res.queued, true);
  q.initDb();
  assert.equal(q.getPendingDisputes("sm-1").length, 1);
  assert.equal(q.getPendingDisputeCount(), 1);
  const second = queue();
  assert.equal(second.res.replacedPhotoPath, "file:///d/1.jpg");
  assert.equal(q.getPendingDisputes("sm-1").length, 1);
  assert.equal(q.getPendingDisputes("sm-1")[0].client_id, second.clientId);
  queue({ type: "Late", payload: payload({ type: "Late", value: "0" }) });
  assert.equal(q.getPendingDisputes("sm-1").length, 2, "another type is its own entry");
  assert.equal(q.canEnqueue({ now: Date.now() + 73 * 3600000 }).allowed, false, "the 72-hour rule counts disputes");
});

test("sync: the photo uploads once, the dispute goes in one batch with its client id, and it is cleared", async () => {
  setup();
  const { clientId } = queue({ photoPath: "file:///d/1.jpg" });
  const result = await syncAllPending({});
  assert.equal(uploads, 1);
  assert.equal(batches.length, 1);
  assert.deepEqual(batches[0].items.map((i) => [i.uuid, i.type]), [[clientId, "dispute"]]);
  assert.equal(batches[0].items[0].data.photoKey, "disputes/sm-1/k1.jpg");
  assert.equal(result.disputes.synced, 1);
  assert.equal(q.getPendingDisputes("sm-1").length, 0);
  assert.match(buildSyncSummary(result).message, /dispute/);
});

test("sync: a failed batch keeps the dispute and does not upload the photo twice; a refusal is final and shown", async () => {
  setup();
  const { clientId } = queue({ photoPath: "file:///d/1.jpg" });
  serverReply = async () => ({ status: 500, body: {} });
  await assert.rejects(syncAllPending({}));
  assert.equal(q.getPendingDisputes("sm-1").length, 1);
  serverReply = async (items) => ({ body: { syncedIds: [], rejected: [{ id: items[0].uuid, code: "NOT_YOUR_CREW", message: "That person is not on one of your projects" }] } });
  const result = await syncAllPending({});
  assert.equal(uploads, 1, "uploaded once across both tries");
  assert.equal(result.disputes.rejected, 1);
  assert.equal(q.getRejectedDisputes("sm-1")[0].client_id, clientId);
  assert.equal(q.dismissRejectedDispute(clientId), "file:///d/1.jpg");
  assert.equal(q.getRejectedDisputes("sm-1").length, 0);
});

test("sync: a dispute saved more than 72 hours ago is reported and not sent; only a Site Manager sends disputes", async () => {
  setup();
  queue();
  const result = await syncAllPending({ now: Date.now() + 73 * 3600000 });
  assert.equal(batches.length, 0);
  assert.equal(result.rejectedItems[0].code, "TOO_OLD");
  setup({ token: "t", user: { id: "sm-1", role: "Purchaser" } });
  queue();
  await syncAllPending({});
  assert.equal(batches.length, 0, "a Purchaser's phone does not send them");
});
