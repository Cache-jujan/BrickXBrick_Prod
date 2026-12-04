import { useCallback, useState } from "react";
import { Alert, Image, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useFocusEffect } from "expo-router";

import { AppButton } from "@/components/app-button";
import { MainHeader } from "@/components/main-header";
import { Screen } from "@/components/screen";
import { StateCard } from "@/components/state-card";
import { StatusChip } from "@/components/status-chip";
import { COLORS, FONT } from "@/constants/expense-flow-colors";
import { fetchDispute, fetchDisputes, transitionDispute, type DisputeDetail, type DisputeRow } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { useLocale } from "@/lib/i18n-context";
import { describeLoadError, plainError } from "@/lib/sync/messages";
import { useNetwork } from "@/lib/sync/network-context";

// Disputes (D2). Project Manager: the disputes of their projects waiting for their check, with the original visit (hours and
// photos) next to the claim: Confirm or Disagree, with a comment. General Manager: the escalated ones: Deny with a reason, or
// Uphold an hours dispute with the correction. HR sees what waits for them and decides on the web. Hours and words only here.
export default function ManagerDisputes() {
  const { t, intlLocale } = useLocale();
  const { isOnline } = useNetwork();
  const role = getSession()?.user.role;
  const wanted = role === "General Manager" ? "Escalated" : role === "Project Manager" ? "PMVerification" : "WithHR";
  const canAct = role === "General Manager" || role === "Project Manager";
  const [rows, setRows] = useState<DisputeRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [detail, setDetail] = useState<DisputeDetail | null>(null);
  const [comment, setComment] = useState("");
  const [regular, setRegular] = useState("");
  const [ot, setOt] = useState("");
  const [late, setLate] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    setError(null);
    try {
      setRows(await fetchDisputes(wanted));
    } catch (err) {
      setError(describeLoadError(err, isOnline) ?? t("dsp.err_load"));
    } finally {
      setRefreshing(false);
    }
  }, [isOnline, t, wanted]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  async function open(id: string) {
    if (openId === id) { setOpenId(null); setDetail(null); return; }
    setOpenId(id); setDetail(null); setComment(""); setRegular(""); setOt(""); setLate("");
    try {
      setDetail(await fetchDispute(id));
    } catch (err) {
      Alert.alert(t("dsp.err_load"), plainError(err, t("dsp.err_load")));
    }
  }

  async function act(id: string, body: Parameters<typeof transitionDispute>[1]) {
    if (!comment.trim()) { Alert.alert(t("dsp.comment_required")); return; }
    setBusy(true);
    try {
      await transitionDispute(id, { ...body, comment: comment.trim() });
      setOpenId(null); setDetail(null);
      await load(true);
    } catch (err) {
      Alert.alert(t("dsp.err_action"), plainError(err, t("dsp.err_action")));
    } finally {
      setBusy(false);
    }
  }

  const hoursType = (d: DisputeRow) => ["Attendance", "Overtime", "Late"].includes(d.type);
  const correction = () => ({ ...(regular.trim() ? { deltaRegularHours: regular.trim() } : {}), ...(ot.trim() ? { deltaOtHours: ot.trim() } : {}), ...(late.trim() ? { deltaLateMinutes: late.trim() } : {}) });

  return (
    <Screen background={COLORS.bgWarm} header={<MainHeader title={t("mgr.tab_disputes")} />}>
      <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} />}>
        {!rows && !error ? <StateCard kind="loading" /> : null}
        {error && !rows ? <StateCard kind={isOnline ? "error" : "offline"} title={t("sv.err_title")} body={error} onRetry={() => load()} /> : null}
        {rows && rows.length === 0 ? <StateCard kind="empty" title={t("dsp.mgr_empty_title")} body={t(role === "General Manager" ? "dsp.mgr_gm_empty_body" : "dsp.mgr_empty_body")} /> : null}
        {(rows ?? []).map((d) => (
          <View key={d.disputeId} style={styles.card}>
            <View style={styles.head}>
              <Text style={styles.name}>{d.workerName}</Text>
              <StatusChip label={d.overdue ? t("dsp.overdue") : d.ageDays === 0 ? t("dsp.age_today") : t("dsp.age_days", { count: String(d.ageDays) })} tone={d.overdue ? "error" : "neutral"} />
            </View>
            <Text style={styles.sub}>{[t(`dsp.type.${d.type}`), d.workDate ? new Date(`${d.workDate}T00:00:00Z`).toLocaleDateString(intlLocale, { timeZone: "UTC", month: "short", day: "numeric" }) : null, d.projectName].filter(Boolean).join(" · ")}</Text>
            <Text style={styles.claim}>{d.claim}</Text>
            <AppButton label={openId === d.disputeId ? t("dsp.cancel") : t("dsp.original_title")} variant="secondary" onPress={() => open(d.disputeId)} />
            {openId === d.disputeId && detail ? (
              <View style={{ gap: 8 }}>
                {detail.original.line ? (
                  <Text style={styles.sub}>{t("dsp.recorded", { regular: String(detail.original.line.regularHours ?? 0), ot: String(detail.original.line.otHours ?? 0), late: String(detail.original.line.lateMinutes ?? 0) })}</Text>
                ) : <Text style={styles.sub}>{t("dsp.original_none")}</Text>}
                <View style={styles.photos}>
                  {(detail.original.photos ?? []).filter((p) => p.url).map((p) => <Image key={p.photoId} source={{ uri: p.url as string }} style={styles.photo} accessibilityIgnoresInvertColors />)}
                </View>
                {detail.events.filter((e) => e.comment).slice(-2).map((e, i) => <Text key={i} style={styles.sub}>{`${e.actorName}: ${e.comment}`}</Text>)}
                {canAct ? (
                  <>
                    <TextInput style={styles.input} value={comment} onChangeText={setComment} multiline maxLength={1000} placeholder={t("dsp.comment")} placeholderTextColor={COLORS.muted} accessibilityLabel={t("dsp.comment")} />
                    {role === "Project Manager" ? (
                      <View style={{ gap: 8 }}>
                        <AppButton label={t("dsp.act.confirm")} loading={busy} disabled={busy} onPress={() => act(d.disputeId, { toState: "WithHR", confirms: true })} />
                        <AppButton label={t("dsp.act.disagree")} variant="destructive" disabled={busy} onPress={() => act(d.disputeId, { toState: "WithHR", confirms: false })} />
                      </View>
                    ) : (
                      <View style={{ gap: 8 }}>
                        {hoursType(d) ? (
                          <>
                            <TextInput style={styles.input} value={regular} onChangeText={setRegular} keyboardType="numbers-and-punctuation" placeholder={t("dsp.f_regular")} placeholderTextColor={COLORS.muted} accessibilityLabel={t("dsp.f_regular")} />
                            <TextInput style={styles.input} value={ot} onChangeText={setOt} keyboardType="numbers-and-punctuation" placeholder={t("dsp.f_ot")} placeholderTextColor={COLORS.muted} accessibilityLabel={t("dsp.f_ot")} />
                            <TextInput style={styles.input} value={late} onChangeText={setLate} keyboardType="numbers-and-punctuation" placeholder={t("dsp.f_late")} placeholderTextColor={COLORS.muted} accessibilityLabel={t("dsp.f_late")} />
                            <AppButton label={t("dsp.act.uphold")} loading={busy} disabled={busy} onPress={() => act(d.disputeId, { toState: "Upheld", correction: correction() })} />
                          </>
                        ) : <Text style={styles.sub}>{t("dsp.web_only")}</Text>}
                        <AppButton label={t("dsp.act.deny")} variant="destructive" disabled={busy} onPress={() => act(d.disputeId, { toState: "Denied" })} />
                      </View>
                    )}
                  </>
                ) : null}
              </View>
            ) : null}
          </View>
        ))}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 12, paddingBottom: 24 },
  card: { backgroundColor: COLORS.card, borderRadius: 14, borderWidth: 1, borderColor: COLORS.border, padding: 14, gap: 8 },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  name: { flex: 1, fontFamily: FONT.bold, fontSize: 17, color: COLORS.heading },
  sub: { fontFamily: FONT.regular, fontSize: 14, color: COLORS.muted },
  claim: { fontFamily: FONT.regular, fontSize: 15, color: COLORS.heading },
  photos: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  photo: { width: 96, height: 96, borderRadius: 8 },
  input: { minHeight: 52, borderWidth: 1, borderColor: COLORS.inputBorder, borderRadius: 12, padding: 12, fontFamily: FONT.regular, fontSize: 16, color: COLORS.heading, backgroundColor: COLORS.card },
});
