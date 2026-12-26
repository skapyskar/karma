import { assertDeviceWritable } from "../activeDeviceClient";
import { claimDeviceWorkflow, acknowledgeDeviceWorkflow } from "./deviceWorkflowAdmission";
import type { WorkflowInventory } from "./localWorkflow";

export const INVENTORY_HANDOFF_GUIDANCE = "Check workflow status and type read reviewed reminders or read reviewed routines as reviewed in the active Android app, within the original ten-minute review window.";
export const reservedInventoryHandoff = (text: string) => /^(?:please\s+)?read\s+reviewed\b/i.test(text.trim());
export function explicitInventoryHandoff(text: string): WorkflowInventory | null {
  const match = text.trim().match(/^read reviewed (reminders|routines)[.!]?$/i);
  return match ? match[1].toLowerCase() as WorkflowInventory : null;
}

/** Shared authenticated inventory adapter: validate response before recording evidence. */
export async function fetchReviewedInventory(account: string, domain: WorkflowInventory, eligible: () => boolean, request: typeof fetch = fetch): Promise<{count: number; limit: number; names: string[]} | null> {
    if (!eligible() || (domain !== "reminders" && domain !== "routines")) return null;
    const path = domain === "reminders" ? "/api/assistant/reminders" : "/api/assistant/routines";
    const response = await request(path, { method: "GET", headers: { "X-Karma-Account": account }, cache: "no-store" });
    if (!eligible() || !response.ok) return null;
    const data: unknown = await response.json();
    if (!eligible() || !data || typeof data !== "object" || Array.isArray(data)) return null;
    const rows = (data as Record<string, unknown>)[domain];
    const limit = domain === "reminders" ? 100 : 50;
    if (!Array.isArray(rows) || rows.length > limit) return null;
    const ids = new Set<string>(), names: string[] = [];
    for (const row of rows) {
      if (!row || typeof row !== "object" || Array.isArray(row) || typeof row.id !== "string" || !row.id || ids.has(row.id)) return null;
      const name = domain === "reminders" ? row.title : row.name;
      if (typeof name !== "string" || !name.trim() || name.length > 200) return null;
      ids.add(row.id);
      const displayName = name.replace(/[\r\n\u0000-\u001f\u007f]/g, " ").trim();
      if (!displayName) return null;
      names.push(displayName);
    }
    return {count: rows.length, limit, names};
}

/** Only the existing account-scoped read endpoints. Do not pass server data to a model. */
export async function readReviewedInventory(account: string, nonce: string, domain: WorkflowInventory,
  current: () => boolean, request: typeof fetch = fetch): Promise<string> {
  const uncertain = "The reviewed inventory read could not be durably confirmed. Use an ordinary inventory request to check current data; this handoff will not be replayed.";
  try {
    if (domain !== "reminders" && domain !== "routines") return INVENTORY_HANDOFF_GUIDANCE;
    const receipt = await claimDeviceWorkflow(account, { kind: "inventory", nonce, domain }, current);
    if (!receipt) return "No matching ready inventory handoff. Check workflow status; no inventory request was sent.";
    const eligible = () => {
      if (!current() || Date.now() >= (receipt.inventoryAfter?.expires ?? 0)) return false;
      try { assertDeviceWritable(account); return true; } catch { return false; }
    };
    if (!eligible()) return uncertain;
    const inventory = await fetchReviewedInventory(account, domain, eligible, request);
    if (!inventory) return uncertain;
    const {count, limit, names} = inventory;
    if (!await acknowledgeDeviceWorkflow(account, receipt, {kind:"inventory", domain, count, at:Date.now()}, eligible) || !eligible()) return uncertain;
    const preview = names.slice(0,10).map(name => `“${name}”`).join("; ");
    return `The server returned ${count} saved ${domain}${count === limit ? " (response limit reached; more may exist)" : ""}. ${preview ? `First ${Math.min(10, names.length)}: ${preview}. ` : ""}This is a historical inventory read, not a live notification or routine execution status. No reminder was scheduled and no routine was run.${domain === "routines" ? " To separately review a server-only routine, type preview reviewed routine followed by its exact name in the original review window." : ""}`;
  } catch { return uncertain; }
}
