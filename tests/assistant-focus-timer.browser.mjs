import assert from "node:assert/strict";
import { createServer } from "node:http";
import { build } from "esbuild";
import { chromium } from "playwright-core";

const entry = `
  import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
  import { createRoot } from "react-dom/client";
  import TaskTimer from "./src/app/dashboard/components/TaskTimer";
  import { normalizeFocusSession, readAssistantFocusSession, readAssistantFocusSessionRaw,
    subscribeAssistantFocusSession } from "./src/lib/assistant/focusSession";
  const accountId = "account-focus-reload-test";
  const fallbackSessionId = "1a6ec9ed-9d7b-4e14-ae8b-c38eb8966c57";
  window.__completion = null;
  window.addEventListener("karma:focus-session-completed", event => { window.__completion = event.detail; });
  function App() {
    const subscribe = useCallback(listener => subscribeAssistantFocusSession(accountId, listener), []);
    const getSnapshot = useCallback(() => readAssistantFocusSessionRaw(localStorage, accountId), []);
    const raw = useSyncExternalStore(subscribe, getSnapshot, () => "");
    const session = useMemo(() => {
      if (!raw) return null;
      try { return normalizeFocusSession(JSON.parse(raw)); } catch { return null; }
    }, [raw]);
    const [freshSessionId] = useState(() => readAssistantFocusSession(localStorage, accountId) ? null : fallbackSessionId);
    const active = session ?? (freshSessionId ? { durationSeconds: 60, remainingSeconds: 60, endsAt: Date.now() + 60_000,
      paused: false, sessionId: freshSessionId, taskId: "task-focus-test", taskTitle: "Reload check" } : null);
    const [visible, setVisible] = useState(true);
    useEffect(() => {
      window.__focusStatus = () => {
        const detail = { handled: false };
        window.dispatchEvent(new CustomEvent("karma:focus-status", { detail }));
        return detail;
      };
    }, []);
    return React.createElement(React.Fragment, null,
      React.createElement("button", { id: "dismiss", onClick: () => setVisible(false) }, "Dismiss timer"),
      active && React.createElement(TaskTimer, { key: active.sessionId, taskId: active.taskId ?? "task-focus-test",
        taskTitle: active.taskTitle ?? "Reload check", initialMinutes: Math.ceil(active.durationSeconds / 60),
        sessionId: active.sessionId ?? fallbackSessionId, accountId, initialSession: session ?? undefined,
        hasAllocatedDuration: false, autoStart: !session, visible, onClose: () => setVisible(false) }));
  }
  createRoot(document.getElementById("app")).render(React.createElement(App));
`;
const bundled = await build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: "tsx" }, bundle: true, write: false,
  platform: "browser", format: "iife", target: "chrome100", define: { "process.env.NODE_ENV": '"production"' } });
const bundle = bundled.outputFiles[0].text;
const server = createServer((_request, response) => {
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  response.end(`<!doctype html><html><body><div id="app"></div><script>${bundle}</script></body></html>`);
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ??
  "/home/aayushdwivedi/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome", headless: true });
try {
  const page = await browser.newPage();
  await page.addInitScript(() => {
    const startedAt = Date.now();
    sessionStorage.setItem("karma-focus-test-now", String(startedAt));
    Date.now = () => Number(sessionStorage.getItem("karma-focus-test-now")) || startedAt;
    window.__advanceFocusTestClock = milliseconds => sessionStorage.setItem("karma-focus-test-now",
      String(Number(sessionStorage.getItem("karma-focus-test-now")) + milliseconds));
  });
  await page.goto(`http://127.0.0.1:${address.port}/`);
  await page.waitForFunction(() => typeof window.__focusStatus === "function");
  const first = await page.evaluate(() => window.__focusStatus().snapshot);
  assert.equal(first.state, "running");
  assert.equal(first.sessionId, "1a6ec9ed-9d7b-4e14-ae8b-c38eb8966c57");
  await page.getByRole("button", { name: "Dismiss timer" }).click();
  assert.equal(await page.locator('[role="dialog"][aria-label="Focus timer"]').evaluate(element => element.hidden), true);
  const persisted = await page.evaluate(() => JSON.parse(localStorage.getItem("karma-assistant-focus-session-v1:account-focus-reload-test")));
  assert.equal(persisted.sessionId, first.sessionId);
  assert.ok(persisted.endsAt > Date.now());

  await page.reload();
  await page.waitForFunction(() => typeof window.__focusStatus === "function");
  const restored = await page.evaluate(() => window.__focusStatus().snapshot);
  assert.equal(restored.state, "running");
  assert.equal(restored.sessionId, first.sessionId);
  await page.evaluate(() => {
    window.__advanceFocusTestClock(61_000);
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForFunction(() => window.__completion !== null);
  const completion = await page.evaluate(() => window.__completion);
  assert.equal(completion.sessionId, first.sessionId);
  assert.equal(completion.endedAt, persisted.endsAt);
  console.log("Desktop Focus timer restored after reload and completed with the original session ID.");
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
