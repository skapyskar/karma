import { validateCapabilityInput, type AssistantCapability } from "./capabilityRegistry";
import { jsonObject } from "./providerReply";

/** This wire format permits only literal registered create_task arguments.
 * The app, not the model, supplies the workflow graph and metadata. */
export function creationRepairFormat(capability: AssistantCapability | undefined, targetCount: number, explicitValues?: Readonly<Record<string, string>>, allowedTitles?: readonly string[]) {
  if (!capability || capability.id !== "tasks.create" || capability.tool.name !== "create_task" ||
      !Number.isSafeInteger(targetCount) || targetCount < 1 || targetCount > 4) return undefined;
  if (allowedTitles && (allowedTitles.length !== targetCount || new Set(allowedTitles).size !== targetCount ||
      allowedTitles.some(title => typeof title !== "string" || !title.trim() || title.length > 120))) return undefined;
  const registered = capability.tool.parameters as { properties: Record<string, unknown>; required?: string[] };
  const fields = explicitValues && Object.keys(explicitValues);
  // For a fully bound current request, the registered field schema is further
  // constrained to the exact independently derived literals. This is dynamic
  // evidence, not a fixed sample prompt or an authorization from the model.
  const properties = Object.fromEntries(Object.entries(registered.properties).filter(([key]) => key !== "onlyIfAbsent" &&
    (!fields || fields.includes(key))).map(([key, schema]) => {
      // Sarvam 105B's strict schema endpoint rejects the registered weekday
      // pattern. Omit only that wire keyword; the original registry is never
      // changed, and parseCreationRepair validates returned literal input
      // against its full original schema before creating a workflow proposal.
      const wireSchema = Object.fromEntries(Object.entries(schema as Record<string, unknown>)
        .filter(([keyword]) => key !== "repeatDays" || keyword !== "pattern"));
      return [key, explicitValues ? { ...wireSchema, enum: [explicitValues[key]] } : key === "title" && allowedTitles ? { ...wireSchema, enum: [...allowedTitles] } : wireSchema];
    }));
  if (fields && (fields.some(field => !Object.hasOwn(properties, field)) ||
      (registered.required ?? ["title"]).some(field => !fields.includes(field)))) return undefined;
  const required = fields ?? registered.required ?? ["title"];
  return { type: "json_schema", json_schema: {
    name: "karma_creation_repair", strict: true, schema: {
      type: "object", additionalProperties: false, required: ["action", "message", "tasks"],
      properties: {
        action: { type: "string", enum: ["PLAN", "CLARIFY"] },
        message: { type: "string", maxLength: 1000 },
        tasks: { type: ["array", "null"], minItems: targetCount, maxItems: targetCount,
          items: { type: "object", additionalProperties: false,
            properties, required } },
      },
    },
  } };
}

export function parseCreationRepair(value: unknown, capability: AssistantCapability | undefined, targetCount: number,
  explicitValues?: Readonly<Record<string, string>>, allowedTitles?: readonly string[]):
  { valid: false } | { valid: true; action: "CLARIFY"; message: string } |
  { valid: true; action: "PLAN"; plan: Record<string, unknown> } {
  const format = creationRepairFormat(capability, targetCount, explicitValues, allowedTitles);
  const decision = jsonObject(value);
  if (!format || !decision || Object.keys(decision).sort().join(",") !== "action,message,tasks" ||
      typeof decision.message !== "string") return { valid: false };
  if (decision.action === "CLARIFY" && decision.tasks === null && decision.message.trim() && decision.message.length <= 1000) {
    return { valid: true, action: "CLARIFY", message: decision.message };
  }
  if (decision.action !== "PLAN" || decision.message !== "" || !Array.isArray(decision.tasks) ||
      decision.tasks.length !== targetCount) return { valid: false };
  const literalFields = format.json_schema.schema.properties.tasks.items.properties;
  const steps = [];
  const seenTitles = new Set<string>();
  for (const [index, task] of decision.tasks.entries()) {
    const input = jsonObject(task);
    if (!input || Object.keys(input).some(key => !Object.hasOwn(literalFields, key)) ||
        (explicitValues && Object.keys(explicitValues).some(field => !Object.hasOwn(input, field))) ||
        Object.values(input).some(value => value === null || typeof value === "object") ||
        !validateCapabilityInput(capability, input).valid) return { valid: false };
    // The provider's schema constraint is not the local authority. Check the
    // title set independently and retain every registered validation below.
    if (allowedTitles && (typeof input.title !== "string" || !allowedTitles.includes(input.title) || seenTitles.has(input.title))) return { valid: false };
    if (typeof input.title === "string") seenTitles.add(input.title);
    steps.push({ id: `create-${index + 1}`, capabilityId: "tasks.create", input, dependsOn: [] });
  }
  // This is only a structural proposal. The existing legacy intent and full
  // workflow validators still enforce exact titles, dates, priority, recurrence,
  // unsupported conditions, capability scope, account ownership and receipts.
  return { valid: true, action: "PLAN", plan: { version: 1, objective: "Create the requested tasks",
    userConstraints: [], constraints: { maxSteps: 8, validateAllBeforeExecution: true }, steps } };
}
