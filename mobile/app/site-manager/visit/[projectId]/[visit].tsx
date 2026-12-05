import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Image, Modal, Pressable, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import * as Crypto from "expo-crypto";
import { CameraView, useCameraPermissions } from "expo-camera";
import { Redirect, Stack, router, useLocalSearchParams } from "expo-router";

import { AppButton } from "@/components/app-button";
import { BlockedReasons } from "@/components/blocked-reasons";
import { FlowHeader } from "@/components/flow-header";
import { KeyboardScreen } from "@/components/screen";
import { StatusChip } from "@/components/status-chip";
import { COLORS, FONT, MIN_TAP } from "@/constants/expense-flow-colors";
import { fetchCrewSearch, type CrewMember, type VisitConfig } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { loadCheckinsToday, loadCrewFor, loadVisitConfig } from "@/lib/cached-api";
import { useLocale } from "@/lib/i18n-context";
import { SITE_STATUSES } from "@/lib/sync/checkin";
import { labelSyncItem, queueVisit } from "@/lib/sync/db";
import { plainError } from "@/lib/sync/messages";
import { useNetwork } from "@/lib/sync/network-context";
import { VISITS, manilaDay, visitProblems } from "@/lib/sync/site-visit";
import { copyPhotoToQueue, deleteQueuedPhoto } from "@/lib/sync/task-photo";
import {
  afterPhotoAdded, afterPhotoRemoved, buildVisitLines, buildVisitPayload, dayBefore, needsPhoto, newRow, parseHours,
  setPresent, tagInNewest, toggleTag,
} from "@/lib/sync/visit-form";

// One visit (A4): the crew sheet and the progress check-in in one go, saved on the phone first and sent through the
// offline queue. Hours only, never money. The camera is expo-camera (no gallery picker): every photo is taken now.
type Row = { workerId: string; present: boolean; regularHours: string; otHours: string; lateMinutes: string; photoIdx: number[] };
type Shot = { uri: string; takenAt: string };

const VISIT_KEY: Record<string, string> = { Morning: "sv.visit_morning", Midday: "sv.visit_midday", EndOfDay: "sv.visit_end_of_day", OT: "sv.visit_ot" };
const STATUS_KEY: Record<string, string> = { "On Track": "ci.status_on_track", Delayed: "ci.status_delayed", Blocked: "ci.status_blocked" };
const DEFAULT_CONFIG: VisitConfig = { photoLimit: 10, regularHours: 8, otCapHours: 4 };

export default function VisitScreen() {
  const { t } = useLocale();
  const session = getSession();
  const { isOnline, refreshPendingCount, syncNow } = useNetwork();
  const params = useLocalSearchParams<{ projectId: string; visit: string }>();
  const projectId = params.projectId;
  const visit = (VISITS as string[]).includes(params.visit) ? params.visit : null;

  const [config, setConfig] = useState<VisitConfig>(DEFAULT_CONFIG);
  const [projectName, setProjectName] = useState("");
  const [crew, setCrew] = useState<CrewMember[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [shots, setShots] = useState<Shot[]>([]);
  const [selected, setSelected] = useState(0);
  const [siteStatus, setSiteStatus] = useState<string | null>(null);
  const [summary, setSummary] = useState("");
  const [issues, setIssues] = useState("");
  const [needsPmAction, setNeedsPmAction] = useState(false);
  const [previousDay, setPreviousDay] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  // The camera: null = closed; "all" = a crew photo; a worker id = "their" photo (they get tagged in it).
  const [camera, setCamera] = useState<null | "all" | string>(null);
  const [search, setSearch] = useState("");
  const [found, setFound] = useState<CrewMember[]>([]);
  const [searchNote, setSearchNote] = useState<string | null>(null);

  useEffect(() => {
    if (!projectId || !visit || !getSession()) return;
    let live = true;
    (async () => {
      try {
        const [c, cfg, today] = await Promise.all([
          loadCrewFor(projectId), loadVisitConfig().catch(() => null), loadCheckinsToday().catch(() => null),
        ]);
        if (!live) return;
        const conf = cfg?.data ?? DEFAULT_CONFIG;
        setConfig(conf);
        setCrew(c.data.crew);
        setProjectName(today?.data.projects.find((p) => p.projectId === projectId)?.name ?? "");
        setRows(c.data.crew.map((w) => newRow(w.workerId, visit, { regularHours: conf.regularHours }) as Row));
      } catch (err) {
        if (live) setLoadError(plainError(err, t("sv.err_crew")));
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => { live = false; };
  }, [projectId, visit, t]);

  const nameOf = useMemo(() => new Map(crew.map((w) => [w.workerId, w])), [crew]);
  const photoCount = previousDay ? 0 : shots.length;
  const lines = useMemo(() => (visit ? buildVisitLines(visit, rows) : []), [visit, rows]);
  const problems = useMemo(
    () => visitProblems({ projectId: projectId ?? null, visit, lines, photoCount, photoLimit: config.photoLimit, checkin: { siteStatus, summary }, previousDay }, t),
    [projectId, visit, lines, photoCount, config.photoLimit, siteStatus, summary, previousDay, t]
  );
  const missingPhoto = new Set(previousDay ? [] : needsPhoto(rows));

  if (!session || session.user.role !== "Site Manager") return <Redirect href="/login" />;
  if (!projectId || !visit) return <Redirect href={"/site-manager/visits" as never} />;

  const isOt = visit === "OT";
  const edit = (id: string, change: Partial<Row>) => setRows((cur) => cur.map((r) => (r.workerId === id ? { ...r, ...change } : r)));

  function onShot(uri: string) {
    const shot = { uri, takenAt: new Date().toISOString() };
    const index = shots.length;
    setShots((cur) => [...cur, shot]);
    setSelected(index);
    setRows((cur) => {
      const next = afterPhotoAdded(cur, index);
      return typeof camera === "string" && camera !== "all" ? tagInNewest(next, camera, index + 1) : next;
    });
    setCamera(null);
  }

  function removeShot(index: number) {
    setShots((cur) => cur.filter((_, i) => i !== index));
    setRows((cur) => afterPhotoRemoved(cur, index));
    setSelected(0);
  }

  async function runSearch(text: string) {
    setSearch(text);
    setSearchNote(null);
    if (text.trim().length < 2) { setFound([]); return; }
    try {
      const r = await fetchCrewSearch(projectId, text.trim());
      setFound(r.results.filter((w) => !nameOf.has(w.workerId)) as unknown as CrewMember[]);
      if (r.results.length === 0) setSearchNote(t("sv.search_none"));
    } catch {
      setFound([]);
      setSearchNote(t(isOnline ? "sv.search_failed" : "sv.search_offline"));
    }
  }

  function addWorker(w: CrewMember) {
    setCrew((cur) => [...cur, w]);
    setRows((cur) => [...cur, setPresent([newRow(w.workerId, visit as string, { regularHours: config.regularHours }) as Row], w.workerId, true, previousDay ? 0 : shots.length)[0] as Row]);
    setSearch(""); setFound([]);
  }

  async function send() {
    if (!session || saving) return;
    setTried(true);
    if (problems.length > 0) return;
    setSaving(true);
    setSaveError(null);
    const copied: string[] = [];
    try {
      const kept = previousDay ? [] : shots;
      for (const s of kept) copied.push(await copyPhotoToQueue(s.uri));
      const now = new Date();
      const clientId = Crypto.randomUUID();
      const result = queueVisit({
        clientId, userId: session.user.id, projectId, visit: visit as string, workDate: previousDay ? dayBefore(manilaDay(now)) : manilaDay(now),
        capturedAt: now.toISOString(),
        payload: buildVisitPayload({ visit: visit as string, rows: previousDay ? rows.map((r) => ({ ...r, photoIdx: [] })) : rows, checkin: { siteStatus, summary, issues, needsPmAction }, photoTimes: kept.map((s) => s.takenAt) }),
        photoPaths: copied,
      });
      if (!result.queued) {
        for (const p of copied) await deleteQueuedPhoto(p);
        setSaveError(result.message ?? t("sv.err_save"));
        return;
      }
      labelSyncItem({ itemId: clientId, userId: session.user.id, kind: "site_visit", title: t(VISIT_KEY[visit as string]), project: projectName || null });
      for (const p of result.replacedPhotoPaths ?? []) await deleteQueuedPhoto(p);
      refreshPendingCount();
      if (isOnline) syncNow();
      Alert.alert(t(isOnline ? "sv.saved_title" : "sv.saved_phone_title"), t(isOnline ? "sv.saved_body" : "sv.saved_phone_body"), [
        { text: t("ci.ok"), onPress: () => router.replace("/site-manager/visits" as never) },
      ]);
    } catch (err) {
      for (const p of copied) await deleteQueuedPhoto(p);
      setSaveError(plainError(err, t("sv.err_save")));
    } finally {
      setSaving(false);
    }
  }

  const presentCount = rows.filter((r) => r.present).length;

  return (
    <KeyboardScreen
      background={COLORS.bgWarm}
      header={<FlowHeader variant="bar" title={t(VISIT_KEY[visit])} caption={projectName || undefined} fallback="/site-manager/visits" />}
      contentContainerStyle={styles.content}
      footer={
        <View style={styles.footer}>
          {tried ? <BlockedReasons reasons={problems} /> : null}
          {saveError ? <Text style={styles.error}>{saveError}</Text> : null}
          <AppButton label={t("sv.send")} onPress={send} loading={saving} disabled={saving || (tried && problems.length > 0)} />
        </View>
      }
    >
      <Stack.Screen options={{ headerShown: false }} />
      {loading ? <ActivityIndicator color={COLORS.primary} style={{ marginTop: 40 }} /> : loadError ? (
        <View style={styles.card}><Text style={styles.error}>{loadError}</Text></View>
      ) : (
        <>
          {!isOnline ? <Text style={styles.offline}>{t("sv.offline_note")}</Text> : null}

          {isOt ? (
            <View style={styles.rowBetween}>
              <View style={{ flex: 1 }}>
                <Text style={styles.label}>{t("sv.yesterday")}</Text>
                <Text style={styles.hint}>{t("sv.yesterday_hint")}</Text>
              </View>
              <Switch value={previousDay} onValueChange={setPreviousDay} accessibilityLabel={t("sv.yesterday")} />
            </View>
          ) : (
            <View style={styles.card}>
              <Text style={styles.label}>{t("sv.site_status")}</Text>
              <View style={styles.chipRow}>
                {SITE_STATUSES.map((s: string) => (
                  <Pressable key={s} onPress={() => setSiteStatus(s)} style={[styles.chip, siteStatus === s && styles.chipOn]} accessibilityRole="button" accessibilityState={{ selected: siteStatus === s }}>
                    <Text style={[styles.chipText, siteStatus === s && styles.chipTextOn]}>{t(STATUS_KEY[s])}</Text>
                  </Pressable>
                ))}
              </View>
              <Text style={styles.label}>{t("sv.summary")}</Text>
              <TextInput style={[styles.input, styles.multi]} value={summary} onChangeText={setSummary} multiline maxLength={1000} placeholder={t("sv.summary_ph")} placeholderTextColor={COLORS.muted} />
              <Text style={styles.label}>{t("sv.issues")}</Text>
              <TextInput style={[styles.input, styles.multi]} value={issues} onChangeText={setIssues} multiline maxLength={1000} />
              <View style={styles.rowBetween}>
                <Text style={[styles.label, { flex: 1 }]}>{t("sv.needs_pm")}</Text>
                <Switch value={needsPmAction} onValueChange={setNeedsPmAction} accessibilityLabel={t("sv.needs_pm")} />
              </View>
            </View>
          )}

          {!previousDay ? (
            <View style={styles.card}>
              <View style={styles.rowBetween}>
                <Text style={styles.label}>{t("sv.photos")}</Text>
                <Text style={styles.hint}>{t("sv.photo_count", { count: String(shots.length), max: String(config.photoLimit) })}</Text>
              </View>
              <View style={styles.thumbs}>
                {shots.map((s, i) => (
                  <Pressable key={s.takenAt} onPress={() => setSelected(i)} style={[styles.thumb, selected === i && styles.thumbOn]} accessibilityRole="button" accessibilityLabel={t("sv.photo_n", { n: String(i + 1) })} accessibilityState={{ selected: selected === i }}>
                    <Image source={{ uri: s.uri }} style={styles.thumbImg} />
                    <Text style={styles.thumbNum}>{i + 1}</Text>
                    <Pressable onPress={() => removeShot(i)} hitSlop={8} style={styles.thumbX} accessibilityRole="button" accessibilityLabel={t("sv.remove_photo", { n: String(i + 1) })}>
                      <Text style={styles.thumbXText}>×</Text>
                    </Pressable>
                  </Pressable>
                ))}
              </View>
              <AppButton label={t("sv.take_photo")} variant="secondary" disabled={shots.length >= config.photoLimit} onPress={() => setCamera("all")} />
              {shots.length > 0 ? <Text style={styles.hint}>{t("sv.tag_hint", { n: String(selected + 1) })}</Text> : null}
            </View>
          ) : null}

          <View style={styles.card}>
            <View style={styles.rowBetween}>
              <Text style={styles.label}>{t(isOt ? "sv.ot_crew" : "sv.crew")}</Text>
              <Text style={styles.hint}>{t("sv.present_count", { count: String(presentCount) })}</Text>
            </View>
            {crew.length === 0 ? <Text style={styles.hint}>{t("sv.crew_empty")}</Text> : null}
            {rows.map((r) => {
              const w = nameOf.get(r.workerId);
              if (!w) return null;
              const inSelected = r.photoIdx.includes(selected);
              return (
                <View key={r.workerId} style={styles.worker}>
                  <View style={styles.rowBetween}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.workerName}>{w.nickname ? `${w.fullName} (${w.nickname})` : w.fullName}</Text>
                      {w.source !== "assigned" ? <StatusChip label={t("sv.not_assigned_here")} tone="amber" /> : null}
                    </View>
                    <Switch value={r.present} onValueChange={(v) => setRows((cur) => setPresent(cur, r.workerId, v, photoCount))} accessibilityLabel={t(isOt ? "sv.worked_ot" : "sv.present")} />
                  </View>
                  {r.present && visit === "EndOfDay" ? (
                    <View style={styles.hoursRow}>
                      <NumberBox label={t("sv.hours")} value={r.regularHours} onChange={(v) => edit(r.workerId, { regularHours: v })} bad={tried && parseHours(r.regularHours) === null} />
                      <NumberBox label={t("sv.late_min")} value={r.lateMinutes} onChange={(v) => edit(r.workerId, { lateMinutes: v })} />
                    </View>
                  ) : null}
                  {r.present && isOt ? (
                    <View style={styles.hoursRow}>
                      <NumberBox label={t("sv.ot_hours")} value={r.otHours} onChange={(v) => edit(r.workerId, { otHours: v })} bad={tried && parseHours(r.otHours) === null} />
                    </View>
                  ) : null}
                  {r.present && !previousDay && shots.length > 0 ? (
                    <Pressable onPress={() => setRows((cur) => toggleTag(cur, r.workerId, selected))} style={[styles.tag, inSelected && styles.tagOn]} accessibilityRole="checkbox" accessibilityState={{ checked: inSelected }}>
                      <Text style={[styles.tagText, inSelected && styles.tagTextOn]}>{inSelected ? "✓ " : ""}{t("sv.in_photo", { n: String(selected + 1) })}</Text>
                    </Pressable>
                  ) : null}
                  {missingPhoto.has(r.workerId) ? (
                    <View style={styles.needs}>
                      <Text style={styles.needsText}>{t("sv.needs_photo")}</Text>
                      <AppButton label={t("sv.take_their_photo")} variant="secondary" fit onPress={() => setCamera(r.workerId)} />
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>

          <View style={styles.card}>
            <Text style={styles.label}>{t("sv.add_other")}</Text>
            <TextInput style={styles.input} value={search} onChangeText={runSearch} placeholder={t("sv.search_ph")} placeholderTextColor={COLORS.muted} autoCapitalize="none" accessibilityLabel={t("sv.add_other")} />
            {searchNote ? <Text style={styles.hint}>{searchNote}</Text> : null}
            {found.map((w) => (
              <Pressable key={w.workerId} onPress={() => addWorker(w)} style={styles.found} accessibilityRole="button">
                <Text style={styles.workerName}>{w.nickname ? `${w.fullName} (${w.nickname})` : w.fullName}</Text>
                <Text style={styles.hint}>{w.workerCode ?? ""}</Text>
              </Pressable>
            ))}
          </View>
        </>
      )}
      <CameraSheet open={camera !== null} onClose={() => setCamera(null)} onShot={onShot} />
    </KeyboardScreen>
  );
}

function NumberBox({ label, value, onChange, bad }: { label: string; value: string; onChange: (v: string) => void; bad?: boolean }) {
  return (
    <View style={{ flex: 1 }}>
      <Text style={styles.hint}>{label}</Text>
      <TextInput style={[styles.input, styles.num, bad && styles.bad]} value={value} onChangeText={onChange} keyboardType="decimal-pad" inputMode="decimal" selectTextOnFocus maxLength={5} accessibilityLabel={label} />
    </View>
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
      const photo = await ref.current.takePictureAsync({ quality: 0.7 });
      if (photo?.uri) onShot(photo.uri);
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
  content: { padding: 16, gap: 14, paddingBottom: 24 },
  card: { backgroundColor: COLORS.card, borderRadius: 14, borderWidth: 1, borderColor: COLORS.border, padding: 14, gap: 10 },
  label: { fontFamily: FONT.bold, fontSize: 15, color: COLORS.heading },
  hint: { fontFamily: FONT.regular, fontSize: 13, color: COLORS.muted },
  error: { fontFamily: FONT.medium, fontSize: 14, color: COLORS.errorText },
  offline: { fontFamily: FONT.medium, fontSize: 13, color: COLORS.amberText, backgroundColor: COLORS.amberBannerFill, padding: 10, borderRadius: 10 },
  rowBetween: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { minHeight: MIN_TAP, paddingHorizontal: 14, justifyContent: "center", borderRadius: 12, borderWidth: 1, borderColor: COLORS.inputBorder, backgroundColor: COLORS.card },
  chipOn: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  chipText: { fontFamily: FONT.semibold, fontSize: 15, color: COLORS.heading },
  chipTextOn: { color: "#FFFFFF" },
  input: { minHeight: MIN_TAP + 4, borderWidth: 1, borderColor: COLORS.inputBorder, borderRadius: 12, paddingHorizontal: 12, fontFamily: FONT.regular, fontSize: 16, color: COLORS.heading, backgroundColor: COLORS.card },
  multi: { minHeight: 80, paddingTop: 10, textAlignVertical: "top" },
  num: { textAlign: "center", fontFamily: FONT.bold, fontSize: 18 },
  bad: { borderColor: COLORS.errorText, borderWidth: 1.5 },
  thumbs: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  thumb: { width: 72, height: 72, borderRadius: 10, overflow: "hidden", borderWidth: 2, borderColor: "transparent" },
  thumbOn: { borderColor: COLORS.primary },
  thumbImg: { width: "100%", height: "100%" },
  thumbNum: { position: "absolute", left: 4, bottom: 2, color: "#FFFFFF", fontFamily: FONT.bold, fontSize: 13, textShadowColor: "#000", textShadowRadius: 3 },
  thumbX: { position: "absolute", right: 2, top: 2, width: 22, height: 22, borderRadius: 11, backgroundColor: "rgba(0,0,0,0.6)", alignItems: "center", justifyContent: "center" },
  thumbXText: { color: "#FFFFFF", fontFamily: FONT.bold, fontSize: 15, lineHeight: 18 },
  worker: { gap: 8, paddingTop: 10, borderTopWidth: 1, borderTopColor: COLORS.border },
  workerName: { fontFamily: FONT.semibold, fontSize: 16, color: COLORS.heading },
  hoursRow: { flexDirection: "row", gap: 10 },
  tag: { alignSelf: "flex-start", minHeight: MIN_TAP, paddingHorizontal: 14, justifyContent: "center", borderRadius: 999, borderWidth: 1, borderColor: COLORS.inputBorder },
  tagOn: { backgroundColor: COLORS.successBg, borderColor: COLORS.success },
  tagText: { fontFamily: FONT.semibold, fontSize: 14, color: COLORS.muted },
  tagTextOn: { color: COLORS.success },
  needs: { gap: 6, padding: 10, borderRadius: 10, backgroundColor: COLORS.amberBannerFill },
  needsText: { fontFamily: FONT.bold, fontSize: 14, color: COLORS.amberBannerText },
  found: { minHeight: MIN_TAP + 4, justifyContent: "center", borderTopWidth: 1, borderTopColor: COLORS.border },
  footer: { padding: 16, paddingTop: 8, gap: 8, backgroundColor: COLORS.bgWarm },
  camWrap: { flex: 1, backgroundColor: "#000" },
  camDenied: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  camBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: 20, paddingBottom: 36, backgroundColor: "#000" },
  camClose: { width: 90, minHeight: MIN_TAP, justifyContent: "center" },
  camText: { color: "#FFFFFF", fontFamily: FONT.semibold, fontSize: 16, textAlign: "center" },
  shutter: { width: 74, height: 74, borderRadius: 37, backgroundColor: "#FFFFFF", borderWidth: 5, borderColor: "#BBBBBB" },
});
