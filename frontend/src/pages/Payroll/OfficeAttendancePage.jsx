import { useCallback, useEffect, useMemo, useState } from "react";
import { getOfficeGrid, previewPunchFile, commitPunchFile, addManualPunch, markOfficeDay } from "../../api/officeAttendanceApi";
import { extractErrorMessage } from "../../api/client";
import { useAuth } from "../../context/AuthContext";
import { useLocale } from "../../i18n/LocaleProvider";
import { Banner } from "../../components/ui/Banner";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import "./PayRuns.css";
import "./OfficeAttendance.css";

const HR = "HR & Payroll Officer";
const PUNCH_TYPES = ["IN", "OUT", "BREAK_OUT", "BREAK_IN", "OT_IN", "OT_OUT"];
const pad = (n) => String(n).padStart(2, "0");
const iso = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

// The semi-monthly period that holds today: 1st-15th or 16th-last day.
function currentPeriod() {
  const now = new Date();
  const y = now.getFullYear(); const m = now.getMonth();
  const first = now.getDate() <= 15;
  return { from: iso(new Date(Date.UTC(y, m, first ? 1 : 16))), to: iso(new Date(Date.UTC(y, m, first ? 15 : new Date(y, m + 1, 0).getDate()))) };
}
function eachDay(from, to) {
  const out = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86400000) out.push(iso(new Date(t)));
  return out;
}
const dayShort = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-PH", { timeZone: "UTC", month: "short", day: "numeric" });
const weekday = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-PH", { timeZone: "UTC", weekday: "short" });

function Dialog({ title, onClose, children }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="modal-overlay" role="presentation" onClick={onClose}>
      <div className="modal pr-dialog" role="dialog" aria-modal="true" aria-labelledby="oa-dialog-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="oa-dialog-title" className="modal-title">{title}</h2>
        {children}
      </div>
    </div>
  );
}

function Flags({ flags }) {
  const { t } = useLocale();
  return flags.map((f) => <span key={f} className="oa-flag">{t(`oa.flag.${f}`)}</span>);
}

function Result({ d }) {
  const { t } = useLocale();
  return (
    <span className="oa-result">
      <span className={`oa-status oa-status-${d.status}`}>{t(`oa.status.${d.status}`)}</span>
      {Number(d.regularHours) > 0 ? <span>{t("oa.hours", { hours: d.regularHours })}</span> : null}
      {Number(d.lateMinutes) > 0 ? <span className="oa-late">{t("oa.late", { minutes: d.lateMinutes })}</span> : null}
      {Number(d.otHours) > 0 ? <span>{t("oa.ot", { hours: d.otHours })}</span> : null}
    </span>
  );
}

// Add a punch (a MANUAL punch with a reason) or mark the day absent or on leave.
function EntryDialog({ mode, person, day, onClose, onDone }) {
  const { t } = useLocale();
  const [time, setTime] = useState(`${day} 08:00`);
  const [type, setType] = useState("");
  const [status, setStatus] = useState("Absent");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true); setError("");
    try {
      if (mode === "punch") await addManualPunch({ workerId: person.workerId, punchAt: time.trim().length === 16 ? `${time.trim()}:00` : time.trim(), punchType: type || undefined, reason: reason.trim() });
      else await markOfficeDay({ workerId: person.workerId, workDate: day, status, reason: reason.trim() });
      await onDone();
    } catch (err) {
      setError(extractErrorMessage(err, t("oa.err_action")));
      setBusy(false);
    }
  }
  return (
    <Dialog title={mode === "punch" ? t("oa.punch_title", { name: person.fullName }) : t("oa.mark_title", { name: person.fullName, day: dayShort(day) })} onClose={onClose}>
      {mode === "punch" ? (
        <>
          <label className="field">
            <span className="field-label">{t("oa.punch_time")}</span>
            <input className="field-control" value={time} onChange={(e) => setTime(e.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">{t("oa.punch_type")}</span>
            <select className="field-control" value={type} onChange={(e) => setType(e.target.value)}>
              <option value="">{t("oa.type_auto")}</option>
              {PUNCH_TYPES.map((k) => <option key={k} value={k}>{t(`oa.type.${k}`)}</option>)}
            </select>
          </label>
        </>
      ) : (
        <label className="field">
          <span className="field-label">{t("oa.col.result")}</span>
          <select className="field-control" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="Absent">{t("oa.status.Absent")}</option>
            <option value="Leave">{t("oa.status.Leave")}</option>
          </select>
        </label>
      )}
      <label htmlFor="oa-reason">{t("oa.reason_label")}</label>
      <textarea id="oa-reason" rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
      {error && <Banner tone="error" title={error} />}
      <div className="modal-actions">
        <Button variant="secondary" onClick={onClose} disabled={busy}>{t("oa.cancel")}</Button>
        <Button onClick={save} disabled={busy || !reason.trim()}>{t("oa.save")}</Button>
      </div>
    </Dialog>
  );
}

// The machine file: choose, preview (nothing saved), then save. Flags show before anything is committed.
function UploadPanel({ onSaved, canWrite }) {
  const { t } = useLocale();
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  async function run(action) {
    setBusy(true); setError(""); setNotice("");
    try { await action(); } catch (err) { setError(extractErrorMessage(err, t("oa.err_action"))); } finally { setBusy(false); }
  }
  const doPreview = () => run(async () => setPreview(await previewPunchFile(file)));
  const doCommit = () => run(async () => {
    const r = await commitPunchFile(file);
    setNotice(t("oa.saved_import", { saved: r.saved, duplicates: r.duplicates }));
    setPreview(null); setFile(null);
    await onSaved();
  });
  if (!canWrite) return null;
  const s = preview?.summary;
  return (
    <Card className="pr-card">
      <h2 className="oa-h2">{t("oa.upload_title")}</h2>
      <p className="pr-note">{t("oa.upload_hint")}</p>
      <div className="pr-toolbar">
        <label className="field">
          <span className="field-label">{t("oa.choose")}</span>
          <input className="field-control" type="file" accept=".csv,text/csv,text/plain" onChange={(e) => { setFile(e.target.files?.[0] || null); setPreview(null); setNotice(""); }} />
        </label>
        <Button variant="secondary" onClick={doPreview} disabled={!file || busy}>{t("oa.preview")}</Button>
        <Button onClick={doCommit} disabled={!file || !preview || busy || preview.errors.length > 0 || s.newPunches === 0}>{t("oa.commit")}</Button>
      </div>
      {error && <Banner tone="error" title={error} />}
      {notice && <Banner tone="success" title={notice} />}
      {preview ? (
        <>
          <p className="oa-summary" aria-live="polite">{t("oa.summary", { ...s })}</p>
          {preview.errors.length ? (
            <Banner tone="error" title={t("oa.errors_title")}>
              <ul className="oa-list">{preview.errors.slice(0, 20).map((e) => <li key={e.line}>{t("oa.error_line", { line: e.line, message: e.message })}</li>)}</ul>
            </Banner>
          ) : null}
          {preview.unknown.length ? (
            <Banner tone="warning" title={t("oa.unknown_title")}>
              <ul className="oa-list">{preview.unknown.slice(0, 20).map((u) => <li key={u.line}>{t("oa.unknown_line", { line: u.line, code: u.code, reason: t(`oa.reason.${u.reason}`) })}</li>)}</ul>
            </Banner>
          ) : null}
          {preview.days.length ? (
            <div className="table-scroll">
              <table className="users-table">
                <thead><tr><th scope="col">{t("oa.col.person")}</th><th scope="col">{t("oa.col.day")}</th><th scope="col">{t("oa.col.new")}</th><th scope="col">{t("oa.col.result")}</th><th scope="col">{t("oa.col.flags")}</th></tr></thead>
                <tbody>
                  {preview.days.map((d) => (
                    <tr key={`${d.workerId}${d.workDate}`}>
                      <td>{d.fullName}<div className="pr-source">{d.workerCode}</div></td>
                      <td>{dayShort(d.workDate)}</td>
                      <td className="pr-num">{d.newPunches}</td>
                      <td><Result d={d} /></td>
                      <td><Flags flags={d.flags} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </>
      ) : null}
    </Card>
  );
}

export function OfficeAttendancePage() {
  const { t } = useLocale();
  const { user } = useAuth();
  const canWrite = user?.role === HR;
  const [range, setRange] = useState(currentPeriod);
  const [grid, setGrid] = useState(null);
  const [error, setError] = useState("");
  const [cell, setCell] = useState(null); // { person, day }
  const [entry, setEntry] = useState(null); // "punch" | "mark"
  const load = useCallback(() => {
    setError("");
    return getOfficeGrid(range.from, range.to).then(setGrid).catch((err) => { setGrid(null); setError(extractErrorMessage(err, t("oa.err_load"))); });
  }, [range, t]);
  useEffect(() => { load(); }, [load]);

  const days = useMemo(() => (range.from <= range.to && Date.parse(range.to) - Date.parse(range.from) < 31 * 86400000 ? eachDay(range.from, range.to) : []), [range]);
  const byKey = useMemo(() => new Map((grid?.days || []).map((d) => [`${d.workerId}|${d.workDate}`, d])), [grid]);
  const punchesOf = (workerId, day) => (grid?.punches || []).filter((p) => p.workerId === workerId && p.punchAt.startsWith(day));

  const refreshAfterEntry = async () => { setEntry(null); await load(); };
  const open = cell ? { day: byKey.get(`${cell.person.workerId}|${cell.day}`), punches: punchesOf(cell.person.workerId, cell.day) } : null;

  return (
    <div className="pr-page">
      <div className="pr-head">
        <div>
          <h1>{t("oa.title")}</h1>
          <p className="pr-note">{t("oa.sub")}</p>
        </div>
      </div>
      <UploadPanel canWrite={canWrite} onSaved={load} />
      <div className="pr-toolbar">
        <label className="field"><span className="field-label">{t("oa.from")}</span><input className="field-control" type="date" value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} /></label>
        <label className="field"><span className="field-label">{t("oa.to")}</span><input className="field-control" type="date" value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} /></label>
      </div>
      {error && <Banner tone="error" title={error} />}
      {grid && grid.workers.length === 0 ? <Banner tone="empty" title={t("oa.empty")} /> : null}
      {grid && grid.workers.length > 0 ? (
        <Card className="pr-card">
          <div className="table-scroll">
            <table className="users-table oa-grid">
              <thead>
                <tr>
                  <th scope="col" className="oa-sticky">{t("oa.col.person")}</th>
                  {days.map((d) => <th scope="col" key={d} className="oa-day"><span>{dayShort(d)}</span><small>{weekday(d)}</small></th>)}
                </tr>
              </thead>
              <tbody>
                {grid.workers.map((w) => (
                  <tr key={w.workerId}>
                    <th scope="row" className="oa-sticky">{w.fullName}<div className="pr-source">{w.workerCode} · {w.payGroup.toUpperCase()}</div></th>
                    {days.map((d) => {
                      const r = byKey.get(`${w.workerId}|${d}`);
                      return (
                        <td key={d} className="oa-cell">
                          <button type="button" className={"oa-cellbtn" + (r ? ` oa-cell-${r.status}` : "")} onClick={() => setCell({ person: w, day: d })}
                            aria-label={`${w.fullName}, ${dayShort(d)}${r ? `, ${t(`oa.status.${r.status}`)}` : ""}`}>
                            {r ? (
                              <>
                                <span className="oa-cell-status">{t(`oa.status.${r.status}`)}</span>
                                {Number(r.regularHours) > 0 ? <span>{r.regularHours}</span> : null}
                                {r.lateMinutes > 0 ? <span className="oa-late">{r.lateMinutes}′</span> : null}
                              </>
                            ) : <span aria-hidden="true">·</span>}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}
      {cell && !entry ? (
        <Dialog title={`${cell.person.fullName} · ${dayShort(cell.day)}`} onClose={() => setCell(null)}>
          {open.day ? <p><Result d={open.day} /> <Flags flags={open.day.flags} /></p> : null}
          <h3 className="oa-h3">{t("oa.punches")}</h3>
          {open.punches.length === 0 ? <p className="pr-source">{t("oa.no_punches")}</p> : (
            <ul className="oa-list">
              {open.punches.map((p) => (
                <li key={p.punchAt + (p.punchType || "")}>
                  <strong>{p.punchAt.slice(11, 19)}</strong> {p.punchType ? t(`oa.type.${p.punchType}`) : t("oa.inferred")}
                  {p.verifyMethod === "MANUAL" ? <> · {p.reason}</> : null}
                </li>
              ))}
            </ul>
          )}
          <div className="modal-actions">
            <Button variant="secondary" onClick={() => setCell(null)}>{t("oa.close")}</Button>
            {canWrite ? <Button variant="secondary" onClick={() => setEntry("mark")}>{t("oa.mark")}</Button> : null}
            {canWrite ? <Button onClick={() => setEntry("punch")}>{t("oa.add_punch")}</Button> : null}
          </div>
        </Dialog>
      ) : null}
      {cell && entry ? <EntryDialog mode={entry} person={cell.person} day={cell.day} onClose={() => setEntry(null)} onDone={async () => { await refreshAfterEntry(); setCell(null); }} /> : null}
    </div>
  );
}
