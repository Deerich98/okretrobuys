-- OKRB Inbox review history + founder coaching. Additive; runtime mode switches are untouched.
begin;
create table if not exists public.okrb_reply_reviews (
  id bigint primary key references public.fb_lead_messages(id),
  psid text not null,
  thread_id text not null,
  original_text text not null,
  text text not null,
  created_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','queued','sending','sent','declined','failed','uncertain')),
  version integer not null default 1,
  send_after timestamptz,
  message_id text,
  detail text,
  updated_at timestamptz not null default now()
);
create table if not exists public.okrb_reply_thread_locks (
  psid text primary key,
  token uuid,
  started_at timestamptz
);
create table if not exists public.okrb_reply_coaching (
  id bigint generated always as identity primary key,
  review_id bigint not null references public.okrb_reply_reviews(id),
  psid text not null,
  scope text not null check (scope in ('answer','general')),
  instruction text not null check (length(instruction) between 1 and 8000),
  context jsonb not null,
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists okrb_reply_reviews_thread_idx on public.okrb_reply_reviews(psid, created_at);
create index if not exists okrb_reply_coaching_order_idx on public.okrb_reply_coaching(created_at, id);
alter table public.okrb_reply_reviews enable row level security;
alter table public.okrb_reply_thread_locks enable row level security;
alter table public.okrb_reply_coaching enable row level security;
-- No direct user writes: all transitions go through the owner-only RPC below.
revoke all on public.okrb_reply_reviews, public.okrb_reply_thread_locks, public.okrb_reply_coaching from public, anon, authenticated;
grant select on public.okrb_reply_coaching to service_role;

create or replace function public.okrb_review_action(
  p_psid text, p_action text, p_id bigint default null, p_version integer default null,
  p_text text default null, p_context jsonb default null, p_scope text default 'general',
  p_token uuid default null, p_message_id text default null
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  lead public.fb_leads%rowtype;
  draft public.okrb_reply_reviews%rowtype;
  lockrow public.okrb_reply_thread_locks%rowtype;
  claim_token uuid;
  result jsonb;
begin
  if auth.uid() is distinct from '1132d110-220b-46e8-98a4-fcc78268c71a'::uuid then
    raise exception 'forbidden' using errcode='42501';
  end if;
  select * into lead from public.fb_leads where psid=p_psid and page_id='100539118691981'
    and user_id='1132d110-220b-46e8-98a4-fcc78268c71a'::uuid limit 1;
  if not found or lead.thread_id is null then raise exception 'thread_not_found'; end if;
  insert into public.okrb_reply_thread_locks(psid) values(p_psid) on conflict do nothing;
  select * into lockrow from public.okrb_reply_thread_locks where psid=p_psid for update;

  -- Preserve every customer-facing shadow draft; internal gate summaries are never sendable.
  insert into public.okrb_reply_reviews(id, psid, thread_id, original_text, text, created_at, status, detail)
    select m.id,m.psid,lead.thread_id,m.text,m.text,m.created_at,
      case when lead.last_outbound_at > m.created_at then 'declined' else 'pending' end,
      case when lead.last_outbound_at > m.created_at then 'A later Page reply superseded this proposal.' end
    from public.fb_lead_messages m where m.psid=p_psid and m.page_id=lead.page_id and m.user_id=lead.user_id
      and m.mode='shadow' and m.status='logged' and m.gate is null and nullif(trim(m.text),'') is not null
      and coalesce(m.shortcut_code,'') <> 'COACH'
    on conflict do nothing;

  if p_action='list' then
    -- Includes manual Page replies sent outside this admin, as observed by the existing webhook.
    update public.okrb_reply_reviews set status='declined', detail='A later Page reply superseded this proposal.',
      version=version+1,updated_at=now() where psid=p_psid and status in ('pending','queued')
      and created_at < lead.last_outbound_at;
    return jsonb_build_object('drafts',coalesce((select jsonb_agg(to_jsonb(r) order by r.created_at,r.id)
      from public.okrb_reply_reviews r where r.psid=p_psid),'[]'::jsonb),
      'coaching',coalesce((select jsonb_agg(to_jsonb(c) order by c.created_at,c.id)
      from public.okrb_reply_coaching c where c.psid=p_psid),'[]'::jsonb), 'sending',lockrow.token is not null);
  end if;

  if p_action='manual_claim' then
    if lockrow.token is not null then raise exception 'send_in_progress'; end if;
    claim_token := gen_random_uuid();
    update public.okrb_reply_thread_locks set token=claim_token,started_at=clock_timestamp() where psid=p_psid;
    return jsonb_build_object('token',claim_token);
  end if;
  if p_action='manual_finish' then
    if lockrow.token is distinct from p_token or p_token is null then raise exception 'invalid_claim'; end if;
    if p_message_id is not null then
      update public.okrb_reply_reviews set status='declined',detail='You sent a manual reply.',version=version+1,updated_at=now()
        where psid=p_psid and status in ('pending','queued') and created_at<=lockrow.started_at;
    end if;
    update public.okrb_reply_thread_locks set token=null,started_at=null where psid=p_psid;
    return '{"ok":true}'::jsonb;
  end if;

  select * into draft from public.okrb_reply_reviews where id=p_id and psid=p_psid for update;
  if not found then raise exception 'draft_not_found'; end if;
  if p_action='finish' then
    if lockrow.token is distinct from p_token or p_token is null or draft.status<>'sending' then raise exception 'invalid_claim'; end if;
    if p_scope not in ('sent','failed','uncertain','declined') then raise exception 'invalid_outcome'; end if;
    update public.okrb_reply_reviews set status=p_scope,message_id=p_message_id,detail=p_text,version=version+1,updated_at=now() where id=p_id;
    if p_scope='sent' then
      update public.okrb_reply_reviews set status='declined',detail='Another approved reply was sent.',version=version+1,updated_at=now()
        where psid=p_psid and id<>p_id and status in ('pending','queued') and created_at<=lockrow.started_at;
    end if;
    update public.okrb_reply_thread_locks set token=null,started_at=null where psid=p_psid;
    return '{"ok":true}'::jsonb;
  end if;
  if p_action='claim' then
    -- Duplicate background invocations and retries are no-ops after the first claim.
    if draft.status<>'queued' or draft.send_after>clock_timestamp() or lockrow.token is not null then return 'null'::jsonb; end if;
    if lead.last_inbound_at > draft.created_at or lead.last_outbound_at > draft.created_at then
      update public.okrb_reply_reviews set status='declined',detail='The conversation changed before sending.',version=version+1,updated_at=now() where id=p_id;
      return 'null'::jsonb;
    end if;
    claim_token := gen_random_uuid();
    update public.okrb_reply_thread_locks set token=claim_token,started_at=clock_timestamp() where psid=p_psid;
    update public.okrb_reply_reviews set status='sending',version=version+1,updated_at=now() where id=p_id returning * into draft;
    return to_jsonb(draft) || jsonb_build_object('token',claim_token);
  end if;
  if p_action='coach' then
    if length(trim(coalesce(p_text,''))) not between 1 and 8000 or p_scope not in ('answer','general')
      or jsonb_typeof(p_context) is distinct from 'object' or octet_length(p_context::text)>250000 then raise exception 'invalid_coaching'; end if;
    insert into public.okrb_reply_coaching(review_id,psid,scope,instruction,context)
      values(p_id,p_psid,p_scope,trim(p_text),p_context) returning to_jsonb(okrb_reply_coaching.*) into result;
    return result;
  end if;
  if draft.version is distinct from p_version then raise exception 'draft_changed_refresh'; end if;
  if draft.status not in ('pending','queued','failed') then raise exception 'draft_already_resolved'; end if;
  if p_action='pause' then
    update public.okrb_reply_reviews set status='pending',send_after=null,version=version+1,updated_at=now() where id=p_id returning * into draft;
  elsif p_action='edit' then
    if length(trim(coalesce(p_text,''))) not between 1 and 2000 then raise exception 'invalid_text'; end if;
    update public.okrb_reply_reviews set text=trim(p_text),version=version+1,updated_at=now() where id=p_id returning * into draft;
  elsif p_action='approve' then
    if draft.status='queued' then return to_jsonb(draft); end if;
    if lockrow.token is not null or exists(select 1 from public.okrb_reply_reviews where psid=p_psid and status='queued' and id<>p_id) then raise exception 'another_reply_is_queued_or_sending'; end if;
    if lead.last_inbound_at > draft.created_at or lead.last_outbound_at > draft.created_at then raise exception 'thread_changed_refresh'; end if;
    update public.okrb_reply_reviews set status='queued',send_after=clock_timestamp()+interval '20 seconds',detail=null,
      version=version+1,updated_at=now() where id=p_id returning * into draft;
  elsif p_action='decline' then
    update public.okrb_reply_reviews set status='declined',detail='You declined this proposal.',version=version+1,updated_at=now() where id=p_id returning * into draft;
  else raise exception 'unknown_action';
  end if;
  return to_jsonb(draft);
end $$;
revoke all on function public.okrb_review_action(text,text,bigint,integer,text,jsonb,text,uuid,text) from public,anon;
grant execute on function public.okrb_review_action(text,text,bigint,integer,text,jsonb,text,uuid,text) to authenticated;
notify pgrst,'reload schema';
commit;
