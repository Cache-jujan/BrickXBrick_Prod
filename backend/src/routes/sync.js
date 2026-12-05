// sync.js: F10 Offline Operation & Data Synchronization.
//
// The mobile app queues actions taken while offline (in local SQLite) and,
// on reconnect, POSTs them here as a batch. This endpoint replays each queued
// action against the real server logic, so an offline submission is treated
// exactly like an online one: it is just a delivery delay, never a way to
// bypass F9 fraud screening.
//
// Idempotency: every queued item carries a client-generated `uuid`. An expense
// is recorded in synced_actions; a task update uses task_progress_log's own
// UNIQUE clientSubmissionId (the uuid). A batch re-sent after a flaky reconnect
// therefore cannot create the same record twice.
//
// Per-item isolation: one bad item never blocks the good ones. The response is
//   { syncedIds: [...], rejected: [ { id, code, message } ] }
// matching the shape the mobile client expects.

const express = require("express");
const { query, withTransaction } = require("../lib/db");
const { requireAuth } = require("../middleware/auth");
const { receiptImageExists } = require("../lib/receiptStorage");
const {
  classifyBir,
  normalizeBirFields,
  normalizeLineItems,
  computeQuantityFromLineItems,
} = require("../lib/receiptFields");
const { isTicketFulfilled, expenseCompletesRequest, FULFILLED_MESSAGE } = require("../lib/ticketAvailability");
const { quantityOfMatchedLines } = require("../lib/ticketQuantity");
const { logTransition } = require("../lib/ticketTransitions");
const { checkBudget, loadRemainingBudgetCents, SUBMIT_NOTE_MAX } = require("../lib/ticketBudget");
const { screenOrFlag } = require("../lib/screenExpense");
const { submitTaskProgress, taskPhotoExists, TaskProgressError } = require("../lib/taskProgress");
const { submitCheckin, checkinPhotoExists, CheckinError } = require("../lib/dailyCheckin");
const { flagSuspectExpense } = require("../lib/clockCheck");
const { submitVisit } = require("../lib/siteVisit");
const r2 = require("../lib/r2");
const { text, InputError } = require("../lib/inputRules");

const router = express.Router();
router.use(requireAuth);

const VALID_CATEGORIES = ["Materials", "Equipment", "Other"];

// A rejection the client should NOT retry (business/validation failure).
// Network errors never reach here: those fail the whole HTTP call and the
// client keeps the items PENDING_SYNC for automatic retry.
class SyncReject extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// The storage check (is the photo really there?) could not run: a timeout or a
// network problem, NOT a missing file. The item is left out of the response, so
// the phone keeps it pending and retries on the next sync.
class SyncRetry extends Error {}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// N1: the phone's two clock stamps for one item, as text. A value that is not
// text (or absurdly long) is dropped, never rejected: an old or odd app version
// is simply not clock-checked. lib/clockCheck.js decides what the text means.
function stampText(value) {
  try {
    return text(value, { field: "timestamp", max: 40 });
  } catch (error) {
    if (error instanceof InputError) return null;
    throw error;
  }
}

// One queue, three kinds of items, each owned by one role.
const ROLE_FOR_TYPE = { expense: "Purchaser", task_update: "Site Manager", daily_checkin: "Site Manager", site_visit: "Site Manager", dispute: "Site Manager" };

// A queued dispute (D2): the same rules as POST /api/disputes. `uuid` is the clientSubmissionId, so a replay returns the
// dispute already filed and reports synced. A refusal (wrong crew, bad hours, a duplicate) is final: the phone shows why.
async function syncDispute(user, uuid, data) {
  const disputes = require("../lib/disputes");
  try {
    await withTransaction((client) => disputes.fileDispute(client, user, { ...(data || {}), clientSubmissionId: uuid }));
  } catch (error) {
    if (error instanceof InputError) throw new SyncReject("INVALID_FIELDS", error.message);
    if (error && error.status >= 400 && error.status < 500) throw new SyncReject(error.status === 403 ? "NOT_YOUR_CREW" : error.status === 409 ? "DUPLICATE_DISPUTE" : "INVALID_FIELDS", error.message);
    throw error;
  }
}

async function alreadySynced(uuid) {
  const seen = await query("SELECT action_uuid FROM synced_actions WHERE action_uuid = $1", [uuid]);
  return seen.rowCount > 0;
}

// Process ONE queued expense. Returns the new expenseID (null if a concurrent
// request had already saved this uuid), or throws SyncReject.
// Mirrors POST /api/expenses: validate -> normalize -> insert -> screen.
async function syncExpense(user, uuid, data, stamps = {}) {
  const {
    ticketID,
    projectID: bodyProjectID,
    vendorName,
    amount,
    receiptDate,
    category,
    receiptImageURL,
    birNumber,
    tin,
    birPermitNumber,
    lineItems,
    submitNote: bodySubmitNote,
  } = data || {};

  if (!vendorName || amount === undefined || amount === null || !receiptDate) {
    throw new SyncReject("INVALID_FIELDS", "vendorName, amount, and receiptDate are required");
  }
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) {
    throw new SyncReject("INVALID_AMOUNT", "amount must be a non-negative number");
  }
  if (!category || !VALID_CATEGORIES.includes(category)) {
    throw new SyncReject("INVALID_CATEGORY", `category must be one of: ${VALID_CATEGORIES.join(", ")}`);
  }
  if (!receiptImageURL) {
    throw new SyncReject("MISSING_RECEIPT", "receiptImageURL is required");
  }
  // The mobile app must upload the receipt image on reconnect BEFORE syncing,
  // so this URL points at a receipt this server stored.
    let receiptExists;
  try {
    receiptExists = await receiptImageExists(receiptImageURL);
  } catch (error) {
    // R2 could not be reached: not the same as "missing". Keep the item pending.
    throw new SyncRetry(`could not check the receipt: ${error.message}`);
  }
  if (!receiptExists) {
    throw new SyncReject("MISSING_RECEIPT", "receiptImageURL must reference a receipt uploaded via POST /receipts/scan");
  }
  
  if (!Array.isArray(lineItems) || lineItems.length === 0) {
    throw new SyncReject("INVALID_LINE_ITEMS", "lineItems must include at least one item");
  }
  const storedLineItems = normalizeLineItems(lineItems);
  if (storedLineItems.length === 0) {
    throw new SyncReject("INVALID_LINE_ITEMS", "lineItems must be an array of { description, amount }");
  }
  // The receipt total; replaced below by the requested material's lines only once the ticket is known.
  let quantity = computeQuantityFromLineItems(storedLineItems);

  const bir = normalizeBirFields({ tin, birPermitNumber, birNumber });
  const { birValidationStatus } = classifyBir(bir);

  // When a ticket is given, it is the source of truth for the project.
  let projectID = bodyProjectID;
  let ticketForPurchase = null;
  if (ticketID) {
    const ticketResult = await query(
      "SELECT projectid, status, assignedto, quantity, materialtype, bomitemid FROM tickets WHERE ticketid = $1",
      [ticketID]
    );
    if (ticketResult.rowCount === 0) {
      throw new SyncReject("TICKET_NOT_FOUND", `Ticket ${ticketID} not found`);
    }
    const ticket = ticketResult.rows[0];
    if (ticket.assignedto !== user.id) {
      throw new SyncReject("TICKET_NOT_YOURS", "You may only submit an expense against a ticket assigned to you");
    }
    // Only a request that is still being bought can take an expense: not one the
    // Site Manager withdrew or the PM rejected, and not one already filled.
    if (ticket.status !== "Acknowledged" && ticket.status !== "Resolved") {
      throw new SyncReject("TICKET_NOT_OPEN", `Ticket is ${ticket.status}; expenses can only be recorded against an Acknowledged ticket`);
    }
    if (await isTicketFulfilled(query, ticketID, ticket.quantity)) {
      throw new SyncReject("TICKET_FULFILLED", FULFILLED_MESSAGE);
    }
    // The request is Resolved by the purchase that brings what is left to 0, in the same
    // transaction as the expense insert (below): a failed insert must not leave the ticket
    // Resolved with no expense. A part purchase leaves it Acknowledged.
    // Count only the lines for this request; falls back to the receipt total.
    quantity = quantityOfMatchedLines(storedLineItems, { ...ticket, ticketid: ticketID }, ticketID) ?? quantity;
    ticketForPurchase = ticket;
    projectID = ticket.projectid;
  }
  if (!ticketID) {
    // Every expense belongs to a requested material: no request, no purchase.
    throw new SyncReject("MISSING_TICKET", "ticketID is required: an expense must be for a requested material");
  }
  const projectStatus = await query("SELECT status FROM projects WHERE projectid = $1", [projectID]);
  if (projectStatus.rowCount === 0) {
    throw new SyncReject("PROJECT_NOT_FOUND", `Project ${projectID} not found`);
  }
  if (projectStatus.rows[0].status !== "Active") {
    // Server wins: the project closed (or never opened) while this was queued.
    throw new SyncReject("PROJECT_NOT_ACTIVE", `This project is ${projectStatus.rows[0].status}; expenses can only be recorded on an Active project`);
  }

  // Insert the expense and record the idempotency key in ONE transaction, so a
  // crash can't leave an expense without its synced_actions marker (or vice
  // versa). Screening runs AFTER commit (it reads through the pool).
  const submitNote = typeof bodySubmitNote === "string" ? bodySubmitNote.trim().slice(0, SUBMIT_NOTE_MAX) : "";
  let expenseID;
  try {
  expenseID = await withTransaction(async (client) => {
    // Strict budget, the same rule as POST /expenses: lock the request, then check what is left.
    const locked = await client.query("SELECT status FROM tickets WHERE ticketid = $1 FOR UPDATE", [ticketID]);
    const lockedStatus = locked.rows?.[0]?.status;
    if (lockedStatus !== "Acknowledged" && lockedStatus !== "Resolved") {
        throw new SyncReject("TICKET_NOT_OPEN", `Ticket is ${lockedStatus}; expenses can only be recorded against an Acknowledged or Resolved ticket`);
    }
    const run = (sql, params) => client.query(sql, params);
    const remainingBudgetCents = await loadRemainingBudgetCents(run, ticketID);
    // Does this purchase bring what is left of the request to 0? Only then does it need the
    // under-budget note, and only then is the request Resolved.
    const completes = await expenseCompletesRequest(run, ticketID, ticketForPurchase.quantity, quantity);
    const issue = checkBudget({
      amountCents: Math.round(amount * 100),
      remainingBudgetCents,
      completesRequest: completes,
      note: submitNote,
    });
    if (issue) throw new SyncReject(issue.code, issue.message);

    if (completes && locked.rows?.[0]?.status === "Acknowledged") {
      await client.query(
        "UPDATE tickets SET status = 'Resolved', resolvedBy = $2, resolvedAt = NOW(), updatedAt = NOW() WHERE ticketid = $1 AND status = 'Acknowledged'",
        [ticketID, user.id]
      );
      await logTransition(client, { ticketId: ticketID, fromStatus: "Acknowledged", toStatus: "Resolved", changedBy: user.id });
    }
    const result = await client.query(
      `INSERT INTO expenses
         (projectid, submittedby, ticketid, vendorname, amount, receiptdate,
          category, birvalidationstatus, receiptimageurl, birnumber, tin,
          birpermitnumber, lineitems, quantity, submitnote)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       RETURNING expenseid`,
      [
        projectID, user.id, ticketID || null, vendorName, amount, receiptDate,
        category, birValidationStatus, receiptImageURL, bir.birNumber, bir.tin,
        bir.birPermitNumber, JSON.stringify(storedLineItems), quantity, submitNote || null,
      ]
    );
    const newId = result.rows[0].expenseid;
    await client.query(
      `INSERT INTO synced_actions (action_uuid, user_id, action_type, expense_id)
       VALUES ($1, $2, 'expense', $3)`,
      [uuid, user.id, newId]
    );
    return newId;
  });
  } catch (error) {
    // Idempotency race: another request saved this uuid between our check and our
    // insert. The transaction rolled back, so nothing is half-written. Only a unique
    // violation on synced_actions counts; any other 23505 is an unexpected error and
    // the item stays pending.
    if (error && error.code === "23505" && (await alreadySynced(uuid))) {
      return null;
    }
    throw error;
  }

  // The expense is committed; a screening failure must not undo it or make the
  // phone think it was rejected. It records a Screening_Failed flag instead.
  await screenOrFlag(expenseID);
  // N1: a turned-back phone clock puts the (already saved) expense in the PM's
  // flagged queue. Never throws: a failed flag write is logged, the expense stays.
  await flagSuspectExpense({ expenseId: expenseID, capturedAt: stamps.capturedAt, lastServerSeenAt: stamps.lastServerSeenAt });
  return expenseID;
}

// Why a shared-function failure is rejected, in the sync vocabulary.
const TASK_REJECT_CODE = {
  TASK_NOT_FOUND: "TASK_NOT_FOUND",
  TASK_NOT_YOURS: "TASK_NOT_YOURS",
  TASK_CLOSED: "TASK_CLOSED",
  SUPERSEDED: "SUPERSEDED",
  AWAITING_REVIEW: "SUPERSEDED", // a submission is already waiting for review
  PRECONSTRUCTION_OPEN: "PRECONSTRUCTION_OPEN", // Pre-construction is not finished yet
  CLIENT_ID_IN_USE: "DUPLICATE_UUID",
};

// Process ONE queued task submission (F10 item 10.4). `uuid` is the
// clientSubmissionId, so replaying the same item is the existing idempotency
// of task_progress_log: the second call finds the first row and reports synced.
// data = { taskId, photoUrl, note? }; the photo was uploaded first through
// POST /api/tasks/:id/photo.
// Returns nothing; throws SyncReject (never retried) or SyncRetry (retried).
async function syncTaskUpdate(user, uuid, data, stamps = {}) {
  const { taskId, photoUrl, note } = data || {};

  if (!UUID_RE.test(String(uuid))) {
    throw new SyncReject("INVALID_FIELDS", "uuid must be a UUID");
  }
  if (typeof taskId !== "string" || !UUID_RE.test(taskId)) {
    throw new SyncReject("TASK_NOT_FOUND", "taskId must be the id of a task");
  }
  if (typeof photoUrl !== "string" || photoUrl.trim() === "") {
    throw new SyncReject("MISSING_PHOTO", "photoUrl is required to submit task completion");
  }
  if (note !== undefined && note !== null && typeof note !== "string") {
    throw new SyncReject("INVALID_FIELDS", "note must be text");
  }

  try {
    await submitTaskProgress({
      user,
      taskId,
      clientSubmissionId: uuid,
      note,
      photoUrl,
      capturedAt: stamps.capturedAt,
      lastServerSeenAt: stamps.lastServerSeenAt,
      // Rules the online route does not have: server wins if the project is no
      // longer Active, and the photo must be one this server stored for this task.
      beforeWrite: async (task) => {
        const project = await query(
          `SELECT p.status
             FROM milestones m
             JOIN projects p ON p.projectid = m.projectid
            WHERE m.milestoneid = $1`,
          [task.milestoneid]
        );
        const status = project.rows[0] && project.rows[0].status;
        if (status !== "Active") {
          throw new SyncReject("PROJECT_NOT_ACTIVE", `This project is ${status || "unavailable"}; task updates can only be recorded on an Active project`);
        }

        let exists;
        try {
          exists = await taskPhotoExists(photoUrl, taskId);
        } catch (error) {
          throw new SyncRetry(`could not check the photo: ${error.message}`);
        }
        if (!exists) {
          throw new SyncReject("MISSING_PHOTO", "photoUrl must reference a photo uploaded via POST /api/tasks/:id/photo for this task");
        }
      },
    });
  } catch (error) {
    if (error instanceof TaskProgressError) {
      throw new SyncReject(TASK_REJECT_CODE[error.code] || "SERVER_ERROR", error.message);
    }
    throw error;
  }
}

// Why a check-in failure is rejected, in the sync vocabulary (the phone shows these).
const CHECKIN_REJECT_CODE = {
  CHECKIN_EXISTS: "DUPLICATE_CHECKIN",
  CLIENT_ID_IN_USE: "DUPLICATE_UUID",
  PROJECT_NOT_FOUND: "PROJECT_NOT_FOUND",
  NOT_YOUR_PROJECT: "NOT_YOUR_PROJECT",
  PROJECT_NOT_ACTIVE: "PROJECT_NOT_ACTIVE",
  TASK_NOT_FOUND: "TASK_NOT_FOUND",
  MISSING_PHOTO: "MISSING_PHOTO",
  TOO_OLD: "TOO_OLD",
  INVALID_FIELDS: "INVALID_FIELDS",
};

// Process ONE queued daily check-in. `uuid` is the clientSubmissionId, so a
// replay finds the saved row and reports synced. Photos were uploaded first
// through POST /api/checkins/photo; data carries only their URLs.
// data = { projectId, slot, capturedAt, siteStatus, summary, issues?,
//          needsPmAction?, taskIds?, photoUrls? }
async function syncDailyCheckin(user, uuid, data, stamps = {}) {
  try {
    await submitCheckin({
      user,
      input: { ...(data || {}), clientSubmissionId: uuid, lastServerSeenAt: stamps.lastServerSeenAt },
      // Rule the online route does not have: each photo must really be in storage.
      verifyPhoto: async (url, projectId) => {
        try {
          return await checkinPhotoExists(url, projectId);
        } catch (error) {
          throw new SyncRetry(`could not check the photo: ${error.message}`);
        }
      },
    });
  } catch (error) {
    if (error instanceof CheckinError) {
      throw new SyncReject(CHECKIN_REJECT_CODE[error.code] || "SERVER_ERROR", error.message);
    }
    throw error;
  }
}

// A queued site visit (A3): the check-in and the crew sheet together, by lib/siteVisit.js, the same rules as POST /api/visits.
// `uuid` is the clientSubmissionId, so a replay returns the stored sheet and reports synced. Photos were uploaded first
// through POST /api/visits/photo; data carries their keys. Each photo must really be in storage.
const VISIT_REJECT_CODE = {
  ...CHECKIN_REJECT_CODE,
  VISIT_EXISTS: "DUPLICATE_CHECKIN",
  WORKER_NOT_EMPLOYED: "WORKER_NOT_EMPLOYED",
  WORKER_NOT_IN_PHOTO: "WORKER_NOT_IN_PHOTO",
  TOO_MANY_PHOTOS: "TOO_MANY_PHOTOS",
  HOURS_REQUIRED: "INVALID_FIELDS",
  WORK_DATE_NOT_ALLOWED: "INVALID_FIELDS",
};
async function syncSiteVisit(user, uuid, data, stamps = {}) {
  try {
    await submitVisit({
      user,
      body: { ...(data || {}), clientSubmissionId: uuid, lastServerSeenAt: stamps.lastServerSeenAt },
      verifyPhoto: async (key) => {
        try {
          return await r2.objectExists(key);
        } catch (error) {
          throw new SyncRetry(`could not check the photo: ${error.message}`);
        }
      },
    });
  } catch (error) {
    if (error instanceof CheckinError) {
      throw new SyncReject(VISIT_REJECT_CODE[error.code] || "SERVER_ERROR", error.message);
    }
    throw error;
  }
}

// POST /api/sync: batch of queued offline actions.
// Body: { items: [ { uuid, type: "expense" | "task_update" | "daily_checkin" | "site_visit", data: {...},
//                    capturedAt?, lastServerSeenAt? }, ... ] }
// capturedAt / lastServerSeenAt (N1): the phone clock and the newest server time it had
// heard; see lib/clockCheck.js. A daily check-in keeps its own capturedAt inside data.
// Any signed-in user may call it; each item is checked against ITS OWN role
// (expense: Purchaser, task_update and daily_checkin: Site Manager), so one wrong item never
// blocks the good ones.
router.post("/", async (req, res, next) => {
  try {
    const { items } = req.body;
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: "items must be a non-empty array" });
    }

    const syncedIds = [];
    const rejected = [];

    for (const item of items) {
      const uuid = item && item.uuid;
      if (!uuid) {
        rejected.push({ id: null, code: "MISSING_UUID", message: "each item needs a uuid" });
        continue;
      }

      try {
        const type = item.type || "expense";
        if (!ROLE_FOR_TYPE[type]) {
          throw new SyncReject("UNSUPPORTED_TYPE", `action type '${type}' is not supported yet`);
        }
        if (req.user.role !== ROLE_FOR_TYPE[type]) {
          throw new SyncReject("WRONG_ROLE", `a ${type} can only be synced by a ${ROLE_FOR_TYPE[type]}`);
        }

        // Idempotency: already processed this uuid? Report it synced, do nothing.
        const seen = await query(
          "SELECT action_uuid FROM synced_actions WHERE action_uuid = $1",
          [uuid]
        );
        if (seen.rowCount > 0) {
          syncedIds.push(uuid);
          continue;
        }

        const stamps = { capturedAt: stampText(item.capturedAt), lastServerSeenAt: stampText(item.lastServerSeenAt) };
        if (type === "expense") await syncExpense(req.user, uuid, item.data, stamps);
        else if (type === "daily_checkin") await syncDailyCheckin(req.user, uuid, item.data, stamps);
        else if (type === "site_visit") await syncSiteVisit(req.user, uuid, item.data, stamps);
        else if (type === "dispute") await syncDispute(req.user, uuid, item.data);
        else await syncTaskUpdate(req.user, uuid, item.data, stamps);
        syncedIds.push(uuid);
      } catch (err) {
        if (err instanceof SyncRetry) {
          // Not synced, not rejected: the phone keeps it pending and tries again.
          console.warn("SYNC ITEM RETRY LATER:", uuid, err.message);
        } else if (err instanceof SyncReject) {
          rejected.push({ id: uuid, code: err.code, message: err.message });
        } else {
          // Unexpected server error on THIS item: isolate it, keep going. It is NOT a
          // rejection (the phone treats those as final): a brief database problem must
          // not discard the user's work. Left in neither list, it stays pending.
          console.error("SYNC ITEM ERROR (left pending):", uuid, err);
        }
      }
    }

    res.status(200).json({ syncedIds, rejected });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
