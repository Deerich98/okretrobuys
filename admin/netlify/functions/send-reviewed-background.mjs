// An approved reply survives navigation. Duplicate invocations cannot claim the same draft twice.
import { requireOwner, sameOriginWrite, sendReviewed } from './api.mjs';
export default async (req) => {
  if (req.method !== 'POST' || !sameOriginWrite(req)) return;
  const gate = await requireOwner(req);
  if (gate instanceof Response) return;
  const body = await req.json();
  if (!/^\d+$/.test(String(body.psid)) || !/^\d+$/.test(String(body.id))) return;
  await sendReviewed(gate, String(body.psid), body.id);
};
export const config = { background: true };
