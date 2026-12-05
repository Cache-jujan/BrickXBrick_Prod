// workforceRules.js: the pure rules behind the workforce routes (W2). No database here.
const { InputError } = require("./inputRules");

const SEPARATION_REASONS = ["Resigned", "Terminated", "AWOL", "End of contract", "Moved to another pay group"];
const MAX_DAILY_RATE_PESOS = 100000;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A day typed as YYYY-MM-DD that is a real calendar day. Returns the same text. */
function dayInput(value, { field, label, required = true }) {
  const name = label || field;
  if (value === undefined || value === null || value === "") {
    if (required) throw new InputError(`${name} is required`, field);
    return null;
  }
  const s = typeof value === "string" ? value.trim() : "";
  const d = new Date(`${s}T00:00:00Z`);
  if (!DAY.test(s) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) {
    throw new InputError(`${name} must be a date (YYYY-MM-DD)`, field);
  }
  return s;
}

/**
 * Pesos typed by a person ("650", "650.5", 650.25) -> whole centavos, with no float arithmetic on money:
 * the text is split at the decimal point. More than 2 decimals, zero, negative or silly amounts are refused.
 */
function pesosToCentavos(value, { field = "rate", label = "Rate", max = MAX_DAILY_RATE_PESOS } = {}) {
  if (value === undefined || value === null || value === "") throw new InputError(`${label} is required`, field);
  const s = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) throw new InputError(`${label} must be an amount in pesos with at most 2 decimals`, field);
  const centavos = Number(m[1]) * 100 + Number((m[2] || "").padEnd(2, "0"));
  if (centavos <= 0) throw new InputError(`${label} must be more than 0`, field);
  if (centavos > max * 100) throw new InputError(`${label} must not be more than ${max.toLocaleString("en-US")} pesos`, field);
  return centavos;
}

/** 65050 -> "650.50" (text, so no float ever carries the amount). */
function centavosToPesos(centavos) {
  const n = Number(centavos);
  if (!Number.isInteger(n)) return null;
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** First and last word of a name, lower case. Null when the name has fewer than two words. */
function nameTokens(name) {
  const words = String(name || "").toLowerCase().trim().split(/\s+/).filter(Boolean);
  return words.length >= 2 ? { first: words[0], last: words[words.length - 1] } : null;
}

/** The rate kind a pay group pays on: immersion students get a weekly allowance, everyone else a daily rate. */
function rateKindFor(payGroup) {
  return payGroup === "immersion" ? "weekly_allowance" : "daily";
}

const RATE_KINDS = ["daily", "weekly_allowance", "flat_weekly"];

/**
 * The rate kind to store. Immersion students always get a weekly allowance. Everyone else is paid either a daily
 * rate (hours, overtime, lateness) or a flat weekly amount (no hours); `requested` picks one, default daily.
 * Returns null when the request is not allowed for the pay group.
 */
function chooseRateKind(payGroup, requested) {
  if (payGroup === "immersion") return requested === undefined || requested === null || requested === "" || requested === "weekly_allowance" ? "weekly_allowance" : null;
  if (requested === undefined || requested === null || requested === "") return "daily";
  return requested === "daily" || requested === "flat_weekly" ? requested : null;
}

/** The day before a "YYYY-MM-DD" day, as text. */
function dayBefore(day) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

module.exports = { SEPARATION_REASONS, MAX_DAILY_RATE_PESOS, dayInput, pesosToCentavos, centavosToPesos, nameTokens, rateKindFor, dayBefore, RATE_KINDS, chooseRateKind };
