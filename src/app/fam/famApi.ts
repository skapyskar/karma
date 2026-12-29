"use client";

/** Thin client for the /api/fam endpoints — mirrors dashboard/components/taskApi.ts's pattern. */

async function call<T>(url: string, method: string, body?: unknown, account?: string): Promise<T | null> {
  try {
    const res = await fetch(url, {
      method,
      headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(account ? { "X-Karma-Account": account } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = (await res.json().catch(() => null)) as T | { error: string } | null;
    if (!res.ok) {
      console.error(`${method} ${url} failed:`, (data as { error?: string })?.error);
      return null;
    }
    return data as T;
  } catch (err) {
    console.error(`${method} ${url} failed:`, err);
    return null;
  }
}

export interface FamSummary {
  id: string;
  name: string;
  description: string | null;
  icon: string | null;
  xp: number;
  level: number;
  _count?: { memberships: number };
}

export interface FamMembershipRow {
  id: string;
  role: "OWNER" | "ADMIN" | "MEMBER";
  joinedAt: string;
  fam: FamSummary;
}

export interface PendingInvite {
  id: string;
  status: string;
  expiresAt: string;
  fam: { id: string; name: string; icon: string | null };
}

export interface FamMemberDetail {
  userId: string;
  name: string | null;
  username: string | null;
  image: string | null;
  role: "OWNER" | "ADMIN" | "MEMBER";
  joinedAt: string;
  xp: number;
  streakDays: number;
  todayPoints: number;
  momentum14d: number[];
  levelProgress: { level: number; percent: number; currentLevelXP: number; neededLevelXP: number; remaining: number };
  majorHabits: string[];
}

export function createFam(payload: { name: string; description?: string; icon?: string }) {
  return call<{ success: boolean; fam: FamSummary; costPaid: number }>("/api/fam/create", "POST", payload);
}

export function inviteToFam(payload: { famId: string; username?: string }, account?: string) {
  return call<{ success: boolean; invite: { id: string; code: string; expiresAt: string }; link?: string | null }>("/api/fam/invite", "POST", payload, account);
}

export function respondToInvite(payload: { inviteId: string; action: "accept" | "decline" }, account?: string) {
  return call<{ success: boolean }>("/api/fam/invite/respond", "POST", payload, account);
}

export function previewFamInvite(inviteId: string, account: string) {
  return call<{ success: boolean; fam: { name: string }; expiresAt: string }>("/api/fam/invite/preview", "POST", { inviteId }, account);
}
export function revokeFamInvite(inviteId: string, account?: string) {
  return call<{ success: boolean }>("/api/fam/invite", "DELETE", { inviteId }, account);
}

export function fetchMyFams(account?: string) {
  return call<{ success: boolean; memberships: FamMembershipRow[]; pendingInvites: PendingInvite[] }>(
    "/api/fam/mine",
    "GET", undefined, account
  );
}

export function fetchFamDetail(famId: string, account?: string) {
  return call<{ success: boolean; fam: FamSummary; members: FamMemberDetail[] }>(`/api/fam/${famId}`, "GET", undefined, account);
}

export function searchUsername(username: string) {
  return call<{ success: boolean; user: { id: string; username: string; name: string | null } | null }>(
    `/api/fam/user-search?username=${encodeURIComponent(username)}`,
    "GET"
  );
}

export function kickMember(famId: string, userId: string) {
  return call<{ success: boolean }>(`/api/fam/${famId}/kick`, "POST", { userId });
}

export function leaveFam(famId: string) {
  return call<{ success: boolean }>(`/api/fam/${famId}/leave`, "POST", {});
}

export function transferOwnership(famId: string, newOwnerId: string) {
  return call<{ success: boolean }>(`/api/fam/${famId}/transfer-ownership`, "POST", { newOwnerId });
}

export function deleteFam(famId: string) {
  return call<{ success: boolean }>(`/api/fam/${famId}/delete`, "DELETE", {});
}

export interface FamGoal {
  id: string;
  description: string;
  targetValue: number;
  currentValue: number;
  status: "PROPOSED" | "ACTIVE" | "COMPLETED" | "REJECTED";
  proposedBy: { id: string; username: string | null; name: string | null };
  votes: Array<{ userId: string; approve: boolean }>;
}

export function fetchGoals(famId: string) {
  return call<{ success: boolean; goals: FamGoal[] }>(`/api/fam/${famId}/goals`, "GET");
}

export function proposeGoal(famId: string, payload: { description: string; targetValue: number }) {
  return call<{ success: boolean; goal: FamGoal }>(`/api/fam/${famId}/goals`, "POST", payload);
}

export function voteOnGoal(goalId: string, approve: boolean) {
  return call<{ success: boolean; activated: boolean }>(`/api/fam/goals/${goalId}/vote`, "POST", { approve });
}

export function contributeToGoal(goalId: string, amount: number) {
  return call<{ success: boolean; currentValue: number; completed: boolean }>(
    `/api/fam/goals/${goalId}/contribute`,
    "POST",
    { amount }
  );
}

export interface FamActivityRow {
  id: string;
  type: string;
  message: string;
  createdAt: string;
  actor: { username: string | null; name: string | null } | null;
}

export interface FamActivityCursor { createdAt: string; id: string }
export interface FamActivityPage { success: boolean; activities: FamActivityRow[]; hasMore: boolean; nextCursor: FamActivityCursor | null }

export function fetchActivity(famId: string, before?: FamActivityCursor) {
  const query = before ? `?${new URLSearchParams({ beforeCreatedAt: before.createdAt, beforeId: before.id })}` : "";
  return call<FamActivityPage>(`/api/fam/${famId}/activity${query}`, "GET");
}

export interface FamAchievementRow {
  key: string;
  label: string;
  unlocked: boolean;
  unlockedAt: string | null;
}

export function fetchAchievements(famId: string) {
  return call<{ success: boolean; achievements: FamAchievementRow[] }>(`/api/fam/${famId}/achievements`, "GET");
}

export interface FamChallenge {
  id: string;
  metric: string;
  target: number;
  status: "PENDING" | "ACTIVE" | "COMPLETED" | "DECLINED";
  challengerId: string;
  challengerProgress: number;
  challenger: { id: string; username: string | null; name: string | null };
  opponentId: string;
  opponentProgress: number;
  opponent: { id: string; username: string | null; name: string | null };
  winnerId: string | null;
}

export function fetchChallenges(famId: string) {
  return call<{ success: boolean; challenges: FamChallenge[] }>(`/api/fam/${famId}/challenges`, "GET");
}

export function proposeChallenge(famId: string, payload: { opponentId: string; metric: string; target: number }) {
  return call<{ success: boolean; challenge: FamChallenge }>(`/api/fam/${famId}/challenges`, "POST", payload);
}

export function respondToChallenge(challengeId: string, action: "accept" | "decline") {
  return call<{ success: boolean }>(`/api/fam/challenges/${challengeId}/respond`, "POST", { action });
}

export function contributeToChallenge(challengeId: string, amount: number) {
  return call<{ success: boolean; challengerProgress: number; opponentProgress: number; winnerId: string | null }>(
    `/api/fam/challenges/${challengeId}/contribute`,
    "POST",
    { amount }
  );
}

export interface FamSeasonInfo {
  season: { id: string; label: string; startsAt: string; endsAt: string };
  score: number;
  history: Array<{ id: string; label: string; startsAt: string; endsAt: string; score: number }>;
}

export function fetchSeason(famId: string) {
  return call<{ success: boolean } & FamSeasonInfo>(`/api/fam/${famId}/season`, "GET");
}

export interface RankingRow {
  famId: string;
  name: string;
  icon: string | null;
  score: number;
  avgMomentum: number;
  consistencyPct: number;
  participationPct: number;
  stabilityPct: number;
}

export function fetchRankings(scope: "global" | "monthly" | "all-time") {
  return call<{ success: boolean; rankings: RankingRow[] }>(`/api/fam/rankings?scope=${scope}`, "GET");
}

export interface FamAnalytics {
  weeklyMomentum: number[];
  monthlyMomentum: number[];
  memberContribution: Array<{ userId: string; label: string; total: number }>;
  habitDistribution: Array<{ category: string; count: number }>;
}

export function fetchAnalytics(famId: string) {
  return call<{ success: boolean } & FamAnalytics>(`/api/fam/${famId}/analytics`, "GET");
}
