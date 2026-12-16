-- Run only in an isolated local PostgreSQL database with synthetic prerequisites.
begin;
create role anon;
create role authenticated;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant usage on schema auth to authenticated;
create table public.fb_leads(user_id uuid, page_id text, thread_id text, psid text, funnel_state text);
insert into public.fb_leads values
  ('00000000-0000-4000-8000-000000000001','page-a','t_1','123','negotiating'),
  ('00000000-0000-4000-8000-000000000001','page-b','t_2','123','completed'),
  ('00000000-0000-4000-8000-000000000002','page-a','t_3','321','scheduled');
commit;
\ir ../supabase/20261216_inbox_contact_status.sql
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000001', true);
do $$
declare response jsonb;
begin
  if public.okrb_set_inbox_contact_status('page-a','t_3','ghosted',null)->>'error' is distinct from 'not_found' then raise exception 'cross-owner allowed'; end if;
  if public.okrb_set_inbox_contact_status('page-b','t_1','ghosted',null)->>'error' is distinct from 'not_found' then raise exception 'cross-page allowed'; end if;
  if public.okrb_set_inbox_contact_status('page-a','t_1','invalid',null)->>'error' is distinct from 'invalid_status' then raise exception 'invalid status allowed'; end if;
  response := public.okrb_set_inbox_contact_status('page-a','t_1','ghosted',null);
  if response->>'status' is distinct from 'ghosted' then raise exception 'save failed'; end if;
  if public.okrb_set_inbox_contact_status('page-a','t_1','completed',null)->>'error' is distinct from 'status_changed' then raise exception 'stale write allowed'; end if;
  if (select count(*) from public.okrb_inbox_contact_status where page_id='page-a' and status='ghosted') <> 1 then raise exception 'saved label missing'; end if;
  perform set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000002', true);
  if exists(select 1 from public.okrb_inbox_contact_status) then raise exception 'cross-owner read allowed'; end if;
  perform set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000001', true);
  perform public.okrb_set_inbox_contact_status('page-a','t_1',null,(response->>'changed_at')::timestamptz);
  if exists(select 1 from public.okrb_inbox_contact_status) then raise exception 'clear failed'; end if;
end $$;
reset role;
do $$ begin
  if (select funnel_state from public.fb_leads where thread_id='t_1') is distinct from 'negotiating' then raise exception 'classifier row changed'; end if;
end $$;
rollback;
