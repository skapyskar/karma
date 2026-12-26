import { createHmac, randomUUID } from "node:crypto";

const TOKEN_LIFETIME_SECONDS = 5 * 60;

function base64url(value: string): string {
  return Buffer.from(value).toString("base64url");
}

/** Only expose a Supabase publishable/anon key to the browser client. */
export function isClientSafeSupabaseKey(key: string): boolean {
  if (key.startsWith("sb_publishable_")) return key.length >= 20;
  const parts = key.split(".");
  if (parts.length !== 3) return false;
  try {
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as { role?: unknown };
    return claims.role === "anon";
  } catch { return false; }
}

/** Mint a short-lived Supabase Realtime identity for this Karma account only.
 * Karma account IDs are cuid strings, whereas Supabase auth.uid() expects UUIDs.
 * Keep an unrelated UUID in `sub` and authorize through the signed app_user_id claim.
 */
export function createRealtimeAccessToken(userId: string, secret: string, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!userId || Buffer.byteLength(secret, "utf8") < 32) throw new Error("Invalid Realtime token identity or signing key");
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64url(JSON.stringify({
    aud: "authenticated",
    role: "authenticated",
    sub: randomUUID(),
    app_user_id: userId,
    iat: nowSeconds,
    exp: nowSeconds + TOKEN_LIFETIME_SECONDS,
  }));
  const unsigned = `${header}.${payload}`;
  const signature = createHmac("sha256", secret).update(unsigned).digest("base64url");
  return { token: `${unsigned}.${signature}`, expiresAt: (nowSeconds + TOKEN_LIFETIME_SECONDS) * 1000 };
}
