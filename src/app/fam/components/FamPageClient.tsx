"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getMeta } from "@/lib/offline/db";
import { observeSnapshot } from "@/lib/offline/snapshotEvents";
import { ArrowLeft } from "lucide-react";
import { HudButton } from "../../components/ui";
import {
  fetchMyFams,
  fetchFamDetail,
  FamMembershipRow,
  PendingInvite,
  FamSummary,
  FamMemberDetail,
} from "../famApi";
import FamListPanel from "./FamListPanel";
import PendingInvitesPanel from "./PendingInvitesPanel";
import BrowseFamsPanel from "./BrowseFamsPanel";
import CreateFamModal from "./CreateFamModal";
import FamDetailView from "./FamDetailView";
import FamSummaryCard, { type FamSummaryData } from "./FamSummaryCard";
import FamRankTile from "./FamRankTile";
import ThemeArtwork from "../../components/ThemeArtwork";
import { createFamClientCache } from "@/lib/famClientCache";
import FamInviteRedeemer from "./FamInviteRedeemer";

type Mine = NonNullable<Awaited<ReturnType<typeof fetchMyFams>>>;
const mineCache = createFamClientCache<Mine>();
export function clearFamMineCache() { mineCache.clear(); }
export function preloadFamMine(account: string, force = false) {
  const fresh = !force && mineCache.peek(account, 30_000);
  if (fresh) return Promise.resolve(fresh);
  return mineCache.load(account, async () => { const result = await fetchMyFams(account); return result?.success ? result : null; }, force);
}

type Props = { currentUserId: string; onNavDash: () => void; compact?: boolean; summary?: FamSummaryData | null };
export default function FamPageClient(props: Props) {
  return <FamPageContent key={props.currentUserId} {...props} />;
}

function FamPageContent({
  currentUserId,
  onNavDash,
  compact = false,
  summary: cachedSummary,
}: {
  currentUserId: string;
  onNavDash: () => void;
  compact?: boolean;
  summary?: FamSummaryData | null;
}) {
  const [initial] = useState(() => mineCache.peek(currentUserId));
  const [memberships, setMemberships] = useState<FamMembershipRow[]>(initial?.memberships ?? []);
  const [pendingInvites, setPendingInvites] = useState<PendingInvite[]>(initial?.pendingInvites ?? []);
  const [hasMine, setHasMine] = useState(initial !== null);
  const [preview, setPreview] = useState<string[]>([]);
  const [loadingMine, setLoadingMine] = useState(true);
  const [mineError, setMineError] = useState(false);
  const [detailError, setDetailError] = useState(false);
  const mineRequest = useRef(0);
  const detailRequest = useRef(0);
  // Invalidate the current generation, including manual refreshes started after effect setup.
  const invalidateMineRequest = useCallback(() => { mineRequest.current++; }, []);
  const invalidateDetailRequest = useCallback(() => { detailRequest.current++; }, []);
  const [selectedFamId, setSelectedFamId] = useState<string | null>(null);
  const [detail, setDetail] = useState<{ fam: FamSummary; members: FamMemberDetail[] } | null>(null);
  const [creating, setCreating] = useState(false);
  const [section, setSection] = useState<"My Fams" | "Invites" | "Rankings">("My Fams");
  const [showDetail, setShowDetail] = useState(false);
  const [companionLine, setCompanionLine] = useState("");

  useEffect(() => {
    if (!companionLine) return;
    const timeout = window.setTimeout(() => setCompanionLine(""), 2600);
    return () => window.clearTimeout(timeout);
  }, [companionLine]);

  const loadMine = useCallback(async (force = false) => {
    const request = ++mineRequest.current;
    setLoadingMine(true);
    setMineError(false);
    const res = await preloadFamMine(currentUserId, force);
    if (request !== mineRequest.current) return;
    setLoadingMine(false);
    if (!res?.success) { setMineError(true); return; }
    setMemberships(res.memberships);
    setPendingInvites(res.pendingInvites);
    setHasMine(true);
    setSelectedFamId(previous => previous && res.memberships.some(m => m.fam.id === previous) ? previous : null);
  }, [currentUserId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadMine();
    return invalidateMineRequest;
  }, [loadMine, invalidateMineRequest]);

  useEffect(() => {
    let live = true;
    const refresh = async (current = () => live) => {
      const data = await getMeta<{ names: string[]; savedAt: number }>(currentUserId, "famPreviewV1");
      if (current()) setPreview(data && Date.now() >= data.savedAt && Date.now() - data.savedAt < 86_400_000
        && Array.isArray(data.names) ? data.names.filter(name => typeof name === "string") : []);
    };
    if (!hasMine) void refresh().catch(() => {});
    const unsubscribe = observeSnapshot(currentUserId, ["fams"], async current => {
      mineCache.invalidate(currentUserId);
      if (!hasMine) await refresh(current);
      if (current()) await loadMine(true);
    });
    return () => { live = false; unsubscribe(); };
  }, [currentUserId, hasMine, loadMine]);

  const loadDetail = useCallback(async (famId: string) => {
    const request = ++detailRequest.current;
    setDetailError(false);
    const res = await fetchFamDetail(famId, currentUserId);
    if (request !== detailRequest.current) return;
    if (res?.success && res.fam.id === famId) setDetail({ fam: res.fam, members: res.members });
    else { setDetail(null); setDetailError(true); }
  }, [currentUserId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (selectedFamId && showDetail) void loadDetail(selectedFamId);
    return invalidateDetailRequest;
  }, [selectedFamId, showDetail, loadDetail, invalidateDetailRequest]);

  const openFam = (id: string) => {
    detailRequest.current++;
    setDetail(null);
    setDetailError(false);
    if (selectedFamId === id && showDetail) void loadDetail(id);
    setSelectedFamId(id);
    setShowDetail(true);
  };
  const closeDetail = () => {
    detailRequest.current++;
    setShowDetail(false);
    setDetail(null);
  };
  const refreshAll = () => {
    void loadMine(true);
    if (selectedFamId && showDetail) void loadDetail(selectedFamId);
  };
  const handleDeparted = () => {
    mineCache.invalidate(currentUserId);
    setMemberships(previous => previous.filter(m => m.fam.id !== selectedFamId));
    setSelectedFamId(null);
    closeDetail();
    void loadMine(true);
  };

  const summary = cachedSummary && memberships.some(member => member.fam.id === cachedSummary.id) ? cachedSummary : null;
  const ownedCount = memberships.filter((m) => m.role === "OWNER").length;
  const emptyCommunity = hasMine && compact && memberships.length === 0 && pendingInvites.length === 0 && section === "My Fams";

  return (
    <div
      className={compact ? "relative flex flex-col gap-3 h-full min-h-0" : "min-h-screen relative z-10 px-4 sm:px-9 py-8 flex flex-col gap-5 max-w-5xl mx-auto"}
      style={{ scrollSnapAlign: "start", scrollSnapStop: "always" }}
    >
      <div className="flex items-center gap-3">
        {!compact && <button onClick={onNavDash} className="chip chip-hover r-lg w-9 h-9 grid place-items-center shrink-0" title="Back to dashboard">
          <ArrowLeft className="w-4 h-4" />
        </button>}
        <h1 className={compact ? "mobile-display flex-1" : "font-display text-2xl font-extrabold tracking-tight flex-1"}>Fam</h1>
        {compact ? <button disabled={!hasMine} className="mobile-primary min-h-11 px-3 text-sm font-bold" onClick={() => setCreating(true)}>Create Fam</button> :
        <HudButton variant="primary" disabled={!hasMine} onClick={() => setCreating(true)}>
          Create Fam
        </HudButton>}
      </div>

      {compact && <div className="mobile-segments grid grid-cols-3">
        {(["My Fams", "Invites", "Rankings"] as const).map(name => <button key={name}
          className={"chip r-md min-h-11 px-1 text-xs font-semibold " + (section === name ? "text-acc" : "")}
          aria-pressed={section === name} onClick={() => { setSection(name); closeDetail(); }}>{name}</button>)}
      </div>}
      <section className="field-scene-banner field-fam-scene" data-empty={emptyCommunity || undefined} aria-label="Karma community">
        <div><strong>{emptyCommunity ? "Progress is better shared." : "Small wins add up."}</strong>
          <small>{emptyCommunity ? "Create a Fam or accept an invite when you’re ready." : "Build momentum with your Fam."}</small></div>
        <ThemeArtwork role="fam-skar" alt="Skar, Scout, Link and Loop together as a Fam" interactive onReaction={setCompanionLine} />
      </section>
      <div className={compact ? "field-fam-content flex-1 min-h-0 overflow-auto overscroll-contain" : ""}>
        {!hasMine && preview.length > 0 && section === "My Fams" &&
          <p className="text-sm">Last synced Fams · {preview.join(", ")}</p>}
        <div role="status" className="flex items-center gap-2 text-xs text-ink3">
          {loadingMine ? (hasMine ? "Refreshing Fams…" : "Loading your Fams…") : mineError ? (hasMine ? "Refresh failed. Showing last loaded Fams." : "Could not load your Fams.") : "Fams up to date"}
          <button type="button" className="chip r-md px-2 py-1" disabled={loadingMine} onClick={() => void loadMine(true)}>Refresh</button>
        </div>
        {companionLine && <p className="field-fam-reaction" role="status" aria-live="polite">{companionLine}</p>}
        {summary && (!compact || (section === "My Fams" && !showDetail)) &&
          <div className="mb-4"><FamSummaryCard fam={summary} onOpen={() => {
            openFam(summary.id);
          }} /></div>}
        {summary && compact && section === "Rankings" &&
          <div className="mb-4"><FamRankTile fam={summary} onOpen={() => {
            setSection("My Fams");
            openFam(summary.id);
          }} /></div>}
        <div className="grid gap-5 lg:grid-cols-2">
          {hasMine && (!compact || (section === "My Fams" && (!showDetail || !selectedFamId))) &&
            <FamListPanel memberships={memberships} selectedFamId={selectedFamId} onSelect={openFam} />}
          {hasMine && (!compact || section === "Invites") && <PendingInvitesPanel invites={pendingInvites} onResolved={refreshAll} />}
          {(!compact || section === "Invites") && <FamInviteRedeemer account={currentUserId} key={currentUserId} onJoined={refreshAll} />}
        </div>
        {selectedFamId && showDetail && (!compact || section === "My Fams") && <>
          {compact && <button className="chip r-md min-h-11 px-3 mb-3" onClick={closeDetail}>Back to My Fams</button>}
          {detail?.fam.id === selectedFamId && memberships.some(m => m.fam.id === selectedFamId) ?
            <FamDetailView key={detail.fam.id} fam={detail.fam} members={detail.members} currentUserId={currentUserId}
              onChanged={refreshAll} onDeparted={handleDeparted} /> : detailError ?
            <p role="status">Could not load this Fam. <button className="chip r-md px-2" onClick={() => void loadDetail(selectedFamId)}>Retry</button></p> : <p role="status">Loading Fam…</p>}
        </>}
        {(!compact || section === "Rankings") && <BrowseFamsPanel />}
      </div>

      {creating && (
        <CreateFamModal
          ownedCount={ownedCount}
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            refreshAll();
          }}
        />
      )}
    </div>
  );
}
