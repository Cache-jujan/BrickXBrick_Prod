import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { listPayRuns, buildPayRun } from "../../api/payRunsApi";
import { extractErrorMessage } from "../../api/client";
import { useAuth } from "../../context/AuthContext";
import { useLocale } from "../../i18n/LocaleProvider";
import { Banner } from "../../components/ui/Banner";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { peso } from "../../utils/money";
import "./PayRuns.css";

const GROUPS = ["site", "immersion", "office", "ojt"]; // site and immersion are weekly; office and OJT are semi-monthly
const todayManila = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date());
const dayLabel = (iso, opts) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-PH", { timeZone: "UTC", ...opts });

export function periodLabel(run) {
  return `${dayLabel(run.startDate, { month: "short", day: "numeric" })} – ${dayLabel(run.endDate, { month: "short", day: "numeric", year: "numeric" })}`;
}

export function RunStatus({ status }) {
  const { t } = useLocale();
  const tone = { Draft: "Draft", Submitted: "Pending", Returned: "Flagged", Approved: "Approved", Released: "Active", Paid: "Completed" }[status];
  return <Badge status={tone}>{t(`pr.status.${status}`)}</Badge>;
}

export function PayRunsPage() {
  const { t } = useLocale();
  const { user } = useAuth();
  const navigate = useNavigate();
  const isHr = user.role === "HR & Payroll Officer";
  const isPm = user.role === "Project Manager";
  const [runs, setRuns] = useState(null);
  const [error, setError] = useState("");
  const [group, setGroup] = useState("site");
  const [day, setDay] = useState(todayManila);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError("");
    try {
      setRuns(await listPayRuns());
    } catch (err) {
      setError(extractErrorMessage(err, t("pr.err_load")));
    }
  }, [t]);
  useEffect(() => { load(); }, [load]);

  async function build() {
    setBusy(true);
    setError("");
    try {
      const built = await buildPayRun(group, day || todayManila());
      navigate(`/payroll/runs/${built.run.runId}`);
    } catch (err) {
      setError(extractErrorMessage(err, t("pr.err_build")));
      setBusy(false);
    }
  }

  return (
    <div className="pr-page">
      <div className="page-header">
        <div className="page-header-text">
          <h1>{t("pr.title")}</h1>
          <p className="page-header-sub">{t(isPm ? "pr.sub_pm" : "pr.sub")}</p>
        </div>
      </div>

      {isHr && (
        <div className="pr-toolbar">
          <label className="field">
            <span className="field-label">{t("pr.group")}</span>
            <select className="field-control" value={group} onChange={(e) => setGroup(e.target.value)}>
              {GROUPS.map((g) => <option key={g} value={g}>{t(`pr.group.${g}`)}</option>)}
            </select>
          </label>
          <label className="field">
            <span className="field-label">{t("pr.period_day")}</span>
            <input className="field-control" type="date" value={day} onChange={(e) => setDay(e.target.value)} />
          </label>
          <Button onClick={build} disabled={busy}>{busy ? t("pr.saving") : t(group === "office" || group === "ojt" ? "pr.build_period" : "pr.build_week")}</Button>
        </div>
      )}

      {error && <Banner tone="error" title={error} />}
      {!runs && !error && <p className="dashboard-loading">{t("pr.loading")}</p>}
      {runs && runs.length === 0 && <Banner tone="empty" title={t("pr.none")}>{t(isHr ? "pr.none_hr" : "pr.none_body")}</Banner>}
      {runs && runs.length > 0 && (
        <Card className="pr-card">
          <div className="table-scroll">
            <table className="users-table">
              <thead>
                <tr>
                  <th>{t("pr.period")}</th><th>{t("pr.group")}</th><th>{t("pr.status")}</th><th className="pr-num">{t("pr.workers")}</th>
                  {isPm ? <><th className="pr-num">{t("pr.share")}</th><th className="pr-num">{t("pr.gross")}</th><th className="pr-num">{t("pr.net")}</th></> : <><th className="pr-num">{t("pr.gross")}</th><th className="pr-num">{t("pr.net")}</th></>}
                  <th>{t("pr.payday")}</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.runId}>
                    <td><Link className="pr-link" to={`/payroll/runs/${r.runId}`}>{periodLabel(r)}</Link></td>
                    <td>{t(`pr.group.${r.payGroup}`)}{r.kind === "final" ? <><br /><span className="pr-source">{t("pr.final_badge")}</span></> : null}</td>
                    <td><RunStatus status={r.status} /></td>
                    <td className="pr-num">{r.workers}</td>
                    {isPm ? <><td className="pr-num">{peso(r.share)}</td><td className="pr-num">{peso(r.gross)}</td><td className="pr-num">{peso(r.net)}</td></> : <><td className="pr-num">{peso(r.gross)}</td><td className="pr-num">{peso(r.net)}</td></>}
                    <td>{dayLabel(r.payday, { month: "short", day: "numeric" })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
