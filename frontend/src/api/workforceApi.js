import { apiClient } from "./client";

// Every call to /api/workforce (W2). Money is sent as typed pesos text ("650" or "650.50") and comes back as
// text too; the server turns it into whole centavos.

// GET /api/workforce/workers?search&status&payGroup&projectId&limit&offset -> { total, workers: [...] }
export async function listWorkers(params = {}) {
  const { data } = await apiClient.get("/api/workforce/workers", { params });
  return data;
}

// GET /api/workforce/workers/:id -> person with stints, rates, assignments
export async function getWorker(id) {
  const { data } = await apiClient.get(`/api/workforce/workers/${id}`);
  return data;
}

// GET /api/workforce/projects -> { projects: [{ projectId, name, status }] } open projects, names only
export async function listOpenProjects() {
  const { data } = await apiClient.get("/api/workforce/projects");
  return data.projects || [];
}

// POST /api/workforce/workers/similar -> { similar: [{ workerId, workerCode, fullName, nickname, status, score }] }
export async function findSimilarWorkers(name) {
  const { data } = await apiClient.post("/api/workforce/workers/similar", { name });
  return data.similar || [];
}

// POST /api/workforce/workers: hire. -> { workerId, workerCode }
export async function hireWorker(body) {
  const { data } = await apiClient.post("/api/workforce/workers", body);
  return data;
}

export async function rehireWorker(id, body) {
  const { data } = await apiClient.post(`/api/workforce/workers/${id}/rehire`, body);
  return data;
}

export async function transferWorker(id, body) {
  const { data } = await apiClient.post(`/api/workforce/workers/${id}/transfer`, body);
  return data;
}

export async function separateWorker(id, body) {
  const { data } = await apiClient.post(`/api/workforce/workers/${id}/separate`, body);
  return data;
}

// POST /api/workforce/workers/:id/rates, body { amount, effectiveDate, reason } -> { backdated, ... }
export async function changeWorkerRate(id, body) {
  const { data } = await apiClient.post(`/api/workforce/workers/${id}/rates`, body);
  return data;
}

// POST /api/workforce/import/preview (multipart "file", .xlsx) -> { sheets, rows: [{ ..., rate, projectId, flags, similarExisting }], projects }
// The file is read in memory on the server and never stored.
export async function previewMasterfile(file) {
  const form = new FormData();
  form.append("file", file);
  const { data } = await apiClient.post("/api/workforce/import/preview", form, { headers: { "Content-Type": "multipart/form-data" } });
  return data;
}

// POST /api/workforce/import/commit, body { rows: [{ name, nickname, position, payGroup, projectId, rate, startDate, allowDuplicate }] }
// -> { imported, workers }, or 422 { error, rowErrors: [{ row, field, message }] } with nothing imported.
export async function commitMasterfile(rows) {
  const { data } = await apiClient.post("/api/workforce/import/commit", { rows });
  return data;
}
