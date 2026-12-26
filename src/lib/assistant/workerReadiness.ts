/** Local scope check only. A restored wake binding is not server authorization. */
export type WorkerBindingFailure = { status: "binding_missing" | "binding_mismatch" | "profile_missing" | "storage_failed" };
export type WorkerReadiness = { status: "ready"; taskCount: number; pendingTaskCount: number } | WorkerBindingFailure;
export type WorkerIdentity = { status: "bound"; account: string; nonce: string } | WorkerBindingFailure;
export type CachedSnapshot = { tasks: Record<string, unknown>[]; userProfile?: Record<string, unknown> };
type WorkerStorage = Pick<Storage, "getItem">;
const ACCOUNT_KEY = "karma.mobile.account";
const NONCE_KEY = "karma-wake-session-v1";
const NONCE = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const SCOPE = /^[a-f0-9]{64}$/;

/** Retain the exact account/nonce captured before any asynchronous work. */
export async function bindWorkerSnapshot(scope: string, storage: WorkerStorage,
  readSnapshot: (account: string) => Promise<CachedSnapshot>) {
  try {
    const account = storage.getItem(ACCOUNT_KEY);
    const nonce = storage.getItem(NONCE_KEY);
    if (!account || account !== account.trim() || account.length > 128 || !nonce || !NONCE.test(nonce)) {
      return { status: "binding_missing" } as const;
    }
    if (!SCOPE.test(scope)) return { status: "binding_mismatch" } as const;
    const current = () => storage.getItem(ACCOUNT_KEY) === account && storage.getItem(NONCE_KEY) === nonce;
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${account}\u0000${nonce}`));
    const derived = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
    if (derived !== scope || !current()) return { status: "binding_mismatch" } as const;
    const snapshot = await readSnapshot(account);
    if (!current()) return { status: "binding_mismatch" } as const;
    if (snapshot.userProfile?.id !== account) return { status: "profile_missing" } as const;
    return { status: "bound", account, nonce, current, snapshot } as const;
  } catch {
    return { status: "storage_failed" } as const;
  }
}

export async function inspectWorkerReadiness(scope: string, storage: WorkerStorage,
  readSnapshot: (account: string) => Promise<CachedSnapshot>): Promise<WorkerReadiness> {
  const binding = await bindWorkerSnapshot(scope, storage, readSnapshot);
  if (binding.status !== "bound") return binding;
  if (!binding.current()) return { status: "binding_mismatch" };
  return { status: "ready", taskCount: binding.snapshot.tasks.length,
    pendingTaskCount: binding.snapshot.tasks.filter(task => task._pendingLocal === true).length };
}

/** Internal worker-to-native identity transfer; never a credential or diagnostic. */
export async function restoreWorkerIdentity(scope: string, storage: WorkerStorage,
  readSnapshot: (account: string) => Promise<CachedSnapshot>): Promise<WorkerIdentity> {
  const binding = await bindWorkerSnapshot(scope, storage, readSnapshot);
  if (binding.status !== "bound") return binding;
  if (!binding.current()) return { status: "binding_mismatch" };
  return { status: "bound", account: binding.account, nonce: binding.nonce };
}
