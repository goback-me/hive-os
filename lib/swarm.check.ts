// npx tsx lib/swarm.check.ts
import assert from "node:assert";
import { whatBroke, type Part, type Test } from "./swarm-types";

const test = (tag: string, got: Partial<Record<Part, boolean>>): Test => ({
  at: "", since: null, working: false, page_tag: { status: tag },
  parts: Object.entries(got).map(([part, ok]) => ({ part: part as Part, status: ok ? "received" : "not_received", last_seen: null, count: 0 })),
});

assert.deepEqual(whatBroke(null, test("not_found", { page: false })), ["nothing has been received yet"]);
assert.deepEqual(whatBroke(null, test("not_found", { page: true })), []); // tag manager: it works
assert.deepEqual(whatBroke(test("installed", { page: true, form: true }), test("installed", { page: true, form: false })), ["quiz or form stopped"]);
assert.deepEqual(whatBroke(test("installed", { page: true, sale: true }), test("installed", { page: true, sale: false })), []); // a quiet week for sales
assert.deepEqual(whatBroke(test("installed", { page: true }), test("unreachable", { page: true })), ["the page couldn't be opened"]);
assert.deepEqual(whatBroke(test("installed", { page: false }), test("installed", { page: false })), []); // already said
console.log("swarm checks pass");
