import test from "node:test";
import assert from "node:assert/strict";
import { v2PlannerWireSchema } from "../src/lib/assistant/v2PlannerWire.ts";
const schema = {
  type: "object", required: ["id", "pattern"], additionalProperties: false,
  properties: {
    id: { type: "string", pattern: "^[a-zA-Z0-9_-]{1,64}$", maxLength: 64 },
    pattern: { type: "string", pattern: "^[0-6](,[0-6])*$", minLength: 1 },
    steps: { type: "array", minItems: 1, maxItems: 8, items: {
      type: "object", required: ["capabilityId", "input"], properties: {
        capabilityId: { type: "string", enum: ["tasks.update", "tasks.search"] },
        input: { type: "object", additionalProperties: true },
      },
    } },
  },
};
test("105B planner wire omits only unsupported string pattern keywords; canonical schema remains intact", () => {
  const baseline = structuredClone(schema);
  const wire = v2PlannerWireSchema(schema, "sarvam-105b", "sarvam-105b");
  assert.deepEqual(schema, baseline);
  assert.notEqual(wire, schema);
  const expected = structuredClone(baseline);
  delete expected.properties.id.pattern;
  delete expected.properties.pattern.pattern;
  assert.deepEqual(wire, expected);
  assert.deepEqual(wire.required, ["id", "pattern"]);
});
test("the planner keeps all constraints for other selected models", () => {
  assert.deepEqual(v2PlannerWireSchema(schema, "glm5.3-flash", "sarvam-105b"), schema);
});
