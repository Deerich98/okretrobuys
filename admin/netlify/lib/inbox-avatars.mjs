// Only return a Meta CDN image URL. Never return a Page token or proxy an
// arbitrary link, and do not save profile images in the database.
export function safeAvatarUrl(value) {
  try {
    const url = new URL(value);
    const metaCdn = ["fbcdn.net", "fbsbx.com"]
      .some((domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`));
    if (!metaCdn || url.protocol !== "https:" || url.username || url.password || url.port) return null;
    if ([...url.searchParams.keys()].some((k) => /token|secret|authorization/i.test(k))) return null;
    return url.href;
  } catch { return null; }
}

export function createAvatarLookup(readProfile, { now = Date.now, maxEntries = 300 } = {}) {
  const cache = new Map(), pending = new Map();
  let inFlight = 0;
  return async (pageId, psid) => {
    if (!/^\d+$/.test(String(pageId)) || !/^\d+$/.test(String(psid))) return null;
    const key = `${pageId}:${psid}`;
    const hit = cache.get(key);
    if (hit && hit.until > now()) return hit.url;
    if (pending.has(key)) return pending.get(key);
    // Prefer initials over a burst of profile reads while scrolling quickly.
    if (inFlight >= 6) return null;
    inFlight++;
    const result = Promise.resolve().then(() => readProfile(psid))
      .then((profile) => safeAvatarUrl(profile?.profile_pic), () => null)
      .then((url) => {
        cache.delete(key);
        cache.set(key, { url, until: now() + (url ? 20 * 60_000 : 8 * 60_000) });
        if (cache.size > maxEntries) cache.delete(cache.keys().next().value);
        return url;
      })
      .finally(() => { inFlight--; pending.delete(key); });
    pending.set(key, result);
    return result;
  };
}
