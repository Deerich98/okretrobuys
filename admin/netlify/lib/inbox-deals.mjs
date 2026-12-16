const statuses = new Set(["negotiating", "scheduled", "completed", "declined", "cancelled"]);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export async function inboxDealsRoute(req, gate, { env, json, sameOriginWrite, verifyMessage }) {
  const respond = (status, body) => json(status, body, { "set-cookie": gate.setCookies });
  if (!["GET", "POST"].includes(req.method)) return respond(405, { error: "method_not_allowed" });
  if (req.method === "POST" && !sameOriginWrite(req)) return respond(403, { error: "bad_origin" });
  const args = { p_page_id: env("OKRB_PAGE_ID"), p_thread_id: new URL(req.url).searchParams.get("id") || "", p_action: "list" };
  if (!/^t_\d+$/.test(args.p_thread_id)) return respond(400, { error: "invalid_thread" });
  if (req.method === "POST") {
    let body;
    try { body = await req.json(); } catch { return respond(400, { error: "bad_json" }); }
    if (!body) return respond(400, { error: "invalid_action" });
    const link = body.action === "link_message" || body.action === "link_logged";
    if (!link && !statuses.has(body.status)) return respond(400, { error: "invalid_status" });
    if (!link) args.p_status = body.status;
    args.p_action = body.action;
    if (body.action === "create") {
      const label = typeof body.label === "string" ? body.label.trim() : "";
      const date = typeof body.date === "string" ? body.date : "";
      const day = Date.parse(date);
      if (!label || label.length > 100 || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
          !Number.isFinite(day) || new Date(day).toISOString().slice(0,10) !== date) {
        return respond(400, { error: "invalid_deal" });
      }
      args.p_label = label;
      args.p_deal_date = date;
      const amount = String(body.amount ?? "").trim();
      const location = String(body.location ?? "").trim();
      if ((amount && !/^\d{1,10}(?:\.\d{1,2})?$/.test(amount)) || location.length > 200) return respond(400, { error: "invalid_deal" });
      args.p_amount = amount ? Number(amount) : null;
      args.p_location = location || null;
    } else if (body.action === "update" || body.action === "track_logged" || link) {
      if (!uuid.test(String(body.id || ""))) return respond(400, { error: "invalid_deal" });
      args.p_id = body.id;
      if (body.action === "update" || body.action === "link_message") {
        if (typeof body.changed_at !== "string" || !Number.isFinite(Date.parse(body.changed_at))) return respond(400, { error: "invalid_deal" });
        args.p_changed_at = body.changed_at;
      }
      if (link) {
        const id = String(body.message_id || ""), after = String(body.after || "");
        if (!/^[A-Za-z0-9_.:=/-]{1,512}$/.test(id) || after.length > 2048) return respond(400, { error: "invalid_message" });
        const at = await verifyMessage(gate, args.p_thread_id, id, after);
        if (!at) return respond(404, { error: "message_not_found" });
        args.p_message_id = id;
        args.p_message_at = at;
      }
    } else return respond(400, { error: "invalid_action" });
  }
  const result = await fetch(`${env("SUPABASE_URL")}/rest/v1/rpc/okrb_inbox_deal_action_v2`, {
    method: "POST",
    headers: { apikey: env("SUPABASE_ANON_KEY"), Authorization: `Bearer ${gate.token}`, "content-type": "application/json" },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(7000),
  });
  if (!result.ok) return respond(503, {error: "deals_unavailable"});
  const data = await result.json();
  return respond(data.error === "not_found" ? 404 : data.error === "deal_changed" ? 409 : data.error ? 400 : 200, data);
}
