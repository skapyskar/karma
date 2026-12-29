import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const candidate = fileURLToPath(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url));
      if (existsSync(candidate)) return nextResolve(candidate);
    }
    if (specifier.startsWith(".") && !specifier.endsWith(".ts") && !specifier.endsWith(".js") && context.parentURL) {
      const candidate = fileURLToPath(new URL(`${specifier}.ts`, context.parentURL));
      if (existsSync(candidate)) {
        return nextResolve(`${specifier}.ts`, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

// In-memory IndexedDB polyfill for testing src/lib/offline/db.ts & syncEngine.ts
function installMockIndexedDB() {
  const databases = new Map();

  function makeReq(executor) {
    const req = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
    queueMicrotask(() => executor(req));
    return req;
  }

  globalThis.indexedDB = {
    open(name) {
      return makeReq((req) => {
        let stores = databases.get(name);
        const isNew = !stores;
        if (!stores) {
          stores = new Map();
          databases.set(name, stores);
        }
        const db = {
          objectStoreNames: { contains: (s) => stores.has(s) },
          createObjectStore(s, opts) {
            stores.set(s, { keyPath: opts?.keyPath ?? "id", map: new Map() });
          },
          transaction() {
            const tx = {
              oncomplete: null,
              onerror: null,
              objectStore(s) {
                const st = stores.get(s);
                return {
                  put(val) {
                    return makeReq((r) => {
                      st.map.set(val[st.keyPath], structuredClone(val));
                      r.result = val[st.keyPath];
                      r.onsuccess?.();
                      queueMicrotask(() => tx.oncomplete?.());
                    });
                  },
                  delete(key) {
                    return makeReq((r) => {
                      st.map.delete(key);
                      r.onsuccess?.();
                      queueMicrotask(() => tx.oncomplete?.());
                    });
                  },
                  get(key) {
                    return makeReq((r) => {
                      r.result = structuredClone(st.map.get(key));
                      r.onsuccess?.();
                      queueMicrotask(() => tx.oncomplete?.());
                    });
                  },
                  getAll() {
                    return makeReq((r) => {
                      r.result = Array.from(st.map.values()).map((v) => structuredClone(v));
                      r.onsuccess?.();
                      queueMicrotask(() => tx.oncomplete?.());
                    });
                  },
                };
              },
            };
            return tx;
          },
          close() {},
        };
        req.result = db;
        if (isNew) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
    },
    deleteDatabase(name) {
      return makeReq((req) => {
        databases.delete(name);
        req.onsuccess?.();
      });
    },
  };
  return databases;
}

installMockIndexedDB();

const dbMod = await import("../src/lib/offline/db.ts");
const syncMod = await import("../src/lib/offline/syncEngine.ts");
const taskApi = await import("../src/app/dashboard/components/taskApi.ts");
const localAssistant = await import("../src/app/dashboard/components/localAssistant.ts");
const localCommands = await import("../src/lib/assistant/localCommands.ts");
const gamMod = await import("../src/lib/gamification.ts");
const mutationOutcome = await import("../src/lib/assistant/mutationOutcome.ts");

test("local assistant distinguishes queued task changes from failed or unsynced outcomes", () => {
  assert.equal(mutationOutcome.describeLocalMutation({ success: true, syncState: "queued" }, "Task completed.", "Sync needs attention."),
    "Task completed. It’s saved on this device and queued to sync.");
  assert.equal(mutationOutcome.describeLocalMutation({ success: true }, "Task completed.", "Sync needs attention."), "Task completed.");
  assert.equal(mutationOutcome.describeLocalMutation({ success: true, syncState: "conflict" }, "Task completed.", "Sync needs attention."),
    "Sync needs attention.");
  assert.equal(mutationOutcome.describeLocalMutation(null, "Task completed.", "Sync needs attention."), "Sync needs attention.");
});

test("ambiguous team/task inventory asks instead of presenting the wrong account data", async () => {
  const reply = await localAssistant.runLocalTaskCommand("unused-account", {
    kind: "clarifyInventory", prompt: "Do you mean open tasks, or your Fams (teams)? I can list task titles or Fam names.",
  });
  assert.equal(reply.text, "Do you mean open tasks, or your Fams (teams)? I can list task titles or Fam names.");
  assert.equal(reply.choices, undefined);
});

test("assistant task reads do not present rejected or dependent outbox edits as effective state", async () => {
  const userId = "assistant_rejected_outbox_read_user";
  await dbMod.clearAccountData(userId);
  await syncMod.hydrateLocalSnapshot(userId, { userProfile: { id: userId }, tasks: [
    { id: "compiler", title: "Compiler revision", type: "BACKLOG", tier: "C", version: 3, isCompleted: false },
  ] });
  const rejected = await syncMod.enqueueOfflineMutation(userId, "UPDATE_TASK", "TASK", "compiler", {
    taskId: "compiler", expectedVersion: 3, title: "Unapproved replacement title",
  });
  await dbMod.putOutboxMutation(userId, { ...rejected, rejected: true, lastError: "Server rejected update" });
  await syncMod.enqueueOfflineMutation(userId, "UPDATE_TASK", "TASK", "compiler", {
    taskId: "compiler", expectedVersion: 4, tier: "A",
  });
  taskApi.setActiveOfflineUserId(userId);
  try {
    const reply = await localAssistant.runLocalTaskCommand(userId, { kind: "list", list: "backlog" });
    assert.match(reply.text, /Compiler revision/);
    assert.doesNotMatch(reply.text, /Unapproved replacement title/);
    assert.doesNotMatch(reply.text, /Tier A/);
    assert.equal((await dbMod.getOutbox(userId)).length, 2, "read must preserve rejected and pending changes for review/recovery");
  } finally {
    taskApi.setActiveOfflineUserId(null);
    await dbMod.clearAccountData(userId);
  }
});

test("natural task completion asks to disambiguate and mutates only after a selected candidate", async () => {
  const userId = "natural_task_reference_user";
  await dbMod.clearAccountData(userId);
  await syncMod.hydrateLocalSnapshot(userId, { userProfile: { id: userId }, tasks: [
    { id: "software-lab", title: "Software Engineering Lab", type: "BACKLOG", tier: "A", version: 1, isCompleted: false },
    { id: "software-notes", title: "Software Engineering notes", type: "DAILY", tier: "B", version: 1, isCompleted: false },
  ] });
  taskApi.setActiveOfflineUserId(userId);
  const command = localCommands.parseLocalCommand("Mark my software engineering task done");
  assert.deepEqual(command, { kind: "complete", target: "my software engineering task" });

  const clarification = await localAssistant.runLocalTaskCommand(userId, command);
  assert.equal(clarification.choices.length, 2);
  assert.equal((await dbMod.getOutbox(userId)).length, 0);

  const selected = clarification.choices.find(choice => choice.taskId === "software-lab");
  const completed = await localAssistant.runLocalTaskCommand(userId, command, undefined, selected);
  assert.match(completed.text, /Software Engineering Lab/);
  const queued = await dbMod.getOutbox(userId);
  assert.equal(queued.length, 1);
  assert.equal(queued[0].entityId, "software-lab");
  assert.equal((await syncMod.getOfflineSnapshot(userId)).tasks.find(task => task.id === "software-lab").completedFrequency, 1);
  assert.equal((await syncMod.getOfflineSnapshot(userId)).tasks.find(task => task.id === "software-notes").completedFrequency ?? 0, 0);
  taskApi.setActiveOfflineUserId(null);
  await dbMod.clearAccountData(userId);
});

test("a task absent from the local snapshot is surfaced for online entity resolution without a local write", async () => {
  const userId = "missing_local_task_reference_user";
  await dbMod.clearAccountData(userId);
  await syncMod.hydrateLocalSnapshot(userId, { userProfile: { id: userId }, tasks: [
    { id: "unrelated", title: "Read chapter 4", type: "BACKLOG", version: 1, isCompleted: false },
  ] });
  taskApi.setActiveOfflineUserId(userId);

  const reply = await localAssistant.runLocalTaskCommand(userId, { kind: "complete", target: "Software Engineering" });
  assert.equal(reply.needsOnlineResolution, true);
  assert.match(reply.text, /current offline list/);
  assert.equal((await dbMod.getOutbox(userId)).length, 0);
  assert.equal((await syncMod.getOfflineSnapshot(userId)).tasks[0].isCompleted, false);

  taskApi.setActiveOfflineUserId(null);
  await dbMod.clearAccountData(userId);
});

test("provider search references are validated and a server-only task falls back online safely", async () => {
  const userId = "provider_search_reference_user";
  const now = Date.now();
  const references = localAssistant.referencesFromTaskSearchResults(userId, [{
    tool: "search_tasks", ok: true, result: { tasks: [
      { id: "server-only-task", title: "Compiler revision", version: 4 },
    ] },
  }], now);
  assert.deepEqual(references, { userId, expiresAt: now + 300000, results: [
    { taskId: "server-only-task", title: "Compiler revision", version: 4 },
  ] });
  assert.equal(localAssistant.referencesFromTaskSearchResults(userId, [{
    tool: "search_tasks", ok: false, result: { tasks: [{ id: "untrusted", title: "No", version: 1 }] },
  }]), undefined);
  assert.equal(localAssistant.referencesFromTaskSearchResults(userId, [{
    tool: "search_tasks", ok: true, result: { tasks: [{ id: "bad", title: "No version" }] },
  }]), undefined);

  await dbMod.clearAccountData(userId);
  await syncMod.hydrateLocalSnapshot(userId, { userProfile: { id: userId }, tasks: [] });
  taskApi.setActiveOfflineUserId(userId);
  const command = localCommands.parseLocalCommand("Mark the one you just found done");
  assert.deepEqual(command, { kind: "complete", target: "the one you just found" });
  const reply = await localAssistant.runLocalTaskCommand(userId, command, undefined, undefined, references);
  assert.equal(reply.needsOnlineResolution, true);
  assert.match(reply.text, /offline cache/i);
  assert.equal((await dbMod.getOutbox(userId)).length, 0);
  taskApi.setActiveOfflineUserId(null);
  await dbMod.clearAccountData(userId);
});

test("an ambiguous generated task abbreviation asks before any offline completion", async () => {
  const userId = "ambiguous_task_abbreviation_user";
  await dbMod.clearAccountData(userId);
  await syncMod.hydrateLocalSnapshot(userId, { userProfile: { id: userId }, tasks: [
    { id: "dsa-course", title: "Data Structures and Algorithms", type: "BACKLOG", version: 1, isCompleted: false },
    { id: "dsa-notes", title: "Data Science Assignments", type: "BACKLOG", version: 1, isCompleted: false },
  ] });
  taskApi.setActiveOfflineUserId(userId);

  const command = localCommands.parseLocalCommand("Mark DSA done");
  const reply = await localAssistant.runLocalTaskCommand(userId, command);
  assert.match(reply.text, /which task|did you mean/i);
  assert.equal((await dbMod.getOutbox(userId)).length, 0);
  const tasks = (await syncMod.getOfflineSnapshot(userId)).tasks;
  assert.equal(tasks.find(task => task.id === "dsa-course").isCompleted, false);
  assert.equal(tasks.find(task => task.id === "dsa-notes").isCompleted, false);

  taskApi.setActiveOfflineUserId(null);
  await dbMod.clearAccountData(userId);
});

test("compound metadata updates with a non-exact cached target request online resolution without partial writes", async () => {
  const userId = "compound_metadata_cache_miss_user";
  await dbMod.clearAccountData(userId);
  await syncMod.hydrateLocalSnapshot(userId, { userProfile: { id: userId }, tasks: [
    { id: "compiler", title: "Compiler revision", type: "BACKLOG", tier: "C", version: 1, isCompleted: false },
    { id: "software-lab", title: "Software Engineering Lab", type: "BACKLOG", tier: "C", version: 2, isCompleted: false },
  ] });
  taskApi.setActiveOfflineUserId(userId);

  const command = localCommands.parseLocalCommand(
    "set Compiler revision to high priority and rename Software Engineering to Software Engineering review");
  assert.equal(command.kind, "compound");
  const reply = await localAssistant.runLocalTaskCommand(userId, command);
  assert.equal(reply.needsOnlineResolution, true);
  assert.equal((await dbMod.getOutbox(userId)).length, 0);
  const snapshot = await syncMod.getOfflineSnapshot(userId);
  assert.equal(snapshot.tasks.find(task => task.id === "compiler").tier, "C");
  assert.equal(snapshot.tasks.find(task => task.id === "software-lab").title, "Software Engineering Lab");

  taskApi.setActiveOfflineUserId(null);
  await dbMod.clearAccountData(userId);
});

test("task-title follow-up is grounded in the immediately preceding local list IDs", async () => {
  const userId = "task_titles_followup_user";
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  await dbMod.clearAccountData(userId);
  await syncMod.hydrateLocalSnapshot(userId, { userProfile: { id: userId }, tasks: [
    { id: "compiler", title: "Compiler revision", type: "DAILY", scheduledDate: today.toISOString(), version: 1, isCompleted: false },
    { id: "database", title: "Database lab", type: "DAILY", scheduledDate: today.toISOString(), version: 1, isCompleted: false },
    { id: "unrelated", title: "Private backlog note", type: "BACKLOG", version: 1, isCompleted: false },
  ] });
  taskApi.setActiveOfflineUserId(userId);

  const list = await localAssistant.runLocalTaskCommand(userId, { kind: "list", list: "today" });
  assert.deepEqual(list.taskIds, ["compiler", "database"]);
  const followUp = await localAssistant.runLocalTaskTitleFollowUp(userId, list.taskIds);
  assert.match(followUp.text, /Compiler revision/);
  assert.match(followUp.text, /Database lab/);
  assert.doesNotMatch(followUp.text, /Private backlog note/);
  assert.equal((await dbMod.getOutbox(userId)).length, 0);

  taskApi.setActiveOfflineUserId(null);
  await dbMod.clearAccountData(userId);
});

test("previous-task follow-ups use one fresh reference and clarify when the prior turn named several", async () => {
  const userId = "previous_task_reference_user";
  await dbMod.clearAccountData(userId);
  await syncMod.hydrateLocalSnapshot(userId, { userProfile: { id: userId }, tasks: [
    { id: "previous-task", title: "Compiler revision", type: "BACKLOG", version: 1, isCompleted: false },
    { id: "other-task", title: "Database lab", type: "BACKLOG", version: 1, isCompleted: false },
  ] });
  taskApi.setActiveOfflineUserId(userId);

  const command = localCommands.parseLocalCommand("Mark the previous task done");
  assert.deepEqual(command, { kind: "complete", target: "the previous task" });
  const oneReference = { userId, expiresAt: Date.now() + 60_000, results: [
    { taskId: "previous-task", title: "Compiler revision", version: 1 },
  ] };
  const completed = await localAssistant.runLocalTaskCommand(userId, command, undefined, undefined, oneReference);
  assert.match(completed.text, /Compiler revision/);
  assert.equal((await dbMod.getOutbox(userId)).filter(item => item.entityId === "previous-task").length, 1);

  const freshTasks = (await syncMod.getOfflineSnapshot(userId)).tasks;
  const twoReferences = { userId, expiresAt: Date.now() + 60_000, results: freshTasks.map(task => ({
    taskId: task.id, title: task.title, version: task.version,
  })) };
  const ambiguous = await localAssistant.runLocalTaskCommand(userId, command, undefined, undefined, twoReferences);
  assert.match(ambiguous.text, /which (?:previous )?task/i);
  assert.equal((await dbMod.getOutbox(userId)).length, 1);
  assert.equal((await syncMod.getOfflineSnapshot(userId)).tasks.find(task => task.id === "other-task").isCompleted, false);
  const staleSelection = await localAssistant.runLocalTaskCommand(userId, command, "other-task", undefined, twoReferences);
  assert.match(staleSelection.text, /which (?:previous )?task/i);
  assert.equal((await dbMod.getOutbox(userId)).length, 1, "An unrelated UI selection cannot resolve an ambiguous conversational reference.");

  taskApi.setActiveOfflineUserId(null);
  await dbMod.clearAccountData(userId);
});

test("local ordinal task references are account-scoped, expiring, and version-checked", async () => {
  const userId = "ordinal_task_reference_user";
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  await dbMod.clearAccountData(userId);
  await syncMod.hydrateLocalSnapshot(userId, { userProfile: { id: userId }, tasks: [
    { id: "ordinal-first", title: "Compiler review", type: "DAILY", scheduledDate: today.toISOString(), version: 1, isCompleted: false },
    { id: "ordinal-second", title: "Software Engineering Lab", type: "DAILY", scheduledDate: today.toISOString(), version: 1, isCompleted: false },
  ] });
  taskApi.setActiveOfflineUserId(userId);
  const list = await localAssistant.runLocalTaskCommand(userId, { kind: "list", list: "today" });
  assert.equal(list.references.userId, userId);
  const ordinal = localCommands.parseLocalCommand("Mark the second one done");
  assert.deepEqual(ordinal, { kind: "complete", target: "the second one" });

  const completed = await localAssistant.runLocalTaskCommand(userId, ordinal, undefined, undefined, list.references);
  assert.match(completed.text, /Software Engineering Lab/);
  assert.equal((await dbMod.getOutbox(userId)).filter(item => item.entityId === "ordinal-second").length, 1);
  assert.equal((await syncMod.getOfflineSnapshot(userId)).tasks.find(task => task.id === "ordinal-first").completedFrequency ?? 0, 0);

  const beforeRejectedReferences = await dbMod.getOutbox(userId);
  const wrongAccount = { ...list.references, userId: "another_account" };
  const crossAccount = await localAssistant.runLocalTaskCommand(userId, ordinal, undefined, undefined, wrongAccount);
  assert.match(crossAccount.text, /expired|which task/i);
  assert.equal((await dbMod.getOutbox(userId)).length, beforeRejectedReferences.length);

  assert.ok(await taskApi.updateTask({ taskId: "ordinal-first", expectedVersion: 1, title: "Compiler review revised" }));
  const staleOrdinal = localCommands.parseLocalCommand("Mark the first one done");
  const stale = await localAssistant.runLocalTaskCommand(userId, staleOrdinal, undefined, undefined, list.references);
  assert.match(stale.text, /changed/i);
  assert.equal((await dbMod.getOutbox(userId)).length, beforeRejectedReferences.length + 1);
  assert.equal((await syncMod.getOfflineSnapshot(userId)).tasks.find(task => task.id === "ordinal-first").completedFrequency ?? 0, 0);

  const beforeExpired = await dbMod.getOutbox(userId);
  const expired = { ...list.references, expiresAt: Date.now() - 1 };
  const rejected = await localAssistant.runLocalTaskCommand(userId, staleOrdinal, undefined, undefined, expired);
  assert.match(rejected.text, /expired/i);
  assert.equal((await dbMod.getOutbox(userId)).length, beforeExpired.length);
  taskApi.setActiveOfflineUserId(null);
  await dbMod.clearAccountData(userId);
});

test("offline enqueue persists task locally, survives simulated restart, and clears on account logout", async () => {
  const userA = "user_a";
  const userB = "user_b";
  await dbMod.clearAccountData(userA);
  await dbMod.clearAccountData(userB);

  await syncMod.enqueueOfflineMutation(userA, "CREATE_TASK", "TASK", "local_1", {
    id: "local_1",
    title: "Finish DBMS assignment",
    type: "BACKLOG",
    tier: "A",
  });
  await syncMod.enqueueOfflineMutation(userB, "CREATE_TASK", "TASK", "local_2", {
    id: "local_2",
    title: "User B private task",
    type: "DAILY",
    tier: "B",
  });

  const snapA = await syncMod.getOfflineSnapshot(userA);
  assert.equal(snapA.tasks.length, 1);
  assert.equal(snapA.tasks[0].title, "Finish DBMS assignment");

  const statusA = await syncMod.getSyncStatus(userA);
  assert.equal(statusA.pendingCount, 1);

  // Account isolation: clearing userA must not affect userB
  await dbMod.clearAccountData(userA);
  const snapAAfter = await syncMod.getOfflineSnapshot(userA);
  const snapBAfter = await syncMod.getOfflineSnapshot(userB);
  assert.equal(snapAAfter.tasks.length, 0);
  assert.equal(snapBAfter.tasks.length, 1);
  assert.equal(snapBAfter.tasks[0].title, "User B private task");
});

test("compound offline task creation enqueues every validated record together with ordered stable receipts", async () => {
  const userId = "compound_user";
  await dbMod.clearAccountData(userId);
  const items = [
    { id: "local_habit", payload: { title: "Reading", type: "WEEKLY", repeatDays: "1,3,5" } },
    { id: "local_backlog", payload: { title: "Buy a notebook", type: "BACKLOG" } },
  ];
  const rows = await syncMod.enqueueOfflineTaskCreations(userId, items);
  assert.equal(rows.length, 2);
  assert.ok(rows[0].createdAt < rows[1].createdAt);
  assert.deepEqual(rows.map(row => row.payload.title), ["Reading", "Buy a notebook"]);
  assert.equal(new Set(rows.map(row => row.clientMutationId)).size, 2);
  const snapshot = await syncMod.getOfflineSnapshot(userId);
  assert.deepEqual(snapshot.tasks.map(task => task.title), ["Reading", "Buy a notebook"]);
  assert.equal((await syncMod.getSyncStatus(userId)).pendingCount, 2);
});

test("offline compound metadata updates validate together and project all changes from the outbox", async () => {
  const userId = "compound_update_user";
  await dbMod.clearAccountData(userId);
  await syncMod.hydrateLocalSnapshot(userId, { userProfile: { id: userId }, tasks: [
    { id: "task-a", title: "Compiler revision", type: "BACKLOG", tier: "C", version: 3, isCompleted: false },
    { id: "task-b", title: "DBMS notes", type: "DAILY", tier: "B", version: 4, isCompleted: false },
  ] });
  const mutations = await syncMod.enqueueOfflineTaskMutations(userId, [
    { operation: "UPDATE_TASK", entityId: "task-a", payload: { expectedVersion: 3, tier: "A" } },
    { operation: "UPDATE_TASK", entityId: "task-b", payload: { expectedVersion: 4, title: "Review query plans" } },
  ]);
  assert.equal(mutations.length, 2);
  assert.ok(mutations[0].createdAt < mutations[1].createdAt);
  const snapshot = await syncMod.getOfflineSnapshot(userId);
  assert.deepEqual(snapshot.tasks.map(task => [task.id, task.title, task.tier]), [
    ["task-a", "Compiler revision", "A"], ["task-b", "Review query plans", "B"],
  ]);
  const before = await dbMod.getOutbox(userId);
  await assert.rejects(() => syncMod.enqueueOfflineTaskMutations(userId, [
    { operation: "UPDATE_TASK", entityId: "task-a", payload: { tier: "S" } },
    { operation: "DELETE_TASK", entityId: "task-b", payload: {} },
  ]), /invalid compound task update/i);
  assert.equal((await dbMod.getOutbox(userId)).length, before.length);
});

test("mixed offline task batch queues creates and versioned updates atomically", async () => {
  const userId = "mixed_compound_user";
  await dbMod.clearAccountData(userId);
  await syncMod.hydrateLocalSnapshot(userId, { userProfile: { id: userId }, tasks: [
    { id: "existing-task", title: "Compiler revision", type: "BACKLOG", tier: "C", version: 2, isCompleted: false },
  ] });
  const rows = await syncMod.enqueueOfflineTaskBatch(userId, [
    { operation: "CREATE_TASK", entityId: "local-reading", payload: { id: "local-reading", title: "Read chapter 7", type: "BACKLOG" } },
    { operation: "UPDATE_TASK", entityId: "existing-task", payload: { expectedVersion: 2, tier: "A" } },
  ]);
  assert.deepEqual(rows.map(row => row.operation), ["CREATE_TASK", "UPDATE_TASK"]);
  assert.ok(rows[0].createdAt < rows[1].createdAt);
  const snapshot = await syncMod.getOfflineSnapshot(userId);
  assert.deepEqual(snapshot.tasks.map(task => [task.id, task.title, task.tier]), [
    ["existing-task", "Compiler revision", "A"], ["local-reading", "Read chapter 7", "C"],
  ]);
  const before = await dbMod.getOutbox(userId);
  await assert.rejects(() => syncMod.enqueueOfflineTaskBatch(userId, [
    { operation: "CREATE_TASK", entityId: "local-not-queued", payload: { id: "local-not-queued", title: "Another item", type: "BACKLOG" } },
    { operation: "UPDATE_TASK", entityId: "existing-task", payload: { tier: "invalid" } },
  ]), /invalid compound task batch/i);
  assert.equal((await dbMod.getOutbox(userId)).length, before.length);
});

test("task API validates mixed creation and update against the active account before enqueue", async () => {
  const userId = "mixed_task_api_user";
  await dbMod.clearAccountData(userId);
  await syncMod.hydrateLocalSnapshot(userId, { userProfile: { id: userId }, tasks: [
    { id: "api-existing", title: "Compiler revision", type: "BACKLOG", tier: "C", version: 5, isCompleted: false },
  ] });
  taskApi.setActiveOfflineUserId(userId);
  const before = await dbMod.getOutbox(userId);
  assert.equal(await taskApi.createAndUpdateTasks([{ title: "Read chapter 7", type: "BACKLOG" }], [
    { taskId: "api-existing", expectedVersion: 4, tier: "A" },
  ]), null);
  assert.equal((await dbMod.getOutbox(userId)).length, before.length);
  const result = await taskApi.createAndUpdateTasks([{ title: "Read chapter 7", type: "BACKLOG" }], [
    { taskId: "api-existing", expectedVersion: 5, tier: "A" },
  ]);
  assert.equal(result.syncState, "queued");
  assert.equal(result.taskIds.length, 2);
  const snapshot = await syncMod.getOfflineSnapshot(userId);
  assert.equal(snapshot.tasks.find(task => task.id === "api-existing").tier, "A");
  assert.equal(snapshot.tasks.find(task => task.title === "Read chapter 7").type, "BACKLOG");
  taskApi.setActiveOfflineUserId(null);
});

test("offline task projection keeps a skipped habit occurrence incomplete and can restore it", () => {
  const template = { id: "habit-1", title: "Gym", type: "WEEKLY", repeatDays: "1,3,5", tier: "A",
    isCompleted: false, completedFrequency: 0, version: 4 };
  const skipped = syncMod.projectTasks([template], [{ entityType: "TASK", operation: "SKIP_HABIT_OCCURRENCE", entityId: "habit-1",
    payload: { instanceId: "local_occurrence", scheduledDate: "2026-12-06T00:00:00.000Z" }, createdAt: Date.now() }], "user-1");
  const occurrence = skipped.find(task => task.id === "local_occurrence");
  assert.equal(occurrence.templateId, template.id);
  assert.equal(occurrence.isSkipped, true);
  assert.equal(occurrence.isCompleted, false);
  assert.equal(occurrence.completedFrequency, 0);
  const restored = syncMod.projectTasks(skipped, [{ entityType: "TASK", operation: "RESTORE_HABIT_OCCURRENCE", entityId: "habit-1",
    payload: { instanceId: "local_occurrence", scheduledDate: "2026-12-06T00:00:00.000Z" }, createdAt: Date.now() }], "user-1");
  assert.equal(restored.find(task => task.id === "local_occurrence").isSkipped, false);
  assert.equal(restored.find(task => task.id === template.id).repeatDays, "1,3,5");
});

test("offline habit exceptions keep the selected future day and preserve occurrence state", () => {
  const template = { id: "habit-2", title: "Read", type: "WEEKLY", repeatDays: "0,6", tier: "B", version: 1 };
  const scheduledDate = "2026-12-13";
  const skipped = syncMod.projectTasks([template], [{ entityType: "TASK", operation: "SKIP_HABIT_OCCURRENCE", entityId: template.id,
    payload: { instanceId: "local_sunday", scheduledDate }, createdAt: Date.now() }], "user-1");
  const occurrence = skipped.find(task => task.id === "local_sunday");
  assert.equal(occurrence.scheduledDate.slice(0, 10), scheduledDate);
  assert.equal(occurrence.isSkipped, true);
  const existingCompleted = { ...occurrence, isSkipped: true, isCompleted: true, completedFrequency: 1 };
  const restored = syncMod.projectTasks([template, existingCompleted], [{ entityType: "TASK", operation: "RESTORE_HABIT_OCCURRENCE", entityId: template.id,
    payload: { instanceId: "local_sunday", scheduledDate }, createdAt: Date.now() }], "user-1");
  const restoredOccurrence = restored.find(task => task.id === "local_sunday");
  assert.equal(restoredOccurrence.scheduledDate.slice(0, 10), scheduledDate);
  assert.equal(restoredOccurrence.isSkipped, false);
  assert.equal(restoredOccurrence.isCompleted, true);
  assert.equal(restoredOccurrence.completedFrequency, 1);
});

test("queued habit occurrence changes preserve the device calendar time zone", async () => {
  const userId = "timezone_habit_outbox_user";
  await dbMod.clearAccountData(userId);
  await syncMod.hydrateLocalSnapshot(userId, { userProfile: { id: userId }, tasks: [
    { id: "habit-timezone", title: "Walk", type: "WEEKLY", repeatDays: "1,2,3,4,5,6,0", tier: "C", version: 1 },
  ] });
  taskApi.setActiveOfflineUserId(userId);
  try {
    const result = await taskApi.setHabitOccurrenceSkipped({
      taskId: "habit-timezone", instanceId: "local_timezone_occurrence", skipped: true,
      occurrenceDate: new Date(2035, 0, 2, 12),
    });
    assert.equal(result.syncState, "queued");
    const [mutation] = await dbMod.getOutbox(userId);
    assert.equal(mutation.operation, "SKIP_HABIT_OCCURRENCE");
    assert.equal(mutation.payload.timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone);
    assert.equal(mutation.payload.scheduledDate, "2035-01-02");
    const completion = await taskApi.completeTask({ taskId: "habit-timezone" });
    assert.equal(completion.syncState, "queued");
    const completionMutation = (await dbMod.getOutbox(userId)).find(item => item.operation === "COMPLETE_TASK");
    assert.equal(completionMutation.payload.timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone);
    const deletion = await taskApi.deleteTask("habit-timezone");
    assert.equal(deletion.syncState, "queued");
    const deletionMutation = (await dbMod.getOutbox(userId)).find(item => item.operation === "DELETE_TASK");
    assert.equal(deletionMutation.payload.timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone);
  } finally {
    taskApi.setActiveOfflineUserId(null);
    await dbMod.clearAccountData(userId);
  }
});

test("synchronizeNow coalesces concurrent calls, handles conflicts, and applies tombstones", async () => {
  const userId = "user_sync";
  await dbMod.clearAccountData(userId);
  await dbMod.putTasks(userId, [{ id: "t_deleted", title: "Old task", type: "DAILY", tier: "C", version: 1 }]);
  await syncMod.enqueueOfflineMutation(userId, "UPDATE_TASK", "TASK", "t_conflict", {
    taskId: "t_conflict",
    title: "Local edited title",
    expectedVersion: 1,
  });

  let pushCalls = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("/api/sync/push")) {
      pushCalls++;
      const body = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          success: true,
          serverTime: new Date().toISOString(),
          results: body.mutations.map((m) => ({
            clientMutationId: m.clientMutationId,
            status: "CONFLICT",
            data: { serverTask: { id: "t_conflict", title: "Server edited title", version: 2 } },
            error: "Version conflict",
          })),
        }),
        { status: 200 }
      );
    }
    return new Response(
      JSON.stringify({
        success: true,
        serverTime: new Date().toISOString(),
        hasMore: false,
        tasks: [],
        deletedTaskIds: ["t_deleted"],
      }),
      { status: 200 }
    );
  };

  try {
    // Concurrent sync calls should coalesce via inFlightSyncs lock
    const [s1, s2] = await Promise.all([syncMod.synchronizeNow(userId), syncMod.synchronizeNow(userId)]);
    assert.equal(pushCalls, 1);
    assert.equal(s1.state, "conflict");
    assert.equal(s2.conflicts.length, 1);

    // Tombstone deleted t_deleted from local IndexedDB
    const localTasks = await dbMod.getLocalTasks(userId);
    assert.equal(localTasks.some((t) => t.id === "t_deleted"), false);

    // Conflict must remain in outbox until explicitly resolved
    const outboxBefore = await dbMod.getOutbox(userId);
    assert.equal(outboxBefore.length, 1);

    // Resolving with keep_server stores serverTask and clears conflict
    const resolved = await syncMod.resolveConflict(userId, outboxBefore[0].clientMutationId, "keep_server");
    assert.equal(resolved.state, "synced");
    assert.equal(resolved.conflicts.length, 0);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("sync diagnostics persist safe failure codes, retain queued writes, and clear after recovery", async () => {
  const userId = "sync_diagnostic_recovery_user";
  await dbMod.clearAccountData(userId);
  await syncMod.enqueueOfflineMutation(userId, "CREATE_TASK", "TASK", "local_diag_task", {
    id: "local_diag_task", title: "Offline task", type: "DAILY", tier: "C",
  });
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => { throw new TypeError("Failed to fetch https://private-host.example/secret"); };
    await assert.rejects(syncMod.synchronizeNow(userId));
    let status = await syncMod.getSyncStatus(userId);
    assert.equal(status.lastFailureCode, "NETWORK");
    assert.equal(status.pendingCount, 1, "a failed connection must preserve the durable outbox write");
    assert.ok(Number.isFinite(status.lastAttemptAt));
    assert.ok(!JSON.stringify(status).includes("private-host"), "diagnostics expose no raw URL or exception text");
    const mobileUser = `${userId}_mobile_transport`;
    await dbMod.clearAccountData(mobileUser);
    globalThis.fetch = async () => { throw new TypeError("Karma network request failed"); };
    await assert.rejects(syncMod.synchronizeNow(mobileUser));
    const mobileFailure = await syncMod.getSyncStatus(mobileUser);
    assert.equal(mobileFailure.lastFailureCode, "NETWORK", "the native bridge's sanitized transport error is classified as network failure");
    assert.equal(mobileFailure.state, "error");
    await dbMod.clearAccountData(mobileUser);
    const [queued] = await dbMod.getOutbox(userId);
    await dbMod.putOutboxMutation(userId, { ...queued, nextRetryAt: 0 }); // model the bounded backoff having elapsed

    globalThis.fetch = async (url, init) => {
      if (String(url).startsWith("/api/sync/push")) {
        const { mutations } = JSON.parse(init?.body ?? "{}");
        return new Response(JSON.stringify({ results: mutations.map(mutation => ({
          clientMutationId: mutation.clientMutationId, status: "APPLIED",
          data: { task: { id: "local_diag_task", title: "Offline task", type: "DAILY", tier: "C", version: 1 } },
        })) }), { status: 200 });
      }
      return new Response(JSON.stringify({ success: true, serverTime: new Date().toISOString(), hasMore: false,
        nextCursor: "0", tasks: [], deletedTaskIds: [] }), { status: 200 });
    };
    status = await syncMod.synchronizeNow(userId);
    assert.equal(status.lastFailureCode, null);
    assert.equal(status.pendingCount, 0);
    assert.ok(status.lastSyncAt);

    for (const [httpStatus, expectedCode] of [[401, "AUTHENTICATION"], [403, "ACCESS_DENIED"], [503, "TEMPORARY_SERVER"]]) {
      const scopedUser = `${userId}_${httpStatus}`;
      await dbMod.clearAccountData(scopedUser);
      globalThis.fetch = async () => new Response("private server detail", { status: httpStatus });
      await assert.rejects(syncMod.synchronizeNow(scopedUser));
      const failed = await syncMod.getSyncStatus(scopedUser);
      assert.equal(failed.lastFailureCode, expectedCode, `HTTP ${httpStatus} is classified without retaining response content`);
      assert.equal(failed.state, "error", "an online account with a failed pull must not report synced");
      assert.ok(!JSON.stringify(failed).includes("private server detail"));
      if (httpStatus === 401) {
        await syncMod.hydrateLocalSnapshot(scopedUser, { userProfile: { id: scopedUser }, tasks: [] });
        taskApi.setActiveOfflineUserId(scopedUser);
        const reply = await localAssistant.runLocalTaskCommand(scopedUser, { kind: "syncStatus" });
        assert.match(reply.text, /sign-in may need to be refreshed/i);
        assert.doesNotMatch(reply.text, /private server detail|private-host/);
        taskApi.setActiveOfflineUserId(null);
      }
      await dbMod.clearAccountData(scopedUser);
    }
  } finally {
    globalThis.fetch = originalFetch;
    await dbMod.clearAccountData(userId);
  }
});

test("sync persists the independent shared cursor and invalidates shared views only on server changes", async () => {
  const userId = "shared_cursor_user";
  await dbMod.clearAccountData(userId);
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  const events = [];
  globalThis.window = { dispatchEvent: event => { events.push(event); return true; } };
  const requested = [];
  globalThis.fetch = async url => {
    requested.push(new URL(String(url), "http://localhost").searchParams);
    return new Response(JSON.stringify({
      success: true, serverTime: new Date().toISOString(), hasMore: false,
      nextCursor: "0", sharedCursor: "7", sharedChanged: true, sharedKinds: ["AssistantMemory"], sharedSnapshotIncluded: true,
      tasks: [], deletedTaskIds: [],
    }), { status: 200 });
  };
  try {
    await syncMod.synchronizeNow(userId);
    assert.equal(requested[0].get("after"), "0");
    assert.equal(requested[0].get("sharedAfter"), "0");
    assert.equal(requested[0].get("sharedBootstrap"), "1");
    assert.equal(await dbMod.getMeta(userId, "sharedChangeCursor"), "7");
    const invalidation = events.find(event => event.type === "karma:shared-state-invalidated");
    assert.deepEqual(invalidation.detail.kinds, ["AssistantMemory"]);

    events.length = 0;
    requested.length = 0;
    globalThis.fetch = async url => {
      requested.push(new URL(String(url), "http://localhost").searchParams);
      return new Response(JSON.stringify({
        success: true, serverTime: new Date().toISOString(), hasMore: false,
        nextCursor: "0", sharedCursor: "7", sharedChanged: false, sharedKinds: [], sharedSnapshotIncluded: false,
        tasks: [], deletedTaskIds: [],
      }), { status: 200 });
    };
    await syncMod.synchronizeNow(userId);
    assert.equal(requested[0].get("sharedAfter"), "7");
    assert.equal(requested[0].get("sharedBootstrap"), "0");
    assert.ok(!events.some(event => event.type === "karma:shared-state-invalidated"));
  } finally {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  }
});

test("Realtime invalidation during a single-flight pull schedules one authoritative catch-up pull", async () => {
  const userId = "shared_cursor_race_user";
  await dbMod.clearAccountData(userId);
  const originalFetch = globalThis.fetch;
  let releaseFirstPull;
  let markFirstPullStarted;
  const firstPullStarted = new Promise(resolve => { markFirstPullStarted = resolve; });
  const firstPullGate = new Promise(resolve => { releaseFirstPull = resolve; });
  const queries = [];
  globalThis.fetch = async url => {
    const params = new URL(String(url), "http://localhost").searchParams;
    queries.push(params);
    if (queries.length === 1) {
      markFirstPullStarted();
      await firstPullGate;
      return new Response(JSON.stringify({ success: true, serverTime: new Date().toISOString(), hasMore: false,
        nextCursor: "0", sharedCursor: "1", sharedChanged: false, sharedSnapshotIncluded: true,
        tasks: [], deletedTaskIds: [] }), { status: 200 });
    }
    return new Response(JSON.stringify({ success: true, serverTime: new Date().toISOString(), hasMore: false,
      nextCursor: "0", sharedCursor: "2", sharedChanged: true, sharedSnapshotIncluded: false,
      tasks: [], deletedTaskIds: [] }), { status: 200 });
  };
  try {
    const first = syncMod.synchronizeNow(userId);
    await firstPullStarted;
    const invalidation = syncMod.synchronizeNow(userId, true);
    assert.equal(invalidation, first);
    releaseFirstPull();
    await Promise.all([first, invalidation]);
    assert.equal(queries.length, 2);
    assert.equal(queries[1].get("sharedAfter"), "1");
    assert.equal(await dbMod.getMeta(userId, "sharedChangeCursor"), "2");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("computeBackoffMs increases with retries", () => {
  const b0 = syncMod.computeBackoffMs(0);
  const b4 = syncMod.computeBackoffMs(4);
  assert.ok(b0 >= 1000 && b0 < 2000);
  assert.ok(b4 >= 16000 && b4 < 17000);
});

test("gamification computeTaskReward applies diminishing returns, streak, duration, and weekly bonus", () => {
  const normal = gamMod.computeTaskReward({
    tier: "S",
    tierCountToday: 0,
    streakDays: 7,
    fraction: 0.5,
    durationMet: true,
    isWeekly: true,
  });
  // S base=100 * 0.5 = 50 * 1.3 (7d streak) = 65 * 1.25 (duration) = 81.25 + 5 (weekly*0.5) = 86
  assert.equal(normal.totalXP, 86);
  assert.equal(normal.coins, 8);

  const diminished = gamMod.computeTaskReward({
    tier: "C",
    tierCountToday: 10,
    streakDays: 1,
    fraction: 1,
    durationMet: false,
    isWeekly: false,
  });
  // C base=10 * 0.1 = 1 XP
  assert.equal(diminished.totalXP, 1);
});

test("offline progress summary includes rank and coins and labels stale cached totals", () => {
  assert.equal(gamMod.formatProgressSummary({ xp: 500, coins: 50, streakDays: 3, synced: true }),
    "Your last synced totals: level 2 · Script Kiddie, 500 XP, 50 coins, and a 3-day streak. 1500 XP to the next level.");
  assert.match(gamMod.formatProgressSummary({ xp: 10, coins: 1, streakDays: 0, synced: false }), /changes waiting to sync/);
});

test("background sync shares the task cursor, preserves the UI shared cursor and durably acknowledges stable outbox IDs", async () => {
  const userId = "background_sync_transaction_test";
  const original = Object.getOwnPropertyDescriptor(globalThis,"navigator");
  Object.defineProperty(globalThis,"navigator",{configurable:true,value:{onLine:true,locks:{request:async(name,options,callback)=>{assert.equal(name,`karma-sync-${userId}`);assert.equal(options.ifAvailable,true);return callback({name});}}}});
  try {
    await dbMod.clearAccountData(userId);
    await dbMod.setMeta(userId,"sharedChangeCursor","3");
    const row=await syncMod.enqueueOfflineMutation(userId,"CREATE_TASK","TASK","local_bg",{title:"Background",type:"DAILY",tier:"C"});
    const paths=[];
    const result=await syncMod.synchronizeNow(userId,false,{current:()=>true,request:async(path,init)=>{
      paths.push(path);
      if(path==="/api/sync/push"){
        assert.equal(JSON.parse(init.body).mutations[0].clientMutationId,row.clientMutationId);
        return new Response(JSON.stringify({results:[{clientMutationId:row.clientMutationId,status:"APPLIED",data:{task:{id:"local_bg",title:"Background",userId,version:1}}}]}));
      }
      assert.match(path,/sharedAfter=3&sharedBootstrap=1&limit=25$/);
      return new Response(JSON.stringify({serverTime:new Date().toISOString(),hasMore:false,nextCursor:"8",tasks:[],deletedTaskIds:[],sharedCursor:"5",sharedSnapshotIncluded:true}));
    }});
    assert.equal(paths.length,2);assert.equal(result.pendingCount,0);
    assert.equal(await dbMod.getMeta(userId,"taskChangeCursor"),"8");
    assert.equal(await dbMod.getMeta(userId,"sharedChangeCursor"),"3");
    assert.equal(await dbMod.getMeta(userId,"sharedChangeBootstrappedV2"),null);
    assert.equal(await dbMod.getMeta(userId,syncMod.BACKGROUND_PULL_REQUIRED),false);
    assert.equal((await dbMod.getLocalTasks(userId))[0].id,"local_bg");
  } finally {if(original)Object.defineProperty(globalThis,"navigator",original);else delete globalThis.navigator;}
});

test("lost pull response retains a durable catch-up marker after the mutation was acknowledged", async () => {
  const userId="background_sync_lost_pull_test";
  const original=Object.getOwnPropertyDescriptor(globalThis,"navigator");
  Object.defineProperty(globalThis,"navigator",{configurable:true,value:{onLine:true,locks:{request:async(name,options,callback)=>callback({name})}}});
  try {
    await dbMod.clearAccountData(userId);
    const row=await syncMod.enqueueOfflineMutation(userId,"CREATE_TASK","TASK","local_bg_lost",{title:"Background",type:"DAILY",tier:"C"});
    await assert.rejects(syncMod.synchronizeNow(userId,false,{current:()=>true,request:async(path)=>{
      if(path==="/api/sync/push")return new Response(JSON.stringify({results:[{clientMutationId:row.clientMutationId,status:"APPLIED",data:{task:{id:"local_bg_lost",title:"Background",userId,version:1}}}]}));
      throw Error("Karma network request failed");
    }}),/network request failed/);
    assert.equal((await dbMod.getOutbox(userId)).length,0);
    assert.equal(await dbMod.getMeta(userId,syncMod.BACKGROUND_PULL_REQUIRED),true);
    await syncMod.synchronizeNow(userId,false,{current:()=>true,request:async(path)=>{assert.match(path,/^\/api\/sync\/pull/);return new Response(JSON.stringify({serverTime:new Date().toISOString(),hasMore:false,nextCursor:"1",tasks:[],deletedTaskIds:[]}));}});
    assert.equal(await dbMod.getMeta(userId,syncMod.BACKGROUND_PULL_REQUIRED),false);
  } finally {if(original)Object.defineProperty(globalThis,"navigator",original);else delete globalThis.navigator;}
});
