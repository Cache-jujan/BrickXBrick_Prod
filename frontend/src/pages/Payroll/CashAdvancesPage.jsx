import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  listPendingAdvances, listAdvancesToRelease, getBalances, approveAdvance, rejectAdvance, uploadSlipPhoto, releaseAdvance,
  getOpeningBalances, saveOpeningBalances,
} from "../../api/cashAdvancesApi";
import { extractErrorMessage } from "../../api/client";
import { useAuth } from "../../context/AuthContext";
import { useLocale } from "../../i18n/LocaleProvider";
import { Banner } from "../../components/ui/Banner";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { peso } from "../../utils/money";
import "./PayRuns.css";

const dayLabel = (iso) => new Date(iso).toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric" });

function Dialog({ title, onClose, children }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="modal-overlay" role="presentation" onClick={onClose}>
      <div className="modal pr-dialog" role="dialog" aria-modal="true" aria-labelledby="ca-dialog-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="ca-dialog-title" className="modal-title">{title}</h2>
        {children}
      </div>
    </div>
  );
}

function ApproveDialog({ request, onClose, onSave }) {
  const { t } = useLocale();
  const [amount, setAmount] = useState(request.requested);
  const [installment, setInstallment] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    setError("");
    try {
      await onSave({ amount, installment: installment.trim() === "" ? undefined : installment });
    } catch (err) {
      setError(extractErrorMessage(err, t("ca.err_save")));
      setBusy(false);
    }
  }
  return (
    <Dialog title={t("ca.approve_title", { name: request.fullName })} onClose={onClose}>
      <p className="pr-note">{t("ca.requested_note", { amount: peso(request.requested) })}</p>
      <label className="field">
        <span className="field-label">{t("ca.amount")}</span>
        <input className="field-control" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </label>
      <label className="field">
        <span className="field-label">{t("ca.installment")}</span>
        <input className="field-control" inputMode="decimal" value={installment} onChange={(e) => setInstallment(e.target.value)} placeholder={t("ca.installment_ph")} />
      </label>
      {error && <Banner tone="error" title={error} />}
      <div className="modal-actions">
        <Button variant="secondary" onClick={onClose} disabled={busy}>{t("common.cancel")}</Button>
        <Button onClick={save} disabled={busy}>{t("ca.approve")}</Button>
      </div>
    </Dialog>
  );
}

function RejectDialog({ request, onClose, onSave }) {
  const { t } = useLocale();
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    setError("");
    try {
      await onSave(reason.trim());
    } catch (err) {
      setError(extractErrorMessage(err, t("ca.err_save")));
      setBusy(false);
    }
  }
  return (
    <Dialog title={t("ca.reject_title", { name: request.fullName })} onClose={onClose}>
      <label htmlFor="ca-reject-reason">{t("ca.reject_label")}</label>
      <textarea id="ca-reject-reason" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
      {error && <Banner tone="error" title={error} />}
      <div className="modal-actions">
        <Button variant="secondary" onClick={onClose} disabled={busy}>{t("common.cancel")}</Button>
        <Button variant="danger" onClick={save} disabled={busy || !reason.trim()}>{t("ca.reject")}</Button>
      </div>
    </Dialog>
  );
}

function ReleaseDialog({ request, onClose, onSave }) {
  const { t } = useLocale();
  const [file, setFile] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    setError("");
    try {
      const key = file ? await uploadSlipPhoto(request.caId, file) : null;
      await onSave(key);
    } catch (err) {
      setError(extractErrorMessage(err, t("ca.err_save")));
      setBusy(false);
    }
  }
  return (
    <Dialog title={t("ca.release_title", { name: request.fullName })} onClose={onClose}>
      <p className="pr-note">{t("ca.release_body", { amount: peso(request.approved) })}</p>
      <label className="field">
        <span className="field-label">{t("ca.slip_photo")}</span>
        <input type="file" accept="image/jpeg,image/png" onChange={(e) => setFile(e.target.files?.[0] || null)} />
      </label>
      {error && <Banner tone="error" title={error} />}
      <div className="modal-actions">
        <Button variant="secondary" onClick={onClose} disabled={busy}>{t("common.cancel")}</Button>
        <Button onClick={save} disabled={busy}>{busy ? t("pr.saving") : t("ca.release")}</Button>
      </div>
    </Dialog>
  );
}

// The balances from the old tracker tab, typed once per person. People who already have one show it and cannot be typed again;
// the list can be printed to compare with the tracker.
function OpeningBalances({ canWrite }) {
  const { t } = useLocale();
  const [workers, setWorkers] = useState(null);
  const [typed, setTyped] = useState({});
  const [filter, setFilter] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setWorkers(await getOpeningBalances()); } catch (err) { setError(extractErrorMessage(err, t("ca.err_load"))); }
  }, [t]);
  useEffect(() => { load(); }, [load]);

  const entries = Object.entries(typed).filter(([, v]) => v.trim() !== "");
  async function save() {
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      await saveOpeningBalances(entries.map(([workerId, amount]) => ({ workerId, amount: amount.trim() })));
      setTyped({});
      setSaved(true);
      await load();
    } catch (err) {
      setError(extractErrorMessage(err, t("ca.err_save")));
    } finally {
      setBusy(false);
    }
  }
  if (!workers) return error ? <Banner tone="error" title={error} /> : <p className="dashboard-loading">{t("pr.loading")}</p>;
  const shown = workers.filter((w) => `${w.fullName} ${w.workerCode}`.toLowerCase().includes(filter.trim().toLowerCase()));
  const withOpening = workers.filter((w) => w.opening !== null);
  return (
    <div>
      <p className="pr-note pr-noprint">{t("ca.opening_note")}</p>
      {error && <Banner tone="error" title={error} />}
      {saved && <Banner tone="success" title={t("ca.opening_saved")} />}
      <div className="pr-toolbar pr-noprint">
        <label className="field">
          <span className="field-label">{t("ca.find_worker")}</span>
          <input className="field-control" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </label>
        {canWrite && <Button onClick={save} disabled={busy || entries.length === 0}>{busy ? t("pr.saving") : t("ca.opening_save", { count: entries.length })}</Button>}
        <Button variant="secondary" onClick={() => window.print()} disabled={withOpening.length === 0}>{t("ca.opening_print")}</Button>
      </div>
      <Card className="pr-card pr-noprint">
        <div className="table-scroll">
          <table className="users-table">
            <thead><tr><th>{t("ca.worker")}</th><th className="pr-num">{t("ca.opening")}</th><th className="pr-num">{t("ca.balance")}</th></tr></thead>
            <tbody>
              {shown.map((w) => (
                <tr key={w.workerId}>
                  <td>{w.fullName} <span className="pr-source">{w.workerCode}</span></td>
                  <td className="pr-num">
                    {w.opening !== null ? peso(w.opening) : canWrite ? (
                      <input className="field-control pr-amount" inputMode="decimal" aria-label={t("ca.opening_for", { name: w.fullName })} value={typed[w.workerId] || ""} onChange={(e) => setTyped((cur) => ({ ...cur, [w.workerId]: e.target.value }))} />
                    ) : "—"}
                  </td>
                  <td className="pr-num">{peso(w.balance)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <div className="pr-printonly">
        <h2>{t("ca.opening_print_title")}</h2>
        <table className="users-table">
          <thead><tr><th>{t("ca.worker")}</th><th className="pr-num">{t("ca.opening")}</th></tr></thead>
          <tbody>{withOpening.map((w) => <tr key={w.workerId}><td>{w.fullName} ({w.workerCode})</td><td className="pr-num">{peso(w.opening)}</td></tr>)}</tbody>
        </table>
      </div>
    </div>
  );
}

function RequestsTable({ rows, mode, canOpen, onApprove, onReject, onRelease }) {
  const { t } = useLocale();
  if (rows.length === 0) return <Banner tone="empty" title={t(mode === "pending" ? "ca.none_pending" : "ca.none_release")} />;
  return (
    <Card className="pr-card">
      <div className="table-scroll">
        <table className="users-table">
          <thead>
            <tr>
              <th>{t("ca.worker")}</th><th>{t("ca.site")}</th><th className="pr-num">{t(mode === "pending" ? "ca.requested" : "ca.approved")}</th>
              {mode === "release" && <th className="pr-num">{t("ca.installment")}</th>}
              <th className="pr-num">{t("ca.balance")}</th><th>{t("ca.note")}</th><th>{t("ca.asked")}</th><th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.caId}>
                <td>{canOpen ? <Link className="pr-link" to={`/hr/workers/${r.workerId}`}>{r.fullName}</Link> : r.fullName}<br /><span className="pr-source">{r.workerCode}</span></td>
                <td>{r.projectName || t("ca.office")}</td>
                <td className="pr-num">{peso(mode === "pending" ? r.requested : r.approved)}</td>
                {mode === "release" && <td className="pr-num">{r.installment ? peso(r.installment) : t("ca.all_next_run")}</td>}
                <td className="pr-num">{peso(r.balance)}</td>
                <td>{r.note || "—"}<br /><span className="pr-source">{r.requestedByName}</span></td>
                <td>{dayLabel(r.requestedAt)}</td>
                <td>
                  <div className="pr-actions">
                    {mode === "pending" && onApprove && <><Button onClick={() => onApprove(r)}>{t("ca.approve")}</Button><Button variant="secondary" onClick={() => onReject(r)}>{t("ca.reject")}</Button></>}
                    {mode === "release" && onRelease && <Button onClick={() => onRelease(r)}>{t("ca.release")}</Button>}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

export function CashAdvancesPage() {
  const { t } = useLocale();
  const { user } = useAuth();
  const isHr = user.role === "HR & Payroll Officer";
  const isGm = user.role === "General Manager";
  const canDecide = isGm || user.role === "Project Manager";
  const tabs = [...(canDecide ? ["pending"] : []), ...(isHr || isGm ? ["release"] : []), "balances", ...(isHr || isGm ? ["opening"] : [])];
  const [tab, setTab] = useState(tabs[0]);
  const [pending, setPending] = useState(null);
  const [toRelease, setToRelease] = useState(null);
  const [balances, setBalances] = useState(null);
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState(null);

  const load = useCallback(async () => {
    setError("");
    try {
      const jobs = [];
      if (canDecide) jobs.push(listPendingAdvances().then(setPending));
      if (isHr || isGm) jobs.push(listAdvancesToRelease().then(setToRelease));
      jobs.push(getBalances().then(setBalances));
      await Promise.all(jobs);
    } catch (err) {
      setError(extractErrorMessage(err, t("ca.err_load")));
    }
  }, [t, canDecide, isHr, isGm]);
  useEffect(() => { load(); }, [load]);

  async function done(action) {
    await action();
    setDialog(null);
    await load();
  }

  return (
    <div className="pr-page">
      <div className="page-header">
        <div className="page-header-text">
          <h1>{t("ca.title")}</h1>
          <p className="page-header-sub">{t("ca.sub")}</p>
        </div>
      </div>
      {error && <Banner tone="error" title={error} />}
      <div className="projects-toolbar">
        <div className="projects-tabs" role="tablist" aria-label={t("ca.title")}>
          {tabs.map((k) => (
            <button key={k} id={`ca-tab-${k}`} type="button" role="tab" aria-selected={tab === k} aria-controls="ca-panel"
              className={"projects-tab" + (tab === k ? " projects-tab-active" : "")} onClick={() => setTab(k)}>
              {t(`ca.tab.${k}`)}{k === "pending" && pending ? ` (${pending.length})` : ""}{k === "release" && toRelease ? ` (${toRelease.length})` : ""}
            </button>
          ))}
        </div>
      </div>
      <div id="ca-panel" role="tabpanel" aria-labelledby={`ca-tab-${tab}`}>
        {tab === "pending" && (pending ? <RequestsTable rows={pending} mode="pending" canOpen={isGm} onApprove={(r) => setDialog({ kind: "approve", r })} onReject={(r) => setDialog({ kind: "reject", r })} /> : !error && <p className="dashboard-loading">{t("pr.loading")}</p>)}
        {tab === "release" && (toRelease ? <RequestsTable rows={toRelease} mode="release" canOpen onRelease={isHr ? (r) => setDialog({ kind: "release", r }) : undefined} /> : !error && <p className="dashboard-loading">{t("pr.loading")}</p>)}
        {tab === "opening" && <OpeningBalances canWrite={isHr} />}
        {tab === "balances" && (balances ? (
          balances.balances.length === 0 ? <Banner tone="empty" title={t("ca.none_balances")} /> : (
            <Card className="pr-card">
              <div className="table-scroll">
                <table className="users-table">
                  <thead><tr><th>{t("ca.worker")}</th><th className="pr-num">{t("ca.balance")}</th><th>{t("ca.last_entry")}</th></tr></thead>
                  <tbody>
                    {balances.balances.map((b) => (
                      <tr key={b.workerId}>
                        <td>{isHr || isGm ? <Link className="pr-link" to={`/hr/workers/${b.workerId}`}>{b.fullName}</Link> : b.fullName} <span className="pr-source">{b.workerCode}</span></td>
                        <td className="pr-num">{peso(b.balance)}</td>
                        <td>{dayLabel(b.lastEntryAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot><tr className="pr-totals"><td>{t("ca.total")}</td><td className="pr-num">{peso(balances.total)}</td><td /></tr></tfoot>
                </table>
              </div>
            </Card>
          )
        ) : !error && <p className="dashboard-loading">{t("pr.loading")}</p>)}
      </div>
      {dialog?.kind === "approve" && <ApproveDialog request={dialog.r} onClose={() => setDialog(null)} onSave={(body) => done(() => approveAdvance(dialog.r.caId, body))} />}
      {dialog?.kind === "reject" && <RejectDialog request={dialog.r} onClose={() => setDialog(null)} onSave={(reason) => done(() => rejectAdvance(dialog.r.caId, reason))} />}
      {dialog?.kind === "release" && <ReleaseDialog request={dialog.r} onClose={() => setDialog(null)} onSave={(key) => done(() => releaseAdvance(dialog.r.caId, key))} />}
    </div>
  );
}
