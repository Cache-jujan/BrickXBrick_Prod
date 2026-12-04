import { Redirect, router } from "expo-router";
import { StyleSheet, Text, View } from "react-native";

import { AppButton } from "@/components/app-button";
import { MainHeader } from "@/components/main-header";
import { Screen } from "@/components/screen";
import { COLORS, FONT } from "@/constants/expense-flow-colors";
import { getSession, logout } from "@/lib/auth";
import { useLocale } from "@/lib/i18n-context";

export default function ManagerAccount() {
  const { t } = useLocale();
  const session = getSession();
  if (!session) return <Redirect href="/login" />;

  function signOut() {
    logout();
    if (router.canDismiss()) router.dismissAll();
    router.replace("/login");
  }

  return (
    <Screen background={COLORS.bgWarm} header={<MainHeader title={t("mgr.tab_account")} hideAvatar />}>
      <View style={styles.body}>
        <Text style={styles.name}>{session.user.name}</Text>
        <Text style={styles.role}>{session.user.role}</Text>
        <AppButton label={t("mgr.settings")} variant="secondary" onPress={() => router.push("/settings")} />
        <AppButton label={t("account.logout")} variant="destructive" onPress={signOut} />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  body: { padding: 20, gap: 12 },
  name: { fontFamily: FONT.bold, fontSize: 20, color: COLORS.heading },
  role: { fontFamily: FONT.regular, fontSize: 15, color: COLORS.muted, marginBottom: 12 },
});
