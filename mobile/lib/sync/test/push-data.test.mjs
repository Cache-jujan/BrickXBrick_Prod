// P1: what a push tap carries. Run from mobile/:  npm test
import test from "node:test";
import assert from "node:assert/strict";
import { notificationFromPushData, getPushToken, setPushToken } from "../../push-data.js";

test("push data becomes a notification-shaped object the in-app routing map understands", () => {
  const n = notificationFromPushData({ notificationId: "n1", type: "AttendanceFlagged", entityType: "AttendanceSheet", entityId: "s1" });
  assert.deepEqual(n, { notificationid: "n1", type: "AttendanceFlagged", relatedentitytype: "AttendanceSheet", relatedentityid: "s1" });
});

test("anything that is not ours is ignored, never trusted", () => {
  for (const bad of [null, undefined, "x", 5, [], {}, { entityType: "Task" }, { entityId: "a" }, { entityType: 1, entityId: "a" }, { entityType: "Task", entityId: "" }]) {
    assert.equal(notificationFromPushData(bad), null, JSON.stringify(bad));
  }
  assert.equal(notificationFromPushData({ entityType: "Task", entityId: "a", type: 5, notificationId: {} }).type, "");
});

test("the registered token is remembered for logout and cleared", () => {
  setPushToken("ExponentPushToken[x]");
  assert.equal(getPushToken(), "ExponentPushToken[x]");
  setPushToken(null);
  assert.equal(getPushToken(), null);
});
