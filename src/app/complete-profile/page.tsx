import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import CompleteProfileForm from "./CompleteProfileForm";
import ActiveDeviceGate from "../components/ActiveDeviceGate";
import { activeDeviceEnforced } from "@/lib/activeDeviceRequest";

export const dynamic = "force-dynamic";

export default async function CompleteProfilePage() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.email) {
    redirect("/login");
  }

  const user = await prisma.user.findUnique({
    where: { email: session.user.email },
    select: { id: true, username: true },
  });
  if (!user) {
    redirect("/login");
  }
  if (user.username) {
    redirect("/dashboard");
  }

  return (
    <ActiveDeviceGate userId={user.id} enabled={activeDeviceEnforced()}>
    <main className="field-auth-page">
      <CompleteProfileForm userId={user.id} />
    </main>
    </ActiveDeviceGate>
  );
}
