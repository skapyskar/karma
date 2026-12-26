import type { SyncFailureCode } from "./syncEngine";

export function classifySyncFailure(error: unknown): SyncFailureCode {
  const message = typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
    ? error.message : String(error ?? "");
  if (/Karma session (?:is changing|changed during background request|cleanup)/i.test(message)) return "AUTHENTICATION";
  if (/Karma (?:background )?network queue is busy|Karma request cancelled or expired before dispatch|^offline$/i.test(message)) return "NETWORK";
  const status = message.match(/HTTP\s+(\d{3})/i)?.[1];
  if (status === "401") return "AUTHENTICATION";
  if (status === "403") return "ACCESS_DENIED";
  if (status === "408" || status === "429" || (status && Number(status) >= 500)) return "TEMPORARY_SERVER";
  if (status && Number(status) >= 400) return "SERVER_REJECTED";
  if (/failed to fetch|networkerror|network request failed|DNS lookup failed|TLS connection failed|load failed|connection (?:refused|reset)|timed? ?out/i.test(message)) return "NETWORK";
  if (/indexeddb|local transaction|quota|transaction aborted/i.test(message)) return "LOCAL_STORAGE";
  if (/invalid|malformed|cursor|acknowledg|missing authoritative/i.test(message)) return "INVALID_RESPONSE";
  return "UNKNOWN";
}

// Four fast recovery attempts; subsequent automatic data retries require pending mutations.
// A successful pass or a new connectivity event resets the retry budget.
export function createSyncRecovery(
  schedule: (delay: number, run: () => void) => () => void,
  retry: () => void,
  random: () => number = Math.random,
) {
  let attempts = 0;
  let cancel: (() => void) | undefined;
  function reset() {
    cancel?.();
    cancel = undefined;
    attempts = 0;
  }
  return {
    reset,
    failed(code: SyncFailureCode) {
      if (code !== "NETWORK" && code !== "TEMPORARY_SERVER") {
        reset();
        return;
      }
      if (cancel || attempts >= 4) return;
      const delay = 3000 * 2 ** attempts++ + Math.floor(random() * 500);
      cancel = schedule(delay, () => {
        cancel = undefined;
        retry();
      });
    },
  };
}
