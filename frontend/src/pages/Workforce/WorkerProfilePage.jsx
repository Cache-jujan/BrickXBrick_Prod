import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { useLocale } from "../../i18n/LocaleProvider";
import { Banner } from "../../components/ui/Banner";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { BackLink } from "../../components/ui/BackLink";
import { extractErrorMessage } from "../../api/client";
import { getWorker, listOpenProjects } from "../../api/workforceApi";
import { peso as ledgerPeso } from "../../utils/money";
import { getWorkerLedger, writeOffBalance } from "../../api/cashAdvancesApi";
import { buildFinalPay } from "../../api/payRunsApi";
import { Link } from "react-router-dom";
import "../Payroll/PayRuns.css";
import { WorkerDisputes } from "../Payroll/DisputesPage";
import { RehireDialog, TransferDialog, SeparateDialog, RateDialog } from "./WorkerDialogs";
import { pesosForDisplay, SEPARATION_REASONS, todayString } from "./workforceUi";
import "./Workforce.css";

const TABS = ["employment", "rates", "assignments", "attendance", "payslips", "advances", "disputes"];
const COMING = ["attendance", "payslips"];

function AdvancesTab({ workerId }) {
  const { t, formatDate } = useLocale();
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [writeOff, setWriteOff] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    getWorkerLedger(workerId).then(setData).catch((err) => setError(extractErrorMessage(err, t("ca.err_load"))));
  }, [workerId, t]);
  useEffect(() => { load(); }, [load]);
  async function submitWriteOff(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await writeOffBalance(workerId, writeOff.amount.trim(), writeOff.reason.trim());
      setWriteOff(null);
      load();
    } catch (err) {
      setError(extractErrorMessage(err, t("ca.err_save")));
    } finally {
      setBusy(false);
    }
  }
  if (error) return <Banner tone="error" title={error} />;
  if (!data) return <p className="dashboard-loading">{t("pr.loading")}</p>;
  return (
    <Card>
      <p className="wf-ledger-balance">{t("ca.balance")}: <strong>{ledgerPeso(data.balance)}</strong>{data.pendingRequests ? ` · ${t("ca.pending_requests", { count: data.pendingRequests })}` : ""}</p>
      {user?.role === "General Manager" && Number(data.balance) > 0 && !writeOff && <Button variant="danger" onClick={() => setWriteOff({ amount: data.balance, reason: "" })}>{t("ca.write_off")}</Button>}
      {writeOff && (
        <form onSubmit={submitWriteOff} className="pr-toolbar" noValidate>
          <label className="field"><span className="field-label">{t("ca.amount")}</span><input className="field-control" inputMode="decimal" value={writeOff.amount} onChange={(e) => setWriteOff({ ...writeOff, amount: e.target.value })} /></label>
          <label className="field"><span className="field-label">{t("ca.reason")}</span><input className="field-control" required maxLength={500} value={writeOff.reason} onChange={(e) => setWriteOff({ ...writeOff, reason: e.target.value })} /></label>
          <Button type="submit" variant="danger" disabled={busy || !writeOff.reason.trim()}>{t("ca.write_off_confirm")}</Button>
          <Button variant="secondary" onClick={() => setWriteOff(null)} disabled={busy}>{t("common.cancel")}</Button>
        </form>
      )}
      {data.entries.length === 0 ? <Banner tone="empty" title={t("ca.none_ledger")} /> : (
        <div className="table-scroll">
          <table className="users-table">
            <thead><tr><th>{t("ca.when")}</th><th>{t("ca.entry")}</th><th>{t("ca.reason")}</th><th>{t("ca.amount")}</th><th>{t("ca.balance")}</th></tr></thead>
            <tbody>
              {data.entries.map((e) => (
                <tr key={e.entryId}><td>{formatDate(e.createdAt)}</td><td>{t(`ca.kind.${e.kind}`)}</td><td>{e.reason || "—"}</td><td>{ledgerPeso(e.amount)}</td><td>{ledgerPeso(e.balanceAfter)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

export function WorkerProfilePage() {
  const { id } = useParams();
  const { t, formatDate, formatPeso } = useLocale();
  const { user } = useAuth();
  const canWrite = user?.role === "HR & Payroll Officer";
  const [worker, setWorker] = useState(null);
  const [projects, setProjects] = useState([]);
  const [error, setError] = useState("");
  const [tab, setTab] = useState("employment");
  const [dialog, setDialog] = useState(null);
  const [finalBusy, setFinalBusy] = useState(false);
  const navigate = useNavigate();
  async function buildFinal() {
    setFinalBusy(true);
    setError("");
    try {
      const built = await buildFinalPay(id);
      navigate(`/payroll/runs/${built.run.runId}`);
    } catch (err) {
      setError(extractErrorMessage(err, t("wf.final_failed")));
      setFinalBusy(false);
    }
  }

  const load = useCallback(async () => {
    setError("");
    try { setWorker(await getWorker(id)); } catch (err) { setError(extractErrorMessage(err, t("wf.load_failed"))); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { listOpenProjects().then(setProjects).catch(() => setProjects([])); }, []);

  const reasonText = (r) => { const hit = SEPARATION_REASONS.find(([v]) => v === r); return hit ? t(hit[1]) : r; };
  const date = (d) => (d ? formatDate(d) : "—");
  const peso = (text) => formatPeso(pesosForDisplay(text), { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  if (error) {
    return <div className="wf-page"><BackLink to="/hr/workers">{t("wf.back_to_list")}</BackLink><Banner tone="error" title={error} action={<Button variant="secondary" onClick={load}>{t("wf.retry")}</Button>} /></div>;
  }
  if (!worker) return <div className="wf-page"><p className="dashboard-loading">{t("common.loading")}</p></div>;

  // The rate in force today: the newest one that has already started (a future-dated rate is not current yet).
  const today = todayString();
  const currentRate = worker.rates.find((r) => r.effectiveDate <= today) || worker.rates[0];
  const openAssignment = worker.assignments.find((a) => !a.toDate);
  const openStint = worker.stints.find((s) => !s.endDate);
  const employed = worker.status === "active" && openStint;
  const done = () => { setDialog(null); load(); };

  return (
    <div className="wf-page">
      <BackLink to="/hr/workers">{t("wf.back_to_list")}</BackLink>
      <header className="wf-head">
        <div className="wf-head-main">
          <p className="wf-head-code">{worker.workerCode}</p>
          <h1>{worker.fullName}</h1>
          {worker.nickname && <p className="wf-head-nick">“{worker.nickname}”</p>}
        </div>
        <dl className="wf-facts">
          <div><dt>{t("wf.status_col")}</dt><dd><span className={`wf-status wf-status-${worker.status}`}>{t(`wf.status.${worker.status}`)}</span></dd></div>
          <div><dt>{t("wf.current_rate")}</dt><dd>{currentRate ? `${peso(currentRate.rate)} ${t(currentRate.rateKind === "daily" ? "wf.per_day" : "wf.per_week")}` : "—"}</dd></div>
          {Number(worker.caBalance) !== 0 ? <div><dt>{t("wf.ca_owed")}</dt><dd>{peso(worker.caBalance)}</dd></div> : null}
          <div><dt>{t("wf.current_site")}</dt><dd>{openAssignment ? openAssignment.projectName : "—"}</dd></div>
        </dl>
      </header>

      {canWrite && (
        <div className="wf-actions" role="group" aria-label={t("wf.actions")}>
          {employed && <Button variant="secondary" onClick={() => setDialog("transfer")}>{t("wf.transfer")}</Button>}
          {employed && <Button variant="secondary" onClick={() => setDialog("rate")}>{t("wf.change_rate")}</Button>}
          {employed && <Button variant="danger" onClick={() => setDialog("separate")}>{t("wf.separate")}</Button>}
          {!employed && !worker.finalPay && <Button variant="secondary" onClick={buildFinal} disabled={finalBusy}>{t("wf.build_final")}</Button>}
          {!employed && <Button onClick={() => setDialog("rehire")}>{t("wf.rehire")}</Button>}
        </div>
      )}
      {!canWrite && <Banner tone="info">{t("wf.read_only")}</Banner>}
      {worker.finalPay && !["Released", "Paid"].includes(worker.finalPay.status) && (
        <Banner tone="info" title={t("wf.final_pending")}>
          <Link className="pr-link" to={`/payroll/runs/${worker.finalPay.runId}`}>{t("wf.final_open")}</Link>
        </Banner>
      )}

      <div className="projects-toolbar">
        <div className="projects-tabs" role="tablist" aria-label={t("wf.tabs")}>
          {TABS.map((k) => (
            <button key={k} id={`wf-tab-${k}`} type="button" role="tab" aria-selected={tab === k} aria-controls="wf-panel"
              className={"projects-tab" + (tab === k ? " projects-tab-active" : "")} onClick={() => setTab(k)}>
              {t(`wf.tab.${k}`)}
            </button>
          ))}
        </div>
      </div>

      <div id="wf-panel" role="tabpanel" aria-labelledby={`wf-tab-${tab}`}>
        {tab === "employment" && (
          <Card className="wf-card">
            <div className="table-scroll">
              <table className="users-table">
                <thead><tr><th>{t("wf.start_date")}</th><th>{t("wf.last_day")}</th><th>{t("wf.pay_group")}</th><th>{t("wf.position")}</th><th>{t("wf.reason")}</th></tr></thead>
                <tbody>
                  {worker.stints.map((s) => (
                    <tr key={s.stintId}>
                      <td>{date(s.startDate)}</td>
                      <td>{s.endDate ? date(s.endDate) : t("wf.present")}</td>
                      <td>{t(`wf.group.${s.payGroup}`)}</td>
                      <td>{s.position || "—"}</td>
                      <td>{s.separationReason ? `${reasonText(s.separationReason)}${s.separationNote ? ` — ${s.separationNote}` : ""}` : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {(worker.contactNumber || worker.biometricCode) && (
              <p className="wf-meta">
                {worker.contactNumber && <span>{t("wf.contact")}: {worker.contactNumber}</span>}
                {worker.biometricCode && <span>{t("wf.biometric")}: {worker.biometricCode}</span>}
              </p>
            )}
          </Card>
        )}
        {tab === "rates" && (
          <Card className="wf-card">
            <div className="table-scroll">
              <table className="users-table">
                <thead><tr><th>{t("wf.effective_date")}</th><th>{t("wf.rate_kind")}</th><th className="num">{t("wf.amount")}</th><th>{t("wf.reason")}</th></tr></thead>
                <tbody>
                  {worker.rates.map((r) => (
                    <tr key={r.rateId}><td>{date(r.effectiveDate)}</td><td>{t(`wf.kind.${r.rateKind}`)}</td><td className="num">{peso(r.rate)}</td><td>{r.reason || "—"}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="wf-meta">{t("wf.rates_note")}</p>
          </Card>
        )}
        {tab === "assignments" && (
          <Card className="wf-card">
            {worker.assignments.length === 0 ? <p className="wf-meta">{t("wf.no_assignments")}</p> : (
              <div className="table-scroll">
                <table className="users-table">
                  <thead><tr><th>{t("wf.site")}</th><th>{t("wf.from_date")}</th><th>{t("wf.to_date")}</th></tr></thead>
                  <tbody>
                    {worker.assignments.map((a) => (
                      <tr key={a.assignmentId}><td>{a.projectName}</td><td>{date(a.fromDate)}</td><td>{a.toDate ? date(a.toDate) : t("wf.present")}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        )}
        {tab === "advances" && <AdvancesTab workerId={id} />}
        {tab === "disputes" && <WorkerDisputes workerId={id} />}
        {COMING.includes(tab) && <Banner tone="empty" title={t("wf.coming_soon")}>{t("wf.coming_soon_body")}</Banner>}
      </div>

      {dialog === "transfer" && <TransferDialog worker={worker} projects={projects} currentProjectId={openAssignment?.projectId} onClose={() => setDialog(null)} onDone={done} />}
      {dialog === "separate" && <SeparateDialog worker={worker} onClose={() => setDialog(null)} onDone={done} />}
      {dialog === "rate" && <RateDialog worker={worker} currentRate={currentRate ? `${peso(currentRate.rate)} ${t(currentRate.rateKind === "daily" ? "wf.per_day" : "wf.per_week")}` : "—"} currentKind={currentRate?.rateKind === "flat_weekly" ? "flat_weekly" : "daily"} payGroup={worker.stints[0]?.payGroup} onClose={() => setDialog(null)} onDone={done} />}
      {dialog === "rehire" && <RehireDialog worker={worker} caBalance={worker.caBalance} projects={projects} onClose={() => setDialog(null)} onDone={done} />}
    </div>
  );
}
