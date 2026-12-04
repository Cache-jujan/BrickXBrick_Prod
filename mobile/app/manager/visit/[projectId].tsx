import { useCallback, useState } from "react";
import { Alert, Image, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { Redirect, Stack, useFocusEffect, useLocalSearchParams } from "expo-router";

import { AppButton } from "@/components/app-button";
import { FlowHeader } from "@/components/flow-header";
import { Screen } from "@/components/screen";
import { StateCard } from "@/components/state-card";
import { StatusChip } from "@/components/status-chip";
import { COLORS, FONT } from "@/constants/expense-flow-colors";
import { reviewVisitSheet, type ManagerVisit } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { loadProjectDay } from "@/lib/cached-api";
import { useLocale } from "@/lib/i18n-context";
import { canReviewVisits, hoursText } from "@/lib/manager-routes";
import { MANAGER_ROLES } from "@/lib/role-routes";
import { describeLoadError, plainError } from "@/lib/sync/messages";
import { useNetwork } from "@/lib/sync/network-context";
import { manilaDay } from "@/lib/sync/site-visit";

// One site's visits today: photos, who was present with their hours, and (Project Manager only) Acknowledge or Flag.
// Hours only: the server never sends a rate or an amount of money here.
const VISIT_KEY: Record<string, string> = { Morning: "sv.visit_morning", Midday: "sv.visit_midday", EndOfDay: "sv.visit_end_of_day", OT: "sv.visit_ot" };
const ORDER = ["Morning", "Midday", "EndOfDay", "OT"];
const TIME = new Intl.DateTimeFormat("en-PH", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila" });
const time = (v: string | null) => (v ? TIME.format(new Date(v)) : "—");

export default function ManagerVisitDay() {
  const { t } = useLocale();
  const session = getSession();
  const { isOnline } = useNetwork();
  const { projectId, name } = useLocalSearchParams<{ projectId: string; name?: string }>();
  const [sheets, setSheets] = useState<ManagerVisit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [flagging, setFlagging] = useState<string | null>(null);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (isRefresh = false) => {
    if (!projectId) return;
    if (isRefresh) setRefreshing(true);
    setError(null);
    try {
      setSheets((await loadProjectDay(projectId, manilaDay())).data.sheets);
    } catch (err) {
      setError(describeLoadError(err, isOnline) ?? t("mgr.err_load"));
    } finally {
      setRefreshing(false);
    }
  }, [projectId, isOnline, t]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  if (!session || !MANAGER_ROLES.includes(session.user.role)) return <Redirect href="/login" />;
  const canReview = canReviewVisits(session.user.role);

  async function review(sheetId: string, decision: "Acknowledged" | "Flagged", text?: string) {
    setBusy(true);
    try {
      await reviewVisitSheet(sheetId, decision, text);
      setFlagging(null);
      setComment("");
      await load(true);
    } catch (err) {
      Alert.alert(t("mgr.err_review"), plainError(err, t("mgr.err_review")));
    } finally {
      setBusy(false);
    }
  }

  const ordered = (sheets ?? []).slice().sort((a, b) => ORDER.indexOf(a.visit) - ORDER.indexOf(b.visit));
  return (
    <Screen background={COLORS.bgWarm} header={<FlowHeader variant="bar" title={name || t("mgr.tab_attendance")} fallback="/manager/attendance" />}>
      <Stack.Screen options={{ headerShown: false }} />
      <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} />}>
        {!sheets && !error ? <StateCard kind="loading" /> : null}
        {error && !sheets ? <StateCard kind={isOnline ? "error" : "offline"} title={t("sv.err_title")} body={error} onRetry={() => load()} /> : null}
        {sheets && ordered.length === 0 ? <StateCard kind="empty" title={t("mgr.no_visits_today")} /> : null}
        {ordered.map((s) => (
          <View key={s.sheetId} style={styles.card}>
            <Text style={styles.title}>{t(VISIT_KEY[s.visit])}</Text>
            <Text style={styles.sub}>{t("mgr.by_at", { name: s.recordedByName, time: time(s.submittedAt) })}</Text>
            {s.flags.map((f) => <Text key={f} style={styles.warn}>• {t(`att.flag.${f}`)}</Text>)}
            {s.checkin ? <Text style={styles.text}>{`${s.checkin.siteStatus}. ${s.checkin.summary}`}</Text> : null}
            {s.photos.length > 0 ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.photos}>
                {s.photos.map((p, i) => <Image key={p.photoId} source={{ uri: p.url }} style={styles.photo} accessibilityLabel={t("att.photo_n", { n: String(i + 1) })} />)}
              </ScrollView>
            ) : null}
            {s.lines.map((l) => (
              <View key={l.workerId} style={styles.line}>
                <Text style={[styles.text, { flex: 1 }]}>{l.fullName}</Text>
                <Text style={styles.hours}>{l.present ? hoursText(l) || t("att.yes") : t("mgr.absent")}</Text>
                {l.status === "needs_review" ? <StatusChip label={t("att.needs_review")} tone="amber" /> : null}
              </View>
            ))}
            {s.review ? (
              <StatusChip label={t(s.review.decision === "Flagged" ? "att.flagged" : "att.acknowledged")} tone={s.review.decision === "Flagged" ? "error" : "success"} />
            ) : null}
            {s.review?.comment ? <Text style={styles.sub}>{s.review.comment}</Text> : null}
            {canReview && flagging !== s.sheetId ? (
              <View style={styles.actions}>
                {s.review?.decision !== "Acknowledged" ? <AppButton label={t("att.acknowledge")} disabled={busy} onPress={() => review(s.sheetId, "Acknowledged")} /> : null}
                <AppButton label={t("att.flag")} variant="destructive" disabled={busy} onPress={() => { setFlagging(s.sheetId); setComment(s.review?.comment ?? ""); }} />
              </View>
            ) : null}
            {flagging === s.sheetId ? (
              <View style={{ gap: 8 }}>
                <Text style={styles.text}>{t("att.flag_label")}</Text>
                <TextInput style={styles.input} value={comment} onChangeText={setComment} multiline maxLength={500} placeholder={t("att.flag_ph")} placeholderTextColor={COLORS.muted} />
                <AppButton label={t("att.send_flag")} variant="destructive" disabled={busy || !comment.trim()} onPress={() => review(s.sheetId, "Flagged", comment.trim())} />
                <AppButton label={t("sv.cancel")} variant="secondary" onPress={() => setFlagging(null)} />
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
  title: { fontFamily: FONT.bold, fontSize: 17, color: COLORS.heading },
  sub: { fontFamily: FONT.regular, fontSize: 13, color: COLORS.muted },
  warn: { fontFamily: FONT.medium, fontSize: 13, color: COLORS.amberText },
  text: { fontFamily: FONT.regular, fontSize: 15, color: COLORS.heading },
  photos: { gap: 8 },
  photo: { width: 96, height: 96, borderRadius: 10, backgroundColor: COLORS.border },
  line: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 36 },
  hours: { fontFamily: FONT.semibold, fontSize: 15, color: COLORS.heading },
  actions: { gap: 8 },
  input: { minHeight: 80, borderWidth: 1, borderColor: COLORS.inputBorder, borderRadius: 12, padding: 12, fontFamily: FONT.regular, fontSize: 16, color: COLORS.heading, textAlignVertical: "top", backgroundColor: COLORS.card },
});
