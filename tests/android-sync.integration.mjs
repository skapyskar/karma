// Use a disposable emulator, loopback HTTPS mobile build, and isolated web test backend.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { chromium, request } from "playwright-core";

const app = "com.karma.app";
const serial = process.env.KARMA_TEST_EMULATOR;
assert.match(serial ?? "", /^emulator-\d+$/);
const origin = new URL(process.env.KARMA_TEST_ORIGIN);
assert.equal(origin.hostname, "127.0.0.1");
const adb = (...args) => execFileSync("adb", ["-s", serial, ...args], { encoding: "utf8" }).trim();
const connections = [];
const port = process.env.KARMA_WEBVIEW_DEBUG_PORT ?? "9227";

async function until(fn, message) {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const result = await fn();
      if (result) return result;
    } catch { /* WebView may still be starting. */ }
    await wait(500);
  }
  throw new Error(message);
}

async function open() {
  adb("shell", "am", "start", "-n", app + "/.MainActivity");
  const processId = await until(() => adb("shell", "pidof", app).split(" ")[0], "App process missing");
  adb("forward", "tcp:" + port, "localabstract:webview_devtools_remote_" + processId);
  const browser = await until(async () => {
    const response = await fetch("http://127.0.0.1:" + port + "/json");
    if ((await response.json()).length) return chromium.connectOverCDP("http://127.0.0.1:" + port, { noDefaults: true });
  }, "WebView debug endpoint missing");
  connections.push(browser);
  return browser.contexts()[0].pages()[0];
}

const lossTrace = process.env.KARMA_TEST_LOSS_TRACE;
const web = await request.newContext({ baseURL: origin.href });
const username = "qa" + randomUUID().replaceAll("-", "").slice(0, 12);
const password = randomUUID() + "Za1!";
const title = "Cross-device acceptance";
try {
  assert.equal(adb("shell", "pm", "clear", app), "Success");
  assert.equal((await web.post("/api/auth/signup", { data: { username, password } })).status(), 200);
  const created = await web.post("/api/tasks/create", { data: { title, type: "DAILY", tier: "A",
    frequency: 2, venue: "SJT423", scheduledDate: new Date().toISOString() } });
  assert.equal(created.status(), 200);
  const task = (await created.json()).task;
  let page = await open();
  await offline();
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await page.getByRole("alert").getByText(/You're offline/).waitFor();
  online();
  await page.waitForFunction(() => navigator.onLine);
  await page.getByLabel("Username").fill(username);
  const passwordField = page.getByLabel("Password", { exact: true });
  await passwordField.fill(password);
  await page.getByRole("button", { name: "Show password" }).click();
  assert.equal(await passwordField.getAttribute("type"), "text");
  await page.getByRole("button", { name: "Hide password" }).click();
  assert.equal(await passwordField.getAttribute("type"), "password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const row = () => page.locator(`[data-task-id="${task.id}"]`);
  await row().getByText("0/2", { exact: true }).waitFor();
  await row().getByText("SJT423", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Account and appearance" }).click();
  await page.getByRole("button", { name: "Themes and appearance", exact: true }).click();
  assert.equal(await page.locator(".theme-choice").count(), 21);
  await page.getByRole("button", { name: "Turquoise, dark theme" }).click();
  assert.equal(await page.locator("html").getAttribute("data-skin"), "turquoise-01");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  const tabs = page.getByRole("navigation", { name: "Karma tabs" });
  await tabs.getByRole("button", { name: "Analysis", exact: true }).click();
  await page.getByRole("heading", { name: "Analysis" }).waitFor();
  await page.getByRole("progressbar", { name: "Progress to next level" }).waitFor();
  await tabs.getByRole("button", { name: "Tasks", exact: true }).click();
  await page.getByRole("region", { name: "Tasks", exact: true }).waitFor();
  assert.equal(await page.getByRole("region", { name: "Today", exact: true }).count(), 0);
  assert.equal(await page.evaluate(() => window.scrollY), 0);
  await tabs.getByRole("button", { name: "Focus", exact: true }).click();
  await page.getByRole("button", { name: "15 min", exact: true }).click();
  await page.getByText("15:00", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Start focus", exact: true }).click();
  await page.getByText(/^14:[0-5]\d$/).waitFor();
  await page.getByRole("button", { name: "Pause timer", exact: true }).click();
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await page.getByText("15:00", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Audio", exact: true }).click();
  await page.getByRole("button", { name: "Play music" }).click();
  await page.getByRole("button", { name: "Pause music" }).waitFor();
  adb("shell", "input", "keyevent", "KEYCODE_HOME");
  const hasActivePlayer = () => {
    const sessions = adb("shell", "dumpsys", "media_session");
    const karmaSession = sessions.split(/\n {4}\S/).find(block => block.includes("package=com.karma.app\n"));
    return /PlaybackState \{state=(?:PLAYING\(3\)|3),/.test(karmaSession ?? "");
  };
  await until(hasActivePlayer, "Karma has no playing MediaSession after pressing Home");
  await wait(2000);
  assert.ok(hasActivePlayer(), "Karma stopped playing while in the background");
  adb("shell", "am", "start", "-n", app + "/.MainActivity");
  await page.getByRole("button", { name: "Pause music" }).click();
  await tabs.getByRole("button", { name: "Today", exact: true }).click();
  adb("shell", "cmd", "connectivity", "airplane-mode", "enable");
  adb("shell", "svc", "wifi", "disable");
  await page.waitForFunction(() => !navigator.onLine);
  await row().getByRole("button", { name: "Log completion 1" }).click({ force: true });
  await row().getByText("1/2", { exact: true }).waitFor();
  await row().getByText("Pending sync", { exact: true }).waitFor();
  await page.getByRole("navigation", { name: "Karma tabs" }).getByRole("button", { name: "Assistant", exact: true }).click();
  const command = page.getByRole("textbox", { name: "Assistant command" });
  await command.waitFor();
  await page.getByRole("button", { name: "Show today’s tasks", exact: true }).click();
  await page.getByText(new RegExp(`${title} \\(1/2\\)`)).waitFor();
  adb("shell", "am", "force-stop", app);
  page = await open();
  await row().getByText("1/2", { exact: true }).waitFor();
  await row().getByText("Pending sync", { exact: true }).waitFor();
  assert.equal(await page.locator("html").getAttribute("data-skin"), "turquoise-01");
  assert.equal(await page.evaluate(async () => (await fetch("/mascots/themes/turquoise-01/skar.svg")).status), 200);
  adb("shell", "cmd", "connectivity", "airplane-mode", "disable");
  adb("shell", "svc", "wifi", "enable");
  await row().getByText("Pending sync", { exact: true }).waitFor({ state: "hidden", timeout: 60000 });
  const session = await (await web.get("/api/auth/session")).json();
  const state = await (await web.get("/api/sync/pull", { headers: { "X-Karma-Account": session.user.id } })).json();
  const serverTask = state.tasks.find(t => t.id === task.id);
  assert.equal(serverTask.completedFrequency, 1);
  assert.equal(state.user.xp, 30);
  assert.equal(state.user.coins, 3);
  assert.equal(state.user.streakDays, 1);
  assert.equal(state.dayLogs[0].totalXP, 30);
  assert.equal(state.dayLogs[0].tasksDone, 0);
  if (lossTrace) {
    const trace = readFileSync(lossTrace, "utf8").trim().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(trace.slice(0, 2).map(e => e.dropped), [true, false]);
    assert.equal(trace[0].mutationId, trace[1].mutationId);
  }

  const conflictTitle = "Updated on web";
  const headers = { "X-Karma-Account": session.user.id };
  async function offline() {
    adb("shell", "cmd", "connectivity", "airplane-mode", "enable");
    adb("shell", "svc", "wifi", "disable");
    await page.waitForFunction(() => !navigator.onLine);
  }
  function online() {
    adb("shell", "cmd", "connectivity", "airplane-mode", "disable");
    adb("shell", "svc", "wifi", "enable");
  }
  await offline();
  await row().getByRole("button", { name: "Undo completion 1" }).click({ force: true });
  await row().getByText("0/2", { exact: true }).waitFor();
  assert.equal((await web.patch("/api/tasks/update", { data: { taskId: task.id, title: conflictTitle,
    expectedVersion: serverTask.version } })).status(), 200);
  online();
  await page.getByRole("button", { name: "Keep Server" }).click({ timeout: 60000 });
  await row().getByText(conflictTitle, { exact: true }).waitFor();
  await row().getByText("1/2", { exact: true }).waitFor();
  await offline();
  await row().getByText(conflictTitle, { exact: true }).click({ force: true });
  page.once("dialog", dialog => void dialog.accept());
  await page.getByRole("dialog", { name: "Edit task" }).getByRole("button", { name: "Delete" }).click();
  await row().waitFor({ state: "hidden" });
  adb("shell", "am", "force-stop", app);
  page = await open();
  await page.getByText(/Offline.*\(1\)/).waitFor();
  assert.equal(await row().count(), 0);
  online();
  await page.getByRole("button", { name: "Synced", exact: true }).waitFor({ timeout: 60000 });
  const deleted = await (await web.get("/api/sync/pull", { headers })).json();
  assert.ok(deleted.deletedTaskIds.includes(task.id));
  assert.equal(deleted.user.xp, 0);
  assert.equal(deleted.user.coins, 0);
  if (process.env.KARMA_TEST_MIC_PERMISSION === "1") {
    await page.getByRole("navigation", { name: "Karma tabs" }).getByRole("button", { name: "Assistant" }).click();
    async function permissionButton(id) {
      const location = await until(() => {
        adb("shell", "uiautomator", "dump", "/data/local/tmp/karma-permission.xml");
        const tree = adb("shell", "cat", "/data/local/tmp/karma-permission.xml");
        return tree.match(new RegExp(id + '[^>]*bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"'));
      }, "Microphone permission prompt missing");
      const [, left, top, right, bottom] = location.map(Number);
      adb("shell", "input", "tap", String((left + right) / 2), String((top + bottom) / 2));
    }
    await page.getByTitle("Speak", { exact: true }).click();
    await permissionButton("permission_deny_button");
    await page.getByText(/Microphone permission denied/).waitFor();
    await page.getByTitle("Speak", { exact: true }).click();
    await permissionButton("permission_allow_foreground_only_button");
    await until(() => /android.permission.RECORD_AUDIO: granted=true/.test(adb("shell", "dumpsys", "package", app)),
      "Microphone permission was not granted");
    const services = adb("shell", "pm", "query-services", "-a", "android.speech.RecognitionService");
    if (services.includes("No services found")) await page.getByText(/On-device speech recognition unavailable/).waitFor();
  }
  if (process.env.KARMA_WAKE_TEST_TAR) {
    adb("shell", "pm", "grant", app, "android.permission.RECORD_AUDIO");
    adb("shell", "pm", "grant", app, "android.permission.POST_NOTIFICATIONS");
    const folder = "no_backup/assistant-wake-v1";
    adb("shell", "run-as", app, "mkdir", "-p", folder);
    execFileSync("adb", ["-s", serial, "shell", "-T", "run-as", app, "tar", "-xf", "-", "-C", folder], {
      input: readFileSync(process.env.KARMA_WAKE_TEST_TAR),
    });
    adb("shell", "run-as", app, "touch", folder + "/vosk-model-small-en-us-0.15/.ready");
    await page.getByRole("navigation", { name: "Karma tabs" }).getByRole("button", { name: "Assistant" }).click();
    await page.getByText("“Hey Karma” · Off", { exact: true }).click();
    await page.getByRole("button", { name: "Start background listening", exact: true }).click();
    await page.getByText("“Hey Karma” · Listening", { exact: true }).waitFor({ timeout: 30000 });
    adb("shell", "input", "keyevent", "KEYCODE_HOME");
    await wait(1200);
    const service = app + "/.KarmaWakeService";
    assert.match(adb("shell", "dumpsys", "activity", "services", service), /isForeground=true/);
    adb("shell", "am", "start", "-n", app + "/.MainActivity");
    await page.getByRole("button", { name: "Stop background listening", exact: true }).click();
    await page.getByText("“Hey Karma” · Off", { exact: true }).waitFor();
    console.log("Android verified microphone wake service remains active behind Home and stops from Assistant");
  }
  console.log("Android verified force-stop recovery, reward convergence, conflict resolution, and offline deletion");
} finally {
  adb("shell", "cmd", "connectivity", "airplane-mode", "disable");
  adb("shell", "svc", "wifi", "enable");
  if (connections.length) adb("forward", "--remove", "tcp:" + port);
  await web.dispose();
  await Promise.allSettled(connections.map(browser => browser.close()));
}
