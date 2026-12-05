import { apiClient } from "./client";

// GET /api/hr/overview: HR and the General Manager (read only). Counts only, no names and no money.
// -> { asOf, payRuns: { site, semiMonthly: [office, ojt] }, attendance, cashAdvances, disputes, officeAttendance, workforce }
export async function getHrOverview() {
  const { data } = await apiClient.get("/api/hr/overview");
  return data;
}
