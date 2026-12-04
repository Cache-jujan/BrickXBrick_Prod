import { Redirect, Tabs } from "expo-router";

import { IconSymbol } from "@/components/ui/icon-symbol";
import { COLORS, FONT } from "@/constants/expense-flow-colors";
import { getSession } from "@/lib/auth";
import { useLocale } from "@/lib/i18n-context";
import { MANAGER_ROLES } from "@/lib/role-routes";

// The manager view for the General Manager, Project Manager and HR & Payroll Officer (P2): alerts first, then today's
// attendance, and room for approvals and disputes. Heavy work stays on the web.
export default function ManagerLayout() {
  const { t } = useLocale();
  const session = getSession();
  if (!session || !MANAGER_ROLES.includes(session.user.role)) return <Redirect href="/login" />;
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: COLORS.primary,
        tabBarInactiveTintColor: COLORS.muted,
        tabBarLabelStyle: { fontFamily: FONT.semibold, fontSize: 12 },
        tabBarItemStyle: { minHeight: 48 },
        tabBarStyle: { backgroundColor: COLORS.card, borderTopColor: COLORS.border },
      }}
    >
      <Tabs.Screen name="index" options={{ title: t("mgr.tab_alerts"), tabBarIcon: ({ color }) => <IconSymbol name="bell.fill" size={24} color={color} /> }} />
      <Tabs.Screen name="attendance" options={{ title: t("mgr.tab_attendance"), tabBarIcon: ({ color }) => <IconSymbol name="checkmark.seal.fill" size={24} color={color} /> }} />
      <Tabs.Screen name="approvals" options={{ title: t("mgr.tab_approvals"), tabBarIcon: ({ color }) => <IconSymbol name="checkmark.circle.fill" size={24} color={color} /> }} />
      <Tabs.Screen name="disputes" options={{ title: t("mgr.tab_disputes"), tabBarIcon: ({ color }) => <IconSymbol name="exclamationmark.triangle.fill" size={24} color={color} /> }} />
      <Tabs.Screen name="account" options={{ title: t("mgr.tab_account"), tabBarIcon: ({ color }) => <IconSymbol name="person.crop.circle" size={24} color={color} /> }} />
      {/* Not tabs: a day's visits for one site. */}
      <Tabs.Screen name="visit/[projectId]" options={{ href: null }} />
    </Tabs>
  );
}
