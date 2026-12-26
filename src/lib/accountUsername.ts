import { randomBytes } from "node:crypto";
import { prisma } from "./db";
import { generatedUsername } from "./username";

/** Only fills a missing username; never replaces existing credentials. */
export async function ensureOAuthUsername(userId: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { username: true, name: true } });
  if (user.username) return user.username;
  for (let attempt = 0; attempt < 5; attempt++) {
    const username = generatedUsername(user.name, randomBytes(5).toString("hex"));
    try {
      const result = await prisma.user.updateMany({ where: { id: userId, username: null }, data: { username } });
      if (result.count === 1) return username;
      const current = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { username: true } });
      if (current.username) return current.username;
    } catch (error) {
      if (!(typeof error === "object" && error !== null && "code" in error && error.code === "P2002")) throw error;
    }
  }
  throw new Error("Could not allocate an account username");
}
