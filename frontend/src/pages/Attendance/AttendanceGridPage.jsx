import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { getVisitGrid, getProjectVisits, reviewVisit } from "../../api/visitsApi";
import { extractErrorMessage } from "../../api/client";
import { useAuth } from "../../context/AuthContext";
import { useLocale } from "../../i18n/LocaleProvider";
import { canOpenProjectPage, projectPath } from "../../utils/projectLinks";
import { Banner } from "../../components/ui/Banner";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import "./AttendanceGridPage.css";

// M = Morning, L = Lunchtime (Midday), A = Afternoon (End of day), OT = overtime.
const VISIT_ORDER = ["Morning", "Midday", "EndOfDay", "OT"];
const VISIT_LETTER = { Morning: "M", Midday: "L", EndOfDay: "A", OT: "OT" };
const VISIT_KEY = { Morning: "att.visit_morning", Midday: "att.visit_midday", EndOfDay: "att.visit_end_of_day", OT: "att.visit_ot" };

const flagCount = (sheet) => sheet.flags.length + sheet.reviewLines;
const tone = (sheet) => (sheet.decision === "Flagged" ? "flagged" : sheet.decision === "Acknowledged" ? "ack" : flagCount(sheet) > 0 ? "warn" : "open");

function addDays(iso, delta) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
}
const dayName = (iso, opts) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-PH", { timeZone: "UTC", ...opts });
const TIME = new Intl.DateTimeFormat("en-PH", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila" });
const timeLabel = (value) => (value ? TIME.format(new Date(value)) : "—");
const hours = (n) => (n === null || n === undefined ? "—" : String(Number(n)));

// A crew photo; the names of the people tagged in it show on hover or keyboard focus.
function CrewPhoto({ photo, index, names }) {
  const { t } = useLocale();
  const [failed, setFailed] = useState(false);
  const label = t("att.photo_n", { n: index + 1 });
  return (
    <a href={photo.url} target="_blank" rel="noreferrer" className="att-photo" title={names.length ? names.join(", ") : t("att.no_tags")}>
      {failed ? <span className="att-photo-missing">{label}</span> : <img src={photo.url} alt={label} loading="lazy" onError={() => setFailed(true)} />}
      <span className="att-photo-tags">{names.length ? names.join(", ") : t("att.no_tags")}</span>
    </a>
  );
}

function VisitCard({ sheet, canReview, onReviewed }) {
  const { t } = useLocale();
  const [flagging, setFlagging] = useState(false);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const nameOf = useMemo(() => new Map(sheet.lines.map((l) => [l.workerId, l.fullName])), [sheet.lines]);

  async function review(decision, text) {
    setBusy(true);
    setError("");
    try {
      await reviewVisit(sheet.sheetId, { decision, comment: text });
      setFlagging(false);
      setComment("");
      await onReviewed();
    } catch (err) {
      setError(extractErrorMessage(err, t("att.err_review")));
    } finally {
      setBusy(false);
    }
  }

  const gap = sheet.syncDelayMinutes;
  return (
    <Card className="att-visit">
      <div className="att-visit-head">
        <h3>{t(VISIT_KEY[sheet.visit])}</h3>
        <span className="att-visit-by">{sheet.recordedByName}</span>
      </div>
      <p className="att-times">
        {t("att.times", { phone: timeLabel(sheet.capturedAt), server: timeLabel(sheet.submittedAt) })}
        {gap > 0 ? <strong className={sheet.clockSuspect || sheet.flags.includes("late_sync") ? "att-warn" : ""}> · {t("att.gap", { minutes: gap })}</strong> : null}
      </p>
      {sheet.flags.length > 0 && (
        <ul className="att-flags">{sheet.flags.map((f) => <li key={f}>{t(`att.flag.${f}`)}</li>)}</ul>
      )}
      {sheet.checkin && (
        <p className="att-summary"><strong>{sheet.checkin.siteStatus}.</strong> {sheet.checkin.summary}{sheet.checkin.issues ? ` ${t("att.issues")}: ${sheet.checkin.issues}` : ""}</p>
      )}
      {sheet.photos.length > 0 && (
        <div className="att-photos">
          {sheet.photos.map((p, i) => <CrewPhoto key={p.photoId} photo={p} index={i} names={p.workerIds.map((id) => nameOf.get(id)).filter(Boolean)} />)}
        </div>
      )}
      <div className="table-scroll">
        <table className="users-table att-lines">
          <thead>
            <tr><th>{t("att.worker")}</th><th>{t("att.present")}</th><th className="num">{t("att.hours")}</th><th className="num">{t("att.ot")}</th><th className="num">{t("att.late")}</th><th>{t("att.checks")}</th></tr>
          </thead>
          <tbody>
            {sheet.lines.map((l) => (
              <tr key={l.workerId}>
                <td>{l.fullName} <span className="att-code">{l.workerCode}</span></td>
                <td>{l.present ? t("att.yes") : t("att.no")}</td>
                <td className="num">{hours(l.regularHours)}</td>
                <td className="num">{hours(l.otHours)}</td>
                <td className="num">{l.lateMinutes ?? "—"}</td>
                <td>
                  {l.notAssignedHere && <span className="att-chip">{t("att.not_assigned")}</span>}
                  {l.noOtPhoto && <span className="att-chip">{t("att.no_ot_photo")}</span>}
                  {l.status === "needs_review" && <span className="att-chip att-chip-warn" title={l.reviewReason || ""}>{t("att.needs_review")}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {sheet.review && !flagging && (
        <p className={`att-review is-${sheet.review.decision.toLowerCase()}`}>
          <strong>{t(sheet.review.decision === "Flagged" ? "att.flagged" : "att.acknowledged")}</strong>
          {sheet.review.comment ? `: ${sheet.review.comment}` : ""}
        </p>
      )}
      {error && <Banner tone="error" title={error} />}
      {canReview && !flagging && (
        <div className="att-actions">
          <Button variant="danger" disabled={busy} onClick={() => { setFlagging(true); setComment(sheet.review?.comment || ""); }}>{t(sheet.review?.decision === "Flagged" ? "att.edit_flag" : "att.flag")}</Button>
          {sheet.review?.decision !== "Acknowledged" && <Button variant="secondary" disabled={busy} onClick={() => review("Acknowledged")}>{t("att.acknowledge")}</Button>}
        </div>
      )}
      {flagging && (
        <div className="att-flag-form">
          <label htmlFor={`flag-${sheet.sheetId}`}>{t("att.flag_label")}</label>
          <textarea id={`flag-${sheet.sheetId}`} rows={3} maxLength={500} value={comment} onChange={(e) => setComment(e.target.value)} placeholder={t("att.flag_ph")} />
          <div className="att-actions">
            <Button variant="danger" disabled={busy || !comment.trim()} onClick={() => review("Flagged", comment.trim())}>{t("att.send_flag")}</Button>
            <Button variant="ghost" onClick={() => setFlagging(false)}>{t("common.cancel")}</Button>
          </div>
        </div>
      )}
    </Card>
  );
}

// The day drawer: every visit of one site on one day, with photos, lines and the review buttons.
function DayDrawer({ project, day, canReview, onClose, onChanged }) {
  const { t } = useLocale();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      setData(await getProjectVisits(project.projectId, { from: day, to: day }));
    } catch (err) {
      setError(extractErrorMessage(err, t("att.err_load_day")));
    }
  }, [project.projectId, day, t]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const sheets = (data?.sheets || []).slice().sort((a, b) => VISIT_ORDER.indexOf(a.visit) - VISIT_ORDER.indexOf(b.visit) || String(a.capturedAt).localeCompare(String(b.capturedAt)));
  return (
    <div className="att-drawer-overlay" role="presentation" onClick={onClose}>
      <aside className="att-drawer" role="dialog" aria-modal="true" aria-labelledby="att-drawer-title" onClick={(e) => e.stopPropagation()}>
        <header className="att-drawer-head">
          <div>
            <h2 id="att-drawer-title">{project.name}</h2>
            <p>{dayName(day, { weekday: "long", month: "long", day: "numeric" })}</p>
          </div>
          <Button variant="ghost" onClick={onClose} aria-label={t("att.close")}>{t("att.close")}</Button>
        </header>
        {error && <Banner tone="error" title={error} />}
        {!data && !error && <p className="dashboard-loading">{t("att.loading")}</p>}
        {data && sheets.length === 0 && <Banner tone="empty" title={t("att.none_day")} />}
        {sheets.map((s) => (
          <VisitCard key={s.sheetId} sheet={s} canReview={canReview} onReviewed={async () => { await load(); await onChanged(); }} />
        ))}
      </aside>
    </div>
  );
}

export function AttendanceGridPage() {
  const { t } = useLocale();
  const { user } = useAuth();
  const [search, setSearch] = useSearchParams();
  const weekParam = search.get("week") || "";
  const projectFilter = search.get("project") || "";
  const onlyFlagged = search.get("flagged") === "1";
  const [grid, setGrid] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(null); // { projectId, day }

  const load = useCallback(async () => {
    setError("");
    try {
      setGrid(await getVisitGrid(weekParam || undefined));
    } catch (err) {
      setError(extractErrorMessage(err, t("att.err_load")));
    } finally {
      setLoading(false);
    }
  }, [weekParam, t]);
  useEffect(() => { load(); }, [load]);

  const setParam = (key, value) => setSearch((cur) => { const next = new URLSearchParams(cur); if (value) next.set(key, value); else next.delete(key); return next; }, { replace: true });
  const goWeek = (delta) => grid && setParam("week", addDays(grid.weekStart, delta * 7));

  const rows = useMemo(() => {
    if (!grid) return [];
    return grid.projects
      .filter((p) => !projectFilter || p.projectId === projectFilter)
      .filter((p) => !onlyFlagged || Object.values(p.cells).some((c) => c.some((s) => flagCount(s) > 0 || s.decision === "Flagged")));
  }, [grid, projectFilter, onlyFlagged]);
  // Mon-Sat always; Sunday only when someone recorded a visit that day.
  const days = useMemo(() => {
    if (!grid) return [];
    const sunday = grid.days[6];
    const used = grid.projects.some((p) => (p.cells[sunday] || []).length > 0);
    return used ? grid.days : grid.days.slice(0, 6);
  }, [grid]);

  const openProject = open && grid?.projects.find((p) => p.projectId === open.projectId);
  const canReview = (project) => user.role === "Project Manager" && Boolean(project);

  return (
    <div className="att-page">
      <div className="page-header">
        <div className="page-header-text">
          <h1>{t("att.title")}</h1>
          <p className="page-header-sub">{t("att.sub")}</p>
        </div>
      </div>

      <div className="att-toolbar">
        <div className="att-week" role="group" aria-label={t("att.week")}>
          <Button variant="secondary" onClick={() => goWeek(-1)} disabled={!grid}>{t("att.prev")}</Button>
          <span className="att-week-label">{grid ? `${dayName(grid.weekStart, { month: "short", day: "numeric" })} – ${dayName(grid.weekEnd, { month: "short", day: "numeric", year: "numeric" })}` : "…"}</span>
          <Button variant="secondary" onClick={() => goWeek(1)} disabled={!grid}>{t("att.next")}</Button>
          <Button variant="ghost" onClick={() => setParam("week", "")}>{t("att.this_week")}</Button>
        </div>
        <label className="att-check">
          <input type="checkbox" checked={onlyFlagged} onChange={(e) => setParam("flagged", e.target.checked ? "1" : "")} />
          {t("att.only_flagged")}
        </label>
        {projectFilter && (
          <span className="att-filter-chip">
            {t("att.showing_site", { name: grid?.projects.find((p) => p.projectId === projectFilter)?.name || "…" })}
            <Button variant="ghost" onClick={() => setParam("project", "")}>{t("att.show_all_sites")}</Button>
          </span>
        )}
      </div>

      <p className="att-legend" aria-label={t("att.legend")}>
        <span className="att-dot att-dot-open">M</span> {t("att.visit_morning")}
        <span className="att-dot att-dot-open">L</span> {t("att.visit_midday")}
        <span className="att-dot att-dot-open">A</span> {t("att.visit_end_of_day")}
        <span className="att-dot att-dot-open">OT</span> {t("att.visit_ot")}
        <span className="att-dot att-dot-ack">✓</span> {t("att.acknowledged")}
        <span className="att-dot att-dot-flagged">!</span> {t("att.flagged")}
        <span className="att-dot att-dot-warn">?</span> {t("att.has_flags")}
      </p>

      {error && <Banner tone="error" title={error} />}
      {loading && !grid && <p className="dashboard-loading">{t("att.loading")}</p>}
      {grid && rows.length === 0 && <Banner tone="empty" title={t(onlyFlagged ? "att.none_flagged" : "att.none_sites")} />}
      {grid && rows.length > 0 && (
        <Card className="att-grid-card">
          <div className="table-scroll">
            <table className="users-table att-grid">
              <thead>
                <tr>
                  <th>{t("att.site")}</th>
                  {days.map((d) => <th key={d}>{dayName(d, { weekday: "short", day: "numeric" })}</th>)}
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.projectId}>
                    <td className="att-site">
                      {canOpenProjectPage(user.role)
                        ? <Link to={projectPath(user.role, p.projectId)}>{p.name}</Link>
                        // HR cannot open the project page: the name filters this grid to the site, like the project page's "open the grid" link.
                        : <button type="button" className="att-site-filter" onClick={() => setParam("project", p.projectId)} aria-label={t("att.filter_site", { name: p.name })}>{p.name}</button>}
                    </td>
                    {days.map((d) => {
                      const sheets = (p.cells[d] || []).slice().sort((a, b) => VISIT_ORDER.indexOf(a.visit) - VISIT_ORDER.indexOf(b.visit));
                      const flags = sheets.reduce((n, s) => n + flagCount(s), 0);
                      return (
                        <td key={d}>
                          {sheets.length === 0 ? <span className="att-empty">—</span> : (
                            <button type="button" className="att-cell" onClick={() => setOpen({ projectId: p.projectId, day: d })}
                              aria-label={`${p.name}, ${dayName(d, { weekday: "long", month: "long", day: "numeric" })}`}>
                              {sheets.map((s) => <span key={s.sheetId} className={`att-dot att-dot-${tone(s)}`} title={t(VISIT_KEY[s.visit])}>{VISIT_LETTER[s.visit]}</span>)}
                              {flags > 0 && <span className="att-flagbadge" aria-label={t("att.flag_count", { count: flags })}>{flags}</span>}
                            </button>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {open && openProject && (
        <DayDrawer project={openProject} day={open.day} canReview={canReview(openProject)} onClose={() => setOpen(null)} onChanged={load} />
      )}
    </div>
  );
}
