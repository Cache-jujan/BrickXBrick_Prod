import * as FileSystem from "expo-file-system/legacy";

import { API_URL, authHeaders, getAuthToken } from "../constants/api";
import type { BackendLineItem } from "./expense-types";
import { apiFetch } from "@/lib/http";
import { ensureFreshToken, getSession, handleUnauthorized, setAvatarUrl } from "@/lib/auth";

export type Ticket = {
  ticketid: string;
  projectid: string;
  // Joined by GET /tickets/assigned, so a Purchaser's list does not depend on
  // the Active-only project list to show a name.
  projectname?: string | null;
  submittedby: string;
  tickettype: string;
  requestedbudget?: string | number | null;
  approvedbudget?: string | number | null;
  subject: string;
  description: string | null;
  status: string;
  createdat: string;
  // Procurement fields: present on Material Request / Work Item tickets,
  // used by My Requests and the Fix & Resubmit prefill.
  materialtype?: string | null;
  quantity?: string | number | null;
  unit?: string | null;
  vendorname?: string | null;
  // Optional date the material is needed by (set by the Site Manager, editable by the PM).
  neededby?: string | null;
  bomitemid?: string | null;
  notinbom?: boolean | null;
  notinbomreason?: string | null;
  // Present on a Rejected ticket (GET /tickets/submitted returns t.* +
  // the rejecting user's role), so the Site Manager can see why.
  rejectionreason?: string | null;
  rejectedbyrole?: string | null;
  // Resubmission wiring. resubmittedfromid: this ticket replaces that one.
  // resubmittedbyid: the newer ticket that replaced THIS one (if any), lets
  // My Requests show "Resubmitted ✓" instead of a "Fix & resubmit" button.
  resubmittedfromid?: string | null;
  resubmittedbyid?: string | null;
  // Non-blocking double-capture signal (a ticket CAN have more than one
  // expense): how many non-rejected expenses already exist against it.
  expensecount?: string | number;
  expensetotal?: string | number;
  // Quantity already bought for this request (expenses that are not Rejected).
  expensequantity?: string | number;
};

export type Project = {
  projectid: string;
  name: string;
  budget?: string;
};

// A project as the Site Manager sees it: the same GET /api/projects the pickers use,
// with every status (the server only returns the projects assigned to this person
// and leaves the budget out).
export type SiteProject = {
  projectid: string;
  name: string;
  description?: string | null;
  clientname?: string | null;
  status: string;
  startdate?: string | null;
  constructionstartdate?: string | null;
  enddate?: string | null;
  actualcompletiondate?: string | null;
  // Set once the project went Active; a Cancelled project with it is shown as "Terminated".
  activatedat?: string | null;
  // Set while the project is on hold (Suspended).
  suspensionreason?: string | null;
  cancellationreason?: string | null;
  expectedresumedate?: string | null;
  projecttype?: string | null;
  municipality?: string | null;
  province?: string | null;
  siteaddress?: string | null;
  projectmanagername?: string | null;
  // Average completion of the project's milestones, 0-100 (comes as text).
  progress?: string | number | null;
};

export async function fetchMyProjects(): Promise<SiteProject[]> {
  const res = await apiFetch(`${API_URL}/api/projects`, { headers: authHeaders() });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Failed to load projects (${res.status})`);
  return data;
}

export type ApprovedVendor = {
  vendorID: string;
  vendorName: string;
};

export type AssignedTask = {
  taskid: string;
  milestoneid: string;
  milestonename?: string;
  projectname?: string;
  assignedto: string;
  taskname: string;
  duedate: string;
  status: string;
  completionpercentage: number | string;
  photoevidenceurl?: string | null;
  pendingphotoevidenceurl?: string | null;
  // When the submission now waiting for the PM's review was made, and its note.
  pendingsubmittedat?: string | null;
  pendingnote?: string | null;
  latestreviewstatus?: string | null;
  latestreviewreason?: string | null;
  // Dashboard: project dates, the milestone deadline, and when it was completed.
  projectid?: string;
  // Draft, Active, Suspended, Completed, Cancelled (shown as terminated) or Archived.
  projectstatus?: string | null;
  projectstartdate?: string | null;
  projectenddate?: string | null;
  milestoneduedate?: string | null;
  completedat?: string | null;
  lastupdatedat?: string | null;
};

export async function fetchAssignedTasks(): Promise<AssignedTask[]> {
  const res = await apiFetch(`${API_URL}/api/tasks/assigned`, {
    headers: authHeaders(),
  });

  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    throw new Error(
      data.error || `Failed to load assigned tasks (${res.status})`
    );
  }

  return data;
}

export async function submitTaskProgress(
  taskId: string,
  photo: { uri: string; fileName?: string | null; mimeType?: string | null },
  note: string,
  clientSubmissionId: string
) {
  await ensureFreshToken(); // a token about to end is swapped before the upload starts
  const uploadResult = await FileSystem.uploadAsync(
    `${API_URL}/api/tasks/${taskId}/progress`,
    photo.uri,
    {
      httpMethod: "POST",
      uploadType: FileSystem.FileSystemUploadType.MULTIPART,
      fieldName: "photo",
      mimeType: photo.mimeType || "image/jpeg",
      parameters: {
        clientSubmissionId,
        ...(note.trim() ? { note: note.trim() } : {}),
      },
      headers: {
        Authorization: `Bearer ${getAuthToken()}`,
      },
    }
  );

  if (uploadResult.status === 401) handleUnauthorized();
  const data = JSON.parse(uploadResult.body || "{}");
  if (uploadResult.status < 200 || uploadResult.status >= 300) {
    const error = new Error(data.error || `Failed to submit task progress (${uploadResult.status})`);
    (error as Error & { code?: string }).code = data.details?.code ?? data.code;
    throw error;
  }

  return data;
}

export async function fetchAllAssignedTickets(role: "Purchaser" | "Site Manager"): Promise<Ticket[]> {
  const endpoint = role === "Site Manager" ? "/api/tickets/submitted" : "/api/tickets/assigned";
  const res = await apiFetch(`${API_URL}${endpoint}`, {
    headers: authHeaders(),
  });

  if (!res.ok) {
    throw new Error(`Failed to load tickets (${res.status})`);
  }

  return res.json();
}

// daily progress check-ins (Site Manager)
export type CheckinSlotName = "Morning" | "Midday" | "EndOfDay";
export type CheckinSlot = {
  slot: CheckinSlotName;
  label: string;
  window: string;
  state: "Submitted" | "Open" | "Upcoming" | "Missed";
  checkinId: string | null;
};
export type CheckinsToday = {
  today: string;
  now: string;
  suggestedSlot: CheckinSlotName;
  windows: Record<CheckinSlotName, string>;
  projects: { projectId: string; name: string; slots: CheckinSlot[] }[];
};

// One check-in as the Site Manager sent it, with the Project Manager's review.
export type CheckinDetail = {
  checkinId: string;
  projectId: string;
  projectName: string;
  day: string;
  slot: CheckinSlotName;
  slotLabel: string;
  submittedAt: string;
  siteStatus: string;
  summary: string;
  issues: string | null;
  needsPmAction: boolean;
  onTime: boolean;
  photos: string[];
  tasks: { taskId: string; taskName: string }[];
  review: { decision: "Acknowledged" | "Flagged"; comment: string | null; reviewedAt: string; reviewedByName: string | null } | null;
};

export async function fetchCheckinDetail(checkinId: string): Promise<CheckinDetail> {
  const res = await apiFetch(`${API_URL}/api/checkins/${checkinId}`, { headers: authHeaders() });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Failed to load this check-in (${res.status})`);
  return data;
}

export async function fetchCheckinsToday(): Promise<CheckinsToday> {
  const res = await apiFetch(`${API_URL}/api/checkins/today`, { headers: authHeaders() });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Failed to load check-ins (${res.status})`);
  return data;
}

// ---- Site visits (A4) ----
export type CrewMember = { workerId: string; workerCode: string | null; fullName: string; nickname: string | null; source: "assigned" | "recent" };
export type VisitConfig = { photoLimit: number; regularHours: number; otCapHours: number };
export type VisitLineOut = {
  workerId: string; workerCode: string | null; fullName: string; present: boolean; regularHours: number | null; otHours: number | null;
  lateMinutes: number | null; notAssignedHere: boolean; noOtPhoto: boolean; status: "counted" | "needs_review" | "corrected"; reviewReason: string | null;
};
export type VisitSheet = {
  sheetId: string; projectId: string; projectName: string; visit: "Morning" | "Midday" | "EndOfDay" | "OT"; workDate: string;
  capturedAt: string; submittedAt: string; flags: string[]; review: { decision: string; comment: string | null; reviewedAt: string } | null; lines: VisitLineOut[];
};

async function getJson<T>(path: string, failure: string): Promise<T> {
  const res = await apiFetch(`${API_URL}${path}`, { headers: authHeaders() });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `${failure} (${res.status})`);
  return data;
}
export const fetchCrew = (projectId: string) =>
  getJson<{ crew: CrewMember[] }>(`/api/workforce/crew?projectId=${encodeURIComponent(projectId)}`, "Failed to load the crew");
export const fetchCrewSearch = (projectId: string, q: string) =>
  getJson<{ results: (Omit<CrewMember, "source"> & { source: "other" })[] }>(`/api/workforce/crew/search?projectId=${encodeURIComponent(projectId)}&q=${encodeURIComponent(q)}`, "Search failed");
export const fetchVisitConfig = () => getJson<VisitConfig>("/api/visits/config", "Failed to load the visit settings");
export const fetchVisitsMine = (from?: string, to?: string) =>
  getJson<{ from: string; to: string; sheets: VisitSheet[] }>(`/api/visits/mine${from && to ? `?from=${from}&to=${to}` : ""}`, "Failed to load your visits");

// ---- Manager view (P2): the week grid and a project's visits, hours only ----
export type GridSheet = { sheetId: string; visit: VisitSheet["visit"]; flags: string[]; reviewLines: number; clockSuspect: boolean; decision: string | null };
export type VisitGrid = { weekStart: string; weekEnd: string; days: string[]; projects: { projectId: string; name: string; status: string; cells: Record<string, GridSheet[]> }[] };
export type ManagerVisit = {
  sheetId: string; visit: VisitSheet["visit"]; workDate: string; capturedAt: string; submittedAt: string; recordedByName: string;
  clockSuspect: boolean; syncDelayMinutes: number | null; flags: string[];
  checkin: { siteStatus: string; summary: string; issues: string | null } | null;
  photos: { photoId: string; url: string; capturedAt: string | null; workerIds: string[] }[];
  review: { decision: string; comment: string | null; reviewedAt: string } | null;
  lines: VisitLineOut[];
};
export const fetchVisitGrid = () => getJson<VisitGrid>("/api/visits/grid", "Failed to load attendance");
export const fetchProjectDay = (projectId: string, day: string) =>
  getJson<{ sheets: ManagerVisit[] }>(`/api/visits/project/${projectId}?from=${day}&to=${day}`, "Failed to load the visits");
export async function reviewVisitSheet(sheetId: string, decision: "Acknowledged" | "Flagged", comment?: string) {
  const res = await apiFetch(`${API_URL}/api/visits/${sheetId}/review`, {
    method: "PATCH", headers: { ...authHeaders(), "Content-Type": "application/json" }, body: JSON.stringify({ decision, comment }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Could not save your review (${res.status})`);
  return data;
}

// ---- Pay runs waiting for approval (R3): totals only, never a per-worker amount ----
export type PayRunRow = { runId: string; status: string; payGroup: string; startDate: string; endDate: string; payday: string; workers: number; gross?: string; deductions?: string; net?: string; warningCount?: number; share?: string };
export const fetchPayRuns = async () => (await getJson<{ runs: PayRunRow[] }>("/api/pay-runs", "Failed to load pay runs")).runs;
async function payRunStep(runId: string, step: "approve" | "return", body?: object) {
  const res = await apiFetch(`${API_URL}/api/pay-runs/${runId}/${step}`, { method: "POST", headers: { ...authHeaders(), "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `The pay run could not be updated (${res.status})`);
}
export const approvePayRun = (runId: string) => payRunStep(runId, "approve");
export const returnPayRun = (runId: string, comment: string) => payRunStep(runId, "return", { comment });

// ---- Cash advances (CA2) ----
export type AdvanceRow = {
  caId: string; workerId: string; workerCode: string; fullName: string; projectId: string | null; projectName: string | null;
  requestedAt: string; requested: string; note: string | null; status: "Requested" | "Approved" | "Rejected" | "Released" | "Cancelled";
  rejectReason: string | null; requestedByName: string | null; balance?: string; approved?: string | null; installment?: string | null;
};
export const fetchMyAdvances = () => getJson<{ caDay: string; isCaDay: boolean; requests: AdvanceRow[] }>("/api/cash-advances/mine", "Failed to load your cash advance requests");
export const fetchPendingAdvances = async () => (await getJson<{ requests: AdvanceRow[] }>("/api/cash-advances/pending", "Failed to load cash advance requests")).requests;
async function advanceStep(path: string, body: object, fallback: string) {
  const res = await apiFetch(`${API_URL}/api/cash-advances${path}`, { method: "POST", headers: { ...authHeaders(), "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `${fallback} (${res.status})`);
  return data as AdvanceRow;
}
export const requestAdvance = (body: { workerId: string; projectId: string; amount: string; note?: string }) => advanceStep("", body, "The request could not be sent");
export const approveAdvance = (id: string, body: { amount?: string; installment?: string }) => advanceStep(`/${id}/approve`, body, "The request could not be approved");
export const rejectAdvance = (id: string, reason: string) => advanceStep(`/${id}/reject`, { reason }, "The request could not be rejected");
export const cancelAdvance = (id: string) => advanceStep(`/${id}/cancel`, {}, "The request could not be withdrawn");

// ---- Disputes (D1, D2) ----
// The Site Manager gets words and hours only: the server leaves out every amount (claimedAmount is absent for them).
export type DisputeState = "Filed" | "PMVerification" | "WithHR" | "Upheld" | "Denied" | "Escalated" | "Closed";
export type DisputeRow = {
  disputeId: string; workerId: string; workerCode: string; workerName: string; type: "Attendance" | "Overtime" | "Late" | "Pay" | "CashAdvance";
  state: DisputeState; workDate: string | null; projectId: string | null; projectName: string | null; filedByName: string; filedAt: string;
  claim: string; claimedHours: string | null; claimedOtHours: string | null; claimedLateMinutes: number | null; claimedAmount?: string | null;
  note: string | null; hasPhoto: boolean; pmConfirmed: boolean | null; escalatedOnce: boolean; decisionReason: string | null;
  stateChangedAt: string; ageDays: number; overdue: boolean;
};
export type DisputeDetail = DisputeRow & {
  events: { from: DisputeState | null; to: DisputeState; comment: string | null; at: string; actorName: string }[];
  original: {
    line?: { present: boolean; regularHours: string | null; otHours: string | null; lateMinutes: number | null; visit: string; workDate: string; projectName: string };
    photos?: { photoId: string; url: string | null }[]; claimPhotoUrl?: string | null;
    correction?: { deltaRegularHours: string; deltaOtHours: string; deltaLateMinutes: number; reason: string };
  };
};
export const fetchDisputes = async (state?: DisputeState) =>
  (await getJson<{ disputes: DisputeRow[] }>(`/api/disputes${state ? `?state=${state}` : ""}`, "Failed to load disputes")).disputes;
export const fetchDispute = (id: string) => getJson<DisputeDetail>(`/api/disputes/${id}`, "Failed to load the dispute");
export async function transitionDispute(id: string, body: { toState: DisputeState; comment?: string; confirms?: boolean; correction?: Record<string, string> }) {
  const res = await apiFetch(`${API_URL}/api/disputes/${id}/transition`, { method: "POST", headers: { ...authHeaders(), "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `The dispute could not be updated (${res.status})`);
  return data as DisputeRow;
}

export async function fetchActiveProjects(): Promise<Project[]> {
  const res = await apiFetch(`${API_URL}/api/projects?status=Active`, {
    headers: authHeaders(),
  });

  if (!res.ok) {
    throw new Error(`Failed to load projects (${res.status})`);
  }

  return res.json();
}

export async function fetchApprovedVendors(): Promise<ApprovedVendor[]> {
  const res = await apiFetch(`${API_URL}/api/tickets/vendors`, {
    headers: authHeaders(),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Failed to load approved vendors (${res.status})`);
  }

  return data;
}

export type BomItem = {
  bomItemId: string;
  section: string;
  description: string;
  quantity: number;
  unit: string;
};

// Items of a project's APPROVED BOM, for Material Requests. The Site Manager
// is allowed to read these (unit costs are hidden server-side). Returns an
// empty list when the project has no approved BOM yet.
export async function fetchBomItems(projectId: string): Promise<BomItem[]> {
  const res = await apiFetch(`${API_URL}/api/projects/${projectId}/bom/items`, {
    headers: authHeaders(),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Failed to load BOM items (${res.status})`);
  }

  return Array.isArray(data.items) ? data.items : [];
}

export type TicketInput = {
  projectID: string;
  ticketType: "Material Request" | "Work Item" | "Report";
  subject: string;
  description?: string;
  materialType?: string;
  quantity?: number;
  unit?: string;
  vendorName?: string;
  requestedBudget?: number;
  // Optional "YYYY-MM-DD" date the material is needed by.
  neededBy?: string;
  // Material Request: either reference an approved BOM item, or mark not-in-BOM
  // with a reason (the backend derives materialType + unit from the BOM item).
  bomItemID?: string;
  notInBom?: boolean;
  notInBomReason?: string;
  // Fix & resubmit: when the SM is re-sending a request the PM rejected,
  // this is the rejected ticket's id. The backend validates ownership /
  // status and links the two so the PM sees the resubmission flagged.
  resubmittedFromId?: string;
  // Report only: URLs returned by uploadTicketPhoto (at most 3).
  photoUrls?: string[];
};

// Upload ONE photo for a Report ticket (POST /api/tickets/photo) and return its URL.
// The ticket itself is created afterwards with the URLs in photoUrls.
export async function uploadTicketPhoto(photo: { uri: string; mimeType?: string | null }): Promise<string> {
  await ensureFreshToken();
  const result = await FileSystem.uploadAsync(`${API_URL}/api/tickets/photo`, photo.uri, {
    httpMethod: "POST",
    uploadType: FileSystem.FileSystemUploadType.MULTIPART,
    fieldName: "photo",
    mimeType: photo.mimeType || "image/jpeg",
    headers: authHeaders(),
  });
  if (result.status === 401) handleUnauthorized();
  const data = JSON.parse(result.body || "{}");
  if (result.status < 200 || result.status >= 300 || !data.photoUrl) {
    throw new Error(data.error || `Failed to upload photo (${result.status})`);
  }
  return data.photoUrl;
}

// Load one ticket the caller submitted (any status). Used by the "Fix &
// resubmit" flow to prefill the form from the rejected original.
export async function fetchSubmittedTicket(ticketId: string): Promise<Ticket> {
  // Backend has no single-ticket SM endpoint; /submitted is already scoped to
  // the caller, so one call is enough.
  const list = await fetchAllAssignedTickets("Site Manager");
  const found = list.find((t) => t.ticketid === ticketId);
  if (!found) throw new Error("The request you're resubmitting is no longer available.");
  return found;
}

export async function createTicket(body: TicketInput) {
  const res = await apiFetch(`${API_URL}/api/tickets`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
    },
    body: JSON.stringify(body),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Failed to create ticket (${res.status})`);
  }

  return data;
}

// Create several tickets in one atomic request (all succeed or none).
// Used by the Site Manager's multi-card ticket form.
export async function createTicketsBatch(tickets: TicketInput[]) {
  const res = await apiFetch(`${API_URL}/api/tickets/batch`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
    },
    body: JSON.stringify({ tickets }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Failed to create tickets (${res.status})`);
  }

  return Array.isArray(data.tickets) ? data.tickets : [];
}

export async function resolveTicket(ticketId: string) {
  const res = await apiFetch(`${API_URL}/api/tickets/${ticketId}/resolve`, {
    method: "PATCH",
    headers: authHeaders(),
  });

  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    throw new Error(
      data.error || `Failed to resolve ticket (${res.status})`
    );
  }

  return data;
}

export type ExpenseSubmission = {
  ticketID: string;
  vendorName: string | null;
  amount: number;
  receiptDate: string | null;
  category: "Materials" | "Equipment" | "Other";
  receiptImageURL: string;
  birNumber?: string | null;
  tin?: string | null;
  birPermitNumber?: string | null;
  lineItems: unknown[];
  // Why the request was finished under budget (the server requires it then).
  submitNote?: string;
};

export async function submitExpense(body: ExpenseSubmission) {
  const res = await apiFetch(`${API_URL}/api/expenses`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
    },
    body: JSON.stringify(body),
  });

  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    throw new Error(
      data.error || `Failed to submit expense (${res.status})`
    );
  }

  return data;
}

// Rejected expenses: correct and resubmit

// One row of GET /api/expenses/mine. amount is a string (Postgres numeric) and
// receiptDate a full timestamp (Postgres DATE read as midnight server time).
export type MyExpense = {
  expenseID: string;
  ticketID: string | null;
  projectID: string;
  vendorName: string | null;
  amount: string | number;
  receiptDate: string | null;
  category: "Materials" | "Equipment" | "Other";
  status: "Pending" | "Approved" | "Rejected";
  rejectionReason: string | null;
  submittedAt: string;
  receiptImageURL: string;
  birNumber: string | null;
  tin: string | null;
  birPermitNumber: string | null;
  lineItems: BackendLineItem[] | null;
  // Projects a split receipt was shared across; 0 for an ordinary expense.
  splitProjectCount?: number;
  // What the receipt was for, and which split receipt it belongs to (null when single).
  ticketSubject?: string | null;
  projectName?: string | null;
  commonReceiptID?: string | null;
};

export async function fetchMyExpenses(): Promise<MyExpense[]> {
  const res = await apiFetch(`${API_URL}/api/expenses/mine`, { headers: authHeaders() });
  if (!res.ok) throw new Error(`Failed to load your expenses (${res.status})`);
  return res.json();
}

// The receipt image, ticket and project stay as they were; only the
// correctable fields are sent.
export type ExpenseResubmission = Omit<ExpenseSubmission, "ticketID" | "receiptImageURL">;

export async function resubmitExpense(expenseID: string, body: ExpenseResubmission) {
  const res = await apiFetch(`${API_URL}/api/expenses/${expenseID}/resubmit`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(body),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Failed to resubmit expense (${res.status})`);
  return data;
}

// F8 split receipt

// Error that keeps the server's `details` (e.g. which lines aren't covered).
export class ApiError extends Error {
  status: number;
  details: any;
  constructor(message: string, status: number, details?: any) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

async function readJson(res: Response, fallback: string) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || `${fallback} (${res.status})`, res.status, data.details);
  return data;
}

// Everyone else sees you as "username.role"; `name` is that label.
export async function updateUsername(username: string): Promise<{ id: string; name: string; username: string }> {
  const res = await apiFetch(`${API_URL}/api/me/profile`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ username }),
  });
  return (await readJson(res, "Failed to save the username")).user;
}

// Sets the profile picture from a local image file. Resolves to its public URL.
export async function uploadAvatar(uri: string): Promise<string> {
  await ensureFreshToken();
  const result = await FileSystem.uploadAsync(`${API_URL}/api/me/avatar`, uri, {
    httpMethod: "POST",
    uploadType: FileSystem.FileSystemUploadType.MULTIPART,
    fieldName: "photo",
    mimeType: "image/jpeg",
    // The ngrok header skips its browser-warning page when the backend is tunnelled during testing.
    headers: { Authorization: `Bearer ${getAuthToken()}`, "ngrok-skip-browser-warning": "1" },
  });
  if (result.status === 401) handleUnauthorized();
  let data: { error?: string; avatarUrl?: string } = {};
  try {
    data = JSON.parse(result.body || "{}");
  } catch {
    // An HTML answer means the request did not reach this API (wrong URL, a tunnel page, or a backend without this route).
    throw new Error(`The server did not answer like the API (status ${result.status}). Check EXPO_PUBLIC_API_URL.`);
  }
  if (result.status < 200 || result.status >= 300) throw new Error(data.error || "Failed to save the picture");
  return data.avatarUrl as string;
}

// The profile picture link the server hands out stops working after an hour, and the saved sign-in
// keeps the one from sign-in time. Ask the server for a fresh one (no-op when signed out or offline).
export async function refreshAvatarUrl(): Promise<void> {
  if (!getSession()) return;
  try {
    const res = await apiFetch(`${API_URL}/api/me`, { headers: authHeaders() });
    if (!res.ok) return;
    const data = await res.json().catch(() => null);
    if (data?.user && "avatarUrl" in data.user) setAvatarUrl(data.user.avatarUrl ?? null);
  } catch {
    // offline: the saved picture stays until the next try
  }
}

export async function removeAvatar(): Promise<void> {
  const res = await apiFetch(`${API_URL}/api/me/avatar`, { method: "DELETE", headers: authHeaders() });
  if (!res.ok) await readJson(res, "Failed to remove the picture");
}

export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  const res = await apiFetch(`${API_URL}/api/me/change-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ currentPassword, newPassword }),
  });
  // 204 has no body, so only read the error case.
  if (!res.ok) await readJson(res, "Failed to change the password");
}

export type OpenRequest = {
  ticketID: string;
  projectID: string;
  projectName: string;
  subject: string;
  // Acknowledged (waiting on the Purchaser) or Resolved; a Site Manager's list holds both.
  status?: string;
  materialType: string;
  bomItemID: string | null;
  vendorName: string | null;
  requestedQuantity: number;
  remainingQuantity: number;
  approvedBudget: number | null;
  remainingBudget: number | null;
  createdAt: string;
  // For the request details sheet. Optional: a list saved on the phone before
  // the backend sent these (or an older backend) simply leaves them out.
  unit?: string | null;
  neededBy?: string | null; // "YYYY-MM-DD"
  description?: string | null;
  requestedByName?: string | null;
  approvedByName?: string | null;
};

export type SplitLine = { description: string; quantity: number; amount: number; bomItemID?: string | null };

export type PlanLine = { lineIndex: number; description: string; quantity: number; amount: string; manual?: boolean };

export type PlanPortion = {
  ticketID: string;
  projectID: string;
  projectName: string;
  materialType: string;
  quantity: number;
  amount: string;
  remainingAfter: number;
  resolvesTicket: boolean;
  remainingBudget: string | null;
  overBudget: boolean;
  // Over the budget by more than the PM's allowance: the Purchaser must say why.
  overAllowance: boolean;
  // Quantity bought beyond what every open request wanted (rides on this request).
  extraQuantity: number;
  // What the request asked for, what it still needed before this receipt, and its approved budget.
  requestedQuantity: number | null;
  remainingBefore: number;
  approvedBudget: string | null;
  unit: string | null;
  lines: PlanLine[];
};

// One budget problem for one request in a split plan. The server sends the project and the amounts
// as fields, so the app can say which project it is about, in the user's language. `message` is the
// server's English text, kept as a fallback for older servers.
export type BudgetIssue = {
  ticketID: string;
  code: "OVER_BUDGET" | "NO_APPROVED_BUDGET" | "UNDERSPEND_NOTE_REQUIRED";
  message: string;
  projectID?: string;
  projectName?: string;
  materialType?: string;
  amount?: string;
  // What is left to buy with on this request (the Purchaser's "Available for Purchase"); null = no limit set.
  remaining?: string | null;
  over?: string | null;
  unused?: string | null;
};

export type PlanCandidate = {
  ticketID: string;
  projectID: string;
  projectName: string;
  materialType: string;
  lineIndexes: number[];
  requestedQuantity: number | null;
  // How much of the request is still to buy: the most that can be typed for it.
  remainingQuantity: number | null;
  unit: string | null;
  remainingBudget: string | null;
};

export type AllocationPlan = {
  // Typed amounts that did not fit (more than the request wants, or than the receipt line has).
  overruns?: { lineIndex: number; ticketID: string; kind: "request" | "receipt"; entered: number; max: number }[];
  ok: boolean;
  problems: string[];
  portions: PlanPortion[];
  uncovered: PlanLine[];
  // Every open request that matches a receipt line, ticked or not, so each can be listed under its material.
  candidates: PlanCandidate[];
  extras: (PlanLine & { ticketID: string })[];
  unmatched: PlanLine[];
  allocated: string;
  linesTotal: string;
  warnings: { type: string; ticketID: string; amount?: string; remainingBudget?: string; overAllowance?: boolean; quantity?: number }[];
  // Strict budget, from POST /allocations/preview: OVER_BUDGET and NO_APPROVED_BUDGET stop the
  // submit; UNDERSPEND_NOTE_REQUIRED asks for a note.
  budgetIssues?: BudgetIssue[];
};

// lineTargets: receipt lines the Purchaser matched to a request by hand, { lineIndex: ticketID }.
// quantityTargets: how much of a receipt line the Purchaser typed for each request, { "lineIndex:ticketID": quantity }.
export type PlanOptions = { excludeTicketIDs: string[]; feeTargets: Record<string, string>; lineTargets?: Record<string, string>; quantityTargets?: Record<string, number> };

export type AllocationSubmission = PlanOptions & {
  receiptImageURL: string;
  vendorName: string | null;
  receiptDate: string | null;
  category: "Materials" | "Equipment" | "Other";
  tin?: string | null;
  birPermitNumber?: string | null;
  birNumber?: string | null;
  receiptTotal: number;
  lineItems: SplitLine[];
  // Made once per receipt on the phone. Sending the same one again after a lost
  // response returns what was saved the first time instead of saving it twice.
  commonReceiptID?: string;
  // The Purchaser's short reason for going over (extra quantity or spending past the allowance).
  note?: string;
};

export type AllocationResult = {
  commonReceiptID: string;
  replayed?: boolean;
  expenses: { expenseID: string; projectID: string; ticketID: string; amount: string; quantity: string }[];
  resolvedTicketIDs: string[];
  stillOpenTicketIDs: string[];
  warnings: AllocationPlan["warnings"];
  screening: Record<string, { flagTypes: string[] | null; error?: string }>;
};

// The next sequential Purchase Order number ("PO-2026-014"). The server only keeps the counter;
// the PO itself is built on the phone.
export async function fetchPoNumber(): Promise<string> {
  const res = await apiFetch(`${API_URL}/api/purchase-orders/number`, { method: "POST", headers: authHeaders() });
  const data = await readJson(res, "Failed to get a PO number");
  return String(data.poNumber);
}

// A Purchaser blocked by a request's approved budget asks the Project Manager to raise it. `requestedAmount` is the
// extra pesos needed; `reasonCode` is one of the reasons the Purchaser tapped. The purchase stays blocked until the PM approves.
export async function requestBudgetAdjustment(input: { ticketID: string; requestedAmount: number; reasonCode: string; note?: string }): Promise<{ ticketID: string }> {
  const res = await apiFetch(`${API_URL}/api/budget-adjustments`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(input),
  });
  return readJson(res, "Failed to send the budget request");
}

export async function fetchOpenRequests(): Promise<OpenRequest[]> {
  const res = await apiFetch(`${API_URL}/api/allocations/open-requests`, { headers: authHeaders() });
  return readJson(res, "Failed to load open requests");
}

export async function previewAllocation(lineItems: SplitLine[], options: PlanOptions): Promise<AllocationPlan> {
  const res = await apiFetch(`${API_URL}/api/allocations/preview`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ lineItems, ...options }),
  });
  return readJson(res, "Failed to preview the split");
}

export async function submitAllocation(body: AllocationSubmission): Promise<AllocationResult> {
  const res = await apiFetch(`${API_URL}/api/allocations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(body),
  });
  return readJson(res, "Failed to submit the split");
}

// "That's all I could buy": close a part-bought request with a reason.
export async function closeShortRequest(ticketID: string, reason: string): Promise<void> {
  const res = await apiFetch(`${API_URL}/api/allocations/close-short/${ticketID}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ reason }),
  });
  await readJson(res, "Failed to close the request");
}

// Notifications (#6c)

export type AppNotification = {
  notificationid: string;
  type: string;
  relatedentitytype: string;
  relatedentityid: string;
  message: string;
  isread: boolean;
  createdat: string;
  // Present when relatedentitytype === "Ticket" (same join the web app uses).
  ticket_projectid?: string | null;
  ticket_status?: string | null;
  ticket_type?: string | null;
  ticket_submittedby?: string | null;
  // Present when relatedentitytype === "Milestone" / "Task".
  milestone_projectid?: string | null;
  task_projectid?: string | null;
};

export async function fetchNotifications(opts?: { before?: string; unreadOnly?: boolean; limit?: number }): Promise<AppNotification[]> {
  const params = new URLSearchParams();
  if (opts?.before) params.set("before", opts.before);
  if (opts?.unreadOnly) params.set("unreadOnly", "true");
  if (opts?.limit) params.set("limit", String(opts.limit));
  const qs = params.toString();
  const res = await apiFetch(`${API_URL}/api/notifications/mine${qs ? `?${qs}` : ""}`, { headers: authHeaders() });
  return readJson(res, "Failed to load notifications");
}

export async function fetchUnreadCount(): Promise<number> {
  const data = await readJson(
    await apiFetch(`${API_URL}/api/notifications/unread-count`, { headers: authHeaders() }),
    "Failed to load unread count"
  );
  return data.count;
}

export async function markNotificationRead(id: string) {
  const res = await apiFetch(`${API_URL}/api/notifications/${id}/read`, { method: "PATCH", headers: authHeaders() });
  return readJson(res, "Failed to mark notification read");
}

export async function markAllNotificationsRead() {
  const res = await apiFetch(`${API_URL}/api/notifications/read-all`, { method: "PATCH", headers: authHeaders() });
  return readJson(res, "Failed to mark all notifications read");
}
/** One photo the Site Manager sent for a task, and what the Project Manager decided. */
export type ProgressHistoryEntry = {
  logid: string;
  photoevidenceurl: string | null;
  note: string | null;
  reviewstatus: "Pending Review" | "Acknowledged" | "Flagged" | string;
  reviewreason: string | null;
  reviewedat: string | null;
  createdat: string;
  reviewedbyname: string | null;
};

/** Every submission for a task, newest first (the Site Manager assigned to it may read this). */
export async function fetchTaskProgressHistory(taskId: string): Promise<ProgressHistoryEntry[]> {
  const res = await apiFetch(`${API_URL}/api/tasks/${taskId}/progress-history`, {
    headers: authHeaders(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Failed to load submission history (${res.status})`);
  }
  return data;
}
