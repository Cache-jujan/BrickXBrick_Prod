// W5: reads the client's payroll masterfile (.xlsx) into proposed worker rows. Nothing is written here.
//
// Only four sheets are read, each at the header row named in inputs/masterfile-headers.md; every other sheet is
// ignored. A sheet whose header row does not carry the expected headers is skipped and reported, never guessed.
//   PAYROLL - SITE NEW   header row 6; stop at the first empty Names cell. Names, Position, Location, Daily Rate.
//   Payroll-Office       header row 9; several 14-column period blocks side by side: the rightmost one is read.
//   Payroll-OJT          header row 9; the rightmost block (one period).
//   Immersion Allowance  weekly blocks stacked down the sheet, each opened by a "Week#N" row, header on the next
//                        row; the last block is read. Weekly Allowance is the pay.
// A site row whose Location is "X" with a Daily Rate of 0 is a flat-weekly-pay person: imported as a flagged row
// with no rate (HR sets it by hand, as flat weekly pay).
//
// parseMasterfileRows() is pure (rows in, proposed workers out) so it is tested without a file.
// parseMasterfileWorkbook() reads cell values only; formulas are never run, and the file is never stored.
const { assertZipIsReasonable, assertNoActiveContent } = require("./zipGuard");
const { stripHidden } = require("./inputRules");
const { plainCell, normLabel } = require("./bomImport");
const { centavosToPesos } = require("./workforceRules");

const MAX_ROWS = 500;
const MAX_SHEETS = 40;
const BLOCK_WIDTH = 14;

// The sheets to read. `header` is the 1-based header row (immersion finds its own); `fields` maps the header text
// (letters only, upper case, so "Total Pay " and "total pay" match) to the field it fills.
const SHEET_SPECS = [
  { name: "payroll - site new", payGroup: "site", layout: "site", header: 6, fields: { NAMES: "name", POSITION: "position", LOCATION: "site", DAILYRATE: "rate" } },
  { name: "payroll-office", payGroup: "office", layout: "blocks", header: 9, fields: { NAME: "name", POSITION: "position", DAILYRATE: "rate" } },
  { name: "payroll-ojt", payGroup: "ojt", layout: "blocks", header: 9, fields: { NAME: "name", POSITION: "position", DAILYRATE: "rate" } },
  { name: "immersion allowance", payGroup: "immersion", layout: "weeks", fields: { NAME: "name", WEEKLYALLOWANCE: "allowance" } },
];

const specFor = (sheetName) => SHEET_SPECS.find((sp) => sp.name === String(sheetName || "").trim().toLowerCase().replace(/\s+/g, " "));

const TOTAL_WORDS = /^(grand\s*)?(sub)?total/i;

function badRequest(message) {
  return Object.assign(new Error(message), { status: 400 });
}

function payGroupForSheet(sheetName) {
  return specFor(sheetName)?.payGroup || null;
}

function cleanText(cell) {
  if (cell === null || cell === undefined) return null;
  const v = typeof cell === "object" && "v" in cell ? cell.v : cell;
  if (v === null || v === undefined) return null;
  const s = stripHidden(String(v)).replace(/\s+/g, " ").trim();
  return s.length ? s : null;
}

/** An amount cell -> pesos as text with at most 2 decimals ("650", "650.50"), or null when it is not a usable amount. */
function pesosFromCell(cell) {
  if (cell === null || cell === undefined) return null;
  const v = typeof cell === "object" && "v" in cell ? cell.v : cell;
  if (v === null || v === undefined || v === "") return null;
  let centavos;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return null;
    centavos = Math.round(v * 100); // only a typed-in amount is turned into whole centavos here; no pay is computed
  } else {
    const s = String(v).replace(/[₱\s,]|php|p(?=\d)/gi, "");
    const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(s);
    if (!m) return null;
    centavos = Number(m[1]) * 100 + Number((m[2] || "").padEnd(2, "0"));
  }
  if (!Number.isInteger(centavos) || centavos <= 0) return null;
  const text = centavosToPesos(centavos);
  return text.endsWith(".00") ? text.slice(0, -3) : text;
}

// Header cells of one row -> { field: column }, reading only columns from..from+width-1.
function headerMap(cells, fields, from = 0, width = Infinity) {
  const map = {};
  (cells || []).forEach((cell, col) => {
    if (col < from || col >= from + width) return;
    const field = fields[normLabel(cleanText(cell) || "")];
    if (field && map[field] === undefined) map[field] = col;
  });
  return map;
}

const isZero = (cell) => {
  const v = cell && typeof cell === "object" && "v" in cell ? cell.v : cell;
  return v !== null && v !== undefined && v !== "" && Number(String(v).replace(/[₱\s,]/g, "")) === 0;
};

function readWorker(spec, sheetName, r, cells, map) {
  const name = cleanText(cells?.[map.name]);
  if (!name || TOTAL_WORDS.test(name)) return null;
  const weekly = spec.payGroup === "immersion";
  const amount = pesosFromCell(cells[weekly ? map.allowance : map.rate]);
  const out = {
    sourceSheet: sheetName,
    sourceRow: r,
    name: name.slice(0, 150),
    nickname: null,
    position: map.position !== undefined ? (cleanText(cells[map.position]) || "").slice(0, 80) || null : null,
    payGroup: spec.payGroup,
    site: map.site !== undefined ? cleanText(cells[map.site]) : null,
  };
  if (weekly) out.weeklyAllowance = amount;
  else {
    out.dailyRate = amount;
    // Location "X" with a Daily Rate of 0 marks a person paid a flat amount every week.
    if (spec.payGroup === "site" && !amount && isZero(cells[map.rate]) && (out.site || "").toUpperCase() === "X") {
      out.flatWeekly = true;
      out.site = null;
    }
  }
  return out;
}

const skipped = (sheetName, reason) => ({ sheetName, skipped: true, reason, workers: [] });

/**
 * rows: array indexed by Excel row number (1-based, holes allowed), each an array indexed by column of plain cells.
 * Returns { sheetName, skipped, reason?, workers: [{ sourceSheet, sourceRow, name, position, payGroup, site,
 *   dailyRate | weeklyAllowance, flatWeekly? }] }.
 */
function parseMasterfileRows(sheetName, rows) {
  const spec = specFor(sheetName);
  if (!spec) return skipped(sheetName, "Not one of the sheets the import reads.");
  const workers = [];

  if (spec.layout === "weeks") {
    let weekRow = -1;
    rows.forEach((cells, r) => {
      const first = (cells || []).map(cleanText).find(Boolean);
      if (first && /^week\s*#?\s*\d+/i.test(first)) weekRow = r;
    });
    if (weekRow < 0) return skipped(sheetName, "No Week#N block was found.");
    const map = headerMap(rows[weekRow + 1], spec.fields);
    if (map.name === undefined || map.allowance === undefined) return skipped(sheetName, "The row under the last Week# row is not the expected header (Name, Weekly Allowance).");
    for (let r = weekRow + 2; r < rows.length; r += 1) {
      const w = readWorker(spec, sheetName, r, rows[r], map);
      if (w) workers.push(w);
    }
    return { sheetName, skipped: false, workers };
  }

  const headerCells = rows[spec.header];
  let map;
  if (spec.layout === "blocks") {
    // The rightmost block: the last column whose header is "Name", read across one block's width.
    let start = -1;
    (headerCells || []).forEach((cell, col) => { if (normLabel(cleanText(cell) || "") === "NAME") start = col; });
    map = start >= 0 ? headerMap(headerCells, spec.fields, start, BLOCK_WIDTH) : {};
  } else {
    map = headerMap(headerCells, spec.fields);
  }
  if (map.name === undefined || map.rate === undefined) {
    return skipped(sheetName, `Row ${spec.header} is not the expected header row (Name and Daily Rate).`);
  }
  for (let r = spec.header + 1; r < rows.length; r += 1) {
    const cells = rows[r];
    const empty = !cleanText(cells?.[map.name]);
    if (empty && spec.layout === "site") break; // the site sheet ends at the first empty Names cell
    const w = empty ? null : readWorker(spec, sheetName, r, cells, map);
    if (w) workers.push(w);
  }
  return { sheetName, skipped: false, workers };
}

async function parseMasterfileWorkbook(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    throw badRequest("The file is not a valid .xlsx workbook.");
  }
  assertZipIsReasonable(buffer);
  assertNoActiveContent(buffer);
  const ExcelJS = require("exceljs");
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer);
  } catch {
    throw badRequest("The file could not be read as an Excel (.xlsx) workbook.");
  }
  if (workbook.worksheets.length > MAX_SHEETS) throw badRequest(`The workbook has more than ${MAX_SHEETS} sheets.`);

  const workers = [];
  const sheets = [];
  for (const sheet of workbook.worksheets) {
    if (sheet.state && sheet.state !== "visible") continue; // hidden sheets are not part of what HR sees in Excel
    if (!specFor(sheet.name)) continue; // every other sheet is ignored
    const rows = [];
    sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (rowNumber > 2000) return;
      const cells = [];
      row.eachCell({ includeEmpty: false }, (c, colNumber) => {
        if (c.isMerged && c.master && c.master.address !== c.address) return;
        cells[colNumber] = plainCell(c.value);
      });
      rows[rowNumber] = cells;
    });
    const parsed = parseMasterfileRows(sheet.name, rows);
    sheets.push({ name: sheet.name, skipped: parsed.skipped, reason: parsed.reason || null, count: parsed.workers.length });
    workers.push(...parsed.workers);
    if (workers.length > MAX_ROWS) throw badRequest(`The file has more than ${MAX_ROWS} workers. Split it and import in parts.`);
  }
  if (workers.length === 0) {
    throw badRequest("No workers were found. The workbook needs the sheets PAYROLL - SITE NEW, Payroll-Office, Payroll-OJT or Immersion Allowance with their header rows.");
  }
  return { sheets, workers };
}

module.exports = { parseMasterfileRows, parseMasterfileWorkbook, payGroupForSheet, pesosFromCell, MAX_ROWS };
