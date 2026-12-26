import test from "node:test";
import assert from "node:assert/strict";
import { summarizeQualityEvents, validateQualityCounts, aggregateQualityReports, isQualityAdmin } from "../src/lib/assistant/qualityReport.ts";
const row = { kind: "wake", outcome: "succeeded", code: "none", count: 1 };
test("quality summaries drop raw text, times, and identifiers", () => {
  const events = [{ ...row, at: 123, requestId: "private", text: "secret" }, { ...row, at: 456 }];
  assert.deepEqual(summarizeQualityEvents(events), [{ ...row, count: 2 }]);
});
test("quality boundary rejects extra fields, unsupported values, duplicate buckets and oversized reports", () => {
  for (const invalid of [[], [{...row, text:"secret"}], [{...row, kind:"secret"}], [{...row, count: 201}], [{...row,count:1.1}], [row,row], [{...row,count:200},{...row,kind:"chat"}]]) assert.equal(validateQualityCounts(invalid), null);
  assert.deepEqual(validateQualityCounts([row]), [row]);
});
test("quality reports are bounded and rare aggregate buckets are suppressed", () => {
  assert.deepEqual(summarizeQualityEvents(Array(250).fill(row)), [{...row,count:200}]);
  const rare = {...row,kind:"chat"};
  assert.deepEqual(aggregateQualityReports([[row,rare],[row],[row]]), {reporters:3, counts:[{...row,count:3}]});
  assert.deepEqual(aggregateQualityReports([[row],[row]]), {reporters:2, counts:[]});
});
test("admin is denied by default and only exact IDs match", () => {
  assert.equal(isQualityAdmin("abc",undefined),false); assert.equal(isQualityAdmin("abc","abcd"),false);
  assert.equal(isQualityAdmin("abc"," x, abc ,z"),true); assert.equal(isQualityAdmin("",","),false);
});
