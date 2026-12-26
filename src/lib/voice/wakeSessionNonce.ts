/** Generate a cryptographic UUID for binding native wake delivery to the browser session. */
export function createWakeSessionNonce(): string {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi?.getRandomValues) return "";
  const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const SESSION_NONCE_KEY = "karma-wake-session-v1";
const SESSION_NONCE_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

/** Keep one nonce across wake-driven activity/WebView recreation; native code stores only its hash with the account ID. */
export function getWakeSessionNonce(): string {
  if (typeof window === "undefined") return createWakeSessionNonce();
  try {
    const existing = window.localStorage.getItem(SESSION_NONCE_KEY);
    if (existing && SESSION_NONCE_PATTERN.test(existing)) return existing;
    const next = createWakeSessionNonce();
    if (next) window.localStorage.setItem(SESSION_NONCE_KEY, next);
    return next;
  } catch {
    return createWakeSessionNonce();
  }
}

export function clearWakeSessionNonce(): void {
  if (typeof window === "undefined") return;
  try { window.localStorage.removeItem(SESSION_NONCE_KEY); } catch { /* Sign-out continues even when browser storage is unavailable. */ }
}
