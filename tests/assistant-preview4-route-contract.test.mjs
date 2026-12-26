import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const native = file => read(`android/app/src/main/java/com/karma/app/${file}.java`);
const api = path => read(`src/app${path}/route.ts`);
const contracts = [
  ["/api/auth/complete-profile", ["GET"]],
  ["/api/mobile/health", ["GET"]],
  ["/api/assistant/chat", ["POST"]],
  ["/api/assistant/background-text", ["POST"]],
  ["/api/assistant/workflow", ["GET"]],
  ["/api/assistant/workflow/cancel", ["POST"]],
  ["/api/assistant/sessions", ["GET", "PUT", "PATCH"]],
  ["/api/assistant/approve", ["POST"]],
  ["/api/assistant/receipt", ["GET"]],
  ["/api/sync/pull", ["GET"]],
  ["/api/sync/push", ["POST"]],
  ["/api/sync/realtime-token", ["GET"]],
];
test("assistant critical API routes export their intended HTTP methods", () => {
  for (const [path, methods] of contracts) for (const method of methods) {
    assert.match(api(path), new RegExp(`export\\s+(?:async\\s+)?function\\s+${method}\\s*\\(`), `${method} ${path}`);
  }
});
test("background online text and foreground action engine use different server contracts", () => {
  assert.match(api("/api/assistant/background-text"), /handleAssistantChat\(req, "background-text"\)/);
  assert.match(api("/api/assistant/chat"), /handleAssistantChat\(req, "interactive"\)/);
  assert.match(native("NovaBackgroundTextDispatcher"), /"\/api\/assistant\/background-text", "POST"/);
  assert.doesNotMatch(native("NovaBackgroundTextDispatcher"), /"\/api\/assistant\/chat", "POST"/);
  assert.match(native("NovaBackgroundTextDispatcher"), /"\/api\/assistant\/workflow\?view=delivery&requestId="/);
  assert.match(read("src/lib/assistant/onlineRuntime.ts"), /"\/api\/assistant\/chat"/);
});
test("backend declares the retention contract and no implicit deletion on upload", () => {
  const server = api("/api/assistant/sessions");
  const upload = server.split("export async function PUT")[1];
  assert.ok(upload);
  assert.doesNotMatch(upload, /deleteMany/);
  assert.match(server, /retention: "all-v1"/);
  assert.match(api("/api/mobile/health"), /assistantBackgroundTextProtocol: "background-text-v1", assistantChatRetention: "all-v1"/);
  const ui = read("src/app/dashboard/components/VoiceAssistantDock.tsx");
  assert.match(ui, /if \(data\.retention !== "all-v1"\)/);
  assert.ok(ui.indexOf('if (data.retention !== "all-v1")') < ui.indexOf('const put = await fetch("/api/assistant/sessions"'));
});
