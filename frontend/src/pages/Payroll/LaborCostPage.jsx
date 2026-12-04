import { useCallback, useEffect, useMemo, useState } from "react";
import { getLaborCost, downloadLaborCostPdf } from "../../api/laborCostApi";
import { extractErrorMessage } from "../../api/client";
import { useAuth } from "../../context/AuthContext";
import { useLocale } from "../../i18n/LocaleProvider";
import { Banner } from "../../components/ui/Banner";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { peso } from "../../utils/money";
import "./PayRuns.css";
import "./LaborCost.css";

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date());
const monthStart = () => `${today().slice(0, 7)}-01`;

export function LaborCostPage() {
  const { t } = useLocale();
  const { user } = useAuth();
  const isGm = user.role === "General Manager";
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(today);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError("");
    try { setData(await getLaborCost({ from, to })); }
    catch (err) { setData(null); setError(extractErrorMessage(err, t("lc.err_load"))); }
  }, [from, to, t]);
  useEffect(() => { load(); }, [load]);

  // One bar per week, all projects together.
  const weeks = useMemo(() => {
    const m = new Map();
    for (const p of data?.projects || []) for (const w of p.weeks) m.set(w.weekStart, (m.get(w.weekStart) || 0) + Number(w.amount));
    return [...m.entries()].sort();
  }, [data]);
  const peak = Math.max(1, ...weeks.map(([, v]) => v));

  async function pdf() {
    setBusy(true);
    try { await downloadLaborCostPdf({ from, to }); }
    catch (err) { setError(extractErrorMessage(err, t("lc.err_pdf"))); }
    finally { setBusy(false); }
  }

  return (
    <div className="pr-page">
      <div className="page-header">
        <div className="page-header-text">
          <h1>{t("lc.title")}</h1>
          <p className="page-header-sub">{t(isGm ? "lc.sub_gm" : "lc.sub_pm")}</p>
        </div>
      </div>
      <div className="pr-toolbar">
        <label className="field"><span className="field-label">{t("lc.from")}</span>
          <input className="field-control" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="field"><span className="field-label">{t("lc.to")}</span>
          <input className="field-control" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
        <Button variant="ghost" onClick={pdf} disabled={busy || !data}>{t("lc.pdf")}</Button>
      </div>
      {error && <Banner tone="error" title={error} />}
      {!data && !error && <p className="dashboard-loading">{t("pr.loading")}</p>}
      {data && data.projects.length === 0 && Number(data.unallocated || 0) === 0 && <Banner tone="empty" title={t("lc.none")}>{t("lc.none_body")}</Banner>}
      {data && (data.projects.length > 0 || Number(data.unallocated || 0) !== 0) && (
        <>
          <Card className="pr-card">
            <div className="table-scroll">
              <table className="users-table">
                <thead>
                  <tr><th>{t("lc.project")}</th><th className="pr-num">{t("lc.planned")}</th><th className="pr-num">{t("lc.actual")}</th><th className="pr-num">{t("lc.difference")}</th></tr>
                </thead>
                <tbody>
                  {data.projects.map((p) => (
                    <tr key={p.projectId}>
                      <td>{p.name}</td>
                      <td className="pr-num">{p.planned === null ? t("lc.no_plan") : peso(p.planned)}</td>
                      <td className="pr-num">{peso(p.actual)}</td>
                      <td className={"pr-num" + (p.difference !== null && Number(p.difference) > 0 ? " lc-over" : "")}>{p.difference === null ? "—" : peso(p.difference)}</td>
                    </tr>
                  ))}
                  {data.unallocated !== null && (
                    <tr><td>{t("lc.unallocated")}<br /><span className="pr-source">{t("lc.unallocated_hint")}</span></td><td className="pr-num">—</td><td className="pr-num">{peso(data.unallocated)}</td><td className="pr-num">—</td></tr>
                  )}
                </tbody>
                <tfoot><tr><th>{t("lc.total")}</th><td /><td className="pr-num"><strong>{peso(data.total)}</strong></td><td /></tr></tfoot>
              </table>
            </div>
          </Card>
          {weeks.length > 0 && (
            <Card className="pr-card lc-chart">
              <h2 className="lc-chart-title">{t("lc.by_week")}</h2>
              <ol className="lc-bars">
                {weeks.map(([w, v]) => (
                  <li key={w} className="lc-bar-row">
                    <span className="lc-bar-label">{w}</span>
                    <span className="lc-bar-track"><span className="lc-bar" style={{ width: `${(v / peak) * 100}%` }} /></span>
                    <span className="lc-bar-value">{peso(v)}</span>
                  </li>
                ))}
              </ol>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
