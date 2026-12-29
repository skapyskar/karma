"use client";

import React, { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { signOut } from "next-auth/react";
import MobileDashboard from "../../../../mobile/Dashboard";
import { useRouter, useSearchParams } from "next/navigation";
import type { Task, DayLog } from "../../../../prisma/generated/client";
import FlashToastProvider from "./FlashToast";
import Overview from "./Overview";
import TheGrind from "./TheGrind";
import type { FamSummaryData } from "../../fam/components/FamSummaryCard";
import FamPageClient from "../../fam/components/FamPageClient";
import VoiceAssistantDock from "./VoiceAssistantDock";
import StatsPanel from "./StatsPanel";
import { Modal, ModalTitle } from "../../components/ui";
import { observeSnapshot } from "@/lib/offline/snapshotEvents";
import { getOfflineSnapshot, hydrateLocalSnapshot } from "@/lib/offline/syncEngine";
import { collectOpenFocusTasks, executeDeviceControl, parseDeviceControl } from "@/lib/assistant/deviceRuntime";
import { runAssistantRuleCommand } from "@/lib/assistant/ruleCommands";
import { clearWakeSession } from "@/lib/voice/speech";

const phoneQuery = "(max-width: 767px)";
function subscribeToWidth(listener: () => void) {
  const media = window.matchMedia(phoneQuery);
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}
function isPhoneWidth() { return window.matchMedia(phoneQuery).matches; }
function isServerPhoneWidth(): boolean | null { return null; }

interface DashboardShellProps {
  user: { id: string; name: string | null; username: string | null; email: string; xp: number; streakDays: number; coins: number };
  dayLogs: DayLog[];
  backlogTasks: Task[];
  weeklyTemplates: Task[];
  dailyTasks: Task[];
  initialDay?: string;
  cacheServerProps?: boolean;
  isGitHubLinked: boolean;
  famSummary: FamSummaryData | null;
}

/**
 * Desktop has four snap pages with a shared top bar. Narrow screens use the
 * same tabbed dashboard as the Android app.
 */
export default function DashboardShell({ initialDay, user, dayLogs, backlogTasks, weeklyTemplates, dailyTasks, famSummary, isGitHubLinked, cacheServerProps = true }: DashboardShellProps) {
  const compact = useSyncExternalStore(subscribeToWidth, isPhoneWidth, isServerPhoneWidth);
  const router = useRouter();
  const searchParams = useSearchParams();
  const [activePage, setActivePage] = useState<0 | 1 | 2 | 3>(0);
  const [showAnalysis, setShowAnalysis] = useState(false);
  const [assistantOpenRequest, setAssistantOpenRequest] = useState(0);
  const [progress, setProgress] = useState<{ userId: string; xp: number; streakDays: number; dayLogs: DayLog[] } | null>(null);
  const [hydratedDaily, setHydratedDaily] = useState<Task[]>(dailyTasks);
  const [hydratedBacklog, setHydratedBacklog] = useState<Task[]>(backlogTasks);
  const [hydratedWeekly, setHydratedWeekly] = useState<Task[]>(weeklyTemplates);

  useEffect(() => {
    let cancelled = false;
    const update = async (current = () => !cancelled) => {
      const snapshot = await getOfflineSnapshot(user.id);
      if (!current()) return;
      const tasks = snapshot.tasks as unknown as Task[];
      const profile = snapshot.userProfile;
      if (profile?.id === user.id && typeof profile.xp === "number" && typeof profile.streakDays === "number") {
        setProgress({ userId: user.id, xp: profile.xp, streakDays: profile.streakDays,
          dayLogs: snapshot.dayLogs as unknown as DayLog[] });
      }
      setHydratedDaily(tasks.filter(task => task.type === "DAILY" && task.scheduledDate));
      setHydratedWeekly(tasks.filter(task => task.type === "WEEKLY"));
      setHydratedBacklog(tasks.filter(task => task.type === "BACKLOG"));
    };
    let serverRefresh: number | undefined;
    const unsubscribe = observeSnapshot(user.id, ["tasks", "profile", "logs"], update);
    const refreshSharedServerState = (event: Event) => {
      const account = (event as CustomEvent).detail?.userId;
      if (account && account !== user.id) return;
      const kinds = (event as CustomEvent<{ kinds?: string[] }>).detail?.kinds ?? ["*"];
      if (!kinds.some(kind => kind === "*" || kind === "User" || kind.startsWith("Fam"))) return;
      if (serverRefresh !== undefined) window.clearTimeout(serverRefresh);
      serverRefresh = window.setTimeout(() => {
        serverRefresh = undefined;
        router.refresh();
      }, 150);
    };

    window.addEventListener("karma:shared-state-invalidated", refreshSharedServerState);
    (async () => {
      try {
        if (cacheServerProps) await hydrateLocalSnapshot(user.id, {
          tasks: [...dailyTasks, ...backlogTasks, ...weeklyTemplates] as unknown as Array<Record<string, unknown>>,
          dayLogs: dayLogs as unknown as Array<Record<string, unknown>>,
          userProfile: user as unknown as Record<string, unknown>,
          famSummary: famSummary as unknown as Record<string, unknown> | null,
        });
        await update();
      } catch {
        // Render current server props when local storage is unavailable.
      }
    })();
    return () => {
      cancelled = true;
      if (serverRefresh !== undefined) window.clearTimeout(serverRefresh);
      unsubscribe();
      window.removeEventListener("karma:shared-state-invalidated", refreshSharedServerState);
    };
  }, [user, dailyTasks, backlogTasks, weeklyTemplates, dayLogs, famSummary, cacheServerProps, router]);

  const dashRef = useRef<HTMLDivElement>(null);
  const grindRef = useRef<HTMLDivElement>(null);
  const dumpRef = useRef<HTMLDivElement>(null);
  const famRef = useRef<HTMLDivElement>(null);

  const accountProgress = progress?.userId === user.id ? progress : null;
  const xp = accountProgress?.xp ?? user.xp;

  const scrollToRef = (ref: React.RefObject<HTMLDivElement | null>) => {
    if (!ref.current) return;
    window.scrollTo({ top: ref.current.getBoundingClientRect().top + window.scrollY, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  };

  // Deep link from the standalone /fam route (e.g. invite links): land here, scroll to
  // the Fam page, then drop the query param so a refresh/back doesn't re-trigger it.
  useEffect(() => {
    if (compact === false && searchParams.get("scrollTo") === "fam") {
      const id = requestAnimationFrame(() => scrollToRef(famRef));
      router.replace("/dashboard", { scroll: false });
      return () => cancelAnimationFrame(id);
    }
  }, [compact, searchParams, router]);

  // Page-level scroll-snap for the duration this dashboard is mounted.
  useEffect(() => {
    if (compact !== false) return;
    const de = document.documentElement;
    const prevSnap = de.style.scrollSnapType;
    const prevBehavior = de.style.scrollBehavior;
    de.style.scrollSnapType = "y mandatory";
    de.style.scrollBehavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
    return () => {
      de.style.scrollSnapType = prevSnap;
      de.style.scrollBehavior = prevBehavior;
    };
  }, [compact]);

  // Reflect the snapped page in the persistent desktop navigation.
  useEffect(() => {
    if (compact !== false) return;
    const onScroll = () => {
      const position = [dashRef, grindRef, dumpRef, famRef].findLastIndex(
        ref => ref.current && ref.current.getBoundingClientRect().top <= window.innerHeight / 2,
      );
      const next = Math.max(0, position) as 0 | 1 | 2 | 3;
      setActivePage((prev) => (prev === next ? prev : next));
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => window.removeEventListener("scroll", onScroll);
  }, [compact]);

  if (compact) return <FlashToastProvider>
    <MobileDashboard key={user.id} native={false} onSignOut={() => { void clearWakeSession().catch(() => {}).then(() => signOut({ callbackUrl: "/" })); }}
      user={{ ...user, xp, streakDays: accountProgress?.streakDays ?? user.streakDays }}
      dayLogs={accountProgress?.dayLogs ?? dayLogs} dailyTasks={hydratedDaily}
      weeklyTemplates={hydratedWeekly} backlogTasks={hydratedBacklog} isGitHubLinked={false} famSummary={famSummary} />
  </FlashToastProvider>;

  return (
    <FlashToastProvider>
      <main className="desktop-workspace field-workspace">
        {compact === false && <VoiceAssistantDock key={user.id} userId={user.id} activeScreen={activePage === 0 ? "overview" : activePage === 1 ? "habits" : activePage === 2 ? "dump" : "fam"}
          runLocal={async phrase => {
            const control = parseDeviceControl(phrase);
            return control ? executeDeviceControl(control, { openTasks: collectOpenFocusTasks([...hydratedDaily, ...hydratedWeekly, ...hydratedBacklog]) })
              : await runAssistantRuleCommand(user.id, phrase);
          }}
          openRequest={assistantOpenRequest} onNavigate={destination => {
            if (destination === "today") { setShowAnalysis(false); scrollToRef(dashRef); return "Opened Today."; }
            if (destination === "tasks" || destination === "habits") { setShowAnalysis(false); scrollToRef(grindRef); return `Opened ${destination === "tasks" ? "Tasks" : "Habits"}.`; }
            if (destination === "backlog") { setShowAnalysis(false); scrollToRef(dumpRef); return "Opened Backlog."; }
            if (destination === "fam") { setShowAnalysis(false); scrollToRef(famRef); return "Opened Fam."; }
            if (destination === "analysis") { setShowAnalysis(true); return "Opened Analysis."; }
            if (destination === "assistant") { setAssistantOpenRequest(value => value + 1); return "Opening the assistant chat."; }
            return destination === "focus"
              ? "The Focus page is available in the mobile app."
              : "Settings are available from the account menu in the mobile app.";
          }} />}
        {showAnalysis && <Modal wide onClose={() => setShowAnalysis(false)}>
          <ModalTitle>Analysis</ModalTitle>
          <button className="chip r-md my-2 px-3 py-1" onClick={() => setShowAnalysis(false)}>Close analysis</button>
          <StatsPanel user={{ ...user, xp, streakDays: accountProgress?.streakDays ?? user.streakDays }}
            dayLogs={accountProgress?.dayLogs ?? dayLogs} isGitHubLinked={isGitHubLinked} />
        </Modal>}

        <div ref={dashRef} className="desktop-snap-page">
          <Overview initialDay={initialDay} hydrated={compact !== null}
            user={{ name: user.name, username: user.username, email: user.email, xp, streakDays: accountProgress?.streakDays ?? user.streakDays }}
            dayLogs={accountProgress?.dayLogs ?? dayLogs}
            dailyTasks={hydratedDaily}
            weeklyTemplates={hydratedWeekly}
            backlogTasks={hydratedBacklog}
            userId={user.id}
            activePage={activePage}
            onAnalysis={() => setShowAnalysis(true)}
            onNavGrind={() => scrollToRef(grindRef)}
            onNavDump={() => scrollToRef(dumpRef)}
            onNavFam={() => scrollToRef(famRef)}
          />
        </div>

        {compact === false && <>
          <TheGrind
            userId={user.id}
            weeklyTemplates={hydratedWeekly}
            backlogTasks={hydratedBacklog}
            dailyTasks={hydratedDaily}
            grindRef={grindRef}
            dumpRef={dumpRef}
          />

        <div ref={famRef} className="desktop-snap-page">
          <FamPageClient compact summary={famSummary} currentUserId={user.id} onNavDash={() => scrollToRef(dashRef)} />
        </div>
        </>}
      </main>
    </FlashToastProvider>
  );
}
