import { ScrollView, StyleSheet } from "react-native";

import { MainHeader } from "@/components/main-header";
import { Screen } from "@/components/screen";
import { StateCard } from "@/components/state-card";
import { COLORS } from "@/constants/expense-flow-colors";
import { useLocale } from "@/lib/i18n-context";

// EXTENSION POINT (disputes): this tab is an empty state for now. When the feature arrives, load its ONE list endpoint here
// (see APPROVAL_TYPES / DISPUTE_TYPES in lib/manager-routes.js for the notification types that open this tab) and render the rows
// above the StateCard; keep the card as the empty state. Hours and statuses only on the phone: no pay amounts.
export default function ManagerDisputes() {
  const { t } = useLocale();
  return (
    <Screen background={COLORS.bgWarm} header={<MainHeader title={t("mgr.tab_disputes")} />}>
      <ScrollView contentContainerStyle={styles.content}>
        <StateCard kind="empty" title={t("mgr.disputes_empty_title")} body={t("mgr.disputes_empty_body")} />
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({ content: { padding: 16 } });
