import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  getPayRun, buildPayRun, addPayRunLine, removePayRunLine, submitPayRun, approvePayRun, returnPayRun, releasePayRun,
  markPayRunPaid, markPayslipPaid, uploadReceivedPhoto, openPayRunFile, setWeekNumber,
} from "../../api/payRunsApi";
import { extractErrorMessage } from "../../api/client";
import { useAuth } from "../../context/AuthContext";
import { useLocale } from "../../i18n/LocaleProvider";
import { Banner } from "../../components/ui/Banner";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { Field } from "../../components/ui/Field";
import { peso, pesoFromCentavos } from "../../utils/money";
import { RunStatus, periodLabel } from "./PayRunsPage";
import "./PayRuns.css";

const MANUAL_KINDS = ["allowance", "adjustment", "deduction"];
const EARNING_KINDS = ["regular", "ot", "weekly", "allowance", "adjustment"];
const hundredths = (v) => Math.round(Number(v || 0) * 100);
const fmtHours = (h) => (h === 0 ? "—" : String(h / 100));
const money = (v) => <span className={String(v).startsWith("-") ? "pr-neg" : undefined}>{peso(v)}</span>;

/** What the grid shows for one payslip, from its lines (whole centavos, hours in hundredths). */
function summarise(slip) {
  const days = new Set();
  const sites = new Set();
  let regular = 0; let ot = 0; let late = 0; let ca = 0; let adj = 0;
  for (const l of slip.lines || []) {
    if (l.projectName) sites.add(l.projectName);
    if (l.kind === "regular" && l.workDate) days.add(l.workDate);
    if (l.kind === "regular" && l.unit === "hour") regular += hundredths(l.qty);
    if (l.kind === "ot") ot += hundredths(l.qty);
    if (l.kind === "late") late += hundredths(l.qty);
    if (l.kind === "cash_advance") ca += l.amountCentavos;
    if (l.kind === "adjustment" || l.kind === "allowance") adj += l.amountCentavos;
  }
  return { days: days.size, sites: [...sites], regular, ot, late, ca, adj };
}

function Dialog({ title, onClose, children }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="modal-overlay" role="presentation" onClick={onClose}>
      <div className="modal pr-dialog" role="dialog" aria-modal="true" aria-labelledby="pr-dialog-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="pr-dialog-title" className="modal-title">{title}</h2>
        {children}
      </div>
    </div>
  );
}

function ReturnDialog({ onClose, onSend }) {
  const { t } = useLocale();
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Dialog title={t("pr.return_title")} onClose={onClose}>
      <label htmlFor="pr-return-comment">{t("pr.return_label")}</label>
      <textarea id="pr-return-comment" rows={4} maxLength={500} value={comment} onChange={(e) => setComment(e.target.value)} placeholder={t("pr.return_ph")} />
      <div className="modal-actions">
        <Button variant="secondary" onClick={onClose} disabled={busy}>{t("common.cancel")}</Button>
        <Button variant="danger" disabled={busy || !comment.trim()} onClick={async () => { setBusy(true); await onSend(comment.trim()); setBusy(false); }}>{t("pr.return")}</Button>
      </div>
    </Dialog>
  );
}

function ConfirmRelease({ onClose, onConfirm }) {
  const { t } = useLocale();
  const [busy, setBusy] = useState(false);
  return (
    <Dialog title={t("pr.confirm_release_title")} onClose={onClose}>
      <p>{t("pr.confirm_release_body")}</p>
      <div className="modal-actions">
        <Button variant="secondary" onClick={onClose} disabled={busy}>{t("common.cancel")}</Button>
        <Button disabled={busy} onClick={async () => { setBusy(true); await onConfirm(); setBusy(false); }}>{t("pr.release")}</Button>
      </div>
    </Dialog>
  );
}

function AddLineDialog({ slip, onClose, onSave }) {
  const { t } = useLocale();
  const [kind, setKind] = useState("allowance");
  const [label, setLabel] = useState("");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const amountOk = new RegExp(kind === "adjustment" ? "^-?\\d{1,9}(\\.\\d{1,2})?$" : "^\\d{1,9}(\\.\\d{1,2})?$").test(amount.trim());
  async function submit(e) {
    e.preventDefault();
    setBusy(true); setError("");
    try {
      await onSave({ payslipId: slip.payslipId, kind, label: label.trim(), amount: amount.trim(), reason: reason.trim() });
    } catch (err) {
      setError(extractErrorMessage(err, t("pr.err_action")));
      setBusy(false);
    }
  }
  return (
    <Dialog title={t("pr.add_line_title", { name: slip.fullName })} onClose={onClose}>
      <form onSubmit={submit}>
        <label className="field">
          <span className="field-label">{t("pr.add_kind")}</span>
          <select className="field-control" value={kind} onChange={(e) => setKind(e.target.value)}>
            {MANUAL_KINDS.map((k) => <option key={k} value={k}>{t(`pr.kind.${k}`)}</option>)}
          </select>
        </label>
        <Field label={t("pr.add_label")} required maxLength={120} value={label} onChange={(e) => setLabel(e.target.value)} />
        <Field label={t("pr.add_amount")} required prefix="₱" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)}
          error={amount && !amountOk ? t("pr.add_amount_bad") : ""} />
        {kind === "adjustment" && <p className="pr-note">{t("pr.add_amount_hint")}</p>}
        <Field label={t("pr.add_reason")} required as="textarea" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
        {error && <Banner tone="error" title={error} />}
        <div className="modal-actions">
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>{t("common.cancel")}</Button>
          <Button type="submit" disabled={busy || !label.trim() || !amountOk || !reason.trim()}>{busy ? t("pr.saving") : t("pr.add_line")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

function SourceCell({ line }) {
  const { t } = useLocale();
  if (line.sourceType === "attendance_line" && line.projectId && line.workDate) {
    return <Link className="pr-link" to={`/attendance?week=${line.workDate}&project=${line.projectId}`}>{t("pr.src.attendance_line")}</Link>;
  }
  return <span className="pr-source">{t(`pr.src.${line.sourceType}`)}{line.reason ? `: ${line.reason}` : ""}</span>;
}

// Week# on the payslips: the count of released runs this year + 1. HR can type another number while the run is a Draft.
function WeekNumber({ run, canEdit, onSave }) {
  const { t } = useLocale();
  const [value, setValue] = useState(String(run.weekNumber ?? ""));
  useEffect(() => { setValue(String(run.weekNumber ?? "")); }, [run.weekNumber]);
  if (!canEdit) return <span>{t("pr.week_no")}: {run.weekNumber ?? "—"}</span>;
  const valid = /^\d{1,2}$/.test(value) && Number(value) >= 1 && Number(value) <= 60;
  return (
    <span className="pr-week">
      <label htmlFor="pr-week-input">{t("pr.week_no")}:</label>
      <input id="pr-week-input" className="pr-week-input" inputMode="numeric" value={value} onChange={(e) => setValue(e.target.value)} aria-invalid={!valid} />
      <Button variant="ghost" disabled={!valid || Number(value) === run.weekNumber} onClick={() => onSave(Number(value))}>{t("pr.week_save")}</Button>
    </span>
  );
}

// The payslip side panel: every line, and where it came from.
function SlipPanel({ slip, run, role, onClose, onAddLine, onRemoveLine, onPaid, onPrint }) {
  const { t } = useLocale();
  const isHr = role === "HR & Payroll Officer";
  const isPm = role === "Project Manager";
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function pay() {
    setBusy(true); setError("");
    try {
      const key = file ? await uploadReceivedPhoto(slip.payslipId, file) : undefined;
      await onPaid(slip.payslipId, key);
    } catch (err) {
      setError(extractErrorMessage(err, t("pr.err_action")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="pr-drawer-overlay" role="presentation" onClick={onClose}>
      <aside className="pr-drawer" role="dialog" aria-modal="true" aria-labelledby="pr-slip-title" onClick={(e) => e.stopPropagation()}>
        <header className="pr-drawer-head">
          <div>
            <h2 id="pr-slip-title">{t("pr.panel_title", { name: slip.fullName })}</h2>
            <p>{slip.workerCode} · {periodLabel(run)}</p>
          </div>
          <Button variant="ghost" onClick={onClose}>{t("pr.close")}</Button>
        </header>
        {isPm ? (
          <dl className="pr-sum">
            <div><dt>{t("pr.share")}</dt><dd>{peso(slip.share)}</dd></div>
            {slip.fullView && <>
              <div><dt>{t("pr.gross")}</dt><dd>{peso(slip.gross)}</dd></div>
              <div><dt>{t("pr.deductions")}</dt><dd>{peso(slip.deductions)}</dd></div>
              <div><dt>{t("pr.net")}</dt><dd>{money(slip.net)}</dd></div>
            </>}
          </dl>
        ) : (
          <dl className="pr-sum">
            <div><dt>{t("pr.gross")}</dt><dd>{peso(slip.gross)}</dd></div>
            <div><dt>{t("pr.deductions")}</dt><dd>{peso(slip.deductions)}</dd></div>
            <div><dt>{t("pr.net")}</dt><dd>{money(slip.net)}</dd></div>
            {slip.caBalanceAfter ? <div><dt>{t("pr.ca_balance")}</dt><dd>{money(slip.caBalanceAfter)}</dd></div> : null}
          </dl>
        )}
        <div className="table-scroll">
          <table className="users-table">
            <thead>
              <tr><th>{t("pr.line.date")}</th><th>{t("pr.line.what")}</th><th>{t("pr.line.site")}</th><th className="pr-num">{t("pr.line.amount")}</th><th>{t("pr.line.source")}</th>{isHr && run.status === "Draft" ? <th /> : null}</tr>
            </thead>
            <tbody>
              {slip.lines.map((l) => (
                <tr key={l.lineId}>
                  <td>{l.workDate ? new Date(`${l.workDate}T00:00:00Z`).toLocaleDateString("en-PH", { timeZone: "UTC", month: "short", day: "numeric" }) : "—"}</td>
                  <td>{t(`pr.kind.${l.kind}`)}{l.kind !== "rounding" && l.label !== t(`pr.kind.${l.kind}`) ? <><br /><span className="pr-source">{l.label}{l.unit !== "amount" ? ` · ${Number(l.qty)} ${t(`pr.unit.${l.unit}`)}` : ""}</span></> : null}</td>
                  <td>{l.projectName || "—"}</td>
                  <td className="pr-num">{EARNING_KINDS.includes(l.kind) || l.kind === "rounding" ? money(l.amount) : <span>−{peso(l.amount)}</span>}</td>
                  <td><SourceCell line={l} /></td>
                  {isHr && run.status === "Draft" ? (
                    <td>{l.sourceType === "manual" ? <Button variant="ghost" onClick={() => onRemoveLine(l.lineId)}>{t("pr.remove_line")}</Button> : null}</td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {isHr && run.status === "Draft" && <div><Button variant="secondary" onClick={() => onAddLine(slip)}>{t("pr.add_line")}</Button></div>}
        {!isPm && ["Released", "Paid"].includes(run.status) && (
          <div><Button variant="secondary" onClick={() => onPrint(`/payslips/${slip.payslipId}.pdf`, `payslip-${slip.workerCode}.pdf`)}>{t("pr.print_slip")}</Button></div>
        )}
        {isHr && run.status === "Released" && (
          <div className="pr-paybox">
            {slip.paidAt ? (
              <>
                <span className="pr-paid">{t("pr.paid_on", { date: new Date(slip.paidAt).toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric" }) })}</span>
                {slip.receivedPhotoUrl && <a className="pr-link" href={slip.receivedPhotoUrl} target="_blank" rel="noreferrer">{t("pr.view_photo")}</a>}
              </>
            ) : (
              <>
                <label className="field">
                  <span className="field-label">{t("pr.received_photo")}</span>
                  <input type="file" accept="image/jpeg,image/png" onChange={(e) => setFile(e.target.files?.[0] || null)} />
                </label>
                {error && <Banner tone="error" title={error} />}
                <div><Button onClick={pay} disabled={busy}>{busy ? t("pr.saving") : t("pr.mark_paid")}</Button></div>
              </>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}

export function PayRunDetailPage() {
  const { id } = useParams();
  const { t } = useLocale();
  const { user } = useAuth();
  const isHr = user.role === "HR & Payroll Officer";
  const isGm = user.role === "General Manager";
  const isPm = user.role === "Project Manager";
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [openSlip, setOpenSlip] = useState(null); // workerId (the payslip id changes on every build)
  const [dialog, setDialog] = useState(null); // "return" | "release" | { addLine: slip }

  const load = useCallback(async () => {
    setError("");
    try {
      setData(await getPayRun(id));
    } catch (err) {
      setError(extractErrorMessage(err, t("pr.err_load_one")));
    }
  }, [id, t]);
  useEffect(() => { load(); }, [load]);

  // One step of the run: show the new state, or the server's reason it is refused.
  async function step(action) {
    setBusy(true); setError("");
    try {
      setData(await action());
      setDialog(null);
    } catch (err) {
      setError(extractErrorMessage(err, t("pr.err_action")));
    } finally {
      setBusy(false);
    }
  }

  // The Excel export and the printed papers: fetched with the sign-in, then opened.
  async function printFile(path, filename) {
    setError("");
    try {
      await openPayRunFile(path, filename, { inline: filename.endsWith(".pdf") });
    } catch (err) {
      setError(extractErrorMessage(err, t("pr.err_download")));
    }
  }

  const rows = useMemo(() => (data?.payslips || []).map((s) => ({ slip: s, ...summarise(s) })), [data]);
  const totals = useMemo(() => rows.reduce((a, r) => ({ days: a.days + r.days, regular: a.regular + r.regular, ot: a.ot + r.ot, late: a.late + r.late, ca: a.ca + r.ca, adj: a.adj + r.adj }), { days: 0, regular: 0, ot: 0, late: 0, ca: 0, adj: 0 }), [rows]);

  if (!data) return <div className="pr-page">{error ? <Banner tone="error" title={error} /> : <p className="dashboard-loading">{t("pr.loading")}</p>}</div>;
  const { run, warnings } = data;
  const slip = openSlip && data.payslips.find((p) => p.workerId === openSlip);

  return (
    <div className="pr-page">
      <p><Link className="pr-link" to="/payroll/runs">← {t("pr.back")}</Link></p>
      <div className="pr-head">
        <div>
          <h1>{t(run.kind === "final" ? "pr.final_title" : "pr.run_title", { group: t(`pr.group.${run.payGroup}`) })}</h1>
          <div className="pr-meta">
            <span>{periodLabel(run)}</span><RunStatus status={run.status} />
            <span>{t("pr.payday")}: {new Date(`${run.payday}T00:00:00Z`).toLocaleDateString("en-PH", { timeZone: "UTC", month: "short", day: "numeric" })}</span>
            {!isPm && <WeekNumber run={run} canEdit={isHr && run.status === "Draft"} onSave={(n) => step(() => setWeekNumber(id, n))} />}
          </div>
        </div>
        <div className="pr-actions">
          {isHr && (run.status === "Draft" || run.status === "Returned") && <Button variant="secondary" disabled={busy} onClick={() => step(() => buildPayRun(run.payGroup, run.startDate))}>{t("pr.build_again")}</Button>}
          {isHr && run.status === "Draft" && <Button disabled={busy || data.payslips.length === 0} onClick={() => step(() => submitPayRun(id))}>{t("pr.submit")}</Button>}
          {isGm && run.status === "Submitted" && <Button variant="danger" disabled={busy} onClick={() => setDialog("return")}>{t("pr.return")}</Button>}
          {isGm && run.status === "Submitted" && <Button disabled={busy} onClick={() => step(() => approvePayRun(id))}>{t("pr.approve")}</Button>}
          {isHr && run.status === "Approved" && <Button disabled={busy} onClick={() => setDialog("release")}>{t("pr.release")}</Button>}
          {isHr && run.status === "Released" && <Button disabled={busy} onClick={() => step(() => markPayRunPaid(id))}>{t("pr.mark_all_paid")}</Button>}
        </div>
      </div>

      {!isPm && (
        <div className="pr-papers" role="group" aria-label={t("pr.papers")}>
          <Button variant="secondary" onClick={() => printFile(`/${id}/export.xlsx`, `payroll-${run.payGroup}-${run.startDate}.xlsx`)}>{t("pr.download_excel")}</Button>
          {["Released", "Paid"].includes(run.status) && (
            <>
              <Button variant="secondary" onClick={() => printFile(`/${id}/payslips.pdf`, "payslips.pdf")}>{t("pr.print_payslips")}</Button>
              <Button variant="secondary" onClick={() => printFile(`/${id}/cash-summary.pdf`, "cash-summary.pdf")}>{t("pr.print_cash")}</Button>
              {(data.receivedSites || []).map((s) => (
                <Button key={s.projectId} variant="secondary" onClick={() => printFile(`/${id}/received/${s.projectId}.pdf`, "received.pdf")}>{t("pr.print_received", { site: s.name })}</Button>
              ))}
            </>
          )}
        </div>
      )}
      {error && <Banner tone="error" title={error} />}
      {run.status === "Returned" && run.returnComment && <Banner tone="warning" title={t("pr.returned_note", { comment: run.returnComment })} />}
      {isPm && <p className="pr-note">{t("pr.pm_note")}</p>}
      {data.receivedCheck && !data.receivedCheck.ok && (
        <Banner tone="warning" title={t("pr.received_mismatch", { net: peso(data.receivedCheck.runNet), sheets: peso(data.receivedCheck.sheets), cash: peso(data.receivedCheck.cash) })} />
      )}

      {warnings.length > 0 && (
        <section className="pr-warnings" aria-labelledby="pr-warn-title">
          <h2 id="pr-warn-title">{t("pr.warnings")}</h2>
          <ul>
            {warnings.map((w) => (
              <li key={w.code}>
                {t(`pr.warn.${w.code}`, { count: w.count })}
                {w.items?.some((i) => i.fullName) && <span className="pr-names"> {[...new Set(w.items.map((i) => i.fullName).filter(Boolean))].slice(0, 6).join(", ")}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {data.payslips.length === 0 ? (
        <Banner tone="empty" title={t("pr.no_slips")}>{t("pr.no_slips_body")}</Banner>
      ) : (
        <Card className="pr-card">
          <div className="table-scroll">
            <table className="users-table">
              <thead>
                <tr>
                  <th>{t("pr.col.code")}</th><th>{t("pr.col.worker")}</th><th>{t("pr.col.sites")}</th>
                  {isPm ? <><th className="pr-num">{t("pr.share")}</th><th className="pr-num">{t("pr.gross")}</th><th className="pr-num">{t("pr.deductions")}</th><th className="pr-num">{t("pr.net")}</th></> : (
                    <>
                      <th className="pr-num">{t("pr.col.days")}</th><th className="pr-num">{t("pr.col.regular")}</th><th className="pr-num">{t("pr.col.ot")}</th>
                      <th className="pr-num">{t("pr.col.late")}</th><th className="pr-num">{t("pr.gross")}</th><th className="pr-num">{t("pr.col.ca")}</th>
                      <th className="pr-num">{t("pr.col.adj")}</th><th className="pr-num">{t("pr.net")}</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody>
                {rows.map(({ slip: s, days, sites, regular, ot, late, ca, adj }) => (
                  <tr key={s.workerId} className="pr-row" tabIndex={0} onClick={() => setOpenSlip(s.workerId)}
                    onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setOpenSlip(s.workerId); } }}
                    aria-label={t("pr.open_slip", { name: s.fullName })}>
                    <td>{s.workerCode}</td>
                    <td>{s.fullName}{s.paidAt && <> <span className="pr-paid">✓ {t("pr.paid")}</span></>}</td>
                    <td>{sites.join(", ") || "—"}</td>
                    {isPm ? <><td className="pr-num">{peso(s.share)}</td><td className="pr-num">{s.fullView ? peso(s.gross) : "—"}</td><td className="pr-num">{s.fullView ? peso(s.deductions) : "—"}</td><td className="pr-num">{s.fullView ? money(s.net) : "—"}</td></> : (
                      <>
                        <td className="pr-num">{days || "—"}</td><td className="pr-num">{fmtHours(regular)}</td><td className="pr-num">{fmtHours(ot)}</td>
                        <td className="pr-num">{fmtHours(late)}</td><td className="pr-num">{peso(s.gross)}</td><td className="pr-num">{ca ? pesoFromCentavos(ca) : "—"}</td>
                        <td className="pr-num">{adj ? pesoFromCentavos(adj) : "—"}</td><td className="pr-num">{money(s.net)}</td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="pr-totals">
                  <td colSpan={3}>{t("pr.totals")} ({data.payslips.length})</td>
                  {isPm ? <><td className="pr-num">{peso(data.totals.share)}</td><td className="pr-num">{peso(data.totals.gross)}</td><td className="pr-num">{peso(data.totals.deductions)}</td><td className="pr-num">{money(data.totals.net)}</td></> : (
                    <>
                      <td className="pr-num">{totals.days}</td><td className="pr-num">{fmtHours(totals.regular)}</td><td className="pr-num">{fmtHours(totals.ot)}</td>
                      <td className="pr-num">{fmtHours(totals.late)}</td><td className="pr-num">{peso(data.totals.gross)}</td><td className="pr-num">{pesoFromCentavos(totals.ca)}</td>
                      <td className="pr-num">{pesoFromCentavos(totals.adj)}</td><td className="pr-num">{money(data.totals.net)}</td>
                    </>
                  )}
                </tr>
              </tfoot>
            </table>
          </div>
        </Card>
      )}

      {slip && (
        <SlipPanel slip={slip} run={run} role={user.role} onClose={() => setOpenSlip(null)}
          onAddLine={(s) => setDialog({ addLine: s })}
          onRemoveLine={(lineId) => step(() => removePayRunLine(id, lineId))}
          onPrint={printFile}
          onPaid={async (payslipId, key) => setData(await markPayslipPaid(payslipId, key))} />
      )}
      {dialog === "return" && <ReturnDialog onClose={() => setDialog(null)} onSend={(c) => step(() => returnPayRun(id, c))} />}
      {dialog === "release" && <ConfirmRelease onClose={() => setDialog(null)} onConfirm={() => step(() => releasePayRun(id))} />}
      {dialog?.addLine && (
        <AddLineDialog slip={dialog.addLine} onClose={() => setDialog(null)}
          onSave={async (body) => { const result = await addPayRunLine(id, body); setData(result); setDialog(null); }} />
      )}
    </div>
  );
}
