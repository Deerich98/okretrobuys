begin;

-- Operator workflow only. Neither completed-pickup accounting nor Messenger
-- automation reads this table. Never update the contact's funnel_state here.
create table if not exists public.okrb_inbox_deals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  page_id text not null,
  psid text not null,
  deal_date date not null,
  label text not null check (char_length(label) between 1 and 100),
  status text not null check (status in ('negotiating','scheduled','completed','declined','cancelled')),
  source_deal_id uuid unique references public.okrb_deals(id),
  created_at timestamptz not null default now(),
  changed_at timestamptz not null default now()
);
create index if not exists okrb_inbox_deals_contact on public.okrb_inbox_deals(user_id,page_id,psid,deal_date desc);
alter table public.okrb_inbox_deals enable row level security;
revoke all on public.okrb_inbox_deals from public, anon, authenticated;

create or replace function public.okrb_inbox_deal_action(
  p_page_id text, p_thread_id text, p_action text,
  p_id uuid default null, p_status text default null,
  p_deal_date date default null, p_label text default null,
  p_changed_at timestamptz default null
) returns jsonb language plpgsql security definer
set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_psid text;
  v_saved public.okrb_inbox_deals%rowtype;
  v_source public.okrb_deals%rowtype;
begin
  if v_user is null then return jsonb_build_object('error','not_allowed'); end if;
  select psid into v_psid from public.fb_leads
    where user_id=v_user and page_id=p_page_id and thread_id=p_thread_id limit 1;
  if v_psid is null then return jsonb_build_object('error','not_found'); end if;

  if p_action='list' then
    return jsonb_build_object('deals',coalesce((
      select jsonb_agg(to_jsonb(d) order by deal_date desc, created_at desc, id)
      from (
        select id, deal_date, label, status, changed_at, created_at, source_deal_id, 'tracked' as kind
        from public.okrb_inbox_deals
        where user_id=v_user and page_id=p_page_id and psid=v_psid
          and (source_deal_id is null or exists (
            select 1 from public.okrb_deals p where p.id=source_deal_id and p.deleted_at is null))
        union all
        select p.id,p.deal_date,left(coalesce(nullif(trim(p.items_desc),''),'Logged pickup'),100),
               'completed',null,p.created_at,p.id,'logged'
        from public.okrb_deals p
        where p.user_id=v_user and p.page_id=p_page_id and p.psid=v_psid and p.deleted_at is null
          and not exists (select 1 from public.okrb_inbox_deals d where d.source_deal_id=p.id)
      ) d
    ),'[]'::jsonb));
  end if;
  if p_status is null or p_status not in ('negotiating','scheduled','completed','declined','cancelled') then
    return jsonb_build_object('error','invalid_status');
  end if;

  if p_action='create' then
    if p_deal_date is null or char_length(coalesce(trim(p_label),'')) not between 1 and 100 then
      return jsonb_build_object('error','invalid_deal');
    end if;
    insert into public.okrb_inbox_deals(user_id,page_id,psid,deal_date,label,status)
    values(v_user,p_page_id,v_psid,p_deal_date,trim(p_label),p_status) returning * into v_saved;
  elsif p_action='update' then
    update public.okrb_inbox_deals set status=p_status, changed_at=clock_timestamp()
    where id=p_id and user_id=v_user and page_id=p_page_id and psid=v_psid and changed_at=p_changed_at
    returning * into v_saved;
  elsif p_action='track_logged' then
    select * into v_source from public.okrb_deals
      where id=p_id and user_id=v_user and page_id=p_page_id and psid=v_psid and deleted_at is null;
    if v_source.id is null then return jsonb_build_object('error','not_found'); end if;
    insert into public.okrb_inbox_deals(user_id,page_id,psid,deal_date,label,status,source_deal_id)
      values(v_user,p_page_id,v_psid,v_source.deal_date,
        left(coalesce(nullif(trim(v_source.items_desc),''),'Logged pickup'),100),p_status,v_source.id)
      on conflict (source_deal_id) do nothing returning * into v_saved;
  else
    return jsonb_build_object('error','invalid_action');
  end if;
  if v_saved.id is null then return jsonb_build_object('error','deal_changed'); end if;
  return jsonb_build_object('ok',true,'id',v_saved.id);
end
$$;

revoke all on function public.okrb_inbox_deal_action(text,text,text,uuid,text,date,text,timestamptz) from public, anon;
grant execute on function public.okrb_inbox_deal_action(text,text,text,uuid,text,date,text,timestamptz) to authenticated;
commit;
