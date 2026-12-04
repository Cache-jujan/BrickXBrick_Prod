import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { getProjectCrew } from "../../api/visitsApi";
import { extractErrorMessage } from "../../api/client";
import { useLocale } from "../../i18n/LocaleProvider";
import { attendanceGridPath } from "../../utils/projectLinks";
import { Banner } from "../ui/Banner";
import { Card } from "../ui/Card";

// "Crew & Attendance" on the project page: who is assigned today (names, codes, positions: no pay), and a link into the
// attendance grid for this project. Shown to the General Manager and the project's Project Manager.
export function ProjectCrewAttendance({ projectId }) {
  const { t } = useLocale();
  const [crew, setCrew] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    getProjectCrew(projectId)
      .then((r) => { if (live) setCrew(r.crew); })
      .catch((err) => { if (live) setError(extractErrorMessage(err, t("att.err_crew"))); });
    return () => { live = false; };
  }, [projectId, t]);

  return (
    <section aria-labelledby="crew-attendance-title">
      <div className="section-head">
        <h2 id="crew-attendance-title">{t("att.crew_title")}</h2>
        <Link to={attendanceGridPath(projectId)} className="btn btn-secondary">{t("att.open_grid")}</Link>
      </div>
      {error && <Banner tone="error" title={error} />}
      {crew && crew.length === 0 && <Banner tone="empty" title={t("att.crew_empty")}>{t("att.crew_empty_hint")}</Banner>}
      {crew && crew.length > 0 && (
        <Card className="users-table-card">
          <div className="table-scroll">
            <table className="users-table">
              <thead><tr><th>{t("att.worker")}</th><th>{t("att.code")}</th><th>{t("att.position")}</th><th>{t("att.since")}</th></tr></thead>
              <tbody>
                {crew.map((w) => (
                  <tr key={w.workerId}>
                    <td>{w.fullName}{w.nickname ? ` (${w.nickname})` : ""}</td>
                    <td className="att-code">{w.workerCode}</td>
                    <td>{w.position || "—"}</td>
                    <td>{w.since}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </section>
  );
}
