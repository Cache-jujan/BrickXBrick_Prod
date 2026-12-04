// R3: pesos on the phone and the pay runs waiting for the GM. Run from mobile/:  npm test
import test from "node:test";
import assert from "node:assert/strict";
import { peso } from "../../peso-text.js";
import { managerRouteForNotification, periodText, waitingRuns } from "../../manager-routes.js";

test("pesos are grouped with two decimals; bad input is a dash", () => {
  assert.equal(peso("1234.5"), "₱1,234.50");
  assert.equal(peso("-127"), "−₱127.00");
  assert.equal(peso("-0.00"), "₱0.00");
  assert.equal(peso(null), "—");
  assert.equal(peso("1e5"), "—");
});

test("a pay run notice opens the Approvals tab for each manager role", () => {
  for (const role of ["General Manager", "Project Manager", "HR & Payroll Officer"]) {
    assert.equal(managerRouteForNotification({ relatedentitytype: "PayRun", relatedentityid: "x" }, role), "/manager/approvals", role);
  }
});

test("only runs waiting for approval are listed", () => {
  const runs = [{ status: "Draft" }, { status: "Submitted", runId: "a" }, { status: "Released" }, { status: "Submitted", runId: "b" }];
  assert.deepEqual(waitingRuns(runs).map((r) => r.runId), ["a", "b"]);
  assert.deepEqual(waitingRuns(null), []);
});

test("the period text", () => {
  assert.equal(periodText("2026-03-02", "2026-03-07"), "Mar 2 – Mar 7, 2026");
  assert.equal(periodText("x", "2026-03-07"), "");
});
