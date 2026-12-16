import { env, json, requireOwner, restSafe, sameOriginWrite } from "./api.mjs";
import { attachContactStatuses, inboxContactStatusRoute } from "../lib/inbox-contact-status.mjs";

export default async function handleInboxContactStatus(req) {
  const gate = await requireOwner(req);
  if (gate instanceof Response) {
    gate.headers.set("x-okrb-status-handler", "v1");
    return gate;
  }
  const respond = (code, body, headers = {}) => json(code, body, { ...headers, "x-okrb-status-handler": "v1" });
  if (new URL(req.url).searchParams.get("action") !== "read")
    return inboxContactStatusRoute(req, gate, { env, json: respond, sameOriginWrite });

  const send = (code, body) => respond(code, body, { "set-cookie": gate.setCookies });
  if (req.method !== "POST") return send(405, { error: "method_not_allowed" });
  if (!sameOriginWrite(req)) return send(403, { error: "bad_origin" });
  let input;
  try { input = await req.json(); } catch { return send(400, { error: "bad_json" }); }
  const ids = input?.ids;
  if (!Array.isArray(ids) || ids.length > 200 || ids.some(id => typeof id !== "string" || !/^\d{1,30}$/.test(id)))
    return send(400, { error: "invalid_contact" });
  const leads = [...new Set(ids)].map(psid => ({ psid }));
  await attachContactStatuses(gate, leads, { env, restSafe });
  if (leads.some(lead => lead.contact_status_override === undefined)) return send(503, { error: "status_unavailable" });
  return send(200, { statuses: Object.fromEntries(leads.map(lead => [lead.psid, lead.contact_status_override])) });
}
