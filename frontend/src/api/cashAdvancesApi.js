import { apiClient } from "./client";

// Every call to /api/cash-advances (CA2). Money comes back as pesos text ("1234.50").

// GET /pending -> { requests: [{ caId, workerId, workerCode, fullName, projectName, requestedAt, requested, note, requestedByName, balance }] }
export async function listPendingAdvances() {
  const { data } = await apiClient.get("/api/cash-advances/pending");
  return data.requests || [];
}

// GET /to-release -> the same, with approved / installment
export async function listAdvancesToRelease() {
  const { data } = await apiClient.get("/api/cash-advances/to-release");
  return data.requests || [];
}

// GET /balances -> { total, balances: [{ workerId, workerCode, fullName, balance, lastEntryAt }] }
export async function getBalances() {
  const { data } = await apiClient.get("/api/cash-advances/balances");
  return data;
}

// GET /worker/:id/ledger -> { worker, balance, pendingRequests, entries: [{ entryId, kind, amount, balanceAfter, reason, createdAt, fromPayslip }] }
export async function getWorkerLedger(workerId) {
  const { data } = await apiClient.get(`/api/cash-advances/worker/${workerId}/ledger`);
  return data;
}

// POST /:id/approve { amount?, installment? }, POST /:id/reject { reason }
export async function approveAdvance(id, body) {
  const { data } = await apiClient.post(`/api/cash-advances/${id}/approve`, body || {});
  return data;
}
export async function rejectAdvance(id, reason) {
  const { data } = await apiClient.post(`/api/cash-advances/${id}/reject`, { reason });
  return data;
}

// POST /:id/slip-photo (multipart "photo") -> key; POST /:id/release { slipPhotoKey? }
export async function uploadSlipPhoto(id, file) {
  const form = new FormData();
  form.append("photo", file);
  const { data } = await apiClient.post(`/api/cash-advances/${id}/slip-photo`, form);
  return data.slipPhotoKey;
}
export async function releaseAdvance(id, slipPhotoKey) {
  const { data } = await apiClient.post(`/api/cash-advances/${id}/release`, slipPhotoKey ? { slipPhotoKey } : {});
  return data;
}

// GET /opening-balances -> { workers: [{ workerId, workerCode, fullName, status, opening, balance }] }; POST { balances: [{ workerId, amount }] }
export async function getOpeningBalances() {
  const { data } = await apiClient.get("/api/cash-advances/opening-balances");
  return data.workers || [];
}
export async function saveOpeningBalances(balances) {
  const { data } = await apiClient.post("/api/cash-advances/opening-balances", { balances });
  return data;
}

// POST /worker/:id/write-off { amount, reason } (General Manager) -> { balance }
export async function writeOffBalance(workerId, amount, reason) {
  const { data } = await apiClient.post(`/api/cash-advances/worker/${workerId}/write-off`, { amount, reason });
  return data;
}
