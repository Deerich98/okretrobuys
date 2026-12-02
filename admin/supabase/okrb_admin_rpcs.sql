-- PREPARED ONLY — NOT APPLIED. Gate for the founder / backend release (night run 2026-12-02, [nr:5bcdf949]).
--
-- Why: admin.okretrobuys.com reads OKRB data with the founder's own JWT so row-level security decides
-- what comes back. The okrb_ad_funnel view is security_invoker; read as `authenticated` it evaluates
-- every RLS policy (entitlement + admin view-as functions) per row of fb_leads, bundle_buckets,
-- bundle_bucket_items and catalog_universal, and it hits the role's 2-minute statement_timeout
-- (measured 2026-12-02: HTTP 500 after 120.4 s). The same view as a definer returns at once.
--
-- What: one read-only SECURITY DEFINER function that answers ONLY for ms-main and returns ONLY
-- ms-main's rows. The admin API already calls it (GET /rest/v1/rpc/okrb_admin_ad_funnel); until it
-- exists the dashboard shows "Ad return by ad" as a gap.
--
-- Additive: no table, policy or existing function changes. Rollback: DROP FUNCTION below.

create or replace function public.okrb_admin_ad_funnel()
returns setof public.okrb_ad_funnel
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is distinct from '1132d110-220b-46e8-98a4-fcc78268c71a'::uuid then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query
    select * from public.okrb_ad_funnel f
     where f.user_id = '1132d110-220b-46e8-98a4-fcc78268c71a'::uuid
     order by f.spend desc nulls last;
end;
$$;

revoke all on function public.okrb_admin_ad_funnel() from public, anon;
grant execute on function public.okrb_admin_ad_funnel() to authenticated;

-- Rollback:
--   drop function if exists public.okrb_admin_ad_funnel();
