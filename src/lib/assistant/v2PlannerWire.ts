/** Sarvam 105B has rejected strict schemas containing the JSON Schema `pattern`
 * keyword in controlled wire tests. Strip that one keyword from string schema
 * nodes only, on a fresh wire copy. Canonical registered validation, workflow
 * ID/reference constraints and intent ledger validators stay unchanged. Other
 * models retain their unmodified schema; unproven provider compatibility
 * changes are deliberately not applied. */
export function v2PlannerWireSchema(schema: Record<string, unknown>, model: string, sarvam105b: string): Record<string, unknown> {
  if (model !== sarvam105b) return schema;
  function copy(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(copy);
    if (!value || typeof value !== "object") return value;
    const source = value as Record<string, unknown>;
    return Object.fromEntries(Object.entries(source)
      .filter(([key]) => !(key === "pattern" && source.type === "string"))
      .map(([key, child]) => [key, copy(child)]));
  }
  return copy(schema) as Record<string, unknown>;
}
