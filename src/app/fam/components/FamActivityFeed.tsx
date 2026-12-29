"use client";

import { useEffect, useState } from "react";
import { Panel } from "../../components/ui";
import { fetchActivity, FamActivityCursor, FamActivityRow } from "../famApi";

interface ActivityView {
  famId: string;
  activities: FamActivityRow[];
  nextCursor: FamActivityCursor | null;
  hasMore: boolean;
  loadingMore: boolean;
  loadError: boolean;
}

function emptyActivityView(famId: string): ActivityView {
  return { famId, activities: [], nextCursor: null, hasMore: false, loadingMore: false, loadError: false };
}

function timeAgo(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export default function FamActivityFeed({ famId }: { famId: string }) {
  const [view, setView] = useState<ActivityView>(() => emptyActivityView(famId));
  const current = view.famId === famId ? view : emptyActivityView(famId);

  useEffect(() => {
    let active = true;
    fetchActivity(famId).then((res) => {
      if (!active) return;
      setView({ famId, activities: res?.activities ?? [], nextCursor: res?.nextCursor ?? null,
        hasMore: res?.hasMore ?? false, loadingMore: false, loadError: !res });
    });
    return () => { active = false; };
  }, [famId]);

  async function loadOlder() {
    if (!current.nextCursor || current.loadingMore) return;
    const cursor = current.nextCursor;
    setView(previous => previous.famId === famId ? { ...previous, loadingMore: true, loadError: false } : previous);
    const page = await fetchActivity(famId, cursor);
    setView(previous => {
      if (previous.famId !== famId) return previous;
      if (!page) return { ...previous, loadingMore: false, loadError: true };
      const seen = new Set(previous.activities.map(row => row.id));
      return { ...previous, activities: [...previous.activities, ...page.activities.filter(row => !seen.has(row.id))],
        nextCursor: page.nextCursor, hasMore: page.hasMore, loadingMore: false, loadError: false };
    });
  }

  return (
    <Panel title="Activity" accent="cyan">
      {current.activities.length === 0 ? (
        <p className="text-sm text-ink3">Nothing yet — activity will show up here.</p>
      ) : (
        <div className="flex flex-col gap-2 max-h-64 overflow-y-auto">
          {current.activities.map((a) => (
            <div key={a.id} className="flex items-baseline gap-2 text-[13px]">
              <span className="flex-1 min-w-0 text-ink2 truncate">{a.message}</span>
              <span className="text-[11px] text-ink3 shrink-0">{timeAgo(a.createdAt)}</span>
            </div>
          ))}
        </div>
      )}
      {current.loadError && <p className="mt-2 text-xs text-amber-700">Could not load activity. Try again.</p>}
      {current.hasMore && <button type="button" className="mt-2 text-xs text-cyan-700 disabled:opacity-60" disabled={current.loadingMore} onClick={loadOlder}>
        {current.loadingMore ? "Loading…" : "Load older activity"}
      </button>}
    </Panel>
  );
}
