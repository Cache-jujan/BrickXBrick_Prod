import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useLocale } from "../../i18n/LocaleProvider";
import { Banner } from "../../components/ui/Banner";
import { Button } from "../../components/ui/Button";
import { BackLink } from "../../components/ui/BackLink";
import { extractErrorMessage } from "../../api/client";
import { previewMasterfile, commitMasterfile } from "../../api/workforceApi";
import { PAY_GROUPS, todayString, looksLikePesos } from "./workforceUi";
import "./MasterfileImportPage.css";

const MAX_BYTES = 5 * 1024 * 1024;

export function MasterfileImportPage() {
  const { t } = useLocale();
  const navigate = useNavigate();
  const [stage, setStage] = useState("pick"); // pick -> review -> done
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [rows, setRows] = useState([]);
  const [projects, setProjects] = useState([]);
  const [sheets, setSheets] = useState([]);
  const [rowErrors, setRowErrors] = useState({});
  const [result, setResult] = useState(null);

  async function onFile(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setError("");
    if (!/\.xlsx$/i.test(file.name)) { setError(t("wfi.not_xlsx")); return; }
    if (file.size > MAX_BYTES) { setError(t("wfi.too_big")); return; }
    setBusy(true);
    try {
      const r = await previewMasterfile(file);
      const today = todayString();
      setRows(r.rows.map((x, i) => ({ ...x, key: i, startDate: today, rate: x.rate || "", projectId: x.projectId || "", nickname: x.nickname || "", position: x.position || "", allowDuplicate: false })));
      setProjects(r.projects);
      setSheets(r.sheets);
      setRowErrors({});
      setStage("review");
    } catch (err) {
      setError(extractErrorMessage(err, t("wfi.preview_failed")));
    } finally {
      setBusy(false);
    }
  }

  const edit = (key, field, value) => setRows((list) => list.map((r) => (r.key === key ? { ...r, [field]: value } : r)));
  const remove = (key) => setRows((list) => list.filter((r) => r.key !== key));

  // What still blocks the import, worked out here only to help early; the server checks everything again.
  const problems = useMemo(() => {
    const out = {};
    for (const r of rows) {
      const p = [];
      if (!r.name.trim()) p.push("name");
      if (!looksLikePesos(r.rate)) p.push("rate");
      if (r.similarExisting?.length && !r.allowDuplicate && r.similarExisting.some((s) => s.fullName.trim().toLowerCase() === r.name.trim().toLowerCase())) p.push("duplicate");
      if (p.length) out[r.key] = p;
    }
    return out;
  }, [rows]);
  const blocked = Object.keys(problems).length;

  async function confirm() {
    if (busy || blocked || rows.length === 0) return;
    setBusy(true); setError(""); setRowErrors({});
    try {
      const body = rows.map((r) => ({
        name: r.name, nickname: r.nickname || undefined, position: r.position || undefined, payGroup: r.payGroup,
        projectId: r.projectId || undefined, rate: String(r.rate).trim(), rateKind: r.rateKind || undefined, startDate: r.startDate, allowDuplicate: r.allowDuplicate || undefined,
      }));
      setResult(await commitMasterfile(body));
      setStage("done");
    } catch (err) {
      const list = err?.response?.data?.rowErrors;
      if (Array.isArray(list)) {
        setRowErrors(Object.fromEntries(list.map((e) => [rows[e.row]?.key, e.message])));
        setError(err.response.data.error);
      } else {
        setError(extractErrorMessage(err, t("wfi.commit_failed")));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="wfi-page">
      <BackLink to="/hr/workers">{t("wf.back_to_list")}</BackLink>
      <h1>{t("wfi.title")}</h1>

      {stage === "pick" && (
        <>
          <p className="wfi-intro">{t("wfi.intro")}</p>
          {error && <Banner tone="error">{error}</Banner>}
          <label className={"wfi-drop" + (busy ? " wfi-drop-busy" : "")}>
            <span className="wfi-drop-title">{busy ? t("wfi.reading") : t("wfi.choose")}</span>
            <span className="wfi-drop-hint">{t("wfi.hint")}</span>
            <input type="file" accept=".xlsx" onChange={onFile} disabled={busy} />
          </label>
        </>
      )}

      {stage === "review" && (
        <>
          <p className="wfi-intro">{t("wfi.review_intro", { count: rows.length })}</p>
          {sheets.some((s) => s.skipped) && (
            <Banner tone="warning">{t("wfi.sheets_skipped", { names: sheets.filter((s) => s.skipped).map((s) => s.name).join(", ") })}</Banner>
          )}
          {error && <Banner tone="error">{error}</Banner>}
          <div className="table-scroll">
            <table className="users-table wfi-table">
              <thead>
                <tr>
                  <th>{t("wf.name")}</th><th>{t("wf.nickname")}</th><th>{t("wf.position")}</th><th>{t("wf.pay_group")}</th>
                  <th>{t("wf.site")}</th><th>{t("wf.daily_rate")}</th><th>{t("wf.start_date")}</th><th>{t("wfi.check")}</th><th />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key} className={rowErrors[r.key] || problems[r.key] ? "wfi-row-bad" : ""}>
                    <td><input className="wfi-in" aria-label={t("wf.name")} value={r.name} onChange={(e) => edit(r.key, "name", e.target.value)} />
                      <span className="wfi-src">{r.sourceSheet} · {t("wfi.row", { n: r.sourceRow })}</span></td>
                    <td><input className="wfi-in" aria-label={t("wf.nickname")} value={r.nickname} onChange={(e) => edit(r.key, "nickname", e.target.value)} /></td>
                    <td><input className="wfi-in" aria-label={t("wf.position")} value={r.position} onChange={(e) => edit(r.key, "position", e.target.value)} /></td>
                    <td>
                      <select className="wfi-in" aria-label={t("wf.pay_group")} value={r.payGroup} onChange={(e) => edit(r.key, "payGroup", e.target.value)}>
                        {PAY_GROUPS.map((g) => <option key={g} value={g}>{t(`wf.group.${g}`)}</option>)}
                      </select>
                    </td>
                    <td>
                      <select className="wfi-in" aria-label={t("wf.site")} value={r.projectId} onChange={(e) => edit(r.key, "projectId", e.target.value)}>
                        <option value="">{r.site && !r.projectId ? t("wfi.pick_site", { site: r.site }) : t("wf.no_site_yet")}</option>
                        {projects.map((p) => <option key={p.projectId} value={p.projectId}>{p.name}</option>)}
                      </select>
                    </td>
                    <td><input className={"wfi-in wfi-num" + (problems[r.key]?.includes("rate") ? " wfi-in-bad" : "")} inputMode="decimal" aria-label={t("wf.daily_rate")}
                      aria-invalid={problems[r.key]?.includes("rate") ? "true" : undefined} value={r.rate} onChange={(e) => edit(r.key, "rate", e.target.value)} /></td>
                    <td><input className="wfi-in" type="date" aria-label={t("wf.start_date")} value={r.startDate} onChange={(e) => edit(r.key, "startDate", e.target.value)} /></td>
                    <td className="wfi-flags">
                      {r.flags.filter((f) => f !== "unknown_site" || !r.projectId).map((f) => <span key={f} className="wfi-flag">{t(`wfi.flag.${f}`)}</span>)}
                      {r.similarExisting?.length > 0 && (
                        <span className="wfi-similar">
                          {r.similarExisting.map((s) => `${s.fullName} (${s.workerCode})`).join(", ")}
                          <label className="wfi-dup"><input type="checkbox" checked={r.allowDuplicate} onChange={(e) => edit(r.key, "allowDuplicate", e.target.checked)} /> {t("wfi.different_person")}</label>
                        </span>
                      )}
                      {rowErrors[r.key] && <span className="wfi-error">{rowErrors[r.key]}</span>}
                    </td>
                    <td><button type="button" className="wfi-remove" onClick={() => remove(r.key)} aria-label={t("wfi.remove_row", { name: r.name })}>×</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="wfi-bar">
            <span className="wfi-status" role="status">{blocked ? t("wfi.blocked", { count: blocked }) : t("wfi.ready", { count: rows.length })}</span>
            <Button variant="secondary" onClick={() => { setStage("pick"); setRows([]); setError(""); }} disabled={busy}>{t("wfi.start_over")}</Button>
            <Button onClick={confirm} disabled={busy || blocked > 0 || rows.length === 0}>{busy ? t("wf.saving") : t("wfi.confirm_all")}</Button>
          </div>
        </>
      )}

      {stage === "done" && result && (
        <Banner tone="success" title={t("wfi.done", { count: result.imported })}
          action={<Button onClick={() => navigate("/hr/workers")}>{t("wfi.see_list")}</Button>}>
          {t("wfi.done_body")} <Link to="/audit">{t("nav.activity_log")}</Link>
        </Banner>
      )}
    </div>
  );
}
