import { prisma } from "@/lib/db";

export async function withActiveDeviceWrite<T>(_userId: string, action: (client: typeof prisma) => Promise<T>): Promise<T> {
  return action(prisma);
}

export function activeDeviceLostResponse() { return null; }
