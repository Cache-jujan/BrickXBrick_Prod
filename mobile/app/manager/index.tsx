import { Redirect, router } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { COLORS, FONT, MIN_TAP } from "@/constants/expense-flow-colors";
import { getSession, logout } from "@/lib/auth";
import { useLocale } from "@/lib/i18n-context";

// Placeholder "Manager view" for the General Manager, Project Manager and HR & Payroll Officer.
// The real screens come later; for now it says so and offers sign out.
export default function ManagerHome() {
  const { t } = useLocale();
  const session = getSession();
  if (!session) return <Redirect href="/login" />;

  function signOut() {
    logout();
    if (router.canDismiss()) router.dismissAll();
    router.replace("/login");
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.body}>
        <Text style={styles.title}>{t("manager.title")}</Text>
        <Text style={styles.text}>{t("manager.body")}</Text>
        <Pressable style={styles.button} onPress={signOut} accessibilityRole="button">
          <Text style={styles.buttonText}>{t("account.logout")}</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: COLORS.bg },
  body: { flex: 1, padding: 24, justifyContent: "center", gap: 12 },
  title: { color: COLORS.heading, fontSize: 25, fontFamily: FONT.extrabold },
  text: { color: COLORS.heading, fontSize: 15, fontFamily: FONT.regular },
  button: {
    marginTop: 12,
    minHeight: MIN_TAP,
    borderRadius: 12,
    backgroundColor: COLORS.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonText: { color: "#FFFFFF", fontSize: 16, fontFamily: FONT.bold },
});
