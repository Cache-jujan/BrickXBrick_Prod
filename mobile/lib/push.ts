import { useEffect } from "react";
import { Platform } from "react-native";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { router } from "expo-router";

import { API_URL, authHeaders } from "@/constants/api";
import { getSession } from "@/lib/auth";
import { homeRouteForRole } from "@/lib/role-routes";
import { routeForNotification } from "@/lib/notificationMeta";
import { notificationFromPushData, setPushToken } from "@/lib/push-data";
import type { AppNotification } from "@/lib/api";

// Push notifications with the app closed (P1). After sign-in the phone asks permission once, registers its Expo push
// token with the server, and a tap on a notification opens the right screen (the same map as the in-app list).
// Needs a development or release build with Firebase set up: push does not work in Expo Go.

// While the app is open it already shows its own pop-up from the notification poll, so the system does not show a second one.
Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: false, shouldShowList: false, shouldPlaySound: false, shouldSetBadge: false }),
});

const projectId: string | undefined = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;

/** Ask permission (once), create the Android channel, get the token and give it to the server. Never throws. */
export async function registerForPush(): Promise<void> {
  try {
    if (!getSession() || !projectId) return; // no sign-in, or a build without an EAS project: nothing to register
    // The channel must exist before the token is requested on Android 13+.
    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync("default", { name: "JJC-R", importance: Notifications.AndroidImportance.HIGH });
    }
    let { status } = await Notifications.getPermissionsAsync();
    if (status !== "granted") ({ status } = await Notifications.requestPermissionsAsync());
    if (status !== "granted") return;
    const token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
    const res = await fetch(`${API_URL}/api/me/push-tokens`, {
      method: "POST",
      headers: { ...authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ token, platform: Platform.OS === "ios" ? "ios" : "android" }),
    });
    if (res.ok) setPushToken(token);
  } catch {
    // Offline or refused: the next sign-in or app start tries again.
  }
}

function openFromTap(response: Notifications.NotificationResponse | null | undefined) {
  const session = getSession();
  if (!response || !session) return;
  Notifications.clearLastNotificationResponseAsync().catch(() => {}); // a tap is handled once
  const n = notificationFromPushData(response.notification.request.content.data);
  if (!n) return;
  const role = session.user.role;
  // The same map as the in-app list: field roles and the General Manager, Project Manager and HR each have their own screens.
  const target = routeForNotification(n as unknown as AppNotification, role);
  // A notice with no screen opens the role's home (the manager view for the managers).
  router.push(target ?? (homeRouteForRole(role) as never));
}

/** In the root layout: registers the phone when someone is signed in and opens screens from taps. */
export function usePushBridge(userId: string | null, navReady: boolean) {
  useEffect(() => {
    if (userId) registerForPush();
  }, [userId]);
  useEffect(() => {
    if (!navReady || !userId) return;
    // A tap that launched the app from closed, then every tap while it runs.
    Notifications.getLastNotificationResponseAsync().then(openFromTap).catch(() => {});
    const sub = Notifications.addNotificationResponseReceivedListener(openFromTap);
    return () => sub.remove();
  }, [navReady, userId]);
}
