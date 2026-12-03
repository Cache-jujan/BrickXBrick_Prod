# Session 3 of 5: Phone, attendance review and push

The Site Manager's Visits and Crew tabs, the web attendance grid, push notifications and the manager view.

## How to run this session

1. Read CLAUDE.md and PROGRESS.md first. Work on branch `session-3` (create it from the previous session's branch, or from `main` for session 1).
2. Do the items below in this order: A4, A5, P1, P2. One commit per item.
3. If an item is blocked by a missing input or an unclear decision, follow its own instructions (mark it BLOCKED-INPUT or add a default to "Defaults to confirm" in PROGRESS.md) and continue with the next item. Never invent client data.
4. When every item is done, run the recheck at the end of this file before you say the session is finished.

---

## A4

```text
Task A4 - Phone: Visits and Crew tabs

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

How it works today: mobile/app/site-manager/checkin.tsx and checkin/[id].tsx (camera, slot, offline submit), mobile/app/(tabs)/_layout.tsx (tabs per role), mobile/lib/i18n-context.tsx, theme-provider.tsx. A2 and A3 provide the API and queue.

What to change:
1. Replace the Site Manager's check-in entry with a Visits tab: Today (cards per assigned project x visit, showing done / due / late against the check-in windows) and History (GET /api/visits/mine, read-only, hours only, line status chips).
2. Visit screen app/site-manager/visit/[projectId]/[visit].tsx:
   - camera via expo-camera only (no image picker); up to the photo limit from settings (cached);
   - crew list from the offline cache with present toggles; "Add worker from another site" search;
   - photo tagging: all present workers start tagged to photo 1; tap a photo to untag/tag; any present worker without a tag shows "Needs a photo" with a button that opens the camera for them;
   - Morning/Midday: present ticks + the progress fields from the existing check-in form; EndOfDay: also regular hours (default 8) and late minutes (default 0) per worker, edit only the exceptions; OT: OT workers + OT hours, and a "Record yesterday's OT" option that marks no photo;
   - Send disabled until every present worker is tagged and required fields are filled; sends through the A3 queue.
3. Crew tab: projects -> crew list (name, nickname, code, "not assigned here" badge), no money anywhere.
4. All text through i18n (English and Bisaya). Keep screens usable one-handed: large tap targets, numeric keypad for hours.
5. Unit tests in mobile/lib for the tagging rule and the hours defaults.

Why: this is the Site Manager's whole daily job in the app.

Done when: on a dev build, a Site Manager records Morning, Lunchtime and Afternoon visits for one site (one offline), each in under 2 minutes, and History shows them read-only. Mobile checks pass.

Write a short plan to docs/plans/A4.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## A5

```text
Task A5 - Web: Attendance review grid and PM acknowledgement

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

How it works today: A2 added GET /api/visits/project/:projectId and PATCH /api/visits/:sheetId/review. Read the existing check-in review UI on the project page (search frontend/src for "checkins") and reuse its photo viewer.

What to change:
1. GET /api/visits/grid?weekStart (PM own projects, GM, HR): per project x day -> visits done, flag counts, review state.
2. pages/Attendance/AttendanceGridPage.jsx: week picker; rows = sites, columns = Mon-Sat; cells show M / L / A / OT dots and a flag badge; filter "only flagged".
3. Day drawer: per visit -> photos (signed URLs), phone time vs server time with the gap, lines (worker, present, hours, OT, late, flags), tags shown on hover; Acknowledge / Flag (comment required) for the project's PM.
4. Project detail page: "Crew & Attendance" tab with the current crew and a link into the grid filtered to that project.
5. Sidebar: Attendance for PM, GM, HR. i18n for everything.
6. Backend tests for grid scoping.

Why: the PM's acknowledgement is the check before payroll, and HR needs the flags in one place.

Done when: a PM sees only their sites and can acknowledge a day; HR sees all sites and every flag. Web build and lint pass.

Write a short plan to docs/plans/A5.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## P1

```text
Task P1 - Push notifications with the app closed

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

How it works today: backend/src/lib/notify.js notify() inserts rows into notifications inside the caller's transaction (notifySafely uses a savepoint). routes/notifications.js lists them with deep-link joins. server.js registers timers with timers.push(setInterval(...)) and gracefulShutdown.js clears them. Mobile polls via mobile/lib/sync/new-notifications.js and mobile/lib/notification-events.ts.

What to change:
1. Migration 120_push.sql: device_push_tokens (tokenId, userId, expoPushToken UNIQUE, platform, createdAt, lastSeenAt); notifications.push_status VARCHAR(10) DEFAULT 'pending' CHECK in ('pending','sent','failed','none'), push_attempts INT DEFAULT 0, push_sent_at.
2. Routes: POST /api/me/push-tokens { token, platform } (upsert, any logged-in role), DELETE /api/me/push-tokens/:token.
3. backend/src/lib/pushSender.js: sendPendingPushes() selects up to 100 pending rows FOR UPDATE SKIP LOCKED, joins tokens, POSTs to https://exp.host/--/api/v2/push/send in chunks of 100 (title = app name, body = message, data = { notificationId, type, entityType, entityId }), marks sent/failed, increments attempts (give up after 5), deletes tokens with DeviceNotRegistered. Rows for users with no token -> 'none'. Register it in server.js every 5 s; skip if PUSH_ENABLED != 'true'.
4. Mobile: install expo-notifications; mobile/lib/push.ts: after login ask permission, create Android channel "default", get the Expo push token with the EAS projectId, POST it; on logout DELETE it; on notification tap route by entityType using the same map the in-app notifications list uses (mobile/lib/notificationMeta.ts). Add the plugin to app.config.js.
5. Tests: notify() rows start pending; sender marks sent with a mocked fetch; dead token deleted; rollback of the caller's transaction leaves nothing to send.

Why: alerts must arrive with the app closed; plugging into notify() makes every notice push.

Done when: tests pass; on an EAS dev build with the app closed, a PM acknowledging a visit on the web makes the Site Manager's phone buzz within ~10 s, and the tap opens the visit.

Write a short plan to docs/plans/P1.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## P2

```text
Task P2 - Manager view on the phone (GM, PM, HR)

(Rules: CLAUDE.md. Background: this item's section in IMPLEMENTATION_PLAN.md.)

How it works today: app/manager/index.tsx is a placeholder (B4); mobile/app/notifications.tsx is the existing inbox; P1 registers push tokens for any role.

What to change:
1. app/manager/_layout.tsx with tabs Alerts, Attendance, Approvals, Disputes, Account. Reuse the notifications screen for Alerts.
2. Attendance: today's visits for the user's scope (GET /api/visits/grid for today), open a visit to see photos and lines; PM can Acknowledge/Flag (PATCH /api/visits/:id/review). Hours only for this screen (no pay amounts on the phone).
3. Approvals and Disputes: empty states with a short explanation; leave a clear extension point (a list fed by one endpoint each) for CA2, R3 and D2.
4. Deep links from push taps land on the right manager screen for these roles.
5. i18n; mobile tests for routing by role.

Why: GM, PM and HR get phone alerts and quick actions; heavy work stays on the web.

Done when: a PM gets a push for a flagged visit, opens it in the manager view and acknowledges it. Mobile checks pass.

Write a short plan to docs/plans/P2.md, then build it. Finish with the "Done when" checks and record the result in PROGRESS.md.
```

---

## Recheck before you finish this session

1. Run `npm test` in backend (and in mobile if mobile changed), the web build and lint, and the i18n check (`npm run i18n:check` in frontend). Fix anything red.
2. Go through every item's "Done when" list again and tick it in PROGRESS.md with the evidence (test names or output).
3. Screens touched in this session (A4, A5, P2): use the impeccable skill to find UI mistakes, then the frontend-design skill so the screens look intentional and consistent with the existing app (not generic AI styling). Keep the existing layout, colours and components; fix, don't redesign.
4. Run a security review of this session's changes (your security-audit skill, or securitymaxxing:diff): access per role, PM project scoping, no money in Site Manager responses, uploads through fileSafety, no float math on money. Fix High findings; list the rest in PROGRESS.md.
5. Update PROGRESS.md: items done (with commit hashes), BLOCKED-INPUT items, defaults to confirm, cleanup later. Do not push to or merge `main`.
