// Use the compiled mobile bundle in Chromium. Simulate only the Capacitor HTTP bridge.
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
const bundle = resolve(process.env.KARMA_TEST_BUNDLE || "mobile-dist");
const pool = new Pool({ connectionString: db.href });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const uid = randomUUID(), fam = randomUUID(), username = "qa" + uid.slice(0, 8), password = randomUUID() + "Aa1!";
try {
  await pool.query('INSERT INTO "User" (id, username, password, email, "updatedAt") VALUES ($1,$2,$3,$4,NOW())',
    [uid, username, await bcrypt.hash(password, 10), username + "@example.invalid"]);
  await pool.query('INSERT INTO "Fam" (id,name,"ownerId","updatedAt") VALUES ($1,$2,$3,NOW())', [fam, "Study lab", uid]);
  await pool.query('INSERT INTO "FamMembership" (id,"userId","famId",role) VALUES ($1,$2,$3,\'OWNER\')', [randomUUID(), uid, fam]);
  const page = await browser.newPage({ baseURL: base.origin, viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(10000);
  await page.route("**/*", route => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== base.origin) return route.abort();
    if (pathname.startsWith("/api/")) return route.continue();
    if (["/index.html", "/app.css", "/app.js"].includes(pathname)) return route.fulfill({ path: resolve(bundle, pathname.slice(1)) });
    return route.fulfill({ status: 204 });
  });
  await page.addInitScript(() => {
    const send = window.fetch.bind(window);
    window.samples = [];
    window.Capacitor = {
      PluginHeaders: [{ name: "KarmaApi", methods: [{ name: "request", rtype: "promise" }] }],
      async nativePromise(plugin, method, input) {
        if (plugin !== "KarmaApi" || method !== "request" || !input.path.startsWith("/api/")) throw Error("Unsupported");
        if (sessionStorage.offline) throw Error("Offline");
        const headers = { "Content-Type": "application/json" };
        if (input.account) headers["X-Karma-Account"] = input.account;
        const response = await send(input.path, { method: input.method, body: input.body, headers });
        const body = await response.text();
        window.samples.push({ pull: input.path.startsWith("/api/sync/pull?"), bytes: new TextEncoder().encode(body).length });
        return { body, status: response.status };
      },
    };
  });
  await page.goto("/index.html");
  await page.locator('[name="username"]').fill(username);
  await page.locator("#mobile-password").fill(password);
  const button = name => page.getByRole("button", { name, exact: true });
  let start = performance.now();
  await button("Sign in").click();
  await button("Account and appearance").waitFor();
  const cold = Math.round(performance.now() - start);
  await button("Synced").waitFor();
  const samples = await page.evaluate(() => { sessionStorage.offline = "1"; return window.samples; });
  assert.equal(samples.filter(s => s.pull).length, 1);
  start = performance.now();
  await page.reload();
  await button("Account and appearance").waitFor();
  const warm = Math.round(performance.now() - start);
  const offlineFailure = page.getByRole("button", { name: /^(Sync failed|Sync delayed)$/ });
  await offlineFailure.waitFor();
  await offlineFailure.click();
  const panel = page.getByRole("dialog", { name: "Sync needs attention" });
  await panel.waitFor();
  assert.equal(await panel.evaluate(node => {
    if (node.parentElement !== document.body || !node.matches(":modal")) return false;
    const blocker = document.createElement("div");
    Object.assign(blocker.style, { position: "fixed", inset: "0", zIndex: "2147483647", background: "black", pointerEvents: "auto" });
    document.body.append(blocker);
    try {
      const bounds = node.getBoundingClientRect();
      if (bounds.left < -1 || bounds.right > innerWidth + 1 || bounds.top < -1 || bounds.bottom > innerHeight + 1) return false;
      return [...node.querySelectorAll('h3, button[aria-label="Close sync diagnostics"]')].length === 2
        && [...node.querySelectorAll('h3, button[aria-label="Close sync diagnostics"]')].every(target => {
          const rect = target.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
          return rect.width > 0 && rect.height > 0 && !!hit && target.contains(hit);
        });
    } finally { blocker.remove(); }
  }), true, "sync diagnostics must be visible and above even maximal-z-index dashboard content");
  console.log("Mobile sync dialog is unobstructed in Chromium top layer");
  assert.equal(await panel.evaluate(node => node.parentElement === document.body), true);
  await panel.getByRole("button", { name: "Close sync diagnostics" }).click();
  await button("Focus").click();
  const focusScreen = page.locator('.mobile-screen[data-view="focus"]');
  const focusSurface = focusScreen.locator('[data-focus-surface]');
  const assertFits = async () => {
    const sizes = await focusSurface.evaluate(node => ({ content: node.scrollWidth, width: node.clientWidth,
      screen: node.closest('.mobile-screen').scrollWidth, screenWidth: node.closest('.mobile-screen').clientWidth,
      document: document.documentElement.scrollWidth, viewport: document.documentElement.clientWidth }));
    assert.ok(sizes.content <= sizes.width + 1 && sizes.screen <= sizes.screenWidth + 1 && sizes.document <= sizes.viewport + 1,
      `Focus horizontal overflow: ${JSON.stringify(sizes)}`);
  };
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    await focusSurface.getByRole("button", { name: "Timer", exact: true }).click();
    await assertFits();
    await focusSurface.getByRole("button", { name: "Audio", exact: true }).click();
    await assertFits();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await focusSurface.getByRole("button", { name: "Timer", exact: true }).click();
  console.log("Focus Timer and Audio fit 320, 390 and 430px viewports");
  start = performance.now();
  await button("Fam").click();
  await page.getByText("Last synced Fams · Study lab").waitFor();
  const famMs = Math.round(performance.now() - start);
  start = performance.now();
  await button("Account and appearance").click();
  await button("Account settings").click();
  await page.getByText("Username: " + username, { exact: true }).waitFor();
  assert.equal(await button("Save credentials").count(), 0);
  console.log({ coldLoginMs: cold, warmShellMs: warm, famMs, profileMs: Math.round(performance.now() - start),
    completedRequests: samples.length, pulls: samples.filter(s => s.pull).length, bytes: samples.reduce((n,s) => n + s.bytes, 0) });
} finally {
  await browser.close();
  await pool.query('DELETE FROM "Fam" WHERE id=$1 AND "ownerId"=$2', [fam, uid]);
  await pool.query('DELETE FROM "User" WHERE id=$1', [uid]);
  await pool.end();
}
