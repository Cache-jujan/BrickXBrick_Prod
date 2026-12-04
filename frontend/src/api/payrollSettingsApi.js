import { apiClient } from "./client";

// GET /api/payroll-settings -> { groups: [...], settings: [{ key, group, type, unit, labelKey, default, min, max, options, value }] }
export async function getPayrollSettings() {
  const { data } = await apiClient.get("/api/payroll-settings");
  return data;
}

// PATCH /api/payroll-settings, payload: { key: value, ... } (only the keys that changed). Returns the same shape as the GET.
export async function updatePayrollSettings(changes) {
  const { data } = await apiClient.patch("/api/payroll-settings", changes);
  return data;
}
