# admin.okretrobuys.com — OK Retro Buys private admin

Private dashboard for Oklahoma Retro Buys: **Insights** (leads, conversations, ad spend, pickups, buy cost,
conversion — each figure labelled with its source, gaps shown as gaps), **Inbox** (the Page's Messenger
threads with photos; reply inside Meta's 24-hour window) and **Sweeper** (composer settings, outcomes,
court list, nudges, deal sweep, loop status and log tails from the Mac).

**Leads & Funnel** is a dedicated `#funnel` page opened by one button under Insights, with no additional
sidebar item. It replaces FlipPress's ms-main-only Leads section: funnel counts, 30-day ad performance,
follow-ups, searchable leads, latest drafts, starred deals and bundle links, global/per-lead autonomy
and live-sending controls. `/api/funnel` uses the same owner session gate, JWT and RLS as the other routes;
POST additionally checks the write origin/header, scopes leads to the OKRB page and verifies bucket ownership.
Existing data and automation settings remain in place. Opening the page does not change any settings.

This folder is **not** part of the public GitHub Pages site. It is deployed separately to the Netlify site
`okrb-admin` (account `rdemitryus`, site id `8b974f91-ceb9-484e-9c2d-434b3a364cbc`), custom domain
`admin.okretrobuys.com` (Cloudflare CNAME → `okrb-admin.netlify.app`, DNS-only; Let's Encrypt cert, HTTPS forced).
If the public site ever serves `/admin/public/`, the page redirects to the admin host; it holds no secrets.

## Security model
- **Sign-in:** the founder's FlipPress ms-main username/email + password, sent server-side to FlipPress's own
  `sign-in-with-username` edge function. Nothing stores the password. The session is two HttpOnly, Secure,
  SameSite=Strict cookies (`__Host-okrb_at`, `__Host-okrb_rt`).
- **Every data/reply route** (`/api/me|insights|leads|thread|reply|sweeper`) resolves the session through
  GoTrue `/auth/v1/user` and requires the ms-main user id; any other account gets 403 **and its session is
  revoked**. Writes also require the `x-okrb-admin` header and a same-origin `Origin`.
- **Database reads use the founder's own JWT** via PostgREST, so FlipPress row-level security applies. The
  host never holds the Supabase service-role key.
- **Messenger** uses the OK Retro Buys Page token (host env). Replies are `messaging_type: RESPONSE` only,
  after re-reading the live thread: the recipient must match the lead's PSID and the person's last message
  must be under 24 hours old.
- `/api/sweeper-push` is write-only, guarded by a shared secret; it stores the Mac's snapshot in Netlify Blobs.

## Host environment (Netlify site env — never in git)
`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `OKRB_OWNER_USER_ID`, `OKRB_PAGE_ID`, `OKRB_PAGE_TOKEN`,
`SWEEPER_PUSH_SECRET` (same value as HQ `.env` `OKRB_ADMIN_PUSH_SECRET`).
The Page token is a copy of `social_accounts_meta.page_access_token` (OKRB page); it records an expiry of
2027-01-12. Re-copy it after `meta-token-refresh` rotates it, or apply a server-side read (see gates).

## Deploy
```sh
cd ~/Documents/GitHub/okretrobuys/admin && npm install
NETLIFY_AUTH_TOKEN=… ~/Documents/GitHub/flip-press-hq/tools/web-deploy-ready/.cli/node_modules/.bin/netlify \
  deploy --prod --no-build --dir public --functions netlify/functions --site 8b974f91-ceb9-484e-9c2d-434b3a364cbc
```

## Sweeper snapshot (loop status + logs)
The OKRB loops and their logs live on the Mac. `node tools/push-sweeper-status.mjs` pushes one read-only
snapshot (tmux/process status, `LIVE_MODE`, last 40 log lines per file, token-shaped strings redacted).
`--dry` prints it without sending. It is not scheduled yet (see gates).

## Prepared, not applied
`supabase/okrb_admin_rpcs.sql` — `okrb_admin_ad_funnel()`, an ms-main-only definer read of the
`okrb_ad_funnel` view (the view times out under the founder's RLS). The API already calls it; until it is
applied the "Ad return, all time" card shows a gap.
