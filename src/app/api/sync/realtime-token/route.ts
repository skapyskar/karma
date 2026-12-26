import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import { createRealtimeAccessToken, isClientSafeSupabaseKey } from "@/lib/realtime-token";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await requireUser();
  if (auth.error) return auth.error;
  if (req.headers.get("X-Karma-Account") !== auth.user.id) {
    return NextResponse.json({ error: "Account mismatch. Reauthenticate to synchronize." }, { status: 403 });
  }

  const url = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  const jwtSecret = process.env.SUPABASE_JWT_SECRET;
  if (!url || !anonKey || !isClientSafeSupabaseKey(anonKey) || !jwtSecret || new TextEncoder().encode(jwtSecret).byteLength < 32) {
    return NextResponse.json({ enabled: false }, { headers: { "Cache-Control": "no-store" } });
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || !parsed.hostname.endsWith(".supabase.co") ||
        parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) {
      throw new Error("Invalid Supabase origin");
    }
  } catch {
    return NextResponse.json({ enabled: false }, { headers: { "Cache-Control": "no-store" } });
  }

  const { token, expiresAt } = createRealtimeAccessToken(auth.user.id, jwtSecret);
  return NextResponse.json({ enabled: true, url, anonKey, token, expiresAt }, {
    headers: { "Cache-Control": "no-store, private", Pragma: "no-cache" },
  });
}
