// receiptFields.js: the single translation point between parser.js output
// and the `expenses` table, plus the canonical aliased column list.
//
// Why this file exists:
//   1. Postgres folded all schema identifiers to lowercase (created
//      unquoted). Aliasing on the way OUT keeps the API camelCase without a
//      migration. Select EXPENSE_COLUMNS rather than `*` so the response
//      shape can't drift between routes.
//   2. parser.js emits storeName / orSiNumber / date; the table has
//      vendorname / birnumber / receiptdate. Mapping here means /scan hands
//      the client a payload it can post straight back to /expenses.

// Use as: `SELECT ${EXPENSE_COLUMNS} FROM expenses WHERE ...`
// and as: `... RETURNING ${EXPENSE_COLUMNS}`  (never RETURNING *)
const { asUUIDOrNull } = require("./uuid");
const EXPENSE_COLUMNS = `
  expenseid            AS "expenseID",
  projectid            AS "projectID",
  submittedby          AS "submittedBy",
  approvedby           AS "approvedBy",
  ticketid             AS "ticketID",
  vendorname           AS "vendorName",
  amount,
  receiptdate          AS "receiptDate",
  category,
  birvalidationstatus  AS "birValidationStatus",
  receiptimageurl      AS "receiptImageURL",
  status,
  rejectionreason AS "rejectionReason",
  submittedat AS "submittedAt",
  birnumber            AS "birNumber",
  quantity,
  tin,
  birpermitnumber      AS "birPermitNumber",
  lineitems            AS "lineItems",
  submitnote           AS "submitNote"
`;

// numeric(12,2) comes back from pg as a STRING, and that is correct, JS
// floats can't hold pesos exactly. Leave amounts as strings end-to-end;
// use integer centavos if you ever need arithmetic (F11).

/**
 * Keep a positive unit price or derive one from amount / quantity, rounded to
 * centavos. Without a positive quantity, return the finite supplied price or null.
 */
function resolveUnitPrice(item) {
  if (Number.isFinite(item.unitPrice) && item.unitPrice > 0) return item.unitPrice;
  if (Number.isFinite(item.quantity) && item.quantity > 0) {
    return Math.round((item.amount * 100) / item.quantity) / 100;
  }
  return Number.isFinite(item.unitPrice) ? item.unitPrice : null;
}

/**
 * Drop line items the expenses validator would reject, rather than handing
 * the client a draft that 400s on submit. normalizeAmount() returns null on
 * a value it couldn't read, and the four-column regex can match a row whose
 * description is junk: both get filtered out here. Anything dropped is
 * re-added by the user through the existing "+ Add item" flow.
 */
function normalizeLineItems(rawItems) {
  if (!Array.isArray(rawItems)) return [];

  return rawItems
    .filter(
      (item) =>
        item &&
        typeof item.description === "string" &&
        item.description.trim().length > 0 &&
        typeof item.amount === "number" &&
        Number.isFinite(item.amount) &&
        item.amount >= 0
    )
    .map((item) => ({
      description: item.description.trim(),
      amount: item.amount,
      quantity: Number.isFinite(item.quantity) ? item.quantity : null,
      unitPrice: resolveUnitPrice(item),
      bomItemID: asUUIDOrNull(item.bomItemID),
      ...(asUUIDOrNull(item.matchedTicketID) ? { matchedTicketID: item.matchedTicketID } : {}),
    }));
}

/**
 * Convert parseReceiptText() output into a draft matching the /expenses
 * POST body field-for-field.
 *
 * Deliberately does not invent values OCR can't know: projectID, ticketID,
 * and category stay absent, and quantity is only filled when the parser
 * actually matched line items.
 */
function toExpenseDraft(parsed) {
  const amount = parsed.amount === null ? null : Number(parsed.amount);
  const lineItems = normalizeLineItems(parsed.lineItems);

  const quantity = lineItems.length
    ? lineItems.reduce((sum, i) => sum + (i.quantity || 0), 0)
    : null;

  return {
    vendorName: parsed.storeName,
    receiptDate: parsed.date,
    amount: Number.isFinite(amount) ? amount : null,
    tin: parsed.tin,
    birPermitType: parsed.birPermitType || null,
    birPermitNumber: parsed.birPermitNumber,
    birNumber: parsed.orSiNumber, // <- the name bridge
    lineItems,
    quantity: quantity || null,
  };
}

/**
 * Philippine TIN shape: 9 digits, then an optional 3-5 digit branch code
 * (000 is the head office; the vendor master list stores 5-digit codes), so
 * 9, 12, 13 or 14 digits once separators are removed. Rejects the obvious
 * placeholders (all zeros, one digit repeated). Shape only: it cannot tell a
 * real TIN from a made-up one that happens to look right.
 */
function isValidPhTin(value) {
  const tin = String(value ?? "").replace(/\D/g, "");
  if (![9, 12, 13, 14].includes(tin.length)) return false;
  return !/^(\d)\1{8}$/.test(tin.slice(0, 9));
}

// Words a vendor, a clerk or the OCR writes when a receipt has no real permit
// or OR/SI number. Compared after removing everything except letters and
// digits, so "N/A", "n-a" and "N A" are all "NA".
const PLACEHOLDER_WORDS = new Set(["NA", "NONE", "NIL", "NULL", "TBA", "TBD"]);

/**
 * True when a permit or OR/SI number is only a stand-in: empty, a
 * "not applicable" word, or zeros only ("0", "000"). Shape only: it cannot
 * tell a real number from a made-up one that happens to look right.
 * Safe on raw or normalized input, because scanDraft.js passes the OCR draft
 * to classifyBir before normalizeBirFields has run.
 */
function isPlaceholderCode(value) {
  const code = String(value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (code.length === 0) return true;
  return PLACEHOLDER_WORDS.has(code) || /^0+$/.test(code);
}

/**
 * F7 classification. Presence check on the three BIR-required fields, plus a
 * format check on the TIN and a placeholder check on the permit and OR/SI
 * numbers; it does NOT verify any of them is real.
 *
 * This runs server-side on submit, not just on scan, birValidationStatus
 * decides what lands in the BIR tax-deductible report (F11), so a client
 * must not be able to declare its own receipt Formal.
 */
function classifyBir({ tin, birPermitNumber, birNumber }) {
  const missing = [];
  if (!isValidPhTin(tin)) missing.push("tin");
  if (isPlaceholderCode(birPermitNumber)) missing.push("birPermitNumber");
  if (isPlaceholderCode(birNumber)) missing.push("birNumber");

  return {
    birValidationStatus: missing.length === 0 ? "Formal-Tax-Deductible" : "Informal",
    missingBirFields: missing,
  };
}

/**
 * Same trust model as classifyBir: quantity is derived server-side from
 * confirmed line items, never accepted as a raw client number. Each item's
 * own quantity defaults to 1 when unset (matches the review screen's seed).
 */
function computeQuantityFromLineItems(lineItems) {
  if (!Array.isArray(lineItems) || lineItems.length === 0) return null;
  return lineItems.reduce((sum, item) => sum + (Number.isFinite(item.quantity) ? item.quantity : 1), 0);
}

/**
 * F9 shared helper (F8 calls it too). Normalizes the three BIR fields BEFORE
 * classifyBir and the INSERT, so Layer 1's exact-match duplicate check can't
 * be dodged by typing "OR 4567" instead of "OR-4567".
 *   - tin: digits only ("123-456-789-000" -> "123456789000")
 *   - birPermitNumber, birNumber: uppercase, spaces and hyphens removed
 *   - anything that ends up empty becomes null
 */
function normalizeBirFields({ tin, birPermitNumber, birNumber } = {}) {
  const clean = (value, fn) => {
    if (value === undefined || value === null) return null;
    const out = fn(String(value));
    return out.length > 0 ? out : null;
  };
  const code = (v) => v.toUpperCase().replace(/[\s-]+/g, "");

  return {
    tin: clean(tin, (v) => v.replace(/\D/g, "")),
    birPermitNumber: clean(birPermitNumber, code),
    birNumber: clean(birNumber, code),
  };
}

// Vendor-identity fields the master list may supply. OR/SI (birNumber) is
// deliberately absent: it belongs to one receipt, and copying it from the
// master list would defeat the F9 Layer 1 duplicate check.
const VENDOR_MASTER_FIELDS = ["tin", "birPermitType", "birPermitNumber"];

function sameVendorValue(field, a, b) {
  if (field === "tin") {
    // Compare the 9-digit TIN proper. Branch codes are written as 000,
    // 0000 or 00000 depending on the printer, which is not a real conflict.
    const da = String(a).replace(/\D/g, "");
    const db = String(b).replace(/\D/g, "");
    if (da.length < 9 || db.length < 9) return da === db;
    return da.slice(0, 9) === db.slice(0, 9);
  }
  const code = (v) => String(v).toUpperCase().replace(/[\s-]+/g, "");
  return code(a) === code(b);
}

/**
 * Merge a VendorMasterList row into an OCR draft. The master list is the
 * trusted vendor identity, so its values win (existing policy). Returns
 * what changed so the review screen can show it instead of silently
 * overwriting what the user sees on the paper receipt:
 *   autoFilled: fields OCR left empty that the master list filled
 *   vendorConflicts: fields where OCR read a different value; the master
 *                     value is kept and the OCR reading is reported
 * Pure: does not mutate the draft passed in.
 */
function applyVendorMaster(draft, vendorMaster) {
  const out = { ...draft };
  const autoFilled = [];
  const vendorConflicts = [];
  if (!vendorMaster) return { draft: out, autoFilled, vendorConflicts };

  out.vendorName = vendorMaster.vendorName;
  for (const field of VENDOR_MASTER_FIELDS) {
    const masterValue = vendorMaster[field];
    if (!masterValue) continue; // nothing on file; keep whatever OCR read
    const ocrValue = draft[field];
    if (!ocrValue) {
      autoFilled.push(field);
    } else if (!sameVendorValue(field, ocrValue, masterValue)) {
      vendorConflicts.push({ field, ocrValue, masterValue });
    }
    out[field] = masterValue;
  }
  return { draft: out, autoFilled, vendorConflicts };
}

module.exports = {
  EXPENSE_COLUMNS,
  toExpenseDraft,
  classifyBir,
  isValidPhTin,
  isPlaceholderCode,
  normalizeBirFields,
  normalizeLineItems,
  resolveUnitPrice,
  computeQuantityFromLineItems,
  applyVendorMaster,
};