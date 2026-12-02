# Shipped proof — openclaw/openclaw#210406 (PR #210416)

Real-browser proof that the shipped `ui/public/sw.js` `notificationclick` handler
routes standalone document targets (`/ask`, `/approve`) to a **new tab** instead of
repurposing an unrelated live chat tab, while preserving SPA and matching-document
tab reuse.

## What runs

- **Real Chromium** (`google-chrome` 138, headless) driven by Playwright.
- **Real service worker**: the byte-for-byte shipped `sw.js` is served over
  `http://127.0.0.1` (a secure context) and registered by a page. Two arms:
  - `serve-old/sw.js` = `git show origin/main:ui/public/sw.js` (before fix)
  - `serve-fixed/sw.js` = PR branch `fix/standalone-doc-notification-target-210406` (after fix)
- **Real push**: delivered via CDP `ServiceWorker.deliverPushMessage`, so the shipped
  `push` handler runs and calls the real `registration.showNotification`.
- **Real notification object**: the click is dispatched as a `NotificationEvent`
  carrying the actual `Notification` returned by `registration.getNotifications()`.
- **Real tab routing**: `clients.matchAll` and `WindowClient.navigate` are the
  browser's real implementations acting on real tabs; results are captured as
  screenshots and tab-URL snapshots.

## Honest limitations (documented, not hidden)

Chromium gates `clients.openWindow()` and `WindowClient.focus()` to **trusted**
`notificationclick` events. A synthetic dispatch (the only option in headless, where
there is no OS notification surface to physically click) raises `InvalidAccessError`
even with `userGesture:true`. Those two primitives are therefore **recorded** from the
shipped handler's real invocations and **materialized** as real tabs / real focus in the
same browser context immediately after the handler settles. Every proxied call is logged.
The decision logic, target URLs, tab reuse/navigation, and screenshots are all real.

Page documents are minimal **labeled fixtures** (the changed owner is `sw.js`, not the
page UI). Each fixture banner states it is a proof fixture.

## Run

```bash
node shipped-proof.mjs
```

Requires `playwright-core` resolvable from `/home/code/github/openclaw` and a Chrome
binary. Writes `run-log.txt`, `results.json`, and `*.png` screenshots.

## Result

`6/6` checks passed. See `run-log.txt` and the `old-*` / `fixed-*` screenshots.