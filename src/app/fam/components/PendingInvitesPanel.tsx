"use client";

import { useState } from "react";
import { Panel, HudButton } from "../../components/ui";
import { PendingInvite, respondToInvite } from "../famApi";

export default function PendingInvitesPanel({
  invites,
  onResolved,
}: {
  invites: PendingInvite[];
  onResolved: () => void;
}) {
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const respond = async (inviteId: string, action: "accept" | "decline") => {
    setBusy(true); setNotice("");
    const result = await respondToInvite({ inviteId, action });
    setBusy(false);
    if (result?.success) onResolved(); else setNotice("Could not resolve invitation. Please retry.");
  };

  return (
    <Panel title="Pending invites" accent="cyan">
      <p role="status" className="text-sm text-ink3">{notice}</p>
      {invites.length === 0 ? (
        <p className="text-sm text-ink3">No pending invites.</p>
      ) : (
        <div className="flex flex-col gap-2">
          {invites.map((inv) => (
            <div key={inv.id} className="chip r-lg flex items-center gap-3 px-3.5 py-2.5">
              <span className="flex-1 text-sm font-semibold truncate">{inv.fam.name}</span>
              <HudButton disabled={busy} variant="primary" onClick={() => respond(inv.id, "accept")}>
                Accept
              </HudButton>
              <HudButton disabled={busy} variant="ghost" onClick={() => respond(inv.id, "decline")}>
                Decline
              </HudButton>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}
