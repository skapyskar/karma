import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { ensureTodayLog } from "@/lib/api";
import { activeDeviceEnforced } from "@/lib/activeDeviceRequest";
import { dayKey, dayLogKey, dayStart } from "@/lib/dates";
import { computeFamRankingScore, famMemberContribution, getFamGlobalRank } from "@/lib/fam";
import { levelFromXP } from "@/lib/gamification";
import RewardProvider from "../components/RewardLayer";
import DashboardShell from "./components/DashboardShell";
import ActiveDeviceGate from "../components/ActiveDeviceGate";
import type { FamSummaryData } from "../fam/components/FamSummaryCard";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.email) {
    redirect("/login");
  }

  const baseUser = await prisma.user.findUnique({
    where: { email: session.user.email },
    select: { id: true },
  });
  if (!baseUser) {
    redirect("/login");
  }

  // Seed today's log (adds active habits to today's possible XP, once per day),
  // then re-fetch the full user. githubAccount/myMemberships only need the id
  // we already have, so they run concurrently with that chain instead of
  // paying their own sequential round trips.
  const [user, githubAccount, myMemberships] = await Promise.all([
    (activeDeviceEnforced() ? Promise.resolve() : ensureTodayLog(baseUser.id)).then(() =>
      prisma.user.findUniqueOrThrow({
        where: { id: baseUser.id },
        include: {
          tasks: { orderBy: { createdAt: "desc" } },
          dayLogs: { orderBy: { date: "desc" }, take: 120 },
        },
      })
    ),
    prisma.account.findFirst({
      where: { userId: baseUser.id, provider: "github" },
      select: { id: true },
    }),
    // Dashboard Fam summary card: prefer a Fam the user owns, else their earliest membership.
    prisma.famMembership.findMany({
      where: { userId: baseUser.id },
      orderBy: { joinedAt: "asc" },
      include: { fam: true },
    }),
  ]);

  if (!user.username) {
    redirect("/complete-profile");
  }
  const primaryMembership =
    myMemberships.find((m) => m.role === "OWNER") ?? myMemberships[0] ?? null;

  let famSummary: FamSummaryData | null = null;
  if (primaryMembership) {
    const today = dayStart();
    const famMembers = await prisma.famMembership.findMany({
      where: { famId: primaryMembership.famId },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            username: true,
            xp: true,
            dayLogs: { where: { date: today }, take: 1 },
          },
        },
      },
    });

    // Fam.xp/Fam.level in the schema are never incremented anywhere (task
    // completion isn't coupled to Fam membership) — lifetime Fam XP is
    // computed live as the sum of members' User.xp instead.
    const lifetimeXP = famMembers.reduce((sum, m) => sum + m.user.xp, 0);

    const leaderboard = famMembers
      .map((m) => ({
        userId: m.user.id,
        label: m.user.username ? `@${m.user.username}` : m.user.name || "Member",
        points: m.user.dayLogs[0]?.totalXP ?? 0,
        isMe: m.user.id === user.id,
      }))
      .sort((a, b) => b.points - a.points)
      .slice(0, 5);

    const [recentActivity, topGoal, rankingScore, weeklyContribution, globalRank] = await Promise.all([
      prisma.famActivity.findMany({
        where: { famId: primaryMembership.famId },
        orderBy: { createdAt: "desc" },
        take: 3,
        select: { id: true, message: true },
      }),
      prisma.famGoal.findFirst({
        where: { famId: primaryMembership.famId, status: "ACTIVE" },
        orderBy: { createdAt: "desc" },
        select: { id: true, description: true, currentValue: true, targetValue: true },
      }),
      computeFamRankingScore(primaryMembership.famId, 7),
      famMemberContribution(primaryMembership.famId, 7),
      getFamGlobalRank(primaryMembership.famId),
    ]);

    const weeklyLeaderboard = [...weeklyContribution]
      .sort((a, b) => b.total - a.total)
      .slice(0, 5)
      .map((m) => ({ ...m, isMe: m.userId === user.id }));

    famSummary = {
      id: primaryMembership.fam.id,
      name: primaryMembership.fam.name,
      level: levelFromXP(lifetimeXP),
      xp: lifetimeXP,
      score: Math.round(rankingScore.score),
      leaderboard,
      weeklyLeaderboard,
      globalRank,
      recentActivity: recentActivity.map((a) => a.message),
      activeGoal: topGoal,
    };
  }

  return (
    <ActiveDeviceGate userId={user.id} enabled={activeDeviceEnforced()}>
    <RewardProvider>
      <DashboardShell initialDay={dayKey()} cacheServerProps={!activeDeviceEnforced()}
        user={{
          id: user.id,
          name: user.name,
          username: user.username,
          email: user.email,
          xp: user.xp,
          streakDays: user.streakDays,
          coins: user.coins,
        }}
        dayLogs={user.dayLogs.map(log => ({ ...log, dateKey: dayLogKey(log.date) }))}
        backlogTasks={user.tasks.filter((t) => t.type === "BACKLOG")}
        weeklyTemplates={user.tasks.filter((t) => t.type === "WEEKLY")}
        dailyTasks={user.tasks.filter((t) => t.type === "DAILY" && t.scheduledDate)}
        isGitHubLinked={!!githubAccount}
        famSummary={famSummary}
      />
    </RewardProvider>
    </ActiveDeviceGate>
  );
}
