import { useCallback, useState } from "react";
import { Alert, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useFocusEffect } from "expo-router";

import { AdvanceApprovals } from "@/components/advance-approvals";
import { AppButton } from "@/components/app-button";
import { MainHeader } from "@/components/main-header";
import { Screen } from "@/components/screen";
import { StateCard } from "@/components/state-card";
import { COLORS, FONT } from "@/constants/expense-flow-colors";
import { approvePayRun, fetchPayRuns, returnPayRun, type PayRunRow } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { useLocale } from "@/lib/i18n-context";
import { periodText, waitingRuns } from "@/lib/manager-routes";
import { peso } from "@/lib/peso-text";
import { describeLoadError, plainError } from "@/lib/sync/messages";
import { useNetwork } from "@/lib/sync/network-context";

// Approvals (R3): pay runs waiting for the General Manager. Totals, the number of workers and the warnings count only:
// no per-worker amounts on the phone. Only the General Manager can approve or return; HR sees what is waiting.
// Cash advance requests (CA2) are listed below the pay runs by AdvanceApprovals (Project Manager: their projects; General Manager: all).
export default function ManagerApprovals() {
  const { t } = useLocale();
  const { isOnline } = useNetwork();
  const canAct = getSession()?.user.role === "General Manager";
  const canDecideAdvances = canAct || getSession()?.user.role === "Project Manager";
  const hasAdvances = false; // the empty card below only shows when there are no pay runs; advances add their own heading
  const [runs, setRuns] = useState<PayRunRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [returning, setReturning] = useState<string | null>(null);
  const [comment, setComment] = useState("");

  const load = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    setError(null);
    try {
      setRuns(waitingRuns(await fetchPayRuns()));
    } catch (err) {
      setError(describeLoadError(err, isOnline) ?? t("mgr.err_pay_load"));
    } finally {
      setRefreshing(false);
    }
  }, [isOnline, t]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  async function act(runId: string, action: () => Promise<void>) {
    setBusy(runId);
    try {
      await action();
      setReturning(null);
      setComment("");
      await load(true);
    } catch (err) {
      Alert.alert(t("mgr.err_pay_step"), plainError(err, t("mgr.err_pay_step")));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Screen background={COLORS.bgWarm} header={<MainHeader title={t("mgr.tab_approvals")} />}>
      <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} />}>
        {!runs && !error ? <StateCard kind="loading" /> : null}
        {error && !runs ? <StateCard kind={isOnline ? "error" : "offline"} title={t("sv.err_title")} body={error} onRetry={() => load()} /> : null}
        {runs && runs.length === 0 && !hasAdvances ? <StateCard kind="empty" title={t("mgr.approvals_empty_title")} body={t("mgr.approvals_empty_body")} /> : null}
        {(runs ?? []).map((r) => (
          <View key={r.runId} style={styles.card}>
            <Text style={styles.title}>{t("mgr.pay_run_title", { group: t(`pr.group.${r.payGroup}`) })}</Text>
            <Text style={styles.sub}>{periodText(r.startDate, r.endDate)}</Text>
            <Text style={styles.net}>{peso(r.net)}</Text>
            <Text style={styles.sub}>{t("mgr.pay_net_label")} · {t("mgr.pay_workers", { count: String(r.workers) })}</Text>
            <Text style={[styles.sub, (r.warningCount ?? 0) > 0 && styles.warn]}>
              {(r.warningCount ?? 0) > 0 ? t("mgr.pay_warnings", { count: String(r.warningCount) }) : t("mgr.pay_no_warnings")}
            </Text>
            {canAct && returning !== r.runId ? (
              <View style={styles.actions}>
                <AppButton label={t("mgr.pay_approve")} loading={busy === r.runId} disabled={busy !== null} onPress={() => act(r.runId, () => approvePayRun(r.runId))} />
                <AppButton label={t("mgr.pay_return")} variant="destructive" disabled={busy !== null} onPress={() => setReturning(r.runId)} />
              </View>
            ) : null}
            {canAct && returning === r.runId ? (
              <View style={{ gap: 8 }}>
                <Text style={styles.label}>{t("mgr.pay_return_label")}</Text>
                <TextInput style={styles.input} value={comment} onChangeText={setComment} multiline maxLength={500} placeholder={t("mgr.pay_return_ph")} placeholderTextColor={COLORS.muted} />
                <AppButton label={t("mgr.pay_return")} variant="destructive" loading={busy === r.runId} disabled={busy !== null || !comment.trim()} onPress={() => act(r.runId, () => returnPayRun(r.runId, comment.trim()))} />
                <AppButton label={t("sv.cancel")} variant="secondary" onPress={() => setReturning(null)} />
              </View>
            ) : null}
            {!canAct ? <Text style={styles.sub}>{t("mgr.pay_gm_only")}</Text> : null}
          </View>
        ))}
        {canDecideAdvances ? <AdvanceApprovals /> : null}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 12, paddingBottom: 24 },
  card: { backgroundColor: COLORS.card, borderRadius: 14, borderWidth: 1, borderColor: COLORS.border, padding: 14, gap: 6 },
  title: { fontFamily: FONT.bold, fontSize: 17, color: COLORS.heading },
  sub: { fontFamily: FONT.regular, fontSize: 14, color: COLORS.muted },
  net: { fontFamily: FONT.bold, fontSize: 26, color: COLORS.heading, marginTop: 4 },
  warn: { fontFamily: FONT.semibold, color: COLORS.amberText },
  actions: { gap: 8, marginTop: 8 },
  label: { fontFamily: FONT.medium, fontSize: 15, color: COLORS.heading },
  input: { minHeight: 80, borderWidth: 1, borderColor: COLORS.inputBorder, borderRadius: 12, padding: 12, fontFamily: FONT.regular, fontSize: 16, color: COLORS.heading, textAlignVertical: "top", backgroundColor: COLORS.card },
});
