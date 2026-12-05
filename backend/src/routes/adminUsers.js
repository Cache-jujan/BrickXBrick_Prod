// adminUsers.js: F1 account actions. System Administrator only.
const express = require("express");
const { query, withTransaction } = require("../lib/db");
const { supabaseAdmin } = require("../lib/supabaseAdmin");
const { supabaseAnon } = require("../lib/supabaseAnon");
const { setPasswordUrl } = require("../lib/passwordLink");
const { findOpenWork, hasOpenWork, describeOpenWork } = require("../lib/userOpenWork");
const { loadAdminOverview } = require("../lib/adminOverview");
const { roleSlug } = require("../lib/displayName");
const { saveSettingsWithAudit } = require("../lib/settingsAudit");
const { requireAuth } = require("../middleware/auth");
const { requireRole } = require("../middleware/requireRole");
const { LIMITS, InputError, text } = require("../lib/inputRules");
const {
  loadRoleUsage, validateRoleLimits, saveRoleLimits, roleFull, lockRole, LimitInputError, settingKey,
} = require("../lib/roleLimits");
const { GENERIC_ERROR_MESSAGE } = require("../lib/errorMessages");
const { recordAudit } = require("../lib/audit");

/** Audit rows for an account change: one for the role, one for the status, whichever changed. */
async function auditAccountChange(client, actor, before, after) {
  const base = { actor, entityType: "User", entityId: before.userid, details: { name: before.name, email: before.email } };
  if (after.role !== before.role) {
    await recordAudit(client, { ...base, action: "user_role_changed", field: "role", oldValue: before.role, newValue: after.role });
  }
  if (after.status !== before.status) {
    await recordAudit(client, { ...base, action: "user_status_changed", field: "status", oldValue: before.status, newValue: after.status });
  }
}
// Only Gmail addresses are accepted here: 6 to 30 letters, digits or dots before @gmail.com.
const GMAIL_RE = /^[a-z0-9.]{6,30}@gmail\.com$/;
const EMAIL_TAKEN_MESSAGE = "An account with this email already exists.";

const router = express.Router();
router.use(requireAuth, requireRole("System Administrator"));

const VALID_ROLES = [
  "General Manager", "Project Manager", "Site Manager",
  "Purchaser", "System Administrator", "HR & Payroll Officer"
];
const VALID_STATUSES = ["Active", "Inactive"];

// Refuse a role change or deactivation that would leave work stuck: a person
// who still manages an open project, has unfinished tasks or has material
// requests waiting on them must hand that work over first (lib/userOpenWork.js).
// Returns the 409 body, or null when the change is safe.
async function openWorkConflict(user) {
  const work = await findOpenWork(query, user.userid);
  if (!hasOpenWork(work)) return null;
  return { error: describeOpenWork(user.name, work), code: "user_has_open_work", openWork: work };
}

async function loadUser(id) {
  const r = await query(
    "SELECT userID, name, email, role, status, supabaseUserId FROM Users WHERE userID = $1",
    [id]
  );
  return r.rows[0] || null;
}

/** Create an active account and email an invite linking to the password setup page. */
router.post("/", async (req, res) => {
  const { role } = req.body || {};
  let name;
  let email;
  try {
    name = text(req.body?.name, { field: "name", label: "Name", max: LIMITS.userName, required: true });
    email = text(req.body?.email, { field: "email", label: "Email", max: LIMITS.email, required: true }).toLowerCase();
  } catch (err) {
    if (err instanceof InputError) return res.status(400).json({ error: err.message, fieldErrors: err.fieldErrors });
    throw err;
  }
  if (!role) return res.status(400).json({ error: "name, email, role are required" });
  if (!VALID_ROLES.includes(role)) {
    return res.status(400).json({ error: "Invalid role" });
  }
  if (!GMAIL_RE.test(email)) {
    return res.status(400).json({ error: "A valid Gmail address (@gmail.com) is required" });
  }

  let authUserId;
  try {
    const dup = await query("SELECT 1 FROM Users WHERE LOWER(email) = $1", [email]);
    if (dup.rowCount > 0) {
      return res.status(409).json({ error: EMAIL_TAKEN_MESSAGE, field: "email" });
    }

    // Refuse before sending an invitation when the role is already full.
    const full = await roleFull(query, role);
    if (full) return res.status(409).json(full);

    const { data, error } = await supabaseAdmin.auth.admin.inviteUserByEmail(email, {
      data: { role },
      redirectTo: setPasswordUrl(req),
    });
    if (error) {
      console.error("Invite failed:", error.status, error.message);
      return res.status(400).json({ error: error.message });
    }
    authUserId = data.user.id;

    // Check again under a lock: two admins creating the same role at the same moment
    // must not both find room.
    const created = await withTransaction(async (client) => {
      const run = (sql, params) => client.query(sql, params);
      await lockRole(client, role);
      const stillFull = await roleFull(run, role);
      if (stillFull) {
        const err = new Error(stillFull.error);
        err.roleFull = stillFull;
        throw err;
      }
      const result = await run(
        `INSERT INTO Users (name, fullname, email, supabaseUserId, role, status)
         VALUES ($1::text, $1::text, $2, $3, $4, 'Active')
         RETURNING userID, name, email, role, status`,
        [name, email, authUserId, role]
      );
      const account = result.rows[0];
      await recordAudit(client, {
        actor: req.user, action: "user_created", entityType: "User", entityId: account.userid,
        field: "role", newValue: role, details: { name, email },
      });
      return account;
    });
    res.status(201).json(created);
  } catch (err) {
    if (authUserId) await supabaseAdmin.auth.admin.deleteUser(authUserId);
    if (err.roleFull) return res.status(409).json(err.roleFull);
    // Two admins adding the same email at the same moment: the unique index decides (users_email_lower_uq).
    if (err.code === "23505" && /email/i.test(err.constraint || "")) {
      return res.status(409).json({ error: EMAIL_TAKEN_MESSAGE, field: "email" });
    }
    console.error("Request failed:", err);
    res.status(500).json({ error: GENERIC_ERROR_MESSAGE });
  }
});

// OVERVIEW: counts for the top of the admin page (read-only).
router.get("/overview", async (req, res) => {
  try {
    res.json(await loadAdminOverview());
  } catch (err) {
    console.error("Admin overview failed:", err.message);
    res.status(500).json({ error: "Could not load the overview" });
  }
});

// ACCOUNT LIMITS: how many active accounts each role may have (lib/roleLimits.js).
router.get("/limits", async (req, res) => {
  try {
    res.json(await loadRoleUsage(query));
  } catch (err) {
    console.error("Account limits failed:", err.message);
    res.status(500).json({ error: "Could not load the account limits" });
  }
});

// Body { limits: { "Project Manager": 3 } }. Lowering a limit never removes anyone.
router.patch("/limits", async (req, res) => {
  try {
    const limits = validateRoleLimits(req.body);
    await withTransaction((client) =>
      saveSettingsWithAudit(client, req.user, Object.keys(limits).map(settingKey), (c) => saveRoleLimits((sql, params) => c.query(sql, params), limits))
    );
    res.json(await loadRoleUsage(query));
  } catch (err) {
    if (err instanceof LimitInputError) return res.status(400).json({ error: err.message, fieldErrors: err.fieldErrors });
    console.error("Account limits failed:", err.message);
    res.status(500).json({ error: "Could not save the account limits" });
  }
});

// LIST
router.get("/", async (req, res) => {
  const result = await query(
    `SELECT userID, name, email, role, status, lockoutUntil, createdAt, lastSeenAt, archivedAt, archiveReason
     FROM Users ORDER BY createdAt DESC`
  );
  res.json(result.rows);
});

// MODIFY
router.patch("/:id", async (req, res) => {
  const { role, status } = req.body;
  if (role && !VALID_ROLES.includes(role)) {
    return res.status(400).json({ error: "Invalid role" });
  }
  if (status !== undefined && !VALID_STATUSES.includes(status)) {
    return res.status(400).json({ error: "Status must be Active or Inactive" });
  }
  // An administrator must not be able to lock themselves out of the system.
  if (req.params.id === req.user.id && (role || status === "Inactive")) {
    return res.status(400).json({ error: "You can't change your own role or deactivate your own account" });
  }
  try {
    const user = await loadUser(req.params.id);
    if (!user) return res.status(404).json({ error: "Not found" });

    const roleChanges = role && role !== user.role;
    const deactivating = status === "Inactive" && user.status !== "Inactive";
    if (roleChanges || deactivating) {
      const conflict = await openWorkConflict(user);
      if (conflict) return res.status(409).json(conflict);
    }

    // Someone with a username shows as "username.role", so a new role renames them.
    const save = (run) => run(
      `UPDATE Users
          SET role = COALESCE($1, role), status = COALESCE($2, status),
              -- coming back from an archive restarts the inactivity clock and clears the archive stamp
              lastSeenAt = CASE WHEN $2::text = 'Active' AND status <> 'Active' THEN NOW() ELSE lastSeenAt END,
              archivedAt = CASE WHEN $2::text = 'Active' THEN NULL ELSE archivedAt END,
              archiveReason = CASE WHEN $2::text = 'Active' THEN NULL ELSE archiveReason END,
              name = CASE WHEN username IS NULL THEN name ELSE username || '.' || $4 END
        WHERE userID = $3
       RETURNING userID, name, email, role, status`,
      [role || null, status || null, req.params.id, roleSlug(role || user.role)]
    );

    // An active account takes a place in its role when it moves into a new role, or an
    // inactive account comes back. Nothing here ever removes an existing account.
    const reactivating = status === "Active" && user.status !== "Active";
    const takesAPlace = (user.status === "Active" && roleChanges) || reactivating;
    // The change and its audit row are saved in one transaction.
    const result = await withTransaction(async (client) => {
      const run = (sql, params) => client.query(sql, params);
      if (takesAPlace) {
        const targetRole = role || user.role;
        await lockRole(client, targetRole);
        const full = await roleFull(run, targetRole, user.userid);
        if (full) {
          const err = new Error(full.error);
          err.roleFull = full;
          throw err;
        }
      }
      const saved = await save(run);
      await auditAccountChange(client, req.user, user, saved.rows[0]);
      return saved;
    });
    res.json(result.rows[0]);
  } catch (err) {
    if (err.roleFull) return res.status(409).json(err.roleFull);
    console.error("Request failed:", err);
    res.status(500).json({ error: GENERIC_ERROR_MESSAGE });
  }
});

// DEACTIVATE
router.post("/:id/deactivate", async (req, res) => {
  if (req.params.id === req.user.id) {
    return res.status(400).json({ error: "You can't deactivate your own account" });
  }
  try {
    const user = await loadUser(req.params.id);
    if (!user) return res.status(404).json({ error: "Not found" });
    if (user.status !== "Inactive") {
      const conflict = await openWorkConflict(user);
      if (conflict) return res.status(409).json(conflict);
    }
    const result = await withTransaction(async (client) => {
      const saved = await client.query(
        `UPDATE Users SET status = 'Inactive' WHERE userID = $1
         RETURNING userID, status`,
        [req.params.id]
      );
      await auditAccountChange(client, req.user, user, { role: user.role, status: saved.rows[0].status });
      return saved;
    });
    res.json(result.rows[0]);
  } catch (err) {
    console.error("Request failed:", err);
    res.status(500).json({ error: GENERIC_ERROR_MESSAGE });
  }
});

// UNLOCK (admin early-unlock)
router.post("/:id/unlock", async (req, res) => {
  const result = await query(
    `UPDATE Users SET lockoutUntil = NULL, failedloginattempts = 0 WHERE userID = $1
     RETURNING userID, lockoutUntil, failedloginattempts`,
    [req.params.id]
  );
  if (result.rowCount === 0) return res.status(404).json({ error: "Not found" });
  res.json(result.rows[0]);
});

// SEND PASSWORD EMAIL: "Enforce change password upon login" (adviser, F1).
// The System Administrator never types or sees a password. This sends the
// user an email link to set their own password at /set-password:
//   - account never confirmed (invite not used yet) -> the invite is sent again
//   - active account                                  -> a password-recovery email
// The user's current password is NOT touched here. It keeps working until they
// open the link and save a new one, so pressing the button by mistake, or an
// email that never arrives, does not lock anyone out. Any login lockout is
// cleared. A hacked admin account can't take over other accounts: the new
// password is chosen from the user's own Gmail, and admins can't change a
// user's email.
/** Resend an invite or send recovery mail, and clear any login lockout. The current password stays valid. */
router.post("/:id/send-password-email", async (req, res) => {
  try {
    const user = await loadUser(req.params.id);
    if (!user) return res.status(404).json({ error: "Not found" });
    if (user.status === "Inactive") {
      return res.status(409).json({ error: "This account is deactivated. Reactivate it before sending a password email." });
    }
    const redirectTo = setPasswordUrl(req);

    const { data: authData, error: lookupError } = await supabaseAdmin.auth.admin.getUserById(user.supabaseuserid);
    if (lookupError || !authData?.user) {
      return res.status(400).json({ error: lookupError?.message || "This account has no sign-in record" });
    }
    const confirmed = Boolean(authData.user.email_confirmed_at || authData.user.confirmed_at);

    let channel;
    if (confirmed) {
      const { error } = await supabaseAnon.auth.resetPasswordForEmail(user.email, { redirectTo });
      if (error) return res.status(400).json({ error: error.message });
      channel = "recovery";
    } else {
      const { error } = await supabaseAdmin.auth.admin.inviteUserByEmail(user.email, {
        data: { role: user.role },
        redirectTo,
      });
      if (error) return res.status(400).json({ error: error.message });
      channel = "invite";
    }

    await query(
      "UPDATE Users SET lockoutUntil = NULL, failedloginattempts = 0 WHERE userID = $1",
      [req.params.id]
    );
    res.json({ userID: user.userid, status: "password_email_sent", channel });
  } catch (err) {
    console.error("Request failed:", err);
    res.status(500).json({ error: GENERIC_ERROR_MESSAGE });
  }
});

module.exports = router;
