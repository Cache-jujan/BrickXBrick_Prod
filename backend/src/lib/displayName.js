// displayName.js: the "username.role" label shown on the organizational side.

// A username is 3 to 30 letters, digits or underscores.
const USERNAME_RE = /^[A-Za-z0-9_]{3,30}$/;

function roleSlug(role) {
  // "HR & Payroll Officer" -> "hr-payroll-officer": any run of non-alphanumerics becomes one dash.
  return String(role || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

// "jala" + "Site Manager" -> "jala.site-manager"
function orgName(username, role) {
  return `${username}.${roleSlug(role)}`;
}

module.exports = { USERNAME_RE, roleSlug, orgName };
