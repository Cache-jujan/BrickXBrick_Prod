import test from "node:test";
import assert from "node:assert/strict";
import { canOpenProjectPage, projectPath, attendanceGridPath, PROJECT_PAGE_ROLES } from "./projectLinks.js";
import { readFileSync } from "node:fs";

test("only the General Manager and the Project Manager get a link to a project page", () => {
  assert.equal(projectPath("General Manager", "p1"), "/projects/p1");
  assert.equal(projectPath("Project Manager", "p1", "/checkins?focus=c1"), "/projects/p1/checkins?focus=c1");
  for (const role of ["HR & Payroll Officer", "Site Manager", "Purchaser", "System Administrator", undefined, ""]) {
    assert.equal(canOpenProjectPage(role), false, String(role));
    assert.equal(projectPath(role, "p1"), null, String(role));
  }
  assert.equal(projectPath("General Manager", ""), null, "no project, no link");
});

test("the attendance grid can be filtered to one project", () => {
  assert.equal(attendanceGridPath("abc"), "/attendance?project=abc");
});

test("the roles in the helper are exactly the roles App.jsx allows on /projects/:id", () => {
  const app = readFileSync(new URL("../App.jsx", import.meta.url), "utf8");
  const m = app.match(/const WEB_BROADCAST_ROLES = (\[[^\]]*\])/);
  assert.ok(m, "WEB_BROADCAST_ROLES found");
  assert.deepEqual(JSON.parse(m[1]), PROJECT_PAGE_ROLES);
  // and no page HR can open links to /projects/ without going through the helper
  const hrPages = ["pages/Attendance/AttendanceGridPage.jsx", "components/audit/AuditTrail.jsx", "utils/notificationMeta.js", "pages/Payroll/PayRunsPage.jsx", "pages/Payroll/PayRunDetailPage.jsx", "pages/Payroll/CashAdvancesPage.jsx", "pages/Payroll/DisputesPage.jsx", "pages/Payroll/OfficeAttendancePage.jsx", "pages/Payroll/LaborCostPage.jsx", "pages/Workforce/WorkerProfilePage.jsx", "pages/Workforce/WorkforcePage.jsx", "pages/HR/HRHomePage.jsx"];
  for (const file of hrPages) {
    let text;
    try { text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8"); } catch { continue; }
    const direct = text.split("\n").filter((l) => /["'`]\/projects[/"'`]/.test(l) && !/projectPath|projectLinks/.test(l));
    assert.deepEqual(direct, [], `${file} links to /projects directly`);
  }
});
