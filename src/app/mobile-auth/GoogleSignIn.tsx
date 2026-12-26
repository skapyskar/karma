"use client";

import { signIn } from "next-auth/react";

export default function GoogleSignIn({ challenge }: { challenge: string }) {
  return <button className="grad-primary rounded mt-4 p-2"
    onClick={() => void signIn("google", { callbackUrl: `/mobile-auth/finish?challenge=${challenge}` }, { prompt: "select_account" })}>
    Continue with Google
  </button>;
}
