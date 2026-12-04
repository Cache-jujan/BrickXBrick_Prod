import { useCallback, useState } from "react";
import { Alert, StyleSheet, Text, TextInput, View } from "react-native";
import { useFocusEffect } from "expo-router";

import { AppButton } from "@/components/app-button";
import { COLORS, FONT } from "@/constants/expense-flow-colors";
import { approveAdvance, fetchPendingAdvances, rejectAdvance, type AdvanceRow } from "@/lib/api";
import { normalizeAmount, waitingAdvances } from "@/lib/cash-advance";
import { useLocale } from "@/lib/i18n-context";
import { peso } from "@/lib/peso-text";
import { plainError } from "@/lib/sync/messages";

// Cash advance requests waiting for this Project Manager (their projects) or the General Manager (everyone, office staff
// included), on the Approvals tab (CA2). Approve with an amount (lower is fine) and an optional installment, or reject with a
// reason. HR has no list here: they release the cash on the web.
export function AdvanceApprovals({ onChanged }: { onChanged?: () => void }) {
  const { t } = useLocale();
  const [rows, setRows] = useState<AdvanceRow[]>([]);
  const [open, setOpen] = useState<{ id: string; mode: "approve" | "reject" } | null>(null);
  const [amount, setAmount] = useState("");
  const [installment, setInstallment] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setRows(waitingAdvances(await fetchPendingAdvances()));
    } catch {
      setRows([]); // the pay runs above carry the error state; this list just stays empty
    }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  function start(r: AdvanceRow, mode: "approve" | "reject") {
    setOpen({ id: r.caId, mode });
    setAmount(r.requested);
    setInstallment("");
    setReason("");
  }

  async function act(id: string, run: () => Promise<unknown>) {
    setBusy(id);
    try {
      await run();
      setOpen(null);
      await load();
      onChanged?.();
    } catch (err) {
      Alert.alert(t("ca.err_save"), plainError(err, t("ca.err_save")));
    } finally {
      setBusy(null);
    }
  }

  if (rows.length === 0) return null;
  return (
    <>
      <Text style={styles.heading}>{t("cam.pending_heading")}</Text>
      {rows.map((r) => (
        <View key={r.caId} style={styles.card}>
          <Text style={styles.title}>{r.fullName}</Text>
          <Text style={styles.amount}>{peso(r.requested)}</Text>
          <Text style={styles.sub}>{[r.projectName || t("ca.office"), r.requestedByName].filter(Boolean).join(" · ")}</Text>
          {r.note ? <Text style={styles.sub}>{r.note}</Text> : null}
          <Text style={styles.sub}>{t("cam.owes", { amount: peso(r.balance ?? "0") })}</Text>
          {open?.id !== r.caId ? (
            <View style={styles.actions}>
              <AppButton label={t("ca.approve")} disabled={busy !== null} onPress={() => start(r, "approve")} />
              <AppButton label={t("ca.reject")} variant="destructive" disabled={busy !== null} onPress={() => start(r, "reject")} />
            </View>
          ) : null}
          {open?.id === r.caId && open.mode === "approve" ? (
            <View style={{ gap: 8 }}>
              <Text style={styles.label}>{t("ca.amount")}</Text>
              <TextInput style={styles.input} value={amount} onChangeText={setAmount} keyboardType="decimal-pad" accessibilityLabel={t("ca.amount")} />
              <Text style={styles.label}>{t("ca.installment")}</Text>
              <TextInput style={styles.input} value={installment} onChangeText={setInstallment} keyboardType="decimal-pad" placeholder={t("ca.installment_ph")} placeholderTextColor={COLORS.muted} accessibilityLabel={t("ca.installment")} />
              <AppButton
                label={t("ca.approve")} loading={busy === r.caId}
                disabled={busy !== null || normalizeAmount(amount) === null || (installment.trim() !== "" && normalizeAmount(installment) === null)}
                onPress={() => act(r.caId, () => approveAdvance(r.caId, { amount: normalizeAmount(amount) as string, installment: installment.trim() === "" ? undefined : (normalizeAmount(installment) as string) }))}
              />
              <AppButton label={t("sv.cancel")} variant="secondary" onPress={() => setOpen(null)} />
            </View>
          ) : null}
          {open?.id === r.caId && open.mode === "reject" ? (
            <View style={{ gap: 8 }}>
              <Text style={styles.label}>{t("ca.reject_label")}</Text>
              <TextInput style={[styles.input, styles.multiline]} value={reason} onChangeText={setReason} multiline maxLength={500} accessibilityLabel={t("ca.reject_label")} />
              <AppButton label={t("ca.reject")} variant="destructive" loading={busy === r.caId} disabled={busy !== null || !reason.trim()} onPress={() => act(r.caId, () => rejectAdvance(r.caId, reason.trim()))} />
              <AppButton label={t("sv.cancel")} variant="secondary" onPress={() => setOpen(null)} />
            </View>
          ) : null}
        </View>
      ))}
    </>
  );
}

const styles = StyleSheet.create({
  heading: { fontFamily: FONT.bold, fontSize: 18, color: COLORS.heading, marginTop: 8 },
  card: { backgroundColor: COLORS.card, borderRadius: 14, borderWidth: 1, borderColor: COLORS.border, padding: 14, gap: 6 },
  title: { fontFamily: FONT.bold, fontSize: 17, color: COLORS.heading },
  amount: { fontFamily: FONT.bold, fontSize: 24, color: COLORS.heading },
  sub: { fontFamily: FONT.regular, fontSize: 14, color: COLORS.muted },
  actions: { gap: 8, marginTop: 8 },
  label: { fontFamily: FONT.medium, fontSize: 15, color: COLORS.heading },
  input: { minHeight: 48, borderWidth: 1, borderColor: COLORS.inputBorder, borderRadius: 12, paddingHorizontal: 12, fontFamily: FONT.regular, fontSize: 16, color: COLORS.heading, backgroundColor: COLORS.card },
  multiline: { minHeight: 80, paddingTop: 12, textAlignVertical: "top" },
});
