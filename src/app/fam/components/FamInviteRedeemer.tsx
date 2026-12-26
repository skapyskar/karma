"use client";

import { useState } from "react";
import { Panel, HudButton, inputCls } from "../../components/ui";
import { parseFamInviteLink } from "@/lib/famInviteLink";
import { previewFamInvite, respondToInvite } from "../famApi";

export default function FamInviteRedeemer({ account, onJoined, fromLink = false }: { account: string; onJoined?: () => void; fromLink?: boolean }) {
  const [input, setInput] = useState("");
  const [preview, setPreview] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [joined, setJoined] = useState(false);
  const check = async () => {
    const id = parseFamInviteLink(input || (fromLink ? window.location.hash : ""));
    if (!id) { setNotice("Paste a valid Karma invitation link or code."); return; }
    setBusy(true); setPreview(null); setNotice("");
    const result = await previewFamInvite(id, account);
    setBusy(false);
    if (result?.success) setPreview({ id, name: result.fam.name });
    else setNotice("Invitation unavailable. Check your connection or ask for a new link.");
  };
  const join = async () => {
    if (!preview || busy) return;
    setBusy(true);
    const result = await respondToInvite({ inviteId: preview.id, action: "accept" }, account);
    setBusy(false);
    if (result?.success) {
      setJoined(true); setPreview(null); setInput(""); setNotice("You joined the Fam.");
      if (fromLink) history.replaceState(null, "", window.location.pathname);
      onJoined?.();
    } else { setPreview(null); setNotice("Could not join. Check your connection or ask for a fresh invitation."); }
  };
  return <Panel title="Join with an invitation" accent="cyan">
    {!joined && <div className="flex flex-col gap-2">
      {!fromLink && <input aria-label="Invitation link or code" className={inputCls} value={input} disabled={busy} onChange={e => { setInput(e.target.value); setPreview(null); setNotice(""); }} placeholder="Paste invitation link or code" />}
      {!preview ? <HudButton type="button" disabled={busy} onClick={() => void check()}>Check invitation</HudButton> : <>
        <p>Join <strong>{preview.name}</strong> using this single-use invitation?</p>
        <HudButton type="button" disabled={busy} onClick={() => void join()}>Confirm join</HudButton>
        <HudButton type="button" variant="ghost" disabled={busy} onClick={() => setPreview(null)}>Cancel</HudButton>
      </>}
    </div>}
    <p role="status" className="text-sm text-ink3">{notice}</p>
    {joined && (fromLink ? <a className="chip r-md px-2 py-1" href="/dashboard?scrollTo=fam">Open My Fams</a> : <HudButton type="button" onClick={() => { setJoined(false); setNotice(""); }}>Join another Fam</HudButton>)}
  </Panel>;
}
