import { NextResponse } from "next/server";
import { activeDeviceLostResponse, withActiveDeviceWrite } from "@/lib/activeDeviceRequest";
import { requireUser } from "@/lib/api";
import { FAM_FREE_LIMIT, FAM_CREATION_COST } from "@/lib/fam-constants";

export async function POST(request: Request) {
  try {
    const { user, error } = await requireUser();
    if (error) return error;
    const account = request.headers.get("X-Karma-Account");
    if (account && account !== user.id) return NextResponse.json({ error: "Session account changed" }, { status: 403 });

    const body = await request.json();
    const expectedCost = body?.expectedCost;
    if (expectedCost !== undefined && expectedCost !== 0 && expectedCost !== FAM_CREATION_COST) {
      return NextResponse.json({ error: "Review the current Fam creation cost." }, { status: 400 });
    }
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    const description = typeof body?.description === "string" ? body.description.trim() : null;
    const icon = typeof body?.icon === "string" ? body.icon.trim() : null;

    if (!name || name.length > 60) {
      return NextResponse.json({ error: "Fam name is required (max 60 chars)" }, { status: 400 });
    }

    // Count, conditional debit, and creation must commit together. Serializable
    // isolation detects competing quota reads; only known rolled-back conflicts
    // are retried (never retry an ambiguous network/commit failure).
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const result = await withActiveDeviceWrite(user.id, async tx => {
          const ownedCount = await tx.fam.count({ where: { ownerId: user.id } });
          const costPaid = ownedCount < FAM_FREE_LIMIT ? 0 : FAM_CREATION_COST;
          if (expectedCost !== undefined && costPaid !== expectedCost) throw new Error("FAM_COST_CHANGED");
          if (costPaid > 0) {
            const spent = await tx.user.updateMany({
              where: { id: user.id, coins: { gte: costPaid } },
              data: { coins: { decrement: costPaid } },
            });
            if (spent.count !== 1) return null;
          }
          const fam = await tx.fam.create({
            data: {
              name, description, icon, ownerId: user.id,
              memberships: { create: { userId: user.id, role: "OWNER" } },
            },
          });
          return { fam, costPaid };
        }, { isolationLevel: "Serializable" });
        if (!result) return NextResponse.json({ error: "Not enough coins to create another Fam" }, { status: 402 });
        return NextResponse.json({ success: true, ...result });
      } catch (err) {
        if (err instanceof Error && err.message === "FAM_COST_CHANGED") return NextResponse.json({ error: "Fam creation cost changed. Review a fresh proposal before confirming." }, { status: 409 });
        if (!(typeof err === "object" && err !== null && "code" in err && err.code === "P2034")) throw err;
        if (attempt === 3) return NextResponse.json({ error: "Fam creation conflicted with another change. Please retry." }, { status: 409 });
      }
    }
    return NextResponse.json({ error: "Fam creation could not complete. Please retry." }, { status: 409 });
  } catch (err) {
    const lost = activeDeviceLostResponse(err);
    if (lost) return lost;
    console.error("Create fam error:", err);
    return NextResponse.json({ error: "Failed to create Fam" }, { status: 500 });
  }
}
