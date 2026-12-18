// The lead webhook and reply path update their own timestamps. The old
// historical-import timestamp can lag either without a message being missing.
export const activityFields = ["last_message_at", "last_inbound_at", "last_outbound_at"];
const epoch = (value) => { const parsed = Date.parse(value); return Number.isFinite(parsed) ? parsed : -Infinity; };
const compareId = (a, b) => a < b ? -1 : a > b ? 1 : 0;

export async function readRecentLeads(read, base, { fromTs, toTs }, offset, limit) {
  const count = offset + limit;
  if (!count || !limit) return [];
  // Exclude rows whose newest activity is outside a historical end date.
  const endFilters = `and=(${activityFields.map((f) => `or(${f}.is.null,${f}.lte.${toTs})`).join(",")})`;
  const browse = async (field) => {
    const rows = [];
    // Any top-N lead must be top-N in at least one timestamp sort. Read
    // those three bounded lists rather than scanning all leads or calling Meta.
    while (rows.length < count) {
      const size = Math.min(200, count - rows.length);
      const page = await read(`${base}&${endFilters}&${field}=gte.${fromTs}&order=${field}.desc.nullslast,psid.asc&limit=${size}&offset=${rows.length}`);
      rows.push(...page);
      if (page.length < size) break;
    }
    return rows;
  };
  const data = (await Promise.all(activityFields.map(browse))).flat();
  const leads = new Map();
  for (const row of data) {
    const latest = Math.max(...activityFields.map((f) => epoch(row[f])));
    if (latest < epoch(fromTs) || latest > epoch(toTs) || !Number.isFinite(latest)) continue;
    const current = leads.get(row.psid);
    if (!current || latest > current.latest) leads.set(row.psid, { row, latest });
  }
  return [...leads.values()]
    .sort((a, b) => b.latest - a.latest || compareId(a.row.psid, b.row.psid))
    .slice(offset, count)
    .map(({ row, latest }) => ({ ...row, last_message_at: new Date(latest).toISOString() }));
}
