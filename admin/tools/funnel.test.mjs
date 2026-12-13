// Saved regression checks. Run: node --test tools/funnel.test.mjs (from admin/).
import test from 'node:test';
import assert from 'node:assert/strict';
import { funnelRoute } from '../netlify/lib/funnel.mjs';

function setup() {
  const reads = [];
  const deps = {
    env: key => ({ OKRB_OWNER_USER_ID: 'owner', OKRB_PAGE_ID: 'page', SUPABASE_URL: 'https://db.invalid', SUPABASE_ANON_KEY: 'anon' })[key],
    rest: async (token, path) => { reads.push({ token, path }); return path.startsWith('fb_leads?') ? [{ psid: '123' }] : []; },
    json: (status, body) => Response.json(body, { status }), sameOriginWrite: () => true,
  };
  const request = body => new Request('https://admin.okretrobuys.com/api/funnel', { method: 'POST', body: JSON.stringify(body) });
  return { deps, reads, request, gate: { token: 'owner-jwt' } };
}
test('GET uses the owner JWT and scopes leads and drafts to the OKRB page', async () => {
  const { deps, reads, gate } = setup();
  const r = await funnelRoute(new Request('https://admin.okretrobuys.com/api/funnel'), gate, deps);
  assert.equal(r.status, 200);
  assert.equal(reads.length, 5);
  assert.ok(reads.every(r => r.token === 'owner-jwt'));
  assert.ok(reads.filter(r => /^fb_leads\?|^fb_lead_messages\?/.test(r.path)).every(r => r.path.includes('user_id=eq.owner&page_id=eq.page')));
});
test('cross-origin mutations stop before any database read/write', async () => {
  const { deps, reads, gate, request } = setup(); deps.sameOriginWrite = () => false;
  assert.equal((await funnelRoute(request({ action: 'settings', kill_switch: false }), gate, deps)).status, 403);
  assert.equal(reads.length, 0);
});
test('invalid rung and unowned bundle never write', async () => {
  const { deps, gate, request } = setup();
  assert.equal((await funnelRoute(request({ action: 'rung', psid: '123', auto_rung: 99 }), gate, deps)).status, 400);
  assert.equal((await funnelRoute(request({ action: 'star', psid: '123', converted: true, bucket_id: '00000000-0000-0000-0000-000000000000' }), gate, deps)).status, 400);
});
test('unstar clears the conversion and link; writes stay owner/page scoped', async () => {
  const { deps, gate, request } = setup();
  const original = globalThis.fetch;
  let sent;
  globalThis.fetch = async (url, options) => { sent = { url, options }; return Response.json([{ psid: '123' }]); };
  try {
    const r = await funnelRoute(request({ action: 'star', psid: '123', converted: false, bucket_id: 'ignored' }), gate, deps);
    assert.equal(r.status, 200);
    assert.match(sent.url, /user_id=eq.owner&page_id=eq.page&psid=eq.123/);
    assert.equal(sent.options.headers.Authorization, 'Bearer owner-jwt');
    const patch = JSON.parse(sent.options.body);
    assert.equal(patch.is_converted, false); assert.equal(patch.converted_at, null); assert.equal(patch.linked_bundle_bucket_id, null);
  } finally { globalThis.fetch = original; }
});
