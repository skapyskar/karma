import { consumeAuthAttempt } from "@/lib/authAttemptLimit";
import { readBoundedJson } from "@/lib/boundedJson";
import { NextResponse } from "next/server";
import { exchangeMobileCode, mobileSecretPattern } from "@/lib/mobile-auth";
import { nativeGoogleExchange } from "@/lib/nativeGoogleAuth";

export async function POST(request: Request) {
  const quota = await consumeAuthAttempt("exchange-global");
  if (quota !== "allowed") return NextResponse.json({ error: quota === "limited" ? "Too many attempts. Try again later." : "Sign-in temporarily unavailable." }, { status: quota === "limited" ? 429 : 503 });
  const parsed = await readBoundedJson(request);
  if ("status" in parsed) return NextResponse.json({ error: "Invalid or oversized request." }, { status: parsed.status });
  const body = parsed.body;
  if (body.mode === "native-google-challenge" || body.mode === "native-google-exchange") return nativeGoogleExchange(body);
  if (typeof body?.code !== "string" || typeof body.verifier !== "string" ||
      !mobileSecretPattern.test(body.code) || !mobileSecretPattern.test(body.verifier)) {
    return NextResponse.json({ error: "Invalid sign-in request." }, { status: 400 });
  }
  return (await exchangeMobileCode(body.code, body.verifier)) ??
    NextResponse.json({ error: "This sign-in expired. Start again from the Karma app." }, { status: 401 });
}
