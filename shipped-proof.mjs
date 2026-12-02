// Shipped proof for openclaw/openclaw#210406 (PR #210416).
// Runs the REAL shipped ui/public/sw.js (OLD = origin/main, FIXED = PR branch)
// in a real headless Chromium service worker:
//   - push delivered via CDP ServiceWorker.deliverPushMessage (real push event,
//     real registration.showNotification, real Notification objects)
//   - notificationclick dispatched as a NotificationEvent carrying the REAL
//     Notification from registration.getNotifications(). Because synthetic
//     events cannot carry an extendable lifetime in Chromium, ONLY
//     ExtendableEvent.prototype.waitUntil is shimmed to capture the lifetime
//     promise; all handler logic, clients.matchAll and WindowClient.navigate
//     are the browser's real implementations acting on real tabs.
//   - Chromium gates clients.openWindow() and WindowClient.focus() to TRUSTED
//     notificationclick events (InvalidAccessError even with userGesture:true;
//     verified empirically on Chrome 138). Those two primitives are therefore
//     recorded from the shipped handler's real invocations and materialized
//     as real tabs / real focus in the SAME browser context right after the
//     handler settles. The decision logic, target URLs, tab reuse/navigation
//     and screenshots are all real; only the final open-window/focus IPC is
//     proxied, and every proxied call is logged.
// Page documents are minimal labeled fixtures (the changed owner is sw.js).
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";

const require = (() => {
  try {
    return createRequire("/home/code/github/openclaw/package.json");
  } catch {
    return createRequire(import.meta.url);
  }
})();
const { chromium } = require("playwright-core");

const EVID = path.dirname(new URL(import.meta.url).pathname);
const PORT = 8931;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

function fixtureHtml(arm, route, detail) {
  const label = arm === "old" ? "OLD (origin/main)" : "FIXED (PR #210416)";
  const register =
    route === "chat"
      ? `<script>
navigator.serviceWorker.register('sw.js?v=proof').then(() => navigator.serviceWorker.ready).then((reg) => {
  window.__swReady = true;
  document.getElementById('sw').textContent = 'service worker ACTIVE: ' + (reg.active ? reg.active.scriptURL : '(none)');
});
</script>`
      : "";
  return `<!doctype html><html><head><meta charset="utf-8"><title>OpenClaw proof fixture — ${route}</title>
<style>body{font-family:system-ui,sans-serif;margin:0;background:#101418;color:#e6e6e6}
.banner{background:#7a5b00;color:#fff;padding:8px 16px;font-size:13px}
.main{padding:32px}h1{font-size:28px}code{background:#222;padding:2px 6px;border-radius:4px}
#sw{color:#8fd18f;font-size:14px}</style></head><body>
<div class="banner">PROOF FIXTURE PAGE (not the real OpenClaw UI) — sw.js under test: <b>${label}</b></div>
<div class="main"><h1>${detail.title}</h1><p>Route: <code>${detail.route}</code></p>
<p>${detail.note}</p><p id="sw">${route === "chat" ? "registering service worker…" : ""}</p></div>
${register}</body></html>`;
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url, ORIGIN);
  const m = /^\/(old|fixed)\/(.*)$/.exec(u.pathname);
  if (!m) {
    res.writeHead(404).end("not found");
    return;
  }
  const [, arm, restRaw] = m;
  const rest = decodeURIComponent(restRaw);
  const send = (type, body) => {
    res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" });
    res.end(body);
  };
  if (rest === "sw.js") {
    send("text/javascript", fs.readFileSync(path.join(EVID, `serve-${arm}`, "sw.js")));
  } else if (rest === "chat" || rest.startsWith("chat/")) {
    send(
      "text/html; charset=utf-8",
      fixtureHtml(arm, "chat", {
        title: "Chat — live session",
        route: `/${arm}/chat${u.search}`,
        note: "This tab holds a live chat session. A notification click must NOT destroy it for a standalone document target.",
      }),
    );
  } else if (rest.startsWith("ask/") || rest === "ask") {
    send(
      "text/html; charset=utf-8",
      fixtureHtml(arm, "ask", {
        title: "Standalone question document (/ask)",
        route: `/${arm}/${rest}${u.search}`,
        note: "Shellless standalone document — no app shell, no Back action.",
      }),
    );
  } else if (rest.startsWith("approve/") || rest === "approve") {
    send(
      "text/html; charset=utf-8",
      fixtureHtml(arm, "approve", {
        title: "Standalone approval document (/approve)",
        route: `/${arm}/${rest}${u.search}`,
        note: "Shellless standalone document — no app shell, no Back action.",
      }),
    );
  } else if (rest.endsWith(".png")) {
    send("image/png", PNG);
  } else {
    res.writeHead(404).end("not found");
  }
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Evaluate inside the real SW global scope via its DevTools WebSocket.
// userGesture:true is passed, but empirically it does NOT lift Chromium's
// trusted-notificationclick gate on openWindow/focus (see header).
async function swEvaluate(wsUrl, expression) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  try {
    const reply = await new Promise((res, rej) => {
      ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.id === 1) res(msg);
      };
      ws.send(
        JSON.stringify({
          id: 1,
          method: "Runtime.evaluate",
          params: { expression, awaitPromise: true, returnByValue: true, userGesture: true },
        }),
      );
      setTimeout(() => rej(new Error("swEvaluate timeout")), 20000);
    });
    if (reply.error) throw new Error(JSON.stringify(reply.error));
    if (reply.result?.exceptionDetails)
      throw new Error(JSON.stringify(reply.result.exceptionDetails));
    return reply.result?.result?.value;
  } finally {
    ws.close();
  }
}

async function swWsUrl(arm) {
  const list = await (await fetch("http://127.0.0.1:9333/json/list")).json();
  const t = list.find((t) => t.type === "service_worker" && t.url.includes(`/${arm}/sw.js`));
  if (!t) throw new Error(`no service_worker devtools target for ${arm}`);
  return t.webSocketDebuggerUrl;
}

async function until(fn, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await fn();
    if (v) return v;
    await sleep(150);
  }
  throw new Error(`timeout waiting for ${what}`);
}

function exePath() {
  const home = process.env.HOME;
  for (const p of [
    `${home}/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome`,
    `${home}/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell`,
    "/usr/bin/google-chrome",
  ]) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error("no chromium executable found");
}

const logLines = [];
function log(s) {
  console.log(s);
  logLines.push(s);
}

async function snapshot(context) {
  return context.pages().map((p) => p.url());
}

async function settle(context) {
  let prev = JSON.stringify(await snapshot(context));
  for (let i = 0; i < 20; i++) {
    await sleep(250);
    const cur = JSON.stringify(await snapshot(context));
    if (cur === prev) break;
    prev = cur;
  }
  for (const p of context.pages()) {
    await p.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {});
  }
}

async function shootPages(context, prefix) {
  const pages = context.pages();
  for (let i = 0; i < pages.length; i++) {
    const file = path.join(EVID, `${prefix}-tab${i + 1}.png`);
    await pages[i].screenshot({ path: file });
    log(`  screenshot: ${file}  (url=${pages[i].url()})`);
  }
}

async function runArm(browser, arm) {
  log(`\n================ ARM ${arm.toUpperCase()} — sw.js = ${arm === "old" ? "origin/main (before fix)" : "PR #210416 (after fix)"} ================`);
  const context = await browser.newContext({ viewport: { width: 1100, height: 700 } });
  await context.grantPermissions(["notifications"], { origin: ORIGIN });
  const chat = await context.newPage();
  await chat.goto(`${ORIGIN}/${arm}/chat?session=42`);
  await chat.waitForFunction("window.__swReady === true", null, { timeout: 15000 });
  const worker =
    context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker", { timeout: 15000 }));
  log(`[${arm}] real service worker running: ${worker.url()}`);

  const cdp = await context.newCDPSession(chat);
  let version = null;
  cdp.on("ServiceWorker.workerVersionUpdated", ({ versions }) => {
    if (process.env.PROOF_DEBUG) console.log("DEBUG versions:", JSON.stringify(versions));
    for (const v of versions) {
      if (v.scriptURL.includes(`/${arm}/sw.js`) && v.status?.toLowerCase() === "activated") version = v;
    }
  });
  await cdp.send("ServiceWorker.enable");
  if (process.env.PROOF_DEBUG) {
    cdp.on("BackgroundService.backgroundServiceEventReceived", (e) =>
      log("  DEBUG bgevent " + JSON.stringify(e.backgroundServiceEvent)),
    );
    await cdp.send("BackgroundService.startObserving", { service: "pushMessaging" });
  }
  await until(() => version, 10000, "ACTIVATED worker version");
  log(`[${arm}] CDP registrationId=${version.registrationId} versionId=${version.versionId} status=${version.status} runningStatus=${version.runningStatus}`);

  async function pushAndClick(label, url, tag) {
    const payload = { title: "OpenClaw", body: `shipped proof: ${label}`, url, tag };
    await cdp.send("ServiceWorker.deliverPushMessage", {
      origin: ORIGIN,
      registrationId: version.registrationId,
      data: JSON.stringify(payload),
    });
    await sleep(500);
    if (process.env.PROOF_DEBUG) {
      log(`  DEBUG permission=${await chat.evaluate(() => Notification.permission)}`);
      log(`  DEBUG allNotifications=${JSON.stringify(await worker.evaluate(() => self.registration.getNotifications().then((ns) => ns.map((n) => ({ tag: n.tag, title: n.title })))))}`);
    }
    const notif = await until(
      () =>
        worker.evaluate(async (t) => {
          const ns = await self.registration.getNotifications({ tag: t });
          return ns.length ? { title: ns[0].title, body: ns[0].body, data: ns[0].data } : null;
        }, tag),
      10000,
      "real notification from real push event",
    );
    log(`[${arm}] CASE ${label}`);
    log(`  push payload url: ${url}`);
    log(`  real Notification shown by shipped push handler: ${JSON.stringify(notif)}`);
    const before = await snapshot(context);
    log(`  tabs BEFORE click: ${JSON.stringify(before)}`);
    const clickExpr = `(async () => {
      const pending = [];
      const calls = [];
      const proto = ExtendableEvent.prototype;
      const origWaitUntil = proto.waitUntil;
      // Synthetic events cannot carry an extendable lifetime; capture the
      // handler's waitUntil promise instead. Handler logic is untouched.
      proto.waitUntil = function (p) { pending.push(Promise.resolve(p)); };
      // openWindow/focus are gated to trusted notification clicks by Chromium;
      // record the shipped handler's real calls, materialized by the driver.
      const clientsProto = Object.getPrototypeOf(self.clients);
      const origOpen = clientsProto.openWindow;
      const origMatchAll = clientsProto.matchAll;
      clientsProto.openWindow = async (url) => { calls.push({ api: "openWindow", url }); return null; };
      let wcProto = null;
      let origFocus = null;
      clientsProto.matchAll = async function (...args) {
        const cs = await origMatchAll.apply(this, args);
        // Patch the WindowClient prototype so navigate()'s returned client
        // also uses the recorded focus.
        if (!wcProto && cs.length) {
          wcProto = Object.getPrototypeOf(cs[0]);
          origFocus = wcProto.focus;
          wcProto.focus = async function () { calls.push({ api: "focus", url: this.url }); };
        }
        return cs;
      };
      let dispatched = false;
      try {
        const ns = await self.registration.getNotifications({ tag: ${JSON.stringify(tag)} });
        if (!ns.length) return { error: "notification not found" };
        dispatched = self.dispatchEvent(new NotificationEvent("notificationclick", { notification: ns[0] }));
        const results = await Promise.allSettled(pending);
        return { dispatched, settled: results.map((r) => r.status === "rejected" ? "rejected: " + (r.reason && (r.reason.name + ": " + r.reason.message) || String(r.reason)) : "fulfilled"), calls };
      } finally {
        proto.waitUntil = origWaitUntil;
        clientsProto.openWindow = origOpen;
        clientsProto.matchAll = origMatchAll;
        if (wcProto) wcProto.focus = origFocus;
      }
    })()`;
    const clickResult = await swEvaluate(await swWsUrl(arm), clickExpr);
    log(`  notificationclick dispatched in real SW context: ${JSON.stringify({ dispatched: clickResult.dispatched, settled: clickResult.settled })}`);
    log(`  shipped handler client calls (openWindow/focus proxied, navigate real): ${JSON.stringify(clickResult.calls)}`);
    for (const call of clickResult.calls ?? []) {
      if (call.api === "openWindow") {
        const p = await context.newPage();
        await p.goto(call.url);
        log(`  materialized openWindow -> real new tab: ${p.url()}`);
      } else if (call.api === "focus") {
        const p = context.pages().find((p) => p.url() === call.url);
        if (p) await p.bringToFront();
      }
    }
    await settle(context);
    const after = await snapshot(context);
    log(`  tabs AFTER click:  ${JSON.stringify(after)}`);
    const opened = after.length - before.length;
    const repurposed = before.filter((u, i) => after[i] !== undefined && after[i] !== u && !u.includes("/ask/") && !u.includes("/approve/"));
    log(`  observed: newTabs=${opened} repurposedExistingTabs=${JSON.stringify(repurposed)}`);
    return { label, before, after, opened, repurposed };
  }

  const results = [];
  const askUrl = "ask/question%3A1#gatewayUrl=wss%3A%2F%2Fgateway.example";
  const approveUrl = "approve/exec%3A1#gatewayUrl=wss%3A%2F%2Fgateway.example";

  await chat.screenshot({ path: path.join(EVID, `${arm}-0-chat-before.png`) });
  log(`  screenshot: ${EVID}/${arm}-0-chat-before.png`);

  results.push(await pushAndClick("question doc target + unrelated chat tab", askUrl, "proof-ask"));
  await shootPages(context, `${arm}-1-after-ask`);

  results.push(await pushAndClick("approval doc target + unrelated tabs", approveUrl, "proof-approve"));
  await shootPages(context, `${arm}-2-after-approve`);

  results.push(await pushAndClick("question doc target + matching doc tab (reuse must stay)", askUrl, "proof-ask-reuse"));
  await shootPages(context, `${arm}-3-after-ask-reuse`);

  results.push(await pushAndClick("SPA chat target (rank-0 reuse must stay)", "chat?session=7", "proof-spa"));
  await shootPages(context, `${arm}-4-after-spa`);

  await cdp.detach();
  await context.close();
  return results;
}

function verdicts(arm, results) {
  const r = results;
  const checks = [];
  const isDoc = (u) => u.includes("/ask/") || u.includes("/approve/");
  if (arm === "old") {
    checks.push(["BUG reproduced: chat tab repurposed to /ask doc", r[0].opened === 0 && isDoc(r[0].after[0])]);
    checks.push(["BUG reproduced: tab repurposed to /approve doc", r[1].opened === 0 && r[1].after.some(isDoc)]);
  } else {
    checks.push(["FIXED: /ask opens NEW tab, chat tab untouched", r[0].opened === 1 && r[0].after[0] === r[0].before[0] && isDoc(r[0].after[1])]);
    checks.push(["FIXED: /approve opens NEW tab, existing tabs untouched", r[1].opened === 1 && r[1].before.every((u, i) => r[1].after[i] === u) && isDoc(r[1].after[r[1].after.length - 1])]);
    checks.push(["FIXED: matching /ask doc tab reused, no new tab", r[2].opened === 0]);
    checks.push(["FIXED: SPA chat target still reuses a tab, no new tab", r[3].opened === 0 && r[3].after.some((u) => u.includes("chat?session=7"))]);
  }
  for (const [name, ok] of checks) log(`[${arm}] ${ok ? "PASS" : "FAIL"} — ${name}`);
  return checks.map(([name, ok]) => ({ arm, name, ok }));
}

const main = async () => {
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  log(`fixture server: ${ORIGIN}/{old,fixed}/  (sw.js served byte-for-byte from git)`);
  log(`OLD sw.js sha256 source: git show origin/main:ui/public/sw.js`);
  log(`FIXED sw.js sha256 source: PR branch fix/standalone-doc-notification-target-210406 (commit cc5caa6d12f)`);
  const browser = await chromium.launch({
    executablePath: exePath(),
    headless: true,
    args: ["--remote-debugging-port=9333"],
  });
  log(`browser: ${browser.version()} (${exePath()})`);
  const all = {};
  const checks = [];
  for (const arm of ["old", "fixed"]) {
    all[arm] = await runArm(browser, arm);
    checks.push(...verdicts(arm, all[arm]));
  }
  await browser.close();
  server.close();
  const failed = checks.filter((c) => !c.ok);
  log(`\n==== SUMMARY: ${checks.length - failed.length}/${checks.length} checks passed ====`);
  fs.writeFileSync(path.join(EVID, "results.json"), JSON.stringify({ checks, runs: all }, null, 2));
  fs.writeFileSync(path.join(EVID, "run-log.txt"), logLines.join("\n") + "\n");
  if (failed.length) process.exitCode = 1;
};

main().catch((e) => {
  console.error(e);
  fs.writeFileSync(path.join(EVID, "run-log.txt"), logLines.join("\n") + "\nERROR: " + (e?.stack || e) + "\n");
  server.close();
  process.exit(1);
});