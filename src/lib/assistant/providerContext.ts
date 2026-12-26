/** Serialize untrusted application data so it cannot forge surrounding prompt markup. */
export function untrustedProviderJson(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&]/g, character =>
    character === "<" ? "\\u003c" : character === ">" ? "\\u003e" : "\\u0026");
}

/** Wrap JSON data in a static provider-context boundary. `label` is an internal constant. */
export function untrustedProviderBlock(label: string, value: unknown): string {
  if (!/^[a-z][a-z0-9_]{0,63}$/.test(label)) throw new Error("Invalid provider context label");
  return `<${label}>${untrustedProviderJson(value)}</${label}>`;
}
