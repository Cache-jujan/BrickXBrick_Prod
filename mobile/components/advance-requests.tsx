import { useCallback, useState } from "react";
import { Alert, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useFocusEffect } from "expo-router";

import { AppButton } from "@/components/app-button";
import { StateCard } from "@/components/state-card";
import { StatusChip } from "@/components/status-chip";
import { COLORS, FONT } from "@/constants/expense-flow-colors";
import { cancelAdvance, fetchMyAdvances, type AdvanceRow } from "@/lib/api";
import { STATUS_TONE } from "@/lib/cash-advance";
import { useLocale } from "@/lib/i18n-context";
import { peso } from "@/lib/peso-text";
import { describeLoadError, plainError } from "@/lib/sync/messages";
import { useNetwork } from "@/lib/sync/network-context";

// Requests segment of the Visits tab (CA2): the cash advances this Site Manager asked for, with where each one stands.
// Only what they typed and the status: never a balance, never what was approved.
export function AdvanceRequests() {
  const { t, intlLocale } = useLocale();
  const { isOnline } = useNetwork();
  const [rows, setRows] = useState<AdvanceRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    setError(null);
    try {
      setRows((await fetchMyAdvances()).requests);
    } catch (err) {
      setError(describeLoadError(err, isOnline) ?? t("ca.err_load"));
    } finally {
      setRefreshing(false);
    }
  }, [isOnline, t]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  async function withdraw(id: string) {
    setBusy(id);
    try {
      await cancelAdvance(id);
      await load(true);
    } catch (err) {
      Alert.alert(t("ca.err_save"), plainError(err, t("ca.err_save")));
    } finally {
      setBusy(null);
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} />}>
      {!rows && !error ? <StateCard kind="loading" /> : null}
      {error && !rows ? <StateCard kind={isOnline ? "error" : "offline"} title={t("sv.err_title")} body={error} onRetry={() => load()} /> : null}
      {rows && rows.length === 0 ? <StateCard kind="empty" title={t("cam.empty_title")} body={t("cam.empty_body")} /> : null}
      {(rows ?? []).map((r) => (
        <View key={r.caId} style={styles.card}>
          <View style={styles.head}>
            <Text style={styles.name}>{r.fullName}</Text>
            <StatusChip label={t(`cam.status.${r.status}`)} tone={(STATUS_TONE as Record<string, "amber" | "info" | "error" | "success" | "neutral">)[r.status]} />
          </View>
          <Text style={styles.amount}>{peso(r.requested)}</Text>
          <Text style={styles.sub}>{[r.projectName, new Date(r.requestedAt).toLocaleDateString(intlLocale, { month: "short", day: "numeric" })].filter(Boolean).join(" · ")}</Text>
          {r.note ? <Text style={styles.sub}>{r.note}</Text> : null}
          {r.status === "Rejected" && r.rejectReason ? <Text style={styles.reject}>{r.rejectReason}</Text> : null}
          {r.status === "Requested" ? <AppButton label={t("cam.withdraw")} variant="secondary" loading={busy === r.caId} disabled={busy !== null} onPress={() => withdraw(r.caId)} /> : null}
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 12, paddingBottom: 24 },
  card: { backgroundColor: COLORS.card, borderRadius: 14, borderWidth: 1, borderColor: COLORS.border, padding: 14, gap: 6 },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  name: { flex: 1, fontFamily: FONT.bold, fontSize: 17, color: COLORS.heading },
  amount: { fontFamily: FONT.bold, fontSize: 24, color: COLORS.heading },
  sub: { fontFamily: FONT.regular, fontSize: 14, color: COLORS.muted },
  reject: { fontFamily: FONT.medium, fontSize: 14, color: COLORS.amberText },
});
