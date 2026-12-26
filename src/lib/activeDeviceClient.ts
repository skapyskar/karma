import type { RealtimeSession } from "./offline/realtimeSession";
// Client-only ownership state. Never persist the lease token or put it in logs.
export type DeviceKind = "web" | "android";
export type ClientProof = { userId: string; holderKey: string; leaseId: string; deadline: number; monotonicDeadline: number };
let required = false;
let offlineTaskWindowEnabled = false;
let ownershipGeneration = 0;
let proof: ClientProof | null = null;
let writable = false;
let bootstrap: { userId: string; promise: Promise<unknown> } | null = null;
let realtime: { userId: string; session: RealtimeSession } | null = null;
export function setDeviceRealtime(userId: string, session: RealtimeSession) { realtime = { userId, session }; }
export function getDeviceRealtime(userId: string) { return realtime?.userId === userId ? realtime.session : undefined; }
export function setDevicePolicy(enforced: boolean, allowForegroundOfflineTasks = false) {
  ownershipGeneration++;
  offlineTaskWindowEnabled = enforced && allowForegroundOfflineTasks;
  required = enforced; proof = null; writable = false; bootstrap = null; realtime = null;
}
export function setDeviceProof(value: ClientProof) {
  if (proof && (proof.userId !== value.userId || proof.holderKey !== value.holderKey || proof.leaseId !== value.leaseId)) ownershipGeneration++;
  proof = value;
}
export function setDeviceWritable(value: boolean) {
  if (writable && !value) ownershipGeneration++;
  writable = value;
}
export function setDeviceBootstrap(userId: string, promise: Promise<unknown>) { bootstrap = { userId, promise }; }
export function getDeviceBootstrap(userId: string) { return bootstrap?.userId === userId ? bootstrap.promise : undefined; }
export function makeClientProof(userId: string, holderKey: string, leaseId: string, started: number, monotonicStarted: number): ClientProof {
  // Conservative 10-second margin relative to the server's 90-second lease.
  return { userId, holderKey, leaseId, deadline: started + 80_000, monotonicDeadline: monotonicStarted + 80_000 };
}
export function validClientProof(value: ClientProof | null, wall = Date.now(), mono = performance.now()): value is ClientProof {
  return !!value && wall < value.deadline && mono < value.monotonicDeadline;
}
export function currentDeviceProof() { return validClientProof(proof) ? proof : null; }
export function assertDeviceWritable(userId: string) {
  if (required && (!writable || currentDeviceProof()?.userId !== userId || (typeof navigator !== "undefined" && navigator.onLine === false))) {
    throw new Error("Active device ownership is unavailable. Your saved changes are retained.");
  }
}
/** Only foreground Android task-outbox admission may use the remaining live
 * lease while offline. No token is persisted or lease duration extended. */
export function canQueueOfflineTaskWrites(userId: string) {
  return required && offlineTaskWindowEnabled && writable &&
    currentDeviceProof()?.userId === userId && typeof document !== "undefined" &&
    document.visibilityState === "visible";
}
function isOffline() { return typeof navigator !== "undefined" && navigator.onLine === false; }
/** Capture ownership incarnation before asynchronous storage work. Recheck at
 * insertion; offline admission additionally requires a matching cached profile. */
export function beginLocalTaskWrite(userId: string): (profileId: unknown) => void {
  const generation = ownershipGeneration;
  const original = currentDeviceProof();
  const startedOffline = isOffline();
  function check() {
    if (generation !== ownershipGeneration || (required && (!original ||
      currentDeviceProof()?.leaseId !== original.leaseId || currentDeviceProof()?.holderKey !== original.holderKey))) {
      throw new Error("Active device ownership changed. Your saved changes are retained.");
    }
    if (required && isOffline()) {
      if (!canQueueOfflineTaskWrites(userId)) throw new Error("Offline task ownership is unavailable.");
    } else assertDeviceWritable(userId);
  }
  check();
  return profileId => {
    check();
    if (required && (startedOffline || isOffline()) && profileId !== userId) throw new Error("Offline task account is unavailable.");
  };
}
export function clearDeviceProof() { ownershipGeneration++; proof = null; writable = false; bootstrap = null; realtime = null; }
const exempt = new Set(["/api/mobile/health", "/api/session/active-device", "/api/auth/mobile-logout", "/api/auth/mobile-exchange", "/api/auth/credentials-login", "/api/auth/signup", "/api/auth/username-available"]);
export function protectedDevicePath(path: string) {
  if (exempt.has(path)) return false;
  if (path.startsWith("/api/auth/") && path !== "/api/auth/complete-profile") return false;
  return path.startsWith("/api/");
}
