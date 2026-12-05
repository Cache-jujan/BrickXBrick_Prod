require("dotenv").config();
const express = require("express");
const cors = require("cors");
const { corsOptions } = require("./lib/corsOptions");
const { makeRateLimiters } = require("./lib/rateLimits");
const { createGracefulShutdown } = require("./lib/gracefulShutdown");
const helmet = require("helmet");

const { requireAuth } = require("./middleware/auth");
const { signResponseUrls, storedUrlsFromRequest } = require("./middleware/r2Urls");
const { query, withTransaction, pool } = require("./lib/db");
const { sweepScheduleVariance } = require("./lib/milestoneProgress");
const { runAccountArchive } = require("./lib/accountArchive");
const { sweepOverdueDisputes } = require("./lib/disputeSweep");
const { sendPendingPushes } = require("./lib/pushSender");

const adminUsers = require("./routes/adminUsers");
const adminVendors = require("./routes/adminVendors");
const authRoutes = require("./routes/auth");
const meRoutes = require("./routes/me");
const legalRoutes = require("./routes/legal");
const { termsFields } = legalRoutes;
const expenseRoutes = require("./routes/expenses");
const milestoneRoutes = require("./routes/milestones");
const projectRoutes = require("./routes/projects");
const projectTemplateRoutes = require("./routes/projectTemplates");
const checkinRoutes = require("./routes/checkins");
const visitRoutes = require("./routes/visits");
const bomRoutes = require("./routes/bom");
const auditRoutes = require("./routes/audit");
const contractRoutes = require("./routes/contract");
const contractIntakeRoutes = require("./routes/contractIntake");
const receiptRoutes = require("./routes/receipts");
const syncRoutes = require("./routes/sync");
const taskRoutes = require("./routes/tasks");
const ticketRoutes = require("./routes/tickets");
const reportRoutes = require("./routes/reports");
const workforceRoutes = require("./routes/workforce");
const workforceImportRoutes = require("./routes/workforceImport");
const payrollSettingsRoutes = require("./routes/payrollSettings");
const payRunsRoutes = require("./routes/payRuns");
const notificationRoutes = require("./routes/notifications");
const allocationRoutes = require("./routes/allocations");
const purchaseOrderRoutes = require("./routes/purchaseOrders");
const budgetAdjustmentRoutes = require("./routes/budgetAdjustments");
const { GENERIC_ERROR_MESSAGE } = require("./lib/errorMessages");

const app = express();
// Security headers (nosniff, frame denial, HSTS, no X-Powered-By, ...). The CSP
// is off on purpose: this API only returns JSON and PDF bytes, never a page,
// and the web app is served by Vercel, so a CSP here would protect nothing.
app.use(helmet({ contentSecurityPolicy: false }));
// Cloud Run puts exactly one proxy (Google's front end) between the client and
// this app. Trusting one hop makes req.ip the real client address, which the
// rate limiters below key on. Do not set this to `true`: any client could then
// pick its own IP with an X-Forwarded-For header.
app.set("trust proxy", 1);
app.use(cors(corsOptions()));
// Rate limits sit after cors, so a 429 still carries the CORS headers and the
// browser shows the message, and before the body parsers, so a flood is turned
// away without parsing its body. /health is outside /api and never limited.
const rateLimits = makeRateLimiters();
app.use("/api", rateLimits.general);
app.use("/api/auth/login", rateLimits.login);
app.use("/api/me/change-password", rateLimits.changePassword);
// The report PDF route draws its own charts now, but a Reports page opened
// before an update still sends its chart as a base64 PNG (up to ~1.5 MB), far
// above the 100 kb default. The route ignores it; the higher limit for that one
// path only keeps such a page from failing. body-parser skips a body it has
// already read, so the global parser below leaves it alone.
app.use("/api/reports/pdf", express.json({ limit: "2mb" }));
// A full offline batch (many expenses with line items and notes) can pass the
// 100 kb default; the phone would then resend the same oversized batch every 15 s.
app.use("/api/sync", express.json({ limit: "2mb" }));
app.use(express.json());
// The R2 bucket is private: stored photo / receipt / avatar URLs go out as signed 1-hour links
// and a signed link sent back is read as the stored URL (middleware/r2Urls.js).
app.use("/api", storedUrlsFromRequest, signResponseUrls);

// Health / session
app.get("/health", (req, res) => res.json({ ok: true }));
// GET /api/me: the signed-in user, plus whether they have accepted the
// current Terms of Use / Privacy Notice (routes/legal.js).
app.get("/api/me", requireAuth, async (req, res, next) => {
  try {
    res.json({ user: { ...req.user, ...(await termsFields(req.user.id)) } });
  } catch (err) {
    next(err);
  }
});

// Routes
app.use("/api/me", meRoutes);                     // your own username / password
app.use("/api/auth", authRoutes);               // login / session
app.use("/api/legal", legalRoutes);               // Terms of Use + Privacy Notice
app.use("/api/admin/users", adminUsers);          // F1 account management
app.use("/api/admin/vendors", adminVendors);      // Vendor Master List CRUD
app.use("/api/projects/:projectId/bom", bomRoutes); // F2 bill of materials
app.use("/api/projects/:projectId/audit", auditRoutes.projectRouter); // C6 history of one project
app.use("/api/contract-intake", contractIntakeRoutes); // F2 start a new project from a signed contract
app.use("/api/projects/:projectId/contract", contractRoutes); // F2 contract + client payments
app.use("/api/projects", projectRoutes);          // F2 projects
app.use("/api/project-templates", projectTemplateRoutes); // F2 start screen: templates / copy a past project
app.use("/api/checkins", checkinRoutes);          // daily progress check-ins
app.use("/api/visits", visitRoutes);              // A2 site visits: check-in + crew sheet
app.use("/api/milestones", milestoneRoutes);      // F3 milestones
app.use("/api/tasks", taskRoutes);                // F3 tasks
app.use("/api/tickets", ticketRoutes);            // F4 tickets
app.use("/api/expenses", expenseRoutes);          // F6 expenses
app.use("/api/allocations", allocationRoutes);     // F8 split receipt allocation
app.use("/api/budget-adjustments", budgetAdjustmentRoutes); // Purchaser asks the PM to adjust a request's budget
app.use("/api/purchase-orders", purchaseOrderRoutes); // Purchaser PO number (the PDF is built on the phone)
app.use("/api/receipts", receiptRoutes);          // F6 OCR receipt scanning
app.use("/api/sync", syncRoutes);                 // F10 offline sync
app.use("/api/reports", reportRoutes);            // F11 financial analytics
app.use("/api/labor-cost", require("./routes/laborCost")); // X1 labor cost from released payroll (GM, PM own projects)
app.use("/api/payroll-settings", payrollSettingsRoutes); // W4 payroll limits, editable
app.use("/api/hr", require("./routes/hrOverview")); // HR home: counts only
app.use("/api/pay-runs", payRunsRoutes);
app.use("/api/disputes", require("./routes/disputes")); // D1 disputes: file, verify, decide, escalate
app.use("/api/office-attendance", require("./routes/officeAttendance")); // O1 office and OJT attendance: standard CSV, manual punches
app.use("/api/cash-advances", require("./routes/cashAdvances")); // CA2 requests, approval, release, balances          // R2 pay runs: build, approve, release, lock
app.use("/api/workforce/import", workforceImportRoutes); // W5 one-time masterfile import (before the general workforce router)
app.use("/api/workforce", workforceRoutes);      // W2 workers: hire, transfer, separate, rates

app.use("/api/notifications", notificationRoutes); // notifications
app.use("/api/audit", auditRoutes.allRouter);   // C6 Activity Log (General Manager)

// D-09: malformed input (bad UUID, bad date) was never validated before
// hitting Postgres, so it bubbled up here as a raw driver error, 500s with
// text like `invalid input syntax for type uuid: "abc"`, leaking schema
// details and failing checks that expected a clean 400. Map the common
// input-shaped SQLSTATE codes to 400 and stop echoing unmapped DB errors.
const PG_INPUT_ERROR_CODES = new Set([
  "22P02", // invalid_text_representation (bad UUID, bad int, ...)
  "22007", // invalid_datetime_format
  "22008", // datetime_field_overflow
  "22001", // string_data_right_truncation
]);

// Error handler (must stay last, after all routes)
app.use((err, req, res, next) => {
  if (!err.status && err.code) {
    if (PG_INPUT_ERROR_CODES.has(err.code)) {
      // The client only gets a plain message. The real cause (which value, which query) stays in the server log.
      console.warn(`Rejected input on ${req.method} ${req.originalUrl}: [${err.code}] ${err.message}${err.where ? ` | ${err.where}` : ""}`);
      return res.status(400).json({
        error: "One of the values sent was not in the expected format (for example a quantity, amount, date or ID). Check them and try again.",
      });
    }
    // Any other raw Postgres error reaching here is a bug, not a bad
    // request: don't leak schema/column details in the response body.
    console.error("Unhandled DB error:", err);
    return res.status(500).json({ error: GENERIC_ERROR_MESSAGE });
  }
  if (!err.status) {
    // An error with no status is a bug on our side: log it, don't echo it.
    console.error("Unhandled error:", err);
    return res.status(500).json({ error: GENERIC_ERROR_MESSAGE });
  }
  res.status(err.status).json({ error: err.message, details: err.details });
});

const PORT = process.env.PORT || 3000;

// The background timers below are kept here so a SIGTERM can stop them (see the end of this file).
const timers = [];

// F3/F5: schedule variance is otherwise only recomputed on task-create or
// PM Acknowledge, so a milestone/task that goes stale with no activity
// never flips to At Risk/Overdue (D-01) and an overdue task under an
// on-track milestone never alerts (D-08). Sweep on a timer, same pattern
// as the other background sweeps.
let varianceSweepRunning = false;
async function runScheduleVarianceSweep() {
    if (varianceSweepRunning) return;
    varianceSweepRunning = true;
    try {
        await withTransaction((client) => sweepScheduleVariance(client));
    } catch (e) {
        console.error("Schedule variance sweep failed:", e.message);
    } finally {
        varianceSweepRunning = false;
    }
}
timers.push(setInterval(runScheduleVarianceSweep, 120_000)); // every 2 minutes

// D3: a dispute that waits too long in one state (setting dispute_age_days) gets one overdue event and one alert.
// Every 15 minutes; the pass takes a database lock, so two servers never alert twice (lib/disputeSweep.js).
let disputeSweepRunning = false;
async function runDisputeSweep() {
    if (disputeSweepRunning) return;
    disputeSweepRunning = true;
    try {
        const out = await withTransaction((client) => sweepOverdueDisputes(client));
        if (out.alerted.length) console.log(`Dispute sweep: ${out.alerted.length} overdue`);
    } catch (e) {
        console.error("Dispute sweep failed:", e.message);
    } finally {
        disputeSweepRunning = false;
    }
}
timers.push(setInterval(runDisputeSweep, 15 * 60 * 1000));

// C7: archive accounts nobody has used for a long time (lib/accountArchive.js). Every 6 hours, plus
// once shortly after start-up because a server that is stopped overnight may never reach a 6-hour tick.
// The pass takes a database lock, so two servers never archive the same person twice.
let archiveRunning = false;
async function runInactiveArchive() {
    if (archiveRunning) return;
    archiveRunning = true;
    try {
        const out = await runAccountArchive();
        if (out.archived.length || out.skippedOpenWork) {
            console.log(`Account archive: ${out.archived.length} archived, ${out.skippedOpenWork} kept (open work)`);
        }
    } catch (e) {
        console.error("Account archive pass failed:", e.message);
    } finally {
        archiveRunning = false;
    }
}
timers.push(setInterval(runInactiveArchive, 6 * 60 * 60 * 1000));
timers.push(setTimeout(runInactiveArchive, 2 * 60 * 1000));

// P1: push the notifications that notify() wrote, every 5 seconds, only when PUSH_ENABLED=true (lib/pushSender.js).
let pushRunning = false;
async function runPushSender() {
    if (pushRunning) return;
    pushRunning = true;
    try {
        const out = await sendPendingPushes();
        if (out.sent || out.failed || out.removedTokens) console.log(`Push: ${out.sent} sent, ${out.failed} gave up, ${out.removedTokens} dead phones removed`);
    } catch (e) {
        console.error("Push sender failed:", e.message);
    } finally {
        pushRunning = false;
    }
}
if (process.env.PUSH_ENABLED === "true") timers.push(setInterval(runPushSender, 5_000));

const server = app.listen(PORT, "0.0.0.0", () => {
  console.log(`Backend listening on port ${PORT}`);
});

// Cloud Run sends SIGTERM on every redeploy and scale-down and kills the
// container about 10 seconds later. Stop the timers, finish the requests and
// the background pass in progress, close the DB pool, then exit
// (lib/gracefulShutdown.js). Ctrl+C locally takes the same path.
const shutdown = createGracefulShutdown({
  server,
  stopTimers: () => timers.forEach(clearInterval),
  isBusy: () => retryRunning || scanRunning || varianceSweepRunning || pushRunning,
  closeDb: () => pool.end(),
});
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));