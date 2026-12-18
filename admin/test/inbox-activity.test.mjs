import { test } from "node:test";
import assert from "node:assert/strict";
import { activityFields, readRecentLeads } from "../netlify/lib/inbox-activity.mjs";

const date = (day) => `2026-12-${String(day).padStart(2,"0")}T14:00:00.000Z`;
const range = { fromTs: date(9), toTs: date(15) };
const data = [
  {psid:"old", last_message_at:date(1), last_inbound_at:date(14)},
  {psid:"normal", last_message_at:date(13), last_inbound_at:date(10)},
  {psid:"out", last_message_at:date(2), last_outbound_at:date(15)},
  {psid:"future", last_message_at:date(12), last_inbound_at:date(16)},
  {psid:"only-inbound", last_inbound_at:date(12)},
  {psid:"no-activity"},
];
function fixture(rows, calls) {
  return async (path) => {
    const q = new URLSearchParams(path.split("?")[1]);
    const field = q.get("order").split(".")[0];
    assert.equal(q.get("user_id"),"eq.owner");
    assert.equal(q.get("page_id"),"eq.page");
    assert.equal(q.get("and"),`(${activityFields.map(f=>`or(${f}.is.null,${f}.lte.${range.toTs})`).join(",")})`);
    assert.equal(q.get(field),`gte.${range.fromTs}`);
    calls.push(field);
    const offset = Number(q.get("offset")), limit = Number(q.get("limit"));
    return rows.filter(r => r[field] >= range.fromTs && activityFields.every(f => !r[f] || r[f] <= range.toTs))
      .sort((a,b)=>b[field].localeCompare(a[field]) || a.psid.localeCompare(b.psid)).slice(offset,offset+limit);
  };
}
const prefix = "fb_leads?user_id=eq.owner&page_id=eq.page";

test("incoming activity bumps an older conversation without metadata writes", async () => {
  const calls=[];
  const rows=await readRecentLeads(fixture(data,calls),prefix,range,0,10);
  assert.deepEqual(rows.map(r=>r.psid), ["out","old","normal","only-inbound"]);
  assert.equal(rows[1].last_message_at,date(14));
  assert.equal(data[0].last_message_at,date(1));
  assert.equal(calls.length,3);
});
test("paginates a deterministic newest-first merge with no duplicates", async () => {
  const sample = Array.from({length:700},(_,i)=>({
    psid:String(i).padStart(4,"0"),
    last_message_at: date(i % 11 + 4), last_inbound_at: i % 3 ? date(i % 7 + 5) : null,
    last_outbound_at: i % 4 ? date(i % 4 + 12) : null,
  }));
  const expected = sample.map(r=>({psid:r.psid, at:activityFields.map(f=>r[f] || "").sort().at(-1)}))
    .filter(r=>r.at>=range.fromTs && r.at<=range.toTs)
    .sort((a,b)=>b.at.localeCompare(a.at)||a.psid.localeCompare(b.psid));
  const actual = await readRecentLeads(fixture(sample,[]),prefix,range,202,60);
  assert.deepEqual(actual.map(r=>r.psid),expected.slice(202,262).map(r=>r.psid));
});
