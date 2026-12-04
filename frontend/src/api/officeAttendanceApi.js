import { apiClient } from "./client";

// Every call to /api/office-attendance (O1). Hours, late minutes and overtime only: no money.

// GET /api/office-attendance/grid?from=&to= -> { from, to, workers: [{ workerId, workerCode, fullName, payGroup }],
//   days: [{ workerId, workDate, regularHours, lateMinutes, otHours, status, flags }], punches: [{ workerId, punchAt, punchType, verifyMethod, reason }] }
export async function getOfficeGrid(from, to) {
  const { data } = await apiClient.get("/api/office-attendance/grid", { params: { from, to } });
  return data;
}

const MULTIPART = { headers: { "Content-Type": "multipart/form-data" } };

function fileForm(file) {
  const form = new FormData();
  form.append("file", file);
  return form;
}

// POST /preview (multipart "file") -> { fileName, summary, errors, unknown, days } (nothing is saved)
export async function previewPunchFile(file) {
  const { data } = await apiClient.post("/api/office-attendance/preview", fileForm(file), MULTIPART);
  return data;
}

// POST /commit (multipart "file") -> { importId, saved, duplicates, unknown, days, flaggedDays }
export async function commitPunchFile(file) {
  const { data } = await apiClient.post("/api/office-attendance/commit", fileForm(file), MULTIPART);
  return data;
}

// POST /manual { workerId, punchAt, punchType, reason }
export async function addManualPunch(body) {
  const { data } = await apiClient.post("/api/office-attendance/manual", body);
  return data;
}

// POST /day-status { workerId, workDate, status: "Absent" | "Leave", reason }
export async function markOfficeDay(body) {
  const { data } = await apiClient.post("/api/office-attendance/day-status", body);
  return data;
}
