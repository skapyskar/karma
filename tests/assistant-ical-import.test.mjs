import test from "node:test";
import assert from "node:assert/strict";
import { parseIcsTimetable } from "../src/lib/assistant/icalImport.ts";

const calendar = body => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${body}\r\nEND:VCALENDAR`;
const event = fields => `BEGIN:VEVENT\r\n${fields}\r\nEND:VEVENT`;

test("single timed ICS events preserve title, escaped venue and absolute offsets", () => {
  const result = parseIcsTimetable(calendar(event([
    "SUMMARY:Networks\\, lecture",
    "LOCATION:SJT423\\; North Wing",
    "DTSTART:20261207T080000+0530",
    "DTEND:20261207T085000+0530",
  ].join("\r\n"))));
  assert.equal(result.ok, true);
  assert.deepEqual(result.events, [{ title: "Networks, lecture", venue: "SJT423; North Wing", destination: "DAILY", tier: "B",
    start: "2026-12-07T08:00+05:30", end: "2026-12-07T08:50+05:30", sourceTimeZone: "UTC+05:30" }]);
});

test("weekly TZID recurrences expand each weekday as a local wall-clock habit", () => {
  const result = parseIcsTimetable(calendar(event([
    "SUMMARY:Software Engineering",
    "LOCATION:Room 4",
    "DTSTART;TZID=America/New_York:20261207T080000",
    "DTEND;TZID=America/New_York:20261207T085000",
    "RRULE:FREQ=WEEKLY;BYDAY=MO,WE",
  ].join("\r\n"))), "Asia/Kolkata");
  assert.equal(result.ok, true);
  assert.deepEqual(result.events.map(item => [item.destination, item.start, item.end]), [
    ["WEEKLY", "2026-12-07T08:00-05:00", "2026-12-07T08:50-05:00"],
    ["WEEKLY", "2026-12-09T08:00-05:00", "2026-12-09T08:50-05:00"],
  ]);
  assert.equal(result.events[0].sourceTimeZone, "America/New_York");
});

test("weekly BYDAY before DTSTART begins at the next valid weekday", () => {
  const result = parseIcsTimetable(calendar(event([
    "SUMMARY:Seminar",
    "DTSTART;TZID=Asia/Kolkata:20261210T080000",
    "DTEND;TZID=Asia/Kolkata:20261210T085000",
    "RRULE:FREQ=WEEKLY;BYDAY=MO,WE",
  ].join("\r\n"))));
  assert.equal(result.ok, true);
  assert.deepEqual(result.events.map(item => item.start.slice(0, 16)), ["2026-12-14T08:00", "2026-12-16T08:00"]);
});

test("calendar parsing rejects all-day, bounded/exception recurrences, DST ambiguity and bad zones", () => {
  const wrap = fields => calendar(event(fields));
  assert.match(parseIcsTimetable(wrap("SUMMARY:Holiday\r\nDTSTART;VALUE=DATE:20261207\r\nDTEND;VALUE=DATE:20261208")).error, /all-day/i);
  assert.match(parseIcsTimetable(wrap("SUMMARY:Class\r\nDTSTART:20261207T080000Z\r\nDTEND:20261207T085000Z\r\nRRULE:FREQ=WEEKLY;COUNT=4")).error, /weekly/i);
  assert.match(parseIcsTimetable(wrap("SUMMARY:Class\r\nDTSTART:20261207T080000Z\r\nDTEND:20261207T085000Z\r\nEXDATE:20261214T080000Z")).error, /exceptions/i);
  assert.match(parseIcsTimetable(wrap("SUMMARY:Class\r\nDTSTART;TZID=America/New_York:20261101T013000\r\nDTEND;TZID=America/New_York:20261101T020000")).error, /ambiguous/i);
  assert.match(parseIcsTimetable(wrap("SUMMARY:Class\r\nDTSTART;TZID=Not/AZone:20261207T080000\r\nDTEND;TZID=Not/AZone:20261207T085000")).error, /invalid|ambiguous/i);
  assert.match(parseIcsTimetable(wrap("SUMMARY:Class\r\nDTSTART;TZID=UTC:20261207T080000Z\r\nDTEND;TZID=UTC:20261207T085000Z")).error, /TZID/i);
  assert.match(parseIcsTimetable(wrap("SUMMARY:Class\r\nDTSTART;TZID=UTC:20261207T080000\r\nDTEND:20261207T085000")).error, /same time-zone format/i);
});

test("calendar parser bounds input and event count, and reports incomplete input", () => {
  assert.equal(parseIcsTimetable("BEGIN:VCALENDAR").ok, false);
  assert.match(parseIcsTimetable(calendar("X-REPEATED:" + "x".repeat(50_001))).error, /too large/i);
  const tooMany = Array.from({ length: 61 }, (_, index) => event([
    `SUMMARY:Event ${index}`, "DTSTART:20261207T080000Z", "DTEND:20261207T085000Z",
  ].join("\r\n")).replaceAll("\r\n", "\n")).join("\n");
  assert.match(parseIcsTimetable(calendar(tooMany)).error, /60 periods/i);
});

test("non-calendar text is left for the regular assistant path", () => {
  assert.deepEqual(parseIcsTimetable("Please sort my tasks for Monday"), { found: false });
});

test("multiple calendar blocks are rejected instead of leaving one in the model prompt", () => {
  const one = calendar(event("SUMMARY:Class\r\nDTSTART:20261207T080000Z\r\nDTEND:20261207T085000Z"));
  const result = parseIcsTimetable(`${one}\n${one}`);
  assert.equal(result.found, true);
  assert.equal(result.ok, false);
  assert.match(result.error, /one VCALENDAR/i);
});
