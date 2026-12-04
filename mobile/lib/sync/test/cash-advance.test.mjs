// CA2: the phone's checks before a cash advance request is sent, and where its notices open. Run from mobile/:  npm test
import test from "node:test";
import assert from "node:assert/strict";
import { normalizeAmount, requestProblem, STATUS_TONE, waitingAdvances } from "../../cash-advance.js";
import { managerRouteForNotification, APPROVAL_TYPES } from "../../manager-routes.js";

test("amounts: pesos text with at most 2 decimals, more than 0, up to 100,000", () => {
  assert.equal(normalizeAmount("1000"), "1000.00");
  assert.equal(normalizeAmount("1,000.5"), "1000.50");
  assert.equal(normalizeAmount(" ₱ 250.25 "), "250.25");
  assert.equal(normalizeAmount("007"), "7.00");
  for (const bad of ["", "0", "0.00", "-5", "1.234", "abc", "100000.01", "1e3", null, undefined]) assert.equal(normalizeAmount(bad), null, String(bad));
  assert.equal(normalizeAmount("100000"), "100000.00");
});

test("the note is required only on days other than the cash advance day", () => {
  assert.equal(requestProblem({ amount: "500", note: "", isCaDay: true }), null);
  assert.equal(requestProblem({ amount: "500", note: "  ", isCaDay: false }), "note");
  assert.equal(requestProblem({ amount: "500", note: "Medicine", isCaDay: false }), null);
  assert.equal(requestProblem({ amount: "", note: "x", isCaDay: true }), "amount");
  assert.equal(requestProblem({ amount: "500", note: "", isCaDay: undefined }), null, "unknown day: the server decides");
});

test("status tones and the approver's list", () => {
  assert.deepEqual(Object.keys(STATUS_TONE).sort(), ["Approved", "Cancelled", "Rejected", "Released", "Requested"]);
  assert.deepEqual(waitingAdvances([{ status: "Requested", id: 1 }, { status: "Approved" }, { status: "Rejected" }]).map((r) => r.id), [1]);
  assert.deepEqual(waitingAdvances(null), []);
});

test("cash advance notices open the Approvals tab for a PM or the GM", () => {
  assert.ok(APPROVAL_TYPES.includes("CashAdvance") && APPROVAL_TYPES.includes("PayRun"));
  const n = { relatedentitytype: "CashAdvance", relatedentityid: "x" };
  assert.equal(managerRouteForNotification(n, "Project Manager"), "/manager/approvals");
  assert.equal(managerRouteForNotification(n, "General Manager"), "/manager/approvals");
});
