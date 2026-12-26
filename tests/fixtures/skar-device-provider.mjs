import http from "node:http";
import { pathToFileURL } from "node:url";

const PORT = Number(process.env.SKAR_FIXTURE_PORT ?? 8787);
export const SKAR_DEVICE_REQUEST = "Find my highest-priority task, start a 25-minute Focus session linked to it, then pause music.";
export const SKAR_METADATA_REQUEST = "Set Compiler revision to high priority and rename Software Engineering to Software Engineering review";
export const SKAR_CONTEXT_SEARCH_REQUEST = "Search for my server-only compiler review task";
export const SKAR_CONTEXT_COMPLETE_REQUEST = "Mark the one you just found done";
export const SKAR_DEVICE_PLAN = {
  version: 1,
  objective: "Start Focus linked to the account's highest-priority open task, then pause music.",
  userConstraints: ["Use the actual highest-priority task", "Link Focus to that task", "Pause music after Focus starts"],
  constraints: { maxSteps: 8, validateAllBeforeExecution: true },
  steps: [
    { id: "resolve-priority", capabilityId: "tasks.priority.resolve", input: {}, dependsOn: [] },
    { id: "start-focus", capabilityId: "focus.start", input: {
      minutes: 25, taskSelection: "highest_priority",
      taskId: { $result: { stepId: "resolve-priority", path: "task.id" } },
      taskTitle: { $result: { stepId: "resolve-priority", path: "task.title" } },
    }, dependsOn: ["resolve-priority"] },
    { id: "pause-music", capabilityId: "audio.music.control", input: { channel: "music", action: "pause" }, dependsOn: ["start-focus"] },
  ],
};

export function createSkarDeviceProviderServer({ holdPlan = false, holdMetadataOnSecondRequest = false, onContextSearch } = {}) {
  const trace = { fixture: "skar-focus-music-v1", requestMatched: false, metadataRequestMatched: false,
    metadataRequests: 0, metadataHeld: false,
    contextSearchMatched: false, contextFollowupMatched: false, contextFollowupRequests: 0, contextTaskId: null, requests: 0,
    postMutationNarrationRequests: 0, proposedPlan: null };
  let release;
  const released = new Promise(resolve => { release = resolve; });
  let releaseMetadata;
  const metadataReleased = new Promise(resolve => { releaseMetadata = resolve; });
  const server = http.createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok: true })); return;
    }
    if (req.method === "GET" && req.url === "/trace") {
      res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(trace)); return;
    }
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
      res.writeHead(404); res.end(); return;
    }
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    trace.requests++;
    const userMessages = Array.isArray(body.messages) ? body.messages.filter(item => item?.role === "user").map(item => String(item.content ?? "")) : [];
    const latestUserMessage = userMessages.at(-1) ?? "";
    const toolsReturned = Array.isArray(body.messages) ? body.messages.filter(item => item?.role === "tool") : [];
    if (latestUserMessage.includes(SKAR_CONTEXT_COMPLETE_REQUEST)) {
      trace.contextFollowupMatched = true;
      trace.contextFollowupRequests++;
      if (toolsReturned.length === 0) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: null, tool_calls: [{
          id: "fixture-context-followup-search", type: "function", function: { name: "search_tasks", arguments: JSON.stringify({ query: "server-only compiler review", status: "open", limit: 5 }) },
        }] }, finish_reason: "tool_calls" }] }));
        return;
      }
      if (toolsReturned.length === 1) {
        const match = String(toolsReturned.at(-1)?.content ?? "").match(/"id"\s*:\s*"([^"\\]+)"/);
        if (!match) {
          res.writeHead(502, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: { message: "Search result lacked a task ID." } })); return;
        }
        trace.contextTaskId = match[1];
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: null, tool_calls: [{
          id: "fixture-context-followup-complete", type: "function", function: { name: "complete_task", arguments: JSON.stringify({ taskId: match[1] }) },
        }] }, finish_reason: "tool_calls" }] }));
        return;
      }
      trace.postMutationNarrationRequests++;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Marked the task you found complete." }, finish_reason: "stop" }] }));
      return;
    }
    if (latestUserMessage.includes(SKAR_CONTEXT_SEARCH_REQUEST)) {
      trace.contextSearchMatched = true;
      if (toolsReturned.length === 0) {
        await onContextSearch?.();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: null, tool_calls: [{
          id: "fixture-context-search", type: "function", function: { name: "search_tasks", arguments: JSON.stringify({ query: "server-only compiler review", status: "open", limit: 5 }) },
        }] }, finish_reason: "tool_calls" }] }));
      } else {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "I found the server-only compiler review task." }, finish_reason: "stop" }] }));
      }
      return;
    }
    if (latestUserMessage.includes(SKAR_METADATA_REQUEST)) {
      trace.metadataRequestMatched = true;
      trace.metadataRequests++;
      if (holdMetadataOnSecondRequest && trace.metadataRequests === 2) {
        trace.metadataHeld = true;
        await metadataReleased;
        trace.metadataHeld = false;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "I found those tasks, but I haven’t changed anything. Please review the matches before I continue." }, finish_reason: "stop" }] }));
      return;
    }
    const exactMatch = latestUserMessage.includes(SKAR_DEVICE_REQUEST);
    if (!exactMatch) {
      res.writeHead(409, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "No request-specific fixture matches this prompt." } })); return;
    }
    trace.requestMatched = true;
    trace.proposedPlan = structuredClone(SKAR_DEVICE_PLAN);
    if (holdPlan) await released;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: null, tool_calls: [{
      id: "fixture-focus-music-plan", type: "function", function: { name: "execute_workflow_plan", arguments: JSON.stringify(SKAR_DEVICE_PLAN) },
    }] }, finish_reason: "tool_calls" }] }));
  });
  return { server, trace, releasePlan: () => release(), releaseMetadata: () => releaseMetadata() };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { server } = createSkarDeviceProviderServer();
  server.listen(PORT, "127.0.0.1", () => process.stdout.write(`fixture-ready 127.0.0.1:${PORT}\n`));
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.close(() => process.exit(0)));
}
