// OK Retro Buys admin API — admin.okretrobuys.com/api/*
//
// One Netlify Function behind every /api route. Rules this file keeps:
//   • Sign-in goes through FlipPress's own `sign-in-with-username` edge function. No password is
//     stored anywhere; the session lives in two HttpOnly, Secure, SameSite=Strict cookies.
//   • EVERY data and reply route calls requireOwner(): the session must resolve (GoTrue /auth/v1/user)
//     to the ms-main user id (env OKRB_OWNER_USER_ID). Any other account gets 403, a missing or
//     dead session gets 401. Nothing here is public.
//   • Database reads use the founder's OWN access token against PostgREST, so the existing row-level
//     security decides what comes back. This host never holds the Supabase service-role key.
//   • Messenger reads/replies use the OK Retro Buys Page token (env OKRB_PAGE_TOKEN, host secret
//     store). Replies go only as messaging_type RESPONSE inside Meta's 24-hour window, re-checked
//     against the live thread right before the send.
//   • The only route that is not owner-gated is POST /api/sweeper-push: write-only, guarded by a
//     shared secret (env SWEEPER_PUSH_SECRET), returns no data. It stores the Mac's sweeper snapshot.
//
// Env (Netlify site environment, never in git):
//   SUPABASE_URL, SUPABASE_ANON_KEY, OKRB_OWNER_USER_ID, OKRB_PAGE_ID, OKRB_PAGE_TOKEN,
//   SWEEPER_PUSH_SECRET
import { getStore } from "@netlify/blobs";
import { funnelRoute } from "../lib/funnel.mjs";
import { readRecentLeads } from "../lib/inbox-activity.mjs";
import { createAvatarLookup } from "../lib/inbox-avatars.mjs";
import { inboxDealsRoute } from "../lib/inbox-deals.mjs";

const GRAPH = "https://graph.facebook.com/v21.0";
const WINDOW_MS = 24 * 60 * 60 * 1000;
const AT = "__Host-okrb_at";
const RT = "__Host-okrb_rt";

export const env = (k) => (process.env[k] || "").trim();

export function json(status, body, extraHeaders = {}) {
  const h = new Headers({
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-robots-tag": "noindex, nofollow",
  });
  for (const [k, v] of Object.entries(extraHeaders)) {
    if (Array.isArray(v)) v.forEach((x) => h.append(k, x));
    else h.set(k, v);
  }
  return new Response(JSON.stringify(body), { status, headers: h });
}

function readCookies(req) {
  const out = {};
  for (const part of (req.headers.get("cookie") || "").split(/;\s*/)) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i)] = decodeURIComponent(part.slice(i + 1));
  }
  return out;
}

function sessionCookies(accessToken, refreshToken) {
  const base = "Path=/; HttpOnly; Secure; SameSite=Strict";
  return [
    `${AT}=${encodeURIComponent(accessToken)}; ${base}; Max-Age=3600`,
    `${RT}=${encodeURIComponent(refreshToken)}; ${base}; Max-Age=2592000`,
  ];
}
function clearCookies() {
  const base = "Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0";
  return [`${AT}=; ${base}`, `${RT}=; ${base}`];
}

// ── GoTrue helpers ──────────────────────────────────────────────────────────
async function authUser(accessToken) {
  if (!accessToken) return null;
  const r = await fetch(`${env("SUPABASE_URL")}/auth/v1/user`, {
    headers: { apikey: env("SUPABASE_ANON_KEY"), Authorization: `Bearer ${accessToken}` },
  });
  if (!r.ok) return null;
  return await r.json();
}
async function refreshSession(refreshToken) {
  if (!refreshToken) return null;
  const r = await fetch(`${env("SUPABASE_URL")}/auth/v1/token?grant_type=refresh_token`, {
    method: "POST",
    headers: { apikey: env("SUPABASE_ANON_KEY"), "content-type": "application/json" },
    body: JSON.stringify({ refresh_token: refreshToken }),
  });
  if (!r.ok) return null;
  const s = await r.json();
  return s?.access_token ? s : null;
}
async function revoke(accessToken) {
  try {
    await fetch(`${env("SUPABASE_URL")}/auth/v1/logout?scope=local`, {
      method: "POST",
      headers: { apikey: env("SUPABASE_ANON_KEY"), Authorization: `Bearer ${accessToken}` },
    });
  } catch { /* best effort */ }
}

/** The gate. Returns { token, user, setCookies } for ms-main, or a Response to return as-is. */
async function requireOwner(req) {
  const c = readCookies(req);
  let token = c[AT] || "";
  let setCookies = [];
  let user = await authUser(token);
  if (!user) {
    const s = await refreshSession(c[RT]);
    if (s) {
      token = s.access_token;
      user = s.user || (await authUser(token));
      setCookies = sessionCookies(s.access_token, s.refresh_token);
    }
  }
  if (!user?.id) return json(401, { error: "signed_out" }, { "set-cookie": clearCookies() });
  if (user.id !== env("OKRB_OWNER_USER_ID")) {
    await revoke(token);
    return json(403, { error: "forbidden" }, { "set-cookie": clearCookies() });
  }
  return { token, user, setCookies };
}

/** Reject cross-site writes: same-origin Origin header + the app's custom header. */
function sameOriginWrite(req) {
  const origin = req.headers.get("origin");
  const host = new URL(req.url).host;
  if (req.headers.get("x-okrb-admin") !== "1") return false;
  if (origin && new URL(origin).host !== host) return false;
  return true;
}

// ── PostgREST as the founder ────────────────────────────────────────────────
async function rest(token, path) {
  const r = await fetch(`${env("SUPABASE_URL")}/rest/v1/${path}`, {
    headers: { apikey: env("SUPABASE_ANON_KEY"), Authorization: `Bearer ${token}`, Accept: "application/json" },
    signal: AbortSignal.timeout(7000),
  });
  if (!r.ok) throw new Error(`rest ${path.split("?")[0]} ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return await r.json();
}
export async function restSafe(token, path) {
  try { return { rows: await rest(token, path), error: null }; }
  catch (e) { return { rows: [], error: String(e.message || e) }; }
}

// ── Graph ───────────────────────────────────────────────────────────────────
async function graph(path, params = {}, options = {}) {
  const u = new URL(`${GRAPH}/${path}`);
  for (const [k, v] of Object.entries(params)) if (v != null && v !== "") u.searchParams.set(k, v);
  u.searchParams.set("access_token", env("OKRB_PAGE_TOKEN"));
  const r = await fetch(u, options);
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.error) throw new Error(`graph ${path}: ${d?.error?.message || r.status}`);
  return d;
}

// ── date range ──────────────────────────────────────────────────────────────
function range(url) {
  const to = url.searchParams.get("to");
  const from = url.searchParams.get("from");
  const ok = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || "");
  const today = new Date().toISOString().slice(0, 10);
  const toDay = ok(to) ? to : today;
  const fromDay = ok(from) ? from : "2000-01-01";
  return { fromDay, toDay, fromTs: `${fromDay}T00:00:00Z`, toTs: `${toDay}T23:59:59.999Z` };
}

const num = (v) => (v == null || v === "" ? 0 : Number(v));
const inRange = (iso, r) => !!iso && iso >= r.fromTs && iso <= r.toTs;

// ── routes ──────────────────────────────────────────────────────────────────
async function login(req) {
  if (!sameOriginWrite(req)) return json(403, { error: "bad_origin" });
  let body;
  try { body = await req.json(); } catch { return json(400, { error: "bad_json" }); }
  const usernameOrEmail = String(body?.username || "").trim();
  const password = String(body?.password || "");
  if (!usernameOrEmail || !password) return json(400, { error: "missing" });
  const r = await fetch(`${env("SUPABASE_URL")}/functions/v1/sign-in-with-username`, {
    method: "POST",
    headers: {
      apikey: env("SUPABASE_ANON_KEY"),
      Authorization: `Bearer ${env("SUPABASE_ANON_KEY")}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ usernameOrEmail, password }),
  });
  const s = await r.json().catch(() => ({}));
  if (!s?.ok || !s?.access_token) return json(401, { error: "invalid_credentials" });
  const user = await authUser(s.access_token);
  if (!user?.id || user.id !== env("OKRB_OWNER_USER_ID")) {
    await revoke(s.access_token); // never leave a non-owner session behind
    return json(403, { error: "forbidden" });
  }
  return json(200, { ok: true }, { "set-cookie": sessionCookies(s.access_token, s.refresh_token) });
}

async function logout(req) {
  const c = readCookies(req);
  if (c[AT]) await revoke(c[AT]);
  return json(200, { ok: true }, { "set-cookie": clearCookies() });
}

async function insights(gate, url) {
  const r = range(url);
  const owner = env("OKRB_OWNER_USER_ID");
  const page = env("OKRB_PAGE_ID");
  const [leadsQ, adsQ, dealsQ, msgsQ, adFunnelQ, settingsQ] = await Promise.all([
    restSafe(gate.token, `fb_leads?select=psid,name,funnel_state,first_message_at,last_message_at,is_converted,converted_at,is_repeat,source_ad_id&user_id=eq.${owner}&page_id=eq.${page}&limit=10000`),
    restSafe(gate.token, `fb_ad_insights_daily?select=day,ad_id,ad_name,campaign_name,spend,messages_started,impressions,reach,clicks&user_id=eq.${owner}&day=gte.${r.fromDay}&day=lte.${r.toDay}&limit=10000`),
    restSafe(gate.token, `okrb_deals?select=deal_date,lead_name,price_usd,items_desc,location_text,round_trip_miles,mileage_deduction,psid&user_id=eq.${owner}&deleted_at=is.null&deal_date=gte.${r.fromDay}&deal_date=lte.${r.toDay}&order=deal_date.desc&limit=5000`),
    restSafe(gate.token, `fb_lead_messages?select=mode,status,created_at&user_id=eq.${owner}&page_id=eq.${page}&created_at=gte.${r.fromTs}&created_at=lte.${r.toTs}&limit=10000`),
    // okrb_ad_funnel is NOT read here: as a security-invoker view under the founder's RLS it runs past
    // the server's 2-minute statement timeout (measured 2026-12-02). Gate: admin/supabase/okrb_admin_rpcs.sql.
    restSafe(gate.token, `rpc/okrb_admin_ad_funnel`),
    restSafe(gate.token, `fb_ad_insights_daily?select=day&user_id=eq.${owner}&order=day.desc&limit=1`),
  ]);
  const coverage = {};
  const [dealsLatest, leadsLatest] = await Promise.all([
    restSafe(gate.token, `okrb_deals?select=deal_date&user_id=eq.${owner}&deleted_at=is.null&order=deal_date.desc&limit=1`),
    restSafe(gate.token, `fb_leads?select=last_message_at&user_id=eq.${owner}&page_id=eq.${page}&order=last_message_at.desc.nullslast&limit=1`),
  ]);
  coverage.ads_latest_day = settingsQ.rows[0]?.day ?? null;
  coverage.deals_latest_day = dealsLatest.rows[0]?.deal_date ?? null;
  coverage.leads_latest_message = leadsLatest.rows[0]?.last_message_at ?? null;

  const leads = leadsQ.rows;
  const newLeads = leads.filter((l) => inRange(l.first_message_at, r));
  const activeLeads = leads.filter((l) => inRange(l.last_message_at, r));
  const starred = leads.filter((l) => l.is_converted && inRange(l.converted_at, r));
  const states = {};
  for (const l of newLeads) states[l.funnel_state] = (states[l.funnel_state] || 0) + 1;

  let spend = 0, conv = 0, impressions = 0, clicks = 0;
  const byAd = new Map();
  for (const a of adsQ.rows) {
    spend += num(a.spend); conv += num(a.messages_started);
    impressions += num(a.impressions); clicks += num(a.clicks);
    const p = byAd.get(a.ad_id) || { ad_id: a.ad_id, ad_name: a.ad_name, campaign_name: a.campaign_name, spend: 0, conversations: 0 };
    p.spend += num(a.spend); p.conversations += num(a.messages_started);
    byAd.set(a.ad_id, p);
  }
  const deals = dealsQ.rows;
  const buyCost = deals.reduce((s, d) => s + num(d.price_usd), 0);
  const miles = deals.reduce((s, d) => s + num(d.round_trip_miles), 0);
  const mileageDeduction = deals.reduce((s, d) => s + num(d.mileage_deduction), 0);

  const outcomes = {};
  for (const m of msgsQ.rows) {
    const k = `${m.mode}:${m.status}`;
    outcomes[k] = (outcomes[k] || 0) + 1;
  }

  // daily series (only days that have data in the range)
  const daily = {};
  const bump = (day, k, v) => { if (!day) return; (daily[day] ||= { day, leads: 0, spend: 0, pickups: 0 })[k] += v; };
  for (const l of newLeads) bump(l.first_message_at.slice(0, 10), "leads", 1);
  for (const a of adsQ.rows) bump(a.day, "spend", num(a.spend));
  for (const d of deals) bump(d.deal_date, "pickups", 1);

  return json(200, {
    range: { from: r.fromDay, to: r.toDay },
    coverage,
    errors: Object.fromEntries(
      Object.entries({ fb_leads: leadsQ, fb_ad_insights_daily: adsQ, okrb_deals: dealsQ, fb_lead_messages: msgsQ })
        .filter(([, q]) => q.error).map(([k, q]) => [k, q.error]),
    ),
    metrics: {
      new_leads: newLeads.length,
      repeat_leads: newLeads.filter((l) => l.is_repeat).length,
      active_threads: activeLeads.length,
      conversations_started: adsQ.rows.length ? conv : null,
      ad_spend: adsQ.rows.length ? spend : null,
      cost_per_conversation: adsQ.rows.length && conv > 0 ? spend / conv : null,
      impressions: adsQ.rows.length ? impressions : null,
      clicks: adsQ.rows.length ? clicks : null,
      starred_conversions: starred.length,
      pickups: deals.length,
      buy_cost: buyCost,
      avg_buy_cost: deals.length ? buyCost / deals.length : null,
      round_trip_miles: miles,
      mileage_deduction: mileageDeduction,
      pickup_rate: newLeads.length ? deals.length / newLeads.length : null,
      cost_per_pickup: adsQ.rows.length && deals.length ? spend / deals.length : null,
    },
    funnel_states: states,
    autoresponder_outcomes: outcomes,
    per_ad: [...byAd.values()].sort((a, b) => b.spend - a.spend),
    ad_funnel_all_time: adFunnelQ.rows,
    ad_funnel_gap: adFunnelQ.error && "Ad return by ad (okrb_ad_funnel) is not shown yet: the view times out when read as the signed-in founder. It appears once the prepared okrb_admin_ad_funnel() RPC is applied.",
    daily: Object.values(daily).sort((a, b) => (a.day < b.day ? -1 : 1)),
    deals: deals.slice(0, 200),
  }, { "set-cookie": gate.setCookies });
}

async function leads(gate, url) {
  const owner = env("OKRB_OWNER_USER_ID");
  const page = env("OKRB_PAGE_ID");
  const r = range(url);
  const state = url.searchParams.get("state") || "";
  const q = (url.searchParams.get("q") || "").trim();
  const boundedInt = (key, fallback, min, max) => {
    const n = Number(url.searchParams.get(key) ?? fallback);
    return Number.isSafeInteger(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  const limit = boundedInt("limit", 60, 1, 200);
  const offset = boundedInt("offset", 0, 0, Number.MAX_SAFE_INTEGER - 200);
  let p = `fb_leads?select=psid,thread_id,name,funnel_state,gate_state,first_message_at,last_message_at,last_inbound_at,last_outbound_at,message_count,is_converted,is_repeat,last_media_at,agreed_price_usd,meet_at,meet_spot&user_id=eq.${owner}&page_id=eq.${page}`;
  if (/^[a-z_]+$/.test(state)) p += `&funnel_state=eq.${state}`;
  if (q) p += `&name=ilike.${encodeURIComponent(`*${q.replace(/[*,()]/g, " ")}*`)}`;
  const rows = await readRecentLeads((path) => rest(gate.token, path), p, r, offset, limit);
  const now = Date.now();
  for (const l of rows) l.window_open = !!l.last_inbound_at && now - Date.parse(l.last_inbound_at) < WINDOW_MS;
  return json(200, { leads: rows }, { "set-cookie": gate.setCookies });
}

/** The lead row for a thread — proves the thread belongs to the owner's OKRB page (RLS + filters). */
async function leadForThread(gate, threadId) {
  const owner = env("OKRB_OWNER_USER_ID");
  const page = env("OKRB_PAGE_ID");
  if (!/^t_\d+$/.test(threadId)) return null;
  const rows = await rest(gate.token, `fb_leads?select=psid,thread_id,name,funnel_state,gate_state,last_inbound_at,is_converted,agreed_price_usd,meet_at,meet_spot,seller_location&user_id=eq.${owner}&page_id=eq.${page}&thread_id=eq.${threadId}&limit=1`);
  return rows[0] || null;
}

const readAvatar = createAvatarLookup((psid) =>
  graph(String(psid), { fields: "profile_pic" }, { signal: AbortSignal.timeout(4000) }));

async function avatar(gate, url) {
  const lead = await leadForThread(gate, url.searchParams.get("id") || "");
  const picture = lead?.psid ? await readAvatar(env("OKRB_PAGE_ID"), lead.psid) : null;
  return json(200, { url: picture }, { "set-cookie": gate.setCookies });
}

function shapeMessage(m, pageId) {
  const atts = (m.attachments?.data || []).map((a) => ({
    type: a.image_data ? "image" : a.video_data ? "video" : a.file_url ? "file" : "other",
    mime: a.mime_type || null,
    name: a.name || null,
    url: a.image_data?.url || a.video_data?.url || a.file_url || null,
    preview: a.image_data?.preview_url || a.video_data?.preview_url || null,
    width: a.image_data?.width || a.video_data?.width || null,
    height: a.image_data?.height || a.video_data?.height || null,
  }));
  if (m.sticker) atts.push({ type: "sticker", url: m.sticker, preview: m.sticker });
  for (const s of m.shares?.data || []) atts.push({ type: "share", url: s.link || null, name: s.name || s.description || null, preview: s.template?.payload?.media_url || null });
  return {
    id: m.id,
    at: m.created_time,
    from_page: m.from?.id === pageId,
    from_name: m.from?.name || null,
    text: m.message || "",
    attachments: atts,
  };
}

function windowFrom(messages) {
  // messages newest-first from Graph; the window is anchored on the newest message FROM the lead.
  const lastIn = messages.find((m) => !m.from_page);
  const at = lastIn ? Date.parse(lastIn.at) : null;
  const open = at != null && Date.now() - at < WINDOW_MS;
  return { last_inbound_at: lastIn?.at || null, open, closes_at: at != null ? new Date(at + WINDOW_MS).toISOString() : null };
}

async function verifyDealMessage(gate, threadId, messageId, cursor) {
  if (!(await leadForThread(gate, threadId))) return null;
  // A scoped, read-only lookup. Store Meta's timestamp, not a browser guess.
  const page = await graph(`${threadId}/messages`, { fields: "id,created_time", limit: "40", after: cursor }, { signal: AbortSignal.timeout(5000) });
  const at = (page.data || []).find((m) => m.id === messageId)?.created_time;
  return Number.isFinite(Date.parse(at)) ? at : null;
}

async function thread(gate, url) {
  const id = url.searchParams.get("id") || "";
  const lead = await leadForThread(gate, id);
  if (!lead) return json(404, { error: "thread_not_found" }, { "set-cookie": gate.setCookies });
  const pageId = env("OKRB_PAGE_ID");
  const d = await graph(`${id}/messages`, {
    fields: "id,created_time,from,message,attachments{id,mime_type,name,image_data,video_data,file_url},sticker,shares{link,name,description,template}",
    limit: "40",
    after: url.searchParams.get("after") || "",
  });
  const messages = (d.data || []).map((m) => shapeMessage(m, pageId));
  // The window needs the newest page; when paging older history, re-read the newest message.
  let win;
  if (url.searchParams.get("after")) {
    const head = await graph(`${id}/messages`, { fields: "id,created_time,from", limit: "25" });
    win = windowFrom((head.data || []).map((m) => shapeMessage(m, pageId)));
  } else {
    win = windowFrom(messages);
  }
  return json(200, {
    lead,
    messages,
    review: await reviewRpc(gate, { p_psid: lead.psid, p_action: "list" }),
    next: d.paging?.next ? d.paging?.cursors?.after || null : null,
    window: win,
  }, { "set-cookie": gate.setCookies });
}

async function reviewRpc(gate, args) {
  const r = await fetch(`${env("SUPABASE_URL")}/rest/v1/rpc/okrb_review_action`, {
    method: "POST", headers: { apikey: env("SUPABASE_ANON_KEY"), Authorization: `Bearer ${gate.token}`, "content-type": "application/json" },
    body: JSON.stringify(args), signal: AbortSignal.timeout(12000),
  });
  const d = await r.json();
  if (!r.ok) throw new Error(d.message || `review ${r.status}`);
  return d;
}

async function reply(gate, req) {
  if (!sameOriginWrite(req)) return json(403, { error: "bad_origin" });
  let body;
  try { body = await req.json(); } catch { return json(400, { error: "bad_json" }); }
  const result = await deliverReply(gate, String(body?.thread_id || ""), String(body?.text || "").trim(), body?.dry_run === true);
  return json(result.status, result.body, { "set-cookie": gate.setCookies });
}

// Shared by manual replies and approved drafts. A thread-level claim serializes both paths.
async function deliverReply(gate, threadId, text, dryRun = false, review = null) {
  const fail = (status, error, extra = {}) => ({ status, body: { ok: false, sent: false, error, ...extra } });
  if (!text || text.length > 2000) return fail(400, "invalid_text");
  const lead = await leadForThread(gate, threadId);
  if (!lead) return fail(404, "thread_not_found");
  const pageId = env("OKRB_PAGE_ID");
  const head = await graph(threadId, { fields: "participants" });
  const recipient = (head.participants?.data || []).find((p) => p.id !== pageId);
  if (!recipient || recipient.id !== lead.psid) return fail(409, "recipient_mismatch");
  const recent = await graph(`${threadId}/messages`, { fields: "id,created_time,from", limit: "25" });
  const messages = (recent.data || []).map((m) => shapeMessage(m, pageId));
  const win = windowFrom(messages);
  if (!win.open) return fail(409, "window_closed", { window: win });
  if (review && messages.some((m) => Date.parse(m.at) > Date.parse(review.created_at))) {
    return fail(409, "thread_changed_refresh");
  }
  if (dryRun) return { status: 200, body: { ok: true, sent: false, dry_run: true, window: win } };
  const claim = review || await reviewRpc(gate, { p_psid: lead.psid, p_action: "manual_claim" });
  let posted = false;
  let finished = false;
  try {
    posted = true;
    const r = await fetch(`${GRAPH}/${pageId}/messages?access_token=${encodeURIComponent(env("OKRB_PAGE_TOKEN"))}`, {
      method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ recipient: { id: recipient.id }, messaging_type: "RESPONSE", message: { text } }),
    });
    const d = await r.json().catch(() => ({}));
    if (d.error) { posted = false; return fail(502, d.error.message || "messenger_rejected"); }
    if (!r.ok || !d.message_id) return fail(502, "delivery_unconfirmed", { uncertain: true });
    if (!review) {
      try {
        await reviewRpc(gate, { p_psid: lead.psid, p_action: "manual_finish", p_token: claim.token, p_message_id: d.message_id });
        finished = true;
      } catch {
        return { status: 200, body: { ok: true, sent: true, message_id: d.message_id, window: win,
          warning: "Sent, but review history could not be updated. Do not resend; this thread is locked for reconciliation." } };
      }
    }
    return { status: 200, body: { ok: true, sent: true, message_id: d.message_id, window: win } };
  } catch {
    return fail(502, "delivery_unconfirmed_do_not_resend", { uncertain: posted });
  } finally {
    // A network failure after POST is ambiguous. Keep the manual claim locked to prevent duplicates.
    if (!review && !finished && !posted) await reviewRpc(gate, { p_psid: lead.psid, p_action: "manual_finish", p_token: claim.token });
  }
}

async function kickQueue(gate, req, lead, draft) {
  const r = await fetch(new URL("/.netlify/functions/send-reviewed-background", req.url), {
    method: "POST", headers: { "content-type": "application/json", "x-okrb-admin": "1",
      Origin: new URL(req.url).origin, Cookie: `${AT}=${encodeURIComponent(gate.token)}` },
    body: JSON.stringify({ psid: lead.psid, id: draft.id }), signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) throw new Error("queue_worker_unavailable");
}

async function reviewAction(gate, req) {
  if (!sameOriginWrite(req)) return json(403, { error: "bad_origin" });
  let body;
  try { body = await req.json(); } catch { return json(400, { error: "bad_json" }); }
  if (!["edit", "pause", "approve", "decline", "coach", "resume"].includes(body.action)) return json(400, { error: "invalid_action" });
  const lead = await leadForThread(gate, String(body.thread_id || ""));
  if (!lead) return json(404, { error: "thread_not_found" });
  const list = await reviewRpc(gate, { p_psid: lead.psid, p_action: "list" });
  const draft = list.drafts.find((d) => String(d.id) === String(body.id));
  if (!draft) return json(404, { error: "draft_not_found" });
  let context = null;
  if (body.action === "coach") {
    // Fetch the anchored history on the server; never trust browser-supplied thread content.
    const messages = [];
    let after = "";
    for (let n = 0; n < 25; n++) {
      const d = await graph(`${lead.thread_id}/messages`, {
        fields: "id,created_time,from,message,attachments{id,mime_type,name,image_data,video_data,file_url},sticker,shares{link,name,description,template}",
        limit: "40", after,
      });
      messages.push(...(d.data || []).map((m) => shapeMessage(m, env("OKRB_PAGE_ID")))
        .filter((m) => Date.parse(m.at) <= Date.parse(draft.created_at)));
      if (!d.paging?.next) break;
      after = d.paging?.cursors?.after;
      if (!after || n === 24) return json(422, { error: "thread_history_too_long_to_capture" });
    }
    context = { lead, proposal: draft, messages: messages.reverse(), anchored_at: draft.created_at };
  }
  let result;
  try {
    result = body.action === "resume" ? draft : await reviewRpc(gate, {
      p_psid: lead.psid, p_action: body.action, p_id: draft.id, p_version: body.version,
      p_text: body.text ?? null, p_context: context, p_scope: body.scope || "general",
    });
  } catch (e) { return json(409, { error: e.message }); }
  if (["approve", "resume"].includes(body.action) && result.status === "queued") {
    try { await kickQueue(gate, req, lead, result); }
    catch { return json(503, { error: "Saved in queue, but sender did not start. Use Resume sending.", queued: true }); }
  }
  return json(200, { ok: true, result }, { "set-cookie": gate.setCookies });
}

async function sendReviewed(gate, psid, id) {
  // Each background invocation waits for the durable due time, including retry invocations.
  const list = await reviewRpc(gate, { p_psid: psid, p_action: "list" });
  const queued = list.drafts.find((d) => String(d.id) === String(id) && d.status === "queued");
  if (!queued) return;
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, Date.parse(queued.send_after) - Date.now()) + 100));
  const draft = await reviewRpc(gate, { p_psid: psid, p_id: id, p_action: "claim" });
  if (!draft) return;
  let outcome;
  try { outcome = await deliverReply(gate, draft.thread_id, draft.text, false, draft); }
  catch { outcome = { body: { error: "Could not check the conversation; nothing sent." } }; }
  await reviewRpc(gate, { p_psid: psid, p_id: id, p_action: "finish", p_token: draft.token,
    p_scope: outcome.body.sent ? "sent" : outcome.body.uncertain ? "uncertain" : outcome.body.error === "thread_changed_refresh" ? "declined" : "failed",
    p_message_id: outcome.body.message_id || null, p_text: outcome.body.error || "Approved reply sent." });
}

async function sweeper(gate) {
  const owner = env("OKRB_OWNER_USER_ID");
  const page = env("OKRB_PAGE_ID");
  const [settings, drafts, court, deals, nudges] = await Promise.all([
    restSafe(gate.token, `okrb_funnel_settings?select=kill_switch,global_rung,daily_send_cap,live_since,updated_at&id=eq.true`),
    restSafe(gate.token, `fb_lead_messages?select=id,psid,text,shortcut_code,gate,mode,status,sent_by,funnel_state_at,created_at&user_id=eq.${owner}&page_id=eq.${page}&order=created_at.desc&limit=60`),
    restSafe(gate.token, `fb_leads?select=psid,thread_id,name,gate_state,funnel_state,last_inbound_at,court_seen_at,court_dismissed_at&user_id=eq.${owner}&page_id=eq.${page}&gate_state=neq.none&order=last_inbound_at.desc.nullslast&limit=100`),
    restSafe(gate.token, `okrb_deals?select=deal_date,lead_name,price_usd,items_desc,location_text,round_trip_miles,extract_confidence,notes,created_at&user_id=eq.${owner}&deleted_at=is.null&order=created_at.desc&limit=20`),
    restSafe(gate.token, `fb_leads?select=psid,thread_id,name,next_nudge_at,last_nudge_at,nudge_reason&user_id=eq.${owner}&page_id=eq.${page}&last_nudge_at=not.is.null&order=last_nudge_at.desc&limit=20`),
  ]);
  // Psid → name for the outcome log.
  const names = {};
  const psids = [...new Set(drafts.rows.map((d) => d.psid))].slice(0, 60);
  if (psids.length) {
    const n = await restSafe(gate.token, `fb_leads?select=psid,name,thread_id&user_id=eq.${owner}&page_id=eq.${page}&psid=in.(${psids.join(",")})`);
    for (const x of n.rows) names[x.psid] = { name: x.name, thread_id: x.thread_id };
  }
  let snapshot = null;
  try {
    snapshot = await getStore("okrb-admin").get("sweeper-snapshot", { type: "json" });
  } catch (e) {
    snapshot = { error: String(e.message || e) };
  }
  return json(200, {
    settings: settings.rows[0] || null,
    outcomes: drafts.rows.map((d) => ({ ...d, lead: names[d.psid] || null })),
    court: court.rows,
    deals: deals.rows,
    nudges: nudges.rows,
    snapshot,
    errors: Object.fromEntries(Object.entries({ okrb_funnel_settings: settings, fb_lead_messages: drafts, court, okrb_deals: deals, nudges }).filter(([, q]) => q.error).map(([k, q]) => [k, q.error])),
  }, { "set-cookie": gate.setCookies });
}

async function sweeperPush(req) {
  const secret = env("SWEEPER_PUSH_SECRET");
  const given = req.headers.get("x-okrb-push-secret") || "";
  if (!secret || given.length !== secret.length) return json(401, { error: "unauthorized" });
  let diff = 0;
  for (let i = 0; i < secret.length; i++) diff |= secret.charCodeAt(i) ^ given.charCodeAt(i);
  if (diff !== 0) return json(401, { error: "unauthorized" });
  const text = await req.text();
  if (text.length > 900_000) return json(413, { error: "too_large" });
  let body;
  try { body = JSON.parse(text); } catch { return json(400, { error: "bad_json" }); }
  body.received_at = new Date().toISOString();
  await getStore("okrb-admin").setJSON("sweeper-snapshot", body);
  return json(200, { ok: true });
}

export default async (req) => {
  const url = new URL(req.url);
  const route = url.pathname.replace(/^\/api\/?/, "").replace(/\/$/, "");
  try {
    if (route === "login" && req.method === "POST") return await login(req);
    if (route === "logout" && req.method === "POST") return await logout(req);
    if (route === "sweeper-push" && req.method === "POST") return await sweeperPush(req);

    // Everything below is owner-only.
    const gate = await requireOwner(req);
    if (gate instanceof Response) return gate;

    if (route === "me" && req.method === "GET") {
      return json(200, { id: gate.user.id, email: gate.user.email || null }, { "set-cookie": gate.setCookies });
    }
    if (route === "funnel") return await funnelRoute(req, gate, { env, rest, json, sameOriginWrite });
    if (route === "insights" && req.method === "GET") return await insights(gate, url);
    if (route === "leads" && req.method === "GET") return await leads(gate, url);
    if (route === "thread" && req.method === "GET") return await thread(gate, url);
    if (route === "avatar" && req.method === "GET") return await avatar(gate, url);
    if (route === "inbox-deals") return await inboxDealsRoute(req, gate, { env, json, sameOriginWrite, verifyMessage: verifyDealMessage });
    if (route === "reply" && req.method === "POST") return await reply(gate, req);
    if (route === "reviews" && req.method === "GET") {
      const lead = await leadForThread(gate, url.searchParams.get("id") || "");
      if (!lead) return json(404, { error: "thread_not_found" });
      return json(200, await reviewRpc(gate, { p_psid: lead.psid, p_action: "list" }), { "set-cookie": gate.setCookies });
    }
    if (route === "review" && req.method === "POST") return await reviewAction(gate, req);
    if (route === "sweeper" && req.method === "GET") return await sweeper(gate);
    return json(404, { error: "not_found" }, { "set-cookie": gate.setCookies });
  } catch (e) {
    console.error("okrb-admin api error", route, e);
    return json(500, { error: "server_error", detail: String(e?.message || e).slice(0, 300) });
  }
};

export const config = { path: "/api/*" };

export { requireOwner, sameOriginWrite, sendReviewed };
