// laborCost.js: X1. Labor cost per project from released payroll.
//   GET  /api/labor-cost?from=YYYY-MM-DD&to=YYYY-MM-DD   GM: every project (+ unallocated); PM: own projects only
//   POST /api/labor-cost/pdf { from, to }                  the same figures as a PDF
const express = require("express");
const { query } = require("../lib/db");
const { requireAuth } = require("../middleware/auth");
const { requireRole } = require("../middleware/requireRole");
const { laborCost } = require("../lib/laborCost");
const { renderPdf, formatPhp } = require("../lib/reportPdf");

const GM = "General Manager";
const PM = "Project Manager";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const router = express.Router();
router.use(requireAuth);
router.use(requireRole(GM, PM));

const pesos = (centavos) => (centavos === null ? null : (centavos / 100).toFixed(2));

function range(src) {
  const { from, to } = src || {};
  const ok = (d) => typeof d === "string" && DATE_RE.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`));
  if (!ok(from) || !ok(to) || from > to) {
    const e = new Error("Give a valid from and to date (YYYY-MM-DD), from not after to.");
    e.status = 400;
    throw e;
  }
  if (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) > 366 * 86400000) {
    const e = new Error("A labor cost report covers at most a year.");
    e.status = 400;
    throw e;
  }
  return { from, to };
}

async function load(req, src) {
  const { from, to } = range(src);
  let projectIds;
  if (req.user.role === PM) projectIds = (await query("SELECT projectId FROM projects WHERE projectManagerId = $1", [req.user.id])).rows.map((r) => r.projectid);
  const r = await laborCost({ query }, { projectIds, from, to });
  return {
    from, to,
    projects: r.projects.map((p) => ({
      projectId: p.projectId, name: p.name, actual: pesos(p.actualCentavos), planned: pesos(p.plannedCentavos),
      difference: p.plannedCentavos === null ? null : pesos(p.actualCentavos - p.plannedCentavos),
      weeks: p.weeks.map((w) => ({ weekStart: w.weekStart, amount: pesos(w.centavos) })),
    })),
    unallocated: req.user.role === PM ? null : pesos(r.unallocatedCentavos),
    total: pesos(req.user.role === PM ? r.projects.reduce((n, p) => n + p.actualCentavos, 0) : r.totalCentavos),
  };
}

router.get("/", async (req, res, next) => {
  try { res.json(await load(req, req.query)); } catch (e) { next(e); }
});

router.post("/pdf", async (req, res, next) => {
  try {
    const d = await load(req, req.body);
    const num = { alignment: "right" };
    const body = [[{ text: "Project", bold: true }, { text: "Planned (BOM)", bold: true, ...num }, { text: "Actual payroll", bold: true, ...num }, { text: "Difference", bold: true, ...num }]];
    for (const p of d.projects) body.push([p.name, { text: p.planned === null ? "n/a" : formatPhp(p.planned), ...num }, { text: formatPhp(p.actual), ...num }, { text: p.difference === null ? "n/a" : formatPhp(p.difference), ...num }]);
    if (d.unallocated !== null) body.push(["Unallocated (no project)", "", { text: formatPhp(d.unallocated), ...num }, ""]);
    body.push([{ text: "Total", bold: true }, "", { text: formatPhp(d.total), bold: true, ...num }, ""]);
    const pdf = await renderPdf({
      pageSize: "A4", defaultStyle: { font: "Helvetica", fontSize: 10 }, pageMargins: [40, 40, 40, 40],
      content: [
        { text: "Labor cost per project", fontSize: 16, bold: true },
        { text: `Released payroll, pay periods ending ${d.from} to ${d.to}`, margin: [0, 4, 0, 12] },
        { table: { headerRows: 1, widths: ["*", "auto", "auto", "auto"], body }, layout: "lightHorizontalLines" },
        { text: "Planned labor comes from the approved bill of materials. Actual is the sum of earning lines on released or paid payslips.", margin: [0, 12, 0, 0], italics: true, fontSize: 8 },
      ],
    });
    res.set({ "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="jjcr-labor-cost-${d.from}-to-${d.to}.pdf"`, "Access-Control-Expose-Headers": "Content-Disposition" });
    res.send(pdf);
  } catch (e) { next(e); }
});

module.exports = router;
