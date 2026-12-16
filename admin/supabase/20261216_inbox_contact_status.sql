begin;

-- An inbox-only operator label; never write fb_leads.funnel_state or deal history.
create table public.okrb_inbox_contact_status (
  user_id uuid not null,
  page_id text not null,
  psid text not null,
  status text not null check (status in ('started','awaiting_photos','awaiting_price','negotiating','secured','scheduled','completed','throwaway','ghosted')),
  changed_at timestamptz not null default now(),
  primary key (user_id, page_id, psid)
);
alter table public.okrb_inbox_contact_status enable row level security;
revoke all on public.okrb_inbox_contact_status from public, anon, authenticated;
grant select on public.okrb_inbox_contact_status to authenticated;
create policy inbox_contact_status_read_own on public.okrb_inbox_contact_status for select to authenticated
  using (user_id = (select auth.uid()));

create function public.okrb_set_inbox_contact_status(
  p_page_id text, p_thread_id text, p_status text, p_expected_changed_at timestamptz
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_psid text;
  v_version timestamptz;
begin
  if v_owner is null then return jsonb_build_object('error','not_allowed'); end if;
  if p_status is not null and p_status not in ('started','awaiting_photos','awaiting_price','negotiating','secured','scheduled','completed','throwaway','ghosted') then
    return jsonb_build_object('error','invalid_status');
  end if;
  select l.psid into v_psid from public.fb_leads l
    where l.user_id=v_owner and l.page_id=p_page_id and l.thread_id=p_thread_id limit 1;
  if v_psid is null then return jsonb_build_object('error','not_found'); end if;
  perform pg_advisory_xact_lock(hashtextextended('okrb_inbox_contact_status:' || v_owner::text || ':' || p_page_id || ':' || v_psid,0));
  select o.changed_at into v_version from public.okrb_inbox_contact_status o
    where o.user_id=v_owner and o.page_id=p_page_id and o.psid=v_psid;
  if v_version is distinct from p_expected_changed_at then return jsonb_build_object('error','status_changed'); end if;
  if p_status is null then
    delete from public.okrb_inbox_contact_status where user_id=v_owner and page_id=p_page_id and psid=v_psid;
    v_version := null;
  else
    insert into public.okrb_inbox_contact_status(user_id,page_id,psid,status,changed_at)
      values(v_owner,p_page_id,v_psid,p_status,clock_timestamp())
      on conflict(user_id,page_id,psid) do update
        set status=excluded.status,changed_at=excluded.changed_at
      returning changed_at into v_version;
  end if;
  return jsonb_build_object('status',p_status,'changed_at',v_version);
end $$;
revoke all on function public.okrb_set_inbox_contact_status(text,text,text,timestamptz) from public, anon;
grant execute on function public.okrb_set_inbox_contact_status(text,text,text,timestamptz) to authenticated;
commit;
