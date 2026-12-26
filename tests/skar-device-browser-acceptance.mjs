import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const baseURL = process.env.SKAR_BROWSER_BASE_URL ?? "http://127.0.0.1:3000";
const username = process.env.SKAR_BROWSER_USERNAME;
const password = process.env.SKAR_BROWSER_PASSWORD;
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
assert.ok(username && password, "Set SKAR_BROWSER_USERNAME and SKAR_BROWSER_PASSWORD for a disposable local account.");
assert.ok(executablePath, "Set PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH to an installed Chromium binary.");

const browser = await chromium.launch({ headless: true, executablePath, args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
page.setDefaultTimeout(10_000);

async function ask(text) {
  await page.getByRole("button", { name: /Assistant/ }).click();
  await page.getByLabel("Assistant command").fill(text);
  await page.getByTitle("Send").click();
  await page.waitForTimeout(700);
  return page.locator("body").innerText();
}

try {
  await page.goto(`${baseURL}/login`, { waitUntil: "domcontentloaded" });
  await page.locator('input[autocomplete="username"]').fill(username);
  await page.locator('input[autocomplete="current-password"]').fill(password);
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await page.waitForURL("**/dashboard");

  let visibleText = await ask("Start a 15-minute Focus session");
  await page.getByRole("button", { name: "Focus", exact: true }).click();
  await page.getByText("15:00", { exact: true }).waitFor();
  assert.match(visibleText, /15:00|Focus/);

  visibleText = await ask("Pause my focus timer");
  assert.match(visibleText, /Paused the focus timer/i);
  visibleText = await ask("Resume my focus timer");
  assert.match(visibleText, /Resumed the focus timer/i);
  visibleText = await ask("How much time is left on my focus session?");
  assert.match(visibleText, /remaining/i);
  visibleText = await ask("Add 5 minutes to my focus timer");
  assert.match(visibleText, /Extended the focus timer/i);
  assert.doesNotMatch(visibleText, /saved .*focus timer/i,
    "A timer adjustment must not fall through to generic task creation.");
  visibleText = await ask("Stop my focus timer");
  assert.match(visibleText, /Stopped the focus timer/i);

  visibleText = await ask("Play music");
  assert.match(visibleText, /Music is playing|Music is already playing/i);
  await page.getByRole("button", { name: "Focus", exact: true }).click();
  await page.getByRole("button", { name: "Audio", exact: true }).click();
  await page.getByRole("button", { name: "Pause music" }).waitFor();
  visibleText = await ask("Is music playing?");
  assert.match(visibleText, /playing/i);
  visibleText = await ask("Set music volume to 40 percent");
  assert.match(visibleText, /40 percent/i);
  assert.equal(await page.locator('[aria-label="Focus audio"] input[aria-label="Music volume"]').inputValue(), "40");
  visibleText = await ask("Pause music");
  assert.match(visibleText, /Paused the music|Music is already paused/i);
  assert.equal(await page.locator('[aria-label="Focus audio"] button[aria-label="Play music"]').count(), 1,
    "The mounted player must expose its paused state after the assistant action.");

  process.stdout.write("PASS browser UI: local Focus start/pause/resume/stop and music play/pause; no model or server receipt was used.\n");
} finally {
  await browser.close();
}
