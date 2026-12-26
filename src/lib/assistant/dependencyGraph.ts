/** Runtime-neutral DAG topology. No authorization or effect dispatch lives here. */
export type DependencyNode = { id: string; dependsOn: readonly string[] };
export type DependencyEvidence = "applied" | "pending" | "blocked" | "uncertain";

/** Stable, layer-ordered topology: preserve review order within each layer. */
export function dependencyOrder(nodes: readonly DependencyNode[]): string[] | null {
  if (!nodes.length) return null;
  const ids = new Set(nodes.map(n => n.id));
  if (ids.size !== nodes.length || nodes.some(n => !n.id || !Array.isArray(n.dependsOn) ||
      new Set(n.dependsOn).size !== n.dependsOn.length || n.dependsOn.some(d => d === n.id || !ids.has(d)))) return null;
  const remaining = new Set(ids), ordered: string[] = [];
  while (remaining.size) {
    const ready = nodes.filter(n => remaining.has(n.id) && n.dependsOn.every(d => !remaining.has(d)));
    if (!ready.length) return null;
    for (const n of ready) { remaining.delete(n.id); ordered.push(n.id); }
  }
  return ordered;
}

/** Only authoritative completion satisfies an edge. Unknown evidence takes
 * precedence over failure for reporting; neither can release a dependency. */
export function dependencyEvidence(dependencies: readonly string[], evidence: ReadonlyMap<string, DependencyEvidence>): DependencyEvidence {
  const states = dependencies.map(id => evidence.get(id) ?? "uncertain");
  return states.includes("uncertain") ? "uncertain" : states.includes("blocked") ? "blocked" : states.includes("pending") ? "pending" : "applied";
}

/** Completed progress must be a dependency-closed subset of a valid graph. */
export function dependencyClosed(nodes: readonly DependencyNode[], completed: ReadonlySet<string>): boolean {
  if (!dependencyOrder(nodes)) return false;
  const byId = new Map(nodes.map(n => [n.id, n]));
  return [...completed].every(id => byId.get(id)?.dependsOn.every(dep => completed.has(dep)) === true);
}

export function readyDependencyNodes<T extends DependencyNode>(nodes: readonly T[], completed: ReadonlySet<string>): T[] {
  return nodes.filter(n => !completed.has(n.id) && n.dependsOn.every(dep => completed.has(dep)));
}
