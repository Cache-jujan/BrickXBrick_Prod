import { apiClient } from "./client";

// Every call to /api/pay-runs (R2). Money comes back as pesos text ("1234.50"). The Site Manager has no access.
// A Project Manager gets only the lines of their own projects (a "share"), no net pay or deductions.

// GET /api/pay-runs -> { runs: [{ runId, status, payGroup, startDate, endDate, payday, workers, gross, deductions, net, warningCount? | share }] }
export async function listPayRuns() {
  const { data } = await apiClient.get("/api/pay-runs");
  return data.runs || [];
}

// GET /api/pay-runs/:id -> { run, totals, payslips: [{ payslipId, workerId, workerCode, fullName, gross, deductions, net, locked, paidAt,
//   receivedPhotoUrl, lines: [{ lineId, kind, label, qty, unit, rate, amount, amountCentavos, projectId, projectName, workDate, sourceType, sourceIds, reason }] }], warnings }
export async function getPayRun(id) {
  const { data } = await apiClient.get(`/api/pay-runs/${id}`);
  return data;
}

// POST /api/pay-runs/build { payGroup, periodStart } -> the run (a new one, or the Draft / Returned one built again)
export async function buildPayRun(payGroup, periodStart) {
  const { data } = await apiClient.post("/api/pay-runs/build", { payGroup, periodStart });
  return data;
}

// POST /api/pay-runs/:id/lines { payslipId, kind, label, amount, reason } -> the run
export async function addPayRunLine(id, body) {
  const { data } = await apiClient.post(`/api/pay-runs/${id}/lines`, body);
  return data;
}

export async function removePayRunLine(id, lineId) {
  const { data } = await apiClient.delete(`/api/pay-runs/${id}/lines/${lineId}`);
  return data;
}

export async function submitPayRun(id) {
  const { data } = await apiClient.post(`/api/pay-runs/${id}/submit`);
  return data;
}
export async function approvePayRun(id) {
  const { data } = await apiClient.post(`/api/pay-runs/${id}/approve`);
  return data;
}
export async function returnPayRun(id, comment) {
  const { data } = await apiClient.post(`/api/pay-runs/${id}/return`, { comment });
  return data;
}
export async function releasePayRun(id) {
  const { data } = await apiClient.post(`/api/pay-runs/${id}/release`);
  return data;
}
export async function markPayRunPaid(id) {
  const { data } = await apiClient.post(`/api/pay-runs/${id}/paid`);
  return data;
}

// POST /api/pay-runs/payslips/:id/received-photo (multipart "photo") -> { receivedPhotoKey }
export async function uploadReceivedPhoto(payslipId, file) {
  const form = new FormData();
  form.append("photo", file);
  const { data } = await apiClient.post(`/api/pay-runs/payslips/${payslipId}/received-photo`, form);
  return data.receivedPhotoKey;
}

// A file the server builds (the Excel export, the payslip PDFs). It needs the sign-in, so it is fetched and then opened:
// PDFs in a new tab for printing, other files as a download.
export async function openPayRunFile(path, filename, { inline = false } = {}) {
  const { data } = await apiClient.get(`/api/pay-runs${path}`, { responseType: "blob" });
  const url = URL.createObjectURL(data);
  if (inline) {
    window.open(url, "_blank", "noopener");
  } else {
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// POST /api/pay-runs/payslips/:id/paid { receivedPhotoKey? } -> the run
export async function markPayslipPaid(payslipId, receivedPhotoKey) {
  const { data } = await apiClient.post(`/api/pay-runs/payslips/${payslipId}/paid`, receivedPhotoKey ? { receivedPhotoKey } : {});
  return data;
}

// POST /api/pay-runs/final { workerId } -> the final pay run of a separated person (built again while it is a Draft)
export async function buildFinalPay(workerId) {
  const { data } = await apiClient.post("/api/pay-runs/final", { workerId });
  return data;
}

// PATCH /api/pay-runs/:id/week-number { weekNumber } -> the run (HR, Draft only)
export async function setWeekNumber(id, weekNumber) {
  const { data } = await apiClient.patch(`/api/pay-runs/${id}/week-number`, { weekNumber });
  return data;
}
