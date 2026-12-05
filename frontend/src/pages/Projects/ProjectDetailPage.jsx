import { Fragment, useEffect, useState } from "react";
import { useParams, Link, useLocation } from "react-router-dom";
import {
  activateProject,
  cancelProject,
  suspendProject,
  resumeProject,
  completeProject,
  getCompletionCheck,
  getEligibleSiteManagers,
  getProjectOverview,
  updateProjectSiteManager,
} from "../../api/projectsApi";
import { createMilestone } from "../../api/milestonesApi";
import { createTask, completeTask } from "../../api/tasksApi";
import { listExpenses, approveExpense, rejectExpense } from "../../api/expensesApi";
import { getBom } from "../../api/bomApi";
import { getContract } from "../../api/contractApi";
import { extractErrorMessage } from "../../api/client";
import { useAuth } from "../../context/AuthContext";
import { Badge } from "../../components/ui/Badge";
import { Card } from "../../components/ui/Card";
import { Banner } from "../../components/ui/Banner";
import { Button } from "../../components/ui/Button";
import { Field } from "../../components/ui/Field";
import { ProgressBar } from "../../components/milestones/ProgressBar";
import { ProjectTimeline } from "../../components/milestones/ProjectTimeline";
import { TaskDocumentsDialog } from "../../components/milestones/TaskDocumentsDialog";
import { ProgressBreakdownDialog } from "../../components/milestones/ProgressBreakdownDialog";
import { EditTimelineModal } from "../../components/milestones/EditTimelineModal";
import { ManagerPicker } from "../../components/projects/ManagerPicker";
import { BackLink } from "../../components/ui/BackLink";
import { ProjectActivity } from "../../components/audit/ProjectActivity";
import { ProjectCrewAttendance } from "../../components/attendance/ProjectCrewAttendance";
import { useLocale } from "../../i18n/LocaleProvider";
import { useToast } from "../../components/ui/Toast";
import "./ProjectDetailPage.css";

const PESO_WHOLE = new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP", maximumFractionDigits: 0 });
const PESO_CENTS = new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP", minimumFractionDigits: 2 });
// Whole pesos stay short; amounts with centavos keep them (BOM totals often have them).
const PESO = {
  format: (value) => {
    const n = Number(value || 0);
    return (Math.abs(n * 100 - Math.round(n) * 100) < 0.5 ? PESO_WHOLE : PESO_CENTS).format(n);
  },
};
const LONG_DATE = { year: "numeric", month: "long", day: "numeric" };
const DATETIME_OPTIONS = { dateStyle: "medium", timeStyle: "short" };
const CLOSED_STATUSES = ["Completed", "Cancelled", "Archived"];

export function ProjectDetailPage() {
  const { id } = useParams();
  const routeLocation = useLocation();
  const { user } = useAuth();
  const { t, tv, formatDate } = useLocale();
  const toast = useToast();
  const fmtLong = (value) => (value ? formatDate(value, LONG_DATE) : t("projects.not_set"));
  const canReview = user.role === "General Manager" || user.role === "Project Manager";

  const [project, setProject] = useState(null);
  const [accessDenied, setAccessDenied] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const [expenses, setExpenses] = useState([]);
  const [expensesError, setExpensesError] = useState("");
  const [expensesLoading, setExpensesLoading] = useState(true);
  const [openId, setOpenId] = useState(null);
  const [actionError, setActionError] = useState("");
  // Reject needs a reason (the API returns 400 without one), so it goes
  // through a small modal: { expense } while open.
  const [rejecting, setRejecting] = useState(null);
  const [rejectReason, setRejectReason] = useState("");
  const [rejectBusy, setRejectBusy] = useState(false);

  const [siteManagers, setSiteManagers] = useState([]);
  const [siteManagersError, setSiteManagersError] = useState("");
  const [siteManagerSaving, setSiteManagerSaving] = useState(false);
  // GM lifecycle actions: { kind: "activate" | "suspend" | "resume" | "cancel" | "complete" } while a dialog is open.
  const [statusDialog, setStatusDialog] = useState(null);
  // Completing below 100% progress needs the GM to confirm the work is finished (a warning, not a block).
  const [finishConfirmed, setFinishConfirmed] = useState(false);
  // Open requests and Pending expenses shown before completing (a warning, not a block); null until loaded.
  const [openItems, setOpenItems] = useState(null);
  // Activating a project that has no milestones yet needs the GM to confirm (a warning, not a block).
  const [noPlanConfirmed, setNoPlanConfirmed] = useState(false);
  const [statusInput, setStatusInput] = useState("");
  const [resumeDate, setResumeDate] = useState("");
  const [statusBusy, setStatusBusy] = useState(false);
  const [statusError, setStatusError] = useState("");
  // F2: the project's Bill of Materials summary (GM and owning PM).
  const [bomInfo, setBomInfo] = useState(null);
  const [bomError, setBomError] = useState("");
  // F2: the signed contract and client payments summary (GM and owning PM).
  const [contractInfo, setContractInfo] = useState(null);
  // F3: milestone/task creation happens in-place via modals (was a separate
  // page). taskDialog carries the milestone it targets so the title can name it.
  const [milestoneDialog, setMilestoneDialog] = useState(false);
  // #5: phase picks how the milestone's tasks get owned, Planning tasks are
  // "Handled by: GM/PM" with no Site Manager involved, Construction tasks
  // keep the existing SM-assignment flow. Defaults to Construction so this
  // form behaves exactly like before unless the PM changes it.
  const [milestoneForm, setMilestoneForm] = useState({ name: "", dueDate: "", phase: "Construction" });
  const [milestoneBusy, setMilestoneBusy] = useState(false);
  const [milestoneError, setMilestoneError] = useState("");
  const [taskDialog, setTaskDialog] = useState(null); // { milestone } | null
  const [taskForm, setTaskForm] = useState({ taskName: "", dueDate: "", handledBy: "PM" });
  const [taskBusy, setTaskBusy] = useState(false);
  const [taskError, setTaskError] = useState("");
  // #5: the backend never rejects an out-of-phase-window due date, it just
  // flags it back: surfaced here as a dismissible info banner after a
  // successful create, not inside the (by-then-closed) modal.
  const [scheduleWarning, setScheduleWarning] = useState("");
  // #5: a Planning task has no SM review flow, the owning PM marks it done
  // directly. { task } while a confirm dialog is open.
  // Planning-task documents dialog: the task whose files are open, or null.
  const [docsTask, setDocsTask] = useState(null);
  const [breakdownOpen, setBreakdownOpen] = useState(false);
  // The PM's "Edit timeline" modal (rename, re-date, delete milestones and tasks).
  const [timelineDialog, setTimelineDialog] = useState(false);
  // Site Manager assignment moved from an always-open picker into a modal.
  const [smDialog, setSmDialog] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    setAccessDenied(false);
    getProjectOverview(id)
      .then((data) => {
        if (!cancelled) setProject(data);
      })
      .catch((err) => {
        if (cancelled) return;
        // assertProjectAccess in projects.js 403s a Project Manager who
        // isn't this project's projectmanagerid: a reachable, expected
        // state rather than an actual error.
        if (err?.response?.status === 403) {
          setAccessDenied(true);
        } else {
          setError(extractErrorMessage(err, t("errors.load_project")));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload per project, not on a language change
  }, [id]);

  const isGM = user.role === "General Manager";
  const isClosed = Boolean(project && CLOSED_STATUSES.includes(project.status));
  // Cancelled after it had gone Active: shown as "terminated", with a close-out summary.
  const terminated = Boolean(project && project.status === "Cancelled" && project.termination?.terminated);
  const canManageSiteManager = Boolean(
    project && !isClosed && (
      isGM ||
      (user.role === "Project Manager" && project.projectmanagerid === user.id)
    )
  );

  useEffect(() => {
    if (!canManageSiteManager) return undefined;
    let cancelled = false;
    setSiteManagersError("");
    getEligibleSiteManagers(id)
      .then((data) => { if (!cancelled) setSiteManagers(data); })
      .catch((err) => {
        if (!cancelled) setSiteManagersError(extractErrorMessage(err, t("errors.load_site_managers")));
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload per project, not on a language change
  }, [canManageSiteManager, id]);

  useEffect(() => {
    if (!project) return undefined;
    let cancelled = false;
    setBomError("");
    getBom(id)
      .then((data) => { if (!cancelled) setBomInfo(data); })
      .catch((err) => { if (!cancelled) setBomError(extractErrorMessage(err, t("errors.load_bom"))); });
    return () => { cancelled = true; };
    // Reload when the project's BOM status changes (e.g. after activation).
  }, [id, project?.bomstatus, Boolean(project)]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!canReview) return undefined;
    let cancelled = false;
    // A project manager who doesn't own this project gets a 403: the card just stays hidden.
    getContract(id)
      .then((data) => { if (!cancelled) setContractInfo(data); })
      .catch(() => { if (!cancelled) setContractInfo(null); });
    return () => { cancelled = true; };
  }, [id, canReview, project?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  // Links from the dashboard or a report breakdown can point at a section
  // (#milestones, #expenses). Scroll there once the page has loaded.
  useEffect(() => {
    if (loading || !routeLocation.hash) return;
    const target = document.getElementById(routeLocation.hash.slice(1));
    if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [loading, routeLocation.hash]);

  useEffect(() => {
    let cancelled = false;
    setExpensesLoading(true);
    setExpensesError("");
    listExpenses(id)
      .then((data) => { if (!cancelled) setExpenses(data); })
      .catch((err) => { if (!cancelled) setExpensesError(extractErrorMessage(err, t("errors.load_project_expenses"))); })
      .finally(() => { if (!cancelled) setExpensesLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload per project, not on a language change
  }, [id]);

  async function refreshAfterReview() {
    setExpenses(await listExpenses(id));
  }

  async function handleApprove(expenseId) {
    setActionError("");
    try {
      await approveExpense(expenseId);
      await refreshAfterReview();
    } catch (err) {
      setActionError(extractErrorMessage(err, t("errors.expense_approve")));
    }
  }

  function openReject(expense) {
    setActionError("");
    setRejectReason("");
    setRejecting(expense);
  }

  function closeReject() {
    if (rejectBusy) return;
    setRejecting(null);
    setRejectReason("");
    setActionError("");
  }

  async function handleReject() {
    if (!rejecting || !rejectReason.trim() || rejectBusy) return;
    setRejectBusy(true);
    setActionError("");
    try {
      await rejectExpense(rejecting.expenseid, rejectReason.trim());
      setRejecting(null);
      setRejectReason("");
      await refreshAfterReview();
    } catch (err) {
      setActionError(extractErrorMessage(err, t("errors.expense_reject")));
    } finally {
      setRejectBusy(false);
    }
  }

  async function handleSiteManagerChange(value) {
    const siteManagerId = value || null;
    setSiteManagerSaving(true);
    setSiteManagersError("");
    try {
      const updated = await updateProjectSiteManager(id, siteManagerId);
      setProject((previous) => ({ ...previous, ...updated }));
      setSiteManagers(await getEligibleSiteManagers(id));
      return true;
    } catch (err) {
      setSiteManagersError(extractErrorMessage(err, t("errors.update_sm")));
      return false;
    } finally {
      setSiteManagerSaving(false);
    }
  }

  function openMilestoneDialog() {
    setMilestoneError("");
    setMilestoneForm({ name: "", dueDate: "", phase: "Construction" });
    setMilestoneDialog(true);
  }

  function closeMilestoneDialog() {
    if (milestoneBusy) return;
    setMilestoneDialog(false);
  }

  async function handleCreateMilestone() {
    if (milestoneBusy) return;
    if (!milestoneForm.name.trim() || !milestoneForm.dueDate) {
      setMilestoneError(t("pd.err_milestone_required"));
      return;
    }
    setMilestoneBusy(true);
    setMilestoneError("");
    try {
      // milestones.js destructures projectID (capital ID) off req.body.
      const created = await createMilestone({
        projectID: id,
        name: milestoneForm.name.trim(),
        dueDate: milestoneForm.dueDate,
        phase: milestoneForm.phase,
      });
      setProject(await getProjectOverview(id));
      setMilestoneDialog(false);
      setScheduleWarning((created.warnings || [])[0] || "");
      toast.success(t("pd.toast_milestone_added", { name: milestoneForm.name.trim() }));
    } catch (err) {
      setMilestoneError(extractErrorMessage(err, t("errors.create_milestone")));
    } finally {
      setMilestoneBusy(false);
    }
  }

  function openTaskDialog(milestone) {
    setTaskError("");
    setTaskForm({ taskName: "", dueDate: "", handledBy: "PM" });
    setTaskDialog({ milestone });
  }

  function closeTaskDialog() {
    if (taskBusy) return;
    setTaskDialog(null);
  }

  async function handleCreateTask() {
    if (!taskDialog || taskBusy) return;
    if (!taskForm.taskName.trim() || !taskForm.dueDate) {
      setTaskError(t("pd.err_task_required"));
      return;
    }
    const isPlanning = taskDialog.milestone.phase === "Planning";
    setTaskBusy(true);
    setTaskError("");
    try {
      const created = await createTask(taskDialog.milestone.milestoneid, {
        taskName: taskForm.taskName.trim(),
        dueDate: taskForm.dueDate,
        ...(isPlanning ? { handledBy: taskForm.handledBy } : {}),
      });
      setProject(await getProjectOverview(id));
      setTaskDialog(null);
      setScheduleWarning((created.warnings || [])[0] || "");
      toast.success(t("pd.toast_task_added", { name: taskForm.taskName.trim(), milestone: taskDialog.milestone.name }));
    } catch (err) {
      setTaskError(extractErrorMessage(err, t("errors.create_task")));
    } finally {
      setTaskBusy(false);
    }
  }

  // The modal has already saved everything. Close it, show the first date
  // warning (if any), and reload the project so the timeline matches.
  async function handleTimelineSaved(result) {
    setTimelineDialog(false);
    toast.success(t("pd.toast_timeline_saved"));
    const warnings = result.warnings || [];
    setScheduleWarning(
      warnings.length > 1 ? `${warnings[0]} (and ${warnings.length - 1} more)` : warnings[0] || ""
    );
    try {
      setProject(await getProjectOverview(id));
    } catch {
      setScheduleWarning("Your changes were saved, but the page couldn't refresh. Reload to see them.");
    }
  }

  // The documents dialog saved a new attach instruction: keep the open task and the page's copy in step.
  async function handleInstructionSaved(updated) {
    setDocsTask((current) => (current ? { ...current, attachmentinstruction: updated.attachmentinstruction } : current));
    try {
      setProject(await getProjectOverview(id));
    } catch {
      // the dialog already shows the saved text; the page refreshes on the next load
    }
  }

  // Called from the documents dialog once it has a file attached. Throws on failure so the dialog can show why.
  async function handleTaskCompleteFromDocs(task) {
    await completeTask(task.taskid, {});
    setProject(await getProjectOverview(id));
    toast.success(t("pd.toast_task_completed", { name: task.taskname }));
  }

  function openStatusDialog(kind) {
    setStatusError("");
    setStatusInput(kind === "complete" ? new Date().toISOString().slice(0, 10) : "");
    setResumeDate("");
    setFinishConfirmed(false);
    setNoPlanConfirmed(false);
    setOpenItems(null);
    setStatusDialog({ kind });
    if (kind === "complete") {
      // A failed check only hides the warning; completing still works.
      getCompletionCheck(id).then(setOpenItems).catch(() => setOpenItems(null));
    }
  }

  function closeStatusDialog() {
    if (statusBusy) return;
    setStatusDialog(null);
    setStatusError("");
  }

  async function handleStatusAction() {
    if (!statusDialog || statusBusy) return;
    setStatusBusy(true);
    setStatusError("");
    try {
      if (statusDialog.kind === "activate") await activateProject(id);
      if (statusDialog.kind === "suspend") await suspendProject(id, statusInput.trim(), resumeDate || undefined);
      if (statusDialog.kind === "resume") await resumeProject(id);
      if (statusDialog.kind === "cancel") await cancelProject(id, statusInput.trim());
      if (statusDialog.kind === "complete") await completeProject(id, statusInput);
      setProject(await getProjectOverview(id));
      setStatusDialog(null);
    } catch (err) {
      setStatusError(extractErrorMessage(err, t("errors.update_status")));
    } finally {
      setStatusBusy(false);
    }
  }

  if (loading) return <p className="dashboard-loading">{t("projects.loading_one")}</p>;

  if (accessDenied) {
    return (
      <div className="project-detail-terminal">
        <Banner tone="info" title={t("bom.no_access_title")}>
          {t("pd.no_access_body")}
        </Banner>
        <BackLink to="/projects">{t("projects.back")}</BackLink>
      </div>
    );
  }
  if (error) {
    return (
      <div className="project-detail-terminal">
        <Banner tone="error" title={error} />
        <BackLink to="/projects">{t("projects.back")}</BackLink>
      </div>
    );
  }
  if (!project) return null;

  // Only approved expenses count against the budget; pending ones are shown
  // separately so the GM can see what is about to land.
  const approvedTotal = expenses.filter((e) => e.status === "Approved").reduce((sum, e) => sum + Number(e.amount || 0), 0);
  const pendingTotal = expenses.filter((e) => e.status === "Pending").reduce((sum, e) => sum + Number(e.amount || 0), 0);
  const budget = Number(project.budget || 0);
  const budgetUsedPct = budget > 0 ? Math.round((approvedTotal / budget) * 100) : 0;
  // Overall completion = mean of milestone completion %, computed server-side
  // (projects.js DETAIL_SELECT) and carried on the overview payload.
  const progressPct = Math.round(Number(project.progress || 0));
  const location = [project.siteaddress, project.municipality, project.province].filter(Boolean).join(", ");

  // The General Manager or the owning Project Manager may plan milestones/tasks, mirrors
  // getOwnedProject's check in backend/src/routes/milestones.js.
  const canManage = (isGM || (user.role === "Project Manager" && project.projectmanagerid === user.id)) && !isClosed;
  // Planning-task documents: the GM (any project) or the owning PM may open
  // them (the backend enforces the same); changing them stops once the
  // project is closed or the task is completed.
  const canViewTaskDocuments = isGM || (user.role === "Project Manager" && project.projectmanagerid === user.id);
  const hasSiteManager = Boolean(project.sitemanagerid);
  // Daily check-ins exist once a project has been activated: the GM and the owning PM can read them.
  const showCheckinsLink = project.status !== "Draft" && (isGM || (user.role === "Project Manager" && project.projectmanagerid === user.id));
  const bom = bomInfo?.bom || null;
  const bomApproved = project.bomstatus === "Approved";
  const bomWarningCount = (bom?.warnings || []).filter((w) => w.level === "warning").length;
  const contract = contractInfo?.contract || null;
  const contractSummary = contractInfo?.summary || null;
  const contractWarnings = (contractSummary?.warnings || []).filter((w) => w.level === "warning").length;
  const bomPath = `/projects/${project.projectid}/bom`;
  const contractPath = `/projects/${project.projectid}/contract`;
  // Where each missing step is finished: the team section on this page, or the page that records it.
  const goToTeam = { label: t("pd.action_assign"), scrollTo: "pd-team-title" };
  const activationChecks = [
    { key: "pm", label: t("pd.check_pm"), done: Boolean(project.projectmanagerid), action: goToTeam },
    { key: "sm", label: t("pd.check_sm"), done: hasSiteManager, action: goToTeam },
    {
      key: "bom",
      action: { label: bom ? t("pd.review_approve") : t("pd.add_bom"), to: bomPath },
      label:
        bomApproved && bom?.clientAgreedOn
          ? t(bom.clientAgreedBy ? "pd.check_bom_agreed_by" : "pd.check_bom_agreed", {
              date: formatDate(`${bom.clientAgreedOn}T00:00:00`, { dateStyle: "medium" }),
              who: bom.clientAgreedBy,
            })
          : t("pd.check_bom"),
      done: bomApproved,
    },
    // The signed contract is recorded after the BOM price is agreed (only the GM and PM can see it).
    ...(canReview
      ? [{ key: "contract", label: t("pd.check_contract"), done: Boolean(contract), action: { label: t("pd.add_contract"), to: contractPath } }]
      : []),
    // The down payment is the go signal to start work. A 0% down payment has nothing to wait for.
    ...(canReview && !(contract && Number(contract.downPaymentPercent) === 0)
      ? [{
          key: "down",
          label: t("pd.check_down_payment"),
          done: (contractSummary?.receivedByKind?.["Down Payment"] ?? 0) > 0,
          // Payments are recorded against the contract, so that comes first.
          action: contract ? { label: t("contract.record_payment"), to: contractPath } : null,
          note: contract ? null : t("pd.after_contract"),
        }]
      : []),
  ];
  const readyToActivate = activationChecks.every((c) => c.done);
  const hasNoMilestones = !(Array.isArray(project.milestones) && project.milestones.length > 0);
  const stepsDone = activationChecks.filter((c) => c.done).length;

  function goToStep(action) {
    closeStatusDialog();
    if (action.scrollTo) document.getElementById(action.scrollTo)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <div className="project-detail">
      <BackLink to="/projects">{t("projects.back")}</BackLink>

      <header className="pd-header">
        <div className="pd-header-text">
          <div className="pd-title-row">
            <h1>{project.name}</h1>
            <Badge status={project.status}>{terminated ? t("status.terminated") : undefined}</Badge>
          </div>
          <p className="pd-meta">
            {[project.clientname, project.projecttype, project.municipality].filter(Boolean).join(" · ")}
          </p>
        </div>
        {((isGM && !isClosed) || showCheckinsLink) && (
          <div className="page-header-actions">
            {showCheckinsLink && (
              <Link to={`/projects/${project.projectid}/checkins`} className="btn btn-secondary">{t("pd.daily_checkins")}</Link>
            )}
            {isGM && !isClosed && (<>
            <Button variant="danger" onClick={() => openStatusDialog("cancel")}>{project.activatedat ? t("pd.terminate_project") : t("pd.cancel_project")}</Button>
            <Link to={`/projects/${project.projectid}/edit`} className="btn btn-secondary">{t("pd.edit_details")}</Link>
            {project.status === "Draft" && (
              <Button onClick={() => openStatusDialog("activate")}>{t("pd.activate")}</Button>
            )}
            {project.status === "Active" && (<>
              <Button variant="secondary" onClick={() => openStatusDialog("suspend")}>{t("pd.suspend_project")}</Button>
              <Button onClick={() => openStatusDialog("complete")}>{t("pd.mark_completed")}</Button>
            </>)}
            {project.status === "Suspended" && (
              <Button onClick={() => openStatusDialog("resume")}>{t("pd.resume_project")}</Button>
            )}
            </>)}
          </div>
        )}
      </header>

      {project.status === "Draft" && (
        <Banner tone="info" title={t("pd.draft_title")}>
          {t("pd.draft_body")}
          {!readyToActivate &&
            ` ${t("pd.still_needed", { list: activationChecks.filter((c) => !c.done).map((c) => c.label).join(", ") })}`}
        </Banner>
      )}
      {project.status === "Suspended" && (
        <Banner tone="warning" title={t("pd.suspended_title")}>
          {project.suspensionreason}
          {project.suspendedat ? `. ${t("pd.suspended_since", { date: formatDate(project.suspendedat, LONG_DATE) })}` : ""}
          {project.expectedresumedate ? ` ${t("pd.expected_resume", { date: formatDate(project.expectedresumedate, LONG_DATE) })}` : ""}
          {` ${t("pd.suspended_note")}`}
        </Banner>
      )}
      {project.status === "Cancelled" && (
        <Banner tone="warning" title={terminated ? t("pd.terminated_title") : t("pd.cancelled_title")}>
          {project.cancellationreason}
          {project.cancelledat ? ` (${formatDate(project.cancelledat, DATETIME_OPTIONS)})` : ""}
          {terminated && (
            <dl className="pd-term-summary">
              <div><dt>{t("pd.term_spent")}</dt><dd>{PESO.format(project.termination.spent)} / {PESO.format(project.budget)}</dd></div>
              <div><dt>{t("pd.term_open")}</dt><dd>{project.termination.openRequests}</dd></div>
            </dl>
          )}
        </Banner>
      )}
      {(project.warnings || []).map((w) => (
        <Banner key={w.code} tone="warning" title={w.message} />
      ))}

      {project.description && <p className="pd-description">{project.description}</p>}

      <section className="pd-summary" aria-label={t("pd.summary")}>
        <div className="pd-group">
          <h2 className="pd-group-title">{t("projects.budget")}</h2>
          <dl>
            <div><dt>{t("pd.target_budget")}</dt><dd className="num-left">{budget > 0 ? PESO.format(budget) : <span className="pd-dd-note">{t("projects.budget_not_set")}</span>}</dd></div>
            <div>
              <dt>{t("dashboard.approved_spending")}</dt>
              <dd className="num-left">
                {PESO.format(approvedTotal)} <span className="pd-dd-note">{t("pd.of_budget", { percent: budgetUsedPct })}</span>
              </dd>
            </div>
            <div>
              <dt>{t("pd.waiting_approval")}</dt>
              <dd className="num-left">{pendingTotal ? PESO.format(pendingTotal) : <span className="pd-dd-note">{t("split.none")}</span>}</dd>
            </div>
            <div className="pd-progress">
              <dt>{t("pd.work_progress")}</dt>
              <dd>
                <button type="button" className="pd-progress-track pd-progress-clickable" onClick={() => setBreakdownOpen(true)} aria-haspopup="dialog" title={t("pd.progress_breakdown_title")}>
                  <ProgressBar value={progressPct} />
                  <span className="pd-progress-pct">{progressPct}%</span>
                </button>
              </dd>
            </div>
          </dl>
        </div>
        <div className="pd-group">
          <h2 className="pd-group-title">{t("form.section_timeline")}</h2>
          <dl>
            <div><dt>{t("form.date_dev")}</dt><dd>{fmtLong(project.startdate)}</dd></div>
            <div><dt>{t("form.date_construction")}</dt><dd>{fmtLong(project.constructionstartdate)}</dd></div>
            <div><dt>{t("form.date_end")}</dt><dd>{fmtLong(project.enddate)}</dd></div>
            {project.actualcompletiondate && (
              <div><dt>{t("pd.turnover")}</dt><dd>{fmtLong(project.actualcompletiondate)}</dd></div>
            )}
          </dl>
        </div>
        <div className="pd-group">
          <h2 className="pd-group-title">{t("form.section_site")}</h2>
          <dl>
            <div><dt>{t("pd.type")}</dt><dd>{project.projecttype || t("projects.not_set")}</dd></div>
            <div><dt>{t("projects.location")}</dt><dd>{location || t("projects.not_set")}</dd></div>
            <div><dt>{t("pd.client")}</dt><dd>{project.clientname}</dd></div>
            {project.createdfromtemplatename && (
              <div><dt>{t("pd.started_from")}</dt><dd>{t("pd.from_template", { name: project.createdfromtemplatename })}</dd></div>
            )}
            {project.copiedfromprojectname && (
              <div><dt>{t("pd.started_from")}</dt><dd>{t("pd.copy_of", { name: project.copiedfromprojectname })}</dd></div>
            )}
          </dl>
        </div>
      </section>

      <section className="pd-bom" aria-labelledby="pd-money-title">
        <div className="section-head">
          <h2 id="pd-money-title">{contractInfo ? t("pd.bom_contract_title") : t("nav.bill_of_materials")}</h2>
        </div>
        <div className={`pd-money${contractInfo ? "" : " pd-money-single"}`}>
          <div className="pd-money-col">
            <div className="pd-money-head">
              <h3>{t("nav.bill_of_materials")}</h3>
              {bom && (
                <Link to={`/projects/${project.projectid}/bom`} className="btn btn-secondary btn-sm">
                  {isGM && !isClosed && bom.status === "Draft" ? t("pd.review_approve") : t("pd.open_bom")}
                </Link>
              )}
              {!bomError && bomInfo && !bom && isGM && !isClosed && (
                <Link to={`/projects/${project.projectid}/bom`} className="btn btn-primary btn-sm">{t("pd.add_bom")}</Link>
              )}
            </div>
            {bomError && <Banner tone="error" title={bomError} />}
            {!bomError && bomInfo && !bom && (
              <div className="pd-money-empty">
                <p>{isGM && !isClosed ? t("pd.bom_add_help") : t("pd.bom_none_gm")}</p>
              </div>
            )}
            {bom && (
              <>
                <div className="pd-bom-status">
                  <Badge status={bom.status === "Approved" ? "Approved" : "Draft"} />
                  <span>
                    {bom.status === "Approved"
                      ? bom.approvedAt
                        ? t("pd.bom_approved_at", { date: formatDate(bom.approvedAt, DATETIME_OPTIONS) })
                        : t("status.approved")
                      : bomWarningCount
                        ? bomWarningCount === 1
                          ? t("pd.bom_check_one")
                          : t("pd.bom_check_other", { count: bomWarningCount })
                        : t("pd.bom_not_approved")}
                  </span>
                </div>
                <dl className="pd-bom-figures pd-money-figures">
                  <div><dt>{t("pd.items")}</dt><dd>{t("pd.items_in_sections", { items: bom.totals.itemCount, sections: bom.totals.sectionCount })}</dd></div>
                  {/* BOM figures always show centavos, like the BOM itself */}
                  <div><dt>{t("bom.materials")}</dt><dd className="num">{PESO_CENTS.format(bom.totals.materials)}</dd></div>
                  <div><dt>{t("pd.labor_other")}</dt><dd className="num">{PESO_CENTS.format(bom.totals.labor)}</dd></div>
                  <div><dt>{t("pd.total")}</dt><dd className="num pd-bom-total">{PESO_CENTS.format(bom.totals.total)}</dd></div>
                </dl>
              </>
            )}
          </div>

          {contractInfo && (
            <div className="pd-money-col">
              <div className="pd-money-head">
                <h3 id="pd-contract-title">{t("contract.title")}</h3>
                {contract && (
                  <Link to={`/projects/${project.projectid}/contract`} className="btn btn-secondary btn-sm">
                    {t("pd.open_contract")}
                  </Link>
                )}
                {!contract && isGM && !isClosed && (
                  <Link to={`/projects/${project.projectid}/contract`} className="btn btn-primary btn-sm">{t("pd.add_contract")}</Link>
                )}
              </div>
              {!contract && (
                <div className="pd-money-empty">
                  <p>{t("pd.contract_none")}</p>
                </div>
              )}
              {contract && contractSummary && (
                <>
                  {contractWarnings > 0 && (
                    <div className="pd-bom-status">
                      <span>{contractWarnings === 1 ? t("pd.contract_notes_one") : t("pd.contract_notes_other", { count: contractWarnings })}</span>
                    </div>
                  )}
                  <dl className="pd-bom-figures pd-money-figures">
                    <div><dt>{t("contract.amount")}</dt><dd className="num pd-bom-total">{PESO_CENTS.format(contractSummary.contractAmount)}</dd></div>
                    <div><dt>{t("contract.received")}</dt><dd className="num">{PESO_CENTS.format(contractSummary.receivedTotal)}</dd></div>
                    <div><dt>{t("contract.to_collect")}</dt><dd className="num">{PESO_CENTS.format(contractSummary.remainingToCollect)}</dd></div>
                    <div><dt>{t("contract.cash")}</dt><dd className="num">{PESO_CENTS.format(contractSummary.cashPosition)}</dd></div>
                  </dl>
                </>
              )}
            </div>
          )}
        </div>
      </section>

      <section className="pd-team" aria-labelledby="pd-team-title">
        <div className="section-head">
          <h2 id="pd-team-title">{t("form.section_team")}</h2>
          {isGM && !isClosed && (
            <span className="section-head-note">{t("pd.change_pm_hint")}</span>
          )}
        </div>
        <div className="pd-team-grid">
          <div className="pd-person">
            <p className="pd-person-role">Project Manager</p>
            <p className="pd-person-name">{project.projectmanagername || t("projects.not_assigned")}</p>
            {project.projectmanageremail && <p className="pd-person-email">{project.projectmanageremail}</p>}
          </div>
          <div className="pd-person">
            <p className="pd-person-role">Site Manager</p>
            <p className="pd-person-name">{project.sitemanagername || t("pd.not_assigned_yet")}</p>
            {project.sitemanageremail && <p className="pd-person-email">{project.sitemanageremail}</p>}
            {canManageSiteManager && (
              <div className="pd-person-control">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => { setSiteManagersError(""); setSmDialog(true); }}
                >
                  {project.sitemanagerid ? t("pd.change") : t("pd.assign_sm")}
                </button>
                {!smDialog && siteManagersError && <p className="field-error">{siteManagersError}</p>}
              </div>
            )}
          </div>
        </div>
      </section>

      <div className="project-detail-milestones" id="milestones">
        {!hasSiteManager && canManage && (
          <Banner tone="info" title={t("pd.no_sm_title")}>
            {t("pd.no_sm_body")}
          </Banner>
        )}
        {scheduleWarning && <Banner tone="warning" title={scheduleWarning} />}
        <ProjectTimeline
          project={project}
          canManage={canManage}
          onAddMilestone={openMilestoneDialog}
          onEditTimeline={() => setTimelineDialog(true)}
          onAddTask={openTaskDialog}
          onCompleteTask={canViewTaskDocuments ? setDocsTask : undefined}
          onOpenDocuments={canViewTaskDocuments ? setDocsTask : undefined}
        />
      </div>

      <div className="section-head" id="expenses">
        <h2>{t("nav.expenses")}</h2>
        {!expensesLoading && expenses.length > 0 && (
          <span className="section-head-note">{t("pd.recorded", { count: expenses.length, amount: PESO.format(approvedTotal) })}</span>
        )}
      </div>

      {expensesError && <Banner tone="error" title={expensesError} />}
      {actionError && !rejecting && <Banner tone="error" title={actionError} />}
      {!expensesError && expensesLoading && <p className="dashboard-loading">{t("dashboard.loading_expenses")}</p>}
      {!expensesError && !expensesLoading && expenses.length === 0 && (
        <Banner tone="empty" title={t("pd.no_expenses")}>
          {t("pd.no_expenses_body")}
        </Banner>
      )}
      {!expensesError && !expensesLoading && expenses.length > 0 && (
        <Card className="users-table-card">
          <div className="table-scroll">
            <table className="users-table project-detail-table">
              <thead>
                <tr><th>{t("dashboard.vendor")}</th><th>{t("dashboard.category")}</th><th>{t("dashboard.date")}</th><th className="num">{t("dashboard.amount")}</th><th>{t("dashboard.status")}</th></tr>
              </thead>
              <tbody>
                {expenses.map((e) => {
                  const isOpen = openId === e.expenseid;
                  return (
                    <Fragment key={e.expenseid}>
                      <tr
                        className={"project-detail-expense-row" + (isOpen ? " project-detail-expense-row-open" : "")}
                        onClick={() => setOpenId(isOpen ? null : e.expenseid)}
                      >
                        <td>{e.vendorname}</td>
                        <td>{tv("category", e.category)}</td>
                        <td>{fmtLong(e.receiptdate)}</td>
                        <td className="num">{PESO.format(e.amount)}</td>
                        <td>
                          <span className="project-detail-badges">
                            <Badge status={e.status} />
                          </span>
                        </td>
                      </tr>
                      {isOpen && (
                        <tr className="project-detail-expense-detail">
                          <td colSpan={5}>
                            <div className="expense-detail-grid">
                              <p><strong>{t("expenses.submitted_by")}</strong> {e.submittedbyname}</p>
                              <p><strong>{t("expenses.quantity")}</strong> {e.quantity}</p>
                              <p><strong>{t("expenses.tin")}</strong> {e.tin || "—"}</p>
                              <p><strong>{t("expenses.bir_permit")}</strong> {e.birpermitnumber || "—"}</p>
                            </div>
                            {e.lineitems && (
                              <ul className="expense-detail-items">
                                {(typeof e.lineitems === "string" ? JSON.parse(e.lineitems) : e.lineitems).map((li, i) => (
                                  <li key={i}>{li.description} — {PESO.format(li.amount)}</li>
                                ))}
                              </ul>
                            )}
                            {e.receiptimageurl && (
                              <a href={e.receiptimageurl} target="_blank" rel="noreferrer">{t("expenses.view_receipt")}</a>
                            )}

                            {e.submittedby === user.id && user.role === "General Manager" && (
                              <Banner tone="warning" title={t("expenses.own_title")}>
                                {t("expenses.own_body")}
                              </Banner>
                            )}

                            {canReview && e.status === "Pending" && (
                              e.submittedby === user.id && user.role !== "General Manager" ? (
                                <p>{t("expenses.own_waiting")}</p>
                              ) : (
                                <div className="expense-detail-actions">
                                  <Button onClick={() => handleApprove(e.expenseid)}>{t("expenses.approve")}</Button>
                                  {!(e.submittedby === user.id && user.role === "General Manager") && (
                                    <Button variant="danger" onClick={() => openReject(e)}>{t("expenses.reject")}</Button>
                                  )}
                                </div>
                              )
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {showCheckinsLink && <ProjectCrewAttendance projectId={project.projectid} />}

      {canViewTaskDocuments && <ProjectActivity projectId={project.projectid} />}

      {statusDialog && (
        <div className="modal-overlay" role="presentation" onClick={closeStatusDialog}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="project-status-title" onClick={(ev) => ev.stopPropagation()}>
            {statusDialog.kind === "activate" && (
              <>
                <h2 id="project-status-title" className="modal-title">
                  {readyToActivate ? t("pd.activate_title") : t("pd.not_ready")}
                </h2>
                {!readyToActivate && (
                  <>
                    <p className="pd-steps-count">{t("pd.steps_done", { done: stepsDone, total: activationChecks.length })}</p>
                    <div
                      className="pd-steps-bar"
                      role="progressbar"
                      aria-valuemin={0}
                      aria-valuemax={activationChecks.length}
                      aria-valuenow={stepsDone}
                      aria-label={t("pd.steps_done", { done: stepsDone, total: activationChecks.length })}
                    >
                      <div className="pd-steps-fill" style={{ width: `${(stepsDone / activationChecks.length) * 100}%` }} />
                    </div>
                  </>
                )}
                <ul className="pd-checklist pd-checklist-steps">
                  {activationChecks.map((c) => (
                    <li key={c.key} className={c.done ? "pd-check-done" : "pd-check-missing"}>
                      <span className="pd-check-icon" aria-hidden="true">{c.done ? "✓" : ""}</span>
                      <span className="pd-check-label">
                        {c.label}
                        {!c.done && c.note && <small>{c.note}</small>}
                      </span>
                      {!c.done && c.action && (
                        c.action.to ? (
                          <Link to={c.action.to} className="btn btn-secondary btn-sm" onClick={closeStatusDialog}>{c.action.label}</Link>
                        ) : (
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => goToStep(c.action)}>{c.action.label}</button>
                        )
                      )}
                    </li>
                  ))}
                </ul>
                <p className="modal-body">
                  {readyToActivate ? t("pd.activate_body") : t("pd.complete_missing")}
                </p>
                {readyToActivate && hasNoMilestones && (
                  <>
                    <Banner tone="warning" title={t("pd.activate_no_plan")} />
                    <label className="pd-confirm-check">
                      <input type="checkbox" checked={noPlanConfirmed} onChange={(ev) => setNoPlanConfirmed(ev.target.checked)} />
                      {t("pd.activate_no_plan_confirm")}
                    </label>
                  </>
                )}
              </>
            )}
            {statusDialog.kind === "complete" && (
              <>
                <h2 id="project-status-title" className="modal-title">{t("pd.complete_title")}</h2>
                <Field
                  label={t("pd.actual_completion")}
                  required
                  type="date"
                  value={statusInput}
                  onChange={(ev) => setStatusInput(ev.target.value)}
                />
                {openItems && (openItems.openTickets > 0 || openItems.pendingExpenses > 0) && (
                  <Banner
                    tone="warning"
                    title={t("pd.complete_open_items", { tickets: openItems.openTickets, expenses: openItems.pendingExpenses })}
                  >
                    {t("pd.complete_open_items_body")}
                  </Banner>
                )}
                {progressPct < 100 && (
                  <>
                    <Banner tone="warning" title={t("pd.complete_warn", { pct: progressPct })} />
                    <label className="pd-confirm-check">
                      <input type="checkbox" checked={finishConfirmed} onChange={(ev) => setFinishConfirmed(ev.target.checked)} />
                      {t("pd.complete_confirm")}
                    </label>
                  </>
                )}
              </>
            )}
            {statusDialog.kind === "suspend" && (
              <>
                <h2 id="project-status-title" className="modal-title">{t("pd.suspend_title")}</h2>
                <p className="modal-body">{t("pd.suspend_body")}</p>
                <Field
                  label={t("bom.reason")}
                  required
                  as="textarea"
                  maxLength={500}
                  placeholder={t("pd.suspend_reason_ph")}
                  value={statusInput}
                  onChange={(ev) => setStatusInput(ev.target.value)}
                />
                <Field
                  label={t("pd.expected_resume_label")}
                  type="date"
                  min={new Date().toISOString().slice(0, 10)}
                  value={resumeDate}
                  onChange={(ev) => setResumeDate(ev.target.value)}
                />
              </>
            )}
            {statusDialog.kind === "resume" && (
              <>
                <h2 id="project-status-title" className="modal-title">{t("pd.resume_title")}</h2>
                <p className="modal-body">{t("pd.resume_body")}</p>
              </>
            )}
            {statusDialog.kind === "cancel" && (
              <>
                <h2 id="project-status-title" className="modal-title">{project.activatedat ? t("pd.terminate_title") : t("pd.cancel_title")}</h2>
                <p className="modal-body">{project.activatedat ? t("pd.terminate_body") : t("pd.cancel_body")}</p>
                <Field
                  label={t("bom.reason")}
                  required
                  as="textarea"
                  placeholder={t("pd.cancel_reason_ph")}
                  value={statusInput}
                  onChange={(ev) => setStatusInput(ev.target.value)}
                />
              </>
            )}
            {statusError && <Banner tone="error" title={statusError} />}
            <div className="modal-actions">
              <Button variant="secondary" onClick={closeStatusDialog} disabled={statusBusy}>{t("bom.back")}</Button>
              {!(statusDialog.kind === "activate" && !readyToActivate) && <Button
                variant={statusDialog.kind === "cancel" ? "danger" : "primary"}
                onClick={handleStatusAction}
                disabled={
                  statusBusy ||
                  (statusDialog.kind === "activate"
                    ? !readyToActivate || (hasNoMilestones && !noPlanConfirmed)
                    : statusDialog.kind === "resume"
                      ? false
                      : statusDialog.kind === "complete"
                        ? !statusInput.trim() || (progressPct < 100 && !finishConfirmed)
                        : !statusInput.trim())
                }
              >
                {statusBusy ? t("common.saving") : statusDialog.kind === "activate" ? t("pd.activate_btn") : statusDialog.kind === "complete" ? t("pd.complete_btn") : statusDialog.kind === "suspend" ? t("pd.suspend_btn") : statusDialog.kind === "resume" ? t("pd.resume_btn") : project.activatedat ? t("pd.terminate_btn") : t("pd.cancel_btn")}
              </Button>}
            </div>
          </div>
        </div>
      )}
      {milestoneDialog && (
        <div className="modal-overlay" role="presentation" onClick={closeMilestoneDialog}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="pd-milestone-title" onClick={(ev) => ev.stopPropagation()}>
            <h2 id="pd-milestone-title" className="modal-title">{t("pd.add_milestone")}</h2>
            <Field
              label={t("pd.milestone_name")}
              required
              placeholder={t("pd.milestone_ph")}
              value={milestoneForm.name}
              onChange={(ev) => setMilestoneForm((f) => ({ ...f, name: ev.target.value }))}
            />
            <Field
              label={t("mobile.due_date")}
              required
              type="date"
              value={milestoneForm.dueDate}
              onChange={(ev) => setMilestoneForm((f) => ({ ...f, dueDate: ev.target.value }))}
            />
            <Field
              as="select"
              label={t("pd.phase")}
              value={milestoneForm.phase}
              onChange={(ev) => setMilestoneForm((f) => ({ ...f, phase: ev.target.value }))}
            >
              <option value="Construction">{t("projects.construction")}</option>
              <option value="Planning">{t("pd.phase_planning")}</option>
            </Field>
            <p className="modal-body">
              {milestoneForm.phase === "Planning" ? t("pd.milestone_planning_help") : t("pd.milestone_construction_help")}
            </p>
            {milestoneError && <Banner tone="error" title={milestoneError} />}
            <div className="modal-actions">
              <Button variant="secondary" onClick={closeMilestoneDialog} disabled={milestoneBusy}>{t("common.cancel")}</Button>
              <Button onClick={handleCreateMilestone} disabled={milestoneBusy || !milestoneForm.name.trim() || !milestoneForm.dueDate}>
                {milestoneBusy ? t("pd.adding") : t("pd.add_milestone_btn")}
              </Button>
            </div>
          </div>
        </div>
      )}
      {taskDialog && (
        <div className="modal-overlay" role="presentation" onClick={closeTaskDialog}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="pd-task-title" onClick={(ev) => ev.stopPropagation()}>
            <h2 id="pd-task-title" className="modal-title">{t("pd.add_task_to", { name: taskDialog.milestone.name })}</h2>
            <p className="modal-body">
              {taskDialog.milestone.phase === "Planning" ? t("pd.task_planning_help") : t("pd.task_auto_help")}
            </p>
            <Field
              label={t("pd.task_name")}
              required
              placeholder={t("pd.task_ph")}
              value={taskForm.taskName}
              onChange={(ev) => setTaskForm((f) => ({ ...f, taskName: ev.target.value }))}
            />
            <Field
              label={t("mobile.due_date")}
              required
              type="date"
              value={taskForm.dueDate}
              onChange={(ev) => setTaskForm((f) => ({ ...f, dueDate: ev.target.value }))}
            />
            {taskDialog.milestone.phase === "Planning" && (
              <Field
                as="select"
                label={t("pd.handled_by")}
                required
                value={taskForm.handledBy}
                onChange={(ev) => setTaskForm((f) => ({ ...f, handledBy: ev.target.value }))}
              >
                <option value="PM">Project Manager</option>
                <option value="GM">General Manager</option>
              </Field>
            )}
            {taskError && <Banner tone="error" title={taskError} />}
            <div className="modal-actions">
              <Button variant="secondary" onClick={closeTaskDialog} disabled={taskBusy}>{t("common.cancel")}</Button>
              <Button onClick={handleCreateTask} disabled={taskBusy || !taskForm.taskName.trim() || !taskForm.dueDate}>
                {taskBusy ? t("pd.adding") : t("pd.add_task_btn")}
              </Button>
            </div>
          </div>
        </div>
      )}
      {timelineDialog && (
        <EditTimelineModal
          project={project}
          onClose={() => setTimelineDialog(false)}
          onSaved={handleTimelineSaved}
        />
      )}
      {breakdownOpen && <ProgressBreakdownDialog project={project} onClose={() => setBreakdownOpen(false)} />}
      {docsTask && (
        <TaskDocumentsDialog
          task={docsTask}
          canEdit={canViewTaskDocuments && !isClosed && docsTask.status !== "Completed"}
          onClose={() => setDocsTask(null)}
          canEditInstruction={canManage && docsTask.status !== "Completed"}
          onInstructionSaved={handleInstructionSaved}
          onComplete={canManage && docsTask.status !== "Completed" ? handleTaskCompleteFromDocs : undefined}
        />
      )}
      {smDialog && (
        <div className="modal-overlay" role="presentation" onClick={() => { if (!siteManagerSaving) setSmDialog(false); }}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="pd-sm-title" onClick={(ev) => ev.stopPropagation()}>
            <h2 id="pd-sm-title" className="modal-title">
              {project.sitemanagerid ? t("pd.sm_change_title") : t("pd.assign_sm")}
            </h2>
            <p className="modal-body">{t("pd.sm_help")}</p>
            <ManagerPicker
              label="Site Manager"
              managers={siteManagers}
              loading={false}
              value={project.sitemanagerid || ""}
              currentId={project.sitemanagerid}
              emptyOptionLabel={t("pd.no_sm")}
              disabled={siteManagerSaving || siteManagers.length === 0}
              onChange={async (value) => { const ok = await handleSiteManagerChange(value); if (ok) setSmDialog(false); }}
            />
            {siteManagerSaving && <p className="project-detail-assignment-status">{t("pd.updating_assignment")}</p>}
            {siteManagersError && <Banner tone="error" title={siteManagersError} />}
            <div className="modal-actions">
              <Button variant="secondary" onClick={() => setSmDialog(false)} disabled={siteManagerSaving}>{t("pd.close")}</Button>
            </div>
          </div>
        </div>
      )}
      {rejecting && (
        <div className="modal-overlay" role="presentation" onClick={closeReject}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="project-reject-title" onClick={(ev) => ev.stopPropagation()}>
            <h2 id="project-reject-title" className="modal-title">{t("expenses.confirm_reject_title")}</h2>
            <p className="modal-body">
              <strong>{rejecting.vendorname}</strong> · {PESO.format(rejecting.amount)}. {t("pd.reject_body")}
            </p>
            <Field
              label={t("expenses.reason_label")}
              required
              as="textarea"
              placeholder={t("expenses.reason_placeholder")}
              value={rejectReason}
              onChange={(ev) => setRejectReason(ev.target.value)}
            />
            {actionError && <Banner tone="error" title={actionError} />}
            <div className="modal-actions">
              <Button variant="secondary" onClick={closeReject} disabled={rejectBusy}>{t("common.cancel")}</Button>
              <Button variant="danger" onClick={handleReject} disabled={rejectBusy || !rejectReason.trim()}>
                {rejectBusy ? t("common.saving") : t("expenses.reject")}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
