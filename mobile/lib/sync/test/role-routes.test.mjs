import test from "node:test";
import assert from "node:assert/strict";
import { isPhoneRole, homeRouteForRole } from "../../role-routes.js";

test("field roles keep their homes", () => {
  assert.equal(homeRouteForRole("Site Manager"), "/site-manager");
  assert.equal(homeRouteForRole("Purchaser"), "/(tabs)");
});

test("GM, PM and HR land on the Manager view", () => {
  for (const r of ["General Manager", "Project Manager", "HR & Payroll Officer"]) {
    assert.equal(isPhoneRole(r), true, r);
    assert.equal(homeRouteForRole(r), "/manager", r);
  }
});

test("a System Administrator or an unknown role is not a phone role", () => {
  assert.equal(isPhoneRole("System Administrator"), false);
  assert.equal(isPhoneRole("Janitor"), false);
});
