import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { isOpenRouterModel } from "./openRouterModels";

function encryptionKey() {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) throw new Error("Credentials encryption is unavailable");
  return Buffer.from(hkdfSync("sha256", secret, "", "Karma OpenRouter credentials v1", 32));
}

export function sealOpenRouterKey(userId: string, key: string): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), nonce);
  cipher.setAAD(Buffer.from(userId));
  const encrypted = Buffer.concat([cipher.update(key, "utf8"), cipher.final()]);
  return ["v1", nonce.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}

export function openRouterCredentials(userId: string, connection: { model: string; encryptedKey: string }) {
  const [version, nonce, tag, encrypted] = connection.encryptedKey.split(".");
  if (version !== "v1" || !nonce || !tag || !encrypted || !isOpenRouterModel(connection.model)) {
    throw new Error("Stored connection is invalid");
  }
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(nonce, "base64url"), { authTagLength: 16 });
  decipher.setAAD(Buffer.from(userId));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  const apiKey = Buffer.concat([decipher.update(Buffer.from(encrypted, "base64url")), decipher.final()]).toString("utf8");
  return { apiKey, model: connection.model };
}
