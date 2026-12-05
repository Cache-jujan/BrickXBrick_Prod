import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { useLocale } from "../../i18n/LocaleProvider";
import { Banner } from "../../components/ui/Banner";
import { Button } from "../../components/ui/Button";
import { extractErrorMessage } from "../../api/client";
import { listWorkers, listOpenProjects } from "../../api/workforceApi";
import { HireDialog, RehireDialog } from "./WorkerDialogs";
import { PAY_GROUPS } from "./workforceUi";
import "./Workforce.css";

const PAGE = 50;
const STATUSES = ["", "active", "separated"];

export function WorkforceListPage() {
  const { t } = useLocale();
  const { user } = useAuth();
  const navigate = useNavigate();
  const canWrite = user?.role === "HR & Payroll Officer";
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("active");
  const [payGroup, setPayGroup] = useState("");
  const [projectId, setProjectId] = useState("");
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState(null);
  const [projects, setProjects] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [dialog, setDialog] = useState(null); // { kind: "hire" } or { kind: "rehire", worker }

  // The search box waits for a short pause before asking the server.
  useEffect(() => {
    const id = setTimeout(() => { setQuery(search.trim()); setOffset(0); }, 300);
    return () => clearTimeout(id);
  }, [search]);

  useEffect(() => { listOpenProjects().then(setProjects).catch(() => setProjects([])); }, []);

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      setData(await listWorkers({
        search: query || undefined, status: status || undefined, payGroup: payGroup || undefined,
        projectId: projectId || undefined, limit: PAGE, offset,
      }));
    } catch (err) {
      setError(extractErrorMessage(err, t("wf.load_failed")));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, status, payGroup, projectId, offset]);
  useEffect(() => { load(); }, [load]);

  const workers = data?.workers || [];
  const total = data?.total || 0;
  const filtered = Boolean(query || payGroup || projectId);

  return (
    <div className="wf-page">
      <div className="page-header">
        <div className="page-header-text">
          <h1>{t("wf.title")}</h1>
          {data && !error && <p className="page-header-sub">{t("wf.count", { count: total })}</p>}
        </div>
        {canWrite && (
          <div className="page-header-actions">
            <Link to="/hr/workers/import" className="btn btn-secondary">{t("wfi.title")}</Link>
            <Button onClick={() => setDialog({ kind: "hire" })}>{t("wf.hire")}</Button>
          </div>
        )}
      </div>

      <div className="wf-toolbar">
        <div className="projects-tabs" role="tablist" aria-label={t("wf.filter_status")}>
          {STATUSES.map((s) => (
            <button key={s || "all"} type="button" role="tab" aria-selected={status === s}
              className={"projects-tab" + (status === s ? " projects-tab-active" : "")}
              onClick={() => { setStatus(s); setOffset(0); }}>
              {s ? t(`wf.status.${s}`) : t("wf.status.all")}
            </button>
          ))}
        </div>
        <div className="wf-filters">
          <select className="wf-select" aria-label={t("wf.pay_group")} value={payGroup} onChange={(e) => { setPayGroup(e.target.value); setOffset(0); }}>
            <option value="">{t("wf.all_groups")}</option>
            {PAY_GROUPS.map((g) => <option key={g} value={g}>{t(`wf.group.${g}`)}</option>)}
          </select>
          <select className="wf-select" aria-label={t("wf.site")} value={projectId} onChange={(e) => { setProjectId(e.target.value); setOffset(0); }}>
            <option value="">{t("wf.all_sites")}</option>
            {projects.map((p) => <option key={p.projectId} value={p.projectId}>{p.name}</option>)}
          </select>
          <input type="search" className="projects-search" placeholder={t("wf.search_placeholder")} aria-label={t("wf.search_label")}
            value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      </div>

      {error && <Banner tone="error" title={error} action={<Button variant="secondary" onClick={load}>{t("wf.retry")}</Button>} />}
      {!error && loading && !data && <p className="dashboard-loading">{t("common.loading")}</p>}
      {!error && data && workers.length === 0 && (
        <Banner tone="empty" title={filtered ? t("wf.no_match") : t("wf.none")}>
          {!filtered && canWrite ? t("wf.none_hint") : null}
        </Banner>
      )}

      {!error && workers.length > 0 && (
        <div className="table-scroll" aria-busy={loading}>
          <table className="users-table wf-table">
            <thead>
              <tr>
                <th>{t("wf.code")}</th><th>{t("wf.name")}</th><th>{t("wf.position")}</th>
                <th>{t("wf.pay_group")}</th><th>{t("wf.current_site")}</th><th>{t("wf.status_col")}</th>
              </tr>
            </thead>
            <tbody>
              {workers.map((w) => (
                <tr key={w.workerId} className="projects-row" onClick={() => navigate(`/hr/workers/${w.workerId}`)}>
                  <td className="wf-code">{w.workerCode}</td>
                  <td>
                    <Link to={`/hr/workers/${w.workerId}`} className="projects-name" onClick={(e) => e.stopPropagation()}>{w.fullName}</Link>
                    {w.nickname && <span className="projects-client">{w.nickname}</span>}
                  </td>
                  <td>{w.position || "—"}</td>
                  <td>{w.payGroup ? t(`wf.group.${w.payGroup}`) : "—"}</td>
                  <td>{w.projectName || "—"}</td>
                  <td><span className={`wf-status wf-status-${w.status}`}>{t(`wf.status.${w.status}`)}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {!error && total > PAGE && (
        <div className="wf-pager">
          <Button variant="secondary" disabled={offset === 0 || loading} onClick={() => setOffset(Math.max(0, offset - PAGE))}>{t("wf.prev")}</Button>
          <span>{t("wf.page_range", { from: offset + 1, to: Math.min(total, offset + PAGE), total })}</span>
          <Button variant="secondary" disabled={offset + PAGE >= total || loading} onClick={() => setOffset(offset + PAGE)}>{t("wf.next")}</Button>
        </div>
      )}

      {dialog?.kind === "hire" && (
        <HireDialog projects={projects} onClose={() => setDialog(null)}
          onRehire={(w) => setDialog({ kind: "rehire", worker: w })}
          onDone={(r) => { setDialog(null); navigate(`/hr/workers/${r.workerId}`); }} />
      )}
      {dialog?.kind === "rehire" && (
        <RehireDialog worker={dialog.worker} projects={projects} onClose={() => setDialog(null)}
          onDone={() => { const id = dialog.worker.workerId; setDialog(null); navigate(`/hr/workers/${id}`); }} />
      )}
    </div>
  );
}
