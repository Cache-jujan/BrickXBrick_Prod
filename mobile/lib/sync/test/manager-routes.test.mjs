// P2: where a manager-role notification opens, and who may review a visit. Run from mobile/:  npm test
import test from "node:test";
import assert from "node:assert/strict";
import { MANAGER_TABS, managerRouteForNotification, canReviewVisits, hoursText } from "../../manager-routes.js";
import { homeRouteForRole } from "../../role-routes.js";

const note = (type) => ({ relatedentitytype: type, relatedentityid: "x" });

test("the manager view has the five tabs, and GM, PM and HR all start there", () => {
  assert.deepEqual(MANAGER_TABS, ["index", "attendance", "approvals", "disputes", "account"]);
  for (const r of ["General Manager", "Project Manager", "HR & Payroll Officer"]) assert.equal(homeRouteForRole(r), "/manager", r);
});

test("attendance notices open the Attendance tab for each manager role", () => {
  for (const role of ["General Manager", "Project Manager", "HR & Payroll Officer"]) {
    assert.equal(managerRouteForNotification(note("AttendanceSheet"), role), "/manager/attendance", role);
    assert.equal(managerRouteForNotification(note("Checkin"), role), "/manager/attendance", role);
  }
});

test("a notice with no manager screen is mark-read only; bad input is null", () => {
  assert.equal(managerRouteForNotification(note("Milestone"), "Project Manager"), null);
  assert.equal(managerRouteForNotification({}, "Project Manager"), null);
  assert.equal(managerRouteForNotification(null, "Project Manager"), null);
});

test("only the Project Manager reviews visits", () => {
  assert.equal(canReviewVisits("Project Manager"), true);
  for (const r of ["General Manager", "HR & Payroll Officer", "Site Manager", "Purchaser"]) assert.equal(canReviewVisits(r), false, r);
});

test("hours text shows hours and overtime only, never money", () => {
  assert.equal(hoursText({ regularHours: 8, otHours: null }), "8 h");
  assert.equal(hoursText({ regularHours: 8, otHours: 2 }), "8 h + 2 OT");
  assert.equal(hoursText({ regularHours: null, otHours: 3 }), "3 OT");
  assert.equal(hoursText({ regularHours: null, otHours: null }), "");
});

test("a dispute notice opens the Disputes tab for managers", async () => {
  const { managerRouteForNotification } = await import("../../manager-routes.js");
  for (const role of ["Project Manager", "General Manager", "HR & Payroll Officer"]) {
    assert.equal(managerRouteForNotification({ relatedentitytype: "Dispute" }, role), "/manager/disputes", role);
  }
});
