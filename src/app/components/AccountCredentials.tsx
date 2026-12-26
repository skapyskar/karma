"use client";

import { useEffect, useState, type FormEvent } from "react";
import { validatePassword } from "@/lib/password";
import { normalizeUsername, validateUsername } from "@/lib/username";
import { inputCls, labelCls, HudButton } from "./ui";

type Profile = { username: string | null; hasPassword: boolean; recentOAuth: boolean };
type Metadata = Pick<Profile, "username" | "hasPassword">;
let cached: { account: string; data: Metadata; at: number } | undefined;
let pending: { account: string; promise: Promise<Profile> } | undefined;
let generation = 0;
export function clearAccountProfileCache() { cached = undefined; pending = undefined; generation++; }
function peekProfile(account: string): Profile | null {
  return cached?.account === account && Date.now() - cached.at < 5 * 60_000 ? { ...cached.data, recentOAuth: false } : null;
}
export function warmAccountProfile(account: string) {
  if (!peekProfile(account)) void preloadAccountProfile(account).catch(() => {});
}
export function preloadAccountProfile(account: string): Promise<Profile> {
  if (pending?.account === account) return pending.promise;
  if (cached?.account !== account) cached = undefined;
  const ticket = ++generation;
  const promise = (async () => {
    const res = await fetch("/api/auth/complete-profile", { headers: { "X-Karma-Account": account }, cache: "no-store" });
    const data = await res.json().catch(() => null);
    if (!res.ok || typeof data?.hasPassword !== "boolean") {
      if (ticket === generation && (res.status === 401 || res.status === 403)) cached = undefined;
      throw new Error(res.status === 401 || res.status === 403 ? "Sign in again to load account settings." : `Account settings unavailable (HTTP ${res.status}).`);
    }
    if (ticket !== generation) throw new Error("Account changed. Reload settings.");
    cached = { account, at: Date.now(), data: { username: data.username, hasPassword: data.hasPassword } };
    return data as Profile;
  })().finally(() => { if (ticket === generation) pending = undefined; });
  pending = { account, promise };
  return promise;
}

export default function AccountCredentials({ userId, onSaved, knownUsername }: { userId: string; onSaved?: () => void; knownUsername?: string | null }) {
  // Only non-secret account metadata is cached in memory. Authorization requires a live GET.
  const [profile, setProfile] = useState<Profile | null>(() => peekProfile(userId));
  const [username, setUsername] = useState(() => peekProfile(userId)?.username ?? knownUsername ?? "");
  const [verified, setVerified] = useState(false);
  const [loading, setLoading] = useState(true);
  const [currentPassword, setCurrentPassword] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const data = await preloadAccountProfile(userId);
        if (active) { setProfile(data); setUsername(data.username ?? ""); setNotice(""); setVerified(true); }
      } catch (error) { if (active) { setVerified(false); setProfile(peekProfile(userId)); setNotice(error instanceof Error ? error.message : "Could not load account settings. Connect and retry."); } }
      finally { if (active) setLoading(false); }
    })();
    return () => { active = false; };
  }, [userId, retry]);

  const valid = !validateUsername(normalizeUsername(username)) && (!password || (!validatePassword(password) && password === confirm));
  const authorized = profile?.hasPassword ? !!currentPassword : profile?.recentOAuth;
  const changed = normalizeUsername(username) !== profile?.username || !!password;
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!profile || !verified || loading || !valid || !authorized || !changed || busy) return;
    setBusy(true); setNotice("");
    try {
      const res = await fetch("/api/auth/complete-profile", { method: "POST", headers: { "Content-Type": "application/json", "X-Karma-Account": userId }, body: JSON.stringify({ username, currentPassword, password }) });
      const data = await res.json();
      if (!res.ok || !data?.success) { setNotice(data?.error ?? "Could not save credentials."); return; }
      clearAccountProfileCache();
      setProfile({ username: data.username, hasPassword: data.hasPassword, recentOAuth: false });
      setUsername(data.username); setNotice("Account credentials updated."); onSaved?.();
    } catch { setNotice("Could not confirm the update. Reload account settings before retrying."); }
    finally { setCurrentPassword(""); setPassword(""); setConfirm(""); setShow(false); setBusy(false); }
  }

  function generate() {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const value = "Aa1!" + Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
    setPassword(value); setConfirm(value); setShow(true);
  }

  return <section className="mobile-brief grid gap-3 p-4" aria-label="Account credentials">
    <h2 className="font-bold">Account credentials</h2>
    {notice && <p role="status" className="text-sm text-ink2">{notice}</p>}
    {!verified || loading || !profile ? <>
      {username && <p className="text-sm">Username: {username}</p>}
      {profile && <p className="text-xs text-ink3">Last loaded: password login {profile.hasPassword ? "enabled" : "not enabled"}.</p>}
      <p className="text-sm text-ink3">{loading ? "Checking account settings…" : "Connect to verify your account before making changes."}</p>
      <HudButton disabled={loading} onClick={() => { setVerified(false); setLoading(true); setNotice(""); setRetry(n => n + 1); }}>Reload</HudButton>
    </> : <form className="grid gap-3" onSubmit={save}>
      <p className="text-sm text-ink3">{profile.hasPassword ? "Password login is enabled. Verify your current password to make changes." : "Password login is optional. You can continue to use your linked sign-in provider."}</p>
      {!profile.hasPassword && !profile.recentOAuth && <p className="text-sm">Sign out and sign in again with Google or GitHub to change these settings. A fresh OAuth sign-in is valid for 10 minutes and can be used once.</p>}
      <label className={labelCls}>Username<input className={inputCls} value={username} onChange={e => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} required /></label>
      {profile.hasPassword && <label className={labelCls}>Current password<input className={inputCls} type="password" value={currentPassword} onChange={e => setCurrentPassword(e.target.value)} autoComplete="current-password" required /></label>}
      <label className={labelCls}>{profile.hasPassword ? "New password (optional)" : "Set password (optional)"}<input className={inputCls} type={show ? "text" : "password"} value={password} onChange={e => setPassword(e.target.value)} autoComplete="new-password" /></label>
      <div className="flex flex-wrap gap-2"><HudButton type="button" variant="ghost" onClick={generate} disabled={busy}>Generate password</HudButton><HudButton type="button" variant="ghost" onClick={() => setShow(v => !v)}>{show ? "Hide" : "Show"}</HudButton></div>
      {!!password && <><label className={labelCls}>Confirm password<input className={inputCls} type="password" value={confirm} onChange={e => setConfirm(e.target.value)} autoComplete="new-password" /></label><p className="text-xs text-ink3">{validatePassword(password) ?? (password !== confirm ? "Passwords do not match." : "Save this password in your password manager before continuing. Other signed-in sessions will be revoked.")}</p></>}
      <HudButton type="submit" variant="primary" disabled={!valid || !authorized || !changed || busy}>{busy ? "Saving…" : "Save credentials"}</HudButton>
    </form>}
  </section>;
}
