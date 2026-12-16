begin;
-- Additive, and safe to stage before the new frontend. The first RPC stays unchanged.
alter table public.okrb_inbox_deals
  add column if not exists agreed_amount numeric(12,2) check(agreed_amount >= 0),
  add column if not exists pickup_location text check(char_length(pickup_location) <= 200),
  add column if not exists anchor_message_id text,
  add column if not exists anchor_message_at timestamptz;

create or replace function public.okrb_inbox_deal_action_v2(
  p_page_id text, p_thread_id text, p_action text,
  p_id uuid default null, p_status text default null,
  p_deal_date date default null, p_label text default null,
  p_changed_at timestamptz default null, p_amount numeric default null,
  p_location text default null, p_message_id text default null, p_message_at timestamptz default null
) returns jsonb language plpgsql security definer
set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_psid text;
  v_saved public.okrb_inbox_deals%rowtype;
  v_source public.okrb_deals%rowtype;
  v_count integer;
begin
  if v_user is null then return jsonb_build_object('error','not_allowed'); end if;
  select psid into v_psid from public.fb_leads
    where user_id=v_user and page_id=p_page_id and thread_id=p_thread_id limit 1;
  if v_psid is null then return jsonb_build_object('error','not_found'); end if;

  if p_action='list' then
    return jsonb_build_object('deals',coalesce((
      select jsonb_agg(to_jsonb(d) order by deal_date desc, created_at desc, id)
      from (
        select d.id, d.deal_date, d.label, d.status, d.changed_at, d.created_at, d.source_deal_id, 'tracked' as kind,
              coalesce(d.agreed_amount, p.price_usd) agreed_amount, coalesce(d.pickup_location, p.location_text) pickup_location,
              d.anchor_message_id, d.anchor_message_at, p.completed_at approximate_at
        from public.okrb_inbox_deals d left join public.okrb_deals p on p.id=d.source_deal_id
          and p.user_id=d.user_id and p.page_id=d.page_id and p.psid=d.psid
        where d.user_id=v_user and d.page_id=p_page_id and d.psid=v_psid
          and (d.source_deal_id is null or (p.id is not null and p.deleted_at is null))
        union all
        select p.id,p.deal_date,left(coalesce(nullif(trim(p.items_desc),''),'Logged pickup'),100),
               'completed',null,p.created_at,p.id,'logged',p.price_usd,p.location_text,null,null,p.completed_at
        from public.okrb_deals p
        where p.user_id=v_user and p.page_id=p_page_id and p.psid=v_psid and p.deleted_at is null
          and not exists (select 1 from public.okrb_inbox_deals d where d.source_deal_id=p.id)
      ) d
    ),'[]'::jsonb));
  end if;
  if p_action in ('link_message','link_logged') then
    if p_message_id is null or char_length(p_message_id) not between 1 and 512 or p_message_id !~ '^[A-Za-z0-9_.:=/-]+$' or p_message_at is null then
      return jsonb_build_object('error','invalid_message');
    end if;
    if p_action='link_logged' then
      select * into v_source from public.okrb_deals
        where id=p_id and user_id=v_user and page_id=p_page_id and psid=v_psid and deleted_at is null;
      if v_source.id is null then return jsonb_build_object('error','not_found'); end if;
      insert into public.okrb_inbox_deals(user_id,page_id,psid,deal_date,label,status,source_deal_id,anchor_message_id,anchor_message_at)
        values(v_user,p_page_id,v_psid,v_source.deal_date,left(coalesce(nullif(trim(v_source.items_desc),''),'Logged pickup'),100),'completed',v_source.id,p_message_id,p_message_at)
        on conflict (source_deal_id) do nothing;
    else
      update public.okrb_inbox_deals set anchor_message_id=p_message_id, anchor_message_at=p_message_at, changed_at=clock_timestamp()
        where id=p_id and user_id=v_user and page_id=p_page_id and psid=v_psid and changed_at=p_changed_at;
    end if;
    get diagnostics v_count = row_count;
    return case when v_count=1 then jsonb_build_object('ok',true) else jsonb_build_object('error','deal_changed') end;
  end if;

  if p_status is null or p_status not in ('negotiating','scheduled','completed','declined','cancelled') then
    return jsonb_build_object('error','invalid_status');
  end if;

  if p_action='create' then
    if p_deal_date is null or char_length(coalesce(trim(p_label),'')) not between 1 and 100 then
      return jsonb_build_object('error','invalid_deal');
    end if;
    if (p_amount is not null and (p_amount < 0 or p_amount > 9999999999.99)) or
        char_length(coalesce(trim(p_location),'')) > 200 then return jsonb_build_object('error','invalid_deal'); end if;
    insert into public.okrb_inbox_deals(user_id,page_id,psid,deal_date,label,status,agreed_amount,pickup_location)
    values(v_user,p_page_id,v_psid,p_deal_date,trim(p_label),p_status,p_amount,nullif(trim(p_location),'')) returning * into v_saved;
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

revoke all on function public.okrb_inbox_deal_action_v2(text,text,text,uuid,text,date,text,timestamptz,numeric,text,text,timestamptz) from public, anon;
grant execute on function public.okrb_inbox_deal_action_v2(text,text,text,uuid,text,date,text,timestamptz,numeric,text,text,timestamptz) to authenticated;
commit;
