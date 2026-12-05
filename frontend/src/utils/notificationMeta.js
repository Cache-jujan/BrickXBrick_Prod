// Shared notification presentation: per-type icon + accent colour, relative
// time, day-grouping, and the click-through routing map. Used by both the
// Topbar dropdown and the /notifications page so they never drift apart.
import { projectPath } from "./projectLinks";
import {
  TicketGlyph,
  CheckCircleGlyph,
  XCircleGlyph,
  ClockAlertGlyph,
  ReceiptXGlyph,
  ClipboardGlyph,
  RocketGlyph,
  RefreshGlyph,
  FolderIcon,
} from "../components/layout/icons";

// type -> { Icon, bg, fg, fallbackKey }, the fallback text only shows if the backend's
// message is ever empty; every current producer always sends a message.
export const NOTIFICATION_META = {
  TicketSubmitted:     { Icon: TicketGlyph,      bg: "#EAF2FF", fg: "#2563EB", fallbackKey: "notif.fallback.ticket_submitted" },
  TicketAcknowledged:  { Icon: TicketGlyph,      bg: "#FFF0E6", fg: "#EA580C", fallbackKey: "notif.fallback.ticket_acknowledged" },
  TicketResolved:      { Icon: CheckCircleGlyph, bg: "#DCFCE7", fg: "#16A34A", fallbackKey: "notif.fallback.ticket_resolved" },
  TicketRejected:      { Icon: XCircleGlyph,     bg: "#FFF5F3", fg: "#B42318", fallbackKey: "notif.fallback.ticket_rejected" },
  ScheduleVarianceAlert: { Icon: ClockAlertGlyph, bg: "#FFF7E0", fg: "#B45309", fallbackKey: "notif.fallback.schedule_variance" },
  ExpenseRejected:     { Icon: ReceiptXGlyph,    bg: "#FFF5F3", fg: "#B42318", fallbackKey: "notif.fallback.expense_rejected" },
  ExpenseApproved:     { Icon: CheckCircleGlyph, bg: "#DCFCE7", fg: "#16A34A", fallbackKey: "notif.fallback.expense_approved" },
  TaskAssigned:        { Icon: ClipboardGlyph,   bg: "#EAF2FF", fg: "#2563EB", fallbackKey: "notif.fallback.task_assigned" },
  TaskSubmitted:       { Icon: ClipboardGlyph,   bg: "#EAF2FF", fg: "#2563EB", fallbackKey: "notif.fallback.task_submitted" },
  WorkerTransferred:   { Icon: ClipboardGlyph,   bg: "#EAF2FF", fg: "#2563EB", fallbackKey: "notif.fallback.worker_transferred" },
  WorkerSeparated:     { Icon: ClipboardGlyph,   bg: "#FFF7E0", fg: "#B45309", fallbackKey: "notif.fallback.worker_separated" },
  AttendanceNeedsReview: { Icon: ClipboardGlyph, bg: "#FFF7E0", fg: "#B45309", fallbackKey: "notif.fallback.attendance_needs_review" },
  AttendanceFlagged:   { Icon: ClipboardGlyph,   bg: "#FFF5F3", fg: "#B42318", fallbackKey: "notif.fallback.attendance_flagged" },
  PayRunSubmitted:     { Icon: ClipboardGlyph,   bg: "#FFF7E0", fg: "#B45309", fallbackKey: "notif.fallback.pay_run_submitted" },
  PayRunApproved:      { Icon: CheckCircleGlyph, bg: "#DCFCE7", fg: "#16A34A", fallbackKey: "notif.fallback.pay_run_approved" },
  PayRunReturned:      { Icon: XCircleGlyph,     bg: "#FFF5F3", fg: "#B42318", fallbackKey: "notif.fallback.pay_run_returned" },
  PayRunReleased:      { Icon: CheckCircleGlyph, bg: "#DCFCE7", fg: "#16A34A", fallbackKey: "notif.fallback.pay_run_released" },
  ExpenseResubmitted:  { Icon: RefreshGlyph,     bg: "#FFF7E0", fg: "#B45309", fallbackKey: "notif.fallback.expense_resubmitted" },
  TaskAcknowledged:    { Icon: CheckCircleGlyph, bg: "#DCFCE7", fg: "#16A34A", fallbackKey: "notif.fallback.task_acknowledged" },
  TaskFlagged:         { Icon: XCircleGlyph,     bg: "#FFF5F3", fg: "#B42318", fallbackKey: "notif.fallback.task_flagged" },
  CheckinIssue:        { Icon: ClockAlertGlyph, bg: "#FFF7E0", fg: "#B45309", fallbackKey: "notif.fallback.checkin_issue" },
  CheckinFlagged:      { Icon: XCircleGlyph,     bg: "#FFF5F3", fg: "#B42318", fallbackKey: "notif.fallback.checkin_flagged" },
  ProjectAssigned:     { Icon: FolderIcon,       bg: "#EAF2FF", fg: "#2563EB", fallbackKey: "notif.fallback.project_assigned" },
  ProjectActivated:    { Icon: RocketGlyph,      bg: "#DCFCE7", fg: "#16A34A", fallbackKey: "notif.fallback.project_activated" },
  BOMApproved:         { Icon: CheckCircleGlyph, bg: "#DCFCE7", fg: "#16A34A", fallbackKey: "notif.fallback.bom_approved" },
  ReceiptScanReady:    { Icon: CheckCircleGlyph, bg: "#DCFCE7", fg: "#16A34A", fallbackKey: "notif.fallback.scan_ready" },
  ReceiptScanFailed:   { Icon: ReceiptXGlyph,    bg: "#FFF5F3", fg: "#B42318", fallbackKey: "notif.fallback.scan_failed" },
  BOMReopened:         { Icon: RefreshGlyph,     bg: "#FFF7E0", fg: "#B45309", fallbackKey: "notif.fallback.bom_reopened" },
  ProjectSuspended:    { Icon: ClockAlertGlyph,  bg: "#FFF7E0", fg: "#B45309", fallbackKey: "notif.fallback.default" },
  ProjectResumed:      { Icon: RocketGlyph,      bg: "#DCFCE7", fg: "#16A34A", fallbackKey: "notif.fallback.default" },
  ProjectTerminated:   { Icon: XCircleGlyph,     bg: "#FFF5F3", fg: "#B42318", fallbackKey: "notif.fallback.default" },
  ProjectCompleted:    { Icon: CheckCircleGlyph, bg: "#DCFCE7", fg: "#16A34A", fallbackKey: "notif.fallback.default" },
  ProjectUnassigned:   { Icon: FolderIcon,       bg: "#F1F5F9", fg: "#64748B", fallbackKey: "notif.fallback.default" },
  AccountArchived:     { Icon: ClockAlertGlyph, bg: "#FFF7E0", fg: "#B45309", fallbackKey: "notif.fallback.default" },
  TaskReviewEscalated: { Icon: XCircleGlyph,     bg: "#FFF5F3", fg: "#B42318", fallbackKey: "notif.fallback.default" },
};

// Types whose wording the app writes itself, in the user's language, instead of showing the
// text stored by the server (which is English only).
const LOCALIZED_TYPES = new Set(["ReceiptScanReady", "ReceiptScanFailed"]);

/** The text to show for a notification: the app's own wording for scan types, else the stored message. */
export function notificationText(n, t) {
  if (LOCALIZED_TYPES.has(n.type)) return t(metaFor(n.type).fallbackKey);
  return n.message || t(metaFor(n.type).fallbackKey);
}

const DEFAULT_META = { Icon: ClipboardGlyph, bg: "#F1F5F9", fg: "#64748B", fallbackKey: "notif.fallback.default" };

export function metaFor(type) {
  return NOTIFICATION_META[type] || DEFAULT_META;
}

const TIME_OF_DAY = { hour: "numeric", minute: "2-digit" };

// "5m ago" / "2h ago" / "Yesterday, 4:30 PM" / "Oct 9, 2:10 PM"
// `t` and `formatDate` come from useLocale() so the wording follows the language.
export function relativeTime(iso, t, formatDate) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const diffMs = Date.now() - d.getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return t("time.just_now");
  if (mins < 60) return t("time.minutes_ago", { count: mins });
  const hours = Math.floor(mins / 60);
  if (hours < 24) return t("time.hours_ago", { count: hours });
  const days = Math.floor(hours / 24);
  if (days === 1) return t("time.yesterday_at", { time: formatDate(d, TIME_OF_DAY) });
  if (days < 7) return t("time.days_ago", { count: days });
  return `${formatDate(d, { month: "short", day: "numeric" })}, ${formatDate(d, TIME_OF_DAY)}`;
}

// Buckets notifications into Today / Yesterday / Earlier, preserving the
// newest-first order each list already arrives in. The group names are
// catalog suffixes: translate with tv("notifications.group", name).
export function groupByDay(notifications) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);

  const groups = { Today: [], Yesterday: [], Earlier: [] };
  for (const n of notifications) {
    const d = new Date(n.createdat);
    d.setHours(0, 0, 0, 0);
    if (d.getTime() === today.getTime()) groups.Today.push(n);
    else if (d.getTime() === yesterday.getTime()) groups.Yesterday.push(n);
    else groups.Earlier.push(n);
  }
  return Object.entries(groups).filter(([, items]) => items.length > 0);
}

// Where a click on a notification should navigate, by relatedEntityType +
// the caller's role. Returns null for "mark read only, no navigation".
export function routeForNotification(n, role) {
  const type = n.relatedentitytype;
  if (type === "Ticket") {
    // Only PMs act on the ticket queue from the web app; Purchaser/SM are
    // mobile-only for tickets, so there's nowhere on the web to land them.
    if (role === "Project Manager") return `/tickets/queue?focus=${n.relatedentityid}`;
    return null;
  }
  // Project pages open for the GM and the Project Manager only; for any other role (HR, ...) these are "mark read only".
  if (type === "Project") return projectPath(role, n.relatedentityid);
  if (type === "Milestone") return projectPath(role, n.milestone_projectid);
  if (type === "Task") return projectPath(role, n.task_projectid);
  if (type === "Checkin") return projectPath(role, n.checkin_projectid, `/checkins?focus=${n.relatedentityid}`);
  // A cash advance request opens the cash advances page (a Site Manager has no web access to it).
  if (type === "CashAdvance") {
    return role === "HR & Payroll Officer" || role === "General Manager" || role === "Project Manager" ? "/payroll/cash-advances" : null;
  }
  // A pay run opens its page (a Site Manager has no web access to pay).
  if (type === "PayRun") {
    return role === "HR & Payroll Officer" || role === "General Manager" || role === "Project Manager" ? `/payroll/runs/${n.relatedentityid}` : null;
  }
  // A dispute opens the disputes page (a Site Manager has no web access).
  if (type === "Dispute") {
    return role === "HR & Payroll Officer" || role === "General Manager" || role === "Project Manager" ? "/payroll/disputes" : null;
  }
  // A visit that needs checking (HR) lands on the attendance grid, filtered to what is flagged.
  if (type === "AttendanceSheet") {
    return role === "HR & Payroll Officer" || role === "General Manager" || role === "Project Manager" ? "/attendance?flagged=1" : null;
  }
  // A finished receipt scan: the Submit expense page opens it ready to review.
  if (type === "ReceiptScan") {
    return role === "General Manager" || role === "Project Manager" ? `/expenses/new?scan=${n.relatedentityid}` : null;
  }
  // Open the expense itself: the expenses page shows just that one until "Show all" is pressed.
  if (type === "Expense") return `/expenses?focus=${n.relatedentityid}`;
  return null;
}