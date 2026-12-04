import { useCallback, useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { Redirect, router, useFocusEffect, type Href } from "expo-router";

import { MainHeader } from "@/components/main-header";
import { Screen } from "@/components/screen";
import { StateCard } from "@/components/state-card";
import { StatusChip, type ChipTone } from "@/components/status-chip";
import { COLORS, FONT, MIN_TAP } from "@/constants/expense-flow-colors";
import { type GridSheet, type VisitGrid } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { loadVisitGrid } from "@/lib/cached-api";
import { useLocale } from "@/lib/i18n-context";
import { MANAGER_ROLES } from "@/lib/role-routes";
import { describeLoadError } from "@/lib/sync/messages";
import { useNetwork } from "@/lib/sync/network-context";
import { savedAtLabel } from "@/lib/sync/offline-cache";
import { manilaDay } from "@/lib/sync/site-visit";

// Attendance (P2): today's visits for the manager's own scope (a Project Manager's sites, or every site for the GM and HR).
// Hours only. Open a site to see its photos and lines and, for the Project Manager, to acknowledge or flag.
const LETTER: Record<string, string> = { Morning: "M", Midday: "L", EndOfDay: "A", OT: "OT" };
const ORDER = ["Morning", "Midday", "EndOfDay", "OT"];

const toneOf = (s: GridSheet): ChipTone =>
  s.decision === "Flagged" ? "error" : s.decision === "Acknowledged" ? "success" : s.flags.length + s.reviewLines > 0 ? "amber" : "neutral";

export default function ManagerAttendance() {
  const { t, intlLocale } = useLocale();
  const session = getSession();
  const { isOnline } = useNetwork();
  const [grid, setGrid] = useState<VisitGrid | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    setError(null);
    try {
      const r = await loadVisitGrid();
      setGrid(r.data);
      setSavedAt(r.fromCache ? r.savedAt : null);
    } catch (err) {
      setError(describeLoadError(err, isOnline) ?? t("mgr.err_load"));
    } finally {
      setRefreshing(false);
    }
  }, [isOnline, t]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  if (!session || !MANAGER_ROLES.includes(session.user.role)) return <Redirect href="/login" />;
  const today = manilaDay();
  const rows = (grid?.projects ?? []).map((p) => ({ p, sheets: (p.cells[today] ?? []).slice().sort((a, b) => ORDER.indexOf(a.visit) - ORDER.indexOf(b.visit)) }));

  return (
    <Screen background={COLORS.bgWarm} header={<MainHeader title={t("mgr.tab_attendance")} />}>
      <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} />}>
        {savedAt ? <Text style={styles.note}>{t("sv.saved_copy", { when: savedAtLabel(savedAt, new Date(), t, intlLocale) })}</Text> : null}
        {!grid && !error ? <StateCard kind="loading" /> : null}
        {error && !grid ? <StateCard kind={isOnline ? "error" : "offline"} title={t("sv.err_title")} body={error} onRetry={() => load()} /> : null}
        {grid && rows.length === 0 ? <StateCard kind="empty" title={t("mgr.no_sites")} body={t("mgr.no_sites_body")} /> : null}
        {rows.map(({ p, sheets }) => (
          <Pressable
            key={p.projectId}
            style={({ pressed }) => [styles.card, pressed && { opacity: 0.85 }]}
            onPress={() => router.push({ pathname: "/manager/visit/[projectId]", params: { projectId: p.projectId, name: p.name } } as Href)}
            accessibilityRole="button"
            accessibilityLabel={p.name}
          >
            <View style={{ flex: 1, gap: 6 }}>
              <Text style={styles.name}>{p.name}</Text>
              {sheets.length === 0 ? (
                <Text style={styles.sub}>{t("mgr.no_visits_today")}</Text>
              ) : (
                <View style={styles.chips}>
                  {sheets.map((s) => <StatusChip key={s.sheetId} label={LETTER[s.visit]} tone={toneOf(s)} />)}
                </View>
              )}
            </View>
            <Text style={styles.chev}>›</Text>
          </Pressable>
        ))}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, paddingBottom: 24 },
  note: { fontFamily: FONT.medium, fontSize: 13, color: COLORS.amberText },
  card: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: MIN_TAP + 20, padding: 14, borderRadius: 14, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.border },
  name: { fontFamily: FONT.bold, fontSize: 16, color: COLORS.heading },
  sub: { fontFamily: FONT.regular, fontSize: 13, color: COLORS.muted },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chev: { fontFamily: FONT.bold, fontSize: 24, color: COLORS.muted },
});
