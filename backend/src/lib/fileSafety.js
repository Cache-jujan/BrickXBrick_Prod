// fileSafety.js: the one gate every uploaded photo, receipt and document passes through.
//
// Why: the browser's file type and the file extension are only claims, and magic bytes alone
// (first 4 bytes) do not stop a file that starts like a JPEG or PDF but carries something else
// behind it. This module looks at the real structure of the file:
//
//   JPEG / PNG / WebP  The file is walked segment by segment (chunk by chunk). Anything after the
//                      end of the image is cut off, and comment / text / unknown metadata blocks are
//                      dropped, so a payload hidden behind or inside the picture is not stored.
//                      A file that is not a well-formed image is refused.
//   PDF                Must start with %PDF- at byte 0, be readable, not password protected, and
//                      hold no active content: JavaScript, actions that run a program or open
//                      another file (Launch, GoToR), embedded files, forms that submit data, rich media. The check reads
//                      the PDF's parsed objects (including ones packed inside object streams) and
//                      also scans the plain text of the file for the same names.
//
// inspectUpload() returns the bytes to STORE. Callers store those bytes, not the original upload,
// and take the content type from the result, never from the browser.
//
// Office files (.xlsx / .docx) are handled by lib/zipGuard.js (macros, embedded objects, links).

const { PDFDocument, PDFDict, PDFStream, PDFArray, PDFName, PDFRef } = require("pdf-lib");

const MAX_PDF_PAGES = 100;
const MAX_PDF_OBJECTS = 200000;

function refuse(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

const NOT_A_PICTURE = "That file is not a valid image. Upload a normal JPEG, PNG or WebP photo.";

// ---------------------------------------------------------------------------------------------
// What the bytes really are
// ---------------------------------------------------------------------------------------------

/** "image/jpeg" | "image/png" | "image/webp" | "application/pdf" | null, from the first bytes only. */
function sniffType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buffer.length >= 12 && buffer.toString("latin1", 0, 4) === "RIFF" && buffer.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  if (/^%PDF-[12]\.\d/.test(buffer.toString("latin1", 0, 8))) return "application/pdf";
  return null;
}

// ---------------------------------------------------------------------------------------------
// JPEG
// ---------------------------------------------------------------------------------------------

const JPEG_KEEP_APP = [
  { marker: 0xe0, test: () => true }, // JFIF
  { marker: 0xe1, test: (d) => d.toString("latin1", 0, 6) === "Exif\0\0" }, // Exif (orientation); XMP is dropped
  { marker: 0xe2, test: (d) => d.toString("latin1", 0, 11) === "ICC_PROFILE" }, // colour profile
  { marker: 0xee, test: (d) => d.toString("latin1", 0, 5) === "Adobe" }, // Adobe colour transform
];

function sanitizeJpeg(buf) {
  const out = [Buffer.from([0xff, 0xd8])];
  let pos = 2;
  let sawFrame = false;
  let sawScan = false;
  let finished = false;

  while (pos < buf.length && !finished) {
    if (buf[pos] !== 0xff) throw refuse(NOT_A_PICTURE);
    while (buf[pos] === 0xff) pos += 1; // fill bytes
    const marker = buf[pos];
    pos += 1;
    if (marker === undefined || marker === 0x00) throw refuse(NOT_A_PICTURE);

    if (marker === 0xd9) {
      if (!sawScan) throw refuse(NOT_A_PICTURE);
      out.push(Buffer.from([0xff, 0xd9]));
      finished = true;
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue; // standalone markers

    if (pos + 2 > buf.length) throw refuse(NOT_A_PICTURE);
    const length = buf.readUInt16BE(pos);
    if (length < 2 || pos + length > buf.length) throw refuse(NOT_A_PICTURE);
    const data = buf.subarray(pos + 2, pos + length);
    const segment = buf.subarray(pos - 2, pos + length);
    pos += length;

    const isApp = marker >= 0xe0 && marker <= 0xef;
    if (marker === 0xfe) continue; // comment: dropped
    if (isApp) {
      const keep = JPEG_KEEP_APP.find((rule) => rule.marker === marker);
      if (keep && keep.test(data)) out.push(segment);
      continue;
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) sawFrame = true;
    out.push(segment);

    if (marker === 0xda) {
      // Start of scan: compressed picture data runs until the next real marker.
      if (!sawFrame) throw refuse(NOT_A_PICTURE);
      sawScan = true;
      const start = pos;
      while (pos < buf.length) {
        if (buf[pos] === 0xff) {
          const next = buf[pos + 1];
          if (next === undefined) break;
          if (next === 0x00 || (next >= 0xd0 && next <= 0xd7) || next === 0xff) {
            pos += next === 0xff ? 1 : 2;
            continue;
          }
          break; // a real marker: the scan is over
        }
        pos += 1;
      }
      out.push(buf.subarray(start, pos));
    }
  }
  if (!finished || !sawFrame || !sawScan) throw refuse(NOT_A_PICTURE);
  return Buffer.concat(out);
}

// ---------------------------------------------------------------------------------------------
// PNG
// ---------------------------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const PNG_CRITICAL = new Set(["IHDR", "PLTE", "IDAT", "IEND"]);
const PNG_KEEP = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "sBIT", "pHYs", "bKGD"]);

function sanitizePng(buf) {
  const out = [buf.subarray(0, 8)];
  let pos = 8;
  let first = true;
  let sawData = false;
  let finished = false;

  while (pos + 12 <= buf.length && !finished) {
    const length = buf.readUInt32BE(pos);
    const type = buf.toString("latin1", pos + 4, pos + 8);
    const end = pos + 12 + length;
    if (length > 0x7fffffff || end > buf.length || !/^[A-Za-z]{4}$/.test(type)) throw refuse(NOT_A_PICTURE);
    if (first && (type !== "IHDR" || length !== 13)) throw refuse(NOT_A_PICTURE);
    first = false;

    const stored = buf.readUInt32BE(end - 4);
    if (crc32(buf.subarray(pos + 4, end - 4)) !== stored) throw refuse(NOT_A_PICTURE);

    const critical = type[0] === type[0].toUpperCase();
    if (critical && !PNG_CRITICAL.has(type)) throw refuse(NOT_A_PICTURE); // unknown critical chunk
    if (type === "IDAT") sawData = true;
    if (PNG_KEEP.has(type)) out.push(buf.subarray(pos, end));
    if (type === "IEND") finished = true;
    pos = end;
  }
  if (!finished || !sawData) throw refuse(NOT_A_PICTURE);
  return Buffer.concat(out);
}

// ---------------------------------------------------------------------------------------------
// WebP
// ---------------------------------------------------------------------------------------------

function sanitizeWebp(buf) {
  const total = buf.readUInt32LE(4) + 8;
  if (total < 20 || total > buf.length) throw refuse(NOT_A_PICTURE);
  const body = buf.subarray(0, total);
  let pos = 12;
  let sawImage = false;
  while (pos + 8 <= body.length) {
    const type = body.toString("latin1", pos, pos + 4);
    const size = body.readUInt32LE(pos + 4);
    const next = pos + 8 + size + (size % 2);
    if (pos + 8 + size > body.length) throw refuse(NOT_A_PICTURE);
    if (pos === 12 && !["VP8 ", "VP8L", "VP8X"].includes(type)) throw refuse(NOT_A_PICTURE);
    if (type === "VP8 " || type === "VP8L" || type === "ANMF") sawImage = true;
    pos = next;
  }
  if (!sawImage) throw refuse(NOT_A_PICTURE);
  return body; // bytes after the RIFF length are cut off
}

// ---------------------------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------------------------

// Names that make a PDF run code, reach out or hide another file. /OpenAction and /AA are only
// containers: many ordinary PDFs use /OpenAction to open on page 1, so what counts is the action
// inside (its /S type and any /JS), which the walk below checks.
const PDF_BANNED_KEYS = new Set([
  "JS", "JavaScript", "Launch", "EmbeddedFile", "EmbeddedFiles", "RichMedia",
  "RichMediaContent", "XFA", "ImportData", "SubmitForm", "GoToR", "GoToE", "Rendition", "Movie", "AF",
]);
const PDF_BANNED_ACTIONS = new Set(["JavaScript", "Launch", "GoToR", "GoToE", "SubmitForm", "ImportData", "Rendition", "Movie", "Sound"]);
const PDF_BANNED_TYPES = new Set(["EmbeddedFile", "Filespec"]);
const PDF_BANNED_SUBTYPES = new Set(["FileAttachment", "RichMedia", "Movie", "Sound", "Screen", "3D"]);
const PDF_ACTIVE_MESSAGE =
  "This PDF contains scripts, embedded files or auto-run actions, so it was not accepted. Save it again as a plain PDF (for example, Print to PDF) or upload a photo instead.";

const nameOf = (value) => (value instanceof PDFName ? value.asString().replace(/^\//, "") : null);

function dictOf(object) {
  if (object instanceof PDFStream) return object.dict;
  if (object instanceof PDFDict) return object;
  return null;
}

function dictHasActiveContent(dict) {
  for (const key of dict.keys()) {
    if (PDF_BANNED_KEYS.has(nameOf(key))) return true;
  }
  const get = (k) => nameOf(dict.get(PDFName.of(k)));
  if (PDF_BANNED_ACTIONS.has(get("S"))) return true;
  if (PDF_BANNED_TYPES.has(get("Type"))) return true;
  if (PDF_BANNED_SUBTYPES.has(get("Subtype"))) return true;
  return false;
}

// The same names, found in the readable text of the file (stream bodies are binary and skipped).
// Names may be written with #xx escapes (/Java#53cript), so those are decoded first.
function rawTextHasActiveContent(buffer) {
  const text = buffer
    .toString("latin1")
    .replace(/(?<!end)stream\r?\n[\s\S]*?endstream/g, "stream endstream")
    .replace(/#([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  return /\/(JavaScript|JS|Launch|EmbeddedFiles?|RichMedia|SubmitForm|ImportData|GoToR|XFA)(?![A-Za-z0-9])/.test(text);
}

async function inspectPdf(buffer) {
  if (!/^%PDF-[12]\.\d/.test(buffer.toString("latin1", 0, 8))) throw refuse("That file is not a valid PDF.");
  if (!buffer.subarray(Math.max(0, buffer.length - 2048)).includes("%%EOF")) throw refuse("That PDF is incomplete or damaged.");
  if (rawTextHasActiveContent(buffer)) throw refuse(PDF_ACTIVE_MESSAGE);

  let doc;
  try {
    doc = await PDFDocument.load(buffer, { updateMetadata: false, throwOnInvalidObject: true });
  } catch (err) {
    if (/encrypted/i.test(err && err.message)) {
      throw refuse("This PDF is password-protected. Remove the password, or upload a photo instead.");
    }
    throw refuse("That PDF can't be read. Try another file, or upload a photo.");
  }
  const pages = doc.getPageCount();
  if (pages < 1) throw refuse("That PDF has no pages.");
  if (pages > MAX_PDF_PAGES) throw refuse(`That PDF has too many pages (limit ${MAX_PDF_PAGES}).`);

  // Look at every parsed object, including the ones stored inside compressed object streams.
  let seen = 0;
  const pending = [];
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    seen += 1;
    if (seen > MAX_PDF_OBJECTS) throw refuse("That PDF is too complex.");
    pending.push(object);
    while (pending.length) {
      const current = pending.pop();
      const dict = dictOf(current);
      if (dict) {
        if (dictHasActiveContent(dict)) throw refuse(PDF_ACTIVE_MESSAGE);
        for (const value of dict.values()) if (!(value instanceof PDFRef)) pending.push(value);
      } else if (current instanceof PDFArray) {
        for (let i = 0; i < current.size(); i += 1) {
          const item = current.get(i);
          if (!(item instanceof PDFRef)) pending.push(item);
        }
      }
    }
  }
  return { pages };
}

// ---------------------------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------------------------

const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf" };
const NAME = { "image/jpeg": "JPEG", "image/png": "PNG", "image/webp": "WebP", "application/pdf": "PDF" };

/**
 * Check one uploaded file and return what should be stored.
 *   buffer     the uploaded bytes
 *   declared   the type the browser claimed (must agree with the bytes)
 *   allowed    the content types this route accepts, e.g. ["image/jpeg", "image/png"]
 * Resolves { buffer, mimetype, ext, pages? }. Throws a 400 with a message the user can act on.
 */
async function inspectUpload(buffer, declared, allowed) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw refuse("That file is empty.");
  const real = sniffType(buffer);
  const claimed = declared === "image/jpg" ? "image/jpeg" : declared;
  if (!real || !allowed.includes(real) || (claimed && claimed !== "application/octet-stream" && claimed !== real)) {
    const names = allowed.map((t) => NAME[t]);
    const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}` : names[0];
    throw refuse(`That file is not a real ${list} file.`);
  }
  if (real === "application/pdf") {
    const { pages } = await inspectPdf(buffer);
    return { buffer, mimetype: real, ext: EXT[real], pages };
  }
  const clean = real === "image/jpeg" ? sanitizeJpeg(buffer) : real === "image/png" ? sanitizePng(buffer) : sanitizeWebp(buffer);
  return { buffer: clean, mimetype: real, ext: EXT[real] };
}

const TEXT_TYPES = ["text/csv", "text/plain", "application/vnd.ms-excel", "application/csv", "application/octet-stream", ""];

/**
 * A plain-text upload (a .csv). The bytes must really be UTF-8 text: no picture, PDF or Office file renamed to .csv, no NUL bytes,
 * no invalid UTF-8. Resolves { text } (a leading byte order mark removed). Throws a 400 with a message the user can act on.
 */
function inspectTextUpload(buffer, declared, { maxBytes = 2 * 1024 * 1024 } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw refuse("That file is empty.");
  if (buffer.length > maxBytes) throw refuse(`That file is larger than ${Math.round(maxBytes / 1024 / 1024)} MB.`);
  if (!TEXT_TYPES.includes(String(declared || "").toLowerCase())) throw refuse("Upload a .csv text file.");
  if (sniffType(buffer) || buffer.subarray(0, 4).toString("latin1") === "PK\u0003\u0004" || buffer.includes(0)) {
    throw refuse("That file is not a plain .csv text file.");
  }
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    throw refuse("That file is not UTF-8 text. Save it as CSV (UTF-8) and upload it again.");
  }
  return { text: text.replace(/^﻿/, "") };
}

module.exports = { inspectUpload, inspectTextUpload, inspectPdf, sniffType, sanitizeJpeg, sanitizePng, sanitizeWebp, MAX_PDF_PAGES };
