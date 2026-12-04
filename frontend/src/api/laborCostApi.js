import { apiClient } from "./client";
import { saveBlob } from "./reportsApi";

// GET /api/labor-cost: General Manager (all projects + unallocated) and Project Manager (own projects).
export async function getLaborCost({ from, to }) {
  const { data } = await apiClient.get("/api/labor-cost", { params: { from, to } });
  return data;
}

export async function downloadLaborCostPdf({ from, to }) {
  const response = await apiClient.post("/api/labor-cost/pdf", { from, to }, { responseType: "blob" });
  saveBlob(response.data, `jjcr-labor-cost-${from}-to-${to}.pdf`);
}
