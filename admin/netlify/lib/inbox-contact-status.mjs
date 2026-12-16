const options = new Set(["started", "awaiting_photos", "awaiting_price", "negotiating", "secured", "scheduled", "completed", "throwaway", "ghosted"]);

export async function attachContactStatuses(gate, leads, { env, restSafe }) {
  const ids = [...new Set(leads.map(lead => lead.psid).filter(id => /^\d{1,30}$/.test(id || "")))];
  if (!ids.length) return;
  const result = await restSafe(gate.token, "okrb_inbox_contact_status?select=psid,status,changed_at"
    + `&user_id=eq.${encodeURIComponent(gate.user.id)}&page_id=eq.${encodeURIComponent(env("OKRB_PAGE_ID"))}&psid=in.(${ids.join(",")})`);
  // An absent migration or temporary read failure must not hide the inbox or
  // pretend there is no saved override when editing.
  if (result.error) return;
  const lookup = new Map(result.rows.map(row => [String(row.psid), row]));
  for (const lead of leads) {
    const row = lookup.get(String(lead.psid));
    lead.contact_status_override = row ? { status: row.status, changed_at: row.changed_at } : null;
  }
}

export async function inboxContactStatusRoute(req, gate, { env, json, sameOriginWrite, fetchImpl = fetch }) {
  const reply = (code, body) => json(code, body, { "set-cookie": gate.setCookies });
  if (req.method !== "POST") return reply(405, { error: "method_not_allowed" });
  if (!sameOriginWrite(req)) return reply(403, { error: "bad_origin" });
  const thread = new URL(req.url).searchParams.get("id");
  if (!/^t_\d{1,30}$/.test(thread || "")) return reply(400, { error: "invalid_thread" });
  let body;
  try { body = await req.json(); } catch { return reply(400, { error: "bad_json" }); }
  if (!body || Object.keys(body).some(key => key !== "status" && key !== "changed_at")
    || !(body.status === null || options.has(body.status))
    || !(body.changed_at === null || (typeof body.changed_at === "string" && Number.isFinite(Date.parse(body.changed_at)))))
    return reply(400, { error: "invalid_status" });
  const response = await fetchImpl(`${env("SUPABASE_URL")}/rest/v1/rpc/okrb_set_inbox_contact_status`, {
    method: "POST",
    headers: { apikey: env("SUPABASE_ANON_KEY"), Authorization: `Bearer ${gate.token}`, "content-type": "application/json" },
    body: JSON.stringify({ p_page_id: env("OKRB_PAGE_ID"), p_thread_id: thread, p_status: body.status, p_expected_changed_at: body.changed_at }),
    signal: AbortSignal.timeout(7000),
  });
  if (!response.ok) return reply(503, { error: "status_unavailable" });
  const result = await response.json();
  const code = { not_found: 404, invalid_status: 400, status_changed: 409, not_allowed: 403 }[result.error];
  return reply(result.error ? code || 503 : 200, result);
}
