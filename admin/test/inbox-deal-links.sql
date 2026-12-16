-- Run in a disposable local database after the two inbox deal migrations.
-- The minimal fixture schema may contain only these referenced columns.
begin;
insert into public.fb_leads(user_id,page_id,psid,thread_id) values
  ('00000000-0000-0000-0000-000000000001','5','7','t_12'),
  ('00000000-0000-0000-0000-000000000001','5','8','t_13');
insert into public.okrb_deals(id,user_id,page_id,psid,deal_date,items_desc,created_at,completed_at,price_usd,location_text)
  values('00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000001','5','7','2026-12-09','Logged pickup',now(),'2026-12-09 18:00Z',100,'Original spot');
do $$
declare a uuid; b uuid; v timestamptz; d jsonb;
begin
  perform set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',true);
  a := (public.okrb_inbox_deal_action_v2('5','t_12','create',p_status=>'negotiating',p_deal_date=>'2026-12-11',p_label=>'Deal A',p_amount=>33.25,p_location=>'Meet porch')->>'id')::uuid;
  b := (public.okrb_inbox_deal_action_v2('5','t_12','create',p_status=>'scheduled',p_deal_date=>'2026-12-13',p_label=>'Deal B')->>'id')::uuid;
  select changed_at into v from public.okrb_inbox_deals where id=a;
  d := public.okrb_inbox_deal_action_v2('5','t_13','link_message',a,p_changed_at=>v,p_message_id=>'m_1',p_message_at=>'2026-12-11 18:00Z');
  if d->>'ok' is not null then raise exception 'cross-thread write'; end if;
  d := public.okrb_inbox_deal_action_v2('5','t_12','link_message',a,p_changed_at=>v,p_message_id=>'m_1',p_message_at=>'2026-12-11 18:00Z');
  if d->>'ok' is distinct from 'true' then raise exception 'anchor failed'; end if;
  d := public.okrb_inbox_deal_action_v2('5','t_12','list')->'deals';
  if not d @> jsonb_build_array(jsonb_build_object('id',a,'agreed_amount',33.25,'pickup_location','Meet porch','anchor_message_id','m_1')) or
     not d @> jsonb_build_array(jsonb_build_object('id',b,'anchor_message_id',null)) or
     not d @> '[{"kind":"logged","agreed_amount":100,"pickup_location":"Original spot","anchor_message_id":null}]'::jsonb
  then raise exception 'bad deal detail isolation'; end if;
  if has_function_privilege('anon','public.okrb_inbox_deal_action_v2(text,text,text,uuid,text,date,text,timestamptz,numeric,text,text,timestamptz)','EXECUTE') then raise exception 'anonymous RPC execution'; end if;
end $$;
rollback;
