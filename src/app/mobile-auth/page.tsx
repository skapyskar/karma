import { mobileSecretPattern } from "@/lib/mobile-auth";
import GoogleSignIn from "./GoogleSignIn";

export default async function MobileAuth({ searchParams }: { searchParams: Promise<{ challenge?: string }> }) {
  const { challenge } = await searchParams;
  return <main className="mx-auto max-w-sm p-6">
    <h1 className="text-2xl font-bold">Sign in to Karma on Android</h1>
    {typeof challenge === "string" && mobileSecretPattern.test(challenge)
      ? <GoogleSignIn challenge={challenge} />
      : <p>Open the Karma app to start sign-in.</p>}
  </main>;
}
