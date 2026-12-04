import { apiClient } from "./client";

// Site visits (the crew sheet + the progress check-in), as the Project Manager, General Manager and HR read them.
// Hours only: nothing here carries a rate or an amount of money. The Site Manager records visits on the phone.

// GET /api/visits/grid?weekStart=YYYY-MM-DD   (any date in the week; the server moves it to the Monday)
// -> { weekStart, weekEnd, days: [7 dates], projects: [{ projectId, name, status, cells: { [date]: [{ sheetId, visit, flags, reviewLines, clockSuspect, decision }] } }] }
export async function getVisitGrid(weekStart) {
  const { data } = await apiClient.get("/api/visits/grid", { params: weekStart ? { weekStart } : {} });
  return data;
}

// GET /api/visits/project/:projectId?from=&to=
// -> { from, to, sheets: [{ sheetId, visit, workDate, capturedAt, submittedAt, recordedByName, clockSuspect, syncDelayMinutes,
//      flags, checkin, photos: [{ photoId, url, capturedAt, workerIds }], review, lines: [{ workerId, workerCode, fullName, present,
//      regularHours, otHours, lateMinutes, notAssignedHere, noOtPhoto, status, reviewReason }] }] }
export async function getProjectVisits(projectId, { from, to } = {}) {
  const params = {};
  if (from) params.from = from;
  if (to) params.to = to;
  const { data } = await apiClient.get(`/api/visits/project/${projectId}`, { params });
  return data;
}

// GET /api/visits/project/:projectId/crew -> { crew: [{ workerId, workerCode, fullName, nickname, position, payGroup, since }] }
export async function getProjectCrew(projectId) {
  const { data } = await apiClient.get(`/api/visits/project/${projectId}/crew`);
  return data;
}

// PATCH /api/visits/:sheetId/review   (Project Manager of the project only). A Flag needs a comment.
export async function reviewVisit(sheetId, { decision, comment }) {
  const { data } = await apiClient.patch(`/api/visits/${sheetId}/review`, { decision, comment });
  return data;
}
