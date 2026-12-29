import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import { readFamRankings } from "@/lib/fam";

/**
 * Weighted growth rankings — rewards consistent long-term improvement, not
 * raw points, so a brand-new Fam can't buy rank #1 with one huge day.
 * "global" = last 7 days, "monthly" = last 30 days, both via the same
 * weighted formula (avg momentum, consistency, participation, stability).
 * "all-time" is intentionally simple: lifetime accumulated member XP (live
 * sum, not the unused Fam.xp counter — see famLifetimeXP) — a different,
 * complementary view rather than another weighted window.
 */
export async function GET(request: NextRequest) {
  try {
    const { error } = await requireUser();
    if (error) return error;

    const scope = request.nextUrl.searchParams.get("scope") ?? "global";
    if (!["global", "monthly", "all-time"].includes(scope)) {
      return NextResponse.json({ error: "scope must be global, monthly, or all-time" }, { status: 400 });
    }

    const { rankings } = await readFamRankings(scope as "global" | "monthly" | "all-time", 100);
    return NextResponse.json({ success: true, rankings });
  } catch (err) {
    console.error("Rankings error:", err);
    return NextResponse.json({ error: "Failed to load rankings" }, { status: 500 });
  }
}
