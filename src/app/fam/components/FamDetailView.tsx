"use client";

import { useState } from "react";
import { Panel, HudButton, ConfirmModal } from "../../components/ui";
import { FamSummary, FamMemberDetail, kickMember, leaveFam, deleteFam } from "../famApi";
import CompareModal from "./CompareModal";
import SearchByUsernamePanel from "./SearchByUsernamePanel";
import FamGoalsPanel from "./FamGoalsPanel";
import FamActivityFeed from "./FamActivityFeed";
import FamAchievementsPanel from "./FamAchievementsPanel";
import ChallengesPanel from "./ChallengesPanel";
import SeasonBadge from "./SeasonBadge";
import FamAnalyticsPanel from "./FamAnalyticsPanel";

const ROLE_RANK = { OWNER: 0, ADMIN: 1, MEMBER: 2 } as const;

export default function FamDetailView({
  fam,
  members,
  currentUserId,
  onChanged,
  onDeparted,
}: {
  fam: FamSummary;
  members: FamMemberDetail[];
  currentUserId: string;
  onChanged: () => void;
  /** Called after leaving or deleting this Fam — the caller should drop the selection. */
  onDeparted: () => void;
}) {
  const [compareTarget, setCompareTarget] = useState<FamMemberDetail | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [notice, setNotice] = useState("");

  const me = members.find((m) => m.userId === currentUserId);
  const myRole = me?.role ?? "MEMBER";
  const canManage = myRole === "OWNER" || myRole === "ADMIN";

  const onKick = async (userId: string) => {
    const res = await kickMember(fam.id, userId);
    if (res?.success) onChanged(); else setNotice("Could not remove member.");
  };

  const onLeave = async () => {
    const res = await leaveFam(fam.id);
    setConfirmLeave(false);
    if (res?.success) onDeparted(); else setNotice("Could not leave Fam.");
  };

  const onDelete = async () => {
    const res = await deleteFam(fam.id);
    setConfirmDelete(false);
    if (res?.success) onDeparted(); else setNotice("Could not delete Fam.");
  };

  return (
    <div className="flex flex-col gap-4">
      <Panel
        title={fam.name}
        subtitle={fam.description ?? undefined}
        right={
          <div className="flex items-center gap-2">
            <SeasonBadge famId={fam.id} />
            {myRole === "OWNER" ? (
              <HudButton variant="danger" onClick={() => setConfirmDelete(true)}>
                Delete Fam
              </HudButton>
            ) : (
              <HudButton variant="ghost" onClick={() => setConfirmLeave(true)}>
                Leave
              </HudButton>
            )}
          </div>
        }
      >
        <div className="flex flex-col gap-2">
          {members.map((m) => (
            <div key={m.userId} className="chip r-lg flex items-center gap-3 px-3.5 py-2.5">
              <span className="grad-primary font-display w-8 h-8 rounded-full grid place-items-center text-[11px] font-extrabold text-white shrink-0">
                {(m.name || m.username || "?").slice(0, 2).toUpperCase()}
              </span>
              <span className="flex-1 min-w-0">
                <span className="block text-sm font-semibold truncate">{m.name || m.username}</span>
                <span className="block text-[11px] text-ink3">
                  {m.role} · {m.xp.toLocaleString()} XP · {m.streakDays}d streak
                </span>
              </span>
              {m.userId !== currentUserId && (
                <HudButton variant="ghost" onClick={() => setCompareTarget(m)}>
                  Compare
                </HudButton>
              )}
              {canManage && m.userId !== currentUserId && ROLE_RANK[m.role] > ROLE_RANK[myRole] && (
                <HudButton variant="danger" onClick={() => onKick(m.userId)}>
                  Kick
                </HudButton>
              )}
            </div>
          ))}
        </div>
      </Panel>

      <p role="status" className="text-sm text-ink3">{notice}</p>
      {canManage && <SearchByUsernamePanel key={fam.id} famId={fam.id} account={currentUserId} />}
      <HudButton type="button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? "Hide Fam activity and stats" : "Load Fam activity and stats"}</HudButton>
      {expanded && <>
      <div className="grid gap-4 lg:grid-cols-2">
        <FamGoalsPanel famId={fam.id} currentUserId={currentUserId} />
        <FamActivityFeed famId={fam.id} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <ChallengesPanel famId={fam.id} currentUserId={currentUserId} members={members} />
        <FamAchievementsPanel famId={fam.id} />
      </div>

      <FamAnalyticsPanel famId={fam.id} />

      </>}

      {compareTarget && me && (
        <CompareModal a={me} b={compareTarget} onClose={() => setCompareTarget(null)} />
      )}

      {confirmDelete && (
        <ConfirmModal
          title="Delete this Fam?"
          body="This permanently removes the Fam and all memberships. This can't be undone."
          confirmLabel="Delete"
          onConfirm={onDelete}
          onCancel={() => setConfirmDelete(false)}
        />
      )}

      {confirmLeave && (
        <ConfirmModal
          title="Leave this Fam?"
          body="You'll need a new invite to rejoin."
          confirmLabel="Leave"
          onConfirm={onLeave}
          onCancel={() => setConfirmLeave(false)}
        />
      )}
    </div>
  );
}
