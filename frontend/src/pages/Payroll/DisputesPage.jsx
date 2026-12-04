import { useCallback, useEffect, useState } from "react";
import { listDisputes, listWorkerDisputes, getDispute, estimateDispute, transitionDispute } from "../../api/disputesApi";
import { extractErrorMessage } from "../../api/client";
import { useAuth } from "../../context/AuthContext";
import { useLocale } from "../../i18n/LocaleProvider";
import { Banner } from "../../components/ui/Banner";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { peso } from "../../utils/money";
import "./PayRuns.css";
import "./Disputes.css";

const STATES = ["PMVerification", "WithHR", "Escalated", "Upheld", "Denied", "Closed"];
const TYPES = ["Attendance", "Overtime", "Late", "Pay", "CashAdvance"];
const HOURS_TYPES = ["Attendance", "Overtime", "Late"];
const HR = "HR & Payroll Officer";
const GM = "General Manager";
const PM = "Project Manager";

const dayText = (d) => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString("en-PH", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }) : "");

function StateBadge({ state }) {
  const { t } = useLocale();
  return <span className={`dsp-state dsp-state-${state}`}>{t(`dsp.state.${state}`)}</span>;
}

// How long it has sat in this state. Overdue ones (older than the limit in Payroll settings) are marked with words, not only colour.
function AgeBadge({ d }) {
  const { t } = useLocale();
  if (!["PMVerification", "WithHR", "Escalated"].includes(d.state)) return null;
  return (
    <span className={"dsp-age" + (d.overdue ? " dsp-age-overdue" : "")}>
      {d.overdue ? `${t("dsp.overdue")} · ` : ""}
      {d.ageDays === 0 ? t("dsp.age_today") : t("dsp.age_days", { count: String(d.ageDays) })}
    </span>
  );
}

function Dialog({ title, onClose, children }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="modal-overlay" role="presentation" onClick={onClose}>
      <div className="modal pr-dialog" role="dialog" aria-modal="true" aria-labelledby="dsp-dialog-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="dsp-dialog-title" className="modal-title">{title}</h2>
        {children}
      </div>
    </div>
  );
}

function Field({ label, value, onChange, hint }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <input className="field-control" inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} />
      {hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  );
}

// Uphold: HR (a hearing at HR) or the General Manager (escalated). The estimate shows what the next payslip gets before anything is saved.
function UpholdDialog({ dispute, onClose, onDone }) {
  const { t } = useLocale();
  const hours = HOURS_TYPES.includes(dispute.type);
  const [f, setF] = useState({ deltaRegularHours: "", deltaOtHours: "", deltaLateMinutes: "", amount: "", refund: "" });
  const [comment, setComment] = useState("");
  const [estimate, setEstimate] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (k) => (v) => { setF((cur) => ({ ...cur, [k]: v })); setEstimate(null); };
  const body = () => {
    const out = {};
    for (const [k, v] of Object.entries(f)) if (String(v).trim() !== "") out[k] = String(v).trim();
    return out;
  };
  async function work() {
    setBusy(true); setError("");
    try { setEstimate(await estimateDispute(dispute.disputeId, body())); }
    catch (err) { setEstimate(null); setError(extractErrorMessage(err, t("dsp.err_action"))); }
    finally { setBusy(false); }
  }
  async function save() {
    setBusy(true); setError("");
    try {
      await transitionDispute(dispute.disputeId, { toState: "Upheld", comment: comment.trim(), correction: body() });
      await onDone();
    } catch (err) {
      setError(extractErrorMessage(err, t("dsp.err_action")));
      setBusy(false);
    }
  }
  const estimateText = !estimate ? null
    : estimate.kind === "cash_advance"
      ? [t("dsp.estimate_ledger", { amount: peso(estimate.amount) }), estimate.refund ? t("dsp.estimate_refund", { amount: peso(estimate.refund) }) : null].filter(Boolean).join(" ")
      : t("dsp.estimate", { amount: peso(estimate.amount) });
  return (
    <Dialog title={t("dsp.uphold_title", { name: dispute.workerName })} onClose={onClose}>
      {hours ? (
        <>
          <Field label={t("dsp.f_regular")} value={f.deltaRegularHours} onChange={set("deltaRegularHours")} />
          <Field label={t("dsp.f_ot")} value={f.deltaOtHours} onChange={set("deltaOtHours")} />
          <Field label={t("dsp.f_late")} value={f.deltaLateMinutes} onChange={set("deltaLateMinutes")} />
        </>
      ) : (
        <>
          <Field label={dispute.type === "Pay" ? t("dsp.f_amount") : t("dsp.f_ledger")} value={f.amount} onChange={set("amount")} />
          {dispute.type === "CashAdvance" ? <Field label={t("dsp.f_refund")} value={f.refund} onChange={set("refund")} /> : null}
        </>
      )}
      <div className="dsp-estimate" aria-live="polite">
        <Button variant="secondary" onClick={work} disabled={busy}>{t("dsp.estimate_btn")}</Button>
        {estimateText ? <strong>{estimateText}</strong> : null}
      </div>
      <label htmlFor="dsp-uphold-comment">{t("dsp.reason")}</label>
      <textarea id="dsp-uphold-comment" rows={3} maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} />
      {error && <Banner tone="error" title={error} />}
      <div className="modal-actions">
        <Button variant="secondary" onClick={onClose} disabled={busy}>{t("dsp.cancel")}</Button>
        <Button onClick={save} disabled={busy || !comment.trim() || !estimate}>{t("dsp.act.uphold")}</Button>
      </div>
    </Dialog>
  );
}

// A comment-only step: deny, escalate, or the Project Manager's confirm / disagree.
function CommentDialog({ title, required, label, actionLabel, danger, onClose, onSave }) {
  const { t } = useLocale();
  const [comment, setComment] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true); setError("");
    try { await onSave(comment.trim()); }
    catch (err) { setError(extractErrorMessage(err, t("dsp.err_action"))); setBusy(false); }
  }
  return (
    <Dialog title={title} onClose={onClose}>
      <label htmlFor="dsp-comment">{label}</label>
      <textarea id="dsp-comment" rows={3} maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} />
      {error && <Banner tone="error" title={error} />}
      <div className="modal-actions">
        <Button variant="secondary" onClick={onClose} disabled={busy}>{t("dsp.cancel")}</Button>
        <Button variant={danger ? "danger" : undefined} onClick={save} disabled={busy || (required && !comment.trim())}>{actionLabel}</Button>
      </div>
    </Dialog>
  );
}

function Detail({ id, onClose, onChanged }) {
  const { t, formatDate } = useLocale();
  const { user } = useAuth();
  const [d, setD] = useState(null);
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState(null);
  const load = useCallback(() => getDispute(id).then(setD).catch((err) => setError(extractErrorMessage(err, t("dsp.err_load")))), [id, t]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape" && !dialog) onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, dialog]);

  const role = user?.role;
  const step = async (body) => { await transitionDispute(id, body); setDialog(null); await load(); onChanged(); };
  const done = async () => { setDialog(null); await load(); onChanged(); };

  const actions = [];
  if (d) {
    if (d.state === "PMVerification" && role === PM) {
      actions.push(<Button key="c" onClick={() => setDialog("confirm")}>{t("dsp.act.confirm")}</Button>);
      actions.push(<Button key="d" variant="secondary" onClick={() => setDialog("disagree")}>{t("dsp.act.disagree")}</Button>);
    }
    if ((d.state === "WithHR" && role === HR) || (d.state === "Escalated" && role === GM)) {
      actions.push(<Button key="u" onClick={() => setDialog("uphold")}>{t("dsp.act.uphold")}</Button>);
      actions.push(<Button key="n" variant="danger" onClick={() => setDialog("deny")}>{t("dsp.act.deny")}</Button>);
    }
    if (d.state === "Denied" && role === HR && !d.escalatedOnce) {
      actions.push(<Button key="e" variant="secondary" onClick={() => setDialog("escalate")}>{t("dsp.act.escalate")}</Button>);
    }
  }
  const o = d?.original || {};

  return (
    <div className="pr-drawer-overlay" role="presentation" onClick={onClose}>
      <aside className="pr-drawer" role="dialog" aria-modal="true" aria-label={t("dsp.title")} onClick={(e) => e.stopPropagation()}>
        <div className="pr-drawer-head">
          <div>
            <h2>{d ? d.workerName : t("dsp.title")}</h2>
            {d ? <p>{[t(`dsp.type.${d.type}`), dayText(d.workDate), d.projectName].filter(Boolean).join(" · ")}</p> : null}
          </div>
          <Button variant="secondary" onClick={onClose}>{t("dsp.close")}</Button>
        </div>
        {error && <Banner tone="error" title={error} />}
        {!d && !error ? <p className="pr-note">{t("common.loading")}</p> : null}
        {d ? (
          <>
            <div className="dsp-badges"><StateBadge state={d.state} /><AgeBadge d={d} /></div>
            <div className="dsp-compare">
              <section aria-labelledby="dsp-claim-h">
                <h3 id="dsp-claim-h">{t("dsp.claim_title")}</h3>
                <p className="dsp-claim">{d.claim}</p>
                {d.claimedHours !== null && d.claimedHours !== undefined ? <p className="pr-source">{d.claimedHours} h</p> : null}
                {d.claimedAmount ? <p className="pr-source">{peso(d.claimedAmount)}</p> : null}
                {d.note ? <p className="pr-source">{d.note}</p> : null}
                <p className="pr-source">{t("dsp.filed_by", { name: d.filedByName })} · {formatDate ? formatDate(d.filedAt) : dayText(String(d.filedAt).slice(0, 10))}</p>
                {o.claimPhotoUrl ? <img className="dsp-photo" src={o.claimPhotoUrl} alt={t("dsp.claim_photo")} /> : null}
              </section>
              <section aria-labelledby="dsp-orig-h">
                <h3 id="dsp-orig-h">{t("dsp.original_title")}</h3>
                {o.line
                  ? <p>{t("dsp.recorded", { regular: o.line.regularHours ?? 0, ot: o.line.otHours ?? 0, late: o.line.lateMinutes ?? 0 })}</p>
                  : HOURS_TYPES.includes(d.type) ? <p className="pr-source">{t("dsp.original_none")}</p> : null}
                {o.photos?.length ? (
                  <div className="dsp-photos" aria-label={t("dsp.photos")}>
                    {o.photos.filter((p) => p.url).map((p) => <img key={p.photoId} className="dsp-photo" src={p.url} alt={t("dsp.photos")} />)}
                  </div>
                ) : null}
                {o.payslipLines?.length ? (
                  <table className="users-table">
                    <caption className="pr-source">{t("dsp.payslip_lines")}</caption>
                    <tbody>{o.payslipLines.map((l, i) => <tr key={i}><td>{l.label}</td><td className="pr-num">{peso(l.amount)}</td></tr>)}</tbody>
                  </table>
                ) : null}
                {o.caBalance !== undefined ? <p className="pr-source">{t("dsp.ca_balance", { amount: peso(o.caBalance) })}</p> : null}
                {o.correction ? <p>{t("dsp.correction_made", { regular: o.correction.deltaRegularHours, ot: o.correction.deltaOtHours, late: o.correction.deltaLateMinutes, reason: o.correction.reason })}</p> : null}
              </section>
            </div>
            {d.pmConfirmed !== null && d.pmConfirmed !== undefined ? <p className="pr-note">{d.pmConfirmed ? t("dsp.pm_said_yes") : t("dsp.pm_said_no")}</p> : null}
            <section aria-labelledby="dsp-time-h">
              <h3 id="dsp-time-h">{t("dsp.timeline")}</h3>
              <ol className="dsp-timeline">
                {d.events.map((e, i) => (
                  <li key={i}>
                    <strong>{t(`dsp.state.${e.to}`)}</strong> · {e.actorName} · {new Date(e.at).toLocaleString("en-PH")}
                    {e.comment ? <div>{e.comment}</div> : null}
                  </li>
                ))}
              </ol>
            </section>
            {actions.length ? <div className="pr-actions">{actions}</div> : null}
          </>
        ) : null}
        {dialog === "confirm" && <CommentDialog title={t("dsp.confirm_title", { name: d.workerName })} label={t("dsp.comment")} required actionLabel={t("dsp.act.confirm")} onClose={() => setDialog(null)} onSave={(c) => step({ toState: "WithHR", confirms: true, comment: c })} />}
        {dialog === "disagree" && <CommentDialog title={t("dsp.confirm_title", { name: d.workerName })} label={t("dsp.comment")} required danger actionLabel={t("dsp.act.disagree")} onClose={() => setDialog(null)} onSave={(c) => step({ toState: "WithHR", confirms: false, comment: c })} />}
        {dialog === "deny" && <CommentDialog title={t("dsp.deny_title", { name: d.workerName })} label={t("dsp.reason")} required danger actionLabel={t("dsp.act.deny")} onClose={() => setDialog(null)} onSave={(c) => step({ toState: "Denied", comment: c })} />}
        {dialog === "escalate" && <CommentDialog title={t("dsp.escalate_title", { name: d.workerName })} label={t("dsp.comment")} actionLabel={t("dsp.act.escalate")} onClose={() => setDialog(null)} onSave={(c) => step({ toState: "Escalated", comment: c })} />}
        {dialog === "uphold" && <UpholdDialog dispute={d} onClose={() => setDialog(null)} onDone={done} />}
      </aside>
    </div>
  );
}

function Table({ rows, onOpen }) {
  const { t } = useLocale();
  if (!rows.length) return <Banner tone="empty" title={t("dsp.empty")} />;
  return (
    <div className="table-scroll">
      <table className="users-table">
        <thead>
          <tr>
            <th scope="col">{t("dsp.col.worker")}</th><th scope="col">{t("dsp.col.type")}</th><th scope="col">{t("dsp.col.day")}</th>
            <th scope="col">{t("dsp.col.site")}</th><th scope="col">{t("dsp.col.state")}</th><th scope="col">{t("dsp.col.age")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((d) => (
            <tr key={d.disputeId} className="pr-row" tabIndex={0} onClick={() => onOpen(d.disputeId)} onKeyDown={(e) => { if (e.key === "Enter") onOpen(d.disputeId); }}>
              <td>{d.workerName}<div className="pr-source">{d.workerCode}</div></td>
              <td>{t(`dsp.type.${d.type}`)}</td>
              <td>{dayText(d.workDate)}</td>
              <td>{d.projectName || ""}</td>
              <td><StateBadge state={d.state} /></td>
              <td><AgeBadge d={d} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function DisputesPage() {
  const { t } = useLocale();
  const { user } = useAuth();
  const [state, setState] = useState(user?.role === PM ? "PMVerification" : user?.role === GM ? "Escalated" : "WithHR");
  const [type, setType] = useState("");
  const [overdue, setOverdue] = useState(false);
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(null);
  const load = useCallback(() => {
    setError("");
    listDisputes({ state, type, overdue }).then((r) => setRows(r.disputes)).catch((err) => setError(extractErrorMessage(err, t("dsp.err_load"))));
  }, [state, type, overdue, t]);
  useEffect(() => { load(); }, [load]);

  return (
    <div className="pr-page">
      <div className="pr-head">
        <div>
          <h1>{t("dsp.title")}</h1>
          <p className="pr-note">{user?.role === PM ? t("dsp.sub_pm") : t("dsp.sub")}</p>
        </div>
      </div>
      <div className="projects-tabs" role="tablist" aria-label={t("dsp.col.state")}>
        {["", ...STATES].map((s) => (
          <button key={s || "all"} type="button" role="tab" aria-selected={state === s}
            className={"projects-tab" + (state === s ? " projects-tab-active" : "")} onClick={() => setState(s)}>
            {s ? t(`dsp.state.${s}`) : t("dsp.all")}
          </button>
        ))}
      </div>
      <div className="pr-toolbar">
        <label className="field">
          <span className="field-label">{t("dsp.col.type")}</span>
          <select className="field-control" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">{t("dsp.filter_type")}</option>
            {TYPES.map((k) => <option key={k} value={k}>{t(`dsp.type.${k}`)}</option>)}
          </select>
        </label>
        <label className="dsp-check">
          <input type="checkbox" checked={overdue} onChange={(e) => setOverdue(e.target.checked)} /> {t("dsp.filter_overdue")}
        </label>
      </div>
      {error && <Banner tone="error" title={error} />}
      <Card className="pr-card">{rows ? <Table rows={rows} onOpen={setOpen} /> : !error ? <p className="pr-note">{t("common.loading")}</p> : null}</Card>
      {open ? <Detail id={open} onClose={() => setOpen(null)} onChanged={load} /> : null}
    </div>
  );
}

// The Disputes tab on a worker's profile (HR, General Manager).
export function WorkerDisputes({ workerId }) {
  const { t } = useLocale();
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(null);
  const load = useCallback(() => {
    listWorkerDisputes(workerId).then((r) => setRows(r.disputes)).catch((err) => setError(extractErrorMessage(err, t("dsp.err_load"))));
  }, [workerId, t]);
  useEffect(() => { load(); }, [load]);
  return (
    <>
      {error && <Banner tone="error" title={error} />}
      {rows && rows.length === 0 ? <Banner tone="empty" title={t("dsp.profile_empty")} /> : null}
      {rows && rows.length > 0 ? <Table rows={rows} onOpen={setOpen} /> : null}
      {open ? <Detail id={open} onClose={() => setOpen(null)} onChanged={load} /> : null}
    </>
  );
}
