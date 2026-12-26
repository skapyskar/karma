const TOKEN = /^[a-f0-9]{48}$/;

export function parseFamInviteLink(input: string): string | null {
  const value = input.trim();
  if (TOKEN.test(value)) return value;
  if (value.startsWith("#") && TOKEN.test(value.slice(1))) return value.slice(1);
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) return null;
    if (url.username || url.password || url.pathname !== "/fam/join" || url.search) return null;
    const token = url.hash.slice(1);
    return TOKEN.test(token) ? token : null;
  } catch { return null; }
}

export function formatFamInviteLink(origin: string | undefined, token: string): string | null {
  if (!origin || !TOKEN.test(token)) return null;
  try {
    const url = new URL(origin);
    if (url.username || url.password) return null;
    const link = `${url.origin}/fam/join#${token}`;
    return parseFamInviteLink(link) === token ? link : null;
  } catch { return null; }
}
