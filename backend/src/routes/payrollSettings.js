// payrollSettings.js (routes): /api/payroll-settings. GM, HR and PM read; GM and HR change.
// Every changed value leaves an audit row (setting_changed, with before and after).
const express = require("express");
const { query, withTransaction } = require("../lib/db");
const { requireAuth } = require("../middleware/auth");
const { requireRole } = require("../middleware/requireRole");
const { saveSettingsWithAudit } = require("../lib/settingsAudit");
const { getPayrollSettings, validatePayrollChanges, savePayrollSettings, describe, GROUPS } = require("../lib/payrollSettings");

const router = express.Router();
router.use(requireAuth);

const view = async (client) => ({ groups: GROUPS, settings: describe(await getPayrollSettings(client)) });
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

router.get("/", requireRole("General Manager", "HR & Payroll Officer", "Project Manager"), wrap(async (_req, res) => {
  res.json(await view({ query }));
}));

router.patch("/", requireRole("General Manager", "HR & Payroll Officer"), wrap(async (req, res) => {
  let values;
  try {
    values = validatePayrollChanges(req.body);
  } catch (err) {
    if (err.fieldErrors) return res.status(400).json({ error: err.message, fieldErrors: err.fieldErrors });
    throw err;
  }
  await withTransaction((client) =>
    saveSettingsWithAudit(client, req.user, Object.keys(values), (c) => savePayrollSettings(c, values))
  );
  res.json(await view({ query }));
}));

module.exports = router;
