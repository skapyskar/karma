import { prisma } from "@/lib/db";
export async function withFamMembershipTransaction(_userId: string, _famId: string, action: (tx: typeof prisma) => Promise<unknown>) {
  return action(prisma);
}
