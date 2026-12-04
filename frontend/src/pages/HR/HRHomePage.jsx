import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { getHrOverview } from "../../api/hrOverviewApi";
import { extractErrorMessage } from "../../api/client";
import { useAuth } from "../../context/AuthContext";
import { useLocale } from "../../i18n/LocaleProvider";
import { Banner } from "../../components/ui/Banner";
import { Card } from "../../components/ui/Card";
import { RunStatus, periodLabel } from "../Payroll/PayRunsPage";
import "./HRHomePage.css";

// HR's daily overview: one card per job, each with a count and a link to the page that handles it.
// The General Manager sees the same page; the "Build this week" shortcut is HR's only.

function Count({ value, unit, hot }) {
  return (
    <p className="hrh-count">
      <span className={"hrh-number" + (hot && value > 0 ? " hrh-hot" : "")}>{value}</span>
      <span className="hrh-unit">{unit}</span>
    </p>
  );
}

function Line({ children, hot }) {
  return <li className={hot ? "hrh-line hrh-hot" : "hrh-line"}>{children}</li>;
}

function Tile({ title, to, linkLabel, children }) {
  return (
    <Card className="hrh-card">
      <h2 className="hrh-card-title">{title}</h2>
      {children}
      <Link className="hrh-link" to={to} aria-label={`${linkLabel}: ${title}`}>{linkLabel}</Link>
    </Card>
  );
}

function RunLine({ run, label }) {
  const { t } = useLocale();
  return (
    <li className="hrh-run">
      <span className="hrh-run-label">{label}</span>
      {run.status === "NotBuilt" ? <span className="hrh-notbuilt">{t("hrh.status.NotBuilt")}</span> : <RunStatus status={run.status} />}
    </li>
  );
}

export function HRHomePage() {
  const { t } = useLocale();
  const { user } = useAuth();
  const isHr = user.role === "HR & Payroll Officer";
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    getHrOverview().then((d) => { if (live) setData(d); }).catch((err) => { if (live) setError(extractErrorMessage(err, t("hrh.err"))); });
    return () => { live = false; };
  }, [t]);

  const open = t("hrh.open");
  const nothing = <p className="hrh-clear">{t("hrh.all_clear")}</p>;
  const d = data;
  const [office, ojt] = d?.payRuns.semiMonthly || [];

  return (
    <div className="hr-home">
      <div className="page-header">
        <div className="page-header-text">
          <h1>{t("hrh.title")}</h1>
          <p className="page-header-sub">{t(isHr ? "hrh.sub" : "hrh.sub_gm")}</p>
        </div>
      </div>
      {error && <Banner tone="error" title={error} />}
      {!d && !error && <p className="dashboard-loading">{t("pr.loading")}</p>}
      {d && (
        <div className="hrh-grid">
          <Tile title={t("hrh.runs")} to="/payroll/runs" linkLabel={isHr && d.payRuns.site.status === "NotBuilt" ? t("hrh.build") : open}>
            <ul className="hrh-runs">
              <RunLine run={d.payRuns.site} label={t("hrh.runs_site", { from: periodLabel(d.payRuns.site).split(" – ")[0], to: periodLabel(d.payRuns.site).split(" – ")[1] })} />
              {[office, ojt].map((r) => (
                <RunLine key={r.group} run={r} label={t(`hrh.runs_${r.group}`, { from: periodLabel(r).split(" – ")[0], to: periodLabel(r).split(" – ")[1] })} />
              ))}
            </ul>
          </Tile>

          <Tile title={t("hrh.attendance")} to="/attendance" linkLabel={open}>
            <Count value={d.attendance.needsAttention} unit={t("hrh.attendance_unit")} hot />
            {d.attendance.needsAttention === 0 ? nothing : (
              <ul className="hrh-lines">
                <Line>{t("hrh.att_clock", { count: d.attendance.clockSuspect })}</Line>
                <Line>{t("hrh.att_late", { count: d.attendance.lateSync })}</Line>
                <Line>{t("hrh.att_review", { count: d.attendance.hrReview })}</Line>
              </ul>
            )}
          </Tile>

          <Tile title={t("hrh.cash")} to="/payroll/cash-advances" linkLabel={open}>
            <Count value={d.cashAdvances.waitingApproval} unit={t("hrh.cash_unit")} hot />
            <ul className="hrh-lines"><Line hot={d.cashAdvances.waitingRelease > 0}>{t("hrh.cash_release", { count: d.cashAdvances.waitingRelease })}</Line></ul>
          </Tile>

          <Tile title={t("hrh.disputes")} to="/payroll/disputes" linkLabel={open}>
            <Count value={d.disputes.withHr} unit={t("hrh.disputes_unit")} hot />
            <ul className="hrh-lines"><Line hot={d.disputes.overdue > 0}>{t("hrh.disputes_overdue", { days: d.disputes.dueDays, count: d.disputes.overdue })}</Line></ul>
          </Tile>

          <Tile title={t("hrh.office")} to="/payroll/office-attendance" linkLabel={open}>
            <Count value={d.officeAttendance.incompleteDays} unit={t("hrh.office_unit")} hot />
            <ul className="hrh-lines"><Line>{t("hrh.office_period", { from: periodLabel(d.officeAttendance).split(" – ")[0], to: periodLabel(d.officeAttendance).split(" – ")[1] })}</Line></ul>
          </Tile>

          <Tile title={t("hrh.workforce")} to="/hr/workers" linkLabel={open}>
            <Count value={Object.values(d.workforce.byGroup).reduce((n, v) => n + v, 0)} unit={t("hrh.workforce_unit")} />
            <dl className="hrh-groups">
              {Object.entries(d.workforce.byGroup).map(([g, n]) => (
                <div key={g}><dt>{t(`pr.group.${g}`)}</dt><dd>{n}</dd></div>
              ))}
            </dl>
            <ul className="hrh-lines"><Line hot={d.workforce.withoutRate > 0}>{t("hrh.workforce_norate", { count: d.workforce.withoutRate })}</Line></ul>
          </Tile>
        </div>
      )}
    </div>
  );
}
