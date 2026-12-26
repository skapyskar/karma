// Focused mobile-browser acceptance for the sync failure panel.
// The disposable account is seeded only in karma_test, then authenticates via the real login route.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { chromium } from "playwright-core";
import { Pool } from "pg";

const origin = new URL(process.env.KARMA_TEST_ORIGIN ?? "");
const databaseUrl = new URL(process.env.KARMA_TEST_DATABASE_URL ?? "");
assert.ok(["127.0.0.1", "localhost"].includes(origin.hostname), "Browser acceptance must target loopback");
assert.ok(["127.0.0.1", "localhost"].includes(databaseUrl.hostname) && databaseUrl.pathname === "/karma_test",
  "Browser sync diagnostics acceptance requires the explicitly disposable local karma_test database");

const pool = new Pool({ connectionString: databaseUrl.href });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/usr/bin/chromium" });
const context = await browser.newContext({ baseURL: origin.origin, timezoneId: "Asia/Kolkata", viewport: { width: 390, height: 844 } });
const userId = `syncdiag_${randomUUID()}`;
const username = `diag${randomUUID().replaceAll("-", "").slice(0, 20)}`;
const password = `${randomUUID()}aZ!1`;

try {
  const passwordHash = await bcrypt.hash(password, 10);
  await pool.query(
    'INSERT INTO "User" ("id", "username", "password", "email", "name", "createdAt", "updatedAt") VALUES ($1,$2,$3,$4,$5,NOW(),NOW())',
    [userId, username, passwordHash, `${username}@example.invalid`, "Sync diagnostics browser fixture"],
  );

  await pool.query(`INSERT INTO "Task" (id, "userId", title, type, "repeatDays", "plannedDate", "updatedAt")
      VALUES ($1,$2,'Monday reading','WEEKLY','1',NOW(),NOW()),($3,$2,'Tuesday tea','WEEKLY','2',NOW(),NOW())`,
    [randomUUID(), userId, randomUUID()]);
  const readiness = await context.request.get("/api/mobile/health");
  assert.equal(readiness.status(), 200, "isolated backend should be ready");
  assert.deepEqual(await readiness.json(), { status: "ready" });
  const login = await context.request.post("/api/auth/credentials-login", { data: { username, password } });
  assert.equal(login.status(), 200, "seeded fixture must authenticate through the normal credentials route");
  assert.equal((await login.json()).userId, userId);

  const page = await context.newPage();
  await page.route("**/api/sync/pull*", route => route.abort("failed"));
  const hydrationErrors = [];
  page.on("pageerror", error => { if (/hydration|react error #418/i.test(error.message)) hydrationErrors.push(error.name); });
  const started = performance.now();
  await page.goto("/dashboard");
  const failedBadge = page.getByRole("button", { name: "Sync failed", exact: true });
  await failedBadge.waitFor();
  console.log("Dashboard to initial sync status (ms)", Math.round(performance.now() - started));
  await failedBadge.click();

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
  assert.equal(await panel.evaluate(node => node.parentElement === document.body), true, "diagnostics must escape header stacking context");
  assert.equal(await panel.evaluate(node => {
    const heading = node.querySelector('h3');
    const rect = heading.getBoundingClientRect();
    return node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  }), true, "dashboard must not cover diagnostics heading");
  await page.getByText(/could not be reached.*queued changes stay/i).waitFor();
  const report = panel.locator("pre");
  await panel.getByText("Safe diagnostics to share").click();
  const reportText = await report.textContent();
  assert.match(reportText, /Network: online/);
  assert.match(reportText, /Failure category: NETWORK/);
  assert.match(reportText, /Queued changes: 0/);
  assert.match(reportText, /Realtime: disabled|Realtime: checking|Realtime: reconnecting/);
  assert.doesNotMatch(reportText, new RegExp(username));
  assert.doesNotMatch(reportText, new RegExp(userId));
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: origin.origin });
  const copyButton = panel.getByRole("button", { name: "Copy diagnostics" });
  await copyButton.evaluate(button => {
    button.addEventListener("click", () => {
      window.__karmaReportAtCopy = button.closest("#sync-diagnostics").querySelector("pre").textContent;
    }, { capture: true, once: true });
  });
  await copyButton.click();
  await page.getByRole("status").filter({ hasText: "Safe diagnostics copied." }).waitFor();
  const copiedReport = await page.evaluate(() => navigator.clipboard.readText());
  const reportAtCopy = await page.evaluate(() => window.__karmaReportAtCopy);
  assert.ok(reportAtCopy);
  assert.equal(copiedReport, reportAtCopy, "clipboard must match the report displayed at click time");
  assert.doesNotMatch(copiedReport, new RegExp(username));
  assert.doesNotMatch(copiedReport, new RegExp(userId));

  await page.unroute("**/api/sync/pull*");
  await panel.getByRole("button", { name: "Retry sync" }).click();
  await page.getByRole("button", { name: "Synced", exact: true }).waitFor();
  assert.equal(await page.getByRole("dialog", { name: "Sync needs attention" }).count(), 0,
    "a successful authoritative pull clears the failure panel");
  const healthyBadge = page.getByRole("button", { name: "Synced", exact: true });
  await healthyBadge.click();
  const healthyPanel = page.getByRole("dialog", { name: "Synchronization status" });
  await healthyPanel.waitFor();
  const originalSyncViewport = page.viewportSize();
  try {
    for (const width of [320, 390, 430]) {
      await page.setViewportSize({ width, height: 720 });
      assert.equal(await healthyPanel.evaluate(node => {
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
    }
  } finally {
    if (originalSyncViewport) await page.setViewportSize(originalSyncViewport);
  }
  console.log("Healthy sync dialog remains above maximal-z-index content at 320, 390 and 430px");
  assert.match(await healthyPanel.innerText(), /Realtime/);
  await healthyPanel.getByText("Safe diagnostics to share").click();
  assert.doesNotMatch(await healthyPanel.locator("pre").textContent(), new RegExp(userId));
  await healthyPanel.getByRole("button", { name: "Close sync diagnostics" }).click();
  await page.route("**/api/sync/pull*", route => route.abort("failed"));
  await healthyBadge.click();
  await healthyPanel.getByRole("button", { name: "Sync now", exact: true }).click();
  await page.getByRole("button", { name: /^(Sync delayed|Sync failed)$/ }).waitFor();
  await page.unroute("**/api/sync/pull*");
  await page.getByRole("button", { name: "Synced", exact: true }).waitFor({ timeout: 15000 });
  console.log("Transient sync failure recovered without manual retry");
  let onlinePosts = 0;
  page.on("request", request => {
    if (request.url().endsWith("/api/assistant/chat")) onlinePosts++;
  });
  const ask = async text => {
    await page.getByRole("button", { name: "Assistant", exact: true }).click();
    const replies = page.locator(".field-assistant-messages .mobile-chat-reply");
    const before = await replies.count();
    await page.getByLabel("Assistant command").fill(text);
    await page.getByTitle("Send").click();
    await replies.nth(before).waitFor({ state: "attached", timeout: 8000 });
    await page.getByRole("button", { name: "Assistant", exact: true }).click();
    return replies.last().innerText();
  };
  const monday = await ask("what are my monday tasks?");
  assert.match(monday, /Monday reading/);
  assert.doesNotMatch(monday, /Tuesday tea/);
  const habits = await ask("what are my habits?");
  assert.match(habits, /Tuesday tea/);
  assert.match(habits, /Monday reading/);
  assert.match(await ask("start a focus timer of 25 mins"), /started.*25/i);
  await page.getByRole("button", { name: "Focus", exact: true }).press("Enter");
  const timer = page.locator('[data-focus-state="running"]');
  await timer.waitFor();
  assert.match(await timer.innerText(), /2[45]:[0-5]\d/);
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
  assert.match(await ask("start a focus timer of 25 mins"), /already running/i);
  assert.match(await ask("pause my focus timer"), /paused/i);
  assert.match(await ask("start a focus timer of 25 mins"), /paused/i);
  assert.match(await ask("stop my focus timer"), /stopped|reset/i);
  assert.match(await ask("how much time is left on my focus timer?"), /active focus session/i);
  assert.equal(onlinePosts, 0);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM "Task" WHERE "userId"=$1 AND NOT "isCompleted"', [userId])).rows[0].n, 2);
  console.log("Skar UI passed Monday recurrence, habits, Focus state, duplicate guard, pause and stop without chat API calls");
  const work = await page.evaluate(async account => {
    let scans = 0;
    const original = IDBObjectStore.prototype.getAll;
    IDBObjectStore.prototype.getAll = function (...args) {
      if (this.name === "tasks") scans++;
      return original.apply(this, args);
    };
    try {
      const burst = async domains => {
        scans = 0;
        for (let i = 0; i < 10; i++) window.dispatchEvent(new CustomEvent("karma:sync-updated", { detail: { userId: account, domains } }));
        await new Promise(resolve => setTimeout(resolve, 300));
        return scans;
      };
      return { idle: await burst([]), dirty: await burst(["tasks"]) };
    } finally { IDBObjectStore.prototype.getAll = original; }
  }, userId);
  console.log("Ten idle and ten dirty events, task scans", work, "hydration errors", hydrationErrors.length);
  assert.deepEqual(work, { idle: 0, dirty: 1 });
  assert.deepEqual(hydrationErrors, []);
  await page.close();
  console.log("Browser sync diagnostics acceptance passed: authenticated failure, safe report, explicit retry and recovery.");
} finally {
  await context.close();
  await browser.close();
  await pool.query('DELETE FROM "User" WHERE "id"=$1', [userId]);
  await pool.end();
}
