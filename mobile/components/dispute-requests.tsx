import { useCallback, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useFocusEffect } from "expo-router";

import { StateCard } from "@/components/state-card";
import { StatusChip } from "@/components/status-chip";
import { COLORS, FONT } from "@/constants/expense-flow-colors";
import { fetchDisputes, type DisputeRow, type DisputeState } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { useLocale } from "@/lib/i18n-context";
import { getPendingDisputes, getRejectedDisputes } from "@/lib/sync/db";
import { describeLoadError } from "@/lib/sync/messages";
import { useNetwork } from "@/lib/sync/network-context";

type QueuedDispute = { client_id: string; type: string; payload?: { claim?: string }; error_message?: string | null; error_code?: string | null };

const TONE: Record<DisputeState, "amber" | "info" | "success" | "error" | "neutral"> = {
  Filed: "amber", PMVerification: "amber", WithHR: "info", Upheld: "success", Denied: "error", Escalated: "info", Closed: "neutral",
};

// Disputes segment of the Visits tab (D2): the disputes this Site Manager filed, with the state and the latest decision.
// Disputes still waiting on the phone come first. Words and hours only: never an amount.
export function DisputeRequests() {
  const { t, intlLocale } = useLocale();
  const { isOnline, pendingCount } = useNetwork();
  const [rows, setRows] = useState<DisputeRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [waiting, setWaiting] = useState<{ id: string; type: string; claim: string; rejected?: string | null }[]>([]);

  const load = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    setError(null);
    const userId = getSession()?.user.id ?? null;
    setWaiting([
      ...getPendingDisputes(userId).map((d: QueuedDispute) => ({ id: d.client_id, type: d.type, claim: String(d.payload?.claim ?? "") })),
      ...getRejectedDisputes(userId).map((d: QueuedDispute) => ({ id: d.client_id, type: d.type, claim: String(d.payload?.claim ?? ""), rejected: d.error_message ?? d.error_code })),
    ]);
    try {
      setRows(await fetchDisputes());
    } catch (err) {
      setError(describeLoadError(err, isOnline) ?? t("dsp.err_load"));
    } finally {
      setRefreshing(false);
    }
  }, [isOnline, t]);
  useFocusEffect(useCallback(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [load, pendingCount]));

  const empty = rows && rows.length === 0 && waiting.length === 0;
  return (
    <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} />}>
      {!rows && !error ? <StateCard kind="loading" /> : null}
      {error && !rows && waiting.length === 0 ? <StateCard kind={isOnline ? "error" : "offline"} title={t("sv.err_title")} body={error} onRetry={() => load()} /> : null}
      {empty ? <StateCard kind="empty" title={t("dsp.mine_title")} body={t("dsp.mine_empty")} /> : null}
      {waiting.map((w) => (
        <View key={w.id} style={styles.card}>
          <View style={styles.head}>
            <Text style={styles.name}>{t(`dsp.type.${w.type}`)}</Text>
            <StatusChip label={w.rejected ? t("dsp.rejected") : t("dsp.waiting_offline")} tone={w.rejected ? "error" : "amber"} />
          </View>
          {w.claim ? <Text style={styles.sub}>{w.claim}</Text> : null}
          {w.rejected ? <Text style={styles.reject}>{w.rejected}</Text> : null}
        </View>
      ))}
      {(rows ?? []).map((d) => {
        const latest = d.decisionReason;
        return (
          <View key={d.disputeId} style={styles.card}>
            <View style={styles.head}>
              <Text style={styles.name}>{d.workerName}</Text>
              <StatusChip label={t(`dsp.state.${d.state}`)} tone={TONE[d.state]} />
            </View>
            <Text style={styles.sub}>{[t(`dsp.type.${d.type}`), d.workDate ? new Date(`${d.workDate}T00:00:00Z`).toLocaleDateString(intlLocale, { timeZone: "UTC", month: "short", day: "numeric" }) : null, d.projectName].filter(Boolean).join(" · ")}</Text>
            <Text style={styles.claim}>{d.claim}</Text>
            {latest ? <Text style={styles.sub}>{t("dsp.latest", { comment: latest })}</Text> : null}
          </View>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 12, paddingBottom: 24 },
  card: { backgroundColor: COLORS.card, borderRadius: 14, borderWidth: 1, borderColor: COLORS.border, padding: 14, gap: 6 },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  name: { flex: 1, fontFamily: FONT.bold, fontSize: 17, color: COLORS.heading },
  sub: { fontFamily: FONT.regular, fontSize: 14, color: COLORS.muted },
  claim: { fontFamily: FONT.regular, fontSize: 15, color: COLORS.heading },
  reject: { fontFamily: FONT.medium, fontSize: 14, color: COLORS.errorText },
});
