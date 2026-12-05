// Offline-first reads: "network first, fall back to the last saved answer".
//
// Every screen that loads data from the server goes through withCache. When
// the request works, the answer is saved on the phone (api_cache). When the
// phone is offline or the server can't be reached, the last saved answer is
// returned instead, with the time it was saved, so the screen can say
// "Offline · showing your work as of 10:42 AM". Real server refusals (403,
// 404, validation) are never hidden behind old data.

import { cacheRead, cacheWrite } from "@/lib/sync/db";
import { isNetworkError } from "@/lib/sync/messages";

// Kept in step with the phone's connection by network-context.js. When we
// already know we're offline, we skip the request and go straight to the
// saved copy (no 10-second wait for a request that can't work).
let online = true;
export function setCacheOnline(value) {
  online = !!value;
}

// A request that gets no answer at all (weak signal, or a firewall that drops
// it silently) would otherwise spin forever. After this long we stop waiting
// and show the saved copy; the next refresh tries the server again.
export const LOAD_TIMEOUT_MS = 8000;

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("Network request timed out")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * withCache(key, userId, load) -> { data, fromCache, savedAt }
 *   key     a stable name for the query, e.g. "tasks:assigned"
 *   userId  whose data it is (the cache is per user)
 *   load    async () => data, the real request
 * Throws only when there is neither a server answer nor a saved copy, or when
 * the server answered with a real error (not a connection problem).
 */
export async function withCache(key, userId, load, deps = {}) {
  const read = deps.cacheRead || cacheRead;
  const write = deps.cacheWrite || cacheWrite;
  const isOnline = deps.isOnline ?? online;

  if (isOnline) {
    try {
      const data = await withTimeout(load(), deps.timeoutMs ?? LOAD_TIMEOUT_MS);
      const savedAt = new Date().toISOString();
      if (userId) write(key, userId, data, savedAt);
      return { data, fromCache: false, savedAt };
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      const saved = userId ? read(key, userId) : null;
      if (!saved) throw error;
      return { data: saved.data, fromCache: true, savedAt: saved.savedAt };
    }
  }

  const saved = userId ? read(key, userId) : null;
  if (saved) return { data: saved.data, fromCache: true, savedAt: saved.savedAt };
  const error = new Error("Network request failed: offline and nothing saved on this phone yet");
  error.offlineNoCache = true;
  throw error;
}

const TIME = { hour: "numeric", minute: "2-digit" };

// "Offline · showing your work as of 10:42 AM" (or with the date if older).
// `t` and `intlLocale` (from useLocale) make the wording and date/time follow the chosen language.
export function savedAtLabel(savedAt, now = new Date(), t, intlLocale) {
  if (!savedAt) return "";
  const d = new Date(savedAt);
  const sameDay = d.toDateString() === now.toDateString();
  const time = d.toLocaleTimeString(intlLocale, TIME);
  const date = d.toLocaleDateString(intlLocale, { year: "numeric", month: "numeric", day: "numeric" });
  if (t) return sameDay ? t("time.as_of", { time }) : t("time.as_of_date", { date, time });
  return sameDay ? `as of ${time}` : `as of ${date} ${time}`;
}

// The crew a Site Manager can pick from on a visit (A3), kept on the phone per project so a visit can be filled in
// with no signal. `load` is the real request: GET /api/workforce/crew?projectId=... (names and codes, no rates).
export const crewCacheKey = (projectId) => `crew:${projectId}`;
export function loadCrew(projectId, userId, load, deps = {}) {
  return withCache(crewCacheKey(projectId), userId, load, deps);
}
