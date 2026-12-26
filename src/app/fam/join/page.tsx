import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import FamInviteRedeemer from "../components/FamInviteRedeemer";

export const dynamic = "force-dynamic";
export default async function FamJoinPage() {
  const session = await getServerSession(authOptions);
  return <main className="min-h-screen mx-auto max-w-lg p-6 flex flex-col gap-4">
    <h1 className="font-display text-2xl font-bold">Karma Fam invitation</h1>
    {session?.user?.email ? <FamInviteRedeemer account={session.user.id} fromLink /> : <>
      <p>Sign in or create a Karma account in the new tab, then return here and refresh this page. You can also paste the invitation link in the app&apos;s Fam → Invites section.</p>
      <a className="chip r-md p-3" href="/login" target="_blank" rel="noopener noreferrer">Sign in or register</a>
    </>}
  </main>;
}
