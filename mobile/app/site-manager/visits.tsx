import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { Redirect, router, useFocusEffect, useLocalSearchParams, type Href } from "expo-router";

import { AdvanceRequests } from "@/components/advance-requests";
import { CrewList } from "@/components/crew-list";
import { DisputeRequests } from "@/components/dispute-requests";
import { MainHeader } from "@/components/main-header";
import { Screen } from "@/components/screen";
import { SmBottomBar } from "@/components/sm-bottom-bar";
import { StateCard } from "@/components/state-card";
import { StatusChip, type ChipTone } from "@/components/status-chip";
import { COLORS, FONT, MIN_TAP } from "@/constants/expense-flow-colors";
import { type CheckinsToday, type VisitSheet } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { loadCheckinsToday, loadVisitsMine } from "@/lib/cached-api";
import { useLocale } from "@/lib/i18n-context";
import { getPendingVisits } from "@/lib/sync/db";
import { describeLoadError } from "@/lib/sync/messages";
import { useNetwork } from "@/lib/sync/network-context";
import { savedAtLabel } from "@/lib/sync/offline-cache";
import { manilaDay } from "@/lib/sync/site-visit";

// Visits tab (A4): Today = one card per assigned project and visit, with done / due / late against the check-in
// windows; History = what this Site Manager already sent, read-only, hours only (never a peso amount).
type Pending = { client_id: string; project_id: string; visit: string; work_date: string };

const VISIT_KEY: Record<string, string> = {
  Morning: "sv.visit_morning", Midday: "sv.visit_midday", EndOfDay: "sv.visit_end_of_day", OT: "sv.visit_ot",
};
// What the check-in windows say, in words a foreman uses.
const STATE: Record<string, { key: string; tone: ChipTone }> = {
  Submitted: { key: "sv.state_done", tone: "success" },
  Queued: { key: "sv.state_queued", tone: "info" },
  Open: { key: "sv.state_due", tone: "amber" },
  Upcoming: { key: "sv.state_upcoming", tone: "neutral" },
  Missed: { key: "sv.state_late", tone: "error" },
};

export default function VisitsScreen() {
  const { t, intlLocale } = useLocale();
  const session = getSession();
  const { isOnline, pendingCount, lastSync } = useNetwork();
  const params = useLocalSearchParams<{ tab?: string }>();
  const [tab, setTab] = useState<"today" | "history" | "crew" | "advances" | "disputes">(params.tab === "advances" ? "advances" : params.tab === "disputes" ? "disputes" : "today");
  useEffect(() => { if (params.tab === "advances" || params.tab === "disputes") setTab(params.tab); }, [params.tab]);
  const [openSheet, setOpenSheet] = useState<string | null>(null);
  const [today, setToday] = useState<CheckinsToday | null>(null);
  const [sheets, setSheets] = useState<VisitSheet[] | null>(null);
  const [pending, setPending] = useState<Pending[]>([]);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (isRefresh = false) => {
    if (!getSession()) return;
    if (isRefresh) setRefreshing(true); else setLoading(true);
    setError(null);
    setPending(getPendingVisits(getSession()!.user.id) as Pending[]);
    try {
      const [a, b] = await Promise.allSettled([loadCheckinsToday(), loadVisitsMine()]);
      if (a.status === "fulfilled") { setToday(a.value.data); setSavedAt(a.value.fromCache ? a.value.savedAt : null); }
      if (b.status === "fulfilled") setSheets(b.value.data.sheets);
      const failed = a.status === "rejected" ? a : b.status === "rejected" ? b : null;
      if (failed && !(a.status === "fulfilled" || b.status === "fulfilled")) throw (failed as PromiseRejectedResult).reason;
    } catch (err) {
      setError(describeLoadError(err, isOnline) ?? t("sv.err_load"));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [isOnline, t]);

  useFocusEffect(useCallback(() => { load(); }, [load]));
  // A sync just finished: "Saved on this phone" turns into "Done".
  useEffect(() => { if (getSession()) load(true); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [pendingCount, lastSync]);

  const todayDate = manilaDay();
  const queued = useMemo(() => new Set(pending.filter((p) => p.work_date === todayDate).map((p) => `${p.project_id}:${p.visit}`)), [pending, todayDate]);

  if (!session || session.user.role !== "Site Manager") return <Redirect href="/login" />;

  const open = (projectId: string, visit: string) =>
    router.push({ pathname: "/site-manager/visit/[projectId]/[visit]", params: { projectId, visit } } as Href);

  const byDay = new Map<string, VisitSheet[]>();
  for (const s of sheets ?? []) byDay.set(s.workDate, [...(byDay.get(s.workDate) ?? []), s]);

  return (
    <Screen background={COLORS.bgWarm} header={<MainHeader title={t("sv.title")} />} footer={<SmBottomBar />}>
      <View style={styles.tabs} accessibilityRole="tablist">
        {(["today", "history", "crew", "advances", "disputes"] as const).map((k) => (
          <Pressable key={k} onPress={() => setTab(k)} style={[styles.tab, tab === k && styles.tabOn]} accessibilityRole="tab" accessibilityState={{ selected: tab === k }}>
            <Text style={[styles.tabText, tab === k && styles.tabTextOn]}>{t(`sv.tab_${k}`)}</Text>
          </Pressable>
        ))}
      </View>
      {tab === "crew" ? <CrewList /> : tab === "advances" ? <AdvanceRequests /> : tab === "disputes" ? <DisputeRequests /> : <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} />}>
        {savedAt ? <Text style={styles.note}>{t("sv.saved_copy", { when: savedAtLabel(savedAt, new Date(), t, intlLocale) })}</Text> : null}
        {loading && !today && !sheets ? <StateCard kind="loading" /> : null}
        {error ? <StateCard kind={isOnline ? "error" : "offline"} title={t("sv.err_title")} body={error} onRetry={() => load()} /> : null}

        {tab === "today" && today ? (
          today.projects.length === 0 ? (
            <StateCard kind="empty" title={t("sv.no_projects")} body={t("sv.no_projects_body")} />
          ) : (
            today.projects.map((p) => (
              <View key={p.projectId} style={styles.project}>
                <Text style={styles.projectName}>{p.name}</Text>
                {[...p.slots.map((s) => ({ visit: s.slot as string, state: s.state as string, window: s.window })), { visit: "OT", state: "Optional", window: "" }].map((v) => {
                  const state = v.state !== "Submitted" && queued.has(`${p.projectId}:${v.visit}`) ? "Queued" : v.state;
                  const done = state === "Submitted" || (state === "Queued" && v.visit !== "OT");
                  const chip = STATE[state];
                  return (
                    <Pressable
                      key={v.visit}
                      onPress={() => open(p.projectId, v.visit)}
                      disabled={state === "Submitted"}
                      style={({ pressed }) => [styles.card, pressed && styles.pressed, state === "Submitted" && styles.cardDone]}
                      accessibilityRole="button"
                      accessibilityLabel={`${p.name}, ${t(VISIT_KEY[v.visit])}`}
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={styles.cardTitle}>{t(VISIT_KEY[v.visit])}</Text>
                        <Text style={styles.cardSub}>{v.visit === "OT" ? t("sv.ot_hint") : v.window.replace("-", " – ")}</Text>
                      </View>
                      {chip ? <StatusChip label={t(chip.key)} tone={chip.tone} /> : null}
                      {!done ? <Text style={styles.chev}>›</Text> : null}
                    </Pressable>
                  );
                })}
              </View>
            ))
          )
        ) : null}

        {tab === "history" && sheets ? (
          sheets.length === 0 ? (
            <StateCard kind="empty" title={t("sv.no_history")} body={t("sv.no_history_body")} />
          ) : (
            [...byDay].map(([day, list]) => (
              <View key={day} style={styles.project}>
                <Text style={styles.projectName}>{day}</Text>
                {list.map((s) => {
                  const present = s.lines.filter((l) => l.present).length;
                  const hours = s.lines.reduce((n, l) => n + (l.regularHours ?? 0) + (l.otHours ?? 0), 0);
                  const review = s.lines.filter((l) => l.status === "needs_review").length;
                  return (
                    <View key={s.sheetId} style={styles.card}>
                      <View style={{ flex: 1, gap: 4 }}>
                        <Text style={styles.cardTitle}>{`${t(VISIT_KEY[s.visit])} · ${s.projectName}`}</Text>
                        <Text style={styles.cardSub}>{t("sv.hist_summary", { present: String(present), hours: String(Math.round(hours * 100) / 100) })}</Text>
                        <View style={styles.chips}>
                          {review > 0 ? <StatusChip label={t("sv.line_review", { count: String(review) })} tone="amber" /> : <StatusChip label={t("sv.line_counted")} tone="success" />}
                          {s.review ? <StatusChip label={t(s.review.decision === "Flagged" ? "sv.review_flagged" : "sv.review_ack")} tone={s.review.decision === "Flagged" ? "error" : "success"} /> : null}
                        </View>
                        {s.review?.comment ? <Text style={styles.cardSub}>{s.review.comment}</Text> : null}
                        <Pressable onPress={() => setOpenSheet(openSheet === s.sheetId ? null : s.sheetId)} accessibilityRole="button" style={styles.linkBtn}>
                          <Text style={styles.linkText}>{t("dsp.file_title")}</Text>
                        </Pressable>
                        {openSheet === s.sheetId ? s.lines.filter((l) => l.present).map((l) => (
                          <View key={l.workerId} style={styles.lineRow}>
                            <View style={{ flex: 1 }}>
                              <Text style={styles.cardTitle}>{l.fullName}</Text>
                              <Text style={styles.cardSub}>{[l.regularHours !== null ? `${l.regularHours} h` : null, l.otHours ? `${l.otHours} OT` : null, l.status === "corrected" ? l.reviewReason : null].filter(Boolean).join(" · ")}</Text>
                            </View>
                            <Pressable
                              onPress={() => router.push({
                                pathname: "/site-manager/dispute",
                                params: { workerId: l.workerId, projectId: s.projectId, name: l.fullName, workDate: s.workDate, type: s.visit === "OT" ? "Overtime" : "Attendance", value: String(s.visit === "OT" ? (l.otHours ?? "") : (l.regularHours ?? "")) },
                              } as Href)}
                              style={styles.linkBtn} accessibilityRole="button" accessibilityLabel={t("dsp.file_for", { name: l.fullName })}
                            >
                              <Text style={styles.linkText}>{t("dsp.disputes_tab")}</Text>
                            </Pressable>
                          </View>
                        )) : null}
                      </View>
                    </View>
                  );
                })}
              </View>
            ))
          )
        ) : null}
      </ScrollView>}
    </Screen>
  );
}

const styles = StyleSheet.create({
  tabs: { flexDirection: "row", gap: 8, paddingHorizontal: 16, paddingTop: 4, paddingBottom: 8 },
  tab: { flex: 1, minHeight: MIN_TAP, alignItems: "center", justifyContent: "center", borderRadius: 12, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.border },
  tabOn: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  tabText: { fontFamily: FONT.bold, fontSize: 15, color: COLORS.heading },
  tabTextOn: { color: "#FFFFFF" },
  content: { padding: 16, gap: 16, paddingBottom: 24 },
  note: { fontFamily: FONT.medium, fontSize: 13, color: COLORS.amberText },
  project: { gap: 8 },
  projectName: { fontFamily: FONT.bold, fontSize: 17, color: COLORS.heading },
  card: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 64, padding: 14, borderRadius: 14, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.border },
  cardDone: { opacity: 0.75 },
  pressed: { opacity: 0.85 },
  cardTitle: { fontFamily: FONT.bold, fontSize: 16, color: COLORS.heading },
  cardSub: { fontFamily: FONT.regular, fontSize: 13, color: COLORS.muted },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chev: { fontFamily: FONT.bold, fontSize: 24, color: COLORS.muted },
  linkBtn: { minHeight: MIN_TAP, justifyContent: "center", paddingHorizontal: 8 },
  linkText: { fontFamily: FONT.semibold, fontSize: 14, color: COLORS.primary },
  lineRow: { flexDirection: "row", alignItems: "center", gap: 8, borderTopWidth: 1, borderTopColor: COLORS.border, paddingTop: 6 },
});
