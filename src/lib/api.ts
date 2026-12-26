import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { activeDeviceEnforced, hasActiveDeviceProof, readActiveDeviceProof } from "@/lib/activeDeviceRequest";
export { seedTodayLog as ensureTodayLog } from "@/lib/services/taskService";
import type { User } from "../../prisma/generated/client";

/**
 * Resolve the authenticated user for an API route.
 * Returns { user } on success or { error } (a ready NextResponse) on failure.
 */
export async function requireUser(options: { allowWithoutLease?: boolean } = {}): Promise<
  { user: User; error?: undefined } | { user?: undefined; error: NextResponse }
> {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }
  const user = await prisma.user.findUnique({ where: { id: session.user.id } });
  if (!user) {
    return { error: NextResponse.json({ error: "User not found" }, { status: 404 }) };
  }
  if (activeDeviceEnforced() && !options.allowWithoutLease &&
      !await hasActiveDeviceProof(user.id, await readActiveDeviceProof())) {
    return { error: NextResponse.json({ code: "LEASE_LOST", error: "Karma is active on another device or your ownership expired." },
      { status: 409, headers: { "Cache-Control": "private, no-store" } }) };
  }
  return { user };
}
