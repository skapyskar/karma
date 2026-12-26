import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import { acquireActiveDevice, renewActiveDevice, releaseActiveDevice } from "@/lib/activeDeviceLease";

function reply(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

// Authenticated control-plane endpoint. Never accept an account identity from the body.
export async function POST(req: NextRequest) {
  const auth = await requireUser({ allowWithoutLease: true });
  if (auth.error) return auth.error;
  if (req.headers.get("X-Karma-Account") !== auth.user.id) return reply({ code: "ACCOUNT_MISMATCH" }, 403);
  if (req.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    return reply({ code: "INVALID_REQUEST" }, 415);
  }
  const body = await req.json().catch(() => null);
  if (!body || typeof body.holderKey !== "string" || !/^[a-f0-9]{64}$/.test(body.holderKey)) {
    return reply({ code: "INVALID_REQUEST" }, 400);
  }
  const userId = auth.user.id;
  if (body.action === "acquire") {
    if (body.kind !== "android" && body.kind !== "web") return reply({ code: "INVALID_REQUEST" }, 400);
    const result = await acquireActiveDevice(userId, body.holderKey, body.kind);
    return result.acquired ? reply(result) : reply({ code: "ACTIVE_DEVICE", activeDevice: result.activeDevice, expiresAt: result.expiresAt }, 409);
  }
  if (body.action !== "renew" && body.action !== "release") return reply({ code: "INVALID_REQUEST" }, 400);
  if (typeof body.leaseId !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(body.leaseId)) {
    return reply({ code: "INVALID_REQUEST" }, 400);
  }
  if (body.action === "renew") {
    const result = await renewActiveDevice(userId, body.holderKey, body.leaseId);
    return result ? reply(result) : reply({ code: "LEASE_LOST" }, 409);
  }
  return await releaseActiveDevice(userId, body.holderKey, body.leaseId)
    ? reply({ released: true }) : reply({ code: "LEASE_LOST" }, 409);
}
