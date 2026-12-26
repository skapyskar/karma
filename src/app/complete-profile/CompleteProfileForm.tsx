"use client";

import { useRouter } from "next/navigation";
import AccountCredentials from "../components/AccountCredentials";
import LogoutButton from "../components/LogoutButton";

export default function CompleteProfileForm({ userId }: { userId: string }) {
  const router = useRouter();
  return <div className="field-auth-card grid gap-4">
    <h1 className="font-display text-xl font-bold">Set up your Karma account</h1>
    <p className="text-sm text-ink3">Your username is used by Fams. Password login is optional.</p>
    <AccountCredentials key={userId} userId={userId} onSaved={() => { router.push("/dashboard"); router.refresh(); }} />
    <LogoutButton />
  </div>;
}
