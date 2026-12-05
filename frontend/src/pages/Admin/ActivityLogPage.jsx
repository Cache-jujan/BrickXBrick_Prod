import { useCallback, useEffect, useMemo, useState } from "react";
import { getAllAudit, listAuditProjects } from "../../api/auditApi";
import { AuditTrail } from "../../components/audit/AuditTrail";
import { Field } from "../../components/ui/Field";
import { useLocale } from "../../i18n/LocaleProvider";
import "./ActivityLogPage.css";

// C6: General Manager and HR & Payroll Officer. Who changed what, across every project. Read only: the trail cannot be edited or deleted.
const TYPES = ["", "Bom,BomItem,BomSection", "Contract,Payment", "Expense", "Task", "User", "Project", "Setting", "Worker", "AttendanceSheet"];
const TYPE_LABEL = {
  "": "audit.type_all",
  "Bom,BomItem,BomSection": "audit.type_bom",
  "Contract,Payment": "audit.type_contract",
  Expense: "audit.type_expense",
  Task: "audit.type_task",
  User: "audit.type_user",
  Project: "audit.type_project",
  Setting: "audit.type_setting",
  Worker: "audit.type_worker",
  AttendanceSheet: "audit.type_attendance",
};

export function ActivityLogPage() {
  const { t } = useLocale();
  const [projects, setProjects] = useState([]);
  const [projectId, setProjectId] = useState("");
  const [entityType, setEntityType] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  useEffect(() => {
    listAuditProjects().then((list) => setProjects(Array.isArray(list) ? list : [])).catch(() => setProjects([]));
  }, []);

  const filters = useMemo(() => {
    const f = {};
    if (projectId) f.projectId = projectId;
    if (entityType) f.entityType = entityType;
    if (from) f.from = from;
    if (to) f.to = to;
    return f;
  }, [projectId, entityType, from, to]);

  const load = useCallback((paging) => getAllAudit({ ...filters, ...paging }), [filters]);
  const rangeBad = from && to && from > to;

  return (
    <div className="activity-page">
      <header className="page-header">
        <div className="page-header-text">
          <h1>{t("nav.activity_log")}</h1>
          <p className="page-header-sub">{t("audit.page_sub")}</p>
        </div>
      </header>

      <div className="activity-filters">
        <Field as="select" label={t("nav.project")} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
          <option value="">{t("audit.all_projects")}</option>
          {projects.map((p) => (
            <option key={p.projectid ?? p.projectId ?? p.id} value={p.projectid ?? p.projectId ?? p.id}>{p.name}</option>
          ))}
        </Field>
        <Field as="select" label={t("audit.filter_type")} value={entityType} onChange={(e) => setEntityType(e.target.value)}>
          {TYPES.map((v) => <option key={v} value={v}>{t(TYPE_LABEL[v])}</option>)}
        </Field>
        <Field type="date" label={t("audit.from")} value={from} onChange={(e) => setFrom(e.target.value)} />
        <Field type="date" label={t("audit.to")} value={to} onChange={(e) => setTo(e.target.value)} error={rangeBad ? t("audit.range_bad") : undefined} />
      </div>

      {!rangeBad && <AuditTrail load={load} showProject />}
    </div>
  );
}
