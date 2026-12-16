import assert from "node:assert/strict";
import test from "node:test";
import { attachContactStatuses, inboxContactStatusRoute } from "../netlify/lib/inbox-contact-status.mjs";

const gate = { user: { id: "owner" }, token: "signed-in", setCookies: [] };
const env = key => ({ OKRB_PAGE_ID: "page", SUPABASE_URL: "https://db.example.test", SUPABASE_ANON_KEY: "anon" }[key]);
function request(status, version = null, added = {}, method = "POST") {
  return new Request("https://admin.okretrobuys.com/api/inbox-contact-status?id=t_32", {
    method, ...(method === "POST" ? { body: JSON.stringify({ status, changed_at: version, ...added }) } : {}),
  });
}
const deps = fetchImpl => ({ env, sameOriginWrite: () => true, fetchImpl,
  json: (code, body) => Response.json(body, { status: code }) });

test("updates/clears only inbox contact state via the owner-scoped RPC", async () => {
  const version = "2026-12-16T17:00:00Z";
  for (const status of ["ghosted", "negotiating", null]) {
    const result = await inboxContactStatusRoute(request(status, version), gate, deps(async (url, init) => {
      assert.equal(url, "https://db.example.test/rest/v1/rpc/okrb_set_inbox_contact_status");
      assert.equal(init.headers.Authorization, "Bearer signed-in");
      assert.deepEqual(JSON.parse(init.body), { p_page_id: "page", p_thread_id: "t_32", p_status: status, p_expected_changed_at: version });
      return Response.json({ status, changed_at: status ? version : null });
    }));
    assert.equal(result.status, 200);
    assert.equal((await result.json()).status, status);
  }
});

test("rejects cross-origin, read-method, invalid status, and client-injected owner/page/deal fields", async () => {
  const noNetwork = deps(() => assert.fail("Unexpected write"));
  assert.equal((await inboxContactStatusRoute(request("ghosted"), gate, { ...noNetwork, sameOriginWrite: () => false })).status, 403);
  assert.equal((await inboxContactStatusRoute(request("ghosted", null, {}, "GET"), gate, noNetwork)).status, 405);
  assert.equal((await inboxContactStatusRoute(request("bad"), gate, noNetwork)).status, 400);
  assert.equal((await inboxContactStatusRoute(request("ghosted", null, { user_id: "wrong" }), gate, noNetwork)).status, 400);
});

test("returns conflict on stale version; reads remain additive and do not alter classifier", async () => {
  assert.equal((await inboxContactStatusRoute(request("ghosted"), gate, deps(async () => Response.json({ error: "status_changed" })))).status, 409);
  const leads = [{ psid: "123", funnel_state: "negotiating" }, { psid: "124", funnel_state: "scheduled" }];
  await attachContactStatuses(gate, leads, { env, restSafe: async (token, path) => {
    assert.equal(token, "signed-in");
    assert.match(path, /user_id=eq.owner&page_id=eq.page&psid=in\.\(123,124\)/);
    return { rows: [{ psid: "123", status: "ghosted", changed_at: "2026-12-16T17:00:00Z" }] };
  } });
  assert.equal(leads[0].funnel_state, "negotiating");
  assert.equal(leads[0].contact_status_override.status, "ghosted");
  assert.equal(leads[1].contact_status_override, null);
  const missing = [{ psid: "123", funnel_state: "negotiating" }];
  await attachContactStatuses(gate, missing, { env, restSafe: async () => ({ rows: [], error: "not applied" }) });
  assert.equal(missing[0].contact_status_override, undefined);
});
