-- Run on a disposable PostgreSQL database; no network or sender.
create schema auth;
create role anon;
create role authenticated;
create role service_role;
create function auth.uid() returns uuid language sql as $$select current_setting('request.jwt.claim.sub',true)::uuid$$;
create table fb_leads(psid text,page_id text,user_id uuid,thread_id text,last_outbound_at timestamptz);
create table fb_lead_messages(id bigint primary key, psid text,page_id text,user_id uuid,text text,created_at timestamptz,mode text,status text,gate text,shortcut_code text,message_id text);
\ir ../supabase/20261213_shadow_reviews.sql
\ir ../supabase/20261217_coach_live_okrb_replies.sql
insert into fb_leads values('fixture','100539118691981','1132d110-220b-46e8-98a4-fcc78268c71a','fixture-conversation',now());
insert into fb_lead_messages
select id, 'fixture', '100539118691981','1132d110-220b-46e8-98a4-fcc78268c71a', 'Sample auto reply',now(),
 case when id=4 then 'shadow' else 'live' end,
 case when id=4 then 'logged' when id=3 then 'skipped' else 'sent' end,
 case when id=5 then 'internal' end,
 case when id=6 then 'COACH' end,
 case when id<>2 then 'fixture-'||id end
from generate_series(1,6) id;
select set_config('request.jwt.claim.sub','1132d110-220b-46e8-98a4-fcc78268c71a',false);
do $$
declare r jsonb; refused bool:=false;
begin
  r:=okrb_review_action('fixture','list');
  if jsonb_array_length(r->'drafts')<>2 or not exists(select 1 from okrb_reply_reviews where id=1 and status='sent' and detail='Automatic reply' and message_id='fixture-1') then
    raise exception 'Only acknowledged live auto replies and ordinary shadow drafts should be visible';
  end if;
  if not exists(select 1 from okrb_reply_reviews where id=4 and status='pending') then raise exception 'shadow status changed'; end if;
  begin perform okrb_review_action('fixture','approve',1,1);
  exception when others then refused:=SQLERRM='draft_already_resolved'; end;
  if not refused then raise exception 'sent auto reply became approvable'; end if;
  if okrb_review_action('fixture','claim',1) <> 'null'::jsonb then raise exception 'sent auto reply became claimable'; end if;
  perform okrb_review_action('fixture','coach',1,null,'Sample guidance','{"messages":[]}'::jsonb,'general');
  if not exists(select 1 from okrb_reply_coaching where review_id=1 and instruction='Sample guidance' and scope='general') then
    raise exception 'general guidance did not persist';
  end if;
  if has_table_privilege('authenticated','public.okrb_reply_coaching','select') or not has_table_privilege('service_role','public.okrb_reply_coaching','select') then
    raise exception 'coaching privacy changed';
  end if;
  raise notice 'PASS: exact automatic sent anchor, private saved guidance, no repeat send, shadow untouched';
end $$;
