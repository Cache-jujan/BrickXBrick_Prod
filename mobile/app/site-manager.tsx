import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Redirect, router, useFocusEffect, type Href } from "expo-router";

import { COLORS, FONT } from "@/constants/expense-flow-colors";
import { type AssignedTask } from "@/lib/api";
import { loadAssignedTasks, loadCheckinsToday } from "@/lib/cached-api";
import { getSession } from "@/lib/auth";
import { useOnNewNotifications } from "@/lib/notification-events";
import { ARCHIVE_AFTER_DAYS, dueLabel, projectSummaries, splitTasks, toDay } from "@/lib/sm-dashboard";
import { getPendingTaskUpdateForTask } from "@/lib/sync/db";
import { describeLoadError } from "@/lib/sync/messages";
import { useNetwork } from "@/lib/sync/network-context";
import { savedAtLabel } from "@/lib/sync/offline-cache";
import { IconSymbol } from "@/components/ui/icon-symbol";
import { MainHeader } from "@/components/main-header";
import { SmBottomBar } from "@/components/sm-bottom-bar";
import { AppButton } from "@/components/app-button";
import { StateCard } from "@/components/state-card";
import { RecentSyncs } from "@/components/recent-syncs";
import { StatusChip } from "@/components/status-chip";
import { useLocale } from "@/lib/i18n-context";

type FilterKey = "Today" | "Upcoming" | "Past due" | "Completed";
type CompletedView = "Recent" | "Archive";
type DueTone = "late" | "today" | "soon" | "normal";

const FILTERS: { key: FilterKey; icon: "calendar" | "clock.arrow.circlepath" | "exclamationmark.triangle.fill" | "checkmark.circle.fill"; tint: string; countBg: string }[] = [
  { key: "Today", icon: "calendar", tint: COLORS.primary, countBg: "#FFE3D1" },
  { key: "Upcoming", icon: "clock.arrow.circlepath", tint: "#475569", countBg: "#E8ECF2" },
  { key: "Past due", icon: "exclamationmark.triangle.fill", tint: "#DC2626", countBg: "#FDE2E0" },
  { key: "Completed", icon: "checkmark.circle.fill", tint: "#16A34A", countBg: "#DCFCE7" },
];

const TASKS_PREVIEW = 5;

function startOfDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function dueDay(task: AssignedTask): number | null {
  return toDay(task.duedate)?.getTime() ?? null;
}

function isDone(task: AssignedTask) {
  return task.status === "Completed";
}

// When a task was completed (completedat; older ones fall back to lastupdatedat).
function completedOn(task: AssignedTask): Date | null {
  const raw = task.completedat || task.lastupdatedat;
  if (!raw) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

// Today / Upcoming / Past due only look at tasks that are not completed yet.
function matchesFilter(task: AssignedTask, key: FilterKey, today: number) {
  if (key === "Completed") return isDone(task);
  if (isDone(task)) return false;
  const due = dueDay(task);
  if (due === null) return false;
  if (key === "Today") return due === today;
  if (key === "Upcoming") return due > today;
  return due < today;
}

function formatDay(value?: string | null) {
  const day = toDay(value);
  return day ? day.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "—";
}

// Right-hand label of a task row: when it was finished, or how close the deadline is.
function rightLabel(
  task: AssignedTask,
  t: (key: string, values?: Record<string, string | number>) => string,
  intlLocale: string
): { text: string; tone: DueTone } {
  if (isDone(task)) {
    const done = completedOn(task);
    if (done) return { text: t("mobile.done_date", { date: done.toLocaleDateString(intlLocale, { month: "short", day: "numeric" }) }), tone: "normal" };
  }
  return dueLabel(task.duedate, new Date(), t);
}

type Badge = { label: string; bg: string; fg: string; tone: "done" | "late" | "active" | "review" | "idle" };

function badgeFor(task: AssignedTask, today: number): Badge {
  if (isDone(task)) return { label: "common.completed", bg: COLORS.successBg, fg: "#166534", tone: "done" };
  // F10: an update saved on this phone and not sent yet.
  if (getPendingTaskUpdateForTask(task.taskid)) return { label: "mobile.queued_on_phone", bg: "#FFF8E6", fg: "#8A5A00", tone: "review" };
  // A submission is waiting for the PM; the task status itself does not
  // change until the PM acknowledges, so show it here.
  if (task.pendingphotoevidenceurl) return { label: "common.in_review", bg: "#EAF2FF", fg: "#2563EB", tone: "review" };
  if (task.latestreviewstatus === "Flagged") return { label: "common.flagged", bg: "#FDE2E0", fg: "#B42318", tone: "late" };
  const due = dueDay(task);
  if (due !== null && due < today) return { label: "common.overdue", bg: "#FDE2E0", fg: "#B42318", tone: "late" };
  if (task.status === "In Progress" || Number(task.completionpercentage || 0) > 0) {
    return { label: "common.in_progress", bg: "#FFF0E0", fg: "#C2410C", tone: "active" };
  }
  return { label: "common.not_started", bg: "#EDEFF3", fg: "#475569", tone: "idle" };
}

type ProjectSummary = {
  name: string;
  total: number;
  done: number;
  pending: number;
  atRisk: boolean;
  status: string | null; // the project's own status (Suspended shows "On hold" instead of "On Track")
};

export default function SiteManagerHomeScreen() {
  const { t, intlLocale } = useLocale();
  const session = getSession();
  const [tasks, setTasks] = useState<AssignedTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterKey>("Today");
  const [completedView, setCompletedView] = useState<CompletedView>("Recent");
  const [projectFilter, setProjectFilter] = useState<string | null>(null);
  const [showAllTasks, setShowAllTasks] = useState(false);
  // Set when the list on screen is the copy saved on this phone (offline).
  const [savedAt, setSavedAt] = useState<string | null>(null);

  const loadTasks = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);

    try {
      const result = await loadAssignedTasks();
      setTasks(result.data);
      setSavedAt(result.fromCache ? result.savedAt : null);
      // Save today's check-in choices on the phone too, so Check in works offline later.
      if (!result.fromCache) loadCheckinsToday().catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : t("sm.err_load_tasks"));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  // A pop-up just announced something new (e.g. the PM reviewed a task).
  useOnNewNotifications(() => { loadTasks(true); });

  useFocusEffect(
    useCallback(() => {
      if (session?.user.role === "Site Manager") loadTasks();
    }, [loadTasks, session?.user.role])
  );

  // Offline: keep the list that was loaded last and never show a server error
  // (the banner already says "offline"). Reload by itself on reconnect.
  const { isOnline } = useNetwork(); // any queue change re-renders the list, so the labels stay current
  const wasOnline = useRef(isOnline);
  useEffect(() => {
    if (isOnline && !wasOnline.current && session?.user.role === "Site Manager") loadTasks(true);
    wasOnline.current = isOnline;
  }, [isOnline, loadTasks, session?.user.role]);
  const shownError = describeLoadError(error, isOnline);

  const today = startOfDay(new Date());

  // open: not completed. recent: completed in the last 7 days. archived: older
  // (lib/sm-dashboard.js). Counts, progress and project cards use open + recent.
  // A terminated project takes no work, so its tasks leave the counts and lists;
  // it stays on the dashboard as one "Terminated" card (closedProjects below).
  const liveTasks = useMemo(() => tasks.filter((task) => task.projectstatus !== "Cancelled"), [tasks]);
  const closedProjects = useMemo(() => {
    const byId = new Map<string, { id: string; name: string }>();
    tasks.forEach((task) => {
      if (task.projectstatus !== "Cancelled") return;
      const id = task.projectid || task.projectname || "";
      if (id && !byId.has(id)) byId.set(id, { id, name: task.projectname || "Project" });
    });
    return Array.from(byId.values());
  }, [tasks]);
  const { open, recent, archived } = useMemo(() => splitTasks(liveTasks), [liveTasks]);
  const activeTasks = useMemo(() => [...open, ...recent], [open, recent]);

  const counts = useMemo(() => {
    const result = {} as Record<FilterKey, number>;
    FILTERS.forEach(({ key }) => {
      result[key] = key === "Completed" ? recent.length : open.filter((task) => matchesFilter(task, key, today)).length;
    });
    return result;
  }, [open, recent, today]);

  // Opening on an empty "Today" while tasks wait elsewhere looks like nothing is assigned,
  // so until the person picks a tab themselves the first one with tasks is shown.
  const pickedFilter = useRef(false);
  const settledFilter = useRef(false);
  useEffect(() => {
    if (loading || settledFilter.current || tasks.length === 0) return;
    settledFilter.current = true;
    if (pickedFilter.current || counts[filter] > 0) return;
    const next = (["Past due", "Today", "Upcoming"] as FilterKey[]).find((key) => counts[key] > 0);
    if (next) setFilter(next);
  }, [loading, tasks.length, counts, filter]);

  const dueToday = open.filter((task) => dueLabel(task.duedate).tone === "today").length;
  const overdue = open.filter((task) => dueLabel(task.duedate).tone === "late").length;
  const doneCount = recent.length;

  // Project dates and the nearest open deadline, shown on each project card.
  const projectInfo = useMemo(() => {
    const byName = new Map<string, ReturnType<typeof projectSummaries>[number]>();
    projectSummaries(activeTasks).forEach((p) => byName.set(p.name, p));
    return byName;
  }, [activeTasks]);

  const projects = useMemo(() => {
    const byName = new Map<string, ProjectSummary>();
    activeTasks.forEach((task) => {
      const name = task.projectname || "Other tasks";
      if (!byName.has(name)) byName.set(name, { name, total: 0, done: 0, pending: 0, atRisk: false, status: task.projectstatus ?? null });
      const project = byName.get(name)!;
      project.total += 1;
      if (isDone(task)) project.done += 1;
      else {
        project.pending += 1;
        const due = dueDay(task);
        if (due !== null && due < today) project.atRisk = true;
      }
    });
    return Array.from(byName.values());
  }, [activeTasks, today]);

  const inProject = useCallback(
    (task: AssignedTask) => projectFilter === null || (task.projectname || "Other tasks") === projectFilter,
    [projectFilter]
  );

  const showingArchive = filter === "Completed" && completedView === "Archive";

  const visibleTasks = useMemo(() => {
    const base =
      filter === "Completed"
        ? (completedView === "Archive" ? archived : recent)
        : open.filter((task) => matchesFilter(task, filter, today));
    return base.filter(inProject);
  }, [filter, completedView, archived, recent, open, today, inProject]);

  // Archive grouped by the month the task was completed, newest first.
  const archiveGroups = useMemo(() => {
    const groups: { label: string; tasks: AssignedTask[] }[] = [];
    visibleTasks.forEach((task) => {
      const done = completedOn(task);
      const label = done ? done.toLocaleDateString(undefined, { month: "long", year: "numeric" }) : "Earlier";
      const last = groups[groups.length - 1];
      if (last && last.label === label) last.tasks.push(task);
      else groups.push({ label, tasks: [task] });
    });
    return groups;
  }, [visibleTasks]);

  if (!session || session.user.role !== "Site Manager") return <Redirect href="/login" />;

  const shownTasks = showAllTasks ? visibleTasks : visibleTasks.slice(0, TASKS_PREVIEW);
  const percent = activeTasks.length === 0 ? 0 : Math.round((doneCount / activeTasks.length) * 100);

  const now = new Date();
  const dateWeekday = now.toLocaleDateString(undefined, { weekday: "short" }).toUpperCase();
  const dateMonth = now.toLocaleDateString(undefined, { month: "short" }).toUpperCase();

  return (
    <SafeAreaView edges={["top"]} style={styles.safeArea}>
      <MainHeader tagline={t("mobile.tagline")} />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => loadTasks(true)} />}
      >
        {(!isOnline || savedAt) && (
          <Text style={styles.offlineNote}>
            {savedAt
              ? t("sm.offline_saved_tasks", { reason: isOnline ? t("sm.cant_reach") : t("mx.offline_title"), when: savedAtLabel(savedAt, new Date(), t, intlLocale) })
              : tasks.length > 0
                ? t("sm.offline_last_loaded")
                : t("sm.offline_never")}
          </Text>
        )}

        {/* Today summary */}
        <View style={styles.heroCard}>
          <View style={styles.dateTile} accessibilityLabel={now.toDateString()}>
            <Text style={styles.dateWeekday}>{dateWeekday}</Text>
            <Text style={styles.dateDay}>{now.getDate()}</Text>
            <Text style={styles.dateMonth}>{dateMonth}</Text>
          </View>
          <View style={styles.progressBody}>
            <Text style={styles.heroLabel}>{t("mobile.task_progress")}</Text>
            <Text style={styles.heroValue}>
              {loading ? "…" : t("mobile.tasks_count", { done: doneCount, total: activeTasks.length })}
            </Text>
            <View style={styles.progressTrack}>
              <View style={[styles.progressFill, { width: `${percent}%` }]} />
            </View>
            {!loading && (dueToday > 0 || overdue > 0) && (
              <Text style={styles.heroAlert}>
                {[overdue > 0 && t("mobile.overdue_count", { count: overdue }), dueToday > 0 && t("mobile.due_today_count", { count: dueToday })].filter(Boolean).join(" · ")}
              </Text>
            )}
          </View>
        </View>

        <View style={styles.actionRow}>
          <AppButton
            label={t("mobile.request_ticket")}
            variant="primary"
            onPress={() => router.push("/ticket-request")}
            accessibilityLabel={t("mobile.request_ticket_accessibility")}
            style={styles.actionPrimary}
          />
          <AppButton
            label={t("sv.record_visit")}
            variant="secondary"
            onPress={() => router.push("/site-manager/visits" as Href)}
            accessibilityLabel={t("sv.record_visit")}
            style={styles.actionSecondary}
          />
        </View>

        {/* Your projects: a swipeable strip. Tapping one narrows the task list right below it. */}
        {!loading && !shownError && (projects.length > 0 || closedProjects.length > 0) && (
          <>
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>{t("mobile.your_projects")}</Text>
              {projectFilter && (
                <Pressable onPress={() => { setProjectFilter(null); setShowAllTasks(false); }} hitSlop={8}>
                  <Text style={styles.viewAll}>{t("sm.proj_filter_clear")}</Text>
                </Pressable>
              )}
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.stripContent} style={styles.strip}>
              {projects.map((project) => {
                const selected = projectFilter === project.name;
                const finished = project.pending === 0;
                const pct = project.total === 0 ? 0 : Math.round((project.done / project.total) * 100);
                const info = projectInfo.get(project.name);
                const next = info?.next ? dueLabel(info.next.date, new Date(), t) : null;
                const onHold = project.status === "Suspended";
                const tone = onHold
                  ? { label: "status.suspended", bar: "#F59E0B", chip: "amber" as const }
                  : finished
                  ? { label: "common.done_status", bar: COLORS.success, chip: "success" as const }
                  : project.atRisk
                  ? { label: "common.at_risk", bar: "#F59E0B", chip: "amber" as const }
                  : { label: "common.on_track", bar: COLORS.success, chip: "success" as const };
                const detailId = info?.projectId && info.projectId !== project.name ? info.projectId : null;
                return (
                  <View key={project.name} style={[styles.stripCard, selected && styles.projectCardSelected]}>
                    <Pressable
                      onPress={() => { setProjectFilter(selected ? null : project.name); setShowAllTasks(false); }}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      accessibilityLabel={`${project.name}, ${project.pending} pending`}
                      style={({ pressed }) => [pressed && styles.projectCardPressed]}
                    >
                      <Text style={styles.stripName} numberOfLines={1}>{project.name}</Text>
                      <View style={styles.projectPill}>
                        <StatusChip label={t(tone.label)} tone={tone.chip} />
                      </View>
                      <View style={styles.projectProgressRow}>
                        <View style={styles.projectTrack}>
                          <View style={[styles.projectFill, { width: `${pct}%`, backgroundColor: tone.bar }]} />
                        </View>
                        <Text style={styles.projectCount}>{project.done}/{project.total}</Text>
                      </View>
                      <Text style={[styles.projectMeta, next ? DUE_TONE[next.tone] : null]} numberOfLines={1}>
                        {info?.next && next ? `${info.next.label} · ${next.text}` : project.pending === 0 ? t("mobile.no_pending_tasks") : t("mobile.pending_count", { count: project.pending })}
                      </Text>
                    </Pressable>
                    {detailId && (
                      <Pressable onPress={() => router.push(`/site-manager/project/${detailId}` as Href)} hitSlop={6} style={styles.filterLink} accessibilityRole="button" accessibilityHint={t("sm.proj_open_hint")}>
                        <Text style={styles.filterLinkText}>{t("sm.proj_details")} ›</Text>
                      </Pressable>
                    )}
                  </View>
                );
              })}
              {closedProjects.map((project) => (
                <Pressable
                  key={project.id}
                  onPress={() => router.push(`/site-manager/project/${project.id}` as Href)}
                  style={({ pressed }) => [styles.stripCard, pressed && styles.projectCardPressed]}
                  accessibilityRole="button"
                  accessibilityHint={t("sm.proj_open_hint")}
                  accessibilityLabel={`${project.name}, ${t("status.terminated")}`}
                >
                  <Text style={styles.stripName} numberOfLines={1}>{project.name}</Text>
                  <View style={styles.projectPill}>
                    <StatusChip label={t("status.terminated")} tone="error" />
                  </View>
                </Pressable>
              ))}
            </ScrollView>
          </>
        )}

        {/* Filter tabs */}
        <View style={styles.filterBar}>
          {FILTERS.map(({ key, icon, tint, countBg }, index) => {
            const active = filter === key;
            return (
              <Pressable
                key={key}
                onPress={() => { pickedFilter.current = true; setFilter(key); setShowAllTasks(false); }}
                style={[styles.filterItem, index > 0 && !active && styles.filterItemDivider, active && styles.filterItemActive]}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
              >
                <View style={styles.filterTop}>
                  <IconSymbol name={icon} size={22} color={active ? "#FFFFFF" : tint} />
                  <View style={[styles.filterCount, { backgroundColor: active ? "rgba(255,255,255,0.28)" : countBg }]}>
                    <Text style={[styles.filterCountText, { color: active ? "#FFFFFF" : tint }]}>{counts[key]}</Text>
                  </View>
                </View>
                <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85} style={[styles.filterLabel, active && styles.filterLabelActive]}>{t(({ Today: "mobile.filter_today", Upcoming: "mobile.filter_upcoming", "Past due": "mobile.filter_past_due", Completed: "mobile.filter_completed" } as const)[key])}</Text>
              </Pressable>
            );
          })}
        </View>

        {/* F10: what this phone sent on the last syncs (task updates, check-ins, receipt photos). */}
        <RecentSyncs />

        {shownError ? (
          <View style={styles.stateWrap}>
          <StateCard kind="error" title={t("mobile.tasks_load_error")} body={shownError} onRetry={() => loadTasks()} />
          </View>
        ) : loading ? (
          <View style={styles.stateWrap}>
          <StateCard kind="loading" body={t("mobile.tasks_loading")} />
          </View>
        ) : tasks.length === 0 ? (
          <View style={styles.stateWrap}>
          <StateCard kind="empty" title={t("mobile.no_tasks")} body={t("mobile.no_tasks_help")} />
          </View>
        ) : (
          <>
            {/* Tasks for the active filter */}
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>{t(showingArchive ? "mobile.task_archive" : ({ Today: "mobile.tasks_today", Upcoming: "mobile.tasks_upcoming", "Past due": "mobile.tasks_past_due", Completed: "mobile.tasks_completed" } as const)[filter])}</Text>
              {!showingArchive && visibleTasks.length > TASKS_PREVIEW && (
                <Pressable onPress={() => setShowAllTasks((v) => !v)} hitSlop={8}>
                  <Text style={styles.viewAll}>{t(showAllTasks ? "common.show_less" : "common.view_all")} ›</Text>
                </Pressable>
              )}
            </View>

            {filter === "Completed" && (
              <View style={styles.segment}>
                {(["Recent", "Archive"] as CompletedView[]).map((view) => {
                  const active = completedView === view;
                  const count = view === "Recent" ? recent.length : archived.length;
                  return (
                    <Pressable
                      key={view}
                      onPress={() => { setCompletedView(view); setShowAllTasks(false); }}
                      style={[styles.segmentItem, active && styles.segmentItemActive]}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                    >
                      <Text style={[styles.segmentText, active && styles.segmentTextActive]}>
                        {view === "Recent" ? t("mobile.days_recent", { days: ARCHIVE_AFTER_DAYS }) : t("mobile.task_archive")} ({count})
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            )}

            {projectFilter && (
              <Pressable onPress={() => setProjectFilter(null)} style={styles.projectChip} accessibilityRole="button">
                <Text style={styles.projectChipText} numberOfLines={1}>{projectFilter}  ✕</Text>
              </Pressable>
            )}

            {visibleTasks.length === 0 ? (
              <StateCard
                kind="empty"
                title={t(showingArchive ? "mobile.nothing_archived" : "mobile.no_tasks_in_filter", { filter: t(({ Today: "mobile.filter_today", Upcoming: "mobile.filter_upcoming", "Past due": "mobile.filter_past_due", Completed: "mobile.filter_completed" } as const)[filter]) })}
                body={
                  showingArchive
                    ? t("mobile.completed_archive_help", { days: ARCHIVE_AFTER_DAYS })
                    : projectFilter
                    ? t("mobile.no_tasks_project_filter")
                    : t("mobile.no_tasks_filter")
                }
              />
            ) : showingArchive ? (
              archiveGroups.map((group) => (
                <View key={group.label} style={styles.archiveGroup}>
                  <Text style={styles.archiveMonth}>{group.label}</Text>
                  <View style={styles.cardList}>
                    {group.tasks.map((task) => <TaskRow key={task.taskid} task={task} today={today} />)}
                  </View>
                </View>
              ))
            ) : (
              <View style={styles.cardList}>
                {shownTasks.map((task) => <TaskRow key={task.taskid} task={task} today={today} />)}
              </View>
            )}
          </>
        )}
      </ScrollView>
      <SmBottomBar />
    </SafeAreaView>
  );
}

function TaskRow({ task, today }: { task: AssignedTask; today: number }) {
  const { t, intlLocale } = useLocale();
  const badge = badgeFor(task, today);
  const right = rightLabel(task, t, intlLocale);
  const lead =
    badge.tone === "done"
      ? { bg: COLORS.success, border: COLORS.success, glyph: "✓", color: "#FFFFFF" }
      : badge.tone === "late"
      ? { bg: "#DC2626", border: "#DC2626", glyph: "!", color: "#FFFFFF" }
      : badge.tone === "idle"
      ? { bg: "transparent", border: "#334155", glyph: "", color: "#334155" }
      : { bg: "transparent", border: badge.tone === "review" ? "#2563EB" : COLORS.primary, glyph: "", color: COLORS.primary };

  return (
    <Pressable
      onPress={() => router.push(`/site-manager/task/${task.taskid}`)}
      style={({ pressed }) => [styles.taskRow, pressed && styles.pressed]}
    >
      <View style={[styles.taskLead, { backgroundColor: lead.bg, borderColor: lead.border }]}>
        {lead.glyph ? <Text style={[styles.taskLeadGlyph, { color: lead.color }]}>{lead.glyph}</Text> : null}
      </View>
      <View style={styles.taskBody}>
        <Text style={styles.taskName} numberOfLines={2}>{task.taskname}</Text>
        {task.projectname ? (
          <Text style={styles.taskProject} numberOfLines={1}>
            {task.projectname}{task.milestonename ? ` · ${task.milestonename}` : ""}
          </Text>
        ) : null}
      </View>
      <View style={styles.taskRight}>
        <Text style={[styles.taskDue, DUE_TONE[right.tone]]}>{right.text}</Text>
        <View style={[styles.pill, { backgroundColor: badge.bg }]}>
          <Text style={[styles.pillText, { color: badge.fg }]}>{t(badge.label)}</Text>
        </View>
      </View>
    </Pressable>
  );
}

const DUE_TONE = StyleSheet.create({
  late: { color: "#D92D20", fontFamily: FONT.extrabold },
  today: { color: "#E85D0C", fontFamily: FONT.extrabold },
  soon: { color: "#B45309", fontFamily: FONT.bold },
  normal: {},
});

const CARD = { backgroundColor: "#FFFFFF", borderColor: COLORS.border, borderRadius: 16, borderWidth: 1 } as const;

const styles = StyleSheet.create({
  safeArea: { backgroundColor: COLORS.bgWarm, flex: 1 },
  scroll: { flex: 1 },
  content: { paddingHorizontal: 20, paddingBottom: 28 },
  pressed: { opacity: 0.78 },


  title: { color: COLORS.heading, fontSize: 28, fontFamily: FONT.extrabold, letterSpacing: -0.5, marginTop: 14 },
  subtitle: { fontFamily: FONT.regular, color: COLORS.muted, fontSize: 15, marginTop: 6 },
  offlineNote: { fontFamily: FONT.regular, backgroundColor: "#FFF4E5", borderColor: "#F5D6A8", borderRadius: 12, borderWidth: 1, color: "#7A4B00", fontSize: 13, lineHeight: 18, marginTop: 14, padding: 12 },

  heroCard: { alignItems: "center", backgroundColor: COLORS.primary, borderRadius: 24, flexDirection: "row", gap: 16, marginTop: 18, padding: 16 },
  dateTile: { alignItems: "center", backgroundColor: "#FFFFFF", borderRadius: 18, justifyContent: "center", paddingVertical: 10, width: 84 },
  dateWeekday: { color: COLORS.primary, fontSize: 12, fontFamily: FONT.extrabold, letterSpacing: 1.2 },
  dateDay: { color: COLORS.heading, fontSize: 36, fontFamily: FONT.extrabold, lineHeight: 44, includeFontPadding: false },
  dateMonth: { color: COLORS.muted, fontSize: 12, fontFamily: FONT.extrabold, letterSpacing: 1.2 },
  heroLabel: { color: "rgba(255,255,255,0.85)", fontSize: 13, fontFamily: FONT.medium },
  heroValue: { color: "#FFFFFF", fontSize: 21, fontFamily: FONT.extrabold, marginTop: 3 },
  heroAlert: { color: "#FFFFFF", fontSize: 12, fontFamily: FONT.bold, marginTop: 8 },

  weekRow: { flexDirection: "row", gap: 6, marginTop: 14 },
  weekDay: { alignItems: "center", backgroundColor: "#FFFFFF", borderColor: COLORS.border, borderRadius: 16, borderWidth: 1, flex: 1, gap: 2, paddingVertical: 8 },
  weekDayToday: { backgroundColor: COLORS.heading, borderColor: COLORS.heading },
  weekName: { color: COLORS.muted, fontSize: 11, fontFamily: FONT.semibold },
  weekNum: { color: COLORS.heading, fontSize: 15, fontFamily: FONT.extrabold },
  weekTextToday: { color: "#FFFFFF" },
  weekDot: { backgroundColor: "transparent", borderRadius: 3, height: 6, marginTop: 2, width: 6 },
  progressBody: { flex: 1 },
  
  
  progressTrack: { backgroundColor: "rgba(255,255,255,0.3)", borderRadius: 4, height: 8, marginTop: 12, overflow: "hidden" },
  progressFill: { backgroundColor: "#FFFFFF", borderRadius: 4, height: 8 },
  

  actionRow: { flexDirection: "row", gap: 10, marginTop: 14 },
  actionPrimary: { flex: 1.25 },
  actionSecondary: { flex: 1 },
  stateWrap: { marginTop: 20 },

  filterBar: { ...CARD, flexDirection: "row", marginTop: 14, overflow: "hidden" },
  filterItem: { alignItems: "center", flex: 1, gap: 6, justifyContent: "center", paddingHorizontal: 2, paddingVertical: 12 },
  filterTop: { alignItems: "center", flexDirection: "row", gap: 5 },
  filterItemDivider: { borderLeftColor: COLORS.border, borderLeftWidth: 1 },
  filterItemActive: { backgroundColor: COLORS.primary, borderRadius: 14, margin: 3 },
  filterLabelRow: { alignItems: "center", flexDirection: "row", gap: 4, maxWidth: "100%", paddingHorizontal: 2 },
  filterLabel: { color: COLORS.heading, fontSize: 12, fontFamily: FONT.bold, maxWidth: "100%" },
  filterLabelActive: { color: "#FFFFFF" },
  filterCount: { borderRadius: 10, minWidth: 18, paddingHorizontal: 5, paddingVertical: 1 },
  filterCountText: { fontSize: 12, fontFamily: FONT.extrabold, textAlign: "center" },

  sectionHeader: { alignItems: "center", flexDirection: "row", justifyContent: "space-between", marginBottom: 10, marginTop: 24 },
  sectionTitle: { color: COLORS.heading, fontSize: 19, fontFamily: FONT.extrabold },
  viewAll: { color: COLORS.primary, fontSize: 13, fontFamily: FONT.bold },
  cardList: { gap: 10 },

  segment: { backgroundColor: "#EFE7DA", borderRadius: 12, flexDirection: "row", marginBottom: 12, padding: 3 },
  segmentItem: { alignItems: "center", borderRadius: 10, flex: 1, paddingVertical: 8 },
  segmentItemActive: { backgroundColor: "#FFFFFF" },
  segmentText: { color: COLORS.muted, fontSize: 12, fontFamily: FONT.bold },
  segmentTextActive: { color: COLORS.heading },
  archiveGroup: { marginBottom: 12 },
  archiveMonth: { color: COLORS.muted, fontSize: 12, fontFamily: FONT.extrabold, letterSpacing: 0.8, marginBottom: 8, textTransform: "uppercase" },

  projectCard: { ...CARD, alignItems: "flex-start", flexDirection: "row", gap: 12, padding: 14 },
  projectCardPressed: { backgroundColor: COLORS.bg },
  projectTitleRow: { alignItems: "flex-start", flexDirection: "row", gap: 8, justifyContent: "space-between" },
  filterLink: { alignSelf: "flex-start", justifyContent: "center", marginTop: 6, minHeight: 32 },
  filterLinkText: { color: COLORS.primary, fontFamily: FONT.bold, fontSize: 13 },
  projectCardSelected: { backgroundColor: "#FFF6EE", borderColor: COLORS.primary },
  projectIcon: { alignItems: "center", backgroundColor: COLORS.card, borderRadius: 14, height: 44, justifyContent: "center", width: 44 },
  projectIconText: { color: COLORS.primary, fontSize: 22 },
  projectBody: { flex: 1 },
  projectName: { color: COLORS.heading, flex: 1, fontSize: 16, lineHeight: 21, fontFamily: FONT.extrabold },
  projectProgressRow: { alignItems: "center", flexDirection: "row", gap: 10, marginTop: 10 },
  projectTrack: { backgroundColor: "#E6E9EE", borderRadius: 4, flex: 1, height: 7, overflow: "hidden" },
  projectFill: { borderRadius: 4, height: 7 },
  projectCount: { color: COLORS.muted, fontSize: 12, fontFamily: FONT.semibold },
  projectPending: { fontFamily: FONT.regular, color: COLORS.muted, fontSize: 12, marginTop: 6 },
  projectMeta: { fontFamily: FONT.regular, color: COLORS.muted, fontSize: 12, lineHeight: 16, marginTop: 3 },
  strip: { marginHorizontal: -20 },
  stripContent: { gap: 10, paddingHorizontal: 20, paddingVertical: 2 },
  stripCard: { ...CARD, width: 224, padding: 12 },
  stripName: { color: COLORS.heading, fontFamily: FONT.extrabold, fontSize: 15 },
  projectChip: { alignSelf: "flex-start", backgroundColor: "#FFF0E6", borderRadius: 16, marginBottom: 10, maxWidth: "100%", paddingHorizontal: 12, paddingVertical: 6 },
  projectChipText: { color: COLORS.primary, fontSize: 12, fontFamily: FONT.extrabold },

  projectPill: { alignSelf: "flex-start", marginTop: 6 },
  pill: { borderRadius: 14, paddingHorizontal: 10, paddingVertical: 4 },
  pillText: { fontSize: 12, fontFamily: FONT.extrabold },

  taskRow: { ...CARD, alignItems: "center", flexDirection: "row", gap: 12, padding: 14 },
  taskLead: { alignItems: "center", borderRadius: 16, borderWidth: 2.5, height: 32, justifyContent: "center", width: 32 },
  taskLeadGlyph: { fontSize: 16, fontFamily: FONT.extrabold },
  taskBody: { flex: 1 },
  taskName: { color: COLORS.heading, fontSize: 15, fontFamily: FONT.extrabold, lineHeight: 20 },
  taskProject: { fontFamily: FONT.regular, color: COLORS.muted, fontSize: 12, marginTop: 4 },
  taskRight: { alignItems: "flex-end", gap: 6 },
  taskDue: { color: COLORS.muted, fontSize: 12, fontFamily: FONT.semibold },

});