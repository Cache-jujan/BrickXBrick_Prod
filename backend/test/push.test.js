// P1: push notifications. notify() rows start 'pending'; the sender sends what is committed (Expo is a fake fetch here),
// marks sent / none / failed, deletes dead tokens, retries; the token routes. Runs inside one rolled-back transaction on the
// local database and is skipped without DATABASE_URL.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const { Client } = require("pg");

process.env.SUPABASE_JWKS_URL = "http://localhost/jwks";
process.env.SUPABASE_URL = "http://localhost";

function stub(relative, exports) {
  const file = require.resolve(relative);
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}
const run = process.env.DATABASE_URL ? test : test.skip;
let db; let withTx; let server; let me; let u1; let u2; let n = 0;
const T1 = "ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]";
const T2 = "ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]";

const { notify } = require("../src/lib/notify");
const { sendPendingPushes, MAX_ATTEMPTS } = require("../src/lib/pushSender");

const ENTITY = "00000000-0000-4000-8000-0000000000aa";
// Rows written in one transaction share a createdAt, so each note gets its own entity id and is found by it.
const entityOf = new Map();
const newNote = async (user, message = "Visit flagged") => {
  const entityId = (await db.query("SELECT gen_random_uuid() AS id")).rows[0].id;
  await notify(db, { recipientIds: [user], type: "AttendanceFlagged", entityType: "AttendanceSheet", entityId, message });
  const id = (await db.query("SELECT notificationId FROM notifications WHERE relatedEntityId = $1", [entityId])).rows[0].notificationid;
  entityOf.set(id, entityId);
  return id;
};
const status = async (id) => (await db.query("SELECT push_status, push_attempts, push_sent_at FROM notifications WHERE notificationId = $1", [id])).rows[0];
// A fake Expo: records each call; `reply(messages)` returns the tickets.
const fakeExpo = (reply) => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const messages = JSON.parse(init.body);
    calls.push({ url, init, messages });
    const r = reply(messages);
    return { ok: (r.status ?? 200) < 300, status: r.status ?? 200, json: async () => ({ data: r.tickets }) };
  };
  return { calls, fetchImpl };
};
const okAll = (messages) => ({ tickets: messages.map((_, i) => ({ status: "ok", id: `t${i}` })) });
const send = (fetchImpl) => sendPendingPushes({ fetchImpl, withTransaction: withTx, accessToken: "" });

run("setup", async () => {
  db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  await db.query("BEGIN");
  withTx = async (fn) => {
    await db.query(`SAVEPOINT tx${++n}`);
    const name = `tx${n}`;
    try { const r = await fn(db); await db.query(`RELEASE SAVEPOINT ${name}`); return r; }
    catch (e) { await db.query(`ROLLBACK TO SAVEPOINT ${name}`); throw e; }
  };
  // Whatever pending rows the database already holds are not part of this test.
  await db.query("UPDATE notifications SET push_status = 'none' WHERE push_status = 'pending'");
  const user = async (name) => (await db.query(
    "INSERT INTO users (name, fullname, email, supabaseUserId, role, status) VALUES ($1, $2, $3, gen_random_uuid(), 'Site Manager', 'Active') RETURNING userId",
    [name, `${name} full`, `${name}.p1test@gmail.com`])).rows[0].userid;
  u1 = await user("push.one");
  u2 = await user("push.two");
  stub("../src/lib/db", { query: (t, p) => db.query(t, p), withTransaction: withTx });
  stub("../src/middleware/auth", { requireAuth: (req, _res, next) => { req.user = me; next(); } });
  stub("../src/lib/supabaseAnon", { supabaseAnon: { auth: {} } });
  stub("../src/lib/supabaseAdmin", { supabaseAdmin: { auth: { admin: {} } } });
  delete require.cache[require.resolve("../src/routes/me")];
  const app = express();
  app.use(express.json());
  app.use("/api/me", require("../src/routes/me"));
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message }));
  server = await new Promise((r) => { const s = http.createServer(app).listen(0, () => r(s)); });
  me = { id: u1, role: "Site Manager" };
});

run("a notification written by notify() starts pending; rows that existed before the migration are none", async () => {
  const id = await newNote(u1);
  assert.equal((await status(id)).push_status, "pending");
  assert.equal((await db.query("SELECT column_default FROM information_schema.columns WHERE table_name = 'notifications' AND column_name = 'push_status'")).rows[0].column_default, "'pending'::character varying");
  await db.query("UPDATE notifications SET push_status = 'none' WHERE notificationId = $1", [id]);
});

run("the sender sends a pending row with the right message, marks it sent and does not send it again", async () => {
  await db.query("INSERT INTO device_push_tokens (userId, expoPushToken) VALUES ($1, $2)", [u1, T1]);
  const id = await newNote(u1, "Your visit was flagged");
  const expo = fakeExpo(okAll);
  const out = await send(expo.fetchImpl);
  assert.equal(out.sent, 1);
  assert.equal(expo.calls.length, 1);
  assert.equal(expo.calls[0].url, "https://exp.host/--/api/v2/push/send");
  const [m] = expo.calls[0].messages;
  assert.deepEqual([m.to, m.title, m.body, m.channelId], [T1, "JJC-R", "Your visit was flagged", "default"]);
  assert.deepEqual(m.data, { notificationId: id, type: "AttendanceFlagged", entityType: "AttendanceSheet", entityId: entityOf.get(id) });
  const row = await status(id);
  assert.equal(row.push_status, "sent");
  assert.ok(row.push_sent_at);
  const again = fakeExpo(okAll);
  await send(again.fetchImpl);
  assert.equal(again.calls.length, 0, "a sent row is never sent twice");
});

run("a person with no phone registered is marked none and nothing is sent", async () => {
  const id = await newNote(u2);
  const expo = fakeExpo(okAll);
  const out = await send(expo.fetchImpl);
  assert.equal(out.none, 1);
  assert.equal(expo.calls.length, 0);
  assert.equal((await status(id)).push_status, "none");
});

run("a transaction that rolls back leaves nothing to send", async () => {
  const before = (await db.query("SELECT COUNT(*)::int AS n FROM notifications WHERE push_status = 'pending'")).rows[0].n;
  await assert.rejects(withTx(async (client) => {
    await notify(client, { recipientIds: [u1], type: "AttendanceFlagged", entityType: "AttendanceSheet", entityId: ENTITY, message: "never committed" });
    throw new Error("the change failed");
  }), /the change failed/);
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM notifications WHERE push_status = 'pending'")).rows[0].n, before);
  const expo = fakeExpo(okAll);
  await send(expo.fetchImpl);
  assert.equal(expo.calls.length, 0);
});

run("a token Expo calls DeviceNotRegistered is deleted, and a row with only dead phones becomes none", async () => {
  await db.query("INSERT INTO device_push_tokens (userId, expoPushToken) VALUES ($1, $2)", [u2, T2]);
  const id = await newNote(u2);
  const expo = fakeExpo((ms) => ({ tickets: ms.map(() => ({ status: "error", message: "gone", details: { error: "DeviceNotRegistered" } })) }));
  const out = await send(expo.fetchImpl);
  assert.equal(out.removedTokens, 1);
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM device_push_tokens WHERE expoPushToken = $1", [T2])).rows[0].n, 0);
  assert.equal((await status(id)).push_status, "none");
});

run("a failure is retried on the next pass and given up after the fifth try; a server error counts the same", async () => {
  const id = await newNote(u1);
  const rate = fakeExpo((ms) => ({ tickets: ms.map(() => ({ status: "error", message: "slow down", details: { error: "MessageRateExceeded" } })) }));
  for (let i = 1; i < MAX_ATTEMPTS; i += 1) {
    await send(rate.fetchImpl);
    assert.deepEqual([(await status(id)).push_status, (await status(id)).push_attempts], ["pending", i]);
  }
  const down = fakeExpo(() => ({ status: 503, tickets: null }));
  const out = await send(down.fetchImpl);
  assert.equal(out.failed, 1);
  assert.deepEqual([(await status(id)).push_status, (await status(id)).push_attempts], ["failed", MAX_ATTEMPTS]);
  // the network itself failing is also a retry, never a crash
  const id2 = await newNote(u1);
  await send(async () => { throw new Error("socket hang up"); });
  assert.deepEqual([(await status(id2)).push_status, (await status(id2)).push_attempts], ["pending", 1]);
  await db.query("UPDATE notifications SET push_status = 'none' WHERE notificationId = $1", [id2]);
});

run("messages go to Expo in chunks of 100", async () => {
  await db.query("INSERT INTO device_push_tokens (userId, expoPushToken) VALUES ($1, $2)", [u1, "ExponentPushToken[cccccccccccccccccccccc]"]);
  for (let i = 0; i < 60; i += 1) await newNote(u1, `note ${i}`);
  const expo = fakeExpo(okAll);
  const out = await send(expo.fetchImpl);
  assert.equal(out.sent, 60);
  assert.deepEqual(expo.calls.map((c) => c.messages.length), [100, 20], "60 notifications x 2 phones = 120 messages");
});

run("POST /api/me/push-tokens saves the phone; the same phone signing in as someone else moves to them; bad tokens are 400", async () => {
  const post = (body) => fetch(`http://127.0.0.1:${server.address().port}/api/me/push-tokens`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const T3 = "ExponentPushToken[dddddddddddddddddddddd]";
  me = { id: u1, role: "Site Manager" };
  assert.equal((await post({ token: T3, platform: "android" })).status, 204);
  assert.equal((await post({ token: T3 })).status, 204, "saving twice is fine");
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM device_push_tokens WHERE expoPushToken = $1", [T3])).rows[0].n, 1);
  for (const bad of [{}, { token: "" }, { token: "abc" }, { token: "ExponentPushToken[]" }, { token: 5 }, { token: `ExponentPushToken[${"x".repeat(300)}]` }]) {
    assert.equal((await post(bad)).status, 400, JSON.stringify(bad).slice(0, 40));
  }
  me = { id: u2, role: "HR & Payroll Officer" }; // any role
  assert.equal((await post({ token: T3, platform: "ios" })).status, 204);
  const row = (await db.query("SELECT userId, platform FROM device_push_tokens WHERE expoPushToken = $1", [T3])).rows[0];
  assert.deepEqual([row.userid, row.platform], [u2, "ios"]);
});

run("DELETE /api/me/push-tokens/:token removes only your own phone", async () => {
  const T3 = "ExponentPushToken[dddddddddddddddddddddd]"; // owned by u2 now
  const del = (token) => fetch(`http://127.0.0.1:${server.address().port}/api/me/push-tokens/${encodeURIComponent(token)}`, { method: "DELETE" });
  me = { id: u1, role: "Site Manager" };
  assert.equal((await del(T3)).status, 204);
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM device_push_tokens WHERE expoPushToken = $1", [T3])).rows[0].n, 1, "not yours: still there");
  me = { id: u2, role: "HR & Payroll Officer" };
  assert.equal((await del(T3)).status, 204);
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM device_push_tokens WHERE expoPushToken = $1", [T3])).rows[0].n, 0);
});

run("teardown", async () => { server.close(); await db.query("ROLLBACK"); await db.end(); });
