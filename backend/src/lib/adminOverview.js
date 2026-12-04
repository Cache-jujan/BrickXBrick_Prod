// F1: the counts shown at the top of the System Administrator's page.
// Everything here is read-only and comes from tables the app already has.
const { query: defaultQuery } = require("./db");

async function loadAdminOverview(deps = {}) {
    const runQuery = deps.query || defaultQuery;

    const totals = await runQuery(
        `SELECT
           (SELECT COUNT(*)::int FROM Users WHERE status = 'Active')   AS active,
           (SELECT COUNT(*)::int FROM Users WHERE status = 'Inactive') AS inactive,
           (SELECT COUNT(*)::int FROM Users WHERE lockoutUntil IS NOT NULL AND lockoutUntil > NOW()) AS locked`
    );
    const byRole = await runQuery(
        `SELECT role, COUNT(*)::int AS count FROM Users WHERE status = 'Active' GROUP BY role`
    );

    const row = totals.rows[0] || {};
    return {
        active: row.active || 0,
        inactive: row.inactive || 0,
        locked: row.locked || 0,
        byRole: Object.fromEntries(byRole.rows.map((r) => [r.role, r.count])),
    };
}

module.exports = { loadAdminOverview };
