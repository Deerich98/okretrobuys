import { test } from 'node:test';
import assert from 'node:assert/strict';
import handler, { sendReviewed } from '../netlify/functions/api.mjs';
Object.assign(process.env, { SUPABASE_URL: 'https://database.test', SUPABASE_ANON_KEY: 'test-key', OKRB_OWNER_USER_ID: 'owner', OKRB_PAGE_ID: '100539118691981', OKRB_PAGE_TOKEN: 'test-token' });
const now = Date.now();
const lead = { psid: '123', thread_id: 't_1', name: 'Test seller' };
const draft = { id: 7, psid: '123', thread_id: 't_1', created_at: new Date(now - 1000).toISOString(), status: 'queued', send_after: new Date(now - 100).toISOString(), text: 'Edited wording', version: 2 };
const req = (route, body, origin = 'https://admin.test') => new Request(`https://admin.test/api/${route}`, {
  method: body ? 'POST' : 'GET', headers: { cookie: '__Host-okrb_at=owner-token', 'x-okrb-admin': '1', origin, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
});
function mock({ outsideWindow = false, changed = false, noOwner = false, ambiguous = false, graphError = false, unclaimed = false } = {}) {
  const calls = [];
  globalThis.fetch = async (input, options = {}) => {
    const url = String(input); const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url, body, method: options.method || 'GET' });
    const json = (d, status = 200) => new Response(JSON.stringify(d), { status });
    if (url.endsWith('/auth/v1/user')) return json({ id: noOwner ? 'intruder' : 'owner' });
    if (url.includes('/auth/v1/logout')) return json({});
    if (url.includes('/rest/v1/fb_leads')) return json([lead]);
    if (url.includes('/rpc/okrb_review_action')) {
      if (body.p_action === 'list') return json({ drafts: [draft], coaching: [], sending: false });
      if (body.p_action === 'claim') return json(unclaimed ? null : { ...draft, status: 'sending', token: 'claim-token' });
      if (body.p_action === 'manual_claim') return json({ token: 'manual-token' });
      return json({ ok: true });
    }
    if (url.includes('/t_1?')) return json({ participants: { data: [{ id: process.env.OKRB_PAGE_ID }, { id: lead.psid }] } });
    if (url.includes('/t_1/messages')) return json({ data: [{ id: 'inbound', from: { id: lead.psid }, message: 'Question',
      created_time: new Date(outsideWindow ? now - 25 * 3600000 : changed ? now : now - 2000).toISOString(),
      attachments: { data: [{ id: 'photo', image_data: { url: 'https://example.test/photo.jpg' } }] } }] });
    if (options.method === 'POST' && url.includes('graph.facebook.com')) {
      if (ambiguous) throw new Error('connection reset');
      return graphError ? json({ error: { message: 'Rejected' } }, 400) : json({ message_id: 'sent-1' });
    }
    throw new Error(`Unexpected test fetch: ${url}`);
  };
  return calls;
}
const posts = (calls) => calls.filter((c) => c.method === 'POST' && c.url.includes('graph.facebook.com'));
const rpc = (calls, action) => calls.find((c) => c.body?.p_action === action)?.body;
test('non-owner writes rejected before data reads or sends', async () => {
  const calls = mock({ noOwner: true }); const r = await handler(req('review', { action: 'approve', thread_id: 't_1', id: 7 }));
  assert.equal(r.status, 403); assert.equal(posts(calls).length, 0); assert.equal(rpc(calls, 'list'), undefined);
});
test('cross-origin writes rejected', async () => {
  const calls = mock(); const r = await handler(req('review', { action: 'decline' }, 'https://evil.test'));
  assert.equal(r.status, 403); assert.equal(rpc(calls, 'list'), undefined);
});
test('manual dry-run neither sends nor declines', async () => {
  const calls = mock(); const r = await handler(req('reply', { thread_id: 't_1', text: 'Manual', dry_run: true }));
  assert.equal(r.status, 200); assert.equal((await r.json()).dry_run, true); assert.equal(posts(calls).length, 0); assert.equal(rpc(calls, 'manual_claim'), undefined);
});
test('successful manual send records automatic decline after Meta confirmation', async () => {
  const calls = mock(); const r = await handler(req('reply', { thread_id: 't_1', text: 'Manual' }));
  assert.equal((await r.json()).sent, true); assert.equal(posts(calls).length, 1); assert.equal(rpc(calls, 'manual_finish').p_message_id, 'sent-1');
});
test('Meta rejection releases manual claim without declining', async () => {
  const calls = mock({ graphError: true }); const r = await handler(req('reply', { thread_id: 't_1', text: 'Manual' }));
  assert.equal(r.status, 502); assert.equal(rpc(calls, 'manual_finish').p_message_id, undefined);
});
test('ambiguous delivery is explicit and never automatically retried', async () => {
  const calls = mock({ ambiguous: true }); const r = await handler(req('reply', { thread_id: 't_1', text: 'Manual' }));
  assert.equal((await r.json()).uncertain, true); assert.equal(posts(calls).length, 1); assert.equal(rpc(calls, 'manual_finish'), undefined);
});
test('worker sends latest claimed wording and records message ID', async () => {
  const calls = mock(); await sendReviewed({ token: 'owner-token' }, '123', 7);
  assert.equal(posts(calls).length, 1); assert.equal(posts(calls)[0].body.message.text, 'Edited wording');
  assert.equal(rpc(calls, 'finish').p_scope, 'sent'); assert.equal(rpc(calls, 'finish').p_message_id, 'sent-1');
});
test('duplicate worker that loses claim sends nothing', async () => {
  const calls = mock({ unclaimed: true }); await sendReviewed({ token: 'owner-token' }, '123', 7); assert.equal(posts(calls).length, 0);
});
test('newer message cancels queued reply before sending', async () => {
  const calls = mock({ changed: true }); await sendReviewed({ token: 'owner-token' }, '123', 7);
  assert.equal(posts(calls).length, 0); assert.equal(rpc(calls, 'finish').p_scope, 'declined');
});
test('worker rechecks Messenger window', async () => {
  const calls = mock({ outsideWindow: true }); await sendReviewed({ token: 'owner-token' }, '123', 7);
  assert.equal(posts(calls).length, 0); assert.equal(rpc(calls, 'finish').p_scope, 'failed');
});
test('coaching captures anchored proposal, prior text, photos; never sends', async () => {
  const calls = mock(); const r = await handler(req('review', { thread_id: 't_1', id: 7, action: 'coach', scope: 'general', text: 'Use a warmer tone' }));
  assert.equal(r.status, 200); const lesson = rpc(calls, 'coach');
  assert.equal(lesson.p_context.proposal.id, 7); assert.equal(lesson.p_context.messages.length, 1);
  assert.equal(lesson.p_context.messages[0].attachments[0].type, 'image'); assert.equal(posts(calls).length, 0);
});
test('coaching excludes messages newer than selected proposal', async () => {
  const calls = mock({ changed: true }); await handler(req('review', { thread_id: 't_1', id: 7, action: 'coach', scope: 'answer', text: 'Specific wording' }));
  assert.deepEqual(rpc(calls, 'coach').p_context.messages, []);
});
