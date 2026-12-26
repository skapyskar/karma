import { assertDeviceWritable } from "../activeDeviceClient";
import { readLocalGraph, installReviewedLocalGraph, inspectLocalGraph, readyLocalGraphNodes, claimLocalGraphNode, recordLocalGraphNode, cancelWaitingLocalGraphNodes, type LocalGraphReview, type LocalGraphNode, type LocalGraphJournal } from "./localGraphJournal";
import { fetchReviewedInventory } from "./inventoryWorkflowHandoff";
import type { WorkflowInventory } from "./localWorkflow";

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const domainOK = (v: unknown): v is WorkflowInventory => v === "reminders" || v === "routines";
export const INVENTORY_GRAPH_GUIDANCE = "In the active Android app, type review inventory graph reminders then routines (ordered), or review inventory graph reminders and routines (independent). These commands prepare only two inventory reads. Type run inventory graph followed by the returned graph UUID to authorize execution. Use status, continue or cancel inventory graph with that UUID.";
export const reservedInventoryGraph = (text: string) => /^(?:please\s+)?(?:review|run|status(?: of)?|continue|cancel)\s+inventory\s+graph\b/i.test(text.trim());
export function parseInventoryGraphCommand(text: string) {
  const start = text.trim().match(/^review inventory graph (reminders|routines) (then|and) (reminders|routines)$/i);
  if (start && start[1].toLowerCase() !== start[3].toLowerCase()) return { kind: "review" as const, domains: [start[1].toLowerCase(), start[3].toLowerCase()] as WorkflowInventory[], ordered: start[2].toLowerCase() === "then" };
  const control = text.trim().match(/^(run|status|continue|cancel) inventory graph ([a-f0-9-]+)$/);
  if (control && UUID.test(control[2])) return { kind: control[1] as "run" | "status" | "continue" | "cancel", id: control[2] };
  return null;
}
function allowedNode(_review: LocalGraphReview, node: LocalGraphNode): boolean {
  return node.capabilityId === "inventory.read" && Object.keys(node.input).length === 1 && domainOK(node.input.domain);
}
// Only graphs issued by this exact, typed, read-only command family are admitted.
function allowedReview(r: LocalGraphReview, account: string, nonce: string): boolean {
  const [a, b] = r.nodes;
  return r.account === account && r.nonce === nonce && r.nodes.length === 2 && a.id === "first" && b.id === "second" &&
    r.nodes.every(n => allowedNode(r, n)) && a.input.domain !== b.input.domain && a.dependsOn.length === 0 &&
    (b.dependsOn.length === 0 || (b.dependsOn.length === 1 && b.dependsOn[0] === a.id));
}
function validInventoryEvidence(j: LocalGraphJournal): boolean {
  return j.progress.every((p, i) => {
    if (p.state === "uncertain") return p.evidenceId === "inventory-read-uncertain";
    if (p.state === "rejected") return false; // No authoritative rejection adapter yet.
    if (p.state !== "applied") return true;
    const match = p.evidenceId.match(/^inventory-count:(0|[1-9]\d{0,2})$/);
    return !!match && Number(match[1]) <= (j.review.nodes[i].input.domain === "reminders" ? 100 : 50);
  });
}
function summary(j: LocalGraphJournal): string {
  return `Inventory graph ${j.review.id} (historical):\n` + j.review.nodes.map((n, i) => {
    const p = j.progress[i];
    const prefix = `${n.input.domain}: `;
    if (p.state === "applied") {
      const match = p.evidenceId.match(/^inventory-count:(\d+)$/);
      return prefix + (match ? `${match[1]} records returned (historical count${Number(match[1]) === (n.input.domain === "reminders" ? 100 : 50) ? "; response limit reached" : ""})` : "recorded; count unavailable");
    }
    return prefix + (p.state === "claimed" ? "claimed; outcome uncertain; no replay" : p.state);
  }).join("\n") + "\nNo reminder was scheduled and no routine was run.";
}
/** Explicit typed foreground consent only; callers must fence account, session,
 * epoch, visibility and input origin. No model output may enter this adapter. */
export async function inventoryGraphCommand(account: string, nonce: string, text: string, current: () => boolean, request: typeof fetch = fetch): Promise<string> {
  let id = "";
  const unavailable = () => `Inventory graph${id ? ` ${id}` : ""} could not be confirmed. Check its status; admitted reads will not be replayed.`;
  const live = () => { try { if (!current()) return false; assertDeviceWritable(account); return true; } catch { return false; } };
  try {
    const command = parseInventoryGraphCommand(text);
    if (!command || !live() || !UUID.test(nonce)) return INVENTORY_GRAPH_GUIDANCE;
    let review: LocalGraphReview;
    if (command.kind === "review") {
      const now = Date.now(); id = crypto.randomUUID();
      review = { id, account, nonce, reviewedAt: now, expires: now + 600_000, nodes: command.domains.map((domain, i) => ({ id: i ? "second" : "first", capabilityId: "inventory.read", input: { domain }, operationId: crypto.randomUUID(), dependsOn: i && command.ordered ? ["first"] : [] })) };
      if (!allowedReview(review, account, nonce) || !await installReviewedLocalGraph(review, live, allowedNode) || !live()) return unavailable();
      return `Reviewed inventory graph ${id}: ${command.domains.join(command.ordered ? " then " : " and ")} (${command.ordered ? "ordered" : "independent"} GET reads). No request was sent. To authorize these exact reads, type run inventory graph ${id} within ten minutes.`;
    } else {
      id = command.id;
      const found = await readLocalGraph(account, id, live), stored = found?.journal;
      if (!stored || stored.review.id !== id || !allowedReview(stored.review, account, nonce) || !validInventoryEvidence(stored) || !live()) return "No matching inventory graph in this session.";
      if (found?.archived) return summary(stored) + "\nArchived historical graph; any waiting nodes expired and are permanently closed. No further execution is allowed.";
      if (command.kind === "continue" && stored.progress.every(p => p.state === "waiting")) return `This graph has not been authorized for execution. Type run inventory graph ${id}.`;
      review = stored.review;
    }
    if (command.kind === "cancel") {
      if (await cancelWaitingLocalGraphNodes(review, live) === null) return unavailable();
    } else if (command.kind !== "status") {
      const eligible = () => live() && Date.now() >= review.reviewedAt && Date.now() < review.expires;
      // At most two admissions per invocation. Claims are serialized in IDB.
      for (let i = 0; i < review.nodes.length && eligible(); i++) {
        const journal = await inspectLocalGraph(review, live);
        if (!journal || !validInventoryEvidence(journal)) return unavailable();
        const ready = readyLocalGraphNodes(journal)[0];
        if (!ready) break;
        const claimed = await claimLocalGraphNode(review, ready, eligible, allowedNode);
        if (!claimed) break;
        const domain = claimed.node.input.domain;
        if (!domainOK(domain) || !eligible()) return unavailable();
        let result: Awaited<ReturnType<typeof fetchReviewedInventory>> = null;
        try { result = await fetchReviewedInventory(account, domain, eligible, request); } catch { /* Leave exact claim uncertain. */ }
        if (!live()) return unavailable();
        const recorded = await recordLocalGraphNode(review, { id: ready, operationId: claimed.node.operationId, token: claimed.claim.token, state: result ? "applied" : "uncertain", evidenceId: result ? `inventory-count:${result.count}` : "inventory-read-uncertain" }, live);
        if (!recorded) return unavailable();
      }
    }
    const journal = await inspectLocalGraph(review, live);
    return journal && validInventoryEvidence(journal) && live() ? summary(journal) : unavailable();
  } catch { return unavailable(); }
}
