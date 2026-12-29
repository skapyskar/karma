import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const { runRoutineWithDeviceActions } = await createJiti(import.meta.url).import("../src/lib/assistant/routineDeviceClient.ts");

test("a pending Focus action is claimed once and an interrupted action is not repeated", async () => {
  const original = { fetch: globalThis.fetch, window: globalThis.window, localStorage: globalThis.localStorage,
    navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator") };
  const values = new Map();
  const action = { actionId: "a7acb00d-babd-4f14-b529-4eed4f750601", operationId: "routine_abcdefghi_1", ordinal: 1,
    capabilityId: "focus.start", input: { minutes: 25, taskSelection: "none" } };
  let executions = 0;
  let receipt;
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { locks: { request: async (_key, callback) => callback() } } });
  globalThis.localStorage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  globalThis.window = { dispatchEvent(event) { executions++; event.detail.handled = true;
    if (event.type === "karma:focus-authority-command") event.detail.pending = Promise.resolve({success:true,message:"Started a 25-minute focus session.",state:{ state: "running", remainingSeconds: 1500, durationSeconds: 1500, taskId: null, taskTitle: null }});
    return true; } };
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body.claimAction) return Response.json({ status: "CLAIMED" });
    if (body.deviceReceipt) { receipt = body.deviceReceipt; return Response.json({ status: "COMPLETED" }); }
    return Response.json({ status: "WAITING_DEVICE", pendingAction: action });
  };
  try {
    const body = { confirmed: true, expectedVersion: 1, requestId: "test-request-1" };
    assert.equal((await runRoutineWithDeviceActions("user-1", "routine-1", body)).status, "COMPLETED");
    assert.equal(executions, 1);
    assert.equal(receipt.success, true);
    values.set(`skar:routine-device:user-1:${action.actionId}`, "started");
    await runRoutineWithDeviceActions("user-1", "routine-1", body);
    assert.equal(executions, 1);
    assert.equal(receipt.success, false);
    assert.match(receipt.message, /uncertain/);
    globalThis.fetch = async (_url, options) => JSON.parse(options.body).claimAction
      ? Response.json({ error: "Claimed by another device" }, { status: 409 })
      : Response.json({ status: "WAITING_DEVICE", pendingAction: action });
    await assert.rejects(runRoutineWithDeviceActions("user-1", "routine-1", body), /another device/);
    assert.equal(executions, 1);
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });
    await assert.rejects(runRoutineWithDeviceActions("user-1", "routine-1", body), /cannot safely coordinate/);
    assert.equal(executions, 1);
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { locks: { request: async (_key, callback) => callback() } } });
    const musicAction = { ...action, actionId: "b7acb00d-babd-4f14-b529-4eed4f750601", capabilityId: "audio.music.control", input: { action: "pause" } };
    globalThis.window.dispatchEvent = event => { event.detail.handled = true; event.detail.execute = async () => "The music player did not pause.";
      event.detail.snapshot = async () => ({ playing: true, asset: "track" }); return true; };
    globalThis.fetch = async (_url, options) => {
      const request = JSON.parse(options.body);
      if (request.claimAction) return Response.json({ status: "CLAIMED" });
      if (request.deviceReceipt) { receipt = request.deviceReceipt; return Response.json({ status: "PARTIALLY_COMMITTED" }); }
      return Response.json({ status: "WAITING_DEVICE", pendingAction: musicAction });
    };
    await runRoutineWithDeviceActions("user-1", "routine-1", body);
    assert.equal(receipt.success, false);
    assert.match(receipt.message, /did not pause/);

    const reminderAction = { ...action, actionId: "c8acb00d-babd-4f14-b529-4eed4f750601", capabilityId: "focus.break-reminder", input: {} };
    globalThis.window.dispatchEvent = event => { event.detail.handled = true; event.detail.execute = async () => ({ ok: true, message: "Break cue scheduled for the end of Focus." }); return true; };
    globalThis.fetch = async (_url, options) => {
      const request = JSON.parse(options.body);
      if (request.claimAction) return Response.json({ status: "CLAIMED" });
      if (request.deviceReceipt) { receipt = request.deviceReceipt; return Response.json({ status: "COMPLETED" }); }
      return Response.json({ status: "WAITING_DEVICE", pendingAction: reminderAction });
    };
    await runRoutineWithDeviceActions("user-1", "routine-1", body);
    assert.equal(receipt.success, true);
    assert.equal(receipt.message, "Break cue scheduled for the end of Focus.");
  } finally {
    globalThis.fetch = original.fetch; globalThis.window = original.window; globalThis.localStorage = original.localStorage;
    if (original.navigator) Object.defineProperty(globalThis, "navigator", original.navigator); else delete globalThis.navigator;
  }
});

test("claimed routine audio controls map seek, shuffle and repeat to verified player commands", async () => {
  const original = { fetch: globalThis.fetch, window: globalThis.window, localStorage: globalThis.localStorage,
    navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator") };
  const values = new Map();
  const state = { playing: true, asset: "/audio/music/track.m4a", currentTime: 0, duration: 300, volume: 65, shuffle: false, repeatMode: "off",
    rain: false, fire: false, wind: false, ocean: false, ambientVolumes: { rain: 50, fire: 50, wind: 50, ocean: 50 }, masterVolume: 70 };
  let receipt;
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { locks: { request: async (_key, callback) => callback() } } });
  globalThis.localStorage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  globalThis.window = { dispatchEvent(event) {
    event.detail.handled = true;
    event.detail.snapshot = async () => ({ ...state });
    event.detail.execute = async () => {
      const command = event.detail.command;
      if (command.action === "seek") state.currentTime = command.value;
      if (command.action === "shuffle") state.shuffle = command.enabled;
      if (command.action === "repeat") state.repeatMode = command.mode;
      if (command.kind === "ambience" && command.action === "volume") {
        if (command.key === "master") state.masterVolume = command.value;
        else state.ambientVolumes[command.key] = command.value;
      }
      return "Updated playback state.";
    };
    return true;
  } };
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body.claimAction) return Response.json({ status: "CLAIMED" });
    if (body.deviceReceipt) { receipt = body.deviceReceipt; return Response.json({ status: "COMPLETED" }); }
    return Response.json({ status: "WAITING_DEVICE", pendingAction: body.pendingAction });
  };
  try {
    const { runRoutineWithDeviceActions } = await createJiti(import.meta.url).import("../src/lib/assistant/routineDeviceClient.ts");
    const inputs = [
      { channel: "music", action: "seek", value: 90 },
      { channel: "music", action: "shuffle", enabled: true },
      { channel: "music", action: "repeat", mode: "one" },
      { channel: "ambience", action: "volume", key: "rain", value: 37 },
      { channel: "ambience", action: "volume", key: "master", value: 73 },
    ];
    for (const [index, input] of inputs.entries()) {
      const action = { actionId: `d${index}acb00d-babd-4f14-b529-4eed4f750601`, operationId: `routine_abcdefghi_${index + 1}`,
        ordinal: 1, capabilityId: "audio.music.control", input };
      globalThis.fetch = async (_url, options) => {
        const body = JSON.parse(options.body);
        if (body.claimAction) return Response.json({ status: "CLAIMED" });
        if (body.deviceReceipt) { receipt = body.deviceReceipt; return Response.json({ status: "COMPLETED" }); }
        return Response.json({ status: "WAITING_DEVICE", pendingAction: action });
      };
      await runRoutineWithDeviceActions("user-1", `routine-${index}`, { confirmed: true, expectedVersion: 1, requestId: `device-test-${index}` });
      assert.equal(receipt.success, true, `${input.action} receipt should be grounded in the player snapshot`);
      assert.equal(receipt.state.currentTime, state.currentTime);
      assert.equal(receipt.state.shuffle, state.shuffle);
      assert.equal(receipt.state.repeatMode, state.repeatMode);
      if (input.channel === "ambience") {
        assert.equal(receipt.state.ambientVolumes.rain, state.ambientVolumes.rain);
        assert.equal(receipt.state.masterVolume, state.masterVolume);
      }
    }
  } finally {
    globalThis.fetch = original.fetch; globalThis.window = original.window; globalThis.localStorage = original.localStorage;
    if (original.navigator) Object.defineProperty(globalThis, "navigator", original.navigator); else delete globalThis.navigator;
  }
});

test('status-only checks never claim or execute a waiting device action',async()=>{
 const previous=globalThis.fetch;let calls=0;
 globalThis.fetch=async(_url,init)=>{calls++;assert.equal(JSON.parse(init.body).checkOnly,true);return Response.json({status:'WAITING_DEVICE',pendingAction:{actionId:'untrusted'}});};
 try { const result=await runRoutineWithDeviceActions('user-1','routine-1',{confirmed:true,expectedVersion:1,requestId:'request-123',checkOnly:true});assert.equal(result.status,'WAITING_DEVICE');assert.equal(calls,1); }
 finally {globalThis.fetch=previous;}
});
