// PR #210416 — Revision 2 shipped proof: TRUSTED notification clicks through
// the BUILT Control UI (vite build of PR head cc5caa6d12f0).
//
// What is real here (no browser-API replacement anywhere):
//   - dist/control-ui served over http://127.0.0.1 (index.html gets <base href="/">
//     injected so deep links resolve root-relative assets; this is the same
//     base-path accommodation the gateway performs when serving at root scope).
//   - The page itself registers the built sw.js (exact PR bytes + build id).
//   - Push delivered via CDP ServiceWorker.deliverPushMessage -> real `push`
//     event -> real registration.showNotification -> real Chrome notification
//     popup rendered on an isolated Xvfb display (:99, private D-Bus session,
//     no system notification daemon -> Chrome's own message-center popup).
//   - The popup is clicked with a PHYSICAL X11 mouse event via xdotool
//     (trusted user gesture). The resulting notificationclick runs the shipped
//     handler with clients.openWindow / WindowClient.navigate / .focus fully
//     intact; Chrome itself opens/focuses the tabs.
//   - OLD arm: identical flow but /sw.js serves origin/main bytes (pre-fix).
//
// Env: DISPLAY (Xvfb), DBUS_SESSION_BUS_ADDRESS (private), ARM=fixed|old,
//      PROBE=1 (stop after first notification, dump X tree + screenshot),
//      PORT (default 8931), CLICK_X/CLICK_Y (manual popup override).
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { execSync, execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire("/home/code/github/openclaw/package.json");
const { chromium } = require("playwright-core");

const EVID = "/home/code/github/contributions/pr-210406-evidence";
const DIST = "/home/code/github/openclaw-wt-210406/dist/control-ui";
const ARM = process.env.ARM || "fixed";
const PROBE = process.env.PROBE === "1";
const PORT = Number(process.env.PORT || 8931);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const PREFIX = `trusted-${ARM}`;

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json",
  ".png": "image/png", ".svg": "image/svg+xml", ".webp": "image/webp", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".mp4": "video/mp4", ".txt": "text/plain",
};

const OLD_SW = fs.readFileSync(path.join(EVID, "old-sw.js"));
const indexHtml = fs.readFileSync(path.join(DIST, "index.html"), "utf8")
  .replace("<head>", '<head><base href="/">');

const server = http.createServer((req, res) => {
  const url = new URL(req.url, ORIGIN);
  if (ARM === "old" && url.pathname === "/sw.js") {
    res.writeHead(200, { "Content-Type": "text/javascript", "Cache-Control": "no-store" });
    res.end(OLD_SW);
    return;
  }
  const rel = path.normalize(url.pathname).replace(/^\/+/, "");
  const file = path.join(DIST, rel);
  if (rel && file.startsWith(DIST) && fs.existsSync(file) && fs.statSync(file).isFile()) {
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
    res.end(fs.readFileSync(file));
    return;
  }
  // SPA / standalone-document routes: serve the built shell.
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  res.end(indexHtml);
});
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));

const logLines = [];
const log = (s) => { console.log(s); logLines.push(s); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await fn();
    if (v) return v;
    await sleep(150);
  }
  throw new Error(`timeout waiting for ${what}`);
}
const snapshot = (context) => context.pages().map((p) => p.url());

function xwinTree() {
  return execSync(`xwininfo -root -tree`, { encoding: "utf8" });
}
function fullShot(name) {
  const file = path.join(EVID, `${PREFIX}-${name}.png`);
  execFileSync("import", ["-window", "root", file]);
  log(`  fullscreen: ${file}`);
  return file;
}

// Chrome's message-center popup is an unnamed override-redirect X window in
// the bottom-right corner (~360x104 on a 1920x1080 screen). Identify it by
// geometry among root children (probe-verified: 0x200011 360x104+1600+966).
function findPopup() {
  const tree = xwinTree();
  const re = /^\s*(0x[0-9a-f]+) \(has no name\): \(\)\s+(\d+)x(\d+)\+(\d+)\+(\d+)/gm;
  let m;
  while ((m = re.exec(tree))) {
    const [, id, w, h, x, y] = m;
    if (+w >= 250 && +w <= 500 && +h >= 60 && +h <= 250 && +x >= 1200 && +y >= 700) {
      return { id, x: +x, y: +y, w: +w, h: +h };
    }
  }
  return null;
}

const results = { arm: ARM, head: "cc5caa6d12f089aec32bc80cf6551e05cd6470f2", steps: [] };
function record(step, ok, detail) {
  results.steps.push({ step, ok, detail, at: new Date().toISOString() });
  log(`  ${ok ? "PASS" : "FAIL"} — ${step}${detail ? ` :: ${detail}` : ""}`);
}

const browser = await chromium.launch({
  executablePath: "/usr/bin/google-chrome",
  headless: false,
  args: [
    "--no-first-run", "--no-default-browser-check",
    "--window-position=0,0", "--window-size=1900,1040",
    "--disable-session-crashed-bubble", "--hide-crash-restore-bubble",
    "--disable-background-timer-throttling", "--disable-features=Translate",
  ],
});
try {
  const context = await browser.newContext({ viewport: null });
  await context.grantPermissions(["notifications"], { origin: ORIGIN });
  const chat = await context.newPage();
  await chat.goto(`${ORIGIN}/chat?session=42`);
  await chat.waitForFunction(() => navigator.serviceWorker?.controller != null, null, { timeout: 30000 });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker", { timeout: 15000 });
  log(`[${ARM}] built Control UI loaded; real service worker: ${worker.url()}`);
  const swBytes = await (await fetch(`${ORIGIN}/sw.js`)).text();
  log(`[${ARM}] served sw.js sha256: ${execSync("sha256sum", { input: swBytes, encoding: "utf8" }).split(" ")[0]}`);

  const cdp = await context.newCDPSession(chat);
  let version = null;
  cdp.on("ServiceWorker.workerVersionUpdated", ({ versions }) => {
    for (const v of versions) {
      if (v.scriptURL.includes("/sw.js") && v.status?.toLowerCase() === "activated") version = v;
    }
  });
  await cdp.send("ServiceWorker.enable");
  await until(() => version, 15000, "ACTIVATED worker version");
  log(`[${ARM}] registrationId=${version.registrationId} status=${version.status} running=${version.runningStatus}`);
  await sleep(1500); // let the app settle
  fullShot("0-chat-before");

  async function push(title, url, tag) {
    await cdp.send("ServiceWorker.deliverPushMessage", {
      origin: ORIGIN,
      registrationId: version.registrationId,
      data: JSON.stringify({ title, body: `PR #210416 trusted-click proof (${ARM})`, url, tag }),
    });
    await until(
      () => worker.evaluate(async (t) => {
        const ns = await self.registration.getNotifications();
        return ns.some((n) => n.tag === t);
      }, tag),
      10000, `notification tag=${tag}`,
    );
    log(`  notification shown: tag=${tag} title="${title}" target=${url}`);
  }

  async function clickPopup(title) {
    let popup = null;
    if (process.env.CLICK_X && process.env.CLICK_Y) {
      popup = { x: +process.env.CLICK_X, y: +process.env.CLICK_Y, w: 1, h: 1, id: "manual" };
    } else {
      popup = await until(() => findPopup(), 8000, "notification popup X window").catch(() => null);
    }
    if (!popup) {
      fullShot("popup-not-found");
      fs.writeFileSync(path.join(EVID, `${PREFIX}-xwin-tree.txt`), xwinTree());
      throw new Error("notification popup X window not found");
    }
    const cx = popup.x + Math.floor(popup.w / 2);
    const cy = popup.y + Math.floor(popup.h / 2);
    log(`  popup window ${popup.id} at (${popup.x},${popup.y} ${popup.w}x${popup.h}) -> physical click (${cx},${cy})`);
    fullShot("popup-before-click");
    execFileSync("xdotool", ["mousemove", String(cx), String(cy)]);
    await sleep(300);
    execFileSync("xdotool", ["click", "1"]);
    await sleep(1200);
  }

  async function shootPages(label) {
    const pages = context.pages();
    for (let i = 0; i < pages.length; i++) {
      const file = path.join(EVID, `${PREFIX}-${label}-tab${i + 1}.png`);
      await pages[i].screenshot({ path: file }).catch(() => {});
    }
    fullShot(label);
    log(`  tabs: ${JSON.stringify(await snapshot(context))}`);
  }

  const has = async (frag) => (await snapshot(context)).some((u) => u.includes(frag));
  const count = async () => (await snapshot(context)).length;

  // ---- Scenario 1: /ask must open a NEW tab, chat preserved ----
  await push("OpenClaw question", "/ask/question%3A1", "ask-1");
  if (PROBE) {
    fs.writeFileSync(path.join(EVID, `${PREFIX}-xwin-tree.txt`), xwinTree());
    fullShot("probe-notification");
    log("PROBE done; xwin tree + screenshot written");
  } else {
    await clickPopup("OpenClaw question");
    await until(() => has("/ask/question%3A1"), 10000, "/ask tab");
    await shootPages("1-ask");
    record("ask opens new tab", (await count()) === 2 && await has("/chat?session=42"), JSON.stringify(await snapshot(context)));

    // ---- Scenario 2: /approve opens another NEW tab; chat + ask preserved ----
    await push("OpenClaw approval", "/approve/exec%3A1", "approve-1");
    await clickPopup("OpenClaw approval");
    await until(() => has("/approve/exec%3A1"), 10000, "/approve tab");
    await shootPages("2-approve");
    record("approve opens new tab; chat+ask preserved",
      (await count()) === 3 && await has("/chat?session=42") && await has("/ask/question%3A1"),
      JSON.stringify(await snapshot(context)));

    // ---- Scenario 3: same /ask document reuses its existing tab ----
    await push("OpenClaw question", "/ask/question%3A1", "ask-2");
    await clickPopup("OpenClaw question");
    await sleep(1500);
    await shootPages("3-ask-reuse");
    record("same-document ask reuses tab (no new tab)",
      (await count()) === 3 && await has("/chat?session=42"),
      JSON.stringify(await snapshot(context)));

    // ---- Scenario 4: SPA target still reuses the chat tab ----
    await push("OpenClaw message", "/chat?session=99", "chat-1");
    await clickPopup("OpenClaw message");
    await until(() => has("/chat?session=99"), 10000, "chat navigated to session=99");
    await shootPages("4-spa-reuse");
    record("SPA chat target reuses+navigates chat tab",
      (await count()) === 3 && await has("/chat?session=99"),
      JSON.stringify(await snapshot(context)));
  }
} catch (err) {
  log(`ERROR: ${err.stack || err}`);
  results.error = String(err);
} finally {
  fs.writeFileSync(path.join(EVID, `${PREFIX}-results.json`), JSON.stringify(results, null, 2));
  fs.writeFileSync(path.join(EVID, `${PREFIX}-run-log.txt`), logLines.join("\n") + "\n");
  await browser.close().catch(() => {});
  server.close();
}