"use client";

import { useState } from "react";
import { Panel, HudButton, inputCls } from "../../components/ui";
import { searchUsername, inviteToFam, revokeFamInvite } from "../famApi";
import { writeClipboard } from "@/lib/deviceShare";

export default function SearchByUsernamePanel({ famId, account }: { famId: string | null; account?: string }) {
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{ id: string; username: string; name: string | null } | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [invited, setInvited] = useState(false);
  const [link, setLink] = useState<{ id: string; value: string } | null>(null);
  const [notice, setNotice] = useState("");
  const createLink = async () => {
    if (!famId || busy || link) return;
    setBusy(true); setNotice("");
    const res = await inviteToFam({ famId }, account);
    setBusy(false);
    if (res?.success) setLink({ id: res.invite.id, value: res.link || res.invite.id });
    else setNotice("Could not create invitation.");
  };
  const copyLink = async () => {
    if (!link) return;
    try { await writeClipboard(link.value); setNotice("Invitation copied. Send it to one person."); }
    catch { setNotice("Copy failed. Select and copy the displayed invitation instead."); }
  };
  const revokeLink = async () => {
    if (!link || busy) return;
    setBusy(true);
    const res = await revokeFamInvite(link.id, account);
    setBusy(false);
    if (res?.success) { setLink(null); setNotice("Invitation revoked."); }
    else setNotice("Could not revoke. It may already be used or unavailable.");
  };

  const onSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setInvited(false);
    const res = await searchUsername(query);
    setResult(res?.user ?? null);
    setBusy(false);
  };

  const onInvite = async () => {
    if (!famId || !result) return;
    setBusy(true);
    const res = await inviteToFam({ famId, username: result.username }, account);
    setBusy(false);
    if (res) setInvited(true);
  };

  return (
    <Panel title="Invite to Fam" accent="gold">
      {famId && <div className="flex flex-col gap-2 mb-4">
        <p className="text-sm text-ink3">Create a single-use invitation valid for up to 7 days. Anyone holding it can join once.</p>
        {!link ? <HudButton type="button" disabled={busy} onClick={() => void createLink()}>Create invitation link</HudButton> : <>
          <input aria-label="Invitation link or code" className={inputCls} readOnly value={link.value} />
          <div className="flex flex-wrap gap-2">
            <HudButton type="button" onClick={() => void copyLink()}>Copy invitation</HudButton>
            <HudButton type="button" variant="danger" disabled={busy} onClick={() => void revokeLink()}>Revoke</HudButton>
          </div>
        </>}
        <p role="status" className="text-sm text-ink3">{notice}</p>
      </div>}
      <p className="text-sm text-ink3 mb-2">Or search by username</p>
      <form onSubmit={onSearch} className="flex gap-2 mb-3">
        <input
          className={inputCls}
          placeholder="username"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <HudButton type="submit" variant="primary" disabled={busy || !query}>
          Search
        </HudButton>
      </form>
      {result === null && <p className="text-sm text-ink3">No user found.</p>}
      {result && (
        <div className="chip r-lg flex items-center gap-3 px-3.5 py-2.5">
          <span className="flex-1 text-sm font-semibold truncate">@{result.username}</span>
          {famId && (
            <HudButton variant="primary" onClick={onInvite} disabled={busy || invited}>
              {invited ? "Invited" : "Invite"}
            </HudButton>
          )}
        </div>
      )}
    </Panel>
  );
}
