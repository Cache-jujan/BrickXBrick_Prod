// Cash advances on the phone (CA2): checking what was typed before it is sent, and the words for a request's status.
// The server decides everything; these only help the person earlier. Plain JavaScript so it runs under node --test.

/** "1,000", "1000.5" -> "1000.50" (pesos text, no float). Anything else, or 0, or more than 100,000: null. */
export function normalizeAmount(input) {
  const s = String(input ?? "").replace(/[,\s₱]/g, "");
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const whole = m[1].replace(/^0+(?=\d)/, "");
  const frac = (m[2] || "").padEnd(2, "0");
  if (Number(whole) === 0 && Number(frac) === 0) return null;
  if (Number(whole) > 100000 || (Number(whole) === 100000 && Number(frac) > 0)) return null;
  return `${whole}.${frac}`;
}

/** Why the form cannot be sent yet: "amount", "note" or null. The note is required on days other than the cash advance day. */
export function requestProblem({ amount, note, isCaDay }) {
  if (normalizeAmount(amount) === null) return "amount";
  if (isCaDay === false && !String(note ?? "").trim()) return "note";
  return null;
}

/** The chip colour of a request's status, the same tones as every other status on the phone. */
export const STATUS_TONE = { Requested: "amber", Approved: "info", Rejected: "error", Released: "success", Cancelled: "neutral" };

/** Pending requests an approver can act on: only "Requested". */
export const waitingAdvances = (rows) => (Array.isArray(rows) ? rows.filter((r) => r.status === "Requested") : []);
