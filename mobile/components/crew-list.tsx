import { useCallback, useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { router, useFocusEffect, type Href } from "expo-router";

import { StateCard } from "@/components/state-card";
import { StatusChip } from "@/components/status-chip";
import { COLORS, FONT, MIN_TAP } from "@/constants/expense-flow-colors";
import { type CrewMember } from "@/lib/api";
import { loadCheckinsToday, loadCrewFor } from "@/lib/cached-api";
import { useLocale } from "@/lib/i18n-context";
import { describeLoadError } from "@/lib/sync/messages";
import { useNetwork } from "@/lib/sync/network-context";
import { savedAtLabel } from "@/lib/sync/offline-cache";

// Crew segment of the Visits tab (A4): the Site Manager's projects, each with the people they can record. Names, nicknames and codes only:
// no rate, no pay, no money anywhere. A person who is not assigned to this project shows "Not assigned here".
type ProjectCrew = { projectId: string; name: string; crew: CrewMember[]; savedAt: string | null };

export function CrewList() {
  const { t, intlLocale } = useLocale();
  const { isOnline } = useNetwork();
  const [projects, setProjects] = useState<ProjectCrew[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    setError(null);
    try {
      const today = await loadCheckinsToday();
      const rows = await Promise.all(today.data.projects.map(async (p) => {
        const r = await loadCrewFor(p.projectId).catch(() => null);
        return { projectId: p.projectId, name: p.name, crew: r?.data.crew ?? [], savedAt: r?.fromCache ? r.savedAt : null };
      }));
      setProjects(rows);
      setOpen((current) => current ?? (rows.length === 1 ? rows[0].projectId : null));
    } catch (err) {
      setError(describeLoadError(err, isOnline) ?? t("sv.err_load"));
    } finally {
      setRefreshing(false);
    }
  }, [isOnline, t]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  return (
    <>
      <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} />}>
        {!projects && !error ? <StateCard kind="loading" /> : null}
        {error ? <StateCard kind={isOnline ? "error" : "offline"} title={t("sv.err_title")} body={error} onRetry={() => load()} /> : null}
        {projects && projects.length === 0 ? <StateCard kind="empty" title={t("sv.no_projects")} body={t("sv.no_projects_body")} /> : null}
        {projects?.map((p) => (
          <View key={p.projectId} style={styles.group}>
            <Pressable onPress={() => setOpen(open === p.projectId ? null : p.projectId)} style={styles.groupHead} accessibilityRole="button" accessibilityState={{ expanded: open === p.projectId }}>
              <Text style={styles.groupName}>{p.name}</Text>
              <Text style={styles.count}>{t("sv.crew_count", { count: String(p.crew.length) })}</Text>
            </Pressable>
            {open === p.projectId ? (
              p.crew.length === 0 ? (
                <Text style={styles.empty}>{t("sv.crew_empty")}</Text>
              ) : (
                <>
                  {p.savedAt ? <Text style={styles.note}>{t("sv.saved_copy", { when: savedAtLabel(p.savedAt, new Date(), t, intlLocale) })}</Text> : null}
                  {p.crew.map((w) => (
                    <View key={w.workerId} style={styles.person}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.personName}>{w.fullName}</Text>
                        <Text style={styles.personSub}>{[w.nickname, w.workerCode].filter(Boolean).join(" · ")}</Text>
                      </View>
                      {w.source !== "assigned" ? <StatusChip label={t("sv.not_assigned_here")} tone="amber" /> : null}
                      <Pressable
                        onPress={() => router.push({ pathname: "/site-manager/advance-request", params: { workerId: w.workerId, projectId: p.projectId, name: w.fullName } } as Href)}
                        style={styles.ask} accessibilityRole="button" accessibilityLabel={t("cam.ask_for", { name: w.fullName })}
                      >
                        <Text style={styles.askText}>{t("cam.ask")}</Text>
                      </Pressable>
                      <Pressable
                        onPress={() => router.push({ pathname: "/site-manager/dispute", params: { workerId: w.workerId, projectId: p.projectId, name: w.fullName } } as Href)}
                        style={styles.ask} accessibilityRole="button" accessibilityLabel={t("dsp.file_for", { name: w.fullName })}
                      >
                        <Text style={styles.askText}>{t("dsp.disputes_tab")}</Text>
                      </Pressable>
                    </View>
                  ))}
                </>
              )
            ) : null}
          </View>
        ))}
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 12, paddingBottom: 24 },
  group: { backgroundColor: COLORS.card, borderRadius: 14, borderWidth: 1, borderColor: COLORS.border, overflow: "hidden" },
  groupHead: { minHeight: MIN_TAP + 12, flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: 14, gap: 8 },
  groupName: { flex: 1, fontFamily: FONT.bold, fontSize: 17, color: COLORS.heading },
  count: { fontFamily: FONT.medium, fontSize: 13, color: COLORS.muted },
  note: { fontFamily: FONT.medium, fontSize: 12, color: COLORS.amberText, paddingHorizontal: 14, paddingBottom: 6 },
  empty: { fontFamily: FONT.regular, fontSize: 14, color: COLORS.muted, padding: 14, paddingTop: 0 },
  person: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, minHeight: 56, paddingHorizontal: 14, paddingVertical: 10, borderTopWidth: 1, borderTopColor: COLORS.border },
  personName: { fontFamily: FONT.semibold, fontSize: 16, color: COLORS.heading },
  ask: { minHeight: MIN_TAP, justifyContent: "center", paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: COLORS.primary },
  askText: { fontFamily: FONT.semibold, fontSize: 13, color: COLORS.primary },
  personSub: { fontFamily: FONT.regular, fontSize: 13, color: COLORS.muted },
});
