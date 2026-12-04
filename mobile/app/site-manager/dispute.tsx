import { useEffect, useRef, useState, useCallback } from "react";
import { Alert, Image, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import * as Crypto from "expo-crypto";
import { CameraView, useCameraPermissions } from "expo-camera";
import { Redirect, router, useLocalSearchParams, type Href } from "expo-router";

import { AppButton } from "@/components/app-button";
import { MainHeader } from "@/components/main-header";
import { Screen } from "@/components/screen";
import { COLORS, FONT, MIN_TAP } from "@/constants/expense-flow-colors";
import { getSession } from "@/lib/auth";
import { useLocale } from "@/lib/i18n-context";
import { DISPUTE_TYPES, HOURS_TYPES, disputeProblems } from "@/lib/sync/dispute";
import { labelSyncItem, queueDispute } from "@/lib/sync/db";
import { plainError } from "@/lib/sync/messages";
import { useNetwork } from "@/lib/sync/network-context";
import { manilaDay } from "@/lib/sync/site-visit";
import { copyPhotoToQueue, deleteQueuedPhoto } from "@/lib/sync/task-photo";

// File a dispute for one worker (D2): from Crew (pick the day) or from a Visits history line (day and type prefilled).
// Saved on the phone first and sent through the offline queue; the client id makes a resend safe. No amounts: pay and
// cash advance claims are written in words. The photo is optional and taken now with the in-app camera.
const VALUE_KEY: Record<string, string> = { Attendance: "dsp.value_hours", Overtime: "dsp.value_ot", Late: "dsp.value_late" };

function lastDays(count: number) {
  const out: string[] = [];
  const base = Date.parse(`${manilaDay()}T00:00:00Z`);
  for (let i = 0; i < count; i += 1) out.push(new Date(base - i * 86400000).toISOString().slice(0, 10));
  return out;
}

export default function DisputeScreen() {
  const { t } = useLocale();
  const session = getSession();
  const { isOnline, refreshPendingCount, syncNow } = useNetwork();
  const params = useLocalSearchParams<{ workerId: string; projectId?: string; name?: string; type?: string; workDate?: string; value?: string }>();
  const [type, setType] = useState<string | null>(params.type && DISPUTE_TYPES.includes(params.type) ? params.type : null);
  const [workDate, setWorkDate] = useState<string | null>(params.workDate ?? null);
  const [value, setValue] = useState(params.value ?? "");
  const [claim, setClaim] = useState("");
  const [note, setNote] = useState("");
  const [photo, setPhoto] = useState<string | null>(null);
  const [camera, setCamera] = useState(false);
  const [saving, setSaving] = useState(false);
  const [tried, setTried] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const days = lastDays(8);

  if (!session || session.user.role !== "Site Manager") return <Redirect href="/login" />;
  const problems = disputeProblems({ workerId: params.workerId ?? null, type, workDate, value, claim }, t);
  const isHours = type !== null && HOURS_TYPES.includes(type);

  async function send() {
    setTried(true);
    if (problems.length > 0 || !type || !session) return;
    setSaving(true);
    setSaveError(null);
    let copied: string | null = null;
    try {
      if (photo) copied = await copyPhotoToQueue(photo);
      const clientId = Crypto.randomUUID();
      const result = queueDispute({
        clientId, userId: session.user.id, workerId: params.workerId, type, workDate: isHours ? workDate : null,
        payload: { workerId: params.workerId, type, workDate: isHours ? workDate : null, projectId: params.projectId, value: isHours ? value : "", claim, note },
        photoPath: copied,
      });
      if (!result.queued) {
        if (copied) await deleteQueuedPhoto(copied);
        setSaveError(result.message ?? t("dsp.err_send"));
        return;
      }
      labelSyncItem({ itemId: clientId, userId: session.user.id, kind: "dispute", title: t(`dsp.type.${type}`), project: params.name ?? null });
      if (result.replacedPhotoPath) await deleteQueuedPhoto(result.replacedPhotoPath);
      refreshPendingCount();
      if (isOnline) syncNow();
      Alert.alert(t(isOnline ? "dsp.sent" : "dsp.saved_offline"), undefined, [
        { text: t("ci.ok"), onPress: () => router.replace("/site-manager/visits?tab=disputes" as Href) },
      ]);
    } catch (err) {
      if (copied) await deleteQueuedPhoto(copied);
      setSaveError(plainError(err, t("dsp.err_send")));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Screen background={COLORS.bgWarm} header={<MainHeader title={t("dsp.file_title")} />}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Text style={styles.who}>{t("dsp.file_for", { name: params.name ?? "" })}</Text>

          <Text style={styles.label}>{t("dsp.type")}</Text>
          <View style={styles.chipRow}>
            {DISPUTE_TYPES.map((k) => (
              <Pressable key={k} onPress={() => setType(k)} style={[styles.chip, type === k && styles.chipOn]} accessibilityRole="button" accessibilityState={{ selected: type === k }}>
                <Text style={[styles.chipText, type === k && styles.chipTextOn]}>{t(`dsp.type.${k}`)}</Text>
              </Pressable>
            ))}
          </View>

          {isHours ? (
            <>
              <Text style={styles.label}>{t("dsp.day")}</Text>
              <View style={styles.chipRow}>
                {days.map((d) => (
                  <Pressable key={d} onPress={() => setWorkDate(d)} style={[styles.chip, workDate === d && styles.chipOn]} accessibilityRole="button" accessibilityState={{ selected: workDate === d }}>
                    <Text style={[styles.chipText, workDate === d && styles.chipTextOn]}>{d.slice(5)}</Text>
                  </Pressable>
                ))}
              </View>
              <Text style={styles.label}>{t(VALUE_KEY[type as string])}</Text>
              <TextInput style={styles.input} value={value} onChangeText={setValue} keyboardType="decimal-pad" inputMode="decimal" maxLength={5} accessibilityLabel={t(VALUE_KEY[type as string])} />
            </>
          ) : null}

          <TextInput style={[styles.input, styles.multi]} value={claim} onChangeText={setClaim} multiline maxLength={1000} placeholder={t("dsp.claim_ph")} placeholderTextColor={COLORS.muted} accessibilityLabel={t("dsp.claim_ph")} />
          <TextInput style={[styles.input, styles.multi]} value={note} onChangeText={setNote} multiline maxLength={1000} placeholder={t("dsp.note")} placeholderTextColor={COLORS.muted} accessibilityLabel={t("dsp.note")} />

          {photo ? <Image source={{ uri: photo }} style={styles.thumb} accessibilityIgnoresInvertColors /> : null}
          <AppButton label={t(photo ? "dsp.photo_retake" : "dsp.photo_add")} variant="secondary" onPress={() => setCamera(true)} />

          {tried ? problems.map((p) => <Text key={p} style={styles.error}>{p}</Text>) : null}
          {saveError ? <Text style={styles.error}>{saveError}</Text> : null}
          {!isOnline ? <Text style={styles.offline}>{t("dsp.saved_offline")}</Text> : null}
          <AppButton label={t("dsp.send")} loading={saving} disabled={saving} onPress={send} />
        </ScrollView>
      </KeyboardAvoidingView>
      <CameraSheet open={camera} onClose={() => setCamera(false)} onShot={(uri) => { setPhoto(uri); setCamera(false); }} />
    </Screen>
  );
}

// Full-screen camera. Only the camera: there is deliberately no way to pick a picture from the gallery.
function CameraSheet({ open, onClose, onShot }: { open: boolean; onClose: () => void; onShot: (uri: string) => void }) {
  const { t } = useLocale();
  const [permission, requestPermission] = useCameraPermissions();
  const ref = useRef<CameraView>(null);
  const [ready, setReady] = useState(false);
  const busy = useRef(false);
  useEffect(() => { if (open && permission && !permission.granted && permission.canAskAgain) requestPermission(); }, [open, permission, requestPermission]);
  const snap = useCallback(async () => {
    if (busy.current || !ref.current) return;
    busy.current = true;
    try {
      const shot = await ref.current.takePictureAsync({ quality: 0.7 });
      if (shot?.uri) onShot(shot.uri);
    } catch {
      Alert.alert(t("sv.camera_failed"));
    } finally {
      busy.current = false;
    }
  }, [onShot, t]);
  return (
    <Modal visible={open} animationType="slide" onRequestClose={onClose}>
      <View style={styles.camWrap}>
        {permission?.granted ? (
          <CameraView ref={ref} style={{ flex: 1 }} facing="back" onCameraReady={() => setReady(true)} />
        ) : (
          <View style={styles.camDenied}><Text style={styles.camText}>{t("ci.camera_body")}</Text></View>
        )}
        <View style={styles.camBar}>
          <Pressable onPress={onClose} style={styles.camClose} accessibilityRole="button"><Text style={styles.camText}>{t("sv.cancel")}</Text></Pressable>
          <Pressable onPress={snap} disabled={!ready || !permission?.granted} style={[styles.shutter, (!ready || !permission?.granted) && { opacity: 0.4 }]} accessibilityRole="button" accessibilityLabel={t("sv.take_photo")} />
          <View style={styles.camClose} />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, paddingBottom: 32 },
  who: { fontFamily: FONT.bold, fontSize: 20, color: COLORS.heading },
  label: { fontFamily: FONT.medium, fontSize: 15, color: COLORS.heading, marginTop: 6 },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { minHeight: MIN_TAP, paddingHorizontal: 14, justifyContent: "center", borderRadius: 12, borderWidth: 1, borderColor: COLORS.inputBorder, backgroundColor: COLORS.card },
  chipOn: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  chipText: { fontFamily: FONT.semibold, fontSize: 15, color: COLORS.heading },
  chipTextOn: { color: "#FFFFFF" },
  input: { minHeight: MIN_TAP + 4, borderWidth: 1, borderColor: COLORS.inputBorder, borderRadius: 12, paddingHorizontal: 12, fontFamily: FONT.regular, fontSize: 16, color: COLORS.heading, backgroundColor: COLORS.card },
  multi: { minHeight: 80, paddingTop: 10, textAlignVertical: "top" },
  thumb: { width: 120, height: 120, borderRadius: 10 },
  error: { fontFamily: FONT.medium, fontSize: 14, color: COLORS.errorText },
  offline: { fontFamily: FONT.medium, fontSize: 13, color: COLORS.amberText, backgroundColor: COLORS.amberBannerFill, padding: 10, borderRadius: 10 },
  camWrap: { flex: 1, backgroundColor: "#000" },
  camDenied: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  camBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: 20 },
  camClose: { minWidth: 80, minHeight: MIN_TAP, justifyContent: "center" },
  camText: { fontFamily: FONT.semibold, fontSize: 16, color: "#FFFFFF" },
  shutter: { width: 72, height: 72, borderRadius: 36, backgroundColor: "#FFFFFF", borderWidth: 4, borderColor: "#BBBBBB" },
});
