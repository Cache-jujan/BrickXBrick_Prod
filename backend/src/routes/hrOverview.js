// hrOverview.js (routes): GET /api/hr/overview. HR and the General Manager (read only). Counts only: no names, no money.
const express = require("express");
const { query } = require("../lib/db");
const { requireAuth } = require("../middleware/auth");
const { requireRole } = require("../middleware/requireRole");
const { hrOverview } = require("../lib/hrOverview");

const router = express.Router();
router.use(requireAuth);

router.get("/overview", requireRole("HR & Payroll Officer", "General Manager"), async (_req, res, next) => {
  try {
    const today = (await query("SELECT (NOW() AT TIME ZONE 'Asia/Manila')::date::text AS d")).rows[0].d;
    res.json(await hrOverview({ query }, today));
  } catch (err) {
    next(err);
  }
});

module.exports = router;
