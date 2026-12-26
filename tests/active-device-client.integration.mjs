// Real web + compiled mobile JavaScript; only the native HTTP bridge is simulated.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { Pool } from "pg";
import bcrypt from "bcryptjs";
const base = new URL(process.env.KARMA_TEST_ORIGIN);
const db = new URL(process.env.KARMA_TEST_DATABASE_URL);
assert.equal(base.hostname, "127.0.0.1");
assert.equal(db.hostname, "127.0.0.1");
assert.equal(db.pathname, "/karma_test");
const pool = new Pool({ connectionString: db.href });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const uid = randomUUID(), username = "owner" + uid.slice(0, 8), password = randomUUID() + "Aa1!";
const bundle = resolve(process.env.KARMA_TEST_BUNDLE || "mobile-dist");
try {
  await pool.query('INSERT INTO "User" (id, username, password, email, "updatedAt") VALUES ($1,$2,$3,$4,NOW())', [uid, username, await bcrypt.hash(password,10), username+"@example.invalid"]);
  const web = await browser.newContext({ baseURL: base.origin, viewport: { width: 1280, height: 900 } });
  const mobile = await browser.newContext({ baseURL: base.origin, viewport: { width: 390, height: 844 } });
  for (const context of [web,mobile]) {
    const response = await context.request.post("/api/auth/credentials-login", { data: { username, password } });
    assert.equal(response.status(), 200);
  }
  const page = await web.newPage();
  const phone = await mobile.newPage();
  for (const p of [page,phone]) p.setDefaultTimeout(30_000);
  // Test fixtures only: record control-flow metadata, never cookies, proof
  // headers, response bodies, raw URLs, or credential values.
  const traces = new Map();
  for (const [label, p] of [["web", page], ["android", phone]]) {
    const trace = { responses: [], failed: [], errors: [] };
    traces.set(p, { label, trace });
    const routeName = value => {
      const url = new URL(value);
      if (url.origin !== base.origin) return null;
      return ["/api/session/active-device", "/api/sync/pull", "/api/sync/push",
        "/api/sync/realtime-token", "/api/mobile/health", "/api/assistant/sessions"].includes(url.pathname) ? url.pathname : null;
    };
    const add = (list, item) => { list.push(item); if (list.length > 30) list.shift(); };
    p.on("response", response => {
      const path = routeName(response.url());
      if (path) add(trace.responses, { path, method: response.request().method(), status: response.status() });
    });
    p.on("requestfailed", request => {
      const path = routeName(request.url());
      if (path) add(trace.failed, { path, method: request.method() });
    });
    p.on("pageerror", error => {
      // Only the exception class and a bounded category, not raw error text.
      const message = error.message || "";
      const category = /illegal invocation/i.test(message) ? "illegal-invocation" :
        /hydration/i.test(message) ? "hydration" : /maximum update depth/i.test(message) ? "render-loop" :
        /indexeddb/i.test(message) ? "indexeddb" : /web lock|lockmanager/i.test(message) ? "web-lock" : "other";
      add(trace.errors, { name: error.name, category });
    });
  }
  async function waitSynced(p, stage) {
    try {
      await p.getByRole("button", {name:"Synced",exact:true}).waitFor();
    } catch (error) {
      const state = await p.evaluate(() => {
        const gate = document.querySelector("[data-active-device-gate]");
        return { path: location.pathname, gate: gate?.getAttribute("data-active-device-gate") ?? null,
          gateStatus: gate?.querySelector('[role="status"]')?.textContent ?? null,
          badges: [...document.querySelectorAll(".field-sync-badge")].map(b => ({ text: b.textContent?.trim(), visible: b.getClientRects().length > 0 })),
          online: navigator.onLine, secureContext: isSecureContext, webLocks: !!navigator.locks };
      }).catch(() => ({ unavailable: true }));
      const owner = await pool.query('SELECT "kind", "expiresAt" > clock_timestamp() AS live FROM "ActiveDeviceLease" WHERE "userId"=$1', [uid]);
      console.error("ACTIVE_DEVICE_STARTUP_DIAGNOSTICS", JSON.stringify({ stage, ...traces.get(p), state, owner: owner.rows }, null, 2));
      throw error;
    }
  }
  await phone.route("**/*", route => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== base.origin) return route.abort();
    if (pathname.startsWith("/api/")) return route.continue();
    if (["/index.html","/app.css","/app.js"].includes(pathname)) return route.fulfill({path:resolve(bundle,pathname.slice(1))});
    return route.fulfill({status:204});
  });
  await phone.addInitScript(account => {
    localStorage.setItem("karma.mobile.account", account);
    const send = window.fetch.bind(window);
    window.Capacitor = {
      PluginHeaders: [{name:"KarmaApi",methods:[{name:"request",rtype:"promise"}]}],
      async nativePromise(plugin,method,input) {
        if (plugin !== "KarmaApi" || method !== "request") throw Error("Unsupported simulated plugin");
        const headers = {"Content-Type":"application/json"};
        if(input.account) headers["X-Karma-Account"] = input.account;
        if(input.deviceKey) headers["X-Karma-Device-Key"] = input.deviceKey;
        if(input.leaseId) headers["X-Karma-Lease"] = input.leaseId;
        const r = await send(input.path,{method:input.method,body:input.body,headers});
        return {status:r.status,body:await r.text()};
      },
    };
  }, uid);
  await page.goto("/dashboard");
  await waitSynced(page, "web-initial");
  const first = await pool.query('SELECT "kind", "leaseId" FROM "ActiveDeviceLease" WHERE "userId"=$1',[uid]);
  assert.equal(first.rows[0]?.kind,"web");
  await page.reload();
  await waitSynced(page, "web-refresh");
  const refreshed = await pool.query('SELECT "leaseId" FROM "ActiveDeviceLease" WHERE "userId"=$1',[uid]);
  assert.equal(refreshed.rows[0]?.leaseId,first.rows[0]?.leaseId,"refresh must retain ownership fence");
  await phone.goto("/index.html");
  await phone.getByText("Karma is active on another website or device. Release it there before continuing.").waitFor();
  assert.equal(await phone.getByRole("button",{name:"Account and appearance"}).count(),0);
  await page.locator("summary").filter({hasText:/^Account$/}).click();
  await page.getByRole("button",{name:"Release this device"}).click();
  await page.getByRole("heading",{name:"Device released"}).waitFor();
  await phone.getByRole("button",{name:"Retry device access"}).click();
  await waitSynced(phone, "android-after-release");
  const second = await pool.query('SELECT "kind", "leaseId" FROM "ActiveDeviceLease" WHERE "userId"=$1',[uid]);
  assert.equal(second.rows[0]?.kind,"android");
  assert.notEqual(second.rows[0]?.leaseId,first.rows[0]?.leaseId);
  await page.getByRole("button",{name:"Retry device access"}).click();
  await page.getByText("Karma is active on your phone. Release it there before continuing.").waitFor();
  assert.equal(await page.getByRole("button",{name:"Synced",exact:true}).count(),0);
  // Force expiry in the disposable DB; a protected request must cause the
  // phone gate to unmount the dashboard even before its next heartbeat.
  await pool.query(`UPDATE "ActiveDeviceLease" SET "expiresAt"=clock_timestamp()-interval '1 second' WHERE "userId"=$1`,[uid]);
  await phone.evaluate(async account => { await fetch("/api/sync/realtime-token", {headers:{"X-Karma-Account":account}}); },uid);
  await phone.getByRole("heading",{name:"Karma is unavailable on this device"}).waitFor();
  assert.equal(await phone.getByRole("button",{name:"Account and appearance"}).count(),0);
  await page.getByRole("button",{name:"Retry device access"}).click();
  await waitSynced(page, "web-reacquire");
  console.log("PASS: web and compiled Android gate, refresh fence, explicit handoff, reverse blocking and stale-device UI rejection");
  // Real elapsed time spans the former 60-second recovery interval. Count
  // control-plane renewals separately from application data synchronization.
  // Realtime is intentionally disabled by the disposable runner.
  await page.waitForTimeout(2000);
  const idle = { pulls: 0, pushes: 0, renewals: 0 };
  const observe = request => {
    const url = new URL(request.url());
    if (url.origin !== base.origin) return;
    if (url.pathname === "/api/sync/pull") idle.pulls++;
    if (url.pathname === "/api/sync/push") idle.pushes++;
    if (url.pathname === "/api/session/active-device") {
      try { if (request.postDataJSON()?.action === "renew") idle.renewals++; } catch { /* no body logging */ }
    }
  };
  page.on("request", observe);
  try {
    await page.waitForTimeout(65_000);
    assert.equal(await page.getByRole("button", {name:"Synced",exact:true}).isVisible(), true, "idle owner remains active");
    assert.equal(idle.pulls, 0, "healthy idle owner must not pull");
    assert.equal(idle.pushes, 0, "healthy idle owner must not push");
    assert.ok(idle.renewals >= 1, "ownership heartbeat must remain active");
    console.log("PASS: 65-second idle network measurement", idle);
  } finally { page.off("request", observe); }

  // Realtime transport is simulated; the real Supabase JS client, ownership
  // gate, IndexedDB and authenticated pull still execute in Chromium.
  const realtimeOrigin = "https://karma-realtime-fixture.supabase.co";
  const token = [Buffer.from(JSON.stringify({alg:"HS256",typ:"JWT"})).toString("base64url"), Buffer.from(JSON.stringify({role:"authenticated",exp: Math.floor(Date.now()/1000)+300})).toString("base64url"), "fixture"].join(".");
  let joined = 0, socket, topic, joinRef, arrayFormat = false;
  const sendMessage = (ref, event, payload, messageTopic = topic) => {
    assert.ok(socket, "mock channel exists");
    socket.send(JSON.stringify(arrayFormat ? [joinRef,ref,messageTopic,event,payload] : {join_ref:joinRef,ref,topic:messageTopic,event,payload}));
  };
  await page.route("**/api/sync/realtime-token", async route => {
    const real = await route.fetch();
    assert.equal(real.status(), 200, "real token admission remains enforced");
    await route.fulfill({status:200,json:{enabled:true,url:realtimeOrigin,anonKey:"sb_publishable_fixture",token,expiresAt:Date.now()+300000}});
  });
  await page.routeWebSocket("wss://karma-realtime-fixture.supabase.co/**", ws => {
    socket = ws;
    ws.onMessage(message => {
      if (typeof message !== "string") return;
      const raw = JSON.parse(message);
      arrayFormat = Array.isArray(raw);
      const m = arrayFormat ? {join_ref:raw[0],ref:raw[1],topic:raw[2],event:raw[3],payload:raw[4]} : raw;
      if (m.event === "phx_join") {
        topic = m.topic; joinRef = m.join_ref ?? m.ref; joined++;
        sendMessage(m.ref,"phx_reply",{status:"ok",response:{}},m.topic);
      } else if (m.event === "heartbeat" || m.event === "phx_leave" || m.event === "access_token") {
        sendMessage(m.ref,"phx_reply",{status:"ok",response:{}},m.topic);
      }
    });
  });
  let pulls = 0;
  const countPulls = request => { if (new URL(request.url()).pathname === "/api/sync/pull") pulls++; };
  page.on("request",countPulls);
  try {
    // Warm reload: existing daily log, no artificial broadcasts during startup.
    await page.reload(); await waitSynced(page,"realtime-startup");
    await page.getByRole("button",{name:"Synced",exact:true}).click();
    await page.locator("#sync-diagnostics").getByText("connected",{exact:true}).waitFor();
    await page.getByRole("button",{name:"Close sync diagnostics"}).click();
    await page.waitForTimeout(600);
    assert.ok(joined >= 1,"Realtime fixture joined");
    assert.equal(pulls,1,"healthy subscribed-before-pull startup must pull once");
    // A real broadcast hint still triggers a real incremental pull.
    const invalidationPull = page.waitForResponse(r => new URL(r.url()).pathname === "/api/sync/pull" && r.ok());
    sendMessage(null,"broadcast",{type:"broadcast",event:"sync-invalidate",payload:{kind:"invalidate"}});
    await invalidationPull;
    await page.waitForTimeout(400);
    assert.equal(pulls,2,"broadcast triggers one additional pull");
    console.log("PASS: simulated enabled Realtime startup",{startupPulls:1,invalidationPulls:1});
  } finally { page.off("request",countPulls); }
} finally { await browser.close(); await pool.end(); }
