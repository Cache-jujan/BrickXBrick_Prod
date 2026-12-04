// W5: reads the payroll masterfile (.xlsx) into proposed worker rows. Nothing is written here.
//
// The client's real sheet layout is not in the repo yet (inputs/masterfile-headers.md is missing), so this
// reads a GENERIC layout: every sheet has a header row with Name, Position, Site and Daily rate columns
// (Nickname and Weekly allowance are optional). The pay group comes from the sheet name: a name with
// "office", "OJT" or "immersion" in it means that group, anything else is a site sheet. When the real headers
// arrive, only HEADER_ALIASES and payGroupForSheet() below need to change.
//
// parseMasterfileRows() is pure (rows in, proposed workers out) so it is tested without a file.
// parseMasterfileWorkbook() reads cell values only; formulas are never run, and the file is never stored.
const { assertZipIsReasonable, assertNoActiveContent } = require("./zipGuard");
const { stripHidden } = require("./inputRules");
const { plainCell, normLabel } = require("./bomImport");
const { centavosToPesos } = require("./workforceRules");

const MAX_ROWS = 500;
const MAX_SHEETS = 12;
const HEADER_SEARCH_ROWS = 15;

// Header text (letters only, upper case) -> the field it fills.
const HEADER_ALIASES = {
  NAME: "name", FULLNAME: "name", WORKER: "name", WORKERNAME: "name", EMPLOYEE: "name", EMPLOYEENAME: "name",
  NICKNAME: "nickname", ALIAS: "nickname",
  POSITION: "position", POST: "position", ROLE: "position", DESIGNATION: "position", TRADE: "position",
  SITE: "site", PROJECT: "site", PROJECTSITE: "site", ASSIGNMENT: "site",
  DAILYRATE: "rate", RATE: "rate", DAILY: "rate", RATEPERDAY: "rate", DAILYWAGE: "rate",
  WEEKLYALLOWANCE: "allowance", ALLOWANCE: "allowance",
};

const TOTAL_WORDS = /^(grand\s*)?(sub)?total/i;

function badRequest(message) {
  return Object.assign(new Error(message), { status: 400 });
}

function payGroupForSheet(sheetName) {
  const n = String(sheetName || "").toLowerCase();
  if (/immersion/.test(n)) return "immersion";
  if (/\bojt\b|on[- ]the[- ]job|trainee/.test(n)) return "ojt";
  if (/office/.test(n)) return "office";
  return "site";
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

function findHeaderRow(rows) {
  const last = Math.min(rows.length - 1, HEADER_SEARCH_ROWS);
  for (let r = 0; r <= last; r += 1) {
    const cells = rows[r];
    if (!cells) continue;
    const map = {};
    cells.forEach((cell, col) => {
      const field = HEADER_ALIASES[normLabel(cleanText(cell) || "")];
      if (field && map[field] === undefined) map[field] = col;
    });
    if (map.name !== undefined && (map.rate !== undefined || map.allowance !== undefined)) return { row: r, map };
  }
  return null;
}

/**
 * rows: array indexed by Excel row number (1-based, holes allowed), each an array indexed by column of plain cells.
 * Returns { rows: [{ sourceSheet, sourceRow, name, nickname, position, payGroup, site, dailyRate | weeklyAllowance }] }.
 */
function parseMasterfileRows(sheetName, rows) {
  const header = findHeaderRow(rows);
  if (!header) {
    return { sheetName, skipped: true, reason: "No header row with a Name and a rate column was found.", workers: [] };
  }
  const payGroup = payGroupForSheet(sheetName);
  const workers = [];
  for (let r = header.row + 1; r < rows.length; r += 1) {
    const cells = rows[r];
    if (!cells) continue;
    const name = cleanText(cells[header.map.name]);
    if (!name || TOTAL_WORDS.test(name)) continue;
    const amount = pesosFromCell(cells[header.map.rate ?? header.map.allowance]);
    const weekly = payGroup === "immersion" || (header.map.rate === undefined && header.map.allowance !== undefined);
    const out = {
      sourceSheet: sheetName,
      sourceRow: r,
      name: name.slice(0, 150),
      nickname: header.map.nickname !== undefined ? (cleanText(cells[header.map.nickname]) || "").slice(0, 60) || null : null,
      position: header.map.position !== undefined ? (cleanText(cells[header.map.position]) || "").slice(0, 80) || null : null,
      payGroup,
      site: header.map.site !== undefined ? cleanText(cells[header.map.site]) : null,
    };
    if (weekly) out.weeklyAllowance = amount;
    else out.dailyRate = amount;
    workers.push(out);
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
    throw badRequest("No workers were found. Each sheet needs a header row with Name and Daily rate (or Weekly allowance) columns.");
  }
  return { sheets, workers };
}

module.exports = { parseMasterfileRows, parseMasterfileWorkbook, payGroupForSheet, pesosFromCell, MAX_ROWS };
