import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../../context/AuthContext";
import { canOpenProjectPage } from "../../utils/projectLinks";
import { ProjectName } from "../projects/ProjectName";
import { extractErrorMessage } from "../../api/client";
import { Banner } from "../ui/Banner";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";
import { describeAuditEvent } from "../../utils/auditLabels";
import { useLocale } from "../../i18n/LocaleProvider";
import "./AuditTrail.css";

const DATETIME_OPTIONS = { dateStyle: "medium", timeStyle: "short" };
const DEFAULT_PAGE = 25;

/**
 * C6: the history table, read only. `load({ limit, offset })` returns { total, events }.
 * Pass `reloadKey` to refetch after a change (e.g. after the BOM is saved).
 * showProject adds a Project column (the all-projects Activity Log).
 * pageSize is how many rows show at first and each time "Show more" is pressed (the project page uses a short one).
 */
export function AuditTrail({ load, reloadKey = 0, showProject = false, pageSize = DEFAULT_PAGE }) {
  const PAGE = pageSize;
  const { t, formatDate } = useLocale();
  const { user } = useAuth();
  const [events, setEvents] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    load({ limit: PAGE, offset: 0 })
      .then((data) => { if (!cancelled) { setEvents(data.events); setTotal(data.total); } })
      .catch((err) => { if (!cancelled) setError(extractErrorMessage(err, t("audit.load_error"))); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload when the filters (load) or reloadKey change, not on a language change
  }, [load, reloadKey, PAGE]);

  const more = useCallback(async () => {
    setLoadingMore(true);
    setError("");
    try {
      const data = await load({ limit: PAGE, offset: events.length });
      setEvents((prev) => [...prev, ...data.events]);
      setTotal(data.total);
    } catch (err) {
      setError(extractErrorMessage(err, t("audit.load_error")));
    } finally {
      setLoadingMore(false);
    }
  }, [load, events.length, t, PAGE]);

  if (loading) return <p className="dashboard-loading">{t("audit.loading")}</p>;

  return (
    <div className="audit-trail">
      {error && <Banner tone="error" title={error} />}
      {events.length === 0 && !error ? (
        <Banner tone="empty" title={t("audit.none_title")}>{t("audit.none_body")}</Banner>
      ) : (
        events.length > 0 && (
          <Card className="audit-card">
            <table className="audit-table">
              <thead>
                <tr>
                  <th>{t("audit.when")}</th>
                  <th>{t("audit.who")}</th>
                  {showProject && <th>{t("nav.project")}</th>}
                  <th>{t("audit.what")}</th>
                </tr>
              </thead>
              <tbody>
                {events.map((event) => {
                  const d = describeAuditEvent(event, t);
                  return (
                    <tr key={event.id}>
                      <td data-label={t("audit.when")} className="audit-when">{formatDate(event.occurredAt, DATETIME_OPTIONS)}</td>
                      <td data-label={t("audit.who")}>
                        <strong>{event.actor.name || (event.actor.role === "System" ? t("audit.system") : t("audit.unknown_user"))}</strong>
                        {event.actor.role && event.actor.role !== "System" && <span className="audit-role">{event.actor.role}</span>}
                      </td>
                      {showProject && (
                        <td data-label={t("nav.project")}>
                          {event.projectId ? (
                            <ProjectName projectId={event.projectId} name={event.projectName || t(canOpenProjectPage(user?.role) ? "audit.view_project" : "nav.project")} />
                          ) : "—"}
                        </td>
                      )}
                      <td data-label={t("audit.what")}>
                        <span className="audit-title">{d.title}</span>
                        {d.change && <span className="audit-change">{d.change}</span>}
                        {d.reason && <span className="audit-reason">{t("audit.reason", { reason: d.reason })}</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>
        )
      )}
      {events.length < total && (
        <div className="audit-more">
          <Button variant="secondary" onClick={more} disabled={loadingMore}>
            {loadingMore ? t("common.loading") : t("audit.show_more", { shown: events.length, total })}
          </Button>
        </div>
      )}
    </div>
  );
}
