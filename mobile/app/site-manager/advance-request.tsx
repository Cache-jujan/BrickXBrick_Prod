import { useEffect, useState } from "react";
import { Alert, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput } from "react-native";
import { Redirect, router, useLocalSearchParams, type Href } from "expo-router";

import { AppButton } from "@/components/app-button";
import { MainHeader } from "@/components/main-header";
import { Screen } from "@/components/screen";
import { COLORS, FONT } from "@/constants/expense-flow-colors";
import { fetchMyAdvances, requestAdvance } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { normalizeAmount, requestProblem } from "@/lib/cash-advance";
import { useLocale } from "@/lib/i18n-context";
import { plainError } from "@/lib/sync/messages";
import { useNetwork } from "@/lib/sync/network-context";

// Request a cash advance for one worker (CA2). Needs a connection: it is sent at once, not queued. The note is required on
// days other than the cash advance day (the server checks it too).
export default function AdvanceRequestScreen() {
  const { t } = useLocale();
  const { isOnline } = useNetwork();
  const { workerId, projectId, name } = useLocalSearchParams<{ workerId: string; projectId: string; name?: string }>();
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [isCaDay, setIsCaDay] = useState<boolean | undefined>(undefined);
  const [caDay, setCaDay] = useState("");
  const [busy, setBusy] = useState(false);
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    fetchMyAdvances().then((r) => { setIsCaDay(r.isCaDay); setCaDay(r.caDay); }).catch(() => {});
  }, []);

  if (getSession()?.user.role !== "Site Manager") return <Redirect href="/login" />;
  const problem = requestProblem({ amount, note, isCaDay });

  async function send() {
    setTouched(true);
    if (problem) return;
    setBusy(true);
    try {
      await requestAdvance({ workerId, projectId, amount: normalizeAmount(amount) as string, note: note.trim() || undefined });
      Alert.alert(t("cam.sent_title"), t("cam.sent_body"));
      router.replace("/site-manager/visits?tab=advances" as Href);
    } catch (err) {
      Alert.alert(t("cam.err_send"), plainError(err, t("cam.err_send")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen background={COLORS.bgWarm} header={<MainHeader title={t("cam.title")} />}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Text style={styles.who}>{name}</Text>
          <Text style={styles.label}>{t("cam.amount")}</Text>
          <TextInput style={styles.input} value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder="0.00" placeholderTextColor={COLORS.muted} accessibilityLabel={t("cam.amount")} />
          {touched && problem === "amount" ? <Text style={styles.error}>{t("cam.err_amount")}</Text> : null}
          <Text style={styles.label}>{isCaDay === false ? t("cam.note_required", { day: caDay }) : t("cam.note")}</Text>
          <TextInput style={[styles.input, styles.multiline]} value={note} onChangeText={setNote} multiline maxLength={500} placeholderTextColor={COLORS.muted} accessibilityLabel={t("cam.note")} />
          {touched && problem === "note" ? <Text style={styles.error}>{t("cam.err_note", { day: caDay })}</Text> : null}
          {!isOnline ? <Text style={styles.error}>{t("cam.offline")}</Text> : null}
          <AppButton label={t("cam.send")} loading={busy} disabled={busy || !isOnline} onPress={send} />
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, paddingBottom: 32 },
  who: { fontFamily: FONT.bold, fontSize: 20, color: COLORS.heading },
  label: { fontFamily: FONT.medium, fontSize: 15, color: COLORS.heading, marginTop: 6 },
  input: { minHeight: 52, borderWidth: 1, borderColor: COLORS.inputBorder, borderRadius: 12, paddingHorizontal: 12, fontFamily: FONT.regular, fontSize: 18, color: COLORS.heading, backgroundColor: COLORS.card },
  multiline: { minHeight: 90, paddingTop: 12, textAlignVertical: "top", fontSize: 16 },
  error: { fontFamily: FONT.medium, fontSize: 14, color: COLORS.amberText },
});
