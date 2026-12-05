import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AppState, View } from "react-native";
import { Stack, router, useRootNavigationState } from "expo-router";
import * as SplashScreen from "expo-splash-screen";

import { ExpenseDraftProvider } from "@/lib/expense-draft-context";
import { NetworkProvider } from "@/lib/sync/network-context";
import { OfflineBanner, OfflineStripProvider } from "@/components/offline-banner";
import { NotificationToast } from "@/components/notification-toast";
import { LocaleProvider } from "@/lib/i18n-context";
import { getSession, nextRouteAfterLogin, restoreSession, subscribeSession } from "@/lib/auth";
import { usePushBridge } from "@/lib/push";
import { refreshAvatarUrl } from "@/lib/api";
import {
  PlusJakartaSans_400Regular,
  PlusJakartaSans_500Medium,
  PlusJakartaSans_600SemiBold,
  PlusJakartaSans_700Bold,
  PlusJakartaSans_800ExtraBold,
  useFonts,
} from "@expo-google-fonts/plus-jakarta-sans";

// Keep the splash screen up until the fonts are ready, and do not draw any
// screen before that. Text drawn with the phone's default font and then
// switched to Plus Jakarta Sans keeps its old, narrower size on Android, so
// the ends of words get cut off ("Brick x", "Sho", "Sign ...").
SplashScreen.preventAutoHideAsync().catch(() => {});

export default function RootLayout() {
  // Redesigned screens use Plus Jakarta Sans (see FONT in constants/expense-flow-colors).
  const [fontsLoaded, fontError] = useFonts({
    PlusJakartaSans_400Regular,
    PlusJakartaSans_500Medium,
    PlusJakartaSans_600SemiBold,
    PlusJakartaSans_700Bold,
    PlusJakartaSans_800ExtraBold,
  });
  // Offline-first: bring back the saved sign-in before any screen checks it,
  // so the app opens straight to your work even with no connection.
  const [restored] = useState(() => restoreSession());
  // A cold start opens "/", which lands on the Purchaser home. With a saved
  // sign-in, send each role to its own home once (a Site Manager to their
  // tasks), the same place signing in would have taken them.
  const navReady = !!useRootNavigationState()?.key;
  // Nothing is drawn until the fonts are ready (below), so the screens do not
  // exist before then. Going to a screen while they do not exist leaves the
  // navigator and the router disagreeing about where we are, and the navigator
  // then rewrites its state on every render ("Maximum update depth exceeded").
  const screensDrawn = fontsLoaded || !!fontError;
  // Push notifications (P1): register this phone for the signed-in person, open screens from taps.
  const signedInId = useSyncExternalStore(subscribeSession, () => getSession()?.user.id ?? null);
  usePushBridge(signedInId, navReady && screensDrawn);
  const sentHome = useRef(false);
  useEffect(() => {
    if (!screensDrawn || !navReady || !restored || sentHome.current) return;
    sentHome.current = true;
    router.replace(nextRouteAfterLogin(restored.user));
  }, [screensDrawn, navReady, restored]);
  // Profile picture links expire after an hour: renew now and whenever the app comes back to the front.
  useEffect(() => {
    refreshAvatarUrl();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") refreshAvatarUrl();
    });
    return () => sub.remove();
  }, []);
  // If the fonts fail to load, carry on with the system font.
  useEffect(() => {
    if (fontsLoaded || fontError) SplashScreen.hideAsync().catch(() => {});
  }, [fontsLoaded, fontError]);

  // Nothing is drawn until the fonts are ready (or have failed, in which case
  // the system font is used from the start). The splash screen covers the wait.
  if (!fontsLoaded && !fontError) return null;

  return (
    <LocaleProvider>
      <ExpenseDraftProvider>
        <NetworkProvider>
          <OfflineStripProvider>
            <View style={{ flex: 1 }}>
              <OfflineBanner />
              <Stack screenOptions={{ headerShown: false }}>
                <Stack.Screen name="(tabs)" />
                <Stack.Screen name="expense" />
                <Stack.Screen name="manager" />
                <Stack.Screen name="oauth/callback" />
                <Stack.Screen name="terms" options={{ gestureEnabled: false }} />
              </Stack>
              <NotificationToast />
            </View>
          </OfflineStripProvider>
        </NetworkProvider>
      </ExpenseDraftProvider>
    </LocaleProvider>
  );
}