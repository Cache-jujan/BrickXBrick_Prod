// payCalc.js: the pay calculation (R1). Pure: no database, no clock. All money is integer centavos.
//
//   daily:             regular = H x D / 8      OT = OT x D / 8 x multiplier      late = L x D / 480
//   weekly_allowance:  A / 6 per day rendered (a part day in proportion to 8 hours)   OT at A / 48 an hour   (no late)
//   flat_weekly:       the week's amount once per Monday-Sunday week, no hours, no OT, no late
//
// Hours and minutes are read as hundredths, so no floating point touches money. Every line is an exact fraction
// rounded to the centavo, half up. The net is rounded to the whole peso the way the sheet's ROUND does (half away
// from zero) and the difference is returned as its own 'rounding' line.
// A negative net is allowed here: the cash advance floor (CA1) is applied by the caller.

const EARNING_KINDS = new Set(["regular", "ot", "weekly", "allowance", "adjustment"]);

/** Integer division rounded half up (half away from zero for negatives): round(n / d), d > 0. */
function roundDiv(n, d) {
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d) || d <= 0) throw new TypeError("roundDiv needs safe integers and a positive divisor");
  const sign = n < 0 ? -1 : 1;
  const a = Math.abs(n);
  return sign * Math.floor((2 * a + d) / (2 * d));
}

/** A count of hours or minutes (number or numeric text, at most 2 decimals) as integer hundredths. */
function hundredths(value, field) {
  if (value === null || value === undefined || value === "") return 0;
  const text = String(value).trim();
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!m) throw new TypeError(`${field} must be a number of 0 or more with at most 2 decimals (got ${JSON.stringify(value)})`);
  return Number(m[1]) * 100 + Number((m[2] || "").padEnd(2, "0"));
}

function centavos(value, field, { allowNegative = false } = {}) {
  if (!Number.isSafeInteger(value) || (!allowNegative && value < 0)) throw new TypeError(`${field} must be a whole number of centavos${allowNegative ? "" : " of 0 or more"}`);
  return value;
}

/** Monday of the week of a YYYY-MM-DD date, as YYYY-MM-DD (pure date arithmetic, no clock). */
function weekKey(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date));
  if (!m) throw new TypeError(`date must be YYYY-MM-DD (got ${JSON.stringify(date)})`);
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  const back = (d.getUTCDay() + 6) % 7; // Monday = 0
  d.setUTCDate(d.getUTCDate() - back);
  return d.toISOString().slice(0, 10);
}

function computeSlip({ payGroup = "site", days = [], allowances = [], adjustments = [], deductions = [], settings = {} } = {}) {
  const multiplier = hundredths(settings.otMultiplier ?? "1.00", "otMultiplier"); // 100 = 1.00x
  if (multiplier < 100) throw new TypeError("otMultiplier must be 1.00 or more");
  const lines = [];
  const add = (line) => { if (line.amountCentavos !== 0) lines.push({ projectId: null, date: null, sourceIds: [], ...line }); };

  const flatPaidWeeks = new Set();
  const ordered = [...days].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  for (const day of ordered) {
    const rate = centavos(day.rateCentavos, "rateCentavos");
    const kind = day.rateKind || "daily";
    const reg = hundredths(day.regularHours, "regularHours");
    const ot = hundredths(day.otHours, "otHours");
    const late = hundredths(day.lateMinutes, "lateMinutes");
    const where = { projectId: day.projectId ?? null, date: day.date ?? null, sourceIds: day.sourceIds || [] };

    if (kind === "flat_weekly") {
      const wk = weekKey(day.date);
      if (flatPaidWeeks.has(wk)) continue; // one weekly amount per week, whatever the number of days or sites
      flatPaidWeeks.add(wk);
      add({ kind: "weekly", label: "Weekly pay", qty: 1, unit: "week", rateCentavos: rate, amountCentavos: rate, ...where });
    } else if (kind === "weekly_allowance") {
      // Immersion: the allowance is for a 6-day week. A day of 8 hours or more counts as a whole day (allowance / 6); a shorter
      // day counts in proportion (4 hours = half a day), which is how the sheet counts 3.5 days.
      if (reg > 0) {
        const part = Math.min(reg, 800); // hundredths of an hour, a day is 8 hours
        add({ kind: "regular", label: "Days rendered", qty: part / 800, unit: "day", rateCentavos: roundDiv(rate, 6), amountCentavos: roundDiv(rate * part, 6 * 800), ...where });
      }
      if (ot > 0) add({ kind: "ot", label: "Overtime", qty: ot / 100, unit: "hour", rateCentavos: roundDiv(rate, 48), amountCentavos: roundDiv(ot * rate * multiplier, 48 * 100 * 100), ...where });
    } else if (kind === "daily") {
      if (reg > 0) add({ kind: "regular", label: "Regular hours", qty: reg / 100, unit: "hour", rateCentavos: roundDiv(rate, 8), amountCentavos: roundDiv(reg * rate, 8 * 100), ...where });
      if (ot > 0) add({ kind: "ot", label: "Overtime", qty: ot / 100, unit: "hour", rateCentavos: roundDiv(rate * multiplier, 8 * 100), amountCentavos: roundDiv(ot * rate * multiplier, 8 * 100 * 100), ...where });
      if (late > 0) add({ kind: "late", label: "Late / undertime", qty: late / 100, unit: "minute", rateCentavos: roundDiv(rate, 480), amountCentavos: roundDiv(late * rate, 480 * 100), ...where });
    } else {
      throw new TypeError(`unknown rateKind ${JSON.stringify(kind)}`);
    }
  }

  for (const a of allowances) add({ kind: "allowance", label: a.label || "Allowance", qty: 1, unit: "amount", rateCentavos: centavos(a.amountCentavos, "allowance", { allowNegative: true }), amountCentavos: a.amountCentavos, sourceIds: a.sourceId ? [a.sourceId] : [] });
  for (const a of adjustments) add({ kind: "adjustment", label: a.label || "Adjustment", qty: 1, unit: "amount", rateCentavos: centavos(a.amountCentavos, "adjustment", { allowNegative: true }), amountCentavos: a.amountCentavos, sourceIds: a.sourceId ? [a.sourceId] : [] });
  for (const d of deductions) {
    const kind = d.kind === "cash_advance" ? "cash_advance" : "deduction";
    add({ kind, label: d.label || (kind === "cash_advance" ? "Cash advance" : "Deduction"), qty: 1, unit: "amount", rateCentavos: centavos(d.amountCentavos, "deduction"), amountCentavos: d.amountCentavos, sourceIds: d.sourceId ? [d.sourceId] : [] });
  }

  let gross = 0;
  let deductionsTotal = 0;
  for (const l of lines) {
    if (EARNING_KINDS.has(l.kind)) gross += l.amountCentavos;
    else deductionsTotal += l.amountCentavos;
  }
  const net = gross - deductionsTotal;
  const netRounded = roundDiv(net, 100) * 100;
  const rounding = netRounded - net;
  if (rounding !== 0) lines.push({ kind: "rounding", label: "Rounding", qty: 1, unit: "amount", rateCentavos: rounding, amountCentavos: rounding, projectId: null, date: null, sourceIds: [] });
  return { payGroup, lines, grossCentavos: gross, deductionsCentavos: deductionsTotal, netCentavos: net, netRoundedCentavos: netRounded, roundingCentavos: rounding };
}

module.exports = { computeSlip, roundDiv, hundredths, weekKey, EARNING_KINDS };
