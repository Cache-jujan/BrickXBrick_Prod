// What a push notification carries (P1) and what the phone remembers about its push token.
// Plain JavaScript so it runs under node --test. The backend sends data = { notificationId, type, entityType, entityId }
// (backend/src/lib/pushSender.js); a tap turns that into the same shape the in-app notification list uses, so
// notificationMeta.routeForNotification() decides where it opens: one routing map for both.

/** The push data -> a notification-shaped object, or null when it is not one of ours (never trust the payload). */
export function notificationFromPushData(data) {
  if (!data || typeof data !== "object") return null;
  const { notificationId, type, entityType, entityId } = data;
  if (typeof entityType !== "string" || !entityType || typeof entityId !== "string" || !entityId) return null;
  return {
    notificationid: typeof notificationId === "string" ? notificationId : "",
    type: typeof type === "string" ? type : "",
    relatedentitytype: entityType,
    relatedentityid: entityId,
  };
}

// The token this phone registered for the signed-in person, so logout can ask the server to forget it.
let currentToken = null;
export const getPushToken = () => currentToken;
export const setPushToken = (token) => { currentToken = token || null; };
