// Which roles use the phone app, and where each lands after sign-in.
// Plain JavaScript so the rule can be tested with node --test (lib/sync/test/role-routes.test.mjs).

// Purchaser and Site Manager do the field work. The General Manager, Project Manager and
// HR & Payroll Officer get a read-only "Manager view" (app/manager/index.tsx).
export const FIELD_ROLES = ["Purchaser", "Site Manager"];
export const MANAGER_ROLES = ["General Manager", "Project Manager", "HR & Payroll Officer"];

export function isPhoneRole(role) {
  return FIELD_ROLES.includes(role) || MANAGER_ROLES.includes(role);
}

export function homeRouteForRole(role) {
  if (role === "Site Manager") return "/site-manager";
  if (MANAGER_ROLES.includes(role)) return "/manager";
  return "/(tabs)";
}
