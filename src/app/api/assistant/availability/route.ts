import { NextResponse } from "next/server";
import { Prisma } from "@/../prisma/generated/client";
import { requireUser } from "@/lib/api";
import { prisma } from "@/lib/db";
import { withActiveDeviceWrite, activeDeviceLostResponse } from "@/lib/activeDeviceRequest";
import { checkRateLimit } from "@/lib/rate-limit";
import { expandWeeklyAvailability, validateWeeklyAvailabilityProfile } from "@/lib/assistant/weeklyAvailability";
import { replaceAvailabilityDays, validateAvailabilityDaysProposal } from "@/lib/assistant/availabilityEdit";

function json(data: object, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

async function authorize(req: Request) {
  const auth = await requireUser();
  if (auth.error) return auth.error;
  if (req.headers.get("X-Karma-Account") !== auth.user.id) return json({ error: "Session account changed. Sign in again." }, 403);
  return auth.user.id;
}

export async function GET(req: Request) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  try {
    const settings = await prisma.assistantSettings.findUnique({ where: { userId }, select: { availabilityProfile: true } });
    const profile = settings?.availabilityProfile == null ? null : validateWeeklyAvailabilityProfile(settings.availabilityProfile);
    if (settings?.availabilityProfile != null && !profile) return json({ error: "Saved availability settings are invalid. Update them before planning." }, 409);
    return json({ profile });
  } catch {
    return json({ error: "Weekly availability is temporarily unavailable." }, 503);
  }
}

export async function PUT(req: Request) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  if (!checkRateLimit("assistant-availability:" + userId, 20, 60_000).allowed) {
    return json({ error: "Too many availability updates. Try again shortly." }, 429);
  }
  const raw = await req.text().catch(() => "");
  if (new TextEncoder().encode(raw).byteLength > 32_000) return json({ error: "Availability settings are too large." }, 413);
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return json({ error: "Availability settings must be valid JSON." }, 400); }
  const profile = body && typeof body === "object" && !Array.isArray(body)
    ? validateWeeklyAvailabilityProfile((body as Record<string, unknown>).profile) : null;
  if (!profile) return json({ error: "Check the timezone, weekday windows and date overrides." }, 400);
  const record = body as Record<string, unknown>;
  const hasExpectedProfile = Object.hasOwn(record, "expectedProfile");
  const fullProfileUpdate = record.updateMode === "full-profile";
  const expectedProfile = hasExpectedProfile && record.expectedProfile !== null ? validateWeeklyAvailabilityProfile(record.expectedProfile) : null;
  if (hasExpectedProfile && record.expectedProfile !== null && !expectedProfile) return json({ error: "Review the current availability before saving changes." }, 400);
  if (fullProfileUpdate && (!hasExpectedProfile || record.confirmed !== true)) return json({ error: "Review and confirm the complete availability profile before saving." }, 409);
  if (!fullProfileUpdate && hasExpectedProfile && (!expectedProfile || record.confirmed !== true)) return json({ error: "Review and confirm the weekday availability proposal before saving." }, 409);
  if (!fullProfileUpdate && hasExpectedProfile && !validateAvailabilityDaysProposal({ previousProfile: expectedProfile, profile, days: record.days, windows: record.windows })) {
    return json({ error: "The availability change does not match the reviewed weekdays and windows." }, 400);
  }
  if (!fullProfileUpdate && expectedProfile) {
    try { replaceAvailabilityDays(expectedProfile, record.days as number[], record.windows as Array<{ start: string; end: string }>); }
    catch (error) { return json({ error: error instanceof Error ? error.message : "Availability windows are invalid." }, 400); }
  }
  try { expandWeeklyAvailability(profile, new Date(), 14); }
  catch (error) { return json({ error: error instanceof Error ? error.message : "Availability windows overlap." }, 400); }
  try {
    const jsonProfile = JSON.parse(JSON.stringify(profile)) as Prisma.InputJsonValue;
    const settings = await withActiveDeviceWrite(userId, async tx => {
      if (fullProfileUpdate && hasExpectedProfile) {
        const current = await tx.assistantSettings.findUnique({ where: { userId }, select: { availabilityProfile: true } });
        if (!current) {
          if (expectedProfile) throw new Error("AVAILABILITY_PROFILE_CHANGED");
          try {
            return await tx.assistantSettings.create({ data: { userId, availabilityProfile: jsonProfile }, select: { availabilityProfile: true } });
          } catch (error) {
            if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") throw new Error("AVAILABILITY_PROFILE_CHANGED");
            throw error;
          }
        }
        const changed = await tx.assistantSettings.updateMany({ where: { userId,
          availabilityProfile: expectedProfile ? { equals: expectedProfile as unknown as Prisma.InputJsonValue } : { equals: Prisma.DbNull } },
        data: { availabilityProfile: jsonProfile } });
        if (changed.count !== 1) throw new Error("AVAILABILITY_PROFILE_CHANGED");
        return { availabilityProfile: jsonProfile };
      }
      if (expectedProfile) {
        const changed = await tx.assistantSettings.updateMany({
          where: { userId, availabilityProfile: { equals: expectedProfile as unknown as Prisma.InputJsonValue } },
          data: { availabilityProfile: jsonProfile },
        });
        if (changed.count !== 1) throw new Error("AVAILABILITY_PROFILE_CHANGED");
        return { availabilityProfile: jsonProfile };
      }
      return tx.assistantSettings.upsert({
      where: { userId },
      create: { userId, availabilityProfile: jsonProfile },
      update: { availabilityProfile: jsonProfile },
      select: { availabilityProfile: true },
      });
    });
    return json({ profile: validateWeeklyAvailabilityProfile(settings.availabilityProfile) });
  } catch (error) {
    if (error instanceof Error && error.message === "AVAILABILITY_PROFILE_CHANGED") return json({ error: "Availability changed elsewhere. Request a fresh proposal before saving." }, 409);
    return activeDeviceLostResponse(error) ?? json({ error: "Could not save weekly availability. Try again." }, 503);
  }
}
