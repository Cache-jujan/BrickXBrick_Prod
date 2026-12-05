// Manager view routing (P2): where a notification (a tap in the Alerts tab, or a push tap) opens for the General Manager,
// Project Manager and HR & Payroll Officer. Plain JavaScript so it runs under node --test.
//
// The manager view has five tabs. Attendance is built (visits of today, PM acknowledge / flag). Approvals and Disputes
// are placeholders with one extension point each (see app/manager/approvals.tsx and disputes.tsx): CA2, R3 and D2 add
// their notification types to APPROVAL_TYPES / DISPUTE_TYPES below and fill the list the screen already loads.

export const MANAGER_TABS = ["index", "attendance", "approvals", "disputes", "account"];

// Notification entity types by the tab that handles them.
export const ATTENDANCE_TYPES = ["AttendanceSheet", "Checkin"];
export const APPROVAL_TYPES = ["PayRun", "CashAdvance"];
export const DISPUTE_TYPES = ["Dispute"];

/** The route for a manager-role notification, or null for "mark read only". n.relatedentitytype / relatedentityid. */
export function managerRouteForNotification(n, role) {
  const type = n?.relatedentitytype;
  if (!type) return null;
  if (ATTENDANCE_TYPES.includes(type)) {
    // A PM lands on the day's visits ready to act; HR and the GM see the same list read-only.
    return role === "Project Manager" || role === "HR & Payroll Officer" || role === "General Manager" ? "/manager/attendance" : null;
  }
  if (APPROVAL_TYPES.includes(type)) return "/manager/approvals";
  if (DISPUTE_TYPES.includes(type)) return "/manager/disputes";
  return null;
}

/** Only the Project Manager of a project may acknowledge or flag its visits (the server enforces it too). */
export const canReviewVisits = (role) => role === "Project Manager";

/** Hours text for a visit line: "8 h", "8 h + 2 OT", "Absent" handled by the screen. */
export function hoursText(line) {
  const parts = [];
  if (line.regularHours !== null && line.regularHours !== undefined) parts.push(`${Number(line.regularHours)} h`);
  if (line.otHours !== null && line.otHours !== undefined && Number(line.otHours) > 0) parts.push(`${Number(line.otHours)} OT`);
  return parts.join(" + ");
}

/** "2026-03-02" and "2026-03-07" -> "Mar 2 – Mar 7, 2026" (the pay period on a card). */
export function periodText(startDate, endDate) {
  const m = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const part = (d) => { const [y, mo, da] = String(d).split("-").map(Number); return { y, text: `${m[mo - 1]} ${da}` }; };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(startDate)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(endDate))) return "";
  const a = part(startDate); const b = part(endDate);
  return `${a.text} – ${b.text}, ${b.y}`;
}

/** Pay runs the General Manager can act on from the phone: the ones waiting for approval, newest first. */
export const waitingRuns = (runs) => (Array.isArray(runs) ? runs.filter((r) => r.status === "Submitted") : []);
