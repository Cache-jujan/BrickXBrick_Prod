// payslipPdf.js: the papers HR prints for a released pay run (R4).
//
//   payslipsDoc(data)            A4, four payslips a page (two columns) with dashed cut lines
//   workerPayslipDoc(data, id)   one payslip
//   receivedSheetDoc(data, projectId)  per site: who receives what, with a signature column and the site total
//   cashSummaryDoc(data)         per site: total cash and how many of each bill and coin to prepare
//   splitDenominations(centavos) greedy split of one envelope
//   loadRunData(client, runId)   reads a run into the shape above (the builders themselves are pure)
//
// Field order follows the client's Payslips-SITE sheet (inputs/payslip-layout.md): title, Employee, Position, Week#, Period,
// Earnings (Regular pay, Allowances, OT, adjustments, Total), Deductions (CA, Late, others, Total), NET PAY.
// Added by the plan: company name, site, "prepared by / received by", and "CA balance after this slip" when CA1 provides it.
// Every zero line is hidden except NET PAY. Money is whole centavos; amounts print as "PHP 1,234.50" because the standard
// PDF fonts have no peso sign (same as the report PDFs).
const { renderPdf } = require("./reportPdf");

const COMPANY = "JJC-R Blueprints and Drafting Services";
const BILLS = [1000, 500, 200, 100, 50, 20];
const COINS = [20, 10, 5, 1];
const DENOMINATIONS = [...BILLS.map((v) => ({ value: v, kind: "bill" })), ...COINS.map((v) => ({ value: v, kind: "coin" }))];
const COLOR = { ink: "#302f28", soft: "#6b6355", line: "#d9d4ca", tile: "#f6f4f0" };
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** 123456 -> "1,234.56", -5 -> "-0.05" (whole centavos; no floats). */
function amount(centavos) {
  const n = Number(centavos);
  const abs = Math.abs(n);
  return `${n < 0 ? "-" : ""}${String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${String(abs % 100).padStart(2, "0")}`;
}
const php = (centavos) => `${Number(centavos) < 0 ? "-" : ""}PHP ${amount(Math.abs(Number(centavos)))}`;

/**
 * One envelope of cash, greedy: the biggest bill first, then smaller. Only whole pesos are paid out (net pay is rounded to
 * the peso); anything at or below 0 gives an empty envelope. Returns { 1000: n, 500: n, ... } for every denomination, and
 * the pesos that could not be split (always 0 because of the 1-peso coin). The 20-peso coin is never needed because the
 * 20-peso bill comes first; it stays in the list so the table has the columns the cashier knows.
 */
function splitDenominations(centavos) {
  let rest = Math.max(0, Math.floor(Number(centavos) / 100));
  const out = {};
  for (const { value, kind } of DENOMINATIONS) {
    const key = `${kind}${value}`;
    out[key] = Math.floor(rest / value);
    rest -= out[key] * value;
  }
  return out;
}
const denominationTotal = (split) => DENOMINATIONS.reduce((s, { value, kind }) => s + split[`${kind}${value}`] * value, 0);

function periodText(start, end) {
  const [sy, sm, sd] = start.split("-").map(Number);
  const [ey, em, ed] = end.split("-").map(Number);
  const first = `${MONTHS[sm - 1]} ${sd}`;
  const last = sm === em ? `${ed}` : `${MONTHS[em - 1]} ${ed}`;
  return sy === ey ? `${first} - ${last}, ${ey}` : `${first}, ${sy} - ${MONTHS[em - 1]} ${ed}, ${ey}`;
}

/**
 * The one site a person is on in this run's papers: the site of their assignment at the end of the pay period (or, when they have
 * left, their last assignment), set by loadRunData as slip.site. A worker split over two sites is on one sheet only, with the full net.
 * Slips built without it (pure tests) fall back to the project with the most pay on the slip (ties: by name), else "No site".
 */
function siteOf(slip) {
  if (slip.site) return slip.site;
  const totals = new Map();
  for (const l of slip.lines) {
    if (!l.projectId || !["regular", "ot", "weekly"].includes(l.kind)) continue;
    const cur = totals.get(l.projectId) || { projectId: l.projectId, name: l.projectName, amount: 0 };
    cur.amount += l.amountCentavos;
    totals.set(l.projectId, cur);
  }
  const best = [...totals.values()].sort((a, b) => b.amount - a.amount || String(a.name).localeCompare(String(b.name)))[0];
  return best ? { projectId: best.projectId, name: best.name } : { projectId: null, name: "No site" };
}

// ---------- one payslip ----------

const cell = (text, extra = {}) => ({ text: String(text ?? ""), fontSize: 7.5, margin: [2, 1, 2, 1], ...extra });
const num = (text, extra = {}) => cell(text, { alignment: "right", noWrap: true, ...extra });
const rule = (cols) => cols.map(() => cell(""));

/** Lines grouped by what they are, for the earnings and deductions blocks. Zero lines never get here. */
function groupLines(slip) {
  const by = (kinds) => slip.lines.filter((l) => kinds.includes(l.kind));
  return { regular: by(["regular"]), weekly: by(["weekly"]), ot: by(["ot"]), allowance: by(["allowance"]), adjustment: by(["adjustment"]), late: by(["late"]), ca: by(["cash_advance"]), other: by(["deduction"]), rounding: by(["rounding"]) };
}

/** Rows for hours-based lines, one per daily rate in force (a raise in mid-week gives two rows). */
function hourRows(label, lines) {
  const byRate = new Map();
  for (const l of lines) {
    const daily = l.dailyRateCentavos ?? l.rateCentavos * 8;
    const cur = byRate.get(daily) || { daily, hours: 0, amount: 0 };
    cur.hours += Math.round(Number(l.qty) * 100);
    cur.amount += l.amountCentavos;
    byRate.set(daily, cur);
  }
  return [...byRate.values()].map((r) => [
    cell(label), num(r.hours % 100 === 0 ? String(r.hours / 100) : (r.hours / 100).toFixed(2)), num(amount(r.daily)), num(amount(Math.round(r.daily / 8))), num(amount(r.amount)),
  ]);
}

function payslipBlock(slip, run) {
  const g = groupLines(slip);
  // Week# = released runs of the pay group this year + 1 (stored on the period; HR can change it in a Draft). Not the ISO week.
  const week = run.weekNumber ?? "";
  const year = run.startDate.slice(0, 4);
  const widths = ["*", 28, 44, 38, 52];
  const rows = [
    [{ text: "PAYSLIP", bold: true, fontSize: 10, colSpan: 5, margin: [2, 0, 2, 0] }, {}, {}, {}, {}],
    [{ text: COMPANY, fontSize: 7, color: COLOR.soft, colSpan: 5, margin: [2, 0, 2, 3] }, {}, {}, {}, {}],
    [cell("Employee:", { bold: true }), { ...cell(`${slip.worker.fullName.toUpperCase()}  (${slip.worker.code})`), colSpan: 4 }, {}, {}, {}],
    [cell("Position:", { bold: true }), { ...cell(slip.worker.position || ""), colSpan: 4 }, {}, {}, {}],
    [cell("Site:", { bold: true }), { ...cell(slip.sites.join(", ") || ""), colSpan: 4 }, {}, {}, {}],
    [cell("Week#:", { bold: true }), { ...cell(`${week} of ${year}`), colSpan: 4 }, {}, {}, {}],
    [cell("Period:", { bold: true }), { ...cell(periodText(run.startDate, run.endDate)), colSpan: 4 }, {}, {}, {}],
    [cell("Earnings", { bold: true, fillColor: COLOR.tile }), cell("HRS", { bold: true, alignment: "right", fillColor: COLOR.tile }), cell("Daily Rate", { bold: true, alignment: "right", fillColor: COLOR.tile }), cell("Rate/Hr", { bold: true, alignment: "right", fillColor: COLOR.tile }), cell("Amount", { bold: true, alignment: "right", fillColor: COLOR.tile })],
  ];
  // The sheet's "Gross Pay" row holds regular pay only: it is called Regular pay here, and Total is the real gross.
  rows.push(...hourRows("Regular pay", g.regular));
  for (const l of g.weekly) rows.push([cell("Weekly pay"), cell(""), cell(""), cell(""), num(amount(l.amountCentavos))]);
  const allowance = g.allowance.reduce((s, l) => s + l.amountCentavos, 0);
  if (allowance !== 0) rows.push([cell("Allowances"), cell(""), cell(""), cell(""), num(amount(allowance))]);
  rows.push(...hourRows("OT", g.ot));
  for (const l of g.adjustment) rows.push([cell(l.label || "Payroll ADJ"), cell(""), cell(""), cell(""), num(amount(l.amountCentavos))]);
  rows.push([cell("Total", { bold: true }), cell(""), cell(""), cell(""), num(amount(slip.grossCentavos), { bold: true })]);
  rows.push([cell("Deductions", { bold: true, fillColor: COLOR.tile }), cell("", { fillColor: COLOR.tile }), cell("", { fillColor: COLOR.tile }), cell("", { fillColor: COLOR.tile }), cell("Amount", { bold: true, alignment: "right", fillColor: COLOR.tile })]);
  const ca = g.ca.reduce((s, l) => s + l.amountCentavos, 0);
  if (ca !== 0) rows.push([cell("CA"), cell(""), cell(""), cell(""), num(amount(ca))]);
  const late = g.late.reduce((s, l) => s + l.amountCentavos, 0);
  if (late !== 0) rows.push([cell("Late"), cell(""), cell(""), cell(""), num(amount(late))]);
  for (const l of g.other) rows.push([cell(l.label || "Deduction"), cell(""), cell(""), cell(""), num(amount(l.amountCentavos))]);
  rows.push([cell("Total Deductions", { bold: true }), cell(""), cell(""), cell(""), num(amount(slip.deductionsCentavos), { bold: true })]);
  const rounding = g.rounding.reduce((s, l) => s + l.amountCentavos, 0);
  if (rounding !== 0) rows.push([cell("Rounding"), cell(""), cell(""), cell(""), num(amount(rounding))]);
  rows.push([cell("NET PAY", { bold: true, fontSize: 9, fillColor: COLOR.tile }), { ...cell("", { fillColor: COLOR.tile }), colSpan: 3 }, {}, {}, num(amount(slip.netCentavos), { bold: true, fontSize: 9, fillColor: COLOR.tile })]);
  if (typeof slip.caBalanceAfterCentavos === "number" && slip.caBalanceAfterCentavos !== 0) {
    rows.push([{ ...cell(`CA balance after this slip: ${php(slip.caBalanceAfterCentavos)}`, { color: COLOR.soft }), colSpan: 5 }, {}, {}, {}, {}]);
  }
  rows.push([{ ...cell("Prepared by: ______________", { margin: [2, 10, 2, 1] }), colSpan: 3 }, {}, {}, { ...cell("Received by: ______________", { margin: [2, 10, 2, 1] }), colSpan: 2 }, {}]);
  return { table: { widths, body: rows }, layout: { hLineWidth: (i, node) => (i === 0 || i === node.table.body.length ? 0.6 : 0.25), vLineWidth: () => 0, hLineColor: () => COLOR.line }, unbreakable: true };
}

const A4 = { pageSize: "A4", pageMargins: [28, 28, 28, 28], defaultStyle: { font: "Helvetica", fontSize: 8, color: COLOR.ink } };

/** Four payslips to a page, two columns, dashed cut lines between them. */
function payslipsDoc(data) {
  const blocks = data.slips.map((s) => payslipBlock(s, data.run));
  const pages = [];
  for (let i = 0; i < blocks.length; i += 4) {
    const chunk = blocks.slice(i, i + 4);
    while (chunk.length < 4) chunk.push({ text: "" });
    pages.push({
      table: { widths: ["*", "*"], body: [[chunk[0], chunk[1]], [chunk[2], chunk[3]]] },
      layout: {
        hLineWidth: (i2, node) => (i2 === 1 && node.table.body.length === 2 ? 0.6 : 0),
        vLineWidth: (i2) => (i2 === 1 ? 0.6 : 0),
        hLineStyle: () => ({ dash: { length: 4, space: 3 } }),
        vLineStyle: () => ({ dash: { length: 4, space: 3 } }),
        hLineColor: () => "#9a9385", vLineColor: () => "#9a9385",
        paddingLeft: () => 8, paddingRight: () => 8, paddingTop: () => 8, paddingBottom: () => 8,
      },
      ...(i + 4 < blocks.length ? { pageBreak: "after" } : {}),
    });
  }
  return { ...A4, info: { title: `Payslips ${data.run.startDate} to ${data.run.endDate}`, author: COMPANY }, content: pages.length ? pages : [{ text: "No payslips in this run." }] };
}

function workerPayslipDoc(data, payslipId) {
  const slip = data.slips.find((s) => s.payslipId === payslipId);
  if (!slip) return null;
  return { ...A4, pageMargins: [150, 40, 150, 40], info: { title: `Payslip ${slip.worker.code}`, author: COMPANY }, content: [payslipBlock(slip, data.run)] };
}

// ---------- the received sheet ----------

function receivedRows(data, projectId) {
  return data.slips
    .map((s) => ({ slip: s, site: siteOf(s) }))
    .filter((x) => x.site.projectId === projectId && x.slip.netCentavos > 0)
    .sort((a, b) => a.slip.worker.fullName.localeCompare(b.slip.worker.fullName));
}

function receivedSheetDoc(data, projectId) {
  const rows = receivedRows(data, projectId);
  if (rows.length === 0) return null;
  const site = rows[0].site.name;
  const total = rows.reduce((s, x) => s + x.slip.netCentavos, 0);
  const body = [
    [{ text: "Code", bold: true }, { text: "Name", bold: true }, { text: "Net pay (PHP)", bold: true, alignment: "right" }, { text: "Signature", bold: true }],
    ...rows.map(({ slip }) => [slip.worker.code, slip.worker.fullName, { text: amount(slip.netCentavos), alignment: "right", noWrap: true }, { text: "", margin: [0, 10, 0, 10] }]),
    [{ text: `Total (${rows.length})`, bold: true, colSpan: 2 }, {}, { text: amount(total), bold: true, alignment: "right" }, ""],
  ];
  return {
    ...A4, pageSize: "A4", defaultStyle: { font: "Helvetica", fontSize: 9, color: COLOR.ink },
    info: { title: `Received sheet ${site}`, author: COMPANY },
    content: [
      { text: COMPANY, fontSize: 9, color: COLOR.soft },
      { text: "Pay received", fontSize: 16, bold: true, margin: [0, 2, 0, 2] },
      { text: `${site}  ·  ${data.run.payGroup} pay  ·  ${periodText(data.run.startDate, data.run.endDate)}`, margin: [0, 0, 0, 10] },
      { table: { headerRows: 1, widths: [50, "*", 80, 150], body }, layout: { hLineColor: () => COLOR.line, vLineWidth: () => 0, hLineWidth: () => 0.5 } },
      { text: "Prepared by: ______________________        Checked by: ______________________", margin: [0, 24, 0, 0] },
    ],
  };
}

// ---------- the cash summary ----------

function cashSummary(data) {
  const sites = new Map();
  for (const slip of data.slips) {
    if (slip.netCentavos <= 0) continue;
    const site = siteOf(slip);
    const key = site.projectId || "none";
    const cur = sites.get(key) || { name: site.name, workers: 0, totalCentavos: 0, counts: Object.fromEntries(DENOMINATIONS.map((d) => [`${d.kind}${d.value}`, 0])) };
    const split = splitDenominations(slip.netCentavos);
    for (const k of Object.keys(split)) cur.counts[k] += split[k];
    cur.workers += 1;
    cur.totalCentavos += Math.floor(slip.netCentavos / 100) * 100;
    sites.set(key, cur);
  }
  return [...sites.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function cashSummaryDoc(data) {
  const sites = cashSummary(data);
  const cols = DENOMINATIONS.map((d) => ({ key: `${d.kind}${d.value}`, label: `${d.kind === "bill" ? "" : "c"}${d.value}` }));
  const head = [{ text: "Site", bold: true }, { text: "Workers", bold: true, alignment: "right" }, { text: "Total (PHP)", bold: true, alignment: "right" }, ...cols.map((c) => ({ text: c.label, bold: true, alignment: "right" }))];
  const sum = (key) => sites.reduce((s, x) => s + x.counts[key], 0);
  const body = [
    head,
    ...sites.map((x) => [x.name, { text: String(x.workers), alignment: "right" }, { text: amount(x.totalCentavos), alignment: "right", noWrap: true }, ...cols.map((c) => ({ text: String(x.counts[c.key] || ""), alignment: "right" }))]),
    [{ text: "All sites", bold: true }, { text: String(sites.reduce((s, x) => s + x.workers, 0)), bold: true, alignment: "right" }, { text: amount(sites.reduce((s, x) => s + x.totalCentavos, 0)), bold: true, alignment: "right", noWrap: true }, ...cols.map((c) => ({ text: String(sum(c.key) || ""), bold: true, alignment: "right" }))],
  ];
  return {
    ...A4, pageOrientation: "landscape", defaultStyle: { font: "Helvetica", fontSize: 9, color: COLOR.ink },
    info: { title: `Cash summary ${data.run.startDate}`, author: COMPANY },
    content: [
      { text: COMPANY, fontSize: 9, color: COLOR.soft },
      { text: "Cash to prepare", fontSize: 16, bold: true, margin: [0, 2, 0, 2] },
      { text: `${data.run.payGroup} pay  ·  ${periodText(data.run.startDate, data.run.endDate)}  ·  payday ${data.run.payday}`, margin: [0, 0, 0, 10] },
      { table: { headerRows: 1, widths: ["*", 44, 78, ...cols.map(() => 30)], body }, layout: { hLineColor: () => COLOR.line, vLineWidth: () => 0, hLineWidth: () => 0.5 } },
      { text: "Bills: 1000, 500, 200, 100, 50, 20. Coins (c): 20, 10, 5, 1. Each worker's envelope is split with the biggest bill first, then the counts are added up per site.", fontSize: 8, color: COLOR.soft, margin: [0, 8, 0, 0] },
    ],
  };
}

/**
 * The papers must add up to the run: the received sheets of all sites and the cash summary each total the run's net pay.
 * Anyone left off a sheet (no site, or a net at or below 0 that is not in an envelope) shows up as a difference.
 */
function receivedCheck(data) {
  const runNet = data.slips.reduce((s, x) => s + x.netCentavos, 0);
  const siteIds = [...new Set(data.slips.map((s) => siteOf(s).projectId).filter(Boolean))];
  const sheets = siteIds.reduce((s, id) => s + receivedRows(data, id).reduce((t, x) => t + x.slip.netCentavos, 0), 0);
  const cash = cashSummary(data).reduce((s, x) => s + x.totalCentavos, 0);
  return { ok: sheets === runNet && cash === runNet, runNetCentavos: runNet, sheetsCentavos: sheets, cashCentavos: cash };
}

// ---------- reading a run ----------

/** A released run as the builders want it. `client` is the pool or a transaction client. */
async function loadRunData(client, runId) {
  const run = (await client.query(
    `SELECT r.runId, r.status, p.periodId, p.payGroup, p.startDate::text AS startdate, p.endDate::text AS enddate, p.payday::text AS payday
       FROM pay_runs r JOIN pay_periods p USING (periodId) WHERE r.runId = $1`, [runId]
  )).rows[0];
  if (!run) return null;
  const weekNumber = await require("./payRuns").weekNumberOf(client, run.periodid);
  const slips = (await client.query(
    `SELECT ps.payslipId, ps.workerId, w.workerCode, w.fullName, ps.grossCentavos, ps.deductionsCentavos, ps.netCentavos,
            ps.caBalanceAfterCentavos,
            (SELECT s.position FROM employment_stints s WHERE s.workerId = ps.workerId AND s.startDate <= $2::date ORDER BY s.startDate DESC LIMIT 1) AS position
       FROM payslips ps JOIN workers w ON w.workerId = ps.workerId WHERE ps.runId = $1 ORDER BY w.fullName, w.workerCode`, [runId, run.enddate]
  )).rows;
  const lines = (await client.query(
    `SELECT pl.payslipId, pl.kind, pl.label, pl.qty::text AS qty, pl.unit, pl.rateCentavos, pl.amountCentavos, pl.projectId, pr.name AS projectName, pl.workDate::text AS workdate
       FROM payslip_lines pl JOIN payslips ps ON ps.payslipId = pl.payslipId LEFT JOIN projects pr ON pr.projectId = pl.projectId
      WHERE ps.runId = $1 ORDER BY pl.workDate NULLS LAST, pl.kind, pl.lineId`, [runId]
  )).rows;
  const rates = (await client.query(
    `SELECT workerId, dailyRateCentavos, effectiveDate::text AS effectivedate FROM worker_rates WHERE workerId = ANY($1::uuid[]) ORDER BY effectiveDate`,
    [slips.map((s) => s.workerid)]
  )).rows;
  const ratesBy = new Map();
  for (const r of rates) { if (!ratesBy.has(r.workerid)) ratesBy.set(r.workerid, []); ratesBy.get(r.workerid).push(r); }
  const linesBy = new Map();
  for (const l of lines) { if (!linesBy.has(l.payslipid)) linesBy.set(l.payslipid, []); linesBy.get(l.payslipid).push(l); }

  // One site per person: the assignment in force on the last day of the period, else the latest one that began before it.
  const siteRows = (await client.query(
    `SELECT DISTINCT ON (a.workerId) a.workerId, a.projectId, p.name
       FROM worker_assignments a JOIN projects p ON p.projectId = a.projectId
      WHERE a.workerId = ANY($1::uuid[]) AND a.fromDate <= $2::date
      ORDER BY a.workerId, (a.toDate IS NULL OR a.toDate >= $2::date) DESC, a.fromDate DESC, a.assignmentId`,
    [slips.map((s) => s.workerid), run.enddate]
  )).rows;
  const siteBy = new Map(siteRows.map((r) => [r.workerid, { projectId: r.projectid, name: r.name }]));

  const out = slips.map((s) => {
    const mine = ratesBy.get(s.workerid) || [];
    const ls = (linesBy.get(s.payslipid) || []).map((l) => {
      let daily = null;
      if (["regular", "ot", "late"].includes(l.kind) && l.workdate) for (const r of mine) if (r.effectivedate <= l.workdate) daily = Number(r.dailyratecentavos);
      return { kind: l.kind, label: l.label, qty: l.qty, unit: l.unit, rateCentavos: Number(l.ratecentavos), dailyRateCentavos: daily, amountCentavos: Number(l.amountcentavos), projectId: l.projectid, projectName: l.projectname, workDate: l.workdate };
    });
    const slip = {
      payslipId: s.payslipid, worker: { workerId: s.workerid, code: s.workercode, fullName: s.fullname, position: s.position },
      caBalanceAfterCentavos: s.cabalanceaftercentavos === null ? null : Number(s.cabalanceaftercentavos),
      grossCentavos: Number(s.grosscentavos), deductionsCentavos: Number(s.deductionscentavos), netCentavos: Number(s.netcentavos), lines: ls,
      site: siteBy.get(s.workerid) || { projectId: null, name: "No site" },
      sites: [...new Set(ls.filter((l) => l.projectName && ["regular", "ot", "weekly"].includes(l.kind)).map((l) => l.projectName))],
    };
    return slip;
  });
  return { run: { runId: run.runid, status: run.status, payGroup: run.paygroup, startDate: run.startdate, endDate: run.enddate, payday: run.payday, weekNumber }, slips: out };
}

module.exports = {
  COMPANY, DENOMINATIONS, splitDenominations, denominationTotal, siteOf, cashSummary, receivedRows, receivedCheck, periodText, amount, php,
  payslipsDoc, workerPayslipDoc, receivedSheetDoc, cashSummaryDoc, loadRunData, renderPdf,
};
