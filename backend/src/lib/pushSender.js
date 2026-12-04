// pushSender.js (P1): sends the notifications that notify() wrote to the people's phones, with the app closed.
//
// notify() only inserts the row (push_status 'pending') inside the caller's transaction, so a rolled-back change leaves
// nothing to send. This runs every few seconds from server.js and sends what is committed:
//   1. lock up to 100 pending rows (FOR UPDATE SKIP LOCKED: two servers never send the same one twice)
//   2. a person with no phone registered -> 'none'
//   3. POST the messages to Expo in chunks of 100 (title = the app name, body = the message, data = what to open)
//   4. a token Expo calls DeviceNotRegistered is deleted; a row with at least one delivered message is 'sent';
//      the rest are tried again on the next pass and given up ('failed') after MAX_ATTEMPTS.
// Off unless PUSH_ENABLED=true (server.js).
const db = require("./db");

const EXPO_URL = "https://exp.host/--/api/v2/push/send";
const BATCH = 100;
const MAX_ATTEMPTS = 5;
const TIMEOUT_MS = 10_000;
const APP_NAME = "JJC-R";

/**
 * One pass. Returns { sent, failed, none, retry, removedTokens }.
 *   deps.fetchImpl      the HTTP call (a test passes a fake)
 *   deps.withTransaction  (fn(client)) like lib/db
 */
async function sendPendingPushes(deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const withTransaction = deps.withTransaction || db.withTransaction;
  const accessToken = deps.accessToken !== undefined ? deps.accessToken : process.env.EXPO_ACCESS_TOKEN;
  const out = { sent: 0, failed: 0, none: 0, retry: 0, removedTokens: 0 };

  await withTransaction(async (client) => {
    const rows = (await client.query(
      `SELECT notificationId, recipientId, type, relatedEntityType, relatedEntityId, message, push_attempts
         FROM notifications
        WHERE push_status = 'pending'
        ORDER BY createdAt
        LIMIT ${BATCH}
        FOR UPDATE SKIP LOCKED`
    )).rows;
    if (rows.length === 0) return;

    const tokens = (await client.query(
      "SELECT userId, expoPushToken FROM device_push_tokens WHERE userId = ANY($1::uuid[])",
      [[...new Set(rows.map((r) => r.recipientid))]]
    )).rows;
    const tokensOf = new Map();
    for (const t of tokens) tokensOf.set(t.userid, [...(tokensOf.get(t.userid) || []), t.expopushtoken]);

    const messages = []; // one per notification x token
    const owner = [];    // the notification each message belongs to
    const settled = new Map(); // notificationId -> { ok, errors, dead }
    for (const r of rows) {
      const list = tokensOf.get(r.recipientid) || [];
      if (list.length === 0) {
        await client.query("UPDATE notifications SET push_status = 'none' WHERE notificationId = $1", [r.notificationid]);
        out.none += 1;
        continue;
      }
      settled.set(r.notificationid, { ok: 0, errors: 0, dead: 0, tokens: list.length, attempts: r.push_attempts });
      for (const to of list) {
        messages.push({
          to, title: APP_NAME, body: r.message, sound: "default", channelId: "default", priority: "high",
          data: { notificationId: r.notificationid, type: r.type, entityType: r.relatedentitytype, entityId: r.relatedentityid },
        });
        owner.push(r.notificationid);
      }
    }

    const deadTokens = new Set();
    for (let i = 0; i < messages.length; i += BATCH) {
      const chunk = messages.slice(i, i + BATCH);
      let tickets = null;
      try {
        const res = await fetchImpl(EXPO_URL, {
          method: "POST",
          headers: {
            Accept: "application/json", "Content-Type": "application/json",
            ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
          },
          body: JSON.stringify(chunk),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (res.ok) tickets = (await res.json())?.data;
        else console.error(`Push: Expo answered ${res.status}`);
      } catch (err) {
        console.error("Push: could not reach Expo:", err.message);
      }
      chunk.forEach((message, j) => {
        const s = settled.get(owner[i + j]);
        const ticket = Array.isArray(tickets) ? tickets[j] : null;
        if (ticket?.status === "ok") s.ok += 1;
        else if (ticket?.details?.error === "DeviceNotRegistered") { s.dead += 1; deadTokens.add(message.to); }
        else s.errors += 1;
      });
    }

    if (deadTokens.size > 0) {
      await client.query("DELETE FROM device_push_tokens WHERE expoPushToken = ANY($1::text[])", [[...deadTokens]]);
      out.removedTokens = deadTokens.size;
    }
    for (const [id, s] of settled) {
      if (s.ok > 0) {
        await client.query("UPDATE notifications SET push_status = 'sent', push_sent_at = NOW(), push_attempts = push_attempts + 1 WHERE notificationId = $1", [id]);
        out.sent += 1;
      } else if (s.errors === 0 && s.dead === s.tokens) {
        await client.query("UPDATE notifications SET push_status = 'none' WHERE notificationId = $1", [id]); // only dead phones
        out.none += 1;
      } else if (s.attempts + 1 >= MAX_ATTEMPTS) {
        await client.query("UPDATE notifications SET push_status = 'failed', push_attempts = push_attempts + 1 WHERE notificationId = $1", [id]);
        out.failed += 1;
      } else {
        await client.query("UPDATE notifications SET push_attempts = push_attempts + 1 WHERE notificationId = $1", [id]);
        out.retry += 1;
      }
    }
  });
  return out;
}

module.exports = { sendPendingPushes, EXPO_URL, MAX_ATTEMPTS, BATCH };
