// Small shared helpers for the workforce screens.

export const PAY_GROUPS = ["site", "office", "ojt", "immersion"];

// The five reasons the server accepts, with the key of the shown text.
export const SEPARATION_REASONS = [
  ["Resigned", "wf.reason.resigned"],
  ["Terminated", "wf.reason.terminated"],
  ["AWOL", "wf.reason.awol"],
  ["End of contract", "wf.reason.end_of_contract"],
  ["Moved to another pay group", "wf.reason.moved_group"],
];

/** Today as YYYY-MM-DD on the user's own calendar (the sites and the office are in the same time zone). */
export function todayString(now = new Date()) {
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${m}-${d}`;
}

/** Whole or two-decimal pesos typed by a person. The server is the real check. */
export function looksLikePesos(value) {
  return /^\d{1,7}(\.\d{1,2})?$/.test(String(value).trim());
}

/** "650.00" -> 650 for display with the money formatter (display only, never sent back). */
export function pesosForDisplay(text) {
  return text == null ? null : Number(text);
}
