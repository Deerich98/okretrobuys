// Called only after the admin API's ms-main session gate. All reads/writes use that JWT.
export async function funnelRoute(req, gate, { env, rest, json, sameOriginWrite }) {
  const owner = encodeURIComponent(env('OKRB_OWNER_USER_ID'));
  const page = encodeURIComponent(env('OKRB_PAGE_ID'));
  const scope = `user_id=eq.${owner}&page_id=eq.${page}`;
  const respond = (status, body) => json(status, body, { 'set-cookie': gate.setCookies });
  if (req.method === 'GET') {
    const since = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
    const [leads, ads, drafts, settings, buckets] = await Promise.all([
      rest(gate.token, `fb_leads?select=psid,page_id,name,funnel_state,state_reason,first_message_at,last_message_at,last_inbound_at,message_count,is_converted,converted_at,linked_bundle_bucket_id,is_repeat,auto_rung&${scope}&order=last_message_at.desc.nullslast&limit=2000`),
      rest(gate.token, `fb_ad_insights_daily?select=ad_id,ad_name,spend,messages_started,day&user_id=eq.${owner}&day=gte.${since}&limit=10000`),
      rest(gate.token, `fb_lead_messages?select=psid,text,shortcut_code,gate,mode,status,funnel_state_at,created_at&${scope}&order=created_at.desc&limit=1000`),
      rest(gate.token, 'okrb_funnel_settings?select=kill_switch,global_rung,daily_send_cap&id=eq.true'),
      rest(gate.token, `bundle_buckets?select=id,name,buy_cost,created_at&user_id=eq.${owner}&order=created_at.desc&limit=2000`),
    ]);
    return respond(200, { leads, ads, drafts, settings: settings[0] || null, buckets });
  }
  if (req.method !== 'POST') return respond(405, { error: 'method_not_allowed' });
  if (!sameOriginWrite(req)) return respond(403, { error: 'bad_origin' });
  let body;
  try { body = await req.json(); } catch { return respond(400, { error: 'bad_json' }); }
  if (!body || typeof body !== 'object') return respond(400, { error: 'invalid_action' });
  let path, patch;
  const now = new Date().toISOString();
  if (body.action === 'settings') {
    patch = { updated_at: now };
    if (typeof body.kill_switch === 'boolean') patch.kill_switch = body.kill_switch;
    if (Number.isInteger(body.global_rung) && body.global_rung >= 0 && body.global_rung <= 3) patch.global_rung = body.global_rung;
    if (Object.keys(patch).length === 1) return respond(400, { error: 'invalid_settings' });
    path = 'okrb_funnel_settings?id=eq.true';
  } else {
    if (!/^\d+$/.test(body.psid || '')) return respond(400, { error: 'invalid_lead' });
    path = `fb_leads?${scope}&psid=eq.${encodeURIComponent(body.psid)}`;
    const lead = await rest(gate.token, `${path}&select=psid&limit=1`);
    if (!lead.length) return respond(404, { error: 'lead_not_found' });
    if (body.action === 'rung' && Number.isInteger(body.auto_rung) && body.auto_rung >= 0 && body.auto_rung <= 3) {
      patch = { auto_rung: body.auto_rung, updated_at: now };
    } else if (body.action === 'star' && typeof body.converted === 'boolean') {
      const bucket = body.converted ? body.bucket_id || null : null;
      if (bucket) {
        if (!/^[0-9a-f-]{36}$/i.test(bucket)) return respond(400, { error: 'invalid_bucket' });
        const owned = await rest(gate.token, `bundle_buckets?select=id&user_id=eq.${owner}&id=eq.${bucket}&limit=1`);
        if (!owned.length) return respond(400, { error: 'invalid_bucket' });
      }
      patch = { is_converted: body.converted, converted_at: body.converted ? now : null, linked_bundle_bucket_id: bucket, updated_at: now };
    } else return respond(400, { error: 'invalid_action' });
  }
  const r = await fetch(`${env('SUPABASE_URL')}/rest/v1/${path}&select=*`, {
    method: 'PATCH', headers: { apikey: env('SUPABASE_ANON_KEY'), Authorization: `Bearer ${gate.token}`, 'content-type': 'application/json', Prefer: 'return=representation' },
    body: JSON.stringify(patch), signal: AbortSignal.timeout(7000),
  });
  if (!r.ok) throw new Error(`Could not save funnel change (${r.status})`);
  const rows = await r.json();
  if (!rows.length) return respond(409, { error: 'change_not_saved' });
  return respond(200, { ok: true });
}
