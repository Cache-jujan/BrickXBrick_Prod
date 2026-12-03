import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Redirect, router, useLocalSearchParams } from "expo-router";
import MaterialIcons from "@expo/vector-icons/MaterialIcons";

import { FlowHeader } from "@/components/flow-header";
import { API_URL, authHeaders } from "@/constants/api";
import { COLORS, FONT } from "@/constants/expense-flow-colors";
import { getSession, homeRouteFor, logout, setTermsAccepted } from "@/lib/auth";
import { loadLegalDocs } from "@/lib/cached-api";
import { savedAtLabel } from "@/lib/sync/offline-cache";
import { plainError } from "@/lib/sync/messages";
import { useLocale } from "@/lib/i18n-context";

type Section = { heading: string; paragraphs?: string[]; bullets?: string[] };
type LegalDoc = { id: string; title: string; sections: Section[] };
type Highlight = { id: string; icon: string; title: string; text: string };
type Review = { draft: boolean; pending: string[] };
type LegalData = { version: string; effectiveDate: string; review?: Review; highlights?: Highlight[]; documents: LegalDoc[] };

// Warm accents that match the web version of this screen.
const TINT_INK = COLORS.primaryTintText;
const PAGE_BG = COLORS.bg;
const DANGER = COLORS.errorText;

const HIGHLIGHT_ICONS: Record<string, keyof typeof MaterialIcons.glyphMap> = {
  account: "lock-outline",
  records: "fact-check",
  data: "storage",
  rights: "verified-user",
};

// "3. Your account" -> { num: "3", label: "Your account" }
function splitHeading(heading: string) {
  const m = /^(\d+)\.\s*(.*)$/.exec(heading);
  return m ? { num: m[1], label: m[2] } : { num: "", label: heading };
}

// Terms of Use + Privacy Notice (Data Privacy Act, RA 10173).
//   /terms?accept=1  shown right after sign-in until the current version is
//                    accepted; no back button, the app can't be used until then
//   /terms           read-only, opened from Settings or the login screen
// The text comes from the backend (GET /api/legal), the same as on the web.
//
// How agreeing works (same as the web: one straight scroll):
//   - Both documents are shown one after the other.
//   - Right under each document is its own checkbox, so the user ticks it
//     as they reach it.
//   - "Agree and continue" works once every box is ticked. Pressing it early
//     scrolls to the first box still unticked and highlights it.
// The acceptance is saved on the server, so this only comes back when the
// terms version changes.
export default function TermsScreen() {
  const { t, formatDate, intlLocale } = useLocale();
  const { accept } = useLocalSearchParams<{ accept?: string }>();
  const mustAccept = accept === "1";
  const session = getSession();

  const [data, setData] = useState<LegalData | null>(null);
  const [loadError, setLoadError] = useState("");
  // Set when the text on screen is the copy saved on this phone.
  const [savedAt, setSavedAt] = useState<string | null>(null);
  // One box at the bottom covers both documents.
  const [agreed, setAgreed] = useState(false);
  // Highlights the box after pressing "Agree" before ticking it
  const [pulse, setPulse] = useState(false);
  const pulseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const scrollRef = useRef<ScrollView>(null);
  // Where each document's card sits, for the "jump to" links (from onLayout).
  const cardY = useRef<Record<string, number>>({});

  const load = useCallback(async () => {
    setLoadError("");
    try {
      const result = await loadLegalDocs<LegalData>(async () => {
        const res = await fetch(`${API_URL}/api/legal`);
        if (!res.ok) throw new Error(`Failed to load the terms (${res.status})`);
        return (await res.json()) as LegalData;
      });
      setData(result.data);
      setSavedAt(result.fromCache ? result.savedAt : null);
    } catch {
      setLoadError(t("legal.load_error_net"));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the load callback must stay stable; a language change must not refetch
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(
    () => () => {
      if (pulseTimer.current) clearTimeout(pulseTimer.current);
    },
    []
  );

  // Agreeing needs a signed-in user; just reading (from the login screen) doesn't.
  if (mustAccept && !session) return <Redirect href="/login" />;

  const docs = data?.documents ?? [];
  const firstName = session?.user.name?.split(" ")[0];
  const allAgreed = docs.length > 0 && agreed;

  // "Agree and continue" before the box is ticked: the box is right above the
  // button, so just draw the eye to it.
  function handleAcceptPress() {
    if (busy || !data) return;
    if (!agreed) {
      setPulse(true);
      if (pulseTimer.current) clearTimeout(pulseTimer.current);
      pulseTimer.current = setTimeout(() => setPulse(false), 1600);
      return;
    }
    handleAccept();
  }

  function jumpTo(id: string) {
    scrollRef.current?.scrollTo({ y: Math.max(0, (cardY.current[id] ?? 0) - 12), animated: true });
  }

  async function handleAccept() {
    if (!allAgreed || !data || !session) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`${API_URL}/api/legal/accept`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ version: data.version }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.status === 409) {
        // The terms changed while this screen was open: show the new version.
        setAgreed(false);
        await load();
        throw new Error(body.error || t("legal.err_updated"));
      }
      if (!res.ok) throw new Error(body.error || t("legal.accept_error"));
      setTermsAccepted(data.version);
      router.replace(homeRouteFor(session.user.role));
    } catch (err) {
      setError(plainError(err, t("legal.accept_error"), t));
    } finally {
      setBusy(false);
    }
  }

  function handleSignOut() {
    logout();
    router.replace("/login");
  }

  return (
    <SafeAreaView style={styles.safeArea} edges={["top", "left", "right", ...(mustAccept ? [] : (["bottom"] as const))]}>
      <FlowHeader
        title={mustAccept ? t("legal.before_continue") : t("account.terms_privacy")}
        caption={mustAccept ? t("legal.eyebrow") : undefined}
        hideBack={mustAccept}
      />

      <ScrollView ref={scrollRef} contentContainerStyle={styles.content}>
        <View style={styles.hero}>
          {mustAccept && firstName ? <Text style={styles.eyebrow}>{t("legal.welcome_upper", { name: firstName.toUpperCase() })}</Text> : null}
          <Text style={styles.heroTitle}>{mustAccept ? t("legal.title") : t("account.terms_privacy")}</Text>
          <Text style={styles.lede}>
            {mustAccept
              ? "JJC-R holds company records and your personal data, so we need your agreement first. Read the documents below, then agree at the bottom of the screen. You'll only be asked again if the terms change."
              : "How JJC-R may be used, and how your personal data is handled under the Data Privacy Act (RA 10173)."}
          </Text>
          {data ? (
            <View style={styles.metaRow}>
              <View style={styles.chip}>
                <Text style={styles.chipText}>{t("legal.version", { version: data.version })}</Text>
              </View>
              <Text style={styles.meta}>{t("legal.effective", { date: formatDate(`${data.effectiveDate}T00:00:00`, { year: "numeric", month: "long", day: "numeric" }) })}</Text>
            </View>
          ) : null}
          {mustAccept && docs.length > 1 ? (
            <View style={styles.jumpRow}>
              {docs.map((d) => (
                <Pressable key={d.id} onPress={() => jumpTo(d.id)} style={styles.jumpChip} accessibilityRole="button">
                  <MaterialIcons name="arrow-downward" size={14} color={COLORS.primary} />
                  <Text style={styles.jumpText}>{d.title}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
        </View>

        {savedAt ? (
          <Text style={styles.savedNote}>{t("legal.offline_saved", { when: savedAtLabel(savedAt, new Date(), t, intlLocale) })}</Text>
        ) : null}

        {loadError ? (
          <View style={styles.errorCard}>
            <Text style={styles.error}>{loadError}</Text>
            <Pressable onPress={load} style={styles.secondaryButton} accessibilityRole="button">
              <Text style={styles.secondaryText}>{t("common.try_again")}</Text>
            </Pressable>
          </View>
        ) : null}

        {!data && !loadError ? <ActivityIndicator color={COLORS.primary} style={styles.loading} /> : null}

        {data ? (
          <>
            {data.highlights?.length ? (
              <View style={styles.glance}>
                <Text style={styles.overline}>{t("legal.glance_upper")}</Text>
                {data.highlights.map((h) => (
                  <View key={h.id} style={styles.glanceCard}>
                    <View style={styles.glanceIcon}>
                      <MaterialIcons name={HIGHLIGHT_ICONS[h.icon] ?? "description"} size={20} color={TINT_INK} />
                    </View>
                    <View style={styles.glanceTextWrap}>
                      <Text style={styles.glanceTitle}>{h.title}</Text>
                      <Text style={styles.glanceText}>{h.text}</Text>
                    </View>
                  </View>
                ))}
                <Text style={styles.note}>{t("legal.glance_note")}</Text>
              </View>
            ) : null}

            {/* Both documents, one after the other. While agreeing, each
                ends with its own box. */}
            {docs.map((doc) => {
              return (
                <View
                  key={doc.id}
                  style={styles.docCard}
                  onLayout={(e) => {
                    cardY.current[doc.id] = e.nativeEvent.layout.y;
                  }}
                >
                  <Text style={styles.docTitle}>{doc.title}</Text>
                  {doc.sections.map((s, i) => {
                    const { num, label } = splitHeading(s.heading);
                    return (
                      <View key={s.heading} style={[styles.section, i > 0 && styles.sectionDivider]}>
                        <View style={styles.headingRow}>
                          {num ? (
                            <View style={styles.numBadge}>
                              <Text style={styles.numText}>{num}</Text>
                            </View>
                          ) : null}
                          <Text style={styles.heading}>{label}</Text>
                        </View>
                        {(s.paragraphs ?? []).map((p, j) => (
                          <Text key={`p${j}`} style={styles.body}>
                            {p}
                          </Text>
                        ))}
                        {(s.bullets ?? []).map((b, j) => (
                          <View key={`b${j}`} style={styles.bulletRow}>
                            <View style={styles.bulletDot} />
                            <Text style={[styles.body, styles.bulletText]}>{b}</Text>
                          </View>
                        ))}
                      </View>
                    );
                  })}

                </View>
              );
            })}
          </>
        ) : null}
      </ScrollView>

      {mustAccept ? (
        <SafeAreaView edges={["bottom"]} style={styles.acceptBar}>
          {error ? <Text style={[styles.error, styles.barError]}>{error}</Text> : null}

          {/* The box names the documents, so it only appears once they are loaded. */}
          {docs.length > 0 ? (
            <Pressable
              onPress={() => setAgreed((v) => !v)}
              style={[styles.checkRow, agreed && styles.checkRowOn, pulse && styles.checkRowPulse]}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: agreed }}
            >
              <View style={[styles.checkbox, agreed && styles.checkboxOn]}>
                {agreed ? <MaterialIcons name="check" size={18} color="#FFFFFF" /> : null}
              </View>
              <Text style={styles.checkLabel}>
                {"I have read and agree to the "}
                {docs.map((d, i) => (
                  <Text key={d.id}>
                    <Text style={styles.bold}>{d.title}</Text>
                    {i < docs.length - 2 ? ", " : i === docs.length - 2 ? " and " : "."}
                  </Text>
                ))}
              </Text>
            </Pressable>
          ) : null}

          <Pressable
            onPress={handleAcceptPress}
            disabled={busy}
            style={({ pressed }) => [styles.primaryButton, (!allAgreed || busy) && styles.disabled, pressed && { opacity: 0.85 }]}
            accessibilityRole="button"
            accessibilityState={{ disabled: !allAgreed || busy }}
          >
            {busy ? (
              <ActivityIndicator color="#FFFFFF" />
            ) : (
              <>
                <Text style={styles.primaryText}>{t("legal.agree_continue")}</Text>
                <MaterialIcons name="arrow-forward" size={18} color="#FFFFFF" />
              </>
            )}
          </Pressable>
          <Pressable onPress={handleSignOut} hitSlop={8} accessibilityRole="button" style={styles.signOut}>
            <Text style={styles.signOutText}>{t("account.logout")}</Text>
          </Pressable>
        </SafeAreaView>
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: PAGE_BG },
  content: { padding: 16, paddingBottom: 48, gap: 16 },
  loading: { marginTop: 24 },

  hero: { gap: 8, paddingTop: 4 },
  eyebrow: { fontSize: 12, fontFamily: FONT.bold, letterSpacing: 1, color: TINT_INK },
  heroTitle: { fontSize: 24, fontFamily: FONT.extrabold, color: COLORS.heading, letterSpacing: -0.3 },
  lede: { fontSize: 15, fontFamily: FONT.regular, lineHeight: 22, color: COLORS.muted },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap", marginTop: 2 },
  chip: {
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.card,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  chipText: { fontSize: 12, fontFamily: FONT.semibold, color: COLORS.muted },
  meta: { fontSize: 13, fontFamily: FONT.regular, color: COLORS.muted },

  glance: { gap: 10 },
  overline: { fontSize: 12, fontFamily: FONT.bold, letterSpacing: 1, color: COLORS.muted },
  glanceCard: {
    flexDirection: "row",
    gap: 12,
    padding: 14,
    backgroundColor: COLORS.card,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  glanceIcon: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: COLORS.card,
    alignItems: "center",
    justifyContent: "center",
  },
  glanceTextWrap: { flex: 1, gap: 2 },
  glanceTitle: { fontSize: 15, fontFamily: FONT.bold, color: COLORS.heading },
  glanceText: { fontSize: 13, fontFamily: FONT.regular, lineHeight: 19, color: COLORS.muted },
  note: { fontSize: 12, fontFamily: FONT.regular, color: COLORS.muted },

  docCard: {
    backgroundColor: COLORS.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 18,
  },
  docTitle: { fontSize: 20, fontFamily: FONT.extrabold, color: COLORS.heading, marginBottom: 6 },
  section: { gap: 8, paddingTop: 14 },
  sectionDivider: { marginTop: 14, borderTopWidth: 1, borderTopColor: COLORS.border },
  headingRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  numBadge: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: COLORS.card,
    borderWidth: 1,
    borderColor: COLORS.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  numText: { fontSize: 12, fontFamily: FONT.extrabold, color: TINT_INK },
  heading: { flex: 1, fontSize: 16, fontFamily: FONT.bold, color: COLORS.heading },
  body: { fontSize: 14.5, fontFamily: FONT.regular, lineHeight: 22, color: COLORS.heading },
  bulletRow: { flexDirection: "row", gap: 10, paddingRight: 4 },
  bulletDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: COLORS.primary, marginTop: 8 },
  bulletText: { flex: 1 },

  savedNote: { backgroundColor: COLORS.amberBannerFill, borderRadius: 10, color: COLORS.amberBannerText, fontFamily: FONT.medium, fontSize: 12, marginBottom: 10, padding: 10 },
  errorCard: {
    backgroundColor: COLORS.card,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    gap: 12,
  },
  error: { color: DANGER, fontSize: 14, fontFamily: FONT.regular },

  acceptBar: {
    backgroundColor: COLORS.card,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    paddingHorizontal: 16,
    paddingTop: 10,
    gap: 8,
    shadowColor: "#000",
    shadowOpacity: 0.08,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: -4 },
    elevation: 8,
  },
  barError: { textAlign: "center" },
  jumpRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 14 },
  jumpChip: { alignItems: "center", backgroundColor: COLORS.card, borderColor: COLORS.border, borderRadius: 20, borderWidth: 1, flexDirection: "row", gap: 6, minHeight: 40, paddingHorizontal: 14 },
  jumpText: { color: COLORS.heading, fontFamily: FONT.semibold, fontSize: 13 },
  checkRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: COLORS.inputBorder,
    backgroundColor: COLORS.card,
    minHeight: 56,
  },
  checkRowOn: { borderColor: COLORS.primary },
  checkRowPulse: { borderColor: COLORS.primary, borderWidth: 3 },
  checkbox: {
    width: 26,
    height: 26,
    borderRadius: 7,
    borderWidth: 2,
    borderColor: COLORS.primary,
    backgroundColor: COLORS.card,
    alignItems: "center",
    justifyContent: "center",
  },
  checkboxOn: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  checkLabel: { flex: 1, fontSize: 14, fontFamily: FONT.regular, lineHeight: 19, color: COLORS.heading },
  bold: { fontFamily: FONT.bold },
  primaryButton: {
    flexDirection: "row",
    gap: 8,
    backgroundColor: COLORS.primary,
    borderRadius: 14,
    paddingVertical: 15,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryText: { color: "#FFFFFF", fontSize: 16, fontFamily: FONT.bold },
  disabled: { opacity: 0.45 },
  signOut: { alignSelf: "center", paddingVertical: 6, marginBottom: 4 },
  signOutText: { color: COLORS.muted, fontSize: 14, fontFamily: FONT.semibold },
  secondaryButton: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 14,
    paddingVertical: 12,
    alignItems: "center",
    backgroundColor: COLORS.card,
  },
  secondaryText: { color: COLORS.heading, fontSize: 15, fontFamily: FONT.semibold },
});