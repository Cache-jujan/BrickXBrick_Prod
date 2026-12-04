import { apiClient } from "./client";

// Every call to /api/disputes (D1, D2). Money is pesos text. A Project Manager gets only the disputes of their projects.

// GET /api/disputes?state=&type=&overdue=1 -> { dueDays, disputes: [{ disputeId, workerId, workerName, type, state, workDate, projectName, claim, ageDays, overdue, claimedAmount? ... }] }
export async function listDisputes(filters = {}) {
  const params = {};
  if (filters.state) params.state = filters.state;
  if (filters.type) params.type = filters.type;
  if (filters.overdue) params.overdue = "1";
  const { data } = await apiClient.get("/api/disputes", { params });
  return data;
}

// GET /api/disputes/worker/:workerId -> { dueDays, disputes }
export async function listWorkerDisputes(workerId) {
  const { data } = await apiClient.get(`/api/disputes/worker/${workerId}`);
  return data;
}

// GET /api/disputes/:id -> the summary plus { events: [{ from, to, comment, at, actorName }], original: { line, photos, claimPhotoUrl, correction, payslipLines, caBalance } }
export async function getDispute(id) {
  const { data } = await apiClient.get(`/api/disputes/${id}`);
  return data;
}

// POST /api/disputes/:id/estimate { deltaRegularHours, deltaOtHours, deltaLateMinutes | amount, refund } -> { kind, amount, refund? }
export async function estimateDispute(id, body) {
  const { data } = await apiClient.post(`/api/disputes/${id}/estimate`, body);
  return data;
}

// POST /api/disputes/:id/transition { toState, comment, confirms?, correction? } -> the dispute summary
export async function transitionDispute(id, body) {
  const { data } = await apiClient.post(`/api/disputes/${id}/transition`, body);
  return data;
}
